import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ProviderProps } from "../auth/props";
import { conditionLogs, insertPlanVersion, insertPlanWeek, loadPlan, type Plan } from "../data/plans";
import { ALERT_DAYS, type ClientRecord, loadProviderContext, type ProviderContext } from "../data/provider-data";
import { confirmInvalid } from "../lib/confirm-token";
import { canonicalJson, commitWithResult, isUniqueViolation } from "../lib/idempotency";
import { uuidv7 } from "../lib/ids";
import type { SchemaIssue } from "../lib/json-schema";
import { addDays, isCalendarDate, localDate, msToIso, startOfLocalDayMs } from "../lib/time";
import { advertisedInputSchema, parseToolInput } from "../lib/tool-input";
import { runTool } from "../lib/tool-log";
import { toolOk } from "../lib/tool-result";
import {
  contentAt,
  dateLabel,
  describeConstraints,
  describePhases,
  describeWeek,
  PLAN_WEEK_GUIDE,
  type PlanBody,
  planFields,
  type PlanWeekBody,
  supportsPlans,
  validatePlanBody,
  validatePlanWeek,
  weekdayLabel,
  weekStart,
} from "../plans";
import { planConflict, plansUnsupported, providerUnavailable, requireActiveClient, validationFailed } from "./provider-common";
import { CONFIRM_INSTRUCTION, confirmedKey, findConfirmedResult, isConfirmed, issueConfirmation } from "./two-step";

/** docs/detailed-design.md 4.21 */
export const TOOL_NAME = "save_client_plan";

const MAX_START_DAYS = 90;
const PLAN_KEYS = ["goal", "deadline", "constraints", "review_weekday", "phases"] as const;

const inputSchema = z.object({
  client_id: z.uuid().describe("顧客のID。list_clients_status の client_id。"),
  goal: planFields.goal.optional(),
  deadline: planFields.deadline.optional(),
  constraints: planFields.constraints.optional(),
  review_weekday: planFields.review_weekday.optional(),
  phases: planFields.phases.optional(),
  start_date: z
    .string()
    .refine(isCalendarDate, "日付（例 2027-01-04）にしてください")
    .optional()
    .describe("開始日（YYYY-MM-DD）。新しく作るときだけ。今日から90日先まで。省略時は、今日以降で最初の見直しの曜日。"),
  first_week: z.record(z.string(), z.unknown()).optional().describe(`最初の週の内容。新しく作るときは必須。${PLAN_WEEK_GUIDE}`),
  change_reason: z.string().max(200).optional().describe("変える理由（任意）。変更履歴に残る。"),
  confirm_token: z.string().optional().describe("1回目の結果の confirm_token。利用者が preview に同意したあとの2回目にだけ付ける。"),
  idempotency_key: z.uuid().optional().describe("省略してよい。2回目の再送は confirm_token で見分ける。"),
});

type Input = z.infer<typeof inputSchema>;

const outputSchema = z.object({
  status: z.enum(["confirmation_required", "created", "updated", "no_change"]),
  client_id: z.string(),
  /** 変更後（確認待ちなら現在）の計画の版。まだなければ 0 */
  plan_version: z.number().int(),
  start_date: z.string(),
  preview: z.string().optional(),
  confirm_token: z.string().optional(),
  expires_at: z.string().optional(),
});

type Output = z.infer<typeof outputSchema>;

export function registerSaveClientPlan(server: McpServer, props: ProviderProps, env: Env): void {
  server.registerTool(
    TOOL_NAME,
    {
      title: "長期の計画の作成・変更",
      description:
        "顧客の長期の計画（ゴール・期限・動かせない条件・見直しの曜日・期）を作る、または変える。" +
        "有効な計画がなければ新しく作り、goal・review_weekday・phases・first_week が必須。あれば渡した項目だけを変える（週の内容は set_plan_week で変える）。" +
        "2回に分けて呼ぶ。1回目は confirm_token なしで呼び（まだ変わらない）、返ってきた preview を利用者にそのまま見せて同意を得てから、" +
        "同じ引数に confirm_token を足してもう一度呼ぶ。計画は顧客も読む。顧客への評価や内部の情報は update_client_program の provider_note に書く。",
      inputSchema: advertisedInputSchema(inputSchema),
      outputSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    (args) =>
      runTool(TOOL_NAME, props, async () => {
        const input = parseToolInput(inputSchema, args);
        return input.ok ? saveClientPlan(env, props, input.data) : input.result;
      }),
  );
}

export async function saveClientPlan(env: Env, props: ProviderProps, args: Input, nowMs: number = Date.now()) {
  const db = env.DB;
  const call = { env, props, toolName: TOOL_NAME, args, nowMs };
  const ctx = await loadProviderContext(db, props);
  if (!ctx) return providerUnavailable();
  const replay = await findConfirmedResult<Output>(call);
  if (replay) return toolOk(replay, "計画を登録しました。");
  const target = await requireActiveClient(db, props, args.client_id, nowMs);
  if (!target.ok) return target.result;
  if (!supportsPlans(ctx.domainType)) return plansUnsupported();

  const current = await loadPlan(db, target.client.ref);
  const draft = current
    ? prepareChange(current, args, localDate(nowMs, ctx.timezone))
    : await prepareCreate(db, ctx, target.client, args, nowMs);
  if ("issues" in draft) return validationFailed(draft.issues);

  const base = { client_id: args.client_id, plan_version: current?.version ?? 0, start_date: draft.startDate };
  if (draft.lines.length === 0) {
    return toolOk({ status: "no_change", ...base } satisfies Output, "すでに指定のとおりの内容です。変更はありません。");
  }
  if (args.confirm_token === undefined) {
    const title = current ? `${target.client.display_name}さんの計画を、次のように変えます。` : `${target.client.display_name}さんの計画を作ります。`;
    const preview = [title, ...draft.lines].join("\n");
    const result: Output = { status: "confirmation_required", ...base, preview, ...(await issueConfirmation(call, draft.state)) };
    return toolOk(result, `${preview}\n${CONFIRM_INSTRUCTION}`);
  }
  if (!(await isConfirmed(call, draft.state))) return confirmInvalid();

  const now = msToIso(nowMs);
  const planId = current?.id ?? uuidv7(nowMs);
  const version = base.plan_version + 1;
  const author = { changedBy: props.user_id, reason: args.change_reason || null, now };
  const statements = [insertPlanVersion(db, { planId, version, body: draft.body, ...author })];
  if (draft.firstWeek) {
    const { workspace_id, user_id } = target.client.ref;
    statements.unshift(
      db
        .prepare("INSERT INTO plans (id, workspace_id, client_id, start_date, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(planId, workspace_id, user_id, draft.startDate, props.user_id, now),
    );
    statements.push(
      insertPlanWeek(db, { id: uuidv7(nowMs), planId, version: 1, effectiveFrom: draft.startDate, phaseNo: 1, body: draft.firstWeek, ...author }),
    );
  }
  const result: Output = { status: current ? "updated" : "created", ...base, plan_version: version };
  try {
    const stored = { key: await confirmedKey(call), userId: props.user_id, toolName: TOOL_NAME, result };
    return toolOk(await commitWithResult(db, statements, stored, nowMs), "計画を登録しました。");
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    return planConflict();
  }
}

type Draft =
  | { issues: SchemaIssue[] }
  | { body: PlanBody; startDate: string; firstWeek?: PlanWeekBody; lines: string[]; /** 確認文の前提 */ state: unknown };

async function prepareCreate(db: D1Database, ctx: ProviderContext, client: ClientRecord, args: Input, nowMs: number): Promise<Draft> {
  const { goal, review_weekday, phases, first_week } = args;
  if (goal === undefined || review_weekday === undefined || phases === undefined || first_week === undefined) {
    const required = { goal, review_weekday, phases, first_week };
    return {
      issues: Object.entries(required).flatMap(([path, value]) => (value === undefined ? [{ path, message: "計画を新しく作るときは必須です" }] : [])),
    };
  }
  const today = localDate(nowMs, ctx.timezone);
  const thisWeek = weekStart(today, review_weekday);
  const startDate = args.start_date ?? (thisWeek === today ? today : addDays(thisWeek, 7));
  const body: PlanBody = { goal, deadline: args.deadline ?? null, constraints: args.constraints ?? [], review_weekday, phases };
  const issues = [...validatePlanBody(body, startDate), ...validatePlanWeek(ctx.domainType, first_week, "first_week")];
  if (startDate < today || startDate > addDays(today, MAX_START_DAYS)) {
    issues.push({ path: "start_date", message: `今日（${today}）から${MAX_START_DAYS}日先までにしてください` });
  }
  if (issues.length > 0) return { issues };

  const since = msToIso(startOfLocalDayMs(addDays(today, -(ALERT_DAYS - 1)), ctx.timezone));
  const urgent = await conditionLogs(db, client.ref, { column: "recorded_at", iso: since }, ["urgent"]);
  const firstWeek = first_week as unknown as PlanWeekBody;
  const secondWeek = addDays(weekStart(startDate, review_weekday), 7);
  const short = weekStart(startDate, review_weekday) !== startDate;
  return {
    body,
    startDate,
    firstWeek,
    lines: [
      ...(urgent.length > 0
        ? [`⚠ 直近${ALERT_DAYS}日に「要対応」の記録が${urgent.length}件あります。運動や学習を始めてよい状態か、先に確かめてください。`]
        : []),
      `ゴール: ${body.goal}`,
      `開始日: ${dateLabel(startDate)}${short ? `（見直しの曜日ではないので、最初の週は${dateLabel(addDays(secondWeek, -1))}までの短い週になります）` : ""}`,
      `期限: ${body.deadline ? dateLabel(body.deadline) : "（なし）"}`,
      describeConstraints(body.constraints),
      `見直し: 毎週${weekdayLabel(review_weekday)}`,
      `期:${describePhases(body.phases)}`,
      "最初の週の内容:",
      ...describeWeek(firstWeek),
    ],
    state: { plan: null, startDate, urgent: urgent[0]?.id ?? null },
  };
}

function prepareChange(current: Plan, args: Input, today: string): Draft {
  const extra = (["start_date", "first_week"] as const).filter((key) => args[key] !== undefined);
  if (extra.length > 0) {
    const message = "有効な計画があるので指定できません。週の内容は set_plan_week で変えてください";
    return { issues: extra.map((path) => ({ path, message })) };
  }
  if (PLAN_KEYS.every((key) => args[key] === undefined)) {
    return { issues: [{ path: "goal", message: `${PLAN_KEYS.join(" / ")} のどれかを指定してください` }] };
  }
  const old = current.body;
  const body: PlanBody = {
    goal: args.goal ?? old.goal,
    deadline: args.deadline === undefined ? old.deadline : args.deadline,
    constraints: args.constraints ?? old.constraints,
    review_weekday: args.review_weekday ?? old.review_weekday,
    phases: args.phases ?? old.phases,
  };
  const issues = validatePlanBody(body, current.start_date);
  // いまの内容と、これから始まる内容が指す期を、なくさない
  const from = contentAt(current.weeks, today)?.effective_from ?? "";
  const usedPhase = Math.max(1, ...current.weeks.filter((w) => w.effective_from >= from).map((w) => w.phase_no));
  if (body.phases.length < usedPhase) {
    issues.push({ path: "phases", message: `週の内容が${usedPhase}期を使っているので、${usedPhase}件以上にしてください` });
  }
  if (issues.length > 0) return { issues };

  const lines: string[] = [];
  const show = (label: string, a: string, b: string) => {
    if (a !== b) lines.push(`${label}: ${a} → ${b}`);
  };
  const date = (value: string | null) => (value ? dateLabel(value) : "（なし）");
  show("ゴール", old.goal, body.goal);
  if (old.deadline !== body.deadline) lines.push(`期限: ${date(old.deadline)} → ${date(body.deadline)}`);
  if (canonicalJson(old.constraints) !== canonicalJson(body.constraints)) {
    lines.push(`変更前の${describeConstraints(old.constraints)}`, `変更後の${describeConstraints(body.constraints)}`);
  }
  show("見直し", `毎週${weekdayLabel(old.review_weekday)}`, `毎週${weekdayLabel(body.review_weekday)}`);
  if (old.review_weekday !== body.review_weekday && current.weeks.some((w) => w.effective_from > today)) {
    lines.push("登録済みの、これから始まる週の内容は、もとの日付のまま始まります。");
  }
  if (canonicalJson(old.phases) !== canonicalJson(body.phases)) {
    lines.push(`変更前の期:${describePhases(old.phases)}`, `変更後の期:${describePhases(body.phases)}`);
  }
  return { body, startDate: current.start_date, lines, state: { plan: current.id, version: current.version, week: current.week_version } };
}

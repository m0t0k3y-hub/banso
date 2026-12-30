import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ProviderProps } from "../auth/props";
import { insertPlanWeek, loadPlan } from "../data/plans";
import { loadProviderContext } from "../data/provider-data";
import { confirmInvalid } from "../lib/confirm-token";
import { commitWithResult, isUniqueViolation } from "../lib/idempotency";
import { uuidv7 } from "../lib/ids";
import { localDate, msToIso } from "../lib/time";
import { advertisedInputSchema, parseToolInput } from "../lib/tool-input";
import { runTool } from "../lib/tool-log";
import { toolOk } from "../lib/tool-result";
import {
  contentAt,
  dateLabel,
  describeConstraints,
  describeWeekChanges,
  nextReviewDate,
  phaseSince,
  PLAN_WEEK_GUIDE,
  type PlanWeekBody,
  scheduledAfter,
  validatePlanWeek,
  weekNumber,
} from "../plans";
import { planConflict, planNotFound, providerUnavailable, requireActiveClient, validationFailed } from "./provider-common";
import { CONFIRM_INSTRUCTION, confirmedKey, findConfirmedResult, isConfirmed, issueConfirmation } from "./two-step";

/** docs/detailed-design.md 4.22 */
export const TOOL_NAME = "set_plan_week";

const inputSchema = z.object({
  client_id: z.uuid().describe("顧客のID。list_clients_status の client_id。"),
  week: z.record(z.string(), z.unknown()).describe(PLAN_WEEK_GUIDE),
  starts: z.enum(["now", "next_week"]).describe("now=今日から、next_week=次の見直しの曜日から有効にする。"),
  phase_no: z.number().int().min(1).max(6).optional().describe("何期の内容か（1から）。次の期へ進めるときに指定する。省略時は、置き換える内容と同じ期。"),
  change_reason: z.string().max(200).optional().describe("変える理由（任意）。変更履歴に残る。"),
  confirm_token: z.string().optional().describe("1回目の結果の confirm_token。利用者が preview に同意したあとの2回目にだけ付ける。"),
  idempotency_key: z.uuid().optional().describe("省略してよい。2回目の再送は confirm_token で見分ける。"),
});

type Input = z.infer<typeof inputSchema>;

const outputSchema = z.object({
  status: z.enum(["confirmation_required", "updated"]),
  client_id: z.string(),
  effective_from: z.string(),
  phase_no: z.number().int(),
  preview: z.string().optional(),
  confirm_token: z.string().optional(),
  expires_at: z.string().optional(),
});

type Output = z.infer<typeof outputSchema>;

export function registerSetPlanWeek(server: McpServer, props: ProviderProps, env: Env): void {
  server.registerTool(
    TOOL_NAME,
    {
      title: "週の内容の登録",
      description:
        "長期の計画の、週の内容（項目と量、軽くするときの代わり）を登録する。次に登録するまで同じ内容が続く。次の期へ進めるときも使う。" +
        "先に get_client_plan で、いまの内容と動かせない条件を確かめる。長い休みのあとの組み直しでは、内容が同じでも登録し直す。" +
        "2回に分けて呼ぶ。1回目は confirm_token なしで呼び（まだ変わらない）、返ってきた preview を利用者にそのまま見せて同意を得てから、" +
        "同じ引数に confirm_token を足してもう一度呼ぶ。【増】は量が増える所なので、必ず利用者に確かめてもらう。",
      inputSchema: advertisedInputSchema(inputSchema),
      outputSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    (args) =>
      runTool(TOOL_NAME, props, async () => {
        const input = parseToolInput(inputSchema, args);
        return input.ok ? setPlanWeek(env, props, input.data) : input.result;
      }),
  );
}

export async function setPlanWeek(env: Env, props: ProviderProps, args: Input, nowMs: number = Date.now()) {
  const db = env.DB;
  const call = { env, props, toolName: TOOL_NAME, args, nowMs };
  const ctx = await loadProviderContext(db, props);
  if (!ctx) return providerUnavailable();
  const replay = await findConfirmedResult<Output>(call);
  if (replay) return toolOk(replay, "週の内容を登録しました。");
  const target = await requireActiveClient(db, props, args.client_id, nowMs);
  if (!target.ok) return target.result;
  const plan = await loadPlan(db, target.client.ref);
  if (!plan) return planNotFound();

  const { phases, review_weekday, constraints } = plan.body;
  const today = localDate(nowMs, ctx.timezone);
  // 開始前の計画では、開始日を起点にする
  const origin = today < plan.start_date ? plan.start_date : today;
  const effectiveFrom = args.starts === "now" ? origin : nextReviewDate(origin, review_weekday);
  const before = contentAt(plan.weeks, effectiveFrom)!;
  const phaseNo = args.phase_no ?? before.phase_no;
  const issues = validatePlanWeek(ctx.domainType, args.week, "week");
  if (phaseNo > phases.length) issues.push({ path: "phase_no", message: `この計画の期は${phases.length}つです` });
  if (issues.length > 0) return validationFailed(issues);
  const week = args.week as unknown as PlanWeekBody;

  const base = { client_id: args.client_id, effective_from: effectiveFrom, phase_no: phaseNo };
  const state = { plan: plan.id, version: plan.version, week: plan.week_version, pause: plan.pause?.id ?? null, effectiveFrom };
  if (args.confirm_token === undefined) {
    const lines = [`${target.client.display_name}さんの週の内容を、${dateLabel(effectiveFrom)}から次のように変えます。`];
    const name = (no: number) => `${no} ${phases[no - 1]?.name ?? ""}`;
    if (phaseNo === before.phase_no) lines.push(`期: ${name(phaseNo)}（変更なし）`);
    else {
      const old = phases[before.phase_no - 1];
      // いまの期に入ってから、新しい内容が始まるまでに終える週の数
      const weeks = weekNumber(phaseSince(plan.weeks, effectiveFrom)!, effectiveFrom, review_weekday) - 1;
      lines.push(`期: ${name(before.phase_no)} → ${name(phaseNo)}（${before.phase_no}期は${weeks}週。目安${old?.target_weeks}週）`);
      if (old?.min_weeks !== undefined && weeks < old.min_weeks) lines.push(`⚠ ${before.phase_no}期の最短の週数（${old.min_weeks}週）より早く進みます。`);
      if (old?.advance_condition) lines.push(`${before.phase_no}期から進む条件: ${old.advance_condition}`);
    }
    lines.push(...describeWeekChanges(before.body, week), describeConstraints(constraints));
    if (plan.pause) lines.push("計画は停止中です。登録しても、再開するまで停止は続きます。");
    const later = scheduledAfter(plan.weeks, effectiveFrom);
    if (later) lines.push(`${dateLabel(later.effective_from)}から始まる内容は、登録済みのまま変わりません。`);
    const preview = lines.join("\n");
    const result: Output = { status: "confirmation_required", ...base, preview, ...(await issueConfirmation(call, state)) };
    return toolOk(result, `${preview}\n${CONFIRM_INSTRUCTION}`);
  }
  if (!(await isConfirmed(call, state))) return confirmInvalid();

  const statement = insertPlanWeek(db, {
    id: uuidv7(nowMs),
    planId: plan.id,
    version: plan.week_version + 1,
    effectiveFrom,
    phaseNo,
    body: week,
    changedBy: props.user_id,
    reason: args.change_reason || null,
    now: msToIso(nowMs),
  });
  const result: Output = { status: "updated", ...base };
  try {
    const stored = { key: await confirmedKey(call), userId: props.user_id, toolName: TOOL_NAME, result };
    return toolOk(await commitWithResult(db, [statement], stored, nowMs), "週の内容を登録しました。");
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    return planConflict();
  }
}

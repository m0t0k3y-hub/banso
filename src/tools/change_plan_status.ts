import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ProviderProps } from "../auth/props";
import { conditionLogs, loadPlan, type Plan, planState } from "../data/plans";
import { type ClientRecord, loadProviderContext, type ProviderContext } from "../data/provider-data";
import { confirmInvalid } from "../lib/confirm-token";
import { commitWithResult, findStoredResult, idempotencyKey, isUniqueViolation } from "../lib/idempotency";
import { uuidv7 } from "../lib/ids";
import { localDate, localDateTime, msToIso } from "../lib/time";
import { advertisedInputSchema, parseToolInput } from "../lib/tool-input";
import { runTool } from "../lib/tool-log";
import { toolOk } from "../lib/tool-result";
import { dateLabel, describeConstraints, describeWeek } from "../plans";
import { planNotFound, providerUnavailable, requireActiveClient } from "./provider-common";
import { CONFIRM_INSTRUCTION, confirmedKey, findConfirmedResult, isConfirmed, issueConfirmation } from "./two-step";

/** docs/detailed-design.md 4.23 */
export const TOOL_NAME = "change_plan_status";

/** 再開の確認文に並べる体調の記録の数 */
const SHOWN_LOGS = 5;

const inputSchema = z.object({
  client_id: z.uuid().describe("顧客のID。list_clients_status の client_id。"),
  action: z.enum(["pause", "resume", "end"]).describe("pause=一時停止、resume=再開、end=計画を終える（元に戻せない）。"),
  confirm_token: z.string().optional().describe("resume と end の1回目の結果の confirm_token。利用者が preview に同意したあとの2回目にだけ付ける。"),
  idempotency_key: z.uuid().optional().describe("同じ操作の再送を見分けるための UUID（任意）。"),
});

type Input = z.infer<typeof inputSchema>;

const outputSchema = z.object({
  status: z.enum(["confirmation_required", "paused", "resumed", "ended", "no_change"]),
  client_id: z.string(),
  preview: z.string().optional(),
  confirm_token: z.string().optional(),
  expires_at: z.string().optional(),
});

type Output = z.infer<typeof outputSchema>;

const DONE: Record<string, string> = { paused: "計画を停止しました。", resumed: "計画を再開しました。", ended: "計画を終えました。" };

export function registerChangePlanStatus(server: McpServer, props: ProviderProps, env: Env): void {
  server.registerTool(
    TOOL_NAME,
    {
      title: "長期の計画の停止・再開・終了",
      description:
        "長期の計画を一時停止する、再開する、終える。pause は1回の呼び出しですぐ止まる。" +
        "resume と end は2回に分けて呼ぶ。1回目は confirm_token なしで呼び（まだ変わらない）、返ってきた preview を利用者にそのまま見せて同意を得てから、" +
        "同じ引数に confirm_token を足してもう一度呼ぶ。再開してよいかをあなたが判断したり、勧めたりしない。",
      inputSchema: advertisedInputSchema(inputSchema),
      outputSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    (args) =>
      runTool(TOOL_NAME, props, async () => {
        const input = parseToolInput(inputSchema, args);
        return input.ok ? changePlanStatus(env, props, input.data) : input.result;
      }),
  );
}

export async function changePlanStatus(env: Env, props: ProviderProps, args: Input, nowMs: number = Date.now()) {
  const db = env.DB;
  const call = { env, props, toolName: TOOL_NAME, args, nowMs };
  const ctx = await loadProviderContext(db, props);
  if (!ctx) return providerUnavailable();
  const replay = await findConfirmedResult<Output>(call);
  if (replay) return done(replay);
  const target = await requireActiveClient(db, props, args.client_id, nowMs);
  if (!target.ok) return target.result;
  if (args.action === "pause") return pausePlan(db, props, target.client, args, nowMs);

  const plan = await loadPlan(db, target.client.ref);
  if (!plan) return planNotFound();
  if (args.action === "resume" && !plan.pause) return noChange(args.client_id, "計画は停止していません。");

  const { lines, state } =
    args.action === "resume" ? await resumePreview(db, ctx, target.client, plan, nowMs) : endPreview(target.client, plan);
  if (args.confirm_token === undefined) {
    const preview = lines.join("\n");
    const result: Output = { status: "confirmation_required", client_id: args.client_id, preview, ...(await issueConfirmation(call, state)) };
    return toolOk(result, `${preview}\n${CONFIRM_INSTRUCTION}`);
  }
  if (!(await isConfirmed(call, state))) return confirmInvalid();

  const now = msToIso(nowMs);
  const [sql, id] =
    args.action === "resume"
      ? ["UPDATE plan_pauses SET resumed_at = ?, resumed_by = ? WHERE id = ? AND resumed_at IS NULL", plan.pause!.id]
      : ["UPDATE plans SET ended_at = ?, ended_by = ? WHERE id = ? AND ended_at IS NULL", plan.id];
  const result: Output = { status: args.action === "resume" ? "resumed" : "ended", client_id: args.client_id };
  const stored = { key: await confirmedKey(call), userId: props.user_id, toolName: TOOL_NAME, result };
  return done(await commitWithResult(db, [db.prepare(sql).bind(now, props.user_id, id)], stored, nowMs));
}

/** 止めるのは安全な向きの操作なので、確認なしですぐ止める */
async function pausePlan(db: D1Database, props: ProviderProps, client: ClientRecord, args: Input, nowMs: number) {
  // 「止まっている状態にする」操作なので、自動の冪等キーは使わない（停止 → 再開 → 停止の最後を再送とみなさない）
  const key = args.idempotency_key === undefined ? null : await idempotencyKey(props.user_id, TOOL_NAME, { ...args }, nowMs);
  const saved = key && (await findStoredResult<Output>(db, key, props.user_id, nowMs));
  if (saved) return done(saved);

  const plan = await loadPlan(db, client.ref);
  if (!plan) return planNotFound();
  if (plan.pause) return noChange(args.client_id, "計画はすでに停止中です。");
  const statement = db
    .prepare("INSERT INTO plan_pauses (id, plan_id, reason, paused_at, paused_by) VALUES (?, ?, 'provider', ?, ?)")
    .bind(uuidv7(nowMs), plan.id, msToIso(nowMs), props.user_id);
  const result: Output = { status: "paused", client_id: args.client_id };
  try {
    if (!key) await statement.run();
    else return done(await commitWithResult(db, [statement], { key, userId: props.user_id, toolName: TOOL_NAME, result }, nowMs));
  } catch (error) {
    // 同時に、要対応の記録などで先に止まった
    if (isUniqueViolation(error)) return noChange(args.client_id, "計画はすでに停止中です。");
    throw error;
  }
  return done(result);
}

async function resumePreview(db: D1Database, ctx: ProviderContext, client: ClientRecord, plan: Plan, nowMs: number) {
  const pause = plan.pause!;
  const [logs, state] = await Promise.all([
    conditionLogs(db, client.ref, { column: "created_at", iso: pause.paused_at }, ["urgent", "caution"]),
    planState(db, client.ref, plan, ctx, nowMs),
  ]);
  const pausedOn = dateLabel(localDate(Date.parse(pause.paused_at), ctx.timezone));
  const reason = pause.reason === "urgent" ? "要対応の記録があったため" : `${pause.paused_by ?? "事業者"}さんの操作`;
  const lines = [`${client.display_name}さんの計画を再開します。`, `停止: ${pausedOn}から（${reason}）`];
  if (logs.length === 0) lines.push("停止してからの、注意・要対応の記録: なし");
  else {
    lines.push(`停止してからの、注意・要対応の記録（${logs.length}件）:`);
    for (const log of logs.slice(0, SHOWN_LOGS)) {
      const level = log.condition_level === "urgent" ? "要対応" : "注意";
      lines.push(`・${localDateTime(Date.parse(log.recorded_at), ctx.timezone)} ${level}: ${log.summary}`);
    }
    if (logs.length > SHOWN_LOGS) lines.push(`・ほか${logs.length - SHOWN_LOGS}件`);
  }
  const week = state.current ?? state.scheduled;
  if (week) lines.push(state.current ? "再開後の週の内容:" : `${dateLabel(week.effective_from)}からの週の内容:`, ...describeWeek(week.body));
  lines.push(describeConstraints(plan.body.constraints), "本人の体調と、医師の指示があればその内容を確かめてから再開してください。");
  return {
    lines,
    // 確認のあとで体調の記録が増えたら、確認からやり直す
    state: { plan: plan.id, version: plan.version, pause: pause.id, week: week?.id ?? null, log: logs[0]?.id ?? null, count: logs.length },
  };
}

function endPreview(client: ClientRecord, plan: Plan) {
  return {
    lines: [
      `${client.display_name}さんの計画「${plan.body.goal}」を終えます。`,
      "終えた計画は元に戻せません。続けるときは、新しい計画を作ります。これまでの記録は残ります。",
    ],
    state: { plan: plan.id, version: plan.version },
  };
}

function done(result: Output) {
  return toolOk(result, DONE[result.status] ?? "");
}

function noChange(clientId: string, message: string) {
  return toolOk({ status: "no_change", client_id: clientId } satisfies Output, message);
}

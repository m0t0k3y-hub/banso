import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ProviderProps } from "../auth/props";
import { loadPlan, type PlanWeekRow, planState, planVersions } from "../data/plans";
import { findClient, loadProviderContext } from "../data/provider-data";
import { localDate } from "../lib/time";
import { advertisedInputSchema, parseToolInput } from "../lib/tool-input";
import { runTool } from "../lib/tool-log";
import { toolOk } from "../lib/tool-result";
import { dateLabel, daysBetween, phaseSince, REST_DAYS, weekNumber } from "../plans";
import { clientNotFound, providerUnavailable } from "./provider-common";

/** docs/detailed-design.md 4.20 */
export const TOOL_NAME = "get_client_plan";

const HISTORY_VERSIONS = 5;

const inputSchema = z.object({
  client_id: z.uuid().describe("顧客のID。list_clients_status の client_id。"),
});

const weekContent = z.object({
  version: z.number().int(),
  effective_from: z.string(),
  phase_no: z.number().int(),
  week: z.record(z.string(), z.unknown()),
  changed_by: z.string(),
  change_reason: z.string().nullable(),
  created_at: z.string(),
});

const outputSchema = z.object({
  client_id: z.string(),
  /** none=計画なし、paused=停止中、not_started=開始前、rebuild=長い休みのあとで組み直し待ち、active=進行中 */
  status: z.enum(["none", "paused", "not_started", "rebuild", "active"]),
  today: z.string(),
  /** 開始日を含む週を1とする。開始前と計画なしは null */
  week_no: z.number().int().nullable(),
  /** いまの期に入って何週目か */
  phase_week_no: z.number().int().nullable(),
  plan: z
    .object({
      version: z.number().int(),
      start_date: z.string(),
      goal: z.string(),
      deadline: z.string().nullable(),
      constraints: z.array(z.string()),
      review_weekday: z.string(),
      phases: z.array(z.record(z.string(), z.unknown())),
      updated_at: z.string(),
    })
    .nullable(),
  current_week: weekContent.nullable(),
  /** これから始まる内容 */
  scheduled_week: weekContent.nullable(),
  pause: z.object({ reason: z.enum(["urgent", "provider"]), paused_at: z.string(), paused_by: z.string().nullable() }).nullable(),
  /** 最後に運動・学習を記録した日と、そこからの日数。開始日から記録がなければ null */
  last_activity: z.string().nullable(),
  rest_days: z.number().int().nullable(),
  plan_history: z.array(
    z.object({ version: z.number().int(), changed_by: z.string(), change_reason: z.string().nullable(), created_at: z.string() }),
  ),
});

type Output = z.infer<typeof outputSchema>;

export function registerGetClientPlan(server: McpServer, props: ProviderProps, db: D1Database): void {
  server.registerTool(
    TOOL_NAME,
    {
      title: "長期の計画の確認",
      description:
        "顧客1人の長期の計画（ゴール・期・動かせない条件）、いまの週の内容、これから始まる内容、停止の状況を返す。" +
        "計画や週の内容を変える前に必ず呼ぶ。計画がなければ status は none。" +
        "paused は停止中（reason が urgent なら要対応の記録で自動停止）、" +
        `rebuild は${REST_DAYS}日以上の休みのあとで、週の内容の組み直しを待っている状態。`,
      inputSchema: advertisedInputSchema(inputSchema),
      outputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args) =>
      runTool(TOOL_NAME, props, async () => {
        const input = parseToolInput(inputSchema, args);
        return input.ok ? getClientPlan(db, props, input.data) : input.result;
      }),
  );
}

export async function getClientPlan(
  db: D1Database,
  props: ProviderProps,
  args: z.infer<typeof inputSchema>,
  nowMs: number = Date.now(),
) {
  const ctx = await loadProviderContext(db, props);
  if (!ctx) return providerUnavailable();
  const client = await findClient(db, props, args.client_id, nowMs);
  if (!client) return clientNotFound();

  const plan = await loadPlan(db, client.ref);
  if (!plan) {
    const none: Output = {
      client_id: args.client_id,
      status: "none",
      today: localDate(nowMs, ctx.timezone),
      week_no: null,
      phase_week_no: null,
      plan: null,
      current_week: null,
      scheduled_week: null,
      pause: null,
      last_activity: null,
      rest_days: null,
      plan_history: [],
    };
    return toolOk(none, `${client.display_name}さんには、長期の計画がまだありません。`);
  }

  const [state, history] = await Promise.all([planState(db, client.ref, plan, ctx, nowMs), planVersions(db, plan.id, HISTORY_VERSIONS)]);
  const { today, current } = state;
  const { review_weekday, phases, ...body } = plan.body;
  const since = phaseSince(plan.weeks, today);
  const weekNo = today < plan.start_date ? null : weekNumber(plan.start_date, today, review_weekday);
  const result: Output = {
    client_id: args.client_id,
    status: state.status,
    today,
    week_no: weekNo,
    phase_week_no: since === null ? null : weekNumber(since, today, review_weekday),
    plan: {
      version: plan.version,
      start_date: plan.start_date,
      ...body,
      review_weekday,
      phases: phases.map((phase, i) => ({ no: i + 1, ...phase })),
      updated_at: plan.updated_at,
    },
    current_week: current && weekOutput(current),
    scheduled_week: state.scheduled && weekOutput(state.scheduled),
    pause: plan.pause && { reason: plan.pause.reason, paused_at: plan.pause.paused_at, paused_by: plan.pause.paused_by },
    last_activity: state.last_activity,
    rest_days: state.last_activity === null ? null : daysBetween(state.last_activity, today),
    plan_history: history,
  };

  const phase = current && phases[current.phase_no - 1];
  const lines = [`${client.display_name}さんの計画です。`];
  if (weekNo !== null && phase) lines.push(`いまは${weekNo}週目、${current.phase_no}期「${phase.name}」です。`);
  if (state.status === "not_started") lines.push(`${dateLabel(plan.start_date)}に始まります。`);
  if (state.status === "paused") {
    lines.push(
      plan.pause!.reason === "urgent"
        ? "要対応の記録があったため、計画は停止中です。再開は change_plan_status で、体調を確かめてから行ってください。"
        : "計画は停止中です。再開は change_plan_status で行ってください。",
    );
  }
  if (state.status === "rebuild") {
    lines.push(`${REST_DAYS}日以上の休みがありました。休む前の量のまま再開させず、set_plan_week（starts: now）で週の内容を組み直してください。`);
  }
  return toolOk(result, lines.join("\n"));
}

function weekOutput(row: PlanWeekRow): z.infer<typeof weekContent> {
  const { version, effective_from, phase_no, changed_by, change_reason, created_at } = row;
  return { version, effective_from, phase_no, week: { ...row.body }, changed_by, change_reason, created_at };
}

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ProviderProps } from "../auth/props";
import { planStatuses } from "../data/plans";
import { type Alert, ALERT_DAYS, type ClientStatusRow, clientStatusPage, findProvider, loadProviderContext } from "../data/provider-data";
import { decodeCursor, encodeCursor } from "../lib/cursor";
import { addDays, localDate, msToIso, startOfLocalDayMs } from "../lib/time";
import { advertisedInputSchema, parseToolInput } from "../lib/tool-input";
import { runTool } from "../lib/tool-log";
import { toolError, toolOk } from "../lib/tool-result";
import { deactivationInfo, deactivationSchema, providerUnavailable } from "./provider-common";

/** docs/detailed-design.md 4.7 */
export const TOOL_NAME = "list_clients_status";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

const inputSchema = z.object({
  name_query: z.string().max(50).optional().describe("名前の一部で探す。空白の有無は区別しない。"),
  alert_only: z.boolean().optional().describe("true なら、注意が必要な顧客（alert が null でない人と、plan_status が paused か rebuild の人）だけ返す。既定 false。"),
  status: z
    .enum(["active", "deactivated", "all"])
    .optional()
    .describe("既定は active。退会・契約終了した顧客（削除予定日まで）を見るときは deactivated か all。"),
  assigned_provider_id: z.uuid().optional().describe("担当事業者で絞る。オーナーだけが使える。"),
  limit: z.number().int().min(1).max(MAX_LIMIT).optional().describe(`1回に返す人数。既定${DEFAULT_LIMIT}、最大${MAX_LIMIT}。`),
  cursor: z.string().optional().describe("続きを読むときに、前回の結果の next_cursor をそのまま渡す。ほかの条件は変えない。"),
});

type Input = z.infer<typeof inputSchema>;

const outputSchema = z.object({
  /** いまつながっている店 */
  workspace_name: z.string(),
  clients: z.array(
    z.object({
      client_id: z.string(),
      display_name: z.string(),
      assigned_provider: z.object({ id: z.string(), name: z.string() }),
      last_recorded_at: z.string().nullable(),
      days_since_last_record: z.number().int().nullable(),
      alert: z.enum(["urgent", "caution", "inactive"]).nullable(),
      latest_alert_summary: z.string().nullable(),
      /** 有効な伝言のうち、本人がまだ確認していない件数 */
      unconfirmed_notes: z.number().int(),
      /** 長期の計画の状態。none は計画なし。退会済みでは null */
      plan_status: z.enum(["none", "not_started", "active", "paused", "rebuild"]).nullable(),
      status: z.enum(["active", "deactivated"]),
      ...deactivationSchema,
    }),
  ),
  next_cursor: z.string().nullable(),
});

type Output = z.infer<typeof outputSchema>;

export function registerListClientsStatus(server: McpServer, props: ProviderProps, db: D1Database): void {
  server.registerTool(
    TOOL_NAME,
    {
      title: "顧客の状況一覧",
      description:
        "担当顧客の状況を、注意が必要な順（urgent → caution → 計画が停止中か組み直し待ち → inactive → その他）に返す。" +
        "「今日気をつける人は？」のような質問や、名前から client_id を調べるときに呼ぶ。" +
        "urgent / caution は直近7日の体調の記録、inactive は記録が途切れていることを表す。" +
        "plan_status は長期の計画の状態。paused は停止中、rebuild は長い休みのあとで週の内容の組み直しが必要、not_started は開始前、none は計画なし。くわしくは get_client_plan で見る。" +
        "unconfirmed_notes は、有効な伝言のうち顧客がまだ確認していない件数。" +
        "オーナーには店の全顧客、スタッフには自分の担当だけが返る。workspace_name は、いまつながっている店の名前。",
      inputSchema: advertisedInputSchema(inputSchema),
      outputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args) =>
      runTool(TOOL_NAME, props, async () => {
        const input = parseToolInput(inputSchema, args);
        return input.ok ? listClientsStatus(db, props, input.data) : input.result;
      }),
  );
}

export async function listClientsStatus(db: D1Database, props: ProviderProps, args: Input, nowMs: number = Date.now()) {
  const ctx = await loadProviderContext(db, props);
  if (!ctx) return providerUnavailable();

  if (args.assigned_provider_id !== undefined) {
    if (props.provider_role !== "owner") {
      return toolError({
        code: "FORBIDDEN_ACTION",
        message: "担当事業者での絞り込みは、オーナーだけが使えます。",
        fixHint: "assigned_provider_id を付けずに呼んでください。自分の担当顧客だけが返ります。",
        fields: ["assigned_provider_id"],
      });
    }
    if (!(await findProvider(db, props, args.assigned_provider_id))) {
      return toolError({
        code: "NOT_FOUND",
        message: "事業者が見つかりません。",
        fixHint: "list_clients_status の assigned_provider.id を指定してください。",
        fields: ["assigned_provider_id"],
      });
    }
  }

  let after: { rank: number; basis: string; id: string } | undefined;
  if (args.cursor !== undefined) {
    const keys = decodeCursor(args.cursor, 3);
    if (!keys || typeof keys[0] !== "number" || typeof keys[1] !== "string" || typeof keys[2] !== "string") {
      return toolError({
        code: "VALIDATION_FAILED",
        message: "続きの位置を読み取れませんでした。",
        fixHint: "cursor には、前回の結果の next_cursor をそのまま渡してください。",
        fields: ["cursor"],
      });
    }
    after = { rank: keys[0], basis: keys[1], id: keys[2] };
  }

  const today = localDate(nowMs, ctx.timezone);
  const dayStart = (offset: number) => msToIso(startOfLocalDayMs(addDays(today, offset), ctx.timezone));
  const plans = await planStatuses(db, props, ctx, nowMs);
  const needsAttention = (status: string | undefined | null) => status === "paused" || status === "rebuild";
  const page = await clientStatusPage(
    db,
    props,
    {
      nameQuery: args.name_query,
      alertOnly: args.alert_only ?? false,
      status: args.status ?? "active",
      assignedProviderId: args.assigned_provider_id,
      alertSinceIso: dayStart(-(ALERT_DAYS - 1)),
      // 最終記録の日から今日までの日数が inactivity_alert_days 以上
      inactiveBeforeIso: dayStart(-ctx.inactivityAlertDays + 1),
      planAttentionIds: [...plans].filter(([, status]) => needsAttention(status)).map(([id]) => id),
      limit: args.limit ?? DEFAULT_LIMIT,
      after,
    },
    nowMs,
  );

  const last = page.rows.at(-1);
  const result: Output = {
    workspace_name: ctx.workspaceName,
    clients: page.rows.map((row) => ({
      client_id: row.id,
      display_name: row.display_name,
      assigned_provider: { id: row.provider_id, name: row.provider_name },
      last_recorded_at: row.last_recorded_at,
      days_since_last_record: row.last_recorded_at
        ? Math.max(0, daysBetween(localDate(Date.parse(row.last_recorded_at), ctx.timezone), today))
        : null,
      alert: alertOf(row),
      latest_alert_summary: row.alert_summary,
      unconfirmed_notes: row.unconfirmed_notes,
      plan_status: row.status === "active" ? (plans.get(row.id) ?? "none") : null,
      status: row.status,
      ...deactivationInfo(row),
    })),
    next_cursor: page.hasMore && last ? encodeCursor([last.rank, last.basis, last.id]) : null,
  };

  const alerts = result.clients.filter((c) => c.alert !== null || needsAttention(c.plan_status)).length;
  const summary =
    result.clients.length === 0
      ? "条件に合う顧客はいません。"
      : `顧客を${result.clients.length}人返します（注意が必要な人: ${alerts}人）。` +
        (result.next_cursor ? "続きがあります（next_cursor を cursor に渡す）。" : "");
  return toolOk(result, `「${ctx.workspaceName}」の顧客の状況です。${summary}`);
}

/** 計画の区分に入る人も、記録が途切れていれば inactive を示す */
function alertOf(row: ClientStatusRow): Alert | null {
  if (row.rank === 0) return "urgent";
  if (row.rank === 1) return "caution";
  return row.inactive ? "inactive" : null;
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / (24 * 60 * 60 * 1000));
}

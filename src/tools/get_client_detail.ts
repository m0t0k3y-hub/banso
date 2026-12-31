import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ProviderProps } from "../auth/props";
import { logsPage } from "../data/client-data";
import { effectivePolicy } from "../data/guidance-policies";
import {
  activeMessagesWithAuthor,
  findClient,
  loadProviderContext,
  programVersions,
  trendRows,
} from "../data/provider-data";
import { dailyTrends } from "../domains";
import { addDays, localDate, msToIso, startOfLocalDayMs } from "../lib/time";
import { advertisedInputSchema, parseToolInput } from "../lib/tool-input";
import { runTool } from "../lib/tool-log";
import { toolOk } from "../lib/tool-result";
import { stampOf, stampSchema } from "../stamps";
import { logCursor, parseLogQuery } from "./log-query";
import { programChanges } from "./program-changes";
import { clientNotFound, deactivationInfo, deactivationSchema, providerUnavailable } from "./provider-common";

/** docs/detailed-design.md 4.8 */
export const TOOL_NAME = "get_client_detail";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const DEFAULT_DAYS = 30;
const MAX_TREND_DAYS = 90;
const HISTORY_VERSIONS = 5;

const inputSchema = z.object({
  client_id: z.uuid().describe("顧客のID。list_clients_status の client_id。"),
  from: z
    .string()
    .optional()
    .describe(`この日時以降の記録を返す。日付（2026-12-01）または ISO 8601 の日時。省略時は to（なければ今日）までの${DEFAULT_DAYS}日間。`),
  to: z.string().optional().describe("この日時までの記録を返す。日付ならその日の終わりまで含む。省略時は最新まで。"),
  category: z.string().optional().describe("記録の種類で絞る（例 meal、study、skin）。trends には影響しない。"),
  limit: z.number().int().min(1).max(MAX_LIMIT).optional().describe(`1回に返す記録の件数。既定${DEFAULT_LIMIT}、最大${MAX_LIMIT}。`),
  cursor: z.string().optional().describe("記録の続きを読むときに、前回の結果の next_cursor をそのまま渡す。"),
  trend_days: z
    .number()
    .int()
    .min(1)
    .max(MAX_TREND_DAYS)
    .optional()
    .describe(`日ごとの推移（trends）の日数。今日までの${DEFAULT_DAYS}日が既定、最大${MAX_TREND_DAYS}。`),
});

type Input = z.infer<typeof inputSchema>;

const conditionLevel = z.enum(["normal", "caution", "urgent"]);
const outputSchema = z.object({
  profile: z.object({
    client_id: z.string(),
    display_name: z.string(),
    assigned_provider: z.object({ id: z.string(), name: z.string() }),
    status: z.enum(["active", "deactivated"]),
    registered_at: z.string(),
    consented_at: z.string().nullable(),
    ...deactivationSchema,
  }),
  provider_note: z.string().nullable(),
  /** 使っているお店の指導方針の型。selected が false なら、選んでいないため標準を使っている */
  guidance_policy: z.object({ id: z.string(), name: z.string(), version: z.number().int(), selected: z.boolean() }).nullable(),
  active_messages: z.array(
    z.object({
      id: z.string(),
      kind: z.enum(["direct_note", "ai_guidance"]),
      body: z.string(),
      stamp: stampSchema.nullable(),
      valid_from: z.string(),
      valid_until: z.string(),
      created_by: z.string(),
      /** 顧客が伝言を確認した日時。null は未確認（指導方針は確認の対象外で常に null） */
      confirmed_at: z.string().nullable(),
    }),
  ),
  program: z.object({
    current: z
      .object({
        version: z.number().int(),
        attributes: z.record(z.string(), z.unknown()),
        plan_text: z.string().nullable(),
        updated_at: z.string(),
      })
      .nullable(),
    history: z.array(
      z.object({
        version: z.number().int(),
        changed_by: z.string(),
        change_reason: z.string().nullable(),
        created_at: z.string(),
        changes: z.array(z.object({ field: z.string(), old: z.unknown(), new: z.unknown() })),
      }),
    ),
  }),
  logs: z.array(
    z.object({
      id: z.string(),
      recorded_at: z.string(),
      category: z.string(),
      summary: z.string(),
      condition_level: conditionLevel,
      metrics: z.record(z.string(), z.unknown()).nullable(),
      /** 長期の計画を軽めに行った記録か */
      plan_light: z.boolean(),
      created_at: z.string(),
    }),
  ),
  next_cursor: z.string().nullable(),
  trends: z.array(
    z.object({ date: z.string(), metrics: z.record(z.string(), z.number()), condition_level: conditionLevel }),
  ),
});

type Output = z.infer<typeof outputSchema>;

export function registerGetClientDetail(server: McpServer, props: ProviderProps, db: D1Database): void {
  server.registerTool(
    TOOL_NAME,
    {
      title: "顧客のカルテ",
      description:
        "顧客1人の記録・目標と変更履歴・有効な伝言と顧客の確認状況・使っているお店の指導方針・日ごとの推移・事業者メモを返す。" +
        "セッション前の準備や振り返りで呼ぶ。provider_note は事業者だけのメモなので、顧客に見せる文章には含めない。" +
        "active_messages の confirmed_at は、顧客が伝言（direct_note）を確認した日時（null は未確認）。" +
        "記録は新しい順で、next_cursor があれば cursor に渡して続きを読める。",
      inputSchema: advertisedInputSchema(inputSchema),
      outputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args) =>
      runTool(TOOL_NAME, props, async () => {
        const input = parseToolInput(inputSchema, args);
        return input.ok ? getClientDetail(db, props, input.data) : input.result;
      }),
  );
}

export async function getClientDetail(db: D1Database, props: ProviderProps, args: Input, nowMs: number = Date.now()) {
  const ctx = await loadProviderContext(db, props);
  if (!ctx) return providerUnavailable();
  // 以降のクエリはすべて、ここで権限を確かめた client.ref だけを使う
  const client = await findClient(db, props, args.client_id, nowMs);
  if (!client) return clientNotFound();

  const query = parseLogQuery(args, ctx, { days: DEFAULT_DAYS, nowMs });
  if (!query.ok) return query.result;

  const today = localDate(nowMs, ctx.timezone);
  const dayStart = (offset: number) => msToIso(startOfLocalDayMs(addDays(today, offset), ctx.timezone));
  const [messages, policy, versions, page, rows] = await Promise.all([
    activeMessagesWithAuthor(db, client.ref, msToIso(nowMs)),
    effectivePolicy(db, client.ref),
    // いちばん古い版の変更点も出せるよう、1つ前の版まで読む
    programVersions(db, client.ref, HISTORY_VERSIONS + 1),
    logsPage(db, client.ref, { ...query.data, limit: args.limit ?? DEFAULT_LIMIT }),
    trendRows(db, client.ref, dayStart(-((args.trend_days ?? DEFAULT_DAYS) - 1)), dayStart(1)),
  ]);

  const current = versions[0];
  const last = page.rows.at(-1);
  const result: Output = {
    profile: {
      client_id: client.ref.user_id,
      display_name: client.display_name,
      assigned_provider: { id: client.provider_id, name: client.provider_name },
      status: client.status,
      registered_at: client.created_at,
      consented_at: client.consented_at,
      ...deactivationInfo(client),
    },
    provider_note: client.provider_note,
    guidance_policy: policy && { id: policy.id, name: policy.name, version: policy.version, selected: policy.selected },
    active_messages: messages.map((m) => ({
      id: m.id,
      kind: m.kind,
      body: m.body,
      stamp: stampOf(m),
      valid_from: m.valid_from,
      valid_until: m.valid_until,
      created_by: m.created_by,
      confirmed_at: m.confirmed_at,
    })),
    program: {
      current: current
        ? {
            version: current.version,
            attributes: current.attributes,
            plan_text: current.plan_text,
            updated_at: current.created_at,
          }
        : null,
      history: versions.slice(0, HISTORY_VERSIONS).map((v, i) => ({
        version: v.version,
        changed_by: v.changed_by,
        change_reason: v.change_reason,
        created_at: v.created_at,
        changes: programChanges(versions[i + 1], v),
      })),
    },
    logs: page.rows,
    next_cursor: page.hasMore && last ? logCursor(last) : null,
    trends: dailyTrends(ctx.domainType, rows, ctx.timezone),
  };

  const summary =
    `${client.display_name}さんのカルテです。記録を${page.rows.length}件返します。` +
    (result.next_cursor ? "続きがあります（next_cursor を cursor に渡す）。" : "") +
    (client.status === "deactivated" ? "この顧客は退会・契約終了済みです。" : "");
  return toolOk(result, summary);
}

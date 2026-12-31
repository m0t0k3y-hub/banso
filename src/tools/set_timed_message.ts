import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ProviderProps } from "../auth/props";
import { findMessage, livePeriods, loadProviderContext, type MessagePeriod, type ProviderContext } from "../data/provider-data";
import { findShopStamp } from "../data/stamps";
import { confirmInvalid } from "../lib/confirm-token";
import { commitWithResult } from "../lib/idempotency";
import { uuidv7 } from "../lib/ids";
import { addDays, isCalendarDate, localDate, localDateTime, msToIso, parseClientDateTime, parseRangeBound, startOfLocalDayMs } from "../lib/time";
import { advertisedInputSchema, parseToolInput } from "../lib/tool-input";
import { runTool } from "../lib/tool-log";
import { toolError, toolOk } from "../lib/tool-result";
import { commonStamp, isCommonStamp, shopStamp, STAMP_IDS, STAMPS, type Stamp, stampSchema, stampText } from "../stamps";
import { DIRECT_NOTES_UI_URI, hostRendersApps } from "../ui/direct-notes";
import { providerUnavailable, requireActiveClient, validationFailed } from "./provider-common";
import { CONFIRM_INSTRUCTION, confirmedKey, findConfirmedResult, isConfirmed, issueConfirmation, type TwoStepCall } from "./two-step";

/** docs/detailed-design.md 4.10・3章 */
export const TOOL_NAME = "set_timed_message";

const MAX_DAYS = 90;
const MAX_ACTIVE = 5;

const inputSchema = z.object({
  action: z.enum(["create", "revoke"]).describe("create は登録、revoke は取り消し。直すときは取り消してから登録し直す。"),
  client_id: z.uuid().optional().describe("create で必須。顧客のID。"),
  kind: z
    .enum(["direct_note", "ai_guidance"])
    .optional()
    .describe("create で必須。direct_note は顧客本人に伝える伝言、ai_guidance は顧客側のAIへの指導方針。"),
  body: z.string().trim().min(1).max(500).optional().describe("create で必須。本文（500字まで）。どちらの種類も顧客が読む可能性がある。"),
  stamp: z
    .string()
    .max(36)
    .optional()
    .describe(
      "direct_note に添えるスタンプ（任意・1つ）。利用者が頼んだとき、または提案に同意したときだけ付ける。" +
        STAMP_IDS.map((id) => `${id}=${STAMPS[id].emoji}${STAMPS[id].label}（${STAMPS[id].use}）`).join("、") +
        "。お店が登録した画像は list_stamps の shop_stamps の id を指定する。",
    ),
  valid_from: z.string().optional().describe("いつから有効か。日付または ISO 8601 の日時。省略時は今から。"),
  valid_until: z
    .string()
    .optional()
    .describe(`create で必須。いつまで有効か。日付ならその日の終わりまで、日時ならその時刻まで。最長${MAX_DAYS}日先。`),
  message_id: z.uuid().optional().describe("revoke で必須。get_client_detail の active_messages の id。"),
  confirm_token: z
    .string()
    .optional()
    .describe("create の1回目の結果の confirm_token。利用者が preview に同意したあとの2回目にだけ付ける。revoke では不要。"),
  idempotency_key: z.uuid().optional().describe("省略してよい。2回目の再送は confirm_token で見分ける。"),
});

type Input = z.infer<typeof inputSchema>;

const outputSchema = z.object({
  status: z.enum(["confirmation_required", "created", "revoked"]),
  preview: z.string().optional(),
  confirm_token: z.string().optional(),
  expires_at: z.string().optional(),
  /** direct_note の確認のときだけ。顧客に届くのと同じカード（MCP Apps）に表示する内容 */
  card: z
    .object({
      client_name: z.string(),
      provider_name: z.string(),
      timezone: z.string(),
      period: z.string(),
      text: z.string(),
      stamp: stampSchema.nullable(),
      valid_until: z.string(),
    })
    .optional(),
  message: z
    .object({
      id: z.string(),
      client_id: z.string(),
      kind: z.enum(["direct_note", "ai_guidance"]),
      body: z.string(),
      stamp: stampSchema.nullable(),
      valid_from: z.string(),
      valid_until: z.string(),
    })
    .optional(),
  /** この顧客の、いま有効な件数 */
  active_counts: z.object({ direct_note: z.number().int(), ai_guidance: z.number().int() }).optional(),
  message_id: z.string().optional(),
  revoked_at: z.string().optional(),
});

type Output = z.infer<typeof outputSchema>;

export function registerSetTimedMessage(server: McpServer, props: ProviderProps, env: Env): void {
  server.registerTool(
    TOOL_NAME,
    {
      title: "期間つきの伝言・指導方針",
      description:
        "顧客への伝言（direct_note）や、顧客側のAIへの指導方針（ai_guidance）を期間つきで登録する。取り消しもできる。" +
        "登録（create）は2回に分けて呼ぶ。1回目は confirm_token なしで呼び（まだ顧客には届かない）、" +
        "返ってきた内容を結果の文章の指示どおり利用者に見せて（本文の要約や言い換えはしない）同意を得てから、同じ引数に confirm_token を足してもう一度呼ぶ。" +
        "文面を直すときは、直した内容で1回目からやり直す。利用者の同意なしに2回目を呼んではならない。取り消し（revoke）は1回でよい。" +
        "伝言には、気持ちを伝えるスタンプ（stamp）を1つ添えられる。" +
        "ai_guidance も顧客が読む可能性がある。顧客への評価や内部メモは書かず、update_client_program の provider_note を使うこと。",
      inputSchema: advertisedInputSchema(inputSchema),
      outputSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: DIRECT_NOTES_UI_URI } },
    },
    (args, extra) =>
      runTool(TOOL_NAME, props, async () => {
        const input = parseToolInput(inputSchema, args);
        if (!input.ok) return input.result;
        const cardShown = hostRendersApps(extra.mcpReq.envelope ?? extra.mcpReq._meta);
        return setTimedMessage(env, props, input.data, Date.now(), { cardShown });
      }),
  );
}

export async function setTimedMessage(
  env: Env,
  props: ProviderProps,
  args: Input,
  nowMs: number = Date.now(),
  options: { cardShown?: boolean } = {},
) {
  const db = env.DB;
  const ctx = await loadProviderContext(db, props);
  if (!ctx) return providerUnavailable();
  const required = args.action === "create" ? (["client_id", "kind", "body", "valid_until"] as const) : (["message_id"] as const);
  const missing = required.filter((field) => args[field] === undefined);
  if (missing.length > 0) {
    return validationFailed(missing.map((path) => ({ path, message: `action が ${args.action} のときは必須です` })));
  }
  if (args.action === "create" && args.kind === "ai_guidance" && args.stamp !== undefined) {
    return validationFailed([{ path: "stamp", message: "スタンプを付けられるのは direct_note だけです" }]);
  }
  return args.action === "create"
    ? create(env, props, ctx, args as Input & Required<Pick<Input, "client_id" | "kind" | "body" | "valid_until">>, nowMs, options.cardShown ?? false)
    : revoke(db, props, args.message_id!, nowMs);
}

async function create(
  env: Env,
  props: ProviderProps,
  ctx: ProviderContext,
  args: Input & Required<Pick<Input, "client_id" | "kind" | "body" | "valid_until">>,
  nowMs: number,
  cardShown: boolean,
) {
  const db = env.DB;
  const call: TwoStepCall = { env, props, toolName: TOOL_NAME, args, nowMs };
  const target = await requireActiveClient(db, props, args.client_id, nowMs);
  if (!target.ok) return target.result;
  const replay = await findConfirmedResult<Output>(call);
  if (replay) return toolOk(replay, "登録しました。");
  const { ref, display_name: name, provider_name: providerName } = target.client;
  const now = msToIso(nowMs);
  const live = await livePeriods(db, ref, now);

  const from = args.valid_from === undefined ? nowMs : parseEdge(args.valid_from, ctx.timezone, "start");
  const until = parseEdge(args.valid_until, ctx.timezone, "end");
  const issues: { path: string; message: string }[] = [];
  const format = "日付（2026-12-01）または ISO 8601 の日時にしてください";
  if (from === null) issues.push({ path: "valid_from", message: format });
  if (until === null) issues.push({ path: "valid_until", message: format });
  if (from !== null && until !== null) {
    if (until <= nowMs) issues.push({ path: "valid_until", message: "今より後にしてください" });
    else if (msToIso(until) <= msToIso(Math.max(from, nowMs))) {
      issues.push({ path: "valid_until", message: "valid_from より後にしてください" });
    }
    const limit = startOfLocalDayMs(addDays(localDate(nowMs, ctx.timezone), MAX_DAYS + 1), ctx.timezone);
    if (until > limit) issues.push({ path: "valid_until", message: `${MAX_DAYS}日先までにしてください` });
  }
  if (from === null || until === null || issues.length > 0) return validationFailed(issues);

  const stamp = args.stamp === undefined ? null : await findStamp(db, props, args.stamp);
  if (args.stamp !== undefined && !stamp) {
    return toolError({
      code: "NOT_FOUND",
      message: "スタンプが見つかりません。",
      fixHint: "list_stamps を呼び、返ってきたスタンプの id を指定してください。",
      fields: ["stamp"],
    });
  }

  const message = {
    id: uuidv7(nowMs),
    client_id: args.client_id,
    kind: args.kind,
    body: args.body,
    stamp,
    // 過去の開始日時は、登録した時点からにする
    valid_from: msToIso(Math.max(from, nowMs)),
    valid_until: msToIso(until),
  };
  if (maxOverlap(live.filter((m) => m.kind === args.kind), message) >= MAX_ACTIVE) {
    return toolError({
      code: "LIMIT_EXCEEDED",
      message: `同じ種類の伝言は、同時に${MAX_ACTIVE}件までです。`,
      fixHint: "get_client_detail の active_messages を利用者に見せ、古いものを取り消すか期限を短くしてから登録してください。",
      fields: ["valid_from", "valid_until"],
    });
  }

  // 確認文に出した宛先・スタンプの言葉・期限が、確認のあとで変わっていたら確認からやり直す
  const state = { name, stamp: stamp && stampText(stamp), valid_until: message.valid_until };
  if (args.confirm_token === undefined) {
    const period = `${from > nowMs ? localDateTime(from, ctx.timezone) : "登録後すぐ"} 〜 ${describeUntil(args.valid_until, until, ctx.timezone)}`;
    const preview = [
      args.kind === "direct_note"
        ? `${name}さんへの伝言を、次の内容で登録します。`
        : `${name}さんのAIへの指導方針を、次の内容で登録します（${name}さんが読む可能性があります）。`,
      `本文:\n${args.body}`,
      ...(stamp ? [`スタンプ: ${stampText(stamp)}`] : []),
      `期間: ${period}`,
    ].join("\n");
    const result: Output = { status: "confirmation_required", preview, ...(await issueConfirmation(call, state)) };
    if (args.kind === "direct_note") {
      result.card = {
        client_name: name,
        provider_name: providerName,
        timezone: ctx.timezone,
        period,
        text: args.body,
        stamp,
        valid_until: message.valid_until,
      };
      if (cardShown) {
        // 画面（MCP Apps）が、顧客に届くのと同じカードを表示する。AIには同じ内容を繰り返させない
        return toolOk(
          result,
          `${name}さんへの伝言の確認を、顧客に届くのと同じ見た目のカードで、宛先・期間と一緒に画面へ表示済みです。${CONFIRM_INSTRUCTION}` +
            "本文・スタンプ・期間を返答に書き出さず、まだ送っていないことと、カードの内容でよいかだけを短く尋ねてください。" +
            "利用者からカードが見えないと言われたら、preview を要約や言い換えをせずそのまま見せてください。",
        );
      }
    }
    return toolOk(result, `${preview}\n${CONFIRM_INSTRUCTION}本文は要約や言い換えをせず、そのまま見せてください。`);
  }
  if (!(await isConfirmed(call, state))) return confirmInvalid();

  const count = (kind: MessagePeriod["kind"]) =>
    [...live, message].filter((m) => m.kind === kind && m.valid_from <= now && m.valid_until > now).length;
  const result: Output = {
    status: "created",
    message,
    active_counts: { direct_note: count("direct_note"), ai_guidance: count("ai_guidance") },
  };
  const insert = db
    .prepare(
      `INSERT INTO timed_messages (id, workspace_id, client_id, kind, body, stamp, valid_from, valid_until, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(message.id, ref.workspace_id, ref.user_id, message.kind, message.body, args.stamp ?? null, message.valid_from, message.valid_until, props.user_id, now);
  const key = await confirmedKey(call);
  const saved = await commitWithResult(db, [insert], { key, userId: props.user_id, toolName: TOOL_NAME, result }, nowMs);
  return toolOk(saved, `${name}さんに登録しました。${stamp ? `スタンプは「${stampText(stamp)}」です。` : ""}`);
}

/** 共通のスタンプか、自分の店の画像 */
async function findStamp(db: D1Database, props: ProviderProps, id: string): Promise<Stamp | null> {
  if (isCommonStamp(id)) return commonStamp(id);
  const shop = await findShopStamp(db, props.workspace_id, id);
  return shop && shopStamp(shop.id, shop.label);
}

/** 取り消しは何度呼んでも同じ結果になる（最初の取り消し日時を返す）ので、冪等キーは要らない */
async function revoke(db: D1Database, props: ProviderProps, messageId: string, nowMs: number) {
  const message = await findMessage(db, props, messageId, nowMs);
  if (!message) {
    return toolError({
      code: "NOT_FOUND",
      message: "伝言が見つかりません。",
      fixHint: "get_client_detail の active_messages にある id を指定してください。",
      fields: ["message_id"],
    });
  }
  const revokedAt = message.revoked_at ?? msToIso(nowMs);
  if (!message.revoked_at) {
    await db
      .prepare("UPDATE timed_messages SET revoked_at = ?, revoked_by = ? WHERE id = ? AND workspace_id = ? AND revoked_at IS NULL")
      .bind(revokedAt, props.user_id, message.id, props.workspace_id)
      .run();
  }
  return toolOk({ status: "revoked", message_id: message.id, revoked_at: revokedAt } satisfies Output, "取り消しました。");
}

function parseEdge(value: string, timezone: string, edge: "start" | "end"): number | null {
  return isCalendarDate(value.trim()) ? parseRangeBound(value, timezone, edge) : parseClientDateTime(value, timezone);
}

function describeUntil(input: string, untilMs: number, timezone: string): string {
  return isCalendarDate(input.trim()) ? `${input.trim()} の終わりまで` : `${localDateTime(untilMs, timezone)} まで`;
}

/** 新しい期間のどこかの時点で、同時に有効になっている既存の件数の最大（docs/detailed-design.md 3章） */
export function maxOverlap(
  existing: readonly Pick<MessagePeriod, "valid_from" | "valid_until">[],
  period: Pick<MessagePeriod, "valid_from" | "valid_until">,
): number {
  // 件数が増えるのは、期間の始まりか、既存のものが始まる時点だけ
  const points = [
    period.valid_from,
    ...existing.map((m) => m.valid_from).filter((at) => at > period.valid_from && at < period.valid_until),
  ];
  return Math.max(...points.map((at) => existing.filter((m) => m.valid_from <= at && m.valid_until > at).length));
}

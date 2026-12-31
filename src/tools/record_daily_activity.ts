import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ClientProps } from "../auth/props";
import { loadClientContext, metricsBetween } from "../data/client-data";
import { loadPlan, pauseForUrgent, planState } from "../data/plans";
import { ALERT_DAYS } from "../data/provider-data";
import { categoriesOf, sumDailyTotals, tracksCondition, validateEntryMetrics } from "../domains";
import { uuidv7 } from "../lib/ids";
import {
  findStoredResult,
  idempotencyKey,
  isUniqueViolation,
  storeStatements,
} from "../lib/idempotency";
import type { SchemaIssue } from "../lib/json-schema";
import { addDays, localDate, msToIso, parseClientDateTime, startOfLocalDayMs } from "../lib/time";
import { advertisedInputSchema, parseToolInput } from "../lib/tool-input";
import { runTool } from "../lib/tool-log";
import { toolError, toolOk } from "../lib/tool-result";
import { ACTIVITY_CATEGORY, contentAt, itemRefs, validatePlanRefs } from "../plans";
import { queueUrgentNotices, sendUrgentNoticesSoon } from "../urgent-notices";

/** docs/detailed-design.md 4.3 */
export const TOOL_NAME = "record_daily_activity";

/** 未来は現在+1時間まで、過去は30日前まで受け付ける */
const MAX_FUTURE_MS = 60 * 60 * 1000;
const MAX_PAST_MS = 30 * 24 * 60 * 60 * 1000;

export const URGENT_FOLLOW_UP =
  "urgent の記録があります。get_contact_guide を呼び、担当事業者への連絡を案内してください。医療が必要と思われる場合は受診を先に勧めてください。";

/** 計画が止まっているとき、urgent の案内に足す。通知のことには触れない */
export const PLAN_PAUSED_FOLLOW_UP = "運動の計画は、担当者が再開するまで止まっています。計画のメニューを勧めないでください。";

/** 体調を記録しない業種で urgent が届いたとき。記録はしないが、受診の案内は落とさない */
export const URGENT_NOT_RECORDED =
  "この業種では体調を記録しないため、体調レベルは保存していません。本人に強い痛みなどがあり医療が必要と思われる場合は、受診を先に勧め、緊急時は119番通報を促してください。";

const NO_CONDITION_HINT = "この業種では体調を記録しません。体調の記録を除き、ほかの記録だけを送ってください。";

const entrySchema = z.object({
  recorded_at: z
    .string()
    .optional()
    .describe(
      "出来事（食事・運動など）の日時。ISO 8601。省略時は現在。タイムゾーンがなければお店のタイムゾーンの時刻として扱う。",
    ),
  category: z
    .string()
    .describe(
      "記録の種類。fitness: meal / exercise / body / condition、english: study（体調は記録しない）、beauty_esthetic: homecare / skin / condition",
    ),
  summary: z.string().min(1).max(1000).describe("会話の要約。担当事業者がカルテとして読む。"),
  metrics: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("カテゴリごとの数値・項目。項目はすべて任意で、定義外の項目は拒否される（業種層SKILLを参照）。"),
  condition_level: z
    .enum(["normal", "caution", "urgent"])
    .describe("体調レベル。normal=問題なし、caution=軽い痛みや不調、urgent=強い痛み・腫れ・ケガなど要対応。この記録の内容だけで判定し、同じ会話のほかの出来事や以前の記録の体調は引き継がない。詳しい基準は業種層SKILLに従い、その内容の中で迷ったら重いほうを選ぶ。体調を記録しない業種（english）では常に normal。"),
  plan_light: z
    .boolean()
    .optional()
    .describe("長期の計画（get_daily_briefing の plan）を、light_menu などで軽めに行ったら true。運動・学習の記録だけに使う。省略時は false。"),
});

/** 厳密な引数スキーマ。SDK には advertisedInputSchema で広げて渡し、ツールの中でこれで検証する。 */
const inputSchema = z.object({
  entries: z.array(entrySchema).min(1).max(10).describe("記録の配列（1〜10件）。1件でも不適合なら全件保存しない。"),
  idempotency_key: z.uuid().optional().describe("再送時の二重登録を防ぐキー（UUID）。同じ操作の再送には同じ値を使う。"),
});

type Input = z.infer<typeof inputSchema>;

const outputSchema = z.object({
  saved: z.array(z.object({ id: z.string(), category: z.string(), recorded_at: z.string() })),
  today_totals: z.record(z.string(), z.number()),
  follow_up: z.string().optional(),
});

type Output = z.infer<typeof outputSchema>;

export function registerRecordDailyActivity(server: McpServer, props: ClientProps, db: D1Database): void {
  server.registerTool(
    TOOL_NAME,
    {
      title: "日々の記録",
      description:
        "食事・運動・学習・ホームケア・体調などを記録する。summary には会話の要約を必ず書く。" +
        "長期の計画の項目を行ったら、その番号（plan.week.items の no）を metrics の item_no に入れる。" +
        "写真はサーバーに送らず、読み取った内容をテキストと数値で渡す。" +
        "結果に follow_up があれば、その指示に従うこと。",
      inputSchema: advertisedInputSchema(inputSchema),
      outputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    (args) =>
      runTool(TOOL_NAME, props, async () => {
        const input = parseToolInput(inputSchema, args);
        return input.ok ? recordDailyActivity(db, props, input.data) : input.result;
      }),
  );
}

export async function recordDailyActivity(
  db: D1Database,
  props: ClientProps,
  args: Input,
  nowMs: number = Date.now(),
) {
  const ctx = await loadClientContext(db, props);
  if (!ctx) {
    return toolError({
      code: "NOT_FOUND",
      message: "アカウントが見つかりません。",
      fixHint: "利用者に、お店へ問い合わせるよう案内してください。",
    });
  }

  const key = await idempotencyKey(props.user_id, TOOL_NAME, args, nowMs);
  const stored = await findStoredResult<Output>(db, key, props.user_id, nowMs);
  if (stored) return toolOk(stored, savedMessage(stored));

  const recordsCondition = tracksCondition(ctx.domainType);
  const activity = ACTIVITY_CATEGORY[ctx.domainType];
  const urgent = recordsCondition && args.entries.some((e) => e.condition_level === "urgent");
  const usesPlan = args.entries.some((e) => e.plan_light || itemRefs(ctx.domainType, e.metrics).length > 0);
  const plan = urgent || usesPlan ? await loadPlan(db, props) : null;
  // 停止中などで内容を渡していないときは、エラーの文章からも内容を伝えない
  const hidesItems = usesPlan && plan !== null && (await planState(db, props, plan, ctx, nowMs)).status !== "active";

  // すべての記録を検証してから保存する（1件でも不適合なら0件）
  const issues: SchemaIssue[] = [];
  const rows = args.entries.map((entry, i) => {
    const prefix = `entries[${i}]`;
    let recordedMs = nowMs;
    if (entry.recorded_at !== undefined) {
      const parsed = parseClientDateTime(entry.recorded_at, ctx.timezone);
      if (parsed === null) {
        issues.push({ path: `${prefix}.recorded_at`, message: "ISO 8601 の日時（例 2026-12-19T12:30）にしてください" });
      } else if (parsed > nowMs + MAX_FUTURE_MS) {
        issues.push({ path: `${prefix}.recorded_at`, message: "未来の日時は記録できません" });
      } else if (parsed < nowMs - MAX_PAST_MS) {
        issues.push({ path: `${prefix}.recorded_at`, message: "30日より前の日時は記録できません" });
      } else {
        recordedMs = parsed;
      }
    }
    const metricIssues = validateEntryMetrics(ctx.domainType, entry.category, entry.metrics, prefix);
    issues.push(...metricIssues);

    // 出来事の日に有効だった週の内容と結びつける。どの内容かは、引数では受け取らない
    let planWeekId: string | null = null;
    if (metricIssues.length === 0 && entry.category === activity) {
      const week = plan && contentAt(plan.weeks, localDate(recordedMs, ctx.timezone));
      issues.push(...validatePlanRefs(ctx.domainType, entry.metrics, week?.body ?? null, `${prefix}.metrics`, hidesItems));
      if (entry.plan_light && !week) {
        issues.push({ path: `${prefix}.plan_light`, message: "その日の長期の計画がありません。plan_light を外せば記録できます" });
      }
      if (week && (entry.plan_light || itemRefs(ctx.domainType, entry.metrics).length > 0)) planWeekId = week.id;
    } else if (entry.plan_light && entry.category !== activity) {
      issues.push({ path: `${prefix}.plan_light`, message: "運動・学習の記録だけに使えます" });
    }
    return { id: uuidv7(nowMs), recordedAt: msToIso(recordedMs), entry, planWeekId };
  });

  if (issues.length > 0) {
    return toolError({
      code: "VALIDATION_FAILED",
      message: "記録の内容に不備があったため、保存しませんでした。",
      fixHint: `次の項目を直して、全件をもう一度送ってください。${issues
        .map((x) => `${x.path}: ${x.message}`)
        .join(" / ")}（この業種のカテゴリ: ${categoriesOf(ctx.domainType).join(", ")}）${
        !recordsCondition && args.entries.some((e) => e.category === "condition") ? NO_CONDITION_HINT : ""
      }`,
      fields: [...new Set(issues.map((x) => x.path))],
    });
  }

  // 今日の合計 = 保存済みの今日の記録 + 今回の記録のうち今日のもの
  const today = localDate(nowMs, ctx.timezone);
  const todayStart = msToIso(startOfLocalDayMs(today, ctx.timezone));
  const tomorrowStart = msToIso(startOfLocalDayMs(addDays(today, 1), ctx.timezone));
  const existing = await metricsBetween(db, props, todayStart, tomorrowStart);
  const added = rows
    .filter((r) => r.recordedAt >= todayStart && r.recordedAt < tomorrowStart)
    .map((r) => r.entry.metrics);

  const result: Output = {
    saved: rows.map((r) => ({ id: r.id, category: r.entry.category, recorded_at: r.recordedAt })),
    today_totals: sumDailyTotals(ctx.domainType, [...existing, ...added]),
  };
  // 事業者の一覧で「要対応」になる期間の記録だけ、知らせて計画を止める（docs/detailed-design.md 17章・18.5）
  const alertSince = msToIso(startOfLocalDayMs(addDays(today, -(ALERT_DAYS - 1)), ctx.timezone));
  const notify = urgent && rows.some((r) => r.entry.condition_level === "urgent" && r.recordedAt >= alertSince);
  if (urgent) {
    result.follow_up = plan && (notify || plan.pause) ? `${URGENT_FOLLOW_UP}${PLAN_PAUSED_FOLLOW_UP}` : URGENT_FOLLOW_UP;
  } else if (args.entries.some((e) => e.condition_level === "urgent")) {
    result.follow_up = URGENT_NOT_RECORDED;
  }

  const created = msToIso(nowMs);
  const inserts = rows.map((r) =>
    db
      .prepare(
        `INSERT INTO daily_logs (id, workspace_id, client_id, recorded_at, category, summary, metrics_json, condition_level, plan_week_id, plan_light, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        r.id,
        props.workspace_id,
        props.user_id,
        r.recordedAt,
        r.entry.category,
        r.entry.summary,
        r.entry.metrics === undefined ? null : JSON.stringify(r.entry.metrics),
        recordsCondition ? r.entry.condition_level : "normal",
        r.planWeekId,
        r.entry.plan_light ? 1 : 0,
        created,
      ),
  );

  const notices = notify ? [queueUrgentNotices(db, props, nowMs), pauseForUrgent(db, props, nowMs)] : [];

  try {
    await db.batch([...inserts, ...notices, ...storeStatements(db, key, props.user_id, TOOL_NAME, result, nowMs)]);
  } catch (error) {
    // 同じキーの同時再送: 先に保存された結果を返す
    if (isUniqueViolation(error)) {
      const raced = await findStoredResult<Output>(db, key, props.user_id, nowMs);
      if (raced) return toolOk(raced, savedMessage(raced));
    }
    throw error;
  }

  if (notify) sendUrgentNoticesSoon(props.user_id, nowMs);
  return toolOk(result, savedMessage(result));
}

function savedMessage(result: Output): string {
  const lines = [`${result.saved.length}件を記録しました。`];
  if (result.follow_up) lines.push(result.follow_up);
  return lines.join("\n");
}

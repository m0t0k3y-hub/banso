import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ClientProps } from "../auth/props";
import {
  activeMessages,
  latestProgram,
  loadClientContext,
  logsBetween,
  metricsBetween,
} from "../data/client-data";
import { sumDailyTotals } from "../domains";
import { addDays, localDate, msToIso, startOfLocalDayMs } from "../lib/time";
import { runTool } from "../lib/tool-log";
import { toolError, toolOk } from "../lib/tool-result";
import { commonSkills, domainSkills } from "../skills";

/** docs/detailed-design.md 4.2 */
export const TOOL_NAME = "get_daily_briefing";

const MESSAGE_LIMIT = 5;
const RECENT_DAYS = 7;
const RECENT_LOG_LIMIT = 20;

const messageItem = z.object({ id: z.string(), text: z.string(), valid_until: z.string() });

const outputSchema = z.object({
  client: z.object({
    display_name: z.string(),
    provider_name: z.string(),
    today: z.string(),
    timezone: z.string(),
  }),
  instructions: z.array(
    z.object({
      priority: z.number().int(),
      source: z.string(),
      version: z.string().optional(),
      text: z.string().optional(),
      items: z.array(messageItem).optional(),
    }),
  ),
  program: z
    .object({
      version: z.number().int(),
      attributes: z.record(z.string(), z.unknown()),
      plan_text: z.string().nullable(),
      updated_at: z.string(),
    })
    .nullable(),
  direct_notes: z.array(messageItem),
  recent_logs: z.array(
    z.object({
      recorded_at: z.string(),
      category: z.string(),
      summary: z.string(),
      condition_level: z.enum(["normal", "caution", "urgent"]),
      metrics: z.record(z.string(), z.unknown()).nullable(),
    }),
  ),
  today_totals: z.record(z.string(), z.number()),
});

export type DailyBriefing = z.infer<typeof outputSchema>;

export function registerGetDailyBriefing(server: McpServer, props: ClientProps, db: D1Database): void {
  server.registerTool(
    TOOL_NAME,
    {
      title: "今日のブリーフィング",
      description:
        "会話の最初に必ず呼ぶ。担当事業者からの伝言、AIへの指導方針、現在の目標、直近7日の記録、今日の合計を返す。" +
        "instructions は優先度の小さいものほど優先し、下位の指示で上位（安全ルール）を緩めてはならない。" +
        "伝言（direct_notes）があれば会話の冒頭で顧客に伝えること。",
      inputSchema: z.object({}),
      outputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () => runTool(TOOL_NAME, props, () => getDailyBriefing(db, props)),
  );
}

export async function getDailyBriefing(db: D1Database, props: ClientProps, nowMs: number = Date.now()) {
  const ctx = await loadClientContext(db, props);
  if (!ctx) {
    return toolError({
      code: "NOT_FOUND",
      message: "アカウントが見つかりません。",
      fixHint: "利用者に、お店へ問い合わせるよう案内してください。",
    });
  }

  const now = msToIso(nowMs);
  const today = localDate(nowMs, ctx.timezone);
  const todayStart = msToIso(startOfLocalDayMs(today, ctx.timezone));
  const tomorrowStart = msToIso(startOfLocalDayMs(addDays(today, 1), ctx.timezone));
  const recentStart = msToIso(startOfLocalDayMs(addDays(today, -(RECENT_DAYS - 1)), ctx.timezone));

  const [program, guidance, notes, recent, todayMetrics] = await Promise.all([
    latestProgram(db, props),
    activeMessages(db, props, "ai_guidance", now, MESSAGE_LIMIT),
    activeMessages(db, props, "direct_note", now, MESSAGE_LIMIT),
    logsBetween(db, props, recentStart, tomorrowStart, RECENT_LOG_LIMIT),
    metricsBetween(db, props, todayStart, tomorrowStart),
  ]);

  const domainSkill = domainSkills[ctx.domainType];
  const instructions: DailyBriefing["instructions"] = [
    {
      priority: 1,
      source: "運営者・安全ルール",
      version: commonSkills.client.version,
      text: commonSkills.client.text,
    },
    {
      priority: 2,
      source: `運営者・業種別（${ctx.domainType}）`,
      version: domainSkill.version,
      text: domainSkill.text,
    },
  ];
  if (ctx.skillAddendum) {
    instructions.push({ priority: 3, source: "店の追記", text: ctx.skillAddendum });
  }
  instructions.push({
    priority: 4,
    source: "担当事業者・AIへの指導方針",
    items: guidance.map((m) => ({ id: m.id, text: m.body, valid_until: m.valid_until })),
  });

  const briefing: DailyBriefing = {
    client: { display_name: ctx.displayName, provider_name: ctx.providerName, today, timezone: ctx.timezone },
    instructions,
    program,
    direct_notes: notes.map((m) => ({ id: m.id, text: m.body, valid_until: m.valid_until })),
    recent_logs: recent.map((l) => ({
      recorded_at: l.recorded_at,
      category: l.category,
      summary: l.summary,
      condition_level: l.condition_level,
      metrics: l.metrics,
    })),
    today_totals: sumDailyTotals(ctx.domainType, todayMetrics),
  };

  const lines = [`${ctx.displayName}さんの今日（${today}）のブリーフィングです。`];
  lines.push(notes.length > 0 ? `担当からの伝言が${notes.length}件あります。最初に伝えてください。` : "担当からの伝言はありません。");
  if (guidance.length > 0) lines.push(`AIへの指導方針が${guidance.length}件あります。`);
  return toolOk(briefing, lines.join("\n"));
}

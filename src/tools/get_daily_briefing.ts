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
import { effectivePolicy } from "../data/guidance-policies";
import { loadPlan, planState } from "../data/plans";
import { sumDailyTotals } from "../domains";
import { addDays, localDate, msToIso, startOfLocalDayMs } from "../lib/time";
import { DIRECT_NOTES_UI_URI, hostRendersApps } from "../ui/direct-notes";
import { runTool } from "../lib/tool-log";
import { toolError, toolOk } from "../lib/tool-result";
import { commonSkills, domainSkills } from "../skills";
import { stampOf, stampSchema, stampText } from "../stamps";
import { briefingPlanSchema, PLAN_NOT_ACTIVE, toBriefingPlan } from "./client-plan";

/** docs/detailed-design.md 4.2 */
export const TOOL_NAME = "get_daily_briefing";

const MESSAGE_LIMIT = 5;
const RECENT_DAYS = 7;
const RECENT_LOG_LIMIT = 20;

const messageItem = z.object({ id: z.string(), text: z.string(), valid_until: z.string() });
const noteItem = messageItem.extend({ stamp: stampSchema.nullable() });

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
  /** 長期の計画（docs/detailed-design.md 18.6）。なければ null */
  plan: briefingPlanSchema.nullable(),
  /** 伝言の見せ方。shown_in_card=画面のカードに表示済み（AIは本文を書き出さない）、quote_in_reply=AIが返答で引用する */
  direct_notes_display: z.enum(["shown_in_card", "quote_in_reply"]),
  direct_notes: z.array(noteItem),
  /** 確認済みで有効な伝言。利用者には見せず、AIが内容を守るための参考情報（docs/detailed-design.md 16章） */
  confirmed_notes: z.array(messageItem),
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

/** 期限（その時刻を含まない）を、店の日付で「12月27日」の形にする */
function untilLabel(validUntil: string, timeZone: string): string {
  const [, month, day] = localDate(Date.parse(validUntil) - 1, timeZone).split("-").map(Number);
  return `${month}月${day}日`;
}

export function registerGetDailyBriefing(server: McpServer, props: ClientProps, db: D1Database): void {
  server.registerTool(
    TOOL_NAME,
    {
      title: "今日のブリーフィング",
      description:
        "会話の最初に必ず呼ぶ。担当事業者からの伝言、AIへの指導方針、お店の指導方針、現在の目標、長期の計画（plan）、直近7日の記録、今日の合計を返す。" +
        "instructions は優先度の小さいものほど優先し、下位の指示で上位（安全ルール）を緩めてはならない。" +
        "伝言（direct_notes）の伝え方は direct_notes_display と結果の文章の指示に従うこと。伝言を要約・言い換え・省略してはならない。" +
        "利用者が伝言を確認したと言ったら confirm_direct_notes を呼ぶ。confirmed_notes は確認済みの伝言なので、表示しない。",
      inputSchema: z.object({}),
      outputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
      // 伝言は画面（MCP Apps）で原文のまま表示する
      _meta: { ui: { resourceUri: DIRECT_NOTES_UI_URI } },
    },
    (_args, extra) => {
      const notesShownInUi = hostRendersApps(extra.mcpReq.envelope ?? extra.mcpReq._meta);
      return runTool(TOOL_NAME, props, () => getDailyBriefing(db, props, Date.now(), { notesShownInUi }));
    },
  );
}

export async function getDailyBriefing(
  db: D1Database,
  props: ClientProps,
  nowMs: number = Date.now(),
  options: { notesShownInUi?: boolean } = {},
) {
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

  const [program, plan, guidance, policy, allNotes, recent, todayMetrics] = await Promise.all([
    latestProgram(db, props),
    loadPlan(db, props),
    activeMessages(db, props, "ai_guidance", now, MESSAGE_LIMIT),
    effectivePolicy(db, props),
    activeMessages(db, props, "direct_note", now, MESSAGE_LIMIT),
    logsBetween(db, props, recentStart, tomorrowStart, RECENT_LOG_LIMIT),
    metricsBetween(db, props, todayStart, tomorrowStart),
  ]);

  const state = plan && (await planState(db, props, plan, ctx, nowMs));

  // 確認済みの伝言は表示しない。ただし期間中は、AIが内容に反する助言をしないよう渡す
  const notes = allNotes.filter((m) => m.confirmed_at === null);
  const confirmed = allNotes.filter((m) => m.confirmed_at !== null);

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
  // 期間つきの指導方針（その顧客だけの配慮）を、店の型より優先する（docs/detailed-design.md 15章）
  if (policy) {
    instructions.push({
      priority: 5,
      source: `お店の指導方針（${policy.name}）`,
      version: String(policy.version),
      text: policy.body,
    });
  }

  const briefing: DailyBriefing = {
    client: { display_name: ctx.displayName, provider_name: ctx.providerName, today, timezone: ctx.timezone },
    instructions,
    program,
    plan: plan && state && toBriefingPlan(ctx.domainType, plan, state),
    direct_notes_display: options.notesShownInUi ? "shown_in_card" : "quote_in_reply",
    direct_notes: notes.map((m) => ({ id: m.id, text: m.body, valid_until: m.valid_until, stamp: stampOf(m) })),
    confirmed_notes: confirmed.map((m) => ({ id: m.id, text: m.body, valid_until: m.valid_until })),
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
  if (notes.length === 0) lines.push(confirmed.length > 0 ? "担当からの新しい伝言はありません。" : "担当からの伝言はありません。");
  else if (options.notesShownInUi) {
    // 画面（MCP Apps）が原文を表示する。AIには中身を踏まえてもらい、本文は書き出させない
    lines.push(
      `担当の${ctx.providerName}さんからの伝言が${notes.length}件あり、画面のカードに原文のまま表示済みです。` +
        "direct_notes は、利用者に表示済みの伝言を、会話の前提として知っておくための参考情報です。" +
        "本文やスタンプを書き出したり、引用・要約・言い換え・一覧にしたりしないでください。" +
        "会話の中で関係するときだけ、「伝言にあったとおり、今日は軽めにしておきましょう」のように内容を踏まえて一言で触れてください。",
    );
  } else {
    lines.push(
      `担当の${ctx.providerName}さんからの伝言が${notes.length}件あります。` +
        "返答の最初に、次の見出しと引用を一字も変えずにそのまま表示してください。要約・言い換え・省略・感想の追加はしないでください。",
      "",
      `**📩 担当 ${ctx.providerName}さんからの伝言**`,
      ...briefing.direct_notes.flatMap((m) => [
        "",
        ...m.text.split(/\r?\n/).map((line) => `> ${line}`.trimEnd()),
        `>`,
        // 絵を出せないAIアプリでは、スタンプを絵文字と言葉で見せる
        ...(m.stamp ? [`> ${stampText(m.stamp)}`, `>`] : []),
        `> （${untilLabel(m.valid_until, ctx.timezone)}まで）`,
      ]),
    );
  }
  if (notes.length > 0) {
    lines.push(
      "利用者が伝言を「確認した」「読んだ」などと言ったら、その伝言の id を渡して confirm_direct_notes を呼んでください。言われるまでは呼ばないでください。" +
        (options.notesShownInUi ? "" : "引用のあとに、確認したら「確認しました」と返すよう一言だけ案内してください。"),
    );
  }
  if (confirmed.length > 0) {
    lines.push(
      `ほかに、利用者が確認済みの伝言が${confirmed.length}件あります（confirmed_notes）。表示・引用や、確認済みの伝言があるという案内はしないでください。` +
        "期間中は内容が有効なので、反する助言はしないでください。利用者から聞かれたときだけ見せてかまいません。",
    );
  }
  if (guidance.length > 0) lines.push(`AIへの指導方針が${guidance.length}件あります。`);
  if (policy) lines.push("お店の指導方針（instructions の優先度5）に沿って会話してください。");
  if (state) {
    lines.push(
      state.status === "active"
        ? "長期の計画（plan）があります。今週の内容（week）と進み具合（progress）に沿って声をかけ、constraints に反する提案をしないでください。"
        : PLAN_NOT_ACTIVE[state.status],
    );
  }
  return toolOk(briefing, lines.join("\n"));
}

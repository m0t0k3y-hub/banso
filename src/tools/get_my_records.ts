import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ClientProps } from "../auth/props";
import { type ActiveMessage, activeMessages, latestProgram, loadClientContext, logsPage } from "../data/client-data";
import { effectivePolicy } from "../data/guidance-policies";
import { loadPlan, planState } from "../data/plans";
import { msToIso } from "../lib/time";
import { advertisedInputSchema, parseToolInput } from "../lib/tool-input";
import { runTool } from "../lib/tool-log";
import { toolError, toolOk } from "../lib/tool-result";
import { stampOf, stampSchema } from "../stamps";
import { clientPlanSchema, PLAN_NOT_ACTIVE, toRecordedPlan } from "./client-plan";
import { logCursor, parseLogQuery } from "./log-query";

/** docs/detailed-design.md 4.5 */
export const TOOL_NAME = "get_my_records";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
/** 有効な伝言・指導方針は種類ごとに同時5件まで（docs/detailed-design.md 3章） */
const MESSAGE_LIMIT = 5;

/** 厳密な引数スキーマ。SDK には advertisedInputSchema で広げて渡し、ツールの中でこれで検証する。 */
const inputSchema = z.object({
  from: z
    .string()
    .optional()
    .describe("この日時以降の記録だけ返す。日付（2026-12-01）または ISO 8601 の日時。省略時は最初の記録から。"),
  to: z
    .string()
    .optional()
    .describe("この日時までの記録だけ返す。日付ならその日の終わりまで含む。省略時は最新まで。"),
  category: z.string().optional().describe("記録の種類で絞る（例 meal、study、skin）。"),
  limit: z.number().int().min(1).max(MAX_LIMIT).optional().describe(`1回に返す件数。既定${DEFAULT_LIMIT}、最大${MAX_LIMIT}。`),
  cursor: z.string().optional().describe("続きを読むときに、前回の結果の next_cursor をそのまま渡す。"),
});

type Input = z.infer<typeof inputSchema>;

const outputSchema = z.object({
  profile: z.object({ display_name: z.string(), provider_name: z.string(), registered_at: z.string() }),
  consent: z.object({ consented_at: z.string().nullable(), consent_version: z.string().nullable() }),
  program: z
    .object({
      version: z.number().int(),
      attributes: z.record(z.string(), z.unknown()),
      plan_text: z.string().nullable(),
      updated_at: z.string(),
    })
    .nullable(),
  /** 長期の計画。なければ null。開示のため、停止中でも週の内容を返す */
  plan: clientPlanSchema.nullable(),
  /** AIに渡しているお店の指導方針 */
  guidance_policy: z.object({ name: z.string(), body: z.string() }).nullable(),
  active_messages: z.array(
    z.object({
      id: z.string(),
      kind: z.enum(["direct_note", "ai_guidance"]),
      body: z.string(),
      stamp: stampSchema.nullable(),
      valid_from: z.string(),
      valid_until: z.string(),
      /** 自分が伝言を確認した日時。指導方針では常に null */
      confirmed_at: z.string().nullable(),
    }),
  ),
  logs: z.array(
    z.object({
      id: z.string(),
      recorded_at: z.string(),
      category: z.string(),
      summary: z.string(),
      condition_level: z.enum(["normal", "caution", "urgent"]),
      metrics: z.record(z.string(), z.unknown()).nullable(),
      /** 長期の計画を軽めに行った記録か */
      plan_light: z.boolean(),
      created_at: z.string(),
    }),
  ),
  next_cursor: z.string().nullable(),
});

type Output = z.infer<typeof outputSchema>;

export function registerGetMyRecords(server: McpServer, props: ClientProps, db: D1Database): void {
  server.registerTool(
    TOOL_NAME,
    {
      title: "自分の記録",
      description:
        "顧客が自分の記録・プロフィール・同意状況・現在の目標・長期の計画・有効な伝言（確認済みを含む）・お店の指導方針を見たいときに呼ぶ（「記録を全部見せて」など）。" +
        "記録は新しい順で、next_cursor があれば cursor に渡して続きを読める。",
      inputSchema: advertisedInputSchema(inputSchema),
      outputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args) =>
      runTool(TOOL_NAME, props, async () => {
        const input = parseToolInput(inputSchema, args);
        return input.ok ? getMyRecords(db, props, input.data) : input.result;
      }),
  );
}

export async function getMyRecords(db: D1Database, props: ClientProps, args: Input, nowMs: number = Date.now()) {
  // 停止中の店の顧客でも使える（docs/detailed-design.md 4.1）
  const ctx = await loadClientContext(db, props, { allowSuspended: true });
  if (!ctx) {
    return toolError({
      code: "NOT_FOUND",
      message: "アカウントが見つかりません。",
      fixHint: "利用者に、お店へ問い合わせるよう案内してください。",
    });
  }

  const query = parseLogQuery(args, ctx);
  if (!query.ok) return query.result;

  const limit = args.limit ?? DEFAULT_LIMIT;
  const now = msToIso(nowMs);
  const [program, plan, policy, notes, guidance, page] = await Promise.all([
    latestProgram(db, props),
    loadPlan(db, props),
    effectivePolicy(db, props),
    activeMessages(db, props, "direct_note", now, MESSAGE_LIMIT),
    activeMessages(db, props, "ai_guidance", now, MESSAGE_LIMIT),
    logsPage(db, props, { ...query.data, limit }),
  ]);

  const state = plan && (await planState(db, props, plan, ctx, nowMs));
  const last = page.rows.at(-1);
  const result: Output = {
    profile: { display_name: ctx.displayName, provider_name: ctx.providerName, registered_at: ctx.createdAt },
    consent: { consented_at: ctx.consentedAt, consent_version: ctx.consentVersion },
    program,
    plan: plan && state && toRecordedPlan(plan, state),
    guidance_policy: policy && { name: policy.name, body: policy.body },
    active_messages: [
      ...notes.map((m) => ({ ...pickMessage(m), kind: "direct_note" as const })),
      ...guidance.map((m) => ({ ...pickMessage(m), kind: "ai_guidance" as const })),
    ],
    logs: page.rows,
    next_cursor: page.hasMore && last ? logCursor(last) : null,
  };

  const summary =
    page.rows.length === 0
      ? "条件に合う記録はありません。"
      : `記録を${page.rows.length}件返します。${result.next_cursor ? "続きがあります（next_cursor を cursor に渡す）。" : ""}`;
  return toolOk(result, state && state.status !== "active" ? `${summary}\n${PLAN_NOT_ACTIVE[state.status]}` : summary);
}

function pickMessage(m: ActiveMessage) {
  return { id: m.id, body: m.body, stamp: stampOf(m), valid_from: m.valid_from, valid_until: m.valid_until, confirmed_at: m.confirmed_at };
}

import type { CallToolResult } from "@modelcontextprotocol/server";
import type { LogPageQuery } from "../data/client-data";
import { categoriesOf } from "../domains";
import { decodeCursor, encodeCursor } from "../lib/cursor";
import type { SchemaIssue } from "../lib/json-schema";
import { addDays, localDate, msToIso, parseRangeBound, startOfLocalDayMs } from "../lib/time";
import { toolError } from "../lib/tool-result";
import type { DomainType } from "../skills";

export interface LogQueryArgs {
  from?: string;
  to?: string;
  category?: string;
  cursor?: string;
}

/**
 * 記録の絞り込み（from / to / category / cursor）を解釈する。get_my_records と get_client_detail で共通。
 * defaultDays を渡すと、from の省略時に to（省略時は今日）までのその日数に絞る。渡さなければ全期間。
 */
export function parseLogQuery(
  args: LogQueryArgs,
  ctx: { timezone: string; domainType: DomainType },
  defaults?: { days: number; nowMs: number },
): { ok: true; data: Omit<LogPageQuery, "limit"> } | { ok: false; result: CallToolResult } {
  const issues: SchemaIssue[] = [];
  let fromMs = args.from === undefined ? undefined : parseRangeBound(args.from, ctx.timezone, "start");
  const toMs = args.to === undefined ? undefined : parseRangeBound(args.to, ctx.timezone, "end");
  if (fromMs === null) issues.push({ path: "from", message: "日付（2026-12-01）または ISO 8601 の日時にしてください" });
  if (toMs === null) issues.push({ path: "to", message: "日付（2026-12-01）または ISO 8601 の日時にしてください" });
  if (typeof fromMs === "number" && typeof toMs === "number" && fromMs >= toMs) {
    issues.push({ path: "from", message: "to より前にしてください" });
  }
  if (args.category !== undefined && !categoriesOf(ctx.domainType).includes(args.category)) {
    issues.push({ path: "category", message: `次のいずれかにしてください: ${categoriesOf(ctx.domainType).join(", ")}` });
  }
  let after: LogPageQuery["after"];
  if (args.cursor !== undefined) {
    const keys = decodeCursor(args.cursor, 2);
    if (keys && typeof keys[0] === "string" && typeof keys[1] === "string") {
      after = { recordedAt: keys[0], id: keys[1] };
    } else {
      issues.push({ path: "cursor", message: "前回の結果の next_cursor をそのまま渡してください" });
    }
  }
  if (issues.length > 0) {
    return {
      ok: false,
      result: toolError({
        code: "VALIDATION_FAILED",
        message: "条件の指定に不備があったため、記録を読めませんでした。",
        fixHint: `次の項目を直して、もう一度呼んでください。${issues.map((i) => `${i.path}: ${i.message}`).join(" / ")}`,
        fields: [...new Set(issues.map((i) => i.path))],
      }),
    };
  }
  if (fromMs === undefined && defaults) {
    // toMs は範囲の終わり（含まない）なので、1ミリ秒戻して最後の日を求める
    const lastDay = localDate(typeof toMs === "number" ? toMs - 1 : defaults.nowMs, ctx.timezone);
    fromMs = startOfLocalDayMs(addDays(lastDay, -(defaults.days - 1)), ctx.timezone);
  }
  return {
    ok: true,
    data: {
      fromIso: typeof fromMs === "number" ? msToIso(fromMs) : undefined,
      toIso: typeof toMs === "number" ? msToIso(toMs) : undefined,
      category: args.category,
      after,
    },
  };
}

export function logCursor(last: { recorded_at: string; id: string }): string {
  return encodeCursor([last.recorded_at, last.id]);
}

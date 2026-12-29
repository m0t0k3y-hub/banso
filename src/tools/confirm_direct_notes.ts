import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ClientProps } from "../auth/props";
import { confirmNotes, loadClientContext } from "../data/client-data";
import { msToIso } from "../lib/time";
import { advertisedInputSchema, parseToolInput } from "../lib/tool-input";
import { runTool } from "../lib/tool-log";
import { toolError, toolOk } from "../lib/tool-result";

/** docs/detailed-design.md 4.19・16章 */
export const TOOL_NAME = "confirm_direct_notes";

const MAX_NOTES = 10;

const inputSchema = z.object({
  note_ids: z
    .array(z.uuid())
    .min(1)
    .max(MAX_NOTES)
    .describe("確認した伝言のID。get_daily_briefing の direct_notes の id。"),
});

type Input = z.infer<typeof inputSchema>;

const outputSchema = z.object({
  confirmed: z.array(z.object({ id: z.string(), confirmed_at: z.string() })),
});

type Output = z.infer<typeof outputSchema>;

export function registerConfirmDirectNotes(server: McpServer, props: ClientProps, db: D1Database): void {
  server.registerTool(
    TOOL_NAME,
    {
      title: "伝言を確認済みにする",
      description:
        "担当事業者からの伝言を確認済みにする。確認済みの伝言は次から表示されず、確認した日時が担当事業者に伝わる。" +
        "利用者が「確認した」「読んだ」「了解」など、伝言を確認したと自分で言ったときだけ呼ぶ。" +
        "伝言を表示しただけのときや、利用者が伝言に触れていないときに、あなたの判断で呼んではならない。",
      inputSchema: advertisedInputSchema(inputSchema),
      outputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      // 伝言のカードの「確認しました」ボタンからも呼ぶ
      _meta: { ui: { visibility: ["model", "app"] } },
    },
    (args) =>
      runTool(TOOL_NAME, props, async () => {
        const input = parseToolInput(inputSchema, args);
        return input.ok ? confirmDirectNotes(db, props, input.data) : input.result;
      }),
  );
}

/** 何度呼んでも同じ結果になる（最初に確認した日時を返す）ので、冪等キーは要らない */
export async function confirmDirectNotes(db: D1Database, props: ClientProps, args: Input, nowMs: number = Date.now()) {
  if (!(await loadClientContext(db, props))) {
    return toolError({
      code: "NOT_FOUND",
      message: "アカウントが見つかりません。",
      fixHint: "利用者に、お店へ問い合わせるよう案内してください。",
    });
  }
  const confirmed = await confirmNotes(db, props, [...new Set(args.note_ids)], msToIso(nowMs));
  if (!confirmed) {
    return toolError({
      code: "NOT_FOUND",
      message: "伝言が見つかりません。",
      fixHint: "get_daily_briefing の direct_notes にある id を指定してください。1件も確認済みにしていません。",
      fields: ["note_ids"],
    });
  }
  return toolOk({ confirmed } satisfies Output, `伝言${confirmed.length}件を確認済みにしました。次からは表示されません。`);
}

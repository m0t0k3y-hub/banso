import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ClientProps } from "../auth/props";
import { loadClientContext } from "../data/client-data";
import { advertisedInputSchema, parseToolInput } from "../lib/tool-input";
import { runTool } from "../lib/tool-log";
import { toolError, toolOk } from "../lib/tool-result";

/** docs/detailed-design.md 4.4 */
export const TOOL_NAME = "get_contact_guide";

const REASONS = ["reschedule", "condition", "other"] as const;
type Reason = (typeof REASONS)[number];

/** 連絡文の下書きに含める項目（用件別） */
export const DRAFT_ITEMS: Record<Reason, readonly string[]> = {
  reschedule: ["氏名", "現在の予約日時", "変更後の希望日時（候補を複数）"],
  condition: ["氏名", "発生日時", "症状（部位・痛みの程度・経過）", "予約の希望"],
  other: ["氏名", "用件"],
};

export const MEDICAL_FIRST =
  "強い痛み・腫れ・しびれ・出血・呼吸の異常など医療が必要と思われる場合は、LINE連絡より先に受診を勧め、緊急時は119番通報を促すこと";

/** 厳密な引数スキーマ。SDK には advertisedInputSchema で広げて渡し、ツールの中でこれで検証する。 */
const inputSchema = z.object({
  reason: z
    .enum(REASONS)
    .optional()
    .describe("用件。reschedule=予約の変更、condition=体調・ケガ・肌トラブル、other=その他。省略時は other。"),
});

type Input = z.infer<typeof inputSchema>;

const outputSchema = z.object({
  line_url: z.string(),
  phone: z.string().optional(),
  reception_hours: z.string().optional(),
  provider_name: z.string(),
  draft_items: z.array(z.string()),
  medical_first: z.string().optional(),
});

type Output = z.infer<typeof outputSchema>;

export function registerGetContactGuide(server: McpServer, props: ClientProps, db: D1Database): void {
  server.registerTool(
    TOOL_NAME,
    {
      title: "お店への連絡方法",
      description:
        "予約の変更、体調・ケガ・肌トラブルの相談など、担当事業者への連絡が必要なときに呼ぶ。" +
        "公式LINEのURLと、連絡文の下書きに含める項目を返す。下書きは会話の内容からあなたが作り、" +
        "顧客がコピーしてLINEに貼れる形で示すこと。medical_first があれば、それを最優先で守ること。",
      inputSchema: advertisedInputSchema(inputSchema),
      outputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args) =>
      runTool(TOOL_NAME, props, async () => {
        const input = parseToolInput(inputSchema, args);
        return input.ok ? getContactGuide(db, props, input.data) : input.result;
      }),
  );
}

export async function getContactGuide(db: D1Database, props: ClientProps, args: Input) {
  const ctx = await loadClientContext(db, props);
  if (!ctx) {
    return toolError({
      code: "NOT_FOUND",
      message: "アカウントが見つかりません。",
      fixHint: "利用者に、お店へ問い合わせるよう案内してください。",
    });
  }

  const reason = args.reason ?? "other";
  const result: Output = {
    line_url: ctx.lineUrl,
    provider_name: ctx.providerName,
    draft_items: [...DRAFT_ITEMS[reason]],
  };
  // 電話・受付時間は登録されているときだけ返す。受付時間内かの判定はしない（自由記述のため）。
  if (ctx.phone) result.phone = ctx.phone;
  if (ctx.receptionHours) result.reception_hours = ctx.receptionHours;
  if (reason === "condition") result.medical_first = MEDICAL_FIRST;

  const lines: string[] = [];
  if (result.medical_first) lines.push(`まず確認: ${result.medical_first}。`);
  lines.push(`担当の${ctx.providerName}さんへは公式LINE（${ctx.lineUrl}）から連絡できます。`);
  lines.push(`下書きに含める項目: ${result.draft_items.join("、")}`);
  return toolOk(result, lines.join("\n"));
}

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ProviderProps } from "../auth/props";
import { ORIGIN } from "../auth/server";
import { loadProviderContext } from "../data/provider-data";
import { listShopStamps, MAX_SHOP_STAMPS } from "../data/stamps";
import { issueStampLinkToken } from "../lib/stamp-link";
import { advertisedInputSchema, parseToolInput } from "../lib/tool-input";
import { runTool } from "../lib/tool-log";
import { toolOk } from "../lib/tool-result";
import { STAMP_IDS, STAMPS } from "../stamps";
import { providerUnavailable } from "./provider-common";

/** docs/detailed-design.md 4.15 */
export const TOOL_NAME = "list_stamps";

const inputSchema = z.object({
  include_manage_link: z
    .boolean()
    .optional()
    .describe("お店の画像を登録・削除する画面のリンクも返す。利用者が登録や削除をしたいと言ったときだけ true にする。"),
});

type Input = z.infer<typeof inputSchema>;

const outputSchema = z.object({
  common_stamps: z.array(z.object({ id: z.string(), label: z.string(), emoji: z.string(), use: z.string() })),
  shop_stamps: z.array(z.object({ id: z.string(), label: z.string(), created_by: z.string() })),
  shop_stamps_limit: z.number().int(),
  manage_link: z.object({ url: z.string(), expires_at: z.string() }).optional(),
});

type Output = z.infer<typeof outputSchema>;

export function registerListStamps(server: McpServer, props: ProviderProps, env: Env): void {
  server.registerTool(
    TOOL_NAME,
    {
      title: "スタンプの一覧",
      description:
        "伝言（set_timed_message の stamp）に添えられるスタンプの一覧を返す。共通のスタンプと、お店が登録した画像がある。" +
        "「スタンプを登録したい」「消したい」と言われたら include_manage_link を true にして呼び、manage_link の url を利用者にそのまま見せる。" +
        "リンクは10分間有効で、開いた人は誰でも登録できるため、ほかの人に送らないよう伝える。画像はチャットからは登録できない。",
      inputSchema: advertisedInputSchema(inputSchema),
      outputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args) =>
      runTool(TOOL_NAME, props, async () => {
        const input = parseToolInput(inputSchema, args);
        return input.ok ? listStamps(env, props, input.data) : input.result;
      }),
  );
}

export async function listStamps(env: Env, props: ProviderProps, args: Input, nowMs: number = Date.now()) {
  if (!(await loadProviderContext(env.DB, props))) return providerUnavailable();
  const shop = await listShopStamps(env.DB, props.workspace_id);
  const result: Output = {
    common_stamps: STAMP_IDS.map((id) => ({ id, ...STAMPS[id] })),
    shop_stamps: shop.map((s) => ({ id: s.id, label: s.label, created_by: s.created_by_name })),
    shop_stamps_limit: MAX_SHOP_STAMPS,
  };
  if (args.include_manage_link) {
    const { token, expires_at } = await issueStampLinkToken(env.CONFIRM_TOKEN_SECRET, props.user_id, nowMs);
    result.manage_link = { url: `${ORIGIN}/stamps/manage/${token}`, expires_at };
  }
  const link = result.manage_link ? "登録・削除の画面のリンクは10分間有効です。" : "";
  return toolOk(result, `共通のスタンプが${STAMP_IDS.length}種類、お店の画像が${shop.length}件あります。${link}`);
}

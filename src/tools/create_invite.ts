import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ProviderProps } from "../auth/props";
import { ORIGIN } from "../auth/server";
import { createInviteStatement } from "../data/invites";
import { findProvider, loadProviderContext } from "../data/provider-data";
import { commitWithResult, findStoredResult, idempotencyKey } from "../lib/idempotency";
import { advertisedInputSchema, parseToolInput } from "../lib/tool-input";
import { runTool } from "../lib/tool-log";
import { toolOk } from "../lib/tool-result";
import { ownerOnly, providerNotFound, providerUnavailable, validationFailed } from "./provider-common";

/** docs/detailed-design.md 4.11 */
export const TOOL_NAME = "create_invite";

const inputSchema = z.object({
  invite_type: z.enum(["client", "staff"]).describe("client は顧客、staff はスタッフ事業者（オーナーだけが招待できる）。"),
  display_name: z.string().trim().min(1).max(50).describe("招待する人の名前。登録後の表示名になる。"),
  assigned_provider_id: z
    .uuid()
    .optional()
    .describe("顧客の担当にする事業者のID。オーナーだけが指定できる。省略時は自分が担当になる。"),
  idempotency_key: z
    .uuid()
    .optional()
    .describe("同じ操作の再送を見分けるための UUID（任意）。同じ名前の別の人を続けて招待するときは、別の値を付ける。"),
});

type Input = z.infer<typeof inputSchema>;

const outputSchema = z.object({
  invite_url: z.string(),
  expires_at: z.string(),
  display_name: z.string(),
  invite_type: z.enum(["client", "staff"]),
});

type Output = z.infer<typeof outputSchema>;

export function registerCreateInvite(server: McpServer, props: ProviderProps, db: D1Database): void {
  server.registerTool(
    TOOL_NAME,
    {
      title: "招待リンクの発行",
      description:
        "顧客またはスタッフの招待リンクを発行する。リンクは1回限り・7日間有効で、あとから再表示できない。" +
        "返ってきた invite_url を利用者にそのまま見せ、本人にだけ送るよう伝える。",
      inputSchema: advertisedInputSchema(inputSchema),
      outputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (args) =>
      runTool(TOOL_NAME, props, async () => {
        const input = parseToolInput(inputSchema, args);
        return input.ok ? createInvite(db, props, input.data) : input.result;
      }),
  );
}

export async function createInvite(db: D1Database, props: ProviderProps, args: Input, nowMs: number = Date.now()) {
  if (!(await loadProviderContext(db, props))) return providerUnavailable();
  const isOwner = props.provider_role === "owner";
  const staffInvite = args.invite_type === "staff";
  if (staffInvite && !isOwner) {
    return ownerOnly("スタッフの招待は、オーナーだけができます。", "オーナーに依頼するよう案内してください。", "invite_type");
  }
  if (staffInvite && args.assigned_provider_id !== undefined) {
    return validationFailed([{ path: "assigned_provider_id", message: "スタッフの招待では指定できません" }]);
  }
  const assigned = args.assigned_provider_id ?? props.user_id;
  if (assigned !== props.user_id) {
    if (!isOwner) {
      return ownerOnly(
        "担当事業者の指定は、オーナーだけができます。",
        "assigned_provider_id を付けずに呼んでください。自分が担当になります。",
        "assigned_provider_id",
      );
    }
    if ((await findProvider(db, props, assigned))?.status !== "active") return providerNotFound("assigned_provider_id");
  }

  const key = await idempotencyKey(props.user_id, TOOL_NAME, args, nowMs);
  const stored = await findStoredResult<Output>(db, key, props.user_id, nowMs);
  if (stored) return toolOk(stored, inviteMessage(stored));

  const invite = await createInviteStatement(
    db,
    {
      workspaceId: props.workspace_id,
      providerRole: staffInvite ? "staff" : null,
      displayName: args.display_name,
      assignedProviderId: staffInvite ? null : assigned,
      createdBy: props.user_id,
    },
    nowMs,
  );
  const result: Output = {
    invite_url: `${ORIGIN}/invite/${invite.token}`,
    expires_at: invite.expiresAt,
    display_name: args.display_name,
    invite_type: args.invite_type,
  };
  const saved = await commitWithResult(db, [invite.statement], { key, userId: props.user_id, toolName: TOOL_NAME, result }, nowMs);
  return toolOk(saved, inviteMessage(saved));
}

function inviteMessage(result: Output): string {
  return `${result.display_name}さんの招待リンクを発行しました。本人にだけ送るよう伝えてください。リンクはあとから再表示できません。`;
}

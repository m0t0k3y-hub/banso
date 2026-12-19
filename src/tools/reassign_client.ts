import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ProviderProps } from "../auth/props";
import { activeClientsOf, findProvider, loadProviderContext } from "../data/provider-data";
import { confirmInvalid } from "../lib/confirm-token";
import { commitWithResult } from "../lib/idempotency";
import { msToIso } from "../lib/time";
import { advertisedInputSchema, parseToolInput } from "../lib/tool-input";
import { runTool } from "../lib/tool-log";
import { toolOk } from "../lib/tool-result";
import { ownerOnly, providerNotFound, providerUnavailable, requireActiveClient, validationFailed } from "./provider-common";
import { CONFIRM_INSTRUCTION, confirmedKey, findConfirmedResult, isConfirmed, issueConfirmation } from "./two-step";

/** docs/detailed-design.md 4.13 */
export const TOOL_NAME = "reassign_client";

const inputSchema = z.object({
  client_id: z.uuid().optional().describe("1人だけ替えるときの顧客のID。from_provider_id とどちらか一方だけを指定する。"),
  from_provider_id: z.uuid().optional().describe("この事業者が担当する有効な顧客全員を替える（退職・休暇のとき）。"),
  to_provider_id: z.uuid().describe("新しい担当事業者のID。"),
  confirm_token: z.string().optional().describe("1回目の結果の confirm_token。利用者が preview に同意したあとの2回目にだけ付ける。"),
  idempotency_key: z.uuid().optional().describe("省略してよい。2回目の再送は confirm_token で見分ける。"),
});

type Input = z.infer<typeof inputSchema>;

const outputSchema = z.object({
  status: z.enum(["confirmation_required", "reassigned", "no_change"]),
  from_provider: z.object({ id: z.string(), name: z.string() }),
  to_provider: z.object({ id: z.string(), name: z.string() }),
  clients: z.array(z.object({ client_id: z.string(), display_name: z.string() })),
  preview: z.string().optional(),
  confirm_token: z.string().optional(),
  expires_at: z.string().optional(),
});

type Output = z.infer<typeof outputSchema>;

export function registerReassignClient(server: McpServer, props: ProviderProps, env: Env): void {
  server.registerTool(
    TOOL_NAME,
    {
      title: "担当替え",
      description:
        "顧客の担当事業者を替える。オーナーだけが使える。1人（client_id）か、ある事業者の担当全員（from_provider_id）を指定し、2回に分けて呼ぶ。" +
        "1回目は confirm_token なしで呼び（まだ替わらない）、返ってきた preview を利用者に見せて同意を得てから、" +
        "同じ引数に confirm_token を足してもう一度呼ぶ。",
      inputSchema: advertisedInputSchema(inputSchema),
      outputSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    (args) =>
      runTool(TOOL_NAME, props, async () => {
        const input = parseToolInput(inputSchema, args);
        return input.ok ? reassignClient(env, props, input.data) : input.result;
      }),
  );
}

export async function reassignClient(env: Env, props: ProviderProps, args: Input, nowMs: number = Date.now()) {
  const db = env.DB;
  const call = { env, props, toolName: TOOL_NAME, args, nowMs };
  if (!(await loadProviderContext(db, props))) return providerUnavailable();
  if (props.provider_role !== "owner") {
    return ownerOnly("担当替えは、オーナーだけができます。", "オーナーに依頼するよう案内してください。", "to_provider_id");
  }
  const replay = await findConfirmedResult<Output>(call);
  if (replay) return toolOk(replay, doneMessage(replay));

  if ((args.client_id === undefined) === (args.from_provider_id === undefined)) {
    const message = "client_id と from_provider_id は、どちらか一方だけを指定してください";
    return validationFailed([
      { path: "client_id", message },
      { path: "from_provider_id", message },
    ]);
  }
  const to = await findProvider(db, props, args.to_provider_id);
  if (to?.status !== "active") return providerNotFound("to_provider_id");

  let from: { id: string; name: string };
  let clients: { id: string; display_name: string }[];
  if (args.client_id !== undefined) {
    const target = await requireActiveClient(db, props, args.client_id, nowMs);
    if (!target.ok) return target.result;
    from = { id: target.client.provider_id, name: target.client.provider_name };
    clients = [{ id: target.client.ref.user_id, display_name: target.client.display_name }];
  } else {
    const provider = await findProvider(db, props, args.from_provider_id!);
    if (!provider) return providerNotFound("from_provider_id");
    from = { id: provider.id, name: provider.display_name };
    clients = await activeClientsOf(db, props, provider.id, nowMs);
  }
  const base = {
    from_provider: from,
    to_provider: { id: to.id, name: to.display_name },
    clients: clients.map((c) => ({ client_id: c.id, display_name: c.display_name })),
  };
  // 確認のあとで対象や元の担当が変わっていたら、確認からやり直す
  const state = { from: from.id, clients: clients.map((c) => c.id) };

  if (args.confirm_token !== undefined) {
    if (!(await isConfirmed(call, state))) return confirmInvalid();
  } else {
    if (from.id === to.id || clients.length === 0) {
      return toolOk({ status: "no_change", ...base } satisfies Output, "替える対象の顧客はいません。変更はありません。");
    }
    const preview =
      `次の${clients.length}人の担当を、${from.name}さんから${to.display_name}さんに替えます。\n` +
      clients.map((c) => `・${c.display_name}`).join("\n");
    const result: Output = { status: "confirmation_required", ...base, preview, ...(await issueConfirmation(call, state)) };
    return toolOk(result, `${preview}\n${CONFIRM_INSTRUCTION}`);
  }

  const update = db
    .prepare(
      `UPDATE client_profiles SET assigned_provider_id = ?, updated_at = ?
        WHERE workspace_id = ? AND assigned_provider_id = ? AND client_id IN (SELECT value FROM json_each(?))`,
    )
    .bind(to.id, msToIso(nowMs), props.workspace_id, from.id, JSON.stringify(state.clients));
  const result: Output = { status: "reassigned", ...base };
  const key = await confirmedKey(call);
  const saved = await commitWithResult(db, [update], { key, userId: props.user_id, toolName: TOOL_NAME, result }, nowMs);
  return toolOk(saved, doneMessage(saved));
}

const doneMessage = (r: Output) => `${r.clients.length}人の担当を${r.to_provider.name}さんに替えました。`;

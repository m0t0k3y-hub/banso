import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ProviderProps } from "../auth/props";
import { revokeUserGrants } from "../auth/revoke";
import { deactivateClientStatement, deletionScheduledMs } from "../data/deactivate-client";
import { loadProviderContext } from "../data/provider-data";
import { confirmInvalid } from "../lib/confirm-token";
import { commitWithResult } from "../lib/idempotency";
import { localDate, msToIso } from "../lib/time";
import { advertisedInputSchema, parseToolInput } from "../lib/tool-input";
import { runTool } from "../lib/tool-log";
import { toolOk } from "../lib/tool-result";
import { providerUnavailable, requireActiveClient } from "./provider-common";
import { CONFIRM_INSTRUCTION, confirmedKey, findConfirmedResult, isConfirmed, issueConfirmation } from "./two-step";

/** docs/detailed-design.md 4.12 */
export const TOOL_NAME = "end_client_contract";

const inputSchema = z.object({
  client_id: z.uuid().describe("契約を終了する顧客のID。"),
  reason: z.string().max(500).optional().describe("終了の理由（任意）。事業者だけが見られる。"),
  confirm_token: z.string().optional().describe("1回目の結果の confirm_token。利用者が preview に同意したあとの2回目にだけ付ける。"),
  idempotency_key: z.uuid().optional().describe("省略してよい。2回目の再送は confirm_token で見分ける。"),
});

type Input = z.infer<typeof inputSchema>;

const outputSchema = z.object({
  status: z.enum(["confirmation_required", "deactivated"]),
  client_id: z.string(),
  preview: z.string().optional(),
  confirm_token: z.string().optional(),
  expires_at: z.string().optional(),
  deletion_scheduled_at: z.string().optional(),
});

type Output = z.infer<typeof outputSchema>;

export function registerEndClientContract(server: McpServer, props: ProviderProps, env: Env): void {
  server.registerTool(
    TOOL_NAME,
    {
      title: "契約の終了",
      description:
        "顧客との契約を終了する。顧客は使えなくなり、30日後に記録がすべて削除される。利用者がはっきり求めたときだけ、2回に分けて呼ぶ。" +
        "1回目は confirm_token なしで呼び（まだ実行されない）、返ってきた preview を利用者に見せて同意を得てから、" +
        "同じ引数に confirm_token を足してもう一度呼ぶ。顧客への連絡はシステムからは行われない。",
      inputSchema: advertisedInputSchema(inputSchema),
      outputSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    (args) =>
      runTool(TOOL_NAME, props, async () => {
        const input = parseToolInput(inputSchema, args);
        return input.ok ? endClientContract(env, props, input.data) : input.result;
      }),
  );
}

export async function endClientContract(env: Env, props: ProviderProps, args: Input, nowMs: number = Date.now()) {
  const db = env.DB;
  const call = { env, props, toolName: TOOL_NAME, args, nowMs };
  const ctx = await loadProviderContext(db, props);
  if (!ctx) return providerUnavailable();
  const replay = await findConfirmedResult<Output>(call);
  if (replay) return finish(env, replay);

  const target = await requireActiveClient(db, props, args.client_id, nowMs);
  if (!target.ok) return target.result;
  const { client } = target;

  if (args.confirm_token === undefined) {
    const date = localDate(deletionScheduledMs(nowMs), ctx.timezone);
    const preview =
      `${client.display_name}さんとの契約を終了します。${client.display_name}さんはすぐに使えなくなり、${date}に記録がすべて削除されます。` +
      "取り消しは削除日までに運営者へ依頼してください。顧客への連絡は、お店から行ってください。";
    const result: Output = {
      status: "confirmation_required",
      client_id: args.client_id,
      preview,
      ...(await issueConfirmation(call, null)),
    };
    return toolOk(result, `${preview}\n${CONFIRM_INSTRUCTION}`);
  }
  if (!(await isConfirmed(call, null))) return confirmInvalid();

  const result: Output = {
    status: "deactivated",
    client_id: args.client_id,
    deletion_scheduled_at: msToIso(deletionScheduledMs(nowMs)),
  };
  const statement = deactivateClientStatement(db, {
    workspaceId: client.ref.workspace_id,
    clientId: client.ref.user_id,
    deactivatedBy: props.user_id,
    reason: args.reason || null,
    nowMs,
  });
  const key = await confirmedKey(call);
  return finish(env, await commitWithResult(db, [statement], { key, userId: props.user_id, toolName: TOOL_NAME, result }, nowMs));
}

/** トークンの失効は D1 の確定後に行う。途中で失敗しても、再送でここをもう一度通る。 */
async function finish(env: Env, result: Output) {
  await revokeUserGrants(env, result.client_id);
  return toolOk(result, `契約を終了しました。記録は ${result.deletion_scheduled_at} にすべて削除されます。`);
}

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ClientProps } from "../auth/props";
import { revokeUserGrants } from "../auth/revoke";
import { loadClientContext } from "../data/client-data";
import { deactivateClientStatement, deletionScheduledMs } from "../data/deactivate-client";
import { confirmInvalid, issueConfirmToken, verifyConfirmToken } from "../lib/confirm-token";
import { findStoredResult, idempotencyKey, isUniqueViolation, storeStatements } from "../lib/idempotency";
import { localDate, msToIso } from "../lib/time";
import { advertisedInputSchema, parseToolInput } from "../lib/tool-input";
import { runTool } from "../lib/tool-log";
import { toolError, toolOk } from "../lib/tool-result";

/** docs/detailed-design.md 4.6 */
export const TOOL_NAME = "request_withdrawal";

/** 厳密な引数スキーマ。SDK には advertisedInputSchema で広げて渡し、ツールの中でこれで検証する。 */
const inputSchema = z.object({
  reason: z
    .string()
    .max(500)
    .optional()
    .describe("退会の理由（任意）。担当事業者が読む。顧客が話した場合だけ入れ、無理に聞き出さない。"),
  confirm_token: z
    .string()
    .optional()
    .describe("1回目の結果の confirm_token。顧客が preview の内容に同意したあとの2回目にだけ付ける。"),
  idempotency_key: z
    .uuid()
    .optional()
    .describe("省略してよい。2回目の再送は confirm_token で見分けるため、二重に実行されることはない。"),
});

type Input = z.infer<typeof inputSchema>;

/** 1回目（確認待ち）と2回目（実行済み）の両方の形 */
const outputSchema = z.object({
  status: z.enum(["confirmation_required", "deactivated"]),
  preview: z.string().optional(),
  confirm_token: z.string().optional(),
  expires_at: z.string().optional(),
  deletion_scheduled_at: z.string().optional(),
});

type Output = z.infer<typeof outputSchema>;

export function registerRequestWithdrawal(server: McpServer, props: ClientProps, env: Env): void {
  server.registerTool(
    TOOL_NAME,
    {
      title: "退会の申請",
      description:
        "顧客が退会したいとはっきり言ったときだけ呼ぶ。2回に分けて呼ぶ。" +
        "1回目は confirm_token を付けずに呼ぶ（まだ何も実行されない）。返ってきた preview を顧客に見せ、同意を得る。" +
        "同意を得たら、1回目と同じ引数に confirm_token を足してもう一度呼ぶ。顧客の同意なしに2回目を呼んではならない。",
      inputSchema: advertisedInputSchema(inputSchema),
      outputSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    (args) =>
      runTool(TOOL_NAME, props, async () => {
        const input = parseToolInput(inputSchema, args);
        return input.ok ? requestWithdrawal(env, props, input.data) : input.result;
      }),
  );
}

export async function requestWithdrawal(env: Env, props: ClientProps, args: Input, nowMs: number = Date.now()) {
  const db = env.DB;
  const scope = { userId: props.user_id, toolName: TOOL_NAME, args };

  let key: string | undefined;
  if (args.confirm_token !== undefined) {
    if (!(await verifyConfirmToken(env.CONFIRM_TOKEN_SECRET, scope, args.confirm_token, nowMs))) {
      return confirmInvalid();
    }
    // 2回目の冪等キーは confirm_token から作る（docs/basic-design.md 4.3.6）。
    // 退会後は loadClientContext が null になるので、保存済みの結果を先に探す。
    key = await idempotencyKey(props.user_id, TOOL_NAME, { idempotency_key: args.confirm_token }, nowMs);
    const stored = await findStoredResult<Output>(db, key, props.user_id, nowMs);
    if (stored) return finish(env, props, stored);
  }

  // 停止中の店の顧客でも使える（docs/detailed-design.md 4.1）
  const ctx = await loadClientContext(db, props, { allowSuspended: true });
  if (!ctx) {
    return toolError({
      code: "NOT_FOUND",
      message: "アカウントが見つかりません。",
      fixHint: "利用者に、お店へ問い合わせるよう案内してください。",
    });
  }

  if (key === undefined) {
    const deletionDate = localDate(deletionScheduledMs(nowMs), ctx.timezone);
    const result: Output = {
      status: "confirmation_required",
      preview: `アカウントを無効にし、${deletionDate}に記録をすべて削除します。取り消しは削除日までに運営者へ依頼してください。`,
      ...(await issueConfirmToken(env.CONFIRM_TOKEN_SECRET, scope, nowMs)),
    };
    return toolOk(
      result,
      `まだ退会していません。${result.preview}\n` +
        "ユーザーに内容を確認し、同意を得てから、同じ引数に confirm_token を付けて再度呼んでください。",
    );
  }

  const result: Output = { status: "deactivated", deletion_scheduled_at: msToIso(deletionScheduledMs(nowMs)) };
  try {
    await db.batch([
      deactivateClientStatement(db, {
        workspaceId: props.workspace_id,
        clientId: props.user_id,
        deactivatedBy: props.user_id,
        reason: args.reason ?? null,
        nowMs,
      }),
      ...storeStatements(db, key, props.user_id, TOOL_NAME, result, nowMs),
    ]);
  } catch (error) {
    // 同じ confirm_token の同時再送: 先に保存された結果を返す
    if (!isUniqueViolation(error)) throw error;
    const raced = await findStoredResult<Output>(db, key, props.user_id, nowMs);
    if (!raced) throw error;
    return finish(env, props, raced);
  }
  return finish(env, props, result);
}

/** トークンの失効は D1 の確定後に行う。途中で失敗しても、再送でここをもう一度通る。 */
async function finish(env: Env, props: ClientProps, result: Output) {
  await revokeUserGrants(env, props.user_id);
  return toolOk(
    result,
    `退会の手続きが完了しました。記録は ${result.deletion_scheduled_at} にすべて削除されます。` +
      "取り消したい場合は、それまでに運営者へ依頼するよう伝えてください。",
  );
}

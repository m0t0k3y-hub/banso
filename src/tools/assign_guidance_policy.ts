import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ProviderProps } from "../auth/props";
import { effectivePolicy, listPolicies } from "../data/guidance-policies";
import { loadProviderContext } from "../data/provider-data";
import { confirmInvalid } from "../lib/confirm-token";
import { commitWithResult } from "../lib/idempotency";
import { msToIso } from "../lib/time";
import { advertisedInputSchema, parseToolInput } from "../lib/tool-input";
import { runTool } from "../lib/tool-log";
import { toolOk } from "../lib/tool-result";
import { policyNotFound, providerUnavailable, requireActiveClient } from "./provider-common";
import { CONFIRM_INSTRUCTION, confirmedKey, findConfirmedResult, isConfirmed, issueConfirmation, type TwoStepCall } from "./two-step";

/** docs/detailed-design.md 4.18 */
export const TOOL_NAME = "assign_guidance_policy";

const inputSchema = z.object({
  client_id: z.uuid().describe("顧客のID。list_clients_status の client_id。"),
  policy_id: z.uuid().nullable().describe("この顧客に使う型のID（list_guidance_policies の id）。null で選択を外し、標準に戻す。"),
  confirm_token: z.string().optional().describe("1回目の結果の confirm_token。利用者が preview に同意したあとの2回目にだけ付ける。"),
  idempotency_key: z.uuid().optional().describe("省略してよい。2回目の再送は confirm_token で見分ける。"),
});

type Input = z.infer<typeof inputSchema>;

const outputSchema = z.object({
  status: z.enum(["confirmation_required", "assigned", "no_change"]),
  client_id: z.string(),
  /** 変更後に使う型。selected が false なら、選んでいないため標準を使う */
  guidance_policy: z.object({ id: z.string(), name: z.string(), selected: z.boolean() }).nullable(),
  preview: z.string().optional(),
  confirm_token: z.string().optional(),
  expires_at: z.string().optional(),
});

type Output = z.infer<typeof outputSchema>;

export function registerAssignGuidancePolicy(server: McpServer, props: ProviderProps, env: Env): void {
  server.registerTool(
    TOOL_NAME,
    {
      title: "顧客の指導方針を選ぶ",
      description:
        "顧客に使うお店の指導方針の型を選ぶ。選んだ型は標準の代わりに使われる（標準と両方は使わない）。null で標準に戻す。" +
        "2回に分けて呼ぶ。1回目は confirm_token なしで呼び（まだ変わらない）、返ってきた preview を利用者に見せて同意を得てから、" +
        "同じ引数に confirm_token を足してもう一度呼ぶ。",
      inputSchema: advertisedInputSchema(inputSchema),
      outputSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    (args) =>
      runTool(TOOL_NAME, props, async () => {
        const input = parseToolInput(inputSchema, args);
        return input.ok ? assignGuidancePolicy(env, props, input.data) : input.result;
      }),
  );
}

export async function assignGuidancePolicy(env: Env, props: ProviderProps, args: Input, nowMs: number = Date.now()) {
  const db = env.DB;
  const call: TwoStepCall = { env, props, toolName: TOOL_NAME, args, nowMs };
  if (!(await loadProviderContext(db, props))) return providerUnavailable();
  const target = await requireActiveClient(db, props, args.client_id, nowMs);
  if (!target.ok) return target.result;
  const { ref, display_name: name } = target.client;
  const done = `${name}さんの指導方針を変えました。`;
  const replay = await findConfirmedResult<Output>(call);
  if (replay) return toolOk(replay, done);

  const [policies, current] = await Promise.all([listPolicies(db, props.workspace_id), effectivePolicy(db, ref)]);
  const next = policies.find((p) => (args.policy_id === null ? p.is_standard : p.id === args.policy_id));
  if (args.policy_id !== null && !next) return policyNotFound();

  const base = {
    client_id: args.client_id,
    guidance_policy: next ? { id: next.id, name: next.name, selected: args.policy_id !== null } : null,
  };
  const selectedId = current?.selected ? current.id : null;
  // 確認文に出した型の中身や、今の選択が確認のあとで変わっていたら、確認からやり直す
  const state = { name, selected: selectedId, current: current?.id ?? null, next: next ? [next.id, next.version] : null };
  if (args.confirm_token === undefined) {
    if (selectedId === args.policy_id) {
      return toolOk({ status: "no_change", ...base } satisfies Output, "すでに指定のとおりです。変更はありません。");
    }
    const label = (p: { name: string } | null | undefined, selected: boolean) => (p ? `「${p.name}」${selected ? "" : "（標準）"}` : "なし");
    const preview = [
      `${name}さんのAIに使う指導方針の型を、次のように変えます（${name}さんが読む可能性があります）。`,
      `${label(current, current?.selected ?? false)} → ${label(next, args.policy_id !== null)}`,
      next ? `本文:\n${next.body}` : "標準がまだ決まっていないため、指導方針の型なしになります。",
    ].join("\n");
    const result: Output = { status: "confirmation_required", ...base, preview, ...(await issueConfirmation(call, state)) };
    return toolOk(result, `${preview}\n${CONFIRM_INSTRUCTION}本文は要約や言い換えをせず、そのまま見せてください。`);
  }
  if (!(await isConfirmed(call, state))) return confirmInvalid();

  const update = db
    .prepare("UPDATE client_profiles SET guidance_policy_id = ?, updated_at = ? WHERE workspace_id = ? AND client_id = ?")
    .bind(args.policy_id, msToIso(nowMs), ref.workspace_id, ref.user_id);
  const result: Output = { status: "assigned", ...base };
  const key = await confirmedKey(call);
  const saved = await commitWithResult(db, [update], { key, userId: props.user_id, toolName: TOOL_NAME, result }, nowMs);
  return toolOk(saved, done);
}

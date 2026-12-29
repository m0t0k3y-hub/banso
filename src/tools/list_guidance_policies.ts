import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ProviderProps } from "../auth/props";
import { clientsUsing, listPolicies, MAX_POLICIES, policyClients, policyHistory } from "../data/guidance-policies";
import { loadProviderContext } from "../data/provider-data";
import { advertisedInputSchema, parseToolInput } from "../lib/tool-input";
import { runTool } from "../lib/tool-log";
import { toolOk } from "../lib/tool-result";
import { policyNotFound, providerUnavailable } from "./provider-common";

/** docs/detailed-design.md 4.16 */
export const TOOL_NAME = "list_guidance_policies";

const HISTORY_VERSIONS = 5;
const EXCERPT_CHARS = 100;

const inputSchema = z.object({
  policy_id: z.uuid().optional().describe(`型のID。指定すると、その型の本文の全文と直近${HISTORY_VERSIONS}版の履歴も detail に返す。`),
});

type Input = z.infer<typeof inputSchema>;

const outputSchema = z.object({
  policies: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      is_standard: z.boolean(),
      /** 本文の先頭 */
      excerpt: z.string(),
      version: z.number().int(),
      updated_at: z.string(),
      /** この型を使っている顧客の数（標準は、型を選んでいない顧客を含む。スタッフには自分の担当だけ） */
      client_count: z.number().int(),
    }),
  ),
  policies_limit: z.number().int(),
  detail: z
    .object({
      id: z.string(),
      name: z.string(),
      body: z.string(),
      history: z.array(
        z.object({
          version: z.number().int(),
          name: z.string(),
          body: z.string(),
          changed_by: z.string(),
          change_reason: z.string().nullable(),
          created_at: z.string(),
        }),
      ),
    })
    .optional(),
});

type Output = z.infer<typeof outputSchema>;

export function registerListGuidancePolicies(server: McpServer, props: ProviderProps, db: D1Database): void {
  server.registerTool(
    TOOL_NAME,
    {
      title: "お店の指導方針の一覧",
      description:
        "お店の指導方針の型の一覧を返す。型は顧客側のAIへの指示で、顧客ごとに1つ選べる。選んでいない顧客には標準（is_standard）を使う。" +
        "本文の全文や変更履歴を見るときは policy_id を指定する。" +
        "型を作る・直す・消すのは manage_guidance_policy（オーナーだけ）、顧客に選ぶのは assign_guidance_policy。",
      inputSchema: advertisedInputSchema(inputSchema),
      outputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args) =>
      runTool(TOOL_NAME, props, async () => {
        const input = parseToolInput(inputSchema, args);
        return input.ok ? listGuidancePolicies(db, props, input.data) : input.result;
      }),
  );
}

export async function listGuidancePolicies(db: D1Database, props: ProviderProps, args: Input, nowMs: number = Date.now()) {
  if (!(await loadProviderContext(db, props))) return providerUnavailable();
  const [policies, clients] = await Promise.all([listPolicies(db, props.workspace_id), policyClients(db, props, nowMs)]);
  const result: Output = {
    policies: policies.map((p) => ({
      id: p.id,
      name: p.name,
      is_standard: p.is_standard,
      excerpt: p.body.slice(0, EXCERPT_CHARS),
      version: p.version,
      updated_at: p.updated_at,
      client_count: clientsUsing(clients, p).length,
    })),
    policies_limit: MAX_POLICIES,
  };
  if (args.policy_id !== undefined) {
    const policy = policies.find((p) => p.id === args.policy_id);
    if (!policy) return policyNotFound();
    const history = await policyHistory(db, props.workspace_id, policy.id, HISTORY_VERSIONS);
    result.detail = { id: policy.id, name: policy.name, body: policy.body, history };
  }
  const standard = policies.find((p) => p.is_standard);
  return toolOk(
    result,
    policies.length === 0
      ? "お店の指導方針はまだありません。"
      : `お店の指導方針の型が${policies.length}件あります。${standard ? `標準は「${standard.name}」です。` : "標準は決まっていません。"}`,
  );
}

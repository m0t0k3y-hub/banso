import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ProviderProps } from "../auth/props";
import {
  clientsUsing,
  listPolicies,
  MAX_POLICIES,
  POLICY_BODY_MAX,
  POLICY_NAME_MAX,
  policyClients,
  type PolicyRow,
} from "../data/guidance-policies";
import { loadProviderContext } from "../data/provider-data";
import { confirmInvalid } from "../lib/confirm-token";
import { commitWithResult, isUniqueViolation } from "../lib/idempotency";
import { uuidv7 } from "../lib/ids";
import { msToIso } from "../lib/time";
import { advertisedInputSchema, parseToolInput } from "../lib/tool-input";
import { runTool } from "../lib/tool-log";
import { toolError, toolOk } from "../lib/tool-result";
import { ownerOnly, policyNotFound, providerUnavailable, validationFailed } from "./provider-common";
import { CONFIRM_INSTRUCTION, confirmedKey, findConfirmedResult, isConfirmed, issueConfirmation, type TwoStepCall } from "./two-step";

/** docs/detailed-design.md 4.17 */
export const TOOL_NAME = "manage_guidance_policy";

const inputSchema = z.object({
  action: z.enum(["create", "update", "delete"]).describe("create は型を作る、update は直す、delete は消す。"),
  policy_id: z.uuid().optional().describe("update と delete で必須。list_guidance_policies の id。"),
  name: z.string().trim().min(1).max(POLICY_NAME_MAX).optional().describe("create で必須。型の名前（例「減量向け」）。顧客も読む可能性がある。"),
  body: z
    .string()
    .trim()
    .min(1)
    .max(POLICY_BODY_MAX)
    .optional()
    .describe("create で必須。顧客側のAIへの指導方針の本文。update では全体を置き換えるので、残す部分も含めて渡す。顧客も読む可能性がある。"),
  is_standard: z
    .boolean()
    .optional()
    .describe("true で、この型を標準（型を選んでいない顧客全員に使う型）にする。前の標準は標準でなくなる。false で標準から外す。"),
  change_reason: z.string().max(200).optional().describe("名前か本文を変える理由（任意）。履歴に残る。"),
  confirm_token: z.string().optional().describe("1回目の結果の confirm_token。利用者が preview に同意したあとの2回目にだけ付ける。"),
  idempotency_key: z.uuid().optional().describe("省略してよい。2回目の再送は confirm_token で見分ける。"),
});

type Input = z.infer<typeof inputSchema>;

const outputSchema = z.object({
  status: z.enum(["confirmation_required", "created", "updated", "deleted", "no_change"]),
  policy: z
    .object({ id: z.string(), name: z.string(), body: z.string(), version: z.number().int(), is_standard: z.boolean() })
    .optional(),
  preview: z.string().optional(),
  confirm_token: z.string().optional(),
  expires_at: z.string().optional(),
});

type Output = z.infer<typeof outputSchema>;

const DONE = { created: "型を作りました。", updated: "型を変えました。", deleted: "型を消しました。" } as const;
const doneMessage = (r: Output) => DONE[r.status as keyof typeof DONE];

export function registerManageGuidancePolicy(server: McpServer, props: ProviderProps, env: Env): void {
  server.registerTool(
    TOOL_NAME,
    {
      title: "お店の指導方針の管理",
      description:
        "お店の指導方針の型を作る・直す・消す。標準の指定もここで行う。オーナーだけが使える。どの操作も2回に分けて呼ぶ。" +
        "1回目は confirm_token なしで呼び（まだ変わらない）、返ってきた preview の本文を要約や言い換えをせず利用者に見せて同意を得てから、" +
        "同じ引数に confirm_token を足してもう一度呼ぶ。" +
        "直した内容は、その型を使う顧客全員のAIにすぐ反映される。安全ルール（受診の優先など）を緩める内容は書いても無効なので、書かない。" +
        "前の内容に戻すときは、list_guidance_policies の履歴の本文を渡して update する。顧客1人の一時的な配慮は set_timed_message を使う。",
      inputSchema: advertisedInputSchema(inputSchema),
      outputSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    (args) =>
      runTool(TOOL_NAME, props, async () => {
        const input = parseToolInput(inputSchema, args);
        return input.ok ? manageGuidancePolicy(env, props, input.data) : input.result;
      }),
  );
}

interface Plan {
  /** 確認文の前提になった状態。確認のあとで変わっていたら、確認からやり直す */
  state: unknown;
  preview: string;
  statements: D1PreparedStatement[];
  result: Output;
}

export async function manageGuidancePolicy(env: Env, props: ProviderProps, args: Input, nowMs: number = Date.now()) {
  const db = env.DB;
  const call: TwoStepCall = { env, props, toolName: TOOL_NAME, args, nowMs };
  if (!(await loadProviderContext(db, props))) return providerUnavailable();
  if (props.provider_role !== "owner") {
    return ownerOnly("指導方針の型を変えられるのは、オーナーだけです。", "オーナーに依頼するよう案内してください。顧客に型を選ぶのは assign_guidance_policy でできます。", "action");
  }
  const replay = await findConfirmedResult<Output>(call);
  if (replay) return toolOk(replay, doneMessage(replay));

  const required = args.action === "create" ? (["name", "body"] as const) : (["policy_id"] as const);
  const issues = required
    .filter((field) => args[field] === undefined)
    .map((path) => ({ path: path as string, message: `action が ${args.action} のときは必須です` }));
  if (args.action === "create" && args.policy_id !== undefined) {
    issues.push({ path: "policy_id", message: "create では指定できません。直すときは action を update にしてください" });
  }
  if (issues.length > 0) return validationFailed(issues);

  const [policies, clients] = await Promise.all([listPolicies(db, props.workspace_id), policyClients(db, props, nowMs)]);
  const current = policies.find((p) => p.id === args.policy_id);
  if (args.action !== "create" && !current) return policyNotFound();
  if (args.name !== undefined && args.action !== "delete" && policies.some((p) => p.name === args.name && p.id !== current?.id)) {
    return validationFailed([{ path: "name", message: "同じ名前の型があります。別の名前にしてください" }]);
  }
  if (args.action === "create" && policies.length >= MAX_POLICIES) {
    return toolError({
      code: "LIMIT_EXCEEDED",
      message: `指導方針の型は、1つの店に${MAX_POLICIES}件までです。`,
      fixHint: "list_guidance_policies の一覧を利用者に見せ、使っていない型を消してから作ってください。",
    });
  }

  const now = msToIso(nowMs);
  let plan: Plan;
  if (args.action === "delete") {
    const selected = clients.filter((c) => c.guidance_policy_id === current!.id);
    const others = policies.find((p) => p.is_standard && p.id !== current!.id);
    const fallback = others ? `標準の「${others.name}」に変わります` : "指導方針の型なしになります";
    plan = {
      state: { version: current!.version, is_standard: current!.is_standard, standard: others?.id ?? null, clients: selected.map((c) => c.id) },
      preview: [
        `指導方針の型「${current!.name}」を消します。`,
        ...(current!.is_standard ? ["この型は標準です。消すと標準がなくなり、型を選んでいない顧客には型が使われなくなります。"] : []),
        ...(selected.length > 0
          ? [`この型を選んでいる次の${selected.length}人は、${fallback}。`, ...selected.map((c) => `・${c.display_name}`)]
          : ["この型を選んでいる顧客はいません。"]),
      ].join("\n"),
      statements: [
        // 退会済みで復旧できる顧客も含めて外す
        db
          .prepare("UPDATE client_profiles SET guidance_policy_id = NULL, updated_at = ? WHERE workspace_id = ? AND guidance_policy_id = ?")
          .bind(now, props.workspace_id, current!.id),
        db
          .prepare("UPDATE guidance_policies SET is_standard = 0, deleted_at = ?, updated_at = ? WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL")
          .bind(now, now, current!.id, props.workspace_id),
      ],
      result: { status: "deleted" },
    };
  } else {
    const id = current?.id ?? uuidv7(nowMs);
    const next = {
      id,
      name: args.name ?? current!.name,
      body: args.body ?? current!.body,
      is_standard: args.is_standard ?? current?.is_standard ?? false,
    };
    const contentChanged = !current || next.name !== current.name || next.body !== current.body;
    const standardChanged = next.is_standard !== (current?.is_standard ?? false);
    const version = (current?.version ?? 0) + (contentChanged ? 1 : 0);
    if (!contentChanged && !standardChanged) {
      if (args.confirm_token !== undefined) return confirmInvalid();
      return toolOk({ status: "no_change", policy: { ...next, version } } satisfies Output, "すでに指定のとおりの内容です。変更はありません。");
    }
    const standard = policies.find((p) => p.is_standard);
    const affected = clientsUsing(clients, next).length;
    plan = {
      state: { current: current ? { version: current.version, is_standard: current.is_standard } : null, standard: standard?.id ?? null },
      preview: describeSave(current, next, standard, affected),
      statements: [
        ...(standardChanged && next.is_standard
          ? [
              db
                .prepare("UPDATE guidance_policies SET is_standard = 0, updated_at = ? WHERE workspace_id = ? AND is_standard = 1")
                .bind(now, props.workspace_id),
            ]
          : []),
        current
          ? db
              .prepare("UPDATE guidance_policies SET name = ?, is_standard = ?, updated_at = ? WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL")
              .bind(next.name, next.is_standard ? 1 : 0, now, id, props.workspace_id)
          : db
              .prepare("INSERT INTO guidance_policies (id, workspace_id, name, is_standard, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
              .bind(id, props.workspace_id, next.name, next.is_standard ? 1 : 0, now, now),
        ...(contentChanged
          ? [
              db
                .prepare(
                  `INSERT INTO guidance_policy_versions (policy_id, version, name, body, changed_by, change_reason, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?)`,
                )
                .bind(id, version, next.name, next.body, props.user_id, args.change_reason || null, now),
            ]
          : []),
      ],
      result: { status: current ? "updated" : "created", policy: { ...next, version } },
    };
  }

  if (args.confirm_token === undefined) {
    const result: Output = { status: "confirmation_required", preview: plan.preview, ...(await issueConfirmation(call, plan.state)) };
    return toolOk(result, `${plan.preview}\n${CONFIRM_INSTRUCTION}本文は要約や言い換えをせず、そのまま見せてください。`);
  }
  if (!(await isConfirmed(call, plan.state))) return confirmInvalid();
  const stored = { key: await confirmedKey(call), userId: props.user_id, toolName: TOOL_NAME, result: plan.result };
  try {
    const saved = await commitWithResult(db, plan.statements, stored, nowMs);
    return toolOk(saved, doneMessage(saved));
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    return toolError({
      code: "CONFLICT",
      message: "同時に別の変更があったため、変更しませんでした。",
      fixHint: "confirm_token を付けずにもう一度呼び、最新の内容で確認からやり直してください。",
    });
  }
}

function describeSave(
  current: PolicyRow | undefined,
  next: Pick<PolicyRow, "name" | "body" | "is_standard">,
  standard: PolicyRow | undefined,
  affected: number,
): string {
  const lines = [current ? `指導方針の型「${current.name}」を、次のように変えます。` : `指導方針の型「${next.name}」を作ります。`];
  if (current && next.name !== current.name) lines.push(`名前: ${current.name} → ${next.name}`);
  if (current && next.body !== current.body) lines.push(`今の本文:\n${current.body}`, `新しい本文:\n${next.body}`);
  if (!current) lines.push(`本文:\n${next.body}`);
  if (next.is_standard && !current?.is_standard) {
    lines.push(standard ? `標準を「${standard.name}」からこの型に替えます。` : "この型を標準にします。", "標準は、型を選んでいない顧客全員に使われます。");
  } else if (!next.is_standard && current?.is_standard) {
    lines.push("この型を標準から外します。標準がなくなり、型を選んでいない顧客には型が使われなくなります。");
  }
  lines.push(affected > 0 ? `この型を使う顧客: ${affected}人（読む可能性があります）` : "この型を使う顧客は、まだいません（使う顧客は読む可能性があります）。");
  return lines.join("\n");
}

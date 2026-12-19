import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ProviderProps } from "../auth/props";
import { loadProviderContext, programVersions } from "../data/provider-data";
import { attributeKeysOf, attributesSchemas, validateAttributes } from "../domains";
import { confirmInvalid } from "../lib/confirm-token";
import { commitWithResult, findStoredResult, idempotencyKey, isUniqueViolation } from "../lib/idempotency";
import { uuidv7 } from "../lib/ids";
import { msToIso } from "../lib/time";
import { advertisedInputSchema, parseToolInput } from "../lib/tool-input";
import { runTool } from "../lib/tool-log";
import { toolError, toolOk } from "../lib/tool-result";
import type { DomainType } from "../skills";
import { programChanges } from "./program-changes";
import { providerUnavailable, requireActiveClient, validationFailed } from "./provider-common";
import { CONFIRM_INSTRUCTION, confirmedKey, findConfirmedResult, isConfirmed, issueConfirmation } from "./two-step";

/** docs/detailed-design.md 4.9 */
export const TOOL_NAME = "update_client_program";

const ATTRIBUTE_GUIDE = (Object.keys(attributesSchemas) as DomainType[])
  .map((domain) => `${domain}: ${attributeKeysOf(domain).join(", ")}`)
  .join(" / ");

const inputSchema = z.object({
  client_id: z.uuid().describe("顧客のID。list_clients_status の client_id。"),
  attributes: z
    .record(z.string(), z.unknown())
    .optional()
    .describe(`目標値・属性。変える項目だけを渡す。null を渡した項目は削除する。使える項目（業種別）: ${ATTRIBUTE_GUIDE}`),
  plan_text: z
    .string()
    .max(2000)
    .nullable()
    .optional()
    .describe("指導メニュー・方針の本文。全体を置き換える。顧客にも渡る。null で削除。"),
  provider_note: z
    .string()
    .max(2000)
    .nullable()
    .optional()
    .describe("事業者だけが見るメモ。全体を置き換える。顧客には渡らない。null で削除。"),
  display_name: z.string().trim().min(1).max(50).optional().describe("顧客の表示名。"),
  change_reason: z.string().max(200).optional().describe("目標・メニューを変える理由（任意）。変更履歴に残る。"),
  confirm_token: z.string().optional().describe("1回目の結果の confirm_token。利用者が preview に同意したあとの2回目にだけ付ける。"),
  idempotency_key: z.uuid().optional().describe("同じ操作の再送を見分けるための UUID（任意）。"),
});

type Input = z.infer<typeof inputSchema>;

const outputSchema = z.object({
  status: z.enum(["confirmation_required", "updated", "no_change"]),
  client_id: z.string(),
  changes: z.array(z.object({ field: z.string(), old: z.unknown(), new: z.unknown() })),
  /** 変更後（確認待ちなら現在）の目標の版 */
  program_version: z.number().int(),
  preview: z.string().optional(),
  confirm_token: z.string().optional(),
  expires_at: z.string().optional(),
});

type Output = z.infer<typeof outputSchema>;

export function registerUpdateClientProgram(server: McpServer, props: ProviderProps, env: Env): void {
  server.registerTool(
    TOOL_NAME,
    {
      title: "目標・メニューの更新",
      description:
        "顧客の目標値（attributes）、指導メニュー（plan_text）、事業者メモ（provider_note）、表示名を変える。" +
        "attributes か plan_text を変えるときは2回に分けて呼ぶ。1回目は confirm_token なしで呼び（まだ変わらない）、" +
        "返ってきた preview を利用者に見せて同意を得てから、同じ引数に confirm_token を足してもう一度呼ぶ。" +
        "attributes と plan_text は顧客も読む。顧客への評価や内部の情報は provider_note に書く。",
      inputSchema: advertisedInputSchema(inputSchema),
      outputSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    (args) =>
      runTool(TOOL_NAME, props, async () => {
        const input = parseToolInput(inputSchema, args);
        return input.ok ? updateClientProgram(env, props, input.data) : input.result;
      }),
  );
}

export async function updateClientProgram(env: Env, props: ProviderProps, args: Input, nowMs: number = Date.now()) {
  const db = env.DB;
  const call = { env, props, toolName: TOOL_NAME, args, nowMs };
  const ctx = await loadProviderContext(db, props);
  if (!ctx) return providerUnavailable();
  const replay = await findConfirmedResult<Output>(call);
  if (replay) return toolOk(replay, "変更しました。");

  if ([args.attributes, args.plan_text, args.provider_note, args.display_name].every((v) => v === undefined)) {
    return validationFailed([
      { path: "attributes", message: "attributes / plan_text / provider_note / display_name のどれかを指定してください" },
    ]);
  }
  const target = await requireActiveClient(db, props, args.client_id, nowMs);
  if (!target.ok) return target.result;
  const { client } = target;

  const [stored] = await programVersions(db, client.ref, 1);
  const current = { version: stored?.version ?? 0, attributes: stored?.attributes ?? {}, plan_text: stored?.plan_text ?? null };

  const unknown = Object.keys(args.attributes ?? {}).filter((key) => !attributeKeysOf(ctx.domainType).includes(key));
  if (unknown.length > 0) {
    const message = `定義されていない項目です。使える項目: ${attributeKeysOf(ctx.domainType).join(", ")}`;
    return validationFailed(unknown.map((key) => ({ path: `attributes.${key}`, message })));
  }
  const merged = Object.fromEntries(
    Object.entries({ ...current.attributes, ...args.attributes }).filter(([, value]) => value !== null),
  );
  if (args.attributes !== undefined) {
    const issues = validateAttributes(ctx.domainType, merged);
    if (issues.length > 0) return validationFailed(issues);
  }
  const next = { attributes: merged, plan_text: args.plan_text === undefined ? current.plan_text : args.plan_text || null };

  const program = programChanges(current, next);
  const direct: Output["changes"] = [];
  const note = args.provider_note === undefined ? client.provider_note : args.provider_note || null;
  if (note !== client.provider_note) direct.push({ field: "provider_note", old: client.provider_note, new: note });
  const name = args.display_name ?? client.display_name;
  if (name !== client.display_name) direct.push({ field: "display_name", old: client.display_name, new: name });
  const changes = [...program, ...direct];
  const base = { client_id: args.client_id, changes, program_version: current.version };

  if (program.length > 0) {
    // 確認文は「現在の値 → 新しい値」なので、現在の版と、上書きされる値が変わっていたら確認からやり直す
    const state = { version: current.version, direct };
    if (args.confirm_token === undefined) {
      const preview = [`${client.display_name}さんの内容を、次のように変えます。`, ...changes.map(describeChange)].join("\n");
      const result: Output = { status: "confirmation_required", ...base, preview, ...(await issueConfirmation(call, state)) };
      return toolOk(result, `${preview}\n${CONFIRM_INSTRUCTION}`);
    }
    if (!(await isConfirmed(call, state))) return confirmInvalid();
  } else if (args.confirm_token !== undefined) {
    return confirmInvalid();
  }

  // 確認なしの変更は「この値にする」操作なので、同じ引数を何度送っても結果は同じ。自動の冪等キーは使わない
  // （A → B → A と戻したとき、最後の A が再送とみなされて無視されるのを防ぐ）。
  let key: string | undefined;
  if (program.length > 0) key = await confirmedKey(call);
  else if (args.idempotency_key !== undefined) {
    key = await idempotencyKey(props.user_id, TOOL_NAME, args, nowMs);
    const saved = await findStoredResult<Output>(db, key, props.user_id, nowMs);
    if (saved) return toolOk(saved, "変更しました。");
  }
  if (changes.length === 0) {
    return toolOk({ status: "no_change", ...base } satisfies Output, "すでに指定のとおりの内容です。変更はありません。");
  }

  const now = msToIso(nowMs);
  const { workspace_id, user_id } = client.ref;
  const statements: D1PreparedStatement[] = [];
  if (program.length > 0) {
    statements.push(
      db
        .prepare(
          `INSERT INTO programs (id, workspace_id, client_id, version, attributes_json, plan_text, changed_by, change_reason, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          uuidv7(nowMs),
          workspace_id,
          user_id,
          current.version + 1,
          JSON.stringify(next.attributes),
          next.plan_text,
          props.user_id,
          args.change_reason || null,
          now,
        ),
    );
  }
  if (note !== client.provider_note) {
    statements.push(
      db
        .prepare("UPDATE client_profiles SET provider_note = ?, updated_at = ? WHERE workspace_id = ? AND client_id = ?")
        .bind(note, now, workspace_id, user_id),
    );
  }
  if (name !== client.display_name) {
    statements.push(
      db
        .prepare("UPDATE users SET display_name = ?, updated_at = ? WHERE workspace_id = ? AND id = ? AND role = 'client'")
        .bind(name, now, workspace_id, user_id),
    );
  }

  const result: Output = { status: "updated", ...base, program_version: current.version + (program.length > 0 ? 1 : 0) };
  try {
    if (key === undefined) {
      await db.batch(statements);
      return toolOk(result, "変更しました。");
    }
    const saved = await commitWithResult(db, statements, { key, userId: props.user_id, toolName: TOOL_NAME, result }, nowMs);
    return toolOk(saved, "変更しました。");
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    return toolError({
      code: "CONFLICT",
      message: "ほかの人が同時に目標を変更したため、変更しませんでした。",
      fixHint: "confirm_token を付けずにもう一度呼び、最新の内容で確認からやり直してください。",
    });
  }
}

function describeChange(change: { field: string; old: unknown; new: unknown }): string {
  return `・${change.field}: ${showValue(change.old)} → ${showValue(change.new)}`;
}

function showValue(value: unknown): string {
  if (value === null || value === undefined) return "（なし）";
  if (Array.isArray(value)) return value.length > 0 ? value.join("、") : "（なし）";
  return String(value);
}

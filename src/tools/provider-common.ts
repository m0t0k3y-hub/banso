import type { CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ProviderProps } from "../auth/props";
import { type ClientRecord, type Deactivated, findClient } from "../data/provider-data";
import { deletionScheduledMs } from "../data/deactivate-client";
import { msToIso } from "../lib/time";
import { toolError } from "../lib/tool-result";

/** 退会・契約終了の情報（docs/detailed-design.md 4.7）。有効な顧客には付けない。 */
export const deactivationSchema = {
  deactivated_at: z.string().optional(),
  deletion_scheduled_at: z.string().optional(),
  deactivation_reason: z.string().nullable().optional(),
  deactivated_by_role: z.enum(["client", "provider"]).nullable().optional(),
};

export function deactivationInfo(row: Deactivated) {
  if (!row.deactivated_at) return {};
  return {
    deactivated_at: row.deactivated_at,
    deletion_scheduled_at: msToIso(deletionScheduledMs(Date.parse(row.deactivated_at))),
    deactivation_reason: row.deactivation_reason,
    deactivated_by_role: row.deactivated_by_role,
  };
}

export function providerUnavailable() {
  return toolError({
    code: "NOT_FOUND",
    message: "事業者アカウントを利用できません。",
    fixHint: "アカウントが無効か、お店の利用が停止中です。利用者に、オーナーまたは運営者へ問い合わせるよう案内してください。",
  });
}

export function clientNotFound() {
  return toolError({
    code: "NOT_FOUND",
    message: "顧客が見つかりません。",
    fixHint: "list_clients_status の name_query で探し、返ってきた client_id を指定してください。",
    fields: ["client_id"],
  });
}

export function validationFailed(issues: readonly { path: string; message: string }[]) {
  return toolError({
    code: "VALIDATION_FAILED",
    message: "内容に不備があったため、実行しませんでした。",
    fixHint: `次の項目を直して、もう一度呼んでください。${issues.map((i) => `${i.path}: ${i.message}`).join(" / ")}`,
    fields: [...new Set(issues.map((i) => i.path))],
  });
}

export function ownerOnly(message: string, fixHint: string, field: string) {
  return toolError({ code: "FORBIDDEN_ACTION", message, fixHint, fields: [field] });
}

export function providerNotFound(field: string) {
  return toolError({
    code: "NOT_FOUND",
    message: "事業者が見つからないか、無効になっています。",
    fixHint: "list_clients_status の assigned_provider.id など、同じ店の有効な事業者のIDを指定してください。",
    fields: [field],
  });
}

export function policyNotFound() {
  return toolError({
    code: "NOT_FOUND",
    message: "指導方針の型が見つかりません。",
    fixHint: "list_guidance_policies を呼び、返ってきた型の id を指定してください。",
    fields: ["policy_id"],
  });
}

export function planNotFound() {
  return toolError({
    code: "NOT_FOUND",
    message: "この顧客には有効な計画がありません。",
    fixHint: "計画を作るときは save_client_plan を使ってください。",
    fields: ["client_id"],
  });
}

/** 計画を使えない業種 */
export function plansUnsupported() {
  return toolError({
    code: "FORBIDDEN_ACTION",
    message: "この業種では、まだ長期の計画を使えません。",
    fixHint: "update_client_program の attributes と plan_text を使うよう案内してください。",
  });
}

export function planConflict() {
  return toolError({
    code: "CONFLICT",
    message: "ほかの人が同時に計画を変更したため、変更しませんでした。",
    fixHint: "confirm_token を付けずにもう一度呼び、最新の内容で確認からやり直してください。",
  });
}

/** 書き込みの対象にする顧客。権限外は NOT_FOUND、退会・契約終了済みは CONFLICT。 */
export async function requireActiveClient(
  db: D1Database,
  props: ProviderProps,
  clientId: string,
  nowMs: number,
): Promise<{ ok: true; client: ClientRecord } | { ok: false; result: CallToolResult }> {
  const client = await findClient(db, props, clientId, nowMs);
  if (!client) return { ok: false, result: clientNotFound() };
  if (client.status !== "active") {
    return {
      ok: false,
      result: toolError({
        code: "CONFLICT",
        message: "この顧客は退会・契約終了済みのため、変更できません。",
        fixHint: "元に戻すには、削除予定日までに運営者へ依頼するよう案内してください。",
        fields: ["client_id"],
      }),
    };
  }
  return { ok: true, client };
}

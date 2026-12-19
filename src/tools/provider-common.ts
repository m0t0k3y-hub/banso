import { z } from "zod";
import type { Deactivated } from "../data/provider-data";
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

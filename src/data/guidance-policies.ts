import type { ProviderProps } from "../auth/props";
import type { ClientRef } from "./client-data";
import { clientScope } from "./provider-data";

/** お店の指導方針の型（docs/detailed-design.md 2.7・15章） */

export const MAX_POLICIES = 20;
export const POLICY_NAME_MAX = 30;
export const POLICY_BODY_MAX = 2000;

export interface PolicyRow {
  id: string;
  name: string;
  body: string;
  version: number;
  is_standard: boolean;
  updated_at: string;
}

type RawPolicy = Omit<PolicyRow, "is_standard"> & { is_standard: number };
const toPolicy = (row: RawPolicy): PolicyRow => ({ ...row, is_standard: row.is_standard === 1 });

const COLUMNS = "g.id, g.name, v.body, v.version, g.is_standard, v.created_at AS updated_at";
const LATEST_VERSION = `JOIN guidance_policy_versions v ON v.policy_id = g.id
  AND v.version = (SELECT MAX(x.version) FROM guidance_policy_versions x WHERE x.policy_id = g.id)`;

/** 店の型を、標準を先頭に、作った順で */
export async function listPolicies(db: D1Database, workspaceId: string): Promise<PolicyRow[]> {
  const { results } = await db
    .prepare(
      `SELECT ${COLUMNS} FROM guidance_policies g ${LATEST_VERSION}
        WHERE g.workspace_id = ? AND g.deleted_at IS NULL ORDER BY g.is_standard DESC, g.id`,
    )
    .bind(workspaceId)
    .all<RawPolicy>();
  return results.map(toPolicy);
}

export interface PolicyVersionRow {
  version: number;
  name: string;
  body: string;
  changed_by: string;
  change_reason: string | null;
  created_at: string;
}

export async function policyHistory(db: D1Database, workspaceId: string, policyId: string, limit: number): Promise<PolicyVersionRow[]> {
  const { results } = await db
    .prepare(
      `SELECT v.version, v.name, v.body, u.display_name AS changed_by, v.change_reason, v.created_at
         FROM guidance_policies g JOIN guidance_policy_versions v ON v.policy_id = g.id JOIN users u ON u.id = v.changed_by
        WHERE g.workspace_id = ? AND g.id = ? ORDER BY v.version DESC LIMIT ?`,
    )
    .bind(workspaceId, policyId, limit)
    .all<PolicyVersionRow>();
  return results;
}

export interface EffectivePolicy extends PolicyRow {
  /** この顧客に選んだ型なら true、選んでいないため標準を使っているなら false */
  selected: boolean;
}

/** その顧客に使う型。選んだ型、なければ標準、標準もなければ null */
export async function effectivePolicy(db: D1Database, ref: ClientRef): Promise<EffectivePolicy | null> {
  const row = await db
    .prepare(
      `SELECT ${COLUMNS}, g.id = COALESCE(cp.guidance_policy_id, '') AS selected
         FROM client_profiles cp
         JOIN guidance_policies g ON g.workspace_id = cp.workspace_id AND g.deleted_at IS NULL
          AND (g.id = cp.guidance_policy_id OR g.is_standard = 1)
         ${LATEST_VERSION}
        WHERE cp.workspace_id = ? AND cp.client_id = ?
        ORDER BY selected DESC LIMIT 1`,
    )
    .bind(ref.workspace_id, ref.user_id)
    .first<RawPolicy & { selected: number }>();
  return row && { ...toPolicy(row), selected: row.selected === 1 };
}

export interface PolicyClient {
  id: string;
  display_name: string;
  guidance_policy_id: string | null;
}

/** 見てよい範囲の有効な顧客と、選んだ型 */
export async function policyClients(db: D1Database, props: ProviderProps, nowMs: number): Promise<PolicyClient[]> {
  const scope = clientScope(props, nowMs);
  const { results } = await db
    .prepare(
      `SELECT u.id, u.display_name, cp.guidance_policy_id FROM ${scope.from}
        WHERE ${scope.where} AND u.status = 'active' ORDER BY u.id`,
    )
    .bind(...scope.binds)
    .all<PolicyClient>();
  return results;
}

/** その型を使う顧客（標準なら、型を選んでいない顧客を含む） */
export function clientsUsing(clients: readonly PolicyClient[], policy: Pick<PolicyRow, "id" | "is_standard">): PolicyClient[] {
  return clients.filter((c) => (c.guidance_policy_id === null ? policy.is_standard : c.guidance_policy_id === policy.id));
}

import { msToIso } from "../lib/time";

/** 無効化から物理削除までの日数（docs/basic-design.md 6.3） */
export const DELETION_GRACE_MS = 30 * 24 * 60 * 60 * 1000;

export function deletionScheduledMs(deactivatedMs: number): number {
  return deactivatedMs + DELETION_GRACE_MS;
}

export interface Deactivation {
  workspaceId: string;
  clientId: string;
  /** 退会は本人、契約終了は事業者 */
  deactivatedBy: string;
  reason: string | null;
  nowMs: number;
}

/** 顧客を無効化する文。すでに無効なら何も変えない（最初の無効化日時を保つ）。 */
export function deactivateClientStatement(db: D1Database, d: Deactivation): D1PreparedStatement {
  const now = msToIso(d.nowMs);
  return db
    .prepare(
      `UPDATE users
          SET status = 'deactivated', deactivated_at = ?, deactivated_by = ?, deactivation_reason = ?, updated_at = ?
        WHERE id = ? AND workspace_id = ? AND role = 'client' AND status = 'active'`,
    )
    .bind(now, d.deactivatedBy, d.reason, now, d.clientId, d.workspaceId);
}

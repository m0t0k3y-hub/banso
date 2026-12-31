import type { ProviderProps } from "../auth/props";
import { type ConditionLevel, isDomainType } from "../domains";
import { msToIso } from "../lib/time";
import type { DomainType } from "../skills";
import type { StampColumns } from "../stamps";
import type { ClientRef } from "./client-data";
import { DELETION_GRACE_MS } from "./deactivate-client";
import { STAMP_COLUMNS, STAMP_JOIN } from "./stamps";

/**
 * 事業者用エンドポイントのクエリ（docs/basic-design.md 6.1）。
 * 顧客は必ず clientScope を通して引く。オーナーは店の全顧客、スタッフは自分の担当だけ。
 * provider_role は props からのみ取る。
 */

export interface ProviderContext {
  workspaceName: string;
  timezone: string;
  domainType: DomainType;
  inactivityAlertDays: number;
}

/** 店の設定。事業者本人が無効、または店が停止中なら null */
export async function loadProviderContext(db: D1Database, props: ProviderProps): Promise<ProviderContext | null> {
  const row = await db
    .prepare(
      `SELECT w.name, w.timezone, w.domain_type, w.inactivity_alert_days
         FROM users u JOIN workspaces w ON w.id = u.workspace_id
        WHERE u.id = ? AND u.workspace_id = ? AND u.role = 'provider' AND u.status = 'active' AND w.status = 'active'`,
    )
    .bind(props.user_id, props.workspace_id)
    .first<{ name: string; timezone: string; domain_type: string; inactivity_alert_days: number }>();
  if (!row || !isDomainType(row.domain_type)) return null;
  return {
    workspaceName: row.name,
    timezone: row.timezone,
    domainType: row.domain_type,
    inactivityAlertDays: row.inactivity_alert_days,
  };
}

/**
 * 見てよい顧客の条件。u = 顧客の users、cp = client_profiles。
 * 退会から30日を過ぎた顧客は、物理削除の Cron が走る前でも見せない（docs/basic-design.md 6.3）。
 */
export function clientScope(props: ProviderProps, nowMs: number): { from: string; where: string; binds: string[] } {
  const staff = props.provider_role !== "owner";
  return {
    from: "users u JOIN client_profiles cp ON cp.client_id = u.id AND cp.workspace_id = u.workspace_id",
    where:
      "u.workspace_id = ? AND u.role = 'client' AND (u.status = 'active' OR u.deactivated_at > ?)" +
      (staff ? " AND cp.assigned_provider_id = ?" : ""),
    binds: [props.workspace_id, msToIso(nowMs - DELETION_GRACE_MS), ...(staff ? [props.user_id] : [])],
  };
}

export interface Deactivated {
  deactivated_at: string | null;
  deactivation_reason: string | null;
  deactivated_by_role: "client" | "provider" | null;
}

export interface ClientRecord extends Deactivated {
  ref: ClientRef;
  display_name: string;
  provider_id: string;
  provider_name: string;
  status: "active" | "deactivated";
  created_at: string;
  consented_at: string | null;
  provider_note: string | null;
}

/** 権限のある顧客を1人引く。権限外と存在しないは、どちらも null（区別しない）。 */
export async function findClient(
  db: D1Database,
  props: ProviderProps,
  clientId: string,
  nowMs: number,
): Promise<ClientRecord | null> {
  const scope = clientScope(props, nowMs);
  const row = await db
    .prepare(
      `SELECT u.id, u.display_name, u.status, u.created_at, u.consented_at, u.deactivated_at, u.deactivation_reason,
              d.role AS deactivated_by_role, p.id AS provider_id, p.display_name AS provider_name, cp.provider_note
         FROM ${scope.from}
         JOIN users p ON p.id = cp.assigned_provider_id
         LEFT JOIN users d ON d.id = u.deactivated_by
        WHERE ${scope.where} AND u.id = ?`,
    )
    .bind(...scope.binds, clientId)
    .first<Omit<ClientRecord, "ref"> & { id: string }>();
  if (!row) return null;
  const { id, ...rest } = row;
  return { ...rest, ref: { workspace_id: props.workspace_id, user_id: id } };
}

export interface ProviderRecord {
  id: string;
  display_name: string;
  status: "active" | "deactivated";
}

/** 同じ店の事業者を引く（無効な人も含む。過去の担当で絞るため） */
export function findProvider(db: D1Database, props: ProviderProps, providerId: string): Promise<ProviderRecord | null> {
  return db
    .prepare("SELECT id, display_name, status FROM users WHERE id = ? AND workspace_id = ? AND role = 'provider'")
    .bind(providerId, props.workspace_id)
    .first<ProviderRecord>();
}

/** 見てよい範囲で、その事業者が担当する有効な顧客（担当替え用） */
export async function activeClientsOf(db: D1Database, props: ProviderProps, providerId: string, nowMs: number) {
  const scope = clientScope(props, nowMs);
  const { results } = await db
    .prepare(
      `SELECT u.id, u.display_name FROM ${scope.from}
        WHERE ${scope.where} AND u.status = 'active' AND cp.assigned_provider_id = ? ORDER BY u.id`,
    )
    .bind(...scope.binds, providerId)
    .all<{ id: string; display_name: string }>();
  return results;
}

/** 見てよい顧客あての伝言を1件引く。取り消し・期限切れも含む */
export async function findMessage(db: D1Database, props: ProviderProps, messageId: string, nowMs: number) {
  const scope = clientScope(props, nowMs);
  return db
    .prepare(
      `SELECT m.id, m.revoked_at FROM ${scope.from}
         JOIN timed_messages m ON m.client_id = u.id AND m.workspace_id = u.workspace_id
        WHERE ${scope.where} AND m.id = ?`,
    )
    .bind(...scope.binds, messageId)
    .first<{ id: string; revoked_at: string | null }>();
}

export interface MessagePeriod {
  kind: "direct_note" | "ai_guidance";
  valid_from: string;
  valid_until: string;
}

/** これから終わる伝言の期間（開始前を含み、取り消し済みを除く） */
export async function livePeriods(db: D1Database, ref: ClientRef, now: string): Promise<MessagePeriod[]> {
  const { results } = await db
    .prepare(
      `SELECT kind, valid_from, valid_until FROM timed_messages
        WHERE workspace_id = ? AND client_id = ? AND revoked_at IS NULL AND valid_until > ?`,
    )
    .bind(ref.workspace_id, ref.user_id, now)
    .all<MessagePeriod>();
  return results;
}

/** 体調のアラートを出す期間（今日を含む日数、店の日付）。要対応のメール通知も同じ期間に揃える */
export const ALERT_DAYS = 7;

export type Alert = "urgent" | "caution" | "inactive";

export interface ClientStatusRow extends Deactivated {
  id: string;
  display_name: string;
  status: "active" | "deactivated";
  provider_id: string;
  provider_name: string;
  last_recorded_at: string | null;
  alert_summary: string | null;
  /** 有効な伝言のうち、顧客がまだ確認していない件数 */
  unconfirmed_notes: number;
  /** 記録が途切れているか（1 なら未記録）。退会済みでは 0 */
  inactive: number;
  /** 並び順の区分: 0=urgent 1=caution 2=計画が停止中・組み直し待ち 3=inactive 4=その他 5=退会済み */
  rank: number;
  /** 区分内の並び順に使う日時（最終記録。なければ登録日時） */
  basis: string;
}

export interface ClientStatusQuery {
  nameQuery?: string;
  alertOnly: boolean;
  status: "active" | "deactivated" | "all";
  assignedProviderId?: string;
  /** この日時以降の urgent / caution をアラートにする */
  alertSinceIso: string;
  /** 最終記録（なければ登録）がこの日時より前なら未記録 */
  inactiveBeforeIso: string;
  /** 計画が停止中か組み直し待ちの顧客（src/data/plans.ts の planStatuses で求める） */
  planAttentionIds: readonly string[];
  limit: number;
  after?: { rank: number; basis: string; id: string };
}

/** 空白（半角・全角）と大文字小文字の違いを無視して名前を比べる */
const normalizedName = (expr: string) => `lower(replace(replace(${expr}, ' ', ''), '　', ''))`;

/** 一覧を、注意が必要な順に1ページ読む（docs/detailed-design.md 4.7） */
export async function clientStatusPage(
  db: D1Database,
  props: ProviderProps,
  q: ClientStatusQuery,
  nowMs: number,
): Promise<{ rows: ClientStatusRow[]; hasMore: boolean }> {
  const scope = clientScope(props, nowMs);
  const now = msToIso(nowMs);
  const where = [scope.where];
  const binds: (string | number)[] = [...scope.binds];
  if (q.status !== "all") {
    where.push("u.status = ?");
    binds.push(q.status);
  }
  if (q.assignedProviderId) {
    where.push("cp.assigned_provider_id = ?");
    binds.push(q.assignedProviderId);
  }
  if (q.nameQuery) {
    // LIKE の特殊文字（% や _）を気にしなくてよいよう instr を使う
    where.push(`instr(${normalizedName("u.display_name")}, ${normalizedName("?")}) > 0`);
    binds.push(q.nameQuery);
  }
  const outer: string[] = [];
  const outerBinds: (string | number)[] = [];
  if (q.alertOnly) outer.push("r.rank <= 3");
  if (q.after) {
    const { rank, basis, id } = q.after;
    outer.push(
      `(r.rank > ? OR (r.rank = ? AND (
          (r.rank = 3 AND r.basis > ?) OR (r.rank <> 3 AND r.basis < ?) OR (r.basis = ? AND r.id > ?))))`,
    );
    outerBinds.push(rank, rank, basis, basis, basis, id);
  }
  const { results } = await db
    .prepare(
      `WITH scoped AS (
         SELECT u.id, u.workspace_id, u.display_name, u.status, u.created_at, u.deactivated_at, u.deactivation_reason,
                u.deactivated_by, cp.assigned_provider_id,
                (SELECT MAX(l.recorded_at) FROM daily_logs l
                  WHERE l.workspace_id = u.workspace_id AND l.client_id = u.id) AS last_recorded_at,
                (SELECT l.id FROM daily_logs l
                  WHERE l.workspace_id = u.workspace_id AND l.client_id = u.id AND l.recorded_at >= ?
                    AND l.condition_level IN ('urgent', 'caution') AND u.status = 'active'
                  ORDER BY l.condition_level = 'urgent' DESC, l.recorded_at DESC, l.id DESC LIMIT 1) AS alert_log_id
           FROM ${scope.from}
          WHERE ${where.join(" AND ")}
       ), judged AS (
         SELECT s.*, substr(a.summary, 1, 100) AS alert_summary, a.condition_level, COALESCE(s.last_recorded_at, s.created_at) AS basis,
                s.status = 'active' AND COALESCE(s.last_recorded_at, s.created_at) < ? AS inactive
           FROM scoped s LEFT JOIN daily_logs a ON a.id = s.alert_log_id
       ), r AS (
         SELECT j.*,
                CASE WHEN j.status <> 'active' THEN 5
                     WHEN j.condition_level = 'urgent' THEN 0
                     WHEN j.condition_level = 'caution' THEN 1
                     WHEN j.id IN (SELECT value FROM json_each(?)) THEN 2
                     WHEN j.inactive THEN 3
                     ELSE 4 END AS rank
           FROM judged j
       )
       SELECT r.id, r.display_name, r.status, r.last_recorded_at, r.alert_summary, r.inactive, r.rank, r.basis,
              (SELECT COUNT(*) FROM timed_messages m
                WHERE m.workspace_id = r.workspace_id AND m.client_id = r.id AND m.kind = 'direct_note'
                  AND m.revoked_at IS NULL AND m.confirmed_at IS NULL AND m.valid_from <= ? AND m.valid_until > ?) AS unconfirmed_notes,
              r.deactivated_at, r.deactivation_reason, d.role AS deactivated_by_role,
              p.id AS provider_id, p.display_name AS provider_name
         FROM r JOIN users p ON p.id = r.assigned_provider_id LEFT JOIN users d ON d.id = r.deactivated_by
        ${outer.length ? `WHERE ${outer.join(" AND ")}` : ""}
        ORDER BY r.rank, CASE WHEN r.rank = 3 THEN r.basis END ASC, CASE WHEN r.rank <> 3 THEN r.basis END DESC, r.id
        LIMIT ?`,
    )
    .bind(q.alertSinceIso, ...binds, q.inactiveBeforeIso, JSON.stringify(q.planAttentionIds), now, now, ...outerBinds, q.limit + 1)
    .all<ClientStatusRow>();
  return { rows: results.slice(0, q.limit), hasMore: results.length > q.limit };
}

export interface ProgramRow {
  version: number;
  attributes: Record<string, unknown>;
  plan_text: string | null;
  changed_by: string;
  change_reason: string | null;
  created_at: string;
}

/** 目標の版を新しい順に */
export async function programVersions(db: D1Database, ref: ClientRef, limit: number): Promise<ProgramRow[]> {
  const { results } = await db
    .prepare(
      `SELECT g.version, g.attributes_json, g.plan_text, u.display_name AS changed_by, g.change_reason, g.created_at
         FROM programs g JOIN users u ON u.id = g.changed_by
        WHERE g.workspace_id = ? AND g.client_id = ?
        ORDER BY g.version DESC LIMIT ?`,
    )
    .bind(ref.workspace_id, ref.user_id, limit)
    .all<Omit<ProgramRow, "attributes"> & { attributes_json: string }>();
  return results.map(({ attributes_json, ...rest }) => ({
    ...rest,
    attributes: JSON.parse(attributes_json) as Record<string, unknown>,
  }));
}

export interface MessageRow extends StampColumns {
  id: string;
  kind: "direct_note" | "ai_guidance";
  body: string;
  valid_from: string;
  valid_until: string;
  created_by: string;
  /** 顧客が確認した日時。指導方針では常に null */
  confirmed_at: string | null;
}

/** 有効な伝言・指導方針を、登録者の名前つきで新しい順に */
export async function activeMessagesWithAuthor(db: D1Database, ref: ClientRef, now: string): Promise<MessageRow[]> {
  const { results } = await db
    .prepare(
      `SELECT m.id, m.kind, m.body, ${STAMP_COLUMNS}, m.valid_from, m.valid_until, m.confirmed_at, u.display_name AS created_by
         FROM timed_messages m JOIN users u ON u.id = m.created_by ${STAMP_JOIN}
        WHERE m.workspace_id = ? AND m.client_id = ? AND m.revoked_at IS NULL AND m.valid_from <= ? AND m.valid_until > ?
        ORDER BY m.created_at DESC, m.id DESC`,
    )
    .bind(ref.workspace_id, ref.user_id, now, now)
    .all<MessageRow>();
  return results;
}

/** 推移の集計に使う列だけを古い順に */
export async function trendRows(db: D1Database, ref: ClientRef, fromIso: string, toIso: string) {
  const { results } = await db
    .prepare(
      `SELECT recorded_at, condition_level, metrics_json FROM daily_logs
        WHERE workspace_id = ? AND client_id = ? AND recorded_at >= ? AND recorded_at < ?
        ORDER BY recorded_at, id`,
    )
    .bind(ref.workspace_id, ref.user_id, fromIso, toIso)
    .all<{ recorded_at: string; condition_level: ConditionLevel; metrics_json: string | null }>();
  return results.map(({ metrics_json, ...rest }) => ({
    ...rest,
    metrics: metrics_json ? (JSON.parse(metrics_json) as Record<string, unknown>) : null,
  }));
}

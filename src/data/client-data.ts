import type { ClientProps } from "../auth/props";
import { isDomainType } from "../domains";
import type { DomainType } from "../skills";
import type { StampColumns } from "../stamps";
import { STAMP_COLUMNS, STAMP_JOIN } from "./stamps";

/**
 * 顧客用エンドポイントのクエリ。すべてに `workspace_id = props.workspace_id AND client_id = props.user_id`
 * を付ける（docs/basic-design.md 6.1）。provider_note は SELECT しない（6.5）。
 */

export interface ClientContext {
  displayName: string;
  providerName: string;
  timezone: string;
  domainType: DomainType;
  skillAddendum: string | null;
  /** 公式LINEのURL・電話・受付時間（docs/basic-design.md 6.6） */
  lineUrl: string;
  phone: string | null;
  receptionHours: string | null;
  /** 登録日時・同意（docs/basic-design.md 6.3） */
  createdAt: string;
  consentedAt: string | null;
  consentVersion: string | null;
}

/**
 * 顧客本人・担当事業者・ワークスペースの情報。有効な顧客でなければ null。
 * 停止中（suspended）の店の顧客も null。本人の記録の閲覧と退会だけは allowSuspended で許可する
 * （docs/detailed-design.md 4.1）。
 */
export async function loadClientContext(
  db: D1Database,
  props: ClientProps,
  options: { allowSuspended?: boolean } = {},
): Promise<ClientContext | null> {
  const row = await db
    .prepare(
      `SELECT u.display_name, p.display_name AS provider_name, w.timezone, w.domain_type, w.skill_addendum,
              w.line_url, w.phone, w.reception_hours,
              u.created_at, u.consented_at, u.consent_version
         FROM users u
         JOIN client_profiles cp ON cp.client_id = u.id AND cp.workspace_id = u.workspace_id
         JOIN users p ON p.id = cp.assigned_provider_id AND p.workspace_id = u.workspace_id
         JOIN workspaces w ON w.id = u.workspace_id
        WHERE u.id = ? AND u.workspace_id = ? AND u.role = 'client' AND u.status = 'active'
          AND (w.status = 'active' OR ? = 1)`,
    )
    .bind(props.user_id, props.workspace_id, options.allowSuspended ? 1 : 0)
    .first<{
      display_name: string;
      provider_name: string;
      timezone: string;
      domain_type: string;
      skill_addendum: string | null;
      line_url: string;
      phone: string | null;
      reception_hours: string | null;
      created_at: string;
      consented_at: string | null;
      consent_version: string | null;
    }>();
  if (!row || !isDomainType(row.domain_type)) return null;
  return {
    displayName: row.display_name,
    providerName: row.provider_name,
    timezone: row.timezone,
    domainType: row.domain_type,
    skillAddendum: row.skill_addendum,
    lineUrl: row.line_url,
    phone: row.phone,
    receptionHours: row.reception_hours,
    createdAt: row.created_at,
    consentedAt: row.consented_at,
    consentVersion: row.consent_version,
  };
}

/**
 * 対象の顧客。顧客用では props をそのまま渡す。
 * 事業者用では findClient（provider-data.ts）で権限を確かめた顧客だけを渡す。
 */
export type ClientRef = Pick<ClientProps, "workspace_id" | "user_id">;

export interface ActiveMessage extends StampColumns {
  id: string;
  body: string;
  valid_from: string;
  valid_until: string;
  created_at: string;
  /** 顧客が確認した日時。指導方針では常に null */
  confirmed_at: string | null;
}

/** 有効な伝言・指導方針（期間内・取り消しなし。確認済みを含む）を登録日時の新しい順に（docs/detailed-design.md 3章） */
export async function activeMessages(
  db: D1Database,
  ref: ClientRef,
  kind: "direct_note" | "ai_guidance",
  now: string,
  limit: number,
): Promise<ActiveMessage[]> {
  const { results } = await db
    .prepare(
      `SELECT m.id, m.body, ${STAMP_COLUMNS}, m.valid_from, m.valid_until, m.created_at, m.confirmed_at
         FROM timed_messages m ${STAMP_JOIN}
        WHERE m.workspace_id = ? AND m.client_id = ? AND m.kind = ?
          AND m.revoked_at IS NULL AND m.valid_from <= ? AND m.valid_until > ?
        ORDER BY m.created_at DESC, m.id DESC
        LIMIT ?`,
    )
    .bind(ref.workspace_id, ref.user_id, kind, now, now, limit)
    .all<ActiveMessage>();
  return results;
}

/**
 * 本人あての伝言を確認済みにする（docs/detailed-design.md 16章）。確認済みなら最初の日時を残す。
 * 期限切れや取り消しのあとでも、前に表示されたカードから確認できる。
 * 1件でも本人の伝言でない・開始前なら、何も書かずに null。
 */
export async function confirmNotes(
  db: D1Database,
  ref: ClientRef,
  ids: string[],
  now: string,
): Promise<{ id: string; confirmed_at: string }[] | null> {
  const target = `workspace_id = ? AND client_id = ? AND kind = 'direct_note' AND valid_from <= ?
          AND id IN (${ids.map(() => "?").join(", ")})`;
  const binds = [ref.workspace_id, ref.user_id, now, ...ids];
  const [, read] = await db.batch<{ id: string; confirmed_at: string }>([
    db
      .prepare(
        `UPDATE timed_messages SET confirmed_at = ?
          WHERE ${target} AND confirmed_at IS NULL
            AND (SELECT COUNT(*) FROM timed_messages WHERE ${target}) = ?`,
      )
      .bind(now, ...binds, ...binds, ids.length),
    db.prepare(`SELECT id, confirmed_at FROM timed_messages WHERE ${target} ORDER BY created_at DESC, id DESC`).bind(...binds),
  ]);
  return read!.results.length === ids.length ? read!.results : null;
}

export interface ProgramVersion {
  version: number;
  attributes: Record<string, unknown>;
  plan_text: string | null;
  updated_at: string;
}

/** 現在の目標（最新版。docs/detailed-design.md 2.3） */
export async function latestProgram(db: D1Database, ref: ClientRef): Promise<ProgramVersion | null> {
  const row = await db
    .prepare(
      `SELECT version, attributes_json, plan_text, created_at
         FROM programs
        WHERE workspace_id = ? AND client_id = ?
        ORDER BY version DESC
        LIMIT 1`,
    )
    .bind(ref.workspace_id, ref.user_id)
    .first<{ version: number; attributes_json: string; plan_text: string | null; created_at: string }>();
  if (!row) return null;
  return {
    version: row.version,
    attributes: JSON.parse(row.attributes_json) as Record<string, unknown>,
    plan_text: row.plan_text,
    updated_at: row.created_at,
  };
}

export interface LogRow {
  id: string;
  recorded_at: string;
  category: string;
  summary: string;
  condition_level: "normal" | "caution" | "urgent";
  metrics: Record<string, unknown> | null;
}

/** [fromIso, toIso) の記録を新しい順に */
export async function logsBetween(
  db: D1Database,
  ref: ClientRef,
  fromIso: string,
  toIso: string,
  limit: number,
): Promise<LogRow[]> {
  const { results } = await db
    .prepare(
      `SELECT id, recorded_at, category, summary, condition_level, metrics_json
         FROM daily_logs
        WHERE workspace_id = ? AND client_id = ? AND recorded_at >= ? AND recorded_at < ?
        ORDER BY recorded_at DESC, id DESC
        LIMIT ?`,
    )
    .bind(ref.workspace_id, ref.user_id, fromIso, toIso, limit)
    .all<Omit<LogRow, "metrics"> & { metrics_json: string | null }>();
  return results.map(({ metrics_json, ...rest }) => ({
    ...rest,
    metrics: metrics_json ? (JSON.parse(metrics_json) as Record<string, unknown>) : null,
  }));
}

/** [fromIso, toIso) の記録の metrics だけ（日合計用。件数で切らない） */
export async function metricsBetween(
  db: D1Database,
  ref: ClientRef,
  fromIso: string,
  toIso: string,
): Promise<unknown[]> {
  const { results } = await db
    .prepare(
      `SELECT metrics_json
         FROM daily_logs
        WHERE workspace_id = ? AND client_id = ? AND recorded_at >= ? AND recorded_at < ?
          AND metrics_json IS NOT NULL`,
    )
    .bind(ref.workspace_id, ref.user_id, fromIso, toIso)
    .all<{ metrics_json: string }>();
  return results.map((r) => JSON.parse(r.metrics_json) as unknown);
}

export interface FullLogRow extends LogRow {
  /** 長期の計画を軽めに行った記録か */
  plan_light: boolean;
  created_at: string;
}

export interface LogPageQuery {
  fromIso?: string;
  /** 含まない */
  toIso?: string;
  category?: string;
  limit: number;
  /** この記録より後ろ（古い側）から読む */
  after?: { recordedAt: string; id: string };
}

/** 記録を新しい順に1ページ読む。次のページがあれば hasMore。 */
export async function logsPage(
  db: D1Database,
  ref: ClientRef,
  q: LogPageQuery,
): Promise<{ rows: FullLogRow[]; hasMore: boolean }> {
  const where = ["workspace_id = ?", "client_id = ?"];
  const binds: (string | number)[] = [ref.workspace_id, ref.user_id];
  if (q.fromIso) {
    where.push("recorded_at >= ?");
    binds.push(q.fromIso);
  }
  if (q.toIso) {
    where.push("recorded_at < ?");
    binds.push(q.toIso);
  }
  if (q.category) {
    where.push("category = ?");
    binds.push(q.category);
  }
  if (q.after) {
    where.push("(recorded_at < ? OR (recorded_at = ? AND id < ?))");
    binds.push(q.after.recordedAt, q.after.recordedAt, q.after.id);
  }
  binds.push(q.limit + 1);
  const { results } = await db
    .prepare(
      `SELECT id, recorded_at, category, summary, condition_level, metrics_json, plan_light, created_at
         FROM daily_logs
        WHERE ${where.join(" AND ")}
        ORDER BY recorded_at DESC, id DESC
        LIMIT ?`,
    )
    .bind(...binds)
    .all<Omit<FullLogRow, "metrics" | "plan_light"> & { metrics_json: string | null; plan_light: number }>();
  const rows = results.slice(0, q.limit).map(({ metrics_json, plan_light, ...rest }) => ({
    ...rest,
    plan_light: plan_light === 1,
    metrics: metrics_json ? (JSON.parse(metrics_json) as Record<string, unknown>) : null,
  }));
  return { rows, hasMore: results.length > q.limit };
}

import { addDays, localDate, msToIso, startOfLocalDayMs } from "../lib/time";
import {
  ACTIVITY_CATEGORY,
  type ActivityLog,
  contentAt,
  needsRebuild,
  REST_DAYS,
  supportsPlans,
  type PlanBody,
  type PlanStatus,
  type PlanWeekBody,
  scheduledAfter,
  type WeekSpan,
} from "../plans";
import type { DomainType } from "../skills";
import type { ProviderProps } from "../auth/props";
import { uuidv7 } from "../lib/ids";
import type { ClientRef } from "./client-data";
import { clientScope } from "./provider-data";

/**
 * 長期プランのクエリ（docs/detailed-design.md 18章）。
 * ref は、権限を確かめた顧客（findClient の結果か、顧客本人の props）だけを渡す。
 */

export interface PlanWeekRow extends WeekSpan {
  id: string;
  body: PlanWeekBody;
  changed_by: string;
  change_reason: string | null;
  created_at: string;
}

export interface PlanPause {
  id: string;
  reason: "urgent" | "provider";
  paused_at: string;
  paused_by: string | null;
}

export interface Plan {
  id: string;
  start_date: string;
  version: number;
  body: PlanBody;
  updated_at: string;
  /** effective_from、version の順 */
  weeks: PlanWeekRow[];
  /** 週の内容の最新の版（予定を含む） */
  week_version: number;
  pause: PlanPause | null;
  /** 最後に再開した日時 */
  resumed_at: string | null;
}

/** 有効な計画。なければ null */
export async function loadPlan(db: D1Database, ref: ClientRef): Promise<Plan | null> {
  const head = await db
    .prepare(
      `SELECT p.id, p.start_date, v.version, v.body_json, v.created_at AS updated_at
         FROM plans p JOIN plan_versions v ON v.plan_id = p.id
        WHERE p.workspace_id = ? AND p.client_id = ? AND p.ended_at IS NULL
        ORDER BY v.version DESC LIMIT 1`,
    )
    .bind(ref.workspace_id, ref.user_id)
    .first<{ id: string; start_date: string; version: number; body_json: string; updated_at: string }>();
  if (!head) return null;

  const [weeks, pauses] = await db.batch<Record<string, unknown>>([
    db
      .prepare(
        `SELECT w.id, w.version, w.effective_from, w.phase_no, w.body_json, w.change_reason, w.created_at, u.display_name AS changed_by
           FROM plan_weeks w JOIN users u ON u.id = w.changed_by
          WHERE w.plan_id = ? ORDER BY w.effective_from, w.version`,
      )
      .bind(head.id),
    db
      .prepare(
        `SELECT s.id, s.reason, s.paused_at, s.resumed_at, u.display_name AS paused_by
           FROM plan_pauses s LEFT JOIN users u ON u.id = s.paused_by
          WHERE s.plan_id = ? ORDER BY s.paused_at, s.id`,
      )
      .bind(head.id),
  ]);
  const weekRows = (weeks!.results as unknown as (Omit<PlanWeekRow, "body"> & { body_json: string })[]).map(({ body_json, ...rest }) => ({
    ...rest,
    body: JSON.parse(body_json) as PlanWeekBody,
  }));
  const pauseRows = pauses!.results as unknown as (PlanPause & { resumed_at: string | null })[];
  const open = pauseRows.find((p) => p.resumed_at === null);
  return {
    id: head.id,
    start_date: head.start_date,
    version: head.version,
    body: JSON.parse(head.body_json) as PlanBody,
    updated_at: head.updated_at,
    weeks: weekRows,
    week_version: Math.max(0, ...weekRows.map((w) => w.version)),
    pause: open ? { id: open.id, reason: open.reason, paused_at: open.paused_at, paused_by: open.paused_by } : null,
    resumed_at: pauseRows.reduce<string | null>((max, p) => (p.resumed_at && (!max || p.resumed_at > max) ? p.resumed_at : max), null),
  };
}

export interface PlanState {
  status: Exclude<PlanStatus, "none">;
  today: string;
  current: PlanWeekRow | null;
  scheduled: PlanWeekRow | null;
  /** 最後の活動日。開始日より後になければ null */
  last_activity: string | null;
  /** 開始日から今日までの、運動・学習の記録（古い順） */
  logs: ActivityLog[];
}

/** 計画のいまの状態（docs/detailed-design.md 18.3）。判定はここだけで行う */
export async function planState(
  db: D1Database,
  ref: ClientRef,
  plan: Plan,
  shop: { domainType: DomainType; timezone: string },
  nowMs: number,
): Promise<PlanState> {
  const today = localDate(nowMs, shop.timezone);
  // 同じ日に前の計画を終えて作り直したとき、前の計画の記録を数えない
  const ids = new Set(plan.weeks.map((w) => w.id));
  const logs = (await activityLogs(db, ref, plan.start_date, today, shop)).map((l) =>
    l.plan_week_id !== null && !ids.has(l.plan_week_id) ? { ...l, plan_week_id: null, plan_light: false } : l,
  );
  const dates = [...new Set(logs.map((l) => l.date))];
  const state = {
    today,
    current: contentAt(plan.weeks, today),
    scheduled: scheduledAfter(plan.weeks, today),
    last_activity: dates.at(-1) ?? null,
    logs,
  };
  const status =
    statusWithoutLogs(plan.pause !== null, plan.start_date, today) ??
    (needsRebuild(dates, plan.start_date, rebuildBase(plan.start_date, state.current, plan.resumed_at, shop.timezone), today) ? "rebuild" : "active");
  return { status, ...state };
}

/** 記録を見なくても決まる状態。決まらなければ null */
function statusWithoutLogs(paused: boolean, startDate: string, today: string): "paused" | "not_started" | null {
  if (paused) return "paused";
  return today < startDate ? "not_started" : null;
}

/**
 * 組み直しの判定の基準日。
 * 来週分だけを組み直したときに、今週の重いままの内容を渡さないよう、いま有効な内容の登録日で決める。
 */
function rebuildBase(startDate: string, current: { created_at: string } | null, resumedAt: string | null, timezone: string): string {
  return [startDate, ...[current?.created_at, resumedAt].flatMap((iso) => (iso ? [localDate(Date.parse(iso), timezone)] : []))].sort().at(-1)!;
}

/**
 * 見てよい顧客のうち、有効な計画がある人の状態（顧客ID → 状態）。一覧の表示と並び順に使う。
 * 判定は planState と同じ関数で行い、記録は判定に要る範囲だけを読む。
 */
export async function planStatuses(
  db: D1Database,
  props: ProviderProps,
  shop: { domainType: DomainType; timezone: string },
  nowMs: number,
): Promise<Map<string, PlanState["status"]>> {
  const statuses = new Map<string, PlanState["status"]>();
  if (!supportsPlans(shop.domainType)) return statuses;
  const scope = clientScope(props, nowMs);
  const today = localDate(nowMs, shop.timezone);
  const { results: plans } = await db
    .prepare(
      `SELECT p.client_id, p.start_date,
              EXISTS (SELECT 1 FROM plan_pauses s WHERE s.plan_id = p.id AND s.resumed_at IS NULL) AS paused,
              (SELECT MAX(s.resumed_at) FROM plan_pauses s WHERE s.plan_id = p.id) AS resumed_at,
              (SELECT w.created_at FROM plan_weeks w WHERE w.plan_id = p.id AND w.effective_from <= ?
                ORDER BY w.effective_from DESC, w.version DESC LIMIT 1) AS current_created_at
         FROM ${scope.from} JOIN plans p ON p.workspace_id = u.workspace_id AND p.client_id = u.id AND p.ended_at IS NULL
        WHERE ${scope.where} AND u.status = 'active'`,
    )
    .bind(today, ...scope.binds)
    .all<{ client_id: string; start_date: string; paused: number; resumed_at: string | null; current_created_at: string | null }>();

  const running: { client_id: string; start_date: string; base: string; dates: string[] }[] = [];
  for (const p of plans) {
    const status = statusWithoutLogs(p.paused === 1, p.start_date, today);
    if (status) statuses.set(p.client_id, status);
    else {
      const current = p.current_created_at === null ? null : { created_at: p.current_created_at };
      running.push({ client_id: p.client_id, start_date: p.start_date, base: rebuildBase(p.start_date, current, p.resumed_at, shop.timezone), dates: [] });
    }
  }
  if (running.length === 0) return statuses;

  // 基準日の REST_DAYS 日前より古い活動日は、判定に影響しない（14日目が基準日より後にならないため）
  const since = running.map((p) => {
    const from = addDays(p.base, -REST_DAYS);
    return { id: p.client_id, at: msToIso(startOfLocalDayMs(from > p.start_date ? from : p.start_date, shop.timezone)) };
  });
  const { results: logs } = await db
    .prepare(
      `SELECT l.client_id, l.recorded_at
         FROM json_each(?) j JOIN daily_logs l
           ON l.workspace_id = ? AND l.client_id = json_extract(j.value, '$.id') AND l.recorded_at >= json_extract(j.value, '$.at')
        WHERE l.recorded_at < ? AND l.category = ?
        ORDER BY l.recorded_at, l.id`,
    )
    .bind(JSON.stringify(since), props.workspace_id, msToIso(startOfLocalDayMs(addDays(today, 1), shop.timezone)), ACTIVITY_CATEGORY[shop.domainType] ?? "")
    .all<{ client_id: string; recorded_at: string }>();
  const byClient = new Map(running.map((p) => [p.client_id, p]));
  for (const log of logs) byClient.get(log.client_id)!.dates.push(localDate(Date.parse(log.recorded_at), shop.timezone));
  for (const p of running) {
    statuses.set(p.client_id, needsRebuild([...new Set(p.dates)], p.start_date, p.base, today) ? "rebuild" : "active");
  }
  return statuses;
}

/** 開始日から今日までの、運動・学習の記録（古い順） */
async function activityLogs(
  db: D1Database,
  ref: ClientRef,
  startDate: string,
  today: string,
  shop: { domainType: DomainType; timezone: string },
): Promise<ActivityLog[]> {
  const { results } = await db
    .prepare(
      `SELECT recorded_at, plan_week_id, plan_light, metrics_json FROM daily_logs
        WHERE workspace_id = ? AND client_id = ? AND category = ? AND recorded_at >= ? AND recorded_at < ?
        ORDER BY recorded_at, id`,
    )
    .bind(
      ref.workspace_id,
      ref.user_id,
      ACTIVITY_CATEGORY[shop.domainType] ?? "",
      msToIso(startOfLocalDayMs(startDate, shop.timezone)),
      msToIso(startOfLocalDayMs(addDays(today, 1), shop.timezone)),
    )
    .all<{ recorded_at: string; plan_week_id: string | null; plan_light: number; metrics_json: string | null }>();
  return results.map((r) => ({
    date: localDate(Date.parse(r.recorded_at), shop.timezone),
    plan_week_id: r.plan_week_id,
    plan_light: r.plan_light === 1,
    metrics: r.metrics_json ? (JSON.parse(r.metrics_json) as Record<string, unknown>) : null,
  }));
}

export interface PlanVersionRow {
  version: number;
  changed_by: string;
  change_reason: string | null;
  created_at: string;
}

/** 全体と期の変更履歴を新しい順に */
export async function planVersions(db: D1Database, planId: string, limit: number): Promise<PlanVersionRow[]> {
  const { results } = await db
    .prepare(
      `SELECT v.version, u.display_name AS changed_by, v.change_reason, v.created_at
         FROM plan_versions v JOIN users u ON u.id = v.changed_by
        WHERE v.plan_id = ? ORDER BY v.version DESC LIMIT ?`,
    )
    .bind(planId, limit)
    .all<PlanVersionRow>();
  return results;
}

export interface ConditionLog {
  id: string;
  recorded_at: string;
  condition_level: "caution" | "urgent";
  summary: string;
}

/** 注意・要対応の記録を新しい順に。column は出来事の日時（recorded_at）か、記録された日時（created_at）のどちらで絞るか */
export async function conditionLogs(
  db: D1Database,
  ref: ClientRef,
  since: { column: "recorded_at" | "created_at"; iso: string },
  levels: readonly ("caution" | "urgent")[],
): Promise<ConditionLog[]> {
  const { results } = await db
    .prepare(
      `SELECT id, recorded_at, condition_level, substr(summary, 1, 100) AS summary FROM daily_logs
        WHERE workspace_id = ? AND client_id = ? AND ${since.column} >= ?
          AND condition_level IN (${levels.map(() => "?").join(", ")})
        ORDER BY created_at DESC, id DESC`,
    )
    .bind(ref.workspace_id, ref.user_id, since.iso, ...levels)
    .all<ConditionLog>();
  return results;
}

/**
 * 要対応の記録で、有効な計画を自動で止める文（docs/detailed-design.md 18.5）。記録と同じ batch に入れる。
 * 計画がないか、すでに停止中なら何もしない。
 */
export function pauseForUrgent(db: D1Database, ref: ClientRef, nowMs: number): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO plan_pauses (id, plan_id, reason, paused_at)
       SELECT ?, p.id, 'urgent', ? FROM plans p
        WHERE p.workspace_id = ? AND p.client_id = ? AND p.ended_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM plan_pauses s WHERE s.plan_id = p.id AND s.resumed_at IS NULL)`,
    )
    .bind(uuidv7(nowMs), msToIso(nowMs), ref.workspace_id, ref.user_id);
}

export function insertPlanVersion(
  db: D1Database,
  row: { planId: string; version: number; body: PlanBody; changedBy: string; reason: string | null; now: string },
): D1PreparedStatement {
  return db
    .prepare("INSERT INTO plan_versions (plan_id, version, body_json, changed_by, change_reason, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(row.planId, row.version, JSON.stringify(row.body), row.changedBy, row.reason, row.now);
}

export function insertPlanWeek(
  db: D1Database,
  row: {
    id: string;
    planId: string;
    version: number;
    effectiveFrom: string;
    phaseNo: number;
    body: PlanWeekBody;
    changedBy: string;
    reason: string | null;
    now: string;
  },
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO plan_weeks (id, plan_id, version, effective_from, phase_no, body_json, changed_by, change_reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(row.id, row.planId, row.version, row.effectiveFrom, row.phaseNo, JSON.stringify(row.body), row.changedBy, row.reason, row.now);
}

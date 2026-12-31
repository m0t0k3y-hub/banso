import { z } from "zod";
import englishWeek from "../schemas/plan-weeks/english.json";
import fitnessWeek from "../schemas/plan-weeks/fitness.json";
import { assertSupportedSchema, type JsonSchema, type SchemaIssue, validateJsonSchema } from "./lib/json-schema";
import { addDays, isCalendarDate } from "./lib/time";
import type { DomainType } from "./skills";

/**
 * 長期プランの決まり（docs/detailed-design.md 18章）。日付はすべて店の日付（YYYY-MM-DD）で扱う。
 * D1 の読み書きは src/data/plans.ts。
 */

export const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
export type Weekday = (typeof WEEKDAYS)[number];
const WEEKDAY_LABELS = ["日", "月", "火", "水", "木", "金", "土"] as const;

/** この日数だけ活動の記録がなければ、週の内容を組み直すまで軽い内容だけを渡す（日数は専門家に確認する） */
export const REST_DAYS = 14;

const dateString = z.string().refine(isCalendarDate, "日付（例 2027-03-28）にしてください");

const phaseSchema = z.strictObject({
  name: z.string().trim().min(1).max(50).describe("期の名前。顧客にも見える。"),
  aim: z.string().trim().min(1).max(200).describe("期のねらい。顧客にも見える。"),
  target_weeks: z.number().int().min(1).max(26).describe("目安の週数。"),
  min_weeks: z.number().int().min(1).max(26).optional().describe("最短の週数（任意）。目安の週数以下。"),
  advance_condition: z.string().trim().min(1).max(300).optional().describe("次の期へ進む条件（任意）。例「週3回を2週続けてできた」"),
});

/** 計画の全体と期の項目。save_client_plan の引数にもそのまま使う */
export const planFields = {
  goal: z.string().trim().min(1).max(200).describe("ゴール。顧客にも見える。例「3か月で5kg減」"),
  deadline: dateString.nullable().describe("期限の日付（YYYY-MM-DD）。なければ省く。null で消す。"),
  constraints: z
    .array(z.string().trim().min(1).max(200))
    .max(10)
    .describe("動かせない条件。顧客側のAIも守る。例「膝を深く曲げる種目はしない」。全体を置き換える。"),
  review_weekday: z.enum(WEEKDAYS).describe("見直しの曜日。この曜日から新しい週が始まる。"),
  phases: z.array(phaseSchema).min(1).max(6).describe("期を順番に並べた配列（1〜6件）。全体を置き換える。"),
};

export interface PlanBody {
  goal: string;
  deadline: string | null;
  constraints: string[];
  review_weekday: Weekday;
  phases: z.infer<typeof phaseSchema>[];
}

export interface PlanItem {
  no: number;
  name: string;
  sets?: number;
  reps?: number;
  weight_kg?: number;
  duration_sec?: number;
  duration_min?: number;
  /** 何回目に行うか。なければ毎回行う */
  session?: number;
  measure?: "times" | "minutes" | "range";
  times?: number;
  minutes?: number;
  range?: string;
  note?: string;
}

export interface PlanWeekBody {
  sessions_per_week?: number;
  items: PlanItem[];
  light_menu?: string;
}

function weekSchema(domain: string, file: { schema: unknown }): JsonSchema {
  assertSupportedSchema(file.schema, `plan-weeks.${domain}`);
  return file.schema;
}

/** 週の内容のスキーマ。ここにない業種では計画を使えない */
export const planWeekSchemas: Partial<Record<DomainType, JsonSchema>> = {
  fitness: weekSchema("fitness", fitnessWeek),
  english: weekSchema("english", englishWeek),
};

export function supportsPlans(domain: DomainType): boolean {
  return planWeekSchemas[domain] !== undefined;
}

/** 活動とみなす記録のカテゴリ（休みの日数を数える） */
export const ACTIVITY_CATEGORY: Partial<Record<DomainType, string>> = { fitness: "exercise", english: "study" };

/** ツールの説明に載せる、週の内容の書き方 */
export const PLAN_WEEK_GUIDE =
  "週の内容。全体を置き換える。items は1〜20件で、no（1〜20の番号。重複不可）と name が必須。" +
  "fitness: sessions_per_week（週の回数）が必須。items には sets, reps, weight_kg, duration_sec, duration_min, session（何回目に行うか。省くと毎回）, note を任意で付ける。" +
  "english: items には measure が必須で、times なら times（週の回数）、minutes なら minutes（週の合計分）、range なら range（範囲の文章）を付ける。note は任意。" +
  "light_menu（任意・500字まで）は、疲れや時間不足のときに行う軽い内容。note と light_menu は顧客にも見える。";

/** 週の内容を検証する。問題がなければ空配列 */
export function validatePlanWeek(domain: DomainType, week: unknown, path: string): SchemaIssue[] {
  const schema = planWeekSchemas[domain];
  if (!schema) return [{ path, message: "この業種では計画を使えません" }];
  const issues = validateJsonSchema(schema, week, path);
  if (issues.length > 0) return issues;

  const { sessions_per_week: sessions, items } = week as PlanWeekBody;
  const seen = new Set<number>();
  items.forEach((item, i) => {
    const at = `${path}.items[${i}]`;
    if (seen.has(item.no)) issues.push({ path: `${at}.no`, message: "番号が重複しています" });
    seen.add(item.no);
    if (item.session !== undefined && sessions !== undefined && item.session > sessions) {
      issues.push({ path: `${at}.session`, message: `週の回数（${sessions}）以下にしてください` });
    }
    if (item.measure === undefined) return;
    for (const key of ["times", "minutes", "range"] as const) {
      if (key === item.measure && item[key] === undefined) issues.push({ path: `${at}.${key}`, message: `measure が ${key} のときは必須です` });
      if (key !== item.measure && item[key] !== undefined) issues.push({ path: `${at}.${key}`, message: `measure が ${item.measure} のときは使えません` });
    }
  });
  return issues;
}

/** 全体と期の、項目どうしの食い違いを調べる */
export function validatePlanBody(body: PlanBody, startDate: string): SchemaIssue[] {
  const issues: SchemaIssue[] = [];
  if (body.deadline !== null && body.deadline <= startDate) {
    issues.push({ path: "deadline", message: `開始日（${startDate}）より後にしてください` });
  }
  body.phases.forEach((phase, i) => {
    if (phase.min_weeks !== undefined && phase.min_weeks > phase.target_weeks) {
      issues.push({ path: `phases[${i}].min_weeks`, message: "目安の週数（target_weeks）以下にしてください" });
    }
  });
  return issues;
}

// ---- 日付と週 ----

function weekdayIndex(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** その日を含む週の始まり（見直しの曜日） */
export function weekStart(date: string, weekday: Weekday): string {
  return addDays(date, -((weekdayIndex(date) - WEEKDAYS.indexOf(weekday) + 7) % 7));
}

/** その日より後の、最初の見直しの日 */
export function nextReviewDate(date: string, weekday: Weekday): string {
  return addDays(weekStart(date, weekday), 7);
}

/** from を含む週を1として、date が何週目か */
export function weekNumber(from: string, date: string, weekday: Weekday): number {
  return daysBetween(weekStart(from, weekday), weekStart(date, weekday)) / 7 + 1;
}

/** 「2月8日（月）」の形 */
export function dateLabel(date: string): string {
  const [, month, day] = date.split("-").map(Number);
  return `${month}月${day}日（${WEEKDAY_LABELS[weekdayIndex(date)]}）`;
}

export function weekdayLabel(weekday: Weekday): string {
  return `${WEEKDAY_LABELS[WEEKDAYS.indexOf(weekday)]}曜日`;
}

// ---- 週の内容と状態 ----

export interface WeekSpan {
  version: number;
  effective_from: string;
  phase_no: number;
}

/**
 * その日に有効な週の内容。weeks は effective_from、version の順に並んでいること。
 * 来週分を登録したあとで今週分を直しても、来週になれば来週分が有効になる。同じ日から始まるものは、あとの版が勝つ。
 */
export function contentAt<T extends WeekSpan>(weeks: readonly T[], date: string): T | null {
  return weeks.findLast((w) => w.effective_from <= date) ?? null;
}

/** これから始まる、いちばん近い内容 */
export function scheduledAfter<T extends WeekSpan>(weeks: readonly T[], date: string): T | null {
  const next = weeks.find((w) => w.effective_from > date);
  return next ? contentAt(weeks, next.effective_from) : null;
}

/** date に有効な期が続いている最初の日 */
export function phaseSince(weeks: readonly WeekSpan[], date: string): string | null {
  const current = contentAt(weeks, date);
  if (!current) return null;
  let since = current.effective_from;
  for (const day of [...new Set(weeks.map((w) => w.effective_from))].filter((d) => d < since).reverse()) {
    if (contentAt(weeks, day)!.phase_no !== current.phase_no) break;
    since = day;
  }
  return since;
}

/**
 * 長く休んだまま、週の内容を組み直していないか。
 * base は、開始日・いま有効な内容を登録した日・最後に再開した日のうち、いちばん新しい日。
 * activityDates は開始日から今日までの活動日（古い順）。軽い内容を1回行っただけでは解除しない。
 * 組み直しや再開のあとも、そこから長く活動がなければ、もう一度組み直し待ちにする。
 */
export function needsRebuild(activityDates: readonly string[], startDate: string, base: string, today: string): boolean {
  const before = activityDates.findLast((d) => d <= base) ?? startDate;
  const points = [before, ...activityDates.filter((d) => d > base && d <= today), today];
  if (daysBetween(base, points[1]!) >= REST_DAYS) return true;
  return points.some((day, i) => {
    const next = points[i + 1];
    return next !== undefined && daysBetween(day, next) >= REST_DAYS && addDays(day, REST_DAYS) > base;
  });
}

// ---- 記録との照合 ----

/** 運動・学習の記録1件。date は店の日付。plan_week_id は、いまの計画のものだけを持つ */
export interface ActivityLog {
  date: string;
  plan_week_id: string | null;
  plan_light: boolean;
  metrics: Record<string, unknown> | null;
}

/** 記録が指している計画の項目 */
interface ItemRef {
  no: number;
  /** 記録された結果。番号は含まない */
  actual: Record<string, unknown>;
  /** 番号の場所（metrics の下） */
  path: string;
}

/** 記録に書かれた項目の番号。検証前の metrics でも呼ばれるので、形が違うものは無視する */
export function itemRefs(domain: DomainType, metrics: Record<string, unknown> | null | undefined): ItemRef[] {
  if (!metrics) return [];
  const pick = (value: unknown, path: string): ItemRef[] => {
    if (typeof value !== "object" || value === null) return [];
    const { item_no: no, ...actual } = value as Record<string, unknown>;
    return typeof no === "number" ? [{ no, actual, path }] : [];
  };
  if (domain !== "fitness") return pick(metrics, "item_no");
  if (!Array.isArray(metrics.exercises)) return [];
  return metrics.exercises.flatMap((exercise, i) => pick(exercise, `exercises[${i}].item_no`));
}

/**
 * 記録と、出来事の日に有効だった週の内容 week の食い違いを調べる。
 * hideItems のときは、番号の一覧を返さない（停止中などで、内容を顧客に渡していないため）。
 */
export function validatePlanRefs(
  domain: DomainType,
  metrics: Record<string, unknown> | undefined,
  week: PlanWeekBody | null,
  prefix: string,
  hideItems: boolean,
): SchemaIssue[] {
  const issues: SchemaIssue[] = [];
  for (const { no, path, actual } of itemRefs(domain, metrics)) {
    const item = week?.items.find((i) => i.no === no);
    if (!item) {
      const known = week && !hideItems ? `使える番号: ${week.items.map((i) => `${i.no} ${i.name}`).join("、")}。` : "";
      issues.push({ path: `${prefix}.${path}`, message: `その日の計画にない番号です。${known}当てはまらなければ、番号を外せば記録できます` });
    } else if (actual.item_done !== undefined && item.measure !== "range") {
      issues.push({ path: `${prefix}.item_done`, message: "範囲を決めた項目（measure が range）だけに使えます" });
    }
  }
  if (metrics?.item_done !== undefined && metrics.item_no === undefined) {
    issues.push({ path: `${prefix}.item_done`, message: "item_no と一緒に送ってください" });
  }
  if (typeof metrics?.correct === "number" && typeof metrics.questions === "number" && metrics.correct > metrics.questions) {
    issues.push({ path: `${prefix}.correct`, message: "問題数（questions）以下にしてください" });
  }
  return issues;
}

export interface ItemProgress {
  no: number;
  name: string;
  /** fitness は行った日数。english は times なら回数、minutes なら合計分、range なら終えたら1 */
  done: number;
  target: number | null;
  /** いちばん新しい記録。軽めに行ったものも含む */
  last: { date: string; light: boolean; actual: Record<string, unknown> } | null;
}

export interface WeekProgress {
  /** 計画に沿って運動した日数と目標。項目ごとに数える業種では null */
  done: number | null;
  target: number | null;
  /** 軽めに行った数。fitness は日数、english は件数 */
  light: number;
  /** 計画と結びついていない記録の件数 */
  unlinked: number;
  items: ItemProgress[];
}

/**
 * 1週間の進み具合（docs/detailed-design.md 18.4）。logs はその週の記録（古い順）、week はその週に最後に有効だった内容。
 * 回数は週全体で数え、項目ごとの結果は week の分だけを数える（番号は週の内容の中だけで意味を持つため）。
 */
export function weekProgress(domain: DomainType, week: { id: string; body: PlanWeekBody }, logs: readonly ActivityLog[]): WeekProgress {
  const linked = logs.filter((l) => l.plan_week_id !== null);
  const lightLogs = linked.filter((l) => l.plan_light);
  const lightDays = new Set(lightLogs.map((l) => l.date));
  const days = new Set(linked.map((l) => l.date));
  const byDay = week.body.sessions_per_week !== undefined;

  const records = linked
    .filter((l) => l.plan_week_id === week.id)
    .flatMap((l) => itemRefs(domain, l.metrics).map((ref) => ({ ...ref, date: l.date, light: byDay ? lightDays.has(l.date) : l.plan_light })));
  const items = week.body.items.map((item): ItemProgress => {
    const all = records.filter((r) => r.no === item.no);
    const full = all.filter((r) => !r.light);
    const last = all.at(-1);
    const base = { no: item.no, name: item.name, last: last ? { date: last.date, light: last.light, actual: last.actual } : null };
    switch (item.measure) {
      case "times":
        return { ...base, done: full.length, target: item.times ?? null };
      case "minutes": {
        const minutes = full.reduce((sum, r) => sum + (typeof r.actual.study_min === "number" ? r.actual.study_min : 0), 0);
        return { ...base, done: Math.round(minutes * 100) / 100, target: item.minutes ?? null };
      }
      case "range":
        return { ...base, done: full.some((r) => r.actual.item_done === true) ? 1 : 0, target: 1 };
      case undefined:
        return { ...base, done: new Set(full.map((r) => r.date)).size, target: null };
    }
  });
  return {
    done: byDay ? days.size - lightDays.size : null,
    target: week.body.sessions_per_week ?? null,
    light: byDay ? lightDays.size : lightLogs.length,
    unlinked: logs.length - linked.length,
    items,
  };
}

export type PlanStatus = "none" | "paused" | "not_started" | "rebuild" | "active";

// ---- 確認文 ----

/** 「10回×3セット・4kg」のように、項目の量を1行で示す */
export function describeAmount(item: PlanItem): string {
  const parts: string[] = [];
  const unit = item.reps !== undefined ? `${item.reps}回` : item.duration_sec !== undefined ? `${item.duration_sec}秒` : null;
  if (unit && item.sets !== undefined) parts.push(`${unit}×${item.sets}セット`);
  else if (unit) parts.push(unit);
  else if (item.sets !== undefined) parts.push(`${item.sets}セット`);
  if (item.reps !== undefined && item.duration_sec !== undefined) parts.push(`${item.duration_sec}秒`);
  if (item.weight_kg !== undefined) parts.push(`${item.weight_kg}kg`);
  if (item.duration_min !== undefined) parts.push(`${item.duration_min}分`);
  if (item.times !== undefined) parts.push(`週${item.times}回`);
  if (item.minutes !== undefined) parts.push(`週に合計${item.minutes}分`);
  if (item.range !== undefined) parts.push(item.range);
  return parts.length > 0 ? parts.join("・") : "量の指定なし";
}

function describeItem(item: PlanItem): string {
  return describeAmount(item) + (item.note ? `（${item.note}）` : "");
}

const itemLabel = (item: PlanItem) => (item.session === undefined ? item.name : `${item.name}（${item.session}回目）`);
const AMOUNTS = ["sets", "reps", "weight_kg", "duration_sec", "duration_min", "times", "minutes"] as const;

/** 週の内容を1行ずつ書き出す */
export function describeWeek(week: PlanWeekBody): string[] {
  return [
    ...week.items.map((item) => `・${item.no}. ${itemLabel(item)}: ${describeItem(item)}`),
    ...(week.sessions_per_week === undefined ? [] : [`回数: 週${week.sessions_per_week}回`]),
    `軽くするとき: ${week.light_menu ?? "（なし）"}`,
  ];
}

/**
 * 前の内容からの変更点を1行ずつ書き出す。量が増える所には【増】を付ける（新しく量を決めた所も含む）。
 * 名前と「何回目か」が同じ項目どうしを比べ、残りは追加・削除として示す。
 */
export function describeWeekChanges(before: PlanWeekBody, after: PlanWeekBody): string[] {
  const rest = [...before.items];
  const lines = after.items.map((item) => {
    const i = rest.findIndex((old) => old.name === item.name && old.session === item.session);
    if (i < 0) return `・${item.no}. ${itemLabel(item)}: ${describeItem(item)}【追加】`;
    const [old] = rest.splice(i, 1);
    const label = `・${item.no}. ${itemLabel(item)}: `;
    if (describeItem(old!) === describeItem(item)) return `${label}${describeItem(item)}（変更なし）`;
    const more = AMOUNTS.some((key) => (item[key] ?? 0) > (old![key] ?? 0));
    return `${label}${describeItem(old!)} → ${describeItem(item)}${more ? "【増】" : ""}`;
  });
  for (const old of rest) lines.push(`・${itemLabel(old)}: ${describeItem(old)}【削除】`);

  const [was, now] = [before.sessions_per_week, after.sessions_per_week];
  if (now !== undefined) {
    lines.push(was === now ? `回数: 週${now}回（変更なし）` : `回数: 週${was ?? 0}回 → 週${now}回${now > (was ?? 0) ? "【増】" : ""}`);
  }
  const [oldLight, newLight] = [before.light_menu ?? "（なし）", after.light_menu ?? "（なし）"];
  lines.push(`軽くするとき: ${oldLight === newLight ? `${newLight}（変更なし）` : `${oldLight} → ${newLight}`}`);
  return lines;
}

export function describePhases(phases: PlanBody["phases"]): string {
  return phases
    .map((p, i) => {
      const weeks = `目安${p.target_weeks}週${p.min_weeks === undefined ? "" : `・最短${p.min_weeks}週`}`;
      return `\n  ${i + 1} ${p.name}（${weeks}）: ${p.aim}${p.advance_condition ? ` ／ 次へ進む条件: ${p.advance_condition}` : ""}`;
    })
    .join("");
}

export function describeConstraints(constraints: readonly string[]): string {
  return `動かせない条件: ${constraints.length > 0 ? constraints.join("、") : "（なし）"}`;
}

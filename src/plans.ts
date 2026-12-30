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
 */
export function needsRebuild(activityDates: readonly string[], startDate: string, base: string, today: string): boolean {
  const before = activityDates.findLast((d) => d <= base) ?? startDate;
  const points = [before, ...activityDates.filter((d) => d > base && d <= today), today];
  return points.some((day, i) => {
    const next = points[i + 1];
    return next !== undefined && daysBetween(day, next) >= REST_DAYS && addDays(day, REST_DAYS) > base;
  });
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

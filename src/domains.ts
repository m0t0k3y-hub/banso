import beautyEstheticAttributes from "../schemas/attributes/beauty_esthetic.json";
import englishAttributes from "../schemas/attributes/english.json";
import fitnessAttributes from "../schemas/attributes/fitness.json";
import beautyEstheticMetrics from "../schemas/metrics/beauty_esthetic.json";
import commonMetrics from "../schemas/metrics/common.json";
import englishMetrics from "../schemas/metrics/english.json";
import fitnessMetrics from "../schemas/metrics/fitness.json";
import { assertSupportedSchema, type JsonSchema, type SchemaIssue, validateJsonSchema } from "./lib/json-schema";
import { localDate } from "./lib/time";
import type { DomainType } from "./skills";

/**
 * 業種別の記録カテゴリと metrics のスキーマ（docs/detailed-design.md 4.3）。
 * スキーマの正は schemas/metrics/*.json。condition（common.json）は体調を記録する業種だけが持つ。english は記録しない（13章、決定37）。
 */
interface MetricsFile {
  categories: Record<string, unknown>;
}

function buildCategories(...files: MetricsFile[]): Record<string, JsonSchema> {
  const out: Record<string, JsonSchema> = {};
  for (const file of files) {
    for (const [category, schema] of Object.entries(file.categories)) {
      assertSupportedSchema(schema, category);
      out[category] = schema;
    }
  }
  return out;
}

export const metricsSchemas: Record<DomainType, Record<string, JsonSchema>> = {
  fitness: buildCategories(fitnessMetrics, commonMetrics),
  english: buildCategories(englishMetrics),
  beauty_esthetic: buildCategories(beautyEstheticMetrics, commonMetrics),
};

function attributesSchema(domain: string, file: { schema: unknown }): JsonSchema {
  assertSupportedSchema(file.schema, `attributes.${domain}`);
  return file.schema;
}

/** 業種別の目標値・属性（programs.attributes_json、docs/detailed-design.md 4.9）。正は schemas/attributes/*.json */
export const attributesSchemas: Record<DomainType, JsonSchema> = {
  fitness: attributesSchema("fitness", fitnessAttributes),
  english: attributesSchema("english", englishAttributes),
  beauty_esthetic: attributesSchema("beauty_esthetic", beautyEstheticAttributes),
};

export function attributeKeysOf(domain: DomainType): string[] {
  return Object.keys(attributesSchemas[domain].properties ?? {});
}

export function validateAttributes(domain: DomainType, attributes: unknown): SchemaIssue[] {
  return validateJsonSchema(attributesSchemas[domain], attributes, "attributes");
}

export function isDomainType(value: string): value is DomainType {
  return Object.hasOwn(metricsSchemas, value);
}

export function categoriesOf(domain: DomainType): string[] {
  return Object.keys(metricsSchemas[domain]);
}

/** 体調を記録する業種か。記録しない業種では condition_level は常に normal とする */
export function tracksCondition(domain: DomainType): boolean {
  return Object.hasOwn(metricsSchemas[domain], "condition");
}

/** カテゴリと metrics を検証する。問題がなければ空配列。`prefix` はエラーの項目名の先頭（例 `entries[0]`）。 */
export function validateEntryMetrics(
  domain: DomainType,
  category: string,
  metrics: unknown,
  prefix: string,
): SchemaIssue[] {
  const schema = metricsSchemas[domain][category];
  if (!schema) {
    return [
      {
        path: `${prefix}.category`,
        message: `この業種で使えるカテゴリは ${categoriesOf(domain).join(", ")} です`,
      },
    ];
  }
  if (metrics === undefined) return [];
  return validateJsonSchema(schema, metrics, `${prefix}.metrics`);
}

/** 業種ごとの「1日で合計する項目」（x-daily-sum）。カテゴリをまたいで重複を除き、定義順に並べる。 */
export function dailySumKeys(domain: DomainType): string[] {
  return markedKeys(domain, "x-daily-sum");
}

function markedKeys(domain: DomainType, mark: "x-daily-sum" | "x-daily-latest"): string[] {
  const keys = new Set<string>();
  for (const schema of Object.values(metricsSchemas[domain])) {
    for (const [name, prop] of Object.entries(schema.properties ?? {})) {
      if (prop[mark]) keys.add(name);
    }
  }
  return [...keys];
}

/**
 * metrics の配列から日合計を出す。サーバーは足し算だけを行う（docs/detailed-design.md 4.2）。
 * 業種の★項目はすべてキーとして返し、記録がなければ 0。
 */
export function sumDailyTotals(domain: DomainType, metricsList: readonly unknown[]): Record<string, number> {
  const totals: Record<string, number> = {};
  const keys = dailySumKeys(domain);
  for (const key of keys) totals[key] = 0;
  for (const metrics of metricsList) {
    if (typeof metrics !== "object" || metrics === null) continue;
    for (const key of keys) {
      const v = (metrics as Record<string, unknown>)[key];
      if (typeof v === "number" && Number.isFinite(v)) totals[key]! += v;
    }
  }
  // 小数の足し算の誤差を丸める
  for (const key of keys) totals[key] = Math.round(totals[key]! * 100) / 100;
  return totals;
}

export type ConditionLevel = "normal" | "caution" | "urgent";
const SEVERITY: Record<ConditionLevel, number> = { normal: 0, caution: 1, urgent: 2 };

export interface DailyTrend {
  date: string;
  /** その日に記録のあった項目だけ。★は日合計、x-daily-latest はその日の最新値 */
  metrics: Record<string, number>;
  condition_level: ConditionLevel;
}

/**
 * 記録（古い順）を日ごとに集計する（docs/detailed-design.md 4.8 の trends）。記録のない日は含めない。
 * 記録のない項目は 0 とせず省く（体重だけ記録した日が「0 kcal」に見えないように）。
 */
export function dailyTrends(
  domain: DomainType,
  rows: readonly { recorded_at: string; condition_level: ConditionLevel; metrics: Record<string, unknown> | null }[],
  timeZone: string,
): DailyTrend[] {
  const sums = dailySumKeys(domain);
  const latest = markedKeys(domain, "x-daily-latest");
  const days = new Map<string, DailyTrend>();
  for (const row of rows) {
    const date = localDate(Date.parse(row.recorded_at), timeZone);
    let day = days.get(date);
    if (!day) days.set(date, (day = { date, metrics: {}, condition_level: "normal" }));
    if (SEVERITY[row.condition_level] > SEVERITY[day.condition_level]) day.condition_level = row.condition_level;
    for (const key of sums) {
      const v = row.metrics?.[key];
      if (typeof v === "number") day.metrics[key] = Math.round(((day.metrics[key] ?? 0) + v) * 100) / 100;
    }
    for (const key of latest) {
      const v = row.metrics?.[key];
      if (typeof v === "number") day.metrics[key] = v;
    }
  }
  return [...days.values()];
}

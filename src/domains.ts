import beautyEstheticMetrics from "../schemas/metrics/beauty_esthetic.json";
import commonMetrics from "../schemas/metrics/common.json";
import englishMetrics from "../schemas/metrics/english.json";
import fitnessMetrics from "../schemas/metrics/fitness.json";
import { assertSupportedSchema, type JsonSchema, type SchemaIssue, validateJsonSchema } from "./lib/json-schema";
import type { DomainType } from "./skills";

/**
 * 業種別の記録カテゴリと metrics のスキーマ（docs/detailed-design.md 4.3）。
 * スキーマの正は schemas/metrics/*.json。condition は全業種共通（common.json）。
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
  english: buildCategories(englishMetrics, commonMetrics),
  beauty_esthetic: buildCategories(beautyEstheticMetrics, commonMetrics),
};

export function isDomainType(value: string): value is DomainType {
  return Object.hasOwn(metricsSchemas, value);
}

export function categoriesOf(domain: DomainType): string[] {
  return Object.keys(metricsSchemas[domain]);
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
  const keys = new Set<string>();
  for (const schema of Object.values(metricsSchemas[domain])) {
    for (const [name, prop] of Object.entries(schema.properties ?? {})) {
      if (prop["x-daily-sum"]) keys.add(name);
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

import { isCalendarDate } from "./time";

/**
 * 業種別スキーマ（schemas/）用の最小限の JSON Schema 検証器。
 * Workers では Ajv（実行時コード生成）が使えないため、使うキーワードだけを実装する。
 * 未対応のキーワードを含むスキーマは assertSupportedSchema で読み込み時に失敗させ、黙って無視しない。
 */

export interface JsonSchema {
  type?: "object" | "array" | "string" | "number" | "integer" | "boolean";
  enum?: readonly (string | number)[];
  properties?: Record<string, JsonSchema>;
  required?: readonly string[];
  additionalProperties?: false;
  items?: JsonSchema;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  /** 日付（YYYY-MM-DD）だけに対応 */
  format?: "date";
  /** today_totals で1日合計する数値項目（docs/detailed-design.md 4.3 の★） */
  "x-daily-sum"?: true;
  /** カルテの推移で、その日の最新値を使う数値項目（docs/detailed-design.md 4.8） */
  "x-daily-latest"?: true;
}

export interface SchemaIssue {
  /** 問題の場所。`prefix.kcal`、`prefix.exercises[0].name` の形 */
  path: string;
  message: string;
}

const SUPPORTED_KEYWORDS = new Set([
  "type",
  "enum",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "minimum",
  "maximum",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "format",
  "x-daily-sum",
  "x-daily-latest",
]);

/** スキーマが本検証器の対応範囲だけで書かれているか検査する。違反があれば例外。 */
export function assertSupportedSchema(schema: unknown, where = "$"): asserts schema is JsonSchema {
  if (typeof schema !== "object" || schema === null || Array.isArray(schema)) {
    throw new Error(`${where}: schema must be an object`);
  }
  for (const [key, value] of Object.entries(schema)) {
    if (!SUPPORTED_KEYWORDS.has(key)) throw new Error(`${where}: unsupported keyword "${key}"`);
    if (key === "additionalProperties" && value !== false) {
      throw new Error(`${where}: additionalProperties must be false`);
    }
    if (key === "format" && value !== "date") throw new Error(`${where}: unsupported format "${String(value)}"`);
    if (key === "properties") {
      for (const [prop, sub] of Object.entries(value as Record<string, unknown>)) {
        assertSupportedSchema(sub, `${where}.${prop}`);
      }
    }
    if (key === "items") assertSupportedSchema(value, `${where}[]`);
  }
}

export function validateJsonSchema(schema: JsonSchema, value: unknown, path: string): SchemaIssue[] {
  const issues: SchemaIssue[] = [];
  validate(schema, value, path, issues);
  return issues;
}

function validate(schema: JsonSchema, value: unknown, path: string, issues: SchemaIssue[]): void {
  if (schema.enum && !schema.enum.includes(value as string | number)) {
    issues.push({ path, message: `次のいずれかにしてください: ${schema.enum.join(", ")}` });
    return;
  }

  switch (schema.type) {
    case "object": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        issues.push({ path, message: "オブジェクトにしてください" });
        return;
      }
      const record = value as Record<string, unknown>;
      const props = schema.properties ?? {};
      for (const name of schema.required ?? []) {
        if (record[name] === undefined) issues.push({ path: `${path}.${name}`, message: "必須です" });
      }
      for (const [name, v] of Object.entries(record)) {
        const sub = props[name];
        if (!sub) {
          if (schema.additionalProperties === false) {
            issues.push({
              path: `${path}.${name}`,
              message: `定義されていない項目です。使える項目: ${Object.keys(props).join(", ")}`,
            });
          }
          continue;
        }
        if (v === undefined) continue;
        validate(sub, v, `${path}.${name}`, issues);
      }
      return;
    }
    case "array": {
      if (!Array.isArray(value)) {
        issues.push({ path, message: "配列にしてください" });
        return;
      }
      if (schema.minItems !== undefined && value.length < schema.minItems) {
        issues.push({ path, message: `${schema.minItems}件以上にしてください` });
      }
      if (schema.maxItems !== undefined && value.length > schema.maxItems) {
        issues.push({ path, message: `${schema.maxItems}件以内にしてください` });
      }
      if (schema.items) {
        value.forEach((item, i) => validate(schema.items!, item, `${path}[${i}]`, issues));
      }
      return;
    }
    case "string": {
      if (typeof value !== "string") {
        issues.push({ path, message: "文字列にしてください" });
        return;
      }
      if (schema.minLength !== undefined && value.length < schema.minLength) {
        issues.push({ path, message: `${schema.minLength}文字以上にしてください` });
      }
      if (schema.maxLength !== undefined && value.length > schema.maxLength) {
        issues.push({ path, message: `${schema.maxLength}文字以内にしてください` });
      }
      if (schema.format === "date" && !isCalendarDate(value)) {
        issues.push({ path, message: "日付（例 2026-12-01）にしてください" });
      }
      return;
    }
    case "number":
    case "integer": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        issues.push({ path, message: "数値にしてください" });
        return;
      }
      if (schema.type === "integer" && !Number.isInteger(value)) {
        issues.push({ path, message: "整数にしてください" });
        return;
      }
      if (
        (schema.minimum !== undefined && value < schema.minimum) ||
        (schema.maximum !== undefined && value > schema.maximum)
      ) {
        issues.push({ path, message: `${schema.minimum ?? "-∞"}〜${schema.maximum ?? "∞"} の範囲にしてください` });
      }
      return;
    }
    case "boolean":
      if (typeof value !== "boolean") issues.push({ path, message: "true か false にしてください" });
      return;
    case undefined:
      return;
  }
}

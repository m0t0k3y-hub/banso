import type { CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import { toolError } from "./tool-result";

/**
 * ツール引数の検証（docs/detailed-design.md 4.1）。
 *
 * SDK に厳密なスキーマを渡すと、不適合な引数は SDK が先に弾き、エラーが共通形（error_code / fix_hint / fields）
 * にならない。そこで SDK には何でも受け取る「広いスキーマ」を渡し、ツールの中で厳密なスキーマで検証する。
 * 広いスキーマには厳密なスキーマから作った JSON Schema を meta として載せ、tools/list で AI に見える
 * 引数の定義（型・上限・必須・説明）は厳密なものと同じにする。
 */
export function advertisedInputSchema(strict: z.ZodObject) {
  const json = z.toJSONSchema(strict, { io: "input", unrepresentable: "any" }) as {
    properties?: Record<string, Record<string, unknown>>;
    required?: string[];
  };
  const shape: Record<string, z.ZodType> = {};
  for (const [key, prop] of Object.entries(json.properties ?? {})) {
    shape[key] = z.unknown().optional().meta(prop);
  }
  return z.object(shape).meta({ required: json.required ?? [] });
}

export type ParsedInput<T> = { ok: true; data: T } | { ok: false; result: CallToolResult };

/** 厳密なスキーマで検証する。不適合なら VALIDATION_FAILED の結果を返す。 */
export function parseToolInput<T extends z.ZodObject>(strict: T, args: unknown): ParsedInput<z.output<T>> {
  const parsed = strict.safeParse(args ?? {}, { error: japaneseMessage });
  if (parsed.success) return { ok: true, data: parsed.data };

  const issues = parsed.error.issues.map((issue) => ({ path: formatPath(issue.path), message: issue.message }));
  return {
    ok: false,
    result: toolError({
      code: "VALIDATION_FAILED",
      message: "引数に不備があったため、実行しませんでした。",
      fixHint: `次の項目を直して、もう一度呼んでください。${issues.map((i) => `${i.path}: ${i.message}`).join(" / ")}`,
      fields: [...new Set(issues.map((i) => i.path))],
    }),
  };
}

/** ['entries', 0, 'summary'] → 'entries[0].summary' */
export function formatPath(path: readonly PropertyKey[]): string {
  let out = "";
  for (const seg of path) {
    if (typeof seg === "number") out += `[${seg}]`;
    else out += out === "" ? String(seg) : `.${String(seg)}`;
  }
  return out === "" ? "(引数全体)" : out;
}

function japaneseMessage(issue: z.core.$ZodRawIssue): string | undefined {
  switch (issue.code) {
    case "invalid_type":
      return issue.input === undefined ? "必須です" : `${typeName(issue.expected)}にしてください`;
    case "too_small":
      if (issue.origin === "string") return `${issue.minimum}文字以上にしてください`;
      if (issue.origin === "array") return `${issue.minimum}件以上にしてください`;
      return `${issue.minimum}以上にしてください`;
    case "too_big":
      if (issue.origin === "string") return `${issue.maximum}文字以内にしてください`;
      if (issue.origin === "array") return `${issue.maximum}件以内にしてください`;
      return `${issue.maximum}以下にしてください`;
    case "invalid_value":
      return `次のいずれかにしてください: ${issue.values.map(String).join(", ")}`;
    case "unrecognized_keys":
      return `定義されていない項目があります: ${issue.keys.join(", ")}`;
    case "invalid_format":
      return issue.format === "uuid" ? "UUID の形式にしてください" : `${issue.format} の形式にしてください`;
    default:
      return undefined; // zod の既定の文言
  }
}

function typeName(expected: string): string {
  switch (expected) {
    case "string":
      return "文字列";
    case "number":
      return "数値";
    case "array":
      return "配列";
    case "object":
    case "record":
      return "オブジェクト";
    case "boolean":
      return "真偽値";
    default:
      return expected;
  }
}

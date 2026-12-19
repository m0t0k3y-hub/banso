import type { CallToolResult } from "@modelcontextprotocol/server";

/**
 * ツール結果の共通形（docs/detailed-design.md 4.1）。
 * structuredContent と、構造化データを読まないクライアント向けの text を必ず両方返す。
 */
export function toolOk<T extends Record<string, unknown>>(structured: T, summary: string): CallToolResult {
  return {
    content: [{ type: "text", text: `${summary}\n\n${JSON.stringify(structured)}` }],
    structuredContent: structured,
  };
}

export type ToolErrorCode =
  | "VALIDATION_FAILED"
  | "LIMIT_EXCEEDED"
  | "NOT_FOUND"
  | "CONFIRM_INVALID"
  | "CONFLICT"
  | "FORBIDDEN_ACTION"
  | "RATE_LIMITED";

export interface ToolErrorInput {
  code: ToolErrorCode;
  /** 利用者向けの説明（日本語） */
  message: string;
  /** AI 向けの直し方 */
  fixHint: string;
  /** 問題のある引数名 */
  fields?: string[];
  /** RATE_LIMITED のときに付ける */
  retryAfterSec?: number;
}

/**
 * ツールのエラー結果。権限外のデータは NOT_FOUND とし、存在の有無を漏らさない（docs/basic-design.md 4.3.5）。
 */
export function toolError(input: ToolErrorInput): CallToolResult {
  const structured: Record<string, unknown> = {
    error_code: input.code,
    message: input.message,
    fix_hint: input.fixHint,
    fields: input.fields ?? [],
  };
  if (input.retryAfterSec !== undefined) structured.retry_after_sec = input.retryAfterSec;
  return {
    isError: true,
    content: [{ type: "text", text: `${input.message}\n\n${JSON.stringify(structured)}` }],
    structuredContent: structured,
  };
}

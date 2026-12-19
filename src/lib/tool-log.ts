import type { CallToolResult } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import type { AuthProps } from "../auth/props";
import { sha256Hex } from "./idempotency";
import { count } from "./monitor";
import { limitTool, type ToolName } from "./rate-limit";

/**
 * レート制限を確かめてからツール呼び出しを実行し、許可された項目だけをログに出す（docs/basic-design.md 6.7）。
 * 記録するのはツール名・結果ステータス・処理時間・エラー種別・ハッシュ化した ID だけ。
 * 引数・結果の中身・props は出さない。
 */
export async function runTool(
  tool: ToolName,
  props: AuthProps,
  fn: () => Promise<CallToolResult>,
): Promise<CallToolResult> {
  const started = Date.now();
  let status = "ok";
  let errorType: string | undefined;
  try {
    const result = (await limitTool(env, tool, props.user_id)) ?? (await fn());
    if (result.isError) {
      status = "error";
      const code = (result.structuredContent as { error_code?: unknown } | undefined)?.error_code;
      errorType = typeof code === "string" ? code : "unknown";
    }
    return result;
  } catch (error) {
    status = "exception";
    errorType = error instanceof Error ? error.name : "unknown";
    throw error;
  } finally {
    count("tool_call");
    if (status === "exception") count("error");
    const [user, workspace] = await Promise.all([hashId(props.user_id), hashId(props.workspace_id)]);
    const line = { event: "tool_call", tool, status, error_type: errorType, duration_ms: Date.now() - started, user, workspace };
    if (status === "exception") console.error(JSON.stringify(line));
    else console.log(JSON.stringify(line));
  }
}

async function hashId(id: string): Promise<string> {
  return (await sha256Hex(`banso-log:${id}`)).slice(0, 16);
}

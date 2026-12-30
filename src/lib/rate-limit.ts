import type { CallToolResult } from "@modelcontextprotocol/server";
import { toolError } from "./tool-result";

/**
 * レート制限（docs/detailed-design.md 5章）。上限値は wrangler.jsonc の ratelimits にある。
 * カウンタは拠点ごとの概算で、残り時間は分からないため、待ち時間は期間の長さ（60秒）を返す。
 */
export const RETRY_AFTER_SEC = 60;

/** ツールごとに使うバインディング。ツールを足したらここにも足す（足さないと型エラーになる）。 */
const TOOL_LIMITERS = {
  get_daily_briefing: "RATE_READ",
  get_contact_guide: "RATE_READ",
  get_my_records: "RATE_READ",
  list_clients_status: "RATE_READ",
  get_client_detail: "RATE_READ",
  list_stamps: "RATE_READ",
  list_guidance_policies: "RATE_READ",
  get_client_plan: "RATE_READ",
  record_daily_activity: "RATE_RECORD",
  confirm_direct_notes: "RATE_RECORD",
  set_timed_message: "RATE_RECORD",
  assign_guidance_policy: "RATE_RECORD",
  update_client_program: "RATE_PROGRAM",
  manage_guidance_policy: "RATE_PROGRAM",
  save_client_plan: "RATE_PROGRAM",
  set_plan_week: "RATE_PROGRAM",
  change_plan_status: "RATE_PROGRAM",
  create_invite: "RATE_INVITE",
  request_withdrawal: "RATE_CRITICAL",
  end_client_contract: "RATE_CRITICAL",
  reassign_client: "RATE_CRITICAL",
} as const satisfies Record<string, keyof Env>;

export type ToolName = keyof typeof TOOL_LIMITERS;

/** 利用者・ツール単位。上限を超えていれば RATE_LIMITED の結果を返す。 */
export async function limitTool(env: Env, tool: ToolName, userId: string): Promise<CallToolResult | null> {
  const { success } = await env[TOOL_LIMITERS[tool]].limit({ key: `${userId}:${tool}` });
  if (success) return null;
  return toolError({
    code: "RATE_LIMITED",
    message: "短い時間に何度も実行されたため、いったん止めました。",
    fixHint: `${RETRY_AFTER_SEC}秒ほど待ってから、もう一度呼んでください。続けて呼び直さないでください。`,
    retryAfterSec: RETRY_AFTER_SEC,
  });
}

/** 利用者の全リクエストの合計。超えていれば false */
export async function withinUserLimit(env: Env, userId: string): Promise<boolean> {
  return (await env.RATE_USER.limit({ key: userId })).success;
}

/**
 * ログイン前のリクエスト（IPアドレス単位）。超えていれば false。
 * /oauth/token は ChatGPT / Claude のサーバーから届き、多くの利用者が同じ IP になるため、上限を分ける。
 */
export async function withinIpLimit(env: Env, request: Request): Promise<boolean> {
  const limiter = new URL(request.url).pathname === "/oauth/token" ? env.RATE_TOKEN : env.RATE_LOGIN;
  return (await limiter.limit({ key: ipKey(request.headers.get("CF-Connecting-IP") ?? "unknown") })).success;
}

/** お店のスタンプ画像の配信（IPアドレス単位）。店の Wi-Fi から多くの顧客が開くことがあるので、画面とは分けて多めにする */
export async function withinImageLimit(env: Env, request: Request): Promise<boolean> {
  return (await env.RATE_IMAGE.limit({ key: ipKey(request.headers.get("CF-Connecting-IP") ?? "unknown") })).success;
}

/** IPv6 は1契約に /64 が丸ごと割り当てられるので、先頭64ビットでまとめる */
export function ipKey(ip: string): string {
  if (!ip.includes(":")) return ip;
  const [head = "", tail] = ip.split("::") as [string, string?];
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return groups
    .slice(0, 4)
    .map((g) => Number.parseInt(g, 16).toString(16))
    .join(":");
}

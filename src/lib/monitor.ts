import { env, waitUntil } from "cloudflare:workers";
import { nowIso } from "./time";

export type CounterKind = "tool_call" | "error" | "auth_failure";

/** 認証に失敗した場所。URL の残りの部分（認可コードなど）は残さない */
interface AuthFailure {
  route: string;
  status: number;
}

/** 件数を数える単位（UTC の YYYY-MM-DDTHH） */
export function hourOf(iso: string): string {
  return iso.slice(0, 13);
}

/**
 * 監視用の件数を1増やす（docs/basic-design.md 6.7）。応答は待たせず、失敗しても利用者の処理には影響させない。
 * 認証の失敗は誰でも起こせるため、D1 への書き込みが際限なく増えないよう毎分の件数に上限を付ける。
 */
export function count(kind: CounterKind, detail?: AuthFailure): void {
  waitUntil(
    increment(kind, detail).catch((error: unknown) => {
      const errorType = error instanceof Error ? error.name : "unknown";
      console.error(JSON.stringify({ event: "monitor", kind, status: "exception", error_type: errorType }));
    }),
  );
}

async function increment(kind: CounterKind, detail?: AuthFailure): Promise<void> {
  if (kind === "auth_failure" && !(await env.RATE_MONITOR.limit({ key: kind })).success) return;
  if (detail) console.warn(JSON.stringify({ event: "auth_failure", ...detail }));
  await env.DB.prepare(
    "INSERT INTO ops_counters (hour, kind, count) VALUES (?, ?, 1) ON CONFLICT (hour, kind) DO UPDATE SET count = count + 1",
  )
    .bind(hourOf(nowIso()), kind)
    .run();
}

/** 応答から、サーバーのエラーと認証の失敗を数える */
export function countResponse(request: Request, status: number): void {
  if (status >= 500) count("error");
  else if (isAuthFailure(request, status)) count("auth_failure", { route: routeOf(request), status });
}

const AUTH_ROUTES = ["/mcp/client", "/mcp/provider", "/oauth/token", "/callback/line", "/callback/google"];

function routeOf(request: Request): string {
  const { pathname } = new URL(request.url);
  return AUTH_ROUTES.includes(pathname) ? pathname : "other";
}

function isAuthFailure(request: Request, status: number): boolean {
  const { pathname } = new URL(request.url);
  // トークンなしの 401 は、AIアプリが接続を始めるときの正常な手順なので数えない
  if (pathname.startsWith("/mcp/")) return (status === 401 && request.headers.has("Authorization")) || status === 403;
  if (pathname === "/oauth/token") return status === 400 || status === 401;
  if (pathname.startsWith("/callback/")) return status >= 400 && status !== 429;
  return false;
}

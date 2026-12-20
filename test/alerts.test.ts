import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { notifyOperator } from "../src/alerts";
import { runScheduledJobs } from "../src/cron";
import { type CounterKind, hourOf } from "../src/lib/monitor";
import { msToIso } from "../src/lib/time";
import { callTool, postToken, randomIp, type Seed, seed } from "./helpers";

const HOUR = 60 * 60 * 1000;
const NOW = Math.floor(Date.now() / HOUR) * HOUR;

let s: Seed;
let send: ReturnType<typeof vi.fn>;
let testEnv: Env;
beforeEach(async () => {
  await env.DB.batch([env.DB.prepare("DELETE FROM ops_counters"), env.DB.prepare("DELETE FROM ops_alerts")]);
  s = await seed();
  send = vi.fn(async () => ({ messageId: "1" }));
  testEnv = { ...env, ALERT_EMAIL: { send } } as unknown as Env;
});
afterEach(() => {
  vi.restoreAllMocks();
});

const put = (kind: CounterKind, n: number, atMs = NOW - HOUR) =>
  env.DB.prepare("INSERT OR REPLACE INTO ops_counters (hour, kind, count) VALUES (?, ?, ?)").bind(hourOf(msToIso(atMs)), kind, n).run();
const total = async (kind: CounterKind) =>
  (await env.DB.prepare("SELECT COALESCE(SUM(count), 0) AS n FROM ops_counters WHERE kind = ?").bind(kind).first<{ n: number }>())!.n;
/** 記録は応答のあとに行われるので、件数が落ち着くのを待ってから比べる */
async function settled(kind: CounterKind, expected: number): Promise<void> {
  await vi.waitFor(async () => expect(await total(kind)).toBeGreaterThanOrEqual(expected));
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(await total(kind)).toBe(expected);
}
const mail = (i = 0) => send.mock.calls[i]![0] as { from: string; to: string; subject: string; text: string };

describe("通知の条件（docs/basic-design.md 6.7）", () => {
  it("異常がなければ送らない。エラーは件数と割合の両方、認証失敗は100件から", async () => {
    await put("tool_call", 1000);
    await put("error", 49);
    await put("auth_failure", 99);
    expect(await notifyOperator(testEnv, NOW, [])).toBe(0);
    await put("tool_call", 10);
    await put("error", 4);
    expect(await notifyOperator(testEnv, NOW, [])).toBe(0);
    expect(send).not.toHaveBeenCalled();

    await put("tool_call", 1000);
    await put("error", 50);
    await put("auth_failure", 100);
    expect(await notifyOperator(testEnv, NOW, [])).toBe(2);
    expect(send).toHaveBeenCalledTimes(1);
    expect(mail()).toMatchObject({ from: "alerts@example.com", to: "operator@example.com" });
    expect(mail().text).toContain("エラーが 50 件");
    expect(mail().text).toContain("認証の失敗が 100 件");
  });

  it("直前の1時間だけを見て、7日を過ぎた件数は消す", async () => {
    await put("error", 100, NOW);
    await put("error", 100, NOW - 2 * HOUR);
    await put("auth_failure", 500, NOW - 8 * 24 * HOUR);
    expect(await notifyOperator(testEnv, NOW, [])).toBe(0);
    expect(await total("auth_failure")).toBe(0);
    expect(await total("error")).toBe(200);
  });

  it("同じ種類は6時間に1通まで。別の種類はすぐ送る", async () => {
    expect(await notifyOperator(testEnv, NOW, ["purge_oauth"])).toBe(1);
    expect(await notifyOperator(testEnv, NOW + 5 * HOUR, ["purge_oauth"])).toBe(0);
    await put("error", 10, NOW + 4 * HOUR);
    expect(await notifyOperator(testEnv, NOW + 5 * HOUR, ["purge_oauth"])).toBe(1);
    expect(mail(1).text).not.toContain("purge_oauth");
    expect(await notifyOperator(testEnv, NOW + 6 * HOUR, ["purge_oauth"])).toBe(1);
  });

  it("送信に失敗したら、送信済みにせず次の回に送る", async () => {
    send.mockRejectedValueOnce(new Error("E_INTERNAL"));
    await expect(notifyOperator(testEnv, NOW, ["purge_oauth"])).rejects.toThrow();
    expect(await notifyOperator(testEnv, NOW + HOUR, ["purge_oauth"])).toBe(1);
  });

  it("D1 が使えないときも Cron の失敗は送り、実行を失敗にする", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = { ...testEnv, DB: { prepare: () => { throw new Error("D1 down"); } } } as unknown as Env;
    await expect(runScheduledJobs(broken, NOW)).rejects.toThrow("notify_operator");
    expect(send).toHaveBeenCalledTimes(1);
    expect(mail().text).toContain("delete_clients");
    expect(mail().text).toContain("削除が遅れています");
  });

  it("宛先が未設定なら、異常があるときだけ失敗になる", async () => {
    const unset = { ...testEnv, ALERT_EMAIL_TO: "" } as Env;
    expect(await notifyOperator(unset, NOW, [])).toBe(0);
    await expect(notifyOperator(unset, NOW, ["purge_oauth"])).rejects.toThrow("not set");
  });
});

describe("件数の記録", () => {
  it("ツールの呼び出しを数え、入力の誤りや権限外はエラーに数えない", async () => {
    await callTool("/mcp/client", s.clientId, "get_contact_guide");
    await callTool("/mcp/provider", s.ownerId, "get_client_detail", { client_id: "no-such-client" });
    await settled("tool_call", 2);
    expect(await total("error")).toBe(0);
  });

  it("ツールの中の例外はエラーに数える", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await env.DB.prepare("UPDATE workspaces SET timezone = 'Broken/Zone' WHERE id = ?").bind(s.workspaceId).run();
    expect((await callTool("/mcp/client", s.clientId, "get_daily_briefing")).isError).toBe(true);
    await settled("error", 1);
  });

  it("認証の失敗は、不正なトークンだけを数える。トークンなしの401と、招待の期限切れは数えない。ログには場所と状態コードだけを残す", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const open = (path: string, headers: Record<string, string> = {}) =>
      exports.default.fetch(new Request(`http://localhost${path}`, { headers: { Host: "localhost", "CF-Connecting-IP": randomIp(), ...headers } }));
    expect((await open("/mcp/client")).status).toBe(401);
    expect((await open("/invite/x")).status).toBe(410);
    expect((await open("/mcp/client", { Authorization: "Bearer bad" })).status).toBe(401);
    expect((await postToken({ grant_type: "refresh_token", refresh_token: "x" })).status).toBeLessThan(500);
    expect((await open("/callback/line?state=x&code=y")).status).toBe(400);
    expect((await open("/callback/secret-path?code=y")).status).toBe(404);
    await settled("auth_failure", 4);
    const lines = warn.mock.calls.map((c) => String(c[0])).filter((line) => line.includes('"auth_failure"'));
    expect(lines.map((line) => JSON.parse(line)).sort((a, b) => a.route.localeCompare(b.route))).toEqual([
      { event: "auth_failure", route: "/callback/line", status: 400 },
      { event: "auth_failure", route: "/mcp/client", status: 401 },
      { event: "auth_failure", route: "/oauth/token", status: expect.any(Number) },
      { event: "auth_failure", route: "other", status: 404 },
    ]);
  });
});

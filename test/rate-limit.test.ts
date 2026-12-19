import { exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { ipKey } from "../src/lib/rate-limit";
import { callTool, mcpModern, postToken, randomIp, type Seed, seed } from "./helpers";

let s: Seed;
beforeEach(async () => {
  s = await seed();
});

const open = (path: string, ip: string) =>
  exports.default.fetch(new Request(`http://localhost${path}`, { headers: { Host: "localhost", "CF-Connecting-IP": ip } }));

// ローカルのカウンタは毎分0秒に0へ戻る。途中でまたいだときだけ、新しい利用者と IP でやり直す
describe("レート制限（docs/detailed-design.md 5章）", { retry: 2 }, () => {
  it("ツール単位: 6回目の退会申請は RATE_LIMITED。別のツールと別の人には影響しない", async () => {
    const call = (userId: string) => callTool<Record<string, unknown>>("/mcp/client", userId, "request_withdrawal");
    for (let i = 0; i < 5; i++) expect((await call(s.clientId)).isError).toBeFalsy();
    const limited = await call(s.clientId);
    expect(limited.isError).toBe(true);
    expect(limited.structuredContent).toMatchObject({ error_code: "RATE_LIMITED", retry_after_sec: 60 });
    expect((await callTool("/mcp/client", s.clientId, "get_contact_guide")).isError).toBeFalsy();
    const other = await seed();
    expect((await call(other.clientId)).isError).toBeFalsy();
  });

  it("利用者の合計: 121回目は 429 と Retry-After", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      const batch = await Promise.all(Array.from({ length: 10 }, () => mcpModern("/mcp/client", s.clientId, "tools/list")));
      statuses.push(...batch.map((r) => r.status));
    }
    expect(new Set(statuses)).toEqual(new Set([200]));
    const limited = await mcpModern("/mcp/client", s.clientId, "tools/list");
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("60");
    expect((await mcpModern("/mcp/provider", s.ownerId, "tools/list")).status).toBe(200);
  });

  it("ログイン前: 同じ IP の31回目は 429。画面をまたいで数え、別の IP には影響しない", async () => {
    const ip = randomIp();
    for (let i = 0; i < 30; i++) expect((await open(i % 2 ? "/invite/x" : "/callback/line", ip)).status).not.toBe(429);
    const limited = await open("/authorize", ip);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("60");
    expect(await limited.text()).toContain("1分ほど待って");
    expect((await open("/invite/x", randomIp())).status).toBe(410);
    expect((await open("/health", ip)).status).toBe(200);
  });

  it("/oauth/token は同じ IP から30回を超えても止まらない", async () => {
    for (let i = 0; i < 40; i++) expect((await postToken({ grant_type: "refresh_token", refresh_token: "x" })).status).not.toBe(429);
  });

  it("IPv6 は /64 でまとめる", () => {
    expect(ipKey("203.0.113.5")).toBe("203.0.113.5");
    expect(ipKey("2001:db8:1:2:aaaa::1")).toBe("2001:db8:1:2");
    expect(ipKey("2001:0db8:1:2:b:c:d:e")).toBe("2001:db8:1:2");
    expect(ipKey("2001:db8::1")).toBe("2001:db8:0:0");
    expect(ipKey("::1")).toBe("0:0:0:0");
  });
});

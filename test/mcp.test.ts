import { exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { commonSkills } from "../src/skills";
import { accessToken, mcpLegacyInitialize, mcpModern, type Seed, seed } from "./helpers";

let s: Seed;
beforeEach(async () => {
  s = await seed();
});

describe("ルーティングと認証", () => {
  it("/health は 200", async () => {
    const res = await exports.default.fetch("http://localhost/health");
    expect(res.status).toBe(200);
  });

  it("認証なしは 401 と WWW-Authenticate", async () => {
    const res = await mcpModern("/mcp/client", null, "server/discover");
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toContain("Bearer");
  });

  it("エンドポイントとロールが合わないトークンは 403", async () => {
    expect((await mcpModern("/mcp/provider", s.clientId, "server/discover")).status).toBe(403);
    expect((await mcpModern("/mcp/client", s.ownerId, "server/discover")).status).toBe(403);
  });
});

describe("ステートレス MCP（2026-07-28）", () => {
  it("server/discover は共通層SKILLを instructions で返す", async () => {
    const res = await mcpModern("/mcp/client", s.clientId, "server/discover");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      result: { instructions?: string; capabilities: { tools?: { listChanged?: boolean } } };
    };
    expect(body.result.instructions).toBe(commonSkills.client.text);
    // ツール一覧は固定なので変更通知は出さない（docs/basic-design.md 4.3.3）
    expect(body.result.capabilities.tools?.listChanged ?? false).toBe(false);
  });

  it("事業者エンドポイントは事業者用の instructions を返す", async () => {
    const res = await mcpModern("/mcp/provider", s.ownerId, "server/discover");
    const body = (await res.json()) as { result: { instructions?: string } };
    expect(body.result.instructions).toBe(commonSkills.provider.text);
  });

  it("tools/list に応答する", async () => {
    const res = await mcpModern("/mcp/client", s.clientId, "tools/list");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { result: { tools: unknown[] } };
    expect(Array.isArray(body.result.tools)).toBe(true);
  });

  it("Mcp-Session-Id を発行しない", async () => {
    const res = await mcpModern("/mcp/client", s.clientId, "server/discover");
    expect(res.headers.get("Mcp-Session-Id")).toBeNull();
  });
});

describe("旧クライアント（2025-11-25 以前）", () => {
  it("initialize にセッションなしで応答する", async () => {
    const res = await mcpLegacyInitialize("/mcp/client", s.clientId);
    expect(res.status).toBe(200);
    expect(res.headers.get("Mcp-Session-Id")).toBeNull();
    const text = await res.text();
    expect(text).toContain("banso-client");
  });

  it("GET は 405", async () => {
    const res = await exports.default.fetch(
      new Request("http://localhost/mcp/client", {
        headers: { Authorization: `Bearer ${await accessToken("/mcp/client", s.clientId)}`, Host: "localhost" },
      }),
    );
    expect(res.status).toBe(405);
  });
});

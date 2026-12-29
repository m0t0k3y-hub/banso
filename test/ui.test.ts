import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import html from "../src/ui/direct-notes.html";
import { DIRECT_NOTES_UI_URI, MCP_APP_MIME_TYPE } from "../src/ui/direct-notes";
import type { DailyBriefing } from "../src/tools/get_daily_briefing";
import { mcpModern, type Seed, seed } from "./helpers";

let s: Seed;
beforeEach(async () => {
  s = await seed();
});

async function rpc<T>(path: string, userId: string, method: string, params: Record<string, unknown> = {}) {
  // resources/read は Mcp-Name ヘッダーに URI が要る（2026-07-28）
  const res = await mcpModern(path, userId, method, params, typeof params.uri === "string" ? params.uri : undefined);
  expect(res.status).toBe(200);
  return (await res.json()) as { result?: T; error?: { code: number; message: string } };
}

describe("伝言の表示画面（MCP Apps、docs/detailed-design.md 12章）", () => {
  it("get_daily_briefing に画面が結び付いている", async () => {
    const { result } = await rpc<{ tools: { name: string; _meta?: { ui?: { resourceUri?: string; visibility?: string[] } } }[] }>(
      "/mcp/client",
      s.clientId,
      "tools/list",
    );
    const briefing = result!.tools.find((t) => t.name === "get_daily_briefing")!;
    expect(briefing._meta?.ui?.resourceUri).toBe(DIRECT_NOTES_UI_URI);
    // ほかのツールには画面を付けない
    expect(result!.tools.filter((t) => t._meta?.ui?.resourceUri).map((t) => t.name)).toEqual(["get_daily_briefing"]);
    // 「確認しました」ボタンは、画面からこのツールを呼ぶ
    expect(result!.tools.find((t) => t.name === "confirm_direct_notes")!._meta?.ui?.visibility).toEqual(["model", "app"]);
    expect(html).toContain('name: "confirm_direct_notes"');
  });

  it("画面を読み出せ、外部への通信は許さず、読み込めるのは自分のサーバーの画像だけ", async () => {
    const { result } = await rpc<{ contents: { uri: string; mimeType: string; text: string; _meta: unknown }[] }>(
      "/mcp/client",
      s.clientId,
      "resources/read",
      { uri: DIRECT_NOTES_UI_URI },
    );
    const [content] = result!.contents;
    expect(content).toMatchObject({ uri: DIRECT_NOTES_UI_URI, mimeType: MCP_APP_MIME_TYPE, text: html });
    expect(content!._meta).toEqual({ ui: { csp: { connectDomains: [], resourceDomains: ["http://localhost"], frameDomains: [] }, prefersBorder: false } });
  });

  it("画面は本文を HTML として解釈せず、外部を参照しない", () => {
    expect(html).toContain("textContent");
    expect(html).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/);
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).not.toMatch(/fetch\(|XMLHttpRequest|WebSocket|<link|<img|src=/);
  });

  it("事業者用の接続には画面がない", async () => {
    const res = await mcpModern("/mcp/provider", s.ownerId, "resources/read", { uri: DIRECT_NOTES_UI_URI }, DIRECT_NOTES_UI_URI);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain("<!doctype html>");
  });

  describe("伝言が二重に出ないよう、画面を表示できるAIアプリには本文を繰り返させない", () => {
    const UI_CAPS = { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [MCP_APP_MIME_TYPE] } } };
    async function briefingText(caps: Record<string, unknown>) {
      await env.DB.prepare(
        "INSERT INTO timed_messages (id, workspace_id, client_id, kind, body, valid_from, valid_until, created_by, created_at) VALUES (?, ?, ?, 'direct_note', ?, ?, ?, ?, ?)",
      )
        .bind(crypto.randomUUID(), s.workspaceId, s.clientId, "水曜は休みです", "2026-01-01T00:00:00Z", "2099-01-01T00:00:00Z", s.ownerId, "2026-01-01T00:00:00Z")
        .run();
      const res = await mcpModern("/mcp/client", s.clientId, "tools/call", { name: "get_daily_briefing", arguments: {} }, "get_daily_briefing", caps);
      const body = (await res.json()) as { result: { content: { text: string }[]; structuredContent: DailyBriefing } };
      expect(body.result.structuredContent.direct_notes.map((n) => n.text)).toEqual(["水曜は休みです"]);
      return { text: body.result.content[0]!.text.split("\n\n{")[0]!, display: body.result.structuredContent.direct_notes_display };
    }

    it("画面を表示できるなら、中身は参考情報として渡し、本文を書き出さないよう指示する", async () => {
      const { text, display } = await briefingText(UI_CAPS);
      expect(display).toBe("shown_in_card");
      expect(text).toContain("画面のカードに原文のまま表示済み");
      expect(text).toContain("本文やスタンプを書き出したり");
      expect(text).not.toContain("水曜は休みです");
    });

    it("表示できない（または分からない）なら、引用で原文を渡す", async () => {
      for (const [i, caps] of [{}, { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html"] } } }].entries()) {
        if (i > 0) await env.DB.prepare("DELETE FROM timed_messages WHERE client_id = ?").bind(s.clientId).run();
        const { text, display } = await briefingText(caps);
        expect(display).toBe("quote_in_reply");
        expect(text).toContain("> 水曜は休みです");
        expect(text).not.toContain("カードに原文のまま");
      }
    });
  });
});

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { uuidv7 } from "../src/lib/ids";
import { msToIso } from "../src/lib/time";
import { MCP_APP_MIME_TYPE } from "../src/ui/direct-notes";
import { addClient, callTool, mcpModern, type Seed, seed } from "./helpers";

/** docs/detailed-design.md 4.19・16章 */

type Any = any;
const DAY = 24 * 60 * 60 * 1000;

let s: Seed;
beforeEach(async () => {
  s = await seed();
});

async function insert(body: string, over: { clientId?: string; kind?: string; from?: number; until?: number; revoked?: boolean } = {}) {
  const id = uuidv7();
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO timed_messages (id, workspace_id, client_id, kind, body, valid_from, valid_until, created_by, revoked_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      s.workspaceId,
      over.clientId ?? s.clientId,
      over.kind ?? "direct_note",
      body,
      msToIso(now + (over.from ?? -DAY)),
      msToIso(now + (over.until ?? DAY)),
      s.ownerId,
      over.revoked ? msToIso(now) : null,
      msToIso(now - DAY),
    )
    .run();
  return id;
}

const confirm = (ids: string[], userId = s.clientId) => callTool<Any>("/mcp/client", userId, "confirm_direct_notes", { note_ids: ids });
const briefing = () => callTool<Any>("/mcp/client", s.clientId, "get_daily_briefing");
const confirmedAt = async (id: string) =>
  (await env.DB.prepare("SELECT confirmed_at FROM timed_messages WHERE id = ?").bind(id).first<{ confirmed_at: string | null }>())!.confirmed_at;

describe("伝言の確認とアーカイブ", () => {
  it("表示しただけでは確認済みにならず、確認した伝言だけが次から表示されない", async () => {
    const first = await insert("膝に注意");
    const second = await insert("水曜は休みです");
    await briefing();
    expect((await briefing()).structuredContent.direct_notes).toHaveLength(2);

    const r = await confirm([first]);
    expect(r.structuredContent.confirmed).toEqual([{ id: first, confirmed_at: expect.any(String) }]);

    const after = await briefing();
    expect(after.structuredContent.direct_notes.map((n: Any) => n.id)).toEqual([second]);
    // 期間中は、AIが反する助言をしないよう、表示しない情報として渡す
    expect(after.structuredContent.confirmed_notes).toMatchObject([{ id: first, text: "膝に注意" }]);
    const text = after.content[0]!.text.split("\n\n{")[0]!;
    expect(text).toContain("> 水曜は休みです");
    expect(text).not.toContain("> 膝に注意");
    expect(text).toContain("反する助言はしないでください");
  });

  it("全部確認すると、カードを出せるAIアプリにも出せないAIアプリにも表示する伝言がない", async () => {
    await confirm([await insert("膝に注意")]);
    const caps = { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [MCP_APP_MIME_TYPE] } } };
    for (const c of [{}, caps]) {
      const res = await mcpModern("/mcp/client", s.clientId, "tools/call", { name: "get_daily_briefing", arguments: {} }, "get_daily_briefing", c);
      const { result } = (await res.json()) as Any;
      expect(result.structuredContent.direct_notes).toEqual([]);
      expect(result.content[0].text).toContain("担当からの新しい伝言はありません。");
      expect(result.content[0].text).not.toContain("📩");
    }
  });

  it("事業者は確認日時と未確認の件数を見られ、顧客は自分の記録で見返せる", async () => {
    const id = await insert("膝に注意");
    await insert("水曜は休みです");
    // 数えないもの
    await insert("期限切れ", { until: -1000 });
    await insert("開始前", { from: DAY / 2 });
    await insert("取り消し", { revoked: true });
    await insert("方針", { kind: "ai_guidance" });
    const count = async () => (await callTool<Any>("/mcp/provider", s.ownerId, "list_clients_status")).structuredContent.clients[0].unconfirmed_notes;
    expect(await count()).toBe(2);
    await confirm([id]);
    expect(await count()).toBe(1);

    const at = await confirmedAt(id);
    const detail = await callTool<Any>("/mcp/provider", s.ownerId, "get_client_detail", { client_id: s.clientId });
    const mine = await callTool<Any>("/mcp/client", s.clientId, "get_my_records");
    for (const r of [detail, mine]) {
      const byBody = Object.fromEntries(r.structuredContent.active_messages.map((m: Any) => [m.body, m.confirmed_at]));
      expect(byBody).toEqual({ 膝に注意: at, 水曜は休みです: null, 方針: null });
    }
  });

  it("何度確認しても、最初に確認した日時が残る", async () => {
    const id = await insert("膝に注意");
    await env.DB.prepare("UPDATE timed_messages SET confirmed_at = '2026-01-01T00:00:00Z' WHERE id = ?").bind(id).run();
    expect((await confirm([id, id])).structuredContent.confirmed).toEqual([{ id, confirmed_at: "2026-01-01T00:00:00Z" }]);
  });

  it("前に表示されたカードから、期限切れ・取り消し済みの伝言も確認できる", async () => {
    const ids = [await insert("期限切れ", { until: -1000 }), await insert("取り消し", { revoked: true })];
    expect((await confirm(ids)).structuredContent.confirmed).toHaveLength(2);
  });

  it("他人あて・指導方針・開始前・存在しない ID が混ざれば NOT_FOUND で、1件も確認済みにしない", async () => {
    const mine = await insert("膝に注意");
    const other = await addClient(s.workspaceId, s.ownerId);
    const bad = [
      await insert("鈴木さんへ", { clientId: other }),
      await insert("方針", { kind: "ai_guidance" }),
      await insert("開始前", { from: DAY / 2 }),
    ];
    for (const id of [...bad, uuidv7()]) {
      const r = await confirm([mine, id]);
      expect(r.isError).toBe(true);
      expect(r.structuredContent).toMatchObject({ error_code: "NOT_FOUND", fields: ["note_ids"] });
    }
    for (const id of [mine, ...bad]) expect(await confirmedAt(id)).toBeNull();
  });

  it("空の配列や UUID でない ID は VALIDATION_FAILED", async () => {
    for (const ids of [[], ["x"]]) expect((await confirm(ids)).structuredContent.error_code).toBe("VALIDATION_FAILED");
  });
});

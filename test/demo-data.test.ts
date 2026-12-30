import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { validateAttributes, validateEntryMetrics } from "../src/domains";
import { prepareCommand } from "../src/ops/commands";
import { buildDemoRows, demoScenario } from "../src/ops/demo-data";
import type { DomainType } from "../src/skills";
import { isCommonStamp } from "../src/stamps";
import { callTool, type Seed, seed } from "./helpers";

async function run(name: string, target: string, options: Record<string, string> = {}, nowMs = Date.now()) {
  const prepared = await prepareCommand({ env, readFile: async () => "", nowMs }, name, target, options);
  return "output" in prepared ? prepared.output : prepared.execute();
}

const count = async (table: string, workspaceId: string) =>
  (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE workspace_id = ?`).bind(workspaceId).first<{ n: number }>())!.n;

interface Listed {
  clients: { client_id: string; display_name: string; alert: string | null; last_recorded_at: string | null }[];
  next_cursor: string | null;
}

let s: Seed;
beforeEach(async () => {
  s = await seed();
});

describe("ダミー顧客の内容", () => {
  // 深夜・朝・夜のどの時刻に登録しても成り立つ
  const times = ["2026-12-28T15:05:00Z", "2026-12-28T22:00:00Z", "2026-12-29T13:00:00Z"].map((t) => Date.parse(t));
  const cases = (["fitness", "english", "beauty_esthetic"] as DomainType[]).flatMap((d) => times.map((t) => [d, t] as const));

  it.each(cases)("%s: 業種のスキーマに合い、未来の記録がない（%i）", (domainType, nowMs) => {
    const rows = buildDemoRows({
      workspaceId: "w",
      domainType,
      timezone: "Asia/Tokyo",
      inactivityAlertDays: 3,
      providerIds: ["p1", "p2"],
      count: 100,
      nowMs,
    });
    // 既定の30人は同姓同名にしない
    expect(new Set(rows.users.slice(0, 30).map((u) => u.display_name)).size).toBe(30);
    for (const log of rows.daily_logs) {
      expect(validateEntryMetrics(domainType, log.category as string, JSON.parse(log.metrics_json as string), "log")).toEqual([]);
      expect(Date.parse(log.recorded_at as string)).toBeLessThanOrEqual(nowMs);
    }
    // 体調を記録しない業種には、不調の記録を作らない
    if (domainType === "english") expect(new Set(rows.daily_logs.map((l) => l.condition_level))).toEqual(new Set(["normal"]));
    for (const p of rows.programs) expect(validateAttributes(domainType, JSON.parse(p.attributes_json as string))).toEqual([]);
    for (const m of rows.timed_messages) if (m.stamp !== null) expect(isCommonStamp(m.stamp as string)).toBe(true);
    const created = new Map(rows.users.map((u) => [u.id, u.created_at as string]));
    for (const log of rows.daily_logs) expect(created.get(log.client_id!)! < (log.recorded_at as string)).toBe(true);
  });
});

describe("demo:seed / demo:clear", () => {
  it("30人が、想定した注意の区分で事業者の一覧に並ぶ", async () => {
    await run("demo:seed", s.workspaceId);
    const all: Listed["clients"] = [];
    let cursor: string | null = null;
    do {
      const page: Listed = (
        await callTool<Listed & Record<string, unknown>>("/mcp/provider", s.ownerId, "list_clients_status", cursor ? { cursor } : {})
      ).structuredContent;
      all.push(...page.clients);
      cursor = page.next_cursor;
    } while (cursor);
    const demo = all.filter((c) => c.client_id !== s.clientId);
    expect(demo).toHaveLength(30);
    const tally = (values: (string | null)[]) => Object.fromEntries([...new Set(values)].sort().map((v) => [v, values.filter((x) => x === v).length]));
    expect(tally(demo.map((c) => c.alert))).toEqual({ urgent: 2, caution: 4, inactive: 4, null: 20 });
    expect(demo.filter((c) => c.last_recorded_at === null)).toHaveLength(2);

    const detail = await callTool("/mcp/provider", s.ownerId, "get_client_detail", { client_id: demo[0]!.client_id });
    expect(detail.isError).toBeFalsy();
    expect(detail.structuredContent).toMatchObject({ program: { current: { version: expect.any(Number) } } });
    expect((detail.structuredContent.trends as unknown[]).length).toBeGreaterThan(5);
  });

  it("消すとダミー顧客だけがいなくなり、作り直せる", async () => {
    const other = await seed();
    await run("demo:seed", s.workspaceId, { count: "15" });
    await run("demo:seed", other.workspaceId, { count: "2" });
    await expect(run("demo:seed", s.workspaceId)).rejects.toThrow("demo:clear");
    expect(await run("demo:clear", s.workspaceId)).toContain("15人");
    expect(await count("users", s.workspaceId)).toBe(2);
    expect(await count("client_profiles", s.workspaceId)).toBe(1);
    for (const table of ["programs", "daily_logs", "timed_messages"]) expect(await count(table, s.workspaceId)).toBe(0);
    expect(await count("users", other.workspaceId)).toBe(4);
    expect(await run("demo:clear", s.workspaceId)).toBe("ダミー顧客はいません。");
    await run("demo:seed", s.workspaceId, { count: "1" });
    expect(demoScenario(0)).toBe("steady");
  });

  it("有効な事業者で分担し、いなければ拒否する", async () => {
    await env.DB.prepare("UPDATE users SET status = 'deactivated' WHERE id = ?").bind(s.ownerId).run();
    await expect(run("demo:seed", s.workspaceId)).rejects.toThrow("事業者がいません");
  });

  it.each(["0", "101", "abc"])("人数 %s は拒否する", async (n) => {
    await expect(run("demo:seed", s.workspaceId, { count: n })).rejects.toThrow("引数");
  });
});

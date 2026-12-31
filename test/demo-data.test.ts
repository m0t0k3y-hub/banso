import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { validateAttributes, validateEntryMetrics } from "../src/domains";
import { prepareCommand } from "../src/ops/commands";
import { buildDemoRows, demoPlanScenario, demoScenario } from "../src/ops/demo-data";
import { type PlanBody, type PlanWeekBody, supportsPlans, validatePlanBody, validatePlanRefs, validatePlanWeek } from "../src/plans";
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
  clients: { client_id: string; display_name: string; alert: string | null; last_recorded_at: string | null; plan_status: string | null }[];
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
    // 記録は数千件あるので、1件ずつ expect せず、合わないものを集めて調べる（時間切れを防ぐ）
    expect(rows.daily_logs.flatMap((log) => validateEntryMetrics(domainType, log.category as string, JSON.parse(log.metrics_json as string), "log"))).toEqual([]);
    expect(rows.daily_logs.filter((log) => !(Date.parse(log.recorded_at as string) <= nowMs))).toEqual([]);
    // 体調を記録しない業種には、不調の記録を作らない
    if (domainType === "english") expect(new Set(rows.daily_logs.map((l) => l.condition_level))).toEqual(new Set(["normal"]));
    // 計画も、ツールで登録するときと同じ検証に通る
    expect(rows.plans.length > 0).toBe(supportsPlans(domainType));
    const starts = new Map(rows.plans.map((p) => [p.id, p.start_date as string]));
    for (const v of rows.plan_versions) expect(validatePlanBody(JSON.parse(v.body_json as string) as PlanBody, starts.get(v.plan_id!)!)).toEqual([]);
    const weeks = new Map(rows.plan_weeks.map((w) => [w.id, w]));
    for (const w of rows.plan_weeks) {
      expect(validatePlanWeek(domainType, JSON.parse(w.body_json as string), "week")).toEqual([]);
      expect(Date.parse(w.created_at as string)).toBeLessThanOrEqual(nowMs);
    }
    for (const p of rows.plan_pauses) expect(Date.parse(p.paused_at as string)).toBeLessThanOrEqual(nowMs);
    const refIssues = rows.daily_logs.flatMap((log) => {
      const week = log.plan_week_id === null ? null : weeks.get(log.plan_week_id!)!;
      return validatePlanRefs(domainType, JSON.parse(log.metrics_json as string), week && (JSON.parse(week.body_json as string) as PlanWeekBody), "log", false);
    });
    expect(refIssues).toEqual([]);
    for (const p of rows.programs) expect(validateAttributes(domainType, JSON.parse(p.attributes_json as string))).toEqual([]);
    for (const m of rows.timed_messages) if (m.stamp !== null) expect(isCommonStamp(m.stamp as string)).toBe(true);
    const created = new Map(rows.users.map((u) => [u.id, u.created_at as string]));
    expect(rows.daily_logs.filter((log) => !(created.get(log.client_id!)! < (log.recorded_at as string)))).toEqual([]);
  });
});

describe("demo:seed / demo:clear", () => {
  /** 事業者の一覧を最後のページまで読み、ダミー顧客だけを並び順のまま返す */
  async function listDemo(limit?: number): Promise<Listed["clients"]> {
    const all: Listed["clients"] = [];
    let cursor: string | null = null;
    do {
      const page: Listed = (
        await callTool<Listed & Record<string, unknown>>("/mcp/provider", s.ownerId, "list_clients_status", { ...(limit ? { limit } : {}), ...(cursor ? { cursor } : {}) })
      ).structuredContent;
      all.push(...page.clients);
      cursor = page.next_cursor;
    } while (cursor);
    return all.filter((c) => c.client_id !== s.clientId);
  }

  it("30人が、想定した注意の区分で事業者の一覧に並ぶ", async () => {
    await run("demo:seed", s.workspaceId);
    const demo = await listDemo();
    expect(demo).toHaveLength(30);
    const tally = (values: (string | null)[]) => Object.fromEntries([...new Set(values)].sort().map((v) => [v, values.filter((x) => x === v).length]));
    expect(tally(demo.map((c) => c.alert))).toEqual({ urgent: 2, caution: 4, inactive: 4, null: 20 });
    expect(demo.filter((c) => c.last_recorded_at === null)).toHaveLength(2);

    expect(tally(demo.map((c) => c.plan_status))).toEqual({ active: 8, none: 14, not_started: 2, paused: 4, rebuild: 2 });
    // 停止中・組み直し待ちは、体調の区分のすぐ後に並ぶ
    expect(demo.slice(0, 10).map((c) => [c.alert, c.plan_status])).toEqual([
      ["urgent", "paused"], ["urgent", "paused"],
      ...demo.slice(2, 6).map((c) => ["caution", c.plan_status]),
      ...demo.slice(6, 10).map((c) => [c.alert, c.plan_status === "rebuild" ? "rebuild" : "paused"]),
    ]);
    expect(tally(demo.slice(6, 10).map((c) => c.plan_status))).toEqual({ paused: 2, rebuild: 2 });

    const detail = await callTool("/mcp/provider", s.ownerId, "get_client_detail", { client_id: demo[0]!.client_id });
    expect(detail.isError).toBeFalsy();
    expect(detail.structuredContent).toMatchObject({ program: { current: { version: expect.any(Number) } } });
    expect((detail.structuredContent.trends as unknown[]).length).toBeGreaterThan(5);
  });

  it.each(["fitness", "english"] as const)("%s: 100人いても、計画が想定した状態になる", async (domainType) => {
    await env.DB.prepare("UPDATE workspaces SET domain_type = ? WHERE id = ?").bind(domainType, s.workspaceId).run();
    await run("demo:seed", s.workspaceId, { count: "100" });
    const expected = Array.from({ length: 100 }, (_, i) => demoPlanScenario(i, domainType) ?? "none").map((x) => (x === "urgent" ? "paused" : x));
    expect((await listDemo(100)).map((c) => c.plan_status).sort()).toEqual(expected.sort());
  });

  it("消すとダミー顧客だけがいなくなり、作り直せる", async () => {
    const other = await seed();
    await run("demo:seed", s.workspaceId, { count: "15" });
    await run("demo:seed", other.workspaceId, { count: "2" });
    await expect(run("demo:seed", s.workspaceId)).rejects.toThrow("demo:clear");
    expect(await run("demo:clear", s.workspaceId)).toContain("15人");
    expect(await count("users", s.workspaceId)).toBe(2);
    expect(await count("client_profiles", s.workspaceId)).toBe(1);
    for (const table of ["programs", "plans", "daily_logs", "timed_messages"]) expect(await count(table, s.workspaceId)).toBe(0);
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

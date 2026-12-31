import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { ProviderProps } from "../src/auth/props";
import { uuidv7 } from "../src/lib/ids";
import { msToIso } from "../src/lib/time";
import { loadPlan, planState, planStatuses } from "../src/data/plans";
import { getClientDetail } from "../src/tools/get_client_detail";
import { listClientsStatus } from "../src/tools/list_clients_status";
import { addClient, callTool, mcpModern, type Seed, seed } from "./helpers";

/** 東京の 2026-12-20 12:00 */
const NOW = Date.parse("2026-12-20T03:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

type ClientRow = {
  client_id: string;
  display_name: string;
  assigned_provider: { id: string; name: string };
  last_recorded_at: string | null;
  days_since_last_record: number | null;
  alert: string | null;
  latest_alert_summary: string | null;
  plan_status: string | null;
  status: string;
  deletion_scheduled_at?: string;
  deactivation_reason?: string | null;
  deactivated_by_role?: string | null;
};
type ListResult = { clients: ClientRow[]; next_cursor: string | null; error_code?: string; fields?: string[] };
type Detail = {
  profile: Record<string, unknown>;
  provider_note: string | null;
  active_messages: { id: string; kind: string; body: string; created_by: string }[];
  program: {
    current: { version: number; attributes: Record<string, unknown> } | null;
    history: { version: number; changed_by: string; change_reason: string | null; changes: { field: string; old: unknown; new: unknown }[] }[];
  };
  logs: { summary: string }[];
  next_cursor: string | null;
  trends: { date: string; metrics: Record<string, number>; condition_level: string }[];
  error_code?: string;
  fields?: string[];
};

let s: Seed;
let staffId: string;
let staffClient: string;
let owner: ProviderProps;
let staff: ProviderProps;

beforeEach(async () => {
  s = await seed();
  staffId = uuidv7();
  const created = msToIso(NOW - 60 * DAY);
  await env.DB.prepare(
    "INSERT INTO users (id, workspace_id, role, provider_role, idp, idp_sub, display_name, created_at, updated_at) VALUES (?, ?, 'provider', 'staff', 'google', ?, '中村 翔', ?, ?)",
  )
    .bind(staffId, s.workspaceId, `google-${staffId}`, created, created)
    .run();
  staffClient = await addClient(s.workspaceId, staffId, "鈴木　一郎");
  await env.DB.prepare("UPDATE users SET created_at = ? WHERE workspace_id = ?").bind(created, s.workspaceId).run();
  owner = { user_id: s.ownerId, workspace_id: s.workspaceId, role: "provider", provider_role: "owner" };
  staff = { user_id: staffId, workspace_id: s.workspaceId, role: "provider", provider_role: "staff" };
});

async function log(clientId: string, at: string, o: { level?: string; summary?: string; category?: string; metrics?: unknown } = {}) {
  await env.DB.prepare(
    `INSERT INTO daily_logs (id, workspace_id, client_id, recorded_at, category, summary, metrics_json, condition_level, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      uuidv7(),
      s.workspaceId,
      clientId,
      msToIso(Date.parse(at)),
      o.category ?? "meal",
      o.summary ?? "記録",
      o.metrics ? JSON.stringify(o.metrics) : null,
      o.level ?? "normal",
      msToIso(NOW),
    )
    .run();
}

const deactivate = (id: string, daysAgo: number) =>
  env.DB.prepare("UPDATE users SET status = 'deactivated', deactivated_at = ?, deactivated_by = id, deactivation_reason = '引っ越し' WHERE id = ?")
    .bind(msToIso(NOW - daysAgo * DAY), id)
    .run();

async function list(args: Parameters<typeof listClientsStatus>[2] = {}, as = owner) {
  return (await listClientsStatus(env.DB, as, args, NOW)).structuredContent as ListResult;
}
async function detail(args: Parameters<typeof getClientDetail>[2], as = owner) {
  return (await getClientDetail(env.DB, as, args, NOW)).structuredContent as Detail;
}
const ids = (r: ListResult) => r.clients.map((c) => c.client_id);

describe("権限", () => {
  it("MCP 経由: オーナーは全員、スタッフは自分の担当だけ", async () => {
    const asOwner = await callTool<ListResult>("/mcp/provider", s.ownerId, "list_clients_status");
    expect(ids(asOwner.structuredContent).sort()).toEqual([s.clientId, staffClient].sort());
    const asStaff = await callTool<ListResult>("/mcp/provider", staffId, "list_clients_status");
    expect(ids(asStaff.structuredContent)).toEqual([staffClient]);
    // どの店につながっているかを確かめられる
    for (const r of [asOwner, asStaff]) expect(r.structuredContent).toMatchObject({ workspace_name: "テストジム" });

    const ok = await callTool<Detail>("/mcp/provider", staffId, "get_client_detail", { client_id: staffClient });
    expect(ok.structuredContent.profile.display_name).toBe("鈴木　一郎");
  });

  it("担当外・他店の顧客・事業者のID・存在しないIDは、同じ NOT_FOUND", async () => {
    const other = await seed();
    const missing = await getClientDetail(env.DB, staff, { client_id: uuidv7() }, NOW);
    expect(missing).toMatchObject({ isError: true, structuredContent: { error_code: "NOT_FOUND" } });
    for (const id of [s.clientId, other.clientId, s.ownerId]) {
      expect(await getClientDetail(env.DB, staff, { client_id: id }, NOW)).toEqual(missing);
    }
    expect(await getClientDetail(env.DB, owner, { client_id: other.clientId }, NOW)).toEqual(missing);
    expect(ids(await list())).not.toContain(other.clientId);
  });

  it("担当事業者での絞り込みはオーナーだけ。他店の事業者は NOT_FOUND", async () => {
    expect(ids(await list({ assigned_provider_id: staffId }))).toEqual([staffClient]);
    expect(await list({ assigned_provider_id: staffId }, staff)).toMatchObject({ error_code: "FORBIDDEN_ACTION" });
    const other = await seed();
    expect(await list({ assigned_provider_id: other.ownerId })).toMatchObject({ error_code: "NOT_FOUND" });
  });

  it("無効な事業者と、停止中の店の事業者は使えない", async () => {
    await env.DB.prepare("UPDATE users SET status = 'deactivated' WHERE id = ?").bind(staffId).run();
    expect(await list({}, staff)).toMatchObject({ error_code: "NOT_FOUND" });
    expect(await list()).toHaveProperty("clients");
    await env.DB.prepare("UPDATE workspaces SET status = 'suspended' WHERE id = ?").bind(s.workspaceId).run();
    expect(await list()).toMatchObject({ error_code: "NOT_FOUND" });
    expect(await detail({ client_id: s.clientId })).toMatchObject({ error_code: "NOT_FOUND" });
  });

  it("閲覧ツールだけが読み取り専用で、引数の誤りは VALIDATION_FAILED", async () => {
    const res = await mcpModern("/mcp/provider", s.ownerId, "tools/list");
    const { result } = (await res.json()) as {
      result: { tools: { name: string; annotations: { readOnlyHint: boolean }; inputSchema: { required?: string[] } }[] };
    };
    expect(result.tools.map((t) => [t.name, t.annotations.readOnlyHint])).toEqual([
      ["list_clients_status", true],
      ["get_client_detail", true],
      ["update_client_program", false],
      ["get_client_plan", true],
      ["save_client_plan", false],
      ["set_plan_week", false],
      ["change_plan_status", false],
      ["set_timed_message", false],
      ["list_stamps", true],
      ["list_guidance_policies", true],
      ["manage_guidance_policy", false],
      ["assign_guidance_policy", false],
      ["create_invite", false],
      ["end_client_contract", false],
      ["reassign_client", false],
    ]);
    expect(result.tools[1]!.inputSchema.required).toEqual(["client_id"]);
    const bad = await callTool<Detail>("/mcp/provider", s.ownerId, "get_client_detail", { trend_days: 91 });
    expect(bad.structuredContent).toMatchObject({ error_code: "VALIDATION_FAILED", fields: ["client_id", "trend_days"] });
  });
});

describe("list_clients_status（docs/detailed-design.md 4.7）", () => {
  /** 名前 → 顧客ID。並び順の確認用に、区分ごとの顧客を作る */
  async function scenario() {
    const c: Record<string, string> = {};
    for (const name of ["urgent古", "urgent新", "caution", "inactive短", "inactive長", "normal古", "normal新"]) {
      c[name] = await addClient(s.workspaceId, s.ownerId, name);
    }
    await env.DB.prepare("UPDATE users SET created_at = ? WHERE workspace_id = ?").bind(msToIso(NOW - 60 * DAY), s.workspaceId).run();
    await log(c["urgent古"]!, "2026-12-14T00:00:00+09:00", { level: "urgent", summary: "膝が痛い" });
    await log(c["urgent古"]!, "2026-12-15T09:00:00+09:00", { level: "caution", summary: "少しだるい" });
    await log(c["urgent新"]!, "2026-12-19T09:00:00+09:00", { level: "urgent", summary: "あ".repeat(150) });
    await log(c.caution!, "2026-12-18T09:00:00+09:00", { level: "caution", summary: "寝不足" });
    await log(c["inactive短"]!, "2026-12-17T23:59:59+09:00");
    await log(c["inactive長"]!, "2026-12-13T23:59:59+09:00", { level: "urgent", summary: "7日より前" });
    await log(c["normal古"]!, "2026-12-18T00:00:00+09:00");
    await log(c["normal新"]!, "2026-12-20T08:00:00+09:00");
    // 元からいる2人は記録なし
    await env.DB.prepare("UPDATE users SET created_at = ? WHERE id = ?").bind(msToIso(NOW - DAY), s.clientId).run();
    return c;
  }

  it("urgent → caution → inactive → その他の順に並べ、日数は店の日付で数える", async () => {
    await scenario();
    const r = await list();
    expect(r.clients.map((c) => [c.display_name, c.alert, c.days_since_last_record])).toEqual([
      ["urgent新", "urgent", 1],
      ["urgent古", "urgent", 5],
      ["caution", "caution", 2],
      ["鈴木　一郎", "inactive", null],
      ["inactive長", "inactive", 7],
      ["inactive短", "inactive", 3],
      ["normal新", null, 0],
      ["佐藤 花子", null, null],
      ["normal古", null, 2],
    ]);
    expect(r.clients[0]!.latest_alert_summary).toBe("あ".repeat(100));
    expect(r.clients[1]!.latest_alert_summary).toBe("膝が痛い");
    expect(r.clients[4]!.latest_alert_summary).toBeNull();
  });

  it("どの件数で区切っても、つなげると一度に読んだ結果と同じ", async () => {
    await scenario();
    const all = ids(await list());
    for (const limit of [1, 2, 4]) {
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const r = await list({ limit, cursor });
        seen.push(...ids(r));
        cursor = r.next_cursor ?? undefined;
      } while (cursor);
      expect(seen).toEqual(all);
    }
    expect(await list({ cursor: "壊れた" })).toMatchObject({ error_code: "VALIDATION_FAILED", fields: ["cursor"] });
  });

  it("注意が必要な人だけ、名前の一部（空白の違いと記号は問わない）で絞る", async () => {
    await scenario();
    expect((await list({ alert_only: true })).clients).toHaveLength(6);
    expect(ids(await list({ name_query: "鈴木 一郎" }))).toEqual([staffClient]);
    expect(ids(await list({ name_query: "木一" }))).toEqual([staffClient]);
    expect(ids(await list({ name_query: "%" }))).toEqual([]);
    expect(ids(await list({ name_query: "花子" }, staff))).toEqual([]);
  });

  it("未記録の日数は店の設定に従う", async () => {
    await log(staffClient, "2026-12-15T09:00:00+09:00");
    await env.DB.prepare("UPDATE workspaces SET inactivity_alert_days = 6 WHERE id = ?").bind(s.workspaceId).run();
    expect((await list({ name_query: "鈴木" })).clients[0]!.alert).toBeNull();
    await env.DB.prepare("UPDATE workspaces SET inactivity_alert_days = 5 WHERE id = ?").bind(s.workspaceId).run();
    expect((await list({ name_query: "鈴木" })).clients[0]!.alert).toBe("inactive");
  });

  it("退会した顧客は指定したときだけ、削除予定日までを返す", async () => {
    await log(staffClient, "2026-12-19T09:00:00+09:00", { level: "urgent" });
    await deactivate(staffClient, 1);
    expect(ids(await list())).toEqual([s.clientId]);
    expect((await list({ status: "deactivated" })).clients).toMatchObject([
      {
        client_id: staffClient,
        status: "deactivated",
        alert: null,
        deletion_scheduled_at: "2027-01-18T03:00:00Z",
        deactivation_reason: "引っ越し",
        deactivated_by_role: "client",
      },
    ]);
    expect(ids(await list({ status: "all" }))).toEqual([s.clientId, staffClient]);
    await deactivate(staffClient, 31);
    expect(ids(await list({ status: "all" }))).toEqual([s.clientId]);
    expect(await detail({ client_id: staffClient })).toMatchObject({ error_code: "NOT_FOUND" });
  });
});

describe("list_clients_status の計画の状態（docs/detailed-design.md 4.7・18.3、決定42）", () => {
  /** 計画を直接入れる。日付は店の日付 */
  async function addPlan(clientId: string, start: string, o: { paused?: string; resumed?: string; weekCreated?: string; ended?: boolean } = {}) {
    const planId = uuidv7();
    const created = `${start}T00:00:00Z`;
    const week = env.DB.prepare(
      "INSERT INTO plan_weeks (id, plan_id, version, effective_from, phase_no, body_json, changed_by, created_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)",
    );
    const body = JSON.stringify({ sessions_per_week: 2, items: [{ no: 1, name: "スクワット" }] });
    await env.DB.batch([
      env.DB.prepare("INSERT INTO plans (id, workspace_id, client_id, start_date, created_by, created_at, ended_at, ended_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(planId, s.workspaceId, clientId, start, s.ownerId, created, o.ended ? msToIso(NOW - DAY) : null, o.ended ? s.ownerId : null),
      env.DB.prepare("INSERT INTO plan_versions (plan_id, version, body_json, changed_by, created_at) VALUES (?, 1, '{}', ?, ?)").bind(planId, s.ownerId, created),
      week.bind(uuidv7(), planId, 1, start, body, s.ownerId, created),
      ...(o.weekCreated ? [week.bind(uuidv7(), planId, 2, o.weekCreated, body, s.ownerId, `${o.weekCreated}T00:00:00Z`)] : []),
      ...(o.paused
        ? [
            env.DB.prepare("INSERT INTO plan_pauses (id, plan_id, reason, paused_at, paused_by, resumed_at, resumed_by) VALUES (?, ?, 'provider', ?, ?, ?, ?)")
              .bind(uuidv7(), planId, `${o.paused}T00:00:00Z`, s.ownerId, o.resumed ? `${o.resumed}T00:00:00Z` : null, o.resumed ? s.ownerId : null),
          ]
        : []),
    ]);
  }
  const exercise = (id: string, date: string) => log(id, `${date}T12:00:00+09:00`, { category: "exercise" });
  const meal = (id: string) => log(id, "2026-12-20T08:00:00+09:00");

  it("体調の区分のすぐ後に停止中・組み直し待ちを並べ、alert_only にも含める。区切っても同じ順になる", async () => {
    const c: Record<string, string> = {};
    for (const name of ["urgent停止", "停止", "停止未記録", "組み直し", "開始前", "進行中", "終了", "未記録"]) c[name] = await addClient(s.workspaceId, s.ownerId, name);
    await env.DB.prepare("UPDATE users SET created_at = ? WHERE workspace_id = ?").bind(msToIso(NOW - 60 * DAY), s.workspaceId).run();
    await env.DB.prepare("UPDATE users SET created_at = ? WHERE id IN (?, ?)").bind(msToIso(NOW - DAY), s.clientId, staffClient).run();
    await log(c["urgent停止"]!, "2026-12-19T09:00:00+09:00", { level: "urgent" });
    for (const name of ["停止", "組み直し", "開始前", "進行中", "終了"]) await meal(c[name]!);
    await exercise(c["進行中"]!, "2026-12-10");
    await addPlan(c["urgent停止"]!, "2026-12-14", { paused: "2026-12-19" });
    await addPlan(c["停止"]!, "2026-12-14", { paused: "2026-12-18" });
    await addPlan(c["停止未記録"]!, "2026-12-01", { paused: "2026-12-02" });
    await addPlan(c["組み直し"]!, "2026-12-06");
    await addPlan(c["開始前"]!, "2026-12-21");
    await addPlan(c["進行中"]!, "2026-12-01");
    await addPlan(c["終了"]!, "2026-12-01", { ended: true });

    const all = await list();
    expect(all.clients.slice(0, 5).map((x) => [x.display_name, x.alert, x.plan_status])).toEqual([
      ["urgent停止", "urgent", "paused"],
      ...all.clients.slice(1, 3).map((x) => [x.display_name, null, x.plan_status]),
      ["停止未記録", "inactive", "paused"],
      ["未記録", "inactive", "none"],
    ]);
    const status = Object.fromEntries(all.clients.map((x) => [x.display_name, x.plan_status]));
    expect(status).toMatchObject({ 停止: "paused", 組み直し: "rebuild", 開始前: "not_started", 進行中: "active", 終了: "none" });
    expect(ids(await list({ alert_only: true }))).toEqual(ids(all).slice(0, 5));
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const r = await list({ limit: 1, cursor });
      seen.push(...ids(r));
      cursor = r.next_cursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual(ids(all));

    // スタッフには担当外の計画を数えず、退会した人は状態を示さない
    const shop = { domainType: "fitness" as const, timezone: "Asia/Tokyo" };
    expect((await planStatuses(env.DB, staff, shop, NOW)).size).toBe(0);
    await deactivate(c["停止"]!, 1);
    expect((await list({ status: "deactivated" })).clients).toMatchObject([{ client_id: c["停止"], plan_status: null, alert: null }]);
  });

  it("状態は、カルテの計画（planState）と必ず一致する", async () => {
    const cases: [string, string[], Parameters<typeof addPlan>[2]?][] = [
      ["2026-12-06", []], // 14日目
      ["2026-12-07", []],
      ["2026-11-30", ["2026-12-06"]],
      ["2026-11-30", ["2026-12-07"]],
      ["2026-11-01", ["2026-11-10", "2026-12-19"]], // 1回行っただけでは戻らない
      ["2026-11-01", ["2026-11-10", "2026-12-19"], { weekCreated: "2026-12-18" }],
      ["2026-11-01", ["2026-11-20"], { weekCreated: "2026-12-04" }], // 組み直したまま16日
      ["2026-11-01", ["2026-11-20"], { weekCreated: "2026-12-07" }], // 組み直して13日
      ["2026-11-01", ["2026-11-21"], { weekCreated: "2026-12-04" }],
      ["2026-11-01", ["2026-11-10"], { paused: "2026-11-15", resumed: "2026-12-10" }],
      ["2026-11-01", ["2026-11-25"], { paused: "2026-11-26", resumed: "2026-12-05" }],
    ];
    const shop = { domainType: "fitness" as const, timezone: "Asia/Tokyo" };
    const clients: string[] = [];
    for (const [start, dates, options] of cases) {
      const id = await addClient(s.workspaceId, s.ownerId);
      clients.push(id);
      await addPlan(id, start, options);
      for (const date of dates) await exercise(id, date);
    }
    const statuses = await planStatuses(env.DB, owner, shop, NOW);
    const seen: string[] = [];
    for (const id of clients) {
      const ref = { workspace_id: s.workspaceId, user_id: id };
      const { status } = await planState(env.DB, ref, (await loadPlan(env.DB, ref))!, shop, NOW);
      expect(statuses.get(id)).toBe(status);
      seen.push(status);
    }
    expect(seen).toEqual(["rebuild", "active", "rebuild", "active", "rebuild", "active", "rebuild", "active", "rebuild", "active", "rebuild"]);
  });
});

describe("get_client_detail（docs/detailed-design.md 4.8）", () => {
  it("プロフィール・事業者メモ・有効な伝言（登録者つき）を返す", async () => {
    await env.DB.prepare("UPDATE client_profiles SET provider_note = '内部メモ' WHERE client_id = ?").bind(s.clientId).run();
    const insert = (kind: string, body: string, untilMs: number, revokedAt: string | null = null) =>
      env.DB.prepare(
        `INSERT INTO timed_messages (id, workspace_id, client_id, kind, body, valid_from, valid_until, created_by, revoked_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(uuidv7(), s.workspaceId, s.clientId, kind, body, msToIso(NOW - 2 * DAY), msToIso(untilMs), staffId, revokedAt, msToIso(NOW - DAY))
        .run();
    await insert("ai_guidance", "自重のみ", NOW + DAY);
    await insert("direct_note", "期限切れ", NOW - DAY);
    await insert("direct_note", "取り消し", NOW + DAY, msToIso(NOW - 1000));

    const d = await detail({ client_id: s.clientId });
    expect(d.profile).toEqual({
      client_id: s.clientId,
      display_name: "佐藤 花子",
      assigned_provider: { id: s.ownerId, name: "田中 健" },
      status: "active",
      registered_at: msToIso(NOW - 60 * DAY),
      consented_at: expect.any(String),
    });
    expect(d.provider_note).toBe("内部メモ");
    expect(d.active_messages.map((m) => [m.kind, m.body, m.created_by])).toEqual([["ai_guidance", "自重のみ", "中村 翔"]]);
    expect(d.program).toEqual({ current: null, history: [] });
  });

  it("目標の履歴は直近5版で、前の版との違いを出す", async () => {
    const attributes = [
      {},
      { target_kcal: 2000 },
      { target_kcal: 1800, injuries: ["膝"] },
      { injuries: ["膝"], target_kcal: 1800 },
      { target_kcal: 1800 },
      { target_kcal: 1800 },
      { target_kcal: 1700 },
    ];
    for (const [i, a] of attributes.entries()) {
      await env.DB.prepare(
        `INSERT INTO programs (id, workspace_id, client_id, version, attributes_json, plan_text, changed_by, change_reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(uuidv7(), s.workspaceId, s.clientId, i + 1, JSON.stringify(a), i >= 5 ? "週2回" : null, s.ownerId, i === 6 ? "停滞" : null, msToIso(NOW + i))
        .run();
    }
    const { program } = await detail({ client_id: s.clientId });
    expect(program.current).toMatchObject({ version: 7, attributes: { target_kcal: 1700 }, plan_text: "週2回" });
    expect(program.history.map((h) => [h.version, h.changes])).toEqual([
      [7, [{ field: "attributes.target_kcal", old: 1800, new: 1700 }]],
      [6, [{ field: "plan_text", old: null, new: "週2回" }]],
      [5, [{ field: "attributes.injuries", old: ["膝"], new: null }]],
      [4, []],
      [3, [
        { field: "attributes.target_kcal", old: 2000, new: 1800 },
        { field: "attributes.injuries", old: null, new: ["膝"] },
      ]],
    ]);
    expect(program.history[0]).toMatchObject({ changed_by: "田中 健", change_reason: "停滞" });
  });

  it("記録は既定で直近30日。期間・種類で絞り、続きを読める", async () => {
    await log(s.clientId, "2026-11-20T23:59:59+09:00", { summary: "31日前" });
    await log(s.clientId, "2026-11-21T00:00:00+09:00", { summary: "30日目" });
    await log(s.clientId, "2026-12-10T12:00:00+09:00", { summary: "体重", category: "body" });
    await log(s.clientId, "2026-12-20T08:00:00+09:00", { summary: "今日" });
    const summaries = async (args: object) => (await detail({ client_id: s.clientId, ...args })).logs.map((l) => l.summary);
    expect(await summaries({})).toEqual(["今日", "体重", "30日目"]);
    expect(await summaries({ from: "2026-11-01" })).toEqual(["今日", "体重", "30日目", "31日前"]);
    expect(await summaries({ to: "2026-12-10" })).toEqual(["体重", "30日目", "31日前"]);
    expect(await summaries({ category: "body" })).toEqual(["体重"]);

    const first = await detail({ client_id: s.clientId, limit: 2 });
    const rest = await detail({ client_id: s.clientId, limit: 2, cursor: first.next_cursor! });
    expect(rest.logs.map((l) => l.summary)).toEqual(["30日目"]);
    expect(rest.next_cursor).toBeNull();
    expect(await detail({ client_id: s.clientId, category: "study" })).toMatchObject({ error_code: "VALIDATION_FAILED", fields: ["category"] });
  });

  it("推移は店の日付ごとに、★は合計・体重は最新値・体調は最も重い値。記録のない項目は省く", async () => {
    await log(s.clientId, "2026-12-18T23:59:00+09:00", { metrics: { kcal: 500.1 } });
    await log(s.clientId, "2026-12-19T20:00:00+09:00", { category: "body", metrics: { weight_kg: 61.8 } });
    await log(s.clientId, "2026-12-19T00:00:00+09:00", { category: "body", metrics: { weight_kg: 62.5, body_fat_pct: 25 } });
    await log(s.clientId, "2026-12-19T08:00:00+09:00", { metrics: { kcal: 0.1, menu: ["パン"] }, level: "caution" });
    await log(s.clientId, "2026-12-19T12:00:00+09:00", { metrics: { kcal: 0.2 } });
    await log(staffClient, "2026-12-19T12:00:00+09:00", { metrics: { kcal: 9999 }, level: "urgent" });
    const { trends } = await detail({ client_id: s.clientId, category: "body" });
    expect(trends).toEqual([
      { date: "2026-12-18", metrics: { kcal: 500.1 }, condition_level: "normal" },
      { date: "2026-12-19", metrics: { kcal: 0.3, weight_kg: 61.8, body_fat_pct: 25 }, condition_level: "caution" },
    ]);
    expect((await detail({ client_id: s.clientId, trend_days: 2 })).trends.map((t) => t.date)).toEqual(["2026-12-19"]);
  });

  it("退会した顧客のカルテには退会の情報が付く", async () => {
    await deactivate(s.clientId, 2);
    expect((await detail({ client_id: s.clientId })).profile).toMatchObject({
      status: "deactivated",
      deletion_scheduled_at: "2027-01-17T03:00:00Z",
      deactivated_by_role: "client",
    });
  });
});

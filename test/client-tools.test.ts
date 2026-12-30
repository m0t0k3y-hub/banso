import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { uuidv7 } from "../src/lib/ids";
import { msToIso, nowIso } from "../src/lib/time";
import { commonSkills, domainSkills } from "../src/skills";
import type { DailyBriefing } from "../src/tools/get_daily_briefing";
import { DRAFT_ITEMS, MEDICAL_FIRST } from "../src/tools/get_contact_guide";
import { URGENT_FOLLOW_UP, URGENT_NOT_RECORDED } from "../src/tools/record_daily_activity";
import { addClient, callTool, mcpModern, type Seed, seed } from "./helpers";

let s: Seed;
beforeEach(async () => {
  s = await seed();
});

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

async function insertMessage(
  clientId: string,
  kind: "direct_note" | "ai_guidance",
  body: string,
  opts: { fromMs?: number; untilMs?: number; revoked?: boolean; createdMs?: number } = {},
): Promise<string> {
  const id = uuidv7();
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO timed_messages (id, workspace_id, client_id, kind, body, valid_from, valid_until, created_by, revoked_at, revoked_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      s.workspaceId,
      clientId,
      kind,
      body,
      msToIso(opts.fromMs ?? now - HOUR),
      msToIso(opts.untilMs ?? now + DAY),
      s.ownerId,
      opts.revoked ? nowIso() : null,
      opts.revoked ? s.ownerId : null,
      msToIso(opts.createdMs ?? now),
    )
    .run();
  return id;
}

async function briefing(userId = s.clientId) {
  const r = await callTool<DailyBriefing>("/mcp/client", userId, "get_daily_briefing");
  expect(r.isError).toBeFalsy();
  return r.structuredContent;
}

async function countLogs(clientId = s.clientId): Promise<number> {
  const row = await env.DB.prepare("SELECT count(*) AS n FROM daily_logs WHERE client_id = ?")
    .bind(clientId)
    .first<{ n: number }>();
  return row!.n;
}

describe("tools/list（顧客）", () => {
  it("ツールを outputSchema と注釈つきで決まった順に返す", async () => {
    const res = await mcpModern("/mcp/client", s.clientId, "tools/list");
    const body = (await res.json()) as {
      result: { tools: { name: string; outputSchema?: unknown; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } }[] };
    };
    const tools = body.result.tools;
    expect(tools.map((t) => t.name)).toEqual(["get_daily_briefing", "confirm_direct_notes", "record_daily_activity", "get_contact_guide", "get_my_records", "request_withdrawal"]);
    for (const t of tools) expect(t.outputSchema).toBeTruthy();
    expect(tools[0]!.annotations?.readOnlyHint).toBe(true);
    expect(tools[1]!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(tools[2]!.annotations?.readOnlyHint).toBe(false);
    expect(tools[3]!.annotations?.readOnlyHint).toBe(true);
    expect(tools[4]!.annotations?.readOnlyHint).toBe(true);
    expect(tools[5]!.annotations?.destructiveHint).toBe(true);
  });

  it("SDK には広いスキーマを渡しても、AI に見える引数の定義は厳密なまま", async () => {
    const res = await mcpModern("/mcp/client", s.clientId, "tools/list");
    const body = (await res.json()) as {
      result: { tools: { name: string; inputSchema: { required?: string[]; properties: Record<string, any> } }[] };
    };
    const schema = body.result.tools.find((t) => t.name === "record_daily_activity")!.inputSchema;
    expect(schema.required).toEqual(["entries"]);
    expect(schema.properties.entries).toMatchObject({ type: "array", minItems: 1, maxItems: 10 });
    expect(schema.properties.entries.items.required).toEqual(["category", "summary", "condition_level"]);
    expect(schema.properties.entries.items.properties.condition_level.enum).toEqual(["normal", "caution", "urgent"]);
    expect(schema.properties.idempotency_key).toMatchObject({ type: "string", format: "uuid" });
  });
});

describe("get_daily_briefing（docs/detailed-design.md 4.2）", () => {
  it("記録・伝言がない顧客の基本形", async () => {
    const b = await briefing();
    expect(b.client).toMatchObject({ display_name: "佐藤 花子", provider_name: "田中 健", timezone: "Asia/Tokyo" });
    expect(b.client.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // 店の追記がなければ優先度3は省く。優先度4は空でも返す。
    expect(b.instructions.map((i) => i.priority)).toEqual([1, 2, 4]);
    expect(b.instructions[0]).toMatchObject({ version: commonSkills.client.version, text: commonSkills.client.text });
    expect(b.instructions[1]).toMatchObject({
      source: "運営者・業種別（fitness）",
      version: domainSkills.fitness.version,
      text: domainSkills.fitness.text,
    });
    expect(b.instructions[2]!.items).toEqual([]);
    expect(b.program).toBeNull();
    expect(b.direct_notes).toEqual([]);
    expect(b.recent_logs).toEqual([]);
    expect(b.today_totals).toEqual({ kcal: 0, protein_g: 0, fat_g: 0, carb_g: 0, duration_min: 0 });
  });

  it("店の追記と最新版の目標を返す", async () => {
    const now = nowIso();
    await env.DB.batch([
      env.DB.prepare("UPDATE workspaces SET skill_addendum = ? WHERE id = ?").bind("明るい口調で話す", s.workspaceId),
      env.DB.prepare(
        "INSERT INTO programs (id, workspace_id, client_id, version, attributes_json, plan_text, changed_by, created_at) VALUES (?, ?, ?, 1, '{}', NULL, ?, ?)",
      ).bind(uuidv7(), s.workspaceId, s.clientId, s.ownerId, now),
      env.DB.prepare(
        "INSERT INTO programs (id, workspace_id, client_id, version, attributes_json, plan_text, changed_by, created_at) VALUES (?, ?, ?, 2, ?, '週3回の筋トレ', ?, ?)",
      ).bind(uuidv7(), s.workspaceId, s.clientId, JSON.stringify({ target_kcal: 2100 }), s.ownerId, now),
    ]);
    const b = await briefing();
    expect(b.instructions.map((i) => i.priority)).toEqual([1, 2, 3, 4]);
    expect(b.instructions[2]).toMatchObject({ source: "店の追記", text: "明るい口調で話す" });
    expect(b.program).toMatchObject({ version: 2, attributes: { target_kcal: 2100 }, plan_text: "週3回の筋トレ" });
  });

  it("有効な伝言・指導方針だけを新しい順に最大5件返す", async () => {
    const now = Date.now();
    for (let i = 0; i < 6; i++) {
      await insertMessage(s.clientId, "direct_note", `伝言${i}`, { createdMs: now - (6 - i) * 1000 });
    }
    await insertMessage(s.clientId, "direct_note", "取り消し済み", { revoked: true });
    await insertMessage(s.clientId, "direct_note", "期限切れ", { fromMs: now - 2 * DAY, untilMs: now - DAY });
    await insertMessage(s.clientId, "direct_note", "開始前", { fromMs: now + HOUR, untilMs: now + DAY });
    const guidanceId = await insertMessage(s.clientId, "ai_guidance", "膝に配慮し自重メニューのみ提案");

    const b = await briefing();
    expect(b.direct_notes.map((n) => n.text)).toEqual(["伝言5", "伝言4", "伝言3", "伝言2", "伝言1"]);
    expect(b.instructions.at(-1)!.items).toEqual([
      expect.objectContaining({ id: guidanceId, text: "膝に配慮し自重メニューのみ提案" }),
    ]);
  });

  it("AIが要約しないよう、伝言の本文は見出し付きの引用で文章にもそのまま入れる", async () => {
    // 期限は東京の 12/27 いっぱい（12/27 15:00Z）
    await insertMessage(s.clientId, "direct_note", "膝に負担をかけないように。\n\n水曜は休みです", { untilMs: Date.parse("2027-01-27T15:00:00Z") });
    const r = await callTool<DailyBriefing>("/mcp/client", s.clientId, "get_daily_briefing");
    const text = r.content.map((c) => c.text).join("\n");
    expect(text).toContain("一字も変えずに");
    expect(text).toContain("**📩 担当 田中 健さんからの伝言**\n\n> 膝に負担をかけないように。\n>\n> 水曜は休みです\n>\n> （1月27日まで）");
  });

  it("伝言がなければ、引用は入れない", async () => {
    const r = await callTool<DailyBriefing>("/mcp/client", s.clientId, "get_daily_briefing");
    const text = r.content.map((c) => c.text).join("\n");
    expect(text).toContain("担当からの伝言はありません。");
    expect(text).not.toContain("📩");
    expect(text).not.toMatch(/^>/m);
  });

  it("他の顧客の伝言・記録は含まない", async () => {
    const other = await addClient(s.workspaceId, s.ownerId);
    await insertMessage(other, "direct_note", "鈴木さんへの伝言");
    await callTool("/mcp/client", other, "record_daily_activity", {
      entries: [{ category: "meal", summary: "鈴木さんの昼食", condition_level: "normal", metrics: { kcal: 800 } }],
    });

    const b = await briefing();
    expect(b.direct_notes).toEqual([]);
    expect(b.recent_logs).toEqual([]);
    expect(b.today_totals.kcal).toBe(0);
  });
});

describe("record_daily_activity（docs/detailed-design.md 4.3）", () => {
  it("複数件を保存し、今日の合計を返す", async () => {
    const r = await callTool<{ saved: { id: string }[]; today_totals: Record<string, number>; follow_up?: string }>(
      "/mcp/client",
      s.clientId,
      "record_daily_activity",
      {
        entries: [
          { category: "meal", summary: "朝食", condition_level: "normal", metrics: { meal_type: "breakfast", kcal: 500, protein_g: 30 } },
          { category: "meal", summary: "昼食", condition_level: "normal", metrics: { kcal: 750, protein_g: 42 } },
          { category: "body", summary: "体重測定", condition_level: "normal", metrics: { weight_kg: 60.2 } },
        ],
      },
    );
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent.saved).toHaveLength(3);
    expect(r.structuredContent.today_totals).toMatchObject({ kcal: 1250, protein_g: 72 });
    expect(r.structuredContent.follow_up).toBeUndefined();
    expect(await countLogs()).toBe(3);

    const b = await briefing();
    expect(b.recent_logs).toHaveLength(3);
    expect(b.today_totals.kcal).toBe(1250);
  });

  it("urgent を含むと follow_up で get_contact_guide へ誘導する", async () => {
    const r = await callTool<{ follow_up?: string }>("/mcp/client", s.clientId, "record_daily_activity", {
      entries: [{ category: "condition", summary: "右膝に痛み", condition_level: "urgent", metrics: { body_parts: ["右膝"], pain_level: 7 } }],
    });
    expect(r.structuredContent.follow_up).toBe(URGENT_FOLLOW_UP);
  });

  it("1件でも不適合なら全件保存せず、VALIDATION_FAILED と項目名を返す", async () => {
    const r = await callTool<{ error_code: string; fields: string[] }>("/mcp/client", s.clientId, "record_daily_activity", {
      entries: [
        { category: "meal", summary: "朝食", condition_level: "normal", metrics: { kcal: 500 } },
        { category: "meal", summary: "昼食", condition_level: "normal", metrics: { kcal: 99999, sugar_g: 3 } },
        { category: "study", summary: "英語", condition_level: "normal" },
      ],
    });
    expect(r.isError).toBe(true);
    expect(r.structuredContent.error_code).toBe("VALIDATION_FAILED");
    expect(r.structuredContent.fields).toEqual(["entries[1].metrics.kcal", "entries[1].metrics.sugar_g", "entries[2].category"]);
    expect(await countLogs()).toBe(0);
  });

  it("引数の形の誤りも SDK ではなくツールが VALIDATION_FAILED で返す（docs/detailed-design.md 4.1）", async () => {
    const cases: [Record<string, unknown>, string[]][] = [
      [{ entries: [{ category: "meal", summary: "", condition_level: "bad" }] }, ["entries[0].summary", "entries[0].condition_level"]],
      [{ entries: Array.from({ length: 11 }, () => ({ category: "meal", summary: "a", condition_level: "normal" })) }, ["entries"]],
      [{ entries: [{ category: "meal", summary: "a", condition_level: "normal" }], idempotency_key: "abc" }, ["idempotency_key"]],
      [{ entries: "朝ごはん" }, ["entries"]],
      [{}, ["entries"]],
    ];
    for (const [args, fields] of cases) {
      const r = await callTool<{ error_code: string; fields: string[]; fix_hint: string }>(
        "/mcp/client",
        s.clientId,
        "record_daily_activity",
        args,
      );
      expect(r.isError, JSON.stringify(args)).toBe(true);
      expect(r.structuredContent.error_code).toBe("VALIDATION_FAILED");
      expect(r.structuredContent.fields).toEqual(fields);
      expect(r.structuredContent.fix_hint).toMatch(/直して/);
    }
    expect(await countLogs()).toBe(0);
  });

  it("タイムゾーンなしの recorded_at はワークスペースの時刻として保存する", async () => {
    const at = Date.now() - 2 * HOUR;
    const r = await callTool<{ saved: { recorded_at: string }[] }>("/mcp/client", s.clientId, "record_daily_activity", {
      entries: [{ category: "meal", summary: "夕食", condition_level: "normal", recorded_at: tokyoWallTime(at) }],
    });
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent.saved[0]!.recorded_at).toBe(msToIso(Math.floor(at / 60_000) * 60_000));
  });

  it("未来（+1時間超）と30日より前の日時は拒否する", async () => {
    const r = await callTool<{ fields: string[] }>("/mcp/client", s.clientId, "record_daily_activity", {
      entries: [
        { category: "meal", summary: "a", condition_level: "normal", recorded_at: msToIso(Date.now() + 2 * HOUR) },
        { category: "meal", summary: "b", condition_level: "normal", recorded_at: msToIso(Date.now() - 31 * DAY) },
        { category: "meal", summary: "c", condition_level: "normal", recorded_at: "2026-12-19" },
      ],
    });
    expect(r.isError).toBe(true);
    expect(r.structuredContent.fields).toEqual(["entries[0].recorded_at", "entries[1].recorded_at", "entries[2].recorded_at"]);
    expect(await countLogs()).toBe(0);
  });

  it("同じ idempotency_key の再送は保存済みの結果を返し、二重登録しない", async () => {
    const args = {
      entries: [{ category: "meal", summary: "昼食", condition_level: "normal", metrics: { kcal: 700 } }],
      idempotency_key: crypto.randomUUID(),
    };
    const first = await callTool<{ saved: { id: string }[] }>("/mcp/client", s.clientId, "record_daily_activity", args);
    const second = await callTool<{ saved: { id: string }[] }>("/mcp/client", s.clientId, "record_daily_activity", args);
    expect(second.structuredContent).toEqual(first.structuredContent);
    expect(await countLogs()).toBe(1);
  });

  it("idempotency_key がなくても、同じ内容の即時再送は二重登録しない", async () => {
    const args = { entries: [{ category: "meal", summary: "間食", condition_level: "normal", metrics: { kcal: 200 } }] };
    await callTool("/mcp/client", s.clientId, "record_daily_activity", args);
    await callTool("/mcp/client", s.clientId, "record_daily_activity", args);
    expect(await countLogs()).toBe(1);
  });

  it("他の顧客が同じ idempotency_key を使っても、その結果は返らない", async () => {
    const other = await addClient(s.workspaceId, s.ownerId);
    const key = crypto.randomUUID();
    const entries = [{ category: "meal", summary: "昼食", condition_level: "normal", metrics: { kcal: 700 } }];
    const mine = await callTool<{ saved: { id: string }[] }>("/mcp/client", s.clientId, "record_daily_activity", { entries, idempotency_key: key });
    const theirs = await callTool<{ saved: { id: string }[] }>("/mcp/client", other, "record_daily_activity", { entries, idempotency_key: key });
    expect(theirs.structuredContent.saved[0]!.id).not.toBe(mine.structuredContent.saved[0]!.id);
    expect(await countLogs(s.clientId)).toBe(1);
    expect(await countLogs(other)).toBe(1);
  });
});

/** その時刻を東京の壁時計の文字列（タイムゾーンなし・分まで）にする */
function tokyoWallTime(ms: number): string {
  return new Date(ms + 9 * HOUR).toISOString().slice(0, 16);
}

describe("英会話は体調を記録しない（docs/detailed-design.md 13章）", () => {
  const record = (entries: Record<string, unknown>[]) =>
    callTool<Record<string, unknown>>("/mcp/client", s.clientId, "record_daily_activity", { entries });
  const levels = async () =>
    (await env.DB.prepare("SELECT category, condition_level FROM daily_logs WHERE client_id = ?").bind(s.clientId).all()).results;
  beforeEach(async () => {
    await env.DB.prepare("UPDATE workspaces SET domain_type = 'english' WHERE id = ?").bind(s.workspaceId).run();
  });

  it("体調の記録は断り、一緒に送られた学習も保存しない", async () => {
    const r = await record([
      { category: "study", summary: "音読", condition_level: "normal" },
      { category: "condition", summary: "喉の痛み", condition_level: "caution" },
    ]);
    expect(r.structuredContent).toMatchObject({ error_code: "VALIDATION_FAILED", fields: ["entries[1].category"] });
    expect(r.structuredContent.fix_hint).toContain("この業種では体調を記録しません");
    expect(await levels()).toEqual([]);
  });

  it("学習に付いた体調レベルは normal にして保存し、urgent なら受診の案内だけ返す", async () => {
    const caution = await record([{ category: "study", summary: "音読", condition_level: "caution" }]);
    expect(caution.structuredContent.follow_up).toBeUndefined();
    const urgent = await record([{ category: "study", summary: "単語", condition_level: "urgent" }]);
    expect(urgent.structuredContent.follow_up).toBe(URGENT_NOT_RECORDED);
    expect(await levels()).toEqual(Array(2).fill({ category: "study", condition_level: "normal" }));
  });
});

describe("get_contact_guide（docs/detailed-design.md 4.4）", () => {
  type Guide = {
    line_url: string;
    phone?: string;
    reception_hours?: string;
    provider_name: string;
    draft_items: string[];
    medical_first?: string;
  };
  const guide = async (args: Record<string, unknown> = {}) =>
    callTool<Guide>("/mcp/client", s.clientId, "get_contact_guide", args);

  it("reason 省略時は other。未登録の電話・受付時間は返さない", async () => {
    const r = await guide();
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent).toEqual({
      line_url: "https://lin.ee/example",
      provider_name: "田中 健",
      draft_items: [...DRAFT_ITEMS.other],
    });
  });

  it("登録されていれば電話・受付時間も返す。reschedule は予約変更用の項目", async () => {
    await env.DB.prepare("UPDATE workspaces SET phone = ?, reception_hours = ? WHERE id = ?")
      .bind("03-0000-0000", "平日10:00-19:00", s.workspaceId)
      .run();
    const r = await guide({ reason: "reschedule" });
    expect(r.structuredContent).toMatchObject({
      phone: "03-0000-0000",
      reception_hours: "平日10:00-19:00",
      draft_items: [...DRAFT_ITEMS.reschedule],
    });
    expect(r.structuredContent.medical_first).toBeUndefined();
  });

  it("condition のときだけ受診優先のルールを付ける", async () => {
    const r = await guide({ reason: "condition" });
    expect(r.structuredContent.medical_first).toBe(MEDICAL_FIRST);
    expect(r.structuredContent.draft_items).toEqual([...DRAFT_ITEMS.condition]);
    expect(r.content[0]!.text).toContain("119番");
  });

  it("担当は自分の担当事業者の名前になる（他の顧客の担当ではない）", async () => {
    const now = nowIso();
    const staffId = uuidv7();
    await env.DB.prepare(
      "INSERT INTO users (id, workspace_id, role, provider_role, idp, idp_sub, display_name, created_at, updated_at) VALUES (?, ?, 'provider', 'staff', 'google', ?, '山本 彩', ?, ?)",
    )
      .bind(staffId, s.workspaceId, `google-${staffId}`, now, now)
      .run();
    const other = await addClient(s.workspaceId, staffId);
    expect((await guide()).structuredContent.provider_name).toBe("田中 健");
    const theirs = await callTool<Guide>("/mcp/client", other, "get_contact_guide");
    expect(theirs.structuredContent.provider_name).toBe("山本 彩");
  });

  it("定義外の reason は VALIDATION_FAILED", async () => {
    const r = await callTool<{ error_code: string; fields: string[] }>("/mcp/client", s.clientId, "get_contact_guide", {
      reason: "cancel",
    });
    expect(r.isError).toBe(true);
    expect(r.structuredContent).toMatchObject({ error_code: "VALIDATION_FAILED", fields: ["reason"] });
  });
});

describe("get_my_records（docs/detailed-design.md 4.5）", () => {
  type Records = {
    profile: { display_name: string; provider_name: string; registered_at: string };
    consent: { consented_at: string | null; consent_version: string | null };
    program: { version: number } | null;
    active_messages: { id: string; kind: string; body: string }[];
    logs: { id: string; recorded_at: string; category: string; summary: string; metrics: unknown; created_at: string }[];
    next_cursor: string | null;
  };
  const records = (args: Record<string, unknown> = {}, userId = s.clientId) =>
    callTool<Records>("/mcp/client", userId, "get_my_records", args);

  /** 東京の壁時計で recorded_at を指定して1件ずつ記録する */
  async function recordAt(...items: [string, string, string?][]) {
    const r = await callTool("/mcp/client", s.clientId, "record_daily_activity", {
      entries: items.map(([recorded_at, summary, category]) => ({
        recorded_at,
        summary,
        category: category ?? "meal",
        condition_level: "normal",
      })),
    });
    expect(r.isError).toBeFalsy();
  }

  it("プロフィール・同意・有効な伝言を返し、事業者メモは返さない", async () => {
    await env.DB.prepare("UPDATE client_profiles SET provider_note = ? WHERE client_id = ?")
      .bind("内部メモ：退会しそう", s.clientId)
      .run();
    await insertMessage(s.clientId, "direct_note", "水曜まで膝に注意");
    await insertMessage(s.clientId, "ai_guidance", "自重メニューのみ");
    await insertMessage(s.clientId, "ai_guidance", "取り消し済み", { revoked: true });

    const r = await records();
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent.profile).toMatchObject({ display_name: "佐藤 花子", provider_name: "田中 健" });
    expect(r.structuredContent.consent.consent_version).toBe("v1");
    expect(r.structuredContent.active_messages.map((m) => [m.kind, m.body])).toEqual([
      ["direct_note", "水曜まで膝に注意"],
      ["ai_guidance", "自重メニューのみ"],
    ]);
    expect(r.structuredContent.logs).toEqual([]);
    expect(r.structuredContent.next_cursor).toBeNull();
    expect(JSON.stringify(r)).not.toContain("内部メモ");
  });

  it("新しい順に limit 件ずつ返し、next_cursor で続きを読める", async () => {
    const base = Date.now() - 5 * DAY;
    await recordAt(
      ...Array.from({ length: 5 }, (_, i) => [tokyoWallTime(base + i * HOUR), `記録${i}`] as [string, string]),
    );
    const p1 = await records({ limit: 2 });
    expect(p1.structuredContent.logs.map((l) => l.summary)).toEqual(["記録4", "記録3"]);
    const p2 = await records({ limit: 2, cursor: p1.structuredContent.next_cursor });
    expect(p2.structuredContent.logs.map((l) => l.summary)).toEqual(["記録2", "記録1"]);
    const p3 = await records({ limit: 2, cursor: p2.structuredContent.next_cursor });
    expect(p3.structuredContent.logs.map((l) => l.summary)).toEqual(["記録0"]);
    expect(p3.structuredContent.next_cursor).toBeNull();
  });

  it("from / to（日付はその日全体、タイムゾーンなしは東京）と category で絞る", async () => {
    const d = (n: number) => new Date(Date.now() + 9 * HOUR - n * DAY).toISOString().slice(0, 10);
    await recordAt(
      [`${d(3)}T23:30`, "3日前の夜"],
      [`${d(2)}T00:10`, "2日前の深夜", "condition"],
      [`${d(2)}T12:00`, "2日前の昼"],
      [`${d(1)}T08:00`, "1日前の朝"],
    );
    const byDate = await records({ from: d(2), to: d(2) });
    expect(byDate.structuredContent.logs.map((l) => l.summary)).toEqual(["2日前の昼", "2日前の深夜"]);
    const byCategory = await records({ category: "condition" });
    expect(byCategory.structuredContent.logs.map((l) => l.summary)).toEqual(["2日前の深夜"]);
    const byTime = await records({ from: `${d(2)}T12:00`, to: `${d(1)}T08:00` });
    expect(byTime.structuredContent.logs.map((l) => l.summary)).toEqual(["1日前の朝", "2日前の昼"]);
  });

  it("他の顧客の記録は返さない", async () => {
    const other = await addClient(s.workspaceId, s.ownerId);
    await callTool("/mcp/client", other, "record_daily_activity", {
      entries: [{ category: "meal", summary: "鈴木さんの昼食", condition_level: "normal" }],
    });
    expect((await records()).structuredContent.logs).toEqual([]);
    expect((await records({}, other)).structuredContent.logs).toHaveLength(1);
  });

  it("解釈できない期間・他業種のカテゴリ・壊れたカーソル・上限超えは VALIDATION_FAILED", async () => {
    const cases: [Record<string, unknown>, string[]][] = [
      [{ from: "先週" }, ["from"]],
      [{ from: "2026-12-10", to: "2026-12-01" }, ["from"]],
      [{ category: "study" }, ["category"]],
      [{ cursor: "not-a-cursor" }, ["cursor"]],
      [{ limit: 101 }, ["limit"]],
    ];
    for (const [args, fields] of cases) {
      const r = await callTool<{ error_code: string; fields: string[] }>("/mcp/client", s.clientId, "get_my_records", args);
      expect(r.isError, JSON.stringify(args)).toBe(true);
      expect(r.structuredContent).toMatchObject({ error_code: "VALIDATION_FAILED", fields });
    }
  });
});

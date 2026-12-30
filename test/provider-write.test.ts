import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderProps } from "../src/auth/props";
import { acceptInvite, findOpenInvite, inviteTokenHash } from "../src/data/invites";
import { uuidv7 } from "../src/lib/ids";
import { msToIso, nowIso } from "../src/lib/time";
import { createInvite } from "../src/tools/create_invite";
import { endClientContract } from "../src/tools/end_client_contract";
import { reassignClient } from "../src/tools/reassign_client";
import { maxOverlap, setTimedMessage } from "../src/tools/set_timed_message";
import { updateClientProgram } from "../src/tools/update_client_program";
import { addClient, callTool, mcpModern, type Seed, seed } from "./helpers";

/** 東京の 2026-12-20 12:00 */
const NOW = Date.parse("2026-12-20T03:00:00Z");
const MIN = 60 * 1000;

type Any = Record<string, any>;

let s: Seed;
let staffId: string;
let staffClient: string;
let owner: ProviderProps;
let staff: ProviderProps;

async function addStaff(name = "中村 翔", status = "active"): Promise<string> {
  const id = uuidv7();
  await env.DB.prepare(
    "INSERT INTO users (id, workspace_id, role, provider_role, idp, idp_sub, display_name, status, created_at, updated_at) VALUES (?, ?, 'provider', 'staff', 'google', ?, ?, ?, ?, ?)",
  )
    .bind(id, s.workspaceId, `google-${id}`, name, status, nowIso(), nowIso())
    .run();
  return id;
}

beforeEach(async () => {
  s = await seed();
  staffId = await addStaff();
  staffClient = await addClient(s.workspaceId, staffId);
  owner = { user_id: s.ownerId, workspace_id: s.workspaceId, role: "provider", provider_role: "owner" };
  staff = { user_id: staffId, workspace_id: s.workspaceId, role: "provider", provider_role: "staff" };
});

const data = async (result: Promise<{ structuredContent?: unknown }>) => (await result).structuredContent as Any;
const update = (args: Any, as = owner, now = NOW) => data(updateClientProgram(env, as, args as never, now));
const messageOnce = (args: Any, as = owner, now = NOW) => data(setTimedMessage(env, as, args as never, now));
/** 確認が要るときは、同意したものとして2回目まで呼ぶ */
const message = async (args: Any, as = owner, now = NOW) => {
  const r = await messageOnce(args, as, now);
  return r.confirm_token ? messageOnce({ ...args, confirm_token: r.confirm_token }, as, now) : r;
};
const invite = (args: Any, as = owner, now = NOW) => data(createInvite(env.DB, as, args as never, now));
const endContract = (args: Any, as = owner, now = NOW) => data(endClientContract(env, as, args as never, now));
const reassign = (args: Any, as = owner, now = NOW) => data(reassignClient(env, as, args as never, now));

const first = <T = Any>(sql: string, ...binds: string[]) => env.DB.prepare(sql).bind(...binds).first<T>();
const versions = async (id = s.clientId) => (await first("SELECT COUNT(*) AS n FROM programs WHERE client_id = ?", id))!.n;
const assignedTo = async (id: string) => (await first("SELECT assigned_provider_id AS p FROM client_profiles WHERE client_id = ?", id))!.p;

/** 1回目で得た confirm_token を付けて2回目を呼ぶ */
async function confirmed(call: (args: Any, as?: ProviderProps, now?: number) => Promise<Any>, args: Any, as = owner) {
  const preview = await call(args, as);
  expect(preview.status).toBe("confirmation_required");
  return call({ ...args, confirm_token: preview.confirm_token }, as, NOW + MIN);
}

describe("共通: 権限と状態", () => {
  it("担当外・他店の顧客には、どの書き込みもできない", async () => {
    const other = await seed();
    const body = { action: "create", kind: "direct_note", body: "x", valid_until: "2026-12-25" };
    for (const [as, client_id] of [
      [staff, s.clientId],
      [owner, other.clientId],
      [staff, s.ownerId],
    ] as const) {
      for (const r of [
        await update({ client_id, provider_note: "x" }, as),
        await update({ client_id, attributes: { target_kcal: 2000 } }, as),
        await message({ ...body, client_id }, as),
        await endContract({ client_id }, as),
      ]) {
        expect(r).toMatchObject({ error_code: "NOT_FOUND" });
      }
    }
    expect((await first("SELECT COUNT(*) AS n FROM timed_messages WHERE client_id IN (?, ?)", s.clientId, other.clientId))!.n).toBe(0);
  });

  it("退会済みの顧客は CONFLICT、停止中の店は NOT_FOUND", async () => {
    await env.DB.prepare("UPDATE users SET status = 'deactivated', deactivated_at = ? WHERE id = ?").bind(msToIso(NOW), s.clientId).run();
    expect(await update({ client_id: s.clientId, provider_note: "x" })).toMatchObject({ error_code: "CONFLICT" });
    expect(await endContract({ client_id: s.clientId })).toMatchObject({ error_code: "CONFLICT" });
    expect(await reassign({ client_id: s.clientId, to_provider_id: staffId })).toMatchObject({ error_code: "CONFLICT" });
    await env.DB.prepare("UPDATE workspaces SET status = 'suspended' WHERE id = ?").bind(s.workspaceId).run();
    expect(await invite({ invite_type: "client", display_name: "x" })).toMatchObject({ error_code: "NOT_FOUND" });
    expect(await update({ client_id: staffClient, provider_note: "x" })).toMatchObject({ error_code: "NOT_FOUND" });
  });

  it("確認トークンは、期限切れ・引数違い・別の人・別のツールでは使えない", async () => {
    const args = { client_id: staffClient, attributes: { target_kcal: 2000 } };
    const { confirm_token } = await update(args, staff);
    const invalid = { error_code: "CONFIRM_INVALID" };
    expect(await update({ ...args, confirm_token }, staff, NOW + 10 * MIN)).toMatchObject(invalid);
    expect(await update({ ...args, attributes: { target_kcal: 2100 }, confirm_token }, staff)).toMatchObject(invalid);
    expect(await update({ ...args, confirm_token }, owner)).toMatchObject(invalid);
    expect(await endContract({ client_id: staffClient, confirm_token }, staff)).toMatchObject(invalid);
    expect(await versions(staffClient)).toBe(0);
  });
});

describe("update_client_program（docs/detailed-design.md 4.9）", () => {
  it("MCP 経由で2段階で変え、顧客のブリーフィングに届く。事業者メモは届かない", async () => {
    const args = { client_id: s.clientId, attributes: { target_kcal: 1800, injuries: ["膝"] }, plan_text: "週2回", provider_note: "内部メモ" };
    const preview = await callTool<Any>("/mcp/provider", s.ownerId, "update_client_program", args);
    expect(preview.structuredContent.preview).toContain("attributes.target_kcal: （なし） → 1800");
    expect(await versions()).toBe(0);
    const done = await callTool<Any>("/mcp/provider", s.ownerId, "update_client_program", {
      ...args,
      confirm_token: preview.structuredContent.confirm_token,
    });
    expect(done.structuredContent).toMatchObject({ status: "updated", program_version: 1 });

    const briefing = await callTool<Any>("/mcp/client", s.clientId, "get_daily_briefing");
    expect(briefing.structuredContent.program).toMatchObject({ version: 1, attributes: { target_kcal: 1800, injuries: ["膝"] }, plan_text: "週2回" });
    expect(JSON.stringify(briefing)).not.toContain("内部メモ");
  });

  it("渡した項目だけを変え、null で削除し、理由と変更者を残す", async () => {
    await confirmed(update, { client_id: s.clientId, attributes: { target_kcal: 1800, target_fat_g: 50 }, plan_text: "A" });
    const r = await confirmed(update, { client_id: s.clientId, attributes: { target_fat_g: null, target_carb_g: 200 }, change_reason: "停滞" });
    expect(r.changes).toEqual([
      { field: "attributes.target_fat_g", old: 50, new: null },
      { field: "attributes.target_carb_g", old: null, new: 200 },
    ]);
    const row = await first("SELECT * FROM programs WHERE client_id = ? AND version = 2", s.clientId);
    expect(JSON.parse(row!.attributes_json)).toEqual({ target_kcal: 1800, target_carb_g: 200 });
    expect(row).toMatchObject({ plan_text: "A", changed_by: s.ownerId, change_reason: "停滞" });
  });

  it("同じトークンの再送は1回しか反映せず、引数を変えた再送は拒否する", async () => {
    const args = { client_id: s.clientId, attributes: { target_kcal: 1800 } };
    const { confirm_token } = await update(args);
    const a = await update({ ...args, confirm_token });
    expect(await update({ ...args, confirm_token }, owner, NOW + MIN)).toEqual(a);
    expect(await versions()).toBe(1);
    expect(await update({ client_id: s.clientId, attributes: { target_kcal: 900 }, confirm_token })).toMatchObject({ error_code: "CONFIRM_INVALID" });
  });

  it("確認のあとでほかの人が変えていたら実行しない", async () => {
    const args = { client_id: s.clientId, attributes: { target_kcal: 1800 } };
    const { confirm_token } = await update(args);
    await confirmed(update, { client_id: s.clientId, plan_text: "先に変更" });
    expect(await update({ ...args, confirm_token })).toMatchObject({ error_code: "CONFIRM_INVALID" });
    expect(await versions()).toBe(1);
  });

  it("2人が同時に確定しても、反映されるのは1人だけ", async () => {
    const tokens = await Promise.all([
      update({ client_id: staffClient, plan_text: "オーナー案" }),
      update({ client_id: staffClient, plan_text: "担当案" }, staff),
    ]);
    const results = await Promise.all([
      update({ client_id: staffClient, plan_text: "オーナー案", confirm_token: tokens[0]!.confirm_token }),
      update({ client_id: staffClient, plan_text: "担当案", confirm_token: tokens[1]!.confirm_token }, staff),
    ]);
    expect(results.filter((r) => r.status === "updated")).toHaveLength(1);
    expect(["CONFLICT", "CONFIRM_INVALID"]).toContain(results.find((r) => r.error_code)!.error_code);
    expect(await versions(staffClient)).toBe(1);
  });

  it("メモと表示名だけなら確認なしで反映し、元の値に戻すこともできる", async () => {
    for (const provider_note of ["A", "B", "A"]) {
      expect(await update({ client_id: s.clientId, provider_note })).toMatchObject({ status: "updated" });
      expect((await first("SELECT provider_note AS n FROM client_profiles WHERE client_id = ?", s.clientId))!.n).toBe(provider_note);
    }
    expect(await update({ client_id: s.clientId, provider_note: "A" })).toMatchObject({ status: "no_change", changes: [] });
    await update({ client_id: s.clientId, provider_note: null, display_name: "佐藤 はな" });
    expect(await first("SELECT provider_note, display_name FROM client_profiles p JOIN users u ON u.id = p.client_id WHERE client_id = ?", s.clientId)).toEqual({
      provider_note: null,
      display_name: "佐藤 はな",
    });
    expect(await versions()).toBe(0);
  });

  it("範囲外・他業種・定義外の項目と、変更の指定なしは VALIDATION_FAILED", async () => {
    const fields = async (attributes: Any) => (await update({ client_id: s.clientId, attributes })).fields;
    expect(await fields({ target_kcal: 100 })).toEqual(["attributes.target_kcal"]);
    expect(await fields({ target_cefr: "B1" })).toEqual(["attributes.target_cefr"]);
    expect(await fields({ unknown: null })).toEqual(["attributes.unknown"]);
    expect(await fields({ training_days_per_week: 2.5 })).toEqual(["attributes.training_days_per_week"]);
    expect(await update({ client_id: s.clientId, change_reason: "x" })).toMatchObject({ error_code: "VALIDATION_FAILED" });
    await env.DB.prepare("UPDATE workspaces SET domain_type = 'beauty_esthetic' WHERE id = ?").bind(s.workspaceId).run();
    expect(await fields({ recent_treatment_date: "2026-02-30" })).toEqual(["attributes.recent_treatment_date"]);
    expect(await update({ client_id: s.clientId, attributes: { recent_treatment_date: "2026-12-01" } })).toMatchObject({ status: "confirmation_required" });
  });
});

describe("set_timed_message（docs/detailed-design.md 4.10・3章）", () => {
  const note = (over: Any = {}) => ({ action: "create", client_id: s.clientId, kind: "direct_note", body: "膝に注意", valid_until: "2026-12-25", ...over });

  it("MCP 経由で登録すると顧客のブリーフィングに届き、取り消すと消える", async () => {
    const until = new Date(Date.now() + 2 * 24 * 60 * MIN).toISOString();
    const args = note({ valid_until: until });
    const asked = await callTool<Any>("/mcp/provider", s.ownerId, "set_timed_message", args);
    expect(asked.structuredContent.status).toBe("confirmation_required");
    expect(asked.content[0]!.text).toContain("膝に注意");
    const r = await callTool<Any>("/mcp/provider", s.ownerId, "set_timed_message", { ...args, confirm_token: asked.structuredContent.confirm_token });
    expect(r.structuredContent).toMatchObject({ status: "created", active_counts: { direct_note: 1, ai_guidance: 0 } });
    // WSL2 では時計が数秒戻ることがあり、直後は「開始前」になりうるので、開始を1分前にずらす
    await env.DB.prepare("UPDATE timed_messages SET valid_from = ? WHERE id = ?")
      .bind(msToIso(Date.now() - MIN), r.structuredContent.message.id)
      .run();
    const notes = async () => (await callTool<Any>("/mcp/client", s.clientId, "get_daily_briefing")).structuredContent.direct_notes;
    expect(await notes()).toMatchObject([{ text: "膝に注意" }]);
    const revoked = await callTool<Any>("/mcp/provider", s.ownerId, "set_timed_message", {
      action: "revoke",
      message_id: r.structuredContent.message.id,
    });
    expect(revoked.structuredContent.status).toBe("revoked");
    expect(await notes()).toEqual([]);
  });

  it("日付の期限はその日の終わりまで。過去の開始は今からにする", async () => {
    expect((await message(note({ valid_from: "2026-12-20" }))).message).toMatchObject({
      valid_from: "2026-12-20T03:00:00Z",
      valid_until: "2026-12-25T15:00:00Z",
    });
    const later = await message(note({ kind: "ai_guidance", valid_from: "2026-12-22", valid_until: "2026-12-23T18:00" }));
    expect(later.message).toMatchObject({ valid_from: "2026-12-21T15:00:00Z", valid_until: "2026-12-23T09:00:00Z" });
    expect(later.active_counts).toEqual({ direct_note: 1, ai_guidance: 0 });
  });

  it("90日先まで。過去・逆転・形式違い・項目の不足は VALIDATION_FAILED", async () => {
    expect(await message(note({ valid_until: "2027-03-20" }))).toMatchObject({ status: "created" });
    for (const [over, field] of [
      [{ valid_until: "2027-03-21" }, "valid_until"],
      [{ valid_until: "2026-12-19" }, "valid_until"],
      [{ valid_from: "2026-12-26", valid_until: "2026-12-25" }, "valid_until"],
      [{ valid_until: "来週" }, "valid_until"],
      [{ body: undefined }, "body"],
    ] as const) {
      expect(await message(note(over))).toMatchObject({ error_code: "VALIDATION_FAILED", fields: [field] });
    }
    expect(await message({ action: "revoke" })).toMatchObject({ fields: ["message_id"] });
  });

  it("同じ時点で有効なのは種類ごとに5件まで。期間が重ならなければ登録できる", async () => {
    for (let i = 0; i < 5; i++) await message(note({ body: `伝言${i}`, valid_from: "2026-12-24", valid_until: "2026-12-25" }));
    expect(await message(note({ body: "6件目" }))).toMatchObject({ error_code: "LIMIT_EXCEEDED" });
    expect(await message(note({ body: "前の期間", valid_until: "2026-12-23" }))).toMatchObject({ status: "created" });
    expect(await message(note({ body: "方針", kind: "ai_guidance" }))).toMatchObject({ status: "created" });
  });

  it("重なりは合計件数ではなく、同時に有効な最大の件数で数える", () => {
    const p = (valid_from: string, valid_until: string) => ({ valid_from, valid_until });
    expect(maxOverlap([p("1", "3"), p("3", "5"), p("4", "6")], p("2", "7"))).toBe(2);
    expect(maxOverlap([p("1", "2")], p("2", "3"))).toBe(0);
  });

  const saved = async () => (await first("SELECT COUNT(*) AS n FROM timed_messages WHERE client_id = ?", s.clientId))!.n;

  it("1回目は登録せず、宛先・本文の原文・スタンプ・期間を見せる", async () => {
    const { display_name: name } = (await first("SELECT display_name FROM users WHERE id = ?", s.clientId))!;
    const body = "膝に注意。\n無理せずいきましょう";
    const r = await messageOnce(note({ body, stamp: "cheer" }));
    expect(r).toMatchObject({ status: "confirmation_required", expires_at: "2026-12-20T03:10:00Z" });
    expect(r.preview).toBe(
      `${name}さんへの伝言を、次の内容で登録します。\n本文:\n${body}\nスタンプ: 💪 がんばろう\n期間: 登録後すぐ 〜 2026-12-25 の終わりまで`,
    );
    const guidance = await messageOnce(note({ kind: "ai_guidance", valid_from: "2026-12-22", valid_until: "2026-12-23T18:00" }));
    expect(guidance.preview).toContain("AIへの指導方針");
    expect(guidance.preview).toContain("期間: 2026-12-22 00:00 〜 2026-12-23 18:00 まで");
    expect(await saved()).toBe(0);
  });

  it("確認と違う内容・相手・利用者や、期限切れでは登録しない", async () => {
    const { confirm_token } = await messageOnce(note());
    const others = await addClient(s.workspaceId, s.ownerId);
    for (const [over, now] of [
      [{ body: "膝は気にしない" }, NOW],
      [{ client_id: others }, NOW],
      [{ stamp: "cheer" }, NOW],
      [{ valid_until: "2026-12-26" }, NOW],
      [{}, NOW + 11 * MIN],
    ] as const) {
      expect(await messageOnce(note({ ...over, confirm_token }), owner, now)).toMatchObject({ error_code: "CONFIRM_INVALID" });
    }
    const mine = await messageOnce(note({ client_id: staffClient }), staff);
    expect(await messageOnce(note({ client_id: staffClient, confirm_token: mine.confirm_token }))).toMatchObject({ error_code: "CONFIRM_INVALID" });
    await env.DB.prepare("UPDATE users SET display_name = '別の名前' WHERE id = ?").bind(s.clientId).run();
    expect(await messageOnce(note({ confirm_token }))).toMatchObject({ error_code: "CONFIRM_INVALID" });
    expect((await first("SELECT COUNT(*) AS n FROM timed_messages WHERE workspace_id = ?", s.workspaceId))!.n).toBe(0);
  });

  it("再送は二重登録しないが、取り消したあとの登録し直しはできる", async () => {
    const { confirm_token } = await messageOnce(note());
    const a = await messageOnce(note({ confirm_token }), owner, NOW + MIN);
    expect((await messageOnce(note({ confirm_token }), owner, NOW + 2 * MIN)).message.id).toBe(a.message.id);
    expect(await saved()).toBe(1);
    const revoked = await message({ action: "revoke", message_id: a.message.id }, owner, NOW + MIN);
    expect(await message({ action: "revoke", message_id: a.message.id }, owner, NOW + 3 * MIN)).toEqual(revoked);
    const b = await message(note(), owner, NOW + 4 * MIN);
    expect(b.message.id).not.toBe(a.message.id);
    expect(b.active_counts.direct_note).toBe(1);
  });

  it("スタッフは担当外の顧客の伝言を取り消せない", async () => {
    const { message: m } = await message(note());
    expect(await message({ action: "revoke", message_id: m.id }, staff)).toMatchObject({ error_code: "NOT_FOUND" });
    expect((await first("SELECT revoked_at FROM timed_messages WHERE id = ?", m.id))!.revoked_at).toBeNull();
  });
});

describe("create_invite（docs/detailed-design.md 4.11）", () => {
  const tokenOf = (r: Any) => (r.invite_url as string).split("/invite/")[1]!;

  it("MCP 経由で発行したリンクは開けて、受諾すると発行者が担当になる", async () => {
    const r = await callTool<Any>("/mcp/provider", staffId, "create_invite", { invite_type: "client", display_name: "山田 花" });
    expect(r.structuredContent.workspace_name).toBe("テストジム");
    expect(JSON.stringify(r)).toContain("「テストジム」への、山田 花さんの招待リンク");
    const page = await exports.default.fetch(r.structuredContent.invite_url);
    expect(await page.text()).toContain("山田 花");
    const tokenHash = await inviteTokenHash(tokenOf(r.structuredContent));
    const sub = `line-${tokenHash}`;
    expect(await acceptInvite(env.DB, { tokenHash, idp: "line", identity: { sub, name: null, email: null }, consentVersion: "v" })).toBe("accepted");
    const user = await first("SELECT id, display_name FROM users WHERE idp_sub = ?", sub);
    expect(user!.display_name).toBe("山田 花");
    expect(await assignedTo(user!.id)).toBe(staffId);
  });

  it("スタッフの招待と担当の指定はオーナーだけ。担当は同じ店の有効な事業者に限る", async () => {
    expect(await invite({ invite_type: "staff", display_name: "x" }, staff)).toMatchObject({ error_code: "FORBIDDEN_ACTION" });
    expect(await invite({ invite_type: "client", display_name: "x", assigned_provider_id: s.ownerId }, staff)).toMatchObject({ error_code: "FORBIDDEN_ACTION" });
    const other = await seed();
    const inactive = await addStaff("退職者", "deactivated");
    for (const assigned_provider_id of [other.ownerId, inactive, s.clientId]) {
      expect(await invite({ invite_type: "client", display_name: "x", assigned_provider_id })).toMatchObject({ error_code: "NOT_FOUND" });
    }
    const r = await invite({ invite_type: "client", display_name: "x", assigned_provider_id: staffId });
    expect((await first("SELECT assigned_provider_id AS p FROM invites WHERE token_hash = ?", await inviteTokenHash(tokenOf(r))))!.p).toBe(staffId);
  });

  it("店の名前が無い保存済みの結果でも、再送には今の店の名前を付ける", async () => {
    const args = { invite_type: "client", display_name: "山田 花", idempotency_key: crypto.randomUUID() };
    const first = await callTool<Any>("/mcp/provider", s.ownerId, "create_invite", args);
    await env.DB.prepare("UPDATE idempotency_keys SET result_json = json_remove(result_json, '$.workspace_name') WHERE user_id = ?").bind(s.ownerId).run();
    const again = await callTool<Any>("/mcp/provider", s.ownerId, "create_invite", args);
    expect(again.isError).toBeFalsy();
    expect(again.structuredContent).toEqual(first.structuredContent);
  });

  it("スタッフ招待は staff として登録され、オーナーにはならない", async () => {
    const r = await invite({ invite_type: "staff", display_name: "新人" }, owner, Date.now());
    const hash = await inviteTokenHash(tokenOf(r));
    expect(await findOpenInvite(env.DB, hash)).toMatchObject({ role: "provider" });
    expect(await first("SELECT provider_role, created_by FROM invites WHERE token_hash = ?", hash)).toEqual({ provider_role: "staff", created_by: s.ownerId });
  });

  it("再送は同じリンク、別の idempotency_key なら別のリンク。リンクはログに出さない", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((...a) => void lines.push(a.join(" ")));
    const args = { invite_type: "client", display_name: "同姓 同名" };
    const a = await invite(args);
    expect(await invite(args, owner, NOW + MIN)).toEqual(a);
    expect((await invite({ ...args, idempotency_key: crypto.randomUUID() })).invite_url).not.toBe(a.invite_url);
    const r = await callTool<Any>("/mcp/provider", s.ownerId, "create_invite", args);
    spy.mockRestore();
    expect(lines.join("\n")).toContain("create_invite");
    expect(lines.join("\n")).not.toContain(tokenOf(r.structuredContent));
  });
});

describe("end_client_contract（docs/detailed-design.md 4.12）", () => {
  it("MCP 経由で2段階で終了し、顧客の接続が切れる", async () => {
    expect((await mcpModern("/mcp/client", staffClient, "tools/list")).status).toBe(200);
    const args = { client_id: staffClient, reason: "契約満了" };
    const preview = await callTool<Any>("/mcp/provider", staffId, "end_client_contract", args);
    expect(preview.structuredContent.preview).toContain("鈴木 一郎");
    expect((await mcpModern("/mcp/client", staffClient, "tools/list")).status).toBe(200);
    const done = await callTool<Any>("/mcp/provider", staffId, "end_client_contract", {
      ...args,
      confirm_token: preview.structuredContent.confirm_token,
    });
    expect(done.structuredContent.status).toBe("deactivated");
    expect((await mcpModern("/mcp/client", staffClient, "tools/list")).status).toBe(401);
    expect(await first("SELECT status, deactivated_by, deactivation_reason FROM users WHERE id = ?", staffClient)).toEqual({
      status: "deactivated",
      deactivated_by: staffId,
      deactivation_reason: "契約満了",
    });
  });

  it("削除日は店の日付で30日後。再送しても日時は変わらない", async () => {
    const args = { client_id: s.clientId };
    const preview = await endContract(args);
    expect(preview.preview).toContain("2027-01-19");
    const a = await endContract({ ...args, confirm_token: preview.confirm_token });
    expect(a.deletion_scheduled_at).toBe("2027-01-19T03:00:00Z");
    expect(await endContract({ ...args, confirm_token: preview.confirm_token }, owner, NOW + MIN)).toEqual(a);
    expect((await first("SELECT deactivated_at AS d FROM users WHERE id = ?", s.clientId))!.d).toBe("2026-12-20T03:00:00Z");
  });
});

describe("reassign_client（docs/detailed-design.md 4.13）", () => {
  it("1人を替えると、新しい担当に見え、元の担当には見えなくなる", async () => {
    const r = await confirmed(reassign, { client_id: staffClient, to_provider_id: s.ownerId });
    expect(r).toMatchObject({ status: "reassigned", from_provider: { id: staffId }, to_provider: { id: s.ownerId } });
    expect(await assignedTo(staffClient)).toBe(s.ownerId);
    expect(await update({ client_id: staffClient, provider_note: "x" }, staff)).toMatchObject({ error_code: "NOT_FOUND" });
  });

  it("事業者の担当全員を替える。退会済みとほかの担当の顧客は変えない", async () => {
    const second = await addClient(s.workspaceId, staffId, "二人目");
    const left = await addClient(s.workspaceId, staffId, "退会者");
    await env.DB.prepare("UPDATE users SET status = 'deactivated', deactivated_at = ? WHERE id = ?").bind(msToIso(NOW), left).run();
    const to = await addStaff("後任");
    const preview = await reassign({ from_provider_id: staffId, to_provider_id: to });
    expect(preview.preview).toContain("2人");
    expect(preview.preview).not.toContain("退会者");
    await reassign({ from_provider_id: staffId, to_provider_id: to, confirm_token: preview.confirm_token });
    expect(await Promise.all([staffClient, second, left, s.clientId].map(assignedTo))).toEqual([to, to, staffId, s.ownerId]);
    expect(await reassign({ from_provider_id: staffId, to_provider_id: to })).toMatchObject({ status: "no_change" });
  });

  it("確認のあとで対象が増えていたら CONFIRM_INVALID", async () => {
    const args = { from_provider_id: staffId, to_provider_id: s.ownerId };
    const { confirm_token } = await reassign(args);
    await addClient(s.workspaceId, staffId, "増えた人");
    expect(await reassign({ ...args, confirm_token })).toMatchObject({ error_code: "CONFIRM_INVALID" });
    expect(await assignedTo(staffClient)).toBe(staffId);
  });

  it("スタッフは使えず、替え先は同じ店の有効な事業者に限る。対象はどちらか一方", async () => {
    expect(await reassign({ client_id: staffClient, to_provider_id: s.ownerId }, staff)).toMatchObject({ error_code: "FORBIDDEN_ACTION" });
    const other = await seed();
    const inactive = await addStaff("退職者", "deactivated");
    for (const to_provider_id of [other.ownerId, inactive, s.clientId]) {
      expect(await reassign({ client_id: staffClient, to_provider_id })).toMatchObject({ error_code: "NOT_FOUND", fields: ["to_provider_id"] });
    }
    expect(await reassign({ from_provider_id: other.ownerId, to_provider_id: s.ownerId })).toMatchObject({ error_code: "NOT_FOUND" });
    expect(await reassign({ to_provider_id: s.ownerId })).toMatchObject({ error_code: "VALIDATION_FAILED" });
    expect(await reassign({ client_id: staffClient, from_provider_id: staffId, to_provider_id: s.ownerId })).toMatchObject({ error_code: "VALIDATION_FAILED" });
  });
});

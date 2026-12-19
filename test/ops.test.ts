import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { findOpenInvite, inviteTokenHash } from "../src/data/invites";
import { uuidv7 } from "../src/lib/ids";
import { msToIso, nowIso } from "../src/lib/time";
import { type OpsContext, OpsError, prepareCommand } from "../src/ops/commands";
import { accessToken, addClient, mcpModern, type Seed, seed } from "./helpers";

const DAY = 24 * 60 * 60 * 1000;
const ctx = (over: Partial<OpsContext> = {}): OpsContext => ({
  env,
  readFile: async () => "敬語で、短く話す。\n",
  nowMs: Date.now(),
  ...over,
});

/** 確認して実行したときの出力 */
async function run(name: string, target?: string, options: Record<string, string> = {}, over: Partial<OpsContext> = {}) {
  const prepared = await prepareCommand(ctx(over), name, target, options);
  return "output" in prepared ? prepared.output : prepared.execute();
}

const row = (table: string, id: string) =>
  env.DB.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(id).first<Record<string, unknown>>();
const tokenIn = (output: string) => /\/invite\/([\w-]+)/.exec(output)![1]!;

const CREATE = { name: "新しい店", domain: "english", "line-url": "https://lin.ee/new", owner: "高橋 恵" };

let s: Seed;
beforeEach(async () => {
  s = await seed();
});

async function addStaff(status = "active"): Promise<string> {
  const id = uuidv7();
  const now = nowIso();
  await env.DB.prepare(
    "INSERT INTO users (id, workspace_id, role, provider_role, idp, idp_sub, display_name, status, created_at, updated_at) VALUES (?, ?, 'provider', 'staff', 'google', ?, '中村 翔', ?, ?, ?)",
  )
    .bind(id, s.workspaceId, `google-${id}`, status, now, now)
    .run();
  return id;
}

const deactivate = (id: string, daysAgo: number) =>
  env.DB.prepare("UPDATE users SET status = 'deactivated', deactivated_at = ?, deactivated_by = ?, deactivation_reason = 'x' WHERE id = ?")
    .bind(msToIso(Date.now() - daysAgo * DAY), id, id)
    .run();

describe("ワークスペース", () => {
  it("作成すると、使えるオーナー招待が7日間の期限で発行される", async () => {
    const output = await run("workspace:create", undefined, CREATE);
    const id = /ワークスペースID: (\S+)/.exec(output)![1]!;
    expect(await row("workspaces", id)).toMatchObject({
      name: "新しい店",
      domain_type: "english",
      timezone: "Asia/Tokyo",
      phone: null,
      status: "active",
    });
    expect(output).toContain("http://localhost/invite/");
    const hash = await inviteTokenHash(tokenIn(output));
    expect(await findOpenInvite(env.DB, hash)).toMatchObject({ role: "provider", display_name: "高橋 恵", workspace_name: "新しい店" });
    const invite = (await env.DB.prepare("SELECT * FROM invites WHERE token_hash = ?").bind(hash).first<Record<string, string>>())!;
    expect(invite).toMatchObject({ provider_role: "owner", created_by: null });
    expect(Date.parse(invite.expires_at!) - Date.parse(invite.created_at!)).toBe(7 * DAY);
  });

  it("確認するまでは何も書かない", async () => {
    const count = () => env.DB.prepare("SELECT COUNT(*) AS n FROM workspaces").first<{ n: number }>();
    const before = await count();
    const prepared = await prepareCommand(ctx(), "workspace:create", undefined, CREATE);
    expect("preview" in prepared && prepared.preview).toContain("新しい店");
    expect(await count()).toEqual(before);
  });

  it.each([
    ["必須の欠落", { owner: "" }],
    ["不明な業種", { domain: "yoga" }],
    ["https でないURL", { "line-url": "http://lin.ee/x" }],
    ["不明なタイムゾーン", { timezone: "Tokyo" }],
    ["知らない項目", { color: "red" }],
  ])("%sは拒否する", async (_name, over) => {
    await expect(run("workspace:create", undefined, { ...CREATE, ...over })).rejects.toThrow(OpsError);
  });

  it("公開URLが仮の値のままなら招待を発行しない", async () => {
    const placeholder = { env: { ...ctx().env, DB: env.DB, PUBLIC_ORIGIN: "https://banso.example.com" } };
    await expect(run("workspace:create", undefined, CREATE, placeholder)).rejects.toThrow("PUBLIC_ORIGIN");
  });

  it("指定した項目だけを変え、空文字で未設定に戻す", async () => {
    await run("workspace:update", s.workspaceId, { phone: "03-0000-0000", "alert-days": "5", "addendum-file": "a.md" });
    expect(await row("workspaces", s.workspaceId)).toMatchObject({
      name: "テストジム",
      phone: "03-0000-0000",
      inactivity_alert_days: 5,
      skill_addendum: "敬語で、短く話す。",
    });
    await run("workspace:update", s.workspaceId, { phone: "" });
    expect((await row("workspaces", s.workspaceId))!.phone).toBeNull();
    await expect(run("workspace:update", s.workspaceId)).rejects.toThrow("項目を指定");
    const long = { readFile: async () => "あ".repeat(2001) };
    await expect(run("workspace:update", s.workspaceId, { "addendum-file": "a.md" }, long)).rejects.toThrow(OpsError);
  });

  it("停止と解除ができ、停止中はオーナー招待を発行しない", async () => {
    await run("workspace:suspend", s.workspaceId);
    expect((await row("workspaces", s.workspaceId))!.status).toBe("suspended");
    await expect(run("owner:invite", s.workspaceId, { owner: "田中 健" })).rejects.toThrow("停止中");
    await run("workspace:resume", s.workspaceId);
    expect(await run("owner:invite", s.workspaceId, { owner: "田中 健" })).toContain("/invite/");
  });

  it("表示には事業者と復旧できる退会者を出し、有効な顧客の名前は出さない", async () => {
    const left = await addClient(s.workspaceId, s.ownerId, "退会 した人");
    await deactivate(left, 3);
    const output = await run("workspace:show", s.workspaceId);
    expect(output).toContain(s.ownerId);
    expect(output).toContain(left);
    expect(output).not.toContain("佐藤 花子");
    expect(await run("workspace:list")).toContain(s.workspaceId);
  });

  it("存在しないIDと不明な操作は拒否する", async () => {
    await expect(run("workspace:show", uuidv7())).rejects.toThrow("見つかりません");
    await expect(run("toString")).rejects.toThrow("不明な操作");
    await expect(run("workspace:show")).rejects.toThrow("workspace-id");
  });
});

describe("スタッフの無効化", () => {
  it("無効にすると接続も切れる", async () => {
    const staff = await addStaff();
    await accessToken("/mcp/provider", staff);
    expect((await mcpModern("/mcp/provider", staff, "tools/list")).status).toBe(200);
    await run("staff:deactivate", staff, { reason: "退職" });
    expect(await row("users", staff)).toMatchObject({ status: "deactivated", deactivated_by: null, deactivation_reason: "退職" });
    expect((await mcpModern("/mcp/provider", staff, "tools/list")).status).toBe(401);
    await expect(run("staff:deactivate", staff)).resolves.toBeTruthy();
    expect((await row("users", staff))!.deactivation_reason).toBe("退職");
  });

  it("有効な担当顧客が残っている人・オーナー・顧客は拒否する", async () => {
    const staff = await addStaff();
    const client = await addClient(s.workspaceId, staff);
    await expect(run("staff:deactivate", staff)).rejects.toThrow("担当顧客");
    expect((await row("users", staff))!.status).toBe("active");
    await expect(run("staff:deactivate", s.ownerId)).rejects.toThrow("オーナー");
    await expect(run("staff:deactivate", s.clientId)).rejects.toThrow("事業者ではありません");
    await deactivate(client, 1);
    await run("staff:deactivate", staff);
    expect((await row("users", staff))!.status).toBe("deactivated");
  });
});

describe("退会の復旧", () => {
  it("30日以内なら退会の記録を消して元に戻す", async () => {
    await deactivate(s.clientId, 29);
    await run("client:restore", s.clientId);
    expect(await row("users", s.clientId)).toMatchObject({
      status: "active",
      deactivated_at: null,
      deactivated_by: null,
      deactivation_reason: null,
    });
  });

  it("30日を過ぎた人と、退会していない人は戻せない", async () => {
    await expect(run("client:restore", s.clientId)).rejects.toThrow("退会した顧客ではありません");
    await deactivate(s.clientId, 31);
    await expect(run("client:restore", s.clientId)).rejects.toThrow("30日");
  });

  it("元の担当が無効なら、同じ店の有効な事業者の指定が要る", async () => {
    const staff = await addStaff("deactivated");
    const client = await addClient(s.workspaceId, staff);
    await deactivate(client, 1);
    const elsewhere = await seed();
    await expect(run("client:restore", client)).rejects.toThrow("--assign-to");
    await expect(run("client:restore", client, { "assign-to": elsewhere.ownerId })).rejects.toThrow("--assign-to");
    await run("client:restore", client, { "assign-to": s.ownerId });
    expect((await row("users", client))!.status).toBe("active");
    expect(
      await env.DB.prepare("SELECT assigned_provider_id AS p FROM client_profiles WHERE client_id = ?").bind(client).first(),
    ).toEqual({ p: s.ownerId });
  });
});

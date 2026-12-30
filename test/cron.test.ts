import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { acceptInvite, createInviteStatement, inviteTokenHash } from "../src/data/invites";
import { uuidv7 } from "../src/lib/ids";
import { msToIso } from "../src/lib/time";
import { runScheduledJobs } from "../src/cron";
import { addClient, callTool, grantCode, type Seed, seed } from "./helpers";

const NOW = Date.now();
const DAY = 24 * 60 * 60 * 1000;

let s: Seed;
beforeEach(async () => {
  s = await seed();
});
afterEach(() => {
  vi.restoreAllMocks();
});

const deactivate = (id: string, ago: number) =>
  env.DB.prepare("UPDATE users SET status = 'deactivated', deactivated_at = ?, deactivated_by = id WHERE id = ?")
    .bind(msToIso(NOW - ago), id)
    .run();
const count = async (table: string, column: string, value: string) =>
  (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`).bind(value).first<{ n: number }>())!.n;

/** 招待から登録し、全テーブルに行を持つ顧客 */
async function fullClient(): Promise<string> {
  const invite = await createInviteStatement(
    env.DB,
    { workspaceId: s.workspaceId, providerRole: null, displayName: "消える人", assignedProviderId: s.ownerId, createdBy: s.ownerId },
    NOW,
  );
  await invite.statement.run();
  const sub = `line-${uuidv7()}`;
  const tokenHash = await inviteTokenHash(invite.token);
  await acceptInvite(env.DB, { tokenHash, idp: "line", identity: { sub, name: null, email: null }, consentVersion: "v" });
  const id = (await env.DB.prepare("SELECT id FROM users WHERE idp_sub = ?").bind(sub).first<{ id: string }>())!.id;
  await callTool("/mcp/client", id, "record_daily_activity", {
    entries: [{ category: "meal", summary: "朝食", condition_level: "normal" }],
  });
  const note = { action: "create", client_id: id, kind: "direct_note", body: "伝言", valid_until: msToIso(NOW + DAY) };
  const asked = await callTool<{ confirm_token: string }>("/mcp/provider", s.ownerId, "set_timed_message", note);
  await callTool("/mcp/provider", s.ownerId, "set_timed_message", { ...note, confirm_token: asked.structuredContent.confirm_token });
  await env.DB.prepare("INSERT INTO urgent_notices (client_id, recipient_id, created_at) VALUES (?, ?, ?)").bind(id, s.ownerId, msToIso(NOW)).run();
  return id;
}

const OWNED: [string, string][] = [
  ["users", "id"],
  ["client_profiles", "client_id"],
  ["programs", "client_id"],
  ["daily_logs", "client_id"],
  ["timed_messages", "client_id"],
  ["idempotency_keys", "user_id"],
  ["urgent_notices", "client_id"],
  ["invites", "used_by"],
];

describe("退会から30日後の物理削除（docs/basic-design.md 6.3）", () => {
  it("30日を過ぎた顧客は、全テーブルと KV から消える", async () => {
    const id = await fullClient();
    for (const [table, column] of OWNED) expect(await count(table, column, id), table).toBe(1);
    await grantCode("/mcp/client", id);
    await deactivate(id, 30 * DAY);
    await runScheduledJobs(env, NOW);
    for (const [table, column] of OWNED) expect(await count(table, column, id), table).toBe(0);
    const { keys } = await env.OAUTH_KV.list();
    expect(keys.filter((k) => k.name.includes(id))).toEqual([]);
  });

  it("30日以内の顧客・有効な顧客・無効化された事業者は消さない", async () => {
    const recent = await addClient(s.workspaceId, s.ownerId);
    await deactivate(recent, 30 * DAY - 1000);
    await deactivate(s.ownerId, 60 * DAY);
    await runScheduledJobs(env, NOW);
    for (const id of [recent, s.clientId, s.ownerId]) expect(await count("users", "id", id)).toBe(1);
  });

  it("1人の削除に失敗しても残りは消し、ほかの処理も行ったうえで、実行を失敗にする", async () => {
    const blocked = await addClient(s.workspaceId, s.ownerId);
    const other = await addClient(s.workspaceId, s.ownerId);
    await deactivate(blocked, 40 * DAY);
    await deactivate(other, 35 * DAY);
    // 外部キーで削除できない状態を作る
    await env.DB.prepare("UPDATE users SET deactivated_by = ? WHERE id = ?").bind(blocked, s.ownerId).run();
    const key = uuidv7();
    await env.DB.prepare("INSERT INTO idempotency_keys (key, user_id, tool_name, result_json, created_at) VALUES (?, ?, 't', '{}', ?)")
      .bind(key, s.ownerId, msToIso(NOW - 2 * DAY))
      .run();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(runScheduledJobs(env, NOW)).rejects.toThrow("delete_clients");
    expect(await count("users", "id", blocked)).toBe(1);
    expect(await count("users", "id", other)).toBe(0);
    expect(await count("idempotency_keys", "key", key)).toBe(0);
    expect(errors.mock.calls.join()).not.toContain(blocked);

    await env.DB.prepare("UPDATE users SET deactivated_by = NULL WHERE id = ?").bind(s.ownerId).run();
    await runScheduledJobs(env, NOW);
    expect(await count("users", "id", blocked)).toBe(0);
  });
});

describe("期限切れデータの掃除", () => {
  it("Cron から動き、24時間を過ぎた冪等キーと、未使用で期限切れの招待だけを消す", async () => {
    const keys = { old: uuidv7(), fresh: uuidv7() };
    for (const [key, age] of [
      [keys.old, DAY + 1000],
      [keys.fresh, DAY - 60_000],
    ] as const) {
      await env.DB.prepare("INSERT INTO idempotency_keys (key, user_id, tool_name, result_json, created_at) VALUES (?, ?, 't', '{}', ?)")
        .bind(key, s.clientId, msToIso(NOW - age))
        .run();
    }
    const hashes: Record<string, string> = {};
    for (const [name, ago] of [["expired", 8], ["open", 1], ["used", 8]] as const) {
      const invite = await createInviteStatement(
        env.DB,
        { workspaceId: s.workspaceId, providerRole: "staff", displayName: name, assignedProviderId: null, createdBy: s.ownerId },
        NOW - ago * DAY,
      );
      await invite.statement.run();
      hashes[name] = await inviteTokenHash(invite.token);
    }
    await env.DB.prepare("UPDATE invites SET used_at = ?, used_by = ? WHERE token_hash = ?").bind(msToIso(NOW), s.ownerId, hashes.used!).run();

    await worker.scheduled({ scheduledTime: NOW, cron: "0 * * * *", noRetry() {} } as ScheduledController, env);
    expect(await count("idempotency_keys", "key", keys.old)).toBe(0);
    expect(await count("idempotency_keys", "key", keys.fresh)).toBe(1);
    expect(await count("invites", "token_hash", hashes.expired!)).toBe(0);
    expect(await count("invites", "token_hash", hashes.open!)).toBe(1);
    expect(await count("invites", "token_hash", hashes.used!)).toBe(1);
  });
});

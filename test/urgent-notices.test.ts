import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runScheduledJobs } from "../src/cron";
import { uuidv7 } from "../src/lib/ids";
import { msToIso, nowIso } from "../src/lib/time";
import { recordDailyActivity } from "../src/tools/record_daily_activity";
import { queueUrgentNotices, retryUrgentNotices, sendUrgentNotices } from "../src/urgent-notices";
import { addClient, callTool, type Seed, seed } from "./helpers";

const HOUR = 60 * 60 * 1000;
const NOW = Math.floor(Date.now() / 1000) * 1000;

let s: Seed;
let staffId: string;
let send: ReturnType<typeof vi.fn>;
let testEnv: Env;
beforeEach(async () => {
  await env.DB.prepare("DELETE FROM urgent_notices").run();
  s = await seed();
  staffId = await addProvider("staff", "staff@example.com");
  await setEmail(s.ownerId, "owner@example.com");
  await env.DB.prepare("UPDATE client_profiles SET assigned_provider_id = ? WHERE client_id = ?").bind(staffId, s.clientId).run();
  send = vi.fn(async () => ({ messageId: "1" }));
  testEnv = { ...env, ALERT_EMAIL: { send } } as unknown as Env;
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function addProvider(role: "owner" | "staff", email: string | null): Promise<string> {
  const id = uuidv7();
  await env.DB.prepare(
    "INSERT INTO users (id, workspace_id, role, provider_role, idp, idp_sub, display_name, email, created_at, updated_at) VALUES (?, ?, 'provider', ?, 'google', ?, '山本 蓮', ?, ?, ?)",
  )
    .bind(id, s.workspaceId, role, `google-${id}`, email, nowIso(), nowIso())
    .run();
  return id;
}
const setEmail = (id: string, email: string | null) => env.DB.prepare("UPDATE users SET email = ? WHERE id = ?").bind(email, id).run();
const queue = (nowMs = NOW, clientId = s.clientId) =>
  queueUrgentNotices(env.DB, { user_id: clientId, workspace_id: s.workspaceId, role: "client", provider_role: null }, nowMs).run();
const notices = async () =>
  (await env.DB.prepare("SELECT * FROM urgent_notices ORDER BY created_at, recipient_id").all<{ recipient_id: string; sent_at: string | null }>()).results;
const sentTo = () => send.mock.calls.map((c) => (c[0] as { to: string }).to).sort();
const record = (entry: Record<string, unknown>) =>
  callTool("/mcp/client", s.clientId, "record_daily_activity", {
    entries: [{ category: "condition", summary: "右膝に強い痛み", condition_level: "urgent", ...entry }],
  });

describe("要対応の通知（docs/detailed-design.md 17章）", () => {
  it("urgent を記録すると、担当者とオーナーの通知ができ、すぐ送られる", async () => {
    const result = await record({});
    expect(result.isError).toBeFalsy();
    // 応答では通知に触れない（顧客が「担当者に伝わった」と安心して受診を遅らせないため）
    expect(JSON.stringify(result)).not.toContain("メール");
    await vi.waitFor(async () => {
      const rows = await notices();
      expect(rows.map((r) => r.recipient_id).sort()).toEqual([s.ownerId, staffId].sort());
      expect(rows.every((r) => r.sent_at !== null)).toBe(true);
    });
  });

  it("caution・一覧に出ない古い記録・保存されなかった記録では知らせない", async () => {
    await record({ condition_level: "caution" });
    await record({ recorded_at: msToIso(Date.now() - 8 * 24 * HOUR) });
    expect((await record({ metrics: { unknown: 1 } })).isError).toBe(true);
    expect(await notices()).toEqual([]);
  });

  it("体調を記録しない業種では知らせない", async () => {
    await env.DB.prepare("UPDATE workspaces SET domain_type = 'english' WHERE id = ?").bind(s.workspaceId).run();
    expect((await record({ category: "study" })).isError).toBeFalsy();
    expect(await notices()).toEqual([]);
  });

  it("同じ操作の再送では増えない", async () => {
    const props = { user_id: s.clientId, workspace_id: s.workspaceId, role: "client", provider_role: null } as const;
    const args = { entries: [{ category: "condition", summary: "痛み", condition_level: "urgent" as const }], idempotency_key: crypto.randomUUID() };
    await recordDailyActivity(env.DB, props, args, NOW);
    await recordDailyActivity(env.DB, props, args, NOW + 7 * HOUR);
    expect(await notices()).toHaveLength(2);
  });

  it("相手は、その顧客の担当者と店の有効なオーナーだけ。同じ人なら1通", async () => {
    await addProvider("staff", "other-staff@example.com");
    const former = await addProvider("owner", "former@example.com");
    await env.DB.prepare("UPDATE users SET status = 'deactivated' WHERE id = ?").bind(former).run();
    const elsewhere = await seed();
    await setEmail(elsewhere.ownerId, "elsewhere@example.com");
    await queue();
    expect(await sendUrgentNotices(testEnv, NOW)).toBe(2);
    expect(sentTo()).toEqual(["owner@example.com", "staff@example.com"]);

    send.mockClear();
    await queue(NOW, await addClient(s.workspaceId, s.ownerId));
    expect(await sendUrgentNotices(testEnv, NOW)).toBe(1);
    expect(sentTo()).toEqual(["owner@example.com"]);
  });

  it("メールに顧客・症状・店を表す情報を入れず、ほかの宛先も見せない", async () => {
    await queue();
    await sendUrgentNotices(testEnv, NOW);
    for (const [message] of send.mock.calls) {
      expect(Object.keys(message as object).sort()).toEqual(["from", "subject", "text", "to"]);
      expect(typeof (message as { to: unknown }).to).toBe("string");
      const text = JSON.stringify(message);
      for (const secret of ["佐藤", "花子", "テストジム", "膝", s.clientId, s.workspaceId]) expect(text).not.toContain(secret);
    }
  });

  it("同じ顧客は6時間に1通まで。別の顧客の分は知らせる", async () => {
    await queue();
    await queue(NOW + 5 * HOUR);
    expect(await notices()).toHaveLength(2);
    await queue(NOW + 5 * HOUR, await addClient(s.workspaceId, staffId));
    expect(await notices()).toHaveLength(4);
    await queue(NOW + 6 * HOUR);
    expect(await notices()).toHaveLength(6);
  });

  it("失敗した相手だけを送り直し、何人分たまっても1通にまとめる", async () => {
    await queue();
    await queue(NOW, await addClient(s.workspaceId, staffId));
    send.mockImplementation(async ({ to }: { to: string }) => {
      if (to === "staff@example.com") throw new Error("E_INTERNAL");
      return { messageId: "1" };
    });
    await expect(sendUrgentNotices(testEnv, NOW)).rejects.toThrow("E_INTERNAL");
    expect(sentTo()).toEqual(["owner@example.com", "staff@example.com"]);

    send.mockReset();
    expect(await retryUrgentNotices(testEnv, NOW + 60_000)).toBe(1);
    expect(sentTo()).toEqual(["staff@example.com"]);
    expect(await retryUrgentNotices(testEnv, NOW + 2 * HOUR)).toBe(0);
  });

  it("同時に動いても二重に送らず、途中で止まった送信はあとで送り直す", async () => {
    await queue();
    const counts = await Promise.all([sendUrgentNotices(testEnv, NOW), sendUrgentNotices(testEnv, NOW)]);
    expect(counts[0]! + counts[1]!).toBe(2);
    await env.DB.prepare("UPDATE urgent_notices SET sent_at = NULL").run();
    expect(await sendUrgentNotices(testEnv, NOW + 60_000)).toBe(0);
    expect(await sendUrgentNotices(testEnv, NOW + HOUR)).toBe(2);
  });

  it("アドレスが未登録なら、登録されるまで待つ。24時間を過ぎたら送らずに消す", async () => {
    await setEmail(staffId, null);
    await queue();
    expect(await sendUrgentNotices(testEnv, NOW)).toBe(1);
    await setEmail(staffId, "late@example.com");
    expect(await retryUrgentNotices(testEnv, NOW + 23 * HOUR)).toBe(1);

    await env.DB.prepare("UPDATE urgent_notices SET sent_at = NULL, attempted_at = NULL").run();
    expect(await retryUrgentNotices(testEnv, NOW + 24 * HOUR)).toBe(0);
    expect(await notices()).toEqual([]);
  });

  it("差出人が未設定のあいだは送らず、Cron も失敗にしない。設定したら残りを送る", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await env.DB.prepare("DELETE FROM ops_counters").run();
    await queue();
    await runScheduledJobs({ ...testEnv, ALERT_EMAIL_FROM: undefined } as unknown as Env, NOW);
    expect(send).not.toHaveBeenCalled();
    expect(await sendUrgentNotices(testEnv, NOW + HOUR)).toBe(2);
  });

  it("Cron で送れなければ、運営者への通知に理由を書く", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await env.DB.prepare("DELETE FROM ops_alerts").run();
    await queue();
    send.mockImplementation(async ({ to }: { to: string }) => {
      if (to !== "operator@example.com") throw new Error("E_INTERNAL");
      return { messageId: "1" };
    });
    await expect(runScheduledJobs(testEnv, NOW)).rejects.toThrow("send_urgent_notices");
    const operator = send.mock.calls.map((c) => c[0] as { to: string; text: string }).find((m) => m.to === "operator@example.com");
    expect(operator!.text).toContain("メールを送れていません");
  });
});

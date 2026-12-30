import { notifyOperator } from "./alerts";
import { authorizationServer } from "./auth/server";
import { revokeUserGrants } from "./auth/revoke";
import { DELETION_GRACE_MS } from "./data/deactivate-client";
import { IDEMPOTENCY_TTL_MS } from "./lib/idempotency";
import { msToIso } from "./lib/time";
import { retryUrgentNotices } from "./urgent-notices";

/** 1回の実行で削除する顧客の上限。残りは次の回に消す */
const MAX_CLIENTS_PER_RUN = 100;
const PURGE_CURSOR_KEY = "banso-purge-cursor";

/**
 * 定期処理（1時間ごと）。どれかが失敗しても残りは続け、運営者にメールで知らせたうえで、
 * 最後にまとめて例外にして Cron の実行を失敗として残す。
 * 途中で止まっても、次の回に同じ条件でやり直せる。
 */
export async function runScheduledJobs(env: Env, nowMs: number): Promise<void> {
  const jobs: Record<string, () => Promise<number>> = {
    send_urgent_notices: () => retryUrgentNotices(env, nowMs),
    delete_clients: () => deleteExpiredClients(env, nowMs),
    delete_invites: () => deleteExpiredInvites(env.DB, nowMs),
    delete_idempotency_keys: () => deleteIdempotencyKeys(env.DB, nowMs),
    purge_oauth: () => purgeOAuth(env),
  };
  const failed: string[] = [];
  const runJob = async (job: string, run: () => Promise<number>) => {
    const started = Date.now();
    try {
      const count = await run();
      console.log(JSON.stringify({ event: "cron", job, status: "ok", count, duration_ms: Date.now() - started }));
    } catch (error) {
      failed.push(job);
      const errorType = error instanceof Error ? error.name : "unknown";
      console.error(JSON.stringify({ event: "cron", job, status: "exception", error_type: errorType, duration_ms: Date.now() - started }));
    }
  };
  for (const [job, run] of Object.entries(jobs)) await runJob(job, run);
  await runJob("notify_operator", () => notifyOperator(env, nowMs, [...failed]));
  if (failed.length > 0) throw new Error(`cron jobs failed: ${failed.join(", ")}`);
}

/**
 * 退会・契約終了から30日を過ぎた顧客を物理削除する（docs/basic-design.md 6.3）。
 * 記録・目標・伝言・担当・冪等キーは外部キーの CASCADE で消える。受諾した招待は氏名が残るうえ、
 * 参照が残ると users を消せないので、先に消す。
 */
export async function deleteExpiredClients(env: Env, nowMs: number): Promise<number> {
  const cutoff = msToIso(nowMs - DELETION_GRACE_MS);
  const { results } = await env.DB.prepare(
    "SELECT id FROM users WHERE role = 'client' AND status = 'deactivated' AND deactivated_at <= ? ORDER BY deactivated_at LIMIT ?",
  )
    .bind(cutoff, MAX_CLIENTS_PER_RUN)
    .all<{ id: string }>();

  let deleted = 0;
  let firstError: unknown;
  for (const { id } of results) {
    try {
      await revokeUserGrants(env, id);
      // 読んだあとで復旧された顧客を消さないよう、条件は削除と同じ batch の中でも確かめる
      const expired = "role = 'client' AND status = 'deactivated' AND deactivated_at <= ?";
      const [, users] = await env.DB.batch([
        env.DB.prepare(`DELETE FROM invites WHERE used_by = ? AND EXISTS (SELECT 1 FROM users WHERE id = ? AND ${expired})`).bind(id, id, cutoff),
        env.DB.prepare(`DELETE FROM users WHERE id = ? AND ${expired} RETURNING id`).bind(id, cutoff),
      ]);
      deleted += users!.results.length;
    } catch (error) {
      firstError ??= error;
    }
  }
  if (firstError !== undefined) throw firstError;
  return deleted;
}

/** 使われないまま期限が切れた招待を消す（招待した人の氏名を残さない） */
async function deleteExpiredInvites(db: D1Database, nowMs: number): Promise<number> {
  const { meta } = await db
    .prepare("DELETE FROM invites WHERE used_at IS NULL AND expires_at <= ?")
    .bind(msToIso(nowMs))
    .run();
  return meta.changes;
}

async function deleteIdempotencyKeys(db: D1Database, nowMs: number): Promise<number> {
  const { meta } = await db
    .prepare("DELETE FROM idempotency_keys WHERE created_at < ?")
    .bind(msToIso(nowMs - IDEMPOTENCY_TTL_MS))
    .run();
  return meta.changes;
}

/** KV の期限で消えなかった認可情報の掃除。1回に少しずつ進め、続きの位置を KV に置く */
async function purgeOAuth(env: Env): Promise<number> {
  const cursor = (await env.OAUTH_KV.get(PURGE_CURSOR_KEY)) ?? undefined;
  const result = await authorizationServer.purgeExpiredData(env, { cursor });
  if (result.cursor) await env.OAUTH_KV.put(PURGE_CURSOR_KEY, result.cursor);
  else if (cursor) await env.OAUTH_KV.delete(PURGE_CURSOR_KEY);
  return result.grantsPurged + result.tokensPurged;
}

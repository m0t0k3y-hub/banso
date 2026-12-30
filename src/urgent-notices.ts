import { env as workerEnv, waitUntil } from "cloudflare:workers";
import type { ClientProps } from "./auth/props";
import { msToIso } from "./lib/time";

/**
 * 要対応（urgent）の記録があったことを、担当者とオーナーにメールで知らせる（docs/detailed-design.md 17章）。
 * 記録と同じ batch で通知の行を作り、応答のあとにすぐ送る。送れなければ Cron が送り直す。
 * メールには、顧客・症状・店を表す情報を入れない。
 */

const HOUR_MS = 60 * 60 * 1000;
/** 同じ顧客については、相手ごとにこの時間に1通まで */
const REPEAT_MS = 6 * HOUR_MS;
/** この時間を過ぎたら、送り直しをやめて行を消す */
const GIVE_UP_MS = 24 * HOUR_MS;
/** 送信の途中で処理が止まったとみなす時間 */
const LEASE_MS = 5 * 60 * 1000;

/** 通知の行を作る文。相手は店の有効なオーナー全員と担当者で、直近に作った相手は除く */
export function queueUrgentNotices(db: D1Database, props: ClientProps, nowMs: number): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO urgent_notices (client_id, recipient_id, created_at)
       SELECT c.client_id, u.id, ?
         FROM client_profiles c JOIN users u ON u.workspace_id = c.workspace_id
        WHERE c.client_id = ? AND c.workspace_id = ? AND u.role = 'provider' AND u.status = 'active'
          AND (u.provider_role = 'owner' OR u.id = c.assigned_provider_id)
          AND NOT EXISTS (SELECT 1 FROM urgent_notices n
                           WHERE n.client_id = c.client_id AND n.recipient_id = u.id AND n.created_at > ?)`,
    )
    .bind(msToIso(nowMs), props.user_id, props.workspace_id, msToIso(nowMs - REPEAT_MS));
}

/** 応答を待たせずに送る。失敗しても記録には影響させない */
export function sendUrgentNoticesSoon(clientId: string, nowMs: number): void {
  waitUntil(
    sendUrgentNotices(workerEnv, nowMs, clientId).catch((error: unknown) => {
      const errorType = error instanceof Error ? error.name : "unknown";
      console.error(JSON.stringify({ event: "urgent_notice", status: "exception", error_type: errorType }));
    }),
  );
}

/**
 * まだ送っていない通知を送り、送ったメールの数を返す。同じ相手への通知は1通にまとめる。
 * メールアドレスが未登録の相手の行は、登録されるまで（24時間以内）残す。
 */
export async function sendUrgentNotices(env: Env, nowMs: number, clientId: string | null = null): Promise<number> {
  // 差出人のドメインを用意するまでは送らない。行は残るので、24時間以内に設定すれば届く
  if (!env.ALERT_EMAIL_FROM) {
    console.warn(JSON.stringify({ event: "urgent_notice", status: "not_configured" }));
    return 0;
  }
  const now = msToIso(nowMs);
  // 記録の直後の送信と Cron が重なっても二重に送らないよう、先に印を付けた分だけを送る
  const { results } = await env.DB.prepare(
    `UPDATE urgent_notices SET attempted_at = ?1
      WHERE sent_at IS NULL AND created_at > ?2 AND (attempted_at IS NULL OR attempted_at <= ?3)
        AND (?4 IS NULL OR client_id = ?4)
        AND EXISTS (SELECT 1 FROM users u WHERE u.id = recipient_id AND u.status = 'active' AND u.email IS NOT NULL)
      RETURNING client_id, recipient_id, created_at, (SELECT u.email FROM users u WHERE u.id = recipient_id) AS email`,
  )
    .bind(now, msToIso(nowMs - GIVE_UP_MS), msToIso(nowMs - LEASE_MS), clientId)
    .all<{ client_id: string; recipient_id: string; created_at: string; email: string }>();

  const byRecipient = Map.groupBy(results, (r) => r.recipient_id);
  let sent = 0;
  let firstError: unknown;
  for (const rows of byRecipient.values()) {
    const mark = (column: "sent_at" | "attempted_at", value: string | null) =>
      env.DB.batch(
        rows.map((r) =>
          env.DB.prepare(`UPDATE urgent_notices SET ${column} = ? WHERE client_id = ? AND recipient_id = ? AND created_at = ?`).bind(
            value,
            r.client_id,
            r.recipient_id,
            r.created_at,
          ),
        ),
      );
    try {
      await sendMail(env, rows[0]!.email);
    } catch (error) {
      firstError ??= error;
      await mark("attempted_at", null);
      continue;
    }
    await mark("sent_at", now);
    sent += 1;
  }
  if (firstError !== undefined) throw firstError;
  return sent;
}

/** Cron の処理。古い行を消してから、残っている通知を送り直す */
export async function retryUrgentNotices(env: Env, nowMs: number): Promise<number> {
  await env.DB.prepare("DELETE FROM urgent_notices WHERE created_at <= ?").bind(msToIso(nowMs - GIVE_UP_MS)).run();
  return sendUrgentNotices(env, nowMs);
}

async function sendMail(env: Env, to: string): Promise<void> {
  await env.ALERT_EMAIL.send({
    from: env.ALERT_EMAIL_FROM,
    to,
    subject: "[Banso] 要対応の記録があります",
    text: [
      "お客さまの記録に「要対応」のものがあります。",
      "ふだん使っているAIアプリで「顧客の状況を見せて」と頼み、一覧の上から確認してください。",
      `同じお客さまについては、続けて記録があっても${REPEAT_MS / HOUR_MS}時間はお知らせしません。このメールに返信しても、お客さまには届きません。`,
    ].join("\n\n"),
  });
}

import { type CounterKind, hourOf } from "./lib/monitor";
import { msToIso } from "./lib/time";

const HOUR_MS = 60 * 60 * 1000;
/** 同じ種類の通知は、前回からこの時間が過ぎるまで送らない */
const REPEAT_MS = 6 * HOUR_MS;
const COUNTER_TTL_MS = 7 * 24 * HOUR_MS;

/** 1時間の件数がこの値以上なら通知する。エラーは件数と割合の両方を満たしたとき */
const ERROR_MIN = 5;
const ERROR_RATE = 0.05;
const AUTH_FAILURE_MIN = 100;

interface Alert {
  kind: "cron" | "error" | "auth_failure";
  text: string;
}

/**
 * Cron の失敗と、直前の1時間の件数を調べ、異常があれば運営者にメールで知らせる（docs/basic-design.md 6.7）。
 * メールに書くのは処理名と件数だけ。利用者や店を表す情報は入れない。送れなければ例外にする。
 */
export async function notifyOperator(env: Env, nowMs: number, failedJobs: string[]): Promise<number> {
  const alerts: Alert[] = [];
  if (failedJobs.length > 0) {
    const late = failedJobs.includes("delete_clients") ? "\n退会から30日を過ぎた顧客の削除が遅れています。早めに確認してください。" : "";
    const unsent = failedJobs.includes("send_urgent_notices") ? "\n「要対応」を事業者に知らせるメールを送れていません。早めに確認してください。" : "";
    alerts.push({ kind: "cron", text: `定期処理が失敗しました: ${failedJobs.join(", ")}\n次の回（1時間後）に自動でやり直します。${late}${unsent}` });
  }

  // D1 の障害こそ知らせたいので、D1 を読めなくても Cron の失敗は送る
  let dbError: unknown;
  let due = alerts;
  try {
    alerts.push(...(await counterAlerts(env.DB, nowMs)));
    due = await withoutRecent(env.DB, alerts, nowMs);
  } catch (error) {
    dbError = error;
    due = alerts;
  }

  if (due.length > 0) {
    await send(env, due);
    if (dbError === undefined) await markSent(env.DB, due, nowMs);
  }
  if (dbError !== undefined) throw dbError;
  await env.DB.prepare("DELETE FROM ops_counters WHERE hour < ?").bind(hourOf(msToIso(nowMs - COUNTER_TTL_MS))).run();
  return due.length;
}

async function counterAlerts(db: D1Database, nowMs: number): Promise<Alert[]> {
  const { results } = await db
    .prepare("SELECT kind, count FROM ops_counters WHERE hour = ?")
    .bind(hourOf(msToIso(nowMs - HOUR_MS)))
    .all<{ kind: CounterKind; count: number }>();
  const n = (kind: CounterKind) => results.find((r) => r.kind === kind)?.count ?? 0;

  const alerts: Alert[] = [];
  const errors = n("error");
  if (errors >= ERROR_MIN && errors >= n("tool_call") * ERROR_RATE) {
    alerts.push({ kind: "error", text: `直前の1時間に、サーバーのエラーが ${errors} 件ありました（ツールの呼び出しは ${n("tool_call")} 件）。` });
  }
  if (n("auth_failure") >= AUTH_FAILURE_MIN) {
    alerts.push({
      kind: "auth_failure",
      text: `直前の1時間に、認証の失敗が ${n("auth_failure")} 件以上ありました。不正なアクセスか、ログインの不具合の可能性があります。`,
    });
  }
  return alerts;
}

async function withoutRecent(db: D1Database, alerts: Alert[], nowMs: number): Promise<Alert[]> {
  if (alerts.length === 0) return [];
  const { results } = await db
    .prepare("SELECT kind FROM ops_alerts WHERE sent_at > ?")
    .bind(msToIso(nowMs - REPEAT_MS))
    .all<{ kind: string }>();
  return alerts.filter((alert) => !results.some((r) => r.kind === alert.kind));
}

async function markSent(db: D1Database, alerts: Alert[], nowMs: number): Promise<void> {
  await db.batch(
    alerts.map(({ kind }) =>
      db
        .prepare("INSERT INTO ops_alerts (kind, sent_at) VALUES (?, ?) ON CONFLICT (kind) DO UPDATE SET sent_at = excluded.sent_at")
        .bind(kind, msToIso(nowMs)),
    ),
  );
}

async function send(env: Env, alerts: Alert[]): Promise<void> {
  if (!env.ALERT_EMAIL_FROM || !env.ALERT_EMAIL_TO) throw new Error("ALERT_EMAIL_FROM and ALERT_EMAIL_TO are not set");
  await env.ALERT_EMAIL.send({
    from: env.ALERT_EMAIL_FROM,
    to: env.ALERT_EMAIL_TO,
    subject: `[Banso] 確認が必要です（${alerts.length}件）`,
    text: [
      ...alerts.map((alert) => `■ ${alert.text}`),
      `サーバー: ${env.PUBLIC_ORIGIN}`,
      `詳しくは Cloudflare の Workers Logs を見てください。同じ種類の通知は、続いていても${REPEAT_MS / HOUR_MS}時間は送りません。`,
    ].join("\n\n"),
  });
}

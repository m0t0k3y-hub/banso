import { importKey } from "./confirm-token";
import { msToIso } from "./time";

/**
 * スタンプの登録画面を開くリンクの署名（docs/detailed-design.md 14章）。
 * `<有効期限のUNIX秒>.<事業者のID>.<署名>`。10分のあいだ、その事業者としてスタンプの登録と削除だけができる。
 * 鍵は confirm_token と同じで、署名の対象の先頭を変えて使い回しを防ぐ。
 */
const TTL_SEC = 10 * 60;

export async function issueStampLinkToken(secret: string, userId: string, nowMs: number) {
  const exp = Math.floor(nowMs / 1000) + TTL_SEC;
  const signature = await crypto.subtle.sign("HMAC", await importKey(secret), signedBytes(userId, exp));
  const hex = Array.from(new Uint8Array(signature), (b) => b.toString(16).padStart(2, "0")).join("");
  return { token: `${exp}.${userId}.${hex}`, expires_at: msToIso(exp * 1000) };
}

/** 有効なら事業者のID。権限（有効な事業者か）は呼び出し側が D1 で確かめる */
export async function verifyStampLinkToken(secret: string, token: string, nowMs: number): Promise<string | null> {
  const m = /^(\d{1,12})\.([0-9a-f-]{36})\.([0-9a-f]{64})$/.exec(token);
  if (!m) return null;
  const [, exp, userId, hex] = m as unknown as [string, string, string, string];
  if (Number(exp) * 1000 <= nowMs) return null;
  const signature = Uint8Array.from(hex.match(/../g)!, (h) => Number.parseInt(h, 16));
  const ok = await crypto.subtle.verify("HMAC", await importKey(secret), signature, signedBytes(userId, Number(exp)));
  return ok ? userId : null;
}

const signedBytes = (userId: string, exp: number) => new TextEncoder().encode(["stamp-link-v1", userId, String(exp)].join("\u0000"));

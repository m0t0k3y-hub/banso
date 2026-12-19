import { sha256Hex } from "../lib/idempotency";
import { base64url, randomToken } from "./idp";

/**
 * 画面をまたぐ途中状態（招待のログイン待ち・同意待ち）を KV に10分だけ置く。
 * MCP クライアントからの認可にはライブラリの beginConsent / beginUpstream を使う。
 * これは認可リクエストが無い招待と、ログイン後の同意画面のための同じ仕組み。
 *
 * - handle（URL やフォームに載る値）だけでは使えず、開始したブラウザの Cookie も要る。
 * - 1回使うと消える。
 * - KV のキーは handle のハッシュ、値は handle から作る鍵で暗号化する（KV だけ見ても氏名などは読めない）。
 */
const TTL_SEC = 10 * 60;

export class TransactionError extends Error {
  override name = "TransactionError";
}

export async function beginTransaction(env: Env, kind: string, data: unknown): Promise<{ handle: string; cookie: string }> {
  const handle = randomToken();
  const binding = randomToken();
  const hash = await sha256Hex(handle);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify({ kind, bindingHash: await sha256Hex(binding), data }));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await sealingKey(handle), plain);
  await env.OAUTH_KV.put(kvKey(hash), `${base64url(iv)}.${base64url(new Uint8Array(sealed))}`, { expirationTtl: TTL_SEC });
  return {
    handle,
    cookie: `${cookieName(hash)}=${binding}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${TTL_SEC}`,
  };
}

/** 取り出して消す。期限切れ・使用済み・別のブラウザ・種類違いは TransactionError */
export async function finishTransaction<T>(env: Env, request: Request, kind: string, handle: string): Promise<T> {
  const hash = await sha256Hex(handle);
  const binding = readCookie(request, cookieName(hash));
  const stored = binding ? await env.OAUTH_KV.get(kvKey(hash)) : null;
  if (!binding || !stored) throw new TransactionError();
  const [iv, sealed] = stored.split(".").map(fromBase64url) as [Uint8Array, Uint8Array];
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await sealingKey(handle), sealed);
  const record = JSON.parse(new TextDecoder().decode(plain)) as { kind: string; bindingHash: string; data: T };
  if (record.kind !== kind || record.bindingHash !== (await sha256Hex(binding))) throw new TransactionError();
  await env.OAUTH_KV.delete(kvKey(hash));
  return record.data;
}

const kvKey = (hash: string) => `banso-transaction:${hash}`;
const cookieName = (hash: string) => `__Host-banso-${hash.slice(0, 16)}`;

async function sealingKey(handle: string): Promise<CryptoKey> {
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`banso-transaction-key:${handle}`));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const [key, value] = part.trim().split("=");
    if (key === name && value) return value;
  }
  return null;
}

function fromBase64url(value: string): Uint8Array {
  return Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
}

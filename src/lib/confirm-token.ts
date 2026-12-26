import { canonicalJson, sha256Hex } from "./idempotency";
import { msToIso } from "./time";
import { toolError } from "./tool-result";

/**
 * 2段階確認の confirm_token（docs/basic-design.md 4.3.6）。
 *
 * `<有効期限のUNIX秒>.<署名>` の形。署名の対象は user_id・ツール名・正規化した引数のハッシュ・有効期限。
 * 有効期限以外は検証時に手元の値から組み立て直せるので、トークンには載せない（ID を外に出さない）。
 * D1 には保存しない。
 */
const TTL_SEC = 10 * 60;
const MIN_SECRET_LENGTH = 32;

export interface ConfirmScope {
  userId: string;
  toolName: string;
  /** ツールの引数。confirm_token と idempotency_key は署名の対象から除く */
  args: Record<string, unknown>;
}

export async function issueConfirmToken(
  secret: string,
  scope: ConfirmScope,
  nowMs: number,
): Promise<{ confirm_token: string; expires_at: string }> {
  const exp = Math.floor(nowMs / 1000) + TTL_SEC;
  const signature = await crypto.subtle.sign("HMAC", await importKey(secret), await signedBytes(scope, exp));
  const hex = Array.from(new Uint8Array(signature), (b) => b.toString(16).padStart(2, "0")).join("");
  return { confirm_token: `${exp}.${hex}`, expires_at: msToIso(exp * 1000) };
}

export async function verifyConfirmToken(
  secret: string,
  scope: ConfirmScope,
  token: string,
  nowMs: number,
): Promise<boolean> {
  const m = /^(\d{1,12})\.([0-9a-f]{64})$/.exec(token);
  if (!m) return false;
  const exp = Number(m[1]);
  if (exp * 1000 <= nowMs) return false;
  const signature = Uint8Array.from(m[2]!.match(/../g)!, (h) => Number.parseInt(h, 16));
  return crypto.subtle.verify("HMAC", await importKey(secret), signature, await signedBytes(scope, exp));
}

export function confirmInvalid() {
  return toolError({
    code: "CONFIRM_INVALID",
    message: "確認の有効期限が切れたか、確認した内容と違うため、実行しませんでした。",
    fixHint:
      "confirm_token を付けずにもう一度呼び、新しい preview を利用者に見せて同意を得てください。2回目は、1回目と同じ引数に confirm_token を足して呼びます。",
    fields: ["confirm_token"],
  });
}

export async function importKey(secret: string): Promise<CryptoKey> {
  // 鍵の設定漏れのまま、推測できる鍵で署名しない
  if (!secret || secret.length < MIN_SECRET_LENGTH) throw new Error("CONFIRM_TOKEN_SECRET is missing or too short");
  return crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

async function signedBytes(scope: ConfirmScope, exp: number): Promise<Uint8Array> {
  const { confirm_token: _token, idempotency_key: _key, ...args } = scope.args;
  const argsHash = await sha256Hex(canonicalJson(args));
  return new TextEncoder().encode(["confirm-v1", scope.userId, scope.toolName, argsHash, String(exp)].join("\u0000"));
}

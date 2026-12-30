import { z } from "zod";

/**
 * 上流の本人確認（OpenID Connect、docs/basic-design.md 4.4.1）。顧客は LINE、事業者は Google。
 * 使うのは sub と表示名、事業者のメールアドレス（要対応の通知用）だけで、上流のアクセストークンは保存しない。
 */
export type IdpName = "line" | "google";

export interface IdpIdentity {
  sub: string;
  /** IdP 側の表示名。users.idp_display_name に参考として残すだけ */
  name: string | null;
  /** Google の確認済みのメールアドレス。LINE では取得しない */
  email: string | null;
}

/** 上流とのやり取りの失敗。kind はログに出してよい種別だけにする。 */
export class IdpError extends Error {
  override name = "IdpError";
  constructor(readonly kind: "token_request_failed" | "invalid_id_token") {
    super(kind);
  }
}

/** 認可リダイレクトからコールバックまで、サーバー側（KV）で持つ値 */
export interface IdpChallenge {
  verifier: string;
  nonce: string;
}

const PROVIDERS = {
  line: {
    label: "LINE",
    scope: "openid profile",
    authorizeUrl: "https://access.line.me/oauth2/v2.1/authorize",
    tokenUrl: "https://api.line.me/oauth2/v2.1/token",
    issuers: ["https://access.line.me"],
    credentials: (env: Env) => ({ id: env.LINE_CHANNEL_ID, secret: env.LINE_CHANNEL_SECRET }),
    extra: {} as Record<string, string>,
  },
  google: {
    label: "Google",
    scope: "openid profile email",
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    issuers: ["https://accounts.google.com", "accounts.google.com"],
    credentials: (env: Env) => ({ id: env.GOOGLE_CLIENT_ID, secret: env.GOOGLE_CLIENT_SECRET }),
    // 店の共用端末で別の Google アカウントのまま進まないよう、毎回選ばせる
    extra: { prompt: "select_account" } as Record<string, string>,
  },
};

export const idpLabel = (idp: IdpName) => PROVIDERS[idp].label;
export const callbackPath = (idp: IdpName) => `/callback/${idp}`;

export function newChallenge(): IdpChallenge {
  return { verifier: randomToken(), nonce: randomToken() };
}

export async function idpAuthorizeUrl(
  env: Env,
  origin: string,
  idp: IdpName,
  state: string,
  challenge: IdpChallenge,
): Promise<string> {
  const { id } = requireCredentials(env, idp);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(challenge.verifier));
  const url = new URL(PROVIDERS[idp].authorizeUrl);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: id,
    redirect_uri: origin + callbackPath(idp),
    scope: PROVIDERS[idp].scope,
    state,
    nonce: challenge.nonce,
    code_challenge: base64url(new Uint8Array(digest)),
    code_challenge_method: "S256",
    ...PROVIDERS[idp].extra,
  }).toString();
  return url.href;
}

const idTokenClaims = z.object({
  iss: z.string(),
  aud: z.union([z.string(), z.array(z.string())]),
  exp: z.number(),
  nonce: z.string(),
  sub: z.string().min(1).max(255),
  name: z.string().optional(),
  email: z.string().max(254).optional(),
  email_verified: z.boolean().optional(),
});

/** 認可コードを ID トークンに換え、本人の sub・表示名・メールアドレス（Google だけ）を返す */
export async function exchangeIdpCode(
  env: Env,
  origin: string,
  idp: IdpName,
  code: string,
  challenge: IdpChallenge,
): Promise<IdpIdentity> {
  const { id, secret } = requireCredentials(env, idp);
  let idToken: unknown;
  try {
    const res = await fetch(PROVIDERS[idp].tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: origin + callbackPath(idp),
        client_id: id,
        client_secret: secret,
        code_verifier: challenge.verifier,
      }).toString(),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new IdpError("token_request_failed");
    idToken = ((await res.json()) as { id_token?: unknown }).id_token;
  } catch {
    throw new IdpError("token_request_failed");
  }
  return verifyIdToken(idToken, idp, id, challenge.nonce);
}

/**
 * ID トークンは IdP のトークンエンドポイントから TLS で直接受け取るので、署名の検証は省ける
 * （OpenID Connect Core 3.1.3.7 の6）。ブラウザなど他の経路で受け取った ID トークンには使わないこと。
 */
function verifyIdToken(idToken: unknown, idp: IdpName, clientId: string, nonce: string): IdpIdentity {
  let payload: unknown;
  try {
    const part = (idToken as string).split(".")[1]!;
    const bytes = Uint8Array.from(atob(part.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    payload = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new IdpError("invalid_id_token");
  }
  const parsed = idTokenClaims.safeParse(payload);
  if (!parsed.success) throw new IdpError("invalid_id_token");
  const claims = parsed.data;
  const audienceOk = Array.isArray(claims.aud)
    ? claims.aud.length === 1 && claims.aud[0] === clientId
    : claims.aud === clientId;
  if (
    !PROVIDERS[idp].issuers.includes(claims.iss) ||
    !audienceOk ||
    claims.exp * 1000 <= Date.now() ||
    claims.nonce !== nonce
  ) {
    throw new IdpError("invalid_id_token");
  }
  return {
    sub: claims.sub,
    name: claims.name?.slice(0, 100) ?? null,
    email: idp === "google" && claims.email_verified ? (claims.email ?? null) : null,
  };
}

function requireCredentials(env: Env, idp: IdpName): { id: string; secret: string } {
  const credentials = PROVIDERS[idp].credentials(env);
  if (!credentials.id || !credentials.secret) throw new Error(`${idp} login credentials are not configured`);
  return credentials;
}

export function randomToken(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

export function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

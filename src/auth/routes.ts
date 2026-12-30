import {
  AuthorizationError,
  type AuthRequest,
  authorizationErrorRedirect,
  CimdFetchError,
} from "@cloudflare/workers-oauth-provider";
import { type Context, Hono } from "hono";
import { acceptInvite, findOpenInvite, inviteTokenHash } from "../data/invites";
import { deletionScheduledMs } from "../data/deactivate-client";
import { type AuthUser, findRegistration, findUserById, findUserByIdp, recordConsent, type Registration, saveProviderEmail, toAuthProps } from "../data/users";
import { tracksCondition } from "../domains";
import { addDays, localDate } from "../lib/time";
import { consentOf } from "./consent";
import {
  exchangeIdpCode,
  IdpError,
  type IdpChallenge,
  type IdpIdentity,
  type IdpName,
  idpAuthorizeUrl,
  newChallenge,
} from "./idp";
import { connectPage, consentPage, invitePage, messagePage, otherShopPage, registeredPage } from "./pages";
import { authorizationServer, IDP_OF_ROLE, ORIGIN, RESOURCES, roleOfResource, SCOPES_SUPPORTED } from "./server";
import { beginTransaction, finishTransaction, TransactionError } from "./transaction";

/**
 * 認可と招待受諾の画面（docs/basic-design.md 4.4・6.3）。
 *
 * - 認可: /authorize（接続の許可）→ IdP → /callback/:idp →（同意文が古ければ /consent）→ AIアプリへ戻る
 * - 招待: /invite/:token → IdP → /callback/:idp →（顧客は /consent）→ 登録完了
 *
 * IdP に登録するコールバック URL を1つで済ませるため、招待の state には接頭辞を付けて見分ける。
 */
export const authRoutes = new Hono<{ Bindings: Env }>();

type C = Context<{ Bindings: Env }>;
const INVITE_STATE_PREFIX = "invite.";

/** 招待のログイン待ち */
type InviteLogin = IdpChallenge & { tokenHash: string; idp: IdpName };
/** 同意待ち。招待（まだアカウントが無い）か、改訂後の再同意（認可の途中） */
type PendingConsent =
  | { type: "invite"; tokenHash: string; identity: IdpIdentity }
  | { type: "reconsent"; userId: string; request: AuthRequest };

// --- 認可 ---

authRoutes.get("/authorize", async (c) => {
  const oauth = authorizationServer.getOAuthApi(c.env);
  const request = await oauth.parseAuthRequest(c.req.raw);
  const role = requireRole(request);
  const app = await oauth.describeConsent(request);
  const consent = await oauth.beginConsent(request);
  return connectPage(role, IDP_OF_ROLE[role], app, consent.handle, consent.headers);
});

authRoutes.post("/authorize", async (c) => {
  const oauth = authorizationServer.getOAuthApi(c.env);
  const form = await readForm(c);
  if (form.decision !== "approve") {
    const denied = await oauth.denyConsent(c.req.raw, form.handle);
    return new Response(null, { status: 302, headers: denied.headers });
  }
  const approved = await oauth.approveConsent(c.req.raw, form.handle);
  const idp = IDP_OF_ROLE[requireRole(approved.request)];
  const challenge = newChallenge();
  const { state, headers } = await oauth.beginUpstream(approved.request, { data: challenge, headers: approved.headers });
  return redirect(await idpAuthorizeUrl(c.env, ORIGIN, idp, state, challenge), headers);
});

// --- IdP からの戻り ---

for (const idp of ["line", "google"] as const) {
  authRoutes.get(`/callback/${idp}`, async (c) => {
    const state = c.req.query("state") ?? "";
    return state.startsWith(INVITE_STATE_PREFIX)
      ? inviteCallback(c, idp, state.slice(INVITE_STATE_PREFIX.length))
      : authorizeCallback(c, idp);
  });
}

async function authorizeCallback(c: C, idp: IdpName): Promise<Response> {
  const oauth = authorizationServer.getOAuthApi(c.env);
  const { request, data, headers } = await oauth.finishUpstream<IdpChallenge>(c.req.raw);
  const role = requireRole(request);
  if (IDP_OF_ROLE[role] !== idp) throw new TransactionError();

  const code = c.req.query("code");
  if (!code) {
    logAuth("authorize", "idp_denied");
    return redirect(authorizationErrorRedirect(request, "access_denied"), headers);
  }
  const identity = await exchangeIdpCode(c.env, ORIGIN, idp, code, data);
  const user = await findUserByIdp(c.env.DB, idp, identity.sub);

  if (!user || user.role !== role) {
    logAuth("authorize", "not_registered");
    return messagePage("アカウントが見つかりません", "お店から届いた招待リンクを開いて、先に登録してください。", {
      status: 403,
      headers,
    });
  }
  if (user.status !== "active") return inactivePage(user, headers);

  if (user.role === "provider" && identity.email) {
    const { domain_type } = await requireRegistration(c.env.DB, user.id);
    if (tracksCondition(domain_type)) await saveProviderEmail(c.env.DB, user.id, identity.email);
  }
  if (user.role === "client" && user.consent_version !== (await requireRegistration(c.env.DB, user.id)).consent.version) {
    return askConsent(c.env, { type: "reconsent", userId: user.id, request }, headers);
  }
  return completeAuthorization(c.env, request, user, headers);
}

async function completeAuthorization(env: Env, request: AuthRequest, user: AuthUser, headers: Headers) {
  const { redirectTo } = await authorizationServer.getOAuthApi(env).completeAuthorization({
    request,
    userId: user.id,
    metadata: {},
    scope: request.scope.filter((scope) => SCOPES_SUPPORTED.includes(scope)),
    props: toAuthProps(user),
  });
  logAuth("authorize", "ok");
  return redirect(redirectTo, headers);
}

// --- 招待 ---

/** 表示だけ。チャットアプリのリンクプレビューが開いても、招待は使われない。 */
authRoutes.get("/invite/:token", async (c) => {
  const token = c.req.param("token");
  const invite = await findOpenInvite(c.env.DB, await inviteTokenHash(token));
  return invite ? invitePage(invite, token, IDP_OF_ROLE[invite.role]) : inviteUnavailablePage();
});

authRoutes.post("/invite/:token", async (c) => {
  // 他のサイトから勝手に送信させて、意図しない店に登録させない
  if (c.req.header("Origin") !== ORIGIN) throw new TransactionError();
  const tokenHash = await inviteTokenHash(c.req.param("token"));
  const invite = await findOpenInvite(c.env.DB, tokenHash);
  if (!invite) return inviteUnavailablePage();
  const idp = IDP_OF_ROLE[invite.role];
  const challenge = newChallenge();
  const { handle, cookie } = await beginTransaction(c.env, "invite-login", { ...challenge, tokenHash, idp } satisfies InviteLogin);
  const url = await idpAuthorizeUrl(c.env, ORIGIN, idp, INVITE_STATE_PREFIX + handle, challenge);
  return redirect(url, new Headers({ "Set-Cookie": cookie }));
});

async function inviteCallback(c: C, idp: IdpName, handle: string): Promise<Response> {
  const login = await finishTransaction<InviteLogin>(c.env, c.req.raw, "invite-login", handle);
  if (login.idp !== idp) throw new TransactionError();
  const code = c.req.query("code");
  if (!code) {
    logAuth("invite", "idp_denied");
    return messagePage("ログインを中止しました", "登録するには、招待リンクをもう一度開いてください。", { status: 400 });
  }
  const identity = await exchangeIdpCode(c.env, ORIGIN, idp, code, login);

  const existing = await findUserByIdp(c.env.DB, idp, identity.sub);
  if (existing) return alreadyRegisteredPage(c.env.DB, existing, login.tokenHash);
  if (idp === "line") {
    return askConsent(c.env, { type: "invite", tokenHash: login.tokenHash, identity });
  }
  return register(c.env, idp, login.tokenHash, identity, null);
}

async function register(env: Env, idp: IdpName, tokenHash: string, identity: IdpIdentity, consentVersion: string | null) {
  // 使ったあとの招待は引けないので、店の名前は先に取る
  const invite = await findOpenInvite(env.DB, tokenHash);
  // メールアドレスは要対応の通知にだけ使うので、体調を記録しない業種では保存しない
  const email = invite && tracksCondition(invite.domain_type) ? identity.email : null;
  const result = await acceptInvite(env.DB, { tokenHash, idp, identity: { ...identity, email }, consentVersion });
  logAuth("invite", result);
  if (!invite || result === "invite_unavailable") return inviteUnavailablePage();
  if (result === "already_registered") {
    const existing = await findUserByIdp(env.DB, idp, identity.sub);
    if (!existing) throw new Error("idp_sub conflict without a matching user");
    return alreadyRegisteredPage(env.DB, existing, tokenHash);
  }
  return registeredPage(invite.workspace_name, idp === "line" ? RESOURCES.client : RESOURCES.provider, new Headers());
}

// --- 記録の取り扱いの同意 ---

async function requireRegistration(db: D1Database, userId: string) {
  const registration = await findRegistration(db, userId);
  if (!registration) throw new TransactionError();
  return { ...registration, consent: consentOf(registration.domain_type) };
}

async function askConsent(env: Env, pending: PendingConsent, headers = new Headers()): Promise<Response> {
  const shop =
    pending.type === "invite" ? await findOpenInvite(env.DB, pending.tokenHash) : await findRegistration(env.DB, pending.userId);
  if (!shop) return inviteUnavailablePage();
  const { handle, cookie } = await beginTransaction(env, "consent", pending);
  headers.append("Set-Cookie", cookie);
  return consentPage(consentOf(shop.domain_type), handle, shop.workspace_name, pending.type === "reconsent", headers);
}

authRoutes.post("/consent", async (c) => {
  const form = await readForm(c);
  const pending = await finishTransaction<PendingConsent>(c.env, c.req.raw, "consent", form.handle);
  const agreed = form.decision === "approve";

  if (pending.type === "invite") {
    if (agreed) {
      const invite = await findOpenInvite(c.env.DB, pending.tokenHash);
      if (!invite) return inviteUnavailablePage();
      return register(c.env, "line", pending.tokenHash, pending.identity, consentOf(invite.domain_type).version);
    }
    logAuth("invite", "consent_denied");
    return messagePage(
      "登録していません",
      "同意がなかったため、アカウントは作っていません。気が変わったら、招待リンクをもう一度開いてください。",
    );
  }

  if (!agreed) {
    logAuth("authorize", "consent_denied");
    return redirect(authorizationErrorRedirect(pending.request, "access_denied"));
  }
  const user = await findUserById(c.env.DB, pending.userId);
  if (!user) throw new TransactionError();
  if (user.status !== "active") return inactivePage(user);
  await recordConsent(c.env.DB, user.id, (await requireRegistration(c.env.DB, user.id)).consent.version);
  return completeAuthorization(c.env, pending.request, user, new Headers());
});

// --- 共通 ---

authRoutes.onError((error) => {
  if (error instanceof AuthorizationError && error.redirectTo) return redirect(error.redirectTo);
  if (error instanceof AuthorizationError || error instanceof TransactionError) {
    logAuth("flow", "invalid_request");
    return messagePage(
      "手続きを続けられませんでした",
      "時間が経ったか、別のブラウザで開かれたか、すでに終わった手続きです。AIアプリの接続、または招待リンクから、もう一度始めてください。",
      { status: 400 },
    );
  }
  if (error instanceof CimdFetchError) {
    logAuth("flow", "client_metadata_unavailable");
    return messagePage("アプリを確認できませんでした", "時間をおいて、AIアプリからもう一度接続してください。", { status: 400 });
  }
  if (error instanceof IdpError) {
    logAuth("flow", error.kind);
    return messagePage("ログインを確認できませんでした", "時間をおいて、最初からもう一度お試しください。", { status: 502 });
  }
  // 例外の本文には利用者の情報が入りうるので、種別だけを残す
  console.error(JSON.stringify({ event: "auth", step: "flow", status: "exception", error_type: error.name }));
  return messagePage("エラーが発生しました", "時間をおいて、もう一度お試しください。", { status: 500 });
});

function requireRole(request: AuthRequest) {
  const role = roleOfResource(request.resource);
  if (!role) throw new AuthorizationError("invalid_target", { description: "Unknown resource" });
  return role;
}

async function readForm(c: C): Promise<{ handle: string; decision: string }> {
  const form = await c.req.formData();
  return { handle: String(form.get("handle") ?? ""), decision: String(form.get("decision") ?? "") };
}

function redirect(location: string, headers = new Headers()): Response {
  headers.set("Location", location);
  headers.set("Cache-Control", "no-store");
  return new Response(null, { status: 302, headers });
}

function inactivePage(user: AuthUser, headers = new Headers()): Response {
  logAuth("authorize", "deactivated");
  // 文面は docs/detailed-design.md 4.12
  return user.role === "client"
    ? messagePage("契約が終了しています", "お店にお問い合わせください。", { status: 403, headers })
    : messagePage("このアカウントは使えません", "お店のオーナーにお問い合わせください。", { status: 403, headers });
}

async function alreadyRegisteredPage(db: D1Database, user: AuthUser, tokenHash: string): Promise<Response> {
  const invite = await findOpenInvite(db, tokenHash);
  if (!invite) return inviteUnavailablePage();
  if (invite.workspace_id !== user.workspace_id) {
    const registration = await findRegistration(db, user.id);
    if (!registration) throw new TransactionError();
    logAuth("invite", "registered_elsewhere");
    return otherShopPage(IDP_OF_ROLE[user.role], {
      invitedTo: invite.workspace_name,
      registeredAt: registration.workspace_name,
      active: user.status === "active",
      availableFrom: availableFrom(user, registration),
    });
  }
  if (user.status !== "active") return inactivePage(user);
  return messagePage(
    "すでに登録されています",
    `このアカウントは登録済みです。AIアプリに次のURLを追加して接続してください: ${RESOURCES[user.role]}`,
    { status: 409 },
  );
}

/** 退会・契約終了した顧客の登録が消えて、同じアカウントを使えるようになる日。削除は1時間ごとなので翌日とする。事業者の登録は消えない */
function availableFrom(user: AuthUser, registration: Registration): string | null {
  if (user.role !== "client" || user.status === "active" || !registration.deactivated_at) return null;
  const deletedOn = localDate(deletionScheduledMs(Date.parse(registration.deactivated_at)), registration.timezone);
  const [year, month, day] = addDays(deletedOn, 1).split("-").map(Number);
  return `${year}年${month}月${day}日`;
}

function inviteUnavailablePage(): Response {
  return messagePage(
    "この招待は使えません",
    "期限が切れたか、すでに使われた招待です。お店に、新しい招待リンクを頼んでください。",
    { status: 410 },
  );
}

/** 記録するのは段階と結果の種別だけ（docs/basic-design.md 6.7） */
function logAuth(step: "authorize" | "invite" | "flow", status: string): void {
  console.log(JSON.stringify({ event: "auth", step, status }));
}

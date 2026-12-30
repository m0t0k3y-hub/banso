import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { consentOf } from "../src/auth/consent";
import { revokeUserGrants } from "../src/auth/revoke";
import { authorizationServer } from "../src/auth/server";
import { inviteTokenHash } from "../src/data/invites";
import { msToIso, nowIso } from "../src/lib/time";
import { accessToken, exchangeCode, grantCode, mcpModern, postToken, randomIp, type Seed, s256, seed } from "./helpers";

const ORIGIN = "http://localhost";
const APP_REDIRECT = "https://ai.example/callback";
const VERIFIER = "oauth-test-verifier-oauth-test-verifier-oauth";
const DAY = 24 * 60 * 60 * 1000;

/** Cookie を持ち回るブラウザ役 */
class Browser {
  readonly cookies = new Map<string, string>();
  readonly ip = randomIp();

  async send(url: string, init: { form?: Record<string, string>; headers?: Record<string, string> } = {}) {
    const headers: Record<string, string> = { Host: "localhost", "CF-Connecting-IP": this.ip, ...init.headers };
    if (this.cookies.size) headers.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    if (init.form) {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      headers.Origin ??= ORIGIN;
    }
    const res = await exports.default.fetch(
      new Request(new URL(url, ORIGIN), {
        method: init.form ? "POST" : "GET",
        headers,
        redirect: "manual",
        ...(init.form ? { body: new URLSearchParams(init.form).toString() } : {}),
      }),
    );
    for (const cookie of res.headers.getSetCookie()) {
      const [pair] = cookie.split(";") as [string];
      const [name, value] = pair.split("=") as [string, string];
      if (!value || /Max-Age=0/i.test(cookie)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return { status: res.status, headers: res.headers, location: res.headers.get("Location"), body: await res.text() };
  }
}

type Claims = Record<string, unknown>;

/** IdP のトークンエンドポイントだけを差し替える。送られた内容を記録する */
function mockIdp(sub: string, overrides: Claims = {}) {
  const requests: { url: string; body: URLSearchParams }[] = [];
  let nonce = "";
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    requests.push({ url, body: new URLSearchParams(String(init?.body)) });
    const line = url === "https://api.line.me/oauth2/v2.1/token";
    if (!line && url !== "https://oauth2.googleapis.com/token") throw new Error(`unexpected fetch: ${url}`);
    const claims = {
      iss: line ? "https://access.line.me" : "https://accounts.google.com",
      aud: line ? "test-line-id" : "test-google-id",
      exp: Math.floor(Date.now() / 1000) + 600,
      nonce,
      sub,
      name: "はなこ🌸",
      ...overrides,
    };
    const bytes = new TextEncoder().encode(JSON.stringify(claims));
    return Response.json({ id_token: `h.${btoa(String.fromCharCode(...bytes))}.s`, access_token: "unused" });
  });
  return { requests, useNonce: (value: string) => void (nonce = value) };
}

const handleIn = (body: string) => /name="handle" value="([^"]+)"/.exec(body)![1]!;

/** seed() の店は fitness */
const CONSENT_VERSION = consentOf("fitness").version;
let s: Seed;
beforeEach(async () => {
  s = await seed();
});
afterEach(() => {
  vi.restoreAllMocks();
});

const setConsent = (version: string) =>
  env.DB.prepare("UPDATE users SET consent_version = ? WHERE id = ?").bind(version, s.clientId).run();

async function registerApp(clientName = "テスト用AI"): Promise<string> {
  const res = await exports.default.fetch(
    new Request(`${ORIGIN}/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Host: "localhost", "CF-Connecting-IP": randomIp() },
      body: JSON.stringify({ client_name: clientName, redirect_uris: [APP_REDIRECT], token_endpoint_auth_method: "none" }),
    }),
  );
  expect(res.status).toBe(201);
  return ((await res.json()) as { client_id: string }).client_id;
}

async function authorizeUrl(appId: string, role: "client" | "provider", extra: Record<string, string> = {}) {
  return `/authorize?${new URLSearchParams({
    response_type: "code",
    client_id: appId,
    redirect_uri: APP_REDIRECT,
    state: "app-state",
    code_challenge: await s256(VERIFIER),
    code_challenge_method: "S256",
    resource: `${ORIGIN}/mcp/${role}`,
    ...extra,
  })}`;
}

/** 接続の許可まで進め、IdP へのリダイレクト先を返す */
async function approveConnection(browser: Browser, appId: string, role: "client" | "provider"): Promise<URL> {
  const shown = await browser.send(await authorizeUrl(appId, role));
  expect(shown.status).toBe(200);
  const res = await browser.send("/authorize", { form: { handle: handleIn(shown.body), decision: "approve" } });
  expect(res.status).toBe(302);
  return new URL(res.location!);
}

/** IdP でログインして戻る */
function comeBack(browser: Browser, idpUrl: URL, idp: ReturnType<typeof mockIdp>, params: Record<string, string> = { code: "idp-code" }) {
  idp.useNonce(idpUrl.searchParams.get("nonce")!);
  const callback = new URL(idpUrl.searchParams.get("redirect_uri")!);
  callback.search = new URLSearchParams({ state: idpUrl.searchParams.get("state")!, ...params }).toString();
  return browser.send(callback.href);
}

async function tokenFor(appId: string, location: string): Promise<{ access_token: string; refresh_token: string }> {
  const res = await postToken({
    grant_type: "authorization_code",
    client_id: appId,
    code: new URL(location).searchParams.get("code")!,
    redirect_uri: APP_REDIRECT,
    code_verifier: VERIFIER,
  });
  expect(res.status).toBe(200);
  return res.json();
}

function listTools(path: string, token: string) {
  return exports.default.fetch(
    new Request(`${ORIGIN}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${token}`,
        Host: "localhost",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    }),
  );
}

describe("メタデータとトークン検証", () => {
  it("401 からメタデータをたどって認可サーバーに着く", async () => {
    const res = await mcpModern("/mcp/client", null, "tools/list");
    const metadataUrl = /resource_metadata="([^"]+)"/.exec(res.headers.get("WWW-Authenticate")!)![1]!;
    const resource = (await (await exports.default.fetch(metadataUrl)).json()) as Claims;
    expect(resource).toMatchObject({ resource: `${ORIGIN}/mcp/client`, authorization_servers: [ORIGIN] });

    const server = (await (await exports.default.fetch(`${ORIGIN}/.well-known/oauth-authorization-server`)).json()) as Claims;
    expect(server).toMatchObject({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/authorize`,
      token_endpoint: `${ORIGIN}/oauth/token`,
      registration_endpoint: `${ORIGIN}/oauth/register`,
      client_id_metadata_document_supported: true,
      code_challenge_methods_supported: ["S256"],
    });
  });

  it("別のエンドポイント向けのトークンと、でたらめなトークンは 401", async () => {
    const token = await accessToken("/mcp/client", s.clientId);
    expect((await listTools("/mcp/client", token)).status).toBe(200);
    expect((await listTools("/mcp/provider", token)).status).toBe(401);
    expect((await listTools("/mcp/client", "x:y:z")).status).toBe(401);
  });

  it("以前の開発用ヘッダーでは入れない", async () => {
    const res = await exports.default.fetch(
      new Request(`${ORIGIN}/mcp/client`, { method: "POST", headers: { "X-Dev-User-Id": s.clientId, Host: "localhost" } }),
    );
    expect(res.status).toBe(401);
  });
});

describe("認可（登録済みの利用者）", () => {
  it("顧客: 許可 → LINE → トークン → ツールが使える", async () => {
    await setConsent(CONSENT_VERSION);
    const browser = new Browser();
    const app = await registerApp();
    const idp = mockIdp(`line-${s.clientId}`);

    const idpUrl = await approveConnection(browser, app, "client");
    expect(idpUrl.origin + idpUrl.pathname).toBe("https://access.line.me/oauth2/v2.1/authorize");
    expect(idpUrl.searchParams.get("client_id")).toBe("test-line-id");
    const back = await comeBack(browser, idpUrl, idp);

    expect(back.location).toContain(APP_REDIRECT);
    const params = new URL(back.location!).searchParams;
    expect(params.get("state")).toBe("app-state");
    expect(params.get("iss")).toBe(ORIGIN);

    // 上流には PKCE の検証値とシークレットを送る
    const sent = idp.requests[0]!.body;
    expect(await s256(sent.get("code_verifier")!)).toBe(idpUrl.searchParams.get("code_challenge"));
    expect(sent.get("client_secret")).toBe("test-line-secret");

    const { access_token } = await tokenFor(app, back.location!);
    expect((await listTools("/mcp/client", access_token)).status).toBe(200);
  });

  it("事業者は Google でログインする", async () => {
    const browser = new Browser();
    const app = await registerApp();
    const idp = mockIdp(`google-${s.ownerId}`);
    const idpUrl = await approveConnection(browser, app, "provider");
    expect(idpUrl.hostname).toBe("accounts.google.com");
    const back = await comeBack(browser, idpUrl, idp);
    const { access_token } = await tokenFor(app, back.location!);
    expect((await listTools("/mcp/provider", access_token)).status).toBe(200);
  });

  it("事業者のログインのたびに、確認済みのメールアドレスを保存する。LINE と英会話の店では保存しない", async () => {
    const app = await registerApp();
    const emailOf = async (id: string) =>
      (await env.DB.prepare("SELECT email FROM users WHERE id = ?").bind(id).first<{ email: string | null }>())!.email;
    const loginAs = async (role: "client" | "provider", sub: string, claims: Claims) => {
      const browser = new Browser();
      const idp = mockIdp(sub, claims);
      const idpUrl = await approveConnection(browser, app, role);
      expect((await comeBack(browser, idpUrl, idp)).status).toBe(302);
      return idpUrl.searchParams.get("scope");
    };
    const google = `google-${s.ownerId}`;
    expect(await loginAs("provider", google, { email: "a@example.com", email_verified: true })).toBe("openid profile email");
    expect(await emailOf(s.ownerId)).toBe("a@example.com");
    await loginAs("provider", google, { email: "b@example.com", email_verified: true });
    expect(await emailOf(s.ownerId)).toBe("b@example.com");
    // 確認されていないアドレスや、アドレスなしでは上書きしない
    await loginAs("provider", google, { email: "c@example.com", email_verified: false });
    await loginAs("provider", google, {});
    expect(await emailOf(s.ownerId)).toBe("b@example.com");

    await setConsent(CONSENT_VERSION);
    expect(await loginAs("client", `line-${s.clientId}`, { email: "d@example.com", email_verified: true })).toBe("openid profile");
    expect(await emailOf(s.clientId)).toBeNull();

    const english = await seed();
    await env.DB.prepare("UPDATE workspaces SET domain_type = 'english' WHERE id = ?").bind(english.workspaceId).run();
    await loginAs("provider", `google-${english.ownerId}`, { email: "e@example.com", email_verified: true });
    expect(await emailOf(english.ownerId)).toBeNull();
  });

  it("接続の許可画面はアプリ名をエスケープし、枠内表示を禁じる", async () => {
    const app = await registerApp("<script>alert(1)</script>");
    const shown = await new Browser().send(await authorizeUrl(app, "client"));
    expect(shown.body).not.toContain("<script>");
    expect(shown.body).toContain("ai.example");
    expect(shown.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
  });

  it("許可しない・IdP で中止したときは access_denied で AI アプリへ戻す", async () => {
    const browser = new Browser();
    const app = await registerApp();
    const shown = await browser.send(await authorizeUrl(app, "client"));
    const denied = await browser.send("/authorize", { form: { handle: handleIn(shown.body), decision: "deny" } });
    expect(new URL(denied.location!).searchParams.get("error")).toBe("access_denied");

    const idp = mockIdp("unused");
    const cancelled = await comeBack(browser, await approveConnection(browser, app, "client"), idp, { error: "access_denied" });
    expect(new URL(cancelled.location!).searchParams.get("error")).toBe("access_denied");
    expect(idp.requests).toHaveLength(0);
  });

  it("未登録の人には招待が必要と伝え、トークンを出さない", async () => {
    const browser = new Browser();
    const idp = mockIdp("line-unknown");
    const back = await comeBack(browser, await approveConnection(browser, await registerApp(), "client"), idp);
    expect(back).toMatchObject({ status: 403, location: null });
    expect(back.body).toContain("招待リンク");
  });

  it("無効化された顧客には契約終了と表示する", async () => {
    await env.DB.prepare("UPDATE users SET status = 'deactivated' WHERE id = ?").bind(s.clientId).run();
    const browser = new Browser();
    const back = await comeBack(browser, await approveConnection(browser, await registerApp(), "client"), mockIdp(`line-${s.clientId}`));
    expect(back).toMatchObject({ status: 403, location: null });
    expect(back.body).toContain("契約が終了しています");
  });

  it("停止中の店の顧客も接続できる（記録の閲覧と退会のため）", async () => {
    await setConsent(CONSENT_VERSION);
    await env.DB.prepare("UPDATE workspaces SET status = 'suspended' WHERE id = ?").bind(s.workspaceId).run();
    const browser = new Browser();
    const back = await comeBack(browser, await approveConnection(browser, await registerApp(), "client"), mockIdp(`line-${s.clientId}`));
    expect(back.location).toContain("code=");
  });

  it("同意文が変わっていれば再同意を求め、同意したら記録して接続する", async () => {
    const browser = new Browser();
    const app = await registerApp();
    const idp = mockIdp(`line-${s.clientId}`);
    const consentVersion = async () =>
      (await env.DB.prepare("SELECT consent_version AS v FROM users WHERE id = ?").bind(s.clientId).first<{ v: string }>())!.v;

    const first = await comeBack(browser, await approveConnection(browser, app, "client"), idp);
    expect(first).toMatchObject({ status: 200, location: null });
    expect(first.body).toContain("「テストジム」に登録しています");
    const denied = await browser.send("/consent", { form: { handle: handleIn(first.body), decision: "deny" } });
    expect(new URL(denied.location!).searchParams.get("error")).toBe("access_denied");
    expect(await consentVersion()).toBe("v1");

    const second = await comeBack(browser, await approveConnection(browser, app, "client"), idp);
    const agreed = await browser.send("/consent", { form: { handle: handleIn(second.body), decision: "approve" } });
    expect(await consentVersion()).toBe(CONSENT_VERSION);
    await tokenFor(app, agreed.location!);
  });

  it("別のブラウザ・使用済み・別の IdP の戻り先では続けられない", async () => {
    await setConsent(CONSENT_VERSION);
    const browser = new Browser();
    const app = await registerApp();
    const idp = mockIdp(`line-${s.clientId}`);

    const stolen = await approveConnection(browser, app, "client");
    expect((await comeBack(new Browser(), stolen, idp)).status).toBe(400);
    expect((await comeBack(browser, stolen, idp)).status).toBe(302);
    expect((await comeBack(browser, stolen, idp)).status).toBe(400);

    const mixed = await approveConnection(browser, app, "client");
    mixed.searchParams.set("redirect_uri", `${ORIGIN}/callback/google`);
    expect((await comeBack(browser, mixed, idp)).status).toBe(400);
  });

  it.each([
    ["発行者", { iss: "https://evil.example" }],
    ["宛先", { aud: "another-app" }],
    ["期限", { exp: Math.floor(Date.now() / 1000) - 1 }],
    ["nonce", { nonce: "replayed" }],
  ])("ID トークンの%sが違えば拒否する", async (_name, overrides) => {
    const browser = new Browser();
    const back = await comeBack(
      browser,
      await approveConnection(browser, await registerApp(), "client"),
      mockIdp(`line-${s.clientId}`, overrides),
    );
    expect(back).toMatchObject({ status: 502, location: null });
  });

  it("登録と違うリダイレクト先には飛ばさない", async () => {
    const app = await registerApp();
    const res = await new Browser().send(await authorizeUrl(app, "client", { redirect_uri: "https://evil.example/cb" }));
    expect(res).toMatchObject({ status: 400, location: null });
  });
});

describe("トークンの更新と失効", () => {
  it("更新のたびに D1 の現在のロールを反映し、無効化後は更新できない", async () => {
    const { clientId, code } = await grantCode("/mcp/provider", s.ownerId);
    const first = (await (await exchangeCode(clientId, code)).json()) as { refresh_token: string };
    const refresh = (token: string) => postToken({ grant_type: "refresh_token", client_id: clientId, refresh_token: token });

    await env.DB.prepare("UPDATE users SET provider_role = 'staff' WHERE id = ?").bind(s.ownerId).run();
    const res = await refresh(first.refresh_token);
    expect(res.status).toBe(200);
    const second = (await res.json()) as { access_token: string; refresh_token: string };
    const summary = await authorizationServer.getOAuthApi(env).unwrapToken<Claims>(second.access_token);
    expect(summary!.grant.props).toMatchObject({ user_id: s.ownerId, provider_role: "staff" });

    await env.DB.prepare("UPDATE users SET status = 'deactivated' WHERE id = ?").bind(s.ownerId).run();
    const refused = await refresh(second.refresh_token);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ error: "invalid_grant" });
  });

  it("revokeUserGrants は本人の全グラントだけを失効させ、繰り返しても同じ", async () => {
    const other = await seed();
    const otherToken = await accessToken("/mcp/client", other.clientId);
    const a = await grantCode("/mcp/client", s.clientId);
    const b = await grantCode("/mcp/client", s.clientId);
    const tokens: string[] = [];
    for (const g of [a, b]) {
      tokens.push(((await (await exchangeCode(g.clientId, g.code)).json()) as { access_token: string }).access_token);
    }
    expect((await listTools("/mcp/client", tokens[0]!)).status).toBe(200);

    await revokeUserGrants(env, s.clientId);
    await revokeUserGrants(env, s.clientId);
    for (const token of tokens) expect((await listTools("/mcp/client", token)).status).toBe(401);
    expect((await listTools("/mcp/client", otherToken)).status).toBe(200);
  });
});

describe("招待の受諾", () => {
  let n = 0;
  async function invite(role: "client" | "staff", options: { expiresMs?: number } = {}): Promise<string> {
    const token = `invite-token-${++n}-${s.workspaceId}`;
    await env.DB.prepare(
      `INSERT INTO invites (token_hash, workspace_id, role, provider_role, display_name, assigned_provider_id, created_by, expires_at, created_at)
       VALUES (?, ?, ?, ?, '山田 花', ?, ?, ?, ?)`,
    )
      .bind(
        await inviteTokenHash(token),
        s.workspaceId,
        role === "client" ? "client" : "provider",
        role === "client" ? null : "staff",
        role === "client" ? s.ownerId : null,
        s.ownerId,
        msToIso(options.expiresMs ?? Date.now() + 7 * DAY),
        nowIso(),
      )
      .run();
    return token;
  }
  const inviteRow = async (token: string) =>
    (await env.DB.prepare("SELECT used_at, used_by FROM invites WHERE token_hash = ?")
      .bind(await inviteTokenHash(token))
      .first<{ used_at: string | null; used_by: string | null }>())!;
  const userBySub = (sub: string) => env.DB.prepare("SELECT * FROM users WHERE idp_sub = ?").bind(sub).first<Claims>();

  async function login(browser: Browser, token: string, idp: ReturnType<typeof mockIdp>) {
    const res = await browser.send(`/invite/${token}`, { form: {} });
    expect(res.status).toBe(302);
    return comeBack(browser, new URL(res.location!), idp);
  }

  it("顧客: LINE → 同意 → アカウント・担当・空の目標ができ、招待は使用済みになる", async () => {
    const token = await invite("client");
    const sub = `line-new-${token}`;
    const browser = new Browser();
    const shown = await browser.send(`/invite/${token}`);
    expect(shown.body).toContain("山田 花");
    expect(shown.body).toContain("LINE");

    const consent = await login(browser, token, mockIdp(sub));
    expect(consent.body).toContain("健康情報の取り扱い");
    expect(consent.body).toContain("「テストジム」への登録");
    expect(await userBySub(sub)).toBeNull();

    const done = await browser.send("/consent", { form: { handle: handleIn(consent.body), decision: "approve" } });
    expect(done.status).toBe(200);
    expect(done.body).toContain("「テストジム」への登録が完了しました");
    expect(done.body).toContain(`${ORIGIN}/mcp/client`);

    const user = (await userBySub(sub))!;
    expect(user).toMatchObject({
      workspace_id: s.workspaceId,
      role: "client",
      provider_role: null,
      idp: "line",
      display_name: "山田 花",
      idp_display_name: "はなこ🌸",
      status: "active",
      consent_version: CONSENT_VERSION,
    });
    expect(user.consented_at).toBeTruthy();
    expect(
      await env.DB.prepare("SELECT workspace_id, assigned_provider_id FROM client_profiles WHERE client_id = ?").bind(user.id).first(),
    ).toEqual({ workspace_id: s.workspaceId, assigned_provider_id: s.ownerId });
    expect(
      await env.DB.prepare("SELECT version, attributes_json, changed_by FROM programs WHERE client_id = ?").bind(user.id).first(),
    ).toEqual({ version: 1, attributes_json: "{}", changed_by: s.ownerId });
    expect((await inviteRow(token)).used_by).toBe(user.id);
    expect((await browser.send(`/invite/${token}`)).status).toBe(410);
  });

  it("英会話の店では、学習記録の同意文を出し、その版を記録する", async () => {
    await env.DB.prepare("UPDATE workspaces SET domain_type = 'english' WHERE id = ?").bind(s.workspaceId).run();
    const token = await invite("client");
    const sub = `line-english-${token}`;
    const browser = new Browser();
    expect((await browser.send(`/invite/${token}`)).body).toContain("学習記録の取り扱いについて");
    const consent = await login(browser, token, mockIdp(sub));
    expect(consent.body).toContain("学習記録の取り扱いについて");
    expect(consent.body).not.toContain("肌の状態");
    await browser.send("/consent", { form: { handle: handleIn(consent.body), decision: "approve" } });
    expect((await userBySub(sub))!.consent_version).toBe(consentOf("english").version);
    expect(consentOf("english").version).not.toBe(CONSENT_VERSION);
  });

  it("ログインのあいだに招待が使えなくなったら、同意を求めない", async () => {
    const token = await invite("client");
    const browser = new Browser();
    const res = await browser.send(`/invite/${token}`, { form: {} });
    await env.DB.prepare("UPDATE workspaces SET status = 'suspended' WHERE id = ?").bind(s.workspaceId).run();
    const back = await comeBack(browser, new URL(res.location!), mockIdp(`line-late-${token}`));
    expect(back.status).toBe(410);
    expect(back.body).not.toContain("健康情報の取り扱い");
  });

  it("同意しなければアカウントを作らず、招待も残る", async () => {
    const token = await invite("client");
    const browser = new Browser();
    const consent = await login(browser, token, mockIdp(`line-deny-${token}`));
    const res = await browser.send("/consent", { form: { handle: handleIn(consent.body), decision: "deny" } });
    expect(res.body).toContain("アカウントは作っていません");
    expect(await userBySub(`line-deny-${token}`)).toBeNull();
    expect((await inviteRow(token)).used_at).toBeNull();
  });

  it("スタッフ: Google ログインだけで登録される", async () => {
    const token = await invite("staff");
    const sub = `google-new-${token}`;
    expect((await new Browser().send(`/invite/${token}`)).body).toContain("メールアドレスを保存し");
    const done = await login(new Browser(), token, mockIdp(sub, { email: "staff@example.com", email_verified: true }));
    expect(done.body).toContain(`${ORIGIN}/mcp/provider`);
    expect(await userBySub(sub)).toMatchObject({
      role: "provider",
      provider_role: "staff",
      idp: "google",
      consented_at: null,
      email: "staff@example.com",
    });
  });

  it("開くだけでは使われず、期限切れ・存在しない・停止中の店の招待は使えない", async () => {
    const token = await invite("client");
    await new Browser().send(`/invite/${token}`);
    expect((await inviteRow(token)).used_at).toBeNull();

    // WSL2 では時計が数秒戻ることがあるので、期限は余裕をもって過去にする
    const expired = await invite("client", { expiresMs: Date.now() - 60_000 });
    for (const t of [expired, "no-such-token"]) {
      expect((await new Browser().send(`/invite/${t}`)).status).toBe(410);
      expect((await new Browser().send(`/invite/${t}`, { form: {} })).status).toBe(410);
    }
    await env.DB.prepare("UPDATE workspaces SET status = 'suspended' WHERE id = ?").bind(s.workspaceId).run();
    expect((await new Browser().send(`/invite/${token}`)).status).toBe(410);
  });

  it("2人が同時に同じ招待を使っても、登録できるのは1人だけ", async () => {
    const token = await invite("client");
    const people = [];
    for (const sub of [`line-a-${token}`, `line-b-${token}`]) {
      const browser = new Browser();
      people.push({ browser, sub, handle: handleIn((await login(browser, token, mockIdp(sub))).body) });
    }
    const results = await Promise.all(
      people.map((p) => p.browser.send("/consent", { form: { handle: p.handle, decision: "approve" } })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 410]);
    const created = await Promise.all(people.map((p) => userBySub(p.sub)));
    expect(created.filter(Boolean)).toHaveLength(1);
  });

  it("登録済みのアカウントでは招待を使わず、退会済みなら契約終了と表示する", async () => {
    const token = await invite("client");
    const again = await login(new Browser(), token, mockIdp(`line-${s.clientId}`));
    expect(again.status).toBe(409);
    await env.DB.prepare("UPDATE users SET status = 'deactivated' WHERE id = ?").bind(s.clientId).run();
    const left = await login(new Browser(), token, mockIdp(`line-${s.clientId}`));
    expect(left.status).toBe(403);
    expect((await inviteRow(token)).used_at).toBeNull();
  });

  it("別の店に登録済みなら、その店の名前を本人に見せて別のアカウントを案内し、招待は残す", async () => {
    const other = await seed();
    await env.DB.prepare("UPDATE workspaces SET name = '<b>別のジム</b>' WHERE id = ?").bind(other.workspaceId).run();
    const cases = [
      { role: "client", sub: `line-${other.clientId}`, label: "LINE" },
      { role: "staff", sub: `google-${other.ownerId}`, label: "Google" },
    ] as const;
    for (const { role, sub, label } of cases) {
      const token = await invite(role);
      const res = await login(new Browser(), token, mockIdp(sub));
      expect(res.status).toBe(409);
      expect(res.body).toContain("別のお店に登録されています");
      expect(res.body).toContain("別のジム");
      expect(res.body).not.toContain("<b>別のジム");
      expect(res.body).toContain(`別の${label}アカウント`);
      expect(res.body.includes("招待したお店に相談")).toBe(role === "client");
      expect((await inviteRow(token)).used_at).toBeNull();
      expect((await new Browser().send(`/invite/${token}`)).status).toBe(200);
    }
  });

  it("別の店を退会して30日以内なら、使えるようになる日を案内する", async () => {
    const other = await seed();
    await env.DB.prepare("UPDATE users SET status = 'deactivated', deactivated_at = '2026-12-01T16:00:00Z' WHERE id = ?").bind(other.clientId).run();
    const token = await invite("client");
    const res = await login(new Browser(), token, mockIdp(`line-${other.clientId}`));
    expect(res.status).toBe(409);
    expect(res.body).toContain("以前のお店の登録が残っています");
    // 日本時間 12月2日の30日後（1月1日）に消えるので、その翌日
    expect(res.body).toContain("2027年1月2日以降");
    expect(res.body).not.toContain("契約が終了しています");
    expect((await inviteRow(token)).used_at).toBeNull();
  });

  it("他のサイトからの送信と、別のブラウザでの同意は受け付けない", async () => {
    const token = await invite("client");
    const forged = await new Browser().send(`/invite/${token}`, { form: {}, headers: { Origin: "https://evil.example" } });
    expect(forged.status).toBe(400);
    const consent = await login(new Browser(), token, mockIdp(`line-x-${token}`));
    const other = await new Browser().send("/consent", { form: { handle: handleIn(consent.body), decision: "approve" } });
    expect(other.status).toBe(400);
    expect((await inviteRow(token)).used_at).toBeNull();
  });

  it("KV には氏名や sub を平文で置かない", async () => {
    const token = await invite("client");
    const sub = `line-secret-${token}`;
    await login(new Browser(), token, mockIdp(sub));
    const { keys } = await env.OAUTH_KV.list({ prefix: "banso-transaction:" });
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      expect(`${key.name} ${await env.OAUTH_KV.get(key.name)}`).not.toContain(sub);
    }
  });
});

describe("ログ", () => {
  it("認可の流れでコード・sub・招待トークンを出さない", async () => {
    await setConsent(CONSENT_VERSION);
    const lines: string[] = [];
    for (const method of ["log", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void lines.push(args.join(" ")));
    }
    const browser = new Browser();
    const app = await registerApp();
    const idp = mockIdp(`line-${s.clientId}`);
    await comeBack(browser, await approveConnection(browser, app, "client"), idp);
    await postToken({ grant_type: "authorization_code", client_id: app, code: "bad-code-value", redirect_uri: APP_REDIRECT });
    expect(lines.length).toBeGreaterThan(0);
    const all = lines.join("\n");
    for (const secret of [s.clientId, "idp-code", "bad-code-value", "はなこ"]) expect(all).not.toContain(secret);
  });
});

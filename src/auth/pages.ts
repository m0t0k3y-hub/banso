import type { ConsentDescription } from "@cloudflare/workers-oauth-provider";
import { CONSENT_ITEMS } from "./consent";
import { type IdpName, idpLabel } from "./idp";
import type { AuthProps } from "./props";

/** 認可フローの画面（docs/basic-design.md 4.4.1）。外から来た文字列は html`` が必ずエスケープする。 */
class Html {
  constructor(readonly value: string) {}
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function html(strings: TemplateStringsArray, ...values: (string | Html | Html[])[]): Html {
  const render = (v: string | Html | Html[]): string =>
    typeof v === "string" ? escapeHtml(v) : Array.isArray(v) ? v.map(render).join("") : v.value;
  return new Html(strings.reduce((out, s, i) => out + render(values[i - 1]!) + s));
}

const STYLE = new Html(`<style>
:root{color-scheme:light dark}
body{font-family:system-ui,sans-serif;line-height:1.7;max-width:34rem;margin:0 auto;padding:1.5rem}
h1{font-size:1.35rem;line-height:1.4}
dt{font-weight:600;margin-top:.8rem}dd{margin:0}
code{overflow-wrap:anywhere}
button{font:inherit;padding:.7rem 1.2rem;margin:.4rem .4rem .4rem 0;border-radius:.5rem;border:1px solid #777;cursor:pointer}
button.primary{background:#0b5cad;border-color:#0b5cad;color:#fff}
.warn{border:1px solid #b45309;border-radius:.5rem;padding:.7rem}
</style>`);

export function page(title: string, body: Html, options: { status?: number; headers?: Headers } = {}): Response {
  const headers = new Headers(options.headers);
  headers.delete("Location");
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  headers.set("X-Frame-Options", "DENY");
  // form-action は付けない。送信後に IdP へリダイレクトするため、付けると止めるブラウザがある。
  headers.set(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
  );
  // 招待URLを外部に渡さない。no-referrer だとフォーム送信の Origin が null になり、送信元を確かめられない。
  headers.set("Referrer-Policy", "same-origin");
  const doc = html`<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title>${STYLE}</head><body><h1>${title}</h1>${body}</body></html>`;
  return new Response(doc.value, { status: options.status ?? 200, headers });
}

/** 操作の要らない案内・エラー */
export function messagePage(title: string, text: string, options: { status?: number; headers?: Headers } = {}): Response {
  return page(title, html`<p>${text}</p>`, options);
}

/** どの AI アプリに何を許すか（ログイン前に出す。必須の表示項目は workers-oauth-provider の docs/consent-page.md） */
export function connectPage(role: AuthProps["role"], idp: IdpName, app: ConsentDescription, handle: string, headers: Headers) {
  const origin = app.clientDomain
    ? html`<p>提供元: <strong>${app.clientDomain}</strong></p>`
    : html`<p>このアプリの名前は、アプリ自身の申告によるものです（提供元は確認できていません）。</p>`;
  const access =
    role === "client"
      ? "あなたの記録・目標・お店からの伝言の閲覧、記録の追加、退会の申請"
      : "担当するお客さまの記録の閲覧、目標や伝言の登録、招待などの操作";
  const loopback = app.redirectIsLoopback
    ? html`<p class="warn">接続先は、この端末で動いているアプリです。いま自分でアプリから接続を始めた場合だけ、続けてください。</p>`
    : html``;
  return page(
    `${app.clientName} の接続を許可しますか？`,
    html`${origin}<p>許可すると、接続の情報を <strong>${app.redirectHost}</strong> に送ります。</p>
<p>できるようになること: ${access}</p>${loopback}
<form method="post" action="/authorize"><input type="hidden" name="handle" value="${handle}">
<button class="primary" name="decision" value="approve">許可して${idpLabel(idp)}でログイン</button>
<button name="decision" value="deny">やめる</button></form>`,
    { headers },
  );
}

export function invitePage(invite: { role: AuthProps["role"]; display_name: string; workspace_name: string }, token: string, idp: IdpName) {
  const next =
    invite.role === "client"
      ? "ログインのあと、健康情報の取り扱いについて確認していただきます。"
      : "ログインすると、事業者として登録されます。";
  return page(
    `${invite.workspace_name} からの招待`,
    html`<p>${invite.display_name} さん宛ての招待です。ご本人の${idpLabel(idp)}アカウントでログインしてください。</p><p>${next}</p>
<form method="post" action="/invite/${token}"><button class="primary">${idpLabel(idp)}でログイン</button></form>`,
  );
}

export function healthConsentPage(handle: string, revised: boolean, headers: Headers) {
  const items = CONSENT_ITEMS.map((item) => html`<dt>${item.title}</dt><dd>${item.text}</dd>`);
  const note = revised ? "内容が新しくなりました。続けて使うには、あらためて同意が必要です。" : "登録には、次の内容への同意が必要です。";
  return page(
    "健康情報の取り扱いについて",
    html`<p>${note}</p><dl>${items}</dl>
<form method="post" action="/consent"><input type="hidden" name="handle" value="${handle}">
<button class="primary" name="decision" value="approve">同意する</button>
<button name="decision" value="deny">同意しない</button></form>`,
    { headers },
  );
}

export function registeredPage(mcpUrl: string, headers: Headers) {
  return page(
    "登録が完了しました",
    html`<p>続けて、ふだん使っているAIアプリ（ChatGPT または Claude）に接続します。</p>
<ol><li>AIアプリの設定で、コネクタ（外部サービスとの接続）を追加する画面を開きます。</li>
<li>接続先のURLに、次を貼り付けます。<br><code>${mcpUrl}</code></li>
<li>画面の案内に沿って、いまと同じアカウントでログインします。</li></ol>`,
    { headers },
  );
}

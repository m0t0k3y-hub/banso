import type { ConsentDescription } from "@cloudflare/workers-oauth-provider";
import { type Consent, consentOf } from "./consent";
import { type IdpName, idpLabel } from "./idp";
import type { AuthProps } from "./props";
import { tracksCondition } from "../domains";
import { MAX_IMAGE_SIDE } from "../lib/png";
import type { DomainType } from "../skills";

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

export function page(title: string, body: Html, options: { status?: number; headers?: Headers; csp?: string } = {}): Response {
  const headers = new Headers(options.headers);
  headers.delete("Location");
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  headers.set("X-Frame-Options", "DENY");
  // form-action は付けない。送信後に IdP へリダイレクトするため、付けると止めるブラウザがある。
  headers.set(
    "Content-Security-Policy",
    `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'${options.csp ?? ""}`,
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
  const email =
    role === "provider"
      ? html`<p>体調を記録するお店では、Googleアカウントのメールアドレスを保存し、「要対応」の記録があったときのお知らせに使います。</p>`
      : html``;
  const loopback = app.redirectIsLoopback
    ? html`<p class="warn">接続先は、この端末で動いているアプリです。いま自分でアプリから接続を始めた場合だけ、続けてください。</p>`
    : html``;
  return page(
    `${app.clientName} の接続を許可しますか？`,
    html`${origin}<p>許可すると、接続の情報を <strong>${app.redirectHost}</strong> に送ります。</p>
<p>できるようになること: ${access}</p>${email}${loopback}
<form method="post" action="/authorize"><input type="hidden" name="handle" value="${handle}">
<button class="primary" name="decision" value="approve">許可して${idpLabel(idp)}でログイン</button>
<button name="decision" value="deny">やめる</button></form>`,
    { headers },
  );
}

export function invitePage(
  invite: { role: AuthProps["role"]; display_name: string; workspace_name: string; domain_type: DomainType },
  token: string,
  idp: IdpName,
) {
  const next =
    invite.role === "client"
      ? `ログインのあと、${consentOf(invite.domain_type).title}確認していただきます。`
      : tracksCondition(invite.domain_type)
        ? "ログインすると、事業者として登録されます。Googleアカウントのメールアドレスを保存し、「要対応」の記録があったときのお知らせに使います。"
        : "ログインすると、事業者として登録されます。";
  return page(
    `${invite.workspace_name} からの招待`,
    html`<p>${invite.display_name} さん宛ての招待です。ご本人の${idpLabel(idp)}アカウントでログインしてください。</p><p>${next}</p>
<form method="post" action="/invite/${token}"><button class="primary">${idpLabel(idp)}でログイン</button></form>`,
  );
}

/**
 * 招待とは別の店に登録済みのとき（docs/detailed-design.md 8章）。登録済みの店の名前は、本人のこの画面にだけ出す。
 * availableFrom は、退会・契約終了した登録が消えて使えるようになる日。分からなければ null
 */
export function otherShopPage(
  idp: IdpName,
  view: { invitedTo: string; registeredAt: string; active: boolean; availableFrom: string | null },
) {
  const label = idpLabel(idp);
  const reason = view.active
    ? html`<p>この${label}アカウントは「${view.registeredAt}」に登録済みです。1つのアカウントで登録できるお店は1つだけです。</p>`
    : html`<p>この${label}アカウントには「${view.registeredAt}」の登録が残っているため、まだ使えません。</p>`;
  const wait = view.availableFrom ? html`<p>${view.availableFrom}以降は、このアカウントでも登録できます。</p>` : html``;
  const help = idp === "line" ? html`<p>別のアカウントを用意できないときは、招待したお店に相談してください。</p>` : html``;
  return page(
    view.active ? "別のお店に登録されています" : "以前のお店の登録が残っています",
    html`${reason}${wait}<p>「${view.invitedTo}」に登録するには、招待リンクをもう一度開き、別の${label}アカウントでログインしてください。</p>${help}`,
    { status: 409 },
  );
}

/** 店の名前は同意文（版で管理する）の外に出す。どの店に記録を預けるのかを、同意する前に分かるようにする */
export function consentPage(consent: Consent, handle: string, workspaceName: string, revised: boolean, headers: Headers) {
  const items = consent.items.map((item) => html`<dt>${item.title}</dt><dd>${item.text}</dd>`);
  const shop = revised ? `「${workspaceName}」に登録しています` : `「${workspaceName}」への登録`;
  const note = revised ? "内容が新しくなりました。続けて使うには、あらためて同意が必要です。" : "登録には、次の内容への同意が必要です。";
  return page(
    consent.title,
    html`<p><strong>${shop}</strong></p><p>${note}</p><dl>${items}</dl>
<form method="post" action="/consent"><input type="hidden" name="handle" value="${handle}">
<button class="primary" name="decision" value="approve">同意する</button>
<button name="decision" value="deny">同意しない</button></form>`,
    { headers },
  );
}

export function registeredPage(workspaceName: string, mcpUrl: string, headers: Headers) {
  return page(
    `「${workspaceName}」への登録が完了しました`,
    html`<p>続けて、ふだん使っているAIアプリ（ChatGPT または Claude）に接続します。</p>
<ol><li>AIアプリの設定で、コネクタ（外部サービスとの接続）を追加する画面を開きます。</li>
<li>接続先のURLに、次を貼り付けます。<br><code>${mcpUrl}</code></li>
<li>画面の案内に沿って、いまと同じアカウントでログインします。</li></ol>`,
    { headers },
  );
}

const STAMP_STYLE = new Html(`<style>
h2{font-size:1.1rem;margin-top:2rem}
.stamps{list-style:none;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(8.5rem,1fr));gap:.8rem}
.stamps li{border:1px solid #8886;border-radius:.6rem;padding:.6rem;text-align:center}
.stamps img,#preview{width:112px;height:112px;object-fit:contain}
.stamps small{display:block;opacity:.75}
.stamps button{padding:.3rem .8rem;margin:.4rem 0 0}
label{display:block;font-weight:600;margin-top:1rem}
input{font:inherit;max-width:100%;box-sizing:border-box}input[name=label]{padding:.5rem;width:16rem}
#preview{display:block;margin-top:.8rem}[hidden]{display:none!important}
</style>`);

/** 選んだ画像を端末の中で縮小し、PNG に直してから送る。撮影場所などの付帯情報もここで落ちる */
const STAMP_SCRIPT = `
const form = document.getElementById("add"), input = form.elements.image, submit = form.querySelector("button");
const preview = document.getElementById("preview"), problem = document.getElementById("problem");
submit.disabled = true;
input.addEventListener("change", async () => {
  submit.disabled = true; preview.hidden = true; problem.hidden = true;
  const file = input.files[0];
  if (!file) return;
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1, ${MAX_IMAGE_SIDE} / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    const files = new DataTransfer();
    files.items.add(new File([blob], "stamp.png", { type: "image/png" }));
    input.files = files.files;
    preview.src = canvas.toDataURL("image/png");
    preview.hidden = false;
    submit.disabled = false;
  } catch {
    input.value = "";
    problem.hidden = false;
  } finally {
    URL.revokeObjectURL(url);
  }
});
form.addEventListener("submit", () => { submit.disabled = true; });
`;

export interface ManagedStamp {
  id: string;
  label: string;
  imagePath: string;
  created_by_name: string;
  canDelete: boolean;
}

/** お店のスタンプ画像の登録と削除（docs/detailed-design.md 14章） */
export function stampManagePage(view: { stamps: ManagedStamp[]; limit: number; labelMax: number; error?: string; status: number }) {
  const nonce = crypto.randomUUID();
  const items = view.stamps.map(
    (s) => html`<li><img src="${s.imagePath}" alt=""><div>${s.label}</div><small>${s.created_by_name}</small>${
      s.canDelete ? html`<form method="post"><button name="delete" value="${s.id}" aria-label="${s.label}を消す">消す</button></form>` : html``
    }</li>`,
  );
  const add =
    view.stamps.length >= view.limit
      ? html`<p>登録できるのは${String(view.limit)}件までです。足すには、使わないものを消してください。</p>`
      : html`<form id="add" method="post" enctype="multipart/form-data">
<label for="image">画像</label><input id="image" type="file" name="image" accept="image/*" required>
<img id="preview" alt="登録する画像の見本" hidden>
<p id="problem" class="warn" role="alert" hidden>この画像は開けませんでした。別の画像を選んでください。</p>
<label for="label">言葉（${String(view.labelMax)}文字まで）</label><input id="label" name="label" maxlength="${String(view.labelMax)}" placeholder="例: ナイスファイト" required>
<p>画像を表示できないAIアプリでは、この言葉だけが届きます。</p>
<button class="primary">登録する</button></form>
<noscript><p class="warn">登録するには、ブラウザの JavaScript を有効にしてください。</p></noscript>
<script nonce="${nonce}">${new Html(STAMP_SCRIPT)}</script>`;
  return page(
    "お店のスタンプ",
    html`${STAMP_STYLE}<p>登録した画像は、お店の全員が、お客さまへの伝言に添えられます。</p>
${view.error ? html`<p class="warn" role="alert">${view.error}</p>` : html``}
<h2>スタンプを足す</h2>
<p class="warn">お客さまの顔や名前が分かる画像、ほかの人が権利を持つ絵は使わないでください。画像は、URLを知っていれば誰でも見られる場所に置かれます。</p>${add}
<h2>登録済み（${String(view.stamps.length)} / ${String(view.limit)}件）</h2>
${view.stamps.length ? html`<ul class="stamps">${items}</ul><p>消すと、送信済みの伝言からも画像がなくなり、言葉だけが残ります（反映まで1時間ほどかかることがあります）。</p>` : html`<p>まだありません。</p>`}`,
    { status: view.status, csp: `; script-src 'nonce-${nonce}'; img-src 'self' blob: data:; form-action 'self'` },
  );
}

# banso

デュアルMCP型 顧客コミュニケーションシステム（BansoMCP）のサーバー。Cloudflare Workers + D1 上で、ステートレスなStreamable HTTP（MCP `2026-07-28`）の2つのエンドポイントを提供する。

- `POST /mcp/client`: 顧客用（ChatGPT / Claude から接続）
- `POST /mcp/provider`: 事業者用

設計は [`docs/`](docs/)、実装ルールは [`CLAUDE.md`](CLAUDE.md) を参照。

## はじめかた

Node と pnpm の版は [mise](https://mise.jdx.dev/) で揃える（`mise.toml`）。

```sh
mise install
pnpm install
cp .dev.vars.example .dev.vars
pnpm db:migrate:local
pnpm dev
pnpm test
```

## デプロイ前の設定

1. `wrangler.jsonc` の `PUBLIC_ORIGIN`、D1 の `database_id`、KV（`OAUTH_KV`）の `id` を本番の値にする。
2. LINE Developers のLINEログインチャネルにコールバックURL `<PUBLIC_ORIGIN>/callback/line`、Google Cloud の OAuth クライアントにリダイレクトURI `<PUBLIC_ORIGIN>/callback/google` を登録する。
3. `pnpm exec wrangler secret put <名前>` で `CONFIRM_TOKEN_SECRET`・`LINE_CHANNEL_ID`・`LINE_CHANNEL_SECRET`・`GOOGLE_CLIENT_ID`・`GOOGLE_CLIENT_SECRET` を登録する。
4. `wrangler.jsonc` の `ratelimits` の `namespace_id` が、同じ Cloudflare アカウントのほかの Worker と重なっていないか確かめる（重なるとカウンタを共有する）。
5. 運営者への通知メールを設定する。Cloudflare の Email Service に差出人のドメインを登録し、宛先のアドレスを確認済み（verified destination address）にしてから、`pnpm exec wrangler secret put` で `ALERT_EMAIL_FROM` と `ALERT_EMAIL_TO` を登録する。
6. 「要対応」の記録を事業者に知らせるメールも、5 の差出人から送る。確認済みでない事業者のアドレスに送るには、Workers の有料プランが要る。Google Cloud の OAuth 同意画面には、スコープ `email` を足す。

## 運営者CLI

店の登録・設定変更・停止、オーナーの招待、スタッフの無効化、退会の取り消しを行う。操作の一覧は `pnpm ops` で表示する。

```sh
pnpm ops workspace:create --name "店の名前" --domain fitness --line-url https://lin.ee/xxxx --owner "オーナーの名前"
```

既定ではローカルの D1 / KV が対象。本番に対して行うときは `--remote` を付ける（`pnpm exec wrangler login` が必要）。書き込みの前に内容を表示して確認する。招待リンクは一度しか表示されない。

顧客が多い状態を試すときは、ダミー顧客（既定30人、直近30日の架空の記録つき）を登録する。店のIDは `workspace:list` で調べる。

```sh
pnpm ops demo:seed <店のID>
pnpm ops demo:clear <店のID>   # ダミー顧客だけを消す
```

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

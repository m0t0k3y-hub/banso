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

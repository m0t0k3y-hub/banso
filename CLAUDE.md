# BansoMCP 実装ルール

顧客用と事業者用の2つのMCPエンドポイントを持つ、Cloudflare Workers + D1 のステートレスMCPサーバー。顧客・事業者はChatGPT / Claudeから接続する。

## 設計書（実装の正）

- `docs/detailed-design.md`: テーブル定義・全21ツールの入出力・エラー形式・伝言の重なり・レート制限。**ツールを実装・変更する前に該当節を読む。**
- `docs/basic-design.md`: 方式・権限・データ分離・同意と削除・ログ。認証、2段階確認、冪等性、Cronに触れる前に読む。
- 両者が食い違うときは詳細設計書が優先。設計書に書かれていない判断が必要になったら、実装で決めずに Moto に確認し、決まったら設計書（`docs/`）も更新する。

## 守るべき決まり

- **ステートレス**: リクエストごとにMCPサーバーをファクトリで生成する。Durable Objects・`McpAgent`・`Mcp-Session-Id`・モジュールスコープの可変状態は使わない。業務状態はD1、認可状態はKVだけに置く。
- **サーバーはLLMを呼ばない**: 要約・助言・連絡文はすべて利用者側AIが作る。サーバーは構造化データの入出力とSKILL配信だけ。
- **認可は props だけで決める**: `user_id` / `workspace_id` / `role` / `provider_role` はトークンの props（`getMcpAuthContext()`）から取り、ツール引数では受け取らない。
  - 顧客: 全クエリに `workspace_id = ? AND client_id = ?`（props の値）。
  - スタッフ: `assigned_provider_id = props.user_id`。オーナー: `workspace_id = props.workspace_id`。
  - 権限外・存在しないは区別せず `NOT_FOUND`。
- **列単位の秘匿**: 顧客用エンドポイントのSQLは `provider_note` を SELECT しない（`SELECT *` を使わない）。
- **ツール結果**: `src/lib/tool-result.ts` の `toolOk` / `toolError` で返す（structuredContent＋text、エラーは `error_code` / `message` / `fix_hint` / `fields`）。各ツールに `outputSchema` と注釈（`readOnlyHint` / `destructiveHint`）を付ける。
- **引数の検証**: SDKには `advertisedInputSchema(厳密なスキーマ)` を渡し、ツールの中で `parseToolInput` で検証する（`src/lib/tool-input.ts`）。SDKに弾かせると `VALIDATION_FAILED` の共通形にならないため。業種別の `metrics` / `attributes` は `schemas/` のJSON Schemaで検証する（`src/domains.ts`）。
- **書き込み系**: `idempotency_key` で冪等化。確認が必要な操作は2段階呼び出し（1回目は通常結果で `status: "confirmation_required"`＋HMAC署名の `confirm_token`。`src/lib/confirm-token.ts`、鍵は `CONFIRM_TOKEN_SECRET`）。MRTR（`input_required`）と elicitation は使わない。
- **事業者側の書き込み**: 2段階確認は `src/tools/two-step.ts` を使い、確認文の前提になった状態（目標の版、対象顧客の集合など）を `state` に入れる。自動の冪等キーは「同じ内容をもう一度行う」正当な操作まで再送とみなすので、「この値にする」だけの操作には使わない。業務の書き込みと結果の保存は `commitWithResult`（`src/lib/idempotency.ts`）でまとめる。
- **日時とID**: 保存はUTCのISO 8601（`nowIso()`）、IDはUUIDv7（`uuidv7()`）。「今日」は `workspaces.timezone` で判定する。
- **ログ**: 記録してよいのはツール名・結果ステータス・処理時間・エラー種別・ハッシュ化したID と、認証に失敗した経路名・状態コードだけ。引数・`summary`・`metrics`・props・`confirm_token` は `console.log` にも出さない。
- **D1の複数書き込み**は `DB.batch()` でまとめ、全件成功か0件にする。

## 構成

- `src/index.ts`: Honoルーター。トークン検証（`OAuthResourceServer`。別エンドポイント向けのトークンは401）→ ロール突合（不一致は403）→ MCPハンドラー。
- `src/auth/`: 認可サーバー（`server.ts`）、接続許可・IdPログイン・招待受諾・健康情報の同意の画面（`routes.ts` / `pages.ts`）、LINE / Google（`idp.ts`）。認可の途中状態はライブラリの `beginConsent` / `beginUpstream` を使い、招待とログイン後の同意だけ `transaction.ts` を使う。どちらもKVに10分だけ置く。
- 同意文は `src/auth/consent.ts`。業種ごとに分かれ、`consentOf` で選ぶ。文面を変えたら必ずその同意文の `version` を変える（旧版の顧客に再同意を求めるため）。
- 体調を記録するかは業種で決まる（`src/domains.ts` の `tracksCondition`）。英会話は記録しない（詳細設計13章）。
- `src/mcp/handlers.ts`: `createMcpHandler`（`agents/mcp/server`）。`legacy: "stateless"` で旧クライアントもセッションなしで受ける。
- `src/mcp/client-server.ts` / `provider-server.ts`: ツールの登録先。TODOの順に実装する。ツールが増えたら `src/tools/<ツール名>.ts` に分ける。
- `src/ui/`: MCP Apps の画面（伝言のカード、詳細設計12章）。顧客側の表示と、事業者側の登録前の確認で同じ画面を使う。外部のライブラリ・通信を使わず（読み込めるのは自分のサーバーが配信するお店のスタンプ画像だけ）、本文は `textContent` で入れる。中身を変えたら URI の版を上げる。
- `src/stamps.ts`: 伝言のスタンプ（詳細設計14章）。共通スタンプの絵は `src/ui/direct-notes.html` の `<template>` にあり、足すときは両方に足す。`src/stamp-routes.ts` はお店の画像の登録画面（`list_stamps` が返す10分間のリンクで開く）と配信。
- `src/data/`: D1のクエリ。事業者側は必ず `provider-data.ts` の `clientScope`（オーナー＝店の全顧客、スタッフ＝担当だけ）を通す。顧客1人を扱うツールは、先に `findClient` で権限を確かめ、以降は返ってきた `ref` だけを使う。
- 伝言の確認（詳細設計16章）: 確認済み（`confirmed_at` あり）の伝言は顧客に表示しないが、期間中はAIに `confirmed_notes` で渡す。
- `src/data/guidance-policies.ts`: お店の指導方針の型（詳細設計15章）。顧客に使う型は必ず `effectivePolicy`（選んだ型、なければ標準）で決める。
- `src/plans.ts` / `src/data/plans.ts`: 長期の計画（詳細設計18章）。週の数え方と状態（停止・組み直し待ちなど）の計算はここだけに置く。週の内容のスキーマは `schemas/plan-weeks/`。顧客に渡す形は `src/tools/client-plan.ts` だけで作る（期の週数・進む条件・変更の理由は渡さず、進行中でなければ週の内容も渡さない）。
- `src/ops/commands.ts`: 運営者CLI（`pnpm ops`）の操作。書き込みは確認文を返してから実行する。`scripts/ops.mjs` は Node での起動と対話だけを持ち、TypeScript をそのまま読むので、ここから読まれるファイルでは型を消すだけでは動かない構文（enum、コンストラクタの引数プロパティなど）を使わない。
- `src/ops/demo-data.ts`: 試用のためのダミー顧客（`demo:seed` / `demo:clear`）。`metrics` / `attributes` / 週の内容のスキーマや顧客まわりのテーブルを変えたら、ここも合わせる（テストで検査）。
- `src/lib/rate-limit.ts`: レート制限。上限値は `wrangler.jsonc` の `ratelimits`。ツール単位は `runTool` の中、利用者の合計とIP単位は `src/index.ts` で数える。ツールを足したら `TOOL_LIMITERS` にも足す。
- `src/cron.ts`: 1時間ごとの掃除と、退会30日後の物理削除。`users` を参照する列を足すときは、削除の順番（CASCADE か、先に消すか）もここで決める。
- `src/lib/monitor.ts` / `src/alerts.ts`: 監視と運営者へのメール通知。件数を D1 の `ops_counters` に1時間単位で数え、Cron が条件を超えたものだけ送る。メールと件数には、利用者や店を表す情報を入れない。
- `src/urgent-notices.ts`: 要対応の記録を担当者とオーナーに知らせるメール（詳細設計17章）。顧客・症状・店を表す情報は入れない。顧客側のツール結果やSKILLでは、通知に触れない。
- `skills/`: SKILL本文。`common/` は `server/discover` の instructions、`domains/` は `get_daily_briefing` で配る業種層（4,000字以内、テストで検査）。front matter の `version` を上げてから変更する。
- `migrations/`: D1マイグレーション。既存ファイルは書き換えず、変更は新しい番号のファイルで追加する。

## 開発とテスト

- Node と pnpm の版は `mise.toml` で固定し、パッケージ管理は pnpm だけを使う（`npm` / `npx` は使わず `pnpm` / `pnpm exec`）。版を上げるときは `mise.toml` と `package.json` の `packageManager` を揃えて変える。
- インストール時のビルドスクリプトは `pnpm-workspace.yaml` の `allowBuilds` で許可したものだけ動く。`ERR_PNPM_IGNORED_BUILDS` が出たら、そのパッケージにビルドが必要かを確かめてから `allowBuilds` に足す。

- テストは `@cloudflare/vitest-plugin` で workerd 上で動き、マイグレーションは毎回適用される。ツールを足したら `test/helpers.ts` の `mcpModern()` で `tools/call` を送るテストを書く（権限外アクセスが `NOT_FOUND` になるケースを必ず含める）。
- 完了の目安: `pnpm test` と `pnpm typecheck` が通ること。PR と `main` では GitHub Actions（`.github/workflows/ci.yml`）が同じものを流す。
- ローカル: `mise install` → `pnpm install` → `cp .dev.vars.example .dev.vars` → `pnpm db:migrate:local` → `pnpm dev`。ログインまで試すには、`.dev.vars` に LINE / Google の開発用の資格情報を入れ、`pnpm ops workspace:create` で招待を発行する。
- テストの認証は `test/helpers.ts` の `accessToken()`（本物のトークンを発行する）。IdPへの通信は `test/oauth.test.ts` の `mockIdp()` で差し替える。
- テストで `Request` を作るときは `Host` ヘッダーを付ける（`createMcpHandler` がHost検証で403を返す）。許可するホストは `PUBLIC_ORIGIN` から決まる。
- ログイン前の画面へ何度も送るテストは `CF-Connecting-IP` に `randomIp()` を付ける（付けないと全テストが同じIPとして数えられ、429になる）。Cron は `pnpm dev --test-scheduled` で起動し、`/__scheduled` を開くと手元で動く。
- `agents` は `@modelcontextprotocol/server` の特定版を peer に要求する。どちらかを上げるときは `pnpm view agents peerDependencies` で揃える版を確認する。

## まだ無いもの（次に作る順）

全21ツール（顧客側6・事業者側15）は実装済み。

長期の計画の1段階目はできている。次は2段階目（`docs/long-term-plan-design.md` 9章の「2段階目に送るもの」）。顧客の振り返りは、同意文の専門家確認のあとに作る。

フェーズ1の実装は一通り済み。公開前に、同意文の専門家確認、本番の設定（`README.md`「デプロイ前の設定」）、実機での LINE / Google ログイン確認が要る。

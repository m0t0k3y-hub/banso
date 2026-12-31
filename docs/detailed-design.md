# **デュアルMCP型 顧客コミュニケーションシステム 詳細設計書**

## **改訂履歴**

| 版 | 日付 | 改訂内容 |
| :---- | :---- | :---- |
| 0.1 | 2026-12-19 | 作成開始。基本設計書v1.2の8章「詳細設計への持ち越し事項」を質問形式で順に確定し、本書に反映する。 |
| 1.0 | 2026-12-19 | 決定1〜14を反映し、実装に直結する事項（共通規約、全テーブル定義、伝言の重なり、全12ツールの入出力、レート制限）を確定。 |
| 1.1 | 2026-12-19 | 決定15（顧客ツール実装時の補足）を反映。引数の検証はツール内で行う（4.1）、`today_totals` は★項目を常に全部返す（4.2）、文字列配列の各要素は100字まで・日付だけの `recorded_at` は拒否（4.3）。 |
| 1.2 | 2026-12-19 | 決定16（`get_contact_guide` の用件別 `draft_items`、4.4）を反映。 |
| 1.3 | 2026-12-19 | 決定17（`get_my_records` の期間指定の既定と境界、毎ページ返す項目、登録日の項目名、4.5）を反映。 |
| 1.4 | 2026-12-19 | 決定18（停止中のワークスペースの顧客が使えるツール、4.1）を反映。 |
| 1.5 | 2026-12-20 | 決定19（認可・招待受諾の補足）を反映し、8章を新設。別エンドポイント向けのトークンは `401` とする（6章）。 |
| 1.6 | 2026-12-20 | 決定20（運営者CLI）を反映し、9章を新設。 |
| 1.7 | 2026-12-20 | 決定21（`list_clients_status` / `get_client_detail` の補足、停止中の店の事業者）を反映（4.1・4.7・4.8・8章）。 |
| 1.8 | 2026-12-20 | 決定22（事業者の書き込みツールの補足）を反映（4.1・4.9〜4.11・4.13）。 |
| 1.9 | 2026-12-20 | 決定23（レート制限とCronの補足）を反映（5章・6章）し、10章を新設。 |
| 1.10 | 2026-12-20 | 決定24（監視と運営者へのメール通知）を反映し、11章を新設。 |
| 1.11 | 2026-12-20 | 決定25（受診を勧めるときの返答、認証失敗のログ）を反映（11章）。 |
| 1.12 | 2026-12-24 | 決定26（伝言を原文のまま表示する、MCP Appsのカード）を反映（4.2）し、12章を新設。 |
| 1.13 | 2026-12-24 | 決定27（体調レベルは記録ごとに判定する）を反映（4.3）。 |
| 1.14 | 2026-12-24 | 決定28（業種層SKILLの構成と内容）を反映し、13章を新設。 |
| 1.15 | 2026-12-26 | 決定29・30（伝言のスタンプ、お店の画像）を反映（2.4・4.2・4.5・4.8・4.10・5章・12章）し、2.6・4.15・14章を新設。 |
| 1.16 | 2026-12-26 | 決定31（伝言・指導方針は、内容を確認してから登録する）を反映（4.1・4.10）。 |
| 1.17 | 2026-12-29 | 決定32（お店の指導方針の型）を反映（4.2・4.5・4.8・5章）し、2.7・4.16〜4.18・15章を新設。 |
| 1.18 | 2026-12-29 | 決定33（伝言の確認とアーカイブ）を反映（2.4・4.2・4.5・4.7・4.8・5章・12章）し、4.19・16章を新設。 |
| 1.19 | 2026-12-29 | 決定34（試用のためのダミー顧客）を反映（9章）。 |
| 1.20 | 2026-12-30 | 決定35（別の店に登録済みのアカウントへの案内）を反映（8章）。 |
| 1.21 | 2026-12-30 | 決定36（どの店の手続きかを示す）を反映（4.7・4.11・8章）。 |
| 1.22 | 2026-12-30 | 決定37（英会話では体調を記録しない）を反映（4.3・8章・9章・13章）。 |
| 1.23 | 2026-12-30 | 決定38（要対応の記録を事業者にメールで知らせる）を反映（2.2・4.3・8章・9章・10章・11章）し、2.8・17章を新設。 |
| 1.24 | 2026-12-31 | 決定39（長期の計画の土台と事業者側のツール）を反映（5章・17章）し、2.9・4.20〜4.23・18章を新設。 |
| 1.25 | 2026-12-31 | 決定40（長期の計画の顧客側）を反映（4.2・4.3・4.5・4.8・4.20・13章）し、18.4〜18.6を新設。 |
| 1.26 | 2026-12-31 | 決定41（事業者側の伝言の確認も、顧客と同じカードで見せる）を反映（4.10・12章）。 |
| 1.27 | 2026-12-31 | 決定42（一覧に長期の計画の状態を示す、ダミー顧客に計画を付ける）を反映（4.7・9章・18.3）。決定ログに決定41を追記。 |
| 1.28 | 2026-12-31 | 決定43（組み直し・再開のあとの休みも数える）を反映（18.3）。 |

## **本書の位置づけ**

基本設計書v1.2（`デュアルMCP型 顧客コミュニケーションシステム 基本設計書.md`）を前提に、実装（Claude Codeでリポジトリ `m0t0k3y-hub/banso` に実装）に直結する事項を確定する。基本設計書と食い違う場合は本書を優先する。

# **1. 共通規約**

| 項目 | 規約 |
| :---- | :---- |
| **ID** | 全テーブルの主キーはUUIDv7（`TEXT`）。作成順に並び、推測されにくい。連番IDは使わない。 |
| **日時の保存** | すべてUTCのISO 8601文字列（例 `2026-12-19T13:20:00Z`）で `TEXT` 列に保存する。 |
| **「今日」の区切り** | ワークスペースごとのタイムゾーン（`workspaces.timezone`、既定 `Asia/Tokyo`）で判定する。「今日の伝言」「未記録日数」などはこの時刻で計算する。 |
| **AIから受け取る日時** | `recorded_at` 等はタイムゾーン付きならUTCに変換、タイムゾーンなしならワークスペースのタイムゾーンの時刻として解釈してからUTCで保存する。 |

# **2. テーブル定義**

D1は外部キー制約が既定で有効。全テーブルに `created_at` / `updated_at`（UTC ISO 8601）を持たせ、`updated_at` はアプリ側で更新する。

## **2.1 表示名の扱い（決定2）**

* 顧客・スタッフ事業者の正式な表示名（`users.display_name`）は、招待時に事業者が入力した名前とする（`create_invite` の必須引数 `display_name`）。オーナーは運営者CLIで招待時に入力する。
* IdP（LINE / Google）の表示名は `users.idp_display_name` に参考情報として保存するだけで、一覧・カルテ・顧客側AIの呼びかけには使わない。
* 顧客の表示名は事業者が `update_client_program` で変更できる。
* このため `invites` に `display_name TEXT NOT NULL` 列を追加する（基本設計書4.4.2の定義を修正）。

## **2.2 workspaces / users / client_profiles（決定3）**

```sql
CREATE TABLE workspaces (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    domain_type TEXT NOT NULL CHECK (domain_type IN ('fitness', 'english', 'beauty_esthetic')),
    timezone TEXT NOT NULL DEFAULT 'Asia/Tokyo',
    line_url TEXT NOT NULL,              -- 公式LINEのURL（6.6）
    phone TEXT,                          -- 任意
    reception_hours TEXT,                -- 任意。例「平日10:00-19:00」
    skill_addendum TEXT CHECK (skill_addendum IS NULL OR length(skill_addendum) <= 2000),
    inactivity_alert_days INTEGER NOT NULL DEFAULT 3,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE users (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    role TEXT NOT NULL CHECK (role IN ('client', 'provider')),
    provider_role TEXT CHECK (provider_role IN ('owner', 'staff')),
    idp TEXT NOT NULL CHECK (idp IN ('line', 'google')),
    idp_sub TEXT NOT NULL,
    display_name TEXT NOT NULL,          -- 招待時に事業者が入力した名前
    idp_display_name TEXT,               -- 参考情報
    email TEXT CHECK (email IS NULL OR role = 'provider'),  -- 事業者のみ。要対応の通知の宛先（17章）
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deactivated')),
    deactivated_at TEXT,
    consented_at TEXT,                   -- 顧客のみ（6.3）
    consent_version TEXT,                -- 顧客のみ
    deactivated_by TEXT REFERENCES users(id),  -- 退会は本人、契約終了は事業者（4.6・4.12）
    deactivation_reason TEXT,            -- 任意・500字まで
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (idp, idp_sub),               -- 1つのIdPアカウントは1ワークスペース・1ロール（フェーズ1）
    CHECK ((role = 'client' AND provider_role IS NULL AND idp = 'line')
        OR (role = 'provider' AND provider_role IS NOT NULL AND idp = 'google'))
);
CREATE INDEX idx_users_workspace ON users (workspace_id, role, status);

CREATE TABLE client_profiles (
    client_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    assigned_provider_id TEXT NOT NULL REFERENCES users(id),
    provider_note TEXT,                  -- 事業者メモ。顧客用エンドポイントでは選択しない（6.5）
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX idx_client_profiles_provider ON client_profiles (workspace_id, assigned_provider_id);
```

* 目標値・業種別の属性（`attributes_json`）は `programs` に置く（2.3）。`client_profiles` は担当と事業者メモだけを持つ。
* 最終記録日時は `daily_logs` の索引から都度算出し、キャッシュ列は持たない。
* スタッフ事業者が退職した場合は `users.status = 'deactivated'` にするだけで物理削除しない（過去の記録・担当履歴の参照先を残すため）。担当顧客が残っている事業者は無効化できず、先に `reassign_client` で付け替える。

## **2.3 programs（決定4：追記型の版管理）**

目標値・指導方針は更新のたびに新しい版を1行追加し、最新版を現在の目標とする。上書き・削除はしない（顧客の物理削除時のみCASCADEで消える）。

```sql
CREATE TABLE programs (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    client_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,            -- 顧客ごとに1から連番
    attributes_json TEXT NOT NULL,       -- 業種別JSON Schemaで検証する目標値・属性（顧客にも渡る）
    plan_text TEXT,                      -- 指導メニュー・方針の本文（顧客にも渡る）
    changed_by TEXT NOT NULL REFERENCES users(id),
    change_reason TEXT,                  -- 任意
    created_at TEXT NOT NULL,
    UNIQUE (client_id, version)
);
```

* 現在の目標 = `client_id` ごとに `version` が最大の行。
* `get_daily_briefing` は最新版のみ返す。`get_client_detail` は最新版と直近の変更履歴（版ごとの変更点）を返す。
* `update_client_program` の2段階確認（基本設計4.3.6）の1回目では「現在の値 → 新しい値」をプレビューする。
* 同時更新で `version` が衝突した場合は `UNIQUE` 制約違反となり、エラーを返して最新版から取り直させる。
* 顧客招待の受諾時に、空の `attributes_json`（`{}`）で版1を作成する。

## **2.4 timed_messages（決定5・6）**

```sql
CREATE TABLE timed_messages (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    client_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('direct_note', 'ai_guidance')),
    body TEXT NOT NULL CHECK (length(body) <= 500),
    valid_from TEXT NOT NULL,
    valid_until TEXT NOT NULL,           -- 必須。登録時点から最長90日先（アプリで検証）
    created_by TEXT NOT NULL REFERENCES users(id),
    revoked_at TEXT,                     -- 取り消し日時。行は消さない
    revoked_by TEXT REFERENCES users(id),
    created_at TEXT NOT NULL,
    stamp TEXT CHECK (stamp IS NULL OR kind = 'direct_note'), -- 14章。共通スタンプの id か workspace_stamps.id
    confirmed_at TEXT CHECK (confirmed_at IS NULL OR kind = 'direct_note'), -- 16章。顧客が確認した日時
    CHECK (valid_from < valid_until)
);
CREATE INDEX idx_timed_messages_client ON timed_messages (workspace_id, client_id, kind, valid_until);
```

* **取り消し（決定6）**: `set_timed_message` の `action` を `create` / `revoke` とし、`revoke` は伝言IDを指定して `revoked_at` / `revoked_by` を記録する。修正は「取り消し＋新規登録」で行い、編集機能は作らない。有効な伝言の一覧は `get_client_detail` が伝言IDつきで返す。
* **全顧客向けのお知らせ**: フェーズ1では作らない（公式LINEの一斉配信を使う）。要望があればオーナー限定機能として追加する。

## **2.5 invites（基本設計4.4.2からの修正）**

基本設計書の定義に `display_name`（決定2）と `created_at` を追加する。

```sql
CREATE TABLE invites (
    token_hash TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    role TEXT NOT NULL CHECK (role IN ('client', 'provider')),
    provider_role TEXT CHECK (provider_role IN ('owner', 'staff')),
    display_name TEXT NOT NULL,
    assigned_provider_id TEXT REFERENCES users(id),
    created_by TEXT REFERENCES users(id),  -- 運営者CLI発行時はNULL
    expires_at TEXT NOT NULL,
    used_at TEXT,
    used_by TEXT REFERENCES users(id),
    created_at TEXT NOT NULL
);
```

`daily_logs`（基本設計6.4）と `idempotency_keys`（基本設計4.3.4）は基本設計書の定義を使い、日時列の型のみ `TEXT`（UTC ISO 8601）に読み替える。`daily_logs.client_id` と `idempotency_keys.user_id` には `ON DELETE CASCADE` を付ける。

## **2.6 workspace_stamps（決定30）**

```sql
CREATE TABLE workspace_stamps (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 12),
    image BLOB CHECK (image IS NULL OR length(image) <= 524288),  -- PNG
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    deleted_at TEXT,
    CHECK ((image IS NULL) = (deleted_at IS NOT NULL))
);
CREATE INDEX idx_workspace_stamps_workspace ON workspace_stamps (workspace_id, deleted_at);
```

* 画像は縮小済みで小さいため、別の保存先（R2など）を増やさずD1に置く。
* 削除は画像を `NULL` にして `deleted_at` を記録する。送信済みの伝言が言葉（`label`）を参照するので、行は残す。

## **2.7 guidance_policies / guidance_policy_versions（決定32）**

```sql
CREATE TABLE guidance_policies (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 30),
    is_standard INTEGER NOT NULL DEFAULT 0 CHECK (is_standard IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT,
    CHECK (is_standard = 0 OR deleted_at IS NULL)
);
CREATE UNIQUE INDEX idx_guidance_policies_name ON guidance_policies (workspace_id, name) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX idx_guidance_policies_standard ON guidance_policies (workspace_id) WHERE is_standard = 1;

CREATE TABLE guidance_policy_versions (
    policy_id TEXT NOT NULL REFERENCES guidance_policies(id),
    version INTEGER NOT NULL,
    name TEXT NOT NULL,
    body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
    changed_by TEXT NOT NULL REFERENCES users(id),
    change_reason TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (policy_id, version)
);

ALTER TABLE client_profiles ADD COLUMN guidance_policy_id TEXT REFERENCES guidance_policies(id);
CREATE INDEX idx_client_profiles_policy ON client_profiles (guidance_policy_id);
```

* 本文は追記型の版管理とし、`version` が最大の行を使う。標準の指定だけを変えたときは版を増やさない。
* `client_profiles.guidance_policy_id` は顧客に選んだ型。`NULL` なら標準を使う。
* 型は店のもので、顧客の物理削除では消えない。型の削除は `deleted_at` を記録し、選んでいた顧客（退会済みを含む）の選択を `NULL` に戻す。

## **2.8 urgent_notices（決定38）**

```sql
CREATE TABLE urgent_notices (
    client_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    attempted_at TEXT,                   -- 送信を始めた日時。二重送信を防ぐ
    sent_at TEXT,
    PRIMARY KEY (client_id, recipient_id, created_at)
);
```

* 送る相手ごとに1行。症状や記録のIDは入れない。24時間で消す（17章）。

## **2.9 plans / plan_versions / plan_weeks / plan_pauses（決定39）**

長期の計画。決まりは18章。

```sql
CREATE TABLE plans (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    client_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    start_date TEXT NOT NULL,            -- 店の日付（YYYY-MM-DD）
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    ended_at TEXT,
    ended_by TEXT REFERENCES users(id)
);
CREATE UNIQUE INDEX idx_plans_active ON plans (client_id) WHERE ended_at IS NULL;
CREATE INDEX idx_plans_client ON plans (workspace_id, client_id);

-- 全体と期。変更のたびに1行足す
CREATE TABLE plan_versions (
    plan_id TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    body_json TEXT NOT NULL,             -- src/plans.ts の PlanBody
    changed_by TEXT NOT NULL REFERENCES users(id),
    change_reason TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (plan_id, version)
);

-- 週の内容。変更のたびに1行足す
CREATE TABLE plan_weeks (
    id TEXT PRIMARY KEY,
    plan_id TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    effective_from TEXT NOT NULL,        -- 店の日付。この日から有効
    phase_no INTEGER NOT NULL,           -- 1から
    body_json TEXT NOT NULL,             -- schemas/plan-weeks/
    changed_by TEXT NOT NULL REFERENCES users(id),
    change_reason TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (plan_id, version)
);
CREATE INDEX idx_plan_weeks_effective ON plan_weeks (plan_id, effective_from, version);

CREATE TABLE plan_pauses (
    id TEXT PRIMARY KEY,
    plan_id TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
    reason TEXT NOT NULL CHECK (reason IN ('urgent', 'provider')),
    paused_at TEXT NOT NULL,
    paused_by TEXT REFERENCES users(id), -- 要対応で自動的に止めたときは NULL
    resumed_at TEXT,
    resumed_by TEXT REFERENCES users(id),
    CHECK ((reason = 'provider') = (paused_by IS NOT NULL)),
    CHECK ((resumed_at IS NULL) = (resumed_by IS NULL))
);
CREATE UNIQUE INDEX idx_plan_pauses_open ON plan_pauses (plan_id) WHERE resumed_at IS NULL;

ALTER TABLE daily_logs ADD COLUMN plan_week_id TEXT REFERENCES plan_weeks(id) ON DELETE SET NULL;
ALTER TABLE daily_logs ADD COLUMN plan_light INTEGER NOT NULL DEFAULT 0 CHECK (plan_light IN (0, 1));
```

* 有効な計画（`ended_at` が `NULL`）と、開いている停止（`resumed_at` が `NULL`）は、それぞれ1つまで（部分一意インデックス）。
* 顧客の物理削除で、すべて一緒に消える。`changed_by` などは事業者だけを指す。
* `daily_logs` の2列は、記録との照合（次の段階）で使う。

# **3. 伝言・指導方針が重なった場合の扱い（決定5）**

伝言（`direct_note`）と指導方針（`ai_guidance`）は別々の行として `timed_messages` に保存する。テーブル定義は取り消し方法の決定後に2.4へ記載する。

| 項目 | 規則 |
| :---- | :---- |
| **重なり** | 有効期間内（`valid_from <= 現在 < valid_until`、取り消し済みを除く）のものはすべて有効。`get_daily_briefing` は種類ごとに登録日時の降順で返す。 |
| **食い違い** | 指導方針どうしが矛盾する場合は新しいほうを優先するよう顧客用SKILL（共通層）に明記する。ただし安全ルールを緩める指示は新しくても無効（基本設計6.2）。 |
| **上限** | 1顧客あたり、同時に有効なものは種類ごとに5件まで。6件目の登録は `isError: true` で拒否し、「古いものを取り消すか期限を短くしてください」と返して事業者側AIに整理させる。将来開始予定のものも、期間が重なる時点の件数で判定する。 |
| **確認済みの伝言** | 顧客が確認した伝言（16章）も、期間中は有効なものとして件数に数える。 |
| **本文** | 1件500文字まで。 |
| **期間** | `valid_until` は必須で、登録時点から最長90日先まで。`valid_from` を省略した場合は登録時点から。 |

# **4. ツールの入出力スキーマ**

## **4.1 全ツール共通の規約（決定7）**

| 項目 | 規約 |
| :---- | :---- |
| **戻り値** | 各ツールに `outputSchema` を定義し、`structuredContent` で返す。構造化データを読まないクライアント向けに、同じ内容を短い日本語の説明＋JSONの `text` コンテンツでも返す。 |
| **エラー** | `isError: true` とし、`structuredContent` に `error_code`、利用者向け `message`、AI向けの直し方 `fix_hint`、問題のある項目名の配列 `fields` を返す。 |
| **エラーコード** | `VALIDATION_FAILED`（引数・JSON Schema不適合）、`LIMIT_EXCEEDED`（件数上限）、`NOT_FOUND`（存在しない・権限外。両者を区別しない）、`CONFIRM_INVALID`（確認トークンの期限切れ・引数不一致）、`CONFLICT`（版の衝突など）、`FORBIDDEN_ACTION`（スタッフがオーナー専用操作を実行など）、`RATE_LIMITED`（ツール単位の回数制限超過。`retry_after_sec` を付ける）。 |
| **顧客の指定** | 事業者側ツールは `client_id` で顧客を指定する。名前からIDを得るため `list_clients_status` に名前の部分一致検索 `name_query` を設ける。 |
| **ページング** | 一覧系は既定20件・最大100件（`limit`）。続きは戻り値の `next_cursor` を次の呼び出しの `cursor` に渡す。`cursor` は不透明な文字列（内部的には並び順キーをBase64化したもの）。 |
| **引数の検証** | SDKにはどんな引数も受け取る広いスキーマを渡し、ツールの中で厳密なスキーマで検証する。引数の形の誤り（必須の欠落、型・件数・文字数の違反など）も `VALIDATION_FAILED` の共通形で返すため（SDKに弾かせると共通形にならない）。`tools/list` に出す引数の定義は、厳密なスキーマから作ったJSON Schemaを載せ、型・上限・必須・説明を省かない。 |
| **停止中のワークスペース（顧客側）** | `workspaces.status = 'suspended'` の間、顧客側ツールは `NOT_FOUND` を返す。ただし `get_my_records` と `request_withdrawal` は停止中も使える（本人の開示と削除の求めに応えるため）。 |
| **停止中のワークスペース（事業者側）** | 停止中は、閲覧を含むすべての事業者側ツールが `NOT_FOUND` を返す。無効化された事業者も同じ。 |
| **冪等性・2段階確認** | 書き込み系は任意引数 `idempotency_key`、確認が必要な操作は任意引数 `confirm_token` を持つ（基本設計4.3.4・4.3.6）。2段階確認の1回目はエラーではなく通常結果（`status: "confirmation_required"`、`preview`、`confirm_token`、`expires_at`）で返す。 |
| **確認後の状態の変化** | 事業者側の2段階確認では、確認文の前提になった状態（目標の版、担当替えの対象など）も `confirm_token` の署名に含める。確認のあとで変わっていれば `CONFIRM_INVALID` とし、確認からやり直す。 |
| **退会済みの顧客への書き込み** | 退会・契約終了済みの顧客を対象にした書き込みは `CONFLICT` で拒否し、復旧は運営者へ依頼するよう案内する。 |
| **同じ内容の繰り返し** | 「この値にする」だけの操作（メモ・表示名の変更、伝言の取り消し）には自動の冪等キーを使わない。伝言の登録は、取り消したあとなら同じ内容でもすぐに登録し直せる。 |

## **4.2 get_daily_briefing（顧客・決定8）**

**引数**: なし（顧客はトークンから特定）。読み取り専用（`readOnlyHint: true`）。

**戻り値（structuredContent）の例**

```json
{
  "client": { "display_name": "佐藤 花子", "provider_name": "田中 健", "today": "2026-12-19", "timezone": "Asia/Tokyo" },
  "instructions": [
    { "priority": 1, "source": "運営者・安全ルール", "version": "common-1.0.0", "text": "..." },
    { "priority": 2, "source": "運営者・業種別（fitness）", "version": "fitness-1.0.0", "text": "..." },
    { "priority": 3, "source": "店の追記", "text": "..." },
    { "priority": 4, "source": "担当事業者・AIへの指導方針", "items": [
      { "id": "...", "text": "膝に配慮し自重メニューのみ提案", "valid_until": "2026-12-24T15:00:00Z" } ] },
    { "priority": 5, "source": "お店の指導方針（標準）", "version": "3", "text": "..." }
  ],
  "program": { "version": 3, "attributes": { "target_kcal": 2100, "protein_g": 140 }, "plan_text": "...", "updated_at": "..." },
  "direct_notes_display": "shown_in_card",
  "direct_notes": [ { "id": "...", "text": "水曜まで膝に負担のかかる種目は控えましょう", "valid_until": "...", "stamp": { "id": "takecare", "label": "お大事に", "emoji": "🩹", "image_url": null } } ],
  "confirmed_notes": [ { "id": "...", "text": "今週は塩分を控えめに", "valid_until": "..." } ],
  "recent_logs": [ { "recorded_at": "...", "category": "meal", "summary": "...", "condition_level": "normal", "metrics": { "kcal": 650 } } ],
  "today_totals": { "kcal": 1250, "protein_g": 72, "fat_g": 40, "carb_g": 150 }
}
```

* `instructions`: 指示の5層を優先度・書き手・版つきで返す（基本設計6.2）。店の追記がない場合、優先度3は省く。優先度5はその顧客に使う型（15章）で、なければ省く。指導方針は新しい順・最大5件。
* `plan`: 長期の計画（18.6）。なければ `null`。
* `direct_notes`: 有効で、顧客がまだ確認していない伝言を新しい順（`confirmed_notes` と合わせて最大5件）。`stamp` は添えられたスタンプ（14章）で、なければ `null`。
* `confirmed_notes`: 有効で、顧客が確認済みの伝言（16章）。顧客には見せず、AIが内容に反する助言をしないための参考情報として渡す。
* `direct_notes_display`: 伝言の見せ方（決定26、12章）。`shown_in_card`＝画面のカードに原文のまま表示済み、`quote_in_reply`＝AIが返答の最初に引用で表示する。
* 結果の文章（`content` のテキスト）は伝言の見せ方で出し分ける（12章）。
* `recent_logs`: 直近7日（ワークスペースの日付基準）の記録を新しい順・最大20件。`summary`・`category`・`condition_level`・`metrics` のみの簡潔な形。
* `today_totals`: 今日の記録のうち、業種別スキーマで「1日で合計する項目」（4.3）に指定された数値の合計。サーバーは足し算のみ行う。業種の★項目は記録がなくても常にすべて返し、値は0とする（例のfitnessでは `duration_min` も含まれる）。
* 業種層SKILLは毎回全文を送る。業種層の本文は4,000文字以内とし、リポジトリのテストで超過を検出する。

## **4.3 record_daily_activity（顧客・決定9）**

**引数**

| 引数 | 型 | 必須 | 内容 |
| :---- | :---- | :---- | :---- |
| `entries` | array（1〜10件） | ○ | 記録の配列。1件でも不適合なら全件保存しない（D1の `batch` で一括INSERT）。 |
| `entries[].recorded_at` | string（ISO 8601） | — | 出来事の日時。省略時は現在。タイムゾーンなしはワークスペースの時刻（1章）。未来日時（現在+1時間超）と30日より前は拒否。日付だけ（例 `2026-12-19`）は時刻が分からないため拒否する。 |
| `entries[].category` | string | ○ | 業種ごとの許可値（下表）。 |
| `entries[].summary` | string（1〜1,000文字） | ○ | 顧客側AIが書く要約。 |
| `entries[].metrics` | object | — | カテゴリごとのJSON Schema（下表）。項目はすべて任意。定義外の項目は拒否（`additionalProperties: false`）。 |
| `entries[].condition_level` | `normal` / `caution` / `urgent` | ○ | 体調レベル（基本設計6.4）。その記録の内容だけで判定し、同じ会話のほかの出来事や以前の記録の体調は引き継がない（決定27）。詳しい基準は業種層SKILLに書く。体調を記録しない業種（english、13章）では、送られた値によらず `normal` で保存する。 |
| `entries[].plan_light` | boolean | — | 長期の計画を軽めに行ったか（18.4）。運動・学習の記録だけに使える。省略時は `false`。 |
| `idempotency_key` | string（UUID） | — | 基本設計4.3.4。 |

**業種別 metrics（★＝1日で合計する項目。`today_totals` の対象）**

| 業種 | category | 項目（型・範囲） |
| :---- | :---- | :---- |
| fitness | `meal` | `meal_type`（`breakfast`/`lunch`/`dinner`/`snack`）、`menu`（string[]・各100字・最大20件）、★`kcal`（0〜5000）、★`protein_g`・★`fat_g`・★`carb_g`（各0〜500） |
| fitness | `exercise` | `exercises`（配列・最大30件：`name` string必須、`sets` 1〜50、`reps` 1〜1000、`weight_kg` 0〜500、`duration_min` 0〜600、`duration_sec` 1〜3600の整数、`item_no` 1〜20の整数）、★`duration_min`（0〜600） |
| fitness | `body` | `weight_kg`（20〜300）、`body_fat_pct`（1〜70） |
| fitness / beauty_esthetic | `condition` | `body_parts`（string[]・最大10件）、`pain_level`（0〜10の整数）、`symptoms`（string[]・最大10件） |
| english | `study` | ★`study_min`（0〜600）、`activity`（`vocabulary`/`grammar`/`listening`/`speaking`/`reading`/`writing`/`shadowing`/`other`）、★`words_learned`（0〜1000）、`item_no`（1〜20の整数）、`item_done`（真偽値）、`correct`・`questions`（各0〜1000の整数。正答数は問題数以下） |
| beauty_esthetic | `homecare` | `steps`（string[]・最大20件）、`products`（string[]・最大20件） |
| beauty_esthetic | `skin` | `moisture_self`（1〜5の整数）、`concerns`（string[]・最大10件） |

* スキーマはリポジトリ内に業種ごとのJSON Schemaファイル（`schemas/metrics/`）として置き、`x-daily-sum: true` で★の項目を示す。数値は小数可（範囲内）、上記で「整数」としたもののみ整数。
* 文字列の配列（`body_parts`・`symptoms`・`steps`・`products`・`concerns`）の各要素と、`exercises[].name` は100字まで。

**戻り値**

```json
{
  "saved": [ { "id": "...", "category": "meal", "recorded_at": "..." } ],
  "today_totals": { "kcal": 1900, "protein_g": 112, "fat_g": 60, "carb_g": 230 },
  "follow_up": "urgent の記録があります。get_contact_guide を呼び、担当事業者への連絡を案内してください。医療が必要と思われる場合は受診を先に勧めてください。"
}
```

* `follow_up` は `urgent` を含む場合のみ付ける。体調を記録しない業種では、体調レベルを保存していないことと、受診の案内だけを返す。長期の計画が止まっているときは、担当者が再開するまで止まっていることを足す（18.5）。

## **4.4 get_contact_guide（顧客・決定10）**

* **引数**: `reason`（`reschedule` / `condition` / `other`、任意。省略時 `other`）。読み取り専用。
* **戻り値**: `line_url`、`phone`（登録時のみ）、`reception_hours`（登録時のみ）、`provider_name`、`draft_items`（下書きに含める項目。例: `["氏名", "発生日時", "症状", "予約の希望"]`。`reason` に応じて出し分け）、`medical_first`（`reason = condition` のときのみ。「強い痛み・腫れ・しびれ・出血・呼吸の異常など医療が必要と思われる場合は、LINE連絡より先に受診を勧め、緊急時は119番通報を促すこと」）。
* 受付時間内かどうかの判定はサーバーでは行わない（自由記述のため）。連絡文の下書きは顧客側AIが作成する。

**用件別の `draft_items`（決定16）**

| `reason` | `draft_items` |
| :---- | :---- |
| `reschedule`（予約の変更） | 氏名、現在の予約日時、変更後の希望日時（候補を複数） |
| `condition`（体調・ケガ・肌トラブル） | 氏名、発生日時、症状（部位・痛みの程度・経過）、予約の希望 |
| `other`（その他） | 氏名、用件 |

## **4.5 get_my_records（顧客・決定10）**

* **引数**: `from` / `to`（任意。日付またはISO 8601）、`category`（任意）、`limit`（既定20・最大100）、`cursor`。読み取り専用。
* **戻り値**: `profile`（表示名、担当事業者名、登録日）、`consent`（`consented_at`、`consent_version`）、`program`（最新版）、`active_messages`（有効な伝言・指導方針。スタンプと、伝言を確認した日時 `confirmed_at` を含む。確認済みの伝言も返す）、`guidance_policy`（使っているお店の指導方針の名前と本文。15章）、`logs`（新しい順。全項目）、`next_cursor`。
* 期間（決定17）: `from` / `to` を両方省略した場合は全期間を返す（開示請求に応えるため。`get_client_detail` の既定30日とは揃えない）。`from` はその時点を含む。`to` は日付ならその日の終わりまで、日時ならその時刻（秒）までを含む。
* `profile`・`consent`・`program`・`active_messages` は2ページ目以降も毎回返す。登録日の項目名は `registered_at`（`users.created_at`）。
* `plan`: 長期の計画（18.6）。開示のためのものなので、停止中でも週の内容を返す。`logs` には `plan_light` を含む。
* 事業者メモ（`provider_note`）は返さない（基本設計6.5）。

## **4.6 request_withdrawal（顧客・決定10）**

* **引数**: `reason`（任意・500字まで）、`confirm_token`（任意）、`idempotency_key`（任意）。`destructiveHint: true`。
* **1回目（`confirm_token` なし）**: `error_code` は使わず通常結果で `status: "confirmation_required"`、`preview`（「アカウントを無効にし、2027-01-18に記録をすべて削除します。取り消しは削除日までに運営者へ依頼してください」）、`confirm_token`、`expires_at` を返す。
* **2回目**: `users.status = 'deactivated'`、`deactivated_at`、`deactivation_reason` を記録し、KVのグラント・トークンを失効させる。戻り値は `status: "deactivated"`、`deletion_scheduled_at`。
* 退会理由は担当事業者が `list_clients_status` / `get_client_detail` で閲覧できる。
* このため `users` に `deactivation_reason TEXT` と `deactivated_by TEXT REFERENCES users(id)`（退会は本人、契約終了は事業者）を追加する。

## **4.7 list_clients_status（事業者・決定11）**

* **引数**: `name_query`（任意・表示名の部分一致）、`alert_only`（任意・既定false）、`status`（`active` / `deactivated` / `all`、既定 `active`）、`assigned_provider_id`（任意・オーナーのみ。スタッフが指定すると `FORBIDDEN_ACTION`）、`limit`、`cursor`。読み取り専用。
* **スコープ**: スタッフは自分の担当顧客のみ、オーナーはワークスペース全顧客（基本設計6.1）。
* **戻り値（全体）**: `workspace_name`（いまつながっている店の名前。結果の文章にも入れる。決定36）、`clients`、`next_cursor`。
* **戻り値（顧客ごと）**: `client_id`、`display_name`、`assigned_provider`（ID・名前）、`last_recorded_at`、`days_since_last_record`、`alert`（`urgent` / `caution` / `inactive` / `null`）、`latest_alert_summary`（直近7日の最も重い記録の `summary` 先頭100字）、`unconfirmed_notes`（有効な伝言のうち、顧客がまだ確認していない件数。16章）、`plan_status`（長期の計画の状態。18.3。退会済みは `null`、計画を使えない業種では常に `none`）、`status`。退会済み・契約終了の顧客は `deactivated_at`、`deletion_scheduled_at`、`deactivation_reason`、`deactivated_by_role`（`client` / `provider`）を付ける。
* **アラート判定**: 直近7日に `urgent` → `urgent`、直近7日に `caution` → `caution`、最終記録から `workspaces.inactivity_alert_days` 日以上（記録が一度もない場合は登録日から）→ `inactive`。
* **計画の停止・組み直し待ち（決定42）**: `plan_status` が `paused` か `rebuild` の人は `caution` の次に並べ、`alert_only` と「注意が必要な人」の人数にも含める。`urgent` の表示は7日で消えるが、停止は再開まで続くため。この区分の人も、記録が途切れていれば `alert` は `inactive` になる。
* **並び順**: `urgent` → `caution` → 計画が停止中か組み直し待ち → `inactive` → その他。同じ区分内は最終記録が新しい順（`inactive` は古い順）。
* **日数の数え方**: すべて店の日付で数える。「直近7日」は今日を含む7日間。`inactive` は、最終記録の日（なければ登録日）から今日までの日数が `inactivity_alert_days` 以上のとき。記録が一度もない顧客の `days_since_last_record` は `null`。
* **退会済みの顧客**: アラートは付けず、`all` では最後に並べる。退会・契約終了から30日を過ぎた顧客は、物理削除の前でも一覧・カルテに出さない（`NOT_FOUND`）。
* **名前の検索**: 空白（半角・全角）の有無と、英字の大文字・小文字を区別しない。

## **4.8 get_client_detail（事業者・決定11）**

* **引数**: `client_id`（必須）、`from` / `to`（任意。既定は直近30日）、`category`（任意）、`limit`（既定20・最大100）、`cursor`、`trend_days`（任意・既定30・最大90）。読み取り専用。
* **戻り値**:
  * `profile`: 表示名、担当事業者、状態、登録日、同意日時（退会情報は4.7と同じ項目）
  * `provider_note`
  * `active_messages`: 有効な伝言・指導方針（`id`、`kind`、`body`、`stamp`、`valid_from`、`valid_until`、登録者、`confirmed_at`＝顧客が伝言を確認した日時。`null` は未確認で、指導方針では常に `null`）。取り消しと、確認状況を見るのに使う。
  * `guidance_policy`: 使っているお店の指導方針の型（`id`・`name`・`version`・`selected`。`selected` が `false` なら標準）。型がなければ `null`。
  * `program`: 最新版、および直近5版の履歴（版ごとに `changed_by`、`change_reason`、`created_at`、変更された項目の「旧値 → 新値」）。変更点はサーバーが前の版との差分で算出する。
  * `logs`: 期間内の記録（新しい順・全項目）、`next_cursor`
  * `trends`: 日ごとの集計。★項目（4.3）は日合計、`weight_kg`・`body_fat_pct`・`moisture_self` はその日の最新値、`condition_level` はその日の最も重い値。記録のない日は含めず、記録のない項目は `0` とせず省く。範囲は常に今日までの `trend_days` 日間で、`from` / `to` / `category` の影響を受けない。最新値を使う項目は、スキーマに `x-daily-latest: true` で示す。

## **4.9 update_client_program（事業者・決定12）**

* **引数**: `client_id`（必須）、`attributes`（任意・部分更新）、`plan_text`（任意・2,000字まで）、`provider_note`（任意・2,000字まで）、`display_name`（任意・50字まで）、`change_reason`（任意・200字まで）、`confirm_token`、`idempotency_key`。
* **部分更新**: `attributes` は渡した項目だけを書き換え、値に `null` を渡した項目は削除する。マージ後の全体を業種別スキーマ（下表）で検証する。
* **削除**: `plan_text`・`provider_note` は `null` か空文字で削除する。`attributes` の文字列配列の各要素は100字まで。
* **2段階確認**: `attributes` または `plan_text` を変更する場合のみ。1回目は変更項目ごとの「現在の値 → 新しい値」をプレビューする。2回目で `programs` に新しい版を追加する（2.3）。
* **確認なしで即反映**: `provider_note`・`display_name` だけの変更は確認なし・版も増やさない（`client_profiles` / `users` を更新）。両方を含む呼び出しは、全体を2段階確認の対象にする。
* `destructiveHint: true`。

**業種別 attributes（目標値・属性）**。定義外の項目は拒否。すべて任意。

| 業種 | 項目（型・範囲） |
| :---- | :---- |
| fitness | `target_kcal`（500〜5000）、`target_protein_g`・`target_fat_g`・`target_carb_g`（各0〜500）、`target_weight_kg`（20〜300）、`injuries`（string[]・最大10件）、`training_days_per_week`（0〜7の整数） |
| english | `target_cefr`（`A1`/`A2`/`B1`/`B2`/`C1`/`C2`）、`target_daily_study_min`（0〜600）、`weaknesses`（string[]・最大10件）、`exam_goal`（string・100字。例「TOEIC 800点 2027年6月」） |
| beauty_esthetic | `skin_type`（string・50字）、`current_regimen`（string[]・最大20件）、`recent_treatment`（string・100字）、`recent_treatment_date`（日付）、`allergies`（string[]・最大20件） |

## **4.10 set_timed_message（事業者・決定12）**

* **引数**: `action`（`create` / `revoke`、必須）、`confirm_token`（`create` の2回目だけ）、`idempotency_key`。
  * `create`: `client_id`、`kind`（`direct_note` / `ai_guidance`）、`body`（500字まで）、`stamp`（任意・`direct_note` だけ。14章）、`valid_from`（任意・省略時は現在）、`valid_until`（必須・最長90日先）。
  * 期間の指定: `valid_until` が日付ならその日の終わりまで、日時ならその時刻まで。過去の `valid_from` は登録した時点に直す。上限は、登録した日から90日後の日の終わり。
  * `revoke`: `message_id`。
* **2段階確認（決定31）**: `create` は、伝言・指導方針のどちらも2回に分けて呼ぶ。AIが書いた文面を、事業者が見ないまま顧客に届けないため。
  * 1回目は登録せず、宛先の表示名・本文の原文・スタンプ・期間を `preview` で返す。入力の誤りや件数の上限も、この時点で返す。
  * 伝言（`direct_note`）の1回目は、カードに出す内容を `card` でも返し、顧客に届くのと同じカードで見せる（決定41、12章）。
  * 2回目は同じ引数に `confirm_token` を付けて呼び、登録する。文面などの引数を変えたとき、確認文に出した表示名・スタンプの言葉・期限が確認のあとで変わったときは `CONFIRM_INVALID` とし、確認からやり直す。
  * 同じ `confirm_token` での再送は、保存済みの結果を返す（二重に登録しない）。確認し直した登録は、同じ内容でも別の伝言になる。
  * `revoke` は確認なし（顧客に新しい内容が届かないため）。
* `destructiveHint: true`（AIアプリ側の確認も併用する）。上限・重なりは3章。
* **戻り値**: `create` の1回目は4.1の確認の形。2回目は登録した伝言（`id` を含む）と、その顧客の現在の有効件数（種類別）。`revoke` は取り消した伝言の `id` と `revoked_at`。
* ツール説明に「`ai_guidance` は顧客が読む可能性がある。内部メモは `update_client_program` の `provider_note` を使うこと」と書く（基本設計6.5）。

## **4.11 create_invite（事業者・決定12）**

* **引数**: `invite_type`（`client` / `staff`、必須）、`display_name`（必須・50字まで）、`assigned_provider_id`（任意・顧客招待でオーナーのみ指定可。省略時は発行者）、`idempotency_key`。
* **権限**: `staff` 招待はオーナーのみ（スタッフは `FORBIDDEN_ACTION`）。
* **トークン**: 32バイトの乱数をBase64URL化。D1にはSHA-256ハッシュのみ保存。有効期限7日・1回限り（基本設計4.4.2）。
* **戻り値**: `invite_url`（例 `https://<ホスト>/invite/<token>`）、`expires_at`、`display_name`、`invite_type`、`workspace_name`（招待する店の名前。結果の文章にも入れ、AIに伝えさせる。決定36）。URLは発行時に一度だけ返し、再表示はできない（紛失時は再発行。古い招待は期限切れまで有効）。
* 冪等キーで再送された場合も、保存済み結果（同じURL）を返せるよう、`idempotency_keys.result_json` にはURLを含めて保存する（24時間で削除）。
* `idempotency_key` を省略した場合、10分以内の同じ引数の呼び出しは再送とみなして同じURLを返す。同姓同名の別の人には、AIが別の `idempotency_key` を付ける（ツールの説明に書く）。

## **4.12 end_client_contract（事業者・決定13）**

* **引数**: `client_id`（必須）、`reason`（任意・500字まで）、`confirm_token`、`idempotency_key`。`destructiveHint: true`。
* **権限**: スタッフは自分の担当顧客、オーナーはワークスペース全顧客。
* **動作**: 4.6の退会と同じ2段階確認。2回目で `users.status = 'deactivated'`、`deactivated_at`、`deactivated_by`（事業者）、`deactivation_reason` を記録し、顧客のKVグラント・トークンを失効させる。30日後に物理削除（基本設計6.3）。
* **顧客への通知**: サーバーからは送らない。顧客が次に接続・認可しようとした際、認可画面に「契約が終了しています。お店にお問い合わせください」と表示する。

## **4.13 reassign_client（オーナーのみ・決定13）**

* **引数**: `client_id` または `from_provider_id` のどちらか一方（必須）、`to_provider_id`（必須）、`confirm_token`、`idempotency_key`。`destructiveHint: true`。
* **一括替え**: `from_provider_id` を指定すると、その事業者が担当する有効な顧客全員を `to_provider_id` へ付け替える（スタッフの退職・休暇用）。
* **2段階確認**: 1回目のプレビューに対象顧客の一覧（表示名）と件数、替え元・替え先の名前を出す。一括替えの `confirm_token` は対象顧客IDの集合のハッシュも含め、確認後に対象が変わっていたら `CONFIRM_INVALID` で拒否する。
* **検証**: 替え先は同じワークスペースの `status = 'active'` の事業者に限る。スタッフが呼ぶと `FORBIDDEN_ACTION`。

## **4.14 スタッフ事業者の無効化（決定13）**

フェーズ1ではツールを作らず、運営者CLIで行う。担当顧客が残っている場合は無効化を拒否する（2.2）。フェーズ2でオーナー用ツールとして追加する。

## **4.15 list_stamps（事業者・決定30）**

* **引数**: `include_manage_link`（任意・既定false）。読み取り専用。
* **戻り値**: `common_stamps`（`id`・`label`・`emoji`・`use`＝使いどころ）、`shop_stamps`（`id`・`label`・`created_by`＝登録者の名前）、`shop_stamps_limit`、`manage_link`（`url`・`expires_at`。引数で頼んだときだけ）。
* お店の画像は、担当に関係なく店の事業者全員に見せる。

## **4.16 list_guidance_policies（事業者・決定32）**

* **引数**: `policy_id`（任意）。読み取り専用。
* **戻り値**: `policies`（標準を先頭に、`id`・`name`・`is_standard`・`excerpt`＝本文の先頭100字・`version`・`updated_at`・`client_count`）、`policies_limit`。`policy_id` を指定すると `detail`（本文の全文と直近5版の `history`。版ごとに名前・本文・変更者・理由・日時）も返す。
* 型は店の事業者全員に見せる。`client_count` は見てよい範囲の有効な顧客だけを数え、標準には型を選んでいない顧客を含む。

## **4.17 manage_guidance_policy（オーナーのみ・決定32）**

* **引数**: `action`（`create` / `update` / `delete`、必須）、`policy_id`（`update`・`delete` で必須）、`name`（30字まで）、`body`（2,000字まで）、`is_standard`（任意）、`change_reason`（任意・200字まで）、`confirm_token`、`idempotency_key`。`destructiveHint: true`。
* **権限**: オーナーのみ（スタッフは `FORBIDDEN_ACTION`）。
* **2段階確認**: すべての操作。1回目の `preview` に本文の原文（変更なら今の本文と新しい本文）、標準の変化、使う顧客の人数を出す。削除では選んでいる顧客の名前と、その後どうなるかを出す。確認のあとで型の版・標準・（削除なら）選んでいる顧客が変わっていたら `CONFIRM_INVALID`。
* **検証**: 名前は店の中で重複できない。型は1つの店に20件まで（`LIMIT_EXCEEDED`）。

## **4.18 assign_guidance_policy（事業者・決定32）**

* **引数**: `client_id`（必須）、`policy_id`（必須。`null` で標準に戻す）、`confirm_token`、`idempotency_key`。`destructiveHint: true`。
* **権限**: スタッフは自分の担当顧客、オーナーは店の全顧客。
* **2段階確認**: 1回目の `preview` に「今の型 → 新しい型」と新しい型の本文を出す。確認のあとで、今の選択や型の本文が変わっていたら `CONFIRM_INVALID`。

## **4.19 confirm_direct_notes（顧客・決定33）**

* **引数**: `note_ids`（必須・1〜10件。`get_daily_briefing` の `direct_notes` の `id`）。`destructiveHint: false`、`idempotentHint: true`。
* **動作**: 本人あての伝言の `confirmed_at` に現在の日時を記録する。確認済みのものは最初の日時を残すので、何度呼んでも同じ結果になる（冪等キーと2段階確認は使わない）。
* **検証**: 1件でも、存在しない・他人あて・指導方針・開始前のものがあれば `NOT_FOUND` とし、1件も記録しない。期限切れ・取り消し済みの伝言は、前に表示されたカードから押されることがあるため受け付ける。
* **戻り値**: `confirmed`（`id`・`confirmed_at` の配列）。
* AIのほか、伝言のカードのボタンからも呼ぶ（`_meta.ui.visibility` は `["model", "app"]`）。

## **4.20 get_client_plan（事業者・決定39）**

* **引数**: `client_id`（必須）、`weeks`（さかのぼる週数。既定4・最大12。今週の分は別に必ず返す）。読み取り専用。
* **戻り値**: `status`（18.3）、`today`、`week_no`（何週目か）、`phase_week_no`（いまの期の何週目か）、`plan`（全体と期の全項目）、`current_week`、`scheduled_week`（これから始まる、いちばん近い内容）、`progress`（週ごとの予定と結果。今週が先頭。18.4）、`pause`（理由・日時・止めた人）、`last_activity`、`rest_days`、`plan_history`（直近5版の変更者・理由・日時）。
* 計画がなければ `status: "none"` を返す（エラーにしない）。

## **4.21 save_client_plan（事業者・決定39）**

* **引数**: `client_id`（必須）、18.1の項目、`start_date`、`first_week`（18.2）、`change_reason`（200字まで）、`confirm_token`、`idempotency_key`。必ず2段階確認。`destructiveHint: true`。
* **新しく作る**（有効な計画がないとき）: `goal`・`review_weekday`・`phases`・`first_week` が必須。`start_date` は今日から90日先まで。省略時は、今日以降で最初の見直しの曜日。直近7日に `urgent` の記録があれば、確認文の先頭で知らせる。
* **変える**（有効な計画があるとき）: 渡した項目だけを変える。`constraints` と `phases` は全体を置き換える。`start_date` と `first_week` は受け取らない。いまの内容か予定の内容が使っている期をなくす変更は `VALIDATION_FAILED`。
* 計画を使えない業種（beauty_esthetic）では `FORBIDDEN_ACTION`。

## **4.22 set_plan_week（事業者・決定39）**

* **引数**: `client_id`・`week`（18.2）・`starts`（`now` / `next_week`）が必須。`phase_no`、`change_reason`（200字まで）、`confirm_token`、`idempotency_key` は任意。必ず2段階確認。`destructiveHint: true`。
* `now` は今日から、`next_week` は次の見直しの曜日から有効になる。開始前の計画では、開始日を起点にする。`phase_no` を省くと、置き換える内容と同じ期になる。
* **確認文**: 置き換える内容との違いを項目ごとに示し、量が増える所に【増】を付ける。名前と `session` が同じ項目どうしを比べ、残りは【追加】【削除】とする。期を進めるときは、終えた週数・目安・進む条件を出し、最短の週数より早ければ知らせる。動かせない条件は毎回出す（反していないかは事業者が見比べる。サーバーは判定しない）。
* 内容が同じでも登録できる（長い休みのあとの組み直しに使うため）。停止中も登録でき、停止は続く。

## **4.23 change_plan_status（事業者・決定39）**

* **引数**: `client_id`・`action`（`pause` / `resume` / `end`）が必須。`confirm_token`、`idempotency_key` は任意。`destructiveHint: true`。
* `pause` は確認なしですぐ止める（安全な向きの操作のため）。`resume` と `end` は2段階確認。
* **再開の確認文**: 停止した日と理由、停止してから記録された `urgent`・`caution`（新しい順に5件と残りの件数）、再開後の週の内容、動かせない条件。確認のあとで体調の記録が増えたら `CONFIRM_INVALID`。
* すでにその状態なら `no_change`。終えた計画は元に戻せない。
* 有効な計画がなければ、4.22・4.23とも `NOT_FOUND`。

# **5. レート制限値（決定14）**

* **方式**: Workersのレート制限バインディング（`[[ratelimits]]`、`simple` 型、`period = 60`）を使う。トークン検証後に `user_id + ツール名`（全体上限は `user_id`）をキーに数える。Cloudflare WAFのレート制限ルールは使わない（ユーザーIDを参照できないため）。カウンタは拠点ごとの概算である。
* **値**（1ユーザーあたり60秒）。値は `wrangler` 設定で変更可能にする。

| 対象 | 上限 |
| :---- | :---- |
| 読み取り系（`get_daily_briefing`, `get_contact_guide`, `get_my_records`, `list_clients_status`, `get_client_detail`, `list_stamps`, `list_guidance_policies`, `get_client_plan`） | 各60回 |
| `record_daily_activity`, `confirm_direct_notes`, `set_timed_message`, `assign_guidance_policy` | 各30回 |
| `update_client_program`, `manage_guidance_policy`, `save_client_plan`, `set_plan_week`, `change_plan_status` | 各20回 |
| `create_invite` | 10回 |
| `request_withdrawal`, `end_client_contract`, `reassign_client` | 各5回 |
| 全ツール合計（ユーザー単位） | 120回 |
| ログイン前（`/authorize`, `/callback/*`, `/invite/*`, `/consent`, `/stamps/manage/*`, `/oauth/register`。合わせて数える）（IPアドレス単位） | 30回 |
| `/oauth/token`（IPアドレス単位） | 600回 |
| `/stamps/image/*`（IPアドレス単位） | 300回 |

* **IPアドレスの扱い**: `/oauth/token` はAIアプリのサーバーから届き、多くの利用者が同じIPになるため、上限を分けて多めにする。`/oauth/register` も同じ可能性があるので、公開後に `429` が出るようなら分ける。IPv6は先頭64ビットでまとめて数える。
* **超過時の応答**: ツール単位の超過はツール結果 `isError: true`、`error_code: "RATE_LIMITED"`、`retry_after_sec` を返し、AIが利用者に待つよう伝えられるようにする。全ツール合計とログイン前の超過はHTTP `429`（`Retry-After` ヘッダー付き）。

# **6. 基本設計書v1.2からの変更点**

* `invites` に `display_name`・`created_at` を追加（2.5）。
* `users` に `display_name`・`idp`・`idp_display_name`・`deactivated_by`・`deactivation_reason` を明記（2.2）。
* 日時列はすべて `TEXT`（UTC ISO 8601）とする（1章）。
* 2段階確認の1回目はエラーではなく通常結果で返す（4.1）。
* ツール単位のレート制限はWAFではなくWorkersのレート制限バインディングで行う（5章。基本設計6.1の「WAF・Rate Limiting」を置き換え）。
* `/mcp/client` と `/mcp/provider` のトークンは宛先（`resource`）で分ける。別のエンドポイント向けのトークンはトークン検証の段階で `401`、宛先は合うがロールが合わないものは `403` とする（基本設計6.1の「不一致は `403`」を補足）。
* Cronの完全削除の対象に `invites` を加える（10章。基本設計6.3を補足）。

# **7. 後回しにする事項**

* 同意文・利用規約の文面
* フェーズ2（事業者セルフサインアップ）の課金・規約同意・不正登録対策

# **8. 認可・招待受諾の補足（決定19）**

基本設計4.4・6.3の実装上の取り決め。

| 項目 | 規則 |
| :---- | :---- |
| **同意文** | `src/auth/consent.ts` に版（`version`）とともに業種ごとに置く。体調を記録する業種（fitness / beauty_esthetic）は「健康情報の取り扱いについて」、しない業種（english）は「学習記録の取り扱いについて」（決定37）。再同意は、その店の業種の同意文の版が変わったときに求める。現在の文面は下書き（`draft-1` / `study-draft-1`）で、公開前に専門家の確認を受けて確定する。文面を変えたら版も変える。 |
| **トークンの期限** | アクセストークンは1時間、認可は30日で切れ、再ログインが必要になる。使い続けても延長しない（同意文の改訂後、遅くとも30日以内に再同意を求めるため）。 |
| **トークンの更新** | 更新のたびにD1の現在の利用者から `props` を作り直す。無効化済みの利用者は更新できない（`invalid_grant`）。 |
| **招待を受諾できる条件** | 未使用・期限内で、ワークスペースが `active`、顧客の招待なら担当事業者が `active` であること。招待リンクは開いただけでは使用済みにならない。 |
| **登録済みのLINE / Googleアカウント** | 新しい招待は使えない。退会・契約終了から物理削除まで（30日間）も同じ。1つのアカウントで登録できる店は1つだけ（フェーズ1の制限）。 |
| **別の店に登録済みのとき（決定35）** | 招待の店と登録済みの店が違えば、登録済みの店の名前を示し、招待リンクを開き直して別のアカウントでログインするよう案内する。顧客が退会・契約終了して30日以内なら、使えるようになる日（物理削除の予定日の翌日）も示す。登録済みの店の名前はログインした本人の画面にだけ出し、招待した店には知らせない。招待は使用済みにしない。 |
| **店の名前の表示（決定36）** | 招待・記録の取り扱いの同意・登録完了の各画面に、登録する店の名前を出す。改訂後の再同意では、登録済みの店の名前を出す。同意文の外に出すので、同意文の版は変えない。ログインのあいだに招待が使えなくなったら、同意は求めない。 |
| **停止中のワークスペース** | 顧客も事業者もログインはできる。使えるツールは、顧客側は4.1のとおり。事業者側はどのツールも使えない（4.1）。 |

# **9. 運営者CLI（決定20）**

`pnpm ops <操作>` で行う。既定の対象はローカルで、本番には `--remote` を付ける。書き込みは内容を表示し、確認してから実行する。

| 操作 | 規則 |
| :---- | :---- |
| `workspace:create` | ワークスペースとオーナーの招待（期限7日）を同時に作る。招待リンクは一度だけ表示する。 |
| `workspace:list` / `workspace:show` | 設定、事業者（通知メールの登録の有無を含む）、復旧できる退会者を表示する。顧客の記録は表示しない。 |
| `workspace:update` | 店名、連絡先、受付時間、タイムゾーン、未記録の通知日数（1〜90）、追記欄を変える。業種は変えられない。 |
| `workspace:suspend` / `workspace:resume` | 停止と解除。停止中は招待を使えない。 |
| `owner:invite` | オーナーの招待を発行し直す。 |
| `staff:deactivate` | スタッフを無効にし、KVのグラント・トークンを失効させる。通知用のメールアドレスも消す。有効な担当顧客が残っていれば拒否する。退会済みの顧客だけなら無効にできる。オーナーは無効にできない（交代の手順は必要になったときに決める）。 |
| `client:restore` | 退会・契約終了から30日以内の顧客を戻す。元の担当が無効なら、同じ店の有効な事業者の指定を必須とする。 |
| `demo:seed` | 試用のためのダミー顧客を登録する（既定30人、100人まで）。店の業種に合わせた目標・直近30日の記録・伝言・事業者メモを付け、店の有効な事業者に順番に割り振る。要対応・注意・未記録・登録直後の人を混ぜる（体調を記録しない業種では、要対応・注意の代わりに順調な人にする）。fitness と english では、15人のうち8人に長期の計画も付ける（進行中4、事業者による停止1、要対応による停止1、組み直し待ち1、開始前1。体調を記録しない業種では、要対応による停止の代わりに進行中にする）。すでにダミー顧客がいれば拒否する。 |
| `demo:clear` | その店のダミー顧客だけを、30日を待たずに物理削除する。 |

ダミー顧客は `users.idp_sub` を `demo-` で始めて見分ける。LINEの利用者IDとは重ならないため、顧客としてログインすることはできず、`demo:clear` が本物の顧客を消すこともない。

運営者は `users` にいないため、CLIで無効にした場合の `deactivated_by` は `NULL` とする。

# **10. 定期処理（Cron、決定23）**

毎時0分に次を行う。1つが失敗しても残りは続け、最後に実行全体を失敗として残す。途中で止まっても、次の回に同じ条件でやり直す。

| 処理 | 対象 |
| :---- | :---- |
| 要対応の通知の送り直し | 記録の直後に送れなかった通知（17章）。作成から24時間を過ぎた行は消す。 |
| 顧客の物理削除 | 無効化から30日を過ぎた顧客。1回100人までで、残りは次の回に消す。本人が受諾した招待（氏名が残るため）と、KVのグラント・トークンも消す。事業者は消さない。 |
| 招待の削除 | 使われないまま期限が切れたもの。 |
| 冪等キーの削除 | 作成から24時間を過ぎたもの。 |
| 認可情報の掃除 | KVに残った期限切れのグラント・トークン。1回に少しずつ進める。 |

# **11. 監視と運営者への通知（決定24）**

基本設計6.7の「監視・通知」を次のとおり実装する。毎時の定期処理（10章）の最後に調べ、異常があれば1通にまとめて送る。

| 種類 | 通知する条件 |
| :---- | :---- |
| Cronの失敗 | 10章の処理が1つでも失敗した。 |
| サーバーのエラー | 直前の1時間に5件以上、かつツール呼び出し数の5%以上。 |
| 認証の失敗 | 直前の1時間に100件以上。 |

* **送信**: Cloudflare Email Service（`send_email` バインディング）を使う。差出人と宛先は `ALERT_EMAIL_FROM` / `ALERT_EMAIL_TO` に登録する。
* **頻度**: 同じ種類の通知は6時間に1通まで。送信に失敗したら送信済みにしない。
* **内容**: 処理名と件数だけを書く。利用者や店を表す情報は入れない。要対応の通知（17章）を送れていないときは、その旨を添える。
* **エラーに数えるもの**: ツールの中の例外と、HTTPの5xx。入力の誤りや権限外（`VALIDATION_FAILED`・`NOT_FOUND` など）は数えない。
* **認証の失敗に数えるもの**: MCPエンドポイントの不正なトークン（`401`）と `403`、`/oauth/token` の `400`・`401`、`/callback/*` の4xx（`429` を除く）。トークンなしの `401`（接続開始の正常な手順）と期限切れの招待は数えない。DBへの書き込みが増え続けないよう、記録は毎分20件ほどまでとする。
* **認証の失敗のログ**: 原因を調べられるよう、失敗した場所（決まった経路名だけ。URLの残りの部分は残さない）と状態コードをWorkers Logsに残す（基本設計6.7のログ項目に追加）。
* **保存**: `ops_counters`（`hour`, `kind`, `count`）に1時間ごとの件数、`ops_alerts`（`kind`, `sent_at`）に種類ごとの最後の送信日時を置く。件数は7日で消す。
* **限界**: Cron自体が動かないときは通知も届かない。検知には外部の死活監視が要る。

# **12. 伝言の表示（MCP Apps、決定26）**

担当事業者からの伝言（`direct_note`）は担当者の言葉なので、AIに要約・言い換えさせず、原文のまま顧客に見せる。試験環境（ChatGPT）では、文章で「そのまま表示して」と頼むだけでは言い換え・混在・欠落が起きたため、画面のカードで表示する。

* **カード**: MCP Apps（拡張 `io.modelcontextprotocol/ui`、仕様 2026-01-26）の画面 `ui://banso/direct-notes-v4.html`（MIME `text/html;profile=mcp-app`）を両方のエンドポイントに登録し、顧客側は `get_daily_briefing`、事業者側は `set_timed_message` の `_meta.ui.resourceUri` に結び付ける。カードは伝言ごとに「📩 担当 {担当者名}さんからの伝言」の見出し、本文（改行を保つ）、添えられたスタンプ（14章）、期限（「（12月27日まで）」）、「確認しました」ボタン（16章）を表示する。背景は薄い黄色、左に縦線。伝言がなければ何も表示しない。
* **画面の作り**: 外部のライブラリ・通信を使わない。読み込めるのは、自分のサーバー（`PUBLIC_ORIGIN`）が配信するお店のスタンプ画像だけ（CSPの `resourceDomains`。ほかのドメインは空）。本文は文字として入れ、HTMLとして解釈しない。AIアプリ（親の枠）以外からのメッセージは無視する。画面の中身を変えるときは URI の版（`-v4`）を上げる。
* **見せ方の判定**: リクエストの `io.modelcontextprotocol/clientCapabilities` の `extensions["io.modelcontextprotocol/ui"].mimeTypes` に上記のMIMEがあれば `shown_in_card`、なければ（不明を含む）`quote_in_reply`。
* **`shown_in_card` のときのAIへの文章**: 伝言はカードに表示済みで、`direct_notes` は会話の前提として知っておくための参考情報だと伝える。本文の書き出し・引用・要約・言い換え・一覧化はさせず、関係するときだけ内容を踏まえて一言で触れさせる。AIが伝言の中身を踏まえて会話できるよう、本文はAIにも渡す（カードと重複して書き出す可能性は残るが、原文はカードで守られる）。
* **`quote_in_reply` のときのAIへの文章**: 見出しと引用（各行を `>` で始め、スタンプがあれば本文のあとに言葉で添え、最後に期限）を文章に入れ、返答の最初に一字も変えずに表示させる。
* 顧客用SKILL（共通層）にも同じ伝え方を書く。
* **事業者側の確認（決定41）**: 事業者が、顧客に届く見た目のまま確認できるようにする。
  * 登録前（`confirmation_required`）: 「{顧客名}さんに、このように届きます（まだ送っていません）」と正確な期間を上に示し、その下に顧客側と同じカード（見出し・本文・スタンプ・期限）を出す。「確認しました」ボタンは、顧客が押すものなので出さない。見出しの担当者名は、顧客側と同じくその顧客の担当者。
  * 登録後・取り消し後: 「✓ 登録しました」「✓ 取り消しました」の1行だけにし、本文は繰り返さない。
  * 指導方針（`ai_guidance`）は顧客にカードで届かないので、これまでどおり `preview` を文章で見せる。
  * カードを表示できるAIアプリでは、AIに本文を書き出させず、カードの内容でよいかだけを尋ねさせる。カードが見えないと言われたら `preview` をそのまま見せる。表示できない（不明を含む）ときは、`preview` をそのまま見せる。

# **13. 業種層SKILL（決定28）**

業種層SKILL（`skills/domains/<業種>.md`）は `get_daily_briefing` の `instructions` の優先度2で毎回全文を送る（4.2）。共通層（安全ルール）を緩めない範囲で、業種ごとの記録の付け方と会話の進め方を定める。

* **構成**: 役割 → 記録の付け方 → 会話の進め方 → `condition_level` の判定基準 → してはいけないこと。
* **記録の付け方**: 項目名は業種別スキーマ（`schemas/`）と一致させる。リポジトリのテストで、カテゴリごとの全項目が書かれていること、挙げた目標・属性の名前が実在することを検査する。本人が言っていない数値は推測で入れない。
* **判定基準**: `normal` / `caution` / `urgent` を業種ごとの具体例で示す。その記録の内容だけで判定し（決定27）、その内容の中で迷ったら重いほうを選ぶ。
* **体調を記録しない業種（決定37）**: english は指導に体調を使わないので、記録しない。`condition` のカテゴリは受け付けず、体調レベルは常に `normal`。判定基準の代わりに「体調の話が出たとき」を書き、記録はせずに安全ルールの案内（受診・119番）だけをする。`summary` は自由記述なので、体調を書かないことはSKILLで指示する（サーバーでは検出できない）。

業種ごとに確定した判断:

| 業種 | 判断 |
| :---- | :---- |
| fitness | 4日以上続く筋肉痛は `caution`。 |
| fitness | カロリーとPFCは、料理と量が分かるときだけ概算で入れ、`summary` に「概算」と書く。量が分からなければ省く。 |
| fitness | メニューにない種目や、重量・回数を増やす提案はAIからせず、トレーナーへの相談を勧める。 |
| english | 添削は意味が伝わらない間違いを優先し、1回に3つまで。会話の練習中は流れを止めず、最後にまとめて伝える。 |
| beauty_esthetic | 施術後の過ごし方は、店から受けた説明を優先する。内容が分からなければ店への確認を勧める。 |

* 本文は運営者レビュー前の下書き（見出しに明記）。公開前に、共通層と合わせて専門家が確認する。

# **14. 伝言のスタンプ（決定29・30）**

事業者の気持ちが伝わるよう、伝言（`direct_note`）1件にスタンプを1つ添えられる。本文は引き続き必須で、スタンプだけの伝言は作らない。指導方針（`ai_guidance`）には付けられない。

| 項目 | 規則 |
| :---- | :---- |
| **共通のスタンプ** | がんばろう💪・すごい！🌟・ありがとう💗・おつかれさま🍵・おめでとう🎉・大丈夫だよ🍀・お大事に🩹・待ってるね👋 の8種類。絵はオリジナルで、カードの画面の中に持つ（`src/stamps.ts` と `src/ui/direct-notes.html`）。登録済みの伝言が参照するので、`id` は消さず、意味も変えない。 |
| **お店の画像** | 店の事業者（オーナー・スタッフ）が登録し、店の全員が使える。1つの店に20件まで。言葉（12文字まで）を必ず付ける。 |
| **付け方** | `set_timed_message` の `stamp` に `id` を渡す。AIは提案してもよいが、利用者が頼んだか同意したときだけ付ける。存在しないもの・他店のもの・消したものは `NOT_FOUND`。 |
| **見せ方** | カードでは絵、カードを出せないAIアプリでは「💪 がんばろう」「［ナイスファイト］」のように言葉で見せる。画像を読み込めないときと、消された画像も言葉で見せる。 |

**お店の画像の登録画面**

* 画像はチャットからツールに渡せないため、Webの画面で登録する。`list_stamps` に `include_manage_link` を付けて呼ぶと、画面のリンク（`/stamps/manage/<トークン>`）が返る。
* リンクは10分間有効で、期限内は何度でも使える。トークンは有効期限・事業者のID・HMAC署名からなり、鍵は `CONFIRM_TOKEN_SECRET` を使う（署名の対象の先頭を変えて区別する）。開いた人はその事業者として登録と削除ができるため、ほかの人に送らないよう案内する。
* 開くときと送信のたびに、事業者と店が有効かをD1で確かめる。送信は自分のサイトからだけ受け付ける（`Origin` の検査）。
* 画像は端末の中で長辺320px以下のPNGに縮小してから送る。サーバーは、512KB以下・320px以下のPNGで、描画に要らない付帯情報（撮影場所など）を含まないものだけを受け付ける。
* 削除できるのは、オーナーは店のすべて、スタッフは自分が登録したものだけ。

**お店の画像の配信**

* `/stamps/image/<id>` で、ログインなしで配信する。AIアプリの中のカードは、顧客のトークンを付けて画像を読めないため。`id` は推測できない。URLを知っていれば誰でも見られるので、顧客の顔や名前が分かる画像を使わないよう、登録画面に書く。
* 1時間キャッシュさせる。このため、消した画像は最大1時間ほど見えることがある。

# **15. お店の指導方針の型（決定32）**

顧客側AIへの継続的な指示を、店が「型」（例「標準」「減量向け」）として作り、顧客ごとに1つ選ぶ。期間つきの指導方針（`ai_guidance`、3章）は、顧客1人の一時的な配慮に使う。

| 項目 | 規則 |
| :---- | :---- |
| **使われる型** | 顧客に選んだ型。選んでいなければ標準。標準もなければ、何も渡さない（この機能の前と同じ動き）。 |
| **標準との関係** | 選んだ型は標準の代わりに使う。両方は渡さない。 |
| **標準** | 1つの店に1つまで。最初に作った型が自動で標準になることはなく、オーナーが指定する。 |
| **優先順位** | 指示の最下位（優先度5）。安全ルール・業種層・店の追記・期間つきの指導方針と食い違うときは、そちらに従う。期間つきを上にするのは、その顧客だけの一時的な配慮を店全体の型より優先するため。 |
| **書く人** | オーナーがAIに頼んで直接書く。運営者の事前確認はない。安全ルールを緩める内容は、書いてあっても無効（基本設計6.2）。店の追記欄（`skill_addendum`）は、これまでどおり運営者が登録する。 |
| **選ぶ人** | 担当スタッフとオーナー。担当を替えても選んだ型は変わらない。 |
| **反映** | 次の `get_daily_briefing` から。直した内容は、その型を使う顧客全員に反映される。 |
| **公開範囲** | 顧客が読む可能性がある。`get_my_records` でも名前と本文を返す。 |
| **元に戻す** | 履歴の本文を渡して変更し直す（新しい版になる）。削除した型は戻せない。 |

# **16. 伝言の確認とアーカイブ（決定33）**

顧客が伝言（`direct_note`）を確認したことを記録し、事業者が確認状況を見られるようにする。確認済みの伝言は、顧客の画面に表示しない。指導方針（`ai_guidance`）は対象外。

| 項目 | 規則 |
| :---- | :---- |
| **確認とみなす操作** | 顧客がカードの「確認しました」ボタンを押すか、AIに「確認した」「読んだ」などと伝えたとき。表示しただけでは確認済みにしない（読み飛ばした伝言が消え、事業者には読んだと見えてしまうため）。AIは自分の判断で確認済みにしない。 |
| **カードのボタン** | AIアプリが画面からのツール呼び出しを中継できるとき（`ui/initialize` の結果の `hostCapabilities.serverTools`）だけ出す。中継できなければ「読んだら『確認しました』と送ってください」と案内する。伝言ごとに確認する。 |
| **アーカイブ** | 確認済みの伝言は、次の `get_daily_briefing` から `direct_notes` に入れず、カードにも引用にも出さない。行は消さない。確認前に表示されたカードは、AIアプリの会話の履歴に残る。 |
| **AIへの伝達** | 期間中は `confirmed_notes` としてAIに渡し続ける。「水曜まで膝に負担のかかる種目は控える」のような伝言に、確認のあとでAIが反する助言をしないため。 |
| **見返す** | 期間中の確認済みの伝言は、顧客が頼めば `get_my_records` で見られる。 |
| **事業者の見え方** | `get_client_detail` の `active_messages` の `confirmed_at` と、`list_clients_status` の `unconfirmed_notes`（件数）。確認済みの伝言も、期間中は事業者には見える。期限が切れた伝言は、これまでどおり返さない。 |
| **件数の上限** | 確認済みの伝言も、期間中は同時5件の上限に数える（3章）。 |
| **取り消し** | 確認後も取り消せる。取り消すとAIにも渡らなくなる。確認の取り消し（未確認に戻す）は作らない。 |

# **17. 要対応の記録のメール通知（決定38）**

事業者は一覧を開くまで `urgent` の記録に気づけないため、メールで知らせる。緊急時の連絡手段ではない。顧客への受診・119番の案内は変えない。

| 項目 | 規則 |
| :---- | :---- |
| **知らせる記録** | 保存した `urgent` の記録のうち、一覧で「要対応」になる期間（直近7日、4.7）のもの。それより前の出来事は、一覧を開いても出ないので知らせない。体調を記録しない業種（english）は対象外。 |
| **宛先** | 顧客の担当者と、店の有効なオーナー全員。1人ずつ別のメールで送る。同じ人なら1通。 |
| **本文** | 要対応の記録があることと、AIアプリで一覧を見ることだけ。顧客・症状・店を表す情報は書かない。 |
| **頻度** | 同じ顧客については、相手ごとに6時間に1通まで。 |
| **送る時期** | 記録と同じ `DB.batch()` で通知の行を作り、応答のあとにすぐ送る。送れなければ毎時の定期処理（10章）で、24時間まで送り直す。たまった分は相手ごとに1通にまとめる。定期処理でも送れなければ、運営者に知らせる（11章）。 |
| **メールアドレス** | Googleの確認済みのアドレスを、招待の受諾とログインのたびに保存する。保存することは招待と接続の許可の画面に示す。english の店では使わないので保存しない。スタッフを無効にしたら消す。導入前からいる事業者は、次のログイン（認可の期限により遅くとも30日以内）で登録される。`workspace:show` で登録の有無を確かめられる。 |
| **顧客への見せ方** | 通知したことは、ツールの結果にもSKILLにも書かない。「担当者に伝わった」と安心して、受診や連絡を遅らせないため。 |
| **送信** | 11章と同じ `send_email` バインディングと `ALERT_EMAIL_FROM` を使う。任意の事業者のアドレスに送るには、差出人のドメインの登録と、Workersの有料プランが要る。 |
| **差出人が未設定のとき** | 送信を試みず、定期処理も失敗にしない（ログに `not_configured` だけを残す）。行は24時間残るので、その間に設定すれば届く。 |

# **18. 長期の計画（決定39）**

3か月ほどの計画を立て、週ごとに内容を見直す。対象は fitness と english。サーバーは計画の案を作らず、事業者が登録した内容と日付から状態を計算するだけ。計算は `src/plans.ts`、読み書きは `src/data/plans.ts` にまとめる。

**いまの範囲**: 計画の登録、顧客への受け渡し、記録との照合、要対応の記録での自動停止まで。顧客の一覧への表示は未実装（`long-term-plan-design.md` 6.6）。

## **18.1 全体と期**

| 項目 | 必須 | 内容 | 顧客に渡すか |
| :---- | :---- | :---- | :---- |
| `goal` | ○ | ゴール。200字まで | 渡す |
| `deadline` | — | 期限の日付。開始日より後 | 渡す |
| `constraints` | — | 動かせない条件。200字まで×10件 | 渡す |
| `review_weekday` | ○ | 見直しの曜日（`mon`〜`sun`） | 渡す |
| `phases` | ○ | 期の配列。1〜6件 | 名前とねらいだけ |
| `phases[].name` / `aim` | ○ | 50字 / 200字まで | 渡す |
| `phases[].target_weeks` | ○ | 目安の週数。1〜26 | 渡さない |
| `phases[].min_weeks` | — | 最短の週数。目安以下 | 渡さない |
| `phases[].advance_condition` | — | 次の期へ進む条件。300字まで | 渡さない |

## **18.2 週の内容**

業種ごとのスキーマは `schemas/plan-weeks/`。次に登録するまで同じ内容が続く。

| 項目 | fitness | english |
| :---- | :---- | :---- |
| `sessions_per_week` | 必須。1〜7 | 使わない |
| `items`（1〜20件）の `no` / `name` | 必須。1〜20で重複なし / 100字まで | 同じ |
| 量 | `sets`・`reps`・`weight_kg`・`duration_sec`・`duration_min`（任意） | `measure` が必須。`times`（週の回数）・`minutes`（週の合計分）・`range`（範囲の文章、200字まで）から選び、同じ名前の項目に量を入れる |
| `items[].session` | 任意。何回目に行うか。省けば毎回 | 使わない |
| `items[].note` | 任意。200字まで | 同じ |
| `light_menu` | 任意。軽くするときの代わり。500字まで | 同じ |

* **ある日の内容**: `effective_from` がその日以前の行を、`effective_from`、`version` の新しい順に並べた先頭。来週分を登録したあとで今週分を直しても、来週分は残る。
* **いまの期**: いま有効な週の内容の `phase_no`。
* 食事の目標は含めず、`programs.attributes` を使う。

## **18.3 週の数え方と状態**

* 週は見直しの曜日に始まる7日間で、店の日付で数える。開始日を含む週を1とし、停止中も進む。開始日が見直しの曜日でなければ、最初の週だけ短い。
* 状態は毎回計算し、上から順に最初に当てはまるものとする。

| 状態 | 条件 |
| :---- | :---- |
| `none` | 有効な計画がない |
| `paused` | 再開していない停止がある |
| `not_started` | 今日が開始日より前 |
| `rebuild` | 長く休み、まだ組み直していない |
| `active` | 上のどれでもない |

* **`rebuild`**: 活動日（fitness は `exercise`、english は `study` の記録がある日）と今日を並べ、14日以上あいた所があり、その14日目が基準日より後のとき。基準日は、開始日、**いま有効な**週の内容を登録した日、最後に再開した日のうち、いちばん新しい日。休む前の活動日がなければ開始日から数える。軽い内容を1回行っただけでは解除せず、来週分だけの登録でも、来週になるまで解除しない。**組み直しや再開のあとも、基準日から次の活動日（なければ今日）まで14日以上あけば、もう一度 `rebuild` にする**（決定43）。14日は仮の値で、専門家に確認する。
* 一覧（4.7）でも同じ判定を使う。並び順のためにSQLへ書き写さず、先に顧客ごとの状態を求めてから一覧の問い合わせに渡す。

## **18.4 記録との照合（決定40）**

* 記録に `item_no`（計画の項目の番号）か `plan_light: true` があれば、サーバーが**出来事の日に有効だった**週の内容の `plan_week_id` を付ける。どの内容かは引数で受け取らない。
* その日の計画にない番号、計画のない日の `plan_light` は `VALIDATION_FAILED`。使える番号と名前を `fix_hint` で示し、番号を外せば記録できることも伝える。**`active` でないときは番号と名前を示さない**（顧客に渡していない内容が、エラーから伝わらないように）。
* 停止中に行った運動も、事実として記録は受け付ける。
* `item_done` は、`measure` が `range` の項目だけに使える。

| 業種 | 進み具合の数え方 |
| :---- | :---- |
| fitness | 計画と結びついた記録がある**日**を1回と数える。その日に軽めの記録が1つでもあれば「軽め」（`light`）とし、`done` に入れない。項目ごとの `done` は、行った日数（軽めの日を除く） |
| english | 項目ごとに、`times` は記録の件数、`minutes` は `study_min` の合計、`range` は `item_done` があれば1。軽めの記録は入れず、件数だけを `light` で返す |

* 週の途中で内容を変えたとき、fitness の回数は週全体で数える。項目ごとの結果は新しい内容の分だけを数えるので、english の進みは変えた時点から数え直しになる。
* 事業者には、項目ごとの最後の記録（`last`。軽めも含む）と、番号のない記録の件数（`unlinked`）も返す。`unlinked` を「できなかった」とは示さない。

## **18.5 要対応の記録での自動停止（決定40）**

* 体調を記録する業種で、直近7日の出来事の `urgent` を保存したとき（17章の通知と同じ条件）、記録と同じ `DB.batch()` で計画を止める。開始前の計画も止める。すでに停止中なら何もしない。
* 再開は事業者だけができる（4.23）。再開のあとに新しい `urgent` が記録されたら、もう一度止める。
* `follow_up` で、計画が止まっていることを伝える。事業者に知らせたことには触れない（17章）。

## **18.6 顧客への受け渡し（決定40）**

`get_daily_briefing` の `plan`。勧めてはいけない内容は、AIに頼むだけでなく、サーバーが渡さない。

```json
{
  "status": "active", "goal": "3か月で5kg減", "start_date": "2027-01-04", "deadline": "2027-03-28",
  "constraints": ["膝を深く曲げる種目はしない"],
  "week_no": 6, "review_weekday": "mon", "phase_no": 2,
  "phases": [ { "no": 1, "name": "基礎", "aim": "フォームと習慣" }, { "no": 2, "name": "強化", "aim": "重さを少しずつ上げる" } ],
  "week": { "sessions_per_week": 3, "items": [ { "no": 1, "name": "椅子スクワット", "sets": 3, "reps": 10 } ] },
  "light_menu": "1を2セット",
  "progress": { "done": 1, "target": 3, "light": 0, "items": null }
}
```

| 状態 | `week` | `light_menu` | `progress` |
| :---- | :---- | :---- | :---- |
| `active` | 渡す | 渡す | 渡す（english は `items` に項目ごと） |
| `rebuild` | `null` | 渡す | `null` |
| `paused` / `not_started` | `null` | `null` | `null` |

* 期の週数と進む条件、変更した人と理由は、どの状態でも渡さない。
* 結果の文章に、状態ごとの指示を1行足す。停止中は `program.plan_text` のメニューも勧めないよう伝える。
* `get_my_records` の `plan` は本人への開示なので、状態によらずいまの内容（開始前は最初の内容）を返し、進行中でなければ同じ指示を添える。`progress` は含めない。
* 業種層SKILLに「長期の計画」の節を置く。痛みがある日は、軽い痛みでも `light_menu` を勧めない（痛みによる `caution` かはサーバーでは分からないため、SKILLで決める）。

# **付録. 決定ログ**

| No | 日付 | 論点 | 決定 |
| :---- | :---- | :---- | :---- |
| 1 | 2026-12-19 | IDと日時 | IDはUUIDv7、日時はUTCのISO 8601で保存、「今日」はワークスペースのタイムゾーン（既定 Asia/Tokyo）で判定。 |
| 2 | 2026-12-19 | 表示名 | 招待時に事業者が入力した名前を `display_name` とする。IdPの名前は参考保存のみ。表示名は事業者が変更可。スタッフも同様。 |
| 3 | 2026-12-19 | workspaces/users/client_profiles | 2.2の案で確定。provider_noteはclient_profilesに置く、skill_addendumは2,000字まで、事業者は退職時も物理削除せず無効化（担当顧客が残る場合は先に担当替え）、顧客=LINE・事業者=GoogleをDB制約でも強制。 |
| 4 | 2026-12-19 | programsの変更履歴 | 追記型（更新ごとに版を1行追加、最新版が現在値）。 |
| 5 | 2026-12-19 | 伝言・指導方針の重なり | 期間内はすべて有効・新しい順、矛盾時は新しい方優先（安全ルールを緩めるものは無効）、種類ごとに同時5件まで、本文500字、期限必須で最長90日。 |
| 6 | 2026-12-19 | 伝言の取り消し・全体お知らせ | set_timed_messageにaction=create/revokeを持たせ、取り消しはrevoked_atを記録（修正は取り消し＋新規）。全顧客向けお知らせはフェーズ1では作らない。 |
| 7 | 2026-12-19 | ツール共通の形 | outputSchema＋structuredContent（テキスト併記）、エラーはerror_code/message/fix_hint/fields、事業者側はclient_id指定（name_queryで検索）、一覧は既定20・最大100件＋cursor。 |
| 8 | 2026-12-19 | get_daily_briefingの中身 | 4.2の案で確定。直近7日の記録（最大20件）と今日の合計を含める。業種層SKILLは毎回全文、4,000字以内。 |
| 9 | 2026-12-19 | record_daily_activity | entries配列（1〜10件・全件か0件か）、metricsは全項目任意・定義外は拒否、業種別項目は4.3の表、戻り値に保存ID・今日の合計・urgent時の誘導指示。 |
| 10 | 2026-12-19 | 顧客側の残り3ツール | get_contact_guideは用件別に項目を返し体調時は受診優先、get_my_recordsは期間・種類で絞り20件ずつ（事業者メモなし）、request_withdrawalは2段階・理由任意で事業者が閲覧可。 |
| 11 | 2026-12-19 | list_clients_status / get_client_detail | 4.7・4.8の案で確定。一覧はurgent→caution→未記録の順、カルテは直近30日・目標直近5版の変更点・伝言ID付き、推移はサーバーが日次集計（最長90日）。2段階確認の1回目はエラーでなく通常結果で返す（4.1修正）。 |
| 12 | 2026-12-19 | 事業者側の書き込み3ツール | 目標は部分更新（null で削除）、確認は目標・メニュー変更時のみ、業種別attributesは4.9の表、伝言は確認なし、招待URLは発行時に一度だけ表示。 |
| 13 | 2026-12-19 | 契約終了・担当替え・スタッフ無効化 | 契約終了は2段階確認・通知なし（認可画面で表示）、担当替えは個別＋一括（from_provider_id）で2段階確認、スタッフ無効化はフェーズ1は運営者CLI。 |
| 14 | 2026-12-19 | レート制限 | 5章の方式と値で確定（Workersレート制限バインディング、ユーザー×ツール単位、超過時はRATE_LIMITED＋待ち秒数）。 |
| 15 | 2026-12-19 | 顧客ツール実装時の補足 | `today_totals` は★項目を常に全部返す（記録なしは0）、文字列配列の各要素と種目名は100字まで、日付だけの `recorded_at` は拒否、引数の検証はSDKに任せずツール内で行い `VALIDATION_FAILED` で返す（AIに見える引数定義は厳密なまま）。 |
| 16 | 2026-12-19 | get_contact_guideの下書き項目 | 4.4の表で確定（予約変更・体調・その他の3通り）。 |
| 17 | 2026-12-19 | get_my_recordsの補足 | 期間省略時は全期間、`to` は日付ならその日の終わりまで・日時ならその秒まで含む、プロフィール・同意・目標・伝言は毎ページ返す、登録日は `registered_at`。 |
| 18 | 2026-12-19 | 停止中の店の顧客 | 店が停止中でも `get_my_records` と `request_withdrawal` は使える。他の顧客側ツールは `NOT_FOUND`。 |
| 19 | 2026-12-20 | 認可・招待受諾の補足 | 8章の案で確定。別エンドポイント向けのトークンは401、認可は30日固定、同意文は下書き（公開前に専門家が確認）。 |
| 20 | 2026-12-20 | 運営者CLI | 9章の案で確定。退会済みの顧客だけが残る担当は無効化可、復旧時に元の担当が無効なら替え先を必須、オーナーの無効化は対象外、CLIによる無効化の `deactivated_by` はNULL。 |
| 21 | 2026-12-20 | 事業者の閲覧ツールの補足 | 停止中の店の事業者は全ツール不可、退会から30日を過ぎた顧客は出さない、日数は店の日付で数える、退会済みは最後に並べアラートなし、名前検索は空白と大小文字を区別しない、推移は記録のない項目を省き常に今日までの `trend_days` 日間。 |
| 22 | 2026-12-20 | 事業者の書き込みツールの補足 | 確認後に状態が変われば確認からやり直し、退会済みの顧客への書き込みはCONFLICT、`null` か空文字で削除、期限の日付はその日の終わりまで、取り消し後の再登録と元の値への変更は可、同名の招待は10分以内なら同じURL、属性の文字列配列は各100字まで。 |
| 23 | 2026-12-20 | レート制限とCronの補足 | `/oauth/token` はIPごとに毎分600回、`/oauth/register` はログイン前の30回に含める、IPv6は先頭64ビットでまとめる、Cronは毎時0分で顧客の物理削除は1回100人まで、招待も未使用は期限切れ後・使用済みは顧客の削除時に消す。 |
| 24 | 2026-12-20 | 監視と運営者へのメール通知 | 11章の案で確定。Cloudflare Email Serviceで送信、条件はCronの失敗・エラー5件以上かつ5%以上・認証失敗100件以上（いずれも1時間）、同じ種類は6時間に1通まで、入力の誤りや権限外はエラーに数えない、認証失敗の記録は毎分20件ほどまで。 |
| 25 | 2026-12-20 | 受診を勧めるときの返答、認証失敗のログ | 試験環境での確認を受けて追加。顧客用SKILLで、受診の案内を最初に書く・手当ての方法を自分から指示しない・詳しい聞き取りをしないと定める。認証の失敗は場所と状態コードをログに残す。 |
| 26 | 2026-12-24 | 伝言を原文のまま表示する | 試験環境での確認を受けて追加。12章のとおり、MCP Appsのカードで伝言を原文のまま表示し、カードを表示できるAIアプリには本文を参考情報として渡して書き出させない。表示できないAIアプリには見出しと引用で渡す。 |
| 27 | 2026-12-24 | 体調レベルは記録ごとに判定する | 試験環境で、ケガの記録の直後の食事の記録が `urgent` になったため追加。ツールの説明と業種層SKILLに「その記録の内容だけで判定し、ほかの出来事や以前の記録を引き継がない。迷ったら重いほうは、その内容の中で迷ったとき」と書く。同じ内容の二重記録はサーバーでもSKILLでも防がない（正しい繰り返しの記録を落とさないため）。 |
| 28 | 2026-12-24 | 業種層SKILLの構成と内容 | 13章のとおり確定。fitness の筋肉痛4日・カロリーの概算・種目を増やす提案をしない、english の添削3つまで、beauty_esthetic の施術後は店の説明を優先。本文は公開前に専門家が確認する。 |
| 29 | 2026-12-26 | 伝言のスタンプ | 伝言1件に1つ、任意で添えられる。オリジナルの共通スタンプ8種類に加え、お店の画像も使えるようにする（絵文字だけの案、共通だけの案と比べて選択）。 |
| 30 | 2026-12-26 | お店の画像の登録 | オーナーとスタッフが、AIから受け取る10分間のリンクで専用画面を開いて登録する。詳細は14章。 |
| 31 | 2026-12-26 | 伝言・指導方針の登録前の確認 | AIに頼んで送る伝言は、内容を利用者に見せて同意を得てから登録する（決定12の「伝言は確認なし」を変更）。顧客が読む可能性のある指導方針も同じ扱いにし、取り消しは確認なしのまま。詳細は4.10。 |
| 32 | 2026-12-29 | 顧客ごとの指導方針 | 店が指導方針の「型」を複数作り、顧客ごとに選ぶ。選ばなければ標準を使う（標準に足す案、顧客ごとに書いて差し替える案と比べて選択）。型と標準はオーナーが直接書き、運営者の事前確認はしない。詳細は15章。 |
| 33 | 2026-12-29 | 伝言の確認とアーカイブ | 顧客がカードのボタンかAIへの返事で確認を伝えたときに確認済みとし（表示しただけで確認済みにする案と比べて選択）、次から表示しない。事業者は確認日時と未確認の件数を見られる。詳細は16章。 |
| 34 | 2026-12-29 | 試用のためのダミー顧客 | 顧客が多い状態を試せるように、運営者CLIでまとめて登録・削除できるようにする。氏名と記録は架空のものを使う。詳細は9章。 |
| 35 | 2026-12-30 | 別の店に登録済みのアカウントへの案内 | 1つのLINE / Googleアカウントで登録できる店は1つだけとし（フェーズ1の制限）、別の店の招待を開いた人には、登録済みの店の名前と別のアカウントが要ることを画面で伝える。詳細は8章。 |
| 36 | 2026-12-30 | どの店の手続きかを示す | 試験環境で、つながっている店を取り違えて別の店の招待を作ったため追加。同意・登録完了の画面と、`create_invite`・`list_clients_status` の結果に店の名前を出す。 |
| 37 | 2026-12-30 | 英会話では体調を記録しない | 指導に使わない健康情報は集めない。english は `condition` を受け付けず体調レベルを常に `normal` とし、同意文も学習記録向けに分ける。強い痛みなどの話が出たときの受診の案内は残す。詳細は13章・8章。 |
| 38 | 2026-12-30 | 要対応の記録のメール通知 | 担当者とオーナーに、すぐメールで知らせる。本文に顧客・症状・店を書かない。同じ顧客は6時間に1通まで。アドレスはGoogleログインで取得する。詳細は17章。 |
| 39 | 2026-12-31 | 長期の計画（土台と事業者側） | 計画・期・週の内容を持ち、週ごとに事業者が登録する。量が増える所を確認文に示し、停止は確認なし、再開は体調の記録を見てから。1日を1回と数える、回ごとに種目を分けられる、食事の目標は別に変える、も確定。詳細は18章。顧客への受け渡し、記録との照合、要対応での自動停止は `long-term-plan-design.md` の案に沿って次に作る。 |
| 40 | 2026-12-31 | 長期の計画（顧客側） | 顧客のAIに今週の内容と進み具合を渡し、記録を計画の項目と結びつける。要対応の記録があれば、記録と同時に計画を止める。停止中・開始前・組み直し待ちでは、勧めてはいけない内容をサーバーが渡さない（エラーの文章からも伝えない）。詳細は18.4〜18.6。 |
| 41 | 2026-12-31 | 事業者側の伝言の確認の見た目 | 登録前の確認を、顧客に届くのと同じカードで見せる。「確認しました」ボタンは出さず、登録後は1行だけにする。カードを表示できないAIアプリと指導方針は、文章で見せる。詳細は12章。 |
| 42 | 2026-12-31 | 一覧での計画の状態とダミー顧客 | 一覧に `plan_status` を足し、停止中・組み直し待ちを `caution` の次に並べて `alert_only` にも含める。ダミー顧客にも計画を付ける。詳細は4.7・9章。 |
| 43 | 2026-12-31 | 組み直し・再開のあとの休み | 組み直しや再開のあと、一度も活動しないまま14日たったら、もう一度組み直し待ちにする。さらに長く休んだ人に、組み直した内容をそのまま勧めないため。詳細は18.3。 |

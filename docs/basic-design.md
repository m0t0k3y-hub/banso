# **デュアルMCP型 顧客コミュニケーションシステム 基本設計書**

## **改訂履歴**

| 版 | 日付 | 改訂内容 |
| :---- | :---- | :---- |
| 1.0 | — | 初版 |
| 1.1 | 2026-12-19 | MCP通信方式を**ステートレスStreamable HTTP**（MCP仕様 `2026-07-28` 準拠）に変更。4.1技術スタック、4.2アーキテクチャ図を改訂し、4.3「ステートレス通信方式設計」、5.3「ステートレスなリクエスト処理シーケンス」を新設。6.1・6.2をステートレス前提に修正。 |
| 1.2 | 2026-12-19 | 設計レビュー（質問形式）の決定事項を反映。サーバーはLLMを呼び出さない方針を明記（1.2「ゼロ・推論コスト」、4.1、UC-02/UC-05）。招待制のアカウント管理（顧客=LINEログイン、事業者=Googleログイン）として4.4を新設し、UC-08 `create_invite` を追加。写真はサーバーに保存せず、顧客側AIが判定した内容のみを記録する方針を明記（UC-02、4.1、4.3.1）。健康情報の同意取得・退会時削除として6.3を新設し、UC-09〜11を追加。担当は1顧客1人・オーナーは全顧客閲覧と担当替え可能とし、6.1・4.4.3を修正、UC-12を追加。記録データ構造と体調レベル（`condition_level`）による異常判定として6.4を新設。確認が必要な操作はMRTRに頼らず2段階呼び出し（`confirm_token`）で行う方式に変更し、4.3.6を新設。「AI裏指示」（`ai_directive`）を顧客に見られる前提の「AIへの指導方針」（`ai_guidance`）に改め、顧客に渡らない事業者メモ `provider_note` とあわせて6.5を新設。LINE誘導の連絡先をワークスペース単位とし、下書きは顧客側AIが作成、医療が必要な場合は受診を優先するルールを明記（UC-03、5.2、6.3、6.6）。SKILLの管理方法（リポジトリで版管理＋店ごとの追記欄）と、指示の4層の範囲・優先順位・ラベル付き配信を6.2に追記。バックアップとログの方針として6.7を新設。 |

# **1\. 本設計書の目的とシステム概要**

## **1.1 目的**

パーソナルトレーニング、英会話教室、美容・エステサロンなどの小規模伴走型ビジネスにおいて、ネイティブモバイルアプリやWebポータルを新規開発することなく、顧客・事業者双方が日常利用するAIクライアント（ChatGPT / Claude）をインターフェースとして直接活用し、高品質な個別指導と大幅な業務効率化を両立するシステムアーキテクチャおよび機能要件を定義する。

## **1.2 設計の4本柱**

| 設計の柱 | コンセプト | 実現方式とビジネス的価値 |
| :---- | :---- | :---- |
| **1\. ゼロ・フロントエンド開発** | UI構築・保守の徹底排除 | 顧客・事業者ともに既存のChatGPT / ClaudeアプリをそのままUIとして利用。アプリ開発費・ストア審査・OSアプデ追従コストをゼロ化し、導入即日から利用可能にする。 |
| **2\. デュアルMCPによる分離** | 権限・文脈の厳格な分割 | 同一DB基盤に対し、顧客用（`/mcp/client`）と事業者用（`/mcp/provider`）の2つのリモートMCPエンドポイントを提供。データアクセス権限とAIの振る舞い（`SKILL.md`）を完全に分離・特化。両エンドポイントともセッションを持たない**ステートレスStreamable HTTP**で提供し、エッジのどのインスタンスでも全リクエストを処理可能にする。 |
| **3\. 既存連絡手段との役割分担** | 同期・非同期のスマート分流 | 日々の進捗記録・即時AIコーチングはMCP経由で完結。予約変更や急な体調・肌トラブル等のリアルタイム対応・重要事務は誘導ツール（`get_contact_guide`）で公式LINE等へシームレスに引き継ぐ。 |
| **4\. ゼロ・推論コスト（サーバーはLLMを呼ばない）** | 文章生成は利用者側のAIに任せる | 助言・要約・連絡文下書きなどの生成はすべて顧客／事業者のChatGPT / Claudeが行い、サーバーはデータの読み書きと業種別 `SKILL.md` の配信に専念する。サーバー側にLLM APIキー・推論コストを持たず、事業者のランニングコストをWorkers・D1等のインフラ費用のみに抑える。 |

# **2\. アクター定義とユースケース一覧**

## **2.1 主要アクター定義**

* **顧客（Client）**: サービス受講者・会員。個人のスマートフォンにインストールされたChatGPT / Claudeに顧客用MCPを接続し、日々の活動報告、アドバイス受給、伝言確認を行う。  
* **事業者（Provider）**: トレーナー、講師、エステティシャン等の専門指導者。PCまたはスマートフォンのChatGPT / Claudeに事業者用MCPを接続し、担当顧客の横断モニタリング、カルテ分析、指導プログラム更新を行う。  
* **外部連絡チャネル（External Messaging）**: 公式LINE、SMS、メール等の既存連絡インフラ。即時性が求められる予約変更、キャンセル処理、急病・トラブル対応を担当する。

## **2.2 ユースケース一覧表**

| UC-ID | アクター | 機能・ツール名 | 概要とトリガー |
| :---- | :---- | :---- | :---- |
| **UC-01** | 顧客 | `get_daily_briefing` | **初期ブリーフィング・期間付き伝言の自動取得**会話開始時や日次初回アクセス時、有効期限内の事業者伝言・現在の目標値を自動取得して提示する。 |
| **UC-02** | 顧客 | `record_daily_activity` | **日々の実践・食事・体調のマルチモーダル記録と即時助言**写真（食事やフォーム）は顧客側AIクライアントが解析し、判定結果（メニュー名・推定PFC・フォーム所見等）を数値（体重等）・テキストとともに受け取って蓄積する。写真そのものはサーバーに送らない・保存しない。目標に照らしたフィードバックはAIクライアントが `get_daily_briefing` の目標値・業種別SKILLをもとに生成し、サーバーは生成しない。 |
| **UC-03** | 顧客 | `get_contact_guide` | **予約変更・体調トラブル時の公式LINEスマート誘導**痛み・怪我・予約変更等の要望を検知した際、ワークスペースの公式LINE URL（電話番号・受付時間があればそれも）、担当事業者名、下書きに含めるべき項目を返す。コピペ用の連絡文下書きは顧客側AIが作成する。医療が必要と思われる場合は、LINEより先に受診を勧める（6.6）。 |
| **UC-04** | 事業者 | `list_clients_status` | **担当顧客の進捗・アラート横断確認**担当顧客全員の直近記録日時、未記録アラート、直近の体調異常フラグなどを一覧で抽出し、要介入顧客を特定する。 |
| **UC-05** | 事業者 | `get_client_detail` | **個別カルテ・詳細ログの振り返りと要約**特定顧客の時系列ログ、過去のAI対話要約（記録時に顧客側AIクライアントが `summary` 引数として保存したもの）、目標達成推移を取得し、セッション前の準備や長期振り返りを行う。 |
| **UC-06** | 事業者 | `update_client_program` | **指導プログラム・目標値の更新**顧客の進捗に合わせて、目標指標（マクロ栄養素、学習時間、肌ケア指標等）や指導方針の更新をDBに反映する。顧客には渡らない事業者メモ（`provider_note`）もここで更新する。 |
| **UC-07** | 事業者 | `set_timed_message` | **有効期限付き伝言・AIへの指導方針の登録**指定期間中のみ顧客のAI応答に反映される直接伝言（`direct_note`）や、AIの指導トーン・配慮事項を指定する「AIへの指導方針」（`ai_guidance`）を登録する。どちらも顧客が読める前提で書く（6.5）。 |
| **UC-08** | 事業者 | `create_invite` | **顧客・スタッフ事業者の招待リンク発行**顧客（全事業者が発行可、発行者が担当になる）またはスタッフ事業者（オーナーのみ発行可）の、1回限り・有効期限付き招待URLを発行する。事業者はURLを公式LINE等で相手に送る。 |
| **UC-09** | 顧客 | `get_my_records` | **自分の記録の確認**顧客が「自分の記録を全部見せて」と頼んだ際、本人の記録・プロフィール・同意状況を返す（開示請求への対応）。 |
| **UC-10** | 顧客 | `request_withdrawal` | **退会の申請**2段階確認（4.3.6）を経てアカウントを無効化し、30日後の完全削除を予約する。担当事業者には `list_clients_status` で退会済みとして表示される。 |
| **UC-11** | 事業者 | `end_client_contract` | **顧客との契約終了**2段階確認（4.3.6）を経て担当顧客のアカウントを無効化し、30日後の完全削除を予約する。 |
| **UC-12** | 事業者（オーナー） | `reassign_client` | **担当事業者の変更**オーナーが顧客の担当事業者を別の事業者に付け替える（スタッフの休暇・退職時の引き継ぎ）。 |
| **UC-13** | 事業者 | `list_stamps` | **スタンプの確認と、お店の画像の登録**伝言に添えるスタンプの一覧と、お店の画像を登録・削除する画面のリンクを返す（詳細設計14章）。 |
| **UC-14** | 事業者 | `list_guidance_policies` | **お店の指導方針の確認**顧客側AIへの指導方針の型の一覧、本文、変更履歴を見る（詳細設計15章）。 |
| **UC-15** | 事業者（オーナー） | `manage_guidance_policy` | **お店の指導方針の管理**型を作る・直す・消す。標準の型を決める。 |
| **UC-16** | 事業者 | `assign_guidance_policy` | **顧客ごとの指導方針の選択**顧客に使う型を選ぶ。選ばない顧客には標準を使う。 |
| **UC-17** | 顧客 | `confirm_direct_notes` | **伝言の確認**顧客が確認した伝言を記録し、次から表示しない。事業者は確認状況を `list_clients_status` と `get_client_detail` で見る（詳細設計16章）。 |

# **3\. ユースケース図（Mermaid定義）**

```
flowchart LR
    Client(["顧客<br/>(スマホ ChatGPT / Claude)"])
    Provider(["事業者<br/>(PC/スマホ ChatGPT / Claude)"])
    LINE(["外部連絡チャネル<br/>(公式LINE等)"])

    subgraph System ["デュアルMCP 顧客コミュニケーションシステム"]
        subgraph ClientMCP ["顧客用 MCP (/mcp/client)"]
            UC1("UC-01: 今日の目標・伝言を確認する")
            UC2("UC-02: 食事・トレ・体調を記録し助言を得る")
            UC3("UC-03: 予約変更・トラブル時に連絡先を聞く")
            UC9("UC-09: 自分の記録を確認する")
            UC10("UC-10: 退会を申請する")
            UC17("UC-17: 伝言を確認済みにする")
        end

        subgraph ProviderMCP ["事業者用 MCP (/mcp/provider)"]
            UC4("UC-04: 全顧客の進捗・未記録アラートを見る")
            UC5("UC-05: 個別顧客のカルテ・履歴を分析する")
            UC6("UC-06: 指導メニュー・目標値を更新する")
            UC7("UC-07: 期間設定つき伝言・AI指示を登録する")
            UC8("UC-08: 顧客・スタッフの招待リンクを発行する")
            UC11("UC-11: 顧客との契約を終了する")
            UC12("UC-12: 顧客の担当を替える（オーナー）")
            UC13("UC-13: 伝言のスタンプを確認・登録する")
            UC14("UC-14: お店の指導方針を確認する")
            UC15("UC-15: お店の指導方針を管理する（オーナー）")
            UC16("UC-16: 顧客ごとの指導方針を選ぶ")
        end
    end

    Client --> UC1
    Client --> UC2
    Client --> UC3
    Client --> UC9
    Client --> UC10
    Client --> UC17
    UC2 -. "会話開始時に自動実行" .-> UC1
    UC3 -. "連絡先URLと送信下書き提示" .-> LINE

    Provider --> UC4
    Provider --> UC5
    Provider --> UC6
    Provider --> UC7
    Provider --> UC8
    Provider --> UC11
    Provider --> UC12
    Provider --> UC13
    Provider --> UC14
    Provider --> UC15
    Provider --> UC16
```

## **3.1 ユースケース図の読み解きポイント**

* **エンドポイント境界**: 顧客と事業者が接続するMCPエンドポイントが物理的に分かれており、顧客側から事業者専用ツール（UC-04〜08、UC-11〜16）を呼び出すプロトコル上の経路が存在しない構造を明示しています。  
* **自動連鎖（UC-2 to UC-1）**: 顧客が「今日何すればいい？」と発言した場合、AI側のシステムプロンプト（`SKILL.md`）により、記録や回答の前に必ず `get_daily_briefing`（UC-01）が内部で先行実行され、最新のコンテキストを取得します。サーバーは会話（セッション）を記憶しないため、「会話開始時」の判定はAIクライアント側の責務とし、サーバーは毎回DBから最新状態を返すだけの冪等な読み取りツールとして実装します。  
* **公式LINEへのハンドオフ（UC-3 to LINE）**: AIが自律的に解決できない「予約変更の確定」や「重大な体調異常」が発生した場合、AIが直接処理するのではなく、外部連絡チャネルへ確実・迅速に誘導します。

# **4\. システムアーキテクチャ設計**

## **4.1 技術スタック選定理由**

* **エッジ実行環境（Cloudflare Workers \+ Hono \+ `agents/mcp/server` の `createMcpHandler` \+ `@modelcontextprotocol/server` v2）**:  
  グローバルエッジでの低レイテンシ処理を実現し、コールドスタートを極小化。MCP仕様 `2026-07-28` の**ステートレスStreamable HTTP**を採用し、Durable Objects（`McpAgent`）やMCPセッションを使わずに、1リクエスト＝1回のHTTP POSTで完結させる。リクエストごとにMCPサーバーインスタンスをファクトリ関数で生成し、グローバル共有インスタンスは持たない。  
  * 旧仕様（`2025-11-25` 以前）のクライアントは `createMcpHandler` のレガシー・ステートレスモード（`legacy: "stateless"`）で受け付ける。この場合も `Mcp-Session-Id` は発行せず、GET／DELETEは `405 Method Not Allowed` を返す。  
* **認証・認可基盤（`@cloudflare/workers-oauth-provider` \+ Cloudflare KV）**:  
  ChatGPT / Claudeの外部アクション認証要件であるOAuth 2.1に標準準拠。クライアント登録は仕様 `2026-07-28` で推奨となったCIMD（Client ID Metadata Documents）を優先し、非推奨化されたDCR（Dynamic Client Registration）も後方互換のため当面併用する。KVに保持するのはOAuthのグラント・アクセストークン・リフレッシュトークンのみで、**MCPセッション状態は一切保持しない**。MCPエンドポイントは `OAuthResourceServer` でラップし、毎リクエストBearerトークンを検証する。  
* **LLM推論の配置（サーバーでは行わない）**:  
  サーバーはClaude API等のLLMを一切呼び出さない。助言・要約・アラート文面・LINE連絡文下書きなどの文章生成はすべて利用者側のAIクライアントが担い、サーバーは構造化データの入出力と `SKILL.md`（生成ルール）の配信のみを行う。
  * 会話要約はサーバーで後から作らず、`record_daily_activity` の `summary` 引数としてAIクライアントに記録時に渡させる（顧客用SKILLで必須化）。
  * 写真（食事・フォーム等）の解析も顧客側AIクライアントが行い、サーバーには判定結果のテキスト・数値のみが送られる。写真の原本はフェーズ1では保存しない（将来、事業者の要望に応じてCloudflare R2への保存機能を追加検討。その際は保存期間・同意・アクセス制御を別途設計する）。
  * UC-04のアラート（未記録・体調異常）は、LLM判定ではなくD1上のルール（最終記録日時、記録時に顧客側AIが付与する `condition_level`）で算出する（6.4）。
  * 帰結として、サーバーにLLM APIキー・推論コスト・プロンプトインジェクション経由のサーバー側誤動作リスクが存在しない。
* **データベース（Cloudflare D1）**:  
  Workersと親和性の高いサーバーレス分散SQLite。リレーショナルモデルによるRow-Levelの厳密なテナント・顧客分離を担保。

## **4.2 システムアーキテクチャ図（Mermaid定義）**

```
flowchart TB
    subgraph ClientSide ["ユーザー端末（既存LLMアプリ）"]
        C_App["顧客のスマホ<br/>ChatGPT / Claude"]
        P_App["事業者のPC / スマホ<br/>ChatGPT / Claude"]
        LINE_App["公式LINEアプリ<br/>(予約変更・緊急連絡)"]
    end

    subgraph Cloudflare ["Cloudflare エッジ基盤"]
        OAuth["OAuth 2.1 認可サーバー<br/>(@cloudflare/workers-oauth-provider)"]
        KV[("Cloudflare KV<br/>OAuthグラント / トークン<br/>(MCPセッションは保持しない)")]

        subgraph Worker ["Cloudflare Workers (Hono + createMcpHandler / MCP SDK v2)<br/>ステートレス: リクエスト毎にサーバー生成"]
            MCP_C["顧客用 MCP エンドポイント<br/>POST /mcp/client<br/>(個人スコープ制限 + 顧客用SKILL.md)"]
            MCP_P["事業者用 MCP エンドポイント<br/>POST /mcp/provider<br/>(担当顧客横断スコープ + 事業者用SKILL.md)"]
            Core["共通ドメインロジック / アクセス制御層"]
        end

        D1[("Cloudflare D1 (SQLite)<br/>workspaces / users / client_profiles<br/>programs / daily_logs / timed_messages<br/>invites / idempotency_keys")]
    end

    C_App -- "1. OAuth認証 / Streamable HTTP (毎回POST + Bearer)" --> OAuth
    P_App -- "1. OAuth認証 / Streamable HTTP (毎回POST + Bearer)" --> OAuth
    OAuth <--> KV
    OAuth -- "2. ロール付きトークン検証" --> MCP_C
    OAuth -- "2. ロール付きトークン検証" --> MCP_P

    MCP_C --> Core
    MCP_P --> Core
    Core <--> D1

    C_App -. "3. get_contact_guide経由で誘導" .-> LINE_App
```

## **4.3 ステートレス通信方式設計（Streamable HTTP）**

### **4.3.1 基本方針**

| 項目 | 方針 |
| :---- | :---- |
| **準拠仕様** | MCP `2026-07-28`（ステートレス版）を正とする。旧版 `2025-11-25` 以前のクライアントはセッションを発行しないレガシー・ステートレスモードで互換受付。 |
| **トランスポート** | Streamable HTTP。各エンドポイント（`/mcp/client`, `/mcp/provider`）は**POSTのみ**受け付ける単一パス。1つのJSON-RPCリクエスト＝1回のHTTP POST。 |
| **セッション** | 持たない。`initialize` ハンドシェイク・`Mcp-Session-Id` ヘッダーは使用しない（旧クライアントから届いた `Mcp-Session-Id` は無視し、発行・返却もしない）。 |
| **サーバーインスタンス** | リクエストごとにファクトリ関数でMCPサーバーを生成・破棄。Worker isolate間で共有する可変状態を持たない。 |
| **ユーザー識別** | 毎リクエストのBearerトークン（OAuth 2.1）からのみ導出。接続やセッションに紐づく暗黙の文脈は存在しない。 |
| **状態の置き場** | 業務状態はすべてD1、認可状態はKV。リクエストをまたぐ文脈が必要な場合は、サーバーが発行するハンドル（ID）をツール引数・戻り値で明示的に受け渡す。 |
| **応答形式** | `application/json`（単一JSON応答）。サーバーはLLM推論・画像解析を行わずD1の読み書きのみで完結するため、長時間処理は発生しない想定。将来長時間化するツールが生じた場合のみ `text/event-stream`（そのリクエスト専用のSSE）で `notifications/progress` を返す。 |
| **スケール** | どのエッジロケーション・isolateでも任意のリクエストを処理可能。スティッキーセッション、Durable Objectsによる接続保持は不要。 |

### **4.3.2 HTTPインターフェース仕様**

| メソッド | 用途 | 応答 |
| :---- | :---- | :---- |
| `POST /mcp/client`, `POST /mcp/provider` | `server/discover`, `tools/list`, `tools/call`, `resources/read` 等すべてのJSON-RPCリクエスト | `200`（JSON または リクエスト専用SSE） |
| `GET` | 旧仕様のスタンドアロンSSEストリーム（廃止） | `405 Method Not Allowed` |
| `DELETE` | 旧仕様のセッション終了（廃止） | `405 Method Not Allowed` |

**必須リクエストヘッダー（クライアント → サーバー）**

| ヘッダー | 内容 | サーバー側の検証 |
| :---- | :---- | :---- |
| `Authorization` | `Bearer <access_token>` | `OAuthResourceServer` で毎回検証。無効時 `401` ＋ `WWW-Authenticate`（Protected Resource Metadata URLを提示）。 |
| `MCP-Protocol-Version` | 例: `2026-07-28` | ボディ `_meta` の `io.modelcontextprotocol/protocolVersion` と不一致なら `400`（`HeaderMismatch` `-32020`）。未対応版は `400`（`UnsupportedProtocolVersion` `-32022`）。 |
| `Mcp-Method` | JSON-RPCの `method`（例: `tools/call`） | ボディと照合。 |
| `Mcp-Name` | `tools/call` のツール名等（例: `record_daily_activity`） | ボディと照合。WAF・レート制限のキーとして利用可能。 |
| `Accept` | `application/json, text/event-stream` | — |
| `Origin`（ブラウザ経由時） | — | 許可リスト外は `403`（DNSリバインディング対策）。 |

**リクエストごとの `_meta`（ボディ）**: `io.modelcontextprotocol/protocolVersion`、`io.modelcontextprotocol/clientCapabilities`、`io.modelcontextprotocol/clientInfo` を毎回受け取る。サーバーは各結果の `_meta` に `io.modelcontextprotocol/serverInfo` を付与し、全結果に `resultType`（通常は `"complete"`）を設定する。

### **4.3.3 旧セッション依存機能の置き換え**

| 旧方式（セッションあり） | 本設計（ステートレス） |
| :---- | :---- |
| `initialize` で能力・バージョンを交渉 | 毎リクエストの `_meta` で伝達。サーバーは `server/discover` を実装し、対応バージョン・能力・`instructions`（エンドポイント共通の基本SKILL）を返す。 |
| 接続単位でツール一覧を出し分け | エンドポイント（`/mcp/client` / `/mcp/provider`）単位で固定のツール一覧を返す。業種ごとの差分はツール一覧ではなく、ツール結果の内容（6.2の業種別SKILL）で表現する。`tools/list` は決定的な順序で返し、`ttlMs` / `cacheScope: "private"` を付与。 |
| セッション内の会話文脈を保持 | 保持しない。毎回 `get_daily_briefing` 等でD1から最新状態を取得。 |
| サーバー起点の確認要求（`elicitation/create` をSSEで送信） | サーバー起点の確認要求は使わない。MRTR（`resultType: "input_required"`）も、ChatGPT等の対応がそろうまで使わない。確認が必要な操作は、ツール呼び出しを2段階に分ける方式（4.3.6）で全クライアント共通に実現する。 |
| GETストリームでの変更通知・`resources/subscribe` | 使用しない（ツール一覧は固定のため `listChanged` 通知不要）。将来必要になった場合のみ `subscriptions/listen` を検討。 |
| `Last-Event-ID` によるSSE再開 | 廃止。ストリーム断時はクライアントが新しいリクエストIDで再送する前提とし、書き込み系ツールは冪等化（4.3.4）。 |

### **4.3.4 冪等性設計（書き込み系ツール）**

ステートレス方式ではストリーム断・タイムアウト時にクライアントが同じ操作を再送し得るため、書き込み系ツールは二重登録を防ぐ。

* 対象ツール: `record_daily_activity`, `update_client_program`, `set_timed_message`, `create_invite`, `request_withdrawal`, `end_client_contract`, `reassign_client`, `manage_guidance_policy`, `assign_guidance_policy`  
* 各ツールの入力スキーマに任意引数 `idempotency_key`（UUID）を設ける。AIクライアントが指定しない場合は、サーバーが `user_id + ツール名 + 正規化した引数のハッシュ + 時間窓（例: 10分）` から生成する。  
* D1の `idempotency_keys` テーブル（`key`, `user_id`, `tool_name`, `result_json`, `created_at`）に結果を保存し、同一キーの再送には保存済み結果を返す。保持期間は24時間とし、Cron Triggerで削除。

```sql
CREATE TABLE idempotency_keys (
    key TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    tool_name TEXT NOT NULL,
    result_json TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
```

### **4.3.5 エラー応答方針**

| 事象 | HTTPステータス | JSON-RPCエラー |
| :---- | :---- | :---- |
| トークン無効・期限切れ | `401` | —（`WWW-Authenticate` で再認可を促す） |
| ロール不一致（顧客トークンで `/mcp/provider` 等） | `403` | — |
| ヘッダーとボディの不一致・必須ヘッダー欠落 | `400` | `-32020` HeaderMismatch |
| 未対応のプロトコルバージョン | `400` | `-32022` UnsupportedProtocolVersion（対応版一覧を返却） |
| 未実装メソッド | `404` | `-32601` Method not found |
| 他顧客データへのアクセス試行 | `200` | ツール結果 `isError: true`（対象が存在しない扱い。存在有無を漏らさない） |

### **4.3.6 確認が必要な操作（2段階呼び出し）**

退会・契約終了・目標値の上書きなど取り消しにくい操作と、顧客に届く伝言の登録は、MRTR（`input_required`）に頼らず、同じツールを2回呼ぶ方式で確認する。ChatGPT（旧版プロトコル）・Claude（新版）どちらでも同じ動きになり、サーバーは状態を持たない。

1. **1回目（`confirm_token` なし）**: 実行せず、「何が起きるか」のプレビュー（例: 「佐藤さんのアカウントを無効化し、30日後に記録をすべて削除します」）と `confirm_token` を返す。ツール結果に「ユーザーに内容を確認し、同意を得てから `confirm_token` を付けて再度呼ぶこと」と明記する。  
2. **2回目（`confirm_token` あり）**: トークンを検証して実行する。

* **対象ツール**: `request_withdrawal`, `end_client_contract`, `update_client_program`（既存の目標値を上書きする場合）, `reassign_client`, `set_timed_message`（登録する場合。詳細設計4.10）, `manage_guidance_policy`, `assign_guidance_policy`  
* **`confirm_token` の中身**: `user_id`, ツール名, 正規化した引数のハッシュ, 有効期限（発行から10分）をHMAC署名したもの。D1には保存しない。  
* **検証**: 署名、有効期限、呼び出しユーザー・ツール名・引数ハッシュの一致を確認する。引数が1回目と変わっていれば拒否し、改めて1回目からやり直させる。  
* **再利用の防止**: 2回目の実行は `idempotency_key` として `confirm_token` のハッシュを使い（4.3.4）、同じトークンでの再送は保存済み結果を返す。  
* **ツール注釈**: 対象ツールには `destructiveHint: true` を付け、AIクライアント側の確認UIも併用されるようにする。

## **4.4 認証・アカウント管理設計**

### **4.4.1 基本方針**

| 項目 | 方針 |
| :---- | :---- |
| **登録方式** | 招待制（フェーズ1）。招待リンクを持たない人はアカウントを作れない。将来（フェーズ2）に事業者のセルフサインアップを追加する（4.4.4）。 |
| **顧客の本人確認** | LINEログイン（OpenID Connect）。公式LINEと同じアカウントで、追加のパスワードを持たせない。 |
| **事業者の本人確認** | Googleログイン（OpenID Connect）。 |
| **認可サーバーとの関係** | `@cloudflare/workers-oauth-provider` の認可画面（`/authorize`）で、エンドポイントに応じて上流IdP（`/mcp/client` → LINE、`/mcp/provider` → Google）へリダイレクトし、戻ってきたIdPの `sub` を `users` と突合する。管理画面などのフロントエンドは作らず、必要な画面は認可フローの同意・エラー画面のみ。 |
| **トークンのprops** | `user_id`, `workspace_id`, `role`（`client` / `provider`）, `provider_role`（`owner` / `staff`、事業者のみ）。 |

### **4.4.2 アカウント作成フロー**

1. **ワークスペースとオーナー事業者**: 運営者（ナカシャクリエイテブ）が管理用CLI（wrangler経由のスクリプト）でワークスペース（`domain_type` を含む）を作成し、オーナー事業者用の招待リンクを発行する。
2. **オーナーの登録**: オーナーが招待リンクを開き、Googleログインで本人確認すると、`users`（`role=provider`, `provider_role=owner`）が作成される。その後ChatGPT / Claudeに事業者用MCPを接続する。
3. **スタッフ事業者・顧客の招待**: 事業者が事業者用MCPの `create_invite`（UC-08）で招待リンクを発行する。スタッフ招待はオーナーのみ、顧客招待は全事業者が可能で、発行者が担当事業者（`assigned_provider_id`）になる。
4. **顧客の登録**: 顧客が招待リンクを開き、LINEログインで本人確認し、健康情報の取り扱いに同意する（6.3）と `users`・`client_profiles` が作成され、続けて顧客用MCPの接続手順（ChatGPT / Claudeでのコネクタ追加方法）を案内する。

* 招待リンクは1回限り使用可能・有効期限7日。トークンはハッシュのみをD1に保存する。  
* 同じIdPアカウントは1ワークスペース・1ロールにのみ紐づく（フェーズ1）。

```sql
CREATE TABLE invites (
    token_hash TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    role TEXT NOT NULL CHECK (role IN ('client', 'provider')),
    provider_role TEXT CHECK (provider_role IN ('owner', 'staff')),
    assigned_provider_id TEXT REFERENCES users(id),
    created_by TEXT REFERENCES users(id),  -- 運営者CLI発行時はNULL
    expires_at DATETIME NOT NULL,
    used_at DATETIME,
    used_by TEXT REFERENCES users(id)
);
```

### **4.4.3 権限の区分**

| 操作 | オーナー事業者 | スタッフ事業者 | 顧客 |
| :---- | :---- | :---- | :---- |
| 顧客招待（自分が担当） | ○ | ○ | × |
| スタッフ事業者招待 | ○ | × | × |
| 顧客の閲覧・更新・契約終了（UC-04〜07、UC-11） | ○（ワークスペースの全顧客） | ○（自分の担当顧客のみ） | × |
| 担当替え（UC-12） | ○ | × | × |
| 自分のデータの記録・閲覧・退会（UC-01〜03、UC-09〜10） | — | — | ○ |

### **4.4.4 将来拡張: 事業者のセルフサインアップ（フェーズ2）**

最終的には、事業者が誰でもGoogleログインで登録し、その場でワークスペースとオーナーが作成される形にする。フェーズ1の時点で、ワークスペース作成処理を「運営者CLI」と「サインアップ処理」の両方から呼べる共通関数として実装し、フェーズ2では入口を追加するだけで済むようにする。フェーズ2着手時に、課金、利用規約同意、不正登録対策を別途設計する。

# **5\. 主要業務シーケンス図**

## **5.1 期間付き伝言の注入と日々の記録フロー**

事業者が設定した伝言・指示が、顧客の次回アクセス時に自動的に注入され、指導の一貫性を維持するシーケンスです。図中の各矢印（ツール呼び出し）はそれぞれ独立したHTTP POSTであり、サーバーは呼び出し間で状態を保持しません（詳細は5.3）。

```
sequenceDiagram
    actor Provider as 事業者
    participant P_MCP as 事業者用MCP
    participant D1 as Cloudflare D1
    participant C_MCP as 顧客用MCP
    actor Client as 顧客

    Provider->>P_MCP: 「来週水曜まで佐藤さんは膝配慮で自重のみと伝言して」
    P_MCP->>D1: timed_messagesへ保存 (valid_from〜valid_until)
    D1-->>P_MCP: 登録完了
    P_MCP-->>Provider: 伝言登録完了を報告

    Note over Client,D1: 翌日、顧客がジムでスマホのAIを開く
    Client->>C_MCP: 「今日ジム来たよ！何やろうか？」（食事写真も送信）
    Note left of C_MCP: 写真はAIクライアント側で解析し、<br/>判定結果のみをツール引数で送る
    Note right of C_MCP: SKILL.mdルールにより初回ツール強制実行
    C_MCP->>D1: get_daily_briefing (有効期限内の伝言・メニュー取得)
    D1-->>C_MCP: 目標値 + 伝言「膝配慮で自重のみ」を返却
    C_MCP-->>Client: 伝言を冒頭で伝えつつ、膝に優しい自重メニューを提案
    Client->>C_MCP: 実施した種目・食事内容を報告
    C_MCP->>D1: record_daily_activity でログ保存
```

## **5.2 予約変更・体調トラブル時のLINE誘導フロー**

AIが対応できないトランザクションを検知し、公式LINEへスムーズにエスカレーションするシーケンスです。

```
sequenceDiagram
    actor Client as 顧客
    participant C_MCP as 顧客用MCP
    participant D1 as Cloudflare D1
    actor LINE as 公式LINE (事業者)

    Client->>C_MCP: 「さっきスクワットで右膝に痛みが出た。明日の予約も変更したい」
    C_MCP->>D1: record_daily_activity (体調ログとして痛みを記録)
    C_MCP->>D1: get_contact_guide (ワークスペースのLINE URL・担当事業者名取得)
    D1-->>C_MCP: LINE URL + 事業者名
    C_MCP-->>Client: 運動中止の助言 ＋ 公式LINEリンク ＋ コピペ用連絡文下書きを提示
    Client->>LINE: ワンタップでLINEを開き、下書きを貼り付けて送信
```

## **5.3 ステートレスなリクエスト処理シーケンス**

1回のツール呼び出しがサーバー内でどう処理されるかを示します。初回接続時もハンドシェイクはなく、すべてのリクエストが同じ手順で単独処理されます。

```
sequenceDiagram
    participant App as AIクライアント<br/>(ChatGPT / Claude)
    participant RS as OAuthResourceServer<br/>(トークン検証)
    participant KV as Cloudflare KV
    participant H as createMcpHandler<br/>(リクエスト毎にサーバー生成)
    participant Core as ドメインロジック
    participant D1 as Cloudflare D1

    opt 任意（初回など）
        App->>RS: POST /mcp/client  server/discover
        RS->>H: 検証済みリクエスト
        H-->>App: 対応バージョン・能力・instructions
    end

    App->>RS: POST /mcp/client  tools/call<br/>Authorization: Bearer / MCP-Protocol-Version<br/>Mcp-Method: tools/call / Mcp-Name: record_daily_activity
    RS->>KV: アクセストークン検証
    KV-->>RS: props (user_id, workspace_id, role)
    alt トークン無効
        RS-->>App: 401 + WWW-Authenticate
    else 有効
        RS->>H: ctx.props 付きで転送
        H->>H: ヘッダー/ボディ整合・バージョン検証<br/>role=client を確認・McpServer生成
        H->>Core: ツール実行 (user_id, workspace_id 強制付与)
        Core->>D1: idempotency_key 確認
        alt 既処理
            D1-->>Core: 保存済み結果
        else 未処理
            Core->>D1: daily_logs INSERT + idempotency_keys 保存
        end
        Core-->>H: 結果
        H-->>App: 200 application/json<br/>resultType: complete / serverInfo
        Note over H: サーバーインスタンス破棄<br/>(状態は残らない)
    end
```

# **6\. セキュリティ・データ分離およびマルチ業種拡張設計**

## **6.1 Row-Level Security（RLS）相当のデータアクセス制御**

本アーキテクチャでは、MCPエンドポイントレベルでテナントおよびユーザーIDの検証を強制し、データ漏洩を構造的に排除します。

* **トークンコンテキストの抽出**:  
  ステートレス方式のため、認可判断は接続時に一度だけではなく**毎リクエスト**行います。`OAuthResourceServer` が検証したトークンの `props` を `getMcpAuthContext()` 経由でツールハンドラに渡し、以下のクレームを抽出・検証します（セッションに認可結果をキャッシュしない）。  
  * `token.user_id`: 実行ユーザーの一意識別子  
  * `token.workspace_id`: 所属テナントの一意識別子  
  * `token.role`: `client` または `provider`  
* **顧客エンドポイント（`/mcp/client`）のクエリ強制制限**:  
  顧客コンテキストでは、他者のデータアクセスを防ぐため、すべてのデータ操作に以下を無条件付与します。

```
WHERE workspace_id = token.workspace_id AND client_id = token.user_id
```

* **事業者エンドポイント（`/mcp/provider`）の権限制限**:  
  担当事業者は1顧客につき1人（`client_profiles.assigned_provider_id`）とします。スタッフ事業者の閲覧スコープは、自身が所属するテナントかつ担当に割り当てられた顧客に限定します。

```
-- provider_role = 'staff'
WHERE workspace_id = token.workspace_id AND assigned_provider_id = token.user_id
```

  オーナー事業者はワークスペース内の全顧客を閲覧・更新でき、`reassign_client`（UC-12）で担当を付け替えられます。

```
-- provider_role = 'owner'
WHERE workspace_id = token.workspace_id
```

  `provider_role` はトークンの `props` から取得し、ツール引数やAIの申告では変更できません。複数担当（例: トレーナー＋栄養士）は将来、担当表 `client_assignments` を追加して対応を検討します。

* **エンドポイントとロールの突合**:  
  `/mcp/client` は `token.role = client`、`/mcp/provider` は `token.role = provider` のトークンのみ受け付け、不一致は `403` で拒否します。`requiredScopes` は宣言のみで強制されないため、ロール・スコープの検査はハンドラ側で必ず実装します。  
* **ヘッダーを使った境界防御**:  
  `Mcp-Method` / `Mcp-Name` ヘッダーにより、Cloudflare WAF・Rate Limitingでボディを解析せずにツール単位のレート制限（例: `record_daily_activity` はユーザーあたり毎分30回）を適用します。サーバーはヘッダーとボディの一致を必ず検証し、不一致を拒否します。  
* **秘匿情報の取り扱い**:  
  トークンの `props` をログ・ツール結果に出力しません。`confirm_token`（4.3.6）はクライアントを経由して往復するため、HMAC署名と有効期限を付与し、改ざん・再利用を検知します。

## **6.2 マルチ業種対応のプラグイン設計（拡張性）**

本システムは、コアエンジンの実装を変更することなく、複数業種への水平展開が可能なスキーマ・プロンプト設計を採用しています。

| 業種区分（domain\_type） | 特化型プロンプト（SKILL.md）の挙動 | attributes\_json / metrics\_json の格納例 |
| :---- | :---- | :---- |
| **パーソナルトレーニング**(`fitness`) | PFCバランス計算、筋肉部位別の疲労度判定、フォーム指導プロンプト | `{ "weight_kg": 68.5, "target_calories": 2100, "protein_g": 140, "injuries": ["right_knee"] }` |
| **パーソナル英会話**(`english`) | 語彙・文法添削、シャドーイング音声分析、日次学習時間トラッキング | `{ "target_cefr": "B2", "daily_study_min": 60, "weakness": ["relative_pronouns", "phrasal_verbs"] }` |
| **美容・エステサロン**(`beauty_esthetic`) | 肌質・水分量トラッキング、施術後ダウンタイム配慮、ホームケア指導 | `{ "skin_type": "dry_sensitive", "current_regimen": ["retinol_0.1"], "recent_treatment": "peeling" }` |

* **動的プロンプト注入（ステートレス対応）**:  
  セッション開始時の一度きりの注入はできないため、`SKILL.md` を2層に分けて配信します。  
  * **共通層**: エンドポイント（顧客用／事業者用）共通の振る舞い・ガードレールを `server/discover` の `instructions` として返します。全ユーザー共通のため、キャッシュ可能です。  
  * **業種層**: トークンの `workspace_id` から `domain_type` を解決し、該当する業種別 `SKILL.md` の要点を `get_daily_briefing` の結果に毎回同梱します。ツール一覧は業種で変えず、内容のみを切り替えます。  
* **SKILLの管理**:  
  * 共通層・業種層の `SKILL.md` はリポジトリ内のMarkdownとして運営者が管理し、デプロイで更新します。版番号を付け、`get_daily_briefing` の結果にも版を含めます。  
  * 店ごとの口調・重視する指標・店独自のルールは、ワークスペースの `skill_addendum`（追記欄、文字数上限あり）として運営者CLIで登録します。登録時に運営者が内容を確認し、安全ルールと矛盾するものは登録しません。事業者がSKILL本体を書き換える手段は設けません。店が自分で書けるのは、最下位の「お店の指導方針」（詳細設計15章）だけです。  
* **指示の層・範囲・優先順位**: AIに届く指示は次の5層です。下位の層は上位の層を「厳しくする（狭める）」ことはできても「緩める」ことはできず、食い違う場合は上位に従うことを共通層に明記します。

| 優先度 | 層 | 書き手 | 書いてよい範囲 |
| :---- | :---- | :---- | :---- |
| 1 | 共通層SKILL | 運営者 | 安全ルール・禁止事項（医療判断をしない、受診を勧める、他者の情報を扱わない等） |
| 2 | 業種層SKILL | 運営者 | 業種の専門知識、記録の付け方、`condition_level` の判定基準 |
| 3 | 店の追記欄（`skill_addendum`） | 運営者（店の要望を登録） | 口調、重視する指標、店独自のルール |
| 4 | AIへの指導方針（`ai_guidance`） | 担当事業者 | その顧客への個別配慮（例: 膝に配慮して自重のみ）。安全ルールを緩める指示（例: 痛くても続けさせる）は無効 |
| 5 | お店の指導方針の型 | オーナー | 顧客ごとに選ぶ、会話の進め方の土台（選ばなければ標準）。安全ルールを緩める指示は無効。運営者の事前確認はない |

* **ラベル付き配信**: `get_daily_briefing` は各層を1つの文章に混ぜず、優先度と書き手を示す見出し付きの構造で返します（例: `{"priority": 1, "source": "運営者・安全ルール", "text": ...}`）。共通層の安全ルールは `server/discover` の `instructions` を読まないクライアントにも届くよう、ブリーフィングにも優先度1として毎回含めます。  
* **汎用JSONスキーマ**:  
  D1データベースの `programs` および `daily_logs` テーブル内にJSONカラム（`attributes_json`, `metrics_json`）を設けることで、業種固有の細かな指標追加に伴うスキーママイグレーションを不要にしています。


## **6.3 健康情報（要配慮個人情報）の同意と削除**

体調・ケガ・体重・肌状態などの記録は個人情報保護法の要配慮個人情報に当たり得るため、取得前に本人同意を得て、退会・契約終了後は確実に削除する。指導に使わない業種（english）では体調を記録せず、同意文も学習記録向けのものにする（詳細設計8章・13章）。同意の取得・開示・削除の手順は同じ。

* **同意の取得**: 顧客が招待リンクからLINEログインした直後の認可画面で、利用目的（担当事業者による個別指導のため）、記録される情報の種類、担当事業者が記録を閲覧すること、写真は保存しないこと、本システムとAIは医療判断を行わないことを表示し、同意を必須とする。同意しない場合はアカウントを作成しない。  
* **同意の記録**: `users` に `consented_at`（同意日時）と `consent_version`（同意文の版）を保存する。同意文を改訂した場合、旧版で同意した顧客には次回認可時に再同意を求める。  
* **開示**: 顧客は `get_my_records`（UC-09）で自分の記録・同意状況をAI経由で確認できる。  
* **退会・契約終了**: 顧客の `request_withdrawal`（UC-10）または事業者の `end_client_contract`（UC-11）で、2段階確認（4.3.6）を経てアカウントを無効化（`status = 'deactivated'`, `deactivated_at`）する。無効化と同時に該当ユーザーのOAuthグラント・トークンをKVから失効させる。  
* **完全削除**: 無効化から30日後、Cron Triggerで `daily_logs`・`programs`・`timed_messages`・`client_profiles`・`idempotency_keys` の該当行と `users` を物理削除する。30日間は誤操作からの復旧期間とし、復旧は運営者CLIでのみ行う。  
* **保存期間の上限**: フェーズ1では設けない。運用状況を見て「最終記録から一定期間で自動削除」を追加検討する。

## **6.4 記録データ構造と体調異常の判定**

`record_daily_activity` で受け取る記録は、全業種共通の項目と業種別の数値に分けて保存する。

| 項目 | 内容 |
| :---- | :---- |
| `recorded_at` | 出来事の日時（記録した日時ではなく、食事・運動等を行った日時）。 |
| `category` | 記録の種類。業種ごとに許可値を定義（例: fitness = `meal` / `exercise` / `condition` / `body`、english = `study`（体調は記録しない。詳細設計13章）、beauty_esthetic = `homecare` / `skin` / `condition`）。 |
| `summary` | 顧客側AIが書く要約（UC-05のカルテ要約の元データ）。 |
| `metrics_json` | 業種別の数値。業種ごとのJSON Schema（例: fitnessは `weight_kg`, `protein_g`, `fat_g`, `carb_g`, `kcal` 等）でサーバーが検証し、不適合は `isError: true` と修正すべき項目名を返してAIに再送させる。 |
| `condition_level` | 顧客側AIが付ける体調レベル。`normal`（問題なし）／`caution`（軽い不調）／`urgent`（痛み・ケガ・強い肌トラブル等の要対応）。判定基準は業種別SKILLに記述する。体調を記録しない業種（english）では常に `normal`。 |

* **`urgent` 時の連携**: `record_daily_activity` の結果に「`get_contact_guide` を呼び、担当事業者へのLINE連絡を案内すること」という指示を含め、顧客側AIに誘導させる（5.2）。  
* **事業者への通知**: `urgent` の記録があったことを、担当事業者とオーナーにメールで知らせる。本文には顧客や症状を書かない（詳細設計17章）。  
* **事業者側のアラート算出（UC-04）**: `list_clients_status` はD1のルールで以下を算出し、`urgent` → `caution` → 未記録の順に並べる。  
  * 直近7日以内に `urgent` の記録がある  
  * 直近7日以内に `caution` の記録がある  
  * 最終記録から一定日数（ワークスペース設定、既定3日）記録がない  
* **集計・推移**: `metrics_json` は形式が保証されるため、UC-05で体重や学習時間などの推移をD1のJSON関数で集計して返せる。

```sql
CREATE TABLE daily_logs (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    client_id TEXT NOT NULL REFERENCES users(id),
    recorded_at DATETIME NOT NULL,
    category TEXT NOT NULL,
    summary TEXT NOT NULL,
    metrics_json TEXT,
    condition_level TEXT NOT NULL DEFAULT 'normal'
        CHECK (condition_level IN ('normal', 'caution', 'urgent')),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_daily_logs_client ON daily_logs (workspace_id, client_id, recorded_at);
```

## **6.5 事業者が登録する情報の公開範囲**

顧客側AIに渡った情報は、顧客が尋ねればAIがそのまま見せ得るため、「AIに伏せさせる」設計はとらない。事業者が登録する情報は、顧客に渡るかどうかで項目を分ける。

| 項目 | 登録ツール | 顧客側AIに渡るか | 用途・書き方 |
| :---- | :---- | :---- | :---- |
| `direct_note`（伝言） | `set_timed_message` | 渡る（`get_daily_briefing`） | 顧客への直接のメッセージ。 |
| `ai_guidance`（AIへの指導方針） | `set_timed_message` | 渡る（`get_daily_briefing`） | AIの指導トーン・配慮事項（例: 「膝に配慮し自重メニューのみ提案」）。顧客が読んでも問題ない書き方にする。 |
| お店の指導方針の型 | `manage_guidance_policy` | 渡る（`get_daily_briefing`） | 顧客ごとに選ぶ、AIの会話の進め方。顧客が読んでも問題ない書き方にする。 |
| `provider_note`（事業者メモ） | `update_client_program` | **渡らない**（`get_client_detail` でのみ返す） | 事業者間の引き継ぎ・内部メモ。 |

* 事業者用SKILLと `set_timed_message` のツール説明に「`ai_guidance` は顧客が読む可能性がある。顧客への評価や内部メモは書かず、`provider_note` を使うこと」と明記する。  
* 顧客用エンドポイントのクエリは `provider_note` 列を選択しない（列単位で除外し、取り違えによる漏えいを防ぐ）。

## **6.6 連絡先の管理と緊急時の扱い**

* **連絡先の登録**: ワークスペース単位で、公式LINEのURL（必須）、電話番号・受付時間（任意）を `workspaces` に保持する。登録・変更は運営者CLIで行う（フェーズ1）。担当事業者ごとの個別連絡先は持たない。  
* **`get_contact_guide` の戻り値**: 連絡先、担当事業者名、受付時間、下書きに含めるべき項目（氏名・発生日時・症状・予約の希望）。文面はサーバーで作らず、顧客側AIが会話内容から作成する。  
* **医療が必要な場合のルール**: 顧客用SKILLに「強い痛み・腫れ・しびれ・出血・呼吸の異常など医療が必要と思われる場合は、LINE連絡より先に医療機関の受診を勧め、緊急時は119番通報を促す」と明記する。このとき `condition_level` は `urgent` とする（6.4）。  
* **免責**: 本システムとAIは医療判断を行わない旨を同意文（6.3）に含める。

## **6.7 バックアップとログ**

削除の約束（6.3）と矛盾しないよう、健康情報がバックアップやログに長く残らない構成にする。

* **バックアップ**: D1標準のTime Travel（過去30日の任意時点に復元可能）のみを用い、独自のエクスポートや外部バックアップは作らない。退会・契約終了したデータは、Cron削除から最長30日でバックアップからも消える。  
* **ログ**: Workers Logsには、ツール名、結果ステータス、処理時間、エラー種別、ハッシュ化したユーザーID・ワークスペースIDのみを記録する。ツール引数、記録内容（`summary`・`metrics_json`）、トークンの `props`、`confirm_token` は記録しない。  
* **監視・通知**: エラー率の上昇、認証失敗の急増、Cron（削除・期限切れデータ掃除）の失敗を検知した場合、運営者にメールで通知する。

# **7\. 参照仕様**

* MCP仕様 `2026-07-28` 変更履歴: https://modelcontextprotocol.io/specification/2026-07-28/changelog
* MCP仕様 Streamable HTTP（`2026-07-28`）: https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http
* Cloudflare Agents `createMcpHandler`: https://developers.cloudflare.com/agents/model-context-protocol/apis/handler-api/

# **8\. 詳細設計への持ち越し事項**

基本設計レビュー（v1.2）で方針は確定し、以下は詳細設計で決める。

* 残りのテーブル定義（`workspaces`, `users`, `client_profiles`, `programs`, `timed_messages`）と、`programs` の変更履歴の持ち方  
* 同じ期間に複数の伝言・指導方針が重なった場合の並び順と上限  
* 各ツールの入出力スキーマ（業種別 `metrics_json` のJSON Schemaを含む）  
* ツール単位のレート制限値（4.3・6.1の例を確定値にする）  
* 同意文・利用規約の文面（6.3・6.6の要素を含める）  
* フェーズ2（事業者セルフサインアップ）の課金・規約同意・不正登録対策  


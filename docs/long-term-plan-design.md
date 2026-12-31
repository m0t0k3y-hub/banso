# 長期プラン 詳細設計の案（1段階目）

`long-term-plan.md` の7章のうち、1段階目（計画と期、今週の内容、記録との照合、一時停止）の設計案。

* **状態**: 判断は確定（2026-12-31）。土台と事業者側（2〜4章、5章の再開、6.1〜6.5）は実装し、`detailed-design.md` の2.9・4.20〜4.23・18章に移した。顧客側（5章の自動停止、7章、8章）も実装し、18.4〜18.6に移した。**移した所は `detailed-design.md` が正**。6.6の一覧への表示と、9章のダミー顧客も実装し、4.7・9章に移した。未実装は2段階目（9章の「2段階目に送るもの」）だけ。
* 共通規約（ID、日時、エラー、2段階確認、冪等性）は `detailed-design.md` の1章と4.1に従う。
* 対象の業種は fitness と english。beauty_esthetic で計画を作ろうとしたら `FORBIDDEN_ACTION` を返す。
* Moto と確定した判断は10章にまとめる。

# 1. 用語

| 用語 | 意味 |
| :--- | :--- |
| 計画 | 全体（ゴール・期限・動かせない条件・見直しの曜日）と、期の並び。有効な計画は顧客ごとに1つまで。 |
| 週の内容 | その週に行う項目と量。次の内容が始まるまで有効で、更新がなければ同じ内容が続く。 |
| 週 | 見直しの曜日に始まる7日間。店の日付で数える。開始日が見直しの曜日でなければ、最初の週だけ短くなる。 |
| 何週目か | 開始日を含む週を1とする。停止中も進む。 |
| いまの期 | いま有効な「週の内容」に書かれた期。期だけを別に進めることはしない。 |

# 2. テーブル

```sql
-- migrations/0007_plans.sql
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
    body_json TEXT NOT NULL,             -- 3.1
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
    body_json TEXT NOT NULL,             -- 3.2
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

* **ある日の週の内容**: `effective_from <= その日` の行を、`effective_from`、`version` の新しい順に並べた先頭。来週分を登録したあとで今週分を直しても、来週分は消えない。同じ日から始まる行は、あとの版が勝つ。
* **削除**: 顧客の物理削除で、すべて一緒に消える。`changed_by` などは事業者だけを指すので、顧客の削除を妨げない。

# 3. 計画の中身

## 3.1 全体と期（plan_versions.body_json）

| 項目 | 必須 | 内容 | 顧客に渡すか |
| :--- | :--- | :--- | :--- |
| `goal` | ○ | ゴール。200字まで | 渡す |
| `deadline` | — | 期限の日付 | 渡す |
| `constraints` | — | 動かせない条件。200字まで×10件 | 渡す（AIが守るため） |
| `review_weekday` | ○ | 見直しの曜日。`mon`〜`sun` | 渡す |
| `phases` | ○ | 期の配列。1〜6件 | 名前とねらいだけ |
| `phases[].name` / `aim` | ○ | 50字 / 200字まで | 渡す |
| `phases[].target_weeks` | ○ | 目安の週数。1〜26 | 渡さない |
| `phases[].min_weeks` | — | 最短の週数。`target_weeks` 以下 | 渡さない |
| `phases[].advance_condition` | — | 次の期へ進む条件。300字まで | 渡さない |

渡さない項目は、顧客側の結果を組み立てるときに落とす。事業者向けの評価や内部の情報は、これまでどおり `provider_note` に書く。

## 3.2 週の内容（plan_weeks.body_json）

業種ごとのスキーマを `schemas/plan-weeks/` に置き、`schemas/metrics/` と同じ検証器で調べる。

| 項目 | fitness | english |
| :--- | :--- | :--- |
| `sessions_per_week` | 必須。1〜7 | 使わない |
| `items`（1〜20件） | 下の項目 | 下の項目 |
| `items[].no` | 必須。1〜20で重複なし | 同じ |
| `items[].name` | 必須。100字まで | 同じ |
| 量 | `sets`・`reps`・`weight_kg`・`duration_sec`・`duration_min`（任意） | `measure` が必須。`times` なら `times`（週の回数）、`minutes` なら `minutes`（週の合計分）、`range` なら `range`（範囲の文章、200字まで）を付ける |
| `items[].session` | 任意。何回目に行うか（1〜7）。省けば毎回行う | 使わない |
| `items[].note` | 任意。200字まで | 同じ |
| `light_menu` | 任意。軽くするときの代わり。500字までの文章 | 同じ |

* 食事の目標は入れない。いまの `attributes` をそのまま使う。
* 項目の番号は、その週の内容の中だけで意味を持つ。種目を替えたら同じ番号を使い回してよい（記録は `plan_week_id` と組で持つため）。

# 4. 状態

サーバーが毎回計算する。上から順に、最初に当てはまるものにする。

| 状態 | 条件 | 顧客に渡す週の内容 |
| :--- | :--- | :--- |
| `none` | 有効な計画がない | — |
| `paused` | 再開していない停止がある | 渡さない |
| `not_started` | 今日が開始日より前 | 渡さない |
| `rebuild` | 長く休み、まだ組み直していない（下記） | `light_menu` だけ |
| `active` | 上のどれでもない | 全部 |

止めている間は、AIに「勧めないで」と頼むだけでなく、**サーバーが内容を渡さない**。

**`rebuild` の判定**

* 活動日 = fitness は `exercise`、english は `study` の記録がある日。
* 基準日 = 開始日、いま有効な「週の内容」を登録した日、最後に再開した日のうち、いちばん新しい日。
* 活動日と今日を並べ、14日以上あいた所があり、14日目が基準日より後なら `rebuild`。
* 軽い内容を1回行っただけでは解除しない。事業者が週の内容を登録し直すか、計画を止めて再開すると解除する。
* 休む前の活動日がなければ、開始日から数える。日数は定数にし、専門家の回答で変えられるようにする。

# 5. 一時停止

* **自動で止める**: `record_daily_activity` で `urgent` を保存し、その出来事が直近7日のとき（通知と同じ条件、`detailed-design.md` 17章）。記録と同じ `DB.batch()` で `plan_pauses` に足す。すでに停止中なら何もしない。
* 体調を記録しない english では、自動では止めない。
* **再開**: 担当の事業者かオーナーが行う。AIや時間の経過では再開しない。確認文に、停止してからの `urgent`・`caution` の記録と、再開後の内容を出す。
* 再開したあとに新しい `urgent` が記録されたら、もう一度止める。
* 停止中に行った運動も、事実として記録は受け付ける。
* 直近7日に `urgent` がある顧客の計画を作るときは、確認文で知らせる。

# 6. 事業者側のツール

4つ足し、全21ツールになる。権限は `clientScope` と `findClient` を通し、権限外は `NOT_FOUND`。

## 6.1 get_client_plan（読み取り専用）

* **引数**: `client_id`。`weeks`（さかのぼる週数。既定4・最大12）は `progress` と一緒に足す。
* **戻り値**: `status`、`week_no`、`plan`（最新版の全項目）、`current_week`、`scheduled_week`（これから始まる内容。なければ `null`）、`progress`（7章。今週と、さかのぼった週ごと）、`pause`（理由と日時）、`rest_days`（最後の活動日からの日数）、`plan_history`（直近5版の変更者・理由・日時）。
* 計画がなければ `status: "none"` を返す（エラーにしない）。

## 6.2 save_client_plan（2段階確認）

* **引数**: `client_id`、`start_date`、3.1の項目、`first_week`（3.2の内容）、`change_reason`、`confirm_token`、`idempotency_key`。
* **新しく作る**: 有効な計画がないとき。`goal`・`review_weekday`・`phases`・`first_week` が必須。1期から始まる。`start_date` は今日から90日先までで、省略時は次の見直しの曜日。
* **変える**: 有効な計画があるとき。渡した項目だけを変え、`phases` は全体を置き換える。`start_date` と `first_week` は受け取らない。
* 期を減らして、いまの内容や予定の内容が指す期がなくなる変更は `VALIDATION_FAILED`。

## 6.3 set_plan_week（2段階確認）

* **引数**: `client_id`、`phase_no`（省略時はいまの期）、`week`（3.2の全体）、`starts`（`now` / `next_week`）、`change_reason`、`confirm_token`、`idempotency_key`。
* `now` は今日から、`next_week` は次の見直しの曜日から有効になる。
* 量が増える項目には、確認文で「増」を付ける。前の内容と名前が同じ項目どうしを比べ、名前が変わった項目は「追加」と「削除」で示す。
* 停止中も登録できる。顧客に渡るのは再開してから。

確認文の例:

> 佐藤 花子さんの今週の内容を、2月8日（月）から次のように変えます。
> 期: 1 基礎 → 2 強化（1期は5週。目安4週）
> ・椅子スクワット: 10回×3セット・自重 → 10回×3セット・4kg【増】
> ・ダンベルロー: 変更なし
> ・プランク: 変更なし
> 回数: 週3回（変更なし）
> 動かせない条件: 膝を深く曲げる種目と、飛び跳ねる種目はしない

動かせない条件は毎回出し、事業者が見比べられるようにする。サーバーは条件に反するかを判定しない。

## 6.4 change_plan_status

* **引数**: `client_id`、`action`（`pause` / `resume` / `end`）、`confirm_token`、`idempotency_key`。
* `pause` は確認なし。安全な向きの操作なので、すぐ止める。
* `resume` と `end` は2段階確認。終えた計画は元に戻せず、続けるときは新しく作る。
* すでにその状態なら `no_change` を返す。自動の冪等キーは `pause` に使わない。

## 6.5 確認の前提と衝突

* `confirm_token` の `state` に、計画のID、全体の版、週の内容の版、開いている停止のID、いま有効な日付を入れる。`resume` は、停止してからの最新の `urgent`・`caution` の記録IDも入れる。確認のあとで体調の記録が増えたら、確認からやり直す。
* 版の衝突は `CONFLICT`。

## 6.6 既存ツールの変更

* `list_clients_status`: 顧客ごとに `plan_status` を足す。`urgent` の表示は7日で消えるが停止は続くので、並び順を `urgent` → `caution` → 停止・組み直し待ち → `inactive` → その他とし、`alert_only` にも含める。
* `update_client_program`: 変更なし。計画がある顧客では `plan_text` を「常に守る方針」に使うよう、説明に書く。

# 7. 記録との照合

## 7.1 record_daily_activity の変更

| 追加する項目 | 業種 | 内容 |
| :--- | :--- | :--- |
| `metrics.exercises[].item_no` | fitness | 行った項目の番号 |
| `metrics.exercises[].duration_sec` | fitness | 秒数。1〜3600 |
| `metrics.item_no` | english | 行った項目の番号 |
| `metrics.item_done` | english | 範囲を終えたか（真偽値。`range` の項目だけに使う） |
| `metrics.correct` / `metrics.questions` | english | 正答数 / 問題数（各0〜1000。正答数は問題数以下） |
| `entries[].plan_light` | 共通 | 軽めに行ったか。省略時は `false` |

* サーバーは、`item_no` か `plan_light` がある記録に、**出来事の日に有効だった**週の内容の `plan_week_id` を付ける。AIからは受け取らない。
* 計画がない、またはその週にない番号なら `VALIDATION_FAILED`。`fix_hint` に使える番号と名前を示し、番号を外せば記録できることも伝える。
* 自動で止めたときの `follow_up` に「運動の計画は、担当者が再開するまで止まっています」を足す。通知したことには触れない。

## 7.2 進み具合（progress）

| 業種 | 数え方 |
| :--- | :--- |
| fitness | 計画の記録がある**日**を1回と数える。その日に軽めの記録が1つでもあれば「軽め」とし、通常の回と分けて返す（`done`・`light`・`target`） |
| english | 項目ごと。`times` は記録の件数、`minutes` は `study_min` の合計、`range` は `item_done` の有無。軽めの記録は項目の進みに入れず、件数だけ返す |

* 事業者には、項目ごとの予定と結果（最後の記録の重さ・回数・セット数）も返す。番号のない記録は、件数を `unlinked` として返し、「できなかった」とは示さない。
* 週の途中で内容を変えたとき、fitness の回数は週全体で数え、項目ごとの結果は新しい内容の分だけを数える。

# 8. 顧客側の変更

`get_daily_briefing` に `plan` を足す（計画がなければ `null`）。

```json
{
  "status": "active",
  "goal": "3か月で5kg減", "deadline": "2027-03-28",
  "constraints": ["膝を深く曲げる種目と、飛び跳ねる種目はしない"],
  "week_no": 6, "review_weekday": "mon",
  "phase_no": 2,
  "phases": [ { "no": 1, "name": "基礎", "aim": "フォームと習慣" }, { "no": 2, "name": "強化", "aim": "重さを少しずつ上げる" } ],
  "week": { "sessions_per_week": 3, "items": [ { "no": 1, "name": "椅子スクワット", "sets": 3, "reps": 10, "weight_kg": 4 } ] },
  "light_menu": "1と3を2セットずつ",
  "progress": { "done": 1, "light": 0, "target": 3 }
}
```

* `paused` と `not_started` では `week`・`light_menu`・`progress` を `null` にする。`rebuild` では `light_menu` だけを渡す。
* 結果の文章には、状態ごとに短い指示を1行足す。停止中は「計画は担当者が再開するまでお休み。再開の時期や代わりの運動を提案しない」。
* `get_my_records` は開示のためのものなので、停止中でも計画の内容を返す。ただし、停止中で勧めてはいけないことを文章に添える。

**SKILL（fitness・english）に足す決まり**

* 今週の内容にない項目や、量を増やす提案はしない。予定をずらすときは同じ週の中で勧め、残った回を次の週に足さない。
* 疲れや時間不足のときだけ `light_menu` を勧め、`plan_light: true` で記録する。
* 軽い痛みがあるときは、その日は `light_menu` も勧めず、休んで担当者に相談するよう伝える。「注意」が痛みによるものかはサーバーでは分からないため、SKILLで決める。
* 早く終わったとき、fitness は休むよう、english は終えた範囲の復習を勧める。
* english では、休んだ理由や体調を聞かない。

# 9. 作るときの範囲

* **コード**: `src/data/plans.ts`（状態と進み具合の計算を1か所にまとめる）、4つのツール、既存4ツールの変更、検証器への真偽値の対応、`TOOL_LIMITERS`、`src/ops/demo-data.ts`。
* **レート制限**: `get_client_plan` は60回、残りの3つは20回（1分あたり）。
* **テスト**: 権限外が `NOT_FOUND`、停止中に内容が顧客へ渡らない、記録と停止が同時に保存される、14日の境目、来週分を残したままの今週分の変更、顧客の物理削除で計画も消えること、顧客に進む条件や週数が渡らないこと。
* **同意文**: 1段階目で新しく集めるのは運動と学習の細かい結果だけで、今の記録の範囲に入ると考える。振り返りを足す2段階目で、専門家の回答と合わせて見直す。
* **2段階目に送るもの**: 週の見直し、顧客の振り返り、延長と次の計画の選択、食事の目標の同時切り替え（10章の4）。

# 10. 確定した判断

| # | 判断 | 決めたこと |
| :--- | :--- | :--- |
| 1 | 「1回目は脚、2回目は背中」と分けられるようにするか | できるようにする（`session`）。分けなければ毎回同じ内容になる。 |
| 2 | 要対応のほかに、事業者が自分で止められるようにするか | できるようにする。長い出張や本人の希望に使う。 |
| 3 | 同じ日に2回運動したときの数え方 | 1回と数える。朝と夜に分けて報告しただけで、2回分になるのを防ぐ。 |
| 4 | 食事の目標の切り替え | 1段階目は、いまの `update_client_program` で別に変え、すぐ反映する。いまの目標には「いつから」がなく、来週からの予約ができないため。まとめて切り替えるのは2段階目で作る。 |
| 5 | 一覧での停止・組み直し待ちの位置 | 「注意」の次に並べる。要対応の表示が7日で消えても、止まったままの顧客を見落とさないため。 |

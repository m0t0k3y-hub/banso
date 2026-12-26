-- 伝言に添えるスタンプ（docs/detailed-design.md 2.4・2.6・14章）。

-- お店が登録した画像。消したら image を NULL にする（登録済みの伝言が label を参照するので行は残す）。
CREATE TABLE workspace_stamps (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 12),
    image BLOB CHECK (image IS NULL OR length(image) <= 524288),
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    deleted_at TEXT,
    CHECK ((image IS NULL) = (deleted_at IS NOT NULL))
);
CREATE INDEX idx_workspace_stamps_workspace ON workspace_stamps (workspace_id, deleted_at);

-- 値は共通スタンプの id（src/stamps.ts）か workspace_stamps.id。アプリで検証する。顧客に見せる伝言にだけ付けられる。
ALTER TABLE timed_messages ADD COLUMN stamp TEXT CHECK (stamp IS NULL OR kind = 'direct_note');

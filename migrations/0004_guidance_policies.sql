-- お店の指導方針の型（docs/detailed-design.md 2.7・15章）。オーナーが作り、顧客ごとに選ぶ。選ばない顧客には標準を使う。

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
-- 標準は1つの店に1つまで
CREATE UNIQUE INDEX idx_guidance_policies_standard ON guidance_policies (workspace_id) WHERE is_standard = 1;

-- 名前か本文を変えるたびに1行足す。上書き・削除はしない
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

-- 顧客に選んだ型。NULL なら標準を使う
ALTER TABLE client_profiles ADD COLUMN guidance_policy_id TEXT REFERENCES guidance_policies(id);
CREATE INDEX idx_client_profiles_policy ON client_profiles (guidance_policy_id);

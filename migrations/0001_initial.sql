-- 初期スキーマ。定義の正は docs/detailed-design.md 2章（daily_logs・idempotency_keys は
-- docs/basic-design.md 6.4・4.3.4 の定義を、日時列を TEXT（UTC ISO 8601）に読み替えたもの）。
-- ID は UUIDv7（TEXT）、日時はすべて UTC の ISO 8601 文字列。created_at / updated_at はアプリ側で設定する。

CREATE TABLE workspaces (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    domain_type TEXT NOT NULL CHECK (domain_type IN ('fitness', 'english', 'beauty_esthetic')),
    timezone TEXT NOT NULL DEFAULT 'Asia/Tokyo',
    line_url TEXT NOT NULL,
    phone TEXT,
    reception_hours TEXT,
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
    display_name TEXT NOT NULL,
    idp_display_name TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deactivated')),
    deactivated_at TEXT,
    consented_at TEXT,
    consent_version TEXT,
    deactivated_by TEXT REFERENCES users(id),
    deactivation_reason TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (idp, idp_sub),
    CHECK ((role = 'client' AND provider_role IS NULL AND idp = 'line')
        OR (role = 'provider' AND provider_role IS NOT NULL AND idp = 'google'))
);
CREATE INDEX idx_users_workspace ON users (workspace_id, role, status);

CREATE TABLE client_profiles (
    client_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    assigned_provider_id TEXT NOT NULL REFERENCES users(id),
    provider_note TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX idx_client_profiles_provider ON client_profiles (workspace_id, assigned_provider_id);

CREATE TABLE programs (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    client_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    attributes_json TEXT NOT NULL,
    plan_text TEXT,
    changed_by TEXT NOT NULL REFERENCES users(id),
    change_reason TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (client_id, version)
);

CREATE TABLE daily_logs (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    client_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recorded_at TEXT NOT NULL,
    category TEXT NOT NULL,
    summary TEXT NOT NULL,
    metrics_json TEXT,
    condition_level TEXT NOT NULL DEFAULT 'normal'
        CHECK (condition_level IN ('normal', 'caution', 'urgent')),
    created_at TEXT NOT NULL
);
CREATE INDEX idx_daily_logs_client ON daily_logs (workspace_id, client_id, recorded_at);

CREATE TABLE timed_messages (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    client_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('direct_note', 'ai_guidance')),
    body TEXT NOT NULL CHECK (length(body) <= 500),
    valid_from TEXT NOT NULL,
    valid_until TEXT NOT NULL,
    created_by TEXT NOT NULL REFERENCES users(id),
    revoked_at TEXT,
    revoked_by TEXT REFERENCES users(id),
    created_at TEXT NOT NULL,
    CHECK (valid_from < valid_until)
);
CREATE INDEX idx_timed_messages_client ON timed_messages (workspace_id, client_id, kind, valid_until);

CREATE TABLE invites (
    token_hash TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id),
    role TEXT NOT NULL CHECK (role IN ('client', 'provider')),
    provider_role TEXT CHECK (provider_role IN ('owner', 'staff')),
    display_name TEXT NOT NULL,
    assigned_provider_id TEXT REFERENCES users(id),
    created_by TEXT REFERENCES users(id),
    expires_at TEXT NOT NULL,
    used_at TEXT,
    used_by TEXT REFERENCES users(id),
    created_at TEXT NOT NULL
);

CREATE TABLE idempotency_keys (
    key TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    tool_name TEXT NOT NULL,
    result_json TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX idx_idempotency_keys_created ON idempotency_keys (created_at);

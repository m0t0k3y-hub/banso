-- 長期プラン（docs/detailed-design.md 2.9・18章）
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

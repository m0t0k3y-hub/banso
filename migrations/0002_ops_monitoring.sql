-- 運営者へのメール通知のための件数（src/lib/monitor.ts）。1時間ごとの合計だけで、個人を表す値は入れない。
CREATE TABLE ops_counters (
    hour TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('tool_call', 'error', 'auth_failure')),
    count INTEGER NOT NULL,
    PRIMARY KEY (hour, kind)
);

-- 同じ種類の通知を続けて送らないための、最後に送った日時
CREATE TABLE ops_alerts (
    kind TEXT PRIMARY KEY CHECK (kind IN ('cron', 'error', 'auth_failure')),
    sent_at TEXT NOT NULL
);

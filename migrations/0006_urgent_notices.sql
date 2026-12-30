-- 要対応（urgent）の記録を事業者にメールで知らせる（docs/detailed-design.md 2.8・17章）。
-- 事業者の Google アカウントのメールアドレス。顧客のものは持たない。
ALTER TABLE users ADD COLUMN email TEXT CHECK (email IS NULL OR role = 'provider');

-- 送る相手ごとの通知。24時間で消す。症状や記録のIDは入れない。
CREATE TABLE urgent_notices (
    client_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    attempted_at TEXT,
    sent_at TEXT,
    PRIMARY KEY (client_id, recipient_id, created_at)
);
CREATE INDEX idx_urgent_notices_created ON urgent_notices (created_at);

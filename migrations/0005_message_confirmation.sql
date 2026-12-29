-- 顧客が伝言を確認した日時（docs/detailed-design.md 2.4・16章）。入っている伝言は顧客の画面に出さない（アーカイブ）。
ALTER TABLE timed_messages ADD COLUMN confirmed_at TEXT CHECK (confirmed_at IS NULL OR kind = 'direct_note');

ALTER TABLE iam_session
    ADD COLUMN source_ip VARCHAR(64) NOT NULL DEFAULT '' AFTER remember_me,
    ADD COLUMN user_agent VARCHAR(255) NOT NULL DEFAULT '' AFTER source_ip,
    ADD KEY idx_iam_session_user_last_seen (user_id, revoked_at, last_seen_at, session_id);

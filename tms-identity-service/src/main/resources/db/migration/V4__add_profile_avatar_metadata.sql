ALTER TABLE iam_user
    ADD COLUMN avatar_object_key VARCHAR(512) NULL AFTER display_name,
    ADD COLUMN avatar_content_type VARCHAR(64) NULL AFTER avatar_object_key,
    ADD COLUMN avatar_size_bytes BIGINT NULL AFTER avatar_content_type,
    ADD COLUMN avatar_etag VARCHAR(128) NULL AFTER avatar_size_bytes,
    ADD COLUMN avatar_updated_at DATETIME(6) NULL AFTER avatar_etag;

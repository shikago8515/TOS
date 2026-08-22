-- Business failure evidence files and the explicit human review gate.
-- Every statement is safe to run after either the historical 005 table or a
-- fresh schema created from the current 005 definition.

SET @has_evidence_files := (
  SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE()
    AND table_name = 'run_observer_source_investigations'
    AND column_name = 'evidence_files_json'
);
SET @add_evidence_files := IF(
  @has_evidence_files = 0,
  'ALTER TABLE run_observer_source_investigations ADD COLUMN evidence_files_json JSON NULL AFTER failure_evidence_json',
  'SELECT 1'
);
PREPARE stmt FROM @add_evidence_files; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_reviewer := (
  SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE()
    AND table_name = 'run_observer_source_investigations'
    AND column_name = 'reviewer_user_id'
);
SET @add_reviewer := IF(
  @has_reviewer = 0,
  'ALTER TABLE run_observer_source_investigations ADD COLUMN reviewer_user_id VARCHAR(128) NOT NULL DEFAULT '''' AFTER evidence_files_json',
  'SELECT 1'
);
PREPARE stmt FROM @add_reviewer; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_review_status := (
  SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE()
    AND table_name = 'run_observer_source_investigations'
    AND column_name = 'review_status'
);
SET @add_review_status := IF(
  @has_review_status = 0,
  'ALTER TABLE run_observer_source_investigations ADD COLUMN review_status VARCHAR(32) NOT NULL DEFAULT ''not_ready'' AFTER status',
  'SELECT 1'
);
PREPARE stmt FROM @add_review_status; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_review_actor := (
  SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE()
    AND table_name = 'run_observer_source_investigations'
    AND column_name = 'reviewed_by'
);
SET @add_review_actor := IF(
  @has_review_actor = 0,
  'ALTER TABLE run_observer_source_investigations ADD COLUMN reviewed_by VARCHAR(128) NOT NULL DEFAULT '''' AFTER review_status',
  'SELECT 1'
);
PREPARE stmt FROM @add_review_actor; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_review_name := (
  SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE()
    AND table_name = 'run_observer_source_investigations'
    AND column_name = 'reviewed_by_name'
);
SET @add_review_name := IF(
  @has_review_name = 0,
  'ALTER TABLE run_observer_source_investigations ADD COLUMN reviewed_by_name VARCHAR(128) NOT NULL DEFAULT '''' AFTER reviewed_by',
  'SELECT 1'
);
PREPARE stmt FROM @add_review_name; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_review_note := (
  SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE()
    AND table_name = 'run_observer_source_investigations'
    AND column_name = 'review_note'
);
SET @add_review_note := IF(
  @has_review_note = 0,
  'ALTER TABLE run_observer_source_investigations ADD COLUMN review_note VARCHAR(2000) NOT NULL DEFAULT '''' AFTER reviewed_by_name',
  'SELECT 1'
);
PREPARE stmt FROM @add_review_note; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_reviewed_at := (
  SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE()
    AND table_name = 'run_observer_source_investigations'
    AND column_name = 'reviewed_at'
);
SET @add_reviewed_at := IF(
  @has_reviewed_at = 0,
  'ALTER TABLE run_observer_source_investigations ADD COLUMN reviewed_at DATETIME(6) NULL AFTER review_note',
  'SELECT 1'
);
PREPARE stmt FROM @add_reviewed_at; EXECUTE stmt; DEALLOCATE PREPARE stmt;

UPDATE run_observer_source_investigations
SET evidence_files_json = JSON_ARRAY()
WHERE evidence_files_json IS NULL;

UPDATE run_observer_source_investigations
SET review_status = 'pending'
WHERE status = 'completed' AND review_status = 'not_ready';

SET @has_review_index := (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE()
    AND table_name = 'run_observer_source_investigations'
    AND index_name = 'idx_source_investigation_review'
);
SET @add_review_index := IF(
  @has_review_index = 0,
  'ALTER TABLE run_observer_source_investigations ADD KEY idx_source_investigation_review (review_status, completed_at, module_id)',
  'SELECT 1'
);
PREPARE stmt FROM @add_review_index; EXECUTE stmt; DEALLOCATE PREPARE stmt;

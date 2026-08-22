-- Durable management inbox for non-technical business issues.

SET @has_business_status := (
  SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE()
    AND table_name = 'run_observer_runs'
    AND column_name = 'business_status'
);
SET @add_business_status := IF(
  @has_business_status = 0,
  'ALTER TABLE run_observer_runs ADD COLUMN business_status VARCHAR(24) NOT NULL DEFAULT ''not_applicable'' AFTER total_count',
  'SELECT 1'
);
PREPARE stmt FROM @add_business_status; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_business_note := (
  SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE()
    AND table_name = 'run_observer_runs'
    AND column_name = 'business_note'
);
SET @add_business_note := IF(
  @has_business_note = 0,
  'ALTER TABLE run_observer_runs ADD COLUMN business_note VARCHAR(2000) NOT NULL DEFAULT '''' AFTER business_status',
  'SELECT 1'
);
PREPARE stmt FROM @add_business_note; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_business_reviewed_by := (
  SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE()
    AND table_name = 'run_observer_runs'
    AND column_name = 'business_reviewed_by'
);
SET @add_business_reviewed_by := IF(
  @has_business_reviewed_by = 0,
  'ALTER TABLE run_observer_runs ADD COLUMN business_reviewed_by VARCHAR(128) NOT NULL DEFAULT '''' AFTER business_note',
  'SELECT 1'
);
PREPARE stmt FROM @add_business_reviewed_by; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_business_reviewed_name := (
  SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE()
    AND table_name = 'run_observer_runs'
    AND column_name = 'business_reviewed_by_name'
);
SET @add_business_reviewed_name := IF(
  @has_business_reviewed_name = 0,
  'ALTER TABLE run_observer_runs ADD COLUMN business_reviewed_by_name VARCHAR(128) NOT NULL DEFAULT '''' AFTER business_reviewed_by',
  'SELECT 1'
);
PREPARE stmt FROM @add_business_reviewed_name; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_business_reviewed_at := (
  SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE()
    AND table_name = 'run_observer_runs'
    AND column_name = 'business_reviewed_at'
);
SET @add_business_reviewed_at := IF(
  @has_business_reviewed_at = 0,
  'ALTER TABLE run_observer_runs ADD COLUMN business_reviewed_at DATETIME(6) NULL AFTER business_reviewed_by_name',
  'SELECT 1'
);
PREPARE stmt FROM @add_business_reviewed_at; EXECUTE stmt; DEALLOCATE PREPARE stmt;

UPDATE run_observer_runs
SET business_status = 'pending'
WHERE outcome_category = 'business_incomplete'
  AND business_status = 'not_applicable';

SET @has_business_index := (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE()
    AND table_name = 'run_observer_runs'
    AND index_name = 'idx_run_observer_business_follow_up'
);
SET @add_business_index := IF(
  @has_business_index = 0,
  'ALTER TABLE run_observer_runs ADD KEY idx_run_observer_business_follow_up (outcome_category, business_status, last_event_at, module_id)',
  'SELECT 1'
);
PREPARE stmt FROM @add_business_index; EXECUTE stmt; DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS run_observer_business_follow_up_events (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    event_id VARCHAR(64) NOT NULL,
    canonical_run_key CHAR(64) NOT NULL,
    from_status VARCHAR(24) NOT NULL,
    to_status VARCHAR(24) NOT NULL,
    actor_id VARCHAR(128) NOT NULL DEFAULT '',
    actor_name VARCHAR(128) NOT NULL DEFAULT '',
    note VARCHAR(2000) NOT NULL DEFAULT '',
    created_at DATETIME(6) NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uk_business_follow_up_event (event_id),
    KEY idx_business_follow_up_run (canonical_run_key, created_at, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

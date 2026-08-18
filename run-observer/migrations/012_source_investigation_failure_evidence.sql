-- Add the bounded error facts forwarded to a read-only local source agent.
-- Guard every DDL statement because the lightweight migration runner replays
-- migration files at startup.

SET @failure_evidence_column_exists = (
    SELECT COUNT(*)
    FROM information_schema.columns
    WHERE table_schema = DATABASE()
      AND table_name = 'run_observer_source_investigations'
      AND column_name = 'failure_evidence_json'
);
SET @add_failure_evidence_column_sql = IF(
    @failure_evidence_column_exists = 0,
    'ALTER TABLE run_observer_source_investigations ADD COLUMN failure_evidence_json JSON NULL AFTER cloud_analysis_json',
    'SELECT 1'
);
PREPARE add_failure_evidence_column_stmt FROM @add_failure_evidence_column_sql;
EXECUTE add_failure_evidence_column_stmt;
DEALLOCATE PREPARE add_failure_evidence_column_stmt;

UPDATE run_observer_source_investigations
SET failure_evidence_json = JSON_OBJECT()
WHERE failure_evidence_json IS NULL;

SET @failure_evidence_nullable = (
    SELECT IS_NULLABLE
    FROM information_schema.columns
    WHERE table_schema = DATABASE()
      AND table_name = 'run_observer_source_investigations'
      AND column_name = 'failure_evidence_json'
);
SET @make_failure_evidence_required_sql = IF(
    @failure_evidence_nullable = 'YES',
    'ALTER TABLE run_observer_source_investigations MODIFY COLUMN failure_evidence_json JSON NOT NULL',
    'SELECT 1'
);
PREPARE make_failure_evidence_required_stmt FROM @make_failure_evidence_required_sql;
EXECUTE make_failure_evidence_required_stmt;
DEALLOCATE PREPARE make_failure_evidence_required_stmt;

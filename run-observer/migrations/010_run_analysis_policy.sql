-- Persist the deterministic outcome classification that controls whether a
-- run may use model-backed analysis. Every column addition is replay-safe.

SET @outcome_category_exists = (
    SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'run_observer_runs'
      AND column_name = 'outcome_category'
);
SET @add_outcome_category_sql = IF(
    @outcome_category_exists = 0,
    'ALTER TABLE run_observer_runs ADD COLUMN outcome_category VARCHAR(32) NOT NULL DEFAULT ''unknown'' AFTER error_fingerprint',
    'SELECT 1'
);
PREPARE add_outcome_category_stmt FROM @add_outcome_category_sql;
EXECUTE add_outcome_category_stmt;
DEALLOCATE PREPARE add_outcome_category_stmt;

SET @completion_reason_exists = (
    SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'run_observer_runs'
      AND column_name = 'completion_reason'
);
SET @add_completion_reason_sql = IF(
    @completion_reason_exists = 0,
    'ALTER TABLE run_observer_runs ADD COLUMN completion_reason VARCHAR(64) NOT NULL DEFAULT '''' AFTER outcome_category',
    'SELECT 1'
);
PREPARE add_completion_reason_stmt FROM @add_completion_reason_sql;
EXECUTE add_completion_reason_stmt;
DEALLOCATE PREPARE add_completion_reason_stmt;

SET @failure_domain_exists = (
    SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'run_observer_runs'
      AND column_name = 'failure_domain'
);
SET @add_failure_domain_sql = IF(
    @failure_domain_exists = 0,
    'ALTER TABLE run_observer_runs ADD COLUMN failure_domain VARCHAR(16) NOT NULL DEFAULT ''unknown'' AFTER completion_reason',
    'SELECT 1'
);
PREPARE add_failure_domain_stmt FROM @add_failure_domain_sql;
EXECUTE add_failure_domain_stmt;
DEALLOCATE PREPARE add_failure_domain_stmt;

SET @run_initiator_exists = (
    SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'run_observer_runs'
      AND column_name = 'run_initiator'
);
SET @add_run_initiator_sql = IF(
    @run_initiator_exists = 0,
    'ALTER TABLE run_observer_runs ADD COLUMN run_initiator VARCHAR(16) NOT NULL DEFAULT ''unknown'' AFTER failure_domain',
    'SELECT 1'
);
PREPARE add_run_initiator_stmt FROM @add_run_initiator_sql;
EXECUTE add_run_initiator_stmt;
DEALLOCATE PREPARE add_run_initiator_stmt;

SET @analysis_policy_exists = (
    SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'run_observer_runs'
      AND column_name = 'analysis_policy'
);
SET @add_analysis_policy_sql = IF(
    @analysis_policy_exists = 0,
    'ALTER TABLE run_observer_runs ADD COLUMN analysis_policy VARCHAR(16) NOT NULL DEFAULT ''skip'' AFTER run_initiator',
    'SELECT 1'
);
PREPARE add_analysis_policy_stmt FROM @add_analysis_policy_sql;
EXECUTE add_analysis_policy_stmt;
DEALLOCATE PREPARE add_analysis_policy_stmt;

SET @analysis_reason_exists = (
    SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'run_observer_runs'
      AND column_name = 'analysis_reason'
);
SET @add_analysis_reason_sql = IF(
    @analysis_reason_exists = 0,
    'ALTER TABLE run_observer_runs ADD COLUMN analysis_reason VARCHAR(64) NOT NULL DEFAULT '''' AFTER analysis_policy',
    'SELECT 1'
);
PREPARE add_analysis_reason_stmt FROM @add_analysis_reason_sql;
EXECUTE add_analysis_reason_stmt;
DEALLOCATE PREPARE add_analysis_reason_stmt;

SET @completed_count_exists = (
    SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'run_observer_runs'
      AND column_name = 'completed_count'
);
SET @add_completed_count_sql = IF(
    @completed_count_exists = 0,
    'ALTER TABLE run_observer_runs ADD COLUMN completed_count INT UNSIGNED NULL AFTER analysis_reason',
    'SELECT 1'
);
PREPARE add_completed_count_stmt FROM @add_completed_count_sql;
EXECUTE add_completed_count_stmt;
DEALLOCATE PREPARE add_completed_count_stmt;

SET @missing_count_exists = (
    SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'run_observer_runs'
      AND column_name = 'missing_count'
);
SET @add_missing_count_sql = IF(
    @missing_count_exists = 0,
    'ALTER TABLE run_observer_runs ADD COLUMN missing_count INT UNSIGNED NULL AFTER completed_count',
    'SELECT 1'
);
PREPARE add_missing_count_stmt FROM @add_missing_count_sql;
EXECUTE add_missing_count_stmt;
DEALLOCATE PREPARE add_missing_count_stmt;

SET @total_count_exists = (
    SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'run_observer_runs'
      AND column_name = 'total_count'
);
SET @add_total_count_sql = IF(
    @total_count_exists = 0,
    'ALTER TABLE run_observer_runs ADD COLUMN total_count INT UNSIGNED NULL AFTER missing_count',
    'SELECT 1'
);
PREPARE add_total_count_stmt FROM @add_total_count_sql;
EXECUTE add_total_count_stmt;
DEALLOCATE PREPARE add_total_count_stmt;

-- Historical technical failures and unclassified partial results are analyzed
-- automatically. Known user stops and business-incomplete results are still
-- excluded by the richer metadata written for new runs.
UPDATE run_observer_runs
SET outcome_category = CASE
        WHEN status = 'success' THEN 'success'
        WHEN status = 'canceled' THEN 'user_stopped'
        WHEN status IN ('failed', 'interrupted') THEN 'technical_failure'
        WHEN status = 'partial' THEN 'needs_review'
        ELSE 'running'
    END,
    failure_domain = CASE
        WHEN status IN ('failed', 'interrupted') THEN 'technical'
        WHEN status = 'success' THEN 'none'
        ELSE 'unknown'
    END,
    analysis_policy = CASE
        WHEN status IN ('failed', 'interrupted') THEN 'automatic'
        WHEN status = 'partial' THEN 'automatic'
        ELSE 'skip'
    END,
    analysis_reason = CASE
        WHEN status IN ('failed', 'interrupted') THEN 'technical_failure'
        WHEN status = 'partial' THEN 'outcome_needs_review'
        WHEN status = 'success' THEN 'run_succeeded'
        WHEN status = 'canceled' THEN 'user_stopped'
        ELSE 'run_in_progress'
    END
WHERE outcome_category = 'unknown';

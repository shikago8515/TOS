-- Preserve the read-only review after an approved local execution overwrites
-- result_json with the final change/verification result.

SET @has_review_result := (
  SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE()
    AND table_name = 'run_observer_source_investigations'
    AND column_name = 'review_result_json'
);
SET @add_review_result := IF(
  @has_review_result = 0,
  'ALTER TABLE run_observer_source_investigations ADD COLUMN review_result_json JSON NULL AFTER result_json',
  'SELECT 1'
);
PREPARE stmt FROM @add_review_result; EXECUTE stmt; DEALLOCATE PREPARE stmt;

UPDATE run_observer_source_investigations
SET review_result_json = result_json
WHERE review_status = 'approved_for_change'
  AND review_result_json IS NULL
  AND result_json IS NOT NULL
  AND JSON_UNQUOTE(JSON_EXTRACT(result_json, '$.resultMode')) = 'review';

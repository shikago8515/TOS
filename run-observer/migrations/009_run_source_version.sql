-- Preserve the helper/application version on durable run snapshots.  Knowledge
-- retrieval is version-bound, so losing this field made automatically captured
-- candidates impossible to retrieve by the version that produced the failure.

SET @source_version_column_exists = (
    SELECT COUNT(*)
    FROM information_schema.columns
    WHERE table_schema = DATABASE()
      AND table_name = 'run_observer_runs'
      AND column_name = 'source_version'
);
SET @add_source_version_column_sql = IF(
    @source_version_column_exists = 0,
    'ALTER TABLE run_observer_runs ADD COLUMN source_version VARCHAR(64) NOT NULL DEFAULT '''' AFTER instance_id',
    'SELECT 1'
);
PREPARE add_source_version_column_stmt FROM @add_source_version_column_sql;
EXECUTE add_source_version_column_stmt;
DEALLOCATE PREPARE add_source_version_column_stmt;

-- Existing events retain the original source.version inside envelope_json.
-- Select the newest event for each canonical run and backfill only blank rows,
-- keeping this migration safe to replay.
UPDATE run_observer_runs AS run_row
JOIN (
    SELECT ranked.canonical_run_key, ranked.source_version
    FROM (
        SELECT
            event_row.canonical_run_key,
            LEFT(
                COALESCE(
                    NULLIF(
                        JSON_UNQUOTE(JSON_EXTRACT(event_row.envelope_json, '$.source.version')),
                        'null'
                    ),
                    ''
                ),
                64
            ) AS source_version,
            ROW_NUMBER() OVER (
                PARTITION BY event_row.canonical_run_key
                ORDER BY event_row.sequence_no DESC, event_row.id DESC
            ) AS row_rank
        FROM run_observer_events AS event_row
        WHERE event_row.canonical_run_key <> ''
    ) AS ranked
    WHERE ranked.row_rank = 1
) AS latest_event
  ON latest_event.canonical_run_key = run_row.canonical_run_key
SET run_row.source_version = latest_event.source_version
WHERE run_row.source_version = ''
  AND latest_event.source_version <> '';

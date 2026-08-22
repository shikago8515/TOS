-- Upgrade installations that already executed the original v1 form of 007.
-- Keep the authorization scope unchanged, but include the concrete helper
-- instance in the durable run identity. The temporary map preserves the old
-- parent key while child rows are rewritten, making this replay-safe.

DROP TEMPORARY TABLE IF EXISTS run_observer_run_key_v2_map;

-- Define both digest columns explicitly. On MySQL 8.4, CREATE TABLE ... AS
-- may infer SHA2() as utf8mb4_0900_ai_ci even though canonical_run_key uses
-- utf8mb4_unicode_ci and comparing the two columns then fails with error 1267.
CREATE TEMPORARY TABLE run_observer_run_key_v2_map (
  old_key CHAR(64) NOT NULL,
  new_key CHAR(64) NOT NULL,
  scope_kind VARCHAR(16) NOT NULL,
  scope_id VARCHAR(128) NOT NULL,
  PRIMARY KEY (old_key),
  UNIQUE KEY uk_run_observer_run_key_v2_map_new (new_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO run_observer_run_key_v2_map (old_key, new_key, scope_kind, scope_id)
SELECT canonical_run_key AS old_key,
       SHA2(CONCAT(
         '10:run-key-v2',
         CHAR_LENGTH(source_system), ':', source_system,
         CHAR_LENGTH(environment_name), ':', environment_name,
         CHAR_LENGTH(scope_kind), ':', scope_kind,
         CHAR_LENGTH(scope_id), ':', scope_id,
         CHAR_LENGTH(instance_id), ':', instance_id,
         CHAR_LENGTH(run_id), ':', run_id
       ), 256) AS new_key,
       scope_kind,
       scope_id
FROM run_observer_runs;

CREATE TABLE IF NOT EXISTS run_observer_run_key_aliases (
  old_key CHAR(64) NOT NULL,
  new_key CHAR(64) NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (old_key),
  KEY idx_run_observer_run_key_alias_new (new_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO run_observer_run_key_aliases (old_key, new_key)
SELECT old_key, new_key
FROM run_observer_run_key_v2_map
WHERE old_key<>new_key
ON DUPLICATE KEY UPDATE new_key=VALUES(new_key);

UPDATE run_observer_analyses AS analysis
JOIN run_observer_run_key_v2_map AS key_map
  ON key_map.old_key=analysis.canonical_run_key
SET analysis.canonical_run_key=key_map.new_key,
    analysis.scope_kind=key_map.scope_kind,
    analysis.scope_id=key_map.scope_id,
    analysis.analysis_json=JSON_SET(
      analysis.analysis_json,
      '$.canonicalRunKey', key_map.new_key,
      '$.scopeKind', key_map.scope_kind,
      '$.scopeId', key_map.scope_id
    )
WHERE analysis.canonical_run_key<>key_map.new_key;

UPDATE run_observer_source_investigations AS investigation
JOIN run_observer_run_key_v2_map AS key_map
  ON investigation.subject_kind='run'
 AND key_map.old_key=investigation.subject_id
SET investigation.idempotency_key=CONCAT(
      'cloud-analysis:',
      SHA2(CONCAT(
        investigation.source_system, '|',
        investigation.environment_name, '|',
        investigation.scope_kind, '|',
        investigation.scope_id, '|',
        key_map.new_key, '|',
        JSON_UNQUOTE(JSON_EXTRACT(investigation.subject_json, '$.analysisId'))
      ), 256)
    )
WHERE investigation.idempotency_key LIKE 'cloud-analysis:%'
  AND key_map.old_key<>key_map.new_key;

UPDATE run_observer_source_investigations AS investigation
JOIN run_observer_run_key_v2_map AS key_map
  ON investigation.subject_kind='run'
 AND key_map.old_key=investigation.subject_id
SET investigation.subject_id=key_map.new_key,
    investigation.subject_json=JSON_SET(
      investigation.subject_json,
      '$.canonicalRunKey', key_map.new_key
    )
WHERE investigation.subject_id<>key_map.new_key;

UPDATE run_observer_events AS event_row
SET event_row.canonical_run_key=SHA2(CONCAT(
      '10:run-key-v2',
      CHAR_LENGTH(event_row.source_system), ':', event_row.source_system,
      CHAR_LENGTH(event_row.environment_name), ':', event_row.environment_name,
      CHAR_LENGTH(event_row.scope_kind), ':', event_row.scope_kind,
      CHAR_LENGTH(event_row.scope_id), ':', event_row.scope_id,
      CHAR_LENGTH(event_row.instance_id), ':', event_row.instance_id,
      CHAR_LENGTH(event_row.run_id), ':', event_row.run_id
    ), 256)
WHERE event_row.canonical_run_key<>SHA2(CONCAT(
      '10:run-key-v2',
      CHAR_LENGTH(event_row.source_system), ':', event_row.source_system,
      CHAR_LENGTH(event_row.environment_name), ':', event_row.environment_name,
      CHAR_LENGTH(event_row.scope_kind), ':', event_row.scope_kind,
      CHAR_LENGTH(event_row.scope_id), ':', event_row.scope_id,
      CHAR_LENGTH(event_row.instance_id), ':', event_row.instance_id,
      CHAR_LENGTH(event_row.run_id), ':', event_row.run_id
    ), 256);

UPDATE run_observer_diagnostic_bundles AS bundle
SET bundle.canonical_run_key=SHA2(CONCAT(
      '10:run-key-v2',
      CHAR_LENGTH(bundle.source_system), ':', bundle.source_system,
      CHAR_LENGTH(bundle.environment_name), ':', bundle.environment_name,
      CHAR_LENGTH(bundle.scope_kind), ':', bundle.scope_kind,
      CHAR_LENGTH(bundle.scope_id), ':', bundle.scope_id,
      CHAR_LENGTH(bundle.instance_id), ':', bundle.instance_id,
      CHAR_LENGTH(bundle.run_id), ':', bundle.run_id
    ), 256)
WHERE bundle.canonical_run_key<>SHA2(CONCAT(
      '10:run-key-v2',
      CHAR_LENGTH(bundle.source_system), ':', bundle.source_system,
      CHAR_LENGTH(bundle.environment_name), ':', bundle.environment_name,
      CHAR_LENGTH(bundle.scope_kind), ':', bundle.scope_kind,
      CHAR_LENGTH(bundle.scope_id), ':', bundle.scope_id,
      CHAR_LENGTH(bundle.instance_id), ':', bundle.instance_id,
      CHAR_LENGTH(bundle.run_id), ':', bundle.run_id
    ), 256);

UPDATE run_observer_runs AS run_row
JOIN run_observer_run_key_v2_map AS key_map
  ON key_map.old_key=run_row.canonical_run_key
SET run_row.canonical_run_key=key_map.new_key
WHERE run_row.canonical_run_key<>key_map.new_key;

DROP TEMPORARY TABLE run_observer_run_key_v2_map;

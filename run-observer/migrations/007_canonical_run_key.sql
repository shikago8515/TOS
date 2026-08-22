-- Isolate producer runId values by a trusted tenant -> owner -> instance scope.
-- canonical_run_key is SHA-256 over a versioned, length-prefixed composite key.
-- v2 includes instance_id so two helpers in one authorization scope cannot merge.
-- public run_id remains unchanged. Every DDL statement is replay-safe.

SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema=DATABASE() AND table_name='run_observer_runs'
     AND column_name='canonical_run_key') = 0,
  'ALTER TABLE run_observer_runs ADD COLUMN canonical_run_key CHAR(64) NOT NULL DEFAULT '''' AFTER id',
  'SELECT 1'
);
PREPARE run_observer_stmt FROM @ddl;
EXECUTE run_observer_stmt;
DEALLOCATE PREPARE run_observer_stmt;

SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema=DATABASE() AND table_name='run_observer_runs'
     AND column_name='scope_kind') = 0,
  'ALTER TABLE run_observer_runs ADD COLUMN scope_kind VARCHAR(16) NOT NULL DEFAULT ''instance'' AFTER canonical_run_key',
  'SELECT 1'
);
PREPARE run_observer_stmt FROM @ddl;
EXECUTE run_observer_stmt;
DEALLOCATE PREPARE run_observer_stmt;

SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema=DATABASE() AND table_name='run_observer_runs'
     AND column_name='scope_id') = 0,
  'ALTER TABLE run_observer_runs ADD COLUMN scope_id VARCHAR(128) NOT NULL DEFAULT '''' AFTER scope_kind',
  'SELECT 1'
);
PREPARE run_observer_stmt FROM @ddl;
EXECUTE run_observer_stmt;
DEALLOCATE PREPARE run_observer_stmt;

UPDATE run_observer_runs
SET scope_kind = CASE
      WHEN tenant_id <> '' THEN 'tenant'
      WHEN owner_user_id <> '' THEN 'owner'
      WHEN instance_id <> '' THEN 'instance'
      ELSE 'legacy'
    END,
    scope_id = CASE
      WHEN tenant_id <> '' THEN tenant_id
      WHEN owner_user_id <> '' THEN owner_user_id
      WHEN instance_id <> '' THEN instance_id
      ELSE CONCAT('legacy-', SHA2(CONCAT(source_system, '|', environment_name, '|', run_id), 256))
    END
WHERE canonical_run_key = '';

UPDATE run_observer_runs
SET canonical_run_key = SHA2(CONCAT(
      '10:run-key-v2',
      CHAR_LENGTH(source_system), ':', source_system,
      CHAR_LENGTH(environment_name), ':', environment_name,
      CHAR_LENGTH(scope_kind), ':', scope_kind,
      CHAR_LENGTH(scope_id), ':', scope_id,
      CHAR_LENGTH(instance_id), ':', instance_id,
      CHAR_LENGTH(run_id), ':', run_id
    ), 256)
WHERE canonical_run_key = '';

SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.statistics
   WHERE table_schema=DATABASE() AND table_name='run_observer_runs'
     AND index_name='uk_run_observer_run_canonical') = 0,
  'ALTER TABLE run_observer_runs ADD UNIQUE KEY uk_run_observer_run_canonical (canonical_run_key)',
  'SELECT 1'
);
PREPARE run_observer_stmt FROM @ddl;
EXECUTE run_observer_stmt;
DEALLOCATE PREPARE run_observer_stmt;

SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.statistics
   WHERE table_schema=DATABASE() AND table_name='run_observer_runs'
     AND index_name='uk_run_observer_run') > 0,
  'ALTER TABLE run_observer_runs DROP INDEX uk_run_observer_run',
  'SELECT 1'
);
PREPARE run_observer_stmt FROM @ddl;
EXECUTE run_observer_stmt;
DEALLOCATE PREPARE run_observer_stmt;

SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.statistics
   WHERE table_schema=DATABASE() AND table_name='run_observer_runs'
     AND index_name='idx_run_observer_run_legacy_lookup') = 0,
  'ALTER TABLE run_observer_runs ADD KEY idx_run_observer_run_legacy_lookup (source_system, environment_name, run_id)',
  'SELECT 1'
);
PREPARE run_observer_stmt FROM @ddl;
EXECUTE run_observer_stmt;
DEALLOCATE PREPARE run_observer_stmt;

SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema=DATABASE() AND table_name='run_observer_events'
     AND column_name='scope_kind') = 0,
  'ALTER TABLE run_observer_events ADD COLUMN scope_kind VARCHAR(16) NOT NULL DEFAULT ''instance'' AFTER instance_id',
  'SELECT 1'
);
PREPARE run_observer_stmt FROM @ddl;
EXECUTE run_observer_stmt;
DEALLOCATE PREPARE run_observer_stmt;

SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema=DATABASE() AND table_name='run_observer_events'
     AND column_name='scope_id') = 0,
  'ALTER TABLE run_observer_events ADD COLUMN scope_id VARCHAR(128) NOT NULL DEFAULT '''' AFTER scope_kind',
  'SELECT 1'
);
PREPARE run_observer_stmt FROM @ddl;
EXECUTE run_observer_stmt;
DEALLOCATE PREPARE run_observer_stmt;

SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema=DATABASE() AND table_name='run_observer_events'
     AND column_name='canonical_run_key') = 0,
  'ALTER TABLE run_observer_events ADD COLUMN canonical_run_key CHAR(64) NOT NULL DEFAULT '''' AFTER scope_id',
  'SELECT 1'
);
PREPARE run_observer_stmt FROM @ddl;
EXECUTE run_observer_stmt;
DEALLOCATE PREPARE run_observer_stmt;

UPDATE run_observer_events AS event_row
LEFT JOIN (
  SELECT source_system,
         environment_name,
         run_id,
         instance_id,
         MAX(scope_kind) AS scope_kind,
         MAX(scope_id) AS scope_id,
         MAX(canonical_run_key) AS canonical_run_key
  FROM run_observer_runs
  GROUP BY source_system, environment_name, run_id, instance_id
  HAVING COUNT(*)=1
) AS run_row
  ON run_row.source_system=event_row.source_system
 AND run_row.environment_name=event_row.environment_name
 AND run_row.run_id=event_row.run_id
 AND run_row.instance_id=event_row.instance_id
SET event_row.scope_kind=COALESCE(run_row.scope_kind, 'instance'),
    event_row.scope_id=COALESCE(NULLIF(run_row.scope_id, ''), event_row.instance_id),
    event_row.canonical_run_key=COALESCE(
      NULLIF(run_row.canonical_run_key, ''),
      SHA2(CONCAT(
        '10:run-key-v2',
        CHAR_LENGTH(event_row.source_system), ':', event_row.source_system,
        CHAR_LENGTH(event_row.environment_name), ':', event_row.environment_name,
        '8:instance',
        CHAR_LENGTH(event_row.instance_id), ':', event_row.instance_id,
        CHAR_LENGTH(event_row.instance_id), ':', event_row.instance_id,
        CHAR_LENGTH(event_row.run_id), ':', event_row.run_id
      ), 256)
    )
WHERE event_row.canonical_run_key = '';

SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.statistics
   WHERE table_schema=DATABASE() AND table_name='run_observer_events'
     AND index_name='idx_run_observer_event_canonical') = 0,
  'ALTER TABLE run_observer_events ADD KEY idx_run_observer_event_canonical (canonical_run_key, sequence_no, id)',
  'SELECT 1'
);
PREPARE run_observer_stmt FROM @ddl;
EXECUTE run_observer_stmt;
DEALLOCATE PREPARE run_observer_stmt;

SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema=DATABASE() AND table_name='run_observer_diagnostic_bundles'
     AND column_name='scope_kind') = 0,
  'ALTER TABLE run_observer_diagnostic_bundles ADD COLUMN scope_kind VARCHAR(16) NOT NULL DEFAULT ''instance'' AFTER instance_id',
  'SELECT 1'
);
PREPARE run_observer_stmt FROM @ddl;
EXECUTE run_observer_stmt;
DEALLOCATE PREPARE run_observer_stmt;

SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema=DATABASE() AND table_name='run_observer_diagnostic_bundles'
     AND column_name='scope_id') = 0,
  'ALTER TABLE run_observer_diagnostic_bundles ADD COLUMN scope_id VARCHAR(128) NOT NULL DEFAULT '''' AFTER scope_kind',
  'SELECT 1'
);
PREPARE run_observer_stmt FROM @ddl;
EXECUTE run_observer_stmt;
DEALLOCATE PREPARE run_observer_stmt;

SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema=DATABASE() AND table_name='run_observer_diagnostic_bundles'
     AND column_name='canonical_run_key') = 0,
  'ALTER TABLE run_observer_diagnostic_bundles ADD COLUMN canonical_run_key CHAR(64) NOT NULL DEFAULT '''' AFTER scope_id',
  'SELECT 1'
);
PREPARE run_observer_stmt FROM @ddl;
EXECUTE run_observer_stmt;
DEALLOCATE PREPARE run_observer_stmt;

UPDATE run_observer_diagnostic_bundles AS bundle
LEFT JOIN (
  SELECT source_system,
         environment_name,
         run_id,
         instance_id,
         MAX(scope_kind) AS scope_kind,
         MAX(scope_id) AS scope_id,
         MAX(canonical_run_key) AS canonical_run_key
  FROM run_observer_runs
  GROUP BY source_system, environment_name, run_id, instance_id
  HAVING COUNT(*)=1
) AS run_row
  ON run_row.source_system=bundle.source_system
 AND run_row.environment_name=bundle.environment_name
 AND run_row.run_id=bundle.run_id
 AND run_row.instance_id=bundle.instance_id
SET bundle.scope_kind=COALESCE(run_row.scope_kind, 'instance'),
    bundle.scope_id=COALESCE(NULLIF(run_row.scope_id, ''), bundle.instance_id),
    bundle.canonical_run_key=COALESCE(
      NULLIF(run_row.canonical_run_key, ''),
      SHA2(CONCAT(
        '10:run-key-v2',
        CHAR_LENGTH(bundle.source_system), ':', bundle.source_system,
        CHAR_LENGTH(bundle.environment_name), ':', bundle.environment_name,
        '8:instance',
        CHAR_LENGTH(bundle.instance_id), ':', bundle.instance_id,
        CHAR_LENGTH(bundle.instance_id), ':', bundle.instance_id,
        CHAR_LENGTH(bundle.run_id), ':', bundle.run_id
      ), 256)
    )
WHERE bundle.canonical_run_key = '';

SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.statistics
   WHERE table_schema=DATABASE() AND table_name='run_observer_diagnostic_bundles'
     AND index_name='idx_run_observer_bundle_canonical') = 0,
  'ALTER TABLE run_observer_diagnostic_bundles ADD KEY idx_run_observer_bundle_canonical (canonical_run_key, attempt_id, captured_at)',
  'SELECT 1'
);
PREPARE run_observer_stmt FROM @ddl;
EXECUTE run_observer_stmt;
DEALLOCATE PREPARE run_observer_stmt;

SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema=DATABASE() AND table_name='run_observer_analyses'
     AND column_name='canonical_run_key') = 0,
  'ALTER TABLE run_observer_analyses ADD COLUMN canonical_run_key CHAR(64) NOT NULL DEFAULT '''' AFTER analysis_id',
  'SELECT 1'
);
PREPARE run_observer_stmt FROM @ddl;
EXECUTE run_observer_stmt;
DEALLOCATE PREPARE run_observer_stmt;

SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema=DATABASE() AND table_name='run_observer_analyses'
     AND column_name='scope_kind') = 0,
  'ALTER TABLE run_observer_analyses ADD COLUMN scope_kind VARCHAR(16) NOT NULL DEFAULT ''instance'' AFTER canonical_run_key',
  'SELECT 1'
);
PREPARE run_observer_stmt FROM @ddl;
EXECUTE run_observer_stmt;
DEALLOCATE PREPARE run_observer_stmt;

SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema=DATABASE() AND table_name='run_observer_analyses'
     AND column_name='scope_id') = 0,
  'ALTER TABLE run_observer_analyses ADD COLUMN scope_id VARCHAR(128) NOT NULL DEFAULT '''' AFTER scope_kind',
  'SELECT 1'
);
PREPARE run_observer_stmt FROM @ddl;
EXECUTE run_observer_stmt;
DEALLOCATE PREPARE run_observer_stmt;

UPDATE run_observer_analyses AS analysis
LEFT JOIN (
  SELECT source_system,
         environment_name,
         run_id,
         MAX(scope_kind) AS scope_kind,
         MAX(scope_id) AS scope_id,
         MAX(canonical_run_key) AS canonical_run_key
  FROM run_observer_runs
  GROUP BY source_system, environment_name, run_id
  HAVING COUNT(*)=1
) AS run_row
  ON run_row.source_system=analysis.source_system
 AND run_row.environment_name=analysis.environment_name
 AND run_row.run_id=analysis.run_id
SET analysis.scope_kind=COALESCE(run_row.scope_kind, 'legacy'),
    analysis.scope_id=COALESCE(
      NULLIF(run_row.scope_id, ''),
      CONCAT('legacy-', SHA2(CONCAT(analysis.source_system, '|', analysis.environment_name, '|', analysis.run_id), 256))
    ),
    analysis.canonical_run_key=COALESCE(
      NULLIF(run_row.canonical_run_key, ''),
      SHA2(CONCAT(
        '10:run-key-v2',
        CHAR_LENGTH(analysis.source_system), ':', analysis.source_system,
        CHAR_LENGTH(analysis.environment_name), ':', analysis.environment_name,
        '6:legacy',
        CHAR_LENGTH(CONCAT('legacy-', SHA2(CONCAT(analysis.source_system, '|', analysis.environment_name, '|', analysis.run_id), 256))), ':',
        CONCAT('legacy-', SHA2(CONCAT(analysis.source_system, '|', analysis.environment_name, '|', analysis.run_id), 256)),
        '0:',
        CHAR_LENGTH(analysis.run_id), ':', analysis.run_id
      ), 256)
    )
WHERE analysis.canonical_run_key = '';

UPDATE run_observer_analyses
SET analysis_json=JSON_SET(
      analysis_json,
      '$.canonicalRunKey', canonical_run_key,
      '$.scopeKind', scope_kind,
      '$.scopeId', scope_id
    )
WHERE NOT (JSON_UNQUOTE(JSON_EXTRACT(analysis_json, '$.canonicalRunKey')) <=> canonical_run_key)
   OR NOT (JSON_UNQUOTE(JSON_EXTRACT(analysis_json, '$.scopeKind')) <=> scope_kind)
   OR NOT (JSON_UNQUOTE(JSON_EXTRACT(analysis_json, '$.scopeId')) <=> scope_id);

SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.statistics
   WHERE table_schema=DATABASE() AND table_name='run_observer_analyses'
     AND index_name='idx_run_observer_analysis_canonical') = 0,
  'ALTER TABLE run_observer_analyses ADD KEY idx_run_observer_analysis_canonical (canonical_run_key, created_at, id)',
  'SELECT 1'
);
PREPARE run_observer_stmt FROM @ddl;
EXECUTE run_observer_stmt;
DEALLOCATE PREPARE run_observer_stmt;

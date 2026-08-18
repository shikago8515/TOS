-- Incident fingerprints are only meaningful inside a trusted aggregation scope.
-- Every ALTER is guarded because the lightweight migration runner replays files
-- during startup and an interrupted DDL migration must be safely resumable.

SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema=DATABASE() AND table_name='run_observer_incident_events'
     AND column_name='scope_kind') = 0,
  'ALTER TABLE run_observer_incident_events ADD COLUMN scope_kind VARCHAR(16) NOT NULL DEFAULT ''instance'' AFTER instance_id',
  'SELECT 1'
);
PREPARE run_observer_stmt FROM @ddl;
EXECUTE run_observer_stmt;
DEALLOCATE PREPARE run_observer_stmt;

SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema=DATABASE() AND table_name='run_observer_incident_events'
     AND column_name='scope_id') = 0,
  'ALTER TABLE run_observer_incident_events ADD COLUMN scope_id VARCHAR(128) NOT NULL DEFAULT '''' AFTER scope_kind',
  'SELECT 1'
);
PREPARE run_observer_stmt FROM @ddl;
EXECUTE run_observer_stmt;
DEALLOCATE PREPARE run_observer_stmt;

UPDATE run_observer_incident_events
SET scope_kind = CASE
      WHEN COALESCE(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(envelope_json, '$.scope.tenantId')), 'null'), '') <> '' THEN 'tenant'
      WHEN COALESCE(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(envelope_json, '$.scope.ownerUserId')), 'null'), '') <> '' THEN 'owner'
      ELSE 'instance'
    END,
    scope_id = CASE
      WHEN COALESCE(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(envelope_json, '$.scope.tenantId')), 'null'), '') <> ''
        THEN JSON_UNQUOTE(JSON_EXTRACT(envelope_json, '$.scope.tenantId'))
      WHEN COALESCE(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(envelope_json, '$.scope.ownerUserId')), 'null'), '') <> ''
        THEN JSON_UNQUOTE(JSON_EXTRACT(envelope_json, '$.scope.ownerUserId'))
      ELSE instance_id
    END;

SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema=DATABASE() AND table_name='run_observer_incidents'
     AND column_name='scope_kind') = 0,
  'ALTER TABLE run_observer_incidents ADD COLUMN scope_kind VARCHAR(16) NOT NULL DEFAULT ''instance'' AFTER environment_name',
  'SELECT 1'
);
PREPARE run_observer_stmt FROM @ddl;
EXECUTE run_observer_stmt;
DEALLOCATE PREPARE run_observer_stmt;

SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema=DATABASE() AND table_name='run_observer_incidents'
     AND column_name='scope_id') = 0,
  'ALTER TABLE run_observer_incidents ADD COLUMN scope_id VARCHAR(128) NOT NULL DEFAULT '''' AFTER scope_kind',
  'SELECT 1'
);
PREPARE run_observer_stmt FROM @ddl;
EXECUTE run_observer_stmt;
DEALLOCATE PREPARE run_observer_stmt;

UPDATE run_observer_incidents
SET scope_kind = CASE
      WHEN tenant_id <> '' THEN 'tenant'
      WHEN owner_user_id <> '' THEN 'owner'
      ELSE 'instance'
    END,
    scope_id = CASE
      WHEN tenant_id <> '' THEN tenant_id
      WHEN owner_user_id <> '' THEN owner_user_id
      ELSE instance_id
    END;

SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.statistics
   WHERE table_schema=DATABASE() AND table_name='run_observer_incidents'
     AND index_name='uk_run_observer_incident_scope_group') = 0,
  'ALTER TABLE run_observer_incidents ADD UNIQUE KEY uk_run_observer_incident_scope_group (source_system, environment_name, scope_kind, scope_id, fingerprint)',
  'SELECT 1'
);
PREPARE run_observer_stmt FROM @ddl;
EXECUTE run_observer_stmt;
DEALLOCATE PREPARE run_observer_stmt;

SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.statistics
   WHERE table_schema=DATABASE() AND table_name='run_observer_incidents'
     AND index_name='uk_run_observer_incident_group') > 0,
  'ALTER TABLE run_observer_incidents DROP INDEX uk_run_observer_incident_group',
  'SELECT 1'
);
PREPARE run_observer_stmt FROM @ddl;
EXECUTE run_observer_stmt;
DEALLOCATE PREPARE run_observer_stmt;

SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.statistics
   WHERE table_schema=DATABASE() AND table_name='run_observer_incident_events'
     AND index_name='idx_run_observer_incident_event_scope_group') = 0,
  'ALTER TABLE run_observer_incident_events ADD KEY idx_run_observer_incident_event_scope_group (source_system, environment_name, scope_kind, scope_id, fingerprint, occurred_at, id)',
  'SELECT 1'
);
PREPARE run_observer_stmt FROM @ddl;
EXECUTE run_observer_stmt;
DEALLOCATE PREPARE run_observer_stmt;

SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.statistics
   WHERE table_schema=DATABASE() AND table_name='run_observer_incident_events'
     AND index_name='idx_run_observer_incident_event_group') > 0,
  'ALTER TABLE run_observer_incident_events DROP INDEX idx_run_observer_incident_event_group',
  'SELECT 1'
);
PREPARE run_observer_stmt FROM @ddl;
EXECUTE run_observer_stmt;
DEALLOCATE PREPARE run_observer_stmt;

SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema=DATABASE() AND table_name='run_observer_incident_analyses'
     AND column_name='scope_kind') = 0,
  'ALTER TABLE run_observer_incident_analyses ADD COLUMN scope_kind VARCHAR(16) NOT NULL DEFAULT ''instance'' AFTER environment_name',
  'SELECT 1'
);
PREPARE run_observer_stmt FROM @ddl;
EXECUTE run_observer_stmt;
DEALLOCATE PREPARE run_observer_stmt;

SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.columns
   WHERE table_schema=DATABASE() AND table_name='run_observer_incident_analyses'
     AND column_name='scope_id') = 0,
  'ALTER TABLE run_observer_incident_analyses ADD COLUMN scope_id VARCHAR(128) NOT NULL DEFAULT '''' AFTER scope_kind',
  'SELECT 1'
);
PREPARE run_observer_stmt FROM @ddl;
EXECUTE run_observer_stmt;
DEALLOCATE PREPARE run_observer_stmt;

UPDATE run_observer_incident_analyses AS analysis
LEFT JOIN run_observer_incidents AS incident
  ON incident.source_system=analysis.source_system
 AND incident.environment_name=analysis.environment_name
 AND incident.fingerprint=analysis.fingerprint
SET analysis.scope_kind=COALESCE(incident.scope_kind, 'instance'),
    analysis.scope_id=COALESCE(
      NULLIF(incident.scope_id, ''),
      CONCAT('legacy-', SHA2(CONCAT(analysis.source_system, '|', analysis.environment_name, '|', analysis.fingerprint), 256))
    )
WHERE analysis.scope_id='';

SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.statistics
   WHERE table_schema=DATABASE() AND table_name='run_observer_incident_analyses'
     AND index_name='idx_run_observer_incident_analysis_scope_group') = 0,
  'ALTER TABLE run_observer_incident_analyses ADD KEY idx_run_observer_incident_analysis_scope_group (source_system, environment_name, scope_kind, scope_id, fingerprint, created_at, id)',
  'SELECT 1'
);
PREPARE run_observer_stmt FROM @ddl;
EXECUTE run_observer_stmt;
DEALLOCATE PREPARE run_observer_stmt;

SET @ddl = IF(
  (SELECT COUNT(*) FROM information_schema.statistics
   WHERE table_schema=DATABASE() AND table_name='run_observer_incident_analyses'
     AND index_name='idx_run_observer_incident_analysis_group') > 0,
  'ALTER TABLE run_observer_incident_analyses DROP INDEX idx_run_observer_incident_analysis_group',
  'SELECT 1'
);
PREPARE run_observer_stmt FROM @ddl;
EXECUTE run_observer_stmt;
DEALLOCATE PREPARE run_observer_stmt;

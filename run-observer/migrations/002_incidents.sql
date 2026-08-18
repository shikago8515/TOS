CREATE TABLE IF NOT EXISTS run_observer_incident_events (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    incident_id VARCHAR(128) NOT NULL,
    body_sha256 CHAR(64) NOT NULL,
    source_system VARCHAR(64) NOT NULL,
    environment_name VARCHAR(32) NOT NULL,
    instance_id VARCHAR(128) NOT NULL,
    fingerprint CHAR(64) NOT NULL,
    component_name VARCHAR(128) NOT NULL,
    incident_kind VARCHAR(128) NOT NULL,
    severity VARCHAR(16) NOT NULL,
    occurred_at DATETIME(6) NOT NULL,
    ingested_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    envelope_json JSON NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uk_run_observer_incident_id (incident_id),
    KEY idx_run_observer_incident_event_group
        (source_system, environment_name, fingerprint, occurred_at, id),
    KEY idx_run_observer_incident_event_instance (instance_id, occurred_at, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS run_observer_incidents (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    source_system VARCHAR(64) NOT NULL,
    environment_name VARCHAR(32) NOT NULL,
    fingerprint CHAR(64) NOT NULL,
    latest_incident_id VARCHAR(128) NOT NULL,
    instance_id VARCHAR(128) NOT NULL,
    tenant_id VARCHAR(64) NOT NULL DEFAULT '',
    organization_id VARCHAR(64) NOT NULL DEFAULT '',
    owner_user_id VARCHAR(64) NOT NULL DEFAULT '',
    owner_name VARCHAR(128) NOT NULL DEFAULT '',
    component_name VARCHAR(128) NOT NULL,
    incident_kind VARCHAR(128) NOT NULL,
    severity VARCHAR(16) NOT NULL,
    message VARCHAR(4096) NOT NULL,
    run_id VARCHAR(128) NOT NULL DEFAULT '',
    module_id VARCHAR(128) NOT NULL DEFAULT '',
    attempt_id VARCHAR(128) NOT NULL DEFAULT '',
    occurrence_count BIGINT UNSIGNED NOT NULL DEFAULT 1,
    first_seen_at DATETIME(6) NOT NULL,
    last_seen_at DATETIME(6) NOT NULL,
    last_analyzed_at DATETIME(6) NULL,
    snapshot_json JSON NOT NULL,
    updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
    PRIMARY KEY (id),
    UNIQUE KEY uk_run_observer_incident_group (source_system, environment_name, fingerprint),
    KEY idx_run_observer_incident_last_seen (last_seen_at, id),
    KEY idx_run_observer_incident_severity (severity, last_seen_at, id),
    KEY idx_run_observer_incident_component (component_name, last_seen_at, id),
    KEY idx_run_observer_incident_scope (tenant_id, owner_user_id, last_seen_at, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS run_observer_incident_analyses (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    analysis_id VARCHAR(128) NOT NULL,
    source_system VARCHAR(64) NOT NULL,
    environment_name VARCHAR(32) NOT NULL,
    fingerprint CHAR(64) NOT NULL,
    provider VARCHAR(32) NOT NULL,
    severity VARCHAR(16) NOT NULL,
    summary VARCHAR(2000) NOT NULL,
    analysis_json JSON NOT NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    PRIMARY KEY (id),
    UNIQUE KEY uk_run_observer_incident_analysis_id (analysis_id),
    KEY idx_run_observer_incident_analysis_group
        (source_system, environment_name, fingerprint, created_at, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

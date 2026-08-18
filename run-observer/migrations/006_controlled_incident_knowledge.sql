-- Controlled incident knowledge.  All three tables are append-only: a state
-- transition adds an item revision and an event instead of updating history.

CREATE TABLE IF NOT EXISTS run_observer_knowledge_items (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    item_id VARCHAR(64) NOT NULL,
    revision_no BIGINT UNSIGNED NOT NULL,
    body_sha256 CHAR(64) NOT NULL DEFAULT '',
    source_system VARCHAR(64) NOT NULL,
    environment_name VARCHAR(32) NOT NULL,
    scope_kind VARCHAR(16) NOT NULL,
    scope_id VARCHAR(128) NOT NULL,
    fingerprint CHAR(64) NOT NULL,
    component_name VARCHAR(128) NOT NULL,
    incident_kind VARCHAR(128) NOT NULL,
    source_version VARCHAR(64) NOT NULL DEFAULT '',
    status_name VARCHAR(16) NOT NULL,
    verification_status VARCHAR(16) NOT NULL,
    confidence DECIMAL(6,5) NOT NULL DEFAULT 0,
    origin_analysis_id VARCHAR(128) NOT NULL,
    changed_at DATETIME(6) NOT NULL,
    item_json JSON NOT NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    PRIMARY KEY (id),
    UNIQUE KEY uk_run_observer_knowledge_revision (item_id, revision_no),
    KEY idx_run_observer_knowledge_scope_state
        (source_system, environment_name, scope_kind, scope_id, status_name, changed_at, id),
    KEY idx_run_observer_knowledge_exact
        (source_system, environment_name, scope_kind, scope_id, source_version, fingerprint, status_name),
    KEY idx_run_observer_knowledge_structural
        (source_system, environment_name, scope_kind, scope_id, source_version, component_name, incident_kind, status_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS run_observer_knowledge_evidence (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    evidence_id CHAR(64) NOT NULL,
    item_id VARCHAR(64) NOT NULL,
    revision_no BIGINT UNSIGNED NOT NULL,
    evidence_type VARCHAR(32) NOT NULL,
    reference_id VARCHAR(128) NOT NULL,
    content_sha256 CHAR(64) NOT NULL DEFAULT '',
    created_at DATETIME(6) NOT NULL,
    evidence_json JSON NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uk_run_observer_knowledge_evidence_id (evidence_id),
    KEY idx_run_observer_knowledge_evidence_item (item_id, created_at, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS run_observer_knowledge_events (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    event_id CHAR(64) NOT NULL,
    item_id VARCHAR(64) NOT NULL,
    revision_no BIGINT UNSIGNED NOT NULL,
    event_type VARCHAR(64) NOT NULL,
    actor VARCHAR(128) NOT NULL,
    reason VARCHAR(1000) NOT NULL,
    created_at DATETIME(6) NOT NULL,
    event_json JSON NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uk_run_observer_knowledge_event_id (event_id),
    KEY idx_run_observer_knowledge_event_item (item_id, revision_no, created_at, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

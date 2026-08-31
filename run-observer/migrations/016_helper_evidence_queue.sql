-- 可信 Helper 元数据、离线取证队列、租约、响应与不可变访问审计。

SET @has_device_id := (
  SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE() AND table_name = 'run_observer_runs' AND column_name = 'device_id'
);
SET @add_device_id := IF(
  @has_device_id = 0,
  'ALTER TABLE run_observer_runs ADD COLUMN device_id VARCHAR(128) NOT NULL DEFAULT '''' AFTER owner_name',
  'SELECT 1'
);
PREPARE stmt FROM @add_device_id; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_workspace_id := (
  SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE() AND table_name = 'run_observer_runs' AND column_name = 'workspace_id'
);
SET @add_workspace_id := IF(
  @has_workspace_id = 0,
  'ALTER TABLE run_observer_runs ADD COLUMN workspace_id VARCHAR(128) NOT NULL DEFAULT '''' AFTER device_id',
  'SELECT 1'
);
PREPARE stmt FROM @add_workspace_id; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_device_scope_index := (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'run_observer_runs'
    AND index_name = 'idx_run_observer_runs_device_scope'
);
SET @add_device_scope_index := IF(
  @has_device_scope_index = 0,
  'ALTER TABLE run_observer_runs ADD KEY idx_run_observer_runs_device_scope (tenant_id, device_id, workspace_id, last_event_at)',
  'SELECT 1'
);
PREPARE stmt FROM @add_device_scope_index; EXECUTE stmt; DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS run_observer_helper_registrations (
    helper_key CHAR(64) NOT NULL,
    source_system VARCHAR(64) NOT NULL,
    environment_name VARCHAR(64) NOT NULL,
    instance_id VARCHAR(128) NOT NULL,
    device_id VARCHAR(128) NOT NULL DEFAULT '',
    tenant_id VARCHAR(128) NOT NULL DEFAULT '',
    owner_user_id VARCHAR(128) NOT NULL DEFAULT '',
    workspace_id VARCHAR(128) NOT NULL DEFAULT '',
    registration_json JSON NOT NULL,
    registered_at DATETIME(6) NOT NULL,
    last_seen_at DATETIME(6) NOT NULL,
    expires_at DATETIME(6) NOT NULL,
    PRIMARY KEY (helper_key),
    KEY idx_helper_registration_scope (tenant_id, owner_user_id, device_id, workspace_id),
    KEY idx_helper_registration_expiry (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS run_observer_evidence_requests (
    request_id CHAR(36) NOT NULL,
    helper_key CHAR(64) NOT NULL,
    tenant_id VARCHAR(128) NOT NULL DEFAULT '',
    owner_user_id VARCHAR(128) NOT NULL DEFAULT '',
    device_id VARCHAR(128) NOT NULL DEFAULT '',
    workspace_id VARCHAR(128) NOT NULL DEFAULT '',
    canonical_run_key CHAR(64) NOT NULL DEFAULT '',
    run_id VARCHAR(128) NOT NULL DEFAULT '',
    attempt_id VARCHAR(128) NOT NULL DEFAULT '',
    component_name VARCHAR(128) NOT NULL,
    investigation_id VARCHAR(128) NOT NULL,
    requester_user_id VARCHAR(128) NOT NULL DEFAULT '',
    requester_name VARCHAR(128) NOT NULL DEFAULT '',
    purpose VARCHAR(256) NOT NULL,
    request_json JSON NOT NULL,
    status VARCHAR(24) NOT NULL,
    maximum_bytes INT UNSIGNED NOT NULL,
    lease_id CHAR(36) NOT NULL DEFAULT '',
    lease_expires_at DATETIME(6) NULL,
    delivery_count INT UNSIGNED NOT NULL DEFAULT 0,
    response_json JSON NULL,
    response_sha256 CHAR(64) NOT NULL DEFAULT '',
    charged_bytes INT UNSIGNED NOT NULL DEFAULT 0,
    created_at DATETIME(6) NOT NULL,
    expires_at DATETIME(6) NOT NULL,
    responded_at DATETIME(6) NULL,
    response_expires_at DATETIME(6) NULL,
    PRIMARY KEY (request_id),
    KEY idx_evidence_request_queue (helper_key, status, lease_expires_at, created_at),
    KEY idx_evidence_request_scope (tenant_id, owner_user_id, device_id, workspace_id, created_at),
    KEY idx_evidence_request_expiry (expires_at, response_expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS run_observer_evidence_investigation_usage (
    investigation_id VARCHAR(128) NOT NULL,
    used_bytes BIGINT UNSIGNED NOT NULL DEFAULT 0,
    last_seen_at DATETIME(6) NOT NULL,
    expires_at DATETIME(6) NOT NULL,
    PRIMARY KEY (investigation_id),
    KEY idx_evidence_usage_expiry (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS run_observer_evidence_access_audit (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    audit_id CHAR(36) NOT NULL,
    request_id CHAR(36) NOT NULL,
    action_name VARCHAR(32) NOT NULL,
    tenant_id VARCHAR(128) NOT NULL DEFAULT '',
    requester_user_id VARCHAR(128) NOT NULL DEFAULT '',
    requester_name VARCHAR(128) NOT NULL DEFAULT '',
    subject_user_id VARCHAR(128) NOT NULL DEFAULT '',
    device_id VARCHAR(128) NOT NULL DEFAULT '',
    workspace_id VARCHAR(128) NOT NULL DEFAULT '',
    canonical_run_key CHAR(64) NOT NULL DEFAULT '',
    run_id VARCHAR(128) NOT NULL DEFAULT '',
    purpose VARCHAR(256) NOT NULL DEFAULT '',
    component_name VARCHAR(128) NOT NULL DEFAULT '',
    outcome VARCHAR(32) NOT NULL DEFAULT '',
    reason VARCHAR(256) NOT NULL DEFAULT '',
    scope_json JSON NOT NULL,
    occurred_at DATETIME(6) NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uk_evidence_access_audit_id (audit_id),
    KEY idx_evidence_access_request (request_id, occurred_at, id),
    KEY idx_evidence_access_scope (tenant_id, requester_user_id, subject_user_id, occurred_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

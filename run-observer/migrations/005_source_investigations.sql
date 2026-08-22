CREATE TABLE IF NOT EXISTS run_observer_source_agents (
  agent_id VARCHAR(128) NOT NULL,
  agent_version VARCHAR(64) NOT NULL DEFAULT '',
  registration_json JSON NOT NULL,
  registered_at DATETIME(6) NOT NULL,
  expires_at DATETIME(6) NOT NULL,
  PRIMARY KEY (agent_id),
  KEY idx_source_agent_expiry (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS run_observer_source_agent_bindings (
  agent_id VARCHAR(128) NOT NULL,
  source_system VARCHAR(64) NOT NULL,
  environment_name VARCHAR(64) NOT NULL,
  scope_kind VARCHAR(16) NOT NULL,
  scope_id VARCHAR(128) NOT NULL,
  module_id VARCHAR(128) NOT NULL,
  repo_alias VARCHAR(128) NOT NULL,
  PRIMARY KEY (
    agent_id, source_system, environment_name, scope_kind, scope_id, module_id, repo_alias
  ),
  KEY idx_source_agent_binding_job (
    source_system, environment_name, scope_kind, scope_id, module_id, agent_id
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS run_observer_source_investigations (
  job_id CHAR(36) NOT NULL,
  idempotency_key VARCHAR(256) NOT NULL,
  source_system VARCHAR(64) NOT NULL,
  environment_name VARCHAR(64) NOT NULL,
  scope_kind VARCHAR(16) NOT NULL,
  scope_id VARCHAR(128) NOT NULL,
  module_id VARCHAR(128) NOT NULL,
  subject_kind VARCHAR(16) NOT NULL,
  subject_id VARCHAR(256) NOT NULL,
  subject_json JSON NOT NULL,
  cloud_analysis_json JSON NOT NULL,
  failure_evidence_json JSON NOT NULL,
  evidence_files_json JSON NOT NULL,
  reviewer_user_id VARCHAR(128) NOT NULL DEFAULT '',
  references_json JSON NOT NULL,
  status VARCHAR(16) NOT NULL,
  review_status VARCHAR(32) NOT NULL DEFAULT 'not_ready',
  reviewed_by VARCHAR(128) NOT NULL DEFAULT '',
  reviewed_by_name VARCHAR(128) NOT NULL DEFAULT '',
  review_note VARCHAR(2000) NOT NULL DEFAULT '',
  reviewed_at DATETIME(6) NULL,
  assigned_agent_id VARCHAR(128) NOT NULL DEFAULT '',
  lease_id CHAR(36) NOT NULL DEFAULT '',
  last_lease_id CHAR(36) NOT NULL DEFAULT '',
  lease_expires_at DATETIME(6) NULL,
  attempt_count INT UNSIGNED NOT NULL DEFAULT 0,
  retry_count INT UNSIGNED NOT NULL DEFAULT 0,
  result_json JSON NULL,
  review_result_json JSON NULL,
  error_message VARCHAR(2000) NOT NULL DEFAULT '',
  completion_sha256 CHAR(64) NOT NULL DEFAULT '',
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  completed_at DATETIME(6) NULL,
  PRIMARY KEY (job_id),
  UNIQUE KEY uk_source_investigation_idempotency (idempotency_key),
  KEY idx_source_investigation_queue (status, lease_expires_at, created_at),
  KEY idx_source_investigation_review (review_status, completed_at, module_id),
  KEY idx_source_investigation_scope (source_system, environment_name, scope_kind, scope_id, module_id, created_at),
  KEY idx_source_investigation_subject (source_system, environment_name, subject_kind, subject_id, created_at),
  KEY idx_source_investigation_agent (assigned_agent_id, status, lease_expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS run_observer_source_investigation_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  event_id CHAR(36) NOT NULL,
  job_id CHAR(36) NOT NULL,
  sequence_no INT UNSIGNED NOT NULL,
  event_type VARCHAR(32) NOT NULL,
  occurred_at DATETIME(6) NOT NULL,
  details_json JSON NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_source_investigation_event_id (event_id),
  UNIQUE KEY uk_source_investigation_event_sequence (job_id, sequence_no),
  KEY idx_source_investigation_event_time (job_id, occurred_at, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 管理员诊断会话。会话严格按租户、发起管理员和被观察用户隔离；
-- subject_user_id 为 NULL 时表示“全用户”诊断范围，而不是任意用户通配符。

SET @has_user_workspace_scope_index := (
  SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 'run_observer_runs'
    AND index_name = 'idx_run_observer_runs_user_workspace_scope'
);
SET @add_user_workspace_scope_index := IF(
  @has_user_workspace_scope_index = 0,
  'ALTER TABLE run_observer_runs ADD KEY idx_run_observer_runs_user_workspace_scope (tenant_id, owner_user_id, workspace_id, last_event_at)',
  'SELECT 1'
);
PREPARE stmt FROM @add_user_workspace_scope_index; EXECUTE stmt; DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS run_observer_monitor_conversations (
    conversation_id CHAR(36) NOT NULL,
    tenant_id VARCHAR(128) NOT NULL,
    requester_user_id VARCHAR(128) NOT NULL,
    requester_name VARCHAR(128) NOT NULL DEFAULT '',
    subject_user_id VARCHAR(128) NULL,
    title VARCHAR(256) NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'active',
    created_at DATETIME(6) NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    last_turn_at DATETIME(6) NULL,
    archived_at DATETIME(6) NULL,
    PRIMARY KEY (conversation_id),
    KEY idx_monitor_conversation_scope (
      tenant_id, requester_user_id, subject_user_id, status, updated_at
    )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS run_observer_monitor_turns (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    turn_id CHAR(36) NOT NULL,
    conversation_id CHAR(36) NOT NULL,
    tenant_id VARCHAR(128) NOT NULL,
    requester_user_id VARCHAR(128) NOT NULL,
    subject_user_id VARCHAR(128) NULL,
    role_name VARCHAR(16) NOT NULL,
    content_text TEXT NOT NULL,
    metadata_json JSON NOT NULL,
    created_at DATETIME(6) NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uk_monitor_turn_id (turn_id),
    KEY idx_monitor_turn_scope (
      tenant_id, requester_user_id, subject_user_id, conversation_id, id
    ),
    CONSTRAINT fk_monitor_turn_conversation
      FOREIGN KEY (conversation_id)
      REFERENCES run_observer_monitor_conversations (conversation_id)
      ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

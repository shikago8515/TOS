CREATE TABLE iam_tenant (
    tenant_id CHAR(36) NOT NULL,
    tenant_code VARCHAR(64) NOT NULL,
    tenant_name VARCHAR(128) NOT NULL,
    tenant_type VARCHAR(32) NOT NULL,
    enabled TINYINT(1) NOT NULL DEFAULT 1,
    version BIGINT NOT NULL DEFAULT 0,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
    PRIMARY KEY (tenant_id),
    UNIQUE KEY uq_iam_tenant_code (tenant_code),
    KEY idx_iam_tenant_type_enabled (tenant_type, enabled, tenant_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE iam_user (
    user_id CHAR(36) NOT NULL,
    tenant_id CHAR(36) NULL,
    username VARCHAR(64) NOT NULL,
    email VARCHAR(254) NOT NULL,
    display_name VARCHAR(96) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    enabled TINYINT(1) NOT NULL DEFAULT 1,
    must_change_password TINYINT(1) NOT NULL DEFAULT 1,
    user_status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE',
    failed_login_attempts INT NOT NULL DEFAULT 0,
    locked_until DATETIME(6) NULL,
    last_login_at DATETIME(6) NULL,
    version BIGINT NOT NULL DEFAULT 0,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
    PRIMARY KEY (user_id),
    UNIQUE KEY uq_iam_user_username (username),
    UNIQUE KEY uq_iam_user_email (email),
    KEY idx_iam_user_tenant_status_created (tenant_id, user_status, enabled, created_at, user_id),
    CONSTRAINT fk_iam_user_tenant FOREIGN KEY (tenant_id) REFERENCES iam_tenant (tenant_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE iam_role (
    role_id CHAR(36) NOT NULL,
    role_code VARCHAR(64) NOT NULL,
    role_name VARCHAR(96) NOT NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    PRIMARY KEY (role_id),
    UNIQUE KEY uq_iam_role_code (role_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE iam_permission (
    permission_id CHAR(36) NOT NULL,
    permission_code VARCHAR(96) NOT NULL,
    permission_name VARCHAR(128) NOT NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    PRIMARY KEY (permission_id),
    UNIQUE KEY uq_iam_permission_code (permission_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE iam_role_permission (
    role_id CHAR(36) NOT NULL,
    permission_id CHAR(36) NOT NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    PRIMARY KEY (role_id, permission_id),
    KEY idx_iam_role_permission_permission (permission_id, role_id),
    CONSTRAINT fk_iam_role_permission_role FOREIGN KEY (role_id) REFERENCES iam_role (role_id),
    CONSTRAINT fk_iam_role_permission_permission FOREIGN KEY (permission_id) REFERENCES iam_permission (permission_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE iam_user_role (
    user_id CHAR(36) NOT NULL,
    role_id CHAR(36) NOT NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    PRIMARY KEY (user_id, role_id),
    KEY idx_iam_user_role_role (role_id, user_id),
    CONSTRAINT fk_iam_user_role_user FOREIGN KEY (user_id) REFERENCES iam_user (user_id),
    CONSTRAINT fk_iam_user_role_role FOREIGN KEY (role_id) REFERENCES iam_role (role_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE iam_session (
    session_id CHAR(36) NOT NULL,
    user_id CHAR(36) NOT NULL,
    token_hash CHAR(64) NOT NULL,
    client_type VARCHAR(24) NOT NULL,
    remember_me TINYINT(1) NOT NULL DEFAULT 0,
    expires_at DATETIME(6) NOT NULL,
    last_seen_at DATETIME(6) NOT NULL,
    revoked_at DATETIME(6) NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    PRIMARY KEY (session_id),
    UNIQUE KEY uq_iam_session_token_hash (token_hash),
    KEY idx_iam_session_user_active (user_id, revoked_at, expires_at),
    KEY idx_iam_session_expiry (expires_at, revoked_at),
    CONSTRAINT fk_iam_session_user FOREIGN KEY (user_id) REFERENCES iam_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE iam_audit_log (
    audit_id CHAR(36) NOT NULL,
    actor_user_id CHAR(36) NULL,
    actor_username VARCHAR(64) NOT NULL DEFAULT '',
    tenant_id CHAR(36) NULL,
    action_code VARCHAR(96) NOT NULL,
    resource_type VARCHAR(64) NOT NULL,
    resource_id VARCHAR(128) NOT NULL DEFAULT '',
    result_code VARCHAR(32) NOT NULL,
    source_ip VARCHAR(64) NOT NULL DEFAULT '',
    user_agent VARCHAR(255) NOT NULL DEFAULT '',
    trace_id VARCHAR(64) NOT NULL DEFAULT '',
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    PRIMARY KEY (audit_id),
    KEY idx_iam_audit_actor_created (actor_user_id, created_at),
    KEY idx_iam_audit_tenant_action_created (tenant_id, action_code, created_at),
    KEY idx_iam_audit_resource_created (resource_type, resource_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO iam_tenant (tenant_id, tenant_code, tenant_name, tenant_type, enabled)
VALUES ('00000000-0000-0000-0000-000000000001', 'HEADQUARTERS', '总部', 'HEADQUARTERS', 1);

INSERT INTO iam_role (role_id, role_code, role_name) VALUES
('10000000-0000-0000-0000-000000000001', 'PLATFORM_ADMIN', '平台管理员'),
('10000000-0000-0000-0000-000000000002', 'TOS_BUSINESS', 'TOS 业务人员'),
('10000000-0000-0000-0000-000000000003', 'FACTORY_CLOUD', '工厂云盘账号');

INSERT INTO iam_permission (permission_id, permission_code, permission_name) VALUES
('20000000-0000-0000-0000-000000000001', 'tos.portal.use', '使用 TOS 业务门户'),
('20000000-0000-0000-0000-000000000002', 'cloud.drive.open', '打开共享云盘'),
('20000000-0000-0000-0000-000000000003', 'iam.user.manage', '管理账号与组织');

INSERT INTO iam_role_permission (role_id, permission_id) VALUES
('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001'),
('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000002'),
('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000003'),
('10000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000001'),
('10000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000002'),
('10000000-0000-0000-0000-000000000003', '20000000-0000-0000-0000-000000000002');

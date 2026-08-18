CREATE TABLE iam_workspace (
    workspace_id CHAR(36) NOT NULL,
    workspace_code VARCHAR(64) NOT NULL,
    workspace_name VARCHAR(96) NOT NULL,
    enabled TINYINT(1) NOT NULL DEFAULT 1,
    sort_order INT NOT NULL DEFAULT 0,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
    PRIMARY KEY (workspace_id),
    UNIQUE KEY uq_iam_workspace_code (workspace_code),
    KEY idx_iam_workspace_enabled_order (enabled, sort_order, workspace_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE iam_user_workspace (
    user_id CHAR(36) NOT NULL,
    workspace_id CHAR(36) NOT NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    PRIMARY KEY (user_id, workspace_id),
    KEY idx_iam_user_workspace_workspace (workspace_id, user_id),
    CONSTRAINT fk_iam_user_workspace_user FOREIGN KEY (user_id) REFERENCES iam_user (user_id),
    CONSTRAINT fk_iam_user_workspace_workspace FOREIGN KEY (workspace_id) REFERENCES iam_workspace (workspace_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO iam_workspace (workspace_id, workspace_code, workspace_name, enabled, sort_order) VALUES
('30000000-0000-0000-0000-000000000001', 'jessica', 'Jessica', 1, 10),
('30000000-0000-0000-0000-000000000002', 'sophia', 'Sophia', 1, 20),
('30000000-0000-0000-0000-000000000003', 'jane', 'Jane', 1, 30),
('30000000-0000-0000-0000-000000000004', 'eric', 'Eric', 1, 40),
('30000000-0000-0000-0000-000000000005', 'jason', 'Jason', 1, 50),
('30000000-0000-0000-0000-000000000006', 'finance-excel', 'Lucia', 1, 60);

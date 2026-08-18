CREATE TABLE iam_cloud_drive_group (
    group_id CHAR(36) NOT NULL,
    group_name VARCHAR(96) NOT NULL,
    description VARCHAR(255) NOT NULL DEFAULT '',
    owner_user_id CHAR(36) NOT NULL,
    enabled TINYINT(1) NOT NULL DEFAULT 1,
    version BIGINT NOT NULL DEFAULT 0,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
    PRIMARY KEY (group_id),
    UNIQUE KEY uq_iam_cloud_drive_group_name (group_name),
    KEY idx_iam_cloud_drive_group_enabled_name (enabled, group_name, group_id),
    CONSTRAINT fk_iam_cloud_drive_group_owner FOREIGN KEY (owner_user_id)
        REFERENCES iam_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE iam_cloud_drive_group_member (
    group_id CHAR(36) NOT NULL,
    user_id CHAR(36) NOT NULL,
    member_role VARCHAR(16) NOT NULL DEFAULT 'MEMBER',
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    PRIMARY KEY (group_id, user_id),
    KEY idx_iam_cloud_drive_group_member_user (user_id, group_id),
    CONSTRAINT fk_iam_cloud_drive_group_member_group FOREIGN KEY (group_id)
        REFERENCES iam_cloud_drive_group (group_id) ON DELETE CASCADE,
    CONSTRAINT fk_iam_cloud_drive_group_member_user FOREIGN KEY (user_id)
        REFERENCES iam_user (user_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE iam_cloud_drive_group_file (
    group_id CHAR(36) NOT NULL,
    external_file_id VARCHAR(191) NOT NULL,
    share_uri VARCHAR(512) NOT NULL,
    file_name VARCHAR(255) NOT NULL,
    size_bytes BIGINT NOT NULL DEFAULT 0,
    uploader_user_id CHAR(36) NOT NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
    PRIMARY KEY (group_id, external_file_id),
    UNIQUE KEY uq_iam_cloud_drive_group_file_share (share_uri),
    KEY idx_iam_cloud_drive_group_file_created (group_id, created_at, external_file_id),
    CONSTRAINT fk_iam_cloud_drive_group_file_group FOREIGN KEY (group_id)
        REFERENCES iam_cloud_drive_group (group_id) ON DELETE CASCADE,
    CONSTRAINT fk_iam_cloud_drive_group_file_uploader FOREIGN KEY (uploader_user_id)
        REFERENCES iam_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

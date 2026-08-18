ALTER TABLE iam_cloud_drive_group_member
    ADD COLUMN membership_status VARCHAR(16) NOT NULL DEFAULT 'ACTIVE' AFTER member_role,
    ADD COLUMN invited_by_user_id CHAR(36) NULL AFTER membership_status,
    ADD COLUMN responded_at DATETIME(6) NULL AFTER invited_by_user_id,
    ADD KEY idx_iam_cloud_drive_group_member_status (user_id, membership_status, group_id),
    ADD CONSTRAINT fk_iam_cloud_drive_group_member_inviter FOREIGN KEY (invited_by_user_id)
        REFERENCES iam_user (user_id) ON DELETE SET NULL;

ALTER TABLE iam_cloud_drive_group_file
    ADD COLUMN relative_path VARCHAR(1024) NOT NULL DEFAULT '' AFTER file_name,
    ADD KEY idx_iam_cloud_drive_group_file_path (group_id, relative_path(191), created_at);

CREATE TABLE iam_cloud_drive_group_folder (
    group_id CHAR(36) NOT NULL,
    relative_path VARCHAR(1024) NOT NULL,
    path_hash BINARY(32) GENERATED ALWAYS AS (UNHEX(SHA2(relative_path, 256))) STORED,
    created_by_user_id CHAR(36) NOT NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
    PRIMARY KEY (group_id, path_hash),
    CONSTRAINT fk_iam_cloud_drive_group_folder_group FOREIGN KEY (group_id)
        REFERENCES iam_cloud_drive_group (group_id) ON DELETE CASCADE,
    CONSTRAINT fk_iam_cloud_drive_group_folder_creator FOREIGN KEY (created_by_user_id)
        REFERENCES iam_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

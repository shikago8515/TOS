CREATE TABLE iam_external_identity_link (
    provider_code VARCHAR(64) NOT NULL,
    external_subject VARCHAR(191) NOT NULL,
    user_id CHAR(36) NOT NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
    PRIMARY KEY (provider_code, external_subject),
    UNIQUE KEY uq_iam_external_identity_provider_user (provider_code, user_id),
    CONSTRAINT fk_iam_external_identity_user FOREIGN KEY (user_id)
        REFERENCES iam_user (user_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE iam_factory_notification_subscription (
    subscriber_user_id CHAR(36) NOT NULL,
    factory_tenant_id CHAR(36) NOT NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
    PRIMARY KEY (subscriber_user_id, factory_tenant_id),
    KEY idx_iam_factory_subscription_fanout (factory_tenant_id, subscriber_user_id),
    CONSTRAINT fk_iam_factory_subscription_user FOREIGN KEY (subscriber_user_id)
        REFERENCES iam_user (user_id) ON DELETE CASCADE,
    CONSTRAINT fk_iam_factory_subscription_tenant FOREIGN KEY (factory_tenant_id)
        REFERENCES iam_tenant (tenant_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE iam_notification_event_inbox (
    event_id CHAR(36) NOT NULL,
    event_type VARCHAR(64) NOT NULL,
    schema_version INT NOT NULL,
    provider_code VARCHAR(64) NOT NULL,
    external_actor_id VARCHAR(191) NOT NULL,
    external_file_id VARCHAR(191) NOT NULL,
    payload_hash CHAR(64) NOT NULL,
    source_tenant_id CHAR(36) NULL,
    matched_recipient_count INT NOT NULL DEFAULT 0,
    occurred_at DATETIME(6) NOT NULL,
    received_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    processed_at DATETIME(6) NULL,
    PRIMARY KEY (event_id),
    KEY idx_iam_notification_inbox_provider_actor (provider_code, external_actor_id, received_at),
    KEY idx_iam_notification_inbox_source_occurred (source_tenant_id, occurred_at, event_id),
    CONSTRAINT fk_iam_notification_inbox_source_tenant FOREIGN KEY (source_tenant_id)
        REFERENCES iam_tenant (tenant_id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE iam_personal_notification
    ADD COLUMN source_tenant_id CHAR(36) NULL AFTER tenant_id,
    ADD KEY idx_iam_notification_source_recipient (source_tenant_id, recipient_user_id, occurred_at),
    ADD CONSTRAINT fk_iam_notification_source_tenant FOREIGN KEY (source_tenant_id)
        REFERENCES iam_tenant (tenant_id) ON DELETE SET NULL;

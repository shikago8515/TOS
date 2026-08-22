CREATE TABLE iam_notification_preference (
    subscriber_user_id CHAR(36) NOT NULL,
    factory_email_enabled TINYINT(1) NOT NULL DEFAULT 0,
    version BIGINT NOT NULL DEFAULT 0,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
    PRIMARY KEY (subscriber_user_id),
    CONSTRAINT fk_iam_notification_preference_user FOREIGN KEY (subscriber_user_id)
        REFERENCES iam_user (user_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE iam_notification_email_outbox (
    outbox_id CHAR(36) NOT NULL,
    event_id CHAR(36) NOT NULL,
    recipient_user_id CHAR(36) NOT NULL,
    recipient_email VARCHAR(254) NOT NULL,
    subject VARCHAR(255) NOT NULL,
    message VARCHAR(2000) NOT NULL,
    status VARCHAR(24) NOT NULL DEFAULT 'PENDING',
    attempt_count INT NOT NULL DEFAULT 0,
    next_attempt_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    last_error VARCHAR(512) NOT NULL DEFAULT '',
    sent_at DATETIME(6) NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
    PRIMARY KEY (outbox_id),
    UNIQUE KEY uq_iam_notification_email_event_recipient (event_id, recipient_user_id),
    KEY idx_iam_notification_email_due (status, next_attempt_at, outbox_id),
    CONSTRAINT fk_iam_notification_email_event FOREIGN KEY (event_id)
        REFERENCES iam_notification_event_inbox (event_id) ON DELETE CASCADE,
    CONSTRAINT fk_iam_notification_email_recipient FOREIGN KEY (recipient_user_id)
        REFERENCES iam_user (user_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

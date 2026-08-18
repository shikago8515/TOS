ALTER TABLE iam_personal_notification
    ADD KEY idx_iam_notification_recipient_feed (
        tenant_id,
        recipient_user_id,
        occurred_at DESC,
        notification_id DESC
    );

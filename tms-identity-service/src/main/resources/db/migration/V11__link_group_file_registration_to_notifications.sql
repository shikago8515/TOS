ALTER TABLE iam_cloud_drive_group_file
    ADD COLUMN factory_notification_dispatched_at DATETIME(6) NULL AFTER uploader_user_id;

-- 功能上线前已经同步的文件属于历史事实，不能在后续重复登记时补发通知。
UPDATE iam_cloud_drive_group_file
SET factory_notification_dispatched_at = created_at
WHERE factory_notification_dispatched_at IS NULL;

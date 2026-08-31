-- MySQL UNIQUE 允许多个 NULL：活跃绑定生成 user_id，撤销绑定生成 NULL。
-- 因此每个账号最多只有一个 ACTIVE 小助手，撤销后仍可绑定新设备。
ALTER TABLE iam_user_device_binding
    ADD COLUMN active_user_id CHAR(36)
        GENERATED ALWAYS AS (
            CASE WHEN binding_status = 'ACTIVE' THEN user_id ELSE NULL END
        ) STORED AFTER binding_status,
    ADD UNIQUE KEY uq_iam_user_device_binding_active_user (active_user_id);

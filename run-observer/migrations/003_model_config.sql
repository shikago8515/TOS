CREATE TABLE IF NOT EXISTS run_observer_model_config (
    singleton_id TINYINT UNSIGNED NOT NULL,
    provider VARCHAR(32) NOT NULL,
    endpoint VARCHAR(2048) NOT NULL DEFAULT '',
    model_name VARCHAR(128) NOT NULL DEFAULT '',
    timeout_seconds DECIMAL(6,2) NOT NULL DEFAULT 12.00,
    api_key_nonce VARBINARY(12) NULL,
    api_key_ciphertext BLOB NULL,
    updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
    PRIMARY KEY (singleton_id),
    CONSTRAINT chk_run_observer_model_config_singleton CHECK (singleton_id = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

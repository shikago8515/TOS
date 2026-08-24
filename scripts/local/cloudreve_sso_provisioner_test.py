from __future__ import annotations

import hashlib
import sqlite3
import tempfile
import unittest
from pathlib import Path

from scripts.local.cloudreve_sso_provisioner import (
    DEFAULT_USER_QUOTA_BYTES,
    ProvisioningError,
    configure_local_runtime,
    initialize_default_user_quota,
    provision_account,
)


class CloudreveSsoProvisionerTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_directory = tempfile.TemporaryDirectory()
        self.database_path = Path(self.temp_directory.name) / "cloudreve.db"
        connection = sqlite3.connect(self.database_path)
        connection.executescript(
            """
            CREATE TABLE groups (
                id INTEGER PRIMARY KEY,
                deleted_at datetime NULL,
                name TEXT NOT NULL,
                max_storage INTEGER NOT NULL DEFAULT 1073741824,
                storage_policy_id INTEGER NULL
            );
            CREATE TABLE settings (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                deleted_at datetime NULL,
                name TEXT NOT NULL,
                value TEXT
            );
            CREATE TABLE users (
                id INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
                created_at datetime NOT NULL,
                updated_at datetime NOT NULL,
                deleted_at datetime NULL,
                email TEXT NOT NULL,
                nick TEXT NOT NULL,
                password TEXT NULL,
                status TEXT NOT NULL DEFAULT 'active',
                storage INTEGER NOT NULL DEFAULT 0,
                two_factor_secret TEXT NULL,
                avatar TEXT NULL,
                settings json NULL,
                group_users INTEGER NOT NULL,
                FOREIGN KEY (group_users) REFERENCES groups (id)
            );
            CREATE UNIQUE INDEX users_email_key ON users(email);
            CREATE TABLE storage_policies (
                id INTEGER PRIMARY KEY,
                deleted_at datetime NULL,
                name TEXT NOT NULL,
                type TEXT NOT NULL,
                dir_name_rule TEXT NOT NULL
            );
            INSERT INTO storage_policies(id, name, type, dir_name_rule) VALUES
                (1, 'Local', 'local', '/home/tosadmin/cloudreve-deploy/data/uploads/{uid}/{path}'),
                (2, 'Remote', 's3', 'uploads/{uid}/{path}');
            INSERT INTO groups(id, name, storage_policy_id) VALUES
                (1, 'Admin', 2),
                (2, 'User', 1);
            INSERT INTO settings(name, value) VALUES
                ('default_group', '2'),
                ('siteURL', 'http://218.240.184.58/tos/cloudreve'),
                ('register_enabled', '0');
            INSERT INTO users(
                id, created_at, updated_at, email, nick, password, status,
                storage, avatar, settings, group_users
            ) VALUES (
                1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'admin@tos.local', 'admin',
                'salt:digest', 'active', 0, '', '{}', 1
            );
            """
        )
        connection.commit()
        connection.close()

    def tearDown(self) -> None:
        self.temp_directory.cleanup()

    def test_creates_an_ordinary_user_without_enabling_public_registration(self) -> None:
        payload = {
            "email": "User@Example.Test",
            "password": "a-secure-derived-password-value",
            "displayName": "TOS 测试用户",
        }

        status = provision_account(self.database_path, payload)

        self.assertEqual("created", status)
        connection = sqlite3.connect(self.database_path)
        row = connection.execute(
            "SELECT email, nick, password, status, group_users FROM users WHERE id = 2"
        ).fetchone()
        registration = connection.execute(
            "SELECT value FROM settings WHERE name = 'register_enabled'"
        ).fetchone()[0]
        connection.close()
        self.assertEqual("user@example.test", row[0])
        self.assertEqual("TOS 测试用户", row[1])
        self.assertEqual("active", row[3])
        self.assertEqual(2, row[4])
        salt, digest = row[2].split(":", 1)
        expected = hashlib.sha256((payload["password"] + salt).encode("utf-8")).hexdigest()
        self.assertEqual(expected, digest)
        self.assertEqual("0", registration)

    def test_duplicate_email_is_idempotent_and_does_not_replace_password(self) -> None:
        first = {
            "email": "user@example.test",
            "password": "first-secure-derived-password",
            "displayName": "First",
        }
        second = {
            "email": "USER@example.test",
            "password": "second-secure-derived-password",
            "displayName": "Second",
        }
        self.assertEqual("created", provision_account(self.database_path, first))

        connection = sqlite3.connect(self.database_path)
        original_password = connection.execute(
            "SELECT password FROM users WHERE lower(email) = 'user@example.test'"
        ).fetchone()[0]
        connection.close()

        self.assertEqual("exists", provision_account(self.database_path, second))
        connection = sqlite3.connect(self.database_path)
        count, password = connection.execute(
            "SELECT count(*), max(password) FROM users WHERE lower(email) = 'user@example.test'"
        ).fetchone()
        connection.close()
        self.assertEqual(1, count)
        self.assertEqual(original_password, password)

    def test_rejects_an_administrator_default_group(self) -> None:
        connection = sqlite3.connect(self.database_path)
        connection.execute("UPDATE settings SET value = '1' WHERE name = 'default_group'")
        connection.commit()
        connection.close()

        with self.assertRaises(ProvisioningError):
            provision_account(
                self.database_path,
                {
                    "email": "user@example.test",
                    "password": "a-secure-derived-password-value",
                    "displayName": "User",
                },
            )

    def test_initializes_20g_quota_once_and_preserves_later_admin_changes(self) -> None:
        self.assertEqual("configured", initialize_default_user_quota(self.database_path))

        connection = sqlite3.connect(self.database_path)
        quota = connection.execute("SELECT max_storage FROM groups WHERE id = 2").fetchone()[0]
        marker = connection.execute(
            "SELECT value FROM settings WHERE name = 'tos_default_user_quota_20g_v1'"
        ).fetchone()[0]
        connection.execute("UPDATE groups SET max_storage = ? WHERE id = 2", (8 * 1024**3,))
        connection.commit()
        connection.close()

        self.assertEqual(DEFAULT_USER_QUOTA_BYTES, quota)
        self.assertEqual(str(DEFAULT_USER_QUOTA_BYTES), marker)
        self.assertEqual("exists", initialize_default_user_quota(self.database_path))

        connection = sqlite3.connect(self.database_path)
        admin_quota = connection.execute("SELECT max_storage FROM groups WHERE id = 2").fetchone()[0]
        marker_count = connection.execute(
            "SELECT count(*) FROM settings WHERE name = 'tos_default_user_quota_20g_v1'"
        ).fetchone()[0]
        connection.close()
        self.assertEqual(8 * 1024**3, admin_quota)
        self.assertEqual(1, marker_count)

    def test_configures_only_loopback_url_and_local_storage_policy(self) -> None:
        result = configure_local_runtime(
            self.database_path,
            "http://localhost:15212/tos/cloudreve/",
            "/cloudreve/data/uploads/{uid}/{path}",
        )

        connection = sqlite3.connect(self.database_path)
        site_url = connection.execute(
            "SELECT value FROM settings WHERE name = 'siteURL'"
        ).fetchone()[0]
        storage_rule = connection.execute(
            "SELECT dir_name_rule FROM storage_policies WHERE id = 1"
        ).fetchone()[0]
        connection.close()
        self.assertEqual(1, result["storagePolicyId"])
        self.assertEqual(
            "http://localhost:15212/tos/cloudreve",
            result["publicBaseUrl"],
        )
        self.assertEqual("http://localhost:15212/tos/cloudreve", site_url)
        self.assertEqual("/cloudreve/data/uploads/{uid}/{path}", storage_rule)

    def test_rejects_server_runtime_configuration(self) -> None:
        with self.assertRaises(ProvisioningError):
            configure_local_runtime(
                self.database_path,
                "http://218.240.184.58/tos/cloudreve",
                "/cloudreve/data/uploads/{uid}/{path}",
            )
        with self.assertRaises(ProvisioningError):
            configure_local_runtime(
                self.database_path,
                "http://localhost:15212/tos/cloudreve",
                "/home/tosadmin/cloudreve-deploy/data/uploads/{uid}/{path}",
            )


if __name__ == "__main__":
    unittest.main()

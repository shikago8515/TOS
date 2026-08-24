#!/usr/bin/env python3
"""Provision an ordinary local Cloudreve account for the trusted TOS SSO bridge."""

from __future__ import annotations

import hashlib
import json
import os
import secrets
import sqlite3
import string
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit, urlunsplit


MAX_INPUT_BYTES = 16 * 1024
PASSWORD_SALT_ALPHABET = string.ascii_letters + string.digits
LOCAL_CLOUDREVE_STORAGE_PREFIX = "/cloudreve/data/"
LOCAL_CLOUDREVE_HOSTS = {"localhost", "127.0.0.1", "::1"}
DEFAULT_USER_QUOTA_BYTES = 20 * 1024 * 1024 * 1024
DEFAULT_USER_QUOTA_MARKER = "tos_default_user_quota_20g_v1"


class ProvisioningError(RuntimeError):
    """Raised when the local Cloudreve database cannot be provisioned safely."""


def configure_local_runtime(
    database_path: Path,
    public_base_url: str,
    storage_path_rule: str,
) -> dict[str, Any]:
    """Force the local Cloudreve database to use loopback-only runtime settings."""

    normalized_url = _normalize_local_public_base_url(public_base_url)
    normalized_storage_rule = _normalize_local_storage_path_rule(storage_path_rule)
    database_path = database_path.resolve(strict=True)
    if not database_path.is_file():
        raise ProvisioningError("Cloudreve database is unavailable")

    connection = sqlite3.connect(database_path, timeout=5, isolation_level=None)
    try:
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute("PRAGMA busy_timeout = 5000")
        connection.execute("BEGIN IMMEDIATE")

        site_url_rows = connection.execute(
            "UPDATE settings SET value = ? "
            "WHERE deleted_at IS NULL AND name = 'siteURL'",
            (normalized_url,),
        ).rowcount
        if site_url_rows != 1:
            raise ProvisioningError("Cloudreve siteURL setting is missing or duplicated")

        default_group = _read_default_group(connection)
        policy = connection.execute(
            """
            SELECT storage_policies.id, storage_policies.type
            FROM groups
            JOIN storage_policies ON storage_policies.id = groups.storage_policy_id
            WHERE groups.id = ?
              AND groups.deleted_at IS NULL
              AND storage_policies.deleted_at IS NULL
            LIMIT 1
            """,
            (default_group,),
        ).fetchone()
        if not policy or str(policy[1]).lower() != "local":
            raise ProvisioningError("Cloudreve default group must use a local storage policy")

        storage_policy_id = int(policy[0])
        connection.execute(
            "UPDATE storage_policies SET dir_name_rule = ? WHERE id = ?",
            (normalized_storage_rule, storage_policy_id),
        )
        connection.execute("COMMIT")
        return {
            "publicBaseUrl": normalized_url,
            "storagePathRule": normalized_storage_rule,
            "storagePolicyId": storage_policy_id,
        }
    except Exception:
        try:
            connection.execute("ROLLBACK")
        except sqlite3.Error:
            pass
        raise
    finally:
        connection.close()


def provision_account(database_path: Path, payload: dict[str, Any]) -> str:
    email = _normalize_email(payload.get("email"))
    password = payload.get("password")
    if not isinstance(password, str) or not 16 <= len(password) <= 128:
        raise ProvisioningError("invalid password")
    nickname = _normalize_nickname(payload.get("displayName"), email)

    database_path = database_path.resolve(strict=True)
    if not database_path.is_file():
        raise ProvisioningError("Cloudreve database is unavailable")

    connection = sqlite3.connect(database_path, timeout=5, isolation_level=None)
    try:
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute("PRAGMA busy_timeout = 5000")
        connection.execute("BEGIN IMMEDIATE")

        existing = connection.execute(
            "SELECT id FROM users WHERE deleted_at IS NULL AND lower(email) = lower(?) LIMIT 1",
            (email,),
        ).fetchone()
        if existing:
            connection.execute("COMMIT")
            return "exists"

        default_group = _read_default_group(connection)
        _assert_ordinary_group(connection, default_group)
        salt = "".join(secrets.choice(PASSWORD_SALT_ALPHABET) for _ in range(32))
        digest = hashlib.sha256((password + salt).encode("utf-8")).hexdigest()
        password_store = f"{salt}:{digest}"
        timestamp = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S.%f+00:00")
        settings = json.dumps(
            {"language": "zh-CN", "version_retention": True, "version_retention_max": 10},
            ensure_ascii=False,
            separators=(",", ":"),
        )

        connection.execute(
            """
            INSERT INTO users (
                created_at, updated_at, deleted_at, email, nick, password, status,
                storage, two_factor_secret, avatar, settings, group_users
            ) VALUES (?, ?, NULL, ?, ?, ?, 'active', 0, NULL, '', ?, ?)
            """,
            (timestamp, timestamp, email, nickname, password_store, settings, default_group),
        )
        connection.execute("COMMIT")
        return "created"
    except Exception:
        try:
            connection.execute("ROLLBACK")
        except sqlite3.Error:
            pass
        raise
    finally:
        connection.close()


def initialize_default_user_quota(database_path: Path) -> str:
    """Set the first TOS user-group quota once without overwriting later admin changes."""

    database_path = database_path.resolve(strict=True)
    if not database_path.is_file():
        raise ProvisioningError("Cloudreve database is unavailable")

    connection = sqlite3.connect(database_path, timeout=5, isolation_level=None)
    try:
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute("PRAGMA busy_timeout = 5000")
        connection.execute("BEGIN IMMEDIATE")

        default_group = _read_default_group(connection)
        _assert_ordinary_group(connection, default_group)
        group_columns = {row[1] for row in connection.execute("PRAGMA table_info(groups)")}
        if "max_storage" not in group_columns:
            raise ProvisioningError("Cloudreve group quota column is unavailable")

        marker = connection.execute(
            "SELECT id, deleted_at FROM settings WHERE name = ? LIMIT 1",
            (DEFAULT_USER_QUOTA_MARKER,),
        ).fetchone()
        if marker and marker[1] is None:
            connection.execute("COMMIT")
            return "exists"

        timestamp = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S.%f+00:00")
        group_assignments = ["max_storage = ?"]
        group_values: list[Any] = [DEFAULT_USER_QUOTA_BYTES]
        if "updated_at" in group_columns:
            group_assignments.append("updated_at = ?")
            group_values.append(timestamp)
        group_values.append(default_group)
        updated = connection.execute(
            f"UPDATE groups SET {', '.join(group_assignments)} "
            "WHERE id = ? AND deleted_at IS NULL",
            tuple(group_values),
        ).rowcount
        if updated != 1:
            raise ProvisioningError("Cloudreve default group is unavailable")

        settings_columns = {row[1] for row in connection.execute("PRAGMA table_info(settings)")}
        if marker:
            assignments = ["value = ?", "deleted_at = NULL"]
            values: list[Any] = [str(DEFAULT_USER_QUOTA_BYTES)]
            if "updated_at" in settings_columns:
                assignments.append("updated_at = ?")
                values.append(timestamp)
            values.append(marker[0])
            connection.execute(
                f"UPDATE settings SET {', '.join(assignments)} WHERE id = ?",
                tuple(values),
            )
        else:
            columns = ["name", "value"]
            values = [DEFAULT_USER_QUOTA_MARKER, str(DEFAULT_USER_QUOTA_BYTES)]
            if "created_at" in settings_columns:
                columns.append("created_at")
                values.append(timestamp)
            if "updated_at" in settings_columns:
                columns.append("updated_at")
                values.append(timestamp)
            placeholders = ", ".join("?" for _ in columns)
            connection.execute(
                f"INSERT INTO settings ({', '.join(columns)}) VALUES ({placeholders})",
                tuple(values),
            )

        connection.execute("COMMIT")
        return "configured"
    except Exception:
        try:
            connection.execute("ROLLBACK")
        except sqlite3.Error:
            pass
        raise
    finally:
        connection.close()


def _read_default_group(connection: sqlite3.Connection) -> int:
    row = connection.execute(
        "SELECT value FROM settings WHERE deleted_at IS NULL AND name = 'default_group' LIMIT 1"
    ).fetchone()
    if not row:
        raise ProvisioningError("Cloudreve default group is missing")
    try:
        group_id = int(row[0])
    except (TypeError, ValueError) as error:
        raise ProvisioningError("Cloudreve default group is invalid") from error
    if group_id <= 0:
        raise ProvisioningError("Cloudreve default group is invalid")
    return group_id


def _assert_ordinary_group(connection: sqlite3.Connection, group_id: int) -> None:
    group = connection.execute(
        "SELECT id FROM groups WHERE id = ? AND deleted_at IS NULL LIMIT 1", (group_id,)
    ).fetchone()
    if not group:
        raise ProvisioningError("Cloudreve default group does not exist")
    admin = connection.execute(
        "SELECT group_users FROM users WHERE id = 1 AND deleted_at IS NULL LIMIT 1"
    ).fetchone()
    if admin and int(admin[0]) == group_id:
        raise ProvisioningError("Cloudreve default group must not be the administrator group")


def _normalize_email(value: Any) -> str:
    if not isinstance(value, str):
        raise ProvisioningError("invalid email")
    email = value.strip().lower()
    if not email or len(email) > 100 or "@" not in email or any(char.isspace() for char in email):
        raise ProvisioningError("invalid email")
    local, _, domain = email.partition("@")
    if not local or "." not in domain:
        raise ProvisioningError("invalid email")
    return email


def _normalize_nickname(value: Any, email: str) -> str:
    nickname = value.strip() if isinstance(value, str) else ""
    if not nickname:
        nickname = email.split("@", 1)[0]
    nickname = " ".join(nickname.split())
    return nickname[:100] or "TOS User"


def _normalize_local_public_base_url(value: Any) -> str:
    if not isinstance(value, str):
        raise ProvisioningError("invalid local public base URL")
    parsed = urlsplit(value.strip())
    if (
        parsed.scheme not in {"http", "https"}
        or parsed.hostname not in LOCAL_CLOUDREVE_HOSTS
        or parsed.username
        or parsed.password
        or parsed.query
        or parsed.fragment
    ):
        raise ProvisioningError("invalid local public base URL")
    try:
        _ = parsed.port
    except ValueError as error:
        raise ProvisioningError("invalid local public base URL") from error
    normalized_path = parsed.path.rstrip("/")
    if normalized_path != "/tos/cloudreve":
        raise ProvisioningError("invalid local public base URL")
    return urlunsplit((parsed.scheme, parsed.netloc, normalized_path, "", ""))


def _normalize_local_storage_path_rule(value: Any) -> str:
    if not isinstance(value, str):
        raise ProvisioningError("invalid local storage path rule")
    normalized = value.strip().replace("\\", "/")
    if (
        not normalized.startswith(LOCAL_CLOUDREVE_STORAGE_PREFIX)
        or "\x00" in normalized
        or ".." in normalized.split("/")
        or "{uid}" not in normalized
        or "{path}" not in normalized
        or len(normalized) > 512
    ):
        raise ProvisioningError("invalid local storage path rule")
    return normalized


def main() -> int:
    database_value = os.environ.get("TOS_CLOUDREVE_DB_PATH", "").strip()
    if not database_value:
        raise ProvisioningError("Cloudreve database path is missing")
    raw = sys.stdin.buffer.read(MAX_INPUT_BYTES + 1)
    if len(raw) > MAX_INPUT_BYTES:
        raise ProvisioningError("input is too large")
    payload = json.loads(raw.decode("utf-8"))
    if not isinstance(payload, dict):
        raise ProvisioningError("input must be a JSON object")
    operation = payload.get("operation", "provision_account")
    if operation == "configure_local_runtime":
        result = configure_local_runtime(
            Path(database_value),
            payload.get("publicBaseUrl"),
            payload.get("storagePathRule"),
        )
        response = {"status": "configured", **result}
    elif operation == "provision_account":
        response = {"status": provision_account(Path(database_value), payload)}
    elif operation == "initialize_default_user_quota":
        response = {"status": initialize_default_user_quota(Path(database_value))}
    else:
        raise ProvisioningError("unsupported operation")
    sys.stdout.write(json.dumps(response, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (ProvisioningError, OSError, sqlite3.Error, json.JSONDecodeError) as error:
        # 不输出邮箱、密码或 SQL 内容，避免将身份数据带入容器日志。
        print(f"provisioning_error={type(error).__name__}", file=sys.stderr)
        raise SystemExit(1)

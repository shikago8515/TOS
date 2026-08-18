from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import re
import shlex
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import uuid
import zipfile
from dataclasses import dataclass
from datetime import date, datetime, time as datetime_time, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from typing import Any, BinaryIO, Iterable, Iterator, Mapping, Sequence

import paramiko
import pymysql
import yaml
from cryptography.fernet import Fernet, InvalidToken

try:
    import winreg
except ImportError:  # pragma: no cover - Windows is the supported workstation platform.
    winreg = None


REPOSITORY_ROOT = Path(__file__).resolve().parents[2]
MIGRATION_ROOT = REPOSITORY_ROOT / ".tos-local" / "migrations"
DEFAULT_TOS_SOURCE_CONFIG = REPOSITORY_ROOT / "tms-backend" / "config" / "settings.yaml"
DEFAULT_LOCAL_BACKEND_CONFIG = REPOSITORY_ROOT / ".tos-local" / "config" / "backend-settings.yaml"
LOCAL_CREDENTIAL_KEY = REPOSITORY_ROOT / ".tos-local" / "backend" / "credential.key"
LOCAL_MYSQL_CONTAINER = "luenthai-agent-control-mysql"
EXPECTED_TOS_TABLE_COUNT = 19
SNAPSHOT_FORMAT_VERSION = 1
READ_CHUNK_SIZE = 1024 * 1024
MYSQL_BATCH_SIZE = 200
SAFE_IDENTIFIER = re.compile(r"^[a-z][a-z0-9_]{0,63}$")
SAFE_BUCKET = re.compile(r"^[a-z0-9][a-z0-9.-]{0,62}$")

NATURAL_KEYS: dict[str, tuple[str, ...]] = {
    "release_announcements": ("notice_id",),
    "tos_activity_files": ("activity_id", "file_role", "object_key", "file_name"),
    "tos_activity_records": ("activity_id",),
    "tos_automation_batch_attempts": ("attempt_id",),
    "tos_automation_batches": ("batch_id",),
    "tos_login_accounts": ("module_id", "account_key"),
    "tos_module_templates": ("module_id", "template_key"),
    "tos_modules": ("module_id",),
    "tos_people": ("person_id",),
    "tos_release_records": ("release_key",),
    "tos_schema_migrations": ("migration_key",),
    "tos_oc_factory_directory": ("factory_code",),
    "tos_oc_all_styles": ("working_number", "factory_code", "pack", "fc_month"),
    "tos_oc_factory_capacity": ("factory_code", "capacity_month"),
    "tos_oc_import_batches": ("batch_id",),
    "tos_oc_release_orders": (
        "batch_id",
        "working_number",
        "order_quantity",
        "podd",
        "source_row_number",
    ),
    "tos_oc_order_status_overrides": ("factory_code", "order_month", "pack"),
    "tos_ticket_owner_schedules": ("schedule_id",),
    "tos_ticket_owner_schedule_jobs": ("job_id",),
}

IDENTITY_ROOT_COLUMNS: dict[str, tuple[str, str, str]] = {
    "tos_activity_records": ("tenant_id", "actor_user_id", "actor_username_snapshot"),
    "tos_automation_batches": ("tenant_id", "owner_user_id", "owner_username_snapshot"),
    "tos_login_accounts": ("tenant_id", "owner_user_id", "owner_username_snapshot"),
    "tos_ticket_owner_schedules": ("tenant_id", "owner_user_id", "owner_username_snapshot"),
}

SOURCE_PRECEDENCE = ("beijing", "internal")


@dataclass(frozen=True)
class SourceProfile:
    code: str
    mode: str
    host: str
    ssh_username: str | None = None
    ssh_password_environment: str | None = None
    backend_container: str = "tos-backend"


SOURCE_PROFILES = {
    "internal": SourceProfile(
        code="internal",
        mode="direct",
        host="172.16.48.208",
        ssh_username="obito_li",
        ssh_password_environment="TOS_HOT_UPDATE_DONGGUAN_PASSWORD",
    ),
    "beijing": SourceProfile(
        code="beijing",
        mode="ssh-container",
        host="218.240.184.58",
        ssh_username="tosadmin",
        ssh_password_environment="TOS_HOT_UPDATE_BEIJING_PASSWORD",
    ),
}


REMOTE_MYSQL_EXPORTER_SOURCE = r'''
from __future__ import annotations

import base64
import hashlib
import json
import os
import sys
import zipfile
from datetime import date, datetime, time as datetime_time, timedelta, timezone
from decimal import Decimal

import pymysql

from utils.mysql_store import mysql_connection


def encode_value(value):
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, Decimal):
        return {"$decimal": str(value)}
    if isinstance(value, datetime):
        return {"$datetime": value.isoformat(sep=" ", timespec="microseconds")}
    if isinstance(value, date):
        return {"$date": value.isoformat()}
    if isinstance(value, datetime_time):
        return {"$time": value.isoformat(timespec="microseconds")}
    if isinstance(value, timedelta):
        microseconds = value.days * 86_400_000_000 + value.seconds * 1_000_000 + value.microseconds
        return {"$timedeltaMicroseconds": microseconds}
    if isinstance(value, (bytes, bytearray, memoryview)):
        return {"$binary": base64.b64encode(bytes(value)).decode("ascii")}
    raise TypeError(f"Unsupported MySQL snapshot value type: {type(value).__name__}")


def encode_row(row):
    payload = {key: encode_value(value) for key, value in row.items()}
    return (json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n").encode("utf-8")


def quote_identifier(value):
    return "`" + value.replace("`", "``") + "`"


source_name = os.environ.get("TOS_MIGRATION_SOURCE_NAME", "remote")
started_at = datetime.now(timezone.utc).isoformat()
manifest = {
    "formatVersion": 1,
    "source": source_name,
    "database": "tos",
    "exportedAt": started_at,
    "tables": [],
}

with mysql_connection() as connection:
    with connection.cursor() as cursor:
        cursor.execute("SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        cursor.execute("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY")
        cursor.execute("SELECT VERSION() AS version")
        manifest["serverVersion"] = str(cursor.fetchone()["version"])
        cursor.execute(
            """
            SELECT TABLE_NAME
            FROM information_schema.TABLES
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'
            ORDER BY TABLE_NAME
            """
        )
        table_names = [str(row["TABLE_NAME"]) for row in cursor.fetchall()]
        if len(table_names) != 19:
            raise RuntimeError(f"Expected 19 TOS tables, found {len(table_names)}")

        table_metadata = []
        for table_name in table_names:
            cursor.execute("SHOW CREATE TABLE " + quote_identifier(table_name))
            create_row = cursor.fetchone()
            create_sql = str(create_row.get("Create Table") or create_row.get("CREATE TABLE"))
            cursor.execute(
                """
                SELECT COLUMN_NAME
                FROM information_schema.KEY_COLUMN_USAGE
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME = %s
                  AND CONSTRAINT_NAME = 'PRIMARY'
                ORDER BY ORDINAL_POSITION
                """,
                (table_name,),
            )
            primary_key = [str(row["COLUMN_NAME"]) for row in cursor.fetchall()]
            if not primary_key:
                raise RuntimeError(f"Table {table_name} has no primary key")
            table_metadata.append((table_name, create_sql, primary_key))

    output = sys.stdout.buffer
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6, allowZip64=True) as archive:
        for table_name, create_sql, primary_key in table_metadata:
            archive.writestr(f"schema/{table_name}.sql", create_sql.encode("utf-8"))
            row_count = 0
            content_hash = hashlib.sha256()
            order_by = ", ".join(quote_identifier(column) for column in primary_key)
            query = "SELECT * FROM " + quote_identifier(table_name) + " ORDER BY " + order_by
            with connection.cursor(pymysql.cursors.SSDictCursor) as stream_cursor:
                stream_cursor.execute(query)
                with archive.open(f"data/{table_name}.jsonl", "w", force_zip64=True) as target:
                    for row in stream_cursor:
                        encoded = encode_row(row)
                        target.write(encoded)
                        content_hash.update(encoded)
                        row_count += 1
            manifest["tables"].append(
                {
                    "name": table_name,
                    "primaryKey": primary_key,
                    "rowCount": row_count,
                    "contentSha256": content_hash.hexdigest(),
                }
            )
        archive.writestr(
            "manifest.json",
            json.dumps(manifest, ensure_ascii=False, sort_keys=True, indent=2).encode("utf-8"),
        )
    connection.rollback()
'''


REMOTE_OBJECT_INVENTORY_SOURCE = r'''
from __future__ import annotations

import json

from utils.minio_storage import _build_minio_client

client = _build_minio_client()
buckets = []
for bucket in sorted(client.list_buckets(), key=lambda value: value.name):
    count = 0
    size = 0
    for item in client.list_objects(bucket.name, recursive=True):
        if getattr(item, "is_dir", False):
            continue
        count += 1
        size += int(getattr(item, "size", 0) or 0)
    buckets.append({"name": bucket.name, "objectCount": count, "sizeBytes": size})
print(json.dumps({"buckets": buckets}, ensure_ascii=False, sort_keys=True, separators=(",", ":")))
'''


REMOTE_OBJECT_PROBE_SOURCE = r'''
from __future__ import annotations

import json
import time

from utils.minio_storage import _build_minio_client

client = _build_minio_client()
bucket = None
item = None
for candidate_bucket in sorted(client.list_buckets(), key=lambda value: value.name):
    candidate_item = next(
        (
            value
            for value in client.list_objects(candidate_bucket.name, recursive=True)
            if not getattr(value, "is_dir", False)
        ),
        None,
    )
    if candidate_item is not None:
        bucket = candidate_bucket
        item = candidate_item
        break
if bucket is None or item is None:
    raise RuntimeError("MinIO has no objects to probe")
started = time.monotonic()
stat = client.stat_object(bucket.name, item.object_name)
stat_seconds = time.monotonic() - started
started = time.monotonic()
response = client.get_object(bucket.name, item.object_name)
open_seconds = time.monotonic() - started
try:
    started = time.monotonic()
    first = response.read(1)
    read_seconds = time.monotonic() - started
finally:
    response.close()
    response.release_conn()
print(json.dumps({
    "bucket": bucket.name,
    "objectName": item.object_name,
    "sizeBytes": int(getattr(stat, "size", 0) or 0),
    "statSeconds": stat_seconds,
    "openSeconds": open_seconds,
    "readSeconds": read_seconds,
    "firstByteRead": len(first),
}, ensure_ascii=False, sort_keys=True, separators=(",", ":")))
'''


REMOTE_OBJECT_EXPORTER_SOURCE = r'''
from __future__ import annotations

import base64
import hashlib
import json
import os
import sys
import zipfile
from datetime import datetime, timezone

from utils.minio_storage import _build_minio_client


def encoded_entry(bucket, object_name):
    token = base64.urlsafe_b64encode(object_name.encode("utf-8")).decode("ascii").rstrip("=")
    bucket_token = base64.urlsafe_b64encode(bucket.encode("utf-8")).decode("ascii").rstrip("=")
    return f"objects/{bucket_token}/{token or '_'}"


client = _build_minio_client()
source_name = os.environ.get("TOS_MIGRATION_SOURCE_NAME", "remote")
requested_bucket = os.environ.get("TOS_MIGRATION_BUCKET", "").strip()
manifest = {
    "formatVersion": 1,
    "source": source_name,
    "exportedAt": datetime.now(timezone.utc).isoformat(),
    "objects": [],
}
output = sys.stdout.buffer
with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_STORED, allowZip64=True) as archive:
    buckets = sorted(client.list_buckets(), key=lambda value: value.name)
    if requested_bucket:
        buckets = [bucket for bucket in buckets if bucket.name == requested_bucket]
        if len(buckets) != 1:
            raise RuntimeError(f"Requested bucket does not exist: {requested_bucket}")
    for bucket in buckets:
        items = sorted(
            (item for item in client.list_objects(bucket.name, recursive=True) if not getattr(item, "is_dir", False)),
            key=lambda value: value.object_name,
        )
        for item in items:
            before = client.stat_object(bucket.name, item.object_name)
            response = client.get_object(bucket.name, item.object_name)
            digest = hashlib.sha256()
            size = 0
            entry_name = encoded_entry(bucket.name, item.object_name)
            try:
                with archive.open(entry_name, "w", force_zip64=True) as target:
                    while True:
                        chunk = response.read(1024 * 1024)
                        if not chunk:
                            break
                        target.write(chunk)
                        digest.update(chunk)
                        size += len(chunk)
            finally:
                response.close()
                response.release_conn()
            after = client.stat_object(bucket.name, item.object_name)
            before_etag = str(getattr(before, "etag", "") or "")
            after_etag = str(getattr(after, "etag", "") or "")
            expected_size = int(getattr(before, "size", 0) or 0)
            if size != expected_size or before_etag != after_etag or int(getattr(after, "size", 0) or 0) != size:
                raise RuntimeError(f"Object changed during export: {bucket.name}/{item.object_name}")
            last_modified = getattr(before, "last_modified", None)
            manifest["objects"].append(
                {
                    "bucket": bucket.name,
                    "objectName": item.object_name,
                    "archiveEntry": entry_name,
                    "sizeBytes": size,
                    "sha256": digest.hexdigest(),
                    "etag": before_etag,
                    "lastModified": last_modified.isoformat() if last_modified else None,
                    "contentType": str(getattr(before, "content_type", "") or ""),
                }
            )
    archive.writestr(
        "manifest.json",
        json.dumps(manifest, ensure_ascii=False, sort_keys=True, indent=2).encode("utf-8"),
    )
'''


def utc_timestamp() -> str:
    return datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")


def require_environment(name: str) -> str:
    aliases = {
        "TOS_HOT_UPDATE_DONGGUAN_PASSWORD": "dongguan",
        "TOS_HOT_UPDATE_BEIJING_PASSWORD": "beijing",
    }
    candidate_names = (name, aliases[name]) if name in aliases else (name,)
    value = next((str(os.environ.get(candidate) or "") for candidate in candidate_names if os.environ.get(candidate)), "")
    if not value and winreg is not None:
        locations = (
            (winreg.HKEY_CURRENT_USER, "Environment"),
            (
                winreg.HKEY_LOCAL_MACHINE,
                r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment",
            ),
        )
        for hive, key_path in locations:
            for candidate in candidate_names:
                try:
                    with winreg.OpenKey(hive, key_path) as key:
                        value = str(winreg.QueryValueEx(key, candidate)[0] or "")
                except (FileNotFoundError, OSError):
                    value = ""
                if value:
                    break
            if value:
                break
    value = value.strip()
    if not value:
        raise RuntimeError(f"Required environment variable is missing: {name}")
    return value


def assert_safe_identifier(value: str, *, label: str) -> str:
    if not SAFE_IDENTIFIER.fullmatch(value):
        raise ValueError(f"{label} must contain only lowercase letters, digits, and underscores: {value}")
    return value


def quote_identifier(value: str) -> str:
    assert_safe_identifier(value, label="MySQL identifier")
    return f"`{value}`"


def encode_value(value: Any) -> Any:
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, Decimal):
        return {"$decimal": str(value)}
    if isinstance(value, datetime):
        return {"$datetime": value.isoformat(sep=" ", timespec="microseconds")}
    if isinstance(value, date):
        return {"$date": value.isoformat()}
    if isinstance(value, datetime_time):
        return {"$time": value.isoformat(timespec="microseconds")}
    if isinstance(value, timedelta):
        microseconds = value.days * 86_400_000_000 + value.seconds * 1_000_000 + value.microseconds
        return {"$timedeltaMicroseconds": microseconds}
    if isinstance(value, (bytes, bytearray, memoryview)):
        return {"$binary": base64.b64encode(bytes(value)).decode("ascii")}
    raise TypeError(f"Unsupported MySQL snapshot value type: {type(value).__name__}")


def decode_value(value: Any) -> Any:
    if not isinstance(value, dict):
        return value
    if set(value) == {"$decimal"}:
        return Decimal(str(value["$decimal"]))
    if set(value) == {"$datetime"}:
        return datetime.fromisoformat(str(value["$datetime"]))
    if set(value) == {"$date"}:
        return date.fromisoformat(str(value["$date"]))
    if set(value) == {"$time"}:
        return datetime_time.fromisoformat(str(value["$time"]))
    if set(value) == {"$timedeltaMicroseconds"}:
        return timedelta(microseconds=int(value["$timedeltaMicroseconds"]))
    if set(value) == {"$binary"}:
        return base64.b64decode(str(value["$binary"]), validate=True)
    raise ValueError(f"Unknown tagged snapshot value: {sorted(value)}")


def encode_row(row: Mapping[str, Any]) -> bytes:
    payload = {key: encode_value(value) for key, value in row.items()}
    return (json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n").encode(
        "utf-8"
    )


def decode_row(line: bytes) -> dict[str, Any]:
    payload = json.loads(line)
    if not isinstance(payload, dict):
        raise ValueError("Snapshot row must be a JSON object")
    return {str(key): decode_value(value) for key, value in payload.items()}


def load_yaml(path: Path) -> dict[str, Any]:
    if not path.is_file():
        raise FileNotFoundError(f"Configuration file does not exist: {path}")
    payload = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    if not isinstance(payload, dict):
        raise ValueError(f"Configuration file must contain a mapping: {path}")
    return payload


def load_mysql_settings(path: Path) -> dict[str, Any]:
    payload = load_yaml(path)
    mysql = payload.get("database", {}).get("mysql", {})
    if not isinstance(mysql, dict):
        raise ValueError(f"MySQL configuration is missing: {path}")
    required = ("host", "port", "database", "username", "password")
    missing = [key for key in required if mysql.get(key) in (None, "")]
    if missing:
        raise ValueError(f"MySQL configuration is missing required fields: {', '.join(missing)}")
    return mysql


def connect_mysql(settings: Mapping[str, Any], *, host_override: str | None = None) -> pymysql.Connection:
    return pymysql.connect(
        host=host_override or str(settings["host"]),
        port=int(settings["port"]),
        user=str(settings["username"]),
        password=str(settings["password"]),
        database=str(settings["database"]),
        charset=str(settings.get("charset") or "utf8mb4"),
        connect_timeout=8,
        read_timeout=60,
        write_timeout=15,
        autocommit=False,
        cursorclass=pymysql.cursors.DictCursor,
    )


def list_base_tables(connection: pymysql.Connection) -> list[str]:
    with connection.cursor() as cursor:
        cursor.execute(
            """
            SELECT TABLE_NAME
            FROM information_schema.TABLES
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'
            ORDER BY TABLE_NAME
            """
        )
        return [str(row["TABLE_NAME"]) for row in cursor.fetchall()]


def primary_key_columns(connection: pymysql.Connection, table_name: str) -> list[str]:
    with connection.cursor() as cursor:
        cursor.execute(
            """
            SELECT COLUMN_NAME
            FROM information_schema.KEY_COLUMN_USAGE
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME = %s
              AND CONSTRAINT_NAME = 'PRIMARY'
            ORDER BY ORDINAL_POSITION
            """,
            (table_name,),
        )
        return [str(row["COLUMN_NAME"]) for row in cursor.fetchall()]


def write_mysql_snapshot(connection: pymysql.Connection, target: BinaryIO, *, source_name: str) -> dict[str, Any]:
    with connection.cursor() as cursor:
        cursor.execute("SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        cursor.execute("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY")
        cursor.execute("SELECT VERSION() AS version")
        server_version = str(cursor.fetchone()["version"])

    table_names = list_base_tables(connection)
    if len(table_names) != EXPECTED_TOS_TABLE_COUNT:
        raise RuntimeError(f"Expected {EXPECTED_TOS_TABLE_COUNT} TOS tables, found {len(table_names)}")

    manifest: dict[str, Any] = {
        "formatVersion": SNAPSHOT_FORMAT_VERSION,
        "source": source_name,
        "database": "tos",
        "serverVersion": server_version,
        "exportedAt": datetime.now(timezone.utc).isoformat(),
        "tables": [],
    }
    try:
        with zipfile.ZipFile(target, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6, allowZip64=True) as archive:
            for table_name in table_names:
                assert_safe_identifier(table_name, label="Source table")
                with connection.cursor() as cursor:
                    cursor.execute(f"SHOW CREATE TABLE {quote_identifier(table_name)}")
                    create_row = cursor.fetchone()
                    create_sql = str(create_row.get("Create Table") or create_row.get("CREATE TABLE"))
                primary_key = primary_key_columns(connection, table_name)
                if not primary_key:
                    raise RuntimeError(f"Table {table_name} has no primary key")
                archive.writestr(f"schema/{table_name}.sql", create_sql.encode("utf-8"))
                content_hash = hashlib.sha256()
                row_count = 0
                order_by = ", ".join(quote_identifier(column) for column in primary_key)
                query = f"SELECT * FROM {quote_identifier(table_name)} ORDER BY {order_by}"
                with connection.cursor(pymysql.cursors.SSDictCursor) as cursor:
                    cursor.execute(query)
                    with archive.open(f"data/{table_name}.jsonl", "w", force_zip64=True) as entry:
                        for row in cursor:
                            encoded = encode_row(row)
                            entry.write(encoded)
                            content_hash.update(encoded)
                            row_count += 1
                manifest["tables"].append(
                    {
                        "name": table_name,
                        "primaryKey": primary_key,
                        "rowCount": row_count,
                        "contentSha256": content_hash.hexdigest(),
                    }
                )
            archive.writestr(
                "manifest.json",
                json.dumps(manifest, ensure_ascii=False, sort_keys=True, indent=2).encode("utf-8"),
            )
    finally:
        connection.rollback()
    return manifest


def snapshot_output_path(source_name: str, *, exported_at: str | None = None) -> Path:
    timestamp = exported_at or utc_timestamp()
    directory = MIGRATION_ROOT / source_name / timestamp
    directory.mkdir(parents=True, exist_ok=False)
    return directory / "tos-snapshot.zip"


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        while chunk := source.read(READ_CHUNK_SIZE):
            digest.update(chunk)
    return digest.hexdigest()


def validate_snapshot(path: Path, *, expected_source: str | None = None) -> dict[str, Any]:
    with zipfile.ZipFile(path, "r") as archive:
        bad_entry = archive.testzip()
        if bad_entry is not None:
            raise ValueError(f"Snapshot ZIP CRC check failed: {bad_entry}")
        manifest = json.loads(archive.read("manifest.json"))
        if manifest.get("formatVersion") != SNAPSHOT_FORMAT_VERSION:
            raise ValueError("Unsupported snapshot format version")
        if manifest.get("database") != "tos":
            raise ValueError("Snapshot database must be tos")
        if expected_source is not None and manifest.get("source") != expected_source:
            raise ValueError("Snapshot source does not match the requested source")
        tables = manifest.get("tables")
        if not isinstance(tables, list) or len(tables) != EXPECTED_TOS_TABLE_COUNT:
            raise ValueError(f"Snapshot must contain {EXPECTED_TOS_TABLE_COUNT} tables")
        seen: set[str] = set()
        for table in tables:
            if not isinstance(table, dict):
                raise ValueError("Invalid snapshot table manifest")
            name = assert_safe_identifier(str(table.get("name") or ""), label="Snapshot table")
            if name in seen:
                raise ValueError(f"Duplicate snapshot table: {name}")
            seen.add(name)
            expected_hash = str(table.get("contentSha256") or "")
            expected_count = int(table.get("rowCount"))
            digest = hashlib.sha256()
            count = 0
            with archive.open(f"data/{name}.jsonl", "r") as entry:
                for line in entry:
                    decode_row(line)
                    digest.update(line)
                    count += 1
            if count != expected_count:
                raise ValueError(f"Snapshot row count mismatch for {name}: {count} != {expected_count}")
            if digest.hexdigest() != expected_hash:
                raise ValueError(f"Snapshot hash mismatch for {name}")
            archive.getinfo(f"schema/{name}.sql")
        return manifest


def write_snapshot_sidecar(path: Path, manifest: Mapping[str, Any]) -> None:
    digest = sha256_file(path)
    sidecar = {
        "snapshot": path.name,
        "snapshotSha256": digest,
        "source": manifest["source"],
        "exportedAt": manifest["exportedAt"],
        "tableCount": len(manifest["tables"]),
        "rowCount": sum(int(table["rowCount"]) for table in manifest["tables"]),
    }
    path.with_name("snapshot-summary.json").write_text(
        json.dumps(sidecar, ensure_ascii=False, sort_keys=True, indent=2) + "\n",
        encoding="utf-8",
    )
    path.with_name("tos-snapshot.zip.sha256").write_text(f"{digest}  {path.name}\n", encoding="ascii")


def export_direct_mysql(source: SourceProfile, target: Path) -> dict[str, Any]:
    settings = load_mysql_settings(DEFAULT_TOS_SOURCE_CONFIG)
    if str(settings["database"]) != "tos":
        raise RuntimeError("Direct source configuration must point to the tos database")
    if str(settings["host"]) != source.host:
        raise RuntimeError(f"Direct source configuration must point to {source.host}")
    if str(settings["username"]).lower() == "root":
        raise RuntimeError("Direct source configuration must not use the MySQL root account")
    connection = connect_mysql(settings)
    try:
        with target.open("wb") as output:
            return write_mysql_snapshot(connection, output, source_name=source.code)
    finally:
        connection.close()


def connect_ssh(source: SourceProfile) -> paramiko.SSHClient:
    if not source.ssh_username or not source.ssh_password_environment:
        raise RuntimeError(f"SSH profile is incomplete: {source.code}")
    client = paramiko.SSHClient()
    client.load_system_host_keys()
    client.set_missing_host_key_policy(paramiko.RejectPolicy())
    client.connect(
        source.host,
        username=source.ssh_username,
        password=require_environment(source.ssh_password_environment),
        look_for_keys=False,
        allow_agent=False,
        timeout=10,
        banner_timeout=10,
        auth_timeout=10,
    )
    return client


def run_remote_bytes(
    client: paramiko.SSHClient,
    command: str,
    *,
    stdin_payload: bytes = b"",
    timeout: int = 60,
) -> bytes:
    stdin, stdout, stderr = client.exec_command(command, timeout=timeout)
    if stdin_payload:
        stdin.write(stdin_payload)
        stdin.flush()
    stdin.channel.shutdown_write()
    output = stdout.read()
    error = stderr.read().decode("utf-8", errors="replace")
    status = stdout.channel.recv_exit_status()
    if status != 0:
        raise RuntimeError(f"Remote command failed with exit code {status}: {error[:1000]}")
    return output


def run_remote_sudo_bytes(
    client: paramiko.SSHClient,
    password: str,
    command: str,
    *,
    timeout: int = 60,
) -> bytes:
    wrapped = f"sudo -S -p '' sh -lc {shlex.quote(command)}"
    return run_remote_bytes(client, wrapped, stdin_payload=(password + "\n").encode("utf-8"), timeout=timeout)


def remote_backend_python_command(
    source: SourceProfile,
    script: str,
    *,
    bucket: str | None = None,
) -> str:
    encoded = base64.b64encode(script.encode("utf-8")).decode("ascii")
    launcher = f"import base64;exec(base64.b64decode('{encoded}'))"
    bucket_environment = ""
    if bucket is not None:
        if not SAFE_BUCKET.fullmatch(bucket):
            raise ValueError(f"Invalid MinIO bucket name: {bucket}")
        bucket_environment = f"-e TOS_MIGRATION_BUCKET={shlex.quote(bucket)} "
    return (
        f"docker exec -e TOS_MIGRATION_SOURCE_NAME={source.code} -e PYTHONUNBUFFERED=1 "
        f"{bucket_environment}"
        f"{shlex.quote(source.backend_container)} python -u -c {shlex.quote(launcher)}"
    )


def run_remote_backend_python(source: SourceProfile, script: str, *, timeout: int = 300) -> bytes:
    if not source.ssh_password_environment:
        raise RuntimeError(f"SSH password profile is missing: {source.code}")
    password = require_environment(source.ssh_password_environment)
    command = remote_backend_python_command(source, script)
    client = connect_ssh(source)
    try:
        try:
            return run_remote_bytes(client, command, timeout=timeout)
        except RuntimeError as exc:
            if "permission denied" not in str(exc).lower():
                raise
            return run_remote_sudo_bytes(client, password, command, timeout=timeout)
    finally:
        client.close()


def stream_remote_backend_python(
    source: SourceProfile,
    script: str,
    target: BinaryIO,
    *,
    bucket: str | None = None,
) -> None:
    if not source.ssh_password_environment:
        raise RuntimeError(f"SSH password profile is missing: {source.code}")
    password = require_environment(source.ssh_password_environment)
    command = remote_backend_python_command(source, script, bucket=bucket)
    client = connect_ssh(source)
    try:
        try:
            run_remote_bytes(client, "docker ps --format '{{.Names}}'", timeout=30)
            stdin_payload = b""
            effective_command = command
        except RuntimeError as exc:
            if "permission denied" not in str(exc).lower():
                raise
            effective_command = f"sudo -S -p '' sh -lc {shlex.quote(command)}"
            stdin_payload = (password + "\n").encode("utf-8")
        stream_remote_command(
            client,
            effective_command,
            stdin_payload=stdin_payload,
            target=target,
        )
    finally:
        client.close()


def source_credential_fernet(source_name: str) -> Fernet:
    source = SOURCE_PROFILES[source_name]
    password_name = source.ssh_password_environment
    if not password_name:
        raise RuntimeError(f"Source does not have an SSH credential profile: {source_name}")
    password = require_environment(password_name)
    script = (
        "import sys;"
        "from utils.credential_crypto import _resolve_credential_key;"
        "k=_resolve_credential_key();"
        "sys.stdout.buffer.write(k if isinstance(k,bytes) else str(k).encode('utf-8'))"
    )
    command = (
        f"docker exec {shlex.quote(source.backend_container)} "
        f"python -c {shlex.quote(script)}"
    )
    client = connect_ssh(source)
    try:
        try:
            key = run_remote_bytes(client, command)
        except RuntimeError as exc:
            if "permission denied" not in str(exc).lower():
                raise
            key = run_remote_sudo_bytes(client, password, command)
    finally:
        client.close()
    key = key.strip()
    try:
        return Fernet(key)
    except (TypeError, ValueError) as exc:
        raise RuntimeError(f"Source credential key is invalid: {source_name}") from exc


def local_credential_fernet() -> Fernet:
    if not LOCAL_CREDENTIAL_KEY.is_file():
        raise FileNotFoundError(f"Local credential key does not exist: {LOCAL_CREDENTIAL_KEY}")
    key = LOCAL_CREDENTIAL_KEY.read_bytes().strip()
    try:
        return Fernet(key)
    except (TypeError, ValueError) as exc:
        raise RuntimeError("Local credential key is invalid") from exc


def reencrypt_credential(
    ciphertext: Any,
    source: Fernet,
    target: Fernet,
    *,
    allow_unreadable: bool = False,
) -> str:
    token = str(ciphertext or "").encode("ascii")
    try:
        plaintext = source.decrypt(token)
    except (InvalidToken, UnicodeEncodeError) as exc:
        if allow_unreadable:
            return token.decode("ascii")
        raise RuntimeError("A source automation credential could not be decrypted") from exc
    return target.encrypt(plaintext).decode("ascii")


def stream_remote_command(
    client: paramiko.SSHClient,
    command: str,
    *,
    stdin_payload: bytes,
    target: BinaryIO,
) -> None:
    transport = client.get_transport()
    if transport is None or not transport.is_active():
        raise RuntimeError("SSH transport is not active")
    channel = transport.open_session(timeout=10)
    channel.exec_command(command)
    channel.sendall(stdin_payload)
    channel.shutdown_write()
    stderr = bytearray()
    exit_observed_at: float | None = None
    while True:
        made_progress = False
        if channel.recv_ready():
            chunk = channel.recv(READ_CHUNK_SIZE)
            if chunk:
                target.write(chunk)
                made_progress = True
        if channel.recv_stderr_ready():
            chunk = channel.recv_stderr(65536)
            if chunk:
                if len(stderr) < 1024 * 1024:
                    stderr.extend(chunk[: 1024 * 1024 - len(stderr)])
                made_progress = True
        if channel.exit_status_ready():
            if exit_observed_at is None:
                exit_observed_at = time.monotonic()
            if (
                time.monotonic() - exit_observed_at >= 5.0
                and not channel.recv_ready()
                and not channel.recv_stderr_ready()
            ):
                break
        if not made_progress:
            time.sleep(0.02)
    status = channel.recv_exit_status()
    channel.close()
    if status != 0:
        message = stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"Remote export failed with exit code {status}: {message[:2000]}")


def export_ssh_container_mysql(source: SourceProfile, target: Path) -> dict[str, Any]:
    command = (
        f"docker exec -e TOS_MIGRATION_SOURCE_NAME={source.code} -e PYTHONUNBUFFERED=1 "
        f"-i {source.backend_container} python -u -"
    )
    client = connect_ssh(source)
    try:
        with target.open("wb") as output:
            stream_remote_command(
                client,
                command,
                stdin_payload=REMOTE_MYSQL_EXPORTER_SOURCE.encode("utf-8"),
                target=output,
            )
    finally:
        client.close()
    return validate_snapshot(target, expected_source=source.code)


def export_tos(source_name: str) -> Path:
    source = SOURCE_PROFILES[source_name]
    target = snapshot_output_path(source.code)
    partial = target.with_suffix(".zip.partial")
    try:
        if source.mode == "direct":
            manifest = export_direct_mysql(source, partial)
        elif source.mode == "ssh-container":
            manifest = export_ssh_container_mysql(source, partial)
        else:
            raise RuntimeError(f"Unsupported source mode: {source.mode}")
        validated = validate_snapshot(partial, expected_source=source.code)
        if validated != manifest:
            raise RuntimeError("Snapshot manifest changed between export and validation")
        partial.replace(target)
        write_snapshot_sidecar(target, validated)
        return target
    except Exception:
        partial.unlink(missing_ok=True)
        raise


def export_cloudreve() -> Path:
    source = SOURCE_PROFILES["beijing"]
    client = connect_ssh(source)
    timestamp = utc_timestamp()
    directory = MIGRATION_ROOT / "beijing" / timestamp
    directory.mkdir(parents=True, exist_ok=False)
    target = directory / "cloudreve.db"
    partial = target.with_suffix(".db.partial")
    remote_temp = f"/tmp/tos-cloudreve-migration-{uuid.uuid4().hex}.db"
    source_path = "/home/tosadmin/cloudreve-deploy/data/cloudreve.db"
    backup_script = (
        "import sqlite3;"
        f"s=sqlite3.connect('file:{source_path}?mode=ro',uri=True);"
        f"d=sqlite3.connect('{remote_temp}');"
        "s.backup(d);d.close();s.close()"
    )
    try:
        _, stdout, stderr = client.exec_command(
            f"python3 -c {json.dumps(backup_script)} && chmod 600 {remote_temp}", timeout=60
        )
        status = stdout.channel.recv_exit_status()
        error = stderr.read().decode("utf-8", errors="replace").strip()
        if status != 0:
            raise RuntimeError(f"Cloudreve SQLite backup failed: {error[:2000]}")
        with client.open_sftp() as sftp:
            sftp.get(remote_temp, str(partial))
        partial.replace(target)
    finally:
        try:
            client.exec_command(f"rm -f {remote_temp}", timeout=10)[1].channel.recv_exit_status()
        finally:
            client.close()
        partial.unlink(missing_ok=True)

    connection = sqlite3.connect(f"file:{target.as_posix()}?mode=ro", uri=True)
    try:
        integrity = str(connection.execute("PRAGMA integrity_check").fetchone()[0])
        if integrity.lower() != "ok":
            raise RuntimeError(f"Cloudreve SQLite integrity check failed: {integrity}")
        foreign_key_errors = list(connection.execute("PRAGMA foreign_key_check"))
        if foreign_key_errors:
            raise RuntimeError(f"Cloudreve SQLite has {len(foreign_key_errors)} foreign key errors")
        table_names = [
            str(row[0])
            for row in connection.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
            )
        ]
        counts = {
            name: int(connection.execute(f'SELECT COUNT(*) FROM "{name}"').fetchone()[0])
            for name in table_names
        }
        versions = [
            str(row[0])
            for row in connection.execute("SELECT name FROM settings WHERE name LIKE 'db_version_%' ORDER BY name")
        ]
    finally:
        connection.close()
    manifest = {
        "source": "beijing",
        "database": "cloudreve",
        "exportedAt": datetime.now(timezone.utc).isoformat(),
        "sha256": sha256_file(target),
        "sizeBytes": target.stat().st_size,
        "tableCount": len(counts),
        "rowCounts": counts,
        "versionMarkers": versions,
        "integrityCheck": "ok",
        "foreignKeyErrors": 0,
    }
    target.with_name("cloudreve-manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, sort_keys=True, indent=2) + "\n",
        encoding="utf-8",
    )
    target.with_name("cloudreve.db.sha256").write_text(
        f"{manifest['sha256']}  {target.name}\n", encoding="ascii"
    )
    return target


def validate_cloudreve_database(path: Path) -> dict[str, Any]:
    path = path.resolve()
    connection = sqlite3.connect(f"file:{path.as_posix()}?mode=ro", uri=True)
    try:
        integrity = str(connection.execute("PRAGMA integrity_check").fetchone()[0])
        foreign_key_errors = list(connection.execute("PRAGMA foreign_key_check"))
        table_names = [
            str(row[0])
            for row in connection.execute(
                "SELECT name FROM sqlite_master "
                "WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
            )
        ]
        counts = {
            name: int(connection.execute(f'SELECT COUNT(*) FROM "{name}"').fetchone()[0])
            for name in table_names
        }
        versions = [
            str(row[0])
            for row in connection.execute(
                "SELECT name FROM settings WHERE name LIKE 'db_version_%' ORDER BY name"
            )
        ]
    finally:
        connection.close()
    if integrity.lower() != "ok":
        raise RuntimeError(f"Cloudreve SQLite integrity check failed: {integrity}")
    if foreign_key_errors:
        raise RuntimeError(f"Cloudreve SQLite has {len(foreign_key_errors)} foreign key errors")
    return {
        "path": str(path),
        "sha256": sha256_file(path),
        "sizeBytes": path.stat().st_size,
        "tableCount": len(counts),
        "rowCounts": counts,
        "versionMarkers": versions,
        "integrityCheck": "ok",
        "foreignKeyErrors": 0,
    }


def inventory_remote_objects(source_name: str) -> dict[str, Any]:
    source = SOURCE_PROFILES[source_name]
    payload = json.loads(run_remote_backend_python(source, REMOTE_OBJECT_INVENTORY_SOURCE).decode("utf-8"))
    buckets = payload.get("buckets")
    if not isinstance(buckets, list):
        raise RuntimeError("Remote object inventory response is invalid")
    normalized = []
    for bucket in buckets:
        if not isinstance(bucket, dict):
            raise RuntimeError("Remote object inventory bucket is invalid")
        normalized.append(
            {
                "name": str(bucket["name"]),
                "objectCount": int(bucket["objectCount"]),
                "sizeBytes": int(bucket["sizeBytes"]),
            }
        )
    return {
        "source": source_name,
        "bucketCount": len(normalized),
        "objectCount": sum(item["objectCount"] for item in normalized),
        "sizeBytes": sum(item["sizeBytes"] for item in normalized),
        "buckets": normalized,
    }


def probe_remote_objects(source_name: str) -> dict[str, Any]:
    source = SOURCE_PROFILES[source_name]
    payload = json.loads(
        run_remote_backend_python(source, REMOTE_OBJECT_PROBE_SOURCE, timeout=60).decode("utf-8")
    )
    return {
        "source": source_name,
        "bucket": str(payload["bucket"]),
        "objectName": str(payload["objectName"]),
        "sizeBytes": int(payload["sizeBytes"]),
        "statSeconds": float(payload["statSeconds"]),
        "openSeconds": float(payload["openSeconds"]),
        "readSeconds": float(payload["readSeconds"]),
        "firstByteRead": int(payload["firstByteRead"]),
    }


def validate_object_snapshot(path: Path, *, expected_source: str | None = None) -> dict[str, Any]:
    with zipfile.ZipFile(path, "r") as archive:
        bad_entry = archive.testzip()
        if bad_entry is not None:
            raise RuntimeError(f"Object snapshot ZIP CRC check failed: {bad_entry}")
        manifest = json.loads(archive.read("manifest.json"))
        if manifest.get("formatVersion") != 1:
            raise RuntimeError("Unsupported object snapshot format")
        if expected_source is not None and manifest.get("source") != expected_source:
            raise RuntimeError("Object snapshot source mismatch")
        objects = manifest.get("objects")
        if not isinstance(objects, list):
            raise RuntimeError("Object snapshot manifest is invalid")
        entries: set[str] = set()
        total_size = 0
        for item in objects:
            if not isinstance(item, dict):
                raise RuntimeError("Object snapshot item is invalid")
            entry_name = str(item.get("archiveEntry") or "")
            if not entry_name.startswith("objects/") or entry_name in entries:
                raise RuntimeError("Object snapshot archive entry is invalid or duplicated")
            entries.add(entry_name)
            digest = hashlib.sha256()
            size = 0
            with archive.open(entry_name, "r") as source:
                while chunk := source.read(READ_CHUNK_SIZE):
                    digest.update(chunk)
                    size += len(chunk)
            if size != int(item["sizeBytes"]):
                raise RuntimeError(f"Object snapshot size mismatch: {entry_name}")
            if digest.hexdigest() != str(item["sha256"]):
                raise RuntimeError(f"Object snapshot hash mismatch: {entry_name}")
            total_size += size
        expected_entries = entries | {"manifest.json"}
        actual_entries = set(archive.namelist())
        if actual_entries != expected_entries:
            raise RuntimeError("Object snapshot contains unexpected or missing archive entries")
        return {
            "source": str(manifest["source"]),
            "exportedAt": str(manifest["exportedAt"]),
            "objectCount": len(objects),
            "sizeBytes": total_size,
            "buckets": sorted({str(item["bucket"]) for item in objects}),
            "objects": objects,
        }


def export_remote_objects(source_name: str, bucket: str | None = None) -> Path:
    source = SOURCE_PROFILES[source_name]
    if bucket is not None and not SAFE_BUCKET.fullmatch(bucket):
        raise ValueError(f"Invalid MinIO bucket name: {bucket}")
    timestamp = utc_timestamp()
    directory = MIGRATION_ROOT / source_name / "objects" / (bucket or "all") / timestamp
    directory.mkdir(parents=True, exist_ok=False)
    target = directory / "object-storage.zip"
    partial = target.with_suffix(".zip.partial")
    try:
        with partial.open("wb") as output:
            stream_remote_backend_python(
                source,
                REMOTE_OBJECT_EXPORTER_SOURCE,
                output,
                bucket=bucket,
            )
        manifest = validate_object_snapshot(partial, expected_source=source_name)
        if bucket is not None and manifest["buckets"] != [bucket]:
            raise RuntimeError("Object snapshot does not contain exactly the requested bucket")
        partial.replace(target)
        summary = {
            "snapshot": target.name,
            "snapshotSha256": sha256_file(target),
            "source": source_name,
            "exportedAt": manifest["exportedAt"],
            "objectCount": manifest["objectCount"],
            "sizeBytes": manifest["sizeBytes"],
            "buckets": manifest["buckets"],
        }
        target.with_name("object-storage-summary.json").write_text(
            json.dumps(summary, ensure_ascii=False, sort_keys=True, indent=2) + "\n",
            encoding="utf-8",
        )
        target.with_name("object-storage.zip.sha256").write_text(
            f"{summary['snapshotSha256']}  {target.name}\n", encoding="ascii"
        )
        return target
    except Exception:
        partial.unlink(missing_ok=True)
        raise


def docker_mysql_root_settings() -> dict[str, Any]:
    inspect = subprocess.run(
        ["docker", "inspect", LOCAL_MYSQL_CONTAINER],
        check=True,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    payload = json.loads(inspect.stdout)
    if not isinstance(payload, list) or len(payload) != 1:
        raise RuntimeError("Unexpected Docker inspect result for local MySQL")
    container = payload[0]
    if container.get("State", {}).get("Running") is not True:
        raise RuntimeError("Local MySQL container is not running")
    environment = container.get("Config", {}).get("Env", [])
    environment_map = {
        str(item).split("=", 1)[0]: str(item).split("=", 1)[1]
        for item in environment
        if isinstance(item, str) and "=" in item
    }
    password = environment_map.get("MYSQL_ROOT_PASSWORD")
    if not password:
        raise RuntimeError("Local MySQL root password is not configured in the managed container")
    ports = container.get("NetworkSettings", {}).get("Ports", {}).get("3306/tcp", [])
    if not any(binding.get("HostIp") == "127.0.0.1" and binding.get("HostPort") == "3307" for binding in ports):
        raise RuntimeError("Local MySQL must be published only on 127.0.0.1:3307")
    return {
        "host": "127.0.0.1",
        "port": 3307,
        "database": "mysql",
        "username": "root",
        "password": password,
        "charset": "utf8mb4",
    }


def iter_snapshot_rows(archive: zipfile.ZipFile, table_name: str) -> Iterator[dict[str, Any]]:
    with archive.open(f"data/{table_name}.jsonl", "r") as entry:
        for line in entry:
            yield decode_row(line)


def restore_snapshot_to_stage(path: Path, stage_schema: str | None = None) -> str:
    manifest = validate_snapshot(path)
    source = assert_safe_identifier(str(manifest["source"]), label="Snapshot source")
    if stage_schema is None:
        exported_at = re.sub(r"[^0-9]", "", str(manifest["exportedAt"]))[:14]
        stage_schema = f"tos_snapshot_{source}_{exported_at}"
    stage_schema = assert_safe_identifier(stage_schema, label="Stage schema")
    if not stage_schema.startswith(f"tos_snapshot_{source}_"):
        raise ValueError(f"Stage schema must start with tos_snapshot_{source}_")

    root_settings = docker_mysql_root_settings()
    connection = connect_mysql(root_settings)
    try:
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT COUNT(*) AS n FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = %s",
                (stage_schema,),
            )
            if int(cursor.fetchone()["n"]) != 0:
                raise RuntimeError(f"Stage schema already exists; refusing to overwrite: {stage_schema}")
            cursor.execute(
                f"CREATE DATABASE {quote_identifier(stage_schema)} "
                "DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
            )
            cursor.execute(f"USE {quote_identifier(stage_schema)}")
        connection.commit()

        with zipfile.ZipFile(path, "r") as archive:
            for table in manifest["tables"]:
                table_name = assert_safe_identifier(str(table["name"]), label="Snapshot table")
                create_sql = archive.read(f"schema/{table_name}.sql").decode("utf-8")
                with connection.cursor() as cursor:
                    cursor.execute(create_sql)
                connection.commit()

                batch: list[dict[str, Any]] = []
                columns: list[str] | None = None
                inserted = 0
                for row in iter_snapshot_rows(archive, table_name):
                    if columns is None:
                        columns = list(row)
                    elif list(row) != columns:
                        raise ValueError(f"Column order changed inside snapshot table: {table_name}")
                    batch.append(row)
                    if len(batch) >= MYSQL_BATCH_SIZE:
                        inserted += insert_batch(connection, table_name, columns, batch)
                        batch.clear()
                if batch and columns is not None:
                    inserted += insert_batch(connection, table_name, columns, batch)
                connection.commit()
                if inserted != int(table["rowCount"]):
                    raise RuntimeError(
                        f"Stage insert count mismatch for {table_name}: {inserted} != {table['rowCount']}"
                    )
        verify_stage_snapshot(connection, stage_schema, manifest)
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()
    stage_manifest = path.with_name("stage-restore.json")
    stage_manifest.write_text(
        json.dumps(
            {
                "snapshot": str(path),
                "snapshotSha256": sha256_file(path),
                "stageSchema": stage_schema,
                "restoredAt": datetime.now(timezone.utc).isoformat(),
                "verified": True,
            },
            ensure_ascii=False,
            sort_keys=True,
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    return stage_schema


def insert_batch(
    connection: pymysql.Connection,
    table_name: str,
    columns: Sequence[str],
    rows: Sequence[Mapping[str, Any]],
) -> int:
    quoted_columns = ", ".join(quote_identifier(column) for column in columns)
    placeholders = ", ".join(["%s"] * len(columns))
    query = f"INSERT INTO {quote_identifier(table_name)} ({quoted_columns}) VALUES ({placeholders})"
    values = [tuple(row[column] for column in columns) for row in rows]
    with connection.cursor() as cursor:
        return int(cursor.executemany(query, values))


def verify_stage_snapshot(
    connection: pymysql.Connection,
    stage_schema: str,
    manifest: Mapping[str, Any],
) -> None:
    with connection.cursor() as cursor:
        cursor.execute(f"USE {quote_identifier(stage_schema)}")
    for table in manifest["tables"]:
        table_name = assert_safe_identifier(str(table["name"]), label="Stage table")
        primary_key = [assert_safe_identifier(str(value), label="Primary key") for value in table["primaryKey"]]
        order_by = ", ".join(quote_identifier(column) for column in primary_key)
        digest = hashlib.sha256()
        count = 0
        with connection.cursor(pymysql.cursors.SSDictCursor) as cursor:
            cursor.execute(f"SELECT * FROM {quote_identifier(table_name)} ORDER BY {order_by}")
            for row in cursor:
                digest.update(encode_row(row))
                count += 1
        if count != int(table["rowCount"]):
            raise RuntimeError(f"Stage row count mismatch for {table_name}")
        if digest.hexdigest() != str(table["contentSha256"]):
            raise RuntimeError(f"Stage content hash mismatch for {table_name}")


def table_columns(
    connection: pymysql.Connection,
    schema_name: str,
    table_name: str,
) -> tuple[list[str], set[str]]:
    with connection.cursor() as cursor:
        cursor.execute(
            """
            SELECT COLUMN_NAME, EXTRA
            FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = %s AND TABLE_NAME = %s
            ORDER BY ORDINAL_POSITION
            """,
            (schema_name, table_name),
        )
        rows = list(cursor.fetchall())
    if not rows:
        raise RuntimeError(f"Target table does not exist: {schema_name}.{table_name}")
    columns = [str(row["COLUMN_NAME"]) for row in rows]
    automatic = {
        str(row["COLUMN_NAME"])
        for row in rows
        if "auto_increment" in str(row.get("EXTRA") or "").lower()
    }
    return columns, automatic


def row_key(table_name: str, row: Mapping[str, Any]) -> tuple[Any, ...]:
    columns = NATURAL_KEYS[table_name]
    values: list[Any] = []
    for column in columns:
        value = row.get(column)
        if table_name == "tos_activity_files" and column in {"object_key", "file_name"} and value is not None:
            value = str(value)[:191]
        values.append(value)
    return tuple(values)


def key_payload(table_name: str, key: Sequence[Any]) -> dict[str, Any]:
    return {
        column: encode_value(value)
        for column, value in zip(NATURAL_KEYS[table_name], key, strict=True)
    }


def comparable_fingerprint(row: Mapping[str, Any], *, excluded: Iterable[str] = ()) -> str:
    excluded_set = set(excluded)
    payload = {key: value for key, value in row.items() if key not in excluded_set}
    return hashlib.sha256(encode_row(payload)).hexdigest()


def select_candidate_row(
    connection: pymysql.Connection,
    schema_name: str,
    table_name: str,
    key: Sequence[Any],
) -> dict[str, Any] | None:
    predicates: list[str] = []
    values: list[Any] = []
    for column, value in zip(NATURAL_KEYS[table_name], key, strict=True):
        expression = quote_identifier(column)
        if table_name == "tos_activity_files" and column in {"object_key", "file_name"}:
            expression = f"LEFT({expression}, 191)"
        predicates.append(f"{expression} <=> %s")
        values.append(value)
    query = (
        f"SELECT * FROM {quote_identifier(schema_name)}.{quote_identifier(table_name)} "
        f"WHERE {' AND '.join(predicates)} LIMIT 2"
    )
    with connection.cursor() as cursor:
        cursor.execute(query, tuple(values))
        rows = list(cursor.fetchall())
    if len(rows) > 1:
        raise RuntimeError(f"Natural key is not unique in {schema_name}.{table_name}")
    return dict(rows[0]) if rows else None


def insert_candidate_row(
    connection: pymysql.Connection,
    schema_name: str,
    table_name: str,
    row: Mapping[str, Any],
    automatic_columns: set[str],
) -> None:
    columns = [column for column in row if column not in automatic_columns]
    quoted = ", ".join(quote_identifier(column) for column in columns)
    placeholders = ", ".join(["%s"] * len(columns))
    query = (
        f"INSERT INTO {quote_identifier(schema_name)}.{quote_identifier(table_name)} "
        f"({quoted}) VALUES ({placeholders})"
    )
    with connection.cursor() as cursor:
        cursor.execute(query, tuple(row[column] for column in columns))


def update_candidate_row(
    connection: pymysql.Connection,
    schema_name: str,
    table_name: str,
    key: Sequence[Any],
    row: Mapping[str, Any],
    automatic_columns: set[str],
) -> None:
    key_columns = set(NATURAL_KEYS[table_name])
    columns = [column for column in row if column not in automatic_columns and column not in key_columns]
    assignments = ", ".join(f"{quote_identifier(column)} = %s" for column in columns)
    predicates: list[str] = []
    key_values: list[Any] = []
    for column, value in zip(NATURAL_KEYS[table_name], key, strict=True):
        expression = quote_identifier(column)
        if table_name == "tos_activity_files" and column in {"object_key", "file_name"}:
            expression = f"LEFT({expression}, 191)"
        predicates.append(f"{expression} <=> %s")
        key_values.append(value)
    query = (
        f"UPDATE {quote_identifier(schema_name)}.{quote_identifier(table_name)} SET {assignments} "
        f"WHERE {' AND '.join(predicates)}"
    )
    with connection.cursor() as cursor:
        changed = cursor.execute(query, tuple(row[column] for column in columns) + tuple(key_values))
    if changed not in (0, 1):
        raise RuntimeError(f"Unexpected update count for {table_name}: {changed}")


def migration_identity(connection: pymysql.Connection) -> tuple[str, str, str]:
    with connection.cursor() as cursor:
        cursor.execute(
            """
            SELECT t.tenant_id, u.user_id, u.username
            FROM tos_identity.iam_tenant t
            JOIN tos_identity.iam_user u ON u.tenant_id = t.tenant_id
            JOIN tos_identity.iam_user_role ur ON ur.user_id = u.user_id
            JOIN tos_identity.iam_role r ON r.role_id = ur.role_id
            WHERE t.tenant_code = 'HEADQUARTERS'
              AND t.enabled = 1
              AND u.enabled = 1
              AND u.user_status = 'ACTIVE'
              AND r.role_code = 'PLATFORM_ADMIN'
            ORDER BY u.created_at, u.user_id
            LIMIT 2
            """
        )
        rows = list(cursor.fetchall())
    if len(rows) != 1:
        raise RuntimeError("Exactly one enabled local platform administrator is required for legacy ownership")
    row = rows[0]
    return str(row["tenant_id"]), str(row["user_id"]), str(row["username"])


def create_candidate_schema(connection: pymysql.Connection, candidate_schema: str) -> None:
    candidate_schema = assert_safe_identifier(candidate_schema, label="Candidate schema")
    source_tables = list_schema_tables(connection, "tos")
    if set(source_tables) != set(NATURAL_KEYS):
        raise RuntimeError("Canonical tos table set does not match the migration contract")
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT COUNT(*) AS n FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = %s",
            (candidate_schema,),
        )
        if int(cursor.fetchone()["n"]) != 0:
            raise RuntimeError(f"Candidate schema already exists; refusing to overwrite: {candidate_schema}")
        cursor.execute(
            f"CREATE DATABASE {quote_identifier(candidate_schema)} "
            "DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
        )
        for table_name in source_tables:
            cursor.execute(
                f"CREATE TABLE {quote_identifier(candidate_schema)}.{quote_identifier(table_name)} "
                f"LIKE tos.{quote_identifier(table_name)}"
            )
            cursor.execute(
                f"INSERT INTO {quote_identifier(candidate_schema)}.{quote_identifier(table_name)} "
                f"SELECT * FROM tos.{quote_identifier(table_name)}"
            )
    connection.commit()


def list_schema_tables(connection: pymysql.Connection, schema_name: str) -> list[str]:
    with connection.cursor() as cursor:
        cursor.execute(
            """
            SELECT TABLE_NAME
            FROM information_schema.TABLES
            WHERE TABLE_SCHEMA = %s AND TABLE_TYPE = 'BASE TABLE'
            ORDER BY TABLE_NAME
            """,
            (schema_name,),
        )
        return [str(row["TABLE_NAME"]) for row in cursor.fetchall()]


def candidate_row_maps(
    connection: pymysql.Connection,
    schema_name: str,
) -> dict[str, dict[tuple[Any, ...], tuple[str, str]]]:
    result: dict[str, dict[tuple[Any, ...], tuple[str, str]]] = {}
    for table_name in sorted(NATURAL_KEYS):
        _, automatic = table_columns(connection, schema_name, table_name)
        rows: dict[tuple[Any, ...], tuple[str, str]] = {}
        with connection.cursor(pymysql.cursors.SSDictCursor) as cursor:
            cursor.execute(
                f"SELECT * FROM {quote_identifier(schema_name)}.{quote_identifier(table_name)}"
            )
            for row in cursor:
                key = row_key(table_name, row)
                if key in rows:
                    raise RuntimeError(f"Duplicate natural key in local canonical table: {table_name}")
                rows[key] = ("local", comparable_fingerprint(row, excluded=automatic))
        result[table_name] = rows
    return result


def prepare_source_row(
    table_name: str,
    row: Mapping[str, Any],
    target_columns: Sequence[str],
    identity: tuple[str, str, str],
    source_fernet: Fernet | None,
    target_fernet: Fernet,
) -> dict[str, Any]:
    prepared = {column: row[column] for column in target_columns if column in row}
    if table_name in IDENTITY_ROOT_COLUMNS:
        tenant_column, user_column, username_column = IDENTITY_ROOT_COLUMNS[table_name]
        tenant_id, user_id, username = identity
        prepared[tenant_column] = tenant_id
        prepared[user_column] = user_id
        prepared[username_column] = username
    if table_name == "tos_login_accounts":
        if source_fernet is None:
            raise RuntimeError("Source credential key was not loaded")
        prepared["password_ciphertext"] = reencrypt_credential(
            row.get("password_ciphertext"),
            source_fernet,
            target_fernet,
            allow_unreadable=not bool(row.get("is_active")),
        )
    return prepared


def write_json_lines(path: Path, rows: Iterable[Mapping[str, Any]]) -> None:
    with path.open("w", encoding="utf-8", newline="\n") as output:
        for row in rows:
            output.write(json.dumps(row, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n")


def merge_canonical_snapshots(internal_snapshot: Path, beijing_snapshot: Path) -> dict[str, Any]:
    snapshots = {
        "internal": internal_snapshot.resolve(),
        "beijing": beijing_snapshot.resolve(),
    }
    manifests = {
        source: validate_snapshot(path, expected_source=source)
        for source, path in snapshots.items()
    }
    timestamp = utc_timestamp()
    candidate_schema = assert_safe_identifier(f"tos_candidate_{timestamp.lower()}", label="Candidate schema")
    report_directory = MIGRATION_ROOT / "merge" / timestamp
    report_directory.mkdir(parents=True, exist_ok=False)
    root_settings = docker_mysql_root_settings()
    connection = connect_mysql(root_settings)
    target_fernet = local_credential_fernet()
    source_fernets = {source: source_credential_fernet(source) for source in SOURCE_PRECEDENCE}
    conflicts: list[dict[str, Any]] = []
    stats: dict[str, dict[str, dict[str, int]]] = {}
    try:
        identity = migration_identity(connection)
        create_candidate_schema(connection, candidate_schema)
        state = candidate_row_maps(connection, candidate_schema)
        for source in SOURCE_PRECEDENCE:
            stats[source] = {}
            with zipfile.ZipFile(snapshots[source], "r") as archive:
                manifest_tables = {str(table["name"]) for table in manifests[source]["tables"]}
                if manifest_tables != set(NATURAL_KEYS):
                    raise RuntimeError(f"Snapshot table set does not match migration contract: {source}")
                for table_name in sorted(NATURAL_KEYS):
                    target_columns, automatic = table_columns(connection, candidate_schema, table_name)
                    counters = {"sourceRows": 0, "inserted": 0, "updated": 0, "kept": 0, "conflicts": 0}
                    for source_row in iter_snapshot_rows(archive, table_name):
                        counters["sourceRows"] += 1
                        prepared = prepare_source_row(
                            table_name,
                            source_row,
                            target_columns,
                            identity,
                            source_fernets[source] if table_name == "tos_login_accounts" else None,
                            target_fernet,
                        )
                        key = row_key(table_name, prepared)
                        existing_state = state[table_name].get(key)
                        source_hash = comparable_fingerprint(prepared, excluded=automatic)
                        if existing_state is None:
                            insert_candidate_row(
                                connection, candidate_schema, table_name, prepared, automatic
                            )
                            state[table_name][key] = (source, source_hash)
                            counters["inserted"] += 1
                            continue
                        existing_origin, existing_hash = existing_state
                        if existing_hash == source_hash:
                            counters["kept"] += 1
                            continue
                        action = "replace_with_beijing" if source == "beijing" else "keep_higher_precedence"
                        conflicts.append(
                            {
                                "table": table_name,
                                "key": key_payload(table_name, key),
                                "existingOrigin": existing_origin,
                                "incomingOrigin": source,
                                "existingSha256": existing_hash,
                                "incomingSha256": source_hash,
                                "action": action,
                            }
                        )
                        counters["conflicts"] += 1
                        if source == "beijing":
                            update_candidate_row(
                                connection,
                                candidate_schema,
                                table_name,
                                key,
                                prepared,
                                automatic,
                            )
                            state[table_name][key] = (source, source_hash)
                            counters["updated"] += 1
                        else:
                            counters["kept"] += 1
                    connection.commit()
                    stats[source][table_name] = counters
        backfill_candidate_identity(connection, candidate_schema, identity)
        validation = validate_candidate(connection, candidate_schema, target_fernet)
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()
    conflict_path = report_directory / "conflicts.jsonl"
    write_json_lines(conflict_path, conflicts)
    report = {
        "createdAt": datetime.now(timezone.utc).isoformat(),
        "candidateSchema": candidate_schema,
        "sources": {
            source: {
                "path": str(path),
                "sha256": sha256_file(path),
                "exportedAt": manifests[source]["exportedAt"],
            }
            for source, path in snapshots.items()
        },
        "precedence": list(SOURCE_PRECEDENCE),
        "stats": stats,
        "conflictCount": len(conflicts),
        "conflictReport": str(conflict_path),
        "validation": validation,
        "activated": False,
    }
    report_path = report_directory / "merge-report.json"
    report_path.write_text(
        json.dumps(report, ensure_ascii=False, sort_keys=True, indent=2) + "\n",
        encoding="utf-8",
    )
    return {"reportPath": str(report_path), **report}


def backfill_candidate_identity(
    connection: pymysql.Connection,
    schema_name: str,
    identity: tuple[str, str, str],
) -> None:
    tenant_id, user_id, username = identity
    with connection.cursor() as cursor:
        for table_name, (tenant_column, user_column, username_column) in IDENTITY_ROOT_COLUMNS.items():
            cursor.execute(
                f"""
                UPDATE {quote_identifier(schema_name)}.{quote_identifier(table_name)}
                SET {quote_identifier(tenant_column)} = COALESCE({quote_identifier(tenant_column)}, %s),
                    {quote_identifier(user_column)} = COALESCE({quote_identifier(user_column)}, %s),
                    {quote_identifier(username_column)} = CASE
                        WHEN {quote_identifier(username_column)} IS NULL
                          OR {quote_identifier(username_column)} = '' THEN %s
                        ELSE {quote_identifier(username_column)}
                    END
                WHERE {quote_identifier(tenant_column)} IS NULL
                   OR {quote_identifier(user_column)} IS NULL
                   OR {quote_identifier(username_column)} IS NULL
                   OR {quote_identifier(username_column)} = ''
                """,
                (tenant_id, user_id, username),
            )
    connection.commit()


def validate_candidate(
    connection: pymysql.Connection,
    schema_name: str,
    target_fernet: Fernet,
) -> dict[str, Any]:
    if set(list_schema_tables(connection, schema_name)) != set(NATURAL_KEYS):
        raise RuntimeError("Candidate table set is incomplete")
    counts: dict[str, int] = {}
    with connection.cursor() as cursor:
        for table_name in sorted(NATURAL_KEYS):
            cursor.execute(
                f"SELECT COUNT(*) AS n FROM {quote_identifier(schema_name)}.{quote_identifier(table_name)}"
            )
            counts[table_name] = int(cursor.fetchone()["n"])

        orphan_queries = {
            "activityFiles": (
                f"SELECT COUNT(*) AS n FROM {quote_identifier(schema_name)}.tos_activity_files c "
                f"LEFT JOIN {quote_identifier(schema_name)}.tos_activity_records p ON p.activity_id=c.activity_id "
                "WHERE p.activity_id IS NULL"
            ),
            "batchAttempts": (
                f"SELECT COUNT(*) AS n FROM {quote_identifier(schema_name)}.tos_automation_batch_attempts c "
                f"LEFT JOIN {quote_identifier(schema_name)}.tos_automation_batches p ON p.batch_id=c.batch_id "
                "WHERE p.batch_id IS NULL"
            ),
            "scheduleJobs": (
                f"SELECT COUNT(*) AS n FROM {quote_identifier(schema_name)}.tos_ticket_owner_schedule_jobs c "
                f"LEFT JOIN {quote_identifier(schema_name)}.tos_ticket_owner_schedules p ON p.schedule_id=c.schedule_id "
                "WHERE p.schedule_id IS NULL"
            ),
            "releaseOrders": (
                f"SELECT COUNT(*) AS n FROM {quote_identifier(schema_name)}.tos_oc_release_orders c "
                f"LEFT JOIN {quote_identifier(schema_name)}.tos_oc_import_batches p ON p.batch_id=c.batch_id "
                "WHERE p.batch_id IS NULL"
            ),
        }
        orphan_counts: dict[str, int] = {}
        for name, query in orphan_queries.items():
            cursor.execute(query)
            orphan_counts[name] = int(cursor.fetchone()["n"])
        blocking_orphans = {
            name: count
            for name, count in orphan_counts.items()
            if name != "activityFiles" and count != 0
        }
        if blocking_orphans:
            raise RuntimeError(f"Candidate contains blocking orphan child rows: {blocking_orphans}")

        identity_nulls: dict[str, int] = {}
        for table_name, (tenant_column, user_column, _) in IDENTITY_ROOT_COLUMNS.items():
            cursor.execute(
                f"SELECT COUNT(*) AS n FROM {quote_identifier(schema_name)}.{quote_identifier(table_name)} "
                f"WHERE {quote_identifier(tenant_column)} IS NULL OR {quote_identifier(user_column)} IS NULL"
            )
            identity_nulls[table_name] = int(cursor.fetchone()["n"])
        if any(identity_nulls.values()):
            raise RuntimeError(f"Candidate identity backfill is incomplete: {identity_nulls}")

        identity_orphans: dict[str, int] = {}
        for table_name, (tenant_column, user_column, _) in IDENTITY_ROOT_COLUMNS.items():
            cursor.execute(
                f"""
                SELECT COUNT(*) AS n
                FROM {quote_identifier(schema_name)}.{quote_identifier(table_name)} r
                LEFT JOIN tos_identity.iam_tenant t
                  ON t.tenant_id = r.{quote_identifier(tenant_column)}
                LEFT JOIN tos_identity.iam_user u
                  ON u.user_id = r.{quote_identifier(user_column)}
                WHERE t.tenant_id IS NULL OR u.user_id IS NULL
                """
            )
            identity_orphans[table_name] = int(cursor.fetchone()["n"])
        if any(identity_orphans.values()):
            raise RuntimeError(f"Candidate contains invalid identity references: {identity_orphans}")

        cursor.execute(
            f"SELECT password_ciphertext FROM {quote_identifier(schema_name)}.tos_login_accounts "
            "WHERE is_active = 1"
        )
        credential_rows = list(cursor.fetchall())
    inactive_unreadable = 0
    for row in credential_rows:
        try:
            target_fernet.decrypt(str(row["password_ciphertext"]).encode("ascii"))
        except (InvalidToken, UnicodeEncodeError) as exc:
            raise RuntimeError("Candidate contains a credential that is not encrypted with the local key") from exc
    with connection.cursor() as cursor:
        cursor.execute(
            f"SELECT password_ciphertext FROM {quote_identifier(schema_name)}.tos_login_accounts "
            "WHERE is_active = 0"
        )
        inactive_rows = list(cursor.fetchall())
    for row in inactive_rows:
        try:
            target_fernet.decrypt(str(row["password_ciphertext"]).encode("ascii"))
        except (InvalidToken, UnicodeEncodeError):
            inactive_unreadable += 1
    return {
        "tableCount": len(counts),
        "rowCounts": counts,
        "orphanCounts": orphan_counts,
        "historicalActivityFilesQuarantinedByParentScope": orphan_counts["activityFiles"],
        "identityNullCounts": identity_nulls,
        "identityOrphans": identity_orphans,
        "activeCredentialsVerified": len(credential_rows),
        "inactiveCredentialsPreservedUnusable": inactive_unreadable,
    }


def assert_backend_stopped() -> None:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.settimeout(0.3)
        if probe.connect_ex(("127.0.0.1", 8000)) == 0:
            raise RuntimeError("Local FastAPI backend must be stopped before canonical activation")


def snapshot_local_canonical(connection: pymysql.Connection, directory: Path) -> Path:
    directory.mkdir(parents=True, exist_ok=False)
    target = directory / "tos-before-activation.zip"
    partial = target.with_suffix(".zip.partial")
    settings = docker_mysql_root_settings()
    settings["database"] = "tos"
    snapshot_connection = connect_mysql(settings)
    try:
        with partial.open("wb") as output:
            manifest = write_mysql_snapshot(snapshot_connection, output, source_name="local")
    finally:
        snapshot_connection.close()
    validated = validate_snapshot(partial, expected_source="local")
    if validated != manifest:
        partial.unlink(missing_ok=True)
        raise RuntimeError("Local pre-activation snapshot changed during validation")
    partial.replace(target)
    write_snapshot_sidecar(target, validated)
    return target


def activate_candidate(candidate_schema: str, merge_report_path: Path) -> dict[str, Any]:
    assert_backend_stopped()
    candidate_schema = assert_safe_identifier(candidate_schema, label="Candidate schema")
    merge_report_path = merge_report_path.resolve()
    report = json.loads(merge_report_path.read_text(encoding="utf-8"))
    if not isinstance(report, dict) or report.get("candidateSchema") != candidate_schema:
        raise RuntimeError("Merge report does not match the requested candidate")
    if report.get("activated") is not False:
        raise RuntimeError("Merge report is not in an activatable state")

    timestamp = utc_timestamp()
    backup_schema = assert_safe_identifier(f"tos_backup_{timestamp.lower()}", label="Backup schema")
    activation_directory = MIGRATION_ROOT / "activation" / timestamp
    root_settings = docker_mysql_root_settings()
    connection = connect_mysql(root_settings)
    target_fernet = local_credential_fernet()
    try:
        before_validation = validate_candidate(connection, candidate_schema, target_fernet)
        backup_snapshot = snapshot_local_canonical(connection, activation_directory)
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT COUNT(*) AS n FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = %s",
                (backup_schema,),
            )
            if int(cursor.fetchone()["n"]) != 0:
                raise RuntimeError(f"Backup schema already exists: {backup_schema}")
            cursor.execute(
                f"CREATE DATABASE {quote_identifier(backup_schema)} "
                "DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
            )
            tables = list_schema_tables(connection, "tos")
            if set(tables) != set(NATURAL_KEYS):
                raise RuntimeError("Canonical tos table set changed before activation")
            if set(list_schema_tables(connection, candidate_schema)) != set(tables):
                raise RuntimeError("Candidate table set changed before activation")
            rename_pairs: list[str] = []
            for table_name in tables:
                rename_pairs.append(
                    f"tos.{quote_identifier(table_name)} TO "
                    f"{quote_identifier(backup_schema)}.{quote_identifier(table_name)}"
                )
                rename_pairs.append(
                    f"{quote_identifier(candidate_schema)}.{quote_identifier(table_name)} TO "
                    f"tos.{quote_identifier(table_name)}"
                )
            cursor.execute("RENAME TABLE " + ", ".join(rename_pairs))
        connection.commit()
        after_validation = validate_candidate(connection, "tos", target_fernet)
        if after_validation != before_validation:
            raise RuntimeError("Canonical validation changed during atomic activation")
        if list_schema_tables(connection, candidate_schema):
            raise RuntimeError("Candidate schema is not empty after activation")
        if set(list_schema_tables(connection, backup_schema)) != set(NATURAL_KEYS):
            raise RuntimeError("Backup schema is incomplete after activation")
    finally:
        connection.close()

    activated_at = datetime.now(timezone.utc).isoformat()
    report.update(
        {
            "activated": True,
            "activatedAt": activated_at,
            "backupSchema": backup_schema,
            "backupSnapshot": str(backup_snapshot),
            "backupSnapshotSha256": sha256_file(backup_snapshot),
            "postActivationValidation": after_validation,
        }
    )
    merge_report_path.write_text(
        json.dumps(report, ensure_ascii=False, sort_keys=True, indent=2) + "\n",
        encoding="utf-8",
    )
    activation_report = activation_directory / "activation-report.json"
    activation_report.write_text(
        json.dumps(report, ensure_ascii=False, sort_keys=True, indent=2) + "\n",
        encoding="utf-8",
    )
    return {
        "activated": True,
        "canonicalSchema": "tos",
        "backupSchema": backup_schema,
        "backupSnapshot": str(backup_snapshot),
        "activationReport": str(activation_report),
        "validation": after_validation,
    }


def print_snapshot_summary(path: Path) -> None:
    manifest = validate_snapshot(path)
    payload = {
        "path": str(path),
        "source": manifest["source"],
        "exportedAt": manifest["exportedAt"],
        "serverVersion": manifest.get("serverVersion"),
        "tableCount": len(manifest["tables"]),
        "rowCount": sum(int(table["rowCount"]) for table in manifest["tables"]),
        "snapshotSha256": sha256_file(path),
        "tables": {str(table["name"]): int(table["rowCount"]) for table in manifest["tables"]},
    }
    print(json.dumps(payload, ensure_ascii=False, sort_keys=True, indent=2))


def parse_arguments(argv: Sequence[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="TOS complete local data migration")
    subparsers = parser.add_subparsers(dest="command", required=True)

    export_parser = subparsers.add_parser("export-tos", help="Export one TOS MySQL source")
    export_parser.add_argument("--source", choices=sorted(SOURCE_PROFILES), required=True)

    subparsers.add_parser("export-all-tos", help="Export internal and Beijing TOS MySQL sources")
    subparsers.add_parser("export-cloudreve", help="Export the Beijing Cloudreve SQLite database")

    validate_cloudreve_parser = subparsers.add_parser(
        "validate-cloudreve", help="Validate a local Cloudreve SQLite database"
    )
    validate_cloudreve_parser.add_argument("database", type=Path)

    inventory_objects_parser = subparsers.add_parser(
        "inventory-objects", help="Read-only inventory one server's MinIO objects"
    )
    inventory_objects_parser.add_argument("--source", choices=sorted(SOURCE_PROFILES), required=True)

    probe_objects_parser = subparsers.add_parser(
        "probe-objects", help="Read one byte from the first MinIO object for diagnostics"
    )
    probe_objects_parser.add_argument("--source", choices=sorted(SOURCE_PROFILES), required=True)

    export_objects_parser = subparsers.add_parser(
        "export-objects", help="Export and hash-verify one server's MinIO objects"
    )
    export_objects_parser.add_argument("--source", choices=sorted(SOURCE_PROFILES), required=True)
    export_objects_parser.add_argument("--bucket")

    validate_objects_parser = subparsers.add_parser(
        "validate-objects", help="Validate one local MinIO object snapshot"
    )
    validate_objects_parser.add_argument("snapshot", type=Path)

    validate_parser = subparsers.add_parser("validate-snapshot", help="Validate one TOS snapshot")
    validate_parser.add_argument("snapshot", type=Path)

    restore_parser = subparsers.add_parser("restore-stage", help="Restore one snapshot to an immutable stage schema")
    restore_parser.add_argument("snapshot", type=Path)
    restore_parser.add_argument("--schema")

    merge_parser = subparsers.add_parser(
        "merge-canonical",
        help="Build and validate a canonical local TOS candidate without activating it",
    )
    merge_parser.add_argument("--internal-snapshot", type=Path, required=True)
    merge_parser.add_argument("--beijing-snapshot", type=Path, required=True)

    activate_parser = subparsers.add_parser(
        "activate-candidate",
        help="Atomically activate one validated candidate after the local FastAPI service is stopped",
    )
    activate_parser.add_argument("--candidate", required=True)
    activate_parser.add_argument("--merge-report", type=Path, required=True)

    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    arguments = parse_arguments(argv or sys.argv[1:])
    MIGRATION_ROOT.mkdir(parents=True, exist_ok=True)
    if arguments.command == "export-tos":
        path = export_tos(arguments.source)
        print_snapshot_summary(path)
        return 0
    if arguments.command == "export-all-tos":
        paths = [export_tos(source) for source in ("internal", "beijing")]
        for path in paths:
            print_snapshot_summary(path)
        return 0
    if arguments.command == "export-cloudreve":
        path = export_cloudreve()
        print(json.dumps({"path": str(path), "sha256": sha256_file(path)}, ensure_ascii=False, indent=2))
        return 0
    if arguments.command == "validate-cloudreve":
        print(
            json.dumps(
                validate_cloudreve_database(arguments.database),
                ensure_ascii=False,
                sort_keys=True,
                indent=2,
            )
        )
        return 0
    if arguments.command == "inventory-objects":
        print(
            json.dumps(
                inventory_remote_objects(arguments.source),
                ensure_ascii=False,
                sort_keys=True,
                indent=2,
            )
        )
        return 0
    if arguments.command == "probe-objects":
        print(
            json.dumps(
                probe_remote_objects(arguments.source),
                ensure_ascii=False,
                sort_keys=True,
                indent=2,
            )
        )
        return 0
    if arguments.command == "export-objects":
        path = export_remote_objects(arguments.source, arguments.bucket)
        manifest = validate_object_snapshot(path, expected_source=arguments.source)
        print(
            json.dumps(
                {
                    "path": str(path),
                    "sha256": sha256_file(path),
                    "source": manifest["source"],
                    "objectCount": manifest["objectCount"],
                    "sizeBytes": manifest["sizeBytes"],
                    "buckets": manifest["buckets"],
                },
                ensure_ascii=False,
                sort_keys=True,
                indent=2,
            )
        )
        return 0
    if arguments.command == "validate-objects":
        manifest = validate_object_snapshot(arguments.snapshot.resolve())
        print(
            json.dumps(
                {
                    "path": str(arguments.snapshot.resolve()),
                    "sha256": sha256_file(arguments.snapshot.resolve()),
                    "source": manifest["source"],
                    "objectCount": manifest["objectCount"],
                    "sizeBytes": manifest["sizeBytes"],
                    "buckets": manifest["buckets"],
                },
                ensure_ascii=False,
                sort_keys=True,
                indent=2,
            )
        )
        return 0
    if arguments.command == "validate-snapshot":
        print_snapshot_summary(arguments.snapshot.resolve())
        return 0
    if arguments.command == "restore-stage":
        stage = restore_snapshot_to_stage(arguments.snapshot.resolve(), arguments.schema)
        print(json.dumps({"stageSchema": stage, "verified": True}, ensure_ascii=False, indent=2))
        return 0
    if arguments.command == "merge-canonical":
        report = merge_canonical_snapshots(
            arguments.internal_snapshot,
            arguments.beijing_snapshot,
        )
        print(json.dumps(report, ensure_ascii=False, sort_keys=True, indent=2))
        return 0
    if arguments.command == "activate-candidate":
        result = activate_candidate(arguments.candidate, arguments.merge_report)
        print(json.dumps(result, ensure_ascii=False, sort_keys=True, indent=2))
        return 0
    raise RuntimeError(f"Unsupported command: {arguments.command}")


if __name__ == "__main__":
    raise SystemExit(main())

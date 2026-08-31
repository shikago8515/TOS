from __future__ import annotations

import hashlib
import json
import uuid
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Iterator

from utils.mysql_store import ensure_schema, get_mysql_config, mysql_connection
from utils.request_identity import DataScope


RETENTION_SETTING_KEY = "global"
RETENTION_SCAN_LOCK_NAME = "tos:download-center:retention"
RETENTION_TERMINAL_STATUSES = (
    "success",
    "completed",
    "failed",
    "error",
    "dead",
    "canceled",
    "cancelled",
)


@dataclass(frozen=True)
class DownloadCenterFilters:
    """下载中心查询条件，所有值均由 API 层完成格式校验。"""

    module_id: str | None = None
    person_id: str | None = None
    activity_type: str | None = None
    status_values: tuple[str, ...] = ()
    keyword: str | None = None
    source_system: str | None = None
    storage_provider: str | None = None
    file_type: str | None = None
    created_from: datetime | None = None
    created_to: datetime | None = None


def list_activities(
    filters: DownloadCenterFilters,
    scope: DataScope,
    *,
    limit: int,
    offset: int,
) -> list[dict[str, Any]]:
    """分页查询全部执行记录，不加载大字段和文件正文。"""

    ensure_schema()
    where_clause, params = _build_activity_where(filters, scope)
    safe_limit = max(1, min(int(limit), 100))
    safe_offset = max(0, int(offset))
    params.extend([safe_limit, safe_offset])
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                f"""
                SELECT ar.activity_id,
                       ar.module_id,
                       ar.person_id,
                       ar.actor_user_id,
                       ar.actor_username_snapshot,
                       ar.activity_type,
                       ar.activity_name,
                       ar.status,
                       ar.status_label,
                       ar.message,
                       ar.technical_message,
                       ar.duration_ms,
                       ar.started_at,
                       ar.finished_at,
                       ar.created_at,
                       ar.updated_at,
                       UNIX_TIMESTAMP(ar.updated_at) AS updated_at_epoch,
                       ar.source_system,
                       COALESCE(NULLIF(tm.module_name, ''), NULLIF(ar.activity_name, ''), ar.module_id)
                         AS module_name,
                       (
                         SELECT COUNT(*)
                         FROM tos_activity_files af_count
                         WHERE af_count.activity_id = ar.activity_id
                       ) AS file_count,
                       (
                         SELECT COUNT(*)
                         FROM tos_activity_files af_download
                         WHERE af_download.activity_id = ar.activity_id
                           AND af_download.bucket <> ''
                           AND af_download.object_key <> ''
                       ) AS downloadable_file_count,
                       (
                         SELECT COALESCE(SUM(af_size.file_size), 0)
                         FROM tos_activity_files af_size
                         WHERE af_size.activity_id = ar.activity_id
                       ) AS total_file_size
                FROM tos_activity_records ar
                LEFT JOIN tos_modules tm ON tm.module_id = ar.module_id
                {where_clause}
                ORDER BY COALESCE(ar.started_at, ar.created_at) DESC, ar.id DESC
                LIMIT %s OFFSET %s
                """,
                tuple(params),
            )
            return cursor.fetchall() or []


def count_activities(filters: DownloadCenterFilters, scope: DataScope) -> int:
    """统计执行记录数量。"""

    ensure_schema()
    where_clause, params = _build_activity_where(filters, scope)
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                f"""
                SELECT COUNT(*) AS total
                FROM tos_activity_records ar
                {where_clause}
                """,
                tuple(params),
            )
            row = cursor.fetchone() or {}
            return int(row.get("total") or 0)


def get_activity(activity_id: str, scope: DataScope) -> dict[str, Any] | None:
    """读取单条执行记录详情。"""

    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            scope_sql, scope_params = _scope_condition(scope, "ar")
            cursor.execute(
                f"""
                SELECT ar.activity_id,
                       ar.module_id,
                       ar.person_id,
                       ar.actor_user_id,
                       ar.actor_username_snapshot,
                       ar.activity_type,
                       ar.activity_name,
                       ar.status,
                       ar.status_label,
                       ar.message,
                       ar.technical_message,
                       ar.result_json,
                       ar.metadata_json,
                       ar.duration_ms,
                       ar.started_at,
                       ar.finished_at,
                       ar.created_at,
                       ar.updated_at,
                       UNIX_TIMESTAMP(ar.updated_at) AS updated_at_epoch,
                       ar.source_system,
                       COALESCE(NULLIF(tm.module_name, ''), NULLIF(ar.activity_name, ''), ar.module_id)
                         AS module_name,
                       (
                         SELECT COUNT(*)
                         FROM tos_activity_files af_count
                         WHERE af_count.activity_id = ar.activity_id
                       ) AS file_count,
                       (
                         SELECT COUNT(*)
                         FROM tos_activity_files af_download
                         WHERE af_download.activity_id = ar.activity_id
                           AND af_download.bucket <> ''
                           AND af_download.object_key <> ''
                       ) AS downloadable_file_count,
                       (
                         SELECT COALESCE(SUM(af_size.file_size), 0)
                         FROM tos_activity_files af_size
                         WHERE af_size.activity_id = ar.activity_id
                       ) AS total_file_size
                FROM tos_activity_records ar
                LEFT JOIN tos_modules tm ON tm.module_id = ar.module_id
                WHERE ar.activity_id = %s
                  {scope_sql}
                LIMIT 1
                """,
                (activity_id, *scope_params),
            )
            return cursor.fetchone()


def list_activity_files(activity_id: str, scope: DataScope) -> list[dict[str, Any]]:
    """读取一条执行记录关联的全部文件。"""

    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            scope_sql, scope_params = _scope_condition(scope, "ar")
            cursor.execute(
                f"""
                SELECT af.file_id,
                       af.activity_id,
                       af.file_role,
                       af.file_role_label,
                       af.storage_provider,
                       af.bucket,
                       af.object_key,
                       af.file_name,
                       af.content_type,
                       af.file_size,
                       af.sha256,
                       af.created_at,
                       UNIX_TIMESTAMP(af.created_at) AS file_created_epoch
                FROM tos_activity_files af
                INNER JOIN tos_activity_records ar ON ar.activity_id = af.activity_id
                WHERE af.activity_id = %s
                  {scope_sql}
                ORDER BY af.created_at ASC, af.file_id ASC
                """,
                (activity_id, *scope_params),
            )
            return cursor.fetchall() or []


def list_files(
    filters: DownloadCenterFilters,
    scope: DataScope,
    *,
    limit: int,
    offset: int,
) -> list[dict[str, Any]]:
    """分页查询可下载文件及其所属执行记录。"""

    ensure_schema()
    where_clause, params = _build_file_where(filters, scope)
    safe_limit = max(1, min(int(limit), 100))
    safe_offset = max(0, int(offset))
    params.extend([safe_limit, safe_offset])
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                f"""
                SELECT af.file_id,
                       af.activity_id,
                       af.file_role,
                       af.file_role_label,
                       af.storage_provider,
                       af.bucket,
                       af.object_key,
                       af.file_name,
                       af.content_type,
                       af.file_size,
                       af.sha256,
                       af.created_at AS file_created_at,
                       UNIX_TIMESTAMP(af.created_at) AS file_created_epoch,
                       ar.module_id,
                       ar.person_id,
                       ar.actor_user_id,
                       ar.actor_username_snapshot,
                       ar.activity_type,
                       ar.activity_name,
                       ar.status,
                       ar.status_label,
                       ar.message,
                       ar.source_system,
                       ar.started_at,
                       ar.finished_at,
                       ar.created_at AS activity_created_at,
                       COALESCE(NULLIF(tm.module_name, ''), NULLIF(ar.activity_name, ''), ar.module_id)
                         AS module_name
                FROM tos_activity_files af
                INNER JOIN tos_activity_records ar ON ar.activity_id = af.activity_id
                LEFT JOIN tos_modules tm ON tm.module_id = ar.module_id
                {where_clause}
                ORDER BY af.created_at DESC, af.file_id DESC
                LIMIT %s OFFSET %s
                """,
                tuple(params),
            )
            return cursor.fetchall() or []


def count_files(filters: DownloadCenterFilters, scope: DataScope) -> int:
    """统计可下载文件数量。"""

    ensure_schema()
    where_clause, params = _build_file_where(filters, scope)
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                f"""
                SELECT COUNT(*) AS total
                FROM tos_activity_files af
                INNER JOIN tos_activity_records ar ON ar.activity_id = af.activity_id
                {where_clause}
                """,
                tuple(params),
            )
            row = cursor.fetchone() or {}
            return int(row.get("total") or 0)


def get_file(file_id: int, scope: DataScope) -> dict[str, Any] | None:
    """读取可下载文件及所属执行记录信息。"""

    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            scope_sql, scope_params = _scope_condition(scope, "ar")
            cursor.execute(
                f"""
                SELECT af.file_id,
                       af.activity_id,
                       af.file_role,
                       af.file_role_label,
                       af.storage_provider,
                       af.bucket,
                       af.object_key,
                       af.file_name,
                       af.content_type,
                       af.file_size,
                       af.sha256,
                       af.created_at AS file_created_at,
                       UNIX_TIMESTAMP(af.created_at) AS file_created_epoch,
                       ar.module_id,
                       ar.activity_type,
                       ar.activity_name,
                       ar.status,
                       ar.source_system
                FROM tos_activity_files af
                INNER JOIN tos_activity_records ar ON ar.activity_id = af.activity_id
                WHERE af.file_id = %s
                  {scope_sql}
                LIMIT 1
                """,
                (file_id, *scope_params),
            )
            return cursor.fetchone()


def get_files(file_ids: list[int], scope: DataScope) -> list[dict[str, Any]]:
    """一次读取批量下载所需的文件和对象存储定位信息。"""

    normalized_ids = list(dict.fromkeys(int(file_id) for file_id in file_ids if int(file_id) > 0))
    if not normalized_ids:
        return []
    if len(normalized_ids) > 1000:
        raise ValueError("单次最多批量下载 1000 个文件。")

    ensure_schema()
    placeholders = ", ".join(["%s"] * len(normalized_ids))
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            scope_sql, scope_params = _scope_condition(scope, "ar")
            cursor.execute(
                f"""
                SELECT af.file_id,
                       af.activity_id,
                       af.file_role,
                       af.file_role_label,
                       af.storage_provider,
                       af.bucket,
                       af.object_key,
                       af.file_name,
                       af.content_type,
                       af.file_size,
                       af.sha256,
                       af.created_at AS file_created_at,
                       UNIX_TIMESTAMP(af.created_at) AS file_created_epoch,
                       ar.module_id,
                       ar.activity_type,
                       ar.activity_name,
                       ar.status,
                       ar.source_system
                FROM tos_activity_files af
                INNER JOIN tos_activity_records ar ON ar.activity_id = af.activity_id
                WHERE af.file_id IN ({placeholders})
                  AND af.bucket IS NOT NULL
                  AND af.bucket <> ''
                  AND af.object_key IS NOT NULL
                  AND af.object_key <> ''
                  {scope_sql}
                """,
                (*normalized_ids, *scope_params),
            )
            return cursor.fetchall() or []


def get_files_for_deletion(file_ids: list[int], scope: DataScope) -> list[dict[str, Any]]:
    """读取管理员准备删除的文件，包括没有完整下载定位信息的记录。"""

    normalized_ids = _normalize_file_ids(file_ids)
    if not normalized_ids:
        return []

    ensure_schema()
    placeholders = ", ".join(["%s"] * len(normalized_ids))
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            scope_sql, scope_params = _scope_condition(scope, "ar")
            cursor.execute(
                f"""
                SELECT af.file_id,
                       af.activity_id,
                       af.storage_provider,
                       af.bucket,
                       af.object_key,
                       af.file_name
                FROM tos_activity_files af
                INNER JOIN tos_activity_records ar ON ar.activity_id = af.activity_id
                WHERE af.file_id IN ({placeholders})
                  {scope_sql}
                """,
                (*normalized_ids, *scope_params),
            )
            return cursor.fetchall() or []


def get_activities_for_deletion(
    activity_ids: list[str],
    scope: DataScope,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """读取管理员准备删除的执行记录及其全部关联文件。"""

    normalized_ids = _normalize_activity_ids(activity_ids)
    if not normalized_ids:
        return [], []

    ensure_schema()
    placeholders = ", ".join(["%s"] * len(normalized_ids))
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            scope_sql, scope_params = _scope_condition(scope, "ar")
            cursor.execute(
                f"""
                SELECT ar.activity_id, ar.activity_name, ar.status
                FROM tos_activity_records ar
                WHERE ar.activity_id IN ({placeholders})
                  {scope_sql}
                """,
                (*normalized_ids, *scope_params),
            )
            activities = cursor.fetchall() or []
            matched_ids = [str(row.get("activity_id") or "") for row in activities]
            if not matched_ids:
                return [], []

            matched_placeholders = ", ".join(["%s"] * len(matched_ids))
            cursor.execute(
                f"""
                SELECT af.file_id,
                       af.activity_id,
                       af.storage_provider,
                       af.bucket,
                       af.object_key,
                       af.file_name
                FROM tos_activity_files af
                WHERE af.activity_id IN ({matched_placeholders})
                """,
                tuple(matched_ids),
            )
            return activities, cursor.fetchall() or []


def stage_delete_files(file_ids: list[int], scope: DataScope) -> dict[str, int]:
    """事务删除文件记录并登记对象清理任务；重复请求按幂等成功处理。"""

    normalized_ids = sorted(_normalize_file_ids(file_ids))
    if not normalized_ids:
        return _delete_result(requested_count=0)

    ensure_schema()
    file_placeholders = ", ".join(["%s"] * len(normalized_ids))
    with mysql_connection() as connection:
        try:
            with connection.cursor() as cursor:
                # 先确定父记录，再按 activity_id 的稳定顺序加锁。活动删除也使用相同
                # 顺序，降低“删文件”和“删活动”并发时的死锁概率。
                cursor.execute(
                    f"""
                    SELECT DISTINCT af.activity_id
                    FROM tos_activity_files af
                    WHERE af.file_id IN ({file_placeholders})
                    ORDER BY af.activity_id
                    """,
                    tuple(normalized_ids),
                )
                candidate_activity_ids = [
                    str(row.get("activity_id") or "")
                    for row in (cursor.fetchall() or [])
                    if str(row.get("activity_id") or "")
                ]
                if not candidate_activity_ids:
                    connection.commit()
                    return _delete_result(
                        requested_count=len(normalized_ids),
                        already_deleted_count=len(normalized_ids),
                    )

                activity_placeholders = ", ".join(["%s"] * len(candidate_activity_ids))
                scope_sql, scope_params = _scope_condition(scope, "ar")
                cursor.execute(
                    f"""
                    SELECT ar.activity_id
                    FROM tos_activity_records ar
                    WHERE ar.activity_id IN ({activity_placeholders})
                      {scope_sql}
                    ORDER BY ar.activity_id
                    FOR UPDATE
                    """,
                    (*candidate_activity_ids, *scope_params),
                )
                locked_activity_ids = [
                    str(row.get("activity_id") or "")
                    for row in (cursor.fetchall() or [])
                    if str(row.get("activity_id") or "")
                ]
                if not locked_activity_ids:
                    connection.commit()
                    return _delete_result(
                        requested_count=len(normalized_ids),
                        already_deleted_count=len(normalized_ids),
                    )

                locked_placeholders = ", ".join(["%s"] * len(locked_activity_ids))
                cursor.execute(
                    f"""
                    SELECT af.file_id, af.activity_id, af.bucket, af.object_key
                    FROM tos_activity_files af
                    WHERE af.file_id IN ({file_placeholders})
                      AND af.activity_id IN ({locked_placeholders})
                    ORDER BY af.file_id
                    FOR UPDATE
                    """,
                    (*normalized_ids, *locked_activity_ids),
                )
                rows = cursor.fetchall() or []
                queued_count = _enqueue_cleanup_jobs(cursor, rows)
                matched_file_ids = [int(row.get("file_id") or 0) for row in rows]
                if matched_file_ids:
                    matched_placeholders = ", ".join(["%s"] * len(matched_file_ids))
                    cursor.execute(
                        f"DELETE FROM tos_activity_files WHERE file_id IN ({matched_placeholders})",
                        tuple(matched_file_ids),
                    )
                    deleted_count = int(cursor.rowcount or 0)
                else:
                    deleted_count = 0
            connection.commit()
        except BaseException:
            connection.rollback()
            raise

    return _delete_result(
        requested_count=len(normalized_ids),
        deleted_file_count=deleted_count,
        queued_object_count=queued_count,
        already_deleted_count=max(0, len(normalized_ids) - deleted_count),
    )


def stage_delete_activities(activity_ids: list[str], scope: DataScope) -> dict[str, int]:
    """事务登记墓碑、清理任务并删除活动、批次及其文件。"""

    normalized_ids = sorted(_normalize_activity_ids(activity_ids))
    if not normalized_ids:
        return _delete_result(requested_count=0)

    ensure_schema()
    placeholders = ", ".join(["%s"] * len(normalized_ids))
    with mysql_connection() as connection:
        try:
            with connection.cursor() as cursor:
                # 所有活动写入也先锁墓碑键，再锁活动行。删除使用相同顺序，避免
                # “写入持有墓碑 gap lock、删除持有活动行锁”造成循环等待。
                cursor.execute(
                    f"""
                    SELECT activity_id
                    FROM tos_activity_deletion_tombstones
                    WHERE activity_id IN ({placeholders})
                    ORDER BY activity_id
                    FOR UPDATE
                    """,
                    tuple(normalized_ids),
                )
                cursor.fetchall()
                scope_sql, scope_params = _scope_condition(scope, "ar")
                cursor.execute(
                    f"""
                    SELECT ar.activity_id
                    FROM tos_activity_records ar
                    WHERE ar.activity_id IN ({placeholders})
                      {scope_sql}
                    ORDER BY ar.activity_id
                    FOR UPDATE
                    """,
                    (*normalized_ids, *scope_params),
                )
                matched_ids = [
                    str(row.get("activity_id") or "")
                    for row in (cursor.fetchall() or [])
                    if str(row.get("activity_id") or "")
                ]
                if not matched_ids:
                    connection.commit()
                    return _delete_result(
                        requested_count=len(normalized_ids),
                        already_deleted_count=len(normalized_ids),
                    )
                result = _stage_locked_activity_deletion(cursor, matched_ids, scope)
            connection.commit()
        except BaseException:
            connection.rollback()
            raise

    result["requestedCount"] = len(normalized_ids)
    result["alreadyDeletedCount"] = max(
        0,
        len(normalized_ids) - int(result.get("deletedActivityCount") or 0),
    )
    return result


def read_retention_settings() -> dict[str, Any] | None:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT enabled, retention_days, scan_interval_seconds, batch_size, dry_run,
                       updated_by, updated_by_username, updated_at
                FROM tos_download_retention_settings
                WHERE setting_key = %s
                LIMIT 1
                """,
                (RETENTION_SETTING_KEY,),
            )
            return cursor.fetchone()


def upsert_retention_settings(settings: dict[str, Any], scope: DataScope) -> dict[str, Any]:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                INSERT INTO tos_download_retention_settings
                  (setting_key, enabled, retention_days, scan_interval_seconds,
                   batch_size, dry_run, updated_by, updated_by_username)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                ON DUPLICATE KEY UPDATE
                  enabled = VALUES(enabled),
                  retention_days = VALUES(retention_days),
                  scan_interval_seconds = VALUES(scan_interval_seconds),
                  batch_size = VALUES(batch_size),
                  dry_run = VALUES(dry_run),
                  updated_by = VALUES(updated_by),
                  updated_by_username = VALUES(updated_by_username),
                  updated_at = CURRENT_TIMESTAMP
                """,
                (
                    RETENTION_SETTING_KEY,
                    1 if settings.get("enabled") else 0,
                    int(settings["retention_days"]),
                    int(settings["scan_interval_seconds"]),
                    int(settings["batch_size"]),
                    1 if settings.get("dry_run") else 0,
                    scope.user_id or None,
                    scope.username or None,
                ),
            )
        connection.commit()
    return read_retention_settings() or {}


def read_retention_preview(retention_days: int) -> dict[str, int]:
    """只读统计到期范围；文件数和字节数按统一文件索引去重。"""

    ensure_schema()
    activity_condition, activity_params = _eligible_activity_condition("ar", retention_days)
    batch_condition, batch_params = _eligible_standalone_batch_condition("b", retention_days)
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                f"""
                WITH eligible_activities AS (
                  SELECT ar.activity_id
                  FROM tos_activity_records ar
                  WHERE {activity_condition}
                ),
                related_batches AS (
                  SELECT b.batch_id, b.run_id
                  FROM tos_automation_batches b
                  INNER JOIN eligible_activities ea
                    ON b.run_id = ea.activity_id OR b.batch_id = ea.activity_id
                ),
                standalone_batches AS (
                  SELECT b.batch_id, b.run_id
                  FROM tos_automation_batches b
                  WHERE {batch_condition}
                ),
                eligible_batches AS (
                  SELECT batch_id, run_id FROM related_batches
                  UNION
                  SELECT batch_id, run_id FROM standalone_batches
                ),
                eligible_owners AS (
                  SELECT activity_id AS owner_id FROM eligible_activities
                  UNION
                  SELECT batch_id AS owner_id FROM eligible_batches
                  UNION
                  SELECT run_id AS owner_id FROM standalone_batches WHERE run_id <> ''
                ),
                eligible_files AS (
                  SELECT af.file_id, af.bucket, af.object_key, af.file_size
                  FROM eligible_owners eo
                  INNER JOIN tos_activity_files af ON af.activity_id = eo.owner_id
                ),
                eligible_objects AS (
                  SELECT bucket, object_key, MAX(file_size) AS file_size
                  FROM eligible_files
                  WHERE bucket <> '' AND object_key <> ''
                  GROUP BY bucket, object_key
                )
                SELECT
                  (SELECT COUNT(*) FROM eligible_activities) AS eligible_activity_count,
                  (SELECT COUNT(*) FROM eligible_batches) AS eligible_batch_count,
                  (SELECT COUNT(*) FROM eligible_files) AS eligible_file_count,
                  (SELECT COALESCE(SUM(file_size), 0) FROM eligible_objects) AS releasable_bytes
                """,
                (*activity_params, *batch_params),
            )
            row = cursor.fetchone() or {}
    return {
        "eligibleActivityCount": int(row.get("eligible_activity_count") or 0),
        "eligibleBatchCount": int(row.get("eligible_batch_count") or 0),
        "eligibleFileCount": int(row.get("eligible_file_count") or 0),
        "releasableBytes": int(row.get("releasable_bytes") or 0),
    }


def refresh_retention_deadlines(retention_days: int) -> int:
    """给终态记录写入可索引的清理时间；策略改变时统一重算。"""

    ensure_schema()
    status_placeholders = ", ".join(["%s"] * len(RETENTION_TERMINAL_STATUSES))
    safe_days = max(1, int(retention_days))
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                f"""
                UPDATE tos_activity_records
                SET retention_at = DATE_ADD(
                      COALESCE(finished_at, updated_at, created_at),
                      INTERVAL %s DAY
                    ),
                    retention_policy_days = %s
                WHERE retention_hold = 0
                  AND status IN ({status_placeholders})
                  AND (retention_at IS NULL OR retention_policy_days IS NULL
                       OR retention_policy_days <> %s)
                """,
                (safe_days, safe_days, *RETENTION_TERMINAL_STATUSES, safe_days),
            )
            updated = int(cursor.rowcount or 0)
        connection.commit()
    return updated


def stage_expired_activities(
    *,
    retention_days: int,
    limit: int,
    scope: DataScope,
) -> dict[str, int]:
    """锁定并事务化清理一批到期活动，非终态或仍可恢复的批次不会进入候选集。"""

    ensure_schema()
    safe_limit = max(1, min(int(limit), 1000))
    condition, condition_params = _eligible_activity_condition("ar", retention_days)
    with mysql_connection() as connection:
        try:
            with connection.cursor() as cursor:
                cursor.execute(
                    f"""
                    SELECT ar.activity_id
                    FROM tos_activity_records ar
                    WHERE {condition}
                    ORDER BY COALESCE(ar.retention_at, ar.finished_at, ar.updated_at, ar.created_at), ar.id
                    LIMIT %s
                    """,
                    (*condition_params, safe_limit),
                )
                candidate_ids = _row_text_values(cursor.fetchall() or [], "activity_id")
                if not candidate_ids:
                    connection.commit()
                    return _delete_result(requested_count=0)

                placeholders = ", ".join(["%s"] * len(candidate_ids))
                _lock_tombstones(cursor, candidate_ids)
                cursor.execute(
                    f"""
                    SELECT ar.activity_id
                    FROM tos_activity_records ar
                    WHERE ar.activity_id IN ({placeholders})
                      AND {condition}
                    ORDER BY ar.activity_id
                    FOR UPDATE SKIP LOCKED
                    """,
                    (*candidate_ids, *condition_params),
                )
                matched_ids = _row_text_values(cursor.fetchall() or [], "activity_id")
                result = _stage_locked_activity_deletion(cursor, matched_ids, scope)
            connection.commit()
        except BaseException:
            connection.rollback()
            raise
    return result


def stage_expired_standalone_batches(
    *,
    retention_days: int,
    limit: int,
    scope: DataScope,
) -> dict[str, int]:
    """清理没有活动主记录的终态批次，覆盖未绑定 run_id 的历史上传。"""

    ensure_schema()
    safe_limit = max(1, min(int(limit), 1000))
    condition, condition_params = _eligible_standalone_batch_condition("b", retention_days)
    with mysql_connection() as connection:
        try:
            with connection.cursor() as cursor:
                cursor.execute(
                    f"""
                    SELECT b.batch_id
                    FROM tos_automation_batches b
                    WHERE {condition}
                    ORDER BY b.updated_at, b.batch_id
                    LIMIT %s
                    """,
                    (*condition_params, safe_limit),
                )
                candidate_ids = _row_text_values(cursor.fetchall() or [], "batch_id")
                if not candidate_ids:
                    connection.commit()
                    return _delete_result(requested_count=0)

                placeholders = ", ".join(["%s"] * len(candidate_ids))
                _lock_tombstones(cursor, candidate_ids)
                cursor.execute(
                    f"""
                    SELECT b.batch_id, b.run_id, b.bucket, b.source_file_json, b.checkpoint_json
                    FROM tos_automation_batches b
                    WHERE b.batch_id IN ({placeholders})
                      AND {condition}
                    ORDER BY b.batch_id
                    FOR UPDATE SKIP LOCKED
                    """,
                    (*candidate_ids, *condition_params),
                )
                batch_rows = cursor.fetchall() or []
                result = _stage_locked_batch_deletion(cursor, batch_rows, scope)
            connection.commit()
        except BaseException:
            connection.rollback()
            raise
    return result


def sync_pending_batch_artifact_references(*, limit: int = 500) -> dict[str, int | bool]:
    """把批次 JSON 内的对象位置补录到 tos_activity_files，保证共享引用检查可靠。"""

    ensure_schema()
    safe_limit = max(1, min(int(limit), 1000))
    with mysql_connection() as connection:
        try:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT batch_id, run_id, bucket, source_file_json, checkpoint_json
                    FROM tos_automation_batches
                    WHERE artifact_refs_synced_at IS NULL
                    ORDER BY updated_at, batch_id
                    LIMIT %s
                    FOR UPDATE SKIP LOCKED
                    """,
                    (safe_limit,),
                )
                batch_rows = cursor.fetchall() or []
                batch_ids = _row_text_values(batch_rows, "batch_id")
                attempts_by_batch: dict[str, list[dict[str, Any]]] = {}
                if batch_ids:
                    placeholders = ", ".join(["%s"] * len(batch_ids))
                    cursor.execute(
                        f"""
                        SELECT batch_id, result_json
                        FROM tos_automation_batch_attempts
                        WHERE batch_id IN ({placeholders})
                        ORDER BY batch_id, created_at
                        FOR UPDATE
                        """,
                        tuple(batch_ids),
                    )
                    for attempt_row in cursor.fetchall() or []:
                        attempts_by_batch.setdefault(
                            str(attempt_row.get("batch_id") or ""),
                            [],
                        ).append(attempt_row)

                reference_count = 0
                for batch_row in batch_rows:
                    batch_id = str(batch_row.get("batch_id") or "")
                    owner_id = str(batch_row.get("run_id") or "").strip() or batch_id
                    references = _batch_object_references(
                        batch_row,
                        attempts_by_batch.get(batch_id, []),
                    )
                    for reference in references:
                        _insert_artifact_reference(cursor, owner_id, reference)
                    reference_count += len(references)
                    cursor.execute(
                        """
                        UPDATE tos_automation_batches
                        SET artifact_refs_synced_at = CURRENT_TIMESTAMP
                        WHERE batch_id = %s
                        """,
                        (batch_id,),
                    )

                cursor.execute(
                    "SELECT EXISTS(SELECT 1 FROM tos_automation_batches WHERE artifact_refs_synced_at IS NULL) AS has_more"
                )
                has_more = bool(int((cursor.fetchone() or {}).get("has_more") or 0))
            connection.commit()
        except BaseException:
            connection.rollback()
            raise
    return {
        "syncedBatchCount": len(batch_rows),
        "syncedReferenceCount": reference_count,
        "hasMore": has_more,
    }


@contextmanager
def retention_scan_lock() -> Iterator[bool]:
    """使用 MySQL 命名锁保证多后端实例只运行一个保留期扫描器。"""

    ensure_schema()
    # 命名锁必须跨越整个扫描周期。这里使用独立连接，避免占用连接池后在
    # pool_size=1 的部署中让扫描器等待自己的锁连接。
    config = get_mysql_config()
    try:
        import pymysql
    except ImportError as exc:  # pragma: no cover - 与 mysql_store 的依赖检查一致
        raise RuntimeError("PyMySQL is required for retention locking.") from exc
    connection = pymysql.connect(
        host=config["host"],
        port=int(config["port"]),
        user=config["username"],
        password=config["password"],
        database=config["database"],
        charset=config["charset"],
        connect_timeout=int(config["connect_timeout"]),
        read_timeout=int(config["read_timeout"]),
        write_timeout=int(config["write_timeout"]),
        cursorclass=pymysql.cursors.DictCursor,
        autocommit=True,
    )
    try:
        with connection.cursor() as cursor:
            cursor.execute("SELECT GET_LOCK(%s, 0) AS acquired", (RETENTION_SCAN_LOCK_NAME,))
            acquired = int((cursor.fetchone() or {}).get("acquired") or 0) == 1
            try:
                yield acquired
            finally:
                if acquired:
                    cursor.execute("SELECT RELEASE_LOCK(%s)", (RETENTION_SCAN_LOCK_NAME,))
    finally:
        connection.close()


def create_retention_run(
    *,
    trigger_type: str,
    triggered_by: str,
    dry_run: bool,
    retention_days: int,
    cutoff_at: datetime,
    preview: dict[str, int],
) -> str:
    ensure_schema()
    run_id = str(uuid.uuid4())
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                INSERT INTO tos_download_retention_runs
                  (run_id, trigger_type, triggered_by, status, dry_run, retention_days,
                   cutoff_at, eligible_activity_count, eligible_batch_count, releasable_bytes)
                VALUES (%s, %s, %s, 'running', %s, %s, %s, %s, %s, %s)
                """,
                (
                    run_id,
                    trigger_type[:24],
                    triggered_by[:64] or "system",
                    1 if dry_run else 0,
                    int(retention_days),
                    cutoff_at,
                    int(preview.get("eligibleActivityCount") or 0),
                    int(preview.get("eligibleBatchCount") or 0),
                    int(preview.get("releasableBytes") or 0),
                ),
            )
        connection.commit()
    return run_id


def finish_retention_run(
    run_id: str,
    *,
    status: str,
    deleted_activity_count: int = 0,
    deleted_batch_count: int = 0,
    deleted_file_count: int = 0,
    cleanup_queued_count: int = 0,
    error_message: str = "",
) -> None:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                UPDATE tos_download_retention_runs
                SET status = %s,
                    deleted_activity_count = %s,
                    deleted_batch_count = %s,
                    deleted_file_count = %s,
                    cleanup_queued_count = %s,
                    error_message = NULLIF(%s, ''),
                    finished_at = CURRENT_TIMESTAMP
                WHERE run_id = %s
                """,
                (
                    status[:24],
                    max(0, int(deleted_activity_count)),
                    max(0, int(deleted_batch_count)),
                    max(0, int(deleted_file_count)),
                    max(0, int(cleanup_queued_count)),
                    str(error_message or "")[:2000],
                    run_id,
                ),
            )
        connection.commit()


def read_retention_runtime_status() -> dict[str, Any]:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT run_id, trigger_type, triggered_by, status, dry_run, retention_days,
                       cutoff_at, eligible_activity_count, eligible_batch_count,
                       deleted_activity_count, deleted_batch_count, deleted_file_count,
                       cleanup_queued_count, releasable_bytes, error_message,
                       started_at, finished_at
                FROM tos_download_retention_runs
                ORDER BY started_at DESC, run_id DESC
                LIMIT 1
                """
            )
            last_run = cursor.fetchone()
            cursor.execute(
                """
                SELECT
                  SUM(status IN ('pending', 'processing')) AS pending_count,
                  SUM(status = 'failed') AS failed_count,
                  MIN(CASE WHEN status IN ('pending', 'processing', 'failed') THEN created_at END)
                    AS oldest_pending_at
                FROM tos_object_cleanup_jobs
                """
            )
            cleanup_queue = cursor.fetchone() or {}
    return {"lastRun": last_run, "cleanupQueue": cleanup_queue}


def prune_retention_housekeeping() -> dict[str, int]:
    """删除已完成的队列审计和过期墓碑；失败任务始终保留。"""

    ensure_schema()
    result = {"cleanupJobs": 0, "tombstones": 0, "retentionRuns": 0}
    with mysql_connection() as connection:
        try:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    DELETE FROM tos_object_cleanup_jobs
                    WHERE status = 'done'
                      AND completed_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 30 DAY)
                    LIMIT 1000
                    """
                )
                result["cleanupJobs"] = int(cursor.rowcount or 0)
                cursor.execute(
                    """
                    DELETE FROM tos_activity_deletion_tombstones
                    WHERE activity_id IN (
                      SELECT activity_id FROM (
                        SELECT t.activity_id
                        FROM tos_activity_deletion_tombstones t
                        LEFT JOIN tos_activity_records ar ON ar.activity_id = t.activity_id
                        LEFT JOIN tos_automation_batches b
                          ON b.batch_id = t.activity_id OR b.run_id = t.activity_id
                        LEFT JOIN tos_activity_files af ON af.activity_id = t.activity_id
                        WHERE t.deleted_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 365 DAY)
                          AND ar.activity_id IS NULL AND b.batch_id IS NULL AND af.file_id IS NULL
                        LIMIT 1000
                      ) expired_tombstones
                    )
                    """
                )
                result["tombstones"] = int(cursor.rowcount or 0)
                cursor.execute(
                    """
                    DELETE FROM tos_download_retention_runs
                    WHERE started_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 180 DAY)
                      AND status <> 'running'
                    LIMIT 1000
                    """
                )
                result["retentionRuns"] = int(cursor.rowcount or 0)
            connection.commit()
        except BaseException:
            connection.rollback()
            raise
    return result


def _stage_locked_activity_deletion(
    cursor: Any,
    matched_ids: list[str],
    scope: DataScope,
) -> dict[str, int]:
    if not matched_ids:
        return _delete_result(requested_count=0)

    matched_placeholders = ", ".join(["%s"] * len(matched_ids))
    cursor.execute(
        f"""
        SELECT batch_id, run_id, bucket, source_file_json, checkpoint_json
        FROM tos_automation_batches
        WHERE run_id IN ({matched_placeholders}) OR batch_id IN ({matched_placeholders})
        ORDER BY batch_id
        """,
        (*matched_ids, *matched_ids),
    )
    candidate_batch_rows = cursor.fetchall() or []
    candidate_batch_ids = _row_text_values(candidate_batch_rows, "batch_id")
    _lock_tombstones(cursor, candidate_batch_ids)
    batch_rows: list[dict[str, Any]] = []
    if candidate_batch_ids:
        batch_placeholders = ", ".join(["%s"] * len(candidate_batch_ids))
        cursor.execute(
            f"""
            SELECT batch_id, run_id, bucket, source_file_json, checkpoint_json
            FROM tos_automation_batches
            WHERE batch_id IN ({batch_placeholders})
            ORDER BY batch_id
            FOR UPDATE
            """,
            tuple(candidate_batch_ids),
        )
        batch_rows = cursor.fetchall() or []

    tombstone_ids = sorted(set(matched_ids + _row_text_values(batch_rows, "batch_id")))
    _upsert_tombstones(cursor, tombstone_ids, scope)
    attempt_rows = _lock_batch_attempts(cursor, _row_text_values(batch_rows, "batch_id"))
    owner_ids = sorted(set(matched_ids + _row_text_values(batch_rows, "batch_id")))
    file_rows = _lock_activity_files(cursor, owner_ids)
    reference_rows = list(file_rows)
    reference_rows.extend(_object_reference_rows(batch_rows, attempt_rows))
    queued_count = _enqueue_cleanup_jobs(cursor, reference_rows)

    deleted_batch_count = _delete_batches(cursor, _row_text_values(batch_rows, "batch_id"))
    deleted_file_count = _delete_activity_files(cursor, owner_ids)
    cursor.execute(
        f"DELETE FROM tos_activity_records WHERE activity_id IN ({matched_placeholders})",
        tuple(matched_ids),
    )
    deleted_activity_count = int(cursor.rowcount or 0)
    return _delete_result(
        requested_count=len(matched_ids),
        deleted_activity_count=deleted_activity_count,
        deleted_batch_count=deleted_batch_count,
        deleted_file_count=deleted_file_count,
        queued_object_count=queued_count,
    )


def _stage_locked_batch_deletion(
    cursor: Any,
    batch_rows: list[dict[str, Any]],
    scope: DataScope,
) -> dict[str, int]:
    batch_ids = _row_text_values(batch_rows, "batch_id")
    if not batch_ids:
        return _delete_result(requested_count=0)
    run_ids = [
        value for value in _row_text_values(batch_rows, "run_id") if value
    ]
    tombstone_ids = sorted(set(batch_ids + run_ids))
    _lock_tombstones(cursor, tombstone_ids)
    _upsert_tombstones(cursor, tombstone_ids, scope)
    attempt_rows = _lock_batch_attempts(cursor, batch_ids)
    owner_ids = sorted(set(batch_ids + run_ids))
    file_rows = _lock_activity_files(cursor, owner_ids)
    reference_rows = list(file_rows)
    reference_rows.extend(_object_reference_rows(batch_rows, attempt_rows))
    queued_count = _enqueue_cleanup_jobs(cursor, reference_rows)
    deleted_batch_count = _delete_batches(cursor, batch_ids)
    deleted_file_count = _delete_activity_files(cursor, owner_ids)
    return _delete_result(
        requested_count=len(batch_ids),
        deleted_batch_count=deleted_batch_count,
        deleted_file_count=deleted_file_count,
        queued_object_count=queued_count,
    )


def _eligible_activity_condition(alias: str, retention_days: int) -> tuple[str, list[Any]]:
    safe_days = max(1, int(retention_days))
    statuses = ", ".join(["%s"] * len(RETENTION_TERMINAL_STATUSES))
    batch_statuses = ", ".join(["%s"] * len(RETENTION_TERMINAL_STATUSES))
    return (
        f"""
        {alias}.retention_hold = 0
        AND {alias}.status IN ({statuses})
        AND CASE
              WHEN {alias}.retention_at IS NOT NULL AND {alias}.retention_policy_days = %s
                THEN {alias}.retention_at
              ELSE DATE_ADD(
                COALESCE({alias}.finished_at, {alias}.updated_at, {alias}.created_at),
                INTERVAL %s DAY
              )
            END <= UTC_TIMESTAMP()
        AND NOT EXISTS (
          SELECT 1
          FROM tos_automation_batches retention_batch
          WHERE (retention_batch.run_id = {alias}.activity_id
                 OR retention_batch.batch_id = {alias}.activity_id)
            AND (
              retention_batch.status NOT IN ({batch_statuses})
              OR DATE_ADD(retention_batch.updated_at, INTERVAL %s DAY) > UTC_TIMESTAMP()
            )
        )
        """.strip(),
        [
            *RETENTION_TERMINAL_STATUSES,
            safe_days,
            safe_days,
            *RETENTION_TERMINAL_STATUSES,
            safe_days,
        ],
    )


def _eligible_standalone_batch_condition(alias: str, retention_days: int) -> tuple[str, list[Any]]:
    safe_days = max(1, int(retention_days))
    statuses = ", ".join(["%s"] * len(RETENTION_TERMINAL_STATUSES))
    return (
        f"""
        {alias}.status IN ({statuses})
        AND DATE_ADD({alias}.updated_at, INTERVAL %s DAY) <= UTC_TIMESTAMP()
        AND (
          NOT EXISTS (
            SELECT 1 FROM tos_activity_records retention_activity
            WHERE retention_activity.activity_id = {alias}.batch_id
               OR retention_activity.activity_id = {alias}.run_id
          )
        )
        """.strip(),
        [*RETENTION_TERMINAL_STATUSES, safe_days],
    )


def _lock_tombstones(cursor: Any, activity_ids: list[str]) -> None:
    normalized_ids = sorted(set(value for value in activity_ids if value))
    if not normalized_ids:
        return
    placeholders = ", ".join(["%s"] * len(normalized_ids))
    cursor.execute(
        f"""
        SELECT activity_id
        FROM tos_activity_deletion_tombstones
        WHERE activity_id IN ({placeholders})
        ORDER BY activity_id
        FOR UPDATE
        """,
        tuple(normalized_ids),
    )
    cursor.fetchall()


def _upsert_tombstones(cursor: Any, activity_ids: list[str], scope: DataScope) -> None:
    for activity_id in sorted(set(value for value in activity_ids if value)):
        cursor.execute(
            """
            INSERT INTO tos_activity_deletion_tombstones
              (activity_id, tenant_id, requested_by, requested_by_username)
            VALUES (%s, %s, %s, %s)
            ON DUPLICATE KEY UPDATE
              tenant_id = VALUES(tenant_id),
              requested_by = VALUES(requested_by),
              requested_by_username = VALUES(requested_by_username),
              deleted_at = CURRENT_TIMESTAMP
            """,
            (
                activity_id,
                scope.tenant_id or None,
                scope.user_id or None,
                scope.username or None,
            ),
        )


def _lock_batch_attempts(cursor: Any, batch_ids: list[str]) -> list[dict[str, Any]]:
    if not batch_ids:
        return []
    placeholders = ", ".join(["%s"] * len(batch_ids))
    cursor.execute(
        f"""
        SELECT attempt_id, batch_id, result_json
        FROM tos_automation_batch_attempts
        WHERE batch_id IN ({placeholders})
        ORDER BY batch_id, attempt_id
        FOR UPDATE
        """,
        tuple(batch_ids),
    )
    return cursor.fetchall() or []


def _lock_activity_files(cursor: Any, owner_ids: list[str]) -> list[dict[str, Any]]:
    if not owner_ids:
        return []
    placeholders = ", ".join(["%s"] * len(owner_ids))
    cursor.execute(
        f"""
        SELECT file_id, activity_id, bucket, object_key
        FROM tos_activity_files
        WHERE activity_id IN ({placeholders})
        ORDER BY activity_id, file_id
        FOR UPDATE
        """,
        tuple(owner_ids),
    )
    return cursor.fetchall() or []


def _delete_batches(cursor: Any, batch_ids: list[str]) -> int:
    if not batch_ids:
        return 0
    placeholders = ", ".join(["%s"] * len(batch_ids))
    cursor.execute(
        f"DELETE FROM tos_automation_batch_attempts WHERE batch_id IN ({placeholders})",
        tuple(batch_ids),
    )
    cursor.execute(
        f"DELETE FROM tos_automation_batches WHERE batch_id IN ({placeholders})",
        tuple(batch_ids),
    )
    return int(cursor.rowcount or 0)


def _delete_activity_files(cursor: Any, owner_ids: list[str]) -> int:
    if not owner_ids:
        return 0
    placeholders = ", ".join(["%s"] * len(owner_ids))
    cursor.execute(
        f"DELETE FROM tos_activity_files WHERE activity_id IN ({placeholders})",
        tuple(owner_ids),
    )
    return int(cursor.rowcount or 0)


def _object_reference_rows(
    batch_rows: list[dict[str, Any]],
    attempt_rows: list[dict[str, Any]],
) -> list[dict[str, str]]:
    attempts_by_batch: dict[str, list[dict[str, Any]]] = {}
    for attempt_row in attempt_rows:
        attempts_by_batch.setdefault(str(attempt_row.get("batch_id") or ""), []).append(attempt_row)
    result: list[dict[str, str]] = []
    for batch_row in batch_rows:
        result.extend(
            {
                "bucket": str(reference.get("bucket") or ""),
                "object_key": str(reference.get("object_key") or ""),
            }
            for reference in _batch_object_references(
                batch_row,
                attempts_by_batch.get(str(batch_row.get("batch_id") or ""), []),
            )
        )
    return result


def _batch_object_references(
    batch_row: dict[str, Any],
    attempt_rows: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    default_bucket = str(batch_row.get("bucket") or "").strip()
    references: list[dict[str, Any]] = []
    references.extend(
        _extract_object_references(
            _safe_json_value(batch_row.get("source_file_json")),
            default_bucket=default_bucket,
            default_role="source_excel",
        )
    )
    references.extend(
        _extract_object_references(
            _safe_json_value(batch_row.get("checkpoint_json")),
            default_bucket=default_bucket,
            default_role="batch_artifact",
        )
    )
    for attempt_row in attempt_rows:
        references.extend(
            _extract_object_references(
                _safe_json_value(attempt_row.get("result_json")),
                default_bucket=default_bucket,
                default_role="batch_artifact",
            )
        )
    unique: dict[tuple[str, str], dict[str, Any]] = {}
    for reference in references:
        key = (
            str(reference.get("bucket") or ""),
            str(reference.get("object_key") or ""),
        )
        if key[0] and key[1]:
            existing = unique.get(key)
            if existing is None:
                unique[key] = dict(reference)
                continue
            existing["file_size"] = max(
                _safe_nonnegative_int(existing.get("file_size")),
                _safe_nonnegative_int(reference.get("file_size")),
            )
            for field in ("file_name", "file_role", "content_type", "sha256"):
                if not str(existing.get(field) or "").strip() and str(
                    reference.get(field) or ""
                ).strip():
                    existing[field] = reference[field]
    return list(unique.values())


def _extract_object_references(
    value: Any,
    *,
    default_bucket: str,
    default_role: str,
) -> list[dict[str, Any]]:
    result: list[dict[str, Any]] = []

    def visit(node: Any) -> None:
        if isinstance(node, dict):
            object_key = str(node.get("objectKey") or node.get("object_key") or "").strip()
            bucket = str(node.get("bucket") or default_bucket or "").strip()
            if bucket and object_key:
                file_name = str(
                    node.get("originalFilename")
                    or node.get("original_filename")
                    or node.get("fileName")
                    or node.get("file_name")
                    or node.get("filename")
                    or object_key.rsplit("/", 1)[-1]
                )
                result.append({
                    "bucket": bucket,
                    "object_key": object_key,
                    "file_name": file_name[:255],
                    "file_role": str(
                        node.get("fileRole") or node.get("file_role") or default_role
                    )[:64],
                    "content_type": str(
                        node.get("contentType") or node.get("content_type") or ""
                    )[:128],
                    "file_size": _safe_nonnegative_int(
                        node.get("fileSize") or node.get("file_size")
                    ),
                    "sha256": str(node.get("sha256") or "")[:64],
                })
            for child in node.values():
                visit(child)
        elif isinstance(node, list):
            for child in node:
                visit(child)

    visit(value)
    return result


def _insert_artifact_reference(
    cursor: Any,
    owner_id: str,
    reference: dict[str, Any],
) -> None:
    cursor.execute(
        """
        INSERT INTO tos_activity_files
          (activity_id, file_role, file_role_label, storage_provider,
           bucket, object_key, file_name, content_type, file_size, sha256)
        VALUES (%s, %s, %s, 'minio', %s, %s, %s, %s, %s, %s)
        ON DUPLICATE KEY UPDATE
          bucket = VALUES(bucket), object_key = VALUES(object_key),
          content_type = IF(VALUES(content_type) <> '', VALUES(content_type), content_type),
          file_size = IF(VALUES(file_size) > 0, VALUES(file_size), file_size),
          sha256 = IF(VALUES(sha256) <> '', VALUES(sha256), sha256)
        """,
        (
            owner_id,
            str(reference.get("file_role") or "batch_artifact")[:64],
            "批次文件",
            str(reference.get("bucket") or ""),
            str(reference.get("object_key") or ""),
            str(reference.get("file_name") or "")[:255],
            str(reference.get("content_type") or "")[:128],
            max(0, int(reference.get("file_size") or 0)),
            str(reference.get("sha256") or "")[:64],
        ),
    )


def _safe_json_value(raw_value: Any) -> Any:
    if isinstance(raw_value, (dict, list)):
        return raw_value
    if not raw_value:
        return {}
    try:
        return json.loads(str(raw_value))
    except (TypeError, ValueError, json.JSONDecodeError):
        return {}


def _safe_nonnegative_int(value: Any) -> int:
    try:
        return max(0, int(value or 0))
    except (TypeError, ValueError):
        return 0


def _row_text_values(rows: list[dict[str, Any]], key: str) -> list[str]:
    return [
        value
        for value in (str(row.get(key) or "").strip() for row in rows)
        if value
    ]


def claim_cleanup_jobs(
    *,
    limit: int = 500,
    stale_after_seconds: int = 300,
) -> tuple[str, list[dict[str, Any]]]:
    """以 claim token 领取一批任务，支持多个后端进程并发执行。"""

    ensure_schema()
    safe_limit = max(1, min(int(limit), 1000))
    stale_before = datetime.utcnow() - timedelta(seconds=max(30, stale_after_seconds))
    claim_token = str(uuid.uuid4())
    with mysql_connection() as connection:
        try:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT cleanup_id, bucket, object_key, attempt_count
                    FROM tos_object_cleanup_jobs
                    WHERE (
                      status IN ('pending', 'failed') AND available_at <= CURRENT_TIMESTAMP
                    ) OR (
                      status = 'processing' AND locked_at < %s
                    )
                    ORDER BY cleanup_id
                    LIMIT %s
                    FOR UPDATE SKIP LOCKED
                    """,
                    (stale_before, safe_limit),
                )
                rows = cursor.fetchall() or []
                cleanup_ids = [int(row.get("cleanup_id") or 0) for row in rows]
                if cleanup_ids:
                    job_placeholders = ", ".join(["%s"] * len(cleanup_ids))
                    cursor.execute(
                        f"""
                        UPDATE tos_object_cleanup_jobs
                        SET status = 'processing',
                            attempt_count = attempt_count + 1,
                            locked_at = CURRENT_TIMESTAMP,
                            claim_token = %s,
                            last_error = NULL
                        WHERE cleanup_id IN ({job_placeholders})
                        """,
                        (claim_token, *cleanup_ids),
                    )
                    for row in rows:
                        row["attempt_count"] = int(row.get("attempt_count") or 0) + 1
            connection.commit()
        except BaseException:
            connection.rollback()
            raise
    return claim_token, rows


def complete_cleanup_jobs(cleanup_ids: list[int], claim_token: str) -> int:
    normalized_ids = sorted({int(value) for value in cleanup_ids if int(value) > 0})
    if not normalized_ids:
        return 0
    placeholders = ", ".join(["%s"] * len(normalized_ids))
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                f"""
                UPDATE tos_object_cleanup_jobs
                SET status = 'done', completed_at = CURRENT_TIMESTAMP,
                    locked_at = NULL, claim_token = NULL, last_error = NULL
                WHERE cleanup_id IN ({placeholders}) AND claim_token = %s
                """,
                (*normalized_ids, claim_token),
            )
            updated = int(cursor.rowcount or 0)
        connection.commit()
    return updated


def find_referenced_cleanup_job_ids(rows: list[dict[str, Any]]) -> set[int]:
    """返回仍被其他文件记录引用的对象任务，避免误删共享对象。"""

    normalized_rows = [
        row
        for row in rows
        if int(row.get("cleanup_id") or 0) > 0
        and str(row.get("bucket") or "").strip()
        and str(row.get("object_key") or "").strip()
    ]
    if not normalized_rows:
        return set()

    ensure_schema()
    conditions = " OR ".join(["(bucket = %s AND object_key = %s)"] * len(normalized_rows))
    params: list[Any] = []
    for row in normalized_rows:
        params.extend([
            str(row.get("bucket") or "").strip(),
            str(row.get("object_key") or "").strip(),
        ])
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                f"""
                SELECT DISTINCT bucket, object_key
                FROM tos_activity_files
                WHERE {conditions}
                """,
                tuple(params),
            )
            referenced_locations = {
                (str(row.get("bucket") or ""), str(row.get("object_key") or ""))
                for row in (cursor.fetchall() or [])
            }
    return {
        int(row.get("cleanup_id") or 0)
        for row in normalized_rows
        if (
            str(row.get("bucket") or "").strip(),
            str(row.get("object_key") or "").strip(),
        ) in referenced_locations
    }


def fail_cleanup_jobs(
    cleanup_ids: list[int],
    claim_token: str,
    error: str,
    *,
    retry_delay_seconds: int,
) -> int:
    normalized_ids = sorted({int(value) for value in cleanup_ids if int(value) > 0})
    if not normalized_ids:
        return 0
    placeholders = ", ".join(["%s"] * len(normalized_ids))
    available_at = datetime.utcnow() + timedelta(seconds=max(1, retry_delay_seconds))
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                f"""
                UPDATE tos_object_cleanup_jobs
                SET status = 'failed', available_at = %s,
                    locked_at = NULL, claim_token = NULL, last_error = %s
                WHERE cleanup_id IN ({placeholders}) AND claim_token = %s
                """,
                (available_at, str(error or "")[:2000], *normalized_ids, claim_token),
            )
            updated = int(cursor.rowcount or 0)
        connection.commit()
    return updated


def _enqueue_cleanup_jobs(cursor: Any, rows: list[dict[str, Any]]) -> int:
    locations = sorted({
        (str(row.get("bucket") or "").strip(), str(row.get("object_key") or "").strip())
        for row in rows
        if str(row.get("bucket") or "").strip() and str(row.get("object_key") or "").strip()
    })
    for bucket, object_key in locations:
        cleanup_key = hashlib.sha256(f"{bucket}\0{object_key}".encode("utf-8")).hexdigest()
        cursor.execute(
            """
            INSERT INTO tos_object_cleanup_jobs
              (cleanup_key, bucket, object_key, status, available_at)
            VALUES (%s, %s, %s, 'pending', CURRENT_TIMESTAMP)
            ON DUPLICATE KEY UPDATE
              bucket = VALUES(bucket),
              object_key = VALUES(object_key),
              attempt_count = IF(status = 'processing', attempt_count, 0),
              available_at = IF(status = 'processing', available_at, CURRENT_TIMESTAMP),
              locked_at = IF(status = 'processing', locked_at, NULL),
              claim_token = IF(status = 'processing', claim_token, NULL),
              last_error = IF(status = 'processing', last_error, NULL),
              completed_at = IF(status = 'processing', completed_at, NULL),
              status = IF(status = 'processing', status, 'pending')
            """,
            (cleanup_key, bucket, object_key),
        )
    return len(locations)


def _delete_result(
    *,
    requested_count: int,
    deleted_activity_count: int = 0,
    deleted_batch_count: int = 0,
    deleted_file_count: int = 0,
    queued_object_count: int = 0,
    already_deleted_count: int = 0,
) -> dict[str, int]:
    deleted_count = deleted_activity_count or deleted_batch_count or deleted_file_count
    return {
        "requestedCount": requested_count,
        "deletedCount": deleted_count,
        "deletedActivityCount": deleted_activity_count,
        "deletedBatchCount": deleted_batch_count,
        "deletedFileCount": deleted_file_count,
        "cleanupQueuedCount": queued_object_count,
        "deletedObjectCount": 0,
        "alreadyDeletedCount": already_deleted_count,
    }


def delete_files(file_ids: list[int], scope: DataScope) -> int:
    """在同一事务中删除管理员范围内的文件记录。"""

    normalized_ids = _normalize_file_ids(file_ids)
    if not normalized_ids:
        return 0

    ensure_schema()
    placeholders = ", ".join(["%s"] * len(normalized_ids))
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            scope_sql, scope_params = _scope_condition(scope, "ar")
            cursor.execute(
                f"""
                DELETE af
                FROM tos_activity_files af
                INNER JOIN tos_activity_records ar ON ar.activity_id = af.activity_id
                WHERE af.file_id IN ({placeholders})
                  {scope_sql}
                """,
                (*normalized_ids, *scope_params),
            )
            deleted_count = int(cursor.rowcount or 0)
        connection.commit()
    return deleted_count


def delete_activities(activity_ids: list[str], scope: DataScope) -> tuple[int, int]:
    """事务删除执行记录及其关联文件，避免留下下载中心孤儿行。"""

    normalized_ids = _normalize_activity_ids(activity_ids)
    if not normalized_ids:
        return 0, 0

    ensure_schema()
    placeholders = ", ".join(["%s"] * len(normalized_ids))
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            scope_sql, scope_params = _scope_condition(scope, "ar")
            cursor.execute(
                f"""
                SELECT ar.activity_id
                FROM tos_activity_records ar
                WHERE ar.activity_id IN ({placeholders})
                  {scope_sql}
                FOR UPDATE
                """,
                (*normalized_ids, *scope_params),
            )
            matched_ids = [str(row.get("activity_id") or "") for row in (cursor.fetchall() or [])]
            if not matched_ids:
                connection.commit()
                return 0, 0

            matched_placeholders = ", ".join(["%s"] * len(matched_ids))
            cursor.execute(
                f"DELETE FROM tos_activity_files WHERE activity_id IN ({matched_placeholders})",
                tuple(matched_ids),
            )
            deleted_file_count = int(cursor.rowcount or 0)
            cursor.execute(
                f"DELETE FROM tos_activity_records WHERE activity_id IN ({matched_placeholders})",
                tuple(matched_ids),
            )
            deleted_activity_count = int(cursor.rowcount or 0)
        connection.commit()
    return deleted_activity_count, deleted_file_count


def read_summary(
    filters: DownloadCenterFilters,
    scope: DataScope,
    *,
    view: str,
    today_from: datetime,
    today_to: datetime,
) -> dict[str, Any]:
    """按当前视图与筛选条件读取顶部汇总，确保与分页列表口径一致。"""

    ensure_schema()
    if view == "files":
        file_where, file_params = _build_file_where(filters, scope)
        query = f"""
            SELECT
              COUNT(DISTINCT ar.activity_id) AS total_activities,
              COUNT(DISTINCT ar.module_id) AS module_count,
              COALESCE(SUM(
                CASE
                  WHEN af.created_at >= FROM_UNIXTIME(%s)
                   AND af.created_at < FROM_UNIXTIME(%s)
                  THEN 1 ELSE 0
                END
              ), 0) AS today_new,
              COUNT(*) AS downloadable_files,
              COALESCE(SUM(
                CASE WHEN ar.status IN ('failed', 'error', 'dead') THEN 1 ELSE 0 END
              ), 0) AS failed_activities
            FROM tos_activity_files af
            INNER JOIN tos_activity_records ar ON ar.activity_id = af.activity_id
            {file_where}
        """
        query_params = (
            _datetime_to_epoch(today_from),
            _datetime_to_epoch(today_to),
            *file_params,
        )
    else:
        activity_where, activity_params = _build_activity_where(filters, scope)
        downloadable_where = _append_where_condition(
            activity_where,
            "af.bucket <> '' AND af.object_key <> ''",
        )
        query = f"""
            SELECT
              COUNT(*) AS total_activities,
              COUNT(DISTINCT ar.module_id) AS module_count,
              COALESCE(SUM(
                CASE WHEN ar.created_at >= %s AND ar.created_at < %s THEN 1 ELSE 0 END
              ), 0) AS today_new,
              (
                SELECT COUNT(*)
                FROM tos_activity_files af
                INNER JOIN tos_activity_records ar_download
                  ON ar_download.activity_id = af.activity_id
                {downloadable_where.replace('ar.', 'ar_download.')}
              ) AS downloadable_files,
              COALESCE(SUM(
                CASE WHEN ar.status IN ('failed', 'error', 'dead') THEN 1 ELSE 0 END
              ), 0) AS failed_activities
            FROM tos_activity_records ar
            {activity_where}
        """
        query_params = (
            today_from,
            today_to,
            *activity_params,
            *activity_params,
        )

    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(query, query_params)
            return cursor.fetchone() or {}


def _module_filter_options(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    modules_by_id: dict[str, dict[str, Any]] = {}
    for row in rows:
        module_id = str(row.get("value") or "").strip()
        if not module_id:
            continue
        option = modules_by_id.setdefault(
            module_id,
            {
                "value": module_id,
                "label": str(row.get("label") or module_id),
                "workspaceIds": [],
            },
        )
        workspace_id = str(row.get("workspace_id") or "").strip()
        if workspace_id and workspace_id not in option["workspaceIds"]:
            option["workspaceIds"].append(workspace_id)

    modules = list(modules_by_id.values())
    for option in modules:
        option["workspaceIds"].sort(key=str.casefold)
    return sorted(modules, key=lambda option: str(option["label"]).casefold())


def list_filter_options(scope: DataScope) -> dict[str, Any]:
    """读取下载中心筛选项，避免前端根据当前页猜测可选值。"""

    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            activity_scope_sql, activity_scope_params = _scope_condition(scope, "ar")
            cursor.execute(
                f"""
                SELECT ar.module_id AS value,
                       ar.person_id AS workspace_id,
                       COALESCE(NULLIF(MAX(tm.module_name), ''), NULLIF(MAX(ar.activity_name), ''), ar.module_id)
                         AS label
                FROM tos_activity_records ar
                LEFT JOIN tos_modules tm ON tm.module_id = ar.module_id
                WHERE 1=1 {activity_scope_sql}
                GROUP BY ar.module_id, ar.person_id
                ORDER BY label ASC, ar.person_id ASC
                """,
                activity_scope_params,
            )
            modules = _module_filter_options(cursor.fetchall() or [])
            cursor.execute(
                f"""
                SELECT DISTINCT ar.source_system AS value
                FROM tos_activity_records ar
                WHERE ar.source_system <> '' {activity_scope_sql}
                ORDER BY ar.source_system ASC
                """,
                activity_scope_params,
            )
            source_systems = [
                str(row.get("value") or "")
                for row in (cursor.fetchall() or [])
                if str(row.get("value") or "").strip()
            ]
            cursor.execute(
                f"""
                SELECT DISTINCT ar.activity_type AS value
                FROM tos_activity_records ar
                WHERE ar.activity_type <> '' {activity_scope_sql}
                ORDER BY ar.activity_type ASC
                """,
                activity_scope_params,
            )
            activity_types = [
                str(row.get("value") or "")
                for row in (cursor.fetchall() or [])
                if str(row.get("value") or "").strip()
            ]
            cursor.execute(
                f"""
                SELECT DISTINCT ar.person_id AS value
                FROM tos_activity_records ar
                WHERE ar.person_id <> '' {activity_scope_sql}
                ORDER BY ar.person_id ASC
                """,
                activity_scope_params,
            )
            people = [
                str(row.get("value") or "")
                for row in (cursor.fetchall() or [])
                if str(row.get("value") or "").strip()
            ]
            cursor.execute(
                f"""
                SELECT DISTINCT af.storage_provider AS value
                FROM tos_activity_files af
                INNER JOIN tos_activity_records ar ON ar.activity_id = af.activity_id
                WHERE af.storage_provider <> '' {activity_scope_sql}
                ORDER BY af.storage_provider ASC
                """,
                activity_scope_params,
            )
            storage_providers = [
                str(row.get("value") or "")
                for row in (cursor.fetchall() or [])
                if str(row.get("value") or "").strip()
            ]
    return {
        "modules": modules,
        "people": people,
        "activityTypes": activity_types,
        "sourceSystems": source_systems,
        "storageProviders": storage_providers,
    }


def _build_activity_where(
    filters: DownloadCenterFilters,
    scope: DataScope | None = None,
) -> tuple[str, list[Any]]:
    conditions: list[str] = []
    params: list[Any] = []
    if scope is not None:
        scope_sql, scope_params = _scope_condition(scope, "ar", leading_and=False)
        if scope_sql:
            conditions.append(scope_sql)
            params.extend(scope_params)
    if filters.module_id:
        conditions.append("ar.module_id = %s")
        params.append(filters.module_id)
    if filters.person_id:
        conditions.append("ar.person_id = %s")
        params.append(filters.person_id)
    if filters.activity_type:
        conditions.append("ar.activity_type = %s")
        params.append(filters.activity_type)
    if filters.status_values:
        placeholders = ", ".join(["%s"] * len(filters.status_values))
        conditions.append(f"ar.status IN ({placeholders})")
        params.extend(filters.status_values)
    if filters.keyword:
        pattern = f"%{filters.keyword}%"
        conditions.append(
            """
            (
              ar.activity_id LIKE %s
              OR ar.activity_name LIKE %s
              OR ar.module_id LIKE %s
              OR ar.message LIKE %s
              OR EXISTS (
                SELECT 1
                FROM tos_activity_files af_keyword
                WHERE af_keyword.activity_id = ar.activity_id
                  AND af_keyword.file_name LIKE %s
              )
            )
            """
        )
        params.extend([pattern, pattern, pattern, pattern, pattern])
    if filters.source_system:
        conditions.append("ar.source_system = %s")
        params.append(filters.source_system)
    if filters.created_from:
        conditions.append("COALESCE(ar.started_at, ar.created_at) >= %s")
        params.append(filters.created_from)
    if filters.created_to:
        conditions.append("COALESCE(ar.started_at, ar.created_at) < %s")
        params.append(filters.created_to)
    return (f"WHERE {' AND '.join(conditions)}" if conditions else ""), params


def _build_file_where(
    filters: DownloadCenterFilters,
    scope: DataScope | None = None,
) -> tuple[str, list[Any]]:
    conditions = ["af.bucket <> ''", "af.object_key <> ''"]
    params: list[Any] = []
    if scope is not None:
        scope_sql, scope_params = _scope_condition(scope, "ar", leading_and=False)
        if scope_sql:
            conditions.append(scope_sql)
            params.extend(scope_params)
    if filters.module_id:
        conditions.append("ar.module_id = %s")
        params.append(filters.module_id)
    if filters.person_id:
        conditions.append("ar.person_id = %s")
        params.append(filters.person_id)
    if filters.activity_type:
        conditions.append("ar.activity_type = %s")
        params.append(filters.activity_type)
    if filters.status_values:
        placeholders = ", ".join(["%s"] * len(filters.status_values))
        conditions.append(f"ar.status IN ({placeholders})")
        params.extend(filters.status_values)
    if filters.keyword:
        pattern = f"%{filters.keyword}%"
        conditions.append(
            "(af.file_name LIKE %s OR ar.activity_id LIKE %s OR ar.activity_name LIKE %s OR ar.module_id LIKE %s)"
        )
        params.extend([pattern, pattern, pattern, pattern])
    if filters.source_system:
        conditions.append("ar.source_system = %s")
        params.append(filters.source_system)
    if filters.storage_provider:
        conditions.append("af.storage_provider = %s")
        params.append(filters.storage_provider)
    if filters.file_type:
        file_type_sql, file_type_params = _file_type_condition(filters.file_type)
        if file_type_sql:
            conditions.append(file_type_sql)
            params.extend(file_type_params)
    if filters.created_from:
        conditions.append("af.created_at >= FROM_UNIXTIME(%s)")
        params.append(_datetime_to_epoch(filters.created_from))
    if filters.created_to:
        conditions.append("af.created_at < FROM_UNIXTIME(%s)")
        params.append(_datetime_to_epoch(filters.created_to))
    return f"WHERE {' AND '.join(conditions)}", params


def _append_where_condition(where_clause: str, condition: str) -> str:
    normalized_where = str(where_clause or "").strip()
    return f"{normalized_where} AND {condition}" if normalized_where else f"WHERE {condition}"


def _scope_condition(
    scope: DataScope,
    alias: str,
    *,
    leading_and: bool = True,
) -> tuple[str, list[Any]]:
    """生成根活动表范围；本地兼容模式不会伪造 tenant 条件。"""

    if scope.is_legacy_all or scope.is_global:
        return "", []
    if not scope.tenant_id:
        raise ValueError("生产数据范围缺少 tenant_id。")
    prefix = "AND " if leading_and else ""
    conditions = [f"{alias}.tenant_id = %s"]
    params: list[Any] = [scope.tenant_id]
    if scope.visibility == "owner":
        if not scope.user_id:
            raise ValueError("本人数据范围缺少 user_id。")
        conditions.append(f"{alias}.actor_user_id = %s")
        params.append(scope.user_id)
    return f"{prefix}{' AND '.join(conditions)}", params


def _normalize_file_ids(file_ids: list[int]) -> list[int]:
    normalized_ids = list(dict.fromkeys(
        int(file_id)
        for file_id in file_ids
        if int(file_id) > 0
    ))
    if len(normalized_ids) > 1000:
        raise ValueError("单次最多处理 1000 个文件。")
    return normalized_ids


def _normalize_activity_ids(activity_ids: list[str]) -> list[str]:
    normalized_ids = list(dict.fromkeys(
        str(activity_id or "").strip()
        for activity_id in activity_ids
        if str(activity_id or "").strip()
    ))
    if len(normalized_ids) > 1000:
        raise ValueError("单次最多处理 1000 条执行记录。")
    return normalized_ids


def _datetime_to_epoch(value: datetime) -> int:
    source = value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)
    return int(source.timestamp())


def _file_type_condition(file_type: str) -> tuple[str, list[Any]]:
    normalized = str(file_type or "").strip().lower()
    extension_groups = {
        "excel": (".xlsx", ".xls", ".xlsm"),
        "pdf": (".pdf",),
        "csv": (".csv",),
        "zip": (".zip", ".rar", ".7z"),
        "图片": (".png", ".jpg", ".jpeg", ".gif", ".webp"),
        "image": (".png", ".jpg", ".jpeg", ".gif", ".webp"),
        "json": (".json",),
    }
    extensions = extension_groups.get(normalized)
    if not extensions:
        return "", []
    clauses = ["LOWER(af.file_name) LIKE %s" for _ in extensions]
    return f"({' OR '.join(clauses)})", [f"%{extension}" for extension in extensions]

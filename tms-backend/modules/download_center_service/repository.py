from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from utils.mysql_store import ensure_schema, mysql_connection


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
    *,
    limit: int,
    offset: int,
) -> list[dict[str, Any]]:
    """分页查询全部执行记录，不加载大字段和文件正文。"""

    ensure_schema()
    where_clause, params = _build_activity_where(filters)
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


def count_activities(filters: DownloadCenterFilters) -> int:
    """统计执行记录数量。"""

    ensure_schema()
    where_clause, params = _build_activity_where(filters)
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


def get_activity(activity_id: str) -> dict[str, Any] | None:
    """读取单条执行记录详情。"""

    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT ar.activity_id,
                       ar.module_id,
                       ar.person_id,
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
                LIMIT 1
                """,
                (activity_id,),
            )
            return cursor.fetchone()


def list_activity_files(activity_id: str) -> list[dict[str, Any]]:
    """读取一条执行记录关联的全部文件。"""

    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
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
                WHERE af.activity_id = %s
                ORDER BY af.created_at ASC, af.file_id ASC
                """,
                (activity_id,),
            )
            return cursor.fetchall() or []


def list_files(
    filters: DownloadCenterFilters,
    *,
    limit: int,
    offset: int,
) -> list[dict[str, Any]]:
    """分页查询可下载文件及其所属执行记录。"""

    ensure_schema()
    where_clause, params = _build_file_where(filters)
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


def count_files(filters: DownloadCenterFilters) -> int:
    """统计可下载文件数量。"""

    ensure_schema()
    where_clause, params = _build_file_where(filters)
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


def get_file(file_id: int) -> dict[str, Any] | None:
    """读取可下载文件及所属执行记录信息。"""

    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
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
                LIMIT 1
                """,
                (file_id,),
            )
            return cursor.fetchone()


def get_files(file_ids: list[int]) -> list[dict[str, Any]]:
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
                """,
                tuple(normalized_ids),
            )
            return cursor.fetchall() or []


def read_summary(*, today_from: datetime, today_to: datetime) -> dict[str, Any]:
    """读取下载中心顶部汇总指标。"""

    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT
                  (SELECT COUNT(*) FROM tos_activity_records) AS total_activities,
                  (SELECT COUNT(DISTINCT module_id) FROM tos_activity_records) AS module_count,
                  (
                    SELECT COUNT(*)
                    FROM tos_activity_records
                    WHERE created_at >= %s AND created_at < %s
                  ) AS today_new,
                  (
                    SELECT COUNT(*)
                    FROM tos_activity_files
                    WHERE bucket <> '' AND object_key <> ''
                  ) AS downloadable_files,
                  (
                    SELECT COUNT(*)
                    FROM tos_activity_records
                    WHERE LOWER(status) IN ('failed', 'error', 'dead')
                  ) AS failed_activities
                """,
                (today_from, today_to),
            )
            return cursor.fetchone() or {}


def list_filter_options() -> dict[str, list[dict[str, str]] | list[str]]:
    """读取下载中心筛选项，避免前端根据当前页猜测可选值。"""

    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT ar.module_id AS value,
                       COALESCE(NULLIF(MAX(tm.module_name), ''), NULLIF(MAX(ar.activity_name), ''), ar.module_id)
                         AS label
                FROM tos_activity_records ar
                LEFT JOIN tos_modules tm ON tm.module_id = ar.module_id
                GROUP BY ar.module_id
                ORDER BY label ASC
                """
            )
            modules = [
                {"value": str(row.get("value") or ""), "label": str(row.get("label") or row.get("value") or "")}
                for row in (cursor.fetchall() or [])
                if str(row.get("value") or "").strip()
            ]
            cursor.execute(
                """
                SELECT DISTINCT source_system AS value
                FROM tos_activity_records
                WHERE source_system <> ''
                ORDER BY source_system ASC
                """
            )
            source_systems = [
                str(row.get("value") or "")
                for row in (cursor.fetchall() or [])
                if str(row.get("value") or "").strip()
            ]
            cursor.execute(
                """
                SELECT DISTINCT activity_type AS value
                FROM tos_activity_records
                WHERE activity_type <> ''
                ORDER BY activity_type ASC
                """
            )
            activity_types = [
                str(row.get("value") or "")
                for row in (cursor.fetchall() or [])
                if str(row.get("value") or "").strip()
            ]
            cursor.execute(
                """
                SELECT DISTINCT person_id AS value
                FROM tos_activity_records
                WHERE person_id <> ''
                ORDER BY person_id ASC
                """
            )
            people = [
                str(row.get("value") or "")
                for row in (cursor.fetchall() or [])
                if str(row.get("value") or "").strip()
            ]
            cursor.execute(
                """
                SELECT DISTINCT storage_provider AS value
                FROM tos_activity_files
                WHERE storage_provider <> ''
                ORDER BY storage_provider ASC
                """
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


def _build_activity_where(filters: DownloadCenterFilters) -> tuple[str, list[Any]]:
    conditions: list[str] = []
    params: list[Any] = []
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
        conditions.append(f"LOWER(ar.status) IN ({placeholders})")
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


def _build_file_where(filters: DownloadCenterFilters) -> tuple[str, list[Any]]:
    conditions = ["af.bucket <> ''", "af.object_key <> ''"]
    params: list[Any] = []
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
        conditions.append(f"LOWER(ar.status) IN ({placeholders})")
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

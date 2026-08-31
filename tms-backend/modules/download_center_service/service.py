from __future__ import annotations

import json
from datetime import date, datetime, time, timedelta, timezone
from typing import Any

from modules.download_center_service import repository
from modules.download_center_service.repository import DownloadCenterFilters
from utils.request_identity import DataScope
from utils.time_serialization import format_database_timestamp


BEIJING_TZ = timezone(timedelta(hours=8))
FILE_TYPE_OPTIONS = ("Excel", "PDF", "CSV", "ZIP", "图片", "JSON")
MAX_BATCH_DOWNLOAD_FILES = 1000
MAX_BATCH_DELETE_ITEMS = 1000


def build_filters(
    *,
    module_id: str | None = None,
    person_id: str | None = None,
    activity_type: str | None = None,
    status: str | None = None,
    keyword: str | None = None,
    source_system: str | None = None,
    storage_provider: str | None = None,
    file_type: str | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
) -> DownloadCenterFilters:
    """把公开查询参数转换为仓储层使用的安全条件。"""

    created_from, created_to = parse_beijing_date_range(date_from, date_to)
    return DownloadCenterFilters(
        module_id=_optional_text(module_id),
        person_id=_optional_text(person_id),
        activity_type=_optional_text(activity_type),
        status_values=normalize_status_values(status),
        keyword=_optional_text(keyword),
        source_system=_optional_text(source_system),
        storage_provider=_optional_text(storage_provider),
        file_type=_optional_text(file_type),
        created_from=created_from,
        created_to=created_to,
    )


def get_summary(
    filters: DownloadCenterFilters,
    scope: DataScope,
    *,
    view: str,
) -> dict[str, int]:
    """按当前视图与筛选条件读取下载中心汇总数据。"""

    today = datetime.now(BEIJING_TZ).date()
    today_from = beijing_date_to_utc_naive(today)
    today_to = beijing_date_to_utc_naive(today + timedelta(days=1))
    row = repository.read_summary(
        filters,
        scope,
        view=view,
        today_from=today_from,
        today_to=today_to,
    )
    return {
        "totalActivities": int(row.get("total_activities") or 0),
        "moduleCount": int(row.get("module_count") or 0),
        "todayNew": int(row.get("today_new") or 0),
        "downloadableFiles": int(row.get("downloadable_files") or 0),
        "failedActivities": int(row.get("failed_activities") or 0),
    }


def get_filter_options(scope: DataScope) -> dict[str, Any]:
    """读取真实数据对应的筛选项。"""

    options = repository.list_filter_options(scope)
    activity_types = options.pop("activityTypes", [])
    return {
        **options,
        "fileTypes": list(FILE_TYPE_OPTIONS),
        "activityTypes": [
            {"value": value, "label": activity_type_label(value)}
            for value in activity_types
        ],
    }


def get_activity_page(
    filters: DownloadCenterFilters,
    scope: DataScope,
    *,
    page: int,
    page_size: int,
) -> dict[str, Any]:
    """读取执行记录分页。"""

    safe_page = max(1, int(page))
    safe_page_size = max(1, min(int(page_size), 100))
    total = repository.count_activities(filters, scope)
    rows = repository.list_activities(
        filters,
        scope,
        limit=safe_page_size,
        offset=(safe_page - 1) * safe_page_size,
    )
    return {
        "records": [activity_payload(row) for row in rows],
        "pagination": {"page": safe_page, "pageSize": safe_page_size, "total": total},
    }


def get_activity_detail(activity_id: str, scope: DataScope) -> dict[str, Any] | None:
    """读取执行记录和全部关联文件。"""

    row = repository.get_activity(activity_id, scope)
    if not row:
        return None
    files = repository.list_activity_files(activity_id, scope)
    return {
        "record": activity_payload(row, include_payloads=True),
        "files": [file_payload(file_row, activity_row=row) for file_row in files],
    }


def get_file_page(
    filters: DownloadCenterFilters,
    scope: DataScope,
    *,
    page: int,
    page_size: int,
) -> dict[str, Any]:
    """读取可下载文件分页。"""

    safe_page = max(1, int(page))
    safe_page_size = max(1, min(int(page_size), 100))
    total = repository.count_files(filters, scope)
    rows = repository.list_files(
        filters,
        scope,
        limit=safe_page_size,
        offset=(safe_page - 1) * safe_page_size,
    )
    return {
        "files": [file_payload(row) for row in rows],
        "pagination": {"page": safe_page, "pageSize": safe_page_size, "total": total},
    }


def get_batch_files(file_ids: list[int], scope: DataScope) -> list[dict[str, Any]]:
    """校验批量下载文件并按用户勾选顺序返回对象存储记录。"""

    normalized_ids = list(dict.fromkeys(int(file_id) for file_id in file_ids if int(file_id) > 0))
    if not normalized_ids:
        raise ValueError("请至少选择一个文件。")
    if len(normalized_ids) > MAX_BATCH_DOWNLOAD_FILES:
        raise ValueError(f"单次最多批量下载 {MAX_BATCH_DOWNLOAD_FILES} 个文件。")

    rows = repository.get_files(normalized_ids, scope)
    rows_by_id = {int(row.get("file_id") or 0): row for row in rows}
    missing_ids = [file_id for file_id in normalized_ids if file_id not in rows_by_id]
    if missing_ids:
        missing_text = "、".join(str(file_id) for file_id in missing_ids[:10])
        raise LookupError(f"文件不存在、已清理或不可下载：{missing_text}")
    return [rows_by_id[file_id] for file_id in normalized_ids]


def delete_file_records(
    file_ids: list[int],
    scope: DataScope,
) -> dict[str, int]:
    """幂等删除文件记录，并把对象清理交给持久化后台队列。"""

    normalized_ids = _normalize_delete_file_ids(file_ids)
    result = repository.stage_delete_files(normalized_ids, scope)
    _wake_cleanup_worker()
    return result


def delete_activity_records(
    activity_ids: list[str],
    scope: DataScope,
) -> dict[str, int]:
    """幂等删除执行记录，并在同一事务内登记墓碑与对象清理任务。"""

    normalized_ids = _normalize_delete_activity_ids(activity_ids)
    result = repository.stage_delete_activities(normalized_ids, scope)
    _wake_cleanup_worker()
    return result


def _wake_cleanup_worker() -> None:
    # 局部导入避免清理 worker 与 service/repository 初始化时形成循环依赖。
    from modules.download_center_service.cleanup_worker import wake_cleanup_worker

    wake_cleanup_worker()


def _normalize_delete_file_ids(file_ids: list[int]) -> list[int]:
    normalized_ids = list(dict.fromkeys(
        int(file_id)
        for file_id in file_ids
        if int(file_id) > 0
    ))
    if not normalized_ids:
        raise ValueError("请至少选择一个文件。")
    if len(normalized_ids) > MAX_BATCH_DELETE_ITEMS:
        raise ValueError(f"单次最多删除 {MAX_BATCH_DELETE_ITEMS} 个文件。")
    return normalized_ids


def _normalize_delete_activity_ids(activity_ids: list[str]) -> list[str]:
    normalized_ids = list(dict.fromkeys(
        str(activity_id or "").strip()
        for activity_id in activity_ids
        if str(activity_id or "").strip()
    ))
    if not normalized_ids:
        raise ValueError("请至少选择一条执行记录。")
    if len(normalized_ids) > MAX_BATCH_DELETE_ITEMS:
        raise ValueError(f"单次最多删除 {MAX_BATCH_DELETE_ITEMS} 条执行记录。")
    return normalized_ids


def activity_payload(row: dict[str, Any], *, include_payloads: bool = False) -> dict[str, Any]:
    """把数据库执行记录转换为稳定前端契约。"""

    status = normalize_status(row.get("status"))
    started_at = row.get("started_at")
    finished_at = row.get("finished_at")
    updated_at, updated_at_beijing = format_database_timestamp(
        row.get("updated_at_epoch"),
        row.get("updated_at"),
    )
    payload = {
        "id": str(row.get("activity_id") or ""),
        "moduleId": str(row.get("module_id") or ""),
        "moduleName": str(row.get("module_name") or row.get("activity_name") or row.get("module_id") or ""),
        "personId": str(row.get("person_id") or ""),
        "ownerUserId": str(row.get("actor_user_id") or ""),
        "ownerName": str(row.get("actor_username_snapshot") or ""),
        "activityType": str(row.get("activity_type") or ""),
        "activityTypeLabel": activity_type_label(row.get("activity_type")),
        "activityName": str(row.get("activity_name") or ""),
        "status": status,
        "statusLabel": status_label(status, row.get("status_label")),
        "message": str(row.get("message") or ""),
        "technicalMessage": str(row.get("technical_message") or ""),
        "durationMs": int(row.get("duration_ms") or duration_ms(started_at, finished_at)),
        "startedAt": format_datetime(started_at),
        "finishedAt": format_datetime(finished_at),
        "createdAt": format_datetime(row.get("created_at")),
        "updatedAt": updated_at,
        "startedAtBeijing": format_beijing_datetime(started_at),
        "finishedAtBeijing": format_beijing_datetime(finished_at),
        "createdAtBeijing": format_beijing_datetime(row.get("created_at")),
        "updatedAtBeijing": updated_at_beijing,
        "sourceSystem": str(row.get("source_system") or ""),
        "fileCount": int(row.get("file_count") or 0),
        "downloadableFileCount": int(row.get("downloadable_file_count") or 0),
        "totalFileSize": int(row.get("total_file_size") or 0),
    }
    if include_payloads:
        payload["result"] = safe_json_loads(row.get("result_json"))
        payload["metadata"] = safe_json_loads(row.get("metadata_json"))
    return payload


def file_payload(
    row: dict[str, Any],
    *,
    activity_row: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """把文件记录转换为下载中心契约。"""

    activity = activity_row or row
    file_id = int(row.get("file_id") or row.get("id") or 0)
    filename = str(row.get("file_name") or row.get("original_filename") or "")
    activity_status = normalize_status(activity.get("status"))
    downloadable = bool(row.get("bucket") and row.get("object_key"))
    file_status = "success" if downloadable else "failed"
    created_at, created_at_beijing = format_file_created_at(
        row.get("file_created_epoch"),
        row.get("file_created_at") or row.get("created_at"),
    )
    return {
        "id": file_id,
        "activityId": str(row.get("activity_id") or activity.get("activity_id") or ""),
        "moduleId": str(activity.get("module_id") or ""),
        "moduleName": str(activity.get("module_name") or activity.get("activity_name") or activity.get("module_id") or ""),
        "personId": str(activity.get("person_id") or ""),
        "ownerUserId": str(activity.get("actor_user_id") or ""),
        "ownerName": str(activity.get("actor_username_snapshot") or ""),
        "activityType": str(activity.get("activity_type") or ""),
        "activityName": str(activity.get("activity_name") or ""),
        # status/statusLabel 保留为所属任务状态，兼容既有下载中心调用方。
        "status": activity_status,
        "statusLabel": status_label(activity_status, activity.get("status_label")),
        "activityStatus": activity_status,
        "activityStatusLabel": status_label(activity_status, activity.get("status_label")),
        "fileStatus": file_status,
        "fileStatusLabel": "成功" if downloadable else "不可下载",
        "message": str(activity.get("message") or ""),
        "fileRole": str(row.get("file_role") or ""),
        "fileRoleLabel": str(row.get("file_role_label") or ""),
        "fileName": filename,
        "originalFilename": filename,
        "contentType": str(row.get("content_type") or ""),
        "fileType": detect_file_type(filename, row.get("content_type")),
        "fileSize": int(row.get("file_size") or 0),
        "sha256": str(row.get("sha256") or ""),
        "createdAt": created_at,
        "createdAtBeijing": created_at_beijing,
        "sourceSystem": str(activity.get("source_system") or ""),
        "storageProvider": str(row.get("storage_provider") or ""),
        "downloadPath": (
            f"/api/download-center/files/{file_id}/download"
            if file_id and downloadable
            else ""
        ),
    }


def normalize_status_values(value: str | None) -> tuple[str, ...]:
    normalized = str(value or "").strip().lower()
    groups = {
        "running": ("running", "started", "pending", "processing"),
        "success": ("success", "completed"),
        "partial": ("partial",),
        "failed": ("failed", "error", "dead"),
        "interrupted": ("interrupted", "canceled", "cancelled"),
    }
    return groups.get(normalized, (normalized,)) if normalized else ()


def normalize_status(value: Any) -> str:
    normalized = str(value or "").strip().lower()
    if normalized in {"running", "started", "pending", "processing"}:
        return "running"
    if normalized in {"success", "completed"}:
        return "success"
    if normalized == "partial":
        return "partial"
    if normalized in {"interrupted", "canceled", "cancelled"}:
        return "interrupted"
    if normalized in {"failed", "error", "dead"}:
        return "failed"
    return normalized or "running"


def status_label(status: str, stored_label: Any = "") -> str:
    labels = {
        "running": "执行中",
        "success": "成功",
        "partial": "部分成功",
        "failed": "失败",
        "interrupted": "已中断",
    }
    # 标准状态以当前契约为准，避免历史库中 partial 被旧逻辑写成“待确认”。
    return str(labels.get(status) or stored_label or status)


def activity_type_label(value: Any) -> str:
    labels = {"automation": "浏览器自动化", "excel": "Excel处理"}
    normalized = str(value or "").strip().lower()
    return labels.get(normalized, normalized or "其他")


def detect_file_type(filename: str, content_type: Any = "") -> str:
    lower_name = str(filename or "").lower()
    lower_content_type = str(content_type or "").lower()
    if lower_name.endswith((".xlsx", ".xls", ".xlsm")):
        return "Excel"
    if lower_name.endswith(".pdf") or "application/pdf" in lower_content_type:
        return "PDF"
    if lower_name.endswith(".csv"):
        return "CSV"
    if lower_name.endswith((".zip", ".rar", ".7z")):
        return "ZIP"
    if lower_name.endswith((".png", ".jpg", ".jpeg", ".gif", ".webp")) or lower_content_type.startswith("image/"):
        return "图片"
    if lower_name.endswith(".json") or "application/json" in lower_content_type:
        return "JSON"
    return "其他"


def parse_beijing_date_range(
    date_from: str | None,
    date_to: str | None,
) -> tuple[datetime | None, datetime | None]:
    start_date = parse_date_only(date_from)
    end_date = parse_date_only(date_to)
    created_from = beijing_date_to_utc_naive(start_date) if start_date else None
    if end_date:
        created_to = beijing_date_to_utc_naive(end_date + timedelta(days=1))
    elif start_date:
        created_to = beijing_date_to_utc_naive(start_date + timedelta(days=1))
    else:
        created_to = None
    return created_from, created_to


def parse_date_only(value: str | None) -> date | None:
    raw = str(value or "").strip()
    if not raw:
        return None
    return datetime.strptime(raw[:10], "%Y-%m-%d").date()


def beijing_date_to_utc_naive(value: date) -> datetime:
    beijing_datetime = datetime.combine(value, time.min, tzinfo=BEIJING_TZ)
    return beijing_datetime.astimezone(timezone.utc).replace(tzinfo=None)


def format_datetime(value: Any) -> str:
    if isinstance(value, datetime):
        return value.isoformat()
    return str(value or "")


def format_beijing_datetime(value: Any) -> str:
    if not isinstance(value, datetime):
        return str(value or "")
    source = value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)
    return source.astimezone(BEIJING_TZ).strftime("%Y-%m-%d %H:%M:%S")


def format_file_created_at(epoch_value: Any, fallback_value: Any) -> tuple[str, str]:
    try:
        source = datetime.fromtimestamp(float(epoch_value), timezone.utc)
    except (TypeError, ValueError, OSError, OverflowError):
        return format_datetime(fallback_value), format_beijing_datetime(fallback_value)
    return (
        source.isoformat().replace("+00:00", "Z"),
        source.astimezone(BEIJING_TZ).strftime("%Y-%m-%d %H:%M:%S"),
    )


def duration_ms(started_at: Any, finished_at: Any) -> int:
    if not isinstance(started_at, datetime) or not isinstance(finished_at, datetime):
        return 0
    started = started_at.replace(tzinfo=timezone.utc) if started_at.tzinfo is None else started_at.astimezone(timezone.utc)
    finished = finished_at.replace(tzinfo=timezone.utc) if finished_at.tzinfo is None else finished_at.astimezone(timezone.utc)
    return max(0, int((finished - started).total_seconds() * 1000))


def safe_json_loads(value: Any) -> Any:
    if value is None or value == "":
        return None
    if not isinstance(value, str):
        return value
    try:
        return json.loads(value)
    except json.JSONDecodeError:
        return None


def _optional_text(value: Any) -> str | None:
    normalized = str(value or "").strip()
    return normalized or None

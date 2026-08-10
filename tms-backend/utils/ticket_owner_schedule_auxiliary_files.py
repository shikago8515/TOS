from __future__ import annotations

import base64
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from utils.minio_storage import (
    get_minio_bucket,
    get_object_response,
    put_object_bytes,
    sanitize_object_segment,
)


TICKET_OWNER_BUCKET_KEY = "ticket_owner_statistics"
TICKET_OWNER_OBJECT_ROOT = "ticket-owner-statistics"
SCHEDULE_AUXILIARY_FILES_OPTION = "_auxiliaryFiles"
MAX_AUXILIARY_FILE_COUNT = 5
MAX_AUXILIARY_FILE_BYTES = 25 * 1024 * 1024
MAX_AUXILIARY_TOTAL_BYTES = 50 * 1024 * 1024
READ_CHUNK_BYTES = 64 * 1024
ALLOWED_EXCEL_SUFFIXES = frozenset({".xls", ".xlsx", ".xlsm"})
BEIJING_TZ = timezone(timedelta(hours=8))

_FILE_TYPE_KEYS = {
    "release": "release",
    "release-unrelease": "release",
    "factory-price": "factoryPrice",
    "factoryprice": "factoryPrice",
}


def normalize_schedule_auxiliary_file_type(value: Any) -> str:
    normalized = str(value or "").strip().lower()
    file_type = _FILE_TYPE_KEYS.get(normalized)
    if not file_type:
        raise ValueError("辅助表类型只支持 release 或 factory-price。")
    return file_type


async def store_schedule_auxiliary_files(
    schedule_id: str,
    file_type: Any,
    uploads: list[Any],
) -> tuple[str, list[dict[str, Any]]]:
    normalized_type = normalize_schedule_auxiliary_file_type(file_type)
    if not uploads:
        raise ValueError("请选择至少一个辅助 Excel 文件。")
    if len(uploads) > MAX_AUXILIARY_FILE_COUNT:
        raise ValueError(f"每类辅助表最多上传 {MAX_AUXILIARY_FILE_COUNT} 个文件。")

    prepared: list[tuple[str, str, bytes]] = []
    total_size = 0
    for upload in uploads:
        file_name = _safe_original_file_name(getattr(upload, "filename", ""))
        if Path(file_name).suffix.lower() not in ALLOWED_EXCEL_SUFFIXES:
            raise ValueError("辅助表只支持 .xls、.xlsx 或 .xlsm 文件。")
        content = await upload.read(MAX_AUXILIARY_FILE_BYTES + 1)
        if not content:
            raise ValueError(f"{file_name} 是空文件。")
        if len(content) > MAX_AUXILIARY_FILE_BYTES:
            raise ValueError(f"{file_name} 超过 25 MB，无法保存。")
        total_size += len(content)
        if total_size > MAX_AUXILIARY_TOTAL_BYTES:
            raise ValueError("本类辅助表合计超过 50 MB，无法保存。")
        prepared.append((file_name, str(getattr(upload, "content_type", "") or ""), content))

    now = datetime.now(BEIJING_TZ)
    date_text = now.strftime("%Y-%m-%d")
    stamp = now.strftime("%Y%m%dT%H%M%S%f")
    safe_schedule_id = sanitize_object_segment(schedule_id)
    bucket = get_minio_bucket(TICKET_OWNER_BUCKET_KEY)
    stored_files: list[dict[str, Any]] = []
    role = "release-unrelease" if normalized_type == "release" else "factory-price"
    for index, (file_name, content_type, content) in enumerate(prepared, start=1):
        object_key = (
            f"{TICKET_OWNER_OBJECT_ROOT}/{date_text}/schedule-{safe_schedule_id}/configuration/"
            f"{stamp}-{index:02d}-{role}-{sanitize_object_segment(file_name)}"
        )
        storage = put_object_bytes(
            bucket=bucket,
            object_key=object_key,
            content=content,
            content_type=content_type or "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        stored_files.append({
            "fileName": file_name,
            "fileSize": int(storage.get("file_size") or len(content)),
            "sha256": str(storage.get("sha256") or ""),
            "bucket": str(storage.get("bucket") or bucket),
            "objectKey": str(storage.get("object_key") or object_key),
            "uploadedAt": now.isoformat(),
        })
    return normalized_type, stored_files


def replace_schedule_auxiliary_files(
    options: Any,
    file_type: Any,
    stored_files: list[dict[str, Any]],
) -> dict[str, Any]:
    normalized_type = normalize_schedule_auxiliary_file_type(file_type)
    updated = dict(options) if isinstance(options, dict) else {}
    auxiliary = _normalize_auxiliary_option(updated.get(SCHEDULE_AUXILIARY_FILES_OPTION))
    auxiliary[normalized_type] = [dict(item) for item in stored_files if isinstance(item, dict)]
    total_size = sum(
        max(0, int(item.get("fileSize") or 0))
        for items in auxiliary.values()
        for item in items
    )
    if total_size > MAX_AUXILIARY_TOTAL_BYTES:
        raise ValueError("两类辅助表合计超过 50 MB，无法保存。")
    updated[SCHEDULE_AUXILIARY_FILES_OPTION] = auxiliary
    return updated


def clear_schedule_auxiliary_files(options: Any, file_type: Any) -> dict[str, Any]:
    normalized_type = normalize_schedule_auxiliary_file_type(file_type)
    updated = dict(options) if isinstance(options, dict) else {}
    auxiliary = _normalize_auxiliary_option(updated.get(SCHEDULE_AUXILIARY_FILES_OPTION))
    auxiliary.pop(normalized_type, None)
    if auxiliary:
        updated[SCHEDULE_AUXILIARY_FILES_OPTION] = auxiliary
    else:
        updated.pop(SCHEDULE_AUXILIARY_FILES_OPTION, None)
    return updated


def public_schedule_auxiliary_files(options: Any) -> dict[str, list[dict[str, Any]]]:
    auxiliary = _normalize_auxiliary_option(
        options.get(SCHEDULE_AUXILIARY_FILES_OPTION) if isinstance(options, dict) else None,
    )
    return {
        "release": [_public_file(item) for item in auxiliary.get("release", [])],
        "factoryPrice": [_public_file(item) for item in auxiliary.get("factoryPrice", [])],
    }


def build_schedule_auxiliary_executor_payload(options: Any) -> dict[str, Any]:
    auxiliary = _normalize_auxiliary_option(
        options.get(SCHEDULE_AUXILIARY_FILES_OPTION) if isinstance(options, dict) else None,
    )
    release_files, total_size = _read_executor_files(auxiliary.get("release", []), 0)
    factory_price_files, _ = _read_executor_files(auxiliary.get("factoryPrice", []), total_size)
    payload: dict[str, Any] = {}
    if release_files:
        payload.update({
            "releaseLookupFiles": release_files,
            "releaseLookupFileNames": [item["fileName"] for item in release_files],
            "releaseLookupFileName": ", ".join(item["fileName"] for item in release_files),
            "releaseLookupFileBase64": release_files[0]["fileBase64"],
        })
    if factory_price_files:
        payload.update({
            "factoryPriceFiles": factory_price_files,
            "factoryPriceFileNames": [item["fileName"] for item in factory_price_files],
            "factoryPriceFileName": ", ".join(item["fileName"] for item in factory_price_files),
            "factoryPriceFileBase64": factory_price_files[0]["fileBase64"],
        })
    return payload


def preserve_schedule_auxiliary_files(current_options: Any, next_options: Any) -> dict[str, Any]:
    updated = dict(next_options) if isinstance(next_options, dict) else {}
    current = current_options if isinstance(current_options, dict) else {}
    auxiliary = _normalize_auxiliary_option(current.get(SCHEDULE_AUXILIARY_FILES_OPTION))
    if auxiliary:
        updated[SCHEDULE_AUXILIARY_FILES_OPTION] = auxiliary
    return updated


def _read_executor_files(
    metadata_items: list[dict[str, Any]],
    initial_total_size: int,
) -> tuple[list[dict[str, str]], int]:
    payloads: list[dict[str, str]] = []
    total_size = initial_total_size
    for metadata in metadata_items:
        bucket = str(metadata.get("bucket") or "").strip()
        object_key = str(metadata.get("objectKey") or "").strip()
        file_name = _safe_original_file_name(metadata.get("fileName"))
        if not bucket or not object_key:
            continue
        response = get_object_response(bucket, object_key)
        content = bytearray()
        try:
            for chunk in response.stream(READ_CHUNK_BYTES):
                content.extend(chunk)
                if len(content) > MAX_AUXILIARY_FILE_BYTES:
                    raise ValueError(f"{file_name} 超过 25 MB，无法用于定时任务。")
        finally:
            response.close()
        total_size += len(content)
        if total_size > MAX_AUXILIARY_TOTAL_BYTES:
            raise ValueError("定时任务辅助表合计超过 50 MB，无法执行。")
        payloads.append({
            "fileName": file_name,
            "fileBase64": base64.b64encode(bytes(content)).decode("ascii"),
        })
    return payloads, total_size


def _normalize_auxiliary_option(value: Any) -> dict[str, list[dict[str, Any]]]:
    if not isinstance(value, dict):
        return {}
    normalized: dict[str, list[dict[str, Any]]] = {}
    for key in ("release", "factoryPrice"):
        items = value.get(key)
        if not isinstance(items, list):
            continue
        valid_items = [dict(item) for item in items if isinstance(item, dict)]
        if valid_items:
            normalized[key] = valid_items
    return normalized


def _public_file(metadata: dict[str, Any]) -> dict[str, Any]:
    return {
        "fileName": _safe_original_file_name(metadata.get("fileName")),
        "fileSize": max(0, int(metadata.get("fileSize") or 0)),
        "sha256": str(metadata.get("sha256") or ""),
        "uploadedAt": str(metadata.get("uploadedAt") or ""),
    }


def _safe_original_file_name(value: Any) -> str:
    file_name = Path(str(value or "auxiliary.xlsx").replace("\\", "/")).name.strip()
    return (file_name or "auxiliary.xlsx")[:255]

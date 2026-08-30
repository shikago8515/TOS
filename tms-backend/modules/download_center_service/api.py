from __future__ import annotations

import logging
import os
from datetime import datetime
from json import JSONDecodeError, loads
from typing import Literal
from urllib.parse import parse_qs, quote

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, ValidationError
from starlette.background import BackgroundTask

from modules.download_center_service import archive, repository, retention, service
from utils.minio_storage import get_object_response, object_exists
from utils.request_identity import (
    DataScope,
    LEGACY_LOCAL_DATA_SCOPE,
    require_admin_data_scope,
    require_portal_data_scope,
)


logger = logging.getLogger(__name__)
router = APIRouter(prefix="/download-center", tags=["Download Center"])
DOWNLOAD_CENTER_TENANT_ISOLATION_ENV = "TOS_DOWNLOAD_CENTER_TENANT_ISOLATION_ENABLED"


class BatchDownloadRequest(BaseModel):
    """批量下载请求体，避免大量文件编号造成 GET 查询串过长。"""

    fileIds: list[int] = Field(default_factory=list)


class BatchDeleteFilesRequest(BaseModel):
    fileIds: list[int] = Field(default_factory=list)


class BatchDeleteActivitiesRequest(BaseModel):
    activityIds: list[str] = Field(default_factory=list)


class RetentionSettingsRequest(BaseModel):
    enabled: bool = False
    retentionDays: int = Field(60, ge=1, le=3650)
    scanIntervalSeconds: int = Field(3600, ge=300, le=86400)
    batchSize: int = Field(500, ge=10, le=1000)
    dryRun: bool = True


def resolve_download_center_scope(
    request: Request,
    admin: bool = Query(False),
) -> DataScope:
    """普通页面沿用业务范围；管理员页面必须显式通过管理权限校验。"""

    if admin:
        return require_admin_data_scope(request)
    return _download_center_scope(require_portal_data_scope(request))


@router.get("/summary")
def read_summary(
    scope: DataScope = Depends(resolve_download_center_scope),
    view: Literal["activities", "files"] = Query("activities"),
    moduleId: str | None = Query(None),
    personId: str | None = Query(None),
    activityType: str | None = Query(None),
    fileType: str | None = Query(None),
    status: str | None = Query(None),
    sourceSystem: str | None = Query(None),
    storageProvider: str | None = Query(None),
    keyword: str | None = Query(None),
    dateFrom: str | None = Query(None),
    dateTo: str | None = Query(None),
) -> dict[str, object]:
    try:
        filters = service.build_filters(
            module_id=moduleId,
            person_id=personId,
            activity_type=activityType,
            file_type=fileType,
            status=status,
            source_system=sourceSystem,
            storage_provider=storageProvider,
            keyword=keyword,
            date_from=dateFrom,
            date_to=dateTo,
        )
        return {
            "ok": True,
            "summary": service.get_summary(filters, scope, view=view),
        }
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="日期筛选格式应为 YYYY-MM-DD。") from exc
    except Exception as exc:
        logger.exception("Failed to read download center summary.")
        raise HTTPException(status_code=503, detail="下载中心汇总数据暂时无法读取，请稍后重试。") from exc


@router.get("/filters")
def read_filters(
    scope: DataScope = Depends(resolve_download_center_scope),
) -> dict[str, object]:
    try:
        return {"ok": True, "filters": service.get_filter_options(scope)}
    except Exception as exc:
        logger.exception("Failed to read download center filters.")
        raise HTTPException(status_code=503, detail="下载中心筛选项暂时无法读取，请稍后重试。") from exc


@router.get("/retention/status")
def read_retention_status(
    _scope: DataScope = Depends(require_admin_data_scope),
) -> dict[str, object]:
    try:
        return {"ok": True, **retention.get_retention_status()}
    except Exception as exc:
        logger.exception("Failed to read download center retention status.")
        raise HTTPException(status_code=503, detail="自动清理状态暂时无法读取，请稍后重试。") from exc


@router.get("/retention/preview")
def read_retention_preview(
    _scope: DataScope = Depends(require_admin_data_scope),
) -> dict[str, object]:
    try:
        return {"ok": True, **retention.get_retention_preview()}
    except Exception as exc:
        logger.exception("Failed to preview download center retention.")
        raise HTTPException(status_code=503, detail="自动清理预览暂时无法读取，请稍后重试。") from exc


@router.put("/retention/settings")
def update_retention_settings(
    payload: RetentionSettingsRequest,
    scope: DataScope = Depends(require_admin_data_scope),
) -> dict[str, object]:
    try:
        policy = retention.update_retention_policy(
            {
                "enabled": payload.enabled,
                "retention_days": payload.retentionDays,
                "scan_interval_seconds": payload.scanIntervalSeconds,
                "batch_size": payload.batchSize,
                "dry_run": payload.dryRun,
            },
            scope,
        )
        from modules.download_center_service.retention_worker import wake_retention_worker

        wake_retention_worker()
        return {"ok": True, "settings": retention.policy_payload(policy)}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Failed to update download center retention settings.")
        raise HTTPException(status_code=503, detail="自动清理设置保存失败，请稍后重试。") from exc


@router.post("/retention/run")
def run_retention_now(
    scope: DataScope = Depends(require_admin_data_scope),
) -> dict[str, object]:
    try:
        result = retention.run_retention_cycle(
            trigger_type="manual",
            triggered_by=scope.username or "administrator",
            scope=scope,
            force=True,
        )
        return {"ok": True, **result}
    except Exception as exc:
        logger.exception("Failed to run download center retention now.")
        raise HTTPException(status_code=503, detail="自动清理执行失败，请稍后重试。") from exc


@router.get("/activities")
def read_activities(
    scope: DataScope = Depends(resolve_download_center_scope),
    moduleId: str | None = Query(None),
    personId: str | None = Query(None),
    activityType: str | None = Query(None),
    status: str | None = Query(None),
    keyword: str | None = Query(None),
    sourceSystem: str | None = Query(None),
    dateFrom: str | None = Query(None),
    dateTo: str | None = Query(None),
    page: int = Query(1, ge=1),
    pageSize: int = Query(20, ge=1, le=100),
) -> dict[str, object]:
    try:
        filters = service.build_filters(
            module_id=moduleId,
            person_id=personId,
            activity_type=activityType,
            status=status,
            keyword=keyword,
            source_system=sourceSystem,
            date_from=dateFrom,
            date_to=dateTo,
        )
        return {
            "ok": True,
            **service.get_activity_page(filters, scope, page=page, page_size=pageSize),
        }
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="日期筛选格式应为 YYYY-MM-DD。") from exc
    except Exception as exc:
        logger.exception("Failed to read download center activities.")
        raise HTTPException(status_code=503, detail="执行记录暂时无法读取，请稍后重试。") from exc


@router.post("/activities/batch-delete")
def delete_activities(
    batch_request: BatchDeleteActivitiesRequest,
    scope: DataScope = Depends(require_admin_data_scope),
) -> dict[str, object]:
    return _delete_activities(batch_request.activityIds, scope)


@router.delete("/activities/{activity_id}")
def delete_activity(
    activity_id: str,
    scope: DataScope = Depends(require_admin_data_scope),
) -> dict[str, object]:
    return _delete_activities([activity_id], scope)


@router.get("/activities/{activity_id}")
def read_activity_detail(
    activity_id: str,
    scope: DataScope = Depends(resolve_download_center_scope),
) -> dict[str, object]:
    normalized_activity_id = str(activity_id or "").strip()
    if not normalized_activity_id:
        raise HTTPException(status_code=400, detail="执行记录编号不能为空。")
    try:
        detail = service.get_activity_detail(normalized_activity_id, scope)
    except Exception as exc:
        logger.exception("Failed to read download center activity detail: activity_id=%s", normalized_activity_id)
        raise HTTPException(status_code=503, detail="执行详情暂时无法读取，请稍后重试。") from exc
    if not detail:
        raise HTTPException(status_code=404, detail="执行记录不存在。")
    return {"ok": True, **detail}


@router.get("/files")
def read_files(
    scope: DataScope = Depends(resolve_download_center_scope),
    moduleId: str | None = Query(None),
    personId: str | None = Query(None),
    activityType: str | None = Query(None),
    fileType: str | None = Query(None),
    status: str | None = Query(None),
    sourceSystem: str | None = Query(None),
    storageProvider: str | None = Query(None),
    keyword: str | None = Query(None),
    dateFrom: str | None = Query(None),
    dateTo: str | None = Query(None),
    page: int = Query(1, ge=1),
    pageSize: int = Query(20, ge=1, le=100),
) -> dict[str, object]:
    try:
        filters = service.build_filters(
            module_id=moduleId,
            person_id=personId,
            activity_type=activityType,
            file_type=fileType,
            status=status,
            source_system=sourceSystem,
            storage_provider=storageProvider,
            keyword=keyword,
            date_from=dateFrom,
            date_to=dateTo,
        )
        return {
            "ok": True,
            **service.get_file_page(filters, scope, page=page, page_size=pageSize),
        }
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="日期筛选格式应为 YYYY-MM-DD。") from exc
    except Exception as exc:
        logger.exception("Failed to read download center files.")
        raise HTTPException(status_code=503, detail="可下载文件暂时无法读取，请稍后重试。") from exc


@router.post("/files/batch-download")
async def download_files(
    request: Request,
    scope: DataScope = Depends(resolve_download_center_scope),
) -> StreamingResponse:
    body = await request.body()
    content_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    try:
        batch_request = _parse_batch_download_request(body, content_type)
    except HTTPException:
        raise
    except (JSONDecodeError, UnicodeDecodeError, TypeError, ValidationError) as exc:
        raise HTTPException(status_code=422, detail="Invalid batch download request.") from exc
    return _build_batch_download_response(batch_request.fileIds, scope)


@router.post("/files/batch-download-readiness")
def check_batch_download_readiness(
    batch_request: BatchDownloadRequest,
    scope: DataScope = Depends(resolve_download_center_scope),
) -> dict[str, object]:
    """供浏览器原生下载前校验鉴权、记录范围和对象可用性。"""

    try:
        rows = service.get_batch_files(batch_request.fileIds, scope)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Failed to check batch download readiness.")
        raise HTTPException(status_code=503, detail="批量下载暂时无法校验，请稍后重试。") from exc
    _require_download_objects_available(rows)
    return {"ok": True, "fileCount": len(rows)}


def _parse_batch_download_request(body: bytes, content_type: str) -> BatchDownloadRequest:
    if content_type == "application/x-www-form-urlencoded":
        form_values = parse_qs(body.decode("utf-8"), keep_blank_values=True)
        payload = {"fileIds": form_values.get("fileId", form_values.get("fileIds", []))}
    elif content_type in {"", "application/json"}:
        payload = {} if not body else loads(body)
    else:
        raise HTTPException(status_code=415, detail="Unsupported batch download content type.")
    return BatchDownloadRequest(**payload)


@router.get("/files/batch-download")
def download_files_legacy(
    fileIds: list[int] = Query(...),
    scope: DataScope = Depends(resolve_download_center_scope),
) -> StreamingResponse:
    """兼容尚未刷新到新版前端的批量下载请求。"""

    return _build_batch_download_response(fileIds, scope)


@router.post("/files/batch-delete")
def delete_files(
    batch_request: BatchDeleteFilesRequest,
    scope: DataScope = Depends(require_admin_data_scope),
) -> dict[str, object]:
    return _delete_files(batch_request.fileIds, scope)


@router.delete("/files/{file_id}")
def delete_file(
    file_id: int,
    scope: DataScope = Depends(require_admin_data_scope),
) -> dict[str, object]:
    return _delete_files([file_id], scope)


@router.get("/files/{file_id}/download")
def download_file(
    file_id: int,
    scope: DataScope = Depends(resolve_download_center_scope),
) -> StreamingResponse:
    row = repository.get_file(file_id, scope)
    if not row:
        raise HTTPException(status_code=404, detail="下载文件不存在或已被清理。")
    try:
        response = get_object_response(str(row.get("bucket") or ""), str(row.get("object_key") or ""))
    except Exception as exc:
        logger.exception(
            "Failed to download center file: file_id=%s activity_id=%s",
            file_id,
            row.get("activity_id"),
        )
        raise HTTPException(status_code=503, detail="文件暂时无法下载，请稍后重试或联系管理员检查MinIO。") from exc

    filename = str(row.get("file_name") or f"download-{file_id}")
    ascii_filename = filename.encode("ascii", errors="ignore").decode("ascii").strip() or f"download-{file_id}"
    headers = {
        "Content-Disposition": (
            f'attachment; filename="{ascii_filename}"; filename*=UTF-8\'\'{quote(filename, safe="")}'
        ),
        "Cache-Control": "no-store",
    }
    file_size = int(row.get("file_size") or 0)
    if file_size > 0:
        headers["Content-Length"] = str(file_size)
    close_callback = getattr(response, "close", None)
    background = BackgroundTask(close_callback) if callable(close_callback) else None
    return StreamingResponse(
        response.stream(32 * 1024),
        media_type=str(row.get("content_type") or "application/octet-stream"),
        headers=headers,
        background=background,
    )


@router.get("/files/{file_id}/download-readiness")
def check_file_download_readiness(
    file_id: int,
    scope: DataScope = Depends(resolve_download_center_scope),
) -> dict[str, object]:
    """浏览器原生下载前的可观测校验，不返回对象位置。"""

    try:
        row = repository.get_file(file_id, scope)
    except Exception as exc:
        logger.exception("Failed to check download center file readiness: file_id=%s", file_id)
        raise HTTPException(status_code=503, detail="文件下载暂时无法校验，请稍后重试。") from exc
    if not row:
        raise HTTPException(status_code=404, detail="下载文件不存在或已被清理。")
    _require_download_objects_available([row])
    return {"ok": True, "fileCount": 1}


def _delete_files(file_ids: list[int], scope: DataScope) -> dict[str, object]:
    try:
        result = service.delete_file_records(
            file_ids,
            scope,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Failed to delete download center files: file_ids=%s", file_ids)
        raise HTTPException(status_code=503, detail="文件删除失败，请稍后重试。") from exc
    return {"ok": True, **result}


def _delete_activities(activity_ids: list[str], scope: DataScope) -> dict[str, object]:
    try:
        result = service.delete_activity_records(
            activity_ids,
            scope,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception(
            "Failed to delete download center activities: activity_ids=%s",
            activity_ids,
        )
        raise HTTPException(status_code=503, detail="执行记录删除失败，请稍后重试。") from exc
    return {"ok": True, **result}


def _build_batch_download_response(
    file_ids: list[int],
    scope: DataScope,
) -> StreamingResponse:
    try:
        rows = service.get_batch_files(file_ids, scope)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    try:
        archive_file = archive.build_batch_archive(rows, object_loader=get_object_response)
    except Exception as exc:
        logger.exception("Failed to build download center batch archive: file_ids=%s", file_ids)
        raise HTTPException(
            status_code=503,
            detail="批量下载文件暂时无法读取，请稍后重试或联系管理员检查 MinIO。",
        ) from exc

    filename = f"TOS-download-center-{datetime.now().strftime('%Y%m%d-%H%M%S')}.zip"
    headers = {
        "Content-Disposition": (
            f'attachment; filename="{filename}"; filename*=UTF-8\'\'{quote(filename, safe="")}'
        ),
        "Cache-Control": "no-store",
    }
    archive_file.seek(0, 2)
    headers["Content-Length"] = str(archive_file.tell())
    archive_file.seek(0)

    def read_archive():
        while True:
            chunk = archive_file.read(64 * 1024)
            if not chunk:
                break
            yield chunk

    return StreamingResponse(
        read_archive(),
        media_type="application/zip",
        headers=headers,
        background=BackgroundTask(archive_file.close),
    )


def _require_download_objects_available(rows: list[dict[str, object]]) -> None:
    for row in rows:
        file_id = int(row.get("file_id") or row.get("id") or 0)
        bucket = str(row.get("bucket") or "").strip()
        object_key = str(row.get("object_key") or "").strip()
        if not bucket or not object_key:
            raise HTTPException(status_code=404, detail="下载文件不存在或已被清理。")
        try:
            exists = object_exists(bucket, object_key)
        except Exception as exc:
            logger.exception(
                "Failed to check download object readiness: file_id=%s",
                file_id,
            )
            raise HTTPException(status_code=503, detail="文件存储暂时不可用，请稍后重试。") from exc
        if not exists:
            raise HTTPException(status_code=404, detail="下载文件不存在或已被清理。")


def _download_center_scope(scope: object) -> DataScope:
    """下载中心隔离默认关闭；上线后可用环境变量无代码切换。"""

    enabled = os.environ.get(DOWNLOAD_CENTER_TENANT_ISOLATION_ENV, "false").strip().lower()
    if enabled not in {"1", "true", "yes", "on"}:
        return LEGACY_LOCAL_DATA_SCOPE
    return scope if isinstance(scope, DataScope) else LEGACY_LOCAL_DATA_SCOPE

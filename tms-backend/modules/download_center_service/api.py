from __future__ import annotations

import logging
from datetime import datetime
from json import JSONDecodeError, loads
from urllib.parse import parse_qs, quote

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, ValidationError
from starlette.background import BackgroundTask

from modules.download_center_service import archive, repository, service
from utils.minio_storage import get_object_response


logger = logging.getLogger(__name__)
router = APIRouter(prefix="/download-center", tags=["Download Center"])


class BatchDownloadRequest(BaseModel):
    """批量下载请求体，避免大量文件编号造成 GET 查询串过长。"""

    fileIds: list[int] = Field(default_factory=list)


@router.get("/summary")
def read_summary() -> dict[str, object]:
    try:
        return {"ok": True, "summary": service.get_summary()}
    except Exception as exc:
        logger.exception("Failed to read download center summary.")
        raise HTTPException(status_code=503, detail="下载中心汇总数据暂时无法读取，请稍后重试。") from exc


@router.get("/filters")
def read_filters() -> dict[str, object]:
    try:
        return {"ok": True, "filters": service.get_filter_options()}
    except Exception as exc:
        logger.exception("Failed to read download center filters.")
        raise HTTPException(status_code=503, detail="下载中心筛选项暂时无法读取，请稍后重试。") from exc


@router.get("/activities")
def read_activities(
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
        return {"ok": True, **service.get_activity_page(filters, page=page, page_size=pageSize)}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="日期筛选格式应为 YYYY-MM-DD。") from exc
    except Exception as exc:
        logger.exception("Failed to read download center activities.")
        raise HTTPException(status_code=503, detail="执行记录暂时无法读取，请稍后重试。") from exc


@router.get("/activities/{activity_id}")
def read_activity_detail(activity_id: str) -> dict[str, object]:
    normalized_activity_id = str(activity_id or "").strip()
    if not normalized_activity_id:
        raise HTTPException(status_code=400, detail="执行记录编号不能为空。")
    try:
        detail = service.get_activity_detail(normalized_activity_id)
    except Exception as exc:
        logger.exception("Failed to read download center activity detail: activity_id=%s", normalized_activity_id)
        raise HTTPException(status_code=503, detail="执行详情暂时无法读取，请稍后重试。") from exc
    if not detail:
        raise HTTPException(status_code=404, detail="执行记录不存在。")
    return {"ok": True, **detail}


@router.get("/files")
def read_files(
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
        return {"ok": True, **service.get_file_page(filters, page=page, page_size=pageSize)}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="日期筛选格式应为 YYYY-MM-DD。") from exc
    except Exception as exc:
        logger.exception("Failed to read download center files.")
        raise HTTPException(status_code=503, detail="可下载文件暂时无法读取，请稍后重试。") from exc


@router.post("/files/batch-download")
async def download_files(request: Request) -> StreamingResponse:
    body = await request.body()
    content_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    try:
        batch_request = _parse_batch_download_request(body, content_type)
    except HTTPException:
        raise
    except (JSONDecodeError, UnicodeDecodeError, TypeError, ValidationError) as exc:
        raise HTTPException(status_code=422, detail="Invalid batch download request.") from exc
    return _build_batch_download_response(batch_request.fileIds)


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
) -> StreamingResponse:
    """兼容尚未刷新到新版前端的批量下载请求。"""

    return _build_batch_download_response(fileIds)


@router.get("/files/{file_id}/download")
def download_file(file_id: int) -> StreamingResponse:
    row = repository.get_file(file_id)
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


def _build_batch_download_response(file_ids: list[int]) -> StreamingResponse:
    try:
        rows = service.get_batch_files(file_ids)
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

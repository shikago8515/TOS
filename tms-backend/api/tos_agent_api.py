from __future__ import annotations

import asyncio
import logging
import re
import time
from collections.abc import AsyncIterator, Callable, Sequence
from functools import lru_cache
from pathlib import Path
from typing import NoReturn, TypeVar

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Body,
    Depends,
    File,
    Form,
    Header,
    HTTPException,
    Query,
    Request,
    UploadFile,
)
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from modules.tos_agent.config import AgentConfigurationError
from modules.tos_agent.model_gateway import ModelUnavailableError
from modules.tos_agent.service import (
    AcceptedAgentRun,
    AgentConflictError,
    AgentDisabledError,
    AgentRequestError,
    ConfirmationChallengeResponse,
    ConfirmRunRequest,
    PublicAgentEvent,
    PublicAgentThread,
    PublicAgentThreadSummary,
    PublicTaskRun,
    TosAgentService,
    UnsafeArtifactError,
    UnsafeUploadError,
    UploadTooLargeError,
    build_tos_agent_service,
)
from modules.tos_agent.store import (
    ArtifactNotFoundError,
    AttachmentNotFoundError,
    InvalidConfirmationTokenError,
    InvalidStateTransitionError,
    MessageNotFoundError,
    RunNotFoundError,
    StalePlanError,
    ThreadNotFoundError,
    ToolCallNotFoundError,
)
from utils.request_identity import DataScope, require_portal_data_scope


router = APIRouter(prefix="/agent", tags=["TOS Agent"])
logger = logging.getLogger(__name__)

SSE_POLL_INTERVAL_SECONDS = 0.25
SSE_HEARTBEAT_INTERVAL_SECONDS = 10.0
sse_sleep = asyncio.sleep
sse_monotonic = time.monotonic

_INVALID_REQUEST_MESSAGE = "请求参数无效。"
_NOT_FOUND_MESSAGE = "请求的 Agent 记录或结果不存在。"
_CONFLICT_MESSAGE = "当前状态或确认信息已失效。"
_UPLOAD_TOO_LARGE_MESSAGE = "上传文件过大。"
_SERVICE_UNAVAILABLE_MESSAGE = "TOS Agent 当前不可用，请稍后重试。"
_INTERNAL_ERROR_MESSAGE = "TOS Agent 服务暂时不可用，请稍后重试。"
_INVALID_CURSOR_MESSAGE = "事件游标无效。"
_MAX_EVENT_ID = 9_223_372_036_854_775_807
_MAX_EVENT_ID_TEXT = str(_MAX_EVENT_ID)
_DECIMAL_CURSOR_PATTERN = re.compile(r"[0-9]+")
_THREAD_LIMIT_PATTERN = re.compile(r"[0-9]+")

_NOT_FOUND_ERRORS = (
    ThreadNotFoundError,
    AttachmentNotFoundError,
    ArtifactNotFoundError,
    MessageNotFoundError,
    RunNotFoundError,
    ToolCallNotFoundError,
    UnsafeArtifactError,
)
_CONFLICT_ERRORS = (
    AgentConflictError,
    InvalidStateTransitionError,
    StalePlanError,
    InvalidConfirmationTokenError,
)
_UNAVAILABLE_ERRORS = (
    AgentDisabledError,
    AgentConfigurationError,
    ModelUnavailableError,
)


class CreateThreadRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    title: str = Field(default="新对话", min_length=1, max_length=500)


@lru_cache(maxsize=1)
def _cached_service() -> TosAgentService:
    return build_tos_agent_service()


service_factory: Callable[[], TosAgentService] = _cached_service
_started_service: TosAgentService | None = None


def startup_tos_agent_service() -> None:
    """恢复被本地进程中断的 Run；禁用状态不会创建运行目录。"""

    global _started_service
    if _started_service is not None:
        return

    service: TosAgentService | None = None
    try:
        service = service_factory()
        service.recover_interrupted_runs()
    except AgentDisabledError:
        logger.info("TOS Agent startup skipped code=feature_disabled")
        return
    except Exception as error:
        if service is None:
            code = "service_build_failed"
        else:
            code = "recovery_failed"
            try:
                service.close()
            except Exception as close_error:
                _log_internal_error("recovery_cleanup_failed", close_error)
        _cached_service.cache_clear()
        _log_internal_error(code, error)
        return

    _started_service = service


def shutdown_tos_agent_service() -> None:
    """关闭已启动实例并清空缓存；重复调用保持安全。"""

    global _started_service
    service = _started_service
    _started_service = None
    try:
        if service is not None:
            service.close()
    except Exception as error:
        _log_internal_error("shutdown_failed", error)
    finally:
        _cached_service.cache_clear()


@router.post("/threads", status_code=201, response_model=PublicAgentThread)
def create_thread(
    request: CreateThreadRequest | None = Body(default=None),
) -> PublicAgentThread:
    payload = request or CreateThreadRequest()
    service = _get_service()
    return _invoke(service, lambda: service.create_thread(payload.title))


@router.get("/threads", response_model=tuple[PublicAgentThreadSummary, ...])
def list_threads(limit: str | None = Query(default=None)) -> tuple[PublicAgentThreadSummary, ...]:
    parsed_limit = _parse_thread_limit(limit)
    service = _get_service()
    return _invoke(service, lambda: service.list_threads(parsed_limit))


@router.get("/threads/{thread_id}", response_model=PublicAgentThread)
def get_thread(thread_id: str) -> PublicAgentThread:
    service = _get_service()
    return _invoke(service, lambda: service.get_thread(thread_id))


@router.post(
    "/threads/{thread_id}/messages",
    status_code=202,
    response_model=AcceptedAgentRun,
)
async def submit_message(
    thread_id: str,
    background_tasks: BackgroundTasks,
    content: str = Form(..., min_length=1, max_length=2_000),
    files: list[UploadFile] | None = File(default=None),
) -> AcceptedAgentRun:
    uploads = tuple(files or ())
    try:
        service = _get_service()
        accepted = _invoke(
            service,
            lambda: service.submit_message(thread_id, content, uploads),
        )
        background_tasks.add_task(service.process_run, accepted.run_id)
        return accepted
    finally:
        await _close_uploads(uploads)


@router.get("/threads/{thread_id}/events")
async def stream_thread_events(
    request: Request,
    thread_id: str,
    after_event_id: str | None = Query(default=None),
    last_event_id: str | None = Header(default=None, alias="Last-Event-ID"),
) -> StreamingResponse:
    cursor = _parse_event_cursor(
        after_event_id if after_event_id is not None else last_event_id
    )
    service = _get_service()
    _invoke(service, lambda: service.get_thread(thread_id))
    return StreamingResponse(
        _stream_events(request, service, thread_id, cursor),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post(
    "/runs/{run_id}/confirmation-challenge",
    response_model=ConfirmationChallengeResponse,
)
def issue_confirmation_challenge(run_id: str) -> ConfirmationChallengeResponse:
    service = _get_service()
    return _invoke(
        service,
        lambda: service.issue_confirmation_challenge(run_id),
    )


@router.post(
    "/runs/{run_id}/confirm",
    status_code=202,
    response_model=AcceptedAgentRun,
)
def confirm_run(
    run_id: str,
    request: ConfirmRunRequest,
    background_tasks: BackgroundTasks,
    scope: DataScope = Depends(require_portal_data_scope),
) -> AcceptedAgentRun:
    service = _get_service()
    accepted = _invoke(service, lambda: service.confirm_run(run_id, request))
    background_tasks.add_task(service.execute_confirmed_run, accepted.run_id, scope)
    return accepted


@router.post("/runs/{run_id}/cancel", response_model=PublicTaskRun)
def cancel_run(run_id: str) -> PublicTaskRun:
    service = _get_service()
    return _invoke(service, lambda: service.cancel_run(run_id))


@router.get("/artifacts/{artifact_id}/download")
def download_artifact(artifact_id: str) -> FileResponse:
    service = _get_service()
    output_path = _invoke(service, lambda: service.get_artifact_path(artifact_id))
    return FileResponse(
        output_path,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        filename=Path(output_path).name,
    )


def encode_sse(event: PublicAgentEvent) -> str:
    payload = event.model_dump_json(by_alias=True)
    return (
        f"id: {event.event_id}\n"
        f"event: {event.event_type}\n"
        f"data: {payload}\n\n"
    )


async def _stream_events(
    request: Request,
    service: TosAgentService,
    thread_id: str,
    initial_cursor: int,
) -> AsyncIterator[str]:
    cursor = initial_cursor
    last_heartbeat_at = sse_monotonic()

    while True:
        if await request.is_disconnected():
            return

        try:
            events = service.list_events(thread_id, cursor)
        except asyncio.CancelledError:
            raise
        except Exception as error:
            _log_internal_error("event_poll_failed", error)
            return

        emitted = False
        for event in sorted(events, key=lambda item: item.event_id):
            if event.event_id <= cursor:
                continue
            yield encode_sse(event)
            cursor = event.event_id
            emitted = True

        now = sse_monotonic()
        if emitted:
            last_heartbeat_at = now
        elif now - last_heartbeat_at >= SSE_HEARTBEAT_INTERVAL_SECONDS:
            yield ": keep-alive\n\n"
            last_heartbeat_at = now

        await sse_sleep(SSE_POLL_INTERVAL_SECONDS)


async def _close_uploads(uploads: Sequence[UploadFile]) -> None:
    if not uploads:
        return
    results = await asyncio.gather(
        *(upload.close() for upload in uploads),
        return_exceptions=True,
    )
    for result in results:
        if isinstance(result, BaseException):
            _log_internal_error("upload_close_failed", result)


def _parse_event_cursor(raw_value: str | None) -> int:
    if raw_value is None:
        return 0
    if _DECIMAL_CURSOR_PATTERN.fullmatch(raw_value) is None:
        raise HTTPException(status_code=400, detail=_INVALID_CURSOR_MESSAGE)
    normalized = raw_value.lstrip("0") or "0"
    if (
        len(normalized) > len(_MAX_EVENT_ID_TEXT)
        or (
            len(normalized) == len(_MAX_EVENT_ID_TEXT)
            and normalized > _MAX_EVENT_ID_TEXT
        )
    ):
        raise HTTPException(status_code=400, detail=_INVALID_CURSOR_MESSAGE)
    try:
        cursor = int(normalized)
    except (ValueError, OverflowError) as error:
        raise HTTPException(status_code=400, detail=_INVALID_CURSOR_MESSAGE) from error
    return cursor


def _parse_thread_limit(raw_value: str | None) -> int:
    if raw_value is None:
        return 50
    if (
        len(raw_value) > 2
        or _THREAD_LIMIT_PATTERN.fullmatch(raw_value) is None
    ):
        raise HTTPException(status_code=400, detail=_INVALID_REQUEST_MESSAGE)
    limit = int(raw_value)
    if not 1 <= limit <= 50:
        raise HTTPException(status_code=400, detail=_INVALID_REQUEST_MESSAGE)
    return limit


def _get_service() -> TosAgentService:
    try:
        return service_factory()
    except Exception as error:
        _raise_mapped_error(error)


_ResultT = TypeVar("_ResultT")


def _invoke(service: TosAgentService, callback: Callable[[], _ResultT]) -> _ResultT:
    del service
    try:
        return callback()
    except Exception as error:
        _raise_mapped_error(error)


def _raise_mapped_error(error: Exception) -> NoReturn:
    if isinstance(error, UploadTooLargeError):
        raise HTTPException(status_code=413, detail=_UPLOAD_TOO_LARGE_MESSAGE) from error
    if isinstance(error, (AgentRequestError, UnsafeUploadError)):
        raise HTTPException(status_code=400, detail=_INVALID_REQUEST_MESSAGE) from error
    if isinstance(error, _NOT_FOUND_ERRORS):
        raise HTTPException(status_code=404, detail=_NOT_FOUND_MESSAGE) from error
    if isinstance(error, _CONFLICT_ERRORS):
        raise HTTPException(status_code=409, detail=_CONFLICT_MESSAGE) from error
    if isinstance(error, _UNAVAILABLE_ERRORS):
        raise HTTPException(status_code=503, detail=_SERVICE_UNAVAILABLE_MESSAGE) from error

    _log_internal_error("request_failed", error)
    raise HTTPException(status_code=500, detail=_INTERNAL_ERROR_MESSAGE) from error


def _log_internal_error(code: str, error: BaseException) -> None:
    logger.error(
        "TOS Agent internal failure code=%s error_type=%s",
        code,
        type(error).__name__,
    )


__all__ = [
    "CreateThreadRequest",
    "SSE_HEARTBEAT_INTERVAL_SECONDS",
    "SSE_POLL_INTERVAL_SECONDS",
    "encode_sse",
    "router",
    "service_factory",
    "shutdown_tos_agent_service",
    "startup_tos_agent_service",
]

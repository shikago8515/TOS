from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from utils import task_queue


router = APIRouter(prefix="/tasks/queue", tags=["Task Queue"])


class SubmitTaskRequest(BaseModel):
    module: str = Field(..., min_length=1)
    payload: dict[str, Any] = Field(default_factory=dict)
    source: str = "agent"
    maxAttempts: int = Field(default=3, ge=1, le=20)
    priority: int | None = None


class ClaimTaskRequest(BaseModel):
    workerId: str = Field(default="default-worker", min_length=1)
    timeoutSeconds: int = Field(default=0, ge=0, le=30)


class CompleteTaskRequest(BaseModel):
    result: dict[str, Any] = Field(default_factory=dict)


class FailTaskRequest(BaseModel):
    error: str = Field(..., min_length=1)
    retry: bool = False


@router.post("/submit")
def submit_task(request: SubmitTaskRequest) -> dict[str, Any]:
    try:
        task = task_queue.enqueue_task(
            module=request.module,
            payload=request.payload,
            source=request.source,
            max_attempts=request.maxAttempts,
            priority=request.priority,
        )
        return {"ok": True, "task": task}
    except Exception as exc:
        raise queue_http_error(exc) from exc


@router.post("/claim")
def claim_task(request: ClaimTaskRequest) -> dict[str, Any]:
    try:
        task = task_queue.claim_task(
            worker_id=request.workerId,
            timeout_seconds=request.timeoutSeconds,
        )
        return {"ok": True, "task": task}
    except Exception as exc:
        raise queue_http_error(exc) from exc


@router.get("/jobs/{task_id}")
def get_task(task_id: str) -> dict[str, Any]:
    try:
        task = task_queue.get_task(task_id)
    except Exception as exc:
        raise queue_http_error(exc) from exc
    if not task:
        raise HTTPException(status_code=404, detail=f"TOS task not found: {task_id}")
    return {"ok": True, "task": task}


@router.post("/jobs/{task_id}/complete")
def complete_task(task_id: str, request: CompleteTaskRequest) -> dict[str, Any]:
    try:
        task = task_queue.complete_task(task_id, result=request.result)
        return {"ok": True, "task": task}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise queue_http_error(exc) from exc


@router.post("/jobs/{task_id}/fail")
def fail_task(task_id: str, request: FailTaskRequest) -> dict[str, Any]:
    try:
        task = task_queue.fail_task(task_id, error=request.error, retry=request.retry)
        return {"ok": True, "task": task}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise queue_http_error(exc) from exc


@router.get("/stats")
def get_queue_stats() -> dict[str, Any]:
    try:
        return {"ok": True, "stats": task_queue.queue_stats()}
    except Exception as exc:
        raise queue_http_error(exc) from exc


@router.get("/health")
def get_queue_health() -> dict[str, Any]:
    health = task_queue.queue_health()
    return {"ok": bool(health.get("ok")), "queue": health}


def queue_http_error(exc: Exception) -> HTTPException:
    return HTTPException(
        status_code=503,
        detail={
            "message": str(exc),
            "errorType": exc.__class__.__name__,
        },
    )

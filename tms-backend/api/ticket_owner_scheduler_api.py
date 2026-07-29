from __future__ import annotations

import hmac
import os
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, Header, HTTPException, Query
from pydantic import BaseModel, Field

from api.automation_storage_api import RunUpdatePayload, finish_run
from utils.credential_crypto import decrypt_secret
from utils.minio_storage import get_minio_bucket
from utils.mysql_store import (
    create_automation_batch,
    create_automation_batch_attempt,
    create_automation_run,
    get_automation_credentials,
    list_automation_run_files,
    update_automation_run,
)
from utils.ticket_owner_schedule_store import (
    claim_due_ticket_owner_job,
    complete_ticket_owner_job,
    compute_next_run_at,
    create_ticket_owner_schedule,
    delete_ticket_owner_schedule,
    get_ticket_owner_job,
    get_ticket_owner_schedule,
    list_ticket_owner_jobs,
    list_ticket_owner_schedules,
    mark_ticket_owner_job_running,
    update_ticket_owner_schedule,
)


router = APIRouter(
    prefix="/automation/ticket-owner-statistics/scheduler",
    tags=["Ticket Owner Scheduler"],
)
UTC = timezone.utc
BEIJING_TZ = timezone(timedelta(hours=8))
TICKET_OWNER_AUTOMATION_ID = "ticket-owner-statistics"
TICKET_OWNER_BUCKET_KEY = "ticket_owner_statistics"
TICKET_OWNER_OBJECT_ROOT = "ticket-owner-statistics"
MICROSOFT_CREDENTIAL_MODULE_IDS = (
    TICKET_OWNER_AUTOMATION_ID,
    "microsoft-login-n8n",
)


class TicketOwnerSchedulePayload(BaseModel):
    scheduleName: str = Field(default="Ticket ownership 定时任务", min_length=1, max_length=255)
    accountKey: str = Field(default="default", min_length=1, max_length=128)
    cadence: str = "daily"
    runTime: str = "09:00"
    intervalMinutes: int = Field(default=60, ge=15, le=10080)
    weekdays: list[int] = Field(default_factory=lambda: [1, 2, 3, 4, 5])
    timezone: str = "Asia/Shanghai"
    enabled: bool = True
    maxTicketCount: int = Field(default=200, ge=1, le=2000)
    detailConcurrency: int = Field(default=6, ge=1, le=12)
    requestFirst: bool = True
    options: dict[str, Any] = Field(default_factory=dict)


class ScheduledJobCompletePayload(BaseModel):
    result: dict[str, Any] = Field(default_factory=dict)
    message: str = ""


@router.get("/schedules")
def read_ticket_owner_schedules() -> dict[str, Any]:
    schedules = [_schedule_payload(row) for row in list_ticket_owner_schedules()]
    return {
        "ok": True,
        "schedules": schedules,
    }


@router.post("/schedules")
def add_ticket_owner_schedule(payload: TicketOwnerSchedulePayload) -> dict[str, Any]:
    normalized = _normalize_schedule_payload(payload)
    _assert_account_ready(normalized["account_key"])
    try:
        normalized["next_run_at"] = compute_next_run_at(normalized)
        row = create_ticket_owner_schedule(normalized)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {
        "ok": True,
        "schedule": _schedule_payload(row),
    }


@router.put("/schedules/{schedule_id}")
def edit_ticket_owner_schedule(
    schedule_id: str,
    payload: TicketOwnerSchedulePayload,
) -> dict[str, Any]:
    if not get_ticket_owner_schedule(schedule_id):
        raise HTTPException(status_code=404, detail="定时计划不存在。")
    normalized = _normalize_schedule_payload(payload)
    _assert_account_ready(normalized["account_key"])
    try:
        row = update_ticket_owner_schedule(schedule_id, normalized)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {
        "ok": True,
        "schedule": _schedule_payload(row or {}),
    }


@router.delete("/schedules/{schedule_id}")
def remove_ticket_owner_schedule(schedule_id: str) -> dict[str, Any]:
    if not get_ticket_owner_schedule(schedule_id):
        raise HTTPException(status_code=404, detail="定时计划不存在。")
    return {
        "ok": True,
        "scheduleId": schedule_id,
        "deleted": delete_ticket_owner_schedule(schedule_id),
    }


@router.get("/jobs")
def read_ticket_owner_schedule_jobs(
    scheduleId: str | None = Query(None),
    limit: int = Query(50, ge=1, le=200),
) -> dict[str, Any]:
    jobs = [
        _job_payload(row, include_files=True)
        for row in list_ticket_owner_jobs(schedule_id=scheduleId, limit=limit)
    ]
    return {
        "ok": True,
        "jobs": jobs,
    }


@router.post("/jobs/claim")
def claim_ticket_owner_schedule_job(
    x_tos_scheduler_token: str = Header(default="", alias="X-TOS-Scheduler-Token"),
) -> dict[str, Any]:
    _authorize_scheduler(x_tos_scheduler_token)
    job = claim_due_ticket_owner_job()
    if not job:
        return {
            "ok": True,
            "job": None,
            "message": "当前没有到期的 Ticket ownership 定时任务。",
        }

    try:
        _create_job_run_records(job)
    except Exception as exc:
        complete_ticket_owner_job(
            job["job_id"],
            status="failed",
            message=f"创建服务器运行记录失败：{exc}",
            result_summary={"phase": "create-run-record"},
        )
        raise

    return {
        "ok": True,
        "job": _job_payload(job),
    }


@router.get("/jobs/{job_id}/payload")
def read_ticket_owner_schedule_job_payload(
    job_id: str,
    x_tos_scheduler_token: str = Header(default="", alias="X-TOS-Scheduler-Token"),
) -> dict[str, Any]:
    _authorize_scheduler(x_tos_scheduler_token)
    job = get_ticket_owner_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="定时任务不存在。")
    if str(job.get("status") or "").lower() not in {"claimed", "running"}:
        raise HTTPException(status_code=409, detail="定时任务当前状态不允许执行。")

    username, password, source_module_id = _resolve_credentials(job.get("account_key") or "default")
    mark_ticket_owner_job_running(
        job_id,
        "北京服务器浏览器已领取任务，正在登录 Microsoft / SAP BTP。",
    )
    return {
        "ok": True,
        "jobId": job_id,
        "runId": job["run_id"],
        "batchId": job["batch_id"],
        "attemptId": job["attempt_id"],
        "payload": {
            "username": username,
            "password": password,
            "headless": True,
            "showBrowserProgressOverlay": False,
            "keepBrowserOpenOnErrorMs": 0,
            "maxTicketCount": int(job.get("max_ticket_count") or 200),
            "detailConcurrency": int(job.get("detail_concurrency") or 6),
            "requestFirst": bool(job.get("request_first", True)),
            "backendRunId": job["run_id"],
            "batchId": job["batch_id"],
            "attemptId": job["attempt_id"],
            "resumeMode": "new",
            "checkpointEnabled": True,
            "checkpoint": {
                "enabled": True,
                "runId": job["run_id"],
                "batchId": job["batch_id"],
                "attemptId": job["attempt_id"],
                "mode": "new",
                "snapshot": {},
            },
            **(job.get("options") or {}),
        },
        "credentialSourceModuleId": source_module_id,
    }


@router.post("/jobs/{job_id}/complete")
async def finish_ticket_owner_schedule_job(
    job_id: str,
    payload: ScheduledJobCompletePayload,
    x_tos_scheduler_token: str = Header(default="", alias="X-TOS-Scheduler-Token"),
) -> dict[str, Any]:
    _authorize_scheduler(x_tos_scheduler_token)
    job = get_ticket_owner_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="定时任务不存在。")

    result = payload.result if isinstance(payload.result, dict) else {}
    summary = _result_summary(result)
    status = _result_status(result, summary)
    message = (
        payload.message.strip()
        or str(result.get("message") or "").strip()
        or _default_completion_message(status, summary)
    )

    try:
        existing_roles = {
            str(item.get("file_role") or "")
            for item in list_automation_run_files(job["run_id"])
        }
        if {"result_excel", "result_json"}.issubset(existing_roles):
            run_row = update_automation_run(
                job["run_id"],
                status,
                message,
                result,
                datetime.utcnow(),
            )
            run_result = {
                "run": run_row,
                "files": [],
                "warnings": [],
            }
        else:
            run_payload = RunUpdatePayload(
                status=status,
                message=message,
                result=result,
                resultFiles=[],
            )
            run_result = await finish_run(job["run_id"], run_payload)
    except Exception as exc:
        failed_message = f"结果归档失败：{exc}"
        complete_ticket_owner_job(
            job_id,
            status="failed",
            message=failed_message,
            result_summary={**summary, "archiveFailed": True},
        )
        raise

    updated_job = complete_ticket_owner_job(
        job_id,
        status=status,
        message=message,
        result_summary=summary,
    )
    job_response = _job_payload(updated_job or job, include_files=True)
    return {
        "ok": status in {"success", "partial"},
        "job": job_response,
        "run": run_result.get("run"),
        "files": job_response.get("files", []),
        "warnings": run_result.get("warnings", []),
    }


def _create_job_run_records(job: dict[str, Any]) -> None:
    run_id = str(job["run_id"])
    batch_id = str(job["batch_id"])
    attempt_id = str(job["attempt_id"])
    scheduled_for = job.get("scheduled_for") or datetime.utcnow()
    schedule_name = str(job.get("schedule_name") or "Ticket ownership 定时任务")
    create_automation_run({
        "run_id": run_id,
        "automation_id": TICKET_OWNER_AUTOMATION_ID,
        "module_id": TICKET_OWNER_AUTOMATION_ID,
        "run_name": f"{schedule_name}（定时）",
        "status": "running",
        "message": "n8n 已触发北京服务器 Ticket ownership 定时采集。",
        "started_at": datetime.utcnow(),
    })
    date_folder = _as_beijing(scheduled_for).strftime("%Y-%m-%d")
    object_prefix = f"{TICKET_OWNER_OBJECT_ROOT}/{date_folder}/{batch_id}"
    create_automation_batch({
        "batch_id": batch_id,
        "automation_id": TICKET_OWNER_AUTOMATION_ID,
        "module_id": TICKET_OWNER_AUTOMATION_ID,
        "run_id": run_id,
        "batch_name": schedule_name,
        "source_file_name": "",
        "source_file_sha256": "",
        "source_file": {},
        "status": "pending",
        "message": "等待北京服务器浏览器开始采集。",
        "checkpoint": {
            "status": "pending",
            "source": "n8n-scheduler",
            "jobId": job["job_id"],
            "scheduleId": job["schedule_id"],
            "runId": run_id,
            "batchId": batch_id,
            "attemptId": attempt_id,
        },
        "bucket": get_minio_bucket(TICKET_OWNER_BUCKET_KEY),
        "object_prefix": object_prefix,
    })
    create_automation_batch_attempt({
        "attempt_id": attempt_id,
        "batch_id": batch_id,
        "run_id": run_id,
        "mode": "new",
        "status": "running",
        "message": "n8n scheduled attempt created",
        "started_at": datetime.utcnow(),
    })


def _normalize_schedule_payload(payload: TicketOwnerSchedulePayload) -> dict[str, Any]:
    cadence = payload.cadence.strip().lower()
    if cadence not in {"daily", "weekly", "interval"}:
        raise HTTPException(status_code=400, detail="执行频率只支持 daily、weekly 或 interval。")
    weekdays = sorted({int(day) for day in payload.weekdays if 1 <= int(day) <= 7})
    if cadence == "weekly" and not weekdays:
        raise HTTPException(status_code=400, detail="每周执行至少选择一天。")
    return {
        "schedule_name": payload.scheduleName.strip(),
        "account_key": payload.accountKey.strip() or "default",
        "cadence": cadence,
        "run_time": payload.runTime.strip() or "09:00",
        "interval_minutes": payload.intervalMinutes,
        "weekdays": weekdays or [1, 2, 3, 4, 5],
        "timezone_name": payload.timezone.strip() or "Asia/Shanghai",
        "enabled": payload.enabled,
        "max_ticket_count": payload.maxTicketCount,
        "detail_concurrency": payload.detailConcurrency,
        "request_first": payload.requestFirst,
        "options": _sanitize_options(payload.options),
    }


def _assert_account_ready(account_key: str) -> None:
    try:
        _resolve_credentials(account_key)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=409, detail="账号档案当前无法使用，请重新保存密码。") from exc


def _resolve_credentials(account_key: str) -> tuple[str, str, str]:
    saw_row = False
    for module_id in MICROSOFT_CREDENTIAL_MODULE_IDS:
        row = get_automation_credentials(module_id, account_key)
        if not row:
            continue
        saw_row = True
        try:
            password = decrypt_secret(str(row.get("password_ciphertext") or ""))
        except ValueError:
            continue
        username = str(row.get("username") or "").strip()
        if username and password:
            return username, password, module_id
    if saw_row:
        raise HTTPException(status_code=409, detail="已保存的账号密码无法解密，请在账号档案中重新保存。")
    raise HTTPException(status_code=404, detail="未找到所选账号档案，请先在 Ticket ownership 页面保存账号密码。")


def _authorize_scheduler(provided: str) -> None:
    expected = str(os.environ.get("TOS_N8N_SERVICE_TOKEN") or "").strip()
    if not expected:
        raise HTTPException(status_code=503, detail="服务器尚未配置 n8n 调度服务令牌。")
    if not provided or not hmac.compare_digest(provided, expected):
        raise HTTPException(status_code=401, detail="无效的 n8n 调度服务令牌。")


def _sanitize_options(options: dict[str, Any]) -> dict[str, Any]:
    safe: dict[str, Any] = {}
    allowed = {
        "taskCenterLoadTimeoutMs",
        "navigationTimeoutMs",
        "detailPageTimeoutMs",
        "maxTicketAttemptCount",
        "releaseLookupFiles",
        "factoryPriceFiles",
    }
    for key, value in (options or {}).items():
        if key in allowed:
            safe[key] = value
    return safe


def _result_summary(result: dict[str, Any]) -> dict[str, Any]:
    ticket = result.get("ticketOwnerStatistics") if isinstance(result.get("ticketOwnerStatistics"), dict) else {}
    workflow = result.get("workflowResult") if isinstance(result.get("workflowResult"), dict) else {}
    return {
        "rowCount": int(ticket.get("rowCount") or workflow.get("rowCount") or 0),
        "failedTicketCount": int(ticket.get("failedTicketCount") or workflow.get("failedTicketCount") or 0),
        "attemptedTicketCount": int(ticket.get("attemptedTicketCount") or workflow.get("attemptedTicketCount") or 0),
        "selectedTaskTypes": ticket.get("selectedTaskTypes") or workflow.get("selectedTaskTypes") or [],
        "executorOk": bool(result.get("ok")),
        "loginSuccess": bool(result.get("loginSuccess")),
    }


def _result_status(result: dict[str, Any], summary: dict[str, Any]) -> str:
    row_count = int(summary.get("rowCount") or 0)
    failed_count = int(summary.get("failedTicketCount") or 0)
    if result.get("ok") is True and failed_count <= 0:
        return "success"
    if row_count > 0:
        return "partial"
    return "failed"


def _default_completion_message(status: str, summary: dict[str, Any]) -> str:
    row_count = int(summary.get("rowCount") or 0)
    failed_count = int(summary.get("failedTicketCount") or 0)
    if status == "success":
        return f"定时采集完成，已导出 {row_count} 条 Ticket ownership 记录。"
    if status == "partial":
        return f"定时采集部分完成，已导出 {row_count} 条，失败 {failed_count} 条。"
    return "定时采集失败，未生成可用的 Ticket ownership 记录。"


def _schedule_payload(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "scheduleId": row.get("schedule_id", ""),
        "scheduleName": row.get("schedule_name", ""),
        "accountKey": row.get("account_key", "default"),
        "cadence": row.get("cadence", "daily"),
        "runTime": _time_text(row.get("run_time")),
        "intervalMinutes": int(row.get("interval_minutes") or 60),
        "weekdays": row.get("weekdays") or [],
        "timezone": row.get("timezone_name") or "Asia/Shanghai",
        "enabled": bool(row.get("enabled")),
        "maxTicketCount": int(row.get("max_ticket_count") or 200),
        "detailConcurrency": int(row.get("detail_concurrency") or 6),
        "requestFirst": bool(row.get("request_first", True)),
        "nextRunAt": _utc_iso(row.get("next_run_at")),
        "nextRunAtBeijing": _beijing_iso(row.get("next_run_at")),
        "lastRunAt": _utc_iso(row.get("last_run_at")),
        "lastRunAtBeijing": _beijing_iso(row.get("last_run_at")),
        "createdAt": _utc_iso(row.get("created_at")),
        "updatedAt": _utc_iso(row.get("updated_at")),
    }


def _job_payload(row: dict[str, Any], *, include_files: bool = False) -> dict[str, Any]:
    run_id = str(row.get("run_id") or "")
    files = []
    if include_files and run_id:
        files = [
            {
                "id": item.get("id"),
                "fileRole": item.get("file_role", ""),
                "fileName": item.get("original_filename", ""),
                "contentType": item.get("content_type", ""),
                "fileSize": int(item.get("file_size") or 0),
                "downloadPath": f"/api/automation/run-files/{item['id']}/download",
            }
            for item in list_automation_run_files(run_id)
            if item.get("id")
        ]
    return {
        "jobId": row.get("job_id", ""),
        "scheduleId": row.get("schedule_id", ""),
        "scheduleName": row.get("schedule_name", ""),
        "runId": run_id,
        "batchId": row.get("batch_id", ""),
        "attemptId": row.get("attempt_id", ""),
        "status": row.get("status", ""),
        "message": row.get("message", ""),
        "scheduledFor": _utc_iso(row.get("scheduled_for")),
        "scheduledForBeijing": _beijing_iso(row.get("scheduled_for")),
        "startedAt": _utc_iso(row.get("started_at")),
        "finishedAt": _utc_iso(row.get("finished_at")),
        "resultSummary": row.get("result_summary") or {},
        "files": files,
    }


def _utc_iso(value: Any) -> str:
    if not isinstance(value, datetime):
        return ""
    aware = value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)
    return aware.isoformat().replace("+00:00", "Z")


def _beijing_iso(value: Any) -> str:
    if not isinstance(value, datetime):
        return ""
    return _as_beijing(value).isoformat()


def _as_beijing(value: datetime) -> datetime:
    aware = value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)
    return aware.astimezone(BEIJING_TZ)


def _time_text(value: Any) -> str:
    if hasattr(value, "strftime"):
        return value.strftime("%H:%M")
    text = str(value or "09:00")
    return text[:5]

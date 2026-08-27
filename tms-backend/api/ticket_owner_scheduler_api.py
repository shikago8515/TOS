from __future__ import annotations

import hmac
import hashlib
import json
import os
import re
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, File, Header, HTTPException, Query, Request, UploadFile
from pydantic import BaseModel, Field

from api.automation_storage_api import (
    RunUpdatePayload,
    automation_run_file_download_response,
    compact_ticket_owner_database_result,
    finish_run,
)
from utils.credential_crypto import decrypt_secret
from utils.minio_storage import get_minio_bucket
from utils.mysql_store import (
    create_automation_batch,
    create_automation_batch_attempt,
    create_automation_run,
    get_automation_batch,
    get_automation_batch_attempt,
    get_automation_credentials,
    get_automation_run_file,
    list_automation_run_files,
    list_automation_run_files_for_runs,
    update_automation_batch_attempt,
    update_automation_batch_checkpoint,
    update_automation_run,
)
from utils.ticket_owner_schedule_store import (
    begin_ticket_owner_job_completion,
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
    queue_ticket_owner_job,
    update_ticket_owner_schedule,
    update_ticket_owner_schedule_options,
)
from utils.ticket_owner_schedule_auxiliary_files import (
    build_schedule_auxiliary_executor_payload,
    clear_schedule_auxiliary_files,
    preserve_schedule_auxiliary_files,
    public_schedule_auxiliary_files,
    replace_schedule_auxiliary_files,
    store_schedule_auxiliary_files,
)
from utils.request_identity import DataScope, require_workspace_data_scope


router = APIRouter(
    prefix="/automation/ticket-owner-statistics/scheduler",
    tags=["Ticket Owner Scheduler"],
)
UTC = timezone.utc
BEIJING_TZ = timezone(timedelta(hours=8))
TERMINAL_JOB_STATUSES = frozenset({"success", "partial", "failed", "interrupted"})
SCHEDULE_OWNER_OPTION = "_schedulerOwner"
SCHEDULE_NOTIFICATION_EMAIL_OPTION = "notificationEmail"
DEFAULT_NOTIFICATION_EMAIL = "lupen_lu@dg.luenthai.com"
NOTIFICATION_EMAIL_PATTERN = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
TICKET_OWNER_AUTOMATION_ID = "ticket-owner-statistics"
TICKET_OWNER_WORKSPACE_CODE = "jane"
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
    # 0 means "no configured cap": collect every task returned by Task Center.
    maxTicketCount: int = Field(default=0, ge=0)
    detailConcurrency: int = Field(default=6, ge=1, le=12)
    requestFirst: bool = True
    notificationEmail: str = Field(default=DEFAULT_NOTIFICATION_EMAIL, max_length=320)
    options: dict[str, Any] = Field(default_factory=dict)


class ScheduledJobCompletePayload(BaseModel):
    result: dict[str, Any] = Field(default_factory=dict)
    message: str = ""


@router.get("/schedules")
def read_ticket_owner_schedules(request: Request) -> dict[str, Any]:
    scope = require_workspace_data_scope(request, TICKET_OWNER_WORKSPACE_CODE)
    rows = _call_with_optional_scope(list_ticket_owner_schedules, scope=scope)
    schedules = [_schedule_payload(row) for row in rows]
    return {
        "ok": True,
        "schedules": schedules,
    }


@router.post("/schedules")
def add_ticket_owner_schedule(
    payload: TicketOwnerSchedulePayload,
    request: Request,
) -> dict[str, Any]:
    scope = require_workspace_data_scope(request, TICKET_OWNER_WORKSPACE_CODE)
    normalized = _normalize_schedule_payload(payload)
    store_scope = None if scope.is_legacy_all else scope
    _call_with_optional_scope(
        _assert_account_ready,
        normalized["account_key"],
        scope=scope.for_owner_data(),
    )
    try:
        normalized["next_run_at"] = compute_next_run_at(normalized)
        row = _call_with_optional_scope(
            create_ticket_owner_schedule,
            normalized,
            scope=store_scope,
        )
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
    request: Request,
) -> dict[str, Any]:
    scope = require_workspace_data_scope(request, TICKET_OWNER_WORKSPACE_CODE)
    current = _get_accessible_schedule(schedule_id, scope)
    normalized = _normalize_schedule_payload(payload)
    normalized["options"] = preserve_schedule_auxiliary_files(
        current.get("options"),
        normalized.get("options"),
    )
    store_scope = None if scope.is_legacy_all else scope
    _call_with_optional_scope(
        _assert_account_ready,
        normalized["account_key"],
        scope=_job_owner_scope(current),
    )
    try:
        row = _call_with_optional_scope(
            update_ticket_owner_schedule,
            schedule_id,
            normalized,
            scope=store_scope,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {
        "ok": True,
        "schedule": _schedule_payload(row or {}),
    }


@router.post("/schedules/{schedule_id}/auxiliary-files/{file_type}")
async def replace_ticket_owner_schedule_auxiliary_files(
    schedule_id: str,
    file_type: str,
    request: Request,
    files: list[UploadFile] = File(...),
) -> dict[str, Any]:
    scope = require_workspace_data_scope(request, TICKET_OWNER_WORKSPACE_CODE)
    schedule = _get_accessible_schedule(schedule_id, scope)
    try:
        normalized_type, stored_files = await store_schedule_auxiliary_files(
            schedule_id,
            file_type,
            files,
        )
        options = replace_schedule_auxiliary_files(
            schedule.get("options"),
            normalized_type,
            stored_files,
        )
        row = _call_with_optional_scope(
            update_ticket_owner_schedule_options,
            schedule_id,
            options,
            scope=None if scope.is_legacy_all else scope,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=503, detail="辅助表保存失败，请稍后重试。") from exc
    return {
        "ok": True,
        "schedule": _schedule_payload(row or {}),
        "fileType": normalized_type,
        "fileCount": len(stored_files),
    }


@router.delete("/schedules/{schedule_id}/auxiliary-files/{file_type}")
def remove_ticket_owner_schedule_auxiliary_files(
    schedule_id: str,
    file_type: str,
    request: Request,
) -> dict[str, Any]:
    scope = require_workspace_data_scope(request, TICKET_OWNER_WORKSPACE_CODE)
    schedule = _get_accessible_schedule(schedule_id, scope)
    try:
        options = clear_schedule_auxiliary_files(schedule.get("options"), file_type)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    row = _call_with_optional_scope(
        update_ticket_owner_schedule_options,
        schedule_id,
        options,
        scope=None if scope.is_legacy_all else scope,
    )
    return {
        "ok": True,
        "schedule": _schedule_payload(row or {}),
    }


@router.delete("/schedules/{schedule_id}")
def remove_ticket_owner_schedule(
    schedule_id: str,
    request: Request,
) -> dict[str, Any]:
    scope = require_workspace_data_scope(request, TICKET_OWNER_WORKSPACE_CODE)
    _get_accessible_schedule(schedule_id, scope)
    return {
        "ok": True,
        "scheduleId": schedule_id,
        "deleted": _call_with_optional_scope(
            delete_ticket_owner_schedule,
            schedule_id,
            scope=None if scope.is_legacy_all else scope,
        ),
    }


@router.post("/schedules/{schedule_id}/run-now")
def run_ticket_owner_schedule_now(
    schedule_id: str,
    request: Request,
) -> dict[str, Any]:
    scope = require_workspace_data_scope(request, TICKET_OWNER_WORKSPACE_CODE)
    schedule = _get_accessible_schedule(schedule_id, scope)
    store_scope = None if scope.is_legacy_all else scope
    _call_with_optional_scope(
        _assert_account_ready,
        str(schedule.get("account_key") or "default"),
        scope=_job_owner_scope(schedule),
    )
    job = _call_with_optional_scope(
        queue_ticket_owner_job,
        schedule_id,
        scope=store_scope,
    )
    if not job:
        raise HTTPException(status_code=404, detail="定时任务不存在或已删除。")
    return {
        "ok": True,
        "job": _job_payload(job),
        "message": (
            "任务已经在执行，请在历史结果中查看进度。"
            if str(job.get("status") or "").lower() in {"claimed", "running", "finalizing"}
            else "已提交立即执行，n8n 服务器将在一分钟内开始采集。"
        ),
    }


@router.get("/jobs")
def read_ticket_owner_schedule_jobs(
    request: Request,
    scheduleId: str | None = Query(None),
    limit: int = Query(50, ge=1, le=200),
) -> dict[str, Any]:
    scope = require_workspace_data_scope(request, TICKET_OWNER_WORKSPACE_CODE)
    if scheduleId:
        _get_accessible_schedule(scheduleId, scope)
    job_rows = (
        list_ticket_owner_jobs(schedule_id=scheduleId, limit=limit)
        if scope.is_legacy_all
        else list_ticket_owner_jobs(
            schedule_id=scheduleId,
            limit=limit,
            scope=scope,
        )
    )
    files_by_run_id = list_automation_run_files_for_runs([
        str(row.get("run_id") or "")
        for row in job_rows
    ])
    jobs = [
        _job_payload(row, files_by_run_id=files_by_run_id)
        for row in job_rows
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
        failed_message = f"创建服务器运行记录失败：{_exception_message(exc, '未知存储错误')}"
        _finalize_job_records(
            job,
            status="failed",
            message=failed_message,
            result={"phase": "create-run-record", "message": failed_message},
        )
        complete_ticket_owner_job(
            job["job_id"],
            status="failed",
            message=failed_message,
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

    try:
        username, password, source_module_id = _resolve_credentials(
            job.get("account_key") or "default",
            _job_owner_scope(job),
        )
    except Exception as exc:
        message = _exception_message(exc, "读取账号档案失败，定时任务无法开始。")
        _finalize_job_records(
            job,
            status="failed",
            message=message,
            result={"phase": "resolve-credentials", "error": message},
        )
        complete_ticket_owner_job(
            job_id,
            status="failed",
            message=message,
            result_summary={"phase": "resolve-credentials"},
        )
        raise
    try:
        auxiliary_payload = build_schedule_auxiliary_executor_payload(job.get("options"))
    except Exception as exc:
        message = _exception_message(exc, "读取定时任务辅助表失败，任务无法开始。")
        _finalize_job_records(
            job,
            status="failed",
            message=message,
            result={"phase": "load-auxiliary-files", "error": message},
        )
        complete_ticket_owner_job(
            job_id,
            status="failed",
            message=message,
            result_summary={"phase": "load-auxiliary-files"},
        )
        raise HTTPException(status_code=503, detail=message) from exc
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
        "notificationEmail": _notification_email_from_options(job.get("options")),
        "payload": {
            "username": username,
            "password": password,
            "headless": True,
            "showBrowserProgressOverlay": False,
            "keepBrowserOpenOnErrorMs": 0,
            "maxTicketCount": _normalize_ticket_limit(job.get("max_ticket_count")),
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
            **_execution_options(job.get("options")),
            **auxiliary_payload,
        },
        "credentialSourceModuleId": source_module_id,
    }


@router.get("/jobs/{job_id}/files/{file_id}/download")
def download_ticket_owner_schedule_job_file(
    job_id: str,
    file_id: int,
    x_tos_scheduler_token: str = Header(default="", alias="X-TOS-Scheduler-Token"),
):
    """Download one archived result for the exact scheduler job.

    This server-to-server route deliberately stays outside the browser portal
    identity dependency. The existing scheduler token authenticates n8n, while
    the job/run/file checks keep that credential from becoming a general
    automation artifact download capability.
    """

    _authorize_scheduler(x_tos_scheduler_token)
    job = get_ticket_owner_job(job_id)
    if not job or str(job.get("status") or "").lower() not in TERMINAL_JOB_STATUSES:
        raise HTTPException(status_code=404, detail="定时任务结果不存在。")

    row = get_automation_run_file(file_id)
    if (
        not row
        or str(row.get("run_id") or "") != str(job.get("run_id") or "")
        or str(row.get("automation_id") or "") != TICKET_OWNER_AUTOMATION_ID
    ):
        raise HTTPException(status_code=404, detail="定时任务结果文件不存在。")
    return automation_run_file_download_response(row)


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
    if str(job.get("status") or "").lower() in TERMINAL_JOB_STATUSES:
        return _terminal_job_response(job)
    if not begin_ticket_owner_job_completion(job_id):
        current = get_ticket_owner_job(job_id)
        if current and str(current.get("status") or "").lower() in TERMINAL_JOB_STATUSES:
            return _terminal_job_response(current)
        raise HTTPException(status_code=409, detail="该定时任务正在归档，请稍后刷新。")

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
                compact_ticket_owner_database_result(result),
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
        archived_files = list_automation_run_files(job["run_id"])
        archived_roles = {
            str(item.get("file_role") or "")
            for item in archived_files
        }
        required_roles = _required_archive_roles(status)
        warnings = [
            str(item).strip()
            for item in (run_result.get("warnings") or [])
            if str(item).strip()
        ]
        missing_roles = sorted(required_roles - archived_roles)
        if warnings or missing_roles:
            details: list[str] = []
            if missing_roles:
                details.append(f"缺少归档文件：{', '.join(missing_roles)}")
            if warnings:
                details.append("；".join(warnings))
            raise RuntimeError("；".join(details) or "结果文件归档不完整。")
    except Exception as exc:
        failed_message = f"结果归档失败：{_exception_message(exc, '未知归档错误')}"
        failure_summary = {**summary, "archiveFailed": True}
        _finalize_job_records(
            job,
            status="failed",
            message=failed_message,
            result={
                "phase": "archive-results",
                "summary": failure_summary,
                "message": failed_message,
            },
        )
        complete_ticket_owner_job(
            job_id,
            status="failed",
            message=failed_message,
            result_summary=failure_summary,
        )
        raise HTTPException(status_code=503, detail=failed_message) from exc

    try:
        _finalize_job_records(
            job,
            status=status,
            message=message,
            result=result,
            strict=True,
        )
    except Exception as exc:
        failed_message = f"运行记录收尾失败：{_exception_message(exc, '未知存储错误')}"
        failure_summary = {**summary, "finalizeFailed": True}
        _finalize_job_records(
            job,
            status="failed",
            message=failed_message,
            result={
                "phase": "finalize-records",
                "summary": failure_summary,
                "message": failed_message,
            },
        )
        complete_ticket_owner_job(
            job_id,
            status="failed",
            message=failed_message,
            result_summary=failure_summary,
        )
        raise HTTPException(status_code=503, detail=failed_message) from exc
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
        "files": _scheduler_download_files(job_id, job_response.get("files", [])),
        "warnings": run_result.get("warnings", []),
    }


def _create_job_run_records(job: dict[str, Any]) -> None:
    run_id = str(job["run_id"])
    batch_id = str(job["batch_id"])
    attempt_id = str(job["attempt_id"])
    schedule_name = str(job.get("schedule_name") or "Ticket ownership 定时任务")
    job_scope = _job_owner_scope(job)
    create_automation_run({
        "run_id": run_id,
        "automation_id": TICKET_OWNER_AUTOMATION_ID,
        "module_id": TICKET_OWNER_AUTOMATION_ID,
        "run_name": f"{schedule_name}（定时）",
        "status": "running",
        "message": "n8n 已触发北京服务器 Ticket ownership 定时采集。",
        "started_at": datetime.utcnow(),
    }, scope=job_scope)
    # Missed schedules may carry an old scheduled_for value. Storage is grouped
    # by the actual Beijing execution day, never by the historical due date.
    date_folder = _as_beijing(datetime.utcnow()).strftime("%Y-%m-%d")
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
    }, scope=job_scope)
    create_automation_batch_attempt({
        "attempt_id": attempt_id,
        "batch_id": batch_id,
        "run_id": run_id,
        "mode": "new",
        "status": "running",
        "message": "n8n scheduled attempt created",
        "started_at": datetime.utcnow(),
    }, scope=job_scope)


def _normalize_schedule_payload(payload: TicketOwnerSchedulePayload) -> dict[str, Any]:
    cadence = payload.cadence.strip().lower()
    if cadence not in {"daily", "weekly", "interval"}:
        raise HTTPException(status_code=400, detail="执行频率只支持 daily、weekly 或 interval。")
    weekdays = sorted({int(day) for day in payload.weekdays if 1 <= int(day) <= 7})
    if cadence == "weekly" and not weekdays:
        raise HTTPException(status_code=400, detail="每周执行至少选择一天。")
    options = _sanitize_options(payload.options)
    options[SCHEDULE_NOTIFICATION_EMAIL_OPTION] = _normalize_notification_email(
        payload.notificationEmail,
    )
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
        "options": options,
    }


def _assert_account_ready(account_key: str, scope: DataScope | None = None) -> None:
    try:
        _resolve_credentials(account_key, scope)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=409, detail="账号档案当前无法使用，请重新保存密码。") from exc


def _call_with_optional_scope(
    function: Any,
    *args: Any,
    scope: DataScope | None,
) -> Any:
    if scope is None or scope.is_legacy_all:
        return function(*args)
    return function(*args, scope=scope)


def _resolve_credentials(
    account_key: str,
    scope: DataScope | None = None,
) -> tuple[str, str, str]:
    saw_row = False
    for module_id in MICROSOFT_CREDENTIAL_MODULE_IDS:
        row = (
            get_automation_credentials(module_id, account_key)
            if scope is None or scope.is_legacy_all
            else get_automation_credentials(module_id, account_key, scope=scope)
        )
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


def _require_ui_owner(request: Request) -> str:
    """Resolve an optional trusted proxy identity without a browser secret.

    TOS does not currently have a backend-wide user session contract. Therefore
    identity headers are ignored unless the deployment explicitly confirms that
    its reverse proxy overwrites them and enables the opt-in environment flag.
    The default matches the existing automation-credentials API boundary and
    keeps current desktop/public UI requests compatible.
    """
    trust_proxy_identity = (
        str(os.environ.get("TOS_TICKET_SCHEDULER_TRUST_PROXY_IDENTITY") or "")
        .strip()
        .casefold()
        in {"1", "true", "yes", "on"}
    )
    client_host = str(getattr(request.client, "host", "") or "").strip().casefold()
    if not trust_proxy_identity:
        return "local-desktop" if client_host in {"127.0.0.1", "::1", "localhost"} else "shared-desktop"

    identity = next((
        str(request.headers.get(header) or "").strip()
        for header in (
            "Remote-User",
            "Remote-Email",
            "X-Forwarded-User",
            "X-Authenticated-User",
        )
        if str(request.headers.get(header) or "").strip()
    ), "")
    if identity:
        digest = hashlib.sha256(identity.casefold().encode("utf-8")).hexdigest()
        return f"proxy:{digest}"

    if client_host in {"127.0.0.1", "::1", "localhost"}:
        return "local-desktop"

    raise HTTPException(
        status_code=401,
        detail="定时采集页面需要通过已登录的 TOS 入口访问。",
    )


def _get_accessible_schedule(
    schedule_id: str,
    access_scope: DataScope | str,
) -> dict[str, Any]:
    if isinstance(access_scope, DataScope):
        row = get_ticket_owner_schedule(schedule_id, scope=access_scope)
        belongs = bool(row)
    else:
        row = get_ticket_owner_schedule(schedule_id)
        belongs = bool(row) and _schedule_belongs_to(row or {}, access_scope)
    if not row or not belongs:
        # Do not reveal whether another user's schedule exists.
        raise HTTPException(status_code=404, detail="定时计划不存在。")
    return row


def _job_owner_scope(job: dict[str, Any]) -> DataScope | None:
    """恢复定时计划创建人归属，供 n8n 服务端运行及归档使用。"""

    tenant_id = str(job.get("tenant_id") or "").strip()
    owner_user_id = str(job.get("owner_user_id") or "").strip()
    owner_username = str(job.get("owner_username_snapshot") or "").strip()
    if not tenant_id or not owner_user_id or not owner_username:
        return None
    return DataScope(
        tenant_id=tenant_id,
        user_id=owner_user_id,
        username=owner_username,
        permissions=("tos.portal.use",),
        visibility="owner",
    )


def _schedule_belongs_to(row: dict[str, Any], owner_key: str) -> bool:
    options = row.get("options") if isinstance(row.get("options"), dict) else {}
    stored_owner = str(options.get(SCHEDULE_OWNER_OPTION) or "").strip()
    if stored_owner:
        return hmac.compare_digest(stored_owner, owner_key)
    # Legacy owner-less rows follow the pre-auth shared/local access boundary.
    return owner_key in {"local-desktop", "shared-desktop"}


def _execution_options(value: Any) -> dict[str, Any]:
    options = value if isinstance(value, dict) else {}
    return {
        key: item
        for key, item in options.items()
        if (
            isinstance(key, str)
            and not key.startswith("_")
            and key != SCHEDULE_NOTIFICATION_EMAIL_OPTION
        )
    }


def _terminal_job_response(job: dict[str, Any]) -> dict[str, Any]:
    status = str(job.get("status") or "").lower()
    job_response = _job_payload(job, include_files=True)
    return {
        "ok": status in {"success", "partial"},
        "job": job_response,
        "run": None,
        "files": _scheduler_download_files(
            str(job.get("job_id") or ""),
            job_response.get("files", []),
        ),
        "warnings": [],
        "idempotent": True,
    }


def _scheduler_download_files(
    job_id: str,
    files: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Return service-authenticated paths only in the private completion API."""

    normalized_job_id = str(job_id or "").strip()
    if not normalized_job_id:
        return []
    return [
        {
            **item,
            "downloadPath": (
                "/api/automation/ticket-owner-statistics/scheduler/"
                f"jobs/{normalized_job_id}/files/{int(item['id'])}/download"
            ),
        }
        for item in files
        if item.get("id")
    ]


def _required_archive_roles(status: str) -> set[str]:
    if status in {"success", "partial"}:
        return {"result_excel", "result_json"}
    return {"result_json"}


def _finalize_job_records(
    job: dict[str, Any],
    *,
    status: str,
    message: str,
    result: dict[str, Any],
    strict: bool = False,
) -> None:
    """Keep run, batch and attempt terminal states aligned with the job."""
    errors: list[str] = []
    finished_at = datetime.utcnow()
    summary = _result_summary(result) if isinstance(result, dict) else {}
    database_result = compact_ticket_owner_database_result(result)
    batch_status = status if status in TERMINAL_JOB_STATUSES else "failed"

    run_id = str(job.get("run_id") or "").strip()
    if run_id:
        try:
            update_automation_run(run_id, status, message, database_result, finished_at)
        except Exception as exc:  # pragma: no cover - exercised via strict caller
            errors.append(f"run: {exc}")

    batch_id = str(job.get("batch_id") or "").strip()
    if batch_id:
        try:
            batch = get_automation_batch(batch_id)
            if batch:
                checkpoint = _safe_json_dict(batch.get("checkpoint_json"))
                attempted_tickets = int(summary.get("attemptedTicketCount") or 0)
                failed_tickets = int(summary.get("failedTicketCount") or 0)
                completed_tickets = (
                    max(attempted_tickets - failed_tickets, 0)
                    if attempted_tickets
                    else int(summary.get("rowCount") or 0)
                )
                total = max(
                    int(batch.get("total_count") or 0),
                    attempted_tickets,
                    completed_tickets + failed_tickets,
                )
                completed = max(
                    int(batch.get("completed_count") or 0),
                    completed_tickets,
                )
                failed = max(
                    int(batch.get("failed_count") or 0),
                    failed_tickets,
                )
                pending = max(total - completed - failed, 0)
                checkpoint.update({
                    "status": batch_status,
                    "message": message,
                    "resultSummary": summary,
                    "finishedAt": finished_at.isoformat(),
                    "updatedAt": finished_at.isoformat(),
                })
                update_automation_batch_checkpoint(batch_id, {
                    "run_id": run_id,
                    "status": batch_status,
                    "message": message,
                    "total_count": total,
                    "completed_count": completed,
                    "failed_count": failed,
                    "pending_count": pending,
                    "checkpoint": checkpoint,
                    "object_prefix": (
                        f"{TICKET_OWNER_OBJECT_ROOT}/"
                        f"{_as_beijing(finished_at).strftime('%Y-%m-%d')}/"
                        f"{batch_id}"
                    ),
                })
        except Exception as exc:  # pragma: no cover - exercised via strict caller
            errors.append(f"batch: {exc}")

    attempt_id = str(job.get("attempt_id") or "").strip()
    if attempt_id:
        try:
            if get_automation_batch_attempt(attempt_id):
                update_automation_batch_attempt(attempt_id, {
                    "status": batch_status,
                    "message": message,
                    "result": database_result,
                    "finished_at": finished_at,
                })
        except Exception as exc:  # pragma: no cover - exercised via strict caller
            errors.append(f"attempt: {exc}")

    if strict and errors:
        raise RuntimeError("；".join(errors))


def _exception_message(exc: Exception, fallback: str) -> str:
    if isinstance(exc, HTTPException):
        return str(exc.detail or fallback)
    return str(exc).strip() or fallback


def _safe_json_dict(value: Any) -> dict[str, Any]:
    if isinstance(value, dict):
        return dict(value)
    try:
        parsed = json.loads(value or "{}")
    except (TypeError, json.JSONDecodeError):
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _sanitize_options(options: dict[str, Any]) -> dict[str, Any]:
    safe: dict[str, Any] = {}
    allowed = {
        "taskCenterLoadTimeoutMs",
        "navigationTimeoutMs",
        "detailPageTimeoutMs",
        "maxTicketAttemptCount",
    }
    for key, value in (options or {}).items():
        if key in allowed:
            safe[key] = value
    return safe


def _normalize_notification_email(value: Any) -> str:
    email = str(value or "").strip()
    if len(email) > 320 or not NOTIFICATION_EMAIL_PATTERN.fullmatch(email):
        raise HTTPException(status_code=400, detail="请输入有效的报告接收邮箱。")
    return email


def _notification_email_from_options(value: Any) -> str:
    options = value if isinstance(value, dict) else {}
    stored_email = options.get(SCHEDULE_NOTIFICATION_EMAIL_OPTION)
    try:
        return _normalize_notification_email(stored_email or DEFAULT_NOTIFICATION_EMAIL)
    except HTTPException:
        # 兼容升级前的历史计划以及意外写入的旧数据，避免列表或执行接口整体失败。
        return DEFAULT_NOTIFICATION_EMAIL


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


def _normalize_ticket_limit(value: Any) -> int:
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return 0
    return max(0, parsed)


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
        "maxTicketCount": _normalize_ticket_limit(row.get("max_ticket_count")),
        "detailConcurrency": int(row.get("detail_concurrency") or 6),
        "requestFirst": bool(row.get("request_first", True)),
        "notificationEmail": _notification_email_from_options(row.get("options")),
        "auxiliaryFiles": public_schedule_auxiliary_files(row.get("options")),
        "nextRunAt": _utc_iso(row.get("next_run_at")),
        "nextRunAtBeijing": _beijing_iso(row.get("next_run_at")),
        "lastRunAt": _utc_iso(row.get("last_run_at")),
        "lastRunAtBeijing": _beijing_iso(row.get("last_run_at")),
        "createdAt": _utc_iso(row.get("created_at")),
        "updatedAt": _utc_iso(row.get("updated_at")),
    }


def _job_payload(
    row: dict[str, Any],
    *,
    include_files: bool = False,
    files_by_run_id: dict[str, list[dict[str, Any]]] | None = None,
) -> dict[str, Any]:
    run_id = str(row.get("run_id") or "")
    files = []
    if files_by_run_id is not None:
        run_files = files_by_run_id.get(run_id, []) if run_id else []
    elif include_files and run_id:
        run_files = list_automation_run_files(run_id)
    else:
        run_files = []
    if run_files:
        files = [
            {
                "id": item.get("id"),
                "fileRole": item.get("file_role", ""),
                "fileName": item.get("original_filename", ""),
                "contentType": item.get("content_type", ""),
                "fileSize": int(item.get("file_size") or 0),
                "downloadPath": f"/api/automation/run-files/{item['id']}/download",
            }
            for item in run_files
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
    if isinstance(value, timedelta):
        total_seconds = int(value.total_seconds())
        if 0 <= total_seconds < 24 * 60 * 60:
            hours, remainder = divmod(total_seconds, 60 * 60)
            minutes = remainder // 60
            return f"{hours:02d}:{minutes:02d}"
        return "09:00"
    if hasattr(value, "strftime"):
        return value.strftime("%H:%M")
    text = str(value or "09:00").strip()
    match = re.fullmatch(r"(\d{1,2}):(\d{2})(?::\d{0,2})?", text)
    if not match:
        return "09:00"
    hours = int(match.group(1))
    minutes = int(match.group(2))
    if not 0 <= hours <= 23 or not 0 <= minutes <= 59:
        return "09:00"
    return f"{hours:02d}:{minutes:02d}"

from __future__ import annotations

import json
import threading
from datetime import datetime, time, timedelta, timezone
from typing import Any
from uuid import uuid4
from zoneinfo import ZoneInfo

from utils.mysql_store import apply_additive_schema_migration
from utils.mysql_store import ensure_schema as ensure_automation_schema
from utils.mysql_store import mysql_connection, mysql_schema_migration_lock
from utils.request_identity import DataScope, can_access_legacy_unscoped_data


BEIJING_ZONE = ZoneInfo("Asia/Shanghai")
UTC = timezone.utc
_schema_lock = threading.Lock()
_schema_ready = False


def _schedule_scope_condition(
    scope: DataScope | None,
    alias: str = "",
    *,
    leading_and: bool = True,
) -> tuple[str, list[Any]]:
    if scope is None or scope.is_legacy_all or scope.is_shared:
        return "", []
    if not scope.tenant_id:
        raise ValueError("定时任务数据范围缺少 tenant_id。")
    prefix = f"{alias}." if alias else ""
    conjunction = "AND " if leading_and else ""
    params: list[Any] = [scope.tenant_id]
    if scope.visibility == "owner":
        if not scope.user_id:
            raise ValueError("定时任务本人数据范围缺少 user_id。")
        params.append(scope.user_id)
        scoped = f"{prefix}tenant_id = %s AND {prefix}owner_user_id = %s"
    else:
        # tenant 范围供需要租户隔离的调用方保留；Ticket 工作区 API
        # 使用 shared 范围并在进入数据层前完成工作区权限校验。
        scoped = f"{prefix}tenant_id = %s"
    if can_access_legacy_unscoped_data(scope):
        legacy = f"{prefix}tenant_id IS NULL"
        if scope.visibility == "owner":
            legacy += f" AND {prefix}owner_user_id IS NULL"
        scoped = f"(({scoped}) OR ({legacy}))"
    return f"{conjunction}{scoped}", params


SCHEDULE_SCHEMA_DDL = (
    """
    CREATE TABLE IF NOT EXISTS tos_ticket_owner_schedules (
      schedule_id VARCHAR(128) NOT NULL PRIMARY KEY,
      tenant_id CHAR(36) NULL,
      owner_user_id CHAR(36) NULL,
      owner_username_snapshot VARCHAR(64) NULL,
      schedule_name VARCHAR(255) NOT NULL,
      account_key VARCHAR(128) NOT NULL DEFAULT 'default',
      cadence VARCHAR(32) NOT NULL DEFAULT 'daily',
      run_time TIME NULL,
      interval_minutes INT NOT NULL DEFAULT 60,
      weekdays_json TEXT NULL,
      timezone_name VARCHAR(64) NOT NULL DEFAULT 'Asia/Shanghai',
      enabled TINYINT(1) NOT NULL DEFAULT 1,
      max_ticket_count INT NOT NULL DEFAULT 0,
      detail_concurrency INT NOT NULL DEFAULT 6,
      request_first TINYINT(1) NOT NULL DEFAULT 1,
      options_json LONGTEXT NULL,
      next_run_at DATETIME NULL,
      last_run_at DATETIME NULL,
      last_job_id VARCHAR(128) NOT NULL DEFAULT '',
      deleted_at DATETIME NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      KEY idx_ticket_owner_schedule_due (enabled, deleted_at, next_run_at),
      KEY idx_ticket_owner_schedule_updated (updated_at),
      KEY idx_ticket_owner_schedule_tenant_owner_updated
        (tenant_id, owner_user_id, deleted_at, updated_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS tos_ticket_owner_schedule_jobs (
      job_id VARCHAR(128) NOT NULL PRIMARY KEY,
      schedule_id VARCHAR(128) NOT NULL,
      run_id VARCHAR(128) NOT NULL,
      batch_id VARCHAR(128) NOT NULL,
      attempt_id VARCHAR(128) NOT NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'claimed',
      scheduled_for DATETIME NOT NULL,
      claimed_at DATETIME NULL,
      started_at DATETIME NULL,
      finished_at DATETIME NULL,
      message TEXT NULL,
      result_summary_json LONGTEXT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_ticket_owner_schedule_occurrence (schedule_id, scheduled_for),
      KEY idx_ticket_owner_schedule_jobs_status (status, created_at),
      KEY idx_ticket_owner_schedule_jobs_schedule (schedule_id, scheduled_for),
      KEY idx_ticket_owner_schedule_jobs_run (run_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
)


TENANT_IDENTITY_SCHEDULE_EXPAND_MIGRATION_KEY = (
    "20260811_tenant_identity_expand_ticket_owner_schedule"
)
TENANT_IDENTITY_SCHEDULE_EXPAND_COLUMNS = (
    ("tos_ticket_owner_schedules", "tenant_id", "CHAR(36) NULL"),
    ("tos_ticket_owner_schedules", "owner_user_id", "CHAR(36) NULL"),
    ("tos_ticket_owner_schedules", "owner_username_snapshot", "VARCHAR(64) NULL"),
)
TENANT_IDENTITY_SCHEDULE_EXPAND_INDEXES = (
    (
        "tos_ticket_owner_schedules",
        "idx_ticket_owner_schedule_tenant_owner_updated",
        ("tenant_id", "owner_user_id", "deleted_at", "updated_at"),
    ),
)


def ensure_ticket_owner_schedule_schema() -> None:
    global _schema_ready
    if _schema_ready:
        return
    with _schema_lock:
        if _schema_ready:
            return
        # 共用主 schema 的 migration ledger 和 MySQL 命名锁，避免多个
        # FastAPI worker 同时升级同一张 schedule 表。
        ensure_automation_schema()
        with mysql_connection() as connection:
            with connection.cursor() as cursor:
                for ddl in SCHEDULE_SCHEMA_DDL:
                    cursor.execute(ddl)
                with mysql_schema_migration_lock(cursor):
                    apply_additive_schema_migration(
                        cursor,
                        migration_key=TENANT_IDENTITY_SCHEDULE_EXPAND_MIGRATION_KEY,
                        columns=TENANT_IDENTITY_SCHEDULE_EXPAND_COLUMNS,
                        indexes=TENANT_IDENTITY_SCHEDULE_EXPAND_INDEXES,
                    )
                    connection.commit()
        _schema_ready = True


def compute_next_run_at(
    schedule: dict[str, Any],
    *,
    after: datetime | None = None,
) -> datetime:
    """Return the next execution as a naive UTC datetime for MySQL storage."""
    zone = _read_timezone(schedule.get("timezone_name") or schedule.get("timezone"))
    reference_utc = _as_aware_utc(after or datetime.now(UTC))
    reference_local = reference_utc.astimezone(zone)
    cadence = str(schedule.get("cadence") or "daily").strip().lower()

    if cadence == "interval":
        minutes = max(15, min(int(schedule.get("interval_minutes") or 60), 10080))
        next_local = reference_local + timedelta(minutes=minutes)
        next_local = next_local.replace(second=0, microsecond=0)
        return _as_naive_utc(next_local)

    run_clock = _read_run_time(schedule.get("run_time"))
    allowed_weekdays = _normalize_weekdays(schedule.get("weekdays"))
    if cadence == "daily":
        allowed_weekdays = set(range(1, 8))
    elif cadence != "weekly":
        raise ValueError(f"Unsupported schedule cadence: {cadence}")

    candidate_date = reference_local.date()
    for day_offset in range(0, 15):
        current_date = candidate_date + timedelta(days=day_offset)
        if current_date.isoweekday() not in allowed_weekdays:
            continue
        candidate = datetime.combine(current_date, run_clock, tzinfo=zone)
        if candidate > reference_local:
            return _as_naive_utc(candidate)

    raise ValueError("Unable to calculate the next scheduled execution.")


def create_ticket_owner_schedule(
    payload: dict[str, Any],
    scope: DataScope | None = None,
) -> dict[str, Any]:
    ensure_ticket_owner_schedule_schema()
    schedule_id = str(payload.get("schedule_id") or f"tos-{uuid4().hex[:20]}")
    next_run_at = payload.get("next_run_at") or compute_next_run_at(payload)
    options_json = json.dumps(payload.get("options") or {}, ensure_ascii=False)
    weekdays_json = json.dumps(sorted(_normalize_weekdays(payload.get("weekdays"))), ensure_ascii=False)
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                INSERT INTO tos_ticket_owner_schedules
                  (tenant_id, owner_user_id, owner_username_snapshot,
                   schedule_id, schedule_name, account_key, cadence, run_time,
                   interval_minutes, weekdays_json, timezone_name, enabled,
                   max_ticket_count, detail_concurrency, request_first,
                   options_json, next_run_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                """,
                (
                    scope.tenant_id if scope and not scope.is_legacy_all else None,
                    scope.user_id if scope and not scope.is_legacy_all else None,
                    scope.username if scope else None,
                    schedule_id,
                    payload.get("schedule_name") or "Ticket ownership 定时任务",
                    payload.get("account_key") or "default",
                    payload.get("cadence") or "daily",
                    _format_run_time(payload.get("run_time")),
                    int(payload.get("interval_minutes") or 60),
                    weekdays_json,
                    payload.get("timezone_name") or "Asia/Shanghai",
                    1 if payload.get("enabled", True) else 0,
                    _normalize_ticket_limit(payload.get("max_ticket_count")),
                    int(payload.get("detail_concurrency") or 6),
                    1 if payload.get("request_first", True) else 0,
                    options_json,
                    next_run_at,
                ),
            )
        connection.commit()
    return get_ticket_owner_schedule(schedule_id, scope=scope) or {}


def update_ticket_owner_schedule(
    schedule_id: str,
    payload: dict[str, Any],
    scope: DataScope | None = None,
) -> dict[str, Any] | None:
    ensure_ticket_owner_schedule_schema()
    current = get_ticket_owner_schedule(schedule_id, scope=scope)
    if not current:
        return None
    merged = {
        **current,
        **payload,
        "schedule_id": schedule_id,
    }
    next_run_at = compute_next_run_at(merged)
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            scope_sql, scope_params = _schedule_scope_condition(scope)
            cursor.execute(
                f"""
                UPDATE tos_ticket_owner_schedules
                SET schedule_name = %s,
                    account_key = %s,
                    cadence = %s,
                    run_time = %s,
                    interval_minutes = %s,
                    weekdays_json = %s,
                    timezone_name = %s,
                    enabled = %s,
                    max_ticket_count = %s,
                    detail_concurrency = %s,
                    request_first = %s,
                    options_json = %s,
                    next_run_at = %s,
                    deleted_at = NULL,
                    updated_at = CURRENT_TIMESTAMP
                WHERE schedule_id = %s
                  {scope_sql}
                """,
                (
                    merged.get("schedule_name") or "Ticket ownership 定时任务",
                    merged.get("account_key") or "default",
                    merged.get("cadence") or "daily",
                    _format_run_time(merged.get("run_time")),
                    int(merged.get("interval_minutes") or 60),
                    json.dumps(sorted(_normalize_weekdays(merged.get("weekdays"))), ensure_ascii=False),
                    merged.get("timezone_name") or "Asia/Shanghai",
                    1 if merged.get("enabled", True) else 0,
                    _normalize_ticket_limit(merged.get("max_ticket_count")),
                    int(merged.get("detail_concurrency") or 6),
                    1 if merged.get("request_first", True) else 0,
                    json.dumps(merged.get("options") or {}, ensure_ascii=False),
                    next_run_at,
                    schedule_id,
                    *scope_params,
                ),
            )
        connection.commit()
    return get_ticket_owner_schedule(schedule_id, scope=scope)


def update_ticket_owner_schedule_options(
    schedule_id: str,
    options: dict[str, Any],
    scope: DataScope | None = None,
) -> dict[str, Any] | None:
    ensure_ticket_owner_schedule_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            scope_sql, scope_params = _schedule_scope_condition(scope)
            cursor.execute(
                f"""
                UPDATE tos_ticket_owner_schedules
                SET options_json = %s,
                    updated_at = CURRENT_TIMESTAMP
                WHERE schedule_id = %s
                  {scope_sql}
                  AND deleted_at IS NULL
                """,
                (json.dumps(options or {}, ensure_ascii=False), schedule_id, *scope_params),
            )
        connection.commit()
    return get_ticket_owner_schedule(schedule_id, scope=scope)


def delete_ticket_owner_schedule(
    schedule_id: str,
    *,
    scope: DataScope | None = None,
) -> bool:
    ensure_ticket_owner_schedule_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            scope_sql, scope_params = _schedule_scope_condition(scope)
            cursor.execute(
                f"""
                UPDATE tos_ticket_owner_schedules
                SET enabled = 0, deleted_at = UTC_TIMESTAMP(), updated_at = CURRENT_TIMESTAMP
                WHERE schedule_id = %s AND deleted_at IS NULL
                  {scope_sql}
                """,
                (schedule_id, *scope_params),
            )
            changed = cursor.rowcount > 0
        connection.commit()
    return changed


def get_ticket_owner_schedule(
    schedule_id: str,
    *,
    include_deleted: bool = False,
    scope: DataScope | None = None,
) -> dict[str, Any] | None:
    ensure_ticket_owner_schedule_schema()
    deleted_clause = "" if include_deleted else "AND deleted_at IS NULL"
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            scope_sql, scope_params = _schedule_scope_condition(scope)
            cursor.execute(
                f"""
                SELECT *
                FROM tos_ticket_owner_schedules
                WHERE schedule_id = %s {deleted_clause} {scope_sql}
                LIMIT 1
                """,
                (schedule_id, *scope_params),
            )
            row = cursor.fetchone()
    return _normalize_schedule_row(row)


def list_ticket_owner_schedules(
    *,
    include_disabled: bool = True,
    scope: DataScope | None = None,
) -> list[dict[str, Any]]:
    ensure_ticket_owner_schedule_schema()
    enabled_clause = "" if include_disabled else "AND enabled = 1"
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            scope_sql, scope_params = _schedule_scope_condition(scope)
            cursor.execute(
                f"""
                SELECT *
                FROM tos_ticket_owner_schedules
                WHERE deleted_at IS NULL {enabled_clause} {scope_sql}
                ORDER BY enabled DESC, next_run_at ASC, created_at DESC
                """,
                scope_params,
            )
            rows = cursor.fetchall()
    return [_normalize_schedule_row(row) or {} for row in (rows or [])]


def queue_ticket_owner_job(
    schedule_id: str,
    *,
    now: datetime | None = None,
    scope: DataScope | None = None,
) -> dict[str, Any] | None:
    """Queue one manual run without changing the schedule's enabled state."""
    ensure_ticket_owner_schedule_schema()
    now_utc = _as_naive_utc(_as_aware_utc(now or datetime.now(UTC))).replace(microsecond=0)
    existing_job_id = ""
    job_id = ""
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            scope_sql, scope_params = _schedule_scope_condition(scope)
            cursor.execute(
                f"""
                SELECT schedule_id
                FROM tos_ticket_owner_schedules
                WHERE schedule_id = %s
                  AND deleted_at IS NULL
                  {scope_sql}
                LIMIT 1
                FOR UPDATE
                """,
                (schedule_id, *scope_params),
            )
            if not cursor.fetchone():
                connection.commit()
                return None

            cursor.execute(
                """
                SELECT job_id
                FROM tos_ticket_owner_schedule_jobs
                WHERE schedule_id = %s
                  AND status IN ('queued', 'claimed', 'running', 'finalizing')
                ORDER BY created_at DESC
                LIMIT 1
                FOR UPDATE
                """,
                (schedule_id,),
            )
            active_job = cursor.fetchone()
            if active_job:
                existing_job_id = str(active_job.get("job_id") or "")
            else:
                cursor.execute(
                    """
                    SELECT MAX(scheduled_for) AS latest_scheduled_for
                    FROM tos_ticket_owner_schedule_jobs
                    WHERE schedule_id = %s
                    """,
                    (schedule_id,),
                )
                latest_row = cursor.fetchone() or {}
                latest_scheduled_for = latest_row.get("latest_scheduled_for")
                scheduled_for = now_utc
                if isinstance(latest_scheduled_for, datetime) and latest_scheduled_for >= scheduled_for:
                    scheduled_for = latest_scheduled_for + timedelta(seconds=1)

                job_id = f"ticket-job-{uuid4().hex[:20]}"
                run_id = f"{now_utc.strftime('%Y%m%d%H%M%S')}-{uuid4().hex[:10]}"
                batch_id = f"ticket-manual-{now_utc.strftime('%Y%m%d%H%M%S')}-{uuid4().hex[:8]}"
                attempt_id = f"tos-attempt-{now_utc.strftime('%Y%m%d%H%M%S')}-{uuid4().hex[:8]}"
                cursor.execute(
                    """
                    INSERT INTO tos_ticket_owner_schedule_jobs
                      (job_id, schedule_id, run_id, batch_id, attempt_id, status,
                       scheduled_for, message)
                    VALUES (%s, %s, %s, %s, %s, 'queued', %s, %s)
                    """,
                    (
                        job_id,
                        schedule_id,
                        run_id,
                        batch_id,
                        attempt_id,
                        scheduled_for,
                        "已手动提交，等待 n8n 服务器领取执行。",
                    ),
                )
                cursor.execute(
                    """
                    UPDATE tos_ticket_owner_schedules
                    SET last_job_id = %s,
                        updated_at = CURRENT_TIMESTAMP
                    WHERE schedule_id = %s
                    """,
                    (job_id, schedule_id),
                )
        connection.commit()
    return get_ticket_owner_job(existing_job_id or job_id, scope=scope)


def claim_due_ticket_owner_job(*, now: datetime | None = None) -> dict[str, Any] | None:
    ensure_ticket_owner_schedule_schema()
    ensure_automation_schema()
    now_utc = _as_naive_utc(_as_aware_utc(now or datetime.now(UTC)))
    stale_before = now_utc - timedelta(hours=6)
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                UPDATE tos_ticket_owner_schedule_jobs
                SET status = 'failed',
                    message = '任务超过 6 小时仍未完成，已由调度器标记失败。',
                    finished_at = %s,
                    updated_at = CURRENT_TIMESTAMP
                WHERE status IN ('queued', 'claimed', 'running', 'finalizing')
                  AND COALESCE(started_at, claimed_at, created_at) < %s
                """,
                (now_utc, stale_before),
            )
            stale_message = "任务超过 6 小时仍未完成，已由调度器标记失败。"
            cursor.execute(
                """
                UPDATE tos_automation_batch_attempts a
                JOIN tos_ticket_owner_schedule_jobs j ON j.attempt_id = a.attempt_id
                SET a.status = 'failed',
                    a.message = %s,
                    a.finished_at = %s,
                    a.updated_at = CURRENT_TIMESTAMP
                WHERE j.status = 'failed'
                  AND j.finished_at = %s
                """,
                (stale_message, now_utc, now_utc),
            )
            cursor.execute(
                """
                UPDATE tos_automation_batches b
                JOIN tos_ticket_owner_schedule_jobs j ON j.batch_id = b.batch_id
                SET b.status = 'failed',
                    b.message = %s,
                    b.checkpoint_json = CASE
                      WHEN JSON_VALID(b.checkpoint_json)
                        THEN JSON_SET(
                          b.checkpoint_json,
                          '$.status', 'failed',
                          '$.message', %s
                        )
                      ELSE JSON_OBJECT('status', 'failed', 'message', %s)
                    END,
                    b.updated_at = CURRENT_TIMESTAMP
                WHERE j.status = 'failed'
                  AND j.finished_at = %s
                """,
                (stale_message, stale_message, stale_message, now_utc),
            )
            cursor.execute(
                """
                UPDATE tos_activity_records r
                JOIN tos_ticket_owner_schedule_jobs j ON j.run_id = r.activity_id
                SET r.status = 'failed',
                    r.status_label = '失败',
                    r.message = %s,
                    r.technical_message = %s,
                    r.finished_at = %s,
                    r.updated_at = CURRENT_TIMESTAMP
                WHERE r.activity_type = 'automation'
                  AND j.status = 'failed'
                  AND j.finished_at = %s
                """,
                (stale_message, stale_message, now_utc, now_utc),
            )
            cursor.execute(
                """
                SELECT j.job_id
                FROM tos_ticket_owner_schedule_jobs j
                JOIN tos_ticket_owner_schedules s ON s.schedule_id = j.schedule_id
                WHERE j.status = 'queued'
                  AND s.deleted_at IS NULL
                ORDER BY j.scheduled_for ASC, j.created_at ASC
                LIMIT 1
                FOR UPDATE
                """
            )
            queued_job = cursor.fetchone()
            if queued_job:
                queued_job_id = str(queued_job.get("job_id") or "")
                cursor.execute(
                    """
                    UPDATE tos_ticket_owner_schedule_jobs
                    SET status = 'claimed',
                        claimed_at = %s,
                        message = %s,
                        updated_at = CURRENT_TIMESTAMP
                    WHERE job_id = %s
                      AND status = 'queued'
                    """,
                    (
                        now_utc,
                        "n8n 已领取手动任务，等待服务器浏览器执行。",
                        queued_job_id,
                    ),
                )
                connection.commit()
                return get_ticket_owner_job(queued_job_id)

            cursor.execute(
                """
                SELECT *
                FROM tos_ticket_owner_schedules
                WHERE enabled = 1
                  AND deleted_at IS NULL
                  AND next_run_at IS NOT NULL
                  AND next_run_at <= %s
                ORDER BY next_run_at ASC, created_at ASC
                LIMIT 1
                FOR UPDATE
                """,
                (now_utc,),
            )
            schedule = cursor.fetchone()
            if not schedule:
                connection.commit()
                return None

            normalized_schedule = _normalize_schedule_row(schedule) or {}
            scheduled_for = schedule["next_run_at"]
            job_id = f"ticket-job-{uuid4().hex[:20]}"
            run_id = f"{now_utc.strftime('%Y%m%d%H%M%S')}-{uuid4().hex[:10]}"
            batch_id = f"ticket-scheduled-{now_utc.strftime('%Y%m%d%H%M%S')}-{uuid4().hex[:8]}"
            attempt_id = f"tos-attempt-{now_utc.strftime('%Y%m%d%H%M%S')}-{uuid4().hex[:8]}"
            # Skip historical catch-up loops. One overdue occurrence is claimed,
            # then the schedule advances from "now" when that is later than the
            # original due time.
            advance_after = _schedule_advance_reference(scheduled_for, now_utc)
            next_run_at = compute_next_run_at(normalized_schedule, after=advance_after)

            cursor.execute(
                """
                INSERT INTO tos_ticket_owner_schedule_jobs
                  (job_id, schedule_id, run_id, batch_id, attempt_id, status,
                   scheduled_for, claimed_at, message)
                VALUES (%s, %s, %s, %s, %s, 'claimed', %s, %s, %s)
                """,
                (
                    job_id,
                    schedule["schedule_id"],
                    run_id,
                    batch_id,
                    attempt_id,
                    scheduled_for,
                    now_utc,
                    "n8n 已领取定时任务，等待服务器浏览器执行。",
                ),
            )
            cursor.execute(
                """
                UPDATE tos_ticket_owner_schedules
                SET next_run_at = %s,
                    last_run_at = %s,
                    last_job_id = %s,
                    updated_at = CURRENT_TIMESTAMP
                WHERE schedule_id = %s
                """,
                (next_run_at, scheduled_for, job_id, schedule["schedule_id"]),
            )
        connection.commit()
    return get_ticket_owner_job(job_id)


def get_ticket_owner_job(
    job_id: str,
    *,
    scope: DataScope | None = None,
) -> dict[str, Any] | None:
    ensure_ticket_owner_schedule_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            scope_sql, scope_params = _schedule_scope_condition(scope, "s")
            cursor.execute(
                f"""
                SELECT j.*, s.tenant_id, s.owner_user_id, s.owner_username_snapshot,
                       s.schedule_name, s.account_key, s.cadence, s.run_time,
                       s.interval_minutes, s.weekdays_json, s.timezone_name,
                       s.enabled, s.max_ticket_count, s.detail_concurrency,
                       s.request_first, s.options_json
                FROM tos_ticket_owner_schedule_jobs j
                JOIN tos_ticket_owner_schedules s ON s.schedule_id = j.schedule_id
                WHERE j.job_id = %s
                  {scope_sql}
                LIMIT 1
                """,
                (job_id, *scope_params),
            )
            row = cursor.fetchone()
    return _normalize_job_row(row)


def list_ticket_owner_jobs(
    *,
    schedule_id: str | None = None,
    limit: int = 50,
    scope: DataScope | None = None,
) -> list[dict[str, Any]]:
    ensure_ticket_owner_schedule_schema()
    safe_limit = max(1, min(int(limit or 50), 200))
    # 历史页只展示当前仍存在的计划；软删除计划的执行记录继续保留在库中，
    # 但不会混入工作区正在使用的计划历史。
    conditions: list[str] = ["s.deleted_at IS NULL"]
    params: list[Any] = []
    if schedule_id:
        conditions.append("j.schedule_id = %s")
        params.append(schedule_id)
    scope_sql, scope_params = _schedule_scope_condition(scope, "s", leading_and=False)
    if scope_sql:
        conditions.append(scope_sql)
        params.extend(scope_params)
    where = f"WHERE {' AND '.join(conditions)}" if conditions else ""
    params.append(safe_limit)
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                f"""
                SELECT j.*, s.tenant_id, s.owner_user_id, s.owner_username_snapshot,
                       s.schedule_name, s.account_key, s.timezone_name,
                       s.options_json
                FROM tos_ticket_owner_schedule_jobs j
                LEFT JOIN tos_ticket_owner_schedules s ON s.schedule_id = j.schedule_id
                {where}
                ORDER BY j.scheduled_for DESC, j.created_at DESC
                LIMIT %s
                """,
                tuple(params),
            )
            rows = cursor.fetchall()
    return [_normalize_job_row(row) or {} for row in (rows or [])]


def mark_ticket_owner_job_running(job_id: str, message: str = "") -> dict[str, Any] | None:
    return _update_ticket_owner_job(
        job_id,
        status="running",
        message=message or "服务器浏览器正在采集 Ticket ownership 数据。",
        started_at=datetime.utcnow(),
    )


def begin_ticket_owner_job_completion(job_id: str) -> bool:
    """Atomically acquire the one-writer completion lease for a job."""
    ensure_ticket_owner_schedule_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                UPDATE tos_ticket_owner_schedule_jobs
                SET status = 'finalizing',
                    message = '采集已结束，正在归档结果文件。',
                    updated_at = CURRENT_TIMESTAMP
                WHERE job_id = %s
                  AND status IN ('claimed', 'running')
                """,
                (job_id,),
            )
            acquired = cursor.rowcount > 0
        connection.commit()
    return acquired


def complete_ticket_owner_job(
    job_id: str,
    *,
    status: str,
    message: str,
    result_summary: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    return _update_ticket_owner_job(
        job_id,
        status=status,
        message=message,
        result_summary=result_summary or {},
        finished_at=datetime.utcnow(),
    )


def _update_ticket_owner_job(
    job_id: str,
    *,
    status: str,
    message: str,
    result_summary: dict[str, Any] | None = None,
    started_at: datetime | None = None,
    finished_at: datetime | None = None,
) -> dict[str, Any] | None:
    ensure_ticket_owner_schedule_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                UPDATE tos_ticket_owner_schedule_jobs
                SET status = %s,
                    message = %s,
                    result_summary_json = CASE WHEN %s IS NULL THEN result_summary_json ELSE %s END,
                    started_at = COALESCE(started_at, %s),
                    finished_at = COALESCE(%s, finished_at),
                    updated_at = CURRENT_TIMESTAMP
                WHERE job_id = %s
                  AND status NOT IN ('success', 'partial', 'failed', 'interrupted')
                """,
                (
                    status,
                    message,
                    None if result_summary is None else 1,
                    json.dumps(result_summary or {}, ensure_ascii=False),
                    started_at,
                    finished_at,
                    job_id,
                ),
            )
        connection.commit()
    return get_ticket_owner_job(job_id)


def _normalize_schedule_row(row: dict[str, Any] | None) -> dict[str, Any] | None:
    if not row:
        return None
    normalized = dict(row)
    normalized["enabled"] = bool(normalized.get("enabled"))
    normalized["request_first"] = bool(normalized.get("request_first"))
    normalized["weekdays"] = _safe_json_list(normalized.pop("weekdays_json", None))
    normalized["options"] = _safe_json_dict(normalized.pop("options_json", None))
    return normalized


def _normalize_job_row(row: dict[str, Any] | None) -> dict[str, Any] | None:
    if not row:
        return None
    normalized = dict(row)
    normalized["result_summary"] = _safe_json_dict(normalized.pop("result_summary_json", None))
    if "weekdays_json" in normalized:
        normalized["weekdays"] = _safe_json_list(normalized.pop("weekdays_json", None))
    if "options_json" in normalized:
        normalized["options"] = _safe_json_dict(normalized.pop("options_json", None))
    if "enabled" in normalized:
        normalized["enabled"] = bool(normalized.get("enabled"))
    if "request_first" in normalized:
        normalized["request_first"] = bool(normalized.get("request_first"))
    return normalized


def _normalize_ticket_limit(value: Any) -> int:
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return 0
    return max(0, parsed)


def _normalize_weekdays(value: Any) -> set[int]:
    raw = value
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except json.JSONDecodeError:
            raw = [item.strip() for item in raw.split(",") if item.strip()]
    if not isinstance(raw, (list, tuple, set)):
        raw = [1, 2, 3, 4, 5]
    normalized = {int(item) for item in raw if str(item).isdigit() and 1 <= int(item) <= 7}
    return normalized or {1, 2, 3, 4, 5}


def _read_run_time(value: Any) -> time:
    if isinstance(value, time):
        return value.replace(second=0, microsecond=0)
    text = str(value or "09:00").strip()
    for fmt in ("%H:%M:%S", "%H:%M"):
        try:
            return datetime.strptime(text, fmt).time().replace(second=0, microsecond=0)
        except ValueError:
            continue
    raise ValueError("run_time must use HH:MM format.")


def _format_run_time(value: Any) -> str:
    return _read_run_time(value).strftime("%H:%M:%S")


def _read_timezone(value: Any) -> ZoneInfo:
    name = str(value or "Asia/Shanghai").strip()
    try:
        return ZoneInfo(name)
    except Exception as exc:
        raise ValueError(f"Unsupported timezone: {name}") from exc


def _as_aware_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def _as_naive_utc(value: datetime) -> datetime:
    return _as_aware_utc(value).replace(tzinfo=None)


def _schedule_advance_reference(scheduled_for: datetime, now_utc: datetime) -> datetime:
    return max(
        _as_aware_utc(scheduled_for),
        _as_aware_utc(now_utc),
    )


def _safe_json_dict(value: Any) -> dict[str, Any]:
    if isinstance(value, dict):
        return value
    try:
        parsed = json.loads(value or "{}")
    except (TypeError, json.JSONDecodeError):
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _safe_json_list(value: Any) -> list[Any]:
    if isinstance(value, list):
        return value
    try:
        parsed = json.loads(value or "[]")
    except (TypeError, json.JSONDecodeError):
        return []
    return parsed if isinstance(parsed, list) else []

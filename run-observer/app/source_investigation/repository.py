from __future__ import annotations

import hashlib
import json
import threading
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from typing import Any, Protocol
from uuid import uuid4

from ..config import Settings
from ..store import MySqlConnectionPool
from .contracts import (
    SourceAgentRegistration,
    SourceInvestigationCreate,
    SourceInvestigationQuery,
    SourceInvestigationReview,
)


class SourceInvestigationRepository(Protocol):
    def initialize(self) -> None: ...
    def register_agent(self, registration: SourceAgentRegistration, expires_at: datetime) -> dict[str, Any]: ...
    def get_agent(self, agent_id: str, now: datetime) -> dict[str, Any] | None: ...
    def create_job(self, request: SourceInvestigationCreate, idempotency_key: str) -> tuple[dict[str, Any], bool]: ...
    def lease_job(self, agent_id: str, now: datetime, lease_seconds: int, max_attempts: int) -> tuple[dict[str, Any], bool] | None: ...
    def heartbeat(self, job_id: str, agent_id: str, lease_id: str, now: datetime, lease_seconds: int, progress: dict[str, Any] | None = None) -> dict[str, Any]: ...
    def complete(self, job_id: str, agent_id: str, lease_id: str, outcome: str, payload: dict[str, Any], payload_hash: str, now: datetime) -> tuple[dict[str, Any], bool]: ...
    def cancel(self, job_id: str, now: datetime) -> tuple[dict[str, Any] | None, bool]: ...
    def retry(self, job_id: str, now: datetime) -> dict[str, Any] | None: ...
    def review(self, job_id: str, review: SourceInvestigationReview, now: datetime) -> dict[str, Any] | None: ...
    def get_job(self, job_id: str) -> dict[str, Any] | None: ...
    def list_jobs(self, query: SourceInvestigationQuery) -> tuple[list[dict[str, Any]], int]: ...
    def list_events(self, job_id: str) -> list[dict[str, Any]]: ...
    def close(self) -> None: ...


class RepositoryConflict(RuntimeError):
    pass


class MemorySourceInvestigationRepository:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._agents: dict[str, dict[str, Any]] = {}
        self._jobs: dict[str, dict[str, Any]] = {}
        self._idempotency: dict[str, str] = {}
        self._events: dict[str, list[dict[str, Any]]] = {}

    def initialize(self) -> None:
        return None

    def register_agent(self, registration: SourceAgentRegistration, expires_at: datetime) -> dict[str, Any]:
        now = _now()
        record = {**registration.model_dump(mode="json"), "registeredAt": now, "expiresAt": expires_at}
        with self._lock:
            self._agents[registration.agentId] = record
        return deepcopy(record)

    def get_agent(self, agent_id: str, now: datetime) -> dict[str, Any] | None:
        with self._lock:
            item = self._agents.get(agent_id)
            if not item or item["expiresAt"] <= now:
                return None
            return deepcopy(item)

    def create_job(self, request: SourceInvestigationCreate, idempotency_key: str) -> tuple[dict[str, Any], bool]:
        with self._lock:
            existing_id = self._idempotency.get(idempotency_key)
            if existing_id:
                return deepcopy(self._jobs[existing_id]), False
            now = _now()
            job_id = str(uuid4())
            job = _new_job(job_id, request, idempotency_key, now)
            self._jobs[job_id] = job
            self._idempotency[idempotency_key] = job_id
            self._append_event_locked(job, "created", now, {"status": "queued"})
            return deepcopy(job), True

    def lease_job(
        self, agent_id: str, now: datetime, lease_seconds: int, max_attempts: int
    ) -> tuple[dict[str, Any], bool] | None:
        with self._lock:
            agent = self._agents.get(agent_id)
            if not agent or agent["expiresAt"] <= now:
                return None
            active = sorted(
                (
                    item for item in self._jobs.values()
                    if item["status"] == "leased" and item["assignedAgentId"] == agent_id
                    and item.get("leaseExpiresAt") and item["leaseExpiresAt"] > now
                ),
                key=lambda item: item["updatedAt"],
            )
            if active:
                return deepcopy(active[0]), True
            candidates = sorted(self._jobs.values(), key=lambda item: item["createdAt"])
            for job in candidates:
                available = job["status"] == "queued" or (
                    job["status"] == "leased" and job.get("leaseExpiresAt") and job["leaseExpiresAt"] <= now
                )
                if not available or not _agent_matches_job(agent, job):
                    continue
                if int(job["attemptCount"]) >= max_attempts:
                    job["status"] = "failed"
                    job["error"] = "lease_attempts_exhausted"
                    job["updatedAt"] = now
                    self._append_event_locked(job, "failed", now, {"reason": "lease_attempts_exhausted"})
                    continue
                expired_owner = job.get("assignedAgentId") or ""
                lease_id = str(uuid4())
                job.update(
                    status="leased",
                    assignedAgentId=agent_id,
                    leaseId=lease_id,
                    lastLeaseId=lease_id,
                    leaseExpiresAt=now + timedelta(seconds=lease_seconds),
                    attemptCount=int(job["attemptCount"]) + 1,
                    updatedAt=now,
                )
                self._append_event_locked(
                    job,
                    "reassigned" if expired_owner else "leased",
                    now,
                    {"agentId": agent_id, "previousAgentId": expired_owner},
                )
                return deepcopy(job), False
            return None

    def heartbeat(
        self, job_id: str, agent_id: str, lease_id: str, now: datetime, lease_seconds: int,
        progress: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        with self._lock:
            job = self._jobs.get(job_id)
            _require_active_lease(job, agent_id, lease_id, now)
            job["leaseExpiresAt"] = now + timedelta(seconds=lease_seconds)
            job["updatedAt"] = now
            if progress:
                self._append_event_locked(
                    job,
                    "progress",
                    now,
                    {"agentId": agent_id, "progress": deepcopy(progress)},
                )
            return deepcopy(job)

    def complete(
        self,
        job_id: str,
        agent_id: str,
        lease_id: str,
        outcome: str,
        payload: dict[str, Any],
        payload_hash: str,
        now: datetime,
    ) -> tuple[dict[str, Any], bool]:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                raise RepositoryConflict("source_investigation_not_found")
            if job["status"] in {"completed", "failed"}:
                if (
                    job.get("assignedAgentId") == agent_id
                    and job.get("lastLeaseId") == lease_id
                    and job.get("completionHash") == payload_hash
                ):
                    return deepcopy(job), True
                raise RepositoryConflict("source_investigation_already_final")
            _require_active_lease(job, agent_id, lease_id, now)
            result = payload.get("result")
            result_mode = result.get("resultMode") if isinstance(result, dict) else ""
            if outcome == "completed" and result_mode == "execution":
                review_status = "approved_for_change"
            elif outcome == "failed" and job.get("reviewStatus") == "approved_for_change":
                review_status = "approved_for_change"
            else:
                review_status = "pending" if outcome == "completed" else "not_ready"
            job.update(
                status=outcome,
                reviewStatus=review_status,
                result=deepcopy(result),
                error=str(payload.get("error") or ""),
                completionHash=payload_hash,
                leaseId="",
                leaseExpiresAt=None,
                updatedAt=now,
                completedAt=now,
            )
            self._append_event_locked(job, outcome, now, {"agentId": agent_id})
            return deepcopy(job), False

    def cancel(self, job_id: str, now: datetime) -> tuple[dict[str, Any] | None, bool]:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return None, False
            if job["status"] == "cancelled":
                return deepcopy(job), False
            if job["status"] in {"completed", "failed"}:
                raise RepositoryConflict("final_source_investigation_cannot_be_cancelled")
            job.update(status="cancelled", leaseId="", leaseExpiresAt=None, updatedAt=now)
            self._append_event_locked(job, "cancelled", now, {})
            return deepcopy(job), True

    def retry(self, job_id: str, now: datetime) -> dict[str, Any] | None:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return None
            if job["status"] not in {"failed", "cancelled"}:
                raise RepositoryConflict("only_failed_or_cancelled_investigations_can_retry")
            job.update(
                status="queued", assignedAgentId="", leaseId="", leaseExpiresAt=None,
                result=None, error="", completionHash="", completedAt=None,
                reviewStatus="not_ready", reviewedBy="", reviewedByName="",
                reviewNote="", reviewedAt=None,
                retryCount=int(job["retryCount"]) + 1, attemptCount=0, updatedAt=now,
            )
            self._append_event_locked(job, "retried", now, {"retryCount": job["retryCount"]})
            return deepcopy(job)

    def review(
        self, job_id: str, review: SourceInvestigationReview, now: datetime
    ) -> dict[str, Any] | None:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return None
            if job["status"] != "completed" or not job.get("result"):
                raise RepositoryConflict("only_completed_analysis_can_be_reviewed")
            target = (
                "approved_for_change"
                if review.decision == "approve_change"
                else "dismissed"
            )
            if job.get("reviewStatus") == target:
                return deepcopy(job)
            if job.get("reviewStatus") != "pending":
                raise RepositoryConflict("source_investigation_review_already_decided")
            updates: dict[str, Any] = dict(
                reviewStatus=target,
                reviewedBy=review.actorId,
                reviewedByName=review.actorName,
                reviewNote=review.note,
                reviewedAt=now,
                updatedAt=now,
            )
            if review.decision == "approve_change":
                updates.update(
                    status="queued",
                    reviewResult=deepcopy(job.get("result")),
                    assignedAgentId="",
                    leaseId="",
                    leaseExpiresAt=None,
                    completionHash="",
                    completedAt=None,
                    attemptCount=0,
                    error="",
                )
            job.update(**updates)
            self._append_event_locked(
                job,
                "reviewed",
                now,
                {"decision": review.decision, "actorId": review.actorId},
            )
            return deepcopy(job)

    def get_job(self, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            item = self._jobs.get(job_id)
            return deepcopy(item) if item else None

    def list_jobs(self, query: SourceInvestigationQuery) -> tuple[list[dict[str, Any]], int]:
        with self._lock:
            rows = [deepcopy(item) for item in self._jobs.values()]
        rows = [item for item in rows if _matches_query(item, query)]
        rows.sort(key=lambda item: item["createdAt"], reverse=True)
        total = len(rows)
        start = (query.page - 1) * query.pageSize
        return rows[start : start + query.pageSize], total

    def list_events(self, job_id: str) -> list[dict[str, Any]]:
        with self._lock:
            return deepcopy(self._events.get(job_id, []))

    def close(self) -> None:
        return None

    def _append_event_locked(
        self, job: dict[str, Any], event_type: str, occurred_at: datetime, details: dict[str, Any]
    ) -> None:
        items = self._events.setdefault(job["jobId"], [])
        items.append(
            {
                "eventId": str(uuid4()),
                "jobId": job["jobId"],
                "sequence": len(items) + 1,
                "type": event_type,
                "occurredAt": occurred_at,
                "details": deepcopy(details),
            }
        )


class MySqlSourceInvestigationRepository:
    """Transactional repository. A short SKIP LOCKED section owns each lease."""

    def __init__(self, settings: Settings, *, pool_size: int = 8) -> None:
        self._pool = MySqlConnectionPool(settings, pool_size=max(2, pool_size))

    def initialize(self) -> None:
        # The EventStore migration runner applies 005 before this component starts.
        return None

    def register_agent(self, registration: SourceAgentRegistration, expires_at: datetime) -> dict[str, Any]:
        now = _now()
        body = _json_dump(registration.model_dump(mode="json"))
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """INSERT INTO run_observer_source_agents
                    (agent_id, agent_version, registration_json, registered_at, expires_at)
                    VALUES (%s,%s,%s,%s,%s)
                    ON DUPLICATE KEY UPDATE agent_version=VALUES(agent_version),
                    registration_json=VALUES(registration_json), registered_at=VALUES(registered_at),
                    expires_at=VALUES(expires_at)""",
                    (registration.agentId, registration.agentVersion, body, _mysql(now), _mysql(expires_at)),
                )
                cursor.execute(
                    "DELETE FROM run_observer_source_agent_bindings WHERE agent_id=%s",
                    (registration.agentId,),
                )
                binding_rows = _binding_rows(registration)
                if binding_rows:
                    cursor.executemany(
                        """INSERT IGNORE INTO run_observer_source_agent_bindings
                        (agent_id,source_system,environment_name,scope_kind,scope_id,module_id,repo_alias)
                        VALUES (%s,%s,%s,%s,%s,%s,%s)""",
                        binding_rows,
                    )
            connection.commit()
        return {**registration.model_dump(mode="json"), "registeredAt": now, "expiresAt": expires_at}

    def get_agent(self, agent_id: str, now: datetime) -> dict[str, Any] | None:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    "SELECT * FROM run_observer_source_agents WHERE agent_id=%s AND expires_at>%s",
                    (agent_id, _mysql(now)),
                )
                row = cursor.fetchone()
        return _agent_row(row) if row else None

    def create_job(self, request: SourceInvestigationCreate, idempotency_key: str) -> tuple[dict[str, Any], bool]:
        now = _now()
        job_id = str(uuid4())
        job = _new_job(job_id, request, idempotency_key, now)
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                try:
                    cursor.execute(
                        """INSERT INTO run_observer_source_investigations
                        (job_id,idempotency_key,source_system,environment_name,scope_kind,scope_id,
                         module_id,subject_kind,subject_id,subject_json,cloud_analysis_json,
                         failure_evidence_json,evidence_files_json,reviewer_user_id,references_json,
                         status,review_status,attempt_count,retry_count,created_at,updated_at)
                        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'queued','not_ready',0,0,%s,%s)""",
                        _job_insert_values(job),
                    )
                except Exception as exc:
                    if getattr(exc, "args", [None])[0] != 1062:
                        raise
                    cursor.execute(
                        "SELECT * FROM run_observer_source_investigations WHERE idempotency_key=%s",
                        (idempotency_key,),
                    )
                    existing = cursor.fetchone()
                    connection.rollback()
                    if not existing:
                        raise
                    return _job_row(existing), False
                self._insert_event(cursor, job_id, "created", now, {"status": "queued"})
            connection.commit()
        return job, True

    def lease_job(
        self, agent_id: str, now: datetime, lease_seconds: int, max_attempts: int
    ) -> tuple[dict[str, Any], bool] | None:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    "SELECT * FROM run_observer_source_agents WHERE agent_id=%s AND expires_at>%s FOR UPDATE",
                    (agent_id, _mysql(now)),
                )
                agent_row = cursor.fetchone()
                if not agent_row:
                    connection.rollback()
                    return None
                cursor.execute(
                    """SELECT investigation.* FROM run_observer_source_investigations AS investigation
                    INNER JOIN run_observer_source_agent_bindings AS binding
                      ON binding.agent_id=%s
                     AND binding.source_system=investigation.source_system
                     AND binding.environment_name=investigation.environment_name
                     AND binding.scope_kind=investigation.scope_kind
                     AND binding.scope_id=investigation.scope_id
                     AND binding.module_id=investigation.module_id
                    WHERE investigation.status='leased'
                      AND investigation.assigned_agent_id=%s
                      AND investigation.lease_expires_at>%s
                    ORDER BY investigation.updated_at LIMIT 1 FOR UPDATE""",
                    (agent_id, agent_id, _mysql(now)),
                )
                active = cursor.fetchone()
                if active:
                    connection.rollback()
                    return _job_row(active), True
                cursor.execute(
                    """SELECT investigation.* FROM run_observer_source_investigations AS investigation
                    INNER JOIN run_observer_source_agent_bindings AS binding
                      ON binding.agent_id=%s
                     AND binding.source_system=investigation.source_system
                     AND binding.environment_name=investigation.environment_name
                     AND binding.scope_kind=investigation.scope_kind
                     AND binding.scope_id=investigation.scope_id
                     AND binding.module_id=investigation.module_id
                    WHERE investigation.status='queued'
                       OR (investigation.status='leased' AND investigation.lease_expires_at<=%s)
                    ORDER BY investigation.created_at LIMIT 1 FOR UPDATE SKIP LOCKED""",
                    (agent_id, _mysql(now)),
                )
                candidates = cursor.fetchall()
                for row in candidates:
                    job = _job_row(row)
                    if job["attemptCount"] >= max_attempts:
                        cursor.execute(
                            "UPDATE run_observer_source_investigations SET status='failed', error_message=%s, updated_at=%s WHERE job_id=%s",
                            ("lease_attempts_exhausted", _mysql(now), job["jobId"]),
                        )
                        self._insert_event(cursor, job["jobId"], "failed", now, {"reason": "lease_attempts_exhausted"})
                        continue
                    previous = job.get("assignedAgentId") or ""
                    lease_id = str(uuid4())
                    expires = now + timedelta(seconds=lease_seconds)
                    cursor.execute(
                        """UPDATE run_observer_source_investigations SET status='leased', assigned_agent_id=%s,
                        lease_id=%s,last_lease_id=%s,lease_expires_at=%s,attempt_count=attempt_count+1,updated_at=%s
                        WHERE job_id=%s""",
                        (agent_id, lease_id, lease_id, _mysql(expires), _mysql(now), job["jobId"]),
                    )
                    self._insert_event(
                        cursor, job["jobId"], "reassigned" if previous else "leased", now,
                        {"agentId": agent_id, "previousAgentId": previous},
                    )
                    connection.commit()
                    job.update(
                        status="leased", assignedAgentId=agent_id, leaseId=lease_id,
                        lastLeaseId=lease_id, leaseExpiresAt=expires,
                        attemptCount=job["attemptCount"] + 1, updatedAt=now,
                    )
                    return job, False
            connection.commit()
        return None

    def heartbeat(
        self, job_id: str, agent_id: str, lease_id: str, now: datetime, lease_seconds: int,
        progress: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                job = self._locked_job(cursor, job_id)
                _require_active_lease(job, agent_id, lease_id, now)
                expires = now + timedelta(seconds=lease_seconds)
                cursor.execute(
                    "UPDATE run_observer_source_investigations SET lease_expires_at=%s,updated_at=%s WHERE job_id=%s",
                    (_mysql(expires), _mysql(now), job_id),
                )
                if progress:
                    self._insert_event(
                        cursor,
                        job_id,
                        "progress",
                        now,
                        {"agentId": agent_id, "progress": progress},
                    )
            connection.commit()
        job.update(leaseExpiresAt=expires, updatedAt=now)
        return job

    def complete(
        self, job_id: str, agent_id: str, lease_id: str, outcome: str,
        payload: dict[str, Any], payload_hash: str, now: datetime,
    ) -> tuple[dict[str, Any], bool]:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                job = self._locked_job(cursor, job_id)
                if job["status"] in {"completed", "failed"}:
                    if job.get("assignedAgentId") == agent_id and job.get("lastLeaseId") == lease_id and job.get("completionHash") == payload_hash:
                        connection.rollback()
                        return job, True
                    raise RepositoryConflict("source_investigation_already_final")
                _require_active_lease(job, agent_id, lease_id, now)
                result = payload.get("result")
                error = str(payload.get("error") or "")
                result_mode = result.get("resultMode") if isinstance(result, dict) else ""
                if outcome == "completed" and result_mode == "execution":
                    review_status = "approved_for_change"
                elif outcome == "failed" and job.get("reviewStatus") == "approved_for_change":
                    review_status = "approved_for_change"
                else:
                    review_status = "pending" if outcome == "completed" else "not_ready"
                cursor.execute(
                    """UPDATE run_observer_source_investigations SET status=%s,review_status=%s,result_json=%s,error_message=%s,
                    completion_sha256=%s,lease_id='',lease_expires_at=NULL,completed_at=%s,updated_at=%s
                    WHERE job_id=%s""",
                    (outcome, review_status,
                     _json_dump(result) if result is not None else None, error, payload_hash,
                     _mysql(now), _mysql(now), job_id),
                )
                self._insert_event(cursor, job_id, outcome, now, {"agentId": agent_id})
            connection.commit()
        job.update(
            status=outcome, reviewStatus=review_status,
            result=result, error=error, completionHash=payload_hash,
            leaseId="", leaseExpiresAt=None, completedAt=now, updatedAt=now,
        )
        return job, False

    def cancel(self, job_id: str, now: datetime) -> tuple[dict[str, Any] | None, bool]:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                job = self._locked_job(cursor, job_id, required=False)
                if not job:
                    connection.rollback()
                    return None, False
                if job["status"] == "cancelled":
                    connection.rollback()
                    return job, False
                if job["status"] in {"completed", "failed"}:
                    raise RepositoryConflict("final_source_investigation_cannot_be_cancelled")
                cursor.execute(
                    "UPDATE run_observer_source_investigations SET status='cancelled',lease_id='',lease_expires_at=NULL,updated_at=%s WHERE job_id=%s",
                    (_mysql(now), job_id),
                )
                self._insert_event(cursor, job_id, "cancelled", now, {})
            connection.commit()
        job.update(status="cancelled", leaseId="", leaseExpiresAt=None, updatedAt=now)
        return job, True

    def retry(self, job_id: str, now: datetime) -> dict[str, Any] | None:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                job = self._locked_job(cursor, job_id, required=False)
                if not job:
                    connection.rollback()
                    return None
                if job["status"] not in {"failed", "cancelled"}:
                    raise RepositoryConflict("only_failed_or_cancelled_investigations_can_retry")
                cursor.execute(
                    """UPDATE run_observer_source_investigations SET status='queued',review_status='not_ready',
                    reviewed_by='',reviewed_by_name='',review_note='',reviewed_at=NULL,assigned_agent_id='',lease_id='',
                    lease_expires_at=NULL,result_json=NULL,error_message='',completion_sha256='',completed_at=NULL,
                    retry_count=retry_count+1,attempt_count=0,updated_at=%s WHERE job_id=%s""",
                    (_mysql(now), job_id),
                )
                self._insert_event(cursor, job_id, "retried", now, {"retryCount": job["retryCount"] + 1})
            connection.commit()
        job.update(
            status="queued", assignedAgentId="", leaseId="", leaseExpiresAt=None,
            result=None, error="", completionHash="", completedAt=None,
            reviewStatus="not_ready", reviewedBy="", reviewedByName="",
            reviewNote="", reviewedAt=None,
            retryCount=job["retryCount"] + 1, attemptCount=0, updatedAt=now,
        )
        return job

    def review(
        self, job_id: str, review: SourceInvestigationReview, now: datetime
    ) -> dict[str, Any] | None:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                job = self._locked_job(cursor, job_id, required=False)
                if not job:
                    connection.rollback()
                    return None
                if job["status"] != "completed" or not job.get("result"):
                    raise RepositoryConflict("only_completed_analysis_can_be_reviewed")
                target = (
                    "approved_for_change"
                    if review.decision == "approve_change"
                    else "dismissed"
                )
                if job.get("reviewStatus") == target:
                    connection.rollback()
                    return job
                if job.get("reviewStatus") != "pending":
                    raise RepositoryConflict("source_investigation_review_already_decided")
                if review.decision == "approve_change":
                    cursor.execute(
                        """UPDATE run_observer_source_investigations
                        SET status='queued',review_status=%s,reviewed_by=%s,reviewed_by_name=%s,
                            review_note=%s,reviewed_at=%s,assigned_agent_id='',lease_id='',
                            lease_expires_at=NULL,completion_sha256='',completed_at=NULL,
                            attempt_count=0,error_message='',review_result_json=result_json,updated_at=%s
                        WHERE job_id=%s""",
                        (
                            target,
                            review.actorId,
                            review.actorName,
                            review.note,
                            _mysql(now),
                            _mysql(now),
                            job_id,
                        ),
                    )
                else:
                    cursor.execute(
                        """UPDATE run_observer_source_investigations
                        SET review_status=%s,reviewed_by=%s,reviewed_by_name=%s,
                            review_note=%s,reviewed_at=%s,updated_at=%s
                        WHERE job_id=%s""",
                        (
                            target,
                            review.actorId,
                            review.actorName,
                            review.note,
                            _mysql(now),
                            _mysql(now),
                            job_id,
                        ),
                    )
                self._insert_event(
                    cursor,
                    job_id,
                    "reviewed",
                    now,
                    {"decision": review.decision, "actorId": review.actorId},
                )
            connection.commit()
        job.update(
            reviewStatus=target,
            reviewedBy=review.actorId,
            reviewedByName=review.actorName,
            reviewNote=review.note,
            reviewedAt=now,
            updatedAt=now,
        )
        if review.decision == "approve_change":
            job.update(
                status="queued",
                reviewResult=deepcopy(job.get("result")),
                assignedAgentId="",
                leaseId="",
                leaseExpiresAt=None,
                completionHash="",
                completedAt=None,
                attemptCount=0,
                error="",
            )
        return job

    def get_job(self, job_id: str) -> dict[str, Any] | None:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute("SELECT * FROM run_observer_source_investigations WHERE job_id=%s", (job_id,))
                row = cursor.fetchone()
        return _job_row(row) if row else None

    def list_jobs(self, query: SourceInvestigationQuery) -> tuple[list[dict[str, Any]], int]:
        clauses: list[str] = []
        values: list[Any] = []
        for column, value in (
            ("source_system", query.sourceSystem), ("environment_name", query.environment),
            ("scope_kind", query.scopeKind), ("scope_id", query.scopeId),
            ("module_id", query.module), ("status", query.status),
            ("review_status", query.reviewStatus),
            ("subject_kind", query.subjectKind),
        ):
            if value:
                clauses.append(f"{column}=%s")
                values.append(value)
        if query.runId:
            clauses.append(
                "subject_kind='run' AND JSON_UNQUOTE(JSON_EXTRACT(subject_json, '$.runId'))=%s"
            )
            values.append(query.runId)
        if query.canonicalRunKey:
            clauses.append("subject_kind='run' AND subject_id=%s")
            values.append(query.canonicalRunKey)
        if query.fingerprint:
            clauses.append("subject_kind='incident' AND subject_id=%s")
            values.append(query.fingerprint)
        if query.dateFrom:
            clauses.append("created_at>=%s")
            values.append(_mysql(query.dateFrom))
        if query.dateTo:
            clauses.append("created_at<=%s")
            values.append(_mysql(query.dateTo))
        where = " WHERE " + " AND ".join(clauses) if clauses else ""
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(f"SELECT COUNT(*) AS count FROM run_observer_source_investigations{where}", tuple(values))
                total = int(cursor.fetchone()["count"])
                cursor.execute(
                    f"SELECT * FROM run_observer_source_investigations{where} ORDER BY created_at DESC LIMIT %s OFFSET %s",
                    tuple(values + [query.pageSize, (query.page - 1) * query.pageSize]),
                )
                rows = cursor.fetchall()
        return [_job_row(row) for row in rows], total

    def list_events(self, job_id: str) -> list[dict[str, Any]]:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    "SELECT * FROM run_observer_source_investigation_events WHERE job_id=%s ORDER BY sequence_no,id",
                    (job_id,),
                )
                rows = cursor.fetchall()
        return [
            {
                "eventId": row["event_id"], "jobId": row["job_id"],
                "sequence": int(row["sequence_no"]), "type": row["event_type"],
                "occurredAt": _utc(row["occurred_at"]), "details": _json_load(row["details_json"]),
            }
            for row in rows
        ]

    def close(self) -> None:
        self._pool.close()

    def _locked_job(self, cursor: Any, job_id: str, *, required: bool = True) -> dict[str, Any] | None:
        cursor.execute("SELECT * FROM run_observer_source_investigations WHERE job_id=%s FOR UPDATE", (job_id,))
        row = cursor.fetchone()
        if not row and required:
            raise RepositoryConflict("source_investigation_not_found")
        return _job_row(row) if row else None

    def _insert_event(
        self, cursor: Any, job_id: str, event_type: str, occurred_at: datetime, details: dict[str, Any]
    ) -> None:
        cursor.execute(
            """INSERT INTO run_observer_source_investigation_events
            (event_id,job_id,sequence_no,event_type,occurred_at,details_json)
            SELECT %s,%s,COALESCE(MAX(sequence_no),0)+1,%s,%s,%s
            FROM run_observer_source_investigation_events WHERE job_id=%s""",
            (str(uuid4()), job_id, event_type, _mysql(occurred_at), _json_dump(details), job_id),
        )


def deterministic_idempotency_key(request: SourceInvestigationCreate) -> str:
    if request.idempotencyKey:
        return request.idempotencyKey
    seed = "|".join(
        (
            request.sourceSystem, request.environment, request.scopeKind, request.scopeId,
            request.module, request.subjectRef.kind, request.subjectRef.runId,
            request.subjectRef.canonicalRunKey,
            request.subjectRef.fingerprint, request.subjectRef.analysisId,
        )
    )
    return "source-investigation:" + hashlib.sha256(seed.encode("utf-8")).hexdigest()


def _new_job(
    job_id: str, request: SourceInvestigationCreate, idempotency_key: str, now: datetime
) -> dict[str, Any]:
    subject = request.subjectRef.model_dump(mode="json")
    return {
        "jobId": job_id, "idempotencyKey": idempotency_key,
        "sourceSystem": request.sourceSystem, "environment": request.environment,
        "scopeKind": request.scopeKind, "scopeId": request.scopeId,
        "module": request.module, "subjectRef": subject,
        "cloudAnalysis": request.cloudAnalysis.model_dump(mode="json"),
        "failureEvidence": request.failureEvidence.model_dump(mode="json"),
        "evidenceFiles": [item.model_dump(mode="json") for item in request.evidenceFiles],
        "reviewerUserId": request.reviewerUserId,
        "references": [item.model_dump(mode="json") for item in request.references],
        "status": "queued", "reviewStatus": "not_ready",
        "reviewedBy": "", "reviewedByName": "", "reviewNote": "", "reviewedAt": None,
        "assignedAgentId": "", "leaseId": "", "lastLeaseId": "",
        "leaseExpiresAt": None, "attemptCount": 0, "retryCount": 0,
        "result": None, "reviewResult": None, "error": "", "completionHash": "",
        "createdAt": now, "updatedAt": now, "completedAt": None,
    }


def _agent_matches_job(agent: dict[str, Any], job: dict[str, Any]) -> bool:
    for binding in agent.get("bindings") or []:
        if (
            binding.get("sourceSystem") != job["sourceSystem"]
            or binding.get("environment") != job["environment"]
            or binding.get("scopeKind") != job["scopeKind"]
            or binding.get("scopeId") != job["scopeId"]
        ):
            continue
        for workspace in binding.get("workspaces") or []:
            if job["module"] in (workspace.get("modules") or []):
                return True
    return False


def _binding_rows(registration: SourceAgentRegistration) -> list[tuple[str, ...]]:
    rows: set[tuple[str, ...]] = set()
    for binding in registration.bindings:
        for workspace in binding.workspaces:
            for module in workspace.modules:
                rows.add(
                    (
                        registration.agentId,
                        binding.sourceSystem,
                        binding.environment,
                        binding.scopeKind,
                        binding.scopeId,
                        module,
                        workspace.repoAlias,
                    )
                )
    return sorted(rows)


def _require_active_lease(
    job: dict[str, Any] | None, agent_id: str, lease_id: str, now: datetime
) -> None:
    if not job:
        raise RepositoryConflict("source_investigation_not_found")
    if job["status"] != "leased" or job.get("assignedAgentId") != agent_id or job.get("leaseId") != lease_id:
        raise RepositoryConflict("source_investigation_lease_mismatch")
    if not job.get("leaseExpiresAt") or job["leaseExpiresAt"] <= now:
        raise RepositoryConflict("source_investigation_lease_expired")


def _matches_query(job: dict[str, Any], query: SourceInvestigationQuery) -> bool:
    subject = job.get("subjectRef") or {}
    pairs = (
        (query.sourceSystem, job["sourceSystem"]), (query.environment, job["environment"]),
        (query.scopeKind, job["scopeKind"]), (query.scopeId, job["scopeId"]),
        (query.module, job["module"]), (query.status, job["status"]),
        (query.reviewStatus, job.get("reviewStatus") or "not_ready"),
        (query.subjectKind, subject.get("kind") or ""),
        (query.runId, subject.get("runId") or ""),
        (query.canonicalRunKey, subject.get("canonicalRunKey") or ""),
        (query.fingerprint, subject.get("fingerprint") or ""),
    )
    if any(expected and expected != actual for expected, actual in pairs):
        return False
    if query.dateFrom and job["createdAt"] < query.dateFrom:
        return False
    if query.dateTo and job["createdAt"] > query.dateTo:
        return False
    return True


def _job_insert_values(job: dict[str, Any]) -> tuple[Any, ...]:
    subject = job["subjectRef"]
    subject_id = subject.get("canonicalRunKey") or subject.get("fingerprint") or ""
    return (
        job["jobId"], job["idempotencyKey"], job["sourceSystem"], job["environment"],
        job["scopeKind"], job["scopeId"], job["module"], subject["kind"], subject_id,
        _json_dump(subject), _json_dump(job["cloudAnalysis"]),
        _json_dump(job["failureEvidence"]), _json_dump(job["evidenceFiles"]),
        job["reviewerUserId"], _json_dump(job["references"]),
        _mysql(job["createdAt"]), _mysql(job["updatedAt"]),
    )


def _job_row(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "jobId": row["job_id"], "idempotencyKey": row["idempotency_key"],
        "sourceSystem": row["source_system"], "environment": row["environment_name"],
        "scopeKind": row["scope_kind"], "scopeId": row["scope_id"],
        "module": row["module_id"], "subjectRef": _json_load(row["subject_json"]),
        "cloudAnalysis": _json_load(row["cloud_analysis_json"]),
        "failureEvidence": _json_load(row.get("failure_evidence_json"))
        if row.get("failure_evidence_json") else {},
        "evidenceFiles": _json_load(row.get("evidence_files_json"))
        if row.get("evidence_files_json") else [],
        "reviewerUserId": row.get("reviewer_user_id") or "",
        "references": _json_load(row["references_json"]), "status": row["status"],
        "reviewStatus": row.get("review_status") or "not_ready",
        "reviewedBy": row.get("reviewed_by") or "",
        "reviewedByName": row.get("reviewed_by_name") or "",
        "reviewNote": row.get("review_note") or "",
        "reviewedAt": _utc(row.get("reviewed_at")),
        "assignedAgentId": row.get("assigned_agent_id") or "", "leaseId": row.get("lease_id") or "",
        "lastLeaseId": row.get("last_lease_id") or "", "leaseExpiresAt": _utc(row.get("lease_expires_at")),
        "attemptCount": int(row.get("attempt_count") or 0), "retryCount": int(row.get("retry_count") or 0),
        "result": _json_load(row.get("result_json")) if row.get("result_json") else None,
        "reviewResult": _json_load(row.get("review_result_json"))
        if row.get("review_result_json") else None,
        "error": row.get("error_message") or "", "completionHash": row.get("completion_sha256") or "",
        "createdAt": _utc(row["created_at"]), "updatedAt": _utc(row["updated_at"]),
        "completedAt": _utc(row.get("completed_at")),
    }


def _agent_row(row: dict[str, Any]) -> dict[str, Any]:
    body = _json_load(row["registration_json"])
    return {**body, "registeredAt": _utc(row["registered_at"]), "expiresAt": _utc(row["expires_at"])}


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _mysql(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value.astimezone(timezone.utc).replace(tzinfo=None) if value.tzinfo else value


def _utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


def _json_dump(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), default=str)


def _json_load(value: Any) -> Any:
    if isinstance(value, (dict, list)):
        return deepcopy(value)
    if isinstance(value, (bytes, bytearray)):
        value = value.decode("utf-8")
    return json.loads(str(value))

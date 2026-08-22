from __future__ import annotations

import hashlib
import json
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

from .contracts import (
    SourceAgentRegistration,
    SourceInvestigationCompletion,
    SourceInvestigationCreate,
    SourceInvestigationHeartbeat,
    SourceInvestigationQuery,
    SourceInvestigationReview,
)
from .repository import (
    RepositoryConflict,
    SourceInvestigationRepository,
    deterministic_idempotency_key,
)


class SourceInvestigationError(RuntimeError):
    pass


class SourceInvestigationBroker:
    """Concurrent lease broker with a storage-neutral public contract."""

    def __init__(
        self,
        repository: SourceInvestigationRepository,
        *,
        lease_seconds: int = 60,
        registration_ttl_seconds: int = 600,
        poll_max_wait_seconds: int = 25,
        max_attempts: int = 20,
        publish: Callable[[dict[str, Any]], None] | None = None,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        self.repository = repository
        self.lease_seconds = max(15, min(600, int(lease_seconds)))
        self.registration_ttl_seconds = max(60, min(3600, int(registration_ttl_seconds)))
        self.poll_max_wait_seconds = max(0, min(25, int(poll_max_wait_seconds)))
        self.max_attempts = max(1, min(100, int(max_attempts)))
        self._publish = publish or (lambda _signal: None)
        self._clock = clock or (lambda: datetime.now(timezone.utc))
        self._condition = threading.Condition(threading.RLock())

    def register(self, registration: SourceAgentRegistration) -> dict[str, Any]:
        now = self._clock()
        record = self.repository.register_agent(
            registration, now + timedelta(seconds=self.registration_ttl_seconds)
        )
        with self._condition:
            self._condition.notify_all()
        for binding in registration.bindings:
            self._publish(
                {
                    "kind": "source-agent.online",
                    "agentId": registration.agentId,
                    "agentVersion": registration.agentVersion,
                    "sourceSystem": binding.sourceSystem,
                    "environment": binding.environment,
                    "scopeKind": binding.scopeKind,
                    "scopeId": binding.scopeId,
                    "tenantId": binding.scopeId if binding.scopeKind == "tenant" else "",
                    "maxConcurrentJobs": 1,
                    "registeredAt": now.isoformat(),
                }
            )
        return {
            "ok": True,
            "registered": True,
            "readyForWork": True,
            "agentId": registration.agentId,
            "bindingCount": len(registration.bindings),
            "maxConcurrentJobs": 1,
            "expiresAt": record["expiresAt"],
        }

    def create(self, request: SourceInvestigationCreate) -> dict[str, Any]:
        key = deterministic_idempotency_key(request)
        job, created = self.repository.create_job(request, key)
        if created:
            self._signal("source-investigation.updated", job, {"action": "created"})
            with self._condition:
                self._condition.notify_all()
        return {"ok": True, "created": created, "job": _public_job(job, include_lease=False)}

    def poll(self, agent_id: str, wait_seconds: float) -> dict[str, Any]:
        deadline = time.monotonic() + min(self.poll_max_wait_seconds, max(0.0, wait_seconds))
        while True:
            now = self._clock()
            agent = self.repository.get_agent(agent_id, now)
            if agent is None:
                raise SourceInvestigationError("source_agent_not_registered")
            leased = self.repository.lease_job(
                agent_id, now, self.lease_seconds, self.max_attempts
            )
            if leased:
                job, redelivery = leased
                if not redelivery:
                    self._signal(
                        "source-investigation.step", job,
                        {"action": "leased", "agentId": agent_id},
                    )
                return {
                    "ok": True,
                    "job": {
                        **_public_job(job, include_lease=True),
                        "workspaceAliases": _workspace_aliases(agent, job),
                    },
                    "redelivery": redelivery,
                }
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return {"ok": True, "job": None, "redelivery": False}
            with self._condition:
                self._condition.wait(min(remaining, 0.5))

    def heartbeat(self, job_id: str, heartbeat: SourceInvestigationHeartbeat) -> dict[str, Any]:
        try:
            job = self.repository.heartbeat(
                job_id, heartbeat.agentId, heartbeat.leaseId,
                self._clock(), self.lease_seconds,
                heartbeat.progress.model_dump(mode="json") if heartbeat.progress else None,
            )
        except RepositoryConflict as exc:
            raise SourceInvestigationError(str(exc)) from exc
        if heartbeat.progress:
            self._signal(
                "source-investigation.progress",
                job,
                {
                    "action": "heartbeat",
                    "agentId": heartbeat.agentId,
                    "progress": heartbeat.progress.model_dump(mode="json"),
                },
            )
        return {
            "ok": True,
            "accepted": True,
            "jobId": job_id,
            "leaseExpiresAt": job["leaseExpiresAt"],
        }

    def complete(
        self, job_id: str, completion: SourceInvestigationCompletion
    ) -> dict[str, Any]:
        now = self._clock()
        job_before = self.repository.get_job(job_id)
        if job_before is None:
            raise SourceInvestigationError("source_investigation_not_found")
        if job_before.get("status") not in {"completed", "failed"}:
            agent = self.repository.get_agent(completion.agentId, now)
            if agent is None:
                raise SourceInvestigationError("source_agent_not_registered")
            if completion.result:
                approved = job_before.get("reviewStatus") == "approved_for_change"
                execution_result = completion.result.resultMode == "execution"
                if execution_result and not approved:
                    raise SourceInvestigationError("source_change_not_approved")
                if approved and not execution_result:
                    raise SourceInvestigationError(
                        "approved_change_requires_execution_result"
                    )
                allowed_aliases = set(_workspace_aliases(agent, job_before))
                returned_aliases = {item.repoAlias for item in completion.result.sourceRefs}
                if not returned_aliases.issubset(allowed_aliases):
                    raise SourceInvestigationError("source_reference_workspace_mismatch")
        body = completion.model_dump(mode="json", exclude_none=True)
        payload_hash = hashlib.sha256(
            json.dumps(body, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
        ).hexdigest()
        payload = {
            "result": body.get("result"),
            "error": body.get("error") or "",
        }
        try:
            job, duplicate = self.repository.complete(
                job_id, completion.agentId, completion.leaseId,
                completion.outcome, payload, payload_hash, now,
            )
        except RepositoryConflict as exc:
            raise SourceInvestigationError(str(exc)) from exc
        if not duplicate:
            kind = (
                "source-investigation.completed"
                if completion.outcome == "completed"
                else "source-investigation.updated"
            )
            self._signal(
                kind, job,
                {"action": completion.outcome, "agentId": completion.agentId},
            )
        return {
            "ok": True,
            "accepted": True,
            "duplicate": duplicate,
            "job": _public_job(job, include_lease=False),
        }

    def cancel(self, job_id: str) -> dict[str, Any] | None:
        try:
            job, changed = self.repository.cancel(job_id, self._clock())
        except RepositoryConflict as exc:
            raise SourceInvestigationError(str(exc)) from exc
        if not job:
            return None
        if changed:
            self._signal("source-investigation.updated", job, {"action": "cancelled"})
            with self._condition:
                self._condition.notify_all()
        return {"ok": True, "changed": changed, "job": _public_job(job, include_lease=False)}

    def retry(self, job_id: str) -> dict[str, Any] | None:
        try:
            job = self.repository.retry(job_id, self._clock())
        except RepositoryConflict as exc:
            raise SourceInvestigationError(str(exc)) from exc
        if not job:
            return None
        self._signal("source-investigation.updated", job, {"action": "retried"})
        with self._condition:
            self._condition.notify_all()
        return {"ok": True, "job": _public_job(job, include_lease=False)}

    def get(self, job_id: str) -> dict[str, Any] | None:
        job = self.repository.get_job(job_id)
        if not job:
            return None
        return {
            "ok": True,
            "job": _public_job(job, include_lease=False, include_private=True),
            "events": _json_ready(self.repository.list_events(job_id)),
        }

    def list(self, query: SourceInvestigationQuery) -> dict[str, Any]:
        rows, total = self.repository.list_jobs(query)
        return {
            "ok": True,
            "items": [_public_job(item, include_lease=False) for item in rows],
            "total": total,
            "page": query.page,
            "pageSize": query.pageSize,
        }

    def review(
        self, job_id: str, review: SourceInvestigationReview
    ) -> dict[str, Any] | None:
        try:
            job = self.repository.review(job_id, review, self._clock())
        except RepositoryConflict as exc:
            raise SourceInvestigationError(str(exc)) from exc
        if not job:
            return None
        self._signal(
            "source-investigation.reviewed",
            job,
            {
                "action": review.decision,
                "actorId": review.actorId,
            },
        )
        if review.decision == "approve_change":
            with self._condition:
                self._condition.notify_all()
        return {"ok": True, "job": _public_job(job, include_lease=False)}

    def authorize_evidence_file(
        self, job_id: str, agent_id: str, lease_id: str, file_id: str
    ) -> dict[str, Any]:
        now = self._clock()
        job = self.repository.get_job(job_id)
        if not job:
            raise SourceInvestigationError("source_investigation_not_found")
        if (
            job.get("status") != "leased"
            or job.get("assignedAgentId") != agent_id
            or job.get("leaseId") != lease_id
            or not job.get("leaseExpiresAt")
            or job["leaseExpiresAt"] <= now
        ):
            raise SourceInvestigationError("source_investigation_lease_mismatch")
        match = next(
            (
                item
                for item in job.get("evidenceFiles") or []
                if str(item.get("fileId") or "") == file_id
            ),
            None,
        )
        if not match:
            raise SourceInvestigationError("source_investigation_evidence_file_not_found")
        subject = job.get("subjectRef") or {}
        if subject.get("kind") != "run" or not subject.get("runId"):
            raise SourceInvestigationError("source_investigation_file_requires_run_subject")
        return {
            "ok": True,
            "authorized": True,
            "jobId": job_id,
            "runId": str(subject["runId"]),
            "file": dict(match),
        }

    def _signal(self, kind: str, job: dict[str, Any], details: dict[str, Any]) -> None:
        subject = job.get("subjectRef") or {}
        signal = {
            "kind": kind,
            "jobId": job["jobId"],
            "sourceSystem": job["sourceSystem"],
            "environment": job["environment"],
            "scopeKind": job["scopeKind"],
            "scopeId": job["scopeId"],
            "tenantId": job["scopeId"] if job["scopeKind"] == "tenant" else "",
            "module": job["module"],
            "status": job["status"],
            "subjectKind": subject.get("kind") or "",
            "runId": subject.get("runId") or "",
            "canonicalRunKey": subject.get("canonicalRunKey") or "",
            "fingerprint": subject.get("fingerprint") or "",
            **details,
        }
        self._publish(signal)


def _public_job(
    job: dict[str, Any], *, include_lease: bool, include_private: bool = False
) -> dict[str, Any]:
    hidden = {"idempotencyKey", "completionHash", "lastLeaseId"}
    if not include_private:
        hidden.add("reviewerUserId")
    if not include_lease:
        hidden.add("leaseId")
    value = {key: item for key, item in job.items() if key not in hidden}
    value["executionAuthorization"] = (
        "approved_change"
        if job.get("reviewStatus") == "approved_for_change"
        else "review_only"
    )
    return _json_ready(value)


def _json_ready(value: Any) -> Any:
    if isinstance(value, datetime):
        return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
    if isinstance(value, dict):
        return {key: _json_ready(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_json_ready(item) for item in value]
    return value


def _workspace_aliases(agent: dict[str, Any], job: dict[str, Any]) -> list[str]:
    aliases: list[str] = []
    for binding in agent.get("bindings") or []:
        if (
            binding.get("sourceSystem") != job["sourceSystem"]
            or binding.get("environment") != job["environment"]
            or binding.get("scopeKind") != job["scopeKind"]
            or binding.get("scopeId") != job["scopeId"]
        ):
            continue
        for workspace in binding.get("workspaces") or []:
            alias = str(workspace.get("repoAlias") or "")
            if job["module"] in (workspace.get("modules") or []) and alias and alias not in aliases:
                aliases.append(alias)
    return aliases

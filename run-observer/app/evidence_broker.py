from __future__ import annotations

import json
import threading
import time
from collections import defaultdict, deque
from dataclasses import dataclass
from typing import Any, Callable
from uuid import uuid4

from .evidence_contracts import (
    EvidenceRequestSpec,
    EvidenceResponseEnvelope,
    HelperRegistration,
)


class EvidenceBrokerError(RuntimeError):
    pass


@dataclass
class _PendingRequest:
    public_request: dict[str, Any]
    investigation_id: str
    maximum_bytes: int
    created_at: float
    expires_at: float
    leased_until: float = 0.0


class EvidenceBroker:
    """Concurrent, host-neutral rendezvous between an Agent and desktop helpers."""

    def __init__(
        self,
        *,
        investigation_budget_bytes: int = 64 * 1024 * 1024,
        maximum_pending: int = 10_000,
        maximum_per_helper: int = 64,
        request_ttl_seconds: float = 120.0,
        lease_seconds: float = 45.0,
        registration_ttl_seconds: float = 10 * 60.0,
        response_ttl_seconds: float = 120.0,
        investigation_ttl_seconds: float = 15 * 60.0,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._budget = investigation_budget_bytes
        self._maximum_pending = maximum_pending
        self._maximum_per_helper = maximum_per_helper
        self._request_ttl = request_ttl_seconds
        self._lease_seconds = lease_seconds
        self._registration_ttl = registration_ttl_seconds
        self._response_ttl = response_ttl_seconds
        self._investigation_ttl = investigation_ttl_seconds
        self._clock = clock
        self._condition = threading.Condition(threading.RLock())
        self._registrations: dict[tuple[str, str, str, str, str], dict[str, Any]] = {}
        self._pending: dict[str, _PendingRequest] = {}
        self._queues: dict[tuple[str, str, str, str, str], deque[str]] = defaultdict(deque)
        self._responses: dict[str, dict[str, Any]] = {}
        self._response_expires_at: dict[str, float] = {}
        self._investigation_usage: dict[str, int] = defaultdict(int)
        self._investigation_last_seen: dict[str, float] = {}

    def register(self, registration: HelperRegistration) -> dict[str, Any]:
        key = _identity_key(
            registration.source.system,
            registration.source.environment,
            registration.source.instanceId,
            registration.scope.tenantId,
            registration.scope.ownerUserId,
        )
        payload = registration.model_dump(mode="json")
        with self._condition:
            now = self._clock()
            self._sweep_locked(now)
            self._registrations[key] = {
                **payload,
                "registeredAt": now,
                "expiresAt": now + self._registration_ttl,
            }
            self._condition.notify_all()
        return {
            "ok": True,
            "registered": True,
            "logicalSourceCount": len(registration.logicalSources),
        }

    def resolve_registered_device(
        self,
        *,
        source_system: str,
        environment: str,
        instance_id: str,
        tenant_id: str,
        owner_user_id: str,
        requested_device_id: str = "",
    ) -> str:
        key = _identity_key(source_system, environment, instance_id, tenant_id, owner_user_id)
        with self._condition:
            self._sweep_locked()
            registration = self._registrations.get(key)
            resolved = str(((registration or {}).get("source") or {}).get("deviceId") or "")
        if not resolved or (requested_device_id and requested_device_id != resolved):
            return ""
        return resolved

    def poll(
        self,
        *,
        source_system: str,
        environment: str,
        instance_id: str,
        tenant_id: str,
        owner_user_id: str,
        wait_seconds: float,
        limit: int = 20,
        device_id: str = "",
        workspace_id: str = "",
    ) -> list[dict[str, Any]]:
        key = _identity_key(source_system, environment, instance_id, tenant_id, owner_user_id)
        deadline = self._clock() + min(25.0, max(0.0, wait_seconds))
        with self._condition:
            registration = self._registrations.get(key)
            if not registration or not _registration_matches_scope(
                registration,
                device_id=device_id,
                workspace_id=workspace_id,
            ):
                raise EvidenceBrokerError("helper_not_registered")
            while True:
                self._sweep_locked()
                registration = self._registrations.get(key)
                if not registration or not _registration_matches_scope(
                    registration,
                    device_id=device_id,
                    workspace_id=workspace_id,
                ):
                    raise EvidenceBrokerError("helper_not_registered")
                requests = self._lease_locked(key, min(20, max(1, limit)))
                if requests:
                    return requests
                remaining = deadline - self._clock()
                if remaining <= 0:
                    return []
                self._condition.wait(min(remaining, 1.0))

    def request_and_wait(
        self,
        spec: EvidenceRequestSpec,
        *,
        wait_seconds: float = 8.0,
        persist_on_timeout: bool = False,
    ) -> dict[str, Any]:
        request_id = self.enqueue(spec)
        deadline = self._clock() + max(0.0, wait_seconds)
        with self._condition:
            while request_id not in self._responses:
                remaining = deadline - self._clock()
                if remaining <= 0:
                    if not persist_on_timeout:
                        # 兼容嵌入式旧调用；生产读工具会保留请求，等待离线 Helper 恢复。
                        self._remove_request_locked(request_id)
                    return {"requestId": request_id, "status": "pending", "reason": "helper_timeout"}
                self._condition.wait(min(remaining, 0.5))
            self._response_expires_at.pop(request_id, None)
            return dict(self._responses.pop(request_id))

    def enqueue(self, spec: EvidenceRequestSpec) -> str:
        key = _identity_key(
            spec.sourceSystem,
            spec.environment,
            spec.instanceId,
            spec.tenantId,
            spec.ownerUserId,
        )
        with self._condition:
            self._sweep_locked()
            registration = self._registrations.get(key)
            if not registration:
                raise EvidenceBrokerError("helper_not_registered")
            if not _component_registered(registration, spec.component):
                raise EvidenceBrokerError("component_not_registered")
            if len(self._pending) >= self._maximum_pending:
                raise EvidenceBrokerError("broker_backpressure")
            if len(self._queues[key]) >= self._maximum_per_helper:
                raise EvidenceBrokerError("helper_backpressure")
            used = self._investigation_usage[spec.investigationId]
            remaining = self._budget - used
            if remaining < 4096:
                raise EvidenceBrokerError("investigation_budget_exhausted")
            maximum_bytes = min(spec.maxBytes, remaining)
            request_id = str(uuid4())
            public = spec.model_dump(mode="json", exclude={"sourceSystem", "environment", "tenantId", "ownerUserId", "investigationId"})
            public["requestId"] = request_id
            public["maxBytes"] = maximum_bytes
            public["timeRange"] = {
                "start": public["timeRange"].get("start") or "",
                "end": public["timeRange"].get("end") or "",
            }
            now = self._clock()
            self._investigation_last_seen[spec.investigationId] = now
            self._pending[request_id] = _PendingRequest(
                public_request=public,
                investigation_id=spec.investigationId,
                maximum_bytes=maximum_bytes,
                created_at=now,
                expires_at=now + self._request_ttl,
            )
            self._queues[key].append(request_id)
            self._condition.notify_all()
            return request_id

    def respond(self, envelope: EvidenceResponseEnvelope) -> dict[str, Any]:
        response = envelope.response.model_dump(mode="json", exclude_none=True)
        key = _identity_key(
            envelope.source.system,
            envelope.source.environment,
            envelope.source.instanceId,
            envelope.scope.tenantId,
            envelope.scope.ownerUserId,
        )
        with self._condition:
            pending = self._pending.get(envelope.response.requestId)
            if pending is None:
                # A helper may be flushing an outbox created before a service restart.
                return {"ok": True, "accepted": False, "reason": "request_expired"}
            if not self._request_belongs_to_key_locked(envelope.response.requestId, key):
                raise EvidenceBrokerError("response_scope_mismatch")
            actual_bytes = len(json.dumps(response.get("evidence") or {}, ensure_ascii=False).encode("utf-8"))
            charged_bytes = max(envelope.response.returnedBytes, actual_bytes)
            if charged_bytes > pending.maximum_bytes + 65_536:
                raise EvidenceBrokerError("response_page_too_large")
            used = self._investigation_usage[pending.investigation_id]
            if used + charged_bytes > self._budget:
                raise EvidenceBrokerError("investigation_budget_exhausted")
            self._investigation_usage[pending.investigation_id] = used + charged_bytes
            self._investigation_last_seen[pending.investigation_id] = self._clock()
            response["investigationBytesUsed"] = used + charged_bytes
            response["investigationBytesRemaining"] = self._budget - used - charged_bytes
            self._responses[envelope.response.requestId] = response
            self._response_expires_at[envelope.response.requestId] = (
                self._clock() + self._response_ttl
            )
            self._remove_request_locked(envelope.response.requestId)
            self._condition.notify_all()
            return {"ok": True, "accepted": True}

    def _lease_locked(self, key: tuple[str, str, str, str, str], limit: int) -> list[dict[str, Any]]:
        output: list[dict[str, Any]] = []
        queue_for_helper = self._queues[key]
        scan_count = len(queue_for_helper)
        now = self._clock()
        for _ in range(scan_count):
            request_id = queue_for_helper.popleft()
            pending = self._pending.get(request_id)
            if pending is None:
                continue
            if pending.leased_until > now:
                queue_for_helper.append(request_id)
                continue
            pending.leased_until = now + self._lease_seconds
            queue_for_helper.append(request_id)
            output.append(dict(pending.public_request))
            if len(output) >= limit:
                break
        return output

    def _request_belongs_to_key_locked(
        self, request_id: str, key: tuple[str, str, str, str, str]
    ) -> bool:
        return request_id in self._queues.get(key, ())

    def _remove_request_locked(self, request_id: str) -> None:
        self._pending.pop(request_id, None)
        for queued in self._queues.values():
            try:
                queued.remove(request_id)
            except ValueError:
                continue

    def _sweep_locked(self, now: float | None = None) -> None:
        now = self._clock() if now is None else now
        self._registrations = {
            key: value
            for key, value in self._registrations.items()
            if float(value.get("expiresAt") or 0) > now
        }
        for request_id, pending in list(self._pending.items()):
            if pending.expires_at <= now:
                self._responses.setdefault(
                    request_id,
                    {"requestId": request_id, "status": "unavailable", "reason": "request_expired"},
                )
                self._response_expires_at.setdefault(
                    request_id, now + self._response_ttl
                )
                self._remove_request_locked(request_id)
        for request_id, expires_at in list(self._response_expires_at.items()):
            if expires_at <= now:
                self._response_expires_at.pop(request_id, None)
                self._responses.pop(request_id, None)
        for investigation_id, last_seen in list(self._investigation_last_seen.items()):
            if last_seen + self._investigation_ttl <= now:
                self._investigation_last_seen.pop(investigation_id, None)
                self._investigation_usage.pop(investigation_id, None)


def _identity_key(
    source_system: str,
    environment: str,
    instance_id: str,
    tenant_id: str,
    owner_user_id: str,
) -> tuple[str, str, str, str, str]:
    return (source_system, environment, instance_id, tenant_id, owner_user_id)


def _component_registered(registration: dict[str, Any], component: str) -> bool:
    return any(
        item.get("component") == component or item.get("sourceId") == component
        for item in registration.get("logicalSources") or []
    )


def _registration_matches_scope(
    registration: dict[str, Any],
    *,
    device_id: str,
    workspace_id: str,
) -> bool:
    source = registration.get("source") or {}
    scope = registration.get("scope") or {}
    registered_workspace = str(scope.get("workspaceId") or "")
    return (
        (not device_id or str(source.get("deviceId") or "") == device_id)
        and (not workspace_id or not registered_workspace or registered_workspace == workspace_id)
    )

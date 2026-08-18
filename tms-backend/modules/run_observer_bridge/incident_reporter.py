from __future__ import annotations

import asyncio
import hashlib
import logging
import os
import re
import socket
import traceback
from datetime import datetime, timezone
from typing import Any
from uuid import uuid4

from starlette.requests import Request

from .client import RunObserverBridgeClient


logger = logging.getLogger(__name__)
_SECRET_TEXT = re.compile(
    r"(?:Bearer\s+[A-Za-z0-9._~+/=-]{8,}|"
    r"(?:password|token|secret|cookie|authorization|api[_-]?key)\s*[=:]\s*[^\s,;]+)",
    re.IGNORECASE,
)


class BackendIncidentReporter:
    """Fail-open, bounded bridge for TOS backend failures.

    Request handling only enqueues a small redacted record. A single background
    worker owns network I/O so an Observer outage cannot extend API latency or
    create an unbounded number of concurrent reporting tasks.
    """

    def __init__(self, bridge: RunObserverBridgeClient, *, max_pending: int = 1_000) -> None:
        self._bridge = bridge
        self._queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue(maxsize=max_pending)
        self._worker: asyncio.Task[None] | None = None

    def start(self) -> None:
        if self._worker is None or self._worker.done():
            self._worker = asyncio.create_task(self._run(), name="run-observer-backend-incidents")

    async def stop(self) -> None:
        worker, self._worker = self._worker, None
        if worker is None:
            return
        try:
            self._queue.put_nowait(None)
        except asyncio.QueueFull:
            # Preserve the already accepted reports. Make room for the stop
            # sentinel by dropping only the newest queued item; cancelling the
            # worker here used to discard the whole queue during shutdown.
            try:
                self._queue.get_nowait()
                self._queue.task_done()
                self._queue.put_nowait(None)
            except (asyncio.QueueEmpty, asyncio.QueueFull):
                worker.cancel()
        try:
            await asyncio.wait_for(worker, timeout=2.0)
        except (asyncio.CancelledError, TimeoutError):
            worker.cancel()
            try:
                await worker
            except asyncio.CancelledError:
                pass

    def submit_exception(self, request: Request, exc: Exception) -> None:
        if _is_observer_request(request):
            return
        route = _route_path(request)
        stack = _redact("".join(traceback.format_exception(type(exc), exc, exc.__traceback__)))[-16_000:]
        message = _redact(str(exc))[:2_000]
        fingerprint = _fingerprint(type(exc).__name__, message, route, _last_stack_frame(stack))
        self._enqueue(
            _incident(
                request,
                kind="backend.unhandled_exception",
                severity="error",
                message=message or "Unhandled TOS backend exception",
                fingerprint=fingerprint,
                details={
                    "name": type(exc).__name__,
                    "message": message,
                    "stack": stack,
                    "reason": f"{request.method} {route}",
                },
            )
        )

    def submit_http_failure(self, request: Request, status_code: int) -> None:
        if status_code < 500 or _is_observer_request(request):
            return
        route = _route_path(request)
        message = f"{request.method} {route} returned HTTP {status_code}"
        self._enqueue(
            _incident(
                request,
                kind="backend.http_5xx",
                severity="error",
                message=message,
                fingerprint=_fingerprint("http_5xx", str(status_code), request.method, route),
                details={
                    "name": "HTTPError",
                    "message": message,
                    "stack": "",
                    "reason": f"status={status_code}",
                    "exitCode": 0,
                },
            )
        )

    def _enqueue(self, incident: dict[str, Any]) -> None:
        try:
            self._queue.put_nowait(incident)
        except asyncio.QueueFull:
            logger.warning("Run Observer backend incident queue is full; dropping one report")

    async def _run(self) -> None:
        while True:
            incident = await self._queue.get()
            if incident is None:
                return
            try:
                await self._bridge.ingest_incidents([incident])
            except Exception:
                # Reporting must never recurse into TOS request handling.
                logger.debug("Run Observer incident reporting failed", exc_info=True)
            finally:
                self._queue.task_done()


def _incident(
    request: Request,
    *,
    kind: str,
    severity: str,
    message: str,
    fingerprint: str,
    details: dict[str, Any],
) -> dict[str, Any]:
    identity = getattr(request.state, "tos_identity", None)
    tenant_id = str(getattr(identity, "tenant_id", None) or "")
    owner_user_id = str(getattr(identity, "user_id", None) or "")
    owner_name = str(getattr(identity, "username", None) or "")[:128]
    return {
        "schemaVersion": "1.0",
        "incidentId": str(uuid4()),
        "source": {
            "system": os.getenv("RUN_OBSERVER_SOURCE_SYSTEM", "tos") or "tos",
            "instanceId": os.getenv("TOS_SERVER_INSTANCE_ID", "").strip()
            or f"tos-backend-{socket.gethostname()[:64]}",
            "environment": os.getenv("RUN_OBSERVER_ENVIRONMENT", "local") or "local",
            "version": os.getenv("TOS_APP_VERSION", ""),
        },
        "scope": {
            "tenantId": tenant_id,
            "organizationId": "",
            "ownerUserId": owner_user_id,
            "ownerName": owner_name,
        },
        "component": "tms-backend",
        "kind": kind,
        "severity": severity,
        "occurredAt": datetime.now(timezone.utc).isoformat(),
        "message": message[:2_000],
        "fingerprint": fingerprint,
        "requestContext": {
            "method": request.method,
            "route": _route_path(request),
            "statusCode": 500,
        },
        "details": details,
    }


def _route_path(request: Request) -> str:
    route = request.scope.get("route")
    route_path = str(getattr(route, "path", "") or request.url.path)
    return route_path.split("?", 1)[0][:512]


def _is_observer_request(request: Request) -> bool:
    return request.url.path.startswith("/api/run-observer/")


def _redact(value: str) -> str:
    return _SECRET_TEXT.sub("[redacted]", value)


def _last_stack_frame(stack: str) -> str:
    for line in reversed(stack.splitlines()):
        if line.lstrip().startswith("File "):
            return line.strip()[:500]
    return ""


def _fingerprint(*parts: str) -> str:
    return hashlib.sha256("|".join(parts).encode("utf-8", errors="replace")).hexdigest()

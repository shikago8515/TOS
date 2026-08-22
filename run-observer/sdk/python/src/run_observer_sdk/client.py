from __future__ import annotations

import json
import os
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx


LOW_PRIORITY_TYPES = {"run.heartbeat", "run.progress", "run.log"}


class RunObserverClient:
    """Generic, fail-open client. Delivery failures never raise into business code."""

    def __init__(
        self,
        *,
        endpoint: str,
        token: str,
        source_system: str,
        environment: str,
        instance_id: str,
        source_version: str = "",
        outbox_dir: str | Path = ".run-observer-outbox",
        timeout_seconds: float = 2.5,
        max_outbox_bytes: int = 25 * 1024 * 1024,
        fail_open: bool = True,
    ) -> None:
        self.endpoint = endpoint.rstrip("/")
        self.token = token
        self.source_system = source_system
        self.environment = environment
        self.instance_id = instance_id
        self.source_version = source_version
        self.outbox_dir = Path(outbox_dir)
        self.timeout_seconds = timeout_seconds
        self.max_outbox_bytes = max_outbox_bytes
        self.fail_open = fail_open
        self._lock = threading.RLock()
        self._sequences: dict[str, int] = {}

    @classmethod
    def from_env(cls) -> "RunObserverClient | None":
        endpoint = os.getenv("RUN_OBSERVER_ENDPOINT", "").strip()
        token = os.getenv("RUN_OBSERVER_TOKEN", "").strip()
        if not endpoint or not token:
            return None
        return cls(
            endpoint=endpoint,
            token=token,
            source_system=os.getenv("RUN_OBSERVER_SOURCE", "unknown").strip() or "unknown",
            environment=os.getenv("RUN_OBSERVER_ENVIRONMENT", "local").strip() or "local",
            instance_id=os.getenv("RUN_OBSERVER_INSTANCE_ID", "unknown-instance").strip() or "unknown-instance",
            source_version=os.getenv("RUN_OBSERVER_SOURCE_VERSION", "").strip(),
            outbox_dir=os.getenv("RUN_OBSERVER_OUTBOX_DIR", ".run-observer-outbox"),
            fail_open=os.getenv("RUN_OBSERVER_FAIL_OPEN", "true").strip().lower() != "false",
        )

    @property
    def enabled(self) -> bool:
        return bool(self.endpoint and self.token)

    def emit(
        self,
        event_type: str,
        *,
        run_id: str,
        module_id: str,
        attempt_id: str,
        payload: dict[str, Any] | None = None,
        sequence: int | None = None,
        batch_id: str = "",
        trigger: str = "manual",
        scope: dict[str, Any] | None = None,
        occurred_at: datetime | None = None,
    ) -> bool:
        if not self.enabled:
            return False
        with self._lock:
            if sequence is None:
                sequence = self._sequences.get(run_id, -1) + 1
            self._sequences[run_id] = max(sequence, self._sequences.get(run_id, -1))
        event = {
            "schemaVersion": "1.0",
            "eventId": str(uuid.uuid4()),
            "source": {
                "system": self.source_system,
                "instanceId": self.instance_id,
                "environment": self.environment,
                "version": self.source_version,
            },
            "run": {
                "runId": str(run_id),
                "moduleId": str(module_id),
                "attemptId": str(attempt_id),
                "batchId": str(batch_id),
                "parentRunId": "",
                "trigger": str(trigger),
            },
            "scope": scope or {},
            "sequence": sequence,
            "type": event_type,
            "occurredAt": (occurred_at or datetime.now(timezone.utc)).astimezone(timezone.utc).isoformat(),
            "payload": payload or {},
            "extensions": {},
        }
        return self.send_events([event])

    def send_events(self, events: list[dict[str, Any]]) -> bool:
        if not events or not self.enabled:
            return False
        try:
            self._post("/v1/events:batch", {"events": events})
            return True
        except Exception:
            self._enqueue("events", {"events": events}, priority=_priority(events))
            if self.fail_open:
                return False
            raise

    def send_diagnostic_bundle(self, bundle: dict[str, Any]) -> bool:
        if not self.enabled:
            return False
        try:
            self._post("/v1/diagnostic-bundles", bundle)
            return True
        except Exception:
            self._enqueue("diagnostic", bundle, priority=100)
            if self.fail_open:
                return False
            raise

    def flush(self, limit: int = 100) -> dict[str, int]:
        sent = 0
        failed = 0
        with self._lock:
            self.outbox_dir.mkdir(parents=True, exist_ok=True)
            files = sorted(self.outbox_dir.glob("*.json"), key=lambda path: path.name)[: max(1, limit)]
            for path in files:
                processing = path.with_suffix(".processing")
                try:
                    path.replace(processing)
                    envelope = json.loads(processing.read_text(encoding="utf-8"))
                    target = "/v1/events:batch" if envelope["kind"] == "events" else "/v1/diagnostic-bundles"
                    self._post(target, envelope["body"])
                    processing.unlink(missing_ok=True)
                    sent += 1
                except Exception:
                    failed += 1
                    if processing.exists():
                        processing.replace(path)
                    break
        return {"sent": sent, "failed": failed}

    def _post(self, path: str, body: dict[str, Any]) -> None:
        with httpx.Client(timeout=self.timeout_seconds) as client:
            response = client.post(
                f"{self.endpoint}{path}",
                headers={"Authorization": f"Bearer {self.token}"},
                json=body,
            )
            response.raise_for_status()

    def _enqueue(self, kind: str, body: dict[str, Any], *, priority: int) -> None:
        try:
            with self._lock:
                self.outbox_dir.mkdir(parents=True, exist_ok=True)
                self._trim_outbox(priority)
                identifier = f"{int(datetime.now(timezone.utc).timestamp() * 1_000_000):020d}-{uuid.uuid4().hex}"
                target = self.outbox_dir / f"{identifier}.json"
                temporary = self.outbox_dir / f".{identifier}.tmp"
                temporary.write_text(
                    json.dumps({"kind": kind, "priority": priority, "body": body}, ensure_ascii=False),
                    encoding="utf-8",
                )
                temporary.replace(target)
        except Exception:
            return

    def _trim_outbox(self, incoming_priority: int) -> None:
        files = list(self.outbox_dir.glob("*.json"))
        total = sum(path.stat().st_size for path in files if path.is_file())
        if total < self.max_outbox_bytes:
            return
        candidates: list[tuple[int, float, Path]] = []
        for path in files:
            try:
                envelope = json.loads(path.read_text(encoding="utf-8"))
                candidates.append((int(envelope.get("priority", 0)), path.stat().st_mtime, path))
            except Exception:
                candidates.append((-1, path.stat().st_mtime, path))
        for priority, _, path in sorted(candidates):
            if total < self.max_outbox_bytes * 0.8:
                break
            if priority > incoming_priority and incoming_priority < 100:
                continue
            size = path.stat().st_size
            path.unlink(missing_ok=True)
            total -= size


def _priority(events: list[dict[str, Any]]) -> int:
    types = {str(event.get("type") or "") for event in events}
    if types and types.issubset(LOW_PRIORITY_TYPES):
        return 10
    if types.intersection({"run.failed", "run.partial", "run.interrupted", "run.succeeded"}):
        return 90
    return 50

from __future__ import annotations

import json
import queue
import threading
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterator, Protocol
from uuid import uuid4

import pymysql
from pymysql.connections import Connection

from .analysis_policy import classify_incident_outcome
from .config import Settings
from .contracts import (
    CanonicalRunIdentity,
    DiagnosticBundle,
    RunEvent,
    RunQuery,
    run_identity_from_snapshot,
)
from .incident_contracts import Incident, IncidentQuery
from .incident_scope import derive_incident_scope, derive_incident_scope_from_envelope


class DuplicateBodyConflict(ValueError):
    pass


class AmbiguousRunReference(ValueError):
    """A legacy source/environment/runId reference resolves to multiple scopes."""

    pass


class EventStore(Protocol):
    def initialize(self) -> None: ...
    def append_event(self, event: RunEvent, body_hash: str, identity: CanonicalRunIdentity) -> bool: ...
    def get_run(self, source_system: str, environment: str, run_id: str) -> dict[str, Any] | None: ...
    def get_run_by_key(self, canonical_run_key: str) -> dict[str, Any] | None: ...
    def find_runs(self, source_system: str, environment: str, run_id: str) -> list[dict[str, Any]]: ...
    def save_run(self, snapshot: dict[str, Any]) -> None: ...
    def list_runs(self, query: RunQuery) -> tuple[list[dict[str, Any]], int]: ...
    def update_business_follow_up(
        self,
        canonical_run_key: str,
        expected_status: str,
        status: str,
        actor_id: str,
        actor_name: str,
        note: str,
        updated_at: datetime,
    ) -> dict[str, Any] | None: ...
    def list_business_follow_up_events(self, canonical_run_key: str) -> list[dict[str, Any]]: ...
    def list_events(self, source_system: str, environment: str, run_id: str, limit: int = 500) -> list[dict[str, Any]]: ...
    def list_events_by_key(self, canonical_run_key: str, limit: int = 500) -> list[dict[str, Any]]: ...
    def save_diagnostic_bundle(self, bundle: DiagnosticBundle, body_hash: str, retention_days: int, identity: CanonicalRunIdentity) -> bool: ...
    def list_diagnostic_bundles(self, source_system: str, environment: str, run_id: str) -> list[dict[str, Any]]: ...
    def list_diagnostic_bundles_by_key(self, canonical_run_key: str) -> list[dict[str, Any]]: ...
    def save_analysis(self, analysis: dict[str, Any]) -> None: ...
    def list_recent_analyses(self, limit: int = 200) -> list[dict[str, Any]]: ...
    def list_analyses(self, source_system: str, environment: str, run_id: str) -> list[dict[str, Any]]: ...
    def list_analyses_by_key(self, canonical_run_key: str) -> list[dict[str, Any]]: ...
    def summarize_runs(self, start_utc: datetime, end_utc: datetime, source_system: str = "", tenant_id: str = "") -> dict[str, Any]: ...
    def summarize_incidents(self, start_utc: datetime, end_utc: datetime, source_system: str = "", tenant_id: str = "") -> dict[str, Any]: ...
    def save_daily_summary(self, summary_date: date, timezone_name: str, source_system: str, tenant_id: str, summary: dict[str, Any]) -> None: ...
    def get_daily_summary(self, summary_date: date, timezone_name: str, source_system: str, tenant_id: str) -> dict[str, Any] | None: ...
    def purge_expired_diagnostics(self, now_utc: datetime) -> int: ...
    def append_incident(self, incident: Incident, body_hash: str) -> tuple[bool, dict[str, Any]]: ...
    def get_incident(self, source_system: str, environment: str, scope_kind: str, scope_id: str, fingerprint: str) -> dict[str, Any] | None: ...
    def list_incidents(self, query: IncidentQuery) -> tuple[list[dict[str, Any]], int]: ...
    def list_incident_events(self, source_system: str, environment: str, scope_kind: str, scope_id: str, fingerprint: str, limit: int = 100) -> list[dict[str, Any]]: ...
    def save_incident_analysis(self, analysis: dict[str, Any]) -> None: ...
    def list_recent_incident_analyses(self, limit: int = 200) -> list[dict[str, Any]]: ...
    def list_incident_analyses(self, source_system: str, environment: str, scope_kind: str, scope_id: str, fingerprint: str) -> list[dict[str, Any]]: ...
    def mark_incident_analyzed(self, source_system: str, environment: str, scope_kind: str, scope_id: str, fingerprint: str, analyzed_at: datetime) -> None: ...
    def close(self) -> None: ...


class MemoryEventStore:
    """Thread-safe repository used by contract tests and local embedding."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._events: dict[str, tuple[str, dict[str, Any], str]] = {}
        self._event_order: list[str] = []
        self._runs: dict[str, dict[str, Any]] = {}
        self._business_follow_up_events: list[dict[str, Any]] = []
        self._bundles: dict[str, tuple[str, dict[str, Any], datetime, str]] = {}
        self._analyses: list[dict[str, Any]] = []
        self._daily: dict[tuple[date, str, str, str], dict[str, Any]] = {}
        self._incident_events: dict[str, tuple[str, dict[str, Any]]] = {}
        self._incident_order: list[str] = []
        self._incidents: dict[tuple[str, str, str, str, str], dict[str, Any]] = {}
        self._incident_analyses: list[dict[str, Any]] = []

    def initialize(self) -> None:
        return None

    def append_event(
        self, event: RunEvent, body_hash: str, identity: CanonicalRunIdentity
    ) -> bool:
        body = event.model_dump(mode="json", by_alias=True)
        with self._lock:
            existing = self._events.get(event.event_id)
            if existing:
                if existing[0] != body_hash:
                    raise DuplicateBodyConflict("eventId already exists with different content")
                return False
            self._events[event.event_id] = (body_hash, body, identity.canonical_run_key)
            self._event_order.append(event.event_id)
            return True

    def get_run(self, source_system: str, environment: str, run_id: str) -> dict[str, Any] | None:
        matches = self.find_runs(source_system, environment, run_id)
        if len(matches) > 1:
            raise AmbiguousRunReference(
                "Legacy run reference is ambiguous; use canonicalRunKey"
            )
        return matches[0] if matches else None

    def get_run_by_key(self, canonical_run_key: str) -> dict[str, Any] | None:
        with self._lock:
            item = self._runs.get(canonical_run_key)
            return dict(item) if item else None

    def find_runs(
        self, source_system: str, environment: str, run_id: str
    ) -> list[dict[str, Any]]:
        with self._lock:
            return [
                dict(item)
                for item in self._runs.values()
                if item["sourceSystem"] == source_system
                and item["environment"] == environment
                and item["runId"] == run_id
            ]

    def save_run(self, snapshot: dict[str, Any]) -> None:
        identity = run_identity_from_snapshot(snapshot)
        key = identity.canonical_run_key
        with self._lock:
            current = self._runs.get(key)
            if current and int(snapshot.get("sequence") or 0) < int(current.get("sequence") or 0):
                return
            incoming = dict(snapshot)
            if (
                incoming.get("outcomeCategory") == "business_incomplete"
                and incoming.get("businessStatus") in {None, "not_applicable"}
            ):
                incoming["businessStatus"] = "pending"
            else:
                incoming.setdefault("businessStatus", "not_applicable")
            incoming.setdefault("businessNote", "")
            incoming.setdefault("businessReviewedBy", "")
            incoming.setdefault("businessReviewedByName", "")
            incoming.setdefault("businessReviewedAt", None)
            if current and current.get("businessStatus") != "not_applicable":
                for field in (
                    "businessStatus",
                    "businessNote",
                    "businessReviewedBy",
                    "businessReviewedByName",
                    "businessReviewedAt",
                ):
                    incoming[field] = current.get(field)
            self._runs[key] = incoming

    def list_runs(self, query: RunQuery) -> tuple[list[dict[str, Any]], int]:
        with self._lock:
            rows = [dict(item) for item in self._runs.values()]
        rows = [row for row in rows if _matches_query(row, query)]
        rows.sort(key=lambda row: row.get("lastEventAt") or datetime.min.replace(tzinfo=timezone.utc), reverse=True)
        total = len(rows)
        start = (query.page - 1) * query.page_size
        return rows[start : start + query.page_size], total

    def update_business_follow_up(
        self,
        canonical_run_key: str,
        expected_status: str,
        status: str,
        actor_id: str,
        actor_name: str,
        note: str,
        updated_at: datetime,
    ) -> dict[str, Any] | None:
        with self._lock:
            run = self._runs.get(canonical_run_key)
            if (
                not run
                or run.get("outcomeCategory") != "business_incomplete"
                or run.get("businessStatus") != expected_status
            ):
                return None
            run["businessStatus"] = status
            run["businessNote"] = note
            run["businessReviewedBy"] = actor_id
            run["businessReviewedByName"] = actor_name
            run["businessReviewedAt"] = updated_at
            self._business_follow_up_events.append(
                {
                    "eventId": uuid4().hex,
                    "canonicalRunKey": canonical_run_key,
                    "fromStatus": expected_status,
                    "toStatus": status,
                    "actorId": actor_id,
                    "actorName": actor_name,
                    "note": note,
                    "createdAt": updated_at,
                }
            )
            return dict(run)

    def list_business_follow_up_events(self, canonical_run_key: str) -> list[dict[str, Any]]:
        with self._lock:
            return [
                dict(item)
                for item in self._business_follow_up_events
                if item["canonicalRunKey"] == canonical_run_key
            ]

    def list_events(self, source_system: str, environment: str, run_id: str, limit: int = 500) -> list[dict[str, Any]]:
        snapshot = self.get_run(source_system, environment, run_id)
        return self.list_events_by_key(snapshot["canonicalRunKey"], limit) if snapshot else []

    def list_events_by_key(
        self, canonical_run_key: str, limit: int = 500
    ) -> list[dict[str, Any]]:
        with self._lock:
            rows = [self._events[event_id] for event_id in self._event_order]
        filtered = [
            dict(item[1]) for item in rows if item[2] == canonical_run_key
        ]
        filtered.sort(key=lambda item: (item.get("sequence", 0), item.get("occurredAt", "")))
        return filtered[-limit:]

    def save_diagnostic_bundle(
        self,
        bundle: DiagnosticBundle,
        body_hash: str,
        retention_days: int,
        identity: CanonicalRunIdentity,
    ) -> bool:
        body = bundle.model_dump(mode="json", by_alias=True)
        with self._lock:
            existing = self._bundles.get(bundle.bundle_id)
            if existing:
                if existing[0] != body_hash:
                    raise DuplicateBodyConflict("bundleId already exists with different content")
                return False
            self._bundles[bundle.bundle_id] = (
                body_hash,
                body,
                datetime.now(timezone.utc) + timedelta(days=retention_days),
                identity.canonical_run_key,
            )
            return True

    def list_diagnostic_bundles(self, source_system: str, environment: str, run_id: str) -> list[dict[str, Any]]:
        snapshot = self.get_run(source_system, environment, run_id)
        return (
            self.list_diagnostic_bundles_by_key(snapshot["canonicalRunKey"])
            if snapshot
            else []
        )

    def list_diagnostic_bundles_by_key(
        self, canonical_run_key: str
    ) -> list[dict[str, Any]]:
        now_utc = datetime.now(timezone.utc)
        with self._lock:
            rows = [item for item in self._bundles.values()]
        return sorted(
            (
                dict(item[1])
                for item in rows
                if item[3] == canonical_run_key and item[2] >= now_utc
            ),
            key=lambda item: item["capturedAt"],
        )

    def save_analysis(self, analysis: dict[str, Any]) -> None:
        with self._lock:
            if any(item["analysisId"] == analysis["analysisId"] for item in self._analyses):
                return
            self._analyses.append(dict(analysis))

    def list_recent_analyses(self, limit: int = 200) -> list[dict[str, Any]]:
        bounded = max(1, min(2_000, int(limit)))
        with self._lock:
            return [dict(item) for item in self._analyses[-bounded:]]

    def list_analyses(self, source_system: str, environment: str, run_id: str) -> list[dict[str, Any]]:
        snapshot = self.get_run(source_system, environment, run_id)
        return self.list_analyses_by_key(snapshot["canonicalRunKey"]) if snapshot else []

    def list_analyses_by_key(self, canonical_run_key: str) -> list[dict[str, Any]]:
        with self._lock:
            rows = [
                dict(item)
                for item in self._analyses
                if item["canonicalRunKey"] == canonical_run_key
            ]
        return rows[-20:]

    def summarize_runs(self, start_utc: datetime, end_utc: datetime, source_system: str = "", tenant_id: str = "") -> dict[str, Any]:
        with self._lock:
            rows = [dict(item) for item in self._runs.values()]
        selected = []
        for row in rows:
            started = row.get("startedAt")
            if not isinstance(started, datetime) or not (start_utc <= started < end_utc):
                continue
            if source_system and row.get("sourceSystem") != source_system:
                continue
            if tenant_id and row.get("tenantId") != tenant_id:
                continue
            selected.append(row)
        metrics = _summarize(selected)
        metrics["hourly"] = _summarize_hourly_runs(selected, start_utc, end_utc)
        return metrics

    def summarize_incidents(self, start_utc: datetime, end_utc: datetime, source_system: str = "", tenant_id: str = "") -> dict[str, Any]:
        with self._lock:
            rows = [dict(item) for item in self._incidents.values()]
        selected = []
        for row in rows:
            last_seen = row.get("lastSeenAt")
            if not isinstance(last_seen, datetime) or not (start_utc <= last_seen < end_utc):
                continue
            if source_system and row.get("sourceSystem") != source_system:
                continue
            if tenant_id and row.get("tenantId") != tenant_id:
                continue
            selected.append(row)
        return {
            "total": len(selected),
            "hourly": _summarize_hourly_incidents(selected, start_utc, end_utc),
        }

    def save_daily_summary(self, summary_date: date, timezone_name: str, source_system: str, tenant_id: str, summary: dict[str, Any]) -> None:
        with self._lock:
            self._daily[(summary_date, timezone_name, source_system, tenant_id)] = dict(summary)

    def get_daily_summary(self, summary_date: date, timezone_name: str, source_system: str, tenant_id: str) -> dict[str, Any] | None:
        with self._lock:
            item = self._daily.get((summary_date, timezone_name, source_system, tenant_id))
            return dict(item) if item else None

    def purge_expired_diagnostics(self, now_utc: datetime) -> int:
        with self._lock:
            expired = [key for key, value in self._bundles.items() if value[2] < now_utc]
            for key in expired:
                del self._bundles[key]
            return len(expired)

    def append_incident(self, incident: Incident, body_hash: str) -> tuple[bool, dict[str, Any]]:
        body = incident.model_dump(mode="json", by_alias=True)
        aggregation_scope = derive_incident_scope(incident)
        key = (
            incident.source.system,
            incident.source.environment,
            aggregation_scope.kind.value,
            aggregation_scope.scope_id,
            incident.fingerprint,
        )
        with self._lock:
            existing_event = self._incident_events.get(incident.incident_id)
            if existing_event:
                if existing_event[0] != body_hash:
                    raise DuplicateBodyConflict("incidentId already exists with different content")
                return False, dict(self._incidents[key])
            self._incident_events[incident.incident_id] = (body_hash, body)
            self._incident_order.append(incident.incident_id)
            current = self._incidents.get(key)
            snapshot = _project_incident(current, incident)
            self._incidents[key] = snapshot
            return True, dict(snapshot)

    def get_incident(
        self,
        source_system: str,
        environment: str,
        scope_kind: str,
        scope_id: str,
        fingerprint: str,
    ) -> dict[str, Any] | None:
        with self._lock:
            item = self._incidents.get(
                (source_system, environment, scope_kind, scope_id, fingerprint)
            )
            return dict(item) if item else None

    def list_incidents(self, query: IncidentQuery) -> tuple[list[dict[str, Any]], int]:
        with self._lock:
            rows = [dict(item) for item in self._incidents.values()]
        rows = [row for row in rows if _matches_incident_query(row, query)]
        rows.sort(
            key=lambda row: row.get("lastSeenAt") or datetime.min.replace(tzinfo=timezone.utc),
            reverse=True,
        )
        total = len(rows)
        start = (query.page - 1) * query.page_size
        return rows[start : start + query.page_size], total

    def list_incident_events(
        self,
        source_system: str,
        environment: str,
        scope_kind: str,
        scope_id: str,
        fingerprint: str,
        limit: int = 100,
    ) -> list[dict[str, Any]]:
        with self._lock:
            rows = [self._incident_events[item][1] for item in self._incident_order]
        selected = [
            dict(item)
            for item in rows
            if item["source"]["system"] == source_system
            and item["source"]["environment"] == environment
            and derive_incident_scope_from_envelope(item).kind.value == scope_kind
            and derive_incident_scope_from_envelope(item).scope_id == scope_id
            and item["fingerprint"] == fingerprint
        ]
        selected.sort(key=lambda item: item["occurredAt"])
        return selected[-limit:]

    def save_incident_analysis(self, analysis: dict[str, Any]) -> None:
        with self._lock:
            if any(item["analysisId"] == analysis["analysisId"] for item in self._incident_analyses):
                return
            self._incident_analyses.append(dict(analysis))

    def list_recent_incident_analyses(self, limit: int = 200) -> list[dict[str, Any]]:
        bounded = max(1, min(2_000, int(limit)))
        with self._lock:
            return [dict(item) for item in self._incident_analyses[-bounded:]]

    def list_incident_analyses(
        self,
        source_system: str,
        environment: str,
        scope_kind: str,
        scope_id: str,
        fingerprint: str,
    ) -> list[dict[str, Any]]:
        with self._lock:
            return [
                dict(item)
                for item in self._incident_analyses
                if item["sourceSystem"] == source_system
                and item["environment"] == environment
                and item.get("scopeKind") == scope_kind
                and item.get("scopeId") == scope_id
                and item["fingerprint"] == fingerprint
            ]

    def mark_incident_analyzed(
        self,
        source_system: str,
        environment: str,
        scope_kind: str,
        scope_id: str,
        fingerprint: str,
        analyzed_at: datetime,
    ) -> None:
        with self._lock:
            item = self._incidents.get(
                (source_system, environment, scope_kind, scope_id, fingerprint)
            )
            if item:
                item["lastAnalyzedAt"] = analyzed_at

    def close(self) -> None:
        return None


class MySqlConnectionPool:
    def __init__(self, settings: Settings, pool_size: int = 12) -> None:
        self._settings = settings
        self._pool_size = max(2, pool_size)
        self._available: queue.LifoQueue[Connection] = queue.LifoQueue(self._pool_size)
        self._created = 0
        self._lock = threading.Lock()
        self._closed = False

    def _create(self) -> Connection:
        return pymysql.connect(
            host=self._settings.mysql_host,
            port=self._settings.mysql_port,
            user=self._settings.mysql_user,
            password=self._settings.mysql_password,
            database=self._settings.mysql_database,
            charset="utf8mb4",
            cursorclass=pymysql.cursors.DictCursor,
            autocommit=False,
            connect_timeout=self._settings.mysql_connect_timeout_seconds,
            read_timeout=15,
            write_timeout=15,
        )

    @contextmanager
    def acquire(self) -> Iterator[Connection]:
        if self._closed:
            raise RuntimeError("Run Observer database pool is closed")
        connection: Connection | None = None
        try:
            try:
                connection = self._available.get_nowait()
            except queue.Empty:
                with self._lock:
                    if self._created < self._pool_size:
                        connection = self._create()
                        self._created += 1
                if connection is None:
                    connection = self._available.get(timeout=10)
            connection.ping(reconnect=True)
            yield connection
        except Exception:
            if connection is not None:
                try:
                    connection.close()
                finally:
                    with self._lock:
                        self._created = max(0, self._created - 1)
                connection = None
            raise
        finally:
            if connection is not None and not self._closed:
                try:
                    connection.rollback()
                    self._available.put_nowait(connection)
                except Exception:
                    try:
                        connection.close()
                    finally:
                        with self._lock:
                            self._created = max(0, self._created - 1)

    def close(self) -> None:
        self._closed = True
        while True:
            try:
                connection = self._available.get_nowait()
            except queue.Empty:
                break
            try:
                connection.close()
            finally:
                with self._lock:
                    self._created = max(0, self._created - 1)


class MySqlEventStore:
    def __init__(self, settings: Settings, *, pool_size: int = 12) -> None:
        self._settings = settings
        self._pool = MySqlConnectionPool(settings, pool_size=pool_size)

    def initialize(self) -> None:
        if not self._settings.initialize_schema:
            return
        migration_directory = Path(__file__).resolve().parents[1] / "migrations"
        for migration in sorted(migration_directory.glob("*.sql")):
            statements = [
                part.strip()
                for part in migration.read_text(encoding="utf-8").split(";")
                if part.strip()
            ]
            with self._pool.acquire() as connection:
                with connection.cursor() as cursor:
                    for statement in statements:
                        cursor.execute(statement)
                connection.commit()

    def append_event(
        self, event: RunEvent, body_hash: str, identity: CanonicalRunIdentity
    ) -> bool:
        body = event.model_dump_json(by_alias=True)
        occurred_at = _mysql_datetime(event.occurred_at)
        try:
            with self._pool.acquire() as connection:
                with connection.cursor() as cursor:
                    cursor.execute("SELECT body_sha256 FROM run_observer_events WHERE event_id=%s", (event.event_id,))
                    existing = cursor.fetchone()
                    if existing:
                        if existing["body_sha256"] != body_hash:
                            raise DuplicateBodyConflict("eventId already exists with different content")
                        return False
                    cursor.execute(
                        """
                        INSERT INTO run_observer_events
                        (event_id, body_sha256, source_system, environment_name, instance_id,
                         scope_kind, scope_id, canonical_run_key, run_id,
                         attempt_id, module_id, event_type, sequence_no, occurred_at, envelope_json)
                        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                        """,
                        (
                            event.event_id,
                            body_hash,
                            event.source.system,
                            event.source.environment,
                            event.source.instance_id,
                            identity.scope_kind.value,
                            identity.scope_id,
                            identity.canonical_run_key,
                            event.run.run_id,
                            event.run.attempt_id,
                            event.run.module_id,
                            event.type.value,
                            event.sequence,
                            occurred_at,
                            body,
                        ),
                    )
                connection.commit()
        except pymysql.err.IntegrityError:
            # Another replica can win between SELECT and INSERT. Re-read the
            # globally unique event ID and preserve the idempotency contract.
            with self._pool.acquire() as connection:
                with connection.cursor() as cursor:
                    cursor.execute(
                        "SELECT body_sha256 FROM run_observer_events WHERE event_id=%s",
                        (event.event_id,),
                    )
                    existing = cursor.fetchone()
            if not existing:
                raise
            if existing["body_sha256"] != body_hash:
                raise DuplicateBodyConflict("eventId already exists with different content")
            return False
        return True

    def get_run(self, source_system: str, environment: str, run_id: str) -> dict[str, Any] | None:
        matches = self.find_runs(source_system, environment, run_id)
        if len(matches) > 1:
            raise AmbiguousRunReference(
                "Legacy run reference is ambiguous; use canonicalRunKey"
            )
        return matches[0] if matches else None

    def get_run_by_key(self, canonical_run_key: str) -> dict[str, Any] | None:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT * FROM run_observer_runs
                    WHERE canonical_run_key=COALESCE(
                      (SELECT new_key FROM run_observer_run_key_aliases WHERE old_key=%s),
                      %s
                    )
                    """,
                    (canonical_run_key, canonical_run_key),
                )
                row = cursor.fetchone()
        return _run_row(row) if row else None

    def find_runs(
        self, source_system: str, environment: str, run_id: str
    ) -> list[dict[str, Any]]:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT * FROM run_observer_runs
                    WHERE source_system=%s AND environment_name=%s AND run_id=%s
                    ORDER BY id ASC LIMIT 2
                    """,
                    (source_system, environment, run_id),
                )
                rows = cursor.fetchall()
        return [_run_row(row) for row in rows]

    def save_run(self, snapshot: dict[str, Any]) -> None:
        identity = run_identity_from_snapshot(snapshot)
        values = (
            identity.canonical_run_key, identity.scope_kind.value, identity.scope_id,
            snapshot["sourceSystem"], snapshot["environment"], snapshot["instanceId"],
            snapshot.get("sourceVersion", ""),
            snapshot["runId"], snapshot["attemptId"], snapshot["moduleId"], snapshot.get("batchId", ""),
            snapshot.get("tenantId", ""), snapshot.get("organizationId", ""), snapshot.get("ownerUserId", ""),
            snapshot.get("ownerName", ""), snapshot.get("deviceId", ""), snapshot.get("workspaceId", ""),
            snapshot["status"], int(snapshot.get("sequence") or 0),
            snapshot.get("progressPercent"), snapshot.get("currentStepId", ""), snapshot.get("currentStepName", ""),
            snapshot.get("message", ""), snapshot.get("errorFingerprint", ""),
            snapshot.get("outcomeCategory", "running"), snapshot.get("completionReason", ""),
            snapshot.get("failureDomain", "none"), snapshot.get("initiator", "unknown"),
            snapshot.get("analysisPolicy", "skip"), snapshot.get("analysisReason", "run_in_progress"),
            snapshot.get("completedCount"), snapshot.get("missingCount"), snapshot.get("totalCount"),
            "pending" if snapshot.get("outcomeCategory") == "business_incomplete" else "not_applicable",
            _mysql_datetime(snapshot.get("startedAt")), _mysql_datetime(snapshot.get("finishedAt")),
            _mysql_datetime(snapshot.get("lastHeartbeatAt")), _mysql_datetime(snapshot["lastEventAt"]),
        )
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    INSERT INTO run_observer_runs
                    (canonical_run_key, scope_kind, scope_id,
                     source_system, environment_name, instance_id, source_version,
                     run_id, attempt_id, module_id, batch_id,
                     tenant_id, organization_id, owner_user_id, owner_name, device_id, workspace_id,
                     status, sequence_no, progress_percent,
                     current_step_id, current_step_name, message, error_fingerprint,
                     outcome_category, completion_reason, failure_domain, run_initiator,
                     analysis_policy, analysis_reason, completed_count, missing_count, total_count,
                     business_status,
                     started_at, finished_at,
                     last_heartbeat_at, last_event_at)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                    ON DUPLICATE KEY UPDATE
                      instance_id=IF(VALUES(sequence_no)>=sequence_no,VALUES(instance_id),instance_id),
                      source_version=IF(
                        VALUES(sequence_no)>=sequence_no AND VALUES(source_version)<>'',
                        VALUES(source_version),source_version
                      ),
                      attempt_id=IF(VALUES(sequence_no)>=sequence_no,VALUES(attempt_id),attempt_id),
                      module_id=IF(VALUES(sequence_no)>=sequence_no,VALUES(module_id),module_id),
                      batch_id=IF(VALUES(sequence_no)>=sequence_no,VALUES(batch_id),batch_id),
                      tenant_id=IF(VALUES(sequence_no)>=sequence_no,VALUES(tenant_id),tenant_id),
                      organization_id=IF(VALUES(sequence_no)>=sequence_no,VALUES(organization_id),organization_id),
                      owner_user_id=IF(VALUES(sequence_no)>=sequence_no,VALUES(owner_user_id),owner_user_id),
                      owner_name=IF(VALUES(sequence_no)>=sequence_no,VALUES(owner_name),owner_name),
                      device_id=IF(VALUES(sequence_no)>=sequence_no,VALUES(device_id),device_id),
                      workspace_id=IF(VALUES(sequence_no)>=sequence_no,VALUES(workspace_id),workspace_id),
                      status=IF(VALUES(sequence_no)>=sequence_no,VALUES(status),status),
                      progress_percent=IF(VALUES(sequence_no)>=sequence_no,VALUES(progress_percent),progress_percent),
                      current_step_id=IF(VALUES(sequence_no)>=sequence_no,VALUES(current_step_id),current_step_id),
                      current_step_name=IF(VALUES(sequence_no)>=sequence_no,VALUES(current_step_name),current_step_name),
                      message=IF(VALUES(sequence_no)>=sequence_no,VALUES(message),message),
                      error_fingerprint=IF(VALUES(sequence_no)>=sequence_no,VALUES(error_fingerprint),error_fingerprint),
                      outcome_category=IF(VALUES(sequence_no)>=sequence_no,VALUES(outcome_category),outcome_category),
                      completion_reason=IF(VALUES(sequence_no)>=sequence_no,VALUES(completion_reason),completion_reason),
                      failure_domain=IF(VALUES(sequence_no)>=sequence_no,VALUES(failure_domain),failure_domain),
                      run_initiator=IF(VALUES(sequence_no)>=sequence_no,VALUES(run_initiator),run_initiator),
                      analysis_policy=IF(VALUES(sequence_no)>=sequence_no,VALUES(analysis_policy),analysis_policy),
                      analysis_reason=IF(VALUES(sequence_no)>=sequence_no,VALUES(analysis_reason),analysis_reason),
                      completed_count=IF(VALUES(sequence_no)>=sequence_no,VALUES(completed_count),completed_count),
                      missing_count=IF(VALUES(sequence_no)>=sequence_no,VALUES(missing_count),missing_count),
                      total_count=IF(VALUES(sequence_no)>=sequence_no,VALUES(total_count),total_count),
                      business_status=IF(
                        VALUES(sequence_no)>=sequence_no
                        AND VALUES(outcome_category)='business_incomplete'
                        AND business_status='not_applicable',
                        'pending',business_status
                      ),
                      started_at=IF(VALUES(sequence_no)>=sequence_no,VALUES(started_at),started_at),
                      finished_at=IF(VALUES(sequence_no)>=sequence_no,VALUES(finished_at),finished_at),
                      last_heartbeat_at=IF(VALUES(last_heartbeat_at) IS NULL,last_heartbeat_at,GREATEST(COALESCE(last_heartbeat_at,VALUES(last_heartbeat_at)),VALUES(last_heartbeat_at))),
                      last_event_at=GREATEST(last_event_at,VALUES(last_event_at)),
                      sequence_no=GREATEST(sequence_no,VALUES(sequence_no))
                    """,
                    values,
                )
            connection.commit()

    def list_runs(self, query: RunQuery) -> tuple[list[dict[str, Any]], int]:
        where, params = _run_query_sql(query)
        offset = (query.page - 1) * query.page_size
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(f"SELECT COUNT(*) AS total FROM run_observer_runs {where}", params)
                total = int(cursor.fetchone()["total"])
                cursor.execute(
                    f"SELECT * FROM run_observer_runs {where} ORDER BY last_event_at DESC, id DESC LIMIT %s OFFSET %s",
                    (*params, query.page_size, offset),
                )
                rows = cursor.fetchall()
        return [_run_row(row) for row in rows], total

    def update_business_follow_up(
        self,
        canonical_run_key: str,
        expected_status: str,
        status: str,
        actor_id: str,
        actor_name: str,
        note: str,
        updated_at: datetime,
    ) -> dict[str, Any] | None:
        updated = _mysql_datetime(updated_at)
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT * FROM run_observer_runs
                    WHERE canonical_run_key=COALESCE(
                      (SELECT new_key FROM run_observer_run_key_aliases WHERE old_key=%s),
                      %s
                    )
                    FOR UPDATE
                    """,
                    (canonical_run_key, canonical_run_key),
                )
                row = cursor.fetchone()
                if (
                    not row
                    or row.get("outcome_category") != "business_incomplete"
                    or (row.get("business_status") or "not_applicable") != expected_status
                ):
                    connection.commit()
                    return None
                resolved_key = str(row["canonical_run_key"])
                cursor.execute(
                    """
                    UPDATE run_observer_runs
                    SET business_status=%s, business_note=%s,
                        business_reviewed_by=%s, business_reviewed_by_name=%s,
                        business_reviewed_at=%s
                    WHERE canonical_run_key=%s
                    """,
                    (status, note, actor_id, actor_name, updated, resolved_key),
                )
                cursor.execute(
                    """
                    INSERT INTO run_observer_business_follow_up_events
                    (event_id, canonical_run_key, from_status, to_status,
                     actor_id, actor_name, note, created_at)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s)
                    """,
                    (
                        uuid4().hex, resolved_key, expected_status, status,
                        actor_id, actor_name, note, updated,
                    ),
                )
                cursor.execute(
                    "SELECT * FROM run_observer_runs WHERE canonical_run_key=%s",
                    (resolved_key,),
                )
                updated_row = cursor.fetchone()
            connection.commit()
        return _run_row(updated_row) if updated_row else None

    def list_business_follow_up_events(self, canonical_run_key: str) -> list[dict[str, Any]]:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT event_id, canonical_run_key, from_status, to_status,
                           actor_id, actor_name, note, created_at
                    FROM run_observer_business_follow_up_events
                    WHERE canonical_run_key=COALESCE(
                      (SELECT new_key FROM run_observer_run_key_aliases WHERE old_key=%s),
                      %s
                    )
                    ORDER BY created_at ASC, id ASC
                    """,
                    (canonical_run_key, canonical_run_key),
                )
                rows = cursor.fetchall()
        return [
            {
                "eventId": row["event_id"],
                "canonicalRunKey": row["canonical_run_key"],
                "fromStatus": row["from_status"],
                "toStatus": row["to_status"],
                "actorId": row.get("actor_id") or "",
                "actorName": row.get("actor_name") or "",
                "note": row.get("note") or "",
                "createdAt": _utc_datetime(row.get("created_at")),
            }
            for row in rows
        ]

    def list_events(self, source_system: str, environment: str, run_id: str, limit: int = 500) -> list[dict[str, Any]]:
        snapshot = self.get_run(source_system, environment, run_id)
        return self.list_events_by_key(snapshot["canonicalRunKey"], limit) if snapshot else []

    def list_events_by_key(
        self, canonical_run_key: str, limit: int = 500
    ) -> list[dict[str, Any]]:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT envelope_json, ingested_at
                    FROM (
                      SELECT id, sequence_no, envelope_json, ingested_at
                      FROM run_observer_events
                      WHERE canonical_run_key=%s
                      ORDER BY sequence_no DESC, id DESC LIMIT %s
                    ) AS recent_events
                    ORDER BY sequence_no ASC, id ASC
                    """,
                    (canonical_run_key, limit),
                )
                rows = cursor.fetchall()
        result = []
        for row in rows:
            body = _load_json(row["envelope_json"])
            body["ingestedAt"] = _utc_datetime(row["ingested_at"])
            result.append(body)
        return result

    def save_diagnostic_bundle(
        self,
        bundle: DiagnosticBundle,
        body_hash: str,
        retention_days: int,
        identity: CanonicalRunIdentity,
    ) -> bool:
        body = bundle.model_dump_json(by_alias=True)
        expires = datetime.now(timezone.utc) + timedelta(days=retention_days)
        try:
            with self._pool.acquire() as connection:
                with connection.cursor() as cursor:
                    cursor.execute("SELECT body_sha256 FROM run_observer_diagnostic_bundles WHERE bundle_id=%s", (bundle.bundle_id,))
                    existing = cursor.fetchone()
                    if existing:
                        if existing["body_sha256"] != body_hash:
                            raise DuplicateBodyConflict("bundleId already exists with different content")
                        return False
                    cursor.execute(
                        """
                        INSERT INTO run_observer_diagnostic_bundles
                        (bundle_id, body_sha256, source_system, environment_name, instance_id,
                         scope_kind, scope_id, canonical_run_key, run_id, attempt_id,
                         trigger_name, captured_at, expires_at, bundle_json)
                        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                        """,
                        (
                            bundle.bundle_id, body_hash, bundle.source.system, bundle.source.environment,
                            bundle.source.instance_id, identity.scope_kind.value, identity.scope_id,
                            identity.canonical_run_key, bundle.run.run_id, bundle.run.attempt_id, bundle.trigger,
                            _mysql_datetime(bundle.captured_at), _mysql_datetime(expires), body,
                        ),
                    )
                connection.commit()
        except pymysql.err.IntegrityError:
            with self._pool.acquire() as connection:
                with connection.cursor() as cursor:
                    cursor.execute(
                        "SELECT body_sha256 FROM run_observer_diagnostic_bundles WHERE bundle_id=%s",
                        (bundle.bundle_id,),
                    )
                    existing = cursor.fetchone()
            if not existing:
                raise
            if existing["body_sha256"] != body_hash:
                raise DuplicateBodyConflict("bundleId already exists with different content")
            return False
        return True

    def list_diagnostic_bundles(self, source_system: str, environment: str, run_id: str) -> list[dict[str, Any]]:
        snapshot = self.get_run(source_system, environment, run_id)
        return (
            self.list_diagnostic_bundles_by_key(snapshot["canonicalRunKey"])
            if snapshot
            else []
        )

    def list_diagnostic_bundles_by_key(
        self, canonical_run_key: str
    ) -> list[dict[str, Any]]:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT bundle_json FROM run_observer_diagnostic_bundles
                    WHERE canonical_run_key=%s AND expires_at>=UTC_TIMESTAMP(6)
                    ORDER BY captured_at ASC, id ASC
                    """,
                    (canonical_run_key,),
                )
                rows = cursor.fetchall()
        return [_load_json(row["bundle_json"]) for row in rows]

    def save_analysis(self, analysis: dict[str, Any]) -> None:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    INSERT IGNORE INTO run_observer_analyses
                    (analysis_id, canonical_run_key, scope_kind, scope_id,
                     source_system, environment_name, run_id, attempt_id, provider, severity,
                     fingerprint, summary, analysis_json)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                    """,
                    (
                        analysis["analysisId"], analysis["canonicalRunKey"], analysis["scopeKind"],
                        analysis["scopeId"], analysis["sourceSystem"], analysis["environment"],
                        analysis["runId"], analysis["attemptId"], analysis["provider"], analysis["severity"],
                        analysis["fingerprint"], analysis["summary"], json.dumps(analysis, ensure_ascii=False),
                    ),
                )
            connection.commit()

    def list_recent_analyses(self, limit: int = 200) -> list[dict[str, Any]]:
        bounded = max(1, min(2_000, int(limit)))
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """SELECT analysis_json FROM run_observer_analyses
                    ORDER BY created_at DESC, id DESC LIMIT %s""",
                    (bounded,),
                )
                rows = cursor.fetchall()
        return [_load_json(row["analysis_json"]) for row in reversed(rows)]

    def list_analyses(self, source_system: str, environment: str, run_id: str) -> list[dict[str, Any]]:
        snapshot = self.get_run(source_system, environment, run_id)
        return self.list_analyses_by_key(snapshot["canonicalRunKey"]) if snapshot else []

    def list_analyses_by_key(self, canonical_run_key: str) -> list[dict[str, Any]]:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT analysis_json FROM run_observer_analyses
                    WHERE canonical_run_key=%s
                    ORDER BY created_at DESC, id DESC LIMIT 20
                    """,
                    (canonical_run_key,),
                )
                rows = cursor.fetchall()
        # Query the newest bounded window efficiently, then expose the same
        # chronological order as MemoryEventStore and the analyzer contract.
        return [_load_json(row["analysis_json"]) for row in reversed(rows)]

    def summarize_runs(self, start_utc: datetime, end_utc: datetime, source_system: str = "", tenant_id: str = "") -> dict[str, Any]:
        conditions = ["started_at >= %s", "started_at < %s"]
        params: list[Any] = [_mysql_datetime(start_utc), _mysql_datetime(end_utc)]
        if source_system:
            conditions.append("source_system=%s")
            params.append(source_system)
        if tenant_id:
            conditions.append("tenant_id=%s")
            params.append(tenant_id)
        where = " AND ".join(conditions)
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(f"SELECT * FROM run_observer_runs WHERE {where}", params)
                rows = cursor.fetchall()
        selected = [_run_row(row) for row in rows]
        metrics = _summarize(selected)
        metrics["hourly"] = _summarize_hourly_runs(selected, start_utc, end_utc)
        return metrics

    def summarize_incidents(self, start_utc: datetime, end_utc: datetime, source_system: str = "", tenant_id: str = "") -> dict[str, Any]:
        conditions = ["last_seen_at >= %s", "last_seen_at < %s"]
        params: list[Any] = [_mysql_datetime(start_utc), _mysql_datetime(end_utc)]
        if source_system:
            conditions.append("source_system=%s")
            params.append(source_system)
        if tenant_id:
            conditions.append("tenant_id=%s")
            params.append(tenant_id)
        where = " AND ".join(conditions)
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    f"SELECT last_seen_at FROM run_observer_incidents WHERE {where}",
                    params,
                )
                rows = cursor.fetchall()
        selected = [{"lastSeenAt": _utc_datetime(row.get("last_seen_at"))} for row in rows]
        return {
            "total": len(selected),
            "hourly": _summarize_hourly_incidents(selected, start_utc, end_utc),
        }

    def save_daily_summary(self, summary_date: date, timezone_name: str, source_system: str, tenant_id: str, summary: dict[str, Any]) -> None:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    INSERT INTO run_observer_daily_summaries
                    (summary_date, timezone_name, source_system, tenant_id, summary_json)
                    VALUES (%s,%s,%s,%s,%s)
                    ON DUPLICATE KEY UPDATE summary_json=VALUES(summary_json), generated_at=CURRENT_TIMESTAMP(6)
                    """,
                    (summary_date, timezone_name, source_system, tenant_id, json.dumps(summary, ensure_ascii=False)),
                )
            connection.commit()

    def get_daily_summary(self, summary_date: date, timezone_name: str, source_system: str, tenant_id: str) -> dict[str, Any] | None:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT summary_json FROM run_observer_daily_summaries
                    WHERE summary_date=%s AND timezone_name=%s AND source_system=%s AND tenant_id=%s
                    """,
                    (summary_date, timezone_name, source_system, tenant_id),
                )
                row = cursor.fetchone()
        return _load_json(row["summary_json"]) if row else None

    def purge_expired_diagnostics(self, now_utc: datetime) -> int:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    "DELETE FROM run_observer_diagnostic_bundles WHERE expires_at < %s LIMIT 1000",
                    (_mysql_datetime(now_utc),),
                )
                deleted = int(cursor.rowcount)
            connection.commit()
        return deleted

    def append_incident(self, incident: Incident, body_hash: str) -> tuple[bool, dict[str, Any]]:
        body = incident.model_dump_json(by_alias=True)
        snapshot_json = json.dumps(_project_incident(None, incident), ensure_ascii=False, default=str)
        occurred_at = _mysql_datetime(incident.occurred_at)
        scope = incident.scope
        aggregation_scope = derive_incident_scope(incident)
        run_ref = incident.run_ref
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    INSERT IGNORE INTO run_observer_incident_events
                    (incident_id, body_sha256, source_system, environment_name, instance_id,
                     scope_kind, scope_id, fingerprint, component_name, incident_kind, severity,
                     occurred_at, envelope_json)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                    """,
                    (
                        incident.incident_id,
                        body_hash,
                        incident.source.system,
                        incident.source.environment,
                        incident.source.instance_id,
                        aggregation_scope.kind.value,
                        aggregation_scope.scope_id,
                        incident.fingerprint,
                        incident.component,
                        incident.kind,
                        incident.severity.value,
                        occurred_at,
                        body,
                    ),
                )
                if int(cursor.rowcount) == 0:
                    cursor.execute(
                        "SELECT body_sha256 FROM run_observer_incident_events WHERE incident_id=%s",
                        (incident.incident_id,),
                    )
                    existing = cursor.fetchone()
                    if not existing or existing["body_sha256"] != body_hash:
                        raise DuplicateBodyConflict(
                            "incidentId already exists with different content"
                        )
                    cursor.execute(
                        """
                        SELECT * FROM run_observer_incidents
                        WHERE source_system=%s AND environment_name=%s
                          AND scope_kind=%s AND scope_id=%s AND fingerprint=%s
                        """,
                        (
                            incident.source.system,
                            incident.source.environment,
                            aggregation_scope.kind.value,
                            aggregation_scope.scope_id,
                            incident.fingerprint,
                        ),
                    )
                    row = cursor.fetchone()
                    return False, _incident_row(row)
                cursor.execute(
                    """
                    INSERT INTO run_observer_incidents
                    (source_system, environment_name, scope_kind, scope_id, fingerprint,
                     latest_incident_id, instance_id,
                     tenant_id, organization_id, owner_user_id, owner_name, component_name,
                     incident_kind, severity, message, run_id, module_id, attempt_id,
                     occurrence_count, first_seen_at, last_seen_at, snapshot_json)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,1,%s,%s,%s)
                    ON DUPLICATE KEY UPDATE
                      latest_incident_id=IF(VALUES(last_seen_at)>=last_seen_at,VALUES(latest_incident_id),latest_incident_id),
                      instance_id=IF(VALUES(last_seen_at)>=last_seen_at,VALUES(instance_id),instance_id),
                      tenant_id=IF(VALUES(last_seen_at)>=last_seen_at,VALUES(tenant_id),tenant_id),
                      organization_id=IF(VALUES(last_seen_at)>=last_seen_at,VALUES(organization_id),organization_id),
                      owner_user_id=IF(VALUES(last_seen_at)>=last_seen_at,VALUES(owner_user_id),owner_user_id),
                      owner_name=IF(VALUES(last_seen_at)>=last_seen_at,VALUES(owner_name),owner_name),
                      component_name=IF(VALUES(last_seen_at)>=last_seen_at,VALUES(component_name),component_name),
                      incident_kind=IF(VALUES(last_seen_at)>=last_seen_at,VALUES(incident_kind),incident_kind),
                      severity=IF(
                        FIELD(VALUES(severity),'info','warning','error','fatal') >
                        FIELD(severity,'info','warning','error','fatal'), VALUES(severity), severity
                      ),
                      message=IF(VALUES(last_seen_at)>=last_seen_at,VALUES(message),message),
                      run_id=IF(VALUES(last_seen_at)>=last_seen_at,VALUES(run_id),run_id),
                      module_id=IF(VALUES(last_seen_at)>=last_seen_at,VALUES(module_id),module_id),
                      attempt_id=IF(VALUES(last_seen_at)>=last_seen_at,VALUES(attempt_id),attempt_id),
                      occurrence_count=occurrence_count+1,
                      first_seen_at=LEAST(first_seen_at,VALUES(first_seen_at)),
                      snapshot_json=IF(VALUES(last_seen_at)>=last_seen_at,VALUES(snapshot_json),snapshot_json),
                      last_seen_at=GREATEST(last_seen_at,VALUES(last_seen_at))
                    """,
                    (
                        incident.source.system,
                        incident.source.environment,
                        aggregation_scope.kind.value,
                        aggregation_scope.scope_id,
                        incident.fingerprint,
                        incident.incident_id,
                        incident.source.instance_id,
                        scope.tenant_id,
                        scope.organization_id,
                        scope.owner_user_id,
                        scope.owner_name,
                        incident.component,
                        incident.kind,
                        incident.severity.value,
                        incident.message,
                        run_ref.run_id if run_ref else "",
                        run_ref.module_id if run_ref else "",
                        run_ref.attempt_id if run_ref else "",
                        occurred_at,
                        occurred_at,
                        snapshot_json,
                    ),
                )
                cursor.execute(
                    """
                    SELECT * FROM run_observer_incidents
                    WHERE source_system=%s AND environment_name=%s
                      AND scope_kind=%s AND scope_id=%s AND fingerprint=%s
                    """,
                    (
                        incident.source.system,
                        incident.source.environment,
                        aggregation_scope.kind.value,
                        aggregation_scope.scope_id,
                        incident.fingerprint,
                    ),
                )
                row = cursor.fetchone()
            connection.commit()
        return True, _incident_row(row)

    def get_incident(
        self,
        source_system: str,
        environment: str,
        scope_kind: str,
        scope_id: str,
        fingerprint: str,
    ) -> dict[str, Any] | None:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT * FROM run_observer_incidents
                    WHERE source_system=%s AND environment_name=%s
                      AND scope_kind=%s AND scope_id=%s AND fingerprint=%s
                    """,
                    (source_system, environment, scope_kind, scope_id, fingerprint),
                )
                row = cursor.fetchone()
        return _incident_row(row) if row else None

    def list_incidents(self, query: IncidentQuery) -> tuple[list[dict[str, Any]], int]:
        where, params = _incident_query_sql(query)
        offset = (query.page - 1) * query.page_size
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(f"SELECT COUNT(*) AS total FROM run_observer_incidents {where}", params)
                total = int(cursor.fetchone()["total"])
                cursor.execute(
                    f"""
                    SELECT * FROM run_observer_incidents {where}
                    ORDER BY last_seen_at DESC, id DESC LIMIT %s OFFSET %s
                    """,
                    (*params, query.page_size, offset),
                )
                rows = cursor.fetchall()
        return [_incident_row(row) for row in rows], total

    def list_incident_events(
        self,
        source_system: str,
        environment: str,
        scope_kind: str,
        scope_id: str,
        fingerprint: str,
        limit: int = 100,
    ) -> list[dict[str, Any]]:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT envelope_json, ingested_at FROM run_observer_incident_events
                    WHERE source_system=%s AND environment_name=%s
                      AND scope_kind=%s AND scope_id=%s AND fingerprint=%s
                    ORDER BY occurred_at DESC, id DESC LIMIT %s
                    """,
                    (source_system, environment, scope_kind, scope_id, fingerprint, limit),
                )
                rows = cursor.fetchall()
        result: list[dict[str, Any]] = []
        for row in reversed(rows):
            item = _load_json(row["envelope_json"])
            item["ingestedAt"] = _utc_datetime(row["ingested_at"])
            result.append(item)
        return result

    def save_incident_analysis(self, analysis: dict[str, Any]) -> None:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    INSERT IGNORE INTO run_observer_incident_analyses
                    (analysis_id, source_system, environment_name, scope_kind, scope_id,
                     fingerprint, provider,
                     severity, summary, analysis_json)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                    """,
                    (
                        analysis["analysisId"],
                        analysis["sourceSystem"],
                        analysis["environment"],
                        analysis["scopeKind"],
                        analysis["scopeId"],
                        analysis["fingerprint"],
                        analysis["provider"],
                        analysis["severity"],
                        analysis["summary"],
                        json.dumps(analysis, ensure_ascii=False),
                    ),
                )
            connection.commit()

    def list_recent_incident_analyses(self, limit: int = 200) -> list[dict[str, Any]]:
        bounded = max(1, min(2_000, int(limit)))
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """SELECT analysis_json FROM run_observer_incident_analyses
                    ORDER BY created_at DESC, id DESC LIMIT %s""",
                    (bounded,),
                )
                rows = cursor.fetchall()
        return [_load_json(row["analysis_json"]) for row in reversed(rows)]

    def list_incident_analyses(
        self,
        source_system: str,
        environment: str,
        scope_kind: str,
        scope_id: str,
        fingerprint: str,
    ) -> list[dict[str, Any]]:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT analysis_json FROM run_observer_incident_analyses
                    WHERE source_system=%s AND environment_name=%s
                      AND scope_kind=%s AND scope_id=%s AND fingerprint=%s
                    ORDER BY created_at DESC, id DESC LIMIT 20
                    """,
                    (source_system, environment, scope_kind, scope_id, fingerprint),
                )
                rows = cursor.fetchall()
        return [_load_json(row["analysis_json"]) for row in rows]

    def mark_incident_analyzed(
        self,
        source_system: str,
        environment: str,
        scope_kind: str,
        scope_id: str,
        fingerprint: str,
        analyzed_at: datetime,
    ) -> None:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    UPDATE run_observer_incidents SET last_analyzed_at=%s
                    WHERE source_system=%s AND environment_name=%s
                      AND scope_kind=%s AND scope_id=%s AND fingerprint=%s
                    """,
                    (
                        _mysql_datetime(analyzed_at),
                        source_system,
                        environment,
                        scope_kind,
                        scope_id,
                        fingerprint,
                    ),
                )
            connection.commit()

    def close(self) -> None:
        self._pool.close()


_INCIDENT_SEVERITY_RANK = {"info": 0, "warning": 1, "error": 2, "fatal": 3}


def _project_incident(current: dict[str, Any] | None, incident: Incident) -> dict[str, Any]:
    body = incident.model_dump(mode="json", by_alias=True)
    outcome = classify_incident_outcome(body).snapshot_fields()
    aggregation_scope = derive_incident_scope(incident)
    run_ref = body.get("runRef") or {}
    scope = body.get("scope") or {}
    previous_count = int((current or {}).get("occurrenceCount") or 0)
    previous_first = (current or {}).get("firstSeenAt")
    previous_last = (current or {}).get("lastSeenAt")
    latest_is_new = not isinstance(previous_last, datetime) or incident.occurred_at >= previous_last
    current_severity = str((current or {}).get("severity") or "info")
    severity = max(
        (current_severity, incident.severity.value),
        key=lambda value: _INCIDENT_SEVERITY_RANK.get(value, 0),
    )
    latest = body if latest_is_new else dict((current or {}).get("latest") or {})
    return {
        "sourceSystem": incident.source.system,
        "environment": incident.source.environment,
        "scopeKind": aggregation_scope.kind.value,
        "scopeId": aggregation_scope.scope_id,
        "fingerprint": incident.fingerprint,
        "status": str((current or {}).get("status") or "open"),
        "latestIncidentId": incident.incident_id if latest_is_new else (current or {}).get("latestIncidentId", ""),
        "instanceId": incident.source.instance_id if latest_is_new else (current or {}).get("instanceId", ""),
        "tenantId": scope.get("tenantId", "") if latest_is_new else (current or {}).get("tenantId", ""),
        "organizationId": scope.get("organizationId", "") if latest_is_new else (current or {}).get("organizationId", ""),
        "ownerUserId": scope.get("ownerUserId", "") if latest_is_new else (current or {}).get("ownerUserId", ""),
        "ownerName": scope.get("ownerName", "") if latest_is_new else (current or {}).get("ownerName", ""),
        "component": incident.component if latest_is_new else (current or {}).get("component", ""),
        "kind": incident.kind if latest_is_new else (current or {}).get("kind", ""),
        "severity": severity,
        "message": incident.message if latest_is_new else (current or {}).get("message", ""),
        "runId": run_ref.get("runId", "") if latest_is_new else (current or {}).get("runId", ""),
        "moduleId": run_ref.get("moduleId", "") if latest_is_new else (current or {}).get("moduleId", ""),
        "attemptId": run_ref.get("attemptId", "") if latest_is_new else (current or {}).get("attemptId", ""),
        "occurrenceCount": previous_count + 1,
        "firstSeenAt": min(previous_first, incident.occurred_at) if isinstance(previous_first, datetime) else incident.occurred_at,
        "lastSeenAt": max(previous_last, incident.occurred_at) if isinstance(previous_last, datetime) else incident.occurred_at,
        "lastAnalyzedAt": (current or {}).get("lastAnalyzedAt"),
        "latest": latest,
        "outcomeCategory": outcome["outcomeCategory"] if latest_is_new else (current or {}).get("outcomeCategory", "technical_failure"),
        "analysisPolicy": outcome["analysisPolicy"] if latest_is_new else (current or {}).get("analysisPolicy", "automatic"),
        "analysisReason": outcome["analysisReason"] if latest_is_new else (current or {}).get("analysisReason", "technical_failure"),
        "completionReason": outcome["completionReason"] if latest_is_new else (current or {}).get("completionReason", ""),
        "failureDomain": outcome["failureDomain"] if latest_is_new else (current or {}).get("failureDomain", "technical"),
        "initiator": outcome["initiator"] if latest_is_new else (current or {}).get("initiator", "unknown"),
    }


def _incident_query_sql(query: IncidentQuery) -> tuple[str, tuple[Any, ...]]:
    conditions: list[str] = []
    params: list[Any] = []
    if query.status:
        # Incident lifecycle mutation is intentionally not exposed yet, so every
        # persisted incident is open. Preserve the public filter contract now
        # without adding a misleading mutable database column.
        statuses = {value.strip() for value in query.status.split(",") if value.strip()}
        if "open" not in statuses:
            conditions.append("1=0")
    if query.severity:
        severities = [value.strip() for value in query.severity.split(",") if value.strip()]
        if severities:
            conditions.append(f"severity IN ({','.join(['%s'] * len(severities))})")
            params.extend(severities)
    for field, value in (
        ("source_system", query.source_system),
        ("environment_name", query.environment),
        ("component_name", query.component),
        ("incident_kind", query.kind),
        ("tenant_id", query.tenant_id),
        ("scope_kind", query.scope_kind),
        ("scope_id", query.scope_id),
    ):
        if value:
            conditions.append(f"{field}=%s")
            params.append(value)
    if query.keyword:
        value = f"%{query.keyword[:128]}%"
        conditions.append("(message LIKE %s OR fingerprint LIKE %s OR component_name LIKE %s OR incident_kind LIKE %s)")
        params.extend((value, value, value, value))
    if query.date_from:
        conditions.append("last_seen_at >= %s")
        params.append(_mysql_datetime(query.date_from))
    if query.date_to:
        conditions.append("last_seen_at < %s")
        params.append(_mysql_datetime(query.date_to))
    return (f"WHERE {' AND '.join(conditions)}" if conditions else "", tuple(params))


def _matches_incident_query(row: dict[str, Any], query: IncidentQuery) -> bool:
    if query.status and str(row.get("status") or "open") not in {
        value.strip() for value in query.status.split(",") if value.strip()
    }:
        return False
    if query.severity and row.get("severity") not in {
        value.strip() for value in query.severity.split(",") if value.strip()
    }:
        return False
    for key, expected in (
        ("sourceSystem", query.source_system),
        ("environment", query.environment),
        ("component", query.component),
        ("kind", query.kind),
        ("tenantId", query.tenant_id),
        ("scopeKind", query.scope_kind),
        ("scopeId", query.scope_id),
    ):
        if expected and row.get(key) != expected:
            return False
    if query.keyword:
        text = " ".join(
            str(row.get(key) or "") for key in ("message", "fingerprint", "component", "kind")
        ).lower()
        if query.keyword.lower() not in text:
            return False
    last_seen = row.get("lastSeenAt")
    if query.date_from and (not isinstance(last_seen, datetime) or last_seen < query.date_from):
        return False
    if query.date_to and (not isinstance(last_seen, datetime) or last_seen >= query.date_to):
        return False
    return True


def _incident_row(row: dict[str, Any]) -> dict[str, Any]:
    snapshot = _load_json(row.get("snapshot_json") or "{}")
    snapshot.update(
        {
            "sourceSystem": row["source_system"],
            "environment": row["environment_name"],
            "scopeKind": row["scope_kind"],
            "scopeId": row["scope_id"],
            "fingerprint": row["fingerprint"],
            "status": str(snapshot.get("status") or "open"),
            "latestIncidentId": row["latest_incident_id"],
            "instanceId": row["instance_id"],
            "tenantId": row.get("tenant_id") or "",
            "organizationId": row.get("organization_id") or "",
            "ownerUserId": row.get("owner_user_id") or "",
            "ownerName": row.get("owner_name") or "",
            "component": row["component_name"],
            "kind": row["incident_kind"],
            "severity": row["severity"],
            "message": row["message"],
            "runId": row.get("run_id") or "",
            "moduleId": row.get("module_id") or "",
            "attemptId": row.get("attempt_id") or "",
            "occurrenceCount": int(row["occurrence_count"]),
            "firstSeenAt": _utc_datetime(row["first_seen_at"]),
            "lastSeenAt": _utc_datetime(row["last_seen_at"]),
            "lastAnalyzedAt": _utc_datetime(row.get("last_analyzed_at")),
        }
    )
    return snapshot


def _run_query_sql(query: RunQuery) -> tuple[str, tuple[Any, ...]]:
    conditions: list[str] = []
    params: list[Any] = []
    if query.status:
        statuses = [value.strip() for value in query.status.split(",") if value.strip()]
        if statuses:
            conditions.append(f"status IN ({','.join(['%s'] * len(statuses))})")
            params.extend(statuses)
    if query.source_system:
        conditions.append("source_system=%s")
        params.append(query.source_system)
    if query.environment:
        conditions.append("environment_name=%s")
        params.append(query.environment)
    if query.module_id:
        conditions.append("module_id=%s")
        params.append(query.module_id)
    if query.outcome_category:
        conditions.append("outcome_category=%s")
        params.append(query.outcome_category)
    if query.business_status:
        conditions.append("business_status=%s")
        params.append(query.business_status)
    if query.tenant_id:
        conditions.append("tenant_id=%s")
        params.append(query.tenant_id)
    for field, value in (
        ("owner_user_id", query.owner_user_id),
        ("owner_name", query.owner_name),
        ("instance_id", query.instance_id),
        ("device_id", query.device_id),
        ("workspace_id", query.workspace_id),
    ):
        if value:
            conditions.append(f"{field}=%s")
            params.append(value)
    if query.canonical_run_key:
        conditions.append("canonical_run_key=%s")
        params.append(query.canonical_run_key)
    if query.scope_kind:
        conditions.append("scope_kind=%s")
        params.append(query.scope_kind)
    if query.scope_id:
        conditions.append("scope_id=%s")
        params.append(query.scope_id)
    if query.keyword:
        value = f"%{query.keyword[:128]}%"
        conditions.append(
            "(run_id LIKE %s OR module_id LIKE %s OR owner_user_id LIKE %s OR owner_name LIKE %s OR message LIKE %s)"
        )
        params.extend([value, value, value, value, value])
    if query.date_from:
        conditions.append("started_at >= %s")
        params.append(_mysql_datetime(query.date_from))
    if query.date_to:
        conditions.append("started_at < %s")
        params.append(_mysql_datetime(query.date_to))
    return (f"WHERE {' AND '.join(conditions)}" if conditions else "", tuple(params))


def _matches_query(row: dict[str, Any], query: RunQuery) -> bool:
    if query.status and row.get("status") not in {part.strip() for part in query.status.split(",") if part.strip()}:
        return False
    if query.source_system and row.get("sourceSystem") != query.source_system:
        return False
    if query.environment and row.get("environment") != query.environment:
        return False
    if query.module_id and row.get("moduleId") != query.module_id:
        return False
    if query.outcome_category and row.get("outcomeCategory") != query.outcome_category:
        return False
    if query.business_status and row.get("businessStatus") != query.business_status:
        return False
    if query.tenant_id and row.get("tenantId") != query.tenant_id:
        return False
    for key, expected in (
        ("ownerUserId", query.owner_user_id),
        ("ownerName", query.owner_name),
        ("instanceId", query.instance_id),
        ("deviceId", query.device_id),
        ("workspaceId", query.workspace_id),
    ):
        if expected and row.get(key) != expected:
            return False
    if query.canonical_run_key and row.get("canonicalRunKey") != query.canonical_run_key:
        return False
    if query.scope_kind and row.get("scopeKind") != query.scope_kind:
        return False
    if query.scope_id and row.get("scopeId") != query.scope_id:
        return False
    if query.keyword:
        text = " ".join(
            str(row.get(key) or "")
            for key in ("runId", "moduleId", "ownerUserId", "ownerName", "message")
        ).lower()
        if query.keyword.lower() not in text:
            return False
    started = row.get("startedAt")
    if query.date_from and (not isinstance(started, datetime) or started < query.date_from):
        return False
    if query.date_to and (not isinstance(started, datetime) or started >= query.date_to):
        return False
    return True


def _run_row(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "canonicalRunKey": row["canonical_run_key"],
        "scopeKind": row["scope_kind"],
        "scopeId": row["scope_id"],
        "sourceSystem": row["source_system"],
        "environment": row["environment_name"],
        "instanceId": row["instance_id"],
        "sourceVersion": row.get("source_version") or "",
        "runId": row["run_id"],
        "attemptId": row["attempt_id"],
        "moduleId": row["module_id"],
        "batchId": row.get("batch_id") or "",
        "tenantId": row.get("tenant_id") or "",
        "organizationId": row.get("organization_id") or "",
        "ownerUserId": row.get("owner_user_id") or "",
        "ownerName": row.get("owner_name") or "",
        "deviceId": row.get("device_id") or "",
        "workspaceId": row.get("workspace_id") or "",
        "status": row["status"],
        "sequence": int(row["sequence_no"]),
        "progressPercent": float(row["progress_percent"]) if row.get("progress_percent") is not None else None,
        "currentStepId": row.get("current_step_id") or "",
        "currentStepName": row.get("current_step_name") or "",
        "message": row.get("message") or "",
        "errorFingerprint": row.get("error_fingerprint") or "",
        "outcomeCategory": row.get("outcome_category") or "unknown",
        "completionReason": row.get("completion_reason") or "",
        "failureDomain": row.get("failure_domain") or "unknown",
        "initiator": row.get("run_initiator") or "unknown",
        "analysisPolicy": row.get("analysis_policy") or "skip",
        "analysisReason": row.get("analysis_reason") or "",
        "completedCount": int(row["completed_count"]) if row.get("completed_count") is not None else None,
        "missingCount": int(row["missing_count"]) if row.get("missing_count") is not None else None,
        "totalCount": int(row["total_count"]) if row.get("total_count") is not None else None,
        "businessStatus": row.get("business_status") or "not_applicable",
        "businessNote": row.get("business_note") or "",
        "businessReviewedBy": row.get("business_reviewed_by") or "",
        "businessReviewedByName": row.get("business_reviewed_by_name") or "",
        "businessReviewedAt": _utc_datetime(row.get("business_reviewed_at")),
        "startedAt": _utc_datetime(row.get("started_at")),
        "finishedAt": _utc_datetime(row.get("finished_at")),
        "lastHeartbeatAt": _utc_datetime(row.get("last_heartbeat_at")),
        "lastEventAt": _utc_datetime(row.get("last_event_at")),
    }


def _mysql_datetime(value: object) -> datetime | None:
    if not isinstance(value, datetime):
        return None
    if value.tzinfo is None:
        return value
    return value.astimezone(timezone.utc).replace(tzinfo=None)


def _utc_datetime(value: object) -> datetime | None:
    if not isinstance(value, datetime):
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _load_json(value: object) -> dict[str, Any]:
    if isinstance(value, dict):
        return dict(value)
    if isinstance(value, (bytes, bytearray)):
        value = value.decode("utf-8")
    return json.loads(str(value))


def _summarize(rows: list[dict[str, Any]]) -> dict[str, Any]:
    counts: dict[str, int] = {}
    module_failures: dict[str, int] = {}
    durations: list[float] = []
    for row in rows:
        status = str(row.get("status") or "unknown")
        counts[status] = counts.get(status, 0) + 1
        outcome_category = str(row.get("outcomeCategory") or "")
        is_technical_failure = outcome_category == "technical_failure" or (
            not outcome_category and status in {"failed", "interrupted"}
        )
        if is_technical_failure:
            module = str(row.get("moduleId") or "unknown")
            module_failures[module] = module_failures.get(module, 0) + 1
        started, finished = row.get("startedAt"), row.get("finishedAt")
        if isinstance(started, datetime) and isinstance(finished, datetime) and finished >= started:
            durations.append((finished - started).total_seconds())
    total = len(rows)
    success = counts.get("success", 0)
    return {
        "total": total,
        "counts": counts,
        "successRate": round(success / total * 100, 2) if total else 0.0,
        "averageDurationSeconds": round(sum(durations) / len(durations), 2) if durations else 0.0,
        "topFailureModules": [
            {"moduleId": module, "count": count}
            for module, count in sorted(module_failures.items(), key=lambda item: (-item[1], item[0]))[:10]
        ],
    }


def _summarize_hourly_runs(
    rows: list[dict[str, Any]], start_utc: datetime, end_utc: datetime
) -> list[dict[str, int]]:
    buckets = [
        {"hour": hour, "total": 0, "running": 0, "success": 0, "issues": 0}
        for hour in range(24)
    ]
    issue_statuses = {"failed", "partial", "interrupted", "canceled"}
    for row in rows:
        hour = _hour_index(row.get("startedAt"), start_utc, end_utc)
        if hour is None:
            continue
        bucket = buckets[hour]
        bucket["total"] += 1
        status = str(row.get("status") or "unknown")
        if status == "running":
            bucket["running"] += 1
        elif status == "success":
            bucket["success"] += 1
        elif status in issue_statuses and row.get("outcomeCategory") != "user_stopped":
            bucket["issues"] += 1
    return buckets


def _summarize_hourly_incidents(
    rows: list[dict[str, Any]], start_utc: datetime, end_utc: datetime
) -> list[dict[str, int]]:
    buckets = [{"hour": hour, "total": 0} for hour in range(24)]
    for row in rows:
        hour = _hour_index(row.get("lastSeenAt"), start_utc, end_utc)
        if hour is not None:
            buckets[hour]["total"] += 1
    return buckets


def _hour_index(value: object, start_utc: datetime, end_utc: datetime) -> int | None:
    if not isinstance(value, datetime) or not (start_utc <= value < end_utc):
        return None
    hour = int((value - start_utc).total_seconds() // 3600)
    return hour if 0 <= hour < 24 else None

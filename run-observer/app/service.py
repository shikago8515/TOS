from __future__ import annotations

import hashlib
import queue
import threading
import time as monotonic_time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, time, timedelta, timezone
from typing import Any, Protocol
from zoneinfo import ZoneInfo

from .analysis_policy import can_analyze_snapshot
from .analyzer import Analyzer, RuleAnalyzer
from .incident_analyzer import IncidentAnalyzer, RuleIncidentAnalyzer
from agent_runtime import (
    AgentRuntime,
    AgentTask,
    EvidenceItem,
    ProviderRegistry,
    QueueFullError,
    RuntimeTaskError,
    SQLiteRuntimeStore,
)
from .agent_provider import AnalyzerAgentProvider, IncidentAgentProvider
from .contracts import (
    CanonicalRunIdentity,
    BusinessFollowUpUpdate,
    DiagnosticBundle,
    EventBatch,
    EventType,
    RunEvent,
    RunQuery,
    TERMINAL_EVENT_TYPES,
    derive_run_identity,
    run_identity_from_snapshot,
)
from .incident_contracts import Incident, IncidentBatch, IncidentQuery
from .incident_scope import derive_incident_scope, validate_incident_scope
from .investigation_scope import incident_tool_metadata
from .projection import project_snapshot
from .redaction import omit_internal_storage_fields, redact_bundle, redact_incident
from .read_tools import LOCAL_EVIDENCE_CAPABILITY
from .store import AmbiguousRunReference, EventStore
from .trace_view import list_agent_traces
from .text_quality import clean_user_text


BEIJING = ZoneInfo("Asia/Shanghai")


class IncidentRateLimitExceeded(RuntimeError):
    pass


class RunAnalysisNotAllowed(RuntimeError):
    """The outcome is intentionally excluded from model-backed analysis."""

    pass


class BusinessFollowUpNotAllowed(RuntimeError):
    """The run is not a business issue or its management state changed."""

    pass


class KnowledgeCandidateSink(Protocol):
    """Optional append-only memory hook; failures must never block analysis."""

    def capture_incident_analysis(
        self, snapshot: dict[str, Any], analysis: dict[str, Any]
    ) -> dict[str, Any] | None: ...

    def capture_run_analysis(
        self, snapshot: dict[str, Any], analysis: dict[str, Any]
    ) -> dict[str, Any] | None: ...

    def retrieve_for_analysis(
        self,
        snapshot: dict[str, Any],
        *,
        component: str,
        incident_kind: str,
        fingerprint: str,
        source_version: str,
        limit: int = 3,
    ) -> dict[str, Any]: ...


class IncidentRateLimiter:
    """Per-source-instance token bucket; protects one process before DB writes."""

    def __init__(self, rate_per_minute: int, burst: int) -> None:
        self._rate_per_second = max(1, rate_per_minute) / 60.0
        self._burst = float(max(1, burst))
        self._lock = threading.Lock()
        self._buckets: dict[str, tuple[float, float]] = {}
        self._operations = 0

    def consume(self, key: str) -> bool:
        now = monotonic_time.monotonic()
        with self._lock:
            tokens, updated_at = self._buckets.get(key, (self._burst, now))
            tokens = min(self._burst, tokens + (now - updated_at) * self._rate_per_second)
            if tokens < 1.0:
                self._buckets[key] = (tokens, now)
                return False
            self._buckets[key] = (tokens - 1.0, now)
            self._operations += 1
            if self._operations % 1_000 == 0:
                stale_before = now - 600
                self._buckets = {
                    bucket_key: value
                    for bucket_key, value in self._buckets.items()
                    if value[1] >= stale_before
                }
            return True


class EventHub:
    """Best-effort in-process fan-out. Clients always retain polling fallback."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._subscribers: set[queue.Queue[dict[str, Any]]] = set()

    def subscribe(self) -> queue.Queue[dict[str, Any]]:
        subscriber: queue.Queue[dict[str, Any]] = queue.Queue(maxsize=100)
        with self._lock:
            self._subscribers.add(subscriber)
        return subscriber

    def unsubscribe(self, subscriber: queue.Queue[dict[str, Any]]) -> None:
        with self._lock:
            self._subscribers.discard(subscriber)

    def publish(self, item: dict[str, Any]) -> None:
        with self._lock:
            subscribers = list(self._subscribers)
        for subscriber in subscribers:
            try:
                subscriber.put_nowait(item)
            except queue.Full:
                try:
                    subscriber.get_nowait()
                    subscriber.put_nowait(item)
                except (queue.Empty, queue.Full):
                    continue


class ObserverService:
    def __init__(
        self,
        store: EventStore,
        analyzer: Analyzer,
        *,
        diagnostic_retention_days: int = 30,
        analyzer_workers: int = 4,
        agent_runtime: AgentRuntime | None = None,
        agent_provider_name: str = "run-observer-analyzer",
        incident_analyzer: IncidentAnalyzer | None = None,
        incident_agent_provider_name: str = "run-observer-incident-analyzer",
        incident_analysis_cooldown_seconds: int = 900,
        incident_rate_per_minute: int = 1_200,
        incident_rate_burst: int = 300,
        incident_investigation_total_bytes: int = 134_217_728,
        agent_task_timeout_seconds: float = 30.0,
        agent_max_attempts: int = 3,
        knowledge_candidate_sink: KnowledgeCandidateSink | None = None,
        retention_cleanup_interval_seconds: float = 60.0,
    ) -> None:
        self.store = store
        self.analyzer = analyzer
        self.fallback_analyzer = RuleAnalyzer()
        self.diagnostic_retention_days = diagnostic_retention_days
        self.hub = EventHub()
        if agent_runtime is None:
            providers = ProviderRegistry()
            providers.register(AnalyzerAgentProvider(analyzer))
            providers.register(IncidentAgentProvider(incident_analyzer or RuleIncidentAnalyzer()))
            agent_runtime = AgentRuntime(providers, SQLiteRuntimeStore(":memory:"))
        self.agent_runtime = agent_runtime
        self.agent_provider_name = agent_provider_name
        self.incident_analyzer = incident_analyzer or RuleIncidentAnalyzer()
        self.incident_agent_provider_name = incident_agent_provider_name
        self.incident_analysis_cooldown = timedelta(
            seconds=max(0, incident_analysis_cooldown_seconds)
        )
        self.incident_investigation_total_bytes = max(
            2_097_152, incident_investigation_total_bytes
        )
        self.incident_rate_limiter = IncidentRateLimiter(
            incident_rate_per_minute, incident_rate_burst
        )
        self.agent_task_timeout_seconds = agent_task_timeout_seconds
        self.agent_max_attempts = agent_max_attempts
        self.knowledge_candidate_sink = knowledge_candidate_sink
        self._retention_cleanup_interval_seconds = max(
            5.0, retention_cleanup_interval_seconds
        )
        self._retention_stop = threading.Event()
        self._retention_thread: threading.Thread | None = None
        self._run_locks = [threading.RLock() for _ in range(257)]
        self._incident_locks = [threading.RLock() for _ in range(257)]
        self._incident_analysis_guard = threading.Lock()
        self._incident_analysis_inflight: set[str] = set()
        self._analysis_pool = ThreadPoolExecutor(
            max_workers=max(1, analyzer_workers), thread_name_prefix="run-observer-analysis"
        )
        self._ready = False

    @property
    def ready(self) -> bool:
        return self._ready

    def start(self, *, initialize_store: bool = True) -> None:
        if initialize_store:
            self.store.initialize()
        self.agent_runtime.start()
        self._ready = True
        self._retention_stop.clear()
        self._retention_thread = threading.Thread(
            target=self._retention_loop,
            name="run-observer-diagnostic-retention",
            daemon=True,
        )
        self._retention_thread.start()

    def close(self) -> None:
        self._ready = False
        self._retention_stop.set()
        if self._retention_thread:
            self._retention_thread.join(timeout=5)
        self._analysis_pool.shutdown(wait=True, cancel_futures=True)
        self.agent_runtime.close(wait=True, cancel_pending=True)
        self.store.close()

    def ingest_batch(self, batch: EventBatch) -> dict[str, Any]:
        accepted = 0
        duplicates = 0
        updates: list[dict[str, Any]] = []
        for event in batch.events:
            result = self.ingest_event(event)
            if result["duplicate"]:
                duplicates += 1
            else:
                accepted += 1
                updates.append(result["run"])
        return {"ok": True, "accepted": accepted, "duplicates": duplicates, "runs": updates}

    def ingest_event(self, event: RunEvent) -> dict[str, Any]:
        identity = derive_run_identity(
            source_system=event.source.system,
            environment=event.source.environment,
            instance_id=event.source.instance_id,
            run_id=event.run.run_id,
            tenant_id=event.scope.tenant_id,
            owner_user_id=event.scope.owner_user_id,
        )
        key = identity.canonical_run_key
        lock = self._run_locks[int(hashlib.sha256(key.encode("utf-8")).hexdigest()[:8], 16) % len(self._run_locks)]
        body_hash = hashlib.sha256(event.canonical_bytes()).hexdigest()
        with lock:
            current = self.store.get_run_by_key(identity.canonical_run_key)
            projected = project_snapshot(current, event)
            identity.apply_to(projected)
            inserted = self.store.append_event(event, body_hash, identity)
            if not inserted:
                return {"ok": True, "duplicate": True, "run": current or projected}
            self.store.save_run(projected)

        signal = {
            "kind": "run.updated",
            "sourceSystem": projected["sourceSystem"],
            "environment": projected["environment"],
            "instanceId": projected["instanceId"],
            "canonicalRunKey": projected["canonicalRunKey"],
            "scopeKind": projected["scopeKind"],
            "scopeId": projected["scopeId"],
            "runId": projected["runId"],
            "attemptId": projected["attemptId"],
            "tenantId": projected.get("tenantId", ""),
            "status": projected["status"],
            "lastEventAt": projected["lastEventAt"].isoformat(),
        }
        self.hub.publish(signal)
        if event.type in TERMINAL_EVENT_TYPES and can_analyze_snapshot(
            projected, automatic=True
        ):
            self._analysis_pool.submit(
                self.analyze_run_by_key, identity.canonical_run_key, True
            )
        return {"ok": True, "duplicate": False, "run": projected}

    def ingest_diagnostic_bundle(self, bundle: DiagnosticBundle) -> dict[str, Any]:
        safe_bundle = redact_bundle(bundle)
        identity = self._resolve_bundle_identity(safe_bundle)
        body_hash = hashlib.sha256(
            safe_bundle.model_dump_json(by_alias=True).encode("utf-8")
        ).hexdigest()
        inserted = self.store.save_diagnostic_bundle(
            safe_bundle, body_hash, self.diagnostic_retention_days, identity
        )
        snapshot = self.store.get_run_by_key(identity.canonical_run_key)
        if inserted and snapshot and can_analyze_snapshot(snapshot, automatic=True):
            self._analysis_pool.submit(
                self.analyze_run_by_key,
                identity.canonical_run_key,
                True,
            )
        self.hub.publish(
            {
                "kind": "diagnostic.received",
                "sourceSystem": safe_bundle.source.system,
                "environment": safe_bundle.source.environment,
                "instanceId": safe_bundle.source.instance_id,
                "canonicalRunKey": identity.canonical_run_key,
                "scopeKind": identity.scope_kind.value,
                "scopeId": identity.scope_id,
                "runId": safe_bundle.run.run_id,
                "attemptId": safe_bundle.run.attempt_id,
                "tenantId": str((snapshot or {}).get("tenantId") or ""),
            }
        )
        return {"ok": True, "duplicate": not inserted, "bundleId": safe_bundle.bundle_id}

    def _resolve_bundle_identity(self, bundle: DiagnosticBundle) -> CanonicalRunIdentity:
        """Bind legacy bundles only when their external run reference is unique.

        New helpers should send the optional scope object.  A browser-provided
        canonical key is intentionally absent from the contract.
        """

        if bundle.scope.tenant_id.strip() or bundle.scope.owner_user_id.strip():
            return derive_run_identity(
                source_system=bundle.source.system,
                environment=bundle.source.environment,
                instance_id=bundle.source.instance_id,
                run_id=bundle.run.run_id,
                tenant_id=bundle.scope.tenant_id,
                owner_user_id=bundle.scope.owner_user_id,
            )
        candidates = [
            candidate
            for candidate in self.store.find_runs(
                bundle.source.system, bundle.source.environment, bundle.run.run_id
            )
            if candidate.get("instanceId") == bundle.source.instance_id
            and candidate.get("attemptId") == bundle.run.attempt_id
        ]
        if len(candidates) == 1:
            return run_identity_from_snapshot(candidates[0])
        if len(candidates) > 1:
            raise AmbiguousRunReference(
                "Diagnostic bundle run reference is ambiguous; include scope"
            )
        return derive_run_identity(
            source_system=bundle.source.system,
            environment=bundle.source.environment,
            instance_id=bundle.source.instance_id,
            run_id=bundle.run.run_id,
        )

    def ingest_incident_batch(self, batch: IncidentBatch) -> dict[str, Any]:
        accepted = 0
        duplicates = 0
        updates: list[dict[str, Any]] = []
        for incident in batch.incidents:
            result = self.ingest_incident(incident)
            if result["duplicate"]:
                duplicates += 1
            else:
                accepted += 1
                updates.append(result["incident"])
        return {
            "ok": True,
            "accepted": accepted,
            "duplicates": duplicates,
            "incidents": updates,
        }

    def ingest_incident(self, incident: Incident) -> dict[str, Any]:
        safe_incident = redact_incident(incident)
        rate_key = "|".join(
            (
                safe_incident.source.system,
                safe_incident.source.environment,
                safe_incident.source.instance_id,
            )
        )
        if not self.incident_rate_limiter.consume(rate_key):
            raise IncidentRateLimitExceeded("Incident rate limit exceeded for source instance")
        key = "|".join(
            (
                safe_incident.source.system,
                safe_incident.source.environment,
                derive_incident_scope(safe_incident).kind.value,
                derive_incident_scope(safe_incident).scope_id,
                safe_incident.fingerprint,
            )
        )
        lock = self._incident_locks[
            int(hashlib.sha256(key.encode("utf-8")).hexdigest()[:8], 16)
            % len(self._incident_locks)
        ]
        body_hash = hashlib.sha256(safe_incident.canonical_bytes()).hexdigest()
        with lock:
            inserted, snapshot = self.store.append_incident(safe_incident, body_hash)
        if not inserted:
            return {"ok": True, "duplicate": True, "incident": _serialize_datetimes(snapshot)}

        signal = {
            "kind": "incident.updated",
            "sourceSystem": snapshot["sourceSystem"],
            "environment": snapshot["environment"],
            "instanceId": snapshot["instanceId"],
            "fingerprint": snapshot["fingerprint"],
            "component": snapshot["component"],
            "severity": snapshot["severity"],
            "occurrenceCount": snapshot["occurrenceCount"],
            "tenantId": snapshot.get("tenantId", ""),
            "scopeKind": snapshot["scopeKind"],
            "scopeId": snapshot["scopeId"],
            "lastSeenAt": snapshot["lastSeenAt"].isoformat(),
        }
        self.hub.publish(signal)
        if self._incident_analysis_due(snapshot):
            self._schedule_incident_analysis(snapshot)
        return {"ok": True, "duplicate": False, "incident": _serialize_datetimes(snapshot)}

    def list_incidents(self, query: IncidentQuery) -> dict[str, Any]:
        rows, total = self.store.list_incidents(query)
        return {
            "ok": True,
            "items": [_serialize_datetimes(row) for row in rows],
            "total": total,
            "page": query.page,
            "pageSize": query.page_size,
        }

    def get_incident_detail(
        self,
        source_system: str,
        environment: str,
        scope_kind: str,
        scope_id: str,
        fingerprint: str,
    ) -> dict[str, Any] | None:
        aggregation_scope = validate_incident_scope(scope_kind, scope_id)
        snapshot = self.store.get_incident(
            source_system,
            environment,
            aggregation_scope.kind.value,
            aggregation_scope.scope_id,
            fingerprint,
        )
        if not snapshot:
            return None
        max_events = max(1, min(2_000, self.incident_investigation_total_bytes // 65_536))
        return {
            "ok": True,
            "incident": _serialize_datetimes(snapshot),
            "occurrences": self.store.list_incident_events(
                source_system,
                environment,
                aggregation_scope.kind.value,
                aggregation_scope.scope_id,
                fingerprint,
                max_events,
            ),
            "analyses": self.store.list_incident_analyses(
                source_system,
                environment,
                aggregation_scope.kind.value,
                aggregation_scope.scope_id,
                fingerprint,
            ),
            "agentTraces": list_agent_traces(
                self.agent_runtime.store,
                correlation_id=_incident_correlation_id(
                    source_system,
                    environment,
                    aggregation_scope.kind.value,
                    aggregation_scope.scope_id,
                    fingerprint,
                ),
                source_system=source_system,
                environment=environment,
                scope_kind=aggregation_scope.kind.value,
                scope_id=aggregation_scope.scope_id,
            ),
        }

    def analyze_incident(
        self,
        source_system: str,
        environment: str,
        scope_kind: str,
        scope_id: str,
        fingerprint: str,
        automatic: bool = False,
    ) -> dict[str, Any] | None:
        aggregation_scope = validate_incident_scope(scope_kind, scope_id)
        inflight_key = (
            f"{source_system}|{environment}|{aggregation_scope.kind.value}|"
            f"{aggregation_scope.scope_id}|{fingerprint}"
        )
        try:
            snapshot = self.store.get_incident(
                source_system,
                environment,
                aggregation_scope.kind.value,
                aggregation_scope.scope_id,
                fingerprint,
            )
            if not snapshot:
                return None
            if not can_analyze_snapshot(snapshot, automatic=automatic):
                if automatic:
                    return None
                raise RunAnalysisNotAllowed(
                    "该业务结果无需重新进行故障分析"
                )
            max_events = max(1, min(2_000, self.incident_investigation_total_bytes // 65_536))
            occurrences = self.store.list_incident_events(
                source_system,
                environment,
                aggregation_scope.kind.value,
                aggregation_scope.scope_id,
                fingerprint,
                max_events,
            )
            evidence = [
                EvidenceItem("incident.snapshot", snapshot, priority=100),
                *(
                    EvidenceItem("incident.occurrence", item, priority=80)
                    for item in occurrences
                ),
            ]
            evidence.extend(
                EvidenceItem("knowledge.item", item, priority=90)
                for item in self._verified_knowledge(
                    snapshot,
                    component=str(snapshot.get("component") or "unknown"),
                    incident_kind=str(snapshot.get("kind") or "incident.unknown"),
                    fingerprint=str(snapshot.get("fingerprint") or ""),
                    source_version=_incident_source_version(snapshot),
                )
            )
            task = AgentTask(
                provider=self.incident_agent_provider_name,
                scope_id=f"{snapshot.get('tenantId') or 'local'}:{snapshot.get('instanceId') or 'unknown-instance'}",
                payload={"mode": "incident-analysis"},
                evidence=tuple(evidence),
                allowed_capabilities=frozenset({LOCAL_EVIDENCE_CAPABILITY}),
                timeout_seconds=self.agent_task_timeout_seconds,
                max_attempts=self.agent_max_attempts,
                correlation_id=_incident_correlation_id(
                    source_system,
                    environment,
                    aggregation_scope.kind.value,
                    aggregation_scope.scope_id,
                    fingerprint,
                ),
                metadata=incident_tool_metadata(
                    snapshot,
                    source_system=source_system,
                    environment=environment,
                    fingerprint=fingerprint,
                    mode="incident-analysis",
                ),
            )
            try:
                record = self.agent_runtime.submit(task).wait(
                    self.agent_task_timeout_seconds + 1.0
                )
                analysis = omit_internal_storage_fields(record["result"]["output"])
                analysis.setdefault(
                    "analysisMode",
                    "model" if analysis.get("provider") == "incident-http-agent" else "rules",
                )
            except (QueueFullError, RuntimeTaskError, TimeoutError) as exc:
                analysis = self.incident_analyzer.analyze_incident(snapshot, occurrences)
                analysis = omit_internal_storage_fields(analysis)
                analysis["analysisMode"] = "fallback"
                analysis["fallbackReason"] = _runtime_fallback_reason(exc)
            analyzed_at = datetime.now(timezone.utc)
            analysis = {
                **analysis,
                "scopeKind": aggregation_scope.kind.value,
                "scopeId": aggregation_scope.scope_id,
            }
            self.store.save_incident_analysis(analysis)
            self._capture_incident_knowledge(snapshot, analysis)
            self.store.mark_incident_analyzed(
                source_system,
                environment,
                aggregation_scope.kind.value,
                aggregation_scope.scope_id,
                fingerprint,
                analyzed_at,
            )
            self.hub.publish(
                {
                    "kind": "incident.analysis.ready",
                    "sourceSystem": source_system,
                    "environment": environment,
                    "scopeKind": aggregation_scope.kind.value,
                    "scopeId": aggregation_scope.scope_id,
                    "tenantId": snapshot.get("tenantId", ""),
                    "fingerprint": fingerprint,
                    "analysisId": analysis["analysisId"],
                }
            )
            return analysis
        finally:
            with self._incident_analysis_guard:
                self._incident_analysis_inflight.discard(inflight_key)

    def answer_incident(
        self,
        source_system: str,
        environment: str,
        scope_kind: str,
        scope_id: str,
        fingerprint: str,
        question: str,
    ) -> dict[str, Any] | None:
        aggregation_scope = validate_incident_scope(scope_kind, scope_id)
        snapshot = self.store.get_incident(
            source_system,
            environment,
            aggregation_scope.kind.value,
            aggregation_scope.scope_id,
            fingerprint,
        )
        if not snapshot:
            return None
        max_events = max(1, min(2_000, self.incident_investigation_total_bytes // 65_536))
        occurrences = self.store.list_incident_events(
            source_system,
            environment,
            aggregation_scope.kind.value,
            aggregation_scope.scope_id,
            fingerprint,
            max_events,
        )
        analyses = self.store.list_incident_analyses(
            source_system,
            environment,
            aggregation_scope.kind.value,
            aggregation_scope.scope_id,
            fingerprint,
        )[-3:]
        evidence: list[EvidenceItem] = [
            EvidenceItem("incident.snapshot", snapshot, priority=100),
            *(EvidenceItem("incident.occurrence", item, priority=80) for item in occurrences),
            *(EvidenceItem("incident.analysis", item, priority=70) for item in analyses),
        ]
        evidence.extend(
            EvidenceItem("knowledge.item", item, priority=90)
            for item in self._verified_knowledge(
                snapshot,
                component=str(snapshot.get("component") or "unknown"),
                incident_kind=str(snapshot.get("kind") or "incident.unknown"),
                fingerprint=str(snapshot.get("fingerprint") or ""),
                source_version=_incident_source_version(snapshot),
            )
        )
        task = AgentTask(
            provider=self.incident_agent_provider_name,
            scope_id=f"{snapshot.get('tenantId') or 'local'}:{snapshot.get('instanceId') or 'unknown-instance'}",
            payload={"mode": "incident-assistant", "question": question},
            evidence=tuple(evidence),
            allowed_capabilities=frozenset({LOCAL_EVIDENCE_CAPABILITY}),
            timeout_seconds=self.agent_task_timeout_seconds,
            max_attempts=self.agent_max_attempts,
            correlation_id=_incident_correlation_id(
                source_system,
                environment,
                aggregation_scope.kind.value,
                aggregation_scope.scope_id,
                fingerprint,
            ),
            metadata=incident_tool_metadata(
                snapshot,
                source_system=source_system,
                environment=environment,
                fingerprint=fingerprint,
                mode="incident-assistant",
            ),
        )
        try:
            record = self.agent_runtime.submit(task).wait(
                self.agent_task_timeout_seconds + 1.0
            )
            answer = omit_internal_storage_fields(record["result"]["output"])
        except (QueueFullError, RuntimeTaskError, TimeoutError):
            answer = self.incident_analyzer.answer_incident(
                question, snapshot, occurrences, analyses
            )
            answer = omit_internal_storage_fields(answer)
        persistent = {
            **answer,
            "analysisId": str(answer.get("answerId") or uuid.uuid4()),
            "kind": "assistant",
            "question": question,
            "severity": "info",
            "category": "interactive",
            "summary": str(answer.get("answer") or "")[:2_000],
            "scopeKind": aggregation_scope.kind.value,
            "scopeId": aggregation_scope.scope_id,
        }
        self.store.save_incident_analysis(persistent)
        self.hub.publish(
            {
                "kind": "incident.assistant.ready",
                "sourceSystem": source_system,
                "environment": environment,
                "scopeKind": aggregation_scope.kind.value,
                "scopeId": aggregation_scope.scope_id,
                "tenantId": snapshot.get("tenantId", ""),
                "fingerprint": fingerprint,
                "answerId": persistent["analysisId"],
            }
        )
        return persistent

    def _incident_analysis_due(self, snapshot: dict[str, Any]) -> bool:
        if not can_analyze_snapshot(snapshot, automatic=True):
            return False
        last_analyzed = snapshot.get("lastAnalyzedAt")
        if not isinstance(last_analyzed, datetime):
            return True
        if snapshot.get("severity") == "fatal":
            return datetime.now(timezone.utc) - last_analyzed >= min(
                self.incident_analysis_cooldown, timedelta(minutes=1)
            )
        return datetime.now(timezone.utc) - last_analyzed >= self.incident_analysis_cooldown

    def _schedule_incident_analysis(self, snapshot: dict[str, Any]) -> bool:
        key = "|".join(
            (
                str(snapshot.get("sourceSystem") or ""),
                str(snapshot.get("environment") or ""),
                str(snapshot.get("scopeKind") or ""),
                str(snapshot.get("scopeId") or ""),
                str(snapshot.get("fingerprint") or ""),
            )
        )
        with self._incident_analysis_guard:
            if key in self._incident_analysis_inflight:
                return False
            self._incident_analysis_inflight.add(key)
        self._analysis_pool.submit(
            self.analyze_incident,
            snapshot["sourceSystem"],
            snapshot["environment"],
            snapshot["scopeKind"],
            snapshot["scopeId"],
            snapshot["fingerprint"],
            True,
        )
        return True

    def list_runs(self, query: RunQuery) -> dict[str, Any]:
        rows, total = self.store.list_runs(query)
        return {
            "ok": True,
            "items": [_serialize_datetimes(row) for row in rows],
            "total": total,
            "page": query.page,
            "pageSize": query.page_size,
        }

    def get_run_detail(self, source_system: str, environment: str, run_id: str) -> dict[str, Any] | None:
        snapshot = self.store.get_run(source_system, environment, run_id)
        return self._get_run_detail(snapshot)

    def get_run_detail_by_key(self, canonical_run_key: str) -> dict[str, Any] | None:
        return self._get_run_detail(self.store.get_run_by_key(canonical_run_key))

    def update_business_follow_up(
        self,
        canonical_run_key: str,
        request: BusinessFollowUpUpdate,
    ) -> dict[str, Any] | None:
        snapshot = self.store.get_run_by_key(canonical_run_key)
        if not snapshot:
            return None
        if snapshot.get("outcomeCategory") != "business_incomplete":
            raise BusinessFollowUpNotAllowed("Only business issues can be managed here")
        current = str(snapshot.get("businessStatus") or "pending")
        allowed_transitions = {
            "pending": {"acknowledged"},
            "acknowledged": {"pending", "resolved"},
            "resolved": {"pending"},
        }
        if request.status not in allowed_transitions.get(current, set()):
            raise BusinessFollowUpNotAllowed(
                f"Business issue state changed from {current}; refresh and try again"
            )
        updated = self.store.update_business_follow_up(
            canonical_run_key,
            current,
            request.status,
            request.actor_id,
            request.actor_name,
            request.note,
            datetime.now(timezone.utc),
        )
        if not updated:
            raise BusinessFollowUpNotAllowed(
                "Business issue state changed; refresh and try again"
            )
        return _serialize_datetimes(updated)

    def _get_run_detail(self, snapshot: dict[str, Any] | None) -> dict[str, Any] | None:
        if not snapshot:
            return None
        canonical_run_key = str(snapshot["canonicalRunKey"])
        trace_scope_kind, trace_scope_id = _run_trace_scope(snapshot)
        return {
            "ok": True,
            "run": _serialize_datetimes(snapshot),
            "events": self.store.list_events_by_key(canonical_run_key),
            "diagnostics": self.store.list_diagnostic_bundles_by_key(canonical_run_key),
            "analyses": self.store.list_analyses_by_key(canonical_run_key),
            "businessFollowUpEvents": _serialize_datetimes(
                self.store.list_business_follow_up_events(canonical_run_key)
            ),
            "agentTraces": list_agent_traces(
                self.agent_runtime.store,
                correlation_id=str(snapshot["runId"]),
                source_system=str(snapshot["sourceSystem"]),
                environment=str(snapshot["environment"]),
                scope_kind=trace_scope_kind,
                scope_id=trace_scope_id,
                canonical_run_key=canonical_run_key,
            ),
        }

    def analyze_run(
        self,
        source_system: str,
        environment: str,
        run_id: str,
        automatic: bool = False,
    ) -> dict[str, Any] | None:
        return self._analyze_run(
            self.store.get_run(source_system, environment, run_id),
            automatic=automatic,
        )

    def analyze_run_by_key(
        self, canonical_run_key: str, automatic: bool = False
    ) -> dict[str, Any] | None:
        return self._analyze_run(
            self.store.get_run_by_key(canonical_run_key), automatic=automatic
        )

    def _analyze_run(
        self, snapshot: dict[str, Any] | None, *, automatic: bool
    ) -> dict[str, Any] | None:
        if not snapshot:
            return None
        if not can_analyze_snapshot(snapshot, automatic=automatic):
            if automatic:
                return None
            raise RunAnalysisNotAllowed("该业务结果无需重新进行故障分析")
        canonical_run_key = str(snapshot["canonicalRunKey"])
        source_system = str(snapshot["sourceSystem"])
        environment = str(snapshot["environment"])
        run_id = str(snapshot["runId"])
        events = self.store.list_events_by_key(canonical_run_key)
        bundles = self.store.list_diagnostic_bundles_by_key(canonical_run_key)
        analysis_events = _analysis_event_window(events)
        knowledge_items = self._verified_knowledge(
            snapshot,
            component=str(snapshot.get("moduleId") or "automation"),
            incident_kind=f"automation.run.{snapshot.get('status') or 'failed'}",
            fingerprint=str(snapshot.get("errorFingerprint") or ""),
            source_version=str(snapshot.get("sourceVersion") or ""),
        )
        task = self._agent_task(
            snapshot,
            mode="analysis",
            events=analysis_events,
            bundles=bundles[-2:],
            knowledge_items=knowledge_items,
        )
        try:
            record = self.agent_runtime.submit(task).wait(self.agent_task_timeout_seconds + 1.0)
            analysis = record["result"]["output"]
            analysis.setdefault(
                "analysisMode", "model" if analysis.get("provider") == "http-agent" else "rules"
            )
        except (QueueFullError, RuntimeTaskError, TimeoutError) as exc:
            # The runtime trace preserves the failure; the deterministic analyzer
            # keeps the business analysis path available for operators.
            analysis = self.fallback_analyzer.analyze(snapshot, analysis_events, bundles[-2:])
            analysis["analysisMode"] = "fallback"
            analysis["fallbackReason"] = _runtime_fallback_reason(exc)
        analysis = _scope_run_analysis(snapshot, analysis)
        self.store.save_analysis(analysis)
        self._capture_run_knowledge(snapshot, analysis)
        self.hub.publish(
            {
                "kind": "analysis.ready",
                "sourceSystem": source_system,
                "environment": environment,
                "canonicalRunKey": canonical_run_key,
                "scopeKind": snapshot["scopeKind"],
                "scopeId": snapshot["scopeId"],
                "runId": run_id,
                "analysisId": analysis["analysisId"],
                "tenantId": str(snapshot.get("tenantId") or ""),
            }
        )
        return analysis

    def _capture_incident_knowledge(
        self, snapshot: dict[str, Any], analysis: dict[str, Any]
    ) -> None:
        if self.knowledge_candidate_sink is None:
            return
        try:
            self.knowledge_candidate_sink.capture_incident_analysis(snapshot, analysis)
        except Exception:
            # Knowledge is optional.  A broken repository must never turn a
            # successful diagnostic analysis into an application failure.
            return

    def _capture_run_knowledge(
        self, snapshot: dict[str, Any], analysis: dict[str, Any]
    ) -> None:
        if self.knowledge_candidate_sink is None:
            return
        try:
            self.knowledge_candidate_sink.capture_run_analysis(snapshot, analysis)
        except Exception:
            return

    def answer_run(
        self,
        source_system: str,
        environment: str,
        run_id: str,
        question: str,
    ) -> dict[str, Any] | None:
        return self._answer_run(
            self.store.get_run(source_system, environment, run_id), question
        )

    def answer_run_by_key(
        self, canonical_run_key: str, question: str
    ) -> dict[str, Any] | None:
        return self._answer_run(self.store.get_run_by_key(canonical_run_key), question)

    def _answer_run(
        self, snapshot: dict[str, Any] | None, question: str
    ) -> dict[str, Any] | None:
        if not snapshot:
            return None
        canonical_run_key = str(snapshot["canonicalRunKey"])
        source_system = str(snapshot["sourceSystem"])
        environment = str(snapshot["environment"])
        run_id = str(snapshot["runId"])
        events = self.store.list_events_by_key(canonical_run_key)[-50:]
        bundles = self.store.list_diagnostic_bundles_by_key(canonical_run_key)[-2:]
        analyses = self.store.list_analyses_by_key(canonical_run_key)[-3:]
        safe_events = [omit_internal_storage_fields(_event_evidence(item)) for item in events]
        safe_bundles = [omit_internal_storage_fields(_diagnostic_evidence(item)) for item in bundles]
        safe_analyses = [omit_internal_storage_fields(_analysis_evidence(item)) for item in analyses]
        knowledge_items = self._verified_knowledge(
            snapshot,
            component=str(snapshot.get("moduleId") or "automation"),
            incident_kind=f"automation.run.{snapshot.get('status') or 'failed'}",
            fingerprint=str(snapshot.get("errorFingerprint") or ""),
            source_version=str(snapshot.get("sourceVersion") or ""),
        )
        task = self._agent_task(
            snapshot,
            mode="assistant",
            question=question,
            events=safe_events,
            bundles=safe_bundles,
            analyses=safe_analyses,
            knowledge_items=knowledge_items,
        )
        try:
            record = self.agent_runtime.submit(task).wait(self.agent_task_timeout_seconds + 1.0)
            answer = omit_internal_storage_fields(record["result"]["output"])
        except (QueueFullError, RuntimeTaskError, TimeoutError):
            answer = self.fallback_analyzer.answer(
                question, snapshot, safe_events, safe_bundles, safe_analyses
            )
            answer = omit_internal_storage_fields(answer)
        answer_id = str(answer.get("answerId") or "")
        fingerprint = hashlib.sha256(
            f"{source_system}|{environment}|{run_id}|{question}|{answer_id}".encode("utf-8")
        ).hexdigest()
        persistent_answer = _scope_run_analysis(snapshot, {
            **answer,
            "analysisId": answer_id or fingerprint,
            "kind": "assistant",
            "question": question,
            "severity": "info",
            "category": "interactive",
            "fingerprint": fingerprint,
            "summary": str(answer.get("answer") or "")[:2_000],
        })
        self.store.save_analysis(persistent_answer)
        self.hub.publish(
            {
                "kind": "assistant.ready",
                "sourceSystem": source_system,
                "environment": environment,
                "canonicalRunKey": canonical_run_key,
                "scopeKind": snapshot["scopeKind"],
                "scopeId": snapshot["scopeId"],
                "runId": run_id,
                "answerId": persistent_answer["analysisId"],
                "tenantId": str(snapshot.get("tenantId") or ""),
            }
        )
        return persistent_answer

    def _agent_task(
        self,
        snapshot: dict[str, Any],
        *,
        mode: str,
        question: str = "",
        events: list[dict[str, Any]] | None = None,
        bundles: list[dict[str, Any]] | None = None,
        analyses: list[dict[str, Any]] | None = None,
        knowledge_items: list[dict[str, Any]] | None = None,
    ) -> AgentTask:
        evidence: list[EvidenceItem] = [EvidenceItem("run.snapshot", snapshot, priority=100)]
        evidence.extend(EvidenceItem("run.event", _event_evidence(item), priority=40) for item in events or [])
        evidence.extend(
            EvidenceItem("run.diagnostic", _diagnostic_evidence(item), priority=80)
            for item in bundles or []
        )
        evidence.extend(EvidenceItem("run.analysis", _analysis_evidence(item), priority=70) for item in analyses or [])
        evidence.extend(
            EvidenceItem("knowledge.item", item, priority=90)
            for item in knowledge_items or []
        )
        instance_id = str(snapshot.get("instanceId") or "unknown-instance")
        tenant_id = str(snapshot.get("tenantId") or "local")
        failure_query = _run_failure_query(snapshot, events or [], bundles or [])
        return AgentTask(
            provider=self.agent_provider_name,
            scope_id=f"{tenant_id}:{instance_id}",
            payload={"mode": mode, "question": question},
            evidence=tuple(evidence),
            allowed_capabilities=frozenset({LOCAL_EVIDENCE_CAPABILITY}),
            timeout_seconds=self.agent_task_timeout_seconds,
            max_attempts=self.agent_max_attempts,
            # Trace lookup keeps the public runId for backward compatibility;
            # scope metadata below is mandatory and prevents cross-scope reads.
            correlation_id=str(snapshot.get("runId") or ""),
            metadata={
                "sourceSystem": snapshot.get("sourceSystem"),
                "environment": snapshot.get("environment"),
                "canonicalRunKey": snapshot.get("canonicalRunKey"),
                "scopeKind": snapshot.get("scopeKind"),
                "scopeId": snapshot.get("scopeId"),
                "runId": snapshot.get("runId"),
                "instanceId": instance_id,
                "attemptId": snapshot.get("attemptId"),
                "moduleId": snapshot.get("moduleId"),
                "tenantId": tenant_id,
                "ownerUserId": snapshot.get("ownerUserId"),
                "status": snapshot.get("status"),
                "outcomeCategory": snapshot.get("outcomeCategory"),
                "analysisPolicy": snapshot.get("analysisPolicy"),
                "sourceVersion": snapshot.get("sourceVersion"),
                "failureQuery": failure_query,
                "mode": mode,
            },
        )

    def _verified_knowledge(
        self,
        snapshot: dict[str, Any],
        *,
        component: str,
        incident_kind: str,
        fingerprint: str,
        source_version: str,
    ) -> list[dict[str, Any]]:
        sink = self.knowledge_candidate_sink
        retrieve = getattr(sink, "retrieve_for_analysis", None) if sink is not None else None
        if not callable(retrieve):
            return []
        try:
            result = retrieve(
                snapshot,
                component=component,
                incident_kind=incident_kind,
                fingerprint=fingerprint,
                source_version=source_version,
                limit=3,
            )
        except Exception:
            return []
        items = result.get("items") if isinstance(result, dict) else None
        if not isinstance(items, list):
            return []
        return [_knowledge_evidence(item) for item in items if isinstance(item, dict)]

    def build_daily_summary(
        self,
        summary_date: date,
        *,
        source_system: str = "",
        tenant_id: str = "",
        force: bool = False,
    ) -> dict[str, Any]:
        if not force:
            existing = self.store.get_daily_summary(summary_date, "Asia/Shanghai", source_system, tenant_id)
            if existing and _has_complete_hourly_activity(existing):
                return existing
        start_local = datetime.combine(summary_date, time.min, tzinfo=BEIJING)
        end_local = datetime.combine(summary_date.fromordinal(summary_date.toordinal() + 1), time.min, tzinfo=BEIJING)
        start_utc = start_local.astimezone(timezone.utc)
        end_utc = end_local.astimezone(timezone.utc)
        metrics = self.store.summarize_runs(start_utc, end_utc, source_system, tenant_id)
        hourly_runs = metrics.pop("hourly", [])
        incident_activity = self.store.summarize_incidents(
            start_utc, end_utc, source_system, tenant_id
        )
        summary = {
            "schemaVersion": "2.0",
            "date": summary_date.isoformat(),
            "timezone": "Asia/Shanghai",
            "rangeStart": start_local.isoformat(),
            "rangeEnd": end_local.isoformat(),
            "sourceSystem": source_system,
            "tenantId": tenant_id,
            "metrics": metrics,
            "activity": {
                "runs": {
                    "total": int(metrics.get("total") or 0),
                    "hourly": hourly_runs,
                },
                "incidents": {
                    "total": int(incident_activity.get("total") or 0),
                    "hourly": incident_activity.get("hourly") or [],
                },
            },
            "generatedAt": datetime.now(timezone.utc).isoformat(),
        }
        self.store.save_daily_summary(summary_date, "Asia/Shanghai", source_system, tenant_id, summary)
        return summary

    def purge_expired_diagnostics(self) -> int:
        return self.store.purge_expired_diagnostics(datetime.now(timezone.utc))

    def _retention_loop(self) -> None:
        while not self._retention_stop.wait(self._retention_cleanup_interval_seconds):
            try:
                self.purge_expired_diagnostics()
            except Exception:
                # 后台清理失败不影响采集；数据库恢复后下一周期继续。
                continue


def _serialize_datetimes(value: Any) -> Any:
    if isinstance(value, datetime):
        return value.astimezone(timezone.utc).isoformat()
    if isinstance(value, list):
        return [_serialize_datetimes(item) for item in value]
    if isinstance(value, dict):
        return {key: _serialize_datetimes(item) for key, item in value.items()}
    return value


def _has_complete_hourly_activity(summary: dict[str, Any]) -> bool:
    activity = summary.get("activity")
    if not isinstance(activity, dict):
        return False
    for key in ("runs", "incidents"):
        section = activity.get(key)
        if not isinstance(section, dict):
            return False
        hourly = section.get("hourly")
        if not isinstance(hourly, list) or len(hourly) != 24:
            return False
    return True


def _run_trace_scope(snapshot: dict[str, Any]) -> tuple[str, str]:
    return (
        str(snapshot.get("scopeKind") or ""),
        str(snapshot.get("scopeId") or ""),
    )


def _scope_run_analysis(
    snapshot: dict[str, Any], analysis: dict[str, Any]
) -> dict[str, Any]:
    """Make provider IDs and stored analysis rows unique to one canonical run."""

    result = dict(analysis)
    canonical_run_key = str(snapshot["canonicalRunKey"])
    provider_id = str(result.get("analysisId") or result.get("answerId") or "")
    result["analysisId"] = str(
        uuid.uuid5(uuid.NAMESPACE_URL, f"{canonical_run_key}|{provider_id}")
    )
    result["canonicalRunKey"] = canonical_run_key
    result["scopeKind"] = snapshot["scopeKind"]
    result["scopeId"] = snapshot["scopeId"]
    result["sourceSystem"] = snapshot["sourceSystem"]
    result["environment"] = snapshot["environment"]
    result["runId"] = snapshot["runId"]
    result["attemptId"] = snapshot["attemptId"]
    return result


def _incident_correlation_id(
    source_system: str,
    environment: str,
    scope_kind: str,
    scope_id: str,
    fingerprint: str,
) -> str:
    seed = "|".join((source_system, environment, scope_kind, scope_id, fingerprint))
    return f"incident:{hashlib.sha256(seed.encode('utf-8')).hexdigest()}"


def _event_evidence(event: dict[str, Any]) -> dict[str, Any]:
    payload = event.get("payload") or {}
    event_type = str(event.get("type") or "")
    if event_type == "run.artifact":
        preview = payload.get("analysisPreview")
        preview = preview if isinstance(preview, dict) else {}
        return omit_internal_storage_fields(
            {
                "eventId": event.get("eventId"),
                "sequence": event.get("sequence"),
                "type": event_type,
                "occurredAt": event.get("occurredAt"),
                "extensions": _event_execution_extensions(event),
                "payload": {
                    "fileId": str(payload.get("fileId") or "")[:32],
                    "artifactRef": str(payload.get("artifactRef") or "")[:128],
                    "displayName": str(payload.get("displayName") or "")[:255],
                    "role": str(payload.get("role") or "")[:64],
                    "contentType": str(payload.get("contentType") or "")[:128],
                    "size": payload.get("size") if isinstance(payload.get("size"), int) else 0,
                    "sha256": str(payload.get("sha256") or "")[:64],
                    "analysisPreview": {
                        "status": str(preview.get("status") or "unavailable")[:32],
                        "reason": str(preview.get("reason") or "")[:128],
                        "kind": str(preview.get("kind") or "")[:32],
                        "truncated": bool(preview.get("truncated")),
                        "text": str(preview.get("text") or "")[:98_304],
                        "structure": preview.get("structure")
                        if isinstance(preview.get("structure"), dict)
                        else {},
                    },
                },
            }
        )
    return {
        "eventId": event.get("eventId"),
        "sequence": event.get("sequence"),
        "type": event.get("type"),
        "occurredAt": event.get("occurredAt"),
        "extensions": _event_execution_extensions(event),
        "payload": {
            key: str(payload.get(key) or "")[:2_000]
            for key in ("stepName", "message", "error", "errorCode")
            if payload.get(key) is not None
        },
    }


def _event_execution_extensions(event: dict[str, Any]) -> dict[str, str]:
    """Project only the trusted execution-location marker into Agent evidence."""

    extensions = event.get("extensions")
    if not isinstance(extensions, dict):
        return {}
    location = str(extensions.get("executionLocation") or "").strip().lower()
    if location not in {"desktop", "server", "container"}:
        return {}
    return {"executionLocation": location}


def _diagnostic_evidence(bundle: dict[str, Any]) -> dict[str, Any]:
    return omit_internal_storage_fields({
        "bundleId": bundle.get("bundleId"),
        "capturedAt": bundle.get("capturedAt"),
        "trigger": bundle.get("trigger"),
        "truncated": bool(bundle.get("truncated")),
        "error": {
            str(key): str(value)[:1_000]
            for key, value in list((bundle.get("error") or {}).items())[:20]
        },
        "steps": [
            {
                "stepId": step.get("stepId"),
                "name": str(step.get("name") or "")[:256],
                "status": step.get("status"),
                "message": str(step.get("message") or "")[:1_000],
            }
            for step in (bundle.get("steps") or [])[-12:]
        ],
        "logs": [
            {"level": log.get("level"), "message": str(log.get("message") or "")[:1_000]}
            for log in (bundle.get("logs") or [])[-20:]
        ],
    })


def _analysis_evidence(analysis: dict[str, Any]) -> dict[str, Any]:
    return omit_internal_storage_fields({
        key: analysis.get(key)
        for key in (
            "analysisId",
            "provider",
            "category",
            "confidence",
            "summary",
            "rootCause",
            "affectedArea",
            "reproduction",
            "fixPlan",
            "verificationPlan",
            "evidenceCoverage",
            "actionability",
            "investigationStage",
            "stopReason",
            "handoffReady",
            "suggestions",
            "safeToRetry",
            "evidence",
            "createdAt",
        )
    })


def _analysis_event_window(
    events: list[dict[str, Any]],
    *,
    limit: int = 64,
) -> list[dict[str, Any]]:
    """终态分析始终保留文件证据，同时保留最近的执行上下文。"""

    selected = list(events[-limit:])
    known_ids = {str(item.get("eventId") or "") for item in selected}
    missing_artifacts = [
        item
        for item in events
        if str(item.get("type") or "") == "run.artifact"
        and str(item.get("eventId") or "") not in known_ids
    ]
    if not missing_artifacts:
        return selected
    combined = [*missing_artifacts[-16:], *selected]
    return combined[-(limit + 16):]


def _incident_source_version(snapshot: dict[str, Any]) -> str:
    latest = snapshot.get("latest")
    source = latest.get("source") if isinstance(latest, dict) else None
    return str(source.get("version") or "") if isinstance(source, dict) else ""


def _run_failure_query(
    snapshot: dict[str, Any],
    events: list[dict[str, Any]],
    bundles: list[dict[str, Any]],
) -> str:
    candidates: list[Any] = [
        snapshot.get("message"),
        snapshot.get("errorCode"),
    ]
    for bundle in reversed(bundles[-2:]):
        if not isinstance(bundle, dict):
            continue
        error = bundle.get("error")
        if isinstance(error, dict):
            candidates.extend((error.get("message"), error.get("type"), error.get("code")))
        for step in reversed(bundle.get("steps") or []):
            if isinstance(step, dict) and str(step.get("status") or "") in {"failed", "partial"}:
                candidates.extend((step.get("name"), step.get("stepId")))
                break
    for event in reversed(events[-20:]):
        payload = event.get("payload") if isinstance(event, dict) else None
        if isinstance(payload, dict):
            candidates.extend(
                (payload.get("error"), payload.get("message"), payload.get("errorCode"))
            )
    for candidate in candidates:
        query = clean_user_text(candidate, limit=256)
        if query:
            return " ".join(query.split())
    return ""


def _runtime_fallback_reason(exc: Exception) -> str:
    if isinstance(exc, QueueFullError):
        return "runtime_queue_full"
    if isinstance(exc, TimeoutError):
        return "runtime_timeout"
    return "runtime_task_failed"


def _knowledge_evidence(item: dict[str, Any]) -> dict[str, Any]:
    """Expose only reviewed resolution facts; never raw evidence or locators."""

    remediation = item.get("remediation")
    return {
        "knowledgeId": str(item.get("itemId") or ""),
        "title": str(item.get("title") or "")[:256],
        "diagnosis": str(item.get("diagnosis") or "")[:2_000],
        "remediation": [str(value)[:1_000] for value in remediation[:20]]
        if isinstance(remediation, list)
        else [],
        "confidence": float(item.get("confidence") or 0),
        "sourceVersion": str(item.get("sourceVersion") or "")[:64],
        "verificationStatus": "passed",
        "status": "active",
    }

from __future__ import annotations

import queue
import hashlib
import re
import threading
import time
from typing import Any

from .broker import SourceInvestigationBroker
from .contracts import SourceInvestigationCreate


class AnalysisInvestigationProjector:
    """Projects completed cloud analyses into durable source-inspection jobs.

    It observes the public in-process event hub and uses only ObserverService's
    read API. ObserverService therefore remains unaware of this optional layer.
    """

    def __init__(
        self,
        service: Any,
        broker: SourceInvestigationBroker,
        *,
        reconcile_interval_seconds: float = 30.0,
        reconcile_batch_size: int = 200,
    ) -> None:
        self._service = service
        self._broker = broker
        self._reconcile_interval_seconds = max(1.0, float(reconcile_interval_seconds))
        self._reconcile_batch_size = max(1, min(2_000, int(reconcile_batch_size)))
        self._next_reconcile_at = 0.0
        self._subscriber: queue.Queue[dict[str, Any]] | None = None
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._subscriber = self._service.hub.subscribe()
        self._stop.clear()
        self._thread = threading.Thread(
            target=self._run,
            name="run-observer-source-investigation-projector",
            daemon=True,
        )
        self._thread.start()

    def reconcile_persisted_analyses(self) -> dict[str, int]:
        """Idempotently recover projection signals lost by the in-process hub.

        Cloud analyses are the durable outbox.  The broker's deterministic key
        is the acknowledgement: a repeated sweep is a no-op for already
        projected analyses.  This avoids a second non-atomic outbox table while
        retaining restart and queue-overflow recovery.
        """

        stats = {"scanned": 0, "created": 0, "skipped": 0, "failed": 0}
        store = getattr(self._service, "store", None)
        if store is None:
            return stats
        run_items = store.list_recent_analyses(self._reconcile_batch_size)
        incident_items = store.list_recent_incident_analyses(self._reconcile_batch_size)
        for analysis in (*run_items, *incident_items):
            if not isinstance(analysis, dict) or _is_interactive_analysis(analysis):
                stats["skipped"] += 1
                continue
            signal = _signal_from_persisted_analysis(analysis)
            if signal is None:
                stats["skipped"] += 1
                continue
            stats["scanned"] += 1
            try:
                result = self.project_signal(signal)
            except Exception:
                stats["failed"] += 1
                continue
            if result and result.get("created"):
                stats["created"] += 1
        return stats

    def close(self) -> None:
        self._stop.set()
        subscriber = self._subscriber
        if subscriber is not None:
            self._service.hub.unsubscribe(subscriber)
        thread = self._thread
        if thread and thread is not threading.current_thread():
            thread.join(timeout=3)
        self._thread = None
        self._subscriber = None

    def project_signal(self, signal: dict[str, Any]) -> dict[str, Any] | None:
        kind = signal.get("kind")
        if kind == "analysis.ready":
            request = self._run_request(signal)
        else:
            # LuenThai Agent is a business-module failure analyzer. Generic
            # renderer/backend incidents remain in the cloud incident view and
            # are not automatically dispatched to a source workspace.
            return None
        return self._broker.create(request) if request else None

    def create_for_run(
        self, canonical_run_key: str, analysis_id: str = ""
    ) -> dict[str, Any] | None:
        """Create/backfill a job from a trusted persisted run and analysis."""
        detail = self._service.get_run_detail_by_key(canonical_run_key)
        if not detail:
            return None
        run = detail.get("run") or {}
        analysis = _select_analysis(detail.get("analyses") or [], analysis_id)
        if not analysis:
            return None
        signal = {
            "kind": "analysis.ready",
            "sourceSystem": str(run.get("sourceSystem") or ""),
            "environment": str(run.get("environment") or ""),
            "runId": str(run.get("runId") or ""),
            "canonicalRunKey": canonical_run_key,
            "analysisId": str(analysis.get("analysisId") or ""),
        }
        return self.project_signal(signal)

    def create_for_incident(
        self,
        source_system: str,
        environment: str,
        scope_kind: str,
        scope_id: str,
        fingerprint: str,
        analysis_id: str = "",
    ) -> dict[str, Any] | None:
        """Create/backfill a job from a trusted persisted incident analysis."""
        detail = self._service.get_incident_detail(
            source_system, environment, scope_kind, scope_id, fingerprint
        )
        if not detail:
            return None
        analysis = _select_analysis(detail.get("analyses") or [], analysis_id)
        if not analysis:
            return None
        return self.project_signal(
            {
                "kind": "incident.analysis.ready",
                "sourceSystem": source_system,
                "environment": environment,
                "scopeKind": scope_kind,
                "scopeId": scope_id,
                "fingerprint": fingerprint,
                "analysisId": str(analysis.get("analysisId") or ""),
            }
        )

    def _run(self) -> None:
        while not self._stop.is_set():
            now = time.monotonic()
            if now >= self._next_reconcile_at:
                try:
                    self.reconcile_persisted_analyses()
                except Exception:
                    # A sweep is best-effort per iteration. The next interval
                    # reads the same durable analysis rows again.
                    pass
                self._next_reconcile_at = now + self._reconcile_interval_seconds
            subscriber = self._subscriber
            if subscriber is None:
                return
            try:
                signal = subscriber.get(timeout=0.5)
            except queue.Empty:
                continue
            try:
                self.project_signal(signal)
            except Exception:
                # A durable cloud analysis remains queryable and can be retried
                # through the typed internal create endpoint. Never take down
                # the Observer event fan-out because an optional projection failed.
                continue

    def _run_request(self, signal: dict[str, Any]) -> SourceInvestigationCreate | None:
        source = str(signal.get("sourceSystem") or "")
        environment = str(signal.get("environment") or "")
        run_id = str(signal.get("runId") or "")
        canonical_run_key = str(signal.get("canonicalRunKey") or "")
        analysis_id = str(signal.get("analysisId") or "")
        if not all((source, environment, run_id, canonical_run_key, analysis_id)):
            return None
        detail = self._service.get_run_detail_by_key(canonical_run_key)
        if not detail:
            return None
        run = detail.get("run") or {}
        analysis = _find_analysis(detail.get("analyses") or [], analysis_id)
        if (
            not analysis
            or not _is_business_failure_run(run)
            or not _analysis_ready_for_local_handoff(analysis)
        ):
            return None
        scope_kind, scope_id = _run_scope(run)
        references = [
            {"kind": "run", "refId": canonical_run_key, "label": "canonical run"},
            {"kind": "analysis", "refId": analysis_id, "label": "cloud analysis"},
        ]
        references.extend(
            {
                "kind": "event",
                "refId": str(event.get("eventId") or ""),
                "label": str(event.get("type") or "event")[:256],
            }
            for event in (detail.get("events") or [])[-25:]
            if event.get("eventId")
        )
        return SourceInvestigationCreate.model_validate(
            {
                "idempotencyKey": _idempotency(
                    source,
                    environment,
                    scope_kind,
                    scope_id,
                    canonical_run_key,
                    analysis_id,
                ),
                "sourceSystem": source,
                "environment": environment,
                "scopeKind": scope_kind,
                "scopeId": scope_id,
                "module": str(run.get("moduleId") or "unknown")[:128],
                "subjectRef": {
                    "kind": "run",
                    "runId": run_id,
                    "canonicalRunKey": canonical_run_key,
                    "attemptId": str(run.get("attemptId") or "")[:128],
                    "analysisId": analysis_id,
                },
                "cloudAnalysis": _cloud_analysis(analysis, analysis_id),
                "failureEvidence": _run_failure_evidence(run, detail),
                "evidenceFiles": _run_evidence_files(detail),
                "references": references,
                "reviewerUserId": str(run.get("ownerUserId") or "")[:128],
            }
        )

    def _incident_request(self, signal: dict[str, Any]) -> SourceInvestigationCreate | None:
        source = str(signal.get("sourceSystem") or "")
        environment = str(signal.get("environment") or "")
        scope_kind = str(signal.get("scopeKind") or "")
        scope_id = str(signal.get("scopeId") or "")
        fingerprint = str(signal.get("fingerprint") or "")
        analysis_id = str(signal.get("analysisId") or "")
        if not all((source, environment, scope_kind, scope_id, fingerprint, analysis_id)):
            return None
        detail = self._service.get_incident_detail(
            source, environment, scope_kind, scope_id, fingerprint
        )
        if not detail:
            return None
        incident = detail.get("incident") or {}
        analysis = _find_analysis(detail.get("analyses") or [], analysis_id)
        if not analysis:
            return None
        references = [
            {"kind": "incident", "refId": fingerprint, "label": "incident fingerprint"},
            {"kind": "analysis", "refId": analysis_id, "label": "cloud analysis"},
        ]
        references.extend(
            {
                "kind": "incident",
                "refId": str(item.get("incidentId") or ""),
                "label": "occurrence",
            }
            for item in (detail.get("occurrences") or [])[-25:]
            if item.get("incidentId")
        )
        return SourceInvestigationCreate.model_validate(
            {
                "idempotencyKey": _idempotency(
                    source,
                    environment,
                    scope_kind,
                    scope_id,
                    fingerprint,
                    analysis_id,
                ),
                "sourceSystem": source,
                "environment": environment,
                "scopeKind": scope_kind,
                "scopeId": scope_id,
                "module": str(incident.get("component") or "system")[:128],
                "subjectRef": {
                    "kind": "incident",
                    "fingerprint": fingerprint,
                    "analysisId": analysis_id,
                },
                "cloudAnalysis": _cloud_analysis(analysis, analysis_id),
                "failureEvidence": _incident_failure_evidence(incident, detail),
                "references": references,
            }
        )


def _run_scope(run: dict[str, Any]) -> tuple[str, str]:
    trusted_kind = str(run.get("scopeKind") or "")
    trusted_id = str(run.get("scopeId") or "")
    if trusted_kind in {"tenant", "owner", "instance"} and trusted_id:
        return trusted_kind, trusted_id
    if str(run.get("tenantId") or ""):
        return "tenant", str(run["tenantId"])
    if str(run.get("ownerUserId") or ""):
        return "owner", str(run["ownerUserId"])
    return "instance", str(run.get("instanceId") or "unknown-instance")


def _find_analysis(items: list[dict[str, Any]], analysis_id: str) -> dict[str, Any] | None:
    for item in reversed(items):
        if str(item.get("analysisId") or "") == analysis_id:
            return item
    return None


def _select_analysis(
    items: list[dict[str, Any]], analysis_id: str
) -> dict[str, Any] | None:
    candidates = [item for item in items if isinstance(item, dict)]
    if analysis_id:
        return _find_analysis(candidates, analysis_id)
    for item in reversed(candidates):
        if (
            str(item.get("analysisId") or "")
            and str(item.get("category") or "") != "interactive"
            and str(item.get("kind") or "") != "assistant"
        ):
            return item
    return None


def _is_interactive_analysis(analysis: dict[str, Any]) -> bool:
    return (
        str(analysis.get("category") or "") == "interactive"
        or str(analysis.get("kind") or "") == "assistant"
    )


def _signal_from_persisted_analysis(
    analysis: dict[str, Any],
) -> dict[str, Any] | None:
    analysis_id = str(analysis.get("analysisId") or "")
    source = str(analysis.get("sourceSystem") or "")
    environment = str(analysis.get("environment") or "")
    if not all((analysis_id, source, environment)):
        return None
    canonical_run_key = str(analysis.get("canonicalRunKey") or "")
    run_id = str(analysis.get("runId") or "")
    if canonical_run_key and run_id:
        return {
            "kind": "analysis.ready",
            "sourceSystem": source,
            "environment": environment,
            "runId": run_id,
            "canonicalRunKey": canonical_run_key,
            "analysisId": analysis_id,
        }
    # Generic frontend/backend incidents are retained for cloud observability,
    # but they are intentionally not projected to the local business-failure
    # queue. Only a persisted automation run can provide the business module,
    # terminal classification and controlled input/result file manifest.
    return None


def _cloud_analysis(analysis: dict[str, Any], analysis_id: str) -> dict[str, Any]:
    raw_confidence = analysis.get("confidence")
    try:
        confidence = min(1.0, max(0.0, float(raw_confidence))) if raw_confidence is not None else None
    except (TypeError, ValueError):
        confidence = None
    raw_recommendations = analysis.get("suggestions") or analysis.get("recommendations") or []
    recommendations = raw_recommendations if isinstance(raw_recommendations, list) else [raw_recommendations]
    return {
        "analysisId": analysis_id,
        "provider": str(analysis.get("provider") or "")[:64],
        "summary": str(analysis.get("summary") or "Cloud analysis completed; inspect local source references."),
        "severity": str(analysis.get("severity") or "")[:64],
        "category": str(analysis.get("category") or "")[:128],
        "rootCause": str(analysis.get("rootCause") or "")[:8_000],
        "affectedArea": str(analysis.get("affectedArea") or "")[:2_000],
        "reproduction": analysis.get("reproduction") or [],
        "fixPlan": analysis.get("fixPlan") or [],
        "verificationPlan": analysis.get("verificationPlan") or [],
        "recommendations": recommendations[:20],
        "confidence": confidence,
        "evidenceCoverage": analysis.get("evidenceCoverage") or {},
        "actionability": analysis.get("actionability") or {},
        "investigationStage": str(analysis.get("investigationStage") or "")[:64],
        "stopReason": str(analysis.get("stopReason") or "")[:128],
        "handoffReady": True,
    }


def _analysis_ready_for_local_handoff(analysis: dict[str, Any]) -> bool:
    coverage = analysis.get("evidenceCoverage")
    actionability = analysis.get("actionability")
    return bool(
        analysis.get("provider") == "http-agent"
        and analysis.get("handoffReady") is True
        and str(analysis.get("summary") or "").strip()
        and isinstance(coverage, dict)
        and coverage.get("status") == "complete"
        and coverage.get("localProbe") in {"fulfilled", "not_applicable"}
        and isinstance(actionability, dict)
        and _actionability_score(actionability) >= 0.55
        and actionability.get("recommendedAction") == "local_source_review"
        and actionability.get("codeReviewRecommended") is True
        and analysis.get("investigationStage") == "source_correlation"
        and int(coverage.get("artifactUnavailableCount") or 0) == 0
        and int(coverage.get("artifactReadyCount") or 0)
        == int(coverage.get("artifactCount") or 0)
    )


def _actionability_score(value: dict[str, Any]) -> float:
    try:
        return min(1.0, max(0.0, float(value.get("score") or 0)))
    except (TypeError, ValueError):
        return 0.0


def _run_failure_evidence(
    run: dict[str, Any], detail: dict[str, Any]
) -> dict[str, Any]:
    events = [item for item in (detail.get("events") or []) if isinstance(item, dict)]
    terminal = next(
        (
            item
            for item in reversed(events)
            if str(item.get("type") or "")
            in {"run.failed", "run.partial", "run.interrupted"}
        ),
        events[-1] if events else {},
    )
    payload = terminal.get("payload") if isinstance(terminal.get("payload"), dict) else {}
    error_type = str(
        payload.get("errorType")
        or payload.get("errorCode")
        or payload.get("name")
        or terminal.get("type")
        or ""
    )
    message = str(
        payload.get("message")
        or payload.get("error")
        or run.get("message")
        or ""
    )
    stack = str(payload.get("stackSummary") or payload.get("stack") or "")
    return {
        "errorType": error_type,
        "message": message,
        "normalizedStackSymbols": _normalized_stack_symbols(stack),
        "failedStep": str(
            payload.get("stepName")
            or payload.get("stepId")
            or run.get("currentStepName")
            or run.get("currentStepId")
            or ""
        ),
        "fingerprint": str(
            payload.get("fingerprint") or run.get("errorFingerprint") or ""
        ),
        "correlationId": str(run.get("canonicalRunKey") or run.get("runId") or ""),
        "occurredAt": terminal.get("occurredAt") or run.get("finishedAt") or run.get("lastEventAt"),
        "diagnosticEvidence": _run_diagnostic_evidence(detail),
    }


def _run_diagnostic_evidence(detail: dict[str, Any]) -> list[str]:
    """Flatten the helper's bounded, redacted diagnostic bundle for the Agent."""

    output: list[str] = []
    bundles = [
        item for item in (detail.get("diagnostics") or []) if isinstance(item, dict)
    ][-2:]
    for bundle in bundles:
        for step in (bundle.get("steps") or [])[-40:]:
            if not isinstance(step, dict):
                continue
            status = str(step.get("status") or "")
            name = str(step.get("name") or step.get("stepId") or "step")
            message = str(step.get("message") or "")
            if status in {"failed", "partial"} or message:
                output.append(f"step {status} {name}: {message}".strip())
        for log in (bundle.get("logs") or [])[-80:]:
            if not isinstance(log, dict):
                continue
            output.append(
                " ".join(
                    part for part in (
                        str(log.get("occurredAt") or ""),
                        str(log.get("level") or "info"),
                        str(log.get("stepId") or ""),
                        str(log.get("message") or ""),
                    ) if part
                )
            )
        error = bundle.get("error") if isinstance(bundle.get("error"), dict) else {}
        if error:
            output.append(
                "error " + " ".join(
                    str(error.get(key) or "")
                    for key in ("name", "code", "message")
                    if error.get(key)
                )
            )
    return output[-120:]


def _incident_failure_evidence(
    incident: dict[str, Any], detail: dict[str, Any]
) -> dict[str, Any]:
    latest = incident.get("latest") if isinstance(incident.get("latest"), dict) else {}
    details = latest.get("details") if isinstance(latest.get("details"), dict) else {}
    occurrences = [
        item for item in (detail.get("occurrences") or []) if isinstance(item, dict)
    ]
    occurrence = occurrences[-1] if occurrences else {}
    stack = str(
        latest.get("stackSummary")
        or details.get("stack")
        or occurrence.get("stackSummary")
        or ""
    )
    return {
        "errorType": str(
            details.get("name") or incident.get("kind") or occurrence.get("kind") or ""
        ),
        "message": str(
            incident.get("message")
            or latest.get("message")
            or occurrence.get("message")
            or ""
        ),
        "normalizedStackSymbols": _normalized_stack_symbols(stack),
        "failedStep": str(
            details.get("failedStep")
            or details.get("reason")
            or incident.get("component")
            or ""
        ),
        "fingerprint": str(incident.get("fingerprint") or ""),
        "correlationId": str(
            incident.get("latestIncidentId")
            or occurrence.get("incidentId")
            or incident.get("fingerprint")
            or ""
        ),
        "occurredAt": (
            occurrence.get("occurredAt")
            or latest.get("occurredAt")
            or incident.get("lastSeenAt")
        ),
    }


def _is_business_failure_run(run: dict[str, Any]) -> bool:
    """Only failed business runs are eligible for local Agent analysis."""

    outcome = str(run.get("outcomeCategory") or "").strip().lower()
    policy = str(run.get("analysisPolicy") or "").strip().lower()
    status = str(run.get("status") or "").strip().lower()
    if outcome in {"user_stopped", "business_incomplete", "success", "running"}:
        return False
    if policy and policy != "automatic":
        return False
    return outcome in {"technical_failure", "needs_review"} or status in {
        "failed",
        "partial",
        "interrupted",
    }


def _run_evidence_files(detail: dict[str, Any]) -> list[dict[str, Any]]:
    """Extract bounded opaque file references from trusted run.artifact events."""

    output: list[dict[str, Any]] = []
    seen: set[str] = set()
    for event in detail.get("events") or []:
        if not isinstance(event, dict) or str(event.get("type") or "") != "run.artifact":
            continue
        payload = event.get("payload")
        if not isinstance(payload, dict):
            continue
        if (
            str(payload.get("displayName") or "").lower().endswith(".pdf")
            or str(payload.get("contentType") or "").lower() == "application/pdf"
        ):
            continue
        file_id = str(payload.get("fileId") or "").strip()
        reference = str(payload.get("artifactRef") or "").strip()
        if not re.fullmatch(r"[1-9][0-9]{0,18}", file_id):
            continue
        if reference != f"tos-download-center:file:{file_id}" or file_id in seen:
            continue
        raw_name = str(payload.get("displayName") or "business-file")
        file_name = re.split(r"[\\/]", raw_name)[-1][:255] or "business-file"
        raw_role = str(payload.get("role") or "result").strip().lower()
        role = raw_role if re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}", raw_role) else "result"
        raw_size = payload.get("size")
        size = raw_size if isinstance(raw_size, int) and not isinstance(raw_size, bool) else 0
        raw_hash = str(payload.get("sha256") or "").strip().lower()
        output.append(
            {
                "fileId": file_id,
                "refId": reference,
                "fileName": file_name,
                "role": role,
                "contentType": str(payload.get("contentType") or "application/octet-stream")[:128],
                "size": max(0, min(1_073_741_824, size)),
                "sha256": raw_hash if re.fullmatch(r"[a-f0-9]{64}", raw_hash) else "",
            }
        )
        seen.add(file_id)
        if len(output) >= 128:
            break
    return output


_STACK_SYMBOL = re.compile(
    r"(?:\bat\s+)?([A-Za-z_$<>][A-Za-z0-9_.$<>:-]{0,255})(?:\s*\(|\b)"
)


def _normalized_stack_symbols(stack: str) -> list[str]:
    output: list[str] = []
    for line in str(stack or "").splitlines()[:64]:
        candidate = line.strip()
        if candidate.lower().startswith("at "):
            candidate = candidate[3:].lstrip()
        match = _STACK_SYMBOL.search(candidate)
        if not match:
            continue
        symbol = match.group(1)
        if symbol.lower() in {"at", "file", "http", "https"} or symbol in output:
            continue
        output.append(symbol)
        if len(output) >= 64:
            break
    return output


def _idempotency(
    source: str,
    environment: str,
    scope_kind: str,
    scope_id: str,
    subject_key: str,
    analysis_id: str,
) -> str:
    seed = (
        f"{source}|{environment}|{scope_kind}|{scope_id}|{subject_key}|{analysis_id}"
    )
    return "cloud-analysis:" + hashlib.sha256(seed.encode("utf-8")).hexdigest()

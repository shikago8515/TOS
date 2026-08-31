from __future__ import annotations

import threading
from typing import Any

from ..analyzer import Analyzer, build_analyzer
from ..incident_analyzer import IncidentAnalyzer, build_incident_analyzer
from .contracts import ModelConfigSnapshot


class AnalyzerManager:
    """Atomically swaps the run and incident analyzers built from one config snapshot."""

    def __init__(self, initial: ModelConfigSnapshot) -> None:
        self._lock = threading.RLock()
        self._snapshot = initial
        self._run: Analyzer
        self._incident: IncidentAnalyzer
        self._run, self._incident = self._build(initial)

    @staticmethod
    def _build(snapshot: ModelConfigSnapshot) -> tuple[Analyzer, IncidentAnalyzer]:
        return (
            build_analyzer(
                snapshot.provider,
                snapshot.endpoint,
                snapshot.apiKey,
                snapshot.model,
                timeout_seconds=snapshot.timeoutSeconds,
            ),
            build_incident_analyzer(
                snapshot.provider,
                snapshot.endpoint,
                snapshot.apiKey,
                snapshot.model,
                timeout_seconds=snapshot.timeoutSeconds,
            ),
        )

    def apply(self, snapshot: ModelConfigSnapshot) -> None:
        run, incident = self._build(snapshot)
        with self._lock:
            self._snapshot, self._run, self._incident = snapshot, run, incident

    def current(self) -> tuple[ModelConfigSnapshot, Analyzer, IncidentAnalyzer]:
        with self._lock:
            return self._snapshot, self._run, self._incident


class DynamicAnalyzer:
    name = "dynamic-analyzer"

    def __init__(self, manager: AnalyzerManager) -> None:
        self._manager = manager

    def analyze(self, snapshot: dict[str, Any], events: list[dict[str, Any]], bundles: list[dict[str, Any]]) -> dict[str, Any]:
        return self._manager.current()[1].analyze(snapshot, events, bundles)

    def analyze_for_runtime(self, snapshot: dict[str, Any], events: list[dict[str, Any]], bundles: list[dict[str, Any]]) -> dict[str, Any]:
        analyzer = self._manager.current()[1]
        method = getattr(analyzer, "analyze_for_runtime", analyzer.analyze)
        return method(snapshot, events, bundles)

    def answer(self, question: str, snapshot: dict[str, Any], events: list[dict[str, Any]], bundles: list[dict[str, Any]], analyses: list[dict[str, Any]]) -> dict[str, Any]:
        return self._manager.current()[1].answer(question, snapshot, events, bundles, analyses)

    def model_identity(self) -> dict[str, Any]:
        snapshot, analyzer, _incident = self._manager.current()
        method = getattr(analyzer, "model_identity", None)
        if callable(method):
            return dict(method())
        return {
            "configured": False,
            "provider": str(snapshot.provider or "rules"),
            "model": str(snapshot.model or ""),
        }

    def plan_monitor_turn(
        self, question: str, history: list[dict[str, str]]
    ) -> dict[str, Any]:
        _snapshot, analyzer, _incident = self._manager.current()
        method = getattr(analyzer, "plan_monitor_turn", None)
        if not callable(method):
            return {
                "ok": False,
                "status": "unavailable",
                "reason": "model_unavailable",
                "phase": "routing",
                **self.model_identity(),
                "durationMs": 0,
                "usage": {},
            }
        return dict(method(question, history))

    def answer_monitor_turn(
        self,
        question: str,
        history: list[dict[str, str]],
        monitor_context: dict[str, Any],
    ) -> dict[str, Any]:
        _snapshot, analyzer, _incident = self._manager.current()
        method = getattr(analyzer, "answer_monitor_turn", None)
        if not callable(method):
            return {
                "ok": False,
                "status": "unavailable",
                "reason": "model_unavailable",
                "phase": "grounded_answer",
                **self.model_identity(),
                "durationMs": 0,
                "usage": {},
            }
        return dict(method(question, history, monitor_context))

    def answer_helper_evidence(
        self,
        question: str,
        snapshot: dict[str, Any],
        events: list[dict[str, Any]],
        bundles: list[dict[str, Any]],
    ) -> dict[str, Any]:
        _snapshot, analyzer, _incident = self._manager.current()
        method = getattr(analyzer, "answer_helper_evidence", None)
        if not callable(method):
            return {
                "ok": False,
                "status": "unavailable",
                "reason": "model_unavailable",
                "phase": "evidence_analysis",
                **self.model_identity(),
                "durationMs": 0,
                "usage": {},
            }
        return dict(method(question, snapshot, events, bundles))

    def monitor_agent_step(
        self,
        question: str,
        history: list[dict[str, str]],
        tool_schemas: list[dict[str, Any]],
        facts: dict[str, Any],
        step: int,
    ) -> dict[str, Any]:
        _snapshot, analyzer, _incident = self._manager.current()
        method = getattr(analyzer, "monitor_agent_step", None)
        if not callable(method):
            return {
                "ok": False,
                "status": "unavailable",
                "reason": "model_unavailable",
                "phase": "agent_step",
                **self.model_identity(),
                "durationMs": 0,
                "usage": {},
            }
        return dict(method(question, history, tool_schemas, facts, step))


class DynamicIncidentAnalyzer:
    name = "dynamic-incident-analyzer"

    def __init__(self, manager: AnalyzerManager) -> None:
        self._manager = manager

    def analyze_incident(self, snapshot: dict[str, Any], occurrences: list[dict[str, Any]]) -> dict[str, Any]:
        return self._manager.current()[2].analyze_incident(snapshot, occurrences)

    def analyze_incident_for_runtime(self, snapshot: dict[str, Any], occurrences: list[dict[str, Any]]) -> dict[str, Any]:
        analyzer = self._manager.current()[2]
        method = getattr(analyzer, "analyze_incident_for_runtime", analyzer.analyze_incident)
        return method(snapshot, occurrences)

    def answer_incident(self, question: str, snapshot: dict[str, Any], occurrences: list[dict[str, Any]], analyses: list[dict[str, Any]]) -> dict[str, Any]:
        return self._manager.current()[2].answer_incident(question, snapshot, occurrences, analyses)

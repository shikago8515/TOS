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

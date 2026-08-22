from __future__ import annotations

import json
import time
from typing import Any

import httpx

from agent_runtime import AgentContext, ProviderError, ProviderResult, ToolGateway

from .analyzer import Analyzer, _is_server_execution
from .incident_analyzer import IncidentAnalyzer
from .read_tools import LOCAL_EVIDENCE_TOOL


class AnalyzerAgentProvider:
    """Host adapter that exposes the existing analyzer through agent_runtime.

    The provider may ask the host for scoped, read-only local evidence. The
    runtime binds every call to trusted task metadata before it reaches the
    desktop-helper broker; the remote model never receives filesystem access.
    """

    name = "run-observer-analyzer"

    def __init__(self, analyzer: Analyzer) -> None:
        self.analyzer = analyzer

    def invoke(
        self,
        context: AgentContext,
        *,
        tools: ToolGateway,
        deadline: float,
    ) -> ProviderResult:
        evidence = self._decode_evidence(context.evidence)
        snapshot = self._single(evidence, "run.snapshot")
        events = evidence.get("run.event", [])
        bundles = evidence.get("run.diagnostic", [])
        analyses = evidence.get("run.analysis", [])
        knowledge_items = evidence.get("knowledge.item", [])
        if knowledge_items:
            snapshot = {**snapshot, "verifiedKnowledge": knowledge_items}
        mode = str(context.payload.get("mode") or "analysis")
        tool_pages = (
            []
            if _is_server_execution(events)
            else self._read_local_pages(context, tools, deadline, mode)
        )
        for page in tool_pages:
            bundle = self._page_as_diagnostic(page)
            if bundle:
                bundles.append(bundle)
        try:
            if mode == "analysis":
                analyze = getattr(self.analyzer, "analyze_for_runtime", self.analyzer.analyze)
                output = analyze(snapshot, events, bundles)
            elif mode == "assistant":
                question = str(context.payload.get("question") or "").strip()
                if not question:
                    raise ProviderError("assistant question is empty", code="invalid_question")
                output = self.analyzer.answer(question, snapshot, events, bundles, analyses)
            else:
                raise ProviderError(f"unsupported analyzer mode: {mode}", code="invalid_mode")
        except ProviderError:
            raise
        except (httpx.TimeoutException, httpx.NetworkError) as exc:
            raise ProviderError(str(exc), code="analyzer_transport", retryable=True) from exc
        except Exception as exc:
            raise ProviderError(str(exc), code="analyzer_failure", retryable=False) from exc
        return ProviderResult(
            output=output,
            provider_metadata={
                "mode": mode,
                "toolAccess": "read-only-scoped",
                "localEvidencePages": len(tool_pages),
                "localEvidenceStatuses": [str(item.get("status") or "unknown") for item in tool_pages],
            },
        )

    @staticmethod
    def _read_local_pages(
        context: AgentContext,
        tools: ToolGateway,
        deadline: float,
        mode: str,
    ) -> list[dict[str, Any]]:
        status = str(context.metadata.get("status") or "")
        component = str(context.metadata.get("moduleId") or "")
        if status not in {"failed", "partial", "interrupted"} or not component:
            return []
        # Business-incomplete/user-stopped records already carry the bounded
        # facts needed for follow-up and must not probe unrelated host logs.
        # Seeded UI demonstrations have no matching desktop helper identity.
        if str(context.metadata.get("outcomeCategory") or "") in {
            "business_incomplete",
            "user_stopped",
        } or str(context.metadata.get("sourceVersion") or "") == "ui-demo":
            return []
        question = str(context.payload.get("question") or "")
        request = {
            "sourceSystem": context.metadata.get("sourceSystem"),
            "environment": context.metadata.get("environment"),
            "instanceId": context.metadata.get("instanceId"),
            "tenantId": context.metadata.get("tenantId"),
            "ownerUserId": context.metadata.get("ownerUserId"),
            "runId": context.metadata.get("runId"),
            "attemptId": context.metadata.get("attemptId"),
            "component": component,
            "timeRange": {},
            "cursor": "",
            "direction": "both",
            "maxLines": 5000,
            "maxBytes": 2 * 1024 * 1024,
            "query": str(context.metadata.get("failureQuery") or "")[:256],
            "waitSeconds": min(8.0, max(0.0, deadline - time.monotonic() - 1.0)),
        }
        maximum_pages = 3 if mode == "assistant" and _asks_for_more_context(question) else 2
        pages = _read_paginated_local_pages(
            tools=tools,
            request=request,
            maximum_pages=maximum_pages,
        )
        if request["query"] and not _pages_have_evidence_lines(pages):
            pages.extend(
                _read_paginated_local_pages(
                    tools=tools,
                    request={**request, "query": "", "cursor": "", "direction": "both"},
                    maximum_pages=1,
                )
            )
        return pages

    @staticmethod
    def _page_as_diagnostic(page: dict[str, Any]) -> dict[str, Any] | None:
        evidence = page.get("evidence")
        if page.get("status") != "fulfilled" or not isinstance(evidence, dict):
            return None
        logs = []
        for line in evidence.get("lines") or []:
            if not isinstance(line, dict):
                continue
            logs.append(
                {
                    "level": str(line.get("level") or "info")[:16],
                    "message": str(line.get("message") or "")[:16_384],
                    "lineNumber": line.get("lineNumber"),
                    "sourceId": str(line.get("sourceId") or "")[:128],
                }
            )
        return {
            "bundleId": str(page.get("requestId") or ""),
            "collector": "local-helper-active-evidence",
            "logs": logs,
            "page": {
                "nextCursor": str(page.get("nextCursor") or ""),
                "previousCursor": str(page.get("previousCursor") or ""),
                "hasMore": bool(page.get("hasMore")),
                "returnedBytes": int(page.get("returnedBytes") or 0),
            },
        }

    @staticmethod
    def _decode_evidence(items: tuple[dict[str, Any], ...]) -> dict[str, list[dict[str, Any]]]:
        grouped: dict[str, list[dict[str, Any]]] = {}
        for item in items:
            content = item.get("content")
            try:
                decoded = json.loads(content) if isinstance(content, str) else content
            except (TypeError, ValueError):
                continue
            if isinstance(decoded, dict):
                grouped.setdefault(str(item.get("kind") or "unknown"), []).append(decoded)
        return grouped

    @staticmethod
    def _single(evidence: dict[str, list[dict[str, Any]]], kind: str) -> dict[str, Any]:
        values = evidence.get(kind) or []
        if not values:
            raise ProviderError(f"required evidence is missing: {kind}", code="missing_evidence")
        return values[-1]


class IncidentAgentProvider:
    """Incident analyzer with a scope-bound, read-only helper evidence bridge."""

    name = "run-observer-incident-analyzer"

    def __init__(self, analyzer: IncidentAnalyzer) -> None:
        self.analyzer = analyzer

    def invoke(
        self,
        context: AgentContext,
        *,
        tools: ToolGateway,
        deadline: float,
    ) -> ProviderResult:
        evidence = AnalyzerAgentProvider._decode_evidence(context.evidence)
        snapshot = AnalyzerAgentProvider._single(evidence, "incident.snapshot")
        occurrences = evidence.get("incident.occurrence", [])
        analyses = evidence.get("incident.analysis", [])
        knowledge_items = evidence.get("knowledge.item", [])
        if knowledge_items:
            snapshot = {**snapshot, "verifiedKnowledge": knowledge_items}
        mode = str(context.payload.get("mode") or "incident-analysis")
        local_pages = self._read_local_pages(context, tools, deadline, mode)
        for page in local_pages:
            occurrences.extend(self._page_as_occurrences(page))
        try:
            if mode == "incident-analysis":
                analyze = getattr(
                    self.analyzer,
                    "analyze_incident_for_runtime",
                    self.analyzer.analyze_incident,
                )
                output = analyze(snapshot, occurrences)
            elif mode == "incident-assistant":
                question = str(context.payload.get("question") or "").strip()
                if not question:
                    raise ProviderError("incident assistant question is empty", code="invalid_question")
                output = self.analyzer.answer_incident(
                    question, snapshot, occurrences, analyses
                )
            else:
                raise ProviderError(f"unsupported incident analyzer mode: {mode}", code="invalid_mode")
        except (httpx.TimeoutException, httpx.NetworkError) as exc:
            raise ProviderError(str(exc), code="incident_analyzer_transport", retryable=True) from exc
        except Exception as exc:
            raise ProviderError(str(exc), code="incident_analyzer_failure", retryable=False) from exc
        return ProviderResult(
            output=output,
            provider_metadata={
                "mode": mode,
                "toolAccess": "read-only-scoped",
                "localEvidencePages": len(local_pages),
                "localEvidenceStatuses": [str(item.get("status") or "unknown") for item in local_pages],
            },
        )

    @staticmethod
    def _read_local_pages(
        context: AgentContext,
        tools: ToolGateway,
        deadline: float,
        mode: str,
    ) -> list[dict[str, Any]]:
        component = str(context.metadata.get("component") or "")
        instance_id = str(context.metadata.get("instanceId") or "")
        if not component or not instance_id:
            return []
        request = {
            "sourceSystem": context.metadata.get("sourceSystem"),
            "environment": context.metadata.get("environment"),
            "instanceId": instance_id,
            "tenantId": context.metadata.get("tenantId"),
            "ownerUserId": context.metadata.get("ownerUserId"),
            "runId": context.metadata.get("runId"),
            "attemptId": context.metadata.get("attemptId"),
            "component": component,
            "timeRange": {
                "start": context.metadata.get("evidenceStartAt"),
                "end": context.metadata.get("evidenceEndAt"),
            },
            "cursor": "",
            "direction": "both",
            "maxLines": 5000,
            "maxBytes": 2 * 1024 * 1024,
            "query": str(context.metadata.get("failureQuery") or "")[:256],
            "waitSeconds": min(8.0, max(0.0, deadline - time.monotonic() - 1.0)),
        }
        question = str(context.payload.get("question") or "")
        maximum_pages = 3 if mode == "incident-assistant" and _asks_for_more_context(question) else 2
        pages = _read_paginated_local_pages(
            tools=tools,
            request=request,
            maximum_pages=maximum_pages,
        )
        if request["query"] and not _pages_have_evidence_lines(pages):
            pages.extend(
                _read_paginated_local_pages(
                    tools=tools,
                    request={**request, "query": "", "cursor": "", "direction": "both"},
                    maximum_pages=1,
                )
            )
        return pages

    @staticmethod
    def _page_as_occurrences(page: dict[str, Any]) -> list[dict[str, Any]]:
        evidence = page.get("evidence")
        if page.get("status") != "fulfilled" or not isinstance(evidence, dict):
            return []
        output: list[dict[str, Any]] = []
        for line in evidence.get("lines") or []:
            if not isinstance(line, dict):
                continue
            output.append(
                {
                    "message": str(line.get("message") or "")[:16_384],
                    "stackSummary": "",
                    "details": {
                        "extra": {
                            "collector": "local-helper-active-evidence",
                            "lineNumber": line.get("lineNumber"),
                            "sourceId": str(line.get("sourceId") or "")[:128],
                        }
                    },
                }
            )
        return output


def _read_paginated_local_pages(
    *,
    tools: ToolGateway,
    request: dict[str, Any],
    maximum_pages: int,
) -> list[dict[str, Any]]:
    """Follow one cursor direction without bouncing across consumed pages.

    The initial ``both`` request intentionally returns the failure-adjacent
    tail. That page exposes ``previousCursor`` for older evidence. Once a
    direction is selected, retain it so a backward page's newer cursor cannot
    send the reader back to evidence it already consumed.
    """

    pages: list[dict[str, Any]] = []
    pagination_direction = ""
    active_request = dict(request)
    for _ in range(max(0, maximum_pages)):
        try:
            page = tools.call(LOCAL_EVIDENCE_TOOL, active_request)
        except Exception:
            break
        if not isinstance(page, dict):
            break
        pages.append(page)
        if page.get("status") != "fulfilled" or not page.get("hasMore"):
            break

        if not pagination_direction:
            if str(page.get("previousCursor") or ""):
                pagination_direction = "before"
            elif str(page.get("nextCursor") or ""):
                pagination_direction = "after"
            else:
                break

        cursor_key = "previousCursor" if pagination_direction == "before" else "nextCursor"
        cursor = str(page.get(cursor_key) or "")
        if not cursor:
            break
        active_request = {
            **active_request,
            "cursor": cursor,
            "direction": pagination_direction,
        }
    return pages


def _pages_have_evidence_lines(pages: list[dict[str, Any]]) -> bool:
    for page in pages:
        evidence = page.get("evidence")
        if (
            page.get("status") == "fulfilled"
            and isinstance(evidence, dict)
            and any(isinstance(line, dict) for line in (evidence.get("lines") or []))
        ):
            return True
    return False


def _asks_for_more_context(question: str) -> bool:
    lowered = question.lower()
    return any(marker in lowered for marker in ("继续", "更多", "完整", "展开", "上下文", "more", "continue", "full log"))

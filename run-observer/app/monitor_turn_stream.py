from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from typing import Any, Callable

from agent_runtime import (
    AgentContext,
    AgentRuntime,
    AgentTask,
    ProviderError,
    ProviderResult,
    QueueFullError,
    ToolGateway,
)

from .monitor_conversations import (
    MonitorConversationArchived,
    MonitorConversationEvidencePermissionDenied,
    MonitorConversationNotFound,
    MonitorConversationService,
)
from .durable_evidence import (
    LOG_FILE_EXPORT_SOURCE_LIMIT,
    is_log_file_export_source_id,
    validated_log_file_export_filename,
)
from .evidence_broker import EvidenceBrokerError
from .evidence_contracts import EVIDENCE_RESPONSE_MAX_BYTES
from .redaction import omit_internal_storage_fields, redact_value
from .text_quality import clean_user_text


MONITOR_TURN_PROVIDER = "monitor-conversation-turn"
DEFAULT_MONITOR_TURN_TIMEOUT_SECONDS = 180.0
TERMINAL_EVENT_TYPES = frozenset({"turn.completed", "turn.failed"})
_RUNTIME_TERMINAL_EVENT_TYPES = frozenset(
    {"task.succeeded", "task.failed", "task.cancelled"}
)
_VISIBLE_EVENT_TYPES = frozenset(
    {
        "turn.queued",
        "turn.started",
        "tool.started",
        "tool.completed",
        "tool.failed",
        "model.started",
        "model.completed",
        "assistant.completed",
        "turn.completed",
        "turn.failed",
    }
)
_SAFE_AUTOMATION_SOURCE_ID = re.compile(
    r"^automation\.[A-Za-z0-9][A-Za-z0-9._-]{0,95}$"
)


class MonitorTurnRunNotFound(LookupError):
    pass


class MonitorTurnRunQueueFull(RuntimeError):
    pass


class MonitorConversationTurnProvider:
    """Agent Runtime adapter for one durable monitor-conversation turn.

    The provider deliberately returns a strict projection of ``ask``. Runtime
    traces therefore remain useful for replay without ever persisting the raw
    helper evidence page or its log lines.
    """

    name = MONITOR_TURN_PROVIDER

    def __init__(self, service: MonitorConversationService, append_event: Callable[..., None]) -> None:
        self._service = service
        self._append_event = append_event

    def invoke(
        self,
        context: AgentContext,
        *,
        tools: ToolGateway,
        deadline: float,
    ) -> ProviderResult:
        del tools, deadline
        payload = dict(context.payload or {})

        def emit(event_type: str, details: dict[str, Any]) -> None:
            if event_type not in _VISIBLE_EVENT_TYPES:
                return
            self._append_event(
                context.task_id,
                context.trace_id,
                event_type,
                _safe_event_details(event_type, details),
            )

        try:
            result = self._service.ask(
                str(payload.get("conversationId") or ""),
                tenant_id=str(payload.get("tenantId") or ""),
                requester_user_id=str(payload.get("requesterUserId") or ""),
                requester_name=str(payload.get("requesterName") or ""),
                question=str(payload.get("question") or ""),
                device_id=str(payload.get("deviceId") or ""),
                workspace_id=str(payload.get("workspaceId") or ""),
                date_from=_optional_datetime(payload.get("dateFrom")),
                date_to=_optional_datetime(payload.get("dateTo")),
                allow_evidence=payload.get("allowEvidence") is True,
                event_sink=emit,
            )
        except MonitorConversationEvidencePermissionDenied as exc:
            raise ProviderError(
                "evidence_permission_required",
                code="evidence_permission_required",
                retryable=False,
            ) from exc
        except MonitorConversationNotFound as exc:
            raise ProviderError(
                "conversation_not_found", code="conversation_not_found", retryable=False
            ) from exc
        except MonitorConversationArchived as exc:
            raise ProviderError(
                "conversation_archived", code="conversation_archived", retryable=False
            ) from exc
        except (TypeError, ValueError) as exc:
            code = _safe_error_code(str(exc), fallback="invalid_turn_request")
            raise ProviderError(code, code=code, retryable=False) from exc
        except Exception as exc:
            raise ProviderError(
                "monitor_turn_failed", code="monitor_turn_failed", retryable=False
            ) from exc

        safe_result = _safe_ask_result(result)
        emit("assistant.completed", _completion_payload(safe_result))
        return ProviderResult(output=safe_result)


class MonitorTurnRunService:
    """Submit and replay monitor turns using the existing durable Agent Runtime."""

    def __init__(
        self,
        runtime: AgentRuntime,
        *,
        timeout_seconds: float = DEFAULT_MONITOR_TURN_TIMEOUT_SECONDS,
    ) -> None:
        self._runtime = runtime
        configured_timeout = float(timeout_seconds)
        if configured_timeout <= 0:
            raise ValueError("monitor_turn_timeout_must_be_positive")
        self._timeout_seconds = configured_timeout

    def start(
        self,
        conversation_id: str,
        *,
        tenant_id: str,
        requester_user_id: str,
        requester_name: str,
        question: str,
        device_id: str = "",
        workspace_id: str = "",
        date_from: datetime | None = None,
        date_to: datetime | None = None,
        allow_evidence: bool = False,
    ) -> dict[str, Any]:
        conversation = _required(conversation_id, "conversation_required")
        tenant = _required(tenant_id, "tenant_required")
        requester = _required(requester_user_id, "requester_required")
        prompt = _required(question, "question_required")[:2000]
        task = AgentTask(
            provider=MONITOR_TURN_PROVIDER,
            task_id=_new_uuid(),
            correlation_id=conversation,
            scope_id=f"monitor:{tenant}:{requester}"[:512],
            # The actual Helper file wait is deliberately much shorter and
            # returns durable ``pending`` manifests.  This larger outer
            # safety budget covers model routing, the shared evidence wait,
            # persistence and SSE projection without turning a slow upload
            # into the former deterministic 45 second failure.
            timeout_seconds=self._timeout_seconds,
            max_attempts=1,
            payload={
                "conversationId": conversation,
                "tenantId": tenant,
                "requesterUserId": requester,
                "requesterName": (requester_name or "").strip()[:128],
                "question": prompt,
                "deviceId": (device_id or "").strip()[:128],
                "workspaceId": (workspace_id or "").strip()[:128],
                "dateFrom": _iso(date_from),
                "dateTo": _iso(date_to),
                "allowEvidence": bool(allow_evidence),
            },
            metadata={
                "kind": MONITOR_TURN_PROVIDER,
                "conversationId": conversation,
                "tenantId": tenant,
                "requesterUserId": requester,
            },
        )
        try:
            self._runtime.submit(task)
        except QueueFullError as exc:
            raise MonitorTurnRunQueueFull("monitor_turn_queue_full") from exc
        record = self._runtime.store.get_task(task.task_id)
        return {
            "ok": True,
            "turnRun": self._run_payload(record or {}, turn_run_id=task.task_id),
        }

    def snapshot(
        self,
        conversation_id: str,
        turn_run_id: str,
        *,
        tenant_id: str,
        requester_user_id: str,
        after_seq: int = 0,
    ) -> dict[str, Any]:
        conversation = _required(conversation_id, "conversation_required")
        turn_run = _required(turn_run_id, "turn_run_required")
        tenant = _required(tenant_id, "tenant_required")
        requester = _required(requester_user_id, "requester_required")
        record = self._runtime.store.get_task(turn_run)
        if not record or not _owns_task(record, conversation, tenant, requester):
            # Deliberately do not reveal whether a cross-tenant task exists.
            raise MonitorTurnRunNotFound("turn_run_not_found")
        events = self._project_events(record)
        bounded_after = max(0, int(after_seq))
        selected = [event for event in events if int(event["seq"]) > bounded_after]
        terminal = bool(events and events[-1]["type"] in TERMINAL_EVENT_TYPES)
        return {
            "ok": True,
            "turnRun": self._run_payload(record, turn_run_id=turn_run),
            "events": selected,
            "lastSeq": int(events[-1]["seq"]) if events else 0,
            "terminal": terminal,
        }

    def _project_events(self, record: dict[str, Any]) -> list[dict[str, Any]]:
        raw_events = self._runtime.store.list_events(str(record.get("task_id") or ""))
        output: list[dict[str, Any]] = []
        for raw_index, raw in enumerate(raw_events, start=1):
            raw_type = str(raw.get("event_type") or "")
            runtime_terminal = raw_type in _RUNTIME_TERMINAL_EVENT_TYPES
            event_type = {
                "task.queued": "turn.queued",
                "task.started": "turn.started",
                "task.succeeded": "turn.completed",
                "task.failed": "turn.failed",
                "task.cancelled": "turn.failed",
            }.get(raw_type, raw_type)
            if event_type not in _VISIBLE_EVENT_TYPES:
                continue
            details = dict(raw.get("details") or {})
            if event_type == "turn.completed":
                details = {
                    "status": "completed",
                    **_completion_payload(_runtime_output(record)),
                }
            elif event_type == "turn.failed":
                details = {
                    "status": "failed",
                    "error": _safe_failure(record.get("error") or details),
                }
            elif event_type == "turn.queued":
                details = {"status": "queued"}
            elif event_type == "turn.started":
                details = {"status": "running"}
            else:
                details = _safe_event_details(event_type, details)
            created_at = str(raw.get("created_at") or _now_iso())
            envelope = {
                "eventId": f"{str(record.get('task_id') or '')}:{raw_index}",
                "turnRunId": str(record.get("task_id") or ""),
                "conversationId": str(_actual_payload(record).get("conversationId") or ""),
                # raw_index is stable for an append-only task event ledger;
                # gaps are allowed when internal runtime events are hidden.
                "seq": raw_index,
                "type": event_type,
                "createdAt": created_at,
                "payload": details,
                # Compatibility aliases for the first experimental client.
                "occurredAt": created_at,
                "data": details,
            }
            turn_id = _event_turn_id(event_type, details)
            if turn_id:
                envelope["turnId"] = turn_id
            output.append(envelope)
            if runtime_terminal:
                # Python cannot forcibly stop the provider daemon thread when
                # AgentRuntime reaches its deadline.  The runtime terminal row
                # is therefore the authoritative ledger boundary: discard any
                # late provider events appended after it so one replay can
                # never expose both ``turn.failed`` and a later completion.
                break
        return output

    @staticmethod
    def _run_payload(record: dict[str, Any], *, turn_run_id: str) -> dict[str, Any]:
        payload = _actual_payload(record)
        status = {
            "succeeded": "completed",
            "cancelled": "failed",
        }.get(str(record.get("status") or "queued"), str(record.get("status") or "queued"))
        return {
            "turnRunId": turn_run_id,
            "conversationId": str(payload.get("conversationId") or ""),
            "status": status,
            "createdAt": str(record.get("created_at") or ""),
            "updatedAt": str(record.get("updated_at") or ""),
        }


def parse_last_event_id(value: str | None, *, turn_run_id: str) -> int:
    raw = (value or "").strip()
    if not raw:
        return 0
    if ":" in raw:
        owner, raw = raw.rsplit(":", 1)
        if owner != turn_run_id:
            return 0
    try:
        return max(0, int(raw))
    except (TypeError, ValueError):
        return 0


def encode_sse_event(event: dict[str, Any]) -> str:
    event_type = str(event.get("type") or "message")
    event_id = str(event.get("eventId") or "")
    data = json.dumps(event, ensure_ascii=False, separators=(",", ":"), default=str)
    return f"id: {event_id}\nevent: {event_type}\ndata: {data}\n\n"


def _safe_ask_result(result: dict[str, Any]) -> dict[str, Any]:
    answer = _safe_answer(dict(result.get("answer") or {}))
    output = {
        "ok": result.get("ok") is True,
        "conversation": _safe_conversation(dict(result.get("conversation") or {})),
        "userTurn": _safe_turn(dict(result.get("userTurn") or {})),
        "assistantTurn": _safe_turn(dict(result.get("assistantTurn") or {})),
        "answer": answer,
    }
    return omit_internal_storage_fields(redact_value(output))


def _safe_answer(answer: dict[str, Any]) -> dict[str, Any]:
    evidence_request = _safe_evidence_request(answer.get("evidenceRequest"))
    tool_trace = _safe_tool_trace(answer.get("toolTrace"))
    output: dict[str, Any] = {
        "text": clean_user_text(redact_value(answer.get("text")), limit=4_000),
        "dataSource": str(answer.get("dataSource") or "")[:64],
        "requiresDisambiguation": bool(answer.get("requiresDisambiguation")),
        "subject": _safe_identity(answer.get("subject")),
        "scope": _safe_scope(answer.get("scope")),
        "summary": _safe_summary(answer.get("summary")),
        "toolTrace": tool_trace,
        "evidenceRequest": evidence_request,
        "logFiles": _safe_log_files(answer.get("logFiles")),
        "evidenceReferences": _safe_evidence_references(answer.get("evidenceReferences")),
        "analysis": _safe_analysis(answer.get("analysis")),
    }
    # Do not include answer.runs, diagnostics, evidence bundles or arbitrary
    # provider output here: they may contain original runtime messages.
    return output


def _safe_event_details(event_type: str, details: dict[str, Any]) -> dict[str, Any]:
    if event_type == "assistant.completed":
        result = _safe_ask_result(dict(details.get("result") or {}))
        return _completion_payload(result)
    if event_type.startswith("tool."):
        return {
            "turnId": str(details.get("turnId") or "")[:128],
            "callId": str(details.get("callId") or "")[:128],
            "tool": str(details.get("tool") or "")[:128],
            "status": str(details.get("status") or "")[:32],
            "summary": clean_user_text(redact_value(details.get("summary")), limit=500),
            "subjectUserId": str(details.get("subjectUserId") or "")[:128],
            "resultCount": max(0, int(details.get("resultCount") or 0)),
            "requestId": str(details.get("requestId") or "")[:128],
            "component": str(details.get("component") or "")[:128],
            "logScope": str(details.get("logScope") or "")[:64],
            "reason": _safe_error_code(str(details.get("reason") or ""), fallback=""),
            "provider": str(details.get("provider") or "")[:128],
            "returnedBytes": max(
                0,
                min(EVIDENCE_RESPONSE_MAX_BYTES, int(details.get("returnedBytes") or 0)),
            ),
            "hasMore": bool(details.get("hasMore")),
            "toolTrace": _safe_tool_trace(details.get("toolTrace")),
            "evidenceRequest": _safe_evidence_request(details.get("evidenceRequest")),
            "evidenceReferences": _safe_evidence_references(details.get("evidenceReferences")),
        }
    if event_type.startswith("model."):
        return {
            "turnId": str(details.get("turnId") or "")[:128],
            "phase": str(details.get("phase") or "")[:32],
            "provider": str(details.get("provider") or "")[:128],
            "model": str(details.get("model") or "")[:128],
            "status": str(details.get("status") or "")[:32],
            "durationMs": max(0, min(600_000, int(details.get("durationMs") or 0))),
            "usage": _safe_model_usage(details.get("usage")),
            "reason": _safe_error_code(str(details.get("reason") or ""), fallback=""),
        }
    return omit_internal_storage_fields(redact_value(details))


def _completion_payload(result: dict[str, Any]) -> dict[str, Any]:
    answer = dict(result.get("answer") or {})
    return {
        "result": result,
        "answer": answer,
        "toolTrace": list(answer.get("toolTrace") or []),
        "evidenceRequest": dict(answer.get("evidenceRequest") or {}),
        "evidenceReferences": list(answer.get("evidenceReferences") or []),
        "logFiles": list(answer.get("logFiles") or []),
    }


def _event_turn_id(event_type: str, details: dict[str, Any]) -> str:
    direct = str(details.get("turnId") or "")[:128]
    if direct:
        return direct
    if event_type not in {"assistant.completed", "turn.completed"}:
        return ""
    result = details.get("result")
    if not isinstance(result, dict):
        return ""
    preferred = result.get("assistantTurn") or result.get("userTurn")
    return str(preferred.get("turnId") or "")[:128] if isinstance(preferred, dict) else ""


def _safe_tool_trace(value: Any) -> list[dict[str, Any]]:
    output: list[dict[str, Any]] = []
    for item in list(value or [])[:32]:
        if not isinstance(item, dict):
            continue
        output.append(
            {
                "tool": str(item.get("tool") or "")[:128],
                "status": str(item.get("status") or "")[:32],
                "reason": _safe_error_code(str(item.get("reason") or ""), fallback=""),
                "requestId": str(item.get("requestId") or "")[:128],
                "canonicalRunKey": str(item.get("canonicalRunKey") or "")[:64],
                "runId": str(item.get("runId") or "")[:128],
                "component": str(item.get("component") or "")[:128],
                "logScope": str(item.get("logScope") or "")[:64],
                "provider": str(item.get("provider") or "")[:128],
            }
        )
    return output


def _safe_evidence_request(value: Any) -> dict[str, Any]:
    if not isinstance(value, dict):
        return {}
    return {
        "requestId": str(value.get("requestId") or "")[:128],
        "status": str(value.get("status") or "")[:32],
        "reason": _safe_error_code(str(value.get("reason") or ""), fallback=""),
        "canonicalRunKey": str(value.get("canonicalRunKey") or "")[:64],
        "runId": str(value.get("runId") or "")[:128],
        "component": str(value.get("component") or "")[:128],
        "logScope": str(value.get("logScope") or "")[:64],
        "returnedBytes": max(
            0,
            min(
                EVIDENCE_RESPONSE_MAX_BYTES * LOG_FILE_EXPORT_SOURCE_LIMIT,
                int(value.get("returnedBytes") or 0),
            ),
        ),
        "hasMore": bool(value.get("hasMore")),
        "errorLogExport": _safe_error_log_export(value.get("errorLogExport")),
    }


def _safe_log_files(value: Any) -> list[dict[str, Any]]:
    """Expose download manifests only; raw attachment content is never projected."""

    output: list[dict[str, Any]] = []
    # A request that outlives the bounded shared wait remains durable and may
    # still be fulfilled by the Helper.  Preserve that state through SSE; do
    # not turn a slow upload into a terminal failure in the browser.
    allowed_statuses = {"pending", "fulfilled", "unavailable", "denied", "failed"}
    for item in list(value or [])[:LOG_FILE_EXPORT_SOURCE_LIMIT]:
        if not isinstance(item, dict):
            continue
        source_id = str(item.get("sourceId") or "")[:128]
        if not is_log_file_export_source_id(source_id):
            continue
        status = str(item.get("status") or "unavailable")[:32]
        if status not in allowed_statuses:
            status = "failed"
        request_id = str(item.get("requestId") or "")[:128]
        ready = status == "fulfilled"
        if ready and not _valid_fulfilled_log_file_manifest(
            item,
            source_id=source_id,
            request_id=request_id,
        ):
            continue
        output.append(
            {
                "requestId": request_id,
                "sourceId": source_id,
                "status": status,
                "reason": _safe_error_code(
                    str(item.get("reason") or ""), fallback=""
                ),
                "filename": (
                    str(item.get("filename") or "")[:160] if ready else ""
                ),
                "contentType": "text/plain; charset=utf-8",
                "lineCount": max(
                    0, min(10_000_000, int(item.get("lineCount") or 0))
                ),
                "sizeBytes": max(
                    0, min(20 * 1024 * 1024, int(item.get("sizeBytes") or 0))
                ),
                "sha256": str(item.get("sha256") or "")[:64] if ready else "",
                "truncated": bool(item.get("truncated")),
                "redacted": True,
                "expiresAt": str(item.get("expiresAt") or "")[:64] if ready else "",
            }
        )
    return output


def _valid_fulfilled_log_file_manifest(
    item: dict[str, Any], *, source_id: str, request_id: str
) -> bool:
    """仅投影由持久附件仓库生成的完整、无正文下载清单。"""

    if not re.fullmatch(
        r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}",
        request_id,
    ):
        return False
    try:
        validated_log_file_export_filename(
            item.get("filename"),
            source_id=source_id,
            request_id=request_id,
            allow_legacy=True,
        )
    except EvidenceBrokerError:
        return False
    if str(item.get("contentType") or "") != "text/plain; charset=utf-8":
        return False
    if item.get("redacted") is not True:
        return False
    if not re.fullmatch(r"[0-9a-f]{64}", str(item.get("sha256") or "")):
        return False
    for field, maximum in (
        ("lineCount", 10_000_000),
        ("sizeBytes", 20 * 1024 * 1024),
    ):
        amount = item.get(field)
        if (
            not isinstance(amount, int)
            or isinstance(amount, bool)
            or amount < 0
            or amount > maximum
        ):
            return False
    expires_at = str(item.get("expiresAt") or "")
    try:
        datetime.fromisoformat(expires_at.replace("Z", "+00:00"))
    except ValueError:
        return False
    return True


def _safe_error_log_export(value: Any) -> dict[str, Any]:
    """Project only opaque, non-content metadata for the error-log export."""

    if not isinstance(value, dict):
        return {}
    source_id = str(value.get("sourceId") or "")[:128]
    safe_source_id = (
        source_id
        if source_id == "electron.diagnostics"
        or _SAFE_AUTOMATION_SOURCE_ID.fullmatch(source_id)
        else ""
    )
    export_format = str(value.get("format") or "")[:16]
    safe_format = export_format if export_format == "log" else ""
    error_only = bool(value.get("errorOnly"))
    return {
        "available": bool(value.get("available"))
        and bool(safe_source_id)
        and safe_format == "log"
        and error_only,
        "sourceId": safe_source_id,
        "format": safe_format,
        "errorOnly": error_only,
        "lineCount": max(0, min(1_000_000, int(value.get("lineCount") or 0))),
        "sha256": str(value.get("sha256") or "")[:64],
        "expiresAt": str(value.get("expiresAt") or "")[:64],
    }


def _safe_evidence_references(value: Any) -> list[dict[str, Any]]:
    output: list[dict[str, Any]] = []
    for item in list(value or [])[:12]:
        if not isinstance(item, dict):
            continue
        output.append(
            {
                "sourceId": str(item.get("sourceId") or "")[:128],
                "lineNumber": max(0, int(item.get("lineNumber") or 0)),
                "level": str(item.get("level") or "")[:16],
                "sha256": str(item.get("sha256") or "")[:64],
            }
        )
    return output


def _safe_conversation(value: dict[str, Any]) -> dict[str, Any]:
    return {
        "conversationId": str(value.get("conversationId") or "")[:128],
        "subjectUserId": str(value.get("subjectUserId") or "")[:128],
        "title": clean_user_text(value.get("title"), limit=256),
        "status": str(value.get("status") or "")[:32],
        "turnCount": max(0, int(value.get("turnCount") or 0)),
        "updatedAt": str(value.get("updatedAt") or "")[:64],
    }


def _safe_turn(value: dict[str, Any]) -> dict[str, Any]:
    return {
        "turnId": str(value.get("turnId") or "")[:128],
        "conversationId": str(value.get("conversationId") or "")[:128],
        "role": str(value.get("role") or "")[:16],
        "createdAt": str(value.get("createdAt") or "")[:64],
    }


def _safe_identity(value: Any) -> dict[str, Any] | None:
    if not isinstance(value, dict):
        return None
    return {
        "userId": str(value.get("userId") or "")[:128],
        "name": clean_user_text(value.get("name"), limit=128),
    }


def _safe_scope(value: Any) -> dict[str, Any]:
    if not isinstance(value, dict):
        return {}
    return {
        key: redact_value(value.get(key))
        for key in ("kind", "tenantId", "deviceId", "workspaceId", "dateFrom", "dateTo")
        if value.get(key) not in (None, "")
    }


def _safe_summary(value: Any) -> dict[str, Any]:
    if not isinstance(value, dict):
        return {}
    output: dict[str, Any] = {}
    for key, item in list(value.items())[:64]:
        if isinstance(item, (bool, int, float)) or item is None:
            output[str(key)[:64]] = item
        elif isinstance(item, str):
            output[str(key)[:64]] = clean_user_text(redact_value(item), limit=256)
    return output


def _safe_analysis(value: Any) -> dict[str, Any]:
    if not isinstance(value, dict):
        return {}
    return {
        "answerId": str(value.get("answerId") or "")[:128],
        "provider": str(value.get("provider") or "")[:128],
        "model": str(value.get("model") or "")[:128],
        "status": str(value.get("status") or "")[:32],
        "durationMs": max(0, min(600_000, int(value.get("durationMs") or 0))),
        "usage": _safe_model_usage(value.get("usage")),
        "reason": _safe_error_code(str(value.get("reason") or ""), fallback=""),
    }


def _safe_model_usage(value: Any) -> dict[str, int]:
    if not isinstance(value, dict):
        return {}
    output: dict[str, int] = {}
    for key in ("promptTokens", "completionTokens", "totalTokens"):
        try:
            amount = int(value.get(key) or 0)
        except (TypeError, ValueError):
            amount = 0
        if amount > 0:
            output[key] = min(amount, 100_000_000)
    return output


def _safe_failure(value: Any) -> dict[str, Any]:
    source = dict(value) if isinstance(value, dict) else {}
    code = _safe_error_code(str(source.get("code") or ""), fallback="monitor_turn_failed")
    return {
        "code": code,
        "message": code,
        "retryable": bool(source.get("retryable")),
    }


def _runtime_output(record: dict[str, Any]) -> dict[str, Any]:
    result = record.get("result")
    if not isinstance(result, dict):
        return {}
    output = result.get("output")
    return _safe_ask_result(output) if isinstance(output, dict) else {}


def _actual_payload(record: dict[str, Any]) -> dict[str, Any]:
    stored = record.get("payload")
    if not isinstance(stored, dict):
        return {}
    nested = stored.get("payload")
    return dict(nested) if isinstance(nested, dict) else dict(stored)


def _owns_task(
    record: dict[str, Any], conversation_id: str, tenant_id: str, requester_user_id: str
) -> bool:
    payload = _actual_payload(record)
    return (
        str(record.get("provider") or "") == MONITOR_TURN_PROVIDER
        and str(payload.get("conversationId") or "") == conversation_id
        and str(payload.get("tenantId") or "") == tenant_id
        and str(payload.get("requesterUserId") or "") == requester_user_id
    )


def _safe_error_code(value: str, *, fallback: str) -> str:
    normalized = "".join(
        character for character in (value or "").strip().lower()[:128]
        if character.isalnum() or character in "._-"
    )
    return normalized or fallback


def _optional_datetime(value: Any) -> datetime | None:
    if value in (None, ""):
        return None
    if isinstance(value, datetime):
        return value
    parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def _iso(value: datetime | None) -> str:
    if value is None:
        return ""
    normalized = value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    return normalized.astimezone(timezone.utc).isoformat()


def _required(value: str, code: str) -> str:
    normalized = (value or "").strip()
    if not normalized:
        raise ValueError(code)
    return normalized


def _new_uuid() -> str:
    from uuid import uuid4

    return str(uuid4())


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()

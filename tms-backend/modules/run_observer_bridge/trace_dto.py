from __future__ import annotations

import re
from typing import Any


_SECRET = re.compile(
    r"(?i)(?:bearer\s+)[A-Za-z0-9._~+/=-]+|(?:password|token|secret|cookie|authorization|api[_-]?key)\s*[=:]\s*[^\s,;]+"
)
_WINDOWS_PATH = re.compile(r"(?i)\b[A-Z]:\\[^\r\n\t]+")
_UNC_PATH = re.compile(r"(?i)\\\\[^\\\s]+\\[^\r\n\t]+")
_POSIX_PATH = re.compile(
    r"(?i)(?<![:\w])/(?:home|users|var|tmp|opt|srv|mnt|data|root|workspace|app)(?:/[^\s,;:'\"<>]+)+"
)
_FILE_URI = re.compile(r"(?i)\bfile://[^\s]+")
_ALLOWED_DETAIL_KEYS = {
    "attempt",
    "tool",
    "reason",
    "errorType",
    "durationMs",
    "missingCapabilities",
    "argumentKeys",
    "retryable",
    "delayMs",
    "delaySeconds",
    "provider",
}


def sanitize_agent_traces(value: Any) -> list[dict[str, Any]]:
    if not isinstance(value, list):
        return []
    return [_sanitize_trace(item) for item in value[:50] if isinstance(item, dict)]


def _sanitize_trace(trace: dict[str, Any]) -> dict[str, Any]:
    attempts = trace.get("attempts") if isinstance(trace.get("attempts"), list) else []
    events = trace.get("events") if isinstance(trace.get("events"), list) else []
    return {
        "taskId": _text(trace.get("taskId"), 128),
        "traceId": _text(trace.get("traceId"), 128),
        "correlationId": _text(trace.get("correlationId"), 128),
        "provider": _text(trace.get("provider"), 128),
        "status": _text(trace.get("status"), 32),
        "mode": _text(trace.get("mode"), 64),
        "question": _text(trace.get("question"), 2_000),
        "createdAt": _text(trace.get("createdAt"), 64),
        "updatedAt": _text(trace.get("updatedAt"), 64),
        "attempts": [_sanitize_attempt(item) for item in attempts[:20] if isinstance(item, dict)],
        "events": [_sanitize_event(item) for item in events[:500] if isinstance(item, dict)],
        "result": _safe_result(trace.get("result")),
        "error": _safe_error(trace.get("error")),
    }


def _sanitize_attempt(value: dict[str, Any]) -> dict[str, Any]:
    return {
        "attempt": _integer(value.get("attempt")),
        "provider": _text(value.get("provider"), 128),
        "status": _text(value.get("status"), 32),
        "startedAt": _text(value.get("startedAt"), 64),
        "finishedAt": _text(value.get("finishedAt"), 64),
        "durationMs": _number(value.get("durationMs")),
        "errorCode": _text(value.get("errorCode"), 128),
        "retryable": bool(value.get("retryable")),
    }


def _sanitize_event(value: dict[str, Any]) -> dict[str, Any]:
    details = value.get("details") if isinstance(value.get("details"), dict) else {}
    return {
        "eventId": _integer(value.get("eventId")),
        "type": _text(value.get("type"), 96),
        "createdAt": _text(value.get("createdAt"), 64),
        "details": {
            str(key): _safe_scalar(item)
            for key, item in details.items()
            if str(key) in _ALLOWED_DETAIL_KEYS
        },
    }


def _safe_result(value: Any) -> dict[str, Any] | None:
    if not isinstance(value, dict):
        return None
    metadata = value.get("providerMetadata") if isinstance(value.get("providerMetadata"), dict) else {}
    output = value.get("output") if isinstance(value.get("output"), dict) else {}
    raw_evidence = output.get("evidence")
    evidence = raw_evidence if isinstance(raw_evidence, list) else []
    return {
        "attempts": _integer(value.get("attempts")),
        "providerMetadata": {
            str(key): _safe_scalar(item)
            for key, item in metadata.items()
            if str(key) in {"mode", "toolAccess", "localEvidencePages", "localEvidenceStatuses"}
        },
        "summary": _text(output.get("summary") or output.get("answer"), 4_000),
        "category": _text(output.get("category"), 128),
        "evidence": [_text(item, 1_000) for item in evidence[:20]],
    }


def _safe_error(value: Any) -> dict[str, Any] | None:
    if not isinstance(value, dict):
        return None
    return {
        "code": _text(value.get("code"), 128),
        "message": _text(value.get("message"), 1_000),
        "errorType": _text(value.get("errorType"), 128),
        "retryable": bool(value.get("retryable")),
    }


def _safe_scalar(value: Any) -> Any:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value
    if isinstance(value, list):
        return [_text(item, 128) for item in value[:32]]
    return _text(value, 256)


def _text(value: Any, limit: int) -> str:
    text = str(value or "")
    text = _SECRET.sub("[redacted]", text)
    text = _WINDOWS_PATH.sub("[local-path]", text)
    text = _UNC_PATH.sub("[local-path]", text)
    text = _POSIX_PATH.sub("[local-path]", text)
    text = _FILE_URI.sub("[local-path]", text)
    return text[:limit]


def _integer(value: Any) -> int:
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def _number(value: Any) -> float:
    try:
        return float(value or 0)
    except (TypeError, ValueError):
        return 0.0

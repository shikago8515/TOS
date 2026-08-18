from __future__ import annotations

from typing import Any


def adapt_knowledge_item(value: Any) -> dict[str, Any]:
    """Project Observer knowledge into the stable, public TOS admin contract."""

    item = _mapping(value)
    confidence = item.get("confidence")
    return {
        "itemId": _text(item.get("itemId")),
        "revision": max(0, _integer(item.get("revision"))),
        "sourceSystem": _text(item.get("sourceSystem")),
        "environment": _text(item.get("environment")),
        "scopeKind": _text(item.get("scopeKind")),
        "scopeId": _text(item.get("scopeId")),
        "fingerprint": _text(item.get("fingerprint")),
        "component": _text(item.get("component")),
        "incidentKind": _text(item.get("incidentKind")),
        "sourceVersion": _text(item.get("sourceVersion")),
        "status": _text(item.get("status")) or "candidate",
        "verificationStatus": _text(item.get("verificationStatus")) or "pending",
        "title": _text(item.get("title")),
        "diagnosis": _text(item.get("diagnosis")),
        "remediation": _string_list(item.get("remediation"), limit=20),
        "confidence": (
            float(confidence)
            if isinstance(confidence, (int, float)) and not isinstance(confidence, bool)
            else None
        ),
        "originAnalysisId": _text(item.get("originAnalysisId")),
        "reviewedBy": _text(item.get("reviewedBy")),
        "reviewedAt": _nullable_text(item.get("reviewedAt")),
        "verifiedBy": _text(item.get("verifiedBy")),
        "verifiedAt": _nullable_text(item.get("verifiedAt")),
        "supersededByItemId": _nullable_text(item.get("supersededByItemId")),
        "createdAt": _text(item.get("createdAt")),
        "changedAt": _text(item.get("changedAt")),
    }


def adapt_knowledge_list(
    payload: dict[str, Any], *, page: int, page_size: int
) -> dict[str, Any]:
    raw_items = payload.get("items")
    items = raw_items if isinstance(raw_items, list) else []
    return {
        "ok": payload.get("ok") is not False,
        "items": [adapt_knowledge_item(item) for item in items if isinstance(item, dict)],
        "total": max(0, _integer(payload.get("total"), len(items))),
        "page": max(1, _integer(payload.get("page"), page)),
        "pageSize": max(1, _integer(payload.get("pageSize"), page_size)),
    }


def adapt_knowledge_search(payload: dict[str, Any]) -> dict[str, Any]:
    raw_items = payload.get("items")
    items = raw_items if isinstance(raw_items, list) else []
    return {
        "ok": payload.get("ok") is not False,
        "items": [adapt_knowledge_item(item) for item in items if isinstance(item, dict)],
        "degraded": payload.get("degraded") is True,
    }


def adapt_knowledge_detail(payload: dict[str, Any]) -> dict[str, Any]:
    raw_evidence = payload.get("evidence")
    evidence = raw_evidence if isinstance(raw_evidence, list) else []
    raw_events = payload.get("events")
    events = raw_events if isinstance(raw_events, list) else []
    return {
        "ok": payload.get("ok") is not False,
        "item": adapt_knowledge_item(payload.get("item")),
        "evidence": [
            adapt_knowledge_evidence(item) for item in evidence if isinstance(item, dict)
        ],
        "events": [
            adapt_knowledge_event(item) for item in events if isinstance(item, dict)
        ],
    }


def adapt_knowledge_transition(payload: dict[str, Any]) -> dict[str, Any]:
    return {
        "ok": payload.get("ok") is not False,
        "item": adapt_knowledge_item(payload.get("item")),
    }


def adapt_knowledge_evidence(value: Any) -> dict[str, Any]:
    evidence = _mapping(value)
    return {
        "evidenceId": _text(evidence.get("evidenceId")),
        "revision": max(0, _integer(evidence.get("revision"))),
        "evidenceType": _text(evidence.get("evidenceType")),
        "referenceId": _text(evidence.get("referenceId")),
        "claim": _text(evidence.get("claim")),
        "createdAt": _text(evidence.get("createdAt")),
    }


def adapt_knowledge_event(value: Any) -> dict[str, Any]:
    event = _mapping(value)
    return {
        "eventId": _text(event.get("eventId")),
        "revision": max(0, _integer(event.get("revision"))),
        "eventType": _text(event.get("eventType")),
        "actor": _text(event.get("actor")),
        "reason": _text(event.get("reason")),
        "createdAt": _text(event.get("createdAt")),
    }


def _mapping(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _text(value: Any) -> str:
    return value if isinstance(value, str) else ""


def _nullable_text(value: Any) -> str | None:
    return value if isinstance(value, str) and value else None


def _string_list(value: Any, *, limit: int) -> list[str]:
    if not isinstance(value, list):
        return []
    return [item for item in value if isinstance(item, str)][:limit]


def _integer(value: Any, default: int = 0) -> int:
    if isinstance(value, bool):
        return default
    try:
        return int(value)
    except (TypeError, ValueError):
        return default

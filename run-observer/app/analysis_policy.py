from __future__ import annotations

import re
from dataclasses import dataclass
from enum import StrEnum
from typing import Any, Mapping


class AnalysisPolicy(StrEnum):
    """Server-computed access level for model-backed analysis."""

    SKIP = "skip"
    MANUAL = "manual"
    AUTOMATIC = "automatic"


class OutcomeCategory(StrEnum):
    RUNNING = "running"
    SUCCESS = "success"
    USER_STOPPED = "user_stopped"
    BUSINESS_INCOMPLETE = "business_incomplete"
    TECHNICAL_FAILURE = "technical_failure"
    NEEDS_REVIEW = "needs_review"


_USER_STOP_REASONS = {
    "user_stopped",
    "user_canceled",
    "user_cancelled",
    "manual_stop",
    "manual_cancel",
    "manual_cancelled",
    "operator_stopped",
}
_BUSINESS_REASONS = {
    "allowed_partial",
    "business_data_missing",
    "business_incomplete",
    "business_rule_not_met",
    "missing_business_data",
    "required_item_missing",
    "source_item_not_found",
}
_TECHNICAL_REASONS = {
    "browser_crashed",
    "dependency_unavailable",
    "network_error",
    "process_terminated",
    "service_unavailable",
    "technical_error",
    "timeout",
}
_MANUAL_STOP_MESSAGE = re.compile(
    r"(?:\b(?:user|operator)\b.{0,20}\b(?:stop|cancel|abort)|"
    r"\b(?:stop|cancel|abort)(?:ped|led|ed)?\b.{0,20}\bby\s+(?:user|operator)\b|"
    r"(?:用户|人工|手动).{0,12}(?:停止|取消|终止))",
    re.IGNORECASE,
)


@dataclass(frozen=True, slots=True)
class OutcomeDecision:
    category: OutcomeCategory
    analysis_policy: AnalysisPolicy
    analysis_reason: str
    completion_reason: str
    failure_domain: str
    initiator: str
    completed_count: int | None
    missing_count: int | None
    total_count: int | None

    def snapshot_fields(self) -> dict[str, Any]:
        return {
            "outcomeCategory": self.category.value,
            "analysisPolicy": self.analysis_policy.value,
            "analysisReason": self.analysis_reason,
            "completionReason": self.completion_reason,
            "failureDomain": self.failure_domain,
            "initiator": self.initiator,
            "completedCount": self.completed_count,
            "missingCount": self.missing_count,
            "totalCount": self.total_count,
        }


def running_outcome() -> OutcomeDecision:
    return OutcomeDecision(
        category=OutcomeCategory.RUNNING,
        analysis_policy=AnalysisPolicy.SKIP,
        analysis_reason="run_in_progress",
        completion_reason="",
        failure_domain="none",
        initiator="unknown",
        completed_count=None,
        missing_count=None,
        total_count=None,
    )


def classify_run_outcome(event_type: str, payload: Mapping[str, Any]) -> OutcomeDecision:
    event_name = str(event_type)
    metadata = _read_metadata(payload)
    completion_reason = metadata["completion_reason"]
    failure_domain = metadata["failure_domain"]
    initiator = metadata["initiator"]
    completed_count = metadata["completed_count"]
    missing_count = metadata["missing_count"]
    total_count = metadata["total_count"]
    technical_evidence = _has_technical_evidence(payload)

    if event_name == "run.succeeded":
        return _decision(
            OutcomeCategory.SUCCESS,
            AnalysisPolicy.SKIP,
            "run_succeeded",
            completion_reason or "completed",
            "none",
            initiator,
            completed_count,
            missing_count,
            total_count,
        )

    if event_name == "run.canceled" or _is_user_stop(
        initiator, completion_reason, payload
    ):
        return _decision(
            OutcomeCategory.USER_STOPPED,
            AnalysisPolicy.SKIP,
            "user_stopped",
            completion_reason or "user_stopped",
            "none",
            "user",
            completed_count,
            missing_count,
            total_count,
        )

    business_outcome = (
        completion_reason in _BUSINESS_REASONS
        or failure_domain == "business"
    )
    if business_outcome and not technical_evidence:
        return _decision(
            OutcomeCategory.BUSINESS_INCOMPLETE,
            AnalysisPolicy.SKIP,
            "business_incomplete",
            completion_reason or "business_incomplete",
            "business",
            initiator,
            completed_count,
            missing_count,
            total_count,
        )

    technical_outcome = (
        failure_domain == "technical"
        or completion_reason in _TECHNICAL_REASONS
        or technical_evidence
        or event_name in {"run.failed", "run.interrupted"}
    )
    if technical_outcome:
        return _decision(
            OutcomeCategory.TECHNICAL_FAILURE,
            AnalysisPolicy.AUTOMATIC,
            "technical_failure",
            completion_reason or "technical_failure",
            "technical",
            initiator,
            completed_count,
            missing_count,
            total_count,
        )

    # An unclassified partial result is visible as "needs review", but the
    # unknown cause is itself useful analysis work and therefore runs
    # automatically.
    return _decision(
        OutcomeCategory.NEEDS_REVIEW,
        AnalysisPolicy.AUTOMATIC,
        "outcome_needs_review",
        completion_reason,
        failure_domain,
        initiator,
        completed_count,
        missing_count,
        total_count,
    )


def classify_incident_outcome(incident: Mapping[str, Any]) -> OutcomeDecision:
    metadata = _read_metadata(incident)
    completion_reason = metadata["completion_reason"]
    failure_domain = metadata["failure_domain"]
    initiator = metadata["initiator"]
    details = incident.get("details")
    evidence = details if isinstance(details, Mapping) else {}

    if _is_user_stop(initiator, completion_reason, incident):
        return _decision(
            OutcomeCategory.USER_STOPPED,
            AnalysisPolicy.SKIP,
            "user_stopped",
            completion_reason or "user_stopped",
            "none",
            "user",
        )
    if (
        completion_reason in _BUSINESS_REASONS or failure_domain == "business"
    ) and not _has_technical_evidence(evidence):
        return _decision(
            OutcomeCategory.BUSINESS_INCOMPLETE,
            AnalysisPolicy.SKIP,
            "business_incomplete",
            completion_reason or "business_incomplete",
            "business",
            initiator,
        )
    return _decision(
        OutcomeCategory.TECHNICAL_FAILURE,
        AnalysisPolicy.AUTOMATIC,
        "technical_failure",
        completion_reason or "technical_failure",
        "technical",
        initiator,
    )


def analysis_policy_for_snapshot(snapshot: Mapping[str, Any]) -> AnalysisPolicy:
    value = _normalized_code(snapshot.get("analysisPolicy"))
    if value in {item.value for item in AnalysisPolicy}:
        return AnalysisPolicy(value)
    status = _normalized_code(snapshot.get("status"))
    if status in {"failed", "interrupted"}:
        return AnalysisPolicy.AUTOMATIC
    if status == "partial":
        return AnalysisPolicy.AUTOMATIC
    if status in {"open", "investigating", "resolved", "ignored"} and snapshot.get("fingerprint"):
        return AnalysisPolicy.AUTOMATIC
    return AnalysisPolicy.SKIP


def can_analyze_snapshot(
    snapshot: Mapping[str, Any], *, automatic: bool
) -> bool:
    policy = analysis_policy_for_snapshot(snapshot)
    if automatic:
        return policy == AnalysisPolicy.AUTOMATIC
    return policy in {AnalysisPolicy.AUTOMATIC, AnalysisPolicy.MANUAL}


def blocks_assistant(snapshot: Mapping[str, Any]) -> bool:
    """Return whether a known non-technical outcome should bypass the model."""

    return str(snapshot.get("outcomeCategory") or "") in {
        OutcomeCategory.USER_STOPPED.value,
        OutcomeCategory.BUSINESS_INCOMPLETE.value,
    }


def _read_metadata(value: Mapping[str, Any]) -> dict[str, Any]:
    completed_count = _read_count(value, "completedCount", "successCount")
    missing_count = _read_count(
        value, "missingCount", "incompleteCount", "notFoundCount"
    )
    total_count = _read_count(value, "totalCount", "expectedCount")
    if total_count is None and completed_count is not None and missing_count is not None:
        total_count = completed_count + missing_count
    return {
        "completion_reason": _normalized_code(value.get("completionReason")),
        "failure_domain": _normalized_choice(
            value.get("failureDomain"), {"none", "business", "technical", "unknown"}
        ),
        "initiator": _normalized_initiator(value),
        "completed_count": completed_count,
        "missing_count": missing_count,
        "total_count": total_count,
    }


def _normalized_initiator(value: Mapping[str, Any]) -> str:
    candidate = value.get("initiator")
    if candidate in (None, ""):
        candidate = value.get("stoppedBy") or value.get("canceledBy") or value.get("cancelledBy")
    normalized = _normalized_code(candidate)
    if normalized in {"user", "operator", "human"}:
        return "user"
    if normalized in {"system", "scheduler"}:
        return normalized
    return "unknown"


def _normalized_choice(value: Any, allowed: set[str]) -> str:
    normalized = _normalized_code(value)
    return normalized if normalized in allowed else "unknown"


def _normalized_code(value: Any) -> str:
    normalized = str(value or "").strip().lower().replace("-", "_").replace(" ", "_")
    return re.sub(r"[^a-z0-9_]", "", normalized)[:64]


def _read_count(value: Mapping[str, Any], *keys: str) -> int | None:
    for key in keys:
        candidate = value.get(key)
        if isinstance(candidate, int) and not isinstance(candidate, bool) and candidate >= 0:
            return candidate
    return None


def _is_user_stop(
    initiator: str, completion_reason: str, value: Mapping[str, Any]
) -> bool:
    if completion_reason in _USER_STOP_REASONS:
        return True
    if initiator != "user":
        return False
    message = str(value.get("message") or value.get("reason") or "")[:2_000]
    return not completion_reason or bool(_MANUAL_STOP_MESSAGE.search(message))


def _has_technical_evidence(value: Mapping[str, Any]) -> bool:
    for key in ("errorType", "errorCode", "exceptionType", "stack", "stackTrace", "signal"):
        if str(value.get(key) or "").strip():
            return True
    status_code = value.get("statusCode") or value.get("httpStatus")
    if isinstance(status_code, int) and not isinstance(status_code, bool) and status_code >= 500:
        return True
    exit_code = value.get("exitCode")
    return isinstance(exit_code, int) and not isinstance(exit_code, bool) and exit_code != 0


def _decision(
    category: OutcomeCategory,
    policy: AnalysisPolicy,
    analysis_reason: str,
    completion_reason: str,
    failure_domain: str,
    initiator: str,
    completed_count: int | None = None,
    missing_count: int | None = None,
    total_count: int | None = None,
) -> OutcomeDecision:
    return OutcomeDecision(
        category=category,
        analysis_policy=policy,
        analysis_reason=analysis_reason,
        completion_reason=completion_reason,
        failure_domain=failure_domain,
        initiator=initiator,
        completed_count=completed_count,
        missing_count=missing_count,
        total_count=total_count,
    )

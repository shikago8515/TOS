from __future__ import annotations

import re
from typing import Any


_CATEGORY_ACTIONABILITY = {
    "selector": 0.86,
    "frontend": 0.82,
    "data": 0.55,
    "database": 0.52,
    "storage": 0.48,
    "unknown": 0.50,
    "authentication": 0.35,
    "timeout": 0.25,
    "network": 0.16,
    "availability": 0.14,
    "dependency_unavailable": 0.14,
}
_RETRYABLE_CATEGORIES = {
    "timeout",
    "network",
    "availability",
    "dependency_unavailable",
}
_SOURCE_REVIEW_CATEGORIES = {
    "selector",
    "frontend",
    "data",
    "database",
    "storage",
    "unknown",
}


def build_analysis_decision(
    *,
    category: Any,
    confidence: Any,
    evidence_status: Any,
    grounded_evidence_count: int = 0,
    root_cause: Any = "",
    safe_to_retry: bool = False,
    occurrence_count: int = 1,
    allow_source_review: bool = False,
    analysis_grounded: bool = True,
) -> dict[str, Any]:
    """Build a deterministic post-model decision for the next investigation stage.

    The model may describe a cause, but it cannot decide whether code access or
    another tool stage is justified. That boundary is owned by trusted runtime
    policy, similar to an actionability gate in production debugging agents.
    """

    normalized_category = _normalized_category(category)
    bounded_confidence = _bounded_confidence(confidence)
    complete = str(evidence_status or "").strip().lower() == "complete"
    base = _CATEGORY_ACTIONABILITY.get(normalized_category, 0.42)
    score = base * (0.6 + 0.4 * bounded_confidence)
    if complete:
        score += 0.08
    else:
        score -= 0.30
    # When telemetry is complete but still cannot identify a category, local
    # source correlation is itself the next root-cause step rather than a fix.
    if complete and normalized_category == "unknown":
        score += 0.08
    if grounded_evidence_count > 0:
        score += min(0.08, grounded_evidence_count * 0.02)
    if str(root_cause or "").strip():
        score += 0.06
    if int(occurrence_count or 1) > 1:
        score += 0.04
    score = round(min(1.0, max(0.0, score)), 3)

    if not complete:
        recommended_action = "collect_more_evidence"
        stage = "evidence_collection"
        stop_reason = "evidence_incomplete"
        rationale = "日志或业务文件证据尚未完整读取，先补证再判断是否检查源码。"
    elif not analysis_grounded:
        recommended_action = "operator_review"
        stage = "root_cause"
        stop_reason = "analysis_not_grounded"
        rationale = "模型结论没有提供可验证引用，禁止自动重试或进入源码复核。"
    elif safe_to_retry or normalized_category in _RETRYABLE_CATEGORIES:
        recommended_action = "retry_with_backoff"
        stage = "root_cause"
        stop_reason = "retryable_external_failure"
        rationale = "当前更像超时或外部依赖故障，优先执行有上限的幂等重试。"
    elif (
        allow_source_review
        and normalized_category in _SOURCE_REVIEW_CATEGORIES
        and score >= 0.55
    ):
        recommended_action = "local_source_review"
        stage = "source_correlation"
        stop_reason = "local_source_review_required"
        rationale = "现有证据表明源码复核有较高价值，进入本机只读关联分析。"
    else:
        recommended_action = "operator_review"
        stage = "root_cause"
        stop_reason = "code_change_not_actionable"
        rationale = "当前证据不足以证明需要检查或修改源码，保留给人工确认。"

    level = "high" if score >= 0.75 else "medium" if score >= 0.50 else "low"
    code_review_recommended = recommended_action == "local_source_review"
    return {
        "actionability": {
            "score": score,
            "level": level,
            "recommendedAction": recommended_action,
            "codeReviewRecommended": code_review_recommended,
            "rationale": rationale,
        },
        "investigationStage": stage,
        "stopReason": stop_reason,
        "handoffReady": code_review_recommended,
    }


def _normalized_category(value: Any) -> str:
    text = str(value or "unknown").strip().casefold().replace("-", "_")
    return re.sub(r"[^a-z0-9_]", "", text)[:64] or "unknown"


def _bounded_confidence(value: Any) -> float:
    try:
        selected = float(value)
    except (TypeError, ValueError):
        selected = 0.35
    return min(1.0, max(0.0, selected))

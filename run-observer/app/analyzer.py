from __future__ import annotations

import hashlib
import json
import re
import uuid
from datetime import datetime, timezone
from typing import Any, Protocol

from .analysis_decision import build_analysis_decision
from .agent_evidence import serialize_agent_evidence
from .model_http import post_model_json
from .model_protocol import build_analysis_request, extract_structured_object
from .redaction import redact_literal_secrets
from .text_quality import clean_user_text, clean_user_text_list


class Analyzer(Protocol):
    name: str

    def analyze(
        self,
        snapshot: dict[str, Any],
        events: list[dict[str, Any]],
        bundles: list[dict[str, Any]],
    ) -> dict[str, Any]: ...

    def answer(
        self,
        question: str,
        snapshot: dict[str, Any],
        events: list[dict[str, Any]],
        bundles: list[dict[str, Any]],
        analyses: list[dict[str, Any]],
    ) -> dict[str, Any]: ...


CATEGORIES: tuple[tuple[str, re.Pattern[str], str, list[str]], ...] = (
    (
        "authentication",
        re.compile(r"login|auth|unauthori[sz]ed|forbidden|401|403|登录|认证|权限", re.I),
        "登录态或权限校验失败",
        ["确认账号仍可登录并具备目标页面权限", "清除失效登录态后重新登录，再重试该 attempt"],
    ),
    (
        "selector",
        re.compile(r"selector|locator|element.*not|strict mode|找不到.*元素|选择器|按钮不存在", re.I),
        "目标页面结构或选择器发生变化",
        ["在失败步骤截图中确认页面是否已加载到预期位置", "更新对应页面适配器的语义定位并补回归用例"],
    ),
    (
        "timeout",
        re.compile(r"timeout|timed out|超时", re.I),
        "执行步骤等待超时",
        ["检查目标站点响应和本机网络", "确认失败步骤是否需要条件等待或更合理的超时上限"],
    ),
    (
        "network",
        re.compile(r"econn|connection|dns|network|socket|503|502|504|网络|连接", re.I),
        "网络或依赖服务暂时不可用",
        ["检查目标站点、TOS 后端与本机代理连通性", "仅对幂等步骤执行有上限的退避重试"],
    ),
    (
        "data",
        re.compile(r"invalid|parse|format|column|worksheet|数据|格式|列名|工作表", re.I),
        "输入数据不符合当前处理规则",
        ["核对失败记录的输入文件、表头和必填字段", "把该输入加入解析器回归样本"],
    ),
)


_RUN_ANALYSIS_INSTRUCTIONS = (
    "你是 TOS 云端故障分析智能体。只根据受信只读运行证据分析，不执行或要求执行任何写操作。"
    "把已确认事实与推断严格分开；证据不足时明确说明缺口，禁止猜测。"
    "所有面向用户的文字必须使用简洁中文。返回严格 JSON，字段为 summary、category、confidence、"
    "rootCause、affectedArea、reproduction、fixPlan、verificationPlan、suggestions、safeToRetry、evidence。"
    "evidence 必须是从输入证据逐字复制的短片段；不得编造文件、行号、服务状态或修复结果。"
    "只有网络、依赖可用性或超时类幂等故障才能把 safeToRetry 设为 true。"
)


class RuleAnalyzer:
    name = "rules"

    def analyze(
        self,
        snapshot: dict[str, Any],
        events: list[dict[str, Any]],
        bundles: list[dict[str, Any]],
    ) -> dict[str, Any]:
        evidence_lines = _evidence_lines(snapshot, events, bundles)
        joined = "\n".join(evidence_lines)[-64_000:]
        category = "unknown"
        summary = "执行未完成，现有证据不足以确定单一原因"
        suggestions = ["先查看失败步骤前后的本机日志", "使用同一输入在可见浏览器中复现并记录页面状态"]
        confidence = 0.35
        for candidate, pattern, candidate_summary, candidate_suggestions in CATEGORIES:
            if pattern.search(joined):
                category = candidate
                summary = candidate_summary
                suggestions = candidate_suggestions
                confidence = 0.78
                break

        failed_step = _last_failed_step(bundles)
        if failed_step:
            summary = f"{summary}；最后失败步骤：{failed_step}"
            confidence = min(0.92, confidence + 0.08)

        fingerprint_source = snapshot.get("errorFingerprint") or joined[-4_000:] or snapshot.get("runId", "")
        fingerprint = hashlib.sha256(str(fingerprint_source).encode("utf-8", errors="replace")).hexdigest()
        severity = "high" if snapshot.get("status") == "failed" else "medium"
        knowledge_references = _knowledge_references(snapshot)
        evidence_coverage = _analysis_evidence_coverage(events, bundles)
        decision = build_analysis_decision(
            category=category,
            confidence=confidence,
            evidence_status=evidence_coverage.get("status"),
            safe_to_retry=category in {"network", "timeout"},
            allow_source_review=False,
        )
        return {
            "analysisId": _analysis_id(snapshot, self.name, fingerprint, bundles),
            "sourceSystem": snapshot["sourceSystem"],
            "environment": snapshot["environment"],
            "runId": snapshot["runId"],
            "attemptId": snapshot["attemptId"],
            "provider": self.name,
            "severity": severity,
            "category": category,
            "confidence": confidence,
            "fingerprint": fingerprint,
            "summary": summary[:2000],
            "rootCause": "",
            "affectedArea": "",
            "reproduction": [],
            "fixPlan": [],
            "verificationPlan": [],
            "suggestions": suggestions,
            "safeToRetry": category in {"network", "timeout"},
            "evidence": evidence_lines[-12:],
            "evidenceCoverage": evidence_coverage,
            **decision,
            "knowledgeReferences": knowledge_references,
            "createdAt": datetime.now(timezone.utc).isoformat(),
        }

    def answer(
        self,
        question: str,
        snapshot: dict[str, Any],
        events: list[dict[str, Any]],
        bundles: list[dict[str, Any]],
        analyses: list[dict[str, Any]],
    ) -> dict[str, Any]:
        analysis = analyses[-1] if analyses else self.analyze(snapshot, events, bundles)
        evidence = _evidence_lines(snapshot, events, bundles)[-12:]
        suggestions = [str(item) for item in analysis.get("suggestions") or []]
        answer = str(analysis.get("summary") or "现有证据不足以确定原因")
        if suggestions:
            answer = f"{answer}。建议：{'；'.join(suggestions[:4])}"
        knowledge_references = _knowledge_references(snapshot)
        if knowledge_references:
            identifiers = ", ".join(item["knowledgeId"] for item in knowledge_references)
            answer = f"{answer}。已引用验证过的历史故障知识：{identifiers}。"
        fingerprint = hashlib.sha256(
            f"{snapshot.get('runId', '')}|{question}|{analysis.get('fingerprint', '')}".encode("utf-8")
        ).hexdigest()
        return {
            "answerId": str(uuid.uuid5(uuid.NAMESPACE_URL, fingerprint)),
            "sourceSystem": snapshot["sourceSystem"],
            "environment": snapshot["environment"],
            "runId": snapshot["runId"],
            "attemptId": snapshot["attemptId"],
            "provider": self.name,
            "answer": answer[:4_000],
            "evidence": evidence,
            "knowledgeReferences": knowledge_references,
            "createdAt": datetime.now(timezone.utc).isoformat(),
        }


class HttpAgentAnalyzer:
    """Read-only, tool-free HTTP provider. It falls back to rules on any failure."""

    name = "http-agent"

    def __init__(self, endpoint: str, api_key: str, model: str, fallback: Analyzer, timeout_seconds: float = 8.0) -> None:
        self._endpoint = endpoint
        self._api_key = api_key
        self._model = model
        self._fallback = fallback
        self._timeout_seconds = timeout_seconds

    def analyze(
        self,
        snapshot: dict[str, Any],
        events: list[dict[str, Any]],
        bundles: list[dict[str, Any]],
    ) -> dict[str, Any]:
        baseline = self._fallback.analyze(snapshot, events, bundles)
        if not self._endpoint or not self._api_key:
            return baseline
        evidence = {
            "run": snapshot,
            "events": events[-50:],
            "diagnostics": bundles[-2:],
            "ruleAnalysis": baseline,
        }
        raw = serialize_agent_evidence(evidence)
        request_body = _openai_chat_request(
            self._endpoint,
            self._model,
            _RUN_ANALYSIS_INSTRUCTIONS,
            raw,
        )
        headers = {"Authorization": f"Bearer {self._api_key}", "Content-Type": "application/json"}
        try:
            response = post_model_json(
                self._endpoint,
                headers=headers,
                payload=request_body,
                timeout_seconds=self._timeout_seconds,
            )
            response.raise_for_status()
            payload = response.json()
            parsed = _extract_agent_json(payload)
            if not parsed:
                return baseline
            parsed = redact_literal_secrets(parsed, (self._api_key,))
            return _apply_model_analysis(
                baseline,
                parsed,
                analysis_id=_analysis_id(snapshot, self.name, baseline["fingerprint"], bundles),
                provider=self.name,
            )
        except Exception:
            return baseline

    def analyze_for_runtime(
        self,
        snapshot: dict[str, Any],
        events: list[dict[str, Any]],
        bundles: list[dict[str, Any]],
    ) -> dict[str, Any]:
        """Strict remote path: transport failures are owned by agent_runtime."""
        baseline = self._fallback.analyze(snapshot, events, bundles)
        if not self._endpoint or not self._api_key:
            return baseline
        evidence = {
            "run": snapshot,
            "events": events[-50:],
            "diagnostics": bundles[-2:],
            "ruleAnalysis": baseline,
        }
        raw = serialize_agent_evidence(evidence)
        response = post_model_json(
            self._endpoint,
            headers={"Authorization": f"Bearer {self._api_key}", "Content-Type": "application/json"},
            payload=_openai_chat_request(
                self._endpoint,
                self._model,
                _RUN_ANALYSIS_INSTRUCTIONS,
                raw,
            ),
            timeout_seconds=self._timeout_seconds,
        )
        response.raise_for_status()
        parsed = _extract_agent_json(response.json())
        if not parsed:
            raise ValueError("analyzer response did not contain a JSON analysis")
        parsed = redact_literal_secrets(parsed, (self._api_key,))
        return _apply_model_analysis(
            baseline,
            parsed,
            analysis_id=_analysis_id(snapshot, self.name, baseline["fingerprint"], bundles),
            provider=self.name,
        )

    def answer(
        self,
        question: str,
        snapshot: dict[str, Any],
        events: list[dict[str, Any]],
        bundles: list[dict[str, Any]],
        analyses: list[dict[str, Any]],
    ) -> dict[str, Any]:
        baseline = self._fallback.answer(question, snapshot, events, bundles, analyses)
        if not self._endpoint or not self._api_key:
            return baseline
        model_service_evidence = f"modelService.modelId={self._model}"
        evidence = {
            "question": question,
            "modelService": {
                "modelId": self._model,
                "evidence": model_service_evidence,
            },
            "run": snapshot,
            "events": events[-50:],
            "diagnostics": bundles[-2:],
            "analyses": analyses[-3:],
        }
        raw = serialize_agent_evidence(evidence)
        request_body = _openai_chat_request(
            self._endpoint,
            self._model,
            (
                "你是 TOS 运行故障问答助手，只能根据已授权的只读证据回答，不得要求执行或修改源码，也不得编造事实。"
                "所有面向用户的回答必须使用中文。当前实际调用的模型标识位于 modelService.modelId；如果用户询问"
                "你是什么模型，应直接按该字段如实回答，不要声称自己不知道。如果用户只是问候，"
                "可以简短回应并说明可继续询问当前运行问题。返回严格 JSON，字段为 answer 和 evidence；"
                "evidence 必须包含输入证据中原样出现的短文本。证据不足时必须明确说明。"
            ),
            raw,
        )
        headers = {"Authorization": f"Bearer {self._api_key}", "Content-Type": "application/json"}
        try:
            response = post_model_json(
                self._endpoint,
                headers=headers,
                payload=request_body,
                timeout_seconds=self._timeout_seconds,
            )
            response.raise_for_status()
            parsed = _extract_agent_json(response.json())
            if not parsed:
                return baseline
            parsed = redact_literal_secrets(parsed, (self._api_key,))
            model_answer = str(parsed.get("answer") or "").strip()
            if not model_answer:
                return baseline
            allowed_lines = [*_evidence_lines(snapshot, events, bundles), model_service_evidence]
            allowed = "\n".join(allowed_lines)
            proposed_evidence = [
                str(item)[:1_000]
                for item in (parsed.get("evidence") or [])[:12]
                if str(item).strip()
            ]
            cited = [item for item in proposed_evidence if item in allowed]
            if not cited and any(
                _is_explicitly_untrusted_evidence(item) for item in proposed_evidence
            ):
                return baseline
            baseline.update(
                {
                    "provider": self.name,
                    "answer": model_answer[:4_000],
                    "evidence": cited or baseline["evidence"],
                }
            )
            return baseline
        except Exception:
            return baseline


def build_analyzer(
    provider: str, endpoint: str, api_key: str, model: str, *, timeout_seconds: float = 8.0
) -> Analyzer:
    rules = RuleAnalyzer()
    if provider in {"http", "openai-compatible"} and endpoint and api_key:
        return HttpAgentAnalyzer(endpoint, api_key, model, rules, timeout_seconds)
    return rules


def _analysis_id(snapshot: dict[str, Any], provider: str, fingerprint: str, bundles: list[dict[str, Any]]) -> str:
    bundle_marker = bundles[-1].get("bundleId", "") if bundles else ""
    seed = "|".join(
        [
            snapshot["sourceSystem"],
            snapshot["environment"],
            str(snapshot.get("canonicalRunKey") or snapshot["runId"]),
            snapshot["attemptId"],
            provider,
            fingerprint,
            bundle_marker,
        ]
    )
    return str(uuid.uuid5(uuid.NAMESPACE_URL, seed))


def _last_failed_step(bundles: list[dict[str, Any]]) -> str:
    for bundle in reversed(bundles):
        for step in reversed(bundle.get("steps") or []):
            if step.get("status") in {"failed", "partial"}:
                return str(step.get("name") or step.get("stepId") or "")[:256]
    return ""


def _evidence_lines(
    snapshot: dict[str, Any], events: list[dict[str, Any]], bundles: list[dict[str, Any]]
) -> list[str]:
    lines = [str(snapshot.get("message") or "")]
    for event in events[-50:]:
        payload = event.get("payload") or {}
        lines.append(" ".join(str(payload.get(key) or "") for key in ("stepName", "message", "error", "errorCode")))
        preview = payload.get("analysisPreview")
        if isinstance(preview, dict):
            lines.append(str(preview.get("text") or "")[:4000])
    for bundle in bundles[-2:]:
        error = bundle.get("error") or {}
        lines.append(json.dumps(error, ensure_ascii=False, default=str)[:4000])
        for log in (bundle.get("logs") or [])[-30:]:
            lines.append(str(log.get("message") or ""))
    for item in _knowledge_items(snapshot):
        remediation = item.get("remediation")
        steps = "; ".join(str(value) for value in remediation[:8]) if isinstance(remediation, list) else ""
        lines.append(
            "verifiedKnowledge "
            f"knowledgeId={item.get('knowledgeId', '')} "
            f"title={item.get('title', '')} diagnosis={item.get('diagnosis', '')} "
            f"remediation={steps}"
        )
    return [line[:4000] for line in lines if line.strip()]


def _apply_model_analysis(
    baseline: dict[str, Any],
    parsed: dict[str, Any],
    *,
    analysis_id: str,
    provider: str,
) -> dict[str, Any]:
    suggestions = clean_user_text_list(
        parsed.get("suggestions") or parsed.get("recommendations"),
        fallback=baseline.get("suggestions"),
        limit=12,
        item_limit=2_000,
    )
    coverage = baseline.get("evidenceCoverage")
    coverage = coverage if isinstance(coverage, dict) else {}
    summary = clean_user_text(
        parsed.get("summary"), fallback=str(baseline.get("summary") or ""), limit=8_000
    )
    category = clean_user_text(
        parsed.get("category"), fallback=str(baseline.get("category") or "unknown"), limit=128
    )
    root_cause = clean_user_text(parsed.get("rootCause"), limit=8_000)
    model_evidence = clean_user_text_list(parsed.get("evidence"), limit=20, item_limit=2_000)
    grounded_evidence, accepted_count = _ground_model_evidence(
        model_evidence, baseline.get("evidence")
    )
    rejected_count = max(0, len(model_evidence) - accepted_count)
    confidence = _bounded_confidence(parsed.get("confidence"), baseline.get("confidence"))
    quality_warnings: list[str] = []
    if coverage.get("status") != "complete":
        confidence = min(confidence, 0.6)
        quality_warnings.append("evidence_incomplete")
    if model_evidence and not accepted_count:
        confidence = min(confidence, 0.7)
        quality_warnings.append("model_citations_not_grounded")
    if not model_evidence:
        confidence = min(confidence, 0.65)
        quality_warnings.append("model_citations_missing")
    normalized_category = category.casefold().replace("-", "_")
    retry_allowed = normalized_category in {
        "network",
        "timeout",
        "availability",
        "dependency_unavailable",
    }
    safe_to_retry = bool(parsed.get("safeToRetry", baseline["safeToRetry"])) and retry_allowed
    decision = build_analysis_decision(
        category=category,
        confidence=confidence,
        evidence_status=coverage.get("status"),
        grounded_evidence_count=accepted_count,
        root_cause=root_cause,
        safe_to_retry=safe_to_retry,
        allow_source_review=accepted_count > 0,
        analysis_grounded=accepted_count > 0,
    )
    baseline.update(
        {
            "analysisId": analysis_id,
            "provider": provider,
            "summary": summary,
            "category": category,
            "confidence": confidence,
            "rootCause": root_cause,
            "affectedArea": clean_user_text(parsed.get("affectedArea"), limit=2_000),
            "reproduction": clean_user_text_list(parsed.get("reproduction"), limit=12),
            "fixPlan": clean_user_text_list(parsed.get("fixPlan"), limit=20),
            "verificationPlan": clean_user_text_list(parsed.get("verificationPlan"), limit=20),
            "suggestions": suggestions,
            "safeToRetry": safe_to_retry,
            "evidence": grounded_evidence
            or clean_user_text_list(baseline.get("evidence"), limit=20, item_limit=2_000),
            "analysisQuality": {
                "status": "complete" if not quality_warnings else "partial",
                "modelEvidenceAccepted": accepted_count,
                "modelEvidenceRejected": rejected_count,
                "warnings": quality_warnings,
            },
            # 后续阶段由受信策略决定，模型不能自行开启源码访问。
            **decision,
        }
    )
    return baseline


def _bounded_confidence(value: Any, fallback: Any) -> float:
    try:
        selected = float(value if value not in (None, "") else fallback)
    except (TypeError, ValueError):
        selected = 0.35
    return min(1.0, max(0.0, selected))


def _normalize_evidence_text(value: Any) -> str:
    return " ".join(str(value or "").split()).casefold()


def _ground_model_evidence(model_items: Any, baseline_items: Any) -> tuple[list[str], int]:
    proposed = model_items if isinstance(model_items, list) else []
    trusted = clean_user_text_list(baseline_items, limit=20, item_limit=2_000)
    normalized_trusted = [(_normalize_evidence_text(item), item) for item in trusted]
    accepted: list[str] = []
    for candidate in proposed:
        normalized_candidate = _normalize_evidence_text(candidate)
        if not normalized_candidate:
            continue
        match = next(
            (
                original
                for normalized, original in normalized_trusted
                if normalized_candidate in normalized or normalized in normalized_candidate
            ),
            "",
        )
        if match and match not in accepted:
            accepted.append(match)
    return accepted, len(accepted)


def _analysis_evidence_coverage(
    events: list[dict[str, Any]],
    bundles: list[dict[str, Any]],
) -> dict[str, Any]:
    artifacts = [
        event
        for event in events
        if str(event.get("type") or "") == "run.artifact"
        and not _is_pdf_artifact_event(event)
    ]
    ready_artifacts = 0
    unavailable_artifacts = 0
    for event in artifacts:
        payload = event.get("payload") if isinstance(event.get("payload"), dict) else {}
        preview = payload.get("analysisPreview") if isinstance(payload, dict) else None
        status = str(preview.get("status") or "") if isinstance(preview, dict) else ""
        if status == "ready":
            ready_artifacts += 1
        else:
            unavailable_artifacts += 1
    local_probe_ready = any(
        str(bundle.get("collector") or "") == "local-helper-active-evidence"
        for bundle in bundles
        if isinstance(bundle, dict)
    )
    server_execution = _is_server_execution(events)
    server_diagnostic_ready = server_execution and any(
        isinstance(bundle, dict) for bundle in bundles
    )
    missing: list[str] = []
    if server_execution and not server_diagnostic_ready:
        missing.append("server_diagnostic_bundle")
    elif not server_execution and not local_probe_ready:
        missing.append("local_helper_logs")
    if unavailable_artifacts:
        missing.append("artifact_contents")
    return {
        "status": "complete" if not missing else "partial",
        "localProbe": (
            "not_applicable"
            if server_execution
            else "fulfilled" if local_probe_ready else "missing"
        ),
        "diagnosticBundleCount": len([item for item in bundles if isinstance(item, dict)]),
        "artifactCount": len(artifacts),
        "artifactReadyCount": ready_artifacts,
        "artifactUnavailableCount": unavailable_artifacts,
        "missing": missing,
    }


def _is_server_execution(events: list[dict[str, Any]]) -> bool:
    """Return true only for producer-declared server/container executions.

    Portal clients cannot set event extensions through the TOS bridge.  The
    marker therefore remains an ingest-side deployment fact and cannot turn a
    desktop failure into a server failure merely to bypass helper evidence.
    """

    for event in events:
        if not isinstance(event, dict):
            continue
        extensions = event.get("extensions")
        if not isinstance(extensions, dict):
            continue
        if str(extensions.get("executionLocation") or "").strip().lower() in {
            "server",
            "container",
        }:
            return True
    return False


def _is_pdf_artifact_event(event: dict[str, Any]) -> bool:
    payload = event.get("payload") if isinstance(event.get("payload"), dict) else {}
    return bool(
        str(payload.get("displayName") or "").lower().endswith(".pdf")
        or str(payload.get("contentType") or "").lower() == "application/pdf"
    )


def _bounded_string_list(
    value: Any,
    *,
    fallback: Any = None,
    limit: int = 20,
    item_limit: int = 2_000,
) -> list[str]:
    selected = value if isinstance(value, list) else fallback
    if not isinstance(selected, list):
        selected = [selected] if selected not in (None, "") else []
    return [str(item)[:item_limit] for item in selected[:limit] if str(item).strip()]


def _is_explicitly_untrusted_evidence(value: str) -> bool:
    normalized = value.casefold()
    return any(
        marker in normalized
        for marker in ("fabricated", "hallucinated", "invented", "unsupported evidence")
    )


def _knowledge_items(snapshot: dict[str, Any]) -> list[dict[str, Any]]:
    items = snapshot.get("verifiedKnowledge")
    return [item for item in items if isinstance(item, dict)] if isinstance(items, list) else []


def _knowledge_references(snapshot: dict[str, Any]) -> list[dict[str, Any]]:
    return [
        {
            "knowledgeId": str(item.get("knowledgeId") or ""),
            "title": str(item.get("title") or "")[:256],
            "sourceVersion": str(item.get("sourceVersion") or "")[:64],
            "verificationStatus": "passed",
        }
        for item in _knowledge_items(snapshot)
        if str(item.get("knowledgeId") or "")
    ]


def _extract_agent_json(payload: Any) -> dict[str, Any] | None:
    return extract_structured_object(payload)


def _openai_chat_request(
    endpoint: str, model: str, instructions: str, evidence: str
) -> dict[str, Any]:
    return build_analysis_request(endpoint, model, instructions, evidence)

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


class IncidentAnalyzer(Protocol):
    name: str

    def analyze_incident(
        self, snapshot: dict[str, Any], occurrences: list[dict[str, Any]]
    ) -> dict[str, Any]: ...

    def answer_incident(
        self,
        question: str,
        snapshot: dict[str, Any],
        occurrences: list[dict[str, Any]],
        analyses: list[dict[str, Any]],
    ) -> dict[str, Any]: ...


INCIDENT_CATEGORIES: tuple[tuple[str, re.Pattern[str], str, tuple[str, ...]], ...] = (
    (
        "availability",
        re.compile(r"\b(?:502|503|504)\b|connection (?:closed|refused)|econn|dns|socket", re.I),
        "依赖服务或网络连接不可用",
        ("检查对应路由的上游服务和容器健康状态", "核对同一时间窗口内的网关与服务日志"),
    ),
    (
        "authentication",
        re.compile(r"\b(?:401|403)\b|unauthori[sz]ed|forbidden|token|session|登录|权限", re.I),
        "身份凭据、会话或访问权限校验失败",
        ("核对失败请求的认证链路与权限策略", "确认会话续期和服务间凭据配置"),
    ),
    (
        "frontend",
        re.compile(r"renderer|chunk|hydration|typeerror|referenceerror|unhandled rejection", re.I),
        "前端或桌面渲染进程出现未处理异常",
        ("按栈摘要定位首个业务代码帧", "使用相同页面路径和版本复现并补充回归测试"),
    ),
    (
        "database",
        re.compile(r"mysql|sql|deadlock|lock wait|duplicate key|connection pool|数据库", re.I),
        "数据库请求、约束或连接池发生异常",
        ("检查错误时间点的慢查询、锁等待和连接池占用", "确认重试仅覆盖幂等数据库操作"),
    ),
    (
        "storage",
        re.compile(r"minio|object storage|upload|download|thumbnail|avatar|文件|缩略图|头像", re.I),
        "文件或对象存储链路发生异常",
        ("检查应用、反向代理与存储服务之间的健康状态", "使用公开业务文件标识验证上传和读取链路"),
    ),
)


class RuleIncidentAnalyzer:
    name = "incident-rules"

    def analyze_incident(
        self, snapshot: dict[str, Any], occurrences: list[dict[str, Any]]
    ) -> dict[str, Any]:
        evidence = _incident_evidence(snapshot, occurrences)
        joined = "\n".join(evidence)
        category = "unknown"
        summary = "系统记录到重复异常，现有证据不足以确定唯一根因"
        suggestions = ["先按时间、组件和请求标识关联上下游日志", "补充可稳定复现该异常的最小步骤"]
        confidence = 0.35
        for candidate, pattern, candidate_summary, candidate_suggestions in INCIDENT_CATEGORIES:
            if pattern.search(joined):
                category = candidate
                summary = candidate_summary
                suggestions = list(candidate_suggestions)
                confidence = 0.76
                break
        occurrence_count = int(snapshot.get("occurrenceCount") or len(occurrences) or 1)
        if occurrence_count > 1:
            summary = f"{summary}；当前指纹已出现 {occurrence_count} 次"
            confidence = min(0.9, confidence + 0.05)
        knowledge_references = _knowledge_references(snapshot)
        seed = "|".join(
            (
                str(snapshot.get("sourceSystem") or ""),
                str(snapshot.get("environment") or ""),
                str(snapshot.get("fingerprint") or ""),
                str(occurrence_count),
                str(snapshot.get("lastSeenAt") or ""),
                self.name,
            )
        )
        decision = build_analysis_decision(
            category=category,
            confidence=confidence,
            evidence_status="complete" if evidence else "partial",
            occurrence_count=occurrence_count,
            allow_source_review=False,
        )
        return {
            "analysisId": str(uuid.uuid5(uuid.NAMESPACE_URL, seed)),
            "sourceSystem": snapshot["sourceSystem"],
            "environment": snapshot["environment"],
            "fingerprint": snapshot["fingerprint"],
            "provider": self.name,
            "severity": snapshot.get("severity") or "error",
            "category": category,
            "confidence": confidence,
            "summary": summary[:2_000],
            "suggestions": suggestions[:8],
            "evidence": evidence[-20:],
            "occurrenceCount": occurrence_count,
            **decision,
            "knowledgeReferences": knowledge_references,
            "createdAt": datetime.now(timezone.utc).isoformat(),
        }

    def answer_incident(
        self,
        question: str,
        snapshot: dict[str, Any],
        occurrences: list[dict[str, Any]],
        analyses: list[dict[str, Any]],
    ) -> dict[str, Any]:
        analysis = analyses[-1] if analyses else self.analyze_incident(snapshot, occurrences)
        evidence = _incident_evidence(snapshot, occurrences)[-20:]
        suggestions = [str(item) for item in analysis.get("suggestions") or []]
        answer = str(analysis.get("summary") or "现有证据不足以确定根因")
        if suggestions:
            answer = f"{answer}。建议：{'；'.join(suggestions[:4])}"
        knowledge_references = _knowledge_references(snapshot)
        if knowledge_references:
            identifiers = ", ".join(item["knowledgeId"] for item in knowledge_references)
            answer = f"{answer}。已引用验证过的历史故障知识：{identifiers}。"
        seed = f"{snapshot.get('fingerprint')}|{question}|{snapshot.get('occurrenceCount')}"
        return {
            "answerId": str(uuid.uuid5(uuid.NAMESPACE_URL, seed)),
            "sourceSystem": snapshot["sourceSystem"],
            "environment": snapshot["environment"],
            "fingerprint": snapshot["fingerprint"],
            "provider": self.name,
            "answer": answer[:4_000],
            "evidence": evidence,
            "knowledgeReferences": knowledge_references,
            "createdAt": datetime.now(timezone.utc).isoformat(),
        }


class HttpIncidentAnalyzer:
    name = "incident-http-agent"

    def __init__(self, endpoint: str, api_key: str, model: str, fallback: IncidentAnalyzer, timeout_seconds: float = 12.0) -> None:
        self._endpoint = endpoint
        self._api_key = api_key
        self._model = model
        self._fallback = fallback
        self._timeout_seconds = timeout_seconds

    def analyze_incident(
        self, snapshot: dict[str, Any], occurrences: list[dict[str, Any]]
    ) -> dict[str, Any]:
        try:
            return self.analyze_incident_for_runtime(snapshot, occurrences)
        except Exception:
            return self._fallback.analyze_incident(snapshot, occurrences)

    def analyze_incident_for_runtime(
        self, snapshot: dict[str, Any], occurrences: list[dict[str, Any]]
    ) -> dict[str, Any]:
        baseline = self._fallback.analyze_incident(snapshot, occurrences)
        if not self._endpoint or not self._api_key:
            return baseline
        evidence = serialize_agent_evidence(
            {"incident": snapshot, "occurrences": occurrences, "ruleAnalysis": baseline},
        )
        response = post_model_json(
            self._endpoint,
            headers={"Authorization": f"Bearer {self._api_key}", "Content-Type": "application/json"},
            payload=_openai_chat_request(
                self._endpoint,
                self._model,
                (
                    "你是 TOS 系统异常分析智能体。只能依据受信只读证据，不得执行或要求执行写操作，"
                    "不得泄露密钥或编造事实。把确认事实与推断分开；证据不足时明确说明。"
                    "返回严格 JSON，字段为 summary、category、confidence、suggestions、evidence。"
                    "所有用户可见文字使用简洁中文，evidence 必须逐字复制输入中的短片段。"
                ),
                evidence,
            ),
            timeout_seconds=self._timeout_seconds,
        )
        response.raise_for_status()
        parsed = _extract_json(response.json())
        if not parsed:
            raise ValueError("incident analyzer response did not contain JSON")
        parsed = redact_literal_secrets(parsed, (self._api_key,))
        allowed = "\n".join(_incident_evidence(snapshot, occurrences))
        proposed_evidence = clean_user_text_list(
            parsed.get("evidence"), limit=20, item_limit=2_000
        )
        cited = [item for item in proposed_evidence if item in allowed]
        summary = clean_user_text(
            parsed.get("summary"), fallback=str(baseline.get("summary") or ""), limit=2_000
        )
        category = clean_user_text(
            parsed.get("category"), fallback=str(baseline.get("category") or "unknown"), limit=64
        )
        try:
            confidence = min(
                1.0,
                max(0.0, float(parsed.get("confidence", baseline["confidence"]))),
            )
        except (TypeError, ValueError):
            confidence = float(baseline.get("confidence") or 0.35)
        warnings = [] if cited or not proposed_evidence else ["model_citations_not_grounded"]
        if not proposed_evidence:
            warnings.append("model_citations_missing")
        if warnings:
            confidence = min(confidence, 0.7)
        decision = build_analysis_decision(
            category=category,
            confidence=confidence,
            evidence_status="complete" if allowed.strip() else "partial",
            grounded_evidence_count=len(cited),
            occurrence_count=int(baseline.get("occurrenceCount") or 1),
            allow_source_review=False,
            analysis_grounded=bool(cited),
        )
        baseline.update(
            {
                "provider": self.name,
                "summary": summary,
                "category": category,
                "confidence": confidence,
                "suggestions": clean_user_text_list(
                    parsed.get("suggestions"),
                    fallback=baseline.get("suggestions"),
                    limit=8,
                    item_limit=500,
                ),
                "evidence": cited or baseline["evidence"],
                "analysisQuality": {
                    "status": "complete" if not warnings else "partial",
                    "modelEvidenceAccepted": len(cited),
                    "modelEvidenceRejected": max(0, len(proposed_evidence) - len(cited)),
                    "warnings": warnings,
                },
                **decision,
            }
        )
        return baseline

    def answer_incident(
        self,
        question: str,
        snapshot: dict[str, Any],
        occurrences: list[dict[str, Any]],
        analyses: list[dict[str, Any]],
    ) -> dict[str, Any]:
        baseline = self._fallback.answer_incident(
            question, snapshot, occurrences, analyses
        )
        if not self._endpoint or not self._api_key:
            return baseline
        evidence_lines = _incident_evidence(snapshot, occurrences)
        raw = serialize_agent_evidence(
            {
                "question": question,
                "incident": snapshot,
                "occurrences": occurrences,
                "analyses": analyses[-3:],
            },
        )
        try:
            response = post_model_json(
                self._endpoint,
                headers={"Authorization": f"Bearer {self._api_key}", "Content-Type": "application/json"},
                payload=_openai_chat_request(
                    self._endpoint,
                    self._model,
                    (
                        "Answer only from incident evidence acquired by the authorized read-only host runtime. "
                        "Do not request write/execute actions or invent facts. Return JSON with answer and evidence. "
                        "Evidence values should be short verbatim fragments copied from the supplied evidence."
                    ),
                    raw,
                ),
                timeout_seconds=self._timeout_seconds,
            )
            response.raise_for_status()
            parsed = _extract_json(response.json())
            if not parsed:
                return baseline
            parsed = redact_literal_secrets(parsed, (self._api_key,))
            model_answer = clean_user_text(parsed.get("answer"), limit=4_000)
            if not model_answer:
                return baseline
            allowed = "\n".join(evidence_lines)
            cited = [
                item
                for item in clean_user_text_list(
                    parsed.get("evidence"), limit=20, item_limit=2_000
                )
                if item in allowed
            ]
            baseline.update(
                {
                    "provider": self.name,
                    "answer": model_answer[:4_000],
                    # A model may paraphrase a citation instead of copying it
                    # verbatim. Keep only verified citations; when none match,
                    # attach the already-sanitized local evidence rather than
                    # discarding an otherwise valid model answer.
                    "evidence": cited or baseline["evidence"],
                }
            )
            return baseline
        except Exception:
            return baseline


def build_incident_analyzer(
    provider: str, endpoint: str, api_key: str, model: str, *, timeout_seconds: float = 12.0
) -> IncidentAnalyzer:
    rules = RuleIncidentAnalyzer()
    if provider in {"http", "openai-compatible"} and endpoint and api_key:
        return HttpIncidentAnalyzer(endpoint, api_key, model, rules, timeout_seconds)
    return rules


def _incident_evidence(
    snapshot: dict[str, Any], occurrences: list[dict[str, Any]]
) -> list[str]:
    lines = [
        f"component={snapshot.get('component', '')} kind={snapshot.get('kind', '')} severity={snapshot.get('severity', '')}",
        str(snapshot.get("message") or "")[:4_096],
    ]
    for occurrence in occurrences:
        lines.append(str(occurrence.get("message") or "")[:4_096])
        lines.append(str(occurrence.get("stackSummary") or "")[:16_384])
        details = occurrence.get("details") or {}
        lines.append(json.dumps(details, ensure_ascii=False, default=str)[:32_768])
    for item in _knowledge_items(snapshot):
        remediation = item.get("remediation")
        steps = "; ".join(str(value) for value in remediation[:8]) if isinstance(remediation, list) else ""
        lines.append(
            "verifiedKnowledge "
            f"knowledgeId={item.get('knowledgeId', '')} "
            f"title={item.get('title', '')} diagnosis={item.get('diagnosis', '')} "
            f"remediation={steps}"
        )
    return [line for line in lines if line.strip()]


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


def _extract_json(payload: Any) -> dict[str, Any] | None:
    return extract_structured_object(payload)


def _openai_chat_request(
    endpoint: str, model: str, instructions: str, evidence: str
) -> dict[str, Any]:
    return build_analysis_request(endpoint, model, instructions, evidence)

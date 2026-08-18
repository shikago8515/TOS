from __future__ import annotations

import hashlib
import json
import logging
import uuid
from datetime import datetime, timezone
from typing import Any

from .contracts import (
    CandidateCreate,
    InvalidateAction,
    KnowledgeListQuery,
    KnowledgeScope,
    KnowledgeSearch,
    KnowledgeStatus,
    ReviewAction,
    RevisionAction,
    VerificationAction,
    VerificationStatus,
)
from .errors import InvalidKnowledgeTransition, KnowledgeNotFound
from .repository import KnowledgeRepository


LOGGER = logging.getLogger(__name__)
_ITEM_NAMESPACE = uuid.UUID("b66de7e2-ec28-48bc-9777-d55786888e77")


class KnowledgeService:
    """State machine for reviewed incident knowledge.

    The service never lets an analyzer write active knowledge.  Analyzer output
    enters as an idempotent candidate and needs an explicit review, a passed
    verification and a separate promotion operation.
    """

    def __init__(self, repository: KnowledgeRepository) -> None:
        self._repository = repository

    def initialize(self) -> None:
        self._repository.initialize()

    def close(self) -> None:
        self._repository.close()

    def create_candidate(self, request: CandidateCreate) -> dict[str, Any]:
        if request.origin.value not in {"ai_analysis", "system_migration"}:
            raise ValueError("Knowledge candidates can only originate from analysis or migration")
        canonical = request.model_dump(mode="json", by_alias=True)
        body_hash = hashlib.sha256(
            json.dumps(canonical, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode(
                "utf-8"
            )
        ).hexdigest()
        identity = "|".join(
            (
                request.scope.source_system,
                request.scope.environment,
                request.scope.scope_kind.value,
                request.scope.scope_id,
                request.fingerprint.lower(),
                request.component,
                request.incident_kind,
                request.source_version,
                request.origin_analysis_id,
            )
        )
        item_id = str(uuid.uuid5(_ITEM_NAMESPACE, identity))
        now = _now()
        item = {
            "itemId": item_id,
            "revision": 1,
            "sourceSystem": request.scope.source_system,
            "environment": request.scope.environment,
            "scopeKind": request.scope.scope_kind.value,
            "scopeId": request.scope.scope_id,
            "fingerprint": request.fingerprint.lower(),
            "component": request.component,
            "incidentKind": request.incident_kind,
            "sourceVersion": request.source_version,
            "status": KnowledgeStatus.CANDIDATE.value,
            "verificationStatus": VerificationStatus.PENDING.value,
            "title": request.title,
            "diagnosis": request.diagnosis,
            "remediation": list(request.remediation),
            "confidence": request.confidence,
            "originAnalysisId": request.origin_analysis_id,
            "reviewedBy": "",
            "reviewedAt": None,
            "verifiedBy": "",
            "verifiedAt": None,
            "supersededByItemId": None,
            "createdAt": now,
            "changedAt": now,
        }
        evidence = _evidence_rows(item_id, 1, now, request.evidence)
        event = _event(
            item_id,
            1,
            "candidate.created",
            "ai-analyzer",
            "AI analysis proposed a review candidate",
            now,
        )
        stored, created = self._repository.create_candidate(item, evidence, event, body_hash)
        return {"item": stored, "created": created}

    def capture_incident_analysis(
        self, snapshot: dict[str, Any], analysis: dict[str, Any]
    ) -> dict[str, Any] | None:
        """Fail-open adapter invoked after an incident analysis is persisted."""

        try:
            latest = snapshot.get("latest") if isinstance(snapshot.get("latest"), dict) else {}
            source = latest.get("source") if isinstance(latest.get("source"), dict) else {}
            return self.create_candidate(
                self._candidate_from_analysis(
                    snapshot,
                    analysis,
                    component=str(snapshot.get("component") or "unknown"),
                    incident_kind=str(snapshot.get("kind") or "incident.unknown"),
                    source_version=str(source.get("version") or ""),
                    evidence_type="incident_analysis",
                )
            )
        except Exception:
            LOGGER.exception("Could not create incident knowledge candidate; analysis remains available")
            return None

    def capture_run_analysis(
        self, snapshot: dict[str, Any], analysis: dict[str, Any]
    ) -> dict[str, Any] | None:
        """Fail-open adapter invoked after a failed/partial run analysis."""

        try:
            status = str(snapshot.get("status") or "failed")
            return self.create_candidate(
                self._candidate_from_analysis(
                    snapshot,
                    analysis,
                    component=str(snapshot.get("moduleId") or "automation"),
                    incident_kind=f"automation.run.{status}",
                    source_version=str(snapshot.get("sourceVersion") or ""),
                    evidence_type="run_analysis",
                )
            )
        except Exception:
            LOGGER.exception("Could not create run knowledge candidate; analysis remains available")
            return None

    def list_items(self, query: KnowledgeListQuery) -> dict[str, Any]:
        rows, total = self._repository.list_items(query)
        return {
            "items": rows,
            "total": total,
            "page": query.page,
            "pageSize": query.page_size,
        }

    def get_detail(self, scope: KnowledgeScope, item_id: str) -> dict[str, Any] | None:
        item = self._repository.get_item(scope, item_id)
        if not item:
            return None
        return {
            "item": item,
            "evidence": self._repository.list_evidence(scope, item_id),
            "events": self._repository.list_events(scope, item_id),
        }

    def review(
        self, scope: KnowledgeScope, item_id: str, action: ReviewAction
    ) -> dict[str, Any]:
        current = self._require(scope, item_id)
        if current["status"] != KnowledgeStatus.CANDIDATE.value:
            raise InvalidKnowledgeTransition("Only candidate knowledge can be reviewed")
        target = (
            KnowledgeStatus.REVIEWED.value
            if action.decision == "approve"
            else KnowledgeStatus.REJECTED.value
        )
        return self._transition(
            scope,
            current,
            action,
            target_status=target,
            event_type=f"candidate.{target}",
            updates={"reviewedBy": action.actor, "reviewedAt": _now()},
        )

    def verify(
        self, scope: KnowledgeScope, item_id: str, action: VerificationAction
    ) -> dict[str, Any]:
        current = self._require(scope, item_id)
        if current["status"] != KnowledgeStatus.REVIEWED.value:
            raise InvalidKnowledgeTransition("Only reviewed knowledge can be verified")
        now = _now()
        next_revision = int(current["revision"]) + 1
        evidence = _evidence_rows(item_id, next_revision, now, action.evidence)
        return self._transition(
            scope,
            current,
            action,
            target_status=KnowledgeStatus.REVIEWED.value,
            event_type=f"verification.{action.result}",
            updates={
                "verificationStatus": action.result,
                "verifiedBy": action.actor,
                "verifiedAt": now,
            },
            evidence=evidence,
        )

    def promote(
        self, scope: KnowledgeScope, item_id: str, action: RevisionAction
    ) -> dict[str, Any]:
        current = self._require(scope, item_id)
        if current["status"] != KnowledgeStatus.REVIEWED.value:
            raise InvalidKnowledgeTransition("Only reviewed knowledge can be promoted")
        if current["verificationStatus"] != VerificationStatus.PASSED.value:
            raise InvalidKnowledgeTransition(
                "Knowledge must have a passed verification before promotion"
            )
        return self._transition(
            scope,
            current,
            action,
            target_status=KnowledgeStatus.ACTIVE.value,
            event_type="knowledge.activated",
        )

    def invalidate(
        self, scope: KnowledgeScope, item_id: str, action: InvalidateAction
    ) -> dict[str, Any]:
        current = self._require(scope, item_id)
        if current["status"] != KnowledgeStatus.ACTIVE.value:
            raise InvalidKnowledgeTransition("Only active knowledge can be invalidated")
        if action.target_status == KnowledgeStatus.SUPERSEDED.value:
            assert action.superseded_by_item_id is not None
            if action.superseded_by_item_id == item_id:
                raise InvalidKnowledgeTransition("Knowledge cannot supersede itself")
            replacement = self._require(scope, action.superseded_by_item_id)
            if replacement["status"] != KnowledgeStatus.ACTIVE.value:
                raise InvalidKnowledgeTransition("Replacement knowledge must already be active")
        return self._transition(
            scope,
            current,
            action,
            target_status=action.target_status,
            event_type=f"knowledge.{action.target_status}",
            updates={"supersededByItemId": action.superseded_by_item_id},
        )

    def search(self, query: KnowledgeSearch) -> dict[str, Any]:
        """Fail open so diagnosis still works when the optional memory is down."""

        try:
            return {"items": self._repository.search(query), "degraded": False}
        except Exception:  # pragma: no cover - the branch is exercised through a fake repository
            LOGGER.exception("Knowledge retrieval failed; continuing without remembered knowledge")
            return {"items": [], "degraded": True}

    def retrieve_for_analysis(
        self,
        snapshot: dict[str, Any],
        *,
        component: str,
        incident_kind: str,
        fingerprint: str,
        source_version: str,
        limit: int = 3,
    ) -> dict[str, Any]:
        """Return only reviewed, verified and active knowledge in the exact scope/version."""

        tenant = str(snapshot.get("tenantId") or "").strip()
        owner = str(snapshot.get("ownerUserId") or "").strip()
        instance = str(snapshot.get("instanceId") or "").strip()
        scope_kind, scope_id = (
            ("tenant", tenant)
            if tenant
            else (("owner", owner) if owner else ("instance", instance))
        )
        if not scope_id:
            return {"items": [], "degraded": False}
        try:
            query = KnowledgeSearch.model_validate(
                {
                    "scope": {
                        "sourceSystem": str(snapshot.get("sourceSystem") or ""),
                        "environment": str(snapshot.get("environment") or ""),
                        "scopeKind": scope_kind,
                        "scopeId": scope_id,
                    },
                    "fingerprint": fingerprint,
                    "component": component,
                    "incidentKind": incident_kind,
                    "sourceVersion": source_version,
                    "limit": limit,
                }
            )
        except Exception:
            return {"items": [], "degraded": False}
        return self.search(query)

    def _require(self, scope: KnowledgeScope, item_id: str) -> dict[str, Any]:
        item = self._repository.get_item(scope, item_id)
        if not item:
            raise KnowledgeNotFound("Knowledge item not found in this scope")
        return item

    @staticmethod
    def _candidate_from_analysis(
        snapshot: dict[str, Any],
        analysis: dict[str, Any],
        *,
        component: str,
        incident_kind: str,
        source_version: str,
        evidence_type: str,
    ) -> CandidateCreate:
        tenant = str(snapshot.get("tenantId") or "").strip()
        owner = str(snapshot.get("ownerUserId") or "").strip()
        instance = str(snapshot.get("instanceId") or "").strip()
        scope_kind, scope_id = (
            ("tenant", tenant)
            if tenant
            else (("owner", owner) if owner else ("instance", instance))
        )
        if not scope_id:
            raise ValueError("analysis snapshot has no stable scope")
        analysis_id = str(analysis.get("analysisId") or "").strip()
        if not analysis_id:
            raise ValueError("analysis has no stable analysisId")
        summary = str(analysis.get("summary") or "").strip()
        if not summary:
            summary = "Automated analysis produced a scoped failure candidate."
        suggestions = analysis.get("suggestions")
        remediation = (
            [str(item).strip()[:1_000] for item in suggestions if str(item).strip()]
            if isinstance(suggestions, list)
            else []
        )[:20]
        fingerprint = str(
            snapshot.get("fingerprint")
            or snapshot.get("errorFingerprint")
            or analysis.get("fingerprint")
            or ""
        ).lower()
        if not re_full_sha256(fingerprint):
            fingerprint = hashlib.sha256(
                f"{component}|{incident_kind}|{summary}".encode("utf-8")
            ).hexdigest()
        stable_analysis = {
            key: value
            for key, value in analysis.items()
            if key not in {"createdAt", "updatedAt", "analyzedAt"}
        }
        content_sha = hashlib.sha256(
            json.dumps(
                stable_analysis, ensure_ascii=False, sort_keys=True, default=str
            ).encode("utf-8")
        ).hexdigest()
        return CandidateCreate.model_validate(
            {
                "scope": {
                    "sourceSystem": str(snapshot.get("sourceSystem") or ""),
                    "environment": str(snapshot.get("environment") or ""),
                    "scopeKind": scope_kind,
                    "scopeId": scope_id,
                },
                "fingerprint": fingerprint,
                "component": component[:128],
                "incidentKind": incident_kind[:128],
                "sourceVersion": source_version[:64],
                "title": f"{component}: {summary}"[:256],
                "diagnosis": summary[:2_000],
                "remediation": remediation,
                "confidence": min(1.0, max(0.0, float(analysis.get("confidence") or 0))),
                "originAnalysisId": analysis_id,
                "evidence": [
                    {
                        "evidenceType": evidence_type,
                        "referenceId": analysis_id,
                        "contentSha256": content_sha,
                        "claim": "The scoped automated analysis is available for administrator review.",
                    }
                ],
            }
        )

    def _transition(
        self,
        scope: KnowledgeScope,
        current: dict[str, Any],
        action: RevisionAction,
        *,
        target_status: str,
        event_type: str,
        updates: dict[str, Any] | None = None,
        evidence: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        revision = int(current["revision"]) + 1
        now = _now()
        next_item = dict(current)
        next_item.update(updates or {})
        next_item.update(
            {
                "revision": revision,
                "status": target_status,
                "changedAt": now,
            }
        )
        event = _event(
            current["itemId"],
            revision,
            event_type,
            action.actor,
            action.reason,
            now,
        )
        return self._repository.append_revision(
            scope,
            current["itemId"],
            action.expected_revision,
            next_item,
            evidence or [],
            event,
        )


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _evidence_rows(
    item_id: str,
    revision: int,
    created_at: str,
    references: list[Any],
) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for reference in references:
        body = reference.model_dump(mode="json", by_alias=True)
        digest = hashlib.sha256(
            "|".join(
                (
                    item_id,
                    str(body["evidenceType"]),
                    str(body["referenceId"]),
                    str(body.get("contentSha256") or ""),
                )
            ).encode("utf-8")
        ).hexdigest()
        rows.append(
            {
                "evidenceId": digest,
                "itemId": item_id,
                "revision": revision,
                **body,
                "createdAt": created_at,
            }
        )
    return rows


def _event(
    item_id: str,
    revision: int,
    event_type: str,
    actor: str,
    reason: str,
    created_at: str,
) -> dict[str, Any]:
    event_id = hashlib.sha256(f"{item_id}|{revision}|{event_type}".encode("utf-8")).hexdigest()
    return {
        "eventId": event_id,
        "itemId": item_id,
        "revision": revision,
        "eventType": event_type,
        "actor": actor,
        "reason": reason,
        "createdAt": created_at,
    }


def re_full_sha256(value: str) -> bool:
    return len(value) == 64 and all(character in "0123456789abcdef" for character in value)

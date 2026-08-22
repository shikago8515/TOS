from __future__ import annotations

import sys
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import MagicMock
from unittest.mock import patch

import pymysql

from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.config import Settings  # noqa: E402
from app.knowledge.api import build_knowledge_router  # noqa: E402
from app.knowledge.contracts import (  # noqa: E402
    CandidateCreate,
    EvidenceReference,
    InvalidateAction,
    KnowledgeListQuery,
    KnowledgeScope,
    KnowledgeSearch,
    ReviewAction,
    RevisionAction,
    VerificationAction,
)
from app.knowledge.errors import (  # noqa: E402
    InvalidKnowledgeTransition,
    KnowledgeConflict,
    RevisionConflict,
)
from app.knowledge.repository import (  # noqa: E402
    MemoryKnowledgeRepository,
    MySqlKnowledgeRepository,
)
from app.knowledge.service import KnowledgeService  # noqa: E402


FINGERPRINT = "a" * 64


def scope(tenant: str = "tenant-a", environment: str = "prod") -> KnowledgeScope:
    return KnowledgeScope(
        sourceSystem="tos",
        environment=environment,
        scopeKind="tenant",
        scopeId=tenant,
    )


def candidate(
    *,
    tenant: str = "tenant-a",
    origin: str = "analysis-1",
    version: str = "1.2.3",
) -> CandidateCreate:
    return CandidateCreate.model_validate(
        {
            "scope": scope(tenant).model_dump(mode="json", by_alias=True),
            "fingerprint": FINGERPRINT,
            "component": "identity-api",
            "incidentKind": "http.503",
            "sourceVersion": version,
            "title": "Avatar storage dependency unavailable",
            "diagnosis": "The identity service could not reach its object storage dependency.",
            "remediation": ["Verify the storage dependency health before retrying."],
            "confidence": 0.91,
            "originAnalysisId": origin,
            "evidence": [
                {
                    "evidenceType": "incident_analysis",
                    "referenceId": origin,
                    "contentSha256": "b" * 64,
                    "claim": "The scoped incident analysis identified a dependency failure.",
                }
            ],
        }
    )


def review(revision: int, decision: str = "approve") -> ReviewAction:
    return ReviewAction(
        expectedRevision=revision,
        actor="admin-1",
        reason="Reviewed against the scoped incident evidence.",
        decision=decision,
    )


def verify(revision: int, result: str = "passed") -> VerificationAction:
    evidence = []
    if result == "passed":
        evidence = [
            {
                "evidenceType": "verification",
                "referenceId": "verification-1",
                "contentSha256": "c" * 64,
                "claim": "The controlled reproduction passed after the remediation.",
            }
        ]
    return VerificationAction(
        expectedRevision=revision,
        actor="admin-1",
        reason="Controlled verification completed.",
        result=result,
        evidence=evidence,
    )


class KnowledgeContractTests(unittest.TestCase):
    def test_typed_evidence_rejects_paths_urls_secrets_and_multiline_logs(self) -> None:
        for claim in (
            r"See C:\\work\\secret.py",
            "See https://internal.example/path",
            "token=abcdef",
            "first log line\nsecond log line",
        ):
            with self.subTest(claim=claim), self.assertRaises(ValidationError):
                EvidenceReference(
                    evidenceType="verification",
                    referenceId="verification-1",
                    claim=claim,
                )

    def test_candidate_requires_its_origin_analysis_reference(self) -> None:
        body = candidate().model_dump(mode="json", by_alias=True)
        body["evidence"][0]["referenceId"] = "different-analysis"
        with self.assertRaises(ValidationError):
            CandidateCreate.model_validate(body)


class KnowledgeServiceTests(unittest.TestCase):
    def setUp(self) -> None:
        self.repository = MemoryKnowledgeRepository()
        self.service = KnowledgeService(self.repository)

    def _activate(self, request: CandidateCreate) -> dict:
        created = self.service.create_candidate(request)["item"]
        reviewed = self.service.review(request.scope, created["itemId"], review(1))
        verified = self.service.verify(request.scope, created["itemId"], verify(2))
        return self.service.promote(
            request.scope,
            created["itemId"],
            RevisionAction(
                expectedRevision=verified["revision"],
                actor="admin-1",
                reason="Approved verified knowledge for retrieval.",
            ),
        )

    def test_candidate_creation_is_idempotent_but_body_conflicts(self) -> None:
        request = candidate()
        first = self.service.create_candidate(request)
        second = self.service.create_candidate(request)
        self.assertTrue(first["created"])
        self.assertFalse(second["created"])
        self.assertEqual(first["item"]["itemId"], second["item"]["itemId"])

        changed = candidate().model_copy(update={"diagnosis": "A different diagnosis."})
        with self.assertRaises(KnowledgeConflict):
            self.service.create_candidate(changed)

    def test_review_and_verification_are_both_required_before_promotion(self) -> None:
        request = candidate()
        item = self.service.create_candidate(request)["item"]
        with self.assertRaises(InvalidKnowledgeTransition):
            self.service.promote(
                request.scope,
                item["itemId"],
                RevisionAction(
                    expectedRevision=1,
                    actor="admin-1",
                    reason="Promotion must not skip controls.",
                ),
            )

        reviewed = self.service.review(request.scope, item["itemId"], review(1))
        with self.assertRaises(InvalidKnowledgeTransition):
            self.service.promote(
                request.scope,
                item["itemId"],
                RevisionAction(
                    expectedRevision=2,
                    actor="admin-1",
                    reason="Verification has not passed yet.",
                ),
            )
        verified = self.service.verify(request.scope, item["itemId"], verify(2))
        active = self.service.promote(
            request.scope,
            item["itemId"],
            RevisionAction(
                expectedRevision=verified["revision"],
                actor="admin-1",
                reason="Reviewed verification is ready for activation.",
            ),
        )
        self.assertEqual("active", active["status"])
        self.assertEqual("passed", active["verificationStatus"])
        self.assertEqual(4, active["revision"])
        detail = self.service.get_detail(request.scope, item["itemId"])
        assert detail is not None
        self.assertEqual(4, len(detail["events"]))
        self.assertEqual(2, len(detail["evidence"]))

    def test_cross_tenant_version_isolation_and_stale_exclusion(self) -> None:
        request_a = candidate(tenant="tenant-a", origin="analysis-a")
        active = self._activate(request_a)
        self._activate(candidate(tenant="tenant-b", origin="analysis-b"))

        query_a = KnowledgeSearch(
            scope=request_a.scope,
            fingerprint=FINGERPRINT,
            component="identity-api",
            incidentKind="http.503",
            sourceVersion="1.2.3",
        )
        found = self.service.search(query_a)
        self.assertFalse(found["degraded"])
        self.assertEqual([active["itemId"]], [item["itemId"] for item in found["items"]])

        wrong_version = query_a.model_copy(update={"source_version": "1.2.4"})
        self.assertEqual([], self.service.search(wrong_version)["items"])
        self.assertIsNone(self.service.get_detail(scope("tenant-b"), active["itemId"]))

        stale = self.service.invalidate(
            request_a.scope,
            active["itemId"],
            InvalidateAction(
                expectedRevision=active["revision"],
                actor="admin-1",
                reason="A later release changed this failure mechanism.",
                targetStatus="stale",
            ),
        )
        self.assertEqual("stale", stale["status"])
        self.assertEqual([], self.service.search(query_a)["items"])

    def test_structural_search_still_requires_exact_scope_environment_and_version(self) -> None:
        request = candidate(origin="analysis-structural")
        active = self._activate(request)
        structural = KnowledgeSearch(
            scope=request.scope,
            component="identity-api",
            incidentKind="http.503",
            sourceVersion="1.2.3",
        )
        self.assertEqual(
            [active["itemId"]],
            [item["itemId"] for item in self.service.search(structural)["items"]],
        )
        other_environment = structural.model_copy(
            update={"scope": scope(environment="staging")}
        )
        self.assertEqual([], self.service.search(other_environment)["items"])

    def test_revision_conflict_prevents_lost_review(self) -> None:
        request = candidate()
        item = self.service.create_candidate(request)["item"]
        self.service.review(request.scope, item["itemId"], review(1))
        with self.assertRaises(RevisionConflict):
            self.service.verify(request.scope, item["itemId"], verify(1))

    def test_search_failure_is_fail_open(self) -> None:
        class FailingRepository(MemoryKnowledgeRepository):
            def search(self, query: KnowledgeSearch) -> list[dict]:
                raise RuntimeError("database unavailable")

        service = KnowledgeService(FailingRepository())
        with patch("app.knowledge.service.LOGGER.exception"):
            result = service.search(
                KnowledgeSearch(
                    scope=scope(),
                    fingerprint=FINGERPRINT,
                    sourceVersion="1.2.3",
                )
            )
        self.assertEqual([], result["items"])
        self.assertTrue(result["degraded"])

    def test_rejected_candidate_is_never_retrieved(self) -> None:
        request = candidate(origin="analysis-rejected")
        item = self.service.create_candidate(request)["item"]
        rejected = self.service.review(
            request.scope, item["itemId"], review(1, decision="reject")
        )
        self.assertEqual("rejected", rejected["status"])
        result = self.service.search(
            KnowledgeSearch(
                scope=request.scope,
                fingerprint=FINGERPRINT,
                sourceVersion="1.2.3",
            )
        )
        self.assertEqual([], result["items"])


class KnowledgeApiTests(unittest.TestCase):
    def setUp(self) -> None:
        settings = replace(Settings.from_env(), internal_token="internal-test-token")
        self.service = KnowledgeService(MemoryKnowledgeRepository())
        app = FastAPI()
        app.include_router(build_knowledge_router(settings, self.service))
        self.client = TestClient(app)
        self.headers = {"Authorization": "Bearer internal-test-token"}

    def test_internal_token_and_full_scope_are_required(self) -> None:
        payload = candidate().model_dump(mode="json", by_alias=True)
        self.assertEqual(
            401,
            self.client.post("/internal/v1/knowledge/candidates", json=payload).status_code,
        )
        created = self.client.post(
            "/internal/v1/knowledge/candidates", headers=self.headers, json=payload
        )
        self.assertEqual(200, created.status_code, created.text)
        item_id = created.json()["item"]["itemId"]

        self.assertEqual(
            422,
            self.client.get("/internal/v1/knowledge", headers=self.headers).status_code,
        )
        forged = self.client.get(
            f"/internal/v1/knowledge/tos/prod/tenant/tenant-b/{item_id}",
            headers=self.headers,
        )
        self.assertEqual(404, forged.status_code, forged.text)

    def test_api_returns_409_for_stale_revision(self) -> None:
        payload = candidate().model_dump(mode="json", by_alias=True)
        created = self.client.post(
            "/internal/v1/knowledge/candidates", headers=self.headers, json=payload
        ).json()["item"]
        path = (
            f"/internal/v1/knowledge/tos/prod/tenant/tenant-a/{created['itemId']}/review"
        )
        self.assertEqual(
            200,
            self.client.post(
                path,
                headers=self.headers,
                json=review(1).model_dump(mode="json", by_alias=True),
            ).status_code,
        )
        stale = self.client.post(
            path,
            headers=self.headers,
            json=review(1).model_dump(mode="json", by_alias=True),
        )
        self.assertEqual(409, stale.status_code, stale.text)


class KnowledgeMySqlRepositoryTests(unittest.TestCase):
    def test_search_binds_parameters_in_sql_placeholder_order(self) -> None:
        cursor = MagicMock()
        cursor.fetchall.return_value = []
        connection = MagicMock()
        connection.cursor.return_value.__enter__.return_value = cursor
        pool = MagicMock()
        pool.acquire.return_value.__enter__.return_value = connection
        repository = object.__new__(MySqlKnowledgeRepository)
        repository._pool = pool
        repository.search(
            KnowledgeSearch(
                scope=scope(),
                fingerprint=FINGERPRINT,
                component="identity-api",
                incidentKind="http.503",
                sourceVersion="1.2.3",
            )
        )
        params = cursor.execute.call_args.args[1]
        self.assertEqual(("tos", "prod", "tenant", "tenant-a"), params[0:4])
        self.assertEqual("1.2.3", params[4])
        self.assertEqual(FINGERPRINT, params[5])
        self.assertEqual(("identity-api", "http.503"), params[6:8])
        self.assertEqual(FINGERPRINT, params[8])
        self.assertEqual(10, params[9])

    def test_concurrent_deadlock_is_normalized_to_revision_conflict(self) -> None:
        class DeadlockCursor:
            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return None

            def execute(self, *_args):
                raise pymysql.err.OperationalError(1213, "deadlock")

        connection = MagicMock()
        connection.cursor.return_value = DeadlockCursor()
        pool = MagicMock()
        pool.acquire.return_value.__enter__.return_value = connection
        repository = object.__new__(MySqlKnowledgeRepository)
        repository._pool = pool
        repository.get_item = MagicMock(return_value={"revision": 2})
        with self.assertRaises(RevisionConflict) as raised:
            repository.append_revision(
                scope(),
                "knowledge-item-1",
                1,
                {"revision": 2},
                [],
                {},
            )
        self.assertIn("current 2", str(raised.exception))


if __name__ == "__main__":
    unittest.main()

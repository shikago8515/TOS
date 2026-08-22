from __future__ import annotations

import asyncio
import os
import sys
import time
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient


BACKEND_ROOT = Path(__file__).resolve().parents[1]
OBSERVER_ROOT = BACKEND_ROOT.parent / "run-observer"
for root in (str(BACKEND_ROOT), str(OBSERVER_ROOT)):
    if root not in sys.path:
        sys.path.insert(0, root)

from api import run_observer_api  # noqa: E402
from app.config import Settings  # noqa: E402
from app.main import create_app  # noqa: E402
from app.source_investigation.contracts import SourceInvestigationCreate  # noqa: E402
from app.source_investigation.credentials import (  # noqa: E402
    SourceAgentCredentialClaims,
    issue_source_agent_credential,
)
from app.store import MemoryEventStore  # noqa: E402
from modules.run_observer_bridge.client import RunObserverBridgeClient  # noqa: E402


LUENTHAI_ROOT = Path(os.getenv("LUENTHAI_AGENT_ROOT", ""))
if LUENTHAI_ROOT.is_dir() and str(LUENTHAI_ROOT) not in sys.path:
    sys.path.insert(0, str(LUENTHAI_ROOT))
try:
    from plugins.source_diagnostics.transport import (  # type: ignore[import-not-found]  # noqa: E402
        ObserverTransport,
        TransportError,
    )
except ImportError:  # pragma: no cover - portable TOS checkout without LuenThai
    ObserverTransport = None  # type: ignore[assignment,misc]
    TransportError = RuntimeError  # type: ignore[assignment,misc]


SIGNING_KEY = "source-agent-e2e-signing-key-at-least-32-bytes"


class _TestClientTransport(httpx.BaseTransport):
    """Let the real synchronous LuenThai HTTP client call a FastAPI TestClient."""

    def __init__(self, client: TestClient) -> None:
        self._client = client

    def handle_request(self, request: httpx.Request) -> httpx.Response:
        response = self._client.request(
            request.method,
            request.url.raw_path.decode("ascii"),
            headers=dict(request.headers),
            content=request.read(),
        )
        return httpx.Response(
            response.status_code,
            headers=response.headers,
            content=response.content,
            request=request,
        )


@unittest.skipUnless(
    ObserverTransport is not None,
    "set LUENTHAI_AGENT_ROOT to run the cross-repository Source Agent E2E",
)
class LuenThaiSourceAgentEndToEndTests(unittest.TestCase):
    def test_signed_credential_through_tos_proxy_and_observer(self) -> None:
        settings = replace(
            Settings.from_env(),
            environment="server",
            ingest_token="e2e-ingest-token",
            internal_token="e2e-internal-token",
            source_agent_token=SIGNING_KEY,
            ingest_source_system="tos",
        )
        observer_app = create_app(settings=settings, store=MemoryEventStore())
        bridge = RunObserverBridgeClient()
        bridge.base_url = "http://observer.internal"
        bridge.source_agent_token = SIGNING_KEY
        bridge._client = httpx.AsyncClient(
            transport=httpx.ASGITransport(app=observer_app),
            base_url="http://observer.internal",
        )
        proxy_app = FastAPI()
        proxy_app.include_router(run_observer_api.router, prefix="/api")

        credential = issue_source_agent_credential(SIGNING_KEY, _claims())
        registration = _registration()
        with (
            patch.dict(os.environ, {"RUN_OBSERVER_ENVIRONMENT": "server"}),
            patch.object(run_observer_api, "bridge", bridge),
            TestClient(observer_app),
            TestClient(proxy_app) as proxy_client,
            httpx.Client(transport=_TestClientTransport(proxy_client)) as http_client,
        ):
            transport = ObserverTransport(
                "http://127.0.0.1:8000/api/run-observer",
                credential,
                client=http_client,
            )
            self.assertTrue(transport.register(registration)["ok"])

            created = observer_app.state.source_investigation_broker.create(
                _investigation()
            )
            self.assertTrue(created["created"])
            polled = transport.poll("luenthai-e2e-agent", wait_seconds=0)
            job = polled["job"]
            self.assertEqual(created["job"]["jobId"], job["jobId"])
            self.assertEqual(["tos-main"], job["workspaceAliases"])

            heartbeat = transport.heartbeat(
                job["jobId"],
                {
                    "agentId": "luenthai-e2e-agent",
                    "leaseId": job["leaseId"],
                    "progress": {
                        "phase": "source.scan",
                        "title": "Read-only source scan",
                        "tool": "source.search",
                        "status": "running",
                    },
                },
            )
            self.assertTrue(heartbeat["ok"])
            completed = transport.complete(
                job["jobId"],
                {
                    "agentId": "luenthai-e2e-agent",
                    "leaseId": job["leaseId"],
                    "outcome": "completed",
                    "result": {
                        "summary": "The mapped shipping adapter needs review.",
                        "confidence": 0.9,
                        "proposal": {
                            "summary": "Review a bounded adapter change.",
                            "approvalRequired": True,
                        },
                        "sourceRefs": [],
                    },
                },
            )
            self.assertTrue(completed["ok"])
            detail = observer_app.state.source_investigation_broker.get(job["jobId"])
            self.assertEqual("completed", detail["job"]["status"])

            widened = _registration()
            widened["bindings"][0]["workspaces"][0]["modules"] = ["billing"]
            with self.assertRaises(TransportError):
                transport.register(widened)
            with self.assertRaises(TransportError):
                transport.poll("another-agent", wait_seconds=0)

            root_transport = ObserverTransport(
                "http://127.0.0.1:8000/api/run-observer",
                SIGNING_KEY,
                client=http_client,
            )
            with self.assertRaises(TransportError):
                root_transport.register(registration)

            expired_transport = ObserverTransport(
                "http://127.0.0.1:8000/api/run-observer",
                _expired_credential(),
                client=http_client,
            )
            with self.assertRaises(TransportError):
                expired_transport.register(registration)

        asyncio.run(bridge.close())


def _claims(*, issued_at: int | None = None) -> SourceAgentCredentialClaims:
    now = int(time.time()) if issued_at is None else issued_at
    return SourceAgentCredentialClaims.model_validate(
        {
            "version": 1,
            "agentId": "luenthai-e2e-agent",
            "sourceSystem": "tos",
            "environment": "server",
            "scopeKind": "tenant",
            "scopeId": "tenant-e2e",
            "workspaces": [
                {"repoAlias": "tos-main", "modules": ["shipping", "identity"]}
            ],
            "issuedAt": now,
            "expiresAt": now + 3_600,
        }
    )


def _expired_credential() -> str:
    past = int(time.time()) - 7_200
    with patch("app.source_investigation.credentials.time.time", return_value=past):
        return issue_source_agent_credential(SIGNING_KEY, _claims(issued_at=past))


def _registration() -> dict[str, object]:
    return {
        "agentId": "luenthai-e2e-agent",
        "agentVersion": "1.0.0",
        "bindings": [
            {
                "sourceSystem": "tos",
                "environment": "server",
                "scopeKind": "tenant",
                "scopeId": "tenant-e2e",
                "workspaces": [
                    {"repoAlias": "tos-main", "modules": ["shipping"]}
                ],
            }
        ],
    }


def _investigation() -> SourceInvestigationCreate:
    return SourceInvestigationCreate.model_validate(
        {
            "sourceSystem": "tos",
            "environment": "server",
            "scopeKind": "tenant",
            "scopeId": "tenant-e2e",
            "module": "shipping",
            "subjectRef": {
                "kind": "run",
                "runId": "run-e2e",
                "canonicalRunKey": "a" * 64,
                "attemptId": "attempt-e2e",
                "analysisId": "analysis-e2e",
            },
            "cloudAnalysis": {
                "analysisId": "analysis-e2e",
                "summary": "Cloud analysis found a shipping timeout.",
                "confidence": 0.75,
            },
            "references": [{"kind": "run", "refId": "run-e2e"}],
        }
    )


if __name__ == "__main__":
    unittest.main()

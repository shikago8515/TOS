from __future__ import annotations

import base64
import json
import os
import sys
import threading
import unittest
from dataclasses import replace
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.config import Settings  # noqa: E402
from app.main import create_app  # noqa: E402
from app.model_config.repository import MemoryModelConfigRepository  # noqa: E402
from app.store import MemoryEventStore  # noqa: E402


ENCRYPTION_KEY = base64.b64encode(b"e" * 32).decode("ascii")


class _StrictModelMock:
    def __init__(self, api_key: str) -> None:
        self.api_key = api_key
        self.requests: list[dict[str, Any]] = []
        self.redirect_target_hits = 0
        self.fail_requests = False
        self.fabricate_evidence = False
        self._lock = threading.Lock()
        owner = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:  # noqa: N802
                length = int(self.headers.get("content-length") or 0)
                raw = self.rfile.read(length)
                try:
                    payload = json.loads(raw)
                except (TypeError, ValueError):
                    payload = {}
                with owner._lock:
                    owner.requests.append(
                        {
                            "path": self.path,
                            "authorization": self.headers.get("authorization", ""),
                            "payload": payload,
                            "raw": raw,
                        }
                    )

                if self.path == "/redirect":
                    self.send_response(302)
                    self.send_header("Location", owner.url("/redirect-target"))
                    self.end_headers()
                    return
                if self.path == "/redirect-target":
                    with owner._lock:
                        owner.redirect_target_hits += 1
                    self._json_response(200, {"unexpected": True})
                    return
                if self.path != "/v1/chat/completions":
                    self._json_response(404, {"error": "not found"})
                    return
                if self.headers.get("authorization") != f"Bearer {owner.api_key}":
                    self._json_response(401, {"error": "unauthorized"})
                    return
                if owner.fail_requests:
                    self._json_response(503, {"error": "provider unavailable"})
                    return

                messages = payload.get("messages") or []
                system = str(messages[0].get("content") or "") if messages else ""
                user_content = str(messages[-1].get("content") or "") if messages else ""
                if "Analyze this failed automation run" in system:
                    content = {
                        "summary": f"run provider result {owner.api_key}",
                        "category": "network",
                        "confidence": 0.93,
                        "suggestions": ["inspect the gateway"],
                        "safeToRetry": True,
                        "evidence": ["network timeout while opening page"],
                    }
                elif "只能根据已授权的只读证据回答" in system:
                    if "你是什么模型" in user_content:
                        answer = "当前使用的模型是 strict-local-model。"
                        grounded_evidence = "modelService.modelId=strict-local-model"
                    elif '"question":"hello"' in user_content:
                        answer = "你好，我可以继续帮你分析当前运行问题。"
                        grounded_evidence = "network timeout while opening page"
                    else:
                        answer = "页面等待超时，请核对网关和当前运行记录。"
                        grounded_evidence = "network timeout while opening page"
                    content = {
                        "answer": f"{answer} credential={owner.api_key}",
                        "evidence": [
                            "fabricated provider evidence"
                            if owner.fabricate_evidence
                            else grounded_evidence
                        ],
                    }
                elif "Analyze only system-incident evidence" in system:
                    content = {
                        "summary": f"incident provider result {owner.api_key}",
                        "category": "availability",
                        "confidence": 0.91,
                        "suggestions": ["inspect the identity upstream"],
                        "evidence": ["avatar upload returned 503"],
                    }
                elif "Answer only from incident evidence" in system:
                    content = {
                        "answer": f"The avatar upstream returned 503. {owner.api_key}",
                        "evidence": [
                            "fabricated provider evidence"
                            if owner.fabricate_evidence
                            else "avatar upload returned 503"
                        ],
                    }
                else:
                    content = {"ok": True}
                self._json_response(
                    200,
                    {"choices": [{"message": {"content": json.dumps(content)}}]},
                )

            def log_message(self, _format: str, *_args: object) -> None:
                return

            def _json_response(self, status: int, payload: dict[str, Any]) -> None:
                body = json.dumps(payload).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._thread = threading.Thread(
            target=self._server.serve_forever,
            name="strict-model-mock",
            daemon=True,
        )

    def start(self) -> None:
        self._thread.start()

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()
        self._thread.join(timeout=3)

    def url(self, path: str = "/v1/chat/completions") -> str:
        return f"http://127.0.0.1:{self._server.server_port}{path}"


class DynamicModelEndToEndTests(unittest.TestCase):
    def setUp(self) -> None:
        self.api_key = "strict-provider-secret-9f3a"
        self.model = _StrictModelMock(self.api_key)
        self.model.start()
        self.repository = MemoryModelConfigRepository()
        self.settings = replace(
            Settings.from_env(),
            environment="test",
            ingest_token="e2e-ingest-token",
            internal_token="e2e-internal-token",
            source_agent_token="",
            ingest_source_system="example-system",
            config_encryption_key=ENCRYPTION_KEY,
            agent_runtime_max_attempts=1,
            agent_runtime_retry_base_seconds=0,
            agent_runtime_retry_max_seconds=0,
            agent_runtime_task_timeout_seconds=5,
            analyzer_workers=2,
            incident_analysis_cooldown_seconds=3600,
        )
        self.proxy_environment = {
            name: os.environ.get(name)
            for name in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY")
        }
        os.environ.update(
            {
                "HTTP_PROXY": "http://127.0.0.1:1",
                "HTTPS_PROXY": "http://127.0.0.1:1",
                "ALL_PROXY": "http://127.0.0.1:1",
                "NO_PROXY": "",
            }
        )
        self.context = TestClient(
            create_app(
                settings=self.settings,
                store=MemoryEventStore(),
                model_config_repository=self.repository,
            )
        )
        self.client = self.context.__enter__()
        self.internal = {"Authorization": "Bearer e2e-internal-token"}
        self.ingest = {"Authorization": "Bearer e2e-ingest-token"}

    def tearDown(self) -> None:
        self.context.__exit__(None, None, None)
        self.model.close()
        for name, value in self.proxy_environment.items():
            if value is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = value

    def test_dynamic_model_drives_run_incident_and_assistants_without_secret_echo(self) -> None:
        payload = {
            "provider": "openai-compatible",
            "endpoint": self.model.url(),
            "model": "strict-local-model",
            "apiKey": self.api_key,
            "timeoutSeconds": 5,
        }
        tested = self.client.post(
            "/internal/v1/model-config:test", headers=self.internal, json=payload
        )
        self.assertEqual(200, tested.status_code, tested.text)
        updated = self.client.put(
            "/internal/v1/model-config", headers=self.internal, json=payload
        )
        self.assertEqual(200, updated.status_code, updated.text)
        self.assertNotIn(self.api_key, updated.text)
        fetched = self.client.get("/internal/v1/model-config", headers=self.internal)
        self.assertNotIn(self.api_key, fetched.text)

        row = self.repository.encrypted_row or {}
        stored = bytes(row["api_key_nonce"]) + bytes(row["api_key_ciphertext"])
        self.assertNotIn(self.api_key.encode(), stored)

        run_batch = {
            "events": [
                {
                    "schemaVersion": "1.0",
                    "eventId": "dynamic-e2e-start",
                    "source": {
                        "system": "example-system",
                        "instanceId": "helper-dynamic",
                        "environment": "test",
                    },
                    "run": {
                        "runId": "dynamic-e2e-run",
                        "moduleId": "profile",
                        "attemptId": "attempt-1",
                    },
                    "scope": {"tenantId": "tenant-dynamic", "ownerUserId": "user-dynamic"},
                    "sequence": 0,
                    "type": "run.started",
                    "occurredAt": "2026-08-13T02:00:00Z",
                    "payload": {},
                },
                {
                    "schemaVersion": "1.0",
                    "eventId": "dynamic-e2e-failed",
                    "source": {
                        "system": "example-system",
                        "instanceId": "helper-dynamic",
                        "environment": "test",
                    },
                    "run": {
                        "runId": "dynamic-e2e-run",
                        "moduleId": "profile",
                        "attemptId": "attempt-1",
                    },
                    "scope": {"tenantId": "tenant-dynamic", "ownerUserId": "user-dynamic"},
                    "sequence": 1,
                    "type": "run.failed",
                    "occurredAt": "2026-08-13T02:00:01Z",
                    "payload": {"message": "network timeout while opening page"},
                },
            ]
        }
        ingested = self.client.post("/v1/events:batch", headers=self.ingest, json=run_batch)
        self.assertEqual(200, ingested.status_code, ingested.text)
        canonical_key = ingested.json()["runs"][-1]["canonicalRunKey"]
        analysis = self.client.post(
            f"/internal/v1/runs/by-key/{canonical_key}/analysis:retry",
            headers=self.internal,
        )
        self.assertEqual(200, analysis.status_code, analysis.text)
        self.assertEqual("http-agent", analysis.json()["analysis"]["provider"])
        self.assertNotIn(self.api_key, analysis.text)
        answer = self.client.post(
            f"/internal/v1/runs/by-key/{canonical_key}/assistant:answer",
            headers=self.internal,
            json={"question": "Why did this fail?"},
        )
        self.assertEqual(200, answer.status_code, answer.text)
        self.assertEqual("http-agent", answer.json()["answer"]["provider"])
        self.assertNotIn(self.api_key, answer.text)

        identity_answer = self.client.post(
            f"/internal/v1/runs/by-key/{canonical_key}/assistant:answer",
            headers=self.internal,
            json={"question": "你是什么模型？"},
        )
        self.assertEqual(200, identity_answer.status_code, identity_answer.text)
        self.assertEqual("http-agent", identity_answer.json()["answer"]["provider"])
        self.assertIn("strict-local-model", identity_answer.json()["answer"]["answer"])
        self.assertIn(
            "modelService.modelId=strict-local-model",
            identity_answer.json()["answer"]["evidence"],
        )

        self.model.fabricate_evidence = True
        ungrounded = self.client.post(
            f"/internal/v1/runs/by-key/{canonical_key}/assistant:answer",
            headers=self.internal,
            json={"question": "Can an unsupported provider claim be trusted?"},
        )
        self.assertEqual(200, ungrounded.status_code, ungrounded.text)
        self.assertEqual("rules", ungrounded.json()["answer"]["provider"])
        self.assertNotIn("fabricated provider evidence", ungrounded.text)
        self.model.fabricate_evidence = False

        fingerprint = "b" * 64
        incident = {
            "incidents": [
                {
                    "schemaVersion": "1.0",
                    "incidentId": "dynamic-incident-1",
                    "source": {
                        "system": "example-system",
                        "instanceId": "helper-dynamic",
                        "environment": "test",
                        "version": "1.0.0",
                    },
                    "scope": {"tenantId": "tenant-dynamic", "ownerUserId": "user-dynamic"},
                    "type": "backend.http_error",
                    "severity": "error",
                    "occurredAt": "2026-08-13T02:01:00Z",
                    "summary": "avatar upload returned 503",
                    "fingerprint": fingerprint,
                    "details": {"name": "HttpError", "stack": "avatar upload returned 503"},
                }
            ]
        }
        accepted = self.client.post(
            "/v1/incidents:batch", headers=self.ingest, json=incident
        )
        self.assertEqual(200, accepted.status_code, accepted.text)
        incident_path = (
            "/internal/v1/incidents/example-system/test/tenant/tenant-dynamic/"
            + fingerprint
        )
        incident_analysis = self.client.post(
            f"{incident_path}/analysis:retry", headers=self.internal
        )
        self.assertEqual(200, incident_analysis.status_code, incident_analysis.text)
        self.assertEqual(
            "incident-http-agent", incident_analysis.json()["analysis"]["provider"]
        )
        self.assertNotIn(self.api_key, incident_analysis.text)
        incident_answer = self.client.post(
            f"{incident_path}/assistant:answer",
            headers=self.internal,
            json={"question": "What evidence explains the 503?"},
        )
        self.assertEqual(200, incident_answer.status_code, incident_answer.text)
        self.assertEqual(
            "incident-http-agent", incident_answer.json()["answer"]["provider"]
        )
        self.assertNotIn(self.api_key, incident_answer.text)

        recorded = list(self.model.requests)
        self.assertGreaterEqual(len(recorded), 5)
        self.assertTrue(
            all(item["authorization"] == f"Bearer {self.api_key}" for item in recorded)
        )
        self.assertTrue(all(self.api_key.encode() not in item["raw"] for item in recorded))

    def test_redirect_is_not_followed_and_provider_failure_degrades_to_rules(self) -> None:
        redirect = {
            "provider": "openai-compatible",
            "endpoint": self.model.url("/redirect"),
            "model": "strict-local-model",
            "apiKey": self.api_key,
            "timeoutSeconds": 5,
        }
        response = self.client.post(
            "/internal/v1/model-config:test", headers=self.internal, json=redirect
        )
        self.assertEqual(400, response.status_code, response.text)
        self.assertEqual(0, self.model.redirect_target_hits)

        configured = self.client.put(
            "/internal/v1/model-config",
            headers=self.internal,
            json={**redirect, "endpoint": self.model.url()},
        )
        self.assertEqual(200, configured.status_code, configured.text)
        self.model.fail_requests = True
        batch = {
            "events": [
                {
                    "schemaVersion": "1.0",
                    "eventId": "fallback-start",
                    "source": {
                        "system": "example-system",
                        "instanceId": "helper-fallback",
                        "environment": "test",
                    },
                    "run": {
                        "runId": "fallback-run",
                        "moduleId": "download",
                        "attemptId": "attempt-1",
                    },
                    "sequence": 0,
                    "type": "run.started",
                    "occurredAt": "2026-08-13T03:00:00Z",
                    "payload": {},
                },
                {
                    "schemaVersion": "1.0",
                    "eventId": "fallback-failed",
                    "source": {
                        "system": "example-system",
                        "instanceId": "helper-fallback",
                        "environment": "test",
                    },
                    "run": {
                        "runId": "fallback-run",
                        "moduleId": "download",
                        "attemptId": "attempt-1",
                    },
                    "sequence": 1,
                    "type": "run.failed",
                    "occurredAt": "2026-08-13T03:00:01Z",
                    "payload": {"message": "network timeout while opening page"},
                },
            ]
        }
        ingested = self.client.post("/v1/events:batch", headers=self.ingest, json=batch)
        self.assertEqual(200, ingested.status_code, ingested.text)
        key = ingested.json()["runs"][-1]["canonicalRunKey"]
        fallback = self.client.post(
            f"/internal/v1/runs/by-key/{key}/analysis:retry", headers=self.internal
        )
        self.assertEqual(200, fallback.status_code, fallback.text)
        self.assertEqual("rules", fallback.json()["analysis"]["provider"])


if __name__ == "__main__":
    unittest.main()

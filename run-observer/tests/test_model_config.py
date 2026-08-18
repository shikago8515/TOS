from __future__ import annotations

import base64
import sys
import unittest
from dataclasses import replace
from pathlib import Path

import httpx
from fastapi.testclient import TestClient


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.config import Settings  # noqa: E402
from app.main import create_app  # noqa: E402
from app.model_http import _PinnedDnsTransport  # noqa: E402
from app.model_config.contracts import ModelConfigPatch, ModelConfigSnapshot, ModelConfigTestRequest  # noqa: E402
from app.model_config.crypto import ConfigEncryptionError  # noqa: E402
from app.model_config.dynamic import AnalyzerManager  # noqa: E402
from app.model_config.repository import MemoryModelConfigRepository  # noqa: E402
from app.model_config.service import ModelConfigService, ModelConnectionTestError  # noqa: E402
from app.model_config.validation import ModelConfigValidationError, validate_snapshot  # noqa: E402
from app.store import MemoryEventStore  # noqa: E402


KEY = base64.b64encode(b"k" * 32).decode("ascii")
PUBLIC_RESOLVER = lambda _host, _port: ["93.184.216.34"]


def build_service(*, key: str = KEY, transport: httpx.BaseTransport | None = None):
    repository = MemoryModelConfigRepository()
    manager = AnalyzerManager(ModelConfigSnapshot(provider="rules"))
    service = ModelConfigService(
        repository,
        manager,
        encryption_key=key,
        environment="test",
        resolver=PUBLIC_RESOLVER,
        transport=transport,
    )
    service.start()
    return service, repository, manager


class ModelConfigTests(unittest.TestCase):
    def test_request_time_dns_pinning_rejects_rebinding_and_preserves_host_sni(self) -> None:
        forwarded: list[httpx.Request] = []

        def handler(request: httpx.Request) -> httpx.Response:
            forwarded.append(request)
            return httpx.Response(200, json={"ok": True})

        transport = _PinnedDnsTransport(
            resolver=lambda _host, _port: ["93.184.216.34"],
            inner=httpx.MockTransport(handler),
        )
        with httpx.Client(transport=transport) as client:
            response = client.post("https://models.example:8443/v1/chat/completions")
        self.assertEqual(200, response.status_code)
        self.assertEqual("93.184.216.34", forwarded[0].url.host)
        self.assertEqual("models.example:8443", forwarded[0].headers["host"])
        self.assertEqual("models.example", forwarded[0].extensions["sni_hostname"])

        rebound = _PinnedDnsTransport(
            resolver=lambda _host, _port: ["93.184.216.34", "127.0.0.1"],
            inner=httpx.MockTransport(handler),
        )
        with httpx.Client(transport=rebound) as client, self.assertRaisesRegex(
            httpx.ConnectError, "non-public"
        ):
            client.post("https://models.example/v1/chat/completions")

    def test_trusted_official_host_accepts_clash_fake_ip_without_weakening_ssrf(self) -> None:
        forwarded: list[httpx.Request] = []

        def handler(request: httpx.Request) -> httpx.Response:
            forwarded.append(request)
            return httpx.Response(200, json={"ok": True})

        trusted = _PinnedDnsTransport(
            resolver=lambda _host, _port: ["198.18.0.222"],
            inner=httpx.MockTransport(handler),
        )
        with httpx.Client(transport=trusted) as client:
            response = client.post("https://api.deepseek.com/chat/completions")
        self.assertEqual(200, response.status_code)
        self.assertEqual("198.18.0.222", forwarded[0].url.host)
        self.assertEqual("api.deepseek.com", forwarded[0].headers["host"])

        untrusted = _PinnedDnsTransport(
            resolver=lambda _host, _port: ["198.18.0.222"],
            inner=httpx.MockTransport(handler),
        )
        with httpx.Client(transport=untrusted) as client, self.assertRaisesRegex(
            httpx.ConnectError, "non-public"
        ):
            client.post("https://models.example/chat/completions")

    def test_api_key_is_encrypted_masked_preserved_and_explicitly_cleared(self) -> None:
        service, repository, manager = build_service()
        first = service.update(
            ModelConfigPatch(
                provider="openai-compatible",
                endpoint="https://models.example/v1/chat/completions",
                model="gpt-test",
                apiKey="super-secret-value",
                timeoutSeconds=9,
            )
        )
        row = repository.encrypted_row or {}
        stored_bytes = bytes(row["api_key_nonce"]) + bytes(row["api_key_ciphertext"])
        self.assertNotIn(b"super-secret-value", stored_bytes)
        self.assertTrue(first.hasApiKey)
        self.assertEqual(first.keyHint, "****alue")
        self.assertNotIn("apiKey", first.model_dump())

        service.update(
            ModelConfigPatch(
                provider="openai-compatible",
                endpoint="https://models.example/v1/chat/completions",
                model="gpt-next",
                apiKey="",
            )
        )
        self.assertEqual(manager.current()[0].apiKey, "super-secret-value")

        cleared = service.update(
            ModelConfigPatch(provider="rules", clearApiKey=True)
        )
        self.assertFalse(cleared.hasApiKey)
        self.assertIsNone((repository.encrypted_row or {})["api_key_ciphertext"])

    def test_missing_encryption_key_refuses_credential_persistence(self) -> None:
        service, _, _ = build_service(key="")
        with self.assertRaises(ConfigEncryptionError):
            service.update(
                ModelConfigPatch(
                    provider="openai-compatible",
                    endpoint="https://models.example/v1/chat/completions",
                    model="gpt-test",
                    apiKey="secret",
                )
            )

    def test_update_atomically_switches_run_and_incident_analyzers(self) -> None:
        service, _, manager = build_service()
        before = manager.current()
        service.update(
            ModelConfigPatch(
                provider="openai-compatible",
                endpoint="https://models.example/v1/chat/completions",
                model="gpt-test",
                apiKey="secret",
            )
        )
        after = manager.current()
        self.assertEqual(before[0].provider, "rules")
        self.assertEqual(after[0].provider, "openai-compatible")
        self.assertEqual(after[1].__class__.__name__, "HttpAgentAnalyzer")
        self.assertEqual(after[2].__class__.__name__, "HttpIncidentAnalyzer")

    def test_ssrf_validation_blocks_private_loopback_and_non_https_server_urls(self) -> None:
        cases = [
            ("https://127.0.0.1/v1/chat/completions", PUBLIC_RESOLVER),
            ("https://models.internal/v1/chat/completions", lambda _h, _p: ["10.0.0.8"]),
            ("http://models.example/v1/chat/completions", PUBLIC_RESOLVER),
        ]
        for endpoint, resolver in cases:
            with self.subTest(endpoint=endpoint), self.assertRaises(ModelConfigValidationError):
                validate_snapshot(
                    ModelConfigSnapshot(
                        provider="openai-compatible",
                        endpoint=endpoint,
                        model="gpt-test",
                        apiKey="secret",
                    ),
                    environment="production",
                    resolver=resolver,
                )

    def test_validation_accepts_fake_ip_only_for_built_in_official_https_hosts(self) -> None:
        fake_ip_resolver = lambda _host, _port: ["198.18.0.222"]
        accepted = validate_snapshot(
            ModelConfigSnapshot(
                provider="openai-compatible",
                endpoint="https://api.deepseek.com/chat/completions",
                model="deepseek-v4-flash",
                apiKey="secret",
            ),
            environment="production",
            resolver=fake_ip_resolver,
        )
        self.assertEqual("https://api.deepseek.com/chat/completions", accepted.endpoint)

        with self.assertRaisesRegex(ModelConfigValidationError, "non-public"):
            validate_snapshot(
                ModelConfigSnapshot(
                    provider="openai-compatible",
                    endpoint="https://models.example/chat/completions",
                    model="gpt-test",
                    apiKey="secret",
                ),
                environment="production",
                resolver=fake_ip_resolver,
            )

    def test_connection_test_validates_openai_envelope_without_demanding_json_content(self) -> None:
        requests: list[httpx.Request] = []

        def handler(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            return httpx.Response(
                200,
                json={"choices": [{"message": {"content": "OK"}}]},
            )

        service, repository, _ = build_service(transport=httpx.MockTransport(handler))
        result = service.test(
            ModelConfigTestRequest(
                provider="openai-compatible",
                endpoint="http://localhost:8080/v1/chat/completions",
                model="local-model",
                apiKey="temporary-key",
            )
        )
        self.assertTrue(result["ok"])
        self.assertIsNone(repository.encrypted_row)
        self.assertEqual(requests[0].headers["authorization"], "Bearer temporary-key")
        self.assertIn("messages", requests[0].read().decode("utf-8"))
        self.assertNotIn("response_format", requests[0].read().decode("utf-8"))

    def test_connection_test_rejects_non_compatible_success_payload(self) -> None:
        service, _, _ = build_service(
            transport=httpx.MockTransport(
                lambda _request: httpx.Response(200, json={"status": "ok"})
            )
        )
        with self.assertRaisesRegex(ModelConnectionTestError, "incompatible response"):
            service.test(
                ModelConfigTestRequest(
                    provider="openai-compatible",
                    endpoint="http://localhost:8080/v1/chat/completions",
                    model="local-model",
                    apiKey="temporary-key",
                )
            )

    def test_deepseek_balance_uses_official_read_only_endpoint_and_never_persists(self) -> None:
        requests: list[httpx.Request] = []

        def handler(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            return httpx.Response(
                200,
                json={
                    "is_available": True,
                    "balance_infos": [
                        {
                            "currency": "CNY",
                            "total_balance": "12.34000000",
                            "granted_balance": "2.34000000",
                            "topped_up_balance": "10.00000000",
                        },
                        {
                            "currency": "USD",
                            "total_balance": "1.50000000",
                            "granted_balance": "0.50000000",
                            "topped_up_balance": "1.00000000",
                        },
                    ],
                },
            )

        service, repository, _ = build_service(transport=httpx.MockTransport(handler))
        result = service.deepseek_balance(
            ModelConfigTestRequest(
                provider="openai-compatible",
                endpoint="https://api.deepseek.com/chat/completions",
                model="deepseek-v4-flash",
                apiKey="temporary-deepseek-key",
            )
        )

        self.assertTrue(result["isAvailable"])
        self.assertEqual("12.34000000", result["balanceInfos"][0]["totalBalance"])
        self.assertEqual("****-key", result["keyHint"])
        self.assertIsNone(repository.encrypted_row)
        self.assertEqual("GET", requests[0].method)
        self.assertEqual("https://api.deepseek.com/user/balance", str(requests[0].url))
        self.assertEqual("Bearer temporary-deepseek-key", requests[0].headers["authorization"])
        self.assertEqual(b"", requests[0].read())

    def test_deepseek_balance_rejects_other_providers_and_malformed_payloads(self) -> None:
        service, _, _ = build_service(transport=httpx.MockTransport(
            lambda _request: httpx.Response(200, json={"is_available": True, "balance_infos": "bad"})
        ))
        with self.assertRaisesRegex(ModelConnectionTestError, "official DeepSeek endpoint"):
            service.deepseek_balance(
                ModelConfigTestRequest(
                    provider="openai-compatible",
                    endpoint="https://models.example/v1/chat/completions",
                    model="deepseek-v4-flash",
                    apiKey="temporary-key",
                )
            )
        with self.assertRaisesRegex(ModelConnectionTestError, "incompatible balance response"):
            service.deepseek_balance(
                ModelConfigTestRequest(
                    provider="openai-compatible",
                    endpoint="https://api.deepseek.com/chat/completions",
                    model="deepseek-v4-flash",
                    apiKey="temporary-key",
                )
            )

    def test_connection_test_does_not_follow_endpoint_redirects(self) -> None:
        requests: list[httpx.Request] = []

        def handler(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            return httpx.Response(302, headers={"Location": "http://127.0.0.1/internal"})

        service, _, _ = build_service(transport=httpx.MockTransport(handler))
        with self.assertRaisesRegex(ModelConnectionTestError, "HTTP 302"):
            service.test(
                ModelConfigTestRequest(
                    provider="openai-compatible",
                    endpoint="http://localhost:8080/v1/chat/completions",
                    model="local-model",
                    apiKey="temporary-key",
                )
            )
        self.assertEqual(1, len(requests))

    def test_connection_test_translates_common_provider_statuses(self) -> None:
        cases = [
            (401, "API key was rejected"),
            (402, "insufficient balance"),
            (403, "not allowed to use this model"),
            (429, "rate limit"),
        ]
        for status_code, expected in cases:
            with self.subTest(status_code=status_code):
                service, _, _ = build_service(
                    transport=httpx.MockTransport(
                        lambda _request, code=status_code: httpx.Response(code)
                    )
                )
                with self.assertRaisesRegex(ModelConnectionTestError, expected):
                    service.test(
                        ModelConfigTestRequest(
                            provider="openai-compatible",
                            endpoint="http://localhost:8080/v1/chat/completions",
                            model="local-model",
                            apiKey="temporary-key",
                        )
                    )

    def test_internal_api_uses_exact_paths_and_never_returns_key(self) -> None:
        repository = MemoryModelConfigRepository()
        settings = replace(
            Settings.from_env(),
            ingest_token="ingest-test-token",
            internal_token="internal-test-token",
            config_encryption_key=KEY,
            environment="test",
        )
        context = TestClient(
            create_app(
                settings=settings,
                store=MemoryEventStore(),
                model_config_repository=repository,
            )
        )
        with context as client:
            headers = {"Authorization": "Bearer internal-test-token"}
            payload = {
                "provider": "openai-compatible",
                "endpoint": "http://localhost:8080/v1/chat/completions",
                "model": "local-model",
                "apiKey": "api-key-123456",
                "timeoutSeconds": 10,
            }
            self.assertEqual(401, client.get("/internal/v1/model-config").status_code)
            updated = client.put("/internal/v1/model-config", headers=headers, json=payload)
            self.assertEqual(200, updated.status_code, updated.text)
            fetched = client.get("/internal/v1/model-config", headers=headers)
            self.assertEqual(200, fetched.status_code)
            self.assertNotIn("apiKey", fetched.json())
            self.assertEqual(fetched.json()["keyHint"], "****3456")

            invalid_secret = "do-not-echo-" + ("x" * 2_100)
            invalid = client.put(
                "/internal/v1/model-config",
                headers=headers,
                json={**payload, "apiKey": invalid_secret},
            )
            self.assertEqual(400, invalid.status_code)
            self.assertNotIn("do-not-echo", invalid.text)


if __name__ == "__main__":
    unittest.main()

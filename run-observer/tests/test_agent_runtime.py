from __future__ import annotations

import tempfile
import threading
import time
import unittest
from pathlib import Path

from agent_runtime import (
    AgentRuntime,
    AgentTask,
    CircuitBreakerConfig,
    EvidenceCompactor,
    EvidenceItem,
    ProviderError,
    ProviderRegistry,
    ProviderResult,
    QueueFullError,
    RetryPolicy,
    RuntimeConfig,
    RuntimeTaskError,
    SQLiteRuntimeStore,
    ToolDefinition,
    ToolPermissionDenied,
    ToolRegistry,
)
from agent_runtime.tools import _safe_error_code, _safe_result_summary


class _Provider:
    name = "test"

    def __init__(self, handler):
        self.handler = handler

    def invoke(self, context, *, tools, deadline):
        return self.handler(context, tools, deadline)


class AgentRuntimeTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.temp_dir.name) / "runtime.sqlite3"

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def _runtime(self, handler, *, config=None, tools=None):
        providers = ProviderRegistry()
        providers.register(_Provider(handler))
        return AgentRuntime(
            providers,
            SQLiteRuntimeStore(self.db_path),
            tools=tools,
            config=config or RuntimeConfig(),
            sleeper=lambda _delay: None,
            random_source=lambda: 0.0,
        )

    def test_retries_transient_failure_and_persists_attempt_trace(self) -> None:
        calls = 0

        def handler(context, tools, deadline):
            nonlocal calls
            calls += 1
            if calls < 3:
                raise ProviderError("busy", code="overloaded", retryable=True)
            return ProviderResult({"answer": context.payload["value"]})

        config = RuntimeConfig(
            retry=RetryPolicy(base_delay_seconds=0.001, max_delay_seconds=0.001, jitter_ratio=0),
            circuit_breaker=CircuitBreakerConfig(failure_threshold=10),
        )
        runtime = self._runtime(handler, config=config)
        runtime.start()
        handle = runtime.submit(AgentTask(payload={"value": 7}, provider="test", timeout_seconds=2))
        record = handle.wait(2)
        attempts = runtime.store.list_attempts(handle.task_id)
        events = runtime.store.list_events(handle.task_id)
        runtime.close()

        self.assertEqual("succeeded", record["status"])
        self.assertEqual(7, record["result"]["output"]["answer"])
        self.assertEqual(["failed", "failed", "succeeded"], [item["status"] for item in attempts])
        self.assertEqual(2, len([item for item in events if item["event_type"] == "attempt.retry_scheduled"]))

    def test_scope_fair_scheduler_does_not_let_one_user_block_another(self) -> None:
        first_a_started = threading.Event()
        release_first_a = threading.Event()
        order: list[str] = []
        order_lock = threading.Lock()

        def handler(context, tools, deadline):
            label = context.payload["label"]
            with order_lock:
                order.append(label)
            if label == "a1":
                first_a_started.set()
                release_first_a.wait(1)
            return ProviderResult({"label": label})

        runtime = self._runtime(
            handler,
            config=RuntimeConfig(max_concurrency=2, max_pending=10, per_scope_concurrency=1),
        )
        runtime.start()
        a1 = runtime.submit(AgentTask(payload={"label": "a1"}, provider="test", scope_id="user-a"))
        self.assertTrue(first_a_started.wait(1))
        a2 = runtime.submit(AgentTask(payload={"label": "a2"}, provider="test", scope_id="user-a"))
        b1 = runtime.submit(AgentTask(payload={"label": "b1"}, provider="test", scope_id="user-b"))
        b1.wait(1)
        release_first_a.set()
        a1.wait(1)
        a2.wait(1)
        runtime.close()

        self.assertLess(order.index("b1"), order.index("a2"))

    def test_pending_queue_has_an_explicit_backpressure_limit(self) -> None:
        started = threading.Event()
        release = threading.Event()

        def handler(context, tools, deadline):
            started.set()
            release.wait(1)
            return ProviderResult({"ok": True})

        runtime = self._runtime(
            handler,
            config=RuntimeConfig(max_concurrency=1, max_pending=1, per_scope_concurrency=1),
        )
        runtime.start()
        active = runtime.submit(AgentTask(payload={}, provider="test"))
        self.assertTrue(started.wait(1))
        pending = runtime.submit(AgentTask(payload={}, provider="test"))
        with self.assertRaises(QueueFullError):
            runtime.submit(AgentTask(payload={}, provider="test"))
        release.set()
        active.wait(1)
        pending.wait(1)
        runtime.close()

    def test_timeout_opens_circuit_and_short_circuits_next_task(self) -> None:
        def handler(context, tools, deadline):
            time.sleep(0.2)
            return ProviderResult({"late": True})

        runtime = self._runtime(
            handler,
            config=RuntimeConfig(
                max_concurrency=1,
                retry=RetryPolicy(base_delay_seconds=0, max_delay_seconds=0, jitter_ratio=0),
                circuit_breaker=CircuitBreakerConfig(failure_threshold=1, recovery_timeout_seconds=10),
            ),
        )
        runtime.start()
        first = runtime.submit(
            AgentTask(payload={}, provider="test", timeout_seconds=0.03, max_attempts=1)
        )
        with self.assertRaises(RuntimeTaskError) as first_error:
            first.wait(1)
        second = runtime.submit(AgentTask(payload={}, provider="test", timeout_seconds=1, max_attempts=1))
        with self.assertRaises(RuntimeTaskError) as second_error:
            second.wait(1)
        second_attempts = runtime.store.list_attempts(second.task_id)
        runtime.close()

        self.assertEqual("timeout", first_error.exception.error["code"])
        self.assertEqual("circuit_open", second_error.exception.error["code"])
        self.assertEqual([], second_attempts)

    def test_non_retryable_half_open_result_releases_the_probe(self) -> None:
        clock_value = [0.0]
        calls = 0

        def handler(context, tools, deadline):
            nonlocal calls
            calls += 1
            if calls == 1:
                raise ProviderError("temporary outage", code="unavailable", retryable=True)
            if calls == 2:
                raise ProviderError("invalid request", code="invalid_request", retryable=False)
            return ProviderResult({"recovered": True})

        providers = ProviderRegistry()
        providers.register(_Provider(handler))
        runtime = AgentRuntime(
            providers,
            SQLiteRuntimeStore(self.db_path),
            config=RuntimeConfig(
                max_concurrency=1,
                circuit_breaker=CircuitBreakerConfig(
                    failure_threshold=1,
                    recovery_timeout_seconds=1,
                ),
            ),
            clock=lambda: clock_value[0],
            sleeper=lambda _delay: None,
            random_source=lambda: 0.0,
        )
        runtime.start()
        first = runtime.submit(AgentTask(payload={}, provider="test", max_attempts=1))
        with self.assertRaises(RuntimeTaskError):
            first.wait(1)

        clock_value[0] = 2.0
        probe = runtime.submit(AgentTask(payload={}, provider="test", max_attempts=1))
        with self.assertRaises(RuntimeTaskError) as probe_error:
            probe.wait(1)
        recovered = runtime.submit(AgentTask(payload={}, provider="test", max_attempts=1))
        record = recovered.wait(1)
        runtime.close()

        self.assertEqual("invalid_request", probe_error.exception.error["code"])
        self.assertTrue(record["result"]["output"]["recovered"])
        self.assertEqual(3, calls)

    def test_tool_gateway_is_default_deny_and_audits_without_argument_values(self) -> None:
        tools = ToolRegistry()
        tools.register(
            ToolDefinition(
                "filesystem.read",
                lambda arguments: {"path": arguments["path"]},
                frozenset({"filesystem:read"}),
            )
        )

        def handler(context, gateway, deadline):
            return ProviderResult(gateway.call("filesystem.read", {"path": "secret.txt"}))

        runtime = self._runtime(handler, tools=tools)
        runtime.start()
        denied = runtime.submit(AgentTask(payload={}, provider="test", max_attempts=1))
        with self.assertRaises(RuntimeTaskError) as denied_error:
            denied.wait(1)
        denied_events = runtime.store.list_events(denied.task_id)
        allowed = runtime.submit(
            AgentTask(
                payload={},
                provider="test",
                allowed_capabilities=frozenset({"filesystem:read"}),
                max_attempts=1,
            )
        )
        allowed_record = allowed.wait(1)
        runtime.close()

        self.assertEqual("tool_permission_denied", denied_error.exception.error["code"])
        audit = next(item for item in denied_events if item["event_type"] == "tool.denied")
        self.assertEqual(["path"], audit["details"]["argumentKeys"])
        self.assertNotIn("secret.txt", audit["details_json"])
        self.assertEqual("secret.txt", allowed_record["result"]["output"]["path"])

    def test_tool_authorizer_rejects_model_supplied_cross_scope_identifier(self) -> None:
        tools = ToolRegistry()

        def authorize(arguments, trusted_context):
            if arguments.get("runId") != trusted_context.metadata.get("runId"):
                raise ToolPermissionDenied("run does not belong to this task")

        tools.register(
            ToolDefinition(
                "evidence.read",
                lambda arguments: {"runId": arguments["runId"]},
                frozenset({"evidence:read"}),
                authorizer=authorize,
            )
        )

        def handler(context, gateway, deadline):
            del context, deadline
            return ProviderResult(gateway.call("evidence.read", {"runId": "other-user-run"}))

        runtime = self._runtime(handler, tools=tools)
        runtime.start()
        handle = runtime.submit(
            AgentTask(
                payload={},
                provider="test",
                metadata={"runId": "owned-run"},
                allowed_capabilities=frozenset({"evidence:read"}),
                max_attempts=1,
            )
        )
        with self.assertRaises(RuntimeTaskError) as denied_error:
            handle.wait(1)
        events = runtime.store.list_events(handle.task_id)
        runtime.close()

        self.assertEqual("tool_permission_denied", denied_error.exception.error["code"])
        denied = next(item for item in events if item["event_type"] == "tool.denied")
        self.assertEqual("scope_mismatch", denied["details"]["reason"])
        self.assertNotIn("other-user-run", denied["details_json"])

    def test_evidence_compaction_keeps_recent_high_priority_and_head_tail(self) -> None:
        compacted = EvidenceCompactor(max_total_bytes=350, max_item_bytes=180).compact(
            [
                EvidenceItem("debug", "old" * 100, priority=0),
                EvidenceItem("error", "HEAD" + ("x" * 500) + "TAIL", priority=10),
                EvidenceItem("error", "latest failure", priority=10),
            ]
        )
        content = "\n".join(item["content"] for item in compacted)
        self.assertIn("latest failure", content)
        self.assertIn("HEAD", content)
        self.assertIn("TAIL", content)
        self.assertIn("evidence clipped", content)
        self.assertNotIn("oldoldold", content)

    def test_persistence_redacts_secrets_and_survives_reopen(self) -> None:
        runtime = self._runtime(lambda context, tools, deadline: ProviderResult({"ok": True}))
        runtime.start()
        handle = runtime.submit(
            AgentTask(
                payload={
                    "apiKey": "do-not-store",
                    "header": "Bearer abc.def",
                    "accessToken": "still-secret",
                    "usage": {
                        "promptTokens": 12,
                        "completionTokens": 3,
                        "totalTokens": 15,
                    },
                },
                provider="test",
            )
        )
        handle.wait(1)
        runtime.close()

        store = SQLiteRuntimeStore(self.db_path)
        store.initialize()
        record = store.get_task(handle.task_id)
        store.close()
        self.assertEqual("[redacted]", record["payload"]["payload"]["apiKey"])
        self.assertEqual("[redacted]", record["payload"]["payload"]["accessToken"])
        self.assertEqual("Bearer [redacted]", record["payload"]["payload"]["header"])
        self.assertEqual(
            {"promptTokens": 12, "completionTokens": 3, "totalTokens": 15},
            record["payload"]["payload"]["usage"],
        )

    def test_tool_audit_summary_keeps_status_and_counts_without_raw_evidence(self) -> None:
        summary = _safe_result_summary(
            {
                "status": "fulfilled",
                "returnedBytes": 128,
                "evidence": {"lines": [{"message": "secret log content"}]},
            }
        )

        self.assertEqual(
            {"resultStatus": "fulfilled", "returnedBytes": 128, "resultCount": 1},
            summary,
        )
        self.assertNotIn("secret", str(summary))
        self.assertEqual("helper_not_registered", _safe_error_code(Exception("helper_not_registered")))
        self.assertEqual("", _safe_error_code(Exception("Bearer private-token")))


if __name__ == "__main__":
    unittest.main()

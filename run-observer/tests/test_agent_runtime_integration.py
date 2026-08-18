from __future__ import annotations

import tempfile
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace

import httpx

from agent_runtime import (
    AgentRuntime,
    CircuitBreakerConfig,
    ProviderRegistry,
    RetryPolicy,
    RuntimeConfig,
    SQLiteRuntimeStore,
)
from app.agent_provider import AnalyzerAgentProvider, _read_paginated_local_pages
from app.evidence_broker import EvidenceBroker
from app.evidence_contracts import EvidenceResponseEnvelope, HelperRegistration
from app.read_tools import build_read_tool_registry
from app.service import ObserverService
from app.store import MemoryEventStore
from tests.test_service import event


class _TransientAnalyzer:
    name = "transient-test"

    def __init__(self) -> None:
        self.calls = 0
        self.last_bundles = []

    def analyze(self, snapshot, events, bundles):
        self.calls += 1
        self.last_bundles = bundles
        if self.calls < 3:
            raise httpx.ConnectError("temporary analyzer outage")
        return {
            "analysisId": f"analysis-{self.calls}",
            "sourceSystem": snapshot["sourceSystem"],
            "environment": snapshot["environment"],
            "runId": snapshot["runId"],
            "attemptId": snapshot["attemptId"],
            "provider": self.name,
            "severity": "high",
            "category": "timeout",
            "confidence": 0.9,
            "fingerprint": "f" * 64,
            "summary": "evidence says timeout",
            "suggestions": ["retry later"],
            "safeToRetry": True,
            "evidence": ["timeout"],
            "createdAt": "2026-08-13T00:00:00+00:00",
        }

    def answer(self, question, snapshot, events, bundles, analyses):
        return {
            "answerId": "answer-1",
            "sourceSystem": snapshot["sourceSystem"],
            "environment": snapshot["environment"],
            "runId": snapshot["runId"],
            "attemptId": snapshot["attemptId"],
            "provider": self.name,
            "answer": "timeout is present in the supplied run evidence; signedUrl=https://private.example/file",
            "evidence": ["timeout", "objectKey=private/path"],
            "debug": {"bucket": "private", "safe": True},
            "createdAt": "2026-08-13T00:00:00+00:00",
        }


class AgentRuntimeIntegrationTests(unittest.TestCase):
    def test_targeted_local_search_falls_back_to_one_unfiltered_page(self) -> None:
        class _SearchTools:
            def __init__(self) -> None:
                self.queries: list[str] = []

            def call(self, _name, arguments):
                query = str(arguments.get("query") or "")
                self.queries.append(query)
                return {
                    "status": "fulfilled",
                    "requestId": f"request-{len(self.queries)}",
                    "returnedBytes": 32,
                    "hasMore": False,
                    "evidence": {
                        "lines": [] if query else [{"lineNumber": 7, "message": "fallback error"}],
                    },
                }

        tools = _SearchTools()
        context = SimpleNamespace(
            metadata={
                "status": "failed",
                "moduleId": "tms-backend",
                "sourceSystem": "tos",
                "environment": "local",
                "instanceId": "backend-a",
                "tenantId": "tenant-a",
                "ownerUserId": "user-a",
                "runId": "run-a",
                "attemptId": "attempt-a",
                "failureQuery": "connection refused",
            },
            payload={"mode": "analysis"},
        )

        pages = AnalyzerAgentProvider._read_local_pages(
            context, tools, time.monotonic() + 5, "analysis"
        )

        self.assertEqual(["connection refused", ""], tools.queries)
        self.assertEqual(2, len(pages))
        self.assertEqual("fallback error", pages[-1]["evidence"]["lines"][0]["message"])

    def test_business_follow_up_does_not_probe_unrelated_host_logs(self) -> None:
        class _UnexpectedTools:
            def call(self, _name, _arguments):
                raise AssertionError("business follow-up must not call the local helper")

        context = SimpleNamespace(
            metadata={
                "status": "partial",
                "moduleId": "excel-processing",
                "outcomeCategory": "business_incomplete",
                "sourceVersion": "ui-demo",
            },
            payload={"mode": "assistant", "question": "刚才是什么问题？"},
        )

        pages = AnalyzerAgentProvider._read_local_pages(
            context, _UnexpectedTools(), time.monotonic() + 5, "assistant"
        )

        self.assertEqual([], pages)

    def test_full_log_paging_walks_older_cursors_without_bouncing_forward(self) -> None:
        class _PagingTools:
            def __init__(self) -> None:
                self.calls: list[dict[str, object]] = []

            def call(self, _name: str, arguments: dict[str, object]) -> dict[str, object]:
                self.calls.append(dict(arguments))
                index = len(self.calls)
                return {
                    "requestId": f"request-{index}",
                    "status": "fulfilled",
                    "hasMore": index < 3,
                    "previousCursor": f"older-{index}" if index < 3 else "",
                    # A backward page can advertise a newer cursor too. It
                    # must not make the reader return to an already seen page.
                    "nextCursor": "newer-page" if index > 1 else "",
                    "evidence": {"lines": []},
                }

        tools = _PagingTools()
        pages = _read_paginated_local_pages(
            tools=tools,  # type: ignore[arg-type]
            request={"direction": "both", "cursor": ""},
            maximum_pages=3,
        )

        self.assertEqual(3, len(pages))
        self.assertEqual(["both", "before", "before"], [call["direction"] for call in tools.calls])
        self.assertEqual(["", "older-1", "older-2"], [call["cursor"] for call in tools.calls])

    def test_failed_run_agent_reads_scoped_page_from_registered_local_helper(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            analyzer = _TransientAnalyzer()
            analyzer.calls = 2
            broker = EvidenceBroker()
            broker.register(
                HelperRegistration.model_validate(
                    {
                        "source": {"system": "example-system", "environment": "test", "instanceId": "helper-a"},
                        "scope": {"tenantId": "tenant-a", "ownerUserId": "user-a"},
                        "helperVersion": "1.0.0",
                        "capabilities": {"adaptiveCursor": True},
                        "logicalSources": [
                            {"sourceId": "automation.sample", "kind": "text", "component": "sample-module"}
                        ],
                    }
                )
            )
            providers = ProviderRegistry()
            adapter = AnalyzerAgentProvider(analyzer)
            providers.register(adapter)
            trace_store = SQLiteRuntimeStore(Path(temporary_directory) / "runtime.sqlite3")
            runtime = AgentRuntime(
                providers,
                trace_store,
                tools=build_read_tool_registry(broker),
                config=RuntimeConfig(max_concurrency=2, max_pending=8, per_scope_concurrency=1),
            )
            service = ObserverService(
                MemoryEventStore(), analyzer, agent_runtime=runtime, agent_provider_name=adapter.name,
                agent_task_timeout_seconds=5, agent_max_attempts=1,
            )

            def helper() -> None:
                requests = broker.poll(
                    source_system="example-system", environment="test", instance_id="helper-a",
                    tenant_id="tenant-a", owner_user_id="user-a", wait_seconds=3,
                )
                request = requests[0]
                broker.respond(
                    EvidenceResponseEnvelope.model_validate(
                        {
                            "source": {"system": "example-system", "environment": "test", "instanceId": "helper-a"},
                            "scope": {"tenantId": "tenant-a", "ownerUserId": "user-a"},
                            "response": {
                                "requestId": request["requestId"], "status": "fulfilled", "returnedBytes": 128,
                                "evidence": {
                                    "source": {"sourceId": "automation.sample", "kind": "text", "component": "sample-module"},
                                    "lines": [
                                        {"lineNumber": 314, "level": "error", "message": "run-1 timeout at upload step", "sourceId": "automation.sample"}
                                    ],
                                    "refs": [], "sourceTruncated": False,
                                },
                            },
                        }
                    )
                )

            service.start()
            helper_thread = threading.Thread(target=helper)
            helper_thread.start()
            service.ingest_event(event("run.started", 0))
            service.ingest_event(event("run.failed", 1, payload={"message": "timeout"}))
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline and not trace_store.list_tasks(correlation_id="run-1"):
                time.sleep(0.01)
            task = trace_store.list_tasks(correlation_id="run-1")[0]
            while time.monotonic() < deadline and task["status"] not in {"succeeded", "failed"}:
                time.sleep(0.01)
                task = trace_store.list_tasks(correlation_id="run-1")[0]
            helper_thread.join(3)
            audit = trace_store.list_events(task["task_id"])
            service.close()

            self.assertEqual("succeeded", task["status"])
            self.assertTrue(any(item["event_type"] == "tool.succeeded" for item in audit))
            self.assertEqual("local-helper-active-evidence", analyzer.last_bundles[-1]["collector"])
            self.assertIn("timeout at upload step", analyzer.last_bundles[-1]["logs"][0]["message"])

    def test_automatic_analysis_uses_runtime_and_still_persists_business_result(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            analyzer = _TransientAnalyzer()
            providers = ProviderRegistry()
            adapter = AnalyzerAgentProvider(analyzer)
            providers.register(adapter)
            trace_store = SQLiteRuntimeStore(Path(temporary_directory) / "traces" / "runtime.sqlite3")
            runtime = AgentRuntime(
                providers,
                trace_store,
                config=RuntimeConfig(
                    max_concurrency=3,
                    max_pending=8,
                    per_scope_concurrency=1,
                    retry=RetryPolicy(base_delay_seconds=0, max_delay_seconds=0, jitter_ratio=0),
                    circuit_breaker=CircuitBreakerConfig(failure_threshold=10),
                ),
            )
            business_store = MemoryEventStore()
            service = ObserverService(
                business_store,
                analyzer,
                analyzer_workers=2,
                agent_runtime=runtime,
                agent_provider_name=adapter.name,
                agent_task_timeout_seconds=2,
                agent_max_attempts=3,
            )
            service.start()
            service.ingest_event(event("run.started", 0))
            service.ingest_event(event("run.failed", 1, payload={"message": "timeout"}))

            deadline = time.monotonic() + 2
            analyses = []
            while time.monotonic() < deadline:
                analyses = business_store.list_analyses("example-system", "test", "run-1")
                if analyses:
                    break
                time.sleep(0.01)

            tasks = trace_store.list_tasks(correlation_id="run-1")
            self.assertEqual(1, len(tasks))
            attempts = trace_store.list_attempts(tasks[0]["task_id"])
            events = trace_store.list_events(tasks[0]["task_id"])
            service.close()

            self.assertEqual("succeeded", tasks[0]["status"])
            self.assertEqual("tenant-a:helper-a", tasks[0]["scope_id"])
            self.assertEqual(["failed", "failed", "succeeded"], [row["status"] for row in attempts])
            self.assertEqual("transient-test", analyses[-1]["provider"])
            self.assertFalse(any(row["event_type"].startswith("tool.") for row in events))

    def test_assistant_answer_is_traced_and_storage_locators_are_removed(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            analyzer = _TransientAnalyzer()
            analyzer.calls = 2
            providers = ProviderRegistry()
            adapter = AnalyzerAgentProvider(analyzer)
            providers.register(adapter)
            trace_store = SQLiteRuntimeStore(Path(temporary_directory) / "runtime.sqlite3")
            runtime = AgentRuntime(providers, trace_store)
            business_store = MemoryEventStore()
            service = ObserverService(
                business_store,
                analyzer,
                agent_runtime=runtime,
                agent_provider_name=adapter.name,
            )
            service.start()
            service.ingest_event(event("run.started", 0))
            answer = service.answer_run("example-system", "test", "run-1", "Why did it stop?")
            task = trace_store.list_tasks(correlation_id="run-1")[0]
            audit_events = trace_store.list_events(task["task_id"])
            service.close()

            self.assertIn("supplied run evidence", answer["answer"])
            serialized_answer = str(answer)
            self.assertNotIn("private.example", serialized_answer)
            self.assertNotIn("private/path", serialized_answer)
            self.assertNotIn("bucket", serialized_answer.lower())
            self.assertEqual("assistant", task["payload"]["metadata"]["mode"])
            self.assertFalse(any(row["event_type"].startswith("tool.") for row in audit_events))


if __name__ == "__main__":
    unittest.main()

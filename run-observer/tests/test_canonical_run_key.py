from __future__ import annotations

import sys
import inspect
import tempfile
import threading
import unittest
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

import pymysql


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.analyzer import RuleAnalyzer  # noqa: E402
from app.contracts import (  # noqa: E402
    DiagnosticBundle,
    RunEvent,
    RunQuery,
    canonical_run_key,
    derive_run_identity,
)
from app.service import ObserverService  # noqa: E402
from app.store import AmbiguousRunReference, MemoryEventStore, MySqlEventStore  # noqa: E402
from app.trace_view import list_agent_traces  # noqa: E402
from agent_runtime import AgentTask, SQLiteRuntimeStore  # noqa: E402


def _event(tenant: str, sequence: int, event_type: str, *, run_id: str = "shared") -> RunEvent:
    return RunEvent.model_validate(
        {
            "schemaVersion": "1.0",
            "eventId": str(uuid.uuid4()),
            "source": {
                "system": "tos",
                "instanceId": f"helper-{tenant}",
                "environment": "prod",
            },
            "run": {
                "runId": run_id,
                "moduleId": "shipping",
                "attemptId": "attempt-1",
            },
            "scope": {
                "tenantId": tenant,
                "ownerUserId": f"user-{tenant}",
            },
            "sequence": sequence,
            "type": event_type,
            "occurredAt": f"2026-08-13T00:00:0{sequence}Z",
            "payload": {"message": f"{tenant}-{event_type}"},
        }
    )


class CanonicalMemoryTests(unittest.TestCase):
    def setUp(self) -> None:
        self.store = MemoryEventStore()
        self.service = ObserverService(self.store, RuleAnalyzer(), analyzer_workers=1)
        self.service.start()

    def tearDown(self) -> None:
        self.service.close()

    def test_same_external_run_id_is_isolated_under_concurrent_tenants(self) -> None:
        events = [
            _event(tenant, sequence, event_type)
            for tenant in ("tenant-a", "tenant-b")
            for sequence, event_type in ((0, "run.started"), (1, "run.failed"))
        ]
        with ThreadPoolExecutor(max_workers=4) as executor:
            list(executor.map(self.service.ingest_event, events))

        listed = self.service.list_runs(RunQuery(page=1, pageSize=20))
        self.assertEqual(2, listed["total"])
        by_tenant = {item["tenantId"]: item for item in listed["items"]}
        self.assertNotEqual(
            by_tenant["tenant-a"]["canonicalRunKey"],
            by_tenant["tenant-b"]["canonicalRunKey"],
        )
        for tenant, snapshot in by_tenant.items():
            self.assertEqual("tenant", snapshot["scopeKind"])
            self.assertEqual(tenant, snapshot["scopeId"])
            detail = self.service.get_run_detail_by_key(snapshot["canonicalRunKey"])
            assert detail is not None
            self.assertEqual(2, len(detail["events"]))
            self.assertTrue(
                all(
                    event["scope"]["tenantId"] == tenant
                    for event in detail["events"]
                )
            )
            bundle = DiagnosticBundle.model_validate(
                {
                    "bundleId": f"bundle-{tenant}",
                    "source": {
                        "system": "tos",
                        "instanceId": f"helper-{tenant}",
                        "environment": "prod",
                    },
                    "run": {
                        "runId": "shared",
                        "moduleId": "shipping",
                        "attemptId": "attempt-1",
                    },
                    "scope": {
                        "tenantId": tenant,
                        "ownerUserId": f"user-{tenant}",
                    },
                    "capturedAt": "2026-08-13T00:00:02Z",
                    "trigger": "failed",
                }
            )
            self.service.ingest_diagnostic_bundle(bundle)
            self.service.analyze_run_by_key(snapshot["canonicalRunKey"])
            detail = self.service.get_run_detail_by_key(snapshot["canonicalRunKey"])
            assert detail is not None
            self.assertEqual(
                [f"bundle-{tenant}"],
                [item["bundleId"] for item in detail["diagnostics"]],
            )
            analyses = self.store.list_analyses_by_key(snapshot["canonicalRunKey"])
            self.assertTrue(analyses)
            self.assertTrue(
                all(item["scopeId"] == tenant for item in analyses)
            )

        with self.assertRaises(AmbiguousRunReference):
            self.service.get_run_detail("tos", "prod", "shared")

    def test_unique_legacy_reference_remains_compatible(self) -> None:
        self.service.ingest_event(_event("tenant-a", 0, "run.started", run_id="unique"))
        detail = self.service.get_run_detail("tos", "prod", "unique")
        self.assertIsNotNone(detail)
        assert detail is not None
        self.assertEqual("unique", detail["run"]["runId"])
        self.assertRegex(detail["run"]["canonicalRunKey"], r"^[a-f0-9]{64}$")

    def test_key_uses_unambiguous_length_prefixed_components(self) -> None:
        self.assertNotEqual(
            canonical_run_key("ab", "c", "tenant", "d", "instance", "e"),
            canonical_run_key("a", "bc", "tenant", "d", "instance", "e"),
        )

    def test_same_tenant_and_run_id_are_isolated_by_helper_instance(self) -> None:
        events = []
        for instance in ("helper-a", "helper-b"):
            for sequence, event_type in ((0, "run.started"), (1, "run.failed")):
                event = _event("tenant-a", sequence, event_type)
                payload = event.model_dump(mode="json", by_alias=True)
                payload["eventId"] = str(uuid.uuid4())
                payload["source"]["instanceId"] = instance
                events.append(RunEvent.model_validate(payload))
        with ThreadPoolExecutor(max_workers=4) as executor:
            list(executor.map(self.service.ingest_event, events))

        listed = self.service.list_runs(RunQuery(page=1, pageSize=20))
        self.assertEqual(2, listed["total"])
        by_instance = {item["instanceId"]: item for item in listed["items"]}
        self.assertEqual({"helper-a", "helper-b"}, set(by_instance))
        self.assertNotEqual(
            by_instance["helper-a"]["canonicalRunKey"],
            by_instance["helper-b"]["canonicalRunKey"],
        )
        self.assertTrue(all(item["scopeId"] == "tenant-a" for item in by_instance.values()))
        with self.assertRaises(AmbiguousRunReference):
            self.service.get_run_detail("tos", "prod", "shared")

    def test_agent_trace_lookup_requires_the_exact_canonical_run(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            runtime = SQLiteRuntimeStore(Path(directory) / "runtime.sqlite3")
            runtime.initialize()
            try:
                task_ids: dict[str, str] = {}
                for key in ("a" * 64, "b" * 64):
                    task = AgentTask(
                        provider="test",
                        scope_id="tenant-a:helper-a",
                        correlation_id="shared",
                        payload={"mode": "analysis"},
                        metadata={
                            "sourceSystem": "tos",
                            "environment": "prod",
                            "scopeKind": "tenant",
                            "scopeId": "tenant-a",
                            "canonicalRunKey": key,
                        },
                    )
                    runtime.create_task(task)
                    task_ids[key] = task.task_id

                traces = list_agent_traces(
                    runtime,
                    correlation_id="shared",
                    source_system="tos",
                    environment="prod",
                    scope_kind="tenant",
                    scope_id="tenant-a",
                    canonical_run_key="a" * 64,
                )
                self.assertEqual([task_ids["a" * 64]], [item["taskId"] for item in traces])
            finally:
                runtime.close()


class _SqlCursor:
    def __init__(self, pool: "_SqlPool") -> None:
        self._pool = pool

    def __enter__(self) -> "_SqlCursor":
        return self

    def __exit__(self, *_args: object) -> None:
        return None

    def execute(self, statement: str, values: tuple[Any, ...]) -> None:
        if "INSERT INTO run_observer_runs" not in statement:
            raise AssertionError(f"Unexpected SQL: {statement}")
        with self._pool.lock:
            self._pool.rows[str(values[0])] = values


class _SqlConnection:
    def __init__(self, pool: "_SqlPool") -> None:
        self._pool = pool

    def cursor(self) -> _SqlCursor:
        return _SqlCursor(self._pool)

    def commit(self) -> None:
        return None


class _SqlPool:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.rows: dict[str, tuple[Any, ...]] = {}

    @contextmanager
    def acquire(self) -> Iterator[_SqlConnection]:
        yield _SqlConnection(self)


class _DuplicateRaceCursor:
    def __init__(self, *, winner_hash: str, loses_insert: bool) -> None:
        self._winner_hash = winner_hash
        self._loses_insert = loses_insert
        self._result: dict[str, str] | None = None

    def __enter__(self) -> "_DuplicateRaceCursor":
        return self

    def __exit__(self, *_args: object) -> None:
        return None

    def execute(self, statement: str, _values: tuple[Any, ...]) -> None:
        if statement.strip().startswith("SELECT body_sha256"):
            self._result = None if self._loses_insert else {"body_sha256": self._winner_hash}
            return
        if "INSERT INTO run_observer_events" in statement and self._loses_insert:
            raise pymysql.err.IntegrityError(1062, "duplicate event")
        raise AssertionError(f"Unexpected SQL: {statement}")

    def fetchone(self) -> dict[str, str] | None:
        return self._result


class _DuplicateRaceConnection:
    def __init__(self, *, winner_hash: str, loses_insert: bool) -> None:
        self._cursor = _DuplicateRaceCursor(
            winner_hash=winner_hash, loses_insert=loses_insert
        )

    def cursor(self) -> _DuplicateRaceCursor:
        return self._cursor

    def commit(self) -> None:
        return None


class _DuplicateRacePool:
    def __init__(self, winner_hash: str) -> None:
        self._winner_hash = winner_hash
        self._acquisitions = 0

    @contextmanager
    def acquire(self) -> Iterator[_DuplicateRaceConnection]:
        loses_insert = self._acquisitions == 0
        self._acquisitions += 1
        yield _DuplicateRaceConnection(
            winner_hash=self._winner_hash, loses_insert=loses_insert
        )


class CanonicalMySqlPersistenceContractTests(unittest.TestCase):
    def test_mysql_upsert_collision_boundary_is_canonical_key(self) -> None:
        snapshots = []
        for tenant in ("tenant-a", "tenant-b"):
            memory = MemoryEventStore()
            service = ObserverService(memory, RuleAnalyzer(), analyzer_workers=1)
            service.start()
            try:
                snapshots.append(service.ingest_event(_event(tenant, 0, "run.started"))["run"])
            finally:
                service.close()

        store = object.__new__(MySqlEventStore)
        store._pool = _SqlPool()
        with ThreadPoolExecutor(max_workers=2) as executor:
            list(executor.map(store.save_run, snapshots))

        self.assertEqual(2, len(store._pool.rows))
        self.assertEqual(
            {snapshot["canonicalRunKey"] for snapshot in snapshots},
            set(store._pool.rows),
        )

    def test_mysql_bounded_history_matches_memory_chronological_contract(self) -> None:
        event_source = inspect.getsource(MySqlEventStore.list_events_by_key)
        analysis_source = inspect.getsource(MySqlEventStore.list_analyses_by_key)
        lookup_source = inspect.getsource(MySqlEventStore.get_run_by_key)
        self.assertIn("ORDER BY sequence_no DESC, id DESC LIMIT", event_source)
        self.assertIn("ORDER BY sequence_no ASC, id ASC", event_source)
        self.assertIn("reversed(rows)", analysis_source)
        self.assertIn("run_observer_run_key_aliases", lookup_source)

    def test_mysql_event_idempotency_survives_cross_replica_insert_race(self) -> None:
        event = _event("tenant-a", 0, "run.started")
        identity = derive_run_identity(
            source_system=event.source.system,
            environment=event.source.environment,
            instance_id=event.source.instance_id,
            run_id=event.run.run_id,
            tenant_id=event.scope.tenant_id,
            owner_user_id=event.scope.owner_user_id,
        )
        store = object.__new__(MySqlEventStore)
        store._pool = _DuplicateRacePool("same-body")
        self.assertFalse(store.append_event(event, "same-body", identity))


if __name__ == "__main__":
    unittest.main()

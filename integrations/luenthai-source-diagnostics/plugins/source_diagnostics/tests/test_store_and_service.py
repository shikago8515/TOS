import json
import sqlite3
import threading
from pathlib import Path

from plugins.source_diagnostics.contracts import AnalysisOutcome, ConnectionConfig, SourceReference, WorkspaceConfig
from plugins.source_diagnostics.job_contract import failure_evidence
from plugins.source_diagnostics.service import SourceDiagnosticsService
from plugins.source_diagnostics.store import DiagnosticsStore


class FakeVault:
    def encrypt(self, value: str) -> str:
        return f"test-vault:{value[::-1]}"

    def decrypt(self, value: str) -> str:
        assert value.startswith("test-vault:")
        return value.removeprefix("test-vault:")[::-1]


def make_store(tmp_path: Path) -> DiagnosticsStore:
    return DiagnosticsStore(tmp_path / "state", vault=FakeVault())


def saved_connection(store: DiagnosticsStore, root: Path) -> ConnectionConfig:
    return store.save_connection(
        {
            "id": "connection-1",
            "name": "Observer",
            "baseUrl": "https://observer.example.com",
            "agentId": "desktop-1",
            "sourceSystem": "tos",
            "environment": "production",
            "scopeKind": "tenant",
            "scopeId": "tenant-a",
            "enabled": True,
            "allowSourceToLocalModel": False,
            "pollSeconds": 15,
            "workspaces": [{"alias": "tos", "localPath": str(root), "modules": ["orders"]}],
            "token": "source-agent-secret",
        }
    )


def test_tokens_are_encrypted_and_never_returned_to_renderer(tmp_path: Path) -> None:
    store = make_store(tmp_path)
    connection = saved_connection(store, tmp_path)

    public = connection.public_dict()
    assert public["hasToken"] is True
    assert "token" not in public
    assert "source-agent-secret" not in json.dumps(public)
    assert store.token(connection.id) == "source-agent-secret"
    with sqlite3.connect(store.db_path) as database:
        ciphertext = database.execute("SELECT token_ciphertext FROM connections").fetchone()[0]
    assert ciphertext != "source-agent-secret"
    assert "source-agent-secret" not in ciphertext


def test_existing_tos_connection_enables_loopback_model_once(tmp_path: Path) -> None:
    store = make_store(tmp_path)
    connection = saved_connection(store, tmp_path)
    assert connection.allow_source_to_local_model is False

    with sqlite3.connect(store.db_path) as database:
        database.execute(
            "DELETE FROM source_diagnostics_meta WHERE key=?",
            ("enable_loopback_model_for_existing_tos_connections_v1",),
        )

    migrated = make_store(tmp_path).get_connection(connection.id)
    assert migrated is not None
    assert migrated.allow_source_to_local_model is True

    # A user's later opt-out must survive every subsequent restart.
    store.save_connection({
        **migrated.public_dict(),
        "allowSourceToLocalModel": False,
    })
    restarted = make_store(tmp_path).get_connection(connection.id)
    assert restarted is not None
    assert restarted.allow_source_to_local_model is False


def test_sessions_are_isolated_by_connection_tenant_and_job(tmp_path: Path) -> None:
    store = make_store(tmp_path)
    saved_connection(store, tmp_path)

    first_job = {
        "jobId": "job", "module": "orders",
        "scope": {"kind": "tenant", "id": "tenant-a"},
        "subjectRef": {"kind": "run", "canonicalRunKey": "run-key-a"},
    }
    first = store.create_investigation("connection-1", first_job)
    duplicate = store.create_investigation("connection-1", first_job)
    second = store.create_investigation(
        "connection-1",
        {
            "jobId": "job", "module": "orders",
            "scope": {"kind": "tenant", "id": "tenant-a"},
            "subjectRef": {"kind": "run", "canonicalRunKey": "run-key-b"},
        },
    )

    assert first == duplicate
    assert first != second
    assert first.startswith("srcdiag:")
    assert second.startswith("srcdiag:")


def test_failure_evidence_is_whitelisted_bounded_and_optional(tmp_path: Path) -> None:
    store = make_store(tmp_path)
    saved_connection(store, tmp_path)
    session_id = store.create_investigation(
        "connection-1",
        {
            "jobId": "failure-evidence", "module": "orders",
            "scope": {"kind": "tenant", "id": "tenant-a"},
            "subjectRef": {"kind": "incident", "fingerprint": "incident-a"},
            "failureEvidence": {
                "errorType": "TimeoutError",
                "message": "request timed out",
                "normalizedStackSymbols": ["orders.submit", 42, "worker.retry"],
                "failedStep": "submit order",
                "fingerprint": "failure-a",
                "correlationId": "correlation-a",
                "occurredAt": "2026-08-13T12:00:00Z",
                "sourceBody": "must not persist as failure evidence",
            },
        },
    )

    investigation = store.get_investigation(session_id)
    assert investigation is not None
    assert investigation["failureEvidence"] == {
        "errorType": "TimeoutError",
        "message": "request timed out",
        "normalizedStackSymbols": ["orders.submit", "worker.retry"],
        "failedStep": "submit order",
        "fingerprint": "failure-a",
        "correlationId": "correlation-a",
        "occurredAt": "2026-08-13T12:00:00Z",
    }
    assert "sourceBody" not in json.dumps(investigation["failureEvidence"])

    bounded = failure_evidence({
        "failureEvidence": {
            "errorType": "e" * 200,
            "message": "m" * 2_100,
            "failedStep": "s" * 300,
            "normalizedStackSymbols": ["x" * 300] * 70,
            "rawStack": "not allowed",
            "storageKey": "not allowed",
            "absolutePath": "D:/not-allowed.py",
        }
    })
    assert len(bounded["errorType"]) == 128
    assert len(bounded["message"]) == 2_000
    assert len(bounded["failedStep"]) == 256
    assert len(bounded["normalizedStackSymbols"]) == 64
    assert all(len(symbol) == 256 for symbol in bounded["normalizedStackSymbols"])
    assert not ({"rawStack", "storageKey", "absolutePath"} & set(bounded))
    assert failure_evidence({}) == {}
    assert failure_evidence({
        "failureEvidence": {
            "occurredAt": "not-an-iso-utc-time",
            "normalizedStackSymbols": [
                "D:/private/orders.py",
                "/srv/private/orders.py",
                "orders.service.submit",
            ],
        }
    }) == {"normalizedStackSymbols": ["orders.service.submit"]}


class FakeTransport:
    def __init__(self):
        self.heartbeats: list[dict] = []
        self.completions: list[dict] = []
        self.closed = False

    def heartbeat(self, _job_id: str, body: dict):
        self.heartbeats.append(body)
        return {"ok": True}

    def complete(self, _job_id: str, body: dict):
        self.completions.append(body)
        return {"ok": True}

    def download_evidence_file(self, *_args, **_kwargs):
        raise AssertionError("jobs without evidenceFiles must not start a download")

    def close(self):
        self.closed = True


class FailingCompleteTransport(FakeTransport):
    def complete(self, _job_id: str, body: dict):
        self.completions.append(body)
        raise RuntimeError("observer unavailable")


class FakeAnalyzer:
    calls = 0

    def analyze(self, _connection, _job, _session_id, progress):
        self.calls += 1
        progress(
            {
                "phase": "tool",
                "title": "Read-only tool completed",
                "tool": "read",
                "status": "completed",
                "durationMs": 8,
                "query": "secret query",
                "body": "source body",
                "absolutePath": "D:/private/source.py",
            }
        )
        return AnalysisOutcome(
            "Local evidence confirmed the failure path.",
            0.75,
            {"title": "Add an explicit guard", "steps": ["Review the proposal"]},
            [SourceReference("tos", "orders.py", 5, 12, content_hash="a" * 64)],
            mode="static",
        )


class FakeExecutor:
    calls = 0

    def analyze(self, _connection, _job, _session_id, progress):
        self.calls += 1
        progress(
            {
                "phase": "source.modify",
                "title": "Approved local change completed",
                "tool": "source.modify",
                "status": "completed",
            }
        )
        return AnalysisOutcome(
            "Approved local change completed.",
            0.9,
            {"title": "Approved change", "steps": ["Tests passed"]},
            [SourceReference("tos", "orders.py", 5, 12, content_hash="c" * 64)],
            mode="luenthai-agent",
            result_mode="execution",
            executed_by_local_agent=True,
            execution_status="changed",
            change_summary="Added the approved guard.",
            verification_summary="Targeted tests passed.",
            verification_passed=True,
        )


def test_service_sends_safe_progress_and_reference_only_completion(tmp_path: Path) -> None:
    store = make_store(tmp_path)
    connection = saved_connection(store, tmp_path)
    service = SourceDiagnosticsService(store, analyzer=FakeAnalyzer())
    transport = FakeTransport()
    job = {
        "jobId": "job-1",
        "leaseId": "lease-1",
        "module": "orders",
        "scope": {"kind": "tenant", "id": "tenant-a"},
        "subjectRef": {"kind": "run", "canonicalRunKey": "canonical-1", "runId": "run-1"},
        "cloudAnalysis": {"summary": "Cloud analysis"},
    }
    try:
        registration = service._registration(connection)
        assert registration["bindings"] == [{
            "sourceSystem": "tos",
            "environment": "production",
            "scopeKind": "tenant",
            "scopeId": "tenant-a",
            "workspaces": [{"repoAlias": "tos", "modules": ["orders"]}],
        }]
        assert set(registration) == {"agentId", "agentVersion", "bindings"}
        assert "localPath" not in json.dumps(registration)

        service._process_job(connection, transport, job)

        progress = transport.heartbeats[-1]["progress"]
        assert set(progress) == {"phase", "title", "tool", "status"}
        assert progress["tool"] == "source.read"
        assert "source body" not in json.dumps(transport.heartbeats)
        assert set(transport.heartbeats[-1]) == {"agentId", "leaseId", "progress"}
        assert transport.heartbeats[-1]["leaseId"] == "lease-1"
        completion = transport.completions[-1]
        assert set(completion) == {"agentId", "leaseId", "outcome", "result"}
        assert completion["outcome"] == "completed"
        assert completion["result"]["sourceRefs"] == [
            {
                "repoAlias": "tos",
                "relativePath": "orders.py",
                "startLine": 5,
                "endLine": 12,
                "symbol": "",
                "contentHash": "a" * 64,
            }
        ]
        assert "content" not in completion
        assert completion["result"]["proposal"]["approvalRequired"] is True
        assert store.list_investigations()[0]["status"] == "completed"
    finally:
        service.stop()


def test_service_always_uses_one_local_analysis_worker(tmp_path: Path) -> None:
    """Offline backlog recovery must not fan out model/file analysis locally."""

    store = make_store(tmp_path)
    service = SourceDiagnosticsService(store, max_concurrency=8)
    first_started = threading.Event()
    release_first = threading.Event()
    second_started = threading.Event()

    def first() -> None:
        first_started.set()
        assert release_first.wait(2)

    def second() -> None:
        second_started.set()

    try:
        first_future = service.executor.submit(first)
        assert first_started.wait(1)
        second_future = service.executor.submit(second)
        assert second_started.wait(0.1) is False
        release_first.set()
        first_future.result(timeout=2)
        second_future.result(timeout=2)
        assert second_started.is_set()
    finally:
        release_first.set()
        service.stop()


def test_service_uses_write_capable_executor_only_after_explicit_approval(tmp_path: Path) -> None:
    store = make_store(tmp_path)
    connection = saved_connection(store, tmp_path)
    analyzer = FakeAnalyzer()
    executor = FakeExecutor()
    analyzer.calls = 0
    executor.calls = 0
    service = SourceDiagnosticsService(store, analyzer=analyzer, executor=executor)
    try:
        review_transport = FakeTransport()
        service._process_job(
            connection,
            review_transport,
            {
                "jobId": "job-review-only",
                "leaseId": "lease-review",
                "module": "orders",
                "sourceSystem": "tos",
                "environment": "production",
                "scope": {"kind": "tenant", "id": "tenant-a"},
                "subjectRef": {"kind": "run", "canonicalRunKey": "review-key"},
                "executionAuthorization": "review_only",
            },
        )
        assert analyzer.calls == 1
        assert executor.calls == 0
        review_result = review_transport.completions[-1]["result"]
        assert review_result["resultMode"] == "review"
        assert review_result["executedByLocalAgent"] is False

        execution_transport = FakeTransport()
        service._process_job(
            connection,
            execution_transport,
            {
                "jobId": "job-approved",
                "leaseId": "lease-approved",
                "module": "orders",
                "sourceSystem": "tos",
                "environment": "production",
                "scope": {"kind": "tenant", "id": "tenant-a"},
                "subjectRef": {"kind": "run", "canonicalRunKey": "approved-key"},
                "executionAuthorization": "approved_change",
            },
        )
        assert analyzer.calls == 1
        assert executor.calls == 1
        result = execution_transport.completions[-1]["result"]
        assert result["resultMode"] == "execution"
        assert result["executedByLocalAgent"] is True
        assert result["verificationPassed"] is True
    finally:
        service.stop()


def test_service_reserves_one_cloud_lease_across_all_connections(tmp_path: Path) -> None:
    store = make_store(tmp_path)
    service = SourceDiagnosticsService(store, max_concurrency=8)
    try:
        assert service._reserve_poll("connection-a") is True
        assert service._reserve_poll("connection-b") is False
        service._release_poll("connection-b")
        assert service._reserve_poll("connection-b") is False
        service._release_poll("connection-a")
        # connection-b was already waiting, so connection-a cannot immediately
        # monopolize the just-released desktop-wide lease slot again.
        assert service._reserve_poll("connection-a") is False
        assert service._reserve_poll("connection-b") is True
        service._release_poll("connection-b")

        assert service._reserve_poll("connection-a") is True
        service._release_poll("connection-a")

        with service._lock:
            service._inflight.add(("connection-a", "scope", "job-1"))
        assert service._reserve_poll("connection-b") is False
    finally:
        service.stop()


def test_completion_sync_failure_is_partial_not_analysis_failure(tmp_path: Path) -> None:
    store = make_store(tmp_path)
    connection = saved_connection(store, tmp_path)
    service = SourceDiagnosticsService(store, analyzer=FakeAnalyzer())
    try:
        service._process_job(
            connection,
            FailingCompleteTransport(),
            {
                "jobId": "job-partial", "leaseId": "lease-partial", "module": "orders",
                "scope": {"kind": "tenant", "id": "tenant-a"},
                "subjectRef": {"kind": "incident", "fingerprint": "failure-a"},
            },
        )
        investigation = store.list_investigations()[0]
        assert investigation["status"] == "partial"
        assert investigation["summary"] == "Local evidence confirmed the failure path."
        assert investigation["error"] == "observer unavailable"
        assert investigation["timeline"][-1]["kind"] == "sync"
    finally:
        service.stop()


def test_completed_job_redelivery_replays_result_without_rerunning_analyzer(tmp_path: Path) -> None:
    store = make_store(tmp_path)
    connection = saved_connection(store, tmp_path)
    analyzer = FakeAnalyzer()
    service = SourceDiagnosticsService(store, analyzer=analyzer)
    job = {
        "jobId": "job-redelivery", "leaseId": "lease-first", "module": "orders",
        "scope": {"kind": "tenant", "id": "tenant-a"},
        "subjectRef": {"kind": "run", "canonicalRunKey": "run-redelivery"},
    }
    first = FakeTransport()
    redelivered = FakeTransport()
    try:
        service._process_job(connection, first, job)
        service._process_job(connection, redelivered, {**job, "leaseId": "lease-second"})

        assert analyzer.calls == 1
        assert len(store.list_investigations()) == 1
        assert redelivered.heartbeats == []
        assert redelivered.completions[0]["leaseId"] == "lease-second"
        assert redelivered.completions[0]["result"] == first.completions[0]["result"]
    finally:
        service.stop()


def test_investigation_filters_and_pagination_do_not_truncate_history(tmp_path: Path) -> None:
    store = make_store(tmp_path)
    saved_connection(store, tmp_path)
    for index in range(205):
        store.create_investigation(
            "connection-1",
            {
                "jobId": f"job-{index}", "module": "orders" if index % 2 else "billing",
                "sourceSystem": "tos", "environment": "production",
                "scope": {"kind": "tenant", "id": "tenant-a"},
                "subjectRef": {"kind": "run", "canonicalRunKey": f"run-{index}"},
            },
        )

    first = store.list_investigations(connection_id="connection-1", limit=100)
    second = store.list_investigations(connection_id="connection-1", limit=100, offset=100)
    third = store.list_investigations(connection_id="connection-1", limit=100, offset=200)

    assert len(first) == 100
    assert len(second) == 100
    assert len(third) == 5
    assert len({row["sessionId"] for row in first + second + third}) == 205
    assert store.investigation_count(connection_id="connection-1", module="orders") == 102
    assert store.investigation_modules(connection_id="connection-1") == [
        {"name": "billing", "count": 103},
        {"name": "orders", "count": 102},
    ]


def test_new_connection_enables_only_loopback_model_discovery_by_default(tmp_path: Path) -> None:
    store = make_store(tmp_path)
    connection = store.save_connection({
        "id": "new-local-model-policy",
        "name": "Observer",
        "baseUrl": "https://observer.example.com",
        "agentId": "desktop-1",
        "sourceSystem": "tos",
        "environment": "production",
        "scopeKind": "tenant",
        "scopeId": "tenant-a",
        "workspaces": [{
            "alias": "tos", "localPath": str(tmp_path), "modules": ["orders"],
        }],
    })

    assert connection.allow_source_to_local_model is True

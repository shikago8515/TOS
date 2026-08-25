"""Real-socket E2E for the TOS pull bridge and Desktop storage API."""

from __future__ import annotations

import hashlib
import importlib
import json
import re
import threading
import time
from collections import deque
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Iterator
from urllib.parse import urlsplit

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from plugins.source_diagnostics.analyzer import SourceAnalyzer, source_agent_tools_are_read_only
from plugins.source_diagnostics.service import SourceDiagnosticsService
from plugins.source_diagnostics.store import DiagnosticsStore
from plugins.source_diagnostics.tools import read_source, search_source, source_symbols


class MemoryVault:
    def encrypt(self, value: str) -> str:
        return f"memory:{value[::-1]}"

    def decrypt(self, value: str) -> str:
        return value.removeprefix("memory:")[::-1]


class ToolExercisingAgent:
    """Small deterministic model double that still executes the real tools."""

    sessions: list[str] = []
    sessions_lock = threading.Lock()

    def __init__(self, **kwargs: Any):
        self.valid_tool_names = {
            "source_diagnostics_search",
            "source_diagnostics_read",
            "source_diagnostics_symbols",
        }
        self.session_id = str(kwargs["session_id"])
        self.tool_start = kwargs["tool_start_callback"]
        self.tool_complete = kwargs["tool_complete_callback"]
        self.suppress_status_output = False

    def _call(self, name: str, handler, body: dict[str, Any]) -> dict[str, Any]:
        self.tool_start("tool-call", name)
        result = json.loads(handler(body))
        self.tool_complete("tool-call", name)
        if result.get("error"):
            raise AssertionError(result["error"])
        return result

    def run_conversation(self, _prompt: str) -> dict[str, str]:
        with self.sessions_lock:
            self.sessions.append(self.session_id)
        search = self._call(
            "source_diagnostics_search",
            search_source,
            {"workspaceAlias": "tos", "query": "failing_order"},
        )
        symbols = self._call(
            "source_diagnostics_symbols",
            source_symbols,
            {"workspaceAlias": "tos", "relativePath": "orders.py"},
        )
        read = self._call(
            "source_diagnostics_read",
            read_source,
            {
                "workspaceAlias": "tos",
                "relativePath": "orders.py",
                "startLine": 1,
                "endLine": 20,
            },
        )
        if not search["matches"] or not symbols["symbols"] or "failing_order" not in read["content"]:
            raise AssertionError("read-only source tools did not return the expected evidence")
        return {
            "final_response": json.dumps(
                {
                    "summary": "The local read-only source path confirms the failing order guard.",
                    "confidence": 0.91,
                    "proposal": {
                        "title": "Review the order guard",
                        "rationale": "The source evidence matches the cloud failure chain.",
                        "steps": ["Request approval before creating a write-capable repair task."],
                    },
                }
            )
        }

    def close(self) -> None:
        return None


class ObserverState:
    def __init__(self, jobs: list[dict[str, Any]]):
        self.jobs = deque(jobs)
        self.registrations: list[dict[str, Any]] = []
        self.heartbeats: list[dict[str, Any]] = []
        self.completions: list[dict[str, Any]] = []
        self.errors: list[str] = []
        self.completed = threading.Event()
        self.lock = threading.Lock()
        self.expected_completions = len(jobs)
        self.evidence_downloads: list[dict[str, str]] = []
        self.evidence_content = b"order,status\nA-1,failed\n"


def _validate_registration(body: dict[str, Any]) -> None:
    assert set(body) == {"agentId", "agentVersion", "bindings"}
    assert body["agentId"] == "desktop-e2e"
    assert len(body["bindings"]) == 1
    binding = body["bindings"][0]
    assert set(binding) == {
        "sourceSystem", "environment", "scopeKind", "scopeId", "workspaces"
    }
    assert binding["scopeKind"] in {"tenant", "owner", "instance"}
    assert binding["workspaces"] == [{"repoAlias": "tos", "modules": ["orders"]}]
    assert "localPath" not in json.dumps(body)


def _validate_heartbeat(body: dict[str, Any]) -> None:
    assert set(body) in (
        {"agentId", "leaseId"},
        {"agentId", "leaseId", "progress"},
    )
    if "progress" not in body:
        return
    progress = body["progress"]
    assert set(progress).issubset({"phase", "title", "tool", "status"})
    assert {"phase", "title", "status"}.issubset(progress)
    assert re.fullmatch(r"[a-z][a-z0-9._-]*", progress["phase"])
    assert progress["status"] in {"started", "running", "completed", "failed"}
    if "tool" in progress:
        assert progress["tool"] in {"source.search", "source.read", "source.symbols"}


def _validate_completion(body: dict[str, Any]) -> None:
    assert set(body) == {"agentId", "leaseId", "outcome", "result"}
    assert body["outcome"] == "completed"
    result = body["result"]
    assert set(result) == {
        "summary",
        "confidence",
        "proposal",
        "sourceRefs",
        "resultMode",
        "executedByLocalAgent",
        "executionStatus",
        "changeSummary",
        "verificationSummary",
        "verificationPassed",
    }
    assert 0 <= result["confidence"] <= 1
    assert result["resultMode"] == "review"
    assert result["executedByLocalAgent"] is False
    assert result["executionStatus"] == "review_only"
    assert result["changeSummary"] == ""
    assert result["verificationSummary"] == ""
    assert result["verificationPassed"] is False
    assert set(result["proposal"]) == {"summary", "approvalRequired"}
    assert result["proposal"]["approvalRequired"] is True
    for reference in result["sourceRefs"]:
        assert set(reference) == {
            "repoAlias", "relativePath", "startLine", "endLine", "symbol", "contentHash"
        }
        assert re.fullmatch(r"[a-f0-9]{64}", reference["contentHash"])
        assert not Path(reference["relativePath"]).is_absolute()
    encoded = json.dumps(body)
    assert "localPath" not in encoded
    assert "source body" not in encoded


def _handler(state: ObserverState):
    class Handler(BaseHTTPRequestHandler):
        server_version = "TOSObserverE2E/1.0"

        def log_message(self, _format: str, *_args: Any) -> None:
            return None

        def _reply(self, status: int, body: dict[str, Any]) -> None:
            encoded = json.dumps(body).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(encoded)))
            self.end_headers()
            self.wfile.write(encoded)

        def _body(self) -> dict[str, Any]:
            length = int(self.headers.get("Content-Length") or "0")
            return json.loads(self.rfile.read(length) or b"{}")

        def _authorized(self) -> bool:
            if self.headers.get("Authorization") == "Bearer e2e-source-agent-token":
                return True
            self._reply(401, {"detail": "unauthorized"})
            return False

        def _run(self, callback) -> None:
            try:
                callback()
            except Exception as exc:
                with state.lock:
                    state.errors.append(f"{type(exc).__name__}: {exc}")
                self._reply(422, {"detail": "strict DTO validation failed"})

        def do_GET(self) -> None:  # noqa: N802
            if not self._authorized():
                return
            parsed = urlsplit(self.path)
            if parsed.path == "/tos/desktop-api/api/run-observer/v1/source-investigations/poll":
                with state.lock:
                    job = state.jobs.popleft() if state.jobs else None
                self._reply(200, {"ok": True, "job": job, "redelivery": False})
                return
            match = re.fullmatch(
                r"/tos/desktop-api/api/run-observer/v1/source-investigations/"
                r"(?P<job>[^/]+)/evidence-files/(?P<file>[1-9][0-9]*)/download",
                parsed.path,
            )
            if match:
                assert self.headers.get("X-LuenThai-Agent-Id") == "desktop-e2e"
                assert self.headers.get("X-LuenThai-Job-Lease") == (
                    "lease-" + match.group("job").removeprefix("job-")
                )
                with state.lock:
                    state.evidence_downloads.append(match.groupdict())
                self.send_response(200)
                self.send_header("Content-Type", "text/csv")
                self.send_header("Content-Length", str(len(state.evidence_content)))
                self.end_headers()
                self.wfile.write(state.evidence_content)
                return
            self._reply(404, {"detail": "not found"})

        def do_POST(self) -> None:  # noqa: N802
            if not self._authorized():
                return
            path = urlsplit(self.path).path
            body = self._body()

            def dispatch() -> None:
                if path.endswith("/v1/source-agents/register"):
                    _validate_registration(body)
                    with state.lock:
                        state.registrations.append(body)
                    self._reply(200, {"ok": True})
                    return
                if path.endswith("/heartbeat"):
                    _validate_heartbeat(body)
                    with state.lock:
                        state.heartbeats.append(body)
                    self._reply(200, {"ok": True, "accepted": True})
                    return
                if path.endswith("/complete"):
                    _validate_completion(body)
                    with state.lock:
                        state.completions.append(body)
                        if len(state.completions) == state.expected_completions:
                            state.completed.set()
                    self._reply(200, {"ok": True, "accepted": True})
                    return
                self._reply(404, {"detail": "not found"})

            self._run(dispatch)

    return Handler


@contextmanager
def observer_server(jobs: list[dict[str, Any]]) -> Iterator[tuple[str, ObserverState]]:
    state = ObserverState(jobs)
    server = ThreadingHTTPServer(("127.0.0.1", 0), _handler(state))
    server.daemon_threads = True
    thread = threading.Thread(target=server.serve_forever, name="observer-e2e", daemon=True)
    thread.start()
    try:
        yield (
            f"http://127.0.0.1:{server.server_port}/tos/desktop-api/api/run-observer",
            state,
        )
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


def _job(suffix: str, canonical: str) -> dict[str, Any]:
    content = b"order,status\nA-1,failed\n"
    return {
        "jobId": f"job-{suffix}",
        "leaseId": f"lease-{suffix}",
        "sourceSystem": "tos",
        "environment": "development",
        "scopeKind": "tenant",
        "scopeId": "tenant-a",
        "module": "orders",
        "subjectRef": {
            "kind": "run",
            "runId": "reused-local-run-id",
            "canonicalRunKey": canonical,
            "analysisId": f"analysis-{suffix}",
        },
        "cloudAnalysis": {
            "analysisId": f"analysis-{suffix}",
            "summary": "Cloud analysis requests local source correlation.",
        },
        "failureEvidence": {
            "errorType": "BusinessRunError",
            "failedStep": "failing_order",
            "diagnosticEvidence": ["error order A-1 failed"],
        },
        "evidenceFiles": [{
            "fileId": "42",
            "refId": "tos-download-center:file:42",
            "fileName": "result.csv",
            "role": "result_file",
            "contentType": "text/csv",
            "size": len(content),
            "sha256": hashlib.sha256(content).hexdigest(),
        }],
        "workspaceAliases": ["tos"],
    }


def test_real_http_pull_tools_isolation_completion_and_ui_storage(tmp_path: Path) -> None:
    from plugins.source_diagnostics.dashboard import plugin_api

    source_root = tmp_path / "source"
    source_root.mkdir()
    source_file = source_root / "orders.py"
    source_file.write_text(
        "def failing_order(order):\n    return order is None\n",
        encoding="utf-8",
    )
    original_hash = hashlib.sha256(source_file.read_bytes()).hexdigest()
    ToolExercisingAgent.sessions = []

    store = DiagnosticsStore(tmp_path / "state", vault=MemoryVault())
    analyzer = SourceAnalyzer(
        store.state_dir / "agent-sessions.sqlite3",
        agent_factory=ToolExercisingAgent,
        runtime_resolver=lambda: {"base_url": "http://127.0.0.1:11434/v1"},
    )
    service = SourceDiagnosticsService(store, analyzer=analyzer, max_concurrency=2)
    plugin_api.store = store
    plugin_api.service = service

    app = FastAPI()
    app.include_router(plugin_api.router, prefix="/plugins/source-diagnostics")
    jobs = [_job("a", "a" * 64), _job("b", "b" * 64)]
    with observer_server(jobs) as (base_url, observer):
        with TestClient(app) as client:
            response = client.put(
                "/plugins/source-diagnostics/connections/connection-e2e",
                json={
                    "name": "TOS development",
                    "baseUrl": base_url,
                    "agentId": "desktop-e2e",
                    "sourceSystem": "tos",
                    "environment": "development",
                    "scopeKind": "tenant",
                    "scopeId": "tenant-a",
                    "enabled": True,
                    "allowSourceToLocalModel": True,
                    "pollSeconds": 5,
                    "workspaces": [
                        {"alias": "tos", "localPath": str(source_root), "modules": ["orders"]}
                    ],
                    "token": "e2e-source-agent-token",
                },
            )
            assert response.status_code == 200, response.text
            assert "e2e-source-agent-token" not in response.text
            assert observer.completed.wait(15), observer.errors

            listing = client.get(
                "/plugins/source-diagnostics/investigations", params={"module": "orders"}
            )
            assert listing.status_code == 200, listing.text
            rows = listing.json()["investigations"]
            assert len(rows) == 2
            assert {row["canonicalRunKey"] for row in rows} == {"a" * 64, "b" * 64}
            assert len({row["sessionId"] for row in rows}) == 2
            assert all(row["status"] == "completed" for row in rows)
            assert listing.json()["modules"] == [{"name": "orders", "count": 2}]
            assert listing.json()["total"] == 2
            assert listing.json()["hasMore"] is False

            first_page = client.get(
                "/plugins/source-diagnostics/investigations",
                params={
                    "connectionId": "connection-e2e",
                    "sourceSystem": "tos",
                    "environment": "development",
                    "scopeKind": "tenant",
                    "scopeId": "tenant-a",
                    "limit": 1,
                },
            ).json()
            assert len(first_page["investigations"]) == 1
            assert first_page["total"] == 2
            assert first_page["hasMore"] is True
            second_page = client.get(
                "/plugins/source-diagnostics/investigations",
                params={"connectionId": "connection-e2e", "limit": 1, "offset": first_page["nextOffset"]},
            ).json()
            assert len(second_page["investigations"]) == 1
            assert second_page["investigations"][0]["sessionId"] != first_page["investigations"][0]["sessionId"]

            for row in rows:
                detail = client.get(
                    f"/plugins/source-diagnostics/investigations/{row['sessionId']}"
                )
                assert detail.status_code == 200
                investigation = detail.json()["investigation"]
                manifests = investigation["cloudAnalysis"].get("localEvidenceManifest") or []
                assert {item["role"] for item in manifests} == {
                    "diagnostic_log", "result_file"
                }
                assert all(item["status"] == "ready" for item in manifests)
                tools = {
                    event.get("tool")
                    for event in investigation["timeline"]
                    if event.get("kind") == "tool"
                }
                assert {"search", "read", "symbols"}.issubset(tools)

    assert not observer.errors
    assert len(observer.registrations) >= 1
    assert len(observer.completions) == 2
    assert observer.evidence_downloads == [
        {"job": "job-a", "file": "42"},
        {"job": "job-b", "file": "42"},
    ]
    cloud_tools = {
        heartbeat.get("progress", {}).get("tool")
        for heartbeat in observer.heartbeats
        if heartbeat.get("progress", {}).get("tool")
    }
    assert cloud_tools == {"source.search", "source.read", "source.symbols"}
    assert len(ToolExercisingAgent.sessions) == 2
    assert len(set(ToolExercisingAgent.sessions)) == 2
    assert hashlib.sha256(source_file.read_bytes()).hexdigest() == original_hash


def test_connection_contract_allows_tos_local_module_discovery(tmp_path: Path) -> None:
    from pydantic import ValidationError
    from plugins.source_diagnostics.dashboard.plugin_api import ConnectionBody

    source_root = tmp_path / "source"
    source_root.mkdir()
    body = {
        "name": "Invalid mapping",
        "baseUrl": "http://127.0.0.1:8080/tos/desktop-api/api/run-observer",
        "agentId": "desktop-e2e",
        "sourceSystem": "tos",
        "environment": "development",
        "scopeKind": "tenant",
        "scopeId": "tenant-a",
        "workspaces": [{"alias": "tos", "localPath": str(source_root), "modules": []}],
    }
    connection = ConnectionBody.model_validate(body)
    assert connection.workspaces[0].modules == []

    body["sourceSystem"] = "other"
    try:
        ConnectionBody.model_validate(body)
    except ValidationError:
        pass
    else:
        raise AssertionError("non-TOS workspaces must still declare explicit modules")


def test_plugin_api_import_is_side_effect_free(monkeypatch, tmp_path: Path) -> None:
    from plugins.source_diagnostics.dashboard import plugin_api

    plugin_api.service = None
    plugin_api.store = None
    home = tmp_path / "lazy-home"
    monkeypatch.setenv("HERMES_HOME", str(home))

    assert not home.exists()
    assert plugin_api.store is None
    assert plugin_api.service is None

    store, service = plugin_api._runtime()
    try:
        assert store.state_dir == home / "source-diagnostics"
        assert service.store is store
    finally:
        service.stop()


def test_plugin_router_lifespan_starts_and_stops_runtime_service() -> None:
    from plugins.source_diagnostics.dashboard import plugin_api

    class LifecycleService:
        def __init__(self) -> None:
            self.store = object()
            self.start_calls = 0
            self.stop_calls = 0

        def start(self) -> None:
            self.start_calls += 1

        def stop(self) -> None:
            self.stop_calls += 1

    lifecycle_service = LifecycleService()
    plugin_api.store = lifecycle_service.store
    plugin_api.service = lifecycle_service
    app = FastAPI()
    app.include_router(plugin_api.router, prefix="/plugins/source-diagnostics")

    try:
        with TestClient(app):
            assert lifecycle_service.start_calls == 1
            assert lifecycle_service.stop_calls == 0
        assert lifecycle_service.stop_calls == 1
    finally:
        plugin_api.store = None
        plugin_api.service = None


def _import_hermes_plugins() -> Any:
    for module_name in ("hermes_cli", "hermes_cli.plugins"):
        if importlib.util.find_spec(module_name) is None:
            pytest.skip("LuenThai Desktop Hermes runtime is not installed.")
    return importlib.import_module("hermes_cli.plugins")


@pytest.mark.parametrize("missing_module", ["hermes_cli", "hermes_cli.plugins"])
def test_import_hermes_plugins_skips_only_when_required_module_is_absent(
    monkeypatch, missing_module: str
) -> None:
    def find_spec(module_name: str) -> object | None:
        return None if module_name == missing_module else object()

    monkeypatch.setattr(importlib.util, "find_spec", find_spec)

    with pytest.raises(pytest.skip.Exception, match="Hermes runtime is not installed"):
        _import_hermes_plugins()


def test_import_hermes_plugins_propagates_internal_import_failure(monkeypatch) -> None:
    monkeypatch.setattr(importlib.util, "find_spec", lambda _module_name: object())
    internal_error = ModuleNotFoundError(
        "No module named 'hermes_internal_dependency'",
        name="hermes_internal_dependency",
    )

    def fail_import(_module_name: str) -> object:
        raise internal_error

    monkeypatch.setattr(importlib, "import_module", fail_import)

    with pytest.raises(ModuleNotFoundError) as raised:
        _import_hermes_plugins()
    assert raised.value is internal_error


def test_actual_aiagent_resolves_only_the_restricted_tool_search_bridge(
    tmp_path: Path, monkeypatch
) -> None:
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "hermes-home"))
    hermes_plugins = _import_hermes_plugins()
    discover_plugins = hermes_plugins.discover_plugins
    from model_tools import handle_function_call
    from run_agent import AIAgent
    from plugins.source_diagnostics.contracts import WorkspaceConfig
    from plugins.source_diagnostics.tools import investigation_tools

    discover_plugins(force=True)
    source_root = tmp_path / "source"
    source_root.mkdir()
    source_file = source_root / "orders.py"
    source_file.write_text("def get_order():\n    return 1\n", encoding="utf-8")
    original_hash = hashlib.sha256(source_file.read_bytes()).hexdigest()
    agent = AIAgent(
        api_key="local-test-key",
        base_url="http://127.0.0.1:65534/v1",
        provider="custom",
        model="local-test-model",
        enabled_toolsets=["source_diagnostics"],
        quiet_mode=True,
        platform="source-diagnostics-e2e",
        session_id="source-diagnostics-e2e",
        skip_memory=True,
        skip_context_files=True,
        load_soul_identity=False,
        checkpoints_enabled=False,
        save_trajectories=False,
        ephemeral_system_prompt="Read-only source diagnostics E2E.",
    )
    try:
        actual = set(agent.valid_tool_names)
        assert actual == {"tool_search", "tool_describe", "tool_call"}
        assert source_agent_tools_are_read_only(actual)
        with investigation_tools((WorkspaceConfig("tos", str(source_root), ("orders",)),)):
            read = json.loads(
                handle_function_call(
                    function_name="tool_call",
                    function_args={
                        "name": "source_diagnostics_read",
                        "arguments": {
                            "workspaceAlias": "tos",
                            "relativePath": "orders.py",
                            "startLine": 1,
                            "endLine": 2,
                        },
                    },
                    enabled_toolsets=["source_diagnostics"],
                )
            )
            blocked = json.loads(
                handle_function_call(
                    function_name="tool_call",
                    function_args={"name": "terminal", "arguments": {"command": "whoami"}},
                    enabled_toolsets=["source_diagnostics"],
                )
            )
        assert "def get_order" in read["content"]
        assert set(blocked) == {"error"}
        assert "terminal" in blocked["error"]
        assert hashlib.sha256(source_file.read_bytes()).hexdigest() == original_hash
    finally:
        agent.close()

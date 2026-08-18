import json
from pathlib import Path

import httpx
import pytest

from plugins.source_diagnostics.analyzer import (
    SourceAnalyzer,
    discover_loopback_runtime,
    source_agent_tools_are_read_only,
)
from plugins.source_diagnostics.contracts import ConnectionConfig, WorkspaceConfig
from plugins.source_diagnostics.tools import read_source
from plugins.source_diagnostics import register


def connection(root: Path, *, local_model: bool) -> ConnectionConfig:
    return ConnectionConfig(
        id="connection-1",
        name="Observer",
        base_url="https://observer.example.com",
        agent_id="desktop-1",
        source_system="tos",
        environment="production",
        scope_kind="tenant",
        scope_id="tenant-a",
        enabled=True,
        allow_source_to_local_model=local_model,
        poll_seconds=15,
        has_token=True,
        workspaces=(WorkspaceConfig("tos", str(root), ("orders",)),),
    )


def test_plugin_registers_only_the_dedicated_read_only_toolset() -> None:
    registrations = []

    class Context:
        def register_tool(self, **kwargs):
            registrations.append(kwargs)

    register(Context())

    read_only = [item for item in registrations if item["toolset"] == "source_diagnostics"]
    execution = [item for item in registrations if item["toolset"] == "source_diagnostics_execution"]

    assert {item["name"] for item in read_only} == {
        "source_diagnostics_search",
        "source_diagnostics_read",
        "source_diagnostics_symbols",
    }
    assert {item["name"] for item in execution} == {
        "source_diagnostics_exec_search",
        "source_diagnostics_exec_read",
        "source_diagnostics_exec_write",
        "source_diagnostics_exec_replace",
        "source_diagnostics_exec_verify",
    }


def test_local_model_is_discovered_without_changing_the_global_cloud_model() -> None:
    client = httpx.Client(
        transport=httpx.MockTransport(
            lambda request: httpx.Response(
                200,
                json={"data": [{"id": "qwen-local"}]},
                request=request,
            )
        ),
        follow_redirects=False,
    )

    runtime = discover_loopback_runtime(client)

    assert runtime["base_url"] == "http://127.0.0.1:11434/v1"
    assert runtime["effective_model"] == "qwen-local"
    assert runtime["provider"] == "custom"


def test_progressive_disclosure_bridge_is_allowed_only_for_the_read_only_catalog() -> None:
    bridge = {"tool_search", "tool_describe", "tool_call"}
    source_tools = {
        "source_diagnostics_search",
        "source_diagnostics_read",
        "source_diagnostics_symbols",
    }

    assert source_agent_tools_are_read_only(bridge, source_tools)
    assert not source_agent_tools_are_read_only(bridge, source_tools | {"terminal"})
    assert not source_agent_tools_are_read_only({"tool_search", "terminal"}, source_tools)


def test_remote_runtime_uses_the_same_isolated_read_only_toolset(tmp_path: Path) -> None:
    (tmp_path / "orders.py").write_text("def create_order():\n    raise RuntimeError('failed')\n", encoding="utf-8")
    captured: dict = {}

    class FakeAgent:
        suppress_status_output = False

        def __init__(self, **kwargs):
            captured.update(kwargs)

        def run_conversation(self, prompt):
            captured["prompt"] = prompt
            return {
                "final_response": json.dumps(
                    {
                        "summary": "Remote inference completed with read-only tools.",
                        "confidence": 0.7,
                        "proposal": {"title": "Review the failing branch", "steps": ["Inspect caller"]},
                    }
                )
            }

        def close(self):
            captured["closed"] = True

    analyzer = SourceAnalyzer(
        tmp_path / "sessions.sqlite3",
        agent_factory=FakeAgent,
        runtime_resolver=lambda: {
            "base_url": "https://api.remote-model.example.com",
            "effective_model": "deepseek-chat",
        },
    )
    outcome = analyzer.analyze(
        connection(tmp_path, local_model=True),
        {
            "jobId": "job-1", "module": "orders", "error": "orders.py:2 RuntimeError",
            "sourceSystem": "tos", "environment": "production",
            "scope": {"kind": "tenant", "id": "tenant-a"},
            "subjectRef": {"kind": "run", "canonicalRunKey": "run-key-1", "runId": "run-1"},
        },
        "session-1",
    )

    assert captured["enabled_toolsets"] == ["source_diagnostics"]
    assert "terminal" not in captured["enabled_toolsets"]
    assert outcome.mode == "luenthai-agent-read-only"
    assert outcome.proposal["approvalRequired"] is True


def test_loopback_runtime_uses_isolated_read_only_aiagent_toolset(tmp_path: Path) -> None:
    (tmp_path / "orders.py").write_text("def create_order():\n    return 1\n", encoding="utf-8")
    captured: dict = {}

    class FakeAgent:
        suppress_status_output = False

        def __init__(self, **kwargs):
            captured.update(kwargs)

        def run_conversation(self, _prompt):
            captured["prompt"] = _prompt
            result = json.loads(
                read_source({"workspaceAlias": "tos", "relativePath": "orders.py", "startLine": 1, "endLine": 2})
            )
            assert "def create_order" in result["content"]
            return {
                "final_response": json.dumps(
                    {
                        "summary": "Return path is confirmed locally.",
                        "confidence": 0.8,
                        "proposal": {"title": "Review caller assumptions", "steps": ["Confirm expected value"]},
                    }
                )
            }

        def close(self):
            captured["closed"] = True

    analyzer = SourceAnalyzer(
        tmp_path / "sessions.sqlite3",
        agent_factory=FakeAgent,
        runtime_resolver=lambda: {"base_url": "http://127.0.0.1:11434", "effective_model": "local"},
    )
    outcome = analyzer.analyze(
        connection(tmp_path, local_model=True),
        {
            "jobId": "job-2", "module": "orders", "error": "unexpected value",
            "sourceSystem": "tos", "environment": "production",
            "scope": {"kind": "tenant", "id": "tenant-a"},
            "subjectRef": {"kind": "run", "canonicalRunKey": "run-key-2", "runId": "run-2"},
            "failureEvidence": {
                "errorType": "ValueError",
                "message": "private_message_path.py:99 SEARCH_ONLY_FROM_MESSAGE",
                "normalizedStackSymbols": ["orders.create_order"],
                "absolutePath": "D:/private/orders.py",
                "sourceBody": "must never enter the model prompt",
            },
        },
        "connection:tenant:job-2",
    )

    assert captured["enabled_toolsets"] == ["source_diagnostics"]
    assert captured["session_id"] == "connection:tenant:job-2"
    assert captured["skip_memory"] is True
    assert captured["skip_context_files"] is True
    assert captured["checkpoints_enabled"] is False
    assert captured["save_trajectories"] is False
    assert "orders.create_order" in captured["prompt"]
    assert "private_message_path.py" not in captured["prompt"]
    assert "SEARCH_ONLY_FROM_MESSAGE" not in captured["prompt"]
    assert "D:/private/orders.py" not in captured["prompt"]
    assert "must never enter the model prompt" not in captured["prompt"]
    assert outcome.mode == "luenthai-agent-read-only"
    assert outcome.source_refs[0].relative_path == "orders.py"
    proposal = outcome.cloud_dict()["proposal"]
    assert proposal["title"] == "Review caller assumptions"
    assert proposal["steps"] == ["Confirm expected value"]
    assert proposal["status"] == "proposed"
    assert proposal["approvalRequired"] is True


def test_failure_message_is_never_used_for_static_source_location(tmp_path: Path) -> None:
    (tmp_path / "orders.py").write_text(
        "def create_order():\n    return 1\n", encoding="utf-8"
    )
    (tmp_path / "message_only.py").write_text(
        "def search_only_from_message():\n    return 2\n", encoding="utf-8"
    )
    analyzer = SourceAnalyzer(tmp_path / "sessions.sqlite3")

    outcome = analyzer.analyze(
        connection(tmp_path, local_model=False),
        {
            "jobId": "failure-evidence-static", "module": "orders",
            "sourceSystem": "tos", "environment": "production",
            "scope": {"kind": "tenant", "id": "tenant-a"},
            "failureEvidence": {
                "errorType": "ValueError",
                "message": "message_only.py:1 search_only_from_message",
                "normalizedStackSymbols": ["orders.create_order"],
                "failedStep": "create order",
            },
        },
        "failure-evidence-static-session",
    )

    paths = {reference.relative_path for reference in outcome.source_refs}
    assert "orders.py" in paths
    assert "message_only.py" not in paths


@pytest.mark.parametrize("modules", [(), ("*",)])
def test_empty_or_wildcard_workspace_never_matches_a_module(tmp_path: Path, modules: tuple[str, ...]) -> None:
    config = connection(tmp_path, local_model=False)
    config = ConnectionConfig(
        **{
            **config.__dict__,
            "workspaces": (WorkspaceConfig("tos", str(tmp_path), modules),),
        }
    )
    analyzer = SourceAnalyzer(tmp_path / "sessions.sqlite3")

    with pytest.raises(ValueError, match="no source workspace"):
        analyzer.analyze(
            config,
            {
                "jobId": "strict-module", "module": "orders",
                "sourceSystem": "tos", "environment": "production",
                "scope": {"kind": "tenant", "id": "tenant-a"},
            },
            "strict-module-session",
        )

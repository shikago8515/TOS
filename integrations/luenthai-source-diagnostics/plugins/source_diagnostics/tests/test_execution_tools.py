import json
import hashlib
from pathlib import Path

import pytest

from plugins.source_diagnostics.contracts import WorkspaceConfig
from plugins.source_diagnostics.execution_tools import (
    _verify_argv,
    execution_read,
    execution_replace,
    execution_tools,
    execution_write,
)
from plugins.source_diagnostics.executor import _approved_write_targets


def _workspace(root: Path) -> WorkspaceConfig:
    return WorkspaceConfig("tos", str(root), ("orders",))


def _review_ref(path: str, text: str = "value = 1") -> dict[str, object]:
    return {
        "repoAlias": "tos",
        "relativePath": path,
        "startLine": 1,
        "endLine": 1,
        "contentHash": hashlib.sha256(text.encode("utf-8")).hexdigest(),
    }


def test_execution_tools_are_unavailable_without_an_approved_context(tmp_path: Path) -> None:
    target = tmp_path / "orders.py"
    target.write_text("value = 1\n", encoding="utf-8")

    result = json.loads(
        execution_write(
            {
                "workspaceAlias": "tos",
                "relativePath": "orders.py",
                "content": "value = 2\n",
            }
        )
    )

    assert "explicitly approved" in result["error"]
    assert target.read_text(encoding="utf-8") == "value = 1\n"


def test_approved_replace_requires_read_and_cannot_escape_workspace(tmp_path: Path) -> None:
    target = tmp_path / "orders.py"
    target.write_text("value = 1\n", encoding="utf-8")

    with execution_tools((_workspace(tmp_path),), (("tos", "orders.py"),)):
        unread = json.loads(
            execution_write(
                {
                    "workspaceAlias": "tos",
                    "relativePath": "orders.py",
                    "content": "value = 9\n",
                }
            )
        )
        escaped = json.loads(
            execution_write(
                {
                    "workspaceAlias": "tos",
                    "relativePath": "../outside.py",
                    "content": "value = 3\n",
                    "create": True,
                }
            )
        )
        json.loads(
            execution_read(
                {"workspaceAlias": "tos", "relativePath": "orders.py"}
            )
        )
        changed = json.loads(
            execution_replace(
                {
                    "workspaceAlias": "tos",
                    "relativePath": "orders.py",
                    "oldString": "value = 1",
                    "newString": "value = 2",
                }
            )
        )

    assert "read the current file" in unread["error"]
    assert "approved workspace" in escaped["error"]
    assert changed["ok"] is True
    assert target.read_text(encoding="utf-8") == "value = 2\n"


def test_approval_is_limited_to_the_exact_reviewed_files(tmp_path: Path) -> None:
    approved = tmp_path / "orders.py"
    unrelated = tmp_path / "billing.py"
    approved.write_text("value = 1\n", encoding="utf-8")
    unrelated.write_text("value = 1\n", encoding="utf-8")

    with execution_tools((_workspace(tmp_path),), (("tos", "orders.py"),)):
        json.loads(execution_read({"workspaceAlias": "tos", "relativePath": "billing.py"}))
        blocked = json.loads(
            execution_write(
                {
                    "workspaceAlias": "tos",
                    "relativePath": "billing.py",
                    "content": "value = 2\n",
                }
            )
        )

    assert "approved source-file list" in blocked["error"]
    assert unrelated.read_text(encoding="utf-8") == "value = 1\n"


def test_executor_derives_write_targets_only_from_preserved_review_result(
    tmp_path: Path,
) -> None:
    (tmp_path / "orders.py").write_text("value = 1\n", encoding="utf-8")
    workspace = _workspace(tmp_path)
    targets = _approved_write_targets(
        {
            "result": {
                "resultMode": "execution",
                "sourceRefs": [
                    {"repoAlias": "tos", "relativePath": "anything.py"}
                ],
            },
            "reviewResult": {
                "resultMode": "review",
                "sourceRefs": [_review_ref("orders.py")],
            },
        },
        (workspace,),
    )

    assert targets == (("tos", "orders.py"),)


def test_executor_refuses_stale_approval_when_reviewed_source_changed(
    tmp_path: Path,
) -> None:
    target = tmp_path / "orders.py"
    target.write_text("value = 1\n", encoding="utf-8")
    review_ref = _review_ref("orders.py")
    target.write_text("value = 2\n", encoding="utf-8")

    with pytest.raises(PermissionError, match="changed after analysis"):
        _approved_write_targets(
            {
                "reviewResult": {
                    "resultMode": "review",
                    "sourceRefs": [review_ref],
                }
            },
            (_workspace(tmp_path),),
        )


def test_executor_refuses_approval_without_an_explicit_reviewed_file(
    tmp_path: Path,
) -> None:
    with pytest.raises(PermissionError, match="did not identify any source file"):
        _approved_write_targets(
            {"reviewResult": {"resultMode": "review", "sourceRefs": []}},
            (_workspace(tmp_path),),
        )


def test_verification_commands_are_shell_free_and_allowlisted() -> None:
    assert _verify_argv("python -m pytest tests/test_orders.py -q")[:3] == [
        "python",
        "-m",
        "pytest",
    ]
    assert _verify_argv("npm run typecheck") == ["npm", "run", "typecheck"]

    for command in (
        "git status",
        "python -c 'open(\"x\", \"w\").write(\"bad\")'",
        "npm test && git push",
        "Remove-Item orders.py",
        "python -m pytest ../outside",
    ):
        with pytest.raises(ValueError):
            _verify_argv(command)

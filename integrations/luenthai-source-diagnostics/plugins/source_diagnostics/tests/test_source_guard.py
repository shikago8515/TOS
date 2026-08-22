from pathlib import Path

import pytest

from plugins.source_diagnostics.contracts import WorkspaceConfig
from plugins.source_diagnostics.source_guard import MAX_READ_LINES, SourceAccessError, SourceWorkspaceGuard


def guard(tmp_path: Path) -> SourceWorkspaceGuard:
    return SourceWorkspaceGuard(WorkspaceConfig("repo", str(tmp_path), ("*",)))


def test_reads_bounded_numbered_ranges_and_hashes_content(tmp_path: Path) -> None:
    source = tmp_path / "app.py"
    source.write_text("\n".join(f"line-{index}" for index in range(1, 2_506)), encoding="utf-8")

    text, reference = guard(tmp_path).read("app.py", 1, 9_999)

    assert len(text.splitlines()) == MAX_READ_LINES
    assert text.startswith("1: line-1")
    assert reference.relative_path == "app.py"
    assert reference.end_line == MAX_READ_LINES
    assert len(reference.content_hash) == 64


def test_rejects_escape_symlinks_and_secret_locations(tmp_path: Path) -> None:
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    (workspace / "safe.py").write_text("print('safe')", encoding="utf-8")
    (workspace / ".env").write_text("TOKEN=secret", encoding="utf-8")
    secret_dir = workspace / "secrets"
    secret_dir.mkdir()
    (secret_dir / "settings.py").write_text("TOKEN='secret'", encoding="utf-8")
    outside = tmp_path / "outside.py"
    outside.write_text("print('outside')", encoding="utf-8")
    link = workspace / "linked.py"
    internal_link = workspace / "internal-linked.py"
    try:
        link.symlink_to(outside)
        internal_link.symlink_to(workspace / "safe.py")
    except OSError:
        link = None
        internal_link = None

    boundary = guard(workspace)
    assert boundary.read("safe.py")[0].startswith("1: print")
    for path in ("../outside.py", ".env", "secrets/settings.py"):
        with pytest.raises(SourceAccessError):
            boundary.read(path)
    if link is not None:
        with pytest.raises(SourceAccessError):
            boundary.read("linked.py")
    if internal_link is not None:
        with pytest.raises(SourceAccessError):
            boundary.read("internal-linked.py")


def test_search_is_pure_read_only_and_capped(tmp_path: Path) -> None:
    for index in range(5):
        (tmp_path / f"module_{index}.py").write_text("needle = True\n", encoding="utf-8")

    matches = guard(tmp_path).search("needle", "*.py", limit=3)

    assert len(matches) == 3
    assert all(set(item) == {"relativePath", "line", "preview"} for item in matches)


def test_embedded_credentials_are_never_read_or_returned_by_search(tmp_path: Path) -> None:
    (tmp_path / "unsafe.py").write_text(
        "password = 'this-is-a-real-secret-value'\nneedle = True\n",
        encoding="utf-8",
    )
    (tmp_path / "safe.py").write_text("needle = True\n", encoding="utf-8")
    boundary = guard(tmp_path)

    with pytest.raises(SourceAccessError):
        boundary.read("unsafe.py")

    assert boundary.search("needle") == [
        {"relativePath": "safe.py", "line": 1, "preview": "needle = True"}
    ]


def test_transient_trees_do_not_consume_source_search_budget(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from plugins.source_diagnostics import source_guard as guard_module

    transient = tmp_path / ".tmp-generated-copy"
    transient.mkdir()
    (transient / "one.ts").write_text("wantedSymbol\n", encoding="utf-8")
    (transient / "two.ts").write_text("wantedSymbol\n", encoding="utf-8")
    source = tmp_path / "tms-frontend" / "src"
    source.mkdir(parents=True)
    (source / "incidentPresentation.ts").write_text(
        "export function wantedSymbol() {}\n", encoding="utf-8"
    )
    monkeypatch.setattr(guard_module, "MAX_SEARCH_FILES", 2)

    boundary = guard(tmp_path)
    matches = boundary.search("wantedSymbol", limit=10)

    assert [item["relativePath"] for item in matches] == [
        "tms-frontend/src/incidentPresentation.ts"
    ]

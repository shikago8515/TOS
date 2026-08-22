"""Approval-gated source mutation tools for the LuenThai execution stage.

These tools deliberately do not expose a shell or arbitrary filesystem API.
They exist only inside :func:`execution_tools`, resolve every path through an
allowlisted workspace, never delete files, and require an observed file hash
before replacing existing content.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shlex
import subprocess
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterator

from .contracts import WorkspaceConfig
from .source_guard import (
    ALLOWED_SUFFIXES,
    EXCLUDED_DIRS,
    MAX_FILE_BYTES,
    SECRET_DIRS,
    SECRET_LITERAL,
    SourceAccessError,
    SourceWorkspaceGuard,
    _is_secret,
)


_MAX_VERIFY_OUTPUT = 40_000
_SAFE_COMMAND_CHARS = re.compile(r"^[A-Za-z0-9_./\\:@=,+\-\[\] ()'\"]+$")
_SHELL_META = re.compile(r"[;&|><`\r\n]|\$\(|%[A-Za-z_][A-Za-z0-9_]*%")
_VERIFY_SCRIPTS = {"test", "build", "check", "typecheck", "lint"}


@dataclass
class ExecutionToolContext:
    workspaces: dict[str, SourceWorkspaceGuard]
    approved_write_targets: dict[str, frozenset[str]]
    observed_hashes: dict[tuple[str, str], str] = field(default_factory=dict)
    modified_targets: set[tuple[str, str]] = field(default_factory=set)


_ACTIVE_EXECUTION: ContextVar[ExecutionToolContext | None] = ContextVar(
    "source_diagnostics_execution_context", default=None
)


def _normalized_target(relative_path: str) -> str:
    value = Path(str(relative_path or "").replace("\\", "/")).as_posix().strip("/")
    return value.casefold() if os.name == "nt" else value


@contextmanager
def execution_tools(
    workspaces: tuple[WorkspaceConfig, ...],
    approved_write_targets: tuple[tuple[str, str], ...] = (),
) -> Iterator[ExecutionToolContext]:
    """Temporarily authorize the dedicated mutation toolset for one worker."""

    approved: dict[str, set[str]] = {}
    for alias, relative_path in approved_write_targets:
        approved.setdefault(str(alias), set()).add(_normalized_target(relative_path))
    context = ExecutionToolContext(
        {item.alias: SourceWorkspaceGuard(item) for item in workspaces},
        {alias: frozenset(paths) for alias, paths in approved.items()},
    )
    token = _ACTIVE_EXECUTION.set(context)
    try:
        yield context
    finally:
        _ACTIVE_EXECUTION.reset(token)


def _context() -> ExecutionToolContext:
    context = _ACTIVE_EXECUTION.get()
    if context is None:
        raise SourceAccessError("source modification requires an explicitly approved execution")
    return context


def _guard(alias: str) -> SourceWorkspaceGuard:
    try:
        return _context().workspaces[str(alias or "")]
    except KeyError as exc:
        raise SourceAccessError("unknown approved workspace alias") from exc


def _result(value) -> str:
    return json.dumps(value, ensure_ascii=False)


def _digest(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8", errors="replace")).hexdigest()


def _assert_write_target_approved(guard: SourceWorkspaceGuard, relative_path: str) -> str:
    normalized = _normalized_target(relative_path)
    if normalized not in _context().approved_write_targets.get(guard.alias, frozenset()):
        raise SourceAccessError(
            "this file was not included in the user's approved source-file list"
        )
    return normalized


def _write_target(guard: SourceWorkspaceGuard, relative_path: str, *, create: bool) -> Path:
    candidate = Path(str(relative_path or ""))
    if not relative_path or candidate.is_absolute() or ".." in candidate.parts:
        raise SourceAccessError("only a relative path inside the approved workspace is writable")
    if candidate.suffix.lower() not in ALLOWED_SUFFIXES or _is_secret(candidate):
        raise SourceAccessError("file type is not writable by source diagnostics")
    if any(part.lower() in EXCLUDED_DIRS | SECRET_DIRS for part in candidate.parts[:-1]):
        raise SourceAccessError("excluded or secret directories are not writable")
    target = guard.root / candidate
    current = guard.root
    for part in candidate.parts:
        current = current / part
        if current.exists() and current.is_symlink():
            raise SourceAccessError("symbolic links are not writable")
    try:
        resolved_parent = target.parent.resolve(strict=True)
    except OSError:
        parent = target.parent
        while not parent.exists() and parent != guard.root:
            parent = parent.parent
        try:
            parent.resolve(strict=True).relative_to(guard.root)
        except (OSError, RuntimeError, ValueError) as exc:
            raise SourceAccessError("path escapes the approved workspace") from exc
        resolved_parent = target.parent.resolve(strict=False)
    try:
        resolved_parent.relative_to(guard.root)
    except ValueError as exc:
        raise SourceAccessError("path escapes the approved workspace") from exc
    if target.exists():
        return guard.resolve_file(relative_path)
    if not create:
        raise SourceAccessError("file does not exist; set create=true only for an intended new source file")
    return target


def _read_plain(alias: str, relative_path: str) -> tuple[SourceWorkspaceGuard, Path, str]:
    guard = _guard(alias)
    path = guard.resolve_file(relative_path)
    text = guard._text(path)
    _context().observed_hashes[(guard.alias, guard.relative(path))] = _digest(text)
    return guard, path, text


def execution_search(args: dict, **_kwargs) -> str:
    try:
        limit = min(max(1, int(args.get("limit") or 40)), 120)
        matches = _guard(args.get("workspaceAlias", "")).search(
            args.get("query", ""), args.get("glob", ""), limit
        )
        return _result({"matches": matches, "truncated": len(matches) >= limit})
    except (SourceAccessError, TypeError, ValueError) as exc:
        return _result({"error": str(exc)})


def execution_read(args: dict, **_kwargs) -> str:
    try:
        guard, path, text = _read_plain(
            args.get("workspaceAlias", ""), args.get("relativePath", "")
        )
        lines = text.splitlines()
        start = max(1, int(args.get("startLine") or 1))
        end = min(len(lines) or 1, max(start, int(args.get("endLine") or start + 299)))
        selected = lines[start - 1 : end]
        return _result(
            {
                "content": "\n".join(
                    f"{number}: {line}"
                    for number, line in enumerate(selected, start=start)
                )[:500_000],
                "relativePath": guard.relative(path),
                "sha256": _digest(text),
            }
        )
    except (SourceAccessError, OSError, TypeError, ValueError) as exc:
        return _result({"error": str(exc)})


def _assert_observed(guard: SourceWorkspaceGuard, path: Path, text: str) -> None:
    key = (guard.alias, guard.relative(path))
    expected = _context().observed_hashes.get(key)
    if not expected:
        raise SourceAccessError("read the current file before modifying it")
    if expected != _digest(text):
        raise SourceAccessError("file changed after it was read; re-read before modifying")


def _atomic_write(path: Path, content: str) -> None:
    encoded = content.encode("utf-8")
    if len(encoded) > MAX_FILE_BYTES:
        raise SourceAccessError("source file exceeds the 2 MiB write limit")
    if "-----BEGIN " in content and "PRIVATE KEY-----" in content:
        raise SourceAccessError("private key material cannot be written")
    if SECRET_LITERAL.search(content):
        raise SourceAccessError("embedded credentials cannot be written")
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".luenthai-tmp")
    try:
        temporary.write_text(content, encoding="utf-8", newline="")
        os.replace(temporary, path)
    finally:
        try:
            temporary.unlink(missing_ok=True)
        except OSError:
            pass


def execution_write(args: dict, **_kwargs) -> str:
    try:
        guard = _guard(args.get("workspaceAlias", ""))
        create = args.get("create") is True
        path = _write_target(guard, args.get("relativePath", ""), create=create)
        normalized = _assert_write_target_approved(guard, guard.relative(path))
        existed = path.exists()
        if existed:
            current = guard._text(path)
            _assert_observed(guard, path, current)
        content = str(args.get("content") or "")
        _atomic_write(path, content)
        relative = guard.relative(path)
        _context().observed_hashes[(guard.alias, relative)] = _digest(content)
        _context().modified_targets.add((guard.alias, normalized))
        return _result(
            {
                "ok": True,
                "created": not existed,
                "relativePath": relative,
                "sha256": _digest(content),
            }
        )
    except (SourceAccessError, OSError, TypeError, ValueError) as exc:
        return _result({"error": str(exc)})


def execution_replace(args: dict, **_kwargs) -> str:
    try:
        guard = _guard(args.get("workspaceAlias", ""))
        path = guard.resolve_file(args.get("relativePath", ""))
        normalized = _assert_write_target_approved(guard, guard.relative(path))
        current = guard._text(path)
        _assert_observed(guard, path, current)
        old = str(args.get("oldString") or "")
        new = str(args.get("newString") or "")
        if not old:
            raise SourceAccessError("oldString is required")
        occurrences = current.count(old)
        replace_all = args.get("replaceAll") is True
        if occurrences == 0:
            raise SourceAccessError("oldString was not found")
        if occurrences != 1 and not replace_all:
            raise SourceAccessError("oldString is not unique; provide more context or set replaceAll=true")
        updated = current.replace(old, new) if replace_all else current.replace(old, new, 1)
        _atomic_write(path, updated)
        relative = guard.relative(path)
        _context().observed_hashes[(guard.alias, relative)] = _digest(updated)
        _context().modified_targets.add((guard.alias, normalized))
        return _result(
            {
                "ok": True,
                "relativePath": relative,
                "replacements": occurrences if replace_all else 1,
                "sha256": _digest(updated),
            }
        )
    except (SourceAccessError, OSError, TypeError, ValueError) as exc:
        return _result({"error": str(exc)})


def _verify_argv(command: str) -> list[str]:
    raw = str(command or "").strip()
    if not raw or len(raw) > 1_000 or _SHELL_META.search(raw) or not _SAFE_COMMAND_CHARS.fullmatch(raw):
        raise SourceAccessError("verification command contains blocked shell syntax")
    try:
        argv = shlex.split(raw, posix=os.name != "nt")
    except ValueError as exc:
        raise SourceAccessError("verification command could not be parsed") from exc
    if not argv:
        raise SourceAccessError("verification command is empty")
    executable = Path(argv[0].strip('"')).name.casefold()
    args = [part.strip('"') for part in argv[1:]]
    if any(".." in Path(part).parts for part in args if not part.startswith("-")):
        raise SourceAccessError("verification paths must remain inside the approved workspace")
    if executable in {"python", "python.exe", "py", "py.exe"}:
        allowed = len(args) >= 2 and args[0] == "-m" and args[1] in {"pytest", "unittest"}
    elif executable in {"npm", "npm.cmd", "pnpm", "pnpm.cmd", "yarn", "yarn.cmd"}:
        allowed = bool(args) and (
            args[0] in _VERIFY_SCRIPTS
            or (len(args) >= 2 and args[0] == "run" and args[1] in _VERIFY_SCRIPTS)
        )
    elif executable in {"mvn", "mvn.cmd", "mvnw", "mvnw.cmd", "gradle", "gradle.bat", "gradlew", "gradlew.bat"}:
        allowed = any(part.casefold() == "test" for part in args)
    elif executable in {"go", "go.exe", "cargo", "cargo.exe", "dotnet", "dotnet.exe"}:
        allowed = bool(args) and args[0].casefold() == "test"
    else:
        allowed = False
    if not allowed:
        raise SourceAccessError("only approved test, check, typecheck, lint, or build commands are allowed")
    return [argv[0].strip('"'), *args]


def execution_verify(args: dict, **_kwargs) -> str:
    try:
        guard = _guard(args.get("workspaceAlias", ""))
        argv = _verify_argv(args.get("command", ""))
        timeout = min(max(5, int(args.get("timeoutSeconds") or 300)), 900)
        environment = {
            key: value
            for key, value in os.environ.items()
            if not re.search(r"(?i)(?:key|token|secret|password|credential)$", key)
        }
        completed = subprocess.run(
            argv,
            cwd=guard.root,
            env=environment,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            shell=False,
        )
        output = (completed.stdout + "\n" + completed.stderr).strip()
        if len(output) > _MAX_VERIFY_OUTPUT:
            output = output[-_MAX_VERIFY_OUTPUT:] + "\n[输出已截断]"
        return _result(
            {
                "success": completed.returncode == 0,
                "exit_code": completed.returncode,
                "command": " ".join(argv)[:1_000],
                "output": output,
            }
        )
    except subprocess.TimeoutExpired:
        return _result({"success": False, "error": "verification command timed out"})
    except (SourceAccessError, OSError, TypeError, ValueError) as exc:
        return _result({"success": False, "error": str(exc)})


_WORKSPACE = {
    "workspaceAlias": {
        "type": "string",
        "description": "An explicitly approved workspace alias, never a local path.",
    }
}

EXEC_SEARCH_SCHEMA = {
    "name": "source_diagnostics_exec_search",
    "description": "Search source inside an approved workspace. This tool never writes.",
    "parameters": {
        "type": "object",
        "properties": {
            **_WORKSPACE,
            "query": {"type": "string"},
            "glob": {"type": "string"},
            "limit": {"type": "integer", "minimum": 1, "maximum": 120},
        },
        "required": ["workspaceAlias", "query"],
    },
}
EXEC_READ_SCHEMA = {
    "name": "source_diagnostics_exec_read",
    "description": "Read an approved source file and record the hash required before editing it.",
    "parameters": {
        "type": "object",
        "properties": {
            **_WORKSPACE,
            "relativePath": {"type": "string"},
            "startLine": {"type": "integer", "minimum": 1},
            "endLine": {"type": "integer", "minimum": 1},
        },
        "required": ["workspaceAlias", "relativePath"],
    },
}
EXEC_WRITE_SCHEMA = {
    "name": "source_diagnostics_exec_write",
    "description": "Write one source file inside an approved workspace. Existing files must be read first; deletion is unsupported.",
    "parameters": {
        "type": "object",
        "properties": {
            **_WORKSPACE,
            "relativePath": {"type": "string"},
            "content": {"type": "string"},
            "create": {"type": "boolean", "default": False},
        },
        "required": ["workspaceAlias", "relativePath", "content"],
    },
}
EXEC_REPLACE_SCHEMA = {
    "name": "source_diagnostics_exec_replace",
    "description": "Apply an exact string replacement to a previously read file inside an approved workspace.",
    "parameters": {
        "type": "object",
        "properties": {
            **_WORKSPACE,
            "relativePath": {"type": "string"},
            "oldString": {"type": "string"},
            "newString": {"type": "string"},
            "replaceAll": {"type": "boolean", "default": False},
        },
        "required": ["workspaceAlias", "relativePath", "oldString", "newString"],
    },
}
EXEC_VERIFY_SCHEMA = {
    "name": "source_diagnostics_exec_verify",
    "description": "Run one allowlisted test/build command without a shell inside an approved workspace.",
    "parameters": {
        "type": "object",
        "properties": {
            **_WORKSPACE,
            "command": {"type": "string"},
            "timeoutSeconds": {"type": "integer", "minimum": 5, "maximum": 900},
        },
        "required": ["workspaceAlias", "command"],
    },
}

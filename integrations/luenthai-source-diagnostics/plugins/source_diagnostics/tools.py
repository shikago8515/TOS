"""Agent tools bound to a per-investigation read-only workspace context."""

from __future__ import annotations

import json
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import Iterator

from .contracts import SourceReference, WorkspaceConfig
from .source_guard import SourceAccessError, SourceWorkspaceGuard


@dataclass
class InvestigationToolContext:
    workspaces: dict[str, SourceWorkspaceGuard]
    references: list[SourceReference] = field(default_factory=list)
    timeline: list[dict] = field(default_factory=list)


_ACTIVE: ContextVar[InvestigationToolContext | None] = ContextVar("source_diagnostics_context", default=None)


@contextmanager
def investigation_tools(workspaces: tuple[WorkspaceConfig, ...]) -> Iterator[InvestigationToolContext]:
    context = InvestigationToolContext({item.alias: SourceWorkspaceGuard(item) for item in workspaces})
    token = _ACTIVE.set(context)
    try:
        yield context
    finally:
        _ACTIVE.reset(token)


def _context() -> InvestigationToolContext:
    context = _ACTIVE.get()
    if context is None:
        raise SourceAccessError("source diagnostics tool used outside an investigation session")
    return context


def _guard(alias: str) -> SourceWorkspaceGuard:
    context = _context()
    try:
        return context.workspaces[str(alias or "")]
    except KeyError as exc:
        raise SourceAccessError("unknown workspace alias") from exc


def _result(value) -> str:
    return json.dumps(value, ensure_ascii=False)


def search_source(args: dict, **_kwargs) -> str:
    try:
        context = _context()
        limit = min(max(1, int(args.get("limit") or 40)), 120)
        matches = _guard(args.get("workspaceAlias", "")).search(
            args.get("query", ""), args.get("glob", ""), limit
        )
        context.timeline.append({"kind": "tool", "tool": "search", "status": "completed", "resultCount": len(matches)})
        return _result({"matches": matches, "truncated": len(matches) >= limit})
    except (SourceAccessError, TypeError, ValueError) as exc:
        return _result({"error": str(exc)})


def read_source(args: dict, **_kwargs) -> str:
    try:
        context = _context()
        text, reference = _guard(args.get("workspaceAlias", "")).read(
            args.get("relativePath", ""), args.get("startLine", 1), args.get("endLine", 300)
        )
        context.references.append(reference)
        context.timeline.append({"kind": "tool", "tool": "read", "status": "completed", **reference.cloud_dict()})
        return _result({"content": text, "reference": reference.cloud_dict()})
    except (SourceAccessError, TypeError, ValueError) as exc:
        return _result({"error": str(exc)})


def source_symbols(args: dict, **_kwargs) -> str:
    try:
        context = _context()
        alias = args.get("workspaceAlias", "")
        path = args.get("relativePath", "")
        symbols = _guard(alias).symbols(path)
        context.timeline.append({"kind": "tool", "tool": "symbols", "status": "completed", "resultCount": len(symbols)})
        return _result({"relativePath": path, "symbols": symbols})
    except (SourceAccessError, TypeError, ValueError) as exc:
        return _result({"error": str(exc)})


_WORKSPACE = {"workspaceAlias": {"type": "string", "description": "Configured workspace alias, never a local path."}}

SEARCH_SCHEMA = {
    "name": "source_diagnostics_search",
    "description": "Search source text inside one configured read-only workspace. No shell, writes, or arbitrary paths.",
    "parameters": {"type": "object", "properties": {**_WORKSPACE, "query": {"type": "string"}, "glob": {"type": "string"}, "limit": {"type": "integer", "minimum": 1, "maximum": 120}}, "required": ["workspaceAlias", "query"]},
}
READ_SCHEMA = {
    "name": "source_diagnostics_read",
    "description": "Read a bounded line range from a source file inside one configured workspace. Maximum 2000 lines per call; continue with another range when needed.",
    "parameters": {"type": "object", "properties": {**_WORKSPACE, "relativePath": {"type": "string"}, "startLine": {"type": "integer", "minimum": 1}, "endLine": {"type": "integer", "minimum": 1}}, "required": ["workspaceAlias", "relativePath"]},
}
SYMBOLS_SCHEMA = {
    "name": "source_diagnostics_symbols",
    "description": "List function/class symbols from a source file inside one configured workspace.",
    "parameters": {"type": "object", "properties": {**_WORKSPACE, "relativePath": {"type": "string"}}, "required": ["workspaceAlias", "relativePath"]},
}

"""Discover explicit TOS business-module bindings from a local workspace.

The Observer broker deliberately refuses wildcard module registrations.  A
LuenThai desktop connection may therefore expand its allowlist only from the
versioned TOS capability manifests inside the configured source workspace.
Local paths and manifest contents never leave the process; registration sends
only the resulting module identifiers.
"""

from __future__ import annotations

import json
import re
import base64
from dataclasses import replace
from pathlib import Path

from .contracts import ConnectionConfig, WorkspaceConfig


_MODULE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
_MAX_MANIFEST_BYTES = 2 * 1024 * 1024
_MANIFESTS = (
    Path("tms-electron-app/automation-apps/agent-capabilities.json"),
    Path("TOS/tms-electron-app/automation-apps/agent-capabilities.json"),
    Path("TOS-main/TOS/tms-electron-app/automation-apps/agent-capabilities.json"),
)


def _manifest_modules(root: Path) -> tuple[str, ...]:
    output: list[str] = []
    seen: set[str] = set()
    for relative in _MANIFESTS:
        manifest = root / relative
        try:
            if not manifest.is_file() or manifest.stat().st_size > _MAX_MANIFEST_BYTES:
                continue
            payload = json.loads(manifest.read_text(encoding="utf-8-sig"))
        except (OSError, UnicodeError, ValueError):
            continue
        capabilities = payload.get("capabilities") if isinstance(payload, dict) else None
        if not isinstance(capabilities, list):
            continue
        for item in capabilities[:512]:
            module = str(item.get("module") or "").strip() if isinstance(item, dict) else ""
            key = module.casefold()
            if module and _MODULE_ID.fullmatch(module) and key not in seen:
                seen.add(key)
                output.append(module)
    return tuple(output)


def expand_workspace_modules(workspace: WorkspaceConfig) -> WorkspaceConfig:
    """Merge explicit bindings with a local TOS capability manifest."""

    explicit = [value for value in workspace.modules if _MODULE_ID.fullmatch(value)]
    discovered = _manifest_modules(Path(workspace.local_path).expanduser())
    output: list[str] = []
    seen: set[str] = set()
    for module in (*explicit, *discovered):
        key = module.casefold()
        if key not in seen:
            seen.add(key)
            output.append(module)
    return replace(workspace, modules=tuple(output))


def _credential_modules(token: str) -> dict[str, frozenset[str]] | None:
    """Read signed-token claims only to narrow registration.

    Authenticity is still checked by the server. An unverified client-side
    decode is safe here because it can never grant access beyond the server's
    signature-verified claims.
    """

    if not str(token).startswith("lsa1."):
        return None
    parts = str(token).split(".")
    if len(parts) != 3:
        return {}
    try:
        segment = parts[1]
        payload = json.loads(
            base64.urlsafe_b64decode(segment + "=" * (-len(segment) % 4)).decode("utf-8")
        )
    except (UnicodeError, ValueError):
        return {}
    workspaces = payload.get("workspaces") if isinstance(payload, dict) else None
    if not isinstance(workspaces, list):
        return {}
    output: dict[str, frozenset[str]] = {}
    for item in workspaces[:32]:
        if not isinstance(item, dict):
            continue
        alias = str(item.get("repoAlias") or "").strip().casefold()
        modules = item.get("modules")
        if alias and isinstance(modules, list):
            output[alias] = frozenset(
                str(value).strip().casefold()
                for value in modules
                if _MODULE_ID.fullmatch(str(value).strip())
            )
    return output


def expand_connection_modules(
    connection: ConnectionConfig,
    token: str = "",
) -> ConnectionConfig:
    """Return an in-memory routing view; never rewrite the user's config."""

    if connection.source_system.casefold() != "tos":
        return connection
    credential_modules = _credential_modules(token)
    workspaces: list[WorkspaceConfig] = []
    for item in connection.workspaces:
        expanded = expand_workspace_modules(item)
        if credential_modules is not None:
            allowed = credential_modules.get(item.alias.casefold(), frozenset())
            expanded = replace(
                expanded,
                modules=tuple(
                    module for module in expanded.modules
                    if module.casefold() in allowed
                ),
            )
        workspaces.append(expanded)
    return replace(connection, workspaces=tuple(workspaces))

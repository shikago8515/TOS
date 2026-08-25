"""Desktop backend API for the bundled source-diagnostics plugin."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import datetime, timedelta
from pathlib import Path
import re
import threading
from typing import Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from plugins.source_diagnostics.source_guard import SourceWorkspaceGuard
from plugins.source_diagnostics.store import DiagnosticsStore
from plugins.source_diagnostics.service import SourceDiagnosticsService
from plugins.source_diagnostics.transport import ObserverTransport, normalize_base_url
from plugins.source_diagnostics.contracts import WorkspaceConfig


store: DiagnosticsStore | None = None
service: SourceDiagnosticsService | None = None
_runtime_lock = threading.Lock()


def _runtime() -> tuple[DiagnosticsStore, SourceDiagnosticsService]:
    """Initialize profile-local state on first startup/request, never import."""
    global store, service
    with _runtime_lock:
        if store is None and service is not None:
            store = service.store
        if store is None:
            store = DiagnosticsStore()
        if service is None:
            service = SourceDiagnosticsService(store)
        return store, service


@asynccontextmanager
async def _router_lifespan(_app: object) -> AsyncIterator[None]:
    _runtime()[1].start()
    try:
        yield
    finally:
        if service is not None:
            service.stop()


router = APIRouter(lifespan=_router_lifespan)


class WorkspaceBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    alias: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9][A-Za-z0-9_.-]*$")
    localPath: str = Field(min_length=1, max_length=2048)
    modules: list[str] = Field(default_factory=list, max_length=128)

    @field_validator("localPath")
    @classmethod
    def validate_path(cls, value: str) -> str:
        path = Path(value).expanduser()
        if not path.is_absolute() or not path.is_dir():
            raise ValueError("localPath must be an existing absolute directory")
        SourceWorkspaceGuard(WorkspaceConfig(alias="validation", local_path=str(path), modules=()))
        return str(path.resolve())

    @field_validator("modules")
    @classmethod
    def validate_modules(cls, value: list[str]) -> list[str]:
        cleaned = list(dict.fromkeys(item.strip() for item in value if item.strip()))
        if any(
            len(item) > 128 or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", item)
            for item in cleaned
        ):
            raise ValueError("modules must be logical identifiers, not paths or wildcards")
        return cleaned


class ConnectionBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str | None = Field(default=None, max_length=128)
    name: str = Field(min_length=1, max_length=120)
    baseUrl: str = Field(min_length=1, max_length=2048)
    agentId: str = Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9][A-Za-z0-9_.:-]*$")
    sourceSystem: str = Field(default="tos", min_length=1, max_length=64)
    environment: str = Field(default="production", min_length=1, max_length=64)
    scopeKind: Literal["tenant", "owner", "instance"] = "tenant"
    scopeId: str = Field(min_length=1, max_length=128)
    enabled: bool = False
    # This grants source excerpts to the model configured in LuenThai. It does
    # not grant write tools; mutation remains a separate server-approved phase.
    allowSourceToLocalModel: bool = True
    pollSeconds: int = Field(default=15, ge=5, le=300)
    workspaces: list[WorkspaceBody] = Field(min_length=1, max_length=32)
    token: str | None = Field(default=None, max_length=8192)
    clearToken: bool = False

    @field_validator("baseUrl")
    @classmethod
    def validate_base_url(cls, value: str) -> str:
        return normalize_base_url(value)

    @field_validator("workspaces")
    @classmethod
    def unique_aliases(cls, value: list[WorkspaceBody]) -> list[WorkspaceBody]:
        aliases = [item.alias.casefold() for item in value]
        if len(aliases) != len(set(aliases)):
            raise ValueError("workspace aliases must be unique")
        return value

    @model_validator(mode="after")
    def require_explicit_modules_for_other_sources(self):
        if self.sourceSystem.casefold() != "tos" and any(
            not workspace.modules for workspace in self.workspaces
        ):
            raise ValueError("non-TOS workspaces require explicit logical modules")
        return self


@router.get("/status")
def get_status():
    _, current_service = _runtime()
    current_service.start()
    return current_service.status()


@router.get("/connections")
def list_connections():
    current_store, _ = _runtime()
    return {"connections": [item.public_dict() for item in current_store.list_connections()]}


@router.put("/connections/{connection_id}")
def save_connection(connection_id: str, body: ConnectionBody):
    current_store, current_service = _runtime()
    payload = body.model_dump()
    payload["id"] = connection_id
    if body.clearToken and body.token:
        raise HTTPException(status_code=400, detail="token and clearToken are mutually exclusive")
    saved = current_store.save_connection(payload)
    current_service.start()
    current_service.wake()
    return {"connection": saved.public_dict()}


@router.post("/connections/{connection_id}/test")
def test_connection(connection_id: str):
    current_store, _ = _runtime()
    connection = current_store.get_connection(connection_id)
    if connection is None:
        raise HTTPException(status_code=404, detail="connection not found")
    token = current_store.token(connection_id)
    if not token:
        raise HTTPException(status_code=400, detail="connection token is not configured")
    transport = ObserverTransport(connection.base_url, token, timeout=12)
    try:
        result = transport.register(SourceDiagnosticsService._registration(connection))
        return {"ok": True, "result": result}
    finally:
        transport.close()


def _timestamp(value: str | None, *, end: bool = False) -> float:
    if not value:
        return 0
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="date must be ISO-8601") from exc
    if end and "T" not in value and " " not in value:
        parsed += timedelta(days=1)
        return parsed.timestamp() - 0.001
    return parsed.timestamp()


@router.get("/investigations")
def list_investigations(
    module: str = Query(default="", max_length=200),
    dateFrom: str | None = Query(default=None),
    dateTo: str | None = Query(default=None),
    connectionId: str = Query(default="", max_length=128),
    sourceSystem: str = Query(default="", max_length=64),
    environment: str = Query(default="", max_length=64),
    scopeKind: str = Query(default="", max_length=64),
    scopeId: str = Query(default="", max_length=128),
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=100, ge=1, le=200),
):
    current_store, _ = _runtime()
    filters = {
        "module": module,
        "date_from": _timestamp(dateFrom),
        "date_to": _timestamp(dateTo, end=True),
        "connection_id": connectionId,
        "source_system": sourceSystem,
        "environment": environment,
        "scope_kind": scopeKind,
        "scope_id": scopeId,
    }
    rows = current_store.list_investigations(**filters, offset=offset, limit=limit)
    total = current_store.investigation_count(**filters)
    next_offset = offset + len(rows) if offset + len(rows) < total else None
    return {
        "investigations": rows,
        "modules": current_store.investigation_modules(**filters),
        "total": total,
        "hasMore": next_offset is not None,
        "nextOffset": next_offset,
    }


@router.get("/investigations/{session_id}")
def get_investigation(session_id: str):
    current_store, _ = _runtime()
    row = current_store.get_investigation(session_id)
    if row is None:
        raise HTTPException(status_code=404, detail="investigation not found")
    return {"investigation": row}

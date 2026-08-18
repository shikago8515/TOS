from __future__ import annotations

import re
from typing import Any, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Path, Query, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from modules.run_observer_bridge.client import RunObserverBridgeClient
from modules.run_observer_bridge.knowledge_dto import (
    adapt_knowledge_detail,
    adapt_knowledge_list,
    adapt_knowledge_search,
    adapt_knowledge_transition,
)
from utils.request_identity import (
    DataScope,
    RequestIdentity,
    require_admin_data_scope,
    resolve_request_identity,
)


ScopeKind = Literal["tenant", "owner", "instance"]
KnowledgeStatus = Literal["candidate", "reviewed", "active", "rejected", "stale", "superseded"]
SafeItemId = str
_SAFE_REFERENCE = re.compile(r"^[A-Za-z0-9_.:@-]+$")
_PLATFORM_ADMIN_ROLE = "PLATFORM_ADMIN"


class StrictRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")


class KnowledgeSearchRequest(StrictRequest):
    sourceSystem: str = Field(default="", max_length=64)
    environment: str = Field(default="", max_length=32)
    scopeKind: ScopeKind = "tenant"
    scopeId: str = Field(default="", max_length=128)
    fingerprint: str = Field(default="", pattern=r"^$|^[a-fA-F0-9]{64}$")
    component: str = Field(default="", max_length=128)
    incidentKind: str = Field(default="", max_length=128)
    sourceVersion: str = Field(default="", max_length=64)
    limit: int = Field(default=10, ge=1, le=50)

    @model_validator(mode="after")
    def require_search_key(self) -> "KnowledgeSearchRequest":
        if not self.fingerprint and not (self.component.strip() and self.incidentKind.strip()):
            raise ValueError("fingerprint or component and incidentKind are required")
        return self


class ReasonRequest(StrictRequest):
    reason: str = Field(min_length=1, max_length=1000)

    @field_validator("reason")
    @classmethod
    def normalize_reason(cls, value: str) -> str:
        normalized = " ".join(value.strip().split())
        if not normalized:
            raise ValueError("reason is required")
        return normalized


class KnowledgeReviewRequest(ReasonRequest):
    decision: Literal["approve", "reject"]


class KnowledgeVerificationRequest(ReasonRequest):
    result: Literal["passed", "failed"]
    runReference: str = Field(default="", max_length=128)

    @field_validator("runReference")
    @classmethod
    def validate_run_reference(cls, value: str) -> str:
        normalized = value.strip()
        if normalized and not _SAFE_REFERENCE.fullmatch(normalized):
            raise ValueError("runReference contains unsupported characters")
        return normalized

    @model_validator(mode="after")
    def passed_requires_run_reference(self) -> "KnowledgeVerificationRequest":
        if self.result == "passed" and not self.runReference:
            raise ValueError("passed verification requires runReference")
        return self


class KnowledgeInvalidateRequest(ReasonRequest):
    targetStatus: Literal["stale", "superseded"]
    supersededByItemId: str = Field(default="", max_length=128)

    @model_validator(mode="after")
    def validate_replacement(self) -> "KnowledgeInvalidateRequest":
        replacement = self.supersededByItemId.strip()
        if replacement and not _SAFE_REFERENCE.fullmatch(replacement):
            raise ValueError("supersededByItemId contains unsupported characters")
        if self.targetStatus == "superseded" and not replacement:
            raise ValueError("supersededByItemId is required")
        if self.targetStatus == "stale" and replacement:
            raise ValueError("supersededByItemId is only valid for superseded knowledge")
        self.supersededByItemId = replacement
        return self


def build_knowledge_admin_router(client: RunObserverBridgeClient) -> APIRouter:
    router = APIRouter(prefix="/admin/run-observer/knowledge", tags=["Run Observer Knowledge"])

    @router.get("")
    async def list_knowledge(
        sourceSystem: str = Query("", max_length=64),
        environment: str = Query("", max_length=32),
        scopeKind: ScopeKind = Query("tenant"),
        scopeId: str = Query("", max_length=128),
        page: int = Query(1, ge=1),
        pageSize: int = Query(20, ge=1, le=100),
        status: KnowledgeStatus | None = Query(None),
        fingerprint: str = Query("", pattern=r"^$|^[a-fA-F0-9]{64}$"),
        component: str = Query("", max_length=128),
        incidentKind: str = Query("", max_length=128),
        sourceVersion: str = Query("", max_length=64),
        scope: DataScope = Depends(require_knowledge_admin_data_scope),
    ) -> dict[str, Any]:
        trusted_scope = _resolve_scope(
            client, scope, sourceSystem, environment, scopeKind, scopeId
        )
        payload = await client.list_knowledge({
            **trusted_scope,
            "page": page,
            "pageSize": pageSize,
            "status": status,
            "fingerprint": fingerprint,
            "component": component,
            "incidentKind": incidentKind,
            "sourceVersion": sourceVersion,
        })
        response = adapt_knowledge_list(payload, page=page, page_size=pageSize)
        _require_matching_scope_items(response["items"], trusted_scope)
        return response

    @router.post("/search")
    async def search_knowledge(
        request: KnowledgeSearchRequest,
        scope: DataScope = Depends(require_knowledge_admin_data_scope),
    ) -> dict[str, Any]:
        trusted_scope = _resolve_scope(
            client,
            scope,
            request.sourceSystem,
            request.environment,
            request.scopeKind,
            request.scopeId,
        )
        payload = await client.search_knowledge({
            "scope": trusted_scope,
            "fingerprint": request.fingerprint,
            "component": request.component.strip(),
            "incidentKind": request.incidentKind.strip(),
            "sourceVersion": request.sourceVersion.strip(),
            "limit": request.limit,
        })
        response = adapt_knowledge_search(payload)
        _require_matching_scope_items(response["items"], trusted_scope)
        return response

    @router.get("/{item_id}")
    async def get_knowledge(
        item_id: str = Path(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_.:@-]+$"),
        sourceSystem: str = Query("", max_length=64),
        environment: str = Query("", max_length=32),
        scopeKind: ScopeKind = Query("tenant"),
        scopeId: str = Query("", max_length=128),
        scope: DataScope = Depends(require_knowledge_admin_data_scope),
    ) -> dict[str, Any]:
        trusted_scope = _resolve_scope(
            client, scope, sourceSystem, environment, scopeKind, scopeId
        )
        payload = await client.get_knowledge(trusted_scope, item_id)
        detail = adapt_knowledge_detail(payload)
        _require_matching_item(detail["item"], trusted_scope, item_id)
        return detail

    @router.post("/{item_id}/review")
    async def review_knowledge(
        request: KnowledgeReviewRequest,
        item_id: str = Path(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_.:@-]+$"),
        sourceSystem: str = Query("", max_length=64),
        environment: str = Query("", max_length=32),
        scopeKind: ScopeKind = Query("tenant"),
        scopeId: str = Query("", max_length=128),
        if_match: str | None = Header(None, alias="If-Match"),
        scope: DataScope = Depends(require_knowledge_admin_data_scope),
    ) -> dict[str, Any]:
        trusted_scope = _resolve_scope(client, scope, sourceSystem, environment, scopeKind, scopeId)
        payload = await client.review_knowledge(trusted_scope, item_id, {
            "expectedRevision": _read_revision(if_match),
            "actor": _actor(scope),
            "reason": request.reason,
            "decision": request.decision,
        })
        return _adapt_checked_transition(payload, trusted_scope, item_id)

    @router.post("/{item_id}/verify")
    async def verify_knowledge(
        request: KnowledgeVerificationRequest,
        item_id: str = Path(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_.:@-]+$"),
        sourceSystem: str = Query("", max_length=64),
        environment: str = Query("", max_length=32),
        scopeKind: ScopeKind = Query("tenant"),
        scopeId: str = Query("", max_length=128),
        if_match: str | None = Header(None, alias="If-Match"),
        scope: DataScope = Depends(require_knowledge_admin_data_scope),
    ) -> dict[str, Any]:
        trusted_scope = _resolve_scope(client, scope, sourceSystem, environment, scopeKind, scopeId)
        evidence = []
        if request.runReference:
            evidence.append({
                "evidenceType": "verification",
                "referenceId": request.runReference,
                "claim": "The referenced run was used for controlled verification.",
            })
        payload = await client.verify_knowledge(trusted_scope, item_id, {
            "expectedRevision": _read_revision(if_match),
            "actor": _actor(scope),
            "reason": request.reason,
            "result": request.result,
            "evidence": evidence,
        })
        return _adapt_checked_transition(payload, trusted_scope, item_id)

    @router.post("/{item_id}/promote")
    async def promote_knowledge(
        request: ReasonRequest,
        item_id: str = Path(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_.:@-]+$"),
        sourceSystem: str = Query("", max_length=64),
        environment: str = Query("", max_length=32),
        scopeKind: ScopeKind = Query("tenant"),
        scopeId: str = Query("", max_length=128),
        if_match: str | None = Header(None, alias="If-Match"),
        scope: DataScope = Depends(require_knowledge_admin_data_scope),
    ) -> dict[str, Any]:
        trusted_scope = _resolve_scope(client, scope, sourceSystem, environment, scopeKind, scopeId)
        payload = await client.promote_knowledge(trusted_scope, item_id, {
            "expectedRevision": _read_revision(if_match),
            "actor": _actor(scope),
            "reason": request.reason,
        })
        return _adapt_checked_transition(payload, trusted_scope, item_id)

    @router.post("/{item_id}/invalidate")
    async def invalidate_knowledge(
        request: KnowledgeInvalidateRequest,
        item_id: str = Path(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_.:@-]+$"),
        sourceSystem: str = Query("", max_length=64),
        environment: str = Query("", max_length=32),
        scopeKind: ScopeKind = Query("tenant"),
        scopeId: str = Query("", max_length=128),
        if_match: str | None = Header(None, alias="If-Match"),
        scope: DataScope = Depends(require_knowledge_admin_data_scope),
    ) -> dict[str, Any]:
        trusted_scope = _resolve_scope(client, scope, sourceSystem, environment, scopeKind, scopeId)
        payload = await client.invalidate_knowledge(trusted_scope, item_id, {
            "expectedRevision": _read_revision(if_match),
            "actor": _actor(scope),
            "reason": request.reason,
            "targetStatus": request.targetStatus,
            "supersededByItemId": request.supersededByItemId or None,
        })
        return _adapt_checked_transition(payload, trusted_scope, item_id)

    return router


def require_knowledge_admin_data_scope(
    request: Request,
    admin_scope: DataScope = Depends(require_admin_data_scope),
) -> DataScope:
    """Only platform administrators retain global knowledge visibility."""

    if admin_scope.is_legacy_all or not admin_scope.is_global:
        return admin_scope
    identity = getattr(request.state, "tos_identity", None)
    if not isinstance(identity, RequestIdentity):
        identity = resolve_request_identity(request)
    if identity.is_trusted and _PLATFORM_ADMIN_ROLE in identity.roles:
        return admin_scope
    return DataScope(
        tenant_id=admin_scope.tenant_id,
        user_id=admin_scope.user_id,
        username=admin_scope.username,
        permissions=admin_scope.permissions,
        visibility="tenant",
    )


def _resolve_scope(
    client: RunObserverBridgeClient,
    data_scope: DataScope,
    requested_source: str,
    requested_environment: str,
    requested_scope_kind: ScopeKind,
    requested_scope_id: str,
) -> dict[str, str]:
    if data_scope.is_global or data_scope.is_legacy_all:
        scope_id = requested_scope_id.strip() or (data_scope.tenant_id or "")
        if not scope_id:
            raise HTTPException(status_code=400, detail="请选择知识所属范围。")
        source_system = requested_source.strip() or client.source_system
        environment = requested_environment.strip() or client.environment
        if not all(
            _SAFE_REFERENCE.fullmatch(value)
            for value in (source_system, environment, scope_id)
        ):
            raise HTTPException(status_code=400, detail="知识范围标识无效。")
        return {
            "sourceSystem": source_system,
            "environment": environment,
            "scopeKind": requested_scope_kind,
            "scopeId": scope_id,
        }
    if not data_scope.tenant_id:
        raise HTTPException(status_code=403, detail="当前管理员缺少租户数据范围。")
    # 租户管理员的来源、环境和范围均来自可信服务端上下文，忽略客户端覆盖值。
    return {
        "sourceSystem": client.source_system,
        "environment": client.environment,
        "scopeKind": "tenant",
        "scopeId": data_scope.tenant_id,
    }


def _read_revision(if_match: str | None) -> int:
    if not if_match:
        raise HTTPException(status_code=428, detail="请刷新知识详情后再操作。")
    candidate = if_match.strip()
    if candidate.startswith("W/"):
        candidate = candidate[2:].strip()
    if len(candidate) >= 2 and candidate[0] == '"' and candidate[-1] == '"':
        candidate = candidate[1:-1]
    if not candidate.isdigit() or int(candidate) < 1:
        raise HTTPException(status_code=400, detail="知识版本标识无效。")
    return int(candidate)


def _actor(scope: DataScope) -> str:
    for value in (scope.user_id, scope.username):
        actor = (value or "").strip()[:128]
        if actor and _SAFE_REFERENCE.fullmatch(actor):
            return actor
    return "administrator"


def _adapt_checked_transition(
    payload: dict[str, Any], trusted_scope: dict[str, str], item_id: str
) -> dict[str, Any]:
    response = adapt_knowledge_transition(payload)
    _require_matching_item(response["item"], trusted_scope, item_id)
    return response


def _require_matching_item(
    item: dict[str, Any], trusted_scope: dict[str, str], item_id: str
) -> None:
    if item.get("itemId") != item_id:
        raise HTTPException(status_code=503, detail="故障知识服务返回了不一致的数据。")
    _require_matching_scope(item, trusted_scope)


def _require_matching_scope_items(
    items: list[dict[str, Any]], trusted_scope: dict[str, str]
) -> None:
    for item in items:
        _require_matching_scope(item, trusted_scope)


def _require_matching_scope(
    item: dict[str, Any], trusted_scope: dict[str, str]
) -> None:
    if (
        item.get("sourceSystem") != trusted_scope["sourceSystem"]
        or item.get("environment") != trusted_scope["environment"]
        or item.get("scopeKind") != trusted_scope["scopeKind"]
        or item.get("scopeId") != trusted_scope["scopeId"]
    ):
        raise HTTPException(status_code=503, detail="故障知识服务返回了不一致的数据。")

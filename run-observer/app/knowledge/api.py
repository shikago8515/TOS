from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, Query
from fastapi.concurrency import run_in_threadpool

from ..config import Settings
from ..security import authorization_header, require_token
from .contracts import (
    CandidateCreate,
    InvalidateAction,
    KnowledgeListQuery,
    KnowledgeScope,
    KnowledgeSearch,
    KnowledgeStatus,
    ReviewAction,
    RevisionAction,
    ScopeKind,
    VerificationAction,
)
from .errors import (
    InvalidKnowledgeTransition,
    KnowledgeConflict,
    KnowledgeNotFound,
    RevisionConflict,
)
from .service import KnowledgeService


SafePathId = Annotated[
    str,
    Path(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_.:@-]+$"),
]


def build_knowledge_router(settings: Settings, service: KnowledgeService) -> APIRouter:
    router = APIRouter(prefix="/internal/v1/knowledge", tags=["controlled-knowledge"])

    def require_internal(authorization: str | None = Depends(authorization_header)) -> None:
        require_token(settings.internal_token, authorization)

    protected = [Depends(require_internal)]

    @router.post("/candidates", dependencies=protected)
    async def create_candidate(payload: CandidateCreate) -> dict[str, object]:
        try:
            return await run_in_threadpool(service.create_candidate, payload)
        except KnowledgeConflict as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @router.get("", dependencies=protected)
    async def list_knowledge(
        source_system: str = Query(..., alias="sourceSystem", min_length=1, max_length=64),
        environment: str = Query(..., min_length=1, max_length=32),
        scope_kind: ScopeKind = Query(..., alias="scopeKind"),
        scope_id: str = Query(..., alias="scopeId", min_length=1, max_length=128),
        page: int = Query(1, ge=1),
        page_size: int = Query(20, alias="pageSize", ge=1, le=100),
        status_filter: KnowledgeStatus | None = Query(None, alias="status"),
        fingerprint: str = Query("", pattern=r"^$|^[a-fA-F0-9]{64}$"),
        component: str = Query("", max_length=128),
        incident_kind: str = Query("", alias="incidentKind", max_length=128),
        source_version: str = Query("", alias="sourceVersion", max_length=64),
    ) -> dict[str, object]:
        query = KnowledgeListQuery(
            scope=_scope(source_system, environment, scope_kind, scope_id),
            page=page,
            pageSize=page_size,
            status=status_filter,
            fingerprint=fingerprint,
            component=component,
            incidentKind=incident_kind,
            sourceVersion=source_version,
        )
        return await run_in_threadpool(service.list_items, query)

    @router.post("/search", dependencies=protected)
    async def search_knowledge(payload: KnowledgeSearch) -> dict[str, object]:
        return await run_in_threadpool(service.search, payload)

    @router.get(
        "/{source_system}/{environment}/{scope_kind}/{scope_id}/{item_id}",
        dependencies=protected,
    )
    async def get_knowledge(
        source_system: str,
        environment: str,
        scope_kind: ScopeKind,
        scope_id: SafePathId,
        item_id: SafePathId,
    ) -> dict[str, object]:
        detail = await run_in_threadpool(
            service.get_detail,
            _scope(source_system, environment, scope_kind, scope_id),
            item_id,
        )
        if not detail:
            raise HTTPException(status_code=404, detail="Knowledge item not found")
        return detail

    @router.post(
        "/{source_system}/{environment}/{scope_kind}/{scope_id}/{item_id}/review",
        dependencies=protected,
    )
    async def review_knowledge(
        payload: ReviewAction,
        source_system: str,
        environment: str,
        scope_kind: ScopeKind,
        scope_id: SafePathId,
        item_id: SafePathId,
    ) -> dict[str, object]:
        return await _run_transition(
            service.review,
            _scope(source_system, environment, scope_kind, scope_id),
            item_id,
            payload,
        )

    @router.post(
        "/{source_system}/{environment}/{scope_kind}/{scope_id}/{item_id}/verify",
        dependencies=protected,
    )
    async def verify_knowledge(
        payload: VerificationAction,
        source_system: str,
        environment: str,
        scope_kind: ScopeKind,
        scope_id: SafePathId,
        item_id: SafePathId,
    ) -> dict[str, object]:
        return await _run_transition(
            service.verify,
            _scope(source_system, environment, scope_kind, scope_id),
            item_id,
            payload,
        )

    @router.post(
        "/{source_system}/{environment}/{scope_kind}/{scope_id}/{item_id}/promote",
        dependencies=protected,
    )
    async def promote_knowledge(
        payload: RevisionAction,
        source_system: str,
        environment: str,
        scope_kind: ScopeKind,
        scope_id: SafePathId,
        item_id: SafePathId,
    ) -> dict[str, object]:
        return await _run_transition(
            service.promote,
            _scope(source_system, environment, scope_kind, scope_id),
            item_id,
            payload,
        )

    @router.post(
        "/{source_system}/{environment}/{scope_kind}/{scope_id}/{item_id}/invalidate",
        dependencies=protected,
    )
    async def invalidate_knowledge(
        payload: InvalidateAction,
        source_system: str,
        environment: str,
        scope_kind: ScopeKind,
        scope_id: SafePathId,
        item_id: SafePathId,
    ) -> dict[str, object]:
        return await _run_transition(
            service.invalidate,
            _scope(source_system, environment, scope_kind, scope_id),
            item_id,
            payload,
        )

    return router


def _scope(
    source_system: str,
    environment: str,
    scope_kind: ScopeKind,
    scope_id: str,
) -> KnowledgeScope:
    return KnowledgeScope(
        sourceSystem=source_system,
        environment=environment,
        scopeKind=scope_kind,
        scopeId=scope_id,
    )


async def _run_transition(operation: object, *args: object) -> dict[str, object]:
    try:
        item = await run_in_threadpool(operation, *args)  # type: ignore[arg-type]
        return {"ok": True, "item": item}
    except KnowledgeNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except (RevisionConflict, InvalidKnowledgeTransition, KnowledgeConflict) as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc

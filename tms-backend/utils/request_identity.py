# -*- coding: utf-8 -*-
"""FastAPI 请求的可信身份上下文。"""

from __future__ import annotations

import hmac
import os
from collections.abc import Awaitable, Callable
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from fastapi import HTTPException, status
from starlette.requests import Request
from starlette.responses import Response


IDENTITY_MODE_ENV = "TOS_FASTAPI_IDENTITY_MODE"
PROXY_SECRET_ENV = "TOS_FASTAPI_PROXY_SECRET"
PROXY_SECRET_HEADER = "X-TOS-Proxy-Secret"
LOCAL_RUN_MONITOR_PROXY_SECRET_ENV = (
    "TOS_FASTAPI_LOCAL_RUN_MONITOR_PROXY_SECRET"
)
LOCAL_RUN_MONITOR_PATH_PREFIX = "/api/admin/run-observer/monitor"
MAX_USERNAME_LENGTH = 64
MAX_ROLE_CODE_LENGTH = 64
MAX_PERMISSION_CODE_LENGTH = 96
MAX_WORKSPACE_CODE_LENGTH = 64
MAX_ROLE_COUNT = 32
MAX_PERMISSION_COUNT = 64
MAX_WORKSPACE_COUNT = 32
LEGACY_UNSCOPED_DATA_PERMISSION = "iam.user.manage"
RUN_MONITOR_VIEW_PERMISSION = "run.monitor.view"
RUN_MONITOR_EVIDENCE_PERMISSION = "run.monitor.evidence.read"

IdentitySource = Literal["legacy_local", "trusted_proxy", "untrusted_proxy"]
ScopeVisibility = Literal["legacy_all", "global", "shared", "tenant", "owner"]


@dataclass(frozen=True, slots=True)
class RequestIdentity:
    """一次请求中不可变的调用方身份；ID 始终是规范 UUID 文本。"""

    user_id: str | None
    tenant_id: str | None
    username: str | None
    roles: tuple[str, ...]
    permissions: tuple[str, ...]
    source: IdentitySource
    workspace_codes: tuple[str, ...] = ()

    @property
    def is_trusted(self) -> bool:
        return self.source == "trusted_proxy"

    @property
    def is_legacy_local(self) -> bool:
        return self.source == "legacy_local"


@dataclass(frozen=True, slots=True)
class DataScope:
    """传入数据层的不可变访问范围，不携带 HTTP Request。"""

    tenant_id: str | None
    user_id: str | None
    username: str
    permissions: tuple[str, ...]
    visibility: ScopeVisibility

    @property
    def is_legacy_all(self) -> bool:
        return self.visibility == "legacy_all"

    @property
    def is_global(self) -> bool:
        return self.visibility == "global"

    @property
    def is_shared(self) -> bool:
        return self.visibility == "shared"

    def for_owner_data(self) -> "DataScope":
        """把同一可信身份收窄为本人数据范围。"""

        if self.is_legacy_all:
            return self
        return DataScope(
            tenant_id=self.tenant_id,
            user_id=self.user_id,
            username=self.username,
            permissions=self.permissions,
            visibility="owner",
        )


LEGACY_LOCAL_IDENTITY = RequestIdentity(
    user_id=None,
    tenant_id=None,
    username="legacy-local",
    roles=(),
    permissions=(),
    source="legacy_local",
)

UNTRUSTED_PROXY_IDENTITY = RequestIdentity(
    user_id=None,
    tenant_id=None,
    username=None,
    roles=(),
    permissions=(),
    source="untrusted_proxy",
)

LEGACY_LOCAL_DATA_SCOPE = DataScope(
    tenant_id=None,
    user_id=None,
    username="legacy-local",
    permissions=(),
    visibility="legacy_all",
)


_CURRENT_REQUEST_DATA_SCOPE: ContextVar[DataScope | None] = ContextVar(
    "tos_current_request_data_scope",
    default=None,
)


def can_access_legacy_unscoped_data(scope: DataScope | None) -> bool:
    """仅允许平台管理员兼容读取身份接入前留下的无归属业务数据。"""

    return bool(
        scope
        and LEGACY_UNSCOPED_DATA_PERMISSION in scope.permissions
    )


def current_request_data_scope() -> DataScope | None:
    """返回当前 HTTP 请求可信的数据范围；后台线程默认没有隐式身份。"""

    return _CURRENT_REQUEST_DATA_SCOPE.get()


def _optional_portal_data_scope(identity: RequestIdentity) -> DataScope | None:
    if identity.is_legacy_local:
        return LEGACY_LOCAL_DATA_SCOPE
    if (
        not identity.is_trusted
        or "tos.portal.use" not in identity.permissions
        or not identity.tenant_id
        or not identity.user_id
        or not identity.username
    ):
        return None
    return DataScope(
        tenant_id=identity.tenant_id,
        user_id=identity.user_id,
        username=identity.username,
        permissions=identity.permissions,
        visibility="tenant",
    )


def _canonical_uuid(raw_value: str | None) -> str | None:
    if raw_value is None:
        return None
    candidate = raw_value.strip()
    if not candidate:
        return None
    try:
        parsed = UUID(candidate)
    except (ValueError, AttributeError):
        return None
    canonical = str(parsed)
    if candidate.lower() != canonical:
        return None
    return canonical


def _deduplicate_csv(
    raw_value: str | None,
    *,
    maximum_item_length: int,
    maximum_item_count: int,
) -> tuple[str, ...] | None:
    if raw_value is None or not raw_value:
        return ()
    if len(raw_value) > maximum_item_count * (maximum_item_length + 1):
        return None

    unique_values: list[str] = []
    seen: set[str] = set()
    item_count = 0
    for raw_item in raw_value.split(","):
        item = raw_item.strip()
        if not item:
            continue
        item_count += 1
        if item_count > maximum_item_count or len(item) > maximum_item_length:
            return None
        if item in seen:
            continue
        seen.add(item)
        unique_values.append(item)
    return tuple(unique_values)


def build_request_identity(
    request: Request,
    *,
    identity_mode: str,
    expected_proxy_secret: str | None,
) -> RequestIdentity:
    """按显式运行模式构造身份，任何 server 校验失败都只返回空的不可信上下文。"""

    normalized_mode = identity_mode.strip().lower()
    if normalized_mode == "local":
        # 本机旧接口保持兼容，但绝不采用调用方伪造的远端身份头。
        return LEGACY_LOCAL_IDENTITY
    if normalized_mode != "server" or not expected_proxy_secret:
        return UNTRUSTED_PROXY_IDENTITY

    supplied_proxy_secret = request.headers.get(PROXY_SECRET_HEADER)
    if not supplied_proxy_secret or not hmac.compare_digest(
        supplied_proxy_secret.encode("utf-8"),
        expected_proxy_secret.encode("utf-8"),
    ):
        return UNTRUSTED_PROXY_IDENTITY

    user_id = _canonical_uuid(request.headers.get("X-TOS-User-Id"))
    tenant_id = _canonical_uuid(request.headers.get("X-TOS-Tenant-Id"))
    raw_username = request.headers.get("X-TOS-Username") or ""
    username = raw_username.strip()
    roles = _deduplicate_csv(
        request.headers.get("X-TOS-Roles"),
        maximum_item_length=MAX_ROLE_CODE_LENGTH,
        maximum_item_count=MAX_ROLE_COUNT,
    )
    permissions = _deduplicate_csv(
        request.headers.get("X-TOS-Permissions"),
        maximum_item_length=MAX_PERMISSION_CODE_LENGTH,
        maximum_item_count=MAX_PERMISSION_COUNT,
    )
    workspace_codes = _deduplicate_csv(
        request.headers.get("X-TOS-Workspace-Codes"),
        maximum_item_length=MAX_WORKSPACE_CODE_LENGTH,
        maximum_item_count=MAX_WORKSPACE_COUNT,
    )
    if (
        user_id is None
        or tenant_id is None
        or not username
        or len(raw_username) > MAX_USERNAME_LENGTH
        or roles is None
        or permissions is None
        or workspace_codes is None
    ):
        return UNTRUSTED_PROXY_IDENTITY

    return RequestIdentity(
        user_id=user_id,
        tenant_id=tenant_id,
        username=username,
        roles=roles,
        permissions=permissions,
        source="trusted_proxy",
        workspace_codes=tuple(dict.fromkeys(code.lower() for code in workspace_codes)),
    )


def resolve_request_identity(request: Request) -> RequestIdentity:
    """从进程环境解析当前请求身份；生产部署必须显式使用 server 模式。"""

    identity_mode = os.environ.get(IDENTITY_MODE_ENV, "local")
    normalized_mode = identity_mode.strip().lower()
    local_monitor_secret = os.environ.get(
        LOCAL_RUN_MONITOR_PROXY_SECRET_ENV
    )
    if (
        normalized_mode == "local"
        and local_monitor_secret
        and _is_local_run_monitor_gateway_request(request)
    ):
        # 仅本地 Web 的 Run Monitor 路径采用可信中继身份；其他本机接口
        # 继续保持 legacy-local，不改变现有自动化运行与历史写入行为。
        return build_request_identity(
            request,
            identity_mode="server",
            expected_proxy_secret=local_monitor_secret,
        )
    return build_request_identity(
        request,
        identity_mode=identity_mode,
        expected_proxy_secret=os.environ.get(PROXY_SECRET_ENV),
    )


def _is_local_run_monitor_gateway_request(request: Request) -> bool:
    path = str(request.scope.get("path") or "")
    return (
        path == LOCAL_RUN_MONITOR_PATH_PREFIX
        or path.startswith(f"{LOCAL_RUN_MONITOR_PATH_PREFIX}/")
    )


def require_portal_data_scope(request: Request) -> DataScope:
    """返回业务数据范围；生产身份或权限不完整时立即拒绝。"""

    identity = getattr(request.state, "tos_identity", None)
    if not isinstance(identity, RequestIdentity):
        identity = resolve_request_identity(request)

    if identity.is_legacy_local:
        return LEGACY_LOCAL_DATA_SCOPE
    if not identity.is_trusted:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="请先登录 TOS。",
        )
    if "tos.portal.use" not in identity.permissions:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="当前账号无权访问 TOS 业务数据。",
        )
    if not identity.tenant_id or not identity.user_id or not identity.username:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="登录身份不完整，请重新登录。",
        )
    return DataScope(
        tenant_id=identity.tenant_id,
        user_id=identity.user_id,
        username=identity.username,
        permissions=identity.permissions,
        visibility="tenant",
    )


def require_workspace_data_scope(request: Request, workspace_code: str) -> DataScope:
    """校验工作区使用权，并返回该工作区内全员共享的数据范围。"""

    scope = require_portal_data_scope(request)
    if scope.is_legacy_all:
        return scope

    identity = getattr(request.state, "tos_identity", None)
    if not isinstance(identity, RequestIdentity):
        identity = resolve_request_identity(request)
    required_code = str(workspace_code or "").strip().lower()
    is_platform_admin = LEGACY_UNSCOPED_DATA_PERMISSION in scope.permissions
    if (
        not required_code
        or (
            required_code not in identity.workspace_codes
            and not is_platform_admin
        )
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"当前账号未开通 {required_code or '指定'} 工作区。",
        )
    return DataScope(
        tenant_id=scope.tenant_id,
        user_id=scope.user_id,
        username=scope.username,
        permissions=scope.permissions,
        visibility="shared",
    )


def require_admin_data_scope(request: Request) -> DataScope:
    """返回管理员全局数据范围；生产环境必须具有账号管理权限。"""

    identity = getattr(request.state, "tos_identity", None)
    if not isinstance(identity, RequestIdentity):
        identity = resolve_request_identity(request)

    if identity.is_legacy_local:
        return LEGACY_LOCAL_DATA_SCOPE
    if not identity.is_trusted:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="请先登录 TOS。",
        )
    if "iam.user.manage" not in identity.permissions:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="当前账号无权管理下载中心。",
        )
    if not identity.tenant_id or not identity.user_id or not identity.username:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="登录身份不完整，请重新登录。",
        )
    return DataScope(
        tenant_id=identity.tenant_id,
        user_id=identity.user_id,
        username=identity.username,
        permissions=identity.permissions,
        visibility="global",
    )


def require_run_monitor_data_scope(request: Request) -> DataScope:
    """返回智能监控只读范围；租户观察员不能越权读取其他租户。"""

    return _require_scoped_permission(
        request,
        permission=RUN_MONITOR_VIEW_PERMISSION,
        forbidden_detail="当前账号无权查看 AI 智能监控。",
    )


def require_run_evidence_data_scope(request: Request) -> DataScope:
    """返回本机日志取证范围；此能力与普通监控查看权限分离。"""

    return _require_scoped_permission(
        request,
        permission=RUN_MONITOR_EVIDENCE_PERMISSION,
        forbidden_detail="当前账号无权请求用户本机日志证据。",
    )


def _require_scoped_permission(
    request: Request,
    *,
    permission: str,
    forbidden_detail: str,
) -> DataScope:
    identity = getattr(request.state, "tos_identity", None)
    if not isinstance(identity, RequestIdentity):
        identity = resolve_request_identity(request)
    if identity.is_legacy_local:
        return LEGACY_LOCAL_DATA_SCOPE
    if not identity.is_trusted:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="请先登录 TOS。",
        )
    if permission not in identity.permissions:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=forbidden_detail,
        )
    if not identity.tenant_id or not identity.user_id or not identity.username:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="登录身份不完整，请重新登录。",
        )
    return DataScope(
        tenant_id=identity.tenant_id,
        user_id=identity.user_id,
        username=identity.username,
        permissions=identity.permissions,
        visibility=(
            "global"
            if LEGACY_UNSCOPED_DATA_PERMISSION in identity.permissions
            else "tenant"
        ),
    )


async def request_identity_middleware(
    request: Request,
    call_next: Callable[[Request], Awaitable[Response]],
) -> Response:
    """只注入身份上下文；由逐步迁移的业务端点决定何时强制授权。"""

    identity = resolve_request_identity(request)
    identity_mode = os.environ.get(IDENTITY_MODE_ENV, "local").strip().lower()
    local_monitor_gateway_enabled = bool(
        identity_mode == "local"
        and os.environ.get(LOCAL_RUN_MONITOR_PROXY_SECRET_ENV)
        and _is_local_run_monitor_gateway_request(request)
    )
    if local_monitor_gateway_enabled and not identity.is_trusted:
        # 已启用专用中继时，禁止浏览器绕过 5174 直接调用 8000 的监控接口。
        return Response(
            content='{"detail":"请通过已登录的本地 Web 页面访问 AI 智能监控。"}',
            status_code=status.HTTP_401_UNAUTHORIZED,
            media_type="application/json",
            headers={"Cache-Control": "no-store"},
        )
    request.state.tos_identity = identity
    scope_token = _CURRENT_REQUEST_DATA_SCOPE.set(
        _optional_portal_data_scope(identity)
    )
    try:
        return await call_next(request)
    finally:
        _CURRENT_REQUEST_DATA_SCOPE.reset(scope_token)

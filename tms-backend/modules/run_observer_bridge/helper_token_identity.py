from __future__ import annotations

import os
import re
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any
from urllib.parse import urlsplit, urlunsplit
from uuid import UUID

import httpx
from fastapi import HTTPException, Request, status

from utils.request_identity import DataScope


HELPER_INTROSPECTION_SECRET_ENV = "TOS_IDENTITY_HELPER_INTROSPECTION_SECRET"
IDENTITY_INTERNAL_URL_ENV = "TOS_IDENTITY_INTERNAL_URL"
HELPER_INTROSPECTION_HEADER = "X-TOS-Helper-Introspection-Secret"
HELPER_POLL_SCOPE = "run.monitor.helper.poll"
HELPER_EVIDENCE_SUBMIT_SCOPE = "run.monitor.evidence.submit"
_INTROSPECTION_PATH = "/api/v1/internal/helper-tokens/introspect"
_HELPER_AUTHORIZATION = re.compile(r"^Helper ([A-Za-z0-9._~-]{16,2048})$")
_SAFE_SCOPE = re.compile(r"^[a-z][a-z0-9._:-]{0,95}$")
_MAX_RESPONSE_BYTES = 64 * 1024


@dataclass(frozen=True, slots=True)
class HelperIdentity:
    """由 Identity 内网校验返回的不可伪造设备主体。"""

    tenant_id: str
    user_id: str
    username: str
    binding_id: str
    device_id: str
    scopes: tuple[str, ...]
    expires_at: datetime

    def require_scope(self, required_scope: str) -> None:
        if required_scope not in self.scopes:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="当前小助手凭证缺少所需权限。",
            )

    def to_data_scope(self) -> DataScope:
        return DataScope(
            tenant_id=self.tenant_id,
            user_id=self.user_id,
            username=self.username,
            permissions=self.scopes,
            visibility="owner",
        )


async def require_helper_identity(request: Request) -> HelperIdentity:
    """只接受专用 ``Authorization: Helper``，浏览器 Bearer/Cookie 不可替代。"""

    authorization = request.headers.get("Authorization") or ""
    match = _HELPER_AUTHORIZATION.fullmatch(authorization.strip())
    if not match:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="请提供有效的小助手设备凭证。",
            headers={"WWW-Authenticate": "Helper"},
        )
    return await introspect_helper_token(match.group(1))


async def introspect_helper_token(token: str) -> HelperIdentity:
    base_url = _identity_internal_base_url()
    secret = os.getenv(HELPER_INTROSPECTION_SECRET_ENV, "").strip()
    if len(secret) < 32:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="小助手身份校验尚未安全配置。",
        )

    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(5.0, connect=2.0),
            trust_env=False,
        ) as client:
            response = await client.post(
                f"{base_url}{_INTROSPECTION_PATH}",
                headers={
                    HELPER_INTROSPECTION_HEADER: secret,
                    "Accept": "application/json",
                    "Content-Type": "application/json",
                },
                json={"token": token},
            )
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="小助手身份服务暂时不可用。",
        ) from exc

    if response.status_code >= 500:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="小助手身份服务暂时不可用。",
        )
    if response.status_code != 200:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="小助手设备凭证无效。",
            headers={"WWW-Authenticate": "Helper"},
        )
    if len(response.content) > _MAX_RESPONSE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="小助手身份服务返回了无效响应。",
        )
    try:
        payload = response.json()
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="小助手身份服务返回了无效响应。",
        ) from exc
    return _parse_active_identity(payload)


def _identity_internal_base_url() -> str:
    raw_value = os.getenv(IDENTITY_INTERNAL_URL_ENV, "").strip().rstrip("/")
    try:
        parsed = urlsplit(raw_value)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="小助手身份校验尚未配置。",
        ) from exc
    if (
        parsed.scheme not in {"http", "https"}
        or not parsed.netloc
        or parsed.username
        or parsed.password
        or parsed.query
        or parsed.fragment
    ):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="小助手身份校验尚未配置。",
        )
    return urlunsplit((parsed.scheme, parsed.netloc, parsed.path.rstrip("/"), "", ""))


def _parse_active_identity(value: Any) -> HelperIdentity:
    if not isinstance(value, dict) or value.get("active") is not True:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="小助手设备凭证已失效或被撤销。",
            headers={"WWW-Authenticate": "Helper"},
        )
    tenant_id = _canonical_uuid(value.get("tenantId"))
    user_id = _canonical_uuid(value.get("userId"))
    binding_id = _canonical_uuid(value.get("bindingId"))
    device_id = _canonical_uuid(value.get("deviceId"))
    username = value.get("username") if isinstance(value.get("username"), str) else ""
    username = username.strip()
    raw_scopes = value.get("scopes")
    if not isinstance(raw_scopes, list) or len(raw_scopes) > 16:
        raw_scopes = []
    scopes = tuple(
        dict.fromkeys(
            item.strip()
            for item in raw_scopes
            if isinstance(item, str) and _SAFE_SCOPE.fullmatch(item.strip())
        )
    )
    expires_at = _utc_datetime(value.get("expiresAt"))
    if (
        not tenant_id
        or not user_id
        or not binding_id
        or not device_id
        or not username
        or len(username) > 64
        or len(scopes) != len(raw_scopes)
        or expires_at is None
        or expires_at <= datetime.now(timezone.utc)
    ):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="小助手身份服务返回了无效响应。",
        )
    return HelperIdentity(
        tenant_id=tenant_id,
        user_id=user_id,
        username=username,
        binding_id=binding_id,
        device_id=device_id,
        scopes=scopes,
        expires_at=expires_at,
    )


def _canonical_uuid(value: Any) -> str:
    if not isinstance(value, str):
        return ""
    candidate = value.strip().lower()
    try:
        canonical = str(UUID(candidate))
    except (ValueError, AttributeError):
        return ""
    return canonical if candidate == canonical else ""


def _utc_datetime(value: Any) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return None
    return parsed.astimezone(timezone.utc)

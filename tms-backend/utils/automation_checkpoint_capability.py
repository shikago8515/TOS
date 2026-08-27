from __future__ import annotations

import base64
import binascii
from dataclasses import dataclass
import hashlib
import hmac
import json
import os
import re
import time
from typing import Literal


_TOKEN_PREFIX = "toscp1"
_TOKEN_LIFETIME_SECONDS = 12 * 60 * 60
_SCHEDULE_TOKEN_PREFIX = "tossched1"
_SCHEDULE_TOKEN_LIFETIME_SECONDS = 365 * 24 * 60 * 60
_MAX_CLOCK_SKEW_SECONDS = 60
_MAX_TOKEN_LENGTH = 16_384
_BASE64URL = re.compile(r"^[A-Za-z0-9_-]+$")
_SIGNING_KEY_ENV_NAMES = (
    "TOS_AUTOMATION_CHECKPOINT_SIGNING_KEY",
    "TOS_FASTAPI_PROXY_SECRET",
)


class AutomationCheckpointCapabilityError(ValueError):
    """执行器 checkpoint 能力令牌缺失、过期或不可信。"""


@dataclass(frozen=True, slots=True)
class AutomationCheckpointCapabilityClaims:
    automation_id: str
    batch_id: str
    attempt_id: str
    run_id: str
    tenant_id: str
    user_id: str
    username: str
    visibility: Literal["owner", "legacy_all"]
    issued_at: int
    expires_at: int


@dataclass(frozen=True, slots=True)
class AutomationScheduleCapabilityClaims:
    automation_id: str
    schedule_id: str
    source_file_sha256: str
    tenant_id: str
    user_id: str
    username: str
    visibility: Literal["owner", "legacy_all"]
    issued_at: int
    expires_at: int


def resolve_automation_checkpoint_signing_key() -> str:
    """复用服务端已有代理密钥作为后备，但绝不把根密钥返回给客户端。"""

    for name in _SIGNING_KEY_ENV_NAMES:
        value = str(os.environ.get(name) or "")
        if len(value.encode("utf-8")) >= 32:
            return value
    raise AutomationCheckpointCapabilityError(
        "automation checkpoint signing key is not configured"
    )


def issue_automation_checkpoint_capability(
    signing_key: str,
    *,
    automation_id: str,
    batch_id: str,
    attempt_id: str,
    run_id: str,
    tenant_id: str | None,
    user_id: str | None,
    username: str,
    visibility: str,
    now: int | None = None,
) -> tuple[str, AutomationCheckpointCapabilityClaims]:
    _require_signing_key(signing_key)
    current = int(time.time()) if now is None else int(now)
    try:
        claims = AutomationCheckpointCapabilityClaims(
            automation_id=_require_text("automationId", automation_id, 128),
            batch_id=_require_text("batchId", batch_id, 160),
            attempt_id=_require_text("attemptId", attempt_id, 160),
            run_id=_require_text("runId", run_id, 160),
            tenant_id=str(tenant_id or "").strip(),
            user_id=str(user_id or "").strip(),
            username=_require_text("username", username, 320),
            visibility=_normalize_visibility(visibility),
            issued_at=current,
            expires_at=current + _TOKEN_LIFETIME_SECONDS,
        )
        _validate_identity_claims(claims)
    except (TypeError, ValueError) as exc:
        raise AutomationCheckpointCapabilityError(
            "invalid automation checkpoint capability claims"
        ) from exc
    payload = {
        "version": 1,
        "automationId": claims.automation_id,
        "batchId": claims.batch_id,
        "attemptId": claims.attempt_id,
        "runId": claims.run_id,
        "tenantId": claims.tenant_id,
        "userId": claims.user_id,
        "username": claims.username,
        "visibility": claims.visibility,
        "issuedAt": claims.issued_at,
        "expiresAt": claims.expires_at,
    }
    token = _sign(signing_key, payload)
    if len(token) > _MAX_TOKEN_LENGTH:
        raise AutomationCheckpointCapabilityError(
            "automation checkpoint capability is too large"
        )
    return token, claims


def verify_automation_checkpoint_capability(
    signing_key: str,
    token: str,
    *,
    now: int | None = None,
) -> AutomationCheckpointCapabilityClaims:
    _require_signing_key(signing_key)
    if not token or len(token) > _MAX_TOKEN_LENGTH:
        raise AutomationCheckpointCapabilityError(
            "invalid automation checkpoint capability"
        )
    payload = _verify_signature(signing_key, token)
    current = int(time.time()) if now is None else int(now)
    try:
        if payload.get("version") != 1:
            raise ValueError("version")
        issued_at = _require_integer(payload.get("issuedAt"))
        expires_at = _require_integer(payload.get("expiresAt"))
        claims = AutomationCheckpointCapabilityClaims(
            automation_id=_require_text("automationId", payload.get("automationId"), 128),
            batch_id=_require_text("batchId", payload.get("batchId"), 160),
            attempt_id=_require_text("attemptId", payload.get("attemptId"), 160),
            run_id=_require_text("runId", payload.get("runId"), 160),
            tenant_id=str(payload.get("tenantId") or "").strip(),
            user_id=str(payload.get("userId") or "").strip(),
            username=_require_text("username", payload.get("username"), 320),
            visibility=_normalize_visibility(payload.get("visibility")),
            issued_at=issued_at,
            expires_at=expires_at,
        )
        _validate_identity_claims(claims)
    except (TypeError, ValueError) as exc:
        raise AutomationCheckpointCapabilityError(
            "invalid automation checkpoint capability"
        ) from exc
    if claims.issued_at > current + _MAX_CLOCK_SKEW_SECONDS:
        raise AutomationCheckpointCapabilityError(
            "automation checkpoint capability is not active"
        )
    if claims.expires_at <= current:
        raise AutomationCheckpointCapabilityError(
            "automation checkpoint capability has expired"
        )
    if claims.expires_at - claims.issued_at != _TOKEN_LIFETIME_SECONDS:
        raise AutomationCheckpointCapabilityError(
            "automation checkpoint capability lifetime is invalid"
        )
    return claims


def issue_automation_schedule_capability(
    signing_key: str,
    *,
    automation_id: str,
    schedule_id: str,
    source_file_sha256: str,
    tenant_id: str | None,
    user_id: str | None,
    username: str,
    visibility: str,
    now: int | None = None,
) -> tuple[str, AutomationScheduleCapabilityClaims]:
    """签发只能为一个固定计划和固定 Excel 创建运行的长期能力。"""

    _require_signing_key(signing_key)
    current = int(time.time()) if now is None else int(now)
    try:
        source_sha256 = _require_text("sourceFileSha256", source_file_sha256, 64).lower()
        if not re.fullmatch(r"[0-9a-f]{64}", source_sha256):
            raise ValueError("sourceFileSha256")
        claims = AutomationScheduleCapabilityClaims(
            automation_id=_require_text("automationId", automation_id, 128),
            schedule_id=_require_text("scheduleId", schedule_id, 160),
            source_file_sha256=source_sha256,
            tenant_id=str(tenant_id or "").strip(),
            user_id=str(user_id or "").strip(),
            username=_require_text("username", username, 320),
            visibility=_normalize_visibility(visibility),
            issued_at=current,
            expires_at=current + _SCHEDULE_TOKEN_LIFETIME_SECONDS,
        )
        _validate_schedule_identity_claims(claims)
    except (TypeError, ValueError) as exc:
        raise AutomationCheckpointCapabilityError(
            "invalid automation schedule capability claims"
        ) from exc
    payload = {
        "version": 1,
        "automationId": claims.automation_id,
        "scheduleId": claims.schedule_id,
        "sourceFileSha256": claims.source_file_sha256,
        "tenantId": claims.tenant_id,
        "userId": claims.user_id,
        "username": claims.username,
        "visibility": claims.visibility,
        "issuedAt": claims.issued_at,
        "expiresAt": claims.expires_at,
    }
    token = _sign_with_prefix(signing_key, payload, _SCHEDULE_TOKEN_PREFIX)
    if len(token) > _MAX_TOKEN_LENGTH:
        raise AutomationCheckpointCapabilityError(
            "automation schedule capability is too large"
        )
    return token, claims


def verify_automation_schedule_capability(
    signing_key: str,
    token: str,
    *,
    now: int | None = None,
) -> AutomationScheduleCapabilityClaims:
    _require_signing_key(signing_key)
    if not token or len(token) > _MAX_TOKEN_LENGTH:
        raise AutomationCheckpointCapabilityError(
            "invalid automation schedule capability"
        )
    payload = _verify_signature_with_prefix(signing_key, token, _SCHEDULE_TOKEN_PREFIX)
    current = int(time.time()) if now is None else int(now)
    try:
        if payload.get("version") != 1:
            raise ValueError("version")
        issued_at = _require_integer(payload.get("issuedAt"))
        expires_at = _require_integer(payload.get("expiresAt"))
        source_sha256 = _require_text("sourceFileSha256", payload.get("sourceFileSha256"), 64).lower()
        if not re.fullmatch(r"[0-9a-f]{64}", source_sha256):
            raise ValueError("sourceFileSha256")
        claims = AutomationScheduleCapabilityClaims(
            automation_id=_require_text("automationId", payload.get("automationId"), 128),
            schedule_id=_require_text("scheduleId", payload.get("scheduleId"), 160),
            source_file_sha256=source_sha256,
            tenant_id=str(payload.get("tenantId") or "").strip(),
            user_id=str(payload.get("userId") or "").strip(),
            username=_require_text("username", payload.get("username"), 320),
            visibility=_normalize_visibility(payload.get("visibility")),
            issued_at=issued_at,
            expires_at=expires_at,
        )
        _validate_schedule_identity_claims(claims)
    except (TypeError, ValueError) as exc:
        raise AutomationCheckpointCapabilityError(
            "invalid automation schedule capability"
        ) from exc
    if claims.issued_at > current + _MAX_CLOCK_SKEW_SECONDS:
        raise AutomationCheckpointCapabilityError(
            "automation schedule capability is not active"
        )
    if claims.expires_at <= current:
        raise AutomationCheckpointCapabilityError(
            "automation schedule capability has expired"
        )
    if claims.expires_at - claims.issued_at != _SCHEDULE_TOKEN_LIFETIME_SECONDS:
        raise AutomationCheckpointCapabilityError(
            "automation schedule capability lifetime is invalid"
        )
    return claims


def _sign(signing_key: str, payload: dict[str, object]) -> str:
    return _sign_with_prefix(signing_key, payload, _TOKEN_PREFIX)


def _sign_with_prefix(
    signing_key: str,
    payload: dict[str, object],
    prefix: str,
) -> str:
    encoded = _encode_segment(
        json.dumps(
            payload,
            ensure_ascii=True,
            separators=(",", ":"),
            sort_keys=True,
        ).encode("utf-8")
    )
    signed = f"{prefix}.{encoded}".encode("ascii")
    signature = hmac.new(signing_key.encode("utf-8"), signed, hashlib.sha256).digest()
    return f"{signed.decode('ascii')}.{_encode_segment(signature)}"


def _verify_signature(signing_key: str, token: str) -> dict[str, object]:
    return _verify_signature_with_prefix(signing_key, token, _TOKEN_PREFIX)


def _verify_signature_with_prefix(
    signing_key: str,
    token: str,
    prefix: str,
) -> dict[str, object]:
    parts = str(token or "").split(".")
    if len(parts) != 3 or parts[0] != prefix:
        raise AutomationCheckpointCapabilityError(
            "invalid automation checkpoint capability"
        )
    payload_segment, signature_segment = parts[1], parts[2]
    supplied = _decode_segment(signature_segment)
    signed = f"{prefix}.{payload_segment}".encode("ascii")
    expected = hmac.new(signing_key.encode("utf-8"), signed, hashlib.sha256).digest()
    if len(supplied) != len(expected) or not hmac.compare_digest(supplied, expected):
        raise AutomationCheckpointCapabilityError(
            "invalid automation checkpoint capability"
        )
    try:
        payload = json.loads(_decode_segment(payload_segment).decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise AutomationCheckpointCapabilityError(
            "invalid automation checkpoint capability"
        ) from exc
    if not isinstance(payload, dict):
        raise AutomationCheckpointCapabilityError(
            "invalid automation checkpoint capability"
        )
    return payload


def _require_signing_key(signing_key: str) -> None:
    if len(str(signing_key or "").encode("utf-8")) < 32:
        raise AutomationCheckpointCapabilityError(
            "automation checkpoint signing key is not configured"
        )


def _validate_identity_claims(claims: AutomationCheckpointCapabilityClaims) -> None:
    if claims.visibility == "owner" and (not claims.tenant_id or not claims.user_id):
        raise ValueError("owner capability requires tenantId and userId")
    if claims.visibility == "legacy_all" and (claims.tenant_id or claims.user_id):
        raise ValueError("legacy capability cannot carry owner identifiers")


def _validate_schedule_identity_claims(claims: AutomationScheduleCapabilityClaims) -> None:
    if claims.visibility == "owner" and (not claims.tenant_id or not claims.user_id):
        raise ValueError("owner capability requires tenantId and userId")
    if claims.visibility == "legacy_all" and (claims.tenant_id or claims.user_id):
        raise ValueError("legacy capability cannot carry owner identifiers")


def _normalize_visibility(value: object) -> Literal["owner", "legacy_all"]:
    normalized = str(value or "").strip()
    if normalized not in {"owner", "legacy_all"}:
        raise ValueError("visibility")
    return normalized  # type: ignore[return-value]


def _require_text(name: str, value: object, maximum_length: int) -> str:
    normalized = str(value or "").strip()
    if not normalized or len(normalized) > maximum_length:
        raise ValueError(name)
    return normalized


def _require_integer(value: object) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError("integer")
    return value


def _encode_segment(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).decode("ascii").rstrip("=")


def _decode_segment(value: str) -> bytes:
    if not value or not _BASE64URL.fullmatch(value):
        raise AutomationCheckpointCapabilityError(
            "invalid automation checkpoint capability"
        )
    try:
        return base64.b64decode(
            value + "=" * (-len(value) % 4),
            altchars=b"-_",
            validate=True,
        )
    except (binascii.Error, ValueError) as exc:
        raise AutomationCheckpointCapabilityError(
            "invalid automation checkpoint capability"
        ) from exc

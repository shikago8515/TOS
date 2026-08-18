from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
import re
import threading
import time
from typing import Literal
from urllib.parse import urlsplit, urlunsplit

from pydantic import BaseModel, ConfigDict, Field, StrictInt, field_validator

from .source_agent_contracts import WorkspaceBinding
from .source_agent_credentials import (
    SourceAgentCredentialClaims,
    SourceAgentCredentialError,
    issue_source_agent_credential,
)


_CODE_PREFIX = "lsac1"
_BASE64URL = re.compile(r"^[A-Za-z0-9_-]+$")
_CALLBACK_PATH = "/api/plugins/source-diagnostics/oauth/callback"
_AUTHORIZATION_LIFETIME_SECONDS = 5 * 60
_CREDENTIAL_LIFETIME_SECONDS = 90 * 24 * 60 * 60
_MAX_CLOCK_SKEW_SECONDS = 60
_MAX_CODE_LENGTH = 32_768
_consumed_codes: dict[str, int] = {}
_consumed_codes_lock = threading.Lock()


class SourceAgentAuthorizationError(ValueError):
    """授权请求、短期授权码或 PKCE 校验无效。"""


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class SourceAgentAuthorizationRequest(StrictModel):
    agentId: str = Field(
        min_length=1,
        max_length=128,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]*$",
    )
    state: str = Field(min_length=32, max_length=128, pattern=r"^[A-Za-z0-9_-]+$")
    codeChallenge: str = Field(
        min_length=43,
        max_length=128,
        pattern=r"^[A-Za-z0-9_-]+$",
    )
    redirectUri: str = Field(min_length=1, max_length=2048)
    workspaces: list[WorkspaceBinding] = Field(min_length=1, max_length=32)
    requestedScopeKind: Literal["tenant", "owner", "instance"] | None = None
    requestedScopeId: str = Field(default="", max_length=128)

    @field_validator("redirectUri")
    @classmethod
    def validate_redirect_uri(cls, value: str) -> str:
        return normalize_agent_callback_uri(value)

    @field_validator("workspaces")
    @classmethod
    def unique_workspaces(
        cls, value: list[WorkspaceBinding]
    ) -> list[WorkspaceBinding]:
        aliases = [item.repoAlias.casefold() for item in value]
        if len(aliases) != len(set(aliases)):
            raise ValueError("workspace aliases must be unique")
        return value


class SourceAgentAuthorizationCodeClaims(StrictModel):
    version: Literal[1] = 1
    agentId: str = Field(
        min_length=1,
        max_length=128,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]*$",
    )
    state: str = Field(min_length=32, max_length=128, pattern=r"^[A-Za-z0-9_-]+$")
    codeChallenge: str = Field(
        min_length=43,
        max_length=128,
        pattern=r"^[A-Za-z0-9_-]+$",
    )
    redirectUri: str = Field(min_length=1, max_length=2048)
    sourceSystem: str = Field(min_length=1, max_length=64)
    environment: str = Field(min_length=1, max_length=64)
    scopeKind: Literal["tenant", "owner", "instance"]
    scopeId: str = Field(min_length=1, max_length=128)
    workspaces: list[WorkspaceBinding] = Field(min_length=1, max_length=32)
    issuedAt: StrictInt = Field(ge=0)
    expiresAt: StrictInt = Field(gt=0)

    @field_validator("redirectUri")
    @classmethod
    def validate_redirect_uri(cls, value: str) -> str:
        return normalize_agent_callback_uri(value)


class SourceAgentAuthorizationExchange(StrictModel):
    authorizationCode: str = Field(min_length=1, max_length=_MAX_CODE_LENGTH)
    codeVerifier: str = Field(
        min_length=43,
        max_length=128,
        pattern=r"^[A-Za-z0-9._~-]+$",
    )
    redirectUri: str = Field(min_length=1, max_length=2048)

    @field_validator("redirectUri")
    @classmethod
    def validate_redirect_uri(cls, value: str) -> str:
        return normalize_agent_callback_uri(value)


def normalize_agent_callback_uri(value: str) -> str:
    parsed = urlsplit(str(value or "").strip())
    host = (parsed.hostname or "").casefold()
    if (
        parsed.scheme != "http"
        or host not in {"127.0.0.1", "localhost", "::1"}
        or parsed.username
        or parsed.password
        or parsed.query
        or parsed.fragment
        or parsed.path != _CALLBACK_PATH
    ):
        raise ValueError("redirectUri must be the LuenThai loopback callback")
    return urlunsplit(("http", parsed.netloc, _CALLBACK_PATH, "", ""))


def issue_source_agent_authorization_code(
    signing_key: str,
    request: SourceAgentAuthorizationRequest,
    *,
    source_system: str,
    environment: str,
    scope_kind: Literal["tenant", "owner", "instance"],
    scope_id: str,
    now: int | None = None,
) -> tuple[str, SourceAgentAuthorizationCodeClaims]:
    _require_signing_key(signing_key)
    current = int(time.time()) if now is None else int(now)
    claims = SourceAgentAuthorizationCodeClaims(
        agentId=request.agentId,
        state=request.state,
        codeChallenge=request.codeChallenge,
        redirectUri=request.redirectUri,
        sourceSystem=source_system,
        environment=environment,
        scopeKind=scope_kind,
        scopeId=scope_id,
        workspaces=request.workspaces,
        issuedAt=current,
        expiresAt=current + _AUTHORIZATION_LIFETIME_SECONDS,
    )
    token = _sign(signing_key, claims.model_dump(mode="json"))
    if len(token) > _MAX_CODE_LENGTH:
        raise SourceAgentAuthorizationError("authorization request is too large")
    return token, claims


def exchange_source_agent_authorization_code(
    signing_key: str,
    exchange: SourceAgentAuthorizationExchange,
    *,
    now: int | None = None,
) -> tuple[str, SourceAgentCredentialClaims]:
    _require_signing_key(signing_key)
    current = int(time.time()) if now is None else int(now)
    claims = _verify(signing_key, exchange.authorizationCode)
    try:
        authorization = SourceAgentAuthorizationCodeClaims.model_validate(claims)
    except ValueError as exc:
        raise SourceAgentAuthorizationError("invalid authorization code") from exc
    if authorization.issuedAt > current + _MAX_CLOCK_SKEW_SECONDS:
        raise SourceAgentAuthorizationError("authorization code is not active")
    if authorization.expiresAt <= current:
        raise SourceAgentAuthorizationError("authorization code has expired")
    if authorization.expiresAt - authorization.issuedAt != _AUTHORIZATION_LIFETIME_SECONDS:
        raise SourceAgentAuthorizationError("authorization code lifetime is invalid")
    if not hmac.compare_digest(
        authorization.redirectUri.encode("utf-8"),
        exchange.redirectUri.encode("utf-8"),
    ):
        raise SourceAgentAuthorizationError("authorization redirect does not match")
    challenge = _encode_segment(
        hashlib.sha256(exchange.codeVerifier.encode("ascii")).digest()
    )
    if not hmac.compare_digest(
        authorization.codeChallenge.encode("ascii"), challenge.encode("ascii")
    ):
        raise SourceAgentAuthorizationError("authorization PKCE verification failed")
    _consume_once(exchange.authorizationCode, authorization.expiresAt, current)
    credential_claims = SourceAgentCredentialClaims(
        agentId=authorization.agentId,
        sourceSystem=authorization.sourceSystem,
        environment=authorization.environment,
        scopeKind=authorization.scopeKind,
        scopeId=authorization.scopeId,
        workspaces=authorization.workspaces,
        issuedAt=current,
        expiresAt=current + _CREDENTIAL_LIFETIME_SECONDS,
    )
    try:
        credential = issue_source_agent_credential(signing_key, credential_claims)
    except SourceAgentCredentialError as exc:
        raise SourceAgentAuthorizationError(str(exc)) from exc
    return credential, credential_claims


def _consume_once(code: str, expires_at: int, now: int) -> None:
    digest = hashlib.sha256(code.encode("ascii")).hexdigest()
    with _consumed_codes_lock:
        expired = [key for key, expiry in _consumed_codes.items() if expiry <= now]
        for key in expired:
            _consumed_codes.pop(key, None)
        if digest in _consumed_codes:
            raise SourceAgentAuthorizationError("authorization code was already used")
        _consumed_codes[digest] = expires_at


def _sign(signing_key: str, payload: dict[str, object]) -> str:
    encoded = _encode_segment(
        json.dumps(
            payload,
            ensure_ascii=True,
            separators=(",", ":"),
            sort_keys=True,
        ).encode("utf-8")
    )
    signed = f"{_CODE_PREFIX}.{encoded}".encode("ascii")
    signature = hmac.new(signing_key.encode("utf-8"), signed, hashlib.sha256).digest()
    return f"{signed.decode('ascii')}.{_encode_segment(signature)}"


def _verify(signing_key: str, code: str) -> dict[str, object]:
    parts = str(code or "").split(".")
    if len(parts) != 3 or parts[0] != _CODE_PREFIX:
        raise SourceAgentAuthorizationError("invalid authorization code")
    payload_segment, signature_segment = parts[1], parts[2]
    supplied = _decode_segment(signature_segment)
    signed = f"{_CODE_PREFIX}.{payload_segment}".encode("ascii")
    expected = hmac.new(signing_key.encode("utf-8"), signed, hashlib.sha256).digest()
    if len(supplied) != len(expected) or not hmac.compare_digest(supplied, expected):
        raise SourceAgentAuthorizationError("invalid authorization code")
    try:
        payload = json.loads(_decode_segment(payload_segment).decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise SourceAgentAuthorizationError("invalid authorization code") from exc
    if not isinstance(payload, dict):
        raise SourceAgentAuthorizationError("invalid authorization code")
    return payload


def _require_signing_key(signing_key: str) -> None:
    if len(str(signing_key or "").encode("utf-8")) < 32:
        raise SourceAgentAuthorizationError("source agent signing key is not configured")


def _encode_segment(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).decode("ascii").rstrip("=")


def _decode_segment(value: str) -> bytes:
    if not value or not _BASE64URL.fullmatch(value):
        raise SourceAgentAuthorizationError("invalid authorization code")
    try:
        return base64.b64decode(
            value + "=" * (-len(value) % 4),
            altchars=b"-_",
            validate=True,
        )
    except (binascii.Error, ValueError) as exc:
        raise SourceAgentAuthorizationError("invalid authorization code") from exc

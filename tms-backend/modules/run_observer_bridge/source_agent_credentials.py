from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
import re
import time
from dataclasses import dataclass
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, StrictInt, field_validator

from .source_agent_contracts import SourceAgentRegistration, WorkspaceBinding


_TOKEN_PREFIX = "lsa1"
_BASE64URL = re.compile(r"^[A-Za-z0-9_-]+$")
_MAX_TOKEN_LENGTH = 8_192
_MAX_CLOCK_SKEW_SECONDS = 300
_MAX_CREDENTIAL_LIFETIME_SECONDS = 90 * 24 * 60 * 60
_LEGACY_ENVIRONMENTS = frozenset(
    {"local", "test", "testing", "dev", "development"}
)


class SourceAgentCredentialError(ValueError):
    """The Source Agent bearer is invalid or exceeds its signed allowlist."""


class SourceAgentCredentialClaims(BaseModel):
    """Local mirror of the Observer credential claims; no Observer import required."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, frozen=True)

    version: Literal[1] = 1
    agentId: str = Field(
        min_length=1,
        max_length=128,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]*$",
    )
    sourceSystem: str = Field(min_length=1, max_length=64)
    environment: str = Field(min_length=1, max_length=64)
    scopeKind: Literal["tenant", "owner", "instance"]
    scopeId: str = Field(min_length=1, max_length=128)
    workspaces: list[WorkspaceBinding] = Field(min_length=1, max_length=32)
    issuedAt: StrictInt = Field(ge=0)
    expiresAt: StrictInt = Field(gt=0)

    @field_validator("workspaces")
    @classmethod
    def unique_workspace_aliases(
        cls, value: list[WorkspaceBinding]
    ) -> list[WorkspaceBinding]:
        aliases = [item.repoAlias for item in value]
        if len(aliases) != len(set(aliases)):
            raise ValueError("workspace aliases must be unique")
        return value


@dataclass(frozen=True, slots=True)
class SourceAgentProxyAuthorization:
    """Verified caller identity plus the opaque bearer forwarded to Observer."""

    bearer: str
    claims: SourceAgentCredentialClaims | None = None
    legacy_local_token: bool = False

    def require_agent_id(self, supplied_agent_id: str) -> None:
        if self.legacy_local_token:
            return
        if not self.claims or not hmac.compare_digest(
            self.claims.agentId.encode("utf-8"),
            supplied_agent_id.encode("utf-8"),
        ):
            raise SourceAgentCredentialError("agent identity is outside the credential allowlist")

    def require_registration(self, registration: SourceAgentRegistration) -> None:
        if self.legacy_local_token:
            return
        claims = self.claims
        if not claims:
            raise SourceAgentCredentialError("missing credential claims")
        self.require_agent_id(registration.agentId)
        if len(registration.bindings) != 1:
            raise SourceAgentCredentialError("registration scope is outside the credential allowlist")
        binding = registration.bindings[0]
        if (
            binding.sourceSystem != claims.sourceSystem
            or binding.environment != claims.environment
            or binding.scopeKind != claims.scopeKind
            or binding.scopeId != claims.scopeId
        ):
            raise SourceAgentCredentialError("registration scope is outside the credential allowlist")
        allowed_modules = {
            workspace.repoAlias: frozenset(workspace.modules)
            for workspace in claims.workspaces
        }
        for workspace in binding.workspaces:
            modules = allowed_modules.get(workspace.repoAlias)
            if modules is None or not set(workspace.modules).issubset(modules):
                raise SourceAgentCredentialError(
                    "registration workspace is outside the credential allowlist"
                )


def issue_source_agent_credential(
    signing_key: str,
    claims: SourceAgentCredentialClaims,
) -> str:
    """签发单一 Agent、单一数据范围的最小权限凭证。"""

    if len(signing_key.encode("utf-8")) < 32:
        raise SourceAgentCredentialError("invalid source agent signing key")
    current = int(time.time())
    _validate_claim_times(claims, current)
    payload = json.dumps(
        claims.model_dump(mode="json"),
        ensure_ascii=True,
        separators=(",", ":"),
        sort_keys=True,
    ).encode("utf-8")
    payload_segment = _encode_segment(payload)
    signed = f"{_TOKEN_PREFIX}.{payload_segment}".encode("ascii")
    signature = hmac.new(
        signing_key.encode("utf-8"), signed, hashlib.sha256
    ).digest()
    token = f"{signed.decode('ascii')}.{_encode_segment(signature)}"
    if len(token) > _MAX_TOKEN_LENGTH:
        raise SourceAgentCredentialError(
            "source agent credential exceeds the transport limit"
        )
    return token


def authenticate_source_agent_proxy(
    signing_key: str,
    authorization: str | None,
    *,
    environment: str,
    now: int | None = None,
) -> SourceAgentProxyAuthorization:
    if not signing_key:
        raise SourceAgentCredentialError("source investigation channel is disabled")
    if (
        environment.strip().lower() not in _LEGACY_ENVIRONMENTS
        and len(signing_key.encode("utf-8")) < 32
    ):
        raise SourceAgentCredentialError("invalid source agent signing key")
    supplied = _bearer_token(authorization)
    if not supplied or len(supplied) > _MAX_TOKEN_LENGTH:
        raise SourceAgentCredentialError("invalid source agent credential")
    if not supplied.startswith(f"{_TOKEN_PREFIX}."):
        if environment.strip().lower() in _LEGACY_ENVIRONMENTS and hmac.compare_digest(
            signing_key.encode("utf-8"), supplied.encode("utf-8")
        ):
            return SourceAgentProxyAuthorization(
                bearer=supplied, legacy_local_token=True
            )
        raise SourceAgentCredentialError("invalid source agent credential")
    claims = _verify_source_agent_credential(signing_key, supplied, now=now)
    return SourceAgentProxyAuthorization(bearer=supplied, claims=claims)


def _verify_source_agent_credential(
    signing_key: str,
    token: str,
    *,
    now: int | None = None,
) -> SourceAgentCredentialClaims:
    if len(signing_key.encode("utf-8")) < 32:
        raise SourceAgentCredentialError("invalid source agent signing key")
    parts = token.split(".")
    if len(parts) != 3 or parts[0] != _TOKEN_PREFIX:
        raise SourceAgentCredentialError("invalid source agent credential")
    payload_segment, signature_segment = parts[1], parts[2]
    supplied_signature = _decode_segment(signature_segment)
    if len(supplied_signature) != hashlib.sha256().digest_size:
        raise SourceAgentCredentialError("invalid source agent credential")
    signed = f"{_TOKEN_PREFIX}.{payload_segment}".encode("ascii")
    expected_signature = hmac.new(
        signing_key.encode("utf-8"), signed, hashlib.sha256
    ).digest()
    if not hmac.compare_digest(expected_signature, supplied_signature):
        raise SourceAgentCredentialError("invalid source agent credential")
    try:
        payload = json.loads(_decode_segment(payload_segment).decode("utf-8"))
        if not isinstance(payload, dict):
            raise ValueError("credential payload must be an object")
        claims = SourceAgentCredentialClaims.model_validate(payload)
    except (UnicodeDecodeError, ValueError) as exc:
        raise SourceAgentCredentialError("invalid source agent credential") from exc
    current = int(time.time()) if now is None else int(now)
    _validate_claim_times(claims, current)
    return claims


def _validate_claim_times(
    claims: SourceAgentCredentialClaims,
    current: int,
) -> None:
    if claims.issuedAt > current + _MAX_CLOCK_SKEW_SECONDS:
        raise SourceAgentCredentialError("source agent credential is not active")
    if claims.expiresAt <= current:
        raise SourceAgentCredentialError("source agent credential has expired")
    lifetime = claims.expiresAt - claims.issuedAt
    if lifetime <= 0 or lifetime > _MAX_CREDENTIAL_LIFETIME_SECONDS:
        raise SourceAgentCredentialError("source agent credential lifetime is invalid")


def _bearer_token(authorization: str | None) -> str:
    scheme, separator, supplied = str(authorization or "").strip().partition(" ")
    if not separator or scheme.lower() != "bearer":
        return ""
    return supplied.strip()


def _decode_segment(value: str) -> bytes:
    if not value or not _BASE64URL.fullmatch(value):
        raise SourceAgentCredentialError("invalid source agent credential encoding")
    try:
        return base64.b64decode(
            value + "=" * (-len(value) % 4),
            altchars=b"-_",
            validate=True,
        )
    except (binascii.Error, ValueError) as exc:
        raise SourceAgentCredentialError("invalid source agent credential encoding") from exc


def _encode_segment(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).decode("ascii").rstrip("=")

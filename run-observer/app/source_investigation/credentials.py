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

from ..security import bearer_token
from .contracts import SourceAgentRegistration, WorkspaceBinding


_TOKEN_PREFIX = "lsa1"
_BASE64URL = re.compile(r"^[A-Za-z0-9_-]+$")
_MAX_TOKEN_LENGTH = 8_192
_MAX_CLOCK_SKEW_SECONDS = 300
_MAX_CREDENTIAL_LIFETIME_SECONDS = 90 * 24 * 60 * 60


class SourceAgentCredentialError(ValueError):
    """The bearer credential is invalid or does not authorize the request."""


class SourceAgentCredentialClaims(BaseModel):
    """Server-signed, single-scope allowlist for one Source Agent connection."""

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
class SourceAgentAuthorization:
    """Authenticated identity used to constrain every Agent-side operation."""

    claims: SourceAgentCredentialClaims | None = None
    legacy_local_token: bool = False

    @property
    def agent_id(self) -> str:
        return self.claims.agentId if self.claims else ""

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
        # A credential represents one trusted server-side scope. A client may
        # narrow workspace/module access, but may not add a second scope.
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
    """Create a compact HMAC-SHA256 Agent credential without exposing the root key."""

    _require_signing_key(signing_key)
    _validate_times(claims, int(time.time()))
    payload = json.dumps(
        claims.model_dump(mode="json"),
        ensure_ascii=True,
        separators=(",", ":"),
        sort_keys=True,
    ).encode("utf-8")
    payload_segment = _encode_segment(payload)
    signed = f"{_TOKEN_PREFIX}.{payload_segment}".encode("ascii")
    signature = hmac.new(signing_key.encode("utf-8"), signed, hashlib.sha256).digest()
    token = f"{signed.decode('ascii')}.{_encode_segment(signature)}"
    if len(token) > _MAX_TOKEN_LENGTH:
        raise SourceAgentCredentialError("source agent credential exceeds the transport limit")
    return token


def authenticate_source_agent(
    signing_key: str,
    authorization: str | None,
    *,
    allow_legacy_local_token: bool,
    now: int | None = None,
) -> SourceAgentAuthorization:
    supplied = bearer_token(authorization)
    if not supplied or len(supplied) > _MAX_TOKEN_LENGTH:
        raise SourceAgentCredentialError("invalid source agent credential")

    if not supplied.startswith(f"{_TOKEN_PREFIX}."):
        if allow_legacy_local_token and hmac.compare_digest(
            signing_key.encode("utf-8"), supplied.encode("utf-8")
        ):
            return SourceAgentAuthorization(legacy_local_token=True)
        raise SourceAgentCredentialError("invalid source agent credential")

    claims = verify_source_agent_credential(signing_key, supplied, now=now)
    return SourceAgentAuthorization(claims=claims)


def verify_source_agent_credential(
    signing_key: str,
    token: str,
    *,
    now: int | None = None,
) -> SourceAgentCredentialClaims:
    _require_signing_key(signing_key)
    if not token or len(token) > _MAX_TOKEN_LENGTH:
        raise SourceAgentCredentialError("invalid source agent credential")
    parts = token.split(".")
    if len(parts) != 3 or parts[0] != _TOKEN_PREFIX:
        raise SourceAgentCredentialError("invalid source agent credential")

    payload_segment, signature_segment = parts[1], parts[2]
    try:
        supplied_signature = _decode_segment(signature_segment)
    except SourceAgentCredentialError as exc:
        raise SourceAgentCredentialError("invalid source agent credential") from exc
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
    _validate_times(claims, int(time.time()) if now is None else int(now))
    return claims


def _validate_times(claims: SourceAgentCredentialClaims, now: int) -> None:
    if claims.issuedAt > now + _MAX_CLOCK_SKEW_SECONDS:
        raise SourceAgentCredentialError("source agent credential is not active")
    if claims.expiresAt <= now:
        raise SourceAgentCredentialError("source agent credential has expired")
    lifetime = claims.expiresAt - claims.issuedAt
    if lifetime <= 0 or lifetime > _MAX_CREDENTIAL_LIFETIME_SECONDS:
        raise SourceAgentCredentialError("source agent credential lifetime is invalid")


def _require_signing_key(signing_key: str) -> None:
    if len(signing_key.encode("utf-8")) < 32:
        raise SourceAgentCredentialError("source agent signing key must contain at least 32 bytes")


def _encode_segment(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).decode("ascii").rstrip("=")


def _decode_segment(value: str) -> bytes:
    if not value or not _BASE64URL.fullmatch(value):
        raise SourceAgentCredentialError("invalid source agent credential encoding")
    padding = "=" * (-len(value) % 4)
    try:
        decoded = base64.b64decode(
            value + padding,
            altchars=b"-_",
            validate=True,
        )
    except (binascii.Error, ValueError) as exc:
        raise SourceAgentCredentialError("invalid source agent credential encoding") from exc
    if _encode_segment(decoded) != value:
        raise SourceAgentCredentialError("invalid source agent credential encoding")
    return decoded

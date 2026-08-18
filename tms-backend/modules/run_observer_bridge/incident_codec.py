from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
import re
from dataclasses import dataclass


_INCIDENT_ID_PREFIX = "i2"
_FINGERPRINT_PATTERN = re.compile(r"^[a-fA-F0-9]{64}$")
_BASE64URL_PATTERN = re.compile(r"^[A-Za-z0-9_-]+$")
_SCOPE_KINDS = {"tenant", "owner", "instance"}


class IncidentIdError(ValueError):
    """Raised when an opaque incident id is malformed or fails integrity checks."""


@dataclass(frozen=True, slots=True)
class IncidentKey:
    source_system: str
    environment: str
    scope_kind: str
    scope_id: str
    fingerprint: str


def encode_incident_id(key: IncidentKey, secret: str) -> str:
    normalized = _validate_key(key)
    secret_bytes = _secret_bytes(secret)
    payload = json.dumps(
        {
            "environment": normalized.environment,
            "fingerprint": normalized.fingerprint,
            "scopeId": normalized.scope_id,
            "scopeKind": normalized.scope_kind,
            "sourceSystem": normalized.source_system,
            "version": 2,
        },
        ensure_ascii=False,
        separators=(",", ":"),
        sort_keys=True,
    ).encode("utf-8")
    signature = hmac.new(secret_bytes, payload, hashlib.sha256).digest()
    return f"{_INCIDENT_ID_PREFIX}.{_base64url_encode(payload)}.{_base64url_encode(signature)}"


def decode_incident_id(incident_id: str, secret: str) -> IncidentKey:
    if not isinstance(incident_id, str) or len(incident_id) > 1_024:
        raise IncidentIdError("incident id is invalid")
    parts = incident_id.split(".")
    if len(parts) != 3 or parts[0] != _INCIDENT_ID_PREFIX:
        raise IncidentIdError("incident id is invalid")
    payload = _base64url_decode(parts[1])
    signature = _base64url_decode(parts[2])
    expected = hmac.new(_secret_bytes(secret), payload, hashlib.sha256).digest()
    if not hmac.compare_digest(signature, expected):
        raise IncidentIdError("incident id integrity check failed")
    try:
        decoded = json.loads(payload.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise IncidentIdError("incident id payload is invalid") from exc
    if not isinstance(decoded, dict) or set(decoded) != {
        "environment",
        "fingerprint",
        "scopeId",
        "scopeKind",
        "sourceSystem",
        "version",
    }:
        raise IncidentIdError("incident id payload is invalid")
    if decoded.get("version") != 2:
        raise IncidentIdError("incident id version is unsupported")
    return _validate_key(
        IncidentKey(
            source_system=decoded.get("sourceSystem"),
            environment=decoded.get("environment"),
            scope_kind=decoded.get("scopeKind"),
            scope_id=decoded.get("scopeId"),
            fingerprint=decoded.get("fingerprint"),
        )
    )


def _validate_key(key: IncidentKey) -> IncidentKey:
    source_system = key.source_system if isinstance(key.source_system, str) else ""
    environment = key.environment if isinstance(key.environment, str) else ""
    scope_kind = key.scope_kind if isinstance(key.scope_kind, str) else ""
    scope_id = key.scope_id if isinstance(key.scope_id, str) else ""
    fingerprint = key.fingerprint if isinstance(key.fingerprint, str) else ""
    if not source_system or len(source_system) > 64:
        raise IncidentIdError("incident source system is invalid")
    if not environment or len(environment) > 32:
        raise IncidentIdError("incident environment is invalid")
    if scope_kind not in _SCOPE_KINDS:
        raise IncidentIdError("incident scope kind is invalid")
    if not scope_id or len(scope_id) > 128:
        raise IncidentIdError("incident scope id is invalid")
    if not _FINGERPRINT_PATTERN.fullmatch(fingerprint):
        raise IncidentIdError("incident fingerprint is invalid")
    return IncidentKey(source_system, environment, scope_kind, scope_id, fingerprint.lower())


def _secret_bytes(secret: str) -> bytes:
    if not isinstance(secret, str) or not secret:
        raise IncidentIdError("incident id secret is not configured")
    return secret.encode("utf-8")


def _base64url_encode(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")


def _base64url_decode(value: str) -> bytes:
    if not value or not _BASE64URL_PATTERN.fullmatch(value):
        raise IncidentIdError("incident id encoding is invalid")
    try:
        decoded = base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
    except (ValueError, binascii.Error) as exc:
        raise IncidentIdError("incident id encoding is invalid") from exc
    if _base64url_encode(decoded) != value:
        raise IncidentIdError("incident id encoding is not canonical")
    return decoded

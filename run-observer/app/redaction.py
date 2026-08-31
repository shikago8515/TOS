from __future__ import annotations

import re
from typing import Any

from .contracts import DiagnosticBundle
from .incident_contracts import Incident


SECRET_KEY = re.compile(
    r"(?:pass(?:word)?|pwd|token|secret|cookie|authorization|session|api[_-]?key|private[_-]?key)",
    re.IGNORECASE,
)
SECRET_VALUE_PATTERNS = (
    re.compile(r"(?i)\bBearer\s+[A-Za-z0-9._~+/=-]{8,}"),
    re.compile(r"(?i)(?:token|password|secret|api[_-]?key)\s*[=:]\s*[^\s,;]+"),
    re.compile(r"(?i)cookie:\s*[^\r\n]+"),
)
MAX_STRING = 4096
INTERNAL_STORAGE_KEYS = {"bucket", "objectkey", "signedurl", "presignedurl"}
INTERNAL_STORAGE_TEXT = re.compile(
    r"(?i)(?:bucket|object[_-]?key|(?:pre)?signed[_-]?url)\s*[=:]\s*(?:\"[^\"]*\"|'[^']*'|[^\s,;]+)"
)


def redact_bundle(bundle: DiagnosticBundle) -> DiagnosticBundle:
    safe = redact_value(bundle.model_dump(mode="json", by_alias=True))
    return DiagnosticBundle.model_validate(safe)


def redact_incident(incident: Incident) -> Incident:
    """Redact value-level secrets after the strict incident shape is accepted."""
    safe = omit_internal_storage_fields(
        redact_value(incident.model_dump(mode="json", by_alias=True))
    )
    return Incident.model_validate(safe)


def redact_value(value: Any, *, depth: int = 0) -> Any:
    if depth > 8:
        return "[max-depth]"
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, str):
        result = value[:MAX_STRING]
        for pattern in SECRET_VALUE_PATTERNS:
            result = pattern.sub("[redacted]", result)
        return result
    if isinstance(value, list):
        return [redact_value(item, depth=depth + 1) for item in value[:500]]
    if isinstance(value, dict):
        output: dict[str, Any] = {}
        for key, item in list(value.items())[:200]:
            name = str(key)[:128]
            output[name] = "[redacted]" if SECRET_KEY.search(name) else redact_value(item, depth=depth + 1)
        return output
    return redact_value(str(value), depth=depth + 1)


def redact_text(value: str) -> str:
    """Redact a complete text attachment without the 4 KiB UI projection cap."""

    result = value.replace("\0", "\\0")
    for pattern in SECRET_VALUE_PATTERNS:
        result = pattern.sub("[redacted]", result)
    return INTERNAL_STORAGE_TEXT.sub("[internal storage reference omitted]", result)


def redact_literal_secrets(
    value: Any,
    secrets: tuple[str, ...] | list[str],
    *,
    depth: int = 0,
) -> Any:
    """Remove configured secret literals from untrusted provider output.

    Generic token patterns cannot catch a provider that copies the raw
    Authorization credential into an otherwise innocent-looking summary.
    Keep this pass separate from ``redact_value`` so valid evidence text and
    model fields are not otherwise rewritten.
    """

    if depth > 12:
        return "[max-depth]"
    normalized = tuple(secret for secret in secrets if secret)
    if isinstance(value, str):
        result = value
        for secret in normalized:
            result = result.replace(secret, "[redacted]")
        return result
    if isinstance(value, list):
        return [
            redact_literal_secrets(item, normalized, depth=depth + 1)
            for item in value
        ]
    if isinstance(value, tuple):
        return tuple(
            redact_literal_secrets(item, normalized, depth=depth + 1)
            for item in value
        )
    if isinstance(value, dict):
        return {
            str(redact_literal_secrets(str(key), normalized, depth=depth + 1)):
            redact_literal_secrets(item, normalized, depth=depth + 1)
            for key, item in value.items()
        }
    return value


def omit_internal_storage_fields(value: Any, *, depth: int = 0) -> Any:
    """Remove internal object-store locator fields from user-visible evidence."""
    if depth > 8:
        return "[max-depth]"
    if isinstance(value, dict):
        output: dict[str, Any] = {}
        for key, item in value.items():
            normalized = "".join(character for character in str(key).lower() if character.isalnum())
            if normalized in INTERNAL_STORAGE_KEYS:
                continue
            output[str(key)] = omit_internal_storage_fields(item, depth=depth + 1)
        return output
    if isinstance(value, list):
        return [omit_internal_storage_fields(item, depth=depth + 1) for item in value]
    if isinstance(value, tuple):
        return tuple(omit_internal_storage_fields(item, depth=depth + 1) for item in value)
    if isinstance(value, str):
        return INTERNAL_STORAGE_TEXT.sub("[internal storage reference omitted]", value)
    return value

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
from typing import Any, Mapping

from .incident_contracts import Incident


class IncidentScopeKind(StrEnum):
    """Stable aggregation boundary for an incident fingerprint."""

    TENANT = "tenant"
    OWNER = "owner"
    INSTANCE = "instance"


@dataclass(frozen=True, slots=True)
class IncidentScopeKey:
    kind: IncidentScopeKind
    scope_id: str

    def as_tuple(self) -> tuple[str, str]:
        return self.kind.value, self.scope_id


def derive_incident_scope(incident: Incident) -> IncidentScopeKey:
    """Derive scope server-side; callers cannot provide an aggregation key.

    Tenant is the normal collaboration boundary. Legacy/local producers without a
    tenant fall back to owner and then to the concrete helper/application instance,
    so an empty tenant never becomes a shared global bucket.
    """

    tenant_id = incident.scope.tenant_id.strip()
    if tenant_id:
        return IncidentScopeKey(IncidentScopeKind.TENANT, tenant_id)
    owner_user_id = incident.scope.owner_user_id.strip()
    if owner_user_id:
        return IncidentScopeKey(IncidentScopeKind.OWNER, owner_user_id)
    return IncidentScopeKey(IncidentScopeKind.INSTANCE, incident.source.instance_id.strip())


def derive_incident_scope_from_envelope(envelope: Mapping[str, Any]) -> IncidentScopeKey:
    scope = envelope.get("scope")
    scope_map = scope if isinstance(scope, Mapping) else {}
    tenant_id = str(scope_map.get("tenantId") or "").strip()
    if tenant_id:
        return IncidentScopeKey(IncidentScopeKind.TENANT, tenant_id)
    owner_user_id = str(scope_map.get("ownerUserId") or "").strip()
    if owner_user_id:
        return IncidentScopeKey(IncidentScopeKind.OWNER, owner_user_id)
    source = envelope.get("source")
    source_map = source if isinstance(source, Mapping) else {}
    instance_id = str(source_map.get("instanceId") or "").strip()
    if not instance_id:
        raise ValueError("incident envelope does not contain a stable aggregation scope")
    return IncidentScopeKey(IncidentScopeKind.INSTANCE, instance_id)


def validate_incident_scope(scope_kind: str, scope_id: str) -> IncidentScopeKey:
    try:
        kind = IncidentScopeKind(str(scope_kind).strip().lower())
    except ValueError as exc:
        raise ValueError("scopeKind must be tenant, owner, or instance") from exc
    normalized_id = str(scope_id).strip()
    if not normalized_id or len(normalized_id) > 128:
        raise ValueError("scopeId must contain 1 to 128 characters")
    return IncidentScopeKey(kind, normalized_id)

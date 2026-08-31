from __future__ import annotations

import os
from dataclasses import dataclass


def _read_bool(name: str, default: bool) -> bool:
    value = os.getenv(name)
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def _read_int(name: str, default: int, *, minimum: int, maximum: int) -> int:
    raw = os.getenv(name)
    if raw is None:
        return default
    try:
        value = int(raw)
    except ValueError:
        return default
    return min(maximum, max(minimum, value))


def _read_float(name: str, default: float, *, minimum: float, maximum: float) -> float:
    raw = os.getenv(name)
    if raw is None:
        return default
    try:
        value = float(raw)
    except ValueError:
        return default
    return min(maximum, max(minimum, value))


@dataclass(frozen=True, slots=True)
class Settings:
    environment: str
    ingest_token: str
    internal_token: str
    source_agent_token: str
    mysql_host: str
    mysql_port: int
    mysql_user: str
    mysql_password: str
    mysql_database: str
    mysql_connect_timeout_seconds: int
    mysql_pool_size: int
    initialize_schema: bool
    ingest_source_system: str
    analyzer_provider: str
    analyzer_endpoint: str
    analyzer_api_key: str
    analyzer_model: str
    analyzer_timeout_seconds: float
    config_encryption_key: str
    analyzer_workers: int
    agent_runtime_trace_path: str
    agent_runtime_concurrency: int
    agent_runtime_scope_concurrency: int
    agent_runtime_max_pending: int
    agent_runtime_task_timeout_seconds: float
    monitor_turn_timeout_seconds: float
    agent_runtime_max_attempts: int
    agent_runtime_retry_base_seconds: float
    agent_runtime_retry_max_seconds: float
    agent_runtime_circuit_failures: int
    agent_runtime_circuit_recovery_seconds: float
    diagnostic_retention_days: int
    helper_evidence_request_ttl_seconds: int
    helper_evidence_lease_seconds: int
    helper_evidence_attachment_lease_seconds: int
    helper_evidence_response_ttl_seconds: int
    helper_evidence_terminal_retention_days: int
    helper_evidence_registration_retention_days: int
    helper_evidence_cleanup_interval_seconds: int
    event_batch_limit: int
    event_batch_bytes: int
    incident_batch_limit: int
    incident_batch_bytes: int
    incident_analysis_cooldown_seconds: int
    incident_rate_per_minute: int
    incident_rate_burst: int
    incident_evidence_fragment_bytes: int
    incident_investigation_total_bytes: int
    source_agent_lease_seconds: int
    source_agent_registration_ttl_seconds: int
    source_agent_poll_max_wait_seconds: int
    source_agent_max_attempts: int
    source_investigation_reconcile_seconds: int
    source_investigation_reconcile_batch_size: int

    def allows_legacy_source_agent_token(self) -> bool:
        """Only explicit local/test environments may use the shared root token."""

        return self.environment.strip().lower() in {
            "local",
            "test",
            "testing",
            "dev",
            "development",
        }

    @classmethod
    def from_env(cls) -> "Settings":
        return cls(
            environment=os.getenv("RUN_OBSERVER_ENVIRONMENT", "local").strip() or "local",
            ingest_token=os.getenv("RUN_OBSERVER_INGEST_TOKEN", "").strip(),
            internal_token=os.getenv("RUN_OBSERVER_INTERNAL_TOKEN", "").strip(),
            source_agent_token=os.getenv("RUN_OBSERVER_SOURCE_AGENT_TOKEN", "").strip(),
            mysql_host=os.getenv("RUN_OBSERVER_MYSQL_HOST", os.getenv("MYSQL_HOST", "127.0.0.1")).strip(),
            mysql_port=_read_int("RUN_OBSERVER_MYSQL_PORT", 3306, minimum=1, maximum=65535),
            mysql_user=os.getenv("RUN_OBSERVER_MYSQL_USER", os.getenv("MYSQL_USER", "tos_observer")).strip(),
            mysql_password=os.getenv("RUN_OBSERVER_MYSQL_PASSWORD", os.getenv("MYSQL_PASSWORD", "")),
            mysql_database=os.getenv("RUN_OBSERVER_MYSQL_DATABASE", "tos_run_observer").strip(),
            mysql_connect_timeout_seconds=_read_int(
                "RUN_OBSERVER_MYSQL_CONNECT_TIMEOUT_SECONDS", 5, minimum=1, maximum=30
            ),
            mysql_pool_size=_read_int("RUN_OBSERVER_MYSQL_POOL_SIZE", 16, minimum=2, maximum=64),
            initialize_schema=_read_bool("RUN_OBSERVER_INITIALIZE_SCHEMA", True),
            ingest_source_system=os.getenv("RUN_OBSERVER_INGEST_SOURCE_SYSTEM", "").strip(),
            analyzer_provider=os.getenv("RUN_OBSERVER_ANALYZER_PROVIDER", "rules").strip().lower(),
            analyzer_endpoint=os.getenv("RUN_OBSERVER_ANALYZER_ENDPOINT", "").strip(),
            analyzer_api_key=os.getenv("RUN_OBSERVER_ANALYZER_API_KEY", "").strip(),
            analyzer_model=os.getenv("RUN_OBSERVER_ANALYZER_MODEL", "").strip(),
            analyzer_timeout_seconds=_read_float(
                "RUN_OBSERVER_ANALYZER_TIMEOUT_SECONDS", 12.0, minimum=1.0, maximum=120.0
            ),
            config_encryption_key=os.getenv("RUN_OBSERVER_CONFIG_ENCRYPTION_KEY", "").strip(),
            analyzer_workers=_read_int("RUN_OBSERVER_ANALYZER_WORKERS", 4, minimum=1, maximum=16),
            agent_runtime_trace_path=os.getenv("RUN_OBSERVER_AGENT_RUNTIME_TRACE_PATH", ":memory:").strip()
            or ":memory:",
            agent_runtime_concurrency=_read_int(
                "RUN_OBSERVER_AGENT_RUNTIME_CONCURRENCY", 4, minimum=1, maximum=32
            ),
            agent_runtime_scope_concurrency=_read_int(
                "RUN_OBSERVER_AGENT_RUNTIME_SCOPE_CONCURRENCY", 1, minimum=1, maximum=8
            ),
            agent_runtime_max_pending=_read_int(
                "RUN_OBSERVER_AGENT_RUNTIME_MAX_PENDING", 256, minimum=1, maximum=10_000
            ),
            agent_runtime_task_timeout_seconds=_read_float(
                "RUN_OBSERVER_AGENT_RUNTIME_TASK_TIMEOUT_SECONDS", 30.0, minimum=1.0, maximum=600.0
            ),
            # Monitor turns may include several model decisions plus one
            # bounded Helper evidence round-trip.  Keep this separate from
            # the short incident-analysis budget so a slow attachment upload
            # cannot recreate the former hard-coded 45 second failure.
            monitor_turn_timeout_seconds=_read_float(
                "RUN_OBSERVER_MONITOR_TURN_TIMEOUT_SECONDS",
                180.0,
                minimum=60.0,
                maximum=900.0,
            ),
            agent_runtime_max_attempts=_read_int(
                "RUN_OBSERVER_AGENT_RUNTIME_MAX_ATTEMPTS", 3, minimum=1, maximum=8
            ),
            agent_runtime_retry_base_seconds=_read_float(
                "RUN_OBSERVER_AGENT_RUNTIME_RETRY_BASE_SECONDS", 0.5, minimum=0.0, maximum=30.0
            ),
            agent_runtime_retry_max_seconds=_read_float(
                "RUN_OBSERVER_AGENT_RUNTIME_RETRY_MAX_SECONDS", 8.0, minimum=0.0, maximum=120.0
            ),
            agent_runtime_circuit_failures=_read_int(
                "RUN_OBSERVER_AGENT_RUNTIME_CIRCUIT_FAILURES", 3, minimum=1, maximum=100
            ),
            agent_runtime_circuit_recovery_seconds=_read_float(
                "RUN_OBSERVER_AGENT_RUNTIME_CIRCUIT_RECOVERY_SECONDS", 30.0, minimum=1.0, maximum=600.0
            ),
            diagnostic_retention_days=_read_int(
                "RUN_OBSERVER_DIAGNOSTIC_RETENTION_DAYS", 30, minimum=1, maximum=365
            ),
            helper_evidence_request_ttl_seconds=_read_int(
                "RUN_OBSERVER_HELPER_EVIDENCE_REQUEST_TTL_SECONDS",
                86_400,
                minimum=120,
                maximum=604_800,
            ),
            helper_evidence_lease_seconds=_read_int(
                "RUN_OBSERVER_HELPER_EVIDENCE_LEASE_SECONDS", 45, minimum=15, maximum=600
            ),
            helper_evidence_attachment_lease_seconds=_read_int(
                "RUN_OBSERVER_HELPER_EVIDENCE_ATTACHMENT_LEASE_SECONDS",
                600,
                minimum=60,
                maximum=1_800,
            ),
            helper_evidence_response_ttl_seconds=_read_int(
                "RUN_OBSERVER_HELPER_EVIDENCE_RESPONSE_TTL_SECONDS",
                86_400,
                minimum=120,
                maximum=604_800,
            ),
            helper_evidence_terminal_retention_days=_read_int(
                "RUN_OBSERVER_HELPER_EVIDENCE_TERMINAL_RETENTION_DAYS",
                7,
                minimum=1,
                maximum=90,
            ),
            helper_evidence_registration_retention_days=_read_int(
                "RUN_OBSERVER_HELPER_REGISTRATION_RETENTION_DAYS",
                7,
                minimum=1,
                maximum=90,
            ),
            helper_evidence_cleanup_interval_seconds=_read_int(
                "RUN_OBSERVER_HELPER_EVIDENCE_CLEANUP_INTERVAL_SECONDS",
                60,
                minimum=5,
                maximum=3_600,
            ),
            event_batch_limit=_read_int("RUN_OBSERVER_EVENT_BATCH_LIMIT", 100, minimum=1, maximum=500),
            event_batch_bytes=_read_int(
                "RUN_OBSERVER_EVENT_BATCH_BYTES", 262_144, minimum=16_384, maximum=1_048_576
            ),
            incident_batch_limit=_read_int(
                "RUN_OBSERVER_INCIDENT_BATCH_LIMIT", 100, minimum=1, maximum=200
            ),
            incident_batch_bytes=_read_int(
                "RUN_OBSERVER_INCIDENT_BATCH_BYTES", 2_097_152, minimum=65_536, maximum=16_777_216
            ),
            incident_analysis_cooldown_seconds=_read_int(
                "RUN_OBSERVER_INCIDENT_ANALYSIS_COOLDOWN_SECONDS",
                900,
                minimum=0,
                maximum=86_400,
            ),
            incident_rate_per_minute=_read_int(
                "RUN_OBSERVER_INCIDENT_RATE_PER_MINUTE", 1_200, minimum=1, maximum=1_000_000
            ),
            incident_rate_burst=_read_int(
                "RUN_OBSERVER_INCIDENT_RATE_BURST", 300, minimum=1, maximum=100_000
            ),
            incident_evidence_fragment_bytes=_read_int(
                "RUN_OBSERVER_INCIDENT_EVIDENCE_FRAGMENT_BYTES",
                2_097_152,
                minimum=65_536,
                maximum=8_388_608,
            ),
            incident_investigation_total_bytes=_read_int(
                "RUN_OBSERVER_INCIDENT_INVESTIGATION_TOTAL_BYTES",
                134_217_728,
                minimum=2_097_152,
                maximum=268_435_456,
            ),
            source_agent_lease_seconds=_read_int(
                "RUN_OBSERVER_SOURCE_AGENT_LEASE_SECONDS", 60, minimum=15, maximum=600
            ),
            source_agent_registration_ttl_seconds=_read_int(
                "RUN_OBSERVER_SOURCE_AGENT_REGISTRATION_TTL_SECONDS",
                600,
                minimum=60,
                maximum=3600,
            ),
            source_agent_poll_max_wait_seconds=_read_int(
                "RUN_OBSERVER_SOURCE_AGENT_POLL_MAX_WAIT_SECONDS",
                25,
                minimum=0,
                maximum=25,
            ),
            source_agent_max_attempts=_read_int(
                "RUN_OBSERVER_SOURCE_AGENT_MAX_ATTEMPTS", 20, minimum=1, maximum=100
            ),
            source_investigation_reconcile_seconds=_read_int(
                "RUN_OBSERVER_SOURCE_INVESTIGATION_RECONCILE_SECONDS",
                30,
                minimum=5,
                maximum=3_600,
            ),
            source_investigation_reconcile_batch_size=_read_int(
                "RUN_OBSERVER_SOURCE_INVESTIGATION_RECONCILE_BATCH_SIZE",
                200,
                minimum=1,
                maximum=2_000,
            ),
        )

    def validate_runtime_secrets(self) -> None:
        if not self.ingest_token:
            raise RuntimeError("RUN_OBSERVER_INGEST_TOKEN is required")
        if not self.internal_token:
            raise RuntimeError("RUN_OBSERVER_INTERNAL_TOKEN is required")
        if self.ingest_token == self.internal_token:
            raise RuntimeError("Run Observer ingest and internal tokens must be different")
        if self.source_agent_token and self.source_agent_token in {
            self.ingest_token,
            self.internal_token,
        }:
            raise RuntimeError("Run Observer source-agent token must be distinct")
        if (
            self.source_agent_token
            and not self.allows_legacy_source_agent_token()
            and len(self.source_agent_token.encode("utf-8")) < 32
        ):
            raise RuntimeError(
                "RUN_OBSERVER_SOURCE_AGENT_TOKEN must contain at least 32 bytes "
                "when used as the production Source Agent signing key"
            )

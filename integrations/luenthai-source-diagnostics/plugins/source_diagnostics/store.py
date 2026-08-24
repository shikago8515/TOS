"""Profile-scoped durable store for connections and isolated investigations."""

from __future__ import annotations

import json
import os
import sqlite3
import threading
import time
import uuid
from pathlib import Path
from typing import Any

from .contracts import AnalysisOutcome, ConnectionConfig, WorkspaceConfig
from .job_contract import failure_evidence, isolation_hash, job_scope, job_subject
from .vault import SecretVault


def _now() -> float:
    return time.time()


def _default_state_dir() -> Path:
    """仅在宿主运行时需要默认目录时加载 Hermes 私有模块。"""
    configured_home = os.environ.get("HERMES_HOME", "").strip()
    if configured_home:
        return Path(configured_home).expanduser() / "source-diagnostics"

    from hermes_constants import get_hermes_home

    return Path(get_hermes_home()) / "source-diagnostics"


def _cloud_snapshot(job: dict[str, Any]) -> dict[str, Any]:
    raw = job.get("cloudAnalysis")
    snapshot = dict(raw) if isinstance(raw, dict) else {}
    for key in (
        "error", "errorSummary", "evidenceSummary", "failureChain",
        "failureSteps", "executionSteps", "timeline", "partialReason",
        "canonicalRunKey", "subjectRef", "scope", "references",
        "evidenceFiles",
    ):
        if key in job and key not in snapshot:
            snapshot[key] = job[key]
    cloud = job.get("cloudAnalysis")
    cloud_analysis = cloud if isinstance(cloud, dict) else {}
    evidence = failure_evidence(job)
    if "failureEvidence" in job or "failureEvidence" in cloud_analysis:
        snapshot["failureEvidence"] = evidence
    files = job.get("evidenceFiles")
    if isinstance(files, list):
        snapshot["evidenceFiles"] = [
            {
                key: item.get(key)
                for key in (
                    "fileId", "refId", "fileName", "role", "contentType", "size", "sha256",
                )
                if item.get(key) not in (None, "")
            }
            for item in files[:128]
            if isinstance(item, dict)
        ]
    # Bound durable local state. The cloud owns bulky artifacts; the desktop
    # keeps the diagnostic envelope and references, not unbounded log bodies.
    encoded = json.dumps(snapshot, ensure_ascii=False, default=str)
    if len(encoded) <= 1_000_000:
        return json.loads(encoded)
    return {
        "summary": str(snapshot.get("summary") or snapshot.get("errorSummary") or "")[:20_000],
        "truncated": True,
        "originalCharacters": len(encoded),
    }
class DiagnosticsStore:
    def __init__(self, state_dir: Path | None = None, vault: SecretVault | None = None):
        self.state_dir = state_dir or _default_state_dir()
        self.state_dir.mkdir(parents=True, exist_ok=True)
        self.db_path = self.state_dir / "source-diagnostics.sqlite3"
        # Tests can inject an in-memory vault. Production always keeps the
        # platform vault and must never silently downgrade after DPAPI fails.
        self.vault = vault or SecretVault(self.state_dir)
        self._lock = threading.RLock()
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path, timeout=10)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA foreign_keys=ON")
        return conn

    def _init_schema(self) -> None:
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS connections (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    base_url TEXT NOT NULL,
                    agent_id TEXT NOT NULL,
                    source_system TEXT NOT NULL DEFAULT 'tos',
                    environment_name TEXT NOT NULL DEFAULT 'production',
                    scope_kind TEXT NOT NULL DEFAULT 'tenant',
                    scope_id TEXT NOT NULL DEFAULT '',
                    enabled INTEGER NOT NULL DEFAULT 0,
                    allow_source_to_local_model INTEGER NOT NULL DEFAULT 0,
                    poll_seconds INTEGER NOT NULL DEFAULT 15,
                    workspaces_json TEXT NOT NULL DEFAULT '[]',
                    token_ciphertext TEXT NOT NULL DEFAULT '',
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS investigations (
                    session_id TEXT PRIMARY KEY,
                    connection_id TEXT NOT NULL,
                    job_id TEXT NOT NULL,
                    tenant_id TEXT NOT NULL DEFAULT '',
                    subject_kind TEXT NOT NULL DEFAULT '',
                    subject_key TEXT NOT NULL DEFAULT '',
                    source_system TEXT NOT NULL DEFAULT '',
                    environment_name TEXT NOT NULL DEFAULT '',
                    module_name TEXT NOT NULL DEFAULT '',
                    scope_kind TEXT NOT NULL DEFAULT '',
                    scope_id TEXT NOT NULL DEFAULT '',
                    fingerprint TEXT NOT NULL DEFAULT '',
                    run_id TEXT NOT NULL DEFAULT '',
                    canonical_run_key TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL,
                    mode TEXT NOT NULL DEFAULT '',
                    cloud_analysis_json TEXT NOT NULL DEFAULT '{}',
                    summary TEXT NOT NULL DEFAULT '',
                    confidence REAL NOT NULL DEFAULT 0,
                    proposal_json TEXT NOT NULL DEFAULT '{}',
                    result_json TEXT NOT NULL DEFAULT '{}',
                    source_refs_json TEXT NOT NULL DEFAULT '[]',
                    timeline_json TEXT NOT NULL DEFAULT '[]',
                    error TEXT NOT NULL DEFAULT '',
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL,
                    UNIQUE(connection_id, scope_kind, scope_id, subject_kind, subject_key, job_id)
                );
                CREATE INDEX IF NOT EXISTS ix_investigations_module_date
                  ON investigations(module_name, created_at DESC);
                CREATE TABLE IF NOT EXISTS source_diagnostics_meta (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );
                """
            )
            columns = {
                str(row[1]) for row in conn.execute("PRAGMA table_info(connections)").fetchall()
            }
            # Development builds used the misleading "remote" column name.
            # Preserve encrypted connection data while migrating to the
            # actual policy: source-aware inference is loopback-only.
            if "allow_source_to_local_model" not in columns:
                conn.execute(
                    "ALTER TABLE connections ADD COLUMN allow_source_to_local_model "
                    "INTEGER NOT NULL DEFAULT 0"
                )
                if "allow_source_to_remote_model" in columns:
                    conn.execute(
                        "UPDATE connections SET allow_source_to_local_model="
                        "allow_source_to_remote_model"
                    )
            for column, declaration in (
                ("source_system", "TEXT NOT NULL DEFAULT 'tos'"),
                ("environment_name", "TEXT NOT NULL DEFAULT 'production'"),
                ("scope_kind", "TEXT NOT NULL DEFAULT 'tenant'"),
                ("scope_id", "TEXT NOT NULL DEFAULT ''"),
            ):
                if column not in columns:
                    conn.execute(f"ALTER TABLE connections ADD COLUMN {column} {declaration}")
            investigation_columns = {
                str(row[1]) for row in conn.execute("PRAGMA table_info(investigations)").fetchall()
            }
            if "subject_kind" not in investigation_columns:
                conn.execute("ALTER TABLE investigations ADD COLUMN subject_kind TEXT NOT NULL DEFAULT ''")
            if "subject_key" not in investigation_columns:
                conn.execute("ALTER TABLE investigations ADD COLUMN subject_key TEXT NOT NULL DEFAULT ''")
            if "canonical_run_key" not in investigation_columns:
                conn.execute(
                    "ALTER TABLE investigations ADD COLUMN canonical_run_key TEXT NOT NULL DEFAULT ''"
                )
            if "result_json" not in investigation_columns:
                conn.execute(
                    "ALTER TABLE investigations ADD COLUMN result_json TEXT NOT NULL DEFAULT '{}'"
                )
            # This release makes loopback-only inference the normal source
            # diagnostics path. Upgrade existing TOS connections once so the
            # feature works after restart without asking users to reconfigure
            # every profile. The marker preserves any later manual opt-out.
            migration_key = "enable_loopback_model_for_existing_tos_connections_v1"
            migrated = conn.execute(
                "SELECT 1 FROM source_diagnostics_meta WHERE key=?",
                (migration_key,),
            ).fetchone()
            if migrated is None:
                conn.execute(
                    "UPDATE connections SET allow_source_to_local_model=1 "
                    "WHERE lower(source_system)='tos'"
                )
                conn.execute(
                    "INSERT INTO source_diagnostics_meta(key,value) VALUES (?,?)",
                    (migration_key, "completed"),
                )

    @staticmethod
    def _workspaces(raw: str) -> tuple[WorkspaceConfig, ...]:
        items = json.loads(raw or "[]")
        return tuple(
            WorkspaceConfig(
                alias=str(item.get("alias") or "").strip(),
                local_path=str(item.get("localPath") or "").strip(),
                modules=tuple(str(value).strip() for value in item.get("modules", []) if str(value).strip()),
            )
            for item in items
            if isinstance(item, dict) and item.get("alias") and item.get("localPath")
        )

    def _connection(self, row: sqlite3.Row) -> ConnectionConfig:
        return ConnectionConfig(
            id=row["id"], name=row["name"], base_url=row["base_url"], agent_id=row["agent_id"],
            source_system=row["source_system"], environment=row["environment_name"],
            scope_kind=row["scope_kind"], scope_id=row["scope_id"],
            enabled=bool(row["enabled"]),
            allow_source_to_local_model=bool(row["allow_source_to_local_model"]),
            poll_seconds=int(row["poll_seconds"]), has_token=bool(row["token_ciphertext"]),
            workspaces=self._workspaces(row["workspaces_json"]),
        )

    def list_connections(self) -> list[ConnectionConfig]:
        with self._connect() as conn:
            return [self._connection(row) for row in conn.execute("SELECT * FROM connections ORDER BY name, id")]

    def get_connection(self, connection_id: str) -> ConnectionConfig | None:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM connections WHERE id = ?", (connection_id,)).fetchone()
            return self._connection(row) if row else None

    def token(self, connection_id: str) -> str:
        with self._connect() as conn:
            row = conn.execute("SELECT token_ciphertext FROM connections WHERE id = ?", (connection_id,)).fetchone()
        if not row or not row["token_ciphertext"]:
            return ""
        return self.vault.decrypt(row["token_ciphertext"])

    def save_connection(self, payload: dict[str, Any]) -> ConnectionConfig:
        connection_id = str(payload.get("id") or uuid.uuid4()).strip()
        existing = self.get_connection(connection_id)
        token = str(payload.get("token") or "")
        with self._connect() as conn:
            old = conn.execute("SELECT token_ciphertext, created_at FROM connections WHERE id = ?", (connection_id,)).fetchone()
            ciphertext = old["token_ciphertext"] if old else ""
            if token:
                ciphertext = self.vault.encrypt(token)
            elif bool(payload.get("clearToken")):
                ciphertext = ""
            workspaces = payload.get("workspaces", [])
            encoded_workspaces = json.dumps(workspaces if isinstance(workspaces, list) else [], ensure_ascii=False)
            now = _now()
            conn.execute(
                """INSERT INTO connections
                   (id,name,base_url,agent_id,source_system,environment_name,scope_kind,scope_id,
                    enabled,allow_source_to_local_model,poll_seconds,workspaces_json,
                    token_ciphertext,created_at,updated_at)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                   ON CONFLICT(id) DO UPDATE SET name=excluded.name, base_url=excluded.base_url,
                    agent_id=excluded.agent_id, source_system=excluded.source_system,
                    environment_name=excluded.environment_name, scope_kind=excluded.scope_kind,
                    scope_id=excluded.scope_id, enabled=excluded.enabled,
                    allow_source_to_local_model=excluded.allow_source_to_local_model,
                    poll_seconds=excluded.poll_seconds, workspaces_json=excluded.workspaces_json,
                    token_ciphertext=excluded.token_ciphertext, updated_at=excluded.updated_at""",
                (
                    connection_id, str(payload.get("name") or (existing.name if existing else "Source observer")).strip(),
                    str(payload.get("baseUrl") or (existing.base_url if existing else "")).strip(),
                    str(payload.get("agentId") or (existing.agent_id if existing else f"luenthai-{uuid.uuid4().hex[:12]}")).strip(),
                    str(payload.get("sourceSystem") or (existing.source_system if existing else "tos")).strip(),
                    str(payload.get("environment") or (existing.environment if existing else "production")).strip(),
                    str(payload.get("scopeKind") or (existing.scope_kind if existing else "tenant")).strip(),
                    str(payload.get("scopeId") or (existing.scope_id if existing else "")).strip(),
                    int(bool(payload.get("enabled", existing.enabled if existing else False))),
                    int(bool(payload.get("allowSourceToLocalModel", existing.allow_source_to_local_model if existing else True))),
                    min(300, max(5, int(payload.get("pollSeconds", existing.poll_seconds if existing else 15)))),
                    encoded_workspaces, ciphertext, old["created_at"] if old else now, now,
                ),
            )
        saved = self.get_connection(connection_id)
        assert saved is not None
        return saved

    def create_investigation(self, connection_id: str, job: dict[str, Any]) -> str:
        scope = job_scope(job)
        subject = job_subject(job)
        tenant = scope.id if scope.kind == "tenant" else ""
        job_id = str(job.get("jobId") or job.get("id") or "")
        with self._connect() as conn:
            found = conn.execute(
                "SELECT session_id FROM investigations WHERE connection_id=? AND scope_kind=? "
                "AND scope_id=? AND subject_kind=? AND subject_key=? AND job_id=?",
                (connection_id, scope.kind, scope.id, subject.kind, subject.key, job_id),
            ).fetchone()
            if found:
                return found["session_id"]
            isolation_key = isolation_hash(connection_id, job)
            session_id = f"srcdiag:{isolation_key}:{uuid.uuid4().hex[:12]}"
            now = _now()
            conn.execute(
                """INSERT INTO investigations
                (session_id,connection_id,job_id,tenant_id,subject_kind,subject_key,source_system,environment_name,module_name,
                 scope_kind,scope_id,fingerprint,run_id,canonical_run_key,status,cloud_analysis_json,timeline_json,created_at,updated_at)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (session_id, connection_id, job_id, tenant, subject.kind, subject.key, str(job.get("sourceSystem") or ""),
                 str(job.get("environment") or job.get("environmentName") or ""), str(job.get("module") or job.get("moduleName") or "unknown"),
                 scope.kind, scope.id, subject.fingerprint, subject.run_id,
                 subject.canonical_run_key,
                 "queued", json.dumps(_cloud_snapshot(job), ensure_ascii=False),
                 json.dumps([{"kind": "cloud", "status": "received", "at": now}], ensure_ascii=False), now, now),
            )
        return session_id

    def update_status(self, session_id: str, status: str, event: dict[str, Any] | None = None, error: str = "") -> None:
        with self._connect() as conn:
            row = conn.execute("SELECT timeline_json FROM investigations WHERE session_id=?", (session_id,)).fetchone()
            timeline = json.loads(row["timeline_json"] or "[]") if row else []
            if event:
                timeline.append({**event, "at": event.get("at", _now())})
            conn.execute(
                "UPDATE investigations SET status=?, timeline_json=?, error=?, updated_at=? WHERE session_id=?",
                (status, json.dumps(timeline, ensure_ascii=False), error[:4000], _now(), session_id),
            )

    def record_evidence(self, session_id: str, documents: list[dict[str, Any]]) -> None:
        """Persist the verification manifest, never downloaded file bodies."""

        manifest = []
        for item in documents[:129]:
            manifest.append({
                key: item.get(key)
                for key in (
                    "fileId", "fileName", "role", "contentType", "size", "sha256",
                    "parser", "status", "error",
                )
                if item.get(key) not in (None, "")
            })
        with self._connect() as conn:
            row = conn.execute(
                "SELECT cloud_analysis_json FROM investigations WHERE session_id=?",
                (session_id,),
            ).fetchone()
            snapshot = json.loads(row["cloud_analysis_json"] or "{}") if row else {}
            snapshot["localEvidenceManifest"] = manifest
            conn.execute(
                "UPDATE investigations SET cloud_analysis_json=?, updated_at=? WHERE session_id=?",
                (json.dumps(snapshot, ensure_ascii=False), _now(), session_id),
            )

    def complete(self, session_id: str, outcome: AnalysisOutcome) -> None:
        cloud_result = outcome.cloud_dict()
        with self._connect() as conn:
            row = conn.execute("SELECT timeline_json FROM investigations WHERE session_id=?", (session_id,)).fetchone()
            timeline = json.loads(row["timeline_json"] or "[]") if row else []
            timeline.extend(outcome.timeline)
            timeline.append({"kind": "conclusion", "status": "completed", "at": _now()})
            conn.execute(
                """UPDATE investigations SET status='completed', mode=?, summary=?, confidence=?,
                   proposal_json=?, result_json=?, source_refs_json=?, timeline_json=?, error='', updated_at=? WHERE session_id=?""",
                (outcome.mode, outcome.summary, outcome.confidence,
                 json.dumps(cloud_result["proposal"], ensure_ascii=False),
                 json.dumps(cloud_result, ensure_ascii=False),
                 json.dumps([ref.cloud_dict() for ref in outcome.source_refs], ensure_ascii=False),
                 json.dumps(timeline, ensure_ascii=False), _now(), session_id),
            )

    @staticmethod
    def _investigation(row: sqlite3.Row) -> dict[str, Any]:
        cloud_analysis = json.loads(row["cloud_analysis_json"] or "{}")
        if "failureEvidence" in cloud_analysis:
            cloud_analysis["failureEvidence"] = failure_evidence(
                {"failureEvidence": cloud_analysis["failureEvidence"]}
            )
        result = json.loads(row["result_json"] or "{}") if "result_json" in row.keys() else {}
        return {
            "sessionId": row["session_id"], "connectionId": row["connection_id"], "jobId": row["job_id"],
            "tenantId": row["tenant_id"], "subjectKind": row["subject_kind"],
            "subjectKey": row["subject_key"],
            "sourceSystem": row["source_system"], "environment": row["environment_name"],
            "module": row["module_name"], "scopeKind": row["scope_kind"], "scopeId": row["scope_id"],
            "fingerprint": row["fingerprint"], "runId": row["run_id"],
            "canonicalRunKey": row["canonical_run_key"], "status": row["status"], "mode": row["mode"],
            "cloudAnalysis": cloud_analysis,
            "failureEvidence": cloud_analysis.get("failureEvidence", {}),
            "evidenceFiles": cloud_analysis.get("evidenceFiles", []),
            "summary": row["summary"],
            "confidence": row["confidence"], "proposal": json.loads(row["proposal_json"] or "{}"),
            "resultMode": str(result.get("resultMode") or "review"),
            "executedByLocalAgent": result.get("executedByLocalAgent") is True,
            "executionStatus": str(result.get("executionStatus") or "review_only"),
            "changeSummary": str(result.get("changeSummary") or ""),
            "verificationSummary": str(result.get("verificationSummary") or ""),
            "verificationPassed": result.get("verificationPassed") is True,
            "sourceRefs": json.loads(row["source_refs_json"] or "[]"), "timeline": json.loads(row["timeline_json"] or "[]"),
            "error": row["error"], "createdAt": row["created_at"], "updatedAt": row["updated_at"],
        }

    @staticmethod
    def _investigation_where(
        module: str = "",
        date_from: float = 0,
        date_to: float = 0,
        *,
        connection_id: str = "",
        source_system: str = "",
        environment: str = "",
        scope_kind: str = "",
        scope_id: str = "",
    ) -> tuple[str, list[Any]]:
        where: list[str] = ["1=1"]
        params: list[Any] = []
        filters = (
            ("module_name", module),
            ("connection_id", connection_id),
            ("source_system", source_system),
            ("environment_name", environment),
            ("scope_kind", scope_kind),
            ("scope_id", scope_id),
        )
        for column, value in filters:
            if value:
                where.append(f"{column}=?")
                params.append(value)
        if date_from:
            where.append("created_at>=?")
            params.append(date_from)
        if date_to:
            where.append("created_at<=?")
            params.append(date_to)
        return " AND ".join(where), params

    def list_investigations(
        self,
        module: str = "",
        date_from: float = 0,
        date_to: float = 0,
        *,
        connection_id: str = "",
        source_system: str = "",
        environment: str = "",
        scope_kind: str = "",
        scope_id: str = "",
        offset: int = 0,
        limit: int | None = None,
    ) -> list[dict[str, Any]]:
        where, params = self._investigation_where(
            module,
            date_from,
            date_to,
            connection_id=connection_id,
            source_system=source_system,
            environment=environment,
            scope_kind=scope_kind,
            scope_id=scope_id,
        )
        paging = ""
        if limit is not None:
            paging = " LIMIT ? OFFSET ?"
            params.extend((max(1, limit), max(0, offset)))
        with self._connect() as conn:
            rows = conn.execute(
                f"SELECT * FROM investigations WHERE {where} "
                f"ORDER BY created_at DESC, session_id DESC{paging}",
                params,
            ).fetchall()
        return [self._investigation(row) for row in rows]

    def investigation_count(self, **filters: Any) -> int:
        where, params = self._investigation_where(**filters)
        with self._connect() as conn:
            row = conn.execute(
                f"SELECT COUNT(*) AS total FROM investigations WHERE {where}", params
            ).fetchone()
        return int(row["total"] if row else 0)

    def investigation_modules(self, **filters: Any) -> list[dict[str, Any]]:
        where, params = self._investigation_where(**filters)
        with self._connect() as conn:
            rows = conn.execute(
                f"SELECT module_name, COUNT(*) AS total FROM investigations WHERE {where} "
                "GROUP BY module_name ORDER BY module_name",
                params,
            ).fetchall()
        return [{"name": row["module_name"], "count": int(row["total"])} for row in rows]

    def get_investigation(self, session_id: str) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM investigations WHERE session_id=?", (session_id,)).fetchone()
        return self._investigation(row) if row else None

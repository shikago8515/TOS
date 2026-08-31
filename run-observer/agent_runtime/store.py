from __future__ import annotations

import json
import re
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Protocol

from .models import AgentTask, TaskStatus


_SENSITIVE_KEY = re.compile(r"password|passwd|secret|token|api[-_]?key|cookie|authorization", re.I)
_BEARER = re.compile(r"(?i)bearer\s+[a-z0-9._~+/=-]+")
_SAFE_TOKEN_COUNT_KEYS = frozenset(
    {"promptTokens", "completionTokens", "totalTokens"}
)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _redact(value: Any) -> Any:
    if isinstance(value, dict):
        output: dict[str, Any] = {}
        for key, item in value.items():
            normalized_key = str(key)
            if (
                normalized_key in _SAFE_TOKEN_COUNT_KEYS
                and isinstance(item, int)
                and not isinstance(item, bool)
                and 0 <= item <= 100_000_000
            ):
                # Model accounting counters are not credentials. Only exact,
                # bounded integer keys are exempt; strings and every other
                # token-like key remain redacted.
                output[normalized_key] = item
            else:
                output[normalized_key] = (
                    "[redacted]"
                    if _SENSITIVE_KEY.search(normalized_key)
                    else _redact(item)
                )
        return output
    if isinstance(value, (list, tuple)):
        return [_redact(item) for item in value]
    if isinstance(value, str):
        return _BEARER.sub("Bearer [redacted]", value)
    return value


def _json(value: Any) -> str:
    return json.dumps(_redact(value), ensure_ascii=False, default=str, sort_keys=True)


class RuntimeStore(Protocol):
    def initialize(self) -> None: ...
    def create_task(self, task: AgentTask) -> None: ...
    def set_task_running(self, task_id: str) -> None: ...
    def finish_task(
        self, task_id: str, status: TaskStatus, result: dict[str, Any] | None, error: dict[str, Any] | None
    ) -> None: ...
    def start_attempt(self, task_id: str, attempt: int, provider: str) -> None: ...
    def finish_attempt(
        self,
        task_id: str,
        attempt: int,
        status: str,
        duration_ms: float,
        error_code: str = "",
        retryable: bool = False,
    ) -> None: ...
    def append_event(self, task_id: str, trace_id: str, event_type: str, details: dict[str, Any]) -> None: ...
    def get_task(self, task_id: str) -> dict[str, Any] | None: ...
    def list_tasks(self, *, correlation_id: str = "", limit: int = 100) -> list[dict[str, Any]]: ...
    def list_attempts(self, task_id: str) -> list[dict[str, Any]]: ...
    def list_events(self, task_id: str) -> list[dict[str, Any]]: ...
    def close(self) -> None: ...


class SQLiteRuntimeStore:
    """Small local durable store suitable for one helper installation."""

    def __init__(self, path: str | Path) -> None:
        self.path = str(path)
        self._connection: sqlite3.Connection | None = None
        self._lock = threading.RLock()

    def initialize(self) -> None:
        with self._lock:
            if self._connection is not None:
                return
            if self.path != ":memory:":
                Path(self.path).expanduser().resolve().parent.mkdir(parents=True, exist_ok=True)
            connection = sqlite3.connect(self.path, check_same_thread=False)
            connection.row_factory = sqlite3.Row
            # One connection guarded by ``_lock`` already serializes local
            # writes. DELETE mode avoids lingering -wal/-shm files racing a
            # Windows portable helper shutdown or temporary-directory cleanup.
            connection.execute("PRAGMA journal_mode=DELETE")
            connection.execute("PRAGMA busy_timeout=5000")
            connection.execute("PRAGMA foreign_keys=ON")
            connection.executescript(
                """
                CREATE TABLE IF NOT EXISTS runtime_tasks (
                    task_id TEXT PRIMARY KEY,
                    trace_id TEXT NOT NULL,
                    correlation_id TEXT NOT NULL,
                    scope_id TEXT NOT NULL,
                    provider TEXT NOT NULL,
                    status TEXT NOT NULL,
                    payload_json TEXT NOT NULL,
                    result_json TEXT,
                    error_json TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS runtime_attempts (
                    task_id TEXT NOT NULL,
                    attempt INTEGER NOT NULL,
                    provider TEXT NOT NULL,
                    status TEXT NOT NULL,
                    started_at TEXT NOT NULL,
                    finished_at TEXT,
                    duration_ms REAL,
                    error_code TEXT NOT NULL DEFAULT '',
                    retryable INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY (task_id, attempt),
                    FOREIGN KEY (task_id) REFERENCES runtime_tasks(task_id)
                );
                CREATE TABLE IF NOT EXISTS runtime_events (
                    event_id INTEGER PRIMARY KEY AUTOINCREMENT,
                    task_id TEXT NOT NULL,
                    trace_id TEXT NOT NULL,
                    event_type TEXT NOT NULL,
                    details_json TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (task_id) REFERENCES runtime_tasks(task_id)
                );
                CREATE INDEX IF NOT EXISTS idx_runtime_tasks_trace ON runtime_tasks(trace_id);
                CREATE INDEX IF NOT EXISTS idx_runtime_events_task ON runtime_events(task_id, event_id);
                """
            )
            connection.commit()
            self._connection = connection

    def _db(self) -> sqlite3.Connection:
        if self._connection is None:
            raise RuntimeError("store is not initialized")
        return self._connection

    def create_task(self, task: AgentTask) -> None:
        now = _now()
        with self._lock:
            self._db().execute(
                "INSERT INTO runtime_tasks VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)",
                (
                    task.task_id,
                    task.trace_id,
                    task.correlation_id,
                    task.scope_id,
                    task.provider,
                    TaskStatus.QUEUED.value,
                    _json({"payload": task.payload, "metadata": task.metadata}),
                    now,
                    now,
                ),
            )
            self._db().commit()

    def set_task_running(self, task_id: str) -> None:
        with self._lock:
            self._db().execute(
                "UPDATE runtime_tasks SET status = ?, updated_at = ? WHERE task_id = ?",
                (TaskStatus.RUNNING.value, _now(), task_id),
            )
            self._db().commit()

    def finish_task(
        self, task_id: str, status: TaskStatus, result: dict[str, Any] | None, error: dict[str, Any] | None
    ) -> None:
        with self._lock:
            self._db().execute(
                "UPDATE runtime_tasks SET status = ?, result_json = ?, error_json = ?, updated_at = ? WHERE task_id = ?",
                (status.value, _json(result) if result is not None else None, _json(error) if error else None, _now(), task_id),
            )
            self._db().commit()

    def start_attempt(self, task_id: str, attempt: int, provider: str) -> None:
        with self._lock:
            self._db().execute(
                "INSERT INTO runtime_attempts(task_id, attempt, provider, status, started_at) VALUES (?, ?, ?, ?, ?)",
                (task_id, attempt, provider, "running", _now()),
            )
            self._db().commit()

    def finish_attempt(
        self,
        task_id: str,
        attempt: int,
        status: str,
        duration_ms: float,
        error_code: str = "",
        retryable: bool = False,
    ) -> None:
        with self._lock:
            self._db().execute(
                """UPDATE runtime_attempts
                   SET status = ?, finished_at = ?, duration_ms = ?, error_code = ?, retryable = ?
                   WHERE task_id = ? AND attempt = ?""",
                (status, _now(), duration_ms, error_code, int(retryable), task_id, attempt),
            )
            self._db().commit()

    def append_event(self, task_id: str, trace_id: str, event_type: str, details: dict[str, Any]) -> None:
        with self._lock:
            self._db().execute(
                "INSERT INTO runtime_events(task_id, trace_id, event_type, details_json, created_at) VALUES (?, ?, ?, ?, ?)",
                (task_id, trace_id, event_type, _json(details), _now()),
            )
            self._db().commit()

    def get_task(self, task_id: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._db().execute("SELECT * FROM runtime_tasks WHERE task_id = ?", (task_id,)).fetchone()
        return self._task_row(row) if row else None

    def list_tasks(self, *, correlation_id: str = "", limit: int = 100) -> list[dict[str, Any]]:
        bounded_limit = min(1_000, max(1, limit))
        with self._lock:
            if correlation_id:
                rows = self._db().execute(
                    "SELECT * FROM runtime_tasks WHERE correlation_id = ? ORDER BY created_at DESC LIMIT ?",
                    (correlation_id, bounded_limit),
                ).fetchall()
            else:
                rows = self._db().execute(
                    "SELECT * FROM runtime_tasks ORDER BY created_at DESC LIMIT ?", (bounded_limit,)
                ).fetchall()
        return [self._task_row(row) for row in rows]

    def list_attempts(self, task_id: str) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._db().execute(
                "SELECT * FROM runtime_attempts WHERE task_id = ? ORDER BY attempt", (task_id,)
            ).fetchall()
        return [dict(row) for row in rows]

    def list_events(self, task_id: str) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._db().execute(
                "SELECT * FROM runtime_events WHERE task_id = ? ORDER BY event_id", (task_id,)
            ).fetchall()
        return [dict(row) | {"details": json.loads(row["details_json"])} for row in rows]

    @staticmethod
    def _task_row(row: sqlite3.Row) -> dict[str, Any]:
        value = dict(row)
        value["payload"] = json.loads(value.pop("payload_json"))
        value["result"] = json.loads(value.pop("result_json")) if value.get("result_json") else None
        value.pop("result_json", None)
        value["error"] = json.loads(value.pop("error_json")) if value.get("error_json") else None
        value.pop("error_json", None)
        return value

    def close(self) -> None:
        with self._lock:
            if self._connection is not None:
                self._connection.commit()
                self._connection.close()
                self._connection = None

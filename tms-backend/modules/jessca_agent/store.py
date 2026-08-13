from __future__ import annotations

import hashlib
import json
import secrets
import sqlite3
import uuid
from collections.abc import Iterator, Mapping, Sequence
from contextlib import closing, contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal, TypeAlias

from .planner import PlanningResult
from .schemas import AgentPlan, InputInspection, StoredInput


AgentRunStatus = Literal[
    "draft",
    "inspecting",
    "planning",
    "awaiting_confirmation",
    "blocked",
    "confirmed",
    "running",
    "succeeded",
    "failed",
    "cancelled",
]
AgentFailureCode: TypeAlias = Literal[
    "execution_failed",
    "model_unavailable",
    "invalid_input",
    "interrupted_execution",
]

_MAX_PUBLIC_ERROR_LENGTH = 120
_PUBLIC_ERROR_MESSAGES: dict[AgentFailureCode, str] = {
    "execution_failed": "本地执行失败，请创建新任务重试。",
    "model_unavailable": "本地模型服务不可用，请稍后重试。",
    "invalid_input": "输入文件无效，请创建新任务后重新上传。",
    "interrupted_execution": "上次本地执行被中断，请创建新任务重试。",
}

_RUN_TABLE_DDL = """
CREATE TABLE IF NOT EXISTS agent_runs (
  run_id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  goal TEXT NOT NULL,
  plan_version INTEGER NOT NULL DEFAULT 0,
  input_set_json TEXT NOT NULL DEFAULT '[]',
  inspection_json TEXT,
  plan_json TEXT,
  model_name TEXT,
  model_duration_ms INTEGER,
  repair_count INTEGER NOT NULL DEFAULT 0,
  confirmation_token_digest TEXT,
  confirmed_at TEXT,
  result_json TEXT,
  public_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)
"""

_EVENT_TABLE_DDL = """
CREATE TABLE IF NOT EXISTS agent_run_events (
  event_id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
)
"""

_EVENT_STATUSES = frozenset({
    "draft",
    "inspecting",
    "planning",
    "awaiting_confirmation",
    "blocked",
    "confirmed",
    "running",
    "succeeded",
    "failed",
    "cancelled",
})


class AgentRunStoreError(ValueError):
    """Jessca Agent 运行记录操作失败。"""


class RunNotFoundError(AgentRunStoreError):
    """指定的运行记录不存在。"""


class InvalidStateTransitionError(AgentRunStoreError):
    """当前运行状态不允许请求的操作。"""


class StalePlanError(AgentRunStoreError):
    """客户端使用的规划版本已经过期。"""


class InvalidConfirmationTokenError(AgentRunStoreError):
    """确认令牌无效。"""


class InvalidFailureCodeError(AgentRunStoreError):
    """失败原因必须是受控的公开错误码。"""


@dataclass(frozen=True)
class AgentExecutionResult:
    """受控执行器返回、可保存为运行结果的公共字段。"""

    output_filename: str
    response_payload: dict[str, object]


@dataclass(frozen=True)
class AgentRun:
    run_id: str
    status: AgentRunStatus
    goal: str
    plan_version: int
    inputs: tuple[StoredInput, ...]
    inspection: InputInspection | None
    plan: AgentPlan | None
    model_name: str | None
    model_duration_ms: int | None
    repair_count: int
    confirmed_at: str | None
    result: AgentExecutionResult | None
    public_error: str | None
    created_at: str
    updated_at: str


@dataclass(frozen=True)
class ConfirmationChallenge:
    run: AgentRun
    confirmation_token: str | None

    @property
    def plan_version(self) -> int:
        return self.run.plan_version


@dataclass(frozen=True)
class ConfirmedRun:
    run: AgentRun


class AgentRunStore:
    """用于 Jessca Agent 单次运行和确认门的本地 SQLite 存储。"""

    def __init__(self, database_path: Path) -> None:
        self._database_path = Path(database_path)
        self._database_path.parent.mkdir(parents=True, exist_ok=True)
        self._initialize_schema()

    def create_run(
        self,
        goal: str,
        *,
        run_id: str | None = None,
        inputs: Sequence[StoredInput] = (),
    ) -> AgentRun:
        run_id = run_id or uuid.uuid4().hex
        if not _is_run_id(run_id):
            raise AgentRunStoreError("运行标识无效。")
        now = _utc_now()
        input_payload = [item.model_dump(mode="json") for item in inputs]
        with self._connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            connection.execute(
                """
                INSERT INTO agent_runs (
                    run_id, status, goal, input_set_json, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?)
                """,
                (run_id, "draft", goal, json.dumps(input_payload, ensure_ascii=False), now, now),
            )
            _record_event(connection, run_id, "run_created", {"status": "draft"}, now)
            if inputs:
                _record_event(connection, run_id, "inputs_replaced", {"input_count": len(inputs)}, now)
            return _fetch_required_run(connection, run_id)

    def replace_inputs(self, run_id: str, inputs: Sequence[StoredInput]) -> AgentRun:
        now = _utc_now()
        input_payload = [item.model_dump(mode="json") for item in inputs]
        with self._connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            current = _fetch_required_run(connection, run_id)
            if current.status not in {"draft", "blocked"}:
                raise InvalidStateTransitionError("当前状态不允许替换输入文件。")
            connection.execute(
                """
                UPDATE agent_runs
                SET input_set_json = ?, updated_at = ?
                WHERE run_id = ?
                """,
                (json.dumps(input_payload, ensure_ascii=False), now, run_id),
            )
            _record_event(
                connection,
                run_id,
                "inputs_replaced",
                {"input_count": len(inputs)},
                now,
            )
            return _fetch_required_run(connection, run_id)

    def begin_planning(self, run_id: str) -> AgentRun:
        now = _utc_now()
        with self._connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            current = _fetch_required_run(connection, run_id)
            if current.status not in {"draft", "inspecting", "awaiting_confirmation"}:
                raise InvalidStateTransitionError("当前状态不允许生成规划。")
            plan_version = current.plan_version if current.status == "inspecting" else current.plan_version + 1
            connection.execute(
                """
                UPDATE agent_runs
                SET status = ?, plan_version = ?, inspection_json = NULL, plan_json = NULL,
                    model_name = NULL, model_duration_ms = NULL, repair_count = 0,
                    confirmation_token_digest = NULL, confirmed_at = NULL,
                    result_json = NULL, public_error = NULL, updated_at = ?
                WHERE run_id = ?
                """,
                ("planning", plan_version, now, run_id),
            )
            _record_event(
                connection,
                run_id,
                "replan_started" if current.status == "awaiting_confirmation" else "planning_started",
                {"status": "planning", "plan_version": plan_version},
                now,
            )
            return _fetch_required_run(connection, run_id)

    def begin_inspection(self, run_id: str) -> AgentRun:
        now = _utc_now()
        with self._connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            current = _fetch_required_run(connection, run_id)
            if current.status not in {"draft", "blocked", "awaiting_confirmation"}:
                raise InvalidStateTransitionError("当前状态不允许检查输入文件。")
            plan_version = current.plan_version + 1
            connection.execute(
                """
                UPDATE agent_runs
                SET status = ?, plan_version = ?, inspection_json = NULL, plan_json = NULL,
                    model_name = NULL, model_duration_ms = NULL, repair_count = 0,
                    confirmation_token_digest = NULL, confirmed_at = NULL,
                    result_json = NULL, public_error = NULL, updated_at = ?
                WHERE run_id = ?
                """,
                ("inspecting", plan_version, now, run_id),
            )
            _record_event(
                connection,
                run_id,
                "inspection_started" if current.status == "draft" else "replan_started",
                {"status": "inspecting", "plan_version": plan_version},
                now,
            )
            return _fetch_required_run(connection, run_id)

    def save_plan(
        self,
        run_id: str,
        inspection: InputInspection,
        result: PlanningResult,
    ) -> ConfirmationChallenge:
        now = _utc_now()
        with self._connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            current = _fetch_required_run(connection, run_id)
            if current.status != "planning":
                raise InvalidStateTransitionError("当前状态不允许保存规划。")

            plan_version = current.plan_version
            is_confirmable = result.plan.status == "ready" and not result.plan.missing_inputs
            status: AgentRunStatus = "awaiting_confirmation" if is_confirmable else "blocked"
            confirmation_token = secrets.token_urlsafe(32) if status == "awaiting_confirmation" else None
            confirmation_token_digest = (
                _token_digest(confirmation_token) if confirmation_token is not None else None
            )
            connection.execute(
                """
                UPDATE agent_runs
                SET status = ?, plan_version = ?, inspection_json = ?, plan_json = ?,
                    model_name = ?, model_duration_ms = ?, repair_count = ?,
                    confirmation_token_digest = ?, confirmed_at = NULL, result_json = NULL,
                    public_error = NULL, updated_at = ?
                WHERE run_id = ?
                """,
                (
                    status,
                    plan_version,
                    inspection.model_dump_json(),
                    result.plan.model_dump_json(),
                    result.model_name,
                    result.duration_ms,
                    result.repair_count,
                    confirmation_token_digest,
                    now,
                    run_id,
                ),
            )
            _record_event(
                connection,
                run_id,
                "plan_saved",
                {"status": status, "plan_version": plan_version},
                now,
            )
            return ConfirmationChallenge(
                run=_fetch_required_run(connection, run_id),
                confirmation_token=confirmation_token,
            )

    def confirm(self, run_id: str, plan_version: int, confirmation_token: str) -> ConfirmedRun:
        now = _utc_now()
        with self._connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            row = _fetch_required_row(connection, run_id)
            if row["plan_version"] != plan_version:
                raise StalePlanError("确认的规划版本已经过期。")
            if row["status"] != "awaiting_confirmation":
                raise InvalidStateTransitionError("当前状态不允许确认规划。")
            if row["confirmation_token_digest"] is None or not secrets.compare_digest(
                row["confirmation_token_digest"],
                _token_digest(confirmation_token),
            ):
                raise InvalidConfirmationTokenError("确认令牌无效。")
            connection.execute(
                """
                UPDATE agent_runs
                SET status = ?, confirmation_token_digest = NULL, confirmed_at = ?, updated_at = ?
                WHERE run_id = ?
                """,
                ("confirmed", now, now, run_id),
            )
            _record_event(connection, run_id, "plan_confirmed", {"status": "confirmed"}, now)
            return ConfirmedRun(run=_fetch_required_run(connection, run_id))

    def mark_running(self, run_id: str) -> AgentRun:
        return self._transition(run_id, {"confirmed"}, "running", "run_started")

    def mark_succeeded(self, run_id: str, result: AgentExecutionResult) -> AgentRun:
        now = _utc_now()
        with self._connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            current = _fetch_required_run(connection, run_id)
            if current.status != "running":
                raise InvalidStateTransitionError("当前状态不允许保存成功结果。")
            connection.execute(
                """
                UPDATE agent_runs
                SET status = ?, result_json = ?, public_error = NULL, updated_at = ?
                WHERE run_id = ?
                """,
                ("succeeded", _serialize_execution_result(result), now, run_id),
            )
            _record_event(
                connection,
                run_id,
                "run_succeeded",
                {"status": "succeeded"},
                now,
            )
            return _fetch_required_run(connection, run_id)

    def mark_failed(self, run_id: str, failure_code: AgentFailureCode) -> AgentRun:
        public_error = _public_error_for(failure_code)
        now = _utc_now()
        with self._connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            current = _fetch_required_run(connection, run_id)
            if current.status not in {"inspecting", "planning", "confirmed", "running"}:
                raise InvalidStateTransitionError("当前状态不允许标记失败。")
            connection.execute(
                """
                UPDATE agent_runs
                SET status = ?, confirmation_token_digest = NULL, public_error = ?, updated_at = ?
                WHERE run_id = ?
                """,
                ("failed", public_error, now, run_id),
            )
            _record_event(connection, run_id, "run_failed", {"status": "failed"}, now)
            return _fetch_required_run(connection, run_id)

    def cancel(self, run_id: str) -> AgentRun:
        return self._transition(
            run_id,
            {"draft", "inspecting", "planning", "blocked", "awaiting_confirmation", "confirmed"},
            "cancelled",
            "run_cancelled",
        )

    def get_run(self, run_id: str) -> AgentRun | None:
        with self._connection() as connection:
            row = connection.execute(
                "SELECT * FROM agent_runs WHERE run_id = ?",
                (run_id,),
            ).fetchone()
            return _row_to_run(row) if row is not None else None

    def recover_interrupted_executions(self) -> int:
        """启动时仅标记中断的副作用执行，不自动重放。"""

        now = _utc_now()
        recovered = 0
        with self._connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            rows = connection.execute(
                "SELECT run_id FROM agent_runs WHERE status IN (?, ?, ?, ?)",
                ("inspecting", "planning", "confirmed", "running"),
            ).fetchall()
            for row in rows:
                run_id = row["run_id"]
                connection.execute(
                    """
                    UPDATE agent_runs
                    SET status = ?, confirmation_token_digest = NULL, public_error = ?, updated_at = ?
                    WHERE run_id = ?
                    """,
                    ("failed", _public_error_for("interrupted_execution"), now, run_id),
                )
                _record_event(connection, run_id, "run_recovered_after_interruption", {"status": "failed"}, now)
                recovered += 1
        return recovered

    def _initialize_schema(self) -> None:
        with self._connection() as connection:
            connection.execute(_RUN_TABLE_DDL)
            connection.execute(_EVENT_TABLE_DDL)

    def _transition(
        self,
        run_id: str,
        allowed_statuses: set[AgentRunStatus],
        next_status: AgentRunStatus,
        event_type: str,
    ) -> AgentRun:
        now = _utc_now()
        with self._connection() as connection:
            connection.execute("BEGIN IMMEDIATE")
            current = _fetch_required_run(connection, run_id)
            if current.status not in allowed_statuses:
                raise InvalidStateTransitionError("当前状态不允许执行该操作。")
            connection.execute(
                "UPDATE agent_runs SET status = ?, updated_at = ? WHERE run_id = ?",
                (next_status, now, run_id),
            )
            _record_event(connection, run_id, event_type, {"status": next_status}, now)
            return _fetch_required_run(connection, run_id)

    @contextmanager
    def _connection(self) -> Iterator[sqlite3.Connection]:
        with closing(sqlite3.connect(self._database_path, timeout=5)) as connection:
            connection.row_factory = sqlite3.Row
            with connection:
                yield connection


def _fetch_required_run(connection: sqlite3.Connection, run_id: str) -> AgentRun:
    return _row_to_run(_fetch_required_row(connection, run_id))


def _fetch_required_row(connection: sqlite3.Connection, run_id: str) -> sqlite3.Row:
    row = connection.execute("SELECT * FROM agent_runs WHERE run_id = ?", (run_id,)).fetchone()
    if row is None:
        raise RunNotFoundError("运行记录不存在。")
    return row


def _row_to_run(row: sqlite3.Row) -> AgentRun:
    inputs = tuple(StoredInput.model_validate(item) for item in json.loads(row["input_set_json"]))
    inspection = (
        InputInspection.model_validate_json(row["inspection_json"])
        if row["inspection_json"] is not None
        else None
    )
    plan = AgentPlan.model_validate_json(row["plan_json"]) if row["plan_json"] is not None else None
    result = _deserialize_execution_result(row["result_json"])
    return AgentRun(
        run_id=row["run_id"],
        status=row["status"],
        goal=row["goal"],
        plan_version=row["plan_version"],
        inputs=inputs,
        inspection=inspection,
        plan=plan,
        model_name=row["model_name"],
        model_duration_ms=row["model_duration_ms"],
        repair_count=row["repair_count"],
        confirmed_at=row["confirmed_at"],
        result=result,
        public_error=row["public_error"],
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


def _record_event(
    connection: sqlite3.Connection,
    run_id: str,
    event_type: str,
    payload: Mapping[str, object],
    created_at: str,
) -> None:
    connection.execute(
        """
        INSERT INTO agent_run_events (run_id, event_type, payload_json, created_at)
        VALUES (?, ?, ?, ?)
        """,
        (run_id, event_type, json.dumps(_safe_event_payload(payload), ensure_ascii=False), created_at),
    )


def _serialize_execution_result(result: AgentExecutionResult) -> str:
    return json.dumps(
        {
            "output_filename": result.output_filename,
            "response_payload": result.response_payload,
        },
        ensure_ascii=False,
    )


def _deserialize_execution_result(serialized: str | None) -> AgentExecutionResult | None:
    if serialized is None:
        return None
    payload = json.loads(serialized)
    return AgentExecutionResult(
        output_filename=payload["output_filename"],
        response_payload=payload["response_payload"],
    )


def _token_digest(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _public_error_for(failure_code: AgentFailureCode) -> str:
    try:
        public_error = _PUBLIC_ERROR_MESSAGES[failure_code]
    except KeyError as error:
        raise InvalidFailureCodeError("失败原因无效。") from error
    if len(public_error) > _MAX_PUBLIC_ERROR_LENGTH:
        raise RuntimeError("公开错误文案超过长度上限。")
    return public_error


def _safe_event_payload(payload: Mapping[str, object]) -> dict[str, object]:
    """事件仅保留可公开的枚举状态与非负计数，避免写入任何用户文本。"""

    safe_payload: dict[str, object] = {}
    status = payload.get("status")
    if isinstance(status, str) and status in _EVENT_STATUSES:
        safe_payload["status"] = status
    for key in ("plan_version", "input_count"):
        value = payload.get(key)
        if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
            safe_payload[key] = value
    return safe_payload


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _is_run_id(run_id: str) -> bool:
    return len(run_id) == 32 and all(character in "0123456789abcdef" for character in run_id)

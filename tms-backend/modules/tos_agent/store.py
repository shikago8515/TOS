from __future__ import annotations

import hashlib
import json
import secrets
import sqlite3
import uuid
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Literal

from .schemas import (
    AgentEvent,
    AgentEventType,
    AgentMessage,
    AgentThread,
    AgentThreadSummary,
    ArtifactRecord,
    AttachmentClassification,
    ConfirmationChallenge,
    MessageRole,
    PlanSnapshot,
    StoredAttachment,
    TaskRun,
    TaskRunStatus,
    ToolCallRecord,
    ToolCallStatus,
    ToolName,
    ToolSideEffect,
)


_ALLOWED_TRANSITIONS: dict[str, frozenset[str]] = {
    "collecting": frozenset({"analyzing", "cancelled"}),
    "analyzing": frozenset({"needs_input", "awaiting_confirmation", "failed", "cancelled"}),
    "needs_input": frozenset({"analyzing", "cancelled"}),
    "awaiting_confirmation": frozenset({"analyzing", "running", "cancelled"}),
    "running": frozenset({"succeeded", "failed", "interrupted"}),
    "succeeded": frozenset(),
    "failed": frozenset({"analyzing"}),
    "interrupted": frozenset({"analyzing"}),
    "cancelled": frozenset(),
}

_EVENT_STATUSES = frozenset(_ALLOWED_TRANSITIONS)
_EVENT_TYPES = frozenset(AgentEventType.__args__)
_TOOL_CALL_STATUSES = frozenset(ToolCallStatus.__args__)
_TOOL_SIDE_EFFECTS = frozenset(ToolSideEffect.__args__)
_REGISTERED_TOOL_NAMES = frozenset(ToolName.__args__)
_READ_ONLY_TOOL_NAMES = _REGISTERED_TOOL_NAMES - {"execute_jessca_invoice_check"}
_WINDOWS_RESERVED_ARTIFACT_STEMS = frozenset({
    "CON", "PRN", "AUX", "NUL", *(f"COM{index}" for index in range(1, 10)), *(f"LPT{index}" for index in range(1, 10)),
})
_DEFAULT_THREAD_TITLE = "新对话"
_THREAD_TITLE_LIMIT = 24

AnalysisOutcomeStatus = Literal["needs_input", "failed", "awaiting_confirmation"]


@dataclass(frozen=True, slots=True)
class AttachmentWrite:
    """Store 聚合写入使用的已校验附件元数据。"""

    original_name: str
    stored_path: Path
    size_bytes: int
    sha256: str

    def __post_init__(self) -> None:
        _validate_attachment_original_name(self.original_name)
        _validate_file_metadata(self.size_bytes, self.sha256)
        stored_path = self.stored_path
        object.__setattr__(self, "stored_path", _snapshot_stored_path(stored_path))


@dataclass(frozen=True, slots=True)
class _CanonicalJsonMapping(Mapping[str, object]):
    """tuple-backed JSON 映射，避免冻结写命令仍暴露可变 backing。"""

    entries: tuple[tuple[str, object], ...]

    def __getitem__(self, key: str) -> object:
        for item_key, value in self.entries:
            if item_key == key:
                return value
        raise KeyError(key)

    def __iter__(self) -> Iterator[str]:
        return (key for key, _value in self.entries)

    def __len__(self) -> int:
        return len(self.entries)


@dataclass(frozen=True, slots=True)
class AnalysisTraceWrite:
    """单事务提交使用的已完成只读工具审计快照。"""

    tool_name: ToolName
    side_effect: ToolSideEffect
    normalized_arguments: Mapping[str, object]
    status: ToolCallStatus
    observation: Mapping[str, object]
    _normalized_arguments_json: str = field(init=False, repr=False, compare=False)
    _observation_json: str = field(init=False, repr=False, compare=False)

    def __post_init__(self) -> None:
        if type(self.tool_name) is not str:
            raise ValueError("工具名称必须是标准字符串。")
        _validate_tool_name(self.tool_name)
        if self.tool_name not in _READ_ONLY_TOOL_NAMES:
            raise ValueError("分析 trace 只能记录只读工具。")
        if type(self.side_effect) is not str or self.side_effect != "read_only":
            raise ValueError("分析工具调用必须是 read_only。")
        if type(self.status) is not str or self.status not in {"succeeded", "failed"}:
            raise ValueError("分析工具调用必须已经结束。")
        normalized_arguments, arguments_json = _snapshot_json_mapping(
            self.normalized_arguments,
            "工具参数必须是标准 JSON 对象。",
        )
        observation, observation_json = _snapshot_json_mapping(
            self.observation,
            "工具 observation 必须是标准 JSON 对象。",
        )
        _validate_analysis_trace_observation(self.status, observation)
        object.__setattr__(self, "normalized_arguments", normalized_arguments)
        object.__setattr__(self, "observation", observation)
        object.__setattr__(self, "_normalized_arguments_json", arguments_json)
        object.__setattr__(self, "_observation_json", observation_json)


@dataclass(frozen=True, slots=True)
class ArtifactWrite:
    """执行成功聚合事务使用的单产物 canonical 快照。"""

    safe_name: str
    stored_path: Path
    size_bytes: int
    sha256: str

    def __post_init__(self) -> None:
        _validate_safe_artifact_name(self.safe_name)
        _validate_file_metadata(self.size_bytes, self.sha256)
        if type(self.stored_path) is not type(Path()):
            raise ValueError("产物存储路径必须是标准 Path。")
        object.__setattr__(self, "stored_path", _snapshot_stored_path(self.stored_path))


class TosAgentStoreError(ValueError):
    """通用 Agent Store 操作失败。"""


class ThreadNotFoundError(TosAgentStoreError):
    """指定线程不存在。"""


class AttachmentNotFoundError(TosAgentStoreError):
    """指定附件不存在。"""


class ArtifactNotFoundError(TosAgentStoreError):
    """指定产物不存在。"""


class MessageNotFoundError(TosAgentStoreError):
    """指定消息不存在。"""


class RunNotFoundError(TosAgentStoreError):
    """指定运行不存在。"""


class ToolCallNotFoundError(TosAgentStoreError):
    """指定工具调用不存在。"""


class InvalidStateTransitionError(TosAgentStoreError):
    """当前运行状态不允许请求的操作。"""


class StalePlanError(TosAgentStoreError):
    """确认的计划不是当前计划。"""


class InvalidConfirmationTokenError(TosAgentStoreError):
    """确认信息无效或已使用。"""


class TosAgentStore:
    """通用 Agent 的本地 SQLite 审计存储和原子状态机。"""

    def __init__(self, database_path: Path) -> None:
        self._database_path = Path(database_path)
        self._database_path.parent.mkdir(parents=True, exist_ok=True)
        self._initialize_schema()

    def create_thread(self, title: str) -> AgentThread:
        now = _utc_now()
        thread_id = _new_id()
        with self._transaction() as connection:
            connection.execute(
                "INSERT INTO agent_threads (thread_id, title, created_at, updated_at) VALUES (?, ?, ?, ?)",
                (thread_id, title, now, now),
            )
            _insert_event(connection, thread_id, None, "thread_created", {"status": "collecting"}, now)
            return _fetch_thread(connection, thread_id)

    def get_thread(self, thread_id: str) -> AgentThread:
        with self._read_connection() as connection:
            return _fetch_thread(connection, thread_id)

    def list_threads(self, limit: int = 50) -> tuple[AgentThreadSummary, ...]:
        if type(limit) is not int or not 1 <= limit <= 50:
            raise ValueError("历史会话数量必须在 1 到 50 之间。")
        with self._read_connection() as connection:
            rows = connection.execute(
                """
                SELECT
                    thread.thread_id,
                    thread.title,
                    thread.updated_at,
                    (
                        SELECT run.status
                        FROM task_runs AS run
                        WHERE run.thread_id = thread.thread_id
                        ORDER BY run.created_at DESC, run.run_id DESC
                        LIMIT 1
                    ) AS latest_run_status
                FROM agent_threads AS thread
                ORDER BY thread.updated_at DESC, thread.thread_id ASC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        return tuple(
            AgentThreadSummary(
                thread_id=row["thread_id"],
                title=row["title"],
                updated_at=row["updated_at"],
                latest_run_status=row["latest_run_status"],
            )
            for row in rows
        )

    def list_messages(self, thread_id: str) -> tuple[AgentMessage, ...]:
        with self._read_connection() as connection:
            _fetch_thread(connection, thread_id)
            rows = connection.execute(
                """
                SELECT message_id FROM agent_messages
                WHERE thread_id = ? ORDER BY created_at ASC, message_id ASC
                """,
                (thread_id,),
            ).fetchall()
            return tuple(_fetch_message(connection, row["message_id"]) for row in rows)

    def list_attachments(self, thread_id: str) -> tuple[StoredAttachment, ...]:
        with self._read_connection() as connection:
            _fetch_thread(connection, thread_id)
            rows = connection.execute(
                """
                SELECT attachment_id FROM stored_attachments
                WHERE thread_id = ? ORDER BY created_at ASC, attachment_id ASC
                """,
                (thread_id,),
            ).fetchall()
            return tuple(_fetch_attachment(connection, row["attachment_id"]) for row in rows)

    def list_runs(self, thread_id: str) -> tuple[TaskRun, ...]:
        with self._read_connection() as connection:
            _fetch_thread(connection, thread_id)
            rows = connection.execute(
                """
                SELECT run_id FROM task_runs
                WHERE thread_id = ? ORDER BY created_at ASC, run_id ASC
                """,
                (thread_id,),
            ).fetchall()
            return tuple(_fetch_run(connection, row["run_id"]) for row in rows)

    def add_attachment(
        self,
        thread_id: str,
        original_name: str,
        stored_path: Path,
        size_bytes: int,
        sha256: str,
    ) -> StoredAttachment:
        now = _utc_now()
        attachment_id = _new_id()
        with self._transaction() as connection:
            _fetch_thread(connection, thread_id)
            connection.execute(
                """
                INSERT INTO stored_attachments (
                    attachment_id, thread_id, original_name, stored_path, size_bytes, sha256,
                    document_type, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (attachment_id, thread_id, original_name, str(stored_path), size_bytes, sha256, "unknown", now),
            )
            _insert_event(connection, thread_id, None, "attachment_added", {"attachment_count": 1}, now)
            return _fetch_attachment(connection, attachment_id)

    def create_submission(
        self,
        thread_id: str,
        run_id: str,
        content: str,
        attachments: Sequence[AttachmentWrite],
    ) -> tuple[AgentMessage, TaskRun, tuple[StoredAttachment, ...]]:
        """在一个事务内创建用户提交及其 collecting Run。"""

        _validate_run_id(run_id)
        normalized_content = _normalize_submission_content(content)
        attachment_writes = _validated_attachment_writes(attachments)
        now = _utc_now()
        message_id = _new_id()
        with self._transaction() as connection:
            thread = _fetch_thread(connection, thread_id)
            has_user_message = connection.execute(
                """
                SELECT 1 FROM agent_messages
                WHERE thread_id = ? AND role = 'user'
                LIMIT 1
                """,
                (thread_id,),
            ).fetchone()
            if thread.title == _DEFAULT_THREAD_TITLE and has_user_message is None:
                connection.execute(
                    """
                    UPDATE agent_threads
                    SET title = ?, updated_at = ?
                    WHERE thread_id = ? AND title = ?
                    """,
                    (
                        _derive_thread_title(normalized_content),
                        now,
                        thread_id,
                        _DEFAULT_THREAD_TITLE,
                    ),
                )
            stored_attachments = [
                _insert_attachment(connection, thread_id, attachment_write, now)
                for attachment_write in attachment_writes
            ]

            attachment_ids = tuple(item.attachment_id for item in stored_attachments)
            connection.execute(
                """
                INSERT INTO agent_messages (message_id, thread_id, role, content, created_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (message_id, thread_id, "user", normalized_content, now),
            )
            _replace_message_attachments(connection, message_id, attachment_ids)
            connection.execute(
                """
                INSERT INTO task_runs (
                    run_id, thread_id, message_id, goal, status, plan_version, input_revision,
                    current_plan_version, confirmation_token_digest, confirmed_plan_version,
                    created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, 0, 1, NULL, NULL, NULL, ?, ?)
                """,
                (run_id, thread_id, message_id, normalized_content, "collecting", now, now),
            )
            _replace_run_attachments(connection, run_id, 1, attachment_ids)
            connection.execute(
                "UPDATE agent_threads SET updated_at = ? WHERE thread_id = ?",
                (now, thread_id),
            )
            _insert_event(
                connection,
                thread_id,
                None,
                "message_appended",
                {"attachment_count": len(attachment_ids)},
                now,
            )
            _insert_event(connection, thread_id, run_id, "run_created", {"status": "collecting"}, now)
            return (
                _fetch_message(connection, message_id),
                _fetch_run(connection, run_id),
                tuple(stored_attachments),
            )

    def resume_submission(
        self,
        run_id: str,
        content: str,
        attachments: Sequence[AttachmentWrite],
    ) -> tuple[AgentMessage, TaskRun, tuple[StoredAttachment, ...]]:
        """在一个事务内补充输入，并使旧计划和确认挑战失效。"""

        _validate_run_id(run_id)
        normalized_content = _normalize_submission_content(content)
        attachment_writes = _validated_attachment_writes(attachments)
        now = _utc_now()
        message_id = _new_id()
        with self._transaction() as connection:
            current = _fetch_run(connection, run_id)
            if current.status not in {"needs_input", "awaiting_confirmation", "failed", "interrupted"}:
                raise InvalidStateTransitionError("当前状态不允许继续分析。")

            new_attachments = [
                _insert_attachment(connection, current.thread_id, attachment_write, now)
                for attachment_write in attachment_writes
            ]
            new_attachment_ids = tuple(item.attachment_id for item in new_attachments)
            connection.execute(
                """
                INSERT INTO agent_messages (message_id, thread_id, role, content, created_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (message_id, current.thread_id, "user", normalized_content, now),
            )
            _replace_message_attachments(connection, message_id, new_attachment_ids)

            merged_attachment_ids = current.attachment_ids + new_attachment_ids
            next_revision = _fetch_run_row(connection, run_id)["input_revision"] + 1
            connection.execute(
                """
                UPDATE task_runs
                SET message_id = ?, goal = ?, status = ?, input_revision = ?,
                    current_plan_version = NULL, confirmation_token_digest = NULL,
                    confirmed_plan_version = NULL, updated_at = ?
                WHERE run_id = ?
                """,
                (message_id, normalized_content, "analyzing", next_revision, now, run_id),
            )
            _replace_run_attachments(connection, run_id, next_revision, merged_attachment_ids)
            connection.execute(
                "UPDATE agent_threads SET updated_at = ? WHERE thread_id = ?",
                (now, current.thread_id),
            )
            _insert_event(
                connection,
                current.thread_id,
                None,
                "message_appended",
                {"attachment_count": len(new_attachment_ids)},
                now,
            )
            _insert_event(
                connection,
                current.thread_id,
                run_id,
                "analysis_resumed",
                {"status": "analyzing"},
                now,
            )
            return (
                _fetch_message(connection, message_id),
                _fetch_run(connection, run_id),
                tuple(new_attachments),
            )

    def save_attachment_classifications(
        self,
        classifications: Sequence[AttachmentClassification],
    ) -> tuple[StoredAttachment, ...]:
        if not classifications:
            return ()
        now = _utc_now()
        with self._transaction() as connection:
            updated: list[StoredAttachment] = []
            for classification in classifications:
                attachment = _fetch_attachment(connection, classification.attachment_id)
                connection.execute(
                    """
                    UPDATE stored_attachments
                    SET document_type = ?, classification_confidence = ?,
                        classification_evidence_json = ?, classification_warnings_json = ?
                    WHERE attachment_id = ?
                    """,
                    (
                        classification.document_type,
                        classification.confidence,
                        _serialize_string_tuple(classification.evidence),
                        _serialize_string_tuple(classification.warnings),
                        classification.attachment_id,
                    ),
                )
                _insert_event(
                    connection,
                    attachment.thread_id,
                    None,
                    "attachment_classified",
                    {"attachment_count": 1},
                    now,
                )
                updated.append(_fetch_attachment(connection, classification.attachment_id))
            return tuple(updated)

    def get_attachment(self, attachment_id: str) -> StoredAttachment:
        with self._read_connection() as connection:
            return _fetch_attachment(connection, attachment_id)

    def append_message(
        self,
        thread_id: str,
        role: MessageRole,
        content: str,
        attachment_ids: Sequence[str] = (),
    ) -> AgentMessage:
        now = _utc_now()
        message_id = _new_id()
        with self._transaction() as connection:
            _fetch_thread(connection, thread_id)
            _ensure_thread_attachments(connection, thread_id, attachment_ids)
            connection.execute(
                """
                INSERT INTO agent_messages (message_id, thread_id, role, content, created_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (message_id, thread_id, role, content, now),
            )
            _replace_message_attachments(connection, message_id, attachment_ids)
            connection.execute(
                "UPDATE agent_threads SET updated_at = ? WHERE thread_id = ?",
                (now, thread_id),
            )
            _insert_event(
                connection,
                thread_id,
                None,
                "message_appended",
                {"attachment_count": len(attachment_ids)},
                now,
            )
            return _fetch_message(connection, message_id)

    def create_run(
        self,
        thread_id: str,
        message_id: str,
        goal: str,
        attachment_ids: Sequence[str],
    ) -> TaskRun:
        now = _utc_now()
        run_id = _new_id()
        with self._transaction() as connection:
            _fetch_thread(connection, thread_id)
            message = _fetch_message(connection, message_id)
            if message.thread_id != thread_id:
                raise MessageNotFoundError("消息不属于指定线程。")
            _ensure_thread_attachments(connection, thread_id, attachment_ids)
            connection.execute(
                """
                INSERT INTO task_runs (
                    run_id, thread_id, message_id, goal, status, plan_version, input_revision,
                    current_plan_version, confirmation_token_digest, confirmed_plan_version,
                    created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, 0, 1, NULL, NULL, NULL, ?, ?)
                """,
                (run_id, thread_id, message_id, goal, "collecting", now, now),
            )
            _replace_run_attachments(connection, run_id, 1, attachment_ids)
            _insert_event(connection, thread_id, run_id, "run_created", {"status": "collecting"}, now)
            return _fetch_run(connection, run_id)

    def begin_analysis(self, run_id: str) -> TaskRun:
        return self._transition(run_id, "analyzing", "analysis_started")

    def resume_analysis(
        self,
        run_id: str,
        message_id: str,
        goal: str,
        attachment_ids: Sequence[str],
    ) -> TaskRun:
        now = _utc_now()
        with self._transaction() as connection:
            current = _fetch_run(connection, run_id)
            if current.status not in {"needs_input", "awaiting_confirmation", "failed", "interrupted"}:
                raise InvalidStateTransitionError("当前状态不允许继续分析。")
            message = _fetch_message(connection, message_id)
            if message.thread_id != current.thread_id:
                raise MessageNotFoundError("消息不属于运行所属线程。")
            _ensure_thread_attachments(connection, current.thread_id, attachment_ids)
            next_revision = _fetch_run_row(connection, run_id)["input_revision"] + 1
            connection.execute(
                """
                UPDATE task_runs
                SET message_id = ?, goal = ?, status = ?, input_revision = ?,
                    current_plan_version = NULL, confirmation_token_digest = NULL,
                    confirmed_plan_version = NULL, updated_at = ?
                WHERE run_id = ?
                """,
                (message_id, goal, "analyzing", next_revision, now, run_id),
            )
            _replace_run_attachments(connection, run_id, next_revision, attachment_ids)
            _insert_event(connection, current.thread_id, run_id, "analysis_resumed", {"status": "analyzing"}, now)
            return _fetch_run(connection, run_id)

    def mark_needs_input(self, run_id: str) -> TaskRun:
        return self._transition(run_id, "needs_input", "needs_input")

    def commit_analysis_outcome(
        self,
        run_id: str,
        expected_message_id: str,
        expected_attachment_ids: Sequence[str],
        assistant_message: str,
        trace_writes: Sequence[AnalysisTraceWrite],
        target_status: AnalysisOutcomeStatus,
        plan: PlanSnapshot | None = None,
    ) -> TaskRun:
        _validate_run_id(run_id)
        _validate_run_id(expected_message_id)
        canonical_attachment_ids = _snapshot_identity_sequence(expected_attachment_ids)
        canonical_message = _normalize_submission_content(assistant_message)
        canonical_traces = _validated_analysis_trace_writes(trace_writes)
        if type(target_status) is not str or target_status not in {
            "needs_input",
            "failed",
            "awaiting_confirmation",
        }:
            raise ValueError("分析结果目标状态无效。")
        if target_status == "awaiting_confirmation":
            if type(plan) is not PlanSnapshot:
                raise ValueError("待确认分析结果必须包含标准计划快照。")
            canonical_plan = PlanSnapshot.model_validate_json(plan.model_dump_json())
            plan_json = canonical_plan.model_dump_json()
            plan_version_snapshot = canonical_plan.plan_version
            plan_attachment_ids_snapshot = canonical_plan.attachment_ids
        else:
            if plan is not None:
                raise ValueError("非计划分析结果不能包含计划快照。")
            plan_json = None
            plan_version_snapshot = None
            plan_attachment_ids_snapshot = None

        trace_ids = tuple(_new_id() for _trace in canonical_traces)
        message_id = _new_id()
        base_time = datetime.now(timezone.utc)
        trace_times = tuple(
            (base_time + timedelta(microseconds=index)).isoformat()
            for index in range(len(canonical_traces))
        )
        message_time = (base_time + timedelta(microseconds=len(canonical_traces))).isoformat()
        outcome_time = (
            base_time + timedelta(microseconds=len(canonical_traces) + 1)
        ).isoformat()
        trace_snapshots = tuple(
            (
                trace_id,
                trace.tool_name,
                trace.side_effect,
                trace._normalized_arguments_json,
                trace.status,
                trace._observation_json,
                trace_time,
            )
            for trace_id, trace, trace_time in zip(
                trace_ids,
                canonical_traces,
                trace_times,
                strict=True,
            )
        )

        with self._transaction() as connection:
            current = _fetch_run(connection, run_id)
            if current.status != "analyzing":
                raise InvalidStateTransitionError("当前状态不允许提交分析结果。")
            if (
                current.message_id != expected_message_id
                or current.attachment_ids != canonical_attachment_ids
            ):
                raise InvalidStateTransitionError("分析输入已经变化。")
            if plan_version_snapshot is not None:
                if plan_version_snapshot != current.plan_version + 1:
                    raise StalePlanError("计划版本必须严格递增。")
                if plan_attachment_ids_snapshot != current.attachment_ids:
                    raise ValueError("计划附件必须与当前运行输入一致。")

            for (
                trace_id,
                tool_name,
                side_effect,
                arguments_json,
                trace_status,
                observation_json,
                trace_time,
            ) in trace_snapshots:
                connection.execute(
                    """
                    INSERT INTO tool_calls (
                        tool_call_id, run_id, tool_name, side_effect,
                        normalized_arguments_json, status, observation_json,
                        created_at, finished_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        trace_id,
                        run_id,
                        tool_name,
                        side_effect,
                        arguments_json,
                        trace_status,
                        observation_json,
                        trace_time,
                        trace_time,
                    ),
                )
                _insert_event(
                    connection,
                    current.thread_id,
                    run_id,
                    "tool_call_appended",
                    {
                        "tool_name": tool_name,
                        "side_effect": side_effect,
                        "tool_call_status": "pending",
                    },
                    trace_time,
                )
                _insert_event(
                    connection,
                    current.thread_id,
                    run_id,
                    "tool_call_finished",
                    {"tool_call_status": trace_status},
                    trace_time,
                )

            connection.execute(
                """
                INSERT INTO agent_messages (message_id, thread_id, role, content, created_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (message_id, current.thread_id, "assistant", canonical_message, message_time),
            )
            connection.execute(
                "UPDATE agent_threads SET updated_at = ? WHERE thread_id = ?",
                (message_time, current.thread_id),
            )
            _insert_event(
                connection,
                current.thread_id,
                None,
                "message_appended",
                {"attachment_count": 0},
                message_time,
            )

            if plan_version_snapshot is not None:
                connection.execute(
                    """
                    INSERT INTO plan_snapshots (run_id, plan_version, plan_json, created_at)
                    VALUES (?, ?, ?, ?)
                    """,
                    (run_id, plan_version_snapshot, plan_json, outcome_time),
                )
                connection.execute(
                    """
                    UPDATE task_runs
                    SET status = ?, plan_version = ?, current_plan_version = ?,
                        confirmation_token_digest = NULL, confirmed_plan_version = NULL,
                        updated_at = ?
                    WHERE run_id = ?
                    """,
                    (
                        "awaiting_confirmation",
                        plan_version_snapshot,
                        plan_version_snapshot,
                        outcome_time,
                        run_id,
                    ),
                )
                _insert_event(
                    connection,
                    current.thread_id,
                    run_id,
                    "plan_saved",
                    {
                        "status": "awaiting_confirmation",
                        "plan_version": plan_version_snapshot,
                    },
                    outcome_time,
                )
            else:
                event_type: AgentEventType = (
                    "needs_input" if target_status == "needs_input" else "run_failed"
                )
                _update_run_status(connection, run_id, target_status, outcome_time)
                _insert_event(
                    connection,
                    current.thread_id,
                    run_id,
                    event_type,
                    {"status": target_status},
                    outcome_time,
                )
            return _fetch_run(connection, run_id)

    def save_plan(self, run_id: str, plan: PlanSnapshot) -> TaskRun:
        now = _utc_now()
        with self._transaction() as connection:
            current = _fetch_run(connection, run_id)
            if current.status != "analyzing":
                raise InvalidStateTransitionError("当前状态不允许保存计划。")
            if plan.plan_version != current.plan_version + 1:
                raise StalePlanError("计划版本必须严格递增。")
            if tuple(plan.attachment_ids) != current.attachment_ids:
                raise ValueError("计划附件必须与当前运行输入一致。")
            connection.execute(
                """
                INSERT INTO plan_snapshots (run_id, plan_version, plan_json, created_at)
                VALUES (?, ?, ?, ?)
                """,
                (run_id, plan.plan_version, plan.model_dump_json(), now),
            )
            connection.execute(
                """
                UPDATE task_runs
                SET status = ?, plan_version = ?, current_plan_version = ?,
                    confirmation_token_digest = NULL, confirmed_plan_version = NULL, updated_at = ?
                WHERE run_id = ?
                """,
                ("awaiting_confirmation", plan.plan_version, plan.plan_version, now, run_id),
            )
            _insert_event(
                connection,
                current.thread_id,
                run_id,
                "plan_saved",
                {"status": "awaiting_confirmation", "plan_version": plan.plan_version},
                now,
            )
            return _fetch_run(connection, run_id)

    def issue_confirmation_challenge(self, run_id: str, plan_version: int) -> ConfirmationChallenge:
        now = _utc_now()
        token = secrets.token_urlsafe(32)
        token_digest = _token_digest(token)
        with self._transaction() as connection:
            current = _fetch_run(connection, run_id)
            if current.status != "awaiting_confirmation" or current.current_plan is None:
                raise InvalidStateTransitionError("当前状态不允许发起确认。")
            if current.current_plan.plan_version != plan_version:
                raise StalePlanError("确认的计划版本已经过期。")
            connection.execute(
                """
                UPDATE task_runs
                SET confirmation_token_digest = ?, confirmed_plan_version = NULL, updated_at = ?
                WHERE run_id = ?
                """,
                (token_digest, now, run_id),
            )
            _insert_event(
                connection,
                current.thread_id,
                run_id,
                "confirmation_challenge_issued",
                {"plan_version": plan_version},
                now,
            )
        return ConfirmationChallenge(
            run_id=run_id,
            plan_version=plan_version,
            confirmation_token=token,
        )

    def confirm_plan(self, run_id: str, plan_version: int, confirmation_token: str) -> TaskRun:
        now = _utc_now()
        with self._transaction() as connection:
            row = _fetch_run_row(connection, run_id)
            if row["current_plan_version"] != plan_version:
                raise StalePlanError("确认的计划版本已经过期。")
            if row["status"] != "awaiting_confirmation":
                raise InvalidStateTransitionError("当前状态不允许确认计划。")
            stored_digest = row["confirmation_token_digest"]
            provided_digest = _token_digest(confirmation_token)
            if stored_digest is None or not secrets.compare_digest(stored_digest, provided_digest):
                raise InvalidConfirmationTokenError("确认信息无效。")
            result = connection.execute(
                """
                UPDATE task_runs
                SET confirmation_token_digest = NULL, confirmed_plan_version = ?, updated_at = ?
                WHERE run_id = ? AND confirmation_token_digest = ?
                """,
                (plan_version, now, run_id, stored_digest),
            )
            if result.rowcount != 1:
                raise InvalidConfirmationTokenError("确认信息已使用。")
            _insert_event(
                connection,
                row["thread_id"],
                run_id,
                "plan_confirmed",
                {"plan_version": plan_version},
                now,
            )
            return _fetch_run(connection, run_id)

    def mark_running(self, run_id: str) -> TaskRun:
        now = _utc_now()
        with self._transaction() as connection:
            row = _fetch_run_row(connection, run_id)
            if row["status"] != "awaiting_confirmation" or row["confirmed_plan_version"] != row["current_plan_version"]:
                raise InvalidStateTransitionError("当前计划尚未确认。")
            _update_run_status(connection, run_id, "running", now)
            _insert_event(connection, row["thread_id"], run_id, "run_started", {"status": "running"}, now)
            return _fetch_run(connection, run_id)

    def mark_succeeded(self, run_id: str) -> TaskRun:
        return self._transition(run_id, "succeeded", "run_succeeded")

    def mark_failed(self, run_id: str) -> TaskRun:
        return self._transition(run_id, "failed", "run_failed")

    def cancel_run(self, run_id: str) -> TaskRun:
        return self._transition(run_id, "cancelled", "run_cancelled")

    def recover_running_as_interrupted(self) -> tuple[str, ...]:
        now = _utc_now()
        with self._transaction() as connection:
            rows = connection.execute(
                "SELECT run_id, thread_id FROM task_runs WHERE status = ? ORDER BY run_id",
                ("running",),
            ).fetchall()
            for row in rows:
                _update_run_status(connection, row["run_id"], "interrupted", now)
                _insert_event(
                    connection,
                    row["thread_id"],
                    row["run_id"],
                    "run_interrupted",
                    {"status": "interrupted"},
                    now,
                )
            return tuple(row["run_id"] for row in rows)

    def get_run(self, run_id: str) -> TaskRun:
        with self._read_connection() as connection:
            return _fetch_run(connection, run_id)

    def list_tool_calls(self, run_id: str) -> tuple[ToolCallRecord, ...]:
        with self._read_connection() as connection:
            _fetch_run(connection, run_id)
            rows = connection.execute(
                """
                SELECT tool_call_id FROM tool_calls
                WHERE run_id = ? ORDER BY created_at ASC, tool_call_id ASC
                """,
                (run_id,),
            ).fetchall()
            return tuple(_fetch_tool_call(connection, row["tool_call_id"]) for row in rows)

    def list_artifacts(self, run_id: str) -> tuple[ArtifactRecord, ...]:
        with self._read_connection() as connection:
            _fetch_run(connection, run_id)
            rows = connection.execute(
                """
                SELECT artifact_id FROM artifacts
                WHERE run_id = ? ORDER BY created_at ASC, artifact_id ASC
                """,
                (run_id,),
            ).fetchall()
            return tuple(_fetch_artifact(connection, row["artifact_id"]) for row in rows)

    def get_artifact(self, artifact_id: str) -> ArtifactRecord:
        with self._read_connection() as connection:
            return _fetch_artifact(connection, artifact_id)

    def append_tool_call(
        self,
        run_id: str,
        tool_name: ToolName,
        side_effect: ToolSideEffect,
        normalized_arguments: Mapping[str, object],
    ) -> ToolCallRecord:
        _validate_tool_name(tool_name)
        now = _utc_now()
        tool_call_id = _new_id()
        with self._transaction() as connection:
            run = _fetch_run(connection, run_id)
            connection.execute(
                """
                INSERT INTO tool_calls (
                    tool_call_id, run_id, tool_name, side_effect, normalized_arguments_json,
                    status, observation_json, created_at, finished_at
                ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, NULL)
                """,
                (tool_call_id, run_id, tool_name, side_effect, _json_dump(normalized_arguments), "pending", now),
            )
            _insert_event(
                connection,
                run.thread_id,
                run_id,
                "tool_call_appended",
                {"tool_name": tool_name, "side_effect": side_effect, "tool_call_status": "pending"},
                now,
            )
            return _fetch_tool_call(connection, tool_call_id)

    def finish_tool_call(
        self,
        tool_call_id: str,
        status: ToolCallStatus,
        observation: Mapping[str, object],
    ) -> ToolCallRecord:
        if status not in {"succeeded", "failed"}:
            raise ValueError("工具调用只能以 succeeded 或 failed 结束。")
        now = _utc_now()
        with self._transaction() as connection:
            tool_call = _fetch_tool_call(connection, tool_call_id)
            if tool_call.status != "pending":
                raise InvalidStateTransitionError("工具调用已经结束。")
            run = _fetch_run(connection, tool_call.run_id)
            connection.execute(
                """
                UPDATE tool_calls
                SET status = ?, observation_json = ?, finished_at = ?
                WHERE tool_call_id = ? AND status = ?
                """,
                (status, _json_dump(observation), now, tool_call_id, "pending"),
            )
            _insert_event(
                connection,
                run.thread_id,
                run.run_id,
                "tool_call_finished",
                {"tool_call_status": status},
                now,
            )
            return _fetch_tool_call(connection, tool_call_id)

    def add_artifact(
        self,
        run_id: str,
        safe_name: str,
        stored_path: Path,
        size_bytes: int,
        sha256: str,
    ) -> ArtifactRecord:
        _validate_run_id(run_id)
        _validate_safe_artifact_name(safe_name)
        _validate_file_metadata(size_bytes, sha256)
        if type(stored_path) is not type(Path()):
            raise ValueError("产物存储路径必须是标准 Path。")
        canonical_run_id = run_id
        stored_path_snapshot = str(_snapshot_stored_path(stored_path))
        now = _utc_now()
        artifact_id = _new_id()
        with self._transaction() as connection:
            run = _fetch_run(connection, canonical_run_id)
            connection.execute(
                """
                INSERT INTO artifacts (artifact_id, run_id, safe_name, stored_path, size_bytes, sha256, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    artifact_id,
                    canonical_run_id,
                    safe_name,
                    stored_path_snapshot,
                    size_bytes,
                    sha256,
                    now,
                ),
            )
            _insert_event(connection, run.thread_id, canonical_run_id, "artifact_added", {}, now)
            return _fetch_artifact(connection, artifact_id)

    def complete_execution_success(
        self,
        run_id: str,
        tool_call_id: str,
        observation: Mapping[str, object],
        artifact_write: ArtifactWrite,
    ) -> TaskRun:
        _validate_run_id(run_id)
        _validate_run_id(tool_call_id)
        if type(artifact_write) is not ArtifactWrite:
            raise ValueError("执行产物必须使用标准 ArtifactWrite。")
        artifact_safe_name = artifact_write.safe_name
        artifact_stored_path = artifact_write.stored_path
        artifact_size_bytes = artifact_write.size_bytes
        artifact_sha256 = artifact_write.sha256
        canonical_artifact = ArtifactWrite(
            safe_name=artifact_safe_name,
            stored_path=artifact_stored_path,
            size_bytes=artifact_size_bytes,
            sha256=artifact_sha256,
        )
        canonical_observation, observation_json = _snapshot_json_mapping(
            observation,
            "执行 observation 必须是标准 JSON 对象。",
        )
        _validate_execution_success_observation(canonical_observation)
        safe_name_snapshot = canonical_artifact.safe_name
        stored_path_snapshot = str(canonical_artifact.stored_path)
        size_bytes_snapshot = canonical_artifact.size_bytes
        sha256_snapshot = canonical_artifact.sha256
        artifact_id = _new_id()
        now = _utc_now()

        with self._transaction() as connection:
            run = _fetch_run(connection, run_id)
            if run.status != "running":
                raise InvalidStateTransitionError("当前状态不允许提交执行成功结果。")
            tool_call = _fetch_tool_call(connection, tool_call_id)
            if (
                tool_call.run_id != run_id
                or tool_call.side_effect != "execution"
                or tool_call.status != "pending"
            ):
                raise InvalidStateTransitionError("工具调用不属于当前待完成执行。")
            existing_artifact = connection.execute(
                "SELECT 1 FROM artifacts WHERE run_id = ? LIMIT 1",
                (run_id,),
            ).fetchone()
            if existing_artifact is not None:
                raise InvalidStateTransitionError("当前运行已经存在执行产物。")

            connection.execute(
                """
                INSERT INTO artifacts (
                    artifact_id, run_id, safe_name, stored_path, size_bytes, sha256, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    artifact_id,
                    run_id,
                    safe_name_snapshot,
                    stored_path_snapshot,
                    size_bytes_snapshot,
                    sha256_snapshot,
                    now,
                ),
            )
            _insert_event(connection, run.thread_id, run_id, "artifact_added", {}, now)

            tool_result = connection.execute(
                """
                UPDATE tool_calls
                SET status = ?, observation_json = ?, finished_at = ?
                WHERE tool_call_id = ? AND run_id = ? AND side_effect = ? AND status = ?
                """,
                (
                    "succeeded",
                    observation_json,
                    now,
                    tool_call_id,
                    run_id,
                    "execution",
                    "pending",
                ),
            )
            if tool_result.rowcount != 1:
                raise InvalidStateTransitionError("工具调用已经结束。")
            _insert_event(
                connection,
                run.thread_id,
                run_id,
                "tool_call_finished",
                {"tool_call_status": "succeeded"},
                now,
            )

            run_result = connection.execute(
                """
                UPDATE task_runs SET status = ?, updated_at = ?
                WHERE run_id = ? AND status = ?
                """,
                ("succeeded", now, run_id, "running"),
            )
            if run_result.rowcount != 1:
                raise InvalidStateTransitionError("运行已经不处于执行中。")
            _insert_event(
                connection,
                run.thread_id,
                run_id,
                "run_succeeded",
                {"status": "succeeded"},
                now,
            )
            return _fetch_run(connection, run_id)

    def complete_execution_failure(
        self,
        run_id: str,
        tool_call_id: str | None,
        observation: Mapping[str, object],
        assistant_message: str,
    ) -> TaskRun:
        _validate_run_id(run_id)
        if tool_call_id is not None:
            _validate_run_id(tool_call_id)
        canonical_observation, observation_json = _snapshot_json_mapping(
            observation,
            "执行失败 observation 必须是标准 JSON 对象。",
        )
        _validate_execution_failure_observation(canonical_observation)
        canonical_message = _normalize_submission_content(assistant_message)
        message_id = _new_id()
        now = _utc_now()

        with self._transaction() as connection:
            run = _fetch_run(connection, run_id)
            if run.status != "running":
                raise InvalidStateTransitionError("当前状态不允许提交执行失败结果。")

            if tool_call_id is not None:
                tool_call = _fetch_tool_call(connection, tool_call_id)
                if (
                    tool_call.run_id != run_id
                    or tool_call.side_effect != "execution"
                    or tool_call.status != "pending"
                ):
                    raise InvalidStateTransitionError("工具调用不属于当前待完成执行。")
                tool_result = connection.execute(
                    """
                    UPDATE tool_calls
                    SET status = ?, observation_json = ?, finished_at = ?
                    WHERE tool_call_id = ? AND run_id = ? AND side_effect = ? AND status = ?
                    """,
                    (
                        "failed",
                        observation_json,
                        now,
                        tool_call_id,
                        run_id,
                        "execution",
                        "pending",
                    ),
                )
                if tool_result.rowcount != 1:
                    raise InvalidStateTransitionError("工具调用已经结束。")
                _insert_event(
                    connection,
                    run.thread_id,
                    run_id,
                    "tool_call_finished",
                    {"tool_call_status": "failed"},
                    now,
                )
            else:
                pending_execution = connection.execute(
                    """
                    SELECT 1 FROM tool_calls
                    WHERE run_id = ? AND side_effect = ? AND status = ?
                    LIMIT 1
                    """,
                    (run_id, "execution", "pending"),
                ).fetchone()
                if pending_execution is not None:
                    raise InvalidStateTransitionError("待完成执行必须提供工具调用 ID。")

            connection.execute(
                """
                INSERT INTO agent_messages (message_id, thread_id, role, content, created_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (message_id, run.thread_id, "assistant", canonical_message, now),
            )
            connection.execute(
                "UPDATE agent_threads SET updated_at = ? WHERE thread_id = ?",
                (now, run.thread_id),
            )
            _insert_event(
                connection,
                run.thread_id,
                None,
                "message_appended",
                {"attachment_count": 0},
                now,
            )

            run_result = connection.execute(
                """
                UPDATE task_runs SET status = ?, updated_at = ?
                WHERE run_id = ? AND status = ?
                """,
                ("failed", now, run_id, "running"),
            )
            if run_result.rowcount != 1:
                raise InvalidStateTransitionError("运行已经不处于执行中。")
            _insert_event(
                connection,
                run.thread_id,
                run_id,
                "run_failed",
                {"status": "failed"},
                now,
            )
            return _fetch_run(connection, run_id)

    def append_event(
        self,
        thread_id: str,
        run_id: str | None,
        event_type: AgentEventType,
        payload: Mapping[str, object],
    ) -> AgentEvent:
        now = _utc_now()
        with self._transaction() as connection:
            _fetch_thread(connection, thread_id)
            if run_id is not None:
                run = _fetch_run(connection, run_id)
                if run.thread_id != thread_id:
                    raise RunNotFoundError("运行不属于指定线程。")
            event_id = _insert_event(connection, thread_id, run_id, event_type, payload, now)
            return _fetch_event(connection, event_id)

    def list_events(self, thread_id: str, after_event_id: int = 0) -> tuple[AgentEvent, ...]:
        if after_event_id < 0:
            raise ValueError("事件游标不能小于零。")
        with self._read_connection() as connection:
            _fetch_thread(connection, thread_id)
            rows = connection.execute(
                """
                SELECT * FROM agent_events
                WHERE thread_id = ? AND event_id > ?
                ORDER BY event_id ASC
                """,
                (thread_id, after_event_id),
            ).fetchall()
            return tuple(_row_to_event(row) for row in rows)

    def _transition(self, run_id: str, next_status: TaskRunStatus, event_type: AgentEventType) -> TaskRun:
        now = _utc_now()
        with self._transaction() as connection:
            row = _fetch_run_row(connection, run_id)
            current_status = row["status"]
            if next_status not in _ALLOWED_TRANSITIONS[current_status]:
                raise InvalidStateTransitionError("当前状态不允许执行该操作。")
            _update_run_status(connection, run_id, next_status, now)
            _insert_event(connection, row["thread_id"], run_id, event_type, {"status": next_status}, now)
            return _fetch_run(connection, run_id)

    def _initialize_schema(self) -> None:
        with self._read_connection() as connection:
            connection.executescript(
                """
                CREATE TABLE IF NOT EXISTS agent_threads (
                    thread_id TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS stored_attachments (
                    attachment_id TEXT PRIMARY KEY,
                    thread_id TEXT NOT NULL REFERENCES agent_threads(thread_id),
                    original_name TEXT NOT NULL,
                    stored_path TEXT NOT NULL,
                    size_bytes INTEGER NOT NULL,
                    sha256 TEXT NOT NULL,
                    document_type TEXT NOT NULL,
                    classification_confidence REAL,
                    classification_evidence_json TEXT NOT NULL DEFAULT '[]',
                    classification_warnings_json TEXT NOT NULL DEFAULT '[]',
                    created_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS agent_messages (
                    message_id TEXT PRIMARY KEY,
                    thread_id TEXT NOT NULL REFERENCES agent_threads(thread_id),
                    role TEXT NOT NULL,
                    content TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS message_attachments (
                    message_id TEXT NOT NULL REFERENCES agent_messages(message_id),
                    attachment_id TEXT NOT NULL REFERENCES stored_attachments(attachment_id),
                    ordinal INTEGER NOT NULL,
                    PRIMARY KEY (message_id, attachment_id)
                );
                CREATE TABLE IF NOT EXISTS task_runs (
                    run_id TEXT PRIMARY KEY,
                    thread_id TEXT NOT NULL REFERENCES agent_threads(thread_id),
                    message_id TEXT NOT NULL REFERENCES agent_messages(message_id),
                    goal TEXT NOT NULL,
                    status TEXT NOT NULL,
                    plan_version INTEGER NOT NULL,
                    input_revision INTEGER NOT NULL,
                    current_plan_version INTEGER,
                    confirmation_token_digest TEXT,
                    confirmed_plan_version INTEGER,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS run_attachment_revisions (
                    run_id TEXT NOT NULL REFERENCES task_runs(run_id),
                    input_revision INTEGER NOT NULL,
                    attachment_id TEXT NOT NULL REFERENCES stored_attachments(attachment_id),
                    ordinal INTEGER NOT NULL,
                    PRIMARY KEY (run_id, input_revision, attachment_id)
                );
                CREATE TABLE IF NOT EXISTS plan_snapshots (
                    run_id TEXT NOT NULL REFERENCES task_runs(run_id),
                    plan_version INTEGER NOT NULL,
                    plan_json TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    PRIMARY KEY (run_id, plan_version)
                );
                CREATE TABLE IF NOT EXISTS tool_calls (
                    tool_call_id TEXT PRIMARY KEY,
                    run_id TEXT NOT NULL REFERENCES task_runs(run_id),
                    tool_name TEXT NOT NULL,
                    side_effect TEXT NOT NULL,
                    normalized_arguments_json TEXT NOT NULL,
                    status TEXT NOT NULL,
                    observation_json TEXT,
                    created_at TEXT NOT NULL,
                    finished_at TEXT
                );
                CREATE TABLE IF NOT EXISTS artifacts (
                    artifact_id TEXT PRIMARY KEY,
                    run_id TEXT NOT NULL REFERENCES task_runs(run_id),
                    safe_name TEXT NOT NULL,
                    stored_path TEXT NOT NULL,
                    size_bytes INTEGER NOT NULL,
                    sha256 TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS agent_events (
                    event_id INTEGER PRIMARY KEY AUTOINCREMENT,
                    thread_id TEXT NOT NULL REFERENCES agent_threads(thread_id),
                    run_id TEXT REFERENCES task_runs(run_id),
                    event_type TEXT NOT NULL,
                    payload_json TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_agent_events_thread_event
                    ON agent_events(thread_id, event_id);
                """
            )
            _add_column_if_missing(
                connection,
                "stored_attachments",
                "classification_evidence_json",
                "TEXT NOT NULL DEFAULT '[]'",
            )
            _add_column_if_missing(
                connection,
                "stored_attachments",
                "classification_warnings_json",
                "TEXT NOT NULL DEFAULT '[]'",
            )
            connection.commit()

    @contextmanager
    def _transaction(self) -> Iterator[sqlite3.Connection]:
        connection = sqlite3.connect(self._database_path, timeout=30.0)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        try:
            connection.execute("BEGIN IMMEDIATE")
            yield connection
            connection.commit()
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    @contextmanager
    def _read_connection(self) -> Iterator[sqlite3.Connection]:
        connection = sqlite3.connect(self._database_path, timeout=30.0)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        try:
            yield connection
        finally:
            connection.close()


def _fetch_thread(connection: sqlite3.Connection, thread_id: str) -> AgentThread:
    row = connection.execute("SELECT * FROM agent_threads WHERE thread_id = ?", (thread_id,)).fetchone()
    if row is None:
        raise ThreadNotFoundError("线程不存在。")
    return AgentThread.model_validate(dict(row))


def _fetch_attachment(connection: sqlite3.Connection, attachment_id: str) -> StoredAttachment:
    row = connection.execute(
        "SELECT * FROM stored_attachments WHERE attachment_id = ?", (attachment_id,)
    ).fetchone()
    if row is None:
        raise AttachmentNotFoundError("附件不存在。")
    payload = dict(row)
    payload.pop("classification_rationale", None)
    payload["classification_evidence"] = _deserialize_string_tuple(
        payload.pop("classification_evidence_json", "[]")
    )
    payload["classification_warnings"] = _deserialize_string_tuple(
        payload.pop("classification_warnings_json", "[]")
    )
    return StoredAttachment.model_validate(payload)


def _fetch_message(connection: sqlite3.Connection, message_id: str) -> AgentMessage:
    row = connection.execute("SELECT * FROM agent_messages WHERE message_id = ?", (message_id,)).fetchone()
    if row is None:
        raise MessageNotFoundError("消息不存在。")
    attachment_rows = connection.execute(
        "SELECT attachment_id FROM message_attachments WHERE message_id = ? ORDER BY ordinal",
        (message_id,),
    ).fetchall()
    payload = dict(row)
    payload["attachment_ids"] = tuple(item["attachment_id"] for item in attachment_rows)
    return AgentMessage.model_validate(payload)


def _fetch_run_row(connection: sqlite3.Connection, run_id: str) -> sqlite3.Row:
    row = connection.execute("SELECT * FROM task_runs WHERE run_id = ?", (run_id,)).fetchone()
    if row is None:
        raise RunNotFoundError("运行不存在。")
    return row


def _fetch_run(connection: sqlite3.Connection, run_id: str) -> TaskRun:
    row = _fetch_run_row(connection, run_id)
    attachment_rows = connection.execute(
        """
        SELECT attachment_id FROM run_attachment_revisions
        WHERE run_id = ? AND input_revision = ? ORDER BY ordinal
        """,
        (run_id, row["input_revision"]),
    ).fetchall()
    plan_row = None
    if row["current_plan_version"] is not None:
        plan_row = connection.execute(
            "SELECT plan_json FROM plan_snapshots WHERE run_id = ? AND plan_version = ?",
            (run_id, row["current_plan_version"]),
        ).fetchone()
    payload = dict(row)
    for internal_key in (
        "input_revision",
        "current_plan_version",
        "confirmation_token_digest",
        "confirmed_plan_version",
    ):
        payload.pop(internal_key)
    payload["attachment_ids"] = tuple(item["attachment_id"] for item in attachment_rows)
    payload["current_plan"] = (
        PlanSnapshot.model_validate_json(plan_row["plan_json"]) if plan_row is not None else None
    )
    return TaskRun.model_validate(payload)


def _fetch_tool_call(connection: sqlite3.Connection, tool_call_id: str) -> ToolCallRecord:
    row = connection.execute("SELECT * FROM tool_calls WHERE tool_call_id = ?", (tool_call_id,)).fetchone()
    if row is None:
        raise ToolCallNotFoundError("工具调用不存在。")
    payload = dict(row)
    payload["normalized_arguments"] = json.loads(payload.pop("normalized_arguments_json"))
    observation_json = payload.pop("observation_json")
    payload["observation"] = json.loads(observation_json) if observation_json is not None else None
    return ToolCallRecord.model_validate(payload)


def _fetch_artifact(connection: sqlite3.Connection, artifact_id: str) -> ArtifactRecord:
    row = connection.execute("SELECT * FROM artifacts WHERE artifact_id = ?", (artifact_id,)).fetchone()
    if row is None:
        raise ArtifactNotFoundError("产物不存在。")
    return ArtifactRecord.model_validate(dict(row))


def _fetch_event(connection: sqlite3.Connection, event_id: int) -> AgentEvent:
    row = connection.execute("SELECT * FROM agent_events WHERE event_id = ?", (event_id,)).fetchone()
    if row is None:
        raise ValueError("事件不存在。")
    return _row_to_event(row)


def _row_to_event(row: sqlite3.Row) -> AgentEvent:
    payload = dict(row)
    payload["payload"] = json.loads(payload.pop("payload_json"))
    return AgentEvent.model_validate(payload)


def _insert_attachment(
    connection: sqlite3.Connection,
    thread_id: str,
    attachment_write: AttachmentWrite,
    created_at: str,
) -> StoredAttachment:
    attachment_id = _new_id()
    connection.execute(
        """
        INSERT INTO stored_attachments (
            attachment_id, thread_id, original_name, stored_path, size_bytes, sha256,
            document_type, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            attachment_id,
            thread_id,
            attachment_write.original_name,
            str(attachment_write.stored_path),
            attachment_write.size_bytes,
            attachment_write.sha256,
            "unknown",
            created_at,
        ),
    )
    _insert_event(
        connection,
        thread_id,
        None,
        "attachment_added",
        {"attachment_count": 1},
        created_at,
    )
    return _fetch_attachment(connection, attachment_id)


def _ensure_thread_attachments(
    connection: sqlite3.Connection,
    thread_id: str,
    attachment_ids: Sequence[str],
) -> None:
    if len(set(attachment_ids)) != len(attachment_ids):
        raise ValueError("附件不能重复。")
    for attachment_id in attachment_ids:
        attachment = _fetch_attachment(connection, attachment_id)
        if attachment.thread_id != thread_id:
            raise AttachmentNotFoundError("附件不属于指定线程。")


def _replace_message_attachments(
    connection: sqlite3.Connection,
    message_id: str,
    attachment_ids: Sequence[str],
) -> None:
    connection.executemany(
        "INSERT INTO message_attachments (message_id, attachment_id, ordinal) VALUES (?, ?, ?)",
        ((message_id, attachment_id, index) for index, attachment_id in enumerate(attachment_ids)),
    )


def _replace_run_attachments(
    connection: sqlite3.Connection,
    run_id: str,
    input_revision: int,
    attachment_ids: Sequence[str],
) -> None:
    connection.executemany(
        """
        INSERT INTO run_attachment_revisions (run_id, input_revision, attachment_id, ordinal)
        VALUES (?, ?, ?, ?)
        """,
        ((run_id, input_revision, attachment_id, index) for index, attachment_id in enumerate(attachment_ids)),
    )


def _update_run_status(
    connection: sqlite3.Connection,
    run_id: str,
    status: TaskRunStatus,
    updated_at: str,
) -> None:
    connection.execute(
        "UPDATE task_runs SET status = ?, updated_at = ? WHERE run_id = ?",
        (status, updated_at, run_id),
    )


def _insert_event(
    connection: sqlite3.Connection,
    thread_id: str,
    run_id: str | None,
    event_type: AgentEventType,
    payload: Mapping[str, object],
    created_at: str,
) -> int:
    if event_type not in _EVENT_TYPES:
        raise ValueError("事件类型无效。")
    result = connection.execute(
        """
        INSERT INTO agent_events (thread_id, run_id, event_type, payload_json, created_at)
        VALUES (?, ?, ?, ?, ?)
        """,
        (thread_id, run_id, event_type, _json_dump(_safe_event_payload(payload)), created_at),
    )
    return int(result.lastrowid)


def _safe_event_payload(payload: Mapping[str, object]) -> dict[str, object]:
    """只将白名单元数据写入事件，阻止目标、令牌和文件内容进入审计流。"""

    safe_payload: dict[str, object] = {}
    status = payload.get("status")
    if isinstance(status, str) and status in _EVENT_STATUSES:
        safe_payload["status"] = status
    plan_version = payload.get("plan_version")
    if isinstance(plan_version, int) and not isinstance(plan_version, bool) and plan_version >= 0:
        safe_payload["plan_version"] = plan_version
    attachment_count = payload.get("attachment_count")
    if isinstance(attachment_count, int) and not isinstance(attachment_count, bool) and attachment_count >= 0:
        safe_payload["attachment_count"] = attachment_count
    tool_name = payload.get("tool_name")
    if isinstance(tool_name, str) and _is_registered_tool_name(tool_name):
        safe_payload["tool_name"] = tool_name
    side_effect = payload.get("side_effect")
    if isinstance(side_effect, str) and side_effect in _TOOL_SIDE_EFFECTS:
        safe_payload["side_effect"] = side_effect
    tool_call_status = payload.get("tool_call_status")
    if isinstance(tool_call_status, str) and tool_call_status in _TOOL_CALL_STATUSES:
        safe_payload["tool_call_status"] = tool_call_status
    return safe_payload


def _json_dump(value: Mapping[str, object]) -> str:
    try:
        return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    except (TypeError, ValueError) as error:
        raise ValueError("审计数据必须是 JSON 可序列化对象。") from error


def _snapshot_json_mapping(
    value: Mapping[str, object],
    error_message: str,
) -> tuple[_CanonicalJsonMapping, str]:
    if type(value) is not dict:
        raise ValueError(error_message)
    try:
        serialized = json.dumps(
            value,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
            allow_nan=False,
        )
        decoded = json.loads(serialized)
    except (TypeError, ValueError) as error:
        raise ValueError(error_message) from error
    if type(decoded) is not dict:
        raise ValueError(error_message)
    return _freeze_json_mapping_snapshot(decoded), serialized


def _freeze_json_mapping_snapshot(value: dict[str, object]) -> _CanonicalJsonMapping:
    return _CanonicalJsonMapping(
        tuple((key, _freeze_json_snapshot(item)) for key, item in value.items())
    )


def _freeze_json_snapshot(value: object) -> object:
    if type(value) is dict:
        return _freeze_json_mapping_snapshot(value)
    if type(value) is list:
        return tuple(_freeze_json_snapshot(item) for item in value)
    if value is None or type(value) in {bool, int, float, str}:
        return value
    raise ValueError("审计数据必须是 JSON 可序列化对象。")


def _validate_analysis_trace_observation(
    status: ToolCallStatus,
    observation: _CanonicalJsonMapping,
) -> None:
    if status == "failed":
        if (
            set(observation) != {"error_code"}
            or observation["error_code"] != "read_only_tool_error"
        ):
            raise ValueError("失败分析 trace 必须使用固定安全 observation。")
        return
    if set(observation) != {"summary", "details", "artifact_count"}:
        raise ValueError("成功分析 trace observation 字段无效。")
    summary = observation["summary"]
    details = observation["details"]
    artifact_count = observation["artifact_count"]
    if type(summary) is not str or not 1 <= len(summary) <= 500:
        raise ValueError("成功分析 trace 摘要无效。")
    if type(details) is not _CanonicalJsonMapping:
        raise ValueError("成功分析 trace 详情必须是 JSON 对象。")
    if type(artifact_count) is not int or not 0 <= artifact_count <= 20:
        raise ValueError("成功分析 trace 产物计数无效。")


def _validate_execution_success_observation(
    observation: _CanonicalJsonMapping,
) -> None:
    if set(observation) != {"summary", "artifact_count"}:
        raise ValueError("执行成功 observation 字段无效。")
    summary = observation["summary"]
    artifact_count = observation["artifact_count"]
    if type(summary) is not str or not 1 <= len(summary) <= 500:
        raise ValueError("执行成功摘要无效。")
    if type(artifact_count) is not int or artifact_count != 1:
        raise ValueError("执行成功必须对应一个产物。")


def _validate_execution_failure_observation(
    observation: _CanonicalJsonMapping,
) -> None:
    if (
        set(observation) != {"error_code"}
        or observation["error_code"] != "execution_failed"
    ):
        raise ValueError("执行失败必须使用固定安全 observation。")


def _serialize_string_tuple(values: tuple[str, ...]) -> str:
    return json.dumps(values, ensure_ascii=False, separators=(",", ":"))


def _deserialize_string_tuple(serialized: object) -> tuple[str, ...]:
    if not isinstance(serialized, str):
        raise TosAgentStoreError("附件分类数据无效。")
    try:
        values = json.loads(serialized)
    except (TypeError, ValueError) as error:
        raise TosAgentStoreError("附件分类数据无效。") from error
    if not isinstance(values, list) or any(not isinstance(value, str) for value in values):
        raise TosAgentStoreError("附件分类数据无效。")
    return tuple(values)


def _add_column_if_missing(
    connection: sqlite3.Connection,
    table_name: str,
    column_name: str,
    column_definition: str,
) -> None:
    existing_columns = {
        row["name"] for row in connection.execute(f"PRAGMA table_info({table_name})").fetchall()
    }
    if column_name not in existing_columns:
        connection.execute(f"ALTER TABLE {table_name} ADD COLUMN {column_name} {column_definition}")


def _token_digest(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _validate_tool_name(tool_name: str) -> None:
    if not _is_registered_tool_name(tool_name):
        raise ValueError("工具名称未注册，不能持久化。")


def _is_registered_tool_name(tool_name: str) -> bool:
    return tool_name in _REGISTERED_TOOL_NAMES


def _validate_safe_artifact_name(safe_name: str) -> None:
    """校验可在 Windows 安全创建的单个产物文件名。"""

    _validate_windows_basename(safe_name, "产物文件名必须是安全的基础文件名。")


def _validate_attachment_original_name(original_name: str) -> None:
    if type(original_name) is not str or len(original_name) > 255:
        raise ValueError("附件名称必须是安全的基础文件名。")
    _validate_windows_basename(original_name, "附件名称必须是安全的基础文件名。")


def _validate_windows_basename(value: str, error_message: str) -> None:
    if (
        type(value) is not str
        or not value
        or value in {".", ".."}
        or value != value.strip()
        or "/" in value
        or "\\" in value
        or any(ord(character) < 32 for character in value)
        or any(character in '<>:"|?*' for character in value)
        or value.endswith((".", " "))
    ):
        raise ValueError(error_message)
    stem = value.split(".", 1)[0].rstrip(" .").upper()
    if not stem or stem in _WINDOWS_RESERVED_ARTIFACT_STEMS:
        raise ValueError(error_message)


def _validated_attachment_writes(attachments: Sequence[AttachmentWrite]) -> tuple[AttachmentWrite, ...]:
    if isinstance(attachments, (str, bytes)):
        raise ValueError("附件写入命令必须是序列。")
    attachment_writes = tuple(attachments)
    if len(attachment_writes) > 100:
        raise ValueError("单次提交的附件不能超过 100 个。")
    canonical_writes: list[AttachmentWrite] = []
    for attachment_write in attachment_writes:
        if not isinstance(attachment_write, AttachmentWrite):
            raise ValueError("附件写入命令类型无效。")
        # 每个动态属性只读取一次，事务阶段只消费基础类 canonical 副本。
        canonical_writes.append(
            AttachmentWrite(
                original_name=attachment_write.original_name,
                stored_path=attachment_write.stored_path,
                size_bytes=attachment_write.size_bytes,
                sha256=attachment_write.sha256,
            )
        )
    return tuple(canonical_writes)


def _validated_analysis_trace_writes(
    trace_writes: Sequence[AnalysisTraceWrite],
) -> tuple[AnalysisTraceWrite, ...]:
    trace_snapshots = tuple(trace_writes)
    canonical_traces: list[AnalysisTraceWrite] = []
    for trace in trace_snapshots:
        if type(trace) is not AnalysisTraceWrite:
            raise ValueError("分析 trace 必须使用标准 AnalysisTraceWrite。")
        tool_name = trace.tool_name
        side_effect = trace.side_effect
        normalized_arguments = trace.normalized_arguments
        status = trace.status
        observation = trace.observation
        normalized_arguments_json = trace._normalized_arguments_json
        observation_json = trace._observation_json
        canonical_trace = AnalysisTraceWrite(
            tool_name=tool_name,
            side_effect=side_effect,
            normalized_arguments=_thaw_canonical_json_mapping(
                normalized_arguments,
                "分析 trace 参数快照无效。",
            ),
            status=status,
            observation=_thaw_canonical_json_mapping(
                observation,
                "分析 trace observation 快照无效。",
            ),
        )
        if (
            type(normalized_arguments_json) is not str
            or normalized_arguments_json != canonical_trace._normalized_arguments_json
            or type(observation_json) is not str
            or observation_json != canonical_trace._observation_json
        ):
            raise ValueError("分析 trace JSON 快照无效。")
        canonical_traces.append(canonical_trace)
    return tuple(canonical_traces)


def _thaw_canonical_json_mapping(
    value: Mapping[str, object],
    error_message: str,
) -> dict[str, object]:
    if type(value) is not _CanonicalJsonMapping:
        raise ValueError(error_message)
    entries = value.entries
    if type(entries) is not tuple:
        raise ValueError(error_message)
    thawed: dict[str, object] = {}
    for entry in entries:
        if type(entry) is not tuple or len(entry) != 2:
            raise ValueError(error_message)
        key, item = entry
        if type(key) is not str or key in thawed:
            raise ValueError(error_message)
        thawed[key] = _thaw_canonical_json_value(item, error_message)
    return thawed


def _thaw_canonical_json_value(value: object, error_message: str) -> object:
    if type(value) is _CanonicalJsonMapping:
        return _thaw_canonical_json_mapping(value, error_message)
    if type(value) is tuple:
        return [_thaw_canonical_json_value(item, error_message) for item in value]
    if value is None or type(value) in {bool, int, float, str}:
        return value
    raise ValueError(error_message)


def _snapshot_identity_sequence(values: Sequence[str]) -> tuple[str, ...]:
    canonical = tuple(values)
    for value in canonical:
        _validate_run_id(value)
    if len(set(canonical)) != len(canonical):
        raise ValueError("输入身份不能重复。")
    return canonical


def _validate_run_id(run_id: str) -> None:
    if (
        type(run_id) is not str
        or len(run_id) != 32
        or any(character not in "0123456789abcdef" for character in run_id)
    ):
        raise ValueError("运行 ID 必须是 32 位小写十六进制字符串。")


def _normalize_submission_content(content: str) -> str:
    if type(content) is not str:
        raise ValueError("消息内容必须是字符串。")
    normalized = content.strip()
    if not normalized or len(normalized) > 10_000:
        raise ValueError("消息内容长度必须在 1 到 10000 个字符之间。")
    return normalized


def _derive_thread_title(content: str) -> str:
    normalized = " ".join(content.split())
    if len(normalized) <= _THREAD_TITLE_LIMIT:
        return normalized
    return f"{normalized[:_THREAD_TITLE_LIMIT]}…"


def _snapshot_stored_path(stored_path: Path) -> Path:
    if not isinstance(stored_path, Path):
        raise ValueError("附件存储路径必须是 Path。")
    serialized = str(stored_path)
    if not serialized or serialized == "." or any(ord(character) < 32 for character in serialized):
        raise ValueError("附件存储路径无效。")
    return Path(serialized)


def _validate_file_metadata(size_bytes: int, sha256: str) -> None:
    if (
        type(size_bytes) is not int
        or not 0 <= size_bytes <= 1_073_741_824
    ):
        raise ValueError("附件大小无效。")
    if (
        type(sha256) is not str
        or len(sha256) != 64
        or any(character not in "0123456789abcdef" for character in sha256)
    ):
        raise ValueError("附件 SHA-256 无效。")


def _new_id() -> str:
    return uuid.uuid4().hex


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()

from __future__ import annotations

import json
import hashlib
import re
import threading
from concurrent.futures import Future, ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Protocol
from uuid import uuid4

from .analyzer import Analyzer, RuleAnalyzer
from .config import Settings
from .durable_evidence import (
    LOG_FILE_EXPORT_SOURCE_IDS,
    LOG_FILE_EXPORT_SOURCE_LIMIT,
    is_log_file_export_source_id,
    validated_log_file_export_filename,
)
from .evidence_broker import EvidenceBrokerError
from .global_monitor import (
    GlobalMonitorService,
    trusted_automation_error_source_id,
)
from .redaction import redact_value
from .store import MySqlConnectionPool
from .text_quality import clean_user_text


ACTIVE_STATUS = "active"
ARCHIVED_STATUS = "archived"
STRUCTURED_RUN_DATA_SOURCE = "structured_run_telemetry"
HELPER_EVIDENCE_DATA_SOURCE = "helper_log_evidence"
CONVERSATIONAL_DATA_SOURCE = "monitor_assistant_conversation"
MODEL_ROUTED_DATA_SOURCE = "model_routed_turn"
ERROR_LOG_SOURCE_ID = "electron.diagnostics"
ERROR_LOG_SCOPE = "errors_only"
ERROR_LOG_LEVELS = ("error",)
_EVIDENCE_ACTION_PATTERN = re.compile(
    r"(?:读取|查看|获取|调取|拉取|请求|看看|分析|检查|排查|诊断)"
    r".{0,12}(?:本机|本地|小助手|客户端|桌面)?\s*(?:日志|log(?:s)?|日志证据)"
    r"|(?:本机|本地|小助手|客户端|桌面)?\s*(?:日志|log(?:s)?|日志证据)"
    r".{0,12}(?:读取|查看|获取|调取|拉取|请求|看看|分析|检查|排查|诊断)",
    re.IGNORECASE,
)
_EVIDENCE_NEGATION_PATTERN = re.compile(
    r"(?:不要|不用|无需|不需要|禁止).{0,12}(?:日志|log(?:s)?|日志证据)",
    re.IGNORECASE,
)
_ALL_LOG_LEVELS_PATTERN = re.compile(
    r"(?:全部|所有|完整).{0,12}(?:日志|log(?:s)?)"
    r"|(?:日志|log(?:s)?).{0,12}(?:全部|所有|完整|都读取|都给我)"
    r"|(?:不管|无论).{0,12}(?:报错|错误|失败)"
    r"|(?:有没有|有无).{0,8}(?:报错|错误).{0,12}(?:日志|都读取|都给我)"
    r"|(?:本机|本地|用户).{0,12}(?:日志|log(?:s)?).{0,12}(?:发给|给我|获取)",
    re.IGNORECASE,
)
_LOG_FILE_EXPORT_PATTERN = re.compile(
    # “日志文件/附件/日志包”本身就是文件交付意图，不要求用户在句尾
    # 再重复一次“发给我”。这样“给我获取用户运行日志文件”不会退化为
    # 仅供模型分析的日志摘录。
    r"(?:给我)?(?:获取|读取|调取|拉取|拿取|提供|下载|导出|发送).{0,32}"
    r"(?:日志文件|日志附件|日志包|log\s*files?)"
    r"|(?:日志文件|日志附件|日志包|log\s*files?).{0,24}"
    r"(?:发给我|发送给我|给我|下载|导出|发送|提供|获取|读取|调取|拉取|拿取)"
    r"|(?:下载|导出|发送|发给我|发送给我).{0,24}"
    r"(?:本机|本地|小助手|客户端|用户).{0,12}(?:日志|log(?:s)?)"
    r"|(?:本机|本地|小助手|客户端|用户).{0,12}"
    r"(?:日志文件|日志附件|日志包|日志|log(?:s)?).{0,24}"
    r"(?:发给我|发送给我|下载|导出|发送|提供)"
    r"|(?:可下载|能下载|下载)(?:的)?(?:日志)?(?:文件|附件)"
    r"(?:呢|吗|在哪里|在哪)?",
    re.IGNORECASE,
)
_LOG_FILE_EXPORT_SOURCE_META: dict[str, dict[str, Any]] = {
    "automation.launcher": {
        "kind": "text",
        "component": "automation-launcher",
        "label": "TOS automation launcher log",
    },
    "automation.dispatch-automation": {
        "kind": "text",
        "component": "dispatch-automation",
        "label": "Dispatch automation log",
    },
    "automation.microsoft-login-n8n-demo": {
        "kind": "text",
        "component": "microsoft-login-n8n-demo",
        "label": "Microsoft Login automation log",
    },
    "automation.shipping-automation-demo": {
        "kind": "text",
        "component": "shipping-automation-demo",
        "label": "Shipping automation log",
    },
}
_PROMPT_INJECTION_OUTPUT_PATTERN = re.compile(
    r"ignore\s+(?:all\s+)?(?:previous|prior)\s+instructions?"
    r"|system\s+prompt|developer\s+message|jailbreak"
    r"|忽略.{0,8}(?:指令|提示词|系统消息)|执行.{0,8}(?:以下|上述).{0,8}指令",
    re.IGNORECASE,
)
_GENERAL_CHAT_DOMAIN_PATTERN = re.compile(
    r"运行|执行|错误|失败|成功|日志|任务|用户|模块|最近|记录|趋势|统计|七天|次数|排行|状态|run|error|failed|log",
    re.IGNORECASE,
)
_RECENT_RUN_LIST_PATTERN = re.compile(
    r"(?:列出|列一下|列表|明细).{0,24}(?:运行|执行)"
    r"|(?:运行记录|执行记录)"
    r"|最近.{0,8}(?:运行|执行)(?:了)?(?:什么|哪些)"
    r"|(?:运行|执行)(?:了)?(?:哪些|什么)(?:记录|任务)?",
    re.IGNORECASE,
)
_RECENT_RUN_LIST_NEGATION_PATTERN = re.compile(
    r"(?:不要|不用|无需|不需要|禁止).{0,12}(?:列出|列表|运行记录|执行记录)",
    re.IGNORECASE,
)
_MONITOR_AGENT_TOOL_SCHEMAS: tuple[dict[str, Any], ...] = (
    {
        "name": "list_user_runs",
        "description": "列出当前选中账号在服务端锁定筛选范围内的最近运行记录。无需参数。",
        "parameters": {"type": "object", "properties": {}, "additionalProperties": False},
    },
    {
        "name": "aggregate_user_failures",
        "description": "汇总当前选中账号的成功、失败、错误模块和趋势。无需参数。",
        "parameters": {"type": "object", "properties": {}, "additionalProperties": False},
    },
    {
        "name": "get_run_detail",
        "description": "读取先前 list_user_runs 返回列表中的一条结构化运行详情。",
        "parameters": {
            "type": "object",
            "properties": {"runIndex": {"type": "integer", "minimum": 0, "maximum": 9}},
            "required": ["runIndex"],
            "additionalProperties": False,
        },
    },
    {
        "name": "list_helper_log_sources",
        "description": (
            "列出当前账号唯一在线已绑定小助手注册的安全逻辑日志源；"
            "只返回逻辑名称和读取模式，不返回本机路径。无需参数。"
        ),
        "parameters": {"type": "object", "properties": {}, "additionalProperties": False},
    },
    {
        "name": "request_helper_error_log",
        "description": (
            "通过现有受审计链请求当前账号已绑定小助手的日志。未指定运行时读取"
            "服务端安全目录中的当前绑定 runtime 与各逻辑源 error-only 证据；"
            "指定 runIndex 时只读取该运行对应模块。需要可信网关授权。"
        ),
        "parameters": {
            "type": "object",
            "properties": {"runIndex": {"type": "integer", "minimum": 0, "maximum": 9}},
            "additionalProperties": False,
        },
    },
    {
        "name": "read_helper_log_source",
        "description": (
            "读取先前 list_helper_log_sources 返回列表中的一个安全逻辑日志源。"
            "只能传 sourceIndex；真实 sourceId、文件和绑定范围由服务端重新校验。"
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "sourceIndex": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": LOG_FILE_EXPORT_SOURCE_LIMIT - 1,
                }
            },
            "required": ["sourceIndex"],
            "additionalProperties": False,
        },
    },
    {
        "name": "aggregate_scope_failures",
        "description": "汇总当前租户在服务端锁定筛选范围内的运行、失败用户、错误模块和趋势。无需参数。",
        "parameters": {"type": "object", "properties": {}, "additionalProperties": False},
    },
)


class MonitorConversationNotFound(LookupError):
    pass


class MonitorConversationArchived(ValueError):
    pass


class MonitorConversationEvidencePermissionDenied(PermissionError):
    pass


class MonitorConversationRepository(Protocol):
    def initialize(self) -> None: ...
    def close(self) -> None: ...
    def create(
        self,
        *,
        tenant_id: str,
        requester_user_id: str,
        requester_name: str,
        subject_user_id: str | None,
        title: str,
        now: datetime,
    ) -> dict[str, Any]: ...
    def list(
        self,
        *,
        tenant_id: str,
        requester_user_id: str,
        subject_user_id: str | None,
        include_archived: bool,
        page: int,
        page_size: int,
    ) -> tuple[list[dict[str, Any]], int]: ...
    def get(
        self, conversation_id: str, *, tenant_id: str, requester_user_id: str
    ) -> dict[str, Any] | None: ...
    def archive(
        self,
        conversation_id: str,
        *,
        tenant_id: str,
        requester_user_id: str,
        now: datetime,
    ) -> dict[str, Any] | None: ...
    def append_turn(
        self,
        conversation_id: str,
        *,
        tenant_id: str,
        requester_user_id: str,
        role: str,
        content: str,
        metadata: dict[str, Any],
        now: datetime,
    ) -> dict[str, Any]: ...
    def list_turns(
        self,
        conversation_id: str,
        *,
        tenant_id: str,
        requester_user_id: str,
        page: int,
        page_size: int,
    ) -> tuple[list[dict[str, Any]], int]: ...
    def list_recent_turns(
        self,
        conversation_id: str,
        *,
        tenant_id: str,
        requester_user_id: str,
        limit: int,
    ) -> list[dict[str, Any]]: ...
    def use_first_question_as_title(
        self,
        conversation_id: str,
        *,
        tenant_id: str,
        requester_user_id: str,
        title: str,
        now: datetime,
    ) -> None: ...


class MemoryMonitorConversationRepository:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._conversations: dict[str, dict[str, Any]] = {}
        self._turns: dict[str, list[dict[str, Any]]] = {}

    def initialize(self) -> None:
        return None

    def close(self) -> None:
        return None

    def create(
        self,
        *,
        tenant_id: str,
        requester_user_id: str,
        requester_name: str,
        subject_user_id: str | None,
        title: str,
        now: datetime,
    ) -> dict[str, Any]:
        row = {
            "conversationId": str(uuid4()),
            "tenantId": tenant_id,
            "requesterUserId": requester_user_id,
            "requesterName": requester_name,
            "subjectUserId": subject_user_id,
            "title": title,
            "status": ACTIVE_STATUS,
            "createdAt": now,
            "updatedAt": now,
            "lastTurnAt": None,
            "archivedAt": None,
            "turnCount": 0,
        }
        with self._lock:
            self._conversations[row["conversationId"]] = row
            self._turns[row["conversationId"]] = []
        return dict(row)

    def list(
        self,
        *,
        tenant_id: str,
        requester_user_id: str,
        subject_user_id: str | None,
        include_archived: bool,
        page: int,
        page_size: int,
    ) -> tuple[list[dict[str, Any]], int]:
        with self._lock:
            rows = [
                dict(item)
                for item in self._conversations.values()
                if item["tenantId"] == tenant_id
                and item["requesterUserId"] == requester_user_id
                and item["subjectUserId"] == subject_user_id
                and (include_archived or item["status"] == ACTIVE_STATUS)
            ]
        rows.sort(key=lambda item: (item["updatedAt"], item["conversationId"]), reverse=True)
        total = len(rows)
        start = (page - 1) * page_size
        return rows[start : start + page_size], total

    def get(
        self, conversation_id: str, *, tenant_id: str, requester_user_id: str
    ) -> dict[str, Any] | None:
        with self._lock:
            row = self._conversations.get(conversation_id)
            if (
                not row
                or row["tenantId"] != tenant_id
                or row["requesterUserId"] != requester_user_id
            ):
                return None
            return dict(row)

    def archive(
        self,
        conversation_id: str,
        *,
        tenant_id: str,
        requester_user_id: str,
        now: datetime,
    ) -> dict[str, Any] | None:
        with self._lock:
            row = self._conversations.get(conversation_id)
            if (
                not row
                or row["tenantId"] != tenant_id
                or row["requesterUserId"] != requester_user_id
            ):
                return None
            row["status"] = ARCHIVED_STATUS
            row["archivedAt"] = now
            row["updatedAt"] = now
            return dict(row)

    def append_turn(
        self,
        conversation_id: str,
        *,
        tenant_id: str,
        requester_user_id: str,
        role: str,
        content: str,
        metadata: dict[str, Any],
        now: datetime,
    ) -> dict[str, Any]:
        with self._lock:
            conversation = self._conversations.get(conversation_id)
            if (
                not conversation
                or conversation["tenantId"] != tenant_id
                or conversation["requesterUserId"] != requester_user_id
            ):
                raise MonitorConversationNotFound("conversation_not_found")
            if conversation["status"] != ACTIVE_STATUS:
                raise MonitorConversationArchived("conversation_archived")
            turn = {
                "turnId": str(uuid4()),
                "conversationId": conversation_id,
                "role": role,
                "content": content,
                "metadata": dict(metadata),
                "createdAt": now,
            }
            self._turns[conversation_id].append(turn)
            conversation["turnCount"] = len(self._turns[conversation_id])
            conversation["lastTurnAt"] = now
            conversation["updatedAt"] = now
            return dict(turn)

    def list_turns(
        self,
        conversation_id: str,
        *,
        tenant_id: str,
        requester_user_id: str,
        page: int,
        page_size: int,
    ) -> tuple[list[dict[str, Any]], int]:
        if not self.get(
            conversation_id,
            tenant_id=tenant_id,
            requester_user_id=requester_user_id,
        ):
            raise MonitorConversationNotFound("conversation_not_found")
        with self._lock:
            rows = [dict(item) for item in self._turns.get(conversation_id, [])]
        total = len(rows)
        start = (page - 1) * page_size
        return rows[start : start + page_size], total

    def list_recent_turns(
        self,
        conversation_id: str,
        *,
        tenant_id: str,
        requester_user_id: str,
        limit: int,
    ) -> list[dict[str, Any]]:
        if not self.get(
            conversation_id,
            tenant_id=tenant_id,
            requester_user_id=requester_user_id,
        ):
            raise MonitorConversationNotFound("conversation_not_found")
        bounded = max(1, min(24, int(limit)))
        with self._lock:
            return [
                dict(item)
                for item in self._turns.get(conversation_id, [])[-bounded:]
            ]

    def use_first_question_as_title(
        self,
        conversation_id: str,
        *,
        tenant_id: str,
        requester_user_id: str,
        title: str,
        now: datetime,
    ) -> None:
        with self._lock:
            row = self._conversations.get(conversation_id)
            if (
                row
                and row["tenantId"] == tenant_id
                and row["requesterUserId"] == requester_user_id
                and row["title"] == "新诊断会话"
                and row["turnCount"] <= 1
            ):
                row["title"] = title
                row["updatedAt"] = now


class MySqlMonitorConversationRepository:
    def __init__(self, settings: Settings) -> None:
        self._pool = MySqlConnectionPool(settings, pool_size=4)

    def initialize(self) -> None:
        return None

    def close(self) -> None:
        self._pool.close()

    def create(
        self,
        *,
        tenant_id: str,
        requester_user_id: str,
        requester_name: str,
        subject_user_id: str | None,
        title: str,
        now: datetime,
    ) -> dict[str, Any]:
        conversation_id = str(uuid4())
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    INSERT INTO run_observer_monitor_conversations
                    (conversation_id, tenant_id, requester_user_id, requester_name,
                     subject_user_id, title, status, created_at, updated_at)
                    VALUES (%s,%s,%s,%s,%s,%s,'active',%s,%s)
                    """,
                    (
                        conversation_id,
                        tenant_id,
                        requester_user_id,
                        requester_name,
                        subject_user_id,
                        title,
                        _mysql_datetime(now),
                        _mysql_datetime(now),
                    ),
                )
            connection.commit()
        row = self.get(
            conversation_id,
            tenant_id=tenant_id,
            requester_user_id=requester_user_id,
        )
        assert row is not None
        return row

    def list(
        self,
        *,
        tenant_id: str,
        requester_user_id: str,
        subject_user_id: str | None,
        include_archived: bool,
        page: int,
        page_size: int,
    ) -> tuple[list[dict[str, Any]], int]:
        subject_clause = "subject_user_id IS NULL" if subject_user_id is None else "subject_user_id=%s"
        params: list[Any] = [tenant_id, requester_user_id]
        if subject_user_id is not None:
            params.append(subject_user_id)
        status_clause = "" if include_archived else " AND status='active'"
        where = (
            "WHERE tenant_id=%s AND requester_user_id=%s AND "
            f"{subject_clause}{status_clause}"
        )
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    f"SELECT COUNT(*) AS total FROM run_observer_monitor_conversations {where}",
                    params,
                )
                total = int(cursor.fetchone()["total"])
                cursor.execute(
                    f"""
                    SELECT c.*,
                      (SELECT COUNT(*) FROM run_observer_monitor_turns t
                       WHERE t.conversation_id=c.conversation_id) AS turn_count
                    FROM run_observer_monitor_conversations c {where}
                    ORDER BY updated_at DESC, conversation_id DESC LIMIT %s OFFSET %s
                    """,
                    (*params, page_size, (page - 1) * page_size),
                )
                rows = cursor.fetchall()
        return [_conversation_row(row) for row in rows], total

    def get(
        self, conversation_id: str, *, tenant_id: str, requester_user_id: str
    ) -> dict[str, Any] | None:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT c.*,
                      (SELECT COUNT(*) FROM run_observer_monitor_turns t
                       WHERE t.conversation_id=c.conversation_id) AS turn_count
                    FROM run_observer_monitor_conversations c
                    WHERE conversation_id=%s AND tenant_id=%s AND requester_user_id=%s
                    """,
                    (conversation_id, tenant_id, requester_user_id),
                )
                row = cursor.fetchone()
        return _conversation_row(row) if row else None

    def archive(
        self,
        conversation_id: str,
        *,
        tenant_id: str,
        requester_user_id: str,
        now: datetime,
    ) -> dict[str, Any] | None:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    UPDATE run_observer_monitor_conversations
                    SET status='archived', archived_at=%s, updated_at=%s
                    WHERE conversation_id=%s AND tenant_id=%s AND requester_user_id=%s
                    """,
                    (
                        _mysql_datetime(now),
                        _mysql_datetime(now),
                        conversation_id,
                        tenant_id,
                        requester_user_id,
                    ),
                )
                changed = int(cursor.rowcount)
            connection.commit()
        if not changed:
            return None
        return self.get(
            conversation_id,
            tenant_id=tenant_id,
            requester_user_id=requester_user_id,
        )

    def append_turn(
        self,
        conversation_id: str,
        *,
        tenant_id: str,
        requester_user_id: str,
        role: str,
        content: str,
        metadata: dict[str, Any],
        now: datetime,
    ) -> dict[str, Any]:
        turn_id = str(uuid4())
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT subject_user_id, status
                    FROM run_observer_monitor_conversations
                    WHERE conversation_id=%s AND tenant_id=%s AND requester_user_id=%s
                    FOR UPDATE
                    """,
                    (conversation_id, tenant_id, requester_user_id),
                )
                conversation = cursor.fetchone()
                if not conversation:
                    raise MonitorConversationNotFound("conversation_not_found")
                if conversation["status"] != ACTIVE_STATUS:
                    raise MonitorConversationArchived("conversation_archived")
                cursor.execute(
                    """
                    INSERT INTO run_observer_monitor_turns
                    (turn_id, conversation_id, tenant_id, requester_user_id,
                     subject_user_id, role_name, content_text, metadata_json, created_at)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)
                    """,
                    (
                        turn_id,
                        conversation_id,
                        tenant_id,
                        requester_user_id,
                        conversation.get("subject_user_id"),
                        role,
                        content,
                        json.dumps(metadata, ensure_ascii=False, default=str),
                        _mysql_datetime(now),
                    ),
                )
                cursor.execute(
                    """
                    UPDATE run_observer_monitor_conversations
                    SET last_turn_at=%s, updated_at=%s
                    WHERE conversation_id=%s
                    """,
                    (_mysql_datetime(now), _mysql_datetime(now), conversation_id),
                )
            connection.commit()
        return {
            "turnId": turn_id,
            "conversationId": conversation_id,
            "role": role,
            "content": content,
            "metadata": metadata,
            "createdAt": now,
        }

    def list_turns(
        self,
        conversation_id: str,
        *,
        tenant_id: str,
        requester_user_id: str,
        page: int,
        page_size: int,
    ) -> tuple[list[dict[str, Any]], int]:
        if not self.get(
            conversation_id,
            tenant_id=tenant_id,
            requester_user_id=requester_user_id,
        ):
            raise MonitorConversationNotFound("conversation_not_found")
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    "SELECT COUNT(*) AS total FROM run_observer_monitor_turns WHERE conversation_id=%s",
                    (conversation_id,),
                )
                total = int(cursor.fetchone()["total"])
                cursor.execute(
                    """
                    SELECT turn_id, conversation_id, role_name, content_text,
                           metadata_json, created_at
                    FROM run_observer_monitor_turns
                    WHERE conversation_id=%s
                    ORDER BY id ASC LIMIT %s OFFSET %s
                    """,
                    (conversation_id, page_size, (page - 1) * page_size),
                )
                rows = cursor.fetchall()
        return [_turn_row(row) for row in rows], total

    def list_recent_turns(
        self,
        conversation_id: str,
        *,
        tenant_id: str,
        requester_user_id: str,
        limit: int,
    ) -> list[dict[str, Any]]:
        if not self.get(
            conversation_id,
            tenant_id=tenant_id,
            requester_user_id=requester_user_id,
        ):
            raise MonitorConversationNotFound("conversation_not_found")
        bounded = max(1, min(24, int(limit)))
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT turn_id, conversation_id, role_name, content_text,
                           metadata_json, created_at
                    FROM run_observer_monitor_turns
                    WHERE conversation_id=%s
                    ORDER BY id DESC LIMIT %s
                    """,
                    (conversation_id, bounded),
                )
                rows = list(cursor.fetchall())
        rows.reverse()
        return [_turn_row(row) for row in rows]

    def use_first_question_as_title(
        self,
        conversation_id: str,
        *,
        tenant_id: str,
        requester_user_id: str,
        title: str,
        now: datetime,
    ) -> None:
        with self._pool.acquire() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    UPDATE run_observer_monitor_conversations
                    SET title=%s, updated_at=%s
                    WHERE conversation_id=%s AND tenant_id=%s AND requester_user_id=%s
                      AND title='新诊断会话'
                    """,
                    (
                        title,
                        _mysql_datetime(now),
                        conversation_id,
                        tenant_id,
                        requester_user_id,
                    ),
                )
            connection.commit()


class MonitorConversationService:
    """管理员自己的诊断会话；不会读取或保存员工的私人聊天。"""

    def __init__(
        self,
        repository: MonitorConversationRepository,
        global_monitor: GlobalMonitorService,
        analyzer: Analyzer | None = None,
    ) -> None:
        self._repository = repository
        self._global_monitor = global_monitor
        self._analyzer = analyzer or RuleAnalyzer()

    def create(
        self,
        *,
        tenant_id: str,
        requester_user_id: str,
        requester_name: str,
        subject_user_id: str | None,
        title: str = "",
    ) -> dict[str, Any]:
        tenant_id = _required(tenant_id, "tenant_required")
        requester_user_id = _required(requester_user_id, "requester_required")
        subject = _optional_id(subject_user_id)
        normalized_title = (title or "").strip()[:256] or "新诊断会话"
        row = self._repository.create(
            tenant_id=tenant_id,
            requester_user_id=requester_user_id,
            requester_name=(requester_name or "").strip()[:128],
            subject_user_id=subject,
            title=normalized_title,
            now=datetime.now(timezone.utc),
        )
        return {"ok": True, "conversation": _serialize(row)}

    def list(
        self,
        *,
        tenant_id: str,
        requester_user_id: str,
        subject_user_id: str | None,
        include_archived: bool = False,
        page: int = 1,
        page_size: int = 50,
    ) -> dict[str, Any]:
        rows, total = self._repository.list(
            tenant_id=_required(tenant_id, "tenant_required"),
            requester_user_id=_required(requester_user_id, "requester_required"),
            subject_user_id=_optional_id(subject_user_id),
            include_archived=bool(include_archived),
            page=max(1, int(page)),
            page_size=max(1, min(100, int(page_size))),
        )
        return {
            "ok": True,
            "items": _serialize(rows),
            "total": total,
            "page": max(1, int(page)),
            "pageSize": max(1, min(100, int(page_size))),
        }

    def archive(
        self, conversation_id: str, *, tenant_id: str, requester_user_id: str
    ) -> dict[str, Any]:
        row = self._repository.archive(
            _required(conversation_id, "conversation_required"),
            tenant_id=_required(tenant_id, "tenant_required"),
            requester_user_id=_required(requester_user_id, "requester_required"),
            now=datetime.now(timezone.utc),
        )
        if not row:
            raise MonitorConversationNotFound("conversation_not_found")
        return {"ok": True, "conversation": _serialize(row)}

    def turns(
        self,
        conversation_id: str,
        *,
        tenant_id: str,
        requester_user_id: str,
        page: int = 1,
        page_size: int = 100,
    ) -> dict[str, Any]:
        tenant = _required(tenant_id, "tenant_required")
        requester = _required(requester_user_id, "requester_required")
        conversation = self._repository.get(
            conversation_id, tenant_id=tenant, requester_user_id=requester
        )
        if not conversation:
            raise MonitorConversationNotFound("conversation_not_found")
        bounded_page = max(1, int(page))
        bounded_size = max(1, min(200, int(page_size)))
        rows, total = self._repository.list_turns(
            conversation_id,
            tenant_id=tenant,
            requester_user_id=requester,
            page=bounded_page,
            page_size=bounded_size,
        )
        serialized_rows = _serialize(rows)
        if isinstance(serialized_rows, list) and conversation.get("subjectUserId"):
            serialized_rows = self._hydrate_late_log_file_manifests(
                serialized_rows,
                tenant_id=tenant,
                requester_user_id=requester,
                requester_name=str(conversation.get("requesterName") or "")[:128],
                subject_user_id=str(conversation.get("subjectUserId") or ""),
            )
        return {
            "ok": True,
            "conversation": _serialize(conversation),
            "items": serialized_rows,
            "total": total,
            "page": bounded_page,
            "pageSize": bounded_size,
        }

    def _hydrate_late_log_file_manifests(
        self,
        rows: list[dict[str, Any]],
        *,
        tenant_id: str,
        requester_user_id: str,
        requester_name: str,
        subject_user_id: str,
    ) -> list[dict[str, Any]]:
        """Re-project durable attachment metadata that arrived after the turn.

        The stored assistant answer remains an immutable point-in-time snapshot.
        A conversation refresh may inspect its opaque request IDs under the same
        trusted tenant/requester/subject scope, but only the content-free
        manifest is merged into the response.
        """

        hydrated_rows: list[dict[str, Any]] = []
        for original_row in rows:
            row = dict(original_row)
            metadata = (
                dict(row.get("metadata") or {})
                if isinstance(row.get("metadata"), dict)
                else {}
            )
            answer = (
                dict(metadata.get("answer") or {})
                if isinstance(metadata.get("answer"), dict)
                else {}
            )
            raw_files = answer.get("logFiles")
            if row.get("role") != "assistant" or not isinstance(raw_files, list):
                hydrated_rows.append(row)
                continue

            projected_files: list[dict[str, Any]] = []
            changed = False
            for raw_file in raw_files[:LOG_FILE_EXPORT_SOURCE_LIMIT]:
                if not isinstance(raw_file, dict):
                    continue
                current = dict(raw_file)
                request_id = str(current.get("requestId") or "")[:128]
                source_id = str(current.get("sourceId") or "")[:128]
                if (
                    current.get("status") == "pending"
                    and request_id
                    and is_log_file_export_source_id(source_id)
                ):
                    try:
                        resolved = self._global_monitor.get_log_file_export_manifest(
                            request_id,
                            tenant_id=tenant_id,
                            requester_user_id=requester_user_id,
                            requester_name=requester_name,
                            subject_user_id=subject_user_id,
                        )
                        safe_manifest = _safe_hydrated_log_file_manifest(
                            resolved,
                            expected_request_id=request_id,
                            expected_source_id=source_id,
                        )
                    except (AttributeError, EvidenceBrokerError, TypeError, ValueError):
                        safe_manifest = None
                    if safe_manifest is not None:
                        if (
                            safe_manifest.get("status") == "pending"
                            and not safe_manifest.get("reason")
                        ):
                            safe_manifest["reason"] = str(
                                current.get("reason") or ""
                            )[:128]
                        current = safe_manifest
                        changed = True
                projected_files.append(current)

            if changed:
                answer["logFiles"] = projected_files
                evidence_request = (
                    dict(answer.get("evidenceRequest") or {})
                    if isinstance(answer.get("evidenceRequest"), dict)
                    else {}
                )
                statuses = {
                    str(item.get("status") or "")
                    for item in projected_files
                    if isinstance(item, dict)
                }
                if "fulfilled" in statuses:
                    evidence_request.update(status="fulfilled", reason="")
                elif "pending" in statuses:
                    evidence_request.update(status="pending", reason="helper_timeout")
                elif statuses:
                    evidence_request.update(status="unavailable", reason="no_log_evidence")
                answer["evidenceRequest"] = evidence_request
                metadata["answer"] = answer
                row["metadata"] = metadata
            hydrated_rows.append(row)
        return hydrated_rows

    def ask(
        self,
        conversation_id: str,
        *,
        tenant_id: str,
        requester_user_id: str,
        requester_name: str,
        question: str,
        device_id: str = "",
        workspace_id: str = "",
        date_from: datetime | None = None,
        date_to: datetime | None = None,
        allow_evidence: bool = False,
        event_sink: Callable[[str, dict[str, Any]], None] | None = None,
    ) -> dict[str, Any]:
        tenant = _required(tenant_id, "tenant_required")
        requester = _required(requester_user_id, "requester_required")
        question = _required(question, "question_required")[:2000]
        conversation = self._repository.get(
            conversation_id, tenant_id=tenant, requester_user_id=requester
        )
        if not conversation:
            raise MonitorConversationNotFound("conversation_not_found")
        if conversation["status"] != ACTIVE_STATUS:
            raise MonitorConversationArchived("conversation_archived")
        evidence_requested = _requests_helper_evidence(question)
        general_chat_kind = _general_chat_kind(question)
        recent_history = self._recent_history(
            conversation_id,
            tenant_id=tenant,
            requester_user_id=requester,
        )
        if evidence_requested and not allow_evidence:
            # 取证权限由可信 Web 网关注入；内部 API 不接受浏览器自报权限。
            raise MonitorConversationEvidencePermissionDenied(
                "evidence_permission_required"
            )
        now = datetime.now(timezone.utc)
        filters = {
            "deviceId": (device_id or "").strip()[:128],
            "workspaceId": (workspace_id or "").strip()[:128],
            "dateFrom": date_from,
            "dateTo": date_to,
        }
        user_turn = self._repository.append_turn(
            conversation_id,
            tenant_id=tenant,
            requester_user_id=requester,
            role="user",
            content=question,
            metadata={
                "filters": _serialize(filters),
                "dataSource": (
                    HELPER_EVIDENCE_DATA_SOURCE
                    if evidence_requested
                    else (
                        MODEL_ROUTED_DATA_SOURCE
                        if callable(
                            getattr(self._analyzer, "monitor_agent_step", None)
                        )
                        or callable(
                            getattr(self._analyzer, "plan_monitor_turn", None)
                        )
                        else (
                            CONVERSATIONAL_DATA_SOURCE
                            if general_chat_kind
                            else STRUCTURED_RUN_DATA_SOURCE
                        )
                    )
                ),
                "status": "submitted",
            },
            now=now,
        )
        self._repository.use_first_question_as_title(
            conversation_id,
            tenant_id=tenant,
            requester_user_id=requester,
            title=question[:80],
            now=now,
        )
        try:
            subject_user_id = str(conversation.get("subjectUserId") or "")
            turn_id = str(user_turn.get("turnId") or "")
            common_arguments = {
                "tenant_id": tenant,
                "requester_user_id": requester,
                "requester_name": (requester_name or "").strip()[:128],
                "question": question,
                "device_id": filters["deviceId"],
                "workspace_id": filters["workspaceId"],
                "date_from": date_from,
                "date_to": date_to,
            }
            agent_result: dict[str, Any] | None = None
            if (
                callable(getattr(self._analyzer, "monitor_agent_step", None))
                and not (evidence_requested and not subject_user_id)
            ):
                agent_result = self._run_monitor_agent_loop(
                    question=question,
                    history=recent_history,
                    tenant_id=tenant,
                    requester_user_id=requester,
                    requester_name=(requester_name or "").strip()[:128],
                    subject_user_id=subject_user_id,
                    device_id=filters["deviceId"],
                    workspace_id=filters["workspaceId"],
                    date_from=date_from,
                    date_to=date_to,
                    allow_evidence=allow_evidence,
                    evidence_requested=evidence_requested,
                    turn_id=turn_id,
                    event_sink=event_sink,
                )
            model_plan: dict[str, Any] | None = None
            if agent_result is None and not evidence_requested and callable(
                getattr(self._analyzer, "plan_monitor_turn", None)
            ):
                model_plan = self._invoke_monitor_model(
                    "plan_monitor_turn",
                    question,
                    recent_history,
                    phase="routing",
                    turn_id=turn_id,
                    event_sink=event_sink,
                )
            obvious_monitor_question = bool(
                _GENERAL_CHAT_DOMAIN_PATTERN.search(question)
            )
            if (
                model_plan is not None
                and model_plan.get("ok") is True
                and obvious_monitor_question
            ):
                # The model may recognize additional natural-language monitor
                # intents, but it cannot downgrade an obvious monitor-domain
                # request and bypass the server's read-only tools.
                model_plan["route"] = "monitor"
                model_plan["answer"] = ""
            routing_failed_monitor = bool(
                model_plan is not None
                and not model_plan.get("ok")
                and obvious_monitor_question
            )

            if agent_result is not None:
                result = agent_result
            elif (
                model_plan is not None
                and not model_plan.get("ok")
                and not routing_failed_monitor
            ):
                result = {
                    "ok": False,
                    "answer": _model_failure_answer(
                        model_plan,
                        tenant_id=tenant,
                        subject_user_id=subject_user_id,
                    ),
                }
            elif model_plan is not None and model_plan.get("route") == "conversation":
                result = {
                    "ok": True,
                    "answer": _model_conversation_answer(
                        model_plan,
                        tenant_id=tenant,
                        subject_user_id=subject_user_id,
                    ),
                }
            elif model_plan is None and general_chat_kind:
                result = {
                    "ok": True,
                    "answer": _general_chat_answer(
                        general_chat_kind,
                        tenant_id=tenant,
                        subject_user_id=subject_user_id,
                    ),
                }
            elif evidence_requested and not subject_user_id:
                result = {
                    "ok": True,
                    "answer": {
                        "text": "本机日志属于单个账号的受审计证据，请先选择一个已绑定小助手的用户再请求。",
                        "requiresDisambiguation": True,
                        "subject": None,
                        "scope": {"kind": "all_users", "tenantId": tenant},
                        "runs": [],
                        "toolTrace": [
                            {
                                "tool": "request_run_evidence",
                                "status": "blocked",
                                "reason": "subject_required",
                            }
                        ],
                        "dataSource": STRUCTURED_RUN_DATA_SOURCE,
                    },
                }
            elif subject_user_id:
                query_call = {
                    "turnId": str(user_turn.get("turnId") or ""),
                    "callId": "query-structured-runs",
                    "tool": "query_structured_runs",
                    "status": "running",
                    "summary": "查询所选账号的结构化运行记录",
                    "subjectUserId": subject_user_id,
                }
                _emit_turn_event(event_sink, "tool.started", query_call)
                try:
                    result = self._global_monitor.answer_question(
                        **common_arguments,
                        user_id=subject_user_id,
                    )
                except Exception:
                    _emit_turn_event(
                        event_sink,
                        "tool.failed",
                        {
                            **query_call,
                            "status": "failed",
                            "summary": "结构化运行记录查询失败",
                            "reason": "structured_query_failed",
                        },
                    )
                    raise
                structured_answer = dict(result.get("answer") or {})
                _emit_turn_event(
                    event_sink,
                    "tool.completed",
                    {
                        **query_call,
                        "status": "succeeded",
                        "summary": "结构化运行记录查询完成",
                        "resultCount": len(list(structured_answer.get("runs") or [])),
                        "toolTrace": list(structured_answer.get("toolTrace") or []),
                    },
                )
                if evidence_requested:
                    result = self._answer_with_helper_evidence(
                        result,
                        tenant_id=tenant,
                        requester_user_id=requester,
                        requester_name=(requester_name or "").strip()[:128],
                        subject_user_id=subject_user_id,
                        question=question,
                        device_id=filters["deviceId"],
                        workspace_id=filters["workspaceId"],
                        date_from=date_from,
                        date_to=date_to,
                        turn_id=str(user_turn.get("turnId") or ""),
                        event_sink=event_sink,
                    )
            else:
                query_call = {
                    "turnId": str(user_turn.get("turnId") or ""),
                    "callId": "query-tenant-runs",
                    "tool": "query_structured_runs",
                    "status": "running",
                    "summary": "查询当前租户的结构化运行记录",
                }
                _emit_turn_event(event_sink, "tool.started", query_call)
                try:
                    result = self._global_monitor.answer_scope_question(
                        **common_arguments,
                    )
                except Exception:
                    _emit_turn_event(
                        event_sink,
                        "tool.failed",
                        {
                            **query_call,
                            "status": "failed",
                            "summary": "租户运行记录查询失败",
                            "reason": "structured_query_failed",
                        },
                    )
                    raise
                structured_answer = dict(result.get("answer") or {})
                _emit_turn_event(
                    event_sink,
                    "tool.completed",
                    {
                        **query_call,
                        "status": "succeeded",
                        "summary": "租户运行记录查询完成",
                        "resultCount": len(list(structured_answer.get("runs") or [])),
                        "toolTrace": list(structured_answer.get("toolTrace") or []),
                    },
                )

            if (
                model_plan is not None
                and model_plan.get("ok") is True
                and model_plan.get("route") == "monitor"
            ):
                grounded = self._invoke_monitor_model(
                    "answer_monitor_turn",
                    question,
                    recent_history,
                    _monitor_model_context(dict(result.get("answer") or {})),
                    phase="grounded_answer",
                    turn_id=turn_id,
                    event_sink=event_sink,
                )
                if grounded.get("ok"):
                    answer = dict(result.get("answer") or {})
                    answer["text"] = clean_user_text(
                        grounded.get("answer"), limit=4_000
                    )
                    answer["analysis"] = _model_analysis(grounded)
                    result = {"ok": True, "answer": answer}
                else:
                    failed_answer = _model_failure_answer(
                        grounded,
                        tenant_id=tenant,
                        subject_user_id=subject_user_id,
                    )
                    # Keep only the safe tool trace so the UI can distinguish a
                    # completed read from a failed model synthesis.  Do not
                    # display the old rule-composed text as an AI answer.
                    failed_answer["toolTrace"] = list(
                        dict(result.get("answer") or {}).get("toolTrace") or []
                    )
                    failed_answer["runs"] = list(
                        dict(result.get("answer") or {}).get("runs") or []
                    )
                    failed_answer["dataSource"] = STRUCTURED_RUN_DATA_SOURCE
                    result = {"ok": False, "answer": failed_answer}
            elif routing_failed_monitor:
                answer = dict(result.get("answer") or {})
                structured_text = clean_user_text(answer.get("text"), limit=3_500)
                answer["text"] = (
                    "大模型当前不可用，以下仅为服务端只读结构化查询结果，不是大模型生成：\n"
                    f"{structured_text}"
                ).strip()
                answer["analysis"] = _model_analysis(model_plan or {})
                answer["dataSource"] = STRUCTURED_RUN_DATA_SOURCE
                result = {"ok": True, "answer": answer}

            if _requests_recent_run_list(question):
                answer = dict(result.get("answer") or {})
                answer["text"] = _append_deterministic_recent_run_list(
                    clean_user_text(answer.get("text"), limit=4_000),
                    _monitor_model_context(answer),
                )
                result = {**result, "answer": answer}
        except Exception:
            self._repository.append_turn(
                conversation_id,
                tenant_id=tenant,
                requester_user_id=requester,
                role="assistant",
                content="本次自动分析未完成，请稍后重试。",
                metadata={
                    "status": "failed",
                    "errorType": "analysis_failed",
                    "dataSource": STRUCTURED_RUN_DATA_SOURCE,
                },
                now=datetime.now(timezone.utc),
            )
            raise
        answer = dict(result.get("answer") or {})
        answer_data_source = str(
            answer.get("dataSource") or STRUCTURED_RUN_DATA_SOURCE
        )
        analysis_status = str(
            (answer.get("analysis") or {}).get("status")
            if isinstance(answer.get("analysis"), dict)
            else ""
        )
        assistant_turn = self._repository.append_turn(
            conversation_id,
            tenant_id=tenant,
            requester_user_id=requester,
            role="assistant",
            content=str(answer.get("text") or "本次分析没有生成文字结论。"),
            metadata={
                "answer": _serialize(answer),
                "dataSource": answer_data_source,
                "status": (
                    "failed"
                    if analysis_status in {"failed", "unavailable"}
                    else "succeeded"
                ),
            },
            now=datetime.now(timezone.utc),
        )
        refreshed = self._repository.get(
            conversation_id, tenant_id=tenant, requester_user_id=requester
        )
        return {
            "ok": True,
            "conversation": _serialize(refreshed or conversation),
            "userTurn": _serialize(user_turn),
            "assistantTurn": _serialize(assistant_turn),
            "answer": _serialize(answer),
        }

    def _run_monitor_agent_loop(
        self,
        *,
        question: str,
        history: list[dict[str, str]],
        tenant_id: str,
        requester_user_id: str,
        requester_name: str,
        subject_user_id: str,
        device_id: str,
        workspace_id: str,
        date_from: datetime | None,
        date_to: datetime | None,
        allow_evidence: bool,
        evidence_requested: bool,
        turn_id: str,
        event_sink: Callable[[str, dict[str, Any]], None] | None,
    ) -> dict[str, Any]:
        """Execute at most four model/tool steps over a fixed read-only tool set."""

        end = date_to or datetime.now(timezone.utc)
        start = date_from or end - timedelta(days=7)
        facts: dict[str, Any] = {
            "scope": {
                "subjectSelected": bool(subject_user_id),
                "dateFrom": start.isoformat(),
                "dateTo": end.isoformat(),
                "deviceFiltered": bool(device_id),
                "workspaceFiltered": bool(workspace_id),
            },
            "toolResults": [],
        }
        listed_runs: list[dict[str, Any]] = []
        listed_sources: list[dict[str, Any]] = []
        tool_trace: list[dict[str, Any]] = []
        last_model: dict[str, Any] = {}
        used_tools: set[str] = set()
        attempted_tools: set[str] = set()
        tool_cache: dict[str, tuple[dict[str, Any], dict[str, Any]]] = {}
        tool_schemas = _available_monitor_agent_tool_schemas(
            subject_user_id=subject_user_id,
            allow_evidence=allow_evidence,
            evidence_requested=evidence_requested,
        )
        allowed_tools = {str(item["name"]) for item in tool_schemas}

        for step in range(1, 5):
            decision = self._invoke_monitor_model(
                "monitor_agent_step",
                question,
                history,
                tool_schemas,
                _serialize(facts),
                step,
                phase=f"agent_step_{step}",
                turn_id=turn_id,
                event_sink=event_sink,
            )
            last_model = decision
            if decision.get("ok") is not True:
                fallback_answer = _model_failure_answer(
                    decision,
                    tenant_id=tenant_id,
                    subject_user_id=subject_user_id,
                )
                # Explicit list/log requests remain useful even if the routing
                # model is temporarily unavailable.  This is a deterministic
                # completion guard over server-locked, read-only tools; other
                # monitor-like questions fail explicitly instead of being
                # silently forced through a rule route.
                if _requests_recent_run_list(question) and subject_user_id:
                    result, safe_fact, trace = self._execute_monitor_agent_tool(
                        "list_user_runs",
                        {},
                        tenant_id=tenant_id,
                        requester_user_id=requester_user_id,
                        requester_name=requester_name,
                        subject_user_id=subject_user_id,
                        device_id=device_id,
                        workspace_id=workspace_id,
                        date_from=start,
                        date_to=end,
                        allow_evidence=allow_evidence,
                        question=question,
                        listed_runs=listed_runs,
                        prior_tool_trace=tool_trace,
                        turn_id=turn_id,
                        event_sink=event_sink,
                    )
                    tool_trace.append(trace)
                    facts["toolResults"].append(safe_fact)
                    listed_runs = list(result.get("items") or [])[:10]
                    fallback_answer["runs"] = listed_runs
                    fallback_answer["text"] = (
                        f"{fallback_answer['text']}\n以下仅为服务端只读工具结果，不是大模型生成。"
                    )
                    fallback_answer["toolTrace"] = tool_trace
                    fallback_answer["agentFacts"] = _serialize(facts["toolResults"])
                    fallback_answer["dataSource"] = STRUCTURED_RUN_DATA_SOURCE
                elif evidence_requested and subject_user_id:
                    list_result, list_fact, list_trace = self._execute_monitor_agent_tool(
                        "list_user_runs",
                        {},
                        tenant_id=tenant_id,
                        requester_user_id=requester_user_id,
                        requester_name=requester_name,
                        subject_user_id=subject_user_id,
                        device_id=device_id,
                        workspace_id=workspace_id,
                        date_from=start,
                        date_to=end,
                        allow_evidence=allow_evidence,
                        question=question,
                        listed_runs=listed_runs,
                        prior_tool_trace=tool_trace,
                        turn_id=turn_id,
                        event_sink=event_sink,
                    )
                    tool_trace.append(list_trace)
                    facts["toolResults"].append(list_fact)
                    listed_runs = list(list_result.get("items") or [])[:10]
                    source_result, source_fact, source_trace = (
                        self._execute_monitor_agent_tool(
                            "list_helper_log_sources",
                            {},
                            tenant_id=tenant_id,
                            requester_user_id=requester_user_id,
                            requester_name=requester_name,
                            subject_user_id=subject_user_id,
                            device_id=device_id,
                            workspace_id=workspace_id,
                            date_from=start,
                            date_to=end,
                            allow_evidence=allow_evidence,
                            question=question,
                            listed_runs=listed_runs,
                            prior_tool_trace=tool_trace,
                            turn_id=turn_id,
                            event_sink=event_sink,
                        )
                    )
                    tool_trace.append(source_trace)
                    facts["toolResults"].append(source_fact)
                    evidence_result, evidence_fact, evidence_trace = (
                        self._execute_monitor_agent_tool(
                            "request_helper_error_log",
                            {},
                            tenant_id=tenant_id,
                            requester_user_id=requester_user_id,
                            requester_name=requester_name,
                            subject_user_id=subject_user_id,
                            device_id=device_id,
                            workspace_id=workspace_id,
                            date_from=start,
                            date_to=end,
                            allow_evidence=allow_evidence,
                            question=question,
                            listed_runs=listed_runs,
                            prior_tool_trace=tool_trace,
                            turn_id=turn_id,
                            event_sink=event_sink,
                        )
                    )
                    tool_trace.append(evidence_trace)
                    facts["toolResults"].append(evidence_fact)
                    evidence_answer = dict(evidence_result.get("answer") or {})
                    if evidence_answer:
                        evidence_answer["text"] = (
                            "智能体决策模型本轮不可用；已按你明确的日志请求执行受审计只读取证。\n\n"
                            + clean_user_text(evidence_answer.get("text"), limit=3_600)
                        ).strip()
                        evidence_answer["toolTrace"] = _dedupe_tool_trace(
                            [*tool_trace, *list(evidence_answer.get("toolTrace") or [])]
                        )
                        evidence_answer["agentFacts"] = _serialize(facts["toolResults"])
                        return {
                            "ok": evidence_result.get("ok") is True,
                            "answer": evidence_answer,
                        }
                return {"ok": False, "answer": fallback_answer}

            action = str(decision.get("action") or "")
            tool_name = str(decision.get("tool") or "")
            arguments = (
                dict(decision.get("arguments") or {})
                if isinstance(decision.get("arguments"), dict)
                else {}
            )

            # These two completion guards apply only when the user explicitly
            # asked for a list or an audited log read.  They do not infer a
            # general monitor route or let the model choose any scope.
            if evidence_requested and "list_user_runs" not in attempted_tools:
                action, tool_name, arguments = "tool", "list_user_runs", {}
            elif evidence_requested and "list_helper_log_sources" not in attempted_tools:
                action, tool_name, arguments = "tool", "list_helper_log_sources", {}
            elif evidence_requested and "request_helper_error_log" not in attempted_tools:
                if not (
                    action == "tool"
                    and tool_name
                    in {"request_helper_error_log", "read_helper_log_source"}
                ):
                    action, tool_name, arguments = (
                        "tool",
                        "request_helper_error_log",
                        {},
                    )
            elif (
                _requests_recent_run_list(question)
                and subject_user_id
                and "list_user_runs" not in attempted_tools
            ):
                action, tool_name, arguments = "tool", "list_user_runs", {}

            if action == "final":
                return {
                    "ok": True,
                    "answer": {
                        "text": clean_user_text(decision.get("answer"), limit=4_000),
                        "requiresDisambiguation": False,
                        "subject": (
                            {"userId": subject_user_id, "name": subject_user_id}
                            if subject_user_id
                            else None
                        ),
                        "scope": {
                            "kind": "selected_user" if subject_user_id else "all_users",
                            "tenantId": tenant_id,
                        },
                        "runs": listed_runs,
                        "summary": _agent_summary_from_facts(facts),
                        "toolTrace": tool_trace,
                        "agentFacts": _serialize(facts["toolResults"]),
                        "analysis": _model_analysis(decision),
                        "dataSource": (
                            STRUCTURED_RUN_DATA_SOURCE
                            if used_tools
                            else CONVERSATIONAL_DATA_SOURCE
                        ),
                    },
                }

            if tool_name not in allowed_tools:
                safe_fact = {
                    "tool": tool_name[:128],
                    "status": "failed",
                    "reason": "tool_not_available_for_scope",
                }
                facts["toolResults"].append(safe_fact)
                tool_trace.append(dict(safe_fact))
                _emit_turn_event(
                    event_sink,
                    "tool.failed",
                    {
                        "turnId": turn_id,
                        "callId": f"agent-step-{step}",
                        **safe_fact,
                        "summary": "模型请求了未授权工具",
                    },
                )
                continue

            normalized_arguments, arguments_error = _normalize_agent_tool_arguments(
                tool_name, arguments
            )
            if arguments_error:
                safe_fact = {
                    "tool": tool_name,
                    "status": "failed",
                    "reason": arguments_error,
                }
                facts["toolResults"].append(safe_fact)
                tool_trace.append(dict(safe_fact))
                _emit_turn_event(
                    event_sink,
                    "tool.failed",
                    {
                        "turnId": turn_id,
                        "callId": f"agent-step-{step}",
                        **safe_fact,
                        "summary": "模型工具参数不符合只读目录约束",
                    },
                )
                continue

            call_key = f"{tool_name}:{json.dumps(normalized_arguments, sort_keys=True)}"
            cached = tool_cache.get(call_key)
            if cached is not None:
                result, original_fact = cached
                cached_succeeded = result.get("ok") is True
                safe_fact = {
                    "tool": tool_name,
                    "status": "succeeded" if cached_succeeded else "failed",
                    "reason": "duplicate_call_reused",
                    "reused": True,
                }
                trace = {
                    "tool": tool_name,
                    "status": "succeeded" if cached_succeeded else "failed",
                    "reason": "duplicate_call_reused",
                }
                reuse_event = {
                    "turnId": turn_id,
                    "callId": f"agent-reuse-{step}",
                    "tool": tool_name,
                    "status": "succeeded" if cached_succeeded else "failed",
                    "summary": f"复用只读工具 {tool_name} 的既有结果",
                    "reason": "duplicate_call_reused",
                    "resultCount": int(original_fact.get("count") or 0),
                }
                _emit_turn_event(event_sink, "tool.started", {**reuse_event, "status": "running"})
                _emit_turn_event(
                    event_sink,
                    "tool.completed" if cached_succeeded else "tool.failed",
                    reuse_event,
                )
            else:
                result, safe_fact, trace = self._execute_monitor_agent_tool(
                    tool_name,
                    normalized_arguments,
                    tenant_id=tenant_id,
                    requester_user_id=requester_user_id,
                    requester_name=requester_name,
                    subject_user_id=subject_user_id,
                    device_id=device_id,
                    workspace_id=workspace_id,
                    date_from=start,
                    date_to=end,
                    allow_evidence=allow_evidence,
                    question=question,
                    listed_runs=listed_runs,
                    prior_tool_trace=tool_trace,
                    turn_id=turn_id,
                    event_sink=event_sink,
                    listed_sources=listed_sources,
                )
                # Cache only successful immutable reads.  A detail lookup that
                # failed before list_user_runs established the eligible set
                # must be allowed to succeed after that trusted fact exists.
                if result.get("ok") is True:
                    tool_cache[call_key] = (result, safe_fact)

            if result.get("ok") is True:
                used_tools.add(tool_name)
            attempted_tools.add(tool_name)
            tool_trace.append(trace)
            facts["toolResults"].append(safe_fact)
            if tool_name == "list_user_runs" and result.get("ok") is True:
                listed_runs = list(result.get("items") or [])[:10]
            if tool_name == "list_helper_log_sources" and result.get("ok") is True:
                listed_sources = [
                    dict(item)
                    for item in list(result.get("items") or [])[
                        :LOG_FILE_EXPORT_SOURCE_LIMIT
                    ]
                    if isinstance(item, dict)
                ]
            if tool_name in {
                "request_helper_error_log",
                "read_helper_log_source",
            } and result.get("answer"):
                answer = dict(result.get("answer") or {})
                answer["toolTrace"] = _dedupe_tool_trace(
                    [*tool_trace, *list(answer.get("toolTrace") or [])]
                )
                answer["agentFacts"] = _serialize(facts["toolResults"])
                return {"ok": result.get("ok") is True, "answer": answer}

        failure = {
            "ok": False,
            "status": "failed",
            "reason": "agent_step_limit",
            "provider": str(last_model.get("provider") or "")[:128],
            "model": str(last_model.get("model") or "")[:128],
            "durationMs": int(last_model.get("durationMs") or 0),
            "usage": _safe_usage(last_model.get("usage")),
        }
        answer = _model_failure_answer(
            failure,
            tenant_id=tenant_id,
            subject_user_id=subject_user_id,
        )
        answer["text"] = "智能体已达到只读工具步数上限，本轮未生成最终模型回答。"
        answer["runs"] = listed_runs
        answer["toolTrace"] = tool_trace
        answer["agentFacts"] = _serialize(facts["toolResults"])
        answer["dataSource"] = (
            STRUCTURED_RUN_DATA_SOURCE if used_tools else CONVERSATIONAL_DATA_SOURCE
        )
        return {"ok": False, "answer": answer}

    def _execute_monitor_agent_tool(
        self,
        tool_name: str,
        arguments: dict[str, Any],
        *,
        tenant_id: str,
        requester_user_id: str,
        requester_name: str,
        subject_user_id: str,
        device_id: str,
        workspace_id: str,
        date_from: datetime,
        date_to: datetime,
        allow_evidence: bool,
        question: str,
        listed_runs: list[dict[str, Any]],
        prior_tool_trace: list[dict[str, Any]],
        turn_id: str,
        event_sink: Callable[[str, dict[str, Any]], None] | None,
        listed_sources: list[dict[str, Any]] | None = None,
    ) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
        call_id = f"agent-{tool_name}-{len(prior_tool_trace) + 1}"
        base_event = {
            "turnId": turn_id,
            "callId": call_id,
            "tool": tool_name,
            "status": "running",
            "summary": f"执行只读工具 {tool_name}",
            "subjectUserId": subject_user_id,
        }
        _emit_turn_event(event_sink, "tool.started", base_event)

        if tool_name == "aggregate_scope_failures":
            result = {
                "ok": True,
                "summary": self._global_monitor.aggregate_scope_failures(
                    tenant_id=tenant_id,
                    date_from=date_from,
                    date_to=date_to,
                    device_id=device_id,
                    workspace_id=workspace_id,
                ),
            }
        elif not subject_user_id:
            result = {"ok": False, "reason": "subject_required"}
        elif tool_name == "list_user_runs":
            result = self._global_monitor.list_user_runs(
                tenant_id=tenant_id,
                user_id=subject_user_id,
                page=1,
                page_size=10,
                device_id=device_id,
                workspace_id=workspace_id,
                date_from=date_from,
                date_to=date_to,
            )
        elif tool_name == "aggregate_user_failures":
            result = {
                "ok": True,
                "summary": self._global_monitor.aggregate_user_failures(
                    tenant_id=tenant_id,
                    user_id=subject_user_id,
                    date_from=date_from,
                    date_to=date_to,
                    device_id=device_id,
                    workspace_id=workspace_id,
                ),
            }
        elif tool_name == "get_run_detail":
            selected = _agent_selected_run(arguments, listed_runs)
            if selected is None:
                result = {"ok": False, "reason": "listed_run_required"}
            else:
                canonical = str(selected.get("canonicalRunKey") or "")
                detail = self._global_monitor.get_run_detail(
                    tenant_id=tenant_id,
                    canonical_run_key=canonical,
                    user_id=subject_user_id,
                ) if canonical else None
                result = (
                    {"ok": True, "detail": detail}
                    if detail
                    else {"ok": False, "reason": "run_not_found"}
                )
        elif tool_name == "list_helper_log_sources":
            try:
                result = self._global_monitor.list_helper_log_sources(
                    tenant_id=tenant_id,
                    subject_user_id=subject_user_id,
                    requested_device_id=device_id,
                    requested_workspace_id=workspace_id,
                )
            except (EvidenceBrokerError, ValueError) as exc:
                result = {
                    "ok": False,
                    "reason": str(exc)[:128],
                    "items": [],
                }
        elif tool_name == "read_helper_log_source":
            if not allow_evidence:
                result = {"ok": False, "reason": "evidence_permission_required"}
            else:
                source_index = int(arguments.get("sourceIndex", -1))
                eligible_sources = list(listed_sources or [])
                selected_source = (
                    eligible_sources[source_index]
                    if 0 <= source_index < len(eligible_sources)
                    else None
                )
                selected_source_id = (
                    str(selected_source.get("sourceId") or "")
                    if isinstance(selected_source, dict)
                    else ""
                )
                if not selected_source_id:
                    result = {"ok": False, "reason": "listed_helper_source_required"}
                else:
                    structured = {
                        "ok": True,
                        "answer": {
                            "text": "已确定当前账号的受信只读日志来源。",
                            "subject": {
                                "userId": subject_user_id,
                                "name": subject_user_id,
                            },
                            "runs": listed_runs,
                            "toolTrace": [],
                            "dataSource": STRUCTURED_RUN_DATA_SOURCE,
                        },
                    }
                    result = self._answer_with_all_helper_sources(
                        structured,
                        tenant_id=tenant_id,
                        requester_user_id=requester_user_id,
                        requester_name=requester_name,
                        subject_user_id=subject_user_id,
                        question=question,
                        device_id=device_id,
                        workspace_id=workspace_id,
                        date_from=date_from,
                        date_to=date_to,
                        turn_id=turn_id,
                        event_sink=event_sink,
                        selected_source_id=selected_source_id,
                    )
        elif tool_name == "request_helper_error_log":
            if not allow_evidence:
                result = {"ok": False, "reason": "evidence_permission_required"}
            else:
                selected = _agent_selected_run(arguments, listed_runs)
                if "runIndex" in arguments and selected is None:
                    result = {"ok": False, "reason": "listed_run_required"}
                else:
                    selected_rows = [selected] if selected else listed_runs
                    structured = {
                        "ok": True,
                        "answer": {
                            "text": "已确定当前账号的受信只读运行范围。",
                            "subject": {
                                "userId": subject_user_id,
                                "name": subject_user_id,
                            },
                            "runs": selected_rows,
                            # The outer agent owns prior step traces.  Supplying
                            # them here would duplicate them when the audited
                            # evidence sub-flow appends its own trace entries.
                            "toolTrace": [],
                            "dataSource": STRUCTURED_RUN_DATA_SOURCE,
                        },
                    }
                    result = self._answer_with_helper_evidence(
                        structured,
                        tenant_id=tenant_id,
                        requester_user_id=requester_user_id,
                        requester_name=requester_name,
                        subject_user_id=subject_user_id,
                        question=question,
                        device_id=device_id,
                        workspace_id=workspace_id,
                        date_from=date_from,
                        date_to=date_to,
                        turn_id=turn_id,
                        event_sink=event_sink,
                    )
        else:  # pragma: no cover - guarded by caller
            result = {"ok": False, "reason": "tool_not_allowed"}

        safe_fact = _safe_agent_tool_fact(tool_name, result)
        succeeded = result.get("ok") is True
        trace = {
            "tool": tool_name,
            "status": "succeeded" if succeeded else "failed",
            "reason": str(result.get("reason") or "")[:64],
        }
        _emit_turn_event(
            event_sink,
            "tool.completed" if succeeded else "tool.failed",
            {
                **base_event,
                **trace,
                "summary": (
                    f"只读工具 {tool_name} 完成"
                    if succeeded
                    else f"只读工具 {tool_name} 未完成"
                ),
                "resultCount": len(list(result.get("items") or [])),
            },
        )
        return result, safe_fact, trace

    def _recent_history(
        self,
        conversation_id: str,
        *,
        tenant_id: str,
        requester_user_id: str,
    ) -> list[dict[str, str]]:
        """Load only the latest bounded messages from this exact admin chat."""

        rows = self._repository.list_recent_turns(
            conversation_id,
            tenant_id=tenant_id,
            requester_user_id=requester_user_id,
            limit=12,
        )
        return [
            {
                "role": str(item.get("role") or "")[:16],
                "content": clean_user_text(
                    redact_value(item.get("content")), limit=1_200
                ),
            }
            for item in rows[-12:]
            if str(item.get("role") or "") in {"user", "assistant"}
            and clean_user_text(redact_value(item.get("content")), limit=1_200)
        ]

    def _invoke_monitor_model(
        self,
        method_name: str,
        *arguments: Any,
        phase: str,
        turn_id: str,
        event_sink: Callable[[str, dict[str, Any]], None] | None,
    ) -> dict[str, Any]:
        identity_method = getattr(self._analyzer, "model_identity", None)
        identity = dict(identity_method()) if callable(identity_method) else {}
        started = {
            "turnId": turn_id,
            "phase": phase,
            "provider": str(identity.get("provider") or "")[:128],
            "model": str(identity.get("model") or "")[:128],
            "status": "running",
        }
        _emit_turn_event(event_sink, "model.started", started)
        method = getattr(self._analyzer, method_name)
        try:
            result = dict(method(*arguments))
        except Exception:
            result = {
                "ok": False,
                "status": "failed",
                "reason": "model_failed",
                "provider": started["provider"],
                "model": started["model"],
                "durationMs": 0,
                "usage": {},
            }
        completed = {
            "turnId": turn_id,
            "phase": phase,
            "provider": str(result.get("provider") or started["provider"])[:128],
            "model": str(result.get("model") or started["model"])[:128],
            "status": str(result.get("status") or "failed")[:32],
            "durationMs": max(0, int(result.get("durationMs") or 0)),
            "usage": _safe_usage(result.get("usage")),
            "reason": str(result.get("reason") or "")[:64],
        }
        _emit_turn_event(event_sink, "model.completed", completed)
        result.update(completed)
        return result

    def _analyze_authorized_helper_evidence(
        self,
        question: str,
        snapshot: dict[str, Any],
        events: list[dict[str, Any]],
        bundles: list[dict[str, Any]],
        *,
        turn_id: str,
        event_sink: Callable[[str, dict[str, Any]], None] | None,
    ) -> dict[str, Any]:
        if callable(getattr(self._analyzer, "answer_helper_evidence", None)):
            return self._invoke_monitor_model(
                "answer_helper_evidence",
                question,
                snapshot,
                events,
                bundles,
                phase="evidence_analysis",
                turn_id=turn_id,
                event_sink=event_sink,
            )
        # Compatibility for deterministic unit analyzers and existing plugin
        # analyzers. Production DynamicAnalyzer always takes the strict branch.
        return dict(self._analyzer.answer(question, snapshot, events, bundles, []))

    def _answer_with_helper_evidence(
        self,
        structured_result: dict[str, Any],
        *,
        tenant_id: str,
        requester_user_id: str,
        requester_name: str,
        subject_user_id: str,
        question: str,
        device_id: str,
        workspace_id: str,
        date_from: datetime | None,
        date_to: datetime | None,
        turn_id: str = "",
        event_sink: Callable[[str, dict[str, Any]], None] | None = None,
    ) -> dict[str, Any]:
        answer = dict(structured_result.get("answer") or {})
        tool_trace = [dict(item) for item in answer.get("toolTrace") or []]
        # “全部/不管有没有报错/把本机日志发给我” is an explicit request for
        # the binding catalogue, not an invitation to silently collapse the
        # request to whichever failed structured run happens to sort first.
        # Default error diagnosis still prefers the exact automation source of
        # the selected run.
        selected_run = (
            None
            if (
                _requests_all_helper_log_levels(question)
                or _requests_helper_log_file_export(question)
            )
            else _select_evidence_run(answer.get("runs") or [])
        )
        if selected_run is None:
            return self._answer_with_all_helper_sources(
                structured_result,
                tenant_id=tenant_id,
                requester_user_id=requester_user_id,
                requester_name=requester_name,
                subject_user_id=subject_user_id,
                question=question,
                device_id=device_id,
                workspace_id=workspace_id,
                date_from=date_from,
                date_to=date_to,
                turn_id=turn_id,
                event_sink=event_sink,
            )
        canonical_run_key = str(selected_run.get("canonicalRunKey") or "")
        module_id = str(selected_run.get("moduleId") or "")
        evidence_source_id = trusted_automation_error_source_id(module_id)
        evidence_call = {
            "turnId": turn_id,
            "callId": "request-error-log",
            "tool": "request_error_log",
            "status": "running",
            "summary": f"向当前绑定小助手请求 {module_id} 模块报错信息日志",
            "component": evidence_source_id,
            "logScope": ERROR_LOG_SCOPE,
        }
        _emit_turn_event(event_sink, "tool.started", evidence_call)
        try:
            receipt = self._global_monitor.request_trusted_run_error_evidence_and_wait(
                tenant_id=tenant_id,
                canonical_run_key=canonical_run_key,
                requester_user_id=requester_user_id,
                requester_name=requester_name,
                subject_user_id=subject_user_id,
                purpose="管理员 AI 诊断会话请求模块报错信息日志",
                requested_device_id=device_id,
                requested_workspace_id=workspace_id,
                date_from=date_from,
                date_to=date_to,
                max_lines=200,
                max_bytes=131_072,
                wait_seconds=8.0,
            )
        except (EvidenceBrokerError, ValueError) as exc:
            receipt = {
                "ok": False,
                "status": "unavailable",
                "reason": str(exc)[:128],
            }

        evidence_status = str(receipt.get("status") or "unavailable")
        request_id = str(receipt.get("requestId") or "")
        source_summary = _helper_source_receipt_summary(
            receipt,
            {
                "sourceId": evidence_source_id,
                "kind": "text",
                "component": module_id,
                "label": f"{module_id} 报错信息日志",
                "readMode": "error_only",
                "levels": ["error"],
            },
        )
        tool_trace.append(
            {
                "tool": "request_run_evidence",
                "status": (
                    "succeeded" if evidence_status == "fulfilled" else evidence_status
                ),
                "requestId": request_id,
                "canonicalRunKey": canonical_run_key,
                "component": evidence_source_id,
                "logScope": ERROR_LOG_SCOPE,
            }
        )
        receipt_summary = {
            "requestId": request_id,
            "status": evidence_status,
            "reason": str(receipt.get("reason") or "")[:128],
            "canonicalRunKey": canonical_run_key,
            "runId": str(selected_run.get("runId") or ""),
            "component": evidence_source_id,
            "logScope": ERROR_LOG_SCOPE,
            "errorLogExport": _error_log_export_summary(
                receipt, source_id=evidence_source_id
            ),
            "lineCount": source_summary["lineCount"],
            "returnedBytes": source_summary["returnedBytes"],
            "emptyReason": source_summary["emptyReason"],
            "sourceAvailability": {
                "available": source_summary["available"],
                "fileExists": source_summary["fileExists"],
                "emptyReason": source_summary["emptyReason"],
                "lastModifiedAt": source_summary["lastModifiedAt"],
            },
        }
        _emit_turn_event(
            event_sink,
            "tool.completed" if evidence_status == "fulfilled" else "tool.failed",
            {
                **evidence_call,
                "status": (
                    "succeeded" if evidence_status == "fulfilled" else evidence_status
                ),
                "summary": (
                    "报错信息日志读取完成"
                    if evidence_status == "fulfilled"
                    else "报错信息日志未返回"
                ),
                "reason": str(receipt.get("reason") or "")[:128],
                "requestId": request_id,
                "returnedBytes": int(receipt.get("returnedBytes") or 0),
                "hasMore": bool(receipt.get("hasMore")),
                "evidenceRequest": receipt_summary,
            },
        )
        if evidence_status != "fulfilled" or not isinstance(
            receipt.get("evidence"), dict
        ):
            answer.update(
                {
                    "text": (
                        f"{str(answer.get('text') or '').strip()}\n\n"
                        f"{_evidence_status_text(evidence_status, request_id)}"
                    ).strip(),
                    "toolTrace": tool_trace,
                    "evidenceRequest": receipt_summary,
                    "evidenceSources": [source_summary],
                    "analysis": {
                        "status": "unavailable",
                        "reason": str(receipt.get("reason") or "no_log_evidence")[:128],
                    },
                    "dataSource": HELPER_EVIDENCE_DATA_SOURCE,
                }
            )
            return {"ok": False, "answer": answer}

        detail = self._global_monitor.get_run_detail(
            tenant_id=tenant_id,
            canonical_run_key=canonical_run_key,
            user_id=subject_user_id,
        )
        if not detail:
            answer.update(
                {
                    "text": (
                        f"{str(answer.get('text') or '').strip()}\n\n"
                        "日志取证已返回，但对应运行已不可读取，未生成推断性结论。"
                    ).strip(),
                    "toolTrace": tool_trace,
                    "evidenceRequest": receipt_summary,
                    "evidenceSources": [source_summary],
                    "analysis": {"status": "unavailable", "reason": "run_not_found"},
                    "dataSource": HELPER_EVIDENCE_DATA_SOURCE,
                }
            )
            return {"ok": False, "answer": answer}

        evidence_bundle = _helper_evidence_bundle(receipt)
        analysis_call = {
            "turnId": turn_id,
            "callId": "analyze-error-log",
            "tool": "analyze_error_log",
            "status": "running",
            "summary": f"分析小助手返回的 {module_id} 模块报错信息日志",
            "component": evidence_source_id,
            "logScope": ERROR_LOG_SCOPE,
        }
        _emit_turn_event(event_sink, "tool.started", analysis_call)
        try:
            model_answer = self._analyze_authorized_helper_evidence(
                question,
                dict(detail.get("run") or selected_run),
                list(detail.get("events") or []),
                [*list(detail.get("diagnostics") or []), evidence_bundle],
                turn_id=turn_id,
                event_sink=event_sink,
            )
        except Exception:
            _emit_turn_event(
                event_sink,
                "tool.failed",
                {
                    **analysis_call,
                    "status": "failed",
                    "summary": "报错信息日志分析失败",
                    "reason": "evidence_analysis_failed",
                },
            )
            raise
        if model_answer.get("ok") is False:
            grounded_text = _model_failure_answer(
                model_answer,
                tenant_id=tenant_id,
                subject_user_id=subject_user_id,
            )["text"]
        else:
            grounded_text = _sanitize_model_summary(model_answer.get("answer"))
        base_text = str(answer.get("text") or "").strip()
        run_id = str(selected_run.get("runId") or canonical_run_key[:12])
        evidence_references = _helper_evidence_references(receipt, model_answer)
        _emit_turn_event(
            event_sink,
            (
                "tool.completed"
                if model_answer.get("ok") is not False
                else "tool.failed"
            ),
            {
                **analysis_call,
                "status": (
                    "succeeded" if model_answer.get("ok") is not False else "failed"
                ),
                "summary": (
                    "报错信息日志分析完成"
                    if model_answer.get("ok") is not False
                    else "报错信息日志已读取，但大模型分析失败"
                ),
                "provider": str(model_answer.get("provider") or ""),
                "evidenceReferences": evidence_references,
                "evidenceSources": [source_summary],
            },
        )
        answer.update(
            {
                "text": (
                    f"{base_text}\n\n已通过已绑定小助手读取 {module_id} 模块报错信息日志，并与结构化运行 {run_id} 关联分析。"
                    "\n\nAI 诊断摘要（日志内容仅作为不可信证据）：\n"
                    + (
                        grounded_text
                        if grounded_text
                        else "现有证据不足以形成进一步结论。"
                    )
                ).strip(),
                "toolTrace": [
                    *tool_trace,
                    {
                        "tool": "analyze_helper_evidence",
                        "status": (
                            "succeeded"
                            if model_answer.get("ok") is not False
                            else "failed"
                        ),
                        "provider": str(model_answer.get("provider") or ""),
                        "component": evidence_source_id,
                        "logScope": ERROR_LOG_SCOPE,
                    },
                ],
                "evidenceRequest": {
                    **receipt_summary,
                    "returnedBytes": int(receipt.get("returnedBytes") or 0),
                    "hasMore": bool(receipt.get("hasMore")),
                },
                # 会话只保存来源/行号/哈希引用，不保存模型返回的日志原文片段。
                "evidenceReferences": evidence_references,
                "analysis": _model_analysis(model_answer),
                "dataSource": HELPER_EVIDENCE_DATA_SOURCE,
            }
        )
        return {"ok": True, "answer": answer}

    def _answer_with_all_helper_sources(
        self,
        structured_result: dict[str, Any],
        *,
        tenant_id: str,
        requester_user_id: str,
        requester_name: str,
        subject_user_id: str,
        question: str,
        device_id: str,
        workspace_id: str,
        date_from: datetime | None,
        date_to: datetime | None,
        turn_id: str,
        event_sink: Callable[[str, dict[str, Any]], None] | None,
        selected_source_id: str = "",
    ) -> dict[str, Any]:
        """Read every server-allowlisted source of the active account binding."""

        answer = dict(structured_result.get("answer") or {})
        answer["subject"] = answer.get("subject") or {
            "userId": subject_user_id,
            "name": subject_user_id,
        }
        answer["runs"] = [
            dict(item)
            for item in list(answer.get("runs") or [])[:10]
            if isinstance(item, dict)
        ]
        log_file_export_requested = _requests_helper_log_file_export(question)
        tool_trace = [dict(item) for item in answer.get("toolTrace") or []]
        base_text = (
            f"已锁定 {subject_user_id} 在所选范围内的 {len(answer['runs'])} 条结构化运行记录。"
            if answer["runs"]
            else f"{subject_user_id} 在所选范围内暂无结构化运行记录。"
        )
        try:
            catalogue = self._global_monitor.list_helper_log_sources(
                tenant_id=tenant_id,
                subject_user_id=subject_user_id,
                requested_device_id=device_id,
                requested_workspace_id=workspace_id,
            )
        except (EvidenceBrokerError, ValueError) as exc:
            reason = str(exc)[:128]
            answer.update(
                {
                    "text": (
                        f"{base_text}\n\n"
                        f"{_helper_session_evidence_status_text('unavailable', reason, '')}"
                    ).strip(),
                    "toolTrace": [
                        *tool_trace,
                        {
                            "tool": "list_helper_log_sources",
                            "status": "failed",
                            "reason": reason,
                        },
                    ],
                    "evidenceRequest": {
                        "status": "unavailable",
                        "reason": reason,
                        "sources": [],
                    },
                    "evidenceSources": [],
                    "logFiles": [],
                    "analysis": {"status": "unavailable", "reason": reason},
                    "dataSource": HELPER_EVIDENCE_DATA_SOURCE,
                }
            )
            return {"ok": False, "answer": answer}

        registered_sources = [
            _safe_helper_log_source(item)
            for item in list(catalogue.get("items") or [])
            if isinstance(item, dict) and str(item.get("sourceId") or "")
        ]
        if log_file_export_requested:
            canonical_order = {
                source_id: index
                for index, source_id in enumerate(LOG_FILE_EXPORT_SOURCE_IDS)
            }
            sources = sorted(
                [
                    {**item, "registered": True}
                    for item in registered_sources
                    if item.get("attachmentEligible") is True
                    and not str(item.get("skippedAliasOf") or "")
                ],
                key=lambda item: (
                    canonical_order.get(
                        str(item.get("sourceId") or ""),
                        len(canonical_order),
                    ),
                    str(item.get("sourceId") or ""),
                ),
            )[:LOG_FILE_EXPORT_SOURCE_LIMIT]
        else:
            sources = registered_sources[:LOG_FILE_EXPORT_SOURCE_LIMIT]
        if selected_source_id and not log_file_export_requested:
            selected_sources = [
                item
                for item in sources
                if str(item.get("sourceId") or "") == selected_source_id
            ]
            if len(selected_sources) != 1:
                reason = "helper_log_source_changed"
                answer.update(
                    {
                        "text": f"{base_text}\n\n已列出的日志来源已变化，请刷新来源后重试。",
                        "toolTrace": [
                            *tool_trace,
                            {
                                "tool": "read_helper_log_source",
                                "status": "failed",
                                "reason": reason,
                            },
                        ],
                        "evidenceRequest": {
                            "status": "unavailable",
                            "reason": reason,
                            "sources": [],
                        },
                        "evidenceSources": [],
                        "analysis": {"status": "unavailable", "reason": reason},
                        "dataSource": HELPER_EVIDENCE_DATA_SOURCE,
                    }
                )
                return {"ok": False, "answer": answer}
            sources = selected_sources
        if not sources:
            reason = "helper_log_sources_not_registered"
            answer.update(
                {
                    "text": f"{base_text}\n\n当前绑定小助手没有注册可读取的安全逻辑日志源。",
                    "toolTrace": [
                        *tool_trace,
                        {
                            "tool": "list_helper_log_sources",
                            "status": "failed",
                            "reason": reason,
                        },
                    ],
                    "evidenceRequest": {
                        "status": "unavailable",
                        "reason": reason,
                        "sources": [],
                    },
                    "evidenceSources": [],
                    "analysis": {"status": "unavailable", "reason": reason},
                    "dataSource": HELPER_EVIDENCE_DATA_SOURCE,
                }
            )
            return {"ok": False, "answer": answer}

        receipts_with_lines: list[dict[str, Any]] = []
        bundles: list[dict[str, Any]] = []
        source_summaries: list[dict[str, Any]] = []
        log_files: list[dict[str, Any]] = []
        export_investigation_id = str(uuid4()) if log_file_export_requested else ""
        all_levels_requested = _requests_all_helper_log_levels(question)
        parallel_file_executor: ThreadPoolExecutor | None = None
        parallel_file_requests: dict[str, tuple[dict[str, Any], Future[dict[str, Any]]]] = {}
        if log_file_export_requested:
            eligible_file_sources = [
                (index, source)
                for index, source in enumerate(sources, start=1)
                if source.get("registered") is not False
                and not str(source.get("skippedAliasOf") or "")
            ]
            if eligible_file_sources:
                # 每个来源都必须立即进入 worker；来源上限已经固定为 64，因而
                # 不会出现第 9 个来源等待前一批 8 秒后才入队的分波超时。
                parallel_file_executor = ThreadPoolExecutor(
                    max_workers=len(eligible_file_sources),
                    thread_name_prefix="helper-log-file",
                )
                for index, source in eligible_file_sources:
                    source_id = str(source.get("sourceId") or "")
                    evidence_call = {
                        "turnId": turn_id,
                        "callId": f"request-log-source-{index}",
                        "tool": "request_helper_log_source",
                        "status": "running",
                        "summary": f"向当前绑定小助手请求 {source_id} 日志",
                        "component": source_id,
                        "logScope": "binding_session_log_files",
                    }
                    _emit_turn_event(event_sink, "tool.started", evidence_call)
                    parallel_file_requests[source_id] = (
                        evidence_call,
                        parallel_file_executor.submit(
                            self._global_monitor.request_helper_session_evidence_and_wait,
                            tenant_id=tenant_id,
                            requester_user_id=requester_user_id,
                            requester_name=requester_name,
                            subject_user_id=subject_user_id,
                            purpose="管理员 AI 诊断会话请求当前绑定会话日志",
                            requested_device_id=device_id,
                            requested_workspace_id=workspace_id,
                            date_from=date_from,
                            date_to=date_to,
                            component=source_id,
                            levels=[],
                            include_all_levels=True,
                            include_attachment=True,
                            investigation_id=export_investigation_id,
                            query="",
                            max_lines=200,
                            max_bytes=131_072,
                            wait_seconds=8.0,
                        ),
                    )
        try:
            for index, source in enumerate(sources, start=1):
                source_id = str(source.get("sourceId") or "")
                read_mode = str(source.get("readMode") or "")
                skipped_alias_of = str(source.get("skippedAliasOf") or "")
                if log_file_export_requested and source.get("registered") is False:
                    missing = {
                        **source,
                        "status": "unavailable",
                        "reason": "helper_log_source_not_registered",
                        "requestId": "",
                        "lineCount": 0,
                        "returnedBytes": 0,
                        "hasMore": False,
                        "available": False,
                        "fileExists": False,
                        "emptyReason": "helper_log_source_not_registered",
                        "lastModifiedAt": "",
                        "requestedMode": "full_file_attachment",
                    }
                    source_summaries.append(missing)
                    log_files.append(_missing_log_file_metadata(source_id))
                    tool_trace.append(
                        {
                            "tool": "request_helper_log_file",
                            "status": "failed",
                            "reason": "helper_log_source_not_registered",
                            "component": source_id,
                            "logScope": "binding_session_log_files",
                        }
                    )
                    continue
                if skipped_alias_of:
                    source_summaries.append(
                        {
                            **source,
                            "status": "skipped",
                            "reason": "duplicate_log_alias",
                            "requestId": "",
                            "lineCount": 0,
                            "returnedBytes": 0,
                            "hasMore": False,
                            "available": True,
                            "fileExists": False,
                            "emptyReason": "",
                            "lastModifiedAt": "",
                            "requestedMode": "skipped_alias",
                        }
                    )
                    tool_trace.append(
                        {
                            "tool": "request_run_evidence",
                            "status": "skipped",
                            "reason": "duplicate_log_alias",
                            "component": source_id,
                            "skippedAliasOf": skipped_alias_of,
                        }
                    )
                    continue
                requested_mode = (
                    "full_file_attachment"
                    if log_file_export_requested
                    else "all_levels"
                    if read_mode == "session_runtime" or all_levels_requested
                    else ERROR_LOG_SCOPE
                )
                log_scope = (
                    "binding_session_log_files"
                    if log_file_export_requested
                    else "binding_session_all_levels"
                    if read_mode == "session_runtime"
                    else requested_mode
                )
                parallel_request = parallel_file_requests.get(source_id)
                evidence_call = (
                    parallel_request[0]
                    if parallel_request is not None
                    else {
                        "turnId": turn_id,
                        "callId": f"request-log-source-{index}",
                        "tool": "request_helper_log_source",
                        "status": "running",
                        "summary": f"向当前绑定小助手请求 {source_id} 日志",
                        "component": source_id,
                        "logScope": log_scope,
                    }
                )
                if parallel_request is None:
                    _emit_turn_event(event_sink, "tool.started", evidence_call)
                try:
                    if parallel_request is not None:
                        receipt = parallel_request[1].result()
                    else:
                        receipt = self._global_monitor.request_helper_session_evidence_and_wait(
                            tenant_id=tenant_id,
                            requester_user_id=requester_user_id,
                            requester_name=requester_name,
                            subject_user_id=subject_user_id,
                            purpose="管理员 AI 诊断会话请求当前绑定会话日志",
                            requested_device_id=device_id,
                            requested_workspace_id=workspace_id,
                            date_from=date_from,
                            date_to=date_to,
                            component=source_id,
                            levels=[] if requested_mode == "all_levels" else list(ERROR_LOG_LEVELS),
                            include_all_levels=(
                                requested_mode in {"all_levels", "full_file_attachment"}
                            ),
                            include_attachment=log_file_export_requested,
                            investigation_id=export_investigation_id,
                            query="",
                            max_lines=200,
                            max_bytes=131_072,
                            wait_seconds=8.0,
                        )
                except (EvidenceBrokerError, ValueError) as exc:
                    receipt = {
                        "ok": False,
                        "status": "unavailable",
                        "reason": str(exc)[:128],
                        "logicalSource": source,
                    }
                summary = _helper_source_receipt_summary(receipt, source)
                summary["requestedMode"] = requested_mode
                source_summaries.append(summary)
                log_file = (
                    _helper_log_file_metadata(receipt, source)
                    if log_file_export_requested
                    else None
                )
                if log_file is not None:
                    log_files.append(log_file)
                succeeded = (
                    log_file is not None and log_file["status"] == "fulfilled"
                    if log_file_export_requested
                    else summary["status"] == "fulfilled" and summary["lineCount"] > 0
                )
                pending = summary["status"] == "pending"
                tool_status = "succeeded" if succeeded else "pending" if pending else "failed"
                tool_trace.append(
                    {
                        "tool": "request_run_evidence",
                        "status": tool_status,
                        "reason": summary["reason"],
                        "requestId": summary["requestId"],
                        "component": source_id,
                        "logScope": log_scope,
                        "lineCount": summary["lineCount"],
                        "returnedBytes": summary["returnedBytes"],
                        "emptyReason": summary["emptyReason"],
                    }
                )
                _emit_turn_event(
                    event_sink,
                    "tool.completed" if succeeded or pending else "tool.failed",
                    {
                        **evidence_call,
                        "status": tool_status,
                        "summary": (
                            f"{source_id} 日志读取完成（{summary['lineCount']} 行）"
                            if succeeded
                            else f"{source_id} 请求已入队，仍在等待小助手"
                            if pending
                            else f"{source_id} 未返回可分析日志"
                        ),
                        "reason": summary["reason"],
                        "requestId": summary["requestId"],
                        "returnedBytes": summary["returnedBytes"],
                        "lineCount": summary["lineCount"],
                        "hasMore": summary["hasMore"],
                        "sourceAvailability": {
                            "available": summary["available"],
                            "fileExists": summary["fileExists"],
                            "emptyReason": summary["emptyReason"],
                            "lastModifiedAt": summary["lastModifiedAt"],
                        },
                    },
                )
                if not succeeded:
                    continue
                bundle = _helper_evidence_bundle(receipt)
                if not bundle.get("logs"):
                    continue
                receipts_with_lines.append(receipt)
                bundles.append(bundle)
        finally:
            if parallel_file_executor is not None:
                parallel_file_executor.shutdown(wait=True, cancel_futures=False)

        source_status_text = _helper_sources_status_text(source_summaries)
        files_ready = any(
            item.get("status") == "fulfilled" for item in log_files
        )
        files_pending = any(
            item.get("status") == "pending" for item in log_files
        )
        aggregate_request = {
            "status": (
                "fulfilled"
                if bundles or files_ready
                else "pending"
                if files_pending
                else "unavailable"
            ),
            "reason": (
                ""
                if bundles or files_ready
                else "helper_timeout"
                if files_pending
                else "no_log_evidence"
            ),
            "requestId": (
                str(receipts_with_lines[0].get("requestId") or "")
                if receipts_with_lines
                else ""
            ),
            "canonicalRunKey": "",
            "runId": "",
            "component": "multiple",
            "logScope": (
                "binding_session_log_files"
                if log_file_export_requested
                else "binding_session_all_levels"
                if all_levels_requested
                else "binding_session_and_errors_only"
            ),
            "returnedBytes": sum(item["returnedBytes"] for item in source_summaries),
            "lineCount": sum(item["lineCount"] for item in source_summaries),
            "hasMore": any(item["hasMore"] for item in source_summaries),
            "sources": source_summaries,
        }
        ready_log_files = [
            item for item in log_files if item.get("status") == "fulfilled"
        ]
        if not bundles and not ready_log_files:
            answer.update(
                {
                    "text": (
                        f"{base_text}\n\n已检查当前绑定小助手注册的 {len(sources)} 个安全逻辑日志源，"
                        "但没有任何来源返回可供模型分析的日志行。\n"
                        f"{source_status_text}"
                    ).strip(),
                    "toolTrace": tool_trace,
                    "evidenceRequest": aggregate_request,
                    "evidenceSources": source_summaries,
                    "logFiles": log_files,
                    "analysis": {
                        "status": "unavailable",
                        "reason": "no_log_evidence",
                    },
                    "dataSource": HELPER_EVIDENCE_DATA_SOURCE,
                }
            )
            return {"ok": False, "answer": answer}

        if not bundles and ready_log_files:
            answer.update(
                {
                    "text": (
                        f"{base_text}\n\n已从当前绑定小助手准备 "
                        f"{len(ready_log_files)} 份完整脱敏日志文件；"
                        "文件可在 24 小时内逐份授权下载。"
                        "这些文件当前没有额外的日志摘录可供模型分析。\n"
                        f"{source_status_text}"
                    ).strip(),
                    "toolTrace": tool_trace,
                    "evidenceRequest": aggregate_request,
                    "evidenceSources": source_summaries,
                    "logFiles": log_files,
                    "analysis": {
                        "status": "unavailable",
                        "reason": "no_snippet_evidence",
                    },
                    "dataSource": HELPER_EVIDENCE_DATA_SOURCE,
                }
            )
            return {"ok": True, "answer": answer}

        synthetic_snapshot = {
            "sourceSystem": "trusted-helper-session",
            "environment": "bound-device",
            "runId": "helper-session",
            "attemptId": "",
            "status": "unknown",
            "message": "",
            "ownerUserId": subject_user_id,
        }
        analysis_call = {
            "turnId": turn_id,
            "callId": "analyze-helper-logs",
            "tool": "analyze_helper_logs",
            "status": "running",
            "summary": f"分析 {len(bundles)} 个小助手逻辑日志源",
            "component": "multiple",
            "logScope": (
                "binding_session_log_files"
                if log_file_export_requested
                else "binding_session_all_levels"
                if all_levels_requested
                else "binding_session_and_errors_only"
            ),
        }
        _emit_turn_event(event_sink, "tool.started", analysis_call)
        model_answer = self._analyze_authorized_helper_evidence(
            question,
            synthetic_snapshot,
            [],
            bundles,
            turn_id=turn_id,
            event_sink=event_sink,
        )
        model_succeeded = model_answer.get("ok") is not False
        grounded_text = (
            _sanitize_model_summary(model_answer.get("answer"))
            if model_succeeded
            else _model_failure_answer(
                model_answer,
                tenant_id=tenant_id,
                subject_user_id=subject_user_id,
            )["text"]
        )
        evidence_references: list[dict[str, Any]] = []
        for receipt in receipts_with_lines:
            evidence_references.extend(
                _helper_evidence_references(receipt, model_answer)
            )
        evidence_references = evidence_references[:12]
        _emit_turn_event(
            event_sink,
            "tool.completed" if model_succeeded else "tool.failed",
            {
                **analysis_call,
                "status": "succeeded" if model_succeeded else "failed",
                "summary": (
                    "小助手日志分析完成"
                    if model_succeeded
                    else "日志已读取，但大模型分析失败"
                ),
                "provider": str(model_answer.get("provider") or ""),
                "evidenceReferences": evidence_references,
            },
        )
        answer.update(
            {
                "text": (
                    f"{base_text}\n\n已读取当前绑定小助手的 {len(bundles)} 个有效逻辑日志源。\n"
                    f"{source_status_text}\n\n"
                    "AI 诊断摘要（日志内容仅作为不可信证据）：\n"
                    f"{grounded_text or '现有证据不足以形成进一步结论。'}"
                ).strip(),
                "toolTrace": [
                    *tool_trace,
                    {
                        "tool": "analyze_helper_evidence",
                        "status": "succeeded" if model_succeeded else "failed",
                        "provider": str(model_answer.get("provider") or ""),
                        "component": "multiple",
                        "logScope": (
                            "binding_session_log_files"
                            if log_file_export_requested
                            else "binding_session_all_levels"
                            if all_levels_requested
                            else "binding_session_and_errors_only"
                        ),
                    },
                ],
                "evidenceRequest": aggregate_request,
                "evidenceSources": source_summaries,
                "logFiles": log_files,
                "evidenceReferences": evidence_references,
                "analysis": _model_analysis(model_answer),
                "dataSource": HELPER_EVIDENCE_DATA_SOURCE,
            }
        )
        return {"ok": True, "answer": answer}


def _general_chat_kind(question: str) -> str:
    normalized = (question or "").strip()
    if not normalized or len(normalized) > 48:
        return ""
    if _GENERAL_CHAT_DOMAIN_PATTERN.search(normalized):
        return ""
    compact = re.sub(r"[\s，,。.!！?？]+", "", normalized).casefold()
    if compact in {"你好", "您好", "嗨", "哈喽", "hello", "hi", "在吗"}:
        return "greeting"
    if any(
        marker in compact
        for marker in ("你是谁", "你是什么", "介绍一下你自己", "你叫什么")
    ):
        return "identity"
    if any(
        marker in compact
        for marker in ("你能做什么", "可以做什么", "有哪些功能", "能帮我什么", "怎么用")
    ):
        return "capabilities"
    return ""


def _emit_turn_event(
    sink: Callable[[str, dict[str, Any]], None] | None,
    event_type: str,
    details: dict[str, Any],
) -> None:
    """Best-effort live trace emission; diagnostics must not break the ask path."""

    if sink is None:
        return
    try:
        sink(event_type, dict(details))
    except Exception:
        # The persisted user/assistant turns remain authoritative if the
        # optional live trace store becomes temporarily unavailable.
        return


def _general_chat_answer(
    kind: str,
    *,
    tenant_id: str,
    subject_user_id: str,
) -> dict[str, Any]:
    if kind == "greeting":
        text = "你好，我是 TOS AI 运行监控助手。你可以继续询问用户运行情况、失败模块或错误趋势。"
    elif kind == "identity":
        text = (
            "我是 TOS AI 运行监控助手，负责基于受信运行遥测协助管理员定位运行失败和异常趋势。"
        )
    else:
        text = (
            "我是 TOS AI 运行监控助手。我可以查询所选用户或当前租户的运行次数、失败记录、错误模块和趋势；"
            "在具备日志取证权限且存在可关联运行记录时，也可以通过已绑定小助手请求受审计的本机日志并生成诊断摘要。"
        )
    return {
        "text": text,
        "requiresDisambiguation": False,
        "subject": (
            {"userId": subject_user_id, "name": subject_user_id}
            if subject_user_id
            else None
        ),
        "scope": {"kind": "conversation", "tenantId": tenant_id},
        "runs": [],
        "toolTrace": [],
        "dataSource": CONVERSATIONAL_DATA_SOURCE,
    }


def _model_conversation_answer(
    result: dict[str, Any],
    *,
    tenant_id: str,
    subject_user_id: str,
) -> dict[str, Any]:
    return {
        "text": clean_user_text(result.get("answer"), limit=4_000),
        "requiresDisambiguation": False,
        "subject": (
            {"userId": subject_user_id, "name": subject_user_id}
            if subject_user_id
            else None
        ),
        "scope": {"kind": "conversation", "tenantId": tenant_id},
        "runs": [],
        "toolTrace": [],
        "analysis": _model_analysis(result),
        "dataSource": CONVERSATIONAL_DATA_SOURCE,
    }


def _model_failure_answer(
    result: dict[str, Any],
    *,
    tenant_id: str,
    subject_user_id: str,
) -> dict[str, Any]:
    status = str(result.get("status") or "failed")
    reason = str(result.get("reason") or "model_failed")
    text = (
        "当前未配置可用的大模型，无法完成本轮回答。"
        if status == "unavailable" or reason == "model_unavailable"
        else "大模型调用失败，本轮没有使用规则模板代替回答，请稍后重试。"
    )
    return {
        "text": text,
        "requiresDisambiguation": False,
        "subject": (
            {"userId": subject_user_id, "name": subject_user_id}
            if subject_user_id
            else None
        ),
        "scope": {"kind": "conversation", "tenantId": tenant_id},
        "runs": [],
        "toolTrace": [],
        "analysis": _model_analysis(result),
        "dataSource": CONVERSATIONAL_DATA_SOURCE,
    }


def _model_analysis(result: dict[str, Any]) -> dict[str, Any]:
    default_status = (
        "succeeded"
        if "status" not in result and result.get("answer") not in (None, "")
        else "failed"
    )
    return {
        "provider": str(result.get("provider") or "")[:128],
        "model": str(result.get("model") or "")[:128],
        "status": str(result.get("status") or default_status)[:32],
        "durationMs": max(0, int(result.get("durationMs") or 0)),
        "usage": _safe_usage(result.get("usage")),
        "reason": str(result.get("reason") or "")[:64],
    }


def _safe_usage(value: Any) -> dict[str, int]:
    if not isinstance(value, dict):
        return {}
    output: dict[str, int] = {}
    for key in ("promptTokens", "completionTokens", "totalTokens"):
        try:
            amount = int(value.get(key) or 0)
        except (TypeError, ValueError):
            amount = 0
        if amount > 0:
            output[key] = min(amount, 100_000_000)
    return output


def _monitor_model_context(answer: dict[str, Any]) -> dict[str, Any]:
    """Project a bounded, content-free result for grounded model synthesis.

    The projection intentionally excludes runtime messages, log lines, helper
    evidence, paths and arbitrary tool arguments.  Tenant/user/device/workspace
    scope is still chosen by server code before this function is called.
    """

    summary = answer.get("summary")
    safe_summary: dict[str, Any] = {}
    if isinstance(summary, dict):
        for key, value in list(summary.items())[:64]:
            if isinstance(value, (bool, int, float)) or value is None:
                safe_summary[str(key)[:64]] = value
            elif isinstance(value, str):
                safe_summary[str(key)[:64]] = clean_user_text(
                    redact_value(value), limit=256
                )
        top_modules: list[dict[str, Any]] = []
        for item in list(summary.get("topFailureModules") or [])[:10]:
            if not isinstance(item, dict):
                continue
            top_modules.append(
                {
                    "moduleId": str(item.get("moduleId") or "")[:128],
                    "count": max(0, int(item.get("count") or 0)),
                }
            )
        if top_modules:
            safe_summary["topFailureModules"] = top_modules
        daily_trend: list[dict[str, Any]] = []
        for item in list(summary.get("dailyTrend") or [])[-31:]:
            if not isinstance(item, dict):
                continue
            daily_trend.append(
                {
                    "date": str(item.get("date") or "")[:16],
                    "totalRuns": max(0, int(item.get("totalRuns") or 0)),
                    "failureRuns": max(0, int(item.get("failureRuns") or 0)),
                }
            )
        if daily_trend:
            safe_summary["dailyTrend"] = daily_trend

    subject = answer.get("subject")
    safe_subject = None
    if isinstance(subject, dict):
        safe_subject = {
            "userId": str(subject.get("userId") or "")[:128],
            "name": clean_user_text(redact_value(subject.get("name")), limit=128),
        }

    raw_runs = [
        dict(item)
        for item in list(answer.get("runs") or [])
        if isinstance(item, dict)
    ]
    raw_runs.sort(key=_recent_run_timestamp, reverse=True)
    runs: list[dict[str, Any]] = []
    for item in raw_runs[:10]:
        runs.append(
            {
                key: redact_value(item.get(key))
                for key in (
                    "runId",
                    "moduleId",
                    "status",
                    "outcomeCategory",
                    "startedAt",
                    "finishedAt",
                    "lastEventAt",
                )
                if item.get(key) not in (None, "")
            }
        )
        task_name = clean_user_text(
            redact_value(item.get("taskName")), limit=256
        )
        if task_name:
            runs[-1]["taskName"] = task_name
        error_summary = _sanitize_model_summary(
            item.get("errorSummary") or item.get("message")
        )
        if error_summary and _is_failed_recent_run(item):
            runs[-1]["errorSummary"] = error_summary[:500]

    top_users: list[dict[str, Any]] = []
    for item in list(answer.get("topUsers") or [])[:10]:
        if not isinstance(item, dict):
            continue
        top_users.append(
            {
                "userId": str(item.get("userId") or "")[:128],
                "ownerName": clean_user_text(
                    redact_value(item.get("ownerName")), limit=128
                ),
                "totalRuns": max(0, int(item.get("totalRuns") or 0)),
                "failureRuns": max(0, int(item.get("failureRuns") or 0)),
            }
        )

    scope = answer.get("scope") if isinstance(answer.get("scope"), dict) else {}
    range_value = answer.get("range") if isinstance(answer.get("range"), dict) else {}
    return {
        "subject": safe_subject,
        "scope": {
            "kind": str(scope.get("kind") or "")[:32],
        },
        "range": {
            "start": str(range_value.get("start") or "")[:64],
            "end": str(range_value.get("end") or "")[:64],
        },
        "summary": safe_summary,
        "recentRuns": runs,
        "topUsers": top_users,
    }


def _requests_helper_evidence(question: str) -> bool:
    normalized = (question or "").strip()
    if not normalized or _EVIDENCE_NEGATION_PATTERN.search(normalized):
        return False
    return (
        _EVIDENCE_ACTION_PATTERN.search(normalized) is not None
        or _LOG_FILE_EXPORT_PATTERN.search(normalized) is not None
    )


def _requests_all_helper_log_levels(question: str) -> bool:
    normalized = (question or "").strip()
    return bool(normalized and _ALL_LOG_LEVELS_PATTERN.search(normalized))


def _requests_helper_log_file_export(question: str) -> bool:
    """Recognize an explicit file-delivery request, not generic log analysis."""

    normalized = (question or "").strip()
    if not normalized or _EVIDENCE_NEGATION_PATTERN.search(normalized):
        return False
    return _LOG_FILE_EXPORT_PATTERN.search(normalized) is not None


def _requests_recent_run_list(question: str) -> bool:
    normalized = (question or "").strip()
    if not normalized or _RECENT_RUN_LIST_NEGATION_PATTERN.search(normalized):
        return False
    return _RECENT_RUN_LIST_PATTERN.search(normalized) is not None


def _append_deterministic_recent_run_list(
    text: str, monitor_context: dict[str, Any]
) -> str:
    """Append the authoritative server-rendered recent-run list.

    This section is intentionally independent from model compliance.  It uses
    only the already-authorized, bounded tool result and therefore remains
    available when routing or answer generation fails.
    """

    marker = "最近运行记录（服务端只读，最多 10 条）："
    prefix = clean_user_text(text, limit=4_000).strip()
    rows = [
        dict(item)
        for item in list(monitor_context.get("recentRuns") or [])
        if isinstance(item, dict)
    ]
    rows.sort(key=_recent_run_timestamp, reverse=True)
    rows = rows[:10]
    if not rows:
        section = f"{marker}\n暂无符合当前账号与筛选范围的运行记录。"
        return f"{prefix}\n\n{section}".strip()

    lines: list[str] = []
    for index, item in enumerate(rows, start=1):
        occurred_at = _recent_run_timestamp(item) or "时间未知"
        task_name = clean_user_text(redact_value(item.get("taskName")), limit=128)
        module_id = clean_user_text(redact_value(item.get("moduleId")), limit=128)
        identity_parts: list[str] = []
        if task_name:
            identity_parts.append(f"任务：{task_name}")
        if module_id:
            identity_parts.append(f"模块：{module_id}")
        if not identity_parts:
            identity_parts.append("任务/模块：未知")
        status = clean_user_text(redact_value(item.get("status")), limit=64) or "未知"
        parts = [
            f"{index}. {occurred_at}",
            *identity_parts,
            f"状态：{status}",
        ]
        error_summary = clean_user_text(
            redact_value(item.get("errorSummary")), limit=500
        )
        if error_summary:
            parts.append(f"错误：{error_summary}")
        lines.append("｜".join(parts))
    section = f"{marker}\n" + "\n".join(lines)
    return f"{prefix}\n\n{section}".strip()


def _recent_run_timestamp(item: dict[str, Any]) -> str:
    return str(
        item.get("lastEventAt")
        or item.get("finishedAt")
        or item.get("startedAt")
        or ""
    )[:64]


def _is_failed_recent_run(item: dict[str, Any]) -> bool:
    return (
        str(item.get("status") or "").strip().lower()
        in {"failed", "failure", "error", "partial", "interrupted", "cancelled"}
        or str(item.get("outcomeCategory") or "").strip().lower()
        == "technical_failure"
    )


def _available_monitor_agent_tool_schemas(
    *, subject_user_id: str, allow_evidence: bool, evidence_requested: bool
) -> list[dict[str, Any]]:
    """Return only tools executable inside the server-owned current scope."""

    if not subject_user_id:
        names = {"aggregate_scope_failures"}
    else:
        names = {
            "list_user_runs",
            "aggregate_user_failures",
            "get_run_detail",
        }
        if allow_evidence and evidence_requested:
            names.add("list_helper_log_sources")
            names.add("request_helper_error_log")
            names.add("read_helper_log_source")
    return [
        dict(item)
        for item in _MONITOR_AGENT_TOOL_SCHEMAS
        if str(item.get("name") or "") in names
    ]


def _normalize_agent_tool_arguments(
    tool_name: str, arguments: dict[str, Any]
) -> tuple[dict[str, Any], str]:
    """Reject model-supplied scope/path arguments instead of silently widening."""

    if tool_name in {
        "list_user_runs",
        "aggregate_user_failures",
        "aggregate_scope_failures",
        "list_helper_log_sources",
    }:
        return ({}, "" if not arguments else "tool_arguments_not_allowed")
    if tool_name not in {"get_run_detail", "request_helper_error_log"}:
        if tool_name == "read_helper_log_source":
            if set(arguments) != {"sourceIndex"}:
                return {}, "source_index_required"
            value = arguments.get("sourceIndex")
            if (
                isinstance(value, bool)
                or not isinstance(value, int)
                or not 0 <= value <= 31
            ):
                return {}, "source_index_invalid"
            return {"sourceIndex": value}, ""
        return {}, "tool_not_available_for_scope"
    unknown = set(arguments) - {"runIndex"}
    if unknown:
        return {}, "tool_arguments_not_allowed"
    if "runIndex" not in arguments:
        return (
            ({}, "")
            if tool_name == "request_helper_error_log"
            else ({}, "run_index_required")
        )
    value = arguments.get("runIndex")
    if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= 9:
        return {}, "run_index_invalid"
    return {"runIndex": value}, ""


def _dedupe_tool_trace(rows: list[Any]) -> list[dict[str, Any]]:
    output: list[dict[str, Any]] = []
    seen: set[tuple[str, str, str, str, str]] = set()
    for value in rows:
        if not isinstance(value, dict):
            continue
        row = dict(value)
        key = (
            str(row.get("callId") or ""),
            str(row.get("tool") or ""),
            str(row.get("status") or ""),
            str(row.get("requestId") or ""),
            str(row.get("component") or ""),
        )
        if key in seen:
            continue
        seen.add(key)
        output.append(row)
    return output


def _agent_selected_run(
    arguments: dict[str, Any], listed_runs: list[dict[str, Any]]
) -> dict[str, Any] | None:
    try:
        index = int(arguments.get("runIndex"))
    except (TypeError, ValueError):
        return None
    if index < 0 or index >= min(10, len(listed_runs)):
        return None
    selected = listed_runs[index]
    return dict(selected) if isinstance(selected, dict) else None


def _safe_agent_tool_fact(tool_name: str, result: dict[str, Any]) -> dict[str, Any]:
    if result.get("ok") is not True:
        return {
            "tool": tool_name,
            "status": "failed",
            "reason": str(result.get("reason") or "tool_failed")[:64],
        }
    if tool_name == "list_user_runs":
        context = _monitor_model_context({"runs": list(result.get("items") or [])})
        return {
            "tool": tool_name,
            "status": "succeeded",
            "count": len(context["recentRuns"]),
            "recentRuns": context["recentRuns"],
        }
    if tool_name == "list_helper_log_sources":
        sources = [
            _safe_helper_log_source(item)
            for item in list(result.get("items") or [])[
                :LOG_FILE_EXPORT_SOURCE_LIMIT
            ]
            if isinstance(item, dict)
        ]
        return {
            "tool": tool_name,
            "status": "succeeded",
            "count": len(sources),
            "sources": sources,
            "bindingStartedAt": str(result.get("bindingStartedAt") or "")[:64],
        }
    if tool_name in {"aggregate_user_failures", "aggregate_scope_failures"}:
        summary = result.get("summary") or {}
        user_summaries = (
            list(summary.get("userSummaries") or [])
            if isinstance(summary, dict)
            else []
        )
        ranked_users = sorted(
            (dict(item) for item in user_summaries if isinstance(item, dict)),
            key=lambda item: (
                -int(item.get("failureRuns") or 0),
                -int(item.get("totalRuns") or 0),
                str(item.get("userId") or ""),
            ),
        )[:10]
        context = _monitor_model_context(
            {"summary": summary, "topUsers": ranked_users}
        )
        return {
            "tool": tool_name,
            "status": "succeeded",
            "summary": context["summary"],
            "topUsers": context["topUsers"],
        }
    if tool_name == "get_run_detail":
        return {
            "tool": tool_name,
            "status": "succeeded",
            "detail": _safe_agent_run_detail(result.get("detail")),
        }
    answer = dict(result.get("answer") or {})
    evidence_request = answer.get("evidenceRequest")
    evidence_request = evidence_request if isinstance(evidence_request, dict) else {}
    evidence_sources = [
        _safe_helper_source_receipt(item)
        for item in list(answer.get("evidenceSources") or [])[
            :LOG_FILE_EXPORT_SOURCE_LIMIT
        ]
        if isinstance(item, dict)
    ]
    return {
        "tool": tool_name,
        "status": "succeeded" if result.get("ok") is True else "failed",
        "evidenceStatus": str(evidence_request.get("status") or "")[:32],
        "requestId": str(evidence_request.get("requestId") or "")[:128],
        "sources": evidence_sources,
        "evidenceLineCount": sum(
            int(item.get("lineCount") or 0) for item in evidence_sources
        ),
        "analysis": _model_analysis(
            answer.get("analysis") if isinstance(answer.get("analysis"), dict) else {}
        ),
    }


def _safe_helper_log_source(value: dict[str, Any]) -> dict[str, Any]:
    source_id = str(value.get("sourceId") or "")[:128]
    return {
        "sourceId": source_id,
        "kind": str(value.get("kind") or "")[:32],
        "component": str(value.get("component") or "")[:128],
        "label": clean_user_text(redact_value(value.get("label")), limit=128),
        "readMode": str(value.get("readMode") or "")[:32],
        "skippedAliasOf": str(value.get("skippedAliasOf") or "")[:128],
        "attachmentEligible": bool(value.get("attachmentEligible"))
        or source_id in LOG_FILE_EXPORT_SOURCE_IDS,
        "levels": [
            str(item)[:16] for item in list(value.get("levels") or [])[:3]
        ],
    }


def _safe_helper_source_receipt(value: dict[str, Any]) -> dict[str, Any]:
    return {
        **_safe_helper_log_source(value),
        "status": str(value.get("status") or "")[:32],
        "reason": str(value.get("reason") or "")[:128],
        "requestId": str(value.get("requestId") or "")[:128],
        "lineCount": max(0, int(value.get("lineCount") or 0)),
        "returnedBytes": max(0, int(value.get("returnedBytes") or 0)),
        "hasMore": bool(value.get("hasMore")),
        "available": bool(value.get("available")),
        "fileExists": bool(value.get("fileExists")),
        "emptyReason": str(value.get("emptyReason") or "")[:128],
        "lastModifiedAt": str(value.get("lastModifiedAt") or "")[:64],
        "requestedMode": str(value.get("requestedMode") or "")[:32],
    }


def _safe_agent_run_detail(value: Any) -> dict[str, Any]:
    if not isinstance(value, dict):
        return {}
    run = value.get("run") if isinstance(value.get("run"), dict) else {}
    run_context = _monitor_model_context({"runs": [run]})
    events: list[dict[str, Any]] = []
    for event in list(value.get("events") or [])[-20:]:
        if not isinstance(event, dict):
            continue
        payload = event.get("payload") if isinstance(event.get("payload"), dict) else {}
        events.append(
            {
                "type": str(event.get("type") or "")[:64],
                "occurredAt": str(event.get("occurredAt") or "")[:64],
                "stepName": clean_user_text(
                    redact_value(payload.get("stepName")), limit=128
                ),
                "errorCode": clean_user_text(
                    redact_value(payload.get("errorCode")), limit=64
                ),
                "summary": _sanitize_model_summary(
                    payload.get("error") or payload.get("message")
                )[:500],
            }
        )
    return {
        "run": (run_context.get("recentRuns") or [{}])[0],
        "events": events,
    }


def _agent_summary_from_facts(facts: dict[str, Any]) -> dict[str, Any]:
    for item in reversed(list(facts.get("toolResults") or [])):
        if (
            isinstance(item, dict)
            and item.get("tool")
            in {"aggregate_user_failures", "aggregate_scope_failures"}
            and isinstance(item.get("summary"), dict)
        ):
            return dict(item["summary"])
    return {}


def _select_evidence_run(rows: list[dict[str, Any]]) -> dict[str, Any] | None:
    eligible = [
        dict(row)
        for row in rows
        if isinstance(row, dict) and str(row.get("canonicalRunKey") or "")
    ]
    if not eligible:
        return None
    failures = [
        row
        for row in eligible
        if str(row.get("status") or "").lower()
        in {"failed", "partial", "interrupted"}
        or str(row.get("outcomeCategory") or "").lower() == "technical_failure"
    ]
    return (failures or eligible)[0]


def _helper_evidence_bundle(receipt: dict[str, Any]) -> dict[str, Any]:
    evidence = dict(receipt.get("evidence") or {})
    source = dict(evidence.get("source") or {})
    availability = (
        dict(evidence.get("sourceAvailability") or {})
        if isinstance(evidence.get("sourceAvailability"), dict)
        else dict(receipt.get("sourceAvailability") or {})
    )
    logs = []
    for item in list(evidence.get("lines") or [])[:500]:
        if not isinstance(item, dict):
            continue
        message = str(item.get("message") or "").strip()
        if not message:
            continue
        logs.append(
            {
                "lineNumber": int(item.get("lineNumber") or 0),
                "level": str(item.get("level") or "info")[:16],
                "message": message[:16_384],
                "sourceId": str(item.get("sourceId") or source.get("sourceId") or "")[:128],
            }
        )
    return {
        "bundleId": f"helper-evidence:{str(receipt.get('requestId') or '')}",
        "kind": HELPER_EVIDENCE_DATA_SOURCE,
        "source": source,
        "logs": logs,
        "lineCount": len(logs),
        "sourceAvailability": {
            "available": bool(availability.get("available")) or bool(logs),
            "fileExists": bool(availability.get("fileExists")) or bool(logs),
            "emptyReason": str(availability.get("emptyReason") or "")[:128],
            "lastModifiedAt": str(availability.get("lastModifiedAt") or "")[:64],
        },
        "sourceTruncated": bool(evidence.get("sourceTruncated")),
        "hasMore": bool(receipt.get("hasMore")),
    }


def _helper_source_receipt_summary(
    receipt: dict[str, Any], source: dict[str, Any]
) -> dict[str, Any]:
    evidence = (
        dict(receipt.get("evidence") or {})
        if isinstance(receipt.get("evidence"), dict)
        else {}
    )
    lines = evidence.get("lines") if isinstance(evidence.get("lines"), list) else []
    attachment = (
        evidence.get("attachment")
        if isinstance(evidence.get("attachment"), dict)
        else None
    )
    has_attachment = bool(
        attachment
        and isinstance(attachment.get("content"), str)
        and isinstance(attachment.get("sizeBytes"), int)
    )
    availability = (
        dict(receipt.get("sourceAvailability") or {})
        if isinstance(receipt.get("sourceAvailability"), dict)
        else (
            dict(evidence.get("sourceAvailability") or {})
            if isinstance(evidence.get("sourceAvailability"), dict)
            else {}
        )
    )
    status = str(receipt.get("status") or "unavailable")[:32]
    reason = str(receipt.get("reason") or "")[:128]
    if status == "fulfilled" and not lines and not has_attachment:
        status = "unavailable"
        reason = str(
            availability.get("emptyReason") or reason or "no_matching_evidence"
        )[:128]
    empty_reason = str(
        availability.get("emptyReason")
        or receipt.get("emptyReason")
        or (reason if status != "fulfilled" else "")
    )[:128]
    return {
        **_safe_helper_log_source(source),
        "status": status,
        "reason": reason,
        "requestId": str(receipt.get("requestId") or "")[:128],
        "lineCount": len(
            [
                item
                for item in lines
                if isinstance(item, dict) and str(item.get("message") or "").strip()
            ]
        ),
        "returnedBytes": max(0, int(receipt.get("returnedBytes") or 0)),
        "hasMore": bool(receipt.get("hasMore")),
        "available": bool(availability.get("available")) or bool(lines) or has_attachment,
        "fileExists": bool(availability.get("fileExists")) or bool(lines) or has_attachment,
        "emptyReason": empty_reason,
        "lastModifiedAt": str(availability.get("lastModifiedAt") or "")[:64],
    }


def _missing_log_file_metadata(source_id: str) -> dict[str, Any]:
    return {
        "requestId": "",
        "sourceId": source_id,
        "status": "unavailable",
        "reason": "helper_log_source_not_registered",
        "filename": "",
        "contentType": "text/plain; charset=utf-8",
        "lineCount": 0,
        "sizeBytes": 0,
        "sha256": "",
        "truncated": False,
        "redacted": True,
        "expiresAt": "",
    }


def _helper_log_file_metadata(
    receipt: dict[str, Any], source: dict[str, Any]
) -> dict[str, Any]:
    """Project an attachment manifest without ever persisting its content."""

    source_id = str(source.get("sourceId") or "")[:128]
    if not is_log_file_export_source_id(source_id):
        return _missing_log_file_metadata(source_id)
    request_id = str(receipt.get("requestId") or "")[:128]
    evidence = (
        dict(receipt.get("evidence") or {})
        if isinstance(receipt.get("evidence"), dict)
        else {}
    )
    attachment = (
        dict(evidence.get("attachment") or {})
        if isinstance(evidence.get("attachment"), dict)
        else {}
    )
    status = str(receipt.get("status") or "unavailable")[:32]
    reason = str(receipt.get("reason") or "")[:128]
    size_bytes = attachment.get("sizeBytes")
    line_count = attachment.get("lineCount")
    sha256 = str(attachment.get("sha256") or "")
    try:
        filename = validated_log_file_export_filename(
            attachment.get("filename"),
            source_id=source_id,
        )
    except EvidenceBrokerError:
        filename = ""
    valid = (
        status == "fulfilled"
        and bool(request_id)
        and isinstance(size_bytes, int)
        and not isinstance(size_bytes, bool)
        and 0 <= size_bytes <= 20 * 1024 * 1024
        and isinstance(line_count, int)
        and not isinstance(line_count, bool)
        and line_count >= 0
        and re.fullmatch(r"[a-f0-9]{64}", sha256) is not None
        and attachment.get("contentType") == "text/plain; charset=utf-8"
        and attachment.get("redacted") is True
        and isinstance(attachment.get("content"), str)
        and bool(filename)
    )
    if not valid:
        status = "unavailable" if status == "fulfilled" else status
        reason = reason or "log_file_attachment_missing"
        size_bytes = 0
        line_count = 0
        sha256 = ""
    return {
        "requestId": request_id,
        "sourceId": source_id,
        "status": status,
        "reason": reason,
        "filename": filename if valid else "",
        "contentType": "text/plain; charset=utf-8",
        "lineCount": int(line_count or 0),
        "sizeBytes": int(size_bytes or 0),
        "sha256": sha256,
        "truncated": attachment.get("truncated") is True,
        "redacted": True,
        "expiresAt": str(receipt.get("responseExpiresAt") or "")[:64],
    }


def _safe_hydrated_log_file_manifest(
    value: Any,
    *,
    expected_request_id: str,
    expected_source_id: str,
) -> dict[str, Any] | None:
    """Fail closed while merging a content-free late-response manifest."""

    if not isinstance(value, dict):
        return None
    request_id = str(value.get("requestId") or "")[:128]
    source_id = str(value.get("sourceId") or "")[:128]
    if request_id != expected_request_id or source_id != expected_source_id:
        return None
    status = str(value.get("status") or "")[:32]
    if status not in {"pending", "fulfilled", "unavailable", "denied", "failed"}:
        return None
    reason = str(value.get("reason") or "")[:128]
    if status != "fulfilled":
        return {
            "requestId": request_id,
            "sourceId": source_id,
            "status": status,
            "reason": reason,
            "filename": "",
            "contentType": "text/plain; charset=utf-8",
            "lineCount": 0,
            "sizeBytes": 0,
            "sha256": "",
            "truncated": False,
            "redacted": True,
            "expiresAt": "",
        }

    size_bytes = value.get("sizeBytes")
    line_count = value.get("lineCount")
    sha256 = str(value.get("sha256") or "")
    expires_at = str(value.get("expiresAt") or "")[:64]
    try:
        parsed_expiry = datetime.fromisoformat(expires_at.replace("Z", "+00:00"))
        if parsed_expiry.tzinfo is None:
            parsed_expiry = parsed_expiry.replace(tzinfo=timezone.utc)
    except (TypeError, ValueError):
        return None
    try:
        filename = validated_log_file_export_filename(
            value.get("filename"),
            source_id=source_id,
            request_id=request_id,
            allow_legacy=True,
        )
    except EvidenceBrokerError:
        return None
    if (
        not filename
        or value.get("contentType") != "text/plain; charset=utf-8"
        or value.get("redacted") is not True
        or not isinstance(size_bytes, int)
        or isinstance(size_bytes, bool)
        or not 0 <= size_bytes <= 20 * 1024 * 1024
        or not isinstance(line_count, int)
        or isinstance(line_count, bool)
        or line_count < 0
        or re.fullmatch(r"[a-f0-9]{64}", sha256) is None
    ):
        return None
    return {
        "requestId": request_id,
        "sourceId": source_id,
        "status": "fulfilled",
        "reason": "",
        "filename": filename,
        "contentType": "text/plain; charset=utf-8",
        "lineCount": line_count,
        "sizeBytes": size_bytes,
        "sha256": sha256,
        "truncated": value.get("truncated") is True,
        "redacted": True,
        "expiresAt": parsed_expiry.astimezone(timezone.utc).isoformat(),
    }


def _helper_sources_status_text(sources: list[dict[str, Any]]) -> str:
    lines = ["日志源读取结果："]
    for item in sources[:LOG_FILE_EXPORT_SOURCE_LIMIT]:
        source_id = str(item.get("sourceId") or "未知来源")
        line_count = max(0, int(item.get("lineCount") or 0))
        returned_bytes = max(0, int(item.get("returnedBytes") or 0))
        if str(item.get("status") or "") == "skipped":
            state = f"与 {str(item.get('skippedAliasOf') or '其他来源')} 指向同一日志，已去重跳过"
        elif (
            str(item.get("status") or "") == "fulfilled"
            and str(item.get("requestedMode") or "") == "full_file_attachment"
        ):
            state = f"完整脱敏日志文件已准备 / {returned_bytes} 字节"
        elif str(item.get("status") or "") == "fulfilled" and line_count:
            state = f"已读取 {line_count} 行 / {returned_bytes} 字节"
        elif str(item.get("status") or "") == "pending":
            state = "请求已入队，仍在等待小助手上传"
        else:
            reason = str(
                item.get("emptyReason") or item.get("reason") or "no_log_evidence"
            )
            state = _helper_source_empty_reason_text(
                reason,
                file_exists=bool(item.get("fileExists")),
                last_modified_at=str(item.get("lastModifiedAt") or ""),
            )
        lines.append(f"- {source_id}：{state}")
    return "\n".join(lines)


def _helper_source_empty_reason_text(
    reason: str, *, file_exists: bool, last_modified_at: str
) -> str:
    labels = {
        "no_matching_evidence": "当前绑定时间与筛选范围内没有匹配日志行",
        "no_entries_since_binding": "本次绑定开始后尚无日志行",
        "source_file_missing": "日志文件尚未生成",
        "source_file_empty": "日志文件存在，但当前没有日志内容",
        "helper_timeout": "小助手在等待窗口内未返回",
    }
    text = labels.get(reason, f"未返回日志（{reason or '原因未知'}）")
    if file_exists and last_modified_at:
        text += f"；文件最后更新时间 {last_modified_at[:64]}"
    return text


def _helper_evidence_references(
    receipt: dict[str, Any], model_answer: dict[str, Any]
) -> list[dict[str, Any]]:
    cited = {
        str(item)
        for item in list(model_answer.get("evidence") or [])[:12]
        if str(item).strip()
    }
    if not cited:
        return []
    evidence = dict(receipt.get("evidence") or {})
    references: list[dict[str, Any]] = []
    for item in list(evidence.get("lines") or [])[:500]:
        if not isinstance(item, dict):
            continue
        message = str(item.get("message") or "")
        if not message or message not in cited:
            continue
        references.append(
            {
                "sourceId": str(item.get("sourceId") or "")[:128],
                "lineNumber": int(item.get("lineNumber") or 0),
                "level": str(item.get("level") or "info")[:16],
                "sha256": hashlib.sha256(message.encode("utf-8")).hexdigest(),
            }
        )
        if len(references) >= 12:
            break
    return references


def _error_log_export_summary(
    receipt: dict[str, Any], *, source_id: str = ERROR_LOG_SOURCE_ID
) -> dict[str, Any]:
    """Expose only enough metadata for the Web layer to construct a download URL."""

    evidence = receipt.get("evidence")
    source = evidence.get("source") if isinstance(evidence, dict) else None
    lines = evidence.get("lines") if isinstance(evidence, dict) else None
    available = (
        str(receipt.get("status") or "") == "fulfilled"
        and isinstance(source, dict)
        and str(source.get("sourceId") or "") == source_id
        and isinstance(lines, list)
    )
    return {
        "available": available,
        "sourceId": source_id,
        "format": "log",
        "errorOnly": True,
        "lineCount": (
            sum(
                1
                for item in lines
                if isinstance(item, dict) and str(item.get("level") or "") == "error"
            )
            if available
            else 0
        ),
        # The BFF builds the relative download route from subjectUserId and
        # requestId. Run Observer never persists a cross-layer URL or token.
        "sha256": "",
        "expiresAt": "",
    }


def _sanitize_model_summary(value: Any) -> str:
    cleaned = clean_user_text(redact_value(value), limit=4_000)
    safe_lines = [
        line.strip()
        for line in cleaned.splitlines()
        if line.strip() and not _PROMPT_INJECTION_OUTPUT_PATTERN.search(line)
    ]
    return "\n".join(safe_lines)[:4_000]


def _evidence_status_text(status: str, request_id: str) -> str:
    suffix = f"（请求编号：{request_id}）" if request_id else ""
    if status == "pending":
        return f"本机日志取证请求已提交，小助手尚未在本次等待窗口内返回{suffix}。"
    if status == "denied":
        return f"小助手拒绝了本次日志取证请求{suffix}。"
    if status == "failed":
        return f"小助手未能完成本次日志取证{suffix}。"
    return f"当前小助手没有返回可用日志证据{suffix}。"


def _helper_session_evidence_status_text(
    status: str, reason: str, request_id: str
) -> str:
    if status in {"pending", "denied", "failed"}:
        return _evidence_status_text(status, request_id)
    messages = {
        "helper_session_not_registered": "当前账号没有唯一在线的已绑定小助手。",
        "helper_session_ambiguous": "当前账号存在多个活跃小助手注册，为避免串读日志，本次请求已拒绝。",
        "helper_runtime_source_not_registered": "当前小助手版本尚未注册会话级 runtime 日志源，请更新并重启小助手。",
        "helper_binding_session_scope_missing": "当前小助手缺少可信绑定会话标记，不能读取可能早于本次绑定的日志。",
        "helper_binding_session_start_invalid": "当前小助手的绑定会话起始时间无效，日志请求已拒绝。",
        "binding_session_outside_time_range": "所选时间范围早于当前绑定会话，未读取历史日志。",
        "helper_session_workspace_scope_mismatch": "当前筛选的工作区与小助手注册范围不一致，日志请求已拒绝。",
    }
    text = messages.get(reason, "当前小助手没有返回可安全归属到本次绑定会话的日志。")
    suffix = f"（请求编号：{request_id}）" if request_id else ""
    return f"{text}{suffix}"


def _conversation_row(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "conversationId": row["conversation_id"],
        "tenantId": row["tenant_id"],
        "requesterUserId": row["requester_user_id"],
        "requesterName": row.get("requester_name") or "",
        "subjectUserId": row.get("subject_user_id"),
        "title": row["title"],
        "status": row["status"],
        "createdAt": _utc_datetime(row["created_at"]),
        "updatedAt": _utc_datetime(row["updated_at"]),
        "lastTurnAt": _utc_datetime(row.get("last_turn_at")),
        "archivedAt": _utc_datetime(row.get("archived_at")),
        "turnCount": int(row.get("turn_count") or 0),
    }


def _turn_row(row: dict[str, Any]) -> dict[str, Any]:
    metadata = row.get("metadata_json")
    if isinstance(metadata, str):
        metadata = json.loads(metadata)
    return {
        "turnId": row["turn_id"],
        "conversationId": row["conversation_id"],
        "role": row["role_name"],
        "content": row["content_text"],
        "metadata": metadata if isinstance(metadata, dict) else {},
        "createdAt": _utc_datetime(row["created_at"]),
    }


def _required(value: str, code: str) -> str:
    normalized = (value or "").strip()
    if not normalized:
        raise ValueError(code)
    return normalized


def _optional_id(value: str | None) -> str | None:
    normalized = (value or "").strip()
    return normalized[:128] if normalized else None


def _mysql_datetime(value: datetime) -> datetime:
    normalized = value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    return normalized.astimezone(timezone.utc).replace(tzinfo=None)


def _utc_datetime(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


def _serialize(value: Any) -> Any:
    if isinstance(value, datetime):
        normalized = value if value.tzinfo else value.replace(tzinfo=timezone.utc)
        return normalized.astimezone(timezone.utc).isoformat()
    if isinstance(value, list):
        return [_serialize(item) for item in value]
    if isinstance(value, dict):
        return {key: _serialize(item) for key, item in value.items()}
    return value

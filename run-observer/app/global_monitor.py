from __future__ import annotations

from collections import Counter
from datetime import datetime, timedelta, timezone
import re
from typing import Any
from uuid import UUID, uuid4

from agent_runtime import (
    ToolDefinition,
    ToolInvocationContext,
    ToolPermissionDenied,
    ToolRegistry,
)

from .contracts import RunQuery
from .durable_evidence import (
    ERROR_DIAGNOSTICS_SOURCE_ID,
    HELPER_RUNTIME_COMPONENT,
    HELPER_RUNTIME_SOURCE_ID,
)
from .evidence_contracts import (
    LOG_FILE_ATTACHMENT_MAX_BYTES,
    EvidenceAttachmentRequest,
    EvidenceRequestSpec,
    EvidenceTimeRange,
)
from .store import EventStore


GLOBAL_MONITOR_READ_CAPABILITY = "global-monitor:read"
GLOBAL_MONITOR_EVIDENCE_CAPABILITY = "global-monitor-evidence:request"
_TRUSTED_AUTOMATION_MODULE_ID_PATTERN = re.compile(
    r"^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$"
)


class GlobalMonitorPermissionError(PermissionError):
    pass


class GlobalMonitorService:
    """面向管理员对话的租户强制只读工具和受审计取证请求。"""

    def __init__(self, store: EventStore, evidence_broker: Any) -> None:
        self._store = store
        self._evidence_broker = evidence_broker

    def resolve_user(self, *, tenant_id: str, query: str, limit: int = 20) -> dict[str, Any]:
        tenant_id = _required(tenant_id, "tenant_required")
        query = _required(query, "user_query_required")
        rows, _ = self._store.list_runs(
            RunQuery(page=1, pageSize=100, tenantId=tenant_id, keyword=query)
        )
        normalized = query.casefold()
        if not rows:
            rows = self._tenant_runs(tenant_id, maximum=1_000)
        users: dict[str, dict[str, Any]] = {}
        for row in rows:
            user_id = str(row.get("ownerUserId") or "")
            name = str(row.get("ownerName") or "")
            if not user_id:
                continue
            if (
                normalized not in user_id.casefold()
                and normalized not in name.casefold()
                and user_id.casefold() not in normalized
                and (not name or name.casefold() not in normalized)
            ):
                continue
            current = users.setdefault(
                user_id,
                {
                    "userId": user_id,
                    "name": name,
                    "latestRunAt": row.get("lastEventAt"),
                    "deviceIds": set(),
                    "workspaceIds": set(),
                },
            )
            if row.get("deviceId"):
                current["deviceIds"].add(str(row["deviceId"]))
            if row.get("workspaceId"):
                current["workspaceIds"].add(str(row["workspaceId"]))
            if row.get("lastEventAt") and (
                not current.get("latestRunAt") or row["lastEventAt"] > current["latestRunAt"]
            ):
                current["latestRunAt"] = row["lastEventAt"]
                current["name"] = name or current["name"]
        ordered = sorted(
            users.values(),
            key=lambda item: (item["name"].casefold() != normalized, item["userId"].casefold() != normalized, item["name"]),
        )[: max(1, min(50, limit))]
        for item in ordered:
            item["deviceIds"] = sorted(item["deviceIds"])
            item["workspaceIds"] = sorted(item["workspaceIds"])
        return {"ok": True, "items": _serialize(ordered), "total": len(ordered)}

    def answer_question(
        self,
        *,
        tenant_id: str,
        requester_user_id: str,
        question: str,
        requester_name: str = "",
        user_id: str = "",
        device_id: str = "",
        workspace_id: str = "",
        date_from: datetime | None = None,
        date_to: datetime | None = None,
    ) -> dict[str, Any]:
        tenant_id = _required(tenant_id, "tenant_required")
        requester_user_id = _required(requester_user_id, "requester_required")
        question = _required(question, "question_required")
        tool_trace: list[dict[str, Any]] = []
        resolved: dict[str, Any] | None = None
        if user_id:
            matches = self.resolve_user(tenant_id=tenant_id, query=user_id, limit=20)
            resolved = next(
                (item for item in matches["items"] if item["userId"] == user_id),
                {"userId": user_id, "name": user_id, "deviceIds": [], "workspaceIds": []},
            )
            tool_trace.append({"tool": "resolve_user", "status": "succeeded", "count": len(matches["items"])})
        else:
            matches = self.resolve_user(tenant_id=tenant_id, query=question, limit=20)
            tool_trace.append({"tool": "resolve_user", "status": "succeeded", "count": len(matches["items"])})
            if len(matches["items"]) == 1:
                resolved = matches["items"][0]
            elif len(matches["items"]) > 1:
                return {
                    "ok": True,
                    "answer": {
                        "text": "匹配到多个用户，请先确认要查看哪一个账号。",
                        "requiresDisambiguation": True,
                        "candidates": matches["items"],
                        "toolTrace": tool_trace,
                    },
                }
        if not resolved:
            return {
                "ok": True,
                "answer": {
                    "text": "没有在当前租户的运行记录中找到对应用户。",
                    "requiresDisambiguation": True,
                    "candidates": [],
                    "toolTrace": tool_trace,
                },
            }
        end = date_to or datetime.now(timezone.utc)
        start = date_from or end - timedelta(days=_question_days(question))
        summary = self.aggregate_user_failures(
            tenant_id=tenant_id,
            user_id=str(resolved["userId"]),
            date_from=start,
            date_to=end,
            device_id=device_id,
            workspace_id=workspace_id,
        )
        tool_trace.append({"tool": "aggregate_user_failures", "status": "succeeded", "failureRuns": summary["failureRuns"]})
        recent = self.list_user_runs(
            tenant_id=tenant_id,
            user_id=str(resolved["userId"]),
            page=1,
            page_size=20,
            device_id=device_id,
            workspace_id=workspace_id,
            date_from=start,
            date_to=end,
        )
        tool_trace.append({"tool": "list_user_runs", "status": "succeeded", "count": len(recent["items"])})
        display_name = str(resolved.get("name") or resolved["userId"])
        if summary["failureRuns"]:
            module_text = "、".join(
                f"{item['moduleId']} {item['count']} 次"
                for item in summary["topFailureModules"][:5]
            )
            text = (
                f"{display_name} 在所选时间范围内共有 {summary['totalRuns']} 次运行，"
                f"其中 {summary['failureRuns']} 次需要关注。"
                + (f"主要集中在：{module_text}。" if module_text else "")
            )
        else:
            text = f"{display_name} 在所选时间范围内共有 {summary['totalRuns']} 次运行，未发现技术错误。"
        return {
            "ok": True,
            "answer": {
                "text": text,
                "requiresDisambiguation": False,
                "requester": {"userId": requester_user_id, "name": requester_name},
                "subject": resolved,
                "range": {"start": start, "end": end},
                "summary": summary,
                "runs": recent["items"],
                "toolTrace": tool_trace,
            },
        }

    def answer_scope_question(
        self,
        *,
        tenant_id: str,
        requester_user_id: str,
        question: str,
        requester_name: str = "",
        device_id: str = "",
        workspace_id: str = "",
        date_from: datetime | None = None,
        date_to: datetime | None = None,
    ) -> dict[str, Any]:
        """回答当前租户的全用户问题，不尝试从问题文本猜测单个用户。"""

        tenant_id = _required(tenant_id, "tenant_required")
        requester_user_id = _required(requester_user_id, "requester_required")
        question = _required(question, "question_required")
        end = date_to or datetime.now(timezone.utc)
        start = date_from or end - timedelta(days=_question_days(question))
        summary = self.aggregate_scope_failures(
            tenant_id=tenant_id,
            date_from=start,
            date_to=end,
            device_id=device_id,
            workspace_id=workspace_id,
        )
        ranked_users = sorted(
            (
                dict(item)
                for item in summary.get("userSummaries") or []
                if int(item.get("failureRuns") or 0) > 0
            ),
            key=lambda item: (
                -int(item.get("failureRuns") or 0),
                -int(item.get("totalRuns") or 0),
                str(item.get("userId") or ""),
            ),
        )[:10]
        if summary["failureRuns"]:
            ranking = "、".join(
                f"{str(item.get('ownerName') or item.get('userId') or '未知用户')} "
                f"{int(item.get('failureRuns') or 0)} 次"
                for item in ranked_users[:5]
            )
            text = (
                f"当前租户在所选时间范围内已扫描 {summary['scannedRuns']} 次运行，"
                f"其中 {summary['failureRuns']} 次需要关注。"
                + (f"错误较多的用户：{ranking}。" if ranking else "")
            )
        else:
            text = (
                f"当前租户在所选时间范围内共有 {summary['scannedRuns']} 次运行，"
                "未发现技术错误。"
            )
        if summary.get("truncated"):
            text += (
                f"结果为有界扫描（{summary['scannedRuns']}/"
                f"{summary['totalMatchingRuns']}），请缩小时间范围获得完整排行。"
            )
        tool_trace = [
            {
                "tool": "aggregate_scope_failures",
                "status": "succeeded",
                "scannedRuns": summary["scannedRuns"],
                "failureRuns": summary["failureRuns"],
                "truncated": summary["truncated"],
            }
        ]
        return {
            "ok": True,
            "answer": {
                "text": text,
                "requiresDisambiguation": False,
                "requester": {
                    "userId": requester_user_id,
                    "name": requester_name,
                },
                "subject": None,
                "scope": {"kind": "all_users", "tenantId": tenant_id},
                "range": {"start": start, "end": end},
                "summary": summary,
                "topUsers": ranked_users,
                "runs": summary.get("recentFailures") or [],
                "toolTrace": tool_trace,
            },
        }

    def list_user_runs(
        self,
        *,
        tenant_id: str,
        user_id: str,
        page: int = 1,
        page_size: int = 20,
        device_id: str = "",
        workspace_id: str = "",
        module_id: str = "",
        status: str = "",
        date_from: datetime | None = None,
        date_to: datetime | None = None,
    ) -> dict[str, Any]:
        tenant_id = _required(tenant_id, "tenant_required")
        user_id = _required(user_id, "user_required")
        rows, total = self._store.list_runs(
            RunQuery(
                page=max(1, page),
                pageSize=max(1, min(100, page_size)),
                tenantId=tenant_id,
                ownerUserId=user_id,
                deviceId=device_id,
                workspaceId=workspace_id,
                moduleId=module_id,
                status=status,
                dateFrom=date_from,
                dateTo=date_to,
            )
        )
        return {"ok": True, "items": _serialize(rows), "total": total, "page": page, "pageSize": page_size}

    def aggregate_user_failures(
        self,
        *,
        tenant_id: str,
        user_id: str,
        date_from: datetime | None = None,
        date_to: datetime | None = None,
        device_id: str = "",
        workspace_id: str = "",
    ) -> dict[str, Any]:
        tenant_id = _required(tenant_id, "tenant_required")
        user_id = _required(user_id, "user_required")
        return self.aggregate_scope_failures(
            tenant_id=tenant_id,
            user_id=user_id,
            date_from=date_from,
            date_to=date_to,
            device_id=device_id,
            workspace_id=workspace_id,
        )

    def aggregate_scope_failures(
        self,
        *,
        tenant_id: str,
        user_id: str = "",
        date_from: datetime | None = None,
        date_to: datetime | None = None,
        device_id: str = "",
        workspace_id: str = "",
    ) -> dict[str, Any]:
        """仅聚合结构化运行遥测；不会读取或请求用户本机原始日志。"""

        tenant_id = _required(tenant_id, "tenant_required")
        user_id = (user_id or "").strip()
        end = date_to or datetime.now(timezone.utc)
        start = date_from or end - timedelta(days=7)
        if start > end:
            raise ValueError("date_from_after_date_to")
        selected: list[dict[str, Any]] = []
        total_matching = 0
        for page in range(1, 11):
            rows, total = self._store.list_runs(
                RunQuery(
                    page=page,
                    pageSize=100,
                    tenantId=tenant_id,
                    ownerUserId=user_id,
                    deviceId=device_id,
                    workspaceId=workspace_id,
                    dateFrom=start,
                    dateTo=end,
                )
            )
            total_matching = max(total_matching, int(total))
            selected.extend(rows)
            if page * 100 >= total:
                break
        failures = [row for row in selected if _is_failure(row)]
        module_counts = Counter(str(row.get("moduleId") or "unknown") for row in failures)
        fingerprint_counts = Counter(str(row.get("errorFingerprint") or "unclassified") for row in failures)
        status_counts = Counter(str(row.get("status") or "unknown") for row in selected)
        days = max(1, min(90, (end.date() - start.date()).days + 1))
        trend: dict[str, dict[str, Any]] = {}
        for offset in range(days):
            day = (start.date() + timedelta(days=offset)).isoformat()
            trend[day] = {"date": day, "totalRuns": 0, "failureRuns": 0}
        users: dict[str, dict[str, Any]] = {}
        for row in selected:
            occurred_at = _as_utc_datetime(
                row.get("lastEventAt")
                or row.get("finishedAt")
                or row.get("startedAt")
            )
            if occurred_at:
                day = occurred_at.astimezone(timezone.utc).date().isoformat()
                if day in trend:
                    trend[day]["totalRuns"] += 1
                    if _is_failure(row):
                        trend[day]["failureRuns"] += 1
            owner_user_id = str(row.get("ownerUserId") or "")
            if not owner_user_id:
                continue
            current = users.setdefault(
                owner_user_id,
                {
                    "userId": owner_user_id,
                    "ownerName": str(row.get("ownerName") or ""),
                    "totalRuns": 0,
                    "failureRuns": 0,
                    "lastRunAt": None,
                    "lastStatus": "",
                    "deviceIds": set(),
                    "workspaceIds": set(),
                },
            )
            current["totalRuns"] += 1
            if _is_failure(row):
                current["failureRuns"] += 1
            if row.get("deviceId"):
                current["deviceIds"].add(str(row["deviceId"]))
            if row.get("workspaceId"):
                current["workspaceIds"].add(str(row["workspaceId"]))
            if occurred_at and (
                current["lastRunAt"] is None or occurred_at > current["lastRunAt"]
            ):
                current["lastRunAt"] = occurred_at
                current["lastStatus"] = str(row.get("status") or "")
                current["ownerName"] = str(row.get("ownerName") or current["ownerName"])
        user_summaries = sorted(
            users.values(),
            key=lambda item: item["lastRunAt"] or datetime.min.replace(tzinfo=timezone.utc),
            reverse=True,
        )
        for item in user_summaries:
            item["deviceIds"] = sorted(item["deviceIds"])
            item["workspaceIds"] = sorted(item["workspaceIds"])
        return {
            "ok": True,
            "tenantId": tenant_id,
            "userId": user_id or None,
            "range": {"start": start, "end": end},
            "totalRuns": len(selected),
            "scannedRuns": len(selected),
            "totalMatchingRuns": total_matching,
            "truncated": len(selected) < total_matching,
            "failureRuns": len(failures),
            "statusCounts": dict(status_counts),
            "topFailureModules": [
                {"moduleId": key, "count": count} for key, count in module_counts.most_common(10)
            ],
            "topFingerprints": [
                {"fingerprint": key, "count": count} for key, count in fingerprint_counts.most_common(10)
            ],
            "recentFailures": _serialize(failures[:20]),
            "dailyTrend": list(trend.values()),
            "userSummaries": _serialize(user_summaries),
            "generatedAt": datetime.now(timezone.utc),
            "dataSource": "structured_run_telemetry",
        }

    def get_run_detail(
        self,
        *,
        tenant_id: str,
        canonical_run_key: str,
        user_id: str = "",
    ) -> dict[str, Any] | None:
        tenant_id = _required(tenant_id, "tenant_required")
        run = self._store.get_run_by_key(canonical_run_key)
        if not run:
            return None
        self._authorize_run(run, tenant_id=tenant_id, user_id=user_id)
        return {
            "ok": True,
            "run": _serialize(run),
            "events": _serialize(self._store.list_events_by_key(canonical_run_key)),
            "diagnostics": _serialize(self._store.list_diagnostic_bundles_by_key(canonical_run_key)),
            "analyses": _serialize(self._store.list_analyses_by_key(canonical_run_key)),
        }

    def request_run_evidence(
        self,
        *,
        tenant_id: str,
        canonical_run_key: str,
        requester_user_id: str,
        purpose: str,
        component: str,
        requester_name: str = "",
        subject_user_id: str = "",
        query: str = "",
        max_lines: int = 500,
        max_bytes: int = 262_144,
    ) -> dict[str, Any]:
        spec = self._build_evidence_request_spec(
            tenant_id=tenant_id,
            canonical_run_key=canonical_run_key,
            requester_user_id=requester_user_id,
            purpose=purpose,
            component=component,
            requester_name=requester_name,
            subject_user_id=subject_user_id,
            query=query,
            max_lines=max_lines,
            max_bytes=max_bytes,
        )
        if spec is None:
            return {"ok": False, "reason": "run_not_found"}
        request_id = self._evidence_broker.enqueue(spec)
        return {"ok": True, "requestId": request_id, "status": "queued"}

    def request_helper_session_evidence_and_wait(
        self,
        *,
        tenant_id: str,
        requester_user_id: str,
        requester_name: str,
        subject_user_id: str,
        purpose: str,
        requested_device_id: str = "",
        requested_workspace_id: str = "",
        date_from: datetime | None = None,
        date_to: datetime | None = None,
        query: str = "",
        max_lines: int = 200,
        max_bytes: int = 131_072,
        wait_seconds: float = 8.0,
        component: str = HELPER_RUNTIME_COMPONENT,
        levels: list[str] | None = None,
        include_all_levels: bool = False,
        include_attachment: bool = False,
        investigation_id: str = "",
    ) -> dict[str, Any]:
        """零运行场景仅请求当前绑定会话的 Helper runtime 日志。

        该路径不使用历史 automation-launcher 注册，也不依赖浏览器提供的账号、
        source 或 session 标识；全部范围来自当前唯一的可信 Helper 注册。
        """

        tenant_id = _required(tenant_id, "tenant_required")
        requester_user_id = _required(requester_user_id, "requester_required")
        subject_user_id = _required(subject_user_id, "subject_user_required")
        purpose = _required(purpose, "purpose_required")
        session = self._evidence_broker.resolve_active_helper_runtime_session(
            tenant_id=tenant_id,
            owner_user_id=subject_user_id,
            requested_device_id=(requested_device_id or "").strip()[:128],
        )
        requested_workspace = (requested_workspace_id or "").strip()[:128]
        if requested_workspace and requested_workspace != session.workspace_id:
            raise ValueError("helper_session_workspace_scope_mismatch")

        now = datetime.now(timezone.utc)
        requested_start = _as_utc_datetime(date_from)
        requested_end = _as_utc_datetime(date_to)
        start = max(
            value
            for value in (session.started_at, requested_start)
            if value is not None
        )
        end = min(requested_end or now, now)
        if end < start:
            return {
                "ok": False,
                "status": "unavailable",
                "reason": "binding_session_outside_time_range",
            }
        selected_component = (component or "").strip()
        registered_sources = {
            source.source_id: source for source in session.logical_sources
        }
        if selected_component == HELPER_RUNTIME_COMPONENT:
            # Backwards-compatible server-side alias; the request sent to the
            # Helper uses the stable logical source ID.
            selected_component = HELPER_RUNTIME_SOURCE_ID
        selected_source = registered_sources.get(selected_component)
        if selected_source is None:
            raise ValueError("helper_session_source_not_allowed")
        if selected_source.read_mode == "alias":
            # Compatibility aliases remain visible so operators understand the
            # Helper catalogue, but a batch read must use the canonical source
            # and never feed the same physical log to the model twice.
            raise ValueError("helper_session_source_alias")
        if include_attachment and not selected_source.attachment_eligible:
            raise ValueError("helper_session_attachment_source_not_allowed")
        # The administrator error-log flow is intentionally not configurable
        # by the browser: it always selects the exact diagnostics source and
        # filters before paging so informational lines cannot consume budget.
        selected_levels = (
            []
            if (
                include_attachment
                or selected_source.read_mode == "session_runtime"
                or include_all_levels
            )
            else ["error"]
        )
        trusted_investigation_id = str(uuid4())
        if investigation_id:
            try:
                trusted_investigation_id = str(UUID(str(investigation_id)))
            except (TypeError, ValueError, AttributeError) as exc:
                raise ValueError("helper_session_investigation_id_invalid") from exc
        spec = EvidenceRequestSpec(
            sourceSystem=session.source_system,
            environment=session.environment,
            instanceId=session.instance_id,
            deviceId=session.device_id,
            tenantId=tenant_id,
            ownerUserId=subject_user_id,
            workspaceId=session.workspace_id,
            bindingSessionId=session.session_id,
            canonicalRunKey="",
            runId="",
            attemptId="",
            component=selected_component,
            timeRange=EvidenceTimeRange(start=start, end=end),
            direction="both",
            maxLines=max(1, min(200, max_lines)),
            # Keep the ordinary model-page budget small.  The repository adds
            # attachment.maxBytes only to its private response/accounting cap;
            # Helpers and the BFF continue to see this <=2 MiB page limit.
            maxBytes=max(4096, min(131_072, max_bytes)),
            query=query[:512],
            levels=selected_levels,
            investigationId=trusted_investigation_id,
            requesterUserId=requester_user_id,
            requesterName=(requester_name or "").strip()[:128],
            purpose=purpose,
            attachment=(
                EvidenceAttachmentRequest(
                    format="text",
                    maxBytes=LOG_FILE_ATTACHMENT_MAX_BYTES,
                )
                if include_attachment
                else None
            ),
        )
        response = self._evidence_broker.request_and_wait(
            spec,
            wait_seconds=max(0.0, min(15.0, float(wait_seconds))),
            persist_on_timeout=True,
        )
        return {
            "ok": True,
            "logicalSource": _public_helper_log_source(selected_source),
            **_normalize_helper_evidence_response(dict(response), selected_component),
        }

    def list_helper_log_sources(
        self,
        *,
        tenant_id: str,
        subject_user_id: str,
        requested_device_id: str = "",
        requested_workspace_id: str = "",
    ) -> dict[str, Any]:
        """List the exact logical log catalogue of one active bound Helper.

        This returns logical names only.  Filesystem paths never cross the
        Helper boundary and neither the browser nor the model can add sources.
        """

        tenant = _required(tenant_id, "tenant_required")
        subject = _required(subject_user_id, "subject_user_required")
        session = self._evidence_broker.resolve_active_helper_runtime_session(
            tenant_id=tenant,
            owner_user_id=subject,
            requested_device_id=(requested_device_id or "").strip()[:128],
        )
        requested_workspace = (requested_workspace_id or "").strip()[:128]
        if requested_workspace and requested_workspace != session.workspace_id:
            raise ValueError("helper_session_workspace_scope_mismatch")
        return {
            "ok": True,
            "deviceId": session.device_id,
            "bindingStartedAt": session.started_at.isoformat(),
            "items": [
                _public_helper_log_source(source)
                for source in session.logical_sources
            ],
        }

    def get_log_file_export_manifest(
        self,
        request_id: str,
        *,
        tenant_id: str,
        requester_user_id: str,
        subject_user_id: str,
        requester_name: str = "",
    ) -> dict[str, Any]:
        """Return only trusted attachment metadata for a late Helper response."""

        return self._evidence_broker.get_log_file_export_manifest(
            request_id,
            tenant_id=_required(tenant_id, "tenant_required"),
            requester_user_id=_required(
                requester_user_id, "requester_user_required"
            ),
            requester_name=(requester_name or "").strip()[:128],
            subject_user_id=_required(subject_user_id, "subject_user_required"),
        )

    def request_trusted_run_error_evidence_and_wait(
        self,
        *,
        tenant_id: str,
        canonical_run_key: str,
        requester_user_id: str,
        requester_name: str,
        subject_user_id: str,
        purpose: str,
        requested_device_id: str = "",
        requested_workspace_id: str = "",
        date_from: datetime | None = None,
        date_to: datetime | None = None,
        max_lines: int = 200,
        max_bytes: int = 131_072,
        wait_seconds: float = 8.0,
    ) -> dict[str, Any]:
        """Read one trusted run's exact registered automation error source.

        The source is derived only from the server-side run snapshot. Callers
        cannot supply a component or filesystem path. The active binding,
        helper identity, run identity and time window must all agree before a
        request can be queued.
        """

        tenant = _required(tenant_id, "tenant_required")
        requester = _required(requester_user_id, "requester_required")
        subject = _required(subject_user_id, "subject_user_required")
        purpose = _required(purpose, "purpose_required")
        run = self._store.get_run_by_key(canonical_run_key)
        if not run:
            return {"ok": False, "status": "unavailable", "reason": "run_not_found"}
        self._authorize_run(run, tenant_id=tenant, user_id=subject)
        source_id = trusted_automation_error_source_id(run.get("moduleId"))

        session = self._evidence_broker.resolve_active_helper_runtime_session(
            tenant_id=tenant,
            owner_user_id=subject,
            requested_device_id=(requested_device_id or "").strip()[:128],
        )
        requested_workspace = (requested_workspace_id or "").strip()[:128]
        if requested_workspace and requested_workspace != session.workspace_id:
            raise ValueError("helper_session_workspace_scope_mismatch")
        expected_identity = {
            "sourceSystem": session.source_system,
            "environment": session.environment,
            "instanceId": session.instance_id,
            "deviceId": session.device_id,
        }
        for field, expected in expected_identity.items():
            actual = str(run.get(field) or "")
            if actual and actual != expected:
                raise ValueError("helper_session_run_scope_mismatch")
        run_workspace = str(run.get("workspaceId") or "")
        if run_workspace and run_workspace != session.workspace_id:
            raise ValueError("helper_session_run_scope_mismatch")

        now = datetime.now(timezone.utc)
        run_started = _as_utc_datetime(run.get("startedAt"))
        run_finished = _as_utc_datetime(
            run.get("finishedAt") or run.get("lastEventAt")
        )
        requested_start = _as_utc_datetime(date_from)
        requested_end = _as_utc_datetime(date_to)
        start_candidates = [session.started_at]
        if run_started is not None:
            start_candidates.append(run_started - timedelta(minutes=5))
        if requested_start is not None:
            start_candidates.append(requested_start)
        end_candidates = [now]
        if run_finished is not None:
            end_candidates.append(run_finished)
        if requested_end is not None:
            end_candidates.append(requested_end)
        start = max(start_candidates)
        end = min(end_candidates)
        if end < start:
            return {
                "ok": False,
                "status": "unavailable",
                "reason": "binding_session_outside_run_time_range",
                "sourceId": source_id,
            }

        spec = EvidenceRequestSpec(
            sourceSystem=session.source_system,
            environment=session.environment,
            instanceId=session.instance_id,
            deviceId=session.device_id,
            tenantId=tenant,
            ownerUserId=subject,
            workspaceId=session.workspace_id,
            bindingSessionId=session.session_id,
            canonicalRunKey=str(run.get("canonicalRunKey") or canonical_run_key),
            runId=str(run.get("runId") or ""),
            attemptId=str(run.get("attemptId") or ""),
            component=source_id,
            timeRange=EvidenceTimeRange(start=start, end=end),
            direction="both",
            maxLines=max(1, min(200, max_lines)),
            maxBytes=max(4096, min(131_072, max_bytes)),
            query="",
            levels=["error"],
            investigationId=str(uuid4()),
            requesterUserId=requester,
            requesterName=(requester_name or "").strip()[:128],
            purpose=purpose,
        )
        response = self._evidence_broker.request_and_wait(
            spec,
            wait_seconds=max(0.0, min(15.0, float(wait_seconds))),
            persist_on_timeout=True,
        )
        return {
            "ok": True,
            "sourceId": source_id,
            **_normalize_helper_evidence_response(dict(response), source_id),
        }

    def request_run_evidence_and_wait(
        self,
        *,
        tenant_id: str,
        canonical_run_key: str,
        requester_user_id: str,
        purpose: str,
        component: str,
        requester_name: str = "",
        subject_user_id: str = "",
        query: str = "",
        max_lines: int = 500,
        max_bytes: int = 262_144,
        wait_seconds: float = 8.0,
    ) -> dict[str, Any]:
        """提交一次受审计的本机日志请求，并有界等待已绑定 Helper 返回。"""

        spec = self._build_evidence_request_spec(
            tenant_id=tenant_id,
            canonical_run_key=canonical_run_key,
            requester_user_id=requester_user_id,
            purpose=purpose,
            component=component,
            requester_name=requester_name,
            subject_user_id=subject_user_id,
            query=query,
            max_lines=max_lines,
            max_bytes=max_bytes,
        )
        if spec is None:
            return {"ok": False, "status": "unavailable", "reason": "run_not_found"}
        response = self._evidence_broker.request_and_wait(
            spec,
            wait_seconds=max(0.0, min(15.0, float(wait_seconds))),
            # 超时后保留审计记录和请求，离线 Helper 恢复后仍可安全完成。
            persist_on_timeout=True,
        )
        return {"ok": True, **dict(response)}

    def _build_evidence_request_spec(
        self,
        *,
        tenant_id: str,
        canonical_run_key: str,
        requester_user_id: str,
        purpose: str,
        component: str,
        requester_name: str,
        subject_user_id: str,
        query: str,
        max_lines: int,
        max_bytes: int,
    ) -> EvidenceRequestSpec | None:
        tenant_id = _required(tenant_id, "tenant_required")
        requester_user_id = _required(requester_user_id, "requester_required")
        purpose = _required(purpose, "purpose_required")
        component = _required(component, "component_required")
        run = self._store.get_run_by_key(canonical_run_key)
        if not run:
            return None
        self._authorize_run(run, tenant_id=tenant_id, user_id=subject_user_id)
        started = run.get("startedAt")
        finished = run.get("finishedAt") or run.get("lastEventAt") or datetime.now(timezone.utc)
        if isinstance(started, datetime):
            started = started - timedelta(minutes=5)
        return EvidenceRequestSpec(
            sourceSystem=str(run["sourceSystem"]),
            environment=str(run["environment"]),
            instanceId=str(run["instanceId"]),
            deviceId=str(run.get("deviceId") or ""),
            tenantId=tenant_id,
            ownerUserId=str(run.get("ownerUserId") or ""),
            workspaceId=str(run.get("workspaceId") or ""),
            canonicalRunKey=canonical_run_key,
            runId=str(run.get("runId") or ""),
            attemptId=str(run.get("attemptId") or ""),
            component=component,
            timeRange=EvidenceTimeRange(
                start=started if isinstance(started, datetime) else None,
                end=finished if isinstance(finished, datetime) else None,
            ),
            direction="both",
            maxLines=max(1, min(500, max_lines)),
            maxBytes=max(4096, min(262_144, max_bytes)),
            query=query[:512],
            investigationId=str(uuid4()),
            requesterUserId=requester_user_id,
            requesterName=requester_name,
            purpose=purpose,
        )

    @staticmethod
    def _authorize_run(run: dict[str, Any], *, tenant_id: str, user_id: str) -> None:
        if str(run.get("tenantId") or "") != tenant_id:
            raise GlobalMonitorPermissionError("cross_tenant_run_denied")
        if user_id and str(run.get("ownerUserId") or "") != user_id:
            raise GlobalMonitorPermissionError("cross_user_run_denied")

    def _tenant_runs(self, tenant_id: str, *, maximum: int) -> list[dict[str, Any]]:
        rows: list[dict[str, Any]] = []
        pages = max(1, min(10, (maximum + 99) // 100))
        for page in range(1, pages + 1):
            batch, total = self._store.list_runs(
                RunQuery(page=page, pageSize=100, tenantId=tenant_id)
            )
            rows.extend(batch)
            if page * 100 >= total or len(rows) >= maximum:
                break
        return rows[:maximum]


def register_global_monitor_tools(registry: ToolRegistry, service: GlobalMonitorService) -> None:
    def authorize(arguments: dict[str, Any], context: ToolInvocationContext) -> None:
        tenant_id = str(context.metadata.get("tenantId") or "")
        requester = str(context.metadata.get("requesterUserId") or "")
        if not tenant_id:
            raise ToolPermissionDenied("trusted tenant scope is unavailable")
        supplied = str(arguments.get("tenantId") or "")
        if supplied and supplied != tenant_id:
            raise ToolPermissionDenied("tenantId is outside the active monitor scope")
        arguments["tenantId"] = tenant_id
        if requester:
            arguments["requesterUserId"] = requester
            arguments["requesterName"] = str(context.metadata.get("requesterName") or "")

    def authorize_evidence(
        arguments: dict[str, Any], context: ToolInvocationContext
    ) -> None:
        authorize(arguments, context)
        requester = str(context.metadata.get("requesterUserId") or "")
        if not requester:
            raise ToolPermissionDenied("trusted requester identity is unavailable")
        arguments["requesterUserId"] = requester
        arguments["requesterName"] = str(
            context.metadata.get("requesterName") or ""
        )

    definitions = (
        ("resolve_user", lambda value: service.resolve_user(tenant_id=value["tenantId"], query=str(value.get("query") or ""))),
        ("list_user_runs", lambda value: service.list_user_runs(tenant_id=value["tenantId"], user_id=str(value.get("userId") or ""), page=int(value.get("page") or 1), page_size=int(value.get("pageSize") or 20), device_id=str(value.get("deviceId") or ""), workspace_id=str(value.get("workspaceId") or ""), module_id=str(value.get("moduleId") or ""), status=str(value.get("status") or ""))),
        ("aggregate_user_failures", lambda value: service.aggregate_user_failures(tenant_id=value["tenantId"], user_id=str(value.get("userId") or ""), device_id=str(value.get("deviceId") or ""), workspace_id=str(value.get("workspaceId") or ""))),
        ("get_run_detail", lambda value: service.get_run_detail(tenant_id=value["tenantId"], canonical_run_key=str(value.get("canonicalRunKey") or ""), user_id=str(value.get("userId") or ""))),
    )
    for name, handler in definitions:
        registry.register(
            ToolDefinition(
                name=name,
                handler=handler,
                required_capabilities=frozenset({GLOBAL_MONITOR_READ_CAPABILITY}),
                authorizer=authorize,
            )
        )
    registry.register(
        ToolDefinition(
            name="request_run_evidence",
            handler=lambda value: service.request_run_evidence(
                tenant_id=value["tenantId"],
                canonical_run_key=str(value.get("canonicalRunKey") or ""),
                requester_user_id=str(value.get("requesterUserId") or ""),
                requester_name=str(value.get("requesterName") or ""),
                purpose=str(value.get("purpose") or ""),
                component=str(value.get("component") or ""),
                subject_user_id=str(value.get("userId") or ""),
                query=str(value.get("query") or ""),
            ),
            required_capabilities=frozenset({GLOBAL_MONITOR_EVIDENCE_CAPABILITY}),
            authorizer=authorize_evidence,
        )
    )


def _public_helper_log_source(source: Any) -> dict[str, Any]:
    return {
        "sourceId": str(getattr(source, "source_id", ""))[:128],
        "kind": str(getattr(source, "kind", ""))[:32],
        "component": str(getattr(source, "component", ""))[:128],
        "label": str(getattr(source, "label", ""))[:128],
        "readMode": str(getattr(source, "read_mode", ""))[:32],
        "skippedAliasOf": str(getattr(source, "skipped_alias_of", ""))[:128],
        "attachmentEligible": bool(
            getattr(source, "attachment_eligible", False)
        ),
        "levels": (
            ["error"] if getattr(source, "read_mode", "") == "error_only" else []
        ),
    }


def _normalize_helper_evidence_response(
    response: dict[str, Any], expected_source_id: str
) -> dict[str, Any]:
    """Turn a Helper acknowledgement into an evidence-bearing result.

    A legacy Helper could reply ``fulfilled`` with an empty page.  That means
    the request was handled, not that evidence was read.  Keep the source facts
    for an actionable explanation but classify the read as unavailable so the
    Agent cannot analyze an empty bundle or display a green completed tool.
    """

    normalized = dict(response)
    evidence = (
        dict(normalized.get("evidence") or {})
        if isinstance(normalized.get("evidence"), dict)
        else {}
    )
    source = (
        dict(evidence.get("source") or {})
        if isinstance(evidence.get("source"), dict)
        else {}
    )
    source_id = str(source.get("sourceId") or "")
    if source_id and source_id != expected_source_id:
        return {
            **normalized,
            "ok": False,
            "status": "failed",
            "reason": "evidence_source_mismatch",
            "evidence": None,
        }

    availability = (
        dict(evidence.get("sourceAvailability") or {})
        if isinstance(evidence.get("sourceAvailability"), dict)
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
    if normalized.get("status") == "fulfilled" and not lines and not has_attachment:
        reason = str(
            normalized.get("reason")
            or availability.get("emptyReason")
            or "no_matching_evidence"
        )[:128]
        normalized.update(
            {
                "status": "unavailable",
                "reason": reason,
                "emptyReason": reason,
            }
        )
    elif normalized.get("status") != "fulfilled":
        normalized["emptyReason"] = str(
            availability.get("emptyReason") or normalized.get("reason") or ""
        )[:128]

    normalized["sourceAvailability"] = {
        "available": bool(availability.get("available")) or bool(lines),
        "fileExists": bool(availability.get("fileExists")) or bool(lines),
        "emptyReason": str(
            availability.get("emptyReason") or normalized.get("emptyReason") or ""
        )[:128],
        "lastModifiedAt": str(availability.get("lastModifiedAt") or "")[:64],
    }
    normalized["ok"] = normalized.get("status") == "fulfilled" and bool(
        lines or has_attachment
    )
    return normalized


def _required(value: str, code: str) -> str:
    normalized = value.strip()
    if not normalized:
        raise ValueError(code)
    return normalized


def trusted_automation_error_source_id(module_id: Any) -> str:
    """Derive the only allowed automation logical source from a trusted run."""

    normalized = str(module_id or "").strip()
    if not _TRUSTED_AUTOMATION_MODULE_ID_PATTERN.fullmatch(normalized):
        raise ValueError("trusted_run_module_source_invalid")
    return f"automation.{normalized}"


def _is_failure(run: dict[str, Any]) -> bool:
    return str(run.get("outcomeCategory") or "") in {"technical_failure", "needs_review"} or str(
        run.get("status") or ""
    ) in {"failed", "partial", "interrupted"}


def _serialize(value: Any) -> Any:
    if isinstance(value, datetime):
        return value.astimezone(timezone.utc).isoformat()
    if isinstance(value, list):
        return [_serialize(item) for item in value]
    if isinstance(value, dict):
        return {key: _serialize(item) for key, item in value.items()}
    return value


def _question_days(question: str) -> int:
    normalized = question.casefold()
    if "今天" in normalized or "today" in normalized:
        return 1
    match = re.search(r"(\d{1,3})\s*(?:天|days?)", normalized)
    if match:
        return max(1, min(90, int(match.group(1))))
    chinese_numbers = {"一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7}
    for name, days in chinese_numbers.items():
        if f"最近{name}天" in normalized:
            return days
    return 7


def _as_utc_datetime(value: Any) -> datetime | None:
    if isinstance(value, datetime):
        normalized = value if value.tzinfo else value.replace(tzinfo=timezone.utc)
        return normalized.astimezone(timezone.utc)
    if isinstance(value, str) and value.strip():
        try:
            parsed = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
        except ValueError:
            return None
        normalized = parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)
        return normalized.astimezone(timezone.utc)
    return None

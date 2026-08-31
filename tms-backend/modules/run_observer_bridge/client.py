from __future__ import annotations

import asyncio
import json
import os
from collections.abc import AsyncIterator
from datetime import datetime, timezone
from typing import Any
from urllib.parse import quote

import httpx
from fastapi import HTTPException


DEFAULT_TIMEOUT = httpx.Timeout(8.0, connect=3.0)
EVIDENCE_POLL_TIMEOUT = httpx.Timeout(35.0, connect=3.0)
EVIDENCE_RESPONSE_TIMEOUT = httpx.Timeout(60.0, connect=3.0, pool=3.0)
ASSISTANT_TIMEOUT = httpx.Timeout(40.0, connect=3.0)
STREAM_TIMEOUT = httpx.Timeout(connect=3.0, read=None, write=8.0, pool=3.0)
STREAM_UNAVAILABLE_FRAME = (
    b"retry: 5000\n"
    b"event: observer.unavailable\n"
    b'data: {"reason":"upstream_unavailable"}\n\n'
)
ERROR_LOG_EXPORT_ERROR_DETAILS = {
    400: "错误日志导出请求无效。",
    403: "当前账号无权导出该错误日志。",
    404: "错误日志证据不存在。",
    409: "错误日志证据当前不可导出。",
    410: "错误日志证据已过期。",
    503: "错误日志导出服务暂时不可用。",
}
LOG_FILE_EXPORT_ERROR_DETAILS = {
    400: "日志附件导出请求无效。",
    403: "当前账号无权导出该日志附件。",
    404: "日志附件证据不存在。",
    409: "日志附件证据当前不可导出。",
    410: "日志附件证据已过期。",
    503: "日志附件导出服务暂时不可用。",
}


class RunObserverBridgeClient:
    """HTTP-only boundary. No Run Observer implementation is imported into TOS."""

    def __init__(self) -> None:
        self.base_url = os.getenv("RUN_OBSERVER_URL", "").strip().rstrip("/")
        self.ingest_token = os.getenv("RUN_OBSERVER_INGEST_TOKEN", "").strip()
        self.internal_token = os.getenv("RUN_OBSERVER_INTERNAL_TOKEN", "").strip()
        self.source_agent_token = os.getenv("RUN_OBSERVER_SOURCE_AGENT_TOKEN", "").strip()
        self._client: httpx.AsyncClient | None = None
        self._client_lock = asyncio.Lock()

    async def close(self) -> None:
        async with self._client_lock:
            client, self._client = self._client, None
        if client is not None:
            await client.aclose()

    async def _get_client(self) -> httpx.AsyncClient:
        client = self._client
        if client is not None and not client.is_closed:
            return client
        async with self._client_lock:
            client = self._client
            if client is None or client.is_closed:
                client = httpx.AsyncClient(
                    timeout=DEFAULT_TIMEOUT,
                    limits=httpx.Limits(max_connections=200, max_keepalive_connections=80),
                    # Run Observer is a machine-local control-plane service.
                    # Never route loopback traffic through the user's desktop proxy.
                    trust_env=False,
                )
                self._client = client
            return client

    @property
    def source_system(self) -> str:
        return os.getenv("RUN_OBSERVER_SOURCE_SYSTEM", "tos").strip() or "tos"

    @property
    def environment(self) -> str:
        return os.getenv("RUN_OBSERVER_ENVIRONMENT", "local").strip() or "local"

    def _require(self, token: str) -> None:
        if not self.base_url or not token:
            raise HTTPException(status_code=503, detail="运行监控服务尚未配置。")

    async def ingest_events(self, events: list[dict[str, Any]]) -> dict[str, Any]:
        self._require(self.ingest_token)
        return await self._request("POST", "/v1/events:batch", self.ingest_token, json_body={"events": events})

    async def ingest_diagnostic_bundle(self, bundle: dict[str, Any]) -> dict[str, Any]:
        self._require(self.ingest_token)
        return await self._request("POST", "/v1/diagnostic-bundles", self.ingest_token, json_body=bundle)

    async def ingest_incidents(self, incidents: list[dict[str, Any]]) -> dict[str, Any]:
        self._require(self.ingest_token)
        return await self._request(
            "POST",
            "/v1/incidents:batch",
            self.ingest_token,
            json_body={"incidents": incidents},
        )

    async def register_helper(self, registration: dict[str, Any]) -> dict[str, Any]:
        self._require(self.ingest_token)
        return await self._request(
            "POST", "/v1/helpers/register", self.ingest_token, json_body=registration
        )

    async def poll_evidence_requests(self, query: dict[str, Any]) -> dict[str, Any]:
        self._require(self.ingest_token)
        return await self._request(
            "GET",
            "/v1/evidence-requests/poll",
            self.ingest_token,
            query=query,
            timeout=EVIDENCE_POLL_TIMEOUT,
        )

    async def ingest_evidence_response(self, envelope: dict[str, Any]) -> dict[str, Any]:
        self._require(self.ingest_token)
        return await self._request(
            "POST",
            "/v1/evidence-responses",
            self.ingest_token,
            json_body=envelope,
            timeout=EVIDENCE_RESPONSE_TIMEOUT,
        )

    async def register_source_agent(
        self, registration: dict[str, Any], *, credential: str | None = None
    ) -> dict[str, Any]:
        agent_credential = credential or self.source_agent_token
        self._require(agent_credential)
        return await self._request(
            "POST",
            "/v1/source-agents/register",
            agent_credential,
            json_body=registration,
        )

    async def poll_source_investigations_as_agent(
        self, query: dict[str, Any], *, credential: str | None = None
    ) -> dict[str, Any]:
        agent_credential = credential or self.source_agent_token
        self._require(agent_credential)
        return await self._request(
            "GET",
            "/v1/source-investigations/poll",
            agent_credential,
            query=query,
            timeout=EVIDENCE_POLL_TIMEOUT,
        )

    async def heartbeat_source_investigation_as_agent(
        self,
        job_id: str,
        heartbeat: dict[str, Any],
        *,
        credential: str | None = None,
    ) -> dict[str, Any]:
        agent_credential = credential or self.source_agent_token
        self._require(agent_credential)
        path = "/v1/source-investigations/{}/heartbeat".format(quote(job_id, safe=""))
        return await self._request(
            "POST", path, agent_credential, json_body=heartbeat
        )

    async def complete_source_investigation_as_agent(
        self,
        job_id: str,
        completion: dict[str, Any],
        *,
        credential: str | None = None,
    ) -> dict[str, Any]:
        agent_credential = credential or self.source_agent_token
        self._require(agent_credential)
        path = "/v1/source-investigations/{}/complete".format(quote(job_id, safe=""))
        return await self._request(
            "POST", path, agent_credential, json_body=completion
        )

    async def authorize_source_investigation_file_as_agent(
        self,
        job_id: str,
        file_id: str,
        access: dict[str, Any],
        *,
        credential: str | None = None,
    ) -> dict[str, Any]:
        agent_credential = credential or self.source_agent_token
        self._require(agent_credential)
        path = "/v1/source-investigations/{}/evidence-files/{}:authorize".format(
            quote(job_id, safe=""), quote(file_id, safe="")
        )
        return await self._request(
            "POST", path, agent_credential, json_body=access
        )

    async def list_runs(self, query: dict[str, Any]) -> dict[str, Any]:
        self._require(self.internal_token)
        return await self._request("GET", "/internal/v1/runs", self.internal_token, query=query)

    async def answer_global_monitor(self, payload: dict[str, Any]) -> dict[str, Any]:
        self._require(self.internal_token)
        return await self._request(
            "POST",
            "/internal/v1/monitor/assistant:answer",
            self.internal_token,
            json_body=payload,
            timeout=ASSISTANT_TIMEOUT,
            preserve_error_detail=True,
        )

    async def analyze_global_monitor(self, query: dict[str, Any]) -> dict[str, Any]:
        self._require(self.internal_token)
        return await self._request(
            "GET",
            "/internal/v1/monitor/analysis",
            self.internal_token,
            query=query,
            preserve_error_detail=True,
        )

    async def list_monitor_conversations(
        self, query: dict[str, Any]
    ) -> dict[str, Any]:
        self._require(self.internal_token)
        return await self._request(
            "GET",
            "/internal/v1/monitor/conversations",
            self.internal_token,
            query=query,
            preserve_error_detail=True,
        )

    async def create_monitor_conversation(
        self, payload: dict[str, Any]
    ) -> dict[str, Any]:
        self._require(self.internal_token)
        return await self._request(
            "POST",
            "/internal/v1/monitor/conversations",
            self.internal_token,
            json_body=payload,
            preserve_error_detail=True,
        )

    async def archive_monitor_conversation(
        self, conversation_id: str, payload: dict[str, Any]
    ) -> dict[str, Any]:
        self._require(self.internal_token)
        path = "/internal/v1/monitor/conversations/{}:archive".format(
            quote(conversation_id, safe="")
        )
        return await self._request(
            "POST",
            path,
            self.internal_token,
            json_body=payload,
            preserve_error_detail=True,
        )

    async def list_monitor_conversation_turns(
        self, conversation_id: str, query: dict[str, Any]
    ) -> dict[str, Any]:
        self._require(self.internal_token)
        path = "/internal/v1/monitor/conversations/{}/turns".format(
            quote(conversation_id, safe="")
        )
        return await self._request(
            "GET",
            path,
            self.internal_token,
            query=query,
            preserve_error_detail=True,
        )

    async def ask_monitor_conversation(
        self, conversation_id: str, payload: dict[str, Any]
    ) -> dict[str, Any]:
        self._require(self.internal_token)
        path = "/internal/v1/monitor/conversations/{}/turns:ask".format(
            quote(conversation_id, safe="")
        )
        return await self._request(
            "POST",
            path,
            self.internal_token,
            json_body=payload,
            timeout=ASSISTANT_TIMEOUT,
            preserve_error_detail=True,
        )

    async def start_monitor_conversation_turn_run(
        self, conversation_id: str, payload: dict[str, Any]
    ) -> dict[str, Any]:
        self._require(self.internal_token)
        path = "/internal/v1/monitor/conversations/{}/turn-runs".format(
            quote(conversation_id, safe="")
        )
        return await self._request(
            "POST",
            path,
            self.internal_token,
            json_body=payload,
            preserve_error_detail=True,
        )

    async def stream_monitor_conversation_turn_run_events(
        self,
        conversation_id: str,
        turn_run_id: str,
        query: dict[str, Any],
        *,
        last_event_id: str | None = "",
    ) -> AsyncIterator[bytes]:
        unavailable_frame = _monitor_turn_stream_unavailable_frame(
            conversation_id, turn_run_id
        )
        try:
            self._require(self.internal_token)
            headers = {
                "Authorization": f"Bearer {self.internal_token}",
                "Accept": "text/event-stream",
                "Cache-Control": "no-cache",
            }
            normalized_last_event_id = (last_event_id or "").strip()
            if normalized_last_event_id:
                headers["Last-Event-ID"] = normalized_last_event_id
            path = (
                "/internal/v1/monitor/conversations/{}/turn-runs/{}/events".format(
                    quote(conversation_id, safe=""),
                    quote(turn_run_id, safe=""),
                )
            )
            client = await self._get_client()
            async with client.stream(
                "GET",
                f"{self.base_url}{path}",
                headers=headers,
                params=_clean_query(query),
                timeout=STREAM_TIMEOUT,
            ) as response:
                content_type = response.headers.get("content-type", "").lower()
                if (
                    response.status_code != 200
                    or "text/event-stream" not in content_type
                ):
                    yield unavailable_frame
                    return
                async for chunk in response.aiter_bytes():
                    if chunk:
                        yield chunk
        except (HTTPException, httpx.HTTPError, OSError):
            # BFF 的响应头可能已经发出，不能再抛出上游错误或 HTML 错误页。
            yield unavailable_frame

    async def request_global_monitor_evidence(
        self, payload: dict[str, Any]
    ) -> dict[str, Any]:
        self._require(self.internal_token)
        return await self._request(
            "POST",
            "/internal/v1/monitor/evidence-requests",
            self.internal_token,
            json_body=payload,
            preserve_error_detail=True,
        )

    async def authorize_monitor_error_log_export(
        self, request_id: str, payload: dict[str, Any]
    ) -> dict[str, Any]:
        path = (
            "/internal/v1/monitor/evidence-requests/{}"
            ":authorize-error-log-export"
        ).format(quote(request_id, safe=""))
        try:
            self._require(self.internal_token)
            return await self._request(
                "POST",
                path,
                self.internal_token,
                json_body=payload,
                timeout=EVIDENCE_RESPONSE_TIMEOUT,
            )
        except HTTPException as exc:
            status_code = (
                exc.status_code
                if exc.status_code in {400, 403, 404, 409, 410}
                else 503
            )
            raise HTTPException(
                status_code=status_code,
                detail=ERROR_LOG_EXPORT_ERROR_DETAILS[status_code],
            ) from exc

    async def authorize_monitor_log_file_export(
        self, request_id: str, payload: dict[str, Any]
    ) -> dict[str, Any]:
        path = (
            "/internal/v1/monitor/evidence-requests/{}"
            ":authorize-log-file-export"
        ).format(quote(request_id, safe=""))
        try:
            self._require(self.internal_token)
            return await self._request(
                "POST",
                path,
                self.internal_token,
                json_body=payload,
            )
        except HTTPException as exc:
            status_code = (
                exc.status_code
                if exc.status_code in {400, 403, 404, 409, 410}
                else 503
            )
            raise HTTPException(
                status_code=status_code,
                detail=LOG_FILE_EXPORT_ERROR_DETAILS[status_code],
            ) from exc

    async def list_knowledge(self, query: dict[str, Any]) -> dict[str, Any]:
        self._require(self.internal_token)
        return await self._knowledge_request("GET", "/internal/v1/knowledge", query=query)

    async def search_knowledge(self, payload: dict[str, Any]) -> dict[str, Any]:
        self._require(self.internal_token)
        return await self._knowledge_request(
            "POST", "/internal/v1/knowledge/search", json_body=payload
        )

    async def get_knowledge(
        self, scope: dict[str, str], item_id: str
    ) -> dict[str, Any]:
        return await self._knowledge_request(
            "GET", self._knowledge_item_path(scope, item_id)
        )

    async def review_knowledge(
        self, scope: dict[str, str], item_id: str, payload: dict[str, Any]
    ) -> dict[str, Any]:
        return await self._knowledge_request(
            "POST", f"{self._knowledge_item_path(scope, item_id)}/review", json_body=payload
        )

    async def verify_knowledge(
        self, scope: dict[str, str], item_id: str, payload: dict[str, Any]
    ) -> dict[str, Any]:
        return await self._knowledge_request(
            "POST", f"{self._knowledge_item_path(scope, item_id)}/verify", json_body=payload
        )

    async def promote_knowledge(
        self, scope: dict[str, str], item_id: str, payload: dict[str, Any]
    ) -> dict[str, Any]:
        return await self._knowledge_request(
            "POST", f"{self._knowledge_item_path(scope, item_id)}/promote", json_body=payload
        )

    async def invalidate_knowledge(
        self, scope: dict[str, str], item_id: str, payload: dict[str, Any]
    ) -> dict[str, Any]:
        return await self._knowledge_request(
            "POST", f"{self._knowledge_item_path(scope, item_id)}/invalidate", json_body=payload
        )

    def _knowledge_item_path(self, scope: dict[str, str], item_id: str) -> str:
        self._require(self.internal_token)
        return "/internal/v1/knowledge/{}/{}/{}/{}/{}".format(
            quote(scope.get("sourceSystem", ""), safe=""),
            quote(scope.get("environment", ""), safe=""),
            quote(scope.get("scopeKind", ""), safe=""),
            quote(scope.get("scopeId", ""), safe=""),
            quote(item_id, safe=""),
        )

    async def _knowledge_request(
        self,
        method: str,
        path: str,
        *,
        query: dict[str, Any] | None = None,
        json_body: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        self._require(self.internal_token)
        try:
            return await self._request(
                method,
                path,
                self.internal_token,
                query=query,
                json_body=json_body,
            )
        except HTTPException as exc:
            if exc.status_code == 404:
                detail = "未找到该故障知识。"
            elif exc.status_code == 409:
                detail = "故障知识已被其他管理员更新，请刷新后重试。"
            elif exc.status_code == 400:
                detail = "故障知识请求内容无效。"
            else:
                detail = "故障知识服务暂时不可用，请稍后重试。"
            raise HTTPException(status_code=exc.status_code, detail=detail) from exc

    async def get_model_config(self) -> dict[str, Any]:
        self._require(self.internal_token)
        return await self._request("GET", "/internal/v1/model-config", self.internal_token)

    async def update_model_config(self, payload: dict[str, Any]) -> dict[str, Any]:
        self._require(self.internal_token)
        return await self._request(
            "PUT",
            "/internal/v1/model-config",
            self.internal_token,
            json_body=payload,
            preserve_error_detail=True,
        )

    async def test_model_config(self, payload: dict[str, Any]) -> dict[str, Any]:
        self._require(self.internal_token)
        return await self._request(
            "POST",
            "/internal/v1/model-config:test",
            self.internal_token,
            json_body=payload,
            timeout=_model_request_timeout(payload),
            preserve_error_detail=True,
        )

    async def get_deepseek_balance(self, payload: dict[str, Any]) -> dict[str, Any]:
        self._require(self.internal_token)
        return await self._request(
            "POST",
            "/internal/v1/model-config/deepseek-balance",
            self.internal_token,
            json_body=payload,
            timeout=_model_request_timeout(payload),
            preserve_error_detail=True,
        )

    async def list_incidents(self, query: dict[str, Any]) -> dict[str, Any]:
        self._require(self.internal_token)
        return await self._request(
            "GET", "/internal/v1/incidents", self.internal_token, query=query
        )

    async def list_source_investigations(self, query: dict[str, Any]) -> dict[str, Any]:
        self._require(self.internal_token)
        return await self._request(
            "GET",
            "/internal/v1/source-investigations",
            self.internal_token,
            query=query,
        )

    async def project_run_source_investigation(
        self, canonical_run_key: str, analysis_id: str = ""
    ) -> dict[str, Any]:
        self._require(self.internal_token)
        return await self._request(
            "POST",
            "/internal/v1/source-investigations:project-run",
            self.internal_token,
            query={
                "canonicalRunKey": canonical_run_key,
                **({"analysisId": analysis_id} if analysis_id else {}),
            },
            json_body={},
        )

    async def project_incident_source_investigation(
        self,
        *,
        source_system: str,
        environment: str,
        scope_kind: str,
        scope_id: str,
        fingerprint: str,
        analysis_id: str = "",
    ) -> dict[str, Any]:
        self._require(self.internal_token)
        return await self._request(
            "POST",
            "/internal/v1/source-investigations:project-incident",
            self.internal_token,
            query={
                "sourceSystem": source_system,
                "environment": environment,
                "scopeKind": scope_kind,
                "scopeId": scope_id,
                "fingerprint": fingerprint,
                **({"analysisId": analysis_id} if analysis_id else {}),
            },
            json_body={},
        )

    async def get_source_investigation(self, job_id: str) -> dict[str, Any]:
        self._require(self.internal_token)
        path = "/internal/v1/source-investigations/{}".format(quote(job_id, safe=""))
        return await self._request("GET", path, self.internal_token)

    async def cancel_source_investigation(self, job_id: str) -> dict[str, Any]:
        self._require(self.internal_token)
        path = "/internal/v1/source-investigations/{}/cancel".format(
            quote(job_id, safe="")
        )
        return await self._request("POST", path, self.internal_token, json_body={})

    async def retry_source_investigation(self, job_id: str) -> dict[str, Any]:
        self._require(self.internal_token)
        path = "/internal/v1/source-investigations/{}/retry".format(
            quote(job_id, safe="")
        )
        return await self._request("POST", path, self.internal_token, json_body={})

    async def review_source_investigation(
        self, job_id: str, payload: dict[str, Any]
    ) -> dict[str, Any]:
        self._require(self.internal_token)
        path = "/internal/v1/source-investigations/{}/review".format(
            quote(job_id, safe="")
        )
        return await self._request(
            "POST", path, self.internal_token, json_body=payload
        )

    async def get_incident(
        self,
        source_system: str,
        environment: str,
        scope_kind: str,
        scope_id: str,
        fingerprint: str,
    ) -> dict[str, Any]:
        self._require(self.internal_token)
        path = "/internal/v1/incidents/{}/{}/{}/{}/{}".format(
            quote(source_system, safe=""),
            quote(environment, safe=""),
            quote(scope_kind, safe=""),
            quote(scope_id, safe=""),
            quote(fingerprint, safe=""),
        )
        return await self._request("GET", path, self.internal_token)

    async def retry_incident_analysis(
        self,
        source_system: str,
        environment: str,
        scope_kind: str,
        scope_id: str,
        fingerprint: str,
    ) -> dict[str, Any]:
        self._require(self.internal_token)
        path = "/internal/v1/incidents/{}/{}/{}/{}/{}/analysis:retry".format(
            quote(source_system, safe=""),
            quote(environment, safe=""),
            quote(scope_kind, safe=""),
            quote(scope_id, safe=""),
            quote(fingerprint, safe=""),
        )
        return await self._request("POST", path, self.internal_token, json_body={})

    async def ask_incident_assistant(
        self,
        source_system: str,
        environment: str,
        scope_kind: str,
        scope_id: str,
        fingerprint: str,
        question: str,
    ) -> dict[str, Any]:
        self._require(self.internal_token)
        path = "/internal/v1/incidents/{}/{}/{}/{}/{}/assistant:answer".format(
            quote(source_system, safe=""),
            quote(environment, safe=""),
            quote(scope_kind, safe=""),
            quote(scope_id, safe=""),
            quote(fingerprint, safe=""),
        )
        return await self._request(
            "POST",
            path,
            self.internal_token,
            json_body={"question": question},
            timeout=ASSISTANT_TIMEOUT,
            preserve_error_detail=True,
        )

    async def get_run(self, source_system: str, environment: str, run_id: str) -> dict[str, Any]:
        self._require(self.internal_token)
        path = "/internal/v1/runs/{}/{}/{}".format(
            quote(source_system, safe=""), quote(environment, safe=""), quote(run_id, safe="")
        )
        return await self._request("GET", path, self.internal_token)

    async def get_run_by_key(self, canonical_run_key: str) -> dict[str, Any]:
        self._require(self.internal_token)
        path = "/internal/v1/runs/by-key/{}".format(quote(canonical_run_key, safe=""))
        return await self._request("GET", path, self.internal_token)

    async def update_business_follow_up_by_key(
        self,
        canonical_run_key: str,
        payload: dict[str, Any],
    ) -> dict[str, Any]:
        self._require(self.internal_token)
        path = "/internal/v1/runs/by-key/{}/business-follow-up".format(
            quote(canonical_run_key, safe="")
        )
        return await self._request(
            "POST",
            path,
            self.internal_token,
            json_body=payload,
        )

    async def retry_analysis(self, source_system: str, environment: str, run_id: str) -> dict[str, Any]:
        self._require(self.internal_token)
        path = "/internal/v1/runs/{}/{}/{}/analysis:retry".format(
            quote(source_system, safe=""), quote(environment, safe=""), quote(run_id, safe="")
        )
        return await self._request("POST", path, self.internal_token, json_body={})

    async def retry_analysis_by_key(self, canonical_run_key: str) -> dict[str, Any]:
        self._require(self.internal_token)
        path = "/internal/v1/runs/by-key/{}/analysis:retry".format(
            quote(canonical_run_key, safe="")
        )
        return await self._request("POST", path, self.internal_token, json_body={})

    async def ask_assistant(
        self,
        source_system: str,
        environment: str,
        run_id: str,
        question: str,
    ) -> dict[str, Any]:
        self._require(self.internal_token)
        path = "/internal/v1/runs/{}/{}/{}/assistant:answer".format(
            quote(source_system, safe=""), quote(environment, safe=""), quote(run_id, safe="")
        )
        return await self._request(
            "POST",
            path,
            self.internal_token,
            json_body={"question": question},
            timeout=ASSISTANT_TIMEOUT,
            preserve_error_detail=True,
        )

    async def ask_assistant_by_key(
        self,
        canonical_run_key: str,
        question: str,
    ) -> dict[str, Any]:
        self._require(self.internal_token)
        path = "/internal/v1/runs/by-key/{}/assistant:answer".format(
            quote(canonical_run_key, safe="")
        )
        return await self._request(
            "POST",
            path,
            self.internal_token,
            json_body={"question": question},
            timeout=ASSISTANT_TIMEOUT,
            preserve_error_detail=True,
        )

    async def get_daily(self, summary_date: str, query: dict[str, Any]) -> dict[str, Any]:
        self._require(self.internal_token)
        return await self._request(
            "GET", f"/internal/v1/daily/{quote(summary_date, safe='')}", self.internal_token, query=query
        )

    async def stream(self, query: dict[str, Any]) -> AsyncIterator[bytes]:
        try:
            self._require(self.internal_token)
            headers = {"Authorization": f"Bearer {self.internal_token}", "Accept": "text/event-stream"}
            client = await self._get_client()
            async with client.stream(
                "GET",
                f"{self.base_url}/internal/v1/stream",
                headers=headers,
                params=_clean_query(query),
                timeout=STREAM_TIMEOUT,
            ) as response:
                if response.status_code != 200:
                    yield STREAM_UNAVAILABLE_FRAME
                    return
                async for chunk in response.aiter_bytes():
                    yield chunk
        except (HTTPException, httpx.HTTPError, OSError):
            # StreamingResponse sends its headers before this generator opens
            # the upstream connection. Raising here makes Starlette report
            # "response already started" and can recursively create another
            # incident. A terminal SSE frame lets EventSource reconnect safely.
            yield STREAM_UNAVAILABLE_FRAME

    async def _request(
        self,
        method: str,
        path: str,
        token: str,
        *,
        query: dict[str, Any] | None = None,
        json_body: dict[str, Any] | None = None,
        timeout: httpx.Timeout | None = None,
        preserve_error_detail: bool = False,
    ) -> dict[str, Any]:
        headers = {"Authorization": f"Bearer {token}", "Accept": "application/json"}
        try:
            client = await self._get_client()
            response = await client.request(
                method,
                f"{self.base_url}{path}",
                headers=headers,
                params=_clean_query(query or {}),
                json=json_body,
                timeout=timeout or DEFAULT_TIMEOUT,
            )
        except httpx.TimeoutException as exc:
            raise HTTPException(
                status_code=504,
                detail="AI 分析等待超时，已保留执行轨迹；请稍后重试。",
            ) from exc
        except (httpx.HTTPError, OSError) as exc:
            raise HTTPException(status_code=503, detail="运行监控服务暂时不可用。") from exc

        if response.status_code == 404:
            raise HTTPException(status_code=404, detail="运行记录不存在。")
        if response.status_code >= 400:
            upstream_detail = _safe_upstream_detail(response) if preserve_error_detail else ""
            raise HTTPException(
                status_code=(
                    400 if response.status_code in {400, 422}
                    else 403 if response.status_code == 403
                    else 409 if response.status_code == 409
                    else 410 if response.status_code == 410
                    else 429 if response.status_code == 429
                    else 503
                ),
                detail=upstream_detail or "运行监控服务暂时无法处理该请求。",
            )
        try:
            payload = response.json()
        except ValueError as exc:
            raise HTTPException(status_code=503, detail="运行监控服务返回了无效响应。") from exc
        if not isinstance(payload, dict):
            raise HTTPException(status_code=503, detail="运行监控服务返回了无效响应。")
        return payload


def _clean_query(query: dict[str, Any]) -> dict[str, str]:
    return {
        key: str(value)
        for key, value in query.items()
        if value is not None and str(value).strip() != ""
    }


def _monitor_turn_stream_unavailable_frame(
    conversation_id: str, turn_run_id: str
) -> bytes:
    safe_turn_run_id = quote(turn_run_id, safe="-")[:128] or "turn-run"
    event_id = f"{safe_turn_run_id}:proxy-failed"
    failure = {
        "reason": "upstream_unavailable",
        "message": "运行监控实时连接暂时不可用。",
        "retryable": True,
    }
    created_at = datetime.now(timezone.utc).isoformat()
    envelope = {
        "eventId": event_id,
        "turnRunId": turn_run_id[:128],
        "conversationId": conversation_id[:128],
        "seq": 0,
        "type": "turn.failed",
        "createdAt": created_at,
        "payload": failure,
        "occurredAt": created_at,
        "data": failure,
    }
    data = json.dumps(envelope, ensure_ascii=False, separators=(",", ":"))
    return f"id: {event_id}\nevent: turn.failed\ndata: {data}\n\n".encode("utf-8")


def _model_request_timeout(payload: dict[str, Any]) -> httpx.Timeout:
    try:
        requested = float(payload.get("timeoutSeconds", 12))
    except (TypeError, ValueError):
        requested = 12
    total = max(5.0, min(125.0, requested + 3.0))
    return httpx.Timeout(total, connect=min(3.0, total))


def _safe_upstream_detail(response: httpx.Response) -> str:
    try:
        payload = response.json()
    except ValueError:
        return ""
    if not isinstance(payload, dict) or not isinstance(payload.get("detail"), str):
        return ""
    detail = " ".join(payload["detail"].split())
    localized = {
        "Model API key was rejected": "API 密钥被模型服务拒绝，请检查密钥是否正确或已失效。",
        "Model account has insufficient balance": "模型账号余额不足，请充值或检查套餐额度。",
        "Model account is not allowed to use this model": "当前模型账号没有该模型的调用权限。",
        "Model endpoint or model ID was not found": "模型服务地址或模型 ID 不存在。",
        "Model endpoint rejected the request parameters or model ID": "模型服务拒绝了请求参数或模型 ID，请核对官方接口要求。",
        "Model endpoint rate limit was reached": "模型服务已触发限流，请稍后重试或检查账号限额。",
        "Model endpoint timed out": "模型服务响应超时，请稍后重试或增加超时时间。",
        "Model endpoint is unreachable": "无法连接模型服务，请检查地址和网络。",
        "Model endpoint returned invalid JSON": "模型返回内容不符合当前 JSON 分析协议。",
        "Model endpoint returned an incompatible response": "模型服务返回的对话响应格式不兼容。",
        "DeepSeek balance is only available for the official DeepSeek endpoint": "余额查询仅支持 DeepSeek 官方服务地址。",
        "DeepSeek returned an incompatible balance response": "DeepSeek 返回的余额数据格式无效，请稍后重试。",
    }.get(detail, detail)
    return localized[:300]

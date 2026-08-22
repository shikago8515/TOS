"""Serial outbound source-investigation worker service."""

from __future__ import annotations

import threading
import time
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable

from .analyzer import SourceAnalyzer
from .contracts import ConnectionConfig
from .evidence import materialized_evidence
from .executor import LuenThaiSourceExecutor
from .job_contract import isolation_hash
from .store import DiagnosticsStore
from .transport import ObserverTransport
from .workspace_modules import expand_connection_modules


_CLOUD_TOOL_NAMES = {
    "search": "source.search",
    "source.search": "source.search",
    "source_diagnostics_search": "source.search",
    "read": "source.read",
    "source.read": "source.read",
    "source_diagnostics_read": "source.read",
    "symbols": "source.symbols",
    "source.symbols": "source.symbols",
    "source_diagnostics_symbols": "source.symbols",
}


def _cloud_progress(event: dict[str, Any]) -> dict[str, Any]:
    """Project a local timeline event onto the strict Observer DTO.

    Local timeline events intentionally retain the implementation-facing tool
    name.  The public wire contract uses stable capability names so it does
    not leak the local plugin's function identifiers.
    """
    output = {
        field: event[field]
        for field in ("phase", "title", "status")
        if field in event
    }
    tool = _CLOUD_TOOL_NAMES.get(str(event.get("tool") or ""))
    if tool:
        output["tool"] = tool
    return output


class SourceDiagnosticsService:
    def __init__(
        self,
        store: DiagnosticsStore,
        analyzer: SourceAnalyzer | None = None,
        executor: LuenThaiSourceExecutor | None = None,
        transport_factory: Callable[[str, str], ObserverTransport] = ObserverTransport,
        max_concurrency: int = 1,
    ):
        self.store = store
        self.analyzer = analyzer or SourceAnalyzer(store.state_dir / "agent-sessions.sqlite3")
        self.source_executor = executor or LuenThaiSourceExecutor()
        self.transport_factory = transport_factory
        # One desktop Agent handles one business failure at a time. The cloud
        # lease already prevents duplicate ownership; keeping the local worker
        # serial also bounds model, Excel parsing and source-read pressure when
        # a machine reconnects after a long offline period.
        self.executor = ThreadPoolExecutor(
            max_workers=1,
            thread_name_prefix="source-diagnostics",
        )
        self._stop = threading.Event()
        self._wake = threading.Event()
        self._manager: threading.Thread | None = None
        self._workers: dict[str, threading.Thread] = {}
        self._inflight: set[tuple[str, ...]] = set()
        self._polling_connection = ""
        self._poll_waiters: deque[str] = deque()
        self._lock = threading.RLock()
        self._states: dict[str, dict[str, Any]] = {}

    def start(self) -> None:
        with self._lock:
            if self._manager and self._manager.is_alive():
                return
            self._stop.clear()
            self._manager = threading.Thread(target=self._manage, name="source-diagnostics-manager", daemon=True)
            self._manager.start()

    def stop(self) -> None:
        self._stop.set()
        self._wake.set()
        if self._manager and self._manager.is_alive():
            self._manager.join(timeout=3)
        self.executor.shutdown(wait=False, cancel_futures=True)

    def wake(self) -> None:
        self._wake.set()

    def status(self) -> dict[str, Any]:
        with self._lock:
            states = {key: dict(value) for key, value in self._states.items()}
            inflight = len(self._inflight)
        return {"running": bool(self._manager and self._manager.is_alive()), "connections": states, "inflight": inflight}

    def _manage(self) -> None:
        while not self._stop.is_set():
            for connection in self.store.list_connections():
                if not connection.enabled:
                    continue
                worker = self._workers.get(connection.id)
                if worker and worker.is_alive():
                    continue
                worker = threading.Thread(
                    target=self._connection_loop, args=(connection.id,),
                    name=f"source-diagnostics-{connection.id[:16]}", daemon=True,
                )
                self._workers[connection.id] = worker
                worker.start()
            self._wake.wait(5)
            self._wake.clear()

    def _set_state(self, connection_id: str, **values: Any) -> None:
        with self._lock:
            current = self._states.setdefault(connection_id, {})
            current.update(values, updatedAt=time.time())

    def _reserve_poll(self, connection_id: str) -> bool:
        """Reserve the desktop-wide single-job slot before asking cloud.

        A one-thread executor alone is insufficient: two configured cloud
        connections could each lease a job before either task starts. Holding
        this small reservation across one long-poll makes the whole desktop,
        rather than each connection, advertise and consume one job at a time.
        """
        with self._lock:
            if connection_id not in self._poll_waiters:
                self._poll_waiters.append(connection_id)
            if self._inflight or self._polling_connection:
                return False
            # Keep the cloud lease slot fair across multiple instance-bound
            # connections.  Without this queue, the thread that just released
            # a long-poll can repeatedly reacquire the slot and starve browser
            # or backend scopes that already asked for a turn.
            if not self._poll_waiters or self._poll_waiters[0] != connection_id:
                return False
            self._poll_waiters.popleft()
            self._polling_connection = connection_id
            return True

    def _release_poll(self, connection_id: str) -> None:
        with self._lock:
            if self._polling_connection == connection_id:
                self._polling_connection = ""

    def _drop_poll_waiter(self, connection_id: str) -> None:
        """Remove a disabled connection so it cannot block the fair queue."""
        with self._lock:
            self._poll_waiters = deque(
                item for item in self._poll_waiters if item != connection_id
            )
            if self._polling_connection == connection_id:
                self._polling_connection = ""

    def _connection_loop(self, connection_id: str) -> None:
        registered_at = 0.0
        while not self._stop.is_set():
            connection = self.store.get_connection(connection_id)
            if connection is None or not connection.enabled:
                self._drop_poll_waiter(connection_id)
                self._set_state(connection_id, state="disabled")
                return
            token = self.store.token(connection_id)
            if not token:
                self._set_state(connection_id, state="needs-token", error="尚未配置连接令牌")
                self._stop.wait(min(connection.poll_seconds, 5))
                continue
            transport = self.transport_factory(connection.base_url, token)
            reserved_poll = False
            wait_after_release = 0.0
            try:
                routing_connection = expand_connection_modules(connection, token)
                if time.time() - registered_at > 300:
                    transport.register(self._registration(routing_connection))
                    registered_at = time.time()
                if not self._reserve_poll(connection_id):
                    self._set_state(connection_id, state="waiting", error="")
                    self._stop.wait(1)
                    continue
                reserved_poll = True
                self._set_state(connection_id, state="polling", error="")
                response = transport.poll(connection.agent_id, wait_seconds=min(25, connection.poll_seconds))
                jobs = self._jobs(response)
                for job in jobs[:1]:
                    self._submit(routing_connection, job)
                if jobs:
                    self._set_state(connection_id, state="processing", error="")
                else:
                    self._set_state(connection_id, state="waiting", error="")
                    wait_after_release = max(1, min(connection.poll_seconds, 10))
            except Exception as exc:
                self._set_state(connection_id, state="degraded", error=str(exc)[:500])
                wait_after_release = min(max(connection.poll_seconds, 5), 60)
            finally:
                if reserved_poll:
                    self._release_poll(connection_id)
                transport.close()
            # Never hold the desktop-wide poll reservation while backing off.
            # Other registered scopes can claim their fair turn immediately.
            if wait_after_release:
                self._stop.wait(wait_after_release)
        self._drop_poll_waiter(connection_id)

    @staticmethod
    def _registration(connection: ConnectionConfig) -> dict[str, Any]:
        missing = [workspace.alias for workspace in connection.workspaces if not workspace.modules]
        if missing:
            aliases = ", ".join(missing[:5])
            raise ValueError(
                f"未能从本机清单识别业务模块：{aliases}"
            )
        return {
            "agentId": connection.agent_id,
            "agentVersion": "1.0.0",
            "bindings": [{
                "sourceSystem": connection.source_system,
                "environment": connection.environment,
                "scopeKind": connection.scope_kind,
                "scopeId": connection.scope_id,
                "workspaces": [
                    {"repoAlias": workspace.alias, "modules": list(workspace.modules)}
                    for workspace in connection.workspaces
                ],
            }],
        }

    @staticmethod
    def _jobs(response: Any) -> list[dict[str, Any]]:
        if not isinstance(response, dict):
            return []
        jobs = response.get("jobs")
        if isinstance(jobs, list):
            return [value for value in jobs if isinstance(value, dict)]
        job = response.get("job")
        if isinstance(job, dict):
            return [job]
        if response.get("jobId") or response.get("id"):
            return [response]
        return []

    def _submit(self, connection: ConnectionConfig, job: dict[str, Any]) -> None:
        job_id = str(job.get("jobId") or job.get("id") or "")
        lease_id = str(job.get("leaseId") or "")
        key = (connection.id, isolation_hash(connection.id, job), job_id)
        if not job_id or not lease_id:
            self._set_state(connection.id, state="degraded", error="领取的分析任务缺少任务编号或租约编号")
            return
        with self._lock:
            if key in self._inflight:
                return
            self._inflight.add(key)
        # The connection loop closes its transport after polling. Each analysis
        # gets an independent no-proxy/no-redirect client for safe concurrency.
        token = self.store.token(connection.id)
        self.executor.submit(self._process_job, connection, self.transport_factory(connection.base_url, token), job, key)

    @staticmethod
    def _completion_payload(
        connection: ConnectionConfig,
        lease_id: str,
        result: dict[str, Any],
    ) -> dict[str, Any]:
        proposal = result.get("proposal")
        proposal_dict = proposal if isinstance(proposal, dict) else {}
        source_refs = result.get("sourceRefs")
        return {
            "agentId": connection.agent_id,
            "leaseId": lease_id,
            "outcome": "completed",
            "result": {
                "summary": str(result.get("summary") or "")[:20_000],
                "confidence": min(1.0, max(0.0, float(result.get("confidence") or 0))),
                "resultMode": (
                    "execution" if result.get("resultMode") == "execution" else "review"
                ),
                "executedByLocalAgent": result.get("executedByLocalAgent") is True,
                "executionStatus": str(result.get("executionStatus") or "review_only"),
                "changeSummary": str(result.get("changeSummary") or "")[:8_000],
                "verificationSummary": str(result.get("verificationSummary") or "")[:8_000],
                "verificationPassed": result.get("verificationPassed") is True,
                "proposal": {
                    "summary": str(
                        proposal_dict.get("title")
                        or proposal_dict.get("rationale")
                    or "请审核本机生成的修复建议"
                    )[:4_000],
                    "approvalRequired": True,
                },
                "sourceRefs": source_refs if isinstance(source_refs, list) else [],
            },
        }

    def _process_job(
        self,
        connection: ConnectionConfig,
        transport: ObserverTransport,
        job: dict[str, Any],
        inflight_key: tuple[str, ...] | None = None,
    ) -> None:
        job_id = str(job.get("jobId") or job.get("id") or "")
        lease_id = str(job.get("leaseId") or "")
        key = inflight_key or (connection.id, isolation_hash(connection.id, job), job_id)
        session_id = self.store.create_investigation(connection.id, job)
        existing = self.store.get_investigation(session_id)
        execution_authorized = job.get("executionAuthorization") == "approved_change"

        # Observer can redeliver a completed job under a fresh lease. Replay
        # the already-persisted bounded result so it can acknowledge the new
        # lease, but never rerun source reads or the local model.
        if (
            existing
            and existing["status"] == "completed"
            and (
                not execution_authorized
                or existing.get("resultMode") == "execution"
            )
        ):
            try:
                transport.complete(
                    job_id,
                    self._completion_payload(connection, lease_id, existing),
                )
                self._set_state(
                    connection.id,
                    state="waiting",
                    lastCompletedAt=time.time(),
                    error="",
                )
            except Exception as exc:
                self._set_state(connection.id, state="degraded", error=str(exc)[:500])
            finally:
                transport.close()
                with self._lock:
                    self._inflight.discard(key)
            return

        self._set_state(connection.id, state="processing", error="")
        self.store.update_status(session_id, "running", {"kind": "agent", "status": "started", "title": "本机业务故障分析已开始"})

        def progress(event: dict[str, Any]) -> None:
            local_safe = {
                field: event[field]
                for field in ("phase", "title", "tool", "status", "durationMs")
                if field in event
            }
            cloud_safe = _cloud_progress(local_safe)
            self.store.update_status(
                session_id,
                "running",
                {"kind": local_safe.get("phase", "agent"), **local_safe},
            )
            try:
                transport.heartbeat(job_id, {
                    "agentId": connection.agent_id,
                    "leaseId": lease_id,
                    "progress": cloud_safe,
                })
            except Exception:
                # Observer availability must not interrupt a local read-only
                # investigation. The next heartbeat or completion retries the
                # cloud hand-off while the durable local timeline remains whole.
                pass

        try:
            try:
                transport.heartbeat(job_id, {
                    "agentId": connection.agent_id, "leaseId": lease_id,
                    "progress": {"phase": "agent", "title": "本机业务故障分析已开始", "status": "started"},
                })
            except Exception:
                pass
            progress({
                "phase": "evidence",
                "title": "接收并校验本次运行的文件与日志证据",
                "status": "started",
            })
            with materialized_evidence(
                transport,
                job,
                agent_id=connection.agent_id,
                lease_id=lease_id,
            ) as documents:
                self.store.record_evidence(session_id, documents)
                ready = sum(1 for item in documents if item.get("status") == "ready")
                failed = sum(1 for item in documents if item.get("status") == "failed")
                progress({
                    "phase": "evidence",
                    "title": f"本机证据已准备：{ready} 项可分析，{failed} 项失败",
                    "status": "completed" if not failed else "failed",
                })
                analysis_job = dict(job)
                analysis_job["localEvidence"] = documents
                engine = self.source_executor if execution_authorized else self.analyzer
                outcome = engine.analyze(
                    connection, analysis_job, session_id, progress
                )
            self.store.complete(session_id, outcome)
            cloud_outcome = outcome.cloud_dict()
            try:
                transport.complete(
                    job_id,
                    self._completion_payload(connection, lease_id, cloud_outcome),
                )
            except Exception as exc:
                # The local analysis remains valid even when Observer cannot
                # acknowledge it. Record partial hand-off, not analysis failure.
                self.store.update_status(
                    session_id,
                    "partial",
                    {"kind": "sync", "status": "failed", "title": "分析结果同步到云端失败"},
                    str(exc),
                )
                self._set_state(connection.id, state="degraded", error=str(exc)[:500])
            else:
                self._set_state(connection.id, state="waiting", lastCompletedAt=time.time(), error="")
        except Exception as exc:
            self.store.update_status(session_id, "failed", {"kind": "agent", "status": "failed", "title": "本机业务故障分析失败"}, str(exc))
            try:
                transport.complete(job_id, {
                    "agentId": connection.agent_id,
                    "leaseId": lease_id,
                    "outcome": "failed",
                    "error": str(exc)[:1000],
                })
            except Exception:
                pass
            self._set_state(connection.id, state="degraded", error=str(exc)[:500])
        finally:
            transport.close()
            with self._lock:
                self._inflight.discard(key)

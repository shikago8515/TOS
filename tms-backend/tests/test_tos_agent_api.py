from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
import tempfile
import textwrap
import unittest
from contextlib import nullcontext
from io import BytesIO
from pathlib import Path
from typing import AsyncIterator
from unittest.mock import patch

from fastapi import BackgroundTasks, FastAPI, HTTPException, UploadFile
from fastapi.testclient import TestClient


BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

from api import tos_agent_api  # noqa: E402
from modules.tos_agent.config import AgentConfigurationError  # noqa: E402
from modules.tos_agent.ollama_gateway import ModelUnavailableError  # noqa: E402
from modules.tos_agent.service import (  # noqa: E402
    AcceptedAgentRun,
    AgentConflictError,
    AgentDisabledError,
    AgentRequestError,
    ConfirmationChallengeResponse,
    ConfirmRunRequest,
    PublicAgentEvent,
    PublicAgentThread,
    PublicAgentThreadSummary,
    PublicTaskRun,
    UnsafeArtifactError,
    UnsafeUploadError,
    UploadTooLargeError,
)
from modules.tos_agent.store import (  # noqa: E402
    ArtifactNotFoundError,
    AttachmentNotFoundError,
    InvalidConfirmationTokenError,
    InvalidStateTransitionError,
    MessageNotFoundError,
    RunNotFoundError,
    StalePlanError,
    ThreadNotFoundError,
    ToolCallNotFoundError,
)


_NOW = "2026-08-14T00:00:00+00:00"


def _inspect_backend_main_in_subprocess() -> dict[str, object]:
    """在全新解释器中验证主应用，隔离全量测试共享的 FastAPI 状态。"""

    marker = "__TOS_AGENT_MAIN_CONTRACT__="
    script = textwrap.dedent(
        f"""
        import json

        from fastapi.testclient import TestClient

        from api import tos_agent_api


        class FakeService:
            def __init__(self) -> None:
                self.recovery_calls = 0
                self.close_calls = 0

            def recover_interrupted_runs(self) -> None:
                self.recovery_calls += 1

            def close(self) -> None:
                self.close_calls += 1


        service = FakeService()


        def service_factory() -> FakeService:
            return service


        tos_agent_api.service_factory = service_factory
        tos_agent_api._started_service = None
        tos_agent_api._cached_service.cache_clear()

        import main


        async def skip_credential_check() -> None:
            return None


        main.validate_automation_credential_key_on_startup = skip_credential_check
        registered_paths = [
            route.path for route in main.app.routes if hasattr(route, "path")
        ]
        with TestClient(main.app) as client:
            root_status = client.get("/").status_code

        print(
            {marker!r}
            + json.dumps(
                {{
                    "registered_paths": registered_paths,
                    "root_status": root_status,
                    "recovery_calls": service.recovery_calls,
                    "close_calls": service.close_calls,
                }},
                sort_keys=True,
            )
        )
        """
    )
    completed = subprocess.run(
        [sys.executable, "-W", "error", "-c", script],
        cwd=BACKEND_ROOT,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    if completed.returncode != 0:
        raise AssertionError("后端主应用子进程检查失败。")

    result_line = next(
        (line for line in completed.stdout.splitlines() if line.startswith(marker)),
        None,
    )
    if result_line is None:
        raise AssertionError("后端主应用子进程未返回检查结果。")
    result = json.loads(result_line.removeprefix(marker))
    if not isinstance(result, dict):
        raise AssertionError("后端主应用子进程返回格式无效。")
    return result


def _thread(*, title: str = "新对话") -> PublicAgentThread:
    return PublicAgentThread(
        thread_id="thread-1",
        title=title,
        messages=(),
        attachments=(),
        runs=(),
        created_at=_NOW,
        updated_at=_NOW,
    )


def _thread_summary() -> PublicAgentThreadSummary:
    return PublicAgentThreadSummary(
        thread_id="thread-1",
        title="核对发票",
        updated_at=_NOW,
        latest_run_status="collecting",
    )


def _run() -> PublicTaskRun:
    return PublicTaskRun(
        run_id="run-1",
        thread_id="thread-1",
        message_id="message-1",
        goal="核对发票",
        attachment_ids=(),
        status="awaiting_confirmation",
        plan_version=1,
        plan=None,
        tool_calls=(),
        artifacts=(),
        created_at=_NOW,
        updated_at=_NOW,
    )


def _accepted() -> AcceptedAgentRun:
    return AcceptedAgentRun(
        message_id="message-1",
        run_id="run-1",
        status="awaiting_confirmation",
    )


def _event(event_id: int, event_type: str = "analysis_started") -> PublicAgentEvent:
    return PublicAgentEvent(
        event_id=event_id,
        thread_id="thread-1",
        run_id="run-1",
        event_type=event_type,
        payload={"status": "analyzing"},
        created_at=_NOW,
    )


class _FakeService:
    def __init__(self, artifact_path: Path) -> None:
        self.artifact_path = artifact_path
        self.error: Exception | None = None
        self.created_titles: list[str] = []
        self.list_thread_limits: list[int] = []
        self.submitted_upload_names: list[tuple[str, ...]] = []
        self.processed_run_ids: list[str] = []
        self.confirmed_requests: list[ConfirmRunRequest] = []
        self.executed_run_ids: list[str] = []
        self.event_cursors: list[int] = []
        self.events: tuple[PublicAgentEvent, ...] = ()
        self.recovery_calls = 0
        self.recovery_error: Exception | None = None
        self.close_calls = 0

    def _raise_if_configured(self) -> None:
        if self.error is not None:
            raise self.error

    def create_thread(self, title: str = "新对话") -> PublicAgentThread:
        self._raise_if_configured()
        self.created_titles.append(title)
        return _thread(title=title)

    def get_thread(self, _thread_id: str) -> PublicAgentThread:
        self._raise_if_configured()
        return _thread()

    def list_threads(self, limit: int = 50) -> tuple[PublicAgentThreadSummary, ...]:
        self._raise_if_configured()
        self.list_thread_limits.append(limit)
        return (_thread_summary(),)

    def submit_message(
        self,
        _thread_id: str,
        _content: str,
        uploads: tuple[UploadFile, ...],
    ) -> AcceptedAgentRun:
        self._raise_if_configured()
        self.submitted_upload_names.append(tuple(upload.filename or "" for upload in uploads))
        return _accepted()

    def process_run(self, run_id: str) -> None:
        self.processed_run_ids.append(run_id)

    def issue_confirmation_challenge(self, _run_id: str) -> ConfirmationChallengeResponse:
        self._raise_if_configured()
        return ConfirmationChallengeResponse(
            run_id="run-1",
            plan_version=1,
            confirmation_token="one-time-secret",
        )

    def confirm_run(self, _run_id: str, request: ConfirmRunRequest) -> AcceptedAgentRun:
        self._raise_if_configured()
        self.confirmed_requests.append(request)
        return _accepted()

    def execute_confirmed_run(self, run_id: str) -> None:
        self.executed_run_ids.append(run_id)

    def cancel_run(self, _run_id: str) -> PublicTaskRun:
        self._raise_if_configured()
        return _run()

    def list_events(
        self,
        _thread_id: str,
        after_event_id: int,
    ) -> tuple[PublicAgentEvent, ...]:
        self._raise_if_configured()
        self.event_cursors.append(after_event_id)
        return self.events

    def get_artifact_path(self, _artifact_id: str) -> Path:
        self._raise_if_configured()
        return self.artifact_path

    def recover_interrupted_runs(self) -> int:
        self.recovery_calls += 1
        if self.recovery_error is not None:
            raise self.recovery_error
        return 0

    def close(self) -> None:
        self.close_calls += 1


class _TrackingUploadFile(UploadFile):
    def __init__(self, filename: str) -> None:
        super().__init__(file=BytesIO(b"payload"), filename=filename)
        self.closed_by_endpoint = False

    async def close(self) -> None:
        self.closed_by_endpoint = True
        await super().close()


class _DisconnectingRequest:
    def __init__(self, states: list[bool]) -> None:
        self._states = iter(states)

    async def is_disconnected(self) -> bool:
        return next(self._states, True)


async def _collect_stream(stream: AsyncIterator[str]) -> list[str]:
    return [chunk async for chunk in stream]


class TosAgentApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.artifact_path = Path(self.temp_dir.name) / "result.xlsx"
        self.artifact_path.write_bytes(b"agent result")
        self.service = _FakeService(self.artifact_path)
        self.original_factory = tos_agent_api.service_factory
        tos_agent_api.service_factory = lambda: self.service
        tos_agent_api._started_service = None
        tos_agent_api._cached_service.cache_clear()
        self.addCleanup(self._reset_agent_api)

        app = FastAPI()
        app.include_router(tos_agent_api.router, prefix="/api")
        self.app = app
        self.client = TestClient(app)

    def _reset_agent_api(self) -> None:
        tos_agent_api._started_service = None
        tos_agent_api._cached_service.cache_clear()
        tos_agent_api.service_factory = self.original_factory

    def test_all_routes_return_expected_statuses_and_camel_case_dtos(self) -> None:
        created = self.client.post("/api/agent/threads")
        listed = self.client.get("/api/agent/threads")
        fetched = self.client.get("/api/agent/threads/thread-1")
        submitted = self.client.post(
            "/api/agent/threads/thread-1/messages",
            data={"content": "核对发票"},
            files=[("files", ("invoice.xlsx", b"invoice", "application/octet-stream"))],
        )
        challenge = self.client.post("/api/agent/runs/run-1/confirmation-challenge")
        confirmed = self.client.post(
            "/api/agent/runs/run-1/confirm",
            json={"planVersion": 1, "confirmationToken": "one-time-secret"},
        )
        cancelled = self.client.post("/api/agent/runs/run-1/cancel")
        downloaded = self.client.get("/api/agent/artifacts/artifact-1/download")

        self.assertEqual(201, created.status_code)
        self.assertEqual("新对话", created.json()["title"])
        self.assertEqual(200, listed.status_code)
        self.assertEqual(
            {"threadId", "title", "updatedAt", "latestRunStatus"},
            set(listed.json()[0]),
        )
        self.assertEqual(200, fetched.status_code)
        self.assertEqual(202, submitted.status_code)
        self.assertEqual(200, challenge.status_code)
        self.assertEqual(202, confirmed.status_code)
        self.assertEqual(200, cancelled.status_code)
        self.assertEqual(200, downloaded.status_code)
        self.assertEqual(b"agent result", downloaded.content)
        self.assertIn('filename="result.xlsx"', downloaded.headers["content-disposition"])
        self.assertNotIn(str(self.artifact_path.parent), downloaded.headers["content-disposition"])

        for payload in (
            created.json(),
            listed.json()[0],
            fetched.json(),
            submitted.json(),
            challenge.json(),
            confirmed.json(),
            cancelled.json(),
        ):
            self._assert_camel_case_keys(payload)

    def test_create_thread_accepts_optional_title_body(self) -> None:
        response = self.client.post("/api/agent/threads", json={"title": "本地核对"})

        self.assertEqual(201, response.status_code)
        self.assertEqual("本地核对", response.json()["title"])
        self.assertEqual(["本地核对"], self.service.created_titles)

    def test_list_threads_uses_default_and_explicit_bounded_limit(self) -> None:
        default_response = self.client.get("/api/agent/threads")
        explicit_response = self.client.get("/api/agent/threads?limit=25")

        self.assertEqual(200, default_response.status_code)
        self.assertEqual(200, explicit_response.status_code)
        self.assertEqual([50, 25], self.service.list_thread_limits)

    def test_list_threads_rejects_invalid_limit_before_service_factory(self) -> None:
        factory_calls = 0

        def recording_factory() -> _FakeService:
            nonlocal factory_calls
            factory_calls += 1
            return self.service

        tos_agent_api.service_factory = recording_factory
        invalid_values = ("", "0", "51", "-1", "1.5", "１", "9" * 5_000)

        for value in invalid_values:
            with self.subTest(value=value[:20]):
                response = self.client.get("/api/agent/threads", params={"limit": value})
                self.assertEqual(400, response.status_code)
                self.assertEqual({"detail": "请求参数无效。"}, response.json())
        self.assertEqual(0, factory_calls)

    def test_message_background_worker_uses_the_accepting_service_instance(self) -> None:
        created_services: list[_FakeService] = []

        def fresh_factory() -> _FakeService:
            service = _FakeService(self.artifact_path)
            created_services.append(service)
            return service

        tos_agent_api.service_factory = fresh_factory

        response = self.client.post(
            "/api/agent/threads/thread-1/messages",
            data={"content": "核对发票"},
        )

        self.assertEqual(202, response.status_code)
        self.assertEqual(1, len(created_services))
        self.assertEqual(["run-1"], created_services[0].processed_run_ids)

    def test_confirmation_background_worker_uses_the_accepting_service_instance(self) -> None:
        created_services: list[_FakeService] = []

        def fresh_factory() -> _FakeService:
            service = _FakeService(self.artifact_path)
            created_services.append(service)
            return service

        tos_agent_api.service_factory = fresh_factory

        response = self.client.post(
            "/api/agent/runs/run-1/confirm",
            json={"planVersion": 1, "confirmationToken": "one-time-secret"},
        )

        self.assertEqual(202, response.status_code)
        self.assertEqual(1, len(created_services))
        self.assertEqual(["run-1"], created_services[0].executed_run_ids)

    def test_uploads_close_after_success_business_failure_and_unknown_failure(self) -> None:
        scenarios: tuple[Exception | None, int | None] = (
            (None, None),
            (UnsafeUploadError("D:\\private\\invoice.xlsx"), 400),
            (RuntimeError("D:\\private\\invoice.xlsx"), 500),
        )

        for error, expected_status in scenarios:
            with self.subTest(error=type(error).__name__ if error else "success"):
                upload = _TrackingUploadFile("invoice.xlsx")
                self.service.error = error
                background_tasks = BackgroundTasks()
                if expected_status is None:
                    accepted = asyncio.run(
                        tos_agent_api.submit_message(
                            "thread-1",
                            background_tasks,
                            content="核对发票",
                            files=[upload],
                        )
                    )
                    self.assertEqual("run-1", accepted.run_id)
                else:
                    log_context = (
                        self.assertLogs("api.tos_agent_api", level="ERROR")
                        if isinstance(error, RuntimeError)
                        else nullcontext()
                    )
                    with log_context:
                        with self.assertRaises(HTTPException) as captured:
                            asyncio.run(
                                tos_agent_api.submit_message(
                                    "thread-1",
                                    background_tasks,
                                    content="核对发票",
                                    files=[upload],
                                )
                            )
                    self.assertEqual(expected_status, captured.exception.status_code)
                self.assertTrue(upload.closed_by_endpoint)
                self.service.error = None

    def test_error_types_map_to_fixed_safe_statuses(self) -> None:
        cases = (
            (AgentRequestError("caller thread-123"), 400),
            (UnsafeUploadError("D:\\private\\input.xlsx"), 400),
            (ThreadNotFoundError("thread-123"), 404),
            (AttachmentNotFoundError("attachment-123"), 404),
            (ArtifactNotFoundError("artifact-123"), 404),
            (MessageNotFoundError("message-123"), 404),
            (RunNotFoundError("run-123"), 404),
            (ToolCallNotFoundError("tool-call-123"), 404),
            (UnsafeArtifactError("D:\\private\\result.xlsx"), 404),
            (AgentConflictError("thread-123"), 409),
            (InvalidStateTransitionError("run-123"), 409),
            (StalePlanError("run-123"), 409),
            (InvalidConfirmationTokenError("token-secret"), 409),
            (UploadTooLargeError("D:\\private\\large.xlsx"), 413),
            (AgentDisabledError("model http://model.invalid"), 503),
            (AgentConfigurationError("model http://model.invalid"), 503),
            (ModelUnavailableError("model http://model.invalid"), 503),
        )

        for error, status_code in cases:
            with self.subTest(error=type(error).__name__):
                self.service.error = error
                response = self.client.post("/api/agent/threads")
                self.assertEqual(status_code, response.status_code)
                self.assertNotIn("thread-123", response.text)
                self.assertNotIn("private", response.text)
                self.assertNotIn("model.invalid", response.text)
                self.assertNotIn("token-secret", response.text)
        self.service.error = None

    def test_service_factory_failures_use_the_same_safe_mapping(self) -> None:
        def unavailable_factory() -> _FakeService:
            raise ModelUnavailableError("http://model.invalid/private")

        tos_agent_api.service_factory = unavailable_factory

        response = self.client.post("/api/agent/threads")

        self.assertEqual(503, response.status_code)
        self.assertNotIn("model.invalid", response.text)
        self.assertNotIn("private", response.text)

    def test_service_factory_http_exception_is_mapped_to_safe_500(self) -> None:
        def unsafe_factory() -> _FakeService:
            raise HTTPException(
                status_code=418,
                detail="D:\\private\\factory.txt token-secret",
            )

        tos_agent_api.service_factory = unsafe_factory

        with self.assertLogs("api.tos_agent_api", level="ERROR") as captured:
            response = self.client.post("/api/agent/threads")

        combined = response.text + "\n" + "\n".join(captured.output)
        self.assertEqual(500, response.status_code)
        self.assertNotIn("private", combined)
        self.assertNotIn("token-secret", combined)

    def test_service_callback_http_exception_is_mapped_to_safe_500(self) -> None:
        self.service.error = HTTPException(
            status_code=418,
            detail="D:\\private\\callback.txt token-secret",
        )

        with self.assertLogs("api.tos_agent_api", level="ERROR") as captured:
            response = self.client.post("/api/agent/threads")

        combined = response.text + "\n" + "\n".join(captured.output)
        self.assertEqual(500, response.status_code)
        self.assertNotIn("private", combined)
        self.assertNotIn("token-secret", combined)

    def test_unknown_error_returns_fixed_500_and_logs_only_type(self) -> None:
        self.service.error = RuntimeError(
            "D:\\private\\thread-secret-123 http://model.invalid token-secret"
        )

        with self.assertLogs("api.tos_agent_api", level="ERROR") as captured:
            response = self.client.post("/api/agent/threads")

        combined = response.text + "\n" + "\n".join(captured.output)
        self.assertEqual(500, response.status_code)
        self.assertIn("RuntimeError", "\n".join(captured.output))
        self.assertNotIn("thread-secret-123", combined)
        self.assertNotIn("private", combined)
        self.assertNotIn("model.invalid", combined)
        self.assertNotIn("token-secret", combined)

    def test_sse_query_cursor_precedes_header_and_sets_streaming_headers(self) -> None:
        captured: list[tuple[str, int]] = []

        async def finite_stream(
            _request: object,
            _service: object,
            thread_id: str,
            cursor: int,
        ) -> AsyncIterator[str]:
            captured.append((thread_id, cursor))
            yield "id: 9\nevent: analysis_started\ndata: {}\n\n"

        with patch.object(tos_agent_api, "_stream_events", finite_stream):
            response = self.client.get(
                "/api/agent/threads/thread-1/events?after_event_id=7",
                headers={"Last-Event-ID": "not-a-number"},
            )

        self.assertEqual(200, response.status_code)
        self.assertEqual("text/event-stream; charset=utf-8", response.headers["content-type"])
        self.assertEqual("no-cache", response.headers["cache-control"])
        self.assertEqual("no", response.headers["x-accel-buffering"])
        self.assertEqual([("thread-1", 7)], captured)

    def test_sse_uses_header_then_zero_when_query_is_missing(self) -> None:
        captured: list[int] = []

        async def finite_stream(
            _request: object,
            _service: object,
            _thread_id: str,
            cursor: int,
        ) -> AsyncIterator[str]:
            captured.append(cursor)
            yield ": keep-alive\n\n"

        with patch.object(tos_agent_api, "_stream_events", finite_stream):
            from_header = self.client.get(
                "/api/agent/threads/thread-1/events",
                headers={"Last-Event-ID": "3"},
            )
            from_zero = self.client.get("/api/agent/threads/thread-1/events")

        self.assertEqual(200, from_header.status_code)
        self.assertEqual(200, from_zero.status_code)
        self.assertEqual([3, 0], captured)

    def test_invalid_sse_cursor_returns_400_before_streaming(self) -> None:
        for path, headers in (
            ("/api/agent/threads/thread-1/events?after_event_id=-1", {}),
            ("/api/agent/threads/thread-1/events?after_event_id=1.5", {}),
            ("/api/agent/threads/thread-1/events", {"Last-Event-ID": "invalid"}),
        ):
            with self.subTest(path=path, headers=headers):
                response = self.client.get(path, headers=headers)
                self.assertEqual(400, response.status_code)
                self.assertNotIn("text/event-stream", response.headers.get("content-type", ""))
        self.assertEqual([], self.service.event_cursors)

    def test_oversized_query_cursor_returns_400_before_factory_or_stream(self) -> None:
        factory_calls = 0

        def recording_factory() -> _FakeService:
            nonlocal factory_calls
            factory_calls += 1
            return self.service

        tos_agent_api.service_factory = recording_factory
        client = TestClient(self.app, raise_server_exceptions=False)

        response = client.get(
            "/api/agent/threads/thread-1/events?after_event_id=" + ("9" * 5_000)
        )

        self.assertEqual(400, response.status_code)
        self.assertNotIn("text/event-stream", response.headers.get("content-type", ""))
        self.assertEqual(0, factory_calls)

    def test_oversized_header_cursor_returns_400_before_factory_or_stream(self) -> None:
        factory_calls = 0

        def recording_factory() -> _FakeService:
            nonlocal factory_calls
            factory_calls += 1
            return self.service

        tos_agent_api.service_factory = recording_factory
        client = TestClient(self.app, raise_server_exceptions=False)

        response = client.get(
            "/api/agent/threads/thread-1/events",
            headers={"Last-Event-ID": "9" * 5_000},
        )

        self.assertEqual(400, response.status_code)
        self.assertNotIn("text/event-stream", response.headers.get("content-type", ""))
        self.assertEqual(0, factory_calls)

    def test_cursor_accepts_numeric_equivalent_leading_zero_encodings(self) -> None:
        cases = (
            ("0" + "9223372036854775807", 9_223_372_036_854_775_807),
            (("0" * 5_000) + "1", 1),
            ("0" * 5_000, 0),
        )

        for raw_value, expected in cases:
            with self.subTest(length=len(raw_value), suffix=raw_value[-1]):
                self.assertEqual(expected, tos_agent_api._parse_event_cursor(raw_value))

    def test_cursor_keeps_rejecting_out_of_range_or_non_ascii_values(self) -> None:
        for raw_value in (
            "9223372036854775808",
            "9" * 5_000,
            "１２",
            "+1",
            "-1",
        ):
            with self.subTest(raw_value=raw_value[:24]):
                with self.assertRaises(HTTPException) as captured:
                    tos_agent_api._parse_event_cursor(raw_value)
                self.assertEqual(400, captured.exception.status_code)

    def test_sse_orders_events_and_filters_replayed_or_duplicate_ids(self) -> None:
        self.service.events = (_event(3), _event(1), _event(2), _event(2))
        request = _DisconnectingRequest([False, True])
        sleeps: list[float] = []

        async def no_wait(seconds: float) -> None:
            sleeps.append(seconds)

        with patch.object(tos_agent_api, "sse_sleep", no_wait):
            chunks = asyncio.run(
                _collect_stream(
                    tos_agent_api._stream_events(request, self.service, "thread-1", 1)
                )
            )

        self.assertEqual(2, len(chunks))
        self.assertTrue(chunks[0].startswith("id: 2\n"))
        self.assertTrue(chunks[1].startswith("id: 3\n"))
        self.assertNotIn("event_id", "".join(chunks))
        self.assertIn('"eventId":2', chunks[0])
        self.assertEqual([1], self.service.event_cursors)
        self.assertEqual([tos_agent_api.SSE_POLL_INTERVAL_SECONDS], sleeps)

    def test_sse_heartbeat_sleeps_and_disconnect_stops_without_polling(self) -> None:
        sleeps: list[float] = []

        async def no_wait(seconds: float) -> None:
            sleeps.append(seconds)

        with (
            patch.object(tos_agent_api, "sse_sleep", no_wait),
            patch.object(tos_agent_api, "SSE_HEARTBEAT_INTERVAL_SECONDS", 0.0),
        ):
            heartbeat_chunks = asyncio.run(
                _collect_stream(
                    tos_agent_api._stream_events(
                        _DisconnectingRequest([False, True]),
                        self.service,
                        "thread-1",
                        0,
                    )
                )
            )

        self.assertEqual([": keep-alive\n\n"], heartbeat_chunks)
        self.assertEqual([tos_agent_api.SSE_POLL_INTERVAL_SECONDS], sleeps)

        self.service.event_cursors.clear()
        disconnected_chunks = asyncio.run(
            _collect_stream(
                tos_agent_api._stream_events(
                    _DisconnectingRequest([True]),
                    self.service,
                    "thread-1",
                    0,
                )
            )
        )
        self.assertEqual([], disconnected_chunks)
        self.assertEqual([], self.service.event_cursors)

    def test_startup_disabled_is_safe_and_does_not_start_a_service(self) -> None:
        def disabled_factory() -> _FakeService:
            raise AgentDisabledError("http://model.invalid/private")

        tos_agent_api.service_factory = disabled_factory

        with self.assertLogs("api.tos_agent_api", level="INFO") as captured:
            tos_agent_api.startup_tos_agent_service()

        self.assertIsNone(tos_agent_api._started_service)
        self.assertNotIn("model.invalid", "\n".join(captured.output))
        self.assertNotIn("private", "\n".join(captured.output))

    def test_startup_recovery_and_shutdown_clear_cached_service(self) -> None:
        first = _FakeService(self.artifact_path)
        second = _FakeService(self.artifact_path)
        built = iter((first, second))

        with patch.object(tos_agent_api, "build_tos_agent_service", side_effect=lambda: next(built)):
            tos_agent_api.service_factory = tos_agent_api._cached_service
            tos_agent_api._cached_service.cache_clear()
            tos_agent_api.startup_tos_agent_service()
            self.assertIs(first, tos_agent_api._started_service)
            self.assertEqual(1, first.recovery_calls)

            tos_agent_api.shutdown_tos_agent_service()
            replacement = tos_agent_api._cached_service()

        self.assertEqual(1, first.close_calls)
        self.assertIsNone(tos_agent_api._started_service)
        self.assertIs(second, replacement)

    def test_recovery_failure_closes_service_clears_cache_and_logs_no_detail(self) -> None:
        broken = _FakeService(self.artifact_path)
        broken.recovery_error = RuntimeError("D:\\private\\recovery token-secret")
        replacement = _FakeService(self.artifact_path)
        built = iter((broken, replacement))

        with patch.object(tos_agent_api, "build_tos_agent_service", side_effect=lambda: next(built)):
            tos_agent_api.service_factory = tos_agent_api._cached_service
            tos_agent_api._cached_service.cache_clear()
            with self.assertLogs("api.tos_agent_api", level="ERROR") as captured:
                tos_agent_api.startup_tos_agent_service()
            next_service = tos_agent_api._cached_service()

        self.assertEqual(1, broken.close_calls)
        self.assertIsNone(tos_agent_api._started_service)
        self.assertIs(replacement, next_service)
        self.assertIn("RuntimeError", "\n".join(captured.output))
        self.assertNotIn("private", "\n".join(captured.output))
        self.assertNotIn("token-secret", "\n".join(captured.output))

    def test_main_keeps_tos_agent_routes_and_lifecycle_without_legacy_jessca_routes(self) -> None:
        contract = _inspect_backend_main_in_subprocess()
        registered_paths_value = contract.get("registered_paths")
        self.assertIsInstance(registered_paths_value, list)
        registered_paths = set(registered_paths_value)

        self.assertIn("/api/agent/threads", registered_paths)
        self.assertIn("/api/agent/threads/{thread_id}/events", registered_paths)
        self.assertFalse(
            any(path.startswith("/api/agent/jessca") for path in registered_paths),
            "旧 Jessca Agent 路由不应继续注册在主应用中。",
        )
        self.assertEqual(200, contract.get("root_status"))
        self.assertEqual(1, contract.get("recovery_calls"))
        self.assertEqual(1, contract.get("close_calls"))

    def _assert_camel_case_keys(self, value: object) -> None:
        if isinstance(value, dict):
            for key, nested in value.items():
                self.assertNotIn("_", key)
                self._assert_camel_case_keys(nested)
        elif isinstance(value, list):
            for nested in value:
                self._assert_camel_case_keys(nested)


if __name__ == "__main__":
    unittest.main()

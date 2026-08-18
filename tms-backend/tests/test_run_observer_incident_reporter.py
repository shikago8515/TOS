from __future__ import annotations

import asyncio
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

from starlette.requests import Request


BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from modules.run_observer_bridge.incident_reporter import BackendIncidentReporter  # noqa: E402


def request(path: str = "/api/example") -> Request:
    value = Request({
        "type": "http",
        "method": "POST",
        "path": path,
        "raw_path": path.encode(),
        "query_string": b"token=must-not-appear",
        "headers": [],
        "scheme": "http",
        "server": ("test", 80),
        "client": ("127.0.0.1", 1),
        "root_path": "",
    })
    value.state.tos_identity = SimpleNamespace(
        tenant_id="tenant-a",
        user_id="user-a",
        username="Alice",
    )
    return value


class BackendIncidentReporterTests(unittest.IsolatedAsyncioTestCase):
    async def test_shutdown_drains_an_accepted_report_before_returning(self) -> None:
        bridge = SimpleNamespace(ingest_incidents=AsyncMock(return_value={"ok": True}))
        reporter = BackendIncidentReporter(bridge)
        reporter.start()
        reporter.submit_http_failure(request(), 503)
        await reporter.stop()
        bridge.ingest_incidents.assert_awaited_once()

    async def test_exception_is_queued_redacted_and_sent_outside_request_path(self) -> None:
        bridge = SimpleNamespace(ingest_incidents=AsyncMock(return_value={"ok": True}))
        reporter = BackendIncidentReporter(bridge)
        reporter.start()

        try:
            raise RuntimeError("password=plain-text Bearer abcdefghijklmnop")
        except RuntimeError as exc:
            reporter.submit_exception(request(), exc)

        for _ in range(50):
            if bridge.ingest_incidents.await_count:
                break
            await asyncio.sleep(0.01)
        await reporter.stop()

        bridge.ingest_incidents.assert_awaited_once()
        incident = bridge.ingest_incidents.await_args.args[0][0]
        serialized = str(incident)
        self.assertEqual("backend.unhandled_exception", incident["kind"])
        self.assertEqual("tenant-a", incident["scope"]["tenantId"])
        self.assertNotIn("plain-text", serialized)
        self.assertNotIn("abcdefghijklmnop", serialized)
        self.assertNotIn("must-not-appear", serialized)

    async def test_observer_endpoint_failures_are_not_reported_recursively(self) -> None:
        bridge = SimpleNamespace(ingest_incidents=AsyncMock(return_value={"ok": True}))
        reporter = BackendIncidentReporter(bridge)
        reporter.start()
        reporter.submit_http_failure(request("/api/run-observer/incidents"), 503)
        await asyncio.sleep(0.02)
        await reporter.stop()
        bridge.ingest_incidents.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()

from __future__ import annotations

import unittest
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException

from modules.run_observer_bridge import process_history_instrumentation
from utils.request_identity import DataScope


class ProcessHistoryInstrumentationTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.scope = DataScope(
            tenant_id="61e7980c-6616-47ec-a8fc-83d44d33ae67",
            user_id="9b37e26f-c98a-4f6e-850a-e2a21078306b",
            username="Jane",
            permissions=("tos.portal.use",),
            visibility="owner",
        )

    async def test_publishes_idempotent_started_and_failed_events(self) -> None:
        ingest = AsyncMock(return_value={"ok": True})
        with patch.object(process_history_instrumentation.bridge, "ingest_events", ingest), \
             patch.object(
                 type(process_history_instrumentation.bridge),
                 "source_system",
                 new_callable=unittest.mock.PropertyMock,
                 return_value="tos",
             ), \
             patch.object(
                 type(process_history_instrumentation.bridge),
                 "environment",
                 new_callable=unittest.mock.PropertyMock,
                 return_value="test",
             ):
            record = {
                "record_id": "excel-run-1",
                "module_id": "packing-list",
                "module_name": "Packing List 下载",
                "person_id": "jane",
                "status": "error",
                "duration_ms": 2500,
                "message": "invoice validation failed",
                "created_at": "2026-08-29T08:00:00Z",
            }
            await process_history_instrumentation.publish_process_history_completion(
                record,
                self.scope,
            )
            first_events = ingest.await_args.args[0]
            await process_history_instrumentation.publish_process_history_completion(
                record,
                self.scope,
            )
            second_events = ingest.await_args.args[0]

        self.assertEqual(["run.started", "run.failed"], [e["type"] for e in first_events])
        self.assertEqual(first_events[0]["eventId"], second_events[0]["eventId"])
        self.assertEqual(first_events[1]["eventId"], second_events[1]["eventId"])
        self.assertEqual("jane", first_events[1]["scope"]["workspaceId"])
        self.assertEqual(self.scope.user_id, first_events[1]["scope"]["ownerUserId"])
        self.assertNotIn(self.scope.user_id, first_events[1]["source"]["instanceId"])
        self.assertEqual("2026-08-29T07:59:57.500000+00:00", first_events[0]["occurredAt"])

    async def test_monitoring_unavailable_is_fail_open(self) -> None:
        with patch.object(
            process_history_instrumentation.bridge,
            "ingest_events",
            AsyncMock(side_effect=HTTPException(status_code=503, detail="disabled")),
        ):
            await process_history_instrumentation.publish_process_history_completion(
                {
                    "record_id": "excel-run-2",
                    "module_id": "packing-list",
                    "status": "success",
                    "created_at": "2026-08-29T08:00:00Z",
                },
                self.scope,
            )

    async def test_result_file_is_reported_without_local_storage_locator(self) -> None:
        ingest = AsyncMock(return_value={"ok": True})
        with patch.object(process_history_instrumentation.bridge, "ingest_events", ingest):
            await process_history_instrumentation.publish_process_history_completion(
                {
                    "record_id": "excel-run-3",
                    "module_id": "packing-list",
                    "status": "success",
                    "created_at": "2026-08-29T08:00:00Z",
                    "result_file_id": 17,
                    "result_file_content_type": "application/vnd.ms-excel",
                    "result_file_size": 2048,
                    "output_file": "C:/private/result.xlsx",
                },
                self.scope,
            )

        events = ingest.await_args.args[0]
        self.assertEqual(
            ["run.started", "run.artifact", "run.succeeded"],
            [event["type"] for event in events],
        )
        self.assertEqual("17", events[1]["payload"]["fileId"])
        self.assertNotIn("C:/private", str(events))


if __name__ == "__main__":
    unittest.main()

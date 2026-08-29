from __future__ import annotations

import asyncio
import json
import unittest
from datetime import datetime, timezone
from unittest.mock import patch

from api import packing_list_dispatch_storage_api
from api.packing_list_dispatch_storage_api import router
from modules.packing_list_dispatch_storage_module import (
    AUTOMATION_ID,
    BUCKET_KEY,
    OBJECT_ROOT,
    DispatchPackingListCheckpointPayload,
    batch_payload,
    checkpoint_counts,
    merge_checkpoint,
)


class PackingListDispatchStorageTests(unittest.TestCase):
    def test_storage_identity_is_not_the_original_packing_list_module(self) -> None:
        self.assertEqual(AUTOMATION_ID, "packing-list-dispatch-automation")
        self.assertEqual(BUCKET_KEY, "packing_list_dispatch_automation")
        self.assertEqual(OBJECT_ROOT, "packing-list-dispatch-automation")

    def test_router_exposes_an_independent_batch_lifecycle(self) -> None:
        paths = {route.path for route in router.routes}
        self.assertIn("/automation/packing-list-dispatch-automation/batches", paths)
        self.assertIn("/automation/packing-list-dispatch-automation/batches/{batch_id}/checkpoint", paths)
        self.assertNotIn("/automation/packing-list-auto-download/batches", paths)

    def test_create_batch_accepts_xlsm_source_file(self) -> None:
        class FakeUploadFile:
            filename = "dispatch-source.xlsm"
            content_type = "application/vnd.ms-excel.sheet.macroEnabled.12"

            async def read(self) -> bytes:
                return b"macro-enabled-workbook"

        def fake_create_automation_batch(batch: dict) -> dict:
            return {
                **batch,
                "source_file_json": json.dumps(batch["source_file"], ensure_ascii=False),
                "checkpoint_json": json.dumps(batch["checkpoint"], ensure_ascii=False),
            }

        with (
            patch.object(
                packing_list_dispatch_storage_api,
                "get_minio_bucket",
                return_value="tos-packing-list-dispatch-automation",
            ),
            patch.object(
                packing_list_dispatch_storage_api,
                "put_object_bytes",
                return_value={"file_size": 22, "sha256": "a" * 64},
            ) as put_object,
            patch.object(
                packing_list_dispatch_storage_api,
                "create_automation_batch",
                side_effect=fake_create_automation_batch,
            ),
        ):
            result = asyncio.run(packing_list_dispatch_storage_api.create_batch(
                run_id="",
                batch_name="Dispatch macro workbook",
                source_file=FakeUploadFile(),
            ))

        self.assertTrue(result["ok"])
        self.assertEqual(result["batch"]["sourceFileName"], "dispatch-source.xlsm")
        self.assertEqual(
            put_object.call_args.kwargs["content_type"],
            "application/vnd.ms-excel.sheet.macroEnabled.12",
        )
        self.assertTrue(
            put_object.call_args.kwargs["object_key"].endswith("/source/dispatch-source.xlsm")
        )

    def test_checkpoint_merge_keeps_dispatch_items(self) -> None:
        payload = DispatchPackingListCheckpointPayload(
            runId="run-dispatch-1",
            attemptId="attempt-dispatch-1",
            status="running",
            groupResult={"no": "NO-1", "ok": True, "poNumbers": ["PO-1"]},
        )
        checkpoint = merge_checkpoint({}, payload, [])
        self.assertEqual(checkpoint["completedCount"], 1)
        self.assertEqual(checkpoint["items"][0]["no"], "NO-1")
        self.assertEqual(checkpoint["attemptId"], "attempt-dispatch-1")

    def test_batch_payload_reports_dispatch_identity(self) -> None:
        payload = batch_payload({
            "batch_id": "plda-1",
            "automation_id": AUTOMATION_ID,
            "module_id": AUTOMATION_ID,
            "status": "pending",
            "checkpoint_json": "{}",
            "source_file_json": "{}",
            "created_at": datetime(2026, 7, 30, 10, 0, 0),
            "updated_at": datetime(2026, 7, 30, 10, 5, 0),
            "created_at_epoch": int(
                datetime(2026, 7, 30, 2, 0, 0, tzinfo=timezone.utc).timestamp()
            ),
            "updated_at_epoch": int(
                datetime(2026, 7, 30, 2, 5, 0, tzinfo=timezone.utc).timestamp()
            ),
        })
        self.assertEqual(payload["automationId"], AUTOMATION_ID)
        self.assertEqual(payload["moduleId"], AUTOMATION_ID)
        self.assertEqual(payload["createdAt"], "2026-07-30T02:00:00Z")
        self.assertEqual(payload["updatedAtBeijing"], "2026-07-30 10:05:00")

    def test_dispatch_result_counts_use_processed_records(self) -> None:
        counts = checkpoint_counts({
            "result": {
                "totalDispatchCount": 4,
                "completedDispatchCount": 3,
                "failedDispatchCount": 1,
            },
        })
        self.assertEqual(counts, {"total": 4, "completed": 3, "failed": 1, "pending": 0})

    def test_final_result_files_are_attached_to_checkpoint(self) -> None:
        payload = DispatchPackingListCheckpointPayload(
            runId="run-dispatch-2",
            attemptId="attempt-dispatch-2",
            status="success",
            checkpoint={
                "items": [{"no": "INV-1", "status": "success"}],
                "groupResults": [{"no": "INV-1", "ok": True, "found": False}],
            },
            result={"totalDispatchCount": 1, "completedDispatchCount": 1, "failedDispatchCount": 0},
        )
        checkpoint = merge_checkpoint({}, payload, [{
            "id": 101,
            "file_role": "result_excel",
            "bucket": "dispatch-bucket",
            "object_key": "dispatch/result.xlsx",
            "original_filename": "dispatch-result.xlsx",
        }])
        self.assertEqual(checkpoint["storedFiles"][0]["fileRole"], "result_excel")
        self.assertEqual(checkpoint["storedFiles"][0]["downloadPath"], "/api/automation/run-files/101/download")
        self.assertEqual(checkpoint["status"], "success")


if __name__ == "__main__":
    unittest.main()

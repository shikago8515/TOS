from __future__ import annotations

import unittest

from api.packing_list_dispatch_storage_api import router
from modules.packing_list_dispatch_storage_module import (
    AUTOMATION_ID,
    BUCKET_KEY,
    OBJECT_ROOT,
    DispatchPackingListCheckpointPayload,
    batch_payload,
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
        })
        self.assertEqual(payload["automationId"], AUTOMATION_ID)
        self.assertEqual(payload["moduleId"], AUTOMATION_ID)


if __name__ == "__main__":
    unittest.main()

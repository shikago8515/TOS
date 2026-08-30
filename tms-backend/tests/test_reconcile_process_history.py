from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts import reconcile_process_history as reconciliation


def _activity(*files: dict[str, object]) -> dict[str, object]:
    return {
        "activity_row_id": 12,
        "activity_id": "private-request-id",
        "module_id": "excel-jane",
        "files": list(files),
    }


def _file(
    file_id: int,
    *,
    provider: str = "minio",
    object_key: str | None = None,
    availability_status: str = "unknown",
    unavailable_reason: str = "",
) -> dict[str, object]:
    return {
        "file_id": file_id,
        "activity_id": "private-request-id",
        "file_role": "result_file",
        "storage_provider": provider,
        "bucket": "tos-results" if provider != "local-path" else "",
        "object_key": object_key or f"process-results/result-{file_id}.xlsx",
        "file_name": f"result-{file_id}.xlsx",
        "content_type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "availability_status": availability_status,
        "unavailable_reason": unavailable_reason,
    }


class ProcessHistoryReconciliationTests(unittest.TestCase):
    def setUp(self) -> None:
        self._bucket_patcher = patch.object(
            reconciliation.minio_storage,
            "get_minio_bucket",
            return_value="tos-results",
        )
        self._list_patcher = patch.object(
            reconciliation.minio_storage,
            "list_object_names",
            return_value=(),
        )
        self._indexed_keys_patcher = patch.object(
            reconciliation.mysql_store,
            "list_indexed_process_history_object_keys",
            return_value=set(),
        )
        self._bucket_patcher.start()
        self.list_object_names = self._list_patcher.start()
        self.list_indexed_keys = self._indexed_keys_patcher.start()
        self.addCleanup(self._bucket_patcher.stop)
        self.addCleanup(self._list_patcher.stop)
        self.addCleanup(self._indexed_keys_patcher.stop)

    def test_dry_run_plans_statuses_without_writes(self) -> None:
        batch = [_activity(_file(1), _file(2))]
        with (
            patch.object(
                reconciliation.mysql_store,
                "list_process_history_reconciliation_batch",
                side_effect=[batch, []],
            ),
            patch.object(
                reconciliation.minio_storage,
                "object_exists",
                side_effect=[True, False],
            ),
            patch.object(
                reconciliation.mysql_store,
                "apply_process_history_reconciliation_batch",
            ) as apply_batch,
            patch.object(reconciliation.minio_storage, "put_object_file") as put_object,
        ):
            summary = reconciliation.reconcile_process_history(batch_size=20)

        self.assertEqual(summary["mode"], "dry-run")
        self.assertEqual(summary["plannedAvailable"], 1)
        self.assertEqual(summary["plannedMissing"], 1)
        self.assertEqual(summary["updatedRows"], 0)
        self.assertEqual(summary["nextCursor"], 12)
        self.assertNotIn("private-request-id", str(summary))
        apply_batch.assert_not_called()
        put_object.assert_not_called()

    def test_second_dry_run_reports_no_updates_for_converged_statuses(self) -> None:
        batch = [
            _activity(
                _file(1, availability_status="available"),
                _file(
                    2,
                    availability_status="missing",
                    unavailable_reason="object_missing",
                ),
            )
        ]
        with (
            patch.object(
                reconciliation.mysql_store,
                "list_process_history_reconciliation_batch",
                side_effect=[batch, []],
            ),
            patch.object(
                reconciliation.minio_storage,
                "object_exists",
                side_effect=[True, False],
            ),
        ):
            summary = reconciliation.reconcile_process_history(batch_size=20)

        self.assertEqual(summary["plannedAvailable"], 0)
        self.assertEqual(summary["plannedMissing"], 0)
        self.assertEqual(summary["plannedSuperseded"], 0)

    def test_apply_rearchives_only_approved_local_path(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            uploads_root = Path(temp_dir) / "uploads"
            uploads_root.mkdir()
            result_path = uploads_root / "legacy.xlsx"
            result_path.write_bytes(b"xlsx")
            batch = [_activity(_file(9, provider="local-path", object_key=str(result_path)))]
            stored = {
                "bucket": "tos-results",
                "object_key": "process-results/legacy/result.xlsx",
                "file_size": 4,
                "sha256": "a" * 64,
            }
            with (
                patch.object(
                    reconciliation.mysql_store,
                    "list_process_history_reconciliation_batch",
                    side_effect=[batch],
                ),
                patch.object(
                    reconciliation.minio_storage,
                    "get_minio_bucket",
                    return_value="tos-results",
                ),
                patch.object(
                    reconciliation.minio_storage,
                    "put_object_file",
                    return_value=stored,
                ) as put_object,
                patch.object(
                    reconciliation.mysql_store,
                    "apply_process_history_reconciliation_batch",
                    return_value={"files": [{"id": 44}], "updated_count": 1},
                ) as apply_batch,
            ):
                summary = reconciliation.reconcile_process_history(
                    apply=True,
                    batch_size=20,
                    uploads_roots=[uploads_root],
                )

        self.assertEqual(summary["legacyRearchiveCandidates"], 1)
        self.assertEqual(summary["legacyRearchived"], 1)
        put_object.assert_called_once()
        new_file = apply_batch.call_args.kwargs["new_file_records"][0]
        self.assertRegex(new_file["archive_key"], r"^[a-f0-9]{32}$")
        self.assertEqual(new_file["availability_status"], "available")
        self.assertEqual(new_file["reconciliation_expected_latest_file_id"], 9)
        self.assertEqual(new_file["reconciliation_snapshot_file_ids"], [9])
        self.assertNotIn(str(result_path), new_file["object_key"])

    def test_empty_legacy_local_file_is_never_rearchive_candidate(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            uploads_root = Path(temp_dir) / "uploads"
            uploads_root.mkdir()
            result_path = uploads_root / "empty.xlsx"
            result_path.write_bytes(b"")
            batch = [_activity(_file(9, provider="local-path", object_key=str(result_path)))]
            with patch.object(
                reconciliation.mysql_store,
                "list_process_history_reconciliation_batch",
                side_effect=[batch, []],
            ):
                summary = reconciliation.reconcile_process_history(
                    uploads_roots=[uploads_root],
                )

        self.assertEqual(summary["legacyRearchiveCandidates"], 0)
        self.assertEqual(summary["plannedMissing"], 1)

    def test_apply_reports_concurrent_snapshot_conflict_without_claiming_rearchive(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            uploads_root = Path(temp_dir) / "uploads"
            uploads_root.mkdir()
            result_path = uploads_root / "legacy.xlsx"
            result_path.write_bytes(b"xlsx")
            batch = [_activity(_file(9, provider="local-path", object_key=str(result_path)))]
            with (
                patch.object(
                    reconciliation.mysql_store,
                    "list_process_history_reconciliation_batch",
                    return_value=batch,
                ),
                patch.object(
                    reconciliation.minio_storage,
                    "put_object_file",
                    return_value={
                        "bucket": "tos-results",
                        "object_key": "process-results/legacy/result.xlsx",
                        "file_size": 4,
                        "sha256": "a" * 64,
                    },
                ),
                patch.object(
                    reconciliation.mysql_store,
                    "apply_process_history_reconciliation_batch",
                    return_value={
                        "files": [],
                        "updated_count": 0,
                        "conflict_count": 1,
                    },
                ),
            ):
                summary = reconciliation.reconcile_process_history(
                    apply=True,
                    uploads_roots=[uploads_root],
                )

        self.assertEqual(summary["legacyRearchived"], 0)
        self.assertEqual(summary["concurrentConflicts"], 1)

    def test_outside_local_path_is_reported_without_reading_or_uploading(self) -> None:
        with tempfile.TemporaryDirectory() as approved_dir, tempfile.TemporaryDirectory() as outside_dir:
            outside_path = Path(outside_dir) / "private.xlsx"
            outside_path.write_bytes(b"private")
            batch = [_activity(_file(3, provider="local-path", object_key=str(outside_path)))]
            with (
                patch.object(
                    reconciliation.mysql_store,
                    "list_process_history_reconciliation_batch",
                    return_value=batch,
                ),
                patch.object(reconciliation.minio_storage, "put_object_file") as put_object,
            ):
                summary = reconciliation.reconcile_process_history(
                    uploads_roots=[approved_dir],
                )

        self.assertEqual(summary["unsafeLocalPathRecords"], 1)
        self.assertEqual(summary["legacyRearchiveCandidates"], 0)
        self.assertNotIn(str(outside_path), str(summary))
        put_object.assert_not_called()

    def test_storage_outage_skips_entire_batch_and_preserves_cursor(self) -> None:
        batch = [_activity(_file(1))]
        with (
            patch.object(
                reconciliation.mysql_store,
                "list_process_history_reconciliation_batch",
                return_value=batch,
            ),
            patch.object(
                reconciliation.minio_storage,
                "object_exists",
                side_effect=reconciliation.minio_storage.ObjectStorageUnavailableError(
                    "unavailable"
                ),
            ),
            patch.object(
                reconciliation.mysql_store,
                "apply_process_history_reconciliation_batch",
            ) as apply_batch,
        ):
            summary = reconciliation.reconcile_process_history(
                apply=True,
                cursor=8,
            )

        self.assertTrue(summary["stoppedForStorageError"])
        self.assertEqual(summary["storageErrorBatches"], 1)
        self.assertEqual(summary["nextCursor"], 8)
        apply_batch.assert_not_called()

    def test_local_path_resolution_rejects_parent_traversal(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "uploads"
            root.mkdir()
            resolved = reconciliation._resolve_approved_local_file(
                "../outside.xlsx",
                (root.resolve(),),
            )

        self.assertIsNone(resolved)

    def test_orphan_scan_is_paginated_hashed_and_never_deletes(self) -> None:
        indexed_key = "process-results/indexed.xlsx"
        orphan_keys = {
            "process-results/orphan-a.xlsx",
            "process-results/orphan-b.xlsx",
        }
        batch = [_activity(_file(1, object_key=indexed_key))]

        for apply in (False, True):
            with self.subTest(apply=apply):
                self.list_object_names.reset_mock(return_value=True, side_effect=True)
                self.list_object_names.side_effect = [
                    (indexed_key, "process-results/orphan-a.xlsx"),
                    ("process-results/orphan-b.xlsx",),
                ]
                self.list_indexed_keys.reset_mock(return_value=True, side_effect=True)
                self.list_indexed_keys.side_effect = [{indexed_key}, set()]
                with (
                    patch.object(
                        reconciliation.mysql_store,
                        "list_process_history_reconciliation_batch",
                        return_value=batch,
                    ),
                    patch.object(
                        reconciliation.minio_storage,
                        "object_exists",
                        return_value=True,
                    ),
                    patch.object(
                        reconciliation.mysql_store,
                        "apply_process_history_reconciliation_batch",
                        return_value={"files": [], "updated_count": 1},
                    ),
                    patch.object(reconciliation.minio_storage, "delete_object") as delete_one,
                    patch.object(reconciliation.minio_storage, "delete_objects") as delete_many,
                    patch.object(reconciliation, "OBJECT_LIST_PAGE_SIZE", 2),
                ):
                    summary = reconciliation.reconcile_process_history(
                        apply=apply,
                        batch_size=20,
                    )

                self.assertFalse(summary["orphanScanSkipped"])
                self.assertEqual(summary["orphanObjectCount"], 2)
                self.assertEqual(summary["scannedObjectCount"], 3)
                self.assertEqual(summary["objectListPages"], 2)
                self.assertEqual(
                    set(summary["anonymizedOrphanObjectIds"]),
                    {
                        reconciliation._anonymized_object_id(object_key)
                        for object_key in orphan_keys
                    },
                )
                self.assertNotIn("orphan-a.xlsx", str(summary))
                self.assertNotIn("orphan-b.xlsx", str(summary))
                delete_one.assert_not_called()
                delete_many.assert_not_called()
                self.assertEqual(self.list_object_names.call_count, 2)
                self.assertEqual(self.list_indexed_keys.call_count, 2)
                self.assertEqual(self.list_object_names.call_args_list[0].args[0], "tos-results")
                self.assertEqual(
                    self.list_object_names.call_args_list[0].kwargs["prefix"],
                    "process-results/",
                )
                self.assertTrue(
                    self.list_object_names.call_args_list[0].kwargs["recursive"]
                )
                self.assertIsNone(
                    self.list_object_names.call_args_list[0].kwargs["start_after"]
                )
                self.assertEqual(
                    self.list_object_names.call_args_list[1].kwargs["start_after"],
                    "process-results/orphan-a.xlsx",
                )

    def test_orphan_listing_failure_is_explicit_and_does_not_report_partial_count(self) -> None:
        partial_object_key = "process-results/private-orphan.xlsx"
        self.list_object_names.side_effect = [
            (partial_object_key,),
            reconciliation.minio_storage.ObjectStorageUnavailableError("unavailable"),
        ]
        with (
            patch.object(
                reconciliation.mysql_store,
                "list_process_history_reconciliation_batch",
                return_value=[],
            ),
            patch.object(reconciliation, "OBJECT_LIST_PAGE_SIZE", 1),
        ):
            summary = reconciliation.reconcile_process_history()

        self.assertTrue(summary["orphanScanSkipped"])
        self.assertEqual(summary["orphanScanIssue"], "object_listing_unavailable")
        self.assertEqual(summary["objectListingErrors"], 1)
        self.assertIsNone(summary["orphanObjectCount"])
        self.assertEqual(summary["anonymizedOrphanObjectIds"], [])
        self.assertFalse(summary["stoppedForStorageError"])
        self.assertEqual(summary["scannedObjectCount"], 0)
        self.assertEqual(self.list_object_names.call_count, 2)
        self.assertNotIn(partial_object_key, str(summary))

    def test_main_returns_nonzero_when_orphan_scan_failed(self) -> None:
        summary = {
            "stoppedForStorageError": False,
            "objectListingErrors": 1,
        }
        with patch.object(
            reconciliation,
            "reconcile_process_history",
            return_value=summary,
        ), patch("builtins.print"):
            exit_code = reconciliation.main([])

        self.assertEqual(exit_code, 2)

    def test_tenant_filter_skips_global_orphan_scan(self) -> None:
        with patch.object(
            reconciliation.mysql_store,
            "list_process_history_reconciliation_batch",
            return_value=[],
        ):
            summary = reconciliation.reconcile_process_history(tenant_id="tenant-a")

        self.assertTrue(summary["orphanScanSkipped"])
        self.assertEqual(
            summary["orphanScanIssue"],
            "tenant_filter_requires_global_scan",
        )
        self.assertIsNone(summary["orphanObjectCount"])
        self.list_object_names.assert_not_called()

    def test_resume_cursor_skips_global_orphan_scan(self) -> None:
        with patch.object(
            reconciliation.mysql_store,
            "list_process_history_reconciliation_batch",
            return_value=[],
        ):
            summary = reconciliation.reconcile_process_history(cursor=9)

        self.assertTrue(summary["orphanScanSkipped"])
        self.assertEqual(
            summary["orphanScanIssue"],
            "cursor_requires_global_scan",
        )
        self.assertIsNone(summary["orphanObjectCount"])
        self.list_object_names.assert_not_called()


if __name__ == "__main__":
    unittest.main()

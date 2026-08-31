from __future__ import annotations

import io
import unittest
import zipfile
from datetime import datetime, timezone
from unittest.mock import MagicMock, patch

from fastapi import HTTPException

from modules.download_center_service import (
    api,
    archive,
    cleanup_worker,
    repository,
    retention,
    service,
)
from utils import mysql_store
from utils.request_identity import DataScope, LEGACY_LOCAL_DATA_SCOPE


TENANT_SCOPE = DataScope(
    tenant_id="61e7980c-6616-47ec-a8fc-83d44d33ae67",
    user_id="9b37e26f-c98a-4f6e-850a-e2a21078306b",
    username="alice",
    permissions=("tos.portal.use",),
    visibility="tenant",
)


class DownloadCenterServiceTests(unittest.TestCase):
    def test_download_center_tenant_isolation_is_disabled_by_default(self) -> None:
        with patch.dict("os.environ", {}, clear=True):
            effective_scope = api._download_center_scope(TENANT_SCOPE)

        self.assertIs(effective_scope, LEGACY_LOCAL_DATA_SCOPE)

    def test_download_center_tenant_isolation_can_be_enabled_without_code_change(self) -> None:
        with patch.dict(
            "os.environ",
            {api.DOWNLOAD_CENTER_TENANT_ISOLATION_ENV: "true"},
            clear=True,
        ):
            effective_scope = api._download_center_scope(TENANT_SCOPE)

        self.assertIs(effective_scope, TENANT_SCOPE)

    def test_batch_download_post_route_precedes_dynamic_file_route(self) -> None:
        route_entries = [
            (route.path, set(route.methods or set()))
            for route in api.router.routes
        ]
        post_index = route_entries.index((
            "/download-center/files/batch-download",
            {"POST"},
        ))
        dynamic_index = next(
            index
            for index, (path, methods) in enumerate(route_entries)
            if path == "/download-center/files/{file_id}/download" and "GET" in methods
        )

        self.assertLess(post_index, dynamic_index)
        self.assertIn((
            "/download-center/files/batch-download-readiness",
            {"POST"},
        ), route_entries)
        self.assertIn((
            "/download-center/files/{file_id}/download-readiness",
            {"GET"},
        ), route_entries)

    def test_admin_delete_routes_include_single_and_batch_operations(self) -> None:
        route_entries = {
            (route.path, method)
            for route in api.router.routes
            for method in (route.methods or set())
        }

        self.assertIn(("/download-center/activities/batch-delete", "POST"), route_entries)
        self.assertIn(("/download-center/activities/{activity_id}", "DELETE"), route_entries)
        self.assertIn(("/download-center/files/batch-delete", "POST"), route_entries)
        self.assertIn(("/download-center/files/{file_id}", "DELETE"), route_entries)
        self.assertIn(("/download-center/retention/status", "GET"), route_entries)
        self.assertIn(("/download-center/retention/preview", "GET"), route_entries)
        self.assertIn(("/download-center/retention/settings", "PUT"), route_entries)
        self.assertIn(("/download-center/retention/run", "POST"), route_entries)

    def test_batch_download_accepts_json_and_native_form_posts(self) -> None:
        json_request = api._parse_batch_download_request(
            b'{"fileIds":[9,4,9]}',
            "application/json",
        )
        form_request = api._parse_batch_download_request(
            b"fileId=9&fileId=4&fileId=9",
            "application/x-www-form-urlencoded",
        )

        self.assertEqual(json_request.fileIds, [9, 4, 9])
        self.assertEqual(form_request.fileIds, [9, 4, 9])

    @patch("modules.download_center_service.api.get_object_response")
    @patch("modules.download_center_service.api.repository.get_file")
    def test_single_file_download_exposes_content_length(
        self,
        get_file,
        get_object_response,
    ) -> None:
        class FakeObjectResponse:
            def stream(self, _chunk_size: int):
                yield b"content"

            def close(self) -> None:
                pass

        get_file.return_value = {
            "file_name": "result.xlsx",
            "file_size": 7,
            "content_type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "bucket": "tos-results",
            "object_key": "runs/result.xlsx",
        }
        get_object_response.return_value = FakeObjectResponse()

        response = api.download_file(9, LEGACY_LOCAL_DATA_SCOPE)

        self.assertEqual(response.headers["content-length"], "7")

    @patch("modules.download_center_service.api.object_exists", return_value=True)
    @patch("modules.download_center_service.api.repository.get_file")
    def test_single_file_download_readiness_checks_scoped_record_and_object(
        self,
        get_file,
        object_exists_mock,
    ) -> None:
        get_file.return_value = {
            "file_id": 9,
            "bucket": "tos-results",
            "object_key": "runs/result.xlsx",
        }

        payload = api.check_file_download_readiness(9, LEGACY_LOCAL_DATA_SCOPE)

        self.assertEqual(payload, {"ok": True, "fileCount": 1})
        get_file.assert_called_once_with(9, LEGACY_LOCAL_DATA_SCOPE)
        object_exists_mock.assert_called_once_with("tos-results", "runs/result.xlsx")

    @patch("modules.download_center_service.api.object_exists", return_value=False)
    @patch("modules.download_center_service.api.service.get_batch_files")
    def test_batch_download_readiness_reports_missing_object(
        self,
        get_batch_files,
        _object_exists_mock,
    ) -> None:
        get_batch_files.return_value = [{
            "file_id": 9,
            "bucket": "tos-results",
            "object_key": "runs/missing.xlsx",
        }]

        with self.assertRaises(HTTPException) as raised:
            api.check_batch_download_readiness(
                api.BatchDownloadRequest(fileIds=[9]),
                LEGACY_LOCAL_DATA_SCOPE,
            )

        self.assertEqual(raised.exception.status_code, 404)

    def test_build_filters_normalizes_status_and_beijing_date_range(self) -> None:
        filters = service.build_filters(
            module_id=" shipping ",
            person_id=" jessica ",
            status="interrupted",
            date_from="2026-07-29",
            date_to="2026-07-29",
        )

        self.assertEqual(filters.module_id, "shipping")
        self.assertEqual(filters.person_id, "jessica")
        self.assertEqual(filters.status_values, ("interrupted", "canceled", "cancelled"))
        self.assertEqual(filters.created_from, datetime(2026, 7, 28, 16, 0, 0))
        self.assertEqual(filters.created_to, datetime(2026, 7, 29, 16, 0, 0))

    def test_activity_payload_preserves_partial_success_and_counts(self) -> None:
        payload = service.activity_payload(
            {
                "activity_id": "run-1",
                "module_id": "shipping",
                "module_name": "验货报告下载",
                "actor_user_id": "22222222-2222-2222-2222-222222222222",
                "actor_username_snapshot": "alice",
                "activity_type": "automation",
                "activity_name": "自动下载",
                "status": "partial",
                "status_label": "待确认",
                "started_at": datetime(2026, 7, 29, 1, 0, 0),
                "finished_at": datetime(2026, 7, 29, 1, 0, 2),
                "updated_at": datetime(2026, 7, 29, 10, 0, 2),
                "updated_at_epoch": int(
                    datetime(2026, 7, 29, 2, 0, 2, tzinfo=timezone.utc).timestamp()
                ),
                "file_count": 3,
                "downloadable_file_count": 2,
                "total_file_size": 1024,
            }
        )

        self.assertEqual(payload["status"], "partial")
        self.assertEqual(payload["statusLabel"], "部分成功")
        self.assertEqual(payload["ownerUserId"], "22222222-2222-2222-2222-222222222222")
        self.assertEqual(payload["ownerName"], "alice")
        self.assertEqual(payload["durationMs"], 2000)
        self.assertEqual(payload["fileCount"], 3)
        self.assertEqual(payload["downloadableFileCount"], 2)
        self.assertEqual(payload["updatedAt"], "2026-07-29T02:00:02Z")
        self.assertEqual(payload["updatedAtBeijing"], "2026-07-29 10:00:02")

    def test_owner_payload_keeps_legacy_unattributed_records_empty(self) -> None:
        activity = service.activity_payload({"activity_id": "legacy-run"})
        file_record = service.file_payload({"file_id": 1, "activity_id": "legacy-run"})

        self.assertEqual(activity["ownerUserId"], "")
        self.assertEqual(activity["ownerName"], "")
        self.assertEqual(file_record["ownerUserId"], "")
        self.assertEqual(file_record["ownerName"], "")

    def test_mysql_status_label_supports_partial_for_new_records(self) -> None:
        self.assertEqual(mysql_store._activity_status_label("partial"), "部分成功")

    def test_file_payload_exposes_download_center_path_and_screenshot_type(self) -> None:
        created_at_utc = datetime(2026, 7, 30, 2, 34, 45, tzinfo=timezone.utc)
        payload = service.file_payload(
            {
                "file_id": 18,
                "activity_id": "run-18",
                "module_id": "shipping",
                "activity_name": "自动下载",
                "activity_type": "automation",
                "actor_user_id": "33333333-3333-3333-3333-333333333333",
                "actor_username_snapshot": "bob",
                "status": "failed",
                "file_name": "error-shot.PNG",
                "content_type": "image/png",
                "file_size": 120,
                "storage_provider": "minio",
                "bucket": "tos-results",
                "object_key": "shipping/run-18/error-shot.PNG",
                "file_created_at": datetime(2026, 7, 30, 10, 34, 45),
                "file_created_epoch": int(created_at_utc.timestamp()),
            }
        )

        self.assertEqual(payload["fileType"], "图片")
        self.assertEqual(payload["downloadPath"], "/api/download-center/files/18/download")
        self.assertEqual(payload["ownerUserId"], "33333333-3333-3333-3333-333333333333")
        self.assertEqual(payload["ownerName"], "bob")
        self.assertEqual(payload["status"], "failed")
        self.assertEqual(payload["activityStatus"], "failed")
        self.assertEqual(payload["activityStatusLabel"], "失败")
        self.assertEqual(payload["fileStatus"], "success")
        self.assertEqual(payload["fileStatusLabel"], "成功")
        self.assertEqual(payload["createdAt"], "2026-07-30T02:34:45Z")
        self.assertEqual(payload["createdAtBeijing"], "2026-07-30 10:34:45")

    def test_file_where_only_returns_downloadable_objects_and_uses_parameters(self) -> None:
        filters = repository.DownloadCenterFilters(
            keyword="report",
            file_type="PDF",
            status_values=("success", "completed"),
            created_from=datetime(2026, 7, 29, 16, 0, 0),
            created_to=datetime(2026, 7, 30, 16, 0, 0),
        )

        where_clause, params = repository._build_file_where(filters)

        self.assertIn("af.bucket <> ''", where_clause)
        self.assertIn("af.object_key <> ''", where_clause)
        self.assertIn("ar.status IN", where_clause)
        self.assertNotIn("LOWER(ar.status)", where_clause)
        self.assertNotIn("report", where_clause)
        self.assertIn("af.created_at >= FROM_UNIXTIME(%s)", where_clause)
        self.assertIn("af.created_at < FROM_UNIXTIME(%s)", where_clause)
        self.assertEqual(params[:2], ["success", "completed"])
        self.assertEqual(params[-3], "%.pdf")
        self.assertEqual(params[-2:], [1785340800, 1785427200])

    def test_person_filter_is_applied_to_activity_and_file_queries(self) -> None:
        filters = repository.DownloadCenterFilters(person_id="jessica")

        activity_where, activity_params = repository._build_activity_where(filters)
        file_where, file_params = repository._build_file_where(filters)

        self.assertIn("ar.person_id = %s", activity_where)
        self.assertEqual(activity_params, ["jessica"])
        self.assertIn("ar.person_id = %s", file_where)
        self.assertEqual(file_params, ["jessica"])

    def test_module_filter_options_include_every_linked_workspace(self) -> None:
        options = repository._module_filter_options([
            {"value": "shared-module", "label": "共享模块", "workspace_id": "jessica"},
            {"value": "jane-module", "label": "Jane 模块", "workspace_id": "jane"},
            {"value": "shared-module", "label": "共享模块", "workspace_id": "jane"},
            {"value": "shared-module", "label": "共享模块", "workspace_id": "jessica"},
        ])

        self.assertEqual(options, [
            {
                "value": "jane-module",
                "label": "Jane 模块",
                "workspaceIds": ["jane"],
            },
            {
                "value": "shared-module",
                "label": "共享模块",
                "workspaceIds": ["jane", "jessica"],
            },
        ])

    def test_tenant_scope_is_the_first_parameter_for_activity_and_file_queries(self) -> None:
        filters = repository.DownloadCenterFilters(person_id="jessica")

        activity_where, activity_params = repository._build_activity_where(
            filters,
            TENANT_SCOPE,
        )
        file_where, file_params = repository._build_file_where(filters, TENANT_SCOPE)

        self.assertIn("ar.tenant_id = %s", activity_where)
        self.assertIn("ar.tenant_id = %s", file_where)
        self.assertEqual(activity_params, [TENANT_SCOPE.tenant_id, "jessica"])
        self.assertEqual(file_params, [TENANT_SCOPE.tenant_id, "jessica"])

    def test_global_admin_scope_does_not_add_a_tenant_filter(self) -> None:
        admin_scope = DataScope(
            tenant_id=TENANT_SCOPE.tenant_id,
            user_id=TENANT_SCOPE.user_id,
            username="alice",
            permissions=("iam.user.manage",),
            visibility="global",
        )

        scope_sql, params = repository._scope_condition(admin_scope, "ar")

        self.assertEqual(scope_sql, "")
        self.assertEqual(params, [])

    @patch("modules.download_center_service.service.repository.read_summary")
    def test_summary_uses_the_active_view_and_current_filters(self, read_summary) -> None:
        filters = repository.DownloadCenterFilters(
            person_id="jessica",
            status_values=("failed", "error", "dead"),
            file_type="PDF",
        )
        read_summary.return_value = {
            "total_activities": 0,
            "module_count": 0,
            "today_new": 0,
            "downloadable_files": 0,
            "failed_activities": 0,
        }

        summary = service.get_summary(filters, TENANT_SCOPE, view="files")

        call = read_summary.call_args
        self.assertEqual(call.args[:2], (filters, TENANT_SCOPE))
        self.assertEqual(call.kwargs["view"], "files")
        self.assertEqual(summary["downloadableFiles"], 0)

    def test_summary_where_condition_preserves_existing_filters(self) -> None:
        self.assertEqual(
            repository._append_where_condition("WHERE ar.status = %s", "ar.created_at >= %s"),
            "WHERE ar.status = %s AND ar.created_at >= %s",
        )
        self.assertEqual(
            repository._append_where_condition("", "ar.created_at >= %s"),
            "WHERE ar.created_at >= %s",
        )

    @patch("modules.download_center_service.repository.mysql_connection")
    @patch("modules.download_center_service.repository.ensure_schema")
    def test_download_center_list_queries_select_actor_identity(
        self,
        _ensure_schema,
        mysql_connection,
    ) -> None:
        connection = MagicMock()
        cursor = MagicMock()
        mysql_connection.return_value.__enter__.return_value = connection
        connection.cursor.return_value.__enter__.return_value = cursor
        cursor.fetchall.return_value = []
        cursor.fetchone.return_value = None

        repository.list_activities(
            repository.DownloadCenterFilters(),
            TENANT_SCOPE,
            limit=20,
            offset=0,
        )
        activity_list_sql = cursor.execute.call_args.args[0]

        repository.get_activity("run-1", TENANT_SCOPE)
        activity_detail_sql = cursor.execute.call_args.args[0]

        repository.list_files(
            repository.DownloadCenterFilters(),
            TENANT_SCOPE,
            limit=20,
            offset=0,
        )
        file_list_sql = cursor.execute.call_args.args[0]

        for query in (activity_list_sql, activity_detail_sql, file_list_sql):
            self.assertIn("ar.actor_user_id", query)
            self.assertIn("ar.actor_username_snapshot", query)

    @patch("modules.download_center_service.repository.mysql_connection")
    @patch("modules.download_center_service.repository.ensure_schema")
    def test_file_summary_uses_files_as_the_base_for_every_metric(
        self,
        _ensure_schema,
        mysql_connection,
    ) -> None:
        connection = MagicMock()
        cursor = MagicMock()
        mysql_connection.return_value.__enter__.return_value = connection
        connection.cursor.return_value.__enter__.return_value = cursor
        cursor.fetchone.return_value = {
            "total_activities": 0,
            "module_count": 0,
            "today_new": 0,
            "downloadable_files": 0,
            "failed_activities": 0,
        }

        repository.read_summary(
            repository.DownloadCenterFilters(status_values=("failed", "error", "dead")),
            TENANT_SCOPE,
            view="files",
            today_from=datetime(2026, 8, 12),
            today_to=datetime(2026, 8, 13),
        )

        query = cursor.execute.call_args.args[0]
        self.assertEqual(query.count("FROM tos_activity_files af"), 1)
        self.assertNotIn("FROM tos_activity_records ar", query)
        self.assertIn("COUNT(DISTINCT ar.activity_id)", query)
        self.assertIn("af.created_at >= FROM_UNIXTIME(%s)", query)
        self.assertIn("ar.status IN ('failed', 'error', 'dead')", query)
        self.assertIn("SUM(", query)

    @patch("modules.download_center_service.service.repository.list_activities")
    @patch("modules.download_center_service.service.repository.count_activities")
    def test_activity_page_uses_server_side_pagination(
        self,
        count_activities,
        list_activities,
    ) -> None:
        count_activities.return_value = 24
        list_activities.return_value = []
        filters = repository.DownloadCenterFilters()

        payload = service.get_activity_page(
            filters,
            TENANT_SCOPE,
            page=2,
            page_size=10,
        )

        list_activities.assert_called_once_with(
            filters,
            TENANT_SCOPE,
            limit=10,
            offset=10,
        )
        self.assertEqual(payload["pagination"], {"page": 2, "pageSize": 10, "total": 24})

    @patch("modules.download_center_service.service.repository.get_files")
    def test_batch_files_preserve_selection_order_and_reject_missing_files(self, get_files) -> None:
        get_files.return_value = [
            {"file_id": 9, "file_name": "nine.pdf"},
            {"file_id": 4, "file_name": "four.xlsx"},
        ]

        rows = service.get_batch_files([4, 9, 4], TENANT_SCOPE)

        get_files.assert_called_once_with([4, 9], TENANT_SCOPE)
        self.assertEqual([row["file_id"] for row in rows], [4, 9])

        get_files.return_value = [{"file_id": 4, "file_name": "four.xlsx"}]
        with self.assertRaisesRegex(LookupError, "9"):
            service.get_batch_files([4, 9], TENANT_SCOPE)

    @patch("modules.download_center_service.service.repository.get_files")
    def test_batch_files_support_more_than_one_hundred_files(self, get_files) -> None:
        selected_ids = list(range(1, 440))
        get_files.return_value = [
            {"file_id": file_id, "file_name": f"{file_id}.pdf"}
            for file_id in selected_ids
        ]

        rows = service.get_batch_files(selected_ids, TENANT_SCOPE)

        get_files.assert_called_once_with(selected_ids, TENANT_SCOPE)
        self.assertEqual(len(rows), 439)
        self.assertEqual(rows[0]["file_id"], 1)
        self.assertEqual(rows[-1]["file_id"], 439)

    def test_batch_files_reject_more_than_one_thousand_files(self) -> None:
        with self.assertRaisesRegex(ValueError, "1000"):
            service.get_batch_files(list(range(1, 1002)), TENANT_SCOPE)

    @patch("modules.download_center_service.service._wake_cleanup_worker")
    @patch("modules.download_center_service.service.repository.stage_delete_files")
    def test_file_deletion_commits_database_stage_before_waking_worker(
        self,
        stage_delete_files,
        wake_cleanup_worker,
    ) -> None:
        stage_delete_files.return_value = {
            "deletedCount": 2,
            "deletedFileCount": 2,
            "cleanupQueuedCount": 2,
        }

        result = service.delete_file_records([9, 4, 9], TENANT_SCOPE)

        stage_delete_files.assert_called_once_with([9, 4], TENANT_SCOPE)
        wake_cleanup_worker.assert_called_once_with()
        self.assertEqual(result["cleanupQueuedCount"], 2)

    @patch("modules.download_center_service.service._wake_cleanup_worker")
    @patch("modules.download_center_service.service.repository.stage_delete_activities")
    def test_activity_deletion_uses_idempotent_transactional_stage(
        self,
        stage_delete_activities,
        wake_cleanup_worker,
    ) -> None:
        stage_delete_activities.return_value = {
            "deletedCount": 1,
            "deletedActivityCount": 1,
            "deletedFileCount": 3,
            "cleanupQueuedCount": 3,
            "alreadyDeletedCount": 0,
        }

        result = service.delete_activity_records(["run-1", "run-1"], TENANT_SCOPE)

        stage_delete_activities.assert_called_once_with(["run-1"], TENANT_SCOPE)
        wake_cleanup_worker.assert_called_once_with()
        self.assertEqual(result["deletedFileCount"], 3)

    @patch("modules.download_center_service.cleanup_worker.repository.sync_pending_batch_artifact_references")
    @patch("modules.download_center_service.cleanup_worker.repository.complete_cleanup_jobs")
    @patch("modules.download_center_service.cleanup_worker.repository.find_referenced_cleanup_job_ids")
    @patch("modules.download_center_service.cleanup_worker.repository.claim_cleanup_jobs")
    def test_cleanup_worker_batches_object_deletion_and_completes_claim(
        self,
        claim_cleanup_jobs,
        find_referenced_cleanup_job_ids,
        complete_cleanup_jobs,
        sync_pending_batch_artifact_references,
    ) -> None:
        sync_pending_batch_artifact_references.return_value = {
            "syncedBatchCount": 0,
            "hasMore": False,
        }
        claim_cleanup_jobs.return_value = (
            "claim-1",
            [
                {
                    "cleanup_id": 1,
                    "bucket": "tos-results",
                    "object_key": "runs/1.xlsx",
                    "attempt_count": 1,
                },
                {
                    "cleanup_id": 2,
                    "bucket": "tos-results",
                    "object_key": "runs/2.xlsx",
                    "attempt_count": 1,
                },
            ],
        )
        find_referenced_cleanup_job_ids.return_value = set()
        batch_calls: list[list[tuple[str, str]]] = []

        result = cleanup_worker.process_cleanup_batch(
            objects_remover=lambda locations: batch_calls.append(locations) or len(locations),
        )

        self.assertEqual(batch_calls, [[
            ("tos-results", "runs/1.xlsx"),
            ("tos-results", "runs/2.xlsx"),
        ]])
        complete_cleanup_jobs.assert_called_once_with([1, 2], "claim-1")
        self.assertEqual(result["deletedObjectCount"], 2)

    @patch("modules.download_center_service.cleanup_worker.repository.sync_pending_batch_artifact_references")
    @patch("modules.download_center_service.cleanup_worker.repository.fail_cleanup_jobs")
    @patch("modules.download_center_service.cleanup_worker.repository.find_referenced_cleanup_job_ids")
    @patch("modules.download_center_service.cleanup_worker.repository.claim_cleanup_jobs")
    def test_cleanup_worker_retries_failed_batch_with_claim_token(
        self,
        claim_cleanup_jobs,
        find_referenced_cleanup_job_ids,
        fail_cleanup_jobs,
        sync_pending_batch_artifact_references,
    ) -> None:
        sync_pending_batch_artifact_references.return_value = {
            "syncedBatchCount": 0,
            "hasMore": False,
        }
        claim_cleanup_jobs.return_value = (
            "claim-2",
            [{
                "cleanup_id": 7,
                "bucket": "tos-results",
                "object_key": "runs/7.xlsx",
                "attempt_count": 3,
            }],
        )
        find_referenced_cleanup_job_ids.return_value = set()

        result = cleanup_worker.process_cleanup_batch(
            objects_remover=lambda _locations: (_ for _ in ()).throw(RuntimeError("minio down")),
        )

        fail_cleanup_jobs.assert_called_once_with(
            [7],
            "claim-2",
            "minio down",
            retry_delay_seconds=8,
        )
        self.assertEqual(result["failedCount"], 1)

    @patch("modules.download_center_service.cleanup_worker.repository.sync_pending_batch_artifact_references")
    @patch("modules.download_center_service.cleanup_worker.repository.complete_cleanup_jobs")
    @patch("modules.download_center_service.cleanup_worker.repository.find_referenced_cleanup_job_ids")
    @patch("modules.download_center_service.cleanup_worker.repository.claim_cleanup_jobs")
    def test_cleanup_worker_keeps_objects_still_referenced_by_another_record(
        self,
        claim_cleanup_jobs,
        find_referenced_cleanup_job_ids,
        complete_cleanup_jobs,
        sync_pending_batch_artifact_references,
    ) -> None:
        sync_pending_batch_artifact_references.return_value = {
            "syncedBatchCount": 0,
            "hasMore": False,
        }
        claim_cleanup_jobs.return_value = (
            "claim-shared",
            [{
                "cleanup_id": 12,
                "bucket": "tos-results",
                "object_key": "shared/result.xlsx",
                "attempt_count": 1,
            }],
        )
        find_referenced_cleanup_job_ids.return_value = {12}

        result = cleanup_worker.process_cleanup_batch(
            objects_remover=lambda _locations: self.fail("共享对象不应被物理删除"),
        )

        complete_cleanup_jobs.assert_called_once_with([12], "claim-shared")
        self.assertEqual(result["referencedCount"], 1)
        self.assertEqual(result["deletedObjectCount"], 0)

    def test_cleanup_schema_has_durable_queue_and_activity_tombstones(self) -> None:
        schema_text = "\n".join(mysql_store.SCHEMA_DDL)

        self.assertIn("CREATE TABLE IF NOT EXISTS tos_object_cleanup_jobs", schema_text)
        self.assertIn("UNIQUE KEY uq_tos_object_cleanup_key", schema_text)
        self.assertIn("CREATE TABLE IF NOT EXISTS tos_activity_deletion_tombstones", schema_text)
        self.assertIn("KEY idx_tos_activity_files_created (created_at, file_id)", schema_text)
        self.assertIn("CREATE TABLE IF NOT EXISTS tos_download_retention_settings", schema_text)
        self.assertIn("CREATE TABLE IF NOT EXISTS tos_download_retention_runs", schema_text)
        self.assertIn("retention_at DATETIME NULL", schema_text)
        self.assertIn("artifact_refs_synced_at DATETIME NULL", schema_text)

    def test_retention_candidate_statuses_exclude_recoverable_work(self) -> None:
        condition, params = repository._eligible_activity_condition("ar", 60)

        self.assertIn("ar.retention_hold = 0", condition)
        self.assertIn("ar.retention_at", condition)
        self.assertIn("retention_batch.status NOT IN", condition)
        self.assertNotIn("partial", params)
        self.assertNotIn("interrupted", params)
        self.assertIn("success", params)
        self.assertEqual(params.count(60), 3)

    def test_batch_artifact_extraction_deduplicates_nested_json_references(self) -> None:
        references = repository._batch_object_references(
            {
                "bucket": "tos-packing-list-auto-download",
                "source_file_json": '{"objectKey":"source/a.xlsx","fileSize":12}',
                "checkpoint_json": (
                    '{"storedFiles":[{"object_key":"result/a.pdf","file_name":"a.pdf",'
                    '"file_size":34,"content_type":"application/pdf"},'
                    '{"objectKey":"result/a.pdf","fileName":"a.pdf"}]}'
                ),
            },
            [{"result_json": '{"file":{"objectKey":"result/result.json"}}'}],
        )

        self.assertEqual(len(references), 3)
        self.assertEqual(
            {(item["bucket"], item["object_key"]) for item in references},
            {
                ("tos-packing-list-auto-download", "source/a.xlsx"),
                ("tos-packing-list-auto-download", "result/a.pdf"),
                ("tos-packing-list-auto-download", "result/result.json"),
            },
        )
        pdf_reference = next(item for item in references if item["object_key"] == "result/a.pdf")
        self.assertEqual(pdf_reference["file_size"], 34)
        self.assertEqual(pdf_reference["content_type"], "application/pdf")

    def test_artifact_reference_does_not_replace_real_metadata_with_empty_values(self) -> None:
        cursor = MagicMock()

        repository._insert_artifact_reference(
            cursor,
            "run-1",
            {
                "bucket": "tos-inspection-report-auto-download",
                "object_key": "inspection-report-auto-download/run/0902769037.pdf",
                "file_name": "0902769037.pdf",
                "file_role": "inspection_report_pdf",
                "content_type": "",
                "file_size": 0,
                "sha256": "",
            },
        )

        query = cursor.execute.call_args.args[0]
        self.assertIn("file_size = IF(VALUES(file_size) > 0", query)
        self.assertIn("sha256 = IF(VALUES(sha256) <> ''", query)

    @patch("modules.download_center_service.retention.repository.finish_retention_run")
    @patch("modules.download_center_service.retention.repository.create_retention_run", return_value="run-dry")
    @patch("modules.download_center_service.retention.repository.read_retention_preview")
    @patch("modules.download_center_service.retention.repository.refresh_retention_deadlines")
    @patch("modules.download_center_service.retention._sync_pending_artifact_references")
    @patch("modules.download_center_service.retention.repository.retention_scan_lock")
    @patch("modules.download_center_service.retention.get_retention_policy")
    def test_retention_dry_run_never_stages_database_deletion(
        self,
        get_retention_policy,
        retention_scan_lock,
        sync_artifacts,
        _refresh_deadlines,
        read_preview,
        _create_run,
        finish_run,
    ) -> None:
        get_retention_policy.return_value = retention.RetentionPolicy(
            enabled=True,
            retention_days=60,
            scan_interval_seconds=3600,
            batch_size=500,
            dry_run=True,
        )
        retention_scan_lock.return_value.__enter__.return_value = True
        sync_artifacts.return_value = {"syncedBatchCount": 0, "hasMore": False}
        read_preview.return_value = {
            "eligibleActivityCount": 8,
            "eligibleBatchCount": 2,
            "eligibleFileCount": 10,
            "releasableBytes": 2048,
        }

        with patch.object(repository, "stage_expired_activities") as stage_activities:
            result = retention.run_retention_cycle(
                trigger_type="manual",
                triggered_by="alice",
                scope=TENANT_SCOPE,
                force=True,
            )

        stage_activities.assert_not_called()
        finish_run.assert_called_once_with("run-dry", status="dry-run")
        self.assertEqual(result["status"], "dry-run")

    @patch("modules.download_center_service.retention.repository.prune_retention_housekeeping")
    @patch("modules.download_center_service.retention.repository.finish_retention_run")
    @patch("modules.download_center_service.retention.repository.create_retention_run", return_value="run-real")
    @patch("modules.download_center_service.retention.repository.read_retention_preview", return_value={})
    @patch("modules.download_center_service.retention.repository.refresh_retention_deadlines")
    @patch("modules.download_center_service.retention._sync_pending_artifact_references")
    @patch("modules.download_center_service.retention.repository.retention_scan_lock")
    @patch("modules.download_center_service.retention.get_retention_policy")
    @patch("modules.download_center_service.cleanup_worker.wake_cleanup_worker")
    @patch("modules.download_center_service.retention.repository.stage_expired_standalone_batches")
    @patch("modules.download_center_service.retention.repository.stage_expired_activities")
    def test_retention_real_run_stages_until_candidates_are_drained(
        self,
        stage_activities,
        stage_batches,
        wake_cleanup_worker,
        get_retention_policy,
        retention_scan_lock,
        sync_artifacts,
        _refresh_deadlines,
        _read_preview,
        _create_run,
        finish_run,
        _prune_housekeeping,
    ) -> None:
        get_retention_policy.return_value = retention.RetentionPolicy(
            enabled=True,
            retention_days=60,
            scan_interval_seconds=3600,
            batch_size=500,
            dry_run=False,
        )
        retention_scan_lock.return_value.__enter__.return_value = True
        sync_artifacts.return_value = {"syncedBatchCount": 1, "hasMore": False}
        stage_activities.side_effect = [
            {
                "deletedActivityCount": 2,
                "deletedBatchCount": 1,
                "deletedFileCount": 5,
                "cleanupQueuedCount": 5,
            },
            {"deletedActivityCount": 0},
        ]
        stage_batches.side_effect = [
            {
                "deletedBatchCount": 1,
                "deletedFileCount": 1,
                "cleanupQueuedCount": 1,
            },
            {"deletedBatchCount": 0},
        ]

        result = retention.run_retention_cycle(
            trigger_type="schedule",
            triggered_by="system",
            scope=TENANT_SCOPE,
        )

        self.assertEqual(result["deletedActivityCount"], 2)
        self.assertEqual(result["deletedBatchCount"], 2)
        self.assertEqual(result["cleanupQueuedCount"], 6)
        self.assertEqual(stage_activities.call_count, 2)
        wake_cleanup_worker.assert_called_once_with()
        finish_run.assert_called_once()

    def test_deleted_activity_id_cannot_be_written_again(self) -> None:
        cursor = MagicMock()
        cursor.fetchone.return_value = {"activity_id": "deleted-run"}

        with self.assertRaisesRegex(ValueError, "已被管理员删除"):
            mysql_store.assert_activity_not_deleted(cursor, "deleted-run")

        executed_sql = str(cursor.execute.call_args.args[0]).upper()
        self.assertIn("FOR UPDATE", executed_sql)

    def test_batch_archive_sanitizes_and_deduplicates_member_names(self) -> None:
        class FakeObjectResponse:
            def __init__(self, content: bytes) -> None:
                self.content = content
                self.closed = False

            def stream(self, _chunk_size: int):
                yield self.content

            def close(self) -> None:
                self.closed = True

        responses: list[FakeObjectResponse] = []

        def load_object(_bucket: str, object_key: str) -> FakeObjectResponse:
            response = FakeObjectResponse(object_key.encode("utf-8"))
            responses.append(response)
            return response

        archive_file = archive.build_batch_archive(
            [
                {
                    "file_id": 1,
                    "bucket": "tos-results",
                    "object_key": "one",
                    "file_name": "../Report.xlsx",
                },
                {
                    "file_id": 2,
                    "bucket": "tos-results",
                    "object_key": "two",
                    "file_name": "report.XLSX",
                },
            ],
            object_loader=load_object,
        )
        try:
            with zipfile.ZipFile(io.BytesIO(archive_file.read())) as result:
                self.assertEqual(result.namelist(), ["Report.xlsx", "report (2).XLSX"])
                self.assertEqual(result.read("Report.xlsx"), b"one")
                self.assertEqual(result.read("report (2).XLSX"), b"two")
        finally:
            archive_file.close()

        self.assertTrue(all(response.closed for response in responses))


if __name__ == "__main__":
    unittest.main()

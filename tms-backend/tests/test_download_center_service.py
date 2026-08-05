from __future__ import annotations

import io
import unittest
import zipfile
from datetime import datetime, timezone
from unittest.mock import patch

from modules.download_center_service import api, archive, repository, service


class DownloadCenterServiceTests(unittest.TestCase):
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

        response = api.download_file(9)

        self.assertEqual(response.headers["content-length"], "7")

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
                "activity_type": "automation",
                "activity_name": "自动下载",
                "status": "partial",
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
        self.assertEqual(payload["durationMs"], 2000)
        self.assertEqual(payload["fileCount"], 3)
        self.assertEqual(payload["downloadableFileCount"], 2)
        self.assertEqual(payload["updatedAt"], "2026-07-29T02:00:02Z")
        self.assertEqual(payload["updatedAtBeijing"], "2026-07-29 10:00:02")

    def test_file_payload_exposes_download_center_path_and_screenshot_type(self) -> None:
        created_at_utc = datetime(2026, 7, 30, 2, 34, 45, tzinfo=timezone.utc)
        payload = service.file_payload(
            {
                "file_id": 18,
                "activity_id": "run-18",
                "module_id": "shipping",
                "activity_name": "自动下载",
                "activity_type": "automation",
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
        self.assertEqual(payload["status"], "failed")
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
        self.assertIn("LOWER(ar.status) IN", where_clause)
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

        payload = service.get_activity_page(filters, page=2, page_size=10)

        list_activities.assert_called_once_with(filters, limit=10, offset=10)
        self.assertEqual(payload["pagination"], {"page": 2, "pageSize": 10, "total": 24})

    @patch("modules.download_center_service.service.repository.get_files")
    def test_batch_files_preserve_selection_order_and_reject_missing_files(self, get_files) -> None:
        get_files.return_value = [
            {"file_id": 9, "file_name": "nine.pdf"},
            {"file_id": 4, "file_name": "four.xlsx"},
        ]

        rows = service.get_batch_files([4, 9, 4])

        get_files.assert_called_once_with([4, 9])
        self.assertEqual([row["file_id"] for row in rows], [4, 9])

        get_files.return_value = [{"file_id": 4, "file_name": "four.xlsx"}]
        with self.assertRaisesRegex(LookupError, "9"):
            service.get_batch_files([4, 9])

    @patch("modules.download_center_service.service.repository.get_files")
    def test_batch_files_support_more_than_one_hundred_files(self, get_files) -> None:
        selected_ids = list(range(1, 440))
        get_files.return_value = [
            {"file_id": file_id, "file_name": f"{file_id}.pdf"}
            for file_id in selected_ids
        ]

        rows = service.get_batch_files(selected_ids)

        get_files.assert_called_once_with(selected_ids)
        self.assertEqual(len(rows), 439)
        self.assertEqual(rows[0]["file_id"], 1)
        self.assertEqual(rows[-1]["file_id"], 439)

    def test_batch_files_reject_more_than_one_thousand_files(self) -> None:
        with self.assertRaisesRegex(ValueError, "1000"):
            service.get_batch_files(list(range(1, 1002)))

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

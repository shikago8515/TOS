import base64
import unittest
from unittest.mock import patch

from utils.ticket_owner_schedule_auxiliary_files import (
    SCHEDULE_AUXILIARY_FILES_OPTION,
    build_schedule_auxiliary_executor_payload,
    clear_schedule_auxiliary_files,
    preserve_schedule_auxiliary_files,
    public_schedule_auxiliary_files,
    replace_schedule_auxiliary_files,
    store_schedule_auxiliary_files,
)


class _Upload:
    def __init__(self, name: str, content: bytes) -> None:
        self.filename = name
        self.content_type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        self._content = content

    async def read(self, _limit: int) -> bytes:
        return self._content


class _ObjectResponse:
    def __init__(self, content: bytes) -> None:
        self._content = content
        self.closed = False

    def stream(self, _chunk_size: int):
        yield self._content

    def close(self) -> None:
        self.closed = True


class TicketOwnerScheduleAuxiliaryFileTests(unittest.IsolatedAsyncioTestCase):
    async def test_upload_stores_excel_in_ticket_owner_schedule_prefix(self):
        with (
            patch(
                "utils.ticket_owner_schedule_auxiliary_files.get_minio_bucket",
                return_value="tos-ticket-owner-statistics",
            ),
            patch(
                "utils.ticket_owner_schedule_auxiliary_files.put_object_bytes",
                return_value={
                    "bucket": "tos-ticket-owner-statistics",
                    "object_key": "stored-object",
                    "file_size": 5,
                    "sha256": "abc123",
                },
            ) as put_object,
        ):
            file_type, stored = await store_schedule_auxiliary_files(
                "schedule-1",
                "release",
                [_Upload("Release.xlsx", b"excel")],
            )

        self.assertEqual(file_type, "release")
        self.assertEqual(stored[0]["fileName"], "Release.xlsx")
        self.assertNotIn("fileBase64", stored[0])
        object_key = put_object.call_args.kwargs["object_key"]
        self.assertIn("ticket-owner-statistics/", object_key)
        self.assertIn("/schedule-schedule-1/configuration/", object_key)

    async def test_upload_rejects_non_excel_files(self):
        with self.assertRaisesRegex(ValueError, "只支持"):
            await store_schedule_auxiliary_files(
                "schedule-1",
                "release",
                [_Upload("notes.txt", b"not excel")],
            )

    async def test_saved_files_are_publicly_summarized_and_reused_by_executor(self):
        stored_file = {
            "fileName": "Factory Price.xlsx",
            "fileSize": 5,
            "sha256": "abc123",
            "bucket": "tos-ticket-owner-statistics",
            "objectKey": "ticket-owner-statistics/file.xlsx",
            "uploadedAt": "2026-08-10T10:00:00+08:00",
        }
        options = replace_schedule_auxiliary_files({}, "factory-price", [stored_file])
        response = _ObjectResponse(b"excel")
        with patch(
            "utils.ticket_owner_schedule_auxiliary_files.get_object_response",
            return_value=response,
        ):
            payload = build_schedule_auxiliary_executor_payload(options)

        public = public_schedule_auxiliary_files(options)
        self.assertEqual(public["factoryPrice"][0]["fileName"], "Factory Price.xlsx")
        self.assertNotIn("bucket", public["factoryPrice"][0])
        self.assertNotIn("objectKey", public["factoryPrice"][0])
        self.assertEqual(
            base64.b64decode(payload["factoryPriceFiles"][0]["fileBase64"]),
            b"excel",
        )
        self.assertTrue(response.closed)

    async def test_schedule_edits_preserve_files_and_clear_is_explicit(self):
        current_options = {
            SCHEDULE_AUXILIARY_FILES_OPTION: {
                "release": [{"fileName": "Release.xlsx"}],
            },
        }
        preserved = preserve_schedule_auxiliary_files(current_options, {"navigationTimeoutMs": 1})
        self.assertEqual(
            preserved[SCHEDULE_AUXILIARY_FILES_OPTION]["release"][0]["fileName"],
            "Release.xlsx",
        )
        cleared = clear_schedule_auxiliary_files(preserved, "release")
        self.assertNotIn(SCHEDULE_AUXILIARY_FILES_OPTION, cleared)

    async def test_combined_saved_file_size_is_limited_across_both_types(self):
        options = replace_schedule_auxiliary_files(
            {},
            "release",
            [{"fileName": "release.xlsx", "fileSize": 30 * 1024 * 1024}],
        )
        with self.assertRaisesRegex(ValueError, "合计超过 50 MB"):
            replace_schedule_auxiliary_files(
                options,
                "factory-price",
                [{"fileName": "factory.xlsx", "fileSize": 21 * 1024 * 1024}],
            )


if __name__ == "__main__":
    unittest.main()

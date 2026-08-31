from __future__ import annotations

import os
import sys
import unittest


BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

from utils.public_error_utils import (  # noqa: E402
    PROCESSING_ERROR_MESSAGE,
    PublicProcessingError,
    public_error_message,
    public_failure_payload,
    sanitize_public_logs,
    sanitize_public_text,
)


class PublicErrorUtilsTests(unittest.TestCase):
    def test_public_diagnostic_keeps_filename_sheet_and_missing_field(self) -> None:
        internal_path = r"C:\backend-data\uploads\request-1\input.xlsx"
        message = f"{internal_path} / Result Set 缺少必要列：PO Number"

        sanitized = sanitize_public_text(
            message,
            path_aliases=((internal_path, "invoice.xlsx"),),
        )

        self.assertEqual(sanitized, "invoice.xlsx / Result Set 缺少必要列：PO Number")
        self.assertNotIn("backend-data", sanitized)

    def test_traceback_falls_back_and_credentials_are_redacted(self) -> None:
        traceback_text = 'Traceback (most recent call last):\n  File "C:\\srv\\job.py", line 8\nTypeError: boom'
        self.assertEqual(sanitize_public_text(traceback_text), PROCESSING_ERROR_MESSAGE)

        secret_text = sanitize_public_text("连接失败 token=top-secret password=hunter2")
        self.assertNotIn("top-secret", secret_text)
        self.assertNotIn("hunter2", secret_text)
        self.assertIn("[REDACTED]", secret_text)

        url_text = sanitize_public_text("连接 mysql://admin:db-secret@db.internal/tos 失败")
        self.assertEqual(url_text, "连接 mysql://[REDACTED]@db.internal/tos 失败")
        self.assertNotIn("admin", url_text)
        self.assertNotIn("db-secret", url_text)

        header_text = sanitize_public_text(
            "Authorization: Bearer bearer-secret\nCookie: session=abc; csrf=def"
        )
        self.assertNotIn("bearer-secret", header_text)
        self.assertNotIn("session=abc", header_text)
        self.assertNotIn("csrf=def", header_text)
        self.assertEqual(header_text.count("[REDACTED]"), 2)

    def test_unix_path_is_reduced_to_filename_without_damaging_sheet_diagnostic(self) -> None:
        sanitized = sanitize_public_text(
            "读取失败：/srv/tos/uploads/request-1/input.xlsx / Sheet1 缺少字段：Factory"
        )

        self.assertEqual(sanitized, "读取失败：input.xlsx / Sheet1 缺少字段：Factory")
        self.assertNotIn("/srv/tos", sanitized)

    def test_windows_path_without_alias_keeps_filename_and_sheet_diagnostic(self) -> None:
        sanitized = sanitize_public_text(
            r"读取失败：C:\backend-data\uploads\request-1\input.xlsx / Sheet1 缺少字段：Factory"
        )

        self.assertEqual(sanitized, "读取失败：input.xlsx / Sheet1 缺少字段：Factory")
        self.assertNotIn("backend-data", sanitized)

    def test_unc_path_is_reduced_to_filename_without_leaking_server_or_share(self) -> None:
        sanitized = sanitize_public_text(
            r"读取失败：\\fileserver\private\customer\input.xlsx / Sheet1 缺少字段：Factory"
        )

        self.assertEqual(sanitized, "读取失败：input.xlsx / Sheet1 缺少字段：Factory")
        self.assertNotIn("fileserver", sanitized)
        self.assertNotIn("private", sanitized)

    def test_path_with_spaces_keeps_business_context_and_redacts_credentials(self) -> None:
        sanitized = sanitize_public_text(
            r"读取 C:\private folder\customer files\input file.xlsx / Sheet1 失败；"
            "访问 https://example.com/help token=SYNTHETIC_SECRET"
        )

        self.assertIn("input file.xlsx / Sheet1 失败", sanitized)
        self.assertIn("https://example.com/help", sanitized)
        self.assertNotIn("private folder", sanitized)
        self.assertNotIn("customer files", sanitized)
        self.assertNotIn("SYNTHETIC_SECRET", sanitized)

    def test_only_explicit_public_errors_are_exposed(self) -> None:
        unknown = RuntimeError(r"database failed at C:\private\db with token=secret")
        self.assertEqual(public_error_message(unknown), PROCESSING_ERROR_MESSAGE)

        public = PublicProcessingError("result.xlsx / Sheet1 缺少字段：Factory")
        self.assertEqual(
            public_error_message(public),
            "result.xlsx / Sheet1 缺少字段：Factory",
        )

    def test_failure_payload_ignores_unmarked_message_and_logs(self) -> None:
        payload = public_failure_payload(
            {
                "success": False,
                "message": "TypeError: internal",
                "logs": ["Traceback", "secret=abc"],
            }
        )

        self.assertEqual(
            payload,
            {
                "success": False,
                "message": PROCESSING_ERROR_MESSAGE,
                "logs": [PROCESSING_ERROR_MESSAGE],
            },
        )

    def test_empty_success_logs_remain_empty(self) -> None:
        self.assertEqual(sanitize_public_logs([]), [])


if __name__ == "__main__":
    unittest.main()

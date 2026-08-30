from __future__ import annotations

import unittest
import tempfile
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import MagicMock, patch

from utils import minio_storage, mysql_store
from utils.request_identity import DataScope


class _RecordingCursor:
    def __init__(self, fetchone_values: list[object] | None = None) -> None:
        self.executions: list[tuple[str, tuple[object, ...] | None]] = []
        self.fetchone_values = list(fetchone_values or [])
        self.lastrowid = 0
        self.rowcount = 1

    def __enter__(self) -> "_RecordingCursor":
        return self

    def __exit__(self, *_args: object) -> None:
        return None

    def execute(self, query: str, params: tuple[object, ...] | None = None) -> None:
        self.executions.append((query, params))
        if "INSERT INTO tos_activity_files" in query:
            self.lastrowid = 71

    def fetchone(self) -> object:
        return self.fetchone_values.pop(0) if self.fetchone_values else None

    def fetchall(self) -> list[dict[str, object]]:
        return []


class _FakeConnection:
    def __init__(self, cursor: _RecordingCursor) -> None:
        self._cursor = cursor
        self.commit = MagicMock()

    def cursor(self) -> _RecordingCursor:
        return self._cursor


@contextmanager
def _connection_context(connection: _FakeConnection):
    yield connection


class ProcessHistoryStorageTests(unittest.TestCase):
    def test_reconciliation_read_does_not_run_schema_writes(self) -> None:
        cursor = _RecordingCursor()
        connection = _FakeConnection(cursor)
        with (
            patch.object(mysql_store, "ensure_schema") as ensure_schema,
            patch.object(
                mysql_store,
                "mysql_connection",
                return_value=_connection_context(connection),
            ),
        ):
            self.assertEqual(
                mysql_store.list_process_history_reconciliation_batch(),
                [],
            )

        ensure_schema.assert_not_called()

    def test_reconciliation_apply_skips_stale_legacy_snapshot(self) -> None:
        cursor = _RecordingCursor(
            [
                {"activity_id": "req-1"},
                {"file_id": 11},
            ]
        )
        connection = _FakeConnection(cursor)
        new_file_record = {
            "request_id": "req-1",
            "bucket": "tos-results",
            "object_key": "process-results/legacy/result.xlsx",
            "original_filename": "result.xlsx",
            "archive_key": "a" * 32,
            "reconciliation_expected_latest_file_id": 9,
            "reconciliation_snapshot_file_ids": [9],
        }
        with (
            patch.object(mysql_store, "ensure_schema"),
            patch.object(
                mysql_store,
                "mysql_connection",
                return_value=_connection_context(connection),
            ),
        ):
            result = mysql_store.apply_process_history_reconciliation_batch(
                new_file_records=[new_file_record],
                availability_updates=[
                    {"file_id": 9, "status": "superseded", "reason": ""}
                ],
            )

        self.assertEqual(result["files"], [])
        self.assertEqual(result["updated_count"], 0)
        self.assertEqual(result["conflict_count"], 1)
        sql = "\n".join(query for query, _params in cursor.executions)
        self.assertIn("FOR UPDATE", sql)
        self.assertNotIn("INSERT INTO tos_activity_files", sql)
        connection.commit.assert_called_once_with()

    def test_reconciliation_availability_update_uses_snapshot_condition(self) -> None:
        class ConflictCursor(_RecordingCursor):
            def execute(
                self,
                query: str,
                params: tuple[object, ...] | None = None,
            ) -> None:
                super().execute(query, params)
                if "UPDATE tos_activity_files af" in query:
                    self.rowcount = 0

        cursor = ConflictCursor()
        connection = _FakeConnection(cursor)
        with (
            patch.object(mysql_store, "ensure_schema"),
            patch.object(
                mysql_store,
                "mysql_connection",
                return_value=_connection_context(connection),
            ),
        ):
            result = mysql_store.apply_process_history_reconciliation_batch(
                new_file_records=[],
                availability_updates=[
                    {
                        "file_id": 9,
                        "status": "missing",
                        "reason": "object_missing",
                        "expected_status": "unknown",
                        "expected_checked_at": None,
                    }
                ],
            )

        self.assertEqual(result["updated_count"], 0)
        self.assertEqual(result["conflict_count"], 1)
        sql = "\n".join(query for query, _params in cursor.executions)
        self.assertIn("af.availability_status = %s", sql)
        self.assertIn("af.availability_checked_at <=> %s", sql)

    def test_download_missing_update_uses_snapshot_condition(self) -> None:
        cursor = _RecordingCursor()
        connection = _FakeConnection(cursor)
        with (
            patch.object(mysql_store, "ensure_schema"),
            patch.object(
                mysql_store,
                "mysql_connection",
                return_value=_connection_context(connection),
            ),
        ):
            updated = mysql_store.mark_process_history_file_availability_if_unchanged(
                9,
                "missing",
                "object_not_found",
                expected_status="available",
                expected_checked_at="2026-08-30 10:00:00",
            )

        self.assertTrue(updated)
        query, params = cursor.executions[-1]
        self.assertIn("COALESCE(af.availability_status, 'unknown') = %s", query)
        self.assertIn("af.availability_checked_at <=> %s", query)
        self.assertIn("available", params or ())
        self.assertIn("2026-08-30 10:00:00", params or ())

    def test_schema_declares_file_availability_and_archive_key(self) -> None:
        schema_text = "\n".join(mysql_store.SCHEMA_DDL)

        self.assertIn("archive_key CHAR(32) NULL", schema_text)
        self.assertIn("availability_status VARCHAR(16) NOT NULL DEFAULT 'unknown'", schema_text)
        self.assertIn("availability_checked_at DATETIME NULL", schema_text)
        self.assertIn("unavailable_reason VARCHAR(255) NOT NULL DEFAULT ''", schema_text)
        self.assertIn("UNIQUE KEY uq_tos_activity_file_archive", schema_text)

    def test_additive_migration_creates_columns_and_unique_archive_index(self) -> None:
        cursor = _RecordingCursor()

        applied = mysql_store.apply_process_history_file_state_migration(cursor)

        self.assertTrue(applied)
        sql = "\n".join(query for query, _params in cursor.executions)
        self.assertIn("ADD COLUMN `archive_key`", sql)
        self.assertIn("ADD COLUMN `availability_status`", sql)
        self.assertIn("ADD UNIQUE INDEX `uq_tos_activity_file_archive`", sql)
        self.assertIn("INSERT IGNORE INTO tos_schema_migrations", sql)

    def test_downloadable_filter_excludes_known_unavailable_files(self) -> None:
        where_clause, _params = mysql_store._build_process_history_filters(
            downloadable_only=True
        )

        self.assertIn("af_download.availability_status IN ('unknown', 'available')", where_clause)

    def test_history_list_selects_only_latest_usable_result_file(self) -> None:
        cursor = _RecordingCursor()
        connection = _FakeConnection(cursor)
        with (
            patch.object(mysql_store, "ensure_schema"),
            patch.object(
                mysql_store,
                "mysql_connection",
                return_value=_connection_context(connection),
            ),
        ):
            mysql_store.list_process_history_records(limit=10)

        query = cursor.executions[-1][0]
        self.assertIn("SELECT MAX(af_candidate.file_id)", query)
        self.assertIn("af_candidate.availability_status IN ('unknown', 'available')", query)

    def test_combined_upsert_commits_activity_and_file_in_one_transaction(self) -> None:
        file_row = {
            "id": 71,
            "request_id": "req-1",
            "archive_key": "a" * 32,
            "availability_status": "available",
        }
        cursor = _RecordingCursor([None, None, None, file_row])
        connection = _FakeConnection(cursor)
        record = {
            "record_id": "req-1",
            "module_id": "excel-jane",
            "status": "success",
            "output_file": "result.xlsx",
        }
        stored_file = {
            "request_id": "req-1",
            "bucket": "tos-results",
            "object_key": "process-results/excel-jane/req-1/result.xlsx",
            "original_filename": "result.xlsx",
            "archive_key": "a" * 32,
        }

        with (
            patch.object(mysql_store, "ensure_schema"),
            patch.object(mysql_store, "get_tos_module", return_value={}),
            patch.object(
                mysql_store,
                "mysql_connection",
                return_value=_connection_context(connection),
            ),
        ):
            result = mysql_store.upsert_process_history_with_result_file(record, stored_file)

        self.assertEqual(result, file_row)
        connection.commit.assert_called_once_with()
        sql = "\n".join(query for query, _params in cursor.executions)
        self.assertIn("INSERT INTO tos_activity_records", sql)
        self.assertIn("INSERT INTO tos_activity_files", sql)
        self.assertNotIn("'local-path'", sql)
        self.assertIn("file_id = LAST_INSERT_ID(file_id)", sql)
        self.assertIn("sha256 = IF(archive_key IS NULL, VALUES(sha256), sha256)", sql)

    def test_archive_key_rejects_non_deterministic_format(self) -> None:
        with self.assertRaisesRegex(ValueError, "archive_key"):
            mysql_store._normalize_process_history_archive_key("../bad")

    def test_scope_preflight_rejects_tombstone_and_foreign_scope(self) -> None:
        scope = DataScope(
            tenant_id="tenant-a",
            user_id="user-a",
            username="writer-a",
            permissions=(),
            visibility="owner",
        )
        tombstoned_cursor = _RecordingCursor([{"activity_id": "req-deleted"}])
        tombstoned_connection = _FakeConnection(tombstoned_cursor)
        with (
            patch.object(mysql_store, "ensure_schema"),
            patch.object(
                mysql_store,
                "mysql_connection",
                return_value=_connection_context(tombstoned_connection),
            ),
        ):
            with self.assertRaisesRegex(ValueError, "已被管理员删除"):
                mysql_store.assert_process_history_write_scope("req-deleted", scope)

        foreign_cursor = _RecordingCursor(
            [None, {"tenant_id": "tenant-b", "actor_user_id": "user-b"}]
        )
        foreign_connection = _FakeConnection(foreign_cursor)
        with (
            patch.object(mysql_store, "ensure_schema"),
            patch.object(
                mysql_store,
                "mysql_connection",
                return_value=_connection_context(foreign_connection),
            ),
        ):
            with self.assertRaisesRegex(PermissionError, "其他数据范围"):
                mysql_store.assert_process_history_write_scope("req-foreign", scope)

        same_tenant_cursor = _RecordingCursor(
            [
                None,
                {"tenant_id": "tenant-a", "actor_user_id": "frontend-user"},
            ]
        )
        same_tenant_connection = _FakeConnection(same_tenant_cursor)
        with (
            patch.object(mysql_store, "ensure_schema"),
            patch.object(
                mysql_store,
                "mysql_connection",
                return_value=_connection_context(same_tenant_connection),
            ),
        ):
            mysql_store.assert_process_history_write_scope(
                "req-existing-user",
                scope,
                allow_existing_tenant_actor=True,
            )

        cross_tenant_cursor = _RecordingCursor(
            [
                None,
                {"tenant_id": "tenant-b", "actor_user_id": "frontend-user"},
            ]
        )
        cross_tenant_connection = _FakeConnection(cross_tenant_cursor)
        with (
            patch.object(mysql_store, "ensure_schema"),
            patch.object(
                mysql_store,
                "mysql_connection",
                return_value=_connection_context(cross_tenant_connection),
            ),
        ):
            with self.assertRaisesRegex(PermissionError, "其他数据范围"):
                mysql_store.assert_process_history_write_scope(
                    "req-cross-tenant",
                    scope,
                    allow_existing_tenant_actor=True,
                )

    def test_object_exists_distinguishes_missing_from_outage(self) -> None:
        class MissingObjectError(Exception):
            code = "NoSuchKey"

        missing_error = MissingObjectError()
        outage_error = RuntimeError("connection refused")
        client = MagicMock()

        with (
            patch.object(minio_storage, "_local_files_enabled", return_value=False),
            patch.object(minio_storage, "_local_object_path") as local_path,
            patch.object(minio_storage, "_build_minio_client", return_value=client),
        ):
            local_path.return_value.exists.return_value = False
            client.stat_object.side_effect = missing_error
            self.assertFalse(minio_storage.object_exists("bucket", "missing.xlsx"))

            client.stat_object.side_effect = outage_error
            with self.assertRaises(minio_storage.ObjectStorageUnavailableError):
                minio_storage.object_exists("bucket", "unknown.xlsx")

            for error_code in ("NoSuchBucket", "NotFound", "ResourceNotFound"):
                ambiguous_error = RuntimeError("ambiguous storage response")
                ambiguous_error.code = error_code  # type: ignore[attr-defined]
                client.stat_object.side_effect = ambiguous_error
                with self.subTest(error_code=error_code), self.assertRaises(
                    minio_storage.ObjectStorageUnavailableError
                ):
                    minio_storage.object_exists("bucket", "unknown.xlsx")

            generic_404 = RuntimeError("gateway route missing")
            generic_404.response = type("Response", (), {"status_code": 404})()  # type: ignore[attr-defined]
            client.stat_object.side_effect = generic_404
            with self.assertRaises(minio_storage.ObjectStorageUnavailableError):
                minio_storage.object_exists("bucket", "unknown.xlsx")

    def test_get_object_translates_not_found_error(self) -> None:
        class MissingObjectError(Exception):
            code = "NoSuchObject"

        client = MagicMock()
        client.get_object.side_effect = MissingObjectError()
        with (
            patch.object(minio_storage, "_local_files_enabled", return_value=False),
            patch.object(minio_storage, "_local_object_path") as local_path,
            patch.object(minio_storage, "_build_minio_client", return_value=client),
        ):
            local_path.return_value.exists.return_value = False
            with self.assertRaises(minio_storage.ObjectStorageNotFoundError) as context:
                minio_storage.get_object_response("bucket", "missing.xlsx")
        self.assertEqual(context.exception.code, "NoSuchObject")

    def test_list_object_names_supports_cursor_for_local_paging(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            bucket_root = Path(temp_dir) / "object-storage" / "tos-results"
            process_root = bucket_root / "process-results"
            process_root.mkdir(parents=True)
            for filename in ("a.xlsx", "b.xlsx", "c.xlsx"):
                (process_root / filename).write_bytes(filename.encode("utf-8"))
            settings = {
                "storage": {
                    "local_files": {"enabled": True, "root": temp_dir},
                    "minio": {},
                }
            }

            with patch.object(minio_storage, "get_settings", return_value=settings):
                names = minio_storage.list_object_names(
                    "tos-results",
                    prefix="process-results/",
                    limit=1,
                    start_after="process-results/a.xlsx",
                )

        self.assertEqual(names, ("process-results/b.xlsx",))

    def test_local_object_paging_is_sorted_across_unsorted_nested_scan(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            bucket_root = Path(temp_dir) / "object-storage" / "tos-results"
            process_root = bucket_root / "process-results"
            (process_root / "z").mkdir(parents=True)
            (process_root / "a").mkdir(parents=True)
            for relative_name in (
                "z/last.xlsx",
                "a/first.xlsx",
                "middle.xlsx",
                "a/second.xlsx",
            ):
                target = process_root / relative_name
                target.write_bytes(relative_name.encode("utf-8"))
            (process_root / ".partial.part").write_bytes(b"partial")
            settings = {
                "storage": {
                    "local_files": {"enabled": True, "root": temp_dir},
                    "minio": {},
                }
            }

            with patch.object(minio_storage, "get_settings", return_value=settings):
                first_page = minio_storage.list_object_names(
                    "tos-results",
                    prefix="process-results/",
                    limit=2,
                )
                second_page = minio_storage.list_object_names(
                    "tos-results",
                    prefix="process-results/",
                    limit=2,
                    start_after=first_page[-1],
                )

        self.assertEqual(first_page, (
            "process-results/a/first.xlsx",
            "process-results/a/second.xlsx",
        ))
        self.assertEqual(second_page, (
            "process-results/middle.xlsx",
            "process-results/z/last.xlsx",
        ))

    def test_local_object_replacement_is_atomic_on_copy_failure(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            source = Path(temp_dir) / "source.xlsx"
            source.write_bytes(b"new workbook")
            settings = {
                "storage": {
                    "local_files": {"enabled": True, "root": temp_dir},
                    "minio": {},
                }
            }
            with patch.object(minio_storage, "get_settings", return_value=settings):
                target = minio_storage._local_object_path(
                    "tos-results",
                    "process-results/result.xlsx",
                )
                target.parent.mkdir(parents=True)
                target.write_bytes(b"existing workbook")
                with patch.object(
                    minio_storage.shutil,
                    "copyfileobj",
                    side_effect=OSError("disk full"),
                ), self.assertRaises(OSError):
                    minio_storage._put_local_object_file(
                        bucket="tos-results",
                        object_key="process-results/result.xlsx",
                        file_path=source,
                        file_size=source.stat().st_size,
                        file_hash=minio_storage.sha256_file(source),
                    )

                self.assertEqual(target.read_bytes(), b"existing workbook")
                self.assertEqual(list(target.parent.glob(".*.part")), [])

    def test_list_object_names_translates_remote_listing_outage(self) -> None:
        client = MagicMock()
        client.list_objects.side_effect = RuntimeError("connection refused")
        with (
            patch.object(minio_storage, "_local_files_enabled", return_value=False),
            patch.object(minio_storage, "_minio_fallback_to_local_files", return_value=False),
            patch.object(minio_storage, "_build_minio_client", return_value=client),
        ):
            with self.assertRaises(minio_storage.ObjectStorageUnavailableError):
                minio_storage.list_object_names(
                    "tos-results",
                    prefix="process-results/",
                )


if __name__ == "__main__":
    unittest.main()

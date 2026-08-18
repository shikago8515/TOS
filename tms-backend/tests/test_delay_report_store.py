from __future__ import annotations

import unittest
from contextlib import contextmanager
from unittest.mock import patch

from utils import mysql_store
from utils.delay_report_store import (
    DelayReportOptimisticLockError,
    _build_delay_report_filters,
    commit_delay_report_import,
    list_delay_reports,
    save_delay_report_batch,
)


class RecordingCursor:
    def __init__(self, responses: list[object] | None = None) -> None:
        self.responses = list(responses or [])
        self.executions: list[tuple[str, tuple[object, ...]]] = []
        self.rowcount = 1
        self.lastrowid = 21

    def __enter__(self) -> "RecordingCursor":
        return self

    def __exit__(self, *_args: object) -> None:
        return None

    def execute(self, sql: str, params: tuple[object, ...] = ()) -> None:
        self.executions.append((" ".join(sql.split()), tuple(params)))
        if sql.lstrip().upper().startswith("UPDATE") and not self.responses:
            self.rowcount = 0
        else:
            self.rowcount = 1

    def fetchone(self) -> dict[str, object] | None:
        if not self.responses:
            return None
        value = self.responses.pop(0)
        return value if isinstance(value, dict) else None

    def fetchall(self) -> list[dict[str, object]]:
        if not self.responses:
            return []
        value = self.responses.pop(0)
        return value if isinstance(value, list) else []


class RecordingConnection:
    def __init__(self, cursor: RecordingCursor) -> None:
        self._cursor = cursor
        self.commits = 0
        self.rollbacks = 0

    def cursor(self) -> RecordingCursor:
        return self._cursor

    def commit(self) -> None:
        self.commits += 1

    def rollback(self) -> None:
        self.rollbacks += 1


@contextmanager
def connection_context(connection: RecordingConnection):
    yield connection


class DelayReportStoreTests(unittest.TestCase):
    def test_schema_declares_ledger_batch_and_mapping_profile_tables(self) -> None:
        ddl = "\n".join(mysql_store.SCHEMA_DDL)
        self.assertIn("CREATE TABLE IF NOT EXISTS tos_delay_reports", ddl)
        self.assertIn("CREATE TABLE IF NOT EXISTS tos_delay_report_import_batches", ddl)
        self.assertIn("CREATE TABLE IF NOT EXISTS tos_delay_report_mapping_profiles", ddl)
        self.assertIn("idx_tos_delay_reports_po", ddl)
        self.assertIn("idx_tos_delay_reports_new_podd", ddl)

    def test_filter_builder_uses_parameters_for_user_values(self) -> None:
        where_sql, params = _build_delay_report_filters(
            search="0902' OR 1=1 --",
            factory_codes=["1L8006"],
            po_numbers=["0902600538"],
            new_podd_from="2026-07-01",
            new_podd_to="2026-07-31",
            t2_names=["Supplier A"],
            supplier_confirmed=["Yes"],
        )

        self.assertNotIn("0902' OR 1=1", where_sql)
        self.assertIn("d.factory_code IN (%s)", where_sql)
        self.assertIn("d.new_podd BETWEEN %s AND %s", where_sql)
        self.assertEqual(params[0], "%0902' or 1=1 --%")

    def test_list_returns_paginated_rows(self) -> None:
        cursor = RecordingCursor(
            responses=[
                {"total": 1},
                [{"id": 7, "po_number": "000123", "row_version": 1}],
            ]
        )
        connection = RecordingConnection(cursor)
        with (
            patch("utils.delay_report_store.ensure_schema"),
            patch("utils.delay_report_store.mysql_connection", return_value=connection_context(connection)),
        ):
            result = list_delay_reports(page=2, page_size=25, search="000123")

        self.assertEqual(result["total"], 1)
        self.assertEqual(result["items"][0]["po_number"], "000123")
        self.assertEqual(cursor.executions[-1][1][-2:], (25, 25))

    def test_batch_rolls_back_when_optimistic_update_misses(self) -> None:
        cursor = RecordingCursor()
        connection = RecordingConnection(cursor)
        request = {
            "creates": [],
            "updates": [
                {
                    "id": 7,
                    "expected_row_version": 3,
                    "values": {"po_number": "000123"},
                }
            ],
            "deletes": [],
        }
        with (
            patch("utils.delay_report_store.ensure_schema"),
            patch("utils.delay_report_store.mysql_connection", return_value=connection_context(connection)),
            self.assertRaises(DelayReportOptimisticLockError),
        ):
            save_delay_report_batch(request, actor="tester")

        self.assertEqual(connection.commits, 0)
        self.assertEqual(connection.rollbacks, 1)

    def test_import_rejects_unapproved_dynamic_match_field_before_sql(self) -> None:
        with self.assertRaisesRegex(ValueError, "匹配字段"):
            commit_delay_report_import(
                rows=[{"po_number": "000123"}],
                duplicate_mode="update",
                match_fields=["po_number; DROP TABLE tos_delay_reports"],
                import_metadata={
                    "batch_id": "batch-1",
                    "source_file_name": "source.xlsx",
                    "source_file_sha256": "a" * 64,
                    "sheet_name": "Delay",
                    "header_row": 1,
                    "mapping": {"po_number": 1},
                },
                actor="tester",
            )

    def test_append_import_commits_batch_and_rows_together(self) -> None:
        cursor = RecordingCursor()
        connection = RecordingConnection(cursor)
        with (
            patch("utils.delay_report_store.ensure_schema"),
            patch("utils.delay_report_store.mysql_connection", return_value=connection_context(connection)),
        ):
            result = commit_delay_report_import(
                rows=[{"po_number": "000123"}, {"po_number": "000124"}],
                duplicate_mode="append",
                match_fields=[],
                import_metadata={
                    "batch_id": "batch-1",
                    "source_file_name": "source.xlsx",
                    "source_file_sha256": "a" * 64,
                    "sheet_name": "Delay",
                    "header_row": 1,
                    "mapping": {"po_number": 1},
                },
                actor="tester",
            )

        self.assertEqual(result, {"batch_id": "batch-1", "created": 2, "updated": 0, "skipped": 0})
        self.assertEqual(connection.commits, 1)
        self.assertEqual(connection.rollbacks, 0)
        sql_text = "\n".join(sql for sql, _params in cursor.executions)
        self.assertIn("INSERT INTO tos_delay_report_import_batches", sql_text)
        self.assertEqual(sql_text.count("INSERT INTO tos_delay_reports"), 2)


if __name__ == "__main__":
    unittest.main()

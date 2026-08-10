from __future__ import annotations

import unittest
from contextlib import contextmanager
from decimal import Decimal
from typing import Any, Iterator
from unittest.mock import patch

from utils import mysql_store


class RecordingCursor:
    def __init__(
        self,
        *,
        fetchone_results: list[dict[str, Any] | None] | None = None,
        fetchall_results: list[list[dict[str, Any]]] | None = None,
    ) -> None:
        self.executions: list[tuple[str, tuple[Any, ...] | None]] = []
        self.executemany_calls: list[tuple[str, list[tuple[Any, ...]]]] = []
        self.rowcount = 0
        self._fetchone_results = list(fetchone_results or [])
        self._fetchall_results = list(fetchall_results or [])

    def __enter__(self) -> "RecordingCursor":
        return self

    def __exit__(self, exc_type: Any, exc: Any, traceback: Any) -> None:
        return None

    def execute(self, sql: str, params: tuple[Any, ...] | None = None) -> None:
        self.executions.append((sql, params))

    def executemany(self, sql: str, params: list[tuple[Any, ...]]) -> None:
        self.executemany_calls.append((sql, params))

    def fetchone(self) -> dict[str, Any] | None:
        if not self._fetchone_results:
            return None
        return self._fetchone_results.pop(0)

    def fetchall(self) -> list[dict[str, Any]]:
        if not self._fetchall_results:
            return []
        return self._fetchall_results.pop(0)


class RecordingConnection:
    def __init__(self, cursor: RecordingCursor | None = None) -> None:
        self.cursor_instance = cursor or RecordingCursor()
        self.commit_count = 0
        self.rollback_count = 0

    def cursor(self) -> RecordingCursor:
        return self.cursor_instance

    def commit(self) -> None:
        self.commit_count += 1

    def rollback(self) -> None:
        self.rollback_count += 1


class OcStoreContractTests(unittest.TestCase):
    def test_schema_contains_oc_tables_and_business_unique_keys(self) -> None:
        ddl = "\n".join(mysql_store.SCHEMA_DDL)

        self.assertIn("CREATE TABLE IF NOT EXISTS tos_oc_all_styles", ddl)
        self.assertIn("uq_tos_oc_all_styles_business_v2", ddl)
        self.assertIn("fc_month_key", ddl)
        self.assertIn("CREATE TABLE IF NOT EXISTS tos_oc_factory_capacity", ddl)
        self.assertIn("uq_tos_oc_factory_capacity_business", ddl)
        self.assertIn("CREATE TABLE IF NOT EXISTS tos_oc_import_batches", ddl)
        self.assertIn("CREATE TABLE IF NOT EXISTS tos_oc_release_orders", ddl)
        self.assertIn("CREATE TABLE IF NOT EXISTS tos_oc_order_status_overrides", ddl)
        self.assertIn("uq_tos_oc_status_override_business", ddl)
        self.assertIn("CREATE TABLE IF NOT EXISTS tos_oc_factories", ddl)
        self.assertIn("is_active TINYINT(1) NOT NULL DEFAULT 1", ddl)
        self.assertIn("created_by VARCHAR(128) NOT NULL DEFAULT ''", ddl)
        self.assertIn("updated_by VARCHAR(128) NOT NULL DEFAULT ''", ddl)
        self.assertIn("CREATE TABLE IF NOT EXISTS tos_oc_data_revision", ddl)

    def test_all_styles_filters_use_parameters_for_user_values(self) -> None:
        from utils.oc_store import _build_all_styles_filters

        where_sql, params = _build_all_styles_filters(
            pack="SS26",
            factory_code="F001",
            month="2026-09",
            search="W-001",
        )

        self.assertIn("pack = %s", where_sql)
        self.assertIn("factory_code = %s", where_sql)
        self.assertIn("fc_month = %s", where_sql)
        self.assertNotIn("W-001", where_sql)
        self.assertEqual(params, ("SS26", "F001", "2026-09", "%W-001%", "%W-001%"))

    def test_factory_list_search_is_case_insensitive_and_parameterized(self) -> None:
        from utils.oc_store import _build_factory_filters

        where_sql, params = _build_factory_filters(search="DdS")

        self.assertIn("LOWER(f.factory_code) LIKE %s", where_sql)
        self.assertIn("LOWER(f.factory_name) LIKE %s", where_sql)
        self.assertIn("f.is_active = 1", where_sql)
        self.assertNotIn("dds", where_sql.lower())
        self.assertEqual(params, ("%dds%", "%dds%"))

    def test_all_styles_list_uses_current_factory_name_and_retains_snapshot(self) -> None:
        from utils import oc_store

        cursor = RecordingCursor(
            fetchone_results=[{"total": 1}],
            fetchall_results=[[{"factory_name": "DDSLT", "factory_name_snapshot": "Old Name"}]],
        )
        connection = RecordingConnection(cursor)

        @contextmanager
        def connection_context() -> Iterator[RecordingConnection]:
            yield connection

        with patch.object(oc_store, "ensure_schema"), patch.object(
            oc_store,
            "mysql_connection",
            side_effect=connection_context,
        ):
            result = oc_store.list_all_styles(page=1, page_size=50)

        list_sql = connection.cursor_instance.executions[1][0]
        self.assertIn("COALESCE(f.factory_name, a.factory_name) AS factory_name", list_sql)
        self.assertIn("a.factory_name AS factory_name_snapshot", list_sql)
        self.assertEqual(result["items"][0]["factory_name"], "DDSLT")

    def test_create_factory_updates_audit_and_revision_in_one_commit(self) -> None:
        from utils import oc_store

        expected = {
            "factory_code": "1L8006",
            "factory_name": "DDSLT",
            "is_active": 1,
            "created_by": "Sophia",
            "updated_by": "Sophia",
        }
        connection = RecordingConnection(RecordingCursor(fetchone_results=[expected]))

        @contextmanager
        def connection_context() -> Iterator[RecordingConnection]:
            yield connection

        with patch.object(oc_store, "ensure_schema"), patch.object(
            oc_store,
            "mysql_connection",
            side_effect=connection_context,
        ):
            result = oc_store.create_oc_factory(
                {"factory_code": "1l8006", "factory_name": "DDSLT"},
                "Sophia",
            )

        executions = connection.cursor_instance.executions
        self.assertIn("created_by, updated_by", executions[0][0])
        self.assertEqual(executions[0][1], ("1L8006", "DDSLT", "Sophia", "Sophia"))
        revision_updates = [
            sql for sql, _params in executions if "UPDATE tos_oc_data_revision" in sql
        ]
        self.assertEqual(len(revision_updates), 1)
        self.assertEqual(connection.commit_count, 1)
        self.assertEqual(result, expected)

    def test_update_factory_name_updates_audit_and_revision_in_one_commit(self) -> None:
        from utils import oc_store

        expected = {"factory_code": "1L8006", "factory_name": "DDSLT New", "is_active": 1}
        connection = RecordingConnection(RecordingCursor(fetchone_results=[expected]))

        @contextmanager
        def connection_context() -> Iterator[RecordingConnection]:
            yield connection

        with patch.object(oc_store, "ensure_schema"), patch.object(
            oc_store,
            "mysql_connection",
            side_effect=connection_context,
        ):
            result = oc_store.update_oc_factory("1l8006", "DDSLT New", "Sophia")

        executions = connection.cursor_instance.executions
        self.assertIn("factory_name = %s, updated_by = %s", executions[0][0])
        self.assertEqual(executions[0][1], ("DDSLT New", "Sophia", "1L8006"))
        revision_updates = [
            sql for sql, _params in executions if "UPDATE tos_oc_data_revision" in sql
        ]
        self.assertEqual(len(revision_updates), 1)
        self.assertEqual(connection.commit_count, 1)
        self.assertEqual(result, expected)

    def test_soft_disable_changes_status_and_audit_without_renaming_factory(self) -> None:
        from utils import oc_store

        expected = {"factory_code": "1L8006", "factory_name": "DDSLT", "is_active": 0}
        connection = RecordingConnection(RecordingCursor(fetchone_results=[expected]))

        @contextmanager
        def connection_context() -> Iterator[RecordingConnection]:
            yield connection

        with patch.object(oc_store, "ensure_schema"), patch.object(
            oc_store,
            "mysql_connection",
            side_effect=connection_context,
        ):
            result = oc_store.set_oc_factory_active("1l8006", False, "Sophia")

        executions = connection.cursor_instance.executions
        update_sql = executions[0][0]
        self.assertIn("is_active = %s, updated_by = %s", update_sql)
        self.assertNotIn("factory_name =", update_sql)
        self.assertEqual(executions[0][1], (False, "Sophia", "1L8006"))
        revision_updates = [
            sql for sql, _params in executions if "UPDATE tos_oc_data_revision" in sql
        ]
        self.assertEqual(len(revision_updates), 1)
        self.assertEqual(connection.commit_count, 1)
        self.assertEqual(result, expected)

    def test_master_filter_options_exclude_disabled_factories_and_are_structured(self) -> None:
        from utils import oc_store

        cursor = RecordingCursor(
            fetchall_results=[
                [{"factory_code": "1L8006", "factory_name": "DDSLT"}],
                [{"value": "Spring"}],
                [{"value": "SS26"}],
                [{"value": "2026-09"}],
                [{"value": "Amy"}],
            ]
        )
        connection = RecordingConnection(cursor)

        @contextmanager
        def connection_context() -> Iterator[RecordingConnection]:
            yield connection

        with patch.object(oc_store, "ensure_schema"), patch.object(
            oc_store,
            "mysql_connection",
            side_effect=connection_context,
        ):
            result = oc_store.get_oc_master_filter_options()

        combined_sql = "\n".join(sql for sql, _params in cursor.executions)
        self.assertGreaterEqual(combined_sql.count("is_active = 1"), 5)
        self.assertEqual(
            result,
            {
                "factories": [{"factory_code": "1L8006", "factory_name": "DDSLT"}],
                "seasons": ["Spring"],
                "packs": ["SS26"],
                "months": ["2026-09"],
                "merchs": ["Amy"],
            },
        )

    def test_release_import_replaces_active_snapshot_in_one_commit(self) -> None:
        from utils import oc_store

        connection = RecordingConnection()

        @contextmanager
        def connection_context() -> Iterator[RecordingConnection]:
            yield connection

        rows = [
            {
                "working_number": "W-001",
                "order_quantity": Decimal("12500"),
                "podd": "2026-09-15",
                "source_row_number": 2,
            }
        ]
        with patch.object(oc_store, "ensure_schema"), patch.object(
            oc_store,
            "mysql_connection",
            side_effect=connection_context,
        ):
            result = oc_store.replace_release_orders(
                batch_id="batch-1",
                source_file_name="release.xlsx",
                source_file_sha256="a" * 64,
                rows=rows,
                imported_by="tester",
            )

        combined_sql = "\n".join(sql for sql, _params in connection.cursor_instance.executions)
        self.assertIn("UPDATE tos_oc_import_batches", combined_sql)
        self.assertIn("INSERT INTO tos_oc_import_batches", combined_sql)
        self.assertEqual(len(connection.cursor_instance.executemany_calls), 1)
        self.assertEqual(connection.commit_count, 1)
        self.assertEqual(connection.rollback_count, 0)
        self.assertEqual(result, {"batch_id": "batch-1", "imported_count": 1, "duplicate": False})

    def test_unchanged_all_style_update_still_returns_existing_record(self) -> None:
        from utils import oc_store

        connection = RecordingConnection()

        @contextmanager
        def connection_context() -> Iterator[RecordingConnection]:
            yield connection

        expected = {"id": 7, "working_number": "W-001"}
        payload = {
            "pack": "SS26",
            "season": "Spring",
            "working_number": "W-001",
            "factory_code": "F001",
            "factory_name": "Factory One",
            "merch": "Amy",
            "fc_month": "2026-09",
            "fc_quantity": Decimal("125000"),
        }
        with patch.object(oc_store, "ensure_schema"), patch.object(
            oc_store,
            "mysql_connection",
            side_effect=connection_context,
        ), patch.object(oc_store, "_select_all_style_by_id", return_value=expected):
            result = oc_store.update_all_style(7, payload, "tester")

        self.assertEqual(result, expected)
        self.assertEqual(connection.commit_count, 1)

    def test_unchanged_factory_capacity_update_still_returns_existing_record(self) -> None:
        from utils import oc_store

        connection = RecordingConnection()

        @contextmanager
        def connection_context() -> Iterator[RecordingConnection]:
            yield connection

        expected = {"id": 9, "factory_code": "F001"}
        payload = {
            "factory_code": "F001",
            "factory_name": "Factory One",
            "capacity_month": "2026-09",
            "capacity_value": Decimal("250000"),
        }
        with patch.object(oc_store, "ensure_schema"), patch.object(
            oc_store,
            "mysql_connection",
            side_effect=connection_context,
        ), patch.object(oc_store, "_select_capacity_by_id", return_value=expected):
            result = oc_store.update_factory_capacity(9, payload, "tester")

        self.assertEqual(result, expected)
        self.assertEqual(connection.commit_count, 1)


if __name__ == "__main__":
    unittest.main()

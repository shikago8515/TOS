from __future__ import annotations

import unittest
from contextlib import contextmanager
from decimal import Decimal
from typing import Any, Iterator
from unittest.mock import patch

from utils import mysql_store


class RecordingCursor:
    def __init__(self) -> None:
        self.executions: list[tuple[str, tuple[Any, ...] | None]] = []
        self.executemany_calls: list[tuple[str, list[tuple[Any, ...]]]] = []
        self.rowcount = 0

    def __enter__(self) -> "RecordingCursor":
        return self

    def __exit__(self, exc_type: Any, exc: Any, traceback: Any) -> None:
        return None

    def execute(self, sql: str, params: tuple[Any, ...] | None = None) -> None:
        self.executions.append((sql, params))

    def executemany(self, sql: str, params: list[tuple[Any, ...]]) -> None:
        self.executemany_calls.append((sql, params))


class RecordingConnection:
    def __init__(self) -> None:
        self.cursor_instance = RecordingCursor()
        self.commit_count = 0
        self.rollback_count = 0

    def cursor(self) -> RecordingCursor:
        return self.cursor_instance

    def commit(self) -> None:
        self.commit_count += 1

    def rollback(self) -> None:
        self.rollback_count += 1


class SummaryCursor(RecordingCursor):
    def fetchone(self) -> dict[str, Any]:
        return {"total": 1}

    def fetchall(self) -> list[dict[str, Any]]:
        return [
            {
                "pack": "PACK A",
                "season": "SS27",
                "working_number": "W-001",
                "factory_code": "1L8006",
                "factory_name": "DDSLT",
                "merch": "Maggie",
                "fc_month": None,
                "fc_quantity": Decimal("205000"),
                "source_count": 2,
            }
        ]


class SummaryConnection(RecordingConnection):
    def __init__(self) -> None:
        super().__init__()
        self.cursor_instance = SummaryCursor()


class FactoryDeleteCursor(RecordingCursor):
    def __init__(self, *, all_styles_count: int = 0, capacity_count: int = 0) -> None:
        super().__init__()
        self.usage = {
            "all_styles_count": all_styles_count,
            "capacity_count": capacity_count,
        }

    def execute(self, sql: str, params: tuple[Any, ...] | None = None) -> None:
        super().execute(sql, params)
        if "DELETE FROM tos_oc_factory_directory" in sql:
            self.rowcount = 1

    def fetchone(self) -> dict[str, Any]:
        return self.usage


class FactoryDeleteConnection(RecordingConnection):
    def __init__(self, *, all_styles_count: int = 0, capacity_count: int = 0) -> None:
        super().__init__()
        self.cursor_instance = FactoryDeleteCursor(
            all_styles_count=all_styles_count,
            capacity_count=capacity_count,
        )


class OcStoreContractTests(unittest.TestCase):
    def test_schema_contains_oc_tables_and_business_unique_keys(self) -> None:
        ddl = "\n".join(mysql_store.SCHEMA_DDL)

        self.assertIn("CREATE TABLE IF NOT EXISTS tos_oc_all_styles", ddl)
        self.assertIn("CREATE TABLE IF NOT EXISTS tos_oc_factory_directory", ddl)
        self.assertIn("CREATE TABLE IF NOT EXISTS tos_schema_migrations", ddl)
        self.assertIn("fc_month CHAR(7) NULL", ddl)
        self.assertIn("fc_quantity DECIMAL(18, 2) NULL", ddl)
        self.assertIn("uq_tos_oc_all_styles_business", ddl)
        self.assertIn("CREATE TABLE IF NOT EXISTS tos_oc_factory_capacity", ddl)
        self.assertIn("uq_tos_oc_factory_capacity_business", ddl)
        self.assertIn("CREATE TABLE IF NOT EXISTS tos_oc_import_batches", ddl)
        self.assertIn("CREATE TABLE IF NOT EXISTS tos_oc_release_orders", ddl)
        self.assertIn("CREATE TABLE IF NOT EXISTS tos_oc_order_status_overrides", ddl)
        self.assertIn("uq_tos_oc_status_override_business", ddl)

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
        self.assertIn("LOWER(working_number) LIKE %s", where_sql)
        self.assertIn("LOWER(factory_code) LIKE %s", where_sql)
        self.assertEqual(
            params,
            ("SS26", "F001", "2026-09", *("%w-001%",) * 6),
        )

    def test_all_styles_filters_accept_multiple_existing_values(self) -> None:
        from utils.oc_store import _build_all_styles_filters

        where_sql, params = _build_all_styles_filters(
            pack=["PACK A", "PACK B"],
            factory_code=["1l8006", "3lp001"],
            month=["2026-09", "2026-10"],
        )

        self.assertIn("pack IN (%s, %s)", where_sql)
        self.assertIn("factory_code IN (%s, %s)", where_sql)
        self.assertIn("fc_month IN (%s, %s)", where_sql)
        self.assertEqual(
            params,
            ("PACK A", "PACK B", "1L8006", "3LP001", "2026-09", "2026-10"),
        )

    def test_summary_dimensions_only_accept_known_columns(self) -> None:
        from utils.oc_store import normalize_all_style_summary_dimensions

        dimensions = normalize_all_style_summary_dimensions(
            ["pack", "factory_code", "fc_month", "pack", "DROP TABLE tos_oc_all_styles"],
        )

        self.assertEqual(dimensions, ("pack", "factory_code", "fc_month"))

    def test_all_styles_summary_groups_before_pagination_and_sums_hidden_months(self) -> None:
        from utils import oc_store

        connection = SummaryConnection()

        @contextmanager
        def connection_context() -> Iterator[SummaryConnection]:
            yield connection

        with patch.object(oc_store, "ensure_schema"), patch.object(
            oc_store,
            "mysql_connection",
            side_effect=connection_context,
        ):
            result = oc_store.list_all_styles_summary(
                page=1,
                page_size=50,
                group_by=["pack", "season", "working_number", "factory_code", "factory_name", "merch"],
            )

        sql_statements = [" ".join(sql.split()) for sql, _params in connection.cursor_instance.executions]
        self.assertIn("SUM(fc_quantity)", sql_statements[1])
        self.assertIn(
            "GROUP BY pack, season, working_number, factory_code, factory_name, merch",
            sql_statements[1],
        )
        self.assertNotIn("GROUP BY fc_month", sql_statements[1])
        self.assertEqual(connection.cursor_instance.executions[1][1], (50, 0))
        self.assertEqual(result["items"][0]["fc_quantity"], Decimal("205000"))
        self.assertEqual(result["items"][0]["source_count"], 2)

    def test_factory_directory_batch_is_persistent_transactional_and_generic(self) -> None:
        from utils import oc_store

        connection = RecordingConnection()

        @contextmanager
        def connection_context() -> Iterator[RecordingConnection]:
            yield connection

        with patch.object(oc_store, "ensure_schema"), patch.object(
            oc_store,
            "mysql_connection",
            side_effect=connection_context,
        ):
            result = oc_store.save_factory_directory_batch(
                [
                    {"factory_code": "4lp009", "factory_name": "Factory A"},
                    {"factory_code": "4LP009", "factory_name": "Factory A Updated"},
                    {"factory_code": "5LP010", "factory_name": "Factory B"},
                ],
                "tester",
            )

        self.assertEqual(connection.commit_count, 1)
        self.assertEqual(connection.rollback_count, 0)
        self.assertEqual(len(connection.cursor_instance.executemany_calls), 1)
        _sql, params = connection.cursor_instance.executemany_calls[0]
        self.assertEqual(
            params,
            [
                ("4LP009", "Factory A Updated", "tester", "tester"),
                ("5LP010", "Factory B", "tester", "tester"),
            ],
        )
        combined_sql = "\n".join(sql for sql, _params in connection.cursor_instance.executions)
        self.assertIn("UPDATE tos_oc_all_styles", combined_sql)
        self.assertIn("UPDATE tos_oc_factory_capacity", combined_sql)
        self.assertEqual(result["saved_count"], 2)

    def test_unused_factory_directory_record_can_be_deleted(self) -> None:
        from utils import oc_store

        connection = FactoryDeleteConnection()

        @contextmanager
        def connection_context() -> Iterator[FactoryDeleteConnection]:
            yield connection

        with patch.object(oc_store, "ensure_schema"), patch.object(
            oc_store,
            "mysql_connection",
            side_effect=connection_context,
        ):
            result = oc_store.delete_factory_directory("4lp009")

        combined_sql = "\n".join(sql for sql, _params in connection.cursor_instance.executions)
        self.assertIn("DELETE FROM tos_oc_factory_directory", combined_sql)
        self.assertEqual(connection.commit_count, 1)
        self.assertTrue(result["deleted"])
        self.assertEqual(result["factory_code"], "4LP009")

    def test_referenced_factory_directory_record_is_preserved(self) -> None:
        from utils import oc_store

        connection = FactoryDeleteConnection(all_styles_count=3, capacity_count=1)

        @contextmanager
        def connection_context() -> Iterator[FactoryDeleteConnection]:
            yield connection

        with patch.object(oc_store, "ensure_schema"), patch.object(
            oc_store,
            "mysql_connection",
            side_effect=connection_context,
        ):
            result = oc_store.delete_factory_directory("1l8006")

        combined_sql = "\n".join(sql for sql, _params in connection.cursor_instance.executions)
        self.assertNotIn("DELETE FROM tos_oc_factory_directory", combined_sql)
        self.assertFalse(result["deleted"])
        self.assertEqual(result["all_styles_count"], 3)
        self.assertEqual(result["capacity_count"], 1)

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

    def test_status_override_batch_is_normalized_and_committed_once(self) -> None:
        from utils import oc_store

        connection = RecordingConnection()

        @contextmanager
        def connection_context() -> Iterator[RecordingConnection]:
            yield connection

        with patch.object(oc_store, "ensure_schema"), patch.object(
            oc_store,
            "mysql_connection",
            side_effect=connection_context,
        ):
            result = oc_store.upsert_status_overrides_batch(
                [
                    {
                        "factory_code": "f001",
                        "order_month": "2026-09",
                        "pack": "animal pack",
                        "status": "y",
                    },
                    {
                        "factory_code": "f002",
                        "order_month": "2026-09",
                        "pack": "animal pack",
                        "status": "n",
                    },
                ],
                "tester",
            )

        self.assertEqual(len(connection.cursor_instance.executemany_calls), 1)
        _sql, params = connection.cursor_instance.executemany_calls[0]
        self.assertEqual(
            params,
            [
                ("F001", "2026-09", "ANIMAL PACK", "Y", "tester"),
                ("F002", "2026-09", "ANIMAL PACK", "N", "tester"),
            ],
        )
        self.assertEqual(connection.commit_count, 1)
        self.assertEqual(connection.rollback_count, 0)
        self.assertEqual(result, {"updated_count": 2, "updated_by": "tester"})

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

from __future__ import annotations

import unittest
from contextlib import contextmanager
from datetime import datetime, timezone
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
        self.lastrowid = 1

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


class BatchRecordingCursor(RecordingCursor):
    def __init__(
        self,
        *,
        factories: dict[str, str],
        conflict_on_mutation: int | None = None,
        optimistic_match: bool = False,
        revision: int = 12,
        historical_factories: dict[tuple[str, int], tuple[str, str]] | None = None,
    ) -> None:
        super().__init__()
        self.factories = factories
        self.conflict_on_mutation = conflict_on_mutation
        self.optimistic_match = optimistic_match
        self.revision = revision
        self.historical_factories = historical_factories or {}
        self.mutation_count = 0
        self._next_fetchone: dict[str, Any] | None = None

    def execute(self, sql: str, params: tuple[Any, ...] | None = None) -> None:
        super().execute(sql, params)
        compact_sql = " ".join(sql.split())
        if "FROM tos_oc_factories" in compact_sql and "is_active = 1" in compact_sql:
            factory_code = str((params or ("",))[0])
            factory_name = self.factories.get(factory_code)
            self._next_fetchone = (
                {"factory_code": factory_code, "factory_name": factory_name}
                if factory_name is not None
                else None
            )
        elif "AS record" in compact_sql and "f.is_active = 0" in compact_sql:
            table = (
                "tos_oc_all_styles"
                if "FROM tos_oc_all_styles AS record" in compact_sql
                else "tos_oc_factory_capacity"
            )
            record_id = int((params or (0, ""))[0])
            requested_code = str((params or (0, ""))[1])
            historical_factory = self.historical_factories.get((table, record_id))
            self._next_fetchone = (
                {
                    "factory_code": historical_factory[0],
                    "factory_name": historical_factory[1],
                }
                if historical_factory is not None
                and historical_factory[0] == requested_code
                else None
            )
        elif compact_sql.startswith("SELECT revision"):
            self._next_fetchone = {"revision": self.revision}
        elif "WHERE id = %s AND updated_at = %s" in compact_sql and compact_sql.startswith("SELECT id"):
            self._next_fetchone = {"id": (params or (None,))[0]} if self.optimistic_match else None
        if compact_sql.startswith(("INSERT INTO tos_oc_", "UPDATE tos_oc_all_styles", "DELETE FROM tos_oc_")):
            self.mutation_count += 1
            self.rowcount = 0 if self.mutation_count == self.conflict_on_mutation else 1

    def fetchone(self) -> dict[str, Any] | None:
        result = self._next_fetchone
        self._next_fetchone = None
        return result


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
        if "DELETE FROM tos_oc_factories" in sql:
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
        self.assertIn("uq_tos_oc_all_styles_business_v2", ddl)
        self.assertIn("fc_month_key", ddl)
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

        self.assertIn("pack IN (%s)", where_sql)
        self.assertIn("factory_code IN (%s)", where_sql)
        self.assertIn("fc_month IN (%s)", where_sql)
        self.assertNotIn("W-001", where_sql)
        self.assertIn("LOWER(a.working_number) LIKE %s", where_sql)
        self.assertIn("LOWER(a.factory_code) LIKE %s", where_sql)
        self.assertEqual(
            params,
            ("SS26", "F001", "2026-09", *("%w-001%",) * 6),
        )

    def test_all_styles_filters_support_repeated_sequences_and_case_insensitive_search(self) -> None:
        from utils.oc_store import _build_all_styles_filters

        where_sql, params = _build_all_styles_filters(
            seasons=("Spring", "Fall"),
            packs=("ss26", "fw26"),
            factory_codes=("f001", "f002"),
            months=("2026-09", "2026-10"),
            merchs=("Amy", "Bob"),
            pack="carry-over",
            search="  WoRk  ",
        )

        self.assertEqual(where_sql.count(" IN ("), 5)
        self.assertNotIn("Spring", where_sql)
        self.assertIn("LOWER(a.pack) LIKE %s", where_sql)
        self.assertIn("LOWER(a.season) LIKE %s", where_sql)
        self.assertIn("LOWER(a.working_number) LIKE %s", where_sql)
        self.assertIn("LOWER(a.factory_code) LIKE %s", where_sql)
        self.assertIn("LOWER(COALESCE(f.factory_name, a.factory_name)) LIKE %s", where_sql)
        self.assertIn("LOWER(a.merch) LIKE %s", where_sql)
        self.assertEqual(
            params[:5],
            ("Spring", "Fall", "SS26", "FW26", "CARRY-OVER"),
        )
        self.assertEqual(params[-6:], ("%work%",) * 6)

    def test_capacity_filters_support_repeated_sequences(self) -> None:
        from utils.oc_store import _build_capacity_filters

        where_sql, params = _build_capacity_filters(
            factory_codes=("f001", "f002"),
            months=("2026-09", "2026-10"),
            factory_code="f003",
            search="  DdS  ",
        )

        self.assertEqual(where_sql.count(" IN ("), 2)
        self.assertNotIn("F001", where_sql)
        self.assertIn("LOWER(c.factory_code) LIKE %s", where_sql)
        self.assertEqual(params[:3], ("F001", "F002", "F003"))
        self.assertEqual(params[-2:], ("%dds%", "%dds%"))

    def test_calculation_input_loads_full_year_before_page_filters(self) -> None:
        from utils import oc_store

        cursor = RecordingCursor(fetchall_results=[[], [], [], []])
        connection = RecordingConnection(cursor)

        @contextmanager
        def connection_context() -> Iterator[RecordingConnection]:
            yield connection

        with patch.object(oc_store, "ensure_schema"), patch.object(
            oc_store,
            "mysql_connection",
            side_effect=connection_context,
        ):
            oc_store.load_oc_calculation_inputs(
                year=2026,
                factory_codes=["F001"],
                seasons=["SS27"],
                packs=["SS27 LATE PACK"],
                months=["2026-09"],
            )

        style_sql, style_params = next(
            (sql, params)
            for sql, params in cursor.executions
            if "FROM tos_oc_all_styles AS a" in sql
        )
        style_where = style_sql.split("WHERE", maxsplit=1)[1]
        self.assertIn("a.fc_month LIKE %s", style_where)
        self.assertIn("a.fc_month IS NULL", style_where)
        self.assertIn("a.fc_quantity IS NULL", style_where)
        self.assertNotIn("a.factory_code IN", style_where)
        self.assertNotIn("a.season IN", style_where)
        self.assertNotIn("a.pack IN", style_where)
        self.assertEqual(style_params, ("2026-%",))

    def test_all_styles_batch_rolls_back_everything_on_third_row_conflict(self) -> None:
        from utils import oc_store

        cursor = BatchRecordingCursor(factories={"F001": "Canonical Factory"}, conflict_on_mutation=3)
        connection = RecordingConnection(cursor)

        @contextmanager
        def connection_context() -> Iterator[RecordingConnection]:
            yield connection

        expected_updated_at = datetime(2026, 8, 10, tzinfo=timezone.utc)
        values = {
            "pack": "SS26",
            "season": "Spring",
            "working_number": "W-001",
            "factory_code": "F001",
            "factory_name": "Spoofed Factory",
            "merch": "Amy",
            "fc_month": None,
            "fc_quantity": None,
        }
        request = {
            "creates": [{"values": values}],
            "updates": [{"id": 7, "expected_updated_at": expected_updated_at, "values": values}],
            "deletes": [{"id": 8, "expected_updated_at": expected_updated_at}],
        }
        with patch.object(oc_store, "ensure_schema"), patch.object(
            oc_store,
            "mysql_connection",
            side_effect=connection_context,
        ):
            with self.assertRaises(oc_store.OcOptimisticLockError):
                oc_store.save_all_styles_batch(request, "tester")

        self.assertEqual(connection.commit_count, 0)
        self.assertEqual(connection.rollback_count, 1)
        self.assertFalse(any("UPDATE tos_oc_data_revision" in sql for sql, _ in cursor.executions))
        update_params = next(
            params for sql, params in cursor.executions if "UPDATE tos_oc_all_styles" in sql
        )
        update_sql = next(
            sql for sql, _ in cursor.executions if "UPDATE tos_oc_all_styles" in sql
        )
        compact_update_sql = " ".join(update_sql.split())
        self.assertIn("updated_at = GREATEST(", compact_update_sql)
        self.assertIn("DATE_ADD(updated_at, INTERVAL 1 SECOND)", compact_update_sql)
        self.assertEqual(update_params[-1], datetime(2026, 8, 10))

    def test_factory_capacity_batch_uses_active_factory_name_and_increments_revision_once(self) -> None:
        from utils import oc_store

        cursor = BatchRecordingCursor(factories={"F001": "Canonical Factory"}, revision=42)
        connection = RecordingConnection(cursor)

        @contextmanager
        def connection_context() -> Iterator[RecordingConnection]:
            yield connection

        request = {
            "creates": [
                {
                    "values": {
                        "factory_code": "F001",
                        "factory_name": "Spoofed Factory",
                        "capacity_month": "2026-09",
                        "capacity_value": Decimal("100"),
                    }
                }
            ],
            "updates": [],
            "deletes": [],
        }
        with patch.object(oc_store, "ensure_schema"), patch.object(
            oc_store,
            "mysql_connection",
            side_effect=connection_context,
        ):
            result = oc_store.save_factory_capacities_batch(request, "tester")

        insert_params = next(
            params for sql, params in cursor.executions if "INSERT INTO tos_oc_factory_capacity" in sql
        )
        self.assertEqual(insert_params[1], "Canonical Factory")
        self.assertEqual(result, {"created": 1, "updated": 0, "deleted": 0, "revision": 42})
        self.assertEqual(
            sum("UPDATE tos_oc_data_revision" in sql for sql, _ in cursor.executions),
            1,
        )
        self.assertEqual(connection.commit_count, 1)
        self.assertEqual(connection.rollback_count, 0)

    def test_batch_unchanged_update_succeeds_when_expected_timestamp_matches(self) -> None:
        from utils import oc_store

        cursor = BatchRecordingCursor(
            factories={"F001": "Canonical Factory"},
            conflict_on_mutation=1,
            optimistic_match=True,
            revision=43,
        )
        connection = RecordingConnection(cursor)

        @contextmanager
        def connection_context() -> Iterator[RecordingConnection]:
            yield connection

        expected_updated_at = datetime(2026, 8, 10)
        request = {
            "creates": [],
            "updates": [
                {
                    "id": 7,
                    "expected_updated_at": expected_updated_at,
                    "values": {
                        "pack": "SS26",
                        "season": "Spring",
                        "working_number": "W-001",
                        "factory_code": "F001",
                        "factory_name": "Wrong Name",
                        "merch": "Amy",
                        "fc_month": None,
                        "fc_quantity": None,
                    },
                }
            ],
            "deletes": [],
        }
        with patch.object(oc_store, "ensure_schema"), patch.object(
            oc_store,
            "mysql_connection",
            side_effect=connection_context,
        ):
            result = oc_store.save_all_styles_batch(request, "tester")

        self.assertEqual(result, {"created": 0, "updated": 1, "deleted": 0, "revision": 43})
        self.assertEqual(connection.commit_count, 1)
        self.assertEqual(connection.rollback_count, 0)

    def test_batch_rejects_unknown_or_disabled_factory(self) -> None:
        from utils import oc_store

        cursor = BatchRecordingCursor(factories={})
        connection = RecordingConnection(cursor)

        @contextmanager
        def connection_context() -> Iterator[RecordingConnection]:
            yield connection

        request = {
            "creates": [
                {
                    "values": {
                        "factory_code": "DISABLED",
                        "factory_name": "Spoofed Factory",
                        "capacity_month": "2026-09",
                        "capacity_value": Decimal("100"),
                    }
                }
            ],
            "updates": [],
            "deletes": [],
        }
        with patch.object(oc_store, "ensure_schema"), patch.object(
            oc_store,
            "mysql_connection",
            side_effect=connection_context,
        ):
            with self.assertRaises(oc_store.OcFactoryUnavailableError):
                oc_store.save_factory_capacities_batch(request, "tester")

        self.assertEqual(connection.commit_count, 0)
        self.assertEqual(connection.rollback_count, 1)

    def test_single_updates_allow_the_records_original_inactive_factory(self) -> None:
        from utils import oc_store

        cases = (
            (
                "tos_oc_all_styles",
                oc_store.update_all_style,
                {
                    "pack": "UPDATED PACK",
                    "season": "SS26",
                    "working_number": "W-001",
                    "factory_code": "DISABLED",
                    "factory_name": "Stale Name",
                    "merch": "Amy",
                    "fc_month": "2026-09",
                    "fc_quantity": Decimal("100"),
                },
                "_select_all_style_by_id",
            ),
            (
                "tos_oc_factory_capacity",
                oc_store.update_factory_capacity,
                {
                    "factory_code": "DISABLED",
                    "factory_name": "Stale Name",
                    "capacity_month": "2026-09",
                    "capacity_value": Decimal("200"),
                },
                "_select_capacity_by_id",
            ),
        )
        for table, update_function, payload, selector_name in cases:
            with self.subTest(table=table):
                cursor = RecordingCursor(
                    fetchone_results=[
                        None,
                        {"factory_code": "DISABLED", "factory_name": "Historical Factory"},
                        {"id": 7},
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
                ), patch.object(oc_store, selector_name, return_value={"id": 7}):
                    result = update_function(7, payload, "tester")

                update_sql, update_params = next(
                    (sql, params)
                    for sql, params in cursor.executions
                    if f"UPDATE {table}" in sql
                )
                self.assertIn("updated_at = GREATEST(", update_sql)
                self.assertIn("Historical Factory", update_params or ())
                self.assertEqual(result, {"id": 7})
                self.assertEqual(connection.commit_count, 1)
                self.assertEqual(connection.rollback_count, 0)

    def test_batch_updates_allow_original_inactive_factory_but_not_another_record(self) -> None:
        from utils import oc_store

        expected_updated_at = datetime(2026, 8, 10, tzinfo=timezone.utc)
        cases = (
            (
                "tos_oc_all_styles",
                oc_store.save_all_styles_batch,
                {
                    "pack": "UPDATED PACK",
                    "season": "SS26",
                    "working_number": "W-001",
                    "factory_code": "DISABLED",
                    "factory_name": "Stale Name",
                    "merch": "Amy",
                    "fc_month": "2026-09",
                    "fc_quantity": Decimal("100"),
                },
            ),
            (
                "tos_oc_factory_capacity",
                oc_store.save_factory_capacities_batch,
                {
                    "factory_code": "DISABLED",
                    "factory_name": "Stale Name",
                    "capacity_month": "2026-09",
                    "capacity_value": Decimal("200"),
                },
            ),
        )
        for table, save_function, values in cases:
            with self.subTest(table=table):
                cursor = BatchRecordingCursor(
                    factories={},
                    optimistic_match=True,
                    historical_factories={
                        (table, 7): ("DISABLED", "Historical Factory"),
                        (table, 8): ("ORIGINAL", "Original Factory"),
                    },
                )
                connection = RecordingConnection(cursor)

                @contextmanager
                def connection_context() -> Iterator[RecordingConnection]:
                    yield connection

                request = {
                    "creates": [],
                    "updates": [
                        {
                            "id": 7,
                            "expected_updated_at": expected_updated_at,
                            "values": values,
                        }
                    ],
                    "deletes": [],
                }
                with patch.object(oc_store, "ensure_schema"), patch.object(
                    oc_store,
                    "mysql_connection",
                    side_effect=connection_context,
                ):
                    result = save_function(request, "tester")

                self.assertEqual(result["updated"], 1)
                update_params = next(
                    params
                    for sql, params in cursor.executions
                    if f"UPDATE {table}" in sql
                )
                self.assertIn("Historical Factory", update_params or ())

                cursor = BatchRecordingCursor(
                    factories={},
                    optimistic_match=True,
                    historical_factories={(table, 8): ("ORIGINAL", "Original Factory")},
                )
                connection = RecordingConnection(cursor)

                @contextmanager
                def rejected_connection_context() -> Iterator[RecordingConnection]:
                    yield connection

                request["updates"][0]["id"] = 8
                with patch.object(oc_store, "ensure_schema"), patch.object(
                    oc_store,
                    "mysql_connection",
                    side_effect=rejected_connection_context,
                ):
                    with self.assertRaises(oc_store.OcFactoryUnavailableError):
                        save_function(request, "tester")

                self.assertEqual(connection.commit_count, 0)
                self.assertEqual(connection.rollback_count, 1)

    def test_legacy_batches_allow_original_inactive_factory_and_advance_timestamp(self) -> None:
        from utils import oc_store

        cases = [
            (
                oc_store.save_all_styles_legacy_batch,
                "tos_oc_all_styles",
                {
                    "id": 7,
                    "pack": "SS26",
                    "season": "Spring",
                    "working_number": "W-001",
                    "factory_code": "OLD",
                    "factory_name": "Spoofed",
                    "merch": "Amy",
                    "fc_month": None,
                    "fc_quantity": None,
                },
            ),
            (
                oc_store.save_factory_capacities_legacy_batch,
                "tos_oc_factory_capacity",
                {
                    "id": 8,
                    "factory_code": "OLD",
                    "factory_name": "Spoofed",
                    "capacity_month": "2026-09",
                    "capacity_value": Decimal("100"),
                },
            ),
        ]

        for saver, table, payload in cases:
            with self.subTest(table=table):
                cursor = BatchRecordingCursor(
                    factories={},
                    historical_factories={
                        (table, int(payload["id"])): ("OLD", "Inactive Factory")
                    },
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
                    result = saver(upserts=[payload], delete_ids=[], actor="tester")

                update_sql, update_params = next(
                    (sql, params)
                    for sql, params in cursor.executions
                    if f"UPDATE {table}" in sql
                )
                self.assertIn("DATE_ADD(updated_at, INTERVAL 1 SECOND)", update_sql)
                self.assertIn("Inactive Factory", update_params or ())
                self.assertEqual(result["saved_count"], 1)
                self.assertEqual(connection.commit_count, 1)
                self.assertEqual(connection.rollback_count, 0)

    def test_legacy_batch_creates_require_an_active_factory(self) -> None:
        from utils import oc_store

        cases = [
            (
                oc_store.save_all_styles_legacy_batch,
                {
                    "pack": "SS26",
                    "season": "Spring",
                    "working_number": "W-001",
                    "factory_code": "OLD",
                    "factory_name": "Spoofed",
                    "merch": "Amy",
                    "fc_month": None,
                    "fc_quantity": None,
                },
            ),
            (
                oc_store.save_factory_capacities_legacy_batch,
                {
                    "factory_code": "OLD",
                    "factory_name": "Spoofed",
                    "capacity_month": "2026-09",
                    "capacity_value": Decimal("100"),
                },
            ),
        ]

        for saver, payload in cases:
            with self.subTest(saver=saver.__name__):
                connection = RecordingConnection(BatchRecordingCursor(factories={}))

                @contextmanager
                def connection_context() -> Iterator[RecordingConnection]:
                    yield connection

                with patch.object(oc_store, "ensure_schema"), patch.object(
                    oc_store,
                    "mysql_connection",
                    side_effect=connection_context,
                ):
                    with self.assertRaises(oc_store.OcFactoryUnavailableError):
                        saver(upserts=[payload], delete_ids=[], actor="tester")

                self.assertEqual(connection.commit_count, 0)
                self.assertEqual(connection.rollback_count, 1)

    def test_excel_bulk_upsert_increments_revision_once(self) -> None:
        from utils import oc_store

        cursor = BatchRecordingCursor(factories={"F001": "Canonical Factory"})
        connection = RecordingConnection(cursor)

        @contextmanager
        def connection_context() -> Iterator[RecordingConnection]:
            yield connection

        rows = [
            {
                "pack": "SS26",
                "season": "Spring",
                "working_number": "W-001",
                "factory_code": "F001",
                "factory_name": "Spoofed Factory",
                "merch": "Amy",
                "fc_month": None,
                "fc_quantity": None,
            }
        ]
        with patch.object(oc_store, "ensure_schema"), patch.object(
            oc_store,
            "mysql_connection",
            side_effect=connection_context,
        ):
            oc_store.bulk_upsert_all_styles(
                batch_id="batch-1",
                source_file_name="styles.xlsx",
                source_file_sha256="a" * 64,
                rows=rows,
                imported_by="tester",
            )

        upsert_params = cursor.executemany_calls[0][1][0]
        upsert_sql = " ".join(cursor.executemany_calls[0][0].split())
        self.assertEqual(upsert_params[4], "Canonical Factory")
        self.assertIsNone(upsert_params[6])
        self.assertIsNone(upsert_params[7])
        self.assertIn("updated_at = GREATEST(", upsert_sql)
        self.assertIn("DATE_ADD(updated_at, INTERVAL 1 SECOND)", upsert_sql)
        self.assertEqual(
            sum("UPDATE tos_oc_data_revision" in sql for sql, _ in cursor.executions),
            1,
        )

    def test_factory_capacity_excel_bulk_upsert_increments_revision_once(self) -> None:
        from utils import oc_store

        cursor = BatchRecordingCursor(factories={"F001": "Canonical Factory"})
        connection = RecordingConnection(cursor)

        @contextmanager
        def connection_context() -> Iterator[RecordingConnection]:
            yield connection

        with patch.object(oc_store, "ensure_schema"), patch.object(
            oc_store,
            "mysql_connection",
            side_effect=connection_context,
        ):
            oc_store.bulk_upsert_factory_capacities(
                batch_id="batch-2",
                source_file_name="capacity.xlsx",
                source_file_sha256="b" * 64,
                rows=[
                    {
                        "factory_code": "F001",
                        "factory_name": "Spoofed Factory",
                        "capacity_month": "2026-09",
                        "capacity_value": Decimal("100"),
                    }
                ],
                imported_by="tester",
            )

        upsert_params = cursor.executemany_calls[0][1][0]
        upsert_sql = " ".join(cursor.executemany_calls[0][0].split())
        self.assertEqual(upsert_params[1], "Canonical Factory")
        self.assertIn("updated_at = GREATEST(", upsert_sql)
        self.assertIn("DATE_ADD(updated_at, INTERVAL 1 SECOND)", upsert_sql)
        self.assertEqual(
            sum("UPDATE tos_oc_data_revision" in sql for sql, _ in cursor.executions),
            1,
        )

    def test_single_create_paths_use_active_factory_and_increment_revision(self) -> None:
        from utils import oc_store

        style_payload = {
            "pack": "SS26",
            "season": "Spring",
            "working_number": "W-001",
            "factory_code": "F001",
            "factory_name": "Spoofed Factory",
            "merch": "Amy",
            "fc_month": None,
            "fc_quantity": None,
        }
        capacity_payload = {
            "factory_code": "F001",
            "factory_name": "Spoofed Factory",
            "capacity_month": "2026-09",
            "capacity_value": Decimal("100"),
        }
        cases = (
            (oc_store.create_all_style, style_payload, "INSERT INTO tos_oc_all_styles", 4),
            (
                oc_store.create_factory_capacity,
                capacity_payload,
                "INSERT INTO tos_oc_factory_capacity",
                1,
            ),
        )
        for function, payload, insert_marker, factory_name_index in cases:
            with self.subTest(function=function.__name__):
                cursor = RecordingCursor(
                    fetchone_results=[{"factory_name": "Canonical Factory"}]
                )
                connection = RecordingConnection(cursor)

                @contextmanager
                def connection_context() -> Iterator[RecordingConnection]:
                    yield connection

                selector_name = (
                    "_select_all_style_by_id"
                    if function is oc_store.create_all_style
                    else "_select_capacity_by_id"
                )
                with patch.object(oc_store, "ensure_schema"), patch.object(
                    oc_store,
                    "mysql_connection",
                    side_effect=connection_context,
                ), patch.object(oc_store, selector_name, return_value={"id": 1}):
                    function(payload, "tester")

                insert_params = next(
                    params for sql, params in cursor.executions if insert_marker in sql
                )
                self.assertEqual(insert_params[factory_name_index], "Canonical Factory")
                self.assertEqual(
                    sum("UPDATE tos_oc_data_revision" in sql for sql, _ in cursor.executions),
                    1,
                )
                self.assertEqual(connection.commit_count, 1)

    def test_single_delete_paths_increment_revision_after_a_deleted_row(self) -> None:
        from utils import oc_store

        for function in (oc_store.delete_all_style, oc_store.delete_factory_capacity):
            with self.subTest(function=function.__name__):
                cursor = BatchRecordingCursor(factories={})
                connection = RecordingConnection(cursor)

                @contextmanager
                def connection_context() -> Iterator[RecordingConnection]:
                    yield connection

                with patch.object(oc_store, "ensure_schema"), patch.object(
                    oc_store,
                    "mysql_connection",
                    side_effect=connection_context,
                ):
                    deleted = function(1)

                self.assertTrue(deleted)
                self.assertEqual(
                    sum("UPDATE tos_oc_data_revision" in sql for sql, _ in cursor.executions),
                    1,
                )
                self.assertEqual(connection.commit_count, 1)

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

    def test_factory_capacity_list_orders_by_factory_then_month_ascending(self) -> None:
        from utils import oc_store

        cursor = RecordingCursor(
            fetchone_results=[{"total": 0}],
            fetchall_results=[[]],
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
            oc_store.list_factory_capacities(page=1, page_size=50)

        list_sql = connection.cursor_instance.executions[1][0]
        self.assertIn(
            "ORDER BY c.factory_code ASC, c.capacity_month ASC",
            list_sql,
        )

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
        factory_sql = cursor.executions[0][0]
        self.assertIn("FROM tos_oc_all_styles", factory_sql)
        self.assertIn("FROM tos_oc_factory_capacity", factory_sql)
        self.assertIn("UNION", factory_sql)
        self.assertIn("INNER JOIN tos_oc_factories", factory_sql)
        self.assertIn("f.is_active = 1", factory_sql)
        self.assertIn(
            "SELECT DISTINCT business_factories.factory_code, f.factory_name",
            factory_sql,
        )
        self.assertIn(
            "ORDER BY business_factories.factory_code",
            factory_sql,
        )
        self.assertNotIn("ORDER BY f.factory_code", factory_sql)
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
        self.assertEqual(combined_sql.count("UPDATE tos_oc_data_revision"), 1)
        self.assertEqual(len(connection.cursor_instance.executemany_calls), 1)
        self.assertEqual(connection.commit_count, 1)
        self.assertEqual(connection.rollback_count, 0)
        self.assertEqual(result, {"batch_id": "batch-1", "imported_count": 1, "duplicate": False})

    def test_duplicate_release_snapshot_is_noop_without_revision_increment(self) -> None:
        from utils import oc_store

        duplicate = {"batch_id": "existing-batch", "imported_count": 18}
        connection = RecordingConnection(
            RecordingCursor(fetchone_results=[duplicate])
        )

        @contextmanager
        def connection_context() -> Iterator[RecordingConnection]:
            yield connection

        with patch.object(oc_store, "ensure_schema"), patch.object(
            oc_store,
            "mysql_connection",
            side_effect=connection_context,
        ):
            result = oc_store.replace_release_orders(
                batch_id="new-batch",
                source_file_name="release.xlsx",
                source_file_sha256="a" * 64,
                rows=[],
                imported_by="tester",
            )

        combined_sql = "\n".join(sql for sql, _params in connection.cursor_instance.executions)
        self.assertEqual(
            result,
            {"batch_id": "existing-batch", "imported_count": 18, "duplicate": True},
        )
        self.assertNotIn("UPDATE tos_oc_import_batches", combined_sql)
        self.assertNotIn("UPDATE tos_oc_data_revision", combined_sql)
        self.assertEqual(connection.commit_count, 0)

    def test_duplicate_master_data_import_uses_unique_claim_without_revision_lock(self) -> None:
        from utils import oc_store

        duplicate = {"batch_id": "existing-batch", "imported_count": 18}
        connection = RecordingConnection(
            RecordingCursor(fetchone_results=[duplicate])
        )

        @contextmanager
        def connection_context() -> Iterator[RecordingConnection]:
            yield connection

        with patch.object(oc_store, "ensure_schema"), patch.object(
            oc_store,
            "mysql_connection",
            side_effect=connection_context,
        ):
            result = oc_store.bulk_upsert_all_styles(
                batch_id="new-batch",
                source_file_name="styles.xlsx",
                source_file_sha256="a" * 64,
                rows=[],
                imported_by="tester",
            )

        combined_sql = "\n".join(sql for sql, _params in connection.cursor_instance.executions)
        self.assertGreaterEqual(len(connection.cursor_instance.executions), 2)
        claim_sql = connection.cursor_instance.executions[0][0]
        duplicate_sql = connection.cursor_instance.executions[1][0]
        self.assertIn("INSERT INTO tos_oc_import_batches", claim_sql)
        self.assertIn("ON DUPLICATE KEY UPDATE batch_id = batch_id", claim_sql)
        self.assertIn("SELECT batch_id, imported_count", duplicate_sql)
        self.assertIn("FOR UPDATE", duplicate_sql)
        self.assertEqual(
            result,
            {"batch_id": "existing-batch", "imported_count": 18, "duplicate": True},
        )
        self.assertNotIn("UPDATE tos_oc_data_revision", combined_sql)
        self.assertNotIn("SELECT revision", combined_sql)
        self.assertEqual(connection.commit_count, 0)

    def test_concurrent_master_data_import_returns_batch_that_won_unique_key(self) -> None:
        from utils import oc_store

        duplicate = {"batch_id": "winning-batch", "imported_count": 21}
        connection = RecordingConnection(
            RecordingCursor(fetchone_results=[duplicate])
        )

        @contextmanager
        def connection_context() -> Iterator[RecordingConnection]:
            yield connection

        with patch.object(oc_store, "ensure_schema"), patch.object(
            oc_store,
            "mysql_connection",
            side_effect=connection_context,
        ):
            result = oc_store.bulk_upsert_all_styles(
                batch_id="losing-batch",
                source_file_name="styles.xlsx",
                source_file_sha256="a" * 64,
                rows=[],
                imported_by="tester",
            )

        batch_insert_sql = next(
            " ".join(sql.split())
            for sql, _params in connection.cursor_instance.executions
            if "INSERT INTO tos_oc_import_batches" in sql
        )
        self.assertIn("ON DUPLICATE KEY UPDATE batch_id = batch_id", batch_insert_sql)
        self.assertEqual(
            result,
            {"batch_id": "winning-batch", "imported_count": 21, "duplicate": True},
        )
        self.assertEqual(connection.cursor_instance.executemany_calls, [])
        self.assertFalse(
            any(
                "UPDATE tos_oc_data_revision" in sql
                for sql, _params in connection.cursor_instance.executions
            )
        )
        self.assertEqual(connection.commit_count, 0)

    def test_available_filter_options_return_seasons_and_actual_packs(self) -> None:
        from utils import oc_store

        cursor = RecordingCursor(
            fetchall_results=[
                [{"factory_code": "F001", "factory_name": "Factory One"}],
                [{"season": "SS26"}, {"season": "FW26"}, {"season": "SS27"}],
                [
                    {"season": "SS27", "pack": "SS27 RC ANIMAL PACK- WOMEN"},
                    {"season": "SS27", "pack": "SS27 RC LIBERTY PACK"},
                ],
                [{"month": "2026-09"}, {"month": "2026-10"}],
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
            result = oc_store.list_oc_filter_options(2026, ("SS27",))

        factory_sql, _factory_params = cursor.executions[0]
        season_sql, _season_params = cursor.executions[1]
        pack_sql, pack_params = cursor.executions[2]
        for sql in (factory_sql, season_sql, pack_sql):
            self.assertIn("a.fc_month IS NULL", sql)
            self.assertIn("a.fc_quantity IS NULL", sql)
        self.assertIn("a.season IN (%s)", pack_sql)
        self.assertIn("a.fc_month LIKE %s", pack_sql)
        self.assertIn("a.fc_month IS NULL", pack_sql)
        self.assertIn("a.fc_quantity IS NULL", pack_sql)
        self.assertEqual(pack_params, ("2026-%", "SS27"))
        self.assertEqual(result["seasons"], ["SS26", "FW26", "SS27"])
        self.assertEqual(
            result["packs"],
            ["SS27 RC ANIMAL PACK- WOMEN", "SS27 RC LIBERTY PACK"],
        )
        self.assertEqual(
            result["pack_options"],
            [
                {"season": "SS27", "pack": "SS27 RC ANIMAL PACK- WOMEN"},
                {"season": "SS27", "pack": "SS27 RC LIBERTY PACK"},
            ],
        )
        self.assertEqual(result["months"], ["2026-09", "2026-10"])

    def test_status_override_batch_upserts_deletes_and_increments_revision_once(self) -> None:
        from utils import oc_store

        cursor = RecordingCursor(fetchone_results=[{"revision": 29}])
        connection = RecordingConnection(cursor)

        @contextmanager
        def connection_context() -> Iterator[RecordingConnection]:
            yield connection

        cells = [
            {
                "factory_code": "f001",
                "order_month": "2026-09",
                "pack": "pack one",
                "status": "Y",
            },
            {
                "factory_code": "F002",
                "order_month": "2026-10",
                "pack": "PACK TWO",
                "status": "N",
            },
            {
                "factory_code": "f003",
                "order_month": "2026-11",
                "pack": "pack three",
                "status": None,
            },
        ]
        with patch.object(oc_store, "ensure_schema"), patch.object(
            oc_store,
            "mysql_connection",
            side_effect=connection_context,
        ):
            result = oc_store.save_status_overrides_batch(cells, "tester")

        self.assertEqual(connection.commit_count, 1)
        self.assertEqual(connection.rollback_count, 0)
        self.assertEqual(len(cursor.executemany_calls), 2)
        upsert_sql, upsert_params = cursor.executemany_calls[0]
        delete_sql, delete_params = cursor.executemany_calls[1]
        self.assertIn("INSERT INTO tos_oc_order_status_overrides", upsert_sql)
        self.assertEqual(
            upsert_params,
            [
                ("F001", "2026-09", "PACK ONE", "Y", "tester"),
                ("F002", "2026-10", "PACK TWO", "N", "tester"),
            ],
        )
        self.assertIn("DELETE FROM tos_oc_order_status_overrides", delete_sql)
        self.assertEqual(delete_params, [("F003", "2026-11", "PACK THREE")])
        self.assertEqual(
            sum("UPDATE tos_oc_data_revision" in sql for sql, _ in cursor.executions),
            1,
        )
        self.assertEqual(result, {"updated": 2, "deleted": 1, "revision": 29})

    def test_all_styles_filters_accept_multiple_existing_values(self) -> None:
        from utils.oc_store import _build_all_styles_filters

        where_sql, params = _build_all_styles_filters(
            pack=["PACK A", "PACK B"],
            factory_code=["1l8006", "3lp001"],
            month=["2026-09", "2026-10"],
        )

        self.assertIn("a.pack IN (%s, %s)", where_sql)
        self.assertIn("a.factory_code IN (%s, %s)", where_sql)
        self.assertIn("a.fc_month IN (%s, %s)", where_sql)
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

        sql_statements = [
            " ".join(sql.split())
            for sql, _params in connection.cursor_instance.executions
        ]
        self.assertIn("SUM(a.fc_quantity)", sql_statements[1])
        self.assertIn("GROUP BY a.pack, a.season, a.working_number", sql_statements[1])
        self.assertIn("COALESCE(f.factory_name, a.factory_name)", sql_statements[1])
        self.assertNotIn("GROUP BY a.fc_month", sql_statements[1])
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
        sql, params = connection.cursor_instance.executemany_calls[0]
        self.assertIn("INSERT INTO tos_oc_factories", sql)
        self.assertEqual(
            params,
            [
                ("4LP009", "Factory A Updated", "tester", "tester"),
                ("5LP010", "Factory B", "tester", "tester"),
            ],
        )
        self.assertTrue(
            any(
                "UPDATE tos_oc_data_revision" in statement
                for statement, _params in connection.cursor_instance.executions
            )
        )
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

        combined_sql = "\n".join(
            sql for sql, _params in connection.cursor_instance.executions
        )
        self.assertIn("DELETE FROM tos_oc_factories", combined_sql)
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

        combined_sql = "\n".join(
            sql for sql, _params in connection.cursor_instance.executions
        )
        self.assertNotIn("DELETE FROM tos_oc_factories", combined_sql)
        self.assertFalse(result["deleted"])
        self.assertEqual(result["all_styles_count"], 3)
        self.assertEqual(result["capacity_count"], 1)

    def test_legacy_status_override_batch_is_normalized_and_committed_once(self) -> None:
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

        connection = RecordingConnection(
            RecordingCursor(
                fetchone_results=[{"factory_name": "Factory One"}, {"id": 7}]
            )
        )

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
        update_sql = next(
            " ".join(sql.split())
            for sql, _ in connection.cursor_instance.executions
            if "UPDATE tos_oc_all_styles" in sql
        )
        self.assertIn("updated_at = GREATEST(", update_sql)
        self.assertIn("DATE_ADD(updated_at, INTERVAL 1 SECOND)", update_sql)
        self.assertEqual(
            sum(
                "UPDATE tos_oc_data_revision" in sql
                for sql, _ in connection.cursor_instance.executions
            ),
            1,
        )

    def test_unchanged_factory_capacity_update_still_returns_existing_record(self) -> None:
        from utils import oc_store

        connection = RecordingConnection(
            RecordingCursor(
                fetchone_results=[{"factory_name": "Factory One"}, {"id": 9}]
            )
        )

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
        update_sql = next(
            " ".join(sql.split())
            for sql, _ in connection.cursor_instance.executions
            if "UPDATE tos_oc_factory_capacity" in sql
        )
        self.assertIn("updated_at = GREATEST(", update_sql)
        self.assertIn("DATE_ADD(updated_at, INTERVAL 1 SECOND)", update_sql)
        self.assertEqual(
            sum(
                "UPDATE tos_oc_data_revision" in sql
                for sql, _ in connection.cursor_instance.executions
            ),
            1,
        )

    def test_missing_single_update_does_not_increment_revision(self) -> None:
        from utils import oc_store

        connection = RecordingConnection(
            RecordingCursor(fetchone_results=[{"factory_name": "Factory One"}])
        )

        @contextmanager
        def connection_context() -> Iterator[RecordingConnection]:
            yield connection

        payload = {
            "pack": "SS26",
            "season": "Spring",
            "working_number": "W-001",
            "factory_code": "F001",
            "factory_name": "Wrong Name",
            "merch": "Amy",
            "fc_month": None,
            "fc_quantity": None,
        }
        with patch.object(oc_store, "ensure_schema"), patch.object(
            oc_store,
            "mysql_connection",
            side_effect=connection_context,
        ), patch.object(oc_store, "_select_all_style_by_id", return_value=None):
            result = oc_store.update_all_style(999, payload, "tester")

        self.assertIsNone(result)
        self.assertFalse(
            any(
                "UPDATE tos_oc_data_revision" in sql
                for sql, _ in connection.cursor_instance.executions
            )
        )


if __name__ == "__main__":
    unittest.main()

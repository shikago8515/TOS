from __future__ import annotations

import unittest
from typing import Any

from utils import mysql_store
from utils.oc_schema import DEFAULT_OC_FACTORIES


class SchemaCursor:
    def __init__(self) -> None:
        self.executions: list[tuple[str, tuple[Any, ...] | None]] = []
        self._rows: list[dict[str, Any]] = []
        self.columns: dict[str, dict[str, Any]] = {
            "fc_month": {"IS_NULLABLE": "NO"},
            "fc_quantity": {"IS_NULLABLE": "NO"},
        }
        self.indexes = {"uq_tos_oc_all_styles_business"}

    def execute(self, sql: str, params: tuple[Any, ...] | None = None) -> None:
        self.executions.append((sql, params))
        normalized_sql = " ".join(sql.split()).upper()
        if "INFORMATION_SCHEMA.COLUMNS" in normalized_sql:
            column_name = params[1] if params else ""
            column = self.columns.get(str(column_name))
            self._rows = [column] if column else []
        elif "INFORMATION_SCHEMA.STATISTICS" in normalized_sql:
            index_name = params[1] if params else ""
            self._rows = [{"INDEX_NAME": index_name}] if index_name in self.indexes else []
        else:
            self._rows = []
            if "MODIFY COLUMN FC_MONTH" in normalized_sql:
                self.columns["fc_month"] = {"IS_NULLABLE": "YES"}
            elif "MODIFY COLUMN FC_QUANTITY" in normalized_sql:
                self.columns["fc_quantity"] = {"IS_NULLABLE": "YES"}
            elif "ADD COLUMN FC_MONTH_KEY" in normalized_sql:
                self.columns["fc_month_key"] = {"IS_NULLABLE": "YES"}
            elif "DROP INDEX UQ_TOS_OC_ALL_STYLES_BUSINESS" in normalized_sql:
                self.indexes.remove("uq_tos_oc_all_styles_business")
            elif "ADD UNIQUE KEY UQ_TOS_OC_ALL_STYLES_BUSINESS_V2" in normalized_sql:
                self.indexes.add("uq_tos_oc_all_styles_business_v2")

    def executemany(self, sql: str, params: list[tuple[Any, ...]]) -> None:
        self.executions.append((sql, None))

    def fetchone(self) -> dict[str, Any] | None:
        return self._rows[0] if self._rows else None


class OcSchemaTests(unittest.TestCase):
    def test_schema_contains_factory_master_and_revision_tables(self) -> None:
        ddl = "\n".join(mysql_store.SCHEMA_DDL)

        self.assertIn("CREATE TABLE IF NOT EXISTS tos_oc_factories", ddl)
        self.assertIn("CREATE TABLE IF NOT EXISTS tos_oc_data_revision", ddl)
        self.assertIn("fc_month CHAR(7) NULL", ddl)
        self.assertIn("fc_quantity DECIMAL(18, 2) NULL", ddl)
        self.assertIn("fc_month_key", ddl)
        self.assertIn("uq_tos_oc_all_styles_business_v2", ddl)

    def test_default_factories_are_stable(self) -> None:
        self.assertEqual(
            DEFAULT_OC_FACTORIES,
            (("1L8006", "DDSLT"), ("1L8012", "VENT"), ("3LP001", "XO")),
        )

    def test_migration_is_repeatable_when_schema_is_already_current(self) -> None:
        from utils.oc_schema import ensure_oc_schema

        cursor = SchemaCursor()

        ensure_oc_schema(cursor)
        first_migration_statement_count = len(cursor.executions)
        ensure_oc_schema(cursor)

        repeated_destructive_statements = [
            sql
            for sql, _params in cursor.executions[first_migration_statement_count:]
            if sql.lstrip().upper().startswith(("ALTER TABLE", "DROP INDEX"))
        ]
        self.assertEqual(repeated_destructive_statements, [])


if __name__ == "__main__":
    unittest.main()

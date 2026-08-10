from __future__ import annotations

import unittest
from typing import Any

from utils import mysql_store
from utils.oc_schema import DEFAULT_OC_FACTORIES


class SchemaCursor:
    def __init__(self) -> None:
        self.executions: list[tuple[str, tuple[Any, ...] | None]] = []
        self._rows: list[dict[str, Any]] = []
        self.columns: dict[tuple[str, str], dict[str, Any]] = {
            ("tos_oc_all_styles", "fc_month"): {"IS_NULLABLE": "NO"},
            ("tos_oc_all_styles", "fc_quantity"): {"IS_NULLABLE": "NO"},
            ("tos_oc_factories", "factory_code"): {"IS_NULLABLE": "NO"},
            ("tos_oc_factories", "factory_name"): {"IS_NULLABLE": "NO"},
            ("tos_oc_factories", "created_at"): {"IS_NULLABLE": "NO"},
            ("tos_oc_factories", "updated_at"): {"IS_NULLABLE": "NO"},
        }
        self.indexes = {"uq_tos_oc_all_styles_business"}

    def execute(self, sql: str, params: tuple[Any, ...] | None = None) -> None:
        self.executions.append((sql, params))
        normalized_sql = " ".join(sql.split()).upper()
        if "INFORMATION_SCHEMA.COLUMNS" in normalized_sql:
            table_name = str(params[0]) if params else ""
            column_name = str(params[1]) if params else ""
            column = self.columns.get((table_name, column_name))
            self._rows = [column] if column else []
        elif "INFORMATION_SCHEMA.STATISTICS" in normalized_sql:
            index_name = params[1] if params else ""
            self._rows = [{"INDEX_NAME": index_name}] if index_name in self.indexes else []
        else:
            self._rows = []
            if "MODIFY COLUMN FC_MONTH" in normalized_sql:
                self.columns[("tos_oc_all_styles", "fc_month")] = {
                    "IS_NULLABLE": "YES"
                }
            elif "MODIFY COLUMN FC_QUANTITY" in normalized_sql:
                self.columns[("tos_oc_all_styles", "fc_quantity")] = {
                    "IS_NULLABLE": "YES"
                }
            elif "ADD COLUMN FC_MONTH_KEY" in normalized_sql:
                self.columns[("tos_oc_all_styles", "fc_month_key")] = {
                    "IS_NULLABLE": "YES"
                }
            elif (
                "ALTER TABLE TOS_OC_FACTORIES ADD COLUMN IS_ACTIVE"
                in normalized_sql
            ):
                self.columns[("tos_oc_factories", "is_active")] = {
                    "IS_NULLABLE": "NO"
                }
            elif (
                "ALTER TABLE TOS_OC_FACTORIES ADD COLUMN CREATED_BY"
                in normalized_sql
            ):
                self.columns[("tos_oc_factories", "created_by")] = {
                    "IS_NULLABLE": "NO"
                }
            elif (
                "ALTER TABLE TOS_OC_FACTORIES ADD COLUMN UPDATED_BY"
                in normalized_sql
            ):
                self.columns[("tos_oc_factories", "updated_by")] = {
                    "IS_NULLABLE": "NO"
                }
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
        factory_ddl = next(
            statement
            for statement in mysql_store.SCHEMA_DDL
            if "CREATE TABLE IF NOT EXISTS tos_oc_factories" in statement
        )

        self.assertIn("CREATE TABLE IF NOT EXISTS tos_oc_factories", ddl)
        self.assertIn("CREATE TABLE IF NOT EXISTS tos_oc_data_revision", ddl)
        self.assertIn("is_active TINYINT(1) NOT NULL DEFAULT 1", factory_ddl)
        self.assertIn("created_by VARCHAR(128) NOT NULL DEFAULT ''", factory_ddl)
        self.assertIn("updated_by VARCHAR(128) NOT NULL DEFAULT ''", factory_ddl)
        self.assertIn("created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP", factory_ddl)
        self.assertIn("updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP", factory_ddl)
        self.assertIn("fc_month CHAR(7) NULL", ddl)
        self.assertIn("fc_quantity DECIMAL(18, 2) NULL", ddl)
        self.assertIn("fc_month_key", ddl)
        self.assertIn("uq_tos_oc_all_styles_business_v2", ddl)

    def test_default_factories_are_stable(self) -> None:
        self.assertEqual(
            DEFAULT_OC_FACTORIES,
            (("1L8006", "DDSLT"), ("1L8012", "VENT"), ("3LP001", "XO")),
        )

    def test_migration_adds_factory_metadata_only_once(self) -> None:
        from utils.oc_schema import ensure_oc_schema

        cursor = SchemaCursor()

        ensure_oc_schema(cursor)
        first_migration_statement_count = len(cursor.executions)
        first_factory_alters = [
            sql
            for sql, _params in cursor.executions
            if sql.lstrip().upper().startswith("ALTER TABLE TOS_OC_FACTORIES")
        ]
        ensure_oc_schema(cursor)

        repeated_destructive_statements = [
            sql
            for sql, _params in cursor.executions[first_migration_statement_count:]
            if sql.lstrip().upper().startswith(("ALTER TABLE", "DROP INDEX"))
        ]
        self.assertEqual(len(first_factory_alters), 3)
        for column_name in ("is_active", "created_by", "updated_by"):
            self.assertIn(
                ("tos_oc_factories", column_name),
                [
                    params
                    for sql, params in cursor.executions[:first_migration_statement_count]
                    if "information_schema.COLUMNS" in sql
                ],
            )
        self.assertEqual(repeated_destructive_statements, [])

    def test_factory_seeds_do_not_overwrite_status_or_audit_fields(self) -> None:
        from utils.oc_schema import ensure_oc_schema

        cursor = SchemaCursor()

        ensure_oc_schema(cursor)

        seed_statements = [
            sql
            for sql, _params in cursor.executions
            if sql.startswith("INSERT INTO tos_oc_factories")
        ]
        self.assertEqual(len(seed_statements), 3)
        for sql in seed_statements:
            duplicate_clause = sql.split("ON DUPLICATE KEY UPDATE", maxsplit=1)[1]
            self.assertNotIn("is_active", duplicate_clause)
            self.assertNotIn("created_by", duplicate_clause)
            self.assertNotIn("updated_by", duplicate_clause)


if __name__ == "__main__":
    unittest.main()

from __future__ import annotations

from typing import Any


DEFAULT_OC_FACTORIES: tuple[tuple[str, str], ...] = (
    ("1L8006", "DDSLT"),
    ("1L8012", "VENT"),
    ("3LP001", "XO"),
)

_FACTORY_METADATA_COLUMNS: tuple[tuple[str, str], ...] = (
    ("is_active", "TINYINT(1) NOT NULL DEFAULT 1"),
    ("created_by", "VARCHAR(128) NOT NULL DEFAULT ''"),
    ("updated_by", "VARCHAR(128) NOT NULL DEFAULT ''"),
)


def ensure_oc_schema(cursor: Any) -> None:
    _make_forecast_columns_nullable(cursor)
    _ensure_forecast_month_key(cursor)
    _ensure_all_styles_business_unique_index(cursor)
    _ensure_factory_metadata_columns(cursor)
    _seed_factories_from_business_tables(cursor)
    _seed_confirmed_factories(cursor)
    cursor.execute(
        "INSERT INTO tos_oc_data_revision (id, revision) VALUES (1, 0) "
        "ON DUPLICATE KEY UPDATE id = VALUES(id)"
    )


def _make_forecast_columns_nullable(cursor: Any) -> None:
    if _column_requires_nullable_migration(cursor, "fc_month"):
        cursor.execute(
            "ALTER TABLE tos_oc_all_styles MODIFY COLUMN fc_month CHAR(7) NULL"
        )
    if _column_requires_nullable_migration(cursor, "fc_quantity"):
        cursor.execute(
            "ALTER TABLE tos_oc_all_styles MODIFY COLUMN fc_quantity DECIMAL(18, 2) NULL"
        )


def _ensure_forecast_month_key(cursor: Any) -> None:
    if _column_exists(cursor, "tos_oc_all_styles", "fc_month_key"):
        return
    cursor.execute(
        "ALTER TABLE tos_oc_all_styles "
        "ADD COLUMN fc_month_key CHAR(7) "
        "GENERATED ALWAYS AS (COALESCE(fc_month, '')) STORED"
    )


def _ensure_factory_metadata_columns(cursor: Any) -> None:
    for column_name, column_definition in _FACTORY_METADATA_COLUMNS:
        if _column_exists(cursor, "tos_oc_factories", column_name):
            continue
        cursor.execute(
            f"ALTER TABLE tos_oc_factories ADD COLUMN {column_name} "
            f"{column_definition}"
        )


def _ensure_all_styles_business_unique_index(cursor: Any) -> None:
    if _index_exists(cursor, "uq_tos_oc_all_styles_business"):
        cursor.execute(
            "ALTER TABLE tos_oc_all_styles "
            "DROP INDEX uq_tos_oc_all_styles_business"
        )
    if _index_exists(cursor, "uq_tos_oc_all_styles_business_v2"):
        return
    cursor.execute(
        "ALTER TABLE tos_oc_all_styles "
        "ADD UNIQUE KEY uq_tos_oc_all_styles_business_v2 "
        "(working_number, factory_code, pack, fc_month_key)"
    )


def _seed_factories_from_business_tables(cursor: Any) -> None:
    cursor.execute(
        "INSERT INTO tos_oc_factories (factory_code, factory_name) "
        "SELECT factory_code, MAX(factory_name) "
        "FROM tos_oc_all_styles "
        "WHERE TRIM(factory_code) <> '' "
        "GROUP BY factory_code "
        "ON DUPLICATE KEY UPDATE factory_name = "
        "IF(factory_name = '', VALUES(factory_name), factory_name)"
    )
    cursor.execute(
        "INSERT INTO tos_oc_factories (factory_code, factory_name) "
        "SELECT factory_code, MAX(factory_name) "
        "FROM tos_oc_factory_capacity "
        "WHERE TRIM(factory_code) <> '' "
        "GROUP BY factory_code "
        "ON DUPLICATE KEY UPDATE factory_name = "
        "IF(factory_name = '', VALUES(factory_name), factory_name)"
    )


def _seed_confirmed_factories(cursor: Any) -> None:
    cursor.executemany(
        "INSERT INTO tos_oc_factories (factory_code, factory_name) VALUES (%s, %s) "
        "ON DUPLICATE KEY UPDATE factory_code = VALUES(factory_code)",
        list(DEFAULT_OC_FACTORIES),
    )


def _column_exists(cursor: Any, table_name: str, column_name: str) -> bool:
    return _get_column(cursor, table_name, column_name) is not None


def _column_requires_nullable_migration(cursor: Any, column_name: str) -> bool:
    column = _get_column(cursor, "tos_oc_all_styles", column_name)
    return column is not None and column.get("IS_NULLABLE") != "YES"


def _get_column(
    cursor: Any,
    table_name: str,
    column_name: str,
) -> dict[str, Any] | None:
    cursor.execute(
        "SELECT IS_NULLABLE FROM information_schema.COLUMNS "
        "WHERE TABLE_SCHEMA = DATABASE() "
        "AND TABLE_NAME = %s AND COLUMN_NAME = %s",
        (table_name, column_name),
    )
    return cursor.fetchone()


def _index_exists(cursor: Any, index_name: str) -> bool:
    cursor.execute(
        "SELECT INDEX_NAME FROM information_schema.STATISTICS "
        "WHERE TABLE_SCHEMA = DATABASE() "
        "AND TABLE_NAME = %s AND INDEX_NAME = %s LIMIT 1",
        ("tos_oc_all_styles", index_name),
    )
    return cursor.fetchone() is not None

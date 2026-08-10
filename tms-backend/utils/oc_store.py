from __future__ import annotations

from datetime import date
from typing import Any, Sequence

from utils.mysql_store import ensure_schema, mysql_connection


def _build_factory_filters(
    *,
    search: str = "",
    include_inactive: bool = False,
) -> tuple[str, tuple[Any, ...]]:
    clauses: list[str] = []
    params: list[Any] = []
    if not include_inactive:
        clauses.append("f.is_active = 1")
    if search.strip():
        search_value = f"%{search.strip().lower()}%"
        clauses.append(
            "(LOWER(f.factory_code) LIKE %s OR LOWER(f.factory_name) LIKE %s)"
        )
        params.extend((search_value, search_value))
    return (" WHERE " + " AND ".join(clauses) if clauses else "", tuple(params))


def _select_oc_factory(cursor: Any, factory_code: str) -> dict[str, Any] | None:
    cursor.execute(
        """
        SELECT factory_code, factory_name, is_active, created_by, updated_by,
               created_at, updated_at
        FROM tos_oc_factories
        WHERE factory_code = %s
        """,
        (factory_code,),
    )
    return cursor.fetchone()


def _increment_oc_revision(cursor: Any) -> None:
    cursor.execute(
        "UPDATE tos_oc_data_revision SET revision = revision + 1 WHERE id = 1"
    )


def list_oc_factories(
    *,
    search: str = "",
    include_inactive: bool = False,
) -> list[dict[str, Any]]:
    ensure_schema()
    where_sql, params = _build_factory_filters(
        search=search,
        include_inactive=include_inactive,
    )
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                f"""
                SELECT f.factory_code, f.factory_name, f.is_active,
                       f.created_by, f.updated_by, f.created_at, f.updated_at
                FROM tos_oc_factories AS f{where_sql}
                ORDER BY f.factory_code
                """,
                params,
            )
            return list(cursor.fetchall())


def create_oc_factory(payload: dict[str, Any], actor: str) -> dict[str, Any]:
    ensure_schema()
    factory_code = str(payload["factory_code"]).strip().upper()
    factory_name = str(payload["factory_name"]).strip()
    with mysql_connection() as connection:
        try:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    INSERT INTO tos_oc_factories
                      (factory_code, factory_name, created_by, updated_by)
                    VALUES (%s, %s, %s, %s)
                    """,
                    (factory_code, factory_name, actor, actor),
                )
                _increment_oc_revision(cursor)
                factory = _select_oc_factory(cursor, factory_code)
            connection.commit()
        except Exception:
            connection.rollback()
            raise
    return factory or {}


def update_oc_factory(
    factory_code: str,
    factory_name: str,
    actor: str,
) -> dict[str, Any] | None:
    ensure_schema()
    normalized_code = factory_code.strip().upper()
    normalized_name = factory_name.strip()
    with mysql_connection() as connection:
        try:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    UPDATE tos_oc_factories
                    SET factory_name = %s, updated_by = %s
                    WHERE factory_code = %s
                    """,
                    (normalized_name, actor, normalized_code),
                )
                factory = _select_oc_factory(cursor, normalized_code)
                if factory is not None:
                    _increment_oc_revision(cursor)
            connection.commit()
        except Exception:
            connection.rollback()
            raise
    return factory


def set_oc_factory_active(
    factory_code: str,
    is_active: bool,
    actor: str,
) -> dict[str, Any] | None:
    ensure_schema()
    normalized_code = factory_code.strip().upper()
    with mysql_connection() as connection:
        try:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    UPDATE tos_oc_factories
                    SET is_active = %s, updated_by = %s
                    WHERE factory_code = %s
                    """,
                    (is_active, actor, normalized_code),
                )
                factory = _select_oc_factory(cursor, normalized_code)
                if factory is not None:
                    _increment_oc_revision(cursor)
            connection.commit()
        except Exception:
            connection.rollback()
            raise
    return factory


def get_oc_master_filter_options() -> dict[str, Any]:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT f.factory_code, f.factory_name
                FROM tos_oc_factories AS f
                WHERE f.is_active = 1
                ORDER BY f.factory_code
                """
            )
            factories = list(cursor.fetchall())
            cursor.execute(
                """
                SELECT DISTINCT a.season AS value
                FROM tos_oc_all_styles AS a
                INNER JOIN tos_oc_factories AS f
                  ON f.factory_code = a.factory_code
                WHERE f.is_active = 1 AND TRIM(a.season) <> ''
                ORDER BY value
                """
            )
            seasons = [str(row["value"]) for row in cursor.fetchall()]
            cursor.execute(
                """
                SELECT DISTINCT a.pack AS value
                FROM tos_oc_all_styles AS a
                INNER JOIN tos_oc_factories AS f
                  ON f.factory_code = a.factory_code
                WHERE f.is_active = 1 AND TRIM(a.pack) <> ''
                ORDER BY value
                """
            )
            packs = [str(row["value"]) for row in cursor.fetchall()]
            cursor.execute(
                """
                SELECT DISTINCT business_months.value
                FROM (
                  SELECT a.factory_code, a.fc_month AS value
                  FROM tos_oc_all_styles AS a
                  UNION ALL
                  SELECT c.factory_code, c.capacity_month AS value
                  FROM tos_oc_factory_capacity AS c
                ) AS business_months
                INNER JOIN tos_oc_factories AS f
                  ON f.factory_code = business_months.factory_code
                WHERE f.is_active = 1
                  AND business_months.value IS NOT NULL
                  AND TRIM(business_months.value) <> ''
                ORDER BY value
                """
            )
            months = [str(row["value"]) for row in cursor.fetchall()]
            cursor.execute(
                """
                SELECT DISTINCT a.merch AS value
                FROM tos_oc_all_styles AS a
                INNER JOIN tos_oc_factories AS f
                  ON f.factory_code = a.factory_code
                WHERE f.is_active = 1 AND TRIM(a.merch) <> ''
                ORDER BY value
                """
            )
            merchs = [str(row["value"]) for row in cursor.fetchall()]
    return {
        "factories": factories,
        "seasons": seasons,
        "packs": packs,
        "months": months,
        "merchs": merchs,
    }


def get_oc_revision() -> dict[str, Any]:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT revision, updated_at FROM tos_oc_data_revision WHERE id = 1"
            )
            revision = cursor.fetchone()
    return revision or {"revision": 0, "updated_at": None}


def _build_all_styles_filters(
    *,
    pack: str = "",
    factory_code: str = "",
    month: str = "",
    search: str = "",
) -> tuple[str, tuple[Any, ...]]:
    clauses: list[str] = []
    params: list[Any] = []
    if pack.strip():
        clauses.append("a.pack = %s")
        params.append(pack.strip().upper())
    if factory_code.strip():
        clauses.append("a.factory_code = %s")
        params.append(factory_code.strip().upper())
    if month.strip():
        clauses.append("a.fc_month = %s")
        params.append(month.strip())
    if search.strip():
        search_value = f"%{search.strip()}%"
        clauses.append(
            "(a.working_number LIKE %s "
            "OR COALESCE(f.factory_name, a.factory_name) LIKE %s)"
        )
        params.extend((search_value, search_value))
    return (" WHERE " + " AND ".join(clauses) if clauses else "", tuple(params))


def _build_capacity_filters(
    *,
    factory_code: str = "",
    month: str = "",
    search: str = "",
) -> tuple[str, tuple[Any, ...]]:
    clauses: list[str] = []
    params: list[Any] = []
    if factory_code.strip():
        clauses.append("c.factory_code = %s")
        params.append(factory_code.strip().upper())
    if month.strip():
        clauses.append("c.capacity_month = %s")
        params.append(month.strip())
    if search.strip():
        search_value = f"%{search.strip()}%"
        clauses.append(
            "(c.factory_code LIKE %s "
            "OR COALESCE(f.factory_name, c.factory_name) LIKE %s)"
        )
        params.extend((search_value, search_value))
    return (" WHERE " + " AND ".join(clauses) if clauses else "", tuple(params))


def list_all_styles(
    *,
    page: int,
    page_size: int,
    pack: str = "",
    factory_code: str = "",
    month: str = "",
    search: str = "",
) -> dict[str, Any]:
    ensure_schema()
    where_sql, params = _build_all_styles_filters(
        pack=pack,
        factory_code=factory_code,
        month=month,
        search=search,
    )
    offset = (page - 1) * page_size
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                f"""
                SELECT COUNT(*) AS total
                FROM tos_oc_all_styles AS a
                LEFT JOIN tos_oc_factories AS f ON f.factory_code = a.factory_code
                {where_sql}
                """,
                params,
            )
            total = int((cursor.fetchone() or {}).get("total", 0))
            cursor.execute(
                f"""
                SELECT a.id, a.pack, a.season, a.working_number, a.factory_code,
                       COALESCE(f.factory_name, a.factory_name) AS factory_name,
                       a.factory_name AS factory_name_snapshot, a.merch, a.fc_month,
                       a.fc_quantity, a.source_system, a.created_by, a.updated_by,
                       a.created_at, a.updated_at
                FROM tos_oc_all_styles AS a
                LEFT JOIN tos_oc_factories AS f ON f.factory_code = a.factory_code
                {where_sql}
                ORDER BY a.fc_month DESC, a.factory_code, a.pack, a.working_number
                LIMIT %s OFFSET %s
                """,
                (*params, page_size, offset),
            )
            items = list(cursor.fetchall())
    return {"items": items, "total": total, "page": page, "page_size": page_size}


def _select_all_style_by_id(record_id: int) -> dict[str, Any] | None:
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT a.id, a.pack, a.season, a.working_number, a.factory_code,
                       COALESCE(f.factory_name, a.factory_name) AS factory_name,
                       a.factory_name AS factory_name_snapshot, a.merch, a.fc_month,
                       a.fc_quantity, a.source_system, a.created_by, a.updated_by,
                       a.created_at, a.updated_at
                FROM tos_oc_all_styles AS a
                LEFT JOIN tos_oc_factories AS f ON f.factory_code = a.factory_code
                WHERE a.id = %s
                """,
                (record_id,),
            )
            return cursor.fetchone()


def create_all_style(payload: dict[str, Any], actor: str) -> dict[str, Any]:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                INSERT INTO tos_oc_all_styles
                  (pack, season, working_number, factory_code, factory_name, merch,
                   fc_month, fc_quantity, source_system, created_by, updated_by)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 'manual', %s, %s)
                """,
                _all_style_values(payload) + (actor, actor),
            )
            record_id = int(cursor.lastrowid)
        connection.commit()
    return _select_all_style_by_id(record_id) or {}


def update_all_style(record_id: int, payload: dict[str, Any], actor: str) -> dict[str, Any] | None:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                UPDATE tos_oc_all_styles
                SET pack = %s, season = %s, working_number = %s, factory_code = %s,
                    factory_name = %s, merch = %s, fc_month = %s, fc_quantity = %s,
                    source_system = 'manual', updated_by = %s
                WHERE id = %s
                """,
                _all_style_values(payload) + (actor, record_id),
            )
        connection.commit()
    return _select_all_style_by_id(record_id)


def delete_all_style(record_id: int) -> bool:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute("DELETE FROM tos_oc_all_styles WHERE id = %s", (record_id,))
            deleted = cursor.rowcount > 0
        connection.commit()
    return deleted


def _all_style_values(payload: dict[str, Any]) -> tuple[Any, ...]:
    return (
        str(payload["pack"]).upper(),
        str(payload.get("season", "")),
        str(payload["working_number"]),
        str(payload["factory_code"]).upper(),
        str(payload.get("factory_name", "")),
        str(payload.get("merch", "")),
        str(payload["fc_month"]),
        payload["fc_quantity"],
    )


def list_factory_capacities(
    *,
    page: int,
    page_size: int,
    factory_code: str = "",
    month: str = "",
    search: str = "",
) -> dict[str, Any]:
    ensure_schema()
    where_sql, params = _build_capacity_filters(
        factory_code=factory_code,
        month=month,
        search=search,
    )
    offset = (page - 1) * page_size
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                f"""
                SELECT COUNT(*) AS total
                FROM tos_oc_factory_capacity AS c
                LEFT JOIN tos_oc_factories AS f ON f.factory_code = c.factory_code
                {where_sql}
                """,
                params,
            )
            total = int((cursor.fetchone() or {}).get("total", 0))
            cursor.execute(
                f"""
                SELECT c.id, c.factory_code,
                       COALESCE(f.factory_name, c.factory_name) AS factory_name,
                       c.factory_name AS factory_name_snapshot, c.capacity_month,
                       c.capacity_value, c.source_system, c.created_by, c.updated_by,
                       c.created_at, c.updated_at
                FROM tos_oc_factory_capacity AS c
                LEFT JOIN tos_oc_factories AS f ON f.factory_code = c.factory_code
                {where_sql}
                ORDER BY c.capacity_month DESC, c.factory_code
                LIMIT %s OFFSET %s
                """,
                (*params, page_size, offset),
            )
            items = list(cursor.fetchall())
    return {"items": items, "total": total, "page": page, "page_size": page_size}


def _select_capacity_by_id(record_id: int) -> dict[str, Any] | None:
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT c.id, c.factory_code,
                       COALESCE(f.factory_name, c.factory_name) AS factory_name,
                       c.factory_name AS factory_name_snapshot, c.capacity_month,
                       c.capacity_value, c.source_system, c.created_by, c.updated_by,
                       c.created_at, c.updated_at
                FROM tos_oc_factory_capacity AS c
                LEFT JOIN tos_oc_factories AS f ON f.factory_code = c.factory_code
                WHERE c.id = %s
                """,
                (record_id,),
            )
            return cursor.fetchone()


def create_factory_capacity(payload: dict[str, Any], actor: str) -> dict[str, Any]:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                INSERT INTO tos_oc_factory_capacity
                  (factory_code, factory_name, capacity_month, capacity_value,
                   source_system, created_by, updated_by)
                VALUES (%s, %s, %s, %s, 'manual', %s, %s)
                """,
                _capacity_values(payload) + (actor, actor),
            )
            record_id = int(cursor.lastrowid)
        connection.commit()
    return _select_capacity_by_id(record_id) or {}


def update_factory_capacity(record_id: int, payload: dict[str, Any], actor: str) -> dict[str, Any] | None:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                UPDATE tos_oc_factory_capacity
                SET factory_code = %s, factory_name = %s, capacity_month = %s,
                    capacity_value = %s, source_system = 'manual', updated_by = %s
                WHERE id = %s
                """,
                _capacity_values(payload) + (actor, record_id),
            )
        connection.commit()
    return _select_capacity_by_id(record_id)


def delete_factory_capacity(record_id: int) -> bool:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute("DELETE FROM tos_oc_factory_capacity WHERE id = %s", (record_id,))
            deleted = cursor.rowcount > 0
        connection.commit()
    return deleted


def _capacity_values(payload: dict[str, Any]) -> tuple[Any, ...]:
    return (
        str(payload["factory_code"]).upper(),
        str(payload.get("factory_name", "")),
        str(payload["capacity_month"]),
        payload["capacity_value"],
    )


def find_import_batch(import_type: str, source_file_sha256: str) -> dict[str, Any] | None:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT batch_id, import_type, source_file_name, source_file_sha256,
                       status, is_active, total_count, imported_count, error_count,
                       imported_by, created_at
                FROM tos_oc_import_batches
                WHERE import_type = %s AND source_file_sha256 = %s
                """,
                (import_type, source_file_sha256),
            )
            return cursor.fetchone()


def bulk_upsert_all_styles(
    *,
    batch_id: str,
    source_file_name: str,
    source_file_sha256: str,
    rows: Sequence[dict[str, Any]],
    imported_by: str,
) -> dict[str, Any]:
    values = [_all_style_values(row) + (imported_by, imported_by) for row in rows]
    sql = """
        INSERT INTO tos_oc_all_styles
          (pack, season, working_number, factory_code, factory_name, merch,
           fc_month, fc_quantity, source_system, created_by, updated_by)
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 'excel', %s, %s)
        ON DUPLICATE KEY UPDATE
          season = VALUES(season), factory_name = VALUES(factory_name),
          merch = VALUES(merch), fc_quantity = VALUES(fc_quantity),
          source_system = 'excel', updated_by = VALUES(updated_by)
    """
    return _bulk_upsert_master_data(
        batch_id=batch_id,
        import_type="all_styles",
        source_file_name=source_file_name,
        source_file_sha256=source_file_sha256,
        values=values,
        sql=sql,
        imported_by=imported_by,
    )


def bulk_upsert_factory_capacities(
    *,
    batch_id: str,
    source_file_name: str,
    source_file_sha256: str,
    rows: Sequence[dict[str, Any]],
    imported_by: str,
) -> dict[str, Any]:
    values = [_capacity_values(row) + (imported_by, imported_by) for row in rows]
    sql = """
        INSERT INTO tos_oc_factory_capacity
          (factory_code, factory_name, capacity_month, capacity_value,
           source_system, created_by, updated_by)
        VALUES (%s, %s, %s, %s, 'excel', %s, %s)
        ON DUPLICATE KEY UPDATE
          factory_name = VALUES(factory_name), capacity_value = VALUES(capacity_value),
          source_system = 'excel', updated_by = VALUES(updated_by)
    """
    return _bulk_upsert_master_data(
        batch_id=batch_id,
        import_type="factory_capacity",
        source_file_name=source_file_name,
        source_file_sha256=source_file_sha256,
        values=values,
        sql=sql,
        imported_by=imported_by,
    )


def _bulk_upsert_master_data(
    *,
    batch_id: str,
    import_type: str,
    source_file_name: str,
    source_file_sha256: str,
    values: Sequence[tuple[Any, ...]],
    sql: str,
    imported_by: str,
) -> dict[str, Any]:
    ensure_schema()
    with mysql_connection() as connection:
        try:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    INSERT INTO tos_oc_import_batches
                      (batch_id, import_type, source_file_name, source_file_sha256,
                       status, is_active, total_count, imported_count, imported_by)
                    VALUES (%s, %s, %s, %s, 'completed', 0, %s, %s, %s)
                    """,
                    (
                        batch_id,
                        import_type,
                        source_file_name,
                        source_file_sha256,
                        len(values),
                        len(values),
                        imported_by,
                    ),
                )
                if values:
                    cursor.executemany(sql, list(values))
            connection.commit()
        except Exception:
            connection.rollback()
            raise
    return {"batch_id": batch_id, "imported_count": len(values), "duplicate": False}


def replace_release_orders(
    *,
    batch_id: str,
    source_file_name: str,
    source_file_sha256: str,
    rows: Sequence[dict[str, Any]],
    imported_by: str,
) -> dict[str, Any]:
    ensure_schema()
    release_values = [
        (
            batch_id,
            str(row["working_number"]),
            row["order_quantity"],
            row["podd"],
            int(row["source_row_number"]),
        )
        for row in rows
    ]
    with mysql_connection() as connection:
        try:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    UPDATE tos_oc_import_batches
                    SET is_active = 0
                    WHERE import_type = 'release_orders' AND is_active = 1
                    """
                )
                cursor.execute(
                    """
                    INSERT INTO tos_oc_import_batches
                      (batch_id, import_type, source_file_name, source_file_sha256,
                       status, is_active, total_count, imported_count, imported_by)
                    VALUES (%s, 'release_orders', %s, %s, 'completed', 1, %s, %s, %s)
                    """,
                    (
                        batch_id,
                        source_file_name,
                        source_file_sha256,
                        len(release_values),
                        len(release_values),
                        imported_by,
                    ),
                )
                if release_values:
                    cursor.executemany(
                        """
                        INSERT INTO tos_oc_release_orders
                          (batch_id, working_number, order_quantity, podd, source_row_number)
                        VALUES (%s, %s, %s, %s, %s)
                        """,
                        release_values,
                    )
            connection.commit()
        except Exception:
            connection.rollback()
            raise
    return {"batch_id": batch_id, "imported_count": len(release_values), "duplicate": False}


def list_oc_filter_options(year: int) -> dict[str, Any]:
    ensure_schema()
    year_prefix = f"{year:04d}-%"
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT business_factories.factory_code,
                       COALESCE(f.factory_name, MAX(business_factories.factory_name)) AS factory_name
                FROM (
                  SELECT factory_code, factory_name FROM tos_oc_all_styles WHERE fc_month LIKE %s
                  UNION ALL
                  SELECT factory_code, factory_name FROM tos_oc_factory_capacity WHERE capacity_month LIKE %s
                ) AS business_factories
                INNER JOIN tos_oc_factories AS f
                  ON f.factory_code = business_factories.factory_code
                WHERE f.is_active = 1
                GROUP BY business_factories.factory_code, f.factory_name
                ORDER BY business_factories.factory_code
                """,
                (year_prefix, year_prefix),
            )
            factories = list(cursor.fetchall())
            cursor.execute(
                """
                SELECT DISTINCT a.pack
                FROM tos_oc_all_styles AS a
                INNER JOIN tos_oc_factories AS f ON f.factory_code = a.factory_code
                WHERE a.fc_month LIKE %s AND f.is_active = 1
                ORDER BY a.pack
                """,
                (year_prefix,),
            )
            packs = [str(row["pack"]) for row in cursor.fetchall()]
    return {"factories": factories, "packs": packs}


def load_oc_calculation_inputs(
    *,
    year: int,
    factory_codes: Sequence[str],
    packs: Sequence[str],
) -> dict[str, list[dict[str, Any]]]:
    ensure_schema()
    year_prefix = f"{year:04d}-%"
    factory_values = [code.upper() for code in factory_codes if code]
    pack_values = [pack.upper() for pack in packs if pack]

    style_clauses = ["a.fc_month LIKE %s"]
    style_params: list[Any] = [year_prefix]
    capacity_clauses = ["c.capacity_month LIKE %s"]
    capacity_params: list[Any] = [year_prefix]
    override_clauses = ["o.order_month LIKE %s"]
    override_params: list[Any] = [year_prefix]
    if factory_values:
        placeholders = ", ".join(["%s"] * len(factory_values))
        style_clauses.append(f"a.factory_code IN ({placeholders})")
        capacity_clauses.append(f"c.factory_code IN ({placeholders})")
        override_clauses.append(f"o.factory_code IN ({placeholders})")
        style_params.extend(factory_values)
        capacity_params.extend(factory_values)
        override_params.extend(factory_values)
    if pack_values:
        placeholders = ", ".join(["%s"] * len(pack_values))
        style_clauses.append(f"a.pack IN ({placeholders})")
        override_clauses.append(f"o.pack IN ({placeholders})")
        style_params.extend(pack_values)
        override_params.extend(pack_values)

    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT a.id, a.pack, a.season, a.working_number, a.factory_code,
                       COALESCE(f.factory_name, a.factory_name) AS factory_name,
                       a.factory_name AS factory_name_snapshot, a.merch,
                       a.fc_month, a.fc_quantity
                FROM tos_oc_all_styles AS a
                INNER JOIN tos_oc_factories AS f
                  ON f.factory_code = a.factory_code AND f.is_active = 1
                WHERE """ + " AND ".join(style_clauses),
                tuple(style_params),
            )
            styles = list(cursor.fetchall())
            cursor.execute(
                """
                SELECT c.id, c.factory_code,
                       COALESCE(f.factory_name, c.factory_name) AS factory_name,
                       c.factory_name AS factory_name_snapshot,
                       c.capacity_month, c.capacity_value
                FROM tos_oc_factory_capacity AS c
                INNER JOIN tos_oc_factories AS f
                  ON f.factory_code = c.factory_code AND f.is_active = 1
                WHERE """ + " AND ".join(capacity_clauses),
                tuple(capacity_params),
            )
            capacities = list(cursor.fetchall())
            cursor.execute(
                """
                SELECT orders.working_number, orders.order_quantity, orders.podd
                FROM tos_oc_release_orders AS orders
                INNER JOIN tos_oc_import_batches AS batches ON batches.batch_id = orders.batch_id
                WHERE batches.import_type = 'release_orders' AND batches.is_active = 1
                  AND orders.podd >= %s AND orders.podd < %s
                """,
                (date(year, 1, 1), date(year + 1, 1, 1)),
            )
            release_orders = list(cursor.fetchall())
            cursor.execute(
                """
                SELECT o.factory_code, o.order_month, o.pack, o.status,
                       o.updated_by, o.updated_at
                FROM tos_oc_order_status_overrides AS o
                INNER JOIN tos_oc_factories AS f
                  ON f.factory_code = o.factory_code AND f.is_active = 1
                WHERE """ + " AND ".join(override_clauses),
                tuple(override_params),
            )
            overrides = list(cursor.fetchall())
    return {
        "styles": styles,
        "capacities": capacities,
        "release_orders": release_orders,
        "overrides": overrides,
    }


def upsert_status_override(payload: dict[str, Any], actor: str) -> dict[str, Any]:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                INSERT INTO tos_oc_order_status_overrides
                  (factory_code, order_month, pack, status, updated_by)
                VALUES (%s, %s, %s, %s, %s)
                ON DUPLICATE KEY UPDATE status = VALUES(status), updated_by = VALUES(updated_by)
                """,
                (
                    str(payload["factory_code"]).upper(),
                    str(payload["order_month"]),
                    str(payload["pack"]).upper(),
                    str(payload["status"]).upper(),
                    actor,
                ),
            )
        connection.commit()
    return {
        "factory_code": str(payload["factory_code"]).upper(),
        "order_month": str(payload["order_month"]),
        "pack": str(payload["pack"]).upper(),
        "status": str(payload["status"]).upper(),
        "updated_by": actor,
    }

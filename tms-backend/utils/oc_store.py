from __future__ import annotations

from datetime import date
from typing import Any, Sequence

from utils.mysql_store import ensure_schema, mysql_connection


_ALL_STYLE_SUMMARY_DIMENSIONS = (
    "pack",
    "season",
    "working_number",
    "factory_code",
    "factory_name",
    "merch",
    "fc_month",
)


def normalize_all_style_summary_dimensions(raw_dimensions: Sequence[str]) -> tuple[str, ...]:
    allowed = set(_ALL_STYLE_SUMMARY_DIMENSIONS)
    normalized: list[str] = []
    for raw_dimension in raw_dimensions:
        dimension = str(raw_dimension or "").strip().lower()
        if dimension in allowed and dimension not in normalized:
            normalized.append(dimension)
    return tuple(normalized)


def _build_all_styles_filters(
    *,
    pack: str | Sequence[str] = "",
    season: str | Sequence[str] = "",
    factory_code: str | Sequence[str] = "",
    factory_name: str | Sequence[str] = "",
    merch: str | Sequence[str] = "",
    month: str | Sequence[str] = "",
    search: str = "",
) -> tuple[str, tuple[Any, ...]]:
    clauses: list[str] = []
    params: list[Any] = []
    _append_value_filter(clauses, params, "pack", pack, uppercase=True)
    _append_value_filter(clauses, params, "season", season)
    _append_value_filter(clauses, params, "factory_code", factory_code, uppercase=True)
    _append_value_filter(clauses, params, "factory_name", factory_name)
    _append_value_filter(clauses, params, "merch", merch)
    _append_value_filter(clauses, params, "fc_month", month)
    if search.strip():
        search_value = f"%{search.strip().lower()}%"
        search_columns = ("pack", "season", "working_number", "factory_code", "factory_name", "merch")
        clauses.append("(" + " OR ".join(f"LOWER({column}) LIKE %s" for column in search_columns) + ")")
        params.extend([search_value] * len(search_columns))
    return (" WHERE " + " AND ".join(clauses) if clauses else "", tuple(params))


def _append_value_filter(
    clauses: list[str],
    params: list[Any],
    column: str,
    raw_values: str | Sequence[str],
    *,
    uppercase: bool = False,
) -> None:
    candidates = [raw_values] if isinstance(raw_values, str) else list(raw_values)
    values = [str(value).strip() for value in candidates if str(value).strip()]
    if uppercase:
        values = [value.upper() for value in values]
    if not values:
        return
    if len(values) == 1:
        clauses.append(f"{column} = %s")
    else:
        clauses.append(f"{column} IN ({', '.join(['%s'] * len(values))})")
    params.extend(values)


def _build_capacity_filters(
    *,
    factory_code: str | Sequence[str] = "",
    factory_name: str | Sequence[str] = "",
    month: str | Sequence[str] = "",
    search: str = "",
) -> tuple[str, tuple[Any, ...]]:
    clauses: list[str] = []
    params: list[Any] = []
    _append_value_filter(clauses, params, "factory_code", factory_code, uppercase=True)
    _append_value_filter(clauses, params, "factory_name", factory_name)
    _append_value_filter(clauses, params, "capacity_month", month)
    if search.strip():
        search_value = f"%{search.strip().lower()}%"
        clauses.append("(LOWER(factory_code) LIKE %s OR LOWER(factory_name) LIKE %s OR LOWER(capacity_month) LIKE %s)")
        params.extend((search_value, search_value, search_value))
    return (" WHERE " + " AND ".join(clauses) if clauses else "", tuple(params))


def list_all_styles(
    *,
    page: int,
    page_size: int,
    pack: str | Sequence[str] = "",
    season: str | Sequence[str] = "",
    factory_code: str | Sequence[str] = "",
    factory_name: str | Sequence[str] = "",
    merch: str | Sequence[str] = "",
    month: str | Sequence[str] = "",
    search: str = "",
) -> dict[str, Any]:
    ensure_schema()
    where_sql, params = _build_all_styles_filters(
        pack=pack,
        season=season,
        factory_code=factory_code,
        factory_name=factory_name,
        merch=merch,
        month=month,
        search=search,
    )
    offset = (page - 1) * page_size
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(f"SELECT COUNT(*) AS total FROM tos_oc_all_styles{where_sql}", params)
            total = int((cursor.fetchone() or {}).get("total", 0))
            cursor.execute(
                f"""
                SELECT id, pack, season, working_number, factory_code, factory_name,
                       merch, fc_month, fc_quantity, source_system, created_by,
                       updated_by, created_at, updated_at
                FROM tos_oc_all_styles{where_sql}
                ORDER BY fc_month DESC, factory_code, pack, working_number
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
                SELECT id, pack, season, working_number, factory_code, factory_name,
                       merch, fc_month, fc_quantity, source_system, created_by,
                       updated_by, created_at, updated_at
                FROM tos_oc_all_styles WHERE id = %s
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


def save_all_styles_batch(
    *,
    upserts: Sequence[dict[str, Any]],
    delete_ids: Sequence[int],
    actor: str,
) -> dict[str, int]:
    ensure_schema()
    saved_count = 0
    deleted_count = 0
    with mysql_connection() as connection:
        try:
            with connection.cursor() as cursor:
                for item in upserts:
                    record_id = item.get("id")
                    payload = {key: value for key, value in item.items() if key != "id"}
                    if record_id:
                        cursor.execute(
                            """
                            UPDATE tos_oc_all_styles
                            SET pack = %s, season = %s, working_number = %s, factory_code = %s,
                                factory_name = %s, merch = %s, fc_month = %s, fc_quantity = %s,
                                source_system = 'manual', updated_by = %s
                            WHERE id = %s
                            """,
                            _all_style_values(payload) + (actor, int(record_id)),
                        )
                    else:
                        cursor.execute(
                            """
                            INSERT INTO tos_oc_all_styles
                              (pack, season, working_number, factory_code, factory_name, merch,
                               fc_month, fc_quantity, source_system, created_by, updated_by)
                            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 'manual', %s, %s)
                            """,
                            _all_style_values(payload) + (actor, actor),
                        )
                    saved_count += 1

                normalized_delete_ids = sorted({int(record_id) for record_id in delete_ids if int(record_id) > 0})
                if normalized_delete_ids:
                    placeholders = ", ".join(["%s"] * len(normalized_delete_ids))
                    cursor.execute(
                        f"DELETE FROM tos_oc_all_styles WHERE id IN ({placeholders})",
                        tuple(normalized_delete_ids),
                    )
                    deleted_count = max(0, int(cursor.rowcount))
            connection.commit()
        except Exception:
            connection.rollback()
            raise
    return {"saved_count": saved_count, "deleted_count": deleted_count}


def list_all_style_filter_options() -> dict[str, Any]:
    ensure_schema()
    queries = {
        "packs": "SELECT DISTINCT pack AS value FROM tos_oc_all_styles WHERE pack <> '' ORDER BY pack",
        "seasons": "SELECT DISTINCT season AS value FROM tos_oc_all_styles WHERE season <> '' ORDER BY season",
        "merches": "SELECT DISTINCT merch AS value FROM tos_oc_all_styles WHERE merch <> '' ORDER BY merch",
        "months": "SELECT DISTINCT fc_month AS value FROM tos_oc_all_styles WHERE fc_month IS NOT NULL ORDER BY fc_month DESC",
    }
    result: dict[str, Any] = {}
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            for key, sql in queries.items():
                cursor.execute(sql)
                result[key] = [str(row["value"]) for row in cursor.fetchall()]
            cursor.execute(
                """
                SELECT codes.factory_code,
                       COALESCE(directory.factory_name, styles.factory_name, capacity.factory_name, '') AS factory_name
                FROM (
                  SELECT factory_code FROM tos_oc_factory_directory
                  UNION SELECT factory_code FROM tos_oc_all_styles
                  UNION SELECT factory_code FROM tos_oc_factory_capacity
                ) AS codes
                LEFT JOIN tos_oc_factory_directory AS directory USING (factory_code)
                LEFT JOIN (
                  SELECT factory_code, MAX(factory_name) AS factory_name
                  FROM tos_oc_all_styles GROUP BY factory_code
                ) AS styles USING (factory_code)
                LEFT JOIN (
                  SELECT factory_code, MAX(factory_name) AS factory_name
                  FROM tos_oc_factory_capacity GROUP BY factory_code
                ) AS capacity USING (factory_code)
                ORDER BY codes.factory_code
                """
            )
            result["factories"] = list(cursor.fetchall())
    return result


def list_factory_directory() -> list[dict[str, Any]]:
    return list_all_style_filter_options()["factories"]


def create_factory_directory(payload: dict[str, Any], actor: str) -> dict[str, Any]:
    ensure_schema()
    factory_code = str(payload["factory_code"]).strip().upper()
    factory_name = str(payload["factory_name"]).strip()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                INSERT INTO tos_oc_factory_directory
                  (factory_code, factory_name, created_by, updated_by)
                VALUES (%s, %s, %s, %s)
                """,
                (factory_code, factory_name, actor, actor),
            )
        connection.commit()
    return {"factory_code": factory_code, "factory_name": factory_name}


def save_factory_directory_batch(
    payloads: Sequence[dict[str, Any]],
    actor: str,
) -> dict[str, Any]:
    """Upsert user-maintained factory mappings and keep dependent rows synchronized."""
    ensure_schema()
    normalized_by_code: dict[str, str] = {}
    for payload in payloads:
        factory_code = str(payload["factory_code"]).strip().upper()
        factory_name = str(payload["factory_name"]).strip()
        if factory_code and factory_name:
            normalized_by_code[factory_code] = factory_name

    items = [
        {"factory_code": factory_code, "factory_name": factory_name}
        for factory_code, factory_name in normalized_by_code.items()
    ]
    if not items:
        return {"items": [], "saved_count": 0}

    codes = tuple(item["factory_code"] for item in items)
    placeholders = ", ".join(["%s"] * len(codes))
    with mysql_connection() as connection:
        try:
            with connection.cursor() as cursor:
                cursor.executemany(
                    """
                    INSERT INTO tos_oc_factory_directory
                      (factory_code, factory_name, created_by, updated_by)
                    VALUES (%s, %s, %s, %s)
                    ON DUPLICATE KEY UPDATE
                      factory_name = VALUES(factory_name), updated_by = VALUES(updated_by)
                    """,
                    [
                        (item["factory_code"], item["factory_name"], actor, actor)
                        for item in items
                    ],
                )
                cursor.execute(
                    f"""
                    UPDATE tos_oc_all_styles AS styles
                    JOIN tos_oc_factory_directory AS directory
                      ON directory.factory_code = styles.factory_code
                    SET styles.factory_name = directory.factory_name,
                        styles.updated_by = %s
                    WHERE styles.factory_code IN ({placeholders})
                    """,
                    (actor, *codes),
                )
                cursor.execute(
                    f"""
                    UPDATE tos_oc_factory_capacity AS capacity
                    JOIN tos_oc_factory_directory AS directory
                      ON directory.factory_code = capacity.factory_code
                    SET capacity.factory_name = directory.factory_name,
                        capacity.updated_by = %s
                    WHERE capacity.factory_code IN ({placeholders})
                    """,
                    (actor, *codes),
                )
            connection.commit()
        except Exception:
            connection.rollback()
            raise
    return {"items": items, "saved_count": len(items)}


def update_factory_directory(factory_code: str, factory_name: str, actor: str) -> dict[str, Any] | None:
    ensure_schema()
    normalized_code = str(factory_code).strip().upper()
    normalized_name = str(factory_name).strip()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                UPDATE tos_oc_factory_directory
                SET factory_name = %s, updated_by = %s
                WHERE factory_code = %s
                """,
                (normalized_name, actor, normalized_code),
            )
            updated = cursor.rowcount > 0
            if not updated:
                cursor.execute(
                    "SELECT factory_code FROM tos_oc_factory_directory WHERE factory_code = %s",
                    (normalized_code,),
                )
                updated = cursor.fetchone() is not None
        connection.commit()
    if not updated:
        return None
    return {"factory_code": normalized_code, "factory_name": normalized_name}


def delete_factory_directory(factory_code: str) -> dict[str, Any]:
    """Delete an unused directory entry while preserving referenced business history."""
    ensure_schema()
    normalized_code = str(factory_code).strip().upper()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT
                  (SELECT COUNT(*) FROM tos_oc_all_styles WHERE factory_code = %s) AS all_styles_count,
                  (SELECT COUNT(*) FROM tos_oc_factory_capacity WHERE factory_code = %s) AS capacity_count
                """,
                (normalized_code, normalized_code),
            )
            usage = cursor.fetchone() or {}
            all_styles_count = int(usage.get("all_styles_count", 0))
            capacity_count = int(usage.get("capacity_count", 0))
            if all_styles_count or capacity_count:
                return {
                    "factory_code": normalized_code,
                    "deleted": False,
                    "all_styles_count": all_styles_count,
                    "capacity_count": capacity_count,
                }
            cursor.execute(
                "DELETE FROM tos_oc_factory_directory WHERE factory_code = %s",
                (normalized_code,),
            )
            deleted = cursor.rowcount > 0
        connection.commit()
    return {
        "factory_code": normalized_code,
        "deleted": deleted,
        "all_styles_count": 0,
        "capacity_count": 0,
    }


def _all_style_values(payload: dict[str, Any]) -> tuple[Any, ...]:
    fc_month = str(payload.get("fc_month") or "").strip() or None
    fc_quantity = payload.get("fc_quantity")
    return (
        str(payload["pack"]).upper(),
        str(payload.get("season", "")),
        str(payload["working_number"]),
        str(payload["factory_code"]).upper(),
        str(payload.get("factory_name", "")),
        str(payload.get("merch", "")),
        fc_month,
        fc_quantity,
    )


def list_factory_capacities(
    *,
    page: int,
    page_size: int,
    factory_code: str | Sequence[str] = "",
    factory_name: str | Sequence[str] = "",
    month: str | Sequence[str] = "",
    search: str = "",
) -> dict[str, Any]:
    ensure_schema()
    where_sql, params = _build_capacity_filters(
        factory_code=factory_code,
        factory_name=factory_name,
        month=month,
        search=search,
    )
    offset = (page - 1) * page_size
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(f"SELECT COUNT(*) AS total FROM tos_oc_factory_capacity{where_sql}", params)
            total = int((cursor.fetchone() or {}).get("total", 0))
            cursor.execute(
                f"""
                SELECT id, factory_code, factory_name, capacity_month, capacity_value,
                       source_system, created_by, updated_by, created_at, updated_at
                FROM tos_oc_factory_capacity{where_sql}
                ORDER BY capacity_month DESC, factory_code
                LIMIT %s OFFSET %s
                """,
                (*params, page_size, offset),
            )
            items = list(cursor.fetchall())
    return {"items": items, "total": total, "page": page, "page_size": page_size}


def list_all_styles_summary(
    *,
    page: int,
    page_size: int,
    group_by: Sequence[str],
    pack: str | Sequence[str] = "",
    season: str | Sequence[str] = "",
    factory_code: str | Sequence[str] = "",
    factory_name: str | Sequence[str] = "",
    merch: str | Sequence[str] = "",
    month: str | Sequence[str] = "",
    search: str = "",
) -> dict[str, Any]:
    """Aggregate FC quantity over every dimension hidden by the workbook view."""
    ensure_schema()
    dimensions = normalize_all_style_summary_dimensions(group_by)
    where_sql, params = _build_all_styles_filters(
        pack=pack,
        season=season,
        factory_code=factory_code,
        factory_name=factory_name,
        merch=merch,
        month=month,
        search=search,
    )
    group_sql = ", ".join(dimensions)
    group_clause = f" GROUP BY {group_sql}" if group_sql else ""
    order_clause = f" ORDER BY {group_sql}" if group_sql else ""
    select_dimensions = [
        dimension if dimension in dimensions else ("NULL AS fc_month" if dimension == "fc_month" else f"'' AS {dimension}")
        for dimension in _ALL_STYLE_SUMMARY_DIMENSIONS
    ]
    quantity_expression = (
        "CASE WHEN COUNT(fc_quantity) = 0 THEN NULL ELSE SUM(fc_quantity) END AS fc_quantity"
    )
    offset = (page - 1) * page_size

    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            if dimensions:
                cursor.execute(
                    f"SELECT COUNT(*) AS total FROM ("
                    f"SELECT 1 FROM tos_oc_all_styles{where_sql}{group_clause}"
                    f") AS grouped_styles",
                    params,
                )
                total = int((cursor.fetchone() or {}).get("total", 0))
            else:
                cursor.execute(f"SELECT COUNT(*) AS total FROM tos_oc_all_styles{where_sql}", params)
                total = 1 if int((cursor.fetchone() or {}).get("total", 0)) else 0

            items: list[dict[str, Any]] = []
            if total:
                cursor.execute(
                    f"""
                    SELECT {', '.join(select_dimensions)}, {quantity_expression},
                           COUNT(*) AS source_count
                    FROM tos_oc_all_styles{where_sql}{group_clause}{order_clause}
                    LIMIT %s OFFSET %s
                    """,
                    (*params, page_size, offset),
                )
                items = list(cursor.fetchall())

    return {
        "items": items,
        "total": total,
        "page": page,
        "page_size": page_size,
        "group_by": list(dimensions),
    }


def list_factory_capacity_filter_options() -> dict[str, Any]:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT DISTINCT capacity_month FROM tos_oc_factory_capacity "
                "WHERE capacity_month IS NOT NULL ORDER BY capacity_month DESC"
            )
            months = [str(row["capacity_month"]) for row in cursor.fetchall() if row.get("capacity_month")]
    return {"factories": list_factory_directory(), "months": months}


def _select_capacity_by_id(record_id: int) -> dict[str, Any] | None:
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT id, factory_code, factory_name, capacity_month, capacity_value,
                       source_system, created_by, updated_by, created_at, updated_at
                FROM tos_oc_factory_capacity WHERE id = %s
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


def save_factory_capacities_batch(
    *,
    upserts: Sequence[dict[str, Any]],
    delete_ids: Sequence[int],
    actor: str,
) -> dict[str, int]:
    ensure_schema()
    saved_count = 0
    deleted_count = 0
    with mysql_connection() as connection:
        try:
            with connection.cursor() as cursor:
                for item in upserts:
                    record_id = item.get("id")
                    payload = {key: value for key, value in item.items() if key != "id"}
                    if record_id:
                        cursor.execute(
                            """
                            UPDATE tos_oc_factory_capacity
                            SET factory_code = %s, factory_name = %s, capacity_month = %s,
                                capacity_value = %s, source_system = 'manual', updated_by = %s
                            WHERE id = %s
                            """,
                            _capacity_values(payload) + (actor, int(record_id)),
                        )
                    else:
                        cursor.execute(
                            """
                            INSERT INTO tos_oc_factory_capacity
                              (factory_code, factory_name, capacity_month, capacity_value,
                               source_system, created_by, updated_by)
                            VALUES (%s, %s, %s, %s, 'manual', %s, %s)
                            """,
                            _capacity_values(payload) + (actor, actor),
                        )
                    saved_count += 1

                normalized_delete_ids = sorted({int(record_id) for record_id in delete_ids if int(record_id) > 0})
                if normalized_delete_ids:
                    placeholders = ", ".join(["%s"] * len(normalized_delete_ids))
                    cursor.execute(
                        f"DELETE FROM tos_oc_factory_capacity WHERE id IN ({placeholders})",
                        tuple(normalized_delete_ids),
                    )
                    deleted_count = max(0, int(cursor.rowcount))
            connection.commit()
        except Exception:
            connection.rollback()
            raise
    return {"saved_count": saved_count, "deleted_count": deleted_count}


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
                SELECT factory_code, MAX(factory_name) AS factory_name
                FROM (
                  SELECT factory_code, factory_name FROM tos_oc_all_styles WHERE fc_month LIKE %s
                  UNION ALL
                  SELECT factory_code, factory_name FROM tos_oc_factory_capacity WHERE capacity_month LIKE %s
                ) AS factories
                GROUP BY factory_code ORDER BY factory_code
                """,
                (year_prefix, year_prefix),
            )
            factories = list(cursor.fetchall())
            cursor.execute(
                """
                SELECT DISTINCT pack, season
                FROM tos_oc_all_styles
                WHERE pack <> ''
                ORDER BY season, pack
                """
            )
            pack_options = [
                {"pack": str(row["pack"]), "season": str(row.get("season") or "")}
                for row in cursor.fetchall()
            ]
    return {
        "factories": factories,
        "packs": sorted({item["pack"] for item in pack_options}),
        "pack_options": pack_options,
    }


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

    style_clauses = ["fc_month LIKE %s"]
    style_params: list[Any] = [year_prefix]
    capacity_clauses = ["capacity_month LIKE %s"]
    capacity_params: list[Any] = [year_prefix]
    override_clauses = ["order_month LIKE %s"]
    override_params: list[Any] = [year_prefix]
    if factory_values:
        placeholders = ", ".join(["%s"] * len(factory_values))
        style_clauses.append(f"factory_code IN ({placeholders})")
        capacity_clauses.append(f"factory_code IN ({placeholders})")
        override_clauses.append(f"factory_code IN ({placeholders})")
        style_params.extend(factory_values)
        capacity_params.extend(factory_values)
        override_params.extend(factory_values)
    if pack_values:
        placeholders = ", ".join(["%s"] * len(pack_values))
        style_clauses.append(f"pack IN ({placeholders})")
        override_clauses.append(f"pack IN ({placeholders})")
        style_params.extend(pack_values)
        override_params.extend(pack_values)

    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT id, pack, season, working_number, factory_code, factory_name,
                       merch, fc_month, fc_quantity
                FROM tos_oc_all_styles WHERE """ + " AND ".join(style_clauses),
                tuple(style_params),
            )
            styles = list(cursor.fetchall())
            cursor.execute(
                """
                SELECT id, factory_code, factory_name, capacity_month, capacity_value
                FROM tos_oc_factory_capacity WHERE """ + " AND ".join(capacity_clauses),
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
                SELECT factory_code, order_month, pack, status, updated_by, updated_at
                FROM tos_oc_order_status_overrides WHERE """ + " AND ".join(override_clauses),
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


def upsert_status_overrides_batch(items: Sequence[dict[str, Any]], actor: str) -> dict[str, Any]:
    ensure_schema()
    normalized = [
        (
            str(item["factory_code"]).upper(),
            str(item["order_month"]),
            str(item["pack"]).upper(),
            str(item["status"]).upper(),
            actor,
        )
        for item in items
    ]
    with mysql_connection() as connection:
        try:
            with connection.cursor() as cursor:
                cursor.executemany(
                    """
                    INSERT INTO tos_oc_order_status_overrides
                      (factory_code, order_month, pack, status, updated_by)
                    VALUES (%s, %s, %s, %s, %s)
                    ON DUPLICATE KEY UPDATE status = VALUES(status), updated_by = VALUES(updated_by)
                    """,
                    normalized,
                )
            connection.commit()
        except Exception:
            connection.rollback()
            raise
    return {"updated_count": len(normalized), "updated_by": actor}

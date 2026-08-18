from __future__ import annotations

from datetime import date, datetime, timezone
from typing import Any, Callable, Sequence

from utils.mysql_store import ensure_schema, mysql_connection


class OcOptimisticLockError(Exception):
    """批量编辑目标已被其他请求修改。"""


class OcFactoryUnavailableError(ValueError):
    """工厂不存在或未启用。"""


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


def _read_oc_revision(cursor: Any) -> int:
    cursor.execute("SELECT revision FROM tos_oc_data_revision WHERE id = 1")
    row = cursor.fetchone() or {}
    return int(row.get("revision", 0))


def _resolve_active_factory_name(
    cursor: Any,
    factory_code: object,
    cache: dict[str, str] | None = None,
) -> tuple[str, str]:
    normalized_code = str(factory_code or "").strip().upper()
    if cache is not None and normalized_code in cache:
        return normalized_code, cache[normalized_code]
    cursor.execute(
        """
        SELECT factory_code, factory_name
        FROM tos_oc_factories
        WHERE factory_code = %s AND is_active = 1
        """,
        (normalized_code,),
    )
    factory = cursor.fetchone()
    if factory is None:
        raise OcFactoryUnavailableError(normalized_code)
    factory_name = str(factory["factory_name"])
    if cache is not None:
        cache[normalized_code] = factory_name
    return normalized_code, factory_name


def _with_active_factory_name(
    cursor: Any,
    payload: dict[str, Any],
    cache: dict[str, str] | None = None,
) -> dict[str, Any]:
    factory_code, factory_name = _resolve_active_factory_name(
        cursor,
        payload.get("factory_code"),
        cache,
    )
    normalized = dict(payload)
    normalized["factory_code"] = factory_code
    normalized["factory_name"] = factory_name
    return normalized


def _with_update_factory_name(
    cursor: Any,
    payload: dict[str, Any],
    *,
    table: str,
    record_id: int,
    cache: dict[str, str] | None = None,
) -> dict[str, Any]:
    if table not in {"tos_oc_all_styles", "tos_oc_factory_capacity"}:
        raise ValueError("Unsupported OC master data table")
    normalized_code = str(payload.get("factory_code") or "").strip().upper()
    try:
        factory_code, factory_name = _resolve_active_factory_name(
            cursor,
            normalized_code,
            cache,
        )
    except OcFactoryUnavailableError as unavailable_error:
        cursor.execute(
            f"""
            SELECT f.factory_code, f.factory_name
            FROM {table} AS record
            INNER JOIN tos_oc_factories AS f ON f.factory_code = record.factory_code
            WHERE record.id = %s AND record.factory_code = %s AND f.is_active = 0
            FOR UPDATE
            """,
            (record_id, normalized_code),
        )
        historical_factory = cursor.fetchone()
        if historical_factory is None:
            raise unavailable_error
        factory_code = str(historical_factory["factory_code"])
        factory_name = str(historical_factory["factory_name"])

    normalized = dict(payload)
    normalized["factory_code"] = factory_code
    normalized["factory_name"] = factory_name
    return normalized


def _mysql_timestamp(value: Any) -> Any:
    if isinstance(value, datetime) and value.tzinfo is not None:
        return value.astimezone(timezone.utc).replace(tzinfo=None)
    return value


def _record_exists(cursor: Any, table: str, record_id: int) -> bool:
    cursor.execute(f"SELECT id FROM {table} WHERE id = %s", (record_id,))
    return cursor.fetchone() is not None


def _optimistic_record_exists(
    cursor: Any,
    table: str,
    record_id: int,
    expected_updated_at: Any,
) -> bool:
    cursor.execute(
        f"SELECT id FROM {table} WHERE id = %s AND updated_at = %s",
        (record_id, expected_updated_at),
    )
    return cursor.fetchone() is not None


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
                SELECT DISTINCT business_factories.factory_code, f.factory_name
                FROM (
                  SELECT a.factory_code
                  FROM tos_oc_all_styles AS a
                  UNION
                  SELECT c.factory_code
                  FROM tos_oc_factory_capacity AS c
                ) AS business_factories
                INNER JOIN tos_oc_factories AS f
                  ON f.factory_code = business_factories.factory_code
                WHERE f.is_active = 1
                  AND TRIM(business_factories.factory_code) <> ''
                ORDER BY business_factories.factory_code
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
    seasons: Sequence[str] = (),
    packs: Sequence[str] = (),
    factory_codes: Sequence[str] = (),
    months: Sequence[str] = (),
    merchs: Sequence[str] = (),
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
    pack_values = [pack] if isinstance(pack, str) else list(pack)
    season_values = [season] if isinstance(season, str) else list(season)
    factory_code_values = [factory_code] if isinstance(factory_code, str) else list(factory_code)
    factory_name_values = [factory_name] if isinstance(factory_name, str) else list(factory_name)
    merch_values = [merch] if isinstance(merch, str) else list(merch)
    month_values = [month] if isinstance(month, str) else list(month)
    _append_in_filter(
        clauses,
        params,
        "a.season",
        _normalize_filter_values((*seasons, *season_values)),
    )
    _append_in_filter(
        clauses,
        params,
        "a.pack",
        _normalize_filter_values((*packs, *pack_values), uppercase=True),
    )
    _append_in_filter(
        clauses,
        params,
        "a.factory_code",
        _normalize_filter_values((*factory_codes, *factory_code_values), uppercase=True),
    )
    _append_in_filter(
        clauses,
        params,
        "COALESCE(f.factory_name, a.factory_name)",
        _normalize_filter_values(factory_name_values),
    )
    _append_in_filter(
        clauses,
        params,
        "a.fc_month",
        _normalize_filter_values((*months, *month_values)),
    )
    _append_in_filter(
        clauses,
        params,
        "a.merch",
        _normalize_filter_values((*merchs, *merch_values)),
    )
    if search.strip():
        search_value = f"%{search.strip().lower()}%"
        clauses.append(
            "(LOWER(a.pack) LIKE %s "
            "OR LOWER(a.season) LIKE %s "
            "OR LOWER(a.working_number) LIKE %s "
            "OR LOWER(a.factory_code) LIKE %s "
            "OR LOWER(COALESCE(f.factory_name, a.factory_name)) LIKE %s "
            "OR LOWER(a.merch) LIKE %s)"
        )
        params.extend((search_value,) * 6)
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
    factory_codes: Sequence[str] = (),
    months: Sequence[str] = (),
    factory_code: str | Sequence[str] = "",
    factory_name: str | Sequence[str] = "",
    month: str | Sequence[str] = "",
    search: str = "",
) -> tuple[str, tuple[Any, ...]]:
    clauses: list[str] = []
    params: list[Any] = []
    factory_code_values = [factory_code] if isinstance(factory_code, str) else list(factory_code)
    factory_name_values = [factory_name] if isinstance(factory_name, str) else list(factory_name)
    month_values = [month] if isinstance(month, str) else list(month)
    _append_in_filter(
        clauses,
        params,
        "c.factory_code",
        _normalize_filter_values((*factory_codes, *factory_code_values), uppercase=True),
    )
    _append_in_filter(
        clauses,
        params,
        "COALESCE(f.factory_name, c.factory_name)",
        _normalize_filter_values(factory_name_values),
    )
    _append_in_filter(
        clauses,
        params,
        "c.capacity_month",
        _normalize_filter_values((*months, *month_values)),
    )
    if search.strip():
        search_value = f"%{search.strip().lower()}%"
        clauses.append(
            "(LOWER(c.factory_code) LIKE %s "
            "OR LOWER(COALESCE(f.factory_name, c.factory_name)) LIKE %s)"
        )
        params.extend((search_value, search_value))
    return (" WHERE " + " AND ".join(clauses) if clauses else "", tuple(params))


def _normalize_filter_values(
    values: Sequence[str],
    *,
    uppercase: bool = False,
) -> tuple[str, ...]:
    normalized: list[str] = []
    seen: set[str] = set()
    for value in values:
        item = str(value or "").strip()
        if not item:
            continue
        item = item.upper() if uppercase else item
        if item not in seen:
            seen.add(item)
            normalized.append(item)
    return tuple(normalized)


def _append_in_filter(
    clauses: list[str],
    params: list[Any],
    column: str,
    values: Sequence[str],
) -> None:
    if not values:
        return
    placeholders = ", ".join("%s" for _ in values)
    clauses.append(f"{column} IN ({placeholders})")
    params.extend(values)


def list_all_styles(
    *,
    page: int,
    page_size: int,
    seasons: Sequence[str] = (),
    packs: Sequence[str] = (),
    factory_codes: Sequence[str] = (),
    months: Sequence[str] = (),
    merchs: Sequence[str] = (),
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
        seasons=seasons,
        packs=packs,
        factory_codes=factory_codes,
        months=months,
        merchs=merchs,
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
        try:
            with connection.cursor() as cursor:
                normalized = _with_active_factory_name(cursor, payload)
                cursor.execute(
                    """
                    INSERT INTO tos_oc_all_styles
                      (pack, season, working_number, factory_code, factory_name, merch,
                       fc_month, fc_quantity, source_system, created_by, updated_by)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 'manual', %s, %s)
                    """,
                    _all_style_values(normalized) + (actor, actor),
                )
                record_id = int(cursor.lastrowid)
                _increment_oc_revision(cursor)
            connection.commit()
        except Exception:
            connection.rollback()
            raise
    return _select_all_style_by_id(record_id) or {}


def update_all_style(record_id: int, payload: dict[str, Any], actor: str) -> dict[str, Any] | None:
    ensure_schema()
    with mysql_connection() as connection:
        try:
            with connection.cursor() as cursor:
                normalized = _with_update_factory_name(
                    cursor,
                    payload,
                    table="tos_oc_all_styles",
                    record_id=record_id,
                )
                cursor.execute(
                    """
                    UPDATE tos_oc_all_styles
                    SET pack = %s, season = %s, working_number = %s, factory_code = %s,
                        factory_name = %s, merch = %s, fc_month = %s, fc_quantity = %s,
                        source_system = 'manual', updated_by = %s,
                        updated_at = GREATEST(
                            CURRENT_TIMESTAMP,
                            DATE_ADD(updated_at, INTERVAL 1 SECOND)
                        )
                    WHERE id = %s
                    """,
                    _all_style_values(normalized) + (actor, record_id),
                )
                if cursor.rowcount > 0 or _record_exists(
                    cursor,
                    "tos_oc_all_styles",
                    record_id,
                ):
                    _increment_oc_revision(cursor)
            connection.commit()
        except Exception:
            connection.rollback()
            raise
    return _select_all_style_by_id(record_id)


def delete_all_style(record_id: int) -> bool:
    ensure_schema()
    with mysql_connection() as connection:
        try:
            with connection.cursor() as cursor:
                cursor.execute("DELETE FROM tos_oc_all_styles WHERE id = %s", (record_id,))
                deleted = cursor.rowcount > 0
                if deleted:
                    _increment_oc_revision(cursor)
            connection.commit()
        except Exception:
            connection.rollback()
            raise
    return deleted


def save_all_styles_legacy_batch(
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
                        normalized = _with_update_factory_name(
                            cursor,
                            payload,
                            table="tos_oc_all_styles",
                            record_id=int(record_id),
                        )
                        cursor.execute(
                            """
                            UPDATE tos_oc_all_styles
                            SET pack = %s, season = %s, working_number = %s, factory_code = %s,
                                factory_name = %s, merch = %s, fc_month = %s, fc_quantity = %s,
                                source_system = 'manual', updated_by = %s,
                                updated_at = GREATEST(
                                    CURRENT_TIMESTAMP,
                                    DATE_ADD(updated_at, INTERVAL 1 SECOND)
                                )
                            WHERE id = %s
                            """,
                            _all_style_values(normalized) + (actor, int(record_id)),
                        )
                    else:
                        normalized = _with_active_factory_name(cursor, payload)
                        cursor.execute(
                            """
                            INSERT INTO tos_oc_all_styles
                              (pack, season, working_number, factory_code, factory_name, merch,
                               fc_month, fc_quantity, source_system, created_by, updated_by)
                            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 'manual', %s, %s)
                            """,
                            _all_style_values(normalized) + (actor, actor),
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
                if saved_count or deleted_count:
                    _increment_oc_revision(cursor)
            connection.commit()
        except Exception:
            connection.rollback()
            raise
    return {"saved_count": saved_count, "deleted_count": deleted_count}


def _list_all_style_filter_options_from_legacy_directory() -> dict[str, Any]:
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


def _list_factory_directory_from_legacy_table() -> list[dict[str, Any]]:
    return _list_all_style_filter_options_from_legacy_directory()["factories"]


def _create_factory_directory_in_legacy_table(payload: dict[str, Any], actor: str) -> dict[str, Any]:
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


def _save_factory_directory_batch_in_legacy_table(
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


def _update_factory_directory_in_legacy_table(
    factory_code: str,
    factory_name: str,
    actor: str,
) -> dict[str, Any] | None:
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


def _delete_factory_directory_from_legacy_table(factory_code: str) -> dict[str, Any]:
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


def list_all_style_filter_options() -> dict[str, Any]:
    options = get_oc_master_filter_options()
    return {
        "packs": options["packs"],
        "seasons": options["seasons"],
        "merches": options["merchs"],
        "months": options["months"],
        "factories": options["factories"],
    }


def list_factory_directory() -> list[dict[str, Any]]:
    return list_oc_factories(include_inactive=False)


def create_factory_directory(payload: dict[str, Any], actor: str) -> dict[str, Any]:
    return create_oc_factory(payload, actor)


def save_factory_directory_batch(
    payloads: Sequence[dict[str, Any]],
    actor: str,
) -> dict[str, Any]:
    ensure_schema()
    normalized_by_code = {
        str(payload["factory_code"]).strip().upper(): str(payload["factory_name"]).strip()
        for payload in payloads
        if str(payload.get("factory_code") or "").strip()
        and str(payload.get("factory_name") or "").strip()
    }
    items = [
        {"factory_code": code, "factory_name": name}
        for code, name in normalized_by_code.items()
    ]
    if not items:
        return {"items": [], "saved_count": 0}

    with mysql_connection() as connection:
        try:
            with connection.cursor() as cursor:
                cursor.executemany(
                    """
                    INSERT INTO tos_oc_factories
                      (factory_code, factory_name, created_by, updated_by)
                    VALUES (%s, %s, %s, %s)
                    ON DUPLICATE KEY UPDATE
                      factory_name = VALUES(factory_name),
                      updated_by = VALUES(updated_by)
                    """,
                    [
                        (item["factory_code"], item["factory_name"], actor, actor)
                        for item in items
                    ],
                )
                _increment_oc_revision(cursor)
            connection.commit()
        except Exception:
            connection.rollback()
            raise
    return {"items": items, "saved_count": len(items)}


def update_factory_directory(
    factory_code: str,
    factory_name: str,
    actor: str,
) -> dict[str, Any] | None:
    return update_oc_factory(factory_code, factory_name, actor)


def delete_factory_directory(factory_code: str) -> dict[str, Any]:
    ensure_schema()
    normalized_code = str(factory_code).strip().upper()
    with mysql_connection() as connection:
        try:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT
                      (SELECT COUNT(*) FROM tos_oc_all_styles WHERE factory_code = %s)
                        AS all_styles_count,
                      (SELECT COUNT(*) FROM tos_oc_factory_capacity WHERE factory_code = %s)
                        AS capacity_count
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
                    "DELETE FROM tos_oc_factories WHERE factory_code = %s",
                    (normalized_code,),
                )
                deleted = cursor.rowcount > 0
                if deleted:
                    _increment_oc_revision(cursor)
            connection.commit()
        except Exception:
            connection.rollback()
            raise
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
    factory_codes: Sequence[str] = (),
    months: Sequence[str] = (),
    factory_code: str | Sequence[str] = "",
    factory_name: str | Sequence[str] = "",
    month: str | Sequence[str] = "",
    search: str = "",
) -> dict[str, Any]:
    ensure_schema()
    where_sql, params = _build_capacity_filters(
        factory_codes=factory_codes,
        months=months,
        factory_code=factory_code,
        factory_name=factory_name,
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
                ORDER BY c.factory_code ASC, c.capacity_month ASC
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
    dimension_expressions = {
        "pack": "a.pack",
        "season": "a.season",
        "working_number": "a.working_number",
        "factory_code": "a.factory_code",
        "factory_name": "COALESCE(f.factory_name, a.factory_name)",
        "merch": "a.merch",
        "fc_month": "a.fc_month",
    }
    group_sql = ", ".join(dimension_expressions[dimension] for dimension in dimensions)
    group_clause = f" GROUP BY {group_sql}" if group_sql else ""
    order_clause = f" ORDER BY {group_sql}" if group_sql else ""
    select_dimensions = [
        (
            f"{dimension_expressions[dimension]} AS {dimension}"
            if dimension in dimensions
            else ("NULL AS fc_month" if dimension == "fc_month" else f"'' AS {dimension}")
        )
        for dimension in _ALL_STYLE_SUMMARY_DIMENSIONS
    ]
    quantity_expression = (
        "CASE WHEN COUNT(a.fc_quantity) = 0 THEN NULL "
        "ELSE SUM(a.fc_quantity) END AS fc_quantity"
    )
    offset = (page - 1) * page_size

    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            if dimensions:
                cursor.execute(
                    f"SELECT COUNT(*) AS total FROM ("
                    "SELECT 1 FROM tos_oc_all_styles AS a "
                    "LEFT JOIN tos_oc_factories AS f ON f.factory_code = a.factory_code"
                    f"{where_sql}{group_clause}"
                    f") AS grouped_styles",
                    params,
                )
                total = int((cursor.fetchone() or {}).get("total", 0))
            else:
                cursor.execute(
                    "SELECT COUNT(*) AS total FROM tos_oc_all_styles AS a "
                    "LEFT JOIN tos_oc_factories AS f ON f.factory_code = a.factory_code"
                    f"{where_sql}",
                    params,
                )
                total = 1 if int((cursor.fetchone() or {}).get("total", 0)) else 0

            items: list[dict[str, Any]] = []
            if total:
                cursor.execute(
                    f"""
                    SELECT {', '.join(select_dimensions)}, {quantity_expression},
                           COUNT(*) AS source_count
                    FROM tos_oc_all_styles AS a
                    LEFT JOIN tos_oc_factories AS f ON f.factory_code = a.factory_code
                    {where_sql}{group_clause}{order_clause}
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
        try:
            with connection.cursor() as cursor:
                normalized = _with_active_factory_name(cursor, payload)
                cursor.execute(
                    """
                    INSERT INTO tos_oc_factory_capacity
                      (factory_code, factory_name, capacity_month, capacity_value,
                       source_system, created_by, updated_by)
                    VALUES (%s, %s, %s, %s, 'manual', %s, %s)
                    """,
                    _capacity_values(normalized) + (actor, actor),
                )
                record_id = int(cursor.lastrowid)
                _increment_oc_revision(cursor)
            connection.commit()
        except Exception:
            connection.rollback()
            raise
    return _select_capacity_by_id(record_id) or {}


def update_factory_capacity(record_id: int, payload: dict[str, Any], actor: str) -> dict[str, Any] | None:
    ensure_schema()
    with mysql_connection() as connection:
        try:
            with connection.cursor() as cursor:
                normalized = _with_update_factory_name(
                    cursor,
                    payload,
                    table="tos_oc_factory_capacity",
                    record_id=record_id,
                )
                cursor.execute(
                    """
                    UPDATE tos_oc_factory_capacity
                    SET factory_code = %s, factory_name = %s, capacity_month = %s,
                        capacity_value = %s, source_system = 'manual', updated_by = %s,
                        updated_at = GREATEST(
                            CURRENT_TIMESTAMP,
                            DATE_ADD(updated_at, INTERVAL 1 SECOND)
                        )
                    WHERE id = %s
                    """,
                    _capacity_values(normalized) + (actor, record_id),
                )
                if cursor.rowcount > 0 or _record_exists(
                    cursor,
                    "tos_oc_factory_capacity",
                    record_id,
                ):
                    _increment_oc_revision(cursor)
            connection.commit()
        except Exception:
            connection.rollback()
            raise
    return _select_capacity_by_id(record_id)


def delete_factory_capacity(record_id: int) -> bool:
    ensure_schema()
    with mysql_connection() as connection:
        try:
            with connection.cursor() as cursor:
                cursor.execute("DELETE FROM tos_oc_factory_capacity WHERE id = %s", (record_id,))
                deleted = cursor.rowcount > 0
                if deleted:
                    _increment_oc_revision(cursor)
            connection.commit()
        except Exception:
            connection.rollback()
            raise
    return deleted


def save_factory_capacities_legacy_batch(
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
                        normalized = _with_update_factory_name(
                            cursor,
                            payload,
                            table="tos_oc_factory_capacity",
                            record_id=int(record_id),
                        )
                        cursor.execute(
                            """
                            UPDATE tos_oc_factory_capacity
                            SET factory_code = %s, factory_name = %s, capacity_month = %s,
                                capacity_value = %s, source_system = 'manual', updated_by = %s,
                                updated_at = GREATEST(
                                    CURRENT_TIMESTAMP,
                                    DATE_ADD(updated_at, INTERVAL 1 SECOND)
                                )
                            WHERE id = %s
                            """,
                            _capacity_values(normalized) + (actor, int(record_id)),
                        )
                    else:
                        normalized = _with_active_factory_name(cursor, payload)
                        cursor.execute(
                            """
                            INSERT INTO tos_oc_factory_capacity
                              (factory_code, factory_name, capacity_month, capacity_value,
                               source_system, created_by, updated_by)
                            VALUES (%s, %s, %s, %s, 'manual', %s, %s)
                            """,
                            _capacity_values(normalized) + (actor, actor),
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
                if saved_count or deleted_count:
                    _increment_oc_revision(cursor)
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


def save_all_styles_batch(
    request: dict[str, Any],
    actor: str,
) -> dict[str, int]:
    return _save_master_data_batch(
        request=request,
        actor=actor,
        table="tos_oc_all_styles",
        insert_sql="""
            INSERT INTO tos_oc_all_styles
              (pack, season, working_number, factory_code, factory_name, merch,
               fc_month, fc_quantity, source_system, created_by, updated_by)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 'manual', %s, %s)
        """,
        update_sql="""
            UPDATE tos_oc_all_styles
            SET pack = %s, season = %s, working_number = %s, factory_code = %s,
                factory_name = %s, merch = %s, fc_month = %s, fc_quantity = %s,
                source_system = 'manual', updated_by = %s,
                updated_at = GREATEST(
                    CURRENT_TIMESTAMP,
                    DATE_ADD(updated_at, INTERVAL 1 SECOND)
                )
            WHERE id = %s AND updated_at = %s
        """,
        delete_sql="DELETE FROM tos_oc_all_styles WHERE id = %s AND updated_at = %s",
        value_builder=_all_style_values,
    )


def save_factory_capacities_batch(
    request: dict[str, Any],
    actor: str,
) -> dict[str, int]:
    return _save_master_data_batch(
        request=request,
        actor=actor,
        table="tos_oc_factory_capacity",
        insert_sql="""
            INSERT INTO tos_oc_factory_capacity
              (factory_code, factory_name, capacity_month, capacity_value,
               source_system, created_by, updated_by)
            VALUES (%s, %s, %s, %s, 'manual', %s, %s)
        """,
        update_sql="""
            UPDATE tos_oc_factory_capacity
            SET factory_code = %s, factory_name = %s, capacity_month = %s,
                capacity_value = %s, source_system = 'manual', updated_by = %s,
                updated_at = GREATEST(
                    CURRENT_TIMESTAMP,
                    DATE_ADD(updated_at, INTERVAL 1 SECOND)
                )
            WHERE id = %s AND updated_at = %s
        """,
        delete_sql=(
            "DELETE FROM tos_oc_factory_capacity "
            "WHERE id = %s AND updated_at = %s"
        ),
        value_builder=_capacity_values,
    )


def _save_master_data_batch(
    *,
    request: dict[str, Any],
    actor: str,
    table: str,
    insert_sql: str,
    update_sql: str,
    delete_sql: str,
    value_builder: Callable[[dict[str, Any]], tuple[Any, ...]],
) -> dict[str, int]:
    ensure_schema()
    creates = list(request.get("creates", []))
    updates = list(request.get("updates", []))
    deletes = list(request.get("deletes", []))
    with mysql_connection() as connection:
        try:
            with connection.cursor() as cursor:
                factory_names: dict[str, str] = {}
                for item in creates:
                    values = _with_active_factory_name(
                        cursor,
                        item["values"],
                        factory_names,
                    )
                    cursor.execute(
                        insert_sql,
                        value_builder(values) + (actor, actor),
                    )
                for item in updates:
                    values = _with_update_factory_name(
                        cursor,
                        item["values"],
                        table=table,
                        record_id=item["id"],
                        cache=factory_names,
                    )
                    expected_updated_at = _mysql_timestamp(item["expected_updated_at"])
                    cursor.execute(
                        update_sql,
                        value_builder(values)
                        + (
                            actor,
                            item["id"],
                            expected_updated_at,
                        ),
                    )
                    if cursor.rowcount != 1 and not _optimistic_record_exists(
                        cursor,
                        table,
                        item["id"],
                        expected_updated_at,
                    ):
                        raise OcOptimisticLockError(item["id"])
                for item in deletes:
                    cursor.execute(
                        delete_sql,
                        (item["id"], _mysql_timestamp(item["expected_updated_at"])),
                    )
                    if cursor.rowcount != 1:
                        raise OcOptimisticLockError(item["id"])
                _increment_oc_revision(cursor)
                revision = _read_oc_revision(cursor)
            connection.commit()
        except Exception:
            connection.rollback()
            raise
    return {
        "created": len(creates),
        "updated": len(updates),
        "deleted": len(deletes),
        "revision": revision,
    }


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
    sql = """
        INSERT INTO tos_oc_all_styles
          (pack, season, working_number, factory_code, factory_name, merch,
           fc_month, fc_quantity, source_system, created_by, updated_by)
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 'excel', %s, %s)
        ON DUPLICATE KEY UPDATE
          season = VALUES(season), factory_name = VALUES(factory_name),
          merch = VALUES(merch), fc_quantity = VALUES(fc_quantity),
          source_system = 'excel', updated_by = VALUES(updated_by),
          updated_at = GREATEST(
              CURRENT_TIMESTAMP,
              DATE_ADD(updated_at, INTERVAL 1 SECOND)
          )
    """
    return _bulk_upsert_master_data(
        batch_id=batch_id,
        import_type="all_styles",
        source_file_name=source_file_name,
        source_file_sha256=source_file_sha256,
        rows=rows,
        sql=sql,
        value_builder=_all_style_values,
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
    sql = """
        INSERT INTO tos_oc_factory_capacity
          (factory_code, factory_name, capacity_month, capacity_value,
           source_system, created_by, updated_by)
        VALUES (%s, %s, %s, %s, 'excel', %s, %s)
        ON DUPLICATE KEY UPDATE
          factory_name = VALUES(factory_name), capacity_value = VALUES(capacity_value),
          source_system = 'excel', updated_by = VALUES(updated_by),
          updated_at = GREATEST(
              CURRENT_TIMESTAMP,
              DATE_ADD(updated_at, INTERVAL 1 SECOND)
          )
    """
    return _bulk_upsert_master_data(
        batch_id=batch_id,
        import_type="factory_capacity",
        source_file_name=source_file_name,
        source_file_sha256=source_file_sha256,
        rows=rows,
        sql=sql,
        value_builder=_capacity_values,
        imported_by=imported_by,
    )


def _bulk_upsert_master_data(
    *,
    batch_id: str,
    import_type: str,
    source_file_name: str,
    source_file_sha256: str,
    rows: Sequence[dict[str, Any]],
    sql: str,
    value_builder: Callable[[dict[str, Any]], tuple[Any, ...]],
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
                    ON DUPLICATE KEY UPDATE batch_id = batch_id
                    """,
                    (
                        batch_id,
                        import_type,
                        source_file_name,
                        source_file_sha256,
                        len(rows),
                        len(rows),
                        imported_by,
                    ),
                )
                if cursor.rowcount != 1:
                    cursor.execute(
                        """
                        SELECT batch_id, imported_count
                        FROM tos_oc_import_batches
                        WHERE import_type = %s AND source_file_sha256 = %s
                        FOR UPDATE
                        """,
                        (import_type, source_file_sha256),
                    )
                    duplicate = cursor.fetchone()
                    if duplicate is None:
                        raise RuntimeError("OC import batch deduplication failed")
                    return {
                        "batch_id": duplicate["batch_id"],
                        "imported_count": int(duplicate.get("imported_count", 0)),
                        "duplicate": True,
                    }
                factory_names: dict[str, str] = {}
                values = [
                    value_builder(
                        _with_active_factory_name(cursor, row, factory_names)
                    )
                    + (imported_by, imported_by)
                    for row in rows
                ]
                if values:
                    cursor.executemany(sql, list(values))
                _increment_oc_revision(cursor)
            connection.commit()
        except Exception:
            connection.rollback()
            raise
    return {"batch_id": batch_id, "imported_count": len(rows), "duplicate": False}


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
                    SELECT batch_id, imported_count
                    FROM tos_oc_import_batches
                    WHERE import_type = 'release_orders' AND source_file_sha256 = %s
                    FOR UPDATE
                    """,
                    (source_file_sha256,),
                )
                duplicate = cursor.fetchone()
                if duplicate is not None:
                    return {
                        "batch_id": duplicate["batch_id"],
                        "imported_count": int(duplicate.get("imported_count", 0)),
                        "duplicate": True,
                    }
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
                _increment_oc_revision(cursor)
            connection.commit()
        except Exception:
            connection.rollback()
            raise
    return {"batch_id": batch_id, "imported_count": len(release_values), "duplicate": False}


def list_oc_filter_options(
    year: int,
    seasons: Sequence[str] = (),
) -> dict[str, Any]:
    ensure_schema()
    year_prefix = f"{year:04d}-%"
    season_values = [
        str(season).strip().upper()
        for season in seasons
        if str(season).strip()
    ]
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT business_factories.factory_code,
                       COALESCE(f.factory_name, MAX(business_factories.factory_name)) AS factory_name
                FROM (
                  SELECT a.factory_code, a.factory_name
                  FROM tos_oc_all_styles AS a
                  WHERE (a.fc_month LIKE %s OR
                         (a.fc_month IS NULL AND a.fc_quantity IS NULL))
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
                SELECT DISTINCT a.season
                FROM tos_oc_all_styles AS a
                INNER JOIN tos_oc_factories AS f ON f.factory_code = a.factory_code
                WHERE (a.fc_month LIKE %s OR
                       (a.fc_month IS NULL AND a.fc_quantity IS NULL))
                  AND f.is_active = 1
                ORDER BY a.season
                """,
                (year_prefix,),
            )
            available_seasons = [str(row["season"]) for row in cursor.fetchall()]
            pack_clauses = [
                "(a.fc_month LIKE %s OR "
                "(a.fc_month IS NULL AND a.fc_quantity IS NULL))",
                "f.is_active = 1",
            ]
            pack_params: list[Any] = [year_prefix]
            if season_values:
                placeholders = ", ".join(["%s"] * len(season_values))
                pack_clauses.append(f"a.season IN ({placeholders})")
                pack_params.extend(season_values)
            cursor.execute(
                """
                SELECT DISTINCT a.season, a.pack
                FROM tos_oc_all_styles AS a
                INNER JOIN tos_oc_factories AS f ON f.factory_code = a.factory_code
                WHERE """
                + " AND ".join(pack_clauses)
                + " ORDER BY a.season, a.pack",
                tuple(pack_params),
            )
            packs = [
                {"season": str(row["season"]), "pack": str(row["pack"])}
                for row in cursor.fetchall()
            ]
            cursor.execute(
                """
                SELECT DISTINCT business_months.month
                FROM (
                  SELECT a.fc_month AS month
                  FROM tos_oc_all_styles AS a
                  INNER JOIN tos_oc_factories AS f
                    ON f.factory_code = a.factory_code AND f.is_active = 1
                  WHERE a.fc_month LIKE %s
                  UNION
                  SELECT c.capacity_month AS month
                  FROM tos_oc_factory_capacity AS c
                  INNER JOIN tos_oc_factories AS f
                    ON f.factory_code = c.factory_code AND f.is_active = 1
                  WHERE c.capacity_month LIKE %s
                ) AS business_months
                ORDER BY business_months.month
                """,
                (year_prefix, year_prefix),
            )
            months = [str(row["month"]) for row in cursor.fetchall()]
    return {
        "factories": factories,
        "seasons": available_seasons,
        "packs": sorted({item["pack"] for item in packs}),
        "pack_options": packs,
        "months": months,
    }


def load_oc_calculation_inputs(
    *,
    year: int,
    factory_codes: Sequence[str] = (),
    seasons: Sequence[str] = (),
    packs: Sequence[str] = (),
    months: Sequence[str] = (),
) -> dict[str, list[dict[str, Any]]]:
    ensure_schema()
    year_prefix = f"{year:04d}-%"
    month_values = [month for month in months if month]

    style_clauses = [
        "(a.fc_month LIKE %s OR "
        "(a.fc_month IS NULL AND a.fc_quantity IS NULL))"
    ]
    style_params: list[Any] = [year_prefix]
    capacity_clauses = ["c.capacity_month LIKE %s"]
    capacity_params: list[Any] = [year_prefix]
    override_clauses = ["o.order_month LIKE %s"]
    override_params: list[Any] = [year_prefix]
    factory_values = [code.upper() for code in factory_codes if code]
    pack_values = [pack.upper() for pack in packs if pack]
    if factory_values:
        placeholders = ", ".join(["%s"] * len(factory_values))
        capacity_clauses.append(f"c.factory_code IN ({placeholders})")
        override_clauses.append(f"o.factory_code IN ({placeholders})")
        capacity_params.extend(factory_values)
        override_params.extend(factory_values)
    if pack_values:
        placeholders = ", ".join(["%s"] * len(pack_values))
        override_clauses.append(f"o.pack IN ({placeholders})")
        override_params.extend(pack_values)
    if month_values:
        placeholders = ", ".join(["%s"] * len(month_values))
        capacity_clauses.append(f"c.capacity_month IN ({placeholders})")
        override_clauses.append(f"o.order_month IN ({placeholders})")
        capacity_params.extend(month_values)
        override_params.extend(month_values)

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


def save_status_overrides_batch(
    cells: Sequence[dict[str, Any]],
    actor: str,
) -> dict[str, int]:
    if not cells or len(cells) > 1000:
        raise ValueError("状态覆盖批量操作必须包含 1 到 1000 格。")

    upsert_values: list[tuple[Any, ...]] = []
    delete_values: list[tuple[Any, ...]] = []
    for cell in cells:
        key = (
            str(cell["factory_code"]).strip().upper(),
            str(cell["order_month"]).strip(),
            str(cell["pack"]).strip().upper(),
        )
        status = cell.get("status")
        if status is None:
            delete_values.append(key)
            continue
        normalized_status = str(status).strip().upper()
        if normalized_status not in {"Y", "N"}:
            raise ValueError("状态覆盖值只能是 Y、N 或 null。")
        upsert_values.append((*key, normalized_status, actor))

    ensure_schema()
    with mysql_connection() as connection:
        try:
            with connection.cursor() as cursor:
                if upsert_values:
                    cursor.executemany(
                        """
                        INSERT INTO tos_oc_order_status_overrides
                          (factory_code, order_month, pack, status, updated_by)
                        VALUES (%s, %s, %s, %s, %s)
                        ON DUPLICATE KEY UPDATE
                          status = VALUES(status), updated_by = VALUES(updated_by)
                        """,
                        upsert_values,
                    )
                if delete_values:
                    cursor.executemany(
                        """
                        DELETE FROM tos_oc_order_status_overrides
                        WHERE factory_code = %s AND order_month = %s AND pack = %s
                        """,
                        delete_values,
                    )
                _increment_oc_revision(cursor)
                revision = _read_oc_revision(cursor)
            connection.commit()
        except Exception:
            connection.rollback()
            raise
    return {
        "updated": len(upsert_values),
        "deleted": len(delete_values),
        "revision": revision,
    }


def upsert_status_override(payload: dict[str, Any], actor: str) -> dict[str, Any]:
    save_status_overrides_batch([payload], actor)
    return {
        "factory_code": str(payload["factory_code"]).strip().upper(),
        "order_month": str(payload["order_month"]).strip(),
        "pack": str(payload["pack"]).strip().upper(),
        "status": str(payload["status"]).strip().upper(),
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

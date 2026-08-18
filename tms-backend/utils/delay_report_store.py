"""MySQL persistence for the Delay Report ledger and import mappings."""

from __future__ import annotations

import json
from typing import Any, Mapping, Sequence

from modules.delay_report_module import DELAY_REPORT_FIELDS
from utils.mysql_store import ensure_schema, mysql_connection


class DelayReportOptimisticLockError(Exception):
    """目标记录已经被其他请求修改。"""


BUSINESS_COLUMNS: tuple[str, ...] = tuple(field.key for field in DELAY_REPORT_FIELDS)
MATCH_FIELD_ALLOWLIST = frozenset(BUSINESS_COLUMNS)
SORT_COLUMN_ALLOWLIST = frozenset({"updated_at", "created_at", "po_number", "factory_code", "new_podd", "t2_name"})


def _normalize_values(values: Sequence[str]) -> tuple[str, ...]:
    result: list[str] = []
    seen: set[str] = set()
    for value in values:
        item = str(value or "").strip()
        if item and item not in seen:
            result.append(item)
            seen.add(item)
    return tuple(result)


def _append_in_filter(
    clauses: list[str],
    params: list[Any],
    column: str,
    values: Sequence[str],
) -> None:
    normalized = _normalize_values(values)
    if not normalized:
        return
    clauses.append(f"{column} IN ({', '.join('%s' for _ in normalized)})")
    params.extend(normalized)


def _build_delay_report_filters(
    *,
    search: str = "",
    factory_codes: Sequence[str] = (),
    po_numbers: Sequence[str] = (),
    new_podd_from: str | None = None,
    new_podd_to: str | None = None,
    t2_names: Sequence[str] = (),
    supplier_confirmed: Sequence[str] = (),
) -> tuple[str, tuple[Any, ...]]:
    clauses: list[str] = []
    params: list[Any] = []
    if search.strip():
        needle = f"%{search.strip().lower()}%"
        searchable_columns = (
            "d.po_number",
            "d.factory_code",
            "d.ticket_number",
            "d.working_number",
            "d.t2_name",
            "d.tms_merchandiser",
        )
        clauses.append("(" + " OR ".join(f"LOWER({column}) LIKE %s" for column in searchable_columns) + ")")
        params.extend(needle for _ in searchable_columns)
    _append_in_filter(clauses, params, "d.factory_code", factory_codes)
    _append_in_filter(clauses, params, "d.po_number", po_numbers)
    _append_in_filter(clauses, params, "d.t2_name", t2_names)
    _append_in_filter(clauses, params, "d.supplier_confirmed", supplier_confirmed)
    if new_podd_from and new_podd_to:
        clauses.append("d.new_podd BETWEEN %s AND %s")
        params.extend((new_podd_from, new_podd_to))
    elif new_podd_from:
        clauses.append("d.new_podd >= %s")
        params.append(new_podd_from)
    elif new_podd_to:
        clauses.append("d.new_podd <= %s")
        params.append(new_podd_to)
    return (" WHERE " + " AND ".join(clauses) if clauses else "", tuple(params))


def list_delay_reports(
    *,
    page: int,
    page_size: int,
    search: str = "",
    factory_codes: Sequence[str] = (),
    po_numbers: Sequence[str] = (),
    new_podd_from: str | None = None,
    new_podd_to: str | None = None,
    t2_names: Sequence[str] = (),
    supplier_confirmed: Sequence[str] = (),
    sort_by: str = "updated_at",
    sort_order: str = "desc",
) -> dict[str, Any]:
    ensure_schema()
    if sort_by not in SORT_COLUMN_ALLOWLIST:
        raise ValueError("排序字段无效")
    normalized_sort_order = sort_order.lower()
    if normalized_sort_order not in {"asc", "desc"}:
        raise ValueError("排序方向无效")
    where_sql, params = _build_delay_report_filters(
        search=search,
        factory_codes=factory_codes,
        po_numbers=po_numbers,
        new_podd_from=new_podd_from,
        new_podd_to=new_podd_to,
        t2_names=t2_names,
        supplier_confirmed=supplier_confirmed,
    )
    offset = (page - 1) * page_size
    selected_columns = ", ".join(("id", *BUSINESS_COLUMNS, "row_version", "created_at", "updated_at"))
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(f"SELECT COUNT(*) AS total FROM tos_delay_reports AS d{where_sql}", params)
            total = int((cursor.fetchone() or {}).get("total", 0))
            cursor.execute(
                f"""
                SELECT {selected_columns}
                FROM tos_delay_reports AS d{where_sql}
                ORDER BY d.{sort_by} {normalized_sort_order.upper()}, d.id DESC
                LIMIT %s OFFSET %s
                """,
                (*params, page_size, offset),
            )
            items = list(cursor.fetchall())
    return {"items": items, "total": total, "page": page, "page_size": page_size}


def list_delay_report_filter_options() -> dict[str, list[str]]:
    ensure_schema()
    queries = {
        "factory_codes": "factory_code",
        "po_numbers": "po_number",
        "t2_names": "t2_name",
        "supplier_confirmed": "supplier_confirmed",
    }
    result: dict[str, list[str]] = {}
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            for key, column in queries.items():
                cursor.execute(
                    f"SELECT DISTINCT {column} AS value FROM tos_delay_reports WHERE {column} IS NOT NULL AND {column} <> '' ORDER BY {column} LIMIT 1000"
                )
                result[key] = [str(row["value"]) for row in cursor.fetchall()]
    return result


def _row_values(payload: Mapping[str, Any]) -> tuple[Any, ...]:
    values: list[Any] = []
    for column in BUSINESS_COLUMNS:
        value = payload.get(column)
        if column == "supplier_confirmed" and value in (None, ""):
            value = "Null"
        values.append(value)
    return tuple(values)


_INSERT_COLUMNS = ", ".join(BUSINESS_COLUMNS)
_INSERT_PLACEHOLDERS = ", ".join("%s" for _ in BUSINESS_COLUMNS)
_UPDATE_ASSIGNMENTS = ", ".join(f"{column} = %s" for column in BUSINESS_COLUMNS)


def _insert_row(cursor: Any, values: Mapping[str, Any], actor: str, *, source_system: str, batch_id: str | None) -> int:
    cursor.execute(
        f"""
        INSERT INTO tos_delay_reports
          ({_INSERT_COLUMNS}, import_batch_id, source_system, created_by, updated_by)
        VALUES ({_INSERT_PLACEHOLDERS}, %s, %s, %s, %s)
        """,
        _row_values(values) + (batch_id, source_system, actor, actor),
    )
    return int(cursor.lastrowid)


def save_delay_report_batch(request: Mapping[str, Any], actor: str) -> dict[str, int]:
    ensure_schema()
    creates = list(request.get("creates", []))
    updates = list(request.get("updates", []))
    deletes = list(request.get("deletes", []))
    with mysql_connection() as connection:
        try:
            with connection.cursor() as cursor:
                for item in creates:
                    values = item.get("values", item)
                    _insert_row(cursor, values, actor, source_system="manual", batch_id=None)
                for item in updates:
                    cursor.execute(
                        f"""
                        UPDATE tos_delay_reports
                        SET {_UPDATE_ASSIGNMENTS}, updated_by = %s,
                            row_version = row_version + 1,
                            updated_at = GREATEST(CURRENT_TIMESTAMP, DATE_ADD(updated_at, INTERVAL 1 SECOND))
                        WHERE id = %s AND row_version = %s
                        """,
                        _row_values(item["values"])
                        + (actor, int(item["id"]), int(item["expected_row_version"])),
                    )
                    if cursor.rowcount != 1:
                        raise DelayReportOptimisticLockError(int(item["id"]))
                for item in deletes:
                    cursor.execute(
                        "DELETE FROM tos_delay_reports WHERE id = %s AND row_version = %s",
                        (int(item["id"]), int(item["expected_row_version"])),
                    )
                    if cursor.rowcount != 1:
                        raise DelayReportOptimisticLockError(int(item["id"]))
            connection.commit()
        except Exception:
            connection.rollback()
            raise
    return {"created": len(creates), "updated": len(updates), "deleted": len(deletes)}


def _validate_match_fields(match_fields: Sequence[str], duplicate_mode: str) -> tuple[str, ...]:
    normalized = tuple(dict.fromkeys(str(field) for field in match_fields))
    if duplicate_mode not in {"append", "update", "skip"}:
        raise ValueError("重复数据处理方式无效")
    if duplicate_mode == "append":
        return ()
    if not normalized or any(field not in MATCH_FIELD_ALLOWLIST for field in normalized):
        raise ValueError("匹配字段无效")
    return normalized


def _find_existing_rows(cursor: Any, row: Mapping[str, Any], match_fields: Sequence[str]) -> list[dict[str, Any]]:
    where_sql = " AND ".join(f"{field} <=> %s" for field in match_fields)
    cursor.execute(
        f"SELECT id FROM tos_delay_reports WHERE {where_sql} LIMIT 2 FOR UPDATE",
        tuple(row.get(field) for field in match_fields),
    )
    return list(cursor.fetchall())


def commit_delay_report_import(
    *,
    rows: Sequence[Mapping[str, Any]],
    duplicate_mode: str,
    match_fields: Sequence[str],
    import_metadata: Mapping[str, Any],
    actor: str,
) -> dict[str, Any]:
    validated_match_fields = _validate_match_fields(match_fields, duplicate_mode)
    ensure_schema()
    batch_id = str(import_metadata["batch_id"])
    created = 0
    updated = 0
    skipped = 0
    with mysql_connection() as connection:
        try:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    INSERT INTO tos_delay_report_import_batches
                      (batch_id, source_file_name, source_file_sha256, sheet_name,
                       header_row, mapping_json, duplicate_mode, match_fields_json,
                       status, total_count, imported_by)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 'processing', %s, %s)
                    """,
                    (
                        batch_id,
                        str(import_metadata["source_file_name"]),
                        str(import_metadata["source_file_sha256"]),
                        str(import_metadata["sheet_name"]),
                        int(import_metadata["header_row"]),
                        json.dumps(import_metadata["mapping"], ensure_ascii=False, sort_keys=True),
                        duplicate_mode,
                        json.dumps(validated_match_fields, ensure_ascii=False),
                        len(rows),
                        actor,
                    ),
                )
                for row in rows:
                    existing_rows = _find_existing_rows(cursor, row, validated_match_fields) if validated_match_fields else []
                    if len(existing_rows) > 1:
                        raise ValueError("匹配字段对应多条现有记录，请先清理台账")
                    if existing_rows and duplicate_mode == "skip":
                        skipped += 1
                        continue
                    if existing_rows and duplicate_mode == "update":
                        cursor.execute(
                            f"""
                            UPDATE tos_delay_reports
                            SET {_UPDATE_ASSIGNMENTS}, import_batch_id = %s,
                                source_system = 'excel', updated_by = %s,
                                row_version = row_version + 1,
                                updated_at = GREATEST(CURRENT_TIMESTAMP, DATE_ADD(updated_at, INTERVAL 1 SECOND))
                            WHERE id = %s
                            """,
                            _row_values(row) + (batch_id, actor, int(existing_rows[0]["id"])),
                        )
                        updated += 1
                    else:
                        _insert_row(cursor, row, actor, source_system="excel", batch_id=batch_id)
                        created += 1
                cursor.execute(
                    """
                    UPDATE tos_delay_report_import_batches
                    SET status = 'completed', created_count = %s, updated_count = %s,
                        skipped_count = %s, completed_at = CURRENT_TIMESTAMP
                    WHERE batch_id = %s
                    """,
                    (created, updated, skipped, batch_id),
                )
            connection.commit()
        except Exception:
            connection.rollback()
            raise
    return {"batch_id": batch_id, "created": created, "updated": updated, "skipped": skipped}


def list_mapping_profiles() -> list[dict[str, Any]]:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT id, profile_name, sheet_name, header_row, header_fingerprint,
                       mapping_json, created_at, updated_at
                FROM tos_delay_report_mapping_profiles
                ORDER BY profile_name
                """
            )
            profiles = list(cursor.fetchall())
    for profile in profiles:
        raw_mapping = profile.pop("mapping_json", {})
        profile["mapping"] = json.loads(raw_mapping) if isinstance(raw_mapping, str) else raw_mapping
    return profiles


def save_mapping_profile(payload: Mapping[str, Any], actor: str) -> dict[str, Any]:
    ensure_schema()
    profile_name = str(payload.get("profile_name") or "").strip()
    if not profile_name:
        raise ValueError("映射方案名称不能为空")
    mapping = dict(payload.get("mapping") or {})
    if not mapping or any(field not in MATCH_FIELD_ALLOWLIST for field in mapping):
        raise ValueError("映射方案字段无效")
    with mysql_connection() as connection:
        try:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    INSERT INTO tos_delay_report_mapping_profiles
                      (profile_name, sheet_name, header_row, header_fingerprint,
                       mapping_json, created_by, updated_by)
                    VALUES (%s, %s, %s, %s, %s, %s, %s)
                    ON DUPLICATE KEY UPDATE
                      sheet_name = VALUES(sheet_name), header_row = VALUES(header_row),
                      header_fingerprint = VALUES(header_fingerprint),
                      mapping_json = VALUES(mapping_json), updated_by = VALUES(updated_by)
                    """,
                    (
                        profile_name,
                        str(payload.get("sheet_name") or ""),
                        int(payload.get("header_row") or 1),
                        str(payload.get("header_fingerprint") or ""),
                        json.dumps(mapping, ensure_ascii=False, sort_keys=True),
                        actor,
                        actor,
                    ),
                )
                cursor.execute(
                    "SELECT id, profile_name, sheet_name, header_row, header_fingerprint, mapping_json, created_at, updated_at FROM tos_delay_report_mapping_profiles WHERE profile_name = %s",
                    (profile_name,),
                )
                result = cursor.fetchone() or {}
            connection.commit()
        except Exception:
            connection.rollback()
            raise
    raw_mapping = result.pop("mapping_json", mapping)
    result["mapping"] = json.loads(raw_mapping) if isinstance(raw_mapping, str) else raw_mapping
    return result


def delete_mapping_profile(profile_id: int) -> bool:
    ensure_schema()
    with mysql_connection() as connection:
        try:
            with connection.cursor() as cursor:
                cursor.execute("DELETE FROM tos_delay_report_mapping_profiles WHERE id = %s", (profile_id,))
                deleted = cursor.rowcount == 1
            connection.commit()
        except Exception:
            connection.rollback()
            raise
    return deleted

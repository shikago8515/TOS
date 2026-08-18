from __future__ import annotations

import json
import re
import threading
import time
from contextlib import contextmanager
from datetime import datetime
from typing import Any, Callable, Iterator, TypeVar

from utils.oc_schema import ensure_oc_schema
from utils.settings import get_settings


_schema_lock = threading.Lock()
_schema_ready = False
_DEFAULT_DATABASE = object()
_T = TypeVar("_T")


def ensure_schema() -> None:
    global _schema_ready

    if _schema_ready:
        return

    with _schema_lock:
        if _schema_ready:
            return
        _create_database_if_needed()
        with mysql_connection() as connection:
            with connection.cursor() as cursor:
                for ddl in SCHEMA_DDL:
                    cursor.execute(ddl)
                _apply_schema_migrations(cursor)
                ensure_oc_schema(cursor)
                _seed_default_tos_modules(cursor)
                _seed_default_oc_factories(cursor)
            connection.commit()
        _schema_ready = True


@contextmanager
def mysql_connection(*, database: str | None | object = _DEFAULT_DATABASE) -> Iterator[Any]:
    pymysql = _import_pymysql()
    config = get_mysql_config()
    selected_database = config["database"] if database is _DEFAULT_DATABASE else database
    connection = pymysql.connect(
        host=config["host"],
        port=int(config["port"]),
        user=config["username"],
        password=config["password"],
        database=selected_database,
        charset=config["charset"],
        connect_timeout=int(config["connect_timeout"]),
        read_timeout=int(config["read_timeout"]),
        write_timeout=int(config["write_timeout"]),
        autocommit=False,
        cursorclass=pymysql.cursors.DictCursor,
    )
    try:
        yield connection
    finally:
        connection.close()


def get_mysql_config() -> dict[str, Any]:
    mysql = get_settings().get("database", {}).get("mysql", {})
    return {
        "host": mysql.get("host", "127.0.0.1"),
        "port": int(mysql.get("port", 3306)),
        "database": mysql.get("database", "tos"),
        "username": mysql.get("username", "root"),
        "password": mysql.get("password", ""),
        "charset": mysql.get("charset", "utf8mb4"),
        "connect_timeout": int(mysql.get("connect_timeout", 8)),
        "read_timeout": int(mysql.get("read_timeout", 15)),
        "write_timeout": int(mysql.get("write_timeout", 15)),
    }


def _is_retryable_mysql_read_error(exc: Exception) -> bool:
    pymysql = _import_pymysql()
    retryable_codes = {2006, 2013, 2014, 2055}
    if isinstance(exc, pymysql.err.OperationalError):
        code = exc.args[0] if exc.args else None
        if code in retryable_codes:
            return True
    message = str(exc).lower()
    return "lost connection" in message or "read operation timed out" in message or "server has gone away" in message


def _run_mysql_read(operation: Callable[[], _T]) -> _T:
    last_error: Exception | None = None
    for attempt in range(2):
        try:
            return operation()
        except Exception as exc:
            if not _is_retryable_mysql_read_error(exc) or attempt == 1:
                raise
            last_error = exc
            time.sleep(0.2)
    raise last_error or RuntimeError("MySQL read retry failed.")


DEFAULT_TOS_MODULES: tuple[dict[str, Any], ...] = (
    {
        "module_id": "jessca",
        "owner_key": "jessica",
        "owner_name": "Jessica",
        "module_name": "Invoice 核对",
        "module_name_en": "Invoice Compare",
        "module_type": "excel",
        "page_path": "/jessca",
    },
    {
        "module_id": "draft-packing-compare",
        "owner_key": "jessica",
        "owner_name": "Jessica",
        "module_name": "产地证核对",
        "module_name_en": "Certificate of Origin Compare",
        "module_type": "excel",
        "page_path": "/draft-packing-compare",
    },
    {
        "module_id": "shipping-automation",
        "owner_key": "jessica",
        "owner_name": "Jessica",
        "module_name": "万代 Shipping 自动化",
        "module_name_en": "Wandai Shipping Automation",
        "module_type": "browser-automation",
        "page_path": "/web-automation/scenarios/shipping-automation",
    },
    {
        "module_id": "xinlongtai-shipping-automation",
        "owner_key": "jessica",
        "owner_name": "Jessica",
        "module_name": "新龙泰 Shipping 自动化",
        "module_name_en": "Xinlongtai Shipping Automation",
        "module_type": "browser-automation",
        "page_path": "/web-automation/scenarios/xinlongtai-shipping-automation",
    },
    {
        "module_id": "tc-inv-automation",
        "owner_key": "jessica",
        "owner_name": "Jessica",
        "module_name": "TC INV 自动化",
        "module_name_en": "TC INV Automation",
        "module_type": "browser-automation",
        "page_path": "/web-automation/scenarios/tc-inv-automation",
    },
    {
        "module_id": "xo-tc-inv-automation",
        "owner_key": "jessica",
        "owner_name": "Jessica",
        "module_name": "XO-Trade Card INV amount 自动化",
        "module_name_en": "XO-Trade Card INV amount Automation",
        "module_type": "browser-automation",
        "page_path": "/web-automation/scenarios/xo-tc-inv-automation",
    },
    {
        "module_id": "po-auto-download",
        "owner_key": "jessica",
        "owner_name": "Jessica",
        "module_name": "Invoice 自动下载",
        "module_name_en": "Invoice Auto Download",
        "module_type": "browser-automation",
        "page_path": "/web-automation/scenarios/po-auto-download",
    },
    {
        "module_id": "packing-list-auto-download",
        "owner_key": "jessica",
        "owner_name": "Jessica",
        "module_name": "自动下载箱单",
        "module_name_en": "Packing List Auto Download",
        "module_type": "browser-automation",
        "page_path": "/web-automation/scenarios/packing-list-auto-download",
    },
    {
        "module_id": "inspection-report-auto-download",
        "owner_key": "jessica",
        "owner_name": "Jessica",
        "module_name": "验货报告下载",
        "module_name_en": "Inspection Report Auto Download",
        "module_type": "browser-automation",
        "page_path": "/web-automation/scenarios/inspection-report-auto-download",
    },
    {
        "module_id": "packing-list-dispatch-automation",
        "owner_key": "jessica",
        "owner_name": "Jessica",
        "module_name": "Dispatch 自动化",
        "module_name_en": "Dispatch Automation",
        "module_type": "browser-automation",
        "page_path": "/web-automation/scenarios/packing-list-dispatch-automation",
    },
    {
        "module_id": "dispatch-automation",
        "owner_key": "jessica",
        "owner_name": "Jessica",
        "module_name": "样品自动化",
        "module_name_en": "Sample Automation",
        "module_type": "browser-automation",
        "page_path": "/web-automation/scenarios/dispatch-automation",
    },
    {
        "module_id": "sophia-tina",
        "owner_key": "sophia",
        "owner_name": "Sophia",
        "module_name": "报表合并",
        "module_name_en": "Report Merge",
        "module_type": "excel",
        "page_path": "/sophia-tina",
    },
    {
        "module_id": "jane",
        "owner_key": "jane",
        "owner_name": "Jane",
        "module_name": "成品表生成",
        "module_name_en": "Finished Goods Sheet",
        "module_type": "excel",
        "page_path": "/jane",
    },
    {
        "module_id": "jane-bom-summary",
        "owner_key": "jane",
        "owner_name": "Jane",
        "module_name": "BOM 汇总",
        "module_name_en": "BOM Summary",
        "module_type": "excel",
        "page_path": "/jane-bom-summary",
    },
    {
        "module_id": "jane-bom-compare",
        "owner_key": "jane",
        "owner_name": "Jane",
        "module_name": "BOM 核对",
        "module_name_en": "BOM Compare",
        "module_type": "excel",
        "page_path": "/jane-bom-compare",
    },
    {
        "module_id": "jane-outbound-compare",
        "owner_key": "jane",
        "owner_name": "Jane",
        "module_name": "OUTBOUND 核对",
        "module_name_en": "OUTBOUND Compare",
        "module_type": "excel",
        "page_path": "/jane-outbound-compare",
    },
    {
        "module_id": "jane-sap",
        "owner_key": "jane",
        "owner_name": "Jane",
        "module_name": "SAP 自动化",
        "module_name_en": "SAP Automation",
        "module_type": "browser-automation",
        "page_path": "/jane-sap",
    },
    {
        "module_id": "jane-infornexus",
        "owner_key": "jane",
        "owner_name": "Jane",
        "module_name": "Infornexus Released Bulk",
        "module_name_en": "Infornexus Released Bulk",
        "module_type": "browser-automation",
        "page_path": "/jane-infornexus",
    },
    {
        "module_id": "eric",
        "owner_key": "eric",
        "owner_name": "Eric",
        "module_name": "数据处理",
        "module_name_en": "Data Processing",
        "module_type": "excel",
        "page_path": "/eric",
    },
    {
        "module_id": "iplex-dual-table-compare",
        "owner_key": "eric",
        "owner_name": "Eric",
        "module_name": "数据核对",
        "module_name_en": "Data Compare",
        "module_type": "excel",
        "page_path": "/iplex/dual-table-compare",
    },
    {
        "module_id": "eric-infornexus",
        "owner_key": "eric",
        "owner_name": "Eric",
        "module_name": "Infornexus 自动添加",
        "module_name_en": "Infornexus Auto Add",
        "module_type": "browser-automation",
        "page_path": "/eric-infornexus",
    },
    {
        "module_id": "infornexus-auto-add",
        "owner_key": "eric",
        "owner_name": "Eric",
        "module_name": "Infornexus 自动添加",
        "module_name_en": "Infornexus Auto Add",
        "module_type": "browser-automation",
        "page_path": "/eric-infornexus",
    },
    {
        "module_id": "jason-pdf-reorder",
        "owner_key": "jason",
        "owner_name": "Jason",
        "module_name": "发票 PDF 重排序",
        "module_name_en": "Invoice PDF Reorder",
        "module_type": "pdf",
        "page_path": "/jason/pdf-reorder",
    },
    {
        "module_id": "jason-result-set-excel",
        "owner_key": "jason",
        "owner_name": "Jason",
        "module_name": "Result Set Excel",
        "module_name_en": "Result Set Excel",
        "module_type": "excel",
        "page_path": "/jason/result-set-excel",
    },
    {
        "module_id": "tms-finance-internal-reconciliation",
        "owner_key": "lucia",
        "owner_name": "Lucia",
        "module_name": "内销对账单数据写入",
        "module_name_en": "Internal Reconciliation Data Fill",
        "module_type": "excel",
        "page_path": "/tms-finance-internal-reconciliation",
    },
    {
        "module_id": "tms-finance-work-sales",
        "owner_key": "lucia",
        "owner_name": "Lucia",
        "module_name": "Turnover 数据写入",
        "module_name_en": "Turnover Data Fill",
        "module_type": "excel",
        "page_path": "/tms-finance-work-sales",
    },
    {
        "module_id": "microsoft-login-n8n",
        "owner_key": "general-tools",
        "owner_name": "通用工具",
        "module_name": "Microsoft Login 自动化",
        "module_name_en": "Microsoft Login Automation",
        "module_type": "browser-automation",
        "page_path": "/web-automation/scenarios/microsoft-login-n8n",
    },
    {
        "module_id": "ticket-owner-statistics",
        "owner_key": "general-tools",
        "owner_name": "通用工具",
        "module_name": "统计 Ticket 归属",
        "module_name_en": "Ticket Owner Statistics",
        "module_type": "browser-automation",
        "page_path": "/web-automation/scenarios/ticket-owner-statistics",
    },
    {
        "module_id": "shipping-automation-2",
        "owner_key": "jane",
        "owner_name": "Jane",
        "module_name": "Released Bulk 自动化",
        "module_name_en": "Released Bulk Automation",
        "module_type": "browser-automation",
        "page_path": "/jane-infornexus",
    },
)


def _seed_default_tos_modules(cursor: Any) -> None:
    people: dict[str, dict[str, Any]] = {}
    for index, module in enumerate(DEFAULT_TOS_MODULES, start=1):
        person_id = str(module["owner_key"])
        people.setdefault(person_id, {
            "person_id": person_id,
            "person_name": module["owner_name"],
            "person_name_en": module["owner_name"] if person_id != "general-tools" else "General Tools",
            "sort_order": _person_sort_order(person_id),
        })
        cursor.execute(
            """
            INSERT INTO tos_modules
              (module_id, person_id, module_name, module_name_en, module_type, page_path, sort_order)
            VALUES (%s, %s, %s, %s, %s, %s, %s)
            ON DUPLICATE KEY UPDATE
              person_id = VALUES(person_id),
              module_name = VALUES(module_name),
              module_name_en = VALUES(module_name_en),
              module_type = VALUES(module_type),
              page_path = VALUES(page_path),
              sort_order = VALUES(sort_order),
              is_active = 1,
              updated_at = CURRENT_TIMESTAMP
            """,
            (
                module["module_id"],
                person_id,
                module["module_name"],
                module["module_name_en"],
                module["module_type"],
                module["page_path"],
                index * 10,
            ),
        )

    for person in people.values():
        cursor.execute(
            """
            INSERT INTO tos_people
              (person_id, person_name, person_name_en, sort_order)
            VALUES (%s, %s, %s, %s)
            ON DUPLICATE KEY UPDATE
              person_name = VALUES(person_name),
              person_name_en = VALUES(person_name_en),
              sort_order = VALUES(sort_order),
              is_active = 1,
              updated_at = CURRENT_TIMESTAMP
            """,
            (
                person["person_id"],
                person["person_name"],
                person["person_name_en"],
                person["sort_order"],
            ),
        )


def get_tos_module(module_id: str) -> dict[str, Any] | None:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT module_id, person_id, module_name, module_name_en, module_type, page_path
                FROM tos_modules
                WHERE module_id = %s AND is_active = 1
                LIMIT 1
                """,
                (module_id,),
            )
            row = cursor.fetchone()
    return row


DEFAULT_OC_FACTORIES = (
    ("1L8006", "DDSLT"),
    ("1L8012", "VENT"),
    ("3LP001", "XO"),
)


def _seed_default_oc_factories(cursor: Any) -> None:
    for factory_code, factory_name in DEFAULT_OC_FACTORIES:
        cursor.execute(
            """
            INSERT INTO tos_oc_factory_directory
              (factory_code, factory_name, created_by, updated_by)
            VALUES (%s, %s, 'system', 'system')
            ON DUPLICATE KEY UPDATE factory_code = VALUES(factory_code)
            """,
            (factory_code, factory_name),
        )


SCHEMA_MIGRATIONS = (
    (
        "20260810_oc_all_styles_optional_forecast",
        (
            "ALTER TABLE tos_oc_all_styles MODIFY fc_month CHAR(7) NULL",
            "ALTER TABLE tos_oc_all_styles MODIFY fc_quantity DECIMAL(18, 2) NULL",
        ),
    ),
)


def _apply_schema_migrations(cursor: Any) -> None:
    for migration_key, statements in SCHEMA_MIGRATIONS:
        cursor.execute(
            "SELECT migration_key FROM tos_schema_migrations WHERE migration_key = %s",
            (migration_key,),
        )
        if cursor.fetchone():
            continue
        for statement in statements:
            cursor.execute(statement)
        cursor.execute(
            "INSERT INTO tos_schema_migrations (migration_key) VALUES (%s)",
            (migration_key,),
        )


def _person_sort_order(person_id: str) -> int:
    order = {
        "jessica": 10,
        "sophia": 20,
        "jane": 30,
        "eric": 40,
        "jason": 50,
        "lucia": 60,
        "general-tools": 90,
    }
    return order.get(person_id, 100)


def _owner_key_for_module(module_id: str) -> str:
    normalized_module_id = _canonical_process_history_module_id(module_id)
    for module in DEFAULT_TOS_MODULES:
        if module["module_id"] == normalized_module_id:
            return str(module["owner_key"])
    return "general-tools"


PROCESS_HISTORY_MODULE_ID_ALIASES = {
    "excel-jessca": "jessca",
    "pdf-draft-packing-compare": "draft-packing-compare",
    "excel-jane": "jane",
    "excel-jane-bom-compare": "jane-bom-compare",
    "excel-jane-bom-summary": "jane-bom-summary",
    "excel-jane-outbound-compare": "jane-outbound-compare",
    "excel-sophia-tina": "sophia-tina",
    "excel-tms-finance-internal-reconciliation": "tms-finance-internal-reconciliation",
    "excel-tms-finance-work-sales": "tms-finance-work-sales",
}


def _canonical_process_history_module_id(module_id: str) -> str:
    normalized_module_id = str(module_id or "").strip()
    return PROCESS_HISTORY_MODULE_ID_ALIASES.get(normalized_module_id, normalized_module_id)


def _activity_status_label(status: str) -> str:
    labels = {
        "success": "成功",
        "failed": "失败",
        "error": "失败",
        "running": "执行中",
        "pending": "待确认",
        "canceled": "已取消",
    }
    return labels.get(str(status or "").strip().lower(), "待确认")


def _file_role_label(file_role: str) -> str:
    labels = {
        "source_excel": "源 Excel",
        "result_json": "结果 JSON",
        "result_excel": "结果 Excel",
        "failed_po_excel": "失败明细 Excel",
        "failed_po_json": "失败明细 JSON",
        "preview_pdf": "Preview PDF",
        "invoice_pdf": "Invoice PDF",
        "result_file": "结果文件",
    }
    return labels.get(str(file_role or ""), str(file_role or "文件"))


def _read_file_name(path: str) -> str:
    normalized = str(path or "").replace("\\", "/")
    return normalized.split("/")[-1] or normalized


def upsert_automation_credentials(
    automation_id: str,
    account_key: str,
    username: str,
    password_ciphertext: str,
) -> dict[str, Any]:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                INSERT INTO tos_login_accounts
                  (module_id, account_key, username, password_ciphertext)
                VALUES (%s, %s, %s, %s)
                ON DUPLICATE KEY UPDATE
                  username = VALUES(username),
                  password_ciphertext = VALUES(password_ciphertext),
                  is_active = 1,
                  updated_at = CURRENT_TIMESTAMP
                """,
                (automation_id, account_key, username, password_ciphertext),
            )
        connection.commit()
    return get_automation_credentials(automation_id, account_key) or {}


def get_automation_credentials(automation_id: str, account_key: str = "default") -> dict[str, Any] | None:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT account_id AS id, module_id AS automation_id, account_key,
                       username, password_ciphertext,
                       created_at, updated_at,
                       UNIX_TIMESTAMP(created_at) AS created_at_epoch,
                       UNIX_TIMESTAMP(updated_at) AS updated_at_epoch
                FROM tos_login_accounts
                WHERE module_id = %s AND account_key = %s AND is_active = 1
                LIMIT 1
                """,
                (automation_id, account_key),
            )
            row = cursor.fetchone()
    return row


def list_automation_credentials(automation_id: str) -> list[dict[str, Any]]:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT account_id AS id, module_id AS automation_id, account_key,
                       username, password_ciphertext, created_at, updated_at,
                       UNIX_TIMESTAMP(created_at) AS created_at_epoch,
                       UNIX_TIMESTAMP(updated_at) AS updated_at_epoch
                FROM tos_login_accounts
                WHERE module_id = %s AND is_active = 1
                ORDER BY updated_at DESC, account_key ASC
                """,
                (automation_id,),
            )
            rows = cursor.fetchall()
    return rows or []


def delete_automation_credentials(automation_id: str, account_key: str = "default") -> bool:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                UPDATE tos_login_accounts
                SET is_active = 0, updated_at = CURRENT_TIMESTAMP
                WHERE module_id = %s AND account_key = %s
                """,
                (automation_id, account_key),
            )
            deleted = cursor.rowcount > 0
        connection.commit()
    return deleted


def list_excel_templates(
    module_id: str | None = None,
    *,
    include_inactive: bool = False,
    limit: int = 500,
) -> list[dict[str, Any]]:
    ensure_schema()
    safe_limit = max(1, min(int(limit or 500), 1000))
    conditions: list[str] = []
    params: list[Any] = []
    if module_id:
        conditions.append("module_id = %s")
        params.append(module_id)
    if not include_inactive:
        conditions.append("is_active = 1")
    where_clause = f"WHERE {' AND '.join(conditions)}" if conditions else ""
    params.append(safe_limit)
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                f"""
                SELECT template_id AS id, module_id, template_key,
                       template_name AS display_name, bucket, object_key,
                       file_name AS original_filename, content_type, file_size, sha256,
                       is_active, created_at, updated_at,
                       UNIX_TIMESTAMP(created_at) AS created_at_epoch,
                       UNIX_TIMESTAMP(updated_at) AS updated_at_epoch
                FROM tos_module_templates
                {where_clause}
                ORDER BY module_id ASC, display_name ASC, id ASC
                LIMIT %s
                """,
                tuple(params),
            )
            rows = cursor.fetchall()
    return rows or []


def get_excel_template(template_id: int, *, include_inactive: bool = False) -> dict[str, Any] | None:
    ensure_schema()
    active_clause = "" if include_inactive else "AND is_active = 1"
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                f"""
                SELECT template_id AS id, module_id, template_key,
                       template_name AS display_name, bucket, object_key,
                       file_name AS original_filename, content_type, file_size, sha256,
                       is_active, created_at, updated_at,
                       UNIX_TIMESTAMP(created_at) AS created_at_epoch,
                       UNIX_TIMESTAMP(updated_at) AS updated_at_epoch
                FROM tos_module_templates
                WHERE template_id = %s {active_clause}
                LIMIT 1
                """,
                (template_id,),
            )
            row = cursor.fetchone()
    return row


def upsert_excel_template(template: dict[str, Any]) -> dict[str, Any]:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                INSERT INTO tos_module_templates
                  (module_id, template_key, template_name, bucket, object_key,
                   file_name, content_type, file_size, sha256, is_active)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, 1)
                ON DUPLICATE KEY UPDATE
                  template_name = VALUES(template_name),
                  bucket = VALUES(bucket),
                  object_key = VALUES(object_key),
                  file_name = VALUES(file_name),
                  content_type = VALUES(content_type),
                  file_size = VALUES(file_size),
                  sha256 = VALUES(sha256),
                  is_active = 1,
                  updated_at = CURRENT_TIMESTAMP
                """,
                (
                    template["module_id"],
                    template["template_key"],
                    template["display_name"],
                    template["bucket"],
                    template["object_key"],
                    template.get("original_filename", ""),
                    template.get("content_type", ""),
                    template.get("file_size", 0),
                    template.get("sha256", ""),
                ),
            )
            cursor.execute(
                """
                SELECT template_id AS id, module_id, template_key,
                       template_name AS display_name, bucket, object_key,
                       file_name AS original_filename, content_type, file_size, sha256,
                       is_active, created_at, updated_at,
                       UNIX_TIMESTAMP(created_at) AS created_at_epoch,
                       UNIX_TIMESTAMP(updated_at) AS updated_at_epoch
                FROM tos_module_templates
                WHERE module_id = %s AND template_key = %s
                LIMIT 1
                """,
                (template["module_id"], template["template_key"]),
            )
            row = cursor.fetchone()
        connection.commit()
    return row or {}


def update_excel_template(template_id: int, updates: dict[str, Any]) -> dict[str, Any] | None:
    ensure_schema()
    allowed_fields = {
        "module_id": "module_id",
        "template_key": "template_key",
        "display_name": "template_name",
        "is_active": "is_active",
    }
    assignments: list[str] = []
    params: list[Any] = []
    for key, column in allowed_fields.items():
        if key not in updates:
            continue
        assignments.append(f"{column} = %s")
        params.append(updates[key])

    if not assignments:
        return get_excel_template(template_id, include_inactive=True)

    assignments.append("updated_at = CURRENT_TIMESTAMP")
    params.append(template_id)
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                f"""
                UPDATE tos_module_templates
                SET {', '.join(assignments)}
                WHERE template_id = %s
                """,
                tuple(params),
            )
        connection.commit()
    return get_excel_template(template_id, include_inactive=True)


def delete_excel_template(template_id: int) -> bool:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                UPDATE tos_module_templates
                SET is_active = 0, updated_at = CURRENT_TIMESTAMP
                WHERE template_id = %s
                """,
                (template_id,),
            )
            deleted = cursor.rowcount > 0
        connection.commit()
    return deleted


def create_automation_run(run: dict[str, Any]) -> dict[str, Any]:
    ensure_schema()
    module_id = run.get("module_id", run["automation_id"]) or run["automation_id"]
    module = get_tos_module(module_id) or get_tos_module(run["automation_id"]) or {}
    activity_name = run.get("run_name") or module.get("module_name") or run["automation_id"]
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                INSERT INTO tos_activity_records
                  (activity_id, module_id, person_id, activity_type, activity_name,
                   status, status_label, message, started_at, created_at, source_system)
                VALUES (%s, %s, %s, 'automation', %s, %s, %s, %s, %s, %s, 'web-automation')
                ON DUPLICATE KEY UPDATE
                  module_id = VALUES(module_id),
                  person_id = VALUES(person_id),
                  activity_name = VALUES(activity_name),
                  status = VALUES(status),
                  status_label = VALUES(status_label),
                  message = VALUES(message),
                  started_at = VALUES(started_at),
                  updated_at = CURRENT_TIMESTAMP
                """,
                (
                    run["run_id"],
                    module_id,
                    module.get("person_id") or module.get("owner_key") or _owner_key_for_module(module_id),
                    activity_name,
                    run.get("status", "running"),
                    _activity_status_label(run.get("status", "running")),
                    run.get("message", ""),
                    run.get("started_at"),
                    run.get("started_at") or datetime.utcnow(),
                ),
            )
        connection.commit()
    return get_automation_run(run["run_id"]) or {}


def get_automation_run(run_id: str) -> dict[str, Any] | None:
    ensure_schema()

    def _read() -> dict[str, Any] | None:
        with mysql_connection() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT activity_id AS run_id, module_id AS automation_id, module_id,
                           activity_name AS run_name, status, message,
                           result_json, started_at, finished_at, created_at, updated_at,
                           UNIX_TIMESTAMP(updated_at) AS updated_at_epoch
                    FROM tos_activity_records
                    WHERE activity_id = %s AND activity_type = 'automation'
                    LIMIT 1
                    """,
                    (run_id,),
                )
                return cursor.fetchone()

    return _run_mysql_read(_read)


def update_automation_run(
    run_id: str,
    status: str,
    message: str = "",
    result: Any = None,
    finished_at: datetime | None = None,
) -> dict[str, Any]:
    ensure_schema()
    result_json = json.dumps(result, ensure_ascii=False) if result is not None else None
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                UPDATE tos_activity_records
                SET status = %s,
                    status_label = %s,
                    message = %s,
                    technical_message = %s,
                    result_json = %s,
                    finished_at = %s,
                    updated_at = CURRENT_TIMESTAMP
                WHERE activity_id = %s AND activity_type = 'automation'
                """,
                (
                    status,
                    _activity_status_label(status),
                    message,
                    message,
                    result_json,
                    finished_at,
                    run_id,
                ),
            )
        connection.commit()
    return get_automation_run(run_id) or {}


def insert_automation_run_file(file_record: dict[str, Any]) -> dict[str, Any]:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                INSERT INTO tos_activity_files
                  (activity_id, file_role, file_role_label, storage_provider,
                   bucket, object_key, file_name,
                   content_type, file_size, sha256)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                ON DUPLICATE KEY UPDATE
                  bucket = VALUES(bucket),
                  object_key = VALUES(object_key),
                  file_name = VALUES(file_name),
                  content_type = VALUES(content_type),
                  file_size = VALUES(file_size),
                  sha256 = VALUES(sha256)
                """,
                (
                    file_record["run_id"],
                    file_record["file_role"],
                    _file_role_label(file_record["file_role"]),
                    "minio",
                    file_record["bucket"],
                    file_record["object_key"],
                    file_record.get("original_filename", ""),
                    file_record.get("content_type", ""),
                    file_record.get("file_size", 0),
                    file_record.get("sha256", ""),
                ),
            )
            file_id = cursor.lastrowid
            if not file_id:
                cursor.execute(
                    """
                    SELECT file_id AS id
                    FROM tos_activity_files
                    WHERE activity_id = %s
                      AND file_role = %s
                      AND object_key = %s
                      AND file_name = %s
                    LIMIT 1
                    """,
                    (
                        file_record["run_id"],
                        file_record["file_role"],
                        file_record["object_key"],
                        file_record.get("original_filename", ""),
                    ),
                )
                existing = cursor.fetchone() or {}
                file_id = int(existing.get("id") or 0)
            cursor.execute(
                """
                SELECT file_id AS id, activity_id AS run_id, file_role,
                       bucket, object_key, file_name AS original_filename,
                       content_type, file_size, sha256, created_at,
                       UNIX_TIMESTAMP(created_at) AS created_at_epoch
                FROM tos_activity_files
                WHERE file_id = %s
                LIMIT 1
                """,
                (file_id,),
            )
            row = cursor.fetchone()
        connection.commit()
    return row or {}


def create_automation_batch(batch: dict[str, Any]) -> dict[str, Any]:
    ensure_schema()
    checkpoint_json = json.dumps(batch.get("checkpoint") or {}, ensure_ascii=False)
    source_file_json = json.dumps(batch.get("source_file") or {}, ensure_ascii=False)
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                INSERT INTO tos_automation_batches
                  (batch_id, automation_id, module_id, run_id, batch_name,
                   source_file_name, source_file_sha256, source_file_json,
                   status, message, total_count, completed_count, failed_count, pending_count,
                   checkpoint_json, bucket, object_prefix, created_at, updated_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                ON DUPLICATE KEY UPDATE
                  automation_id = VALUES(automation_id),
                  module_id = VALUES(module_id),
                  run_id = VALUES(run_id),
                  batch_name = VALUES(batch_name),
                  source_file_name = VALUES(source_file_name),
                  source_file_sha256 = VALUES(source_file_sha256),
                  source_file_json = VALUES(source_file_json),
                  status = VALUES(status),
                  message = VALUES(message),
                  total_count = VALUES(total_count),
                  completed_count = VALUES(completed_count),
                  failed_count = VALUES(failed_count),
                  pending_count = VALUES(pending_count),
                  checkpoint_json = VALUES(checkpoint_json),
                  bucket = VALUES(bucket),
                  object_prefix = VALUES(object_prefix),
                  updated_at = CURRENT_TIMESTAMP
                """,
                (
                    batch["batch_id"],
                    batch["automation_id"],
                    batch.get("module_id") or batch["automation_id"],
                    batch.get("run_id", ""),
                    batch.get("batch_name", ""),
                    batch.get("source_file_name", ""),
                    batch.get("source_file_sha256", ""),
                    source_file_json,
                    batch.get("status", "pending"),
                    batch.get("message", ""),
                    int(batch.get("total_count") or 0),
                    int(batch.get("completed_count") or 0),
                    int(batch.get("failed_count") or 0),
                    int(batch.get("pending_count") or 0),
                    checkpoint_json,
                    batch.get("bucket", ""),
                    batch.get("object_prefix", ""),
                ),
            )
        connection.commit()
    return get_automation_batch(batch["batch_id"]) or {}


def get_automation_batch(batch_id: str) -> dict[str, Any] | None:
    ensure_schema()

    def _read() -> dict[str, Any] | None:
        with mysql_connection() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT batch_id, automation_id, module_id, run_id, batch_name,
                           source_file_name, source_file_sha256, source_file_json,
                           status, message, total_count, completed_count, failed_count, pending_count,
                           checkpoint_json, bucket, object_prefix, created_at, updated_at,
                           UNIX_TIMESTAMP(created_at) AS created_at_epoch,
                           UNIX_TIMESTAMP(updated_at) AS updated_at_epoch
                    FROM tos_automation_batches
                    WHERE batch_id = %s
                    LIMIT 1
                    """,
                    (batch_id,),
                )
                return cursor.fetchone()

    return _run_mysql_read(_read)


def delete_automation_batch(batch_id: str) -> bool:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "DELETE FROM tos_automation_batch_attempts WHERE batch_id = %s",
                (batch_id,),
            )
            cursor.execute(
                "DELETE FROM tos_automation_batches WHERE batch_id = %s",
                (batch_id,),
            )
            deleted = cursor.rowcount > 0
        connection.commit()
    return deleted


def list_automation_batches(
    automation_id: str,
    *,
    status: str | None = None,
    limit: int = 20,
    offset: int = 0,
    include_payloads: bool = True,
) -> list[dict[str, Any]]:
    ensure_schema()
    safe_limit = max(1, min(int(limit or 20), 100))
    safe_offset = max(0, int(offset or 0))
    conditions = ["automation_id = %s"]
    params: list[Any] = [automation_id]
    if status:
        conditions.append("status = %s")
        params.append(status)
    params.append(safe_limit)
    params.append(safe_offset)
    payload_columns = "source_file_json, checkpoint_json," if include_payloads else ""
    def _read() -> list[dict[str, Any]]:
        with mysql_connection() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    f"""
                    SELECT batch_id, automation_id, module_id, run_id, batch_name,
                           source_file_name, source_file_sha256, {payload_columns}
                           status, message, total_count, completed_count, failed_count, pending_count,
                           bucket, object_prefix, created_at, updated_at,
                           UNIX_TIMESTAMP(created_at) AS created_at_epoch,
                           UNIX_TIMESTAMP(updated_at) AS updated_at_epoch
                    FROM tos_automation_batches
                    WHERE {' AND '.join(conditions)}
                    ORDER BY updated_at DESC, created_at DESC
                    LIMIT %s OFFSET %s
                    """,
                    tuple(params),
                )
                return cursor.fetchall()

    rows = _run_mysql_read(_read)
    return rows or []


def update_automation_batch_checkpoint(
    batch_id: str,
    updates: dict[str, Any],
) -> dict[str, Any] | None:
    ensure_schema()
    checkpoint_json = json.dumps(updates.get("checkpoint") or {}, ensure_ascii=False)
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                UPDATE tos_automation_batches
                SET run_id = COALESCE(NULLIF(%s, ''), run_id),
                    status = %s,
                    message = %s,
                    total_count = %s,
                    completed_count = %s,
                    failed_count = %s,
                    pending_count = %s,
                    checkpoint_json = %s,
                    object_prefix = COALESCE(NULLIF(%s, ''), object_prefix),
                    updated_at = CURRENT_TIMESTAMP
                WHERE batch_id = %s
                """,
                (
                    updates.get("run_id", ""),
                    updates.get("status", "running"),
                    updates.get("message", ""),
                    int(updates.get("total_count") or 0),
                    int(updates.get("completed_count") or 0),
                    int(updates.get("failed_count") or 0),
                    int(updates.get("pending_count") or 0),
                    checkpoint_json,
                    updates.get("object_prefix", ""),
                    batch_id,
                ),
            )
        connection.commit()
    return get_automation_batch(batch_id)


def create_automation_batch_attempt(attempt: dict[str, Any]) -> dict[str, Any]:
    ensure_schema()
    result_json = json.dumps(attempt.get("result") or {}, ensure_ascii=False)
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                INSERT INTO tos_automation_batch_attempts
                  (attempt_id, batch_id, run_id, mode, status, message,
                   result_json, started_at, finished_at, created_at, updated_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                ON DUPLICATE KEY UPDATE
                  run_id = VALUES(run_id),
                  mode = VALUES(mode),
                  status = VALUES(status),
                  message = VALUES(message),
                  result_json = VALUES(result_json),
                  started_at = VALUES(started_at),
                  finished_at = VALUES(finished_at),
                  updated_at = CURRENT_TIMESTAMP
                """,
                (
                    attempt["attempt_id"],
                    attempt["batch_id"],
                    attempt.get("run_id", ""),
                    attempt.get("mode", "new"),
                    attempt.get("status", "running"),
                    attempt.get("message", ""),
                    result_json,
                    attempt.get("started_at"),
                    attempt.get("finished_at"),
                ),
            )
        connection.commit()
    return get_automation_batch_attempt(attempt["attempt_id"]) or {}


def update_automation_batch_attempt(
    attempt_id: str,
    updates: dict[str, Any],
) -> dict[str, Any] | None:
    ensure_schema()
    result_json = json.dumps(updates.get("result") or {}, ensure_ascii=False)
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                UPDATE tos_automation_batch_attempts
                SET status = %s,
                    message = %s,
                    result_json = %s,
                    finished_at = %s,
                    updated_at = CURRENT_TIMESTAMP
                WHERE attempt_id = %s
                """,
                (
                    updates.get("status", "running"),
                    updates.get("message", ""),
                    result_json,
                    updates.get("finished_at"),
                    attempt_id,
                ),
            )
        connection.commit()
    return get_automation_batch_attempt(attempt_id)


def get_automation_batch_attempt(attempt_id: str) -> dict[str, Any] | None:
    ensure_schema()

    def _read() -> dict[str, Any] | None:
        with mysql_connection() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT attempt_id, batch_id, run_id, mode, status, message,
                           result_json, started_at, finished_at, created_at, updated_at,
                           UNIX_TIMESTAMP(created_at) AS created_at_epoch,
                           UNIX_TIMESTAMP(updated_at) AS updated_at_epoch
                    FROM tos_automation_batch_attempts
                    WHERE attempt_id = %s
                    LIMIT 1
                    """,
                    (attempt_id,),
                )
                return cursor.fetchone()

    return _run_mysql_read(_read)


def upsert_process_history_record(
    record: dict[str, Any],
    *,
    preserve_existing_details: bool = False,
) -> dict[str, Any]:
    ensure_schema()
    module_id = record["module_id"]
    module = get_tos_module(module_id) or {}
    status = record.get("status", "success")
    output_file = record.get("output_file", "")
    metadata = {
        "inputFiles": record.get("input_files") or [],
        "outputFile": output_file,
        "summary": record.get("summary") or [],
    }
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                INSERT INTO tos_activity_records
                  (activity_id, module_id, person_id, activity_type, activity_name,
                   status, status_label, message, technical_message, metadata_json,
                   duration_ms, created_at, source_system)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                ON DUPLICATE KEY UPDATE
                  module_id = VALUES(module_id),
                  person_id = VALUES(person_id),
                  activity_type = VALUES(activity_type),
                  activity_name = VALUES(activity_name),
                  status = VALUES(status),
                  status_label = VALUES(status_label),
                  duration_ms = IF(%s, duration_ms, VALUES(duration_ms)),
                  message = IF(%s, message, VALUES(message)),
                  technical_message = IF(%s, technical_message, VALUES(technical_message)),
                  metadata_json = IF(%s, metadata_json, VALUES(metadata_json)),
                  created_at = IF(%s, created_at, VALUES(created_at)),
                  updated_at = CURRENT_TIMESTAMP
                """,
                (
                    record["record_id"],
                    module_id,
                    module.get("person_id") or _owner_key_for_module(module_id),
                    module.get("module_type") or "excel",
                    record.get("module_name") or module.get("module_name") or module_id,
                    status,
                    _activity_status_label(status),
                    record.get("message", ""),
                    record.get("message", ""),
                    json.dumps(metadata, ensure_ascii=False),
                    max(0, int(record.get("duration_ms") or 0)),
                    record.get("created_at"),
                    record.get("source_system") or "frontend.process-history",
                    preserve_existing_details,
                    preserve_existing_details,
                    preserve_existing_details,
                    preserve_existing_details,
                    preserve_existing_details,
                ),
            )
            if output_file:
                cursor.execute(
                    """
                    INSERT INTO tos_activity_files
                      (activity_id, file_role, file_role_label, storage_provider,
                       object_key, file_name, created_at)
                    VALUES (%s, 'result_file', '结果文件', 'local-path', %s, %s, %s)
                    ON DUPLICATE KEY UPDATE
                      object_key = VALUES(object_key),
                      file_name = VALUES(file_name)
                    """,
                    (
                        record["record_id"],
                        output_file,
                        _read_file_name(output_file),
                        record.get("created_at"),
                    ),
                )
        connection.commit()
    return get_process_history_record(record["record_id"]) or {}


def get_process_history_record(record_id: str) -> dict[str, Any] | None:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT ar.id, ar.activity_id AS record_id, ar.module_id,
                       ar.activity_name AS module_name, ar.status, ar.duration_ms,
                       ar.message,
                       JSON_EXTRACT(ar.metadata_json, '$.inputFiles') AS input_files_json,
                       JSON_UNQUOTE(JSON_EXTRACT(ar.metadata_json, '$.outputFile')) AS output_file,
                       JSON_EXTRACT(ar.metadata_json, '$.summary') AS summary_json,
                       af.file_id AS result_file_id,
                       af.file_name AS result_file_name,
                       af.content_type AS result_file_content_type,
                       af.file_size AS result_file_size,
                       af.sha256 AS result_file_sha256,
                       ar.created_at, ar.updated_at
                FROM tos_activity_records ar
                LEFT JOIN tos_activity_files af
                  ON af.activity_id = ar.activity_id
                 AND af.file_role = 'result_file'
                 AND af.storage_provider = 'minio'
                WHERE ar.activity_id = %s AND ar.activity_type <> 'automation'
                LIMIT 1
                """,
                (record_id,),
            )
            row = cursor.fetchone()
    return row


def list_process_history_records(
    module_ids: list[str] | None = None,
    *,
    status: str | None = None,
    person_id: str | None = None,
    created_from: datetime | None = None,
    created_to: datetime | None = None,
    downloadable_only: bool = False,
    limit: int = 80,
    offset: int = 0,
) -> list[dict[str, Any]]:
    ensure_schema()
    safe_limit = max(1, min(int(limit or 80), 300))
    safe_offset = max(0, int(offset or 0))
    where_clause, params = _build_process_history_filters(
        module_ids=module_ids,
        status=status,
        person_id=person_id,
        created_from=created_from,
        created_to=created_to,
        downloadable_only=downloadable_only,
    )
    params.extend([safe_limit, safe_offset])
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                f"""
                SELECT ar.id, ar.activity_id AS record_id, ar.module_id,
                       ar.activity_name AS module_name, ar.status, ar.duration_ms,
                       ar.message,
                       JSON_EXTRACT(ar.metadata_json, '$.inputFiles') AS input_files_json,
                       JSON_UNQUOTE(JSON_EXTRACT(ar.metadata_json, '$.outputFile')) AS output_file,
                       JSON_EXTRACT(ar.metadata_json, '$.summary') AS summary_json,
                       af_download.file_id AS result_file_id,
                       af_download.file_name AS result_file_name,
                       af_download.content_type AS result_file_content_type,
                       af_download.file_size AS result_file_size,
                       af_download.sha256 AS result_file_sha256,
                       ar.created_at, ar.updated_at
                FROM tos_activity_records ar
                LEFT JOIN tos_activity_files af_download
                  ON af_download.activity_id = ar.activity_id
                 AND af_download.file_role = 'result_file'
                 AND af_download.storage_provider = 'minio'
                {where_clause}
                ORDER BY ar.created_at DESC, ar.id DESC
                LIMIT %s OFFSET %s
                """,
                tuple(params),
            )
            rows = cursor.fetchall()
    return rows or []


def count_process_history_records(
    module_ids: list[str] | None = None,
    *,
    status: str | None = None,
    person_id: str | None = None,
    created_from: datetime | None = None,
    created_to: datetime | None = None,
    downloadable_only: bool = False,
) -> int:
    ensure_schema()
    where_clause, params = _build_process_history_filters(
        module_ids=module_ids,
        status=status,
        person_id=person_id,
        created_from=created_from,
        created_to=created_to,
        downloadable_only=downloadable_only,
    )
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                f"""
                SELECT COUNT(DISTINCT ar.activity_id) AS total
                FROM tos_activity_records ar
                LEFT JOIN tos_activity_files af_download
                  ON af_download.activity_id = ar.activity_id
                 AND af_download.file_role = 'result_file'
                 AND af_download.storage_provider = 'minio'
                {where_clause}
                """,
                tuple(params),
            )
            row = cursor.fetchone() or {}
    return int(row.get("total") or 0)


def _build_process_history_filters(
    *,
    module_ids: list[str] | None = None,
    status: str | None = None,
    person_id: str | None = None,
    created_from: datetime | None = None,
    created_to: datetime | None = None,
    downloadable_only: bool = False,
) -> tuple[str, list[Any]]:
    conditions: list[str] = []
    params: list[Any] = []
    clean_module_ids = [
        module_id.strip()
        for module_id in (module_ids or [])
        if str(module_id or "").strip()
    ]
    if clean_module_ids:
        placeholders = ", ".join(["%s"] * len(clean_module_ids))
        conditions.append(f"ar.module_id IN ({placeholders})")
        params.extend(clean_module_ids)
    else:
        conditions.append("ar.activity_type <> 'automation'")
    if status:
        conditions.append("ar.status = %s")
        params.append(status)
    if person_id:
        conditions.append("ar.person_id = %s")
        params.append(person_id)
    if created_from:
        conditions.append("ar.created_at >= %s")
        params.append(created_from)
    if created_to:
        conditions.append("ar.created_at <= %s")
        params.append(created_to)
    if downloadable_only:
        conditions.append("af_download.file_role = 'result_file'")
        conditions.append("af_download.storage_provider = 'minio'")
    where_clause = f"WHERE {' AND '.join(conditions)}" if conditions else ""
    return where_clause, params


def insert_excel_upload_backup(backup: dict[str, Any]) -> dict[str, Any]:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                INSERT INTO tos_activity_files
                  (activity_id, file_role, file_role_label, storage_provider,
                   bucket, object_key, file_name, content_type, file_size, sha256)
                VALUES (%s, %s, '上传备份', 'minio', %s, %s, %s, %s, %s, %s)
                """,
                (
                    backup["request_id"],
                    backup["file_role"],
                    backup["bucket"],
                    backup["object_key"],
                    backup.get("original_filename", ""),
                    backup.get("content_type", ""),
                    backup.get("file_size", 0),
                    backup.get("sha256", ""),
                ),
            )
            backup_id = cursor.lastrowid
            cursor.execute(
                """
                SELECT file_id AS id, activity_id AS request_id, file_role,
                       bucket, object_key, file_name AS original_filename,
                       content_type, file_size, sha256, created_at,
                       UNIX_TIMESTAMP(created_at) AS created_at_epoch
                FROM tos_activity_files
                WHERE file_id = %s
                LIMIT 1
                """,
                (backup_id,),
            )
            row = cursor.fetchone()
        connection.commit()
    return row or {}


def upsert_excel_upload_backup(backup: dict[str, Any]) -> dict[str, Any]:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                INSERT INTO tos_activity_files
                  (activity_id, file_role, file_role_label, storage_provider,
                   bucket, object_key, file_name, content_type, file_size, sha256)
                VALUES (%s, %s, '上传备份', 'minio', %s, %s, %s, %s, %s, %s)
                ON DUPLICATE KEY UPDATE
                  bucket = VALUES(bucket),
                  content_type = VALUES(content_type),
                  file_size = VALUES(file_size),
                  sha256 = VALUES(sha256)
                """,
                (
                    backup["request_id"],
                    backup["file_role"],
                    backup["bucket"],
                    backup["object_key"],
                    backup.get("original_filename", ""),
                    backup.get("content_type", ""),
                    backup.get("file_size", 0),
                    backup.get("sha256", ""),
                ),
            )
            backup_id = cursor.lastrowid
            if not backup_id:
                cursor.execute(
                    """
                    SELECT file_id AS id
                    FROM tos_activity_files
                    WHERE activity_id = %s
                      AND file_role = %s
                      AND object_key = %s
                      AND file_name = %s
                    LIMIT 1
                    """,
                    (
                        backup["request_id"],
                        backup["file_role"],
                        backup["object_key"],
                        backup.get("original_filename", ""),
                    ),
                )
                existing = cursor.fetchone() or {}
                backup_id = int(existing.get("id") or 0)
            cursor.execute(
                """
                SELECT file_id AS id, activity_id AS request_id, file_role,
                       bucket, object_key, file_name AS original_filename,
                       content_type, file_size, sha256, created_at,
                       UNIX_TIMESTAMP(created_at) AS created_at_epoch
                FROM tos_activity_files
                WHERE file_id = %s
                LIMIT 1
                """,
                (backup_id,),
            )
            row = cursor.fetchone()
        connection.commit()
    return row or {}


def insert_process_result_file(file_record: dict[str, Any]) -> dict[str, Any]:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                INSERT INTO tos_activity_files
                  (activity_id, file_role, file_role_label, storage_provider,
                   bucket, object_key, file_name, content_type, file_size, sha256)
                VALUES (%s, 'result_file', '结果文件', 'minio', %s, %s, %s, %s, %s, %s)
                ON DUPLICATE KEY UPDATE
                  bucket = VALUES(bucket),
                  object_key = VALUES(object_key),
                  file_name = VALUES(file_name),
                  content_type = VALUES(content_type),
                  file_size = VALUES(file_size),
                  sha256 = VALUES(sha256)
                """,
                (
                    file_record["request_id"],
                    file_record["bucket"],
                    file_record["object_key"],
                    file_record.get("original_filename", ""),
                    file_record.get("content_type", ""),
                    file_record.get("file_size", 0),
                    file_record.get("sha256", ""),
                ),
            )
            file_id = cursor.lastrowid
            if not file_id:
                cursor.execute(
                    """
                    SELECT file_id AS id
                    FROM tos_activity_files
                    WHERE activity_id = %s
                      AND file_role = 'result_file'
                      AND object_key = %s
                      AND file_name = %s
                    LIMIT 1
                    """,
                    (
                        file_record["request_id"],
                        file_record["object_key"],
                        file_record.get("original_filename", ""),
                    ),
                )
                existing = cursor.fetchone() or {}
                file_id = int(existing.get("id") or 0)
            cursor.execute(
                """
                SELECT file_id AS id, activity_id AS request_id, file_role,
                       bucket, object_key, file_name AS original_filename,
                       content_type, file_size, sha256, created_at,
                       UNIX_TIMESTAMP(created_at) AS created_at_epoch
                FROM tos_activity_files
                WHERE file_id = %s
                LIMIT 1
                """,
                (file_id,),
            )
            row = cursor.fetchone()
        connection.commit()
    return row or {}


def get_process_history_result_file(file_id: int) -> dict[str, Any] | None:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT af.file_id AS id, af.activity_id AS record_id, af.file_role,
                       af.bucket, af.object_key, af.file_name AS original_filename,
                       af.content_type, af.file_size, af.sha256, af.created_at
                FROM tos_activity_files af
                INNER JOIN tos_activity_records ar
                  ON ar.activity_id = af.activity_id
                WHERE af.file_id = %s
                  AND af.file_role = 'result_file'
                  AND af.storage_provider = 'minio'
                  AND ar.activity_type <> 'automation'
                LIMIT 1
                """,
                (file_id,),
            )
            row = cursor.fetchone()
    return row


def list_automation_run_files(run_id: str) -> list[dict[str, Any]]:
    ensure_schema()

    def _read() -> list[dict[str, Any]]:
        with mysql_connection() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT file_id AS id, activity_id AS run_id, file_role,
                           bucket, object_key, file_name AS original_filename,
                           content_type, file_size, sha256, created_at,
                           UNIX_TIMESTAMP(created_at) AS created_at_epoch
                    FROM tos_activity_files
                    WHERE activity_id = %s
                    ORDER BY created_at ASC, id ASC
                    """,
                    (run_id,),
                )
                return cursor.fetchall()

    rows = _run_mysql_read(_read)
    return rows or []


def list_automation_run_files_for_runs(run_ids: list[str]) -> dict[str, list[dict[str, Any]]]:
    """Load files for multiple automation runs with one database round trip."""
    normalized_run_ids = list(dict.fromkeys(
        normalized
        for value in run_ids
        if (normalized := str(value or "").strip())
    ))
    if not normalized_run_ids:
        return {}

    placeholders = ", ".join(["%s"] * len(normalized_run_ids))

    def _read() -> list[dict[str, Any]]:
        with mysql_connection() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    f"""
                    SELECT file_id AS id, activity_id AS run_id, file_role,
                           bucket, object_key, file_name AS original_filename,
                           content_type, file_size, sha256, created_at,
                           UNIX_TIMESTAMP(created_at) AS created_at_epoch
                    FROM tos_activity_files
                    WHERE activity_id IN ({placeholders})
                    ORDER BY activity_id ASC, created_at ASC, file_id ASC
                    """,
                    tuple(normalized_run_ids),
                )
                return cursor.fetchall()

    grouped: dict[str, list[dict[str, Any]]] = {
        run_id: [] for run_id in normalized_run_ids
    }
    for row in _run_mysql_read(_read) or []:
        run_id = str(row.get("run_id") or "").strip()
        if run_id in grouped:
            grouped[run_id].append(row)
    return grouped


def get_automation_run_file(file_id: int) -> dict[str, Any] | None:
    ensure_schema()

    def _read() -> dict[str, Any] | None:
        with mysql_connection() as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT file_id AS id, activity_id AS run_id, file_role,
                           bucket, object_key, file_name AS original_filename,
                           content_type, file_size, sha256, created_at,
                           UNIX_TIMESTAMP(created_at) AS created_at_epoch
                    FROM tos_activity_files
                    WHERE file_id = %s
                    LIMIT 1
                    """,
                    (file_id,),
                )
                return cursor.fetchone()

    return _run_mysql_read(_read)


def list_release_update_records(limit: int = 100) -> list[dict[str, Any]]:
    ensure_schema()
    safe_limit = max(1, min(int(limit or 100), 300))
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT release_id AS id, release_key AS record_key,
                       release_version AS version, release_date, change_type AS category, page_name,
                       page_path, title, description, created_by, created_at, updated_at,
                       UNIX_TIMESTAMP(created_at) AS created_at_epoch,
                       UNIX_TIMESTAMP(updated_at) AS updated_at_epoch
                FROM tos_release_records
                WHERE NOT (
                  release_key LIKE 'git-%%'
                  AND title = 'chore: 同步版本更新缓存'
                )
                ORDER BY release_date DESC, id DESC
                """,
            )
            rows = cursor.fetchall()
    # 版本记录量很小，先取全量再按语义版本排序，避免数据库时间排序先 LIMIT 漏掉最新版。
    sorted_rows = sorted(rows or [], key=_release_update_sort_key, reverse=True)
    return sorted_rows[:safe_limit]


def count_release_update_records() -> int:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT COUNT(*) AS total
                FROM tos_release_records
                WHERE NOT (
                  release_key LIKE 'git-%%'
                  AND title = 'chore: 同步版本更新缓存'
                )
                """,
            )
            row = cursor.fetchone() or {}
    return int(row.get("total") or 0)


def _release_update_sort_key(row: dict[str, Any]) -> tuple[tuple[int, ...], str, int]:
    return (
        _version_sort_key(row.get("version")),
        _date_sort_key(row.get("release_date")),
        int(row.get("id") or 0),
    )


def _version_sort_key(version: Any) -> tuple[int, ...]:
    text = str(version or "").strip().lower().removeprefix("v")
    return tuple(int(part) for part in re.findall(r"\d+", text))


def _date_sort_key(value: Any) -> str:
    if hasattr(value, "isoformat"):
        return value.isoformat()
    return str(value or "")


def get_release_update_record(record_key: str) -> dict[str, Any] | None:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT release_id AS id, release_key AS record_key,
                       release_version AS version, release_date, change_type AS category, page_name,
                       page_path, title, description, created_by, created_at, updated_at,
                       UNIX_TIMESTAMP(created_at) AS created_at_epoch,
                       UNIX_TIMESTAMP(updated_at) AS updated_at_epoch
                FROM tos_release_records
                WHERE release_key = %s
                LIMIT 1
                """,
                (record_key,),
            )
            row = cursor.fetchone()
    return row


def get_latest_release_announcement() -> dict[str, Any] | None:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT id, notice_id, version, release_date, show_popup, level,
                       title, groups_json, created_by, created_at, updated_at,
                       UNIX_TIMESTAMP(created_at) AS created_at_epoch,
                       UNIX_TIMESTAMP(updated_at) AS updated_at_epoch
                FROM release_announcements
                ORDER BY release_date DESC, id DESC
                LIMIT 1
                """,
            )
            row = cursor.fetchone()
    return row


def get_release_announcement(notice_id: str) -> dict[str, Any] | None:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT id, notice_id, version, release_date, show_popup, level,
                       title, groups_json, created_by, created_at, updated_at,
                       UNIX_TIMESTAMP(created_at) AS created_at_epoch,
                       UNIX_TIMESTAMP(updated_at) AS updated_at_epoch
                FROM release_announcements
                WHERE notice_id = %s
                LIMIT 1
                """,
                (notice_id,),
            )
            row = cursor.fetchone()
    return row


def upsert_release_announcement(announcement: dict[str, Any]) -> dict[str, Any]:
    ensure_schema()
    groups_json = json.dumps(announcement.get("groups") or [], ensure_ascii=False)
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                INSERT INTO release_announcements
                  (notice_id, version, release_date, show_popup, level,
                   title, groups_json, created_by)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                ON DUPLICATE KEY UPDATE
                  version = VALUES(version),
                  release_date = VALUES(release_date),
                  show_popup = VALUES(show_popup),
                  level = VALUES(level),
                  title = VALUES(title),
                  groups_json = VALUES(groups_json),
                  created_by = VALUES(created_by)
                """,
                (
                    announcement["notice_id"],
                    announcement["version"],
                    announcement.get("release_date"),
                    1 if announcement.get("show_popup") else 0,
                    announcement.get("level", "info"),
                    announcement["title"],
                    groups_json,
                    announcement.get("created_by", "release"),
                ),
            )
        connection.commit()
    return get_release_announcement(announcement["notice_id"]) or {}


def insert_release_update_record_once(record: dict[str, Any]) -> dict[str, Any]:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                INSERT INTO tos_release_records
                  (release_key, release_version, release_date, change_type, page_name,
                   page_path, title, description, created_by)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                ON DUPLICATE KEY UPDATE release_key = release_key
                """,
                (
                    record["record_key"],
                    record["version"],
                    record.get("release_date"),
                    record.get("category", "improved"),
                    record["page_name"],
                    record.get("page_path", ""),
                    record["title"],
                    record.get("description", ""),
                    record.get("created_by", "system"),
                ),
            )
        connection.commit()
    return get_release_update_record(record["record_key"]) or {}


def upsert_release_update_record(record: dict[str, Any]) -> dict[str, Any]:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                INSERT INTO tos_release_records
                  (release_key, release_version, release_date, change_type, page_name,
                   page_path, title, description, created_by)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                ON DUPLICATE KEY UPDATE
                  release_version = VALUES(release_version),
                  release_date = VALUES(release_date),
                  change_type = VALUES(change_type),
                  page_name = VALUES(page_name),
                  page_path = VALUES(page_path),
                  title = VALUES(title),
                  description = VALUES(description),
                  created_by = VALUES(created_by)
                """,
                (
                    record["record_key"],
                    record["version"],
                    record.get("release_date"),
                    record.get("category", "improved"),
                    record["page_name"],
                    record.get("page_path", ""),
                    record["title"],
                    record.get("description", ""),
                    record.get("created_by", "manual"),
                ),
            )
        connection.commit()
    return get_release_update_record(record["record_key"]) or {}


def _create_database_if_needed() -> None:
    config = get_mysql_config()
    with mysql_connection(database=None) as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                f"CREATE DATABASE IF NOT EXISTS `{_escape_identifier(config['database'])}` "
                "DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
            )
        connection.commit()


def _escape_identifier(value: str) -> str:
    return str(value).replace("`", "``")


def _import_pymysql() -> Any:
    try:
        import pymysql
    except ImportError as exc:
        raise RuntimeError("PyMySQL is not installed. Run `pip install -r tms-backend/requirements.txt`.") from exc
    return pymysql


SCHEMA_DDL = [
    """
    CREATE TABLE IF NOT EXISTS tos_people (
      person_id VARCHAR(64) NOT NULL PRIMARY KEY,
      person_name VARCHAR(96) NOT NULL,
      person_name_en VARCHAR(96) NOT NULL DEFAULT '',
      sort_order INT NOT NULL DEFAULT 100,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS tos_modules (
      module_id VARCHAR(128) NOT NULL PRIMARY KEY,
      person_id VARCHAR(64) NOT NULL,
      module_name VARCHAR(255) NOT NULL,
      module_name_en VARCHAR(255) NOT NULL DEFAULT '',
      module_type VARCHAR(64) NOT NULL DEFAULT 'excel',
      page_path VARCHAR(255) NOT NULL DEFAULT '',
      sort_order INT NOT NULL DEFAULT 100,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      KEY idx_tos_modules_person (person_id, sort_order),
      KEY idx_tos_modules_type (module_type)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS tos_activity_records (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      activity_id VARCHAR(128) NOT NULL,
      module_id VARCHAR(128) NOT NULL,
      person_id VARCHAR(64) NOT NULL,
      activity_type VARCHAR(64) NOT NULL DEFAULT 'excel',
      activity_name VARCHAR(255) NOT NULL DEFAULT '',
      status VARCHAR(32) NOT NULL DEFAULT 'pending',
      status_label VARCHAR(32) NOT NULL DEFAULT '',
      message TEXT NULL,
      technical_message TEXT NULL,
      result_json LONGTEXT NULL,
      metadata_json LONGTEXT NULL,
      duration_ms BIGINT UNSIGNED NOT NULL DEFAULT 0,
      started_at DATETIME NULL,
      finished_at DATETIME NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      source_system VARCHAR(96) NOT NULL DEFAULT 'tos',
      UNIQUE KEY uq_tos_activity_id (activity_id),
      KEY idx_tos_activity_created (created_at),
      KEY idx_tos_activity_person_created (person_id, created_at),
      KEY idx_tos_activity_module_created (module_id, created_at),
      KEY idx_tos_activity_status_created (status, created_at),
      KEY idx_tos_activity_type_created (activity_type, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS tos_activity_files (
      file_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      activity_id VARCHAR(128) NOT NULL,
      file_role VARCHAR(64) NOT NULL,
      file_role_label VARCHAR(96) NOT NULL DEFAULT '',
      storage_provider VARCHAR(32) NOT NULL DEFAULT 'minio',
      bucket VARCHAR(128) NOT NULL DEFAULT '',
      object_key VARCHAR(1024) NOT NULL DEFAULT '',
      file_name VARCHAR(255) NOT NULL DEFAULT '',
      content_type VARCHAR(128) NOT NULL DEFAULT '',
      file_size BIGINT UNSIGNED NOT NULL DEFAULT 0,
      sha256 CHAR(64) NOT NULL DEFAULT '',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      KEY idx_tos_activity_files_activity (activity_id, created_at),
      UNIQUE KEY uq_tos_activity_file_object (activity_id, file_role, object_key(191), file_name(191))
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS tos_automation_batches (
      batch_id VARCHAR(128) NOT NULL PRIMARY KEY,
      automation_id VARCHAR(128) NOT NULL,
      module_id VARCHAR(128) NOT NULL,
      run_id VARCHAR(128) NOT NULL DEFAULT '',
      batch_name VARCHAR(255) NOT NULL DEFAULT '',
      source_file_name VARCHAR(255) NOT NULL DEFAULT '',
      source_file_sha256 CHAR(64) NOT NULL DEFAULT '',
      source_file_json LONGTEXT NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'pending',
      message TEXT NULL,
      total_count INT NOT NULL DEFAULT 0,
      completed_count INT NOT NULL DEFAULT 0,
      failed_count INT NOT NULL DEFAULT 0,
      pending_count INT NOT NULL DEFAULT 0,
      checkpoint_json LONGTEXT NULL,
      bucket VARCHAR(128) NOT NULL DEFAULT '',
      object_prefix VARCHAR(1024) NOT NULL DEFAULT '',
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      KEY idx_tos_automation_batches_auto_updated (automation_id, updated_at),
      KEY idx_tos_automation_batches_status_updated (status, updated_at),
      KEY idx_tos_automation_batches_run (run_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS tos_automation_batch_attempts (
      attempt_id VARCHAR(128) NOT NULL PRIMARY KEY,
      batch_id VARCHAR(128) NOT NULL,
      run_id VARCHAR(128) NOT NULL DEFAULT '',
      mode VARCHAR(32) NOT NULL DEFAULT 'new',
      status VARCHAR(32) NOT NULL DEFAULT 'running',
      message TEXT NULL,
      result_json LONGTEXT NULL,
      started_at DATETIME NULL,
      finished_at DATETIME NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      KEY idx_tos_automation_attempts_batch (batch_id, created_at),
      KEY idx_tos_automation_attempts_run (run_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS tos_module_templates (
      template_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      module_id VARCHAR(128) NOT NULL,
      template_key VARCHAR(128) NOT NULL DEFAULT 'default',
      template_name VARCHAR(255) NOT NULL,
      bucket VARCHAR(128) NOT NULL,
      object_key VARCHAR(1024) NOT NULL,
      file_name VARCHAR(255) NOT NULL DEFAULT '',
      content_type VARCHAR(128) NOT NULL DEFAULT '',
      file_size BIGINT UNSIGNED NOT NULL DEFAULT 0,
      sha256 CHAR(64) NOT NULL DEFAULT '',
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_tos_module_templates (module_id, template_key),
      KEY idx_tos_module_templates_module (module_id, is_active)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS tos_login_accounts (
      account_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      module_id VARCHAR(128) NOT NULL,
      account_key VARCHAR(128) NOT NULL DEFAULT 'default',
      username VARCHAR(255) NOT NULL,
      password_ciphertext TEXT NOT NULL,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_tos_login_accounts (module_id, account_key),
      KEY idx_tos_login_accounts_module (module_id, is_active)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS tos_release_records (
      release_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      release_key VARCHAR(160) NOT NULL,
      release_version VARCHAR(64) NOT NULL,
      release_date DATE NULL,
      change_type VARCHAR(32) NOT NULL DEFAULT 'improved',
      page_name VARCHAR(255) NOT NULL,
      page_path VARCHAR(255) NOT NULL DEFAULT '',
      title VARCHAR(255) NOT NULL,
      description TEXT NULL,
      created_by VARCHAR(96) NOT NULL DEFAULT 'system',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_tos_release_key (release_key),
      KEY idx_tos_release_date (release_date, release_id),
      KEY idx_tos_release_page (page_path)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS release_announcements (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      notice_id VARCHAR(160) NOT NULL,
      version VARCHAR(64) NOT NULL,
      release_date DATE NULL,
      show_popup TINYINT(1) NOT NULL DEFAULT 0,
      level VARCHAR(32) NOT NULL DEFAULT 'info',
      title VARCHAR(255) NOT NULL,
      groups_json JSON NOT NULL,
      created_by VARCHAR(96) NOT NULL DEFAULT 'release',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_release_announcements_notice_id (notice_id),
      KEY idx_release_announcements_latest (release_date, id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS tos_schema_migrations (
      migration_key VARCHAR(128) NOT NULL PRIMARY KEY,
      applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS tos_oc_factory_directory (
      factory_code VARCHAR(64) NOT NULL PRIMARY KEY,
      factory_name VARCHAR(255) NOT NULL,
      created_by VARCHAR(96) NOT NULL DEFAULT 'tos-user',
      updated_by VARCHAR(96) NOT NULL DEFAULT 'tos-user',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      KEY idx_tos_oc_factory_directory_name (factory_name)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS tos_oc_all_styles (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      pack VARCHAR(64) NOT NULL,
      season VARCHAR(96) NOT NULL DEFAULT '',
      working_number VARCHAR(128) NOT NULL,
      factory_code VARCHAR(64) NOT NULL,
      factory_name VARCHAR(255) NOT NULL DEFAULT '',
      merch VARCHAR(128) NOT NULL DEFAULT '',
      fc_month CHAR(7) NULL,
      fc_quantity DECIMAL(18, 2) NULL,
      fc_month_key CHAR(7) GENERATED ALWAYS AS (COALESCE(fc_month, '')) STORED,
      source_system VARCHAR(32) NOT NULL DEFAULT 'manual',
      created_by VARCHAR(96) NOT NULL DEFAULT 'tos-user',
      updated_by VARCHAR(96) NOT NULL DEFAULT 'tos-user',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_tos_oc_all_styles_business_v2 (working_number, factory_code, pack, fc_month_key),
      KEY idx_tos_oc_all_styles_factory_month (factory_code, fc_month),
      KEY idx_tos_oc_all_styles_pack_month (pack, fc_month),
      KEY idx_tos_oc_all_styles_working (working_number)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS tos_oc_factory_capacity (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      factory_code VARCHAR(64) NOT NULL,
      factory_name VARCHAR(255) NOT NULL DEFAULT '',
      capacity_month CHAR(7) NOT NULL,
      capacity_value DECIMAL(18, 2) NOT NULL DEFAULT 0,
      source_system VARCHAR(32) NOT NULL DEFAULT 'manual',
      created_by VARCHAR(96) NOT NULL DEFAULT 'tos-user',
      updated_by VARCHAR(96) NOT NULL DEFAULT 'tos-user',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_tos_oc_factory_capacity_business (factory_code, capacity_month),
      KEY idx_tos_oc_factory_capacity_month (capacity_month, factory_code)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS tos_oc_import_batches (
      batch_id VARCHAR(64) NOT NULL PRIMARY KEY,
      import_type VARCHAR(32) NOT NULL,
      source_file_name VARCHAR(255) NOT NULL,
      source_file_sha256 CHAR(64) NOT NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'completed',
      is_active TINYINT(1) NOT NULL DEFAULT 0,
      total_count INT NOT NULL DEFAULT 0,
      imported_count INT NOT NULL DEFAULT 0,
      error_count INT NOT NULL DEFAULT 0,
      errors_json JSON NULL,
      imported_by VARCHAR(96) NOT NULL DEFAULT 'tos-user',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_tos_oc_import_batch_file (import_type, source_file_sha256),
      KEY idx_tos_oc_import_batch_active (import_type, is_active, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS tos_oc_release_orders (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      batch_id VARCHAR(64) NOT NULL,
      working_number VARCHAR(128) NOT NULL,
      order_quantity DECIMAL(18, 2) NOT NULL DEFAULT 0,
      podd DATE NOT NULL,
      source_row_number INT NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      KEY idx_tos_oc_release_batch (batch_id),
      KEY idx_tos_oc_release_working_podd (working_number, podd)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS tos_oc_order_status_overrides (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      factory_code VARCHAR(64) NOT NULL,
      order_month CHAR(7) NOT NULL,
      pack VARCHAR(64) NOT NULL,
      status CHAR(1) NOT NULL,
      updated_by VARCHAR(96) NOT NULL DEFAULT 'tos-user',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_tos_oc_status_override_business (factory_code, order_month, pack),
      KEY idx_tos_oc_status_override_month (order_month, factory_code)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS tos_oc_factories (
      factory_code VARCHAR(64) NOT NULL PRIMARY KEY,
      factory_name VARCHAR(255) NOT NULL DEFAULT '',
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_by VARCHAR(128) NOT NULL DEFAULT '',
      updated_by VARCHAR(128) NOT NULL DEFAULT '',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS tos_oc_data_revision (
      id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
      revision BIGINT UNSIGNED NOT NULL DEFAULT 0,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS tos_delay_report_import_batches (
      batch_id VARCHAR(64) NOT NULL PRIMARY KEY,
      source_file_name VARCHAR(255) NOT NULL,
      source_file_sha256 CHAR(64) NOT NULL,
      sheet_name VARCHAR(255) NOT NULL,
      header_row INT NOT NULL,
      mapping_json JSON NOT NULL,
      duplicate_mode VARCHAR(16) NOT NULL DEFAULT 'append',
      match_fields_json JSON NOT NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'processing',
      total_count INT NOT NULL DEFAULT 0,
      created_count INT NOT NULL DEFAULT 0,
      updated_count INT NOT NULL DEFAULT 0,
      skipped_count INT NOT NULL DEFAULT 0,
      imported_by VARCHAR(96) NOT NULL DEFAULT 'tos-user',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      completed_at DATETIME NULL,
      KEY idx_tos_delay_import_hash (source_file_sha256, created_at),
      KEY idx_tos_delay_import_created (created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS tos_delay_reports (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      factory_code VARCHAR(64) NULL,
      po_number VARCHAR(128) NOT NULL,
      eucs_po VARCHAR(255) NULL,
      order_classification VARCHAR(128) NULL,
      salesline VARCHAR(128) NULL,
      po_qty DECIMAL(18, 2) NULL,
      bal_qty DECIMAL(18, 2) NULL,
      crd DATE NULL,
      current_lpd DATE NULL,
      new_lpd DATE NULL,
      drc_new_lpd INT NULL,
      lpd_detail_reason VARCHAR(512) NULL,
      psdd DATE NULL,
      current_podd DATE NULL,
      new_podd DATE NULL,
      drc_new_podd INT NULL,
      podd_detail_reason VARCHAR(512) NULL,
      ticket_number VARCHAR(128) NULL,
      t2_name VARCHAR(255) NULL,
      shipment_mode VARCHAR(96) NULL,
      working_number VARCHAR(128) NULL,
      supplier_confirmed VARCHAR(16) NOT NULL DEFAULT 'Null',
      tms_merchandiser VARCHAR(128) NULL,
      fill_in_date DATE NULL,
      import_batch_id VARCHAR(64) NULL,
      source_system VARCHAR(32) NOT NULL DEFAULT 'manual',
      created_by VARCHAR(96) NOT NULL DEFAULT 'tos-user',
      updated_by VARCHAR(96) NOT NULL DEFAULT 'tos-user',
      row_version BIGINT UNSIGNED NOT NULL DEFAULT 1,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      KEY idx_tos_delay_reports_po (po_number),
      KEY idx_tos_delay_reports_factory (factory_code),
      KEY idx_tos_delay_reports_new_podd (new_podd),
      KEY idx_tos_delay_reports_t2 (t2_name),
      KEY idx_tos_delay_reports_supplier_confirmed (supplier_confirmed),
      KEY idx_tos_delay_reports_updated (updated_at),
      KEY idx_tos_delay_reports_import_batch (import_batch_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS tos_delay_report_mapping_profiles (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      profile_name VARCHAR(128) NOT NULL,
      sheet_name VARCHAR(255) NOT NULL DEFAULT '',
      header_row INT NOT NULL DEFAULT 1,
      header_fingerprint CHAR(64) NOT NULL DEFAULT '',
      mapping_json JSON NOT NULL,
      created_by VARCHAR(96) NOT NULL DEFAULT 'tos-user',
      updated_by VARCHAR(96) NOT NULL DEFAULT 'tos-user',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_tos_delay_mapping_profile_name (profile_name),
      KEY idx_tos_delay_mapping_fingerprint (header_fingerprint)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
]

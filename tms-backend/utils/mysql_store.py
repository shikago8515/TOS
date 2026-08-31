from __future__ import annotations

import atexit
import hashlib
import json
import queue
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Callable, Iterator, TypeVar

from utils.request_identity import DataScope, can_access_legacy_unscoped_data
from utils.oc_schema import ensure_oc_schema
from utils.settings import get_settings


_schema_lock = threading.Lock()
_schema_ready = False
_DEFAULT_DATABASE = object()
_T = TypeVar("_T")
_mysql_pools_lock = threading.Lock()
_mysql_pools: dict[tuple[Any, ...], "_MySqlConnectionPool"] = {}


class ProcessHistoryRecordDeletedError(ValueError):
    """处理历史编号已有删除墓碑，后台任务不得重新写回。"""


@dataclass(slots=True)
class _PooledMySqlConnection:
    connection: Any
    created_at: float
    returned_at: float


class _MySqlConnectionPool:
    """Small process-local pool that avoids repeating slow remote MySQL handshakes."""

    def __init__(self, config: dict[str, Any], database: str | None) -> None:
        self._config = dict(config)
        self._database = database
        self._max_size = max(1, int(config.get("pool_size") or 6))
        self._acquire_timeout = max(0.1, float(config.get("pool_acquire_timeout") or 8))
        self._recycle_seconds = max(30.0, float(config.get("pool_recycle_seconds") or 1800))
        self._validation_interval = max(
            0.0,
            float(config.get("pool_validation_interval_seconds") or 30),
        )
        self._idle: queue.LifoQueue[_PooledMySqlConnection] = queue.LifoQueue(self._max_size)
        self._state_lock = threading.Lock()
        self._connection_count = 0
        self._closed = False

    @property
    def max_size(self) -> int:
        return self._max_size

    def acquire(self) -> _PooledMySqlConnection:
        deadline = time.monotonic() + self._acquire_timeout
        while True:
            pooled = self._take_idle_connection()
            if pooled is None:
                if self._reserve_connection_slot():
                    try:
                        return self._open_connection()
                    except Exception:
                        self._release_connection_slot()
                        raise

                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError(
                        f"Timed out waiting {self._acquire_timeout:.1f}s for a MySQL connection."
                    )
                try:
                    pooled = self._idle.get(timeout=min(remaining, 0.2))
                except queue.Empty:
                    # A stale connection may have been discarded without adding an idle
                    # item. Recheck capacity instead of sleeping until the full deadline.
                    continue

            if self._is_expired_or_closed(pooled):
                self._discard(pooled)
                continue
            if not self._validate_if_idle(pooled):
                self._discard(pooled)
                continue
            return pooled

    def release(self, pooled: _PooledMySqlConnection) -> None:
        if self._closed or self._is_expired_or_closed(pooled):
            self._discard(pooled)
            return
        try:
            # autocommit=False means even SELECT can leave a transaction open.
            # Always reset it before another request checks this connection out.
            pooled.connection.rollback()
        except Exception:
            self._discard(pooled)
            return
        pooled.returned_at = time.monotonic()
        try:
            self._idle.put_nowait(pooled)
        except queue.Full:
            self._discard(pooled)

    def close(self) -> None:
        self._closed = True
        while True:
            try:
                pooled = self._idle.get_nowait()
            except queue.Empty:
                return
            self._discard(pooled)

    def _take_idle_connection(self) -> _PooledMySqlConnection | None:
        try:
            return self._idle.get_nowait()
        except queue.Empty:
            return None

    def _reserve_connection_slot(self) -> bool:
        with self._state_lock:
            if self._closed:
                raise RuntimeError("MySQL connection pool is closed.")
            if self._connection_count >= self._max_size:
                return False
            self._connection_count += 1
            return True

    def _release_connection_slot(self) -> None:
        with self._state_lock:
            self._connection_count = max(0, self._connection_count - 1)

    def _open_connection(self) -> _PooledMySqlConnection:
        pymysql = _import_pymysql()
        now = time.monotonic()
        connection = pymysql.connect(
            host=self._config["host"],
            port=int(self._config["port"]),
            user=self._config["username"],
            password=self._config["password"],
            database=self._database,
            charset=self._config["charset"],
            connect_timeout=int(self._config["connect_timeout"]),
            read_timeout=int(self._config["read_timeout"]),
            write_timeout=int(self._config["write_timeout"]),
            autocommit=False,
            cursorclass=pymysql.cursors.DictCursor,
        )
        return _PooledMySqlConnection(connection=connection, created_at=now, returned_at=now)

    def _is_expired_or_closed(self, pooled: _PooledMySqlConnection) -> bool:
        if time.monotonic() - pooled.created_at >= self._recycle_seconds:
            return True
        return not bool(getattr(pooled.connection, "open", True))

    def _validate_if_idle(self, pooled: _PooledMySqlConnection) -> bool:
        if time.monotonic() - pooled.returned_at < self._validation_interval:
            return True
        try:
            pooled.connection.ping(reconnect=False)
            return True
        except Exception:
            return False

    def _discard(self, pooled: _PooledMySqlConnection) -> None:
        try:
            pooled.connection.close()
        except Exception:
            pass
        self._release_connection_slot()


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
                # MySQL DDL 会隐式提交。命名锁必须持有到 migration marker
                # 显式提交完成，其他 worker 才不会看到“DDL 已生效但 marker 未提交”的中间态。
                with mysql_schema_migration_lock(cursor):
                    _apply_schema_migrations(cursor)
                    ensure_oc_schema(cursor)
                    connection.commit()
                _seed_default_tos_modules(cursor)
                _seed_default_oc_factories(cursor)
            connection.commit()
        _schema_ready = True


@contextmanager
def mysql_connection(*, database: str | None | object = _DEFAULT_DATABASE) -> Iterator[Any]:
    config = get_mysql_config()
    selected_database = config["database"] if database is _DEFAULT_DATABASE else database
    pool = _get_mysql_connection_pool(config, selected_database)
    pooled = pool.acquire()
    try:
        yield pooled.connection
    finally:
        pool.release(pooled)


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
        "pool_size": int(mysql.get("pool_size", 6)),
        "pool_min_size": int(mysql.get("pool_min_size", 4)),
        "pool_acquire_timeout": float(mysql.get("pool_acquire_timeout", 8)),
        "pool_recycle_seconds": float(mysql.get("pool_recycle_seconds", 1800)),
        "pool_validation_interval_seconds": float(
            mysql.get("pool_validation_interval_seconds", 30)
        ),
    }


def warm_mysql_connection_pool(min_size: int | None = None) -> int:
    """Open reusable connections concurrently before request traffic arrives."""

    config = get_mysql_config()
    pool = _get_mysql_connection_pool(config, str(config["database"]))
    requested_size = int(min_size if min_size is not None else config["pool_min_size"])
    target_size = max(1, min(requested_size, pool.max_size))
    acquired: list[_PooledMySqlConnection] = []
    first_error: BaseException | None = None
    try:
        with ThreadPoolExecutor(max_workers=target_size, thread_name_prefix="tos-mysql-warm") as executor:
            futures = [executor.submit(pool.acquire) for _ in range(target_size)]
            for future in futures:
                try:
                    acquired.append(future.result())
                except BaseException as exc:
                    first_error = first_error or exc
    finally:
        for pooled in acquired:
            pool.release(pooled)
    if first_error is not None:
        raise first_error
    return len(acquired)


def close_mysql_connection_pools() -> None:
    """Close all idle process-local MySQL connections during application shutdown."""

    with _mysql_pools_lock:
        pools = list(_mysql_pools.values())
        _mysql_pools.clear()
    for pool in pools:
        pool.close()


def _get_mysql_connection_pool(
    config: dict[str, Any],
    database: str | None,
) -> _MySqlConnectionPool:
    pool_key = (
        config["host"],
        int(config["port"]),
        config["username"],
        config["password"],
        database,
        config["charset"],
        int(config["connect_timeout"]),
        int(config["read_timeout"]),
        int(config["write_timeout"]),
        int(config["pool_size"]),
    )
    with _mysql_pools_lock:
        pool = _mysql_pools.get(pool_key)
        if pool is None:
            pool = _MySqlConnectionPool(config, database)
            _mysql_pools[pool_key] = pool
        return pool


atexit.register(close_mysql_connection_pools)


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
        "module_id": "jessca-tc-inv-template",
        "owner_key": "jessica",
        "owner_name": "Jessica",
        "module_name": "TC INV 生成 TMS Invoice",
        "module_name_en": "TC INV to TMS Invoice",
        "module_type": "excel",
        "page_path": "/jessca/tc-inv-template",
    },
    {
        "module_id": "jessca-packing-goods-description-check",
        "owner_key": "jessica",
        "owner_name": "Jessica",
        "module_name": "Packing List Goods Description 检测",
        "module_name_en": "Packing List Goods Description Check",
        "module_type": "excel",
        "page_path": "/jessca/packing-goods-description-check",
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
        "module_id": "shipping-pdf-reconciliation",
        "owner_key": "jessica",
        "owner_name": "Jessica",
        "module_name": "Shipping PDF 结果核对",
        "module_name_en": "Shipping PDF Reconciliation",
        "module_type": "excel",
        "page_path": "/web-automation/scenarios/shipping-automation",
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
        "module_id": "jane-finished-goods-merge",
        "owner_key": "jane",
        "owner_name": "Jane",
        "module_name": "成品表合并",
        "module_name_en": "Finished Goods Merge",
        "module_type": "excel",
        "page_path": "/jane/finished-goods-merge",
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


TENANT_IDENTITY_EXPAND_MIGRATION_KEY = "20260811_tenant_identity_expand_core"
TENANT_IDENTITY_EXPAND_COLUMNS = (
    ("tos_activity_records", "tenant_id", "CHAR(36) NULL"),
    ("tos_activity_records", "actor_user_id", "CHAR(36) NULL"),
    ("tos_activity_records", "actor_username_snapshot", "VARCHAR(64) NULL"),
    ("tos_automation_batches", "tenant_id", "CHAR(36) NULL"),
    ("tos_automation_batches", "owner_user_id", "CHAR(36) NULL"),
    ("tos_automation_batches", "owner_username_snapshot", "VARCHAR(64) NULL"),
    ("tos_login_accounts", "tenant_id", "CHAR(36) NULL"),
    ("tos_login_accounts", "owner_user_id", "CHAR(36) NULL"),
    ("tos_login_accounts", "owner_username_snapshot", "VARCHAR(64) NULL"),
)
TENANT_IDENTITY_EXPAND_INDEXES = (
    (
        "tos_activity_records",
        "idx_tos_activity_tenant_created",
        ("tenant_id", "created_at", "id"),
    ),
    (
        "tos_automation_batches",
        "idx_tos_automation_batches_tenant_owner_auto_updated",
        ("tenant_id", "owner_user_id", "automation_id", "updated_at"),
    ),
    (
        "tos_login_accounts",
        "idx_tos_login_accounts_tenant_owner_module",
        ("tenant_id", "owner_user_id", "module_id", "account_key", "is_active"),
    ),
)
CREDENTIAL_TENANT_UNIQUE_MIGRATION_KEY = "20260811_credentials_tenant_unique"
_LEGACY_CREDENTIAL_UNIQUE_INDEX = "uq_tos_login_accounts"
_TENANT_CREDENTIAL_UNIQUE_INDEX = "uq_tos_login_accounts_tenant"
_SCHEMA_MIGRATION_LOCK_TIMEOUT_SECONDS = 30
DOWNLOAD_CENTER_INDEX_MIGRATION_KEY = "20260812_download_center_file_page_indexes"
DOWNLOAD_CENTER_INDEXES = (
    (
        "tos_activity_files",
        "idx_tos_activity_files_created",
        ("created_at", "file_id"),
    ),
)
DOWNLOAD_CENTER_RETENTION_MIGRATION_KEY = "20260813_download_center_retention"
DOWNLOAD_CENTER_RETENTION_COLUMNS = (
    (
        "tos_activity_records",
        "retention_at",
        "DATETIME NULL COMMENT '下载中心预计清理时间'",
    ),
    (
        "tos_activity_records",
        "retention_hold",
        "TINYINT(1) NOT NULL DEFAULT 0 COMMENT '是否暂停自动清理'",
    ),
    (
        "tos_activity_records",
        "retention_policy_days",
        "SMALLINT UNSIGNED NULL COMMENT '生成清理时间时采用的保留天数'",
    ),
    (
        "tos_automation_batches",
        "artifact_refs_synced_at",
        "DATETIME NULL COMMENT '批次 JSON 文件引用规范化完成时间'",
    ),
)
DOWNLOAD_CENTER_RETENTION_INDEXES = (
    (
        "tos_activity_records",
        "idx_tos_activity_retention",
        ("retention_hold", "status", "retention_at", "id"),
    ),
    (
        "tos_automation_batches",
        "idx_tos_automation_batches_artifact_sync",
        ("artifact_refs_synced_at", "updated_at"),
    ),
)
PROCESS_HISTORY_FILE_STATE_MIGRATION_KEY = "20260830_process_history_file_state"
PROCESS_HISTORY_FILE_STATE_COLUMNS = (
    (
        "tos_activity_files",
        "archive_key",
        "CHAR(32) NULL COMMENT '处理结果归档幂等键'",
    ),
    (
        "tos_activity_files",
        "availability_status",
        "VARCHAR(16) NOT NULL DEFAULT 'unknown' COMMENT '对象可用性状态'",
    ),
    (
        "tos_activity_files",
        "availability_checked_at",
        "DATETIME NULL COMMENT '最近一次对象可用性核对时间'",
    ),
    (
        "tos_activity_files",
        "unavailable_reason",
        "VARCHAR(255) NOT NULL DEFAULT '' COMMENT '对象不可用的脱敏原因'",
    ),
)
PROCESS_HISTORY_FILE_STATE_INDEXES = (
    (
        "tos_activity_files",
        "idx_tos_activity_file_available",
        ("activity_id", "file_role", "storage_provider", "availability_status", "file_id"),
    ),
)
PROCESS_HISTORY_FILE_ARCHIVE_UNIQUE_INDEX = "uq_tos_activity_file_archive"


PROCESS_HISTORY_FILE_AVAILABILITY_STATUSES = frozenset(
    {"unknown", "available", "missing", "superseded"}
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
            "INSERT IGNORE INTO tos_schema_migrations (migration_key) VALUES (%s)",
            (migration_key,),
        )

    apply_additive_schema_migration(
        cursor,
        migration_key=TENANT_IDENTITY_EXPAND_MIGRATION_KEY,
        columns=TENANT_IDENTITY_EXPAND_COLUMNS,
        indexes=TENANT_IDENTITY_EXPAND_INDEXES,
    )
    apply_additive_schema_migration(
        cursor,
        migration_key=DOWNLOAD_CENTER_INDEX_MIGRATION_KEY,
        columns=(),
        indexes=DOWNLOAD_CENTER_INDEXES,
    )
    apply_additive_schema_migration(
        cursor,
        migration_key=DOWNLOAD_CENTER_RETENTION_MIGRATION_KEY,
        columns=DOWNLOAD_CENTER_RETENTION_COLUMNS,
        indexes=DOWNLOAD_CENTER_RETENTION_INDEXES,
    )
    apply_process_history_file_state_migration(cursor)
    apply_credential_tenant_unique_migration(cursor)


def assert_activity_not_deleted(cursor: Any, activity_id: str) -> None:
    """阻止后台任务在管理员删除后用相同编号重新写回记录或文件。

    锁定墓碑键可以和下载中心的删除事务形成明确的先后关系：已经开始的写入
    会先提交并被随后删除；删除事务一旦写入墓碑，后续写入会稳定失败。
    """

    normalized_id = str(activity_id or "").strip()
    if not normalized_id:
        raise ValueError("执行记录编号不能为空。")
    cursor.execute(
        """
        SELECT activity_id
        FROM tos_activity_deletion_tombstones
        WHERE activity_id = %s
        FOR UPDATE
        """,
        (normalized_id,),
    )
    if cursor.fetchone():
        raise ProcessHistoryRecordDeletedError(
            "执行记录已被管理员删除，请使用新的执行编号重新运行。"
        )


@contextmanager
def mysql_schema_migration_lock(cursor: Any) -> Iterator[None]:
    """Serialize schema migrations for one MySQL schema across all workers."""
    lock_name = _schema_migration_lock_name()
    cursor.execute(
        "SELECT GET_LOCK(%s, %s) AS lock_acquired",
        (lock_name, _SCHEMA_MIGRATION_LOCK_TIMEOUT_SECONDS),
    )
    lock_row = cursor.fetchone()
    if _named_lock_result(lock_row, "lock_acquired") != 1:
        raise RuntimeError("Timed out while waiting for the TOS MySQL schema migration lock.")

    try:
        yield
    except BaseException:
        # 连接中断时 MySQL 会自动释放 connection-scoped named lock；释放失败
        # 不应覆盖真正的迁移异常。
        try:
            _release_schema_migration_lock(cursor, lock_name)
        except Exception:
            pass
        raise
    else:
        _release_schema_migration_lock(cursor, lock_name)


def apply_additive_schema_migration(
    cursor: Any,
    *,
    migration_key: str,
    columns: tuple[tuple[str, str, str], ...],
    indexes: tuple[tuple[str, str, tuple[str, ...]], ...],
) -> bool:
    """Apply one append-only migration while the caller holds the schema lock."""
    cursor.execute(
        "SELECT migration_key FROM tos_schema_migrations WHERE migration_key = %s",
        (migration_key,),
    )
    if cursor.fetchone():
        return False

    for table_name, column_name, column_definition in columns:
        if _schema_column_exists(cursor, table_name, column_name):
            continue
        cursor.execute(
            f"ALTER TABLE `{_escape_identifier(table_name)}` "
            f"ADD COLUMN `{_escape_identifier(column_name)}` {column_definition}"
        )

    for table_name, index_name, index_columns in indexes:
        if _schema_index_exists(cursor, table_name, index_name):
            continue
        quoted_columns = ", ".join(
            f"`{_escape_identifier(column_name)}`"
            for column_name in index_columns
        )
        cursor.execute(
            f"ALTER TABLE `{_escape_identifier(table_name)}` "
            f"ADD INDEX `{_escape_identifier(index_name)}` ({quoted_columns})"
        )

    cursor.execute(
        "INSERT IGNORE INTO tos_schema_migrations (migration_key) VALUES (%s)",
        (migration_key,),
    )
    return True


def apply_credential_tenant_unique_migration(cursor: Any) -> bool:
    """Replace the legacy global account key with a tenant-scoped unique key."""
    cursor.execute(
        "SELECT migration_key FROM tos_schema_migrations WHERE migration_key = %s",
        (CREDENTIAL_TENANT_UNIQUE_MIGRATION_KEY,),
    )
    if cursor.fetchone():
        return False

    has_legacy = _schema_index_exists(
        cursor,
        "tos_login_accounts",
        _LEGACY_CREDENTIAL_UNIQUE_INDEX,
    )
    has_tenant_unique = _schema_index_exists(
        cursor,
        "tos_login_accounts",
        _TENANT_CREDENTIAL_UNIQUE_INDEX,
    )
    unique_columns = "`tenant_id`, `module_id`, `account_key`"
    if has_legacy and not has_tenant_unique:
        cursor.execute(
            "ALTER TABLE `tos_login_accounts` "
            f"DROP INDEX `{_LEGACY_CREDENTIAL_UNIQUE_INDEX}`, "
            f"ADD UNIQUE INDEX `{_TENANT_CREDENTIAL_UNIQUE_INDEX}` ({unique_columns})"
        )
    else:
        if has_legacy:
            cursor.execute(
                "ALTER TABLE `tos_login_accounts` "
                f"DROP INDEX `{_LEGACY_CREDENTIAL_UNIQUE_INDEX}`"
            )
        if not has_tenant_unique:
            cursor.execute(
                "ALTER TABLE `tos_login_accounts` "
                f"ADD UNIQUE INDEX `{_TENANT_CREDENTIAL_UNIQUE_INDEX}` ({unique_columns})"
            )

    cursor.execute(
        "INSERT IGNORE INTO tos_schema_migrations (migration_key) VALUES (%s)",
        (CREDENTIAL_TENANT_UNIQUE_MIGRATION_KEY,),
    )
    return True


def apply_process_history_file_state_migration(cursor: Any) -> bool:
    """为历史结果文件补充幂等键和可用性状态，兼容已有数据。"""

    cursor.execute(
        "SELECT migration_key FROM tos_schema_migrations WHERE migration_key = %s",
        (PROCESS_HISTORY_FILE_STATE_MIGRATION_KEY,),
    )
    if cursor.fetchone():
        return False

    for table_name, column_name, column_definition in PROCESS_HISTORY_FILE_STATE_COLUMNS:
        if _schema_column_exists(cursor, table_name, column_name):
            continue
        cursor.execute(
            f"ALTER TABLE `{_escape_identifier(table_name)}` "
            f"ADD COLUMN `{_escape_identifier(column_name)}` {column_definition}"
        )

    for table_name, index_name, index_columns in PROCESS_HISTORY_FILE_STATE_INDEXES:
        if _schema_index_exists(cursor, table_name, index_name):
            continue
        quoted_columns = ", ".join(
            f"`{_escape_identifier(column_name)}`"
            for column_name in index_columns
        )
        cursor.execute(
            f"ALTER TABLE `{_escape_identifier(table_name)}` "
            f"ADD INDEX `{_escape_identifier(index_name)}` ({quoted_columns})"
        )

    if not _schema_index_exists(
        cursor,
        "tos_activity_files",
        PROCESS_HISTORY_FILE_ARCHIVE_UNIQUE_INDEX,
    ):
        cursor.execute(
            "ALTER TABLE `tos_activity_files` "
            f"ADD UNIQUE INDEX `{PROCESS_HISTORY_FILE_ARCHIVE_UNIQUE_INDEX}` "
            "(`activity_id`, `file_role`, `archive_key`)"
        )

    cursor.execute(
        "INSERT IGNORE INTO tos_schema_migrations (migration_key) VALUES (%s)",
        (PROCESS_HISTORY_FILE_STATE_MIGRATION_KEY,),
    )
    return True


def _schema_column_exists(cursor: Any, table_name: str, column_name: str) -> bool:
    cursor.execute(
        """
        SELECT 1 AS present
        FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = %s
          AND COLUMN_NAME = %s
        LIMIT 1
        """,
        (table_name, column_name),
    )
    return bool(cursor.fetchone())


def _schema_index_exists(cursor: Any, table_name: str, index_name: str) -> bool:
    cursor.execute(
        """
        SELECT 1 AS present
        FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = %s
          AND INDEX_NAME = %s
        LIMIT 1
        """,
        (table_name, index_name),
    )
    return bool(cursor.fetchone())


def _schema_migration_lock_name() -> str:
    database_name = str(get_mysql_config().get("database") or "tos")
    database_digest = hashlib.sha256(database_name.encode("utf-8")).hexdigest()[:40]
    return f"tos-schema-migrations-{database_digest}"


def _named_lock_result(row: Any, key: str) -> int:
    value: Any
    if isinstance(row, dict):
        value = row.get(key)
    elif isinstance(row, (list, tuple)) and row:
        value = row[0]
    else:
        value = row
    try:
        return int(value)
    except (TypeError, ValueError):
        return 0


def _release_schema_migration_lock(cursor: Any, lock_name: str) -> None:
    cursor.execute(
        "SELECT RELEASE_LOCK(%s) AS lock_released",
        (lock_name,),
    )
    cursor.fetchone()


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
    "excel-jane-finished-goods-merge": "jane-finished-goods-merge",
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
        "partial": "部分成功",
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
    scope: DataScope | None = None,
) -> dict[str, Any]:
    ensure_schema()
    tenant_id = scope.tenant_id if scope and not scope.is_legacy_all else None
    owner_user_id = scope.user_id if scope and not scope.is_legacy_all else None
    owner_username = scope.username if scope else None
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            if not tenant_id:
                cursor.execute(
                    """
                    SELECT account_id
                    FROM tos_login_accounts
                    WHERE tenant_id IS NULL AND module_id = %s AND account_key = %s
                    ORDER BY updated_at DESC, account_id DESC
                    FOR UPDATE
                    """,
                    (automation_id, account_key),
                )
                legacy_row = cursor.fetchone()
                if legacy_row:
                    cursor.execute(
                        """
                        UPDATE tos_login_accounts
                        SET username = %s,
                            password_ciphertext = %s,
                            is_active = 1,
                            updated_at = CURRENT_TIMESTAMP
                        WHERE account_id = %s
                        """,
                        (username, password_ciphertext, legacy_row["account_id"]),
                    )
                else:
                    cursor.execute(
                        """
                        INSERT INTO tos_login_accounts
                          (tenant_id, owner_user_id, owner_username_snapshot,
                           module_id, account_key, username, password_ciphertext)
                        VALUES (NULL, NULL, NULL, %s, %s, %s, %s)
                        """,
                        (automation_id, account_key, username, password_ciphertext),
                    )
            else:
                cursor.execute(
                    """
                    INSERT INTO tos_login_accounts
                      (tenant_id, owner_user_id, owner_username_snapshot,
                       module_id, account_key, username, password_ciphertext)
                    VALUES (%s, %s, %s, %s, %s, %s, %s)
                    ON DUPLICATE KEY UPDATE
                      owner_user_id = VALUES(owner_user_id),
                      owner_username_snapshot = VALUES(owner_username_snapshot),
                      username = VALUES(username),
                      password_ciphertext = VALUES(password_ciphertext),
                      is_active = 1,
                      updated_at = CURRENT_TIMESTAMP
                    """,
                    (
                        tenant_id,
                        owner_user_id,
                        owner_username,
                        automation_id,
                        account_key,
                        username,
                        password_ciphertext,
                    ),
                )
        connection.commit()
    return get_automation_credentials(automation_id, account_key, scope=scope) or {}


def get_automation_credentials(
    automation_id: str,
    account_key: str = "default",
    *,
    scope: DataScope | None = None,
) -> dict[str, Any] | None:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            scope_sql, scope_params = _tenant_data_scope_condition(scope, "tos_login_accounts")
            cursor.execute(
                f"""
                SELECT account_id AS id, module_id AS automation_id, account_key,
                       username, password_ciphertext,
                       created_at, updated_at,
                       UNIX_TIMESTAMP(created_at) AS created_at_epoch,
                       UNIX_TIMESTAMP(updated_at) AS updated_at_epoch
                FROM tos_login_accounts
                WHERE module_id = %s AND account_key = %s AND is_active = 1
                  {scope_sql}
                ORDER BY updated_at DESC, account_id DESC
                LIMIT 1
                """,
                (automation_id, account_key, *scope_params),
            )
            row = cursor.fetchone()
    return row


def list_automation_credentials(
    automation_id: str,
    *,
    scope: DataScope | None = None,
) -> list[dict[str, Any]]:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            scope_sql, scope_params = _tenant_data_scope_condition(scope, "tos_login_accounts")
            cursor.execute(
                f"""
                SELECT account_id AS id, module_id AS automation_id, account_key,
                       username, password_ciphertext, created_at, updated_at,
                       UNIX_TIMESTAMP(created_at) AS created_at_epoch,
                       UNIX_TIMESTAMP(updated_at) AS updated_at_epoch
                FROM tos_login_accounts
                WHERE module_id = %s AND is_active = 1
                  {scope_sql}
                ORDER BY updated_at DESC, account_key ASC
                """,
                (automation_id, *scope_params),
            )
            rows = cursor.fetchall()
    return rows or []


def delete_automation_credentials(
    automation_id: str,
    account_key: str = "default",
    *,
    scope: DataScope | None = None,
) -> bool:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            scope_sql, scope_params = _tenant_data_scope_condition(scope, "tos_login_accounts")
            cursor.execute(
                f"""
                UPDATE tos_login_accounts
                SET is_active = 0, updated_at = CURRENT_TIMESTAMP
                WHERE module_id = %s AND account_key = %s
                  {scope_sql}
                """,
                (automation_id, account_key, *scope_params),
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


def create_automation_run(
    run: dict[str, Any],
    scope: DataScope | None = None,
) -> dict[str, Any]:
    ensure_schema()
    module_id = run.get("module_id", run["automation_id"]) or run["automation_id"]
    module = get_tos_module(module_id) or get_tos_module(run["automation_id"]) or {}
    activity_name = run.get("run_name") or module.get("module_name") or run["automation_id"]
    tenant_id = scope.tenant_id if scope and not scope.is_legacy_all else None
    actor_user_id = scope.user_id if scope and not scope.is_legacy_all else None
    actor_username = scope.username if scope else None
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            assert_activity_not_deleted(cursor, run["run_id"])
            if tenant_id:
                cursor.execute(
                    "SELECT tenant_id, actor_user_id FROM tos_activity_records WHERE activity_id = %s FOR UPDATE",
                    (run["run_id"],),
                )
                existing = cursor.fetchone()
                if existing and (
                    str(existing.get("tenant_id") or "") != tenant_id
                    or str(existing.get("actor_user_id") or "") != str(actor_user_id or "")
                ):
                    raise PermissionError("自动化运行编号已属于其他账号。")
            cursor.execute(
                """
                INSERT INTO tos_activity_records
                  (activity_id, module_id, person_id, activity_type, activity_name,
                   status, status_label, message, started_at, created_at, source_system,
                   tenant_id, actor_user_id, actor_username_snapshot)
                VALUES (%s, %s, %s, 'automation', %s, %s, %s, %s, %s, %s, 'web-automation',
                        %s, %s, %s)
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
                    tenant_id,
                    actor_user_id,
                    actor_username,
                ),
            )
        connection.commit()
    return get_automation_run(run["run_id"], scope=scope) or {}


def get_automation_run(
    run_id: str,
    *,
    scope: DataScope | None = None,
) -> dict[str, Any] | None:
    ensure_schema()

    def _read() -> dict[str, Any] | None:
        with mysql_connection() as connection:
            with connection.cursor() as cursor:
                scope_sql, scope_params = _activity_data_scope_condition(
                    scope,
                    "tos_activity_records",
                )
                cursor.execute(
                    f"""
                    SELECT activity_id AS run_id, module_id AS automation_id, module_id,
                           activity_name AS run_name, status, message,
                           result_json, started_at, finished_at, created_at, updated_at,
                           UNIX_TIMESTAMP(updated_at) AS updated_at_epoch
                    FROM tos_activity_records
                    WHERE activity_id = %s AND activity_type = 'automation'
                      {scope_sql}
                    LIMIT 1
                    """,
                    (run_id, *scope_params),
                )
                return cursor.fetchone()

    return _run_mysql_read(_read)


def update_automation_run(
    run_id: str,
    status: str,
    message: str = "",
    result: Any = None,
    finished_at: datetime | None = None,
    scope: DataScope | None = None,
) -> dict[str, Any]:
    ensure_schema()
    result_json = json.dumps(result, ensure_ascii=False) if result is not None else None
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            scope_sql, scope_params = _activity_data_scope_condition(
                scope,
                "tos_activity_records",
            )
            cursor.execute(
                f"""
                UPDATE tos_activity_records
                SET status = %s,
                    status_label = %s,
                    message = %s,
                    technical_message = %s,
                    result_json = %s,
                    finished_at = %s,
                    updated_at = CURRENT_TIMESTAMP
                WHERE activity_id = %s AND activity_type = 'automation'
                  {scope_sql}
                """,
                (
                    status,
                    _activity_status_label(status),
                    message,
                    message,
                    result_json,
                    finished_at,
                    run_id,
                    *scope_params,
                ),
            )
        connection.commit()
    return get_automation_run(run_id, scope=scope) or {}


def insert_automation_run_file(
    file_record: dict[str, Any],
    scope: DataScope | None = None,
) -> dict[str, Any]:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            assert_activity_not_deleted(cursor, file_record["run_id"])
            if scope is not None and not scope.is_legacy_all:
                activity_scope_sql, activity_scope_params = _activity_data_scope_condition(
                    scope,
                    "tos_activity_records",
                )
                cursor.execute(
                    f"""
                    SELECT activity_id
                    FROM tos_activity_records
                    WHERE activity_id = %s AND activity_type = 'automation'
                      {activity_scope_sql}
                    LIMIT 1
                    FOR UPDATE
                    """,
                    (file_record["run_id"], *activity_scope_params),
                )
                if not cursor.fetchone():
                    batch_scope_sql, batch_scope_params = _owned_data_scope_condition(
                        scope,
                        "tos_automation_batches",
                        "owner_user_id",
                    )
                    cursor.execute(
                        f"""
                        SELECT batch_id
                        FROM tos_automation_batches
                        WHERE batch_id = %s
                          {batch_scope_sql}
                        LIMIT 1
                        FOR UPDATE
                        """,
                        (file_record["run_id"], *batch_scope_params),
                    )
                    if not cursor.fetchone():
                        raise ValueError(
                            "Automation run or batch was not found in the active data scope."
                        )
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


def create_automation_batch(
    batch: dict[str, Any],
    scope: DataScope | None = None,
) -> dict[str, Any]:
    ensure_schema()
    checkpoint_json = json.dumps(batch.get("checkpoint") or {}, ensure_ascii=False)
    source_file_json = json.dumps(batch.get("source_file") or {}, ensure_ascii=False)
    tenant_id = scope.tenant_id if scope and not scope.is_legacy_all else None
    owner_user_id = scope.user_id if scope and not scope.is_legacy_all else None
    owner_username = scope.username if scope else None
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            batch_id = str(batch["batch_id"])
            run_id = str(batch.get("run_id") or "").strip()
            assert_activity_not_deleted(cursor, batch_id)
            if run_id:
                assert_activity_not_deleted(cursor, run_id)
            if tenant_id:
                cursor.execute(
                    "SELECT tenant_id, owner_user_id FROM tos_automation_batches WHERE batch_id = %s FOR UPDATE",
                    (batch["batch_id"],),
                )
                existing = cursor.fetchone()
                if existing and (
                    str(existing.get("tenant_id") or "") != tenant_id
                    or str(existing.get("owner_user_id") or "") != str(owner_user_id or "")
                ):
                    raise PermissionError("自动化批次编号已属于其他账号。")
            cursor.execute(
                """
                INSERT INTO tos_automation_batches
                  (tenant_id, owner_user_id, owner_username_snapshot,
                   batch_id, automation_id, module_id, run_id, batch_name,
                   source_file_name, source_file_sha256, source_file_json,
                   status, message, total_count, completed_count, failed_count, pending_count,
                   checkpoint_json, bucket, object_prefix, created_at, updated_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s,
                        %s, %s, %s, %s, %s, %s, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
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
                  artifact_refs_synced_at = NULL,
                  updated_at = CURRENT_TIMESTAMP
                """,
                (
                    tenant_id,
                    owner_user_id,
                    owner_username,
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
            source_file = batch.get("source_file")
            if isinstance(source_file, dict):
                source_bucket = str(source_file.get("bucket") or batch.get("bucket") or "").strip()
                source_object_key = str(
                    source_file.get("objectKey") or source_file.get("object_key") or ""
                ).strip()
                if source_bucket and source_object_key:
                    _upsert_activity_file_reference(
                        cursor,
                        activity_id=run_id or batch_id,
                        file_role="source_excel",
                        bucket=source_bucket,
                        object_key=source_object_key,
                        file_name=str(
                            source_file.get("originalFilename")
                            or source_file.get("fileName")
                            or batch.get("source_file_name")
                            or ""
                        ),
                        content_type=str(source_file.get("contentType") or ""),
                        file_size=int(source_file.get("fileSize") or 0),
                        sha256=str(source_file.get("sha256") or ""),
                    )
        connection.commit()
    return get_automation_batch(batch["batch_id"], scope=scope) or {}


def _upsert_activity_file_reference(
    cursor: Any,
    *,
    activity_id: str,
    file_role: str,
    bucket: str,
    object_key: str,
    file_name: str,
    content_type: str = "",
    file_size: int = 0,
    sha256: str = "",
) -> None:
    """把批次 JSON 中的对象同步到统一文件索引，供下载和安全清理共同使用。"""

    cursor.execute(
        """
        INSERT INTO tos_activity_files
          (activity_id, file_role, file_role_label, storage_provider,
           bucket, object_key, file_name, content_type, file_size, sha256)
        VALUES (%s, %s, %s, 'minio', %s, %s, %s, %s, %s, %s)
        ON DUPLICATE KEY UPDATE
          bucket = VALUES(bucket),
          object_key = VALUES(object_key),
          content_type = IF(VALUES(content_type) <> '', VALUES(content_type), content_type),
          file_size = IF(VALUES(file_size) > 0, VALUES(file_size), file_size),
          sha256 = IF(VALUES(sha256) <> '', VALUES(sha256), sha256)
        """,
        (
            activity_id,
            file_role,
            _file_role_label(file_role),
            bucket,
            object_key,
            file_name,
            content_type,
            max(0, int(file_size)),
            sha256,
        ),
    )


def get_automation_batch(
    batch_id: str,
    *,
    scope: DataScope | None = None,
) -> dict[str, Any] | None:
    ensure_schema()

    def _read() -> dict[str, Any] | None:
        with mysql_connection() as connection:
            with connection.cursor() as cursor:
                scope_sql, scope_params = _owned_data_scope_condition(
                    scope,
                    "tos_automation_batches",
                    "owner_user_id",
                )
                cursor.execute(
                    f"""
                    SELECT batch_id, automation_id, module_id, run_id, batch_name,
                           source_file_name, source_file_sha256, source_file_json,
                           status, message, total_count, completed_count, failed_count, pending_count,
                           checkpoint_json, bucket, object_prefix, created_at, updated_at,
                           UNIX_TIMESTAMP(created_at) AS created_at_epoch,
                           UNIX_TIMESTAMP(updated_at) AS updated_at_epoch
                    FROM tos_automation_batches
                    WHERE batch_id = %s
                      {scope_sql}
                    LIMIT 1
                    """,
                    (batch_id, *scope_params),
                )
                return cursor.fetchone()

    return _run_mysql_read(_read)


def delete_automation_batch(
    batch_id: str,
    *,
    scope: DataScope | None = None,
) -> bool:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            scope_sql, scope_params = _owned_data_scope_condition(
                scope,
                "tos_automation_batches",
                "owner_user_id",
            )
            cursor.execute(
                f"SELECT batch_id FROM tos_automation_batches WHERE batch_id = %s {scope_sql} FOR UPDATE",
                (batch_id, *scope_params),
            )
            if not cursor.fetchone():
                return False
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
    scope: DataScope | None = None,
) -> list[dict[str, Any]]:
    ensure_schema()
    safe_limit = max(1, min(int(limit or 20), 100))
    safe_offset = max(0, int(offset or 0))
    conditions = ["automation_id = %s"]
    params: list[Any] = [automation_id]
    scope_sql, scope_params = _owned_data_scope_condition(
        scope,
        "tos_automation_batches",
        "owner_user_id",
        leading_and=False,
    )
    if scope_sql:
        conditions.append(scope_sql)
        params.extend(scope_params)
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
    scope: DataScope | None = None,
) -> dict[str, Any] | None:
    ensure_schema()
    checkpoint_json = json.dumps(updates.get("checkpoint") or {}, ensure_ascii=False)
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            scope_sql, scope_params = _owned_data_scope_condition(
                scope,
                "tos_automation_batches",
                "owner_user_id",
            )
            cursor.execute(
                f"""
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
                    artifact_refs_synced_at = NULL,
                    updated_at = CURRENT_TIMESTAMP
                WHERE batch_id = %s
                  {scope_sql}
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
                    *scope_params,
                ),
            )
        connection.commit()
    return get_automation_batch(batch_id, scope=scope)


def create_automation_batch_attempt(
    attempt: dict[str, Any],
    scope: DataScope | None = None,
) -> dict[str, Any]:
    ensure_schema()
    result_json = json.dumps(attempt.get("result") or {}, ensure_ascii=False)
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            if scope is not None and not scope.is_legacy_all:
                scope_sql, scope_params = _owned_data_scope_condition(
                    scope,
                    "tos_automation_batches",
                    "owner_user_id",
                )
                cursor.execute(
                    f"SELECT batch_id FROM tos_automation_batches WHERE batch_id = %s {scope_sql} LIMIT 1",
                    (attempt["batch_id"], *scope_params),
                )
                if not cursor.fetchone():
                    raise PermissionError("自动化批次不存在或不属于当前账号。")
            cursor.execute(
                """
                SELECT batch_id
                FROM tos_automation_batch_attempts
                WHERE attempt_id = %s
                LIMIT 1
                FOR UPDATE
                """,
                (attempt["attempt_id"],),
            )
            existing_attempt = cursor.fetchone()
            if existing_attempt and str(existing_attempt.get("batch_id") or "") != str(
                attempt["batch_id"]
            ):
                raise PermissionError("自动化尝试 ID 已绑定到其他批次。")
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
            cursor.execute(
                "UPDATE tos_automation_batches SET artifact_refs_synced_at = NULL WHERE batch_id = %s",
                (attempt["batch_id"],),
            )
        connection.commit()
    return get_automation_batch_attempt(attempt["attempt_id"], scope=scope) or {}


def update_automation_batch_attempt(
    attempt_id: str,
    updates: dict[str, Any],
    scope: DataScope | None = None,
) -> dict[str, Any] | None:
    ensure_schema()
    result_json = json.dumps(updates.get("result") or {}, ensure_ascii=False)
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            if scope is not None and not scope.is_legacy_all:
                scope_sql, scope_params = _owned_data_scope_condition(
                    scope,
                    "b",
                    "owner_user_id",
                )
                cursor.execute(
                    f"""
                    SELECT a.attempt_id
                    FROM tos_automation_batch_attempts a
                    INNER JOIN tos_automation_batches b ON b.batch_id = a.batch_id
                    WHERE a.attempt_id = %s {scope_sql}
                    LIMIT 1
                    """,
                    (attempt_id, *scope_params),
                )
                if not cursor.fetchone():
                    return None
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
            cursor.execute(
                """
                UPDATE tos_automation_batches b
                INNER JOIN tos_automation_batch_attempts a ON a.batch_id = b.batch_id
                SET b.artifact_refs_synced_at = NULL
                WHERE a.attempt_id = %s
                """,
                (attempt_id,),
            )
        connection.commit()
    return get_automation_batch_attempt(attempt_id, scope=scope)


def get_automation_batch_attempt(
    attempt_id: str,
    *,
    scope: DataScope | None = None,
) -> dict[str, Any] | None:
    ensure_schema()

    def _read() -> dict[str, Any] | None:
        with mysql_connection() as connection:
            with connection.cursor() as cursor:
                scope_sql, scope_params = _owned_data_scope_condition(
                    scope,
                    "b",
                    "owner_user_id",
                )
                cursor.execute(
                    f"""
                    SELECT a.attempt_id, a.batch_id, a.run_id, a.mode, a.status, a.message,
                           a.result_json, a.started_at, a.finished_at, a.created_at, a.updated_at,
                           UNIX_TIMESTAMP(a.created_at) AS created_at_epoch,
                           UNIX_TIMESTAMP(a.updated_at) AS updated_at_epoch
                    FROM tos_automation_batch_attempts a
                    INNER JOIN tos_automation_batches b ON b.batch_id = a.batch_id
                    WHERE a.attempt_id = %s
                      {scope_sql}
                    LIMIT 1
                    """,
                    (attempt_id, *scope_params),
                )
                return cursor.fetchone()

    return _run_mysql_read(_read)


def upsert_process_history_record(
    record: dict[str, Any],
    *,
    preserve_existing_details: bool = False,
    scope: DataScope | None = None,
    allow_existing_tenant_actor: bool = False,
) -> dict[str, Any]:
    ensure_schema()
    module = get_tos_module(record["module_id"]) or {}
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            _upsert_process_history_record_in_transaction(
                cursor,
                record,
                module=module,
                preserve_existing_details=preserve_existing_details,
                scope=scope,
                include_local_path_file=True,
                allow_existing_tenant_actor=allow_existing_tenant_actor,
            )
        connection.commit()
    read_scope = scope
    if allow_existing_tenant_actor and scope and not scope.is_legacy_all:
        read_scope = DataScope(
            tenant_id=scope.tenant_id,
            user_id=scope.user_id,
            username=scope.username,
            permissions=scope.permissions,
            visibility="shared",
        )
    return get_process_history_record(record["record_id"], read_scope) or {}


def assert_process_history_write_scope(
    record_id: str,
    scope: DataScope | None,
    *,
    allow_existing_tenant_actor: bool = False,
) -> None:
    """在对象上传前预检已有 activity 的租户和服务账号绑定。"""

    normalized_record_id = str(record_id or "").strip()
    if not normalized_record_id:
        raise ValueError("执行记录编号不能为空。")
    if scope is not None and not scope.is_legacy_all and (
        not scope.tenant_id or not scope.user_id
    ):
        raise ValueError("生产数据范围缺少 tenant_id 或 user_id。")

    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT activity_id
                FROM tos_activity_deletion_tombstones
                WHERE activity_id = %s
                LIMIT 1
                """,
                (normalized_record_id,),
            )
            if cursor.fetchone():
                raise ProcessHistoryRecordDeletedError(
                    "执行记录已被管理员删除，请使用新的执行编号重新运行。"
                )
            if scope is None or scope.is_legacy_all:
                return
            cursor.execute(
                """
                SELECT tenant_id, actor_user_id
                FROM tos_activity_records
                WHERE activity_id = %s
                LIMIT 1
                """,
                (normalized_record_id,),
            )
            _assert_process_history_scope_matches(
                cursor.fetchone(),
                tenant_id=str(scope.tenant_id or ""),
                actor_user_id=str(scope.user_id or ""),
                allow_actor_mismatch=allow_existing_tenant_actor,
            )


def upsert_process_history_with_result_file(
    record: dict[str, Any],
    file_record: dict[str, Any],
    *,
    preserve_existing_details: bool = False,
    scope: DataScope | None = None,
    allow_existing_tenant_actor: bool = False,
) -> dict[str, Any]:
    """在一个事务内写入处理记录及其幂等结果文件索引。"""

    ensure_schema()
    module = get_tos_module(record["module_id"]) or {}
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            result_file = upsert_process_history_with_result_file_in_transaction(
                cursor,
                record,
                file_record,
                module=module,
                preserve_existing_details=preserve_existing_details,
                scope=scope,
                allow_existing_tenant_actor=allow_existing_tenant_actor,
            )
        connection.commit()
    return result_file


def upsert_process_history_with_result_file_in_transaction(
    cursor: Any,
    record: dict[str, Any],
    file_record: dict[str, Any],
    *,
    module: dict[str, Any],
    preserve_existing_details: bool = False,
    scope: DataScope | None = None,
    allow_existing_tenant_actor: bool = False,
) -> dict[str, Any]:
    """在调用方持有的事务内原子写活动记录与结果文件。"""

    record_id = str(record.get("record_id") or "").strip()
    file_request_id = str(file_record.get("request_id") or "").strip()
    if not record_id or file_request_id != record_id:
        raise ValueError("处理记录与结果文件必须使用相同的 request_id。")
    _upsert_process_history_record_in_transaction(
        cursor,
        record,
        module=module,
        preserve_existing_details=preserve_existing_details,
        scope=scope,
        include_local_path_file=False,
        allow_existing_tenant_actor=allow_existing_tenant_actor,
    )
    return _upsert_process_result_file_in_transaction(cursor, file_record)


def get_process_history_result_file_by_archive_key(
    request_id: str,
    archive_key: str,
) -> dict[str, Any] | None:
    """用短查询读取已存在的幂等结果文件索引。"""

    normalized_archive_key = _normalize_process_history_archive_key(archive_key)
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT file_id AS id, activity_id AS request_id, file_role,
                       bucket, object_key, file_name AS original_filename,
                       content_type, file_size, sha256, archive_key,
                       availability_status, availability_checked_at, unavailable_reason,
                       created_at, UNIX_TIMESTAMP(created_at) AS created_at_epoch
                FROM tos_activity_files
                WHERE activity_id = %s
                  AND file_role = 'result_file'
                  AND archive_key = %s
                LIMIT 1
                """,
                (str(request_id or "").strip(), normalized_archive_key),
            )
            row = cursor.fetchone()
    return row or None


def _upsert_process_history_record_in_transaction(
    cursor: Any,
    record: dict[str, Any],
    *,
    module: dict[str, Any],
    preserve_existing_details: bool,
    scope: DataScope | None,
    include_local_path_file: bool,
    allow_existing_tenant_actor: bool = False,
) -> None:
    module_id = record["module_id"]
    status = record.get("status", "success")
    output_file = record.get("output_file", "")
    metadata = {
        "inputFiles": record.get("input_files") or [],
        "outputFile": output_file,
        "summary": record.get("summary") or [],
    }
    tenant_id = scope.tenant_id if scope and not scope.is_legacy_all else record.get("tenant_id")
    actor_user_id = scope.user_id if scope and not scope.is_legacy_all else record.get("actor_user_id")
    actor_username = scope.username if scope else str(record.get("actor_username_snapshot") or "")

    assert_activity_not_deleted(cursor, record["record_id"])
    cursor.execute(
        """
        SELECT tenant_id, actor_user_id
        FROM tos_activity_records
        WHERE activity_id = %s
        FOR UPDATE
        """,
        (record["record_id"],),
    )
    existing_scope = cursor.fetchone()
    if scope and not scope.is_legacy_all and existing_scope:
        _assert_process_history_scope_matches(
            existing_scope,
            tenant_id=str(tenant_id or ""),
            actor_user_id=str(actor_user_id or ""),
            allow_actor_mismatch=allow_existing_tenant_actor,
        )
    cursor.execute(
        """
        INSERT INTO tos_activity_records
          (activity_id, module_id, person_id, activity_type, activity_name,
           status, status_label, message, technical_message, metadata_json,
           duration_ms, created_at, source_system,
           tenant_id, actor_user_id, actor_username_snapshot)
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s,
                %s, %s, %s)
        ON DUPLICATE KEY UPDATE
          module_id = VALUES(module_id),
          person_id = VALUES(person_id),
          activity_type = VALUES(activity_type),
          activity_name = VALUES(activity_name),
          status_label = IF(
            %s AND LOWER(status) IN ('success', 'failed', 'error', 'dead'),
            status_label,
            VALUES(status_label)
          ),
          status = IF(
            %s AND LOWER(status) IN ('success', 'failed', 'error', 'dead'),
            status,
            VALUES(status)
          ),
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
            tenant_id,
            actor_user_id,
            actor_username,
            preserve_existing_details,
            preserve_existing_details,
            preserve_existing_details,
            preserve_existing_details,
            preserve_existing_details,
            preserve_existing_details,
            preserve_existing_details,
        ),
    )
    if include_local_path_file and output_file:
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


def _assert_process_history_scope_matches(
    existing_scope: dict[str, Any] | None,
    *,
    tenant_id: str,
    actor_user_id: str,
    allow_actor_mismatch: bool = False,
) -> None:
    if not existing_scope:
        return
    if str(existing_scope.get("tenant_id") or "") != str(tenant_id or ""):
        raise PermissionError("执行记录编号已属于其他数据范围。")
    if (
        not allow_actor_mismatch
        and str(existing_scope.get("actor_user_id") or "") != str(actor_user_id or "")
    ):
        raise PermissionError("执行记录编号已属于其他数据范围。")


def get_process_history_record(
    record_id: str,
    scope: DataScope | None = None,
) -> dict[str, Any] | None:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            scope_sql, scope_params = _activity_data_scope_condition(scope, "ar")
            cursor.execute(
                f"""
                SELECT ar.id, ar.activity_id AS record_id, ar.module_id, ar.person_id,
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
                       af.availability_status AS result_file_availability_status,
                       af.availability_checked_at AS result_file_availability_checked_at,
                       af.unavailable_reason AS result_file_unavailable_reason,
                       ar.created_at, ar.updated_at
                FROM tos_activity_records ar
                LEFT JOIN tos_activity_files af
                  ON af.file_id = (
                    SELECT MAX(af_candidate.file_id)
                    FROM tos_activity_files af_candidate
                    WHERE af_candidate.activity_id = ar.activity_id
                      AND af_candidate.file_role = 'result_file'
                      AND af_candidate.storage_provider = 'minio'
                      AND af_candidate.availability_status IN ('unknown', 'available')
                  )
                WHERE ar.activity_id = %s AND ar.activity_type <> 'automation'
                  {scope_sql}
                LIMIT 1
                """,
                (record_id, *scope_params),
            )
            row = cursor.fetchone()
    return row


def list_process_history_records(
    module_ids: list[str] | None = None,
    *,
    scope: DataScope | None = None,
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
        scope=scope,
    )
    params.extend([safe_limit, safe_offset])
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                f"""
                SELECT ar.id, ar.activity_id AS record_id, ar.module_id, ar.person_id,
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
                       af_download.availability_status AS result_file_availability_status,
                       af_download.availability_checked_at AS result_file_availability_checked_at,
                       af_download.unavailable_reason AS result_file_unavailable_reason,
                       ar.created_at, ar.updated_at
                FROM tos_activity_records ar
                LEFT JOIN tos_activity_files af_download
                  ON af_download.file_id = (
                    SELECT MAX(af_candidate.file_id)
                    FROM tos_activity_files af_candidate
                    WHERE af_candidate.activity_id = ar.activity_id
                      AND af_candidate.file_role = 'result_file'
                      AND af_candidate.storage_provider = 'minio'
                      AND af_candidate.availability_status IN ('unknown', 'available')
                  )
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
    scope: DataScope | None = None,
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
        scope=scope,
    )
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                f"""
                SELECT COUNT(DISTINCT ar.activity_id) AS total
                FROM tos_activity_records ar
                LEFT JOIN tos_activity_files af_download
                  ON af_download.file_id = (
                    SELECT MAX(af_candidate.file_id)
                    FROM tos_activity_files af_candidate
                    WHERE af_candidate.activity_id = ar.activity_id
                      AND af_candidate.file_role = 'result_file'
                      AND af_candidate.storage_provider = 'minio'
                      AND af_candidate.availability_status IN ('unknown', 'available')
                  )
                {where_clause}
                """,
                tuple(params),
            )
            row = cursor.fetchone() or {}
    return int(row.get("total") or 0)


def _build_process_history_filters(
    *,
    scope: DataScope | None = None,
    module_ids: list[str] | None = None,
    status: str | None = None,
    person_id: str | None = None,
    created_from: datetime | None = None,
    created_to: datetime | None = None,
    downloadable_only: bool = False,
) -> tuple[str, list[Any]]:
    conditions: list[str] = []
    params: list[Any] = []
    scope_sql, scope_params = _activity_data_scope_condition(
        scope,
        "ar",
        leading_and=False,
    )
    if scope_sql:
        conditions.append(scope_sql)
        params.extend(scope_params)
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
        conditions.append("af_download.availability_status IN ('unknown', 'available')")
    where_clause = f"WHERE {' AND '.join(conditions)}" if conditions else ""
    return where_clause, params


def _activity_data_scope_condition(
    scope: DataScope | None,
    alias: str,
    *,
    leading_and: bool = True,
) -> tuple[str, list[Any]]:
    if scope is None or scope.is_legacy_all:
        return "", []
    if not scope.tenant_id:
        raise ValueError("生产数据范围缺少 tenant_id。")
    prefix = "AND " if leading_and else ""
    include_legacy = can_access_legacy_unscoped_data(scope)
    params: list[Any] = [scope.tenant_id]
    if scope.visibility == "owner":
        if not scope.user_id:
            raise ValueError("本人数据范围缺少 user_id。")
        params.append(scope.user_id)
        scoped = f"{alias}.tenant_id = %s AND {alias}.actor_user_id = %s"
        if include_legacy:
            scoped = (
                f"(({scoped}) OR "
                f"({alias}.tenant_id IS NULL AND {alias}.actor_user_id IS NULL))"
            )
        return f"{prefix}{scoped}", params
    scoped = f"{alias}.tenant_id = %s"
    if include_legacy:
        scoped = f"({scoped} OR {alias}.tenant_id IS NULL)"
    return f"{prefix}{scoped}", params


def _tenant_data_scope_condition(
    scope: DataScope | None,
    alias: str,
    *,
    leading_and: bool = True,
) -> tuple[str, list[Any]]:
    """仅按租户隔离可共享业务配置。"""

    if scope is None or scope.is_legacy_all:
        return "", []
    if not scope.tenant_id:
        raise ValueError("生产数据范围缺少 tenant_id。")
    prefix = "AND " if leading_and else ""
    scoped = f"{alias}.tenant_id = %s"
    if can_access_legacy_unscoped_data(scope):
        scoped = f"({scoped} OR {alias}.tenant_id IS NULL)"
    return f"{prefix}{scoped}", [scope.tenant_id]


def _owned_data_scope_condition(
    scope: DataScope | None,
    alias: str,
    owner_column: str,
    *,
    leading_and: bool = True,
) -> tuple[str, list[Any]]:
    """按租户与创建人双重限制可修改的自动化资源。"""

    if scope is None or scope.is_legacy_all:
        return "", []
    if not scope.tenant_id or not scope.user_id:
        raise ValueError("生产本人数据范围缺少 tenant_id 或 user_id。")
    prefix = "AND " if leading_and else ""
    scoped = f"{alias}.tenant_id = %s AND {alias}.{owner_column} = %s"
    if can_access_legacy_unscoped_data(scope):
        scoped = (
            f"(({scoped}) OR "
            f"({alias}.tenant_id IS NULL AND {alias}.{owner_column} IS NULL))"
        )
    return f"{prefix}{scoped}", [scope.tenant_id, scope.user_id]


def insert_excel_upload_backup(backup: dict[str, Any]) -> dict[str, Any]:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            assert_activity_not_deleted(cursor, backup["request_id"])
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
            assert_activity_not_deleted(cursor, backup["request_id"])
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
            row = _upsert_process_result_file_in_transaction(cursor, file_record)
        connection.commit()
    return row or {}


def _upsert_process_result_file_in_transaction(
    cursor: Any,
    file_record: dict[str, Any],
) -> dict[str, Any]:
    request_id = str(file_record.get("request_id") or "").strip()
    if not request_id:
        raise ValueError("处理结果文件缺少 request_id。")
    archive_key = _normalize_process_history_archive_key(file_record.get("archive_key"))
    availability_status, unavailable_reason = _normalize_process_history_file_availability(
        file_record.get("availability_status") or "available",
        file_record.get("unavailable_reason") or "",
    )
    checked_at = file_record.get("availability_checked_at")
    if checked_at is None and availability_status != "unknown":
        checked_at = datetime.now(UTC).replace(tzinfo=None)

    assert_activity_not_deleted(cursor, request_id)
    cursor.execute(
        """
        INSERT INTO tos_activity_files
          (activity_id, file_role, file_role_label, storage_provider,
           bucket, object_key, file_name, content_type, file_size, sha256,
           archive_key, availability_status, availability_checked_at, unavailable_reason)
        VALUES (%s, 'result_file', '结果文件', 'minio', %s, %s, %s, %s, %s, %s,
                %s, %s, %s, %s)
        ON DUPLICATE KEY UPDATE
          file_id = LAST_INSERT_ID(file_id),
          bucket = IF(archive_key IS NULL, VALUES(bucket), bucket),
          object_key = IF(archive_key IS NULL, VALUES(object_key), object_key),
          file_name = IF(archive_key IS NULL, VALUES(file_name), file_name),
          content_type = IF(archive_key IS NULL, VALUES(content_type), content_type),
          file_size = IF(archive_key IS NULL, VALUES(file_size), file_size),
          sha256 = IF(archive_key IS NULL, VALUES(sha256), sha256),
          archive_key = COALESCE(VALUES(archive_key), archive_key),
          availability_status = VALUES(availability_status),
          availability_checked_at = VALUES(availability_checked_at),
          unavailable_reason = VALUES(unavailable_reason)
        """,
        (
            request_id,
            file_record["bucket"],
            file_record["object_key"],
            file_record.get("original_filename", ""),
            file_record.get("content_type", ""),
            max(0, int(file_record.get("file_size") or 0)),
            str(file_record.get("sha256") or ""),
            archive_key,
            availability_status,
            checked_at,
            unavailable_reason,
        ),
    )
    file_id = int(cursor.lastrowid or 0)
    if not file_id:
        if archive_key:
            cursor.execute(
                """
                SELECT file_id AS id
                FROM tos_activity_files
                WHERE activity_id = %s
                  AND file_role = 'result_file'
                  AND archive_key = %s
                LIMIT 1
                """,
                (request_id, archive_key),
            )
        else:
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
                    request_id,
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
               content_type, file_size, sha256, archive_key,
               availability_status, availability_checked_at, unavailable_reason,
               created_at, UNIX_TIMESTAMP(created_at) AS created_at_epoch
        FROM tos_activity_files
        WHERE file_id = %s
        LIMIT 1
        """,
        (file_id,),
    )
    return cursor.fetchone() or {}


def _normalize_process_history_archive_key(value: object) -> str | None:
    archive_key = str(value or "").strip().lower()
    if not archive_key:
        return None
    if not re.fullmatch(r"[a-f0-9]{32}", archive_key):
        raise ValueError("archive_key 必须是 32 位小写十六进制字符串。")
    return archive_key


def _normalize_process_history_file_availability(
    status: object,
    reason: object = "",
) -> tuple[str, str]:
    normalized_status = str(status or "").strip().lower()
    if normalized_status not in PROCESS_HISTORY_FILE_AVAILABILITY_STATUSES:
        raise ValueError("结果文件可用性状态无效。")
    normalized_reason = str(reason or "").strip()[:255]
    if normalized_status in {"unknown", "available"}:
        normalized_reason = ""
    return normalized_status, normalized_reason


def mark_process_history_file_availability(
    file_id: int,
    status: str,
    reason: str = "",
    scope: DataScope | None = None,
) -> bool:
    return mark_process_history_files_availability(
        [{"file_id": file_id, "status": status, "reason": reason}],
        scope=scope,
    ) > 0


def mark_process_history_file_availability_if_unchanged(
    file_id: int,
    status: str,
    reason: str = "",
    *,
    expected_status: str,
    expected_checked_at: Any,
    scope: DataScope | None = None,
) -> bool:
    """仅在下载探测所读快照未变化时更新可用性，避免覆盖恢复结果。"""

    normalized_file_id = int(file_id or 0)
    if normalized_file_id <= 0:
        raise ValueError("结果文件编号无效。")
    normalized_status, normalized_reason = _normalize_process_history_file_availability(
        status,
        reason,
    )
    normalized_expected_status = str(expected_status or "unknown").strip().lower()
    if normalized_expected_status not in PROCESS_HISTORY_FILE_AVAILABILITY_STATUSES:
        raise ValueError("结果文件预期可用性状态无效。")

    ensure_schema()
    scope_sql, scope_params = _activity_data_scope_condition(scope, "ar")
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                f"""
                UPDATE tos_activity_files af
                INNER JOIN tos_activity_records ar ON ar.activity_id = af.activity_id
                SET af.availability_status = %s,
                    af.availability_checked_at = IF(%s = 'unknown', NULL, CURRENT_TIMESTAMP),
                    af.unavailable_reason = %s
                WHERE af.file_id = %s
                  AND af.file_role = 'result_file'
                  AND ar.activity_type <> 'automation'
                  AND COALESCE(af.availability_status, 'unknown') = %s
                  AND af.availability_checked_at <=> %s
                  {scope_sql}
                """,
                (
                    normalized_status,
                    normalized_status,
                    normalized_reason,
                    normalized_file_id,
                    normalized_expected_status,
                    expected_checked_at,
                    *scope_params,
                ),
            )
            updated = max(0, int(cursor.rowcount or 0))
        connection.commit()
    return updated > 0


def mark_process_history_files_availability(
    updates: list[dict[str, Any]],
    *,
    scope: DataScope | None = None,
) -> int:
    """在一个事务内批量更新结果文件状态，供下载探测和对账复用。"""

    normalized_updates: list[tuple[int, str, str]] = []
    for update in updates:
        file_id = int(update.get("file_id") or 0)
        if file_id <= 0:
            raise ValueError("结果文件编号无效。")
        status, reason = _normalize_process_history_file_availability(
            update.get("status"),
            update.get("reason") or "",
        )
        normalized_updates.append((file_id, status, reason))
    if not normalized_updates:
        return 0

    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            updated_count = _mark_process_history_files_availability_in_transaction(
                cursor,
                normalized_updates,
                scope=scope,
            )
        connection.commit()
    return updated_count


def apply_process_history_reconciliation_batch(
    *,
    new_file_records: list[dict[str, Any]],
    availability_updates: list[dict[str, Any]],
) -> dict[str, Any]:
    """原子写入旧文件重归档索引并应用同批可用性核对结果。"""

    normalized_updates: list[tuple[int, str, str, str, Any]] = []
    for update in availability_updates:
        file_id = int(update.get("file_id") or 0)
        if file_id <= 0:
            raise ValueError("结果文件编号无效。")
        status, reason = _normalize_process_history_file_availability(
            update.get("status"),
            update.get("reason") or "",
        )
        expected_status = str(update.get("expected_status") or "unknown").strip().lower()
        if expected_status not in PROCESS_HISTORY_FILE_AVAILABILITY_STATUSES:
            raise ValueError("结果文件预期可用性状态无效。")
        normalized_updates.append(
            (
                file_id,
                status,
                reason,
                expected_status,
                update.get("expected_checked_at"),
            )
        )

    ensure_schema()
    stored_files: list[dict[str, Any]] = []
    conflict_count = 0
    skipped_update_file_ids: set[int] = set()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            for file_record in new_file_records:
                activity_id = str(file_record.get("request_id") or "").strip()
                expected_latest_file_id = int(
                    file_record.get("reconciliation_expected_latest_file_id") or 0
                )
                snapshot_file_ids = {
                    int(file_id)
                    for file_id in (
                        file_record.get("reconciliation_snapshot_file_ids") or []
                    )
                    if int(file_id) > 0
                }
                if not activity_id or expected_latest_file_id <= 0:
                    raise ValueError("旧结果重归档缺少并发校验快照。")

                # 锁定 activity 行，使正常归档事务的 activity upsert 与本次重验串行。
                cursor.execute(
                    """
                    SELECT activity_id
                    FROM tos_activity_records
                    WHERE activity_id = %s
                    LIMIT 1
                    FOR UPDATE
                    """,
                    (activity_id,),
                )
                activity_row = cursor.fetchone()
                cursor.execute(
                    """
                    SELECT file_id
                    FROM tos_activity_files
                    WHERE activity_id = %s
                      AND file_role = 'result_file'
                    ORDER BY file_id DESC
                    LIMIT 1
                    """,
                    (activity_id,),
                )
                latest_file_row = cursor.fetchone()
                current_latest_file_id = int(
                    (latest_file_row or {}).get("file_id") or 0
                )
                if activity_row is None or current_latest_file_id != expected_latest_file_id:
                    conflict_count += 1
                    skipped_update_file_ids.update(snapshot_file_ids)
                    continue

                stored_record = {
                    key: value
                    for key, value in file_record.items()
                    if not key.startswith("reconciliation_")
                }
                stored_files.append(
                    _upsert_process_result_file_in_transaction(cursor, stored_record)
                )
            updated_count = 0
            availability_conflict_count = 0
            for (
                file_id,
                status,
                reason,
                expected_status,
                expected_checked_at,
            ) in normalized_updates:
                if file_id in skipped_update_file_ids:
                    continue
                cursor.execute(
                    """
                    UPDATE tos_activity_files af
                    INNER JOIN tos_activity_records ar ON ar.activity_id = af.activity_id
                    SET af.availability_status = %s,
                        af.availability_checked_at = IF(%s = 'unknown', NULL, CURRENT_TIMESTAMP),
                        af.unavailable_reason = %s
                    WHERE af.file_id = %s
                      AND af.file_role = 'result_file'
                      AND ar.activity_type <> 'automation'
                      AND af.availability_status = %s
                      AND af.availability_checked_at <=> %s
                    """,
                    (
                        status,
                        status,
                        reason,
                        file_id,
                        expected_status,
                        expected_checked_at,
                    ),
                )
                affected_rows = max(0, int(cursor.rowcount or 0))
                updated_count += affected_rows
                if affected_rows == 0:
                    availability_conflict_count += 1
        connection.commit()
    return {
        "files": stored_files,
        "updated_count": updated_count,
        "conflict_count": conflict_count + availability_conflict_count,
    }


def _mark_process_history_files_availability_in_transaction(
    cursor: Any,
    updates: list[tuple[int, str, str]],
    *,
    scope: DataScope | None,
) -> int:
    scope_sql, scope_params = _activity_data_scope_condition(scope, "ar")
    updated_count = 0
    for file_id, status, reason in updates:
        cursor.execute(
            f"""
            UPDATE tos_activity_files af
            INNER JOIN tos_activity_records ar ON ar.activity_id = af.activity_id
            SET af.availability_status = %s,
                af.availability_checked_at = IF(%s = 'unknown', NULL, CURRENT_TIMESTAMP),
                af.unavailable_reason = %s
            WHERE af.file_id = %s
              AND af.file_role = 'result_file'
              AND ar.activity_type <> 'automation'
              {scope_sql}
            """,
            (status, status, reason, file_id, *scope_params),
        )
        updated_count += max(0, int(cursor.rowcount or 0))
    return updated_count


def list_process_history_reconciliation_batch(
    *,
    after_activity_id: int = 0,
    limit: int = 500,
    tenant_id: str | None = None,
) -> list[dict[str, Any]]:
    """按 activity 主键分页读取对账快照，避免多文件 JOIN 破坏分页边界。"""

    safe_after_id = max(0, int(after_activity_id or 0))
    safe_limit = max(1, min(int(limit or 500), 5000))
    normalized_tenant_id = str(tenant_id or "").strip()
    tenant_condition = "AND tenant_id = %s" if normalized_tenant_id else ""
    activity_params: list[Any] = [safe_after_id]
    if normalized_tenant_id:
        activity_params.append(normalized_tenant_id)
    activity_params.append(safe_limit)

    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                f"""
                SELECT id AS activity_row_id, activity_id, module_id, tenant_id,
                       created_at, updated_at
                FROM tos_activity_records
                WHERE id > %s
                  AND activity_type <> 'automation'
                  {tenant_condition}
                ORDER BY id ASC
                LIMIT %s
                """,
                tuple(activity_params),
            )
            activities = cursor.fetchall() or []
            if not activities:
                return []

            activity_ids = [str(row.get("activity_id") or "") for row in activities]
            placeholders = ", ".join(["%s"] * len(activity_ids))
            cursor.execute(
                f"""
                SELECT file_id, activity_id, file_role, storage_provider,
                       bucket, object_key, file_name, content_type, file_size, sha256,
                       archive_key, availability_status, availability_checked_at,
                       unavailable_reason, created_at
                FROM tos_activity_files
                WHERE activity_id IN ({placeholders})
                  AND file_role = 'result_file'
                ORDER BY activity_id ASC, file_id ASC
                """,
                tuple(activity_ids),
            )
            file_rows = cursor.fetchall() or []

    files_by_activity: dict[str, list[dict[str, Any]]] = {
        activity_id: [] for activity_id in activity_ids
    }
    for file_row in file_rows:
        activity_id = str(file_row.get("activity_id") or "")
        if activity_id in files_by_activity:
            files_by_activity[activity_id].append(file_row)
    return [
        {**activity, "files": files_by_activity.get(str(activity.get("activity_id") or ""), [])}
        for activity in activities
    ]


def list_indexed_process_history_object_keys(
    bucket: str,
    object_keys: list[str],
) -> set[str]:
    """只读查询一页对象键是否已有结果文件索引，不触发建表或迁移。"""

    normalized_bucket = str(bucket or "").strip()
    normalized_keys = sorted(
        {
            str(object_key or "").strip()
            for object_key in object_keys
            if str(object_key or "").strip()
        }
    )
    if not normalized_bucket or not normalized_keys:
        return set()
    if len(normalized_keys) > 5000:
        raise ValueError("单次对象索引查询数量过多。")

    placeholders = ", ".join(["%s"] * len(normalized_keys))
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                f"""
                SELECT DISTINCT object_key
                FROM tos_activity_files
                WHERE file_role = 'result_file'
                  AND bucket = %s
                  AND object_key IN ({placeholders})
                """,
                (normalized_bucket, *normalized_keys),
            )
            rows = cursor.fetchall() or []
    return {
        str(row.get("object_key") or "").strip()
        for row in rows
        if str(row.get("object_key") or "").strip()
    }


def get_process_history_result_file(
    file_id: int,
    scope: DataScope | None = None,
) -> dict[str, Any] | None:
    ensure_schema()
    with mysql_connection() as connection:
        with connection.cursor() as cursor:
            scope_sql, scope_params = _activity_data_scope_condition(scope, "ar")
            cursor.execute(
                f"""
                SELECT af.file_id AS id, af.activity_id AS record_id, af.file_role,
                       af.bucket, af.object_key, af.file_name AS original_filename,
                       af.content_type, af.file_size, af.sha256, af.archive_key,
                       af.availability_status, af.availability_checked_at,
                       af.unavailable_reason, af.created_at
                FROM tos_activity_files af
                INNER JOIN tos_activity_records ar
                  ON ar.activity_id = af.activity_id
                WHERE af.file_id = %s
                  AND af.file_role = 'result_file'
                  AND af.storage_provider = 'minio'
                  AND af.availability_status IN ('unknown', 'available')
                  AND ar.activity_type <> 'automation'
                  {scope_sql}
                LIMIT 1
                """,
                (file_id, *scope_params),
            )
            row = cursor.fetchone()
    return row


def list_automation_run_files(
    run_id: str,
    *,
    scope: DataScope | None = None,
) -> list[dict[str, Any]]:
    ensure_schema()

    def _read() -> list[dict[str, Any]]:
        with mysql_connection() as connection:
            with connection.cursor() as cursor:
                scope_sql, scope_params = _activity_data_scope_condition(scope, "ar")
                cursor.execute(
                    f"""
                    SELECT af.file_id AS id, af.activity_id AS run_id, af.file_role,
                           af.bucket, af.object_key, af.file_name AS original_filename,
                           af.content_type, af.file_size, af.sha256, af.created_at,
                           UNIX_TIMESTAMP(af.created_at) AS created_at_epoch
                    FROM tos_activity_files af
                    INNER JOIN tos_activity_records ar ON ar.activity_id = af.activity_id
                    WHERE af.activity_id = %s AND ar.activity_type = 'automation'
                      {scope_sql}
                    ORDER BY af.created_at ASC, af.file_id ASC
                    """,
                    (run_id, *scope_params),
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


def get_automation_run_file(
    file_id: int,
    *,
    scope: DataScope | None = None,
) -> dict[str, Any] | None:
    ensure_schema()

    def _read() -> dict[str, Any] | None:
        with mysql_connection() as connection:
            with connection.cursor() as cursor:
                activity_scope_sql, activity_scope_params = _activity_data_scope_condition(
                    scope,
                    "ar",
                    leading_and=False,
                )
                batch_scope_sql, batch_scope_params = _owned_data_scope_condition(
                    scope,
                    "ab",
                    "owner_user_id",
                    leading_and=False,
                )
                cursor.execute(
                    f"""
                    SELECT af.file_id AS id, af.activity_id AS run_id,
                           COALESCE(ar.module_id, ab.automation_id) AS automation_id,
                           af.file_role,
                           af.bucket, af.object_key, af.file_name AS original_filename,
                           af.content_type, af.file_size, af.sha256, af.created_at,
                           UNIX_TIMESTAMP(af.created_at) AS created_at_epoch
                    FROM tos_activity_files af
                    LEFT JOIN tos_activity_records ar ON ar.activity_id = af.activity_id
                    LEFT JOIN tos_automation_batches ab ON ab.batch_id = af.activity_id
                    WHERE af.file_id = %s
                      AND (
                        (ar.activity_type = 'automation' AND {activity_scope_sql or '1 = 1'})
                        OR
                        (ar.activity_id IS NULL AND ab.batch_id IS NOT NULL
                         AND {batch_scope_sql or '1 = 1'})
                      )
                    LIMIT 1
                    """,
                    (
                        file_id,
                        *activity_scope_params,
                        *batch_scope_params,
                    ),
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
      tenant_id CHAR(36) NULL,
      actor_user_id CHAR(36) NULL,
      actor_username_snapshot VARCHAR(64) NULL,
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
      retention_at DATETIME NULL COMMENT '下载中心预计清理时间',
      retention_hold TINYINT(1) NOT NULL DEFAULT 0 COMMENT '是否暂停自动清理',
      retention_policy_days SMALLINT UNSIGNED NULL COMMENT '生成清理时间时采用的保留天数',
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      source_system VARCHAR(96) NOT NULL DEFAULT 'tos',
      UNIQUE KEY uq_tos_activity_id (activity_id),
      KEY idx_tos_activity_created (created_at),
      KEY idx_tos_activity_person_created (person_id, created_at),
      KEY idx_tos_activity_module_created (module_id, created_at),
      KEY idx_tos_activity_status_created (status, created_at),
      KEY idx_tos_activity_type_created (activity_type, created_at),
      KEY idx_tos_activity_retention (retention_hold, status, retention_at, id),
      KEY idx_tos_activity_tenant_created (tenant_id, created_at, id)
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
      archive_key CHAR(32) NULL COMMENT '处理结果归档幂等键',
      availability_status VARCHAR(16) NOT NULL DEFAULT 'unknown' COMMENT '对象可用性状态',
      availability_checked_at DATETIME NULL COMMENT '最近一次对象可用性核对时间',
      unavailable_reason VARCHAR(255) NOT NULL DEFAULT '' COMMENT '对象不可用的脱敏原因',
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      KEY idx_tos_activity_files_activity (activity_id, created_at),
      KEY idx_tos_activity_files_created (created_at, file_id),
      KEY idx_tos_activity_file_available
        (activity_id, file_role, storage_provider, availability_status, file_id),
      UNIQUE KEY uq_tos_activity_file_archive (activity_id, file_role, archive_key),
      UNIQUE KEY uq_tos_activity_file_object (activity_id, file_role, object_key(191), file_name(191))
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS tos_activity_deletion_tombstones (
      activity_id VARCHAR(128) NOT NULL PRIMARY KEY,
      tenant_id CHAR(36) NULL,
      requested_by CHAR(36) NULL,
      requested_by_username VARCHAR(64) NULL,
      deleted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      KEY idx_tos_activity_delete_tenant_time (tenant_id, deleted_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS tos_object_cleanup_jobs (
      cleanup_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      cleanup_key CHAR(64) NOT NULL,
      bucket VARCHAR(128) NOT NULL,
      object_key VARCHAR(1024) NOT NULL,
      status VARCHAR(24) NOT NULL DEFAULT 'pending',
      attempt_count INT UNSIGNED NOT NULL DEFAULT 0,
      available_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      locked_at DATETIME NULL,
      claim_token CHAR(36) NULL,
      last_error VARCHAR(2000) NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      completed_at DATETIME NULL,
      UNIQUE KEY uq_tos_object_cleanup_key (cleanup_key),
      KEY idx_tos_object_cleanup_claim (status, available_at, cleanup_id),
      KEY idx_tos_object_cleanup_stale (status, locked_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS tos_automation_batches (
      batch_id VARCHAR(128) NOT NULL PRIMARY KEY,
      tenant_id CHAR(36) NULL,
      owner_user_id CHAR(36) NULL,
      owner_username_snapshot VARCHAR(64) NULL,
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
      artifact_refs_synced_at DATETIME NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      KEY idx_tos_automation_batches_auto_updated (automation_id, updated_at),
      KEY idx_tos_automation_batches_status_updated (status, updated_at),
      KEY idx_tos_automation_batches_run (run_id),
      KEY idx_tos_automation_batches_artifact_sync (artifact_refs_synced_at, updated_at),
      KEY idx_tos_automation_batches_tenant_owner_auto_updated
        (tenant_id, owner_user_id, automation_id, updated_at)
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
      tenant_id CHAR(36) NULL,
      owner_user_id CHAR(36) NULL,
      owner_username_snapshot VARCHAR(64) NULL,
      module_id VARCHAR(128) NOT NULL,
      account_key VARCHAR(128) NOT NULL DEFAULT 'default',
      username VARCHAR(255) NOT NULL,
      password_ciphertext TEXT NOT NULL,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_tos_login_accounts_tenant (tenant_id, module_id, account_key),
      KEY idx_tos_login_accounts_module (module_id, is_active),
      KEY idx_tos_login_accounts_tenant_owner_module
        (tenant_id, owner_user_id, module_id, account_key, is_active)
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
    CREATE TABLE IF NOT EXISTS tos_download_retention_settings (
      setting_key VARCHAR(32) NOT NULL PRIMARY KEY,
      enabled TINYINT(1) NOT NULL DEFAULT 0,
      retention_days SMALLINT UNSIGNED NOT NULL DEFAULT 60,
      scan_interval_seconds INT UNSIGNED NOT NULL DEFAULT 3600,
      batch_size SMALLINT UNSIGNED NOT NULL DEFAULT 500,
      dry_run TINYINT(1) NOT NULL DEFAULT 1,
      updated_by CHAR(36) NULL,
      updated_by_username VARCHAR(64) NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    """,
    """
    CREATE TABLE IF NOT EXISTS tos_download_retention_runs (
      run_id CHAR(36) NOT NULL PRIMARY KEY,
      trigger_type VARCHAR(24) NOT NULL,
      triggered_by VARCHAR(64) NOT NULL DEFAULT 'system',
      status VARCHAR(24) NOT NULL DEFAULT 'running',
      dry_run TINYINT(1) NOT NULL DEFAULT 1,
      retention_days SMALLINT UNSIGNED NOT NULL,
      cutoff_at DATETIME NOT NULL,
      eligible_activity_count INT UNSIGNED NOT NULL DEFAULT 0,
      eligible_batch_count INT UNSIGNED NOT NULL DEFAULT 0,
      deleted_activity_count INT UNSIGNED NOT NULL DEFAULT 0,
      deleted_batch_count INT UNSIGNED NOT NULL DEFAULT 0,
      deleted_file_count INT UNSIGNED NOT NULL DEFAULT 0,
      cleanup_queued_count INT UNSIGNED NOT NULL DEFAULT 0,
      releasable_bytes BIGINT UNSIGNED NOT NULL DEFAULT 0,
      error_message VARCHAR(2000) NULL,
      started_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      finished_at DATETIME NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      KEY idx_tos_download_retention_runs_started (started_at, run_id),
      KEY idx_tos_download_retention_runs_status (status, started_at)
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

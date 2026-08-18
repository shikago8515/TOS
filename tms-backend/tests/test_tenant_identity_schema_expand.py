import re
import unittest
from contextlib import AbstractContextManager
from typing import Any
from unittest.mock import patch

from utils import mysql_store, ticket_owner_schedule_store


def _table_ddl(table_name: str, statements: tuple[str, ...] | list[str]) -> str:
    marker = f"CREATE TABLE IF NOT EXISTS {table_name}"
    return next(statement for statement in statements if marker in statement)


class _CursorContext(AbstractContextManager):
    def __init__(self, cursor: Any) -> None:
        self.cursor = cursor

    def __enter__(self) -> Any:
        return self.cursor

    def __exit__(self, *_args: Any) -> bool:
        return False


class _ConnectionContext(AbstractContextManager):
    def __init__(self, connection: Any) -> None:
        self.connection = connection

    def __enter__(self) -> Any:
        return self.connection

    def __exit__(self, *_args: Any) -> bool:
        return False


class _MigrationCursor:
    def __init__(
        self,
        *,
        columns: set[tuple[str, str]] | None = None,
        indexes: set[tuple[str, str]] | None = None,
        ledger: set[str] | None = None,
        crash_after_ddl: int | None = None,
        events: list[tuple[str, tuple[Any, ...]]] | None = None,
    ) -> None:
        self.columns = columns if columns is not None else set()
        self.indexes = indexes if indexes is not None else set()
        self.ledger = ledger if ledger is not None else set()
        self.crash_after_ddl = crash_after_ddl
        self.events = events if events is not None else []
        self.ddl_count = 0
        self._row: Any = None

    def execute(self, sql: str, params: tuple[Any, ...] = ()) -> None:
        normalized = " ".join(str(sql).split())
        self.events.append((normalized, tuple(params)))
        lowered = normalized.lower()

        if "select get_lock" in lowered:
            self._row = {"lock_acquired": 1}
            return
        if "select release_lock" in lowered:
            self._row = {"lock_released": 1}
            return
        if lowered.startswith("select migration_key"):
            migration_key = str(params[0])
            self._row = {"migration_key": migration_key} if migration_key in self.ledger else None
            return
        if "from information_schema.columns" in lowered:
            self._row = {"present": 1} if tuple(params) in self.columns else None
            return
        if "from information_schema.statistics" in lowered:
            self._row = {"present": 1} if tuple(params) in self.indexes else None
            return

        column_match = re.fullmatch(
            r"ALTER TABLE `([^`]+)` ADD COLUMN `([^`]+)` (.+)",
            normalized,
            flags=re.IGNORECASE,
        )
        if column_match:
            self.columns.add((column_match.group(1), column_match.group(2)))
            self._after_ddl()
            return

        index_match = re.fullmatch(
            r"ALTER TABLE `([^`]+)` ADD INDEX `([^`]+)` \(.+\)",
            normalized,
            flags=re.IGNORECASE,
        )
        if index_match:
            self.indexes.add((index_match.group(1), index_match.group(2)))
            self._after_ddl()
            return

        index_swap_match = re.fullmatch(
            r"ALTER TABLE `([^`]+)` DROP INDEX `([^`]+)`, "
            r"ADD UNIQUE INDEX `([^`]+)` \(.+\)",
            normalized,
            flags=re.IGNORECASE,
        )
        if index_swap_match:
            table_name, old_index, new_index = index_swap_match.groups()
            self.indexes.discard((table_name, old_index))
            self.indexes.add((table_name, new_index))
            self._after_ddl()
            return

        unique_index_match = re.fullmatch(
            r"ALTER TABLE `([^`]+)` ADD UNIQUE INDEX `([^`]+)` \(.+\)",
            normalized,
            flags=re.IGNORECASE,
        )
        if unique_index_match:
            self.indexes.add((unique_index_match.group(1), unique_index_match.group(2)))
            self._after_ddl()
            return

        drop_index_match = re.fullmatch(
            r"ALTER TABLE `([^`]+)` DROP INDEX `([^`]+)`",
            normalized,
            flags=re.IGNORECASE,
        )
        if drop_index_match:
            self.indexes.discard((drop_index_match.group(1), drop_index_match.group(2)))
            self._after_ddl()
            return

        if lowered.startswith("insert ignore into tos_schema_migrations"):
            self.ledger.add(str(params[0]))
            self._row = None
            return

        self._row = None

    def fetchone(self) -> Any:
        row = self._row
        self._row = None
        return row

    def _after_ddl(self) -> None:
        self.ddl_count += 1
        self._row = None
        if self.crash_after_ddl == self.ddl_count:
            raise ConnectionError("simulated connection loss after committed DDL")


class TenantIdentitySchemaExpandTests(unittest.TestCase):
    def test_new_table_ddl_contains_only_nullable_logical_identity_columns(self) -> None:
        activity_ddl = _table_ddl("tos_activity_records", mysql_store.SCHEMA_DDL)
        batch_ddl = _table_ddl("tos_automation_batches", mysql_store.SCHEMA_DDL)
        account_ddl = _table_ddl("tos_login_accounts", mysql_store.SCHEMA_DDL)
        schedule_ddl = _table_ddl(
            "tos_ticket_owner_schedules",
            ticket_owner_schedule_store.SCHEDULE_SCHEMA_DDL,
        )

        self.assertIn("tenant_id CHAR(36) NULL", activity_ddl)
        self.assertIn("actor_user_id CHAR(36) NULL", activity_ddl)
        self.assertIn("actor_username_snapshot VARCHAR(64) NULL", activity_ddl)
        for ddl in (batch_ddl, account_ddl, schedule_ddl):
            self.assertIn("tenant_id CHAR(36) NULL", ddl)
            self.assertIn("owner_user_id CHAR(36) NULL", ddl)
            self.assertIn("owner_username_snapshot VARCHAR(64) NULL", ddl)

        scoped_ddl = "\n".join((activity_ddl, batch_ddl, account_ddl, schedule_ddl)).upper()
        self.assertNotIn("FOREIGN KEY", scoped_ddl)
        self.assertNotIn("REFERENCES TOS_IDENTITY", scoped_ddl)
        self.assertIn(
            "UNIQUE KEY uq_tos_login_accounts_tenant (tenant_id, module_id, account_key)",
            account_ddl,
        )
        self.assertNotIn(
            "UNIQUE KEY uq_tos_login_accounts (module_id, account_key)",
            account_ddl,
        )

        self.assertEqual(
            set(mysql_store.TENANT_IDENTITY_EXPAND_COLUMNS),
            {
                ("tos_activity_records", "tenant_id", "CHAR(36) NULL"),
                ("tos_activity_records", "actor_user_id", "CHAR(36) NULL"),
                ("tos_activity_records", "actor_username_snapshot", "VARCHAR(64) NULL"),
                ("tos_automation_batches", "tenant_id", "CHAR(36) NULL"),
                ("tos_automation_batches", "owner_user_id", "CHAR(36) NULL"),
                ("tos_automation_batches", "owner_username_snapshot", "VARCHAR(64) NULL"),
                ("tos_login_accounts", "tenant_id", "CHAR(36) NULL"),
                ("tos_login_accounts", "owner_user_id", "CHAR(36) NULL"),
                ("tos_login_accounts", "owner_username_snapshot", "VARCHAR(64) NULL"),
            },
        )
        self.assertEqual(
            set(ticket_owner_schedule_store.TENANT_IDENTITY_SCHEDULE_EXPAND_COLUMNS),
            {
                ("tos_ticket_owner_schedules", "tenant_id", "CHAR(36) NULL"),
                ("tos_ticket_owner_schedules", "owner_user_id", "CHAR(36) NULL"),
                (
                    "tos_ticket_owner_schedules",
                    "owner_username_snapshot",
                    "VARCHAR(64) NULL",
                ),
            },
        )

    def test_new_indexes_follow_existing_tenant_scoped_query_shapes(self) -> None:
        core_ddl = "\n".join(mysql_store.SCHEMA_DDL)
        schedule_ddl = "\n".join(ticket_owner_schedule_store.SCHEDULE_SCHEMA_DDL)

        self.assertIn(
            "idx_tos_activity_tenant_created (tenant_id, created_at, id)",
            core_ddl,
        )
        self.assertRegex(
            core_ddl,
            r"idx_tos_automation_batches_tenant_owner_auto_updated\s+"
            r"\(tenant_id, owner_user_id, automation_id, updated_at\)",
        )
        self.assertRegex(
            core_ddl,
            r"idx_tos_login_accounts_tenant_owner_module\s+"
            r"\(tenant_id, owner_user_id, module_id, account_key, is_active\)",
        )
        self.assertRegex(
            schedule_ddl,
            r"idx_ticket_owner_schedule_tenant_owner_updated\s+"
            r"\(tenant_id, owner_user_id, deleted_at, updated_at\)",
        )
        self.assertNotIn("idx_ticket_owner_schedule_tenant_due", schedule_ddl)
        self.assertEqual(
            set(mysql_store.TENANT_IDENTITY_EXPAND_INDEXES),
            {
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
                    (
                        "tenant_id",
                        "owner_user_id",
                        "module_id",
                        "account_key",
                        "is_active",
                    ),
                ),
            },
        )
        self.assertEqual(
            set(ticket_owner_schedule_store.TENANT_IDENTITY_SCHEDULE_EXPAND_INDEXES),
            {
                (
                    "tos_ticket_owner_schedules",
                    "idx_ticket_owner_schedule_tenant_owner_updated",
                    ("tenant_id", "owner_user_id", "deleted_at", "updated_at"),
                ),
            },
        )

    def test_expand_migration_is_append_only_and_resumes_after_committed_ddl(self) -> None:
        columns: set[tuple[str, str]] = set()
        indexes: set[tuple[str, str]] = set()
        ledger: set[str] = set()
        first_events: list[tuple[str, tuple[Any, ...]]] = []
        first_cursor = _MigrationCursor(
            columns=columns,
            indexes=indexes,
            ledger=ledger,
            crash_after_ddl=1,
            events=first_events,
        )

        with self.assertRaises(ConnectionError):
            mysql_store.apply_additive_schema_migration(
                first_cursor,
                migration_key=mysql_store.TENANT_IDENTITY_EXPAND_MIGRATION_KEY,
                columns=mysql_store.TENANT_IDENTITY_EXPAND_COLUMNS,
                indexes=mysql_store.TENANT_IDENTITY_EXPAND_INDEXES,
            )

        self.assertEqual(len(columns), 1)
        self.assertNotIn(mysql_store.TENANT_IDENTITY_EXPAND_MIGRATION_KEY, ledger)

        retry_events: list[tuple[str, tuple[Any, ...]]] = []
        retry_cursor = _MigrationCursor(
            columns=columns,
            indexes=indexes,
            ledger=ledger,
            events=retry_events,
        )
        changed = mysql_store.apply_additive_schema_migration(
            retry_cursor,
            migration_key=mysql_store.TENANT_IDENTITY_EXPAND_MIGRATION_KEY,
            columns=mysql_store.TENANT_IDENTITY_EXPAND_COLUMNS,
            indexes=mysql_store.TENANT_IDENTITY_EXPAND_INDEXES,
        )

        self.assertTrue(changed)
        self.assertEqual(len(columns), len(mysql_store.TENANT_IDENTITY_EXPAND_COLUMNS))
        self.assertEqual(len(indexes), len(mysql_store.TENANT_IDENTITY_EXPAND_INDEXES))
        self.assertIn(mysql_store.TENANT_IDENTITY_EXPAND_MIGRATION_KEY, ledger)
        retry_sql = [sql for sql, _params in retry_events]
        self.assertTrue(any("information_schema.COLUMNS" in sql for sql in retry_sql))
        self.assertTrue(any("information_schema.STATISTICS" in sql for sql in retry_sql))

        all_alter_sql = [
            sql
            for sql, _params in (*first_events, *retry_events)
            if sql.upper().startswith("ALTER TABLE")
        ]
        self.assertEqual(
            len(all_alter_sql),
            len(mysql_store.TENANT_IDENTITY_EXPAND_COLUMNS)
            + len(mysql_store.TENANT_IDENTITY_EXPAND_INDEXES),
        )
        for sql in all_alter_sql:
            upper_sql = sql.upper()
            self.assertRegex(upper_sql, r"^ALTER TABLE .+ ADD (COLUMN|INDEX) ")
            self.assertNotIn(" DROP ", upper_sql)
            self.assertNotIn(" RENAME ", upper_sql)
            self.assertNotIn(" FOREIGN KEY ", upper_sql)
            if " ADD COLUMN " in upper_sql:
                self.assertTrue(upper_sql.endswith(" NULL"))
                self.assertNotIn(" DEFAULT ", upper_sql)

        no_op_cursor = _MigrationCursor(columns=columns, indexes=indexes, ledger=ledger)
        changed_again = mysql_store.apply_additive_schema_migration(
            no_op_cursor,
            migration_key=mysql_store.TENANT_IDENTITY_EXPAND_MIGRATION_KEY,
            columns=mysql_store.TENANT_IDENTITY_EXPAND_COLUMNS,
            indexes=mysql_store.TENANT_IDENTITY_EXPAND_INDEXES,
        )
        self.assertFalse(changed_again)
        self.assertFalse(any(
            sql.upper().startswith("ALTER TABLE")
            for sql, _params in no_op_cursor.events
        ))

    def test_schema_lock_is_connection_scoped_and_marker_commits_before_release(self) -> None:
        events: list[str] = []

        class Cursor:
            def __init__(self) -> None:
                self._row: Any = None

            def execute(self, sql: str, _params: tuple[Any, ...] = ()) -> None:
                normalized = " ".join(str(sql).split())
                events.append(normalized)
                if "GET_LOCK" in normalized:
                    self._row = {"lock_acquired": 1}
                elif "RELEASE_LOCK" in normalized:
                    self._row = {"lock_released": 1}
                else:
                    self._row = None

            def fetchone(self) -> Any:
                row = self._row
                self._row = None
                return row

        class Connection:
            def __init__(self) -> None:
                self.cursor_instance = Cursor()

            def cursor(self) -> _CursorContext:
                return _CursorContext(self.cursor_instance)

            def commit(self) -> None:
                events.append("COMMIT")

        connection = Connection()
        with (
            patch.object(mysql_store, "_schema_ready", False),
            patch.object(mysql_store, "_create_database_if_needed"),
            patch.object(mysql_store, "SCHEMA_DDL", ()),
            patch.object(mysql_store, "_apply_schema_migrations", side_effect=lambda _cursor: events.append("APPLY")),
            patch.object(mysql_store, "ensure_oc_schema", side_effect=lambda _cursor: events.append("ENSURE_OC")),
            patch.object(mysql_store, "_seed_default_tos_modules"),
            patch.object(mysql_store, "_seed_default_oc_factories"),
            patch.object(
                mysql_store,
                "mysql_connection",
                return_value=_ConnectionContext(connection),
            ),
            patch.object(mysql_store, "_schema_migration_lock_name", return_value="tos-test-lock"),
        ):
            mysql_store.ensure_schema()

        get_lock_index = next(index for index, event in enumerate(events) if "GET_LOCK" in event)
        apply_index = events.index("APPLY")
        ensure_oc_index = events.index("ENSURE_OC")
        first_commit_index = events.index("COMMIT")
        release_index = next(index for index, event in enumerate(events) if "RELEASE_LOCK" in event)
        self.assertLess(get_lock_index, apply_index)
        self.assertLess(apply_index, ensure_oc_index)
        self.assertLess(ensure_oc_index, first_commit_index)
        self.assertLess(apply_index, first_commit_index)
        self.assertLess(first_commit_index, release_index)

    def test_credential_unique_key_is_replaced_atomically_and_idempotently(self) -> None:
        indexes = {
            ("tos_login_accounts", mysql_store._LEGACY_CREDENTIAL_UNIQUE_INDEX),
        }
        ledger: set[str] = set()
        cursor = _MigrationCursor(indexes=indexes, ledger=ledger)

        changed = mysql_store.apply_credential_tenant_unique_migration(cursor)

        self.assertTrue(changed)
        self.assertNotIn(
            ("tos_login_accounts", mysql_store._LEGACY_CREDENTIAL_UNIQUE_INDEX),
            indexes,
        )
        self.assertIn(
            ("tos_login_accounts", mysql_store._TENANT_CREDENTIAL_UNIQUE_INDEX),
            indexes,
        )
        self.assertIn(mysql_store.CREDENTIAL_TENANT_UNIQUE_MIGRATION_KEY, ledger)
        alter_sql = [
            sql
            for sql, _params in cursor.events
            if sql.upper().startswith("ALTER TABLE")
        ]
        self.assertEqual(len(alter_sql), 1)
        self.assertIn("DROP INDEX", alter_sql[0].upper())
        self.assertIn("ADD UNIQUE INDEX", alter_sql[0].upper())
        self.assertNotIn("DELETE FROM", " ".join(alter_sql).upper())

        retry = _MigrationCursor(indexes=indexes, ledger=ledger)
        self.assertFalse(mysql_store.apply_credential_tenant_unique_migration(retry))
        self.assertFalse(any(
            sql.upper().startswith("ALTER TABLE")
            for sql, _params in retry.events
        ))

    def test_schedule_expand_uses_the_same_guarded_migration_helper(self) -> None:
        events: list[str] = []
        cursor = _MigrationCursor(events=[])

        class Connection:
            def cursor(self) -> _CursorContext:
                return _CursorContext(cursor)

            def commit(self) -> None:
                events.append("COMMIT")

        connection = Connection()
        with (
            patch.object(ticket_owner_schedule_store, "_schema_ready", False),
            patch.object(
                ticket_owner_schedule_store,
                "ensure_automation_schema",
                side_effect=lambda: events.append("CORE_READY"),
            ),
            patch.object(ticket_owner_schedule_store, "SCHEDULE_SCHEMA_DDL", ()),
            patch.object(
                ticket_owner_schedule_store,
                "mysql_connection",
                return_value=_ConnectionContext(connection),
            ),
            patch.object(mysql_store, "_schema_migration_lock_name", return_value="tos-test-lock"),
        ):
            ticket_owner_schedule_store.ensure_ticket_owner_schedule_schema()

        self.assertEqual(events[0], "CORE_READY")
        self.assertEqual(events[-1], "COMMIT")
        self.assertIn(
            ticket_owner_schedule_store.TENANT_IDENTITY_SCHEDULE_EXPAND_MIGRATION_KEY,
            cursor.ledger,
        )
        statements = "\n".join(sql for sql, _params in cursor.events)
        self.assertIn("GET_LOCK", statements)
        self.assertIn("information_schema.COLUMNS", statements)
        self.assertIn("information_schema.STATISTICS", statements)
        self.assertIn("RELEASE_LOCK", statements)


if __name__ == "__main__":
    unittest.main()

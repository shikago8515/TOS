from __future__ import annotations

import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from utils import mysql_store


TEST_CONFIG = {
    "host": "db.internal",
    "port": 3306,
    "database": "tos",
    "username": "tos_app",
    "password": "secret",
    "charset": "utf8mb4",
    "connect_timeout": 8,
    "read_timeout": 15,
    "write_timeout": 15,
    "pool_size": 2,
    "pool_min_size": 1,
    "pool_acquire_timeout": 1,
    "pool_recycle_seconds": 1800,
    "pool_validation_interval_seconds": 30,
}


class MySqlConnectionPoolTests(unittest.TestCase):
    def tearDown(self) -> None:
        mysql_store.close_mysql_connection_pools()

    def test_mysql_connection_reuses_the_same_authenticated_connection(self) -> None:
        connection = MagicMock()
        connection.open = True
        pymysql = SimpleNamespace(
            connect=MagicMock(return_value=connection),
            cursors=SimpleNamespace(DictCursor=object()),
        )

        with (
            patch.object(mysql_store, "get_mysql_config", return_value=dict(TEST_CONFIG)),
            patch.object(mysql_store, "_import_pymysql", return_value=pymysql),
        ):
            with mysql_store.mysql_connection() as first:
                self.assertIs(first, connection)
            with mysql_store.mysql_connection() as second:
                self.assertIs(second, connection)

        pymysql.connect.assert_called_once()
        self.assertEqual(connection.rollback.call_count, 2)

    def test_broken_connection_is_discarded_instead_of_returned_to_pool(self) -> None:
        broken = MagicMock()
        broken.open = True
        broken.rollback.side_effect = RuntimeError("connection lost")
        replacement = MagicMock()
        replacement.open = True
        pymysql = SimpleNamespace(
            connect=MagicMock(side_effect=[broken, replacement]),
            cursors=SimpleNamespace(DictCursor=object()),
        )

        with (
            patch.object(mysql_store, "get_mysql_config", return_value=dict(TEST_CONFIG)),
            patch.object(mysql_store, "_import_pymysql", return_value=pymysql),
        ):
            with mysql_store.mysql_connection() as first:
                self.assertIs(first, broken)
            with mysql_store.mysql_connection() as second:
                self.assertIs(second, replacement)

        self.assertEqual(pymysql.connect.call_count, 2)
        broken.close.assert_called_once()

    def test_warm_pool_releases_successful_connections_when_another_open_fails(self) -> None:
        pooled = mysql_store._PooledMySqlConnection(MagicMock(), 1.0, 1.0)
        pool = MagicMock()
        pool.max_size = 2
        pool.acquire.side_effect = [pooled, RuntimeError("authentication failed")]

        with (
            patch.object(mysql_store, "get_mysql_config", return_value=dict(TEST_CONFIG)),
            patch.object(mysql_store, "_get_mysql_connection_pool", return_value=pool),
        ):
            with self.assertRaisesRegex(RuntimeError, "authentication failed"):
                mysql_store.warm_mysql_connection_pool(2)

        pool.release.assert_called_once_with(pooled)


if __name__ == "__main__":
    unittest.main()

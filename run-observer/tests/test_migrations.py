from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.store import MySqlEventStore  # noqa: E402


class _Cursor:
    def __init__(self, executed: list[str]) -> None:
        self.executed = executed

    def __enter__(self) -> "_Cursor":
        return self

    def __exit__(self, *_args: object) -> None:
        return None

    def execute(self, statement: str) -> None:
        self.executed.append(statement)


class _Connection:
    def __init__(self, commits: list[int]) -> None:
        self.executed: list[str] = []
        self._commits = commits

    def cursor(self) -> _Cursor:
        return _Cursor(self.executed)

    def commit(self) -> None:
        self._commits.append(1)


class _Acquire:
    def __init__(self, connection: _Connection) -> None:
        self.connection = connection

    def __enter__(self) -> _Connection:
        return self.connection

    def __exit__(self, *_args: object) -> None:
        return None


class _Pool:
    def __init__(self) -> None:
        self.commits: list[int] = []
        self.connections: list[_Connection] = []

    def acquire(self) -> _Acquire:
        connection = _Connection(self.commits)
        self.connections.append(connection)
        return _Acquire(connection)


class MigrationRunnerTests(unittest.TestCase):
    def test_each_migration_commits_before_the_next_file(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            migration_dir = Path(directory) / "migrations"
            migration_dir.mkdir()
            (migration_dir / "001.sql").write_text("SELECT 1; SELECT 2;", encoding="utf-8")
            (migration_dir / "004.sql").write_text("SELECT 4;", encoding="utf-8")
            fake_store_file = Path(directory) / "app" / "store.py"
            fake_store_file.parent.mkdir()
            pool = _Pool()
            store = object.__new__(MySqlEventStore)
            store._settings = type("Settings", (), {"initialize_schema": True})()
            store._pool = pool
            with patch("app.store.__file__", str(fake_store_file)):
                store.initialize()
        self.assertEqual(2, len(pool.connections))
        self.assertEqual([["SELECT 1", "SELECT 2"], ["SELECT 4"]], [c.executed for c in pool.connections])
        self.assertEqual(2, len(pool.commits))

    def test_scope_migration_is_idempotently_guarded(self) -> None:
        sql = (ROOT / "migrations" / "004_incident_aggregation_scope.sql").read_text(
            encoding="utf-8"
        )
        self.assertIn("information_schema.columns", sql)
        self.assertIn("information_schema.statistics", sql)
        self.assertIn("uk_run_observer_incident_scope_group", sql)
        self.assertIn("scope_kind", sql)
        self.assertIn("scope_id", sql)

    def test_source_investigation_migration_has_durable_lease_and_event_tables(self) -> None:
        sql = (ROOT / "migrations" / "005_source_investigations.sql").read_text(
            encoding="utf-8"
        )
        self.assertIn("run_observer_source_agents", sql)
        self.assertIn("run_observer_source_agent_bindings", sql)
        self.assertIn("idx_source_agent_binding_job", sql)
        self.assertIn("run_observer_source_investigations", sql)
        self.assertIn("lease_expires_at", sql)
        self.assertIn("uk_source_investigation_idempotency", sql)
        self.assertIn("run_observer_source_investigation_events", sql)

    def test_source_investigation_failure_evidence_is_added_and_backfilled(self) -> None:
        base_sql = (ROOT / "migrations" / "005_source_investigations.sql").read_text(
            encoding="utf-8"
        )
        upgrade_sql = (
            ROOT / "migrations" / "012_source_investigation_failure_evidence.sql"
        ).read_text(encoding="utf-8")
        self.assertIn("failure_evidence_json JSON NOT NULL", base_sql)
        self.assertIn("information_schema.columns", upgrade_sql)
        self.assertIn("ADD COLUMN failure_evidence_json", upgrade_sql)
        self.assertIn("SET failure_evidence_json = JSON_OBJECT()", upgrade_sql)

    def test_business_failure_files_and_review_gate_are_migrated_safely(self) -> None:
        base_sql = (ROOT / "migrations" / "005_source_investigations.sql").read_text(
            encoding="utf-8"
        )
        upgrade_sql = (
            ROOT / "migrations" / "013_business_failure_review_queue.sql"
        ).read_text(encoding="utf-8")
        for column in (
            "evidence_files_json",
            "reviewer_user_id",
            "review_status",
            "reviewed_by",
            "reviewed_by_name",
            "review_note",
            "reviewed_at",
        ):
            self.assertIn(column, base_sql)
            self.assertIn(column, upgrade_sql)
        self.assertIn("information_schema.columns", upgrade_sql)
        self.assertIn("information_schema.statistics", upgrade_sql)
        self.assertIn("idx_source_investigation_review", upgrade_sql)
        self.assertIn("SET review_status = 'pending'", upgrade_sql)

    def test_controlled_knowledge_schema_is_append_only_and_scope_keyed(self) -> None:
        sql = (ROOT / "migrations" / "006_controlled_incident_knowledge.sql").read_text(
            encoding="utf-8"
        )
        self.assertIn("run_observer_knowledge_items", sql)
        self.assertIn("run_observer_knowledge_evidence", sql)
        self.assertIn("run_observer_knowledge_events", sql)
        self.assertIn("UNIQUE KEY uk_run_observer_knowledge_revision (item_id, revision_no)", sql)
        self.assertIn("scope_kind", sql)
        self.assertIn("scope_id", sql)
        self.assertNotIn("ON UPDATE", sql.upper())

    def test_canonical_run_key_migration_is_guarded_and_backfills_all_run_artifacts(self) -> None:
        sql = (ROOT / "migrations" / "007_canonical_run_key.sql").read_text(
            encoding="utf-8"
        )
        self.assertIn("information_schema.columns", sql)
        self.assertIn("information_schema.statistics", sql)
        self.assertIn("uk_run_observer_run_canonical", sql)
        self.assertIn("DROP INDEX uk_run_observer_run", sql)
        self.assertIn("CHAR_LENGTH", sql)
        self.assertIn("'10:run-key-v2'", sql)
        self.assertIn("CHAR_LENGTH(instance_id), ':', instance_id", sql)
        for table in (
            "run_observer_runs",
            "run_observer_events",
            "run_observer_diagnostic_bundles",
            "run_observer_analyses",
        ):
            self.assertIn(table, sql)
        self.assertGreaterEqual(sql.count("canonical_run_key"), 20)
        self.assertIn("'legacy'", sql)

    def test_canonical_backfill_never_remaps_already_scoped_rows(self) -> None:
        sql = (ROOT / "migrations" / "007_canonical_run_key.sql").read_text(
            encoding="utf-8"
        )
        self.assertGreaterEqual(sql.count("WHERE canonical_run_key = ''"), 2)
        self.assertIn("WHERE event_row.canonical_run_key = ''", sql)
        self.assertIn("WHERE bundle.canonical_run_key = ''", sql)
        self.assertIn("WHERE analysis.canonical_run_key = ''", sql)
        self.assertGreaterEqual(sql.count("HAVING COUNT(*)=1"), 3)

    def test_canonical_v2_upgrade_preserves_parent_child_mapping(self) -> None:
        sql = (ROOT / "migrations" / "008_canonical_run_key_v2.sql").read_text(
            encoding="utf-8"
        )
        self.assertIn("CREATE TEMPORARY TABLE run_observer_run_key_v2_map", sql)
        self.assertIn("old_key CHAR(64) NOT NULL", sql)
        self.assertIn("new_key CHAR(64) NOT NULL", sql)
        self.assertIn("COLLATE=utf8mb4_unicode_ci", sql)
        self.assertNotIn("CREATE TEMPORARY TABLE run_observer_run_key_v2_map AS", sql)
        self.assertIn("run_observer_run_key_aliases", sql)
        self.assertIn("WHERE old_key<>new_key", sql)
        self.assertIn("canonical_run_key AS old_key", sql)
        self.assertIn("'10:run-key-v2'", sql)
        self.assertIn("CHAR_LENGTH(instance_id), ':', instance_id", sql)
        self.assertIn("key_map.old_key=analysis.canonical_run_key", sql)
        self.assertIn("run_observer_source_investigations", sql)
        self.assertIn("'$.canonicalRunKey', key_map.new_key", sql)
        self.assertLess(
            sql.index("UPDATE run_observer_analyses"),
            sql.index("UPDATE run_observer_runs AS run_row"),
        )

    def test_run_source_version_migration_is_guarded_and_backfills_from_events(self) -> None:
        sql = (ROOT / "migrations" / "009_run_source_version.sql").read_text(
            encoding="utf-8"
        )
        self.assertIn("information_schema.columns", sql)
        self.assertIn("ADD COLUMN source_version", sql)
        self.assertIn("JSON_EXTRACT(event_row.envelope_json, '$.source.version')", sql)
        self.assertIn("PARTITION BY event_row.canonical_run_key", sql)
        self.assertIn("WHERE run_row.source_version = ''", sql)

    def test_run_analysis_policy_migration_is_guarded_and_conservative(self) -> None:
        sql = (ROOT / "migrations" / "010_run_analysis_policy.sql").read_text(
            encoding="utf-8"
        )
        self.assertIn("information_schema.columns", sql)
        for column in (
            "outcome_category",
            "completion_reason",
            "failure_domain",
            "run_initiator",
            "analysis_policy",
            "analysis_reason",
            "completed_count",
            "missing_count",
            "total_count",
        ):
            self.assertIn(column, sql)
        self.assertIn("WHEN status = 'partial' THEN 'automatic'", sql)
        self.assertIn("WHEN status IN ('failed', 'interrupted') THEN 'automatic'", sql)

    def test_existing_partial_runs_are_upgraded_to_automatic_analysis(self) -> None:
        sql = (ROOT / "migrations" / "011_partial_auto_analysis.sql").read_text(
            encoding="utf-8"
        )
        self.assertIn("outcome_category = 'needs_review'", sql)
        self.assertIn("analysis_policy = 'automatic'", sql)
        self.assertIn("analysis_policy = 'manual'", sql)

    def test_business_follow_up_migration_is_guarded_and_audited(self) -> None:
        base_sql = (ROOT / "migrations" / "001_initial.sql").read_text(encoding="utf-8")
        upgrade_sql = (ROOT / "migrations" / "014_business_follow_up.sql").read_text(encoding="utf-8")
        for column in (
            "business_status",
            "business_note",
            "business_reviewed_by",
            "business_reviewed_by_name",
            "business_reviewed_at",
        ):
            self.assertIn(column, base_sql)
            self.assertIn(column, upgrade_sql)
        self.assertIn("information_schema.columns", upgrade_sql)
        self.assertIn("information_schema.statistics", upgrade_sql)
        self.assertIn("idx_run_observer_business_follow_up", upgrade_sql)
        self.assertIn("run_observer_business_follow_up_events", upgrade_sql)
        self.assertIn("outcome_category = 'business_incomplete'", upgrade_sql)

    def test_source_execution_migration_preserves_the_read_only_review(self) -> None:
        base_sql = (ROOT / "migrations" / "005_source_investigations.sql").read_text(
            encoding="utf-8"
        )
        upgrade_sql = (
            ROOT / "migrations" / "015_source_investigation_execution_audit.sql"
        ).read_text(encoding="utf-8")
        self.assertIn("review_result_json", base_sql)
        self.assertIn("review_result_json", upgrade_sql)
        self.assertIn("information_schema.columns", upgrade_sql)
        self.assertIn("result_json", upgrade_sql)
        self.assertIn("resultMode", upgrade_sql)

    def test_helper_evidence_queue_is_additive_durable_and_audited(self) -> None:
        base_sql = (ROOT / "migrations" / "001_initial.sql").read_text(encoding="utf-8")
        upgrade_sql = (ROOT / "migrations" / "016_helper_evidence_queue.sql").read_text(
            encoding="utf-8"
        )
        self.assertNotIn("run_observer_helper_registrations", base_sql)
        self.assertIn("information_schema.columns", upgrade_sql)
        self.assertIn("run_observer_helper_registrations", upgrade_sql)
        self.assertIn("run_observer_evidence_requests", upgrade_sql)
        self.assertIn("lease_expires_at", upgrade_sql)
        self.assertIn("response_sha256", upgrade_sql)
        self.assertIn("run_observer_evidence_investigation_usage", upgrade_sql)
        self.assertIn("run_observer_evidence_access_audit", upgrade_sql)
        self.assertNotIn("ON UPDATE", upgrade_sql.upper())

    def test_monitor_conversation_migration_is_scoped_and_workspace_indexed(self) -> None:
        sql = (ROOT / "migrations" / "017_monitor_conversations.sql").read_text(
            encoding="utf-8"
        )
        self.assertIn("information_schema.statistics", sql)
        self.assertIn("idx_run_observer_runs_user_workspace_scope", sql)
        self.assertIn("tenant_id, owner_user_id, workspace_id, last_event_at", sql)
        self.assertIn("run_observer_monitor_conversations", sql)
        self.assertIn("run_observer_monitor_turns", sql)
        self.assertIn("tenant_id", sql)
        self.assertIn("requester_user_id", sql)
        self.assertIn("subject_user_id", sql)
        self.assertIn("metadata_json JSON NOT NULL", sql)
        self.assertNotIn("email", sql.casefold())


if __name__ == "__main__":
    unittest.main()

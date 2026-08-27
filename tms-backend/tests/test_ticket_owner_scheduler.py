import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi import HTTPException
from starlette.requests import Request

from api.ticket_owner_scheduler_api import (
    DEFAULT_NOTIFICATION_EMAIL,
    SCHEDULE_OWNER_OPTION,
    SCHEDULE_NOTIFICATION_EMAIL_OPTION,
    TicketOwnerSchedulePayload,
    _authorize_scheduler,
    _create_job_run_records,
    _finalize_job_records,
    _job_owner_scope,
    _normalize_schedule_payload,
    _required_archive_roles,
    _require_ui_owner,
    _result_status,
    _result_summary,
    _schedule_belongs_to,
    _schedule_payload,
    _time_text,
    add_ticket_owner_schedule,
    download_ticket_owner_schedule_job_file,
    finish_ticket_owner_schedule_job,
    read_ticket_owner_schedules,
    read_ticket_owner_schedule_jobs,
    read_ticket_owner_schedule_job_payload,
    run_ticket_owner_schedule_now,
    ScheduledJobCompletePayload,
)
from utils.ticket_owner_schedule_store import (
    _normalize_ticket_limit as normalize_stored_ticket_limit,
    _schedule_scope_condition,
    _schedule_advance_reference,
    begin_ticket_owner_job_completion,
    claim_due_ticket_owner_job,
    compute_next_run_at,
    list_ticket_owner_jobs,
    queue_ticket_owner_job,
    update_ticket_owner_schedule,
    update_ticket_owner_schedule_options,
)
from utils.mysql_store import list_automation_run_files_for_runs
from utils.request_identity import DataScope


def _request(
    *,
    client_host: str = "127.0.0.1",
    headers: dict[str, str] | None = None,
) -> Request:
    encoded_headers = [
        (key.lower().encode("latin-1"), value.encode("latin-1"))
        for key, value in (headers or {}).items()
    ]
    return Request({
        "type": "http",
        "method": "GET",
        "path": "/",
        "headers": encoded_headers,
        "client": (client_host, 12345),
        "server": ("testserver", 80),
        "scheme": "http",
        "query_string": b"",
    })


def _mysql_context(cursor: MagicMock) -> MagicMock:
    cursor_context = MagicMock()
    cursor_context.__enter__.return_value = cursor
    connection = MagicMock()
    connection.cursor.return_value = cursor_context
    connection_context = MagicMock()
    connection_context.__enter__.return_value = connection
    return connection_context


TENANT_ID = "11111111-1111-1111-1111-111111111111"
OWNER_USER_ID = "22222222-2222-2222-2222-222222222222"


def _data_scope(
    *,
    tenant_id: str = TENANT_ID,
    user_id: str = OWNER_USER_ID,
    visibility: str = "shared",
) -> DataScope:
    return DataScope(
        tenant_id=tenant_id,
        user_id=user_id,
        username="tms-business",
        permissions=("tos.portal.use",),
        visibility=visibility,
    )


class TicketOwnerSchedulerTests(unittest.TestCase):
    def test_schedule_time_payload_normalizes_mysql_timedelta(self):
        self.assertEqual(_time_text(timedelta(hours=2)), "02:00")
        self.assertEqual(_time_text("2:00:00"), "02:00")
        self.assertEqual(_time_text("2:00:"), "02:00")
        self.assertEqual(_schedule_payload({"run_time": timedelta(hours=2)})["runTime"], "02:00")

    def test_zero_ticket_limit_is_preserved_as_unlimited(self):
        self.assertEqual(normalize_stored_ticket_limit(0), 0)
        self.assertEqual(normalize_stored_ticket_limit(None), 0)
        self.assertEqual(normalize_stored_ticket_limit(250), 250)

    def test_daily_schedule_uses_beijing_time_and_returns_utc(self):
        next_run = compute_next_run_at(
            {
                "cadence": "daily",
                "run_time": "09:30",
                "timezone_name": "Asia/Shanghai",
            },
            after=datetime(2026, 7, 28, 0, 0, tzinfo=timezone.utc),
        )

        self.assertEqual(next_run, datetime(2026, 7, 28, 1, 30))

    def test_daily_schedule_rolls_forward_after_today_time(self):
        next_run = compute_next_run_at(
            {
                "cadence": "daily",
                "run_time": "09:30",
                "timezone_name": "Asia/Shanghai",
            },
            after=datetime(2026, 7, 28, 2, 0, tzinfo=timezone.utc),
        )

        self.assertEqual(next_run, datetime(2026, 7, 29, 1, 30))

    def test_weekly_schedule_selects_next_allowed_weekday(self):
        next_run = compute_next_run_at(
            {
                "cadence": "weekly",
                "run_time": "08:00",
                "weekdays": [1, 3, 5],
                "timezone_name": "Asia/Shanghai",
            },
            after=datetime(2026, 7, 28, 5, 0, tzinfo=timezone.utc),
        )

        self.assertEqual(next_run, datetime(2026, 7, 29, 0, 0))

    def test_interval_schedule_uses_bounded_minute_interval(self):
        next_run = compute_next_run_at(
            {
                "cadence": "interval",
                "interval_minutes": 30,
                "timezone_name": "Asia/Shanghai",
            },
            after=datetime(2026, 7, 28, 5, 12, 42, tzinfo=timezone.utc),
        )

        self.assertEqual(next_run, datetime(2026, 7, 28, 5, 42))

    def test_overdue_schedule_advances_from_now_instead_of_backfilling(self):
        reference = _schedule_advance_reference(
            datetime(2026, 7, 20, 1, 30),
            datetime(2026, 7, 28, 5, 0),
        )

        self.assertEqual(reference, datetime(2026, 7, 28, 5, 0, tzinfo=timezone.utc))

    def test_unknown_cadence_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "Unsupported schedule cadence"):
            compute_next_run_at(
                {
                    "cadence": "monthly",
                    "run_time": "09:00",
                    "timezone_name": "Asia/Shanghai",
                },
                after=datetime(2026, 7, 28, tzinfo=timezone.utc),
            )

    def test_schedule_options_are_allowlisted(self):
        normalized = _normalize_schedule_payload(TicketOwnerSchedulePayload(
            scheduleName="工作日 Ticket",
            accountKey="default",
            cadence="weekly",
            runTime="09:15",
            weekdays=[5, 1, 5],
            notificationEmail="ticket-reports@example.com",
            options={
                "navigationTimeoutMs": 120000,
                "releaseLookupFiles": [],
                "username": "must-not-pass",
                "password": "must-not-pass",
                "executorToken": "must-not-pass",
            },
        ))

        self.assertEqual(normalized["weekdays"], [1, 5])
        self.assertEqual(normalized["options"], {
            "navigationTimeoutMs": 120000,
            SCHEDULE_NOTIFICATION_EMAIL_OPTION: "ticket-reports@example.com",
        })

    def test_schedule_notification_email_is_validated_and_legacy_rows_use_default(self):
        with self.assertRaises(HTTPException) as context:
            _normalize_schedule_payload(TicketOwnerSchedulePayload(
                notificationEmail="invalid-email",
            ))

        self.assertEqual(context.exception.status_code, 400)
        self.assertEqual(
            _schedule_payload({"options": {}})["notificationEmail"],
            DEFAULT_NOTIFICATION_EMAIL,
        )

    def test_scheduler_token_is_required_and_compared(self):
        with patch.dict("os.environ", {"TOS_N8N_SERVICE_TOKEN": "expected-token"}, clear=False):
            _authorize_scheduler("expected-token")
            with self.assertRaises(HTTPException) as context:
                _authorize_scheduler("wrong-token")
        self.assertEqual(context.exception.status_code, 401)

    def test_scheduler_file_download_requires_exact_job_run_and_module(self):
        job = {
            "job_id": "ticket-job-test",
            "run_id": "run-test",
            "status": "success",
        }
        row = {
            "id": 11,
            "run_id": "run-test",
            "automation_id": "ticket-owner-statistics",
            "bucket": "ticket-results",
            "object_key": "run-test/result.xlsx",
        }
        response = object()
        with (
            patch.dict("os.environ", {"TOS_N8N_SERVICE_TOKEN": "scheduler-token"}, clear=False),
            patch("api.ticket_owner_scheduler_api.get_ticket_owner_job", return_value=job),
            patch("api.ticket_owner_scheduler_api.get_automation_run_file", return_value=row),
            patch(
                "api.ticket_owner_scheduler_api.automation_run_file_download_response",
                return_value=response,
            ) as stream_file,
        ):
            actual = download_ticket_owner_schedule_job_file(
                "ticket-job-test",
                11,
                x_tos_scheduler_token="scheduler-token",
            )

        self.assertIs(actual, response)
        stream_file.assert_called_once_with(row)

    def test_scheduler_file_download_hides_mismatched_run_or_module(self):
        job = {
            "job_id": "ticket-job-test",
            "run_id": "run-test",
            "status": "success",
        }
        mismatches = (
            {
                "id": 11,
                "run_id": "another-run",
                "automation_id": "ticket-owner-statistics",
            },
            {
                "id": 11,
                "run_id": "run-test",
                "automation_id": "shipping-automation",
            },
        )
        for row in mismatches:
            with self.subTest(row=row):
                with (
                    patch.dict(
                        "os.environ",
                        {"TOS_N8N_SERVICE_TOKEN": "scheduler-token"},
                        clear=False,
                    ),
                    patch(
                        "api.ticket_owner_scheduler_api.get_ticket_owner_job",
                        return_value=job,
                    ),
                    patch(
                        "api.ticket_owner_scheduler_api.get_automation_run_file",
                        return_value=row,
                    ),
                    patch(
                        "api.ticket_owner_scheduler_api.automation_run_file_download_response"
                    ) as stream_file,
                ):
                    with self.assertRaises(HTTPException) as context:
                        download_ticket_owner_schedule_job_file(
                            "ticket-job-test",
                            11,
                            x_tos_scheduler_token="scheduler-token",
                        )

                self.assertEqual(context.exception.status_code, 404)
                stream_file.assert_not_called()

    def test_jane_workspace_scope_shares_all_existing_schedules(self):
        jane_scope = _data_scope(user_id="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")
        tms_scope = _data_scope(user_id="bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb")
        other_tenant = _data_scope(
            tenant_id="33333333-3333-3333-3333-333333333333",
            user_id="cccccccc-cccc-cccc-cccc-cccccccccccc",
        )

        jane_sql, jane_params = _schedule_scope_condition(jane_scope, "s")
        tms_sql, tms_params = _schedule_scope_condition(tms_scope, "s")
        other_sql, other_params = _schedule_scope_condition(other_tenant, "s")

        self.assertEqual(jane_sql, "")
        self.assertEqual(tms_sql, jane_sql)
        self.assertEqual(jane_params, [])
        self.assertEqual(tms_params, jane_params)
        self.assertEqual(other_sql, jane_sql)
        self.assertEqual(other_params, jane_params)

    def test_owner_scope_remains_available_for_run_record_attribution(self):
        owner_scope = _data_scope(visibility="owner")

        sql, params = _schedule_scope_condition(owner_scope, "s")

        self.assertEqual(sql, "AND s.tenant_id = %s AND s.owner_user_id = %s")
        self.assertEqual(params, [TENANT_ID, OWNER_USER_ID])

    def test_shared_history_excludes_soft_deleted_schedules(self):
        cursor = MagicMock()
        cursor.fetchall.return_value = []
        with (
            patch("utils.ticket_owner_schedule_store.ensure_ticket_owner_schedule_schema"),
            patch(
                "utils.ticket_owner_schedule_store.mysql_connection",
                return_value=_mysql_context(cursor),
            ),
        ):
            list_ticket_owner_jobs(limit=200, scope=_data_scope())

        sql, params = cursor.execute.call_args.args
        self.assertIn("WHERE s.deleted_at IS NULL", sql)
        self.assertNotIn("tenant_id = %s", sql)
        self.assertEqual(params, (200,))

    def test_jane_workspace_schedule_list_uses_shared_scope(self):
        scope = _data_scope()
        rows = [{"schedule_id": "schedule-shared", "schedule_name": "共享 Ticket 定时任务"}]
        request = _request(client_host="172.18.0.4")
        with (
            patch(
                "api.ticket_owner_scheduler_api.require_workspace_data_scope",
                return_value=scope,
            ) as require_workspace,
            patch(
                "api.ticket_owner_scheduler_api.list_ticket_owner_schedules",
                return_value=rows,
            ) as list_schedules,
        ):
            response = read_ticket_owner_schedules(request)

        self.assertEqual(response["schedules"][0]["scheduleId"], "schedule-shared")
        require_workspace.assert_called_once_with(request, "jane")
        list_schedules.assert_called_once_with(scope=scope)

    def test_jane_workspace_member_can_create_shared_schedule(self):
        scope = _data_scope()
        request = _request(client_host="172.18.0.4")
        created = {
            "schedule_id": "schedule-created",
            "schedule_name": "Jane Ticket 定时任务",
            "account_key": "default",
            "cadence": "daily",
            "run_time": "09:00:00",
            "interval_minutes": 60,
            "weekdays": [1, 2, 3, 4, 5],
            "timezone_name": "Asia/Shanghai",
            "enabled": True,
            "max_ticket_count": 0,
            "detail_concurrency": 6,
            "request_first": True,
            "options": {},
        }
        with (
            patch(
                "api.ticket_owner_scheduler_api.require_workspace_data_scope",
                return_value=scope,
            ) as require_workspace,
            patch("api.ticket_owner_scheduler_api._assert_account_ready") as account_ready,
            patch(
                "api.ticket_owner_scheduler_api.compute_next_run_at",
                return_value=datetime(2026, 8, 26, 1, 0),
            ),
            patch(
                "api.ticket_owner_scheduler_api.create_ticket_owner_schedule",
                return_value=created,
            ) as create_schedule,
        ):
            response = add_ticket_owner_schedule(
                TicketOwnerSchedulePayload(scheduleName="Jane Ticket 定时任务"),
                request,
            )

        self.assertEqual(response["schedule"]["scheduleId"], "schedule-created")
        require_workspace.assert_called_once_with(request, "jane")
        account_scope = account_ready.call_args.kwargs["scope"]
        self.assertEqual(account_scope.visibility, "owner")
        self.assertEqual(account_scope.tenant_id, scope.tenant_id)
        self.assertEqual(account_scope.user_id, scope.user_id)
        self.assertEqual(create_schedule.call_args.kwargs["scope"], scope)

    def test_schedule_update_sql_has_no_owner_filter_for_shared_workspace(self):
        scope = _data_scope()
        current = {
            "schedule_id": "schedule-1",
            "schedule_name": "Ticket 归属",
            "account_key": "default",
            "cadence": "daily",
            "run_time": "09:00",
            "interval_minutes": 60,
            "weekdays": [1, 2, 3, 4, 5],
            "timezone_name": "Asia/Shanghai",
            "enabled": True,
            "max_ticket_count": 0,
            "detail_concurrency": 6,
            "request_first": True,
            "options": {},
        }
        cursor = MagicMock()
        with (
            patch("utils.ticket_owner_schedule_store.ensure_ticket_owner_schedule_schema"),
            patch(
                "utils.ticket_owner_schedule_store.get_ticket_owner_schedule",
                return_value=current,
            ),
            patch(
                "utils.ticket_owner_schedule_store.mysql_connection",
                return_value=_mysql_context(cursor),
            ),
        ):
            update_ticket_owner_schedule("schedule-1", current, scope=scope)

        sql, params = cursor.execute.call_args.args
        self.assertNotIn("tenant_id = %s", sql)
        self.assertNotIn("owner_user_id = %s", sql)
        self.assertEqual(params[-1], "schedule-1")

    def test_schedule_options_update_does_not_duplicate_scope_clause(self):
        scope = _data_scope()
        cursor = MagicMock()
        with (
            patch("utils.ticket_owner_schedule_store.ensure_ticket_owner_schedule_schema"),
            patch(
                "utils.ticket_owner_schedule_store.get_ticket_owner_schedule",
                return_value={"schedule_id": "schedule-1"},
            ),
            patch(
                "utils.ticket_owner_schedule_store.mysql_connection",
                return_value=_mysql_context(cursor),
            ),
        ):
            update_ticket_owner_schedule_options(
                "schedule-1",
                {"notificationEmail": "reports@example.com"},
                scope=scope,
            )

        sql, params = cursor.execute.call_args.args
        self.assertNotIn("tenant_id = %s", sql)
        self.assertEqual(params[-1], "schedule-1")

    def test_ui_owner_uses_proxy_identity_without_exposing_a_browser_secret(self):
        with patch.dict(
            "os.environ",
            {"TOS_TICKET_SCHEDULER_TRUST_PROXY_IDENTITY": "1"},
            clear=False,
        ):
            first = _require_ui_owner(_request(
                client_host="172.18.0.4",
                headers={"Remote-User": "Jane@example.com"},
            ))
            second = _require_ui_owner(_request(
                client_host="172.18.0.8",
                headers={"X-Forwarded-User": "jane@example.com"},
            ))

        self.assertEqual(first, second)
        self.assertTrue(first.startswith("proxy:"))
        self.assertNotIn("jane", first)

    def test_ui_owner_defaults_to_existing_shared_boundary(self):
        with patch.dict(
            "os.environ",
            {"TOS_TICKET_SCHEDULER_TRUST_PROXY_IDENTITY": ""},
            clear=False,
        ):
            self.assertEqual(_require_ui_owner(_request()), "local-desktop")
            self.assertEqual(
                _require_ui_owner(_request(client_host="203.0.113.10")),
                "shared-desktop",
            )

    def test_opted_in_proxy_identity_rejects_missing_remote_user(self):
        with (
            patch.dict(
                "os.environ",
                {"TOS_TICKET_SCHEDULER_TRUST_PROXY_IDENTITY": "1"},
                clear=False,
            ),
            self.assertRaises(HTTPException) as context,
        ):
            _require_ui_owner(_request(client_host="203.0.113.10"))
        self.assertEqual(context.exception.status_code, 401)

    def test_schedule_owner_scope_hides_other_users_and_legacy_remote_rows(self):
        with patch.dict(
            "os.environ",
            {"TOS_TICKET_SCHEDULER_TRUST_PROXY_IDENTITY": "1"},
            clear=False,
        ):
            jane = _require_ui_owner(_request(
                client_host="172.18.0.4",
                headers={"Remote-User": "jane@example.com"},
            ))
            eric = _require_ui_owner(_request(
                client_host="172.18.0.4",
                headers={"Remote-User": "eric@example.com"},
            ))

        self.assertTrue(_schedule_belongs_to(
            {"options": {SCHEDULE_OWNER_OPTION: jane}},
            jane,
        ))
        self.assertFalse(_schedule_belongs_to(
            {"options": {SCHEDULE_OWNER_OPTION: jane}},
            eric,
        ))
        self.assertFalse(_schedule_belongs_to({"options": {}}, jane))
        self.assertTrue(_schedule_belongs_to({"options": {}}, "local-desktop"))
        self.assertTrue(_schedule_belongs_to({"options": {}}, "shared-desktop"))

    def test_history_batches_file_lookup_keeps_shared_rows_and_limit(self):
        rows = [
            {
                "job_id": "job-1",
                "run_id": "run-1",
                "options": {},
                "scheduled_for": datetime(2026, 8, 10, 1, 0),
            },
            {
                "job_id": "job-hidden",
                "run_id": "run-hidden",
                "options": {SCHEDULE_OWNER_OPTION: "another-owner"},
                "scheduled_for": datetime(2026, 8, 10, 0, 30),
            },
            {
                "job_id": "job-2",
                "run_id": "run-2",
                "options": {},
                "scheduled_for": datetime(2026, 8, 10, 0, 0),
            },
        ]
        files_by_run_id = {
            "run-1": [{
                "id": 101,
                "file_role": "result_excel",
                "original_filename": "result.xlsx",
                "content_type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                "file_size": 1024,
            }],
            "run-2": [],
        }
        with (
            patch("api.ticket_owner_scheduler_api.list_ticket_owner_jobs", return_value=rows[:2]),
            patch(
                "api.ticket_owner_scheduler_api.list_automation_run_files_for_runs",
                return_value=files_by_run_id,
            ) as batch_files,
            patch("api.ticket_owner_scheduler_api.list_automation_run_files") as single_files,
        ):
            response = read_ticket_owner_schedule_jobs(_request(), scheduleId=None, limit=2)

        self.assertEqual([job["jobId"] for job in response["jobs"]], ["job-1", "job-hidden"])
        self.assertEqual(response["jobs"][0]["files"][0]["id"], 101)
        batch_files.assert_called_once_with(["run-1", "run-hidden"])
        single_files.assert_not_called()

    def test_batch_file_lookup_uses_one_query_and_groups_by_run(self):
        cursor = MagicMock()
        cursor.fetchall.return_value = [
            {"id": 1, "run_id": "run-1", "file_role": "result_excel"},
            {"id": 2, "run_id": "run-1", "file_role": "result_json"},
            {"id": 3, "run_id": "run-2", "file_role": "result_excel"},
        ]
        with (
            patch("utils.mysql_store.ensure_schema"),
            patch(
                "utils.mysql_store.mysql_connection",
                return_value=_mysql_context(cursor),
            ),
        ):
            grouped = list_automation_run_files_for_runs(["run-1", "run-2", "run-1", ""])

        self.assertEqual([row["id"] for row in grouped["run-1"]], [1, 2])
        self.assertEqual([row["id"] for row in grouped["run-2"]], [3])
        self.assertEqual(cursor.execute.call_count, 1)
        sql, params = cursor.execute.call_args.args
        self.assertIn("WHERE activity_id IN (%s, %s)", sql)
        self.assertEqual(params, ("run-1", "run-2"))

    def test_archive_role_requirements_prevent_success_without_excel(self):
        self.assertEqual(
            _required_archive_roles("success"),
            {"result_excel", "result_json"},
        )
        self.assertEqual(_required_archive_roles("failed"), {"result_json"})

    def test_completion_lease_is_acquired_atomically(self):
        cursor = MagicMock()
        cursor.rowcount = 1
        with (
            patch("utils.ticket_owner_schedule_store.ensure_ticket_owner_schedule_schema"),
            patch(
                "utils.ticket_owner_schedule_store.mysql_connection",
                return_value=_mysql_context(cursor),
            ),
        ):
            acquired = begin_ticket_owner_job_completion("job-1")

        self.assertTrue(acquired)
        sql = cursor.execute.call_args.args[0]
        self.assertIn("status = 'finalizing'", sql)
        self.assertIn("status IN ('claimed', 'running')", sql)

    def test_stale_cleanup_updates_job_run_batch_and_attempt(self):
        cursor = MagicMock()
        cursor.fetchone.return_value = None
        with (
            patch("utils.ticket_owner_schedule_store.ensure_ticket_owner_schedule_schema"),
            patch("utils.ticket_owner_schedule_store.ensure_automation_schema"),
            patch(
                "utils.ticket_owner_schedule_store.mysql_connection",
                return_value=_mysql_context(cursor),
            ),
        ):
            claimed = claim_due_ticket_owner_job(
                now=datetime(2026, 7, 28, 5, 0, tzinfo=timezone.utc),
            )

        self.assertIsNone(claimed)
        statements = "\n".join(
            str(call.args[0])
            for call in cursor.execute.call_args_list
        )
        self.assertIn("tos_automation_batch_attempts", statements)
        self.assertIn("tos_automation_batches", statements)
        self.assertIn("tos_activity_records", statements)
        self.assertIn("'finalizing'", statements)

    def test_manual_run_is_queued_without_changing_schedule_enabled_state(self):
        cursor = MagicMock()
        cursor.fetchone.side_effect = [
            {"schedule_id": "schedule-1"},
            None,
            {"latest_scheduled_for": None},
        ]
        queued_job = {
            "job_id": "job-manual",
            "schedule_id": "schedule-1",
            "status": "queued",
        }
        with (
            patch("utils.ticket_owner_schedule_store.ensure_ticket_owner_schedule_schema"),
            patch(
                "utils.ticket_owner_schedule_store.mysql_connection",
                return_value=_mysql_context(cursor),
            ),
            patch(
                "utils.ticket_owner_schedule_store.get_ticket_owner_job",
                return_value=queued_job,
            ),
        ):
            result = queue_ticket_owner_job(
                "schedule-1",
                now=datetime(2026, 7, 29, 1, 2, 3, tzinfo=timezone.utc),
            )

        self.assertEqual(result, queued_job)
        statements = "\n".join(str(call.args[0]) for call in cursor.execute.call_args_list)
        self.assertIn("'queued'", statements)
        self.assertIn("last_job_id", statements)
        self.assertNotIn("SET enabled", statements)

    def test_scheduler_claims_manual_queue_before_due_schedule(self):
        cursor = MagicMock()
        cursor.fetchone.return_value = {"job_id": "job-manual"}
        claimed_job = {
            "job_id": "job-manual",
            "schedule_id": "schedule-1",
            "status": "claimed",
        }
        with (
            patch("utils.ticket_owner_schedule_store.ensure_ticket_owner_schedule_schema"),
            patch("utils.ticket_owner_schedule_store.ensure_automation_schema"),
            patch(
                "utils.ticket_owner_schedule_store.mysql_connection",
                return_value=_mysql_context(cursor),
            ),
            patch(
                "utils.ticket_owner_schedule_store.get_ticket_owner_job",
                return_value=claimed_job,
            ),
        ):
            result = claim_due_ticket_owner_job(
                now=datetime(2026, 7, 29, 1, 3, tzinfo=timezone.utc),
            )

        self.assertEqual(result, claimed_job)
        statements = "\n".join(str(call.args[0]) for call in cursor.execute.call_args_list)
        self.assertIn("j.status = 'queued'", statements)
        self.assertIn("status = 'claimed'", statements)
        self.assertNotIn("next_run_at <=", statements)

    def test_run_now_endpoint_queues_accessible_schedule(self):
        queued_job = {
            "job_id": "job-manual",
            "schedule_id": "schedule-1",
            "schedule_name": "Ticket 归属",
            "status": "queued",
        }
        with (
            patch(
                "api.ticket_owner_scheduler_api._get_accessible_schedule",
                return_value={"schedule_id": "schedule-1", "account_key": "default"},
            ),
            patch("api.ticket_owner_scheduler_api._assert_account_ready") as account_ready,
            patch(
                "api.ticket_owner_scheduler_api.queue_ticket_owner_job",
                return_value=queued_job,
            ) as queue_job,
        ):
            response = run_ticket_owner_schedule_now("schedule-1", _request())

        self.assertTrue(response["ok"])
        self.assertEqual(response["job"]["jobId"], "job-manual")
        self.assertEqual(response["job"]["status"], "queued")
        account_ready.assert_called_once_with("default")
        queue_job.assert_called_once_with("schedule-1")

    def test_job_payload_uses_transient_credentials_and_checkpoint_ids(self):
        job = {
            "job_id": "ticket-job-test",
            "run_id": "run-test",
            "batch_id": "batch-test",
            "attempt_id": "attempt-test",
            "status": "claimed",
            "max_ticket_count": 0,
            "detail_concurrency": 4,
            "request_first": True,
            "account_key": "default",
            "tenant_id": TENANT_ID,
            "owner_user_id": OWNER_USER_ID,
            "owner_username_snapshot": "schedule-owner",
            "options": {
                "notificationEmail": "ticket-reports@example.com",
                "navigationTimeoutMs": 120000,
            },
        }
        with (
            patch.dict("os.environ", {"TOS_N8N_SERVICE_TOKEN": "scheduler-token"}, clear=False),
            patch("api.ticket_owner_scheduler_api.get_ticket_owner_job", return_value=job),
            patch(
                "api.ticket_owner_scheduler_api._resolve_credentials",
                return_value=("ticket.user@example.com", "transient-password", "ticket-owner-statistics"),
            ) as resolve_credentials,
            patch(
                "api.ticket_owner_scheduler_api.build_schedule_auxiliary_executor_payload",
                return_value={
                    "releaseLookupFiles": [
                        {"fileName": "release.xlsx", "fileBase64": "ZXhjZWw="},
                    ],
                },
            ) as load_auxiliary,
            patch("api.ticket_owner_scheduler_api.mark_ticket_owner_job_running") as mark_running,
        ):
            response = read_ticket_owner_schedule_job_payload(
                "ticket-job-test",
                x_tos_scheduler_token="scheduler-token",
            )

        payload = response["payload"]
        self.assertEqual(response["notificationEmail"], "ticket-reports@example.com")
        self.assertEqual(payload["username"], "ticket.user@example.com")
        self.assertEqual(payload["password"], "transient-password")
        self.assertTrue(payload["headless"])
        self.assertEqual(payload["maxTicketCount"], 0)
        self.assertEqual(payload["backendRunId"], "run-test")
        self.assertEqual(payload["checkpoint"]["batchId"], "batch-test")
        self.assertEqual(payload["checkpoint"]["attemptId"], "attempt-test")
        self.assertEqual(payload["navigationTimeoutMs"], 120000)
        self.assertEqual(payload["releaseLookupFiles"][0]["fileName"], "release.xlsx")
        self.assertNotIn("notificationEmail", payload)
        credential_scope = resolve_credentials.call_args.args[1]
        self.assertEqual(credential_scope.tenant_id, TENANT_ID)
        self.assertEqual(credential_scope.user_id, OWNER_USER_ID)
        self.assertEqual(credential_scope.visibility, "owner")
        load_auxiliary.assert_called_once_with(job["options"])
        mark_running.assert_called_once()

    def test_scheduler_run_records_inherit_schedule_owner(self):
        job = {
            "job_id": "job-1",
            "schedule_id": "schedule-1",
            "run_id": "run-1",
            "batch_id": "batch-1",
            "attempt_id": "attempt-1",
            "schedule_name": "共享 Ticket 定时任务",
            "tenant_id": TENANT_ID,
            "owner_user_id": OWNER_USER_ID,
            "owner_username_snapshot": "schedule-owner",
        }
        with (
            patch("api.ticket_owner_scheduler_api.create_automation_run") as create_run,
            patch("api.ticket_owner_scheduler_api.create_automation_batch") as create_batch,
            patch(
                "api.ticket_owner_scheduler_api.create_automation_batch_attempt",
            ) as create_attempt,
            patch(
                "api.ticket_owner_scheduler_api.get_minio_bucket",
                return_value="ticket-owner-bucket",
            ),
        ):
            _create_job_run_records(job)

        for call in (create_run.call_args, create_batch.call_args, create_attempt.call_args):
            scope = call.kwargs["scope"]
            self.assertEqual(scope.tenant_id, TENANT_ID)
            self.assertEqual(scope.user_id, OWNER_USER_ID)
            self.assertEqual(scope.username, "schedule-owner")
            self.assertEqual(scope.visibility, "owner")

    def test_legacy_scheduler_job_keeps_unscoped_compatibility(self):
        self.assertIsNone(_job_owner_scope({"tenant_id": None, "owner_user_id": None}))

    def test_executor_result_maps_to_success_partial_and_failed(self):
        success = {
            "ok": True,
            "loginSuccess": True,
            "ticketOwnerStatistics": {
                "rowCount": 3,
                "failedTicketCount": 0,
                "attemptedTicketCount": 3,
            },
        }
        partial = {
            "ok": False,
            "loginSuccess": True,
            "ticketOwnerStatistics": {
                "rowCount": 2,
                "failedTicketCount": 1,
                "attemptedTicketCount": 3,
            },
        }
        failed = {"ok": False, "loginSuccess": False}

        self.assertEqual(_result_status(success, _result_summary(success)), "success")
        self.assertEqual(_result_status(partial, _result_summary(partial)), "partial")
        self.assertEqual(_result_status(failed, _result_summary(failed)), "failed")

    def test_finalize_aligns_run_batch_attempt_and_completion_day_prefix(self):
        job = {
            "run_id": "run-test",
            "batch_id": "batch-test",
            "attempt_id": "attempt-test",
        }
        result = {
            "ok": True,
            "loginSuccess": True,
            "ticketOwnerStatistics": {
                "rowCount": 4,
                "failedTicketCount": 1,
                "attemptedTicketCount": 5,
            },
        }
        batch = {
            "batch_id": "batch-test",
            "checkpoint_json": "{}",
            "total_count": 0,
            "completed_count": 0,
            "failed_count": 0,
        }
        with (
            patch("api.ticket_owner_scheduler_api.update_automation_run") as update_run,
            patch("api.ticket_owner_scheduler_api.get_automation_batch", return_value=batch),
            patch("api.ticket_owner_scheduler_api.update_automation_batch_checkpoint") as update_batch,
            patch("api.ticket_owner_scheduler_api.get_automation_batch_attempt", return_value={"attempt_id": "attempt-test"}),
            patch("api.ticket_owner_scheduler_api.update_automation_batch_attempt") as update_attempt,
        ):
            _finalize_job_records(
                job,
                status="partial",
                message="部分完成",
                result=result,
                strict=True,
            )

        update_run.assert_called_once()
        stored_run_result = update_run.call_args.args[3]
        self.assertTrue(stored_run_result["resultArchived"])
        self.assertEqual(stored_run_result["resultSummary"]["attemptedTicketCount"], 5)
        self.assertNotIn("ticketOwnerStatistics", stored_run_result)
        batch_update = update_batch.call_args.args[1]
        self.assertEqual(batch_update["status"], "partial")
        self.assertEqual(batch_update["total_count"], 5)
        self.assertEqual(batch_update["completed_count"], 4)
        self.assertEqual(batch_update["failed_count"], 1)
        self.assertTrue(batch_update["object_prefix"].endswith("/batch-test"))
        self.assertIn("ticket-owner-statistics/", batch_update["object_prefix"])
        self.assertEqual(update_attempt.call_args.args[1]["status"], "partial")
        self.assertTrue(update_attempt.call_args.args[1]["result"]["resultArchived"])


class TicketOwnerSchedulerCompletionTests(unittest.IsolatedAsyncioTestCase):
    async def test_completion_archives_excel_json_and_exposes_timed_job_files(self):
        job = {
            "job_id": "ticket-job-test",
            "schedule_id": "schedule-test",
            "schedule_name": "工作日 Ticket",
            "run_id": "run-test",
            "batch_id": "batch-test",
            "attempt_id": "attempt-test",
            "status": "running",
            "scheduled_for": datetime(2026, 7, 28, 1, 30),
        }
        result = {
            "ok": True,
            "loginSuccess": True,
            "ticketOwnerStatistics": {
                "rowCount": 2,
                "failedTicketCount": 0,
                "attemptedTicketCount": 2,
            },
            "rows": [
                {"Case Number": "GTS-1", "Task Type": "Provide Feedback"},
                {"Case Number": "GTS-2", "Task Type": "Handle Request"},
            ],
        }
        stored_files = [
            {
                "id": 11,
                "file_role": "result_excel",
                "original_filename": "Ticket ownership.xlsx",
                "content_type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                "file_size": 2048,
            },
            {
                "id": 12,
                "file_role": "result_json",
                "original_filename": "result.json",
                "content_type": "application/json",
                "file_size": 1024,
            },
        ]
        finish_run_mock = AsyncMock(return_value={
            "run": {"run_id": "run-test", "status": "success"},
            "files": [],
            "warnings": [],
        })
        with (
            patch.dict("os.environ", {"TOS_N8N_SERVICE_TOKEN": "scheduler-token"}, clear=False),
            patch("api.ticket_owner_scheduler_api.get_ticket_owner_job", return_value=job),
            patch("api.ticket_owner_scheduler_api.begin_ticket_owner_job_completion", return_value=True),
            patch(
                "api.ticket_owner_scheduler_api.list_automation_run_files",
                side_effect=[[], stored_files, stored_files],
            ),
            patch("api.ticket_owner_scheduler_api.finish_run", finish_run_mock),
            patch("api.ticket_owner_scheduler_api._finalize_job_records") as finalize_records,
            patch(
                "api.ticket_owner_scheduler_api.complete_ticket_owner_job",
                return_value={**job, "status": "success", "message": "定时采集完成。", "result_summary": {
                    "rowCount": 2,
                    "failedTicketCount": 0,
                }},
            ),
        ):
            response = await finish_ticket_owner_schedule_job(
                "ticket-job-test",
                ScheduledJobCompletePayload(result=result),
                x_tos_scheduler_token="scheduler-token",
            )

        self.assertTrue(response["ok"])
        self.assertEqual(response["job"]["scheduledForBeijing"], "2026-07-28T09:30:00+08:00")
        self.assertEqual(
            [item["fileRole"] for item in response["files"]],
            ["result_excel", "result_json"],
        )
        self.assertEqual(
            response["files"][0]["downloadPath"],
            (
                "/api/automation/ticket-owner-statistics/scheduler/"
                "jobs/ticket-job-test/files/11/download"
            ),
        )
        finish_run_mock.assert_awaited_once()
        archived_payload = finish_run_mock.await_args.args[1]
        self.assertEqual(archived_payload.status, "success")
        self.assertEqual(archived_payload.result["rows"], result["rows"])
        finalize_records.assert_called_once()
        self.assertTrue(finalize_records.call_args.kwargs["strict"])

    async def test_terminal_completion_retry_is_idempotent(self):
        job = {
            "job_id": "ticket-job-test",
            "run_id": "run-test",
            "batch_id": "batch-test",
            "attempt_id": "attempt-test",
            "status": "success",
            "message": "完成",
            "result_summary": {"rowCount": 2},
        }
        with (
            patch.dict("os.environ", {"TOS_N8N_SERVICE_TOKEN": "scheduler-token"}, clear=False),
            patch("api.ticket_owner_scheduler_api.get_ticket_owner_job", return_value=job),
            patch("api.ticket_owner_scheduler_api.list_automation_run_files", return_value=[]),
            patch("api.ticket_owner_scheduler_api.begin_ticket_owner_job_completion") as begin_completion,
            patch("api.ticket_owner_scheduler_api.finish_run", AsyncMock()) as finish_run_mock,
        ):
            response = await finish_ticket_owner_schedule_job(
                "ticket-job-test",
                ScheduledJobCompletePayload(result={"ok": False}),
                x_tos_scheduler_token="scheduler-token",
            )

        self.assertTrue(response["ok"])
        self.assertTrue(response["idempotent"])
        begin_completion.assert_not_called()
        finish_run_mock.assert_not_awaited()

    async def test_archive_warning_fails_job_instead_of_reporting_success(self):
        job = {
            "job_id": "ticket-job-test",
            "run_id": "run-test",
            "batch_id": "batch-test",
            "attempt_id": "attempt-test",
            "status": "running",
        }
        result = {
            "ok": True,
            "loginSuccess": True,
            "rows": [{"Case Number": "GTS-1"}],
            "ticketOwnerStatistics": {
                "rowCount": 1,
                "failedTicketCount": 0,
                "attemptedTicketCount": 1,
            },
        }
        finish_run_mock = AsyncMock(return_value={
            "run": {"run_id": "run-test", "status": "success"},
            "files": [],
            "warnings": ["Excel archive failed"],
        })
        with (
            patch.dict("os.environ", {"TOS_N8N_SERVICE_TOKEN": "scheduler-token"}, clear=False),
            patch("api.ticket_owner_scheduler_api.get_ticket_owner_job", return_value=job),
            patch("api.ticket_owner_scheduler_api.begin_ticket_owner_job_completion", return_value=True),
            patch("api.ticket_owner_scheduler_api.list_automation_run_files", side_effect=[[], []]),
            patch("api.ticket_owner_scheduler_api.finish_run", finish_run_mock),
            patch("api.ticket_owner_scheduler_api._finalize_job_records") as finalize_records,
            patch(
                "api.ticket_owner_scheduler_api.complete_ticket_owner_job",
                return_value={**job, "status": "failed"},
            ) as complete_job,
        ):
            with self.assertRaises(HTTPException) as context:
                await finish_ticket_owner_schedule_job(
                    "ticket-job-test",
                    ScheduledJobCompletePayload(result=result),
                    x_tos_scheduler_token="scheduler-token",
                )

        self.assertEqual(context.exception.status_code, 503)
        self.assertIn("结果归档失败", str(context.exception.detail))
        self.assertEqual(finalize_records.call_args.kwargs["status"], "failed")
        self.assertEqual(complete_job.call_args.kwargs["status"], "failed")


if __name__ == "__main__":
    unittest.main()

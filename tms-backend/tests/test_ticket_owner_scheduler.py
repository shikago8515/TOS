import unittest
from datetime import datetime, timezone

from utils.ticket_owner_schedule_store import compute_next_run_at


class TicketOwnerSchedulerTests(unittest.TestCase):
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


if __name__ == "__main__":
    unittest.main()

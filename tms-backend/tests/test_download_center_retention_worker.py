from __future__ import annotations

import threading
import unittest
from unittest.mock import patch

from modules.download_center_service import retention, retention_worker


class _SequencedWakeEvent:
    def __init__(self, stop_event: threading.Event, results: list[bool]) -> None:
        self._stop_event = stop_event
        self._results = list(results)
        self.wait_seconds: list[float] = []

    def wait(self, seconds: float) -> bool:
        self.wait_seconds.append(seconds)
        if self._results:
            return self._results.pop(0)
        self._stop_event.set()
        return True

    def clear(self) -> None:
        return None


class DownloadCenterRetentionWorkerTest(unittest.TestCase):
    def test_worker_waits_for_a_full_interval_before_the_first_cycle(self) -> None:
        stop_event = threading.Event()
        wake_event = _SequencedWakeEvent(stop_event, [])
        policy = retention.RetentionPolicy(enabled=True, scan_interval_seconds=86400)

        with (
            patch.object(retention_worker, "_stop_event", stop_event),
            patch.object(retention_worker, "_wake_event", wake_event),
            patch.object(retention_worker.retention, "get_retention_policy", return_value=policy),
            patch.object(retention_worker, "process_retention_cycle") as process_cycle,
        ):
            retention_worker._worker_loop()

        process_cycle.assert_not_called()
        self.assertEqual(wake_event.wait_seconds, [86400.0])

    def test_settings_wakeup_only_reschedules_and_does_not_run_immediately(self) -> None:
        stop_event = threading.Event()
        wake_event = _SequencedWakeEvent(stop_event, [True, False])
        policy = retention.RetentionPolicy(enabled=True, scan_interval_seconds=3600)

        with (
            patch.object(retention_worker, "_stop_event", stop_event),
            patch.object(retention_worker, "_wake_event", wake_event),
            patch.object(retention_worker.retention, "get_retention_policy", return_value=policy),
            patch.object(retention_worker, "process_retention_cycle") as process_cycle,
        ):
            retention_worker._worker_loop()

        process_cycle.assert_called_once_with()
        self.assertEqual(wake_event.wait_seconds[:2], [3600.0, 3600.0])


if __name__ == "__main__":
    unittest.main()

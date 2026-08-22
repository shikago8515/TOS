from __future__ import annotations

import sys
import unittest
from pathlib import Path


BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from modules.run_observer_bridge.trace_dto import sanitize_agent_traces  # noqa: E402


class RunObserverTraceDtoTests(unittest.TestCase):
    def test_trace_is_bounded_and_only_exposes_safe_event_details(self) -> None:
        traces = sanitize_agent_traces(
            [
                {
                    "taskId": "task-1",
                    "traceId": "trace-1",
                    "correlationId": "run-1",
                    "provider": "http-analyzer",
                    "status": "succeeded",
                    "question": "read C:\\Users\\operator\\secret.log token=abc123",
                    "events": [
                        {
                            "eventId": 1,
                            "type": "tool.started",
                            "createdAt": "2026-08-13T00:00:00Z",
                            "details": {
                                "tool": "local_helper.search_evidence",
                                "argumentKeys": ["runId", "query"],
                                "path": "C:\\Users\\operator\\secret.log",
                                "token": "abc123",
                            },
                        }
                    ],
                    "attempts": [{"attempt": 1, "retryable": False}],
                }
            ]
        )

        self.assertEqual(len(traces), 1)
        self.assertIn("[local-path]", traces[0]["question"])
        self.assertNotIn("abc123", traces[0]["question"])
        details = traces[0]["events"][0]["details"]
        self.assertEqual(details["tool"], "local_helper.search_evidence")
        self.assertNotIn("path", details)
        self.assertNotIn("token", details)

    def test_posix_unc_and_file_paths_are_redacted_from_results(self) -> None:
        traces = sanitize_agent_traces(
            [
                {
                    "taskId": "task-2",
                    "result": {
                        "attempts": 1,
                        "providerMetadata": {"mode": "analysis"},
                        "output": {
                            "summary": "see /var/lib/tos/run.log and \\\\host\\share\\run.log",
                            "evidence": ["file:///C:/Users/operator/run.log"],
                        },
                    },
                }
            ]
        )

        result = traces[0]["result"]
        self.assertNotIn("/var/lib", result["summary"])
        self.assertNotIn("\\\\host\\share", result["summary"])
        self.assertEqual(result["evidence"], ["[local-path]"])

    def test_non_list_evidence_is_not_split_into_characters(self) -> None:
        traces = sanitize_agent_traces(
            [
                {
                    "taskId": "task-3",
                    "result": {
                        "output": {
                            "summary": "done",
                            "evidence": "not-a-list",
                        }
                    },
                }
            ]
        )

        self.assertEqual(traces[0]["result"]["evidence"], [])


if __name__ == "__main__":
    unittest.main()

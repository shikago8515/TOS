from __future__ import annotations

import os
import unittest
from unittest.mock import patch

from modules.run_observer_bridge.review_notification import publish_source_review_ready


class _Response:
    def raise_for_status(self) -> None:
        return None


class _Client:
    def __init__(self, *args, **kwargs) -> None:
        self.calls: list[tuple[str, dict, dict]] = []

    async def __aenter__(self) -> "_Client":
        return self

    async def __aexit__(self, *_args) -> None:
        return None

    async def post(self, url: str, *, headers: dict, json: dict) -> _Response:
        self.calls.append((url, headers, json))
        return _Response()


class SourceReviewNotificationTests(unittest.IsolatedAsyncioTestCase):
    async def test_completion_notification_is_personal_idempotent_and_deep_linked(self) -> None:
        client = _Client()
        environment = {
            "TOS_IDENTITY_INTERNAL_URL": "http://tos-identity:8080",
            "TOS_IDENTITY_NOTIFICATION_INGRESS_SECRET": "n" * 32,
        }
        with patch.dict(os.environ, environment, clear=False), patch(
            "modules.run_observer_bridge.review_notification.httpx.AsyncClient",
            return_value=client,
        ):
            published = await publish_source_review_ready(
                {
                    "jobId": "job:business/1",
                    "reviewerUserId": "user-8",
                    "module": "shipping-automation",
                    "result": {"summary": "本机只读分析完成"},
                }
            )

        self.assertTrue(published)
        self.assertEqual(1, len(client.calls))
        url, headers, payload = client.calls[0]
        self.assertEqual(
            "http://tos-identity:8080/api/v1/internal/notifications", url
        )
        self.assertEqual("n" * 32, headers["X-TOS-Notification-Secret"])
        self.assertEqual("user-8", payload["recipientUserId"])
        self.assertEqual("run-observer-review:job:business/1", payload["eventKey"])
        self.assertEqual(
            "/admin/run-monitor?view=analysis&jobId=job%3Abusiness%2F1",
            payload["actionPath"],
        )

    async def test_missing_notification_configuration_never_blocks_completion(self) -> None:
        with patch.dict(
            os.environ,
            {
                "TOS_IDENTITY_INTERNAL_URL": "",
                "TOS_IDENTITY_NOTIFICATION_INGRESS_SECRET": "",
            },
            clear=False,
        ):
            published = await publish_source_review_ready(
                {"jobId": "job-1", "reviewerUserId": "user-1"}
            )
        self.assertFalse(published)


if __name__ == "__main__":
    unittest.main()

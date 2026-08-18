from __future__ import annotations

import threading
import unittest

from app.evidence_broker import EvidenceBroker, EvidenceBrokerError
from app.evidence_contracts import (
    EvidenceRequestSpec,
    EvidenceResponseEnvelope,
    HelperRegistration,
)


def registration(*, owner: str = "user-a", instance: str = "helper-a") -> HelperRegistration:
    return HelperRegistration.model_validate(
        {
            "source": {"system": "tos", "environment": "test", "instanceId": instance},
            "scope": {"tenantId": "tenant-a", "ownerUserId": owner},
            "helperVersion": "1.0.0",
            "capabilities": {"adaptiveCursor": True, "maxLinesPerPage": 5000},
            "logicalSources": [
                {
                    "sourceId": "automation.shipping",
                    "kind": "text",
                    "component": "shipping",
                    "label": "Shipping automation",
                    "capabilities": ["search", "cursor-before", "cursor-after"],
                }
            ],
        }
    )


def request_spec(**overrides) -> EvidenceRequestSpec:
    body = {
        "sourceSystem": "tos",
        "environment": "test",
        "instanceId": "helper-a",
        "tenantId": "tenant-a",
        "ownerUserId": "user-a",
        "runId": "run-1",
        "attemptId": "attempt-1",
        "component": "shipping",
        "direction": "both",
        "maxLines": 5000,
        "maxBytes": 2 * 1024 * 1024,
        "query": "timeout",
        "investigationId": "investigation-1",
    }
    body.update(overrides)
    return EvidenceRequestSpec.model_validate(body)


class EvidenceBrokerTests(unittest.TestCase):
    def test_registration_response_and_investigation_state_are_ttl_bounded(self) -> None:
        now = [100.0]
        broker = EvidenceBroker(
            investigation_budget_bytes=4096,
            request_ttl_seconds=2,
            registration_ttl_seconds=5,
            response_ttl_seconds=3,
            investigation_ttl_seconds=6,
            clock=lambda: now[0],
        )
        broker.register(registration())
        broker.enqueue(request_spec(maxBytes=4096))

        now[0] += 2.1
        # Sweeping an expired request retains its terminal response only for a
        # bounded grace period, then releases both it and investigation usage.
        broker.poll(
            source_system="tos", environment="test", instance_id="helper-a",
            tenant_id="tenant-a", owner_user_id="user-a", wait_seconds=0,
        )
        self.assertEqual(1, len(broker._responses))
        now[0] += 3.1
        broker.register(registration())
        self.assertEqual(0, len(broker._responses))

        now[0] += 5.1
        with self.assertRaisesRegex(EvidenceBrokerError, "helper_not_registered"):
            broker.poll(
                source_system="tos", environment="test", instance_id="helper-a",
                tenant_id="tenant-a", owner_user_id="user-a", wait_seconds=0,
            )

    def test_long_poll_delivers_only_to_exact_user_instance_scope(self) -> None:
        broker = EvidenceBroker()
        broker.register(registration())
        request_id = broker.enqueue(request_spec())

        with self.assertRaises(EvidenceBrokerError):
            broker.poll(
                source_system="tos",
                environment="test",
                instance_id="helper-a",
                tenant_id="tenant-a",
                owner_user_id="other-user",
                wait_seconds=0,
            )

        requests = broker.poll(
            source_system="tos",
            environment="test",
            instance_id="helper-a",
            tenant_id="tenant-a",
            owner_user_id="user-a",
            wait_seconds=0,
        )
        self.assertEqual(request_id, requests[0]["requestId"])
        self.assertEqual(5000, requests[0]["maxLines"])
        self.assertNotIn("tenantId", requests[0])
        self.assertNotIn("investigationId", requests[0])

    def test_wait_timeout_cancels_request_and_late_helper_reply_is_expired(self) -> None:
        now = [10.0]
        broker = EvidenceBroker(clock=lambda: now[0])
        broker.register(registration())
        output: dict[str, object] = {}

        def wait_for_timeout() -> None:
            output.update(broker.request_and_wait(request_spec(), wait_seconds=0))

        waiter = threading.Thread(target=wait_for_timeout)
        waiter.start()
        waiter.join(1)
        self.assertEqual("pending", output["status"])
        self.assertEqual(0, len(broker._pending))
        self.assertEqual([], broker.poll(
            source_system="tos", environment="test", instance_id="helper-a",
            tenant_id="tenant-a", owner_user_id="user-a", wait_seconds=0,
        ))

    def test_response_wakes_waiter_and_charges_real_bytes(self) -> None:
        broker = EvidenceBroker()
        broker.register(registration())
        output: dict[str, object] = {}

        def wait_for_page() -> None:
            output.update(broker.request_and_wait(request_spec(), wait_seconds=2))

        waiter = threading.Thread(target=wait_for_page)
        waiter.start()
        requests = broker.poll(
            source_system="tos",
            environment="test",
            instance_id="helper-a",
            tenant_id="tenant-a",
            owner_user_id="user-a",
            wait_seconds=1,
        )
        request_id = requests[0]["requestId"]
        accepted = broker.respond(
            EvidenceResponseEnvelope.model_validate(
                {
                    "source": {"system": "tos", "environment": "test", "instanceId": "helper-a"},
                    "scope": {"tenantId": "tenant-a", "ownerUserId": "user-a"},
                    "response": {
                        "requestId": request_id,
                        "status": "fulfilled",
                        "returnedBytes": 1,
                        "hasMore": True,
                        "nextCursor": "next-page",
                        "evidence": {
                            "source": {
                                "sourceId": "automation.shipping",
                                "kind": "text",
                                "component": "shipping",
                                "label": "Shipping automation",
                                "capabilities": ["search"],
                            },
                            "lines": [
                                {"lineNumber": 42, "level": "error", "message": "timeout", "sourceId": "automation.shipping"}
                            ],
                            "refs": [],
                            "sourceTruncated": False,
                        },
                    },
                }
            )
        )
        waiter.join(2)

        self.assertTrue(accepted["accepted"])
        self.assertEqual("fulfilled", output["status"])
        self.assertEqual("next-page", output["nextCursor"])
        self.assertGreater(output["investigationBytesUsed"], 1)

    def test_registration_never_accepts_or_returns_local_paths(self) -> None:
        body = registration().model_dump(mode="json")
        body["logicalSources"][0]["localPath"] = "C:/secret.log"
        with self.assertRaises(ValueError):
            HelperRegistration.model_validate(body)

    def test_cumulative_investigation_budget_blocks_more_pages(self) -> None:
        broker = EvidenceBroker(investigation_budget_bytes=4096)
        broker.register(registration())
        first = request_spec(maxBytes=4096)
        request_id = broker.enqueue(first)
        broker.poll(
            source_system="tos", environment="test", instance_id="helper-a",
            tenant_id="tenant-a", owner_user_id="user-a", wait_seconds=0,
        )
        broker.respond(
            EvidenceResponseEnvelope.model_validate(
                {
                    "source": {"system": "tos", "environment": "test", "instanceId": "helper-a"},
                    "scope": {"tenantId": "tenant-a", "ownerUserId": "user-a"},
                    "response": {
                        "requestId": request_id,
                        "status": "fulfilled",
                        "returnedBytes": 4096,
                        "evidence": {
                            "source": {"sourceId": "automation.shipping", "kind": "text", "component": "shipping"},
                            "lines": [], "refs": [], "sourceTruncated": False,
                        },
                    },
                }
            )
        )
        with self.assertRaisesRegex(EvidenceBrokerError, "investigation_budget_exhausted"):
            broker.enqueue(first)


if __name__ == "__main__":
    unittest.main()

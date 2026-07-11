import os
import tempfile
import textwrap
import unittest
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from api import task_queue_api
from utils.settings import SETTINGS_FILE_ENV, get_settings
from utils.task_queue import reset_memory_queue_state


class TaskQueueApiTest(unittest.TestCase):
    def setUp(self) -> None:
        self.original_settings_file = os.environ.get(SETTINGS_FILE_ENV)
        self.temp_dir = tempfile.TemporaryDirectory()
        settings_path = Path(self.temp_dir.name) / "settings.yaml"
        settings_path.write_text(
            textwrap.dedent(
                """
                queue:
                  mode: memory
                  name: tos.tasks.test
                """
            ),
            encoding="utf-8",
        )
        os.environ[SETTINGS_FILE_ENV] = str(settings_path)
        get_settings(reload=True)
        reset_memory_queue_state()

        app = FastAPI()
        app.include_router(task_queue_api.router, prefix="/api")
        self.client = TestClient(app)

    def tearDown(self) -> None:
        reset_memory_queue_state()
        if self.original_settings_file is None:
            os.environ.pop(SETTINGS_FILE_ENV, None)
        else:
            os.environ[SETTINGS_FILE_ENV] = self.original_settings_file
        get_settings(reload=True)
        self.temp_dir.cleanup()

    def test_submit_claim_complete_and_get_task(self) -> None:
        submit_response = self.client.post(
            "/api/tasks/queue/submit",
            json={
                "module": "packingListAutoDownload",
                "payload": {"fileId": "file-001"},
                "source": "agent-test",
            },
        )

        self.assertEqual(submit_response.status_code, 200)
        submitted = submit_response.json()["task"]
        self.assertEqual(submitted["status"], "queued")
        self.assertEqual(submitted["payload"], {"fileId": "file-001"})

        stats_response = self.client.get("/api/tasks/queue/stats")
        self.assertEqual(stats_response.status_code, 200)
        self.assertEqual(stats_response.json()["stats"]["pendingCount"], 1)

        claim_response = self.client.post(
            "/api/tasks/queue/claim",
            json={"workerId": "worker-a"},
        )

        self.assertEqual(claim_response.status_code, 200)
        claimed = claim_response.json()["task"]
        self.assertEqual(claimed["taskId"], submitted["taskId"])
        self.assertEqual(claimed["status"], "running")
        self.assertEqual(claimed["workerId"], "worker-a")
        self.assertEqual(claimed["attempts"], 1)

        complete_response = self.client.post(
            f"/api/tasks/queue/jobs/{submitted['taskId']}/complete",
            json={"result": {"outputFile": "result.xlsx"}},
        )

        self.assertEqual(complete_response.status_code, 200)
        completed = complete_response.json()["task"]
        self.assertEqual(completed["status"], "succeeded")
        self.assertEqual(completed["result"], {"outputFile": "result.xlsx"})

        get_response = self.client.get(f"/api/tasks/queue/jobs/{submitted['taskId']}")
        self.assertEqual(get_response.status_code, 200)
        self.assertEqual(get_response.json()["task"]["status"], "succeeded")

    def test_claim_empty_queue_returns_null_task(self) -> None:
        response = self.client.post(
            "/api/tasks/queue/claim",
            json={"workerId": "worker-a"},
        )

        self.assertEqual(response.status_code, 200)
        self.assertIsNone(response.json()["task"])


if __name__ == "__main__":
    unittest.main()

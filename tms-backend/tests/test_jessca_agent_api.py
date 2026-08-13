from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient


BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

import main  # noqa: E402
from api import jessca_agent_api  # noqa: E402
from modules.jessca_agent.config import AgentDisabledError, JesscaAgentConfig  # noqa: E402
from modules.jessca_agent.ollama_gateway import ModelHealth, ModelUnavailableError  # noqa: E402
from modules.jessca_agent.planner import PlanningResult  # noqa: E402
from modules.jessca_agent.schemas import AgentPlan, InputInspection, InspectedFile, StoredInput  # noqa: E402
from modules.jessca_agent.service import JesscaAgentService  # noqa: E402
from modules.jessca_agent.store import AgentRunStore  # noqa: E402
from modules.jessca_execution_service import JesscaExecutionResult  # noqa: E402


class _FakePlanner:
    def __init__(self) -> None:
        self.ready = True

    def plan(self, _goal: str, inspection: InputInspection) -> PlanningResult:
        return PlanningResult(
            plan=AgentPlan(
                action="jessca_invoice_check",
                status="ready" if self.ready else "blocked",
                required_inputs=("invoice", "reference"),
                missing_inputs=inspection.missing_inputs,
                summary="执行现有 Jessca 发票核对规则。",
            ),
            model_name="synthetic-model",
            duration_ms=10,
            repair_count=0,
        )


class _FakeExecutionService:
    def __init__(self) -> None:
        self.calls = 0

    def execute(self, request: object) -> JesscaExecutionResult:
        self.calls += 1
        output_dir = Path(getattr(request, "output_dir"))
        output_path = output_dir / "jessca-agent-result.xlsx"
        output_path.write_bytes(b"synthetic output")
        return JesscaExecutionResult(
            success=True,
            output_filename=output_path.name,
            response_payload={
                "success": True,
                "message": "处理完成",
                "logs": [],
                "invoice_count": 1,
                "total_items": 1,
                "matches": {"matched": 1},
                "output_file": output_path.name,
                "result_download_path": f"/api/jessca/download/{output_path.name}",
                "result_download_backend_target": "local",
            },
        )


class _DisabledConfig(JesscaAgentConfig):
    def require_enabled(self) -> None:
        raise AgentDisabledError("Jessca Agent 试点未启用。")


class JesscaAgentApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.root = Path(self.temp_dir.name)
        self.execution = _FakeExecutionService()
        self.planner = _FakePlanner()
        self.service = self._build_service()
        self.original_factory = jessca_agent_api.service_factory
        jessca_agent_api.service_factory = lambda: self.service
        self.addCleanup(setattr, jessca_agent_api, "service_factory", self.original_factory)
        main.app.openapi_schema = None
        self.addCleanup(setattr, main.app, "openapi_schema", None)
        self.client = TestClient(main.app)

    def _build_service(self, *, enabled: bool = True) -> JesscaAgentService:
        config_type = JesscaAgentConfig if enabled else _DisabledConfig
        config = config_type(
            enabled=enabled,
            base_url="http://model.invalid",
            model_name="synthetic-model",
            timeout_seconds=1,
            keep_alive="1m",
            data_dir=self.root / "agent-data",
        )
        return JesscaAgentService(
            config=config,
            store=AgentRunStore(self.root / "agent-runs.sqlite3"),
            planner=self.planner,
            execution_service=self.execution,
            inspect_inputs=self._inspect_inputs,
            model_health=lambda: ModelHealth(True, "synthetic", "synthetic-model", "可用"),
        )

    @staticmethod
    def _inspect_inputs(input_set_id: str, inputs: tuple[StoredInput, ...], _input_dir: Path) -> InputInspection:
        return InputInspection(
            input_set_id=input_set_id,
            files=tuple(
                InspectedFile(
                    input_id=item.input_id,
                    role=item.role,
                    original_name=item.original_name,
                    extension=Path(item.original_name).suffix.lower(),
                    size_bytes=item.size_bytes,
                    sha256=item.sha256,
                )
                for item in inputs
            ),
            missing_inputs=tuple(
                role for role in ("invoice", "reference")
                if role not in {item.role for item in inputs}
            ),
        )

    def _post_run(self, *, invoice_name: str = "invoice.xlsx", reference_name: str = "reference.xlsx"):
        return self.client.post(
            "/api/agent/jessca/runs",
            data={"goal": "核对本批发票"},
            files=[
                ("invoices", (invoice_name, b"invoice", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")),
                ("reference_file", (reference_name, b"reference", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")),
            ],
        )

    def test_health_hides_model_base_url(self) -> None:
        response = self.client.get("/api/agent/jessca/health")

        self.assertEqual(response.status_code, 200)
        self.assertNotIn("model.invalid", response.text)

    def test_openapi_declares_typed_agent_routes(self) -> None:
        schema = self.client.get("/openapi.json").json()

        for path in (
            "/api/agent/jessca/health",
            "/api/agent/jessca/runs",
            "/api/agent/jessca/runs/{run_id}",
            "/api/agent/jessca/runs/{run_id}/plan",
            "/api/agent/jessca/runs/{run_id}/confirm",
            "/api/agent/jessca/runs/{run_id}/cancel",
        ):
            self.assertIn(path, schema["paths"])

    def test_disabled_feature_rejects_upload_before_saving_files(self) -> None:
        self.service = self._build_service(enabled=False)

        response = self._post_run()

        self.assertEqual(response.status_code, 503)
        self.assertFalse((self.root / "agent-data" / "runs").exists())

    def test_create_run_rejects_path_fragment_and_unsupported_extension(self) -> None:
        for filename in ("..\\invoice.xlsx", "invoice.exe"):
            with self.subTest(filename=filename):
                response = self._post_run(invoice_name=filename)

                self.assertEqual(response.status_code, 400)

    def test_create_run_rejects_more_than_twenty_invoices_and_large_file(self) -> None:
        many_files = [
            ("invoices", (f"invoice-{index}.xlsx", b"invoice", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"))
            for index in range(21)
        ]
        many_files.append(("reference_file", ("reference.xlsx", b"reference", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")))
        too_many_response = self.client.post("/api/agent/jessca/runs", data={"goal": "核对"}, files=many_files)

        large_response = self.client.post(
            "/api/agent/jessca/runs",
            data={"goal": "核对"},
            files=[
                ("invoices", ("invoice.xlsx", b"x" * (25 * 1024 * 1024 + 1), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")),
                ("reference_file", ("reference.xlsx", b"reference", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")),
            ],
        )

        self.assertEqual(too_many_response.status_code, 400)
        self.assertEqual(large_response.status_code, 400)

    def test_create_run_saves_generated_names_under_current_run_inputs(self) -> None:
        response = self._post_run(invoice_name="invoice.xlsx")

        self.assertEqual(response.status_code, 200)
        run_id = response.json()["runId"]
        stored = self.service._store.get_run(run_id)
        self.assertIsNotNone(stored)
        self.assertEqual(len(stored.inputs), 2)
        for item in stored.inputs:
            self.assertEqual(item.stored_path.parent.name, "inputs")
            self.assertEqual(item.stored_path.parent.parent.name, run_id)
            self.assertTrue(item.stored_path.name.startswith(f"{item.input_id}_"))
            self.assertNotIn("..", item.stored_path.name)

    def test_plan_hides_token_for_blocked_run_and_only_returns_it_once_for_ready_run(self) -> None:
        blocked = self.client.post(
            "/api/agent/jessca/runs",
            data={"goal": "核对"},
            files=[("invoices", ("invoice.xlsx", b"invoice", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"))],
        )
        blocked_plan = self.client.post(f"/api/agent/jessca/runs/{blocked.json()['runId']}/plan")

        ready = self._post_run()
        ready_plan = self.client.post(f"/api/agent/jessca/runs/{ready.json()['runId']}/plan")
        fetched = self.client.get(f"/api/agent/jessca/runs/{ready.json()['runId']}")

        self.assertEqual(blocked_plan.status_code, 200)
        self.assertEqual(blocked_plan.json()["run"]["status"], "blocked")
        self.assertNotIn("confirmationToken", blocked_plan.json())
        self.assertEqual(ready_plan.status_code, 200)
        self.assertEqual(ready_plan.json()["run"]["status"], "awaiting_confirmation")
        self.assertTrue(ready_plan.json()["confirmationToken"])
        self.assertNotIn("confirmationToken", fetched.json())
        self.assertNotIn(str(self.root), fetched.text)

    def test_confirmation_is_version_bound_idempotent_and_uses_fixed_action(self) -> None:
        created = self._post_run().json()
        planned = self.client.post(f"/api/agent/jessca/runs/{created['runId']}/plan").json()
        wrong_token = self.client.post(
            f"/api/agent/jessca/runs/{created['runId']}/confirm",
            json={"planVersion": planned["planVersion"], "confirmationToken": "wrong-token"},
        )
        wrong = self.client.post(
            f"/api/agent/jessca/runs/{created['runId']}/confirm",
            json={"planVersion": planned["planVersion"] + 1, "confirmationToken": planned["confirmationToken"]},
        )
        self.assertEqual(wrong_token.status_code, 409)
        self.assertEqual(wrong.status_code, 409)
        self.assertEqual(self.execution.calls, 0)
        correct = self.client.post(
            f"/api/agent/jessca/runs/{created['runId']}/confirm",
            json={"planVersion": planned["planVersion"], "confirmationToken": planned["confirmationToken"]},
        )
        repeated = self.client.post(
            f"/api/agent/jessca/runs/{created['runId']}/confirm",
            json={"planVersion": planned["planVersion"], "confirmationToken": planned["confirmationToken"]},
        )

        self.assertEqual(self.execution.calls, 1)
        self.assertEqual(correct.status_code, 200)
        self.assertEqual(correct.json()["status"], "succeeded")
        self.assertEqual(correct.json()["result"]["resultDownloadPath"], "/api/jessca/download/jessca-agent-result.xlsx")
        self.assertEqual(repeated.status_code, 200)
        self.assertEqual(repeated.json()["status"], "succeeded")
        self.assertEqual(self.execution.calls, 1)

    def test_model_unavailable_returns_fixed_503_after_recording_failed_run(self) -> None:
        class _UnavailablePlanner:
            def plan(self, _goal: str, _inspection: InputInspection) -> PlanningResult:
                raise ModelUnavailableError("http://model.invalid/internal detail")

        self.service = JesscaAgentService(
            config=JesscaAgentConfig(
                enabled=True,
                base_url="http://model.invalid",
                model_name="synthetic-model",
                timeout_seconds=1,
                keep_alive="1m",
                data_dir=self.root / "agent-data",
            ),
            store=AgentRunStore(self.root / "agent-runs.sqlite3"),
            planner=_UnavailablePlanner(),
            execution_service=self.execution,
            inspect_inputs=self._inspect_inputs,
            model_health=lambda: ModelHealth(True, "synthetic", "synthetic-model", "可用"),
        )
        created = self._post_run().json()

        response = self.client.post(f"/api/agent/jessca/runs/{created['runId']}/plan")

        self.assertEqual(response.status_code, 503)
        self.assertNotIn("model.invalid", response.text)
        self.assertEqual(self.service._store.get_run(created["runId"]).status, "failed")

    def test_service_recovers_confirmed_run_without_replaying_execution(self) -> None:
        created = self._post_run().json()
        planned = self.client.post(f"/api/agent/jessca/runs/{created['runId']}/plan").json()
        self.service._store.confirm(
            created["runId"], planned["planVersion"], planned["confirmationToken"]
        )

        recovered_service = self._build_service()
        recovered = recovered_service._store.get_run(created["runId"])

        self.assertEqual(recovered.status, "failed")
        self.assertEqual(recovered.public_error, "上次本地执行被中断，请创建新任务重试。")
        self.assertEqual(self.execution.calls, 0)

    def test_cancel_rejects_terminal_run(self) -> None:
        created = self._post_run().json()
        planned = self.client.post(f"/api/agent/jessca/runs/{created['runId']}/plan").json()
        self.client.post(
            f"/api/agent/jessca/runs/{created['runId']}/confirm",
            json={"planVersion": planned["planVersion"], "confirmationToken": planned["confirmationToken"]},
        )

        response = self.client.post(f"/api/agent/jessca/runs/{created['runId']}/cancel")

        self.assertEqual(response.status_code, 409)


if __name__ == "__main__":
    unittest.main()

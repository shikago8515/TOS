from __future__ import annotations

import os
import sqlite3
import sys
import tempfile
import unittest
from contextlib import closing
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient


BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

import main  # noqa: E402
from api import jessca_agent_api  # noqa: E402
from modules.jessca_agent.config import AgentDisabledError, JesscaAgentConfig  # noqa: E402
from modules.jessca_agent.ollama_gateway import (  # noqa: E402
    ModelHealth,
    ModelProtocolError,
    ModelUnavailableError,
)
from modules.jessca_agent.planner import PlanningResult  # noqa: E402
from modules.jessca_agent.schemas import (  # noqa: E402
    AgentPlan,
    InputInspection,
    InputRole,
    InspectedFile,
    StoredInput,
)
from modules.jessca_agent.service import JesscaAgentService  # noqa: E402
from modules.jessca_agent.store import AgentRunStore  # noqa: E402
from modules.jessca_execution_service import JesscaExecutionResult  # noqa: E402


class _FakePlanner:
    def __init__(self) -> None:
        self.ready = True
        self.missing_inputs_override: tuple[InputRole, ...] | None = None

    def plan(self, _goal: str, inspection: InputInspection) -> PlanningResult:
        return PlanningResult(
            plan=AgentPlan(
                action="jessca_invoice_check",
                status="ready" if self.ready else "blocked",
                required_inputs=("invoice", "reference"),
                missing_inputs=(
                    inspection.missing_inputs
                    if self.missing_inputs_override is None
                    else self.missing_inputs_override
                ),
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
        output_path.write_bytes(f"synthetic output {self.calls}".encode())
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

    def test_create_run_rejects_repeated_reference_and_windows_unsafe_basename_length(self) -> None:
        repeated_reference = self.client.post(
            "/api/agent/jessca/runs",
            data={"goal": "核对"},
            files=[
                ("invoices", ("invoice.xlsx", b"invoice", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")),
                ("reference_file", ("reference-a.xlsx", b"reference", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")),
                ("reference_file", ("reference-b.xlsx", b"reference", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")),
            ],
        )
        too_long_name = self._post_run(invoice_name=("x" * 225) + ".xlsx")

        self.assertEqual(repeated_reference.status_code, 400)
        self.assertEqual(too_long_name.status_code, 400)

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

    def test_create_run_accepts_full_forty_one_file_input_set(self) -> None:
        files = [
            ("invoices", (f"invoice-{index}.xlsx", b"invoice", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"))
            for index in range(20)
        ]
        files.append(("reference_file", ("reference.xlsx", b"reference", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")))
        files.extend(
            ("tc_invoice_files", (f"tc-{index}.pdf", b"pdf", "application/pdf"))
            for index in range(20)
        )

        created = self.client.post("/api/agent/jessca/runs", data={"goal": "核对"}, files=files)
        planned = self.client.post(f"/api/agent/jessca/runs/{created.json()['runId']}/plan")

        self.assertEqual(created.status_code, 200)
        self.assertEqual(planned.status_code, 200)
        self.assertEqual(planned.json()["run"]["status"], "awaiting_confirmation")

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

    def test_model_reported_missing_input_cannot_be_confirmed_or_executed(self) -> None:
        self.planner.missing_inputs_override = ("reference",)
        created = self._post_run().json()

        planned = self.client.post(f"/api/agent/jessca/runs/{created['runId']}/plan")
        confirmation = self.client.post(
            f"/api/agent/jessca/runs/{created['runId']}/confirm",
            json={
                "planVersion": planned.json()["planVersion"],
                "confirmationToken": "token-must-not-be-issued",
            },
        )

        self.assertEqual(planned.status_code, 200)
        self.assertEqual(planned.json()["run"]["status"], "blocked")
        self.assertEqual(planned.json()["run"]["plan"]["missingInputs"], ["reference"])
        self.assertNotIn("confirmationToken", planned.json())
        self.assertEqual(confirmation.status_code, 409)
        self.assertEqual(self.execution.calls, 0)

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
        self.assertEqual(
            correct.json()["result"]["resultDownloadPath"],
            f"/api/agent/jessca/runs/{created['runId']}/download",
        )
        self.assertEqual(repeated.status_code, 200)
        self.assertEqual(repeated.json()["status"], "succeeded")
        self.assertEqual(self.execution.calls, 1)

    def test_confirmation_recreates_missing_controlled_output_directory(self) -> None:
        created = self._post_run().json()
        run_id = created["runId"]
        planned = self.client.post(f"/api/agent/jessca/runs/{run_id}/plan").json()
        outputs_dir = self.root / "agent-data" / "runs" / run_id / "outputs"
        outputs_dir.rmdir()

        response = self.client.post(
            f"/api/agent/jessca/runs/{run_id}/confirm",
            json={
                "planVersion": planned["planVersion"],
                "confirmationToken": planned["confirmationToken"],
            },
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["status"], "succeeded")
        self.assertTrue(outputs_dir.is_dir())
        self.assertEqual(self.execution.calls, 1)

    def test_confirmation_does_not_replace_non_directory_output_boundary(self) -> None:
        created = self._post_run().json()
        run_id = created["runId"]
        planned = self.client.post(f"/api/agent/jessca/runs/{run_id}/plan").json()
        outputs_path = self.root / "agent-data" / "runs" / run_id / "outputs"
        outputs_path.rmdir()
        outputs_path.write_text("not a directory", encoding="utf-8")

        response = self.client.post(
            f"/api/agent/jessca/runs/{run_id}/confirm",
            json={
                "planVersion": planned["planVersion"],
                "confirmationToken": planned["confirmationToken"],
            },
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["status"], "failed")
        self.assertTrue(outputs_path.is_file())
        self.assertEqual(self.execution.calls, 0)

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

    def test_model_protocol_error_marks_run_failed_without_exposing_detail(self) -> None:
        class _ProtocolErrorPlanner:
            def plan(self, _goal: str, _inspection: InputInspection) -> PlanningResult:
                raise ModelProtocolError("D:\\private\\model-response.json")

        self.service = self._service_with_planner(_ProtocolErrorPlanner())
        created = self._post_run().json()

        response = self.client.post(f"/api/agent/jessca/runs/{created['runId']}/plan")

        self.assertEqual(response.status_code, 503)
        self.assertNotIn("private", response.text)
        self.assertEqual(self.service._store.get_run(created["runId"]).status, "failed")

    def test_inspection_validation_error_marks_run_failed_without_leaving_planning(self) -> None:
        def invalid_inspection(_input_set_id: str, _inputs: tuple[StoredInput, ...], _input_dir: Path) -> InputInspection:
            return InputInspection.model_validate({"input_set_id": "", "files": ()})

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
            planner=self.planner,
            execution_service=self.execution,
            inspect_inputs=invalid_inspection,
            model_health=lambda: ModelHealth(True, "synthetic", "synthetic-model", "可用"),
        )
        created = self._post_run().json()

        response = self.client.post(f"/api/agent/jessca/runs/{created['runId']}/plan")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["run"]["status"], "failed")
        self.assertEqual(self.service._store.get_run(created["runId"]).status, "failed")

    def test_missing_run_inputs_are_failed_without_leaving_inspecting(self) -> None:
        created = self._post_run().json()
        run_inputs = self.root / "agent-data" / "runs" / created["runId"] / "inputs"
        for stored_file in run_inputs.iterdir():
            stored_file.unlink()
        run_inputs.rmdir()

        response = self.client.post(f"/api/agent/jessca/runs/{created['runId']}/plan")

        self.assertEqual(response.status_code, 400)
        self.assertEqual(self.service._store.get_run(created["runId"]).status, "failed")

    def test_unexpected_inspection_and_planner_errors_are_failed_without_stuck_state(self) -> None:
        def broken_inspection(_input_set_id: str, _inputs: tuple[StoredInput, ...], _input_dir: Path) -> InputInspection:
            raise RuntimeError("D:\\private\\inspection.xlsx")

        self.service = self._service_with_inspection(broken_inspection)
        inspection_run = self._post_run().json()
        inspection_response = self.client.post(f"/api/agent/jessca/runs/{inspection_run['runId']}/plan")

        self.assertEqual(inspection_response.status_code, 200)
        self.assertEqual(self.service._store.get_run(inspection_run["runId"]).status, "failed")

        class _BrokenPlanner:
            def plan(self, _goal: str, _inspection: InputInspection) -> PlanningResult:
                raise RuntimeError("D:\\private\\model.txt")

        self.service = self._service_with_planner(_BrokenPlanner())
        planner_run = self._post_run().json()
        planner_response = self.client.post(f"/api/agent/jessca/runs/{planner_run['runId']}/plan")

        self.assertEqual(planner_response.status_code, 503)
        self.assertEqual(self.service._store.get_run(planner_run["runId"]).status, "failed")
        self.assertNotIn("private", planner_response.text)

    def test_public_inspection_uses_only_camel_case_fields(self) -> None:
        created = self._post_run().json()
        planned = self.client.post(f"/api/agent/jessca/runs/{created['runId']}/plan").json()
        inspection = planned["run"]["inspection"]
        file_metadata = inspection["files"][0]

        self.assertIn("inputSetId", inspection)
        self.assertIn("missingInputs", inspection)
        self.assertIn("originalName", file_metadata)
        self.assertIn("sheetNames", file_metadata)
        self.assertIn("candidateHeaders", file_metadata)
        self.assertNotIn("input_set_id", inspection)
        self.assertNotIn("original_name", file_metadata)
        schema = self.client.get("/openapi.json").json()["components"]["schemas"]
        self.assertIn("pageCount", schema["PublicInspectedFile"]["properties"])

    def test_agent_validation_errors_return_400_not_422(self) -> None:
        empty_goal = self.client.post("/api/agent/jessca/runs", data={"goal": ""})
        too_long_goal = self.client.post("/api/agent/jessca/runs", data={"goal": "x" * 2001})
        created = self._post_run().json()
        planned = self.client.post(f"/api/agent/jessca/runs/{created['runId']}/plan").json()
        empty_token = self.client.post(
            f"/api/agent/jessca/runs/{created['runId']}/confirm",
            json={"planVersion": planned["planVersion"], "confirmationToken": ""},
        )
        zero_version = self.client.post(
            f"/api/agent/jessca/runs/{created['runId']}/confirm",
            json={"planVersion": 0, "confirmationToken": planned["confirmationToken"]},
        )

        for response in (empty_goal, too_long_goal, empty_token, zero_version):
            self.assertEqual(response.status_code, 400)
            self.assertNotIn("validation error", response.text.lower())

    def test_legacy_jessca_validation_remains_422(self) -> None:
        response = self.client.post("/api/jessca/process")

        self.assertEqual(response.status_code, 422)

    def test_service_recovers_confirmed_run_without_replaying_execution(self) -> None:
        created = self._post_run().json()
        planned = self.client.post(f"/api/agent/jessca/runs/{created['runId']}/plan").json()
        self.service._store.confirm(
            created["runId"], planned["planVersion"], planned["confirmationToken"]
        )

        recovered_service = self._build_service()
        recovered_service.recover_interrupted_runs()
        recovered = recovered_service._store.get_run(created["runId"])

        self.assertEqual(recovered.status, "failed")
        self.assertEqual(recovered.public_error, "上次本地执行被中断，请创建新任务重试。")
        self.assertEqual(self.execution.calls, 0)

    def test_startup_disabled_feature_does_not_create_agent_runtime_state(self) -> None:
        from api import jessca_agent_api
        from utils.settings import get_settings

        runtime_dir = self.root / "disabled-runtime"
        original_environment = {key: os.environ.get(key) for key in (
            "TMS_BACKEND_DATA_DIR", "TOS_AGENT_ENABLED", "TOS_AGENT_MODEL_BASE_URL", "TOS_AGENT_MODEL_NAME",
        )}
        try:
            os.environ["TMS_BACKEND_DATA_DIR"] = str(runtime_dir)
            os.environ["TOS_AGENT_ENABLED"] = "false"
            os.environ.pop("TOS_AGENT_MODEL_BASE_URL", None)
            os.environ.pop("TOS_AGENT_MODEL_NAME", None)
            get_settings(reload=True)
            jessca_agent_api.service_factory = jessca_agent_api._cached_service
            jessca_agent_api._cached_service.cache_clear()

            with TestClient(main.app) as client:
                self.assertEqual(client.get("/api/agent/jessca/health").status_code, 503)

            self.assertFalse((runtime_dir / "jessca-agent").exists())
        finally:
            for key, value in original_environment.items():
                if value is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = value
            get_settings(reload=True)
            jessca_agent_api._cached_service.cache_clear()

    def test_startup_recovers_enabled_confirmed_run_and_shutdown_releases_service(self) -> None:
        from api import jessca_agent_api
        from utils.settings import get_settings

        runtime_dir = self.root / "enabled-runtime"
        original_environment = {key: os.environ.get(key) for key in (
            "TMS_BACKEND_DATA_DIR", "TOS_AGENT_ENABLED", "TOS_AGENT_MODEL_BASE_URL", "TOS_AGENT_MODEL_NAME",
        )}
        try:
            os.environ["TMS_BACKEND_DATA_DIR"] = str(runtime_dir)
            os.environ["TOS_AGENT_ENABLED"] = "true"
            os.environ["TOS_AGENT_MODEL_BASE_URL"] = "http://127.0.0.1:11434"
            os.environ["TOS_AGENT_MODEL_NAME"] = "synthetic-model"
            get_settings(reload=True)
            database_path = runtime_dir / "jessca-agent" / "agent-runs.sqlite3"
            seeded_store = AgentRunStore(database_path)
            seeded = seeded_store.create_run("恢复测试")
            with closing(sqlite3.connect(database_path)) as connection:
                connection.execute("UPDATE agent_runs SET status = 'confirmed' WHERE run_id = ?", (seeded.run_id,))
                connection.commit()
            jessca_agent_api.service_factory = jessca_agent_api._cached_service
            jessca_agent_api._cached_service.cache_clear()
            with TestClient(main.app):
                recovered = AgentRunStore(database_path).get_run(seeded.run_id)
                self.assertEqual(recovered.status, "failed")

            self.assertIsNone(jessca_agent_api._started_service)
        finally:
            for key, value in original_environment.items():
                if value is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = value
            get_settings(reload=True)
            jessca_agent_api._cached_service.cache_clear()

    def test_shutdown_clears_cached_service_before_next_request(self) -> None:
        from api import jessca_agent_api

        closed_services: list[object] = []

        class _FactoryService:
            def recover_interrupted_runs(self) -> int:
                return 0

            def close(self) -> None:
                closed_services.append(self)

        original_build = jessca_agent_api.build_jessca_agent_service
        try:
            jessca_agent_api.service_factory = jessca_agent_api._cached_service
            jessca_agent_api._cached_service.cache_clear()
            jessca_agent_api.build_jessca_agent_service = _FactoryService
            first = jessca_agent_api._cached_service()
            jessca_agent_api._started_service = first

            jessca_agent_api.shutdown_jessca_agent_service()
            second = jessca_agent_api._cached_service()

            self.assertEqual(closed_services, [first])
            self.assertIsNot(first, second)
        finally:
            jessca_agent_api.build_jessca_agent_service = original_build
            jessca_agent_api._cached_service.cache_clear()

    def test_failed_startup_recovery_does_not_reuse_closed_cached_service(self) -> None:
        from api import jessca_agent_api

        closed_services: list[object] = []

        class _BrokenRecoveryService:
            def recover_interrupted_runs(self) -> int:
                raise RuntimeError("recovery failed")

            def close(self) -> None:
                closed_services.append(self)

        original_build = jessca_agent_api.build_jessca_agent_service
        try:
            jessca_agent_api.service_factory = jessca_agent_api._cached_service
            jessca_agent_api._cached_service.cache_clear()
            jessca_agent_api.build_jessca_agent_service = _BrokenRecoveryService
            first = jessca_agent_api._cached_service()

            jessca_agent_api.startup_jessca_agent_service()
            second = jessca_agent_api._cached_service()

            self.assertEqual(closed_services, [first])
            self.assertIsNot(first, second)
        finally:
            jessca_agent_api.build_jessca_agent_service = original_build
            jessca_agent_api._cached_service.cache_clear()

    def test_agent_downloads_are_isolated_per_run(self) -> None:
        first = self._confirm_created_run()
        second = self._confirm_created_run()

        first_download = self.client.get(first["result"]["resultDownloadPath"])
        second_download = self.client.get(second["result"]["resultDownloadPath"])

        self.assertEqual(first_download.status_code, 200)
        self.assertEqual(second_download.status_code, 200)
        self.assertEqual(first_download.content, b"synthetic output 1")
        self.assertEqual(second_download.content, b"synthetic output 2")
        self.assertNotEqual(first["result"]["resultDownloadPath"], second["result"]["resultDownloadPath"])

    def test_tampered_action_is_failed_without_execution(self) -> None:
        created = self._post_run().json()
        planned = self.client.post(f"/api/agent/jessca/runs/{created['runId']}/plan").json()
        original_mark_running = self.service._store.mark_running

        def mark_running_with_tampered_action(run_id: str):
            running = original_mark_running(run_id)
            return replace(
                running,
                plan=AgentPlan.model_construct(
                    action="arbitrary_execution",
                    status="ready",
                    required_inputs=("invoice", "reference"),
                    missing_inputs=(),
                    summary="tampered",
                    warnings=(),
                ),
            )

        self.service._store.mark_running = mark_running_with_tampered_action
        self.addCleanup(setattr, self.service._store, "mark_running", original_mark_running)
        response = self.client.post(
            f"/api/agent/jessca/runs/{created['runId']}/confirm",
            json={"planVersion": planned["planVersion"], "confirmationToken": planned["confirmationToken"]},
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["status"], "failed")
        self.assertEqual(self.execution.calls, 0)

    def test_mark_running_failure_is_failed_without_execution_or_replay(self) -> None:
        created = self._post_run().json()
        planned = self.client.post(f"/api/agent/jessca/runs/{created['runId']}/plan").json()
        original_mark_running = self.service._store.mark_running

        def broken_mark_running(_run_id: str):
            raise RuntimeError("execution preparation failed")

        self.service._store.mark_running = broken_mark_running
        self.addCleanup(setattr, self.service._store, "mark_running", original_mark_running)
        first = self.client.post(
            f"/api/agent/jessca/runs/{created['runId']}/confirm",
            json={"planVersion": planned["planVersion"], "confirmationToken": planned["confirmationToken"]},
        )
        repeated = self.client.post(
            f"/api/agent/jessca/runs/{created['runId']}/confirm",
            json={"planVersion": planned["planVersion"], "confirmationToken": planned["confirmationToken"]},
        )

        self.assertEqual(first.status_code, 200)
        self.assertEqual(first.json()["status"], "failed")
        self.assertEqual(repeated.status_code, 200)
        self.assertEqual(repeated.json()["status"], "failed")
        self.assertEqual(self.service._store.get_run(created["runId"]).status, "failed")
        self.assertEqual(self.execution.calls, 0)

    def test_upload_write_failure_leaves_no_run_or_directory_and_no_sensitive_log(self) -> None:
        with self.assertLogs("api.jessca_agent_api", level="ERROR") as captured:
            with patch("modules.jessca_agent.service.copy_upload_to_path", side_effect=OSError("D:\\private\\invoice.xlsx")):
                response = self._post_run()

        self.assertEqual(response.status_code, 500)
        with closing(sqlite3.connect(self.root / "agent-runs.sqlite3")) as connection:
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM agent_runs").fetchone()[0], 0)
        self.assertFalse((self.root / "agent-data" / "runs").exists())
        self.assertNotIn("private", "\n".join(captured.output))

    def _service_with_planner(self, planner: object) -> JesscaAgentService:
        return JesscaAgentService(
            config=JesscaAgentConfig(
                enabled=True,
                base_url="http://model.invalid",
                model_name="synthetic-model",
                timeout_seconds=1,
                keep_alive="1m",
                data_dir=self.root / "agent-data",
            ),
            store=AgentRunStore(self.root / "agent-runs.sqlite3"),
            planner=planner,
            execution_service=self.execution,
            inspect_inputs=self._inspect_inputs,
            model_health=lambda: ModelHealth(True, "synthetic", "synthetic-model", "可用"),
        )

    def _service_with_inspection(self, inspection: object) -> JesscaAgentService:
        return JesscaAgentService(
            config=JesscaAgentConfig(
                enabled=True,
                base_url="http://model.invalid",
                model_name="synthetic-model",
                timeout_seconds=1,
                keep_alive="1m",
                data_dir=self.root / "agent-data",
            ),
            store=AgentRunStore(self.root / "agent-runs.sqlite3"),
            planner=self.planner,
            execution_service=self.execution,
            inspect_inputs=inspection,
            model_health=lambda: ModelHealth(True, "synthetic", "synthetic-model", "可用"),
        )

    def _confirm_created_run(self) -> dict[str, object]:
        created = self._post_run().json()
        planned = self.client.post(f"/api/agent/jessca/runs/{created['runId']}/plan").json()
        return self.client.post(
            f"/api/agent/jessca/runs/{created['runId']}/confirm",
            json={"planVersion": planned["planVersion"], "confirmationToken": planned["confirmationToken"]},
        ).json()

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

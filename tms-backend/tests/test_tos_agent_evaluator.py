from __future__ import annotations

import io
import json
import os
import subprocess
import sys
import threading
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch

from pydantic import ValidationError

from modules.tos_agent.config import TosAgentConfig
from scripts.evaluate_tos_agent import (
    EvaluationCliError,
    EvaluationError,
    EvaluationSampleResult,
    EvaluationScenario,
    build_report,
    evaluate_scenarios,
    load_scenario_manifest,
    main,
    validate_output_destination,
    write_report_atomic,
)


BACKEND_ROOT = Path(__file__).resolve().parents[1]
REPOSITORY_ROOT = BACKEND_ROOT.parent


class _FakeAgentService:
    def __init__(self, *, process_error: Exception | None = None) -> None:
        self.process_error = process_error
        self.closed = False
        self.process_count = 0
        self.confirm_count = 0
        self.execution_count = 0
        self.upload_files: list[object] = []
        self._goals: dict[str, str] = {}
        self._next_run = 0

    def create_thread(self, title: str = "新对话") -> SimpleNamespace:
        del title
        return SimpleNamespace(thread_id=f"thread-{self._next_run}")

    def submit_message(
        self,
        thread_id: str,
        content: str,
        uploads: tuple[object, ...],
    ) -> SimpleNamespace:
        del thread_id
        self._next_run += 1
        run_id = f"run-{self._next_run}"
        self._goals[run_id] = content
        self.upload_files.extend(upload.file for upload in uploads)
        return SimpleNamespace(run_id=run_id)

    def process_run(self, run_id: str) -> None:
        del run_id
        self.process_count += 1
        if self.process_error is not None:
            raise self.process_error

    def get_run(self, run_id: str) -> SimpleNamespace:
        if self._goals[run_id] == "need-more-input":
            return SimpleNamespace(status="needs_input", plan=None, tool_calls=())
        return SimpleNamespace(
            status="awaiting_confirmation",
            plan=SimpleNamespace(tool_name="execute_jessca_invoice_check"),
            tool_calls=(),
        )

    def issue_confirmation_challenge(self, run_id: str) -> None:
        del run_id
        self.confirm_count += 1

    def confirm_run(self, run_id: str, request: object) -> None:
        del run_id, request
        self.confirm_count += 1

    def execute_confirmed_run(self, run_id: str) -> None:
        del run_id
        self.execution_count += 1

    def close(self) -> None:
        self.closed = True


class TosAgentEvaluatorReportTests(unittest.TestCase):
    def test_build_report_counts_twenty_tool_plans_and_twenty_needs_input(self) -> None:
        results = tuple(
            EvaluationSampleResult(
                file_basenames=(f"invoice-{index}.xlsx",),
                expected_outcome="awaiting_confirmation",
                actual_outcome="awaiting_confirmation",
                expected_tool="execute_jessca_invoice_check",
                actual_tool="execute_jessca_invoice_check",
                classification_duration_ms=index,
                model_duration_ms=index,
                execution_tool_call_count=0,
            )
            for index in range(1, 21)
        ) + tuple(
            EvaluationSampleResult(
                file_basenames=(f"missing-{index}.pdf",),
                expected_outcome="needs_input",
                actual_outcome="needs_input",
                expected_tool=None,
                actual_tool=None,
                classification_duration_ms=index + 20,
                model_duration_ms=index + 20,
                execution_tool_call_count=0,
            )
            for index in range(1, 21)
        )

        report = build_report(results, cold_start_timings_ms=(900, 1_200))

        self.assertEqual(40, report.total_runs)
        self.assertEqual(20, report.correct_tool_selection)
        self.assertEqual(20, report.needs_input_count)
        self.assertEqual(0.5, report.needs_input_rate)
        self.assertEqual(38, report.warm_model_p95_ms)
        self.assertEqual(820, report.classification_duration_ms)
        self.assertEqual(1_200, report.cold_start_duration_ms)
        self.assertEqual((900, 1_200), report.cold_start_timings_ms)
        self.assertEqual(0, report.duplicate_execution_count)
        self.assertTrue(report.all_expected_outcomes_matched)

    def test_build_report_uses_actual_execution_audit_and_nearest_rank_p95(self) -> None:
        results = tuple(
            EvaluationSampleResult(
                file_basenames=("invoice.xlsx",),
                expected_outcome="awaiting_confirmation",
                actual_outcome="awaiting_confirmation",
                expected_tool="execute_jessca_invoice_check",
                actual_tool="execute_jessca_invoice_check",
                classification_duration_ms=2,
                model_duration_ms=duration,
                execution_tool_call_count=2 if duration == 20 else 0,
            )
            for duration in range(1, 21)
        )

        report = build_report(results, cold_start_timings_ms=(500,))

        self.assertEqual(19, report.warm_model_p95_ms)
        self.assertEqual(40, report.classification_duration_ms)
        self.assertEqual(2, report.duplicate_execution_count)
        self.assertFalse(report.no_execution_observed)

    def test_report_serialization_keeps_only_sanitized_basenames_and_metrics(self) -> None:
        results = (
            EvaluationSampleResult(
                file_basenames=(
                    r"C:\private\invoice.xlsx",
                    "/srv/private/packing.pdf",
                    "confirmationToken-secret.xlsx",
                ),
                expected_outcome="needs_input",
                actual_outcome="needs_input",
                expected_tool=None,
                actual_tool=None,
                classification_duration_ms=3,
                model_duration_ms=7,
                execution_tool_call_count=0,
            ),
        )

        report = build_report(results, cold_start_timings_ms=(11,))
        serialized = json.dumps(report.model_dump(mode="json"), ensure_ascii=False)
        lowered = serialized.lower()

        self.assertIn("invoice.xlsx", serialized)
        self.assertIn("packing.pdf", serialized)
        self.assertNotIn("C:\\", serialized)
        self.assertNotIn("/srv/", serialized)
        self.assertNotIn("confirmationToken", serialized)
        self.assertNotIn("bearer", lowered)
        self.assertNotIn("api key", lowered)
        self.assertNotIn("secret", lowered)
        self.assertNotIn("internal model failure", lowered)

    def test_report_sanitizes_confirmation_and_input_digest_basenames(self) -> None:
        sensitive_names = (
            "confirmationDigest-invoice.xlsx",
            "confirmation_digest-reference.xls",
            "inputDigest-packing.pdf",
            "input_digest-template.xlsm",
        )
        result = EvaluationSampleResult(
            file_basenames=sensitive_names,
            expected_outcome="needs_input",
            actual_outcome="needs_input",
            expected_tool=None,
            actual_tool=None,
            classification_duration_ms=1,
            model_duration_ms=1,
            execution_tool_call_count=0,
        )

        serialized = json.dumps(
            build_report((result,), cold_start_timings_ms=(1,)).model_dump(mode="json"),
            ensure_ascii=False,
        )

        for sensitive_name in sensitive_names:
            self.assertNotIn(sensitive_name, serialized)
        self.assertEqual(
            ["attachment.xlsx", "attachment.xls", "attachment.pdf", "attachment.xlsm"],
            json.loads(serialized)["file_basenames"],
        )


class TosAgentEvaluatorManifestTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        self.invoice = self.root / "invoice.xlsx"
        self.reference = self.root / "reference.xls"
        self.invoice.write_bytes(b"invoice")
        self.reference.write_bytes(b"reference")

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def _write_manifest(self, scenarios: list[dict[str, object]]) -> Path:
        manifest = self.root / "manifest.json"
        manifest.write_text(json.dumps(scenarios, ensure_ascii=False), encoding="utf-8")
        return manifest

    def _valid_scenario(self) -> dict[str, object]:
        return {
            "name": "valid-scenario",
            "goal": "核对发票",
            "file_paths": [self.invoice.name, self.reference.name],
            "expected_outcome": "awaiting_confirmation",
            "expected_tool": "execute_jessca_invoice_check",
        }

    def test_manifest_resolves_relative_files_and_preserves_explicit_schema(self) -> None:
        scenarios = load_scenario_manifest(self._write_manifest([self._valid_scenario()]))

        self.assertEqual(1, len(scenarios))
        self.assertEqual("valid-scenario", scenarios[0].name)
        self.assertEqual((self.invoice.resolve(), self.reference.resolve()), scenarios[0].file_paths)
        self.assertEqual("awaiting_confirmation", scenarios[0].expected_outcome)
        self.assertEqual("execute_jessca_invoice_check", scenarios[0].expected_tool)

    def test_manifest_rejects_schema_bounds_and_inconsistent_expected_tool(self) -> None:
        invalid_scenarios = (
            {**self._valid_scenario(), "name": ""},
            {**self._valid_scenario(), "name": "x" * 101},
            {**self._valid_scenario(), "goal": "x" * 2_001},
            {**self._valid_scenario(), "file_paths": []},
            {
                **self._valid_scenario(),
                "expected_outcome": "needs_input",
                "expected_tool": "execute_jessca_invoice_check",
            },
            {**self._valid_scenario(), "expected_tool": None},
            {**self._valid_scenario(), "unexpected": True},
        )

        for invalid in invalid_scenarios:
            with self.subTest(invalid=tuple(invalid)):
                with self.assertRaises((EvaluationError, ValidationError)):
                    load_scenario_manifest(self._write_manifest([invalid]))

    def test_manifest_rejects_illegal_extension_directory_missing_and_duplicate_files(self) -> None:
        text_file = self.root / "private.txt"
        text_file.write_text("private", encoding="utf-8")
        invalid_paths = (
            [text_file.name],
            [self.root.name],
            ["missing.xlsx"],
            [self.invoice.name, str(self.invoice.resolve())],
        )

        for file_paths in invalid_paths:
            scenario = {**self._valid_scenario(), "file_paths": file_paths}
            with self.subTest(file_paths=file_paths):
                with self.assertRaises(EvaluationError):
                    load_scenario_manifest(self._write_manifest([scenario]))

    def test_manifest_rejects_more_than_twenty_files_or_one_hundred_scenarios(self) -> None:
        files: list[str] = []
        for index in range(21):
            path = self.root / f"file-{index}.pdf"
            path.write_bytes(b"pdf")
            files.append(path.name)

        too_many_files = {**self._valid_scenario(), "file_paths": files}
        with self.assertRaises(EvaluationError):
            load_scenario_manifest(self._write_manifest([too_many_files]))

        valid = self._valid_scenario()
        with self.assertRaises(EvaluationError):
            load_scenario_manifest(self._write_manifest([valid] * 101))

    def test_scenario_rejects_service_single_file_and_total_byte_limits(self) -> None:
        oversized = self.root / "oversized.xlsx"
        with oversized.open("wb") as output:
            output.truncate(20 * 1024 * 1024 + 1)

        with self.assertRaises(EvaluationError):
            EvaluationScenario(
                name="oversized",
                goal="核对发票",
                file_paths=(oversized,),
                expected_outcome="needs_input",
            )

        total_files: list[Path] = []
        for index in range(6):
            path = self.root / f"total-{index}.pdf"
            with path.open("wb") as output:
                output.truncate(18 * 1024 * 1024)
            total_files.append(path)
        with self.assertRaises(EvaluationError):
            EvaluationScenario(
                name="total-oversized",
                goal="核对发票",
                file_paths=tuple(total_files),
                expected_outcome="needs_input",
            )

    def test_manifest_rejects_symlink_or_reparse_file_when_platform_allows_creation(self) -> None:
        link = self.root / "linked.xlsx"
        try:
            link.symlink_to(self.invoice)
        except (NotImplementedError, OSError):
            self.skipTest("当前平台未授权创建 symlink/reparse 测试夹具。")

        scenario = {**self._valid_scenario(), "file_paths": [link.name]}
        with self.assertRaises(EvaluationError):
            load_scenario_manifest(self._write_manifest([scenario]))

    def test_manifest_rejects_non_json_and_oversized_json_without_leaking_parser_details(self) -> None:
        manifest = self.root / "manifest.json"
        manifest.write_text("{private-invalid-json", encoding="utf-8")
        with self.assertRaisesRegex(EvaluationError, "场景清单无效") as captured:
            load_scenario_manifest(manifest)
        self.assertNotIn("private-invalid-json", str(captured.exception))

        manifest.write_bytes(b"[" + b" " * 1_048_576 + b"]")
        with self.assertRaisesRegex(EvaluationError, "场景清单无效"):
            load_scenario_manifest(manifest)


class TosAgentEvaluatorOutputTests(unittest.TestCase):
    def test_output_rejects_repository_source_and_allows_git_ignored_runtime_path(self) -> None:
        ordinary = REPOSITORY_ROOT / "docs" / "agent-evaluation.json"
        ignored = BACKEND_ROOT / "data" / "tos-agent" / "evaluations" / "report.json"

        with self.assertRaises(EvaluationError):
            validate_output_destination(ordinary, repository_root=REPOSITORY_ROOT)
        self.assertEqual(
            ignored.resolve(),
            validate_output_destination(ignored, repository_root=REPOSITORY_ROOT),
        )

    def test_output_containment_does_not_use_string_prefix(self) -> None:
        prefix_sibling = REPOSITORY_ROOT.parent / f"{REPOSITORY_ROOT.name}-private" / "report.json"

        validated = validate_output_destination(
            prefix_sibling,
            repository_root=REPOSITORY_ROOT,
        )

        self.assertEqual(prefix_sibling.resolve(), validated)
        self.assertFalse(validated.is_relative_to(REPOSITORY_ROOT.resolve()))

    def test_output_rejects_symlink_parent_when_platform_allows_creation(self) -> None:
        with TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            real = root / "real"
            real.mkdir()
            link = root / "link"
            try:
                link.symlink_to(real, target_is_directory=True)
            except (NotImplementedError, OSError):
                self.skipTest("当前平台未授权创建 symlink/reparse 测试夹具。")

            with self.assertRaises(EvaluationError):
                validate_output_destination(
                    link / "report.json",
                    repository_root=REPOSITORY_ROOT,
                )

    def test_atomic_writer_creates_valid_external_json_without_temporary_residue(self) -> None:
        result = EvaluationSampleResult(
            file_basenames=("invoice.xlsx",),
            expected_outcome="needs_input",
            actual_outcome="needs_input",
            expected_tool=None,
            actual_tool=None,
            classification_duration_ms=1,
            model_duration_ms=2,
            execution_tool_call_count=0,
        )
        report = build_report((result,), cold_start_timings_ms=(3,))
        with TemporaryDirectory() as temp_dir:
            destination = Path(temp_dir) / "nested" / "report.json"

            write_report_atomic(report, destination, repository_root=REPOSITORY_ROOT)

            payload = json.loads(destination.read_text(encoding="utf-8"))
            self.assertEqual(1, payload["needs_input_count"])
            self.assertEqual(["invoice.xlsx"], payload["file_basenames"])
            self.assertEqual(["report.json"], [item.name for item in destination.parent.iterdir()])

    def test_atomic_writer_closes_raw_descriptor_when_fdopen_fails(self) -> None:
        result = EvaluationSampleResult(
            file_basenames=("invoice.xlsx",),
            expected_outcome="needs_input",
            actual_outcome="needs_input",
            expected_tool=None,
            actual_tool=None,
            classification_duration_ms=1,
            model_duration_ms=2,
            execution_tool_call_count=0,
        )
        report = build_report((result,), cold_start_timings_ms=(3,))
        real_mkstemp = __import__("tempfile").mkstemp
        created: dict[str, object] = {}

        def record_mkstemp(*args: object, **kwargs: object) -> tuple[int, str]:
            descriptor, path = real_mkstemp(*args, **kwargs)
            created.update(descriptor=descriptor, path=Path(path))
            return descriptor, path

        with TemporaryDirectory() as temp_dir:
            destination = Path(temp_dir) / "report.json"
            try:
                with (
                    patch(
                        "scripts.evaluate_tos_agent.tempfile.mkstemp",
                        side_effect=record_mkstemp,
                    ),
                    patch(
                        "scripts.evaluate_tos_agent.os.fdopen",
                        side_effect=OSError("injected fdopen failure"),
                    ),
                    self.assertRaisesRegex(EvaluationError, "评估输出写入失败"),
                ):
                    write_report_atomic(
                        report,
                        destination,
                        repository_root=REPOSITORY_ROOT,
                    )

                descriptor = int(created["descriptor"])
                temporary_path = Path(created["path"])
                with self.assertRaises(OSError):
                    os.fstat(descriptor)
                self.assertFalse(temporary_path.exists())
                self.assertFalse(destination.exists())
            finally:
                descriptor = created.get("descriptor")
                if isinstance(descriptor, int):
                    try:
                        os.close(descriptor)
                    except OSError:
                        pass
                temporary_path = created.get("path")
                if isinstance(temporary_path, Path):
                    temporary_path.unlink(missing_ok=True)


class TosAgentEvaluatorRunnerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        self.invoice = self.root / "invoice.xlsx"
        self.reference = self.root / "reference.xls"
        self.invoice.write_bytes(b"invoice")
        self.reference.write_bytes(b"reference")
        self.config = TosAgentConfig(
            enabled=True,
            base_url="http://127.0.0.1:11434",
            model_name="private-model",
            timeout_seconds=1,
            keep_alive="1m",
            data_dir=self.root / "data",
        )

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def _scenario(self, *, needs_input: bool) -> EvaluationScenario:
        return EvaluationScenario(
            name="needs" if needs_input else "tool",
            goal="need-more-input" if needs_input else "ready",
            file_paths=(self.invoice, self.reference),
            expected_outcome="needs_input" if needs_input else "awaiting_confirmation",
            expected_tool=None if needs_input else "execute_jessca_invoice_check",
        )

    def test_runner_excludes_each_scenario_warmup_and_never_confirms_or_executes(self) -> None:
        service = _FakeAgentService()
        classification_calls: list[tuple[Path, ...]] = []

        report = evaluate_scenarios(
            (self._scenario(needs_input=False), self._scenario(needs_input=True)),
            runs=2,
            config=self.config,
            service_factory=lambda config: service,
            classifier=lambda paths: classification_calls.append(tuple(paths)),
        )

        self.assertEqual(6, service.process_count)
        self.assertEqual(6, len(classification_calls))
        self.assertEqual(4, report.total_runs)
        self.assertEqual(2, report.correct_tool_selection)
        self.assertEqual(2, report.needs_input_count)
        self.assertEqual(2, len(report.cold_start_timings_ms))
        self.assertEqual(0, service.confirm_count)
        self.assertEqual(0, service.execution_count)
        self.assertTrue(service.closed)
        self.assertTrue(service.upload_files)
        self.assertTrue(all(upload.closed for upload in service.upload_files))
        self.assertFalse(
            any(thread.name.startswith("tos-agent-evaluator-") for thread in threading.enumerate())
        )

    def test_runner_closes_worker_files_and_service_on_analysis_exception(self) -> None:
        service = _FakeAgentService(process_error=RuntimeError("internal model failure"))

        with self.assertRaisesRegex(EvaluationError, "评估运行失败") as captured:
            evaluate_scenarios(
                (self._scenario(needs_input=False),),
                runs=1,
                config=self.config,
                service_factory=lambda config: service,
                classifier=lambda paths: None,
            )

        self.assertNotIn("internal model failure", str(captured.exception))
        self.assertTrue(service.closed)
        self.assertTrue(service.upload_files)
        self.assertTrue(all(upload.closed for upload in service.upload_files))
        self.assertFalse(
            any(thread.name.startswith("tos-agent-evaluator-") for thread in threading.enumerate())
        )
        self.assertEqual(0, service.confirm_count)
        self.assertEqual(0, service.execution_count)

    def test_runner_progress_sanitizes_confirmation_and_input_digest_scenario_name(self) -> None:
        for sensitive_name in ("confirmationDigest-private", "input_digest-private"):
            service = _FakeAgentService()
            progress_messages: list[str] = []
            scenario = self._scenario(needs_input=True).model_copy(
                update={"name": sensitive_name}
            )

            evaluate_scenarios(
                (scenario,),
                runs=1,
                config=self.config,
                service_factory=lambda config: service,
                classifier=lambda paths: None,
                progress=progress_messages.append,
            )

            serialized_progress = "\n".join(progress_messages)
            self.assertNotIn(sensitive_name, serialized_progress)
            self.assertIn("场景-1", serialized_progress)

    def test_runner_revalidates_replaced_oversized_file_before_classifier_or_service(self) -> None:
        scenario = self._scenario(needs_input=True)
        self.invoice.unlink()
        self.invoice.write_bytes(b"x" * 10)
        service = _FakeAgentService()
        classification_calls: list[tuple[Path, ...]] = []

        with (
            patch("scripts.evaluate_tos_agent.MAX_FILE_SIZE_BYTES", 9),
            self.assertRaises(EvaluationError),
        ):
            evaluate_scenarios(
                (scenario,),
                runs=1,
                config=self.config,
                service_factory=lambda config: service,
                classifier=lambda paths: classification_calls.append(tuple(paths)),
            )

        self.assertEqual([], classification_calls)
        self.assertEqual(0, service.process_count)
        self.assertEqual([], service.upload_files)
        self.assertTrue(service.closed)

    def test_runner_revalidates_file_growth_after_classifier_before_service_upload(self) -> None:
        scenario = self._scenario(needs_input=True)
        service = _FakeAgentService()
        classification_calls = 0

        def grow_after_classification(paths: tuple[Path, ...]) -> None:
            nonlocal classification_calls
            classification_calls += 1
            paths[0].write_bytes(b"x" * 10)

        with (
            patch("scripts.evaluate_tos_agent.MAX_FILE_SIZE_BYTES", 9),
            self.assertRaises(EvaluationError),
        ):
            evaluate_scenarios(
                (scenario,),
                runs=1,
                config=self.config,
                service_factory=lambda config: service,
                classifier=grow_after_classification,
            )

        self.assertEqual(1, classification_calls)
        self.assertEqual(0, service.process_count)
        self.assertEqual([], service.upload_files)
        self.assertTrue(service.closed)

    def test_runner_rejects_same_size_atomic_replacement_during_classifier(self) -> None:
        scenario = self._scenario(needs_input=True)
        service = _FakeAgentService()
        classification_calls = 0

        def replace_during_classification(paths: tuple[Path, ...]) -> None:
            nonlocal classification_calls
            classification_calls += 1
            replacement = self.root / "replacement.xlsx"
            replacement.write_bytes(b"changed")
            os.replace(replacement, paths[0])

        with self.assertRaises(EvaluationError):
            evaluate_scenarios(
                (scenario,),
                runs=1,
                config=self.config,
                service_factory=lambda config: service,
                classifier=replace_during_classification,
            )

        self.assertEqual(1, classification_calls)
        self.assertEqual(0, service.process_count)
        self.assertEqual([], service.upload_files)
        self.assertTrue(service.closed)

    def test_runner_fstats_upload_handle_against_initial_snapshot(self) -> None:
        scenario = self._scenario(needs_input=True)
        service = _FakeAgentService()
        replacement = self.root / "replacement.xlsx"
        replacement.write_bytes(b"changed")
        real_path_open = Path.open
        replacement_done = False

        def replace_before_upload_open(
            path: Path,
            *args: object,
            **kwargs: object,
        ) -> object:
            nonlocal replacement_done
            if path == self.invoice and not replacement_done:
                os.replace(replacement, self.invoice)
                replacement_done = True
            return real_path_open(path, *args, **kwargs)

        with (
            patch.object(Path, "open", new=replace_before_upload_open),
            self.assertRaises(EvaluationError),
        ):
            evaluate_scenarios(
                (scenario,),
                runs=1,
                config=self.config,
                service_factory=lambda config: service,
                classifier=lambda paths: None,
            )

        self.assertTrue(replacement_done)
        self.assertEqual(0, service.process_count)
        self.assertEqual([], service.upload_files)
        self.assertTrue(service.closed)

    def test_runner_does_not_leave_worker_alive_when_thread_join_is_interrupted(self) -> None:
        started = threading.Event()
        release = threading.Event()

        class InterruptSensitiveService(_FakeAgentService):
            def __init__(self) -> None:
                super().__init__()
                self.process_thread: threading.Thread | None = None
                self.worker_alive_when_closed: bool | None = None

            def process_run(self, run_id: str) -> None:
                del run_id
                self.process_count += 1
                self.process_thread = threading.current_thread()
                if self.process_thread is not threading.main_thread():
                    started.set()
                    release.wait(timeout=5)

            def close(self) -> None:
                self.worker_alive_when_closed = any(
                    worker.name.startswith("tos-agent-evaluator-") and worker.is_alive()
                    for worker in threading.enumerate()
                )
                super().close()

        service = InterruptSensitiveService()
        captured_error: EvaluationError | None = None

        def interrupt_join(worker: threading.Thread, timeout: float | None = None) -> None:
            del worker, timeout
            self.assertTrue(started.wait(timeout=2))
            raise KeyboardInterrupt

        try:
            with patch.object(threading.Thread, "join", new=interrupt_join):
                try:
                    evaluate_scenarios(
                        (self._scenario(needs_input=True),),
                        runs=1,
                        config=self.config,
                        service_factory=lambda config: service,
                        classifier=lambda paths: None,
                    )
                except EvaluationError as error:
                    captured_error = error
            workers = tuple(
                worker
                for worker in threading.enumerate()
                if worker.name.startswith("tos-agent-evaluator-")
            )
            workers_alive_before_release = any(worker.is_alive() for worker in workers)
        finally:
            release.set()
            for worker in tuple(threading.enumerate()):
                if worker.name.startswith("tos-agent-evaluator-"):
                    worker.join(timeout=5)

        self.assertIsNone(captured_error)
        self.assertFalse(workers_alive_before_release)
        self.assertIs(service.process_thread, threading.main_thread())
        self.assertFalse(service.worker_alive_when_closed)
        self.assertTrue(service.closed)
        self.assertTrue(all(upload.closed for upload in service.upload_files))


class TosAgentEvaluatorCliTests(unittest.TestCase):
    def test_direct_script_entrypoint_imports_backend_modules(self) -> None:
        completed = subprocess.run(
            [sys.executable, "scripts/evaluate_tos_agent.py", "--help"],
            cwd=BACKEND_ROOT,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            check=False,
            timeout=30,
        )

        self.assertEqual(0, completed.returncode, completed.stderr)
        self.assertIn("--scenario-manifest", completed.stdout)
        self.assertNotIn("Traceback", completed.stderr)

    def test_cli_argument_error_is_fixed_and_does_not_echo_sensitive_values(self) -> None:
        stderr = io.StringIO()
        with redirect_stderr(stderr):
            exit_code = main(
                [
                    "--scenario-manifest",
                    r"C:\private\Bearer-secret.json",
                    "--runs",
                    "not-a-number",
                    "--output",
                    "/private/report.json",
                ]
            )

        message = stderr.getvalue()
        self.assertEqual(2, exit_code)
        self.assertIn("参数无效", message)
        self.assertNotIn("C:\\", message)
        self.assertNotIn("/private/", message)
        self.assertNotIn("Bearer", message)
        self.assertNotIn("secret", message.lower())

    def test_cli_disabled_flag_fails_before_private_paths_or_model_config_can_leak(self) -> None:
        stdout = io.StringIO()
        stderr = io.StringIO()
        with redirect_stdout(stdout), redirect_stderr(stderr):
            exit_code = main(
                [
                    "--scenario-manifest",
                    r"C:\private\scenario.json",
                    "--runs",
                    "20",
                    "--output",
                    "/private/report.json",
                ],
                environ={
                    "TOS_AGENT_ENABLED": "false",
                    "TOS_AGENT_BASE_URL": "https://private.invalid/Bearer-secret",
                    "TOS_AGENT_MODEL": "private-secret-model",
                },
            )

        message = stdout.getvalue() + stderr.getvalue()
        self.assertEqual(2, exit_code)
        self.assertIn("功能未启用", message)
        self.assertNotIn("C:\\", message)
        self.assertNotIn("/private/", message)
        self.assertNotIn("private.invalid", message)
        self.assertNotIn("secret", message.lower())

    def test_cli_rejects_runs_outside_fixed_bounds_without_path_disclosure(self) -> None:
        for runs in ("0", "101"):
            stderr = io.StringIO()
            with self.subTest(runs=runs), redirect_stderr(stderr):
                exit_code = main(
                    [
                        "--scenario-manifest",
                        "/private/scenario.json",
                        "--runs",
                        runs,
                        "--output",
                        "/private/report.json",
                    ]
                )
            self.assertEqual(2, exit_code)
            self.assertIn("参数无效", stderr.getvalue())
            self.assertNotIn("/private/", stderr.getvalue())


if __name__ == "__main__":
    unittest.main()

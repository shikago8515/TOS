from __future__ import annotations

import io
import json
import os
import tempfile
import threading
import unittest
from collections.abc import Callable, Mapping, Sequence
from contextlib import ExitStack
from pathlib import Path
from typing import cast
from unittest.mock import Mock, patch

from fastapi import UploadFile
from openpyxl import Workbook
from pydantic import ValidationError

from modules.tos_agent import service as service_module
from modules.tos_agent.config import TosAgentConfig
from modules.tos_agent.model_gateway import MODEL_UNAVAILABLE_MESSAGE, ModelUnavailableError
from modules.tos_agent.orchestrator import (
    AgentContext,
    AskUserAction,
    OrchestratorOutcome,
    ProposePlanAction,
    ReadOnlyToolTrace,
    RespondAction,
)
from modules.tos_agent.service import (
    AgentConflictError,
    AgentDisabledError,
    ConfirmRunRequest,
    PublicAgentEvent,
    TosAgentService,
    UnsafeArtifactError,
    UnsafeUploadError,
    build_tos_agent_service,
)
from modules.tos_agent.store import (
    InvalidConfirmationTokenError,
    InvalidStateTransitionError,
    StalePlanError,
    TosAgentStore,
)
from modules.tos_agent.tool_registry import (
    ToolArtifact,
    ToolContext,
    ToolObservation,
    build_registry,
)


class _ScriptedOrchestrator:
    def __init__(
        self,
        outcomes: Sequence[
            OrchestratorOutcome
            | Exception
            | Callable[[AgentContext], OrchestratorOutcome]
        ],
    ) -> None:
        self._outcomes = list(outcomes)
        self.contexts: list[AgentContext] = []
        self.call_count = 0

    def run(
        self,
        context: AgentContext,
        emit: Callable[[dict[str, object]], None],
    ) -> OrchestratorOutcome:
        self.call_count += 1
        self.contexts.append(context)
        emit({"stage": "model_call_started", "turn": 1})
        if not self._outcomes:
            raise AssertionError("Orchestrator 脚本已耗尽。")
        outcome = self._outcomes.pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        if callable(outcome):
            return outcome(context)
        return outcome


class _ExplodingStream(io.BytesIO):
    def read(self, size: int = -1) -> bytes:
        del size
        raise OSError("private upload read failure")


class TosAgentServiceTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary_directory.cleanup)
        self.root = Path(self.temporary_directory.name)
        self.config = TosAgentConfig(
            enabled=True,
            base_url="http://127.0.0.1:11434",
            model_name="test-model",
            timeout_seconds=2,
            keep_alive="1m",
            data_dir=self.root / "tos-agent",
        )
        self.execution_calls = 0
        self.execution_arguments: list[Mapping[str, object]] = []
        self.execution_handler: Callable[[ToolContext, object], object] = self._successful_execution
        self.store: TosAgentStore
        self.orchestrator: _ScriptedOrchestrator
        self.service: TosAgentService

    def _make_service(
        self,
        outcomes: Sequence[
            OrchestratorOutcome
            | Exception
            | Callable[[AgentContext], OrchestratorOutcome]
        ],
        *,
        close_callback: Callable[[], None] | None = None,
        store: TosAgentStore | None = None,
    ) -> TosAgentService:
        self.store = store or TosAgentStore(self.config.data_dir / "agent.sqlite3")
        self.orchestrator = _ScriptedOrchestrator(outcomes)

        def execution_handler(context: ToolContext, arguments: object) -> object:
            return self.execution_handler(context, arguments)

        registry = build_registry(
            handlers={"execute_jessca_invoice_check": execution_handler},
        )
        self.service = TosAgentService(
            self.config,
            store=self.store,
            orchestrator=self.orchestrator,
            registry=registry,
            close_callback=close_callback,
        )
        self.addCleanup(self.service.close)
        return self.service

    @staticmethod
    def _needs_input(message: str = "请补充缺失材料。") -> OrchestratorOutcome:
        action = AskUserAction(action="ask_user", message=message, options=("补充文件",))
        return OrchestratorOutcome(
            status="needs_input",
            action=action,
            message=message,
        )

    @staticmethod
    def _responded(message: str = "当前信息已整理完成。") -> OrchestratorOutcome:
        action = RespondAction(action="respond", message=message)
        return OrchestratorOutcome(
            status="responded",
            action=action,
            message=message,
        )

    @staticmethod
    def _plan(context: AgentContext) -> OrchestratorOutcome:
        invoice_id = next(
            item.attachment_id for item in context.attachments if item.document_type == "invoice"
        )
        reference_id = next(
            item.attachment_id for item in context.attachments if item.document_type == "reference"
        )
        action = ProposePlanAction(
            action="propose_plan",
            tool_name="execute_jessca_invoice_check",
            arguments={
                "invoice_attachment_ids": [invoice_id],
                "reference_attachment_id": reference_id,
                "tc_invoice_attachment_ids": [],
            },
            summary="材料齐全，等待确认执行。",
            steps=("核对发票与参考表",),
            expected_artifacts=("jessca-result.xlsx",),
            warnings=(),
        )
        return OrchestratorOutcome(
            status="awaiting_confirmation",
            action=action,
            message=action.summary,
            plan=action,
        )

    @staticmethod
    def _upload(name: str, content: bytes) -> UploadFile:
        return UploadFile(filename=name, file=io.BytesIO(content))

    @staticmethod
    def _excel_bytes(headers: Sequence[str]) -> bytes:
        workbook = Workbook()
        worksheet = workbook.active
        worksheet.append(list(headers))
        stream = io.BytesIO()
        workbook.save(stream)
        workbook.close()
        return stream.getvalue()

    def _valid_uploads(self) -> tuple[UploadFile, UploadFile]:
        return (
            self._upload(
                "invoice.xlsx",
                self._excel_bytes(("Invoice No", "Invoice Date", "Amount")),
            ),
            self._upload(
                "reference.xlsx",
                self._excel_bytes(("Article No", "Style No", "Price")),
            ),
        )

    def _submit_valid(self, content: str = "核对这批发票") -> tuple[str, str]:
        thread = self.service.create_thread()
        accepted = self.service.submit_message(thread.thread_id, content, self._valid_uploads())
        return thread.thread_id, accepted.run_id

    def _prepare_plan(self) -> tuple[str, str]:
        thread_id, run_id = self._submit_valid()
        self.service.process_run(run_id)
        self.assertEqual("awaiting_confirmation", self.service.get_run(run_id).status)
        return thread_id, run_id

    def _confirm(self, run_id: str) -> None:
        challenge = self.service.issue_confirmation_challenge(run_id)
        self.service.confirm_run(
            run_id,
            ConfirmRunRequest(
                plan_version=challenge.plan_version,
                confirmation_token=challenge.confirmation_token,
            ),
        )

    def _successful_execution(self, context: ToolContext, arguments: object) -> ToolObservation:
        self.execution_calls += 1
        dumped_arguments = cast(object, arguments).model_dump(mode="json")  # type: ignore[attr-defined]
        self.execution_arguments.append(cast(Mapping[str, object], dumped_arguments))
        output_path = context.output_dir / "jessca-result.xlsx"
        output_path.write_bytes(b"controlled-result")
        return ToolObservation(
            tool_name="execute_jessca_invoice_check",
            summary="Jessca 发票核对已完成。",
            details={"artifact_count": 1},
            artifacts=(
                ToolArtifact(
                    safe_name=output_path.name,
                    extension=".xlsx",
                    size_bytes=output_path.stat().st_size,
                ),
            ),
        )

    def test_disabled_builder_does_not_create_resources_and_business_methods_fail(self) -> None:
        disabled_root = self.root / "disabled-agent"
        config = TosAgentConfig(
            enabled=False,
            base_url="http://127.0.0.1:11434",
            model_name="test-model",
            timeout_seconds=2,
            keep_alive="1m",
            data_dir=disabled_root,
        )

        with (
            patch("modules.tos_agent.service.TosAgentStore") as store_type,
            patch("modules.tos_agent.service.build_model_gateway") as gateway_factory,
            patch("modules.tos_agent.service.JesscaModule") as module_type,
        ):
            service = build_tos_agent_service(config)

        self.assertFalse(disabled_root.exists())
        store_type.assert_not_called()
        gateway_factory.assert_not_called()
        module_type.assert_not_called()
        business_calls = (
            lambda: service.create_thread(),
            lambda: service.list_threads(),
            lambda: service.get_thread("0" * 32),
            lambda: service.get_run("0" * 32),
            lambda: service.list_events("0" * 32, 0),
            lambda: service.recover_interrupted_runs(),
        )
        for business_call in business_calls:
            with self.subTest(call=business_call):
                with self.assertRaisesRegex(AgentDisabledError, "AI 助手当前未启用"):
                    business_call()
        service.close()
        service.close()

    def test_acceptance_and_public_dumps_use_camel_case_without_internal_fields(self) -> None:
        self._make_service((self._needs_input(),))
        uploads = self._valid_uploads()
        thread = self.service.create_thread("安全会话")
        accepted = self.service.submit_message(thread.thread_id, "核对发票", uploads)

        self.assertEqual("collecting", accepted.status)
        self.assertEqual(
            {"messageId", "runId", "status"},
            set(accepted.model_dump(by_alias=True)),
        )
        self.assertTrue(all(not upload.file.closed for upload in uploads))

        public_thread = self.service.get_thread(thread.thread_id)
        public_dump = public_thread.model_dump(by_alias=True, mode="json")
        serialized = json.dumps(public_dump, ensure_ascii=False)
        self.assertIn("attachmentIds", serialized)
        for forbidden in (
            "stored_path",
            "storedPath",
            "confirmation_token_digest",
            "confirmationTokenDigest",
            str(self.root),
            self.config.base_url,
            "raw model reply",
        ):
            self.assertNotIn(forbidden, serialized)

    def test_list_threads_returns_frozen_safe_camel_case_summaries(self) -> None:
        self._make_service((self._needs_input(),))
        empty_thread = self.service.create_thread("无任务")
        active_thread = self.service.create_thread()
        self.service.submit_message(active_thread.thread_id, "核对发票", ())

        summaries = self.service.list_threads(limit=25)
        dumped = tuple(
            summary.model_dump(mode="json", by_alias=True)
            for summary in summaries
        )

        self.assertEqual((active_thread.thread_id, empty_thread.thread_id), tuple(
            item["threadId"] for item in dumped
        ))
        self.assertEqual("核对发票", dumped[0]["title"])
        self.assertEqual("collecting", dumped[0]["latestRunStatus"])
        self.assertIsNone(dumped[1]["latestRunStatus"])
        self.assertEqual(
            {"threadId", "title", "updatedAt", "latestRunStatus"},
            set(dumped[0]),
        )
        serialized = json.dumps(dumped, ensure_ascii=False)
        for forbidden in (
            "messages",
            "attachments",
            "runs",
            "storedPath",
            "confirmationToken",
            "confirmationDigest",
        ):
            self.assertNotIn(forbidden, serialized)
        with self.assertRaises(ValidationError):
            type(summaries[0]).model_validate({**dumped[0], "extra": True})
        with self.assertRaises(ValidationError):
            summaries[0].title = "被篡改"

    def test_public_dtos_are_strict_deeply_frozen_and_serialize_stably(self) -> None:
        with self.assertRaises(ValidationError):
            ConfirmRunRequest.model_validate(
                {"planVersion": "1", "confirmationToken": "token"}
            )

        event = PublicAgentEvent(
            event_id=1,
            thread_id="thread",
            run_id=None,
            event_type="test",
            payload={"outer": {"items": [{"value": 1}]}},
            created_at="2026-08-14T00:00:00+00:00",
        )
        outer = cast(Mapping[str, object], event.payload["outer"])
        items = cast(tuple[object, ...], outer["items"])
        nested = cast(Mapping[str, object], items[0])

        with self.assertRaises(TypeError):
            event.payload["new"] = "value"  # type: ignore[index]
        with self.assertRaises(TypeError):
            outer["new"] = "value"  # type: ignore[index]
        with self.assertRaises(TypeError):
            nested["value"] = 2  # type: ignore[index]
        with self.assertRaises(AttributeError):
            items.append("value")  # type: ignore[attr-defined]
        with self.assertRaises((AttributeError, TypeError)):
            setattr(outer, "_items", ())

        first_dump = event.model_dump(mode="json")
        second_dump = event.model_dump(mode="json")
        self.assertEqual(first_dump, second_dump)
        self.assertEqual(
            {"eventId", "threadId", "runId", "eventType", "payload", "createdAt"},
            set(first_dump),
        )
        self.assertEqual(
            {"outer": {"items": [{"value": 1}]}},
            first_dump["payload"],
        )

    def test_non_size_upload_validation_stays_generic_and_rolls_back(self) -> None:
        self._make_service((self._needs_input(),))
        thread = self.service.create_thread()
        upload_too_large_error = getattr(service_module, "UploadTooLargeError", None)
        self.assertIsNotNone(upload_too_large_error)
        invalid_upload_groups = (
            (self._upload("../invoice.xlsx", b"x"),),
            (self._upload(r"folder\invoice.xlsx", b"x"),),
            (self._upload("CON.xlsx", b"x"),),
            (self._upload("invoice.txt", b"x"),),
            (self._upload("invoice.xlsx", b""),),
            (self._upload("same.xlsx", b"a"), self._upload("same.xlsx", b"b")),
            tuple(self._upload(f"file-{index}.xlsx", b"x") for index in range(21)),
        )

        for uploads in invalid_upload_groups:
            with self.subTest(names=tuple(upload.filename for upload in uploads)):
                with self.assertRaises(UnsafeUploadError) as captured:
                    self.service.submit_message(thread.thread_id, "检查", uploads)
                self.assertNotIsInstance(captured.exception, upload_too_large_error)
                self.assertEqual((), self.store.list_runs(thread.thread_id))
                self.assertEqual((), self.store.list_attachments(thread.thread_id))

        self.assertFalse(any(self.config.data_dir.joinpath("runs").glob(".pending-*")))

    def test_upload_byte_limits_raise_exported_too_large_error(self) -> None:
        upload_too_large_error = getattr(service_module, "UploadTooLargeError", None)
        self.assertIsNotNone(upload_too_large_error)
        self.assertTrue(issubclass(upload_too_large_error, UnsafeUploadError))
        self.assertIn("UploadTooLargeError", service_module.__all__)
        self._make_service((self._needs_input(),))
        thread = self.service.create_thread()

        with patch("modules.tos_agent.service.MAX_FILE_SIZE_BYTES", 4):
            with self.assertRaises(upload_too_large_error):
                self.service.submit_message(
                    thread.thread_id,
                    "检查",
                    (self._upload("large.xlsx", b"12345"),),
                )
        with (
            patch("modules.tos_agent.service.MAX_FILE_SIZE_BYTES", 10),
            patch("modules.tos_agent.service.MAX_SUBMISSION_SIZE_BYTES", 6),
        ):
            with self.assertRaises(upload_too_large_error):
                self.service.submit_message(
                    thread.thread_id,
                    "检查",
                    (
                        self._upload("one.xlsx", b"1234"),
                        self._upload("two.xlsx", b"5678"),
                    ),
                )
        self.assertEqual((), self.store.list_runs(thread.thread_id))
        self.assertEqual((), self.store.list_attachments(thread.thread_id))
        self.assertFalse(any(self.config.data_dir.joinpath("runs").glob(".pending-*")))

    def test_upload_read_and_store_failures_remove_staging_and_new_run_directory(self) -> None:
        self._make_service((self._needs_input(),))
        thread = self.service.create_thread()
        exploding = UploadFile(filename="invoice.xlsx", file=_ExplodingStream(b"x"))

        with self.assertRaises(UnsafeUploadError):
            self.service.submit_message(thread.thread_id, "检查", (exploding,))

        with patch.object(self.store, "create_submission", side_effect=RuntimeError("private db failure")):
            with self.assertRaisesRegex(UnsafeUploadError, "保存附件失败"):
                self.service.submit_message(
                    thread.thread_id,
                    "检查",
                    (self._upload("invoice.xlsx", b"safe"),),
                )

        runs_root = self.config.data_dir / "runs"
        self.assertEqual((), self.store.list_runs(thread.thread_id))
        self.assertEqual((), self.store.list_attachments(thread.thread_id))
        self.assertEqual((), tuple(runs_root.iterdir()))

    def test_analysis_persists_classification_safe_context_and_ordered_read_only_traces(self) -> None:
        succeeded_observation = ToolObservation(
            tool_name="classify_business_files",
            summary="已完成受控分类。",
            details={"classified": 2},
        )
        outcome = self._needs_input("请确认分类结果。")
        outcome = outcome.model_copy(
            update={
                "tool_traces": (
                    ReadOnlyToolTrace(
                        tool_name="classify_business_files",
                        normalized_arguments={"attachment_ids": []},
                        status="succeeded",
                        observation=succeeded_observation,
                    ),
                    ReadOnlyToolTrace(
                        tool_name="inspect_pdf_document_type",
                        normalized_arguments={"attachment_id": "a" * 32},
                        status="failed",
                        error_code="read_only_tool_error",
                    ),
                ),
            },
        )
        self._make_service((outcome,))
        thread_id, run_id = self._submit_valid()

        self.service.process_run(run_id)

        run = self.service.get_run(run_id)
        self.assertEqual("needs_input", run.status)
        attachments = self.store.list_attachments(thread_id)
        self.assertEqual(
            {"invoice.xlsx": "invoice", "reference.xlsx": "reference"},
            {item.original_name: item.document_type for item in attachments},
        )
        calls = self.store.list_tool_calls(run_id)
        self.assertEqual(
            ("classify_business_files", "inspect_pdf_document_type"),
            tuple(item.tool_name for item in calls),
        )
        self.assertEqual(("succeeded", "failed"), tuple(item.status for item in calls))
        agent_context = self.orchestrator.contexts[0]
        serialized_context = json.dumps(
            {
                "thread_id": agent_context.thread_id,
                "run_id": agent_context.run_id,
                "goal": agent_context.goal,
                "messages": [item.model_dump(mode="json") for item in agent_context.messages],
                "attachments": [
                    item.model_dump(mode="json") for item in agent_context.attachments
                ],
            },
            ensure_ascii=False,
        )
        self.assertNotIn(str(self.root), serialized_context)
        self.assertNotIn("stored_path", serialized_context)

    def test_attachment_from_another_run_is_rejected_before_classifier_call(self) -> None:
        self._make_service((self._needs_input(),))
        _, run_id = self._submit_valid()
        run = self.store.get_run(run_id)
        requested_attachment_id = run.attachment_ids[0]
        original_get_attachment = self.store.get_attachment
        original_attachment = original_get_attachment(requested_attachment_id)
        other_run_inputs = self.config.data_dir / "runs" / ("f" * 32) / "inputs"
        other_run_inputs.mkdir(parents=True)
        other_path = other_run_inputs / original_attachment.original_name
        other_path.write_bytes(original_attachment.stored_path.read_bytes())
        foreign_attachment = original_attachment.model_copy(
            update={"stored_path": other_path},
        )

        def get_attachment(attachment_id: str) -> object:
            if attachment_id == requested_attachment_id:
                return foreign_attachment
            return original_get_attachment(attachment_id)

        classifier = Mock(side_effect=AssertionError("classifier must not run"))
        with (
            patch.object(self.store, "get_attachment", side_effect=get_attachment),
            patch("modules.tos_agent.service.classify_attachments", classifier),
        ):
            self.service.process_run(run_id)

        classifier.assert_not_called()
        self.assertEqual("failed", self.service.get_run(run_id).status)

    def test_run_root_inputs_and_outputs_reparse_boundaries_fail_before_classification(self) -> None:
        for boundary_name in ("run_root", "inputs", "outputs"):
            with self.subTest(boundary_name=boundary_name):
                service = self._make_service((self._needs_input(),))
                _, run_id = self._submit_valid()
                classifier = Mock(side_effect=AssertionError("classifier must not run"))

                def is_reparse_boundary(path: Path) -> bool:
                    if boundary_name == "run_root":
                        return path.name == run_id
                    return path.name == boundary_name

                with (
                    patch(
                        "modules.tos_agent.service._is_reparse_boundary",
                        side_effect=is_reparse_boundary,
                        create=True,
                    ),
                    patch("modules.tos_agent.service.classify_attachments", classifier),
                ):
                    service.process_run(run_id)

                classifier.assert_not_called()
                self.assertEqual("failed", service.get_run(run_id).status)

    def test_runs_root_reparse_boundary_is_rejected_during_service_startup(self) -> None:
        store = TosAgentStore(self.config.data_dir / "agent.sqlite3")
        registry = build_registry(
            handlers={"execute_jessca_invoice_check": self.execution_handler},
        )
        with (
            patch(
                "modules.tos_agent.service._is_reparse_boundary",
                side_effect=lambda path: path.name == "runs",
            ),
            self.assertRaises(UnsafeUploadError),
        ):
            TosAgentService(
                self.config,
                store=store,
                orchestrator=_ScriptedOrchestrator((self._needs_input(),)),
                registry=registry,
            )

    def test_run_boundaries_are_revalidated_before_execution_handler(self) -> None:
        for boundary_name in ("run_root", "inputs", "outputs"):
            with self.subTest(boundary_name=boundary_name):
                service = self._make_service((self._plan,))
                thread_id, run_id = self._prepare_plan()
                self._confirm(run_id)
                calls_before = self.execution_calls

                def is_reparse_boundary(path: Path) -> bool:
                    if boundary_name == "run_root":
                        return path.name == run_id
                    return path.name == boundary_name

                with (
                    patch(
                        "modules.tos_agent.service._is_reparse_boundary",
                        side_effect=is_reparse_boundary,
                    ),
                    self.assertLogs("modules.tos_agent.service", level="ERROR"),
                ):
                    service.execute_confirmed_run(run_id)

                self.assertEqual(calls_before, self.execution_calls)
                self.assertEqual("failed", service.get_run(run_id).status)
                self.assertEqual((), self.store.list_tool_calls(run_id))
                self.assertEqual(
                    "业务执行失败，请检查输入后重试。",
                    self.store.list_messages(thread_id)[-1].content,
                )

    def test_responded_outcome_remains_resumable_instead_of_claiming_execution_success(self) -> None:
        self._make_service((self._responded(),))
        _, run_id = self._submit_valid()

        self.service.process_run(run_id)

        run = self.service.get_run(run_id)
        self.assertEqual("needs_input", run.status)
        self.assertEqual((), run.artifacts)
        self.assertEqual("当前信息已整理完成。", self.service.get_thread(run.thread_id).messages[-1].content)

    def test_model_unavailable_is_safely_failed_then_retried_on_same_run_without_reupload(self) -> None:
        private_error = ModelUnavailableError(
            f"private {self.root} {self.config.base_url} raw model reply"
        )
        self._make_service((private_error, self._needs_input("重试完成，请继续。")))
        thread_id, run_id = self._submit_valid()
        original_attachment_ids = self.store.get_run(run_id).attachment_ids

        self.service.process_run(run_id)
        failed = self.service.get_run(run_id)
        self.assertEqual("failed", failed.status)
        self.assertEqual(MODEL_UNAVAILABLE_MESSAGE, self.service.get_thread(thread_id).messages[-1].content)

        accepted = self.service.submit_message(thread_id, "重试刚才的分析", ())
        self.assertEqual(run_id, accepted.run_id)
        self.assertEqual(original_attachment_ids, self.store.get_run(run_id).attachment_ids)
        self.service.process_run(run_id)
        self.assertEqual("needs_input", self.service.get_run(run_id).status)
        public_json = json.dumps(
            self.service.get_thread(thread_id).model_dump(by_alias=True, mode="json"),
            ensure_ascii=False,
        )
        self.assertNotIn(str(self.root), public_json)
        self.assertNotIn(self.config.base_url, public_json)
        self.assertNotIn("raw model reply", public_json)

    def test_plan_binds_current_goal_attachment_hashes_and_strictly_increments_version(self) -> None:
        self._make_service((self._plan, self._plan))
        thread_id, run_id = self._submit_valid()

        self.service.process_run(run_id)

        first = self.store.get_run(run_id)
        self.assertEqual("awaiting_confirmation", first.status)
        self.assertIsNotNone(first.current_plan)
        first_plan = first.current_plan
        assert first_plan is not None
        self.assertEqual(1, first_plan.plan_version)
        self.assertEqual(first.attachment_ids, first_plan.attachment_ids)
        self.assertRegex(first_plan.input_digest, r"^[0-9a-f]{64}$")

        self.service.submit_message(thread_id, "按补充要求重新分析", ())
        self.service.process_run(run_id)
        second = self.store.get_run(run_id)
        self.assertIsNotNone(second.current_plan)
        assert second.current_plan is not None
        self.assertEqual(2, second.current_plan.plan_version)
        self.assertNotEqual(first_plan.input_digest, second.current_plan.input_digest)

    def test_mutable_run_is_reused_terminal_run_creates_new_and_active_run_conflicts(self) -> None:
        self._make_service((self._needs_input(), self._plan))
        thread_id, run_id = self._submit_valid()
        self.service.process_run(run_id)

        resumed = self.service.submit_message(thread_id, "继续分析", ())
        self.assertEqual(run_id, resumed.run_id)
        with self.assertRaises(AgentConflictError):
            self.service.submit_message(thread_id, "不能并行", ())

        self.service.process_run(run_id)
        self._confirm(run_id)
        self.service.execute_confirmed_run(run_id)
        self.assertEqual("succeeded", self.service.get_run(run_id).status)
        new_run = self.service.submit_message(thread_id, "核对另一批文件", self._valid_uploads())
        self.assertNotEqual(run_id, new_run.run_id)

    def test_new_message_invalidates_previous_plan_and_confirmation(self) -> None:
        self._make_service((self._plan,))
        thread_id, run_id = self._prepare_plan()
        planned = self.service.get_run(run_id)
        assert planned.plan is not None
        challenge = self.service.issue_confirmation_challenge(run_id)

        accepted = self.service.submit_message(
            thread_id,
            "参考表换成新文件",
            (
                self._upload(
                    "reference-new.xlsx",
                    self._excel_bytes(("Article No", "Style No", "Price")),
                ),
            ),
        )

        self.assertEqual(run_id, accepted.run_id)
        with self.assertRaises(StalePlanError):
            self.service.confirm_run(
                run_id,
                ConfirmRunRequest(
                    plan_version=planned.plan.plan_version,
                    confirmation_token=challenge.confirmation_token,
                ),
            )

    def test_challenge_reissue_wrong_token_and_concurrent_confirmation_accept_only_once(self) -> None:
        self._make_service((self._plan,))
        _, run_id = self._prepare_plan()
        first = self.service.issue_confirmation_challenge(run_id)
        second = self.service.issue_confirmation_challenge(run_id)

        with self.assertRaises(InvalidConfirmationTokenError):
            self.service.confirm_run(
                run_id,
                ConfirmRunRequest(
                    plan_version=first.plan_version,
                    confirmation_token=first.confirmation_token,
                ),
            )
        with self.assertRaises(InvalidConfirmationTokenError):
            self.service.confirm_run(
                run_id,
                ConfirmRunRequest(
                    plan_version=second.plan_version,
                    confirmation_token="wrong-token",
                ),
            )

        successes: list[object] = []
        failures: list[Exception] = []
        barrier = threading.Barrier(3)

        def confirm() -> None:
            barrier.wait()
            try:
                successes.append(
                    self.service.confirm_run(
                        run_id,
                        ConfirmRunRequest(
                            plan_version=second.plan_version,
                            confirmation_token=second.confirmation_token,
                        ),
                    )
                )
            except Exception as error:
                failures.append(error)

        workers = (threading.Thread(target=confirm), threading.Thread(target=confirm))
        for worker in workers:
            worker.start()
        barrier.wait()
        for worker in workers:
            worker.join(timeout=5)

        self.assertEqual(1, len(successes))
        self.assertEqual(1, len(failures))
        self.assertIsInstance(
            failures[0],
            (InvalidConfirmationTokenError, InvalidStateTransitionError),
        )

    def test_unconfirmed_execution_is_noop_and_confirmed_execution_uses_only_frozen_plan(self) -> None:
        self._make_service((self._plan,))
        thread_id, run_id = self._prepare_plan()
        current_plan = self.store.get_run(run_id).current_plan
        assert current_plan is not None
        frozen_arguments = current_plan.model_dump(mode="json")["normalized_arguments"]

        self.service.execute_confirmed_run(run_id)
        self.assertEqual(0, self.execution_calls)
        self.store.append_message(thread_id, "user", "这条新消息不能改写已冻结参数。")
        self._confirm(run_id)
        self.service.execute_confirmed_run(run_id)

        self.assertEqual(1, self.execution_calls)
        self.assertEqual(frozen_arguments, self.execution_arguments[0])
        self.assertEqual("succeeded", self.service.get_run(run_id).status)

    def test_duplicate_execution_workers_call_handler_once(self) -> None:
        started = threading.Event()
        release = threading.Event()

        def blocking_execution(context: ToolContext, arguments: object) -> object:
            started.set()
            self.assertTrue(release.wait(timeout=5))
            return self._successful_execution(context, arguments)

        self.execution_handler = blocking_execution
        self._make_service((self._plan,))
        _, run_id = self._prepare_plan()
        self._confirm(run_id)
        first_worker = threading.Thread(target=self.service.execute_confirmed_run, args=(run_id,))
        first_worker.start()
        self.assertTrue(started.wait(timeout=5))

        self.service.execute_confirmed_run(run_id)
        release.set()
        first_worker.join(timeout=5)

        self.assertFalse(first_worker.is_alive())
        self.assertEqual(1, self.execution_calls)
        self.assertEqual("succeeded", self.service.get_run(run_id).status)

    def test_run_and_thread_lock_entries_remain_stable_until_close(self) -> None:
        self._make_service((self._needs_input(),))
        run_id = "a" * 32
        thread_id = "b" * 32

        first_run_lock = self.service._acquire_run_lock(run_id)
        assert first_run_lock is not None
        self.service._release_run_lock(run_id, first_run_lock)
        self.assertIs(first_run_lock, self.service._run_locks[run_id])
        second_run_lock = self.service._acquire_run_lock(run_id)
        self.assertIs(first_run_lock, second_run_lock)
        assert second_run_lock is not None
        self.service._release_run_lock(run_id, second_run_lock)

        first_thread_lock = self.service._thread_lock(thread_id)
        self.assertIs(first_thread_lock, self.service._thread_lock(thread_id))
        self.assertEqual(1, len(self.service._run_locks))
        self.assertEqual(1, len(self.service._thread_locks))
        self.service.close()
        self.assertEqual({}, self.service._run_locks)
        self.assertEqual({}, self.service._thread_locks)

    def test_execution_failure_uses_fixed_public_error_and_finishes_audit(self) -> None:
        def failing_execution(context: ToolContext, arguments: object) -> object:
            del context, arguments
            self.execution_calls += 1
            raise RuntimeError(f"private {self.root} {self.config.base_url}")

        self.execution_handler = failing_execution
        self._make_service((self._plan,))
        thread_id, run_id = self._prepare_plan()
        self._confirm(run_id)

        with self.assertLogs("modules.tos_agent.service", level="ERROR") as captured:
            self.service.execute_confirmed_run(run_id)

        self.assertEqual(1, self.execution_calls)
        self.assertEqual("failed", self.service.get_run(run_id).status)
        call = self.store.list_tool_calls(run_id)[-1]
        self.assertEqual("failed", call.status)
        self.assertEqual({"error_code": "execution_failed"}, dict(call.observation or {}))
        public_json = json.dumps(
            self.service.get_thread(thread_id).model_dump(by_alias=True, mode="json"),
            ensure_ascii=False,
        )
        self.assertNotIn(str(self.root), public_json)
        self.assertNotIn(self.config.base_url, public_json)
        log_text = "\n".join(captured.output)
        self.assertIn("error_type=RuntimeError", log_text)
        self.assertNotIn(str(self.root), log_text)
        self.assertNotIn(self.config.base_url, log_text)

    def test_atomic_execution_success_failure_leaves_no_success_or_artifact(self) -> None:
        self._make_service((self._plan,))
        _, run_id = self._prepare_plan()
        self._confirm(run_id)

        with (
            patch.object(
                self.store,
                "complete_execution_success",
                side_effect=RuntimeError("injected atomic commit failure"),
            ),
            self.assertLogs("modules.tos_agent.service", level="ERROR"),
        ):
            self.service.execute_confirmed_run(run_id)

        self.assertEqual("failed", self.service.get_run(run_id).status)
        self.assertEqual((), self.store.list_artifacts(run_id))
        calls = self.store.list_tool_calls(run_id)
        self.assertEqual(1, len(calls))
        self.assertEqual("failed", calls[0].status)
        self.assertFalse(any(call.status == "succeeded" for call in calls))

    def test_execution_failure_store_error_has_no_incremental_fallback(self) -> None:
        for has_pending_tool_call in (True, False):
            with self.subTest(has_pending_tool_call=has_pending_tool_call):
                def failing_execution(context: ToolContext, arguments: object) -> object:
                    del context, arguments
                    raise RuntimeError("private execution failure")

                self.execution_handler = failing_execution
                service = self._make_service((self._plan,))
                thread_id, run_id = self._prepare_plan()
                self._confirm(run_id)
                message_count_before = len(self.store.list_messages(thread_id))

                with ExitStack() as stack:
                    stack.enter_context(
                        patch.object(
                            self.store,
                            "complete_execution_failure",
                            side_effect=RuntimeError("injected atomic failure commit"),
                        )
                    )
                    if not has_pending_tool_call:
                        stack.enter_context(
                            patch(
                                "modules.tos_agent.service._is_reparse_boundary",
                                side_effect=lambda path: path.name == "inputs",
                            )
                        )
                    with self.assertLogs("modules.tos_agent.service", level="ERROR"):
                        service.execute_confirmed_run(run_id)

                self.assertEqual("running", self.store.get_run(run_id).status)
                self.assertEqual(message_count_before, len(self.store.list_messages(thread_id)))
                self.assertEqual((), self.store.list_artifacts(run_id))
                calls = self.store.list_tool_calls(run_id)
                if has_pending_tool_call:
                    self.assertEqual(1, len(calls))
                    self.assertEqual("pending", calls[0].status)
                else:
                    self.assertEqual((), calls)

    def test_missing_or_invalid_execution_artifact_fails_without_success_or_record(self) -> None:
        def missing_artifact(context: ToolContext, arguments: object) -> ToolObservation:
            del context, arguments
            self.execution_calls += 1
            return ToolObservation(
                tool_name="execute_jessca_invoice_check",
                summary="内部声称完成。",
                details={"artifact_count": 1},
                artifacts=(
                    ToolArtifact(
                        safe_name="missing.xlsx",
                        extension=".xlsx",
                        size_bytes=12,
                    ),
                ),
            )

        self.execution_handler = missing_artifact
        self._make_service((self._plan,))
        _, run_id = self._prepare_plan()
        self._confirm(run_id)

        with self.assertLogs("modules.tos_agent.service", level="ERROR"):
            self.service.execute_confirmed_run(run_id)

        self.assertEqual("failed", self.service.get_run(run_id).status)
        self.assertEqual((), self.store.list_artifacts(run_id))

    def test_jessca_execution_requires_exactly_one_artifact(self) -> None:
        def two_artifacts(context: ToolContext, arguments: object) -> ToolObservation:
            del arguments
            artifacts: list[ToolArtifact] = []
            for name in ("first.xlsx", "second.xlsx"):
                path = context.output_dir / name
                path.write_bytes(name.encode("utf-8"))
                artifacts.append(
                    ToolArtifact(
                        safe_name=name,
                        extension=".xlsx",
                        size_bytes=path.stat().st_size,
                    )
                )
            return ToolObservation(
                tool_name="execute_jessca_invoice_check",
                summary="内部声称完成。",
                details={"artifact_count": 2},
                artifacts=tuple(artifacts),
            )

        self.execution_handler = two_artifacts
        self._make_service((self._plan,))
        _, run_id = self._prepare_plan()
        self._confirm(run_id)

        with self.assertLogs("modules.tos_agent.service", level="ERROR"):
            self.service.execute_confirmed_run(run_id)

        self.assertEqual("failed", self.service.get_run(run_id).status)
        self.assertEqual((), self.store.list_artifacts(run_id))
        self.assertFalse(
            any(call.status == "succeeded" for call in self.store.list_tool_calls(run_id))
        )

    def test_jessca_execution_rejects_zero_artifacts(self) -> None:
        def zero_artifacts(context: ToolContext, arguments: object) -> ToolObservation:
            del context, arguments
            return ToolObservation(
                tool_name="execute_jessca_invoice_check",
                summary="内部声称完成。",
                details={"artifact_count": 0},
                artifacts=(),
            )

        self.execution_handler = zero_artifacts
        self._make_service((self._plan,))
        _, run_id = self._prepare_plan()
        self._confirm(run_id)
        with self.assertLogs("modules.tos_agent.service", level="ERROR"):
            self.service.execute_confirmed_run(run_id)

        self.assertEqual("failed", self.service.get_run(run_id).status)
        self.assertEqual((), self.store.list_artifacts(run_id))
        self.assertFalse(
            any(call.status == "succeeded" for call in self.store.list_tool_calls(run_id))
        )

    def test_symlink_execution_artifact_is_rejected_when_platform_allows_symlinks(self) -> None:
        outside = self.root / "outside.xlsx"
        outside.write_bytes(b"outside")
        probe = self.root / "symlink-probe.xlsx"
        try:
            os.symlink(outside, probe)
        except OSError as error:
            self.skipTest(f"当前环境不能创建 symlink: {type(error).__name__}")
        probe.unlink()

        def symlink_artifact(context: ToolContext, arguments: object) -> ToolObservation:
            del arguments
            link = context.output_dir / "linked.xlsx"
            os.symlink(outside, link)
            return ToolObservation(
                tool_name="execute_jessca_invoice_check",
                summary="内部声称完成。",
                details={"artifact_count": 1},
                artifacts=(
                    ToolArtifact(
                        safe_name=link.name,
                        extension=".xlsx",
                        size_bytes=outside.stat().st_size,
                    ),
                ),
            )

        self.execution_handler = symlink_artifact
        self._make_service((self._plan,))
        _, run_id = self._prepare_plan()
        self._confirm(run_id)

        with self.assertLogs("modules.tos_agent.service", level="ERROR"):
            self.service.execute_confirmed_run(run_id)

        self.assertEqual("failed", self.service.get_run(run_id).status)
        self.assertEqual((), self.store.list_artifacts(run_id))

    def test_success_artifact_is_hashed_and_download_path_is_revalidated(self) -> None:
        self._make_service((self._plan,))
        _, run_id = self._prepare_plan()
        self._confirm(run_id)

        self.service.execute_confirmed_run(run_id)

        run = self.service.get_run(run_id)
        self.assertEqual("succeeded", run.status)
        self.assertEqual(1, len(run.artifacts))
        artifact = run.artifacts[0]
        path = self.service.get_artifact_path(artifact.artifact_id)
        self.assertEqual(b"controlled-result", path.read_bytes())
        self.assertEqual(len(b"controlled-result"), artifact.size_bytes)
        self.assertRegex(artifact.sha256, r"^[0-9a-f]{64}$")
        path.unlink()
        with self.assertRaises(UnsafeArtifactError):
            self.service.get_artifact_path(artifact.artifact_id)
        path.parent.rmdir()
        with self.assertRaises(UnsafeArtifactError):
            self.service.get_artifact_path(artifact.artifact_id)

    def test_download_rejects_artifact_size_or_sha256_changes(self) -> None:
        for mutation in ("size", "sha256"):
            with self.subTest(mutation=mutation):
                self._make_service((self._plan,))
                _, run_id = self._prepare_plan()
                self._confirm(run_id)
                self.service.execute_confirmed_run(run_id)
                artifact = self.service.get_run(run_id).artifacts[0]
                path = self.service.get_artifact_path(artifact.artifact_id)
                original = path.read_bytes()
                if mutation == "size":
                    path.write_bytes(original + b"x")
                else:
                    path.write_bytes(b"x" * len(original))

                with self.assertRaises(UnsafeArtifactError):
                    self.service.get_artifact_path(artifact.artifact_id)

    def test_recovery_marks_running_interrupted_without_replay_and_requires_new_plan(self) -> None:
        self._make_service((self._plan,))
        thread_id, run_id = self._prepare_plan()
        self._confirm(run_id)
        self.store.mark_running(run_id)
        previous_calls = self.execution_calls

        recovered_service = self._make_service((self._plan,), store=self.store)
        recovered_count = recovered_service.recover_interrupted_runs()

        self.assertEqual(1, recovered_count)
        self.assertEqual("interrupted", recovered_service.get_run(run_id).status)
        self.assertEqual(previous_calls, self.execution_calls)
        accepted = recovered_service.submit_message(thread_id, "恢复刚才的任务", ())
        self.assertEqual(run_id, accepted.run_id)
        self.assertIsNone(self.store.get_run(run_id).current_plan)
        recovered_service.execute_confirmed_run(run_id)
        self.assertEqual(previous_calls, self.execution_calls)
        recovered_service.process_run(run_id)
        self.assertEqual("awaiting_confirmation", recovered_service.get_run(run_id).status)

    def test_close_is_idempotent_and_duplicate_analysis_worker_returns_without_second_model_call(self) -> None:
        close_calls = 0
        started = threading.Event()
        release = threading.Event()

        def close_callback() -> None:
            nonlocal close_calls
            close_calls += 1

        def blocking_outcome(context: AgentContext) -> OrchestratorOutcome:
            del context
            started.set()
            self.assertTrue(release.wait(timeout=5))
            return self._needs_input()

        self._make_service((blocking_outcome,), close_callback=close_callback)
        _, run_id = self._submit_valid()
        first_worker = threading.Thread(target=self.service.process_run, args=(run_id,))
        first_worker.start()
        self.assertTrue(started.wait(timeout=5))

        self.service.process_run(run_id)
        release.set()
        first_worker.join(timeout=5)
        self.service.close()
        self.service.close()

        self.assertFalse(first_worker.is_alive())
        self.assertEqual(1, self.orchestrator.call_count)
        self.assertEqual(1, close_calls)

    def test_cancel_linearized_before_analysis_commit_leaves_no_worker_writes(self) -> None:
        started = threading.Event()
        release = threading.Event()
        traced_outcome = self._needs_input()
        traced_outcome = traced_outcome.model_copy(
            update={
                "tool_traces": (
                    ReadOnlyToolTrace(
                        tool_name="classify_business_files",
                        normalized_arguments={"attachment_ids": []},
                        status="succeeded",
                        observation=ToolObservation(
                            tool_name="classify_business_files",
                            summary="已完成受控分类。",
                            details={"classified": 2},
                        ),
                    ),
                ),
            }
        )

        def blocking_outcome(context: AgentContext) -> OrchestratorOutcome:
            del context
            started.set()
            self.assertTrue(release.wait(timeout=5))
            return traced_outcome

        self._make_service((blocking_outcome,))
        thread_id, run_id = self._submit_valid()
        worker = threading.Thread(target=self.service.process_run, args=(run_id,))
        worker.start()
        self.assertTrue(started.wait(timeout=5))

        cancelled = self.service.cancel_run(run_id)
        self.assertEqual("cancelled", cancelled.status)
        counts_after_cancel = (
            len(self.store.list_messages(thread_id)),
            len(self.store.list_tool_calls(run_id)),
            len(self.store.list_events(thread_id, 0)),
        )
        release.set()
        worker.join(timeout=5)

        self.assertFalse(worker.is_alive())
        self.assertEqual(
            counts_after_cancel,
            (
                len(self.store.list_messages(thread_id)),
                len(self.store.list_tool_calls(run_id)),
                len(self.store.list_events(thread_id, 0)),
            ),
        )

    def test_cancel_linearized_before_analysis_failures_leaves_no_worker_writes(self) -> None:
        failures = (
            ModelUnavailableError("private model failure"),
            RuntimeError("private analysis failure"),
        )
        for failure in failures:
            with self.subTest(error_type=type(failure).__name__):
                model_started = threading.Event()
                allow_model_failure = threading.Event()
                failure_write_started = threading.Event()
                allow_failure_write = threading.Event()

                def blocking_failure(context: AgentContext) -> OrchestratorOutcome:
                    del context
                    model_started.set()
                    self.assertTrue(allow_model_failure.wait(timeout=5))
                    raise failure

                service = self._make_service((blocking_failure,))
                thread_id, run_id = self._submit_valid()
                original_append_message = self.store.append_message
                original_commit_analysis_outcome = self.store.commit_analysis_outcome

                def blocking_append_message(*args: object, **kwargs: object) -> object:
                    failure_write_started.set()
                    self.assertTrue(allow_failure_write.wait(timeout=5))
                    return original_append_message(*args, **kwargs)  # type: ignore[arg-type]

                def blocking_commit_analysis_outcome(
                    *args: object,
                    **kwargs: object,
                ) -> object:
                    failure_write_started.set()
                    self.assertTrue(allow_failure_write.wait(timeout=5))
                    return original_commit_analysis_outcome(  # type: ignore[arg-type]
                        *args,
                        **kwargs,
                    )

                worker = threading.Thread(target=service.process_run, args=(run_id,))
                try:
                    with (
                        patch.object(
                            self.store,
                            "append_message",
                            side_effect=blocking_append_message,
                        ),
                        patch.object(
                            self.store,
                            "commit_analysis_outcome",
                            side_effect=blocking_commit_analysis_outcome,
                        ),
                    ):
                        worker.start()
                        self.assertTrue(model_started.wait(timeout=5))
                        allow_model_failure.set()
                        self.assertTrue(failure_write_started.wait(timeout=5))
                        self.assertEqual("cancelled", service.cancel_run(run_id).status)
                        counts_after_cancel = (
                            len(self.store.list_messages(thread_id)),
                            len(self.store.list_tool_calls(run_id)),
                            len(self.store.list_events(thread_id, 0)),
                        )
                        allow_failure_write.set()
                        worker.join(timeout=5)
                finally:
                    allow_model_failure.set()
                    allow_failure_write.set()
                    worker.join(timeout=5)

                self.assertFalse(worker.is_alive())
                self.assertEqual(
                    counts_after_cancel,
                    (
                        len(self.store.list_messages(thread_id)),
                        len(self.store.list_tool_calls(run_id)),
                        len(self.store.list_events(thread_id, 0)),
                    ),
                )

    def test_store_read_failure_before_run_capture_does_not_submit_analysis_failure(self) -> None:
        self._make_service((self._needs_input(),))
        thread_id, run_id = self._submit_valid()
        self.store.begin_analysis(run_id)
        counts_before_worker = (
            len(self.store.list_messages(thread_id)),
            len(self.store.list_tool_calls(run_id)),
            len(self.store.list_events(thread_id, 0)),
        )
        original_get_run = self.store.get_run
        first_read = True

        def fail_first_read(requested_run_id: str) -> object:
            nonlocal first_read
            if first_read:
                first_read = False
                raise RuntimeError("injected run read failure")
            return original_get_run(requested_run_id)

        with (
            patch.object(self.store, "get_run", side_effect=fail_first_read),
            self.assertLogs("modules.tos_agent.service", level="ERROR"),
        ):
            self.service.process_run(run_id)

        self.assertEqual("analyzing", self.store.get_run(run_id).status)
        self.assertEqual(
            counts_before_worker,
            (
                len(self.store.list_messages(thread_id)),
                len(self.store.list_tool_calls(run_id)),
                len(self.store.list_events(thread_id, 0)),
            ),
        )


if __name__ == "__main__":
    unittest.main()

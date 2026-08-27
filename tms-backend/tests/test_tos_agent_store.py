from __future__ import annotations

import sqlite3
import tempfile
import threading
import unittest
from collections.abc import Iterator
from dataclasses import FrozenInstanceError
from pathlib import Path
from typing import cast
from unittest.mock import patch

from modules.tos_agent import store as store_module
from modules.tos_agent.schemas import (
    AgentEvent,
    ArtifactRecord,
    AttachmentClassification,
    PlanSnapshot,
    ToolCallRecord,
)
from modules.tos_agent.store import (
    InvalidConfirmationTokenError,
    InvalidStateTransitionError,
    RunNotFoundError,
    StalePlanError,
    ThreadNotFoundError,
    TosAgentStore,
)
from pydantic import ValidationError


class _SwitchingAttachmentWrite(store_module.AttachmentWrite):
    """首读返回安全元数据，后续读取返回逃逸值的恶意命令。"""

    __slots__ = ("_armed", "_original_name_reads", "_stored_path_reads")

    def arm(self) -> None:
        object.__setattr__(self, "_armed", True)
        object.__setattr__(self, "_original_name_reads", 0)
        object.__setattr__(self, "_stored_path_reads", 0)

    def __getattribute__(self, name: str) -> object:
        if name in {"original_name", "stored_path"}:
            try:
                armed = object.__getattribute__(self, "_armed")
            except AttributeError:
                armed = False
            if armed:
                counter_name = f"_{name}_reads"
                read_count = object.__getattribute__(self, counter_name)
                object.__setattr__(self, counter_name, read_count + 1)
                if read_count > 0:
                    return "../escaped.xlsx" if name == "original_name" else Path("../escaped.xlsx")
        return object.__getattribute__(self, name)


class _DeceptiveString(str):
    """底层保留危险文本，但向 basename 校验伪造安全操作结果。"""

    def __contains__(self, item: object) -> bool:
        return False

    def __iter__(self) -> Iterator[str]:
        return iter("a" * 64 if len(self) == 64 else "safe.xlsx")

    def split(self, *args: object, **kwargs: object) -> list[str]:
        return ["safe"]

    def endswith(self, *args: object, **kwargs: object) -> bool:
        return False


class _IntegerSubclass(int):
    """验证边界不得把 int 子类当成 canonical size。"""


class _StringSubclass(str):
    """验证普通 str 子类同样不能进入 canonical 标量边界。"""


class _MappingSubclass(dict[str, object]):
    """验证动态映射子类不能进入 canonical 审计边界。"""


class _SwitchingStoredPath(type(Path())):
    """首次字符串化返回真实路径，后续返回逃逸路径。"""

    __slots__ = ("_armed", "_str_reads")

    def arm(self) -> None:
        object.__setattr__(self, "_armed", True)
        object.__setattr__(self, "_str_reads", 0)

    def str_read_count(self) -> int:
        try:
            return object.__getattribute__(self, "_str_reads")
        except AttributeError:
            return 0

    def __str__(self) -> str:
        try:
            armed = object.__getattribute__(self, "_armed")
        except AttributeError:
            armed = False
        if not armed:
            return super().__str__()
        read_count = object.__getattribute__(self, "_str_reads")
        object.__setattr__(self, "_str_reads", read_count + 1)
        if read_count == 0:
            return super().__str__()
        return str(Path("../escaped.xlsx"))


class TosAgentStoreTests(unittest.TestCase):
    """覆盖通用 Agent Store 可观察的持久化和状态机行为。"""

    def setUp(self) -> None:
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.runtime_dir = Path(self.temporary_directory.name)
        self.inputs_dir = self.runtime_dir / "inputs"
        self.inputs_dir.mkdir()
        self.store = TosAgentStore(self.runtime_dir / "agent.sqlite3")

    def tearDown(self) -> None:
        self.temporary_directory.cleanup()

    def test_attachment_write_is_frozen_and_strictly_validated(self) -> None:
        self.assertTrue(hasattr(store_module, "AttachmentWrite"), "Store 缺少 AttachmentWrite 写入命令")
        attachment_write_type = store_module.AttachmentWrite
        command = attachment_write_type(
            original_name="invoice.xlsx",
            stored_path=self.inputs_dir / "invoice.xlsx",
            size_bytes=128,
            sha256="a" * 64,
        )

        with self.assertRaises(FrozenInstanceError):
            command.original_name = "changed.xlsx"

        invalid_arguments = (
            {"original_name": "../invoice.xlsx"},
            {"original_name": r"..\invoice.xlsx"},
            {"stored_path": Path(".")},
            {"stored_path": Path("inputs/bad\ninvoice.xlsx")},
            {"size_bytes": -1},
            {"size_bytes": True},
            {"sha256": "A" * 64},
            {"sha256": "a" * 63},
        )
        base_arguments = {
            "original_name": "invoice.xlsx",
            "stored_path": self.inputs_dir / "invoice.xlsx",
            "size_bytes": 128,
            "sha256": "a" * 64,
        }
        for override in invalid_arguments:
            with self.subTest(override=override):
                with self.assertRaises(ValueError):
                    attachment_write_type(**(base_arguments | override))
        with self.assertRaises(TypeError):
            attachment_write_type(**base_arguments, document_type="invoice")

    def test_attachment_write_rejects_unsafe_windows_basenames_and_keeps_unicode(self) -> None:
        base_arguments = {
            "stored_path": self.inputs_dir / "invoice.xlsx",
            "size_bytes": 128,
            "sha256": "a" * 64,
        }
        unsafe_names = (
            ".",
            "..",
            "C:evil.xlsx",
            "a:b.xlsx",
            "folder/invoice.xlsx",
            r"folder\invoice.xlsx",
            "CON",
            "con.xlsx",
            "PRN.txt",
            "trailing.",
            "trailing-space ",
            "bad\nname.xlsx",
        )

        for unsafe_name in unsafe_names:
            with self.subTest(unsafe_name=unsafe_name):
                with self.assertRaises(ValueError):
                    store_module.AttachmentWrite(original_name=unsafe_name, **base_arguments)

        unicode_command = store_module.AttachmentWrite(
            original_name="发票 核对（终版）.xlsx",
            **base_arguments,
        )
        self.assertEqual("发票 核对（终版）.xlsx", unicode_command.original_name)

    def test_attachment_write_rejects_string_and_integer_subclasses(self) -> None:
        base_arguments = {
            "original_name": "invoice.xlsx",
            "stored_path": self.inputs_dir / "invoice.xlsx",
            "size_bytes": 128,
            "sha256": "a" * 64,
        }
        deceptive_values = (
            {"original_name": _DeceptiveString("../escaped.xlsx")},
            {"sha256": _DeceptiveString("a" * 64)},
            {"size_bytes": _IntegerSubclass(128)},
        )

        for override in deceptive_values:
            with self.subTest(override=override):
                with self.assertRaises(ValueError):
                    store_module.AttachmentWrite(**(base_arguments | override))

    def test_create_submission_rejects_run_id_and_content_string_subclasses_without_writing(self) -> None:
        thread = self.store.create_thread("exact submission scalars")
        invalid_submissions = (
            (_StringSubclass("e" * 32), "检查输入"),
            ("f" * 32, _StringSubclass("检查输入")),
        )

        for run_id, content in invalid_submissions:
            with self.subTest(run_id=run_id, content=content):
                before_counts = self._table_counts()
                with self.assertRaises(ValueError):
                    self.store.create_submission(thread.thread_id, run_id, content, ())
                self.assertEqual(before_counts, self._table_counts())

    def test_create_submission_persists_one_time_canonical_attachment_snapshot(self) -> None:
        thread = self.store.create_thread("canonical create")
        safe_stored_path = self.inputs_dir / "invoice.xlsx"
        malicious = _SwitchingAttachmentWrite("invoice.xlsx", safe_stored_path, 128, "a" * 64)
        malicious.arm()

        _message, _run, attachments = self.store.create_submission(
            thread.thread_id,
            "a" * 32,
            "检查输入",
            (malicious,),
        )

        self.assertEqual("invoice.xlsx", attachments[0].original_name)
        self.assertEqual(safe_stored_path, attachments[0].stored_path)

    def test_resume_submission_persists_one_time_canonical_attachment_snapshot(self) -> None:
        thread = self.store.create_thread("canonical resume")
        _message, run, _attachments = self.store.create_submission(
            thread.thread_id,
            "b" * 32,
            "检查输入",
            (),
        )
        self.store.begin_analysis(run.run_id)
        self.store.mark_needs_input(run.run_id)
        safe_stored_path = self.inputs_dir / "reference.xlsx"
        malicious = _SwitchingAttachmentWrite("reference.xlsx", safe_stored_path, 256, "b" * 64)
        malicious.arm()

        _message, _run, attachments = self.store.resume_submission(
            run.run_id,
            "补充参考表",
            (malicious,),
        )

        self.assertEqual("reference.xlsx", attachments[0].original_name)
        self.assertEqual(safe_stored_path, attachments[0].stored_path)

    def test_create_submission_snapshots_dynamic_stored_path_once(self) -> None:
        thread = self.store.create_thread("dynamic path create")
        safe_stored_path = self.inputs_dir / "invoice.xlsx"
        dynamic_path = _SwitchingStoredPath(safe_stored_path)
        dynamic_path.arm()
        command = store_module.AttachmentWrite("invoice.xlsx", dynamic_path, 128, "a" * 64)

        _message, _run, attachments = self.store.create_submission(
            thread.thread_id,
            "c" * 32,
            "检查输入",
            (command,),
        )

        self.assertEqual(1, dynamic_path.str_read_count())
        self.assertEqual(safe_stored_path, attachments[0].stored_path)
        self.assertIs(type(Path()), type(command.stored_path))

    def test_analysis_trace_write_is_frozen_strict_and_canonical(self) -> None:
        self.assertTrue(
            hasattr(store_module, "AnalysisTraceWrite"),
            "Store 缺少 AnalysisTraceWrite 写入命令",
        )
        trace_write_type = store_module.AnalysisTraceWrite
        arguments = {"attachment_id": "a" * 32, "options": {"sheets": ["Invoice"]}}
        observation = {
            "summary": "已读取工作簿结构",
            "details": {"sheet_names": ["Invoice"]},
            "artifact_count": 0,
        }

        command = trace_write_type(
            tool_name="inspect_excel_structure",
            side_effect="read_only",
            normalized_arguments=arguments,
            status="succeeded",
            observation=observation,
        )
        arguments["attachment_id"] = "b" * 32
        cast(dict[str, object], arguments["options"])["sheets"] = ["Escaped"]
        cast(dict[str, object], observation["details"])["sheet_names"] = ["Escaped"]

        self.assertEqual("a" * 32, command.normalized_arguments["attachment_id"])
        self.assertEqual(
            ("Invoice",),
            command.normalized_arguments["options"]["sheets"],
        )
        self.assertEqual(
            ("Invoice",),
            command.observation["details"]["sheet_names"],
        )
        self.assertTrue(callable(command.normalized_arguments.items))
        self.assertEqual(
            {"attachment_id", "options"},
            {key for key, _value in command.normalized_arguments.items()},
        )
        with self.assertRaises((FrozenInstanceError, AttributeError, ValidationError)):
            command.status = "failed"
        with self.assertRaises(TypeError):
            command.normalized_arguments["attachment_id"] = "b" * 32

        invalid_commands = (
            {"tool_name": _StringSubclass("inspect_excel_structure")},
            {"side_effect": "execution"},
            {"status": "pending"},
            {"normalized_arguments": _MappingSubclass({})},
            {"observation": _MappingSubclass({})},
            {"observation": {"error_code": "unexpected_error"}},
            {
                "status": "succeeded",
                "observation": {
                    "summary": "错误计数",
                    "details": {},
                    "artifact_count": -1,
                },
            },
        )
        valid_arguments = {
            "tool_name": "inspect_excel_structure",
            "side_effect": "read_only",
            "normalized_arguments": {},
            "status": "failed",
            "observation": {"error_code": "read_only_tool_error"},
        }
        for override in invalid_commands:
            with self.subTest(override=override):
                with self.assertRaises(ValueError):
                    trace_write_type(**(valid_arguments | override))

    def test_artifact_write_is_frozen_strict_and_canonical(self) -> None:
        self.assertTrue(
            hasattr(store_module, "ArtifactWrite"),
            "Store 缺少 ArtifactWrite 写入命令",
        )
        artifact_write_type = store_module.ArtifactWrite
        stored_path = self.runtime_dir / "artifacts" / "结果.xlsx"
        command = artifact_write_type(
            safe_name="结果.xlsx",
            stored_path=stored_path,
            size_bytes=256,
            sha256="e" * 64,
        )

        self.assertIs(type(Path()), type(command.stored_path))
        self.assertEqual(stored_path, command.stored_path)
        with self.assertRaises((FrozenInstanceError, AttributeError, ValidationError)):
            command.safe_name = "changed.xlsx"

        dynamic_path = _SwitchingStoredPath(stored_path)
        dynamic_path.arm()
        invalid_commands = (
            ("safe_name_subclass", {"safe_name": _StringSubclass("result.xlsx")}),
            ("stored_path_subclass", {"stored_path": dynamic_path}),
            ("stored_path_string", {"stored_path": str(stored_path)}),
            ("size_bytes_subclass", {"size_bytes": _IntegerSubclass(256)}),
            ("sha256_subclass", {"sha256": _StringSubclass("e" * 64)}),
        )
        valid_arguments = {
            "safe_name": "result.xlsx",
            "stored_path": stored_path,
            "size_bytes": 256,
            "sha256": "e" * 64,
        }
        for case_name, override in invalid_commands:
            # 不把动态 Path 放进 subTest 参数；Python 3.14 会为了格式化
            # 测试上下文调用它的 __str__，从而污染“零读取”安全断言。
            with self.subTest(case=case_name):
                with self.assertRaises(ValueError):
                    artifact_write_type(**(valid_arguments | override))
        self.assertEqual(0, dynamic_path.str_read_count())

    def test_commit_analysis_outcome_rejects_polluted_trace_fields_without_writing(self) -> None:
        polluted_fields = (
            ("tool_name", "execute_jessca_invoice_check"),
            ("side_effect", "execution"),
            ("normalized_arguments", _MappingSubclass({"escaped": True})),
            ("status", "pending"),
            ("observation", _MappingSubclass({"error_code": "unexpected"})),
            ("_normalized_arguments_json", '{"escaped":true}'),
            ("_observation_json", '{"escaped":true}'),
        )

        for field_name, polluted_value in polluted_fields:
            with self.subTest(field_name=field_name):
                run = self.store.begin_analysis(self._create_run().run_id)
                trace_write = self._analysis_trace_writes()[0]
                object.__setattr__(trace_write, field_name, polluted_value)
                before = self._run_atomic_snapshot(run.run_id)

                with self.assertRaises(ValueError):
                    self.store.commit_analysis_outcome(
                        run.run_id,
                        expected_message_id=run.message_id,
                        expected_attachment_ids=run.attachment_ids,
                        assistant_message="污染命令不得落库",
                        trace_writes=(trace_write,),
                        target_status="failed",
                    )

                self.assertEqual(before, self._run_atomic_snapshot(run.run_id))

    def test_complete_execution_success_rejects_polluted_artifact_fields_without_writing(self) -> None:
        polluted_fields = (
            ("safe_name", "../escaped.xlsx"),
            ("stored_path", "../escaped.xlsx"),
            ("size_bytes", True),
            ("sha256", "not-a-sha256"),
        )

        for field_name, polluted_value in polluted_fields:
            with self.subTest(field_name=field_name):
                run = self._create_running_run()
                pending = self.store.append_tool_call(
                    run.run_id,
                    "execute_jessca_invoice_check",
                    "execution",
                    {},
                )
                artifact_write = self._artifact_write("polluted.xlsx")
                object.__setattr__(artifact_write, field_name, polluted_value)
                before = self._run_atomic_snapshot(run.run_id)

                with self.assertRaises(ValueError):
                    self.store.complete_execution_success(
                        run.run_id,
                        pending.tool_call_id,
                        {"summary": "不得完成", "artifact_count": 1},
                        artifact_write,
                    )

                self.assertEqual(before, self._run_atomic_snapshot(run.run_id))

    def test_resume_submission_snapshots_dynamic_stored_path_once(self) -> None:
        thread = self.store.create_thread("dynamic path resume")
        _message, run, _attachments = self.store.create_submission(
            thread.thread_id,
            "d" * 32,
            "检查输入",
            (),
        )
        self.store.begin_analysis(run.run_id)
        self.store.mark_needs_input(run.run_id)
        safe_stored_path = self.inputs_dir / "reference.xlsx"
        dynamic_path = _SwitchingStoredPath(safe_stored_path)
        dynamic_path.arm()
        command = store_module.AttachmentWrite("reference.xlsx", dynamic_path, 256, "b" * 64)

        _message, _run, attachments = self.store.resume_submission(
            run.run_id,
            "补充参考表",
            (command,),
        )

        self.assertEqual(1, dynamic_path.str_read_count())
        self.assertEqual(safe_stored_path, attachments[0].stored_path)
        self.assertIs(type(Path()), type(command.stored_path))

    def test_add_artifact_rejects_deceptive_safe_name_subclass_without_writing(self) -> None:
        run = self._create_run()
        before_events = self.store.list_events(run.thread_id)

        with self.assertRaises(ValueError):
            self.store.add_artifact(
                run.run_id,
                _DeceptiveString("../escaped.xlsx"),
                self.runtime_dir / "artifacts" / "result.xlsx",
                256,
                "e" * 64,
            )

        self.assertEqual((), self.store.list_artifacts(run.run_id))
        self.assertEqual(before_events, self.store.list_events(run.thread_id))

    def test_add_artifact_rejects_string_and_integer_metadata_subclasses_without_writing(self) -> None:
        run = self._create_run()
        base_arguments = {
            "run_id": run.run_id,
            "safe_name": "result.xlsx",
            "stored_path": self.runtime_dir / "artifacts" / "result.xlsx",
            "size_bytes": 256,
            "sha256": "e" * 64,
        }
        deceptive_values = (
            {"sha256": _DeceptiveString("e" * 64)},
            {"size_bytes": _IntegerSubclass(256)},
        )

        for override in deceptive_values:
            with self.subTest(override=override):
                before_events = self.store.list_events(run.thread_id)
                with self.assertRaises(ValueError):
                    self.store.add_artifact(**(base_arguments | override))
                self.assertEqual((), self.store.list_artifacts(run.run_id))
                self.assertEqual(before_events, self.store.list_events(run.thread_id))

    def test_add_artifact_rejects_run_id_subclass_before_transaction(self) -> None:
        run = self._create_run()
        before_events = self.store.list_events(run.thread_id)

        raised = False
        try:
            self.store.add_artifact(
                _StringSubclass(run.run_id),
                "result.xlsx",
                self.runtime_dir / "artifacts" / "result.xlsx",
                256,
                "e" * 64,
            )
        except ValueError:
            raised = True

        self.assertEqual((), self.store.list_artifacts(run.run_id))
        self.assertEqual(before_events, self.store.list_events(run.thread_id))
        self.assertTrue(raised, "派生 str run_id 必须在事务前拒绝")

    def test_add_artifact_rejects_nonstandard_stored_paths_before_transaction(self) -> None:
        for path_kind in ("dynamic_path", "string_path"):
            with self.subTest(path_kind=path_kind):
                run = self._create_run()
                before_events = self.store.list_events(run.thread_id)
                standard_path = self.runtime_dir / "artifacts" / f"{path_kind}.xlsx"
                if path_kind == "dynamic_path":
                    stored_path = _SwitchingStoredPath(standard_path)
                    stored_path.arm()
                else:
                    stored_path = str(standard_path)

                raised = False
                try:
                    self.store.add_artifact(
                        run.run_id,
                        f"{path_kind}.xlsx",
                        stored_path,
                        256,
                        "e" * 64,
                    )
                except ValueError:
                    raised = True

                self.assertEqual((), self.store.list_artifacts(run.run_id))
                self.assertEqual(before_events, self.store.list_events(run.thread_id))
                self.assertTrue(raised, "非标准 Path 必须在事务前拒绝")
                if path_kind == "dynamic_path":
                    self.assertEqual(0, stored_path.str_read_count())

    def test_add_artifact_accepts_and_persists_standard_path_snapshot(self) -> None:
        run = self._create_run()
        stored_path = self.runtime_dir / "artifacts" / "结果.xlsx"

        artifact = self.store.add_artifact(
            run.run_id,
            "结果.xlsx",
            stored_path,
            256,
            "e" * 64,
        )

        self.assertIs(type(Path()), type(stored_path))
        self.assertEqual(stored_path, artifact.stored_path)
        self.assertEqual((artifact,), self.store.list_artifacts(run.run_id))

    def test_commit_analysis_outcome_atomically_persists_each_target_status(self) -> None:
        self.assertTrue(
            hasattr(self.store, "commit_analysis_outcome"),
            "Store 缺少 commit_analysis_outcome 聚合事务",
        )
        expected_final_events = {
            "needs_input": "needs_input",
            "failed": "run_failed",
            "awaiting_confirmation": "plan_saved",
        }

        for target_status in ("needs_input", "failed", "awaiting_confirmation"):
            with self.subTest(target_status=target_status):
                run = self.store.begin_analysis(self._create_run().run_id)
                trace_writes = self._analysis_trace_writes()
                plan = self._analysis_plan(run) if target_status == "awaiting_confirmation" else None

                completed = self.store.commit_analysis_outcome(
                    run.run_id,
                    expected_message_id=run.message_id,
                    expected_attachment_ids=run.attachment_ids,
                    assistant_message=f"分析结果：{target_status}",
                    trace_writes=trace_writes,
                    target_status=target_status,
                    plan=plan,
                )

                self.assertEqual(target_status, completed.status)
                self.assertEqual(
                    ("inspect_excel_structure", "inspect_pdf_document_type"),
                    tuple(item.tool_name for item in self.store.list_tool_calls(run.run_id)),
                )
                self.assertEqual(
                    ("succeeded", "failed"),
                    tuple(item.status for item in self.store.list_tool_calls(run.run_id)),
                )
                self.assertEqual(
                    f"分析结果：{target_status}",
                    self.store.list_messages(run.thread_id)[-1].content,
                )
                self.assertEqual(
                    (
                        "tool_call_appended",
                        "tool_call_finished",
                        "tool_call_appended",
                        "tool_call_finished",
                        "message_appended",
                        expected_final_events[target_status],
                    ),
                    tuple(event.event_type for event in self.store.list_events(run.thread_id)[-6:]),
                )
                if target_status == "awaiting_confirmation":
                    self.assertEqual(plan, completed.current_plan)
                    self.assertEqual(1, completed.plan_version)
                else:
                    self.assertIsNone(completed.current_plan)
                    self.assertEqual(0, completed.plan_version)

    def test_commit_analysis_outcome_linearizes_with_cancellation(self) -> None:
        cancelled_run = self.store.begin_analysis(self._create_run().run_id)
        self.store.cancel_run(cancelled_run.run_id)
        after_cancel = self._run_atomic_snapshot(cancelled_run.run_id)

        with self.assertRaises(InvalidStateTransitionError):
            self.store.commit_analysis_outcome(
                cancelled_run.run_id,
                expected_message_id=cancelled_run.message_id,
                expected_attachment_ids=cancelled_run.attachment_ids,
                assistant_message="不应落库",
                trace_writes=self._analysis_trace_writes()[:1],
                target_status="needs_input",
            )

        self.assertEqual(after_cancel, self._run_atomic_snapshot(cancelled_run.run_id))
        committed_run = self.store.begin_analysis(self._create_run().run_id)
        completed = self.store.commit_analysis_outcome(
            committed_run.run_id,
            expected_message_id=committed_run.message_id,
            expected_attachment_ids=committed_run.attachment_ids,
            assistant_message="请补充资料",
            trace_writes=self._analysis_trace_writes()[:1],
            target_status="needs_input",
        )
        cancelled = self.store.cancel_run(completed.run_id)

        self.assertEqual("cancelled", cancelled.status)
        self.assertEqual(
            (
                "tool_call_appended",
                "tool_call_finished",
                "message_appended",
                "needs_input",
                "run_cancelled",
            ),
            tuple(event.event_type for event in self.store.list_events(cancelled.thread_id)[-5:]),
        )

    def test_commit_analysis_outcome_rejects_stale_message_or_inputs_without_writing(self) -> None:
        mismatch_cases = (
            {"expected_message_id": "f" * 32},
            {"expected_attachment_ids": ("f" * 32,)},
        )
        for override in mismatch_cases:
            with self.subTest(override=override):
                run = self.store.begin_analysis(self._create_run().run_id)
                before = self._run_atomic_snapshot(run.run_id)
                arguments = {
                    "expected_message_id": run.message_id,
                    "expected_attachment_ids": run.attachment_ids,
                } | override

                with self.assertRaises(InvalidStateTransitionError):
                    self.store.commit_analysis_outcome(
                        run.run_id,
                        **arguments,
                        assistant_message="过期 worker 不应落库",
                        trace_writes=self._analysis_trace_writes()[:1],
                        target_status="failed",
                    )

                self.assertEqual(before, self._run_atomic_snapshot(run.run_id))

    def test_commit_analysis_outcome_rejects_invalid_plan_contract_without_writing(self) -> None:
        invalid_cases = ("missing", "unexpected", "stale_version", "wrong_inputs")
        for invalid_case in invalid_cases:
            with self.subTest(invalid_case=invalid_case):
                run = self.store.begin_analysis(self._create_run().run_id)
                target_status = "awaiting_confirmation"
                plan = self._analysis_plan(run)
                if invalid_case == "missing":
                    plan = None
                elif invalid_case == "unexpected":
                    target_status = "failed"
                elif invalid_case == "stale_version":
                    plan = plan.model_copy(update={"plan_version": 2})
                else:
                    plan = plan.model_copy(update={"attachment_ids": ()})
                before = self._run_atomic_snapshot(run.run_id)

                with self.assertRaises((ValueError, StalePlanError)):
                    self.store.commit_analysis_outcome(
                        run.run_id,
                        expected_message_id=run.message_id,
                        expected_attachment_ids=run.attachment_ids,
                        assistant_message="无效计划不应落库",
                        trace_writes=self._analysis_trace_writes()[:1],
                        target_status=target_status,
                        plan=plan,
                    )

                self.assertEqual(before, self._run_atomic_snapshot(run.run_id))

    def test_commit_analysis_outcome_rolls_back_every_injected_failure(self) -> None:
        failure_cases = (
            (
                "analysis_trace_n",
                "tool_calls",
                "INSERT",
                "NEW.tool_name = 'inspect_pdf_document_type'",
            ),
            ("analysis_message", "agent_messages", "INSERT", "NEW.role = 'assistant'"),
            ("analysis_event", "agent_events", "INSERT", "NEW.event_type = 'plan_saved'"),
            ("analysis_plan", "plan_snapshots", "INSERT", "1 = 1"),
            (
                "analysis_status",
                "task_runs",
                "UPDATE",
                "NEW.status = 'awaiting_confirmation'",
            ),
        )
        for trigger_name, table_name, operation, condition in failure_cases:
            with self.subTest(trigger_name=trigger_name):
                run = self.store.begin_analysis(self._create_run().run_id)
                before = self._run_atomic_snapshot(run.run_id)
                self._install_abort_trigger(trigger_name, table_name, operation, condition)
                try:
                    with self.assertRaises(sqlite3.IntegrityError):
                        self.store.commit_analysis_outcome(
                            run.run_id,
                            expected_message_id=run.message_id,
                            expected_attachment_ids=run.attachment_ids,
                            assistant_message="原子计划",
                            trace_writes=self._analysis_trace_writes(),
                            target_status="awaiting_confirmation",
                            plan=self._analysis_plan(run),
                        )
                finally:
                    self._drop_trigger(trigger_name)

                self.assertEqual(before, self._run_atomic_snapshot(run.run_id))

    def test_complete_execution_success_atomically_finishes_run_tool_call_and_artifact(self) -> None:
        self.assertTrue(
            hasattr(self.store, "complete_execution_success"),
            "Store 缺少 complete_execution_success 聚合事务",
        )
        run = self._create_running_run()
        pending = self.store.append_tool_call(
            run.run_id,
            "execute_jessca_invoice_check",
            "execution",
            {"invoice_attachment_ids": list(run.attachment_ids)},
        )
        observation = {"summary": "核对完成", "artifact_count": 1}
        artifact_write = store_module.ArtifactWrite(
            safe_name="核对结果.xlsx",
            stored_path=self.runtime_dir / "artifacts" / "核对结果.xlsx",
            size_bytes=512,
            sha256="e" * 64,
        )

        completed = self.store.complete_execution_success(
            run.run_id,
            pending.tool_call_id,
            observation,
            artifact_write,
        )
        observation["summary"] = "已篡改"

        self.assertEqual("succeeded", completed.status)
        finished = self.store.list_tool_calls(run.run_id)[-1]
        self.assertEqual("succeeded", finished.status)
        self.assertEqual("核对完成", finished.observation["summary"])
        artifacts = self.store.list_artifacts(run.run_id)
        self.assertEqual(1, len(artifacts))
        self.assertEqual("核对结果.xlsx", artifacts[0].safe_name)
        self.assertEqual(artifact_write.stored_path, artifacts[0].stored_path)
        self.assertEqual(
            ("artifact_added", "tool_call_finished", "run_succeeded"),
            tuple(event.event_type for event in self.store.list_events(run.thread_id)[-3:]),
        )

    def test_complete_execution_success_rejects_invalid_state_or_tool_ownership_without_writing(self) -> None:
        first_run = self._create_running_run()
        other_run = self._create_running_run()
        other_pending = self.store.append_tool_call(
            other_run.run_id,
            "execute_jessca_invoice_check",
            "execution",
            {},
        )
        artifact_write = self._artifact_write("cross-run.xlsx")
        first_before = self._run_atomic_snapshot(first_run.run_id)
        other_before = self._run_atomic_snapshot(other_run.run_id)

        with self.assertRaises(InvalidStateTransitionError):
            self.store.complete_execution_success(
                first_run.run_id,
                other_pending.tool_call_id,
                {"summary": "不应完成", "artifact_count": 1},
                artifact_write,
            )

        self.assertEqual(first_before, self._run_atomic_snapshot(first_run.run_id))
        self.assertEqual(other_before, self._run_atomic_snapshot(other_run.run_id))

        non_pending_run = self._create_running_run()
        non_pending = self.store.append_tool_call(
            non_pending_run.run_id,
            "execute_jessca_invoice_check",
            "execution",
            {},
        )
        self.store.finish_tool_call(non_pending.tool_call_id, "failed", {"error_code": "execution_failed"})
        non_pending_before = self._run_atomic_snapshot(non_pending_run.run_id)
        with self.assertRaises(InvalidStateTransitionError):
            self.store.complete_execution_success(
                non_pending_run.run_id,
                non_pending.tool_call_id,
                {"summary": "不应完成", "artifact_count": 1},
                self._artifact_write("non-pending.xlsx"),
            )
        self.assertEqual(non_pending_before, self._run_atomic_snapshot(non_pending_run.run_id))

        non_running_run = self._create_run()
        non_running_pending = self.store.append_tool_call(
            non_running_run.run_id,
            "execute_jessca_invoice_check",
            "execution",
            {},
        )
        non_running_before = self._run_atomic_snapshot(non_running_run.run_id)
        with self.assertRaises(InvalidStateTransitionError):
            self.store.complete_execution_success(
                non_running_run.run_id,
                non_running_pending.tool_call_id,
                {"summary": "不应完成", "artifact_count": 1},
                self._artifact_write("non-running.xlsx"),
            )
        self.assertEqual(non_running_before, self._run_atomic_snapshot(non_running_run.run_id))

    def test_complete_execution_success_rejects_existing_artifact_and_dynamic_inputs_without_writing(self) -> None:
        run = self._create_running_run()
        pending = self.store.append_tool_call(
            run.run_id,
            "execute_jessca_invoice_check",
            "execution",
            {},
        )
        self.store.add_artifact(
            run.run_id,
            "existing.xlsx",
            self.runtime_dir / "artifacts" / "existing.xlsx",
            128,
            "d" * 64,
        )
        before_existing = self._run_atomic_snapshot(run.run_id)
        with self.assertRaises(InvalidStateTransitionError):
            self.store.complete_execution_success(
                run.run_id,
                pending.tool_call_id,
                {"summary": "不应重复", "artifact_count": 1},
                self._artifact_write("duplicate.xlsx"),
            )
        self.assertEqual(before_existing, self._run_atomic_snapshot(run.run_id))

        clean_run = self._create_running_run()
        clean_pending = self.store.append_tool_call(
            clean_run.run_id,
            "execute_jessca_invoice_check",
            "execution",
            {},
        )
        artifact_write = self._artifact_write("dynamic-input.xlsx")
        artifact_subclass_type = type(
            "ArtifactWriteSubclass",
            (store_module.ArtifactWrite,),
            {},
        )
        dynamic_cases = (
            {"run_id": _StringSubclass(clean_run.run_id)},
            {"tool_call_id": _StringSubclass(clean_pending.tool_call_id)},
            {"observation": _MappingSubclass({"summary": "伪造", "artifact_count": 1})},
            {
                "artifact_write": artifact_subclass_type(
                    safe_name=artifact_write.safe_name,
                    stored_path=artifact_write.stored_path,
                    size_bytes=artifact_write.size_bytes,
                    sha256=artifact_write.sha256,
                )
            },
        )
        base_arguments = {
            "run_id": clean_run.run_id,
            "tool_call_id": clean_pending.tool_call_id,
            "observation": {"summary": "完成", "artifact_count": 1},
            "artifact_write": artifact_write,
        }
        for override in dynamic_cases:
            with self.subTest(override=override):
                before_dynamic = self._run_atomic_snapshot(clean_run.run_id)
                with self.assertRaises(ValueError):
                    self.store.complete_execution_success(**(base_arguments | override))
                self.assertEqual(before_dynamic, self._run_atomic_snapshot(clean_run.run_id))

    def test_complete_execution_success_rejects_noncanonical_observation_without_writing(self) -> None:
        invalid_observations = (
            {"summary": "缺少计数"},
            {"summary": "错误计数", "artifact_count": 2},
            {"summary": "多余字段", "artifact_count": 1, "details": {}},
        )
        for observation in invalid_observations:
            with self.subTest(observation=observation):
                run = self._create_running_run()
                pending = self.store.append_tool_call(
                    run.run_id,
                    "execute_jessca_invoice_check",
                    "execution",
                    {},
                )
                before = self._run_atomic_snapshot(run.run_id)
                with self.assertRaises(ValueError):
                    self.store.complete_execution_success(
                        run.run_id,
                        pending.tool_call_id,
                        observation,
                        self._artifact_write("invalid-observation.xlsx"),
                    )
                self.assertEqual(before, self._run_atomic_snapshot(run.run_id))

    def test_complete_execution_success_rolls_back_every_injected_failure(self) -> None:
        failure_cases = (
            ("execution_artifact", "artifacts", "INSERT", "1 = 1"),
            (
                "execution_tool_call",
                "tool_calls",
                "UPDATE",
                "NEW.status = 'succeeded'",
            ),
            (
                "execution_status",
                "task_runs",
                "UPDATE",
                "NEW.status = 'succeeded'",
            ),
            (
                "execution_event",
                "agent_events",
                "INSERT",
                "NEW.event_type = 'run_succeeded'",
            ),
        )
        for trigger_name, table_name, operation, condition in failure_cases:
            with self.subTest(trigger_name=trigger_name):
                run = self._create_running_run()
                pending = self.store.append_tool_call(
                    run.run_id,
                    "execute_jessca_invoice_check",
                    "execution",
                    {},
                )
                before = self._run_atomic_snapshot(run.run_id)
                self._install_abort_trigger(trigger_name, table_name, operation, condition)
                try:
                    with self.assertRaises(sqlite3.IntegrityError):
                        self.store.complete_execution_success(
                            run.run_id,
                            pending.tool_call_id,
                            {"summary": "完成", "artifact_count": 1},
                            self._artifact_write(f"{trigger_name}.xlsx"),
                        )
                finally:
                    self._drop_trigger(trigger_name)

                self.assertEqual(before, self._run_atomic_snapshot(run.run_id))

    def test_complete_execution_failure_atomically_finishes_pending_tool_and_run(self) -> None:
        self.assertTrue(
            hasattr(self.store, "complete_execution_failure"),
            "Store 缺少 complete_execution_failure 聚合事务",
        )
        run = self._create_running_run()
        pending = self.store.append_tool_call(
            run.run_id,
            "execute_jessca_invoice_check",
            "execution",
            {},
        )

        completed = self.store.complete_execution_failure(
            run.run_id,
            pending.tool_call_id,
            {"error_code": "execution_failed"},
            "业务执行失败，请检查输入后重试。",
        )

        self.assertEqual("failed", completed.status)
        finished = self.store.list_tool_calls(run.run_id)[-1]
        self.assertEqual("failed", finished.status)
        self.assertEqual("execution_failed", finished.observation["error_code"])
        self.assertEqual(
            "业务执行失败，请检查输入后重试。",
            self.store.list_messages(run.thread_id)[-1].content,
        )
        self.assertEqual(
            ("tool_call_finished", "message_appended", "run_failed"),
            tuple(event.event_type for event in self.store.list_events(run.thread_id)[-3:]),
        )

    def test_complete_execution_failure_without_pending_tool_atomically_fails_run(self) -> None:
        run = self._create_running_run()
        before_tool_calls = self.store.list_tool_calls(run.run_id)

        completed = self.store.complete_execution_failure(
            run.run_id,
            None,
            {"error_code": "execution_failed"},
            "业务执行失败，请检查输入后重试。",
        )

        self.assertEqual("failed", completed.status)
        self.assertEqual(before_tool_calls, self.store.list_tool_calls(run.run_id))
        self.assertEqual(
            "业务执行失败，请检查输入后重试。",
            self.store.list_messages(run.thread_id)[-1].content,
        )
        self.assertEqual(
            ("message_appended", "run_failed"),
            tuple(event.event_type for event in self.store.list_events(run.thread_id)[-2:]),
        )

    def test_complete_execution_failure_without_tool_id_rejects_pending_execution_without_writing(self) -> None:
        run = self._create_running_run()
        self.store.append_tool_call(
            run.run_id,
            "execute_jessca_invoice_check",
            "execution",
            {},
        )
        before = self._run_atomic_snapshot(run.run_id)

        with self.assertRaises(InvalidStateTransitionError):
            self.store.complete_execution_failure(
                run.run_id,
                None,
                {"error_code": "execution_failed"},
                "不得遗留 pending 工具调用",
            )

        self.assertEqual(before, self._run_atomic_snapshot(run.run_id))

    def test_complete_execution_failure_rejects_invalid_state_or_tool_ownership_without_writing(self) -> None:
        non_running = self._create_run()
        non_running_before = self._run_atomic_snapshot(non_running.run_id)
        with self.assertRaises(InvalidStateTransitionError):
            self.store.complete_execution_failure(
                non_running.run_id,
                None,
                {"error_code": "execution_failed"},
                "不得失败",
            )
        self.assertEqual(non_running_before, self._run_atomic_snapshot(non_running.run_id))

        first_run = self._create_running_run()
        other_run = self._create_running_run()
        other_pending = self.store.append_tool_call(
            other_run.run_id,
            "execute_jessca_invoice_check",
            "execution",
            {},
        )
        first_before = self._run_atomic_snapshot(first_run.run_id)
        other_before = self._run_atomic_snapshot(other_run.run_id)
        with self.assertRaises(InvalidStateTransitionError):
            self.store.complete_execution_failure(
                first_run.run_id,
                other_pending.tool_call_id,
                {"error_code": "execution_failed"},
                "不得跨运行失败",
            )
        self.assertEqual(first_before, self._run_atomic_snapshot(first_run.run_id))
        self.assertEqual(other_before, self._run_atomic_snapshot(other_run.run_id))

        finished_run = self._create_running_run()
        finished_tool = self.store.append_tool_call(
            finished_run.run_id,
            "execute_jessca_invoice_check",
            "execution",
            {},
        )
        self.store.finish_tool_call(
            finished_tool.tool_call_id,
            "failed",
            {"error_code": "execution_failed"},
        )
        finished_before = self._run_atomic_snapshot(finished_run.run_id)
        with self.assertRaises(InvalidStateTransitionError):
            self.store.complete_execution_failure(
                finished_run.run_id,
                finished_tool.tool_call_id,
                {"error_code": "execution_failed"},
                "不得重复失败",
            )
        self.assertEqual(finished_before, self._run_atomic_snapshot(finished_run.run_id))

        read_only_run = self._create_running_run()
        read_only_tool = self.store.append_tool_call(
            read_only_run.run_id,
            "inspect_excel_structure",
            "read_only",
            {},
        )
        read_only_before = self._run_atomic_snapshot(read_only_run.run_id)
        with self.assertRaises(InvalidStateTransitionError):
            self.store.complete_execution_failure(
                read_only_run.run_id,
                read_only_tool.tool_call_id,
                {"error_code": "execution_failed"},
                "不得完成只读工具",
            )
        self.assertEqual(read_only_before, self._run_atomic_snapshot(read_only_run.run_id))

    def test_complete_execution_failure_rejects_dynamic_or_invalid_inputs_without_writing(self) -> None:
        invalid_cases = (
            {"run_id": _StringSubclass("a" * 32)},
            {"tool_call_id": _StringSubclass("b" * 32)},
            {"observation": _MappingSubclass({"error_code": "execution_failed"})},
            {"observation": {"error_code": "unexpected"}},
            {"assistant_message": _StringSubclass("伪造消息")},
        )
        for override in invalid_cases:
            with self.subTest(override=override):
                run = self._create_running_run()
                pending = self.store.append_tool_call(
                    run.run_id,
                    "execute_jessca_invoice_check",
                    "execution",
                    {},
                )
                before = self._run_atomic_snapshot(run.run_id)
                arguments = {
                    "run_id": run.run_id,
                    "tool_call_id": pending.tool_call_id,
                    "observation": {"error_code": "execution_failed"},
                    "assistant_message": "业务执行失败，请检查输入后重试。",
                } | override

                with self.assertRaises(ValueError):
                    self.store.complete_execution_failure(**arguments)

                self.assertEqual(before, self._run_atomic_snapshot(run.run_id))

    def test_complete_execution_failure_rolls_back_every_injected_failure(self) -> None:
        failure_cases = (
            (
                "execution_failure_tool_call",
                "tool_calls",
                "UPDATE",
                "NEW.status = 'failed'",
            ),
            (
                "execution_failure_message",
                "agent_messages",
                "INSERT",
                "NEW.role = 'assistant'",
            ),
            (
                "execution_failure_status",
                "task_runs",
                "UPDATE",
                "NEW.status = 'failed'",
            ),
            (
                "execution_failure_event",
                "agent_events",
                "INSERT",
                "NEW.event_type = 'run_failed'",
            ),
        )
        for trigger_name, table_name, operation, condition in failure_cases:
            with self.subTest(trigger_name=trigger_name):
                run = self._create_running_run()
                pending = self.store.append_tool_call(
                    run.run_id,
                    "execute_jessca_invoice_check",
                    "execution",
                    {},
                )
                before = self._run_atomic_snapshot(run.run_id)
                self._install_abort_trigger(trigger_name, table_name, operation, condition)
                try:
                    with self.assertRaises(sqlite3.IntegrityError):
                        self.store.complete_execution_failure(
                            run.run_id,
                            pending.tool_call_id,
                            {"error_code": "execution_failed"},
                            "业务执行失败，请检查输入后重试。",
                        )
                finally:
                    self._drop_trigger(trigger_name)

                self.assertEqual(before, self._run_atomic_snapshot(run.run_id))

    def test_create_submission_atomically_persists_ordered_inputs_message_run_and_events(self) -> None:
        self.assertTrue(hasattr(self.store, "create_submission"), "Store 缺少 create_submission")
        thread = self.store.create_thread("原子提交")
        commands = (
            store_module.AttachmentWrite("invoice.xlsx", self.inputs_dir / "invoice.xlsx", 128, "a" * 64),
            store_module.AttachmentWrite("reference.xlsx", self.inputs_dir / "reference.xlsx", 256, "b" * 64),
        )

        message, run, attachments = self.store.create_submission(
            thread.thread_id,
            "1" * 32,
            "  核对这些文件\n",
            commands,
        )

        self.assertEqual("核对这些文件", message.content)
        self.assertEqual("核对这些文件", run.goal)
        self.assertEqual("1" * 32, run.run_id)
        self.assertEqual("collecting", run.status)
        self.assertEqual(("invoice.xlsx", "reference.xlsx"), tuple(item.original_name for item in attachments))
        self.assertEqual(tuple(item.attachment_id for item in attachments), message.attachment_ids)
        self.assertEqual(message.attachment_ids, run.attachment_ids)
        events = self.store.list_events(thread.thread_id)
        self.assertEqual(
            (
                "thread_created",
                "attachment_added",
                "attachment_added",
                "message_appended",
                "run_created",
            ),
            tuple(event.event_type for event in events),
        )
        self.assertEqual(
            ({"attachment_count": 1}, {"attachment_count": 1}, {"attachment_count": 2}, {"status": "collecting"}),
            tuple(event.payload for event in events[1:]),
        )

    def test_create_submission_rejects_invalid_or_duplicate_run_id_without_partial_writes(self) -> None:
        thread = self.store.create_thread("提交回滚")
        command = store_module.AttachmentWrite("invoice.xlsx", self.inputs_dir / "invoice.xlsx", 128, "a" * 64)

        for invalid_run_id in ("1" * 31, "A" * 32, "1" * 32 + " "):
            with self.subTest(run_id=invalid_run_id):
                with self.assertRaises(ValueError):
                    self.store.create_submission(thread.thread_id, invalid_run_id, "核对文件", (command,))
        self.assertEqual(
            {"stored_attachments": 0, "agent_messages": 0, "task_runs": 0, "agent_events": 1},
            self._table_counts(),
        )

        self.store.create_submission(thread.thread_id, "2" * 32, "首次提交", (command,))
        before_duplicate = self._table_counts()
        with self.assertRaises(sqlite3.IntegrityError):
            self.store.create_submission(
                thread.thread_id,
                "2" * 32,
                "重复提交",
                (store_module.AttachmentWrite("duplicate.xlsx", self.inputs_dir / "duplicate.xlsx", 64, "b" * 64),),
            )
        self.assertEqual(before_duplicate, self._table_counts())

    def test_create_submission_revalidates_every_attachment_before_writing(self) -> None:
        thread = self.store.create_thread("附件回滚")
        valid = store_module.AttachmentWrite("invoice.xlsx", self.inputs_dir / "invoice.xlsx", 128, "a" * 64)
        malformed = object.__new__(store_module.AttachmentWrite)
        object.__setattr__(malformed, "original_name", "../reference.xlsx")
        object.__setattr__(malformed, "stored_path", self.inputs_dir / "reference.xlsx")
        object.__setattr__(malformed, "size_bytes", 128)
        object.__setattr__(malformed, "sha256", "b" * 64)

        with self.assertRaises(ValueError):
            self.store.create_submission(
                thread.thread_id,
                "3" * 32,
                "核对文件",
                (valid, cast(store_module.AttachmentWrite, malformed)),
            )

        self.assertEqual(
            {"stored_attachments": 0, "agent_messages": 0, "task_runs": 0, "agent_events": 1},
            self._table_counts(),
        )

    def test_resume_submission_unions_attachments_and_invalidates_old_confirmation(self) -> None:
        self.assertTrue(hasattr(self.store, "resume_submission"), "Store 缺少 resume_submission")
        thread = self.store.create_thread("继续提交")
        message, run, original_attachments = self.store.create_submission(
            thread.thread_id,
            "4" * 32,
            "首次核对",
            (store_module.AttachmentWrite("invoice.xlsx", self.inputs_dir / "invoice.xlsx", 128, "a" * 64),),
        )
        self.store.begin_analysis(run.run_id)
        self.store.save_plan(
            run.run_id,
            PlanSnapshot(
                plan_version=1,
                tool_name="inspect_excel_structure",
                attachment_ids=run.attachment_ids,
                input_digest="c" * 64,
                normalized_arguments={},
                steps=("检查输入",),
                expected_artifacts=(),
                warnings=(),
            ),
        )
        challenge = self.store.issue_confirmation_challenge(run.run_id, 1)

        resumed_message, resumed_run, new_attachments = self.store.resume_submission(
            run.run_id,
            "  补充参考表后继续\n",
            (
                store_module.AttachmentWrite(
                    "reference.xlsx",
                    self.inputs_dir / "reference.xlsx",
                    256,
                    "b" * 64,
                ),
            ),
        )

        self.assertEqual("补充参考表后继续", resumed_message.content)
        self.assertEqual("补充参考表后继续", resumed_run.goal)
        self.assertEqual(tuple(item.attachment_id for item in new_attachments), resumed_message.attachment_ids)
        self.assertEqual(
            tuple(item.attachment_id for item in original_attachments + new_attachments),
            resumed_run.attachment_ids,
        )
        self.assertEqual("analyzing", resumed_run.status)
        self.assertIsNone(resumed_run.current_plan)
        with self.assertRaises(StalePlanError):
            self.store.confirm_plan(run.run_id, 1, challenge.confirmation_token)

        events = self.store.list_events(thread.thread_id)
        self.assertEqual(
            ("attachment_added", "message_appended", "analysis_resumed"),
            tuple(event.event_type for event in events[-3:]),
        )
        connection = sqlite3.connect(self.runtime_dir / "agent.sqlite3")
        try:
            row = connection.execute(
                """
                SELECT input_revision, current_plan_version, confirmation_token_digest, confirmed_plan_version
                FROM task_runs WHERE run_id = ?
                """,
                (run.run_id,),
            ).fetchone()
            revision_attachment_ids = tuple(
                item[0]
                for item in connection.execute(
                    """
                    SELECT attachment_id FROM run_attachment_revisions
                    WHERE run_id = ? AND input_revision = 2 ORDER BY ordinal
                    """,
                    (run.run_id,),
                ).fetchall()
            )
        finally:
            connection.close()
        self.assertEqual((2, None, None, None), row)
        self.assertEqual(resumed_run.attachment_ids, revision_attachment_ids)

    def test_resume_submission_rejects_illegal_state_without_partial_writes(self) -> None:
        thread = self.store.create_thread("非法恢复")
        _message, run, _attachments = self.store.create_submission(
            thread.thread_id,
            "5" * 32,
            "首次核对",
            (store_module.AttachmentWrite("invoice.xlsx", self.inputs_dir / "invoice.xlsx", 128, "a" * 64),),
        )
        before_resume = self._table_counts() | {
            "run_attachment_revisions": self._table_count("run_attachment_revisions")
        }

        with self.assertRaises(InvalidStateTransitionError):
            self.store.resume_submission(
                run.run_id,
                "非法恢复",
                (store_module.AttachmentWrite("reference.xlsx", self.inputs_dir / "reference.xlsx", 256, "b" * 64),),
            )

        after_resume = self._table_counts() | {
            "run_attachment_revisions": self._table_count("run_attachment_revisions")
        }
        self.assertEqual(before_resume, after_resume)
        self.assertEqual("collecting", self.store.get_run(run.run_id).status)

    def test_resume_submission_rolls_back_when_second_attachment_id_conflicts(self) -> None:
        thread = self.store.create_thread("恢复冲突")
        _message, run, original_attachments = self.store.create_submission(
            thread.thread_id,
            "9" * 32,
            "首次核对",
            (store_module.AttachmentWrite("invoice.xlsx", self.inputs_dir / "invoice.xlsx", 128, "a" * 64),),
        )
        self.store.begin_analysis(run.run_id)
        self.store.mark_failed(run.run_id)
        before_resume = self._table_counts() | {
            "run_attachment_revisions": self._table_count("run_attachment_revisions")
        }

        with patch.object(
            store_module,
            "_new_id",
            side_effect=("e" * 32, "d" * 32, original_attachments[0].attachment_id),
        ):
            with self.assertRaises(sqlite3.IntegrityError):
                self.store.resume_submission(
                    run.run_id,
                    "补充两个文件",
                    (
                        store_module.AttachmentWrite(
                            "reference.xlsx",
                            self.inputs_dir / "reference.xlsx",
                            256,
                            "b" * 64,
                        ),
                        store_module.AttachmentWrite(
                            "packing.xlsx",
                            self.inputs_dir / "packing.xlsx",
                            512,
                            "c" * 64,
                        ),
                    ),
                )

        after_resume = self._table_counts() | {
            "run_attachment_revisions": self._table_count("run_attachment_revisions")
        }
        self.assertEqual(before_resume, after_resume)
        self.assertEqual("failed", self.store.get_run(run.run_id).status)

    def test_list_threads_returns_safe_recent_summaries(self) -> None:
        older = self.store.create_thread("较早")
        latest = self.store.create_thread("新对话")
        self.store.create_submission(latest.thread_id, "3" * 32, "最近任务", ())

        summaries = self.store.list_threads(limit=1)

        self.assertEqual(1, len(summaries))
        self.assertEqual(latest.thread_id, summaries[0].thread_id)
        self.assertEqual("最近任务", summaries[0].title)
        self.assertEqual("collecting", summaries[0].latest_run_status)
        self.assertEqual(
            {"thread_id", "title", "updated_at", "latest_run_status"},
            set(summaries[0].model_dump()),
        )
        self.assertNotEqual(older.thread_id, summaries[0].thread_id)

    def test_list_threads_returns_null_status_without_runs_and_uses_stable_tie_breaker(self) -> None:
        first = self.store.create_thread("甲")
        second = self.store.create_thread("乙")
        tied_time = "2026-08-17T00:00:00+00:00"
        connection = sqlite3.connect(self.runtime_dir / "agent.sqlite3")
        try:
            connection.execute(
                "UPDATE agent_threads SET updated_at = ? WHERE thread_id IN (?, ?)",
                (tied_time, first.thread_id, second.thread_id),
            )
            connection.commit()
        finally:
            connection.close()

        summaries = self.store.list_threads(limit=50)
        tied = tuple(
            item
            for item in summaries
            if item.thread_id in {first.thread_id, second.thread_id}
        )

        self.assertEqual(
            tuple(sorted((first.thread_id, second.thread_id))),
            tuple(item.thread_id for item in tied),
        )
        self.assertTrue(all(item.latest_run_status is None for item in tied))

    def test_list_threads_rejects_noncanonical_or_out_of_range_limits(self) -> None:
        for invalid_limit in (True, 0, 51, -1, 1.5, "10"):
            with self.subTest(invalid_limit=invalid_limit):
                with self.assertRaises(ValueError):
                    self.store.list_threads(invalid_limit)

    def test_thread_queries_are_ordered_scoped_and_validate_thread_existence(self) -> None:
        required_methods = ("get_thread", "list_messages", "list_attachments", "list_runs")
        self.assertTrue(
            all(hasattr(self.store, method_name) for method_name in required_methods),
            "Store 缺少线程聚合查询",
        )
        thread = self.store.create_thread("查询线程")
        first_message, first_run, first_attachments = self.store.create_submission(
            thread.thread_id,
            "6" * 32,
            "首次提交",
            (store_module.AttachmentWrite("first.xlsx", self.inputs_dir / "first.xlsx", 10, "a" * 64),),
        )
        second_attachment = self.store.add_attachment(
            thread.thread_id,
            "second.xlsx",
            self.inputs_dir / "second.xlsx",
            20,
            "b" * 64,
        )
        second_message = self.store.append_message(
            thread.thread_id,
            "user",
            "第二次提交",
            (second_attachment.attachment_id,),
        )
        second_run = self.store.create_run(
            thread.thread_id,
            second_message.message_id,
            second_message.content,
            (second_attachment.attachment_id,),
        )
        other_thread = self.store.create_thread("其他线程")
        self.store.create_submission(other_thread.thread_id, "7" * 32, "其他提交", ())

        fetched_thread = self.store.get_thread(thread.thread_id)
        self.assertEqual(thread.thread_id, fetched_thread.thread_id)
        self.assertEqual(thread.title, fetched_thread.title)
        self.assertGreaterEqual(fetched_thread.updated_at, thread.updated_at)
        self.assertEqual(
            (first_message.message_id, second_message.message_id),
            tuple(message.message_id for message in self.store.list_messages(thread.thread_id)),
        )
        self.assertEqual(
            (first_attachments[0].attachment_id, second_attachment.attachment_id),
            tuple(attachment.attachment_id for attachment in self.store.list_attachments(thread.thread_id)),
        )
        self.assertEqual(
            (first_run.run_id, second_run.run_id),
            tuple(item.run_id for item in self.store.list_runs(thread.thread_id)),
        )
        connection = sqlite3.connect(self.runtime_dir / "agent.sqlite3")
        try:
            for table_name in ("agent_messages", "stored_attachments", "task_runs"):
                connection.execute(
                    f"UPDATE {table_name} SET created_at = ? WHERE thread_id = ?",
                    ("2026-08-14T00:00:00+00:00", thread.thread_id),
                )
            connection.commit()
        finally:
            connection.close()
        self.assertEqual(
            tuple(sorted((first_message.message_id, second_message.message_id))),
            tuple(message.message_id for message in self.store.list_messages(thread.thread_id)),
        )
        self.assertEqual(
            tuple(sorted((first_attachments[0].attachment_id, second_attachment.attachment_id))),
            tuple(attachment.attachment_id for attachment in self.store.list_attachments(thread.thread_id)),
        )
        self.assertEqual(
            tuple(sorted((first_run.run_id, second_run.run_id))),
            tuple(item.run_id for item in self.store.list_runs(thread.thread_id)),
        )
        for method_name in required_methods:
            with self.subTest(method_name=method_name):
                with self.assertRaises(ThreadNotFoundError):
                    getattr(self.store, method_name)("0" * 32)

    def test_run_queries_are_ordered_scoped_and_get_artifact_is_type_safe(self) -> None:
        required_methods = ("list_tool_calls", "list_artifacts", "get_artifact")
        self.assertTrue(
            all(hasattr(self.store, method_name) for method_name in required_methods),
            "Store 缺少 Run 聚合查询",
        )
        run = self._create_run()
        first_tool_call = self.store.append_tool_call(run.run_id, "inspect_excel_structure", "read_only", {})
        second_tool_call = self.store.append_tool_call(run.run_id, "inspect_pdf_document_type", "read_only", {})
        first_artifact = self.store.add_artifact(
            run.run_id,
            "first.xlsx",
            self.runtime_dir / "artifacts" / "first.xlsx",
            30,
            "c" * 64,
        )
        second_artifact = self.store.add_artifact(
            run.run_id,
            "second.xlsx",
            self.runtime_dir / "artifacts" / "second.xlsx",
            40,
            "d" * 64,
        )
        other_run = self._create_run()
        self.store.append_tool_call(other_run.run_id, "inspect_excel_structure", "read_only", {})
        self.store.add_artifact(
            other_run.run_id,
            "other.xlsx",
            self.runtime_dir / "artifacts" / "other.xlsx",
            50,
            "e" * 64,
        )

        self.assertEqual(
            (first_tool_call.tool_call_id, second_tool_call.tool_call_id),
            tuple(tool_call.tool_call_id for tool_call in self.store.list_tool_calls(run.run_id)),
        )
        self.assertEqual(
            (first_artifact.artifact_id, second_artifact.artifact_id),
            tuple(artifact.artifact_id for artifact in self.store.list_artifacts(run.run_id)),
        )
        connection = sqlite3.connect(self.runtime_dir / "agent.sqlite3")
        try:
            connection.execute(
                "UPDATE tool_calls SET created_at = ? WHERE run_id = ?",
                ("2026-08-14T00:00:00+00:00", run.run_id),
            )
            connection.execute(
                "UPDATE artifacts SET created_at = ? WHERE run_id = ?",
                ("2026-08-14T00:00:00+00:00", run.run_id),
            )
            connection.commit()
        finally:
            connection.close()
        self.assertEqual(
            tuple(sorted((first_tool_call.tool_call_id, second_tool_call.tool_call_id))),
            tuple(tool_call.tool_call_id for tool_call in self.store.list_tool_calls(run.run_id)),
        )
        self.assertEqual(
            tuple(sorted((first_artifact.artifact_id, second_artifact.artifact_id))),
            tuple(artifact.artifact_id for artifact in self.store.list_artifacts(run.run_id)),
        )
        fetched_artifact = self.store.get_artifact(first_artifact.artifact_id)
        self.assertIsInstance(fetched_artifact, ArtifactRecord)
        self.assertEqual(first_artifact.artifact_id, fetched_artifact.artifact_id)
        self.assertEqual(first_artifact.safe_name, fetched_artifact.safe_name)
        self.assertEqual(first_artifact.sha256, fetched_artifact.sha256)
        with self.assertRaises(ValidationError):
            fetched_artifact.safe_name = "changed.xlsx"
        with self.assertRaises(ValueError):
            self.store.get_artifact(run.attachment_ids[0])
        for method_name in ("list_tool_calls", "list_artifacts"):
            with self.subTest(method_name=method_name):
                with self.assertRaises(RunNotFoundError):
                    getattr(self.store, method_name)("0" * 32)

    def test_missing_artifact_raises_typed_error_without_leaking_identifier(self) -> None:
        self.assertTrue(
            hasattr(store_module, "ArtifactNotFoundError"),
            "Store 缺少供 API 映射 404 的 ArtifactNotFoundError",
        )
        error_type = store_module.ArtifactNotFoundError
        missing_artifact_id = "f" * 32

        with self.assertRaises(error_type) as captured:
            self.store.get_artifact(missing_artifact_id)

        self.assertIsInstance(captured.exception, store_module.TosAgentStoreError)
        self.assertEqual("产物不存在。", str(captured.exception))
        self.assertNotIn(missing_artifact_id, str(captured.exception))

    def test_read_queries_and_events_never_expose_confirmation_digest_or_input_revision(self) -> None:
        thread = self.store.create_thread("查询脱敏")
        _message, run, _attachments = self.store.create_submission(
            thread.thread_id,
            "8" * 32,
            "检查输入",
            (store_module.AttachmentWrite("invoice.xlsx", self.inputs_dir / "invoice.xlsx", 128, "a" * 64),),
        )
        self.store.begin_analysis(run.run_id)
        self.store.save_plan(
            run.run_id,
            PlanSnapshot(
                plan_version=1,
                tool_name="inspect_excel_structure",
                attachment_ids=run.attachment_ids,
                input_digest="f" * 64,
                normalized_arguments={},
                steps=("检查输入",),
                expected_artifacts=(),
                warnings=(),
            ),
        )
        challenge = self.store.issue_confirmation_challenge(run.run_id, 1)
        connection = sqlite3.connect(self.runtime_dir / "agent.sqlite3")
        try:
            stored_digest = connection.execute(
                "SELECT confirmation_token_digest FROM task_runs WHERE run_id = ?",
                (run.run_id,),
            ).fetchone()[0]
        finally:
            connection.close()

        query_models = (
            self.store.get_thread(thread.thread_id),
            *self.store.list_messages(thread.thread_id),
            *self.store.list_attachments(thread.thread_id),
            *self.store.list_runs(thread.thread_id),
            *self.store.list_events(thread.thread_id),
        )
        serialized_queries = "\n".join(str(model.model_dump()) for model in query_models)
        self.assertNotIn("confirmation_token_digest", serialized_queries)
        self.assertNotIn("input_revision", serialized_queries)
        self.assertNotIn(stored_digest, serialized_queries)
        self.assertNotIn(challenge.confirmation_token, serialized_queries)

    def test_plan_confirmation_is_single_use_and_bound_to_input_digest(self) -> None:
        thread = self.store.create_thread("核对发票")
        attachment = self.store.add_attachment(
            thread.thread_id,
            "invoice.xlsx",
            self.inputs_dir / "invoice.xlsx",
            128,
            "b" * 64,
        )
        message = self.store.append_message(
            thread.thread_id,
            "user",
            "核对这些文件",
            (attachment.attachment_id,),
        )
        run = self.store.create_run(
            thread.thread_id,
            message.message_id,
            message.content,
            (attachment.attachment_id,),
        )
        self.store.begin_analysis(run.run_id)
        self.store.save_plan(
            run.run_id,
            PlanSnapshot(
                plan_version=1,
                tool_name="execute_jessca_invoice_check",
                attachment_ids=(attachment.attachment_id,),
                input_digest="a" * 64,
                normalized_arguments={"invoice_attachment_ids": [attachment.attachment_id]},
                steps=("核对发票价格",),
                expected_artifacts=("核对结果.xlsx",),
                warnings=(),
            ),
        )
        challenge = self.store.issue_confirmation_challenge(run.run_id, plan_version=1)

        confirmed = self.store.confirm_plan(run.run_id, 1, challenge.confirmation_token)
        self.assertEqual("awaiting_confirmation", confirmed.status)
        with self.assertRaises(InvalidConfirmationTokenError):
            self.store.confirm_plan(run.run_id, 1, challenge.confirmation_token)

        self.store.resume_analysis(
            run.run_id,
            message.message_id,
            "重新核对这些文件",
            (attachment.attachment_id,),
        )
        self.store.save_plan(
            run.run_id,
            PlanSnapshot(
                plan_version=2,
                tool_name="execute_jessca_invoice_check",
                attachment_ids=(attachment.attachment_id,),
                input_digest="c" * 64,
                normalized_arguments={"invoice_attachment_ids": [attachment.attachment_id]},
                steps=("重新核对发票价格",),
                expected_artifacts=("重新核对结果.xlsx",),
                warnings=(),
            ),
        )
        with self.assertRaises(StalePlanError):
            self.store.confirm_plan(run.run_id, 1, challenge.confirmation_token)

    def test_state_transitions_are_explicit_and_persisted(self) -> None:
        run = self._create_run()
        with self.assertRaises(InvalidStateTransitionError):
            self.store.mark_running(run.run_id)

        analyzing = self.store.begin_analysis(run.run_id)
        needs_input = self.store.mark_needs_input(analyzing.run_id)
        resumed = self.store.resume_analysis(
            needs_input.run_id,
            needs_input.message_id,
            "补充文件后继续核对",
            needs_input.attachment_ids,
        )
        failed = self.store.mark_failed(resumed.run_id)
        restarted = self.store.resume_analysis(
            failed.run_id,
            failed.message_id,
            failed.goal,
            failed.attachment_ids,
        )

        self.assertEqual("analyzing", restarted.status)
        reopened_store = TosAgentStore(self.runtime_dir / "agent.sqlite3")
        self.assertEqual("analyzing", reopened_store.get_run(run.run_id).status)

    def test_events_are_ordered_and_exclude_unapproved_payload_fields(self) -> None:
        thread = self.store.create_thread("事件审计")
        first = self.store.append_event(
            thread.thread_id,
            None,
            "thread_created",
            {"status": "collecting", "untrusted": "不得写入"},
        )
        second = self.store.append_event(
            thread.thread_id,
            None,
            "message_appended",
            {"attachment_count": 2},
        )

        events = self.store.list_events(thread.thread_id)
        self.assertEqual((first.event_id, second.event_id), tuple(event.event_id for event in events[-2:]))
        self.assertEqual({"status": "collecting"}, events[-2].payload)
        self.assertEqual((second.event_id,), tuple(
            event.event_id for event in self.store.list_events(thread.thread_id, first.event_id)
        ))

    def test_first_submission_derives_normalized_thread_title(self) -> None:
        thread = self.store.create_thread("新对话")

        self.store.create_submission(
            thread.thread_id,
            "9" * 32,
            "  核对\n\t发票与参考表的价格差异，并导出结果  ",
            (),
        )

        self.assertEqual(
            "核对 发票与参考表的价格差异，并导出结果",
            self.store.get_thread(thread.thread_id).title,
        )

    def test_first_submission_truncates_title_to_twenty_four_unicode_characters(self) -> None:
        content = "春夏秋冬" * 7
        thread = self.store.create_thread("新对话")

        self.store.create_submission(thread.thread_id, "8" * 32, content, ())

        self.assertEqual(
            f"{content[:24]}…",
            self.store.get_thread(thread.thread_id).title,
        )

    def test_later_submission_and_custom_title_do_not_replace_thread_title(self) -> None:
        generated = self.store.create_thread("新对话")
        self.store.create_submission(generated.thread_id, "7" * 32, "第一条问题", ())
        self.store.create_submission(generated.thread_id, "6" * 32, "第二条问题", ())
        custom = self.store.create_thread("人工标题")
        self.store.create_submission(custom.thread_id, "5" * 32, "不能覆盖人工标题", ())

        self.assertEqual("第一条问题", self.store.get_thread(generated.thread_id).title)
        self.assertEqual("人工标题", self.store.get_thread(custom.thread_id).title)

    def test_title_update_rolls_back_when_submission_fails(self) -> None:
        thread = self.store.create_thread("新对话")
        before = self._table_counts()
        self._install_abort_trigger(
            "fail_first_message_title",
            "agent_messages",
            "INSERT",
            "1 = 1",
        )
        try:
            with self.assertRaises(sqlite3.IntegrityError):
                self.store.create_submission(
                    thread.thread_id,
                    "4" * 32,
                    "不能留下标题",
                    (),
                )
        finally:
            self._drop_trigger("fail_first_message_title")

        self.assertEqual("新对话", self.store.get_thread(thread.thread_id).title)
        self.assertEqual(before, self._table_counts())

    def test_restart_marks_running_as_interrupted_without_execution_replay(self) -> None:
        running = self._create_running_run()

        recovered = self.store.recover_running_as_interrupted()

        self.assertEqual((running.run_id,), recovered)
        self.assertEqual("interrupted", self.store.get_run(running.run_id).status)

    def test_attachments_tool_calls_and_artifacts_are_auditable(self) -> None:
        run = self._create_run()
        attachment = self.store.get_attachment(run.attachment_ids[0])
        classified = self.store.save_attachment_classifications((
            AttachmentClassification(
                attachment_id=attachment.attachment_id,
                document_type="invoice",
                confidence=0.98,
                evidence=("文件名包含 invoice", "工作表包含发票字段"),
                warnings=("未检查单元格业务值",),
            ),
        ))
        tool_call = self.store.append_tool_call(
            run.run_id,
            "inspect_excel_structure",
            "read_only",
            {"attachment_id": attachment.attachment_id},
        )
        finished = self.store.finish_tool_call(
            tool_call.tool_call_id,
            "succeeded",
            {"sheet_count": 2},
        )
        artifact = self.store.add_artifact(
            run.run_id,
            "result.xlsx",
            self.runtime_dir / "artifacts" / "result.xlsx",
            256,
            "d" * 64,
        )

        self.assertEqual("invoice", classified[0].document_type)
        self.assertEqual(("文件名包含 invoice", "工作表包含发票字段"), classified[0].classification_evidence)
        self.assertEqual(("未检查单元格业务值",), classified[0].classification_warnings)
        self.assertEqual(classified[0], self.store.get_attachment(attachment.attachment_id))
        with self.assertRaises(AttributeError):
            classified[0].classification_evidence.append("不可追加")
        classification_event = next(
            event
            for event in reversed(self.store.list_events(run.thread_id))
            if event.event_type == "attachment_classified"
        )
        self.assertEqual({"attachment_count": 1}, classification_event.payload)
        self.assertEqual("succeeded", finished.status)
        self.assertEqual("result.xlsx", artifact.safe_name)

    def test_attachment_classification_notes_have_safe_count_and_length_limits(self) -> None:
        base_arguments = {
            "attachment_id": "a" * 32,
            "document_type": "invoice",
            "confidence": 0.8,
        }

        for field_name in ("evidence", "warnings"):
            with self.subTest(field_name=field_name, boundary="count"):
                with self.assertRaises(ValidationError) as raised:
                    AttachmentClassification(
                        **base_arguments,
                        **{field_name: tuple(f"note-{index}" for index in range(21))},
                    )
                self.assertIn("too_long", {error["type"] for error in raised.exception.errors()})
            with self.subTest(field_name=field_name, boundary="length"):
                with self.assertRaises(ValidationError) as raised:
                    AttachmentClassification(
                        **base_arguments,
                        **{field_name: ("x" * 201,)},
                    )
                self.assertIn("string_too_long", {error["type"] for error in raised.exception.errors()})

    def test_existing_attachment_table_is_migrated_idempotently(self) -> None:
        legacy_database_path = self.runtime_dir / "legacy-agent.sqlite3"
        connection = sqlite3.connect(legacy_database_path)
        try:
            connection.execute(
                """
                CREATE TABLE stored_attachments (
                    attachment_id TEXT PRIMARY KEY,
                    thread_id TEXT NOT NULL,
                    original_name TEXT NOT NULL,
                    stored_path TEXT NOT NULL,
                    size_bytes INTEGER NOT NULL,
                    sha256 TEXT NOT NULL,
                    document_type TEXT NOT NULL,
                    classification_confidence REAL,
                    classification_rationale TEXT,
                    created_at TEXT NOT NULL
                )
                """
            )
            connection.execute(
                """
                INSERT INTO stored_attachments (
                    attachment_id, thread_id, original_name, stored_path, size_bytes, sha256,
                    document_type, classification_confidence, classification_rationale, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    "b" * 32,
                    "c" * 32,
                    "legacy.xlsx",
                    "inputs/legacy.xlsx",
                    64,
                    "d" * 64,
                    "unknown",
                    None,
                    None,
                    "2026-08-14T00:00:00+00:00",
                ),
            )
            connection.commit()
        finally:
            connection.close()

        TosAgentStore(legacy_database_path)
        TosAgentStore(legacy_database_path)
        connection = sqlite3.connect(legacy_database_path)
        try:
            column_names = {
                row[1] for row in connection.execute("PRAGMA table_info(stored_attachments)").fetchall()
            }
            retained_rows = connection.execute("SELECT COUNT(*) FROM stored_attachments").fetchone()[0]
        finally:
            connection.close()

        self.assertIn("classification_evidence_json", column_names)
        self.assertIn("classification_warnings_json", column_names)
        self.assertEqual(1, retained_rows)

    def test_confirmation_token_digest_is_the_only_token_value_persisted(self) -> None:
        run = self._create_run()
        self.store.begin_analysis(run.run_id)
        self.store.save_plan(
            run.run_id,
            PlanSnapshot(
                plan_version=1,
                tool_name="inspect_excel_structure",
                attachment_ids=run.attachment_ids,
                input_digest="e" * 64,
                normalized_arguments={},
                steps=("检查输入",),
                expected_artifacts=(),
                warnings=(),
            ),
        )
        challenge = self.store.issue_confirmation_challenge(run.run_id, 1)

        connection = sqlite3.connect(self.runtime_dir / "agent.sqlite3")
        try:
            stored_digest = connection.execute(
                "SELECT confirmation_token_digest FROM task_runs WHERE run_id = ?",
                (run.run_id,),
            ).fetchone()[0]
        finally:
            connection.close()

        self.assertNotEqual(challenge.confirmation_token, stored_digest)
        self.assertEqual(64, len(stored_digest))

    def test_sensitive_tool_names_are_rejected_and_never_enter_event_payloads(self) -> None:
        run = self._create_run()
        thread = self.store.create_thread("敏感审计事件")
        injected = self.store.append_event(
            thread.thread_id,
            None,
            "tool_call_appended",
            {"tool_name": "https://internal.example/?confirmation_token=secret"},
        )

        self.assertNotIn("tool_name", injected.payload)
        with self.assertRaises(ValueError):
            self.store.append_tool_call(
                run.run_id,
                "https://internal.example/?confirmation_token=secret",
                "read_only",
                {},
            )

        raw_token = "a" * 64
        token_event = self.store.append_event(
            thread.thread_id,
            None,
            "tool_call_appended",
            {"tool_name": raw_token},
        )
        self.assertNotIn("tool_name", token_event.payload)
        with self.assertRaises(ValueError):
            self.store.append_tool_call(run.run_id, raw_token, "read_only", {})

    def test_only_registered_tool_names_can_be_recorded(self) -> None:
        run = self._create_run()
        registered_tool_names = (
            "classify_business_files",
            "inspect_excel_structure",
            "inspect_pdf_document_type",
            "preview_jessca_requirements",
            "execute_jessca_invoice_check",
        )

        for tool_name in registered_tool_names:
            with self.subTest(tool_name=tool_name):
                tool_call = self.store.append_tool_call(run.run_id, tool_name, "read_only", {})
                self.assertEqual(tool_name, tool_call.tool_name)
                self.assertEqual(tool_name, self.store.list_events(run.thread_id)[-1].payload["tool_name"])

        unknown_name = "credentialvalue"
        injected = self.store.append_event(
            run.thread_id,
            run.run_id,
            "tool_call_appended",
            {"tool_name": unknown_name},
        )
        self.assertNotIn("tool_name", injected.payload)
        with self.assertRaises(ValueError):
            self.store.append_tool_call(run.run_id, unknown_name, "read_only", {})

    def test_nested_audit_mappings_are_recursively_immutable(self) -> None:
        plan = PlanSnapshot(
            plan_version=1,
            tool_name="inspect_excel_structure",
            attachment_ids=(),
            input_digest="1" * 64,
            normalized_arguments={"nested": {"attachment_ids": ["attachment-1"]}},
            steps=(),
            expected_artifacts=(),
            warnings=(),
        )
        event = AgentEvent(
            event_id=1,
            thread_id="a" * 32,
            event_type="thread_created",
            payload={"nested": {"statuses": ["collecting"]}},
            created_at="2026-08-14T00:00:00+00:00",
        )
        tool_call = ToolCallRecord(
            tool_call_id="b" * 32,
            run_id="c" * 32,
            tool_name="inspect_excel_structure",
            side_effect="read_only",
            normalized_arguments={"nested": {"input": ["invoice.xlsx"]}},
            status="succeeded",
            observation={"nested": {"sheet_count": [2]}},
            created_at="2026-08-14T00:00:00+00:00",
            finished_at="2026-08-14T00:00:01+00:00",
        )

        with self.assertRaises((AttributeError, TypeError)):
            plan.normalized_arguments["nested"]["attachment_ids"].append("attachment-2")
        with self.assertRaises(TypeError):
            event.payload["nested"]["statuses"] = ("running",)
        with self.assertRaises((AttributeError, TypeError)):
            tool_call.observation["nested"]["sheet_count"].append(3)

    def test_reissued_and_concurrent_confirmation_tokens_allow_exactly_one_success(self) -> None:
        run = self._create_run()
        self.store.begin_analysis(run.run_id)
        self.store.save_plan(
            run.run_id,
            PlanSnapshot(
                plan_version=1,
                tool_name="inspect_excel_structure",
                attachment_ids=run.attachment_ids,
                input_digest="2" * 64,
                normalized_arguments={},
                steps=("检查输入",),
                expected_artifacts=(),
                warnings=(),
            ),
        )
        previous_challenge = self.store.issue_confirmation_challenge(run.run_id, 1)
        current_challenge = self.store.issue_confirmation_challenge(run.run_id, 1)

        with self.assertRaises(InvalidConfirmationTokenError):
            self.store.confirm_plan(run.run_id, 1, previous_challenge.confirmation_token)

        barrier = threading.Barrier(2)
        outcomes: list[str] = []
        outcomes_lock = threading.Lock()

        def confirm_current_challenge() -> None:
            barrier.wait()
            try:
                self.store.confirm_plan(run.run_id, 1, current_challenge.confirmation_token)
            except InvalidConfirmationTokenError:
                outcome = "invalid"
            else:
                outcome = "confirmed"
            with outcomes_lock:
                outcomes.append(outcome)

        first = threading.Thread(target=confirm_current_challenge)
        second = threading.Thread(target=confirm_current_challenge)
        first.start()
        second.start()
        first.join()
        second.join()

        self.assertCountEqual(["confirmed", "invalid"], outcomes)

    def test_artifact_name_rejects_special_segments_separators_and_windows_reserved_names(self) -> None:
        run = self._create_run()

        for unsafe_name in (".", "..", "../result.xlsx", r"..\result.xlsx", "CON", "NUL.txt"):
            with self.subTest(unsafe_name=unsafe_name):
                with self.assertRaises(ValueError):
                    self.store.add_artifact(
                        run.run_id,
                        unsafe_name,
                        self.runtime_dir / "artifacts" / "result.xlsx",
                        256,
                        "e" * 64,
                    )

        artifact = self.store.add_artifact(
            run.run_id,
            "result_01.xlsx",
            self.runtime_dir / "artifacts" / "result_01.xlsx",
            256,
            "e" * 64,
        )
        self.assertEqual("result_01.xlsx", artifact.safe_name)

    def _create_run(self):
        thread = self.store.create_thread("测试任务")
        attachment = self.store.add_attachment(
            thread.thread_id,
            "input.xlsx",
            self.inputs_dir / "input.xlsx",
            32,
            "a" * 64,
        )
        message = self.store.append_message(
            thread.thread_id,
            "user",
            "处理输入文件",
            (attachment.attachment_id,),
        )
        return self.store.create_run(
            thread.thread_id,
            message.message_id,
            message.content,
            (attachment.attachment_id,),
        )

    def _table_counts(self) -> dict[str, int]:
        connection = sqlite3.connect(self.runtime_dir / "agent.sqlite3")
        try:
            return {
                table_name: connection.execute(f"SELECT COUNT(*) FROM {table_name}").fetchone()[0]
                for table_name in ("stored_attachments", "agent_messages", "task_runs", "agent_events")
            }
        finally:
            connection.close()

    def _table_count(self, table_name: str) -> int:
        self.assertIn(
            table_name,
            {"stored_attachments", "agent_messages", "task_runs", "agent_events", "run_attachment_revisions"},
        )
        connection = sqlite3.connect(self.runtime_dir / "agent.sqlite3")
        try:
            return connection.execute(f"SELECT COUNT(*) FROM {table_name}").fetchone()[0]
        finally:
            connection.close()

    def _create_running_run(self):
        run = self._create_run()
        self.store.begin_analysis(run.run_id)
        self.store.save_plan(
            run.run_id,
            PlanSnapshot(
                plan_version=1,
                tool_name="inspect_excel_structure",
                attachment_ids=run.attachment_ids,
                input_digest="f" * 64,
                normalized_arguments={},
                steps=("检查输入",),
                expected_artifacts=(),
                warnings=(),
            ),
        )
        challenge = self.store.issue_confirmation_challenge(run.run_id, 1)
        self.store.confirm_plan(run.run_id, 1, challenge.confirmation_token)
        return self.store.mark_running(run.run_id)

    def _analysis_trace_writes(self) -> tuple[object, ...]:
        return (
            store_module.AnalysisTraceWrite(
                tool_name="inspect_excel_structure",
                side_effect="read_only",
                normalized_arguments={"attachment_id": "a" * 32},
                status="succeeded",
                observation={
                    "summary": "已读取工作簿结构",
                    "details": {"sheet_names": ["Invoice"]},
                    "artifact_count": 0,
                },
            ),
            store_module.AnalysisTraceWrite(
                tool_name="inspect_pdf_document_type",
                side_effect="read_only",
                normalized_arguments={"attachment_id": "a" * 32},
                status="failed",
                observation={"error_code": "read_only_tool_error"},
            ),
        )

    def _analysis_plan(self, run) -> PlanSnapshot:
        return PlanSnapshot(
            plan_version=run.plan_version + 1,
            tool_name="execute_jessca_invoice_check",
            attachment_ids=run.attachment_ids,
            input_digest="f" * 64,
            normalized_arguments={"invoice_attachment_ids": list(run.attachment_ids)},
            steps=("核对发票",),
            expected_artifacts=("核对结果.xlsx",),
            warnings=(),
        )

    def _artifact_write(self, safe_name: str):
        return store_module.ArtifactWrite(
            safe_name=safe_name,
            stored_path=self.runtime_dir / "artifacts" / safe_name,
            size_bytes=512,
            sha256="e" * 64,
        )

    def _run_atomic_snapshot(self, run_id: str) -> dict[str, object]:
        run = self.store.get_run(run_id)
        connection = sqlite3.connect(self.runtime_dir / "agent.sqlite3")
        try:
            internal_run = connection.execute(
                """
                SELECT status, plan_version, input_revision, current_plan_version,
                       confirmation_token_digest, confirmed_plan_version, updated_at
                FROM task_runs WHERE run_id = ?
                """,
                (run_id,),
            ).fetchone()
            plan_rows = tuple(
                connection.execute(
                    """
                    SELECT run_id, plan_version, plan_json, created_at
                    FROM plan_snapshots WHERE run_id = ? ORDER BY plan_version
                    """,
                    (run_id,),
                ).fetchall()
            )
        finally:
            connection.close()
        return {
            "thread": self.store.get_thread(run.thread_id),
            "run": run,
            "internal_run": internal_run,
            "plans": plan_rows,
            "messages": self.store.list_messages(run.thread_id),
            "tool_calls": self.store.list_tool_calls(run_id),
            "artifacts": self.store.list_artifacts(run_id),
            "events": self.store.list_events(run.thread_id),
        }

    def _install_abort_trigger(
        self,
        trigger_name: str,
        table_name: str,
        operation: str,
        condition: str,
    ) -> None:
        self.assertTrue(trigger_name.replace("_", "").isalnum())
        self.assertIn(
            table_name,
            {"tool_calls", "agent_messages", "agent_events", "plan_snapshots", "task_runs", "artifacts"},
        )
        self.assertIn(operation, {"INSERT", "UPDATE"})
        connection = sqlite3.connect(self.runtime_dir / "agent.sqlite3")
        try:
            connection.execute(
                f"""
                CREATE TRIGGER {trigger_name}
                BEFORE {operation} ON {table_name}
                WHEN {condition}
                BEGIN
                    SELECT RAISE(ABORT, 'injected failure');
                END
                """
            )
            connection.commit()
        finally:
            connection.close()

    def _drop_trigger(self, trigger_name: str) -> None:
        connection = sqlite3.connect(self.runtime_dir / "agent.sqlite3")
        try:
            connection.execute(f"DROP TRIGGER IF EXISTS {trigger_name}")
            connection.commit()
        finally:
            connection.close()


if __name__ == "__main__":
    unittest.main()

from __future__ import annotations

import json
import tempfile
import unittest
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from urllib.parse import quote, urlparse

from pydantic import BaseModel, ConfigDict, Field, field_validator

from modules.tos_agent.jessca_tool import JesscaExecutionArguments
from modules.tos_agent.model_gateway import (
    ModelMessage,
    ModelReply,
    ModelUnavailableError,
    ToolCall,
)
from modules.tos_agent.orchestrator import (
    AgentAttachment,
    AgentContext,
    AgentOrchestrator,
    AskUserAction,
    CallToolAction,
    ProposePlanAction,
    RespondAction,
)
from modules.tos_agent.schemas import AttachmentClassification, DocumentType, StoredAttachment
from modules.tos_agent.tool_registry import (
    ClassifyBusinessFilesArguments,
    InspectAttachmentArguments,
    PreviewJesscaRequirementsArguments,
    ToolContext,
    ToolDefinition,
    ToolExecutionError,
    ToolObservation,
    ToolPermissionError,
    ToolRegistryError,
    ToolResultError,
    ToolRegistry,
)


ATTACHMENT_ID = "a" * 32
REFERENCE_ID = "b" * 32
TC_INVOICE_ID = "e" * 32
PACKING_ID = "f" * 32
UNKNOWN_ID = "9" * 32
THREAD_ID = "c" * 32
RUN_ID = "d" * 32
READ_ONLY_NAMES = (
    "classify_business_files",
    "inspect_excel_structure",
    "inspect_pdf_document_type",
    "preview_jessca_requirements",
)
EXECUTION_NAME = "execute_jessca_invoice_check"
JESSCA_PROPOSAL_NAME = "propose_jessca_invoice_check"


class _ScriptedModel:
    def __init__(self, replies: Sequence[ModelReply | Exception]) -> None:
        self._replies = list(replies)
        self.calls: list[
            tuple[tuple[ModelMessage, ...], tuple[dict[str, object], ...]]
        ] = []

    def chat(
        self,
        messages: Sequence[ModelMessage],
        tools: Sequence[dict[str, object]],
    ) -> ModelReply:
        self.calls.append((tuple(messages), tuple(tools)))
        if not self._replies:
            raise AssertionError("模型脚本已耗尽。")
        reply = self._replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return reply


class _ScriptedClock:
    def __init__(self, values: Sequence[float]) -> None:
        self._values = list(values)
        self._index = 0

    def __call__(self) -> float:
        if not self._values:
            raise AssertionError("clock 至少需要一个值。")
        if self._index >= len(self._values):
            return self._values[-1]
        value = self._values[self._index]
        self._index += 1
        return value


class _NoArguments(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class _TraceNormalizationArguments(ClassifyBusinessFilesArguments):
    include_warnings: bool = True


class _NonIdempotentTraceArguments(ClassifyBusinessFilesArguments):
    audit_marker: str

    @field_validator("audit_marker")
    @classmethod
    def _append_validation_marker(cls, value: str) -> str:
        return f"{value}|validated"


class _PathDefaultTraceArguments(ClassifyBusinessFilesArguments):
    internal_path: Path = Field(
        default=r"C:\private\trace-default.xlsx",
        validate_default=True,
    )


class _BearerDefaultTraceArguments(ClassifyBusinessFilesArguments):
    authorization: str = "Bearer trace.default.value"


def _reply(
    action: str,
    *,
    arguments: Mapping[str, object] | None = None,
    content: str = "",
    call_id: str | None = None,
) -> ModelReply:
    return ModelReply(
        content=content,
        tool_calls=(
            ToolCall(
                name=action,
                arguments=dict(arguments or {}),
                call_id=call_id,
            ),
        ),
        total_duration_ms=1,
        prompt_tokens=1,
        completion_tokens=1,
    )


def _invalid_reply(*tool_calls: ToolCall, content: str = "") -> ModelReply:
    return ModelReply(
        content=content,
        tool_calls=tuple(tool_calls),
        total_duration_ms=1,
        prompt_tokens=1,
        completion_tokens=1,
    )


class TosAgentOrchestratorTest(unittest.TestCase):
    def setUp(self) -> None:
        self._temporary_directory = tempfile.TemporaryDirectory()
        run_root = Path(self._temporary_directory.name) / RUN_ID
        inputs_dir = run_root / "inputs"
        output_dir = run_root / "outputs"
        inputs_dir.mkdir(parents=True)
        output_dir.mkdir()
        self.tool_context = ToolContext(
            run_id=RUN_ID,
            attachments={},
            classifications={},
            inputs_dir=inputs_dir,
            output_dir=output_dir,
        )
        self.read_only_call_count = 0
        self.execution_call_count = 0
        self.last_read_only_arguments: BaseModel | None = None
        self.last_observation: ToolObservation | None = None
        self.fail_read_only = False
        self.read_only_failure: ToolRegistryError | None = None
        self.registry = self._build_registry()
        self.context = AgentContext(
            thread_id=THREAD_ID,
            run_id=RUN_ID,
            goal="核对本批 Jessca 发票资料。",
            messages=(),
            attachments=(),
            prior_observations=(),
            tool_context=self.tool_context,
        )
        self.read_only_context = self._context_with_document_types(
            {ATTACHMENT_ID: "unknown"}
        )
        self.events: list[dict[str, object]] = []

    def tearDown(self) -> None:
        self._temporary_directory.cleanup()

    def test_system_instruction_requires_concise_public_answers(self) -> None:
        model = _ScriptedModel((_reply("respond", arguments={"message": "已完成。"}),))

        outcome = self._orchestrator(model).run(self.context, self.events.append)

        self.assertEqual("responded", outcome.status)
        system_message = model.calls[0][0][0]
        self.assertEqual("system", system_message.role)
        self.assertIn("先给出结论", system_message.content)
        self.assertIn(
            "不得在用户可见回答中出现 ask_user、respond、plan_execution",
            system_message.content,
        )
        self.assertIn("使用真实换行", system_message.content)

    def test_internal_protocol_terms_in_public_message_are_rejected_without_leak(self) -> None:
        leaked_message = "我会先调用 ask_user，再使用 inspect_excel_structure。"
        model = _ScriptedModel((_reply("respond", arguments={"message": leaked_message}),))
        events: list[dict[str, object]] = []

        outcome = self._orchestrator(model).run(self.context, events.append)

        self.assertEqual("failed", outcome.status)
        self.assertEqual("unsafe_model_output", outcome.error_code)
        public_dump = outcome.model_dump_json() + json.dumps(events, ensure_ascii=False)
        self.assertNotIn("ask_user", public_dump)
        self.assertNotIn("inspect_excel_structure", public_dump)

    def _build_registry(
        self,
        *,
        classify_argument_model: type[BaseModel] = ClassifyBusinessFilesArguments,
    ) -> ToolRegistry:
        argument_models: dict[str, type[BaseModel]] = {
            "classify_business_files": classify_argument_model,
            "inspect_excel_structure": InspectAttachmentArguments,
            "inspect_pdf_document_type": InspectAttachmentArguments,
            "preview_jessca_requirements": PreviewJesscaRequirementsArguments,
        }
        definitions: list[ToolDefinition] = []

        for tool_name in READ_ONLY_NAMES:
            def read_only_handler(
                context: ToolContext,
                arguments: BaseModel,
                *,
                current_name: str = tool_name,
            ) -> ToolObservation:
                del context
                self.read_only_call_count += 1
                self.last_read_only_arguments = arguments
                if self.read_only_failure is not None:
                    raise self.read_only_failure
                if self.fail_read_only:
                    raise RuntimeError("private read-only failure")
                observation = ToolObservation(
                    tool_name=current_name,
                    summary="识别结果需要用户确认。",
                    details={"decision": "ask_user"},
                )
                self.last_observation = observation
                return observation

            definitions.append(
                ToolDefinition(
                    name=tool_name,
                    display_name=tool_name,
                    side_effect="read_only",
                    input_model=argument_models[tool_name],
                    output_model=ToolObservation,
                    requires_confirmation=False,
                    handler=read_only_handler,
                )
            )

        def execution_handler(
            context: ToolContext,
            arguments: BaseModel,
        ) -> ToolObservation:
            del context, arguments
            self.execution_call_count += 1
            return ToolObservation(
                tool_name=EXECUTION_NAME,
                summary="不应在分析阶段执行。",
            )

        definitions.append(
            ToolDefinition(
                name=EXECUTION_NAME,
                display_name="Jessca 发票核对",
                side_effect="execution",
                input_model=JesscaExecutionArguments,
                output_model=ToolObservation,
                requires_confirmation=True,
                handler=execution_handler,
            )
        )
        return ToolRegistry(definitions)

    def _orchestrator(
        self,
        model: _ScriptedModel,
        *,
        clock: Callable[[], float] | None = None,
    ) -> AgentOrchestrator:
        return AgentOrchestrator(
            model=model,
            registry=self.registry,
            clock=clock or _ScriptedClock((0.0,)),
        )

    def _context_with_document_types(
        self,
        document_types: Mapping[str, DocumentType],
    ) -> AgentContext:
        stored_attachments: dict[str, StoredAttachment] = {}
        classifications: dict[str, AttachmentClassification] = {}
        projected_attachments: list[AgentAttachment] = []
        for index, (attachment_id, document_type) in enumerate(document_types.items(), start=1):
            extension = ".pdf" if document_type in {"packing_list", "tc_invoice"} else ".xlsx"
            original_name = f"attachment-{index}{extension}"
            stored_path = self.tool_context.inputs_dir / original_name
            stored_path.write_bytes(b"fixture")
            stored_attachment = StoredAttachment(
                attachment_id=attachment_id,
                thread_id=THREAD_ID,
                original_name=original_name,
                stored_path=stored_path,
                size_bytes=7,
                sha256=attachment_id[0] * 64,
                document_type=document_type,
                classification_confidence=1.0 if document_type != "unknown" else 0.0,
                classification_evidence=(document_type,) if document_type != "unknown" else (),
                classification_warnings=() if document_type != "unknown" else ("类型待确认",),
                created_at="2026-08-14T00:00:00Z",
            )
            classification = AttachmentClassification(
                attachment_id=attachment_id,
                document_type=document_type,
                confidence=1.0 if document_type != "unknown" else 0.0,
                evidence=(document_type,) if document_type != "unknown" else (),
                warnings=() if document_type != "unknown" else ("类型待确认",),
            )
            stored_attachments[attachment_id] = stored_attachment
            classifications[attachment_id] = classification
            projected_attachments.append(AgentAttachment.from_stored_attachment(stored_attachment))

        tool_context = ToolContext(
            run_id=RUN_ID,
            attachments=stored_attachments,
            classifications=classifications,
            inputs_dir=self.tool_context.inputs_dir,
            output_dir=self.tool_context.output_dir,
        )
        return AgentContext(
            thread_id=THREAD_ID,
            run_id=RUN_ID,
            goal="核对本批 Jessca 发票资料。",
            messages=(),
            attachments=tuple(projected_attachments),
            prior_observations=(),
            tool_context=tool_context,
        )

    @staticmethod
    def _tool_names(model: _ScriptedModel) -> set[str]:
        return {
            tool["function"]["name"]
            for tool in model.calls[0][1]
        }

    def test_ready_jessca_context_exposes_flat_specialized_plan_tool(self) -> None:
        context = self._context_with_document_types(
            {ATTACHMENT_ID: "invoice", REFERENCE_ID: "reference"}
        )
        model = _ScriptedModel((_reply("respond", arguments={"message": "资料已就绪。"}),))

        outcome = self._orchestrator(model).run(context, self.events.append)

        self.assertEqual("responded", outcome.status)
        self.assertEqual(
            {"ask_user", JESSCA_PROPOSAL_NAME, "respond"},
            self._tool_names(model),
        )
        tools = {tool["function"]["name"]: tool["function"] for tool in model.calls[0][1]}
        parameters = tools[JESSCA_PROPOSAL_NAME]["parameters"]
        self.assertEqual(
            {
                "invoice_attachment_ids",
                "reference_attachment_id",
                "tc_invoice_attachment_ids",
            },
            set(parameters["properties"]),
        )
        self.assertEqual(
            {
                "invoice_attachment_ids",
                "reference_attachment_id",
                "tc_invoice_attachment_ids",
            },
            set(parameters["required"]),
        )
        self.assertEqual(1, parameters["properties"]["invoice_attachment_ids"]["minItems"])
        self.assertNotIn("default", parameters["properties"]["invoice_attachment_ids"])
        self.assertNotIn("default", parameters["properties"]["tc_invoice_attachment_ids"])
        self.assertIn(
            "必须传 JSON 数组；没有可选文件时传 []",
            parameters["properties"]["tc_invoice_attachment_ids"]["description"],
        )
        self.assertNotIn("tool_name", parameters["properties"])
        self.assertNotIn("arguments", parameters["properties"])
        self.assertNotIn("call_tool", self._tool_names(model))
        self.assertNotIn("propose_plan", self._tool_names(model))

    def test_missing_reference_exposes_only_question_and_response_actions(self) -> None:
        context = self._context_with_document_types({ATTACHMENT_ID: "invoice"})
        model = _ScriptedModel(
            (_reply("ask_user", arguments={"message": "请补充一份参考表。"}),)
        )

        outcome = self._orchestrator(model).run(context, self.events.append)

        self.assertEqual("needs_input", outcome.status)
        self.assertEqual({"ask_user", "respond"}, self._tool_names(model))
        self.assertEqual(0, self.execution_call_count)

    def test_uncertain_context_keeps_read_only_exploration_without_plan_tool(self) -> None:
        context = self._context_with_document_types({UNKNOWN_ID: "unknown"})
        model = _ScriptedModel((_reply("respond", arguments={"message": "需要先检查文件。"}),))

        outcome = self._orchestrator(model).run(context, self.events.append)

        self.assertEqual("responded", outcome.status)
        self.assertEqual(
            {*READ_ONLY_NAMES, "ask_user", "respond"},
            self._tool_names(model),
        )
        self.assertNotIn(JESSCA_PROPOSAL_NAME, self._tool_names(model))
        tools = {
            tool["function"]["name"]: tool["function"]
            for tool in model.calls[0][1]
        }
        inspect_parameters = tools["inspect_excel_structure"]["parameters"]
        self.assertEqual(
            {"attachment_id"},
            set(inspect_parameters["properties"]),
        )
        self.assertEqual(["attachment_id"], inspect_parameters["required"])
        self.assertNotIn("anyOf", inspect_parameters)
        self.assertNotIn("call_tool", self._tool_names(model))

    def test_unexposed_legacy_call_tool_never_reaches_handler(self) -> None:
        model = _ScriptedModel(
            (
                _reply(
                    "call_tool",
                    arguments={
                        "tool_name": "classify_business_files",
                        "arguments": {"attachment_ids": [ATTACHMENT_ID]},
                    },
                ),
                _reply("respond", arguments={"message": "已改用公开动作。"}),
            )
        )

        outcome = self._orchestrator(model).run(
            self.read_only_context,
            self.events.append,
        )

        self.assertEqual("responded", outcome.status)
        self.assertEqual(0, self.read_only_call_count)
        self.assertEqual(0, self.execution_call_count)
        self.assertEqual((), outcome.tool_traces)
        self.assertEqual(
            1,
            sum(event["stage"] == "repair_requested" for event in self.events),
        )

    def test_specialized_plan_builds_fixed_confirmation_copy_without_execution(self) -> None:
        context = self._context_with_document_types(
            {ATTACHMENT_ID: "invoice", REFERENCE_ID: "reference"}
        )
        model = _ScriptedModel(
            (
                _reply(
                    JESSCA_PROPOSAL_NAME,
                    arguments={
                        "invoice_attachment_ids": [ATTACHMENT_ID],
                        "reference_attachment_id": REFERENCE_ID,
                        "tc_invoice_attachment_ids": [],
                    },
                ),
                _reply("respond", arguments={"message": "旧实现修复回合。"}),
            )
        )

        outcome = self._orchestrator(model).run(context, self.events.append)

        self.assertEqual("awaiting_confirmation", outcome.status)
        self.assertEqual("核对发票与参考表价格差异。", outcome.message)
        self.assertEqual(
            (
                "校验已选择的发票与参考表。",
                "执行确定性 Jessca 发票核对。",
                "生成核对结果文件。",
            ),
            outcome.plan.steps,
        )
        self.assertEqual(("Jessca 发票核对结果.xlsx",), outcome.plan.expected_artifacts)
        self.assertEqual(
            (
                "执行前必须由用户人工确认。",
                "未选择的可选文件不会作为 TC Invoice 使用。",
            ),
            outcome.plan.warnings,
        )
        self.assertEqual(0, self.execution_call_count)
        self.assertEqual(1, len(model.calls))

    def test_unexposed_specialized_plan_is_rejected_when_reference_is_missing(self) -> None:
        context = self._context_with_document_types({ATTACHMENT_ID: "invoice"})
        reply = _reply(
            JESSCA_PROPOSAL_NAME,
            arguments={
                "invoice_attachment_ids": [ATTACHMENT_ID],
                "reference_attachment_id": UNKNOWN_ID,
                "tc_invoice_attachment_ids": [],
            },
        )
        model = _ScriptedModel((reply, reply))

        outcome = self._orchestrator(model).run(context, self.events.append)

        self.assertEqual("failed", outcome.status)
        self.assertEqual("tool_call_rejected", outcome.error_code)
        self.assertEqual(0, self.execution_call_count)

    def test_specialized_plan_rejects_wrong_or_cross_role_attachments(self) -> None:
        context = self._context_with_document_types(
            {
                ATTACHMENT_ID: "invoice",
                REFERENCE_ID: "reference",
                TC_INVOICE_ID: "tc_invoice",
                PACKING_ID: "packing_list",
                UNKNOWN_ID: "unknown",
            }
        )
        invalid_arguments = (
            {
                "invoice_attachment_ids": [ATTACHMENT_ID],
                "reference_attachment_id": PACKING_ID,
                "tc_invoice_attachment_ids": [],
            },
            {
                "invoice_attachment_ids": [REFERENCE_ID],
                "reference_attachment_id": REFERENCE_ID,
                "tc_invoice_attachment_ids": [],
            },
            {
                "invoice_attachment_ids": [ATTACHMENT_ID],
                "reference_attachment_id": REFERENCE_ID,
                "tc_invoice_attachment_ids": [PACKING_ID],
            },
            {
                "invoice_attachment_ids": [ATTACHMENT_ID],
                "reference_attachment_id": REFERENCE_ID,
                "tc_invoice_attachment_ids": ["8" * 32],
            },
            {
                "invoice_attachment_ids": [ATTACHMENT_ID, REFERENCE_ID],
                "reference_attachment_id": REFERENCE_ID,
                "tc_invoice_attachment_ids": [],
            },
        )

        for arguments in invalid_arguments:
            with self.subTest(arguments=arguments):
                reply = _reply(JESSCA_PROPOSAL_NAME, arguments=arguments)
                model = _ScriptedModel((reply, reply))
                events: list[dict[str, object]] = []

                outcome = self._orchestrator(model).run(context, events.append)

                self.assertEqual("failed", outcome.status)
                self.assertEqual("tool_call_rejected", outcome.error_code)
                self.assertEqual(0, self.execution_call_count)
                public_dump = outcome.model_dump_json() + json.dumps(events, ensure_ascii=False)
                self.assertNotIn("stored_path", public_dump)

    def test_context_without_attachments_exposes_only_question_and_response_actions(self) -> None:
        model = _ScriptedModel((_reply("respond", arguments={"message": "我可以回答问题。"}),))

        outcome = self._orchestrator(model).run(self.context, self.events.append)

        self.assertEqual("responded", outcome.status)
        self.assertEqual({"ask_user", "respond"}, self._tool_names(model))
        self.assertEqual(0, self.read_only_call_count)

    def test_no_attachment_prompt_uses_ui_upload_guidance_without_internal_protocol_terms(
        self,
    ) -> None:
        model = _ScriptedModel(
            (_reply("ask_user", arguments={"message": "请点击添加文件或把文件拖入页面。"}),)
        )

        outcome = self._orchestrator(model).run(self.context, self.events.append)

        self.assertEqual("needs_input", outcome.status)
        messages, tools = model.calls[0]
        system_instruction = messages[0].content
        ask_user = next(
            tool["function"]
            for tool in tools
            if tool["function"]["name"] == "ask_user"
        )
        message_schema = ask_user["parameters"]["properties"]["message"]
        prompt_contract = system_instruction + str(message_schema.get("description", ""))
        for required_copy in (
            "不得复述上下文字段名",
            "添加文件",
            "拖入页面",
            "不得索要本机或服务器文件路径",
            "不得要求用户粘贴文件内容",
        ):
            self.assertIn(required_copy, prompt_contract)

    def test_read_only_observation_is_serialized_into_next_turn_then_requests_input(self) -> None:
        model = _ScriptedModel(
            (
                _reply(
                    "classify_business_files",
                    arguments={"attachment_ids": [ATTACHMENT_ID]},
                    call_id="call-1",
                ),
                _reply(
                    "ask_user",
                    arguments={
                        "message": "检测到资料类型冲突，请确认后继续。",
                        "options": ["跳过 TC INV", "替换文件"],
                    },
                ),
            )
        )

        outcome = self._orchestrator(model).run(self.read_only_context, self.events.append)

        self.assertEqual("needs_input", outcome.status)
        self.assertIsInstance(outcome.action, AskUserAction)
        self.assertEqual(1, self.read_only_call_count)
        self.assertEqual(2, len(model.calls))
        assistant_message, observation_message = model.calls[1][0][-2:]
        self.assertEqual("assistant", assistant_message.role)
        self.assertEqual("call-1", assistant_message.tool_calls[0].call_id)
        self.assertEqual("classify_business_files", assistant_message.tool_calls[0].name)
        self.assertEqual("tool", observation_message.role)
        self.assertEqual("call-1", observation_message.tool_call_id)
        self.assertEqual("classify_business_files", observation_message.tool_name)
        self.assertIsNotNone(self.last_observation)
        self.assertEqual(self.last_observation.to_model_message(), observation_message.content)
        self.assertEqual("ask_user", outcome.action.action)

    def test_two_successful_read_only_traces_are_ordered_frozen_and_serializable(self) -> None:
        hidden_marker = "hidden-trace-reasoning"
        model = _ScriptedModel(
            (
                _reply(
                    "classify_business_files",
                    arguments={"attachment_ids": [ATTACHMENT_ID]},
                    content=hidden_marker,
                ),
                _reply(
                    "inspect_excel_structure",
                    arguments={"attachment_id": ATTACHMENT_ID},
                ),
                _reply("respond", arguments={"message": "只读检查完成。"}),
            )
        )
        events: list[dict[str, object]] = []

        outcome = self._orchestrator(model).run(self.read_only_context, events.append)

        dumped = outcome.model_dump(mode="json")
        self.assertIn("tool_traces", dumped)
        traces = outcome.tool_traces
        self.assertEqual(
            ("classify_business_files", "inspect_excel_structure"),
            tuple(trace.tool_name for trace in traces),
        )
        self.assertEqual(("succeeded", "succeeded"), tuple(trace.status for trace in traces))
        self.assertEqual(
            ("classify_business_files", "inspect_excel_structure"),
            tuple(trace.observation.tool_name for trace in traces),
        )
        self.assertEqual((None, None), tuple(trace.error_code for trace in traces))
        self.assertEqual((ATTACHMENT_ID,), traces[0].normalized_arguments["attachment_ids"])
        original_json = outcome.model_dump_json()
        with self.assertRaises(TypeError):
            dict.__setitem__(
                traces[0].normalized_arguments,
                "attachment_ids",
                ("changed",),
            )
        with self.assertRaises(AttributeError):
            traces[0].normalized_arguments["attachment_ids"].append("changed")
        with self.assertRaises(TypeError):
            dict.__setitem__(traces[0].observation.details, "late_value", "changed")
        self.assertEqual(original_json, outcome.model_dump_json())
        self.assertNotIn(hidden_marker, original_json)
        event_dump = json.dumps(events, ensure_ascii=False)
        self.assertNotIn("tool_traces", event_dump)
        self.assertNotIn("normalized_arguments", event_dump)

    def test_trace_arguments_use_selected_input_model_normalized_json(self) -> None:
        self.registry = self._build_registry(
            classify_argument_model=_TraceNormalizationArguments,
        )
        model = _ScriptedModel(
            (
                _reply(
                    "classify_business_files",
                    arguments={"attachment_ids": [ATTACHMENT_ID]},
                ),
                _reply("respond", arguments={"message": "检查完成。"}),
            )
        )

        outcome = self._orchestrator(model).run(self.read_only_context, self.events.append)

        dumped = outcome.model_dump(mode="json")
        self.assertIn("tool_traces", dumped)
        self.assertEqual(
            {
                "attachment_ids": [ATTACHMENT_ID],
                "include_warnings": True,
            },
            dumped["tool_traces"][0]["normalized_arguments"],
        )
        self.assertEqual(
            (ATTACHMENT_ID,),
            outcome.tool_traces[0].normalized_arguments["attachment_ids"],
        )
        self.assertEqual(1, self.read_only_call_count)

    def test_trace_arguments_exactly_match_single_validated_handler_input(self) -> None:
        self.registry = self._build_registry(
            classify_argument_model=_NonIdempotentTraceArguments,
        )
        model = _ScriptedModel(
            (
                _reply(
                    "classify_business_files",
                    arguments={
                        "attachment_ids": [ATTACHMENT_ID],
                        "audit_marker": "seed",
                    },
                ),
                _reply("respond", arguments={"message": "检查完成。"}),
            )
        )

        outcome = self._orchestrator(model).run(self.read_only_context, self.events.append)

        self.assertEqual("responded", outcome.status)
        self.assertEqual(1, self.read_only_call_count)
        self.assertEqual(
            "seed|validated",
            outcome.tool_traces[0].normalized_arguments["audit_marker"],
        )
        self.assertIsNotNone(self.last_read_only_arguments)
        self.assertEqual(
            "seed|validated",
            self.last_read_only_arguments.audit_marker,
        )

    def test_path_typed_dead_schema_is_rejected_before_model_call(self) -> None:
        self.registry = self._build_registry(
            classify_argument_model=_PathDefaultTraceArguments,
        )
        model = _ScriptedModel(
            (
                _reply(
                    "classify_business_files",
                    arguments={"attachment_ids": [ATTACHMENT_ID]},
                ),
            )
        )
        events: list[dict[str, object]] = []

        with self.assertRaises(ValueError) as raised:
            self._orchestrator(model).run(self.context, events.append)

        self.assertEqual("工具 schema 不合法。", str(raised.exception))
        self.assertEqual([], model.calls)
        self.assertEqual(0, self.read_only_call_count)
        self.assertIsNone(self.last_read_only_arguments)
        self.assertEqual([], events)
        self.assertNotIn("internal_path", str(raised.exception))
        self.assertNotIn("trace-default.xlsx", str(raised.exception))

    def test_sensitive_string_default_fails_before_handler_and_trace(self) -> None:
        self.registry = self._build_registry(
            classify_argument_model=_BearerDefaultTraceArguments,
        )
        model = _ScriptedModel(
            (
                _reply(
                    "classify_business_files",
                    arguments={"attachment_ids": [ATTACHMENT_ID]},
                ),
                _reply(
                    "classify_business_files",
                    arguments={"attachment_ids": [ATTACHMENT_ID]},
                ),
            )
        )
        events: list[dict[str, object]] = []

        outcome = self._orchestrator(model).run(self.read_only_context, events.append)

        self.assertEqual("failed", outcome.status)
        self.assertEqual("read_only_tool_error", outcome.error_code)
        self.assertEqual(2, len(model.calls))
        self.assertEqual(0, self.read_only_call_count)
        self.assertIsNone(self.last_read_only_arguments)
        self.assertEqual(2, len(outcome.tool_traces))
        for trace in outcome.tool_traces:
            self.assertEqual("failed", trace.status)
            self.assertEqual("read_only_tool_error", trace.error_code)
            self.assertEqual({}, trace.model_dump(mode="json")["normalized_arguments"])
        public_dump = outcome.model_dump_json() + json.dumps(
            events,
            ensure_ascii=False,
        )
        self.assertNotIn("Bearer trace.default.value", public_dump)

    def test_terminal_outcomes_preserve_existing_successful_trace(self) -> None:
        initial_call = _reply(
            "classify_business_files",
            arguments={"attachment_ids": [ATTACHMENT_ID]},
        )
        terminal_cases = (
            (
                "ask",
                (
                    _reply("ask_user", arguments={"message": "请确认资料。"}),
                ),
                "needs_input",
                None,
            ),
            (
                "respond",
                (
                    _reply("respond", arguments={"message": "检查完成。"}),
                ),
                "responded",
                None,
            ),
            (
                "protocol_failure",
                (_invalid_reply(), _invalid_reply()),
                "failed",
                "model_protocol_error",
            ),
        )

        for label, terminal_replies, expected_status, expected_error in terminal_cases:
            with self.subTest(label=label):
                model = _ScriptedModel((initial_call, *terminal_replies))
                events: list[dict[str, object]] = []

                outcome = self._orchestrator(model).run(self.read_only_context, events.append)

                self.assertIn("tool_traces", outcome.model_dump(mode="json"))
                self.assertEqual(expected_status, outcome.status)
                self.assertEqual(expected_error, outcome.error_code)
                self.assertEqual(1, len(outcome.tool_traces))
                self.assertEqual("succeeded", outcome.tool_traces[0].status)

    def test_valid_execution_plan_is_frozen_without_executing_handler(self) -> None:
        context = self._context_with_document_types(
            {ATTACHMENT_ID: "invoice", REFERENCE_ID: "reference"}
        )
        model = _ScriptedModel(
            (
                _reply(
                    JESSCA_PROPOSAL_NAME,
                    arguments={
                        "invoice_attachment_ids": [ATTACHMENT_ID],
                        "reference_attachment_id": REFERENCE_ID,
                        "tc_invoice_attachment_ids": [],
                    },
                ),
            )
        )

        outcome = self._orchestrator(model).run(context, self.events.append)

        self.assertEqual("awaiting_confirmation", outcome.status)
        self.assertIsInstance(outcome.action, ProposePlanAction)
        self.assertIs(outcome.action, outcome.plan)
        self.assertEqual(EXECUTION_NAME, outcome.plan.tool_name)
        self.assertEqual(0, self.execution_call_count)
        self.assertEqual(0, self.read_only_call_count)
        with self.assertRaises(TypeError):
            outcome.plan.arguments["reference_attachment_id"] = ATTACHMENT_ID

    def test_response_only_returns_visible_response(self) -> None:
        model = _ScriptedModel((_reply("respond", arguments={"message": "可以先上传发票和参考表。"}),))

        outcome = self._orchestrator(model).run(self.context, self.events.append)

        self.assertEqual("responded", outcome.status)
        self.assertIsInstance(outcome.action, RespondAction)
        self.assertEqual("可以先上传发票和参考表。", outcome.message)
        self.assertEqual(0, self.read_only_call_count)

    def test_safe_plain_response_after_successful_read_only_tool_is_accepted(self) -> None:
        message = "两个 Excel 的结构检查均已完成。"
        model = _ScriptedModel(
            (
                _reply(
                    "inspect_excel_structure",
                    arguments={"attachment_id": ATTACHMENT_ID},
                ),
                _invalid_reply(content=message),
            )
        )

        outcome = self._orchestrator(model).run(self.read_only_context, self.events.append)

        self.assertEqual("responded", outcome.status)
        self.assertIsInstance(outcome.action, RespondAction)
        self.assertEqual(message, outcome.message)
        self.assertEqual(1, self.read_only_call_count)
        self.assertEqual(0, self.execution_call_count)
        self.assertEqual("succeeded", outcome.tool_traces[0].status)

    def test_plain_response_with_multiple_tool_calls_after_successful_trace_requires_protocol_repair(
        self,
    ) -> None:
        malformed_message = "这段正文不能被采纳。"
        repaired_message = "结构检查已完成，请查看结果。"
        model = _ScriptedModel(
            (
                _reply(
                    "inspect_excel_structure",
                    arguments={"attachment_id": ATTACHMENT_ID},
                ),
                _invalid_reply(
                    ToolCall(
                        name="respond",
                        arguments={"message": malformed_message},
                    ),
                    ToolCall(name="ask_user", arguments={}),
                    content=malformed_message,
                ),
                _reply("respond", arguments={"message": repaired_message}),
            )
        )

        outcome = self._orchestrator(model).run(self.read_only_context, self.events.append)

        self.assertEqual("responded", outcome.status)
        self.assertEqual(repaired_message, outcome.message)
        self.assertNotEqual(malformed_message, outcome.message)
        self.assertEqual(3, len(model.calls))
        self.assertEqual(1, self.read_only_call_count)
        self.assertEqual(0, self.execution_call_count)
        self.assertEqual(
            1,
            sum(event["stage"] == "repair_requested" for event in self.events),
        )

    def test_whitespace_plain_response_after_successful_trace_requires_protocol_repair(
        self,
    ) -> None:
        repaired_message = "结构检查已完成，请查看结果。"
        model = _ScriptedModel(
            (
                _reply(
                    "inspect_excel_structure",
                    arguments={"attachment_id": ATTACHMENT_ID},
                ),
                _invalid_reply(content=" \n\t "),
                _reply("respond", arguments={"message": repaired_message}),
            )
        )

        outcome = self._orchestrator(model).run(self.read_only_context, self.events.append)

        self.assertEqual("responded", outcome.status)
        self.assertEqual(repaired_message, outcome.message)
        self.assertEqual(3, len(model.calls))
        self.assertEqual(1, self.read_only_call_count)
        self.assertEqual(0, self.execution_call_count)
        self.assertEqual(
            1,
            sum(event["stage"] == "repair_requested" for event in self.events),
        )

    def test_initial_plain_response_still_exhausts_protocol_repair(self) -> None:
        model = _ScriptedModel(
            (
                _invalid_reply(content="直接回答。"),
                _invalid_reply(content="仍然直接回答。"),
            )
        )

        outcome = self._orchestrator(model).run(self.read_only_context, self.events.append)

        self.assertEqual("failed", outcome.status)
        self.assertEqual("model_protocol_error", outcome.error_code)
        self.assertEqual(2, len(model.calls))
        self.assertEqual((), outcome.tool_traces)

    def test_plain_response_during_argument_repair_is_rejected(self) -> None:
        model = _ScriptedModel(
            (
                _reply(
                    "inspect_excel_structure",
                    arguments={"attachment_ids": [ATTACHMENT_ID]},
                ),
                _invalid_reply(content="附件已存在，我直接总结。"),
            )
        )

        outcome = self._orchestrator(model).run(self.read_only_context, self.events.append)

        self.assertEqual("failed", outcome.status)
        self.assertEqual("model_protocol_error", outcome.error_code)
        self.assertEqual(0, self.read_only_call_count)
        self.assertEqual("failed", outcome.tool_traces[0].status)

    def test_plain_response_after_read_only_tool_still_filters_internal_tool_names(self) -> None:
        model = _ScriptedModel(
            (
                _reply(
                    "inspect_excel_structure",
                    arguments={"attachment_id": ATTACHMENT_ID},
                ),
                _invalid_reply(content="我会继续调用 execute_jessca_invoice_check。"),
            )
        )

        outcome = self._orchestrator(model).run(self.read_only_context, self.events.append)

        self.assertEqual("failed", outcome.status)
        self.assertEqual("unsafe_model_output", outcome.error_code)
        self.assertEqual(0, self.execution_call_count)

    def test_plain_response_after_read_only_tool_still_filters_sensitive_text(self) -> None:
        model = _ScriptedModel(
            (
                _reply(
                    "inspect_excel_structure",
                    arguments={"attachment_id": ATTACHMENT_ID},
                ),
                _invalid_reply(content=r"请打开 C:\private\source.xlsx。"),
            )
        )

        outcome = self._orchestrator(model).run(self.read_only_context, self.events.append)

        self.assertEqual("failed", outcome.status)
        self.assertEqual("unsafe_model_output", outcome.error_code)
        self.assertEqual(0, self.execution_call_count)

    def test_missing_input_returns_question_and_bounded_options(self) -> None:
        model = _ScriptedModel(
            (
                _reply(
                    "ask_user",
                    arguments={
                        "message": "请补充参考表。",
                        "options": ["上传参考表", "取消本次核对"],
                    },
                ),
            )
        )

        outcome = self._orchestrator(model).run(self.context, self.events.append)

        self.assertEqual("needs_input", outcome.status)
        self.assertEqual(("上传参考表", "取消本次核对"), outcome.action.options)
        self.assertEqual("请补充参考表。", outcome.message)

    def test_each_protocol_violation_gets_one_repair_attempt(self) -> None:
        invalid_replies = {
            "zero calls": _invalid_reply(),
            "multiple calls": _invalid_reply(
                ToolCall(name="respond", arguments={"message": "一"}),
                ToolCall(name="respond", arguments={"message": "二"}),
            ),
            "unknown action": _reply("delete_everything", arguments={}),
            "extra field": _reply(
                "respond",
                arguments={"message": "正常消息", "unexpected": True},
            ),
            "wrong field type": _reply(
                "respond",
                arguments={"message": {"nested": "not text"}},
            ),
        }
        for label, invalid_reply in invalid_replies.items():
            with self.subTest(label=label):
                model = _ScriptedModel(
                    (invalid_reply, _reply("respond", arguments={"message": "修复后响应。"}))
                )
                events: list[dict[str, object]] = []

                outcome = self._orchestrator(model).run(self.context, events.append)

                self.assertEqual("responded", outcome.status)
                self.assertEqual(2, len(model.calls))
                self.assertEqual("user", model.calls[1][0][-1].role)
                self.assertEqual(
                    "上一响应格式无效。请只调用一个允许的动作工具，并严格匹配参数 schema。",
                    model.calls[1][0][-1].content,
                )

    def test_second_protocol_violation_fails_with_fixed_error(self) -> None:
        raw_marker = "raw-model-content-must-not-persist"
        model = _ScriptedModel(
            (
                _invalid_reply(content=raw_marker),
                _reply("respond", arguments={"message": "有效", "extra": "无效"}),
            )
        )

        outcome = self._orchestrator(model).run(self.context, self.events.append)

        self.assertEqual("failed", outcome.status)
        self.assertEqual("model_protocol_error", outcome.error_code)
        public_dump = outcome.model_dump_json() + json.dumps(self.events, ensure_ascii=False)
        self.assertNotIn(raw_marker, public_dump)
        self.assertEqual(2, len(model.calls))

    def test_protocol_error_then_tool_arguments_error_exhausts_shared_repair_budget(self) -> None:
        model = _ScriptedModel(
            (
                _invalid_reply(),
                _reply(
                    "inspect_excel_structure",
                    arguments={"attachment_ids": [ATTACHMENT_ID]},
                ),
            )
        )

        outcome = self._orchestrator(model).run(self.read_only_context, self.events.append)

        self.assertEqual("failed", outcome.status)
        self.assertEqual("read_only_tool_error", outcome.error_code)
        self.assertEqual(2, len(model.calls))
        self.assertEqual(0, self.read_only_call_count)
        self.assertEqual(0, self.execution_call_count)
        self.assertEqual(1, len(outcome.tool_traces))
        trace = outcome.tool_traces[0]
        self.assertEqual("failed", trace.status)
        self.assertEqual({}, dict(trace.normalized_arguments))
        self.assertEqual("read_only_tool_error", trace.error_code)
        self.assertEqual(
            1,
            sum(event["stage"] == "repair_requested" for event in self.events),
        )
        public_dump = outcome.model_dump_json() + json.dumps(self.events, ensure_ascii=False)
        self.assertNotIn("attachment_ids", public_dump)
        self.assertNotIn(ATTACHMENT_ID, public_dump)

    def test_tool_arguments_error_then_protocol_error_exhausts_shared_repair_budget(self) -> None:
        model = _ScriptedModel(
            (
                _reply(
                    "inspect_excel_structure",
                    arguments={"attachment_ids": [ATTACHMENT_ID]},
                ),
                _invalid_reply(),
            )
        )

        outcome = self._orchestrator(model).run(self.read_only_context, self.events.append)

        self.assertEqual("failed", outcome.status)
        self.assertEqual("model_protocol_error", outcome.error_code)
        self.assertEqual(2, len(model.calls))
        self.assertEqual(0, self.read_only_call_count)
        self.assertEqual(0, self.execution_call_count)
        self.assertEqual(1, len(outcome.tool_traces))
        trace = outcome.tool_traces[0]
        self.assertEqual("failed", trace.status)
        self.assertEqual({}, dict(trace.normalized_arguments))
        self.assertEqual("read_only_tool_error", trace.error_code)
        self.assertEqual(
            1,
            sum(event["stage"] == "repair_requested" for event in self.events),
        )
        public_dump = outcome.model_dump_json() + json.dumps(self.events, ensure_ascii=False)
        self.assertNotIn("attachment_ids", public_dump)
        self.assertNotIn(ATTACHMENT_ID, public_dump)

    def test_direct_execution_function_never_reaches_any_handler(self) -> None:
        direct_execution_call = _reply(EXECUTION_NAME, arguments={})
        model = _ScriptedModel((direct_execution_call, direct_execution_call))

        outcome = self._orchestrator(model).run(self.context, self.events.append)

        self.assertEqual("failed", outcome.status)
        self.assertEqual("model_protocol_error", outcome.error_code)
        self.assertEqual(0, self.execution_call_count)
        self.assertEqual(0, self.read_only_call_count)

    def test_invalid_read_only_arguments_return_fixed_safe_failure(self) -> None:
        model = _ScriptedModel(
            (
                _reply(
                    "classify_business_files",
                    arguments={"attachment_ids": ["not-an-attachment-id"]},
                ),
                _reply(
                    "classify_business_files",
                    arguments={"attachment_ids": ["still-not-an-attachment-id"]},
                ),
            )
        )

        outcome = self._orchestrator(model).run(self.read_only_context, self.events.append)

        self.assertEqual("failed", outcome.status)
        self.assertEqual("read_only_tool_error", outcome.error_code)
        self.assertEqual("只读工具调用失败，请检查输入后重试。", outcome.message)
        self.assertEqual(0, self.read_only_call_count)
        self.assertIn("tool_traces", outcome.model_dump(mode="json"))
        self.assertEqual(2, len(outcome.tool_traces))
        for trace in outcome.tool_traces:
            self.assertEqual("classify_business_files", trace.tool_name)
            self.assertEqual({}, dict(trace.normalized_arguments))
            self.assertEqual("failed", trace.status)
            self.assertIsNone(trace.observation)
            self.assertEqual("read_only_tool_error", trace.error_code)
        self.assertEqual(2, len(model.calls))

    def test_tool_arguments_error_gets_one_fixed_repair_then_allows_valid_call(self) -> None:
        model = _ScriptedModel(
            (
                _reply(
                    "inspect_excel_structure",
                    arguments={"attachment_ids": [ATTACHMENT_ID]},
                    call_id="invalid-call",
                ),
                _reply(
                    "inspect_excel_structure",
                    arguments={"attachment_id": ATTACHMENT_ID},
                    call_id="valid-call",
                ),
                _reply("respond", arguments={"message": "结构检查已完成。"}),
            )
        )

        outcome = self._orchestrator(model).run(self.read_only_context, self.events.append)

        self.assertEqual("responded", outcome.status)
        self.assertEqual(3, len(model.calls))
        self.assertEqual(1, self.read_only_call_count)
        self.assertEqual(0, self.execution_call_count)
        self.assertEqual(2, len(outcome.tool_traces))
        failed_trace, succeeded_trace = outcome.tool_traces
        self.assertEqual("failed", failed_trace.status)
        self.assertEqual({}, dict(failed_trace.normalized_arguments))
        self.assertEqual("succeeded", succeeded_trace.status)
        initial_messages = model.calls[0][0]
        repair_messages = model.calls[1][0][len(initial_messages):]
        self.assertEqual(1, len(repair_messages))
        repair_prompt = model.calls[1][0][-1]
        self.assertEqual("user", repair_prompt.role)
        self.assertEqual(
            "上一响应的只读工具 inspect_excel_structure 参数无效。"
            "附件已存在于当前上下文，无需让用户重新上传。"
            "请重新调用同一个只读工具，并严格按照该工具 schema 提供 attachment_id（单数）；"
            "不得使用 attachment_ids 或其他字段，也不得猜测 Attachment ID。",
            repair_prompt.content,
        )
        self.assertNotIn(ATTACHMENT_ID, repair_prompt.content)
        public_dump = outcome.model_dump_json() + json.dumps(self.events, ensure_ascii=False)
        self.assertNotIn("attachment_ids", public_dump)

    def test_direct_read_only_sensitive_arguments_are_rejected_before_handler(self) -> None:
        secret_marker = "abcdefghijklmnop"
        model = _ScriptedModel(
            (
                _reply(
                    "classify_business_files",
                    arguments={"token": secret_marker},
                ),
                _reply("respond", arguments={"message": "不应到达。"}),
            )
        )

        outcome = self._orchestrator(model).run(
            self.read_only_context,
            self.events.append,
        )

        self.assertEqual("failed", outcome.status)
        self.assertEqual("unsafe_model_output", outcome.error_code)
        self.assertEqual(0, self.read_only_call_count)
        self.assertEqual(0, self.execution_call_count)
        public_dump = outcome.model_dump_json() + json.dumps(
            self.events,
            ensure_ascii=False,
        )
        self.assertNotIn(secret_marker, public_dump)

    def test_plural_attachment_repair_uses_selected_tool_schema(self) -> None:
        model = _ScriptedModel(
            (
                _reply(
                    "classify_business_files",
                    arguments={"attachment_id": ATTACHMENT_ID},
                ),
                _reply(
                    "classify_business_files",
                    arguments={"attachment_ids": [ATTACHMENT_ID]},
                ),
                _reply("respond", arguments={"message": "分类完成。"}),
            )
        )

        outcome = self._orchestrator(model).run(
            self.read_only_context,
            self.events.append,
        )

        self.assertEqual("responded", outcome.status)
        repair_prompt = model.calls[1][0][-1]
        self.assertEqual(
            "上一响应的只读工具 classify_business_files 参数无效。"
            "附件已存在于当前上下文，无需让用户重新上传。"
            "请重新调用同一个只读工具，并严格按照该工具 schema 提供 attachment_ids（复数数组）；"
            "不得使用 attachment_id 或其他字段，也不得猜测 Attachment ID。",
            repair_prompt.content,
        )
        self.assertNotIn(ATTACHMENT_ID, repair_prompt.content)
        self.assertEqual(1, self.read_only_call_count)

    def test_argument_repair_cannot_switch_to_sibling_tool(self) -> None:
        model = _ScriptedModel(
            (
                _reply(
                    "inspect_excel_structure",
                    arguments={"attachment_ids": [ATTACHMENT_ID]},
                ),
                _reply(
                    "inspect_pdf_document_type",
                    arguments={"attachment_id": ATTACHMENT_ID},
                ),
                _reply("respond", arguments={"message": "不应到达。"}),
            )
        )

        outcome = self._orchestrator(model).run(
            self.read_only_context,
            self.events.append,
        )

        self.assertEqual("failed", outcome.status)
        self.assertEqual("model_protocol_error", outcome.error_code)
        self.assertEqual(0, self.read_only_call_count)
        self.assertEqual(0, self.execution_call_count)
        self.assertEqual(1, len(outcome.tool_traces))
        self.assertEqual("inspect_excel_structure", outcome.tool_traces[0].tool_name)
        self.assertEqual("failed", outcome.tool_traces[0].status)

    def test_second_tool_arguments_error_uses_shared_repair_budget_and_fails_safely(self) -> None:
        model = _ScriptedModel(
            (
                _reply(
                    "inspect_excel_structure",
                    arguments={"attachment_ids": [ATTACHMENT_ID]},
                ),
                _reply(
                    "inspect_excel_structure",
                    arguments={"attachment_ids": [REFERENCE_ID]},
                ),
            )
        )

        outcome = self._orchestrator(model).run(self.read_only_context, self.events.append)

        self.assertEqual("failed", outcome.status)
        self.assertEqual("read_only_tool_error", outcome.error_code)
        self.assertEqual(2, len(model.calls))
        self.assertEqual(0, self.read_only_call_count)
        self.assertEqual(0, self.execution_call_count)
        self.assertEqual(2, len(outcome.tool_traces))
        self.assertTrue(
            all(
                trace.status == "failed"
                and dict(trace.normalized_arguments) == {}
                and trace.error_code == "read_only_tool_error"
                for trace in outcome.tool_traces
            )
        )
        self.assertEqual(
            1,
            sum(event["stage"] == "repair_requested" for event in self.events),
        )
        public_dump = outcome.model_dump_json() + json.dumps(self.events, ensure_ascii=False)
        self.assertNotIn("attachment_ids", public_dump)
        self.assertNotIn(ATTACHMENT_ID, public_dump)
        self.assertNotIn(REFERENCE_ID, public_dump)

    def test_read_only_execution_exception_returns_fixed_safe_failure(self) -> None:
        self.fail_read_only = True
        model = _ScriptedModel(
            (
                _reply(
                    "classify_business_files",
                    arguments={"attachment_ids": [ATTACHMENT_ID]},
                ),
            )
        )

        outcome = self._orchestrator(model).run(self.read_only_context, self.events.append)

        self.assertEqual("failed", outcome.status)
        self.assertEqual("read_only_tool_error", outcome.error_code)
        public_dump = outcome.model_dump_json() + json.dumps(self.events, ensure_ascii=False)
        self.assertNotIn("private read-only failure", public_dump)
        self.assertIn("tool_traces", outcome.model_dump(mode="json"))
        self.assertEqual(1, len(outcome.tool_traces))
        trace = outcome.tool_traces[0]
        self.assertEqual("failed", trace.status)
        self.assertIsNone(trace.observation)
        self.assertEqual("read_only_tool_error", trace.error_code)

    def test_non_argument_tool_registry_errors_fail_without_repair_or_leak(self) -> None:
        failure_types = (
            ToolExecutionError,
            ToolResultError,
            ToolPermissionError,
        )
        for failure_type in failure_types:
            with self.subTest(failure_type=failure_type.__name__):
                private_marker = f"private-{failure_type.__name__}-marker"
                self.read_only_failure = failure_type(private_marker)
                model = _ScriptedModel(
                    (
                        _reply(
                            "classify_business_files",
                            arguments={"attachment_ids": [ATTACHMENT_ID]},
                        ),
                    )
                )
                events: list[dict[str, object]] = []

                outcome = self._orchestrator(model).run(self.read_only_context, events.append)

                self.assertEqual("failed", outcome.status)
                self.assertEqual("read_only_tool_error", outcome.error_code)
                self.assertEqual(1, len(model.calls))
                self.assertEqual(0, self.execution_call_count)
                self.assertEqual(
                    0,
                    sum(event["stage"] == "repair_requested" for event in events),
                )
                self.assertEqual(1, len(outcome.tool_traces))
                trace = outcome.tool_traces[0]
                self.assertEqual("failed", trace.status)
                self.assertEqual({}, dict(trace.normalized_arguments))
                self.assertEqual("read_only_tool_error", trace.error_code)
                public_dump = outcome.model_dump_json() + json.dumps(
                    events,
                    ensure_ascii=False,
                )
                self.assertNotIn(private_marker, public_dump)
                self.read_only_failure = None

    def test_six_read_only_turns_end_in_fixed_needs_input_without_sleep(self) -> None:
        call = _reply(
            "classify_business_files",
            arguments={"attachment_ids": [ATTACHMENT_ID]},
        )
        model = _ScriptedModel((call, call, call, call, call, call))

        outcome = self._orchestrator(model).run(self.read_only_context, self.events.append)

        self.assertEqual("needs_input", outcome.status)
        self.assertEqual("分析轮次已达到上限，请补充更明确的目标或文件。", outcome.message)
        self.assertEqual(6, len(model.calls))
        self.assertEqual(6, self.read_only_call_count)
        self.assertIn("tool_traces", outcome.model_dump(mode="json"))
        self.assertEqual(6, len(outcome.tool_traces))
        self.assertTrue(all(trace.status == "succeeded" for trace in outcome.tool_traces))

    def test_deadline_is_checked_before_and_after_each_model_call(self) -> None:
        cases = (
            ("before", _ScriptedClock((0.0, 20.0)), 0),
            ("after", _ScriptedClock((0.0, 19.0, 20.0)), 1),
        )
        for label, clock, expected_calls in cases:
            with self.subTest(label=label):
                model = _ScriptedModel(
                    (
                        _reply(
                            "classify_business_files",
                            arguments={"attachment_ids": [ATTACHMENT_ID]},
                        ),
                    )
                )
                events: list[dict[str, object]] = []

                outcome = self._orchestrator(model, clock=clock).run(
                    self.context,
                    events.append,
                )

                self.assertEqual("failed", outcome.status)
                self.assertEqual("analysis_timeout", outcome.error_code)
                self.assertEqual(expected_calls, len(model.calls))
                self.assertEqual(0, self.read_only_call_count)

    def test_model_unavailable_error_propagates_for_service_mapping(self) -> None:
        model = _ScriptedModel((ModelUnavailableError("safe unavailable"),))

        with self.assertRaises(ModelUnavailableError):
            self._orchestrator(model).run(self.context, self.events.append)

    def test_raw_reply_content_is_not_exposed_when_action_is_valid(self) -> None:
        raw_marker = "hidden-reasoning-marker"
        model = _ScriptedModel(
            (
                _reply(
                    "respond",
                    arguments={"message": "公开响应。"},
                    content=raw_marker,
                ),
            )
        )

        outcome = self._orchestrator(model).run(self.context, self.events.append)

        self.assertEqual("responded", outcome.status)
        public_dump = outcome.model_dump_json() + json.dumps(self.events, ensure_ascii=False)
        self.assertNotIn(raw_marker, public_dump)

    def test_sensitive_model_content_or_action_is_rejected_without_leak(self) -> None:
        unsafe_cases = (
            (
                "windows path",
                _reply("respond", arguments={"message": r"请打开 C:\Users\name\secret.xlsx"}),
                r"C:\Users\name\secret.xlsx",
            ),
            (
                "unc path",
                _reply("ask_user", arguments={"message": r"读取 \\server\share\secret.xlsx"}),
                r"\\server\share\secret.xlsx",
            ),
            (
                "posix path",
                _reply("ask_user", arguments={"message": "读取 /tmp/secret.xlsx"}),
                "/tmp/secret.xlsx",
            ),
            (
                "ollama url",
                _reply(
                    "respond",
                    arguments={"message": "模型位于 http://127.0.0.1:11434/api/chat"},
                ),
                "http://127.0.0.1:11434/api/chat",
            ),
            (
                "bearer",
                _reply(
                    "respond",
                    arguments={"message": "Bearer abcdefghijklmnop"},
                ),
                "abcdefghijklmnop",
            ),
            (
                "token argument",
                _reply(
                    "classify_business_files",
                    arguments={"token": "abcdefghijklmnop"},
                ),
                "abcdefghijklmnop",
            ),
            (
                "raw content",
                _reply(
                    "respond",
                    arguments={"message": "公开响应。"},
                    content=r"C:\Users\name\secret.xlsx",
                ),
                r"C:\Users\name\secret.xlsx",
            ),
        )
        for label, reply, secret_fragment in unsafe_cases:
            with self.subTest(label=label):
                model = _ScriptedModel((reply,))
                events: list[dict[str, object]] = []

                outcome = self._orchestrator(model).run(self.context, events.append)

                self.assertEqual("failed", outcome.status)
                self.assertEqual("unsafe_model_output", outcome.error_code)
                public_dump = outcome.model_dump_json() + json.dumps(events, ensure_ascii=False)
                self.assertNotIn(secret_fragment, public_dump)
                self.assertEqual(0, self.execution_call_count)

    def test_unicode_and_percent_encoded_sensitive_text_is_rejected_without_leak(self) -> None:
        unsafe_messages = (
            r"请打开C:\Users\name\secret.xlsx",
            "令牌Token=abcdefghijklmnop",
            "Ｔｏｋｅｎ＝abcdefghijklmnop",
            "to\u200bken=abcdefghijklmnop",
            "api\u200b-key=abcdefghijklmnop",
            "se\u200bcret=abcdefghijklmnop",
            "模型位于http%3A%2F%2F127.0.0.1%3A11434%2Fapi%2Fchat",
            "模型位于http%253A%252F%252F127.0.0.1%253A11434",
        )

        for message in unsafe_messages:
            with self.subTest(message_kind=message[:12]):
                model = _ScriptedModel(
                    (_reply("respond", arguments={"message": message}),)
                )
                events: list[dict[str, object]] = []

                outcome = self._orchestrator(model).run(self.context, events.append)

                self.assertEqual("failed", outcome.status)
                self.assertEqual("unsafe_model_output", outcome.error_code)
                public_dump = outcome.model_dump_json() + json.dumps(events, ensure_ascii=False)
                self.assertNotIn(message, public_dump)

    def test_normal_business_text_with_security_field_names_remains_allowed(self) -> None:
        message = "Invoice/Reference 文件已识别；Token、API-Key、Secret 只是模板列名。"
        model = _ScriptedModel((_reply("respond", arguments={"message": message}),))

        outcome = self._orchestrator(model).run(self.context, self.events.append)

        self.assertEqual("responded", outcome.status)
        self.assertEqual(message, outcome.message)

    def test_triple_and_over_limit_percent_encoded_urls_are_rejected(self) -> None:
        def encode_percent_layers(value: str, rounds: int) -> str:
            encoded = value
            for _ in range(rounds):
                encoded = quote(encoded, safe="")
            return encoded

        encoded_urls = (
            encode_percent_layers("http://127.0.0.1:11434/api/chat", 3),
            encode_percent_layers("https://model.invalid/api/chat", 7),
        )

        for encoded_url in encoded_urls:
            with self.subTest(encoded_prefix=encoded_url[:16]):
                model = _ScriptedModel(
                    (_reply("respond", arguments={"message": f"模型位于{encoded_url}"}),)
                )
                events: list[dict[str, object]] = []

                outcome = self._orchestrator(model).run(self.context, events.append)

                self.assertEqual("failed", outcome.status)
                self.assertEqual("unsafe_model_output", outcome.error_code)
                public_dump = outcome.model_dump_json() + json.dumps(events, ensure_ascii=False)
                self.assertNotIn(encoded_url, public_dump)

    def test_posix_path_detection_distinguishes_chinese_business_separator(self) -> None:
        safe_messages = (
            "发票/参考表已识别。",
            "发票/参考表/装箱单均已上传。",
        )
        unsafe_messages = (
            "/private.xlsx",
            "请读取/private.xlsx",
            "/srv/业务资料/invoice.xlsx",
            "目录是/home",
            "目录是/tmp",
        )

        for message in safe_messages:
            with self.subTest(kind="safe", message=message):
                model = _ScriptedModel(
                    (_reply("respond", arguments={"message": message}),)
                )
                outcome = self._orchestrator(model).run(self.context, self.events.append)
                self.assertEqual("responded", outcome.status)
                self.assertEqual(message, outcome.message)

        for message in unsafe_messages:
            with self.subTest(kind="unsafe", message=message):
                model = _ScriptedModel(
                    (_reply("respond", arguments={"message": message}),)
                )
                events: list[dict[str, object]] = []
                outcome = self._orchestrator(model).run(self.context, events.append)
                self.assertEqual("failed", outcome.status)
                self.assertEqual("unsafe_model_output", outcome.error_code)

    def test_posix_path_context_rejects_explicit_boundaries_and_root(self) -> None:
        unsafe_messages = (
            "路径：/客户/资料",
            "path=/客户/资料",
            "路径:/客户/资料",
            "路径是/客户/资料",
            "/",
            "路径：/",
            "目录是/",
        )
        safe_messages = (
            "发票/参考表",
            "发票/参考表/核对",
        )

        for message in unsafe_messages:
            with self.subTest(kind="unsafe", message=message):
                model = _ScriptedModel(
                    (_reply("respond", arguments={"message": message}),)
                )
                events: list[dict[str, object]] = []

                outcome = self._orchestrator(model).run(self.context, events.append)

                self.assertEqual("failed", outcome.status)
                self.assertEqual("unsafe_model_output", outcome.error_code)
                public_dump = outcome.model_dump_json() + json.dumps(
                    events,
                    ensure_ascii=False,
                )
                self.assertNotIn(message, public_dump)

        for message in safe_messages:
            with self.subTest(kind="safe", message=message):
                model = _ScriptedModel(
                    (_reply("respond", arguments={"message": message}),)
                )

                outcome = self._orchestrator(model).run(
                    self.context,
                    self.events.append,
                )

                self.assertEqual("responded", outcome.status)
                self.assertEqual(message, outcome.message)

    def test_attachment_projection_excludes_stored_path_from_model_messages(self) -> None:
        internal_path = self.tool_context.inputs_dir / "internal-secret.xlsx"
        attachment = StoredAttachment(
            attachment_id=ATTACHMENT_ID,
            thread_id=THREAD_ID,
            original_name="invoice.xlsx",
            stored_path=internal_path,
            size_bytes=123,
            sha256="e" * 64,
            document_type="invoice",
            classification_confidence=0.99,
            classification_evidence=("检测到 Invoice Number 表头",),
            classification_warnings=(),
            created_at="2026-08-14T00:00:00Z",
        )
        projected = AgentAttachment.from_stored_attachment(attachment)
        context = AgentContext(
            thread_id=THREAD_ID,
            run_id=RUN_ID,
            goal="核对发票。",
            messages=(),
            attachments=(projected,),
            prior_observations=(),
            tool_context=self.tool_context,
        )
        model = _ScriptedModel((_reply("respond", arguments={"message": "已收到。"}),))

        self._orchestrator(model).run(context, self.events.append)

        model_messages = json.dumps(
            [
                {
                    "role": message.role,
                    "content": message.content,
                    "tool_name": message.tool_name,
                }
                for message in model.calls[0][0]
            ],
            ensure_ascii=False,
        )
        self.assertIn("invoice.xlsx", model_messages)
        self.assertNotIn(str(internal_path), model_messages)
        self.assertNotIn("stored_path", model_messages)

    def test_attachment_projection_rejects_unsupported_public_extension(self) -> None:
        attachment = StoredAttachment(
            attachment_id=ATTACHMENT_ID,
            thread_id=THREAD_ID,
            original_name="payload.exe",
            stored_path=self.tool_context.inputs_dir / "payload.exe",
            size_bytes=123,
            sha256="e" * 64,
            document_type="unknown",
            created_at="2026-08-14T00:00:00Z",
        )

        with self.assertRaises(ValueError):
            AgentAttachment.from_stored_attachment(attachment)

    def test_invalid_execution_arguments_are_rejected_without_execution(self) -> None:
        context = self._context_with_document_types(
            {ATTACHMENT_ID: "invoice", REFERENCE_ID: "reference"}
        )
        model = _ScriptedModel(
            (
                _reply(
                    JESSCA_PROPOSAL_NAME,
                    arguments={
                        "invoice_attachment_ids": [ATTACHMENT_ID],
                    },
                ),
            )
        )

        outcome = self._orchestrator(model).run(context, self.events.append)

        self.assertEqual("failed", outcome.status)
        self.assertEqual("tool_call_rejected", outcome.error_code)
        self.assertEqual(0, self.execution_call_count)

    def test_frozen_plan_arguments_reject_dict_descriptor_bypass_and_stay_serializable(self) -> None:
        context = self._context_with_document_types(
            {ATTACHMENT_ID: "invoice", REFERENCE_ID: "reference"}
        )
        model = _ScriptedModel(
            (
                _reply(
                    JESSCA_PROPOSAL_NAME,
                    arguments={
                        "invoice_attachment_ids": [ATTACHMENT_ID],
                        "reference_attachment_id": REFERENCE_ID,
                        "tc_invoice_attachment_ids": [],
                    },
                ),
            )
        )
        outcome = self._orchestrator(model).run(context, self.events.append)
        original_json = outcome.plan.model_dump_json()

        with self.assertRaises(TypeError):
            dict.__setitem__(
                outcome.plan.arguments,
                "reference_attachment_id",
                ATTACHMENT_ID,
            )

        self.assertEqual(REFERENCE_ID, outcome.plan.arguments["reference_attachment_id"])
        self.assertEqual(original_json, outcome.plan.model_dump_json())
        dumped_arguments = outcome.plan.model_dump(mode="json")["arguments"]
        self.assertEqual(REFERENCE_ID, dumped_arguments["reference_attachment_id"])

    def test_deadline_after_sixth_read_only_tool_wins_over_turn_limit(self) -> None:
        call = _reply(
            "classify_business_files",
            arguments={"attachment_ids": [ATTACHMENT_ID]},
        )
        model = _ScriptedModel((call, call, call, call, call, call))

        outcome = self._orchestrator(
            model,
            clock=lambda: 20.0 if self.read_only_call_count >= 6 else 0.0,
        ).run(self.read_only_context, self.events.append)

        self.assertEqual(6, self.read_only_call_count)
        self.assertEqual("failed", outcome.status)
        self.assertEqual("analysis_timeout", outcome.error_code)
        self.assertIn("tool_traces", outcome.model_dump(mode="json"))
        self.assertEqual(6, len(outcome.tool_traces))
        self.assertTrue(all(trace.status == "succeeded" for trace in outcome.tool_traces))

    def test_action_arguments_reject_non_json_nonfinite_deep_or_large_values(self) -> None:
        deeply_nested: object = "leaf"
        for _ in range(8):
            deeply_nested = {"nested": deeply_nested}
        invalid_arguments = (
            {"path": Path("internal.xlsx")},
            {"url": urlparse("https://model.invalid/api")},
            {"value": float("nan")},
            {"value": float("inf")},
            {"value": deeply_nested},
            {"items": list(range(101))},
        )

        for arguments in invalid_arguments:
            with self.subTest(value_type=type(next(iter(arguments.values()))).__name__):
                with self.assertRaises(ValueError):
                    CallToolAction(
                        action="call_tool",
                        tool_name="classify_business_files",
                        arguments=arguments,
                    )


if __name__ == "__main__":
    unittest.main()

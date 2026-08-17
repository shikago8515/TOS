from __future__ import annotations

from pathlib import Path
from typing import Annotated, Literal, Mapping, Self

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator


DocumentType = Literal["invoice", "reference", "packing_list", "tc_invoice", "unknown"]
ToolSideEffect = Literal["read_only", "execution"]
ToolName = Literal[
    "classify_business_files",
    "inspect_excel_structure",
    "inspect_pdf_document_type",
    "preview_jessca_requirements",
    "execute_jessca_invoice_check",
]
ToolCallStatus = Literal["pending", "succeeded", "failed"]
AgentEventType = Literal[
    "thread_created",
    "attachment_added",
    "attachment_classified",
    "message_appended",
    "run_created",
    "analysis_started",
    "analysis_resumed",
    "needs_input",
    "plan_saved",
    "confirmation_challenge_issued",
    "plan_confirmed",
    "run_started",
    "run_succeeded",
    "run_failed",
    "run_cancelled",
    "run_interrupted",
    "tool_call_appended",
    "tool_call_finished",
    "artifact_added",
]
MessageRole = Literal["user", "assistant", "system", "tool"]
TaskRunStatus = Literal[
    "collecting",
    "analyzing",
    "needs_input",
    "awaiting_confirmation",
    "running",
    "succeeded",
    "failed",
    "interrupted",
    "cancelled",
]
ClassificationNote = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]


class _FrozenRecord(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    @model_validator(mode="after")
    def _freeze_nested_audit_values(self) -> Self:
        """冻结审计 JSON，避免 frozen 模型中的嵌套映射仍可被原地修改。"""

        for field_name in ("normalized_arguments", "observation", "payload"):
            value = getattr(self, field_name, None)
            if value is not None:
                object.__setattr__(self, field_name, _freeze_json_mapping(value))
        return self


class _FrozenJsonDict(dict[str, object]):
    """可由标准 JSON 编码器处理、但拒绝所有原地修改的字典。"""

    def __init__(self, values: Mapping[str, object]) -> None:
        dict.__init__(self, values)

    def __setitem__(self, key: str, value: object) -> None:
        raise TypeError("冻结 JSON 映射不能修改。")

    def __delitem__(self, key: str) -> None:
        raise TypeError("冻结 JSON 映射不能修改。")

    def __ior__(self, other: object) -> _FrozenJsonDict:
        raise TypeError("冻结 JSON 映射不能修改。")

    def clear(self) -> None:
        raise TypeError("冻结 JSON 映射不能修改。")

    def pop(self, key: str, default: object = None) -> object:
        raise TypeError("冻结 JSON 映射不能修改。")

    def popitem(self) -> tuple[str, object]:
        raise TypeError("冻结 JSON 映射不能修改。")

    def setdefault(self, key: str, default: object = None) -> object:
        raise TypeError("冻结 JSON 映射不能修改。")

    def update(self, *args: object, **kwargs: object) -> None:
        raise TypeError("冻结 JSON 映射不能修改。")


def _freeze_json_mapping(value: Mapping[str, object]) -> Mapping[str, object]:
    return _FrozenJsonDict({key: _freeze_json_value(item) for key, item in value.items()})


def _freeze_json_value(value: object) -> object:
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, Mapping):
        return _freeze_json_mapping(value)
    if isinstance(value, (list, tuple)):
        return tuple(_freeze_json_value(item) for item in value)
    raise ValueError("审计 JSON 仅支持对象、数组和标量。")


class AgentThread(_FrozenRecord):
    thread_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    title: str = Field(min_length=1, max_length=500)
    created_at: str
    updated_at: str


class AgentThreadSummary(_FrozenRecord):
    thread_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    title: str = Field(min_length=1, max_length=500)
    updated_at: str = Field(min_length=1, max_length=64)
    latest_run_status: TaskRunStatus | None = None


class AgentMessage(_FrozenRecord):
    message_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    thread_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    role: MessageRole
    content: str = Field(min_length=1, max_length=10_000)
    attachment_ids: tuple[str, ...] = Field(default=(), max_length=100)
    created_at: str


class StoredAttachment(_FrozenRecord):
    attachment_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    thread_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    original_name: str = Field(min_length=1, max_length=255)
    stored_path: Path
    size_bytes: int = Field(ge=0, le=1_073_741_824)
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    document_type: DocumentType = "unknown"
    classification_confidence: float | None = Field(default=None, ge=0, le=1)
    classification_evidence: tuple[ClassificationNote, ...] = Field(default=(), max_length=20)
    classification_warnings: tuple[ClassificationNote, ...] = Field(default=(), max_length=20)
    created_at: str


class AttachmentClassification(_FrozenRecord):
    attachment_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    document_type: DocumentType
    confidence: float = Field(ge=0, le=1)
    evidence: tuple[ClassificationNote, ...] = Field(default=(), max_length=20)
    warnings: tuple[ClassificationNote, ...] = Field(default=(), max_length=20)


class PlanSnapshot(_FrozenRecord):
    plan_version: int = Field(ge=1)
    tool_name: ToolName
    attachment_ids: tuple[str, ...] = Field(default=(), max_length=100)
    input_digest: str = Field(pattern=r"^[0-9a-f]{64}$")
    normalized_arguments: Mapping[str, object] = Field(default_factory=dict)
    steps: tuple[str, ...] = Field(default=(), max_length=100)
    expected_artifacts: tuple[str, ...] = Field(default=(), max_length=100)
    warnings: tuple[str, ...] = Field(default=(), max_length=100)


class TaskRun(_FrozenRecord):
    run_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    thread_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    message_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    goal: str = Field(min_length=1, max_length=10_000)
    attachment_ids: tuple[str, ...] = Field(default=(), max_length=100)
    status: TaskRunStatus
    plan_version: int = Field(ge=0)
    current_plan: PlanSnapshot | None = None
    created_at: str
    updated_at: str


class ToolCallRecord(_FrozenRecord):
    tool_call_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    run_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    tool_name: ToolName
    side_effect: ToolSideEffect
    normalized_arguments: Mapping[str, object] = Field(default_factory=dict)
    status: ToolCallStatus
    observation: Mapping[str, object] | None = None
    created_at: str
    finished_at: str | None = None


class ArtifactRecord(_FrozenRecord):
    artifact_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    run_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    safe_name: str = Field(min_length=1, max_length=255)
    stored_path: Path
    size_bytes: int = Field(ge=0, le=1_073_741_824)
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    created_at: str


class AgentEvent(_FrozenRecord):
    event_id: int = Field(ge=1)
    thread_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    run_id: str | None = Field(default=None, pattern=r"^[a-f0-9]{32}$")
    event_type: AgentEventType
    payload: Mapping[str, object] = Field(default_factory=dict)
    created_at: str


class ConfirmationChallenge(_FrozenRecord):
    run_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    plan_version: int = Field(ge=1)
    confirmation_token: str = Field(min_length=1)

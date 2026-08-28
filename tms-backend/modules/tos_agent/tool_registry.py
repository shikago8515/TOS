"""受监督 Agent 的封闭工具注册中心与文件访问边界。"""

from __future__ import annotations

import json
import math
import os
import re
import stat
import unicodedata
import warnings
from collections.abc import Callable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from itertools import product
from pathlib import Path
from types import MappingProxyType
from typing import Annotated, Literal, Self, TypeAlias, cast
from urllib.parse import unquote

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_serializer,
    field_validator,
    model_validator,
)
from pydantic.json_schema import PydanticJsonSchemaWarning
from modules.tos_agent.file_intelligence import (
    UnsupportedAttachmentError,
    classify_attachments,
    inspect_excel_structure,
    inspect_pdf_document_type,
)
from modules.tos_agent.schemas import (
    AttachmentClassification,
    DocumentType,
    StoredAttachment,
    ToolName,
    ToolSideEffect,
)
from utils.request_identity import DataScope


UNKNOWN_TOOL_MESSAGE = "工具不存在或不可用。"
INVALID_ARGUMENTS_MESSAGE = "工具参数不合法。"
PERMISSION_MESSAGE = "该工具需要人工确认，不能通过只读接口调用。"
INVALID_ATTACHMENT_MESSAGE = "附件标识、分类或文件不可用。"
INVALID_OUTPUT_DIRECTORY_MESSAGE = "输出目录不可用。"
READ_ONLY_EXECUTION_MESSAGE = "工具执行失败，请稍后重试。"
INVALID_RESULT_MESSAGE = "工具返回了无效结果。"
INVALID_SCHEMA_MESSAGE = "工具 schema 不合法。"

_APPROVED_TOOL_NAMES: tuple[ToolName, ...] = (
    "classify_business_files",
    "inspect_excel_structure",
    "inspect_pdf_document_type",
    "preview_jessca_requirements",
    "execute_jessca_invoice_check",
)
_EXECUTION_TOOL_NAME: ToolName = "execute_jessca_invoice_check"
_ATTACHMENT_ID_PATTERN = re.compile(r"^[a-f0-9]{32}$")
_FORBIDDEN_DETAILS_KEYS = frozenset(
    {
        "path",
        "file_path",
        "internal_path",
        "original_name",
        "exception",
        "traceback",
        "raw_text",
        "content",
    }
)
_SENSITIVE_OBSERVATION_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"(?<![A-Za-z0-9])[A-Za-z]:[\\/]+"),
    re.compile(r"(?<![\\/])(?:\\\\|//)[^\s\\/]+[\\/][^\s\\/]+"),
    re.compile(r"https?://", re.IGNORECASE),
    re.compile(
        r"(?<![A-Za-z0-9._-])(?:bearer|token|api(?:[\s_-]*key)|secret)"
        r"(?![A-Za-z0-9._-])",
        re.IGNORECASE,
    ),
)
_POSIX_PATH_CANDIDATE_PATTERN = re.compile(r"(?<![A-Za-z0-9_])/(?!/)[^\s\\]+")
_POSIX_FILE_EXTENSION_PATTERN = re.compile(
    r"\.(?:csv|db|docx|js|json|log|mjs|pdf|py|sqlite|ts|txt|vue|xls|xlsm|xlsx|zip)"
    r"(?![A-Za-z0-9])",
    re.IGNORECASE,
)
_TYPICAL_POSIX_ROOTS = frozenset(
    {
        "app",
        "dev",
        "etc",
        "home",
        "media",
        "mnt",
        "opt",
        "private",
        "proc",
        "root",
        "run",
        "srv",
        "sys",
        "tmp",
        "usr",
        "var",
        "workspace",
    }
)
_DEFAULT_IGNORABLE_RANGES: tuple[tuple[int, int], ...] = (
    (0x115F, 0x1160),
    (0x2060, 0x206F),
    (0x3164, 0x3164),
    (0xFFA0, 0xFFA0),
    (0xFFF0, 0xFFF8),
    (0xE0000, 0xE0FFF),
)
_MAX_PERCENT_DECODE_PASSES = 3
_MAX_ARGUMENT_DEPTH = 8
_MAX_ARGUMENT_CONTAINER_ITEMS = 200
_MAX_ARGUMENT_NODES = 1_000
_MAX_ARGUMENT_TEXT_LENGTH = 2_000
_MAX_ARGUMENT_TOTAL_TEXT_LENGTH = 32_768
_MAX_ARGUMENT_KEY_LENGTH = 100
_MAX_ARGUMENT_INTEGER = 9_007_199_254_740_991
_MAX_SCHEMA_PROPERTIES = 20
_MAX_SCHEMA_FIELD_CANDIDATES = 8
_MAX_SCHEMA_MODEL_PROBES = 512
_SUPPORTED_SCHEMA_PATTERN = r"^[a-f0-9]{32}$"
AttachmentId = Annotated[
    str,
    StringConstraints(pattern=r"^[a-f0-9]{32}$"),
]


class ToolRegistryError(ValueError):
    """所有可公开映射为受控错误的 Tool Registry 异常基类。"""


class ToolArgumentsError(ToolRegistryError):
    """模型提交的工具名、参数或附件引用不合法。"""


class ToolPermissionError(ToolRegistryError):
    """工具副作用等级不允许当前入口执行。"""


class ToolExecutionError(ToolRegistryError):
    """工具执行失败，异常细节不得暴露给模型或用户。"""


class ToolResultError(ToolRegistryError):
    """工具 handler 返回值不符合受控输出 schema。"""


class _ToolModel(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class ToolArtifact(_ToolModel):
    """可公开的产物元数据，不包含服务端路径。"""

    safe_name: str = Field(min_length=1, max_length=255)
    extension: Literal[".xlsx", ".xlsm"]
    size_bytes: int = Field(ge=0, le=1_073_741_824)

    @model_validator(mode="after")
    def _validate_safe_name(self) -> Self:
        candidate = Path(self.safe_name)
        if (
            self.safe_name in {".", ".."}
            or "/" in self.safe_name
            or "\\" in self.safe_name
            or ":" in self.safe_name
            or candidate.is_absolute()
            or candidate.name != self.safe_name
            or candidate.suffix.lower() != self.extension
        ):
            raise ValueError("产物文件名不合法。")
        return self


class _FrozenJsonMapping(Mapping[str, object]):
    """仅以不可变 tuple 保存 JSON mapping，不保留可被 descriptor 绕过的 dict。"""

    __slots__ = ("_items",)

    def __init__(self, values: Mapping[str, object]) -> None:
        object.__setattr__(self, "_items", tuple(values.items()))

    def __setattr__(self, name: str, value: object) -> None:
        del name, value
        raise TypeError("工具观测详情不能修改。")

    def __delattr__(self, name: str) -> None:
        del name
        raise TypeError("工具观测详情不能修改。")

    def __getitem__(self, key: str) -> object:
        for item_key, item_value in self._items:
            if item_key == key:
                return item_value
        raise KeyError(key)

    def __iter__(self) -> Iterator[str]:
        return (key for key, _ in self._items)

    def __len__(self) -> int:
        return len(self._items)


class ToolObservation(_ToolModel):
    """只允许受控摘要、结构化详情和产物元数据进入 Agent 上下文。"""

    tool_name: ToolName
    summary: str = Field(min_length=1, max_length=500)
    details: Mapping[str, object] = Field(default_factory=dict)
    artifacts: tuple[ToolArtifact, ...] = Field(default=(), max_length=20)

    @field_validator("summary")
    @classmethod
    def _validate_summary(cls, value: str) -> str:
        _validate_observation_text(value)
        return value

    @field_validator("details", mode="before")
    @classmethod
    def _validate_details(cls, value: object) -> dict[str, object]:
        normalized = _normalize_safe_json(value, depth=0)
        if not isinstance(normalized, dict):
            raise ValueError("工具详情必须是 JSON 对象。")
        return normalized

    @field_serializer("details")
    def _serialize_details(self, value: Mapping[str, object]) -> dict[str, object]:
        serialized = _thaw_safe_json(value)
        if not isinstance(serialized, dict):
            raise ValueError("工具详情必须是 JSON 对象。")
        return serialized

    @model_validator(mode="after")
    def _freeze_details(self) -> Self:
        frozen_details = _freeze_safe_json(self.details)
        if not isinstance(frozen_details, _FrozenJsonMapping):
            raise ValueError("工具详情必须是 JSON 对象。")
        object.__setattr__(self, "details", frozen_details)
        return self

    def to_model_message(self) -> str:
        """从干净数据重校验后序列化，防止污染的历史观测回注模型。"""

        try:
            observation = type(self).model_validate(self.model_dump(mode="python"))
        except Exception:
            raise ToolResultError(INVALID_RESULT_MESSAGE) from None
        return json.dumps(
            observation.model_dump(mode="json"),
            ensure_ascii=False,
            separators=(",", ":"),
        )


class ToolModelSpec(_ToolModel):
    """暴露给模型的工具定义；不包含 Python handler 或内部类路径。"""

    name: ToolName
    display_name: str = Field(min_length=1, max_length=100)
    side_effect: ToolSideEffect
    requires_confirmation: bool
    input_schema: dict[str, object]
    output_schema: dict[str, object]


class ClassifyBusinessFilesArguments(_ToolModel):
    attachment_ids: tuple[AttachmentId, ...] = Field(min_length=1, max_length=100)


class InspectAttachmentArguments(_ToolModel):
    attachment_id: AttachmentId


class PreviewJesscaRequirementsArguments(_ToolModel):
    attachment_ids: tuple[AttachmentId, ...] = Field(min_length=1, max_length=100)


@dataclass(frozen=True)
class ToolContext:
    """一次 Run 可访问的附件表，以及输入/输出目录安全边界。"""

    run_id: str
    attachments: Mapping[str, StoredAttachment]
    classifications: Mapping[str, AttachmentClassification]
    inputs_dir: Path
    output_dir: Path
    data_scope: DataScope | None = None

    def __post_init__(self) -> None:
        inputs_dir = _resolve_controlled_directory(self.inputs_dir, INVALID_ATTACHMENT_MESSAGE)
        run_root = inputs_dir.parent
        output_dir = _resolve_controlled_directory(
            self.output_dir,
            INVALID_OUTPUT_DIRECTORY_MESSAGE,
            containment_root=run_root,
        )
        object.__setattr__(self, "inputs_dir", inputs_dir)
        object.__setattr__(self, "output_dir", output_dir)
        object.__setattr__(self, "attachments", MappingProxyType(dict(self.attachments)))
        object.__setattr__(self, "classifications", MappingProxyType(dict(self.classifications)))

    def require_path(
        self,
        attachment_id: str,
        *,
        expected_type: DocumentType,
    ) -> Path:
        """只以 Attachment ID 查表，并同时校验持久化分类和输入目录边界。"""

        attachment, resolved_path = self._require_attachment(attachment_id)
        classification = self.classifications.get(attachment_id)
        if classification is None or classification.attachment_id != attachment.attachment_id:
            raise ToolArgumentsError(INVALID_ATTACHMENT_MESSAGE)
        if classification.document_type == "packing_list" and expected_type == "tc_invoice":
            raise ToolArgumentsError("Packing List 不能作为 TC Invoice。")
        if (
            classification.document_type == "unknown"
            or classification.document_type != expected_type
        ):
            raise ToolArgumentsError(INVALID_ATTACHMENT_MESSAGE)
        return resolved_path

    def require_paths(
        self,
        attachment_ids: Sequence[str],
        *,
        expected_type: DocumentType,
    ) -> tuple[Path, ...]:
        """批量解析同一业务类型的附件，并拒绝重复引用。"""

        normalized_ids = tuple(attachment_ids)
        if len(normalized_ids) != len(set(normalized_ids)):
            raise ToolArgumentsError(INVALID_ARGUMENTS_MESSAGE)
        return tuple(
            self.require_path(attachment_id, expected_type=expected_type)
            for attachment_id in normalized_ids
        )

    def require_attachment(self, attachment_id: str) -> StoredAttachment:
        """供只读识别工具获取已完成路径边界校验的附件记录。"""

        attachment, _ = self._require_attachment(attachment_id)
        return attachment

    def require_classification(self, attachment_id: str) -> AttachmentClassification:
        """读取与当前附件一致的持久化分类，不接受模型自报类型。"""

        attachment, _ = self._require_attachment(attachment_id)
        classification = self.classifications.get(attachment_id)
        if classification is None or classification.attachment_id != attachment.attachment_id:
            raise ToolArgumentsError(INVALID_ATTACHMENT_MESSAGE)
        return classification

    def _require_attachment(self, attachment_id: str) -> tuple[StoredAttachment, Path]:
        if not isinstance(attachment_id, str) or _ATTACHMENT_ID_PATTERN.fullmatch(attachment_id) is None:
            raise ToolArgumentsError(INVALID_ATTACHMENT_MESSAGE)
        attachment = self.attachments.get(attachment_id)
        if attachment is None or attachment.attachment_id != attachment_id:
            raise ToolArgumentsError(INVALID_ATTACHMENT_MESSAGE)

        raw_path = Path(attachment.stored_path)
        try:
            # symlink 即使当前指向边界内文件也不是上传阶段持久化的真实普通文件。
            if raw_path.is_symlink():
                raise ToolArgumentsError(INVALID_ATTACHMENT_MESSAGE)
            resolved_path = raw_path.resolve(strict=True)
            resolved_path.relative_to(self.inputs_dir)
            if not resolved_path.is_file():
                raise ToolArgumentsError(INVALID_ATTACHMENT_MESSAGE)
        except ToolArgumentsError:
            raise
        except (OSError, RuntimeError, ValueError, TypeError):
            raise ToolArgumentsError(INVALID_ATTACHMENT_MESSAGE) from None
        return attachment, resolved_path


ToolHandler: TypeAlias = Callable[[ToolContext, BaseModel], object]


@dataclass(frozen=True)
class ToolDefinition:
    name: ToolName
    display_name: str
    side_effect: ToolSideEffect
    input_model: type[BaseModel]
    output_model: type[BaseModel]
    requires_confirmation: bool
    handler: ToolHandler

    def model_spec(self) -> ToolModelSpec:
        return ToolModelSpec(
            name=self.name,
            display_name=self.display_name,
            side_effect=self.side_effect,
            requires_confirmation=self.requires_confirmation,
            input_schema=_safe_model_json_schema(self.input_model),
            output_schema=_safe_model_json_schema(self.output_model),
        )


class ToolRegistry:
    """按批准名称封闭注册，并严格区分只读与需确认执行工具。"""

    def __init__(self, definitions: Sequence[ToolDefinition]) -> None:
        registered: dict[str, ToolDefinition] = {}
        approved_names = set(_APPROVED_TOOL_NAMES)
        for definition in definitions:
            if definition.name not in approved_names or definition.name in registered:
                raise ValueError("工具注册定义不合法。")
            is_execution_tool = definition.name == _EXECUTION_TOOL_NAME
            if is_execution_tool != (
                definition.side_effect == "execution" and definition.requires_confirmation
            ):
                raise ValueError("工具副作用定义不合法。")
            if not is_execution_tool and (
                definition.side_effect != "read_only" or definition.requires_confirmation
            ):
                raise ValueError("工具副作用定义不合法。")
            registered[definition.name] = definition
        self._definitions = MappingProxyType(registered)

    def read_only_model_specs(self) -> tuple[ToolModelSpec, ...]:
        return tuple(
            definition.model_spec()
            for definition in self._definitions.values()
            if definition.side_effect == "read_only" and not definition.requires_confirmation
        )

    def execution_model_specs(self) -> tuple[ToolModelSpec, ...]:
        return tuple(
            definition.model_spec()
            for definition in self._definitions.values()
            if definition.side_effect == "execution" and definition.requires_confirmation
        )

    def normalize_read_only_arguments(
        self,
        name: str,
        arguments: Mapping[str, object],
    ) -> Mapping[str, object]:
        """校验只读工具参数并返回不触发 handler 的规范 JSON mapping。"""

        _, _, normalized = self._validate_read_only_arguments(name, arguments)
        return normalized

    def execute_read_only(
        self,
        name: str,
        arguments: Mapping[str, object],
        context: ToolContext,
    ) -> ToolObservation:
        _, observation = self.execute_read_only_with_normalized_arguments(
            name,
            arguments,
            context,
        )
        return observation

    def execute_read_only_with_normalized_arguments(
        self,
        name: str,
        arguments: Mapping[str, object],
        context: ToolContext,
    ) -> tuple[Mapping[str, object], ToolObservation]:
        """单次校验只读参数，以同一模型执行并返回规范化参数和观测。"""

        definition, validated, normalized = self._validate_read_only_arguments(
            name,
            arguments,
        )
        try:
            raw_observation = definition.handler(context, validated)
        except ToolRegistryError:
            raise
        except Exception:
            raise ToolExecutionError(READ_ONLY_EXECUTION_MESSAGE) from None
        try:
            clean_observation = (
                raw_observation.model_dump(mode="python")
                if isinstance(raw_observation, BaseModel)
                else raw_observation
            )
            observation = definition.output_model.model_validate(clean_observation)
        except Exception:
            raise ToolResultError(INVALID_RESULT_MESSAGE) from None
        if not isinstance(observation, ToolObservation):
            raise ToolResultError(INVALID_RESULT_MESSAGE)
        if observation.tool_name != definition.name:
            raise ToolResultError(INVALID_RESULT_MESSAGE)
        return normalized, observation

    def _validate_read_only_arguments(
        self,
        name: str,
        arguments: Mapping[str, object],
    ) -> tuple[ToolDefinition, BaseModel, dict[str, object]]:
        definition = self._require(name)
        if definition.side_effect != "read_only" or definition.requires_confirmation:
            raise ToolPermissionError(PERMISSION_MESSAGE)
        try:
            validated, normalized_output = _validate_and_normalize_model_arguments(
                definition.input_model,
                arguments,
            )
        except Exception:
            raise ToolArgumentsError(INVALID_ARGUMENTS_MESSAGE) from None
        return definition, validated, normalized_output

    def get_execution_tool(self, name: str) -> ToolDefinition:
        definition = self._require(name)
        if definition.side_effect != "execution" or not definition.requires_confirmation:
            raise ToolPermissionError("该工具不是可确认的执行工具。")
        return definition

    def _require(self, name: str) -> ToolDefinition:
        if not isinstance(name, str):
            raise ToolArgumentsError(UNKNOWN_TOOL_MESSAGE)
        definition = self._definitions.get(name)
        if definition is None:
            raise ToolArgumentsError(UNKNOWN_TOOL_MESSAGE)
        return definition


def build_registry(
    handlers: Mapping[str, ToolHandler] | None = None,
) -> ToolRegistry:
    """构建且仅构建第一阶段批准的四个只读工具和一个执行工具。"""

    supplied_handlers = dict(handlers or {})
    if any(name not in _APPROVED_TOOL_NAMES for name in supplied_handlers):
        raise ValueError("工具 handler 覆盖不合法。")

    from modules.tos_agent.jessca_tool import JesscaExecutionArguments

    defaults: dict[ToolName, ToolHandler] = {
        "classify_business_files": _classify_business_files,
        "inspect_excel_structure": _inspect_excel,
        "inspect_pdf_document_type": _inspect_pdf,
        "preview_jessca_requirements": _preview_jessca_requirements,
        "execute_jessca_invoice_check": _unconfigured_execution_handler,
    }
    for supplied_name, supplied_handler in supplied_handlers.items():
        defaults[cast(ToolName, supplied_name)] = supplied_handler

    definitions = (
        ToolDefinition(
            name="classify_business_files",
            display_name="识别业务文件",
            side_effect="read_only",
            input_model=ClassifyBusinessFilesArguments,
            output_model=ToolObservation,
            requires_confirmation=False,
            handler=defaults["classify_business_files"],
        ),
        ToolDefinition(
            name="inspect_excel_structure",
            display_name="检查 Excel 结构",
            side_effect="read_only",
            input_model=InspectAttachmentArguments,
            output_model=ToolObservation,
            requires_confirmation=False,
            handler=defaults["inspect_excel_structure"],
        ),
        ToolDefinition(
            name="inspect_pdf_document_type",
            display_name="检查 PDF 文档类型",
            side_effect="read_only",
            input_model=InspectAttachmentArguments,
            output_model=ToolObservation,
            requires_confirmation=False,
            handler=defaults["inspect_pdf_document_type"],
        ),
        ToolDefinition(
            name="preview_jessca_requirements",
            display_name="预览 Jessca 材料要求",
            side_effect="read_only",
            input_model=PreviewJesscaRequirementsArguments,
            output_model=ToolObservation,
            requires_confirmation=False,
            handler=defaults["preview_jessca_requirements"],
        ),
        ToolDefinition(
            name="execute_jessca_invoice_check",
            display_name="执行 Jessca 发票核对",
            side_effect="execution",
            input_model=JesscaExecutionArguments,
            output_model=ToolObservation,
            requires_confirmation=True,
            handler=defaults["execute_jessca_invoice_check"],
        ),
    )
    return ToolRegistry(definitions)


build_tool_registry = build_registry


def _classify_business_files(
    context: ToolContext,
    arguments: BaseModel,
) -> ToolObservation:
    validated = ClassifyBusinessFilesArguments.model_validate(arguments)
    attachments = tuple(
        context.require_attachment(attachment_id)
        for attachment_id in validated.attachment_ids
    )
    classifications = classify_attachments(attachments)
    return ToolObservation(
        tool_name="classify_business_files",
        summary="已完成业务文件类型识别。",
        details={
            "classifications": [
                {
                    "attachment_id": classification.attachment_id,
                    "document_type": classification.document_type,
                    "confidence": classification.confidence,
                    "evidence": list(classification.evidence),
                    "warnings": list(classification.warnings),
                }
                for classification in classifications
            ]
        },
    )


def _inspect_excel(context: ToolContext, arguments: BaseModel) -> ToolObservation:
    validated = InspectAttachmentArguments.model_validate(arguments)
    attachment = context.require_attachment(validated.attachment_id)
    try:
        observation = inspect_excel_structure(attachment)
    except UnsupportedAttachmentError:
        raise ToolArgumentsError(INVALID_ARGUMENTS_MESSAGE) from None
    return ToolObservation(
        tool_name="inspect_excel_structure",
        summary="已完成 Excel 安全结构检查。",
        details=observation.as_safe_mapping(),
    )


def _inspect_pdf(context: ToolContext, arguments: BaseModel) -> ToolObservation:
    validated = InspectAttachmentArguments.model_validate(arguments)
    attachment = context.require_attachment(validated.attachment_id)
    try:
        observation = inspect_pdf_document_type(attachment)
    except UnsupportedAttachmentError:
        raise ToolArgumentsError(INVALID_ARGUMENTS_MESSAGE) from None
    return ToolObservation(
        tool_name="inspect_pdf_document_type",
        summary="已完成 PDF 安全文档类型检查。",
        details=observation.as_safe_mapping(),
    )


def _preview_jessca_requirements(
    context: ToolContext,
    arguments: BaseModel,
) -> ToolObservation:
    validated = PreviewJesscaRequirementsArguments.model_validate(arguments)
    if len(validated.attachment_ids) != len(set(validated.attachment_ids)):
        raise ToolArgumentsError(INVALID_ARGUMENTS_MESSAGE)
    counts: dict[str, int] = {
        "invoice": 0,
        "reference": 0,
        "packing_list": 0,
        "tc_invoice": 0,
        "unknown": 0,
    }
    for attachment_id in validated.attachment_ids:
        classification = context.require_classification(attachment_id)
        counts[classification.document_type] += 1
    ready = counts["invoice"] >= 1 and counts["reference"] == 1 and counts["unknown"] == 0
    return ToolObservation(
        tool_name="preview_jessca_requirements",
        summary="Jessca 材料要求已预览。",
        details={
            "ready": ready,
            "counts": counts,
            "requirements": {
                "invoice": "至少 1 个",
                "reference": "恰好 1 个",
                "tc_invoice": "可选 0..N 个",
            },
        },
    )


def _unconfigured_execution_handler(
    context: ToolContext,
    arguments: BaseModel,
) -> ToolObservation:
    del context, arguments
    raise ToolExecutionError(READ_ONLY_EXECUTION_MESSAGE)


def _resolve_controlled_directory(
    path: Path,
    error_message: str,
    *,
    containment_root: Path | None = None,
) -> Path:
    candidate = Path(os.path.abspath(Path(path)))
    try:
        if _is_reparse_boundary(candidate):
            raise ToolArgumentsError(error_message)
        resolved = candidate.resolve(strict=True)
        if not resolved.is_dir():
            raise ToolArgumentsError(error_message)
        if containment_root is not None:
            lexical_relative = candidate.relative_to(containment_root)
            resolved.relative_to(containment_root)
            if not lexical_relative.parts:
                raise ToolArgumentsError(error_message)

            # junction 可位于 output_dir 的任意祖先段，不能只检查最后一级目录。
            current = containment_root
            for part in lexical_relative.parts:
                current = current / part
                if _is_reparse_boundary(current):
                    raise ToolArgumentsError(error_message)
        return resolved
    except ToolArgumentsError:
        raise
    except (OSError, RuntimeError, ValueError, TypeError):
        raise ToolArgumentsError(error_message) from None


def _is_reparse_boundary(path: Path) -> bool:
    """同时识别 Unix symlink、Windows junction 和其他 reparse point。"""

    try:
        if path.is_symlink():
            return True
        is_junction = getattr(path, "is_junction", None)
        if callable(is_junction) and is_junction():
            return True
        file_attributes = getattr(path.lstat(), "st_file_attributes", 0)
        reparse_flag = getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0)
        return bool(reparse_flag and file_attributes & reparse_flag)
    except (OSError, RuntimeError, TypeError):
        return True


@dataclass
class _ArgumentJsonBudget:
    nodes: int = 0
    text_length: int = 0


def _normalize_argument_json(
    value: object,
    *,
    depth: int,
    budget: _ArgumentJsonBudget,
) -> object:
    """将工具参数复制成有界 JSON，拒绝 Path、非有限数等隐式转换。"""

    if depth > _MAX_ARGUMENT_DEPTH:
        raise ValueError("工具参数层级过深。")
    budget.nodes += 1
    if budget.nodes > _MAX_ARGUMENT_NODES:
        raise ValueError("工具参数节点过多。")
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, int):
        if abs(value) > _MAX_ARGUMENT_INTEGER:
            raise ValueError("工具参数整数越界。")
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError("工具参数包含无效数字。")
        return value
    if isinstance(value, str):
        if len(value) > _MAX_ARGUMENT_TEXT_LENGTH:
            raise ValueError("工具参数文本过长。")
        budget.text_length += len(value)
        if budget.text_length > _MAX_ARGUMENT_TOTAL_TEXT_LENGTH:
            raise ValueError("工具参数文本总量过大。")
        return value
    if isinstance(value, Mapping):
        if len(value) > _MAX_ARGUMENT_CONTAINER_ITEMS:
            raise ValueError("工具参数字段过多。")
        normalized_mapping: dict[str, object] = {}
        for key, item in value.items():
            if not isinstance(key, str) or not key or len(key) > _MAX_ARGUMENT_KEY_LENGTH:
                raise ValueError("工具参数字段名不合法。")
            budget.text_length += len(key)
            if budget.text_length > _MAX_ARGUMENT_TOTAL_TEXT_LENGTH:
                raise ValueError("工具参数文本总量过大。")
            normalized_mapping[key] = _normalize_argument_json(
                item,
                depth=depth + 1,
                budget=budget,
            )
        return normalized_mapping
    if isinstance(value, (list, tuple)):
        if len(value) > _MAX_ARGUMENT_CONTAINER_ITEMS:
            raise ValueError("工具参数列表过长。")
        return [
            _normalize_argument_json(item, depth=depth + 1, budget=budget)
            for item in value
        ]
    raise ValueError("工具参数包含非 JSON 值。")


def _validate_argument_strings(value: object) -> None:
    """复用 observation 中央扫描，阻止 defaults/validators 生成敏感参数。"""

    if isinstance(value, str):
        _validate_observation_text(value)
        return
    if isinstance(value, Mapping):
        for key, item in value.items():
            _validate_observation_text(key)
            _validate_argument_strings(item)
        return
    if isinstance(value, (list, tuple)):
        for item in value:
            _validate_argument_strings(item)


def _validate_and_normalize_model_arguments(
    model: type[BaseModel],
    arguments: Mapping[str, object],
) -> tuple[BaseModel, dict[str, object]]:
    """用运行时唯一校验路径生成 handler 模型与干净 JSON 参数。"""

    normalized_input = _normalize_argument_json(
        arguments,
        depth=0,
        budget=_ArgumentJsonBudget(),
    )
    if not isinstance(normalized_input, dict):
        raise TypeError("工具参数必须是 JSON 对象。")
    validated = model.model_validate(normalized_input)
    normalized_python_output = _normalize_argument_json(
        validated.model_dump(mode="python"),
        depth=0,
        budget=_ArgumentJsonBudget(),
    )
    if not isinstance(normalized_python_output, dict):
        raise TypeError("工具参数必须是 JSON 对象。")
    _validate_argument_strings(normalized_python_output)
    normalized_output = _normalize_argument_json(
        validated.model_dump(mode="json"),
        depth=0,
        budget=_ArgumentJsonBudget(),
    )
    if not isinstance(normalized_output, dict):
        raise TypeError("工具参数必须是 JSON 对象。")
    _validate_argument_strings(normalized_output)
    return validated, normalized_output


@dataclass
class _SchemaProbeBudget:
    remaining: int = _MAX_SCHEMA_MODEL_PROBES

    def consume(self) -> bool:
        if self.remaining <= 0:
            return False
        self.remaining -= 1
        return True


@dataclass(frozen=True)
class _SchemaFieldProbe:
    field_name: str
    property_name: str
    candidates: tuple[object, ...]


def _safe_model_json_schema(model: type[BaseModel]) -> dict[str, object]:
    """只发布存在安全完整运行时见证的有界 JSON schema。"""

    with warnings.catch_warnings():
        warnings.simplefilter("ignore", PydanticJsonSchemaWarning)
        raw_schema = model.model_json_schema()
    sanitized_schema = _strip_schema_defaults(raw_schema)
    if not isinstance(sanitized_schema, dict):
        raise ValueError(INVALID_SCHEMA_MESSAGE)
    raw_properties = raw_schema.get("properties")
    properties = sanitized_schema.get("properties")
    if not isinstance(raw_properties, dict) or not isinstance(properties, dict):
        raise ValueError(INVALID_SCHEMA_MESSAGE)
    if (
        len(properties) > _MAX_SCHEMA_PROPERTIES
        or len(model.model_fields) != len(properties)
    ):
        raise ValueError(INVALID_SCHEMA_MESSAGE)
    raw_required = sanitized_schema.get("required", [])
    if not isinstance(raw_required, list) or not all(
        isinstance(item, str) for item in raw_required
    ):
        raise ValueError(INVALID_SCHEMA_MESSAGE)
    required = list(raw_required)
    field_probes: list[_SchemaFieldProbe] = []

    for field_name in model.model_fields:
        property_name = _model_schema_property_name(model, field_name, properties)
        raw_property_schema = raw_properties.get(property_name)
        property_schema = properties.get(property_name)
        if not isinstance(raw_property_schema, dict) or not isinstance(
            property_schema, dict
        ):
            raise ValueError(INVALID_SCHEMA_MESSAGE)
        candidates = _schema_field_candidates(raw_property_schema)
        if not candidates:
            raise ValueError(INVALID_SCHEMA_MESSAGE)
        field_probes.append(
            _SchemaFieldProbe(
                field_name=field_name,
                property_name=property_name,
                candidates=candidates,
            )
        )

    probe_budget = _SchemaProbeBudget()
    if _find_safe_full_model_probe(model, field_probes, probe_budget) is None:
        raise ValueError(INVALID_SCHEMA_MESSAGE)
    has_custom_transform = _model_has_custom_transform(model)

    for field_probe in field_probes:
        field = model.model_fields[field_probe.field_name]
        if field.is_required():
            # 上面的全显式整模型见证已覆盖 required 字段及所有模型级钩子。
            continue
        if has_custom_transform:
            # 自定义变换可让 default 随其它字段变化；只能公开显式输入契约。
            if field_probe.property_name not in required:
                required.append(field_probe.property_name)
            continue
        if field.default_factory is not None and field.default_factory is not dict:
            # 不执行未知 default_factory；显式完整见证允许将其收紧为 required。
            if field_probe.property_name not in required:
                required.append(field_probe.property_name)
            continue
        normalized_default = _find_safe_full_model_probe(
            model,
            field_probes,
            probe_budget,
            omitted_field=field_probe.field_name,
        )
        if normalized_default is None:
            if field_probe.property_name not in required:
                required.append(field_probe.property_name)
            continue
        if field.default_factory is None:
            if field_probe.field_name not in normalized_default:
                if field_probe.property_name not in required:
                    required.append(field_probe.property_name)
                continue
            property_schema = properties[field_probe.property_name]
            if not isinstance(property_schema, dict):
                raise ValueError(INVALID_SCHEMA_MESSAGE)
            property_schema["default"] = normalized_default[field_probe.field_name]

    if required:
        sanitized_schema["required"] = required
    else:
        sanitized_schema.pop("required", None)
    return sanitized_schema


def _model_has_custom_transform(model: type[BaseModel]) -> bool:
    decorators = model.__pydantic_decorators__
    return any(
        (
            decorators.validators,
            decorators.field_validators,
            decorators.root_validators,
            decorators.field_serializers,
            decorators.model_serializers,
            decorators.model_validators,
        )
    )


def _find_safe_full_model_probe(
    model: type[BaseModel],
    field_probes: Sequence[_SchemaFieldProbe],
    budget: _SchemaProbeBudget,
    *,
    omitted_field: str | None = None,
) -> dict[str, object] | None:
    active_probes = tuple(
        field_probe
        for field_probe in field_probes
        if field_probe.field_name != omitted_field
    )
    candidate_groups = tuple(
        field_probe.candidates for field_probe in active_probes
    )
    for candidate_values in product(*candidate_groups):
        if not budget.consume():
            return None
        payload = {
            field_probe.property_name: candidate
            for field_probe, candidate in zip(active_probes, candidate_values, strict=True)
        }
        try:
            _, normalized = _validate_and_normalize_model_arguments(model, payload)
        except Exception:
            continue
        return normalized
    return None


def _model_schema_property_name(
    model: type[BaseModel],
    field_name: str,
    properties: Mapping[str, object],
) -> str:
    field = model.model_fields[field_name]
    for candidate in (field.validation_alias, field.alias, field_name):
        if isinstance(candidate, str) and candidate in properties:
            return candidate
    raise ValueError(INVALID_SCHEMA_MESSAGE)


def _strip_schema_defaults(value: object) -> object:
    if isinstance(value, Mapping):
        sanitized: dict[str, object] = {}
        for key, item in value.items():
            if key == "default":
                continue
            sanitized[key] = _strip_schema_defaults(item)
        return sanitized
    if isinstance(value, (list, tuple)):
        return [_strip_schema_defaults(item) for item in value]
    return value


def _schema_field_candidates(schema: Mapping[str, object]) -> tuple[object, ...]:
    candidates: list[object] = []
    seen: set[str] = set()

    def add_candidate(candidate: object) -> None:
        if len(candidates) >= _MAX_SCHEMA_FIELD_CANDIDATES:
            return
        try:
            normalized = _normalize_argument_json(
                candidate,
                depth=0,
                budget=_ArgumentJsonBudget(),
            )
            marker = json.dumps(
                normalized,
                ensure_ascii=False,
                sort_keys=True,
                separators=(",", ":"),
            )
        except Exception:
            return
        if marker not in seen:
            seen.add(marker)
            candidates.append(normalized)

    def collect(node: Mapping[str, object], *, depth: int) -> None:
        if (
            depth > 4
            or len(candidates) >= _MAX_SCHEMA_FIELD_CANDIDATES
            or (
                "pattern" in node
                and node.get("pattern") != _SUPPORTED_SCHEMA_PATTERN
            )
        ):
            return
        if "default" in node:
            add_candidate(node["default"])
        if "const" in node:
            add_candidate(node["const"])
        enum = node.get("enum")
        if isinstance(enum, list):
            for item in enum:
                add_candidate(item)
        for keyword in ("anyOf", "oneOf", "allOf"):
            branches = node.get(keyword)
            if isinstance(branches, list):
                for branch in branches:
                    if isinstance(branch, Mapping):
                        collect(branch, depth=depth + 1)

        schema_type = node.get("type")
        if isinstance(schema_type, list):
            schema_types = tuple(
                item for item in schema_type if isinstance(item, str)
            )
        elif isinstance(schema_type, str):
            schema_types = (schema_type,)
        else:
            schema_types = ()
        for candidate_type in schema_types:
            if candidate_type == "null":
                add_candidate(None)
            elif candidate_type == "boolean":
                add_candidate(False)
            elif candidate_type in {"integer", "number"}:
                add_candidate(0)
                minimum = node.get("minimum")
                if isinstance(minimum, (int, float)) and math.isfinite(minimum):
                    add_candidate(minimum)
            elif candidate_type == "string":
                minimum_length = node.get("minLength", 0)
                maximum_length = node.get("maxLength", _MAX_ARGUMENT_TEXT_LENGTH)
                if (
                    isinstance(minimum_length, int)
                    and isinstance(maximum_length, int)
                    and 0 <= minimum_length <= maximum_length
                    and minimum_length <= _MAX_ARGUMENT_TEXT_LENGTH
                ):
                    if node.get("pattern") == _SUPPORTED_SCHEMA_PATTERN:
                        add_candidate("0" * 32)
                    else:
                        length = max(1, minimum_length)
                        if length <= maximum_length:
                            add_candidate("v" * length)
                        if minimum_length == 0:
                            add_candidate("")
            elif candidate_type == "array":
                minimum_items = node.get("minItems", 0)
                if isinstance(minimum_items, int) and minimum_items == 0:
                    add_candidate([])
                items = node.get("items")
                if isinstance(items, Mapping):
                    item_candidates = _schema_field_candidates(items)
                    if item_candidates:
                        item_count = max(
                            1,
                            minimum_items if isinstance(minimum_items, int) else 1,
                        )
                        if item_count <= _MAX_ARGUMENT_CONTAINER_ITEMS:
                            add_candidate([item_candidates[0]] * item_count)
            elif candidate_type == "object":
                add_candidate({})

        if not schema_types and not any(
            keyword in node for keyword in ("anyOf", "oneOf", "allOf")
        ):
            for candidate in (None, False, 0, "", [], {}):
                add_candidate(candidate)

    collect(schema, depth=0)
    return tuple(candidates)


def _normalize_safe_json(value: object, *, depth: int) -> object:
    """限制 observation 详情为有界 JSON，避免 Path 等对象被隐式字符串化后泄露。"""

    if depth > 8:
        raise ValueError("工具详情层级过深。")
    if value is None or isinstance(value, (bool, int)):
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError("工具详情包含无效数字。")
        return value
    if isinstance(value, str):
        if len(value) > 2_000:
            raise ValueError("工具详情文本过长。")
        _validate_observation_text(value)
        return value
    if isinstance(value, Mapping):
        if len(value) > 200:
            raise ValueError("工具详情字段过多。")
        normalized_mapping: dict[str, object] = {}
        for key, item in value.items():
            if not isinstance(key, str) or not key or len(key) > 100:
                raise ValueError("工具详情字段名不合法。")
            canonical_key = _canonicalize_observation_text(key)
            if canonical_key.casefold() in _FORBIDDEN_DETAILS_KEYS:
                raise ValueError("工具详情包含禁止字段。")
            _validate_observation_text(key)
            normalized_mapping[key] = _normalize_safe_json(item, depth=depth + 1)
        return normalized_mapping
    if isinstance(value, (list, tuple)):
        if len(value) > 200:
            raise ValueError("工具详情列表过长。")
        return [_normalize_safe_json(item, depth=depth + 1) for item in value]
    raise ValueError("工具详情包含非 JSON 值。")


def _validate_observation_text(value: str) -> None:
    canonical_value = _canonicalize_observation_text(value)
    if _contains_posix_path(canonical_value) or any(
        pattern.search(canonical_value) for pattern in _SENSITIVE_OBSERVATION_PATTERNS
    ):
        raise ValueError("工具详情包含敏感文本。")


def _canonicalize_observation_text(value: str) -> str:
    canonical_value = _normalize_unicode_for_scan(value)
    decode_passes = 0
    while True:
        decoded_value = _normalize_unicode_for_scan(unquote(canonical_value))
        if decoded_value == canonical_value:
            return canonical_value
        if decode_passes >= _MAX_PERCENT_DECODE_PASSES:
            raise ValueError("工具详情编码层级过深。")
        canonical_value = decoded_value
        decode_passes += 1


def _normalize_unicode_for_scan(value: str) -> str:
    normalized_value = unicodedata.normalize("NFKD", value)
    return "".join(
        character
        for character in normalized_value
        if not _is_ignorable_for_security_scan(character)
    )


def _is_ignorable_for_security_scan(character: str) -> bool:
    category = unicodedata.category(character)
    if category == "Cf" or category.startswith("M"):
        return True
    codepoint = ord(character)
    return any(start <= codepoint <= end for start, end in _DEFAULT_IGNORABLE_RANGES)


def _contains_posix_path(value: str) -> bool:
    for match in _POSIX_PATH_CANDIDATE_PATTERN.finditer(value):
        candidate = match.group(0)
        components = tuple(component for component in candidate.split("/") if component)
        if not components:
            continue
        if components[0].casefold() in _TYPICAL_POSIX_ROOTS:
            return True
        if _POSIX_FILE_EXTENSION_PATTERN.search(candidate):
            return True
        if len(components) >= 2 and any(
            re.search(r"[A-Za-z]", component) is not None for component in components
        ):
            return True
    return False


def _freeze_safe_json(value: object) -> object:
    if isinstance(value, Mapping):
        return _FrozenJsonMapping(
            {key: _freeze_safe_json(item) for key, item in value.items()}
        )
    if isinstance(value, (list, tuple)):
        return tuple(_freeze_safe_json(item) for item in value)
    return value


def _thaw_safe_json(value: object) -> object:
    if isinstance(value, Mapping):
        return {key: _thaw_safe_json(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_thaw_safe_json(item) for item in value]
    return value


__all__ = [
    "ClassifyBusinessFilesArguments",
    "InspectAttachmentArguments",
    "PreviewJesscaRequirementsArguments",
    "ToolArgumentsError",
    "ToolArtifact",
    "ToolContext",
    "ToolDefinition",
    "ToolExecutionError",
    "ToolModelSpec",
    "ToolObservation",
    "ToolPermissionError",
    "ToolRegistry",
    "ToolRegistryError",
    "ToolResultError",
    "build_registry",
    "build_tool_registry",
]

from __future__ import annotations

from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


InputRole = Literal["invoice", "reference", "tc_invoice"]


class StoredInput(BaseModel):
    """由本地运行服务保存的单个受信任输入文件。"""

    model_config = ConfigDict(frozen=True, extra="forbid")

    input_id: str = Field(min_length=1, max_length=128)
    role: InputRole
    original_name: str = Field(min_length=1, max_length=255)
    stored_path: Path
    size_bytes: int = Field(ge=0, le=1_073_741_824)
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")


class InspectedFile(BaseModel):
    """可发送给模型的文件元数据，不含任何业务单元格值。"""

    model_config = ConfigDict(frozen=True, extra="forbid")

    input_id: str = Field(min_length=1, max_length=128)
    role: InputRole
    original_name: str = Field(min_length=1, max_length=255)
    extension: str = Field(min_length=1, max_length=10)
    size_bytes: int = Field(ge=0, le=1_073_741_824)
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    sheet_names: tuple[str, ...] = Field(default=(), max_length=10)
    candidate_headers: tuple[str, ...] = Field(default=(), max_length=20)
    page_count: int | None = Field(default=None, ge=0, le=100_000)
    warnings: tuple[str, ...] = Field(default=(), max_length=20)


class InputInspection(BaseModel):
    """运行范围内输入文件的确定性、脱敏检查结果。"""

    model_config = ConfigDict(frozen=True, extra="forbid")

    input_set_id: str = Field(min_length=1, max_length=128)
    files: tuple[InspectedFile, ...] = Field(default=(), max_length=41)
    missing_inputs: tuple[InputRole, ...] = Field(default=(), max_length=3)
    warnings: tuple[str, ...] = Field(default=(), max_length=20)


class AgentPlan(BaseModel):
    """模型提出、后端校验后的唯一 Jessca 规划结果。"""

    model_config = ConfigDict(frozen=True, extra="forbid")

    action: Literal["jessca_invoice_check"]
    status: Literal["ready", "blocked"]
    required_inputs: tuple[InputRole, ...] = Field(default=(), max_length=3)
    missing_inputs: tuple[InputRole, ...] = Field(default=(), max_length=3)
    summary: str = Field(max_length=500)
    warnings: tuple[str, ...] = Field(default=(), max_length=20)


def _to_camel(value: str) -> str:
    first, *rest = value.split("_")
    return first + "".join(part.capitalize() for part in rest)


class _PublicModel(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True, alias_generator=_to_camel)


PublicAgentRunStatus = Literal[
    "draft",
    "planning",
    "awaiting_confirmation",
    "blocked",
    "running",
    "succeeded",
    "failed",
    "cancelled",
]


class PublicStoredInput(_PublicModel):
    input_id: str = Field(min_length=1, max_length=128)
    role: InputRole
    original_name: str = Field(min_length=1, max_length=255)
    size_bytes: int = Field(ge=0, le=26_214_400)
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")


class PublicAgentPlan(_PublicModel):
    action: Literal["jessca_invoice_check"]
    status: Literal["ready", "blocked"]
    required_inputs: tuple[InputRole, ...] = Field(default=(), max_length=3)
    missing_inputs: tuple[InputRole, ...] = Field(default=(), max_length=3)
    summary: str = Field(max_length=500)
    warnings: tuple[str, ...] = Field(default=(), max_length=20)


class PublicInspectedFile(_PublicModel):
    input_id: str = Field(min_length=1, max_length=128)
    role: InputRole
    original_name: str = Field(min_length=1, max_length=255)
    extension: str = Field(min_length=1, max_length=10)
    size_bytes: int = Field(ge=0, le=26_214_400)
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    sheet_names: tuple[str, ...] = Field(default=(), max_length=10)
    candidate_headers: tuple[str, ...] = Field(default=(), max_length=20)
    page_count: int | None = Field(default=None, ge=0, le=100_000)
    warnings: tuple[str, ...] = Field(default=(), max_length=20)


class PublicInputInspection(_PublicModel):
    input_set_id: str = Field(min_length=1, max_length=128)
    files: tuple[PublicInspectedFile, ...] = Field(default=(), max_length=41)
    missing_inputs: tuple[InputRole, ...] = Field(default=(), max_length=3)
    warnings: tuple[str, ...] = Field(default=(), max_length=20)


class PublicExecutionResult(_PublicModel):
    success: bool
    message: str = Field(default="", max_length=500)
    logs: tuple[str, ...] = Field(default=(), max_length=100)
    invoice_count: int = Field(default=0, ge=0)
    total_items: int = Field(default=0, ge=0)
    matches: dict[str, int] = Field(default_factory=dict)
    output_file: str = Field(default="", max_length=255)
    request_id: str = Field(default="", max_length=128)
    history_id: str = Field(default="", max_length=128)
    result_download_path: str = Field(default="", max_length=512)
    result_download_backend_target: Literal["local"] = "local"
    history_warnings: tuple[str, ...] = Field(default=(), max_length=20)


class PublicAgentRun(_PublicModel):
    run_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    status: PublicAgentRunStatus
    goal: str = Field(min_length=1, max_length=2_000)
    plan_version: int = Field(ge=0)
    inputs: tuple[PublicStoredInput, ...] = Field(default=(), max_length=41)
    inspection: PublicInputInspection | None = None
    plan: PublicAgentPlan | None = None
    model_name: str | None = Field(default=None, max_length=255)
    model_duration_ms: int | None = Field(default=None, ge=0)
    repair_count: int = Field(ge=0, le=1)
    result: PublicExecutionResult | None = None
    public_error: str | None = Field(default=None, max_length=200)
    created_at: str
    updated_at: str


class PlanResponse(_PublicModel):
    run: PublicAgentRun
    plan_version: int = Field(ge=1)
    confirmation_token: str | None = Field(default=None, min_length=1, max_length=256)


class ConfirmRunRequest(_PublicModel):
    plan_version: int = Field(ge=1)
    confirmation_token: str = Field(min_length=1, max_length=256)


class AgentHealthResponse(_PublicModel):
    reachable: bool
    version: str = Field(default="", max_length=128)
    model_name: str = Field(default="", max_length=255)
    message: str = Field(max_length=200)

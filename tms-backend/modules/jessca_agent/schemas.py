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
    files: tuple[InspectedFile, ...] = Field(default=(), max_length=32)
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

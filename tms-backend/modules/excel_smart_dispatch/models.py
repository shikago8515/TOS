from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import BinaryIO


@dataclass(frozen=True)
class DetectionUpload:
    filename: str
    file: BinaryIO


@dataclass(frozen=True)
class WorkbookFingerprint:
    sheet_names: tuple[str, ...]
    headers: frozenset[str]


@dataclass(frozen=True)
class SessionFile:
    file_id: str
    filename: str
    stored_filename: str
    size: int
    extension: str
    status: str
    warnings: tuple[str, ...] = ()
    fingerprint: WorkbookFingerprint | None = None

    def path(self, session_dir: Path) -> Path:
        return session_dir / self.stored_filename


@dataclass(frozen=True)
class RoleRule:
    role_id: str
    label: str
    required_headers: tuple[tuple[str, ...], ...]
    required: bool = True
    multiple: bool = False
    min_count: int = 1
    max_count: int = 1
    sheet_names: tuple[str, ...] = ()
    filename_tokens: tuple[str, ...] = ()


@dataclass(frozen=True)
class ParameterRule:
    parameter_id: str
    label: str
    parameter_type: str
    required: bool = False
    default_value: str = ""
    options: tuple[tuple[str, str], ...] = ()


@dataclass(frozen=True)
class ModuleRule:
    module_id: str
    module_name: str
    roles: tuple[RoleRule, ...]
    parameters: tuple[ParameterRule, ...] = ()


@dataclass(frozen=True)
class RoleMatch:
    file_id: str
    score: int
    reasons: tuple[str, ...] = field(default_factory=tuple)

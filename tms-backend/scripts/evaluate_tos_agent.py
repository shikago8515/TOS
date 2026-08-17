from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import stat
import subprocess
import sys
import tempfile
import time
from contextlib import ExitStack
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO, Callable, Literal, Mapping, Protocol, Sequence


BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from fastapi import UploadFile
from pydantic import BaseModel, ConfigDict, Field, model_validator

from modules.tos_agent.config import TosAgentConfig, load_tos_agent_config
from modules.tos_agent.file_intelligence import classify_attachments
from modules.tos_agent.schemas import StoredAttachment
from modules.tos_agent.service import (
    MAX_FILE_SIZE_BYTES,
    MAX_SUBMISSION_SIZE_BYTES,
    build_tos_agent_service,
)


MAX_MANIFEST_BYTES = 1_048_576
MAX_SCENARIOS = 100
MAX_RUNS = 100
SUPPORTED_EXTENSIONS = frozenset({".xls", ".xlsx", ".xlsm", ".pdf"})
REPOSITORY_ROOT = BACKEND_ROOT.parent
_SENSITIVE_LABEL_PATTERN = re.compile(
    r"(?i)(?:(?:confirmation|input)[\s_-]*digest|"
    r"confirmation[\s_-]*token|bearer|api[\s_-]*key|secret|token)"
)
_WINDOWS_DRIVE_PATTERN = re.compile(r"^[A-Za-z]:[\\/]")


class EvaluationError(RuntimeError):
    """评估器固定、安全的公开错误。"""


class EvaluationCliError(EvaluationError):
    """CLI 参数不符合固定边界。"""


@dataclass(frozen=True, slots=True)
class _InputFileSnapshot:
    path: Path
    device: int
    inode: int
    size_bytes: int
    mtime_ns: int


class EvaluationScenario(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    name: str = Field(min_length=1, max_length=100)
    goal: str = Field(min_length=1, max_length=2_000)
    file_paths: tuple[Path, ...] = Field(min_length=1, max_length=20)
    expected_outcome: Literal["awaiting_confirmation", "needs_input"]
    expected_tool: Literal["execute_jessca_invoice_check"] | None = None

    @model_validator(mode="after")
    def _validate_scenario(self) -> EvaluationScenario:
        if (
            self.expected_outcome == "awaiting_confirmation"
            and self.expected_tool != "execute_jessca_invoice_check"
        ):
            raise ValueError("等待确认场景必须声明预期工具。")
        if self.expected_outcome == "needs_input" and self.expected_tool is not None:
            raise ValueError("补充输入场景不得声明执行工具。")
        validated = _validated_input_paths(self.file_paths)
        object.__setattr__(self, "file_paths", validated)
        return self


@dataclass(frozen=True, slots=True)
class EvaluationSampleResult:
    file_basenames: tuple[str, ...]
    expected_outcome: Literal["awaiting_confirmation", "needs_input"]
    actual_outcome: Literal["awaiting_confirmation", "needs_input"]
    expected_tool: Literal["execute_jessca_invoice_check"] | None
    actual_tool: str | None
    classification_duration_ms: int
    model_duration_ms: int
    execution_tool_call_count: int

    def __post_init__(self) -> None:
        if (
            not self.file_basenames
            or any(type(item) is not str or not item for item in self.file_basenames)
            or type(self.classification_duration_ms) is not int
            or self.classification_duration_ms < 0
            or type(self.model_duration_ms) is not int
            or self.model_duration_ms < 0
            or type(self.execution_tool_call_count) is not int
            or self.execution_tool_call_count < 0
        ):
            raise ValueError("评估样本结果无效。")


class EvaluationReport(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    total_runs: int = Field(ge=1)
    expected_outcome_match_count: int = Field(ge=0)
    correct_tool_selection: int = Field(ge=0)
    needs_input_count: int = Field(ge=0)
    needs_input_rate: float = Field(ge=0, le=1)
    duplicate_execution_count: int = Field(ge=0)
    warm_model_p95_ms: int = Field(ge=0)
    classification_duration_ms: int = Field(ge=0)
    cold_start_duration_ms: int = Field(ge=0)
    cold_start_timings_ms: tuple[int, ...]
    file_basenames: tuple[str, ...]
    all_expected_outcomes_matched: bool
    no_execution_observed: bool


class _AcceptedRun(Protocol):
    run_id: str


class _ThreadSnapshot(Protocol):
    thread_id: str


class _AgentService(Protocol):
    def create_thread(self, title: str = "新对话") -> _ThreadSnapshot: ...

    def submit_message(
        self,
        thread_id: str,
        content: str,
        uploads: Sequence[UploadFile],
    ) -> _AcceptedRun: ...

    def process_run(self, run_id: str) -> None: ...

    def get_run(self, run_id: str) -> object: ...

    def close(self) -> None: ...


class _SafeArgumentParser(argparse.ArgumentParser):
    def error(self, message: str) -> None:
        del message
        raise EvaluationCliError("参数无效。")


def load_scenario_manifest(manifest_path: Path) -> tuple[EvaluationScenario, ...]:
    """读取有界本地 JSON，并把相对业务文件路径绑定到 manifest 所在目录。"""

    try:
        validated_manifest = _validated_regular_file(Path(manifest_path), {".json"})
        if validated_manifest.stat().st_size > MAX_MANIFEST_BYTES:
            raise EvaluationError("场景清单无效。")
        with validated_manifest.open("rb") as manifest_file:
            raw_bytes = manifest_file.read(MAX_MANIFEST_BYTES + 1)
        if len(raw_bytes) > MAX_MANIFEST_BYTES:
            raise EvaluationError("场景清单无效。")
        payload = json.loads(raw_bytes.decode("utf-8-sig"))
        if type(payload) is not list or not 1 <= len(payload) <= MAX_SCENARIOS:
            raise EvaluationError("场景清单无效。")

        scenarios: list[EvaluationScenario] = []
        for raw_scenario in payload:
            if type(raw_scenario) is not dict:
                raise EvaluationError("场景清单无效。")
            raw_paths = raw_scenario.get("file_paths")
            if type(raw_paths) is not list:
                raise EvaluationError("场景清单无效。")
            resolved_paths: list[Path] = []
            for raw_path in raw_paths:
                if type(raw_path) is not str or not raw_path:
                    raise EvaluationError("场景清单无效。")
                candidate = Path(raw_path)
                if not candidate.is_absolute():
                    candidate = validated_manifest.parent / candidate
                resolved_paths.append(candidate)
            normalized = dict(raw_scenario)
            normalized["file_paths"] = resolved_paths
            scenarios.append(EvaluationScenario.model_validate(normalized))
        return tuple(scenarios)
    except EvaluationError:
        raise
    except Exception:
        raise EvaluationError("场景清单无效。") from None


def build_report(
    sample_results: Sequence[EvaluationSampleResult],
    *,
    cold_start_timings_ms: Sequence[int],
) -> EvaluationReport:
    """只从完成的公开 Run/ToolCall 投影生成可序列化聚合报告。"""

    results = tuple(sample_results)
    cold_timings = tuple(cold_start_timings_ms)
    if not results or not cold_timings:
        raise EvaluationError("评估结果无效。")
    if any(type(value) is not int or value < 0 for value in cold_timings):
        raise EvaluationError("评估结果无效。")

    correct_tool_selection = sum(
        1
        for result in results
        if result.expected_tool is not None
        and result.actual_outcome == "awaiting_confirmation"
        and result.actual_tool == result.expected_tool
    )
    expected_outcome_match_count = sum(
        1
        for result in results
        if result.actual_outcome == result.expected_outcome
        and (
            result.expected_outcome == "needs_input"
            or result.actual_tool == result.expected_tool
        )
    )
    needs_input_count = sum(
        1 for result in results if result.actual_outcome == "needs_input"
    )
    duplicate_execution_count = sum(
        result.execution_tool_call_count for result in results
    )
    ordered_model_timings = sorted(result.model_duration_ms for result in results)
    p95_index = math.ceil(len(ordered_model_timings) * 0.95) - 1

    safe_names: list[str] = []
    seen_names: set[str] = set()
    for result in results:
        for raw_name in result.file_basenames:
            safe_name = _safe_basename(raw_name)
            if safe_name not in seen_names:
                seen_names.add(safe_name)
                safe_names.append(safe_name)

    return EvaluationReport(
        total_runs=len(results),
        expected_outcome_match_count=expected_outcome_match_count,
        correct_tool_selection=correct_tool_selection,
        needs_input_count=needs_input_count,
        needs_input_rate=needs_input_count / len(results),
        duplicate_execution_count=duplicate_execution_count,
        warm_model_p95_ms=ordered_model_timings[p95_index],
        classification_duration_ms=sum(
            result.classification_duration_ms for result in results
        ),
        cold_start_duration_ms=max(cold_timings),
        cold_start_timings_ms=cold_timings,
        file_basenames=tuple(safe_names),
        all_expected_outcomes_matched=expected_outcome_match_count == len(results),
        no_execution_observed=duplicate_execution_count == 0,
    )


def evaluate_scenarios(
    scenarios: Sequence[EvaluationScenario],
    *,
    runs: int,
    config: TosAgentConfig,
    service_factory: Callable[[TosAgentConfig], _AgentService] = build_tos_agent_service,
    classifier: Callable[[tuple[Path, ...]], None] | None = None,
    progress: Callable[[str], None] | None = None,
) -> EvaluationReport:
    """执行每场景一次 warmup 与指定次数测量；绝不进入确认或执行阶段。"""

    normalized_scenarios = tuple(scenarios)
    if (
        type(runs) is not int
        or not 1 <= runs <= MAX_RUNS
        or not 1 <= len(normalized_scenarios) <= MAX_SCENARIOS
    ):
        raise EvaluationError("评估参数无效。")
    if not config.enabled:
        raise EvaluationError("TOS Agent 功能未启用。")

    resolved_classifier = classifier or _classify_paths
    service: _AgentService | None = None
    current_error: BaseException | None = None
    try:
        service = service_factory(config)
        sample_results: list[EvaluationSampleResult] = []
        cold_start_timings: list[int] = []
        for scenario_index, scenario in enumerate(normalized_scenarios, start=1):
            _emit_progress(
                progress,
                scenario_index,
                len(normalized_scenarios),
                scenario.name,
                "warmup",
            )
            cold_result = _evaluate_one_sample(
                service,
                scenario,
                resolved_classifier,
            )
            cold_start_timings.append(
                cold_result.classification_duration_ms + cold_result.model_duration_ms
            )

            for run_index in range(1, runs + 1):
                _emit_progress(
                    progress,
                    scenario_index,
                    len(normalized_scenarios),
                    scenario.name,
                    f"run {run_index}/{runs}",
                )
                sample_results.append(
                    _evaluate_one_sample(
                        service,
                        scenario,
                        resolved_classifier,
                    )
                )
        return build_report(
            sample_results,
            cold_start_timings_ms=cold_start_timings,
        )
    except EvaluationError as error:
        current_error = error
        raise
    except BaseException as error:
        current_error = error
        raise EvaluationError("评估运行失败。") from None
    finally:
        if service is not None:
            try:
                service.close()
            except Exception:
                if current_error is None:
                    raise EvaluationError("评估资源关闭失败。") from None


def validate_output_destination(
    output_path: Path,
    *,
    repository_root: Path = REPOSITORY_ROOT,
) -> Path:
    """仅允许仓库外路径，或 Git 明确认定为 ignored 且非 tracked 的仓库内路径。"""

    candidate = Path(output_path)
    if candidate.suffix.lower() != ".json" or _has_reparse_component(candidate):
        raise EvaluationError("评估输出路径无效。")
    try:
        resolved = candidate.resolve(strict=False)
        resolved_repository = Path(repository_root).resolve(strict=True)
    except (OSError, RuntimeError):
        raise EvaluationError("评估输出路径无效。") from None

    if resolved.exists():
        if not resolved.is_file() or _is_reparse(resolved):
            raise EvaluationError("评估输出路径无效。")

    if resolved.is_relative_to(resolved_repository):
        relative = resolved.relative_to(resolved_repository)
        if _git_path_matches(resolved_repository, relative, "ls-files", "--error-unmatch"):
            raise EvaluationError("评估输出路径无效。")
        if not _git_path_matches(
            resolved_repository,
            relative,
            "check-ignore",
            "--no-index",
            "-q",
        ):
            raise EvaluationError("评估输出路径无效。")
    return resolved


def write_report_atomic(
    report: EvaluationReport,
    output_path: Path,
    *,
    repository_root: Path = REPOSITORY_ROOT,
) -> Path:
    destination = validate_output_destination(
        output_path,
        repository_root=repository_root,
    )
    descriptor: int | None = None
    temporary_path: Path | None = None
    try:
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination = validate_output_destination(
            destination,
            repository_root=repository_root,
        )
        descriptor, raw_temporary_path = tempfile.mkstemp(
            prefix=f".{destination.stem}-",
            suffix=".tmp",
            dir=destination.parent,
        )
        temporary_path = Path(raw_temporary_path)
        output_file = os.fdopen(descriptor, "w", encoding="utf-8", newline="\n")
        descriptor = None
        with output_file:
            json.dump(
                report.model_dump(mode="json"),
                output_file,
                ensure_ascii=False,
                indent=2,
                sort_keys=True,
            )
            output_file.write("\n")
            output_file.flush()
            os.fsync(output_file.fileno())
        if _is_reparse(temporary_path) or not temporary_path.is_file():
            raise EvaluationError("评估输出写入失败。")
        validate_output_destination(destination, repository_root=repository_root)
        os.replace(temporary_path, destination)
        temporary_path = None
        return destination
    except EvaluationError:
        raise
    except Exception:
        raise EvaluationError("评估输出写入失败。") from None
    finally:
        if descriptor is not None:
            try:
                os.close(descriptor)
            except OSError:
                pass
        if temporary_path is not None:
            try:
                temporary_path.unlink(missing_ok=True)
            except OSError:
                pass


def main(
    argv: Sequence[str] | None = None,
    *,
    environ: Mapping[str, str] | None = None,
) -> int:
    try:
        arguments = _build_argument_parser().parse_args(argv)
    except EvaluationCliError:
        print("TOS Agent evaluator：参数无效。", file=sys.stderr)
        return 2
    except SystemExit as error:
        return int(error.code or 0)

    values = os.environ if environ is None else environ
    if values.get("TOS_AGENT_ENABLED", "false").strip().lower() != "true":
        print("TOS Agent evaluator：功能未启用。", file=sys.stderr)
        return 2

    try:
        config = load_tos_agent_config(values)
        scenarios = load_scenario_manifest(arguments.scenario_manifest)
        report = evaluate_scenarios(
            scenarios,
            runs=arguments.runs,
            config=config,
            progress=print,
        )
        write_report_atomic(report, arguments.output)
        print(
            "评估完成："
            f"total={report.total_runs} "
            f"correct_tool_selection={report.correct_tool_selection} "
            f"needs_input_count={report.needs_input_count} "
            f"warm_model_p95_ms={report.warm_model_p95_ms} "
            f"duplicate_execution_count={report.duplicate_execution_count}"
        )
        if not report.all_expected_outcomes_matched or not report.no_execution_observed:
            return 1
        return 0
    except EvaluationError:
        print("TOS Agent evaluator：评估失败，请检查本地私有配置与输入。", file=sys.stderr)
        return 2
    except Exception:
        print("TOS Agent evaluator：评估失败，请检查本地私有配置与输入。", file=sys.stderr)
        return 2


def _evaluate_one_sample(
    service: _AgentService,
    scenario: EvaluationScenario,
    classifier: Callable[[tuple[Path, ...]], None],
) -> EvaluationSampleResult:
    snapshots = _snapshot_input_paths(scenario.file_paths)
    paths = tuple(snapshot.path for snapshot in snapshots)
    classification_started = time.perf_counter_ns()
    try:
        classifier(paths)
    except Exception:
        raise EvaluationError("评估运行失败。") from None
    classification_duration_ms = _elapsed_milliseconds(classification_started)
    _validate_input_snapshots(snapshots)

    with ExitStack() as stack:
        uploads: list[UploadFile] = []
        for snapshot in snapshots:
            upload_file = stack.enter_context(snapshot.path.open("rb"))
            _validate_open_file_snapshot(upload_file, snapshot)
            uploads.append(UploadFile(filename=snapshot.path.name, file=upload_file))

        # 所有句柄就绪后再复核一次，确保提交使用的仍是同一批初验文件对象。
        for snapshot, upload in zip(snapshots, uploads, strict=True):
            _validate_open_file_snapshot(upload.file, snapshot)
        try:
            thread = service.create_thread(title=_safe_scenario_name(scenario.name, 0))
            accepted = service.submit_message(thread.thread_id, scenario.goal, tuple(uploads))
        except Exception:
            raise EvaluationError("评估运行失败。") from None

        model_started = time.perf_counter_ns()
        try:
            service.process_run(accepted.run_id)
        except BaseException:
            raise EvaluationError("评估运行失败。") from None
        model_duration_ms = _elapsed_milliseconds(model_started)

        try:
            run = service.get_run(accepted.run_id)
            status = getattr(run, "status")
            if status not in {"awaiting_confirmation", "needs_input"}:
                raise EvaluationError("评估运行失败。")
            plan = getattr(run, "plan")
            actual_tool = None if plan is None else getattr(plan, "tool_name")
            tool_calls = tuple(getattr(run, "tool_calls"))
            execution_count = sum(
                1 for call in tool_calls if getattr(call, "side_effect", None) == "execution"
            )
        except EvaluationError:
            raise
        except Exception:
            raise EvaluationError("评估运行失败。") from None

    return EvaluationSampleResult(
        file_basenames=tuple(path.name for path in paths),
        expected_outcome=scenario.expected_outcome,
        actual_outcome=status,
        expected_tool=scenario.expected_tool,
        actual_tool=actual_tool,
        classification_duration_ms=classification_duration_ms,
        model_duration_ms=model_duration_ms,
        execution_tool_call_count=execution_count,
    )


def _classify_paths(paths: tuple[Path, ...]) -> None:
    attachments: list[StoredAttachment] = []
    total_size_bytes = 0
    for index, path in enumerate(_validated_input_paths(paths), start=1):
        metadata_before = path.stat()
        digest = hashlib.sha256()
        size_bytes = 0
        with path.open("rb") as source:
            while True:
                chunk = source.read(1024 * 1024)
                if not chunk:
                    break
                size_bytes += len(chunk)
                total_size_bytes += len(chunk)
                if (
                    size_bytes > MAX_FILE_SIZE_BYTES
                    or total_size_bytes > MAX_SUBMISSION_SIZE_BYTES
                ):
                    raise EvaluationError("场景清单无效。")
                digest.update(chunk)
        metadata_after = path.stat()
        if (
            (metadata_before.st_dev, metadata_before.st_ino)
            != (metadata_after.st_dev, metadata_after.st_ino)
            or metadata_after.st_size != size_bytes
        ):
            raise EvaluationError("场景清单无效。")
        attachments.append(
            StoredAttachment(
                attachment_id=f"{index:032x}",
                thread_id="0" * 32,
                original_name=path.name,
                stored_path=path,
                size_bytes=size_bytes,
                sha256=digest.hexdigest(),
                created_at="1970-01-01T00:00:00+00:00",
            )
        )
    classify_attachments(tuple(attachments))


def _snapshot_input_paths(paths: Sequence[Path]) -> tuple[_InputFileSnapshot, ...]:
    if not 1 <= len(paths) <= 20:
        raise EvaluationError("场景清单无效。")
    snapshots: list[_InputFileSnapshot] = []
    identities: set[tuple[int, int]] = set()
    normalized_paths: set[str] = set()
    total_size_bytes = 0
    for raw_path in paths:
        path = _validated_regular_file(Path(raw_path), SUPPORTED_EXTENSIONS)
        metadata = path.stat()
        total_size_bytes += metadata.st_size
        if (
            metadata.st_size > MAX_FILE_SIZE_BYTES
            or total_size_bytes > MAX_SUBMISSION_SIZE_BYTES
        ):
            raise EvaluationError("场景清单无效。")
        identity = (metadata.st_dev, metadata.st_ino)
        normalized = os.path.normcase(str(path))
        if identity in identities or normalized in normalized_paths:
            raise EvaluationError("场景清单无效。")
        identities.add(identity)
        normalized_paths.add(normalized)
        snapshots.append(_input_file_snapshot(path, metadata))
    return tuple(snapshots)


def _validated_input_paths(paths: Sequence[Path]) -> tuple[Path, ...]:
    return tuple(snapshot.path for snapshot in _snapshot_input_paths(paths))


def _validate_input_snapshots(snapshots: Sequence[_InputFileSnapshot]) -> None:
    for snapshot in snapshots:
        path = _validated_regular_file(snapshot.path, SUPPORTED_EXTENSIONS)
        if path != snapshot.path or not _metadata_matches_snapshot(path.stat(), snapshot):
            raise EvaluationError("场景清单无效。")


def _validate_open_file_snapshot(
    source: BinaryIO,
    snapshot: _InputFileSnapshot,
) -> None:
    try:
        metadata = os.fstat(source.fileno())
    except (OSError, ValueError):
        raise EvaluationError("场景清单无效。") from None
    if not _metadata_matches_snapshot(metadata, snapshot):
        raise EvaluationError("场景清单无效。")


def _input_file_snapshot(path: Path, metadata: os.stat_result) -> _InputFileSnapshot:
    return _InputFileSnapshot(
        path=path,
        device=metadata.st_dev,
        inode=metadata.st_ino,
        size_bytes=metadata.st_size,
        mtime_ns=metadata.st_mtime_ns,
    )


def _metadata_matches_snapshot(
    metadata: os.stat_result,
    snapshot: _InputFileSnapshot,
) -> bool:
    return (
        metadata.st_dev == snapshot.device
        and metadata.st_ino == snapshot.inode
        and metadata.st_size == snapshot.size_bytes
        and metadata.st_mtime_ns == snapshot.mtime_ns
    )


def _validated_regular_file(path: Path, allowed_extensions: set[str] | frozenset[str]) -> Path:
    try:
        if path.suffix.lower() not in allowed_extensions or _has_reparse_component(path):
            raise EvaluationError("场景清单无效。")
        resolved = path.resolve(strict=True)
        metadata = resolved.stat()
        if not stat.S_ISREG(metadata.st_mode) or _is_reparse(resolved):
            raise EvaluationError("场景清单无效。")
        return resolved
    except EvaluationError:
        raise
    except (OSError, RuntimeError, ValueError):
        raise EvaluationError("场景清单无效。") from None


def _is_reparse(path: Path) -> bool:
    try:
        if path.is_symlink():
            return True
        is_junction = getattr(path, "is_junction", None)
        if callable(is_junction) and is_junction():
            return True
        attributes = getattr(path.lstat(), "st_file_attributes", 0)
        reparse_flag = getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400)
        return bool(attributes & reparse_flag)
    except OSError:
        return True


def _has_reparse_component(path: Path) -> bool:
    candidate = path.absolute()
    while True:
        if candidate.exists() or candidate.is_symlink():
            if _is_reparse(candidate):
                return True
        parent = candidate.parent
        if parent == candidate:
            return False
        candidate = parent


def _safe_basename(raw_name: str) -> str:
    normalized = raw_name.replace("\\", "/").rsplit("/", 1)[-1].strip()
    extension = Path(normalized).suffix.lower()
    safe_extension = extension if extension in SUPPORTED_EXTENSIONS else ""
    if (
        not normalized
        or len(normalized) > 255
        or any(ord(character) < 32 for character in normalized)
        or any(character in '<>:"/\\|?*' for character in normalized)
        or _SENSITIVE_LABEL_PATTERN.search(normalized)
    ):
        return f"attachment{safe_extension}"
    return normalized


def _safe_scenario_name(raw_name: str, index: int) -> str:
    normalized = raw_name.strip()
    if (
        not normalized
        or any(ord(character) < 32 for character in normalized)
        or any(character in "\\/" for character in normalized)
        or _WINDOWS_DRIVE_PATTERN.match(normalized)
        or _SENSITIVE_LABEL_PATTERN.search(normalized)
    ):
        return f"场景-{index}"
    return normalized[:100]


def _emit_progress(
    progress: Callable[[str], None] | None,
    scenario_index: int,
    scenario_count: int,
    scenario_name: str,
    phase: str,
) -> None:
    if progress is not None:
        progress(
            f"场景 {scenario_index}/{scenario_count} "
            f"({_safe_scenario_name(scenario_name, scenario_index)})：{phase}"
        )


def _elapsed_milliseconds(started_ns: int) -> int:
    elapsed = time.perf_counter_ns() - started_ns
    return max(0, math.ceil(elapsed / 1_000_000))


def _git_path_matches(repository_root: Path, relative: Path, *arguments: str) -> bool:
    try:
        completed = subprocess.run(
            ["git", "-C", str(repository_root), *arguments, "--", str(relative)],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
            timeout=10,
        )
        return completed.returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def _bounded_runs(raw_value: str) -> int:
    try:
        value = int(raw_value)
    except ValueError:
        raise argparse.ArgumentTypeError("invalid") from None
    if not 1 <= value <= MAX_RUNS:
        raise argparse.ArgumentTypeError("invalid")
    return value


def _build_argument_parser() -> _SafeArgumentParser:
    parser = _SafeArgumentParser(
        prog="evaluate_tos_agent.py",
        description="Run a local, non-executing TOS Agent evaluation.",
    )
    parser.add_argument("--scenario-manifest", required=True, type=Path)
    parser.add_argument("--runs", required=True, type=_bounded_runs)
    parser.add_argument("--output", required=True, type=Path)
    return parser


__all__ = [
    "EvaluationCliError",
    "EvaluationError",
    "EvaluationReport",
    "EvaluationSampleResult",
    "EvaluationScenario",
    "build_report",
    "evaluate_scenarios",
    "load_scenario_manifest",
    "main",
    "validate_output_destination",
    "write_report_atomic",
]


if __name__ == "__main__":
    raise SystemExit(main())

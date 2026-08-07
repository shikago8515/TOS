from __future__ import annotations

import csv
import hashlib
import re
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Sequence

from modules.excel_smart_dispatch.fingerprint import fingerprint_workbook
from modules.excel_smart_dispatch.models import ModuleRule, SessionFile
from modules.excel_smart_dispatch.registry import MODULE_RULES
from modules.excel_smart_dispatch.service import ExcelSmartDispatchService
from utils.minio_storage import (
    get_minio_bucket,
    get_object_response,
    list_object_names,
    sanitize_object_segment,
)


DEFAULT_MIN_SCORE = 70
DEFAULT_AMBIGUITY_MARGIN = 15
DEFAULT_MINIO_SAMPLE_LIMIT = 100
DOWNLOAD_CHUNK_SIZE = 64 * 1024
MAX_LOCAL_SAMPLE_FILENAME_LENGTH = 96
CSV_REQUIRED_COLUMNS = (
    "sample_id",
    "expected_module_id",
    "expected_role_id",
    "filename",
    "path",
)
EXCEL_UPLOAD_BACKUP_PREFIX = "upload-backups"
SUPPORTED_REPLAY_EXTENSIONS = frozenset({".xls", ".xlsx", ".xlsm"})
UPLOAD_BACKUP_ROLE_ALIASES: dict[tuple[str, str], str] = {
    ("sophia-tina", "tms"): "tms_files",
    ("sophia-tina", "tms_price"): "tms_price_files",
    ("sophia-tina", "price"): "price_files",
    ("sophia-tina", "pack"): "pack_files",
    ("sophia-tina", "allocation"): "allocation_files",
    ("sophia-tina", "shipment_method"): "shipment_method_files",
    ("jason-result-set-excel", "result_set"): "result_set_file",
    ("tms-finance-internal-reconciliation", "source"): "source_files",
    ("tms-finance-internal-reconciliation", "target"): "target_file",
    ("tms-finance-work-sales", "bulk_sales"): "bulk_sales_file",
    ("tms-finance-work-sales", "turnover"): "turnover_file",
    ("jane-outbound-compare", "outbound"): "outbound_file",
    ("jane-outbound-compare", "tms"): "tms_file",
    ("jane", "tms"): "tms_file",
    ("jane", "country"): "country_file",
    ("jessca", "invoice"): "invoices",
    ("jessca", "invoices"): "invoices",
    ("jessca", "reference"): "reference_file",
    ("jane-bom-summary", "bom"): "bom_files",
    ("jane-bom-summary", "pack"): "pack_file",
    ("jane-bom-compare", "production"): "production_file",
    ("jane-bom-compare", "bom_summary"): "bom_summary_file",
    ("jane-bom-compare", "bom-summary"): "bom_summary_file",
}
REQUEST_ID_PATTERN = re.compile(r"^[a-f0-9]{32}$")
ARCHIVE_KEY_PREFIX_PATTERN = re.compile(r"^[a-f0-9]{32}-(.+)$")
TIMESTAMP_PREFIX_PATTERN = re.compile(r"^\d{14,20}-(.+)$")
ObjectNameLister = Callable[[str, str, bool, int | None], Sequence[str]]
ObjectLoader = Callable[[str, str], Any]


@dataclass(frozen=True)
class ExcelSmartReplaySample:
    sample_id: str
    expected_module_id: str
    expected_role_id: str
    filename: str
    path: Path


@dataclass(frozen=True)
class ExcelSmartRolePrediction:
    status: str
    predicted_module_id: str = ""
    predicted_module_name: str = ""
    predicted_role_id: str = ""
    predicted_role_label: str = ""
    score: int = 0
    margin: int = 0
    reasons: tuple[str, ...] = ()


@dataclass(frozen=True)
class ExcelSmartReplayRow:
    sample_id: str
    filename: str
    expected_module_id: str
    expected_role_id: str
    predicted_module_id: str
    predicted_role_id: str
    score: int
    margin: int
    status: str
    reasons: tuple[str, ...] = ()


@dataclass(frozen=True)
class ExcelSmartReplayReport:
    rows: tuple[ExcelSmartReplayRow, ...]

    @property
    def total_count(self) -> int:
        return len(self.rows)

    @property
    def correct_count(self) -> int:
        return self._count("correct")

    @property
    def mismatch_count(self) -> int:
        return self._count("mismatch")

    @property
    def unknown_count(self) -> int:
        return self._count("unknown")

    @property
    def ambiguous_count(self) -> int:
        return self._count("ambiguous")

    @property
    def error_count(self) -> int:
        return self._count("error")

    @property
    def accuracy(self) -> float:
        if not self.rows:
            return 0.0
        return self.correct_count / len(self.rows)

    def _count(self, status: str) -> int:
        return sum(1 for row in self.rows if row.status == status)


@dataclass(frozen=True)
class UploadBackupObjectKeyInfo:
    module_id: str
    request_id: str
    file_role: str
    filename: str


@dataclass(frozen=True)
class _ScoredRole:
    module: ModuleRule
    role_id: str
    role_label: str
    score: int
    reasons: tuple[str, ...] = field(default_factory=tuple)


def evaluate_replay_samples(
    samples: Sequence[ExcelSmartReplaySample],
    *,
    module_rules: Sequence[ModuleRule] = MODULE_RULES,
    min_score: int = DEFAULT_MIN_SCORE,
    ambiguity_margin: int = DEFAULT_AMBIGUITY_MARGIN,
    use_expected_module_context: bool = False,
) -> ExcelSmartReplayReport:
    rows = tuple(
        _evaluate_replay_sample(
            sample,
            module_rules=module_rules,
            min_score=min_score,
            ambiguity_margin=ambiguity_margin,
            use_expected_module_context=use_expected_module_context,
        )
        for sample in samples
    )
    return ExcelSmartReplayReport(rows=rows)


def filter_replay_samples_by_report_status(
    samples: Sequence[ExcelSmartReplaySample],
    report: ExcelSmartReplayReport,
    *,
    excluded_statuses: Sequence[str] = ("error",),
) -> tuple[ExcelSmartReplaySample, ...]:
    if len(samples) != report.total_count:
        raise ValueError("Replay samples and report rows have different lengths.")
    excluded = frozenset(str(status) for status in excluded_statuses)
    clean_samples: list[ExcelSmartReplaySample] = []
    for sample, row in zip(samples, report.rows, strict=True):
        if sample.sample_id != row.sample_id:
            raise ValueError("Replay samples and report rows are not aligned.")
        if row.status not in excluded:
            clean_samples.append(sample)
    return tuple(clean_samples)


def summarize_replay_report(
    report: ExcelSmartReplayReport,
    *,
    module_rules: Sequence[ModuleRule] = MODULE_RULES,
) -> dict[str, Any]:
    registered_module_ids = {rule.module_id for rule in module_rules}
    status_counts = Counter(row.status for row in report.rows)
    by_module: dict[str, Counter[str]] = {}
    by_role: dict[str, Counter[str]] = {}
    for row in report.rows:
        module_counter = by_module.setdefault(row.expected_module_id, Counter())
        module_counter["total"] += 1
        module_counter[row.status] += 1

        role_key = f"{row.expected_module_id}/{row.expected_role_id}"
        role_counter = by_role.setdefault(role_key, Counter())
        role_counter["total"] += 1
        role_counter[row.status] += 1

    return {
        "statusCounts": dict(status_counts),
        "byModule": {
            module_id: dict(counter)
            for module_id, counter in sorted(by_module.items())
        },
        "byRole": {
            role_key: dict(counter)
            for role_key, counter in sorted(by_role.items())
        },
        "unregisteredExpectedModuleIds": sorted(
            {
                row.expected_module_id
                for row in report.rows
                if row.expected_module_id not in registered_module_ids
            },
        ),
    }


def load_replay_samples_from_csv(manifest_path: str | Path) -> tuple[ExcelSmartReplaySample, ...]:
    path = Path(manifest_path)
    with path.open("r", encoding="utf-8-sig", newline="") as manifest_file:
        reader = csv.DictReader(manifest_file)
        missing_columns = [
            column for column in CSV_REQUIRED_COLUMNS if column not in (reader.fieldnames or [])
        ]
        if missing_columns:
            raise ValueError(f"Replay manifest missing columns: {', '.join(missing_columns)}")

        samples: list[ExcelSmartReplaySample] = []
        for row_index, row in enumerate(reader, start=2):
            sample = _replay_sample_from_csv_row(row, row_index)
            samples.append(sample)
    return tuple(samples)


def write_replay_samples_to_csv(
    samples: Sequence[ExcelSmartReplaySample],
    manifest_path: str | Path,
) -> None:
    path = Path(manifest_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8-sig", newline="") as manifest_file:
        writer = csv.DictWriter(manifest_file, fieldnames=CSV_REQUIRED_COLUMNS)
        writer.writeheader()
        for sample in samples:
            writer.writerow({
                "sample_id": sample.sample_id,
                "expected_module_id": sample.expected_module_id,
                "expected_role_id": sample.expected_role_id,
                "filename": sample.filename,
                "path": str(sample.path),
            })


def download_upload_backup_replay_samples(
    *,
    sample_dir: str | Path,
    bucket: str = "",
    prefix: str = EXCEL_UPLOAD_BACKUP_PREFIX,
    limit: int | None = DEFAULT_MINIO_SAMPLE_LIMIT,
    module_ids: Sequence[str] = (),
    object_keys: Sequence[str] | None = None,
    object_lister: ObjectNameLister | None = None,
    object_loader: ObjectLoader | None = None,
) -> tuple[ExcelSmartReplaySample, ...]:
    if limit is not None and limit <= 0:
        raise ValueError("MinIO replay sample limit must be a positive integer.")

    resolved_bucket = bucket or get_minio_bucket("upload_backups")
    module_filter = frozenset(
        str(module_id or "").strip()
        for module_id in module_ids
        if str(module_id or "").strip()
    )
    candidate_keys = tuple(object_keys) if object_keys is not None else _list_upload_backup_keys(
        bucket=resolved_bucket,
        prefix=prefix,
        limit=limit,
        module_ids=tuple(module_filter),
        object_lister=object_lister,
    )
    loader = object_loader or get_object_response
    root = Path(sample_dir)
    samples: list[ExcelSmartReplaySample] = []
    seen_keys: set[str] = set()

    for object_key in candidate_keys:
        if limit is not None and len(samples) >= limit:
            break
        normalized_key = str(object_key or "").replace("\\", "/")
        if not normalized_key or normalized_key in seen_keys:
            continue
        seen_keys.add(normalized_key)
        parsed = parse_upload_backup_object_key(normalized_key)
        if parsed is None:
            continue
        if module_filter and parsed.module_id not in module_filter:
            continue
        if Path(parsed.filename).suffix.lower() not in SUPPORTED_REPLAY_EXTENSIONS:
            continue

        local_path = _local_sample_path(
            sample_dir=root,
            bucket=resolved_bucket,
            parsed=parsed,
            object_key=normalized_key,
        )
        _download_object_to_path(
            bucket=resolved_bucket,
            object_key=normalized_key,
            target_path=local_path,
            object_loader=loader,
        )
        samples.append(
            ExcelSmartReplaySample(
                sample_id=_sample_id_from_object_key(parsed, normalized_key),
                expected_module_id=parsed.module_id,
                expected_role_id=normalize_upload_backup_role_id(
                    parsed.module_id,
                    parsed.file_role,
                ),
                filename=parsed.filename,
                path=local_path,
            ),
        )
    return tuple(samples)


def normalize_upload_backup_role_id(module_id: str, file_role: str) -> str:
    normalized_module_id = str(module_id or "").strip()
    normalized_file_role = str(file_role or "").strip()
    return UPLOAD_BACKUP_ROLE_ALIASES.get(
        (normalized_module_id, normalized_file_role),
        normalized_file_role,
    )


def predict_excel_file_role(
    path: str | Path,
    *,
    filename: str = "",
    module_rules: Sequence[ModuleRule] = MODULE_RULES,
    min_score: int = DEFAULT_MIN_SCORE,
    ambiguity_margin: int = DEFAULT_AMBIGUITY_MARGIN,
) -> ExcelSmartRolePrediction:
    workbook_path = Path(path)
    display_filename = filename or workbook_path.name
    fingerprint = fingerprint_workbook(workbook_path)
    session_file = SessionFile(
        file_id="audit",
        filename=display_filename,
        stored_filename=workbook_path.name,
        size=workbook_path.stat().st_size,
        extension=workbook_path.suffix.lower(),
        status="valid",
        fingerprint=fingerprint,
    )
    scored_roles = sorted(
        _score_session_file(session_file, module_rules),
        key=lambda item: item.score,
        reverse=True,
    )
    if not scored_roles or scored_roles[0].score < min_score:
        return ExcelSmartRolePrediction(status="unknown")

    top_role = scored_roles[0]
    second_score = scored_roles[1].score if len(scored_roles) > 1 else 0
    margin = top_role.score - second_score
    status = "ambiguous" if len(scored_roles) > 1 and margin < ambiguity_margin else "ready"
    return ExcelSmartRolePrediction(
        status=status,
        predicted_module_id=top_role.module.module_id,
        predicted_module_name=top_role.module.module_name,
        predicted_role_id=top_role.role_id,
        predicted_role_label=top_role.role_label,
        score=top_role.score,
        margin=margin,
        reasons=top_role.reasons,
    )


def _replay_sample_from_csv_row(
    row: dict[str, str],
    row_index: int,
) -> ExcelSmartReplaySample:
    sample_id = str(row.get("sample_id") or "").strip()
    expected_module_id = str(row.get("expected_module_id") or "").strip()
    expected_role_id = str(row.get("expected_role_id") or "").strip()
    filename = str(row.get("filename") or "").strip()
    raw_path = str(row.get("path") or "").strip()
    if not sample_id:
        raise ValueError(f"Replay manifest row {row_index} missing sample_id")
    if not expected_module_id:
        raise ValueError(f"Replay manifest row {row_index} missing expected_module_id")
    if not expected_role_id:
        raise ValueError(f"Replay manifest row {row_index} missing expected_role_id")
    if not raw_path:
        raise ValueError(f"Replay manifest row {row_index} missing path")

    sample_path = Path(raw_path)
    return ExcelSmartReplaySample(
        sample_id=sample_id,
        expected_module_id=expected_module_id,
        expected_role_id=normalize_upload_backup_role_id(
            expected_module_id,
            expected_role_id,
        ),
        filename=filename or sample_path.name,
        path=sample_path,
    )


def parse_upload_backup_object_key(object_key: str) -> UploadBackupObjectKeyInfo | None:
    parts = [part for part in str(object_key or "").replace("\\", "/").split("/") if part]
    if len(parts) < 5 or parts[0] != "upload-backups":
        return None

    current_layout = _parse_current_upload_backup_parts(parts)
    if current_layout is not None:
        return current_layout
    return _parse_legacy_upload_backup_parts(parts)


def _list_upload_backup_keys(
    *,
    bucket: str,
    prefix: str,
    limit: int | None,
    module_ids: Sequence[str],
    object_lister: ObjectNameLister | None,
) -> tuple[str, ...]:
    lister = object_lister or _default_list_object_names
    prefixes = (
        tuple(f"{prefix.strip('/')}/{module_id}" for module_id in module_ids)
        if module_ids
        else (prefix,)
    )
    keys: list[str] = []
    for list_prefix in prefixes:
        remaining = None if limit is None else limit - len(keys)
        if remaining is not None and remaining <= 0:
            break
        keys.extend(lister(bucket, list_prefix, True, remaining))
    return tuple(keys)


def _default_list_object_names(
    bucket: str,
    prefix: str,
    recursive: bool,
    limit: int | None,
) -> Sequence[str]:
    return list_object_names(
        bucket,
        prefix=prefix,
        recursive=recursive,
        limit=limit,
    )


def _local_sample_path(
    *,
    sample_dir: Path,
    bucket: str,
    parsed: UploadBackupObjectKeyInfo,
    object_key: str,
) -> Path:
    return (
        sample_dir
        / sanitize_object_segment(bucket)
        / sanitize_object_segment(parsed.module_id)
        / sanitize_object_segment(parsed.file_role)
        / _short_local_sample_filename(parsed.filename, object_key)
    )


def _short_local_sample_filename(filename: str, object_key: str) -> str:
    digest = hashlib.sha256(object_key.encode("utf-8")).hexdigest()[:12]
    safe_filename = sanitize_object_segment(filename)
    suffix = Path(safe_filename).suffix
    stem = safe_filename[:-len(suffix)] if suffix else safe_filename
    max_stem_length = max(
        1,
        MAX_LOCAL_SAMPLE_FILENAME_LENGTH - len(digest) - 1 - len(suffix),
    )
    short_stem = stem[:max_stem_length].strip(".-") or "sample"
    return f"{digest}-{short_stem}{suffix}"


def _download_object_to_path(
    *,
    bucket: str,
    object_key: str,
    target_path: Path,
    object_loader: ObjectLoader,
) -> None:
    target_path.parent.mkdir(parents=True, exist_ok=True)
    response = object_loader(bucket, object_key)
    try:
        with target_path.open("wb") as target_file:
            for chunk in response.stream(DOWNLOAD_CHUNK_SIZE):
                if chunk:
                    target_file.write(chunk)
    finally:
        close = getattr(response, "close", None)
        if callable(close):
            close()
        release_conn = getattr(response, "release_conn", None)
        if callable(release_conn):
            release_conn()


def _sample_id_from_object_key(
    parsed: UploadBackupObjectKeyInfo,
    object_key: str,
) -> str:
    digest = hashlib.sha256(object_key.encode("utf-8")).hexdigest()[:12]
    return f"{parsed.module_id}-{parsed.file_role}-{digest}"


def _module_rules_for_expected_context(
    module_rules: Sequence[ModuleRule],
    expected_module_id: str,
) -> tuple[ModuleRule, ...]:
    normalized_module_id = str(expected_module_id or "").strip()
    return tuple(
        rule
        for rule in module_rules
        if rule.module_id == normalized_module_id
    )


def _evaluate_replay_sample(
    sample: ExcelSmartReplaySample,
    *,
    module_rules: Sequence[ModuleRule],
    min_score: int,
    ambiguity_margin: int,
    use_expected_module_context: bool,
) -> ExcelSmartReplayRow:
    try:
        prediction_rules = (
            _module_rules_for_expected_context(
                module_rules,
                sample.expected_module_id,
            )
            if use_expected_module_context
            else module_rules
        )
        prediction = predict_excel_file_role(
            sample.path,
            filename=sample.filename,
            module_rules=prediction_rules,
            min_score=min_score,
            ambiguity_margin=ambiguity_margin,
        )
    except Exception as exc:
        return ExcelSmartReplayRow(
            sample_id=sample.sample_id,
            filename=sample.filename,
            expected_module_id=sample.expected_module_id,
            expected_role_id=sample.expected_role_id,
            predicted_module_id="",
            predicted_role_id="",
            score=0,
            margin=0,
            status="error",
            reasons=(f"Unable to fingerprint workbook: {type(exc).__name__}",),
        )

    if prediction.status == "unknown":
        status = "unknown"
    elif prediction.status == "ambiguous":
        status = "ambiguous"
    elif (
        prediction.predicted_module_id == sample.expected_module_id
        and prediction.predicted_role_id == sample.expected_role_id
    ):
        status = "correct"
    else:
        status = "mismatch"

    return ExcelSmartReplayRow(
        sample_id=sample.sample_id,
        filename=sample.filename,
        expected_module_id=sample.expected_module_id,
        expected_role_id=sample.expected_role_id,
        predicted_module_id=prediction.predicted_module_id,
        predicted_role_id=prediction.predicted_role_id,
        score=prediction.score,
        margin=prediction.margin,
        status=status,
        reasons=prediction.reasons,
    )


def _score_session_file(
    session_file: SessionFile,
    module_rules: Sequence[ModuleRule],
) -> tuple[_ScoredRole, ...]:
    scored_roles: list[_ScoredRole] = []
    for module_rule in module_rules:
        for role_rule in module_rule.roles:
            score, reasons = ExcelSmartDispatchService._score_role(session_file, role_rule)
            if score <= 0:
                continue
            scored_roles.append(
                _ScoredRole(
                    module=module_rule,
                    role_id=role_rule.role_id,
                    role_label=role_rule.label,
                    score=score,
                    reasons=tuple(reasons),
                ),
            )
    return tuple(scored_roles)


def _parse_current_upload_backup_parts(
    parts: list[str],
) -> UploadBackupObjectKeyInfo | None:
    if len(parts) < 5:
        return None
    module_id = parts[1]
    request_id = parts[2]
    file_role = parts[3]
    if not REQUEST_ID_PATTERN.fullmatch(request_id):
        return None
    return UploadBackupObjectKeyInfo(
        module_id=module_id,
        request_id=request_id,
        file_role=file_role,
        filename=_strip_archive_key_prefix(parts[4]),
    )


def _parse_legacy_upload_backup_parts(
    parts: list[str],
) -> UploadBackupObjectKeyInfo | None:
    if len(parts) < 8:
        return None
    module_id = parts[1]
    request_id = parts[5]
    file_role = parts[6]
    if not REQUEST_ID_PATTERN.fullmatch(request_id):
        return None
    return UploadBackupObjectKeyInfo(
        module_id=module_id,
        request_id=request_id,
        file_role=file_role,
        filename=_strip_timestamp_prefix(parts[7]),
    )


def _strip_archive_key_prefix(filename: str) -> str:
    match = ARCHIVE_KEY_PREFIX_PATTERN.fullmatch(filename)
    return match.group(1) if match else filename


def _strip_timestamp_prefix(filename: str) -> str:
    match = TIMESTAMP_PREFIX_PATTERN.fullmatch(filename)
    return match.group(1) if match else filename

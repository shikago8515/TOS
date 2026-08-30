from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Sequence


BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from utils import minio_storage, mysql_store


DEFAULT_BATCH_SIZE = 500
MAX_BATCH_SIZE = 5000
MAX_ANONYMIZED_SAMPLE_IDS = 25
OBJECT_LIST_PAGE_SIZE = 1000
PROCESS_RESULT_PREFIX = "process-results/"
ALLOWED_LEGACY_RESULT_EXTENSIONS = frozenset({".xls", ".xlsx", ".xlsm", ".pdf"})
DEFAULT_RESULT_CONTENT_TYPE = "application/octet-stream"


@dataclass(frozen=True)
class LegacyRearchiveCandidate:
    activity_id: str
    module_id: str
    file_id: int
    path: Path
    filename: str
    content_type: str
    expected_latest_file_id: int
    snapshot_file_ids: tuple[int, ...]


def reconcile_process_history(
    *,
    apply: bool = False,
    batch_size: int = DEFAULT_BATCH_SIZE,
    tenant_id: str | None = None,
    cursor: int = 0,
    uploads_roots: Sequence[str | Path] | None = None,
) -> dict[str, Any]:
    """核对处理历史对象；默认只读，`apply=True` 时才更新索引。"""

    safe_batch_size = max(1, min(int(batch_size or DEFAULT_BATCH_SIZE), MAX_BATCH_SIZE))
    next_cursor = max(0, int(cursor or 0))
    start_cursor = next_cursor
    normalized_tenant_id = str(tenant_id or "").strip()
    approved_roots = _approved_upload_roots(uploads_roots)
    result_bucket = minio_storage.get_minio_bucket("results")
    summary: dict[str, Any] = {
        "mode": "apply" if apply else "dry-run",
        "tenantFiltered": bool(normalized_tenant_id),
        "startCursor": next_cursor,
        "nextCursor": next_cursor,
        "scannedActivities": 0,
        "scannedFiles": 0,
        "plannedAvailable": 0,
        "plannedMissing": 0,
        "plannedSuperseded": 0,
        "legacyRearchiveCandidates": 0,
        "legacyRearchived": 0,
        "concurrentConflicts": 0,
        "unsafeLocalPathRecords": 0,
        "unsupportedStorageRecords": 0,
        "updatedRows": 0,
        "storageErrorBatches": 0,
        "stoppedForStorageError": False,
        "anonymizedActivityIds": [],
        "scannedObjectCount": 0,
        "objectListPages": 0,
        "objectListingErrors": 0,
        "orphanObjectCount": 0,
        "orphanScanSkipped": False,
        "orphanScanIssue": "",
        "anonymizedOrphanObjectIds": [],
    }
    anonymized_activity_ids: set[str] = set()
    while True:
        batch_start_cursor = next_cursor
        activities = mysql_store.list_process_history_reconciliation_batch(
            after_activity_id=batch_start_cursor,
            limit=safe_batch_size,
            tenant_id=normalized_tenant_id or None,
        )
        if not activities:
            break

        availability_updates: list[dict[str, Any]] = []
        rearchive_candidates: list[LegacyRearchiveCandidate] = []
        batch_had_storage_error = False
        for activity in activities:
            summary["scannedActivities"] += 1
            files = activity.get("files") if isinstance(activity.get("files"), list) else []
            summary["scannedFiles"] += len(files)
            try:
                activity_updates, candidate, findings = _evaluate_activity(
                    activity,
                    approved_roots=approved_roots,
                )
            except minio_storage.ObjectStorageUnavailableError:
                batch_had_storage_error = True
                break

            availability_updates.extend(activity_updates)
            if candidate is not None:
                rearchive_candidates.append(candidate)
                summary["legacyRearchiveCandidates"] += 1
            summary["unsafeLocalPathRecords"] += findings["unsafe_local_paths"]
            summary["unsupportedStorageRecords"] += findings["unsupported_storage"]
            if findings["noteworthy"]:
                anonymized_activity_ids.add(
                    _anonymized_activity_id(str(activity.get("activity_id") or ""))
                )

        if batch_had_storage_error:
            summary["storageErrorBatches"] += 1
            summary["stoppedForStorageError"] = True
            next_cursor = batch_start_cursor
            break

        _add_planned_status_counts(summary, availability_updates)
        summary["plannedAvailable"] += len(rearchive_candidates)
        if apply:
            new_file_records: list[dict[str, Any]] = []
            try:
                for candidate in rearchive_candidates:
                    new_file_records.append(_archive_legacy_local_file(candidate))
            except Exception as exc:
                if isinstance(exc, minio_storage.ObjectStorageUnavailableError):
                    summary["storageErrorBatches"] += 1
                    summary["stoppedForStorageError"] = True
                    next_cursor = batch_start_cursor
                    break
                raise

            apply_result = mysql_store.apply_process_history_reconciliation_batch(
                new_file_records=new_file_records,
                availability_updates=availability_updates,
            )
            summary["updatedRows"] += int(apply_result.get("updated_count") or 0)
            summary["legacyRearchived"] += len(apply_result.get("files") or [])
            summary["concurrentConflicts"] += int(
                apply_result.get("conflict_count") or 0
            )
        next_cursor = max(
            int(activity.get("activity_row_id") or 0)
            for activity in activities
        )
        summary["nextCursor"] = next_cursor
        if len(activities) < safe_batch_size:
            break

    summary["nextCursor"] = next_cursor
    summary["anonymizedActivityIds"] = sorted(anonymized_activity_ids)[
        :MAX_ANONYMIZED_SAMPLE_IDS
    ]
    _add_orphan_object_summary(
        summary,
        result_bucket=result_bucket,
        tenant_filtered=bool(normalized_tenant_id),
        partial_cursor=start_cursor > 0,
    )
    return summary


def _add_orphan_object_summary(
    summary: dict[str, Any],
    *,
    result_bucket: str,
    tenant_filtered: bool,
    partial_cursor: bool,
) -> None:
    if tenant_filtered:
        _skip_orphan_scan(summary, "tenant_filter_requires_global_scan")
        return
    if partial_cursor:
        _skip_orphan_scan(summary, "cursor_requires_global_scan")
        return
    if summary.get("stoppedForStorageError"):
        _skip_orphan_scan(summary, "activity_scan_incomplete")
        return

    try:
        scan_result = _scan_process_result_orphans(
            result_bucket,
            page_size=OBJECT_LIST_PAGE_SIZE,
        )
    except Exception:
        summary["orphanObjectCount"] = None
        summary["orphanScanSkipped"] = True
        summary["orphanScanIssue"] = "object_listing_unavailable"
        summary["objectListingErrors"] += 1
        return

    summary["scannedObjectCount"] = scan_result["scanned_count"]
    summary["objectListPages"] = scan_result["page_count"]
    summary["orphanObjectCount"] = scan_result["orphan_count"]
    summary["anonymizedOrphanObjectIds"] = scan_result["anonymized_orphan_ids"]


def _skip_orphan_scan(summary: dict[str, Any], issue: str) -> None:
    summary["orphanObjectCount"] = None
    summary["orphanScanSkipped"] = True
    summary["orphanScanIssue"] = issue
    summary["anonymizedOrphanObjectIds"] = []


def _scan_process_result_orphans(
    bucket: str,
    *,
    page_size: int,
) -> dict[str, Any]:
    safe_page_size = max(1, int(page_size))
    page_count = 0
    scanned_count = 0
    orphan_count = 0
    anonymized_orphan_ids: list[str] = []
    start_after: str | None = None
    while True:
        page = minio_storage.list_object_names(
            bucket,
            prefix=PROCESS_RESULT_PREFIX,
            recursive=True,
            limit=safe_page_size,
            start_after=start_after,
        )
        page_count += 1
        if not page:
            break

        last_object_name = str(page[-1] or "")
        if start_after is not None and last_object_name <= start_after:
            raise minio_storage.ObjectStorageUnavailableError(
                "Object listing pagination did not advance."
            )
        object_names = [
            object_name
            for raw_name in page
            if (object_name := str(raw_name or "").strip()).startswith(
                PROCESS_RESULT_PREFIX
            )
        ]
        indexed_names = mysql_store.list_indexed_process_history_object_keys(
            bucket,
            object_names,
        )
        scanned_count += len(object_names)
        for object_name in object_names:
            if object_name in indexed_names:
                continue
            orphan_count += 1
            if len(anonymized_orphan_ids) < MAX_ANONYMIZED_SAMPLE_IDS:
                anonymized_orphan_ids.append(_anonymized_object_id(object_name))
        if len(page) < safe_page_size:
            break
        start_after = last_object_name
    return {
        "scanned_count": scanned_count,
        "page_count": page_count,
        "orphan_count": orphan_count,
        "anonymized_orphan_ids": sorted(anonymized_orphan_ids),
    }


def _evaluate_activity(
    activity: dict[str, Any],
    *,
    approved_roots: tuple[Path, ...],
) -> tuple[list[dict[str, Any]], LegacyRearchiveCandidate | None, dict[str, int | bool]]:
    activity_id = str(activity.get("activity_id") or "").strip()
    module_id = str(activity.get("module_id") or "legacy").strip() or "legacy"
    files = [
        row
        for row in (activity.get("files") or [])
        if isinstance(row, dict) and int(row.get("file_id") or 0) > 0
    ]
    available_minio_rows: list[dict[str, Any]] = []
    missing_rows: list[dict[str, Any]] = []
    approved_local_rows: list[tuple[dict[str, Any], Path]] = []
    unsafe_local_rows: list[dict[str, Any]] = []
    unsupported_storage_rows: list[dict[str, Any]] = []

    for file_row in files:
        storage_provider = str(file_row.get("storage_provider") or "").strip().lower()
        if storage_provider in {"minio", "local-files"}:
            bucket = str(file_row.get("bucket") or "").strip()
            object_key = str(file_row.get("object_key") or "").strip()
            if bucket and object_key and minio_storage.object_exists(bucket, object_key):
                available_minio_rows.append(file_row)
            else:
                missing_rows.append(file_row)
            continue
        if storage_provider == "local-path":
            approved_path = _resolve_approved_local_file(
                str(file_row.get("object_key") or ""),
                approved_roots,
            )
            if approved_path is None:
                unsafe_local_rows.append(file_row)
            elif (
                approved_path.is_file()
                and approved_path.suffix.lower() in ALLOWED_LEGACY_RESULT_EXTENSIONS
                and _is_nonempty_file(approved_path)
            ):
                approved_local_rows.append((file_row, approved_path))
            else:
                missing_rows.append(file_row)
            continue
        unsupported_storage_rows.append(file_row)

    updates: list[dict[str, Any]] = []
    latest_available = max(
        available_minio_rows,
        key=lambda row: int(row.get("file_id") or 0),
        default=None,
    )
    for file_row in available_minio_rows:
        status = "available" if file_row is latest_available else "superseded"
        _append_availability_update_if_changed(updates, file_row, status, "")
    for file_row in missing_rows:
        _append_availability_update_if_changed(
            updates,
            file_row,
            "missing",
            "object_missing",
        )

    rearchive_candidate: LegacyRearchiveCandidate | None = None
    if latest_available is None and approved_local_rows:
        candidate_row, candidate_path = max(
            approved_local_rows,
            key=lambda item: int(item[0].get("file_id") or 0),
        )
        rearchive_candidate = LegacyRearchiveCandidate(
            activity_id=activity_id,
            module_id=module_id,
            file_id=int(candidate_row.get("file_id") or 0),
            path=candidate_path,
            filename=minio_storage.sanitize_object_segment(
                str(candidate_row.get("file_name") or candidate_path.name)
            ),
            content_type=str(candidate_row.get("content_type") or DEFAULT_RESULT_CONTENT_TYPE),
            expected_latest_file_id=max(
                int(file_row.get("file_id") or 0) for file_row in files
            ),
            snapshot_file_ids=tuple(
                sorted(int(file_row.get("file_id") or 0) for file_row in files)
            ),
        )
    for file_row, _path in approved_local_rows:
        _append_availability_update_if_changed(
            updates,
            file_row,
            "superseded",
            "",
        )

    noteworthy = bool(
        missing_rows
        or unsafe_local_rows
        or unsupported_storage_rows
        or len(available_minio_rows) > 1
        or rearchive_candidate is not None
    )
    return updates, rearchive_candidate, {
        "unsafe_local_paths": len(unsafe_local_rows),
        "unsupported_storage": len(unsupported_storage_rows),
        "noteworthy": noteworthy,
    }


def _append_availability_update_if_changed(
    updates: list[dict[str, Any]],
    file_row: dict[str, Any],
    status: str,
    reason: str,
) -> None:
    current_status = str(file_row.get("availability_status") or "unknown").strip().lower()
    current_reason = str(file_row.get("unavailable_reason") or "").strip()
    if current_status == status and current_reason == reason:
        return
    updates.append(
        {
            "file_id": file_row["file_id"],
            "status": status,
            "reason": reason,
            "expected_status": current_status,
            "expected_checked_at": file_row.get("availability_checked_at"),
        }
    )


def _archive_legacy_local_file(candidate: LegacyRearchiveCandidate) -> dict[str, Any]:
    if (
        not candidate.path.is_file()
        or candidate.path.suffix.lower() not in ALLOWED_LEGACY_RESULT_EXTENSIONS
        or not _is_nonempty_file(candidate.path)
    ):
        raise ValueError("旧结果文件在归档前已不存在、变为空或扩展名无效。")
    archive_key = hashlib.sha256(
        f"legacy\0{candidate.activity_id}\0{candidate.file_id}\0{candidate.filename}".encode(
            "utf-8"
        )
    ).hexdigest()[:32]
    bucket = minio_storage.get_minio_bucket("results")
    object_key = "/".join(
        (
            "process-results",
            "legacy",
            minio_storage.sanitize_object_segment(candidate.module_id),
            minio_storage.sanitize_object_segment(candidate.activity_id),
            "result_file",
            f"{archive_key}-{candidate.filename}",
        )
    )
    stored = minio_storage.put_object_file(
        bucket=bucket,
        object_key=object_key,
        file_path=candidate.path,
        content_type=candidate.content_type,
    )
    return {
        "request_id": candidate.activity_id,
        "bucket": stored["bucket"],
        "object_key": stored["object_key"],
        "original_filename": candidate.filename,
        "content_type": candidate.content_type,
        "file_size": int(stored.get("file_size") or 0),
        "sha256": str(stored.get("sha256") or ""),
        "archive_key": archive_key,
        "availability_status": "available",
        "reconciliation_expected_latest_file_id": candidate.expected_latest_file_id,
        "reconciliation_snapshot_file_ids": list(candidate.snapshot_file_ids),
    }


def _is_nonempty_file(path: Path) -> bool:
    try:
        return path.stat().st_size > 0
    except OSError:
        return False


def _resolve_approved_local_file(raw_path: str, approved_roots: tuple[Path, ...]) -> Path | None:
    value = str(raw_path or "").strip()
    if not value:
        return None
    supplied = Path(value)
    candidates = (supplied,) if supplied.is_absolute() else tuple(root / supplied for root in approved_roots)
    for candidate in candidates:
        try:
            resolved = candidate.resolve(strict=False)
        except (OSError, RuntimeError):
            continue
        for root in approved_roots:
            try:
                resolved.relative_to(root)
            except ValueError:
                continue
            return resolved
    return None


def _approved_upload_roots(roots: Sequence[str | Path] | None) -> tuple[Path, ...]:
    configured_roots: list[str | Path] = list(roots or [])
    if not configured_roots:
        configured_roots.append(BACKEND_ROOT / "uploads")
        backend_data_dir = os.environ.get("TMS_BACKEND_DATA_DIR", "").strip()
        if backend_data_dir:
            configured_roots.append(Path(backend_data_dir) / "uploads")
        env_roots = os.environ.get("TOS_PROCESS_HISTORY_RECONCILE_UPLOAD_ROOTS", "").strip()
        if env_roots:
            configured_roots.extend(part for part in env_roots.split(os.pathsep) if part.strip())

    normalized: list[Path] = []
    for root in configured_roots:
        try:
            resolved = Path(root).resolve(strict=False)
        except (OSError, RuntimeError):
            continue
        if resolved not in normalized:
            normalized.append(resolved)
    return tuple(normalized)


def _add_planned_status_counts(
    summary: dict[str, Any],
    updates: list[dict[str, Any]],
) -> None:
    status_keys = {
        "available": "plannedAvailable",
        "missing": "plannedMissing",
        "superseded": "plannedSuperseded",
    }
    for update in updates:
        summary_key = status_keys.get(str(update.get("status") or ""))
        if summary_key:
            summary[summary_key] += 1


def _anonymized_activity_id(activity_id: str) -> str:
    return hashlib.sha256(str(activity_id or "").encode("utf-8")).hexdigest()[:12]


def _anonymized_object_id(object_key: str) -> str:
    return hashlib.sha256(
        f"process-result-object\0{str(object_key or '')}".encode("utf-8")
    ).hexdigest()[:12]


def build_argument_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Safely reconcile process-history file indexes with object storage.",
    )
    parser.add_argument(
        "--apply",
        action="store_true",
        help="Apply idempotent status/index updates. Omit for read-only dry-run.",
    )
    parser.add_argument(
        "--batch-size",
        "--batch",
        dest="batch_size",
        type=int,
        default=DEFAULT_BATCH_SIZE,
    )
    parser.add_argument("--tenant", dest="tenant_id")
    parser.add_argument("--cursor", type=int, default=0)
    parser.add_argument(
        "--uploads-root",
        action="append",
        type=Path,
        default=[],
        help="Approved legacy uploads root; repeat to allow multiple roots.",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_argument_parser().parse_args(argv)
    if args.batch_size <= 0 or args.batch_size > MAX_BATCH_SIZE:
        raise SystemExit(f"--batch-size must be between 1 and {MAX_BATCH_SIZE}")
    if args.cursor < 0:
        raise SystemExit("--cursor must be zero or greater")
    summary = reconcile_process_history(
        apply=bool(args.apply),
        batch_size=args.batch_size,
        tenant_id=args.tenant_id,
        cursor=args.cursor,
        uploads_roots=args.uploads_root or None,
    )
    print(json.dumps(summary, ensure_ascii=False, sort_keys=True))
    return 2 if (
        summary["stoppedForStorageError"]
        or int(summary.get("objectListingErrors") or 0) > 0
    ) else 0


if __name__ == "__main__":
    raise SystemExit(main())

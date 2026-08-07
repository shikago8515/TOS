from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any


BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from modules.excel_smart_dispatch.audit import (
    ExcelSmartReplaySample,
    ExcelSmartReplayReport,
    download_upload_backup_replay_samples,
    evaluate_replay_samples,
    filter_replay_samples_by_report_status,
    load_replay_samples_from_csv,
    summarize_replay_report,
    write_replay_samples_to_csv,
)


def run_replay_audit(
    manifest_path: Path,
    *,
    use_expected_module_context: bool,
) -> tuple[tuple[ExcelSmartReplaySample, ...], ExcelSmartReplayReport]:
    samples = load_replay_samples_from_csv(manifest_path)
    return samples, evaluate_replay_samples(
        samples,
        use_expected_module_context=use_expected_module_context,
    )


def run_minio_replay_audit(
    *,
    manifest_path: Path,
    sample_dir: Path,
    limit: int | None,
    module_ids: list[str],
    use_expected_module_context: bool,
) -> tuple[tuple[ExcelSmartReplaySample, ...], ExcelSmartReplayReport]:
    samples = download_upload_backup_replay_samples(
        sample_dir=sample_dir,
        limit=limit,
        module_ids=tuple(module_ids),
    )
    write_replay_samples_to_csv(samples, manifest_path)
    return samples, evaluate_replay_samples(
        samples,
        use_expected_module_context=use_expected_module_context,
    )


def report_payload(report: ExcelSmartReplayReport) -> dict[str, Any]:
    return {
        "totalCount": report.total_count,
        "correctCount": report.correct_count,
        "mismatchCount": report.mismatch_count,
        "unknownCount": report.unknown_count,
        "ambiguousCount": report.ambiguous_count,
        "errorCount": report.error_count,
        "accuracy": report.accuracy,
        "summary": summarize_replay_report(report),
        "rows": [
            {
                "sampleId": row.sample_id,
                "filename": row.filename,
                "expectedModuleId": row.expected_module_id,
                "expectedRoleId": row.expected_role_id,
                "predictedModuleId": row.predicted_module_id,
                "predictedRoleId": row.predicted_role_id,
                "score": row.score,
                "margin": row.margin,
                "status": row.status,
                "reasons": list(row.reasons),
            }
            for row in report.rows
        ],
    }


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Replay archived Excel smart-dispatch samples against current rules.",
    )
    parser.add_argument(
        "--manifest",
        required=True,
        type=Path,
        help=(
            "CSV with sample_id, expected_module_id, expected_role_id, filename "
            "and path columns. With --from-minio-upload-backups this file is generated."
        ),
    )
    parser.add_argument(
        "--from-minio-upload-backups",
        action="store_true",
        help="Download replay samples from the configured tos-upload-backups MinIO bucket.",
    )
    parser.add_argument(
        "--sample-dir",
        type=Path,
        help="Directory for downloaded MinIO replay samples.",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=100,
        help="Maximum MinIO replay samples to download. Defaults to 100.",
    )
    parser.add_argument(
        "--all",
        action="store_true",
        help="Download all matching MinIO upload backup samples instead of applying --limit.",
    )
    parser.add_argument(
        "--module-id",
        action="append",
        default=[],
        help="Optional module id filter. Can be repeated.",
    )
    parser.add_argument(
        "--output",
        type=Path,
        help="Optional JSON report output path. Defaults to stdout.",
    )
    parser.add_argument(
        "--summary-output",
        type=Path,
        help="Optional JSON summary output path.",
    )
    parser.add_argument(
        "--clean-manifest",
        type=Path,
        help="Optional CSV manifest containing samples whose replay status is not error.",
    )
    parser.add_argument(
        "--use-expected-module-context",
        action="store_true",
        help="Evaluate each sample only against its expected module rule, matching scoped UI detection.",
    )
    parser.add_argument(
        "--fail-on-mismatch",
        action="store_true",
        help="Exit with code 2 when any sample is mismatch, unknown or ambiguous.",
    )
    args = parser.parse_args()

    if not args.all and args.limit <= 0:
        parser.error("--limit must be a positive integer.")
    limit = None if args.all else args.limit
    try:
        if args.from_minio_upload_backups:
            if args.sample_dir is None:
                parser.error("--sample-dir is required with --from-minio-upload-backups.")
            samples, report = run_minio_replay_audit(
                manifest_path=args.manifest,
                sample_dir=args.sample_dir,
                limit=limit,
                module_ids=args.module_id,
                use_expected_module_context=args.use_expected_module_context,
            )
        else:
            samples, report = run_replay_audit(
                args.manifest,
                use_expected_module_context=args.use_expected_module_context,
            )
    except Exception as exc:
        sys.stderr.write(
            "ERROR: unable to read replay samples. "
            "For MinIO mode, check storage.minio endpoint/access_key/secret_key/secure "
            "or start the configured MinIO service.\n"
        )
        sys.stderr.write(f"DETAIL: {type(exc).__name__}: {exc}\n")
        return 1

    if args.clean_manifest:
        clean_samples = filter_replay_samples_by_report_status(
            samples,
            report,
            excluded_statuses=("error",),
        )
        write_replay_samples_to_csv(clean_samples, args.clean_manifest)

    payload = report_payload(report)
    if args.summary_output:
        args.summary_output.write_text(
            json.dumps(payload["summary"], ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
    content = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    if args.output:
        args.output.write_text(content, encoding="utf-8")
    else:
        sys.stdout.write(content)

    if args.fail_on_mismatch and (
        report.mismatch_count > 0
        or report.unknown_count > 0
        or report.ambiguous_count > 0
    ):
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

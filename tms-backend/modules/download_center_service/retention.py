from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import datetime, timedelta, timezone
from typing import Any

from modules.download_center_service import repository
from utils.request_identity import DataScope
from utils.settings import get_settings


DEFAULT_RETENTION_DAYS = 60
DEFAULT_SCAN_INTERVAL_SECONDS = 3600
DEFAULT_BATCH_SIZE = 500
MAX_STAGE_BATCHES_PER_CYCLE = 100
MAX_REFERENCE_SYNC_BATCHES_PER_CYCLE = 200


@dataclass(frozen=True, slots=True)
class RetentionPolicy:
    enabled: bool = False
    retention_days: int = DEFAULT_RETENTION_DAYS
    scan_interval_seconds: int = DEFAULT_SCAN_INTERVAL_SECONDS
    batch_size: int = DEFAULT_BATCH_SIZE
    dry_run: bool = True


def get_retention_policy() -> RetentionPolicy:
    configured = _configured_defaults()
    stored = repository.read_retention_settings() or {}
    return RetentionPolicy(
        enabled=_as_bool(stored.get("enabled"), configured.enabled),
        retention_days=_bounded_int(
            stored.get("retention_days"),
            configured.retention_days,
            minimum=1,
            maximum=3650,
        ),
        scan_interval_seconds=_bounded_int(
            stored.get("scan_interval_seconds"),
            configured.scan_interval_seconds,
            minimum=300,
            maximum=86400,
        ),
        batch_size=_bounded_int(
            stored.get("batch_size"),
            configured.batch_size,
            minimum=10,
            maximum=1000,
        ),
        dry_run=_as_bool(stored.get("dry_run"), configured.dry_run),
    )


def update_retention_policy(payload: dict[str, Any], scope: DataScope) -> RetentionPolicy:
    policy = RetentionPolicy(
        enabled=bool(payload.get("enabled")),
        retention_days=_bounded_int(
            payload.get("retention_days"),
            DEFAULT_RETENTION_DAYS,
            minimum=1,
            maximum=3650,
        ),
        scan_interval_seconds=_bounded_int(
            payload.get("scan_interval_seconds"),
            DEFAULT_SCAN_INTERVAL_SECONDS,
            minimum=300,
            maximum=86400,
        ),
        batch_size=_bounded_int(
            payload.get("batch_size"),
            DEFAULT_BATCH_SIZE,
            minimum=10,
            maximum=1000,
        ),
        dry_run=bool(payload.get("dry_run")),
    )
    repository.upsert_retention_settings(asdict(policy), scope)
    repository.refresh_retention_deadlines(policy.retention_days)
    return policy


def get_retention_status() -> dict[str, Any]:
    policy = get_retention_policy()
    runtime = repository.read_retention_runtime_status()
    return {
        "settings": policy_payload(policy),
        "preview": repository.read_retention_preview(policy.retention_days),
        **runtime,
    }


def get_retention_preview() -> dict[str, Any]:
    policy = get_retention_policy()
    return {
        "settings": policy_payload(policy),
        "preview": repository.read_retention_preview(policy.retention_days),
    }


def run_retention_cycle(
    *,
    trigger_type: str,
    triggered_by: str,
    scope: DataScope,
    force: bool = False,
) -> dict[str, Any]:
    policy = get_retention_policy()
    if not policy.enabled and not force:
        return {
            "status": "disabled",
            "message": "自动清理未启用。",
            "settings": policy_payload(policy),
        }

    with repository.retention_scan_lock() as acquired:
        if not acquired:
            return {
                "status": "busy",
                "message": "已有清理任务正在运行。",
                "settings": policy_payload(policy),
            }

        sync_result = _sync_pending_artifact_references(policy.batch_size)
        if bool(sync_result.get("hasMore")):
            return {
                "status": "syncing",
                "message": "正在补齐历史批次文件索引，本轮未执行删除。",
                "settings": policy_payload(policy),
                "artifactSync": sync_result,
            }

        repository.refresh_retention_deadlines(policy.retention_days)
        preview = repository.read_retention_preview(policy.retention_days)
        cutoff_at = (
            datetime.now(timezone.utc).replace(tzinfo=None)
            - timedelta(days=policy.retention_days)
        )
        run_id = repository.create_retention_run(
            trigger_type=trigger_type,
            triggered_by=triggered_by,
            dry_run=policy.dry_run,
            retention_days=policy.retention_days,
            cutoff_at=cutoff_at,
            preview=preview,
        )

        if policy.dry_run:
            repository.finish_retention_run(run_id, status="dry-run")
            return {
                "status": "dry-run",
                "runId": run_id,
                "settings": policy_payload(policy),
                "preview": preview,
                "artifactSync": sync_result,
            }

        totals = {
            "deletedActivityCount": 0,
            "deletedBatchCount": 0,
            "deletedFileCount": 0,
            "cleanupQueuedCount": 0,
        }
        try:
            for _ in range(MAX_STAGE_BATCHES_PER_CYCLE):
                activity_result = repository.stage_expired_activities(
                    retention_days=policy.retention_days,
                    limit=policy.batch_size,
                    scope=scope,
                )
                batch_result = repository.stage_expired_standalone_batches(
                    retention_days=policy.retention_days,
                    limit=policy.batch_size,
                    scope=scope,
                )
                _add_delete_totals(totals, activity_result)
                _add_delete_totals(totals, batch_result)
                if (
                    int(activity_result.get("deletedActivityCount") or 0) == 0
                    and int(batch_result.get("deletedBatchCount") or 0) == 0
                ):
                    break

            repository.prune_retention_housekeeping()
            repository.finish_retention_run(run_id, status="success", **{
                "deleted_activity_count": totals["deletedActivityCount"],
                "deleted_batch_count": totals["deletedBatchCount"],
                "deleted_file_count": totals["deletedFileCount"],
                "cleanup_queued_count": totals["cleanupQueuedCount"],
            })
        except Exception as exc:
            repository.finish_retention_run(
                run_id,
                status="failed",
                deleted_activity_count=totals["deletedActivityCount"],
                deleted_batch_count=totals["deletedBatchCount"],
                deleted_file_count=totals["deletedFileCount"],
                cleanup_queued_count=totals["cleanupQueuedCount"],
                error_message=str(exc),
            )
            raise

        from modules.download_center_service.cleanup_worker import wake_cleanup_worker

        wake_cleanup_worker()
        return {
            "status": "success",
            "runId": run_id,
            "settings": policy_payload(policy),
            "preview": preview,
            "artifactSync": sync_result,
            **totals,
        }


def _sync_pending_artifact_references(batch_size: int) -> dict[str, int | bool]:
    totals: dict[str, int | bool] = {
        "syncedBatchCount": 0,
        "syncedReferenceCount": 0,
        "hasMore": False,
    }
    for _ in range(MAX_REFERENCE_SYNC_BATCHES_PER_CYCLE):
        result = repository.sync_pending_batch_artifact_references(limit=batch_size)
        totals["syncedBatchCount"] = int(totals["syncedBatchCount"]) + int(
            result.get("syncedBatchCount") or 0
        )
        totals["syncedReferenceCount"] = int(totals["syncedReferenceCount"]) + int(
            result.get("syncedReferenceCount") or 0
        )
        totals["hasMore"] = bool(result.get("hasMore"))
        if not totals["hasMore"]:
            break
    return totals


def _add_delete_totals(totals: dict[str, int], result: dict[str, int]) -> None:
    for key in totals:
        totals[key] += int(result.get(key) or 0)


def _configured_defaults() -> RetentionPolicy:
    settings = get_settings()
    download_center = settings.get("download_center", {})
    retention = download_center.get("retention", {}) if isinstance(download_center, dict) else {}
    if not isinstance(retention, dict):
        retention = {}
    return RetentionPolicy(
        enabled=_as_bool(retention.get("enabled"), False),
        retention_days=_bounded_int(
            retention.get("retention_days"),
            DEFAULT_RETENTION_DAYS,
            minimum=1,
            maximum=3650,
        ),
        scan_interval_seconds=_bounded_int(
            retention.get("scan_interval_seconds"),
            DEFAULT_SCAN_INTERVAL_SECONDS,
            minimum=300,
            maximum=86400,
        ),
        batch_size=_bounded_int(
            retention.get("batch_size"),
            DEFAULT_BATCH_SIZE,
            minimum=10,
            maximum=1000,
        ),
        dry_run=_as_bool(retention.get("dry_run"), True),
    )


def policy_payload(policy: RetentionPolicy) -> dict[str, Any]:
    return {
        "enabled": policy.enabled,
        "retentionDays": policy.retention_days,
        "scanIntervalSeconds": policy.scan_interval_seconds,
        "batchSize": policy.batch_size,
        "dryRun": policy.dry_run,
    }


def _as_bool(value: Any, fallback: bool) -> bool:
    if value is None:
        return fallback
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value != 0
    normalized = str(value).strip().lower()
    if normalized in {"1", "true", "yes", "on"}:
        return True
    if normalized in {"0", "false", "no", "off"}:
        return False
    return fallback


def _bounded_int(value: Any, fallback: int, *, minimum: int, maximum: int) -> int:
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        parsed = fallback
    return max(minimum, min(parsed, maximum))

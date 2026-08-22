from __future__ import annotations

import logging
import threading
from collections.abc import Callable
from typing import Any

from modules.download_center_service import repository
from utils.minio_storage import delete_objects


logger = logging.getLogger(__name__)
DEFAULT_BATCH_SIZE = 500
IDLE_POLL_SECONDS = 30.0
ERROR_POLL_SECONDS = 15.0
MAX_RETRY_DELAY_SECONDS = 300

_state_lock = threading.Lock()
_wake_event = threading.Event()
_stop_event = threading.Event()
_worker_thread: threading.Thread | None = None


def start_cleanup_worker() -> None:
    """启动单进程后台清理线程；数据库 claim token 负责跨进程互斥。"""

    global _worker_thread
    with _state_lock:
        if _worker_thread is not None and _worker_thread.is_alive():
            return
        _stop_event.clear()
        _wake_event.clear()
        _worker_thread = threading.Thread(
            target=_worker_loop,
            name="tos-object-cleanup",
            daemon=True,
        )
        _worker_thread.start()


def stop_cleanup_worker(timeout_seconds: float = 5.0) -> None:
    global _worker_thread
    with _state_lock:
        worker = _worker_thread
        _stop_event.set()
        _wake_event.set()
    if worker is not None and worker.is_alive():
        worker.join(timeout=max(0.0, timeout_seconds))
    with _state_lock:
        if _worker_thread is worker and (worker is None or not worker.is_alive()):
            _worker_thread = None


def wake_cleanup_worker() -> None:
    """通知 worker 立即处理；尚未启动时任务仍由数据库持久保存。"""

    _wake_event.set()


def process_cleanup_batch(
    *,
    batch_size: int = DEFAULT_BATCH_SIZE,
    objects_remover: Callable[[list[tuple[str, str]]], int] = delete_objects,
) -> dict[str, int]:
    """领取并处理一批任务；进程崩溃后 stale claim 会被其他 worker 重领。"""

    sync_result = repository.sync_pending_batch_artifact_references(limit=batch_size)
    if bool(sync_result.get("hasMore")):
        return {
            "claimedCount": 0,
            "deletedObjectCount": 0,
            "failedCount": 0,
            "syncedBatchCount": int(sync_result.get("syncedBatchCount") or 0),
        }

    claim_token, rows = repository.claim_cleanup_jobs(limit=batch_size)
    if not rows:
        return {"claimedCount": 0, "deletedObjectCount": 0, "failedCount": 0}

    cleanup_ids = [int(row.get("cleanup_id") or 0) for row in rows]
    try:
        referenced_ids = repository.find_referenced_cleanup_job_ids(rows)
        if referenced_ids:
            repository.complete_cleanup_jobs(sorted(referenced_ids), claim_token)
        removable_rows = [
            row for row in rows
            if int(row.get("cleanup_id") or 0) not in referenced_ids
        ]
        removable_ids = [int(row.get("cleanup_id") or 0) for row in removable_rows]
        locations = [
            (str(row.get("bucket") or ""), str(row.get("object_key") or ""))
            for row in removable_rows
        ]
        if not removable_rows:
            return {
                "claimedCount": len(rows),
                "deletedObjectCount": 0,
                "failedCount": 0,
                "referencedCount": len(referenced_ids),
            }
        deleted_count = int(objects_remover(locations))
    except Exception as exc:
        highest_attempt = max(int(row.get("attempt_count") or 1) for row in rows)
        retry_delay = min(MAX_RETRY_DELAY_SECONDS, 2 ** min(highest_attempt, 8))
        repository.fail_cleanup_jobs(
            cleanup_ids,
            claim_token,
            str(exc),
            retry_delay_seconds=retry_delay,
        )
        logger.warning(
            "Object cleanup batch failed; jobs will retry: count=%s attempt=%s error=%s",
            len(rows),
            highest_attempt,
            exc,
        )
        return {
            "claimedCount": len(rows),
            "deletedObjectCount": 0,
            "failedCount": len(rows),
        }

    repository.complete_cleanup_jobs(removable_ids, claim_token)
    return {
        "claimedCount": len(rows),
        "deletedObjectCount": deleted_count,
        "failedCount": 0,
        "referencedCount": len(referenced_ids),
    }


def _worker_loop() -> None:
    while not _stop_event.is_set():
        try:
            result = process_cleanup_batch()
            if result["claimedCount"] > 0 or result.get("syncedBatchCount", 0) > 0:
                continue
            wait_seconds = IDLE_POLL_SECONDS
        except Exception:
            logger.exception("Download center object cleanup worker failed before claiming a batch.")
            wait_seconds = ERROR_POLL_SECONDS

        _wake_event.wait(wait_seconds)
        _wake_event.clear()

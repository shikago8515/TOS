from __future__ import annotations

import logging
import threading

from modules.download_center_service import retention
from utils.request_identity import DataScope


logger = logging.getLogger(__name__)
MINIMUM_WAIT_SECONDS = 5.0
SYSTEM_RETENTION_SCOPE = DataScope(
    tenant_id=None,
    user_id=None,
    username="system-retention",
    permissions=(),
    visibility="global",
)

_state_lock = threading.Lock()
_wake_event = threading.Event()
_stop_event = threading.Event()
_worker_thread: threading.Thread | None = None


def start_retention_worker() -> None:
    global _worker_thread
    with _state_lock:
        if _worker_thread is not None and _worker_thread.is_alive():
            return
        _stop_event.clear()
        _wake_event.clear()
        _worker_thread = threading.Thread(
            target=_worker_loop,
            name="tos-download-retention",
            daemon=True,
        )
        _worker_thread.start()


def stop_retention_worker(timeout_seconds: float = 5.0) -> None:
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


def wake_retention_worker() -> None:
    _wake_event.set()


def process_retention_cycle(*, force: bool = False, triggered_by: str = "system") -> dict[str, object]:
    return retention.run_retention_cycle(
        trigger_type="manual" if force else "schedule",
        triggered_by=triggered_by,
        scope=SYSTEM_RETENTION_SCOPE,
        force=force,
    )


def _worker_loop() -> None:
    wait_seconds = _current_scan_interval_seconds()
    while not _stop_event.is_set():
        # 启动服务或保存策略时只重新排期，不立即触发真实删除。自动清理必须等到
        # 完整扫描周期到期；管理员手动执行仍由 /retention/run 显式触发。
        woke_for_reschedule = _wake_event.wait(max(MINIMUM_WAIT_SECONDS, wait_seconds))
        _wake_event.clear()
        if _stop_event.is_set():
            break
        if woke_for_reschedule:
            wait_seconds = _current_scan_interval_seconds()
            continue

        try:
            process_retention_cycle()
        except Exception:
            logger.exception(
                "Download center retention worker failed; the next retry will use the configured scan interval."
            )
        wait_seconds = _current_scan_interval_seconds()


def _current_scan_interval_seconds() -> float:
    try:
        return max(
            MINIMUM_WAIT_SECONDS,
            float(retention.get_retention_policy().scan_interval_seconds),
        )
    except Exception:
        logger.exception("Failed to read download center retention scan interval.")
        return float(retention.DEFAULT_SCAN_INTERVAL_SECONDS)

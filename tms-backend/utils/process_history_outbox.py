from __future__ import annotations

import errno
import hashlib
import json
import logging
import os
import re
import shutil
import threading
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlsplit
from uuid import UUID

import httpx

from modules.excel_smart_dispatch.archive_outbox import (
    DEFAULT_MAX_BYTES,
    RETRY_DELAYS_SECONDS,
    ArchivePermanentError,
    ArchiveSpoolResult,
    ArchiveTransientError,
    ExcelSmartArchiveOutbox,
)
from utils.public_error_utils import sanitize_public_text
from utils.request_identity import DataScope, current_request_data_scope


logger = logging.getLogger(__name__)

ARCHIVE_MODE_ENV = "TOS_PROCESS_HISTORY_ARCHIVE_MODE"
ARCHIVE_URL_ENV = "TOS_PROCESS_HISTORY_ARCHIVE_URL"
ARCHIVE_TOKEN_ENV = "TOS_PROCESS_HISTORY_ARCHIVE_TOKEN"
ARCHIVE_WRITER_ID_ENV = "TOS_PROCESS_HISTORY_ARCHIVE_WRITER_ID"
LEGACY_DISABLE_LOCAL_ENV = "TOS_PROCESS_HISTORY_DISABLE_LOCAL_ARCHIVE"
LEGACY_ALLOW_REMOTE_ENV = "TOS_ALLOW_REMOTE_HISTORY_ARCHIVE"
OUTBOX_MAX_BYTES_ENV = "TOS_PROCESS_HISTORY_OUTBOX_MAX_BYTES"
OUTBOX_RETENTION_DAYS_ENV = "TOS_PROCESS_HISTORY_OUTBOX_RETENTION_DAYS"
DEFAULT_OUTBOX_RETENTION_DAYS = 7
DIRECTORY_REMOVE_MAX_ATTEMPTS = 16
OUTBOX_WARNING_RATIO = 0.8
PROCESS_HISTORY_EXTENSIONS = frozenset({".xls", ".xlsx", ".xlsm", ".pdf"})
REQUEST_ID_PATTERN = re.compile(r"^[a-f0-9]{32}$")
MODULE_ID_PATTERN = re.compile(r"^[a-z0-9][a-z0-9-]{0,127}$")
WRITER_ID_PATTERN = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")
ARCHIVE_TIMEOUT = httpx.Timeout(connect=60.0, read=1800.0, write=60.0, pool=60.0)
ARCHIVE_WARNING = "处理结果历史文件暂时无法保存，当前结果仍可下载。"
RESULT_DOWNLOAD_PATH_PATTERN = re.compile(
    r"^/api/process-history/files/([1-9][0-9]*)/download$"
)
STAGING_TASK_PATTERN = re.compile(r"^\.staging-([a-f0-9]{32})$")
PROCESS_HISTORY_TASK_STATUSES = frozenset(
    {
        "queued",
        "processing",
        "retry_wait",
        "waiting_config",
        "completed",
        "partial_failed",
        "failed",
    }
)


def _is_transient_directory_not_empty(exc: OSError) -> bool:
    return (
        getattr(exc, "winerror", None) == 145
        or exc.errno in {errno.ENOTEMPTY, 145}
    )


def _remove_directory_tree(path: Path) -> None:
    """有界重试 Windows 空目录元数据延迟；不等待、不吞掉真实删除错误。"""

    target = Path(path)
    last_error: OSError | None = None
    for _attempt in range(DIRECTORY_REMOVE_MAX_ATTEMPTS):
        try:
            shutil.rmtree(target)
        except FileNotFoundError:
            return
        except OSError as exc:
            if not _is_transient_directory_not_empty(exc):
                raise
            last_error = exc
        if not target.exists():
            return
        try:
            # 完整枚举并关闭句柄，确认并刷新当前目录视图后立即重试。
            with os.scandir(target) as entries:
                tuple(entries)
        except FileNotFoundError:
            return
    if last_error is not None:
        raise last_error
    raise OSError(errno.ENOTEMPTY, "目录暂时无法清理。")


def _remove_empty_directory(path: Path) -> bool:
    target = Path(path)
    for _attempt in range(DIRECTORY_REMOVE_MAX_ATTEMPTS):
        try:
            target.rmdir()
            return True
        except FileNotFoundError:
            return True
        except OSError as exc:
            if not _is_transient_directory_not_empty(exc):
                return False
            try:
                if any(target.iterdir()):
                    return False
            except FileNotFoundError:
                return True
    return False


@dataclass(frozen=True, slots=True)
class ProcessHistoryArchiveConfiguration:
    mode: str
    archive_url: str = ""
    token: str = ""
    writer_id: str = ""
    issue_code: str = ""
    legacy_configuration: bool = False

    @property
    def is_ready(self) -> bool:
        if self.mode == "local":
            return True
        if self.mode != "remote" or self.issue_code:
            return False
        return bool(self.archive_url and self.token and self.writer_id)


class ProcessHistoryOutbox(ExcelSmartArchiveOutbox):
    """处理历史主归档队列；复用 Excel Smart outbox 的恢复与状态机制。"""

    def __init__(self, root: str | Path, *, max_bytes: int = DEFAULT_MAX_BYTES) -> None:
        super().__init__(
            root,
            max_bytes=max_bytes,
            allowed_extensions=set(PROCESS_HISTORY_EXTENSIONS),
        )

    def enqueue_result(
        self,
        *,
        module_id: str,
        request_id: str,
        file_path: str | Path,
        original_filename: str,
        content_type: str,
        data_scope: DataScope | None = None,
        history_record: dict[str, Any] | None = None,
    ) -> ArchiveSpoolResult:
        archive_key = stable_process_history_archive_key(
            module_id=module_id,
            request_id=request_id,
            job_type="result",
            original_filename=original_filename,
        )
        return self._enqueue_process_history_task(
            archive_key=archive_key,
            module_id=module_id,
            request_id=request_id,
            job_type="result",
            file_path=Path(file_path),
            original_filename=original_filename,
            content_type=content_type,
            data_scope=data_scope,
            history_record=history_record,
        )

    def enqueue_failure(
        self,
        *,
        module_id: str,
        request_id: str,
        message: str,
        duration_ms: int,
        data_scope: DataScope | None = None,
    ) -> ArchiveSpoolResult:
        archive_key = stable_process_history_archive_key(
            module_id=module_id,
            request_id=request_id,
            job_type="failure",
        )
        return self._enqueue_process_history_task(
            archive_key=archive_key,
            module_id=module_id,
            request_id=request_id,
            job_type="failure",
            file_path=None,
            original_filename="",
            content_type="",
            data_scope=data_scope,
            history_record={
                "message": sanitize_public_text(message)[:2000],
                "duration_ms": max(0, int(duration_ms)),
            },
        )

    def complete_task(
        self,
        task_dir: Path,
        task: dict[str, Any],
        result_metadata: dict[str, object],
    ) -> None:
        task["status"] = "completed"
        task["next_retry_at"] = ""
        task["result_metadata"] = dict(result_metadata)
        self.update_task(task_dir, task)
        payload_name = str(task.get("payload_name") or "")
        if payload_name:
            (task_dir / payload_name).unlink(missing_ok=True)

    def set_waiting_config(self, request_id: str) -> None:
        request_dir = self.jobs_root / request_id
        with self._lock:
            for task_dir in self._task_dirs(request_dir) if request_dir.is_dir() else []:
                task = self._read_manifest(task_dir)
                if task.get("status") == "queued":
                    task["status"] = "waiting_config"
                    task["next_retry_at"] = ""
                    self.update_task(task_dir, task)

    def request_belongs_to_scope(self, request_id: str, scope: DataScope) -> bool:
        if scope.is_legacy_all:
            return True
        request_dir = self.jobs_root / request_id
        tasks = self._read_request_tasks(request_dir)
        if not tasks:
            return False
        for task in tasks:
            raw_scope = task.get("data_scope")
            if not isinstance(raw_scope, dict):
                return False
            if str(raw_scope.get("tenant_id") or "") != str(scope.tenant_id or ""):
                return False
            if scope.visibility == "owner" and (
                str(raw_scope.get("user_id") or "") != str(scope.user_id or "")
            ):
                return False
        return True

    def get_request_status(self, request_id: str) -> dict[str, Any]:
        self._validate_request_id(request_id)
        request_dir = self.jobs_root / request_id
        corrupt_manifest_count = self._corrupt_manifest_count(request_dir)
        if corrupt_manifest_count <= 0:
            status = super().get_request_status(request_id)
            status["corrupt_manifest_count"] = 0
            status["issue_code"] = ""
            return status

        valid_tasks = self._read_request_tasks(request_dir)
        if valid_tasks:
            status = super().get_request_status(request_id)
            status["status"] = "partial_failed"
            status["message"] = self._status_message("partial_failed")
            warnings = list(status.get("history_warnings") or [])
            warnings.append("归档任务记录损坏，需要人工处理。")
            status["history_warnings"] = warnings
        else:
            status = {
                "request_id": request_id,
                "status": "failed",
                "message": "归档任务记录损坏，需要人工处理。",
                "source_files": {"total": 0, "completed": 0, "failed": 0},
                "result_status": "failed",
                "attempts": 0,
                "next_retry_at": "",
                "result_file_id": None,
                "result_download_path": None,
                "result_download_backend_target": None,
                "result_file": None,
                "history_warnings": ["归档任务记录损坏，需要人工处理。"],
            }
        status["corrupt_manifest_count"] = corrupt_manifest_count
        status["issue_code"] = "outbox_manifest_corrupt"
        return status

    def retry_request(self, request_id: str) -> dict[str, Any]:
        self._validate_request_id(request_id)
        request_dir = self.jobs_root / request_id
        if not request_dir.is_dir():
            raise FileNotFoundError("归档任务不存在")
        found_task = False
        with self._lock:
            for task_dir in self._task_dirs(request_dir):
                try:
                    task = self._read_manifest(task_dir)
                except (OSError, ValueError, json.JSONDecodeError):
                    continue
                found_task = True
                if task.get("status") not in {"failed", "retry_wait", "waiting_config"}:
                    continue
                task["status"] = "queued"
                task["next_retry_at"] = ""
                task["updated_at"] = self._now_iso()
                self._write_manifest(task_dir, task)
        if not found_task and self._corrupt_manifest_count(request_dir) <= 0:
            raise FileNotFoundError("归档任务不存在")
        return self.get_request_status(request_id)

    def recover_interrupted_tasks(self) -> int:
        with self._lock:
            recovered = self._recover_staging_tasks_locked()
        return recovered + super().recover_interrupted_tasks()

    def cleanup_completed(
        self,
        *,
        now: datetime | None = None,
        retention_days: int = 7,
    ) -> int:
        # staging 清理若曾因文件占用失败，随每小时保留期清理再次尝试，
        # 避免一次启动故障让残留永久占用队列容量。
        current_time = now or datetime.now(UTC)
        threshold = current_time - timedelta(days=max(0, retention_days))
        removed = 0
        with self._lock:
            self._recover_staging_tasks_locked()
            for request_dir in list(self.jobs_root.iterdir()):
                if (
                    not request_dir.is_dir()
                    or not REQUEST_ID_PATTERN.fullmatch(request_dir.name)
                ):
                    continue
                for task_dir in self._task_dirs(request_dir):
                    try:
                        task = self._read_manifest(task_dir)
                        updated_at = datetime.fromisoformat(
                            str(task.get("updated_at") or "")
                        )
                    except (OSError, ValueError, json.JSONDecodeError):
                        continue
                    if task.get("status") != "completed" or updated_at > threshold:
                        continue
                    try:
                        _remove_directory_tree(task_dir)
                    except OSError:
                        logger.warning(
                            "Completed process history task could not be cleaned"
                        )
                        continue
                    removed += 1
                _remove_empty_directory(request_dir)
        return removed

    def stats(self) -> dict[str, Any]:
        status_counts: dict[str, int] = {}
        oldest_created_at = ""
        corrupt_manifest_count = 0
        staging_task_count = 0
        with self._lock:
            for request_dir in self.jobs_root.iterdir():
                if not request_dir.is_dir() or not REQUEST_ID_PATTERN.fullmatch(request_dir.name):
                    continue
                staging_task_count += len(self._staging_paths(request_dir))
                for task_dir in self._task_dirs(request_dir):
                    try:
                        task = self._read_manifest(task_dir)
                    except (OSError, ValueError, json.JSONDecodeError):
                        corrupt_manifest_count += 1
                        continue
                    status = str(task.get("status") or "failed")
                    status_counts[status] = status_counts.get(status, 0) + 1
                    if status != "completed":
                        created_at = str(task.get("created_at") or "")
                        if created_at and (not oldest_created_at or created_at < oldest_created_at):
                            oldest_created_at = created_at
            # 容量门禁统计整个受管目录，确保异常退出遗留的 staging 文件也会
            # 出现在 readiness 告警里，而不是只计入已写完 manifest 的任务。
            total_queue_bytes = self._managed_disk_bytes()
        outstanding_count = sum(
            count for status, count in status_counts.items() if status != "completed"
        ) + corrupt_manifest_count + staging_task_count
        return {
            "status_counts": status_counts,
            "outstanding_count": outstanding_count,
            "oldest_created_at": oldest_created_at,
            "corrupt_manifest_count": corrupt_manifest_count,
            "staging_task_count": staging_task_count,
            # 保留旧字段名兼容 readiness/客户端，但现在统计完整队列占用，
            # 包含 manifest、failure 任务与残留 staging，而非只统计结果 payload。
            "payload_bytes": total_queue_bytes,
            "queue_bytes": total_queue_bytes,
            "max_bytes": self.max_bytes,
        }

    def _enqueue_process_history_task(
        self,
        *,
        archive_key: str,
        module_id: str,
        request_id: str,
        job_type: str,
        file_path: Path | None,
        original_filename: str,
        content_type: str,
        data_scope: DataScope | None,
        history_record: dict[str, Any] | None,
    ) -> ArchiveSpoolResult:
        self._validate_request_id(request_id)
        if not MODULE_ID_PATTERN.fullmatch(module_id):
            raise ValueError("module_id 格式无效")
        if job_type not in {"result", "failure"}:
            raise ValueError("处理历史任务类型无效")

        source: Path | None = None
        safe_filename = ""
        if job_type == "result":
            safe_filename = self._validate_filename(original_filename)
            source = Path(file_path or "").resolve()
            if not source.is_file() or source.stat().st_size <= 0:
                raise ValueError("待归档文件不存在或为空")

        request_dir = self.jobs_root / request_id
        task_dir = request_dir / archive_key
        with self._lock:
            if task_dir.is_dir():
                self._read_manifest(task_dir)
                return ArchiveSpoolResult(archive_key=archive_key, spool_method="existing")
            payload_size = source.stat().st_size if source else 0
            if self._managed_disk_bytes() + payload_size > self.max_bytes:
                raise ValueError("本地待归档缓存空间不足")

            request_dir.mkdir(parents=True, exist_ok=True)
            staging_dir = request_dir / f".staging-{archive_key}"
            staging_dir.mkdir(parents=False, exist_ok=False)
            extension = Path(safe_filename).suffix.lower() if safe_filename else ""
            payload_name = f"payload{extension}" if source else ""
            spool_method = "none"
            try:
                if source:
                    spool_method = "hardlink"
                    try:
                        os.link(source, staging_dir / payload_name)
                    except OSError:
                        shutil.copy2(source, staging_dir / payload_name)
                        spool_method = "copy"
                now = self._now_iso()
                manifest: dict[str, Any] = {
                    "schema_version": 1,
                    "archive_key": archive_key,
                    "module_id": module_id,
                    "request_id": request_id,
                    "artifact_type": job_type,
                    "job_type": job_type,
                    "file_role": "result_file" if job_type == "result" else "",
                    "original_filename": safe_filename,
                    "content_type": str(content_type or ""),
                    "payload_name": payload_name,
                    "spool_method": spool_method,
                    "status": "queued",
                    "attempts": 0,
                    "next_retry_at": "",
                    "created_at": now,
                    "updated_at": now,
                    "result_metadata": {},
                    "history_record": _safe_history_record(history_record),
                }
                effective_scope = data_scope or current_request_data_scope()
                if effective_scope and not effective_scope.is_legacy_all:
                    manifest["data_scope"] = {
                        "tenant_id": str(effective_scope.tenant_id or ""),
                        "user_id": str(effective_scope.user_id or ""),
                        "username": str(effective_scope.username or "")[:64],
                    }
                self._write_manifest(staging_dir, manifest)
                if self._managed_disk_bytes() > self.max_bytes:
                    raise ValueError("本地待归档缓存空间不足")
                os.replace(staging_dir, task_dir)
            except Exception:
                try:
                    _remove_directory_tree(staging_dir)
                except OSError:
                    pass
                raise
        return ArchiveSpoolResult(archive_key=archive_key, spool_method=spool_method)

    def _managed_disk_bytes(self) -> int:
        return self._directory_file_bytes(self.jobs_root)

    def _recover_staging_tasks_locked(self) -> int:
        recovered = 0
        for request_dir in list(self.jobs_root.iterdir()):
            if not request_dir.is_dir() or not REQUEST_ID_PATTERN.fullmatch(request_dir.name):
                continue
            for staging_path in self._staging_paths(request_dir):
                match = STAGING_TASK_PATTERN.fullmatch(staging_path.name)
                if match is None or staging_path.is_symlink() or not staging_path.is_dir():
                    self._remove_staging_path(staging_path)
                    continue
                archive_key = match.group(1)
                task_dir = request_dir / archive_key
                try:
                    task = self._read_manifest(staging_path)
                    if task.get("status") != "queued":
                        raise ValueError("staging 任务状态无效")
                except (OSError, ValueError, json.JSONDecodeError):
                    self._remove_staging_path(staging_path)
                    continue

                if task_dir.exists():
                    try:
                        self._read_manifest(task_dir)
                    except (OSError, ValueError, json.JSONDecodeError):
                        # 同一稳定 key 的 staging 已完整校验，可替换损坏的正式目录；
                        # 删除失败时保留 staging，后续周期重试且 readiness 显式告警。
                        if not self._remove_corrupt_task_dir(task_dir):
                            continue
                    else:
                        # 正式任务已完整提交，staging 只是中断副本。
                        self._remove_staging_path(staging_path)
                        continue
                try:
                    os.replace(staging_path, task_dir)
                except OSError:
                    # 文件占用等瞬时错误留待下次周期清理重试；readiness 会显示残留计数。
                    continue
                recovered += 1
            if request_dir.is_dir():
                _remove_empty_directory(request_dir)
        return recovered

    @staticmethod
    def _staging_paths(request_dir: Path) -> list[Path]:
        try:
            return [
                path
                for path in request_dir.iterdir()
                if path.name.startswith(".staging-")
            ]
        except OSError:
            return []

    @staticmethod
    def _remove_staging_path(staging_path: Path) -> None:
        try:
            if staging_path.is_symlink() or not staging_path.is_dir():
                staging_path.unlink(missing_ok=True)
            else:
                _remove_directory_tree(staging_path)
        except OSError:
            # 下次保留期清理会再次尝试；不得在日志中输出目录或文件名。
            logger.warning("Process history staging task could not be cleaned")

    @staticmethod
    def _remove_corrupt_task_dir(task_dir: Path) -> bool:
        try:
            if task_dir.is_symlink() or not task_dir.is_dir():
                task_dir.unlink(missing_ok=True)
            else:
                _remove_directory_tree(task_dir)
            return not task_dir.exists()
        except OSError:
            logger.warning("Corrupt process history task could not be replaced")
            return False

    def _corrupt_manifest_count(self, request_dir: Path) -> int:
        if not request_dir.is_dir():
            return 0
        corrupt_count = 0
        for task_dir in self._task_dirs(request_dir):
            try:
                self._read_manifest(task_dir)
            except (OSError, ValueError, json.JSONDecodeError):
                corrupt_count += 1
        return corrupt_count

    def _read_manifest(self, task_dir: Path) -> dict[str, Any]:
        if task_dir.is_symlink():
            raise ValueError("归档任务 manifest 无效")
        task = super()._read_manifest(task_dir)
        self._validate_task_manifest(task_dir, task)
        return task

    def _validate_task_manifest(self, task_dir: Path, task: dict[str, Any]) -> None:
        staging_match = STAGING_TASK_PATTERN.fullmatch(task_dir.name)
        expected_archive_key = (
            staging_match.group(1) if staging_match is not None else task_dir.name
        )
        request_id = task_dir.parent.name
        archive_key = str(task.get("archive_key") or "")
        job_type = str(task.get("job_type") or "")
        status = str(task.get("status") or "")
        if (
            task.get("schema_version") != 1
            or not REQUEST_ID_PATTERN.fullmatch(expected_archive_key)
            or archive_key != expected_archive_key
            or str(task.get("request_id") or "") != request_id
            or not REQUEST_ID_PATTERN.fullmatch(request_id)
            or not MODULE_ID_PATTERN.fullmatch(str(task.get("module_id") or ""))
            or job_type not in {"result", "failure"}
            or str(task.get("artifact_type") or "") != job_type
            or status not in PROCESS_HISTORY_TASK_STATUSES
            or not isinstance(task.get("history_record"), dict)
        ):
            raise ValueError("归档任务 manifest 无效")

        attempts = task.get("attempts")
        if isinstance(attempts, bool) or not isinstance(attempts, int) or attempts < 0:
            raise ValueError("归档任务 manifest 无效")
        for timestamp_field in ("created_at", "updated_at"):
            try:
                datetime.fromisoformat(str(task.get(timestamp_field) or ""))
            except ValueError as exc:
                raise ValueError("归档任务 manifest 无效") from exc

        payload_name = str(task.get("payload_name") or "")
        if job_type == "failure":
            if payload_name or str(task.get("original_filename") or ""):
                raise ValueError("归档任务 manifest 无效")
            return

        original_filename = self._validate_filename(
            str(task.get("original_filename") or "")
        )
        expected_payload_name = f"payload{Path(original_filename).suffix.lower()}"
        if payload_name != expected_payload_name or Path(payload_name).name != payload_name:
            raise ValueError("归档任务 manifest 无效")
        if status != "completed":
            payload_path = task_dir / payload_name
            try:
                if not payload_path.is_file() or payload_path.stat().st_size <= 0:
                    raise ValueError("归档任务 manifest 无效")
            except OSError as exc:
                raise ValueError("归档任务 manifest 无效") from exc

    @staticmethod
    def _directory_file_bytes(root: Path) -> int:
        total_bytes = 0
        try:
            paths = root.rglob("*")
            for path in paths:
                try:
                    if path.is_file():
                        total_bytes += path.stat().st_size
                except OSError:
                    continue
        except OSError:
            return total_bytes
        return total_bytes


class ProcessHistoryArchiveUploader:
    def upload(
        self,
        configuration: ProcessHistoryArchiveConfiguration,
        task: dict[str, Any],
        payload_path: Path | None,
    ) -> dict[str, object]:
        if configuration.mode == "local":
            return self._upload_locally(task, payload_path)
        if configuration.mode == "remote":
            return self._upload_remotely(configuration, task, payload_path)
        raise ArchivePermanentError("unsupported archive mode")

    def _upload_locally(
        self,
        task: dict[str, Any],
        payload_path: Path | None,
    ) -> dict[str, object]:
        from utils.excel_result_history import (
            ExcelResultHistoryContext,
            process_history_response_fields,
            store_excel_result_history,
            store_process_history_failure,
        )

        try:
            scope = _task_data_scope(task)
            if task.get("job_type") == "failure":
                history_record = task.get("history_record")
                safe_record = history_record if isinstance(history_record, dict) else {}
                store_process_history_failure(
                    module_id=str(task["module_id"]),
                    request_id=str(task["request_id"]),
                    message=str(safe_record.get("message") or ""),
                    duration_ms=max(0, int(safe_record.get("duration_ms") or 0)),
                    data_scope=scope,
                )
                return {}
            payload_path = _validated_archive_payload_path(payload_path)
            stored_history_record = (
                _restore_history_record(task.get("history_record"))
                if isinstance(task.get("history_record"), dict)
                else None
            )
            archive_payload = store_excel_result_history(
                payload_path,
                ExcelResultHistoryContext(
                    module_id=str(task["module_id"]),
                    request_id=str(task["request_id"]),
                    original_filename=str(task["original_filename"]),
                    content_type=str(task.get("content_type") or ""),
                    archive_key=str(task["archive_key"]),
                ),
                history_record=stored_history_record,
                data_scope=scope,
            )
            return process_history_response_fields(str(task["request_id"]), archive_payload)
        except ArchivePermanentError:
            raise
        except (ValueError, PermissionError) as exc:
            raise ArchivePermanentError("local archive rejected task") from exc
        except Exception as exc:
            raise ArchiveTransientError("local archive unavailable") from exc

    def _upload_remotely(
        self,
        configuration: ProcessHistoryArchiveConfiguration,
        task: dict[str, Any],
        payload_path: Path | None,
    ) -> dict[str, object]:
        is_failure = task.get("job_type") == "failure"
        url = _remote_failure_url(configuration.archive_url) if is_failure else configuration.archive_url
        data: dict[str, object] = {
            "moduleId": str(task["module_id"]),
            "requestId": str(task["request_id"]),
        }
        files: dict[str, tuple[str, Any, str]] | None = None
        file_obj = None
        if is_failure:
            history_record = task.get("history_record")
            safe_record = history_record if isinstance(history_record, dict) else {}
            data.update({
                "message": str(safe_record.get("message") or ""),
                "durationMs": max(0, int(safe_record.get("duration_ms") or 0)),
            })
        else:
            payload_path = _validated_archive_payload_path(payload_path)
            raw_history_record = task.get("history_record")
            safe_history_record = raw_history_record if isinstance(raw_history_record, dict) else {}
            data.update({
                "archiveKey": str(task["archive_key"]),
                "originalFilename": str(task["original_filename"]),
                "contentType": str(task.get("content_type") or ""),
                "outputFile": str(
                    safe_history_record.get("output_file")
                    or task["original_filename"]
                ),
                "moduleName": str(safe_history_record.get("module_name") or ""),
                "status": str(safe_history_record.get("status") or "success"),
                "durationMs": max(0, int(safe_history_record.get("duration_ms") or 0)),
                "message": str(safe_history_record.get("message") or ""),
                "inputFiles": json.dumps(
                    safe_history_record.get("input_files") or [],
                    ensure_ascii=False,
                ),
                "summary": json.dumps(
                    safe_history_record.get("summary") or [],
                    ensure_ascii=False,
                ),
                "createdAt": str(safe_history_record.get("created_at") or ""),
            })
            try:
                file_obj = payload_path.open("rb")
            except (FileNotFoundError, IsADirectoryError, NotADirectoryError) as exc:
                raise ArchivePermanentError("archive payload is missing") from exc
            except OSError as exc:
                raise ArchiveTransientError("archive payload is unavailable") from exc
            files = {
                "file": (
                    str(task["original_filename"]),
                    file_obj,
                    str(task.get("content_type") or "application/octet-stream"),
                ),
            }
        try:
            response = httpx.post(
                url,
                headers={
                    "X-TOS-History-Writer-Id": configuration.writer_id,
                    "X-TOS-History-Write-Token": configuration.token,
                },
                data=data,
                files=files,
                timeout=ARCHIVE_TIMEOUT,
            )
        except (httpx.TimeoutException, httpx.TransportError, OSError) as exc:
            raise ArchiveTransientError("remote archive unavailable") from exc
        finally:
            if file_obj is not None:
                file_obj.close()

        if response.status_code in {408, 425, 429} or response.status_code >= 500:
            raise ArchiveTransientError("remote archive unavailable")
        if response.status_code >= 400:
            raise ArchivePermanentError("remote archive rejected task")
        try:
            payload = response.json()
        except ValueError as exc:
            raise ArchiveTransientError("remote archive returned invalid response") from exc
        if is_failure:
            if not isinstance(payload, dict) or payload.get("ok") is not True:
                raise ArchiveTransientError("remote archive returned invalid response")
            record = payload.get("record")
            if not isinstance(record, dict) or record.get("id") != str(task["request_id"]):
                raise ArchiveTransientError("remote archive returned invalid response")
            return {}
        return _normalize_result_metadata(
            payload if isinstance(payload, dict) else {},
            forced_backend_target="remote",
        )


class ProcessHistoryArchiveWorker:
    def __init__(
        self,
        *,
        outbox: ProcessHistoryOutbox,
        poll_interval_seconds: float = 1.0,
    ) -> None:
        self.outbox = outbox
        self.uploader = ProcessHistoryArchiveUploader()
        self.poll_interval_seconds = max(0.1, float(poll_interval_seconds))
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None
        self._lifecycle_lock = threading.Lock()
        self._last_cleanup_at: datetime | None = None

    @property
    def is_running(self) -> bool:
        return bool(self._thread and self._thread.is_alive())

    def start(self) -> None:
        with self._lifecycle_lock:
            if self.is_running:
                return
            try:
                self.outbox.recover_interrupted_tasks()
            except Exception:
                logger.warning(
                    "Process history worker could not recover interrupted tasks",
                    exc_info=True,
                )
                self._defer_processing_tasks_after_iteration_failure()
            try:
                self._cleanup_completed()
            except Exception:
                logger.warning(
                    "Process history worker could not clean completed tasks during startup",
                    exc_info=True,
                )
            self._stop_event.clear()
            self._thread = threading.Thread(
                target=self._run,
                name="process-history-archive-worker",
                daemon=True,
            )
            try:
                self._thread.start()
            except Exception:
                self._thread = None
                logger.warning(
                    "Process history worker thread could not be started",
                    exc_info=True,
                )

    def stop(self, timeout_seconds: float | None = 5.0) -> bool:
        """请求停止并等待线程退出；返回时明确告知是否已完全停止。"""

        with self._lifecycle_lock:
            self._stop_event.set()
            thread = self._thread
        if thread is None:
            return True
        if thread is threading.current_thread():
            return False
        try:
            thread.join(
                timeout=None
                if timeout_seconds is None
                else max(0.0, timeout_seconds)
            )
        except RuntimeError:
            # Thread.start() 失败或尚未真正启动时，不存在后台文件访问。
            if thread.ident is not None:
                raise
        stopped = not thread.is_alive()
        if stopped:
            with self._lifecycle_lock:
                if self._thread is thread:
                    self._thread = None
        return stopped

    def process_once(self) -> bool:
        configuration = resolve_process_history_archive_configuration()
        if configuration.mode == "disabled":
            return False
        tasks = self.outbox.list_ready_tasks(destination_ready=configuration.is_ready)
        if not tasks:
            return False
        task_dir, task = tasks[0]
        if not configuration.is_ready:
            task["status"] = "waiting_config"
            task["next_retry_at"] = ""
            try:
                self.outbox.update_task(task_dir, task)
            except Exception:
                logger.warning(
                    "Process history task could not enter waiting_config: request_id=%s",
                    task.get("request_id"),
                    exc_info=True,
                )
            return True

        task["status"] = "processing"
        task["attempts"] = int(task.get("attempts") or 0) + 1
        try:
            self.outbox.update_task(task_dir, task)
        except Exception:
            logger.warning(
                "Process history task could not enter processing: request_id=%s",
                task.get("request_id"),
                exc_info=True,
            )
            self._mark_retry_wait(task_dir, task)
            return True
        payload_name = str(task.get("payload_name") or "")
        payload_path = task_dir / payload_name if payload_name else None
        try:
            result_metadata = self.uploader.upload(configuration, task, payload_path)
            if task.get("job_type") == "result":
                result_metadata = _validate_result_completion_metadata(result_metadata)
            self.outbox.complete_task(task_dir, task, result_metadata)
        except ArchivePermanentError:
            task["status"] = "failed"
            task["next_retry_at"] = ""
            try:
                self.outbox.update_task(task_dir, task)
            except Exception:
                logger.warning(
                    "Process history task could not enter failed state: request_id=%s",
                    task.get("request_id"),
                    exc_info=True,
                )
                self._mark_retry_wait(task_dir, task)
        except Exception:
            self._mark_retry_wait(task_dir, task)
        return True

    def _run(self) -> None:
        while not self._stop_event.is_set():
            try:
                processed = self.process_once()
            except Exception:
                processed = False
                logger.warning(
                    "Unhandled process history worker iteration failure",
                    exc_info=True,
                )
                self._defer_processing_tasks_after_iteration_failure()
            now = datetime.now(UTC)
            if self._last_cleanup_at is None or now - self._last_cleanup_at >= timedelta(hours=1):
                try:
                    self._cleanup_completed()
                except Exception:
                    # 清理失败不应形成紧密重试循环，也不能终止归档线程。
                    self._last_cleanup_at = now
                    logger.warning(
                        "Process history worker could not clean completed tasks",
                        exc_info=True,
                    )
            if not processed:
                self._stop_event.wait(self.poll_interval_seconds)

    def _cleanup_completed(self) -> None:
        self.outbox.cleanup_completed(retention_days=_outbox_retention_days())
        self._last_cleanup_at = datetime.now(UTC)

    def _mark_retry_wait(self, task_dir: Path, task: dict[str, Any]) -> None:
        attempts = max(1, int(task.get("attempts") or 1))
        delay_index = min(attempts - 1, len(RETRY_DELAYS_SECONDS) - 1)
        task["status"] = "retry_wait"
        task["next_retry_at"] = (
            datetime.now(UTC) + timedelta(seconds=RETRY_DELAYS_SECONDS[delay_index])
        ).isoformat()
        try:
            self.outbox.update_task(task_dir, task)
        except Exception:
            logger.warning(
                "Process history task retry state could not be persisted: request_id=%s",
                task.get("request_id"),
                exc_info=True,
            )

    def _defer_processing_tasks_after_iteration_failure(self) -> None:
        """尽力避免一次未捕获异常把任务永久留在 processing。"""

        try:
            with self.outbox._lock:
                for request_dir in self.outbox.jobs_root.iterdir():
                    if (
                        not request_dir.is_dir()
                        or not REQUEST_ID_PATTERN.fullmatch(request_dir.name)
                    ):
                        continue
                    for task_dir in self.outbox._task_dirs(request_dir):
                        try:
                            task = self.outbox._read_manifest(task_dir)
                        except (OSError, ValueError, json.JSONDecodeError):
                            continue
                        if task.get("status") == "processing":
                            self._mark_retry_wait(task_dir, task)
        except Exception:
            logger.warning(
                "Process history worker could not recover processing tasks",
                exc_info=True,
            )


_runtime_lock = threading.RLock()
_runtime_outbox: ProcessHistoryOutbox | None = None
_runtime_worker: ProcessHistoryArchiveWorker | None = None
_legacy_warnings_emitted: set[str] = set()


def enqueue_process_history_result(
    *,
    module_id: str,
    request_id: str,
    file_path: str | Path,
    original_filename: str,
    content_type: str,
    data_scope: DataScope | None = None,
    history_record: dict[str, Any] | None = None,
) -> dict[str, Any]:
    configuration = resolve_process_history_archive_configuration()
    if configuration.mode == "disabled":
        return _disabled_status_payload(configuration.issue_code)
    try:
        outbox, worker = _runtime()
        spool_result = outbox.enqueue_result(
            module_id=module_id,
            request_id=request_id,
            file_path=file_path,
            original_filename=original_filename,
            content_type=content_type,
            data_scope=data_scope,
            history_record=history_record,
        )
        if not configuration.is_ready:
            outbox.set_waiting_config(request_id)
        worker.start()
        if spool_result.spool_method == "existing":
            return _archive_payload_from_status(outbox.get_request_status(request_id))
        return _queued_status_payload(outbox, request_id, configuration)
    except Exception:
        logger.warning(
            "Process history result could not be queued: module_id=%s request_id=%s",
            module_id,
            request_id,
            exc_info=True,
        )
        return _failed_status_payload()


def enqueue_process_history_failure(
    *,
    module_id: str,
    request_id: str,
    message: str,
    duration_ms: int,
    data_scope: DataScope | None = None,
) -> dict[str, Any]:
    configuration = resolve_process_history_archive_configuration()
    if configuration.mode == "disabled":
        return _disabled_status_payload(configuration.issue_code)
    try:
        outbox, worker = _runtime()
        spool_result = outbox.enqueue_failure(
            module_id=module_id,
            request_id=request_id,
            message=message,
            duration_ms=duration_ms,
            data_scope=data_scope,
        )
        if not configuration.is_ready:
            outbox.set_waiting_config(request_id)
        worker.start()
        if spool_result.spool_method == "existing":
            return _archive_payload_from_status(outbox.get_request_status(request_id))
        return _queued_status_payload(outbox, request_id, configuration)
    except Exception:
        logger.warning(
            "Process history failure could not be queued: module_id=%s request_id=%s",
            module_id,
            request_id,
            exc_info=True,
        )
        return _failed_status_payload()


def get_process_history_archive_job(request_id: str, scope: DataScope) -> dict[str, Any]:
    _validate_request_id(request_id)
    if not (_outbox_root() / "jobs" / request_id).is_dir():
        raise FileNotFoundError("归档任务不存在")
    outbox, _worker = _runtime()
    if not outbox.request_belongs_to_scope(request_id, scope):
        raise FileNotFoundError("归档任务不存在")
    return outbox.get_request_status(request_id)


def retry_process_history_archive_job(request_id: str, scope: DataScope) -> dict[str, Any]:
    _validate_request_id(request_id)
    if not (_outbox_root() / "jobs" / request_id).is_dir():
        raise FileNotFoundError("归档任务不存在")
    outbox, worker = _runtime()
    if not outbox.request_belongs_to_scope(request_id, scope):
        raise FileNotFoundError("归档任务不存在")
    status = outbox.retry_request(request_id)
    worker.start()
    return status


def process_history_archive_readiness() -> dict[str, Any]:
    configuration = resolve_process_history_archive_configuration()
    with _runtime_lock:
        runtime_outbox = _runtime_outbox
    configured_root = _outbox_root()
    if (
        configuration.mode == "disabled"
        and runtime_outbox is None
        and not (configured_root / "jobs").is_dir()
    ):
        return {
            "mode": "disabled",
            "ready": False,
            "worker": "stopped",
            "queued_count": 0,
            "oldest_job_at": "",
            "issue_code": configuration.issue_code or "archive_disabled",
            "corrupt_manifest_count": 0,
            "staging_task_count": 0,
        }
    outbox, worker = _runtime()
    stats = outbox.stats()
    corrupt_manifest_count = int(stats.get("corrupt_manifest_count") or 0)
    staging_task_count = int(stats.get("staging_task_count") or 0)
    if corrupt_manifest_count > 0:
        issue_code = "outbox_manifest_corrupt"
    elif staging_task_count > 0:
        issue_code = "outbox_staging_recovery_pending"
    else:
        issue_code = configuration.issue_code
    max_bytes = int(stats["max_bytes"] or 0)
    if (
        not issue_code
        and max_bytes > 0
        and int(stats["payload_bytes"] or 0) >= int(max_bytes * OUTBOX_WARNING_RATIO)
    ):
        issue_code = "outbox_capacity_warning"
    status_counts = stats.get("status_counts") or {}
    if not issue_code and any(
        int(status_counts.get(status) or 0) > 0
        for status in ("failed", "partial_failed", "retry_wait")
    ):
        issue_code = "archive_delivery_degraded"
    return {
        "mode": configuration.mode,
        "ready": (
            configuration.is_ready
            and corrupt_manifest_count == 0
            and staging_task_count == 0
        ),
        "worker": "running" if worker.is_running else "stopped",
        "queued_count": int(stats["outstanding_count"] or 0),
        "oldest_job_at": str(stats["oldest_created_at"] or ""),
        "issue_code": issue_code,
        "corrupt_manifest_count": corrupt_manifest_count,
        "staging_task_count": staging_task_count,
    }


def start_process_history_archive_worker() -> None:
    try:
        if resolve_process_history_archive_configuration().mode == "disabled":
            return
        _outbox, worker = _runtime()
        worker.start()
    except Exception:
        # 历史归档是非阻断能力，生命周期初始化失败不能阻断业务服务启动。
        logger.warning(
            "Process history archive worker lifecycle could not be started",
            exc_info=True,
        )


def stop_process_history_archive_worker(
    timeout_seconds: float | None = 5.0,
) -> bool:
    """停止并释放全局归档 runtime，避免旧 worker 继续访问已失效的数据目录。"""

    global _runtime_outbox, _runtime_worker
    with _runtime_lock:
        worker = _runtime_worker
        if worker is None:
            _runtime_outbox = None
            return True
        try:
            stopped = worker.stop(timeout_seconds=timeout_seconds)
        except Exception:
            logger.warning(
                "Process history archive worker lifecycle could not be stopped cleanly",
                exc_info=True,
            )
            return False
        if not stopped:
            logger.warning(
                "Process history archive worker did not stop before lifecycle timeout"
            )
            return False
        if _runtime_worker is worker:
            _runtime_worker = None
            _runtime_outbox = None
        return True


def resolve_process_history_archive_configuration() -> ProcessHistoryArchiveConfiguration:
    explicit_mode = os.environ.get(ARCHIVE_MODE_ENV, "").strip().lower()
    archive_url = os.environ.get(ARCHIVE_URL_ENV, "").strip()
    token = os.environ.get(ARCHIVE_TOKEN_ENV, "").strip()
    writer_id = os.environ.get(ARCHIVE_WRITER_ID_ENV, "").strip().lower()
    legacy_disable_value = os.environ.get(LEGACY_DISABLE_LOCAL_ENV)
    legacy_remote_value = os.environ.get(LEGACY_ALLOW_REMOTE_ENV)

    legacy_configuration = False
    if explicit_mode:
        mode = explicit_mode
    elif legacy_remote_value is not None:
        legacy_configuration = True
        _warn_legacy_environment(LEGACY_ALLOW_REMOTE_ENV)
        mode = "remote" if _truthy(legacy_remote_value) else "disabled"
    elif archive_url or token or writer_id:
        legacy_configuration = True
        _warn_legacy_environment("implicit process history archive mode")
        mode = "remote"
    elif legacy_disable_value is not None:
        legacy_configuration = True
        _warn_legacy_environment(LEGACY_DISABLE_LOCAL_ENV)
        mode = "disabled" if _truthy(legacy_disable_value) else "local"
    else:
        mode = "disabled"

    if mode not in {"disabled", "local", "remote"}:
        return ProcessHistoryArchiveConfiguration(
            mode="disabled",
            issue_code="archive_mode_invalid",
            legacy_configuration=legacy_configuration,
        )
    if mode == "disabled":
        return ProcessHistoryArchiveConfiguration(
            mode=mode,
            issue_code="archive_disabled",
            legacy_configuration=legacy_configuration,
        )
    if mode == "local":
        return ProcessHistoryArchiveConfiguration(
            mode=mode,
            legacy_configuration=legacy_configuration,
        )

    issue_code = _remote_configuration_issue(archive_url, token, writer_id)
    return ProcessHistoryArchiveConfiguration(
        mode=mode,
        archive_url=archive_url,
        token=token,
        writer_id=writer_id,
        issue_code=issue_code,
        legacy_configuration=legacy_configuration,
    )


def stable_process_history_archive_key(
    *,
    module_id: str,
    request_id: str,
    job_type: str,
    original_filename: str = "",
) -> str:
    material = "\0".join((module_id, request_id, job_type, Path(original_filename).name.lower()))
    return hashlib.sha256(material.encode("utf-8")).hexdigest()[:32]


def _runtime() -> tuple[ProcessHistoryOutbox, ProcessHistoryArchiveWorker]:
    global _runtime_outbox, _runtime_worker
    with _runtime_lock:
        root = _outbox_root()
        if _runtime_outbox is None or _runtime_outbox.root != root:
            if _runtime_worker and not _runtime_worker.stop():
                raise RuntimeError("旧的处理历史归档 worker 尚未停止。")
            _runtime_outbox = ProcessHistoryOutbox(root, max_bytes=_outbox_max_bytes())
            _runtime_worker = ProcessHistoryArchiveWorker(outbox=_runtime_outbox)
        assert _runtime_worker is not None
        return _runtime_outbox, _runtime_worker


def _outbox_root() -> Path:
    configured_data_dir = os.environ.get("TMS_BACKEND_DATA_DIR", "").strip()
    backend_data_dir = (
        Path(configured_data_dir)
        if configured_data_dir
        else Path(__file__).resolve().parents[1] / "backend-data"
    ).resolve()
    return (backend_data_dir / "process-history-outbox").resolve()


def _outbox_max_bytes() -> int:
    try:
        return max(0, int(os.environ.get(OUTBOX_MAX_BYTES_ENV, str(DEFAULT_MAX_BYTES))))
    except ValueError:
        logger.warning("Invalid %s; using default", OUTBOX_MAX_BYTES_ENV)
        return DEFAULT_MAX_BYTES


def _outbox_retention_days() -> int:
    try:
        return max(
            0,
            int(os.environ.get(OUTBOX_RETENTION_DAYS_ENV, str(DEFAULT_OUTBOX_RETENTION_DAYS))),
        )
    except ValueError:
        logger.warning("Invalid %s; using default", OUTBOX_RETENTION_DAYS_ENV)
        return DEFAULT_OUTBOX_RETENTION_DAYS


def _remote_configuration_issue(archive_url: str, token: str, writer_id: str) -> str:
    if not archive_url or not token or not writer_id:
        return "archive_config_incomplete"
    if not WRITER_ID_PATTERN.fullmatch(writer_id):
        return "archive_writer_invalid"
    parsed = urlsplit(archive_url)
    if (
        parsed.scheme.lower() != "https"
        or not parsed.netloc
        or parsed.username
        or parsed.password
        or parsed.query
        or parsed.fragment
        or "\\" in parsed.path
        or any(segment in {".", ".."} for segment in parsed.path.split("/"))
        or not parsed.path.rstrip("/").endswith("/api/process-history/result-files")
    ):
        return "archive_url_invalid"
    return ""


def _remote_failure_url(result_archive_url: str) -> str:
    normalized = result_archive_url.rstrip("/")
    suffix = "/result-files"
    if not normalized.endswith(suffix):
        raise ArchivePermanentError("archive URL is invalid")
    return f"{normalized[:-len(suffix)]}/failures"


def _task_data_scope(task: dict[str, Any]) -> DataScope | None:
    raw_scope = task.get("data_scope")
    if raw_scope in (None, {}):
        return None
    if not isinstance(raw_scope, dict):
        raise ArchivePermanentError("archive identity is invalid")
    tenant_id = str(raw_scope.get("tenant_id") or "").strip().lower()
    user_id = str(raw_scope.get("user_id") or "").strip().lower()
    username = str(raw_scope.get("username") or "").strip()
    if not _canonical_uuid(tenant_id) or not _canonical_uuid(user_id) or not username:
        raise ArchivePermanentError("archive identity is invalid")
    return DataScope(
        tenant_id=tenant_id,
        user_id=user_id,
        username=username[:64],
        permissions=("tos.portal.use",),
        visibility="tenant",
    )


def _canonical_uuid(value: str) -> bool:
    try:
        return str(UUID(value)) == value
    except ValueError:
        return False


def _safe_history_record(record: dict[str, Any] | None) -> dict[str, Any]:
    if not isinstance(record, dict):
        return {}
    safe: dict[str, Any] = {}
    if record.get("message"):
        safe["message"] = sanitize_public_text(record["message"])[:2000]
    if "duration_ms" in record:
        safe["duration_ms"] = max(0, int(record.get("duration_ms") or 0))
    for key in ("module_name", "status", "created_at"):
        value = record.get(key)
        if isinstance(value, (str, int, float, bool)):
            safe[key] = value
        elif isinstance(value, datetime):
            safe[key] = value.isoformat()
    input_files = record.get("input_files")
    if isinstance(input_files, list):
        safe["input_files"] = [
            filename
            for item in input_files[:100]
            if (filename := _safe_history_filename(item))
        ]
    output_file = record.get("output_file")
    if isinstance(output_file, (str, Path)):
        safe_output_file = _safe_history_filename(output_file)
        if safe_output_file:
            safe["output_file"] = safe_output_file
    summary = record.get("summary")
    if isinstance(summary, list):
        try:
            json.dumps(summary, ensure_ascii=False)
        except (TypeError, ValueError):
            pass
        else:
            safe["summary"] = summary[:100]
    return safe


def _validated_archive_payload_path(payload_path: Path | None) -> Path:
    if payload_path is None:
        raise ArchivePermanentError("archive payload is missing")
    try:
        payload_stat = payload_path.stat()
    except (FileNotFoundError, NotADirectoryError) as exc:
        raise ArchivePermanentError("archive payload is missing") from exc
    except OSError as exc:
        raise ArchiveTransientError("archive payload is unavailable") from exc
    if not payload_path.is_file():
        raise ArchivePermanentError("archive payload is missing")
    if payload_stat.st_size <= 0:
        raise ArchivePermanentError("archive payload is empty")
    return payload_path


def _safe_history_filename(value: object) -> str:
    normalized = str(value or "").replace("\\", "/").strip()
    basename = normalized.rsplit("/", 1)[-1].strip()
    basename = "".join(character for character in basename if character >= " " and character != "\x7f")
    if basename in {"", ".", ".."}:
        return ""
    return basename[:255]


def _restore_history_record(record: object) -> dict[str, Any]:
    restored = dict(record) if isinstance(record, dict) else {}
    raw_created_at = restored.get("created_at")
    if isinstance(raw_created_at, str) and raw_created_at:
        try:
            parsed = datetime.fromisoformat(raw_created_at)
        except ValueError:
            restored.pop("created_at", None)
        else:
            if parsed.tzinfo is not None:
                parsed = parsed.astimezone(UTC).replace(tzinfo=None)
            restored["created_at"] = parsed
    return restored


def _normalize_result_metadata(
    payload: dict[str, Any],
    *,
    forced_backend_target: str = "",
) -> dict[str, object]:
    raw_result_file = payload.get("result_file") or payload.get("resultFile")
    result_file = dict(raw_result_file) if isinstance(raw_result_file, dict) else None
    if result_file is not None and forced_backend_target:
        for key in (
            "target",
            "backendTarget",
            "backend_target",
            "downloadBackendTarget",
            "download_backend_target",
        ):
            if key in result_file:
                result_file[key] = forced_backend_target
        # 新客户端优先读取此字段；即使接收端旧响应未提供，也明确标注边界。
        result_file["downloadBackendTarget"] = forced_backend_target
    result_file_id = payload.get("result_file_id") or payload.get("resultFileId")
    result_download_path = (
        payload.get("result_download_path") or payload.get("resultDownloadPath")
    )
    if result_file is not None:
        result_file_id = result_file_id or result_file.get("id") or result_file.get("fileId")
        result_download_path = (
            result_download_path
            or result_file.get("downloadPath")
            or result_file.get("download_path")
        )
    return {
        "result_file_id": result_file_id,
        "result_download_path": result_download_path,
        "result_download_backend_target": (
            forced_backend_target
            or payload.get("result_download_backend_target")
            or payload.get("resultDownloadBackendTarget")
            or "remote"
        ),
        "result_file": result_file,
    }


def _validate_result_completion_metadata(
    result_metadata: dict[str, object],
) -> dict[str, object]:
    """仅在结果文件可以被安全、确定地下载时才允许任务完成。"""

    normalized = _normalize_result_metadata(result_metadata)
    file_id = _parse_positive_result_file_id(normalized.get("result_file_id"))

    download_path = str(normalized.get("result_download_path") or "").strip()
    parsed_path = urlsplit(download_path)
    decoded_path = unquote(parsed_path.path)
    if (
        not download_path
        or parsed_path.scheme
        or parsed_path.netloc
        or parsed_path.query
        or parsed_path.fragment
        or parsed_path.path != download_path
        or decoded_path != parsed_path.path
        or "\\" in decoded_path
        or any(ord(character) < 32 for character in decoded_path)
    ):
        raise ArchiveTransientError("archive response has unsafe result download path")
    path_match = RESULT_DOWNLOAD_PATH_PATTERN.fullmatch(decoded_path)
    if path_match is None or int(path_match.group(1)) != file_id:
        raise ArchiveTransientError("archive response has invalid result download path")

    normalized["result_file_id"] = file_id
    normalized["result_download_path"] = download_path
    result_file = normalized.get("result_file")
    if isinstance(result_file, dict):
        normalized_result_file = dict(result_file)
        nested_id = normalized_result_file.get("id") or normalized_result_file.get("fileId")
        if nested_id not in (None, ""):
            try:
                if _parse_positive_result_file_id(nested_id) != file_id:
                    raise ArchiveTransientError(
                        "archive response has inconsistent result file id"
                    )
            except ArchiveTransientError as exc:
                raise ArchiveTransientError(
                    "archive response has inconsistent result file id"
                ) from exc
        nested_path = (
            normalized_result_file.get("downloadPath")
            or normalized_result_file.get("download_path")
        )
        if nested_path not in (None, "") and str(nested_path).strip() != download_path:
            raise ArchiveTransientError(
                "archive response has inconsistent result download path"
            )
        normalized_result_file["id"] = file_id
        normalized_result_file["downloadPath"] = download_path
        normalized["result_file"] = normalized_result_file
    return normalized


def _parse_positive_result_file_id(value: object) -> int:
    if isinstance(value, bool):
        raise ArchiveTransientError("archive response has invalid result file id")
    if isinstance(value, int):
        file_id = value
    elif isinstance(value, str) and value.strip().isdigit():
        file_id = int(value.strip())
    else:
        raise ArchiveTransientError("archive response has invalid result file id")
    if file_id <= 0:
        raise ArchiveTransientError("archive response is missing result file id")
    return file_id


def _queued_status_payload(
    outbox: ProcessHistoryOutbox,
    request_id: str,
    configuration: ProcessHistoryArchiveConfiguration,
) -> dict[str, Any]:
    stats = outbox.stats()
    max_bytes = int(stats["max_bytes"] or 0)
    capacity_warning = (
        max_bytes > 0
        and int(stats["payload_bytes"] or 0) >= int(max_bytes * OUTBOX_WARNING_RATIO)
    )
    status = "queued" if configuration.is_ready else "waiting_config"
    message = ExcelSmartArchiveOutbox._status_message(status)
    warnings = ["历史归档待处理缓存空间已超过 80%，请检查归档服务。"] if capacity_warning else []
    return {
        "archiveJobId": request_id,
        "archiveStatus": status,
        "archiveMessage": message,
        "historyWarnings": warnings,
    }


def _archive_payload_from_status(status: dict[str, Any]) -> dict[str, Any]:
    return {
        "archiveJobId": status.get("request_id"),
        "archiveStatus": status.get("status") or "failed",
        "archiveMessage": status.get("message") or "",
        "resultFileId": status.get("result_file_id"),
        "resultDownloadPath": status.get("result_download_path") or "",
        "resultDownloadBackendTarget": status.get("result_download_backend_target") or "",
        "resultFile": status.get("result_file"),
        "historyWarnings": status.get("history_warnings") or [],
    }


def _disabled_status_payload(issue_code: str) -> dict[str, Any]:
    return {
        "archiveJobId": None,
        "archiveStatus": "disabled",
        "archiveMessage": "处理历史归档未启用",
        "archiveIssueCode": issue_code or "archive_disabled",
        "historyWarnings": [ARCHIVE_WARNING],
    }


def _failed_status_payload() -> dict[str, Any]:
    return {
        "archiveJobId": None,
        "archiveStatus": "failed",
        "archiveMessage": ARCHIVE_WARNING,
        "historyWarnings": [ARCHIVE_WARNING],
    }


def _validate_request_id(request_id: str) -> None:
    if not REQUEST_ID_PATTERN.fullmatch(str(request_id or "")):
        raise ValueError("request_id 格式无效")


def _warn_legacy_environment(name: str) -> None:
    with _runtime_lock:
        if name in _legacy_warnings_emitted:
            return
        _legacy_warnings_emitted.add(name)
    logger.warning(
        "%s is deprecated; use %s=disabled|local|remote instead",
        name,
        ARCHIVE_MODE_ENV,
    )


def _truthy(value: object) -> bool:
    return str(value or "").strip().lower() in {"1", "true", "yes", "on"}

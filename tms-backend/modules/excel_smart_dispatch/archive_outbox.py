from __future__ import annotations

import json
import os
import re
import shutil
import threading
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Protocol
from uuid import uuid4

from utils.request_identity import DataScope, current_request_data_scope


REQUEST_ID_PATTERN = re.compile(r"^[a-f0-9]{32}$")
MODULE_ID_PATTERN = re.compile(r"^[a-z0-9][a-z0-9-]{0,127}$")
FILE_ROLE_PATTERN = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
ALLOWED_EXCEL_EXTENSIONS = {".xls", ".xlsx", ".xlsm"}
DEFAULT_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
DEFAULT_MAX_BYTES = 10 * 1024 * 1024 * 1024
RETRY_DELAYS_SECONDS = (5, 30, 120, 600, 1800)


class ArchiveTransientError(RuntimeError):
    """可通过后台重试恢复的归档错误。"""


class ArchivePermanentError(RuntimeError):
    """需要修正配置或输入后手工重试的归档错误。"""


class ArchiveUploader(Protocol):
    def upload(self, task: dict[str, object], payload_path: Path) -> dict[str, object]: ...


@dataclass(frozen=True)
class ArchiveDestination:
    mode: str
    base_url: str = ""
    token: str = ""
    writer_id: str = ""

    @property
    def is_ready(self) -> bool:
        if self.mode == "local":
            return True
        return self.mode == "remote" and bool(
            self.base_url.strip()
            and self.token.strip()
            and self.writer_id.strip()
        )


@dataclass(frozen=True)
class ArchiveSpoolResult:
    archive_key: str
    spool_method: str


class ExcelSmartArchiveOutbox:
    def __init__(
        self,
        root: str | Path,
        *,
        max_bytes: int = DEFAULT_MAX_BYTES,
        allowed_extensions: set[str] | frozenset[str] | None = None,
    ) -> None:
        self.root = Path(root).resolve()
        self.jobs_root = self.root / "jobs"
        self.max_bytes = max(0, int(max_bytes))
        self.allowed_extensions = frozenset(
            extension.lower()
            for extension in (allowed_extensions or ALLOWED_EXCEL_EXTENSIONS)
        )
        self.jobs_root.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()

    def enqueue_source(
        self,
        *,
        module_id: str,
        request_id: str,
        file_role: str,
        file_path: str | Path,
        original_filename: str,
        content_type: str = DEFAULT_CONTENT_TYPE,
        data_scope: DataScope | None = None,
    ) -> ArchiveSpoolResult:
        return self._enqueue(
            module_id=module_id,
            request_id=request_id,
            artifact_type="source",
            file_role=file_role,
            file_path=file_path,
            original_filename=original_filename,
            content_type=content_type,
            data_scope=data_scope,
        )

    def enqueue_result(
        self,
        *,
        module_id: str,
        request_id: str,
        file_path: str | Path,
        original_filename: str,
        content_type: str = DEFAULT_CONTENT_TYPE,
        data_scope: DataScope | None = None,
    ) -> ArchiveSpoolResult:
        return self._enqueue(
            module_id=module_id,
            request_id=request_id,
            artifact_type="result",
            file_role="result_file",
            file_path=file_path,
            original_filename=original_filename,
            content_type=content_type,
            data_scope=data_scope,
        )

    def get_request_status(self, request_id: str) -> dict[str, Any]:
        self._validate_request_id(request_id)
        request_dir = self.jobs_root / request_id
        tasks = self._read_request_tasks(request_dir)
        if not tasks:
            raise FileNotFoundError("归档任务不存在")

        statuses = [str(task.get("status") or "failed") for task in tasks]
        source_tasks = [task for task in tasks if task.get("artifact_type") == "source"]
        result_tasks = [task for task in tasks if task.get("artifact_type") == "result"]
        result_task = result_tasks[0] if result_tasks else None
        aggregate_status = self._aggregate_status(statuses)
        result_metadata = (
            result_task.get("result_metadata")
            if isinstance(result_task, dict) and isinstance(result_task.get("result_metadata"), dict)
            else {}
        )
        next_retry_values = sorted(
            str(task.get("next_retry_at"))
            for task in tasks
            if str(task.get("next_retry_at") or "")
        )
        return {
            "request_id": request_id,
            "status": aggregate_status,
            "message": self._status_message(aggregate_status),
            "source_files": {
                "total": len(source_tasks),
                "completed": sum(task.get("status") == "completed" for task in source_tasks),
                "failed": sum(task.get("status") == "failed" for task in source_tasks),
            },
            "result_status": str(result_task.get("status")) if result_task else "not_queued",
            "attempts": max((int(task.get("attempts") or 0) for task in tasks), default=0),
            "next_retry_at": next_retry_values[0] if next_retry_values else "",
            "result_file_id": result_metadata.get("result_file_id"),
            "result_download_path": result_metadata.get("result_download_path"),
            "result_download_backend_target": result_metadata.get("result_download_backend_target"),
            "result_file": result_metadata.get("result_file"),
            "history_warnings": self._status_warnings(aggregate_status),
        }

    def retry_request(self, request_id: str) -> dict[str, Any]:
        self._validate_request_id(request_id)
        request_dir = self.jobs_root / request_id
        if not request_dir.is_dir():
            raise FileNotFoundError("归档任务不存在")
        with self._lock:
            for task_dir in self._task_dirs(request_dir):
                task = self._read_manifest(task_dir)
                if task.get("status") not in {"failed", "retry_wait", "waiting_config"}:
                    continue
                task["status"] = "queued"
                task["next_retry_at"] = ""
                task["updated_at"] = self._now_iso()
                self._write_manifest(task_dir, task)
        return self.get_request_status(request_id)

    def recover_interrupted_tasks(self) -> int:
        recovered = 0
        with self._lock:
            for request_dir in self.jobs_root.iterdir():
                if not request_dir.is_dir() or not REQUEST_ID_PATTERN.fullmatch(request_dir.name):
                    continue
                for task_dir in self._task_dirs(request_dir):
                    try:
                        task = self._read_manifest(task_dir)
                    except (OSError, ValueError, json.JSONDecodeError):
                        continue
                    if task.get("status") != "processing":
                        continue
                    task["status"] = "queued"
                    task["next_retry_at"] = ""
                    task["updated_at"] = self._now_iso()
                    self._write_manifest(task_dir, task)
                    recovered += 1
        return recovered

    def cleanup_completed(
        self,
        *,
        now: datetime | None = None,
        retention_days: int = 7,
    ) -> int:
        current_time = now or datetime.now(UTC)
        threshold = current_time - timedelta(days=max(0, retention_days))
        removed = 0
        with self._lock:
            for request_dir in list(self.jobs_root.iterdir()):
                if not request_dir.is_dir() or not REQUEST_ID_PATTERN.fullmatch(request_dir.name):
                    continue
                for task_dir in self._task_dirs(request_dir):
                    try:
                        task = self._read_manifest(task_dir)
                        updated_at = datetime.fromisoformat(str(task.get("updated_at") or ""))
                    except (OSError, ValueError, json.JSONDecodeError):
                        continue
                    if task.get("status") != "completed" or updated_at > threshold:
                        continue
                    shutil.rmtree(task_dir, ignore_errors=True)
                    removed += 1
                if request_dir.is_dir() and not any(request_dir.iterdir()):
                    request_dir.rmdir()
        return removed

    def list_ready_tasks(self, *, destination_ready: bool) -> list[tuple[Path, dict[str, Any]]]:
        now = datetime.now(UTC)
        ready: list[tuple[Path, dict[str, Any]]] = []
        with self._lock:
            for request_dir in self.jobs_root.iterdir():
                if not request_dir.is_dir() or not REQUEST_ID_PATTERN.fullmatch(request_dir.name):
                    continue
                for task_dir in self._task_dirs(request_dir):
                    try:
                        task = self._read_manifest(task_dir)
                    except (OSError, ValueError, json.JSONDecodeError):
                        continue
                    status = str(task.get("status") or "")
                    if status == "waiting_config" and destination_ready:
                        ready.append((task_dir, task))
                    elif status == "queued":
                        ready.append((task_dir, task))
                    elif status == "retry_wait" and self._retry_is_due(task, now):
                        ready.append((task_dir, task))
        return sorted(
            ready,
            key=lambda item: (
                0 if item[1].get("artifact_type") == "result" else 1,
                str(item[1].get("created_at") or ""),
            ),
        )

    def update_task(self, task_dir: Path, task: dict[str, Any]) -> None:
        with self._lock:
            task["updated_at"] = self._now_iso()
            self._write_manifest(task_dir, task)

    def complete_task(
        self,
        task_dir: Path,
        task: dict[str, Any],
        result_metadata: dict[str, object],
    ) -> None:
        payload_path = task_dir / str(task["payload_name"])
        task["status"] = "completed"
        task["next_retry_at"] = ""
        task["result_metadata"] = dict(result_metadata)
        self.update_task(task_dir, task)
        payload_path.unlink(missing_ok=True)

    def _enqueue(
        self,
        *,
        module_id: str,
        request_id: str,
        artifact_type: str,
        file_role: str,
        file_path: str | Path,
        original_filename: str,
        content_type: str,
        data_scope: DataScope | None,
    ) -> ArchiveSpoolResult:
        self._validate_request_id(request_id)
        if not MODULE_ID_PATTERN.fullmatch(module_id):
            raise ValueError("module_id 格式无效")
        if not FILE_ROLE_PATTERN.fullmatch(file_role):
            raise ValueError("file_role 格式无效")
        safe_filename = self._validate_filename(original_filename)
        source = Path(file_path).resolve()
        if not source.is_file():
            raise ValueError("待归档文件不存在")

        with self._lock:
            if self._outstanding_payload_bytes() + source.stat().st_size > self.max_bytes:
                raise ValueError("本地待归档缓存空间不足")
            archive_key = uuid4().hex
            request_dir = self.jobs_root / request_id
            request_dir.mkdir(parents=True, exist_ok=True)
            staging_dir = request_dir / f".staging-{archive_key}"
            task_dir = request_dir / archive_key
            extension = Path(safe_filename).suffix.lower()
            payload_name = f"payload{extension}"
            staging_dir.mkdir(parents=False, exist_ok=False)
            spool_method = "hardlink"
            try:
                try:
                    os.link(source, staging_dir / payload_name)
                except OSError:
                    shutil.copy2(source, staging_dir / payload_name)
                    spool_method = "copy"
                now = self._now_iso()
                manifest = {
                    "schema_version": 2,
                    "archive_key": archive_key,
                    "module_id": module_id,
                    "request_id": request_id,
                    "artifact_type": artifact_type,
                    "file_role": file_role,
                    "original_filename": safe_filename,
                    "content_type": content_type or DEFAULT_CONTENT_TYPE,
                    "payload_name": payload_name,
                    "spool_method": spool_method,
                    "status": "queued",
                    "attempts": 0,
                    "next_retry_at": "",
                    "created_at": now,
                    "updated_at": now,
                    "result_metadata": {},
                }
                effective_data_scope = data_scope or current_request_data_scope()
                if effective_data_scope and not effective_data_scope.is_legacy_all:
                    manifest["data_scope"] = {
                        "tenant_id": str(effective_data_scope.tenant_id or ""),
                        "user_id": str(effective_data_scope.user_id or ""),
                        "username": effective_data_scope.username,
                    }
                self._write_manifest(staging_dir, manifest)
                os.replace(staging_dir, task_dir)
            except Exception:
                shutil.rmtree(staging_dir, ignore_errors=True)
                raise
        return ArchiveSpoolResult(archive_key=archive_key, spool_method=spool_method)

    def _outstanding_payload_bytes(self) -> int:
        total = 0
        for payload_path in self.jobs_root.glob("*/*/payload.*"):
            try:
                total += payload_path.stat().st_size
            except OSError:
                continue
        return total

    @staticmethod
    def _validate_request_id(request_id: str) -> None:
        if not REQUEST_ID_PATTERN.fullmatch(request_id):
            raise ValueError("request_id 格式无效")

    def _validate_filename(self, filename: str) -> str:
        value = str(filename or "").strip()
        if not value or Path(value).name != value:
            raise ValueError("文件名格式无效")
        if Path(value).suffix.lower() not in self.allowed_extensions:
            raise ValueError("文件扩展名无效")
        return value

    @staticmethod
    def _task_dirs(request_dir: Path) -> list[Path]:
        return [
            path
            for path in request_dir.iterdir()
            if path.is_dir() and REQUEST_ID_PATTERN.fullmatch(path.name)
        ]

    def _read_request_tasks(self, request_dir: Path) -> list[dict[str, Any]]:
        if not request_dir.is_dir():
            return []
        tasks: list[dict[str, Any]] = []
        for task_dir in self._task_dirs(request_dir):
            try:
                tasks.append(self._read_manifest(task_dir))
            except (OSError, ValueError, json.JSONDecodeError):
                continue
        return tasks

    @staticmethod
    def _read_manifest(task_dir: Path) -> dict[str, Any]:
        value = json.loads((task_dir / "manifest.json").read_text(encoding="utf-8"))
        if not isinstance(value, dict):
            raise ValueError("归档任务 manifest 无效")
        return value

    @staticmethod
    def _write_manifest(task_dir: Path, task: dict[str, Any]) -> None:
        temporary_path = task_dir / "manifest.json.tmp"
        temporary_path.write_text(
            json.dumps(task, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        os.replace(temporary_path, task_dir / "manifest.json")

    @staticmethod
    def _retry_is_due(task: dict[str, Any], now: datetime) -> bool:
        raw_value = str(task.get("next_retry_at") or "")
        if not raw_value:
            return True
        try:
            return datetime.fromisoformat(raw_value) <= now
        except ValueError:
            return True

    @staticmethod
    def _aggregate_status(statuses: list[str]) -> str:
        if statuses and all(status == "completed" for status in statuses):
            return "completed"
        if "processing" in statuses:
            return "processing"
        if "failed" in statuses:
            return "failed" if all(status == "failed" for status in statuses) else "partial_failed"
        if "retry_wait" in statuses:
            return "retry_wait"
        if "waiting_config" in statuses:
            return "waiting_config"
        return "queued"

    @staticmethod
    def _status_message(status: str) -> str:
        messages = {
            "queued": "结果已生成，历史归档正在排队",
            "processing": "结果已生成，历史归档正在后台处理",
            "retry_wait": "历史归档暂时不可用，后台将自动重试",
            "waiting_config": "历史归档等待服务器配置",
            "completed": "历史归档已完成",
            "partial_failed": "部分历史文件归档失败，请检查配置后重试",
            "failed": "历史归档失败，请检查归档服务配置后重试",
        }
        return messages.get(status, "历史归档状态未知")

    @staticmethod
    def _status_warnings(status: str) -> list[str]:
        if status in {"partial_failed", "failed"}:
            return [ExcelSmartArchiveOutbox._status_message(status)]
        return []

    @staticmethod
    def _now_iso() -> str:
        return datetime.now(UTC).isoformat()


class ExcelSmartArchiveWorker:
    def __init__(
        self,
        *,
        outbox: ExcelSmartArchiveOutbox,
        destination: ArchiveDestination,
        uploader: ArchiveUploader,
        poll_interval_seconds: float = 1.0,
        thread_name: str = "excel-smart-archive-worker",
    ) -> None:
        self.outbox = outbox
        self.destination = destination
        self.uploader = uploader
        self.poll_interval_seconds = max(0.1, float(poll_interval_seconds))
        self.thread_name = thread_name
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None
        self._lifecycle_lock = threading.Lock()

    def start(self) -> None:
        with self._lifecycle_lock:
            if self._thread and self._thread.is_alive():
                return
            self.outbox.recover_interrupted_tasks()
            self.outbox.cleanup_completed()
            self._stop_event.clear()
            self._thread = threading.Thread(
                target=self._run,
                name=self.thread_name,
                daemon=True,
            )
            self._thread.start()

    def stop(self, timeout_seconds: float = 5.0) -> None:
        with self._lifecycle_lock:
            self._stop_event.set()
            thread = self._thread
        if thread:
            thread.join(timeout=max(0.0, timeout_seconds))

    def process_once(self) -> bool:
        tasks = self.outbox.list_ready_tasks(destination_ready=self.destination.is_ready)
        if not tasks:
            return False
        task_dir, task = tasks[0]
        if not self.destination.is_ready:
            task["status"] = "waiting_config"
            task["next_retry_at"] = ""
            self.outbox.update_task(task_dir, task)
            return True

        task["status"] = "processing"
        task["attempts"] = int(task.get("attempts") or 0) + 1
        self.outbox.update_task(task_dir, task)
        payload_path = task_dir / str(task["payload_name"])
        try:
            result_metadata = self.uploader.upload(task, payload_path)
        except ArchivePermanentError:
            task["status"] = "failed"
            task["next_retry_at"] = ""
            self.outbox.update_task(task_dir, task)
        except Exception:
            attempts = int(task.get("attempts") or 1)
            delay_index = min(attempts - 1, len(RETRY_DELAYS_SECONDS) - 1)
            task["status"] = "retry_wait"
            task["next_retry_at"] = (
                datetime.now(UTC) + timedelta(seconds=RETRY_DELAYS_SECONDS[delay_index])
            ).isoformat()
            self.outbox.update_task(task_dir, task)
        else:
            self.outbox.complete_task(task_dir, task, result_metadata)
        return True

    def _run(self) -> None:
        while not self._stop_event.is_set():
            processed = self.process_once()
            if not processed:
                self._stop_event.wait(self.poll_interval_seconds)

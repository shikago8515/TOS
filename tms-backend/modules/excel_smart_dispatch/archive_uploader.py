from __future__ import annotations

from pathlib import Path
from typing import Any
from uuid import UUID

import httpx

from modules.excel_smart_dispatch.archive_outbox import (
    ArchiveDestination,
    ArchivePermanentError,
    ArchiveTransientError,
)
from utils.excel_result_history import (
    ExcelResultHistoryContext,
    process_history_response_fields,
    store_excel_result_history,
)
from utils.excel_upload_backup import ExcelUploadBackupContext, store_excel_upload_backup
from utils.request_identity import DataScope


ARCHIVE_TIMEOUT = httpx.Timeout(connect=3.0, read=60.0, write=300.0, pool=3.0)


class ExcelSmartArchiveUploader:
    def __init__(self, destination: ArchiveDestination) -> None:
        self.destination = destination

    def upload(self, task: dict[str, object], payload_path: Path) -> dict[str, object]:
        if self.destination.mode == "local":
            return self._upload_locally(task, payload_path)
        if self.destination.mode == "remote":
            return self._upload_remotely(task, payload_path)
        raise ArchivePermanentError("unsupported archive mode")

    def _upload_locally(
        self,
        task: dict[str, object],
        payload_path: Path,
    ) -> dict[str, object]:
        try:
            data_scope = self._task_data_scope(task)
            if task["artifact_type"] == "source":
                store_excel_upload_backup(
                    payload_path,
                    ExcelUploadBackupContext(
                        module_id=str(task["module_id"]),
                        request_id=str(task["request_id"]),
                        file_role=str(task["file_role"]),
                        original_filename=str(task["original_filename"]),
                        content_type=str(task.get("content_type") or ""),
                        archive_key=str(task["archive_key"]),
                    ),
                )
                return {}

            archive_payload = store_excel_result_history(
                payload_path,
                ExcelResultHistoryContext(
                    module_id=str(task["module_id"]),
                    request_id=str(task["request_id"]),
                    original_filename=str(task["original_filename"]),
                    content_type=str(task.get("content_type") or ""),
                    archive_key=str(task["archive_key"]),
                ),
                data_scope=data_scope,
            )
            return process_history_response_fields(str(task["request_id"]), archive_payload)
        except Exception as exc:
            raise ArchiveTransientError("local archive unavailable") from exc

    def _upload_remotely(
        self,
        task: dict[str, object],
        payload_path: Path,
    ) -> dict[str, object]:
        artifact_type = str(task["artifact_type"])
        endpoint = "source-files" if artifact_type == "source" else "result-files"
        url = (
            f"{self.destination.base_url.rstrip('/')}/api/process-history/{endpoint}"
        )
        data = {
            "moduleId": str(task["module_id"]),
            "requestId": str(task["request_id"]),
            "archiveKey": str(task["archive_key"]),
            "originalFilename": str(task["original_filename"]),
            "contentType": str(task.get("content_type") or ""),
        }
        data_scope = self._task_data_scope(task)
        if data_scope:
            data.update({
                "tenantId": str(data_scope.tenant_id or ""),
                "actorUserId": str(data_scope.user_id or ""),
                "actorUsername": data_scope.username,
            })
        if artifact_type == "source":
            data["fileRole"] = str(task["file_role"])
        else:
            data.update({
                "outputFile": str(task["original_filename"]),
                "status": "success",
            })

        try:
            with payload_path.open("rb") as file_obj:
                response = httpx.post(
                    url,
                    headers={
                        "X-TOS-History-Writer-Id": self.destination.writer_id,
                        "X-TOS-History-Write-Token": self.destination.token,
                    },
                    data=data,
                    files={
                        "file": (
                            str(task["original_filename"]),
                            file_obj,
                            str(task.get("content_type") or "application/octet-stream"),
                        ),
                    },
                    timeout=ARCHIVE_TIMEOUT,
                )
        except (httpx.TimeoutException, httpx.TransportError, OSError) as exc:
            raise ArchiveTransientError("remote archive unavailable") from exc

        if response.status_code in {408, 429} or response.status_code >= 500:
            raise ArchiveTransientError("remote archive unavailable")
        if response.status_code >= 400:
            raise ArchivePermanentError("remote archive rejected request")
        try:
            payload = response.json()
        except ValueError as exc:
            raise ArchiveTransientError("remote archive returned invalid response") from exc
        if artifact_type == "source":
            return {}
        return self._normalize_result_metadata(payload if isinstance(payload, dict) else {})

    @staticmethod
    def _normalize_result_metadata(payload: dict[str, Any]) -> dict[str, object]:
        result_file = payload.get("result_file") or payload.get("resultFile")
        return {
            "result_file_id": payload.get("result_file_id") or payload.get("resultFileId"),
            "result_download_path": (
                payload.get("result_download_path") or payload.get("resultDownloadPath")
            ),
            "result_download_backend_target": (
                payload.get("result_download_backend_target")
                or payload.get("resultDownloadBackendTarget")
                or "remote"
            ),
            "result_file": result_file if isinstance(result_file, dict) else None,
        }

    @staticmethod
    def _task_data_scope(task: dict[str, object]) -> DataScope | None:
        raw_scope = task.get("data_scope")
        if raw_scope in (None, {}):
            return None
        if not isinstance(raw_scope, dict):
            raise ArchivePermanentError("archive identity is invalid")
        tenant_id = str(raw_scope.get("tenant_id") or "").strip().lower()
        user_id = str(raw_scope.get("user_id") or "").strip().lower()
        username = str(raw_scope.get("username") or "").strip()
        if (
            not ExcelSmartArchiveUploader._canonical_uuid(tenant_id)
            or not ExcelSmartArchiveUploader._canonical_uuid(user_id)
            or not username
            or len(username) > 64
        ):
            raise ArchivePermanentError("archive identity is invalid")
        return DataScope(
            tenant_id=tenant_id,
            user_id=user_id,
            username=username,
            permissions=("tos.portal.use",),
            visibility="tenant",
        )

    @staticmethod
    def _canonical_uuid(value: str) -> bool:
        try:
            return str(UUID(value)) == value
        except ValueError:
            return False

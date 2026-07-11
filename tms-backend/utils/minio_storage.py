from __future__ import annotations

import hashlib
import os
import re
import shutil
from datetime import datetime
from io import BytesIO
from pathlib import Path
from typing import Any
from urllib.request import Request, urlopen

from utils.settings import BACKEND_ROOT, get_settings


DEFAULT_BUCKET_NAMES = {
    "templates": "tos-templates",
    "run_files": "tos-run-files",
    "results": "tos-results",
    "downloads": "tos-downloads",
    "upload_backups": "tos-upload-backups",
    "packing_list_auto_download": "tos-packing-list-auto-download",
    "ticket_owner_statistics": "tos-ticket-owner-statistics",
}


class LocalObjectResponse:
    def __init__(self, path: Path) -> None:
        self.path = path

    def stream(self, chunk_size: int):
        with self.path.open("rb") as file_obj:
            for chunk in iter(lambda: file_obj.read(chunk_size), b""):
                yield chunk

    def close(self) -> None:
        return None


def get_minio_bucket(bucket_key: str) -> str:
    buckets = (
        get_settings()
        .get("storage", {})
        .get("minio", {})
        .get("buckets", {})
    )
    fallback_name = DEFAULT_BUCKET_NAMES.get(bucket_key) or f"tos-{sanitize_object_segment(bucket_key).replace('_', '-')}"
    return str(buckets.get(bucket_key) or fallback_name)


def put_object_bytes(
    *,
    bucket: str,
    object_key: str,
    content: bytes,
    content_type: str = "application/octet-stream",
) -> dict[str, Any]:
    if _local_files_enabled():
        return _put_local_object_bytes(bucket=bucket, object_key=object_key, content=content)

    try:
        client = _build_minio_client()
        _ensure_bucket(client, bucket)
        client.put_object(
            bucket,
            object_key,
            BytesIO(content),
            length=len(content),
            content_type=content_type or "application/octet-stream",
        )
    except Exception:
        if not _minio_fallback_to_local_files():
            raise
        return _put_local_object_bytes(bucket=bucket, object_key=object_key, content=content)

    return {
        "bucket": bucket,
        "object_key": object_key,
        "file_size": len(content),
        "sha256": sha256_bytes(content),
    }


def put_object_file(
    *,
    bucket: str,
    object_key: str,
    file_path: str | Path,
    content_type: str = "application/octet-stream",
) -> dict[str, Any]:
    path = Path(file_path)
    file_size = path.stat().st_size
    file_hash = sha256_file(path)
    if _local_files_enabled():
        return _put_local_object_file(
            bucket=bucket,
            object_key=object_key,
            file_path=path,
            file_size=file_size,
            file_hash=file_hash,
        )

    try:
        client = _build_minio_client()
        _ensure_bucket(client, bucket)
        with path.open("rb") as file_obj:
            client.put_object(
                bucket,
                object_key,
                file_obj,
                length=file_size,
                content_type=content_type or "application/octet-stream",
            )
    except Exception:
        if not _minio_fallback_to_local_files():
            raise
        return _put_local_object_file(
            bucket=bucket,
            object_key=object_key,
            file_path=path,
            file_size=file_size,
            file_hash=file_hash,
        )

    return {
        "bucket": bucket,
        "object_key": object_key,
        "file_size": file_size,
        "sha256": file_hash,
    }


def get_object_response(bucket: str, object_key: str) -> Any:
    local_path = _local_object_path(bucket, object_key)
    if local_path.exists():
        return LocalObjectResponse(local_path)

    client = _build_minio_client()
    return client.get_object(bucket, object_key)


def object_exists(bucket: str, object_key: str) -> bool:
    if _local_object_path(bucket, object_key).exists():
        return True

    client = _build_minio_client()
    try:
        client.stat_object(bucket, object_key)
    except Exception:
        return False
    return True


def download_url_bytes(url: str, timeout: int = 30) -> tuple[bytes, str]:
    request = Request(url, headers={"User-Agent": "TOS-Backend/1.0"})
    with urlopen(request, timeout=timeout) as response:
        content_type = response.headers.get("Content-Type", "application/octet-stream")
        return response.read(), content_type


def build_object_key(*parts: str) -> str:
    cleaned = [sanitize_object_segment(part) for part in parts if str(part or "").strip()]
    timestamp = datetime.utcnow().strftime("%Y%m%d%H%M%S%f")
    if cleaned:
        cleaned[-1] = f"{timestamp}-{cleaned[-1]}"
    return "/".join(cleaned)


def sanitize_object_segment(value: str) -> str:
    text = str(value or "").strip().replace("\\", "/").split("/")[-1]
    text = re.sub(r"[^A-Za-z0-9._\-\u4e00-\u9fff]+", "-", text)
    text = text.strip(".-")
    return text[:120] or "file"


def sha256_bytes(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


def sha256_file(file_path: str | Path) -> str:
    digest = hashlib.sha256()
    with Path(file_path).open("rb") as file_obj:
        for chunk in iter(lambda: file_obj.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _build_minio_client() -> Any:
    try:
        from minio import Minio
    except ImportError as exc:
        raise RuntimeError("minio is not installed. Run `pip install -r tms-backend/requirements.txt`.") from exc

    config = get_settings().get("storage", {}).get("minio", {})
    return Minio(
        str(config.get("endpoint", "127.0.0.1:9000")),
        access_key=str(config.get("access_key", "minioadmin")),
        secret_key=str(config.get("secret_key", "minioadmin")),
        secure=bool(config.get("secure", False)),
    )


def _ensure_bucket(client: Any, bucket: str) -> None:
    if not client.bucket_exists(bucket):
        client.make_bucket(bucket)


def _put_local_object_bytes(*, bucket: str, object_key: str, content: bytes) -> dict[str, Any]:
    path = _local_object_path(bucket, object_key)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(content)
    return {
        "bucket": bucket,
        "object_key": object_key,
        "file_size": len(content),
        "sha256": sha256_bytes(content),
        "storage_provider": "local-files",
    }


def _put_local_object_file(
    *,
    bucket: str,
    object_key: str,
    file_path: Path,
    file_size: int,
    file_hash: str,
) -> dict[str, Any]:
    path = _local_object_path(bucket, object_key)
    path.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(file_path, path)
    return {
        "bucket": bucket,
        "object_key": object_key,
        "file_size": file_size,
        "sha256": file_hash,
        "storage_provider": "local-files",
    }


def _local_object_path(bucket: str, object_key: str) -> Path:
    root = _local_object_storage_root()
    bucket_dir = sanitize_object_segment(bucket)
    parts = [
        sanitize_object_segment(part)
        for part in str(object_key or "").replace("\\", "/").split("/")
        if part.strip() and part not in {".", ".."}
    ]
    return root / bucket_dir / Path(*parts)


def _local_object_storage_root() -> Path:
    storage = get_settings().get("storage", {})
    local_files = storage.get("local_files", {}) if isinstance(storage, dict) else {}
    configured_root = ""
    if isinstance(local_files, dict):
        configured_root = str(local_files.get("root") or "").strip()
    configured_root = configured_root or os.environ.get("TOS_LOCAL_STORAGE_DIR", "").strip()
    configured_root = configured_root or os.environ.get("TMS_BACKEND_DATA_DIR", "").strip()

    if configured_root:
        root = Path(configured_root)
        if root.name != "object-storage":
            root = root / "object-storage"
    else:
        root = BACKEND_ROOT / "data" / "object-storage"

    return root


def _local_files_enabled() -> bool:
    local_files = get_settings().get("storage", {}).get("local_files", {})
    if isinstance(local_files, dict):
        return _truthy(local_files.get("enabled", False))
    return False


def _minio_fallback_to_local_files() -> bool:
    config = get_settings().get("storage", {}).get("minio", {})
    if isinstance(config, dict):
        return _truthy(config.get("fallback_to_local_files", False))
    return False


def _truthy(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    return str(value or "").strip().lower() in {"1", "true", "yes", "on"}

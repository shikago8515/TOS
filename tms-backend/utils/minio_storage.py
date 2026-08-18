from __future__ import annotations

import hashlib
import ipaddress
import os
import re
import shutil
from collections.abc import Iterable
from datetime import datetime
from io import BytesIO
from pathlib import Path
from typing import Any, NoReturn
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from utils.settings import BACKEND_ROOT, get_settings


DEFAULT_BUCKET_NAMES = {
    "templates": "tos-templates",
    "run_files": "tos-run-files",
    "results": "tos-results",
    "downloads": "tos-downloads",
    "upload_backups": "tos-upload-backups",
    "shipping_automation": "tos-shipping-automation",
    "xinlongtai_shipping_automation": "tos-xinlongtai-shipping-automation",
    "packing_list_auto_download": "tos-packing-list-auto-download",
    "po_auto_download": "tos-po-auto-download",
    "inspection_report_auto_download": "tos-inspection-report-auto-download",
    "packing_list_dispatch_automation": "tos-packing-list-dispatch-automation",
    "dispatch_automation": "tos-dispatch-automation",
    "ticket_owner_statistics": "tos-ticket-owner-statistics",
}

ARTIFACT_DOWNLOAD_MAX_BYTES_ENV = "TOS_AUTOMATION_ARTIFACT_MAX_BYTES"
DEFAULT_ARTIFACT_DOWNLOAD_MAX_BYTES = 100 * 1024 * 1024
ARTIFACT_DOWNLOAD_CHUNK_BYTES = 64 * 1024


class ArtifactUrlRejectedError(ValueError):
    """Raised when an artifact URL is outside the local executor boundary."""


class ArtifactDownloadTooLargeError(ValueError):
    """Raised before an oversized artifact can be persisted."""

    def __init__(self, max_bytes: int) -> None:
        self.max_bytes = max_bytes
        super().__init__("Automation artifact exceeds the configured size limit.")


class _NoArtifactRedirectHandler(HTTPRedirectHandler):
    def redirect_request(
        self,
        req: Any,
        fp: Any,
        code: int,
        msg: str,
        headers: Any,
        newurl: str,
    ) -> NoReturn:
        raise ArtifactUrlRejectedError("Automation artifact redirects are not allowed.")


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


def delete_object(bucket: str, object_key: str) -> None:
    """幂等删除对象存储文件，同时兼容本地文件存储。"""

    delete_objects(((bucket, object_key),))


def delete_objects(object_locations: Iterable[tuple[str, str]]) -> int:
    """按存储桶批量删除对象，避免逐文件创建客户端和网络往返。"""

    normalized_locations = list(dict.fromkeys(
        (str(bucket or "").strip(), str(object_key or "").strip())
        for bucket, object_key in object_locations
        if str(bucket or "").strip() and str(object_key or "").strip()
    ))
    if not normalized_locations:
        return 0

    local_files_enabled = _local_files_enabled()
    remote_locations: list[tuple[str, str]] = []
    for bucket, object_key in normalized_locations:
        local_path = _local_object_path(bucket, object_key)
        if local_path.exists():
            local_path.unlink()
        elif not local_files_enabled:
            remote_locations.append((bucket, object_key))

    if not remote_locations:
        return len(normalized_locations)

    try:
        from minio.deleteobjects import DeleteObject

        client = _build_minio_client()
        locations_by_bucket: dict[str, list[str]] = {}
        for bucket, object_key in remote_locations:
            locations_by_bucket.setdefault(bucket, []).append(object_key)

        errors: list[Any] = []
        for bucket, object_keys in locations_by_bucket.items():
            errors.extend(client.remove_objects(
                bucket,
                (DeleteObject(object_key) for object_key in object_keys),
            ))
        if errors:
            error_codes = ", ".join(
                str(getattr(error, "code", "unknown"))
                for error in errors[:5]
            )
            raise RuntimeError(f"MinIO batch deletion failed: {error_codes}")
    except Exception:
        if not _minio_fallback_to_local_files():
            raise
        for bucket, object_key in remote_locations:
            local_path = _local_object_path(bucket, object_key)
            if local_path.exists():
                local_path.unlink()

    return len(normalized_locations)


def list_object_names(
    bucket: str,
    *,
    prefix: str = "",
    recursive: bool = True,
    limit: int | None = None,
) -> tuple[str, ...]:
    if limit is not None and limit <= 0:
        return ()
    if _local_files_enabled():
        return _list_local_object_names(
            bucket,
            prefix=prefix,
            recursive=recursive,
            limit=limit,
        )

    try:
        client = _build_minio_client()
        objects = client.list_objects(bucket, prefix=prefix, recursive=recursive)
        names: list[str] = []
        for item in objects:
            object_name = str(getattr(item, "object_name", "") or "")
            if not object_name:
                continue
            names.append(object_name)
            if limit is not None and len(names) >= limit:
                break
        return tuple(names)
    except Exception:
        if not _minio_fallback_to_local_files():
            raise
        return _list_local_object_names(
            bucket,
            prefix=prefix,
            recursive=recursive,
            limit=limit,
        )


def object_exists(bucket: str, object_key: str) -> bool:
    if _local_object_path(bucket, object_key).exists():
        return True

    client = _build_minio_client()
    try:
        client.stat_object(bucket, object_key)
    except Exception:
        return False
    return True


def download_url_bytes(
    url: str,
    timeout: int = 30,
    max_bytes: int | None = None,
) -> tuple[bytes, str]:
    validated_url = _validate_loopback_artifact_url(url)
    effective_max_bytes = _resolve_artifact_download_max_bytes(max_bytes)
    request = Request(validated_url, headers={"User-Agent": "TOS-Backend/1.0"})
    opener = build_opener(_NoArtifactRedirectHandler())
    with opener.open(request, timeout=timeout) as response:
        content_length = _response_content_length(response)
        if content_length is not None and content_length > effective_max_bytes:
            raise ArtifactDownloadTooLargeError(effective_max_bytes)

        content = bytearray()
        while True:
            read_size = min(
                ARTIFACT_DOWNLOAD_CHUNK_BYTES,
                effective_max_bytes - len(content) + 1,
            )
            chunk = response.read(max(1, read_size))
            if not chunk:
                break
            content.extend(chunk)
            if len(content) > effective_max_bytes:
                raise ArtifactDownloadTooLargeError(effective_max_bytes)

        content_type = response.headers.get("Content-Type", "application/octet-stream")
        return bytes(content), str(content_type or "application/octet-stream")


def _validate_loopback_artifact_url(url: str) -> str:
    raw_url = str(url or "")
    if not raw_url or raw_url != raw_url.strip():
        raise ArtifactUrlRejectedError("Automation artifact URL is invalid.")

    try:
        parsed = urlsplit(raw_url)
        hostname = parsed.hostname
        # Accessing port also validates malformed and out-of-range values.
        parsed.port
    except ValueError as exc:
        raise ArtifactUrlRejectedError("Automation artifact URL is invalid.") from exc

    if parsed.scheme.lower() != "http" or not parsed.netloc or not hostname:
        raise ArtifactUrlRejectedError("Automation artifact URL must use local HTTP.")
    if parsed.username is not None or parsed.password is not None:
        raise ArtifactUrlRejectedError("Automation artifact URL cannot contain user information.")

    normalized_hostname = hostname.lower()
    if normalized_hostname == "localhost":
        return raw_url

    try:
        address = ipaddress.ip_address(normalized_hostname)
    except ValueError as exc:
        raise ArtifactUrlRejectedError("Automation artifact host is not a loopback address.") from exc
    if not address.is_loopback:
        raise ArtifactUrlRejectedError("Automation artifact host is not a loopback address.")
    return raw_url


def _resolve_artifact_download_max_bytes(max_bytes: int | None) -> int:
    if max_bytes is not None:
        value = int(max_bytes)
    else:
        raw_value = os.environ.get(ARTIFACT_DOWNLOAD_MAX_BYTES_ENV, "").strip()
        if not raw_value:
            return DEFAULT_ARTIFACT_DOWNLOAD_MAX_BYTES
        try:
            value = int(raw_value)
        except ValueError as exc:
            raise ValueError("Automation artifact size limit must be a positive integer.") from exc

    if value <= 0:
        raise ValueError("Automation artifact size limit must be a positive integer.")
    return value


def _response_content_length(response: Any) -> int | None:
    headers = getattr(response, "headers", None)
    if headers is None:
        return None
    raw_value = headers.get("Content-Length")
    try:
        value = int(raw_value)
    except (TypeError, ValueError):
        return None
    return value if value >= 0 else None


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


def _list_local_object_names(
    bucket: str,
    *,
    prefix: str,
    recursive: bool,
    limit: int | None,
) -> tuple[str, ...]:
    bucket_root = _local_object_storage_root() / sanitize_object_segment(bucket)
    cleaned_prefix = str(prefix or "").replace("\\", "/").strip("/")
    search_root = _local_object_path(bucket, cleaned_prefix) if cleaned_prefix else bucket_root
    if not search_root.exists():
        return ()

    iterator = search_root.rglob("*") if recursive else search_root.glob("*")
    names: list[str] = []
    for path in sorted(candidate for candidate in iterator if candidate.is_file()):
        object_name = path.relative_to(bucket_root).as_posix()
        if cleaned_prefix and not object_name.startswith(cleaned_prefix):
            continue
        names.append(object_name)
        if limit is not None and len(names) >= limit:
            break
    return tuple(names)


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

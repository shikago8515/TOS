from __future__ import annotations

import re
import tempfile
import zipfile
from pathlib import PurePath
from typing import Any, BinaryIO, Callable


ObjectLoader = Callable[[str, str], Any]


def build_batch_archive(
    rows: list[dict[str, Any]],
    *,
    object_loader: ObjectLoader,
) -> BinaryIO:
    """把一组 MinIO 对象流式写入临时 ZIP，避免把全部文件同时读入内存。"""

    archive_file = tempfile.SpooledTemporaryFile(max_size=32 * 1024 * 1024, mode="w+b")
    used_names: set[str] = set()
    try:
        with zipfile.ZipFile(
            archive_file,
            mode="w",
            compression=zipfile.ZIP_DEFLATED,
            allowZip64=True,
        ) as archive:
            for row in rows:
                file_id = int(row.get("file_id") or 0)
                member_name = unique_archive_member_name(
                    str(row.get("file_name") or f"download-{file_id}"),
                    used_names,
                )
                response = object_loader(
                    str(row.get("bucket") or ""),
                    str(row.get("object_key") or ""),
                )
                try:
                    with archive.open(member_name, mode="w") as target:
                        for chunk in response.stream(64 * 1024):
                            if chunk:
                                target.write(chunk)
                finally:
                    close_callback = getattr(response, "close", None)
                    if callable(close_callback):
                        close_callback()
        archive_file.seek(0)
        return archive_file
    except Exception:
        archive_file.close()
        raise


def unique_archive_member_name(filename: str, used_names: set[str]) -> str:
    """生成安全且不重名的 ZIP 成员文件名。"""

    safe_name = sanitize_archive_member_name(filename)
    stem = PurePath(safe_name).stem or "download"
    suffix = PurePath(safe_name).suffix
    candidate = safe_name
    sequence = 2
    while candidate.casefold() in used_names:
        candidate = f"{stem} ({sequence}){suffix}"
        sequence += 1
    used_names.add(candidate.casefold())
    return candidate


def sanitize_archive_member_name(filename: str) -> str:
    normalized = str(filename or "").replace("\\", "/").split("/")[-1].strip()
    normalized = re.sub(r"[\x00-\x1f\x7f]", "_", normalized)
    if normalized in {"", ".", ".."}:
        return "download"
    return normalized[:240]

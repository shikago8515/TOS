# -*- coding: utf-8 -*-
"""Shared test environment defaults."""

from __future__ import annotations

import errno
import os
import tempfile
import time
from pathlib import Path
from typing import Any


os.environ.setdefault("TOS_PROCESS_HISTORY_DISABLE_LOCAL_ARCHIVE", "true")
os.environ.setdefault("TOS_EXCEL_UPLOAD_BACKUP_ENABLED", "false")


_TEMPORARY_DIRECTORY_REMOVE_MAX_ATTEMPTS = 16
_TEMPORARY_DIRECTORY_RETRY_DELAY_SECONDS = 0.01
_ORIGINAL_TEMPORARY_DIRECTORY_RMTREE = tempfile.TemporaryDirectory._rmtree.__func__


def _is_transient_windows_directory_not_empty(exc: OSError) -> bool:
    return (
        getattr(exc, "winerror", None) == 145
        or (os.name == "nt" and exc.errno in {errno.ENOTEMPTY, 145})
    )


def _contains_only_empty_directories(path: Path) -> bool:
    """仅允许为已被清空、但目录元数据尚未收敛的树重试。"""

    try:
        with os.scandir(path) as entries:
            children = tuple(entries)
    except FileNotFoundError:
        return True
    except OSError:
        return False

    for child in children:
        try:
            if not child.is_dir(follow_symlinks=False):
                return False
        except OSError:
            return False
        if not _contains_only_empty_directories(Path(child.path)):
            return False
    return True


def _temporary_directory_rmtree_with_windows_retry(
    cls: type[tempfile.TemporaryDirectory[Any]],
    name: str,
    ignore_errors: bool = False,
    repeated: bool = False,
) -> None:
    """有界重试 Windows 偶发的空目录 ERROR_DIR_NOT_EMPTY，不吞掉真实残留。"""

    last_error: OSError | None = None
    for attempt in range(_TEMPORARY_DIRECTORY_REMOVE_MAX_ATTEMPTS):
        try:
            _ORIGINAL_TEMPORARY_DIRECTORY_RMTREE(
                cls,
                name,
                ignore_errors=ignore_errors,
                repeated=repeated,
            )
            return
        except OSError as exc:
            if not _is_transient_windows_directory_not_empty(exc):
                raise
            last_error = exc
            if attempt + 1 >= _TEMPORARY_DIRECTORY_REMOVE_MAX_ATTEMPTS:
                break
            time.sleep(_TEMPORARY_DIRECTORY_RETRY_DELAY_SECONDS)
            if not _contains_only_empty_directories(Path(name)):
                raise
    if last_error is not None:
        raise last_error


if os.name == "nt":
    tempfile.TemporaryDirectory._rmtree = classmethod(  # type: ignore[method-assign]
        _temporary_directory_rmtree_with_windows_retry,
    )

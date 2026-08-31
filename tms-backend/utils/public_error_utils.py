# -*- coding: utf-8 -*-
"""面向客户端的处理错误与路径脱敏辅助。"""

from __future__ import annotations

import os
import re
from logging import Logger
from collections.abc import Iterable, Mapping, Sequence
from typing import TypeAlias


PROCESSING_ERROR_MESSAGE = "处理失败，请查看诊断日志或稍后重试"

PathAlias: TypeAlias = tuple[str | os.PathLike[str], str]


class PublicProcessingError(ValueError):
    """明确允许返回给客户端的业务输入或工作簿诊断。"""


_TRACEBACK_PATTERN = re.compile(
    r"Traceback \(most recent call last\)|File \"[^\"]+\", line \d+|"
    r"(?:^|\n)\s*(?:TypeError|AttributeError|ImportError|ModuleNotFoundError):",
    re.IGNORECASE,
)
_SENSITIVE_HEADER_PATTERN = re.compile(
    r"(?i)\b((?:authorization|cookie)\s*[:=]\s*)[^\r\n]+"
)
_SENSITIVE_ASSIGNMENT_PATTERN = re.compile(
    r"(?i)\b(password|passwd|secret|token|api[_-]?key|authorization|cookie)\b"
    r"(\s*[:=]\s*)([^\s,;，；]+)",
)
_URL_CREDENTIAL_PATTERN = re.compile(
    r"(?i)\b([a-z][a-z0-9+.-]*://)([^/@\s:]+):([^/@\s]+)@",
)
_PUBLIC_FILE_SUFFIX = r"\.(?:xlsx|xlsm|xls|pdf|csv|tsv|json|txt|log|py|docx|pptx|zip|tmp)"
_WINDOWS_FILE_PATH_PATTERN = re.compile(
    rf"(?<![\w])((?:[A-Za-z]:[\\/]|\\\\)[^\r\n,;，；\"']*?{_PUBLIC_FILE_SUFFIX})"
    r"(?=$|[\s,;，；\"'])",
    re.IGNORECASE,
)
_UNIX_FILE_PATH_PATTERN = re.compile(
    rf"(?<![\w/:])(/[^\r\n,;，；\"']*?{_PUBLIC_FILE_SUFFIX})(?=$|[\s,;，；\"'])",
    re.IGNORECASE,
)
_WINDOWS_TOKEN_PATH_PATTERN = re.compile(
    r"(?<![\w])((?:[A-Za-z]:[\\/]|\\\\)(?:[^\s\\/,;，；\"']+[\\/])+[^\s,;，；\"']+)"
)
_UNIX_TOKEN_PATH_PATTERN = re.compile(
    r"(?<![\w/:])(/(?:[^/\s,;，；\"']+/)+[^\s,;，；\"']+)"
)


def sanitize_public_text(
    text: object,
    *,
    path_aliases: Sequence[PathAlias] = (),
    fallback: str = PROCESSING_ERROR_MESSAGE,
) -> str:
    """脱敏一段允许公开的文本；检测到 traceback 时直接回退通用文案。"""

    sanitized = str(text or "").strip()
    if not sanitized:
        return fallback
    if _TRACEBACK_PATTERN.search(sanitized):
        return fallback

    for path, display_name in sorted(
        path_aliases,
        key=lambda item: len(os.fspath(item[0])),
        reverse=True,
    ):
        raw_path = os.fspath(path)
        safe_name = os.path.basename(display_name) or os.path.basename(raw_path)
        for candidate in {raw_path, raw_path.replace("\\", "/"), raw_path.replace("/", "\\")}:
            if candidate:
                sanitized = sanitized.replace(candidate, safe_name)

    sanitized = _URL_CREDENTIAL_PATTERN.sub(r"\1[REDACTED]@", sanitized)
    sanitized = _SENSITIVE_HEADER_PATTERN.sub(r"\1[REDACTED]", sanitized)
    sanitized = _SENSITIVE_ASSIGNMENT_PATTERN.sub(r"\1\2[REDACTED]", sanitized)
    for path_pattern in (
        _WINDOWS_FILE_PATH_PATTERN,
        _UNIX_FILE_PATH_PATTERN,
        _WINDOWS_TOKEN_PATH_PATTERN,
        _UNIX_TOKEN_PATH_PATTERN,
    ):
        sanitized = path_pattern.sub(_replace_path_with_basename, sanitized)
    return sanitized.strip() or fallback


def sanitize_public_logs(
    logs: Iterable[object],
    *,
    path_aliases: Sequence[PathAlias] = (),
    fallback: str = PROCESSING_ERROR_MESSAGE,
) -> list[str]:
    """脱敏公开日志，并折叠 traceback 等内部诊断。"""

    sanitized_logs: list[str] = []
    for entry in logs:
        sanitized = sanitize_public_text(
            entry,
            path_aliases=path_aliases,
            fallback=fallback,
        )
        if sanitized not in sanitized_logs:
            sanitized_logs.append(sanitized)
    return sanitized_logs


def public_error_message(
    exc: Exception,
    *,
    path_aliases: Sequence[PathAlias] = (),
    fallback: str = PROCESSING_ERROR_MESSAGE,
) -> str:
    """仅公开显式标记的业务异常，其他异常统一返回通用文案。"""

    if not isinstance(exc, PublicProcessingError):
        return fallback
    return sanitize_public_text(exc, path_aliases=path_aliases, fallback=fallback)


def public_failure_payload(
    result: Mapping[str, object],
    *,
    path_aliases: Sequence[PathAlias] = (),
    fallback: str = PROCESSING_ERROR_MESSAGE,
) -> dict[str, object]:
    """从模块失败结果中只读取显式公开诊断，绝不透传内部 message/logs。"""

    public_error = result.get("public_error")
    message = (
        sanitize_public_text(public_error, path_aliases=path_aliases, fallback=fallback)
        if public_error
        else fallback
    )
    return {
        "success": False,
        "message": message,
        "logs": [message],
    }


def module_failure_payload(
    exc: Exception,
    *,
    logger: Logger,
    log_message: str,
    fallback: str = PROCESSING_ERROR_MESSAGE,
) -> dict[str, object]:
    """在模块内区分公开业务异常和只写服务器日志的未知异常。"""

    if isinstance(exc, PublicProcessingError):
        message = sanitize_public_text(exc, fallback=fallback)
        return {
            "success": False,
            "message": message,
            "logs": [message],
            "public_error": message,
        }

    logger.exception(log_message)
    return {
        "success": False,
        "message": fallback,
        "logs": [fallback],
    }


def _replace_path_with_basename(match: re.Match[str]) -> str:
    raw_path = match.group(1).rstrip()
    normalized = raw_path.replace("\\", "/").rstrip("/")
    basename = normalized.rsplit("/", 1)[-1]
    return basename or "[内部路径已隐藏]"

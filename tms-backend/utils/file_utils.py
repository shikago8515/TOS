
# -*- coding: utf-8 -*-
"""
TMS 工具 - 文件工具模块
创建时间: 2026-05-18
"""

import os
import re
import shutil
import logging
import tempfile
from datetime import datetime, timezone
from typing import BinaryIO, Callable, Iterable, List, Mapping, Optional, Protocol, Set, TypeVar
from uuid import uuid4
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side

from utils.excel_upload_backup import ExcelUploadBackupContext, store_excel_upload_backup


logger = logging.getLogger(__name__)
logger.addHandler(logging.NullHandler())

UPLOAD_BACKUP_ENABLED_VALUES = frozenset({"1", "true", "yes", "on", "enabled"})
ALLOWED_GENERATED_OUTPUT_EXTENSIONS = frozenset({".xlsx", ".xlsm", ".xls", ".pdf"})
_OUTPUT_PREFIX_PATTERN = re.compile(r"[^A-Za-z0-9_-]+")
_REQUEST_ID_PATTERN = re.compile(r"^[A-Fa-f0-9]{32}$")
_WriterResult = TypeVar("_WriterResult")


class UploadFileLike(Protocol):
    file: BinaryIO


def excel_upload_backup_enabled(
    environ: Mapping[str, str] | None = None,
) -> bool:
    """仅在环境变量明确给出真值时启用 Excel 上传备份。"""
    source = os.environ if environ is None else environ
    raw_value = source.get("TOS_EXCEL_UPLOAD_BACKUP_ENABLED", "")
    return str(raw_value or "").strip().lower() in UPLOAD_BACKUP_ENABLED_VALUES


def ensure_dir(dir_path):
    """确保目录存在，不存在则创建"""
    if not os.path.exists(dir_path):
        os.makedirs(dir_path, exist_ok=True)


def get_file_extension(file_path):
    """获取文件扩展名（小写）"""
    return os.path.splitext(file_path)[1].lower()


def validate_upload_filename(
    filename: Optional[str],
    allowed_extensions: Set[str],
    label: str,
) -> str:
    """校验上传文件名，只接受 basename，避免路径遍历。"""
    raw_name = (filename or "").strip()
    if not raw_name:
        raise ValueError(f"请选择要上传的 {label}")

    if _has_path_segment(raw_name):
        raise ValueError("文件名无效")

    safe_name = os.path.basename(raw_name)
    if not safe_name or safe_name in {".", ".."}:
        raise ValueError("文件名无效")

    extension = os.path.splitext(safe_name)[1].lower()
    normalized_extensions = {entry.lower() for entry in allowed_extensions}
    if extension not in normalized_extensions:
        allowed_text = " / ".join(sorted(normalized_extensions))
        raise ValueError(f"{label} 仅支持 {allowed_text}")

    return safe_name


def resolve_download_path(root_dir: str, filename: str) -> str:
    """把下载文件名解析到指定根目录内，禁止目录逃逸。"""
    safe_name = validate_upload_filename(
        filename,
        {".xlsx", ".xlsm", ".xls"},
        "下载文件",
    )
    root = os.path.abspath(root_dir)
    file_path = os.path.abspath(os.path.join(root, safe_name))
    if os.path.commonpath([root, file_path]) != root:
        raise ValueError("文件名无效")

    return file_path


def copy_upload_to_path(
    upload: UploadFileLike,
    target_path: str,
    backup_context: ExcelUploadBackupContext | None = None,
) -> None:
    with open(target_path, "wb") as fp:
        shutil.copyfileobj(upload.file, fp)
    if backup_context is None:
        return

    backup_saved_upload_path(target_path, backup_context)


def backup_saved_upload_path(
    target_path: str,
    backup_context: ExcelUploadBackupContext,
) -> None:
    """归档已完成落盘的业务上传；任何归档故障都不影响主业务。"""

    if excel_upload_backup_enabled():
        try:
            store_excel_upload_backup(target_path, backup_context)
        except Exception:
            # 本地备份是审计增强能力，不能阻断用户当前处理流程。
            logger.warning(
                "Process upload backup failed: module_id=%s request_id=%s file_role=%s",
                backup_context.module_id,
                backup_context.request_id,
                backup_context.file_role,
            )

    # 延迟导入避免镜像上传器与本地历史归档模块形成导入环。
    from utils.process_artifact_mirror import enqueue_process_source_mirror

    enqueue_process_source_mirror(
        module_id=backup_context.module_id,
        request_id=backup_context.request_id,
        file_role=backup_context.file_role,
        file_path=target_path,
        original_filename=backup_context.original_filename,
        content_type=backup_context.content_type,
    )

def copy_output_to_directory(output_path: str, target_dir: str) -> str:
    output_path = os.path.abspath(output_path)
    output_filename = os.path.basename(output_path)
    if not output_filename:
        raise ValueError("输出文件名无效")
    if not os.path.isfile(output_path):
        # 输出已经位于下载目录时不会触发 shutil.copy2，因此必须在分支前统一校验，
        # 避免处理器未真正生成文件却向前端返回可下载文件名。
        raise ValueError("输出文件不存在")

    extension = os.path.splitext(output_filename)[1].lower()
    if extension not in ALLOWED_GENERATED_OUTPUT_EXTENSIONS:
        raise ValueError("输出文件格式无效")

    target_root = os.path.abspath(target_dir)
    ensure_dir(target_root)
    target_path = os.path.abspath(os.path.join(target_root, output_filename))
    if os.path.commonpath([target_root, target_path]) != target_root:
        raise ValueError("输出文件名无效")
    if os.path.abspath(os.path.dirname(output_path)) != target_root:
        temporary_path = _temporary_sibling_path(target_path)
        try:
            shutil.copy2(output_path, temporary_path)
            if not os.path.isfile(temporary_path) or os.path.getsize(temporary_path) <= 0:
                raise ValueError("输出文件为空")
            os.replace(temporary_path, target_path)
        finally:
            if os.path.exists(temporary_path):
                os.remove(temporary_path)

    if not os.path.isfile(target_path) or os.path.getsize(target_path) <= 0:
        raise ValueError("输出文件为空")

    return output_filename


def build_generated_output_filename(
    business_prefix: str,
    request_id: str = "",
    extension: str = ".xlsx",
) -> str:
    """生成并发安全的业务结果文件名，不接受用户文件名作为前缀。"""

    normalized_extension = extension.lower()
    if normalized_extension not in ALLOWED_GENERATED_OUTPUT_EXTENSIONS:
        raise ValueError("输出文件格式无效")

    normalized_prefix = _OUTPUT_PREFIX_PATTERN.sub("_", business_prefix.strip()).strip("_")
    if not normalized_prefix:
        raise ValueError("输出文件前缀无效")

    normalized_request_id = request_id.strip()
    if not _REQUEST_ID_PATTERN.fullmatch(normalized_request_id):
        normalized_request_id = uuid4().hex
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S_%f")
    return f"{normalized_prefix}_{timestamp}_{normalized_request_id}{normalized_extension}"


def write_generated_output_atomically(
    output_path: str,
    writer: Callable[[str], _WriterResult],
) -> _WriterResult:
    """先写同目录临时文件，再原子替换为最终结果，避免暴露半成品。"""

    final_path = os.path.abspath(output_path)
    extension = os.path.splitext(final_path)[1].lower()
    if extension not in ALLOWED_GENERATED_OUTPUT_EXTENSIONS:
        raise ValueError("输出文件格式无效")

    ensure_dir(os.path.dirname(final_path))
    temporary_path = _temporary_sibling_path(final_path)
    try:
        writer_result = writer(temporary_path)
        if not os.path.isfile(temporary_path):
            raise ValueError("输出文件不存在")
        if os.path.getsize(temporary_path) <= 0:
            raise ValueError("输出文件为空")
        os.replace(temporary_path, final_path)
        return writer_result
    finally:
        if os.path.exists(temporary_path):
            os.remove(temporary_path)


def _temporary_sibling_path(final_path: str) -> str:
    extension = os.path.splitext(final_path)[1]
    descriptor, temporary_path = tempfile.mkstemp(
        prefix=f".{os.path.basename(final_path)}.",
        suffix=f".part{extension}",
        dir=os.path.dirname(final_path),
    )
    os.close(descriptor)
    return temporary_path


def sanitize_output_reference(text: str, output_path: str, output_filename: str) -> str:
    """把返回给前端的输出路径替换为 basename，避免泄露本机目录。"""
    sanitized_text = text
    candidates = {
        output_path,
        output_path.replace("\\", "/"),
        output_path.replace("/", "\\"),
    }
    for candidate in sorted(candidates, key=len, reverse=True):
        if candidate:
            sanitized_text = sanitized_text.replace(candidate, output_filename)

    return sanitized_text


def sanitize_output_logs(
    logs: Iterable[object],
    output_path: str,
    output_filename: str,
) -> List[str]:
    return [
        sanitize_output_reference(str(entry), output_path, output_filename)
        for entry in logs
    ]


def _has_path_segment(filename: str) -> bool:
    return (
        "/" in filename
        or "\\" in filename
        or os.path.basename(filename) != filename
        or os.path.splitdrive(filename)[0] != ""
    )


def create_thin_border():
    """创建通用的细边框样式"""
    return Border(
        left=Side(style='thin', color='00000000'),
        right=Side(style='thin', color='00000000'),
        top=Side(style='thin', color='00000000'),
        bottom=Side(style='thin', color='00000000')
    )


def adjust_column_widths(ws, max_widths=None):
    """
    自动调整Excel列宽
    max_widths: 可选，指定列的最大宽度，{列索引: 最大宽度}
    """
    if max_widths is None:
        max_widths = {}

    for col_idx in range(1, ws.max_column + 1):
        max_length = 0
        column_letter = openpyxl.utils.get_column_letter(col_idx)
        for row in range(1, ws.max_row + 1):
            cell = ws.cell(row=row, column=col_idx)
            try:
                if cell.value:
                    length = len(str(cell.value))
                    if length > max_length:
                        max_length = length
            except:
                pass
        default_max = 25
        if col_idx in max_widths:
            adjusted_width = min(max_length + 2, max_widths[col_idx])
        else:
            adjusted_width = min(max_length + 2, default_max)
        ws.column_dimensions[column_letter].width = adjusted_width

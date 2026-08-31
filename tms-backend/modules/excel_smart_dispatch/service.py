from __future__ import annotations

import json
import os
import re
import shutil
from datetime import UTC, datetime, timedelta
from pathlib import Path
from time import perf_counter
from typing import Any, Callable, Sequence
from uuid import uuid4

from modules.excel_smart_dispatch.fingerprint import (
    fingerprint_workbook,
    normalize_excel_text,
)
from modules.excel_smart_dispatch.adapters import ExcelBusinessAdapter, default_adapters
from modules.excel_smart_dispatch.errors import (
    BusinessProcessingError,
    DetectionBusyError,
    DetectionExpiredError,
    DetectionNotFoundError,
    PublicBusinessProcessingError,
)
from modules.excel_smart_dispatch.models import (
    DetectionUpload,
    ModuleRule,
    RoleMatch,
    RoleRule,
    SessionFile,
)
from modules.excel_smart_dispatch.registry import MODULE_RULES, get_module_rule
from utils.file_utils import sanitize_output_reference, validate_upload_filename


ALLOWED_EXTENSIONS = {".xls", ".xlsx", ".xlsm"}
DEFAULT_MAX_FILES = 30
DEFAULT_MAX_FILE_BYTES = 100 * 1024 * 1024
DEFAULT_MAX_TOTAL_BYTES = 500 * 1024 * 1024
DEFAULT_SESSION_TTL_SECONDS = 30 * 60
DEFAULT_PROCESSING_LOCK_TIMEOUT_SECONDS = 24 * 60 * 60
COPY_CHUNK_SIZE = 1024 * 1024
DETECTION_ID_PATTERN = re.compile(r"^[0-9a-f]{32}$")
InputBackupHandler = Callable[[str, str, str, Path, str], str | None]
ResultArchiveHandler = Callable[[str, str, Path, str], str | None]


class ExcelSmartDispatchService:
    def __init__(
        self,
        *,
        session_root: Path,
        output_dir: Path,
        session_ttl_seconds: int = DEFAULT_SESSION_TTL_SECONDS,
        max_files: int = DEFAULT_MAX_FILES,
        max_file_bytes: int = DEFAULT_MAX_FILE_BYTES,
        max_total_bytes: int = DEFAULT_MAX_TOTAL_BYTES,
        processing_lock_timeout_seconds: int = DEFAULT_PROCESSING_LOCK_TIMEOUT_SECONDS,
        clock: Callable[[], datetime] | None = None,
        adapters: dict[str, ExcelBusinessAdapter] | None = None,
        input_backup_handler: InputBackupHandler | None = None,
        result_archive_handler: ResultArchiveHandler | None = None,
    ) -> None:
        self.session_root = Path(session_root)
        self.output_dir = Path(output_dir)
        self.session_ttl_seconds = session_ttl_seconds
        self.max_files = max_files
        self.max_file_bytes = max_file_bytes
        self.max_total_bytes = max_total_bytes
        self.processing_lock_timeout_seconds = processing_lock_timeout_seconds
        self.clock = clock or (lambda: datetime.now(UTC))
        self.adapters = adapters or default_adapters()
        self.input_backup_handler = input_backup_handler
        self.result_archive_handler = result_archive_handler
        self.session_root.mkdir(parents=True, exist_ok=True)
        self.output_dir.mkdir(parents=True, exist_ok=True)

    def detect_uploads(
        self,
        uploads: Sequence[DetectionUpload],
        preferred_module_id: str = "",
    ) -> dict[str, Any]:
        """创建短期检测会话，并为每个候选业务模块生成文件匹配结果。

        原始上传只保存在本次 detection_id 的私有目录中；响应只返回公开元数据，
        以避免向前端泄露服务器上的临时路径。
        """
        if not uploads:
            raise ValueError("请至少上传一个 Excel 文件")
        if len(uploads) > self.max_files:
            raise ValueError(f"一次最多上传 {self.max_files} 个 Excel 文件")

        candidate_rules = self._candidate_rules(preferred_module_id)

        # 先清理过期会话，避免无关历史文件持续占用磁盘；当前 detection_id 尚未创建，
        # 因此不会被这次清理误删。
        self.cleanup_expired_sessions()
        detection_id = uuid4().hex
        session_dir = self.session_root / detection_id
        session_dir.mkdir(parents=True, exist_ok=False)
        session_files: list[SessionFile] = []
        total_size = 0

        try:
            for upload in uploads:
                safe_name = validate_upload_filename(
                    upload.filename,
                    ALLOWED_EXTENSIONS,
                    "Excel 文件",
                )
                extension = Path(safe_name).suffix.lower()
                file_id = uuid4().hex
                stored_filename = f"{file_id}{extension}"
                stored_path = session_dir / stored_filename
                size = self._copy_upload(upload, stored_path)
                total_size += size
                if total_size > self.max_total_bytes:
                    raise ValueError("上传文件总大小超过 500 MiB 限制")

                # 指纹读取失败不会丢弃同批其他可识别文件，而是将该文件标记为 invalid，
                # 让前端同时展示可继续处理的文件与需要替换的损坏文件。
                warnings: list[str] = []
                fingerprint = None
                status = "valid"
                try:
                    fingerprint = fingerprint_workbook(stored_path)
                except Exception:
                    status = "invalid"
                    warnings.append("文件无法读取或格式损坏")

                session_files.append(
                    SessionFile(
                        file_id=file_id,
                        filename=safe_name,
                        stored_filename=stored_filename,
                        size=size,
                        extension=extension,
                        status=status,
                        warnings=tuple(warnings),
                        fingerprint=fingerprint,
                    ),
                )

            if not any(item.status == "valid" for item in session_files):
                raise ValueError("没有可识别的 Excel 文件")

            now = self._utc_now()
            expires_at = now + timedelta(seconds=self.session_ttl_seconds)
            candidates = [
                self._detect_module(rule, session_files)
                for rule in candidate_rules
            ]
            if not any(
                candidate["status"] == "ambiguous"
                or any(role["assigned_file_ids"] for role in candidate["roles"])
                for candidate in candidates
            ):
                raise ValueError("没有可识别的 Excel 文件")
            candidates.sort(
                key=lambda candidate: (
                    int(candidate["confidence"]),
                    {"ready": 2, "ambiguous": 1, "incomplete": 0}.get(
                        str(candidate["status"]),
                        0,
                    ),
                ),
                reverse=True,
            )
            selected_module_id = candidates[0]["module_id"] if candidates else ""
            manifest = {
                "detection_id": detection_id,
                "created_at": now.isoformat(),
                "expires_at": expires_at.isoformat(),
                "files": [self._manifest_file(item) for item in session_files],
            }
            self._write_manifest(session_dir, manifest)
            return {
                "detection_id": detection_id,
                "expires_at": expires_at.isoformat(),
                "files": [self._public_file(item) for item in session_files],
                "candidates": candidates,
                "selected_module_id": selected_module_id,
            }
        except Exception:
            # 识别阶段没有可恢复的用户会话；删除整个新建目录，避免半成品 manifest 被复用。
            shutil.rmtree(session_dir, ignore_errors=True)
            raise

    def dispatch(
        self,
        *,
        detection_id: str,
        module_id: str,
        role_assignments: Sequence[dict[str, Any]],
        parameters: dict[str, str],
    ) -> dict[str, Any]:
        """在单会话锁保护下执行已确认的 Excel 业务处理。

        输入备份和结果归档都是尽力而为：归档异常以 warning 返回，不能阻断已经
        生成的当前下载结果；失败会保留会话以支持用户修正后重试。
        """
        session_dir, lock_path = self._acquire_processing_lock(detection_id)
        dispatch_succeeded = False
        try:
            _session_dir, manifest = self._load_active_session(detection_id)
            self.cleanup_expired_sessions()
            rule = get_module_rule(module_id)
            if rule is None:
                raise ValueError("不支持所选 Excel 业务功能")
            adapter = self.adapters.get(module_id)
            if adapter is None:
                raise ValueError("所选 Excel 业务功能尚未配置处理器")

            files_by_role, file_metadata = self._validate_dispatch_inputs(
                session_dir,
                manifest,
                rule,
                role_assignments,
            )
            clean_parameters = self._validate_parameters(rule, parameters)
            request_id = uuid4().hex
            request_output_dir = session_dir / "dispatch-output" / request_id
            request_output_dir.mkdir(parents=True, exist_ok=False)
            started_at = perf_counter()
            backup_started_at = perf_counter()
            history_warnings: list[str] = []
            # 输入备份为历史归档提供原始文件，但备份服务不可用时仍应允许本地业务处理完成。
            if self.input_backup_handler is not None:
                for role_id, paths in files_by_role.items():
                    for path in paths:
                        metadata = file_metadata[path.name]
                        warning = self.input_backup_handler(
                            module_id,
                            request_id,
                            role_id,
                            path,
                            str(metadata["filename"]),
                        )
                        if warning and warning not in history_warnings:
                            history_warnings.append(warning)
            backup_ms = round((perf_counter() - backup_started_at) * 1000)
            dispatch_started_at = perf_counter()
            try:
                adapter_result = adapter.execute(
                    files_by_role,
                    clean_parameters,
                    request_output_dir,
                )
            except PublicBusinessProcessingError:
                raise
            except Exception as exc:
                raise BusinessProcessingError("Excel 业务处理失败") from exc
            dispatch_ms = round((perf_counter() - dispatch_started_at) * 1000)
            output_source = Path(str(adapter_result.get("output_path") or ""))
            if not output_source.is_file():
                raise ValueError("业务处理未生成有效结果文件")
            output_filename = self._copy_dispatch_output(output_source, request_id)
            output_path = self.output_dir / output_filename
            message = self._replace_output_reference(
                str(adapter_result.get("message") or "处理完成"),
                output_source,
                output_filename,
            )
            warnings = [
                self._replace_output_reference(str(item), output_source, output_filename)
                for item in adapter_result.get("warnings") or []
            ]
            logs = [
                self._replace_output_reference(str(item), output_source, output_filename)
                for item in adapter_result.get("logs") or []
            ]
            # 当前输出已复制到下载目录后才尝试异步归档；归档失败只影响历史入口，
            # 不能撤销本次成功结果或改变 adapter 的业务结论。
            result_spool_started_at = perf_counter()
            archive_job_id: str | None = None
            archive_status = "failed"
            archive_message = "结果未配置历史归档"
            if self.result_archive_handler is None:
                history_warnings.append(archive_message)
            if self.result_archive_handler is not None:
                result_spool_warning = self.result_archive_handler(
                    module_id,
                    request_id,
                    output_path,
                    output_filename,
                )
                if result_spool_warning:
                    if result_spool_warning not in history_warnings:
                        history_warnings.append(result_spool_warning)
                    archive_status = "failed"
                    archive_message = result_spool_warning
                else:
                    archive_job_id = request_id
                    archive_status = "queued"
                    archive_message = "结果已生成，历史归档正在后台处理"
            result_spool_ms = round((perf_counter() - result_spool_started_at) * 1000)
            dispatch_succeeded = True
            return {
                "success": True,
                "message": message,
                "module_id": module_id,
                "module_name": rule.module_name,
                "request_id": request_id,
                "output_file": output_filename,
                "output_path": str(output_path),
                "summary": adapter_result.get("summary") or [],
                "warnings": warnings,
                "logs": logs,
                "history_warnings": history_warnings,
                "archive_job_id": archive_job_id,
                "archive_status": archive_status,
                "archive_message": archive_message,
                "duration_ms": round((perf_counter() - started_at) * 1000),
                "timings_ms": {
                    "backup": backup_ms,
                    "source_spool": backup_ms,
                    "dispatch": dispatch_ms,
                    "archive": result_spool_ms,
                    "result_spool": result_spool_ms,
                },
            }
        finally:
            # 成功会消费整个会话；任何验证或业务失败则保留文件供用户重试，仅释放处理锁。
            if dispatch_succeeded:
                shutil.rmtree(session_dir, ignore_errors=True)
            else:
                lock_path.unlink(missing_ok=True)

    def delete_detection(self, detection_id: str) -> None:
        session_dir, lock_path = self._acquire_processing_lock(detection_id)
        try:
            self._load_active_session(detection_id)
            shutil.rmtree(session_dir, ignore_errors=True)
        except Exception:
            lock_path.unlink(missing_ok=True)
            raise

    def cleanup_expired_sessions(self) -> None:
        if not self.session_root.exists():
            return
        now = self._utc_now()
        for session_dir in self.session_root.iterdir():
            if not session_dir.is_dir():
                continue
            lock_path = session_dir / ".processing"
            if lock_path.exists():
                if self._processing_lock_is_stale(lock_path):
                    lock_path.unlink(missing_ok=True)
                else:
                    continue
            manifest_path = session_dir / "manifest.json"
            try:
                manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
                expires_at = datetime.fromisoformat(str(manifest["expires_at"]))
                if expires_at.tzinfo is None:
                    expires_at = expires_at.replace(tzinfo=UTC)
            except (OSError, ValueError, KeyError, json.JSONDecodeError):
                shutil.rmtree(session_dir, ignore_errors=True)
                continue
            if expires_at <= now:
                shutil.rmtree(session_dir, ignore_errors=True)

    @staticmethod
    def _candidate_rules(preferred_module_id: str) -> tuple[ModuleRule, ...]:
        normalized = str(preferred_module_id or "").strip()
        if not normalized:
            return MODULE_RULES
        rule = get_module_rule(normalized)
        if rule is None:
            raise ValueError("不支持所选 Excel 业务模块")
        return (rule,)

    def _load_active_session(self, detection_id: str) -> tuple[Path, dict[str, Any]]:
        session_dir = self._session_dir(detection_id)
        manifest_path = session_dir / "manifest.json"
        if not manifest_path.is_file():
            raise DetectionNotFoundError("识别会话不存在")
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            expires_at = datetime.fromisoformat(str(manifest["expires_at"]))
            if expires_at.tzinfo is None:
                expires_at = expires_at.replace(tzinfo=UTC)
        except (OSError, ValueError, KeyError, json.JSONDecodeError) as exc:
            raise DetectionNotFoundError("识别会话数据无效") from exc
        if expires_at <= self._utc_now():
            shutil.rmtree(session_dir, ignore_errors=True)
            raise DetectionExpiredError("识别会话已过期，请重新上传文件")
        return session_dir, manifest

    def _acquire_processing_lock(self, detection_id: str) -> tuple[Path, Path]:
        session_dir = self._session_dir(detection_id)
        lock_path = session_dir / ".processing"
        try:
            with lock_path.open("x", encoding="utf-8") as lock_file:
                lock_file.write(self._utc_now().isoformat())
            return session_dir, lock_path
        except FileNotFoundError as exc:
            raise DetectionNotFoundError("识别会话不存在") from exc
        except FileExistsError as exc:
            if self._processing_lock_is_stale(lock_path):
                lock_path.unlink(missing_ok=True)
                try:
                    with lock_path.open("x", encoding="utf-8") as lock_file:
                        lock_file.write(self._utc_now().isoformat())
                    return session_dir, lock_path
                except FileExistsError as retry_exc:
                    raise DetectionBusyError("识别会话正在处理，请勿重复提交") from retry_exc
            raise DetectionBusyError("识别会话正在处理，请勿重复提交") from exc

    def _processing_lock_is_stale(self, lock_path: Path) -> bool:
        try:
            created_at = datetime.fromisoformat(lock_path.read_text(encoding="utf-8").strip())
            if created_at.tzinfo is None:
                created_at = created_at.replace(tzinfo=UTC)
        except (OSError, ValueError):
            try:
                created_at = datetime.fromtimestamp(lock_path.stat().st_mtime, tz=UTC)
            except OSError:
                return False
        return (
            created_at + timedelta(seconds=self.processing_lock_timeout_seconds)
            <= self._utc_now()
        )

    def _session_dir(self, detection_id: str) -> Path:
        normalized = str(detection_id or "").strip().lower()
        if not DETECTION_ID_PATTERN.fullmatch(normalized):
            raise DetectionNotFoundError("识别会话不存在")
        return self.session_root / normalized

    def _validate_dispatch_inputs(
        self,
        session_dir: Path,
        manifest: dict[str, Any],
        rule: ModuleRule,
        role_assignments: Sequence[dict[str, Any]],
    ) -> tuple[dict[str, list[Path]], dict[str, dict[str, Any]]]:
        manifest_files = {
            str(item["file_id"]): item
            for item in manifest.get("files") or []
            if isinstance(item, dict) and item.get("file_id")
        }
        rules_by_id = {role.role_id: role for role in rule.roles}
        files_by_role: dict[str, list[Path]] = {
            role.role_id: [] for role in rule.roles
        }
        metadata_by_stored_name: dict[str, dict[str, Any]] = {}
        assigned_file_ids: set[str] = set()
        seen_roles: set[str] = set()
        for assignment in role_assignments:
            role_id = str(assignment.get("role_id") or "").strip()
            if role_id not in rules_by_id:
                raise ValueError(f"未知文件角色：{role_id or '-'}")
            if role_id in seen_roles:
                raise ValueError(f"文件角色重复提交：{role_id}")
            seen_roles.add(role_id)
            file_ids = assignment.get("file_ids") or []
            if not isinstance(file_ids, list):
                raise ValueError(f"文件角色 {role_id} 的文件列表无效")
            for raw_file_id in file_ids:
                file_id = str(raw_file_id or "").strip()
                if file_id in assigned_file_ids:
                    raise ValueError("同一个文件不能分配给多个角色")
                metadata = manifest_files.get(file_id)
                if metadata is None or metadata.get("status") != "valid":
                    raise ValueError("文件不存在、已损坏或不属于当前识别会话")
                stored_filename = str(metadata.get("stored_filename") or "")
                if Path(stored_filename).name != stored_filename:
                    raise ValueError("识别会话文件路径无效")
                path = session_dir / stored_filename
                if not path.is_file():
                    raise ValueError("识别会话文件已丢失，请重新上传")
                files_by_role[role_id].append(path)
                metadata_by_stored_name[stored_filename] = metadata
                assigned_file_ids.add(file_id)

        for role in rule.roles:
            count = len(files_by_role[role.role_id])
            if role.required and count < role.min_count:
                raise ValueError(f"缺少必需文件角色：{role.role_id}")
            if count > role.max_count:
                raise ValueError(f"文件角色 {role.role_id} 最多允许 {role.max_count} 个文件")
            if not role.multiple and count > 1:
                raise ValueError(f"文件角色 {role.role_id} 只允许一个文件")
        return files_by_role, metadata_by_stored_name

    @staticmethod
    def _validate_parameters(
        rule: ModuleRule,
        parameters: dict[str, str],
    ) -> dict[str, str]:
        rules_by_id = {parameter.parameter_id: parameter for parameter in rule.parameters}
        unknown = sorted(set(parameters) - set(rules_by_id))
        if unknown:
            raise ValueError(f"未知处理参数：{', '.join(unknown)}")
        clean: dict[str, str] = {}
        for parameter in rule.parameters:
            value = str(parameters.get(parameter.parameter_id) or parameter.default_value).strip()
            if parameter.required and not value:
                raise ValueError(f"请填写参数：{parameter.label}")
            if parameter.parameter_type == "date" and value:
                try:
                    datetime.strptime(value, "%Y-%m-%d")
                except ValueError as exc:
                    raise ValueError(f"参数 {parameter.label} 必须使用 YYYY-MM-DD") from exc
            allowed_values = {option[0] for option in parameter.options}
            if allowed_values and value not in allowed_values:
                raise ValueError(f"参数 {parameter.label} 选项无效")
            clean[parameter.parameter_id] = value
        if clean.get("date_from") and clean.get("date_to"):
            if clean["date_from"] > clean["date_to"]:
                raise ValueError("开始日期不能晚于结束日期")
        return clean

    def _copy_upload(self, upload: DetectionUpload, target_path: Path) -> int:
        size = 0
        with target_path.open("wb") as target:
            while chunk := upload.file.read(COPY_CHUNK_SIZE):
                size += len(chunk)
                if size > self.max_file_bytes:
                    raise ValueError("单个 Excel 文件超过 100 MiB 限制")
                target.write(chunk)
        return size

    def _copy_dispatch_output(self, output_source: Path, request_id: str) -> str:
        output_filename = validate_upload_filename(
            output_source.name,
            ALLOWED_EXTENSIONS,
            "Excel 结果文件",
        )
        source_suffix = Path(output_filename).suffix.lower()
        output_stem = Path(output_filename).stem
        unique_token = request_id
        while True:
            unique_filename = f"{output_stem}_{unique_token}{source_suffix}"
            target_path = self.output_dir / unique_filename
            try:
                with output_source.open("rb") as source_file, target_path.open("xb") as target_file:
                    shutil.copyfileobj(source_file, target_file, COPY_CHUNK_SIZE)
                return unique_filename
            except FileExistsError:
                unique_token = f"{request_id}_{uuid4().hex}"
            except Exception:
                target_path.unlink(missing_ok=True)
                raise

    @staticmethod
    def _replace_output_reference(
        value: str,
        output_source: Path,
        output_filename: str,
    ) -> str:
        sanitized = sanitize_output_reference(
            value,
            str(output_source),
            output_filename,
        )
        return sanitized.replace(output_source.name, output_filename)

    def _detect_module(
        self,
        rule: ModuleRule,
        files: Sequence[SessionFile],
    ) -> dict[str, Any]:
        matches_by_role: dict[str, list[RoleMatch]] = {role.role_id: [] for role in rule.roles}
        ambiguous_file_ids: list[str] = []
        for item in files:
            if item.fingerprint is None:
                continue
            scored_roles = sorted(
                (
                    (
                        role,
                        RoleMatch(
                            file_id=item.file_id,
                            score=score,
                            reasons=tuple(reasons),
                        ),
                    )
                    for role in rule.roles
                    for score, reasons in [self._score_role(item, role)]
                ),
                key=lambda item_score: item_score[1].score,
                reverse=True,
            )
            if not scored_roles or scored_roles[0][1].score < 70:
                continue
            if (
                len(scored_roles) > 1
                and scored_roles[0][1].score - scored_roles[1][1].score < 15
            ):
                ambiguous_file_ids.append(item.file_id)
                continue
            winning_role, winning_match = scored_roles[0]
            matches_by_role[winning_role.role_id].append(winning_match)

        roles_payload: list[dict[str, Any]] = []
        required_scores: list[int] = []
        missing_required = False
        reasons: list[str] = []
        for role in rule.roles:
            matches = sorted(
                matches_by_role[role.role_id],
                key=lambda match: match.score,
                reverse=True,
            )
            if not role.multiple:
                matches = matches[:1]
            else:
                matches = matches[: role.max_count]
            missing = role.required and len(matches) < role.min_count
            missing_required = missing_required or missing
            if role.required and matches:
                required_scores.append(matches[0].score)
            for match in matches:
                reasons.extend(match.reasons)
            roles_payload.append(
                {
                    "role_id": role.role_id,
                    "label": role.label,
                    "required": role.required,
                    "multiple": role.multiple,
                    "min_count": role.min_count,
                    "max_count": role.max_count,
                    "assigned_file_ids": [match.file_id for match in matches],
                    "missing": missing,
                },
            )

        confidence = round(sum(required_scores) / len(required_scores)) if required_scores else 0
        if missing_required:
            confidence = min(confidence, 59)
        if ambiguous_file_ids:
            status = "ambiguous"
            reasons.append("文件角色存在歧义")
        else:
            status = "incomplete" if missing_required else "ready"
        return {
            "module_id": rule.module_id,
            "module_name": rule.module_name,
            "confidence": confidence,
            "confidence_level": self._confidence_level(confidence),
            "status": status,
            "reasons": list(dict.fromkeys(reasons)),
            "roles": roles_payload,
            "parameter_schema": [
                {
                    "id": parameter.parameter_id,
                    "label": parameter.label,
                    "type": parameter.parameter_type,
                    "required": parameter.required,
                    "default_value": parameter.default_value,
                    "options": [
                        {"value": value, "label": label}
                        for value, label in parameter.options
                    ],
                }
                for parameter in rule.parameters
            ],
        }

    @staticmethod
    def _score_role(item: SessionFile, role: RoleRule) -> tuple[int, list[str]]:
        fingerprint = item.fingerprint
        if fingerprint is None:
            return 0, []
        matched_groups = sum(
            1
            for aliases in role.required_headers
            if any(normalize_excel_text(alias) in fingerprint.headers for alias in aliases)
        )
        coverage = matched_groups / len(role.required_headers) if role.required_headers else 0
        header_score = round(coverage * 70)
        normalized_sheets = {normalize_excel_text(name) for name in fingerprint.sheet_names}
        sheet_score = 20 if role.sheet_names and any(
            normalize_excel_text(name) in normalized_sheets for name in role.sheet_names
        ) else 0
        filename = normalize_excel_text(Path(item.filename).stem)
        filename_score = 10 if role.filename_tokens and any(
            normalize_excel_text(token) in filename for token in role.filename_tokens
        ) else 0
        reasons: list[str] = []
        if coverage == 1:
            reasons.append(f"识别到 {role.label} 必需表头")
        if sheet_score:
            reasons.append(f"识别到 {role.label} Sheet")
        if filename_score:
            reasons.append(f"文件名符合 {role.label} 特征")
        return header_score + sheet_score + filename_score, reasons

    @staticmethod
    def _confidence_level(confidence: int) -> str:
        if confidence >= 85:
            return "high"
        if confidence >= 60:
            return "medium"
        return "low"

    @staticmethod
    def _public_file(item: SessionFile) -> dict[str, Any]:
        return {
            "file_id": item.file_id,
            "filename": item.filename,
            "size": item.size,
            "extension": item.extension,
            "status": item.status,
            "warnings": list(item.warnings),
        }

    @staticmethod
    def _manifest_file(item: SessionFile) -> dict[str, Any]:
        return {
            "file_id": item.file_id,
            "filename": item.filename,
            "stored_filename": item.stored_filename,
            "size": item.size,
            "extension": item.extension,
            "status": item.status,
            "warnings": list(item.warnings),
        }

    @staticmethod
    def _write_manifest(session_dir: Path, manifest: dict[str, Any]) -> None:
        manifest_path = session_dir / "manifest.json"
        temporary_path = session_dir / "manifest.json.tmp"
        temporary_path.write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        os.replace(temporary_path, manifest_path)

    def _utc_now(self) -> datetime:
        value = self.clock()
        return value if value.tzinfo is not None else value.replace(tzinfo=UTC)

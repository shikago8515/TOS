"""Execute a cloud-prepared diagnosis with the configured local LuenThai Agent.

The cloud side only supplies evidence and a diagnosis.  This module is the
explicit ownership boundary: it starts a separate LuenThai Agent process in an
allowlisted workspace, lets that Agent edit and verify the local checkout, and
returns only bounded summaries plus relative source references.
"""

from __future__ import annotations

import hashlib
import json
import os
import queue
import re
import subprocess
import sys
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

from .contracts import AnalysisOutcome, ConnectionConfig, SourceReference, WorkspaceConfig
from .job_contract import failure_evidence, job_scope
from .source_guard import SourceWorkspaceGuard


Progress = Callable[[dict[str, Any]], None]
_EVENT_PREFIX = "__LUENTHAI_EVENT__"
_RESULT_PREFIX = "__LUENTHAI_RESULT__"
_WINDOWS_PATH = re.compile(r"(?i)(?:\b[a-z]:[\\/]|file://|\\\\[^\\\s]+[\\/])\S*")
_POSIX_PATH = re.compile(r"(?<![:/A-Za-z0-9])/(?:[A-Za-z0-9._-]+/)+[A-Za-z0-9._-]+")
_CODE_BLOCK = re.compile(r"```.*?```", re.DOTALL)
_SECRET = re.compile(
    r"(?i)(?:\bBearer\s+[A-Za-z0-9._~+/=-]{8,}|"
    r"(?:token|password|secret|api[_-]?key)\s*[=:]\s*[^\s,;]+)"
)


@dataclass(frozen=True)
class _FileSnapshot:
    digest: str
    line_count: int


def _cloud_text(value: Any, limit: int = 8_000) -> str:
    text = str(value or "")
    text = _CODE_BLOCK.sub("[代码块已留在本机]", text)
    text = _WINDOWS_PATH.sub("[本机路径]", text)
    text = _POSIX_PATH.sub("[本机路径]", text)
    text = _SECRET.sub("[敏感信息已隐藏]", text)
    return "\n".join(text.splitlines()[:50])[:limit].strip()


def _workspace_matches(
    module: str, workspaces: tuple[WorkspaceConfig, ...]
) -> tuple[WorkspaceConfig, ...]:
    key = module.casefold().strip()
    return tuple(
        workspace
        for workspace in workspaces
        if key
        and key
        in {
            item.casefold().strip()
            for item in workspace.modules
            if item.strip() and item.strip() != "*"
        }
    )


def _approved_write_targets(
    job: dict[str, Any], workspaces: tuple[WorkspaceConfig, ...]
) -> tuple[tuple[str, str], ...]:
    """Resolve the exact files approved in the completed read-only review."""

    review = job.get("reviewResult")
    if not isinstance(review, dict) or str(review.get("resultMode") or "review") != "review":
        raise PermissionError("approved execution is missing its read-only review result")
    workspace_by_alias = {
        item.alias: SourceWorkspaceGuard(item)
        for item in workspaces
    }
    targets: list[tuple[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for raw in list(review.get("sourceRefs") or [])[:32]:
        if not isinstance(raw, dict):
            continue
        alias = str(raw.get("repoAlias") or "").strip()
        relative_path = str(raw.get("relativePath") or "").strip()
        guard = workspace_by_alias.get(alias)
        if guard is None or not relative_path:
            continue
        # An approval cannot silently authorize a new, out-of-workspace, or
        # post-review modified file.  Recompute the exact reviewed line-range
        # hash immediately before exposing any write tool to the local Agent.
        try:
            start_line = int(raw.get("startLine") or 0)
            end_line = int(raw.get("endLine") or 0)
            expected_hash = str(raw.get("contentHash") or "").lower()
            if expected_hash.startswith("sha256:"):
                expected_hash = expected_hash[7:]
            if (
                start_line < 1
                or end_line < start_line
                or not re.fullmatch(r"[a-f0-9]{64}", expected_hash)
            ):
                raise ValueError("invalid reviewed source reference")
            _text, current_reference = guard.read(
                relative_path, start_line, end_line
            )
        except (OSError, TypeError, ValueError) as exc:
            raise PermissionError(
                "approved source reference is no longer valid; run a new read-only review"
            ) from exc
        if current_reference.content_hash != expected_hash:
            raise PermissionError(
                "reviewed source changed after analysis; run a new read-only review before approval"
            )
        resolved = guard.resolve_file(relative_path)
        target = (alias, guard.relative(resolved))
        if target not in seen:
            seen.add(target)
            targets.append(target)
    if not targets:
        raise PermissionError(
            "the read-only review did not identify any source file for modification"
        )
    return tuple(targets)


def _snapshot(workspaces: tuple[WorkspaceConfig, ...]) -> dict[tuple[str, str], _FileSnapshot]:
    output: dict[tuple[str, str], _FileSnapshot] = {}
    for workspace in workspaces:
        guard = SourceWorkspaceGuard(workspace)
        for path in guard.iter_files():
            try:
                text = path.read_text(encoding="utf-8", errors="replace")
            except OSError:
                continue
            lines = text.splitlines()
            output[(workspace.alias, guard.relative(path))] = _FileSnapshot(
                hashlib.sha256("\n".join(lines).encode("utf-8", errors="replace")).hexdigest(),
                max(1, len(lines)),
            )
    return output


def _changed_references(
    before: dict[tuple[str, str], _FileSnapshot],
    after: dict[tuple[str, str], _FileSnapshot],
) -> list[SourceReference]:
    deleted = sorted(set(before) - set(after))
    if deleted:
        raise RuntimeError("LuenThai Agent 删除了源码文件，已停止自动交接，请人工检查本机工作区。")
    references: list[SourceReference] = []
    for key in sorted(after):
        if before.get(key) == after[key]:
            continue
        alias, relative_path = key
        item = after[key]
        references.append(
            SourceReference(
                alias,
                relative_path,
                1,
                item.line_count,
                content_hash=item.digest,
            )
        )
        if len(references) >= 128:
            break
    return references


def _safe_job(job: dict[str, Any]) -> dict[str, Any]:
    local_evidence = []
    for raw in list(job.get("localEvidence") or [])[:129]:
        if not isinstance(raw, dict):
            continue
        content_type = str(raw.get("contentType") or "").casefold()
        file_name = str(raw.get("fileName") or "")
        if content_type == "application/pdf" or file_name.casefold().endswith(".pdf"):
            continue
        local_evidence.append(
            {
                key: raw.get(key)
                for key in (
                    "fileId",
                    "fileName",
                    "role",
                    "contentType",
                    "size",
                    "sha256",
                    "parser",
                    "status",
                    "error",
                    "text",
                    "localPath",
                )
                if raw.get(key) not in (None, "")
            }
        )
    review = job.get("reviewResult") if isinstance(job.get("reviewResult"), dict) else {}
    approved_refs = []
    for raw in list(review.get("sourceRefs") or [])[:32]:
        if not isinstance(raw, dict):
            continue
        approved_refs.append(
            {
                key: raw.get(key)
                for key in ("repoAlias", "relativePath", "startLine", "endLine", "symbol")
                if raw.get(key) not in (None, "")
            }
        )
    return {
        "sourceSystem": job.get("sourceSystem"),
        "environment": job.get("environment") or job.get("environmentName"),
        "module": job.get("module") or job.get("moduleName"),
        "scope": job.get("scope")
        or {"kind": job.get("scopeKind"), "id": job.get("scopeId")},
        "subjectRef": job.get("subjectRef") or {},
        "cloudAnalysis": job.get("cloudAnalysis") or {},
        "failureEvidence": failure_evidence(job),
        "localEvidence": local_evidence,
        "approvedReview": {
            "summary": review.get("summary"),
            "proposal": review.get("proposal") if isinstance(review.get("proposal"), dict) else {},
            "approvedSourceFiles": approved_refs,
        },
    }


class LuenThaiSourceExecutor:
    """Run one full local LuenThai coding session and return an audit DTO."""

    def __init__(self, *, timeout_seconds: int = 1_800):
        self.timeout_seconds = max(60, min(int(timeout_seconds), 7_200))

    def analyze(
        self,
        connection: ConnectionConfig,
        job: dict[str, Any],
        session_id: str,
        progress: Progress | None = None,
    ) -> AnalysisOutcome:
        notify = progress or (lambda _event: None)
        module = str(job.get("module") or job.get("moduleName") or "").strip()
        scope = job_scope(job)
        if (
            str(job.get("sourceSystem") or "") != connection.source_system
            or str(job.get("environment") or job.get("environmentName") or "")
            != connection.environment
            or scope.kind != connection.scope_kind
            or scope.id != connection.scope_id
        ):
            raise PermissionError("investigation job is outside this connection binding")
        workspaces = _workspace_matches(module, connection.workspaces)
        if not workspaces:
            raise ValueError("no local source workspace is configured for this module")
        for workspace in workspaces:
            SourceWorkspaceGuard(workspace)
        approved_targets = _approved_write_targets(job, workspaces)

        notify(
            {
                "phase": "agent.prepare",
                "title": "已校验 LuenThai 本机源码工作区",
                "tool": "agent.run",
                "status": "completed",
            }
        )
        before = _snapshot(workspaces)
        request = {
            "sessionId": session_id,
            # Paths remain between the parent and the local worker. worker_entry
            # sends only ``job`` to the model, never this local authorization.
            "workspaces": [
                {
                    "alias": item.alias,
                    "localPath": str(SourceWorkspaceGuard(item).root),
                    "modules": list(item.modules),
                }
                for item in workspaces
            ],
            "approvedWriteTargets": [
                {"workspaceAlias": alias, "relativePath": relative_path}
                for alias, relative_path in approved_targets
            ],
            "job": _safe_job(job),
        }
        result = self._run_worker(workspaces, request, notify)
        after = _snapshot(workspaces)
        source_refs = _changed_references(before, after)
        changed = bool(source_refs)
        verification_passed = result.get("verificationPassed") is True
        summary = _cloud_text(result.get("summary"), 16_000) or (
            "LuenThai Agent 已完成本机修复与验证。"
            if changed
            else "LuenThai Agent 已检查本机源码，本次无需修改。"
        )
        change_summary = _cloud_text(result.get("changeSummary")) or (
            f"本机共修改 {len(source_refs)} 个源码文件。"
            if changed
            else "本机源码与云端结论核对后，无需产生修改。"
        )
        verification_summary = _cloud_text(result.get("verificationSummary")) or (
            "本机验证通过。" if verification_passed else "未取得可审计的本机验证成功记录。"
        )
        confidence = result.get("confidence")
        try:
            confidence_value = max(0.0, min(1.0, float(confidence)))
        except (TypeError, ValueError):
            confidence_value = 0.75 if changed else 0.6
        return AnalysisOutcome(
            summary=summary,
            confidence=confidence_value,
            proposal={
                "title": "LuenThai 本机执行结果",
                "rationale": change_summary,
                "steps": [verification_summary],
            },
            source_refs=source_refs,
            mode="luenthai-agent",
            result_mode="execution",
            executed_by_local_agent=True,
            execution_status="changed" if changed else "no_change",
            change_summary=change_summary,
            verification_summary=verification_summary,
            verification_passed=verification_passed,
        )

    def _run_worker(
        self,
        workspaces: tuple[WorkspaceConfig, ...],
        request: dict[str, Any],
        notify: Progress,
    ) -> dict[str, Any]:
        worker = Path(__file__).with_name("worker_entry.py")
        roots = [str(SourceWorkspaceGuard(item).root) for item in workspaces]
        environment = os.environ.copy()
        environment.update(
            {
                "PYTHONUNBUFFERED": "1",
                "TERMINAL_CWD": roots[0],
                "LUENTHAI_SOURCE_DIAGNOSTICS": "1",
            }
        )
        process = subprocess.Popen(
            [sys.executable, str(worker)],
            cwd=roots[0],
            env=environment,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
        )
        assert process.stdin is not None
        process.stdin.write(json.dumps(request, ensure_ascii=False))
        process.stdin.close()

        messages: queue.Queue[tuple[str, str | None]] = queue.Queue()

        def drain(name: str, stream: Any) -> None:
            try:
                for line in stream:
                    messages.put((name, line.rstrip("\r\n")))
            finally:
                messages.put((name, None))

        assert process.stdout is not None and process.stderr is not None
        threads = [
            threading.Thread(target=drain, args=("stdout", process.stdout), daemon=True),
            threading.Thread(target=drain, args=("stderr", process.stderr), daemon=True),
        ]
        for thread in threads:
            thread.start()

        notify(
            {
                "phase": "agent.run",
                "title": "LuenThai Agent 已接管源码修复任务",
                "tool": "agent.run",
                "status": "started",
            }
        )
        started = time.monotonic()
        last_heartbeat = started
        closed_streams: set[str] = set()
        result: dict[str, Any] = {}
        errors: list[str] = []
        while len(closed_streams) < 2 or process.poll() is None:
            if time.monotonic() - started > self.timeout_seconds:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                raise TimeoutError("LuenThai Agent 本机修复任务执行超时。")
            try:
                stream_name, line = messages.get(timeout=1)
            except queue.Empty:
                line = ""
                stream_name = ""
            if line is None:
                closed_streams.add(stream_name)
            elif stream_name == "stdout" and line.startswith(_EVENT_PREFIX):
                try:
                    event = json.loads(line[len(_EVENT_PREFIX) :])
                except ValueError:
                    event = {}
                if isinstance(event, dict):
                    notify(event)
            elif stream_name == "stdout" and line.startswith(_RESULT_PREFIX):
                try:
                    parsed = json.loads(line[len(_RESULT_PREFIX) :])
                except ValueError:
                    parsed = {}
                if isinstance(parsed, dict):
                    result = parsed
            elif stream_name == "stderr" and line:
                errors.append(line[-1_000:])
                errors = errors[-20:]
            now = time.monotonic()
            if now - last_heartbeat >= 15:
                notify(
                    {
                        "phase": "agent.run",
                        "title": "LuenThai Agent 正在修改并验证本机源码",
                        "tool": "agent.run",
                        "status": "running",
                    }
                )
                last_heartbeat = now

        exit_code = process.wait(timeout=5)
        if exit_code != 0 or not result:
            detail = _cloud_text("\n".join(errors[-5:]), 1_000)
            raise RuntimeError(
                "LuenThai Agent 本机执行失败。" + (f" {detail}" if detail else "")
            )
        notify(
            {
                "phase": "agent.run",
                "title": "LuenThai Agent 已完成源码修改与验证",
                "tool": "agent.run",
                "status": "completed",
            }
        )
        return result

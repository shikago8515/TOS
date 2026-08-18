"""Strict read-only source workspace boundary."""

from __future__ import annotations

import hashlib
import os
import re
from pathlib import Path
from typing import Iterable

from .contracts import SourceReference, WorkspaceConfig


ALLOWED_SUFFIXES = {
    ".c", ".cc", ".cpp", ".cs", ".css", ".go", ".h", ".hpp", ".html",
    ".java", ".js", ".json", ".jsx", ".kt", ".kts", ".md", ".mjs",
    ".php", ".properties", ".py", ".rs", ".scss", ".sql", ".svelte",
    ".toml", ".ts", ".tsx", ".vue", ".xml", ".yaml", ".yml",
}
EXCLUDED_DIRS = {
    ".git", ".hg", ".svn", ".idea", ".vscode", "__pycache__", "build",
    "coverage", "dist", "node_modules", "target", "vendor", ".venv", "venv",
}
TRANSIENT_DIRS = {
    "backups", "deploy", "outputs", "release", "release-artifacts", "tmp",
}
SECRET_NAMES = {
    ".env", ".env.local", ".env.production", "credentials.json", "secrets.json",
    "id_rsa", "id_ed25519", "known_hosts", "npmrc", ".npmrc", ".pypirc",
}
SECRET_PARTS = ("secret", "credential", "private_key", "service-account", "service_account")
SECRET_DIRS = {".aws", ".ssh", "credentials", "secrets", "private", "certs", "certificates"}
SECRET_LITERAL = re.compile(
    r"(?i)\b(?:api[_-]?key|access[_-]?token|client[_-]?secret|password|passwd|secret)\b"
    r"\s*[:=]\s*['\"][^'\"$<{]{8,}['\"]"
)
MAX_FILE_BYTES = 2 * 1024 * 1024
MAX_READ_LINES = 2_000
MAX_READ_CHARS = 500_000
MAX_SEARCH_FILES = 8_000
MAX_SEARCH_RESULTS = 120


class SourceAccessError(ValueError):
    pass


def _is_excluded_directory(name: str) -> bool:
    """Exclude generated/private trees before they consume the search budget."""

    lower = str(name or "").casefold()
    return (
        not lower
        or lower in EXCLUDED_DIRS
        or lower in SECRET_DIRS
        or lower in TRANSIENT_DIRS
        or lower.startswith(".")
        or lower.startswith("tmp-")
        or lower.startswith("backup-")
        or lower.startswith("release-")
    )


def _directory_priority(name: str) -> tuple[int, str]:
    """Visit active application source before documentation and integrations."""

    ordered = {
        "tms-frontend": 0,
        "tms-backend": 1,
        "run-observer": 2,
        "tms-electron-app": 3,
        "tms-identity-service": 4,
        "integrations": 5,
        "scripts": 6,
        "docs": 7,
    }
    lower = str(name or "").casefold()
    return ordered.get(lower, 20), lower


def _is_secret(path: Path) -> bool:
    lower = path.name.lower()
    return (
        lower in SECRET_NAMES
        or lower.startswith(".env.")
        or lower.endswith((".pem", ".key", ".p12", ".pfx", ".keystore", ".jks"))
        or any(part in lower for part in SECRET_PARTS)
    )


class SourceWorkspaceGuard:
    def __init__(self, workspace: WorkspaceConfig):
        self.alias = workspace.alias
        configured = Path(workspace.local_path).expanduser()
        if configured.is_symlink():
            raise SourceAccessError("workspace root cannot be a symbolic link")
        self.root = configured.resolve(strict=True)
        if not self.root.is_dir():
            raise SourceAccessError(f"workspace {workspace.alias!r} is not a directory")

    def resolve_file(self, relative_path: str) -> Path:
        candidate = Path(str(relative_path or ""))
        if not relative_path or candidate.is_absolute() or ".." in candidate.parts:
            raise SourceAccessError("only a relative path inside the selected workspace is allowed")
        unresolved = self.root
        for part in candidate.parts:
            unresolved = unresolved / part
            if unresolved.is_symlink():
                raise SourceAccessError("symbolic links are not readable by source diagnostics")
        try:
            resolved = (self.root / candidate).resolve(strict=True)
            relative = resolved.relative_to(self.root)
        except (OSError, RuntimeError, ValueError) as exc:
            raise SourceAccessError("path escapes the selected workspace or does not exist") from exc
        if (
            not resolved.is_file()
            or resolved.suffix.lower() not in ALLOWED_SUFFIXES
            or _is_secret(resolved)
            or any(_is_excluded_directory(part) for part in relative.parts[:-1])
        ):
            raise SourceAccessError("file type is not readable by source diagnostics")
        if resolved.stat().st_size > MAX_FILE_BYTES:
            raise SourceAccessError("file exceeds the 2 MiB diagnostic read limit")
        return resolved

    def relative(self, path: Path) -> str:
        return path.relative_to(self.root).as_posix()

    def iter_files(self) -> Iterable[Path]:
        seen = 0
        for current, dirs, files in os.walk(self.root, followlinks=False):
            dirs[:] = sorted([
                name for name in dirs
                if not _is_excluded_directory(name)
                and not (Path(current) / name).is_symlink()
            ], key=_directory_priority)
            for name in sorted(files, key=str.casefold):
                if seen >= MAX_SEARCH_FILES:
                    return
                path = Path(current) / name
                if path.is_symlink() or path.suffix.lower() not in ALLOWED_SUFFIXES or _is_secret(path):
                    continue
                try:
                    if path.stat().st_size > MAX_FILE_BYTES:
                        continue
                    path.resolve(strict=True).relative_to(self.root)
                except (OSError, RuntimeError, ValueError):
                    continue
                seen += 1
                yield path

    @staticmethod
    def _text(path: Path) -> str:
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
        except OSError as exc:
            raise SourceAccessError("source file could not be read") from exc
        if "-----BEGIN " in text and "PRIVATE KEY-----" in text:
            raise SourceAccessError("file appears to contain private key material")
        if SECRET_LITERAL.search(text):
            raise SourceAccessError("file appears to contain an embedded credential")
        return text

    def read(self, relative_path: str, start_line: int = 1, end_line: int = 300) -> tuple[str, SourceReference]:
        path = self.resolve_file(relative_path)
        start = max(1, int(start_line or 1))
        requested_end = max(start, int(end_line or start))
        end = min(requested_end, start + MAX_READ_LINES - 1)
        lines = self._text(path).splitlines()
        if lines:
            start = min(start, len(lines))
            end = max(start, min(end, len(lines)))
            selected = lines[start - 1:end]
        else:
            start = end = 1
            selected = []
        numbered = "\n".join(f"{line_no}: {line}" for line_no, line in enumerate(selected, start=start))
        if len(numbered) > MAX_READ_CHARS:
            numbered = numbered[:MAX_READ_CHARS] + "\n[truncated at 500000 characters]"
        digest = hashlib.sha256("\n".join(selected).encode("utf-8", errors="replace")).hexdigest()
        return numbered, SourceReference(self.alias, self.relative(path), start, end, content_hash=digest)

    def search(self, query: str, glob: str = "", limit: int = 40) -> list[dict]:
        term = str(query or "").strip()
        if not term or len(term) > 240:
            raise SourceAccessError("search query must contain 1-240 characters")
        cap = min(max(1, int(limit or 40)), MAX_SEARCH_RESULTS)
        lowered = term.casefold()
        output: list[dict] = []
        for path in self.iter_files():
            rel = self.relative(path)
            if glob and not Path(rel).match(glob):
                continue
            try:
                lines = self._text(path).splitlines()
            except SourceAccessError:
                # A repository may contain a checked-in credential despite
                # its filename looking ordinary. Skip that entire file and
                # continue the bounded search without exposing its content.
                continue
            for line_no, line in enumerate(lines, start=1):
                if lowered not in line.casefold():
                    continue
                output.append({"relativePath": rel, "line": line_no, "preview": line.strip()[:500]})
                if len(output) >= cap:
                    return output
        return output

    def symbols(self, relative_path: str) -> list[dict]:
        path = self.resolve_file(relative_path)
        patterns = (
            re.compile(r"^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)"),
            re.compile(r"^\s*class\s+([A-Za-z_]\w*)"),
            re.compile(r"^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)"),
            re.compile(r"^\s*(?:public|private|protected|static|final|abstract|synchronized|native|\s)+\s*[\w<>,.?\[\]]+\s+([A-Za-z_]\w*)\s*\("),
        )
        output: list[dict] = []
        for line_no, line in enumerate(self._text(path).splitlines(), start=1):
            for pattern in patterns:
                match = pattern.search(line)
                if match:
                    output.append({"name": match.group(1), "line": line_no})
                    break
            if len(output) >= 500:
                break
        return output

#!/usr/bin/env python3
"""将停止的 tos-backend 容器数据安全复制到 TOS 数据目录。"""

from __future__ import annotations

import argparse
import ctypes
import errno
import hashlib
import json
import os
import re
import secrets
import shutil
import stat
import subprocess
import sys
import tempfile
import time
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Sequence


CONTAINER_NAME = "tos-backend"
DATA_CONTAINER_SOURCE = "tos-backend:/app/data/."
UPLOADS_CONTAINER_SOURCE = "tos-backend:/app/uploads/."
MIGRATION_ID_PATTERN = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}\Z")
APPROVED_TOS_ROOTS = frozenset(
    {
        Path("/home/obito_li/TOS"),
        Path("/home/tosadmin/TOS"),
    }
)
CLI_FAILURE_MESSAGE = "Migration action failed safely."
MANUAL_RECOVERY_ERROR = "Migration requires manual recovery."
CAPACITY_SNAPSHOT_ERROR = "Capacity snapshot is not trusted."
CAPACITY_STATE_ERROR = "Migration capacity state directory is not trusted."
CAPACITY_INSUFFICIENT_ERROR = "Current capacity is insufficient for backend data migration."
CAPACITY_SNAPSHOT_MAX_BYTES = 4096
PHASE_RECORD_MAX_BYTES = 4096
ATTEMPT_RECORD_MAX_BYTES = 16384
ATTEMPT_RECORD_KEYS = {
    "migration_id",
    "attempt_id",
    "container_id",
    "capacity_sha256",
    "phase",
    "staging",
    "verification",
    "merged",
    "topology",
}
ATTEMPT_ID_PATTERN = re.compile(r"[a-f0-9]{32}\Z")
WRITE_PROBE_NAME = ".tos-backend-migration-write-probe"
WINDOWS_DIRECTORY_REMOVAL_ATTEMPTS = 3
WINDOWS_DIRECTORY_REMOVAL_DELAY_SECONDS = 0.02
WRITE_PROBE_SCRIPT = """import os

directory_descriptor = None
file_descriptor = None
created = False
try:
    directory_descriptor = os.open(
        "/probe", os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    )
    file_descriptor = os.open(
        ".tos-backend-migration-write-probe",
        os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
        0o600,
        dir_fd=directory_descriptor,
    )
    created = True
    payload = b"TOS_BACKEND_MIGRATION_PROBE\\n"
    written = 0
    while written < len(payload):
        count = os.write(file_descriptor, payload[written:])
        if count <= 0:
            raise OSError
        written += count
    os.fsync(file_descriptor)
    os.close(file_descriptor)
    file_descriptor = None
    os.unlink(
        ".tos-backend-migration-write-probe", dir_fd=directory_descriptor
    )
    created = False
    os.fsync(directory_descriptor)
finally:
    if file_descriptor is not None:
        os.close(file_descriptor)
    if created and directory_descriptor is not None:
        try:
            os.unlink(
                ".tos-backend-migration-write-probe",
                dir_fd=directory_descriptor,
            )
            os.fsync(directory_descriptor)
        except OSError:
            pass
    if directory_descriptor is not None:
        os.close(directory_descriptor)
"""
PUBLISH_MANIFEST_MAX_BYTES = 8192
PUBLISH_MANIFEST_KEYS = {
    "migration_id",
    "attempt_id",
    "container_id",
    "image_id",
    "owner_uid",
    "owner_gid",
    "backend",
    "uploads",
}
ATTEMPT_PHASE_TOPOLOGIES = {
    "copying": {"none"},
    "staged": {"staging"},
    "verifying": {"staging"},
    "verified": {"staging_verification"},
    "merging": {"staging_verification"},
    "ready_to_publish": {"staging_verification"},
    "manual_recovery": {"staging_verification"},
    "final_uncommitted": {"both_final_uncommitted"},
    "published": {"published"},
    "publish_partial": {
        "staging",
        "backend_final_uploads_staging",
        "backend_staging_uploads_final",
        "both_final_uncommitted",
    },
}
PHASE_RECORD_KEYS = {
    "migration_id",
    "phase",
    "recorded_at",
    "container_id",
    "image_id",
    "result",
}
TASK_PHASE_RESULTS = {
    "verifying": "in_progress",
    "publish_partial": "partial",
    "published": "succeeded",
}
PHASE_RESULT_PAIRS = frozenset(
    {
        ("source_stopped", "succeeded"),
        ("verifying", "in_progress"),
        ("publish_partial", "partial"),
        ("published", "succeeded"),
    }
)
PHASE_TRANSITIONS = frozenset(
    {
        ("source_stopped", "verifying"),
        ("verifying", "publish_partial"),
        ("verifying", "published"),
    }
)
RENAME_NOREPLACE = 1
SOURCE_USAGE_SCRIPT = """import json
import os
import stat

open_descriptors = set()
owner_uid = os.geteuid()
owner_gid = os.getegid()

def close_descriptor(descriptor):
    if descriptor in open_descriptors:
        os.close(descriptor)
        open_descriptors.remove(descriptor)

try:
    stack = []
    root_flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    for root in ("/app/data", "/app/uploads"):
        root_descriptor = os.open(root, root_flags)
        open_descriptors.add(root_descriptor)
        root_stat = os.fstat(root_descriptor)
        if (root_stat.st_uid, root_stat.st_gid) != (owner_uid, owner_gid):
            raise RuntimeError
        stack.append(root_descriptor)
    total_bytes = 0
    file_count = 0
    while stack:
        directory_descriptor = stack.pop()
        try:
            with os.scandir(directory_descriptor) as entries:
                for entry in entries:
                    child_flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
                    child_descriptor = os.open(
                        entry.name, child_flags, dir_fd=directory_descriptor
                    )
                    open_descriptors.add(child_descriptor)
                    child_stat = os.fstat(child_descriptor)
                    if (child_stat.st_uid, child_stat.st_gid) != (owner_uid, owner_gid):
                        raise RuntimeError
                    if stat.S_ISDIR(child_stat.st_mode):
                        stack.append(child_descriptor)
                    elif stat.S_ISREG(child_stat.st_mode):
                        total_bytes += child_stat.st_size
                        file_count += 1
                        close_descriptor(child_descriptor)
                    else:
                        raise RuntimeError
        finally:
            close_descriptor(directory_descriptor)
except Exception:
    raise SystemExit(1)
finally:
    for descriptor in tuple(open_descriptors):
        try:
            close_descriptor(descriptor)
        except OSError:
            pass

print(json.dumps({
    "file_count": file_count,
    "owner_gid": owner_gid,
    "owner_uid": owner_uid,
    "total_bytes": total_bytes,
}, sort_keys=True))
"""


class MigrationBoundaryError(RuntimeError):
    """迁移目标、输入路径或待复制树不符合安全边界。"""


class MigrationStateError(RuntimeError):
    """容器状态或 Docker 命令不能满足迁移前置条件。"""


@dataclass(frozen=True)
class TreeDigest:
    file_count: int
    total_bytes: int
    sha256: str


@dataclass(frozen=True)
class MigrationInventory:
    container_running: bool
    free_bytes: int
    targets_ready: bool


@dataclass(frozen=True)
class SourceUsage:
    total_bytes: int
    file_count: int


@dataclass(frozen=True)
class CapacitySnapshot:
    migration_id: str
    container_id: str
    owner_uid: int
    owner_gid: int
    source_usage: SourceUsage
    required_bytes: int
    required_inodes: int


@dataclass(frozen=True)
class TreeEntryManifest:
    kind: str
    device: int
    inode: int
    size: int
    sha256: str | None


@dataclass(frozen=True)
class TreeManifest:
    root: TreeEntryManifest | None
    entries: dict[Path, TreeEntryManifest]


RunCommand = Callable[[Sequence[str]], subprocess.CompletedProcess[str]]
RenamePath = Callable[[Path, Path], None]


def required_free_bytes(usage: SourceUsage) -> int:
    margin = max(1024**3, (usage.total_bytes + 4) // 5)
    return usage.total_bytes * 2 + margin


def required_free_inodes(usage: SourceUsage) -> int:
    return usage.file_count * 2 + (usage.file_count + 4) // 5


def build_tree_digest(root: Path) -> TreeDigest:
    """为常规文件树建立独立于遍历顺序的摘要，拒绝符号链接。"""
    if root.is_symlink() or not root.is_dir():
        raise MigrationBoundaryError("Migration digest root must be a real directory.")

    digest = hashlib.sha256()
    file_count = 0
    total_bytes = 0
    entries = sorted(root.rglob("*"), key=lambda entry: entry.relative_to(root).as_posix())
    for entry in entries:
        if entry.is_symlink():
            raise MigrationBoundaryError("Migration data must not contain symbolic links.")
        relative_path = entry.relative_to(root).as_posix()
        if entry.is_dir():
            digest.update(f"directory\0{relative_path}\n".encode("utf-8"))
            continue
        if not entry.is_file():
            raise MigrationBoundaryError("Migration data must contain only regular files and directories.")

        file_digest = hashlib.sha256()
        with entry.open("rb") as source_file:
            for chunk in iter(lambda: source_file.read(1024 * 1024), b""):
                file_digest.update(chunk)

        size = entry.stat().st_size
        digest.update(
            f"file\0{relative_path}\0{size}\0{file_digest.hexdigest()}\n".encode("utf-8")
        )
        file_count += 1
        total_bytes += size

    return TreeDigest(file_count=file_count, total_bytes=total_bytes, sha256=digest.hexdigest())


def assert_safe_empty_target(root: Path, target: Path) -> None:
    """确保最终发布目录位于唯一允许的数据根目录且没有已有数据。"""
    resolved_root = _resolve_real_root(root)
    resolved_target_parent = target.parent.resolve(strict=True)
    if resolved_target_parent != resolved_root / "data" or target.is_symlink():
        raise MigrationBoundaryError("Migration target is outside the approved TOS data directory.")
    if target.exists():
        if not target.is_dir() or any(target.iterdir()):
            raise MigrationBoundaryError("Migration target must be an empty directory.")


def _validate_migration_id(migration_id: str) -> None:
    if not MIGRATION_ID_PATTERN.fullmatch(migration_id):
        raise MigrationBoundaryError("Migration ID may contain only letters, numbers, underscores, and hyphens.")


def _migration_directory(root: Path, migration_id: str, name: str) -> Path:
    _validate_migration_id(migration_id)
    resolved_root = _resolve_real_root(root)
    data_root = resolved_root / "data"
    if data_root.is_symlink() or not data_root.is_dir():
        raise MigrationBoundaryError("TOS data directory must be a real directory.")

    directory = resolved_root / "state" / "migrations" / migration_id / name
    for parent in (resolved_root / "state", resolved_root / "state" / "migrations", directory.parent):
        if parent.is_symlink() or (parent.exists() and not parent.is_dir()):
            raise MigrationBoundaryError("Migration state directory must not contain symbolic links.")
    return directory


def _resolve_real_root(root: Path) -> Path:
    if root.is_symlink():
        raise MigrationBoundaryError("TOS root must not be a symbolic link.")
    try:
        return root.resolve(strict=True)
    except OSError as error:
        raise MigrationBoundaryError("TOS root must be an existing real directory.") from error


def _prepare_empty_directory(directory: Path) -> None:
    if directory.is_symlink():
        raise MigrationBoundaryError("Migration staging directory must be empty and must not be a symbolic link.")
    if directory.exists():
        if not directory.is_dir() or any(directory.iterdir()):
            raise MigrationBoundaryError("Migration staging directory must be empty and must not be a symbolic link.")
        return
    directory.mkdir(parents=True)


def _run_docker_command(command: Sequence[str], run_command: RunCommand) -> subprocess.CompletedProcess[str]:
    result = run_command(command)
    if result.returncode != 0:
        raise MigrationStateError("Docker command failed while migrating backend data.")
    return result


def _assert_container_stopped(run_command: RunCommand) -> None:
    if _read_container_running(run_command):
        raise MigrationStateError("tos-backend must be stopped before copying data.")


def _read_container_running(run_command: RunCommand) -> bool:
    command = ["docker", "inspect", "--format", "{{.State.Running}}", CONTAINER_NAME]
    result = _run_docker_command(command, run_command)
    state = result.stdout.strip()
    if state == "true":
        return True
    if state == "false":
        return False
    raise MigrationStateError("Docker inspect returned an invalid tos-backend running state.")


def _read_container_id(run_command: RunCommand) -> str:
    command = ["docker", "inspect", "--format", "{{.Id}}", CONTAINER_NAME]
    container_id = _run_docker_command(command, run_command).stdout.strip()
    if not container_id or len(container_id) > 128 or any(character.isspace() for character in container_id):
        raise MigrationStateError("Docker inspect returned an invalid tos-backend container ID.")
    return container_id


def _read_source_usage(run_command: RunCommand) -> tuple[SourceUsage, int, int]:
    command = ["docker", "exec", CONTAINER_NAME, "python", "-c", SOURCE_USAGE_SCRIPT]
    output = _run_docker_command(command, run_command).stdout
    if len(output.encode("utf-8")) > CAPACITY_SNAPSHOT_MAX_BYTES:
        raise MigrationStateError("Container source usage is invalid.")
    try:
        payload = json.loads(output)
    except (json.JSONDecodeError, TypeError) as error:
        raise MigrationStateError("Container source usage is invalid.") from error
    if not isinstance(payload, dict) or set(payload) != {
        "file_count",
        "owner_gid",
        "owner_uid",
        "total_bytes",
    }:
        raise MigrationStateError("Container source usage is invalid.")
    file_count = payload["file_count"]
    total_bytes = payload["total_bytes"]
    owner_uid = payload["owner_uid"]
    owner_gid = payload["owner_gid"]
    if not all(
        _is_non_negative_integer(value)
        for value in (file_count, total_bytes, owner_uid, owner_gid)
    ):
        raise MigrationStateError("Container source usage is invalid.")
    return SourceUsage(total_bytes=total_bytes, file_count=file_count), owner_uid, owner_gid


def _is_non_negative_integer(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value >= 0


def _reject_duplicate_json_keys(pairs: list[tuple[str, object]]) -> dict[str, object]:
    payload: dict[str, object] = {}
    for key, value in pairs:
        if key in payload:
            raise ValueError("Duplicate JSON key")
        payload[key] = value
    return payload


def _owner_is_trusted(metadata: os.stat_result) -> bool:
    get_effective_uid = getattr(os, "geteuid", None)
    return get_effective_uid is None or metadata.st_uid == get_effective_uid()


def _posix_mode_matches(metadata: os.stat_result, expected_mode: int) -> bool:
    # Windows 的 stat 不表达 POSIX 权限位；生产部署为 Linux，那里必须严格验证。
    return os.name == "nt" or stat.S_IMODE(metadata.st_mode) == expected_mode


def _uses_windows_directory_removal_semantics() -> bool:
    """隔离目录删除重试的 Windows 语义，避免测试修改全局平台状态。"""

    return os.name == "nt"


def _capacity_state_directory(
    resolved_root: Path, migration_id: str, *, required: bool
) -> Path | None:
    _validate_migration_id(migration_id)
    directory = resolved_root / "state" / "migrations" / migration_id
    try:
        metadata = directory.lstat()
    except FileNotFoundError:
        if required:
            raise MigrationBoundaryError(CAPACITY_STATE_ERROR)
        return None
    if (
        stat.S_ISLNK(metadata.st_mode)
        or not stat.S_ISDIR(metadata.st_mode)
        or not _posix_mode_matches(metadata, 0o700)
        or not _owner_is_trusted(metadata)
    ):
        raise MigrationBoundaryError(CAPACITY_STATE_ERROR)
    return directory


def _capacity_snapshot_path(
    resolved_root: Path, migration_id: str, *, state_required: bool
) -> Path | None:
    directory = _capacity_state_directory(resolved_root, migration_id, required=state_required)
    return None if directory is None else directory / "capacity.json"


def _snapshot_metadata_is_trusted(metadata: os.stat_result) -> bool:
    return (
        stat.S_ISREG(metadata.st_mode)
        and not stat.S_ISLNK(metadata.st_mode)
        and _posix_mode_matches(metadata, 0o600)
        and _owner_is_trusted(metadata)
        and metadata.st_size <= CAPACITY_SNAPSHOT_MAX_BYTES
    )


def _parse_capacity_snapshot(
    raw_snapshot: bytes, migration_id: str, container_id: str
) -> CapacitySnapshot | None:
    try:
        payload = json.loads(
            raw_snapshot.decode("utf-8"), object_pairs_hook=_reject_duplicate_json_keys
        )
    except (UnicodeDecodeError, json.JSONDecodeError, TypeError, ValueError):
        return None
    if not isinstance(payload, dict) or set(payload) != {
        "migration_id",
        "container_id",
        "owner_uid",
        "owner_gid",
        "source_usage",
        "required_bytes",
        "required_inodes",
    }:
        return None
    source_payload = payload["source_usage"]
    if not isinstance(source_payload, dict) or set(source_payload) != {"total_bytes", "file_count"}:
        return None
    numeric_values = (
        source_payload["total_bytes"],
        source_payload["file_count"],
        payload["owner_uid"],
        payload["owner_gid"],
        payload["required_bytes"],
        payload["required_inodes"],
    )
    if not all(_is_non_negative_integer(value) for value in numeric_values):
        return None
    if payload["migration_id"] != migration_id or payload["container_id"] != container_id:
        return None
    usage = SourceUsage(
        total_bytes=source_payload["total_bytes"],
        file_count=source_payload["file_count"],
    )
    if (
        payload["required_bytes"] != required_free_bytes(usage)
        or payload["required_inodes"] != required_free_inodes(usage)
    ):
        return None
    return CapacitySnapshot(
        migration_id=migration_id,
        container_id=container_id,
        owner_uid=payload["owner_uid"],
        owner_gid=payload["owner_gid"],
        source_usage=usage,
        required_bytes=payload["required_bytes"],
        required_inodes=payload["required_inodes"],
    )


def _load_capacity_snapshot(
    resolved_root: Path, migration_id: str, container_id: str
) -> CapacitySnapshot | None:
    capacity_path = _capacity_snapshot_path(resolved_root, migration_id, state_required=False)
    if capacity_path is None:
        return None
    try:
        metadata = capacity_path.lstat()
    except FileNotFoundError:
        return None
    if not _snapshot_metadata_is_trusted(metadata):
        return None
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    descriptor: int | None = None
    try:
        descriptor = os.open(capacity_path, flags)
        snapshot_file = os.fdopen(descriptor, "rb")
        descriptor = None
        with snapshot_file:
            opened_metadata = os.fstat(snapshot_file.fileno())
            if (
                not _snapshot_metadata_is_trusted(opened_metadata)
                or (metadata.st_dev, metadata.st_ino) != (opened_metadata.st_dev, opened_metadata.st_ino)
            ):
                return None
            raw_snapshot = snapshot_file.read(CAPACITY_SNAPSHOT_MAX_BYTES + 1)
    except OSError:
        return None
    finally:
        if descriptor is not None:
            try:
                os.close(descriptor)
            except OSError:
                pass
    if len(raw_snapshot) > CAPACITY_SNAPSHOT_MAX_BYTES:
        return None
    return _parse_capacity_snapshot(raw_snapshot, migration_id, container_id)


def _write_capacity_snapshot(resolved_root: Path, snapshot: CapacitySnapshot) -> None:
    capacity_path = _capacity_snapshot_path(
        resolved_root, snapshot.migration_id, state_required=True
    )
    assert capacity_path is not None
    if capacity_path.exists() or capacity_path.is_symlink():
        try:
            existing_metadata = capacity_path.lstat()
        except OSError as error:
            raise MigrationStateError(CAPACITY_SNAPSHOT_ERROR) from error
        if not _snapshot_metadata_is_trusted(existing_metadata):
            raise MigrationStateError(CAPACITY_SNAPSHOT_ERROR)

    payload = json.dumps(asdict(snapshot), ensure_ascii=False, sort_keys=True).encode("utf-8")
    if len(payload) > CAPACITY_SNAPSHOT_MAX_BYTES:
        raise MigrationStateError(CAPACITY_SNAPSHOT_ERROR)
    temporary_path: Path | None = None
    descriptor: int | None = None
    try:
        descriptor, temporary_name = tempfile.mkstemp(
            dir=capacity_path.parent, prefix=".capacity.", suffix=".tmp"
        )
        temporary_path = Path(temporary_name)
        if hasattr(os, "fchmod"):
            os.fchmod(descriptor, 0o600)
        snapshot_file = os.fdopen(descriptor, "wb")
        descriptor = None
        with snapshot_file:
            snapshot_file.write(payload)
            snapshot_file.flush()
            os.fsync(snapshot_file.fileno())
        temporary_path.chmod(0o600)
        os.replace(temporary_path, capacity_path)
        temporary_path = None
        _fsync_directory(capacity_path.parent)
        final_metadata = capacity_path.lstat()
        if not stat.S_ISREG(final_metadata.st_mode) or not _posix_mode_matches(final_metadata, 0o600):
            raise MigrationStateError(CAPACITY_SNAPSHOT_ERROR)
    except MigrationStateError:
        raise
    except OSError as error:
        raise MigrationStateError(CAPACITY_SNAPSHOT_ERROR) from error
    finally:
        if descriptor is not None:
            try:
                os.close(descriptor)
            except OSError:
                pass
        if temporary_path is not None:
            try:
                temporary_path.unlink()
            except FileNotFoundError:
                pass


def _fsync_directory(directory: Path) -> None:
    """在生产 POSIX 平台持久化目录项；能力缺失时不做弱化回退。"""
    if os.name == "nt":
        return
    descriptor: int | None = None
    try:
        descriptor = os.open(
            directory,
            os.O_RDONLY
            | getattr(os, "O_DIRECTORY", 0)
            | getattr(os, "O_NOFOLLOW", 0),
        )
        metadata = os.fstat(descriptor)
        if not stat.S_ISDIR(metadata.st_mode):
            raise MigrationStateError(CLI_FAILURE_MESSAGE)
        os.fsync(descriptor)
    except MigrationStateError:
        raise
    except (AttributeError, OSError) as error:
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from error
    finally:
        if descriptor is not None:
            try:
                os.close(descriptor)
            except OSError:
                pass


def _digest_payload(digest: TreeDigest) -> dict[str, object]:
    return {
        "file_count": digest.file_count,
        "total_bytes": digest.total_bytes,
        "sha256": digest.sha256,
    }


def _digest_pair_payload(digests: dict[str, TreeDigest]) -> dict[str, dict[str, object]]:
    if set(digests) != {"backend", "uploads"}:
        raise MigrationStateError(MANUAL_RECOVERY_ERROR)
    return {name: _digest_payload(digests[name]) for name in ("backend", "uploads")}


def _parse_digest_payload(payload: object) -> dict[str, TreeDigest] | None:
    if not isinstance(payload, dict) or set(payload) != {"backend", "uploads"}:
        return None
    parsed: dict[str, TreeDigest] = {}
    for name in ("backend", "uploads"):
        item = payload[name]
        if not isinstance(item, dict) or set(item) != {"file_count", "total_bytes", "sha256"}:
            return None
        if not _is_non_negative_integer(item["file_count"]) or not _is_non_negative_integer(
            item["total_bytes"]
        ):
            return None
        sha256 = item["sha256"]
        if not isinstance(sha256, str) or re.fullmatch(r"[a-f0-9]{64}", sha256) is None:
            return None
        parsed[name] = TreeDigest(
            file_count=item["file_count"],
            total_bytes=item["total_bytes"],
            sha256=sha256,
        )
    return parsed


def _capacity_fingerprint(snapshot: CapacitySnapshot) -> str:
    serialized = json.dumps(asdict(snapshot), sort_keys=True, separators=(",", ":")).encode(
        "utf-8"
    )
    return hashlib.sha256(serialized).hexdigest()


def _attempt_path(resolved_root: Path, migration_id: str) -> Path:
    return _phase_state_directory(resolved_root, migration_id) / "attempt.json"


def _parse_attempt_record(raw_record: bytes, migration_id: str) -> dict[str, object] | None:
    try:
        payload = json.loads(
            raw_record.decode("utf-8"), object_pairs_hook=_reject_duplicate_json_keys
        )
    except (UnicodeDecodeError, json.JSONDecodeError, TypeError, ValueError):
        return None
    if not isinstance(payload, dict) or set(payload) != ATTEMPT_RECORD_KEYS:
        return None
    if payload["migration_id"] != migration_id:
        return None
    if not isinstance(payload["attempt_id"], str) or ATTEMPT_ID_PATTERN.fullmatch(
        payload["attempt_id"]
    ) is None:
        return None
    if not _phase_value_is_safe(payload["container_id"]):
        return None
    if not isinstance(payload["capacity_sha256"], str) or re.fullmatch(
        r"[a-f0-9]{64}", payload["capacity_sha256"]
    ) is None:
        return None
    phase = payload["phase"]
    topology = payload["topology"]
    if (
        not isinstance(phase, str)
        or not isinstance(topology, str)
        or topology not in ATTEMPT_PHASE_TOPOLOGIES.get(phase, set())
    ):
        return None
    manifests: dict[str, dict[str, TreeDigest] | None] = {}
    for field in ("staging", "verification", "merged"):
        value = payload[field]
        if value is None:
            manifests[field] = None
            continue
        parsed = _parse_digest_payload(value)
        if parsed is None:
            return None
        manifests[field] = parsed
    if phase == "copying" and any(manifests.values()):
        return None
    if phase in {"staged", "verifying"} and (
        manifests["staging"] is None
        or manifests["verification"] is not None
        or manifests["merged"] is not None
    ):
        return None
    if phase in {"verified", "merging"} and (
        manifests["staging"] is None
        or manifests["verification"] is None
        or manifests["merged"] is not None
        or manifests["staging"] != manifests["verification"]
    ):
        return None
    if phase == "manual_recovery" and (
        manifests["staging"] is None
        or manifests["verification"] is None
        or manifests["merged"] is not None
    ):
        return None
    if phase in {
        "ready_to_publish",
        "final_uncommitted",
        "published",
        "publish_partial",
    } and (
        manifests["staging"] is None
        or manifests["verification"] is None
        or manifests["merged"] is None
        or manifests["staging"] != manifests["merged"]
    ):
        return None
    return payload


def _load_attempt_record(
    resolved_root: Path, migration_id: str, *, required: bool
) -> dict[str, object] | None:
    attempt_path = _attempt_path(resolved_root, migration_id)
    try:
        metadata = attempt_path.lstat()
    except FileNotFoundError:
        if required:
            raise MigrationStateError(MANUAL_RECOVERY_ERROR)
        return None
    except OSError as error:
        raise MigrationStateError(MANUAL_RECOVERY_ERROR) from error
    if not _phase_metadata_is_trusted(metadata) or metadata.st_size > ATTEMPT_RECORD_MAX_BYTES:
        raise MigrationStateError(MANUAL_RECOVERY_ERROR)
    descriptor: int | None = None
    try:
        descriptor = os.open(attempt_path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
        attempt_file = os.fdopen(descriptor, "rb")
        descriptor = None
        with attempt_file:
            opened_metadata = os.fstat(attempt_file.fileno())
            if (
                not _phase_metadata_is_trusted(opened_metadata)
                or (metadata.st_dev, metadata.st_ino)
                != (opened_metadata.st_dev, opened_metadata.st_ino)
            ):
                raise MigrationStateError(MANUAL_RECOVERY_ERROR)
            raw_record = attempt_file.read(ATTEMPT_RECORD_MAX_BYTES + 1)
    except (MigrationStateError, OSError) as error:
        if isinstance(error, MigrationStateError):
            raise
        raise MigrationStateError(MANUAL_RECOVERY_ERROR) from error
    finally:
        if descriptor is not None:
            try:
                os.close(descriptor)
            except OSError:
                pass
    if len(raw_record) > ATTEMPT_RECORD_MAX_BYTES:
        raise MigrationStateError(MANUAL_RECOVERY_ERROR)
    record = _parse_attempt_record(raw_record, migration_id)
    if record is None:
        raise MigrationStateError(MANUAL_RECOVERY_ERROR)
    return record


def _write_attempt_record(
    resolved_root: Path, migration_id: str, record: dict[str, object]
) -> None:
    payload = (json.dumps(record, sort_keys=True, separators=(",", ":")) + "\n").encode(
        "utf-8"
    )
    if (
        len(payload) > ATTEMPT_RECORD_MAX_BYTES
        or _parse_attempt_record(payload, migration_id) is None
    ):
        raise MigrationStateError(MANUAL_RECOVERY_ERROR)
    state_directory = _phase_state_directory(resolved_root, migration_id)
    target = state_directory / "attempt.json"
    temporary_path: Path | None = None
    descriptor: int | None = None
    try:
        descriptor, temporary_name = tempfile.mkstemp(
            dir=state_directory, prefix=".attempt.", suffix=".tmp"
        )
        temporary_path = Path(temporary_name)
        if hasattr(os, "fchmod"):
            os.fchmod(descriptor, 0o600)
        handle = os.fdopen(descriptor, "wb")
        descriptor = None
        with handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        temporary_path.chmod(0o600)
        os.replace(temporary_path, target)
        temporary_path = None
        _fsync_directory(state_directory)
    except MigrationStateError:
        raise
    except OSError as error:
        raise MigrationStateError(MANUAL_RECOVERY_ERROR) from error
    finally:
        if descriptor is not None:
            try:
                os.close(descriptor)
            except OSError:
                pass
        if temporary_path is not None:
            try:
                temporary_path.unlink()
            except OSError:
                pass


def _new_attempt_record(
    migration_id: str, container_id: str, capacity_snapshot: CapacitySnapshot
) -> dict[str, object]:
    return {
        "migration_id": migration_id,
        "attempt_id": secrets.token_hex(16),
        "container_id": container_id,
        "capacity_sha256": _capacity_fingerprint(capacity_snapshot),
        "phase": "copying",
        "staging": None,
        "verification": None,
        "merged": None,
        "topology": "none",
    }


def _replace_attempt_record(
    resolved_root: Path,
    migration_id: str,
    record: dict[str, object],
    *,
    phase: str,
    topology: str,
    staging: dict[str, TreeDigest] | None = None,
    verification: dict[str, TreeDigest] | None = None,
    merged: dict[str, TreeDigest] | None = None,
) -> dict[str, object]:
    updated = dict(record)
    updated.update(
        {
            "phase": phase,
            "topology": topology,
            "staging": None if staging is None else _digest_pair_payload(staging),
            "verification": (
                None if verification is None else _digest_pair_payload(verification)
            ),
            "merged": None if merged is None else _digest_pair_payload(merged),
        }
    )
    _write_attempt_record(resolved_root, migration_id, updated)
    return updated


def _assert_attempt_identity(
    record: dict[str, object], snapshot: CapacitySnapshot
) -> None:
    if (
        record["container_id"] != snapshot.container_id
        or record["capacity_sha256"] != _capacity_fingerprint(snapshot)
    ):
        raise MigrationStateError(MANUAL_RECOVERY_ERROR)


def _recorded_digest_pair(record: dict[str, object], field: str) -> dict[str, TreeDigest]:
    parsed = _parse_digest_payload(record[field])
    if parsed is None:
        raise MigrationStateError(MANUAL_RECOVERY_ERROR)
    return parsed


def _assert_recorded_tree(root: Path, recorded: dict[str, TreeDigest]) -> None:
    try:
        actual = _digest_pair(root)
    except (MigrationBoundaryError, MigrationStateError, OSError) as error:
        raise MigrationStateError(MANUAL_RECOVERY_ERROR) from error
    if actual != recorded:
        raise MigrationStateError(MANUAL_RECOVERY_ERROR)


def _remove_owned_attempt_tree(directory: Path) -> None:
    if not directory.exists() and not directory.is_symlink():
        return
    try:
        metadata = directory.lstat()
        if (
            stat.S_ISLNK(metadata.st_mode)
            or not stat.S_ISDIR(metadata.st_mode)
            or not _owner_is_trusted(metadata)
        ):
            raise MigrationStateError(MANUAL_RECOVERY_ERROR)
        _scan_upload_tree(directory)
        shutil.rmtree(directory)
        _fsync_directory(directory.parent)
    except MigrationStateError:
        raise
    except OSError as error:
        raise MigrationStateError(MANUAL_RECOVERY_ERROR) from error


def _phase_metadata_is_trusted(metadata: os.stat_result) -> bool:
    return (
        stat.S_ISREG(metadata.st_mode)
        and not stat.S_ISLNK(metadata.st_mode)
        and _posix_mode_matches(metadata, 0o600)
        and _owner_is_trusted(metadata)
        and metadata.st_size <= PHASE_RECORD_MAX_BYTES
    )


def _phase_state_directory(resolved_root: Path, migration_id: str) -> Path:
    try:
        _assert_safe_inventory_paths(resolved_root)
        directory = _capacity_state_directory(resolved_root, migration_id, required=True)
    except MigrationBoundaryError as error:
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from error
    assert directory is not None
    return directory


def _phase_value_is_safe(value: object, *, max_length: int = 256) -> bool:
    return (
        isinstance(value, str)
        and 0 < len(value) <= max_length
        and not any(character.isspace() or ord(character) < 32 for character in value)
    )


def _parse_phase_record(raw_record: bytes, migration_id: str) -> dict[str, str] | None:
    try:
        payload = json.loads(
            raw_record.decode("utf-8"), object_pairs_hook=_reject_duplicate_json_keys
        )
    except (UnicodeDecodeError, json.JSONDecodeError, TypeError, ValueError):
        return None
    if not isinstance(payload, dict) or set(payload) != PHASE_RECORD_KEYS:
        return None
    if not all(isinstance(value, str) for value in payload.values()):
        return None
    if payload["migration_id"] != migration_id:
        return None
    if not MIGRATION_ID_PATTERN.fullmatch(payload["phase"]):
        return None
    if not _phase_value_is_safe(payload["recorded_at"], max_length=128):
        return None
    if not _phase_value_is_safe(payload["container_id"]):
        return None
    if not _phase_value_is_safe(payload["image_id"]):
        return None
    if (payload["phase"], payload["result"]) not in PHASE_RESULT_PAIRS:
        return None
    return {key: payload[key] for key in PHASE_RECORD_KEYS}


def _load_phase_record(resolved_root: Path, migration_id: str) -> dict[str, str]:
    state_directory = _phase_state_directory(resolved_root, migration_id)
    phase_path = state_directory / "phase.json"
    descriptor: int | None = None
    try:
        metadata = phase_path.lstat()
        if not _phase_metadata_is_trusted(metadata):
            raise MigrationStateError(CLI_FAILURE_MESSAGE)
        descriptor = os.open(phase_path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
        phase_file = os.fdopen(descriptor, "rb")
        descriptor = None
        with phase_file:
            opened_metadata = os.fstat(phase_file.fileno())
            if (
                not _phase_metadata_is_trusted(opened_metadata)
                or (metadata.st_dev, metadata.st_ino)
                != (opened_metadata.st_dev, opened_metadata.st_ino)
            ):
                raise MigrationStateError(CLI_FAILURE_MESSAGE)
            raw_record = phase_file.read(PHASE_RECORD_MAX_BYTES + 1)
    except (FileNotFoundError, OSError) as error:
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from error
    finally:
        if descriptor is not None:
            try:
                os.close(descriptor)
            except OSError:
                pass
    if len(raw_record) > PHASE_RECORD_MAX_BYTES:
        raise MigrationStateError(CLI_FAILURE_MESSAGE)
    record = _parse_phase_record(raw_record, migration_id)
    if record is None:
        raise MigrationStateError(CLI_FAILURE_MESSAGE)
    return record


def _assert_phase_temporary_file_trusted(
    temporary_path: Path, expected_payload: bytes
) -> None:
    try:
        metadata = temporary_path.lstat()
        if (
            not _phase_metadata_is_trusted(metadata)
            or metadata.st_size != len(expected_payload)
        ):
            raise MigrationStateError(CLI_FAILURE_MESSAGE)
        descriptor = os.open(
            temporary_path,
            os.O_RDONLY
            | getattr(os, "O_NOFOLLOW", 0)
            | getattr(os, "O_NONBLOCK", 0),
        )
        try:
            opened_metadata = os.fstat(descriptor)
            if (
                not _phase_metadata_is_trusted(opened_metadata)
                or opened_metadata.st_size != len(expected_payload)
                or (metadata.st_dev, metadata.st_ino)
                != (opened_metadata.st_dev, opened_metadata.st_ino)
            ):
                raise MigrationStateError(CLI_FAILURE_MESSAGE)
            chunks: list[bytes] = []
            remaining = PHASE_RECORD_MAX_BYTES + 1
            while remaining > 0:
                chunk = os.read(descriptor, remaining)
                if not chunk:
                    break
                chunks.append(chunk)
                remaining -= len(chunk)
            if b"".join(chunks) != expected_payload:
                raise MigrationStateError(CLI_FAILURE_MESSAGE)
        finally:
            os.close(descriptor)
    except MigrationStateError:
        raise
    except OSError as error:
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from error


def _write_phase_record(
    resolved_root: Path,
    migration_id: str,
    existing_record: dict[str, str],
    phase: str,
) -> dict[str, str]:
    result = TASK_PHASE_RESULTS.get(phase)
    if result is None or (existing_record["phase"], phase) not in PHASE_TRANSITIONS:
        raise MigrationStateError(CLI_FAILURE_MESSAGE)
    state_directory = _phase_state_directory(resolved_root, migration_id)
    phase_path = state_directory / "phase.json"
    try:
        existing_metadata = phase_path.lstat()
    except OSError as error:
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from error
    if not _phase_metadata_is_trusted(existing_metadata):
        raise MigrationStateError(CLI_FAILURE_MESSAGE)

    updated_record = dict(existing_record)
    updated_record.update(
        {
            "phase": phase,
            "recorded_at": datetime.now(timezone.utc).isoformat(),
            "result": result,
        }
    )
    if _parse_phase_record(
        json.dumps(updated_record, ensure_ascii=False, sort_keys=True).encode("utf-8"),
        migration_id,
    ) is None:
        raise MigrationStateError(CLI_FAILURE_MESSAGE)

    payload = (json.dumps(updated_record, ensure_ascii=False, sort_keys=True) + "\n").encode(
        "utf-8"
    )
    if len(payload) > PHASE_RECORD_MAX_BYTES:
        raise MigrationStateError(CLI_FAILURE_MESSAGE)
    temporary_path: Path | None = None
    descriptor: int | None = None
    try:
        descriptor, temporary_name = tempfile.mkstemp(
            dir=state_directory, prefix=".phase.", suffix=".tmp"
        )
        temporary_path = Path(temporary_name)
        if hasattr(os, "fchmod"):
            os.fchmod(descriptor, 0o600)
        phase_file = os.fdopen(descriptor, "wb")
        descriptor = None
        with phase_file:
            phase_file.write(payload)
            phase_file.flush()
            os.fsync(phase_file.fileno())
        temporary_path.chmod(0o600)
        _assert_phase_temporary_file_trusted(temporary_path, payload)
        os.replace(temporary_path, phase_path)
        temporary_path = None
        _fsync_directory(state_directory)
    except OSError as error:
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from error
    finally:
        if descriptor is not None:
            try:
                os.close(descriptor)
            except OSError:
                pass
        if temporary_path is not None:
            try:
                temporary_path.unlink()
            except (FileNotFoundError, OSError):
                pass
    return updated_record


def _current_capacity(resolved_root: Path) -> tuple[int, int]:
    data_root = resolved_root / "data"
    return shutil.disk_usage(data_root).free, os.statvfs(data_root).f_favail


def _capacity_is_sufficient(snapshot: CapacitySnapshot, free_bytes: int, free_inodes: int) -> bool:
    return free_bytes >= snapshot.required_bytes and free_inodes >= snapshot.required_inodes


def _inventory_targets_ready(resolved_root: Path) -> bool:
    targets_ready = True
    for target in (resolved_root / "data" / "backend", resolved_root / "data" / "uploads"):
        if target.is_symlink():
            raise MigrationBoundaryError("Migration target is outside the approved TOS data directory.")
        if target.exists():
            if not target.is_dir():
                raise MigrationBoundaryError("Migration target must be a directory.")
            targets_ready = False
    return targets_ready


def _load_copy_capacity_snapshot(
    resolved_root: Path,
    migration_id: str,
    run_command: RunCommand,
) -> CapacitySnapshot:
    _assert_container_stopped(run_command)
    container_id = _read_container_id(run_command)
    snapshot = _load_capacity_snapshot(resolved_root, migration_id, container_id)
    if snapshot is None:
        raise MigrationStateError(CAPACITY_SNAPSHOT_ERROR)
    return snapshot


def _assert_copy_capacity_gate(
    resolved_root: Path,
    snapshot: CapacitySnapshot,
    *,
    completed_source_copies: int,
    reclaimable_usage: SourceUsage | None = None,
) -> None:
    if completed_source_copies not in {0, 1, 2}:
        raise MigrationStateError(CAPACITY_INSUFFICIENT_ERROR)
    free_bytes, free_inodes = _current_capacity(resolved_root)
    consumed_bytes = snapshot.source_usage.total_bytes * completed_source_copies
    consumed_inodes = snapshot.source_usage.file_count * completed_source_copies
    required_bytes = max(0, snapshot.required_bytes - consumed_bytes)
    required_inodes = max(0, snapshot.required_inodes - consumed_inodes)
    reclaimable = reclaimable_usage or SourceUsage(total_bytes=0, file_count=0)
    if (
        free_bytes + reclaimable.total_bytes < required_bytes
        or free_inodes + reclaimable.file_count < required_inodes
    ):
        raise MigrationStateError(CAPACITY_INSUFFICIENT_ERROR)


def _reclaimable_attempt_usage(directory: Path) -> SourceUsage:
    if not directory.exists() and not directory.is_symlink():
        return SourceUsage(total_bytes=0, file_count=0)
    try:
        metadata = directory.lstat()
        if (
            stat.S_ISLNK(metadata.st_mode)
            or not stat.S_ISDIR(metadata.st_mode)
            or not _owner_is_trusted(metadata)
        ):
            raise MigrationStateError(MANUAL_RECOVERY_ERROR)
        manifest = _scan_upload_tree(directory)
    except MigrationStateError:
        raise
    except OSError as error:
        raise MigrationStateError(MANUAL_RECOVERY_ERROR) from error
    files = [entry for entry in manifest.entries.values() if entry.kind == "file"]
    return SourceUsage(
        total_bytes=sum(entry.size for entry in files),
        file_count=len(files),
    )


def _copy_container_data(destination_root: Path, run_command: RunCommand) -> None:
    for container_source, directory_name in (
        (DATA_CONTAINER_SOURCE, "backend"),
        (UPLOADS_CONTAINER_SOURCE, "uploads"),
    ):
        destination = destination_root / directory_name
        if destination.exists() or destination.is_symlink():
            raise MigrationStateError(CLI_FAILURE_MESSAGE)
        _run_docker_command(
            ["docker", "cp", "--archive", container_source, str(destination)],
            run_command,
        )
        _assert_real_publish_directory(destination)


def copy_backend_data(root: Path, migration_id: str, run_command: RunCommand) -> dict[str, TreeDigest]:
    """从已停止容器复制数据到 staging；不改变最终数据目录或容器源数据。"""
    _validate_migration_id(migration_id)
    resolved_root = _resolve_real_root(root)
    backend_target = resolved_root / "data" / "backend"
    uploads_target = resolved_root / "data" / "uploads"
    assert_safe_empty_target(resolved_root, backend_target)
    assert_safe_empty_target(resolved_root, uploads_target)
    if backend_target.exists() or uploads_target.exists():
        raise MigrationBoundaryError("Final migration targets must not exist before publishing.")

    capacity_snapshot = _load_copy_capacity_snapshot(
        resolved_root, migration_id, run_command
    )
    phase_record = _load_phase_record(resolved_root, migration_id)
    if (
        phase_record["phase"],
        phase_record["result"],
        phase_record["container_id"],
    ) != ("source_stopped", "succeeded", capacity_snapshot.container_id):
        raise MigrationStateError(MANUAL_RECOVERY_ERROR)

    staging_root = _migration_directory(resolved_root, migration_id, "staging")
    verification_root = _migration_directory(resolved_root, migration_id, "verification")
    attempt_record = _load_attempt_record(resolved_root, migration_id, required=False)
    if attempt_record is None:
        if (
            staging_root.exists()
            or staging_root.is_symlink()
            or verification_root.exists()
            or verification_root.is_symlink()
        ):
            raise MigrationStateError(MANUAL_RECOVERY_ERROR)
        _assert_copy_capacity_gate(
            resolved_root,
            capacity_snapshot,
            completed_source_copies=0,
        )
        attempt_record = _new_attempt_record(
            migration_id, capacity_snapshot.container_id, capacity_snapshot
        )
        _write_attempt_record(resolved_root, migration_id, attempt_record)
    else:
        _assert_attempt_identity(attempt_record, capacity_snapshot)
        attempt_phase = attempt_record["phase"]
        if attempt_phase == "staged":
            recorded_staging = _recorded_digest_pair(attempt_record, "staging")
            _assert_recorded_tree(staging_root, recorded_staging)
            if verification_root.exists() or verification_root.is_symlink():
                raise MigrationStateError(MANUAL_RECOVERY_ERROR)
            _assert_copy_capacity_gate(
                resolved_root,
                capacity_snapshot,
                completed_source_copies=1,
            )
            return recorded_staging
        if attempt_phase != "copying":
            raise MigrationStateError(MANUAL_RECOVERY_ERROR)
        if verification_root.exists() or verification_root.is_symlink():
            raise MigrationStateError(MANUAL_RECOVERY_ERROR)
        reclaimable_usage = _reclaimable_attempt_usage(staging_root)
        _assert_copy_capacity_gate(
            resolved_root,
            capacity_snapshot,
            completed_source_copies=0,
            reclaimable_usage=reclaimable_usage,
        )
        _remove_owned_attempt_tree(staging_root)
        _assert_copy_capacity_gate(
            resolved_root,
            capacity_snapshot,
            completed_source_copies=0,
        )
        attempt_record = _new_attempt_record(
            migration_id, capacity_snapshot.container_id, capacity_snapshot
        )
        _write_attempt_record(resolved_root, migration_id, attempt_record)

    _prepare_empty_directory(staging_root)
    _copy_container_data(staging_root, run_command)
    staging_digest = _digest_pair(staging_root)
    _replace_attempt_record(
        resolved_root,
        migration_id,
        attempt_record,
        phase="staged",
        topology="staging",
        staging=staging_digest,
    )
    return staging_digest


def inventory_backend_data(
    root: Path, migration_id: str, run_command: RunCommand
) -> MigrationInventory:
    """执行容量预检；运行中只读取固定聚合统计，停止后仅复用可信快照。"""
    _validate_migration_id(migration_id)
    resolved_root = _resolve_real_root(root)
    _assert_safe_inventory_paths(resolved_root)
    targets_ready = _inventory_targets_ready(resolved_root)
    container_running = _read_container_running(run_command)
    free_bytes, free_inodes = _current_capacity(resolved_root)
    if not targets_ready:
        return MigrationInventory(
            container_running=container_running,
            free_bytes=free_bytes,
            targets_ready=False,
        )

    container_id = _read_container_id(run_command)
    if container_running:
        source_usage, owner_uid, owner_gid = _read_source_usage(run_command)
        snapshot = CapacitySnapshot(
            migration_id=migration_id,
            container_id=container_id,
            owner_uid=owner_uid,
            owner_gid=owner_gid,
            source_usage=source_usage,
            required_bytes=required_free_bytes(source_usage),
            required_inodes=required_free_inodes(source_usage),
        )
        _write_capacity_snapshot(resolved_root, snapshot)
    else:
        snapshot = _load_capacity_snapshot(resolved_root, migration_id, container_id)
        if snapshot is None:
            return MigrationInventory(
                container_running=False,
                free_bytes=free_bytes,
                targets_ready=False,
            )
    return MigrationInventory(
        container_running=container_running,
        free_bytes=free_bytes,
        targets_ready=_capacity_is_sufficient(snapshot, free_bytes, free_inodes),
    )


def _assert_safe_inventory_paths(resolved_root: Path) -> None:
    data_root = resolved_root / "data"
    state_root = resolved_root / "state"
    if data_root.is_symlink() or not data_root.is_dir():
        raise MigrationBoundaryError("TOS data directory must be a real directory.")
    for path in (state_root, state_root / "migrations"):
        if path.is_symlink() or (path.exists() and not path.is_dir()):
            raise MigrationBoundaryError("Migration state directory must not contain symbolic links.")


def _hash_open_regular_file(path: Path, expected_metadata: os.stat_result) -> str:
    descriptor: int | None = None
    try:
        descriptor = os.open(
            path,
            os.O_RDONLY
            | getattr(os, "O_NOFOLLOW", 0)
            | getattr(os, "O_NONBLOCK", 0),
        )
        source_file = os.fdopen(descriptor, "rb")
        descriptor = None
        with source_file:
            opened_metadata = os.fstat(source_file.fileno())
            if (
                not stat.S_ISREG(opened_metadata.st_mode)
                or (expected_metadata.st_dev, expected_metadata.st_ino)
                != (opened_metadata.st_dev, opened_metadata.st_ino)
            ):
                raise MigrationStateError(CLI_FAILURE_MESSAGE)
            digest = hashlib.sha256()
            for chunk in iter(lambda: source_file.read(1024 * 1024), b""):
                digest.update(chunk)
            return digest.hexdigest()
    except OSError as error:
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from error
    finally:
        if descriptor is not None:
            try:
                os.close(descriptor)
            except OSError:
                pass


def _scan_upload_tree(
    root: Path, *, allow_missing: bool = False
) -> TreeManifest:
    try:
        root_metadata = root.lstat()
    except FileNotFoundError:
        if allow_missing:
            return TreeManifest(root=None, entries={})
        raise MigrationStateError(CLI_FAILURE_MESSAGE)
    except OSError as error:
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from error
    if stat.S_ISLNK(root_metadata.st_mode) or not stat.S_ISDIR(root_metadata.st_mode):
        raise MigrationStateError(CLI_FAILURE_MESSAGE)

    root_manifest = TreeEntryManifest(
        kind="directory",
        device=root_metadata.st_dev,
        inode=root_metadata.st_ino,
        size=0,
        sha256=None,
    )
    scanned: dict[Path, TreeEntryManifest] = {}

    def scan_directory(directory: Path) -> None:
        try:
            with os.scandir(directory) as iterator:
                entries = sorted(iterator, key=lambda entry: entry.name)
        except OSError as error:
            raise MigrationStateError(CLI_FAILURE_MESSAGE) from error
        for entry in entries:
            entry_path = Path(entry.path)
            try:
                relative_path = entry_path.relative_to(root)
                metadata = entry_path.lstat()
            except (OSError, ValueError) as error:
                raise MigrationStateError(CLI_FAILURE_MESSAGE) from error
            if relative_path.is_absolute() or ".." in relative_path.parts:
                raise MigrationStateError(CLI_FAILURE_MESSAGE)
            if stat.S_ISLNK(metadata.st_mode):
                raise MigrationStateError(CLI_FAILURE_MESSAGE)
            if stat.S_ISDIR(metadata.st_mode):
                scanned[relative_path] = TreeEntryManifest(
                    kind="directory",
                    device=metadata.st_dev,
                    inode=metadata.st_ino,
                    size=0,
                    sha256=None,
                )
                scan_directory(entry_path)
            elif stat.S_ISREG(metadata.st_mode):
                scanned[relative_path] = TreeEntryManifest(
                    kind="file",
                    device=metadata.st_dev,
                    inode=metadata.st_ino,
                    size=metadata.st_size,
                    sha256=_hash_open_regular_file(entry_path, metadata),
                )
            else:
                raise MigrationStateError(CLI_FAILURE_MESSAGE)

    scan_directory(root)
    return TreeManifest(root=root_manifest, entries=scanned)


def _assert_tree_manifest(root: Path, expected: TreeManifest) -> None:
    if _scan_upload_tree(root, allow_missing=expected.root is None) != expected:
        raise MigrationStateError(CLI_FAILURE_MESSAGE)


def _hash_descriptor(descriptor: int) -> str:
    digest = hashlib.sha256()
    os.lseek(descriptor, 0, os.SEEK_SET)
    while True:
        chunk = os.read(descriptor, 1024 * 1024)
        if not chunk:
            break
        digest.update(chunk)
    return digest.hexdigest()


def _descriptor_matches_manifest(descriptor: int, expected: TreeEntryManifest) -> bool:
    metadata = os.fstat(descriptor)
    if expected.kind == "directory":
        return (
            stat.S_ISDIR(metadata.st_mode)
            and metadata.st_dev == expected.device
            and metadata.st_ino == expected.inode
        )
    return (
        stat.S_ISREG(metadata.st_mode)
        and metadata.st_dev == expected.device
        and metadata.st_ino == expected.inode
        and metadata.st_size == expected.size
        and _hash_descriptor(descriptor) == expected.sha256
    )


def _open_verified_root(root: Path, expected: TreeEntryManifest) -> int:
    flags = (
        os.O_RDONLY
        | getattr(os, "O_DIRECTORY", 0)
        | getattr(os, "O_NOFOLLOW", 0)
        | getattr(os, "O_NONBLOCK", 0)
    )
    descriptor = os.open(root, flags)
    if not _descriptor_matches_manifest(descriptor, expected):
        os.close(descriptor)
        raise MigrationStateError(CLI_FAILURE_MESSAGE)
    return descriptor


def _rename_noreplace_at(
    source_parent: int,
    source_name: str,
    destination_parent: int,
    destination_name: str,
) -> None:
    """Linux 发布路径只接受内核级 no-replace rename，不做弱化回退。"""
    try:
        library = ctypes.CDLL(None, use_errno=True)
        renameat2 = library.renameat2
        renameat2.argtypes = (
            ctypes.c_int,
            ctypes.c_char_p,
            ctypes.c_int,
            ctypes.c_char_p,
            ctypes.c_uint,
        )
        renameat2.restype = ctypes.c_int
    except (AttributeError, OSError) as error:
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from error
    result = renameat2(
        source_parent,
        os.fsencode(source_name),
        destination_parent,
        os.fsencode(destination_name),
        RENAME_NOREPLACE,
    )
    if result != 0:
        error_number = ctypes.get_errno() or errno.ENOSYS
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from OSError(
            error_number, os.strerror(error_number)
        )


def _rename_noreplace_paths(source: Path, destination: Path) -> None:
    """Windows 测试兼容路径；生产 Linux 不会进入此非原子分支。"""
    try:
        destination.lstat()
    except FileNotFoundError:
        pass
    except OSError as error:
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from error
    else:
        raise MigrationStateError(CLI_FAILURE_MESSAGE)
    try:
        os.rename(source, destination)
    except OSError as error:
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from error


def _scan_open_directory_tree(
    root_descriptor: int, root_manifest: TreeEntryManifest
) -> TreeManifest:
    scanned: dict[Path, TreeEntryManifest] = {}

    def scan_directory(directory_descriptor: int, relative_parent: Path) -> None:
        try:
            with os.scandir(directory_descriptor) as iterator:
                names = sorted(entry.name for entry in iterator)
        except OSError as error:
            raise MigrationStateError(CLI_FAILURE_MESSAGE) from error
        for name in names:
            if not name or name in {".", ".."} or "/" in name or "\\" in name:
                raise MigrationStateError(CLI_FAILURE_MESSAGE)
            relative_path = relative_parent / name
            flags = (
                os.O_RDONLY
                | getattr(os, "O_NOFOLLOW", 0)
                | getattr(os, "O_NONBLOCK", 0)
            )
            try:
                descriptor = os.open(name, flags, dir_fd=directory_descriptor)
            except OSError as error:
                raise MigrationStateError(CLI_FAILURE_MESSAGE) from error
            try:
                metadata = os.fstat(descriptor)
                if stat.S_ISDIR(metadata.st_mode):
                    scanned[relative_path] = TreeEntryManifest(
                        kind="directory",
                        device=metadata.st_dev,
                        inode=metadata.st_ino,
                        size=0,
                        sha256=None,
                    )
                    scan_directory(descriptor, relative_path)
                elif stat.S_ISREG(metadata.st_mode):
                    scanned[relative_path] = TreeEntryManifest(
                        kind="file",
                        device=metadata.st_dev,
                        inode=metadata.st_ino,
                        size=metadata.st_size,
                        sha256=_hash_descriptor(descriptor),
                    )
                else:
                    raise MigrationStateError(CLI_FAILURE_MESSAGE)
            finally:
                os.close(descriptor)

    scan_directory(root_descriptor, Path())
    return TreeManifest(root=root_manifest, entries=scanned)


def _assert_anchored_tree_manifest(root: Path, expected: TreeManifest) -> None:
    if expected.root is None:
        raise MigrationStateError(CLI_FAILURE_MESSAGE)
    if os.name == "nt":
        _assert_tree_manifest(root, expected)
        return
    root_descriptor = _open_verified_root(root, expected.root)
    try:
        metadata = os.fstat(root_descriptor)
        actual_root = TreeEntryManifest(
            kind="directory",
            device=metadata.st_dev,
            inode=metadata.st_ino,
            size=0,
            sha256=None,
        )
        actual = _scan_open_directory_tree(root_descriptor, actual_root)
    finally:
        os.close(root_descriptor)
    if actual != expected:
        raise MigrationStateError(CLI_FAILURE_MESSAGE)


def _open_anchored_parent(root_descriptor: int, relative_path: Path) -> int:
    parent_descriptor = os.dup(root_descriptor)
    flags = (
        os.O_RDONLY
        | getattr(os, "O_DIRECTORY", 0)
        | getattr(os, "O_NOFOLLOW", 0)
        | getattr(os, "O_NONBLOCK", 0)
    )
    try:
        for component in relative_path.parts[:-1]:
            next_descriptor = os.open(component, flags, dir_fd=parent_descriptor)
            os.close(parent_descriptor)
            parent_descriptor = next_descriptor
        return parent_descriptor
    except Exception:
        os.close(parent_descriptor)
        raise


def _open_verified_anchored_entry(
    root: Path,
    root_manifest: TreeEntryManifest,
    relative_path: Path,
    expected: TreeEntryManifest,
) -> tuple[int | None, int]:
    flags = (
        os.O_RDONLY
        | getattr(os, "O_NOFOLLOW", 0)
        | getattr(os, "O_NONBLOCK", 0)
    )
    if expected.kind == "directory":
        flags |= getattr(os, "O_DIRECTORY", 0)
    if os.name == "nt":
        if expected.kind == "directory":
            metadata = (root / relative_path).lstat()
            if (
                not stat.S_ISDIR(metadata.st_mode)
                or metadata.st_dev != expected.device
                or metadata.st_ino != expected.inode
            ):
                raise MigrationStateError(CLI_FAILURE_MESSAGE)
            return None, -1
        entry_descriptor = os.open(root / relative_path, flags)
        if not _descriptor_matches_manifest(entry_descriptor, expected):
            os.close(entry_descriptor)
            raise MigrationStateError(CLI_FAILURE_MESSAGE)
        return None, entry_descriptor
    root_descriptor = _open_verified_root(root, root_manifest)
    try:
        parent_descriptor = _open_anchored_parent(root_descriptor, relative_path)
    finally:
        os.close(root_descriptor)
    try:
        entry_descriptor = os.open(
            relative_path.name,
            flags,
            dir_fd=parent_descriptor,
        )
        if not _descriptor_matches_manifest(entry_descriptor, expected):
            os.close(entry_descriptor)
            raise MigrationStateError(CLI_FAILURE_MESSAGE)
        return parent_descriptor, entry_descriptor
    except Exception:
        os.close(parent_descriptor)
        raise


def _rename_verified_entry(
    source_root: Path,
    source_manifest: TreeManifest,
    destination_root: Path,
    destination_manifest: TreeManifest,
    relative_path: Path,
    destination_relative_path: Path | None = None,
) -> None:
    if source_manifest.root is None or destination_manifest.root is None:
        raise MigrationStateError(CLI_FAILURE_MESSAGE)
    destination_relative = destination_relative_path or relative_path
    source_entry = source_manifest.entries[relative_path]
    source_parent, source_descriptor = _open_verified_anchored_entry(
        source_root,
        source_manifest.root,
        relative_path,
        source_entry,
    )
    moved_entries: dict[Path, TreeEntryManifest] = {}
    for path, entry in source_manifest.entries.items():
        if path == relative_path:
            moved_entries[destination_relative] = entry
        elif relative_path in path.parents:
            moved_entries[destination_relative / path.relative_to(relative_path)] = entry
    expected_destination_entries = dict(destination_manifest.entries)
    if any(path in expected_destination_entries for path in moved_entries):
        if source_descriptor >= 0:
            os.close(source_descriptor)
        if source_parent is not None:
            os.close(source_parent)
        raise MigrationStateError(CLI_FAILURE_MESSAGE)
    expected_destination_entries.update(moved_entries)
    expected_destination = TreeManifest(
        root=destination_manifest.root,
        entries=expected_destination_entries,
    )
    destination_parent: int | None = None
    try:
        if os.name == "nt":
            if source_descriptor >= 0:
                os.close(source_descriptor)
            source_descriptor = -1
            _rename_noreplace_paths(
                source_root / relative_path,
                destination_root / destination_relative,
            )
        else:
            destination_root_descriptor = _open_verified_root(
                destination_root, destination_manifest.root
            )
            try:
                destination_parent = _open_anchored_parent(
                    destination_root_descriptor, destination_relative
                )
            finally:
                os.close(destination_root_descriptor)
            _rename_noreplace_at(
                source_parent,
                relative_path.name,
                destination_parent,
                destination_relative.name,
            )
        try:
            _assert_anchored_tree_manifest(destination_root, expected_destination)
        except (MigrationStateError, OSError) as verification_error:
            try:
                if os.name == "nt":
                    _rename_noreplace_paths(
                        destination_root / destination_relative,
                        source_root / relative_path,
                    )
                else:
                    _rename_noreplace_at(
                        destination_parent,
                        destination_relative.name,
                        source_parent,
                        relative_path.name,
                    )
            except (MigrationStateError, OSError):
                pass
            raise MigrationStateError(CLI_FAILURE_MESSAGE) from verification_error
    except MigrationStateError:
        raise
    except OSError as error:
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from error
    finally:
        if destination_parent is not None:
            os.close(destination_parent)
        if source_descriptor >= 0:
            os.close(source_descriptor)
        if source_parent is not None:
            os.close(source_parent)


def _unlink_verified_entry(
    root: Path,
    manifest: TreeManifest,
    relative_path: Path,
) -> None:
    expected = manifest.entries[relative_path]
    parent_descriptor, entry_descriptor = _open_verified_anchored_entry(
        root, manifest.root, relative_path, expected
    )
    try:
        if os.name == "nt":
            if entry_descriptor >= 0:
                os.close(entry_descriptor)
            entry_descriptor = -1
            (root / relative_path).unlink()
        else:
            os.unlink(relative_path.name, dir_fd=parent_descriptor)
    except OSError as error:
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from error
    finally:
        if entry_descriptor >= 0:
            os.close(entry_descriptor)
        if parent_descriptor is not None:
            os.close(parent_descriptor)


def _rmdir_verified_entry(
    root: Path,
    manifest: TreeManifest,
    relative_path: Path,
) -> None:
    expected = manifest.entries[relative_path]
    parent_descriptor, entry_descriptor = _open_verified_anchored_entry(
        root, manifest.root, relative_path, expected
    )
    try:
        if os.name == "nt":
            if entry_descriptor >= 0:
                os.close(entry_descriptor)
            entry_descriptor = -1
            (root / relative_path).rmdir()
        else:
            os.rmdir(relative_path.name, dir_fd=parent_descriptor)
    except OSError as error:
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from error
    finally:
        if entry_descriptor >= 0:
            os.close(entry_descriptor)
        if parent_descriptor is not None:
            os.close(parent_descriptor)


def _create_merge_quarantine(migration_directory: Path) -> tuple[Path, TreeManifest]:
    quarantine_path: Path | None = None
    try:
        quarantine_path = Path(
            tempfile.mkdtemp(prefix=".uploads-quarantine-", dir=migration_directory)
        )
        quarantine_path.chmod(0o700)
        metadata = quarantine_path.lstat()
        if (
            stat.S_ISLNK(metadata.st_mode)
            or not stat.S_ISDIR(metadata.st_mode)
            or not _owner_is_trusted(metadata)
            or not _posix_mode_matches(metadata, 0o700)
        ):
            raise MigrationStateError(CLI_FAILURE_MESSAGE)
        manifest = _scan_upload_tree(quarantine_path)
        return quarantine_path, manifest
    except MigrationStateError:
        raise
    except OSError as error:
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from error


def _windows_quarantine_is_verified_empty(
    quarantine_path: Path,
    quarantine_manifest: TreeManifest,
) -> bool:
    if quarantine_manifest.root is None or quarantine_manifest.entries:
        raise MigrationStateError(CLI_FAILURE_MESSAGE)
    try:
        metadata = quarantine_path.lstat()
        actual_root = TreeEntryManifest(
            kind="directory",
            device=metadata.st_dev,
            inode=metadata.st_ino,
            size=0,
            sha256=None,
        )
        if stat.S_ISLNK(metadata.st_mode) or actual_root != quarantine_manifest.root:
            raise MigrationStateError(CLI_FAILURE_MESSAGE)
        with os.scandir(quarantine_path) as iterator:
            return next(iterator, None) is None
    except MigrationStateError:
        raise
    except OSError as error:
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from error


def _remove_empty_merge_quarantine(
    migration_directory: Path,
    quarantine_path: Path,
    quarantine_manifest: TreeManifest,
) -> None:
    if quarantine_manifest.entries:
        raise MigrationStateError(CLI_FAILURE_MESSAGE)
    if _uses_windows_directory_removal_semantics():
        for attempt in range(WINDOWS_DIRECTORY_REMOVAL_ATTEMPTS):
            if not _windows_quarantine_is_verified_empty(
                quarantine_path, quarantine_manifest
            ):
                if attempt == WINDOWS_DIRECTORY_REMOVAL_ATTEMPTS - 1:
                    raise MigrationStateError(CLI_FAILURE_MESSAGE)
                time.sleep(WINDOWS_DIRECTORY_REMOVAL_DELAY_SECONDS)
                continue
            try:
                quarantine_path.rmdir()
                return
            except OSError as error:
                # Windows may briefly report ERROR_DIR_NOT_EMPTY after the last
                # quarantined file was unlinked. Re-check the directory identity
                # and emptiness on every attempt; persistent new entries fail closed.
                if (
                    error.winerror != 145
                    or attempt == WINDOWS_DIRECTORY_REMOVAL_ATTEMPTS - 1
                ):
                    raise MigrationStateError(CLI_FAILURE_MESSAGE) from error
                time.sleep(WINDOWS_DIRECTORY_REMOVAL_DELAY_SECONDS)
        raise MigrationStateError(CLI_FAILURE_MESSAGE)
    _assert_anchored_tree_manifest(quarantine_path, quarantine_manifest)
    parent_metadata = migration_directory.lstat()
    parent_manifest = TreeEntryManifest(
        kind="directory",
        device=parent_metadata.st_dev,
        inode=parent_metadata.st_ino,
        size=0,
        sha256=None,
    )
    parent_descriptor = _open_verified_root(migration_directory, parent_manifest)
    try:
        quarantine_descriptor = os.open(
            quarantine_path.name,
            os.O_RDONLY
            | getattr(os, "O_DIRECTORY", 0)
            | getattr(os, "O_NOFOLLOW", 0)
            | getattr(os, "O_NONBLOCK", 0),
            dir_fd=parent_descriptor,
        )
        try:
            if not _descriptor_matches_manifest(
                quarantine_descriptor, quarantine_manifest.root
            ):
                raise MigrationStateError(CLI_FAILURE_MESSAGE)
        finally:
            os.close(quarantine_descriptor)
        os.rmdir(quarantine_path.name, dir_fd=parent_descriptor)
    finally:
        os.close(parent_descriptor)


def merge_staged_uploads(backend_root: Path, uploads_root: Path) -> TreeDigest:
    """完整扫描两棵 uploads 树后，只变换 staging 中的 nested 树。"""
    try:
        backend_metadata = backend_root.lstat()
        uploads_metadata = uploads_root.lstat()
    except OSError as error:
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from error
    if (
        stat.S_ISLNK(backend_metadata.st_mode)
        or not stat.S_ISDIR(backend_metadata.st_mode)
        or stat.S_ISLNK(uploads_metadata.st_mode)
        or not stat.S_ISDIR(uploads_metadata.st_mode)
    ):
        raise MigrationStateError(CLI_FAILURE_MESSAGE)
    try:
        resolved_backend = backend_root.resolve(strict=True)
        resolved_uploads = uploads_root.resolve(strict=True)
    except OSError as error:
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from error
    if (
        backend_root.name != "backend"
        or uploads_root.name != "uploads"
        or backend_root.parent.name != "staging"
        or backend_root.parent != uploads_root.parent
        or resolved_backend.parent != resolved_uploads.parent
    ):
        raise MigrationStateError(CLI_FAILURE_MESSAGE)

    nested_root = backend_root / "uploads"
    canonical_manifest = _scan_upload_tree(uploads_root)
    nested_manifest = _scan_upload_tree(nested_root, allow_missing=True)
    if nested_manifest.root is None:
        return build_tree_digest(uploads_root)
    try:
        if os.stat(nested_root).st_dev != os.stat(uploads_root).st_dev:
            raise MigrationStateError(CLI_FAILURE_MESSAGE)
    except OSError as error:
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from error

    moves: list[Path] = []
    duplicate_files: list[Path] = []
    ordered_nested_paths = sorted(
        nested_manifest.entries,
        key=lambda relative_path: (len(relative_path.parts), relative_path.as_posix()),
    )
    for relative_path in ordered_nested_paths:
        if any(parent in moves for parent in relative_path.parents if parent != Path(".")):
            continue
        nested_entry = nested_manifest.entries[relative_path]
        canonical_entry = canonical_manifest.entries.get(relative_path)
        if canonical_entry is None:
            moves.append(relative_path)
            continue
        if nested_entry.kind != canonical_entry.kind:
            raise MigrationStateError(CLI_FAILURE_MESSAGE)
        if nested_entry.kind == "file":
            if (
                nested_entry.size != canonical_entry.size
                or nested_entry.sha256 != canonical_entry.sha256
            ):
                raise MigrationStateError(CLI_FAILURE_MESSAGE)
            duplicate_files.append(relative_path)

    quarantine_path: Path | None = None
    quarantine_manifest: TreeManifest | None = None
    if duplicate_files:
        quarantine_path, quarantine_manifest = _create_merge_quarantine(
            backend_root.parent.parent
        )

    def remove_quarantine_if_empty() -> None:
        nonlocal quarantine_path, quarantine_manifest
        if (
            quarantine_path is None
            or quarantine_manifest is None
            or quarantine_manifest.entries
        ):
            return
        _remove_empty_merge_quarantine(
            backend_root.parent.parent,
            quarantine_path,
            quarantine_manifest,
        )
        quarantine_path = None
        quarantine_manifest = None

    try:
        for relative_path in moves:
            _assert_tree_manifest(nested_root, nested_manifest)
            _assert_tree_manifest(uploads_root, canonical_manifest)
            _rename_verified_entry(
                nested_root,
                nested_manifest,
                uploads_root,
                canonical_manifest,
                relative_path,
            )
            moved_paths = [
                path
                for path in nested_manifest.entries
                if path == relative_path or relative_path in path.parents
            ]
            updated_nested_entries = dict(nested_manifest.entries)
            updated_canonical_entries = dict(canonical_manifest.entries)
            for moved_path in moved_paths:
                updated_canonical_entries[moved_path] = updated_nested_entries.pop(moved_path)
            nested_manifest = TreeManifest(
                root=nested_manifest.root,
                entries=updated_nested_entries,
            )
            canonical_manifest = TreeManifest(
                root=canonical_manifest.root,
                entries=updated_canonical_entries,
            )
        for relative_path in duplicate_files:
            _assert_tree_manifest(nested_root, nested_manifest)
            _assert_tree_manifest(uploads_root, canonical_manifest)
            if quarantine_path is None or quarantine_manifest is None:
                raise MigrationStateError(CLI_FAILURE_MESSAGE)
            quarantine_relative_path = Path(secrets.token_hex(24))
            _rename_verified_entry(
                nested_root,
                nested_manifest,
                quarantine_path,
                quarantine_manifest,
                relative_path,
                quarantine_relative_path,
            )
            updated_nested_entries = dict(nested_manifest.entries)
            quarantined_entry = updated_nested_entries.pop(relative_path)
            nested_manifest = TreeManifest(
                root=nested_manifest.root,
                entries=updated_nested_entries,
            )
            quarantine_manifest = TreeManifest(
                root=quarantine_manifest.root,
                entries={
                    **quarantine_manifest.entries,
                    quarantine_relative_path: quarantined_entry,
                },
            )
            _assert_anchored_tree_manifest(quarantine_path, quarantine_manifest)
            _unlink_verified_entry(
                quarantine_path,
                quarantine_manifest,
                quarantine_relative_path,
            )
            updated_quarantine_entries = dict(quarantine_manifest.entries)
            updated_quarantine_entries.pop(quarantine_relative_path)
            quarantine_manifest = TreeManifest(
                root=quarantine_manifest.root,
                entries=updated_quarantine_entries,
            )
        nested_directories = [
            relative_path
            for relative_path, entry in nested_manifest.entries.items()
            if entry.kind == "directory"
        ]
        for relative_path in sorted(
            nested_directories,
            key=lambda path: (len(path.parts), path.as_posix()),
            reverse=True,
        ):
            if relative_path not in nested_manifest.entries:
                continue
            _assert_tree_manifest(nested_root, nested_manifest)
            _assert_tree_manifest(uploads_root, canonical_manifest)
            _rmdir_verified_entry(nested_root, nested_manifest, relative_path)
            updated_nested_entries = dict(nested_manifest.entries)
            updated_nested_entries.pop(relative_path)
            nested_manifest = TreeManifest(
                root=nested_manifest.root,
                entries=updated_nested_entries,
            )
        _assert_tree_manifest(nested_root, nested_manifest)
        _assert_tree_manifest(uploads_root, canonical_manifest)
        if nested_manifest.entries:
            raise MigrationStateError(CLI_FAILURE_MESSAGE)
        remove_quarantine_if_empty()
        if _uses_windows_directory_removal_semantics():
            nested_root.rmdir()
        else:
            backend_descriptor = os.open(
                backend_root,
                os.O_RDONLY
                | getattr(os, "O_DIRECTORY", 0)
                | getattr(os, "O_NOFOLLOW", 0)
                | getattr(os, "O_NONBLOCK", 0),
            )
            try:
                nested_descriptor = os.open(
                    "uploads",
                    os.O_RDONLY
                    | getattr(os, "O_DIRECTORY", 0)
                    | getattr(os, "O_NOFOLLOW", 0)
                    | getattr(os, "O_NONBLOCK", 0),
                    dir_fd=backend_descriptor,
                )
                try:
                    if not _descriptor_matches_manifest(
                        nested_descriptor, nested_manifest.root
                    ):
                        raise MigrationStateError(CLI_FAILURE_MESSAGE)
                finally:
                    os.close(nested_descriptor)
                os.rmdir("uploads", dir_fd=backend_descriptor)
            finally:
                os.close(backend_descriptor)
        _assert_tree_manifest(uploads_root, canonical_manifest)
        return build_tree_digest(uploads_root)
    except MigrationStateError:
        try:
            remove_quarantine_if_empty()
        except (MigrationStateError, OSError):
            pass
        raise
    except (MigrationBoundaryError, OSError) as error:
        try:
            remove_quarantine_if_empty()
        except (MigrationStateError, OSError):
            pass
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from error


def _default_rename_path(source: Path, destination: Path) -> None:
    if os.name == "nt":
        _rename_noreplace_paths(source, destination)
        return
    source_parent_descriptor: int | None = None
    destination_parent_descriptor: int | None = None
    try:
        source_parent_metadata = source.parent.lstat()
        destination_parent_metadata = destination.parent.lstat()
        source_parent_manifest = TreeEntryManifest(
            kind="directory",
            device=source_parent_metadata.st_dev,
            inode=source_parent_metadata.st_ino,
            size=0,
            sha256=None,
        )
        destination_parent_manifest = TreeEntryManifest(
            kind="directory",
            device=destination_parent_metadata.st_dev,
            inode=destination_parent_metadata.st_ino,
            size=0,
            sha256=None,
        )
        source_parent_descriptor = _open_verified_root(
            source.parent, source_parent_manifest
        )
        destination_parent_descriptor = _open_verified_root(
            destination.parent, destination_parent_manifest
        )
        _rename_noreplace_at(
            source_parent_descriptor,
            source.name,
            destination_parent_descriptor,
            destination.name,
        )
    except MigrationStateError:
        raise
    except OSError as error:
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from error
    finally:
        if source_parent_descriptor is not None:
            os.close(source_parent_descriptor)
        if destination_parent_descriptor is not None:
            os.close(destination_parent_descriptor)


def _durable_rename(
    rename_path: RenamePath, source: Path, destination: Path
) -> None:
    try:
        rename_path(source, destination)
        _fsync_directory(source.parent)
        if destination.parent != source.parent:
            _fsync_directory(destination.parent)
    except (MigrationStateError, OSError) as error:
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from error


def _set_recursive_owner(directory: Path, owner_uid: int, owner_gid: int) -> None:
    """通过已验证 descriptor 更新根和所有条目，不接受 path-following chown。"""
    manifest = _scan_upload_tree(directory)
    if manifest.root is None:
        raise MigrationStateError(CLI_FAILURE_MESSAGE)
    if os.name == "nt":
        # Windows 测试环境没有 POSIX fchown；已匹配时允许验证，需变更则 fail closed。
        _assert_recursive_owner(directory, owner_uid, owner_gid)
        return

    fchown = getattr(os, "fchown", None)
    if fchown is None:
        raise MigrationStateError(CLI_FAILURE_MESSAGE)

    def update_descriptor(descriptor: int) -> None:
        try:
            metadata = os.fstat(descriptor)
            if (metadata.st_uid, metadata.st_gid) != (owner_uid, owner_gid):
                fchown(descriptor, owner_uid, owner_gid)
                updated = os.fstat(descriptor)
                if (updated.st_uid, updated.st_gid) != (owner_uid, owner_gid):
                    raise MigrationStateError(CLI_FAILURE_MESSAGE)
        except MigrationStateError:
            raise
        except (AttributeError, OSError) as error:
            raise MigrationStateError(CLI_FAILURE_MESSAGE) from error

    root_descriptor = _open_verified_root(directory, manifest.root)
    try:
        update_descriptor(root_descriptor)
    finally:
        os.close(root_descriptor)

    for relative_path, expected in manifest.entries.items():
        parent_descriptor, entry_descriptor = _open_verified_anchored_entry(
            directory,
            manifest.root,
            relative_path,
            expected,
        )
        try:
            if entry_descriptor < 0:
                raise MigrationStateError(CLI_FAILURE_MESSAGE)
            update_descriptor(entry_descriptor)
        finally:
            if entry_descriptor >= 0:
                os.close(entry_descriptor)
            if parent_descriptor is not None:
                os.close(parent_descriptor)
    _assert_anchored_tree_manifest(directory, manifest)


def _assert_recursive_owner(directory: Path, owner_uid: int, owner_gid: int) -> None:
    manifest = _scan_upload_tree(directory)
    if manifest.root is None:
        raise MigrationStateError(CLI_FAILURE_MESSAGE)
    if os.name == "nt":
        root_metadata = directory.lstat()
        if (root_metadata.st_uid, root_metadata.st_gid) != (owner_uid, owner_gid):
            raise MigrationStateError(CLI_FAILURE_MESSAGE)
        for relative_path, expected in manifest.entries.items():
            metadata = (directory / relative_path).lstat()
            actual_kind = (
                "directory"
                if stat.S_ISDIR(metadata.st_mode)
                else "file"
                if stat.S_ISREG(metadata.st_mode)
                else "special"
            )
            if (
                actual_kind != expected.kind
                or (metadata.st_dev, metadata.st_ino)
                != (expected.device, expected.inode)
                or (metadata.st_uid, metadata.st_gid) != (owner_uid, owner_gid)
            ):
                raise MigrationStateError(CLI_FAILURE_MESSAGE)
        _assert_tree_manifest(directory, manifest)
        return
    root_descriptor = _open_verified_root(directory, manifest.root)
    try:
        root_metadata = os.fstat(root_descriptor)
        if (root_metadata.st_uid, root_metadata.st_gid) != (owner_uid, owner_gid):
            raise MigrationStateError(CLI_FAILURE_MESSAGE)
    finally:
        os.close(root_descriptor)
    for relative_path, expected in manifest.entries.items():
        parent_descriptor, entry_descriptor = _open_verified_anchored_entry(
            directory,
            manifest.root,
            relative_path,
            expected,
        )
        try:
            metadata = (
                (directory / relative_path).lstat()
                if entry_descriptor < 0
                else os.fstat(entry_descriptor)
            )
            if (metadata.st_uid, metadata.st_gid) != (owner_uid, owner_gid):
                raise MigrationStateError(CLI_FAILURE_MESSAGE)
        finally:
            if entry_descriptor >= 0:
                os.close(entry_descriptor)
            if parent_descriptor is not None:
                os.close(parent_descriptor)
    _assert_anchored_tree_manifest(directory, manifest)


def _write_probe_as_current_user(directory: Path) -> None:
    descriptor: int | None = None
    directory_descriptor: int | None = None
    created = False
    try:
        if os.name == "nt":
            probe_path = directory / WRITE_PROBE_NAME
            descriptor = os.open(
                probe_path,
                os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0),
                0o600,
            )
        else:
            metadata = directory.lstat()
            manifest = TreeEntryManifest(
                kind="directory",
                device=metadata.st_dev,
                inode=metadata.st_ino,
                size=0,
                sha256=None,
            )
            directory_descriptor = _open_verified_root(directory, manifest)
            descriptor = os.open(
                WRITE_PROBE_NAME,
                os.O_WRONLY
                | os.O_CREAT
                | os.O_EXCL
                | getattr(os, "O_NOFOLLOW", 0),
                0o600,
                dir_fd=directory_descriptor,
            )
        created = True
        payload = b"TOS_BACKEND_MIGRATION_PROBE\n"
        written = 0
        while written < len(payload):
            count = os.write(descriptor, payload[written:])
            if count <= 0:
                raise OSError(errno.EIO, "probe write failed")
            written += count
        os.fsync(descriptor)
        os.close(descriptor)
        descriptor = None
        if os.name == "nt":
            (directory / WRITE_PROBE_NAME).unlink()
            _fsync_directory(directory)
        else:
            os.unlink(WRITE_PROBE_NAME, dir_fd=directory_descriptor)
            os.fsync(directory_descriptor)
        created = False
    except (MigrationStateError, OSError) as error:
        if descriptor is not None:
            try:
                os.close(descriptor)
            except OSError:
                pass
            descriptor = None
        if created:
            try:
                if os.name == "nt":
                    (directory / WRITE_PROBE_NAME).unlink()
                elif directory_descriptor is not None:
                    os.unlink(WRITE_PROBE_NAME, dir_fd=directory_descriptor)
            except OSError:
                pass
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from error
    finally:
        if descriptor is not None:
            os.close(descriptor)
        if directory_descriptor is not None:
            os.close(directory_descriptor)


def _run_write_probe(
    directory: Path,
    owner_uid: int,
    owner_gid: int,
    image_id: str,
    run_command: RunCommand | None,
) -> None:
    if os.name == "nt":
        _write_probe_as_current_user(directory)
        return
    if run_command is None or not _phase_value_is_safe(image_id):
        raise MigrationStateError(CLI_FAILURE_MESSAGE)
    try:
        metadata = directory.lstat()
        resolved_directory = directory.resolve(strict=True)
    except OSError as error:
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from error
    if (
        stat.S_ISLNK(metadata.st_mode)
        or not stat.S_ISDIR(metadata.st_mode)
        or directory != resolved_directory
    ):
        raise MigrationStateError(CLI_FAILURE_MESSAGE)
    mount_source = str(resolved_directory)
    if any(character in mount_source for character in (",", "\r", "\n", "\0")):
        raise MigrationStateError(CLI_FAILURE_MESSAGE)
    command = [
        "docker",
        "run",
        "--rm",
        "--network",
        "none",
        "--read-only",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        "--pull",
        "never",
        "--user",
        f"{owner_uid}:{owner_gid}",
        "--mount",
        f"type=bind,source={mount_source},target=/probe",
        "--entrypoint",
        "python",
        image_id,
        "-c",
        WRITE_PROBE_SCRIPT,
    ]
    try:
        _run_docker_command(command, run_command)
    except MigrationStateError as error:
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from error


def _publish_manifest_payload(
    migration_id: str,
    attempt_record: dict[str, object],
    phase_record: dict[str, str],
    capacity_snapshot: CapacitySnapshot,
    final_digest: dict[str, TreeDigest],
) -> dict[str, object]:
    return {
        "migration_id": migration_id,
        "attempt_id": attempt_record["attempt_id"],
        "container_id": capacity_snapshot.container_id,
        "image_id": phase_record["image_id"],
        "owner_uid": capacity_snapshot.owner_uid,
        "owner_gid": capacity_snapshot.owner_gid,
        "backend": _digest_payload(final_digest["backend"]),
        "uploads": _digest_payload(final_digest["uploads"]),
    }


def _publish_manifest_is_valid(payload: object, migration_id: str) -> bool:
    if not isinstance(payload, dict) or set(payload) != PUBLISH_MANIFEST_KEYS:
        return False
    if payload["migration_id"] != migration_id:
        return False
    if not isinstance(payload["attempt_id"], str) or ATTEMPT_ID_PATTERN.fullmatch(
        payload["attempt_id"]
    ) is None:
        return False
    if not _phase_value_is_safe(payload["container_id"]):
        return False
    if not _phase_value_is_safe(payload["image_id"]):
        return False
    if not _is_non_negative_integer(payload["owner_uid"]) or not _is_non_negative_integer(
        payload["owner_gid"]
    ):
        return False
    return _parse_digest_payload(
        {"backend": payload["backend"], "uploads": payload["uploads"]}
    ) is not None


def _write_publish_manifest(
    state_directory: Path, migration_id: str, payload: dict[str, object]
) -> None:
    if not _publish_manifest_is_valid(payload, migration_id):
        raise MigrationStateError(CLI_FAILURE_MESSAGE)
    encoded = (json.dumps(payload, sort_keys=True, separators=(",", ":")) + "\n").encode(
        "utf-8"
    )
    if len(encoded) > PUBLISH_MANIFEST_MAX_BYTES:
        raise MigrationStateError(CLI_FAILURE_MESSAGE)
    target = state_directory / "publish-manifest.json"
    if target.exists() or target.is_symlink():
        raise MigrationStateError(MANUAL_RECOVERY_ERROR)
    temporary_path: Path | None = None
    descriptor: int | None = None
    try:
        descriptor, temporary_name = tempfile.mkstemp(
            dir=state_directory, prefix=".publish-manifest.", suffix=".tmp"
        )
        temporary_path = Path(temporary_name)
        if hasattr(os, "fchmod"):
            os.fchmod(descriptor, 0o600)
        manifest_file = os.fdopen(descriptor, "wb")
        descriptor = None
        with manifest_file:
            manifest_file.write(encoded)
            manifest_file.flush()
            os.fsync(manifest_file.fileno())
        temporary_path.chmod(0o600)
        os.replace(temporary_path, target)
        temporary_path = None
        _fsync_directory(state_directory)
    except MigrationStateError:
        raise
    except OSError as error:
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from error
    finally:
        if descriptor is not None:
            try:
                os.close(descriptor)
            except OSError:
                pass
        if temporary_path is not None:
            try:
                temporary_path.unlink()
            except OSError:
                pass


def _remove_publish_manifest(state_directory: Path) -> None:
    manifest_path = state_directory / "publish-manifest.json"
    try:
        metadata = manifest_path.lstat()
        if not _phase_metadata_is_trusted(metadata):
            raise MigrationStateError(MANUAL_RECOVERY_ERROR)
        manifest_path.unlink()
        _fsync_directory(state_directory)
    except FileNotFoundError:
        return
    except MigrationStateError:
        raise
    except OSError as error:
        raise MigrationStateError(MANUAL_RECOVERY_ERROR) from error


def _load_publish_manifest(
    state_directory: Path,
    migration_id: str,
    expected_payload: dict[str, object],
) -> None:
    manifest_path = state_directory / "publish-manifest.json"
    descriptor: int | None = None
    try:
        metadata = manifest_path.lstat()
        if (
            not _phase_metadata_is_trusted(metadata)
            or metadata.st_size > PUBLISH_MANIFEST_MAX_BYTES
        ):
            raise MigrationStateError(MANUAL_RECOVERY_ERROR)
        descriptor = os.open(
            manifest_path,
            os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0),
        )
        manifest_file = os.fdopen(descriptor, "rb")
        descriptor = None
        with manifest_file:
            opened_metadata = os.fstat(manifest_file.fileno())
            if (
                not _phase_metadata_is_trusted(opened_metadata)
                or (metadata.st_dev, metadata.st_ino)
                != (opened_metadata.st_dev, opened_metadata.st_ino)
            ):
                raise MigrationStateError(MANUAL_RECOVERY_ERROR)
            raw_payload = manifest_file.read(PUBLISH_MANIFEST_MAX_BYTES + 1)
    except MigrationStateError:
        raise
    except (FileNotFoundError, OSError) as error:
        raise MigrationStateError(MANUAL_RECOVERY_ERROR) from error
    finally:
        if descriptor is not None:
            try:
                os.close(descriptor)
            except OSError:
                pass
    if len(raw_payload) > PUBLISH_MANIFEST_MAX_BYTES:
        raise MigrationStateError(MANUAL_RECOVERY_ERROR)
    try:
        payload = json.loads(
            raw_payload.decode("utf-8"), object_pairs_hook=_reject_duplicate_json_keys
        )
    except (UnicodeDecodeError, json.JSONDecodeError, TypeError, ValueError) as error:
        raise MigrationStateError(MANUAL_RECOVERY_ERROR) from error
    if not _publish_manifest_is_valid(payload, migration_id) or payload != expected_payload:
        raise MigrationStateError(MANUAL_RECOVERY_ERROR)


def _validate_final_publish_state(
    resolved_root: Path,
    migration_id: str,
    attempt_record: dict[str, object],
    phase_record: dict[str, str],
    capacity_snapshot: CapacitySnapshot,
    run_command: RunCommand,
) -> dict[str, TreeDigest]:
    final_digest = _digest_pair(resolved_root / "data")
    merged_digest = _recorded_digest_pair(attempt_record, "merged")
    if final_digest != merged_digest:
        raise MigrationStateError(MANUAL_RECOVERY_ERROR)
    verification_root = _migration_directory(resolved_root, migration_id, "verification")
    _assert_recorded_tree(
        verification_root, _recorded_digest_pair(attempt_record, "verification")
    )
    backend_target = resolved_root / "data" / "backend"
    uploads_target = resolved_root / "data" / "uploads"
    for verified_directory in (
        verification_root / "backend",
        verification_root / "uploads",
    ):
        _assert_recursive_owner(
            verified_directory,
            capacity_snapshot.owner_uid,
            capacity_snapshot.owner_gid,
        )
    _assert_recursive_owner(
        backend_target, capacity_snapshot.owner_uid, capacity_snapshot.owner_gid
    )
    _assert_recursive_owner(
        uploads_target, capacity_snapshot.owner_uid, capacity_snapshot.owner_gid
    )
    _run_write_probe(
        backend_target,
        capacity_snapshot.owner_uid,
        capacity_snapshot.owner_gid,
        phase_record["image_id"],
        run_command,
    )
    _run_write_probe(
        uploads_target,
        capacity_snapshot.owner_uid,
        capacity_snapshot.owner_gid,
        phase_record["image_id"],
        run_command,
    )
    _assert_recorded_tree(
        verification_root, _recorded_digest_pair(attempt_record, "verification")
    )
    if _digest_pair(resolved_root / "data") != final_digest:
        raise MigrationStateError(MANUAL_RECOVERY_ERROR)
    expected_manifest = _publish_manifest_payload(
        migration_id,
        attempt_record,
        phase_record,
        capacity_snapshot,
        final_digest,
    )
    _load_publish_manifest(
        _phase_state_directory(resolved_root, migration_id),
        migration_id,
        expected_manifest,
    )
    return final_digest


def _assert_real_publish_directory(directory: Path) -> None:
    try:
        metadata = directory.lstat()
    except OSError as error:
        raise MigrationBoundaryError(CLI_FAILURE_MESSAGE) from error
    if stat.S_ISLNK(metadata.st_mode) or not stat.S_ISDIR(metadata.st_mode):
        raise MigrationBoundaryError(CLI_FAILURE_MESSAGE)


def publish_staged_directories(
    root: Path,
    migration_id: str,
    rename_path: RenamePath,
    run_command: RunCommand | None = None,
) -> None:
    """以两个受控 rename 发布目录，并在第二步失败时补偿第一步。"""
    _validate_migration_id(migration_id)
    resolved_root = _resolve_real_root(root)
    phase_record = _load_phase_record(resolved_root, migration_id)
    if (phase_record["phase"], phase_record["result"]) != (
        "verifying",
        "in_progress",
    ):
        raise MigrationStateError(CLI_FAILURE_MESSAGE)
    capacity_snapshot = _load_capacity_snapshot(
        resolved_root,
        migration_id,
        phase_record["container_id"],
    )
    if capacity_snapshot is None:
        raise MigrationStateError(CLI_FAILURE_MESSAGE)
    attempt_record = _load_attempt_record(resolved_root, migration_id, required=True)
    assert attempt_record is not None
    _assert_attempt_identity(attempt_record, capacity_snapshot)
    if attempt_record["phase"] != "ready_to_publish":
        raise MigrationStateError(MANUAL_RECOVERY_ERROR)
    staging_root = _migration_directory(resolved_root, migration_id, "staging")
    verification_root = _migration_directory(resolved_root, migration_id, "verification")
    backend_staging = staging_root / "backend"
    uploads_staging = staging_root / "uploads"
    _assert_real_publish_directory(staging_root)
    _assert_real_publish_directory(backend_staging)
    _assert_real_publish_directory(uploads_staging)
    _assert_real_publish_directory(verification_root)
    _assert_recorded_tree(
        staging_root, _recorded_digest_pair(attempt_record, "merged")
    )
    _assert_recorded_tree(
        verification_root, _recorded_digest_pair(attempt_record, "verification")
    )

    for migration_tree in (
        backend_staging,
        uploads_staging,
        verification_root / "backend",
        verification_root / "uploads",
    ):
        _assert_recursive_owner(
            migration_tree,
            capacity_snapshot.owner_uid,
            capacity_snapshot.owner_gid,
        )
    _assert_recorded_tree(
        staging_root, _recorded_digest_pair(attempt_record, "merged")
    )
    _assert_recorded_tree(
        verification_root, _recorded_digest_pair(attempt_record, "verification")
    )

    backend_target = resolved_root / "data" / "backend"
    uploads_target = resolved_root / "data" / "uploads"
    assert_safe_empty_target(resolved_root, backend_target)
    assert_safe_empty_target(resolved_root, uploads_target)
    if backend_target.exists() or uploads_target.exists():
        raise MigrationBoundaryError(CLI_FAILURE_MESSAGE)
    _assert_same_filesystem(backend_staging, backend_target.parent)
    _assert_same_filesystem(uploads_staging, uploads_target.parent)
    state_directory = _phase_state_directory(resolved_root, migration_id)

    def path_is_real_directory(path: Path) -> bool:
        try:
            metadata = path.lstat()
        except FileNotFoundError:
            return False
        except OSError as error:
            raise MigrationStateError(MANUAL_RECOVERY_ERROR) from error
        if stat.S_ISLNK(metadata.st_mode) or not stat.S_ISDIR(metadata.st_mode):
            raise MigrationStateError(MANUAL_RECOVERY_ERROR)
        return True

    def current_topology() -> str:
        backend_in_staging = path_is_real_directory(backend_staging)
        uploads_in_staging = path_is_real_directory(uploads_staging)
        backend_in_final = path_is_real_directory(backend_target)
        uploads_in_final = path_is_real_directory(uploads_target)
        topology_flags = (
            backend_in_staging,
            uploads_in_staging,
            backend_in_final,
            uploads_in_final,
        )
        known = {
            (True, True, False, False): "staging",
            (False, True, True, False): "backend_final_uploads_staging",
            (True, False, False, True): "backend_staging_uploads_final",
            (False, False, True, True): "both_final_uncommitted",
        }
        topology = known.get(topology_flags)
        if topology is None:
            raise MigrationStateError(MANUAL_RECOVERY_ERROR)
        return topology

    def mark_partial(topology: str) -> None:
        nonlocal attempt_record
        try:
            attempt_record = _replace_attempt_record(
                resolved_root,
                migration_id,
                attempt_record,
                phase="publish_partial",
                topology=topology,
                staging=_recorded_digest_pair(attempt_record, "merged"),
                verification=_recorded_digest_pair(attempt_record, "verification"),
                merged=_recorded_digest_pair(attempt_record, "merged"),
            )
        except (MigrationStateError, OSError):
            pass
        try:
            _write_phase_record(
                resolved_root,
                migration_id,
                phase_record,
                "publish_partial",
            )
        except (MigrationStateError, OSError):
            pass

    def compensate_to_staging() -> bool:
        topology = current_topology()
        moves: tuple[tuple[Path, Path], ...]
        if topology == "staging":
            return True
        if topology == "backend_final_uploads_staging":
            moves = ((backend_target, backend_staging),)
        elif topology == "backend_staging_uploads_final":
            moves = ((uploads_target, uploads_staging),)
        else:
            moves = (
                (uploads_target, uploads_staging),
                (backend_target, backend_staging),
            )
        compensation_failed = False
        for published_path, staged_path in moves:
            try:
                _durable_rename(rename_path, published_path, staged_path)
            except MigrationStateError:
                compensation_failed = True
        if compensation_failed:
            mark_partial(current_topology())
            return False
        return current_topology() == "staging"

    def rollback_uncommitted_publish(error: BaseException) -> None:
        nonlocal attempt_record
        try:
            _remove_publish_manifest(state_directory)
        except MigrationStateError:
            topology = current_topology()
            if topology == "both_final_uncommitted":
                try:
                    attempt_record = _replace_attempt_record(
                        resolved_root,
                        migration_id,
                        attempt_record,
                        phase="final_uncommitted",
                        topology="both_final_uncommitted",
                        staging=_recorded_digest_pair(attempt_record, "merged"),
                        verification=_recorded_digest_pair(attempt_record, "verification"),
                        merged=_recorded_digest_pair(attempt_record, "merged"),
                    )
                except (MigrationStateError, OSError):
                    mark_partial(topology)
            else:
                mark_partial(topology)
            raise MigrationStateError(CLI_FAILURE_MESSAGE) from error
        if compensate_to_staging():
            try:
                attempt_record = _replace_attempt_record(
                    resolved_root,
                    migration_id,
                    attempt_record,
                    phase="ready_to_publish",
                    topology="staging_verification",
                    staging=_recorded_digest_pair(attempt_record, "merged"),
                    verification=_recorded_digest_pair(attempt_record, "verification"),
                    merged=_recorded_digest_pair(attempt_record, "merged"),
                )
            except (MigrationStateError, OSError) as state_error:
                raise MigrationStateError(MANUAL_RECOVERY_ERROR) from state_error
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from error

    # 在任何目录项变更前证明三个父目录都支持严格 durability 语义。
    _fsync_directory(staging_root)
    _fsync_directory(backend_target.parent)
    _fsync_directory(state_directory)

    try:
        _durable_rename(rename_path, backend_staging, backend_target)
    except MigrationStateError as publish_error:
        if current_topology() != "staging" and not compensate_to_staging():
            raise MigrationStateError(CLI_FAILURE_MESSAGE) from publish_error
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from publish_error
    try:
        _durable_rename(rename_path, uploads_staging, uploads_target)
    except MigrationStateError as publish_error:
        if not compensate_to_staging():
            raise MigrationStateError(CLI_FAILURE_MESSAGE) from publish_error
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from publish_error

    try:
        merged_digest = _recorded_digest_pair(attempt_record, "merged")
        final_digest = _digest_pair(backend_target.parent)
        if final_digest != merged_digest:
            raise MigrationStateError(CLI_FAILURE_MESSAGE)
        _assert_recursive_owner(
            backend_target,
            capacity_snapshot.owner_uid,
            capacity_snapshot.owner_gid,
        )
        _assert_recursive_owner(
            uploads_target,
            capacity_snapshot.owner_uid,
            capacity_snapshot.owner_gid,
        )
        _run_write_probe(
            backend_target,
            capacity_snapshot.owner_uid,
            capacity_snapshot.owner_gid,
            phase_record["image_id"],
            run_command,
        )
        _run_write_probe(
            uploads_target,
            capacity_snapshot.owner_uid,
            capacity_snapshot.owner_gid,
            phase_record["image_id"],
            run_command,
        )
        if _digest_pair(backend_target.parent) != final_digest:
            raise MigrationStateError(CLI_FAILURE_MESSAGE)
        publish_manifest = _publish_manifest_payload(
            migration_id,
            attempt_record,
            phase_record,
            capacity_snapshot,
            final_digest,
        )
        _write_publish_manifest(state_directory, migration_id, publish_manifest)
        attempt_record = _replace_attempt_record(
            resolved_root,
            migration_id,
            attempt_record,
            phase="final_uncommitted",
            topology="both_final_uncommitted",
            staging=merged_digest,
            verification=_recorded_digest_pair(attempt_record, "verification"),
            merged=merged_digest,
        )
    except (MigrationStateError, OSError) as gate_error:
        rollback_uncommitted_publish(gate_error)

    try:
        _write_phase_record(resolved_root, migration_id, phase_record, "published")
    except (MigrationStateError, OSError) as phase_error:
        try:
            committed_phase = _load_phase_record(resolved_root, migration_id)
        except MigrationStateError:
            committed_phase = phase_record
        if committed_phase["phase"] == "published":
            # replace 已发生但 state parent 的 durability 未获证明时，不能声称发布成功。
            # 保留两个最终目录与发布清单，记录精确拓扑并转固定人工恢复。
            mark_partial(current_topology())
            raise MigrationStateError(CLI_FAILURE_MESSAGE) from phase_error
        rollback_uncommitted_publish(phase_error)

    _replace_attempt_record(
        resolved_root,
        migration_id,
        attempt_record,
        phase="published",
        topology="published",
        staging=_recorded_digest_pair(attempt_record, "merged"),
        verification=_recorded_digest_pair(attempt_record, "verification"),
        merged=_recorded_digest_pair(attempt_record, "merged"),
    )


def verify_and_publish_backend_data(
    root: Path, migration_id: str, run_command: RunCommand
) -> dict[str, TreeDigest]:
    """校验原始双树副本后，仅合并 staging 并执行补偿发布。"""
    resolved_root = _resolve_real_root(root)
    phase_record = _load_phase_record(resolved_root, migration_id)
    if phase_record["phase"] not in {"source_stopped", "verifying", "published"}:
        raise MigrationStateError(CLI_FAILURE_MESSAGE)
    capacity_snapshot = _load_copy_capacity_snapshot(
        resolved_root, migration_id, run_command
    )
    if phase_record["container_id"] != capacity_snapshot.container_id:
        raise MigrationStateError(MANUAL_RECOVERY_ERROR)
    staging_root = _migration_directory(resolved_root, migration_id, "staging")
    verification_root = _migration_directory(resolved_root, migration_id, "verification")
    attempt_record = _load_attempt_record(resolved_root, migration_id, required=True)
    assert attempt_record is not None
    _assert_attempt_identity(attempt_record, capacity_snapshot)
    attempt_phase = attempt_record["phase"]

    if phase_record["phase"] == "source_stopped" and attempt_phase != "staged":
        raise MigrationStateError(MANUAL_RECOVERY_ERROR)
    if phase_record["phase"] == "published" and attempt_phase not in {
        "final_uncommitted",
        "published",
    }:
        raise MigrationStateError(MANUAL_RECOVERY_ERROR)

    if attempt_phase in {"staged", "verifying"}:
        _assert_recorded_tree(
            staging_root, _recorded_digest_pair(attempt_record, "staging")
        )
        if attempt_phase == "staged" and (
            verification_root.exists() or verification_root.is_symlink()
        ):
            raise MigrationStateError(MANUAL_RECOVERY_ERROR)
        reclaimable_usage = (
            _reclaimable_attempt_usage(verification_root)
            if attempt_phase == "verifying"
            else None
        )
        _assert_copy_capacity_gate(
            resolved_root,
            capacity_snapshot,
            completed_source_copies=1,
            reclaimable_usage=reclaimable_usage,
        )
    elif attempt_phase == "merging":
        _assert_recorded_tree(
            verification_root,
            _recorded_digest_pair(attempt_record, "verification"),
        )
        _assert_copy_capacity_gate(
            resolved_root,
            capacity_snapshot,
            completed_source_copies=1,
            reclaimable_usage=_reclaimable_attempt_usage(staging_root),
        )
    elif attempt_phase in {
        "verified",
        "ready_to_publish",
        "final_uncommitted",
        "published",
    }:
        if attempt_phase in {"verified", "ready_to_publish"}:
            _assert_recorded_tree(
                staging_root,
                _recorded_digest_pair(
                    attempt_record,
                    "merged" if attempt_phase == "ready_to_publish" else "staging",
                ),
            )
            _assert_recorded_tree(
                verification_root,
                _recorded_digest_pair(attempt_record, "verification"),
            )
        _assert_copy_capacity_gate(
            resolved_root,
            capacity_snapshot,
            completed_source_copies=2,
        )
    else:
        raise MigrationStateError(MANUAL_RECOVERY_ERROR)

    if phase_record["phase"] == "published":
        final_digest = _validate_final_publish_state(
            resolved_root,
            migration_id,
            attempt_record,
            phase_record,
            capacity_snapshot,
            run_command,
        )
        if attempt_phase == "final_uncommitted":
            _replace_attempt_record(
                resolved_root,
                migration_id,
                attempt_record,
                phase="published",
                topology="published",
                staging=_recorded_digest_pair(attempt_record, "merged"),
                verification=_recorded_digest_pair(attempt_record, "verification"),
                merged=_recorded_digest_pair(attempt_record, "merged"),
            )
        return final_digest

    if phase_record["phase"] == "verifying" and attempt_phase == "final_uncommitted":
        final_digest = _validate_final_publish_state(
            resolved_root,
            migration_id,
            attempt_record,
            phase_record,
            capacity_snapshot,
            run_command,
        )
        phase_record = _write_phase_record(
            resolved_root, migration_id, phase_record, "published"
        )
        _replace_attempt_record(
            resolved_root,
            migration_id,
            attempt_record,
            phase="published",
            topology="published",
            staging=_recorded_digest_pair(attempt_record, "merged"),
            verification=_recorded_digest_pair(attempt_record, "verification"),
            merged=_recorded_digest_pair(attempt_record, "merged"),
        )
        return final_digest

    if phase_record["phase"] == "source_stopped":
        _assert_recorded_tree(
            staging_root, _recorded_digest_pair(attempt_record, "staging")
        )
        if verification_root.exists() or verification_root.is_symlink():
            raise MigrationStateError(MANUAL_RECOVERY_ERROR)
        phase_record = _write_phase_record(
            resolved_root, migration_id, phase_record, "verifying"
        )
        attempt_record = _replace_attempt_record(
            resolved_root,
            migration_id,
            attempt_record,
            phase="verifying",
            topology="staging",
            staging=_recorded_digest_pair(attempt_record, "staging"),
        )
        attempt_phase = "verifying"
    elif attempt_phase == "staged":
        # phase.json 已提交而 attempt.json 尚未来得及推进的可判定中断窗口。
        _assert_recorded_tree(
            staging_root, _recorded_digest_pair(attempt_record, "staging")
        )
        if verification_root.exists() or verification_root.is_symlink():
            raise MigrationStateError(MANUAL_RECOVERY_ERROR)
        attempt_record = _replace_attempt_record(
            resolved_root,
            migration_id,
            attempt_record,
            phase="verifying",
            topology="staging",
            staging=_recorded_digest_pair(attempt_record, "staging"),
        )
        attempt_phase = "verifying"

    if attempt_phase == "verifying":
        staging_digest = _recorded_digest_pair(attempt_record, "staging")
        _assert_recorded_tree(staging_root, staging_digest)
        _remove_owned_attempt_tree(verification_root)
        _assert_copy_capacity_gate(
            resolved_root,
            capacity_snapshot,
            completed_source_copies=1,
        )
        _prepare_empty_directory(verification_root)
        _copy_container_data(verification_root, run_command)
        verification_digest = _digest_pair(verification_root)
        if staging_digest != verification_digest:
            _replace_attempt_record(
                resolved_root,
                migration_id,
                attempt_record,
                phase="manual_recovery",
                topology="staging_verification",
                staging=staging_digest,
                verification=verification_digest,
            )
            raise MigrationStateError(MANUAL_RECOVERY_ERROR)
        attempt_record = _replace_attempt_record(
            resolved_root,
            migration_id,
            attempt_record,
            phase="verified",
            topology="staging_verification",
            staging=staging_digest,
            verification=verification_digest,
        )
        attempt_phase = "verified"

    if attempt_phase == "merging":
        verification_digest = _recorded_digest_pair(attempt_record, "verification")
        _assert_recorded_tree(verification_root, verification_digest)
        _remove_owned_attempt_tree(staging_root)
        _assert_copy_capacity_gate(
            resolved_root,
            capacity_snapshot,
            completed_source_copies=1,
        )
        try:
            shutil.copytree(verification_root, staging_root)
            _fsync_directory(staging_root.parent)
        except (MigrationStateError, OSError) as error:
            raise MigrationStateError(MANUAL_RECOVERY_ERROR) from error
        _assert_recorded_tree(staging_root, verification_digest)
        attempt_record = _replace_attempt_record(
            resolved_root,
            migration_id,
            attempt_record,
            phase="verified",
            topology="staging_verification",
            staging=verification_digest,
            verification=verification_digest,
        )
        attempt_phase = "verified"

    if attempt_phase == "verified":
        staging_digest = _recorded_digest_pair(attempt_record, "staging")
        verification_digest = _recorded_digest_pair(attempt_record, "verification")
        _assert_recorded_tree(staging_root, staging_digest)
        _assert_recorded_tree(verification_root, verification_digest)
        attempt_record = _replace_attempt_record(
            resolved_root,
            migration_id,
            attempt_record,
            phase="merging",
            topology="staging_verification",
            staging=staging_digest,
            verification=verification_digest,
        )
        merge_staged_uploads(staging_root / "backend", staging_root / "uploads")
        merged_digest = _digest_pair(staging_root)
        attempt_record = _replace_attempt_record(
            resolved_root,
            migration_id,
            attempt_record,
            phase="ready_to_publish",
            topology="staging_verification",
            staging=merged_digest,
            verification=verification_digest,
            merged=merged_digest,
        )
        attempt_phase = "ready_to_publish"

    if attempt_phase != "ready_to_publish":
        raise MigrationStateError(MANUAL_RECOVERY_ERROR)
    _assert_recorded_tree(
        staging_root, _recorded_digest_pair(attempt_record, "merged")
    )
    _assert_recorded_tree(
        verification_root, _recorded_digest_pair(attempt_record, "verification")
    )
    publish_staged_directories(
        resolved_root,
        migration_id,
        _default_rename_path,
        run_command,
    )
    return _digest_pair(resolved_root / "data")


def _digest_pair(root: Path) -> dict[str, TreeDigest]:
    backend = root / "backend"
    uploads = root / "uploads"
    return {"backend": build_tree_digest(backend), "uploads": build_tree_digest(uploads)}


def _assert_same_filesystem(source_root: Path, target_parent: Path) -> None:
    if os.stat(source_root).st_dev != os.stat(target_parent).st_dev:
        raise MigrationBoundaryError("Staging and final targets must use the same filesystem for rename.")


def _subprocess_run(command: Sequence[str]) -> subprocess.CompletedProcess[str]:
    if not command or command[0] != "docker":
        raise MigrationStateError(CLI_FAILURE_MESSAGE)
    cli_command = list(command) if os.name == "nt" else ["sudo", "-n", "--", *command]
    return subprocess.run(cli_command, check=False, text=True, capture_output=True)


def main() -> int:
    class SanitizedArgumentParser(argparse.ArgumentParser):
        def error(self, message: str) -> None:
            del message
            print(CLI_FAILURE_MESSAGE, file=sys.stderr)
            raise SystemExit(2)

    parser = SanitizedArgumentParser(
        description="Copy stopped tos-backend data without deleting container data.",
        add_help=False,
    )
    parser.add_argument("action", choices=("inventory", "copy", "verify"))
    parser.add_argument("--tos-root", type=Path, required=True)
    parser.add_argument("--migration-id", required=True)
    arguments = parser.parse_args()

    try:
        resolved_tos_root = _resolve_real_root(arguments.tos_root)
    except MigrationBoundaryError:
        parser.error(CLI_FAILURE_MESSAGE)
    approved_roots = {
        approved_root.resolve(strict=False) for approved_root in APPROVED_TOS_ROOTS
    }
    if resolved_tos_root not in approved_roots:
        parser.error(CLI_FAILURE_MESSAGE)

    try:
        if arguments.action == "inventory":
            result = inventory_backend_data(resolved_tos_root, arguments.migration_id, _subprocess_run)
        elif arguments.action == "copy":
            result = copy_backend_data(resolved_tos_root, arguments.migration_id, _subprocess_run)
        else:
            result = verify_and_publish_backend_data(resolved_tos_root, arguments.migration_id, _subprocess_run)
    except (MigrationBoundaryError, MigrationStateError, OSError):
        print(CLI_FAILURE_MESSAGE, file=sys.stderr)
        return 2
    if isinstance(result, MigrationInventory):
        payload = asdict(result)
    else:
        payload = {name: asdict(digest) for name, digest in result.items()}
    print(json.dumps(payload, ensure_ascii=False, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

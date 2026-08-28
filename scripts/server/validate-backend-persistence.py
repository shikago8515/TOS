from __future__ import annotations

import argparse
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
import json
import os
from pathlib import Path, PurePosixPath
import posixpath
import stat
import sys


CLI_FAILURE_MESSAGE = "Backend data persistence preflight failed."
UPLOAD_BACKUP_ENV = "TOS_EXCEL_UPLOAD_BACKUP_ENABLED"
MIRROR_ENABLED_ENV = "TOS_PROCESS_ARTIFACT_MIRROR_ENABLED"
MIRROR_BASE_URL_ENV = "TOS_PROCESS_ARTIFACT_MIRROR_BASE_URL"
MIRROR_TOKEN_ENV = "TOS_PROCESS_ARTIFACT_MIRROR_TOKEN"
MIRROR_WRITER_ID_ENV = "TOS_PROCESS_ARTIFACT_MIRROR_WRITER_ID"
ENABLED_VALUES = frozenset({"1", "true", "yes", "on", "enabled"})


class PersistenceContractError(ValueError):
    """后端持久化挂载不满足部署契约。"""


@dataclass(frozen=True)
class BindMountExpectation:
    host_dir: Path
    container_dir: PurePosixPath


class _SanitizedArgumentParser(argparse.ArgumentParser):
    def error(self, message: str) -> None:
        raise PersistenceContractError(CLI_FAILURE_MESSAGE)


def _require_real_directory_metadata(metadata: os.stat_result) -> None:
    reparse_flag = getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400)
    file_attributes = getattr(metadata, "st_file_attributes", 0)
    if (
        not stat.S_ISDIR(metadata.st_mode)
        or stat.S_ISLNK(metadata.st_mode)
        or file_attributes & reparse_flag
    ):
        raise PersistenceContractError(CLI_FAILURE_MESSAGE)


def _validate_real_directory_tree(path: Path) -> Path:
    if not path.is_absolute() or ".." in path.parts:
        raise PersistenceContractError(CLI_FAILURE_MESSAGE)

    current = Path(path.anchor)
    paths_to_check = [current]
    for part in path.parts[1:]:
        if part in ("", ".", ".."):
            raise PersistenceContractError(CLI_FAILURE_MESSAGE)
        current /= part
        paths_to_check.append(current)

    for candidate in paths_to_check:
        metadata = candidate.lstat()
        _require_real_directory_metadata(metadata)
    return path.resolve(strict=True)


def _default_approved_host_root(expectations: Sequence[BindMountExpectation]) -> Path:
    if not expectations:
        raise PersistenceContractError(CLI_FAILURE_MESSAGE)
    try:
        return Path(os.path.commonpath([str(expectation.host_dir) for expectation in expectations]))
    except (TypeError, ValueError):
        raise PersistenceContractError(CLI_FAILURE_MESSAGE) from None


def _validate_expectations(
    expectations: Sequence[BindMountExpectation],
    approved_host_root: Path | None,
) -> tuple[Path, dict[PurePosixPath, Path]]:
    if not expectations:
        raise PersistenceContractError(CLI_FAILURE_MESSAGE)
    expected_targets = [expectation.container_dir for expectation in expectations]
    if len(set(expected_targets)) != len(expected_targets):
        raise PersistenceContractError(CLI_FAILURE_MESSAGE)

    root = approved_host_root or _default_approved_host_root(expectations)
    root_resolved = _validate_real_directory_tree(root)
    resolved_sources: dict[PurePosixPath, Path] = {}
    for expectation in expectations:
        source_resolved = _validate_real_directory_tree(expectation.host_dir)
        try:
            source_resolved.relative_to(root_resolved)
        except ValueError:
            raise PersistenceContractError(CLI_FAILURE_MESSAGE) from None
        resolved_sources[expectation.container_dir] = source_resolved

    public_targets = {
        PurePosixPath("/app/data"),
        PurePosixPath("/app/data/uploads"),
        PurePosixPath("/app/uploads"),
    }
    if public_targets.issubset(resolved_sources):
        if resolved_sources[PurePosixPath("/app/data")] == resolved_sources[
            PurePosixPath("/app/data/uploads")
        ]:
            raise PersistenceContractError(CLI_FAILURE_MESSAGE)
        if resolved_sources[PurePosixPath("/app/data/uploads")] != resolved_sources[
            PurePosixPath("/app/uploads")
        ]:
            raise PersistenceContractError(CLI_FAILURE_MESSAGE)
    return root_resolved, resolved_sources


def _normalized_container_path(value: object) -> PurePosixPath:
    if not isinstance(value, str) or not value.startswith("/") or "\x00" in value:
        raise PersistenceContractError(CLI_FAILURE_MESSAGE)
    return PurePosixPath(posixpath.normpath(value))


def _validate_capture_environment(environment: Mapping[str, object]) -> None:
    backup_value = str(environment.get(UPLOAD_BACKUP_ENV) or "").strip().lower()
    if backup_value not in ENABLED_VALUES:
        raise PersistenceContractError(CLI_FAILURE_MESSAGE)

    mirror_value = str(environment.get(MIRROR_ENABLED_ENV) or "").strip().lower()
    if mirror_value in ENABLED_VALUES and (
        not str(environment.get(MIRROR_BASE_URL_ENV) or "").strip()
        or not str(environment.get(MIRROR_TOKEN_ENV) or "").strip()
        or not str(environment.get(MIRROR_WRITER_ID_ENV) or "").strip()
    ):
        raise PersistenceContractError(CLI_FAILURE_MESSAGE)


def _paths_overlap(first: PurePosixPath, second: PurePosixPath) -> bool:
    return first == second or first.is_relative_to(second) or second.is_relative_to(first)


def _validate_mounts(
    mounts: object,
    expectations: Sequence[BindMountExpectation],
    *,
    source_key: str,
    target_key: str,
    type_key: str,
    approved_host_root: Path | None,
) -> None:
    try:
        if not isinstance(mounts, list):
            raise PersistenceContractError(CLI_FAILURE_MESSAGE)

        root_resolved, resolved_sources = _validate_expectations(
            expectations,
            approved_host_root,
        )
        expected_targets = set(resolved_sources)
        for mount in mounts:
            if not isinstance(mount, Mapping):
                raise PersistenceContractError(CLI_FAILURE_MESSAGE)
            mount_target = _normalized_container_path(mount.get(target_key))
            if mount_target not in expected_targets and any(
                _paths_overlap(mount_target, protected_target)
                for protected_target in expected_targets
            ):
                raise PersistenceContractError(CLI_FAILURE_MESSAGE)

        for expectation in expectations:
            expected_source = resolved_sources[expectation.container_dir]
            target_matches = [
                mount
                for mount in mounts
                if isinstance(mount, Mapping)
                and mount.get(target_key) == str(expectation.container_dir)
            ]
            if len(target_matches) != 1:
                raise PersistenceContractError(CLI_FAILURE_MESSAGE)

            mount = target_matches[0]
            if mount.get(type_key) != "bind":
                raise PersistenceContractError(CLI_FAILURE_MESSAGE)
            source = mount.get(source_key)
            if not isinstance(source, str):
                raise PersistenceContractError(CLI_FAILURE_MESSAGE)
            source_resolved = _validate_real_directory_tree(Path(source))
            try:
                source_resolved.relative_to(root_resolved)
            except ValueError:
                raise PersistenceContractError(CLI_FAILURE_MESSAGE) from None
            if source_resolved != expected_source:
                raise PersistenceContractError(CLI_FAILURE_MESSAGE)
    except Exception:
        raise PersistenceContractError(CLI_FAILURE_MESSAGE) from None


def validate_compose_persistence(
    compose: Mapping[str, object],
    expected_data_dir: PurePosixPath,
    expectations: Sequence[BindMountExpectation],
    *,
    approved_host_root: Path | None = None,
    require_upload_backup: bool = False,
) -> None:
    try:
        services = compose.get("services")
        if not isinstance(services, Mapping):
            raise PersistenceContractError(CLI_FAILURE_MESSAGE)
        backend = services.get("tos-backend")
        if not isinstance(backend, Mapping):
            raise PersistenceContractError(CLI_FAILURE_MESSAGE)
        environment = backend.get("environment")
        if (
            not isinstance(environment, Mapping)
            or environment.get("TMS_BACKEND_DATA_DIR") != str(expected_data_dir)
        ):
            raise PersistenceContractError(CLI_FAILURE_MESSAGE)
        if require_upload_backup:
            _validate_capture_environment(environment)
        _validate_mounts(
            backend.get("volumes"),
            expectations,
            source_key="source",
            target_key="target",
            type_key="type",
            approved_host_root=approved_host_root,
        )
    except Exception:
        raise PersistenceContractError(CLI_FAILURE_MESSAGE) from None


def validate_runtime_persistence(
    containers: object,
    expected_data_dir: PurePosixPath,
    expected_image_id: str | None,
    expectations: Sequence[BindMountExpectation],
    *,
    approved_host_root: Path | None = None,
    require_upload_backup: bool = False,
) -> None:
    try:
        if not isinstance(containers, list) or len(containers) != 1:
            raise PersistenceContractError(CLI_FAILURE_MESSAGE)
        container = containers[0]
        if not isinstance(container, Mapping):
            raise PersistenceContractError(CLI_FAILURE_MESSAGE)
        if expected_image_id is not None and container.get("Image") != expected_image_id:
            raise PersistenceContractError(CLI_FAILURE_MESSAGE)

        config = container.get("Config")
        if not isinstance(config, Mapping):
            raise PersistenceContractError(CLI_FAILURE_MESSAGE)
        environment = config.get("Env")
        if not isinstance(environment, list):
            raise PersistenceContractError(CLI_FAILURE_MESSAGE)
        data_dir_values = [
            value.partition("=")[2]
            for value in environment
            if isinstance(value, str) and value.partition("=")[0] == "TMS_BACKEND_DATA_DIR"
        ]
        if data_dir_values != [str(expected_data_dir)]:
            raise PersistenceContractError(CLI_FAILURE_MESSAGE)
        if require_upload_backup:
            environment_map: dict[str, object] = {}
            for value in environment:
                if not isinstance(value, str) or "=" not in value:
                    continue
                name, _, configured_value = value.partition("=")
                if name in environment_map:
                    raise PersistenceContractError(CLI_FAILURE_MESSAGE)
                environment_map[name] = configured_value
            _validate_capture_environment(environment_map)
        _validate_mounts(
            container.get("Mounts"),
            expectations,
            source_key="Source",
            target_key="Destination",
            type_key="Type",
            approved_host_root=approved_host_root,
        )
    except Exception:
        raise PersistenceContractError(CLI_FAILURE_MESSAGE) from None


def validate_backend_persistence(
    compose: Mapping[str, object],
    expected_host_dir: Path,
    expected_container_dir: PurePosixPath,
) -> None:
    validate_compose_persistence(
        compose,
        expected_container_dir,
        (BindMountExpectation(expected_host_dir, expected_container_dir),),
        approved_host_root=expected_host_dir.parent,
    )


def _parse_arguments() -> argparse.Namespace:
    parser = _SanitizedArgumentParser(add_help=False)
    parser.add_argument(
        "--input-kind",
        choices=("prepare", "compose", "inspect"),
        default="compose",
    )
    parser.add_argument("--approved-host-root", required=True)
    parser.add_argument("--expected-host-dir", required=True)
    parser.add_argument("--expected-container-dir", required=True)
    parser.add_argument("--expected-shared-uploads-host-dir")
    parser.add_argument("--expected-image-id")
    parser.add_argument("--require-upload-backup", action="store_true")
    return parser.parse_args()


def main() -> int:
    try:
        arguments = _parse_arguments()
        if arguments.expected_image_id is not None and arguments.input_kind != "inspect":
            raise PersistenceContractError(CLI_FAILURE_MESSAGE)

        expected_data_dir = PurePosixPath(arguments.expected_container_dir)
        approved_host_root = Path(arguments.approved_host_root)
        expectations = [BindMountExpectation(Path(arguments.expected_host_dir), expected_data_dir)]
        if arguments.expected_shared_uploads_host_dir is not None:
            uploads_dir = Path(arguments.expected_shared_uploads_host_dir)
            expectations.extend(
                (
                    BindMountExpectation(uploads_dir, PurePosixPath("/app/data/uploads")),
                    BindMountExpectation(uploads_dir, PurePosixPath("/app/uploads")),
                )
            )

        if arguments.input_kind == "prepare":
            _validate_expectations(expectations, approved_host_root)
            return 0

        document = json.load(sys.stdin)
        if arguments.input_kind == "compose":
            if not isinstance(document, Mapping):
                raise PersistenceContractError(CLI_FAILURE_MESSAGE)
            validate_compose_persistence(
                document,
                expected_data_dir,
                expectations,
                approved_host_root=approved_host_root,
                require_upload_backup=arguments.require_upload_backup,
            )
        else:
            validate_runtime_persistence(
                document,
                expected_data_dir,
                arguments.expected_image_id,
                expectations,
                approved_host_root=approved_host_root,
                require_upload_backup=arguments.require_upload_backup,
            )
    except Exception:
        print(CLI_FAILURE_MESSAGE, file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

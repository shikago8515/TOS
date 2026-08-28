from __future__ import annotations

from contextlib import redirect_stderr
import io
import importlib.util
import json
import os
from pathlib import Path, PurePosixPath
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch


def _load_validator_module() -> object:
    module_path = Path(__file__).with_name("validate-backend-persistence.py")
    spec = importlib.util.spec_from_file_location("validate_backend_persistence", module_path)
    if spec is None or spec.loader is None:
        raise RuntimeError("Unable to load backend persistence validator.")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


validator_module = _load_validator_module()
PersistenceContractError = validator_module.PersistenceContractError
validate_backend_persistence = validator_module.validate_backend_persistence
CLI_FAILURE_MESSAGE = "Backend data persistence preflight failed."


def _validate_compose_persistence(
    compose: object,
    expected_data_dir: PurePosixPath,
    expectations: object,
    approved_host_root: Path | None = None,
) -> None:
    validator = getattr(validator_module, "validate_compose_persistence", None)
    if not callable(validator):
        raise AssertionError("Compose persistence validation API is unavailable.")
    if approved_host_root is None:
        validator(compose, expected_data_dir, expectations)
        return
    try:
        validator(
            compose,
            expected_data_dir,
            expectations,
            approved_host_root=approved_host_root,
        )
    except TypeError as error:
        raise AssertionError("Approved host root validation is unavailable.") from error


def _validate_runtime_persistence(
    containers: object,
    expected_data_dir: PurePosixPath,
    expected_image_id: str | None,
    expectations: object,
    approved_host_root: Path | None = None,
) -> None:
    validator = getattr(validator_module, "validate_runtime_persistence", None)
    if not callable(validator):
        raise AssertionError("Runtime persistence validation API is unavailable.")
    if approved_host_root is None:
        validator(containers, expected_data_dir, expected_image_id, expectations)
        return
    try:
        validator(
            containers,
            expected_data_dir,
            expected_image_id,
            expectations,
            approved_host_root=approved_host_root,
        )
    except TypeError as error:
        raise AssertionError("Approved host root validation is unavailable.") from error


def _bind_mount_expectation(host_dir: Path, container_dir: str) -> object:
    expectation_type = getattr(validator_module, "BindMountExpectation", None)
    if expectation_type is None:
        raise AssertionError("Bind mount expectation API is unavailable.")
    return expectation_type(host_dir, PurePosixPath(container_dir))


def _run_cli(arguments: list[str], document: object) -> tuple[int, str]:
    standard_error = io.StringIO()
    with (
        patch.object(validator_module.sys, "argv", ["validate-backend-persistence.py", *arguments]),
        patch.object(validator_module.sys, "stdin", io.StringIO(json.dumps(document))),
        redirect_stderr(standard_error),
    ):
        return validator_module.main(), standard_error.getvalue()


class BackendPersistenceValidatorTests(unittest.TestCase):
    def _create_public_layout(self, temporary_directory: str) -> tuple[Path, Path, Path]:
        approved_root = Path(temporary_directory) / "TOS"
        backend_dir = approved_root / "data" / "backend"
        uploads_dir = approved_root / "data" / "uploads"
        backend_dir.mkdir(parents=True)
        uploads_dir.mkdir()
        return approved_root, backend_dir, uploads_dir

    def test_accepts_exact_bind_mount_and_environment(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            expected_host_dir = Path(temporary_directory) / "backend"
            expected_host_dir.mkdir()
            compose = {
                "services": {
                    "tos-backend": {
                        "environment": {"TMS_BACKEND_DATA_DIR": "/app/data"},
                        "volumes": [
                            {
                                "type": "bind",
                                "source": str(expected_host_dir),
                                "target": "/app/data",
                            }
                        ],
                    }
                }
            }
            validate_backend_persistence(
                compose,
                expected_host_dir,
                PurePosixPath("/app/data"),
            )

    def test_required_upload_backup_accepts_complete_capture_environment(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            expected_host_dir = Path(temporary_directory) / "backend"
            expected_host_dir.mkdir()
            compose = {
                "services": {
                    "tos-backend": {
                        "environment": {
                            "TMS_BACKEND_DATA_DIR": "/app/data",
                            "TOS_EXCEL_UPLOAD_BACKUP_ENABLED": "true",
                            "TOS_PROCESS_ARTIFACT_MIRROR_ENABLED": "true",
                            "TOS_PROCESS_ARTIFACT_MIRROR_BASE_URL": "https://mirror.example.test",
                            "TOS_PROCESS_ARTIFACT_MIRROR_TOKEN": "private-token",
                            "TOS_PROCESS_ARTIFACT_MIRROR_WRITER_ID": "beijing-site",
                        },
                        "volumes": [
                            {
                                "type": "bind",
                                "source": str(expected_host_dir),
                                "target": "/app/data",
                            }
                        ],
                    }
                }
            }

            validator_module.validate_compose_persistence(
                compose,
                PurePosixPath("/app/data"),
                (
                    _bind_mount_expectation(expected_host_dir, "/app/data"),
                ),
                require_upload_backup=True,
            )

    def test_required_upload_backup_rejects_missing_flag_or_mirror_destination(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            expected_host_dir = Path(temporary_directory) / "backend"
            expected_host_dir.mkdir()
            backend = {
                "environment": {"TMS_BACKEND_DATA_DIR": "/app/data"},
                "volumes": [
                    {
                        "type": "bind",
                        "source": str(expected_host_dir),
                        "target": "/app/data",
                    }
                ],
            }
            expectations = (_bind_mount_expectation(expected_host_dir, "/app/data"),)

            with self.assertRaises(PersistenceContractError):
                validator_module.validate_compose_persistence(
                    {"services": {"tos-backend": backend}},
                    PurePosixPath("/app/data"),
                    expectations,
                    require_upload_backup=True,
                )

            backend["environment"] = {
                "TMS_BACKEND_DATA_DIR": "/app/data",
                "TOS_EXCEL_UPLOAD_BACKUP_ENABLED": "true",
                "TOS_PROCESS_ARTIFACT_MIRROR_ENABLED": "true",
            }
            with self.assertRaises(PersistenceContractError):
                validator_module.validate_compose_persistence(
                    {"services": {"tos-backend": backend}},
                    PurePosixPath("/app/data"),
                    expectations,
                    require_upload_backup=True,
                )

    def test_rejects_named_volume_wrong_source_and_missing_environment(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            expected_host_dir = Path(temporary_directory) / "backend"
            unexpected_host_dir = Path(temporary_directory) / "unexpected"
            expected_host_dir.mkdir()
            unexpected_host_dir.mkdir()
            invalid_configs = (
                {"environment": {}, "volumes": []},
                {
                    "environment": {"TMS_BACKEND_DATA_DIR": "/app/data"},
                    "volumes": [{"type": "volume", "source": "agent-data", "target": "/app/data"}],
                },
                {
                    "environment": {"TMS_BACKEND_DATA_DIR": "/app/data"},
                    "volumes": [
                        {"type": "bind", "source": str(unexpected_host_dir), "target": "/app/data"}
                    ],
                },
            )
            for service in invalid_configs:
                with self.subTest(service=service), self.assertRaises(PersistenceContractError):
                    validate_backend_persistence(
                        {"services": {"tos-backend": service}},
                        expected_host_dir,
                        PurePosixPath("/app/data"),
                    )

    def test_rejects_bind_mount_source_with_dangling_symbolic_link(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            expected_host_dir = Path(temporary_directory) / "backend"
            expected_host_dir.mkdir()
            dangling_link = Path(temporary_directory) / "dangling"
            missing_target = Path(temporary_directory) / "missing-target"
            try:
                dangling_link.symlink_to(missing_target, target_is_directory=True)
            except OSError as error:
                self.skipTest(f"无法创建悬空符号链接：{error}")

            compose = {
                "services": {
                    "tos-backend": {
                        "environment": {"TMS_BACKEND_DATA_DIR": "/app/data"},
                        "volumes": [
                            {
                                "type": "bind",
                                "source": str(dangling_link),
                                "target": "/app/data",
                            }
                        ],
                    }
                }
            }

            with self.assertRaisesRegex(PersistenceContractError, CLI_FAILURE_MESSAGE):
                validate_backend_persistence(
                    compose,
                    expected_host_dir,
                    PurePosixPath("/app/data"),
                )

    def test_rejects_bind_mount_source_with_resolution_loop_error(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            expected_host_dir = Path(temporary_directory) / "backend"
            expected_host_dir.mkdir()
            loop_path = Path(temporary_directory) / "loop"
            compose = {
                "services": {
                    "tos-backend": {
                        "environment": {"TMS_BACKEND_DATA_DIR": "/app/data"},
                        "volumes": [
                            {
                                "type": "bind",
                                "source": str(loop_path),
                                "target": "/app/data",
                            }
                        ],
                    }
                }
            }

            original_resolve = validator_module.Path.resolve

            def resolve_with_loop_error(path: Path, *, strict: bool) -> Path:
                if path == loop_path:
                    raise RuntimeError("symbolic link loop")
                return original_resolve(path, strict=strict)

            with patch.object(validator_module.Path, "resolve", side_effect=resolve_with_loop_error):
                with self.assertRaises(PersistenceContractError):
                    validate_backend_persistence(
                        compose,
                        expected_host_dir,
                        PurePosixPath("/app/data"),
                    )

    def test_rejects_runtime_path_resolution_error(self) -> None:
        compose = {
            "services": {
                "tos-backend": {
                    "environment": {"TMS_BACKEND_DATA_DIR": "/app/data"},
                    "volumes": [
                        {"type": "bind", "source": "/app/data", "target": "/app/data"}
                    ],
                }
            }
        }
        with patch.object(validator_module.Path, "resolve", side_effect=RuntimeError):
            with self.assertRaises(PersistenceContractError):
                validate_backend_persistence(
                    compose,
                    Path("/app/data"),
                    PurePosixPath("/app/data"),
                )

    def test_cli_missing_arguments_returns_sanitized_error(self) -> None:
        standard_error = io.StringIO()
        with (
            patch.object(validator_module.sys, "argv", ["validate-backend-persistence.py"]),
            redirect_stderr(standard_error),
        ):
            exit_code = validator_module.main()

        self.assertEqual(2, exit_code)
        self.assertEqual(f"{CLI_FAILURE_MESSAGE}\n", standard_error.getvalue())

    def test_cli_requires_an_explicit_approved_host_root(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            backend_dir = Path(temporary_directory) / "backend"
            backend_dir.mkdir()
            exit_code, standard_error = _run_cli(
                [
                    "--expected-host-dir",
                    str(backend_dir),
                    "--expected-container-dir",
                    "/app/data",
                ],
                {
                    "services": {
                        "tos-backend": {
                            "environment": {"TMS_BACKEND_DATA_DIR": "/app/data"},
                            "volumes": [
                                {
                                    "type": "bind",
                                    "source": str(backend_dir),
                                    "target": "/app/data",
                                }
                            ],
                        }
                    }
                },
            )

            self.assertEqual(2, exit_code)
            self.assertEqual(f"{CLI_FAILURE_MESSAGE}\n", standard_error)

    def test_cli_prepare_rejects_missing_public_host_directories_without_side_effects(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            approved_root = Path(temporary_directory) / "TOS"
            backend_dir = approved_root / "data" / "backend"
            uploads_dir = approved_root / "data" / "uploads"
            approved_root.mkdir()

            exit_code, standard_error = _run_cli(
                [
                    "--input-kind",
                    "prepare",
                    "--approved-host-root",
                    str(approved_root),
                    "--expected-host-dir",
                    str(backend_dir),
                    "--expected-container-dir",
                    "/app/data",
                    "--expected-shared-uploads-host-dir",
                    str(uploads_dir),
                ],
                {},
            )

            self.assertEqual(2, exit_code)
            self.assertEqual(f"{CLI_FAILURE_MESSAGE}\n", standard_error)
            self.assertFalse((approved_root / "data").exists())
            self.assertFalse(backend_dir.exists())
            self.assertFalse(uploads_dir.exists())

    def test_cli_prepare_root_rename_race_is_rejected_without_escaped_leaf(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            approved_root = Path(temporary_directory) / "TOS"
            renamed_root = Path(temporary_directory) / "renamed-TOS"
            expected_host_dir = approved_root / "escaped-leaf"
            approved_root.mkdir()
            original_validate_tree = validator_module._validate_real_directory_tree
            root_was_renamed = False

            def validate_tree_during_root_rename(path: Path) -> Path:
                nonlocal root_was_renamed
                if path == expected_host_dir and not root_was_renamed:
                    approved_root.rename(renamed_root)
                    approved_root.mkdir()
                    root_was_renamed = True
                return original_validate_tree(path)

            with patch.object(
                validator_module,
                "_validate_real_directory_tree",
                side_effect=validate_tree_during_root_rename,
            ):
                exit_code, standard_error = _run_cli(
                    [
                        "--input-kind",
                        "prepare",
                        "--approved-host-root",
                        str(approved_root),
                        "--expected-host-dir",
                        str(expected_host_dir),
                        "--expected-container-dir",
                        "/app/data",
                    ],
                    {},
                )

            self.assertTrue(root_was_renamed)
            self.assertEqual(2, exit_code)
            self.assertEqual(f"{CLI_FAILURE_MESSAGE}\n", standard_error)
            self.assertFalse((approved_root / "escaped-leaf").exists())
            self.assertFalse((renamed_root / "escaped-leaf").exists())

    def test_cli_prepare_does_not_create_missing_leaf_through_external_symlink(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            approved_root = Path(temporary_directory) / "TOS"
            outside_dir = Path(temporary_directory) / "outside"
            approved_root.mkdir()
            outside_dir.mkdir()
            external_link = approved_root / "external"
            try:
                external_link.symlink_to(outside_dir, target_is_directory=True)
            except OSError as error:
                self.skipTest(f"无法创建目录符号链接：{error}")

            outside_leaf = outside_dir / "missing-leaf"
            exit_code, standard_error = _run_cli(
                [
                    "--input-kind",
                    "prepare",
                    "--approved-host-root",
                    str(approved_root),
                    "--expected-host-dir",
                    str(external_link / "missing-leaf"),
                    "--expected-container-dir",
                    "/app/data",
                ],
                {},
            )

            self.assertEqual(2, exit_code)
            self.assertEqual(f"{CLI_FAILURE_MESSAGE}\n", standard_error)
            self.assertFalse(outside_leaf.exists())

    def test_accepts_public_server_compose_with_three_bind_mounts(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            approved_root, backend_dir, uploads_dir = self._create_public_layout(
                temporary_directory
            )
            compose = {
                "services": {
                    "tos-backend": {
                        "environment": {"TMS_BACKEND_DATA_DIR": "/app/data"},
                        "volumes": [
                            {"type": "bind", "source": str(backend_dir), "target": "/app/data"},
                            {
                                "type": "bind",
                                "source": str(uploads_dir),
                                "target": "/app/data/uploads",
                            },
                            {"type": "bind", "source": str(uploads_dir), "target": "/app/uploads"},
                        ],
                    }
                }
            }

            _validate_compose_persistence(
                compose,
                PurePosixPath("/app/data"),
                (
                    _bind_mount_expectation(backend_dir, "/app/data"),
                    _bind_mount_expectation(uploads_dir, "/app/data/uploads"),
                    _bind_mount_expectation(uploads_dir, "/app/uploads"),
                ),
                approved_root,
            )

    def test_rejects_expected_host_directory_outside_approved_root(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            approved_root = Path(temporary_directory) / "TOS"
            approved_root.mkdir()
            outside_dir = Path(temporary_directory) / "outside"
            outside_dir.mkdir()
            compose = {
                "services": {
                    "tos-backend": {
                        "environment": {"TMS_BACKEND_DATA_DIR": "/app/data"},
                        "volumes": [
                            {"type": "bind", "source": str(outside_dir), "target": "/app/data"}
                        ],
                    }
                }
            }

            with self.assertRaisesRegex(PersistenceContractError, CLI_FAILURE_MESSAGE):
                _validate_compose_persistence(
                    compose,
                    PurePosixPath("/app/data"),
                    (_bind_mount_expectation(outside_dir, "/app/data"),),
                    approved_root,
                )

    def test_rejects_non_directory_or_reparse_component_in_approved_host_paths(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            approved_root, backend_dir, _ = self._create_public_layout(temporary_directory)
            compose = {
                "services": {
                    "tos-backend": {
                        "environment": {"TMS_BACKEND_DATA_DIR": "/app/data"},
                        "volumes": [
                            {"type": "bind", "source": str(backend_dir), "target": "/app/data"}
                        ],
                    }
                }
            }
            original_lstat = validator_module.Path.lstat
            reparse_component = approved_root / "data"

            def lstat_with_reparse(path: Path) -> object:
                result = original_lstat(path)
                if path == reparse_component:
                    return SimpleNamespace(
                        st_mode=result.st_mode,
                        st_file_attributes=getattr(
                            os.stat_result,
                            "FILE_ATTRIBUTE_REPARSE_POINT",
                            0x400,
                        ),
                    )
                return result

            with patch.object(validator_module.Path, "lstat", side_effect=lstat_with_reparse):
                with self.assertRaisesRegex(PersistenceContractError, CLI_FAILURE_MESSAGE):
                    _validate_compose_persistence(
                        compose,
                        PurePosixPath("/app/data"),
                        (_bind_mount_expectation(backend_dir, "/app/data"),),
                        approved_root,
                    )

            not_directory = approved_root / "not-a-directory"
            not_directory.write_text("fixture", encoding="utf-8")
            invalid_compose = {
                "services": {
                    "tos-backend": {
                        "environment": {"TMS_BACKEND_DATA_DIR": "/app/data"},
                        "volumes": [
                            {
                                "type": "bind",
                                "source": str(not_directory),
                                "target": "/app/data",
                            }
                        ],
                    }
                }
            }
            with self.assertRaisesRegex(PersistenceContractError, CLI_FAILURE_MESSAGE):
                _validate_compose_persistence(
                    invalid_compose,
                    PurePosixPath("/app/data"),
                    (_bind_mount_expectation(not_directory, "/app/data"),),
                    approved_root,
                )

    def test_rejects_shared_mode_when_backend_and_uploads_resolve_to_same_directory(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            approved_root, backend_dir, _ = self._create_public_layout(temporary_directory)
            compose = {
                "services": {
                    "tos-backend": {
                        "environment": {"TMS_BACKEND_DATA_DIR": "/app/data"},
                        "volumes": [
                            {"type": "bind", "source": str(backend_dir), "target": "/app/data"},
                            {
                                "type": "bind",
                                "source": str(backend_dir),
                                "target": "/app/data/uploads",
                            },
                            {"type": "bind", "source": str(backend_dir), "target": "/app/uploads"},
                        ],
                    }
                }
            }

            with self.assertRaisesRegex(PersistenceContractError, CLI_FAILURE_MESSAGE):
                _validate_compose_persistence(
                    compose,
                    PurePosixPath("/app/data"),
                    (
                        _bind_mount_expectation(backend_dir, "/app/data"),
                        _bind_mount_expectation(backend_dir, "/app/data/uploads"),
                        _bind_mount_expectation(backend_dir, "/app/uploads"),
                    ),
                    approved_root,
                )

    def test_rejects_compose_extra_mounts_that_overlap_public_targets(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            approved_root, backend_dir, uploads_dir = self._create_public_layout(
                temporary_directory
            )
            expectations = (
                _bind_mount_expectation(backend_dir, "/app/data"),
                _bind_mount_expectation(uploads_dir, "/app/data/uploads"),
                _bind_mount_expectation(uploads_dir, "/app/uploads"),
            )
            required_mounts = [
                {"type": "bind", "source": str(backend_dir), "target": "/app/data"},
                {"type": "bind", "source": str(uploads_dir), "target": "/app/data/uploads"},
                {"type": "bind", "source": str(uploads_dir), "target": "/app/uploads"},
            ]
            overlapping_mounts = (
                {"type": "volume", "source": "app-root", "target": "/app"},
                {"type": "volume", "source": "agent-data", "target": "/app/data/tos-agent"},
                {
                    "type": "volume",
                    "source": "nested-uploads",
                    "target": "/app/data/uploads/nested",
                },
                {"type": "bind", "source": str(uploads_dir), "target": "/app/uploads/nested"},
            )

            for extra_mount in overlapping_mounts:
                with self.subTest(extra_mount=extra_mount), self.assertRaisesRegex(
                    PersistenceContractError, CLI_FAILURE_MESSAGE
                ):
                    _validate_compose_persistence(
                        {
                            "services": {
                                "tos-backend": {
                                    "environment": {"TMS_BACKEND_DATA_DIR": "/app/data"},
                                    "volumes": [*required_mounts, extra_mount],
                                }
                            }
                        },
                        PurePosixPath("/app/data"),
                        expectations,
                        approved_root,
                    )

            _validate_compose_persistence(
                {
                    "services": {
                        "tos-backend": {
                            "environment": {"TMS_BACKEND_DATA_DIR": "/app/data"},
                            "volumes": [
                                *required_mounts,
                                {"type": "volume", "source": "cache", "target": "/cache"},
                            ],
                        }
                    }
                },
                PurePosixPath("/app/data"),
                expectations,
                approved_root,
            )

    def test_rejects_compose_when_uploads_mount_is_missing(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            backend_dir = Path(temporary_directory) / "backend"
            uploads_dir = Path(temporary_directory) / "uploads"
            backend_dir.mkdir()
            uploads_dir.mkdir()
            compose = {
                "services": {
                    "tos-backend": {
                        "environment": {"TMS_BACKEND_DATA_DIR": "/app/data"},
                        "volumes": [
                            {"type": "bind", "source": str(backend_dir), "target": "/app/data"},
                            {
                                "type": "bind",
                                "source": str(uploads_dir),
                                "target": "/app/data/uploads",
                            },
                        ],
                    }
                }
            }

            with self.assertRaisesRegex(PersistenceContractError, CLI_FAILURE_MESSAGE):
                _validate_compose_persistence(
                    compose,
                    PurePosixPath("/app/data"),
                    (
                        _bind_mount_expectation(backend_dir, "/app/data"),
                        _bind_mount_expectation(uploads_dir, "/app/data/uploads"),
                        _bind_mount_expectation(uploads_dir, "/app/uploads"),
                    ),
                )

    def test_rejects_compose_when_expected_target_is_duplicated(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            backend_dir = Path(temporary_directory) / "backend"
            backend_dir.mkdir()
            compose = {
                "services": {
                    "tos-backend": {
                        "environment": {"TMS_BACKEND_DATA_DIR": "/app/data"},
                        "volumes": [
                            {"type": "bind", "source": str(backend_dir), "target": "/app/data"},
                            {"type": "bind", "source": str(backend_dir), "target": "/app/data"},
                        ],
                    }
                }
            }

            with self.assertRaisesRegex(PersistenceContractError, CLI_FAILURE_MESSAGE):
                _validate_compose_persistence(
                    compose,
                    PurePosixPath("/app/data"),
                    (_bind_mount_expectation(backend_dir, "/app/data"),),
                )

    def test_rejects_compose_non_bind_mount_for_expected_target(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            backend_dir = Path(temporary_directory) / "backend"
            backend_dir.mkdir()
            compose = {
                "services": {
                    "tos-backend": {
                        "environment": {"TMS_BACKEND_DATA_DIR": "/app/data"},
                        "volumes": [
                            {"type": "volume", "source": str(backend_dir), "target": "/app/data"}
                        ],
                    }
                }
            }

            with self.assertRaisesRegex(PersistenceContractError, CLI_FAILURE_MESSAGE):
                _validate_compose_persistence(
                    compose,
                    PurePosixPath("/app/data"),
                    (_bind_mount_expectation(backend_dir, "/app/data"),),
                )

    def test_rejects_compose_missing_or_unresolvable_mount_source(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            backend_dir = Path(temporary_directory) / "backend"
            backend_dir.mkdir()
            missing_source = Path(temporary_directory) / "missing"
            compose = {
                "services": {
                    "tos-backend": {
                        "environment": {"TMS_BACKEND_DATA_DIR": "/app/data"},
                        "volumes": [
                            {"type": "bind", "source": str(missing_source), "target": "/app/data"}
                        ],
                    }
                }
            }

            with self.assertRaisesRegex(PersistenceContractError, CLI_FAILURE_MESSAGE):
                _validate_compose_persistence(
                    compose,
                    PurePosixPath("/app/data"),
                    (_bind_mount_expectation(backend_dir, "/app/data"),),
                )

    def test_accepts_single_runtime_inspect_with_expected_image(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            approved_root, backend_dir, uploads_dir = self._create_public_layout(
                temporary_directory
            )
            containers = [
                {
                    "Image": "sha256:expected",
                    "Config": {"Env": ["TMS_BACKEND_DATA_DIR=/app/data", "OTHER=value"]},
                    "Mounts": [
                        {"Type": "bind", "Source": str(backend_dir), "Destination": "/app/data"},
                        {
                            "Type": "bind",
                            "Source": str(uploads_dir),
                            "Destination": "/app/data/uploads",
                        },
                        {"Type": "bind", "Source": str(uploads_dir), "Destination": "/app/uploads"},
                    ],
                }
            ]

            _validate_runtime_persistence(
                containers,
                PurePosixPath("/app/data"),
                "sha256:expected",
                (
                    _bind_mount_expectation(backend_dir, "/app/data"),
                    _bind_mount_expectation(uploads_dir, "/app/data/uploads"),
                    _bind_mount_expectation(uploads_dir, "/app/uploads"),
                ),
                approved_root,
            )

    def test_rejects_runtime_extra_named_volume_below_public_data_mount(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            approved_root, backend_dir, uploads_dir = self._create_public_layout(
                temporary_directory
            )
            containers = [
                {
                    "Image": "sha256:expected",
                    "Config": {"Env": ["TMS_BACKEND_DATA_DIR=/app/data"]},
                    "Mounts": [
                        {"Type": "bind", "Source": str(backend_dir), "Destination": "/app/data"},
                        {
                            "Type": "bind",
                            "Source": str(uploads_dir),
                            "Destination": "/app/data/uploads",
                        },
                        {"Type": "bind", "Source": str(uploads_dir), "Destination": "/app/uploads"},
                        {
                            "Type": "volume",
                            "Source": "shadow-agent-data",
                            "Destination": "/app/data/tos-agent",
                        },
                    ],
                }
            ]

            with self.assertRaisesRegex(PersistenceContractError, CLI_FAILURE_MESSAGE):
                _validate_runtime_persistence(
                    containers,
                    PurePosixPath("/app/data"),
                    "sha256:expected",
                    (
                        _bind_mount_expectation(backend_dir, "/app/data"),
                        _bind_mount_expectation(uploads_dir, "/app/data/uploads"),
                        _bind_mount_expectation(uploads_dir, "/app/uploads"),
                    ),
                    approved_root,
                )

    def test_rejects_runtime_with_invalid_shape_environment_or_image(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            backend_dir = Path(temporary_directory) / "backend"
            backend_dir.mkdir()
            expected = (_bind_mount_expectation(backend_dir, "/app/data"),)
            valid_container = {
                "Image": "sha256:expected",
                "Config": {"Env": ["TMS_BACKEND_DATA_DIR=/app/data"]},
                "Mounts": [{"Type": "bind", "Source": str(backend_dir), "Destination": "/app/data"}],
            }
            invalid_containers = (
                [],
                [valid_container, valid_container],
                [{**valid_container, "Config": {"Env": ["TMS_BACKEND_DATA_DIR=/wrong"]}}],
                [
                    {
                        **valid_container,
                        "Config": {
                            "Env": [
                                "TMS_BACKEND_DATA_DIR=/app/data",
                                "TMS_BACKEND_DATA_DIR=/app/data",
                            ]
                        },
                    }
                ],
                [{**valid_container, "Image": "sha256:wrong"}],
            )

            for containers in invalid_containers:
                with self.subTest(containers=containers), self.assertRaisesRegex(
                    PersistenceContractError, CLI_FAILURE_MESSAGE
                ):
                    _validate_runtime_persistence(
                        containers,
                        PurePosixPath("/app/data"),
                        "sha256:expected",
                        expected,
                    )

    def test_cli_accepts_compose_with_shared_uploads_mounts(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            backend_dir = Path(temporary_directory) / "backend"
            uploads_dir = Path(temporary_directory) / "uploads"
            backend_dir.mkdir()
            uploads_dir.mkdir()
            compose = {
                "services": {
                    "tos-backend": {
                        "environment": {"TMS_BACKEND_DATA_DIR": "/app/data"},
                        "volumes": [
                            {"type": "bind", "source": str(backend_dir), "target": "/app/data"},
                            {
                                "type": "bind",
                                "source": str(uploads_dir),
                                "target": "/app/data/uploads",
                            },
                            {"type": "bind", "source": str(uploads_dir), "target": "/app/uploads"},
                        ],
                    }
                }
            }

            exit_code, standard_error = _run_cli(
                [
                    "--expected-host-dir",
                    str(backend_dir),
                    "--approved-host-root",
                    temporary_directory,
                    "--expected-container-dir",
                    "/app/data",
                    "--expected-shared-uploads-host-dir",
                    str(uploads_dir),
                ],
                compose,
            )

            self.assertEqual(0, exit_code)
            self.assertEqual("", standard_error)

    def test_cli_accepts_runtime_inspect_with_expected_image(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            backend_dir = Path(temporary_directory) / "backend"
            backend_dir.mkdir()
            containers = [
                {
                    "Image": "sha256:expected",
                    "Config": {"Env": ["TMS_BACKEND_DATA_DIR=/app/data"]},
                    "Mounts": [
                        {"Type": "bind", "Source": str(backend_dir), "Destination": "/app/data"}
                    ],
                }
            ]

            exit_code, standard_error = _run_cli(
                [
                    "--input-kind",
                    "inspect",
                    "--approved-host-root",
                    temporary_directory,
                    "--expected-host-dir",
                    str(backend_dir),
                    "--expected-container-dir",
                    "/app/data",
                    "--expected-image-id",
                    "sha256:expected",
                ],
                containers,
            )

            self.assertEqual(0, exit_code)
            self.assertEqual("", standard_error)

    def test_cli_rejects_invalid_input_kind_combinations_with_fixed_message(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            backend_dir = Path(temporary_directory) / "backend"
            backend_dir.mkdir()
            compose = {
                "services": {
                    "tos-backend": {
                        "environment": {"TMS_BACKEND_DATA_DIR": "/app/data"},
                        "volumes": [
                            {"type": "bind", "source": str(backend_dir), "target": "/app/data"}
                        ],
                    }
                }
            }

            exit_code, standard_error = _run_cli(
                [
                    "--expected-host-dir",
                    str(backend_dir),
                    "--approved-host-root",
                    temporary_directory,
                    "--expected-container-dir",
                    "/app/data",
                    "--expected-image-id",
                    "sha256:expected",
                ],
                compose,
            )

            self.assertEqual(2, exit_code)
            self.assertEqual(f"{CLI_FAILURE_MESSAGE}\n", standard_error)

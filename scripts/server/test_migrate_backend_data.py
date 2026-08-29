from __future__ import annotations

import builtins
import contextlib
import io
import importlib.util
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock


def load_migration_module() -> object:
    module_path = Path(__file__).with_name("migrate-backend-data.py")
    specification = importlib.util.spec_from_file_location("migrate_backend_data", module_path)
    if specification is None or specification.loader is None:
        raise RuntimeError("Unable to load backend data migration module.")
    module = importlib.util.module_from_spec(specification)
    sys.modules[specification.name] = module
    specification.loader.exec_module(module)
    return module


MIGRATION_MODULE = load_migration_module()
MigrationBoundaryError = MIGRATION_MODULE.MigrationBoundaryError
MigrationInventory = MIGRATION_MODULE.MigrationInventory
MigrationStateError = MIGRATION_MODULE.MigrationStateError
assert_safe_empty_target = MIGRATION_MODULE.assert_safe_empty_target
build_tree_digest = MIGRATION_MODULE.build_tree_digest
copy_backend_data = MIGRATION_MODULE.copy_backend_data
inventory_backend_data = MIGRATION_MODULE.inventory_backend_data
main = MIGRATION_MODULE.main


def _run_with_local_write_probe(implementation: object, *args: object) -> object:
    if not callable(implementation):
        raise AssertionError("migration implementation is not callable")
    if os.name == "nt":
        return implementation(*args)

    def local_write_probe(directory: Path, *_args: object) -> None:
        MIGRATION_MODULE._write_probe_as_current_user(directory)

    with mock.patch.object(
        MIGRATION_MODULE,
        "_run_write_probe",
        side_effect=local_write_probe,
    ):
        return implementation(*args)


def verify_and_publish_backend_data(
    root: Path,
    migration_id: str,
    run_command: object,
) -> object:
    return _run_with_local_write_probe(
        MIGRATION_MODULE.verify_and_publish_backend_data,
        root,
        migration_id,
        run_command,
    )


def merge_staged_uploads(backend_root: Path, uploads_root: Path) -> object:
    implementation = getattr(MIGRATION_MODULE, "merge_staged_uploads", None)
    if not callable(implementation):
        raise AssertionError("merge_staged_uploads is not implemented")
    return implementation(backend_root, uploads_root)


def publish_staged_directories(
    root: Path,
    migration_id: str,
    rename_path: object,
) -> None:
    implementation = getattr(MIGRATION_MODULE, "publish_staged_directories", None)
    if not callable(implementation):
        raise AssertionError("publish_staged_directories is not implemented")
    _run_with_local_write_probe(implementation, root, migration_id, rename_path)


class BackendDataMigrationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary_directory.name) / "TOS"
        self.root.mkdir()
        (self.root / "data").mkdir()
        self.source = self.root / "source"
        self.source.mkdir()
        self.target = self.root / "data" / "backend"
        root_metadata = self.root.stat()
        self.owner_uid = root_metadata.st_uid
        self.owner_gid = root_metadata.st_gid

    def tearDown(self) -> None:
        for attempt in range(3):
            try:
                self.temporary_directory.cleanup()
                return
            except OSError as error:
                # Windows 偶发在递归删除目录项后短暂返回 ERROR_DIR_NOT_EMPTY；
                # 只重试该错误，真实权限/句柄/残留问题仍会让测试失败。
                if os.name != "nt" or error.winerror != 145 or attempt == 2:
                    raise

    def _prepare_capacity_state(
        self,
        *,
        migration_id: str = "migration-001",
        container_id: str = "container-001",
        payload: object | None = None,
        mode: int = 0o600,
    ) -> Path:
        state_directory = self.root / "state" / "migrations" / migration_id
        state_directory.mkdir(parents=True, exist_ok=True)
        state_directory.chmod(0o700)
        capacity_path = state_directory / "capacity.json"
        snapshot = payload
        if snapshot is None:
            snapshot = {
                "container_id": container_id,
                "migration_id": migration_id,
                "owner_gid": self.owner_gid,
                "owner_uid": self.owner_uid,
                "required_bytes": 1_073_741_824,
                "required_inodes": 0,
                "source_usage": {"file_count": 0, "total_bytes": 0},
            }
        capacity_path.write_text(json.dumps(snapshot, sort_keys=True), encoding="utf-8")
        capacity_path.chmod(mode)
        self._prepare_phase_state(migration_id=migration_id, container_id=container_id)
        return capacity_path

    def _prepare_phase_state(
        self,
        *,
        migration_id: str = "migration-001",
        container_id: str = "container-001",
        image_id: str = "sha256:image-001",
        payload: object | None = None,
        mode: int = 0o600,
    ) -> Path:
        state_directory = self.root / "state" / "migrations" / migration_id
        state_directory.mkdir(parents=True, exist_ok=True)
        state_directory.chmod(0o700)
        capacity_path = state_directory / "capacity.json"
        if not capacity_path.exists():
            capacity_path.write_text(
                json.dumps(
                    {
                        "container_id": container_id,
                        "migration_id": migration_id,
                        "owner_gid": self.owner_gid,
                        "owner_uid": self.owner_uid,
                        "required_bytes": 1_073_741_824,
                        "required_inodes": 0,
                        "source_usage": {"file_count": 0, "total_bytes": 0},
                    },
                    sort_keys=True,
                ),
                encoding="utf-8",
            )
            capacity_path.chmod(0o600)
        phase_path = state_directory / "phase.json"
        phase_payload = payload
        if phase_payload is None:
            phase_payload = {
                "migration_id": migration_id,
                "phase": "source_stopped",
                "recorded_at": "2026-08-21T00:00:00+00:00",
                "container_id": container_id,
                "image_id": image_id,
                "result": "succeeded",
            }
        phase_path.write_text(json.dumps(phase_payload, sort_keys=True), encoding="utf-8")
        phase_path.chmod(mode)
        return phase_path

    def _prepare_verifying_phase_state(
        self,
        *,
        migration_id: str = "migration-001",
        container_id: str = "container-001",
        image_id: str = "sha256:image-001",
        mode: int = 0o600,
    ) -> Path:
        return self._prepare_phase_state(
            migration_id=migration_id,
            container_id=container_id,
            image_id=image_id,
            mode=mode,
            payload={
                "migration_id": migration_id,
                "phase": "verifying",
                "recorded_at": "2026-08-21T00:01:00+00:00",
                "container_id": container_id,
                "image_id": image_id,
                "result": "in_progress",
            },
        )

    def _capacity_patches(self, *, free_bytes: int, free_inodes: int) -> contextlib.ExitStack:
        stack = contextlib.ExitStack()
        stack.enter_context(
            mock.patch.object(
                MIGRATION_MODULE.shutil,
                "disk_usage",
                return_value=SimpleNamespace(free=free_bytes),
            )
        )
        stack.enter_context(
            mock.patch.object(
                MIGRATION_MODULE.os,
                "statvfs",
                create=True,
                return_value=SimpleNamespace(f_favail=free_inodes),
            )
        )
        return stack

    def _copy_command_parts(self, command: list[str]) -> tuple[str, Path]:
        self.assertEqual(command[:3], ["docker", "cp", "--archive"])
        self.assertEqual(len(command), 5)
        return command[3], Path(command[4])

    def _prepare_staging_data(self, *, migration_id: str = "migration-001") -> Path:
        staging_root = self.root / "state" / "migrations" / migration_id / "staging"
        (staging_root / "backend").mkdir(parents=True)
        (staging_root / "uploads").mkdir()
        (staging_root / "backend" / "state.sqlite3").write_bytes(b"database")
        (staging_root / "uploads" / "input.xlsx").write_bytes(b"workbook")
        capacity_path = staging_root.parent / "capacity.json"
        if capacity_path.is_file() and not (staging_root.parent / "attempt.json").exists():
            capacity_payload = json.loads(capacity_path.read_text(encoding="utf-8"))
            container_id = capacity_payload.get("container_id")
            if isinstance(container_id, str):
                snapshot = MIGRATION_MODULE._load_capacity_snapshot(
                    self.root,
                    migration_id,
                    container_id,
                )
                if snapshot is not None:
                    phase_name = "source_stopped"
                    phase_path = staging_root.parent / "phase.json"
                    if phase_path.is_file():
                        phase_payload = json.loads(phase_path.read_text(encoding="utf-8"))
                        if isinstance(phase_payload, dict) and isinstance(
                            phase_payload.get("phase"), str
                        ):
                            phase_name = phase_payload["phase"]
                    attempt = MIGRATION_MODULE._new_attempt_record(
                        migration_id,
                        container_id,
                        snapshot,
                    )
                    MIGRATION_MODULE._write_attempt_record(
                        self.root,
                        migration_id,
                        attempt,
                    )
                    staging_digest = MIGRATION_MODULE._digest_pair(staging_root)
                    if phase_name == "verifying":
                        verification_root = staging_root.parent / "verification"
                        shutil.copytree(staging_root, verification_root)
                        MIGRATION_MODULE._replace_attempt_record(
                            self.root,
                            migration_id,
                            attempt,
                            phase="ready_to_publish",
                            topology="staging_verification",
                            staging=staging_digest,
                            verification=staging_digest,
                            merged=staging_digest,
                        )
                    else:
                        MIGRATION_MODULE._replace_attempt_record(
                            self.root,
                            migration_id,
                            attempt,
                            phase="staged",
                            topology="staging",
                            staging=staging_digest,
                        )
        return staging_root

    def _snapshot_tree(self, root: Path) -> tuple[tuple[str, str, bytes | None], ...]:
        snapshot: list[tuple[str, str, bytes | None]] = []
        for entry in sorted(root.rglob("*"), key=lambda path: path.relative_to(root).as_posix()):
            relative_path = entry.relative_to(root).as_posix()
            if entry.is_symlink():
                snapshot.append((relative_path, "symlink", None))
            elif entry.is_dir():
                snapshot.append((relative_path, "directory", None))
            elif entry.is_file():
                snapshot.append((relative_path, "file", entry.read_bytes()))
            else:
                snapshot.append((relative_path, "special", None))
        return tuple(snapshot)

    def _mutate_after_initial_upload_scan(
        self, mutation: object
    ) -> mock._patch:
        real_scan = MIGRATION_MODULE._scan_upload_tree
        scan_count = 0

        def scan_then_mutate(*args: object, **kwargs: object) -> object:
            nonlocal scan_count
            manifest = real_scan(*args, **kwargs)
            scan_count += 1
            if scan_count == 2:
                mutation()
            return manifest

        return mock.patch.object(
            MIGRATION_MODULE,
            "_scan_upload_tree",
            side_effect=scan_then_mutate,
        )

    def test_capacity_formulas_include_exact_double_copy_and_rounded_margin(self) -> None:
        self.assertTrue(hasattr(MIGRATION_MODULE, "SourceUsage"))
        self.assertTrue(hasattr(MIGRATION_MODULE, "required_free_bytes"))
        self.assertTrue(hasattr(MIGRATION_MODULE, "required_free_inodes"))

        small_usage = MIGRATION_MODULE.SourceUsage(total_bytes=6, file_count=6)
        large_usage = MIGRATION_MODULE.SourceUsage(total_bytes=5_368_709_121, file_count=1)
        self.assertEqual(MIGRATION_MODULE.required_free_bytes(small_usage), 1_073_741_836)
        self.assertEqual(MIGRATION_MODULE.required_free_bytes(large_usage), 11_811_160_067)
        self.assertEqual(MIGRATION_MODULE.required_free_inodes(small_usage), 14)
        self.assertEqual(MIGRATION_MODULE.required_free_inodes(large_usage), 3)

    def test_digest_is_stable_for_same_tree(self) -> None:
        comparison = self.root / "comparison"
        (self.source / "nested").mkdir(parents=True)
        (self.source / "nested" / "b.txt").write_bytes(b"beta")
        (self.source / "a.txt").write_bytes(b"alpha")
        (comparison / "nested").mkdir(parents=True)
        (comparison / "a.txt").write_bytes(b"alpha")
        (comparison / "nested" / "b.txt").write_bytes(b"beta")

        self.assertEqual(build_tree_digest(self.source), build_tree_digest(comparison))
        (comparison / "nested" / "b.txt").write_bytes(b"changed")
        self.assertNotEqual(build_tree_digest(self.source), build_tree_digest(comparison))
        (comparison / "nested" / "b.txt").write_bytes(b"beta")
        (comparison / "renamed.txt").write_bytes((comparison / "a.txt").read_bytes())
        (comparison / "a.txt").unlink()
        self.assertNotEqual(build_tree_digest(self.source), build_tree_digest(comparison))

    def test_digest_includes_empty_directories_and_entry_types(self) -> None:
        comparison = self.root / "comparison"
        comparison.mkdir()
        (self.source / "empty").mkdir()

        self.assertNotEqual(build_tree_digest(self.source), build_tree_digest(comparison))

        (self.source / "empty").rmdir()
        (self.source / "entry").mkdir()
        (comparison / "entry").write_bytes(b"")
        self.assertNotEqual(build_tree_digest(self.source), build_tree_digest(comparison))

    def test_target_must_be_empty_and_inside_tos_root(self) -> None:
        outside = self.root.parent / "outside"
        outside.mkdir()
        with self.assertRaises(MigrationBoundaryError):
            assert_safe_empty_target(self.root, outside)

        self.target.mkdir(parents=True)
        (self.target / "existing").write_text("keep", encoding="utf-8")
        with self.assertRaises(MigrationBoundaryError):
            assert_safe_empty_target(self.root, self.target)

    def test_target_rejects_existing_regular_file(self) -> None:
        self.target.write_text("not-a-directory", encoding="utf-8")

        with self.assertRaises(MigrationBoundaryError):
            assert_safe_empty_target(self.root, self.target)

    def test_cli_rejects_root_other_than_approved_tos_directory(self) -> None:
        wrong_root = self.root.parent
        with contextlib.redirect_stderr(io.StringIO()):
            with mock.patch.object(
                MIGRATION_MODULE, "APPROVED_TOS_ROOTS", frozenset({self.root})
            ):
                with mock.patch.object(
                    sys,
                    "argv",
                    [
                        "migrate-backend-data.py",
                        "inventory",
                        "--tos-root",
                        str(wrong_root),
                        "--migration-id",
                        "migration-001",
                    ],
                ):
                    with self.assertRaises(SystemExit) as context:
                        main()

        self.assertEqual(context.exception.code, 2)

    def test_cli_approved_roots_are_limited_to_standard_servers(self) -> None:
        self.assertEqual(
            MIGRATION_MODULE.APPROVED_TOS_ROOTS,
            frozenset(
                {
                    Path("/home/obito_li/TOS"),
                    Path("/home/tosadmin/TOS"),
                }
            ),
        )

    def test_cli_parse_errors_never_echo_unknown_or_missing_values(self) -> None:
        secret_action = "verify-private-customer-name"
        secret_option = "--container=/private/customer/container"
        cases = (
            [secret_action, "--tos-root", str(self.root), "--migration-id", "migration-001"],
            ["copy", "--tos-root", str(self.root), "--migration-id"],
            ["verify", "--tos-root", str(self.root), "--migration-id", "migration-001", secret_option],
        )
        for arguments in cases:
            with self.subTest(arguments=arguments[0]):
                output = io.StringIO()
                error_output = io.StringIO()
                with contextlib.redirect_stdout(output), contextlib.redirect_stderr(error_output):
                    with mock.patch.object(
                        sys,
                        "argv",
                        ["migrate-backend-data.py", *arguments],
                    ):
                        with self.assertRaises(SystemExit) as context:
                            main()

                self.assertEqual(context.exception.code, 2)
                self.assertEqual(output.getvalue(), "")
                self.assertEqual(error_output.getvalue(), "Migration action failed safely.\n")
                self.assertNotIn(secret_action, error_output.getvalue())
                self.assertNotIn(secret_option, error_output.getvalue())
                self.assertNotIn(str(self.root), error_output.getvalue())

    def test_cli_subprocess_uses_noninteractive_sudo_for_docker_on_posix(self) -> None:
        command = ["docker", "inspect", "--format", "{{.Id}}", "tos-backend"]
        completed = subprocess.CompletedProcess(command, 0, stdout="id\n", stderr="")

        with (
            mock.patch.object(MIGRATION_MODULE.os, "name", "posix"),
            mock.patch.object(
                MIGRATION_MODULE.subprocess,
                "run",
                return_value=completed,
            ) as run,
        ):
            result = MIGRATION_MODULE._subprocess_run(command)

        self.assertIs(result, completed)
        run.assert_called_once_with(
            ["sudo", "-n", "--", *command],
            check=False,
            text=True,
            capture_output=True,
        )

    def test_cli_subprocess_keeps_direct_docker_on_windows(self) -> None:
        command = ["docker", "inspect", "--format", "{{.Id}}", "tos-backend"]
        completed = subprocess.CompletedProcess(command, 0, stdout="id\n", stderr="")

        with (
            mock.patch.object(MIGRATION_MODULE.os, "name", "nt"),
            mock.patch.object(
                MIGRATION_MODULE.subprocess,
                "run",
                return_value=completed,
            ) as run,
        ):
            result = MIGRATION_MODULE._subprocess_run(command)

        self.assertIs(result, completed)
        run.assert_called_once_with(
            command,
            check=False,
            text=True,
            capture_output=True,
        )

    def test_cli_subprocess_rejects_commands_outside_fixed_docker_boundary(
        self,
    ) -> None:
        for command in ([], ["python", "-c", "private-value"]):
            with self.subTest(command=command):
                with mock.patch.object(MIGRATION_MODULE.subprocess, "run") as run:
                    with self.assertRaises(MigrationStateError):
                        MIGRATION_MODULE._subprocess_run(command)
                run.assert_not_called()

    def test_posix_sudo_docker_failure_is_sanitized_by_cli(self) -> None:
        output = io.StringIO()
        error_output = io.StringIO()
        command = ["docker", "inspect", "--format", "{{.Id}}", "tos-backend"]
        completed = subprocess.CompletedProcess(
            ["sudo", "-n", "--", "docker"],
            1,
            stdout="",
            stderr="private sudo diagnostic",
        )

        def failing_inventory(
            root: Path,
            migration_id: str,
            run_command: MIGRATION_MODULE.RunCommand,
        ) -> MigrationInventory:
            del root, migration_id
            with mock.patch.object(MIGRATION_MODULE.os, "name", "posix"):
                MIGRATION_MODULE._run_docker_command(command, run_command)
            raise AssertionError("The failed Docker command must stop inventory.")

        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(error_output):
            with (
                mock.patch.object(
                    MIGRATION_MODULE, "APPROVED_TOS_ROOTS", frozenset({self.root})
                ),
                mock.patch.object(
                    MIGRATION_MODULE,
                    "inventory_backend_data",
                    side_effect=failing_inventory,
                ),
                mock.patch.object(
                    MIGRATION_MODULE.subprocess,
                    "run",
                    return_value=completed,
                ),
                mock.patch.object(
                    sys,
                    "argv",
                    [
                        "migrate-backend-data.py",
                        "inventory",
                        "--tos-root",
                        str(self.root),
                        "--migration-id",
                        "migration-001",
                    ],
                ),
            ):
                self.assertEqual(main(), 2)

        self.assertEqual(output.getvalue(), "")
        self.assertEqual(error_output.getvalue(), "Migration action failed safely.\n")
        self.assertNotIn("private sudo diagnostic", error_output.getvalue())

    def test_inventory_running_container_returns_sanitized_preflight(self) -> None:
        capacity_path = self._prepare_capacity_state()
        capacity_path.unlink()
        commands: list[list[str]] = []

        def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
            commands.append(command)
            if command[3] == "{{.State.Running}}":
                stdout = "true\n"
            elif command[3] == "{{.Id}}":
                stdout = "container-001\n"
            else:
                stdout = json.dumps(
                    {
                        "file_count": 5,
                        "owner_gid": self.owner_gid,
                        "owner_uid": self.owner_uid,
                        "total_bytes": 10,
                    },
                    sort_keys=True,
                )
            return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="raw-inspect-output")

        real_replace = os.replace
        real_fsync = os.fsync
        with self._capacity_patches(free_bytes=1_073_741_844, free_inodes=11):
            with mock.patch.object(MIGRATION_MODULE.os, "replace", wraps=real_replace) as replace:
                with mock.patch.object(MIGRATION_MODULE.os, "fsync", wraps=real_fsync) as fsync:
                    result = inventory_backend_data(self.root, "migration-001", run_command)

        self.assertEqual(
            result,
            MigrationInventory(container_running=True, free_bytes=1_073_741_844, targets_ready=True),
        )
        self.assertEqual(
            commands,
            [
                ["docker", "inspect", "--format", "{{.State.Running}}", "tos-backend"],
                ["docker", "inspect", "--format", "{{.Id}}", "tos-backend"],
                [
                    "docker",
                    "exec",
                    "tos-backend",
                    "python",
                    "-c",
                    getattr(MIGRATION_MODULE, "SOURCE_USAGE_SCRIPT", "<missing-source-usage-script>"),
                ],
            ],
        )
        if os.name != "nt":
            self.assertEqual(stat.S_IMODE(capacity_path.stat().st_mode), 0o600)
        snapshot = json.loads(capacity_path.read_text(encoding="utf-8"))
        self.assertEqual(
            snapshot,
            {
                "container_id": "container-001",
                "migration_id": "migration-001",
                "owner_gid": self.owner_gid,
                "owner_uid": self.owner_uid,
                "required_bytes": 1_073_741_844,
                "required_inodes": 11,
                "source_usage": {"file_count": 5, "total_bytes": 10},
            },
        )
        self.assertEqual(set(MigrationInventory.__dataclass_fields__), {"container_running", "free_bytes", "targets_ready"})
        self.assertNotIn("/app/data", capacity_path.read_text(encoding="utf-8"))
        self.assertNotIn("agent.sqlite3", capacity_path.read_text(encoding="utf-8"))
        replace.assert_called_once()
        temporary_path, destination_path = replace.call_args.args
        self.assertEqual(Path(temporary_path).parent, capacity_path.parent)
        self.assertEqual(Path(destination_path), capacity_path)
        self.assertGreaterEqual(fsync.call_count, 1)
        self.assertEqual(list(capacity_path.parent.glob(".capacity.*.tmp")), [])
        self.assertFalse((self.root / "state" / "migrations" / "migration-001" / "staging").exists())
        self.assertFalse((self.root / "state" / "migrations" / "migration-001" / "verification").exists())

    def test_inventory_records_numeric_container_owner_without_expanding_public_json(self) -> None:
        capacity_path = self._prepare_capacity_state()
        capacity_path.unlink()
        owner_uid = 12001
        owner_gid = 12002

        def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
            if command[3] == "{{.State.Running}}":
                stdout = "true\n"
            elif command[3] == "{{.Id}}":
                stdout = "container-001\n"
            else:
                stdout = json.dumps(
                    {
                        "file_count": 5,
                        "owner_gid": owner_gid,
                        "owner_uid": owner_uid,
                        "total_bytes": 10,
                    },
                    sort_keys=True,
                )
            return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")

        with self._capacity_patches(free_bytes=1_073_741_844, free_inodes=11):
            inventory = inventory_backend_data(self.root, "migration-001", run_command)

        self.assertEqual(
            set(MigrationInventory.__dataclass_fields__),
            {"container_running", "free_bytes", "targets_ready"},
        )
        self.assertTrue(inventory.targets_ready)
        capacity = json.loads(capacity_path.read_text(encoding="utf-8"))
        self.assertEqual(capacity["owner_uid"], owner_uid)
        self.assertEqual(capacity["owner_gid"], owner_gid)
        self.assertNotIn("owner_uid", inventory.__dict__)
        self.assertNotIn("owner_gid", inventory.__dict__)

    def test_inventory_stopped_container_without_snapshot_fails_closed(self) -> None:
        state_directory = self.root / "state" / "migrations" / "migration-001"
        state_directory.mkdir(parents=True)
        state_directory.chmod(0o700)
        commands: list[list[str]] = []

        def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
            commands.append(command)
            stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
            return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")

        with self._capacity_patches(free_bytes=42, free_inodes=42):
            result = inventory_backend_data(self.root, "migration-001", run_command)

        self.assertEqual(result, MigrationInventory(container_running=False, free_bytes=42, targets_ready=False))
        self.assertFalse(any(command[:2] in (["docker", "exec"], ["docker", "start"]) for command in commands))

    def test_inventory_stopped_container_reuses_matching_trusted_snapshot(self) -> None:
        self._prepare_capacity_state()
        commands: list[list[str]] = []

        def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
            commands.append(command)
            stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
            return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")

        with self._capacity_patches(free_bytes=1_073_741_824, free_inodes=0):
            result = inventory_backend_data(self.root, "migration-001", run_command)

        self.assertEqual(
            result,
            MigrationInventory(container_running=False, free_bytes=1_073_741_824, targets_ready=True),
        )
        self.assertEqual(
            commands,
            [
                ["docker", "inspect", "--format", "{{.State.Running}}", "tos-backend"],
                ["docker", "inspect", "--format", "{{.Id}}", "tos-backend"],
            ],
        )

    def test_inventory_capacity_threshold_checks_bytes_and_inodes_independently(self) -> None:
        self._prepare_capacity_state()

        def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
            if command[3] == "{{.State.Running}}":
                stdout = "false\n"
            else:
                stdout = "container-001\n"
            return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")

        cases = (
            (1_073_741_824, 0, True),
            (1_073_741_823, 10, False),
            (1_073_741_824, -1, False),
        )
        for free_bytes, free_inodes, expected_ready in cases:
            with self.subTest(free_bytes=free_bytes, free_inodes=free_inodes):
                with self._capacity_patches(free_bytes=free_bytes, free_inodes=free_inodes):
                    result = inventory_backend_data(self.root, "migration-001", run_command)
                self.assertEqual(result.targets_ready, expected_ready)

    def test_inventory_rejects_unknown_container_state(self) -> None:
        def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
            return subprocess.CompletedProcess(command, 0, stdout="paused\n", stderr="")

        with self.assertRaises(MigrationStateError):
            inventory_backend_data(self.root, "migration-001", run_command)

    def test_inventory_rejects_dangling_state_link_boundary(self) -> None:
        class BoundaryPath:
            def __init__(self, *, exists: bool, is_symlink: bool, is_dir: bool) -> None:
                self._exists = exists
                self._is_symlink = is_symlink
                self._is_dir = is_dir

            def __truediv__(self, _: str) -> "BoundaryPath":
                return self

            def exists(self) -> bool:
                return self._exists

            def is_symlink(self) -> bool:
                return self._is_symlink

            def is_dir(self) -> bool:
                return self._is_dir

        class InventoryRoot:
            def __init__(self) -> None:
                self.data = BoundaryPath(exists=True, is_symlink=False, is_dir=True)
                self.state = BoundaryPath(exists=False, is_symlink=True, is_dir=False)

            def __truediv__(self, name: str) -> BoundaryPath:
                return self.data if name == "data" else self.state

        with self.assertRaises(MigrationBoundaryError):
            MIGRATION_MODULE._assert_safe_inventory_paths(InventoryRoot())

    def test_inventory_rejects_real_dangling_state_link(self) -> None:
        dangling_state = self.root / "state"
        try:
            dangling_state.symlink_to(self.root / "missing-state", target_is_directory=True)
        except OSError as error:
            self.skipTest(f"Symbolic links are unavailable: {error}")

        with self.assertRaises(MigrationBoundaryError):
            inventory_backend_data(
                self.root,
                "migration-001",
                lambda command: subprocess.CompletedProcess(command, 0, stdout="true\n", stderr=""),
            )

    def test_inventory_existing_final_directory_is_not_ready(self) -> None:
        self.target.mkdir()
        commands: list[list[str]] = []

        def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
            commands.append(command)
            return subprocess.CompletedProcess(command, 0, stdout="false\n", stderr="")

        result = None
        with self._capacity_patches(free_bytes=10, free_inodes=10):
            try:
                result = inventory_backend_data(self.root, "migration-001", run_command)
            except MigrationBoundaryError:
                pass

        self.assertIsNotNone(result)
        assert result is not None
        self.assertFalse(result.targets_ready)
        self.assertEqual(commands, [["docker", "inspect", "--format", "{{.State.Running}}", "tos-backend"]])

    def test_inventory_rejects_final_directory_symbolic_link(self) -> None:
        link_target = self.root / "link-target"
        link_target.mkdir()
        try:
            self.target.symlink_to(link_target, target_is_directory=True)
        except OSError as error:
            self.skipTest(f"Symbolic links are unavailable: {error}")

        commands: list[list[str]] = []
        with self.assertRaises(MigrationBoundaryError):
            inventory_backend_data(
                self.root,
                "migration-001",
                lambda command: commands.append(command) or subprocess.CompletedProcess(command, 0, stdout="false\n"),
            )

        self.assertEqual(commands, [])

    def test_stopped_inventory_rejects_untrusted_capacity_variants_without_exec(self) -> None:
        valid_payload = {
            "container_id": "container-001",
            "migration_id": "migration-001",
            "owner_gid": self.owner_gid,
            "owner_uid": self.owner_uid,
            "required_bytes": 1_073_741_824,
            "required_inodes": 0,
            "source_usage": {"file_count": 0, "total_bytes": 0},
        }
        variants = (
            ("id-mismatch", {**valid_payload, "container_id": "other-container"}, 0o600),
            ("extra-field", {**valid_payload, "private_path": "/secret"}, 0o600),
            ("wrong-type", {**valid_payload, "required_bytes": True}, 0o600),
            ("negative", {**valid_payload, "required_inodes": -1}, 0o600),
        )
        for name, payload, mode in variants:
            with self.subTest(name=name):
                capacity_path = self._prepare_capacity_state(payload=payload, mode=mode)
                commands: list[list[str]] = []

                def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
                    commands.append(command)
                    stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
                    return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")

                with self._capacity_patches(free_bytes=2_000_000_000, free_inodes=100):
                    result = inventory_backend_data(self.root, "migration-001", run_command)

                self.assertFalse(result.targets_ready)
                self.assertFalse(any(command[:2] == ["docker", "exec"] for command in commands))
                capacity_path.chmod(0o600)
                capacity_path.unlink()

    def test_capacity_metadata_requires_exact_0600_on_posix(self) -> None:
        with mock.patch.object(MIGRATION_MODULE.os, "name", "posix"):
            with mock.patch.object(MIGRATION_MODULE, "_owner_is_trusted", return_value=True):
                for mode, trusted in (
                    (0o600, True),
                    (0o644, False),
                    (0o640, False),
                    (0o620, False),
                ):
                    with self.subTest(mode=oct(mode)):
                        metadata = SimpleNamespace(
                            st_mode=stat.S_IFREG | mode,
                            st_size=100,
                            st_uid=0,
                        )
                        self.assertEqual(
                            MIGRATION_MODULE._snapshot_metadata_is_trusted(metadata),
                            trusted,
                        )

    def test_capacity_snapshot_rejects_duplicate_root_and_nested_json_keys(self) -> None:
        duplicate_root = (
            b'{"container_id":"container-001","migration_id":"migration-001",'
            b'"migration_id":"migration-001","owner_gid":12002,"owner_uid":12001,'
            b'"required_bytes":1073741824,'
            b'"required_inodes":0,"source_usage":{"file_count":0,"total_bytes":0}}'
        )
        duplicate_nested = (
            b'{"container_id":"container-001","migration_id":"migration-001",'
            b'"owner_gid":12002,"owner_uid":12001,'
            b'"required_bytes":1073741824,"required_inodes":0,'
            b'"source_usage":{"file_count":0,"file_count":0,"total_bytes":0}}'
        )

        self.assertIsNone(
            MIGRATION_MODULE._parse_capacity_snapshot(
                duplicate_root, "migration-001", "container-001"
            )
        )
        self.assertIsNone(
            MIGRATION_MODULE._parse_capacity_snapshot(
                duplicate_nested, "migration-001", "container-001"
            )
        )

    def test_source_usage_script_uses_nofollow_directory_fds_and_closes_every_fd(self) -> None:
        class FakeEntry:
            def __init__(self, name: str) -> None:
                self.name = name

        class FakeScandir:
            def __init__(self, entries: list[FakeEntry]) -> None:
                self.entries = entries

            def __enter__(self) -> "FakeScandir":
                return self

            def __exit__(self, *_: object) -> None:
                return None

            def __iter__(self) -> object:
                return iter(self.entries)

        closed_fds: list[int] = []
        open_calls: list[tuple[object, int, int | None]] = []
        descriptor_entries = {
            10: [FakeEntry("child")],
            11: [FakeEntry("safe.txt")],
            20: [],
        }
        descriptor_stats = {
            10: SimpleNamespace(
                st_mode=stat.S_IFDIR | 0o700,
                st_size=0,
                st_uid=12001,
                st_gid=12002,
            ),
            11: SimpleNamespace(
                st_mode=stat.S_IFDIR | 0o700,
                st_size=0,
                st_uid=12001,
                st_gid=12002,
            ),
            12: SimpleNamespace(
                st_mode=stat.S_IFREG | 0o600,
                st_size=7,
                st_uid=12001,
                st_gid=12002,
            ),
            20: SimpleNamespace(
                st_mode=stat.S_IFDIR | 0o700,
                st_size=0,
                st_uid=12001,
                st_gid=12002,
            ),
        }

        def fake_open(path: object, flags: int, *, dir_fd: int | None = None) -> int:
            open_calls.append((path, flags, dir_fd))
            descriptors = {
                ("/app/data", None): 10,
                ("/app/uploads", None): 20,
                ("child", 10): 11,
                ("safe.txt", 11): 12,
            }
            return descriptors[(path, dir_fd)]

        def fake_scandir(directory_fd: int) -> FakeScandir:
            if not isinstance(directory_fd, int):
                raise AssertionError("source traversal followed a replaced directory path")
            return FakeScandir(descriptor_entries[directory_fd])

        fake_os = SimpleNamespace(
            O_RDONLY=0,
            O_DIRECTORY=1,
            O_NOFOLLOW=2,
            O_NONBLOCK=4,
            open=fake_open,
            scandir=fake_scandir,
            fstat=lambda descriptor: descriptor_stats[descriptor],
            close=lambda descriptor: closed_fds.append(descriptor),
            geteuid=lambda: 12001,
            getegid=lambda: 12002,
        )
        original_import = builtins.__import__

        def fake_import(name: str, *args: object, **kwargs: object) -> object:
            if name == "os":
                return fake_os
            return original_import(name, *args, **kwargs)

        script_builtins = dict(vars(builtins))
        script_builtins["__import__"] = fake_import
        output = io.StringIO()
        caught_exit: SystemExit | None = None
        with contextlib.redirect_stdout(output):
            try:
                exec(MIGRATION_MODULE.SOURCE_USAGE_SCRIPT, {"__builtins__": script_builtins})
            except SystemExit as error:
                caught_exit = error

        self.assertIsNone(caught_exit)
        self.assertEqual(
            json.loads(output.getvalue()),
            {
                "file_count": 1,
                "owner_gid": 12002,
                "owner_uid": 12001,
                "total_bytes": 7,
            },
        )
        self.assertEqual(set(closed_fds), {10, 11, 12, 20})
        self.assertTrue(all(call[2] is not None for call in open_calls[2:]))
        self.assertTrue(open_calls[0][1] & fake_os.O_DIRECTORY)
        self.assertTrue(all(call[1] & fake_os.O_NOFOLLOW for call in open_calls))

    def test_source_usage_script_rejects_owner_mismatch_and_closes_every_fd(self) -> None:
        class FakeEntry:
            name = "unsafe.txt"

        class FakeScandir:
            def __init__(self, entries: list[FakeEntry]) -> None:
                self.entries = entries

            def __enter__(self) -> "FakeScandir":
                return self

            def __exit__(self, *_: object) -> None:
                return None

            def __iter__(self) -> object:
                return iter(self.entries)

        closed_fds: list[int] = []
        descriptor_entries = {10: [FakeEntry()], 20: []}
        descriptor_stats = {
            10: SimpleNamespace(
                st_mode=stat.S_IFDIR | 0o700,
                st_size=0,
                st_uid=12001,
                st_gid=12002,
            ),
            12: SimpleNamespace(
                st_mode=stat.S_IFREG | 0o600,
                st_size=7,
                st_uid=99999,
                st_gid=12002,
            ),
            20: SimpleNamespace(
                st_mode=stat.S_IFDIR | 0o700,
                st_size=0,
                st_uid=12001,
                st_gid=12002,
            ),
        }

        def fake_open(path: object, _flags: int, *, dir_fd: int | None = None) -> int:
            descriptors = {
                ("/app/data", None): 10,
                ("/app/uploads", None): 20,
                ("unsafe.txt", 10): 12,
            }
            return descriptors[(path, dir_fd)]

        fake_os = SimpleNamespace(
            O_RDONLY=0,
            O_DIRECTORY=1,
            O_NOFOLLOW=2,
            O_NONBLOCK=4,
            open=fake_open,
            scandir=lambda descriptor: FakeScandir(descriptor_entries[descriptor]),
            fstat=lambda descriptor: descriptor_stats[descriptor],
            close=lambda descriptor: closed_fds.append(descriptor),
            geteuid=lambda: 12001,
            getegid=lambda: 12002,
        )
        original_import = builtins.__import__

        def fake_import(name: str, *args: object, **kwargs: object) -> object:
            if name == "os":
                return fake_os
            return original_import(name, *args, **kwargs)

        script_builtins = dict(vars(builtins))
        script_builtins["__import__"] = fake_import
        output = io.StringIO()
        caught_exit: SystemExit | None = None
        with contextlib.redirect_stdout(output):
            try:
                exec(MIGRATION_MODULE.SOURCE_USAGE_SCRIPT, {"__builtins__": script_builtins})
            except SystemExit as error:
                caught_exit = error

        self.assertIsNotNone(caught_exit)
        self.assertEqual(caught_exit.code, 1)
        self.assertEqual(output.getvalue(), "")
        self.assertEqual(set(closed_fds), {10, 12, 20})

    def test_stopped_inventory_rejects_malformed_capacity_without_leaking_content(self) -> None:
        capacity_path = self._prepare_capacity_state(payload={})
        capacity_path.write_text('{"source_usage":', encoding="utf-8")
        capacity_path.chmod(0o600)

        def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
            stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
            return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")

        with self._capacity_patches(free_bytes=2_000_000_000, free_inodes=100):
            result = inventory_backend_data(self.root, "migration-001", run_command)

        self.assertFalse(result.targets_ready)

    def test_inventory_cli_json_contains_only_sanitized_fields(self) -> None:
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            with mock.patch.object(
                MIGRATION_MODULE, "APPROVED_TOS_ROOTS", frozenset({self.root})
            ):
                with mock.patch.object(
                    MIGRATION_MODULE,
                    "inventory_backend_data",
                    return_value=MigrationInventory(
                        container_running=True,
                        free_bytes=1024,
                        targets_ready=True,
                    ),
                ):
                    with mock.patch.object(
                        sys,
                        "argv",
                        [
                            "migrate-backend-data.py",
                            "inventory",
                            "--tos-root",
                            str(self.root),
                            "--migration-id",
                            "migration-001",
                        ],
                    ):
                        self.assertEqual(main(), 0)

        serialized = output.getvalue()
        self.assertEqual(
            json.loads(serialized),
            {"container_running": True, "free_bytes": 1024, "targets_ready": True},
        )
        self.assertNotIn(str(self.root), serialized)
        self.assertNotIn("raw-inspect-output", serialized)
        self.assertNotIn("agent.sqlite3", serialized)

    def test_cli_action_errors_are_sanitized_without_tracebacks(self) -> None:
        cases = (
            ("inventory", "inventory_backend_data", MigrationBoundaryError(f"blocked {self.root / 'private'}")),
            ("copy", "copy_backend_data", MigrationStateError(f"state from {self.root}")),
            ("verify", "verify_and_publish_backend_data", OSError(f"disk error {self.root}")),
        )
        for action, function_name, error in cases:
            output = io.StringIO()
            error_output = io.StringIO()
            with contextlib.redirect_stdout(output), contextlib.redirect_stderr(error_output):
                with mock.patch.object(
                    MIGRATION_MODULE, "APPROVED_TOS_ROOTS", frozenset({self.root})
                ):
                    with mock.patch.object(MIGRATION_MODULE, function_name, side_effect=error):
                        with mock.patch.object(
                            sys,
                            "argv",
                            [
                                "migrate-backend-data.py",
                                action,
                                "--tos-root",
                                str(self.root),
                                "--migration-id",
                                "migration-001",
                            ],
                        ):
                            self.assertEqual(main(), 2)

            self.assertEqual(output.getvalue(), "")
            self.assertEqual(error_output.getvalue(), "Migration action failed safely.\n")
            self.assertNotIn(str(self.root), error_output.getvalue())
            self.assertNotIn("Traceback", error_output.getvalue())

    def test_digest_rejects_symbolic_links(self) -> None:
        regular_file = self.source / "source.txt"
        regular_file.write_text("data", encoding="utf-8")
        link = self.source / "linked.txt"
        try:
            link.symlink_to(regular_file)
        except OSError as error:
            self.skipTest(f"Symbolic links are unavailable: {error}")

        with self.assertRaises(MigrationBoundaryError):
            build_tree_digest(self.source)

    def test_migration_root_and_state_ancestors_reject_symbolic_links(self) -> None:
        linked_root = self.root.parent / "linked-root"
        link_target = self.root.parent / "link-target"
        link_target.mkdir()
        try:
            linked_root.symlink_to(self.root, target_is_directory=True)
        except OSError as error:
            self.skipTest(f"Symbolic links are unavailable: {error}")
        with self.assertRaises(MigrationBoundaryError):
            MIGRATION_MODULE._migration_directory(linked_root, "migration-001", "staging")
        linked_root.unlink()

        state_link = self.root / "state"
        state_link.symlink_to(link_target, target_is_directory=True)
        with self.assertRaises(MigrationBoundaryError):
            MIGRATION_MODULE._migration_directory(self.root, "migration-001", "staging")
        state_link.unlink()

        migrations_link = self.root / "state" / "migrations"
        migrations_link.parent.mkdir()
        migrations_link.symlink_to(link_target, target_is_directory=True)
        with self.assertRaises(MigrationBoundaryError):
            MIGRATION_MODULE._migration_directory(self.root, "migration-001", "staging")
        migrations_link.unlink()

        migration_link = self.root / "state" / "migrations" / "migration-001"
        migration_link.parent.mkdir()
        migration_link.symlink_to(link_target, target_is_directory=True)
        with self.assertRaises(MigrationBoundaryError):
            MIGRATION_MODULE._migration_directory(self.root, "migration-001", "staging")

    def test_running_container_is_rejected_before_any_copy(self) -> None:
        commands: list[list[str]] = []

        def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
            commands.append(command)
            return subprocess.CompletedProcess(command, 0, stdout="true\n", stderr="")

        with self.assertRaises(MigrationStateError):
            copy_backend_data(self.root, "migration-001", run_command)

        self.assertEqual(
            commands,
            [["docker", "inspect", "--format", "{{.State.Running}}", "tos-backend"]],
        )

    def test_copy_uses_archive_mode_and_requires_absent_destination_leaves(self) -> None:
        destination_root = self.root / "copy-contract"
        destination_root.mkdir()
        commands: list[list[str]] = []

        def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
            commands.append(command)
            self.assertEqual(command[:3], ["docker", "cp", "--archive"])
            destination = Path(command[4])
            self.assertFalse(destination.exists())
            destination.mkdir()
            return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

        MIGRATION_MODULE._copy_container_data(destination_root, run_command)

        self.assertEqual(
            [command[3] for command in commands],
            ["tos-backend:/app/data/.", "tos-backend:/app/uploads/."],
        )
        self.assertEqual(
            [Path(command[4]).name for command in commands],
            ["backend", "uploads"],
        )

    def test_stopped_container_copies_only_fixed_container_sources(self) -> None:
        self._prepare_capacity_state()
        container_data = self.root / "container-data"
        container_uploads = self.root / "container-uploads"
        container_data.mkdir()
        container_uploads.mkdir()
        (container_data / "state.sqlite3").write_bytes(b"database")
        (container_uploads / "input.xlsx").write_bytes(b"workbook")
        commands: list[list[str]] = []

        def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
            commands.append(command)
            if command[:2] == ["docker", "inspect"]:
                stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
                return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")
            source, destination = self._copy_command_parts(command)
            source_directory = {
                "tos-backend:/app/data/.": container_data,
                "tos-backend:/app/uploads/.": container_uploads,
            }[source]
            shutil.copytree(source_directory, destination, dirs_exist_ok=True)
            return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

        with self._capacity_patches(free_bytes=1_073_741_824, free_inodes=0):
            copy_backend_data(self.root, "migration-001", run_command)

        copy_commands = [command for command in commands if command[:2] == ["docker", "cp"]]
        self.assertEqual(
            [command[3] for command in copy_commands],
            ["tos-backend:/app/data/.", "tos-backend:/app/uploads/."],
        )
        self.assertEqual(len(copy_commands), 2)
        self.assertTrue(
            (self.root / "state" / "migrations" / "migration-001" / "staging" / "backend" / "state.sqlite3").is_file()
        )
        self.assertTrue(
            (self.root / "state" / "migrations" / "migration-001" / "staging" / "uploads" / "input.xlsx").is_file()
        )

    def test_copy_reentry_restarts_its_interrupted_attempt_without_manual_phase_edit(self) -> None:
        self._prepare_capacity_state()
        container_data = self.root / "container-data"
        container_uploads = self.root / "container-uploads"
        container_data.mkdir()
        container_uploads.mkdir()
        (container_data / "state.sqlite3").write_bytes(b"database")
        (container_uploads / "input.xlsx").write_bytes(b"workbook")
        first_copy_count = 0

        def interrupted_run(command: list[str]) -> subprocess.CompletedProcess[str]:
            nonlocal first_copy_count
            if command[:2] == ["docker", "inspect"]:
                stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
                return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")
            first_copy_count += 1
            _, destination = self._copy_command_parts(command)
            if first_copy_count == 1:
                shutil.copytree(container_data, destination, dirs_exist_ok=True)
                return subprocess.CompletedProcess(command, 0, stdout="", stderr="")
            return subprocess.CompletedProcess(command, 1, stdout="", stderr="private failure")

        with self._capacity_patches(free_bytes=1_073_741_824, free_inodes=10):
            with self.assertRaises(MigrationStateError):
                copy_backend_data(self.root, "migration-001", interrupted_run)

        def successful_run(command: list[str]) -> subprocess.CompletedProcess[str]:
            if command[:2] == ["docker", "inspect"]:
                stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
                return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")
            source, destination = self._copy_command_parts(command)
            source_directory = {
                "tos-backend:/app/data/.": container_data,
                "tos-backend:/app/uploads/.": container_uploads,
            }[source]
            shutil.copytree(source_directory, destination, dirs_exist_ok=True)
            return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

        with self._capacity_patches(free_bytes=1_073_741_824, free_inodes=10):
            result = copy_backend_data(self.root, "migration-001", successful_run)

        staging_root = self.root / "state" / "migrations" / "migration-001" / "staging"
        self.assertEqual(result, MIGRATION_MODULE._digest_pair(staging_root))
        self.assertEqual((staging_root / "backend" / "state.sqlite3").read_bytes(), b"database")
        self.assertEqual((staging_root / "uploads" / "input.xlsx").read_bytes(), b"workbook")
        attempt = json.loads((staging_root.parent / "attempt.json").read_text(encoding="utf-8"))
        self.assertEqual(attempt["phase"], "staged")
        self.assertEqual(attempt["container_id"], "container-001")

    def test_copy_reentry_counts_only_its_trusted_partial_tree_as_reclaimable_capacity(self) -> None:
        required_bytes = 1_073_741_856
        required_inodes = 5
        self._prepare_capacity_state(
            payload={
                "container_id": "container-001",
                "migration_id": "migration-001",
                "owner_gid": self.owner_gid,
                "owner_uid": self.owner_uid,
                "required_bytes": required_bytes,
                "required_inodes": required_inodes,
                "source_usage": {"file_count": 2, "total_bytes": 16},
            }
        )
        container_data = self.root / "container-data"
        container_uploads = self.root / "container-uploads"
        container_data.mkdir()
        container_uploads.mkdir()
        (container_data / "state.sqlite3").write_bytes(b"database")
        (container_uploads / "input.xlsx").write_bytes(b"workbook")
        copy_count = 0

        def interrupted_run(command: list[str]) -> subprocess.CompletedProcess[str]:
            nonlocal copy_count
            if command[:2] == ["docker", "inspect"]:
                stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
                return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")
            _, destination = self._copy_command_parts(command)
            copy_count += 1
            if copy_count == 1:
                shutil.copytree(container_data, destination, dirs_exist_ok=True)
                return subprocess.CompletedProcess(command, 0, stdout="", stderr="")
            return subprocess.CompletedProcess(command, 1, stdout="", stderr="private failure")

        with mock.patch.object(
            MIGRATION_MODULE,
            "_current_capacity",
            return_value=(required_bytes, required_inodes),
        ):
            with self.assertRaises(MigrationStateError):
                copy_backend_data(self.root, "migration-001", interrupted_run)

        def successful_run(command: list[str]) -> subprocess.CompletedProcess[str]:
            if command[:2] == ["docker", "inspect"]:
                stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
                return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")
            source, destination = self._copy_command_parts(command)
            source_directory = {
                "tos-backend:/app/data/.": container_data,
                "tos-backend:/app/uploads/.": container_uploads,
            }[source]
            shutil.copytree(source_directory, destination, dirs_exist_ok=True)
            return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

        with mock.patch.object(
            MIGRATION_MODULE,
            "_current_capacity",
            side_effect=[
                (required_bytes - 8, required_inodes - 1),
                (required_bytes, required_inodes),
            ],
        ) as current_capacity:
            result = copy_backend_data(self.root, "migration-001", successful_run)

        self.assertEqual(current_capacity.call_count, 2)
        self.assertEqual(result["backend"].total_bytes, 8)
        self.assertEqual(result["uploads"].total_bytes, 8)

    def test_copying_reentry_preserves_unexpected_verification_for_manual_recovery(self) -> None:
        self._prepare_capacity_state()
        container_data = self.root / "container-data"
        container_data.mkdir()
        (container_data / "state.sqlite3").write_bytes(b"database")
        copy_count = 0

        def interrupted_run(command: list[str]) -> subprocess.CompletedProcess[str]:
            nonlocal copy_count
            if command[:2] == ["docker", "inspect"]:
                stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
                return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")
            _, destination = self._copy_command_parts(command)
            copy_count += 1
            if copy_count == 1:
                shutil.copytree(container_data, destination, dirs_exist_ok=True)
                return subprocess.CompletedProcess(command, 0, stdout="", stderr="")
            return subprocess.CompletedProcess(command, 1, stdout="", stderr="private failure")

        with self._capacity_patches(free_bytes=1_073_741_824, free_inodes=10):
            with self.assertRaises(MigrationStateError):
                copy_backend_data(self.root, "migration-001", interrupted_run)

        state_directory = self.root / "state" / "migrations" / "migration-001"
        sentinel = state_directory / "verification" / "sentinel.bin"
        sentinel.parent.mkdir()
        sentinel.write_bytes(b"must remain")
        retry_commands: list[list[str]] = []

        def retry_run(command: list[str]) -> subprocess.CompletedProcess[str]:
            retry_commands.append(command)
            if command[:2] == ["docker", "inspect"]:
                stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
                return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")
            raise AssertionError("ambiguous verification must prevent docker cp")

        with self._capacity_patches(free_bytes=1_073_741_824, free_inodes=10):
            with self.assertRaisesRegex(
                MigrationStateError,
                "^Migration requires manual recovery\\.$",
            ):
                copy_backend_data(self.root, "migration-001", retry_run)

        self.assertEqual(sentinel.read_bytes(), b"must remain")
        self.assertTrue((state_directory / "staging" / "backend").is_dir())
        self.assertFalse(
            any(command[:2] == ["docker", "cp"] for command in retry_commands)
        )

    def test_copy_reentry_rejects_tampered_completed_staging_instead_of_cleaning_it(self) -> None:
        self._prepare_capacity_state()
        container_data = self.root / "container-data"
        container_uploads = self.root / "container-uploads"
        container_data.mkdir()
        container_uploads.mkdir()
        (container_data / "state.sqlite3").write_bytes(b"database")
        (container_uploads / "input.xlsx").write_bytes(b"workbook")

        def successful_run(command: list[str]) -> subprocess.CompletedProcess[str]:
            if command[:2] == ["docker", "inspect"]:
                stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
                return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")
            source, destination = self._copy_command_parts(command)
            source_directory = {
                "tos-backend:/app/data/.": container_data,
                "tos-backend:/app/uploads/.": container_uploads,
            }[source]
            shutil.copytree(source_directory, destination, dirs_exist_ok=True)
            return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

        with self._capacity_patches(free_bytes=1_073_741_824, free_inodes=10):
            copy_backend_data(self.root, "migration-001", successful_run)

        staging_root = self.root / "state" / "migrations" / "migration-001" / "staging"
        tampered = staging_root / "backend" / "unexpected.txt"
        tampered.write_bytes(b"must remain for manual recovery")
        commands: list[list[str]] = []

        def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
            commands.append(command)
            if command[:2] == ["docker", "inspect"]:
                stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
                return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")
            raise AssertionError("tampered staging must not be recopied")

        with self._capacity_patches(free_bytes=1_073_741_824, free_inodes=10):
            with self.assertRaisesRegex(
                MigrationStateError,
                "^Migration requires manual recovery\\.$",
            ):
                copy_backend_data(self.root, "migration-001", run_command)

        self.assertEqual(tampered.read_bytes(), b"must remain for manual recovery")
        self.assertFalse(any(command[:2] == ["docker", "cp"] for command in commands))

    def test_copy_rechecks_capacity_and_has_no_copy_side_effect_when_space_or_inodes_are_insufficient(self) -> None:
        self._prepare_capacity_state()
        capacity_path = self.root / "state" / "migrations" / "migration-001" / "capacity.json"
        snapshot = json.loads(capacity_path.read_text(encoding="utf-8"))
        snapshot["required_inodes"] = 3
        snapshot["source_usage"]["file_count"] = 1
        capacity_path.write_text(json.dumps(snapshot, sort_keys=True), encoding="utf-8")
        capacity_path.chmod(0o600)

        for free_bytes, free_inodes in ((1_073_741_823, 10), (1_073_741_824, 2)):
            with self.subTest(free_bytes=free_bytes, free_inodes=free_inodes):
                commands: list[list[str]] = []

                def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
                    commands.append(command)
                    if command[:2] == ["docker", "inspect"]:
                        stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
                        return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")
                    raise AssertionError("copy must not start when capacity is insufficient")

                caught_error: Exception | None = None
                with self._capacity_patches(free_bytes=free_bytes, free_inodes=free_inodes):
                    try:
                        copy_backend_data(self.root, "migration-001", run_command)
                    except Exception as error:  # noqa: BLE001 - 验证旧实现的错误类型与副作用
                        caught_error = error

                staging_path = self.root / "state" / "migrations" / "migration-001" / "staging"
                staging_exists = staging_path.exists()
                copy_was_attempted = any(command[:2] == ["docker", "cp"] for command in commands)
                if staging_exists:
                    shutil.rmtree(staging_path)
                self.assertIsInstance(caught_error, MigrationStateError)
                self.assertFalse(staging_exists)
                self.assertFalse(copy_was_attempted)
                self.assertFalse((self.root / "data" / "backend").exists())
                self.assertFalse((self.root / "data" / "uploads").exists())

    def test_copy_rejects_mismatched_capacity_before_creating_staging(self) -> None:
        self._prepare_capacity_state(container_id="other-container")
        commands: list[list[str]] = []

        def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
            commands.append(command)
            stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
            return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")

        with self._capacity_patches(free_bytes=2_000_000_000, free_inodes=100):
            with self.assertRaisesRegex(MigrationStateError, "Capacity snapshot is not trusted"):
                copy_backend_data(self.root, "migration-001", run_command)

        self.assertFalse((self.root / "state" / "migrations" / "migration-001" / "staging").exists())
        self.assertFalse(any(command[:2] == ["docker", "cp"] for command in commands))

    def test_migration_id_cannot_escape_state_directory(self) -> None:
        commands: list[list[str]] = []

        def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
            commands.append(command)
            return subprocess.CompletedProcess(command, 0, stdout="false\n", stderr="")

        with self.assertRaises(MigrationBoundaryError):
            copy_backend_data(self.root, "../outside", run_command)

        self.assertEqual(commands, [])

    def test_verify_rechecks_stopped_container_before_rename_publish(self) -> None:
        self._prepare_capacity_state()
        container_data = self.root / "container-data"
        container_uploads = self.root / "container-uploads"
        container_data.mkdir()
        container_uploads.mkdir()
        (container_data / "state.sqlite3").write_bytes(b"database")
        (container_uploads / "input.xlsx").write_bytes(b"workbook")
        commands: list[list[str]] = []

        def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
            commands.append(command)
            if command[:2] == ["docker", "inspect"]:
                stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
                return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")
            source, destination = self._copy_command_parts(command)
            source_directory = {
                "tos-backend:/app/data/.": container_data,
                "tos-backend:/app/uploads/.": container_uploads,
            }[source]
            shutil.copytree(source_directory, destination, dirs_exist_ok=True)
            return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

        with self._capacity_patches(free_bytes=1_073_741_824, free_inodes=0):
            copy_backend_data(self.root, "migration-001", run_command)
        with self._capacity_patches(free_bytes=1_073_741_824, free_inodes=0):
            verify_and_publish_backend_data(self.root, "migration-001", run_command)

        self.assertTrue((self.root / "data" / "backend" / "state.sqlite3").is_file())
        self.assertTrue((self.root / "data" / "uploads" / "input.xlsx").is_file())
        self.assertEqual(
            len([command for command in commands if command[:2] == ["docker", "inspect"]]),
            4,
        )

    def test_verify_reentry_restarts_interrupted_verification_without_phase_edit(self) -> None:
        self._prepare_capacity_state()
        container_data = self.root / "container-data"
        container_uploads = self.root / "container-uploads"
        container_data.mkdir()
        container_uploads.mkdir()
        (container_data / "state.sqlite3").write_bytes(b"database")
        (container_uploads / "input.xlsx").write_bytes(b"workbook")

        def copy_source(command: list[str]) -> subprocess.CompletedProcess[str]:
            if command[:2] == ["docker", "inspect"]:
                stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
                return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")
            source, destination = self._copy_command_parts(command)
            source_directory = {
                "tos-backend:/app/data/.": container_data,
                "tos-backend:/app/uploads/.": container_uploads,
            }[source]
            shutil.copytree(source_directory, destination, dirs_exist_ok=True)
            return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

        with self._capacity_patches(free_bytes=1_073_741_824, free_inodes=10):
            copy_backend_data(self.root, "migration-001", copy_source)

        verification_copy_count = 0

        def interrupt_verification(command: list[str]) -> subprocess.CompletedProcess[str]:
            nonlocal verification_copy_count
            if command[:2] == ["docker", "inspect"]:
                stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
                return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")
            verification_copy_count += 1
            if verification_copy_count == 2:
                return subprocess.CompletedProcess(command, 1, stdout="", stderr="private failure")
            return copy_source(command)

        with self._capacity_patches(free_bytes=1_073_741_824, free_inodes=10):
            with self.assertRaises(MigrationStateError):
                verify_and_publish_backend_data(
                    self.root,
                    "migration-001",
                    interrupt_verification,
                )

        state_directory = self.root / "state" / "migrations" / "migration-001"
        self.assertEqual(
            json.loads((state_directory / "phase.json").read_text(encoding="utf-8"))["phase"],
            "verifying",
        )
        self.assertTrue((state_directory / "verification" / "backend").is_dir())

        with self._capacity_patches(free_bytes=1_073_741_824, free_inodes=10):
            verify_and_publish_backend_data(self.root, "migration-001", copy_source)

        self.assertEqual((self.root / "data" / "backend" / "state.sqlite3").read_bytes(), b"database")
        self.assertEqual((self.root / "data" / "uploads" / "input.xlsx").read_bytes(), b"workbook")
        self.assertEqual(
            json.loads((state_directory / "phase.json").read_text(encoding="utf-8"))["phase"],
            "published",
        )

    def test_verify_reentry_reclaims_only_its_partial_verification_before_capacity_recheck(self) -> None:
        required_bytes = 1_073_741_856
        required_inodes = 5
        self._prepare_capacity_state(
            payload={
                "container_id": "container-001",
                "migration_id": "migration-001",
                "owner_gid": self.owner_gid,
                "owner_uid": self.owner_uid,
                "required_bytes": required_bytes,
                "required_inodes": required_inodes,
                "source_usage": {"file_count": 2, "total_bytes": 16},
            }
        )
        container_data = self.root / "container-data"
        container_uploads = self.root / "container-uploads"
        container_data.mkdir()
        container_uploads.mkdir()
        (container_data / "state.sqlite3").write_bytes(b"database")
        (container_uploads / "input.xlsx").write_bytes(b"workbook")

        def copy_source(command: list[str]) -> subprocess.CompletedProcess[str]:
            if command[:2] == ["docker", "inspect"]:
                stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
                return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")
            source, destination = self._copy_command_parts(command)
            source_directory = {
                "tos-backend:/app/data/.": container_data,
                "tos-backend:/app/uploads/.": container_uploads,
            }[source]
            shutil.copytree(source_directory, destination, dirs_exist_ok=True)
            return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

        with mock.patch.object(
            MIGRATION_MODULE,
            "_current_capacity",
            return_value=(required_bytes, required_inodes),
        ):
            copy_backend_data(self.root, "migration-001", copy_source)

        verification_copy_count = 0

        def interrupt_verification(command: list[str]) -> subprocess.CompletedProcess[str]:
            nonlocal verification_copy_count
            if command[:2] == ["docker", "inspect"]:
                return copy_source(command)
            verification_copy_count += 1
            if verification_copy_count == 2:
                return subprocess.CompletedProcess(command, 1, stdout="", stderr="private failure")
            return copy_source(command)

        with mock.patch.object(
            MIGRATION_MODULE,
            "_current_capacity",
            return_value=(required_bytes - 16, required_inodes - 2),
        ):
            with self.assertRaises(MigrationStateError):
                verify_and_publish_backend_data(
                    self.root,
                    "migration-001",
                    interrupt_verification,
                )

        with mock.patch.object(
            MIGRATION_MODULE,
            "_current_capacity",
            side_effect=[
                (required_bytes - 24, required_inodes - 3),
                (required_bytes - 16, required_inodes - 2),
            ],
        ) as current_capacity:
            verify_and_publish_backend_data(self.root, "migration-001", copy_source)

        self.assertEqual(current_capacity.call_count, 2)
        self.assertEqual(
            json.loads(
                (
                    self.root
                    / "state"
                    / "migrations"
                    / "migration-001"
                    / "phase.json"
                ).read_text(encoding="utf-8")
            )["phase"],
            "published",
        )

    def test_verify_ready_to_publish_reentry_requires_only_the_reserved_margin(self) -> None:
        required_bytes = 1_073_741_856
        required_inodes = 5
        self._prepare_capacity_state(
            payload={
                "container_id": "container-001",
                "migration_id": "migration-001",
                "owner_gid": self.owner_gid,
                "owner_uid": self.owner_uid,
                "required_bytes": required_bytes,
                "required_inodes": required_inodes,
                "source_usage": {"file_count": 2, "total_bytes": 16},
            }
        )
        container_data = self.root / "container-data"
        container_uploads = self.root / "container-uploads"
        container_data.mkdir()
        container_uploads.mkdir()
        (container_data / "state.sqlite3").write_bytes(b"database")
        (container_uploads / "input.xlsx").write_bytes(b"workbook")

        def copy_source(command: list[str]) -> subprocess.CompletedProcess[str]:
            if command[:2] == ["docker", "inspect"]:
                stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
                return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")
            source, destination = self._copy_command_parts(command)
            source_directory = {
                "tos-backend:/app/data/.": container_data,
                "tos-backend:/app/uploads/.": container_uploads,
            }[source]
            shutil.copytree(source_directory, destination, dirs_exist_ok=True)
            return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

        with mock.patch.object(
            MIGRATION_MODULE,
            "_current_capacity",
            return_value=(required_bytes, required_inodes),
        ):
            copy_backend_data(self.root, "migration-001", copy_source)
        with mock.patch.object(
            MIGRATION_MODULE,
            "_current_capacity",
            return_value=(required_bytes - 16, required_inodes - 2),
        ):
            with mock.patch.object(
                MIGRATION_MODULE,
                "publish_staged_directories",
                side_effect=MigrationStateError("private interruption"),
            ):
                with self.assertRaises(MigrationStateError):
                    verify_and_publish_backend_data(self.root, "migration-001", copy_source)

        attempt_path = self.root / "state" / "migrations" / "migration-001" / "attempt.json"
        self.assertEqual(json.loads(attempt_path.read_text(encoding="utf-8"))["phase"], "ready_to_publish")
        with mock.patch.object(
            MIGRATION_MODULE,
            "_current_capacity",
            return_value=(required_bytes - 32, required_inodes - 4),
        ):
            verify_and_publish_backend_data(self.root, "migration-001", copy_source)

        self.assertEqual(json.loads(attempt_path.read_text(encoding="utf-8"))["phase"], "published")

    def test_verify_reentry_preserves_tampered_staging_for_manual_recovery(self) -> None:
        self._prepare_capacity_state()
        container_data = self.root / "container-data"
        container_uploads = self.root / "container-uploads"
        container_data.mkdir()
        container_uploads.mkdir()
        (container_data / "state.sqlite3").write_bytes(b"database")
        (container_uploads / "input.xlsx").write_bytes(b"workbook")

        def copy_source(command: list[str]) -> subprocess.CompletedProcess[str]:
            if command[:2] == ["docker", "inspect"]:
                stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
                return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")
            source, destination = self._copy_command_parts(command)
            source_directory = {
                "tos-backend:/app/data/.": container_data,
                "tos-backend:/app/uploads/.": container_uploads,
            }[source]
            shutil.copytree(source_directory, destination, dirs_exist_ok=True)
            return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

        with self._capacity_patches(free_bytes=1_073_741_824, free_inodes=10):
            copy_backend_data(self.root, "migration-001", copy_source)

        def fail_first_verification_copy(command: list[str]) -> subprocess.CompletedProcess[str]:
            if command[:2] == ["docker", "inspect"]:
                return copy_source(command)
            return subprocess.CompletedProcess(command, 1, stdout="", stderr="private failure")

        with self._capacity_patches(free_bytes=1_073_741_824, free_inodes=10):
            with self.assertRaises(MigrationStateError):
                verify_and_publish_backend_data(
                    self.root,
                    "migration-001",
                    fail_first_verification_copy,
                )

        staging_file = (
            self.root
            / "state"
            / "migrations"
            / "migration-001"
            / "staging"
            / "backend"
            / "state.sqlite3"
        )
        staging_file.write_bytes(b"tampered")
        commands: list[list[str]] = []

        with self._capacity_patches(free_bytes=1_073_741_824, free_inodes=10):
            with self.assertRaisesRegex(
                MigrationStateError,
                "^Migration requires manual recovery\\.$",
            ):
                verify_and_publish_backend_data(
                    self.root,
                    "migration-001",
                    lambda command: commands.append(command) or copy_source(command),
                )

        self.assertEqual(staging_file.read_bytes(), b"tampered")
        self.assertFalse(any(command[:2] == ["docker", "cp"] for command in commands))

    def test_verify_capacity_gate_fails_before_verification_copy_or_publish_side_effects(self) -> None:
        valid_payload = {
            "container_id": "container-001",
            "migration_id": "migration-001",
            "owner_gid": self.owner_gid,
            "owner_uid": self.owner_uid,
            "required_bytes": 1_073_741_824,
            "required_inodes": 3,
            "source_usage": {"file_count": 1, "total_bytes": 0},
        }
        cases = (
            ("container-mismatch", {**valid_payload, "container_id": "other-container"}, 2_000_000_000, 10),
            ("untrusted-snapshot", {**valid_payload, "unexpected": "secret"}, 2_000_000_000, 10),
            ("bytes-insufficient", valid_payload, 1_073_741_823, 10),
            ("inodes-insufficient", valid_payload, 1_073_741_824, 1),
        )
        for name, payload, free_bytes, free_inodes in cases:
            with self.subTest(name=name):
                capacity_path = self._prepare_capacity_state(payload=payload)
                self._prepare_staging_data()
                commands: list[list[str]] = []

                def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
                    commands.append(command)
                    if command[:2] == ["docker", "inspect"]:
                        stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
                        return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")
                    raise AssertionError("verification copy must not start before capacity gate")

                caught_error: Exception | None = None
                with self._capacity_patches(free_bytes=free_bytes, free_inodes=free_inodes):
                    try:
                        verify_and_publish_backend_data(self.root, "migration-001", run_command)
                    except Exception as error:  # noqa: BLE001 - 捕获旧实现的错误与副作用
                        caught_error = error

                verification_root = capacity_path.parent / "verification"
                verification_exists = verification_root.exists()
                copy_was_attempted = any(command[:2] == ["docker", "cp"] for command in commands)
                published = any(
                    (self.root / "data" / directory_name).exists()
                    for directory_name in ("backend", "uploads")
                )
                if verification_exists:
                    shutil.rmtree(verification_root)
                shutil.rmtree(capacity_path.parent / "staging")
                capacity_path.unlink()

                self.assertIsInstance(caught_error, MigrationStateError)
                self.assertFalse(verification_exists)
                self.assertFalse(copy_was_attempted)
                self.assertFalse(published)

    def test_verify_allows_exact_remaining_capacity_after_staging_consumes_one_source_copy(self) -> None:
        payload = {
            "container_id": "container-001",
            "migration_id": "migration-001",
            "owner_gid": self.owner_gid,
            "owner_uid": self.owner_uid,
            "required_bytes": 1_073_741_844,
            "required_inodes": 11,
            "source_usage": {"file_count": 5, "total_bytes": 10},
        }
        self._prepare_capacity_state(payload=payload)
        staging_root = self._prepare_staging_data()
        commands: list[list[str]] = []

        def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
            commands.append(command)
            if command[:2] == ["docker", "inspect"]:
                stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
                return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")
            source, destination = self._copy_command_parts(command)
            source_directory = {
                "tos-backend:/app/data/.": staging_root / "backend",
                "tos-backend:/app/uploads/.": staging_root / "uploads",
            }[source]
            shutil.copytree(source_directory, destination, dirs_exist_ok=True)
            return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

        caught_error: Exception | None = None
        with self._capacity_patches(free_bytes=1_073_741_834, free_inodes=6):
            try:
                verify_and_publish_backend_data(self.root, "migration-001", run_command)
            except Exception as error:  # noqa: BLE001 - RED 阶段捕获旧门槛拒绝
                caught_error = error

        self.assertIsNone(caught_error)
        self.assertTrue((self.root / "data" / "backend" / "state.sqlite3").is_file())
        self.assertTrue((self.root / "data" / "uploads" / "input.xlsx").is_file())

    def test_verify_rejects_one_less_remaining_byte_or_inode_without_side_effects(self) -> None:
        payload = {
            "container_id": "container-001",
            "migration_id": "migration-001",
            "owner_gid": self.owner_gid,
            "owner_uid": self.owner_uid,
            "required_bytes": 1_073_741_844,
            "required_inodes": 11,
            "source_usage": {"file_count": 5, "total_bytes": 10},
        }
        cases = (
            (1_073_741_833, 6),
            (1_073_741_834, 5),
        )
        for free_bytes, free_inodes in cases:
            with self.subTest(free_bytes=free_bytes, free_inodes=free_inodes):
                capacity_path = self._prepare_capacity_state(payload=payload)
                self._prepare_staging_data()
                commands: list[list[str]] = []

                def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
                    commands.append(command)
                    if command[:2] == ["docker", "inspect"]:
                        stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
                        return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")
                    raise AssertionError("verification copy must not start below remaining capacity")

                with self._capacity_patches(free_bytes=free_bytes, free_inodes=free_inodes):
                    with self.assertRaises(MigrationStateError):
                        verify_and_publish_backend_data(self.root, "migration-001", run_command)

                self.assertFalse((capacity_path.parent / "verification").exists())
                self.assertFalse(any(command[:2] == ["docker", "cp"] for command in commands))
                self.assertFalse((self.root / "data" / "backend").exists())
                self.assertFalse((self.root / "data" / "uploads").exists())
                shutil.rmtree(capacity_path.parent / "staging")
                capacity_path.unlink()

    def test_copy_keeps_full_capacity_threshold_before_first_source_copy(self) -> None:
        payload = {
            "container_id": "container-001",
            "migration_id": "migration-001",
            "owner_gid": self.owner_gid,
            "owner_uid": self.owner_uid,
            "required_bytes": 1_073_741_844,
            "required_inodes": 11,
            "source_usage": {"file_count": 5, "total_bytes": 10},
        }
        capacity_path = self._prepare_capacity_state(payload=payload)
        commands: list[list[str]] = []

        def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
            commands.append(command)
            if command[:2] == ["docker", "inspect"]:
                stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
                return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")
            raise AssertionError("initial copy must not start with only verify remaining capacity")

        with self._capacity_patches(free_bytes=1_073_741_834, free_inodes=6):
            with self.assertRaises(MigrationStateError):
                copy_backend_data(self.root, "migration-001", run_command)

        self.assertFalse((capacity_path.parent / "staging").exists())
        self.assertFalse(any(command[:2] == ["docker", "cp"] for command in commands))

    def test_verify_digest_mismatch_does_not_publish_final_directories(self) -> None:
        self._prepare_capacity_state()
        copy_count = 0

        def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
            nonlocal copy_count
            if command[:2] == ["docker", "inspect"]:
                stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
                return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")
            _, destination = self._copy_command_parts(command)
            destination.mkdir(parents=True, exist_ok=True)
            copy_count += 1
            destination.joinpath("content.bin").write_bytes(str(copy_count).encode("ascii"))
            return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

        with self._capacity_patches(free_bytes=1_073_741_824, free_inodes=0):
            copy_backend_data(self.root, "migration-001", run_command)
        with self._capacity_patches(free_bytes=1_073_741_824, free_inodes=0):
            with self.assertRaisesRegex(
                MigrationStateError,
                "^Migration requires manual recovery\\.$",
            ):
                verify_and_publish_backend_data(self.root, "migration-001", run_command)

        self.assertFalse((self.root / "data" / "backend").exists())
        self.assertFalse((self.root / "data" / "uploads").exists())
        state_directory = self.root / "state" / "migrations" / "migration-001"
        attempt = json.loads((state_directory / "attempt.json").read_text(encoding="utf-8"))
        self.assertEqual(
            (attempt["phase"], attempt["topology"]),
            ("manual_recovery", "staging_verification"),
        )
        self.assertTrue((state_directory / "verification" / "backend").is_dir())
        copy_count_after_mismatch = copy_count
        with self._capacity_patches(free_bytes=1_073_741_824, free_inodes=0):
            with self.assertRaisesRegex(
                MigrationStateError,
                "^Migration requires manual recovery\\.$",
            ):
                verify_and_publish_backend_data(self.root, "migration-001", run_command)
        self.assertEqual(copy_count, copy_count_after_mismatch)

    def test_merge_moves_nested_only_deep_tree_and_keeps_canonical_only_files(self) -> None:
        backend_root = self.root / "staging" / "backend"
        uploads_root = self.root / "staging" / "uploads"
        nested_root = backend_root / "uploads"
        (nested_root / "deep" / "level").mkdir(parents=True)
        uploads_root.mkdir(parents=True)
        (nested_root / "deep" / "level" / "nested.bin").write_bytes(b"nested")
        (uploads_root / "canonical.bin").write_bytes(b"canonical")

        digest = merge_staged_uploads(backend_root, uploads_root)

        self.assertFalse(nested_root.exists())
        self.assertEqual(
            (uploads_root / "deep" / "level" / "nested.bin").read_bytes(),
            b"nested",
        )
        self.assertEqual((uploads_root / "canonical.bin").read_bytes(), b"canonical")
        self.assertEqual(digest.file_count, 2)
        self.assertEqual(digest.total_bytes, len(b"nestedcanonical"))

    def test_merge_deduplicates_identical_files_and_removes_only_empty_nested_directories(self) -> None:
        backend_root = self.root / "staging" / "backend"
        uploads_root = self.root / "staging" / "uploads"
        nested_root = backend_root / "uploads"
        (nested_root / "shared").mkdir(parents=True)
        (uploads_root / "shared").mkdir(parents=True)
        (nested_root / "shared" / "same.xlsx").write_bytes(b"same")
        (uploads_root / "shared" / "same.xlsx").write_bytes(b"same")

        digest = merge_staged_uploads(backend_root, uploads_root)

        self.assertFalse(nested_root.exists())
        self.assertEqual((uploads_root / "shared" / "same.xlsx").read_bytes(), b"same")
        self.assertEqual((digest.file_count, digest.total_bytes), (1, 4))

    def test_merge_retries_transient_windows_quarantine_rmdir_after_reverification(self) -> None:
        backend_root = self.root / "staging" / "backend"
        uploads_root = self.root / "staging" / "uploads"
        nested_root = backend_root / "uploads"
        nested_root.mkdir(parents=True)
        uploads_root.mkdir(parents=True)
        (nested_root / "same.txt").write_bytes(b"same")
        (uploads_root / "same.txt").write_bytes(b"same")
        real_rmdir = Path.rmdir
        real_sleep = MIGRATION_MODULE.time.sleep
        failed_once = False

        def rmdir_with_transient_windows_delay(path: Path) -> None:
            nonlocal failed_once
            if path.name.startswith(".uploads-quarantine-") and not failed_once:
                failed_once = True
                error = OSError("directory deletion is still pending")
                error.winerror = 145
                raise error
            for attempt in range(MIGRATION_MODULE.WINDOWS_DIRECTORY_REMOVAL_ATTEMPTS):
                try:
                    real_rmdir(path)
                    return
                except OSError as error:
                    if (
                        getattr(error, "winerror", None) != 145
                        or attempt
                        == MIGRATION_MODULE.WINDOWS_DIRECTORY_REMOVAL_ATTEMPTS - 1
                    ):
                        raise
                    # 真实 Windows 删除延迟属于测试宿主时序，不计入被测重试状态机。
                    real_sleep(MIGRATION_MODULE.WINDOWS_DIRECTORY_REMOVAL_DELAY_SECONDS)

        with mock.patch.object(
            Path,
            "rmdir",
            autospec=True,
            side_effect=rmdir_with_transient_windows_delay,
        ):
            with mock.patch.object(MIGRATION_MODULE.time, "sleep") as sleep:
                with mock.patch.object(
                    MIGRATION_MODULE,
                    "_uses_windows_directory_removal_semantics",
                    return_value=True,
                ):
                    with mock.patch.object(
                        MIGRATION_MODULE,
                        "_windows_quarantine_is_verified_empty",
                        return_value=True,
                    ) as verify_empty:
                        digest = merge_staged_uploads(backend_root, uploads_root)

        self.assertTrue(failed_once)
        self.assertEqual(verify_empty.call_count, 2)
        sleep.assert_called_once_with(
            MIGRATION_MODULE.WINDOWS_DIRECTORY_REMOVAL_DELAY_SECONDS
        )
        self.assertFalse(nested_root.exists())
        self.assertEqual((digest.file_count, digest.total_bytes), (1, 4))
        self.assertEqual(list(self.root.glob(".uploads-quarantine-*")), [])

    def test_merge_windows_quarantine_retry_rejects_a_new_entry(self) -> None:
        backend_root = self.root / "staging" / "backend"
        uploads_root = self.root / "staging" / "uploads"
        nested_root = backend_root / "uploads"
        nested_root.mkdir(parents=True)
        uploads_root.mkdir(parents=True)
        (nested_root / "same.txt").write_bytes(b"same")
        (uploads_root / "same.txt").write_bytes(b"same")
        real_rmdir = Path.rmdir
        injected_path: Path | None = None

        def rmdir_after_concurrent_entry(path: Path) -> None:
            nonlocal injected_path
            if path.name.startswith(".uploads-quarantine-") and injected_path is None:
                injected_path = path / "unverified.txt"
                injected_path.write_bytes(b"unverified")
                error = OSError("directory is no longer empty")
                error.winerror = 145
                raise error
            real_rmdir(path)

        with mock.patch.object(
            Path,
            "rmdir",
            autospec=True,
            side_effect=rmdir_after_concurrent_entry,
        ):
            with mock.patch.object(MIGRATION_MODULE.time, "sleep") as sleep:
                with mock.patch.object(
                    MIGRATION_MODULE,
                    "_uses_windows_directory_removal_semantics",
                    return_value=True,
                ):
                    with self.assertRaisesRegex(
                        MigrationStateError,
                        "^Migration action failed safely\\.$",
                    ):
                        merge_staged_uploads(backend_root, uploads_root)

        self.assertIsNotNone(injected_path)
        self.assertEqual(injected_path.read_bytes(), b"unverified")
        self.assertEqual((uploads_root / "same.txt").read_bytes(), b"same")
        self.assertGreaterEqual(sleep.call_count, 2)
        sleep.assert_called_with(MIGRATION_MODULE.WINDOWS_DIRECTORY_REMOVAL_DELAY_SECONDS)

    def test_merge_late_content_conflict_preserves_both_trees_without_earlier_moves(self) -> None:
        backend_root = self.root / "staging" / "backend"
        uploads_root = self.root / "staging" / "uploads"
        nested_root = backend_root / "uploads"
        nested_root.mkdir(parents=True)
        uploads_root.mkdir(parents=True)
        (nested_root / "a-move-first.txt").write_bytes(b"must-stay-nested")
        (nested_root / "z-conflict.txt").write_bytes(b"nested")
        (uploads_root / "z-conflict.txt").write_bytes(b"canonical")
        before = self._snapshot_tree(backend_root.parent)

        with self.assertRaisesRegex(MigrationStateError, "^Migration action failed safely\\.$"):
            merge_staged_uploads(backend_root, uploads_root)

        self.assertEqual(self._snapshot_tree(backend_root.parent), before)

    def test_merge_file_directory_conflict_preserves_both_trees(self) -> None:
        backend_root = self.root / "staging" / "backend"
        uploads_root = self.root / "staging" / "uploads"
        nested_root = backend_root / "uploads"
        (nested_root / "collision").mkdir(parents=True)
        uploads_root.mkdir(parents=True)
        (nested_root / "collision" / "child.txt").write_bytes(b"child")
        (uploads_root / "collision").write_bytes(b"file")
        before = self._snapshot_tree(backend_root.parent)

        with self.assertRaisesRegex(MigrationStateError, "^Migration action failed safely\\.$"):
            merge_staged_uploads(backend_root, uploads_root)

        self.assertEqual(self._snapshot_tree(backend_root.parent), before)

    def test_merge_rejects_symbolic_link_before_mutating_regular_entries(self) -> None:
        backend_root = self.root / "staging" / "backend"
        uploads_root = self.root / "staging" / "uploads"
        nested_root = backend_root / "uploads"
        nested_root.mkdir(parents=True)
        uploads_root.mkdir(parents=True)
        (nested_root / "a-move.txt").write_bytes(b"stay")
        target = uploads_root / "target.txt"
        target.write_bytes(b"target")
        link = uploads_root / "z-link.txt"
        try:
            link.symlink_to(target)
        except OSError as error:
            self.skipTest(f"Symbolic links are unavailable: {error}")

        with self.assertRaisesRegex(MigrationStateError, "^Migration action failed safely\\.$"):
            merge_staged_uploads(backend_root, uploads_root)

        self.assertEqual((nested_root / "a-move.txt").read_bytes(), b"stay")
        self.assertTrue(link.is_symlink())

    @unittest.skipUnless(hasattr(os, "mkfifo") and os.name != "nt", "FIFO is unavailable")
    def test_merge_rejects_fifo_before_mutation(self) -> None:
        backend_root = self.root / "staging" / "backend"
        uploads_root = self.root / "staging" / "uploads"
        nested_root = backend_root / "uploads"
        nested_root.mkdir(parents=True)
        uploads_root.mkdir(parents=True)
        (nested_root / "a-move.txt").write_bytes(b"stay")
        os.mkfifo(uploads_root / "z-special")

        with self.assertRaisesRegex(MigrationStateError, "^Migration action failed safely\\.$"):
            merge_staged_uploads(backend_root, uploads_root)

        self.assertEqual((nested_root / "a-move.txt").read_bytes(), b"stay")

    def test_merge_rejects_verification_roots_without_mutation(self) -> None:
        backend_root = self.root / "verification" / "backend"
        uploads_root = self.root / "verification" / "uploads"
        nested_root = backend_root / "uploads"
        nested_root.mkdir(parents=True)
        uploads_root.mkdir(parents=True)
        (nested_root / "must-remain.txt").write_bytes(b"verification")
        before = self._snapshot_tree(backend_root.parent)

        with self.assertRaisesRegex(MigrationStateError, "^Migration action failed safely\\.$"):
            merge_staged_uploads(backend_root, uploads_root)

        self.assertEqual(self._snapshot_tree(backend_root.parent), before)

    def test_publish_success_renames_both_directories_and_preserves_phase_ids(self) -> None:
        self._prepare_verifying_phase_state()
        staging_root = self._prepare_staging_data()
        calls: list[tuple[Path, Path]] = []
        real_replace = os.replace
        real_fsync = os.fsync

        def rename_path(source: Path, destination: Path) -> None:
            calls.append((source, destination))
            source.rename(destination)

        with mock.patch.object(MIGRATION_MODULE.os, "replace", wraps=real_replace) as replace:
            with mock.patch.object(MIGRATION_MODULE.os, "fsync", wraps=real_fsync) as fsync:
                publish_staged_directories(self.root, "migration-001", rename_path)

        self.assertEqual(
            calls,
            [
                (staging_root / "backend", self.root / "data" / "backend"),
                (staging_root / "uploads", self.root / "data" / "uploads"),
            ],
        )
        self.assertFalse((staging_root / "backend").exists())
        self.assertFalse((staging_root / "uploads").exists())
        self.assertTrue((self.root / "data" / "backend").is_dir())
        self.assertTrue((self.root / "data" / "uploads").is_dir())
        phase_path = staging_root.parent / "phase.json"
        phase = json.loads(phase_path.read_text(encoding="utf-8"))
        self.assertEqual(
            set(phase),
            {"migration_id", "phase", "recorded_at", "container_id", "image_id", "result"},
        )
        self.assertEqual(phase["phase"], "published")
        self.assertEqual(phase["result"], "succeeded")
        self.assertEqual(phase["container_id"], "container-001")
        self.assertEqual(phase["image_id"], "sha256:image-001")
        self.assertNotEqual(phase["recorded_at"], "2026-08-21T00:00:00+00:00")
        if os.name != "nt":
            self.assertEqual(stat.S_IMODE(phase_path.stat().st_mode), 0o600)
        self.assertEqual(list(phase_path.parent.glob(".phase.*.tmp")), [])
        replaced_targets = [Path(call.args[1]).name for call in replace.call_args_list]
        self.assertEqual(replaced_targets.count("phase.json"), 1)
        self.assertEqual(replaced_targets.count("publish-manifest.json"), 1)
        self.assertGreaterEqual(replaced_targets.count("attempt.json"), 2)
        self.assertGreaterEqual(fsync.call_count, 1)

    def test_publish_first_rename_failure_leaves_staging_and_final_directories_unchanged(self) -> None:
        self._prepare_verifying_phase_state()
        staging_root = self._prepare_staging_data()
        calls: list[tuple[Path, Path]] = []

        def rename_path(source: Path, destination: Path) -> None:
            calls.append((source, destination))
            raise OSError("private first rename failure")

        with self.assertRaisesRegex(MigrationStateError, "^Migration action failed safely\\.$"):
            publish_staged_directories(self.root, "migration-001", rename_path)

        self.assertEqual(len(calls), 1)
        self.assertTrue((staging_root / "backend").is_dir())
        self.assertTrue((staging_root / "uploads").is_dir())
        self.assertFalse((self.root / "data" / "backend").exists())
        self.assertFalse((self.root / "data" / "uploads").exists())

    def test_publish_second_rename_failure_compensates_backend_to_staging(self) -> None:
        self._prepare_verifying_phase_state()
        staging_root = self._prepare_staging_data()
        calls: list[tuple[Path, Path]] = []

        def rename_path(source: Path, destination: Path) -> None:
            calls.append((source, destination))
            if len(calls) == 2:
                raise OSError("private uploads rename failure")
            source.rename(destination)

        with self.assertRaisesRegex(MigrationStateError, "^Migration action failed safely\\.$"):
            publish_staged_directories(self.root, "migration-001", rename_path)

        self.assertEqual(len(calls), 3)
        self.assertTrue((staging_root / "backend").is_dir())
        self.assertTrue((staging_root / "uploads").is_dir())
        self.assertFalse((self.root / "data" / "backend").exists())
        self.assertFalse((self.root / "data" / "uploads").exists())
        phase = json.loads((staging_root.parent / "phase.json").read_text(encoding="utf-8"))
        self.assertEqual((phase["phase"], phase["result"]), ("verifying", "in_progress"))

    def test_publish_parent_fsync_failure_compensates_before_returning_failure(self) -> None:
        self._prepare_verifying_phase_state()
        staging_root = self._prepare_staging_data()
        fsync_count = 0

        def fail_first_post_rename_fsync(directory: Path) -> None:
            nonlocal fsync_count
            fsync_count += 1
            if fsync_count == 4:
                raise MigrationStateError("Migration action failed safely.")

        with mock.patch.object(
            MIGRATION_MODULE,
            "_fsync_directory",
            side_effect=fail_first_post_rename_fsync,
        ):
            with self.assertRaisesRegex(
                MigrationStateError,
                "^Migration action failed safely\\.$",
            ):
                publish_staged_directories(
                    self.root,
                    "migration-001",
                    lambda source, destination: source.rename(destination),
                )

        self.assertTrue((staging_root / "backend").is_dir())
        self.assertTrue((staging_root / "uploads").is_dir())
        self.assertFalse((self.root / "data" / "backend").exists())
        self.assertFalse((self.root / "data" / "uploads").exists())
        phase = json.loads((staging_root.parent / "phase.json").read_text(encoding="utf-8"))
        self.assertEqual((phase["phase"], phase["result"]), ("verifying", "in_progress"))

    def test_compensation_parent_fsync_failure_records_precise_partial_topology(self) -> None:
        self._prepare_verifying_phase_state()
        staging_root = self._prepare_staging_data()
        fsync_count = 0

        def fail_publish_and_compensation_fsync(directory: Path) -> None:
            nonlocal fsync_count
            fsync_count += 1
            if fsync_count in {4, 5}:
                raise MigrationStateError("Migration action failed safely.")

        with mock.patch.object(
            MIGRATION_MODULE,
            "_fsync_directory",
            side_effect=fail_publish_and_compensation_fsync,
        ):
            with self.assertRaisesRegex(
                MigrationStateError,
                "^Migration action failed safely\\.$",
            ):
                publish_staged_directories(
                    self.root,
                    "migration-001",
                    lambda source, destination: source.rename(destination),
                )

        self.assertTrue((staging_root / "backend").is_dir())
        self.assertTrue((staging_root / "uploads").is_dir())
        phase = json.loads((staging_root.parent / "phase.json").read_text(encoding="utf-8"))
        self.assertEqual((phase["phase"], phase["result"]), ("publish_partial", "partial"))
        attempt = json.loads((staging_root.parent / "attempt.json").read_text(encoding="utf-8"))
        self.assertEqual((attempt["phase"], attempt["topology"]), ("publish_partial", "staging"))

    def test_publish_compensation_failure_records_partial_and_preserves_real_ids(self) -> None:
        self._prepare_verifying_phase_state(
            container_id="real-container", image_id="sha256:real-image"
        )
        staging_root = self._prepare_staging_data()
        calls: list[tuple[Path, Path]] = []

        def rename_path(source: Path, destination: Path) -> None:
            calls.append((source, destination))
            if len(calls) >= 2:
                raise OSError(f"private failure {self.root}")
            source.rename(destination)

        with self.assertRaisesRegex(MigrationStateError, "^Migration action failed safely\\.$"):
            publish_staged_directories(self.root, "migration-001", rename_path)

        self.assertFalse((staging_root / "backend").exists())
        self.assertTrue((self.root / "data" / "backend").is_dir())
        self.assertTrue((staging_root / "uploads").is_dir())
        self.assertFalse((self.root / "data" / "uploads").exists())
        phase_text = (staging_root.parent / "phase.json").read_text(encoding="utf-8")
        phase = json.loads(phase_text)
        self.assertEqual(phase["phase"], "publish_partial")
        self.assertEqual(phase["result"], "partial")
        self.assertEqual(phase["container_id"], "real-container")
        self.assertEqual(phase["image_id"], "sha256:real-image")
        self.assertNotIn(str(self.root), phase_text)
        self.assertNotIn("private failure", phase_text)

    def test_publish_checks_all_preconditions_before_first_rename(self) -> None:
        self._prepare_verifying_phase_state()
        staging_root = self._prepare_staging_data()
        (self.root / "data" / "uploads").mkdir()
        calls: list[tuple[Path, Path]] = []

        with self.assertRaises(MigrationBoundaryError):
            publish_staged_directories(
                self.root,
                "migration-001",
                lambda source, destination: calls.append((source, destination)),
            )

        self.assertEqual(calls, [])
        self.assertTrue((staging_root / "backend").is_dir())

    def test_untrusted_phase_variants_fail_before_publish_rename(self) -> None:
        valid_phase = {
            "migration_id": "migration-001",
            "phase": "verifying",
            "recorded_at": "2026-08-21T00:00:00+00:00",
            "container_id": "container-001",
            "image_id": "sha256:image-001",
            "result": "in_progress",
        }
        variants = (
            {**valid_phase, "unexpected": "secret"},
            {key: value for key, value in valid_phase.items() if key != "image_id"},
            {**valid_phase, "phase": True},
            {**valid_phase, "migration_id": "other-migration"},
            {**valid_phase, "result": "private failure details"},
        )
        staging_root = self._prepare_staging_data()
        for index, payload in enumerate(variants):
            with self.subTest(index=index):
                self._prepare_phase_state(payload=payload)
                calls: list[tuple[Path, Path]] = []
                with self.assertRaisesRegex(MigrationStateError, "^Migration action failed safely\\.$"):
                    publish_staged_directories(
                        self.root,
                        "migration-001",
                        lambda source, destination: calls.append((source, destination)),
                    )
                self.assertEqual(calls, [])
                self.assertTrue((staging_root / "backend").is_dir())

    def test_duplicate_phase_key_and_group_writable_phase_fail_closed(self) -> None:
        phase_path = self._prepare_verifying_phase_state()
        self._prepare_staging_data()
        phase_path.write_text(
            '{"migration_id":"migration-001","migration_id":"migration-001",'
            '"phase":"verifying","recorded_at":"2026-08-21T00:00:00+00:00",'
            '"container_id":"container-001","image_id":"sha256:image-001",'
            '"result":"in_progress"}',
            encoding="utf-8",
        )
        phase_path.chmod(0o600)
        with self.assertRaisesRegex(MigrationStateError, "^Migration action failed safely\\.$"):
            publish_staged_directories(self.root, "migration-001", lambda source, target: None)

        if os.name != "nt":
            self._prepare_verifying_phase_state(mode=0o620)
            with self.assertRaisesRegex(MigrationStateError, "^Migration action failed safely\\.$"):
                publish_staged_directories(self.root, "migration-001", lambda source, target: None)

    def test_verify_requires_trusted_phase_before_docker_or_verification_side_effects(self) -> None:
        capacity_path = self._prepare_capacity_state()
        self._prepare_staging_data()
        (capacity_path.parent / "phase.json").unlink()
        commands: list[list[str]] = []

        with self.assertRaisesRegex(MigrationStateError, "^Migration action failed safely\\.$"):
            verify_and_publish_backend_data(
                self.root,
                "migration-001",
                lambda command: commands.append(command)
                or subprocess.CompletedProcess(command, 0, stdout="false\n", stderr=""),
            )

        self.assertEqual(commands, [])
        self.assertFalse((capacity_path.parent / "verification").exists())
        self.assertFalse((self.root / "data" / "backend").exists())

    def test_verify_preserves_original_verification_trees_then_merges_only_staging(self) -> None:
        self._prepare_capacity_state()
        staging_root = self._prepare_staging_data()
        nested_uploads = staging_root / "backend" / "uploads"
        nested_uploads.mkdir()
        (nested_uploads / "nested-only.txt").write_bytes(b"nested")
        (nested_uploads / "same.txt").write_bytes(b"same")
        (staging_root / "uploads" / "same.txt").write_bytes(b"same")
        attempt = MIGRATION_MODULE._load_attempt_record(
            self.root,
            "migration-001",
            required=True,
        )
        MIGRATION_MODULE._replace_attempt_record(
            self.root,
            "migration-001",
            attempt,
            phase="staged",
            topology="staging",
            staging=MIGRATION_MODULE._digest_pair(staging_root),
        )
        commands: list[list[str]] = []

        def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
            commands.append(command)
            if command[:2] == ["docker", "inspect"]:
                stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
                return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")
            source, destination = self._copy_command_parts(command)
            source_directory = {
                "tos-backend:/app/data/.": staging_root / "backend",
                "tos-backend:/app/uploads/.": staging_root / "uploads",
            }[source]
            shutil.copytree(source_directory, destination, dirs_exist_ok=True)
            return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

        with self._capacity_patches(free_bytes=1_073_741_824, free_inodes=0):
            result = verify_and_publish_backend_data(self.root, "migration-001", run_command)

        verification_root = staging_root.parent / "verification"
        self.assertEqual(
            (verification_root / "backend" / "uploads" / "nested-only.txt").read_bytes(),
            b"nested",
        )
        self.assertEqual((verification_root / "backend" / "uploads" / "same.txt").read_bytes(), b"same")
        self.assertEqual((verification_root / "uploads" / "same.txt").read_bytes(), b"same")
        self.assertFalse((self.root / "data" / "backend" / "uploads").exists())
        self.assertEqual((self.root / "data" / "uploads" / "nested-only.txt").read_bytes(), b"nested")
        self.assertEqual((self.root / "data" / "uploads" / "same.txt").read_bytes(), b"same")
        self.assertEqual(result["backend"].file_count, 1)
        self.assertEqual(result["uploads"].file_count, 3)
        phase = json.loads((staging_root.parent / "phase.json").read_text(encoding="utf-8"))
        self.assertEqual(phase["phase"], "published")
        self.assertEqual(phase["container_id"], "container-001")
        self.assertEqual(phase["image_id"], "sha256:image-001")

    def test_published_requires_restricted_sanitized_manifest_and_clean_write_probes(self) -> None:
        self._prepare_capacity_state()
        container_data = self.root / "container-data"
        container_uploads = self.root / "container-uploads"
        container_data.mkdir()
        container_uploads.mkdir()
        (container_data / "state.sqlite3").write_bytes(b"database")
        (container_uploads / "input.xlsx").write_bytes(b"workbook")

        def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
            if command[:2] == ["docker", "inspect"]:
                stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
                return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")
            source, destination = self._copy_command_parts(command)
            source_directory = {
                "tos-backend:/app/data/.": container_data,
                "tos-backend:/app/uploads/.": container_uploads,
            }[source]
            shutil.copytree(source_directory, destination, dirs_exist_ok=True)
            return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

        with self._capacity_patches(free_bytes=1_073_741_824, free_inodes=10):
            copy_backend_data(self.root, "migration-001", run_command)
        with self._capacity_patches(free_bytes=1_073_741_824, free_inodes=10):
            verify_and_publish_backend_data(self.root, "migration-001", run_command)

        state_directory = self.root / "state" / "migrations" / "migration-001"
        manifest_path = state_directory / "publish-manifest.json"
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        self.assertEqual(
            set(manifest),
            {
                "attempt_id",
                "backend",
                "container_id",
                "image_id",
                "migration_id",
                "owner_gid",
                "owner_uid",
                "uploads",
            },
        )
        self.assertEqual(set(manifest["backend"]), {"file_count", "sha256", "total_bytes"})
        self.assertEqual(set(manifest["uploads"]), {"file_count", "sha256", "total_bytes"})
        self.assertEqual(manifest["owner_uid"], self.owner_uid)
        self.assertEqual(manifest["owner_gid"], self.owner_gid)
        manifest_text = manifest_path.read_text(encoding="utf-8")
        self.assertNotIn("state.sqlite3", manifest_text)
        self.assertNotIn("input.xlsx", manifest_text)
        self.assertNotIn(str(self.root), manifest_text)
        if os.name != "nt":
            self.assertEqual(stat.S_IMODE(manifest_path.stat().st_mode), 0o600)
        probe_name = MIGRATION_MODULE.WRITE_PROBE_NAME
        self.assertFalse((self.root / "data" / "backend" / probe_name).exists())
        self.assertFalse((self.root / "data" / "uploads" / probe_name).exists())
        self.assertEqual(
            json.loads((state_directory / "phase.json").read_text(encoding="utf-8"))["phase"],
            "published",
        )

    def test_phase_commit_reported_failure_records_partial_without_claiming_published(self) -> None:
        self._prepare_capacity_state()
        container_data = self.root / "container-data"
        container_uploads = self.root / "container-uploads"
        container_data.mkdir()
        container_uploads.mkdir()
        (container_data / "state.sqlite3").write_bytes(b"database")
        (container_uploads / "input.xlsx").write_bytes(b"workbook")

        def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
            if command[:2] == ["docker", "inspect"]:
                stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
                return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")
            source, destination = self._copy_command_parts(command)
            source_directory = {
                "tos-backend:/app/data/.": container_data,
                "tos-backend:/app/uploads/.": container_uploads,
            }[source]
            shutil.copytree(source_directory, destination, dirs_exist_ok=True)
            return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

        with self._capacity_patches(free_bytes=1_073_741_824, free_inodes=10):
            copy_backend_data(self.root, "migration-001", run_command)

        real_write_phase = MIGRATION_MODULE._write_phase_record

        def commit_published_then_report_fsync_failure(*args: object, **kwargs: object) -> object:
            result = real_write_phase(*args, **kwargs)
            if args[3] == "published":
                raise MigrationStateError("Migration action failed safely.")
            return result

        with mock.patch.object(
            MIGRATION_MODULE,
            "_write_phase_record",
            side_effect=commit_published_then_report_fsync_failure,
        ):
            with self._capacity_patches(free_bytes=1_073_741_824, free_inodes=10):
                with self.assertRaises(MigrationStateError):
                    verify_and_publish_backend_data(self.root, "migration-001", run_command)

        state_directory = self.root / "state" / "migrations" / "migration-001"
        self.assertEqual(
            json.loads((state_directory / "phase.json").read_text(encoding="utf-8"))["phase"],
            "publish_partial",
        )
        attempt = json.loads((state_directory / "attempt.json").read_text(encoding="utf-8"))
        self.assertEqual(
            (attempt["phase"], attempt["topology"]),
            ("publish_partial", "both_final_uncommitted"),
        )
        self.assertTrue((state_directory / "publish-manifest.json").is_file())
        self.assertTrue((self.root / "data" / "backend").is_dir())
        self.assertTrue((self.root / "data" / "uploads").is_dir())

    def test_publish_validates_owner_without_attempting_host_owner_mutation(self) -> None:
        self._prepare_verifying_phase_state()
        staging_root = self._prepare_staging_data()
        rename_calls: list[tuple[Path, Path]] = []

        def rename_path(source: Path, destination: Path) -> None:
            rename_calls.append((source, destination))
            source.rename(destination)

        with mock.patch.object(
            MIGRATION_MODULE,
            "_set_recursive_owner",
            side_effect=AssertionError("host owner mutation is forbidden"),
        ):
            with mock.patch.object(MIGRATION_MODULE, "_run_write_probe"):
                publish_staged_directories(
                    self.root,
                    "migration-001",
                    rename_path,
                )

        self.assertEqual(len(rename_calls), 2)
        self.assertFalse((staging_root / "backend").exists())
        self.assertFalse((staging_root / "uploads").exists())
        self.assertTrue((self.root / "data" / "backend").is_dir())
        self.assertTrue((self.root / "data" / "uploads").is_dir())

    def test_posix_write_probe_uses_isolated_docker_container_with_frozen_identity(self) -> None:
        probe_directory = self.root / "probe-contract"
        probe_directory.mkdir()
        image_id = "sha256:" + ("a" * 64)
        commands: list[list[str]] = []

        def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
            commands.append(command)
            return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

        with mock.patch.object(MIGRATION_MODULE.os, "name", "posix"):
            MIGRATION_MODULE._run_write_probe(
                probe_directory,
                12001,
                12002,
                image_id,
                run_command,
            )

        self.assertEqual(len(commands), 1)
        command = commands[0]
        self.assertEqual(command[:2], ["docker", "run"])
        self.assertIn("--rm", command)
        self.assertEqual(command[command.index("--network") + 1], "none")
        self.assertIn("--read-only", command)
        self.assertEqual(command[command.index("--cap-drop") + 1], "ALL")
        self.assertEqual(command[command.index("--pull") + 1], "never")
        self.assertEqual(command[command.index("--user") + 1], "12001:12002")
        mount_value = command[command.index("--mount") + 1]
        self.assertEqual(
            mount_value,
            f"type=bind,source={probe_directory.resolve()},target=/probe",
        )
        self.assertEqual(command[command.index("--entrypoint") + 1], "python")
        self.assertIn(image_id, command)
        self.assertIn(MIGRATION_MODULE.WRITE_PROBE_SCRIPT, command)

    def test_posix_write_probe_docker_failure_is_sanitized_and_fail_closed(self) -> None:
        probe_directory = self.root / "probe-failure"
        probe_directory.mkdir()

        def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
            return subprocess.CompletedProcess(
                command,
                125,
                stdout="private output",
                stderr="private docker error",
            )

        with mock.patch.object(MIGRATION_MODULE.os, "name", "posix"):
            with self.assertRaisesRegex(
                MigrationStateError,
                "^Migration action failed safely\\.$",
            ):
                MIGRATION_MODULE._run_write_probe(
                    probe_directory,
                    0,
                    0,
                    "sha256:" + ("b" * 64),
                    run_command,
                )

    def test_recursive_owner_validation_failure_stops_before_first_publish_rename(self) -> None:
        self._prepare_verifying_phase_state()
        staging_root = self._prepare_staging_data()
        rename_calls: list[tuple[Path, Path]] = []
        owner_validation_calls = 0

        def fail_second_owner_validation(*_args: object) -> None:
            nonlocal owner_validation_calls
            owner_validation_calls += 1
            if owner_validation_calls == 2:
                raise MigrationStateError("Migration action failed safely.")

        def rename_path(source: Path, destination: Path) -> None:
            rename_calls.append((source, destination))
            source.rename(destination)

        with mock.patch.object(
            MIGRATION_MODULE,
            "_assert_recursive_owner",
            create=True,
            side_effect=fail_second_owner_validation,
        ):
            with self.assertRaisesRegex(
                MigrationStateError,
                "^Migration action failed safely\\.$",
            ):
                publish_staged_directories(
                    self.root,
                    "migration-001",
                    rename_path,
                )

        self.assertEqual(owner_validation_calls, 2)
        self.assertEqual(rename_calls, [])
        self.assertTrue((staging_root / "backend").is_dir())
        self.assertTrue((staging_root / "uploads").is_dir())
        self.assertFalse((self.root / "data" / "backend").exists())
        self.assertFalse((self.root / "data" / "uploads").exists())

    def test_recursive_owner_mismatch_compensates_and_never_marks_published(self) -> None:
        capacity_path = self._prepare_capacity_state()
        capacity = json.loads(capacity_path.read_text(encoding="utf-8"))
        capacity["owner_uid"] = self.owner_uid + 1
        capacity_path.write_text(json.dumps(capacity, sort_keys=True), encoding="utf-8")
        capacity_path.chmod(0o600)
        container_data = self.root / "container-data"
        container_uploads = self.root / "container-uploads"
        container_data.mkdir()
        container_uploads.mkdir()
        (container_data / "state.sqlite3").write_bytes(b"database")
        (container_uploads / "input.xlsx").write_bytes(b"workbook")

        def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
            if command[:2] == ["docker", "inspect"]:
                stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
                return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")
            source, destination = self._copy_command_parts(command)
            source_directory = {
                "tos-backend:/app/data/.": container_data,
                "tos-backend:/app/uploads/.": container_uploads,
            }[source]
            shutil.copytree(source_directory, destination, dirs_exist_ok=True)
            return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

        with self._capacity_patches(free_bytes=1_073_741_824, free_inodes=10):
            copy_backend_data(self.root, "migration-001", run_command)
        with self._capacity_patches(free_bytes=1_073_741_824, free_inodes=10):
            with self.assertRaises(MigrationStateError):
                verify_and_publish_backend_data(self.root, "migration-001", run_command)

        state_directory = capacity_path.parent
        self.assertTrue((state_directory / "staging" / "backend").is_dir())
        self.assertTrue((state_directory / "staging" / "uploads").is_dir())
        self.assertFalse((self.root / "data" / "backend").exists())
        self.assertFalse((self.root / "data" / "uploads").exists())
        self.assertNotEqual(
            json.loads((state_directory / "phase.json").read_text(encoding="utf-8"))["phase"],
            "published",
        )

    def test_write_probe_collision_compensates_and_preserves_existing_file(self) -> None:
        self._prepare_capacity_state()
        container_data = self.root / "container-data"
        container_uploads = self.root / "container-uploads"
        container_data.mkdir()
        container_uploads.mkdir()
        probe_name = ".tos-backend-migration-write-probe"
        (container_data / probe_name).write_bytes(b"business-owned")
        (container_uploads / "input.xlsx").write_bytes(b"workbook")

        def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
            if command[:2] == ["docker", "inspect"]:
                stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
                return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")
            source, destination = self._copy_command_parts(command)
            source_directory = {
                "tos-backend:/app/data/.": container_data,
                "tos-backend:/app/uploads/.": container_uploads,
            }[source]
            shutil.copytree(source_directory, destination, dirs_exist_ok=True)
            return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

        with self._capacity_patches(free_bytes=1_073_741_824, free_inodes=10):
            copy_backend_data(self.root, "migration-001", run_command)
        with self._capacity_patches(free_bytes=1_073_741_824, free_inodes=10):
            with self.assertRaises(MigrationStateError):
                verify_and_publish_backend_data(self.root, "migration-001", run_command)

        state_directory = self.root / "state" / "migrations" / "migration-001"
        restored_probe = state_directory / "staging" / "backend" / probe_name
        self.assertEqual(restored_probe.read_bytes(), b"business-owned")
        self.assertFalse((self.root / "data" / "backend").exists())
        self.assertNotEqual(
            json.loads((state_directory / "phase.json").read_text(encoding="utf-8"))["phase"],
            "published",
        )

    def test_merge_rejects_nested_only_file_replaced_after_scan_without_moving_it(self) -> None:
        backend_root = self.root / "staging" / "backend"
        uploads_root = self.root / "staging" / "uploads"
        nested_root = backend_root / "uploads"
        nested_root.mkdir(parents=True)
        uploads_root.mkdir(parents=True)
        nested_file = nested_root / "replace.txt"
        nested_file.write_bytes(b"scanned")

        def replace_scanned_file() -> None:
            replacement = nested_root / "replacement.tmp"
            replacement.write_bytes(b"unverified")
            os.replace(replacement, nested_file)

        with self._mutate_after_initial_upload_scan(replace_scanned_file):
            with self.assertRaisesRegex(MigrationStateError, "^Migration action failed safely\\.$"):
                merge_staged_uploads(backend_root, uploads_root)

        self.assertEqual(nested_file.read_bytes(), b"unverified")
        self.assertFalse((uploads_root / "replace.txt").exists())

    def test_merge_rejects_identical_file_replaced_after_scan_without_unlinking_it(self) -> None:
        backend_root = self.root / "staging" / "backend"
        uploads_root = self.root / "staging" / "uploads"
        nested_root = backend_root / "uploads"
        nested_root.mkdir(parents=True)
        uploads_root.mkdir(parents=True)
        nested_file = nested_root / "same.txt"
        canonical_file = uploads_root / "same.txt"
        nested_file.write_bytes(b"same")
        canonical_file.write_bytes(b"same")

        def replace_duplicate() -> None:
            replacement = nested_root / "replacement.tmp"
            replacement.write_bytes(b"changed")
            os.replace(replacement, nested_file)

        with self._mutate_after_initial_upload_scan(replace_duplicate):
            with self.assertRaisesRegex(MigrationStateError, "^Migration action failed safely\\.$"):
                merge_staged_uploads(backend_root, uploads_root)

        self.assertEqual(nested_file.read_bytes(), b"changed")
        self.assertEqual(canonical_file.read_bytes(), b"same")

    def test_merge_rejects_directory_content_added_after_scan_without_moving_tree(self) -> None:
        backend_root = self.root / "staging" / "backend"
        uploads_root = self.root / "staging" / "uploads"
        nested_root = backend_root / "uploads"
        moved_directory = nested_root / "directory"
        moved_directory.mkdir(parents=True)
        uploads_root.mkdir(parents=True)
        (moved_directory / "scanned.txt").write_bytes(b"scanned")

        def add_unverified_entry() -> None:
            (moved_directory / "late.txt").write_bytes(b"late")

        with self._mutate_after_initial_upload_scan(add_unverified_entry):
            with self.assertRaisesRegex(MigrationStateError, "^Migration action failed safely\\.$"):
                merge_staged_uploads(backend_root, uploads_root)

        self.assertTrue((moved_directory / "late.txt").is_file())
        self.assertFalse((uploads_root / "directory").exists())

    def test_merge_rejects_file_replaced_by_symlink_after_scan(self) -> None:
        backend_root = self.root / "staging" / "backend"
        uploads_root = self.root / "staging" / "uploads"
        nested_root = backend_root / "uploads"
        nested_root.mkdir(parents=True)
        uploads_root.mkdir(parents=True)
        nested_file = nested_root / "replace.txt"
        nested_file.write_bytes(b"scanned")
        link_target = nested_root / "target.txt"
        link_target.write_bytes(b"target")

        def replace_with_symlink() -> None:
            nested_file.unlink()
            nested_file.symlink_to(link_target)

        try:
            probe = nested_root / "probe-link"
            probe.symlink_to(link_target)
            probe.unlink()
        except OSError as error:
            self.skipTest(f"Symbolic links are unavailable: {error}")

        with self._mutate_after_initial_upload_scan(replace_with_symlink):
            with self.assertRaisesRegex(MigrationStateError, "^Migration action failed safely\\.$"):
                merge_staged_uploads(backend_root, uploads_root)

        self.assertTrue(nested_file.is_symlink())
        self.assertFalse((uploads_root / "replace.txt").exists())

    @unittest.skipUnless(hasattr(os, "mkfifo") and os.name != "nt", "FIFO is unavailable")
    def test_merge_rejects_file_replaced_by_fifo_after_scan_without_blocking(self) -> None:
        backend_root = self.root / "staging" / "backend"
        uploads_root = self.root / "staging" / "uploads"
        nested_root = backend_root / "uploads"
        nested_root.mkdir(parents=True)
        uploads_root.mkdir(parents=True)
        nested_file = nested_root / "replace.txt"
        nested_file.write_bytes(b"scanned")

        def replace_with_fifo() -> None:
            nested_file.unlink()
            os.mkfifo(nested_file)

        with self._mutate_after_initial_upload_scan(replace_with_fifo):
            with self.assertRaisesRegex(MigrationStateError, "^Migration action failed safely\\.$"):
                merge_staged_uploads(backend_root, uploads_root)

        self.assertFalse((uploads_root / "replace.txt").exists())

    def test_merge_rejects_source_name_replaced_after_verified_open_and_restores_topology(self) -> None:
        backend_root = self.root / "staging" / "backend"
        uploads_root = self.root / "staging" / "uploads"
        nested_root = backend_root / "uploads"
        nested_root.mkdir(parents=True)
        uploads_root.mkdir(parents=True)
        source_file = nested_root / "move.txt"
        source_file.write_bytes(b"verified")
        replacement = backend_root / "replacement.bin"
        replacement.write_bytes(b"unverified")
        real_open = MIGRATION_MODULE._open_verified_anchored_entry
        swapped = False

        def swap_name_after_open(*args: object, **kwargs: object) -> tuple[int | None, int]:
            nonlocal swapped
            parent_descriptor, entry_descriptor = real_open(*args, **kwargs)
            root, _root_manifest, relative_path, _expected = args
            if root == nested_root and relative_path == Path("move.txt") and not swapped:
                if entry_descriptor >= 0:
                    os.close(entry_descriptor)
                    entry_descriptor = -1
                os.replace(replacement, source_file)
                swapped = True
            return parent_descriptor, entry_descriptor

        with mock.patch.object(
            MIGRATION_MODULE,
            "_open_verified_anchored_entry",
            side_effect=swap_name_after_open,
        ):
            with self.assertRaisesRegex(MigrationStateError, "^Migration action failed safely\\.$"):
                merge_staged_uploads(backend_root, uploads_root)

        self.assertTrue(source_file.is_file())
        self.assertEqual(source_file.read_bytes(), b"unverified")
        self.assertFalse((uploads_root / "move.txt").exists())

    def test_merge_concurrent_destination_creation_is_not_overwritten(self) -> None:
        backend_root = self.root / "staging" / "backend"
        uploads_root = self.root / "staging" / "uploads"
        nested_root = backend_root / "uploads"
        nested_root.mkdir(parents=True)
        uploads_root.mkdir(parents=True)
        source_file = nested_root / "move.txt"
        destination_file = uploads_root / "move.txt"
        source_file.write_bytes(b"verified")
        real_open = MIGRATION_MODULE._open_verified_anchored_entry
        created = False

        def create_destination_after_open(
            *args: object, **kwargs: object
        ) -> tuple[int | None, int]:
            nonlocal created
            result = real_open(*args, **kwargs)
            root, _root_manifest, relative_path, _expected = args
            if root == nested_root and relative_path == Path("move.txt") and not created:
                destination_file.write_bytes(b"concurrent")
                created = True
            return result

        with mock.patch.object(
            MIGRATION_MODULE,
            "_open_verified_anchored_entry",
            side_effect=create_destination_after_open,
        ):
            with self.assertRaisesRegex(MigrationStateError, "^Migration action failed safely\\.$"):
                merge_staged_uploads(backend_root, uploads_root)

        self.assertEqual(source_file.read_bytes(), b"verified")
        self.assertEqual(destination_file.read_bytes(), b"concurrent")

    def test_linux_no_replace_contract_uses_kernel_flag_and_never_falls_back(self) -> None:
        calls: list[tuple[object, ...]] = []

        class FakeRenameAt2:
            argtypes: object = None
            restype: object = None

            def __call__(self, *args: object) -> int:
                calls.append(args)
                return 0

        fake_library = SimpleNamespace(renameat2=FakeRenameAt2())
        with mock.patch.object(
            MIGRATION_MODULE.ctypes,
            "CDLL",
            return_value=fake_library,
        ):
            MIGRATION_MODULE._rename_noreplace_at(11, "source", 22, "destination")

        self.assertEqual(
            calls,
            [(11, b"source", 22, b"destination", MIGRATION_MODULE.RENAME_NOREPLACE)],
        )

        with mock.patch.object(
            MIGRATION_MODULE.ctypes,
            "CDLL",
            return_value=SimpleNamespace(),
        ):
            with mock.patch.object(
                MIGRATION_MODULE.os,
                "rename",
                side_effect=AssertionError("must not use an overwrite-capable fallback"),
            ):
                with self.assertRaisesRegex(
                    MigrationStateError, "^Migration action failed safely\\.$"
                ):
                    MIGRATION_MODULE._rename_noreplace_at(
                        11, "source", 22, "destination"
                    )

    def test_default_publish_rename_fails_closed_when_noreplace_is_unavailable(self) -> None:
        source = self.root / "source-directory"
        destination = self.root / "destination-directory"
        source.mkdir()
        (source / "keep.txt").write_bytes(b"keep")

        with mock.patch.object(MIGRATION_MODULE.os, "name", "posix"):
            with mock.patch.object(
                MIGRATION_MODULE,
                "_rename_noreplace_at",
                side_effect=MigrationStateError("Migration action failed safely."),
            ):
                with self.assertRaisesRegex(
                    MigrationStateError,
                    "^Migration action failed safely\\.$",
                ):
                    MIGRATION_MODULE._default_rename_path(source, destination)

        self.assertEqual((source / "keep.txt").read_bytes(), b"keep")
        self.assertFalse(destination.exists())

    def test_merge_post_move_identity_mismatch_is_reversed_before_publish(self) -> None:
        backend_root = self.root / "staging" / "backend"
        uploads_root = self.root / "staging" / "uploads"
        nested_root = backend_root / "uploads"
        nested_root.mkdir(parents=True)
        uploads_root.mkdir(parents=True)
        source_file = nested_root / "move.txt"
        destination_file = uploads_root / "move.txt"
        source_file.write_bytes(b"verified")
        replacement = backend_root / "replacement.bin"
        replacement.write_bytes(b"post-move-unverified")
        real_assert = getattr(MIGRATION_MODULE, "_assert_anchored_tree_manifest", None)
        mutated = False

        def mutate_before_post_move_check(root: Path, expected: object) -> None:
            nonlocal mutated
            if (
                root == uploads_root
                and Path("move.txt") in expected.entries
                and not mutated
            ):
                os.replace(replacement, destination_file)
                mutated = True
            if real_assert is not None:
                real_assert(root, expected)

        with mock.patch.object(
            MIGRATION_MODULE,
            "_assert_anchored_tree_manifest",
            create=True,
            side_effect=mutate_before_post_move_check,
        ):
            with self.assertRaisesRegex(MigrationStateError, "^Migration action failed safely\\.$"):
                merge_staged_uploads(backend_root, uploads_root)

        self.assertEqual(source_file.read_bytes(), b"post-move-unverified")
        self.assertFalse(destination_file.exists())

    def test_merge_duplicate_name_race_is_quarantined_and_not_unlinked(self) -> None:
        backend_root = self.root / "staging" / "backend"
        uploads_root = self.root / "staging" / "uploads"
        nested_root = backend_root / "uploads"
        nested_root.mkdir(parents=True)
        uploads_root.mkdir(parents=True)
        nested_file = nested_root / "same.txt"
        canonical_file = uploads_root / "same.txt"
        nested_file.write_bytes(b"same")
        canonical_file.write_bytes(b"same")
        replacement = backend_root / "replacement.bin"
        replacement.write_bytes(b"unverified")
        real_open = MIGRATION_MODULE._open_verified_anchored_entry
        swapped = False

        def swap_duplicate_after_open(
            *args: object, **kwargs: object
        ) -> tuple[int | None, int]:
            nonlocal swapped
            parent_descriptor, entry_descriptor = real_open(*args, **kwargs)
            root, _root_manifest, relative_path, _expected = args
            if root == nested_root and relative_path == Path("same.txt") and not swapped:
                if entry_descriptor >= 0:
                    os.close(entry_descriptor)
                    entry_descriptor = -1
                os.replace(replacement, nested_file)
                swapped = True
            return parent_descriptor, entry_descriptor

        with mock.patch.object(
            MIGRATION_MODULE,
            "_open_verified_anchored_entry",
            side_effect=swap_duplicate_after_open,
        ):
            with self.assertRaisesRegex(MigrationStateError, "^Migration action failed safely\\.$"):
                merge_staged_uploads(backend_root, uploads_root)

        self.assertEqual(nested_file.read_bytes(), b"unverified")
        self.assertEqual(canonical_file.read_bytes(), b"same")
        self.assertEqual(list(backend_root.parent.parent.glob(".uploads-quarantine-*")), [])

    def test_verify_rejects_stale_phase_container_id_before_copy_or_phase_write(self) -> None:
        capacity_path = self._prepare_capacity_state(container_id="container-001")
        staging_root = self._prepare_staging_data()
        self._prepare_phase_state(container_id="stale-container")
        commands: list[list[str]] = []

        def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
            commands.append(command)
            if command[:2] == ["docker", "inspect"]:
                stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
                return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")
            source, destination = self._copy_command_parts(command)
            source_directory = {
                "tos-backend:/app/data/.": staging_root / "backend",
                "tos-backend:/app/uploads/.": staging_root / "uploads",
            }[source]
            shutil.copytree(source_directory, destination, dirs_exist_ok=True)
            return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

        with self._capacity_patches(free_bytes=1_073_741_824, free_inodes=0):
            with self.assertRaisesRegex(
                MigrationStateError,
                "^Migration requires manual recovery\\.$",
            ):
                verify_and_publish_backend_data(self.root, "migration-001", run_command)

        self.assertEqual(
            commands,
            [
                ["docker", "inspect", "--format", "{{.State.Running}}", "tos-backend"],
                ["docker", "inspect", "--format", "{{.Id}}", "tos-backend"],
            ],
        )
        self.assertFalse((capacity_path.parent / "verification").exists())
        self.assertFalse((self.root / "data" / "backend").exists())
        phase = json.loads((capacity_path.parent / "phase.json").read_text(encoding="utf-8"))
        self.assertEqual((phase["phase"], phase["result"]), ("source_stopped", "succeeded"))

    def test_verify_rejects_nonbaseline_phase_before_docker_or_filesystem_side_effects(self) -> None:
        capacity_path = self._prepare_capacity_state()
        self._prepare_staging_data()
        self._prepare_phase_state(
            payload={
                "migration_id": "migration-001",
                "phase": "verifying",
                "recorded_at": "2026-08-21T00:00:00+00:00",
                "container_id": "container-001",
                "image_id": "sha256:image-001",
                "result": "in_progress",
            }
        )
        (capacity_path.parent / "attempt.json").unlink()
        commands: list[list[str]] = []

        def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
            commands.append(command)
            if command[:2] == ["docker", "inspect"]:
                stdout = "false\n" if command[3] == "{{.State.Running}}" else "container-001\n"
                return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")
            raise AssertionError("unowned verification state must not copy container data")

        with self._capacity_patches(free_bytes=1_073_741_824, free_inodes=0):
            with self.assertRaises(MigrationStateError):
                verify_and_publish_backend_data(
                    self.root,
                    "migration-001",
                    run_command,
                )

        self.assertEqual(
            commands,
            [
                ["docker", "inspect", "--format", "{{.State.Running}}", "tos-backend"],
                ["docker", "inspect", "--format", "{{.Id}}", "tos-backend"],
            ],
        )
        self.assertFalse((capacity_path.parent / "verification").exists())

    def test_publish_rejects_invalid_phase_result_pair_before_rename(self) -> None:
        self._prepare_phase_state(
            payload={
                "migration_id": "migration-001",
                "phase": "source_stopped",
                "recorded_at": "2026-08-21T00:00:00+00:00",
                "container_id": "container-001",
                "image_id": "sha256:image-001",
                "result": "partial",
            }
        )
        staging_root = self._prepare_staging_data()

        with self.assertRaisesRegex(MigrationStateError, "^Migration action failed safely\\.$"):
            publish_staged_directories(
                self.root,
                "migration-001",
                lambda source, destination: source.rename(destination),
            )

        self.assertTrue((staging_root / "backend").is_dir())
        self.assertTrue((staging_root / "uploads").is_dir())
        self.assertFalse((self.root / "data" / "backend").exists())

    def test_published_phase_write_failure_compensates_both_directories_to_staging(self) -> None:
        self._prepare_verifying_phase_state()
        staging_root = self._prepare_staging_data()
        real_write_phase = MIGRATION_MODULE._write_phase_record

        def fail_published_phase(*args: object, **kwargs: object) -> object:
            phase = args[3]
            if phase == "published":
                raise MigrationStateError("private phase write failure")
            return real_write_phase(*args, **kwargs)

        with mock.patch.object(
            MIGRATION_MODULE,
            "_write_phase_record",
            side_effect=fail_published_phase,
        ):
            with self.assertRaisesRegex(MigrationStateError, "^Migration action failed safely\\.$"):
                publish_staged_directories(
                    self.root,
                    "migration-001",
                    lambda source, destination: source.rename(destination),
                )

        self.assertTrue((staging_root / "backend").is_dir())
        self.assertTrue((staging_root / "uploads").is_dir())
        self.assertFalse((self.root / "data" / "backend").exists())
        self.assertFalse((self.root / "data" / "uploads").exists())
        phase = json.loads((staging_root.parent / "phase.json").read_text(encoding="utf-8"))
        self.assertEqual((phase["phase"], phase["result"]), ("verifying", "in_progress"))

    def test_published_phase_write_and_uploads_rollback_failure_records_partial_topology(self) -> None:
        self._prepare_verifying_phase_state()
        staging_root = self._prepare_staging_data()
        real_write_phase = MIGRATION_MODULE._write_phase_record
        rename_count = 0

        def fail_published_phase(*args: object, **kwargs: object) -> object:
            phase = args[3]
            if phase == "published":
                raise MigrationStateError("private phase write failure")
            return real_write_phase(*args, **kwargs)

        def fail_uploads_rollback(source: Path, destination: Path) -> None:
            nonlocal rename_count
            rename_count += 1
            if rename_count == 3:
                raise OSError("private uploads rollback failure")
            source.rename(destination)

        with mock.patch.object(
            MIGRATION_MODULE,
            "_write_phase_record",
            side_effect=fail_published_phase,
        ):
            with self.assertRaisesRegex(MigrationStateError, "^Migration action failed safely\\.$"):
                publish_staged_directories(self.root, "migration-001", fail_uploads_rollback)

        self.assertTrue((staging_root / "backend").is_dir())
        self.assertFalse((staging_root / "uploads").exists())
        self.assertFalse((self.root / "data" / "backend").exists())
        self.assertTrue((self.root / "data" / "uploads").is_dir())
        phase = json.loads((staging_root.parent / "phase.json").read_text(encoding="utf-8"))
        self.assertEqual((phase["phase"], phase["result"]), ("publish_partial", "partial"))

    def test_published_phase_and_partial_marker_failure_preserves_precise_partial_topology(self) -> None:
        self._prepare_verifying_phase_state()
        staging_root = self._prepare_staging_data()
        rename_count = 0

        def fail_all_phase_writes(*args: object, **kwargs: object) -> object:
            raise MigrationStateError("private unwritable phase")

        def fail_backend_rollback(source: Path, destination: Path) -> None:
            nonlocal rename_count
            rename_count += 1
            if rename_count == 4:
                raise OSError("private backend rollback failure")
            source.rename(destination)

        with mock.patch.object(
            MIGRATION_MODULE,
            "_write_phase_record",
            side_effect=fail_all_phase_writes,
        ):
            with self.assertRaisesRegex(MigrationStateError, "^Migration action failed safely\\.$"):
                publish_staged_directories(self.root, "migration-001", fail_backend_rollback)

        self.assertFalse((staging_root / "backend").exists())
        self.assertTrue((staging_root / "uploads").is_dir())
        self.assertTrue((self.root / "data" / "backend").is_dir())
        self.assertFalse((self.root / "data" / "uploads").exists())
        phase = json.loads((staging_root.parent / "phase.json").read_text(encoding="utf-8"))
        self.assertEqual((phase["phase"], phase["result"]), ("verifying", "in_progress"))

    def test_publish_checks_each_staging_directory_filesystem_before_first_rename(self) -> None:
        self._prepare_verifying_phase_state()
        staging_root = self._prepare_staging_data()
        checked_sources: list[Path] = []

        def check_filesystem(source: Path, target_parent: Path) -> None:
            checked_sources.append(source)
            if source.name == "uploads":
                raise MigrationBoundaryError("uploads is a separate mount")

        with mock.patch.object(
            MIGRATION_MODULE,
            "_assert_same_filesystem",
            side_effect=check_filesystem,
        ):
            with self.assertRaises(MigrationBoundaryError):
                publish_staged_directories(
                    self.root,
                    "migration-001",
                    lambda source, destination: source.rename(destination),
                )

        self.assertEqual(
            checked_sources,
            [staging_root / "backend", staging_root / "uploads"],
        )
        self.assertTrue((staging_root / "backend").is_dir())
        self.assertTrue((staging_root / "uploads").is_dir())
        self.assertFalse((self.root / "data" / "backend").exists())

    def test_publish_rejects_every_trusted_non_verifying_phase_without_rename(self) -> None:
        staging_root = self._prepare_staging_data()
        variants = (
            ("source_stopped", "succeeded"),
            ("published", "succeeded"),
            ("publish_partial", "partial"),
        )
        for phase, result in variants:
            with self.subTest(phase=phase):
                self._prepare_phase_state(
                    payload={
                        "migration_id": "migration-001",
                        "phase": phase,
                        "recorded_at": "2026-08-21T00:00:00+00:00",
                        "container_id": "container-001",
                        "image_id": "sha256:image-001",
                        "result": result,
                    }
                )
                calls: list[tuple[Path, Path]] = []

                with self.assertRaisesRegex(
                    MigrationStateError, "^Migration action failed safely\\.$"
                ):
                    publish_staged_directories(
                        self.root,
                        "migration-001",
                        lambda source, destination: calls.append((source, destination)),
                    )

                self.assertEqual(calls, [])
                self.assertTrue((staging_root / "backend").is_dir())
                self.assertTrue((staging_root / "uploads").is_dir())
                self.assertFalse((self.root / "data" / "backend").exists())
                self.assertFalse((self.root / "data" / "uploads").exists())

    def test_published_replace_commit_has_no_post_commit_metadata_rollback_window(self) -> None:
        phase_path = self._prepare_verifying_phase_state()
        staging_root = self._prepare_staging_data()
        real_replace = os.replace
        real_lstat = Path.lstat
        phase_committed = False

        def replace_and_mark(source: object, destination: object) -> None:
            nonlocal phase_committed
            real_replace(source, destination)
            if Path(destination) == phase_path:
                phase_committed = True

        def reject_post_commit_lstat(path: Path, *args: object, **kwargs: object) -> object:
            if phase_committed and path == phase_path:
                raise OSError("private post-commit metadata failure")
            return real_lstat(path, *args, **kwargs)

        with mock.patch.object(MIGRATION_MODULE.os, "replace", side_effect=replace_and_mark):
            with mock.patch.object(
                Path,
                "lstat",
                autospec=True,
                side_effect=reject_post_commit_lstat,
            ):
                publish_error: MigrationStateError | None = None
                try:
                    publish_staged_directories(
                        self.root,
                        "migration-001",
                        lambda source, destination: source.rename(destination),
                    )
                except MigrationStateError as error:
                    publish_error = error

        self.assertIsNone(publish_error)

        self.assertFalse((staging_root / "backend").exists())
        self.assertFalse((staging_root / "uploads").exists())
        self.assertTrue((self.root / "data" / "backend").is_dir())
        self.assertTrue((self.root / "data" / "uploads").is_dir())
        phase = json.loads(phase_path.read_text(encoding="utf-8"))
        self.assertEqual((phase["phase"], phase["result"]), ("published", "succeeded"))

    def test_published_precommit_temp_validation_failure_compensates_directories(self) -> None:
        phase_path = self._prepare_verifying_phase_state()
        staging_root = self._prepare_staging_data()
        real_lstat = Path.lstat

        def reject_oversized_temporary_file(
            path: Path, *args: object, **kwargs: object
        ) -> object:
            metadata = real_lstat(path, *args, **kwargs)
            if path.name.startswith(".phase.") and path.name.endswith(".tmp"):
                values = list(metadata)
                values[6] = MIGRATION_MODULE.PHASE_RECORD_MAX_BYTES + 1
                return os.stat_result(values)
            return metadata

        with mock.patch.object(
            Path,
            "lstat",
            autospec=True,
            side_effect=reject_oversized_temporary_file,
        ):
            with self.assertRaisesRegex(
                MigrationStateError, "^Migration action failed safely\\.$"
            ):
                publish_staged_directories(
                    self.root,
                    "migration-001",
                    lambda source, destination: source.rename(destination),
                )

        self.assertTrue((staging_root / "backend").is_dir())
        self.assertTrue((staging_root / "uploads").is_dir())
        self.assertFalse((self.root / "data" / "backend").exists())
        self.assertFalse((self.root / "data" / "uploads").exists())
        phase = json.loads(phase_path.read_text(encoding="utf-8"))
        self.assertEqual((phase["phase"], phase["result"]), ("verifying", "in_progress"))
        self.assertEqual(list(phase_path.parent.glob(".phase.*.tmp")), [])

    def test_phase_writer_closes_descriptor_and_cleans_temp_when_fchmod_fails(self) -> None:
        phase_path = self._prepare_phase_state()
        phase_record = MIGRATION_MODULE._load_phase_record(self.root, "migration-001")
        real_mkstemp = tempfile.mkstemp
        opened_descriptors: list[int] = []

        def tracked_mkstemp(*args: object, **kwargs: object) -> tuple[int, str]:
            descriptor, temporary_name = real_mkstemp(*args, **kwargs)
            opened_descriptors.append(descriptor)
            return descriptor, temporary_name

        with mock.patch.object(
            MIGRATION_MODULE.tempfile,
            "mkstemp",
            side_effect=tracked_mkstemp,
        ):
            with mock.patch.object(
                MIGRATION_MODULE.os,
                "fchmod",
                side_effect=OSError("private chmod failure"),
            ):
                with self.assertRaisesRegex(MigrationStateError, "^Migration action failed safely\\.$"):
                    MIGRATION_MODULE._write_phase_record(
                        self.root,
                        "migration-001",
                        phase_record,
                        "verifying",
                    )

        with self.assertRaises(OSError):
            os.fstat(opened_descriptors[0])
        self.assertEqual(list(phase_path.parent.glob(".phase.*.tmp")), [])
        self.assertEqual(json.loads(phase_path.read_text(encoding="utf-8"))["phase"], "source_stopped")

    def test_capacity_writer_closes_untransferred_descriptor_on_fchmod_and_fdopen_faults(self) -> None:
        capacity_path = self._prepare_capacity_state()
        snapshot = MIGRATION_MODULE._load_capacity_snapshot(
            self.root,
            "migration-001",
            "container-001",
        )
        self.assertIsNotNone(snapshot)
        assert snapshot is not None
        real_mkstemp = tempfile.mkstemp
        real_close = os.close

        for fault_name in ("fchmod", "fdopen"):
            with self.subTest(fault=fault_name):
                opened: list[int] = []

                def tracked_mkstemp(*args: object, **kwargs: object) -> tuple[int, str]:
                    descriptor, temporary_name = real_mkstemp(*args, **kwargs)
                    opened.append(descriptor)
                    return descriptor, temporary_name

                with mock.patch.object(
                    MIGRATION_MODULE.tempfile,
                    "mkstemp",
                    side_effect=tracked_mkstemp,
                ):
                    with mock.patch.object(
                        MIGRATION_MODULE.os,
                        fault_name,
                        side_effect=OSError(f"private {fault_name} failure"),
                    ):
                        with mock.patch.object(
                            MIGRATION_MODULE.os,
                            "close",
                            wraps=real_close,
                        ) as close_descriptor:
                            with self.assertRaises((MigrationStateError, OSError)):
                                MIGRATION_MODULE._write_capacity_snapshot(
                                    self.root,
                                    snapshot,
                                )

                self.assertEqual(len(opened), 1)
                descriptor = opened[0]
                try:
                    os.fstat(descriptor)
                except OSError:
                    descriptor_closed = True
                else:
                    descriptor_closed = False
                    real_close(descriptor)
                self.assertTrue(descriptor_closed)
                self.assertEqual(
                    close_descriptor.call_args_list,
                    [mock.call(descriptor)],
                )
                self.assertEqual(list(capacity_path.parent.glob(".capacity.*.tmp")), [])

    def test_fdopen_fault_closes_each_loader_descriptor_exactly_once(self) -> None:
        capacity_path = self._prepare_capacity_state()
        self._prepare_staging_data()
        state_directory = capacity_path.parent
        manifest_path = state_directory / "publish-manifest.json"
        manifest_path.write_text("{}", encoding="utf-8")
        manifest_path.chmod(0o600)
        hash_path = self.root / "hash-source.bin"
        hash_path.write_bytes(b"payload")
        hash_metadata = hash_path.lstat()
        real_open = os.open
        real_close = os.close

        operations = (
            (
                "capacity",
                lambda: MIGRATION_MODULE._load_capacity_snapshot(
                    self.root,
                    "migration-001",
                    "container-001",
                ),
            ),
            (
                "attempt",
                lambda: MIGRATION_MODULE._load_attempt_record(
                    self.root,
                    "migration-001",
                    required=True,
                ),
            ),
            (
                "phase",
                lambda: MIGRATION_MODULE._load_phase_record(
                    self.root,
                    "migration-001",
                ),
            ),
            (
                "publish_manifest",
                lambda: MIGRATION_MODULE._load_publish_manifest(
                    state_directory,
                    "migration-001",
                    {},
                ),
            ),
            (
                "hash_regular",
                lambda: MIGRATION_MODULE._hash_open_regular_file(
                    hash_path,
                    hash_metadata,
                ),
            ),
        )

        for operation_name, operation in operations:
            with self.subTest(operation=operation_name):
                opened: list[int] = []

                def tracked_open(*args: object, **kwargs: object) -> int:
                    descriptor = real_open(*args, **kwargs)
                    opened.append(descriptor)
                    return descriptor

                with mock.patch.object(
                    MIGRATION_MODULE.os,
                    "open",
                    side_effect=tracked_open,
                ):
                    with mock.patch.object(
                        MIGRATION_MODULE.os,
                        "fdopen",
                        side_effect=OSError("private fdopen failure"),
                    ):
                        with mock.patch.object(
                            MIGRATION_MODULE.os,
                            "close",
                            wraps=real_close,
                        ) as close_descriptor:
                            try:
                                operation()
                            except MigrationStateError:
                                pass

                self.assertEqual(len(opened), 1)
                descriptor = opened[0]
                try:
                    os.fstat(descriptor)
                except OSError:
                    descriptor_closed = True
                else:
                    descriptor_closed = False
                    real_close(descriptor)
                self.assertTrue(descriptor_closed)
                self.assertEqual(
                    close_descriptor.call_args_list,
                    [mock.call(descriptor)],
                )

    def test_read_fault_closes_transferred_loader_descriptor_without_double_close(self) -> None:
        capacity_path = self._prepare_capacity_state()
        self._prepare_staging_data()
        state_directory = capacity_path.parent
        manifest_path = state_directory / "publish-manifest.json"
        manifest_path.write_text("{}", encoding="utf-8")
        manifest_path.chmod(0o600)
        hash_path = self.root / "hash-read-source.bin"
        hash_path.write_bytes(b"payload")
        hash_metadata = hash_path.lstat()
        real_open = os.open
        real_close = os.close

        operations = (
            lambda: MIGRATION_MODULE._load_capacity_snapshot(
                self.root,
                "migration-001",
                "container-001",
            ),
            lambda: MIGRATION_MODULE._load_attempt_record(
                self.root,
                "migration-001",
                required=True,
            ),
            lambda: MIGRATION_MODULE._load_phase_record(
                self.root,
                "migration-001",
            ),
            lambda: MIGRATION_MODULE._load_publish_manifest(
                state_directory,
                "migration-001",
                {},
            ),
            lambda: MIGRATION_MODULE._hash_open_regular_file(
                hash_path,
                hash_metadata,
            ),
        )

        for operation in operations:
            opened: list[int] = []
            readers: list[object] = []

            class FaultingReader:
                def __init__(self, descriptor: int) -> None:
                    self.descriptor = descriptor
                    self.close_calls = 0

                def __enter__(self) -> "FaultingReader":
                    return self

                def __exit__(self, *_args: object) -> None:
                    self.close_calls += 1
                    real_close(self.descriptor)

                def fileno(self) -> int:
                    return self.descriptor

                def read(self, *_args: object) -> bytes:
                    raise OSError("private read failure")

            def tracked_open(*args: object, **kwargs: object) -> int:
                descriptor = real_open(*args, **kwargs)
                opened.append(descriptor)
                return descriptor

            def faulting_fdopen(descriptor: int, *_args: object, **_kwargs: object) -> object:
                reader = FaultingReader(descriptor)
                readers.append(reader)
                return reader

            with mock.patch.object(
                MIGRATION_MODULE.os,
                "open",
                side_effect=tracked_open,
            ):
                with mock.patch.object(
                    MIGRATION_MODULE.os,
                    "fdopen",
                    side_effect=faulting_fdopen,
                ):
                    with mock.patch.object(
                        MIGRATION_MODULE.os,
                        "close",
                        wraps=real_close,
                    ) as explicit_close:
                        try:
                            operation()
                        except MigrationStateError:
                            pass

            self.assertEqual(len(opened), 1)
            self.assertEqual(len(readers), 1)
            self.assertEqual(getattr(readers[0], "close_calls"), 1)
            explicit_close.assert_not_called()
            with self.assertRaises(OSError):
                os.fstat(opened[0])

    def test_phase_writer_closes_descriptor_and_cleans_temp_when_fdopen_fails(self) -> None:
        phase_path = self._prepare_phase_state()
        phase_record = MIGRATION_MODULE._load_phase_record(self.root, "migration-001")
        real_mkstemp = tempfile.mkstemp
        opened_descriptors: list[int] = []

        def tracked_mkstemp(*args: object, **kwargs: object) -> tuple[int, str]:
            descriptor, temporary_name = real_mkstemp(*args, **kwargs)
            opened_descriptors.append(descriptor)
            return descriptor, temporary_name

        with mock.patch.object(
            MIGRATION_MODULE.tempfile,
            "mkstemp",
            side_effect=tracked_mkstemp,
        ):
            with mock.patch.object(
                MIGRATION_MODULE.os,
                "fdopen",
                side_effect=OSError("private fdopen failure"),
            ):
                with self.assertRaisesRegex(MigrationStateError, "^Migration action failed safely\\.$"):
                    MIGRATION_MODULE._write_phase_record(
                        self.root,
                        "migration-001",
                        phase_record,
                        "verifying",
                    )

        with self.assertRaises(OSError):
            os.fstat(opened_descriptors[0])
        self.assertEqual(list(phase_path.parent.glob(".phase.*.tmp")), [])
        self.assertEqual(json.loads(phase_path.read_text(encoding="utf-8"))["phase"], "source_stopped")

    def test_phase_writer_fails_closed_when_parent_directory_fsync_fails(self) -> None:
        phase_path = self._prepare_phase_state()
        phase_record = MIGRATION_MODULE._load_phase_record(self.root, "migration-001")
        with mock.patch.object(
            MIGRATION_MODULE,
            "_fsync_directory",
            side_effect=MigrationStateError("Migration action failed safely."),
        ):
            with self.assertRaisesRegex(
                MigrationStateError,
                "^Migration action failed safely\\.$",
            ):
                MIGRATION_MODULE._write_phase_record(
                    self.root,
                    "migration-001",
                    phase_record,
                    "verifying",
                )

        self.assertEqual(
            json.loads(phase_path.read_text(encoding="utf-8"))["phase"],
            "verifying",
        )

    def test_cross_filesystem_is_rejected_before_rename(self) -> None:
        with mock.patch.object(
            MIGRATION_MODULE.os,
            "stat",
            side_effect=[SimpleNamespace(st_dev=1), SimpleNamespace(st_dev=2)],
        ):
            with self.assertRaises(MigrationBoundaryError):
                MIGRATION_MODULE._assert_same_filesystem(self.source, self.root / "data")


if __name__ == "__main__":
    unittest.main()

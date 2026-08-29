from __future__ import annotations

import ast
import hashlib
import json
import os
import re
import shlex
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import unittest
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any
from unittest import mock


REPO_ROOT = Path(__file__).resolve().parents[2]
RUNBOOK_PATH = REPO_ROOT / "docs" / "server-deployment-runbook.md"
MIGRATION_SECTION_HEADING = "## 同版本后端数据持久化迁移（生产维护窗口）"
NEXT_SECTION_HEADING = "## 北京测试服务器手动包部署"
WINDOWS_DIRECTORY_NOT_EMPTY = 145
WINDOWS_TEMP_CLEANUP_TIMEOUT_SECONDS = 1.0
WINDOWS_TEMP_CLEANUP_INITIAL_DELAY_SECONDS = 0.01
WINDOWS_TEMP_CLEANUP_MAX_DELAY_SECONDS = 0.1
IS_WINDOWS = os.name == "nt"


def extract_python_block(test_case: unittest.TestCase, marker_name: str) -> str:
    runbook = RUNBOOK_PATH.read_text(encoding="utf-8")
    begin_marker = f"{marker_name}_BEGIN"
    end_marker = f"{marker_name}_END"
    test_case.assertEqual(runbook.count(begin_marker), 1)
    test_case.assertEqual(runbook.count(end_marker), 1)

    marker_body = runbook.split(begin_marker, 1)[1].split(end_marker, 1)[0]
    match = re.fullmatch(
        r"\s*```python\r?\n(?P<code>.*?)\r?\n```\s*",
        marker_body,
        flags=re.DOTALL,
    )
    test_case.assertIsNotNone(match)
    assert match is not None
    return match.group("code")


def secure_directory(path: Path) -> None:
    path.mkdir()
    path.chmod(0o700)


def cleanup_test_directory(path: Path) -> None:
    deadline = time.monotonic() + WINDOWS_TEMP_CLEANUP_TIMEOUT_SECONDS
    retry_delay = WINDOWS_TEMP_CLEANUP_INITIAL_DELAY_SECONDS
    while True:
        try:
            shutil.rmtree(path)
            return
        except OSError as error:
            failed_path_value = error.filename
            if (
                not IS_WINDOWS
                or getattr(error, "winerror", None) != WINDOWS_DIRECTORY_NOT_EMPTY
                or not failed_path_value
            ):
                raise

            failed_path = Path(failed_path_value)
            try:
                failed_metadata = failed_path.lstat()
                with os.scandir(failed_path) as entries:
                    failed_directory_is_empty = stat.S_ISDIR(
                        failed_metadata.st_mode
                    ) and next(entries, None) is None
            except OSError:
                failed_directory_is_empty = False
            if not failed_directory_is_empty:
                raise

            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise
            time.sleep(min(retry_delay, remaining))
            retry_delay = min(
                retry_delay * 2,
                WINDOWS_TEMP_CLEANUP_MAX_DELAY_SECONDS,
            )


@contextmanager
def retrying_temporary_directory() -> Iterator[str]:
    temporary_root = Path(tempfile.mkdtemp())
    try:
        yield str(temporary_root)
    finally:
        cleanup_test_directory(temporary_root)


class TemporaryDirectoryCleanupTests(unittest.TestCase):
    def cleanup_fixture(self, path: Path) -> None:
        if path.exists():
            cleanup_test_directory(path)

    def create_fixture(self, *, nonempty: bool = False) -> tuple[Path, Path]:
        root = Path(tempfile.mkdtemp())
        failed_directory = root / "state"
        failed_directory.mkdir()
        if nonempty:
            (failed_directory / "unexpected.tmp").write_text(
                "unexpected\n",
                encoding="utf-8",
            )
        self.addCleanup(self.cleanup_fixture, root)
        return root, failed_directory

    @staticmethod
    def directory_not_empty_error(path: Path, *, winerror: int = 145) -> OSError:
        error = OSError("simulated cleanup failure")
        error.filename = str(path)
        error.winerror = winerror
        return error

    def test_retries_windows_directory_not_empty_for_empty_directory(self) -> None:
        root, failed_directory = self.create_fixture()
        error = self.directory_not_empty_error(failed_directory)
        real_rmtree = shutil.rmtree
        attempts = 0

        def fail_once(path: Path) -> None:
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise error
            real_rmtree(path)

        with (
            mock.patch.object(sys.modules[__name__], "IS_WINDOWS", True),
            mock.patch.object(shutil, "rmtree", side_effect=fail_once),
            mock.patch.object(time, "sleep") as sleep,
        ):
            cleanup_test_directory(root)

        self.assertEqual(attempts, 2)
        sleep.assert_called_once_with(WINDOWS_TEMP_CLEANUP_INITIAL_DELAY_SECONDS)
        self.assertFalse(root.exists())

    def test_does_not_retry_nonempty_directory(self) -> None:
        root, failed_directory = self.create_fixture(nonempty=True)
        error = self.directory_not_empty_error(failed_directory)

        with (
            mock.patch.object(sys.modules[__name__], "IS_WINDOWS", True),
            mock.patch.object(shutil, "rmtree", side_effect=error) as rmtree,
            mock.patch.object(time, "sleep") as sleep,
        ):
            with self.assertRaises(OSError) as raised:
                cleanup_test_directory(root)

        self.assertIs(raised.exception, error)
        rmtree.assert_called_once_with(root)
        sleep.assert_not_called()

    def test_does_not_retry_other_errors_or_non_windows(self) -> None:
        root, failed_directory = self.create_fixture()
        cases = (
            (False, WINDOWS_DIRECTORY_NOT_EMPTY),
            (True, 5),
        )
        for is_windows, winerror in cases:
            with self.subTest(is_windows=is_windows, winerror=winerror):
                error = self.directory_not_empty_error(
                    failed_directory,
                    winerror=winerror,
                )
                with (
                    mock.patch.object(
                        sys.modules[__name__],
                        "IS_WINDOWS",
                        is_windows,
                    ),
                    mock.patch.object(
                        shutil,
                        "rmtree",
                        side_effect=error,
                    ) as rmtree,
                    mock.patch.object(time, "sleep") as sleep,
                ):
                    with self.assertRaises(OSError) as raised:
                        cleanup_test_directory(root)

                self.assertIs(raised.exception, error)
                rmtree.assert_called_once_with(root)
                sleep.assert_not_called()

    def test_retry_timeout_is_bounded_and_preserves_error(self) -> None:
        root, failed_directory = self.create_fixture()
        error = self.directory_not_empty_error(failed_directory)
        clock = 0.0
        sleep_durations: list[float] = []

        def monotonic() -> float:
            return clock

        def sleep(duration: float) -> None:
            nonlocal clock
            sleep_durations.append(duration)
            clock += duration

        with (
            mock.patch.object(sys.modules[__name__], "IS_WINDOWS", True),
            mock.patch.object(shutil, "rmtree", side_effect=error) as rmtree,
            mock.patch.object(time, "monotonic", side_effect=monotonic),
            mock.patch.object(time, "sleep", side_effect=sleep),
        ):
            with self.assertRaises(OSError) as raised:
                cleanup_test_directory(root)

        self.assertIs(raised.exception, error)
        self.assertGreater(rmtree.call_count, 1)
        self.assertAlmostEqual(
            sum(sleep_durations),
            WINDOWS_TEMP_CLEANUP_TIMEOUT_SECONDS,
        )


def extract_shell_marker(test_case: unittest.TestCase, marker_name: str) -> str:
    runbook = RUNBOOK_PATH.read_text(encoding="utf-8")
    begin_marker = f"{marker_name}_BEGIN"
    end_marker = f"{marker_name}_END"
    test_case.assertEqual(runbook.count(begin_marker), 1)
    test_case.assertEqual(runbook.count(end_marker), 1)
    return runbook.split(begin_marker, 1)[1].split(end_marker, 1)[0].strip()


def migration_section(test_case: unittest.TestCase) -> str:
    runbook = RUNBOOK_PATH.read_text(encoding="utf-8")
    test_case.assertEqual(runbook.count(MIGRATION_SECTION_HEADING), 1)
    test_case.assertEqual(runbook.count(NEXT_SECTION_HEADING), 1)
    return runbook.split(MIGRATION_SECTION_HEADING, 1)[1].split(
        NEXT_SECTION_HEADING, 1
    )[0]


def fenced_blocks(markdown: str, language: str) -> list[str]:
    return re.findall(
        rf"^```{re.escape(language)}\r?\n(.*?)\r?\n```$",
        markdown,
        flags=re.DOTALL | re.MULTILINE,
    )


def as_wsl_path(path: Path) -> str:
    resolved = path.resolve()
    return resolved.as_posix()


def resolve_bash_command() -> str | None:
    if os.name == "nt":
        git_exec_path = subprocess.run(
            ["git", "--exec-path"],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            check=False,
            text=True,
        )
        if git_exec_path.returncode == 0:
            git_root = Path(git_exec_path.stdout.strip()).resolve().parents[2]
            git_bash = git_root / "bin" / "bash.exe"
            if git_bash.is_file():
                return str(git_bash)
    return shutil.which("bash")


class PhaseWriterBehaviorTests(unittest.TestCase):
    def setUp(self) -> None:
        code = extract_python_block(self, "BACKEND_PHASE_WRITER")
        self.namespace: dict[str, Any] = {"__name__": "runbook_phase_writer"}
        # 只执行仓库内固定 marker 的代码；保留命名空间是为了注入受控 I/O 故障。
        exec(compile(code, str(RUNBOOK_PATH), "exec"), self.namespace)
        self.write_phase = self.namespace["write_phase"]

    @staticmethod
    def valid_payload(**overrides: str) -> dict[str, str]:
        payload = {
            "migration_id": "migration_20260821",
            "phase": "preflight",
            "recorded_at": "2026-08-21T12:34:56+08:00",
            "container_id": "0f1234567890",
            "image_id": "sha256:abcdef1234567890",
            "result": "succeeded",
        }
        payload.update(overrides)
        return payload

    @staticmethod
    def write_existing_phase(
        state_dir: Path,
        payload: dict[str, Any],
        *,
        raw_text: str | None = None,
    ) -> str:
        phase_text = raw_text
        if phase_text is None:
            phase_text = json.dumps(payload, ensure_ascii=False, sort_keys=True) + "\n"
        phase_path = state_dir / "phase.json"
        phase_path.write_text(phase_text, encoding="utf-8")
        phase_path.chmod(0o600)
        return phase_text

    def test_writes_exact_private_json_without_temp_residue(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_root:
            state_dir = Path(temporary_root) / "state"
            secure_directory(state_dir)

            self.write_phase(state_dir, self.valid_payload())

            phase_path = state_dir / "phase.json"
            self.assertEqual(
                phase_path.read_text(encoding="utf-8"),
                '{"container_id":"0f1234567890","image_id":"sha256:abcdef1234567890",'
                '"migration_id":"migration_20260821","phase":"preflight",'
                '"recorded_at":"2026-08-21T12:34:56+08:00","result":"succeeded"}\n',
            )
            self.assertEqual(
                json.loads(phase_path.read_text(encoding="utf-8")),
                self.valid_payload(),
            )
            self.assertEqual([path.name for path in state_dir.iterdir()], ["phase.json"])
            if os.name == "posix":
                self.assertEqual(stat.S_IMODE(phase_path.stat().st_mode), 0o600)

    def test_fsyncs_state_directory_after_replace(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_root:
            state_dir = Path(temporary_root) / "state"
            secure_directory(state_dir)
            events: list[str] = []
            fake_directory_fd = 987654
            marker_os = self.namespace["os"]
            real_open = marker_os.open
            real_fsync = marker_os.fsync
            real_close = marker_os.close
            real_replace = marker_os.replace

            def observed_open(path: object, flags: int, mode: int = 0o777) -> int:
                if Path(path) == state_dir:
                    events.append("directory_open")
                    return fake_directory_fd
                return real_open(path, flags, mode)

            def observed_fsync(descriptor: int) -> None:
                if descriptor == fake_directory_fd:
                    events.append("directory_fsync")
                    return
                real_fsync(descriptor)

            def observed_close(descriptor: int) -> None:
                if descriptor == fake_directory_fd:
                    events.append("directory_close")
                    return
                real_close(descriptor)

            def observed_replace(source: object, target: object) -> None:
                events.append("replace")
                real_replace(source, target)

            with (
                mock.patch.object(marker_os, "open", side_effect=observed_open),
                mock.patch.object(marker_os, "fsync", side_effect=observed_fsync),
                mock.patch.object(marker_os, "close", side_effect=observed_close),
                mock.patch.object(marker_os, "replace", side_effect=observed_replace),
            ):
                self.write_phase(state_dir, self.valid_payload())

            self.assertEqual(
                events,
                ["replace", "directory_open", "directory_fsync", "directory_close"],
            )

    def test_parent_directory_failures_are_fixed_and_cleanup_fds(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_root:
            root = Path(temporary_root)
            for index, failure_point in enumerate(
                ("directory_open", "directory_fsync", "directory_close")
            ):
                with self.subTest(failure_point=failure_point):
                    state_dir = root / str(index)
                    secure_directory(state_dir)
                    fake_directory_fd = 987655 + index
                    events: list[str] = []
                    open_directory_fds: set[int] = set()
                    marker_os = self.namespace["os"]
                    real_open = marker_os.open
                    real_fsync = marker_os.fsync
                    real_close = marker_os.close

                    def failing_open(
                        path: object, flags: int, mode: int = 0o777
                    ) -> int:
                        if os.fspath(path) == os.fspath(state_dir):
                            events.append("directory_open")
                            if failure_point == "directory_open":
                                raise OSError("sensitive parent open failure")
                            open_directory_fds.add(fake_directory_fd)
                            return fake_directory_fd
                        return real_open(path, flags, mode)

                    def failing_fsync(descriptor: int) -> None:
                        if descriptor == fake_directory_fd:
                            events.append("directory_fsync")
                            if failure_point == "directory_fsync":
                                raise OSError("sensitive parent fsync failure")
                            return
                        real_fsync(descriptor)

                    def failing_close(descriptor: int) -> None:
                        if descriptor == fake_directory_fd:
                            events.append("directory_close")
                            if failure_point == "directory_close":
                                raise OSError("sensitive parent close failure")
                            open_directory_fds.remove(descriptor)
                            return
                        real_close(descriptor)

                    with (
                        mock.patch.object(marker_os, "open", side_effect=failing_open),
                        mock.patch.object(marker_os, "fsync", side_effect=failing_fsync),
                        mock.patch.object(marker_os, "close", side_effect=failing_close),
                        mock.patch.object(marker_os, "name", "posix"),
                    ):
                        with self.assertRaises(ValueError) as raised:
                            self.namespace["_fsync_state_directory"](state_dir)

                    self.assertEqual(str(raised.exception), "Invalid phase record.")
                    self.assertEqual(
                        open_directory_fds,
                        {fake_directory_fd}
                        if failure_point == "directory_close"
                        else set(),
                    )
                    self.assertEqual(
                        events,
                        ["directory_open"]
                        if failure_point == "directory_open"
                        else [
                            "directory_open",
                            "directory_fsync",
                            "directory_close",
                        ],
                    )

    def test_accepts_only_the_ordered_documented_state_machine(self) -> None:
        allowed_pairs = (
            ("preflight", "succeeded"),
            ("source_stopped", "succeeded"),
            ("verifying", "in_progress"),
            ("published", "succeeded"),
            ("source_renamed", "succeeded"),
            ("candidate_offline", "succeeded"),
            ("candidate_validated", "succeeded"),
            ("traffic_open", "succeeded"),
            ("compose_managed", "succeeded"),
        )
        with tempfile.TemporaryDirectory() as temporary_root:
            state_dir = Path(temporary_root) / "state"
            secure_directory(state_dir)
            for phase, result in allowed_pairs:
                with self.subTest(phase=phase, result=result):
                    self.write_phase(
                        state_dir,
                        self.valid_payload(phase=phase, result=result),
                    )
                    self.assertEqual(
                        json.loads((state_dir / "phase.json").read_text(encoding="utf-8"))[
                            "phase"
                        ],
                        phase,
                    )

    def test_accepts_task3_style_existing_json_before_later_transitions(self) -> None:
        with retrying_temporary_directory() as temporary_root:
            state_dir = Path(temporary_root) / "state"
            secure_directory(state_dir)
            self.write_existing_phase(
                state_dir,
                self.valid_payload(phase="verifying", result="in_progress"),
            )
            self.write_phase(
                state_dir,
                self.valid_payload(phase="published", result="succeeded"),
            )
            self.write_phase(
                state_dir,
                self.valid_payload(phase="source_renamed", result="succeeded"),
            )
            self.assertEqual(
                json.loads((state_dir / "phase.json").read_text(encoding="utf-8"))[
                    "phase"
                ],
                "source_renamed",
            )
            self.assertEqual(
                [path.name for path in state_dir.iterdir()],
                ["phase.json"],
            )

    def test_accepts_publish_partial_only_from_verifying(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_root:
            state_dir = Path(temporary_root) / "state"
            secure_directory(state_dir)
            self.write_existing_phase(
                state_dir,
                self.valid_payload(phase="verifying", result="in_progress"),
            )
            self.write_phase(
                state_dir,
                self.valid_payload(phase="publish_partial", result="partial"),
            )
            self.assertEqual(
                json.loads((state_dir / "phase.json").read_text(encoding="utf-8"))[
                    "phase"
                ],
                "publish_partial",
            )

    def test_accepts_compose_managed_only_after_traffic_open(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_root:
            state_dir = Path(temporary_root) / "state"
            secure_directory(state_dir)
            self.write_existing_phase(
                state_dir,
                self.valid_payload(phase="traffic_open", result="succeeded"),
            )
            self.write_phase(
                state_dir,
                self.valid_payload(phase="compose_managed", result="succeeded"),
            )
            self.assertEqual(
                json.loads((state_dir / "phase.json").read_text(encoding="utf-8"))[
                    "phase"
                ],
                "compose_managed",
            )

    def test_rejects_corrupt_duplicate_key_and_invalid_existing_json(self) -> None:
        invalid_records = (
            "not-json\n",
            '{"migration_id":"migration_20260821","migration_id":"other",'
            '"phase":"preflight","recorded_at":"2026-08-21T12:34:56+08:00",'
            '"container_id":"0f1234567890","image_id":"sha256:abcdef1234567890",'
            '"result":"succeeded"}\n',
            json.dumps({**self.valid_payload(), "extra": "value"}) + "\n",
            json.dumps(self.valid_payload(result="partial")) + "\n",
        )
        with tempfile.TemporaryDirectory() as temporary_root:
            root = Path(temporary_root)
            for index, invalid_record in enumerate(invalid_records):
                with self.subTest(index=index):
                    state_dir = root / str(index)
                    secure_directory(state_dir)
                    old_text = self.write_existing_phase(
                        state_dir,
                        self.valid_payload(),
                        raw_text=invalid_record,
                    )
                    with self.assertRaises((TypeError, ValueError)):
                        self.write_phase(
                            state_dir,
                            self.valid_payload(
                                phase="source_stopped", result="succeeded"
                            ),
                        )
                    self.assertEqual(
                        (state_dir / "phase.json").read_text(encoding="utf-8"),
                        old_text,
                    )
                    self.assertEqual([path.name for path in state_dir.iterdir()], ["phase.json"])

    def test_rejects_identity_changes_between_phase_records(self) -> None:
        changed_identities = (
            {"migration_id": "other-migration"},
            {"container_id": "different-container"},
            {"image_id": "sha256:different-image"},
        )
        with tempfile.TemporaryDirectory() as temporary_root:
            root = Path(temporary_root)
            for index, identity_change in enumerate(changed_identities):
                with self.subTest(identity_change=identity_change):
                    state_dir = root / str(index)
                    secure_directory(state_dir)
                    old_text = self.write_existing_phase(state_dir, self.valid_payload())
                    with self.assertRaises(ValueError):
                        self.write_phase(
                            state_dir,
                            self.valid_payload(
                                phase="source_stopped",
                                result="succeeded",
                                **identity_change,
                            ),
                        )
                    self.assertEqual(
                        (state_dir / "phase.json").read_text(encoding="utf-8"),
                        old_text,
                    )

    def test_rejects_skips_regressions_and_terminal_phase_overwrites(self) -> None:
        transition_cases = (
            (None, self.valid_payload(phase="source_stopped", result="succeeded")),
            (self.valid_payload(), self.valid_payload(phase="published", result="succeeded")),
            (
                self.valid_payload(phase="source_stopped", result="succeeded"),
                self.valid_payload(phase="preflight", result="succeeded"),
            ),
            (
                self.valid_payload(phase="traffic_open", result="succeeded"),
                self.valid_payload(phase="traffic_open", result="succeeded"),
            ),
            (
                self.valid_payload(phase="publish_partial", result="partial"),
                self.valid_payload(phase="published", result="succeeded"),
            ),
            (
                self.valid_payload(phase="compose_managed", result="succeeded"),
                self.valid_payload(phase="traffic_open", result="succeeded"),
            ),
        )
        with tempfile.TemporaryDirectory() as temporary_root:
            root = Path(temporary_root)
            for index, (existing_payload, incoming_payload) in enumerate(transition_cases):
                with self.subTest(index=index):
                    state_dir = root / str(index)
                    secure_directory(state_dir)
                    if existing_payload is not None:
                        old_text = self.write_existing_phase(state_dir, existing_payload)
                    else:
                        old_text = None
                    with self.assertRaises(ValueError):
                        self.write_phase(state_dir, incoming_payload)
                    phase_path = state_dir / "phase.json"
                    if old_text is None:
                        self.assertFalse(phase_path.exists())
                    else:
                        self.assertEqual(phase_path.read_text(encoding="utf-8"), old_text)

    def test_rejects_malformed_payloads_without_creating_files(self) -> None:
        malformed_payloads: tuple[dict[str, Any], ...] = (
            {key: value for key, value in self.valid_payload().items() if key != "image_id"},
            {**self.valid_payload(), "unexpected": "value"},
            {**self.valid_payload(), "container_id": 123},
            self.valid_payload(migration_id="bad migration"),
            self.valid_payload(migration_id="-bad"),
            self.valid_payload(container_id=""),
            self.valid_payload(image_id="sha256:abc\nsecret"),
            self.valid_payload(phase="unknown"),
            self.valid_payload(phase="preflight", result="partial"),
            self.valid_payload(recorded_at="x" * 129),
        )
        with tempfile.TemporaryDirectory() as temporary_root:
            root = Path(temporary_root)
            for index, payload in enumerate(malformed_payloads):
                with self.subTest(index=index):
                    state_dir = root / str(index)
                    secure_directory(state_dir)
                    with self.assertRaises((TypeError, ValueError)) as raised:
                        self.write_phase(state_dir, payload)
                    self.assertNotIn("sha256:abc", str(raised.exception))
                    self.assertEqual(list(state_dir.iterdir()), [])

    @unittest.skipUnless(hasattr(os, "symlink"), "platform has no symlink support")
    def test_rejects_symlink_state_directory(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_root:
            root = Path(temporary_root)
            real_state = root / "real-state"
            secure_directory(real_state)
            linked_state = root / "linked-state"
            try:
                linked_state.symlink_to(real_state, target_is_directory=True)
            except OSError as error:
                self.skipTest(f"symlink creation is unavailable: {error}")

            with self.assertRaises((OSError, ValueError)):
                self.write_phase(linked_state, self.valid_payload())
            self.assertEqual(list(real_state.iterdir()), [])

    @unittest.skipUnless(hasattr(os, "symlink"), "platform has no symlink support")
    def test_rejects_symlink_phase_file(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_root:
            root = Path(temporary_root)
            state_dir = root / "state"
            secure_directory(state_dir)
            target = root / "target.json"
            target.write_text("protected\n", encoding="utf-8")
            try:
                (state_dir / "phase.json").symlink_to(target)
            except OSError as error:
                self.skipTest(f"symlink creation is unavailable: {error}")

            with self.assertRaises((OSError, ValueError)):
                self.write_phase(state_dir, self.valid_payload())
            self.assertEqual(target.read_text(encoding="utf-8"), "protected\n")

    @unittest.skipUnless(os.name == "posix", "POSIX ownership and mode are unavailable")
    def test_rejects_untrusted_directory_and_phase_modes(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_root:
            root = Path(temporary_root)
            insecure_state = root / "insecure-state"
            insecure_state.mkdir(mode=0o755)
            insecure_state.chmod(0o755)
            with self.assertRaises((OSError, ValueError)):
                self.write_phase(insecure_state, self.valid_payload())

            secure_state = root / "secure-state"
            secure_directory(secure_state)
            phase_path = secure_state / "phase.json"
            phase_path.write_text("protected\n", encoding="utf-8")
            phase_path.chmod(0o644)
            with self.assertRaises((OSError, ValueError)):
                self.write_phase(secure_state, self.valid_payload())
            self.assertEqual(phase_path.read_text(encoding="utf-8"), "protected\n")

    def test_rejects_conflicting_temp_file(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_root:
            state_dir = Path(temporary_root) / "state"
            secure_directory(state_dir)
            temp_path = state_dir / ".phase.json.tmp"
            temp_path.write_text("do not replace\n", encoding="utf-8")

            with self.assertRaises(OSError):
                self.write_phase(state_dir, self.valid_payload())
            self.assertEqual(temp_path.read_text(encoding="utf-8"), "do not replace\n")
            self.assertFalse((state_dir / "phase.json").exists())

    def test_io_failures_remove_temp_and_preserve_trusted_phase(self) -> None:
        failure_points = ["write", "fsync", "replace"]
        if hasattr(os, "fchmod"):
            failure_points.insert(1, "fchmod")

        with tempfile.TemporaryDirectory() as temporary_root:
            root = Path(temporary_root)
            for failure_point in failure_points:
                with self.subTest(failure_point=failure_point):
                    state_dir = root / failure_point
                    secure_directory(state_dir)
                    phase_path = state_dir / "phase.json"
                    old_text = self.write_existing_phase(state_dir, self.valid_payload())

                    with mock.patch.object(
                        self.namespace["os"],
                        failure_point,
                        side_effect=OSError(f"simulated {failure_point} failure"),
                    ):
                        with self.assertRaises(OSError) as raised:
                            self.write_phase(
                                state_dir,
                                self.valid_payload(
                                    phase="source_stopped", result="succeeded"
                                ),
                            )

                    self.assertNotIn("0f1234567890", str(raised.exception))
                    self.assertEqual(phase_path.read_text(encoding="utf-8"), old_text)
                    self.assertEqual([path.name for path in state_dir.iterdir()], ["phase.json"])


class RunbookTestFixtureContractTests(unittest.TestCase):
    def test_posix_paths_are_not_rewritten_as_windows_mounts(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_root:
            path = Path(temporary_root)
            expected = path.resolve().as_posix()
            with mock.patch.object(os, "name", "posix"):
                self.assertEqual(as_wsl_path(path), expected)


class RunbookExecutableContractTests(unittest.TestCase):
    def run_shell_marker(
        self,
        marker_name: str,
        prelude: str,
        epilogue: str = "",
    ) -> subprocess.CompletedProcess[bytes]:
        fragment = extract_shell_marker(self, marker_name)
        script = f"set -Eeuo pipefail\n{prelude}\n{fragment}\n{epilogue}\n"
        bash_command = resolve_bash_command()
        self.assertIsNotNone(bash_command)
        assert bash_command is not None
        return subprocess.run(
            [bash_command],
            input=script.encode("utf-8"),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )

    def test_tool_preparation_archive_validator_hashes_tools_while_archive_is_open(
        self,
    ) -> None:
        section = migration_section(self).split(
            "### 2. 创建受限工具和状态目录", 1
        )[1].split(
            "### 3. 在线只读 inventory、容量、SQLite 和运行基线", 1
        )[0]
        match = re.search(
            r'python3 - "\$TOS_ARCHIVE" "\$TOS_EXPECTED_COMMIT" <<\'PY\'\r?\n'
            r"(?P<code>.*?)\r?\nPY",
            section,
            flags=re.DOTALL,
        )
        self.assertIsNotNone(match)
        assert match is not None

        with tempfile.TemporaryDirectory() as temporary_root:
            root = Path(temporary_root)
            deploy = root / "deploy"
            deploy.mkdir()
            tools = {
                "deploy/migrate-backend-data.py": b"print('migrate')\n",
                "deploy/validate-backend-persistence.py": b"print('validate')\n",
            }
            manifest = {
                "kind": "tos-server-update",
                "gitCommit": "f" * 40,
                "migrationTools": [
                    {
                        "path": path,
                        "sha256": hashlib.sha256(payload).hexdigest(),
                    }
                    for path, payload in tools.items()
                ],
            }
            (deploy / "manifest.json").write_text(
                json.dumps(manifest), encoding="utf-8"
            )
            for path, payload in tools.items():
                target = root / path
                target.write_bytes(payload)

            archive_path = root / "update.tar.gz"
            with tarfile.open(archive_path, "w:gz") as archive:
                archive.add(deploy, arcname="deploy")

            completed = subprocess.run(
                [
                    sys.executable,
                    "-c",
                    match.group("code"),
                    str(archive_path),
                    manifest["gitCommit"],
                ],
                check=False,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
            )

        self.assertEqual(
            completed.returncode,
            0,
            completed.stderr.decode(errors="replace"),
        )

    def test_archive_hash_requires_independent_anchor_sidecar_and_live_bytes(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_root:
            archive = Path(temporary_root) / "update.tar.gz"
            archive.write_bytes(b"approved archive bytes")
            actual_hash = hashlib.sha256(archive.read_bytes()).hexdigest()
            sidecar = archive.with_name(f"{archive.name}.sha256")
            quoted_archive = shlex.quote(as_wsl_path(archive))

            def run(expected_hash: str, sidecar_hash: str) -> subprocess.CompletedProcess[bytes]:
                sidecar.write_bytes(
                    f"{sidecar_hash}  {archive.name}\n".encode("ascii")
                )
                return self.run_shell_marker(
                    "BACKEND_ARCHIVE_TRUST",
                    "\n".join(
                        (
                            f"export TOS_ARCHIVE={quoted_archive}",
                            f"export TOS_EXPECTED_ARCHIVE_SHA={shlex.quote(expected_hash)}",
                        )
                    ),
                    "printf 'ARCHIVE_TRUSTED\\n'",
                )

            trusted = run(actual_hash, actual_hash)
            self.assertEqual(trusted.returncode, 0, trusted.stderr.decode(errors="replace"))
            self.assertEqual(trusted.stdout, b"ARCHIVE_TRUSTED\n")

            for expected_hash, sidecar_hash in (
                ("0" * 64, actual_hash),
                (actual_hash, "1" * 64),
                ("2" * 64, "2" * 64),
            ):
                with self.subTest(
                    expected_hash=expected_hash, sidecar_hash=sidecar_hash
                ):
                    rejected = run(expected_hash, sidecar_hash)
                    self.assertNotEqual(rejected.returncode, 0)
                    self.assertNotIn(b"ARCHIVE_TRUSTED", rejected.stdout)

    def test_archive_and_tool_commands_use_scoped_incoming_and_exact_extraction(self) -> None:
        section = migration_section(self)
        trust = extract_shell_marker(self, "BACKEND_ARCHIVE_TRUST")
        extraction = extract_shell_marker(self, "BACKEND_TOOL_EXTRACTION")
        self.assertIn(
            'TOS_INCOMING_DIR="$TOS_ROOT/.deploy_uploads/incoming/$TOS_MIGRATION_ID"',
            section,
        )
        self.assertIn('TOS_ARCHIVE="$TOS_INCOMING_DIR/', section)
        self.assertLess(section.index(trust), section.index(extraction))
        self.assertIn("deploy/manifest.json", extraction)
        self.assertIn("deploy/migrate-backend-data.py", extraction)
        self.assertIn("deploy/validate-backend-persistence.py", extraction)
        self.assertNotIn("deploy/apply-server-update.sh", extraction)
        self.assertNotIn("tms-backend", extraction)
        self.assertNotIn("tms-frontend", extraction)

    def test_candidate_launches_expand_to_frozen_names_and_network_modes(self) -> None:
        common = "\n".join(
            (
                "export TOS_ROOT=/home/obito_li/TOS",
                "export TOS_MIGRATION_ID=migration_20260821",
                "export TOS_CANDIDATE_OVERRIDE=/restricted/candidate.override.yml",
                "sudo() { printf '%s\\n' \"$*\"; }",
            )
        )
        offline = self.run_shell_marker(
            "BACKEND_OFFLINE_LAUNCH",
            common
            + "\nexport TOS_OFFLINE_NAME=tos-backend.candidate.$TOS_MIGRATION_ID",
        )
        self.assertEqual(offline.returncode, 0, offline.stderr.decode(errors="replace"))
        self.assertIn(
            b"--name tos-backend.candidate.migration_20260821 --pull never --no-deps tos-backend\n",
            offline.stdout,
        )
        self.assertNotIn(b"--service-ports", offline.stdout)
        self.assertNotIn(b"--use-aliases", offline.stdout)

        online = self.run_shell_marker(
            "BACKEND_ONLINE_LAUNCH",
            common + "\nexport TOS_ONLINE_NAME=tos-backend",
        )
        self.assertEqual(online.returncode, 0, online.stderr.decode(errors="replace"))
        self.assertIn(
            b"--name tos-backend --pull never --no-deps --service-ports --use-aliases tos-backend\n",
            online.stdout,
        )

    def test_online_start_is_last_shell_action_before_durable_phase_commit(self) -> None:
        section = migration_section(self)
        launch_end = "# BACKEND_ONLINE_LAUNCH_END"
        self.assertEqual(section.count(launch_end), 1)
        remainder = section.split(launch_end, 1)[1]
        before_shell_close, after_shell_close = remainder.split("```", 1)
        self.assertEqual(before_shell_close.strip(), "")
        next_fence = re.search(r"^```(?P<language>\w+)\r?\n", after_shell_close, re.MULTILINE)
        self.assertIsNotNone(next_fence)
        assert next_fence is not None
        self.assertEqual(next_fence.group("language"), "python")
        commit_code = after_shell_close[next_fence.end() :].split("```", 1)[0]
        self.assertIn('"phase": "traffic_open"', commit_code)
        self.assertIn("write_phase(", commit_code)

    def test_publish_validation_is_read_only_and_after_migrator_verify(self) -> None:
        section = migration_section(self)
        validation = extract_shell_marker(self, "BACKEND_PUBLISH_VALIDATION")
        verify_command = 'migrate-backend-data.py" verify'
        self.assertLess(section.index(verify_command), section.index(validation))
        self.assertIn("publish-manifest.json", validation)
        self.assertIn("attempt.json", validation)
        self.assertIn("phase.json", validation)
        self.assertNotRegex(
            validation,
            r"(?m)^\s*(?:sudo\s+)?(?:chown|chmod|touch|install|mv|rm)\b",
        )
        heredocs = re.findall(r"<<'PY'\r?\n(.*?)\r?\nPY", validation, re.DOTALL)
        self.assertEqual(len(heredocs), 1)
        parsed = ast.parse(heredocs[0])
        literal_sets = {
            frozenset(
                element.value
                for element in node.elts
                if isinstance(element, ast.Constant) and isinstance(element.value, str)
            )
            for node in ast.walk(parsed)
            if isinstance(node, ast.Set)
            and all(
                isinstance(element, ast.Constant) and isinstance(element.value, str)
                for element in node.elts
            )
        }
        self.assertIn(
            frozenset(
                {
                    "migration_id",
                    "attempt_id",
                    "container_id",
                    "image_id",
                    "owner_uid",
                    "owner_gid",
                    "backend",
                    "uploads",
                }
            ),
            literal_sets,
        )
        self.assertIn(frozenset({"file_count", "total_bytes", "sha256"}), literal_sets)
        self.assertIn('state / "verification" / name', heredocs[0])
        self.assertIn('state / "staging" / "backend"', heredocs[0])
        self.assertIn('state / "staging" / "uploads"', heredocs[0])

    def test_every_packaged_validator_cli_uses_the_approved_host_root(self) -> None:
        section = migration_section(self)
        lines = section.splitlines()
        validator_calls: list[str] = []
        for index, line in enumerate(lines):
            if 'python3 "$TOS_TOOL_DIR/validate-backend-persistence.py"' not in line:
                continue
            command_lines = [line]
            cursor = index + 1
            while command_lines[-1].rstrip().endswith("\\") and cursor < len(lines):
                command_lines.append(lines[cursor])
                cursor += 1
            validator_calls.append("\n".join(command_lines))

        self.assertGreaterEqual(len(validator_calls), 6)
        for command in validator_calls:
            self.assertEqual(command.count("--approved-host-root"), 1, command)
            self.assertIn('--approved-host-root "$TOS_ROOT"', command)
            self.assertIn('--expected-host-dir "$TOS_ROOT/data/backend"', command)
            self.assertIn('--expected-container-dir /app/data', command)
            self.assertIn(
                '--expected-shared-uploads-host-dir "$TOS_ROOT/data/uploads"',
                command,
            )
            backend_match = re.search(r'--expected-host-dir "([^"]+)"', command)
            uploads_match = re.search(
                r'--expected-shared-uploads-host-dir "([^"]+)"', command
            )
            self.assertIsNotNone(backend_match, command)
            self.assertIsNotNone(uploads_match, command)
            assert backend_match is not None and uploads_match is not None
            self.assertNotEqual(backend_match.group(1), uploads_match.group(1), command)

    def test_observation_implementation_has_complete_machine_checks(self) -> None:
        observation = extract_shell_marker(self, "BACKEND_OBSERVATION")
        heredocs = re.findall(r"<<'PY'\r?\n(.*?)\r?\nPY", observation, re.DOTALL)
        self.assertGreaterEqual(len(heredocs), 3)
        parsed = ast.parse(heredocs[-1])
        checks_keys: set[str] | None = None
        for node in ast.walk(parsed):
            if (
                isinstance(node, ast.Assign)
                and any(
                    isinstance(target, ast.Name) and target.id == "checks"
                    for target in node.targets
                )
                and isinstance(node.value, ast.Dict)
            ):
                checks_keys = {
                    key.value
                    for key in node.value.keys
                    if isinstance(key, ast.Constant) and isinstance(key.value, str)
                }
                break
        self.assertEqual(
            checks_keys,
            {
                "image",
                "mounts",
                "sqlite_integrity",
                "counts_non_decreasing",
                "uid_gid",
                "version",
                "restart_policy",
                "ports",
                "networks",
                "aliases",
                "health",
                "restart_count",
            },
        )
        self.assertIn('TOS_OBSERVATION_CONTEXT="${1:?}"', observation)
        self.assertIn('TOS_OBSERVATION_LABEL="${2:?}"', observation)
        self.assertIn('TOS_OBSERVED_NAME=tos-backend', observation)

    def test_t24_takeover_orders_diff_protection_inventory_deletion_and_up(self) -> None:
        section = migration_section(self)
        t24 = section.split("### 10. T+24h 后另行授权 Compose 纳管与清理评估", 1)[1]
        markers = (
            "# BACKEND_DIFF_INVOCATION_BEGIN",
            "# BACKEND_PROTECTED_IMAGE_WRITE_BEGIN",
            "# BACKEND_OLD_COMPOSE_INVENTORY_BEGIN",
            "# BACKEND_COMPOSE_TAKEOVER_BEGIN",
        )
        positions = [t24.index(marker) for marker in markers]
        self.assertEqual(positions, sorted(positions))
        takeover = extract_shell_marker(self, "BACKEND_COMPOSE_TAKEOVER")
        self.assertIn("docker rm", takeover)
        self.assertIn(
            "docker compose -f \"$TOS_COMPOSE_FILE\" up -d --no-build --pull never --no-deps tos-backend",
            takeover,
        )
        self.assertLess(takeover.index("docker rm"), takeover.index("docker compose"))
        self.assertIn("observe-backend.sh\" compose_managed compose_managed", takeover)
        self.assertIn("approved-compose-deletions.tsv", takeover)
        self.assertIn("delete_authorized", takeover)
        self.assertIn("com.docker.compose.project", takeover)
        self.assertIn('"phase": "compose_managed"', takeover)
        phase_commit = takeover.split('"phase": "compose_managed"', 1)[0].rsplit(
            "python3 -", 1
        )[1]
        self.assertIn('"$TOS_SOURCE_CONTAINER_ID"', phase_commit)
        self.assertNotIn('"$TOS_FORMAL_ID"', phase_commit)
        self.assertGreaterEqual(takeover.count("verification/backend"), 2)
        self.assertGreaterEqual(takeover.count("protected-images.json"), 3)
        self.assertIn("object_pairs_hook", takeover)
        self.assertIn(
            'stat -c \'%a\' "$TOS_ROOT/state/protected-images.json"', takeover
        )
        self.assertNotIn('test -z "$(sudo docker container ls', takeover)

    def test_t24_failure_recovery_uses_only_current_data_and_protected_image(self) -> None:
        takeover = extract_shell_marker(self, "BACKEND_COMPOSE_TAKEOVER")
        recovery = takeover.split("recover_current_data)", 1)[1]
        self.assertIn('approved-failed-compose-recovery.tsv', recovery)
        self.assertIn('--expected-host-dir "$TOS_ROOT/data/backend"', recovery)
        self.assertIn(
            '--expected-shared-uploads-host-dir "$TOS_ROOT/data/uploads"', recovery
        )
        self.assertIn('= "$TOS_SOURCE_IMAGE_ID"', recovery)
        self.assertIn("observe-backend.sh\" recovery_current recovery_current", recovery)
        self.assertIn("TOS_RECOVERY_LIST_STATUS", recovery)
        self.assertNotIn("tos-backend.predata", recovery)
        self.assertNotRegex(recovery, r"(?m)^\s*(?:sudo\s+)?docker\s+start\b")

    def test_no_ordinary_compose_lifecycle_before_t24_takeover(self) -> None:
        section = migration_section(self)
        before_t24 = section.split(
            "### 10. T+24h 后另行授权 Compose 纳管与清理评估", 1
        )[0]
        executable = "\n".join(fenced_blocks(before_t24, "bash"))
        self.assertNotRegex(
            executable,
            r"(?m)^\s*(?:sudo\s+)?docker\s+compose\b[^\n]*(?:\bup\b|\bdown\b|\brestart\b|\brm\b)",
        )

    def test_migration_section_keeps_expected_fence_shape(self) -> None:
        section = migration_section(self)
        self.assertEqual(len(fenced_blocks(section, "bash")), 18)
        self.assertEqual(len(fenced_blocks(section, "python")), 3)

    def test_graceful_deployment_section_keeps_its_recovery_contract(self) -> None:
        runbook = RUNBOOK_PATH.read_text(encoding="utf-8")
        heading = "## 可选启用 backend/frontend/identity 无中断更新"
        next_heading = "### 可选启用 Run Observer"
        self.assertEqual(runbook.count(heading), 1)
        self.assertEqual(runbook.count(next_heading), 1)

        section = runbook.split(heading, 1)[1].split(next_heading, 1)[0]
        bash_blocks = fenced_blocks(section, "bash")
        self.assertEqual(len(bash_blocks), 4)
        executable = "\n".join(bash_blocks)
        self.assertIn("configure-graceful-upstreams.sh", executable)
        self.assertIn("TOS_GRACEFUL_DEPLOY_ENABLED=1", executable)
        self.assertIn("graceful_assert_active_ports 18001 18081 18090", executable)
        self.assertIn("graceful_switch_upstreams 18000 18080 18089", executable)
        self.assertIn("graceful_remove_candidates", executable)

    def test_every_bash_fence_is_syntactically_executable(self) -> None:
        runbook = RUNBOOK_PATH.read_text(encoding="utf-8")
        bash_command = resolve_bash_command()
        if bash_command is None:
            self.skipTest("Bash is unavailable")
        for index, block in enumerate(fenced_blocks(runbook, "bash"), start=1):
            with self.subTest(fence=index):
                parsed = subprocess.run(
                    [bash_command, "-n"],
                    input=(block + "\n").encode("utf-8"),
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    check=False,
                )
                self.assertEqual(
                    parsed.returncode,
                    0,
                    parsed.stderr.decode("utf-8", errors="replace"),
                )

    def test_every_python_fence_parses(self) -> None:
        runbook = RUNBOOK_PATH.read_text(encoding="utf-8")
        for index, block in enumerate(fenced_blocks(runbook, "python"), start=1):
            with self.subTest(fence=index):
                ast.parse(block)


class PretrafficRollbackGuardBehaviorTests(unittest.TestCase):
    ONLINE_NAME = "tos-backend"
    SOURCE_ID = "source-container-id"

    def run_guard(
        self,
        scenario: str,
        *,
        current_source_name: str = "tos-backend.predata.migration_20260821",
    ) -> subprocess.CompletedProcess[bytes]:
        guard = extract_shell_marker(self, "BACKEND_PRETRAFFIC_ROLLBACK_GUARD")
        with tempfile.TemporaryDirectory() as temporary_root:
            fake_docker = Path(temporary_root) / "fake_docker.py"
            fake_docker.write_text(
                """import os
import sys

scenario = os.environ["FAKE_DOCKER_SCENARIO"]
arguments = sys.argv[1:]
if not arguments or arguments[0] != "docker":
    raise SystemExit(99)
if len(arguments) > 1 and arguments[1] == "inspect":
    output_format = arguments[arguments.index("--format") + 1] if "--format" in arguments else ""
    if scenario == "source_stopped":
        if ".Id" in output_format and ".State.Running" in output_format:
            print(f'{os.environ["TOS_SOURCE_CONTAINER_ID"]} false')
        else:
            print(os.environ["TOS_SOURCE_CONTAINER_ID"])
        raise SystemExit(0)
    if scenario in {"source_running", "source_mismatch"}:
        identifier = "different-source" if scenario == "source_mismatch" else os.environ["TOS_SOURCE_CONTAINER_ID"]
        running = "true" if scenario == "source_running" else "false"
        print(f"{identifier} {running}" if ".State.Running" in output_format else identifier)
        raise SystemExit(0)
    if scenario.startswith("exists_"):
        print("online-container-id")
        raise SystemExit(0)
    raise SystemExit(125 if scenario == "command_error" else 1)
if arguments[1:4] == ["container", "ls", "-a"]:
    if scenario.startswith("exists_"):
        print(os.environ["TOS_ONLINE_NAME"])
        raise SystemExit(0)
    raise SystemExit(125 if scenario == "command_error" else 0)
raise SystemExit(98)
""",
                encoding="utf-8",
            )
            fake_path = shlex.quote(as_wsl_path(fake_docker))
            script = f"""set -Eeuo pipefail
export FAKE_DOCKER_SCENARIO={shlex.quote(scenario)}
export TOS_ONLINE_NAME={shlex.quote(self.ONLINE_NAME)}
export TOS_SOURCE_CONTAINER_ID={shlex.quote(self.SOURCE_ID)}
export TOS_CURRENT_SOURCE_NAME={shlex.quote(current_source_name)}
export TOS_FIXTURE_PYTHON={shlex.quote(Path(sys.executable).resolve().as_posix())}
sudo() {{ "$TOS_FIXTURE_PYTHON" {fake_path} "$@"; }}
{guard}
printf 'OLD_RECOVERY_STARTED\\n'
"""
            bash_command = resolve_bash_command()
            self.assertIsNotNone(bash_command)
            assert bash_command is not None
            return subprocess.run(
                [bash_command],
                input=script.encode("utf-8"),
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                check=False,
            )

    def test_existing_fixed_name_online_container_blocks_old_data_recovery(self) -> None:
        for scenario in ("exists_running", "exists_stopped"):
            with self.subTest(scenario=scenario):
                result = self.run_guard(scenario)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, b"")
                self.assertTrue(
                    result.stderr.endswith(b"Pretraffic rollback rejected.\n")
                )
                self.assertNotIn(b"OLD_RECOVERY_STARTED", result.stdout)

    def test_absent_fixed_name_online_container_preserves_renamed_source_recovery(self) -> None:
        result = self.run_guard("absent")
        self.assertEqual(result.returncode, 0)
        self.assertEqual(result.stdout, b"OLD_RECOVERY_STARTED\n")
        self.assertNotIn(b"Pretraffic rollback rejected.", result.stderr)

    def test_inspect_command_error_fails_closed_before_old_data_recovery(self) -> None:
        result = self.run_guard("command_error")
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn(b"OLD_RECOVERY_STARTED", result.stdout)

    def test_exact_stopped_source_may_still_use_fixed_name_before_rename(self) -> None:
        result = self.run_guard("source_stopped", current_source_name="tos-backend")
        self.assertEqual(result.returncode, 0, result.stderr.decode(errors="replace"))
        self.assertEqual(result.stdout, b"OLD_RECOVERY_STARTED\n")

    def test_running_or_wrong_source_at_fixed_name_fails_closed(self) -> None:
        for scenario in ("source_running", "source_mismatch"):
            with self.subTest(scenario=scenario):
                result = self.run_guard(scenario, current_source_name="tos-backend")
                self.assertNotEqual(result.returncode, 0)
                self.assertNotIn(b"OLD_RECOVERY_STARTED", result.stdout)


class DiffClassifierBehaviorTests(unittest.TestCase):
    def setUp(self) -> None:
        self.code = extract_python_block(self, "BACKEND_DIFF_CLASSIFIER")

    def run_classifier(self, input_bytes: bytes) -> subprocess.CompletedProcess[bytes]:
        with tempfile.TemporaryDirectory() as temporary_root:
            script_path = Path(temporary_root) / "classify_diff.py"
            script_path.write_text(self.code, encoding="utf-8")
            return subprocess.run(
                [sys.executable, str(script_path)],
                input=input_bytes,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                check=False,
            )

    def assert_success(self, input_bytes: bytes) -> None:
        result = self.run_classifier(input_bytes)
        self.assertEqual(result.returncode, 0)
        self.assertEqual(result.stdout, b"CONTAINER_DIFF_OK\n")
        self.assertEqual(result.stderr, b"")

    def assert_failure(self, input_bytes: bytes) -> None:
        result = self.run_classifier(input_bytes)
        self.assertEqual(result.returncode, 2)
        self.assertEqual(result.stdout, b"")
        self.assertEqual(result.stderr, b"Container recovery diff check failed.\n")
        self.assertNotIn(b"confidential", result.stderr)

    def test_accepts_empty_input_and_allowed_data_paths(self) -> None:
        self.assert_success(b"")
        self.assert_success(
            b"C /app/data\nA /app/data/tos-agent/agent.sqlite3\n"
            b"D /app/uploads\nC /app/uploads/result.xlsx\n"
        )

    def test_rejects_prefix_collisions_and_traversal(self) -> None:
        for input_bytes in (
            b"C /app/database/confidential.sqlite3\n",
            b"C /app/uploads-old/confidential.xlsx\n",
            b"C /app/data/../confidential\n",
        ):
            with self.subTest(input_bytes=input_bytes):
                self.assert_failure(input_bytes)

    def test_rejects_unknown_actions_whitespace_and_relative_paths(self) -> None:
        for input_bytes in (
            b"M /app/data/confidential\n",
            b"A  /app/data/confidential\n",
            b"A\t/app/data/confidential\n",
            b"A relative/confidential\n",
            b"A \n",
            b"\n",
            b"   \n",
        ):
            with self.subTest(input_bytes=input_bytes):
                self.assert_failure(input_bytes)

    def test_rejects_control_bytes_nul_and_malformed_utf8_without_leakage(self) -> None:
        for input_bytes in (
            b"A /app/data/confidential\x00name\n",
            b"A /app/data/confidential\x1fname\n",
            b"A /app/data/confidential-\xff\n",
        ):
            with self.subTest(input_bytes=input_bytes):
                self.assert_failure(input_bytes)


if __name__ == "__main__":
    unittest.main()

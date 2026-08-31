from __future__ import annotations

import errno
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import tests


def _windows_directory_not_empty_error() -> OSError:
    error = OSError(errno.ENOTEMPTY, "directory is not empty")
    error.winerror = 145  # type: ignore[attr-defined]
    return error


class TemporaryDirectoryCleanupTests(unittest.TestCase):
    def test_retries_transient_windows_error_for_an_empty_directory(self) -> None:
        with tempfile.TemporaryDirectory() as parent:
            target = Path(parent) / "target"
            target.mkdir()
            calls = 0

            def fail_once(
                cls: type[tempfile.TemporaryDirectory[object]],
                name: str,
                *,
                ignore_errors: bool,
                repeated: bool,
            ) -> None:
                nonlocal calls
                calls += 1
                if calls == 1:
                    raise _windows_directory_not_empty_error()
                shutil.rmtree(name)

            with mock.patch.object(
                tests,
                "_ORIGINAL_TEMPORARY_DIRECTORY_RMTREE",
                side_effect=fail_once,
            ):
                tests._temporary_directory_rmtree_with_windows_retry(
                    tempfile.TemporaryDirectory,
                    str(target),
                )

            self.assertEqual(calls, 2)
            self.assertFalse(target.exists())

    def test_does_not_retry_when_a_real_file_remains(self) -> None:
        with tempfile.TemporaryDirectory() as parent:
            target = Path(parent) / "target"
            target.mkdir()
            (target / "remaining.txt").write_text("keep", encoding="utf-8")

            with mock.patch.object(
                tests,
                "_ORIGINAL_TEMPORARY_DIRECTORY_RMTREE",
                side_effect=_windows_directory_not_empty_error(),
            ) as rmtree:
                with self.assertRaises(OSError):
                    tests._temporary_directory_rmtree_with_windows_retry(
                        tempfile.TemporaryDirectory,
                        str(target),
                    )

            rmtree.assert_called_once()

    def test_waits_for_a_transient_entry_to_disappear_before_retry(self) -> None:
        with tempfile.TemporaryDirectory() as parent:
            target = Path(parent) / "target"
            target.mkdir()
            transient_file = target / "transient.tmp"
            transient_file.write_text("temporary", encoding="utf-8")
            calls = 0

            def fail_once(
                cls: type[tempfile.TemporaryDirectory[object]],
                name: str,
                *,
                ignore_errors: bool,
                repeated: bool,
            ) -> None:
                nonlocal calls
                calls += 1
                if calls == 1:
                    raise _windows_directory_not_empty_error()
                shutil.rmtree(name)

            def release_transient_entry(_delay: float) -> None:
                transient_file.unlink()

            with (
                mock.patch.object(
                    tests,
                    "_ORIGINAL_TEMPORARY_DIRECTORY_RMTREE",
                    side_effect=fail_once,
                ),
                mock.patch.object(
                    tests.time,
                    "sleep",
                    side_effect=release_transient_entry,
                ),
            ):
                tests._temporary_directory_rmtree_with_windows_retry(
                    tempfile.TemporaryDirectory,
                    str(target),
                )

            self.assertEqual(calls, 2)
            self.assertFalse(target.exists())

    def test_does_not_retry_other_cleanup_errors(self) -> None:
        with tempfile.TemporaryDirectory() as parent:
            target = Path(parent) / "target"
            target.mkdir()
            error = OSError(errno.EACCES, "access denied")

            with mock.patch.object(
                tests,
                "_ORIGINAL_TEMPORARY_DIRECTORY_RMTREE",
                side_effect=error,
            ) as rmtree:
                with self.assertRaises(OSError) as context:
                    tests._temporary_directory_rmtree_with_windows_retry(
                        tempfile.TemporaryDirectory,
                        str(target),
                    )

            self.assertIs(context.exception, error)
            rmtree.assert_called_once()


if __name__ == "__main__":
    unittest.main()

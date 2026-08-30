import tempfile
import unittest
from pathlib import Path

from utils.file_utils import (
    build_generated_output_filename,
    copy_output_to_directory,
    write_generated_output_atomically,
)


class CopyOutputToDirectoryTests(unittest.TestCase):
    def test_rejects_missing_output_already_located_in_target_directory(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            missing_output = Path(temp_dir) / "missing.xlsx"

            with self.assertRaisesRegex(ValueError, "输出文件不存在"):
                copy_output_to_directory(str(missing_output), temp_dir)

    def test_returns_existing_output_already_located_in_target_directory(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            output = Path(temp_dir) / "result.xlsx"
            output.write_bytes(b"workbook")

            self.assertEqual(
                copy_output_to_directory(str(output), temp_dir),
                "result.xlsx",
            )

    def test_rejects_empty_or_unsupported_generated_outputs(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            empty_output = Path(temp_dir) / "empty.xlsx"
            empty_output.touch()
            unsupported_output = Path(temp_dir) / "result.html"
            unsupported_output.write_text("<html>login</html>", encoding="utf-8")

            with self.assertRaisesRegex(ValueError, "输出文件为空"):
                copy_output_to_directory(str(empty_output), temp_dir)
            with self.assertRaisesRegex(ValueError, "输出文件格式无效"):
                copy_output_to_directory(str(unsupported_output), temp_dir)

    def test_generated_output_names_include_full_request_id_and_do_not_collide(self) -> None:
        first_request_id = "a" * 32
        second_request_id = "b" * 32

        first = build_generated_output_filename("jane_result", first_request_id)
        second = build_generated_output_filename("jane_result", second_request_id)

        self.assertNotEqual(first, second)
        self.assertTrue(first.endswith(f"_{first_request_id}.xlsx"))
        self.assertTrue(second.endswith(f"_{second_request_id}.xlsx"))

    def test_atomic_writer_does_not_publish_partial_output(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            output = Path(temp_dir) / "result.xlsx"

            def failing_writer(temporary_path: str) -> None:
                Path(temporary_path).write_bytes(b"partial")
                raise RuntimeError("write failed")

            with self.assertRaisesRegex(RuntimeError, "write failed"):
                write_generated_output_atomically(str(output), failing_writer)

            self.assertFalse(output.exists())
            self.assertEqual(list(Path(temp_dir).iterdir()), [])


if __name__ == "__main__":
    unittest.main()

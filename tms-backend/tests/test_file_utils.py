import tempfile
import unittest
from pathlib import Path

from utils.file_utils import copy_output_to_directory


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


if __name__ == "__main__":
    unittest.main()

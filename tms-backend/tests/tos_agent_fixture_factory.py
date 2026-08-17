from __future__ import annotations

import hashlib
from collections.abc import Mapping, Sequence
from pathlib import Path

from openpyxl import Workbook
from reportlab.pdfgen.canvas import Canvas

from modules.tos_agent.schemas import StoredAttachment


class FakeXlrdSheet:
    def __init__(self, name: str, rows: Sequence[Sequence[object]]) -> None:
        self.name = name
        self._rows = tuple(tuple(row) for row in rows)
        self.nrows = len(self._rows)
        self.ncols = max((len(row) for row in self._rows), default=0)

    def cell_value(self, row_index: int, column_index: int) -> object:
        row = self._rows[row_index]
        return row[column_index] if column_index < len(row) else ""


class FakeXlrdWorkbook:
    def __init__(self, sheets: Sequence[FakeXlrdSheet]) -> None:
        self._sheets = tuple(sheets)
        self.nsheets = len(self._sheets)
        self.released = False

    def sheet_by_index(self, sheet_index: int) -> FakeXlrdSheet:
        return self._sheets[sheet_index]

    def release_resources(self) -> None:
        self.released = True


class TosAgentFixtureFactory:
    """创建仅供文件智能层测试使用的小型受控附件夹具。"""

    def __init__(self, directory: Path) -> None:
        self._directory = directory
        self._counter = 0

    def save_excel(
        self,
        name: str,
        sheets: Mapping[str, Sequence[str]],
        *,
        secret_value: str | None = None,
    ) -> StoredAttachment:
        path = self._directory / name
        workbook = Workbook()
        first_sheet = True
        for sheet_name, headers in sheets.items():
            worksheet = workbook.active if first_sheet else workbook.create_sheet()
            worksheet.title = sheet_name
            worksheet.append(list(headers))
            if secret_value is not None:
                worksheet.append([secret_value])
            first_sheet = False
        workbook.save(path)
        workbook.close()
        return self._stored_attachment(name, path)

    def save_pdf(self, name: str, lines: Sequence[str]) -> StoredAttachment:
        path = self._directory / name
        canvas = Canvas(str(path), pagesize=(300, 300))
        vertical_position = 270
        for line in lines:
            canvas.drawString(20, vertical_position, line)
            vertical_position -= 18
            if vertical_position < 20:
                canvas.showPage()
                vertical_position = 270
        canvas.save()
        return self._stored_attachment(name, path)

    def save_pdf_pages(self, name: str, pages: Sequence[Sequence[str]]) -> StoredAttachment:
        path = self._directory / name
        canvas = Canvas(str(path), pagesize=(300, 300))
        for page_lines in pages:
            vertical_position = 270
            for line in page_lines:
                canvas.drawString(20, vertical_position, line)
                vertical_position -= 18
            canvas.showPage()
        canvas.save()
        return self._stored_attachment(name, path)

    def save_bytes(self, name: str, content: bytes) -> StoredAttachment:
        path = self._directory / name
        path.write_bytes(content)
        return self._stored_attachment(name, path)

    def save_fake_xls(
        self,
        name: str,
        sheets: Mapping[str, Sequence[Sequence[object]]],
    ) -> tuple[StoredAttachment, FakeXlrdWorkbook]:
        attachment = self.save_bytes(name, b"controlled-xls-fixture")
        workbook = FakeXlrdWorkbook(
            tuple(FakeXlrdSheet(sheet_name, rows) for sheet_name, rows in sheets.items())
        )
        return attachment, workbook

    def _stored_attachment(self, name: str, path: Path) -> StoredAttachment:
        self._counter += 1
        content = path.read_bytes()
        return StoredAttachment(
            attachment_id=f"{self._counter:032x}",
            thread_id="0" * 32,
            original_name=name,
            stored_path=path,
            size_bytes=len(content),
            sha256=hashlib.sha256(content).hexdigest(),
            created_at="2026-08-14T00:00:00Z",
        )

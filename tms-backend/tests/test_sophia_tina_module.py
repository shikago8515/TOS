import os
import re
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock
from xml.etree import ElementTree

import pandas as pd
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Border


BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

from modules.sophia_tina_module import SophiaTinaModule, _resolve_pivot_template_path


def _workbook_zip_entries(path: str, prefix: str) -> list[str]:
    with zipfile.ZipFile(path) as archive:
        return sorted(name for name in archive.namelist() if name.startswith(prefix))


def _pivot_cache_sources(path: str) -> list[tuple[str, str | None, str | None]]:
    namespace = {"main": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    sources: list[tuple[str, str | None, str | None]] = []
    with zipfile.ZipFile(path) as archive:
        cache_entries = sorted(
            name
            for name in archive.namelist()
            if name.startswith("xl/pivotCache/pivotCacheDefinition") and name.endswith(".xml")
        )
        for entry in cache_entries:
            root = ElementTree.fromstring(archive.read(entry))
            source = root.find(".//main:worksheetSource", namespace)
            sources.append(
                (
                    entry,
                    source.attrib.get("sheet") if source is not None else None,
                    source.attrib.get("ref") if source is not None else None,
                )
            )
    return sources


def _pivot_cache_refresh_values(path: str) -> list[str | None]:
    values: list[str | None] = []
    with zipfile.ZipFile(path) as archive:
        cache_entries = sorted(
            name
            for name in archive.namelist()
            if name.startswith("xl/pivotCache/pivotCacheDefinition") and name.endswith(".xml")
        )
        for entry in cache_entries:
            root = ElementTree.fromstring(archive.read(entry))
            values.append(root.attrib.get("refreshOnLoad"))
    return values


def _pivot_cache_record_counts(path: str) -> list[str | None]:
    values: list[str | None] = []
    with zipfile.ZipFile(path) as archive:
        cache_entries = sorted(
            name
            for name in archive.namelist()
            if name.startswith("xl/pivotCache/pivotCacheDefinition") and name.endswith(".xml")
        )
        for entry in cache_entries:
            root = ElementTree.fromstring(archive.read(entry))
            values.append(root.attrib.get("recordCount"))
    return values


def _pivot_cache_records_counts(path: str) -> list[str]:
    counts: list[str] = []
    with zipfile.ZipFile(path) as archive:
        records_entries = sorted(
            name
            for name in archive.namelist()
            if name.startswith("xl/pivotCache/pivotCacheRecords") and name.endswith(".xml")
        )
        for entry in records_entries:
            root = ElementTree.fromstring(archive.read(entry))
            counts.append(root.attrib["count"])
    return counts


def _table_refs(path: str) -> list[str]:
    namespace = {"main": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    refs: list[str] = []
    with zipfile.ZipFile(path) as archive:
        table_entries = sorted(
            name for name in archive.namelist() if name.startswith("xl/tables/table") and name.endswith(".xml")
        )
        for entry in table_entries:
            root = ElementTree.fromstring(archive.read(entry))
            refs.append(root.attrib["ref"])
            auto_filter = root.find("main:autoFilter", namespace)
            if auto_filter is not None:
                refs.append(auto_filter.attrib["ref"])
    return refs


def _table_calculated_column_formulas(path: str) -> dict[str, str]:
    namespace = {"main": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    with zipfile.ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read("xl/tables/table1.xml"))

    formulas: dict[str, str] = {}
    for column in root.findall(".//main:tableColumn", namespace):
        formula = column.find("main:calculatedColumnFormula", namespace)
        if formula is not None:
            formulas[column.attrib.get("name", "")] = formula.text or ""
    return formulas


def _workbook_calc_pr(path: str) -> dict[str, str]:
    namespace = {"main": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    with zipfile.ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read("xl/workbook.xml"))
    calc_pr = root.find("main:calcPr", namespace)
    return calc_pr.attrib if calc_pr is not None else {}


def _zip_entry_text(path: str, entry: str) -> str:
    with zipfile.ZipFile(path) as archive:
        return archive.read(entry).decode("utf-8")


def _sheet_cell_text(path: str, entry: str) -> str:
    return _zip_entry_text(path, entry)


def _shared_strings(path: str) -> list[str]:
    namespace = {"main": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    with zipfile.ZipFile(path) as archive:
        if "xl/sharedStrings.xml" not in archive.namelist():
            return []
        root = ElementTree.fromstring(archive.read("xl/sharedStrings.xml"))

    values: list[str] = []
    for item in root.findall("main:si", namespace):
        values.append("".join(text.text or "" for text in item.findall(".//main:t", namespace)))
    return values


def _worksheet_display_rows(path: str, entry: str) -> list[list[object]]:
    namespace = {"main": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    shared_strings = _shared_strings(path)

    def column_number(cell_ref: str) -> int:
        letters = "".join(char for char in cell_ref if char.isalpha())
        number = 0
        for char in letters:
            number = number * 26 + ord(char.upper()) - ord("A") + 1
        return number

    def cell_value(cell: ElementTree.Element) -> object:
        formula = cell.find("main:f", namespace)
        if formula is not None:
            return f"={formula.text or ''}"

        if cell.attrib.get("t") == "inlineStr":
            return "".join(text_node.text or "" for text_node in cell.findall(".//main:t", namespace))

        value = cell.find("main:v", namespace)
        if value is None or value.text is None:
            return None

        text = value.text
        if cell.attrib.get("t") == "s":
            index = int(text)
            return shared_strings[index] if index < len(shared_strings) else text
        try:
            number = float(text)
        except ValueError:
            return text
        return int(number) if number.is_integer() else number

    with zipfile.ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read(entry))

    rows: list[list[object]] = []
    for row in root.findall(".//main:sheetData/main:row", namespace):
        values: list[object] = []
        for cell in row.findall("main:c", namespace):
            column_index = column_number(cell.attrib["r"])
            while len(values) < column_index:
                values.append(None)
            values[column_index - 1] = cell_value(cell)
        while values and values[-1] is None:
            values.pop()
        rows.append(values)
    return rows


def _worksheet_formula_cells(path: str, entry: str) -> dict[str, tuple[str, str | None]]:
    namespace = {"main": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    with zipfile.ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read(entry))

    formulas: dict[str, tuple[str, str | None]] = {}
    for cell in root.findall(".//main:sheetData/main:row/main:c", namespace):
        formula = cell.find("main:f", namespace)
        if formula is None:
            continue
        cached_value = cell.find("main:v", namespace)
        formulas[cell.attrib["r"]] = (
            formula.text or "",
            cached_value.text if cached_value is not None else None,
        )
    return formulas


def _worksheet_data_validations(path: str, entry: str) -> list[tuple[str, str]]:
    namespace = {"main": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    with zipfile.ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read(entry))

    validations: list[tuple[str, str]] = []
    for validation in root.findall(".//main:dataValidations/main:dataValidation", namespace):
        formula = validation.find("main:formula1", namespace)
        validations.append((validation.attrib.get("sqref", ""), formula.text or "" if formula is not None else ""))
    return validations


def _worksheet_conditional_formatting_rules(path: str, entry: str) -> list[tuple[str, str, str | None, str | None, tuple[str, ...]]]:
    namespace = {"main": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    with zipfile.ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read(entry))

    rules: list[tuple[str, str, str | None, str | None, tuple[str, ...]]] = []
    for conditional_formatting in root.findall(".//main:conditionalFormatting", namespace):
        sqref = conditional_formatting.attrib.get("sqref", "")
        for rule in conditional_formatting.findall("main:cfRule", namespace):
            formulas = tuple(
                formula.text or ""
                for formula in rule.findall("main:formula", namespace)
            )
            rules.append((
                sqref,
                rule.attrib.get("type", ""),
                rule.attrib.get("operator"),
                rule.attrib.get("dxfId"),
                formulas,
            ))
    return rules


def _workbook_defined_names(path: str) -> dict[str, str]:
    namespace = {"main": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    with zipfile.ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read("xl/workbook.xml"))

    defined_names = root.find("main:definedNames", namespace)
    if defined_names is None:
        return {}
    return {
        item.attrib.get("name", ""): item.text or ""
        for item in defined_names.findall("main:definedName", namespace)
    }


def _pivot_data_field_names(path: str, entry: str) -> list[str | None]:
    namespace = {"main": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    with zipfile.ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read(entry))
    return [
        field.attrib.get("name")
        for field in root.findall(".//main:dataFields/main:dataField", namespace)
    ]


def _pivot_data_field_attributes(path: str, entry: str) -> list[dict[str, str]]:
    namespace = {"main": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    with zipfile.ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read(entry))
    return [
        dict(field.attrib)
        for field in root.findall(".//main:dataFields/main:dataField", namespace)
    ]


def _pivot_cache_field_names(path: str, entry: str) -> list[str | None]:
    namespace = {"main": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    with zipfile.ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read(entry))
    return [
        field.attrib.get("name")
        for field in root.findall(".//main:cacheFields/main:cacheField", namespace)
    ]


def _pivot_axis_field_names(path: str, pivot_entry: str, cache_entry: str, axis: str) -> list[str | None]:
    namespace = {"main": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    cache_field_names = _pivot_cache_field_names(path, cache_entry)
    with zipfile.ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read(pivot_entry))

    axis_node = root.find(f"main:{axis}", namespace)
    if axis_node is None:
        return []

    names: list[str | None] = []
    for field in axis_node.findall("main:field", namespace):
        field_index = int(field.attrib["x"])
        if field_index < 0:
            names.append(field.attrib["x"])
            continue
        names.append(cache_field_names[field_index] if field_index < len(cache_field_names) else None)
    return names


def _pivot_indexed_item_fields(path: str, pivot_entry: str) -> list[int]:
    namespace = {"main": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    with zipfile.ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read(pivot_entry))

    indexed_fields: list[int] = []
    for field_index, pivot_field in enumerate(root.findall("main:pivotFields/main:pivotField", namespace)):
        items = pivot_field.find("main:items", namespace)
        if items is None:
            continue
        if any(item.attrib.get("x") is not None for item in items.findall("main:item", namespace)):
            indexed_fields.append(field_index)
    return indexed_fields


def _cache_field_child_names(path: str, cache_entry: str, field_name: str) -> list[str]:
    namespace = {"main": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    with zipfile.ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read(cache_entry))

    for cache_field in root.findall("main:cacheFields/main:cacheField", namespace):
        if cache_field.attrib.get("name") == field_name:
            return [child.tag.rsplit("}", 1)[-1] for child in list(cache_field)]
    return []


def _pivot_cache_extension_ids(path: str) -> set[str]:
    namespace = {
        "x14": "http://schemas.microsoft.com/office/spreadsheetml/2009/9/main",
    }
    cache_ids: set[str] = set()
    with zipfile.ZipFile(path) as archive:
        cache_entries = sorted(
            name
            for name in archive.namelist()
            if name.startswith("xl/pivotCache/pivotCacheDefinition") and name.endswith(".xml")
        )
        for entry in cache_entries:
            root = ElementTree.fromstring(archive.read(entry))
            for cache_definition in root.findall(".//x14:pivotCacheDefinition", namespace):
                pivot_cache_id = cache_definition.attrib.get("pivotCacheId")
                if pivot_cache_id:
                    cache_ids.add(pivot_cache_id)
    return cache_ids


def _pivot_cache_extension_ids_for_entry(path: str, entry: str) -> set[str]:
    namespace = {
        "x14": "http://schemas.microsoft.com/office/spreadsheetml/2009/9/main",
    }
    with zipfile.ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read(entry))
    return {
        pivot_cache_id
        for cache_definition in root.findall(".//x14:pivotCacheDefinition", namespace)
        if (pivot_cache_id := cache_definition.attrib.get("pivotCacheId"))
    }


def _slicer_tabular_cache_ids(path: str, entry: str) -> set[str]:
    namespace = {
        "x14": "http://schemas.microsoft.com/office/spreadsheetml/2009/9/main",
    }
    with zipfile.ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read(entry))
    return {
        tabular.attrib["pivotCacheId"]
        for tabular in root.findall(".//x14:tabular", namespace)
        if "pivotCacheId" in tabular.attrib
    }


def _slicer_item_counts(path: str, entry: str) -> list[tuple[str | None, int]]:
    namespace = {
        "x14": "http://schemas.microsoft.com/office/spreadsheetml/2009/9/main",
    }
    with zipfile.ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read(entry))
    return [
        (items.attrib.get("count"), len(list(items)))
        for items in root.findall(".//x14:items", namespace)
    ]


def _slicer_item_indices(path: str, entry: str) -> list[str | None]:
    namespace = {
        "x14": "http://schemas.microsoft.com/office/spreadsheetml/2009/9/main",
    }
    with zipfile.ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read(entry))
    return [
        item.attrib.get("x")
        for item in root.findall(".//x14:items/x14:i", namespace)
    ]


def _cache_field_shared_strings(path: str, entry: str, field_name: str) -> list[str]:
    namespace = {"main": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    with zipfile.ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read(entry))
    for cache_field in root.findall(".//main:cacheField", namespace):
        if cache_field.attrib.get("name") != field_name:
            continue
        shared_items = cache_field.find("main:sharedItems", namespace)
        if shared_items is None:
            return []
        return [
            item.attrib.get("v", "")
            for item in shared_items.findall("main:s", namespace)
        ]
    return []


def _pivot_location_ref(path: str, entry: str) -> str | None:
    namespace = {"main": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    with zipfile.ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read(entry))
    location = root.find("main:location", namespace)
    return location.attrib.get("ref") if location is not None else None


def _chart_series(path: str, entry: str) -> list[tuple[str | None, list[str]]]:
    namespace = {"c": "http://schemas.openxmlformats.org/drawingml/2006/chart"}
    with zipfile.ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read(entry))

    series: list[tuple[str | None, list[str]]] = []
    for series_node in root.findall(".//c:ser", namespace):
        name_node = series_node.find(".//c:tx//c:v", namespace)
        value_refs = [
            value_ref.text or ""
            for value_ref in series_node.findall(".//c:val//c:f", namespace)
        ]
        series.append((name_node.text if name_node is not None else None, value_refs))
    return series


def _chart_series_by_type(path: str, entry: str, chart_type: str) -> list[tuple[str | None, list[str]]]:
    namespace = {"c": "http://schemas.openxmlformats.org/drawingml/2006/chart"}
    with zipfile.ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read(entry))

    series: list[tuple[str | None, list[str]]] = []
    for chart_node in root.findall(f".//c:{chart_type}", namespace):
        for series_node in chart_node.findall("c:ser", namespace):
            name_node = series_node.find(".//c:tx//c:v", namespace)
            value_refs = [
                value_ref.text or ""
                for value_ref in series_node.findall(".//c:val//c:f", namespace)
            ]
            series.append((name_node.text if name_node is not None else None, value_refs))
    return series


def _chart_category_refs(path: str, entry: str) -> list[str]:
    namespace = {"c": "http://schemas.openxmlformats.org/drawingml/2006/chart"}
    with zipfile.ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read(entry))

    return [
        category_ref.text or ""
        for category_ref in root.findall(".//c:cat//c:f", namespace)
    ]


def _chart_cache_point_counts(path: str, entry: str, cache_name: str) -> list[int]:
    namespace = {"c": "http://schemas.openxmlformats.org/drawingml/2006/chart"}
    with zipfile.ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read(entry))

    counts: list[int] = []
    for cache in root.findall(f".//c:{cache_name}", namespace):
        point_count = cache.find("c:ptCount", namespace)
        counts.append(int(point_count.attrib.get("val", "0")) if point_count is not None else 0)
    return counts


def _chart_cache_values(path: str, entry: str, cache_name: str) -> list[list[str]]:
    namespace = {"c": "http://schemas.openxmlformats.org/drawingml/2006/chart"}
    with zipfile.ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read(entry))

    values: list[list[str]] = []
    for cache in root.findall(f".//c:{cache_name}", namespace):
        values.append([
            value_node.text or ""
            for value_node in cache.findall("c:pt/c:v", namespace)
        ])
    return values


def _chart_type_counts(path: str, entry: str) -> dict[str, int]:
    namespace = {"c": "http://schemas.openxmlformats.org/drawingml/2006/chart"}
    with zipfile.ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read(entry))

    return {
        "lineChart": len(root.findall(".//c:lineChart", namespace)),
        "barChart": len(root.findall(".//c:barChart", namespace)),
    }


def _chart_axis_ids(path: str, entry: str) -> list[str]:
    namespace = {"c": "http://schemas.openxmlformats.org/drawingml/2006/chart"}
    with zipfile.ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read(entry))

    return [
        axis_id.attrib.get("val", "")
        for axis_id in root.findall(".//c:lineChart/c:axId", namespace)
    ]


def _relationship_targets(path: str, entry: str) -> list[str]:
    namespace = {"rel": "http://schemas.openxmlformats.org/package/2006/relationships"}
    with zipfile.ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read(entry))
    return [
        relationship.attrib.get("Target", "")
        for relationship in root.findall("rel:Relationship", namespace)
    ]


def _slicer_pivot_table_names(path: str, entry: str) -> list[str | None]:
    namespace = {"x14": "http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"}
    with zipfile.ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read(entry))
    return [
        pivot_table.attrib.get("name")
        for pivot_table in root.findall(".//x14:pivotTable", namespace)
    ]


def _xml_entries_missing_ignorable_declarations(path: str) -> list[tuple[str, str, str]]:
    missing: list[tuple[str, str, str]] = []
    with zipfile.ZipFile(path) as archive:
        for entry in archive.namelist():
            if not entry.endswith(".xml"):
                continue
            text = archive.read(entry).decode("utf-8", errors="replace")
            for ignorable in re.findall(r'mc:Ignorable="([^"]+)"', text):
                for prefix in ignorable.split():
                    if f"xmlns:{prefix}=" not in text:
                        missing.append((entry, prefix, ignorable))
    return missing


def _worksheet_relationship_types(path: str, entry: str) -> list[str]:
    namespace = {"rel": "http://schemas.openxmlformats.org/package/2006/relationships"}
    with zipfile.ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read(entry))
    return [
        relationship.attrib.get("Type", "")
        for relationship in root.findall("rel:Relationship", namespace)
    ]


def _drawing_anchor_markers(path: str, entry: str) -> dict[str, dict[str, tuple[int, int]]]:
    namespace = {"xdr": "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"}
    with zipfile.ZipFile(path) as archive:
        root = ElementTree.fromstring(archive.read(entry))

    anchors: dict[str, dict[str, tuple[int, int]]] = {}
    for anchor in root:
        name_node = anchor.find(".//xdr:cNvPr", namespace)
        from_node = anchor.find("xdr:from", namespace)
        to_node = anchor.find("xdr:to", namespace)
        if name_node is None or from_node is None or to_node is None:
            continue

        def marker(node: ElementTree.Element) -> tuple[int, int]:
            col_node = node.find("xdr:col", namespace)
            row_node = node.find("xdr:row", namespace)
            return (
                int(col_node.text or "0") if col_node is not None else 0,
                int(row_node.text or "0") if row_node is not None else 0,
            )

        anchors[name_node.attrib.get("name", "")] = {
            "from": marker(from_node),
            "to": marker(to_node),
        }
    return anchors


class SophiaTinaTemplatePathTests(unittest.TestCase):
    def test_pivot_template_path_can_be_overridden_for_runtime_packaging(self):
        original_override = os.environ.get("TOS_SOPHIA_TINA_TEMPLATE_PATH")
        try:
            with tempfile.TemporaryDirectory() as temp_dir:
                template_path = Path(temp_dir) / "sophia_tina_pivot_template.xlsx"
                template_path.write_bytes(b"template")
                os.environ["TOS_SOPHIA_TINA_TEMPLATE_PATH"] = str(template_path)

                self.assertEqual(_resolve_pivot_template_path(), str(template_path))
        finally:
            if original_override is None:
                os.environ.pop("TOS_SOPHIA_TINA_TEMPLATE_PATH", None)
            else:
                os.environ["TOS_SOPHIA_TINA_TEMPLATE_PATH"] = original_override


class SophiaTinaModulePricePriorityTests(unittest.TestCase):
    def setUp(self):
        self.module = SophiaTinaModule(preserve_native_pivots=True)

    def test_detected_header_reader_scans_later_rows_and_candidate_sheets(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            path = os.path.join(temp_dir, "factory-price.xlsx")
            workbook = Workbook()
            cover = workbook.active
            cover.title = "Cover"
            cover.append(["Working Number"])
            data_ws = workbook.create_sheet("Data")
            data_ws.cell(40, 1).value = "Working\nNumber"
            data_ws.cell(40, 2).value = "Article\xa0Number"
            data_ws.cell(40, 3).value = "Factory Price(USD)"
            data_ws.cell(41, 1).value = "WN-1"
            data_ws.cell(41, 2).value = "ART-1"
            data_ws.cell(41, 3).value = 10
            workbook.save(path)

            df, logs = self.module.read_excel_files_with_detected_header(
                [path],
                [["Working Number"], ["Article Number"], ["Factory Price(USD)"]],
                scan_all_sheets=True,
            )

            self.assertIsNotNone(df)
            self.assertEqual(len(df), 1)
            self.assertTrue(any("Data" in item and "标题行 40" in item for item in logs))

    def test_detected_header_reader_reports_file_sheet_and_missing_headers(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            path = os.path.join(temp_dir, "bad-price.xlsx")
            workbook = Workbook()
            ws = workbook.active
            ws.title = "Data"
            ws.append(["Working Number"])
            workbook.save(path)

            df, logs = self.module.read_excel_files_with_detected_header(
                [path],
                [["Working Number"], ["Article Number"], ["Factory Price(USD)"]],
                scan_all_sheets=True,
            )

            self.assertIsNone(df)
            joined_logs = "\n".join(logs)
            self.assertIn("bad-price.xlsx", joined_logs)
            self.assertIn("Data", joined_logs)
            self.assertIn("Article Number", joined_logs)

    @staticmethod
    def _formula_result_row(
        season: str,
        podd: str,
        factory: str,
        working_number: str,
        quantity: float,
        factory_price: float = 10.0,
        tms_price: float = 12.0,
        country: str = "CHINA",
        shipment_method: str = "Ocean",
        freight_pay_method: str = "Collect",
    ) -> dict[str, object]:
        return {
            "Pack": "",
            "Season": season,
            "Factory": factory,
            "Working Number": working_number,
            "Article Number": f"ART-{working_number}",
            "Article Name": f"Article {working_number}",
            "CRD": podd,
            "PODD": podd,
            "Gps Customer Number": "GPS",
            "Country/Region": country,
            "Shipment Method": shipment_method,
            "Freight Pay Method": freight_pay_method,
            "Marketing Forecast(M)": quantity,
            "Quantity": quantity,
            "Factory Price(USD)": factory_price,
            "_factory_amount_value": factory_price * quantity,
            "TMS Price(USD)": tms_price,
            "_tms_amount_value": tms_price * quantity,
        }

    def _formula_workbook_rows(self) -> list[dict[str, object]]:
        return [
            self._formula_result_row("SS24", "2024-01-15", "FACTORY-A", "WN-1", 100),
            self._formula_result_row(
                "SS24",
                "2024-02-10",
                "FACTORY-A",
                "WN-1",
                50,
                country="UNITED STATES",
                shipment_method="Air",
            ),
            self._formula_result_row("FW24", "2024-01-20", "FACTORY-B", "WN-2", 25),
            self._formula_result_row("SS25", "2025-01-10", "FACTORY-A", "WN-3", 200),
        ]

    def test_default_output_keeps_only_y2y_native_pivots_for_slicer_linkage(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            module = SophiaTinaModule()
            output_path = str(Path(temp_dir) / "sophia_tina_excel_compatible.xlsx")
            result_row = {header: None for header in module.RESULT_HEADERS}
            result_row.update(
                {
                    "Pack": "SS26 5.0 PACK",
                    "Season": "SS26",
                    "Factory": "3LP001",
                    "Working Number": "RC26100W002",
                    "Article Number": "KX1871",
                    "Article Name": "POLO SHIRT BROWN",
                    "CRD": "2026-02-15",
                    "PODD": "2026-03-31",
                    "Country/Region": "UNITED STATES",
                    "Quantity": 100,
                    "Factory Price(USD)": 9.5,
                    "Factory Amount(USD)": 950,
                    "TMS Price(USD)": 10.55,
                    "TMS Amount(USD)": 1055,
                }
            )

            module.save_st_result([result_row], output_path)

            with zipfile.ZipFile(output_path) as archive:
                names = set(archive.namelist())
                self.assertEqual(
                    sorted(
                        name
                        for name in names
                        if name.startswith(("xl/pivotTables/", "xl/pivotCache/", "pivotCache/"))
                    ),
                    [
                        "xl/pivotCache/_rels/pivotCacheDefinition1.xml.rels",
                        "xl/pivotCache/pivotCacheDefinition1.xml",
                        "xl/pivotCache/pivotCacheRecords1.xml",
                        "xl/pivotTables/_rels/pivotTable5.xml.rels",
                        "xl/pivotTables/_rels/pivotTable6.xml.rels",
                        "xl/pivotTables/pivotTable5.xml",
                        "xl/pivotTables/pivotTable6.xml",
                    ],
                )
                self.assertIn("xl/charts/chart1.xml", names)
                self.assertIn("xl/slicers/slicer1.xml", names)
                self.assertIn("xl/slicerCaches/slicerCache1.xml", names)

                content_types_xml = archive.read("[Content_Types].xml").decode("utf-8")
                self.assertIn(
                    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
                    content_types_xml,
                )
                self.assertIn("/xl/pivotTables/pivotTable5.xml", content_types_xml)
                self.assertIn("/xl/pivotTables/pivotTable6.xml", content_types_xml)
                self.assertIn("/xl/slicers/slicer1.xml", content_types_xml)
                self.assertIn("/xl/slicerCaches/slicerCache1.xml", content_types_xml)
                self.assertNotIn("/xl/pivotTables/pivotTable1.xml", content_types_xml)

                workbook_xml = archive.read("xl/workbook.xml").decode("utf-8")
                self.assertIn('cacheId="214"', workbook_xml)
                self.assertIn('r:id="rId17"', workbook_xml)
                self.assertNotIn('cacheId="274"', workbook_xml)
                self.assertNotIn('cacheId="279"', workbook_xml)

                relationship_xml = "\n".join(
                    archive.read(name).decode("utf-8")
                    for name in names
                    if name.endswith(".rels")
                )
                self.assertIn("/pivotTable", relationship_xml)
                self.assertIn("pivotCacheDefinition1.xml", relationship_xml)
                self.assertIn("slicerCache", relationship_xml)
                self.assertNotIn("pivotCacheDefinition2.xml", relationship_xml)

                self.assertIn(
                    "http://schemas.microsoft.com/office/2007/relationships/slicer",
                    _worksheet_relationship_types(output_path, "xl/worksheets/_rels/sheet5.xml.rels"),
                )

    def test_save_st_result_runs_excel_normalize_when_enabled(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            module = SophiaTinaModule(excel_normalize=True)
            output_path = str(Path(temp_dir) / "sophia_tina_excel_normalize.xlsx")
            result_row = {header: None for header in module.RESULT_HEADERS}
            result_row.update(
                {
                    "Pack": "SS26 5.0 PACK",
                    "Season": "SS26",
                    "Factory": "3LP001",
                    "Working Number": "RC26100W002",
                    "Article Number": "KX1871",
                    "Article Name": "POLO SHIRT BROWN",
                    "CRD": "2026-02-15",
                    "PODD": "2026-03-31",
                    "Country/Region": "UNITED STATES",
                    "Quantity": 100,
                    "Factory Price(USD)": 9.5,
                    "Factory Amount(USD)": 950,
                    "TMS Price(USD)": 10.55,
                    "TMS Amount(USD)": 1055,
                }
            )

            with mock.patch.object(
                module,
                "_normalize_generated_workbook_with_excel",
                return_value=None,
            ) as normalize:
                module.save_st_result([result_row], output_path)

            normalize.assert_called_once_with(output_path)

    def test_excel_normalize_script_centers_y2y_used_range(self):
        script = SophiaTinaModule._excel_normalize_script()

        self.assertIn('$y2ySheet = $workbook.Worksheets.Item("Y2Y Comparison(Qtty & Value)")', script)
        self.assertIn("$y2ySheet.UsedRange.HorizontalAlignment = -4108", script)
        self.assertIn("$y2ySheet.UsedRange.VerticalAlignment = -4108", script)

    def test_default_output_writes_formula_driven_plain_analysis_sheets(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            output_path = str(Path(temp_dir) / "sophia_formula_tables.xlsx")
            module = SophiaTinaModule()
            module.save_st_result(
                self._formula_workbook_rows(),
                output_path,
                development_style_rows=[
                    {"Season": "SS24", "Factory": "FACTORY-A", "Development Style Count": 3},
                    {"Season": "FW24", "Factory": "FACTORY-B", "Development Style Count": 2},
                ],
            )

            expected_formula_cells = {
                "xl/worksheets/sheet1.xml": "D2",
                "xl/worksheets/sheet2.xml": "C2",
                "xl/worksheets/sheet3.xml": "C2",
                "xl/worksheets/sheet4.xml": "C2",
                "xl/worksheets/sheet6.xml": "B2",
                "xl/worksheets/sheet7.xml": "F2",
                "xl/worksheets/sheet9.xml": "C2",
            }
            for entry, cell_ref in expected_formula_cells.items():
                formulas = _worksheet_formula_cells(output_path, entry)
                self.assertIn(cell_ref, formulas, entry)
            self.assertIn("E2", _worksheet_formula_cells(output_path, "xl/worksheets/sheet9.xml"))

            result_formulas = _worksheet_formula_cells(output_path, "xl/worksheets/sheet10.xml")
            self.assertEqual(
                result_formulas["P2"][0],
                "Table1[[#This Row],[Factory Price(USD)]]*"
                "Table1[[#This Row],[Quantity]]",
            )
            self.assertEqual(
                result_formulas["R2"][0],
                "Table1[[#This Row],[TMS Price(USD)]]*"
                "Table1[[#This Row],[Quantity]]",
            )

            formula_text = "\n".join(
                formula
                for entry in expected_formula_cells
                for formula, _ in _worksheet_formula_cells(output_path, entry).values()
            )
            self.assertIn("Table1[Quantity]", formula_text)
            self.assertIn("Table1[TMS Amount(USD)]", formula_text)
            self.assertNotIn("Result!$M:$M", formula_text)
            self.assertNotIn("Result!$Q:$Q", formula_text)
            self.assertEqual(_workbook_calc_pr(output_path).get("calcMode"), "auto")
            self.assertEqual(_workbook_calc_pr(output_path).get("fullCalcOnLoad"), "1")
            self.assertEqual(_workbook_calc_pr(output_path).get("forceFullCalc"), "1")
            self.assertEqual(
                _table_calculated_column_formulas(output_path),
                {
                    "Factory Amount(USD)": (
                        "Table1[[#This Row],[Factory Price(USD)]]*"
                        "Table1[[#This Row],[Quantity]]"
                    ),
                    "TMS Amount(USD)": (
                        "Table1[[#This Row],[TMS Price(USD)]]*"
                        "Table1[[#This Row],[Quantity]]"
                    ),
                },
            )

    def test_default_formula_workbook_formats_all_generated_sheets(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            output_path = str(Path(temp_dir) / "sophia_formula_formatted.xlsx")
            SophiaTinaModule().save_st_result(
                self._formula_workbook_rows(),
                output_path,
                diagnostics=[
                    {
                        "level": "WARN",
                        "type": "FORMAT_CHECK",
                        "key": "WN-1",
                        "message": "Formatting regression guard.",
                    }
                ],
                development_style_rows=[
                    {"Season": "SS24", "Factory": "FACTORY-A", "Development Style Count": 3},
                    {"Season": "FW24", "Factory": "FACTORY-B", "Development Style Count": 2},
                ],
            )

            workbook = load_workbook(output_path, data_only=False)
            try:
                visible_sheets = [
                    "Monthly Summary (By Fty)",
                    "Seasonal Summary (By Fty)",
                    "Country Analysis (S)",
                    "Country Analysis (Y)",
                    "Y2Y Comparison(Qtty & Value)",
                    "Fty Order Analysis",
                    "Ship Method Analysis",
                    "Development Style Qty",
                    "S2S Development Analysis",
                    "Result",
                    "Rules",
                    "Diagnostics",
                ]
                for sheet_name in visible_sheets:
                    worksheet = workbook[sheet_name]
                    self.assertEqual(worksheet.sheet_state, "visible", sheet_name)
                    self.assertEqual(worksheet.freeze_panes, "A2", sheet_name)
                    self.assertEqual(worksheet.sheet_format.defaultRowHeight, 18, sheet_name)
                    if sheet_name not in {"Country Analysis (S)", "Country Analysis (Y)"}:
                        self.assertGreaterEqual(worksheet.row_dimensions[1].height or 0, 24, sheet_name)
                    self.assertGreaterEqual(worksheet.column_dimensions["A"].width or 0, 10, sheet_name)

                filtered_sheets = [
                    sheet
                    for sheet in visible_sheets
                    if sheet not in {"Result", "Y2Y Comparison(Qtty & Value)"}
                ]
                for sheet_name in filtered_sheets:
                    worksheet = workbook[sheet_name]
                    self.assertEqual(worksheet.auto_filter.ref, worksheet.dimensions, sheet_name)

                self.assertEqual(_table_refs(output_path), ["A1:R5", "A1:R5"])

                for sheet_name in [
                    "Country Analysis Source",
                    "Ship Method Source",
                    "S2S Development Source",
                ]:
                    worksheet = workbook[sheet_name]
                    self.assertEqual(worksheet.sheet_state, "hidden", sheet_name)
                    self.assertEqual(worksheet.freeze_panes, "A2", sheet_name)
                    self.assertEqual(worksheet.auto_filter.ref, worksheet.dimensions, sheet_name)
                    self.assertGreaterEqual(worksheet.row_dimensions[1].height or 0, 24, sheet_name)

                monthly_ws = workbook["Monthly Summary (By Fty)"]
                for row_index in range(2, monthly_ws.max_row + 1):
                    self.assertIsNotNone(monthly_ws.cell(row_index, 1).value, f"row {row_index} Years")
                    year_label = monthly_ws.cell(row_index, 1).value
                    if isinstance(year_label, str) and year_label.endswith(" Total"):
                        continue
                    self.assertIsNotNone(monthly_ws.cell(row_index, 2).value, f"row {row_index} PODD")
                self.assertEqual(monthly_ws.max_row, 10)
                self.assertEqual(monthly_ws.cell(5, 1).value, 2024)
                self.assertEqual(monthly_ws.cell(6, 2).value, "Feb Total")
                self.assertEqual(monthly_ws.cell(7, 1).value, "2024 Total")
                self.assertEqual(monthly_ws.cell(9, 2).value, "Jan Total")
                self.assertEqual(monthly_ws.cell(10, 1).value, "2025 Total")
                monthly_values = [
                    cell.value
                    for row in monthly_ws.iter_rows(min_row=2, max_row=monthly_ws.max_row, max_col=2)
                    for cell in row
                ]
                self.assertNotIn("Grand Total", monthly_values)
                self.assertEqual(monthly_ws.cell(4, 1).fill.fgColor.rgb, "00000000")
                self.assertEqual(monthly_ws.cell(6, 1).fill.fgColor.rgb, "00000000")
                for column_index in range(2, 7):
                    self.assertEqual(monthly_ws.cell(4, column_index).fill.fgColor.rgb, "FFD9D9D9")
                    self.assertEqual(monthly_ws.cell(6, column_index).fill.fgColor.rgb, "FFD9D9D9")
                    self.assertEqual(monthly_ws.cell(9, column_index).fill.fgColor.rgb, "FFD9D9D9")
                for column_index in range(1, 7):
                    self.assertEqual(monthly_ws.cell(7, column_index).fill.fgColor.rgb, "FFBFBFBF")
                    self.assertEqual(monthly_ws.cell(10, column_index).fill.fgColor.rgb, "FFBFBFBF")

                seasonal_ws = workbook["Seasonal Summary (By Fty)"]
                for row_index in range(2, seasonal_ws.max_row + 1):
                    self.assertIsNotNone(seasonal_ws.cell(row_index, 1).value, f"row {row_index} Season")
                seasonal_values = [
                    cell.value
                    for row in seasonal_ws.iter_rows(min_row=2, max_row=seasonal_ws.max_row, max_col=2)
                    for cell in row
                ]
                self.assertNotIn("Grand Total", seasonal_values)

                y2y_ws = workbook["Y2Y Comparison(Qtty & Value)"]
                self.assertEqual(y2y_ws.cell(2, 3).number_format, "#,##0", "Y2Y Quantity")

                for column_letter, expected_width in {
                    "A": 14,
                    "B": 14,
                    "C": 20,
                    "D": 20,
                    "E": 20,
                    "F": 20,
                    "H": 18,
                    "I": 18,
                }.items():
                    self.assertEqual(
                        y2y_ws.column_dimensions[column_letter].width,
                        expected_width,
                        f"Y2Y Comparison(Qtty & Value)!{column_letter}",
                    )

                quantity_format_cells = [
                    ("Monthly Summary (By Fty)", "D2"),
                    ("Seasonal Summary (By Fty)", "C2"),
                    ("Y2Y Comparison(Qtty & Value)", "C2"),
                    ("Fty Order Analysis", "B2"),
                    ("Ship Method Analysis", "F2"),
                    ("Development Style Qty", "C2"),
                    ("S2S Development Analysis", "E2"),
                ]
                for sheet_name, cell_ref in quantity_format_cells:
                    worksheet = workbook[sheet_name]
                    cell = worksheet[cell_ref]
                    self.assertEqual(cell.number_format, "#,##0", f"{sheet_name}!{cell_ref}")

                fty_order_ws = workbook["Fty Order Analysis"]
                for row_index in range(2, fty_order_ws.max_row + 1):
                    quantity_cell = fty_order_ws.cell(row_index, 2)
                    if quantity_cell.value is None:
                        continue
                    self.assertEqual(quantity_cell.number_format, "#,##0", quantity_cell.coordinate)
                fty_order_values = [
                    cell.value
                    for row in fty_order_ws.iter_rows(min_row=2, max_row=fty_order_ws.max_row, max_col=1)
                    for cell in row
                ]
                self.assertNotIn("Grand Total", fty_order_values)

                s2s_ws = workbook["S2S Development Analysis"]
                for row_index in range(2, s2s_ws.max_row + 1):
                    if all(s2s_ws.cell(row_index, column_index).value is None for column_index in range(1, 6)):
                        continue
                    self.assertIsNotNone(s2s_ws.cell(row_index, 1).value, f"row {row_index} Season")
                s2s_season_total_row = next(
                    row_index
                    for row_index in range(2, s2s_ws.max_row + 1)
                    if str(s2s_ws.cell(row_index, 1).value).endswith(" Total")
                    and s2s_ws.cell(row_index, 1).value != "Grand Total"
                )
                s2s_grand_total_row = next(
                    row_index
                    for row_index in range(2, s2s_ws.max_row + 1)
                    if s2s_ws.cell(row_index, 1).value == "Grand Total"
                )
                for column_index in range(1, 6):
                    self.assertEqual(s2s_ws.cell(s2s_season_total_row, column_index).fill.fgColor.rgb, "FFD9D9D9")
                    self.assertEqual(s2s_ws.cell(s2s_grand_total_row, column_index).fill.fgColor.rgb, "FFBFBFBF")

                centered_ranges = {
                    "Monthly Summary (By Fty)": ("A", "F"),
                    "Seasonal Summary (By Fty)": ("A", "E"),
                    "Y2Y Comparison(Qtty & Value)": ("A", "F"),
                    "Fty Order Analysis": ("A", "F"),
                    "Ship Method Analysis": ("A", "I"),
                    "Development Style Qty": ("A", "C"),
                    "S2S Development Analysis": ("A", "E"),
                }
                for sheet_name, (start_column, end_column) in centered_ranges.items():
                    worksheet = workbook[sheet_name]
                    for row in worksheet[f"{start_column}2:{end_column}{worksheet.max_row}"]:
                        for cell in row:
                            if cell.value is None:
                                continue
                            self.assertEqual(cell.alignment.horizontal, "center", f"{sheet_name}!{cell.coordinate}")
                            self.assertEqual(cell.alignment.vertical, "center", f"{sheet_name}!{cell.coordinate}")

                for sheet_name in ["Country Analysis (S)", "Country Analysis (Y)"]:
                    worksheet = workbook[sheet_name]
                    self.assertEqual(worksheet.column_dimensions["A"].width, 18, sheet_name)
                    self.assertEqual(worksheet.column_dimensions["B"].width, 18, sheet_name)
                    for column_letter in ["C", "D", "E", "F"]:
                        self.assertEqual(worksheet.column_dimensions[column_letter].width, 20, sheet_name)
                    for row_index in range(1, worksheet.max_row + 1):
                        self.assertEqual(
                            worksheet.row_dimensions[row_index].height,
                            float(SophiaTinaModule.FORMULA_DEFAULT_ROW_HEIGHT),
                            f"{sheet_name}!{row_index}",
                        )
                    for row in worksheet[f"A1:F{worksheet.max_row}"]:
                        for cell in row:
                            if cell.value is None:
                                continue
                            self.assertEqual(cell.alignment.horizontal, "center", f"{sheet_name}!{cell.coordinate}")
                            self.assertEqual(cell.alignment.vertical, "center", f"{sheet_name}!{cell.coordinate}")

                    expected_metric_fills = {
                        "Qty(pcs)": "FFF2F2F2",
                        "Qty percentage": "FFD9D9D9",
                        "Value(usd)": "FFF2F2F2",
                        "Value percentage": "FFD9D9D9",
                    }
                    for row_index in range(1, worksheet.max_row + 1):
                        row_label = worksheet.cell(row_index, 1).value
                        if row_label not in expected_metric_fills:
                            continue
                        expected_fill = expected_metric_fills[row_label]
                        for column_index in range(1, 7):
                            cell = worksheet.cell(row_index, column_index)
                            if cell.value is not None:
                                self.assertEqual(cell.alignment.horizontal, "center", f"{sheet_name}!{cell.coordinate}")
                                self.assertEqual(cell.alignment.vertical, "center", f"{sheet_name}!{cell.coordinate}")
                            self.assertEqual(cell.fill.fgColor.rgb, expected_fill, f"{sheet_name}!{cell.coordinate}")
                            if row_label == "Qty(pcs)" and column_index >= 3:
                                self.assertEqual(cell.number_format, "#,##0", f"{sheet_name}!{cell.coordinate}")
            finally:
                workbook.close()

            self.assertEqual(
                _slicer_pivot_table_names(output_path, "xl/slicerCaches/slicerCache1.xml"),
                ["PivotTable15", "PivotTable16"],
            )
            slicer_cache_xml = _zip_entry_text(output_path, "xl/slicerCaches/slicerCache1.xml")
            self.assertIn(
                '<slicerCacheDefinition xmlns="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"',
                slicer_cache_xml,
            )
            self.assertIn("<pivotTables>", slicer_cache_xml)
            self.assertNotIn("<x14:slicerCacheDefinition", slicer_cache_xml)
            self.assertEqual(_slicer_tabular_cache_ids(output_path, "xl/slicerCaches/slicerCache1.xml"), {"6"})
            self.assertIn(
                "http://schemas.microsoft.com/office/2007/relationships/slicer",
                _worksheet_relationship_types(output_path, "xl/worksheets/_rels/sheet5.xml.rels"),
            )

    def test_default_formula_workbook_keeps_y2y_native_slicer_when_result_is_empty(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            output_path = str(Path(temp_dir) / "sophia_formula_empty.xlsx")
            SophiaTinaModule().save_st_result([], output_path)

            self.assertEqual(_table_refs(output_path), ["A1:R2", "A1:R2"])
            self.assertEqual(
                _worksheet_data_validations(output_path, "xl/worksheets/sheet5.xml"),
                [],
            )
            self.assertEqual(_workbook_defined_names(output_path).get("Slicer_Factory"), "#N/A")
            self.assertEqual(
                _slicer_pivot_table_names(output_path, "xl/slicerCaches/slicerCache1.xml"),
                ["PivotTable15", "PivotTable16"],
            )
            self.assertEqual(_slicer_tabular_cache_ids(output_path, "xl/slicerCaches/slicerCache1.xml"), {"6"})
            self.assertEqual(_slicer_item_counts(output_path, "xl/slicerCaches/slicerCache1.xml"), [("1", 1)])
            self.assertIn("xl/charts/chart1.xml", _workbook_zip_entries(output_path, "xl/charts/"))
            self.assertNotIn("xl/charts/chart2.xml", _workbook_zip_entries(output_path, "xl/charts/"))

    def test_process_reports_default_path_generates_formula_workbook(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            work_dir = Path(temp_dir)
            tms_path = self._write_excel(
                work_dir,
                "tms.xlsx",
                [
                    {
                        "Factory": "FACTORY-A",
                        "PO Number": "PO-1",
                        "Working Number": "WN-1",
                        "Article Number": "ART-1",
                        "Article Description": "Formula workbook row",
                        "Customer Request Date (CRD)": "2026-01-01",
                        "PODD": "2026-02-01",
                        "Shipment Method": "Ocean",
                        "Gps Customer Number": "GPS-1",
                        "Country/Region": "CHINA",
                        "Ordered Quantity": 10,
                    }
                ],
            )
            tms_price_path = self._write_excel(
                work_dir,
                "tms-price.xlsx",
                [
                    {
                        "Working Number (M)": "WN-1",
                        "Article Number (A)": "ART-1",
                        "Season (M)": "SS26",
                        "Marketing Forecast (M)": 100,
                        "Milestone (C)": "Final",
                        "Intl. FOB (C)": 12.0,
                        "Factory Group Code (MF)": "FACTORY-A",
                    }
                ],
            )
            price_path = self._write_excel(
                work_dir,
                "price.xlsx",
                [
                    {
                        "Pack": "PACK-1",
                        "Season": "SS26",
                        "Working Number": "WN-1",
                        "Article Number": "ART-1",
                        "Factory": "FACTORY-A",
                        "Factory Price": 9.0,
                        "TMS Price": 12.0,
                    }
                ],
            )

            result = SophiaTinaModule().process_reports(
                [tms_path],
                [tms_price_path],
                [price_path],
                output_dir=str(work_dir),
            )

            self.assertTrue(result["success"], result["message"])
            output_path = result["output_path"]
            workbook = load_workbook(output_path, data_only=False, read_only=True)
            try:
                self.assertEqual(
                    workbook["Result"]["P2"].value,
                    "=Table1[[#This Row],[Factory Price(USD)]]*"
                    "Table1[[#This Row],[Quantity]]",
                )
            finally:
                workbook.close()

            self.assertEqual(_table_refs(output_path), ["A1:R2", "A1:R2"])
            names = _workbook_zip_entries(output_path, "")
            self.assertEqual(
                sorted(name for name in names if name.startswith("xl/pivotTables/")),
                [
                    "xl/pivotTables/_rels/pivotTable5.xml.rels",
                    "xl/pivotTables/_rels/pivotTable6.xml.rels",
                    "xl/pivotTables/pivotTable5.xml",
                    "xl/pivotTables/pivotTable6.xml",
                ],
            )
            self.assertTrue(_workbook_zip_entries(output_path, "xl/slicers/"))
            self.assertTrue(_workbook_zip_entries(output_path, "xl/slicerCaches/"))
            self.assertEqual(set(_workbook_defined_names(output_path)), {"Slicer_Factory"})
            self.assertTrue(_workbook_zip_entries(output_path, "xl/charts/chart1.xml"))

    def test_default_y2y_uses_native_slicer_and_pivot_chart_sources(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            output_path = str(Path(temp_dir) / "sophia_formula_charts.xlsx")
            SophiaTinaModule().save_st_result(self._formula_workbook_rows(), output_path)

            self.assertEqual(
                _worksheet_data_validations(output_path, "xl/worksheets/sheet5.xml"),
                [],
            )
            defined_names = _workbook_defined_names(output_path)
            self.assertEqual(set(defined_names), {"Slicer_Factory"})
            self.assertEqual(defined_names["Slicer_Factory"], "#N/A")

            workbook = load_workbook(output_path, read_only=False, data_only=False)
            try:
                y2y_ws = workbook["Y2Y Comparison(Qtty & Value)"]
                self.assertEqual(y2y_ws.freeze_panes, "A2")
                self.assertEqual(y2y_ws.sheet_format.defaultRowHeight, 18)
                self.assertEqual(y2y_ws.column_dimensions["C"].width, 20)
                self.assertEqual(y2y_ws.column_dimensions["I"].width, 18)
                self.assertIsNone(y2y_ws["D68"].value)
                visible_static_helper_values = [
                    y2y_ws.cell(row, column).value
                    for row in range(20, 35)
                    for column in range(9, 22)
                    if y2y_ws.cell(row, column).value not in (None, "")
                ]
                self.assertEqual(visible_static_helper_values, [])
                old_helper_values = [
                    y2y_ws.cell(row, column).value
                    for row in range(38, 54)
                    for column in range(27, 47)
                    if y2y_ws.cell(row, column).value not in (None, "")
                ]
                self.assertEqual(old_helper_values, [])
            finally:
                workbook.close()

            self.assertEqual(
                _slicer_pivot_table_names(output_path, "xl/slicerCaches/slicerCache1.xml"),
                ["PivotTable15", "PivotTable16"],
            )
            self.assertEqual(
                _pivot_location_ref(output_path, "xl/pivotTables/pivotTable5.xml"),
                "H38:P52",
            )
            self.assertEqual(_slicer_tabular_cache_ids(output_path, "xl/slicerCaches/slicerCache1.xml"), {"6"})
            self.assertEqual(_slicer_item_counts(output_path, "xl/slicerCaches/slicerCache1.xml"), [("2", 2)])
            self.assertEqual(_slicer_item_indices(output_path, "xl/slicerCaches/slicerCache1.xml"), ["0", "1"])
            self.assertEqual(
                _cache_field_shared_strings(output_path, "xl/pivotCache/pivotCacheDefinition1.xml", "Factory"),
                ["FACTORY-A", "FACTORY-B"],
            )
            for pivot_entry in ("xl/pivotTables/pivotTable5.xml", "xl/pivotTables/pivotTable6.xml"):
                percent_diff_fields = [
                    attributes
                    for attributes in _pivot_data_field_attributes(output_path, pivot_entry)
                    if attributes.get("showDataAs") == "percentDiff"
                ]
                self.assertEqual(
                    [(field.get("baseField"), field.get("baseItem")) for field in percent_diff_fields],
                    [("18", "1048828"), ("18", "1048828")],
                    pivot_entry,
                )
            self.assertEqual(_chart_type_counts(output_path, "xl/charts/chart1.xml"), {"lineChart": 0, "barChart": 1})
            self.assertEqual(_chart_type_counts(output_path, "xl/charts/chart2.xml"), {"lineChart": 1, "barChart": 0})
            self.assertEqual(
                [value_ref for _, refs in _chart_series(output_path, "xl/charts/chart1.xml") for value_ref in refs],
                [
                    "'Y2Y Comparison(Qtty & Value)'!$I$41:$I$52",
                    "'Y2Y Comparison(Qtty & Value)'!$M$41:$M$52",
                ],
            )
            self.assertEqual(
                [value_ref for _, refs in _chart_series(output_path, "xl/charts/chart2.xml") for value_ref in refs],
                [
                    "'Y2Y Comparison(Qtty & Value)'!$N$41:$N$52",
                ],
            )
            self.assertEqual(
                _chart_category_refs(output_path, "xl/charts/chart2.xml"),
                ["'Y2Y Comparison(Qtty & Value)'!$H$41:$H$52"],
            )
            chart2_xml = _zip_entry_text(output_path, "xl/charts/chart2.xml")
            self.assertNotIn("TMS Amount (USD)", chart2_xml)
            self.assertNotIn("Y2Y - Amount", chart2_xml)
            self.assertIn("../charts/chart2.xml", _relationship_targets(output_path, "xl/drawings/_rels/drawing1.xml.rels"))
            self.assertIn("/xl/charts/chart2.xml", _zip_entry_text(output_path, "[Content_Types].xml"))
            self.assertEqual(
                _drawing_anchor_markers(output_path, "xl/drawings/drawing1.xml")["Chart 2"],
                {"from": (9, 18), "to": (17, 33)},
            )
            self.assertTrue(_workbook_zip_entries(output_path, "xl/slicers/"))
            self.assertTrue(_workbook_zip_entries(output_path, "xl/slicerCaches/"))

    def test_default_y2y_single_year_keeps_native_slicer_without_qty_percent_chart(self):
        single_year_rows = [
            self._formula_result_row("SS26", "2026-03-01", "FACTORY-A", "WN-1", 21378),
            self._formula_result_row("SS26", "2026-04-01", "FACTORY-A", "WN-2", 9573),
            self._formula_result_row("SS26", "2026-08-01", "FACTORY-B", "WN-3", 2997),
            self._formula_result_row("SS26", "2026-09-01", "FACTORY-B", "WN-4", 189),
        ]

        with tempfile.TemporaryDirectory() as temp_dir:
            output_path = str(Path(temp_dir) / "sophia_formula_single_year_y2y.xlsx")
            SophiaTinaModule().save_st_result(single_year_rows, output_path)

            self.assertEqual(_chart_type_counts(output_path, "xl/charts/chart1.xml"), {"lineChart": 0, "barChart": 1})
            self.assertEqual(
                [name for name, _ in _chart_series(output_path, "xl/charts/chart1.xml")],
                ["2026 - Quantity (Y)"],
            )
            self.assertEqual(
                [value_ref for _, refs in _chart_series(output_path, "xl/charts/chart1.xml") for value_ref in refs],
                ["'Y2Y Comparison(Qtty & Value)'!$I$41:$I$52"],
            )
            self.assertEqual(
                _chart_category_refs(output_path, "xl/charts/chart1.xml"),
                ["'Y2Y Comparison(Qtty & Value)'!$H$41:$H$52"],
            )
            chart1_xml = _zip_entry_text(output_path, "xl/charts/chart1.xml")
            for forbidden_label in ("TMS Amount (USD)", "Y2Y - Amount"):
                self.assertNotIn(forbidden_label, chart1_xml)
            self.assertNotIn("../charts/chart2.xml", _relationship_targets(output_path, "xl/drawings/_rels/drawing1.xml.rels"))
            self.assertNotIn("/xl/charts/chart2.xml", _zip_entry_text(output_path, "[Content_Types].xml"))
            self.assertEqual(
                _drawing_anchor_markers(output_path, "xl/drawings/drawing1.xml"),
                {
                    "Chart 1": {"from": (9, 1), "to": (17, 16)},
                    "Factory": {"from": (6, 1), "to": (8, 7)},
                },
            )
            self.assertEqual(
                _slicer_pivot_table_names(output_path, "xl/slicerCaches/slicerCache1.xml"),
                ["PivotTable15", "PivotTable16"],
            )

            workbook = load_workbook(output_path, read_only=False, data_only=False)
            try:
                y2y_ws = workbook["Y2Y Comparison(Qtty & Value)"]
                self.assertEqual(y2y_ws.freeze_panes, "A2")
                self.assertEqual(y2y_ws.column_dimensions["I"].width, 18)
                self.assertIsNone(y2y_ws["D68"].value)
                visible_static_helper_values = [
                    y2y_ws.cell(row, column).value
                    for row in range(20, 35)
                    for column in range(9, 22)
                    if y2y_ws.cell(row, column).value not in (None, "")
                ]
                self.assertEqual(visible_static_helper_values, [])
                old_helper_values = [
                    y2y_ws.cell(row, column).value
                    for row in range(38, 54)
                    for column in range(27, 47)
                    if y2y_ws.cell(row, column).value not in (None, "")
                ]
                self.assertEqual(old_helper_values, [])
            finally:
                workbook.close()
            self.assertEqual(
                _pivot_location_ref(output_path, "xl/pivotTables/pivotTable5.xml"),
                "H38:L52",
            )

    def test_default_s2s_writes_stable_distinct_working_numbers_and_total_formulas(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            output_path = str(Path(temp_dir) / "sophia_formula_s2s.xlsx")
            SophiaTinaModule().save_st_result(
                self._formula_workbook_rows(),
                output_path,
                development_style_rows=[
                    {"Season": "SS24", "Factory": "FACTORY-A", "Development Style Count": 3},
                ],
            )

            formulas = _worksheet_formula_cells(output_path, "xl/worksheets/sheet9.xml")
            self.assertIn("C2", formulas)
            self.assertIn("SUMIFS('Development Style Qty'!$C:$C", formulas["C2"][0])
            self.assertIn("'Development Style Qty'!$A:$A,A2", formulas["C2"][0])
            self.assertIn("'Development Style Qty'!$B:$B,B2", formulas["C2"][0])
            self.assertEqual(formulas["C3"][0], 'IF(SUM(C2:C2)=0,"",SUM(C2:C2))')
            self.assertIn("SUMIFS('Development Style Qty'!$C:$C", formulas["C4"][0])
            self.assertEqual(formulas["C5"][0], 'IF(SUM(C4:C4)=0,"",SUM(C4:C4))')
            self.assertIn("SUMIFS('Development Style Qty'!$C:$C", formulas["C6"][0])
            self.assertEqual(formulas["C7"][0], 'IF(SUM(C6:C6)=0,"",SUM(C6:C6))')
            self.assertEqual(formulas["C8"][0], 'IF(SUM(C3,C5,C7)=0,"",SUM(C3,C5,C7))')
            self.assertNotIn("D2", formulas)
            self.assertIn("SUMIFS(Table1[Quantity]", formulas["E2"][0])
            self.assertEqual(float(formulas["E2"][1] or 0), 150)

            display_rows = _worksheet_display_rows(output_path, "xl/worksheets/sheet9.xml")
            self.assertIn("SUMIFS('Development Style Qty'!$C:$C", display_rows[1][2])
            self.assertEqual(display_rows[1][3], 1)

            source_formulas = _worksheet_formula_cells(output_path, "xl/worksheets/sheet15.xml")
            self.assertIn("C2", source_formulas)
            self.assertIn("SUMIFS('Development Style Qty'!$C:$C", source_formulas["C2"][0])
            self.assertNotIn("D2", source_formulas)
            source_rows = _worksheet_display_rows(output_path, "xl/worksheets/sheet15.xml")
            self.assertIn("SUMIFS('Development Style Qty'!$C:$C", source_rows[1][2])
            self.assertEqual(source_rows[1][3], 1)

            ss24_total_row = next(index + 1 for index, row in enumerate(display_rows) if row[0] == "SS24 Total")
            grand_total_row = next(index + 1 for index, row in enumerate(display_rows) if row[0] == "Grand Total")
            for column in "DE":
                self.assertIn(f"{column}{ss24_total_row}", formulas)
                self.assertIn(f"{column}{grand_total_row}", formulas)

    def _write_excel(self, directory: Path, name: str, rows: list[dict]) -> str:
        path = directory / name
        pd.DataFrame(rows).to_excel(path, index=False)
        return str(path)

    def test_development_style_qty_fallback_writes_prefilled_rows_sorted(self):
        wb = Workbook()

        self.module._write_development_style_qty(
            wb,
            [
                {"Season": "FW26", "Factory": "1L8006", "Development Style Count": 50},
                {"Season": "FW26", "Factory": "1L8012", "Development Style Count": 30},
                {"Season": "SS26", "Factory": "1L8006", "Development Style Count": 20},
            ],
            Border(),
        )

        ws = wb["Development Style Qty"]
        self.assertEqual(ws.max_row, 4)
        self.assertEqual(
            [ws.cell(1, column).value for column in range(1, 4)],
            ["Season", "Factory", "Development Style Count"],
        )
        self.assertEqual(
            [
                [ws.cell(row, column).value for column in range(1, 4)]
                for row in range(2, ws.max_row + 1)
            ],
            [
                ["SS26", "1L8006", None],
                ["FW26", "1L8006", None],
                ["FW26", "1L8012", None],
            ],
        )

    def test_s2s_development_source_rows_union_development_and_result_keys(self):
        rows = self.module._s2s_development_source_rows(
            [
                {"Season": "SS26", "Factory": "1L8006", "Working Number": "BULK-A", "Quantity": 10},
                {"Season": "SS26", "Factory": "1L8006", "Working Number": "BULK-A", "Quantity": 5},
                {"Season": "SS26", "Factory": "1L8006", "Working Number": "BULK-B", "Quantity": 2},
                {"Season": "FW26", "Factory": "1L8012", "Working Number": "BULK-C", "Quantity": 7},
            ],
            [
                {"Season": "SS26", "Factory": "1L8006", "Development Style Count": 50},
                {"Season": "SS26", "Factory": "1L9999", "Development Style Count": 20},
            ],
        )

        self.assertEqual(
            rows,
            [
                ["SS26", "1L8006", None, 2, 17],
                ["SS26", "1L9999", None, 0, 0],
                ["FW26", "1L8012", None, 1, 7],
            ],
        )

    def test_s2s_development_analysis_display_rows_adds_period_totals_and_grand_total(self):
        rows = self.module._s2s_development_analysis_display_rows(
            [
                ["FW25", "1L8012", 19, 2, 100],
                ["SS24", "1L8006", 33, 2, 27084],
                ["SS24", "1L8012", 0, 1, 100],
                ["SS25", "1L8006", 32, 4, 78584],
            ]
        )

        self.assertEqual(
            rows,
            [
                ["SS24", "1L8006", None, 2, 27084],
                ["SS24", "1L8012", None, 1, 100],
                ["SS24 Total", "", None, 3, 27184],
                ["SS25", "1L8006", None, 4, 78584],
                ["SS25 Total", "", None, 4, 78584],
                ["FW25", "1L8012", None, 2, 100],
                ["FW25 Total", "", None, 2, 100],
                ["Grand Total", "", None, 9, 105868],
            ],
        )

    def test_country_analysis_summary_blocks_are_formula_driven_plain_tables(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            work_dir = Path(temp_dir)
            tms_rows = [
                {
                    "Factory": "FACTORY-A",
                    "PO Number": "PO-CN",
                    "Working Number": "WN-CN",
                    "Article Number": "ART-CN",
                    "Article Description": "China row",
                    "Customer Request Date (CRD)": "2026-01-01",
                    "PODD": "2026-02-01",
                    "Shipment Method": "Ocean",
                    "Gps Customer Number": "GPS-CN",
                    "Country/Region": "CHINA",
                    "Ordered Quantity": 10,
                },
                {
                    "Factory": "FACTORY-A",
                    "PO Number": "PO-US",
                    "Working Number": "WN-US",
                    "Article Number": "ART-US",
                    "Article Description": "US row",
                    "Customer Request Date (CRD)": "2026-01-02",
                    "PODD": "2026-02-02",
                    "Shipment Method": "Air",
                    "Gps Customer Number": "GPS-US",
                    "Country/Region": "UNITED STATES",
                    "Ordered Quantity": 30,
                },
                {
                    "Factory": "FACTORY-A",
                    "PO Number": "PO-OTHER",
                    "Working Number": "WN-OTHER",
                    "Article Number": "ART-OTHER",
                    "Article Description": "Other row",
                    "Customer Request Date (CRD)": "2026-01-03",
                    "PODD": "2026-02-03",
                    "Shipment Method": "Rail",
                    "Gps Customer Number": "GPS-OTHER",
                    "Country/Region": "BRAZIL",
                    "Ordered Quantity": 60,
                },
                {
                    "Factory": "FACTORY-B",
                    "PO Number": "PO-B-CN",
                    "Working Number": "WN-B-CN",
                    "Article Number": "ART-B-CN",
                    "Article Description": "Factory B China row",
                    "Customer Request Date (CRD)": "2026-03-01",
                    "PODD": "2026-04-01",
                    "Shipment Method": "Ocean",
                    "Gps Customer Number": "GPS-B-CN",
                    "Country/Region": "CHINA",
                    "Ordered Quantity": 5,
                },
                {
                    "Factory": "FACTORY-B",
                    "PO Number": "PO-B-OTHER",
                    "Working Number": "WN-B-OTHER",
                    "Article Number": "ART-B-OTHER",
                    "Article Description": "Factory B other row",
                    "Customer Request Date (CRD)": "2026-03-02",
                    "PODD": "2026-04-02",
                    "Shipment Method": "Ocean",
                    "Gps Customer Number": "GPS-B-OTHER",
                    "Country/Region": "MEXICO",
                    "Ordered Quantity": 15,
                },
            ]
            tms_price_rows = [
                {
                    "Working Number (M)": "WN-CN",
                    "Article Number (A)": "ART-CN",
                    "Season (M)": "SS26",
                    "Marketing Forecast (M)": 100,
                    "Milestone (C)": "Final",
                    "Intl. FOB (C)": 20.0,
                    "Factory Group Code (MF)": "FACTORY-A",
                },
                {
                    "Working Number (M)": "WN-US",
                    "Article Number (A)": "ART-US",
                    "Season (M)": "SS26",
                    "Marketing Forecast (M)": 100,
                    "Milestone (C)": "Final",
                    "Intl. FOB (C)": 10.0,
                    "Factory Group Code (MF)": "FACTORY-A",
                },
                {
                    "Working Number (M)": "WN-OTHER",
                    "Article Number (A)": "ART-OTHER",
                    "Season (M)": "SS26",
                    "Marketing Forecast (M)": 100,
                    "Milestone (C)": "Final",
                    "Intl. FOB (C)": 5.0,
                    "Factory Group Code (MF)": "FACTORY-A",
                },
                {
                    "Working Number (M)": "WN-B-CN",
                    "Article Number (A)": "ART-B-CN",
                    "Season (M)": "SS26",
                    "Marketing Forecast (M)": 100,
                    "Milestone (C)": "Final",
                    "Intl. FOB (C)": 8.0,
                    "Factory Group Code (MF)": "FACTORY-B",
                },
                {
                    "Working Number (M)": "WN-B-OTHER",
                    "Article Number (A)": "ART-B-OTHER",
                    "Season (M)": "SS26",
                    "Marketing Forecast (M)": 100,
                    "Milestone (C)": "Final",
                    "Intl. FOB (C)": 4.0,
                    "Factory Group Code (MF)": "FACTORY-B",
                },
            ]
            price_rows = [
                {
                    "Pack": "PACK-SS26",
                    "Season": "SS26",
                    "Working Number": row["Working Number"],
                    "Article Number": row["Article Number"],
                    "Factory": row["Factory"],
                    "Factory Price": 1.0,
                    "TMS Price": 1.0,
                }
                for row in tms_rows
            ]

            tms_path = self._write_excel(work_dir, "tms.xlsx", tms_rows)
            tms_price_path = self._write_excel(work_dir, "tms-price.xlsx", tms_price_rows)
            price_path = self._write_excel(work_dir, "price.xlsx", price_rows)

            result = self.module.process_reports(
                [tms_path],
                [tms_price_path],
                [price_path],
                output_dir=str(work_dir),
            )

            self.assertTrue(result["success"], result["message"])
            wb = load_workbook(result["output_path"], data_only=False, read_only=True)
            try:
                expected_rows = [
                    ["Season SS26", "Factory", "China Order", "USA Order", "Other Order", "Total Order"],
                    ["Qty(pcs)", "FACTORY-A", 10, 30, 60, 100],
                    ["Qty percentage", "FACTORY-A", 0.1, 0.3, 0.6, None],
                    ["Value(usd)", "FACTORY-A", 200, 300, 300, 800],
                    ["Value percentage", "FACTORY-A", 0.25, 0.375, 0.375, None],
                    ["Qty(pcs)", "FACTORY-B", 5, 0, 15, 20],
                    ["Qty percentage", "FACTORY-B", 0.25, 0, 0.75, None],
                    ["Value(usd)", "FACTORY-B", 40, 0, 60, 100],
                    ["Value percentage", "FACTORY-B", 0.4, 0, 0.6, None],
                ]
                for sheet_name, first_header in (
                    ("Country Analysis (S)", "Season SS26"),
                    ("Country Analysis (Y)", "Year 2026"),
                ):
                    ws = wb[sheet_name]
                    sheet_expected_rows = [list(row) for row in expected_rows]
                    sheet_expected_rows[0][0] = first_header
                    for offset, expected_row in enumerate(sheet_expected_rows):
                        excel_row = 1 + offset
                        actual = [
                            ws.cell(row=excel_row, column=column).value
                            for column in range(1, 7)
                        ]
                        if expected_row[0] in {"Qty(pcs)", "Value(usd)"}:
                            self.assertEqual(actual[:2], expected_row[:2])
                            self.assertTrue(str(actual[2]).startswith("=SUMIFS(Result!$"))
                            self.assertEqual(actual[5], f"=SUM(C{excel_row}:E{excel_row})")
                        elif expected_row[0] in {"Qty percentage", "Value percentage"}:
                            source_row = excel_row - 1
                            self.assertEqual(actual[:2], expected_row[:2])
                            self.assertEqual(actual[2], f"=IF($F{source_row}=0,0,C{source_row}/$F{source_row})")
                            self.assertEqual(actual[5], None)
                        else:
                            self.assertEqual(actual, expected_row)

                    self.assertEqual(ws.max_column, 6)
                    self.assertEqual(ws.max_row, len(sheet_expected_rows))

                self.assertIn(
                    'Result!$B:$B,"SS26"',
                    wb["Country Analysis (S)"].cell(row=2, column=3).value,
                )
                self.assertIn(
                    'Result!$H:$H,">="&DATE(2026,1,1)',
                    wb["Country Analysis (Y)"].cell(row=2, column=3).value,
                )
            finally:
                wb.close()

            self.assertNotIn("653448", _sheet_cell_text(result["output_path"], "xl/worksheets/sheet3.xml"))
            self.assertNotIn("3067514", _sheet_cell_text(result["output_path"], "xl/worksheets/sheet4.xml"))
            self.assertNotIn(
                "pivotTable",
                "\n".join(_worksheet_relationship_types(result["output_path"], "xl/worksheets/_rels/sheet3.xml.rels")),
            )
            self.assertNotIn(
                "pivotTable",
                "\n".join(_worksheet_relationship_types(result["output_path"], "xl/worksheets/_rels/sheet4.xml.rels")),
            )
            self.assertEqual(
                {source for _, sheet_name, source in _pivot_cache_sources(result["output_path"]) if sheet_name == "Result"},
                {"A1:R6"},
            )
            self.assertEqual(set(_pivot_cache_refresh_values(result["output_path"])), {"1"})

    def test_country_analysis_blank_season_formula_matches_result_blank_cells(self):
        summary_rows = self.module._country_summary_block_rows(
            [
                {
                    "Season": "",
                    "Factory": "FACTORY-A",
                    "Country/Region": "CHINA",
                    "Quantity": 10,
                    "TMS Amount(USD)": 200,
                }
            ],
            "Season",
            1,
        )

        self.assertEqual(summary_rows[0][1][0], "Season (blank)")
        self.assertIn('Result!$B:$B,""', summary_rows[1][2][2])
        self.assertIn('Result!$B:$B,""', summary_rows[3][2][2])
        self.assertNotIn("(blank)", summary_rows[1][2][2])

    def test_default_country_analysis_blank_factory_formula_matches_empty_cells(self):
        summary_rows = SophiaTinaModule()._country_summary_block_rows(
            [
                {
                    "Season": "SS26",
                    "Factory": "",
                    "Country/Region": "CHINA",
                    "Quantity": 10,
                    "TMS Amount(USD)": 200,
                }
            ],
            "Season",
            1,
        )

        self.assertEqual(summary_rows[1][1][1], "(blank)")
        self.assertIn(
            'Table1[Factory],IF($B2="(blank)","",$B2)',
            summary_rows[1][2][2],
        )

    def test_country_analysis_inserts_blank_row_between_period_groups(self):
        season_rows = self.module._country_summary_block_rows(
            [
                {
                    "Season": "FW25",
                    "Factory": "FACTORY-A",
                    "Country/Region": "CHINA",
                    "Quantity": 10,
                    "TMS Amount(USD)": 100,
                },
                {
                    "Season": "FW26",
                    "Factory": "FACTORY-A",
                    "Country/Region": "UNITED STATES",
                    "Quantity": 20,
                    "TMS Amount(USD)": 200,
                },
            ],
            "Season",
            1,
        )
        year_rows = self.module._country_summary_block_rows(
            [
                {
                    "PODD": "2026-02-01",
                    "Factory": "FACTORY-A",
                    "Country/Region": "CHINA",
                    "Quantity": 10,
                    "TMS Amount(USD)": 100,
                },
                {
                    "PODD": "2027-02-01",
                    "Factory": "FACTORY-A",
                    "Country/Region": "UNITED STATES",
                    "Quantity": 20,
                    "TMS Amount(USD)": 200,
                },
            ],
            "Year",
            1,
        )

        for summary_rows, first_header, second_header in (
            (season_rows, "Season FW25", "Season FW26"),
            (year_rows, "Year 2026", "Year 2027"),
        ):
            self.assertEqual(summary_rows[0][0], "header")
            self.assertEqual(summary_rows[0][1][0], first_header)
            self.assertEqual(summary_rows[5], ("spacer", [None] * 6, [None] * 6))
            self.assertEqual(self.module._country_summary_style_ids("spacer"), [None] * 6)
            self.assertEqual(summary_rows[6][0], "header")
            self.assertEqual(summary_rows[6][1][0], second_header)
            self.assertEqual(summary_rows[8][2][2], "IF($F8=0,0,C8/$F8)")
            self.assertEqual(summary_rows[10][2][2], "IF($F10=0,0,C10/$F10)")

    def test_period_sort_helpers_use_standard_period_order(self):
        self.assertEqual(
            sorted(["", "FW25", "SS25", "FW24", "HOLIDAY", "SS26", "FW26", "SS24"], key=self.module._season_sort_key),
            ["SS24", "FW24", "SS25", "FW25", "SS26", "FW26", "HOLIDAY", ""],
        )

        year_month_factory_keys = [
            (2025, 5, "FACTORY-B"),
            (2024, 3, "FACTORY-C"),
            (2024, 1, "FACTORY-B"),
            (2024, 1, "FACTORY-A"),
        ]
        self.assertEqual(
            sorted(year_month_factory_keys, key=self.module._year_month_factory_sort_key),
            [
                (2024, 1, "FACTORY-A"),
                (2024, 1, "FACTORY-B"),
                (2024, 3, "FACTORY-C"),
                (2025, 5, "FACTORY-B"),
            ],
        )

        self.assertEqual(
            sorted([(2025, 5), (2024, 12), (2024, 1), (2024, 3)], key=self.module._year_month_sort_key),
            [(2024, 1), (2024, 3), (2024, 12), (2025, 5)],
        )

        ship_method_keys = [
            ("FACTORY-B", 2024, 1, "Truck"),
            ("FACTORY-A", 2025, 5, "Ocean"),
            ("FACTORY-A", 2024, 3, "Rail"),
            ("FACTORY-A", 2024, 1, "Ocean"),
        ]
        self.assertEqual(
            sorted(ship_method_keys, key=self.module._ship_method_sort_key),
            [
                ("FACTORY-A", 2024, 1, "Ocean"),
                ("FACTORY-B", 2024, 1, "Truck"),
                ("FACTORY-A", 2024, 3, "Rail"),
                ("FACTORY-A", 2025, 5, "Ocean"),
            ],
        )
        self.assertEqual(
            sorted(ship_method_keys, key=self.module._ship_method_analysis_sort_key),
            [
                ("FACTORY-A", 2024, 1, "Ocean"),
                ("FACTORY-A", 2024, 3, "Rail"),
                ("FACTORY-A", 2025, 5, "Ocean"),
                ("FACTORY-B", 2024, 1, "Truck"),
            ],
        )

    def test_summary_sheets_sort_seasons_and_years_chronologically(self):
        results = [
            {
                "Season": "FW25",
                "PODD": "2027-02-01",
                "Factory": "FACTORY-B",
                "Country/Region": "CHINA",
                "Shipment Method": "Ocean",
                "Working Number": "WN-FW25",
                "Quantity": 40,
                "_factory_amount_value": 400,
                "_tms_amount_value": 800,
            },
            {
                "Season": "SS24",
                "PODD": "2024-01-01",
                "Factory": "FACTORY-A",
                "Country/Region": "CHINA",
                "Shipment Method": "Truck",
                "Working Number": "WN-SS24-A",
                "Quantity": 5,
                "_factory_amount_value": 50,
                "_tms_amount_value": 100,
            },
            {
                "Season": "SS24",
                "PODD": "2024-01-01",
                "Factory": "FACTORY-C",
                "Country/Region": "UNITED STATES",
                "Shipment Method": "Air",
                "Working Number": "WN-SS24",
                "Quantity": 10,
                "_factory_amount_value": 100,
                "_tms_amount_value": 200,
            },
            {
                "Season": "FW24",
                "PODD": "2024-03-01",
                "Factory": "FACTORY-A",
                "Country/Region": "MEXICO",
                "Shipment Method": "Rail",
                "Working Number": "WN-FW24",
                "Quantity": 20,
                "_factory_amount_value": 200,
                "_tms_amount_value": 400,
            },
            {
                "Season": "SS25",
                "PODD": "2025-05-01",
                "Factory": "FACTORY-A",
                "Country/Region": "CHINA",
                "Shipment Method": "Express",
                "Working Number": "WN-SS25",
                "Quantity": 30,
                "_factory_amount_value": 300,
                "_tms_amount_value": 600,
            },
            {
                "Season": "FW26",
                "PODD": "2026-12-01",
                "Factory": "FACTORY-B",
                "Country/Region": "CHINA",
                "Shipment Method": "Ocean",
                "Working Number": "WN-FW26",
                "Quantity": 70,
                "_factory_amount_value": 700,
                "_tms_amount_value": 1400,
            },
            {
                "Season": "SS26",
                "PODD": "2026-01-01",
                "Factory": "FACTORY-A",
                "Country/Region": "UNITED STATES",
                "Shipment Method": "Air",
                "Working Number": "WN-SS26",
                "Quantity": 60,
                "_factory_amount_value": 600,
                "_tms_amount_value": 1200,
            },
            {
                "Season": "HOLIDAY",
                "PODD": "2026-02-01",
                "Factory": "FACTORY-A",
                "Country/Region": "MEXICO",
                "Shipment Method": "Rail",
                "Working Number": "WN-UNKNOWN",
                "Quantity": 80,
                "_factory_amount_value": 800,
                "_tms_amount_value": 1600,
            },
            {
                "Season": "",
                "PODD": "2026-07-01",
                "Factory": "FACTORY-D",
                "Country/Region": "BRAZIL",
                "Shipment Method": "Truck",
                "Working Number": "WN-BLANK",
                "Quantity": 50,
                "_factory_amount_value": 500,
                "_tms_amount_value": 1000,
            },
        ]

        expected_season_factory_pairs = [
            ("SS24", "FACTORY-A"),
            ("SS24", "FACTORY-C"),
            ("FW24", "FACTORY-A"),
            ("SS25", "FACTORY-A"),
            ("FW25", "FACTORY-B"),
            ("SS26", "FACTORY-A"),
            ("FW26", "FACTORY-B"),
            ("HOLIDAY", "FACTORY-A"),
            ("", "FACTORY-D"),
        ]
        expected_country_season_headers = [
            "Season SS24",
            "Season FW24",
            "Season SS25",
            "Season FW25",
            "Season SS26",
            "Season FW26",
            "Season HOLIDAY",
            "Season (blank)",
        ]
        expected_country_year_headers = ["Year 2024", "Year 2025", "Year 2026", "Year 2027"]
        expected_year_month_factory_rows = [
            (2024, "Jan", "FACTORY-A"),
            (2024, "Jan", "FACTORY-C"),
            (2024, "Mar", "FACTORY-A"),
            (2025, "May", "FACTORY-A"),
            (2026, "Jan", "FACTORY-A"),
            (2026, "Feb", "FACTORY-A"),
            (2026, "Jul", "FACTORY-D"),
            (2026, "Dec", "FACTORY-B"),
            (2027, "Feb", "FACTORY-B"),
        ]
        expected_year_months = [
            (2024, "Jan"),
            (2024, "Mar"),
            (2025, "May"),
            (2026, "Jan"),
            (2026, "Feb"),
            (2026, "Jul"),
            (2026, "Dec"),
            (2027, "Feb"),
        ]

        sorted_results = self.module._sorted_result_rows(results)
        self.assertEqual(
            [(row["Season"], row["Factory"], row["Working Number"]) for row in sorted_results],
            [
                ("SS24", "FACTORY-A", "WN-SS24-A"),
                ("SS24", "FACTORY-C", "WN-SS24"),
                ("FW24", "FACTORY-A", "WN-FW24"),
                ("SS25", "FACTORY-A", "WN-SS25"),
                ("FW25", "FACTORY-B", "WN-FW25"),
                ("SS26", "FACTORY-A", "WN-SS26"),
                ("FW26", "FACTORY-B", "WN-FW26"),
                ("HOLIDAY", "FACTORY-A", "WN-UNKNOWN"),
                ("", "FACTORY-D", "WN-BLANK"),
            ],
        )

        country_season_rows = self.module._country_summary_block_rows(results, "Season", 1)
        country_year_rows = self.module._country_summary_block_rows(results, "Year", 1)
        self.assertEqual(
            [row[1][0] for row in country_season_rows if row[0] == "header"],
            expected_country_season_headers,
        )
        self.assertEqual(sum(1 for row in country_season_rows if row[0] == "spacer"), 7)
        self.assertEqual(
            [row[1][0] for row in country_year_rows if row[0] == "header"],
            expected_country_year_headers,
        )

        country_source_rows = self.module._country_analysis_source_rows(results)
        self.assertEqual(
            [(row[0], row[1], row[2]) for row in country_source_rows],
            [
                ("SS24", 2024, "FACTORY-A"),
                ("SS24", 2024, "FACTORY-C"),
                ("FW24", 2024, "FACTORY-A"),
                ("SS25", 2025, "FACTORY-A"),
                ("FW25", 2027, "FACTORY-B"),
                ("SS26", 2026, "FACTORY-A"),
                ("FW26", 2026, "FACTORY-B"),
                ("HOLIDAY", 2026, "FACTORY-A"),
                ("", 2026, "FACTORY-D"),
            ],
        )

        seasonal_wb = Workbook()
        self.module._write_seasonal_summary(seasonal_wb, results, Border())
        seasonal_ws = seasonal_wb["Seasonal Summary (By Fty)"]
        self.assertEqual(
            [
                (seasonal_ws.cell(row, 1).value or "", seasonal_ws.cell(row, 2).value)
                for row in range(2, seasonal_ws.max_row + 1)
            ],
            expected_season_factory_pairs,
        )

        development_style_rows = [
            {"Season": row["Season"], "Factory": row["Factory"], "Development Style Count": 1}
            for row in results
        ]
        self.assertEqual(
            [(row[0], row[1]) for row in self.module._development_style_qty_rows(development_style_rows)],
            expected_season_factory_pairs,
        )
        s2s_source_rows = self.module._s2s_development_source_rows(results, development_style_rows)
        self.assertEqual([(row[0], row[1]) for row in s2s_source_rows], expected_season_factory_pairs)
        s2s_display_rows = self.module._s2s_development_analysis_display_rows(s2s_source_rows)
        ordered_s2s_seasons: list[str] = []
        for row in s2s_display_rows:
            season = row[0]
            if not season or season == "Grand Total" or str(season).endswith(" Total"):
                continue
            if season not in ordered_s2s_seasons:
                ordered_s2s_seasons.append(season)
        self.assertEqual(
            ordered_s2s_seasons,
            ["SS24", "FW24", "SS25", "FW25", "SS26", "FW26", "HOLIDAY", "(blank)"],
        )

        monthly_wb = Workbook()
        self.module._write_monthly_summary(monthly_wb, results, Border())
        monthly_ws = monthly_wb["Monthly Summary (By Fty)"]
        self.assertEqual(
            [
                (monthly_ws.cell(row, 1).value, monthly_ws.cell(row, 2).value, monthly_ws.cell(row, 3).value)
                for row in range(2, monthly_ws.max_row + 1)
            ],
            expected_year_month_factory_rows,
        )

        y2y_wb = Workbook()
        self.module._write_y2y_comparison(y2y_wb, results, Border())
        y2y_ws = y2y_wb["Y2Y Comparison(Qtty & Value)"]
        self.assertEqual(
            [(y2y_ws.cell(row, 1).value, y2y_ws.cell(row, 2).value) for row in range(2, y2y_ws.max_row + 1)],
            expected_year_months,
        )

        ship_source_rows = self.module._ship_method_source_rows(results)
        self.assertEqual([(row[1], row[2], row[0]) for row in ship_source_rows], expected_year_month_factory_rows)
        ship_analysis_rows = self.module._ship_method_analysis_rows(results)
        ship_detail_values = [row["values"] for row in ship_analysis_rows if row["values"][3] is not None]
        self.assertEqual(
            [(row[0], row[1], row[2]) for row in ship_detail_values],
            [
                ("FACTORY-A", 2024, "Jan"),
                ("FACTORY-A", 2024, "Mar"),
                ("FACTORY-A", 2025, "May"),
                ("FACTORY-A", 2026, "Jan"),
                ("FACTORY-A", 2026, "Feb"),
                ("FACTORY-B", 2026, "Dec"),
                ("FACTORY-B", 2027, "Feb"),
                ("FACTORY-C", 2024, "Jan"),
                ("FACTORY-D", 2026, "Jul"),
            ],
        )

    def test_result_sorting_and_y2y_chart_use_month_axis_with_dynamic_years(self):
        def result_row(
            season: str,
            podd: str,
            factory: str,
            working_number: str,
            article_number: str,
            quantity: int,
        ) -> dict:
            return {
                "Pack": "",
                "Season": season,
                "Factory": factory,
                "Working Number": working_number,
                "Article Number": article_number,
                "Article Name": article_number,
                "CRD": podd,
                "PODD": podd,
                "Gps Customer Number": "GPS",
                "Country/Region": "CHINA",
                "Shipment Method": "Ocean",
                "Marketing Forecast(M)": quantity,
                "Quantity": quantity,
                "Factory Price(USD)": 1.0,
                "_factory_amount_value": float(quantity),
                "TMS Price(USD)": 2.0,
                "_tms_amount_value": float(quantity * 2),
            }

        results = [
            result_row("FW25", "2025-08-01", "1L8006", "WN-FW25", "ART-4", 400),
            result_row("", "2026-09-01", "1L8012", "WN-BLANK", "ART-5", 500),
            result_row("SS24", "2024-04-01", "1L8006", "WN-SS24", "ART-1", 100),
            result_row("FW24", "2024-10-01", "1L8012", "WN-FW24", "ART-2", 200),
            result_row("SS25", "2025-05-01", "1L8006", "WN-SS25", "ART-3", 300),
        ]

        with tempfile.TemporaryDirectory() as temp_dir:
            output_path = str(Path(temp_dir) / "sophia.xlsx")
            self.module.save_st_result(results, output_path, diagnostics=[], development_style_rows=[])

            wb = load_workbook(output_path, data_only=False, read_only=True)
            try:
                result_ws = wb["Result"]
                headers = [cell.value for cell in result_ws[1]]
                season_col = headers.index("Season") + 1
                working_col = headers.index("Working Number") + 1
                self.assertEqual(
                    [
                        (
                            result_ws.cell(row_index, season_col).value or "",
                            result_ws.cell(row_index, working_col).value,
                        )
                        for row_index in range(2, result_ws.max_row + 1)
                    ],
                    [
                        ("SS24", "WN-SS24"),
                        ("FW24", "WN-FW24"),
                        ("SS25", "WN-SS25"),
                        ("FW25", "WN-FW25"),
                        ("", "WN-BLANK"),
                    ],
                )
            finally:
                wb.close()

            self.assertEqual(
                _pivot_location_ref(output_path, "xl/pivotTables/pivotTable5.xml"),
                "H38:T52",
            )
            self.assertEqual(
                _pivot_data_field_names(output_path, "xl/pivotTables/pivotTable5.xml"),
                ["Quantity (Y)", "Y2Y - Qty", "TMS Amount (USD)", "Y2Y - Amount"],
            )
            self.assertEqual(
                [name for name, _ in _chart_series(output_path, "xl/charts/chart1.xml")],
                [
                    "2024 - Quantity (Y)",
                    "2025 - Quantity (Y)",
                    "2026 - Quantity (Y)",
                ],
            )
            self.assertEqual(
                [name for name, _ in _chart_series_by_type(output_path, "xl/charts/chart1.xml", "barChart")],
                [
                    "2024 - Quantity (Y)",
                    "2025 - Quantity (Y)",
                    "2026 - Quantity (Y)",
                ],
            )
            chart1_value_refs = [
                value_ref
                for _, value_refs in _chart_series(output_path, "xl/charts/chart1.xml")
                for value_ref in value_refs
            ]
            self.assertEqual(
                chart1_value_refs,
                [
                    "'Y2Y Comparison(Qtty & Value)'!$I$41:$I$52",
                    "'Y2Y Comparison(Qtty & Value)'!$M$41:$M$52",
                    "'Y2Y Comparison(Qtty & Value)'!$Q$41:$Q$52",
                ],
            )
            self.assertEqual(
                _chart_category_refs(output_path, "xl/charts/chart1.xml"),
                ["'Y2Y Comparison(Qtty & Value)'!$H$41:$H$52"] * 3,
            )
            self.assertEqual(
                [name for name, _ in _chart_series(output_path, "xl/charts/chart2.xml")],
                [
                    "2025 - Y2Y - Qty",
                    "2026 - Y2Y - Qty",
                ],
            )
            self.assertEqual(
                [name for name, _ in _chart_series_by_type(output_path, "xl/charts/chart2.xml", "lineChart")],
                [
                    "2025 - Y2Y - Qty",
                    "2026 - Y2Y - Qty",
                ],
            )
            chart2_value_refs = [
                value_ref
                for _, value_refs in _chart_series(output_path, "xl/charts/chart2.xml")
                for value_ref in value_refs
            ]
            self.assertEqual(
                chart2_value_refs,
                [
                    "'Y2Y Comparison(Qtty & Value)'!$N$41:$N$52",
                    "'Y2Y Comparison(Qtty & Value)'!$R$41:$R$52",
                ],
            )
            self.assertEqual(
                _chart_category_refs(output_path, "xl/charts/chart2.xml"),
                ["'Y2Y Comparison(Qtty & Value)'!$H$41:$H$52"] * 2,
            )
            chart1_xml = _zip_entry_text(output_path, "xl/charts/chart1.xml")
            chart2_xml = _zip_entry_text(output_path, "xl/charts/chart2.xml")
            self.assertNotIn("TMS Amount (USD)", chart1_xml)
            self.assertNotIn("Y2Y - Amount", chart1_xml)
            self.assertNotIn("TMS Amount (USD)", chart2_xml)
            self.assertNotIn("Y2Y - Amount", chart2_xml)
            self.assertEqual(chart1_xml.count("<c:strCache"), 3)
            self.assertEqual(chart1_xml.count("<c:numCache"), 3)
            self.assertEqual(chart2_xml.count("<c:strCache"), 2)
            self.assertEqual(chart2_xml.count("<c:numCache"), 2)
            self.assertEqual(_chart_cache_point_counts(output_path, "xl/charts/chart1.xml", "strCache"), [12, 12, 12])
            self.assertEqual(_chart_cache_point_counts(output_path, "xl/charts/chart1.xml", "numCache"), [12, 12, 12])
            self.assertEqual(_chart_cache_point_counts(output_path, "xl/charts/chart2.xml", "strCache"), [12, 12])
            self.assertEqual(_chart_cache_point_counts(output_path, "xl/charts/chart2.xml", "numCache"), [12, 12])
            self.assertEqual(
                _chart_cache_values(output_path, "xl/charts/chart1.xml", "strCache")[0],
                [f"{month}\u6708" for month in range(1, 13)],
            )
            self.assertEqual(_chart_type_counts(output_path, "xl/charts/chart1.xml"), {"lineChart": 0, "barChart": 1})
            self.assertEqual(_chart_type_counts(output_path, "xl/charts/chart2.xml"), {"lineChart": 1, "barChart": 0})
            self.assertNotIn("100003", _chart_axis_ids(output_path, "xl/charts/chart2.xml"))

    def test_result_pivots_drop_stale_item_indexes_and_keep_group_cache_items(self):
        def result_row(
            season: str,
            podd: str,
            factory: str,
            working_number: str,
            article_number: str,
            quantity: int,
        ) -> dict[str, object]:
            return {
                "Pack": "",
                "Season": season,
                "Factory": factory,
                "Working Number": working_number,
                "Article Number": article_number,
                "Article Name": article_number,
                "CRD": podd,
                "PODD": podd,
                "Gps Customer Number": "GPS",
                "Country/Region": "CHINA",
                "Shipment Method": "Ocean",
                "Marketing Forecast(M)": quantity,
                "Quantity": quantity,
                "Factory Price(USD)": 1.0,
                "_factory_amount_value": float(quantity),
                "TMS Price(USD)": 2.0,
                "_tms_amount_value": float(quantity * 2),
            }

        results = [
            result_row("SS24", "2024-03-01", "1L8006", "WN-SS24", "ART-1", 100),
            result_row("FW24", "2024-10-01", "1L8012", "WN-FW24", "ART-2", 200),
            result_row("SS25", "2025-03-01", "1L8006", "WN-SS25", "ART-3", 300),
            result_row("FW25", "2025-10-01", "1L8012", "WN-FW25", "ART-4", 400),
        ]

        with tempfile.TemporaryDirectory() as temp_dir:
            output_path = str(Path(temp_dir) / "sophia.xlsx")
            self.module.save_st_result(results, output_path, diagnostics=[], development_style_rows=[])

            for pivot_entry in [
                "xl/pivotTables/pivotTable1.xml",
                "xl/pivotTables/pivotTable2.xml",
                "xl/pivotTables/pivotTable6.xml",
                "xl/pivotTables/pivotTable7.xml",
            ]:
                self.assertEqual(_pivot_indexed_item_fields(output_path, pivot_entry), [], pivot_entry)

            self.assertEqual(
                _cache_field_child_names(output_path, "xl/pivotCache/pivotCacheDefinition1.xml", "PODD"),
                ["sharedItems", "fieldGroup"],
            )
            self.assertEqual(
                _cache_field_child_names(output_path, "xl/pivotCache/pivotCacheDefinition2.xml", "Country/Region"),
                ["sharedItems", "fieldGroup"],
            )
            self.assertEqual(
                _cache_field_child_names(output_path, "xl/pivotCache/pivotCacheDefinition4.xml", "PODD"),
                ["sharedItems", "fieldGroup"],
            )
            self.assertEqual(
                _pivot_cache_extension_ids_for_entry(output_path, "xl/pivotCache/pivotCacheDefinition1.xml"),
                {"6"},
            )
            self.assertTrue(_workbook_zip_entries(output_path, "xl/slicers/"))
            self.assertTrue(_workbook_zip_entries(output_path, "xl/slicerCaches/"))
            self.assertEqual(
                _slicer_pivot_table_names(output_path, "xl/slicerCaches/slicerCache1.xml"),
                ["PivotTable15", "PivotTable16"],
            )
            self.assertEqual(
                _cache_field_shared_strings(output_path, "xl/pivotCache/pivotCacheDefinition1.xml", "Factory"),
                ["1L8006", "1L8012"],
            )
            self.assertEqual(
                _cache_field_shared_strings(output_path, "xl/pivotCache/pivotCacheDefinition4.xml", "Factory"),
                ["1L8006", "1L8012"],
            )

    def test_factory_price_falls_back_to_working_and_factory_when_result_season_is_blank(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            work_dir = Path(temp_dir)
            tms_path = self._write_excel(
                work_dir,
                "tms.xlsx",
                [
                    {
                        "Factory": "FACTORY-A",
                        "PO Number": "PO-FALLBACK",
                        "Working Number": "WN-FALLBACK",
                        "Article Number": "ART-MISSING",
                        "Article Description": "Fallback price row",
                        "Customer Request Date (CRD)": "2026-01-01",
                        "PODD": "2026-02-01",
                        "Shipment Method": "Ocean",
                        "Gps Customer Number": "GPS-1",
                        "Country/Region": "CHINA",
                        "Ordered Quantity": 10,
                    },
                    {
                        "Factory": "FACTORY-B",
                        "PO Number": "PO-CONFLICT",
                        "Working Number": "WN-CONFLICT",
                        "Article Number": "ART-CONFLICT",
                        "Article Description": "Fallback conflict row",
                        "Customer Request Date (CRD)": "2026-01-02",
                        "PODD": "2026-02-02",
                        "Shipment Method": "Air",
                        "Gps Customer Number": "GPS-2",
                        "Country/Region": "UNITED STATES",
                        "Ordered Quantity": 5,
                    },
                    {
                        "Factory": "FACTORY-C",
                        "PO Number": "PO-NO-PACK",
                        "Working Number": "WN-NO-PACK",
                        "Article Number": "ART-NO-PACK",
                        "Article Description": "No pack source row",
                        "Customer Request Date (CRD)": "2026-01-03",
                        "PODD": "2026-02-03",
                        "Shipment Method": "Rail",
                        "Gps Customer Number": "GPS-3",
                        "Country/Region": "BRAZIL",
                        "Ordered Quantity": 8,
                    },
                ],
            )
            tms_price_path = self._write_excel(
                work_dir,
                "tms-price.xlsx",
                [
                    {
                        "Working Number (M)": "WN-UNRELATED",
                        "Article Number (A)": "ART-UNRELATED",
                        "Season (M)": "SS26",
                        "Marketing Forecast (M)": 100,
                        "Milestone (C)": "Final",
                        "Intl. FOB (C)": 20.0,
                        "Factory Group Code (MF)": "FACTORY-Z",
                    },
                ],
            )
            price_path = self._write_excel(
                work_dir,
                "price.xlsx",
                [
                    {
                        "Pack": "PACK-FALLBACK",
                        "Season": "SS26",
                        "Working Number": "WN-FALLBACK",
                        "Article Number": "ART-PRICE-A",
                        "Factory": "FACTORY-A",
                        "Factory Price": 9.0,
                        "TMS Price": 19.0,
                    },
                    {
                        "Pack": "PACK-CONFLICT-A",
                        "Season": "SS26",
                        "Working Number": "WN-CONFLICT",
                        "Article Number": "ART-PRICE-B1",
                        "Factory": "FACTORY-B",
                        "Factory Price": 5.0,
                        "TMS Price": 15.0,
                    },
                    {
                        "Pack": "PACK-CONFLICT-B",
                        "Season": "FW26",
                        "Working Number": "WN-CONFLICT",
                        "Article Number": "ART-PRICE-B2",
                        "Factory": "FACTORY-B",
                        "Factory Price": 7.0,
                        "TMS Price": 17.0,
                    },
                ],
            )

            result = self.module.process_reports(
                [tms_path],
                [tms_price_path],
                [price_path],
                output_dir=str(work_dir),
            )

            self.assertTrue(result["success"], result["message"])
            wb = load_workbook(result["output_path"], data_only=False, read_only=True)
            try:
                result_ws = wb["Result"]
                headers = [cell.value for cell in result_ws[1]]
                column_by_name = {name: index + 1 for index, name in enumerate(headers)}
                rows_by_working = {
                    result_ws.cell(row=row_index, column=column_by_name["Working Number"]).value: row_index
                    for row_index in range(2, result_ws.max_row + 1)
                }

                fallback_row = rows_by_working["WN-FALLBACK"]
                self.assertEqual(
                    result_ws.cell(fallback_row, column=column_by_name["Season"]).value,
                    "SS26",
                )
                self.assertEqual(
                    result_ws.cell(fallback_row, column=column_by_name["Pack"]).value,
                    "PACK-FALLBACK",
                )
                self.assertEqual(
                    result_ws.cell(fallback_row, column=column_by_name["Factory Price(USD)"]).value,
                    9.0,
                )
                self.assertEqual(
                    result_ws.cell(fallback_row, column=column_by_name["TMS Price(USD)"]).value,
                    19.0,
                )
                factory_price_format = result_ws.cell(
                    fallback_row,
                    column=column_by_name["Factory Price(USD)"],
                ).number_format
                self.assertEqual(
                    factory_price_format,
                    result_ws.cell(fallback_row, column=column_by_name["TMS Price(USD)"]).number_format,
                )
                self.assertIn("$", factory_price_format)

                conflict_row = rows_by_working["WN-CONFLICT"]
                self.assertEqual(
                    result_ws.cell(conflict_row, column=column_by_name["Factory Price(USD)"]).value,
                    5.0,
                )
                self.assertEqual(
                    result_ws.cell(conflict_row, column=column_by_name["Season"]).value,
                    None,
                )
                self.assertEqual(
                    result_ws.cell(conflict_row, column=column_by_name["Pack"]).value,
                    "PACK-CONFLICT-A",
                )
                self.assertEqual(
                    result_ws.cell(conflict_row, column=column_by_name["Factory Price(USD)"]).fill.fgColor.rgb,
                    "FFFFF2CC",
                )
                self.assertEqual(
                    result_ws.cell(conflict_row, column=column_by_name["Factory Price(USD)"]).number_format,
                    factory_price_format,
                )

                no_pack_row = rows_by_working["WN-NO-PACK"]
                self.assertEqual(
                    result_ws.cell(no_pack_row, column=column_by_name["Pack"]).value,
                    None,
                )
                self.assertEqual(
                    result_ws.cell(no_pack_row, column=column_by_name["Season"]).value,
                    None,
                )
                self.assertEqual(
                    result_ws.cell(no_pack_row, column=column_by_name["Factory Price(USD)"]).value,
                    None,
                )

                diagnostics = wb["Diagnostics"]
                diagnostics_text = "\n".join(
                    str(diagnostics.cell(row=row, column=2).value)
                    for row in range(2, diagnostics.max_row + 1)
                )
                self.assertIn("FACTORY_PRICE_CONFLICT", diagnostics_text)
                self.assertIn("SEASON_FACTORY_PRICE_FALLBACK", diagnostics_text)
                self.assertIn("PACK_MISSING", diagnostics_text)
            finally:
                wb.close()

    def test_factory_price_reads_first_complete_sheet_with_detected_header(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            work_dir = Path(temp_dir)
            tms_path = self._write_excel(
                work_dir,
                "tms.xlsx",
                [
                    {
                        "Factory": "FACTORY-A",
                        "PO Number": "PO-SCAN",
                        "Working Number": "WN-SCAN",
                        "Article Number": "ART-SCAN",
                        "Article Description": "Scanned factory price row",
                        "Customer Request Date (CRD)": "2026-01-01",
                        "PODD": "2026-02-01",
                        "Shipment Method": "Ocean",
                        "Gps Customer Number": "GPS-SCAN",
                        "Country/Region": "CHINA",
                        "Ordered Quantity": 10,
                    },
                ],
            )
            tms_price_path = self._write_excel(
                work_dir,
                "tms-price.xlsx",
                [
                    {
                        "Working Number (M)": "WN-SCAN",
                        "Article Number (A)": "ART-SCAN",
                        "Season (M)": "SS26",
                        "Marketing Forecast (M)": 100,
                        "Milestone (C)": "Final",
                        "Intl. FOB (C)": 20.0,
                        "Factory Group Code (MF)": "FACTORY-A",
                    },
                ],
            )
            price_path = work_dir / "factory-price.xlsx"
            price_wb = Workbook()
            incomplete_ws = price_wb.active
            incomplete_ws.title = "Summary"
            incomplete_ws.append([])
            incomplete_ws.append([])
            incomplete_ws.append(["Pack", "Season", "Working Number", "Factory", "Factory Price", "TMS Price"])
            incomplete_ws.append(["PACK-IGNORED", "SS26", "WN-SCAN", "FACTORY-A", 1.0, 2.0])
            valid_ws = price_wb.create_sheet("Factory Price")
            valid_ws.append(["Pack", "Season", "Working Number", "Article Number", "Factory", "Factory Price", "TMS Price"])
            valid_ws.append(["PACK-SCAN", "SS26", "WN-SCAN", "ART-SCAN", "FACTORY-A", 9.0, 19.0])
            price_wb.save(price_path)
            price_wb.close()

            result = self.module.process_reports(
                [tms_path],
                [tms_price_path],
                [str(price_path)],
                output_dir=str(work_dir),
            )

            self.assertTrue(result["success"], result["message"])
            wb = load_workbook(result["output_path"], data_only=False, read_only=True)
            try:
                result_ws = wb["Result"]
                headers = [cell.value for cell in result_ws[1]]
                column_by_name = {name: index + 1 for index, name in enumerate(headers)}
                self.assertEqual(
                    result_ws.cell(row=2, column=column_by_name["Pack"]).value,
                    "PACK-SCAN",
                )
                self.assertEqual(
                    result_ws.cell(row=2, column=column_by_name["Factory Price(USD)"]).value,
                    9.0,
                )
            finally:
                wb.close()

    def test_tms_price_uses_milestone_priority_order_instead_of_source_row_order(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            work_dir = Path(temp_dir)
            tms_path = self._write_excel(
                work_dir,
                "tms.xlsx",
                [
                    {
                        "Factory": "FACTORY-A",
                        "Working Number": "WN-FINAL",
                        "Article Number": "ART-F",
                        "Article Description": "Final article",
                        "Customer Request Date (CRD)": "2026-06-01",
                        "PODD": "2026-07-01",
                        "Gps Customer Number": "GPS-1",
                        "Country/Region": "US",
                        "Ordered Quantity": 2,
                    },
                    {
                        "Factory": "FACTORY-B",
                        "Working Number": "WN-P2",
                        "Article Number": "ART-P2",
                        "Article Description": "P2 article",
                        "Customer Request Date (CRD)": "2026-06-02",
                        "PODD": "2026-07-02",
                        "Gps Customer Number": "GPS-2",
                        "Country/Region": "CN",
                        "Ordered Quantity": 3,
                    },
                    {
                        "Factory": "FACTORY-C",
                        "Working Number": "WN-P1",
                        "Article Number": "ART-P1",
                        "Article Description": "P1 article",
                        "Customer Request Date (CRD)": "2026-06-03",
                        "PODD": "2026-07-03",
                        "Gps Customer Number": "GPS-3",
                        "Country/Region": "BR",
                        "Ordered Quantity": 4,
                    },
                    {
                        "Factory": "FACTORY-D",
                        "Working Number": "WN-PREC",
                        "Article Number": "ART-PREC",
                        "Article Description": "PREC article",
                        "Customer Request Date (CRD)": "2026-06-04",
                        "PODD": "2026-07-04",
                        "Gps Customer Number": "GPS-4",
                        "Country/Region": "ZA",
                        "Ordered Quantity": 5,
                    },
                ],
            )
            article_path = self._write_excel(
                work_dir,
                "article.xlsx",
                [
                    {
                        "Working Number (M)": "WN-FINAL",
                        "Article Number (A)": "ART-F",
                        "Season (M)": "SS26",
                        "Marketing Forecast (M)": 100,
                        "Milestone (C)": "P2",
                        "Intl. FOB (C)": 9.99,
                    },
                    {
                        "Working Number (M)": "WN-FINAL",
                        "Article Number (A)": "ART-F",
                        "Season (M)": "SS26",
                        "Marketing Forecast (M)": 100,
                        "Milestone (C)": "P1",
                        "Intl. FOB (C)": 7.5,
                    },
                    {
                        "Working Number (M)": "WN-FINAL",
                        "Article Number (A)": "ART-F",
                        "Season (M)": "SS26",
                        "Marketing Forecast (M)": 100,
                        "Milestone (C)": "Final",
                        "Intl. FOB (C)": 15.25,
                    },
                    {
                        "Working Number (M)": "WN-P2",
                        "Article Number (A)": "ART-P2",
                        "Season (M)": "SS26",
                        "Marketing Forecast (M)": 200,
                        "Milestone (C)": "P1",
                        "Intl. FOB (C)": 8.75,
                    },
                    {
                        "Working Number (M)": "WN-P2",
                        "Article Number (A)": "ART-P2",
                        "Season (M)": "SS26",
                        "Marketing Forecast (M)": 200,
                        "Milestone (C)": "PREC",
                        "Intl. FOB (C)": 3.0,
                    },
                    {
                        "Working Number (M)": "WN-P2",
                        "Article Number (A)": "ART-P2",
                        "Season (M)": "SS26",
                        "Marketing Forecast (M)": 200,
                        "Milestone (C)": "P2",
                        "Intl. FOB (C)": 12.5,
                    },
                    {
                        "Working Number (M)": "WN-P1",
                        "Article Number (A)": "ART-P1",
                        "Season (M)": "SS26",
                        "Marketing Forecast (M)": 300,
                        "Milestone (C)": "PREC",
                        "Intl. FOB (C)": 4.5,
                    },
                    {
                        "Working Number (M)": "WN-P1",
                        "Article Number (A)": "ART-P1",
                        "Season (M)": "SS26",
                        "Marketing Forecast (M)": 300,
                        "Milestone (C)": "P1",
                        "Intl. FOB (C)": 13.0,
                    },
                    {
                        "Working Number (M)": "WN-PREC",
                        "Article Number (A)": "ART-PREC",
                        "Season (M)": "SS26",
                        "Marketing Forecast (M)": 400,
                        "Milestone (C)": "PREC",
                        "Intl. FOB (C)": 6.75,
                    },
                ],
            )
            price_path = self._write_excel(
                work_dir,
                "price.xlsx",
                [
                    {
                        "Pack": "PACK-SS26",
                        "Season": "SS26",
                        "Working Number": "WN-FINAL",
                        "Article Number": "ART-F",
                        "Factory": "FACTORY-A",
                        "Factory Price": 11.0,
                        "TMS Price": 14.0,
                    },
                    {
                        "Pack": "PACK-SS26",
                        "Season": "SS26",
                        "Working Number": "WN-P2",
                        "Article Number": "ART-P2",
                        "Factory": "FACTORY-B",
                        "Factory Price": 7.0,
                        "TMS Price": 11.0,
                    },
                    {
                        "Pack": "PACK-SS26",
                        "Season": "SS26",
                        "Working Number": "WN-P1",
                        "Article Number": "ART-P1",
                        "Factory": "FACTORY-C",
                        "Factory Price": 8.0,
                        "TMS Price": 12.0,
                    },
                    {
                        "Pack": "PACK-SS26",
                        "Season": "SS26",
                        "Working Number": "WN-PREC",
                        "Article Number": "ART-PREC",
                        "Factory": "FACTORY-D",
                        "Factory Price": 9.0,
                        "TMS Price": 10.0,
                    },
                ],
            )

            result = self.module.process_reports(
                [tms_path],
                [article_path],
                [price_path],
                output_dir=str(work_dir),
            )

            self.assertTrue(result["success"], result["message"])
            wb = load_workbook(result["output_path"], data_only=False, read_only=True)
            ws = wb["Result"]
            try:
                headers = [cell.value for cell in ws[1]]
                column_by_name = {name: index + 1 for index, name in enumerate(headers)}
                self.assertEqual(headers, self.module.RESULT_HEADERS)
                rows_by_working = {
                    ws.cell(row=row_index, column=column_by_name["Working Number"]).value: row_index
                    for row_index in range(2, ws.max_row + 1)
                }

                final_row = rows_by_working["WN-FINAL"]
                self.assertEqual(
                    ws.cell(final_row, column=column_by_name["TMS Price(USD)"]).value,
                    15.25,
                )
                self.assertEqual(
                    ws.cell(final_row, column=column_by_name["TMS Amount(USD)"]).value,
                    "=Q2*N2",
                )
                self.assertEqual(ws.cell(final_row, column=column_by_name["Pack"]).value, "PACK-SS26")

                p2_row = rows_by_working["WN-P2"]
                self.assertEqual(
                    ws.cell(p2_row, column=column_by_name["TMS Price(USD)"]).value,
                    12.5,
                )
                self.assertEqual(
                    ws.cell(p2_row, column=column_by_name["TMS Amount(USD)"]).value,
                    "=Q3*N3",
                )

                p1_row = rows_by_working["WN-P1"]
                self.assertEqual(
                    ws.cell(p1_row, column=column_by_name["TMS Price(USD)"]).value,
                    13.0,
                )
                self.assertEqual(
                    ws.cell(p1_row, column=column_by_name["TMS Amount(USD)"]).value,
                    "=Q4*N4",
                )

                prec_row = rows_by_working["WN-PREC"]
                self.assertEqual(
                    ws.cell(prec_row, column=column_by_name["TMS Price(USD)"]).value,
                    6.75,
                )
                self.assertEqual(
                    ws.cell(prec_row, column=column_by_name["TMS Amount(USD)"]).value,
                    "=Q5*N5",
                )
            finally:
                wb.close()

    def test_ship_method_analysis_percentages_are_formula_driven_and_filter_stable(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            work_dir = Path(temp_dir)
            tms_path = self._write_excel(
                work_dir,
                "tms.xlsx",
                [
                    {
                        "Factory": "FACTORY-A",
                        "PO Number": "PO-AIR",
                        "Working Number": "WN-AIR",
                        "Article Number": "ART-AIR",
                        "Article Description": "Air article",
                        "Customer Request Date (CRD)": "2026-01-01",
                        "PODD": "2026-03-05",
                        "Shipment Method": "Air",
                        "Freight Pay Method": "Collect",
                        "Gps Customer Number": "GPS-AIR",
                        "Country/Region": "CHINA",
                        "Ordered Quantity": 10,
                    },
                    {
                        "Factory": "FACTORY-A",
                        "PO Number": "PO-OCEAN-MAR",
                        "Working Number": "WN-OCEAN-MAR",
                        "Article Number": "ART-OCEAN-MAR",
                        "Article Description": "Ocean March article",
                        "Customer Request Date (CRD)": "2026-01-02",
                        "PODD": "2026-03-10",
                        "Shipment Method": "Ocean",
                        "Freight Pay Method": "Prepaid",
                        "Gps Customer Number": "GPS-OCEAN-MAR",
                        "Country/Region": "UNITED STATES",
                        "Ordered Quantity": 30,
                    },
                    {
                        "Factory": "FACTORY-A",
                        "PO Number": "PO-OCEAN-APR",
                        "Working Number": "WN-OCEAN-APR",
                        "Article Number": "ART-OCEAN-APR",
                        "Article Description": "Ocean April article",
                        "Customer Request Date (CRD)": "2026-01-03",
                        "PODD": "2026-04-01",
                        "Shipment Method": "Ocean",
                        "Freight Pay Method": "Prepaid",
                        "Gps Customer Number": "GPS-OCEAN-APR",
                        "Country/Region": "BRAZIL",
                        "Ordered Quantity": 60,
                    },
                    {
                        "Factory": "FACTORY-A",
                        "PO Number": "PO-OCEAN-2027",
                        "Working Number": "WN-OCEAN-2027",
                        "Article Number": "ART-OCEAN-2027",
                        "Article Description": "Ocean 2027 article",
                        "Customer Request Date (CRD)": "2026-01-04",
                        "PODD": "2027-01-10",
                        "Shipment Method": "Ocean",
                        "Freight Pay Method": "Collect",
                        "Gps Customer Number": "GPS-OCEAN-2027",
                        "Country/Region": "BRAZIL",
                        "Ordered Quantity": 5,
                    },
                    {
                        "Factory": "FACTORY-B",
                        "PO Number": "PO-TRUCK-B",
                        "Working Number": "WN-TRUCK-B",
                        "Article Number": "ART-TRUCK-B",
                        "Article Description": "Truck factory B article",
                        "Customer Request Date (CRD)": "2026-01-05",
                        "PODD": "2026-02-15",
                        "Shipment Method": "Truck",
                        "Freight Pay Method": "Collect",
                        "Gps Customer Number": "GPS-TRUCK-B",
                        "Country/Region": "UNITED STATES",
                        "Ordered Quantity": 20,
                    },
                ],
            )
            tms_price_path = self._write_excel(
                work_dir,
                "tms-price.xlsx",
                [
                    {
                        "Working Number (M)": "WN-AIR",
                        "Article Number (A)": "ART-AIR",
                        "Season (M)": "SS26",
                        "Marketing Forecast (M)": 100,
                        "Milestone (C)": "Final",
                        "Intl. FOB (C)": 4.0,
                        "Factory Group Code (MF)": "FACTORY-A",
                    },
                    {
                        "Working Number (M)": "WN-OCEAN-MAR",
                        "Article Number (A)": "ART-OCEAN-MAR",
                        "Season (M)": "SS26",
                        "Marketing Forecast (M)": 200,
                        "Milestone (C)": "Final",
                        "Intl. FOB (C)": 2.0,
                        "Factory Group Code (MF)": "FACTORY-A",
                    },
                    {
                        "Working Number (M)": "WN-OCEAN-APR",
                        "Article Number (A)": "ART-OCEAN-APR",
                        "Season (M)": "SS26",
                        "Marketing Forecast (M)": 300,
                        "Milestone (C)": "Final",
                        "Intl. FOB (C)": 1.0,
                        "Factory Group Code (MF)": "FACTORY-A",
                    },
                    {
                        "Working Number (M)": "WN-OCEAN-2027",
                        "Article Number (A)": "ART-OCEAN-2027",
                        "Season (M)": "SS27",
                        "Marketing Forecast (M)": 300,
                        "Milestone (C)": "Final",
                        "Intl. FOB (C)": 3.0,
                        "Factory Group Code (MF)": "FACTORY-A",
                    },
                    {
                        "Working Number (M)": "WN-TRUCK-B",
                        "Article Number (A)": "ART-TRUCK-B",
                        "Season (M)": "SS26",
                        "Marketing Forecast (M)": 300,
                        "Milestone (C)": "Final",
                        "Intl. FOB (C)": 5.0,
                        "Factory Group Code (MF)": "FACTORY-B",
                    },
                ],
            )
            price_path = self._write_excel(
                work_dir,
                "price.xlsx",
                [
                    {
                        "Pack": "PACK-SS26",
                        "Season": "SS26",
                        "Working Number": "WN-AIR",
                        "Article Number": "ART-AIR",
                        "Factory": "FACTORY-A",
                        "Factory Price": 4.0,
                        "TMS Price": 4.0,
                    },
                    {
                        "Pack": "PACK-SS26",
                        "Season": "SS26",
                        "Working Number": "WN-OCEAN-MAR",
                        "Article Number": "ART-OCEAN-MAR",
                        "Factory": "FACTORY-A",
                        "Factory Price": 2.0,
                        "TMS Price": 2.0,
                    },
                    {
                        "Pack": "PACK-SS26",
                        "Season": "SS26",
                        "Working Number": "WN-OCEAN-APR",
                        "Article Number": "ART-OCEAN-APR",
                        "Factory": "FACTORY-A",
                        "Factory Price": 1.0,
                        "TMS Price": 1.0,
                    },
                    {
                        "Pack": "PACK-SS27",
                        "Season": "SS27",
                        "Working Number": "WN-OCEAN-2027",
                        "Article Number": "ART-OCEAN-2027",
                        "Factory": "FACTORY-A",
                        "Factory Price": 3.0,
                        "TMS Price": 3.0,
                    },
                    {
                        "Pack": "PACK-SS26-B",
                        "Season": "SS26",
                        "Working Number": "WN-TRUCK-B",
                        "Article Number": "ART-TRUCK-B",
                        "Factory": "FACTORY-B",
                        "Factory Price": 5.0,
                        "TMS Price": 5.0,
                    },
                ],
            )

            result = self.module.process_reports(
                [tms_path],
                [tms_price_path],
                [price_path],
                output_dir=str(work_dir),
            )

            self.assertTrue(result["success"], result["message"])
            wb = load_workbook(result["output_path"], data_only=False, read_only=True)
            cached_wb = load_workbook(result["output_path"], data_only=True, read_only=True)
            try:
                ws = wb["Ship Method Analysis"]
                cached_ws = cached_wb["Ship Method Analysis"]
                result_headers = [wb["Result"].cell(1, column).value for column in range(1, 19)]
                self.assertEqual(result_headers[10:14], [
                    "Shipment Method",
                    "Freight Pay Method",
                    "Marketing Forecast(M)",
                    "Quantity",
                ])
                result_header_index = {header: index + 1 for index, header in enumerate(result_headers)}
                self.assertEqual(
                    wb["Result"].cell(2, result_header_index["Freight Pay Method"]).value,
                    "Collect",
                )

                headers = [ws.cell(1, column).value for column in range(1, 10)]
                self.assertEqual(
                    headers,
                    [
                        "Factory",
                        "Years",
                        "PODD",
                        "Shipment Method",
                        "Freight Pay Method",
                        "Quantity (Y)",
                        "Quantity (%)",
                        "TMS Amount (USD)",
                        "TMS Amount (%)",
                    ],
                )

                self.assertEqual(
                    [ws.cell(2, column).value for column in range(1, 6)],
                    ["FACTORY-A", 2026, "Mar", "Air", "Collect"],
                )
                self.assertEqual(
                    [ws.cell(4, column).value for column in range(1, 6)],
                    ["FACTORY-A", 2026, "Mar Total", None, None],
                )
                self.assertEqual(
                    [ws.cell(6, column).value for column in range(1, 6)],
                    ["FACTORY-A", 2026, "Apr Total", None, None],
                )
                self.assertEqual(
                    [ws.cell(7, column).value for column in range(1, 6)],
                    ["FACTORY-A", "2026 Total", None, None, None],
                )
                self.assertEqual(
                    [ws.cell(8, column).value for column in range(1, 6)],
                    ["FACTORY-A", 2027, "Jan", "Ocean", "Collect"],
                )
                self.assertEqual(
                    [ws.cell(10, column).value for column in range(1, 6)],
                    ["FACTORY-A", "2027 Total", None, None, None],
                )
                self.assertEqual(
                    [ws.cell(11, column).value for column in range(1, 6)],
                    ["FACTORY-A Total", None, None, None, None],
                )
                self.assertEqual(
                    [ws.cell(14, column).value for column in range(1, 6)],
                    ["FACTORY-B", "2026 Total", None, None, None],
                )
                self.assertEqual(
                    [ws.cell(15, column).value for column in range(1, 6)],
                    ["FACTORY-B Total", None, None, None, None],
                )
                self.assertAlmostEqual(cached_ws["G2"].value, 10 / 40)
                self.assertAlmostEqual(cached_ws["I2"].value, 40 / 100)
                self.assertAlmostEqual(cached_ws["G4"].value, 40 / 100)
                self.assertAlmostEqual(cached_ws["I4"].value, 100 / 160)
                self.assertEqual(cached_ws["F7"].value, 100)
                self.assertEqual(cached_ws["G7"].value, 1)
                self.assertEqual(cached_ws["H7"].value, 160)
                self.assertEqual(cached_ws["I7"].value, 1)
                self.assertEqual(cached_ws["F10"].value, 5)
                self.assertEqual(cached_ws["G10"].value, 1)
                self.assertEqual(cached_ws["H10"].value, 15)
                self.assertEqual(cached_ws["I10"].value, 1)
                self.assertEqual(cached_ws["F11"].value, 105)
                self.assertEqual(cached_ws["G11"].value, 1)
                self.assertEqual(cached_ws["H11"].value, 175)
                self.assertEqual(cached_ws["I11"].value, 1)
                self.assertEqual(cached_ws["F14"].value, 20)
                self.assertEqual(cached_ws["G14"].value, 1)
                self.assertEqual(cached_ws["H14"].value, 100)
                self.assertEqual(cached_ws["I14"].value, 1)
                self.assertEqual(cached_ws["F15"].value, 20)
                self.assertEqual(cached_ws["G15"].value, 1)
                self.assertEqual(cached_ws["H15"].value, 100)
                self.assertEqual(cached_ws["I15"].value, 1)
                self.assertIn("SUMIFS(Result!$N:$N", ws["G2"].value)
                self.assertIn("Result!$L:$L,$E2", ws["F2"].value)
                self.assertIn("SUMIFS(Result!$N:$N", ws["G4"].value)
                self.assertIn("SUMIFS(Result!$N:$N", ws["F7"].value)
                self.assertIn("SUMIFS(Result!$N:$N", ws["F10"].value)
                self.assertIn("SUMIFS(Result!$N:$N", ws["F11"].value)
                self.assertIn("SUMIFS(Result!$R:$R", ws["I2"].value)
                self.assertIn("Result!$L:$L,$E2", ws["H2"].value)
                self.assertIn("SUMIFS(Result!$R:$R", ws["I4"].value)
                self.assertIn("SUMIFS(Result!$R:$R", ws["H7"].value)
                self.assertIn("SUMIFS(Result!$R:$R", ws["H10"].value)
                self.assertIn("SUMIFS(Result!$R:$R", ws["H11"].value)
                self.assertIn("IFERROR", ws["G7"].value)
                self.assertIn("IFERROR", ws["G10"].value)
                self.assertIn("IFERROR", ws["G11"].value)
                self.assertIn("IFERROR", ws["I11"].value)
                self.assertNotRegex(ws["F7"].value, r"^=F\d+(?:\+F\d+)*$")
                self.assertNotRegex(ws["H7"].value, r"^=H\d+(?:\+H\d+)*$")
                self.assertNotRegex(ws["F10"].value, r"^=F\d+(?:\+F\d+)*$")
                self.assertNotRegex(ws["H10"].value, r"^=H\d+(?:\+H\d+)*$")
                self.assertNotRegex(ws["F11"].value, r"^=F\d+(?:\+F\d+)*$")
                self.assertNotRegex(ws["H11"].value, r"^=H\d+(?:\+H\d+)*$")
                self.assertNotIn(
                    "SUBTOTAL",
                    ws["G2"].value
                    + ws["G4"].value
                    + ws["I2"].value
                    + ws["I4"].value
                    + ws["F7"].value
                    + ws["H7"].value,
                )
                self.assertEqual(ws["A2"].fill.fgColor.rgb, "00000000")
                for row_index in (4, 6):
                    for column_index in range(1, 3):
                        self.assertEqual(ws.cell(row_index, column_index).fill.fgColor.rgb, "00000000")
                    for column_index in range(3, 10):
                        self.assertEqual(ws.cell(row_index, column_index).fill.fgColor.rgb, "FFD9D9D9")
                for row_index in (7, 10, 14):
                    self.assertEqual(ws.cell(row_index, 1).fill.fgColor.rgb, "00000000")
                    for column_index in range(2, 10):
                        self.assertEqual(ws.cell(row_index, column_index).fill.fgColor.rgb, "FFBFBFBF")
                for row_index in (11, 15):
                    for column_index in range(1, 10):
                        self.assertEqual(ws.cell(row_index, column_index).fill.fgColor.rgb, "FFA6A6A6")
            finally:
                wb.close()
                cached_wb.close()

            self.assertNotIn(
                "pivotTable",
                "\n".join(_worksheet_relationship_types(result["output_path"], "xl/worksheets/_rels/sheet7.xml.rels")),
            )
            self.assertNotIn(
                "<pivotTableDefinition",
                _sheet_cell_text(result["output_path"], "xl/worksheets/sheet7.xml"),
            )

    def test_optional_allocation_and_shipment_files_update_result_and_summaries(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            work_dir = Path(temp_dir)
            tms_path = self._write_excel(
                work_dir,
                "tms.xlsx",
                [
                    {
                        "Factory": "FACTORY-SOURCE",
                        "PO Number": "PO-1",
                        "Working Number": "WN-1",
                        "Article Number": "ART-1",
                        "Article Description": "Article one",
                        "Customer Request Date (CRD)": "2026-01-10",
                        "PODD": "2026-02-20",
                        "Shipment Method": "Ocean",
                        "Gps Customer Number": "GPS-1",
                        "Country/Region": "CHINA",
                        "Ordered Quantity": 10,
                    },
                    {
                        "Factory": "FACTORY-SOURCE",
                        "PO Number": "PO-2",
                        "Working Number": "WN-2",
                        "Article Number": "ART-2",
                        "Article Description": "Article two",
                        "Customer Request Date (CRD)": "2026-01-11",
                        "PODD": "2026-03-31",
                        "Shipment Method": "Ocean",
                        "Gps Customer Number": "GPS-2",
                        "Country/Region": "UNITED STATES",
                        "Ordered Quantity": 12,
                    },
                    {
                        "Factory": "FACTORY-SOURCE",
                        "PO Number": "PO-2",
                        "Working Number": "WN-3",
                        "Article Number": "ART-3",
                        "Article Description": "Article three",
                        "Customer Request Date (CRD)": "2026-01-12",
                        "PODD": "2026-03-31",
                        "Shipment Method": "Ocean",
                        "Gps Customer Number": "GPS-3",
                        "Country/Region": "BRAZIL",
                        "Ordered Quantity": 8,
                    },
                ],
            )
            tms_price_path = self._write_excel(
                work_dir,
                "tms-price.xlsx",
                [
                    {
                        "Working Number (M)": "WN-1",
                        "Article Number (A)": "ART-1",
                        "Season (M)": "SS26",
                        "Marketing Forecast (M)": 100,
                        "Milestone (C)": "Final",
                        "Intl. FOB (C)": 15.0,
                        "Factory Group Code (MF)": "FACTORY-ALLOC",
                    },
                    {
                        "Working Number (M)": "WN-2",
                        "Article Number (A)": "ART-2",
                        "Season (M)": "FW26",
                        "Marketing Forecast (M)": 200,
                        "Milestone (C)": "Final",
                        "Intl. FOB (C)": 20.0,
                        "Factory Group Code (MF)": "FACTORY-SOURCE",
                    },
                    {
                        "Working Number (M)": "WN-3",
                        "Article Number (A)": "ART-3",
                        "Season (M)": "FW26",
                        "Marketing Forecast (M)": 300,
                        "Milestone (C)": "Final",
                        "Intl. FOB (C)": 30.0,
                        "Factory Group Code (MF)": "FACTORY-SOURCE",
                    },
                ],
            )
            price_path = self._write_excel(
                work_dir,
                "price.xlsx",
                [
                    {
                        "Pack": "PACK-SS26",
                        "Season": "SS26",
                        "Working Number": "WN-1",
                        "Article Number": "ART-1",
                        "Factory": "FACTORY-ALLOC",
                        "Factory Price": 10.0,
                        "TMS Price": 15.0,
                    },
                    {
                        "Pack": "PACK-FW26",
                        "Season": "FW26",
                        "Working Number": "WN-2",
                        "Article Number": "ART-2",
                        "Factory": "FACTORY-SOURCE",
                        "Factory Price": 12.0,
                        "TMS Price": 20.0,
                    },
                    {
                        "Pack": "PACK-FW26",
                        "Season": "FW26",
                        "Working Number": "WN-3",
                        "Article Number": "ART-3",
                        "Factory": "FACTORY-SOURCE",
                        "Factory Price": 13.0,
                        "TMS Price": 30.0,
                    },
                ],
            )
            allocation_path = self._write_excel(
                work_dir,
                "allocation.xlsx",
                [
                    {"Allocation": "FACTORY-ALLOC", "PO": "PO-1"},
                ],
            )
            shipment_path = self._write_excel(
                work_dir,
                "shipment.xlsx",
                [
                    {
                        "purchasingdocument": "PO-1",
                        "shippinginstruction_desc": "AIR",
                        "po_delivery_date": "2026-02-01",
                        "pord_order_qty": 4,
                    },
                    {
                        "purchasingdocument": "PO-1",
                        "shippinginstruction_desc": "Ocean",
                        "po_delivery_date": "2026-02-15",
                        "pord_order_qty": 6,
                    },
                    {
                        "purchasingdocument": "PO-2",
                        "shippinginstruction_desc": "Rail",
                        "po_delivery_date": "2026-04-01",
                        "pord_order_qty": 20,
                    },
                ],
            )

            result = self.module.process_reports(
                [tms_path],
                [tms_price_path],
                [price_path],
                output_dir=str(work_dir),
                allocation_paths=[allocation_path],
                shipment_method_paths=[shipment_path],
            )

            self.assertTrue(result["success"], result["message"])
            wb = load_workbook(result["output_path"], data_only=False, read_only=True)
            try:
                self.assertEqual(
                    wb.sheetnames[:9],
                    [
                        "Monthly Summary (By Fty)",
                        "Seasonal Summary (By Fty)",
                        "Country Analysis (S)",
                        "Country Analysis (Y)",
                        "Y2Y Comparison(Qtty & Value)",
                        "Fty Order Analysis",
                        "Ship Method Analysis",
                        "Development Style Qty",
                        "S2S Development Analysis",
                    ],
                )
                ws = wb["Result"]
                headers = [cell.value for cell in ws[1]]
                column_by_name = {name: index + 1 for index, name in enumerate(headers)}
                self.assertEqual(ws.max_row, 5)
                result_rows = [
                    {
                        header: ws.cell(row=row_index, column=column_by_name[header]).value
                        for header in headers
                    }
                    for row_index in range(2, ws.max_row + 1)
                ]
                po1_rows = [row for row in result_rows if row["Working Number"] == "WN-1"]
                self.assertEqual([row["Quantity"] for row in po1_rows], [4, 6])
                self.assertEqual({row["Factory"] for row in po1_rows}, {"FACTORY-ALLOC"})
                self.assertEqual([row["Shipment Method"] for row in po1_rows], ["AIR", "Ocean"])
                self.assertEqual(
                    [str(row["PODD"])[:10] for row in po1_rows],
                    ["2026-02-01", "2026-02-15"],
                )

                po2_rows = [row for row in result_rows if row["Working Number"] in {"WN-2", "WN-3"}]
                self.assertEqual([row["Quantity"] for row in po2_rows], [12, 8])
                self.assertEqual({row["Shipment Method"] for row in po2_rows}, {"Ocean"})

                self.assertEqual(ws["P2"].value, "=O2*N2")
                self.assertEqual(ws["R2"].value, "=Q2*N2")

                diagnostics = wb["Diagnostics"]
                diagnostics_text = "\n".join(
                    str(diagnostics.cell(row=row, column=2).value)
                    for row in range(2, diagnostics.max_row + 1)
                )
                self.assertIn("SHIPMENT_PO_MULTI_COMBO", diagnostics_text)
            finally:
                wb.close()

            pivot_entries = _workbook_zip_entries(result["output_path"], "xl/pivotTables/pivotTable")
            self.assertEqual(len(pivot_entries), 9)
            self.assertTrue(
                _workbook_zip_entries(result["output_path"], "xl/pivotCache/pivotCacheDefinition")
            )
            self.assertEqual(_table_refs(result["output_path"]), ["A1:R5", "A1:R5"])
            self.assertEqual(
                {source for _, sheet_name, source in _pivot_cache_sources(result["output_path"]) if sheet_name == "Result"},
                {"A1:R5"},
            )
            self.assertEqual(set(_pivot_cache_refresh_values(result["output_path"])), {"1"})
            self.assertEqual(set(_pivot_cache_record_counts(result["output_path"])), {"0"})
            self.assertEqual(set(_pivot_cache_records_counts(result["output_path"])), {"0"})
            self.assertFalse(_workbook_zip_entries(result["output_path"], "xl/calcChain.xml"))
            self.assertEqual(_workbook_calc_pr(result["output_path"]).get("fullCalcOnLoad"), "1")
            self.assertEqual(_workbook_calc_pr(result["output_path"]).get("forceFullCalc"), "1")
            y2y_drawing_anchors = _drawing_anchor_markers(result["output_path"], "xl/drawings/drawing1.xml")
            self.assertEqual(
                y2y_drawing_anchors["Factory"],
                {"from": (6, 1), "to": (8, 7)},
            )
            self.assertEqual(y2y_drawing_anchors["Chart 1"], {"from": (9, 1), "to": (17, 16)})
            self.assertNotIn("Chart 2", y2y_drawing_anchors)
            self.assertEqual(
                _pivot_data_field_names(result["output_path"], "xl/pivotTables/pivotTable5.xml"),
                ["Quantity (Y)", "Y2Y - Qty", "TMS Amount (USD)", "Y2Y - Amount"],
            )
            self.assertEqual(
                _pivot_location_ref(result["output_path"], "xl/pivotTables/pivotTable5.xml"),
                "H38:L52",
            )
            pivot_table5_xml = _zip_entry_text(result["output_path"], "xl/pivotTables/pivotTable5.xml")
            self.assertNotIn("<rowItems", pivot_table5_xml)
            self.assertNotIn("<colItems", pivot_table5_xml)
            self.assertNotIn("<extLst", pivot_table5_xml)
            self.assertEqual(
                [name.strip() if name else name for name in _pivot_data_field_names(
                    result["output_path"],
                    "xl/pivotTables/pivotTable6.xml",
                )],
                ["Quantity (Y)", "Y2Y - Qty", "TMS Amount (USD)", "Y2Y - Amount"],
            )
            self.assertEqual(
                [name for name, _ in _chart_series(result["output_path"], "xl/charts/chart1.xml")],
                ["2026 - Quantity (Y)"],
            )
            self.assertEqual(
                [name for name, _ in _chart_series_by_type(result["output_path"], "xl/charts/chart1.xml", "barChart")],
                ["2026 - Quantity (Y)"],
            )
            chart_xml = _zip_entry_text(result["output_path"], "xl/charts/chart1.xml")
            self.assertNotIn("<c:pivotSource>", chart_xml)
            self.assertNotIn("TMS Amount (USD)", chart_xml)
            self.assertNotIn("Y2Y - Amount", chart_xml)
            self.assertNotIn("Y2Y - Qty", chart_xml)
            self.assertEqual(
                _chart_type_counts(result["output_path"], "xl/charts/chart1.xml"),
                {"lineChart": 0, "barChart": 1},
            )
            chart_value_refs = [
                value_ref
                for _, value_refs in _chart_series(result["output_path"], "xl/charts/chart1.xml")
                for value_ref in value_refs
            ]
            self.assertEqual(
                chart_value_refs,
                [
                    "'Y2Y Comparison(Qtty & Value)'!$I$41:$I$52",
                ],
            )
            self.assertEqual(
                _chart_category_refs(result["output_path"], "xl/charts/chart1.xml"),
                [
                    "'Y2Y Comparison(Qtty & Value)'!$H$41:$H$52",
                ],
            )
            self.assertEqual(_chart_cache_point_counts(result["output_path"], "xl/charts/chart1.xml", "strCache"), [12])
            self.assertEqual(_chart_cache_point_counts(result["output_path"], "xl/charts/chart1.xml", "numCache"), [12])
            self.assertEqual(
                _chart_cache_values(result["output_path"], "xl/charts/chart1.xml", "strCache")[0],
                [f"{month}\u6708" for month in range(1, 13)],
            )
            self.assertFalse(_workbook_zip_entries(result["output_path"], "xl/charts/chart2.xml"))
            self.assertNotIn("../charts/chart2.xml", _relationship_targets(result["output_path"], "xl/drawings/_rels/drawing1.xml.rels"))
            y2y_sheet_relationships = _worksheet_relationship_types(
                result["output_path"],
                "xl/worksheets/_rels/sheet5.xml.rels",
            )
            self.assertIn(
                "http://schemas.microsoft.com/office/2007/relationships/slicer",
                y2y_sheet_relationships,
            )
            content_types_xml = _zip_entry_text(result["output_path"], "[Content_Types].xml")
            self.assertIn(
                'PartName="/xl/slicers/slicer1.xml" '
                'ContentType="application/vnd.ms-excel.slicer+xml"',
                content_types_xml,
            )
            self.assertIn("/xl/slicerCaches/slicerCache1.xml", content_types_xml)
            self.assertNotIn("/xl/charts/chart2.xml", content_types_xml)
            y2y_drawing_xml = _zip_entry_text(result["output_path"], "xl/drawings/drawing1.xml")
            self.assertIn("<mc:Choice Requires=\"a14\">", y2y_drawing_xml)
            self.assertIn("<a14:slicer name=\"Factory\"", y2y_drawing_xml)
            self.assertNotIn("Chart 2", y2y_drawing_xml)

            content_types_xml = _zip_entry_text(result["output_path"], "[Content_Types].xml")
            self.assertIn(
                '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
                content_types_xml,
            )
            self.assertNotIn("<ct:Types", content_types_xml)
            self.assertNotIn("<ns0:Types", content_types_xml)

            workbook_rels_xml = _zip_entry_text(result["output_path"], "xl/_rels/workbook.xml.rels")
            self.assertIn(
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
                workbook_rels_xml,
            )
            self.assertNotIn("<ns0:Relationships", workbook_rels_xml)

            workbook_xml = _zip_entry_text(result["output_path"], "xl/workbook.xml")
            self.assertNotIn("x15ac:absPath", workbook_xml)
            self.assertNotIn("<mc:AlternateContent", workbook_xml)
            self.assertNotIn('hidePivotFieldList="1"', workbook_xml)

    def test_0617_report_contracts_use_grouped_price_helpers_and_updated_pivots(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            work_dir = Path(temp_dir)
            tms_path = self._write_excel(
                work_dir,
                "tms.xlsx",
                [
                    {
                        "Factory": "FACTORY-A",
                        "PO Number": "PO-PRICE",
                        "Working Number": "WN-PRICE",
                        "Article Number": "ART-RESULT",
                        "Article Description": "Price grouping row",
                        "Customer Request Date (CRD)": "2026-01-01",
                        "PODD": "2026-01-10",
                        "Shipment Method": "Ocean",
                        "Gps Customer Number": "GPS-1",
                        "Country/Region": "BRAZIL",
                        "Ordered Quantity": 10,
                    },
                    {
                        "Factory": "FACTORY-A",
                        "PO Number": "PO-US",
                        "Working Number": "WN-US",
                        "Article Number": "ART-US",
                        "Article Description": "US row",
                        "Customer Request Date (CRD)": "2026-01-02",
                        "PODD": "2026-01-11",
                        "Shipment Method": "Air",
                        "Gps Customer Number": "GPS-2",
                        "Country/Region": "UNITED STATES",
                        "Ordered Quantity": 5,
                    },
                    {
                        "Factory": "FACTORY-A",
                        "PO Number": "PO-CN",
                        "Working Number": "WN-CN",
                        "Article Number": "ART-CN",
                        "Article Description": "CN row",
                        "Customer Request Date (CRD)": "2026-01-03",
                        "PODD": "2026-01-12",
                        "Shipment Method": "Ocean",
                        "Gps Customer Number": "GPS-3",
                        "Country/Region": "CHINA",
                        "Ordered Quantity": 15,
                    },
                ],
            )
            tms_price_path = self._write_excel(
                work_dir,
                "tms-price.xlsx",
                [
                    {
                        "Working Number (M)": "WN-PRICE",
                        "Article Number (A)": "ART-RESULT",
                        "Season (M)": "SS26",
                        "Marketing Forecast (M)": 100,
                        "Milestone (C)": "Final",
                        "Intl. FOB (C)": 20.0,
                        "Factory Group Code (MF)": "FACTORY-A",
                    },
                    {
                        "Working Number (M)": "WN-US",
                        "Article Number (A)": "ART-US",
                        "Season (M)": "SS26",
                        "Marketing Forecast (M)": 50,
                        "Milestone (C)": "Final",
                        "Intl. FOB (C)": 30.0,
                        "Factory Group Code (MF)": "FACTORY-A",
                    },
                    {
                        "Working Number (M)": "WN-CN",
                        "Article Number (A)": "ART-CN",
                        "Season (M)": "SS26",
                        "Marketing Forecast (M)": 150,
                        "Milestone (C)": "Final",
                        "Intl. FOB (C)": 40.0,
                        "Factory Group Code (MF)": "FACTORY-A",
                    },
                    {
                        "Working Number (M)": "WN-DEV-ONLY",
                        "Article Number (A)": "ART-DEV",
                        "Season (M)": "SS26",
                        "Marketing Forecast (M)": 0,
                        "Milestone (C)": "Final",
                        "Intl. FOB (C)": 0.0,
                        "Factory Group Code (MF)": "FACTORY-A",
                    },
                ],
            )
            price_path = self._write_excel(
                work_dir,
                "price.xlsx",
                [
                    {
                        "Pack": "PACK-SS26",
                        "Season": "SS26",
                        "Working Number": "WN-PRICE",
                        "Article Number": "ART-PRICE-A",
                        "Factory": "FACTORY-A",
                        "Factory Price": 9.0,
                        "TMS Price": 19.0,
                    },
                    {
                        "Pack": "PACK-SS26",
                        "Season": "SS26",
                        "Working Number": "WN-PRICE",
                        "Article Number": "ART-PRICE-B",
                        "Factory": "FACTORY-A",
                        "Factory Price": 11.0,
                        "TMS Price": 21.0,
                    },
                    {
                        "Pack": "PACK-SS26",
                        "Season": "SS26",
                        "Working Number": "WN-US",
                        "Article Number": "ART-US",
                        "Factory": "FACTORY-A",
                        "Factory Price": 12.0,
                        "TMS Price": 30.0,
                    },
                    {
                        "Pack": "PACK-SS26",
                        "Season": "SS26",
                        "Working Number": "WN-CN",
                        "Article Number": "ART-CN",
                        "Factory": "FACTORY-A",
                        "Factory Price": 13.0,
                        "TMS Price": 40.0,
                    },
                ],
            )

            result = self.module.process_reports(
                [tms_path],
                [tms_price_path],
                [price_path],
                output_dir=str(work_dir),
            )

            self.assertTrue(result["success"], result["message"])
            wb = load_workbook(result["output_path"], data_only=False, read_only=True)
            cached_wb = load_workbook(result["output_path"], data_only=True, read_only=True)
            try:
                result_ws = wb["Result"]
                headers = [cell.value for cell in result_ws[1]]
                column_by_name = {name: index + 1 for index, name in enumerate(headers)}
                rows_by_working = {
                    result_ws.cell(row=row_index, column=column_by_name["Working Number"]).value: row_index
                    for row_index in range(2, result_ws.max_row + 1)
                }
                price_row = rows_by_working["WN-PRICE"]
                self.assertEqual(
                    result_ws.cell(price_row, column=column_by_name["Pack"]).value,
                    "PACK-SS26",
                )
                self.assertEqual(
                    result_ws.cell(price_row, column=column_by_name["Factory Price(USD)"]).value,
                    9.0,
                )
                self.assertEqual(
                    result_ws.cell(price_row, column=column_by_name["Factory Price(USD)"]).fill.fgColor.rgb,
                    "FFFFF2CC",
                )

                diagnostics = wb["Diagnostics"]
                diagnostics_text = "\n".join(
                    str(diagnostics.cell(row=row, column=2).value)
                    for row in range(2, diagnostics.max_row + 1)
                )
                self.assertIn("FACTORY_PRICE_CONFLICT", diagnostics_text)

                development_ws = wb["Development Style Qty"]
                self.assertEqual(development_ws.sheet_state, "visible")
                self.assertEqual(development_ws.max_row, 2)
                self.assertEqual(
                    [development_ws.cell(1, column).value for column in range(1, 4)],
                    ["Season", "Factory", "Development Style Count"],
                )
                self.assertEqual(
                    [development_ws.cell(2, column).value for column in range(1, 4)],
                    ["SS26", "FACTORY-A", None],
                )

                self.assertEqual(wb["Country Analysis Source"].sheet_state, "hidden")
                country_headers = [cell.value for cell in wb["Country Analysis Source"][1]]
                country_group_column = country_headers.index("Country Group") + 1
                country_groups = {
                    wb["Country Analysis Source"].cell(row=row, column=country_group_column).value
                    for row in range(2, wb["Country Analysis Source"].max_row + 1)
                }
                self.assertEqual(country_groups, {"CHINA", "UNITED STATES", "OTHER COUNTRIES"})

                self.assertEqual(wb["Ship Method Source"].sheet_state, "hidden")
                ship_headers = [cell.value for cell in wb["Ship Method Source"][1]]
                self.assertIn("TMS Amount (USD)", ship_headers)
                self.assertNotIn("TMS Amount USD)", ship_headers)
                ship_rows = [
                    {
                        header: wb["Ship Method Source"].cell(row=row_index, column=index + 1).value
                        for index, header in enumerate(ship_headers)
                    }
                    for row_index in range(2, wb["Ship Method Source"].max_row + 1)
                ]
                ocean_row = next(row for row in ship_rows if row["Shipment Method"] == "Ocean")
                air_row = next(row for row in ship_rows if row["Shipment Method"] == "Air")
                self.assertAlmostEqual(ocean_row["Quantity (%)"], 25 / 30)
                self.assertAlmostEqual(air_row["Quantity (%)"], 5 / 30)

                self.assertEqual(wb["S2S Development Source"].sheet_state, "hidden")
                s2s_headers = [cell.value for cell in wb["S2S Development Source"][1]]
                self.assertEqual(
                    s2s_headers,
                    [
                        "Season",
                        "Factory",
                        "Development Style Count",
                        "Bulk Style Count",
                        "Bulk Qty (pcs)",
                    ],
                )
                s2s_row = {
                    header: wb["S2S Development Source"].cell(row=2, column=index + 1).value
                    for index, header in enumerate(s2s_headers)
                }
                self.assertIn("SUMIFS('Development Style Qty'!$C:$C", s2s_row["Development Style Count"])
                cached_s2s_row = {
                    header: cached_wb["S2S Development Source"].cell(row=2, column=index + 1).value
                    for index, header in enumerate(s2s_headers)
                }
                self.assertIsNone(cached_s2s_row["Development Style Count"])
                self.assertEqual(s2s_row["Bulk Style Count"], 3)
                self.assertEqual(s2s_row["Bulk Qty (pcs)"], 30)

                self.assertIn("S2S Development Analysis", wb.sheetnames)
            finally:
                wb.close()
                cached_wb.close()

            self.assertEqual(
                _worksheet_display_rows(result["output_path"], "xl/worksheets/sheet9.xml"),
                [
                    ["Season", "Factory", "Development Style Count", "Bulk Style Count", "Bulk Qty (pcs)"],
                    [
                        "SS26",
                        "FACTORY-A",
                        '=IF(SUMIFS(\'Development Style Qty\'!$C:$C,\'Development Style Qty\'!$A:$A,A2,'
                        '\'Development Style Qty\'!$B:$B,B2)=0,"",'
                        "SUMIFS('Development Style Qty'!$C:$C,'Development Style Qty'!$A:$A,A2,"
                        "'Development Style Qty'!$B:$B,B2))",
                        3,
                        '=SUMIFS(Table1[Quantity],Table1[Season],"SS26",Table1[Factory],"FACTORY-A")',
                    ],
                    ["SS26 Total", None, '=IF(SUM(C2:C2)=0,"",SUM(C2:C2))', "=SUM(D2:D2)", "=SUM(E2:E2)"],
                    ["Grand Total", None, '=IF(SUM(C3)=0,"",SUM(C3))', "=SUM(D3)", "=SUM(E3)"],
                ],
            )
            self.assertNotIn(
                "TMS Amount USD)",
                _zip_entry_text(result["output_path"], "xl/pivotTables/pivotTable8.xml"),
            )
            self.assertIn(
                "TMS Amount (USD)",
                _zip_entry_text(result["output_path"], "xl/pivotTables/pivotTable8.xml"),
            )
            self.assertIn(
                "Bulk Qty (pcs)",
                _zip_entry_text(result["output_path"], "xl/pivotCache/pivotCacheDefinition6.xml"),
            )
            self.assertIn(
                "Bulk Qty (pcs)",
                _zip_entry_text(result["output_path"], "xl/pivotTables/pivotTable9.xml"),
            )
            self.assertIn(
                "http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotTable",
                _worksheet_relationship_types(result["output_path"], "xl/worksheets/_rels/sheet9.xml.rels"),
            )
            self.assertIn(
                "<pivotTableDefinition",
                _zip_entry_text(result["output_path"], "xl/worksheets/sheet9.xml"),
            )
            self.assertIn(
                (
                    "xl/pivotCache/pivotCacheDefinition6.xml",
                    "S2S Development Source",
                    "A1:E2",
                ),
                _pivot_cache_sources(result["output_path"]),
            )
            self.assertEqual(
                _pivot_axis_field_names(
                    result["output_path"],
                    "xl/pivotTables/pivotTable9.xml",
                    "xl/pivotCache/pivotCacheDefinition6.xml",
                    "rowFields",
                ),
                ["Season", "Factory"],
            )
            self.assertEqual(
                _pivot_data_field_names(result["output_path"], "xl/pivotTables/pivotTable9.xml"),
                ["Development Style Count", "Bulk Style Count", "Bulk Qty (pcs)"],
            )
            self.assertEqual(
                _pivot_location_ref(result["output_path"], "xl/pivotTables/pivotTable9.xml"),
                "A1:E4",
            )
            pivot_table9_xml = _zip_entry_text(result["output_path"], "xl/pivotTables/pivotTable9.xml")
            self.assertNotIn("<rowItems", pivot_table9_xml)
            self.assertNotIn("<colItems", pivot_table9_xml)
            self.assertNotIn("<extLst", pivot_table9_xml)
            self.assertTrue(_workbook_zip_entries(result["output_path"], "xl/slicers/"))
            self.assertTrue(_workbook_zip_entries(result["output_path"], "xl/slicerCaches/"))
            self.assertEqual(
                _slicer_pivot_table_names(result["output_path"], "xl/slicerCaches/slicerCache1.xml"),
                ["PivotTable15", "PivotTable16"],
            )
            self.assertEqual(_xml_entries_missing_ignorable_declarations(result["output_path"]), [])


if __name__ == "__main__":
    unittest.main()

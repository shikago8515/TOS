# Chile FTA Origin Certificate Parser Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Parse China-Chile FTA origin-certificate item rows accurately without changing other certificate formats or inventing a customer number.

**Architecture:** Add a format-gated Chile item extractor inside `OriginCertificateOcrParser`. Route only documents containing the China-Chile FTA marker through strict item, PO, article, style, HS, quantity, carton, and description anchors; preserve the existing fallback chain for non-Chile documents.

**Tech Stack:** Python 3, `re`, `unittest`, existing `pdfplumber` extraction and origin-certificate comparison modules.

## Global Constraints

- Keep `CUST O/N` empty when the certificate contains only the label; do not copy it from the Packing List.
- Do not change China-Peru, Form E, Form D, RCEP, or generic certificate behavior.
- Do not add dependencies or coordinate-based PDF extraction.
- Do not change API responses, comparison keys, workbook output, or frontend code.
- Do not run `git add`, `commit`, `push`, or `merge` without explicit user authorization.

---

### Task 1: Add the China-Chile FTA Parser

**Files:**
- Modify: `tms-backend/tests/test_origin_certificate_ocr.py`
- Modify: `tms-backend/modules/origin_certificate_ocr.py`

**Interfaces:**
- Consumes: normalized text passed to `OriginCertificateOcrParser.parse_text(text: str)` / `parse_pages(page_texts: Sequence[str])`.
- Produces: `list[OriginCertificateRecord]` from `_extract_china_chile_fta_records(text: str)`.

- [x] **Step 1: Add a representative Chile text fixture**

Add `CHINA_CHILE_FTA_TEXT` near the existing certificate fixtures. It must contain the real structural interference:

```python
CHINA_CHILE_FTA_TEXT = """
Form for China-Chile FTA
7630266
6.Item 7.Marks and 8.Number and kind of packages;description of goods 9.HS code
1 CART NO. TWELVE (12) CARTONS OF WOMEN'S KNITTED JACKET, 611300 PSR 100 PIECES 10-07-26-0972
CUST O/N MAIN MATERIAL: Outer: 100% POLYURETHANE,Inner: JUL.31,2026
PO NO 100% POLYESTER RECYCLED,LINING:100% POLYESTER
ART NO RECYCLED
SIZE ARTICLE NO. PO# 0902887207
QTY STYLE NO. ARTICLE NO.: LH1945
MADE IN CHINA STYLE NO.: RC2616OW007
2 EIGHTEEN (18) CARTONS OF MEN'S WOVEN DENIM 620342 PSR 100 PIECES
PANT,MAIN MATERIAL: 100% COTTON
PO# 0902887206
ARTICLE NO.: LH3341
STYLE NO.: RC2616OM008
***
"""
```

- [x] **Step 2: Add a focused parser regression test**

Add `test_parse_china_chile_fta_item_blocks_extracts_complete_records`:

```python
def test_parse_china_chile_fta_item_blocks_extracts_complete_records(self):
    records = self.parser.parse_text(CHINA_CHILE_FTA_TEXT)

    self.assertEqual(len(records), 2)
    by_po = {record.po_number: record for record in records}

    jacket = by_po["0902887207"]
    self.assertEqual(jacket.working_number, "RC2616OW007")
    self.assertEqual(jacket.article_number, "LH1945")
    self.assertEqual(jacket.customer_number, "")
    self.assertEqual(jacket.quantity, 100)
    self.assertEqual(jacket.cartons, 12)
    self.assertEqual(jacket.cartons_in_words, "TWELVE")
    self.assertEqual(jacket.hs_code, "611300")
    self.assertEqual(
        jacket.goods_description,
        "WOMEN'S KNITTED JACKET,MAIN MATERIAL: Outer: 100% POLYURETHANE,"
        "Inner:100% POLYESTER RECYCLED,LINING:100% POLYESTER RECYCLED",
    )

    denim = by_po["0902887206"]
    self.assertEqual(denim.working_number, "RC2616OM008")
    self.assertEqual(denim.article_number, "LH3341")
    self.assertEqual(denim.customer_number, "")
    self.assertEqual(denim.quantity, 100)
    self.assertEqual(denim.cartons, 18)
    self.assertEqual(denim.cartons_in_words, "EIGHTEEN")
    self.assertEqual(denim.hs_code, "620342")
    self.assertEqual(
        denim.goods_description,
        "MEN'S WOVEN DENIM PANT,MAIN MATERIAL: 100% COTTON",
    )
```

- [x] **Step 3: Run the focused test and verify RED**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_origin_certificate_ocr.OriginCertificateOcrParserTests.test_parse_china_chile_fta_item_blocks_extracts_complete_records -v
```

Expected: FAIL because the current parser routes the Chile text through the generic fallback and returns incorrect PO/article/HS data.

- [x] **Step 4: Add the Chile format marker and item pattern**

Add a dedicated pattern to `OriginCertificateOcrParser`:

```python
CHINA_CHILE_FTA_ITEM_RE = re.compile(
    r"(?m)^(?P<item>\d{1,2})\s+(?:CART\s+NO\.\s*)?"
    r"(?P<words>[A-Z][A-Z\s-]+?)\s*\((?P<cartons>\d+)\)\s+"
    r"CARTONS?\s+OF\s+(?P<tail>.*)$",
    re.IGNORECASE,
)
```

- [x] **Step 5: Route Chile documents before generic parsing**

Immediately after the Cambodia Form D route in `parse_pages`, add:

```python
chile_records = self._extract_china_chile_fta_records(text)
if chile_records:
    return chile_records
```

`_extract_china_chile_fta_records` must return an empty list unless this marker matches:

```python
r"\bForm\s+for\s+China\s*-\s*Chile\s+FTA\b"
```

- [x] **Step 6: Implement strict Chile field extraction**

Add these typed helpers:

```python
def _extract_china_chile_fta_records(self, text: str) -> list[OriginCertificateRecord]: ...
def _find_chile_po_number(self, block: str) -> str: ...
def _find_chile_numbered_value(self, block: str, label: str) -> str: ...
def _extract_chile_goods_description(self, block: str, item_match: re.Match[str]) -> str: ...
def _clean_chile_description_part(self, text: str) -> str: ...
```

Use only these anchors:

```python
po_match = re.search(r"\bPO\s*#\s*(?P<value>\d{8,12})\b", block, re.IGNORECASE)
value_match = re.search(
    rf"\b{label}\s+NO\.?\s*:\s*(?P<value>[A-Z0-9][A-Z0-9\-./]*)",
    block,
    re.IGNORECASE,
)
```

Build each record with `customer_number=""`. Read HS Code from the six-digit value in `item_match.group("tail")`, quantity from `_find_first_quantity(block)`, and carton fields from the item match. Return only records with a valid PO.

- [x] **Step 7: Implement Chile description cleanup**

For the first item line, stop before the extracted HS Code. For continuation lines:

```python
if re.search(r"\bPO\s*#\s*\d{8,12}\b", line, re.IGNORECASE):
    break
line = re.sub(r"^(?:CUST\s+O/N|PO\s+NO|ART\s+NO)\s*", "", line, flags=re.IGNORECASE)
line = re.sub(
    r"\b(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\.\d{1,2},\d{4}\b",
    "",
    line,
    flags=re.IGNORECASE,
)
```

After joining parts, normalize comma spacing and remove spaces after `Inner:` and `LINING:` while preserving `MAIN MATERIAL: `.

- [x] **Step 8: Run the focused test and verify GREEN**

Run the Step 3 command again. Expected: PASS.

---

### Task 2: Regression and Real PDF Verification

**Files:**
- Verify: `tms-backend/modules/origin_certificate_ocr.py`
- Verify: `tms-backend/modules/draft_packing_compare_module.py`
- Verify: `tms-backend/tests/test_origin_certificate_ocr.py`
- Verify: `tms-backend/tests/test_draft_packing_compare_module.py`
- Source: `C:/Users/Jax_shi/Documents/xwechat_files/wxid_3evca3d6xwvp22_a3e5/msg/file/2026-08/智利 FTA DRAFT -0972.pdf`
- Source: `C:/Users/Jax_shi/Documents/xwechat_files/wxid_3evca3d6xwvp22_a3e5/msg/file/2026-08/Packing list 10-07-26-0972.pdf`

**Interfaces:**
- Consumes: `DraftPackingCompareModule.parse_origin_certificate_pdf`, `parse_packing_pdf`, and `build_comparison_result`.
- Produces: verified Chile records and two matched comparison groups.

- [x] **Step 1: Run origin parser and comparison regressions**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_origin_certificate_ocr tests.test_draft_packing_compare_module -v
```

Expected: all tests pass.

- [x] **Step 2: Process the supplied PDFs through the real module path**

Use `DraftPackingCompareModule` directly and assert:

```python
draft_records = module.parse_origin_certificate_pdf(origin_path)
packing_records = module.parse_packing_pdf(packing_path)
comparison = module.build_comparison_result(draft_records, packing_records)

assert len(draft_records) == 2
assert {record.po_number for record in draft_records} == {"0902887206", "0902887207"}
assert all(record.customer_number == "" for record in draft_records)
assert len(comparison.groups) == 2
assert all(group.draft is not None and group.packing is not None for group in comparison.groups)
```

Also assert every expected working number, article, HS Code, quantity, carton count, cartons-in-words value, and goods description.

- [x] **Step 3: Inspect comparison diagnostics**

Confirm that missing Customer Number warnings remain on the origin records and that there are no false missing-record groups caused by an incorrect PO, article, or working number.

- [x] **Step 4: Run code hygiene checks**

Run:

```powershell
git diff --check
python -m py_compile modules/origin_certificate_ocr.py tests/test_origin_certificate_ocr.py
git status --short --branch
```

Expected: no whitespace or syntax errors; only the design, plan, parser, and parser test files are changed or untracked.

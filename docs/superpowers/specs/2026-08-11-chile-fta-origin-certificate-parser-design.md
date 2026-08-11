# Chile FTA Origin Certificate Parser Design

## Context

The origin-certificate comparison flow cannot correctly parse the supplied China-Chile FTA certificate. Its PDF text layer is present and readable, so OCR availability is not the cause.

The current parser has a dedicated China-Peru FTA route but no China-Chile route. Chile certificates also include a separate `Marks and packages No.` column. PDF text extraction interleaves labels from that column with the goods-description column, causing the generic fallback to produce plausible but incorrect fields such as `PO=100`, `Article=PO`, and `HS=7630266`.

## Goal

Add a dedicated China-Chile FTA text parser that extracts each item from the certificate's real text layer and returns records compatible with the existing comparison pipeline.

For the supplied certificate, the parser must return:

| PO Number | Working Number | Article Number | HS Code | Quantity | Cartons |
| --- | --- | --- | --- | ---: | ---: |
| 0902887207 | RC2616OW007 | LH1945 | 611300 | 100 | 12 |
| 0902887206 | RC2616OM008 | LH3341 | 620342 | 100 | 18 |

## Non-goals

- Do not infer or copy `CUST O/N` from the Packing List when the certificate does not contain a value.
- Do not change China-Peru, Form E, Form D, RCEP, or generic certificate parsing behavior.
- Do not add coordinate-based PDF extraction or new dependencies.
- Do not change the comparison key, workbook format, API contract, or frontend behavior.

## Parser Routing

`OriginCertificateOcrParser.parse_pages` will detect `Form for China-Chile FTA` before the existing generic item routes. When detected, it will call a dedicated Chile extractor and return those records when at least one valid item is found.

The existing fallback order remains unchanged for every non-Chile document.

## Item Extraction

Each Chile item begins with an item number followed by an optional marks-column prefix such as `CART NO.`, a cartons-in-words value, a numeric carton count, and `CARTONS OF`.

Within each item block:

- PO Number comes only from `PO#` followed by 8-12 digits.
- Article Number comes only from `ARTICLE NO.:` followed by a token.
- Working Number comes only from `STYLE NO.:` followed by a token.
- HS Code is the six-digit value in the item header before the origin criterion.
- Quantity is the numeric value followed by `PIECE` or `PIECES` in the same item block.
- Cartons and cartons-in-words come from the item header.
- Customer Number remains empty because the supplied certificate contains only the `CUST O/N` label.

These strict anchors prevent marks-column labels and consignee/postcode values from being accepted as business data.

## Goods Description Cleanup

The description starts after `CARTONS OF` and ends before the item's HS Code. Continuation lines are collected only until the first real `PO# <digits>` line.

Marks-column prefixes (`CUST O/N`, `PO NO`, `ART NO`) are removed while preserving any description continuation text after them. Invoice dates and table-control labels are removed. The existing description normalization is reused for spacing and punctuation.

Expected descriptions:

- `WOMEN'S KNITTED JACKET,MAIN MATERIAL: Outer: 100% POLYURETHANE,Inner:100% POLYESTER RECYCLED,LINING:100% POLYESTER RECYCLED`
- `MEN'S WOVEN DENIM PANT,MAIN MATERIAL: 100% COTTON`

## Error Handling

Only records with a valid PO Number are returned. Missing optional fields continue through the existing `ExtractedRecord` diagnostics. An absent Customer Number therefore remains visible as the existing missing-field warning and is not silently fabricated.

If the Chile route detects the document but cannot produce valid records, the parser continues through the existing fallback chain rather than raising a new API error.

## Testing

Add a focused unit fixture reproducing the supplied Chile text layout, including:

- `CART NO.` before the first item's cartons text.
- Interleaved marks-column labels.
- Two item blocks.
- Split material-description lines.
- Empty customer number.

The test must fail against the current parser, then pass after implementation. Assertions cover all extracted fields and exact descriptions. Existing origin-certificate and draft-packing comparison test suites must remain green.

Run the real two-PDF flow after the unit tests and confirm two matched comparison groups with the expected PO, working number, article, quantity, cartons, HS Code, and descriptions.

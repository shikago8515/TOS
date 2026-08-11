# Eric reconciliation output rules

## Goal

Correct three output behaviors in Eric reconciliation without changing the upload flow, workbook sheet structure, API contract, or comparison rules.

## Data ownership

- `Final_Data` is derived from the Size Breakdown Excel workbook.
- `Final_Data.Shipment Mode` must preserve the Size Breakdown source value exactly. The Check Excel workbook must not overwrite it by PO.
- Check Excel continues to provide the `Destination_Extract` and `SP_Extract` comparison data.

## Output rules

### Final_Data Shipment Mode

When Size Breakdown contains `SPEED TRUCK`, `Final_Data.Shipment Mode` remains `SPEED TRUCK`, including all unpivoted size rows for that PO.

### Formula-aware column widths

Eric output sheets continue to calculate practical column widths from headers and cell values. Formula source text is excluded from width calculation because it is not the displayed result. This prevents columns such as `DATE MARGIN` from expanding to the length of formulas such as `=IF(OR(G2="",H2=""),"",G2-H2)`.

Widths remain bounded by the module's existing minimum and maximum limits.

### SHIP MODE NOTE

For every `Destination_Extract` data row:

- Write the boolean value `TRUE` when `*SHIP MODE` equals `By Sea` and `SHIP MODE` equals `Ocean`.
- Comparison is case-insensitive and ignores surrounding whitespace.
- Leave the cell empty for all other combinations or missing values.
- The output is a static boolean or blank value, not an Excel formula.

## Compatibility

- Keep existing sheet names, column names, column order, formulas, filters, freeze panes, and download response fields.
- Keep the existing Check Excel ship-mode normalization used to build `Destination_Extract`; only remove its overwrite of `Final_Data.Shipment Mode`.
- Do not change PO, size, quantity, destination, or date comparison behavior.

## Verification

- Add a regression test proving Check Excel cannot overwrite `Final_Data.Shipment Mode`.
- Add table-driven coverage for matching and non-matching `SHIP MODE NOTE` combinations.
- Add a width test proving formula text does not widen `DATE MARGIN` while headers and ordinary values still participate in width calculation.
- Run `python -m unittest tests.test_eric_module tests.test_eric_api_contract -v`.
- Process the supplied SS27 workbook and verify PO `0902885740` and `0902885741` retain `SPEED TRUCK` in generated `Final_Data`.

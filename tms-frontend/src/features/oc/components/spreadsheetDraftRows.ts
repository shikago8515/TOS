/**
 * Keeps an Excel-like editable tail in a worksheet.
 *
 * Persisted rows and draft rows intentionally share the same row model. Blank
 * drafts are ignored by save operations, but they remain real cells so users
 * can click and type without first pressing an "insert row" button.
 */
export function ensureSpreadsheetDraftRows<Row>(
  rows: Row[],
  visibleRowTarget: number,
  createRow: () => Row,
  isBlankRow: (row: Row) => boolean,
  minimumTrailingDrafts = 1,
): void {
  const meaningfulRows = rows.filter((row) => !isBlankRow(row)).length
  const target = Math.max(
    Math.max(1, visibleRowTarget),
    meaningfulRows + Math.max(1, minimumTrailingDrafts),
  )
  while (rows.length < target) rows.push(createRow())
}

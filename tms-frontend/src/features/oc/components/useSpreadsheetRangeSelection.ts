import { computed, onBeforeUnmount, onMounted, ref, type ComputedRef, type Ref } from 'vue'

export interface SpreadsheetRowIdentity {
  key: string
}

export interface SpreadsheetCellPosition<Column extends string> {
  rowKey: string
  column: Column
}

export interface SpreadsheetRangeSlice<Row, Column extends string> {
  rows: Row[]
  columns: Column[]
  startRowIndex: number
  startColumnIndex: number
  endRowIndex: number
  endColumnIndex: number
}

const spreadsheetEditorSelector = [
  'input',
  'textarea',
  'select',
  'button',
  '[role="combobox"]',
  '[contenteditable]:not([contenteditable="false"])',
].join(', ')

export function shouldHandleSpreadsheetClearKey(event: KeyboardEvent): boolean {
  if (event.key !== 'Delete') return false
  if (!(event.target instanceof Element)) return true
  if (event.target instanceof HTMLElement && event.target.contentEditable === 'true') return false
  return event.target.closest(spreadsheetEditorSelector) === null
}

export function useSpreadsheetRangeSelection<
  Row extends SpreadsheetRowIdentity,
  Column extends string,
>(rows: ComputedRef<Row[]>, columns: ComputedRef<Column[]>) {
  const anchor = ref<SpreadsheetCellPosition<Column> | null>(null) as Ref<SpreadsheetCellPosition<Column> | null>
  const focus = ref<SpreadsheetCellPosition<Column> | null>(null) as Ref<SpreadsheetCellPosition<Column> | null>
  const dragging = ref(false)

  const rangeSlice = computed<SpreadsheetRangeSlice<Row, Column> | null>(() => {
    if (!anchor.value || !focus.value) return null
    const anchorRow = rows.value.findIndex((row) => row.key === anchor.value?.rowKey)
    const focusRow = rows.value.findIndex((row) => row.key === focus.value?.rowKey)
    const anchorColumn = columns.value.indexOf(anchor.value.column)
    const focusColumn = columns.value.indexOf(focus.value.column)
    if (anchorRow < 0 || focusRow < 0 || anchorColumn < 0 || focusColumn < 0) return null
    const startRowIndex = Math.min(anchorRow, focusRow)
    const endRowIndex = Math.max(anchorRow, focusRow)
    const startColumnIndex = Math.min(anchorColumn, focusColumn)
    const endColumnIndex = Math.max(anchorColumn, focusColumn)
    return {
      rows: rows.value.slice(startRowIndex, endRowIndex + 1),
      columns: columns.value.slice(startColumnIndex, endColumnIndex + 1),
      startRowIndex,
      startColumnIndex,
      endRowIndex,
      endColumnIndex,
    }
  })

  const selectedCellCount = computed(() => {
    const slice = rangeSlice.value
    return slice ? slice.rows.length * slice.columns.length : 0
  })

  const rangeLabel = computed(() => {
    const slice = rangeSlice.value
    if (!slice) return ''
    const start = `${columnLetter(slice.startColumnIndex)}${slice.startRowIndex + 1}`
    const end = `${columnLetter(slice.endColumnIndex)}${slice.endRowIndex + 1}`
    return start === end ? start : `${start}:${end}`
  })

  function startSelection(rowKey: string, column: Column, event: MouseEvent): void {
    if (event.button !== 0) return
    const position = { rowKey, column }
    if (!event.shiftKey || !anchor.value) anchor.value = position
    focus.value = position
    dragging.value = true
  }

  function extendSelection(rowKey: string, column: Column): void {
    if (!dragging.value) return
    focus.value = { rowKey, column }
  }

  function selectSingle(rowKey: string, column: Column): void {
    const position = { rowKey, column }
    anchor.value = position
    focus.value = position
  }

  function setSelection(start: SpreadsheetCellPosition<Column>, end: SpreadsheetCellPosition<Column>): void {
    anchor.value = start
    focus.value = end
  }

  function isSelected(rowKey: string, column: Column): boolean {
    const slice = rangeSlice.value
    return Boolean(slice?.rows.some((row) => row.key === rowKey) && slice.columns.includes(column))
  }

  function clearSelection(): void {
    anchor.value = null
    focus.value = null
    dragging.value = false
  }

  function stopDragging(): void {
    dragging.value = false
  }

  onMounted(() => document.addEventListener('mouseup', stopDragging))
  onBeforeUnmount(() => document.removeEventListener('mouseup', stopDragging))

  return {
    anchor,
    focus,
    dragging,
    rangeSlice,
    rangeLabel,
    selectedCellCount,
    startSelection,
    extendSelection,
    selectSingle,
    setSelection,
    isSelected,
    clearSelection,
  }
}

export function parseTabularClipboard(text: string): string[][] {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((line, index, lines) => line.length > 0 || index < lines.length - 1)
    .map((line) => line.split('\t'))
}

export function serializeTabularCells<Row, Column extends string>(
  rows: Row[],
  columns: Column[],
  readValue: (row: Row, column: Column) => unknown,
): string {
  return rows
    .map((row) => columns
      .map((column) => String(readValue(row, column) ?? '').replace(/[\t\r\n]+/g, ' '))
      .join('\t'))
    .join('\n')
}

function columnLetter(index: number): string {
  let value = Math.max(0, index) + 1
  let result = ''
  while (value > 0) {
    value -= 1
    result = String.fromCharCode(65 + (value % 26)) + result
    value = Math.floor(value / 26)
  }
  return result
}

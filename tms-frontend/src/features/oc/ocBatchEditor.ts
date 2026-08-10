import type { BatchRequest, OcDraftRow } from './ocTypes'

export function parseClipboardMatrix(text: string): string[][] {
  const rows = text.split(/\r?\n/).map((row) => row.split('\t'))
  while (rows.length > 0 && rows.at(-1)?.every((cell) => cell.trim() === '')) {
    rows.pop()
  }
  return rows
}

export function applyClipboardMatrix<T extends Record<string, unknown>>(
  rows: T[],
  matrix: string[][],
  startRow: number,
  startColumn: number,
  columns: readonly (keyof T)[],
  createRow: () => T,
): T[] {
  const firstRow = Math.max(0, startRow)
  const firstColumn = Math.max(0, startColumn)
  if (firstColumn >= columns.length) return rows

  const result = rows.map((row) => ({ ...row }))

  matrix.forEach((clipboardRow, rowOffset) => {
    const targetRowIndex = firstRow + rowOffset
    while (result.length <= targetRowIndex) {
      result.push(createRow())
    }

    const targetRow = { ...result[targetRowIndex] }
    clipboardRow.forEach((cell, columnOffset) => {
      const column = columns[firstColumn + columnOffset]
      if (column !== undefined) {
        Object.assign(targetRow, { [column]: cell })
      }
    })
    result[targetRowIndex] = targetRow
  })

  return result
}

function valuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((value, index) => valuesEqual(value, right[index]))
  }
  if (
    typeof left !== 'object' ||
    left === null ||
    typeof right !== 'object' ||
    right === null
  ) {
    return false
  }

  const leftRecord = left as Record<string, unknown>
  const rightRecord = right as Record<string, unknown>
  const leftKeys = Object.keys(leftRecord)
  const rightKeys = Object.keys(rightRecord)
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key) => Object.hasOwn(rightRecord, key) && valuesEqual(leftRecord[key], rightRecord[key]),
    )
  )
}

function expectedUpdatedAt<T>(row: OcDraftRow<T>): string {
  if (!row.expectedUpdatedAt) {
    throw new Error(`OC draft row ${row.key} is missing expectedUpdatedAt.`)
  }
  return row.expectedUpdatedAt
}

export function buildBatchRequest<T>(rows: readonly OcDraftRow<T>[]): BatchRequest<T> {
  const request: BatchRequest<T> = { creates: [], updates: [], deletes: [] }

  rows.forEach((row) => {
    if (row.deleted) {
      if (row.id !== undefined) {
        request.deletes.push({
          id: row.id,
          expected_updated_at: expectedUpdatedAt(row),
        })
      }
      return
    }

    if (row.id === undefined) {
      request.creates.push({ values: row.values })
      return
    }

    if (
      row.original !== undefined &&
      row.values !== row.original &&
      valuesEqual(row.values, row.original)
    ) {
      return
    }

    request.updates.push({
      id: row.id,
      expected_updated_at: expectedUpdatedAt(row),
      values: row.values,
    })
  })

  return request
}

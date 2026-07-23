import { describe, expect, it } from 'vitest'

import {
  mergeSamplePdfFiles,
  SAMPLE_PDF_FILE_LIMIT,
} from './sampleAutomationPdfFiles'

describe('sampleAutomationPdfFiles', () => {
  it('appends PDFs across repeated picker or drop operations and preserves order', () => {
    const first = pdf('SO 658.pdf', 10, 1)
    const second = pdf('SO 659.pdf', 20, 2)
    const third = pdf('SO 660.pdf', 30, 3)

    const initial = mergeSamplePdfFiles([], [first])
    const appended = mergeSamplePdfFiles(initial.files, [second, third])

    expect(appended.files).toEqual([first, second, third])
    expect(appended.addedCount).toBe(2)
  })

  it('does not add the same local PDF twice', () => {
    const first = pdf('SO 658.pdf', 10, 1)
    const duplicate = pdf('SO 658.pdf', 10, 1)

    const result = mergeSamplePdfFiles([first], [duplicate])

    expect(result.files).toEqual([first])
    expect(result.duplicateCount).toBe(1)
  })

  it('keeps the backend-aligned maximum while accepting as many files as fit', () => {
    const current = Array.from(
      { length: SAMPLE_PDF_FILE_LIMIT - 1 },
      (_, index) => pdf(`SO ${index}.pdf`, index + 1, index + 1),
    )
    const accepted = pdf('accepted.pdf', 1001, 1001)
    const overflow = pdf('overflow.pdf', 1002, 1002)

    const result = mergeSamplePdfFiles(current, [accepted, overflow])

    expect(result.files).toHaveLength(SAMPLE_PDF_FILE_LIMIT)
    expect(result.files.at(-1)).toBe(accepted)
    expect(result.overflowCount).toBe(1)
  })
})

function pdf(name: string, size: number, lastModified: number): File {
  return new File([new Uint8Array(size)], name, { type: 'application/pdf', lastModified })
}

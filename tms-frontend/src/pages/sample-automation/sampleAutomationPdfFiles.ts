export const SAMPLE_PDF_FILE_LIMIT = 100

export interface SamplePdfFileMergeResult {
  files: File[]
  addedCount: number
  duplicateCount: number
  overflowCount: number
}

export function mergeSamplePdfFiles(
  currentFiles: File[],
  incomingFiles: File[],
  limit = SAMPLE_PDF_FILE_LIMIT,
): SamplePdfFileMergeResult {
  const files: File[] = []
  const identities = new Set<string>()

  currentFiles.forEach((file) => {
    const identity = samplePdfFileIdentity(file)
    if (identities.has(identity) || files.length >= limit) return
    identities.add(identity)
    files.push(file)
  })

  let addedCount = 0
  let duplicateCount = 0
  let overflowCount = 0
  incomingFiles.forEach((file) => {
    const identity = samplePdfFileIdentity(file)
    if (identities.has(identity)) {
      duplicateCount += 1
      return
    }
    if (files.length >= limit) {
      overflowCount += 1
      return
    }
    identities.add(identity)
    files.push(file)
    addedCount += 1
  })

  return { files, addedCount, duplicateCount, overflowCount }
}

function samplePdfFileIdentity(file: File): string {
  const relativePath = String(file.webkitRelativePath || '').toLocaleLowerCase()
  return [relativePath, file.name.toLocaleLowerCase(), file.size, file.lastModified].join('\u0000')
}

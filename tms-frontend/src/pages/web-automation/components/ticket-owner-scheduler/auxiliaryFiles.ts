export type ScheduleAuxiliaryFile = {
  fileName: string
  fileSize: number
  sha256: string
  uploadedAt: string
}

export type ScheduleAuxiliaryFiles = {
  release: ScheduleAuxiliaryFile[]
  factoryPrice: ScheduleAuxiliaryFile[]
}

export function emptyScheduleAuxiliaryFiles(): ScheduleAuxiliaryFiles {
  return {
    release: [],
    factoryPrice: [],
  }
}

export function normalizeScheduleAuxiliaryFiles(value: unknown): ScheduleAuxiliaryFiles {
  const source = value && typeof value === 'object'
    ? value as Partial<Record<keyof ScheduleAuxiliaryFiles, unknown>>
    : {}
  return {
    release: normalizeScheduleAuxiliaryFileList(source.release),
    factoryPrice: normalizeScheduleAuxiliaryFileList(source.factoryPrice),
  }
}

export function scheduleAuxiliaryFileCount(value: ScheduleAuxiliaryFiles): number {
  return value.release.length + value.factoryPrice.length
}

function normalizeScheduleAuxiliaryFileList(value: unknown): ScheduleAuxiliaryFile[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const file = item as Partial<ScheduleAuxiliaryFile>
    const fileName = String(file.fileName || '').trim()
    if (!fileName) return []
    return [{
      fileName,
      fileSize: Math.max(0, Number(file.fileSize) || 0),
      sha256: String(file.sha256 || ''),
      uploadedAt: String(file.uploadedAt || ''),
    }]
  })
}

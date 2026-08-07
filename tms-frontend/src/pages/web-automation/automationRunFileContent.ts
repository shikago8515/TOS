import type { AutomationRunFileInput } from './webAutomationApi'

export async function attachAutomationRunFileContents(
  files: AutomationRunFileInput[],
): Promise<AutomationRunFileInput[]> {
  const resultFiles = files.filter(file => file.fileRole !== 'result_json')
  return Promise.all(resultFiles.map(attachAutomationRunFileContent))
}

export async function downloadAutomationRunFiles(
  files: AutomationRunFileInput[],
): Promise<File[]> {
  const attachedFiles = await attachAutomationRunFileContents(files)
  return attachedFiles.flatMap((file) => {
    if (!file.contentBase64) return []
    return [createUploadFileFromBase64(
      file.contentBase64,
      file.fileName || 'automation-artifact',
      file.contentType || 'application/octet-stream',
    )]
  })
}

export function createUploadFileFromBase64(
  rawBase64: string,
  fileName: string,
  contentType: string,
): File {
  const normalizedBase64 = rawBase64.replace(/^data:.*;base64,/, '')
  const binary = globalThis.atob(normalizedBase64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return new File([bytes], fileName, { type: contentType })
}

async function attachAutomationRunFileContent(
  file: AutomationRunFileInput,
): Promise<AutomationRunFileInput> {
  if (file.contentBase64) return file

  try {
    const response = await fetch(file.url)
    if (!response.ok) return file
    const blob = await response.blob()
    if (!blob.size) return file
    return {
      ...file,
      contentType: file.contentType || blob.type || 'application/octet-stream',
      contentBase64: arrayBufferToBase64(await blob.arrayBuffer()),
    }
  } catch {
    return file
  }
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  const chunkSize = 0x8000
  let binary = ''
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize))
  }
  return globalThis.btoa(binary)
}

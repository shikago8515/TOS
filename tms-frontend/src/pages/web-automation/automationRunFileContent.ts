import type { AutomationRunFileInput } from './webAutomationApi'

export async function attachAutomationRunFileContents(
  files: AutomationRunFileInput[],
): Promise<AutomationRunFileInput[]> {
  const resultFiles = files.filter(file => file.fileRole !== 'result_json')
  return Promise.all(resultFiles.map(attachAutomationRunFileContent))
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

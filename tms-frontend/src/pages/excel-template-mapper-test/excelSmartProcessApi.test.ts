import { beforeEach, describe, expect, it, vi } from 'vitest'

import { postFormData, requestBackendJson } from '../../shared/api/backendClient'
import {
  deleteExcelSmartDetection,
  detectExcelSmartBusiness,
  dispatchExcelSmartBusiness,
  getExcelSmartArchiveStatus,
  retryExcelSmartArchive,
} from './excelSmartProcessApi'

vi.mock('../../shared/api/backendClient', () => ({
  postFormData: vi.fn(),
  requestBackendJson: vi.fn(),
}))

describe('excelSmartProcessApi', () => {
  beforeEach(() => {
    vi.mocked(postFormData).mockReset()
    vi.mocked(requestBackendJson).mockReset()
  })

  it('uploads all workbooks once for deterministic detection', async () => {
    vi.mocked(postFormData).mockResolvedValue({
      detection_id: 'detection-1',
      expires_at: '2026-07-15T09:00:00Z',
      files: [],
      candidates: [],
      selected_module_id: '',
    })
    const files = [
      new File(['outbound'], 'outbound.xlsx'),
      new File(['tms'], 'tms.xlsx'),
    ]
    const onProgress = vi.fn()

    await detectExcelSmartBusiness(files, onProgress)

    const request = vi.mocked(postFormData).mock.calls[0]?.[0]
    expect(request?.path).toBe('/api/excel-template-mapper/detect')
    expect(request?.formData.getAll('files')).toEqual(files)
    expect(request?.formData.has('preferred_module_id')).toBe(false)
    expect(request?.onProgress).toBe(onProgress)
  })

  it('passes preferred module context for scoped detection', async () => {
    vi.mocked(postFormData).mockResolvedValue({
      detection_id: 'detection-1',
      expires_at: '2026-07-15T09:00:00Z',
      files: [],
      candidates: [],
      selected_module_id: 'jane-outbound-compare',
    })
    const files = [new File(['tms'], 'tms.xlsx')]

    await detectExcelSmartBusiness(files, undefined, {
      preferredModuleId: 'jane-outbound-compare',
    })

    const request = vi.mocked(postFormData).mock.calls[0]?.[0]
    expect(request?.formData.get('preferred_module_id')).toBe('jane-outbound-compare')
  })

  it('dispatches confirmed roles without uploading files again', async () => {
    vi.mocked(requestBackendJson).mockResolvedValue({ success: true })
    const body = {
      detection_id: 'a'.repeat(32),
      module_id: 'jane-outbound-compare',
      role_assignments: [
        { role_id: 'outbound_file', file_ids: ['file-1'] },
        { role_id: 'tms_file', file_ids: ['file-2'] },
      ],
      parameters: {},
    }

    await dispatchExcelSmartBusiness(body)

    expect(requestBackendJson).toHaveBeenCalledWith({
      method: 'POST',
      path: '/api/excel-template-mapper/dispatch',
      body,
      timeoutMs: 0,
    })
  })

  it('deletes a detection session when reset is requested', async () => {
    vi.mocked(requestBackendJson).mockResolvedValue({})

    await deleteExcelSmartDetection('a'.repeat(32))

    expect(requestBackendJson).toHaveBeenCalledWith({
      method: 'DELETE',
      path: `/api/excel-template-mapper/detections/${'a'.repeat(32)}`,
    })
  })

  it('reads the background archive status', async () => {
    vi.mocked(requestBackendJson).mockResolvedValue({ status: 'processing' })

    await getExcelSmartArchiveStatus('a'.repeat(32))

    expect(requestBackendJson).toHaveBeenCalledWith({
      path: `/api/excel-template-mapper/archive-jobs/${'a'.repeat(32)}`,
    })
  })

  it('retries incomplete background archive artifacts', async () => {
    vi.mocked(requestBackendJson).mockResolvedValue({ status: 'queued' })

    await retryExcelSmartArchive('a'.repeat(32))

    expect(requestBackendJson).toHaveBeenCalledWith({
      method: 'POST',
      path: `/api/excel-template-mapper/archive-jobs/${'a'.repeat(32)}/retry`,
    })
  })
})

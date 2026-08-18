import { beforeEach, describe, expect, it, vi } from 'vitest'

import { buildBackendDownloadUrl, postFormData } from '../../shared/api/backendClient'
import {
  downloadExcelTemplateMapperResult,
  inspectExcelTemplateMapperWorkbook,
  processExcelTemplateMapperFiles,
} from './excelTemplateMapperApi'

vi.mock('../../shared/api/backendClient', () => ({
  buildBackendDownloadUrl: vi.fn(),
  postFormData: vi.fn(),
}))

describe('excelTemplateMapperApi', () => {
  beforeEach(() => {
    vi.mocked(postFormData).mockReset()
    vi.mocked(buildBackendDownloadUrl).mockReset()
  })

  it('posts a workbook to inspect headers with sheet and header row options', async () => {
    vi.mocked(postFormData).mockResolvedValue({
      sheets: [],
      selected_sheet: {
        name: 'Sheet1',
        header_row: 2,
        max_row: 10,
        max_column: 3,
        data_row_count: 8,
        headers: [],
        sample_rows: [],
      },
    })
    const file = new File(['source'], 'source.xlsx')

    await inspectExcelTemplateMapperWorkbook({
      file,
      sheetName: 'Sheet1',
      headerRow: 2,
    })

    const request = vi.mocked(postFormData).mock.calls[0]?.[0]
    expect(request?.path).toBe('/api/excel-template-mapper/inspect')
    expect(request?.formData.get('excel_file')).toBe(file)
    expect(request?.formData.get('sheet_name')).toBe('Sheet1')
    expect(request?.formData.get('header_row')).toBe('2')
  })

  it('posts explicit source and template workbook roles', async () => {
    vi.mocked(postFormData).mockResolvedValue({
      sheets: [],
      selected_sheet: {
        name: 'Sheet1',
        header_row: 1,
        max_row: 1,
        max_column: 1,
        data_row_count: 0,
        headers: [],
        sample_rows: [],
      },
    })
    const source = new File(['source'], 'source.xls')
    const template = new File(['template'], 'template.xlsm')

    await inspectExcelTemplateMapperWorkbook({ file: source, workbookRole: 'source', headerRow: 1 })
    await inspectExcelTemplateMapperWorkbook({ file: template, workbookRole: 'template', headerRow: 1 })

    expect(vi.mocked(postFormData).mock.calls[0]?.[0].formData.get('workbook_role')).toBe('source')
    expect(vi.mocked(postFormData).mock.calls[1]?.[0].formData.get('workbook_role')).toBe('template')
  })

  it('rejects zero or two template sources before posting process data', async () => {
    const sourceFile = new File(['source'], 'source.xlsx')
    const templateFile = new File(['template'], 'template.xlsx')
    const config = {
      source_sheet_name: 'Source',
      template_sheet_name: 'Template',
      source_header_row: 1,
      source_data_start_row: 2,
      template_header_row: 1,
      template_data_start_row: 2,
      mappings: [],
    }

    await expect(processExcelTemplateMapperFiles({ sourceFile, config }, vi.fn()))
      .rejects.toThrow('请选择一个模板来源')
    await expect(processExcelTemplateMapperFiles({ sourceFile, templateFile, templateId: 7, config }, vi.fn()))
      .rejects.toThrow('模板文件和模板中心记录不能同时使用')
    expect(postFormData).not.toHaveBeenCalled()
  })

  it('posts source, template and mapping config for processing', async () => {
    vi.mocked(postFormData).mockResolvedValue({
      success: true,
      message: 'ok',
      output_file: 'excel_template_mapper_result.xlsx',
    })
    const sourceFile = new File(['source'], 'source.xlsx')
    const templateFile = new File(['template'], 'template.xlsx')
    const onProgress = vi.fn()

    await processExcelTemplateMapperFiles(
      {
        sourceFile,
        templateFile,
        config: {
          source_sheet_name: 'Source',
          template_sheet_name: 'Template',
          source_header_row: 1,
          source_data_start_row: 2,
          template_header_row: 1,
          template_data_start_row: 2,
          mappings: [
            { target_column: 1, source_column: 1, target_header: 'Order', required: true },
          ],
        },
      },
      onProgress,
    )

    const request = vi.mocked(postFormData).mock.calls[0]?.[0]
    expect(request?.path).toBe('/api/excel-template-mapper/process')
    expect(request?.onProgress).toBe(onProgress)
    expect(request?.formData.get('source_file')).toBe(sourceFile)
    expect(request?.formData.get('template_file')).toBe(templateFile)
    expect(JSON.parse(String(request?.formData.get('config_json')))).toMatchObject({
      source_sheet_name: 'Source',
      template_sheet_name: 'Template',
      mappings: [{ target_column: 1, source_column: 1, target_header: 'Order', required: true }],
    })
  })

  it('posts only template_id when template center is selected', async () => {
    vi.mocked(postFormData).mockResolvedValue({ success: true, message: 'ok' })
    const sourceFile = new File(['source'], 'source.xlsx')

    await processExcelTemplateMapperFiles({
      sourceFile,
      templateId: 9,
      config: {
        source_sheet_name: 'Source',
        template_sheet_name: 'Template',
        source_header_row: 1,
        source_data_start_row: 2,
        template_header_row: 1,
        template_data_start_row: 2,
        mappings: [],
      },
    }, vi.fn())

    const formData = vi.mocked(postFormData).mock.calls[0]?.[0].formData
    expect(formData.get('template_id')).toBe('9')
    expect(formData.has('template_file')).toBe(false)
  })

  it('builds the result download URL from the mapper download endpoint', async () => {
    vi.mocked(buildBackendDownloadUrl).mockResolvedValue('http://localhost/download/result.xlsx')

    await downloadExcelTemplateMapperResult('result.xlsx')

    expect(buildBackendDownloadUrl).toHaveBeenCalledWith('/api/excel-template-mapper/download/result.xlsx')
  })
})

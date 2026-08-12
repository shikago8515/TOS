# 通用 Excel 模板映射正确性加固 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 防止模板映射在文件、模板、Sheet 或表头上下文变化后误用旧映射，并让 `.xlsx/.xlsm` 模板的替换写入、宏保留、公式延展和旧数据清理行为可预测。

**Architecture:** 前端以纯函数生成映射上下文 key，并用检查 generation 阻止过期异步结果覆盖当前状态；模板来源在上传文件与模板中心之间保持互斥。后端在 API 边界校验模板角色和扩展名，在 mapper module 内再次校验工作簿能力、快照种子行、清空受管理数据区并写入结果，同时通过增量 `template_warnings` 契约返回非阻断模板诊断。

**Tech Stack:** Vue 3 Composition API、TypeScript 5.9、Vitest、FastAPI、Python 3、`openpyxl`、`xlrd`、`unittest`。

## Global Constraints

- 全程保持 `/api/excel-template-mapper/inspect`、`/process`、`/download/{filename}`、module id `excel-template-mapper-test` 和既有响应字段兼容。
- 源文件继续支持 `.xls/.xlsx/.xlsm`；模板只支持 `.xlsx/.xlsm`，`.xls` 模板返回明确 `400`。
- `.xlsm` 结果保持 `.xlsm` 并保留 `vbaProject.bin`；包含 VBA 数字签名或 ActiveX 的模板在保存前拒绝。
- 默认语义固定为替换受管理数据区，不实现追加模式，不引入新依赖。
- 不修改智能识别 registry、候选排序、归档 Outbox、聚合历史页或整体视觉布局。
- TypeScript 不新增 `any`；Python 新函数必须有参数与返回值类型。
- 生产代码不新增 `console.log()` 或 `print()`，错误消息不得泄露内部路径。
- 未经用户明确授权，不执行 `git add`、`commit`、`push`、`pull`、`merge`、`rebase` 或发布操作；各任务以测试通过和 `git diff --check` 作为检查点。

## File Structure

- `tms-frontend/src/pages/excel-template-mapper-test/excelTemplateMapperModel.ts`：映射上下文、模板格式常量、自动映射和重复表头诊断的纯函数。
- `tms-frontend/src/pages/excel-template-mapper-test/excelTemplateMapperApi.ts`：`workbook_role`、互斥模板来源和 `template_warnings` 的前端 API 契约。
- `tms-frontend/src/pages/excel-template-mapper-test/ExcelTemplateMapperTestPage.vue`：页面状态编排、generation 防竞态、模板来源切换和 warning 展示。
- `tms-frontend/src/pages/excel-template-mapper-test/excelTemplateMapperPageSource.test.ts`：锁定页面必须使用上下文 key、generation 和互斥模板来源。
- `tms-backend/modules/excel_template_mapper_module.py`：模板能力校验、种子行快照、替换写入、公式转换和模板 warning。
- `tms-backend/api/excel_template_mapper_api.py`：角色/扩展名校验、互斥上传参数、媒体类型和响应封装。
- `tms-backend/tests/test_excel_template_mapper_module.py`：工作簿级行为测试。
- `tms-backend/tests/test_excel_template_mapper_api.py`：HTTP 契约和兼容性测试。
- `tms-backend/README.md`：当前有效格式和写入语义说明。

---

### Task 1: 建立前端映射上下文与安全自动匹配模型

**Files:**
- Modify: `tms-frontend/src/pages/excel-template-mapper-test/excelTemplateMapperModel.ts:1-82`
- Modify: `tms-frontend/src/pages/excel-template-mapper-test/excelTemplateMapperModel.test.ts:1-48`

**Interfaces:**
- Produces: `EXCEL_TEMPLATE_ACCEPT`、`EXCEL_TEMPLATE_ACCEPT_LABEL`、`ExcelTemplateSourceMode`、`ExcelTemplateMappingContext`、`toExcelTemplateFileIdentity(file)`、`buildExcelTemplateMappingContextKey(context)`、`isInspectionResponseCurrent(...)`、`buildAutoFieldMappingResult(...)`、`isSupportedExcelTemplateFilename(filename)`。
- Preserves: `buildAutoFieldMappings(...)` 继续返回映射数组，作为兼容 wrapper。

- [ ] **Step 1: 为模板格式、上下文 key 和竞态判断写失败测试**

在 `excelTemplateMapperModel.test.ts` 增加：

```ts
import {
  buildExcelTemplateMappingContextKey,
  isInspectionResponseCurrent,
  isSupportedExcelTemplateFilename,
} from './excelTemplateMapperModel'

it('binds a mapping to the exact source, template and sheet context', () => {
  const base = {
    sourceFile: { name: 'source.xlsx', size: 10, lastModified: 100 },
    templateSourceMode: 'upload' as const,
    templateFile: { name: 'template.xlsx', size: 20, lastModified: 200 },
    templateId: 0,
    sourceSheetName: 'Source',
    sourceHeaderRow: 1,
    templateSheetName: 'Template',
    templateHeaderRow: 1,
  }

  const original = buildExcelTemplateMappingContextKey(base)
  expect(buildExcelTemplateMappingContextKey({ ...base, sourceSheetName: 'Other' })).not.toBe(original)
  expect(buildExcelTemplateMappingContextKey({
    ...base,
    templateSourceMode: 'template-center',
    templateFile: null,
    templateId: 8,
  })).not.toBe(original)
})

it('rejects stale inspection results', () => {
  expect(isInspectionResponseCurrent(3, 3, 'context-a', 'context-a')).toBe(true)
  expect(isInspectionResponseCurrent(2, 3, 'context-a', 'context-a')).toBe(false)
  expect(isInspectionResponseCurrent(3, 3, 'context-a', 'context-b')).toBe(false)
  expect(isInspectionResponseCurrent(3, 3, '', '')).toBe(false)
})

it('accepts xlsx and xlsm templates but rejects xls templates', () => {
  expect(isSupportedExcelTemplateFilename('template.xlsx')).toBe(true)
  expect(isSupportedExcelTemplateFilename('template.XLSM')).toBe(true)
  expect(isSupportedExcelTemplateFilename('template.xls')).toBe(false)
})
```

- [ ] **Step 2: 运行测试并确认因导出不存在而失败**

Run:

```powershell
cd tms-frontend
npm exec -- vitest run src/pages/excel-template-mapper-test/excelTemplateMapperModel.test.ts
```

Expected: FAIL，错误包含 `has no exported member 'buildExcelTemplateMappingContextKey'`。

- [ ] **Step 3: 添加上下文和模板格式纯函数**

在 `excelTemplateMapperModel.ts` 增加以下明确类型和实现：

```ts
export const EXCEL_TEMPLATE_ACCEPT = '.xlsx,.xlsm'
export const EXCEL_TEMPLATE_ACCEPT_LABEL = '支持 .xlsx / .xlsm'

export type ExcelTemplateSourceMode = 'upload' | 'template-center'

export interface ExcelTemplateFileIdentity {
  name: string
  size: number
  lastModified: number
}

export interface ExcelTemplateMappingContext {
  sourceFile: ExcelTemplateFileIdentity | null
  templateSourceMode: ExcelTemplateSourceMode
  templateFile: ExcelTemplateFileIdentity | null
  templateId: number
  sourceSheetName: string
  sourceHeaderRow: number
  templateSheetName: string
  templateHeaderRow: number
}

export function toExcelTemplateFileIdentity(
  file: File | null | undefined,
): ExcelTemplateFileIdentity | null {
  if (!file) return null
  return {
    name: file.name,
    size: file.size,
    lastModified: file.lastModified,
  }
}

export function buildExcelTemplateMappingContextKey(
  context: ExcelTemplateMappingContext,
): string {
  if (!context.sourceFile) return ''
  const templateIdentity = context.templateSourceMode === 'upload'
    ? context.templateFile
    : context.templateId > 0 ? context.templateId : null
  if (!templateIdentity) return ''
  return JSON.stringify([
    context.sourceFile,
    context.templateSourceMode,
    templateIdentity,
    context.sourceSheetName,
    context.sourceHeaderRow,
    context.templateSheetName,
    context.templateHeaderRow,
  ])
}

export function isInspectionResponseCurrent(
  requestGeneration: number,
  currentGeneration: number,
  requestedContextKey: string,
  currentContextKey: string,
): boolean {
  return requestedContextKey.length > 0
    && requestGeneration === currentGeneration
    && requestedContextKey === currentContextKey
}

export function isSupportedExcelTemplateFilename(filename: string): boolean {
  return /\.(xlsx|xlsm)$/i.test(filename.trim())
}
```

同时删除不再使用的 `excelTemplateMapperStorageKey` 导出；旧 key 只在页面迁移清理时以字面量使用一次，不再代表可恢复配置。

- [ ] **Step 4: 为重复和空表头写失败测试**

```ts
import { buildAutoFieldMappingResult } from './excelTemplateMapperModel'

it('skips empty target headers and refuses ambiguous duplicate matches', () => {
  const result = buildAutoFieldMappingResult(
    [
      { index: 1, letter: 'A', label: 'PO Number', sample_value: '1' },
      { index: 2, letter: 'B', label: 'PO_Number', sample_value: '2' },
      { index: 3, letter: 'C', label: 'Style', sample_value: 'Jacket' },
    ],
    [
      { index: 1, letter: 'A', label: 'PO Number', sample_value: '' },
      { index: 2, letter: 'B', label: '', sample_value: '' },
      { index: 3, letter: 'C', label: 'Style', sample_value: '' },
      { index: 4, letter: 'D', label: 'Style', sample_value: '' },
    ],
  )

  expect(result.mappings.map((item) => item.targetColumn)).toEqual([1, 3, 4])
  expect(result.mappings.map((item) => item.sourceColumn)).toEqual([0, 0, 0])
  expect(result.issues).toEqual(expect.arrayContaining([
    '源文件存在重复字段：PO Number',
    '模板存在重复字段：Style',
  ]))
})
```

- [ ] **Step 5: 实现诊断版自动映射并保留兼容 wrapper**

```ts
export interface ExcelTemplateMappingBuildResult {
  mappings: ExcelTemplateMapperFieldMapping[]
  issues: string[]
}

export function buildAutoFieldMappingResult(
  sourceHeaders: readonly ExcelTemplateMapperHeader[],
  templateHeaders: readonly ExcelTemplateMapperHeader[],
): ExcelTemplateMappingBuildResult {
  const usableSources = sourceHeaders.filter((header) => header.label.trim())
  const usableTargets = templateHeaders.filter((header) => header.label.trim())
  const sourceGroups = groupHeadersByNormalizedLabel(usableSources)
  const targetGroups = groupHeadersByNormalizedLabel(usableTargets)
  const issues: string[] = []

  for (const headers of sourceGroups.values()) {
    if (headers.length > 1) issues.push(`源文件存在重复字段：${headers[0].label}`)
  }
  for (const headers of targetGroups.values()) {
    if (headers.length > 1) issues.push(`模板存在重复字段：${headers[0].label}`)
  }

  const mappings = usableTargets.map((target) => {
    const key = normalizeExcelFieldLabel(target.label)
    const sourceCandidates = sourceGroups.get(key) ?? []
    const targetCandidates = targetGroups.get(key) ?? []
    const source = sourceCandidates.length === 1 && targetCandidates.length === 1
      ? sourceCandidates[0]
      : undefined
    return {
      targetColumn: target.index,
      targetHeader: target.label,
      sourceColumn: source?.index ?? 0,
      sourceHeader: source?.label ?? '',
      required: true,
    }
  })
  return { mappings, issues: Array.from(new Set(issues)) }
}

function groupHeadersByNormalizedLabel(
  headers: readonly ExcelTemplateMapperHeader[],
): Map<string, ExcelTemplateMapperHeader[]> {
  const groups = new Map<string, ExcelTemplateMapperHeader[]>()
  for (const header of headers) {
    const key = normalizeExcelFieldLabel(header.label)
    groups.set(key, [...(groups.get(key) ?? []), header])
  }
  return groups
}

export function buildAutoFieldMappings(
  sourceHeaders: readonly ExcelTemplateMapperHeader[],
  templateHeaders: readonly ExcelTemplateMapperHeader[],
): ExcelTemplateMapperFieldMapping[] {
  return buildAutoFieldMappingResult(sourceHeaders, templateHeaders).mappings
}
```

- [ ] **Step 6: 运行模型测试并检查工作区**

Run:

```powershell
cd tms-frontend
npm exec -- vitest run src/pages/excel-template-mapper-test/excelTemplateMapperModel.test.ts
cd ..
git diff --check
```

Expected: 模型测试全部 PASS；`git diff --check` 无输出。不要 stage 或 commit。

---

### Task 2: 收紧前端 API 契约和模板来源互斥

**Files:**
- Modify: `tms-frontend/src/pages/excel-template-mapper-test/excelTemplateMapperApi.ts:1-128`
- Modify: `tms-frontend/src/pages/excel-template-mapper-test/excelTemplateMapperApi.test.ts:1-98`

**Interfaces:**
- Consumes: Task 1 的模板来源语义。
- Produces: `ExcelTemplateMapperWorkbookRole`、`workbookRole` 请求字段、可选响应 `template_warnings`；`processExcelTemplateMapperFiles` 保证模板上传和 `templateId` 恰好存在一个。

- [ ] **Step 1: 写 `workbook_role` 和互斥来源失败测试**

```ts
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
    source_sheet_name: 'Source', template_sheet_name: 'Template',
    source_header_row: 1, source_data_start_row: 2,
    template_header_row: 1, template_data_start_row: 2, mappings: [],
  }

  await expect(processExcelTemplateMapperFiles({ sourceFile, config }, vi.fn()))
    .rejects.toThrow('请选择一个模板来源')
  await expect(processExcelTemplateMapperFiles({ sourceFile, templateFile, templateId: 7, config }, vi.fn()))
    .rejects.toThrow('模板文件和模板中心记录不能同时使用')
  expect(postFormData).not.toHaveBeenCalled()
})
```

- [ ] **Step 2: 运行 API 测试并确认失败**

Run: `cd tms-frontend; npm exec -- vitest run src/pages/excel-template-mapper-test/excelTemplateMapperApi.test.ts`

Expected: FAIL，`workbook_role` 为 `null`，且互斥来源没有抛错。

- [ ] **Step 3: 实现角色字段、互斥校验和 warning 类型**

```ts
export type ExcelTemplateMapperWorkbookRole = 'source' | 'template'

export interface InspectExcelTemplateMapperWorkbookRequest {
  file?: File
  templateId?: number
  sheetName?: string
  headerRow: number
  workbookRole?: ExcelTemplateMapperWorkbookRole
}

export interface ExcelTemplateMapperProcessResponse {
  success: boolean
  message: string
  output_file?: string
  source_row_count?: number
  written_row_count?: number
  mapped_field_count?: number
  unmapped_required_fields?: string[]
  template_warnings?: string[]
}

function validateTemplateSource(templateFile?: File | null, templateId?: number | null): void {
  const hasTemplateFile = Boolean(templateFile)
  const hasTemplateId = Number(templateId ?? 0) > 0
  if (!hasTemplateFile && !hasTemplateId) throw new Error('请选择一个模板来源')
  if (hasTemplateFile && hasTemplateId) throw new Error('模板文件和模板中心记录不能同时使用')
}
```

在 inspect 表单中仅当传入角色时追加：

```ts
if (request.workbookRole) {
  formData.append('workbook_role', request.workbookRole)
}
```

在 process 创建 `FormData` 前调用
`validateTemplateSource(request.templateFile, request.templateId)`，保证失败时不发请求。

- [ ] **Step 4: 添加仅使用模板中心的请求测试**

```ts
it('posts only template_id when template center is selected', async () => {
  vi.mocked(postFormData).mockResolvedValue({ success: true, message: 'ok' })
  const sourceFile = new File(['source'], 'source.xlsx')
  await processExcelTemplateMapperFiles({
    sourceFile,
    templateId: 9,
    config: {
      source_sheet_name: 'Source', template_sheet_name: 'Template',
      source_header_row: 1, source_data_start_row: 2,
      template_header_row: 1, template_data_start_row: 2, mappings: [],
    },
  }, vi.fn())

  const formData = vi.mocked(postFormData).mock.calls[0]?.[0].formData
  expect(formData.get('template_id')).toBe('9')
  expect(formData.has('template_file')).toBe(false)
})
```

- [ ] **Step 5: 运行 API 测试和类型检查**

Run:

```powershell
cd tms-frontend
npm exec -- vitest run src/pages/excel-template-mapper-test/excelTemplateMapperApi.test.ts
npm run typecheck
cd ..
git diff --check
```

Expected: API 测试 PASS；页面可能因尚未传 `workbookRole` 但字段可选而继续通过 typecheck；无 whitespace 错误。不要 stage 或 commit。

---

### Task 3: 在后端建立模板格式、宏安全和下载媒体类型契约

**Files:**
- Modify: `tms-backend/modules/excel_template_mapper_module.py:1-170`
- Modify: `tms-backend/api/excel_template_mapper_api.py:46-61, 190-213, 355-471, 474-547`
- Modify: `tms-backend/tests/test_excel_template_mapper_module.py`
- Modify: `tms-backend/tests/test_excel_template_mapper_api.py`

**Interfaces:**
- Produces: `ExcelTemplateMapperModule.validate_template_workbook(path) -> None`、`inspect_workbook(..., workbook_role: str = "source")`、API 表单 `workbook_role`、`_template_download_media_type(filename)`。
- Preserves: 缺省 `workbook_role` 按旧源文件检查行为处理。

- [ ] **Step 1: 写模板扩展名和角色 HTTP 失败测试**

在 API 测试中添加两个测试：

```python
def test_inspect_accepts_xls_source_but_rejects_xls_template(self) -> None:
    client = TestClient(app)
    inspection = {
        "sheets": [],
        "selected_sheet": {
            "name": "Sheet1", "header_row": 1, "max_row": 1,
            "max_column": 1, "data_row_count": 0, "headers": [], "sample_rows": [],
        },
    }
    with patch.object(
        excel_template_mapper_api.excel_template_mapper_module,
        "inspect_workbook",
        return_value=inspection,
    ):
        source_response = client.post(
            "/api/excel-template-mapper/inspect",
            files={"excel_file": ("source.xls", b"legacy", "application/vnd.ms-excel")},
            data={"workbook_role": "source", "header_row": "1"},
        )
        template_response = client.post(
            "/api/excel-template-mapper/inspect",
            files={"excel_file": ("template.xls", b"legacy", "application/vnd.ms-excel")},
            data={"workbook_role": "template", "header_row": "1"},
        )

    self.assertEqual(source_response.status_code, 200)
    self.assertEqual(template_response.status_code, 400)
    self.assertIn("模板文件仅支持 .xlsx / .xlsm", template_response.json()["detail"])

@patch("utils.file_utils.store_excel_upload_backup")
def test_process_rejects_xls_template_upload_and_center_record(
    self,
    _store_excel_upload_backup: Mock,
) -> None:
    client = TestClient(app)
    upload_response = client.post(
        "/api/excel-template-mapper/process",
        files={
            "source_file": ("source.xlsx", self._build_source_workbook()),
            "template_file": ("template.xls", b"legacy", "application/vnd.ms-excel"),
        },
        data={"config_json": "{}"},
    )
    with patch.object(
        excel_template_mapper_api,
        "get_excel_template",
        return_value={
            "id": 7,
            "original_filename": "legacy-template.xls",
            "bucket": "unused",
            "object_key": "unused",
        },
    ):
        center_response = client.post(
            "/api/excel-template-mapper/process",
            files={"source_file": ("source.xlsx", self._build_source_workbook())},
            data={"template_id": "7", "config_json": "{}"},
        )

    self.assertEqual(upload_response.status_code, 400)
    self.assertEqual(center_response.status_code, 400)
    self.assertIn("模板文件仅支持 .xlsx / .xlsm", upload_response.json()["detail"])
    self.assertIn("模板文件仅支持 .xlsx / .xlsm", center_response.json()["detail"])

def test_process_rejects_two_template_sources(self) -> None:
    with patch.object(excel_template_mapper_api, "get_excel_template", return_value={"id": 7}):
        response = TestClient(app).post(
            "/api/excel-template-mapper/process",
            files={
                "source_file": ("source.xlsx", self._build_source_workbook()),
                "template_file": ("template.xlsx", self._build_template_workbook()),
            },
            data={"template_id": "7", "config_json": "{}"},
        )
    self.assertEqual(response.status_code, 400)
    self.assertIn("不能同时使用", response.json()["detail"])
```

- [ ] **Step 2: 运行 API 专项测试并确认失败**

Run: `cd tms-backend; python -m unittest tests.test_excel_template_mapper_api.ExcelTemplateMapperApiTests.test_inspect_accepts_xls_source_but_rejects_xls_template tests.test_excel_template_mapper_api.ExcelTemplateMapperApiTests.test_process_rejects_xls_template_upload_and_center_record tests.test_excel_template_mapper_api.ExcelTemplateMapperApiTests.test_process_rejects_two_template_sources -v`

Expected: 第一个测试的模板请求错误不符合预期或返回 200；第二个请求未在互斥校验处返回。

- [ ] **Step 3: 添加 API 边界校验**

在 API 模块增加：

```python
TEMPLATE_EXTENSIONS = {".xlsx", ".xlsm"}
WORKBOOK_ROLES = {"source", "template"}

def _validate_workbook_role(workbook_role: str) -> str:
    normalized = str(workbook_role or "source").strip().lower()
    if normalized not in WORKBOOK_ROLES:
        raise HTTPException(status_code=400, detail="Excel 文件角色无效")
    return normalized

def _validate_template_filename(filename: Optional[str]) -> str:
    try:
        return validate_upload_filename(filename, TEMPLATE_EXTENSIONS, "模板文件")
    except ValueError as exc:
        if Path(str(filename or "")).suffix.lower() == ".xls":
            raise HTTPException(
                status_code=400,
                detail="模板文件仅支持 .xlsx / .xlsm，请先另存为 .xlsx",
            ) from exc
        raise HTTPException(status_code=400, detail=str(exc)) from exc

def _validate_exclusive_template_source(
    template_file: UploadFile | None,
    template_id: int | None,
) -> None:
    has_file = template_file is not None
    has_id = template_id is not None and template_id > 0
    if has_file and has_id:
        raise HTTPException(status_code=400, detail="模板文件和模板中心记录不能同时使用")
    if not has_file and not has_id:
        raise HTTPException(status_code=400, detail="请上传模板文件或选择模板")
```

`inspect` 新增 `workbook_role: str = Form("source")`；角色为 `template` 时由 resolver 使用 `_validate_template_filename`。`process` 和两个模板 resolver 在复制前执行互斥与模板扩展名校验。模板中心记录的 `original_filename` 也必须走 `_validate_template_filename`。

- [ ] **Step 4: 写旧版源文件、最小 `.xlsm` 夹具和不安全 OOXML 部件失败测试**

测试文件增加 `zipfile`、`unittest.mock.patch` 和 `SheetData` 导入，并增加完整夹具 helper：

```python
def _write_macro_enabled_template(
    self,
    path: Path,
    *,
    extra_parts: tuple[str, ...] = (),
) -> None:
    base_path = path.with_suffix(".xlsx")
    self._write_template_workbook(base_path)
    with zipfile.ZipFile(base_path, "r") as source_zip, zipfile.ZipFile(
        path,
        "w",
        compression=zipfile.ZIP_DEFLATED,
    ) as destination_zip:
        for item in source_zip.infolist():
            payload = source_zip.read(item.filename)
            if item.filename == "[Content_Types].xml":
                text = payload.decode("utf-8").replace(
                    "</Types>",
                    '<Override PartName="/xl/vbaProject.bin" '
                    'ContentType="application/vnd.ms-office.vbaProject"/></Types>',
                )
                payload = text.encode("utf-8")
            elif item.filename == "xl/_rels/workbook.xml.rels":
                relationships = payload.decode("utf-8").replace(
                    "</Relationships>",
                    '<Relationship Id="rIdVba" '
                    'Type="http://schemas.microsoft.com/office/2006/relationships/vbaProject" '
                    'Target="vbaProject.bin"/></Relationships>',
                )
                payload = relationships.encode("utf-8")
            destination_zip.writestr(item, payload)
        destination_zip.writestr("xl/vbaProject.bin", b"test-vba-project")
        for name in extra_parts:
            destination_zip.writestr(name, b"unsupported")
    base_path.unlink()
```

同时从 `modules.excel_template_mapper_module` 导入 `SheetData`，增加旧版 `.xls` 作为源文件的处理回归。这里用 `SheetData` 替代真实二进制夹具，只隔离 `xlrd` 解析；模板打开、映射写入和输出保存仍走真实代码：

```python
def test_process_accepts_xls_as_source_workbook(self) -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        source_path = Path(temp_dir) / "legacy-source.xls"
        template_path = Path(temp_dir) / "template.xlsx"
        source_path.write_bytes(b"legacy-xls-placeholder")
        self._write_template_workbook(template_path)
        source_sheet = SheetData(
            name="Source",
            rows=[["PO Number", "Style Name", "Qty"], ["PO-001", "Jacket", 12]],
            max_row=2,
            max_column=3,
        )
        config = ExcelTemplateMapperConfig(
            source_sheet_name="Source",
            template_sheet_name="Template",
            source_header_row=1,
            source_data_start_row=2,
            template_header_row=1,
            template_data_start_row=2,
            mappings=[
                ExcelTemplateFieldMapping(target_column=1, source_column=1),
                ExcelTemplateFieldMapping(target_column=2, source_column=2),
                ExcelTemplateFieldMapping(target_column=3, source_column=3),
            ],
        )
        module = ExcelTemplateMapperModule()
        with patch.object(module, "_read_workbook", return_value=[source_sheet]):
            result = module.process_files(
                source_path=source_path,
                template_path=template_path,
                config=config,
                output_dir=temp_dir,
            )

        result_workbook = openpyxl.load_workbook(result["output_path"])
        try:
            self.assertEqual(result_workbook["Template"]["A2"].value, "PO-001")
            self.assertTrue(result["output_path"].endswith(".xlsx"))
        finally:
            result_workbook.close()
```

测试断言：

```python
def test_process_preserves_xlsm_vba_project(self) -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        source_path = Path(temp_dir) / "source.xlsx"
        template_path = Path(temp_dir) / "macro-template.xlsm"
        self._write_source_workbook(source_path)
        self._write_macro_enabled_template(template_path)
        result = ExcelTemplateMapperModule().process_files(
            source_path=source_path,
            template_path=template_path,
            config=ExcelTemplateMapperConfig(
                source_sheet_name="Source",
                template_sheet_name="Template",
                source_header_row=1,
                source_data_start_row=2,
                template_header_row=1,
                template_data_start_row=2,
                mappings=[
                    ExcelTemplateFieldMapping(target_column=1, source_column=1),
                    ExcelTemplateFieldMapping(target_column=2, source_column=2),
                    ExcelTemplateFieldMapping(target_column=3, source_column=3),
                ],
            ),
            output_dir=temp_dir,
        )
        self.assertTrue(result["output_path"].endswith(".xlsm"))
        with zipfile.ZipFile(result["output_path"]) as output_zip:
            self.assertEqual(output_zip.read("xl/vbaProject.bin"), b"test-vba-project")

def test_rejects_signed_or_activex_xlsm_before_saving(self) -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        template_path = Path(temp_dir) / "unsafe-template.xlsm"
        module = ExcelTemplateMapperModule()
        for part_name in (
            "xl/vbaProjectSignature.bin",
            "xl/activeX/activeX1.bin",
            "xl/ctrlProps/ctrlProp1.xml",
            "_xmlsignatures/sig1.xml",
        ):
            with self.subTest(part_name=part_name):
                self._write_macro_enabled_template(
                    template_path,
                    extra_parts=(part_name,),
                )
                with self.assertRaisesRegex(ValueError, "数字签名或 ActiveX"):
                    module.validate_template_workbook(template_path)
```

Run:

```powershell
cd tms-backend
python -m unittest tests.test_excel_template_mapper_module.ExcelTemplateMapperModuleTests.test_process_accepts_xls_as_source_workbook tests.test_excel_template_mapper_module.ExcelTemplateMapperModuleTests.test_process_preserves_xlsm_vba_project tests.test_excel_template_mapper_module.ExcelTemplateMapperModuleTests.test_rejects_signed_or_activex_xlsm_before_saving -v
```

Expected: `.xls` 源文件用例保持 PASS；`.xlsm` 输出仍错误地变成 `.xlsx`，安全部件校验方法尚不存在，后两个用例 FAIL。

- [ ] **Step 5: 实现模块二次校验和 `.xlsm` 保存**

在 module 中增加：

```python
TEMPLATE_EXTENSIONS = {".xlsx", ".xlsm"}
UNSAFE_XLSM_PREFIXES = ("xl/activeX/", "xl/ctrlProps/", "_xmlsignatures/")
UNSAFE_XLSM_FILES = {"xl/vbaProjectSignature.bin"}

def validate_template_workbook(self, template_path: str | os.PathLike[str]) -> None:
    path = Path(template_path)
    if path.suffix.lower() not in TEMPLATE_EXTENSIONS:
        raise ValueError("模板文件仅支持 .xlsx / .xlsm，请先另存为 .xlsx")
    if path.suffix.lower() != ".xlsm":
        return
    with zipfile.ZipFile(path) as workbook_zip:
        names = set(workbook_zip.namelist())
    if names.intersection(UNSAFE_XLSM_FILES) or any(
        name.startswith(UNSAFE_XLSM_PREFIXES) for name in names
    ):
        raise ValueError("模板包含 VBA 数字签名或 ActiveX 控件，无法安全保存")
```

`process_files` 在读取模板前调用该方法，并使用：

```python
template_suffix = Path(template_path).suffix.lower()
template_workbook = openpyxl.load_workbook(
    template_path,
    keep_vba=template_suffix == ".xlsm",
)
output_path = Path(output_dir) / f"excel_template_mapper_{uuid4().hex}{template_suffix}"
```

`inspect_workbook` 新增 `workbook_role`；值为 `template` 时先调用 `validate_template_workbook`。

- [ ] **Step 6: 添加并测试下载媒体类型**

```python
def _template_download_media_type(filename: str) -> str:
    if Path(filename).suffix.lower() == ".xlsm":
        return "application/vnd.ms-excel.sheet.macroEnabled.12"
    return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
```

API 测试分别在临时 `UPLOAD_DIR` 放置 `result.xlsx` 和 `result.xlsm`，调用 download 并断言 `content-type`。`FileResponse` 使用该 helper。

- [ ] **Step 7: 运行格式契约测试**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_excel_template_mapper_module tests.test_excel_template_mapper_api -v
cd ..
git diff --check
```

Expected: mapper module 与 API 测试全部 PASS；`.xlsm` ZIP 保留测试宏部件；无 whitespace 错误。不要 stage 或 commit。

---

### Task 4: 实现受管理数据区的替换写入、公式转换和行格式继承

**Files:**
- Modify: `tms-backend/modules/excel_template_mapper_module.py:32-322`
- Modify: `tms-backend/tests/test_excel_template_mapper_module.py`

**Interfaces:**
- Consumes: Task 3 的模板格式校验和保留扩展名保存。
- Produces: 内部 `TemplateCellSeed`、`_snapshot_template_seeds(...)`、`_clear_managed_values(...)`、`_initialize_target_row(...)`；`source_data_start_row` 允许等于 `max_row + 1` 表达空数据。

- [ ] **Step 1: 写替换旧数据和空源数据失败测试**

```python
def test_process_clears_stale_managed_rows(self) -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        source_path = Path(temp_dir) / "source.xlsx"
        template_path = Path(temp_dir) / "template.xlsx"
        source = openpyxl.Workbook()
        source_sheet = source.active
        source_sheet.title = "Source"
        source_sheet.append(["PO Number", "Style Name", "Qty"])
        source_sheet.append(["PO-001", "Jacket", 12])
        source.save(source_path)
        source.close()

        template = openpyxl.Workbook()
        template_sheet = template.active
        template_sheet.title = "Template"
        template_sheet.append(["Order", "Style", "Quantity", "Comment"])
        for row_number in range(2, 6):
            template_sheet.append([
                f"old-order-{row_number}",
                f"old-style-{row_number}",
                row_number,
                f"keep-{row_number}",
            ])
        archive_sheet = template.create_sheet("Keep")
        archive_sheet["A1"] = "unchanged"
        template.save(template_path)
        template.close()

        result = ExcelTemplateMapperModule().process_files(
            source_path=source_path,
            template_path=template_path,
            config=self._default_config(),
            output_dir=temp_dir,
        )
        result_workbook = openpyxl.load_workbook(result["output_path"])
        try:
            sheet = result_workbook["Template"]
            self.assertEqual(sheet["A2"].value, "PO-001")
            self.assertIsNone(sheet["A3"].value)
            self.assertIsNone(sheet["C5"].value)
            self.assertEqual(sheet["D5"].value, "keep-5")
            self.assertEqual(result_workbook["Keep"]["A1"].value, "unchanged")
        finally:
            result_workbook.close()

def test_process_empty_source_clears_managed_data_and_returns_zero(self) -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        source_path = Path(temp_dir) / "source.xlsx"
        template_path = Path(temp_dir) / "template.xlsx"
        source = openpyxl.Workbook()
        source_sheet = source.active
        source_sheet.title = "Source"
        source_sheet.append(["PO Number", "Style Name", "Qty"])
        source.save(source_path)
        source.close()
        self._write_template_workbook(template_path)

        result = ExcelTemplateMapperModule().process_files(
            source_path=source_path,
            template_path=template_path,
            config=self._default_config(),
            output_dir=temp_dir,
        )
        result_workbook = openpyxl.load_workbook(result["output_path"])
        try:
            self.assertEqual(result["source_row_count"], 0)
            self.assertEqual(result["written_row_count"], 0)
            self.assertIsNone(result_workbook["Template"]["A2"].value)
        finally:
            result_workbook.close()
```

在测试类增加精确配置 helper：

```python
def _default_config(self) -> ExcelTemplateMapperConfig:
    return ExcelTemplateMapperConfig(
        source_sheet_name="Source",
        template_sheet_name="Template",
        source_header_row=1,
        source_data_start_row=2,
        template_header_row=1,
        template_data_start_row=2,
        mappings=[
            ExcelTemplateFieldMapping(target_column=1, source_column=1, target_header="Order"),
            ExcelTemplateFieldMapping(target_column=2, source_column=2, target_header="Style"),
            ExcelTemplateFieldMapping(target_column=3, source_column=3, target_header="Quantity"),
        ],
    )
```

- [ ] **Step 2: 运行测试并确认失败**

Run: `cd tms-backend; python -m unittest tests.test_excel_template_mapper_module.ExcelTemplateMapperModuleTests.test_process_clears_stale_managed_rows tests.test_excel_template_mapper_module.ExcelTemplateMapperModuleTests.test_process_empty_source_clears_managed_data_and_returns_zero -v`

Expected: 旧行仍有值；空源数据因起始行超出范围而抛错。

- [ ] **Step 3: 增加种子模型与空数据边界**

```python
@dataclass(frozen=True)
class TemplateCellSeed:
    column: int
    coordinate: str
    value: Any
    style: Any

def _validate_data_start_row(
    self,
    row_index: int,
    max_row: int,
    *,
    file_label: str,
    sheet_name: str,
) -> None:
    upper_bound = max(max_row + 1, 1)
    if row_index < 1 or row_index > upper_bound:
        raise ValueError(
            f"{file_label} / {sheet_name}: 源文件数据起始行无效；可用行范围 1-{upper_bound}"
        )
```

只把 `source_data_start_row` 的校验改为上述 helper；源表头行仍必须落在实际范围内。

- [ ] **Step 4: 写公式、样式、默认值和行高失败测试**

测试文件从 `openpyxl.styles` 导入 `PatternFill`，增加公式模板 helper 和两个完整用例：

```python
def _write_formula_template_workbook(self, path: Path) -> None:
    workbook = openpyxl.Workbook()
    sheet = workbook.active
    sheet.title = "Template"
    sheet.append(["Order", "Style", "Computed", "State"])
    sheet.append([None, None, '=A2&"-"&B2', "READY"])
    sheet.row_dimensions[2].height = 28
    sheet["C2"].fill = PatternFill(fill_type="solid", fgColor="00FFF2CC")
    sheet["C2"].number_format = "@"
    workbook.save(path)
    workbook.close()

def _formula_config(self, *, map_computed: bool = False) -> ExcelTemplateMapperConfig:
    computed_source_column = 3 if map_computed else 0
    return ExcelTemplateMapperConfig(
        source_sheet_name="Source",
        template_sheet_name="Template",
        source_header_row=1,
        source_data_start_row=2,
        template_header_row=1,
        template_data_start_row=2,
        mappings=[
            ExcelTemplateFieldMapping(target_column=1, source_column=1, target_header="Order"),
            ExcelTemplateFieldMapping(target_column=2, source_column=2, target_header="Style"),
            ExcelTemplateFieldMapping(
                target_column=3,
                source_column=computed_source_column,
                target_header="Computed",
                required=False,
            ),
            ExcelTemplateFieldMapping(
                target_column=4,
                source_column=0,
                target_header="State",
                required=False,
            ),
        ],
    )

def test_process_translates_seed_formulas_and_copies_style_defaults_and_row_height(self) -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        source_path = Path(temp_dir) / "source.xlsx"
        template_path = Path(temp_dir) / "template.xlsx"
        self._write_source_workbook(source_path)
        self._write_formula_template_workbook(template_path)
        result = ExcelTemplateMapperModule().process_files(
            source_path=source_path,
            template_path=template_path,
            config=self._formula_config(),
            output_dir=temp_dir,
        )
        result_workbook = openpyxl.load_workbook(result["output_path"], data_only=False)
        try:
            sheet = result_workbook["Template"]
            self.assertEqual(result["written_row_count"], 2)
            self.assertEqual(sheet["C2"].value, '=A2&"-"&B2')
            self.assertEqual(sheet["C3"].value, '=A3&"-"&B3')
            self.assertEqual(sheet["D2"].value, "READY")
            self.assertEqual(sheet["D3"].value, "READY")
            self.assertEqual(sheet.row_dimensions[3].height, 28)
            self.assertEqual(sheet["C3"]._style, sheet["C2"]._style)
        finally:
            result_workbook.close()

def test_mapped_source_value_overrides_seed_formula(self) -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        source_path = Path(temp_dir) / "source.xlsx"
        template_path = Path(temp_dir) / "template.xlsx"
        self._write_source_workbook(source_path)
        self._write_formula_template_workbook(template_path)
        result = ExcelTemplateMapperModule().process_files(
            source_path=source_path,
            template_path=template_path,
            config=self._formula_config(map_computed=True),
            output_dir=temp_dir,
        )
        result_workbook = openpyxl.load_workbook(result["output_path"], data_only=False)
        try:
            sheet = result_workbook["Template"]
            self.assertEqual(sheet["C2"].value, 12)
            self.assertEqual(sheet["C3"].value, 8)
        finally:
            result_workbook.close()
```

- [ ] **Step 5: 实现快照、清空和目标行初始化**

导入 `Translator`，在写入前执行以下流程：

```python
managed_columns = sorted({mapping.target_column for mapping in config.mappings})
seed_row = config.template_data_start_row
seeds = self._snapshot_template_seeds(template_sheet, seed_row, managed_columns)
seed_row_height = template_sheet.row_dimensions[seed_row].height
original_max_row = template_sheet.max_row
self._clear_managed_values(template_sheet, seed_row, original_max_row, managed_columns)

for row_offset, source_row in enumerate(source_rows):
    target_row = seed_row + row_offset
    self._initialize_target_row(
        template_sheet,
        target_row=target_row,
        seeds=seeds,
        seed_row_height=seed_row_height,
    )
    self._write_mapped_values(template_sheet, source_row, target_row, config.mappings)
```

核心 helper 使用：

```python
def _seed_value_for_row(self, seed: TemplateCellSeed, target_row: int) -> Any:
    if isinstance(seed.value, str) and seed.value.startswith("="):
        target_coordinate = f"{get_column_letter(seed.column)}{target_row}"
        return Translator(seed.value, origin=seed.coordinate).translate_formula(target_coordinate)
    return copy(seed.value)
```

`_initialize_target_row` 对每个受管理列复制 `copy(seed.style)`、计算后的值，并将种子行高复制给目标行。映射源值最后覆盖目标列种子值。

- [ ] **Step 6: 运行写入语义测试**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_excel_template_mapper_module -v
```

Expected: 旧行清理、空数据、公式转换、默认值、样式、行高和覆盖测试全部 PASS。

- [ ] **Step 7: 运行 API 回归和 whitespace 检查**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_excel_template_mapper_api -v
cd ..
git diff --check
```

Expected: API 回归 PASS；无 whitespace 错误。不要 stage 或 commit。

---

### Task 5: 增加合并单元格阻断和模板结构 warning 契约

**Files:**
- Modify: `tms-backend/modules/excel_template_mapper_module.py`
- Modify: `tms-backend/api/excel_template_mapper_api.py:436-450`
- Modify: `tms-backend/tests/test_excel_template_mapper_module.py`
- Modify: `tms-backend/tests/test_excel_template_mapper_api.py`
- Modify: `tms-frontend/src/pages/excel-template-mapper-test/excelTemplateMapperApi.ts`

**Interfaces:**
- Produces: module 结果 `template_warnings: list[str]`；HTTP/前端响应可选 `template_warnings?: string[]`。
- Error: 受管理数据区与合并范围相交时 `ValueError("模板数据区包含合并单元格，无法安全扩展，请取消合并后重试")`。

- [ ] **Step 1: 写合并范围、Excel Table 和数据验证失败测试**

```python
def test_process_rejects_merged_cells_in_managed_data_region(self) -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        source_path = Path(temp_dir) / "source.xlsx"
        template_path = Path(temp_dir) / "template.xlsx"
        self._write_source_workbook(source_path)
        self._write_template_workbook(template_path)
        workbook = openpyxl.load_workbook(template_path)
        workbook["Template"].merge_cells("A2:B2")
        workbook.save(template_path)
        workbook.close()
        with self.assertRaisesRegex(ValueError, "模板数据区包含合并单元格"):
            ExcelTemplateMapperModule().process_files(
                source_path=source_path,
                template_path=template_path,
                config=self._default_config(),
                output_dir=temp_dir,
            )

def test_process_returns_table_and_validation_warnings(self) -> None:
    with tempfile.TemporaryDirectory() as temp_dir:
        source_path = Path(temp_dir) / "source.xlsx"
        template_path = Path(temp_dir) / "template.xlsx"
        self._write_source_workbook(source_path)
        self._write_template_workbook(template_path)
        workbook = openpyxl.load_workbook(template_path)
        sheet = workbook["Template"]
        sheet.add_table(Table(displayName="TemplateTable", ref="A1:C2"))
        validation = DataValidation(type="list", formula1='"A,B"')
        validation.add("B2:B3")
        sheet.add_data_validation(validation)
        workbook.save(template_path)
        workbook.close()
        result = ExcelTemplateMapperModule().process_files(
            source_path=source_path,
            template_path=template_path,
            config=self._default_config(),
            output_dir=temp_dir,
        )
        self.assertEqual(result["template_warnings"], [
            "模板数据区位于 Excel Table 范围内，新增行后请复核 Table 范围。",
            "模板种子行包含数据验证，新增行后请复核验证范围。",
        ])
```

- [ ] **Step 2: 运行测试并确认失败**

Run: `cd tms-backend; python -m unittest tests.test_excel_template_mapper_module.ExcelTemplateMapperModuleTests.test_process_rejects_merged_cells_in_managed_data_region tests.test_excel_template_mapper_module.ExcelTemplateMapperModuleTests.test_process_returns_table_and_validation_warnings -v`

Expected: 合并范围未被主动阻断，结果中没有 `template_warnings`。

- [ ] **Step 3: 实现范围相交和 warning helper**

从 `openpyxl.worksheet.cell_range` 导入 `CellRange`，从 `openpyxl.worksheet.worksheet` 导入 `Worksheet`：

```python
def _range_intersects_managed_seed(
    self,
    cell_range: CellRange,
    seed_row: int,
    managed_columns: set[int],
) -> bool:
    return (
        cell_range.min_row <= seed_row <= cell_range.max_row
        and any(cell_range.min_col <= column <= cell_range.max_col for column in managed_columns)
    )

def _validate_no_merged_managed_data(
    self,
    worksheet: Worksheet,
    seed_row: int,
    managed_columns: set[int],
) -> None:
    for merged_range in worksheet.merged_cells.ranges:
        if merged_range.max_row < seed_row:
            continue
        if any(merged_range.min_col <= column <= merged_range.max_col for column in managed_columns):
            raise ValueError("模板数据区包含合并单元格，无法安全扩展，请取消合并后重试")

def _build_template_warnings(
    self,
    worksheet: Worksheet,
    seed_row: int,
    managed_columns: set[int],
) -> list[str]:
    warnings: list[str] = []
    if any(
        self._range_intersects_managed_seed(CellRange(table.ref), seed_row, managed_columns)
        for table in worksheet.tables.values()
    ):
        warnings.append("模板数据区位于 Excel Table 范围内，新增行后请复核 Table 范围。")
    if any(
        self._range_intersects_managed_seed(cell_range, seed_row, managed_columns)
        for validation in worksheet.data_validations.dataValidation
        for cell_range in validation.sqref.ranges
    ):
        warnings.append("模板种子行包含数据验证，新增行后请复核验证范围。")
    return warnings
```

在任何清空/写入前先验证合并范围，再生成 warning。module 成功结果加入 `"template_warnings": template_warnings`。

- [ ] **Step 4: 写 API warning 透传测试**

增加以下测试，使用真实上传表单但隔离 mapper、输出复制和归档：

```python
@patch("utils.file_utils.store_excel_upload_backup")
def test_process_returns_template_warnings_without_changing_existing_fields(
    self,
    _store_excel_upload_backup: Mock,
) -> None:
    warnings = ["模板种子行包含数据验证，新增行后请复核验证范围。"]
    with tempfile.TemporaryDirectory() as temp_dir:
        output_path = Path(temp_dir) / "result.xlsx"
        output_path.write_bytes(b"result")
        module_result = {
            "success": True,
            "message": "处理完成",
            "output_path": str(output_path),
            "source_row_count": 2,
            "written_row_count": 2,
            "mapped_field_count": 2,
            "unmapped_required_fields": [],
            "template_warnings": warnings,
        }
        with patch.object(
            excel_template_mapper_api.excel_template_mapper_module,
            "process_files",
            return_value=module_result,
        ), patch.object(
            excel_template_mapper_api,
            "_copy_output_to_upload_dir",
            return_value="result.xlsx",
        ), patch.object(
            excel_template_mapper_api,
            "archive_process_output_history",
            return_value={},
        ):
            response = TestClient(app).post(
                "/api/excel-template-mapper/process",
                files={
                    "source_file": ("source.xlsx", self._build_source_workbook()),
                    "template_file": ("template.xlsx", self._build_template_workbook()),
                },
                data={
                    "config_json": (
                        '{"source_sheet_name":"Source","template_sheet_name":"Template",'
                        '"source_header_row":1,"source_data_start_row":2,'
                        '"template_header_row":1,"template_data_start_row":2,'
                        '"mappings":[{"target_column":1,"source_column":1}]}'
                    ),
                },
            )

    self.assertEqual(response.status_code, 200)
    self.assertEqual(response.json()["template_warnings"], warnings)
    self.assertEqual(response.json()["written_row_count"], 2)
    self.assertEqual(response.json()["output_file"], "result.xlsx")
```

- [ ] **Step 5: 透传 warning 到 HTTP 和 TypeScript 类型**

后端 process 响应增加：

```python
"template_warnings": result.get("template_warnings") or [],
```

前端 `ExcelTemplateMapperProcessResponse` 增加：

```ts
template_warnings?: string[]
```

- [ ] **Step 6: 运行前后端契约测试**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_excel_template_mapper_module tests.test_excel_template_mapper_api -v
cd ..\tms-frontend
npm exec -- vitest run src/pages/excel-template-mapper-test/excelTemplateMapperApi.test.ts
cd ..
git diff --check
```

Expected: 所有专项测试 PASS；无 whitespace 错误。不要 stage 或 commit。

---

### Task 6: 将上下文保护、模板来源和 warning 接入页面

**Files:**
- Modify: `tms-frontend/src/pages/excel-template-mapper-test/ExcelTemplateMapperTestPage.vue:1-865`
- Create: `tms-frontend/src/pages/excel-template-mapper-test/excelTemplateMapperPageSource.test.ts`
- Modify: `tms-frontend/src/pages/excel-template-mapper-test/excelTemplateMapperModel.test.ts`

**Interfaces:**
- Consumes: Task 1 的上下文/自动映射函数，Task 2 的角色 API，Task 5 的 `template_warnings`。
- Produces: 页面状态 `templateSourceMode`、`inspectedMappingContextKey`、`inspectionGeneration`、`mappingIssues`；上下文不一致时禁止处理。

- [ ] **Step 1: 创建页面结构失败测试**

```ts
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = readFileSync(
  fileURLToPath(new URL('./ExcelTemplateMapperTestPage.vue', import.meta.url)),
  'utf8',
)

describe('ExcelTemplateMapperTestPage mapping safety', () => {
  it('binds processing to a current inspected context', () => {
    expect(source).toContain('templateSourceMode')
    expect(source).toContain('inspectedMappingContextKey')
    expect(source).toContain('inspectionGeneration')
    expect(source).toContain('isInspectionResponseCurrent')
    expect(source).toMatch(/inspectedMappingContextKey\.value === currentMappingContextKey\.value/)
  })

  it('does not restore the legacy global mapping cache', () => {
    expect(source).not.toContain('excelTemplateMapperStorageKey')
    expect(source).not.toContain('loadMappingsFromLocalStorage')
  })
})
```

- [ ] **Step 2: 运行 source test 并确认失败**

Run: `cd tms-frontend; npm exec -- vitest run src/pages/excel-template-mapper-test/excelTemplateMapperPageSource.test.ts`

Expected: FAIL，缺少新的上下文状态，仍包含 legacy storage key。

- [ ] **Step 3: 增加互斥模板来源 UI**

在模板选择卡片顶部增加两个 radio：

```vue
<div class="mapper-source-switch" role="radiogroup" aria-label="模板来源">
  <label>
    <input v-model="templateSourceMode" type="radio" value="upload">
    上传模板
  </label>
  <label>
    <input v-model="templateSourceMode" type="radio" value="template-center">
    模板中心
  </label>
</div>
```

`uploadFields` 始终包含 source；仅 `templateSourceMode === 'upload'` 时追加模板字段。模板字段使用 `EXCEL_TEMPLATE_ACCEPT` 和 `EXCEL_TEMPLATE_ACCEPT_LABEL`。模板中心 select 仅在 center 模式启用；`.xls` 记录显示但 option disabled，文案附加“（不支持，请另存）”。

- [ ] **Step 4: 增加上下文 computed 和统一失效函数**

```ts
const templateSourceMode = ref<ExcelTemplateSourceMode>('upload')
const inspectedMappingContextKey = ref('')
const inspectionGeneration = ref(0)
const mappingIssues = ref<string[]>([])

const currentMappingContextKey = computed(() => buildExcelTemplateMappingContextKey({
  sourceFile: toExcelTemplateFileIdentity(sourceFile.value),
  templateSourceMode: templateSourceMode.value,
  templateFile: templateSourceMode.value === 'upload'
    ? toExcelTemplateFileIdentity(templateFile.value)
    : null,
  templateId: templateSourceMode.value === 'template-center' ? selectedTemplateId.value : 0,
  sourceSheetName: sourceSheetName.value,
  sourceHeaderRow: sourceHeaderRow.value,
  templateSheetName: templateSheetName.value,
  templateHeaderRow: templateHeaderRow.value,
}))

function invalidateMappingContext(notice = ''): void {
  inspectionGeneration.value += 1
  inspectedMappingContextKey.value = ''
  fieldMappings.value = []
  mappingIssues.value = []
  clearResultState()
  if (notice) {
    messageTone.value = 'warning'
    message.value = notice
  }
}

watch(currentMappingContextKey, (nextContextKey) => {
  if (
    inspectedMappingContextKey.value
    && nextContextKey !== inspectedMappingContextKey.value
  ) {
    invalidateMappingContext('文件或工作表设置已变化，请重新识别字段')
  }
})

watch(templateSourceMode, (mode) => {
  if (mode === 'upload') {
    selectedTemplateId.value = 0
  } else {
    templateFiles.value = []
    templateInspection.value = null
  }
  invalidateMappingContext('模板来源已变化，请重新识别字段')
})
```

把 `updateUploadFiles` 改为：赋值后清空对应 inspection，再调用 `invalidateMappingContext('文件已变化，请重新识别字段')`。模板 ID、Sheet 或表头变化由 `currentMappingContextKey` watcher 统一失效。保留未更换文件一侧的 Sheet 列表；只有更换实际文件时才清空对应 inspection。删除旧的 `[sourceHeaderRow, templateHeaderRow]` watcher，避免两套失效逻辑并存。

- [ ] **Step 5: 用 generation 和上下文 key 重写检查流程**

```ts
const requestGeneration = ++inspectionGeneration.value
const requestedContextKey = currentMappingContextKey.value
const [sourceResult, templateResult] = await Promise.all([
  inspectExcelTemplateMapperWorkbook({
    file: sourceFile.value,
    sheetName: sourceSheetName.value || undefined,
    headerRow: sourceHeaderRow.value,
    workbookRole: 'source',
  }),
  inspectExcelTemplateMapperWorkbook({
    file: templateSourceMode.value === 'upload' ? templateFile.value ?? undefined : undefined,
    templateId: templateSourceMode.value === 'template-center' ? selectedTemplateId.value : undefined,
    sheetName: templateSheetName.value || undefined,
    headerRow: templateHeaderRow.value,
    workbookRole: 'template',
  }),
])
if (!isInspectionResponseCurrent(
  requestGeneration,
  inspectionGeneration.value,
  requestedContextKey,
  currentMappingContextKey.value,
)) return

sourceInspection.value = sourceResult
templateInspection.value = templateResult
sourceSheetName.value = sourceResult.selected_sheet.name
templateSheetName.value = templateResult.selected_sheet.name
sourceDataStartRow.value = sourceResult.selected_sheet.header_row + 1
templateDataStartRow.value = templateResult.selected_sheet.header_row + 1
const mappingResult = buildAutoFieldMappingResult(
  sourceResult.selected_sheet.headers,
  templateResult.selected_sheet.headers,
)
fieldMappings.value = mappingResult.mappings
mappingIssues.value = mappingResult.issues
inspectedMappingContextKey.value = currentMappingContextKey.value
```

注意：第一次检查时 Sheet 可能为空，响应写入实际 Sheet 名后再保存最终 key；watch 回调必须以“最终 key 是否等于 inspected key”为准，不能把这次合法解析误判成失效。

- [ ] **Step 6: 收紧处理条件和互斥请求**

`canProcess` 必须同时要求：文件组就绪、字段映射非空、`inspectedMappingContextKey` 非空、两个 key 相等、所有必填映射均有源列。提交时按 `templateSourceMode` 只传一个模板来源：

```ts
templateFile: templateSourceMode.value === 'upload' ? templateFile.value : undefined,
templateId: templateSourceMode.value === 'template-center' ? selectedTemplateId.value : undefined,
```

模板来源切换逻辑已在 Step 4 的 watcher 中完成。删除 `excelTemplateMapperStorageKey` 导入、storage watch、`saveMappingsToLocalStorage` 和 `loadMappingsFromLocalStorage`；挂载时仅执行一次迁移清理：

```ts
onMounted(() => {
  try {
    localStorage.removeItem('tos.excelTemplateMapperTest.mapping.v1')
  } catch {
    // 浏览器禁用本地存储时，不阻断当前页面。
  }
})
```

- [ ] **Step 7: 展示自动映射和模板 warning**

字段匹配卡片在表格上方展示 `mappingIssues`，文案说明重复字段已停止自动匹配，需要手工选择。处理成功时合并 warning：

```ts
const templateWarnings = response.template_warnings ?? []
const historyMetadata = readProcessHistoryMetadata(response)
historyWarnings.value = Array.from(new Set([
  ...(historyMetadata.historyWarnings ?? []),
  ...templateWarnings,
]))
```

`ResultSummary` 和 `recordHistory` 使用合并后的 `historyWarnings`。不在右侧历史行增加下载按钮。

- [ ] **Step 8: 运行页面专项测试、lint 和 typecheck**

Run:

```powershell
cd tms-frontend
npm exec -- vitest run src/pages/excel-template-mapper-test/excelTemplateMapperModel.test.ts src/pages/excel-template-mapper-test/excelTemplateMapperApi.test.ts src/pages/excel-template-mapper-test/excelTemplateMapperPageSource.test.ts
npm run lint
npm run typecheck
cd ..
git diff --check
```

Expected: 专项测试、lint、typecheck 全部 PASS；无 whitespace 错误。不要 stage 或 commit。

---

### Task 7: 更新说明并完成端到端验证

**Files:**
- Modify: `tms-backend/README.md:76-77, 113`
- Verify: all files modified in Tasks 1-6

**Interfaces:**
- Documents: 源/模板格式差异、替换语义、`.xlsm` 限制、`workbook_role` 和 `template_warnings`。

- [ ] **Step 1: 更新后端 README 的当前事实**

在通用 Excel 处理段落明确记录：

```markdown
- 模板映射源文件支持 `.xls/.xlsx/.xlsm`；模板文件只支持 `.xlsx/.xlsm`。
  `.xlsm` 结果保留 VBA 项目，但带 VBA 数字签名或 ActiveX 的模板会在写入前拒绝。
- 模板映射默认替换所映射目标列的数据区；未映射列和其他 Sheet 不改写。
  `/inspect` 可选 `workbook_role=source|template`，`/process` 响应可增量返回
  `template_warnings`，现有请求字段和下载路径保持兼容。
```

- [ ] **Step 2: 运行前端完整检查**

Run:

```powershell
cd tms-frontend
npm run lint
npm run typecheck
npm run test
npm run build
```

Expected: ESLint、TypeScript、全部 Vitest 和 Vite build PASS。

- [ ] **Step 3: 运行后端专项与编译检查**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_excel_template_mapper_module tests.test_excel_template_mapper_api tests.test_excel_smart_dispatch_module -v
python -m compileall api/excel_template_mapper_api.py modules/excel_template_mapper_module.py
```

Expected: mapper 与智能分发回归全部 PASS；两个 Python 文件编译成功。

- [ ] **Step 4: 运行仓库变更范围检查**

Run:

```powershell
cd D:\project\TOS-main
npm run check:changed:dry-run
npm run check:changed
git diff --check
git status --short --branch
```

Expected: dry-run 只列出与前端、后端及文档变更相符的检查；实际检查 PASS；工作区只包含本任务文件。不要 stage 或 commit。

- [ ] **Step 5: 启动本地服务进行真实 UI 检查**

先确保旧 `5174` Vite 进程已停止，然后运行：

```powershell
cd D:\project\TOS-main
npm run dev:backend:restart
npm run check:backend-version
npm run dev:frontend:local
```

打开 `http://127.0.0.1:5174/#/excel-template-mapper-test`，逐项验证：

1. `.xls` 源文件可选，`.xls` 模板被前端拒绝或模板中心 option 禁用。
2. 上传模板与模板中心只能选择一个来源。
3. 成功识别后修改任一 Sheet、表头行、源文件或模板，字段映射立即清空且“生成结果”禁用。
4. 快速切换模板并重复识别，旧请求结果不会覆盖当前选择。
5. 重复源字段和重复模板字段显示诊断并保持未映射。
6. `.xlsx` 正常生成、下载；结果不含多余旧业务行。
7. `.xlsm` 正常生成，下载扩展名和媒体类型正确。
8. Excel Table/数据验证 warning 出现在结果摘要与本机历史；合并数据区显示可操作错误。
9. 空状态、错误状态、加载态、右侧预检查和历史布局正常；窄窗口下文字不溢出、按钮可换行。

- [ ] **Step 6: 最终证据检查**

记录但不要粘贴完整日志，只保留：前端测试数量、后端测试数量、build 状态、真实 UI 检查结果、未验证项。再次运行：

```powershell
git diff --check
git status --short --branch
```

Expected: 无 whitespace 错误；无无关文件；未执行任何 Git 提交或远端操作。

## Completion Criteria

- 文件/模板/Sheet/表头变化后，旧映射无法提交。
- 上传模板和模板中心在前端与后端都保持互斥。
- `.xls` 仅作为源文件使用；`.xlsx/.xlsm` 模板行为与下载类型一致。
- `.xlsm` 保留 VBA 项目，签名/ActiveX 模板被明确拒绝。
- 受管理列旧数据被替换，未管理列和其他 Sheet 保持不变。
- 公式引用、种子常量、样式和行高按目标行延展；映射源值优先覆盖。
- 合并区域阻断、Table/数据验证 warning 和 `template_warnings` 前后端契约均有测试。
- 专项测试、前端完整检查、后端回归、build、变更范围检查和真实 UI 检查全部有新鲜证据。

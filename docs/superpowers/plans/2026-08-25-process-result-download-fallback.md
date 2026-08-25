# 处理结果下载回退修复 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让当前处理结果稳定走模块下载接口，并让 Jane PRODUCTION 的服务器本地归档记录继承可信 tenant/user 范围。

**Architecture:** 前端把“当前结果”和“历史结果”拆成两条明确下载路径：有 `outputFile` 时使用模块 `legacyDownloadPath`，仅无当前输出文件时使用归档路径。后端把 FastAPI 已验证的 `DataScope` 从 Jane API 传入共享历史归档函数；共享函数只在本地归档时使用该范围，远程归档仍使用服务器配置的服务身份。

**Tech Stack:** Vue 3、TypeScript、Vitest、Python 3、FastAPI、`unittest`

## Global Constraints

- 不修改 Jane PRODUCTION Excel 核对算法、输出字段、文件名或 API URL。
- 不放宽 `/api/process-history/files/{file_id}/download` 的 tenant 隔离。
- 远程归档请求不得新增由客户端自报的 tenant/user 字段。
- 不新增依赖，不修改 MinIO/MySQL 私有配置。
- 保护当前工作区已有文件；未经用户明确要求不执行 `git add` 或 `git commit`。
- 生产代码不新增 `console.log()` 或 `print()`。

---

### Task 1: 当前结果优先使用模块下载接口

**Files:**
- Modify: `tms-frontend/src/shared/process/currentResultDownload.test.ts`
- Modify: `tms-frontend/src/shared/process/processHistory.ts:463`

**Interfaces:**
- Consumes: `CurrentProcessResultDownloadOptions.outputFile`、`legacyDownloadPath(filename)`、可选 `resultDownloadPath/resultFile`。
- Produces: `downloadCurrentProcessResult(options): Promise<void>`；有当前输出文件时只下载模块结果，无当前输出文件时才使用归档结果。

- [ ] **Step 1: 写入当前输出优先的失败测试**

将现有“优先归档”用例改为下面的期望，并补充“没有当前输出时使用归档”的用例：

```ts
it('uses the legacy module download for a current output even when archive metadata exists', async () => {
  vi.mocked(buildBackendDownloadUrl).mockResolvedValue(
    'http://127.0.0.1:8000/api/jane/download/local-result.xlsx',
  )

  await downloadCurrentProcessResult({
    outputFile: 'local-result.xlsx',
    resultDownloadPath: '/api/process-history/files/42/download',
    resultDownloadBackendTarget: 'remote',
    resultFile: {
      id: 42,
      filename: 'archived-result.xlsx',
      downloadPath: '/api/process-history/files/42/download',
    },
    legacyDownloadPath: (filename) => `/api/jane/download/${encodeURIComponent(filename)}`,
  })

  expect(buildBackendDownloadUrl).toHaveBeenCalledOnce()
  expect(buildBackendDownloadUrl).toHaveBeenCalledWith(
    '/api/jane/download/local-result.xlsx',
  )
  expect(downloadUrlAsFile).toHaveBeenCalledWith(
    'http://127.0.0.1:8000/api/jane/download/local-result.xlsx',
    'local-result.xlsx',
  )
})

it('uses the archived result when no current output file is available', async () => {
  vi.mocked(buildBackendDownloadUrl).mockResolvedValue(
    'https://ai.tomwell.net:56130/tos/desktop-api/api/process-history/files/42/download',
  )

  await downloadCurrentProcessResult({
    resultDownloadPath: '/api/process-history/files/42/download',
    resultDownloadBackendTarget: 'remote',
    resultFile: {
      id: 42,
      filename: 'archived-result.xlsx',
      downloadPath: '/api/process-history/files/42/download',
    },
    legacyDownloadPath: (filename) => `/api/jane/download/${encodeURIComponent(filename)}`,
  })

  expect(buildBackendDownloadUrl).toHaveBeenCalledWith(
    '/api/process-history/files/42/download',
    'remote',
  )
})
```

- [ ] **Step 2: 运行测试并确认 RED**

Run:

```powershell
cd tms-frontend
npm run test -- src/shared/process/currentResultDownload.test.ts
```

Expected: 第一个用例失败；实际调用仍是 `/api/process-history/files/42/download`。

- [ ] **Step 3: 实现最小下载选择逻辑**

把 `downloadCurrentProcessResult` 调整为先规范化 `outputFile`，有值时立即走 `legacyDownloadPath`；只有没有 `outputFile` 时再检查归档地址：

```ts
export async function downloadCurrentProcessResult(
  options: CurrentProcessResultDownloadOptions,
): Promise<void> {
  const outputFile = String(options.outputFile || '').trim()
  if (outputFile) {
    const downloadUrl = await buildBackendDownloadUrl(options.legacyDownloadPath(outputFile))
    await downloadUrlAsFile(downloadUrl, outputFile)
    return
  }

  const archivedDownloadPath = options.resultFile?.downloadPath || options.resultDownloadPath
  if (archivedDownloadPath) {
    const downloadUrl = await buildBackendDownloadUrl(
      archivedDownloadPath,
      resolveProcessHistoryBackendTarget(options.resultDownloadBackendTarget),
    )
    await downloadUrlAsFile(
      downloadUrl,
      options.resultFile?.filename || options.fallbackFilename || 'process-result.xlsx',
    )
    return
  }

  throw new Error('当前结果文件未生成，无法下载。')
}
```

- [ ] **Step 4: 运行前端专项测试并确认 GREEN**

Run:

```powershell
cd tms-frontend
npm run test -- src/shared/process/currentResultDownload.test.ts src/shared/process/currentResultDownloadSource.test.ts src/shared/process/processHistory.test.ts
```

Expected: 所有用例通过，无 warning/error。

- [ ] **Step 5: 检查本任务 diff**

Run:

```powershell
git diff -- tms-frontend/src/shared/process/currentResultDownload.test.ts tms-frontend/src/shared/process/processHistory.ts
```

Expected: 只有下载优先级和对应测试变化。

---

### Task 2: 共享归档函数传递可信数据范围

**Files:**
- Modify: `tms-backend/tests/test_excel_result_history.py`
- Modify: `tms-backend/utils/excel_result_history.py:171`
- Modify: `tms-backend/utils/excel_result_history.py:298`

**Interfaces:**
- Consumes: `DataScope | None`。
- Produces: `archive_excel_result_history` 和 `archive_process_output_history` 新增 `data_scope: DataScope | None = None`；仅本地归档把范围传给 `store_excel_result_history`。

- [ ] **Step 1: 写入本地归档范围传递的失败测试**

在 `test_excel_result_history.py` 导入 `DataScope`，增加：

```python
def test_process_output_archive_passes_data_scope_to_local_storage(self) -> None:
    history = self._load_history_module()
    scope = DataScope(
        tenant_id="11111111-1111-1111-1111-111111111111",
        user_id="22222222-2222-2222-2222-222222222222",
        username="jane",
        permissions=("tos.portal.use",),
        visibility="tenant",
    )

    with tempfile.TemporaryDirectory() as temp_dir:
        output_path = Path(temp_dir) / "result.xlsx"
        output_path.write_bytes(b"result workbook")
        with patch.dict(os.environ, {}, clear=True), patch.object(
            history,
            "store_excel_result_history",
            return_value={"resultDownloadPath": "/api/process-history/files/42/download"},
        ) as store_history:
            history.archive_process_output_history(
                upload_dir=temp_dir,
                module_id="jane-bom-compare",
                request_id="req-scope",
                output_filename="result.xlsx",
                data_scope=scope,
            )

    self.assertIs(store_history.call_args.kwargs["data_scope"], scope)
```

同时在远程归档用例中断言：

```python
self.assertNotIn("tenantId", post_kwargs["data"])
self.assertNotIn("userId", post_kwargs["data"])
```

- [ ] **Step 2: 运行测试并确认 RED**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_excel_result_history.ExcelResultHistoryTests.test_process_output_archive_passes_data_scope_to_local_storage -v
```

Expected: `archive_process_output_history()` 因不接受 `data_scope` 而失败。

- [ ] **Step 3: 实现最小范围传递**

在 `archive_excel_result_history` 的 `content_type` 参数后增加：

```python
data_scope: DataScope | None = None,
```

把本地分支的 `store_excel_result_history` 调用改为：

```python
return store_excel_result_history(
    file_path,
    ExcelResultHistoryContext(
        module_id=history_module_id,
        request_id=request_id,
        original_filename=sanitize_object_segment(
            original_filename or Path(file_path).name
        ),
        content_type=content_type,
    ),
    data_scope=data_scope,
)
```

在 `archive_process_output_history` 的 `content_type` 参数后同样增加：

```python
data_scope: DataScope | None = None,
```

并把该函数中的归档调用改为：

```python
payload = archive_excel_result_history(
    file_path=Path(upload_dir) / output_filename,
    module_id=module_id,
    request_id=request_id,
    original_filename=output_filename,
    content_type=content_type,
    data_scope=data_scope,
)
```

不要向 `archive_excel_result_history_remotely` 或 multipart `data` 增加身份字段。

- [ ] **Step 4: 运行共享归档测试并确认 GREEN**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_excel_result_history -v
```

Expected: 所有用例通过，远程归档请求仍只有原业务字段。

- [ ] **Step 5: 检查本任务 diff**

Run:

```powershell
git diff -- tms-backend/tests/test_excel_result_history.py tms-backend/utils/excel_result_history.py
```

Expected: 只有可选 `data_scope` 透传和回归测试变化。

---

### Task 3: Jane PRODUCTION API 注入并传递请求范围

**Files:**
- Modify: `tms-backend/tests/test_jane_subflow_api_contract.py`
- Modify: `tms-backend/api/jane_bom_compare_api.py:104`

**Interfaces:**
- Consumes: `require_portal_data_scope(request) -> DataScope`。
- Produces: `POST /api/jane-bom-compare/process` 在归档当前输出时把依赖注入的 `scope` 传给 `archive_process_output_history`。

- [ ] **Step 1: 写入 API 范围传递的失败测试**

为测试文件导入 `tempfile`、`Path`、`DataScope` 和 `require_portal_data_scope`，在 `tearDown` 清空 dependency overrides，并增加成功处理用例：

```python
def test_bom_compare_archive_uses_authenticated_data_scope(self) -> None:
    scope = DataScope(
        tenant_id="11111111-1111-1111-1111-111111111111",
        user_id="22222222-2222-2222-2222-222222222222",
        username="jane",
        permissions=("tos.portal.use",),
        visibility="tenant",
    )
    main.app.dependency_overrides[require_portal_data_scope] = lambda: scope

    with tempfile.TemporaryDirectory() as temp_dir:
        output_path = Path(temp_dir) / "production_compare.xlsx"
        output_path.write_bytes(b"result workbook")
        result = {
            "success": True,
            "message": "completed",
            "logs": [],
            "bom_count": 1,
            "bom_material_row_count": 1,
            "checked_row_count": 1,
            "mismatch_cell_count": 0,
            "inconsistent_group_count": 0,
            "extra_material_row_count": 0,
            "missing_row_count": 0,
            "rate_row_count": 1,
            "no_bom_key_count": 0,
            "output_path": str(output_path),
        }
        with patch.object(jane_bom_compare_api, "UPLOAD_DIR", temp_dir), patch.object(
            jane_bom_compare_api.jane_bom_compare_module,
            "process_reports",
            return_value=result,
        ), patch.object(
            jane_bom_compare_api,
            "archive_process_output_history",
            return_value={},
        ) as archive_history:
            response = self.client.post(
                "/api/jane-bom-compare/process",
                files={
                    "production_file": (
                        "production.xlsx",
                        BytesIO(b"production"),
                        EXCEL_CONTENT_TYPE,
                    ),
                    "bom_summary_file": (
                        "bom-summary.xlsx",
                        BytesIO(b"bom"),
                        EXCEL_CONTENT_TYPE,
                    ),
                },
            )

    self.assertEqual(response.status_code, 200)
    self.assertIs(archive_history.call_args.kwargs["data_scope"], scope)
```

`tearDown` 增加：

```python
main.app.dependency_overrides.clear()
```

- [ ] **Step 2: 运行测试并确认 RED**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_jane_subflow_api_contract.JaneSubflowApiContractTests.test_bom_compare_archive_uses_authenticated_data_scope -v
```

Expected: 失败，因为路由尚未声明该依赖，归档调用也没有 `data_scope`。

- [ ] **Step 3: 实现 Jane API 最小改动**

在 `jane_bom_compare_api.py` 中导入依赖和类型：

```python
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from utils.request_identity import DataScope, require_portal_data_scope
```

为处理函数增加依赖参数，并传入归档：

```python
async def process_jane_bom_compare(
    production_file: UploadFile = File(...),
    bom_summary_file: Optional[UploadFile] = File(None),
    bom_files: Optional[List[UploadFile]] = File(None),
    output_dir: Optional[str] = Form(None),
    scope: DataScope = Depends(require_portal_data_scope),
):
```

成功响应中的归档字段调用改为：

```python
**archive_process_output_history(
    upload_dir=UPLOAD_DIR,
    module_id=MODULE_ID,
    request_id=request_id,
    output_filename=output_filename,
    data_scope=scope,
),
```

- [ ] **Step 4: 运行 Jane 与历史专项测试并确认 GREEN**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_jane_bom_compare_module tests.test_jane_subflow_api_contract tests.test_excel_result_history tests.test_process_history_api -v
python -m compileall api/jane_bom_compare_api.py utils/excel_result_history.py
```

Expected: 所有测试通过，两个修改文件编译成功。

- [ ] **Step 5: 检查本任务 diff**

Run:

```powershell
git diff -- tms-backend/tests/test_jane_subflow_api_contract.py tms-backend/api/jane_bom_compare_api.py
```

Expected: 只有依赖注入、范围透传和测试变化。

---

### Task 4: 完整专项验证与工作区审计

**Files:**
- Verify only: 本计划涉及的 6 个源码/测试文件及 2 个文档文件。

**Interfaces:**
- Consumes: Tasks 1-3 的全部改动。
- Produces: 可交付的测试、静态检查和 diff 证据。

- [ ] **Step 1: 运行前端静态检查**

Run:

```powershell
cd tms-frontend
npm run lint
npm run typecheck
```

Expected: 两条命令退出码均为 0。

- [ ] **Step 2: 重跑前端下载专项测试**

Run:

```powershell
cd tms-frontend
npm run test -- src/shared/process/currentResultDownload.test.ts src/shared/process/currentResultDownloadSource.test.ts src/shared/process/processHistory.test.ts
```

Expected: 所有用例通过。

- [ ] **Step 3: 重跑后端专项测试与编译**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_jane_bom_compare_module tests.test_jane_subflow_api_contract tests.test_excel_result_history tests.test_process_history_api -v
python -m compileall api/jane_bom_compare_api.py utils/excel_result_history.py
```

Expected: 所有测试通过，编译成功。

- [ ] **Step 4: 检查格式、范围和已有改动保护**

Run from repository root:

```powershell
git diff --check
git status --short --branch
git diff -- tms-frontend/src/shared/process/processHistory.ts tms-frontend/src/shared/process/currentResultDownload.test.ts tms-backend/utils/excel_result_history.py tms-backend/tests/test_excel_result_history.py tms-backend/api/jane_bom_compare_api.py tms-backend/tests/test_jane_subflow_api_contract.py
```

Expected: `git diff --check` 无输出；仅出现本计划文件和用户原有文件，未修改凭据、部署配置或 Jane 核对算法。

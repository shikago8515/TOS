# Jessca Invoice Number Mismatch Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让文件名指向同一发票、但内部发票号不一致的 FTY/TC 文件继续配组核对，同时明确显示并报告两边真实发票号差异。

**Architecture:** 保留内部发票号精确配组作为主路径，仅在精确匹配失败时使用文件名中的标准发票号做唯一回退关联。比较结果模型分别保留 FTY 与 TC 发票号，输出层显示真实值并标记不一致，不改写解析出的源数据。

**Tech Stack:** Python 3、`dataclasses`、`unittest`、`openpyxl`、现有 Jessca 后端模块。

## Global Constraints

- 不修改前端/API 契约、上传字段、下载 URL、参考表逻辑或其他业务模块。
- 不把文件名发票号写回或替换 FTY/TC 内部发票号。
- 文件名缺少标准发票号或存在多个候选组时不得自动跨组匹配。
- 原有内部发票号精确配组与空发票号兼容逻辑保持不变。
- 未经用户明确要求，不执行 `git add`、`commit`、`push`。

---

### Task 1: 文件名唯一回退配组与发票号差异模型

**Files:**
- Modify: `tms-backend/modules/jessca_module.py:174-230`
- Modify: `tms-backend/modules/jessca_module.py:1817-2076`
- Modify: `tms-backend/modules/jessca_module.py:2176-2227`
- Test: `tms-backend/tests/test_jessca_module.py`

**Interfaces:**
- Consumes: `InvoiceRecord.invoice_file`、`InvoiceRecord.invoice_number`、`TcInvoiceRecord.source_file`、`TcInvoiceRecord.invoice_number`。
- Produces: `_extract_invoice_number_from_filename(value: Any) -> str`、`TcComparisonRow.fty_invoice_number`、`TcComparisonRow.tc_invoice_number`、`TcSummaryComparisonRow.fty_invoice_number`、`TcSummaryComparisonRow.tc_invoice_number`。

- [x] **Step 1: 写入 1014 详情和汇总失败回归测试**

构造 FTY 内部号 `10-08-26-1020`、TC 内部号 `10-08-26-1014`，两边文件名均含 `10-08-26-1014`。断言详情和汇总各只有一条配对结果、状态为 `需核对`、两边真实发票号分别保留，并且 `issue_detail` 包含 `Invoice Number 不一致`。

- [x] **Step 2: 运行新测试并验证 RED**

Run: `cd tms-backend && python -m unittest tests.test_jessca_module.JesscaModuleReferenceTableTests.test_tc_invoice_comparison_pairs_unique_filename_number_and_flags_header_mismatch -v`

Expected: FAIL；当前实现返回两个 `缺失` 详情行或缺少两边发票号字段。

- [x] **Step 3: 添加歧义保护失败测试**

为同一 FTY 文件名发票号构造两个 TC 内部发票号分组，且两个 TC 文件名都含相同文件名发票号。断言系统不自动选择候选，继续输出分开的缺失结果。

- [x] **Step 4: 运行歧义测试并确认现有行为基线**

Run: `cd tms-backend && python -m unittest tests.test_jessca_module.JesscaModuleReferenceTableTests.test_tc_invoice_comparison_does_not_pair_ambiguous_filename_number -v`

Expected: PASS 或因待新增结果字段而 FAIL；无论结果如何，1014 主回归用例必须保持 RED。

- [x] **Step 5: 实施最小详情配组修复**

在 `JesscaModule` 中增加严格的文件名号码提取：

```python
@staticmethod
def _extract_invoice_number_from_filename(value: Any) -> str:
    filename = os.path.basename(str(value or ""))
    matches = re.findall(r"(?<!\d)\d{2}-\d{2}-\d{2}-\d{4}(?!\d)", filename)
    return matches[0] if len(set(matches)) == 1 else ""
```

精确内部号匹配失败后，只在一个 TC 分组的 `source_file` 文件名号码与 FTY 分组唯一号码一致时弹出该组。给 `TcComparisonRow` 增加带默认值的两边发票号字段，在 `_build_tc_comparison_row` 中比较并生成明确诊断。

- [x] **Step 6: 实施最小汇总配组修复**

对 `InvoiceSummaryRecord.source_file` 和 `TcInvoiceSummary.source_file` 使用相同唯一回退规则。给 `TcSummaryComparisonRow` 增加带默认值的两边发票号字段，在 `_build_tc_invoice_summary_comparison_row` 中比较并生成明确诊断。

- [x] **Step 7: 运行两个定向测试并验证 GREEN**

Run: `cd tms-backend && python -m unittest tests.test_jessca_module.JesscaModuleReferenceTableTests.test_tc_invoice_comparison_pairs_unique_filename_number_and_flags_header_mismatch tests.test_jessca_module.JesscaModuleReferenceTableTests.test_tc_invoice_comparison_does_not_pair_ambiguous_filename_number -v`

Expected: 2 tests PASS。

### Task 2: 核对矩阵真实发票号显示

**Files:**
- Modify: `tms-backend/modules/jessca_module.py:2808-2832`
- Modify: `tms-backend/modules/jessca_module.py:3050-3082`
- Test: `tms-backend/tests/test_jessca_module.py`

**Interfaces:**
- Consumes: Task 1 新增的 `fty_invoice_number`、`tc_invoice_number`。
- Produces: 以 TC 发票号作为组标题，并在矩阵 FTY/TC 行分别显示原始内部号。

- [x] **Step 1: 扩展 1014 回归测试的矩阵断言**

调用 `_write_tc_invoice_comparison_sheet`，断言只有 `Invoice Number: 10-08-26-1014` 一个组；矩阵 FTY 行显示 `10-08-26-1020`，TC 行显示 `10-08-26-1014`，结果行显示 `不一致`。

- [x] **Step 2: 运行矩阵断言并验证 RED**

Run: `cd tms-backend && python -m unittest tests.test_jessca_module.JesscaModuleReferenceTableTests.test_tc_invoice_comparison_pairs_unique_filename_number_and_flags_header_mismatch -v`

Expected: FAIL；当前矩阵把同一聚合发票号同时用于 FTY/TC。

- [x] **Step 3: 修改输出分组和矩阵字段**

比较行和汇总行的聚合 `invoice_number` 优先使用 TC 内部号；`_build_tc_combined_matrix_fields` 优先读取两边新增字段，旧测试手工构造的行在字段为空时继续回退到原 `invoice_number`，保持兼容。

- [x] **Step 4: 运行定向测试并验证 GREEN**

Run: `cd tms-backend && python -m unittest tests.test_jessca_module.JesscaModuleReferenceTableTests.test_tc_invoice_comparison_pairs_unique_filename_number_and_flags_header_mismatch -v`

Expected: PASS。

### Task 3: 专项与真实样本验证

**Files:**
- Verify: `tms-backend/modules/jessca_module.py`
- Verify: `tms-backend/tests/test_jessca_module.py`

**Interfaces:**
- Consumes: 完成后的 Jessca 比较接口。
- Produces: 测试结果、真实 1014 配组结果和最终 diff 审计。

- [x] **Step 1: 运行 Jessca 模块专项测试**

Run: `cd tms-backend && python -m unittest tests.test_jessca_module -v`

Expected: 全部 PASS，无新增 warning/error。

- [x] **Step 2: 使用用户真实样本重新执行解析与配组**

调用 `read_invoice_records`、`read_invoice_summary`、`read_tc_invoice_records`、`read_tc_invoice_summary`、详情和汇总构建方法。断言详情一条、汇总一条，FTY/TC 发票号分别为 1020/1014，PO/Article/Style/Quantity 正常成对，发票号诊断存在。

- [x] **Step 3: 运行改动规划和 diff 检查**

Run: `npm run check:changed:dry-run`

Run: `git diff --check`

Run: `git status --short --branch`

Expected: 检查规划仅覆盖相关后端/文档范围；`git diff --check` 无输出；工作区只包含本任务文件。

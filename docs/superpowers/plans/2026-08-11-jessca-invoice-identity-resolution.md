# Jessca Invoice Identity Resolution Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用批次级身份解析替代按表内 Invoice Number 的单点分组，使 Jessca 在号码错误或缺失时仍能基于唯一证据安全配组，并把依据与冲突写入 Excel。

**Architecture:** 新建纯 Python 身份解析模块，先把每个 FTY/TC 源文件建成身份单元，再按非空表内号、唯一文件名号、唯一完整业务指纹分层匹配。`JesscaModule` 只负责把现有明细/汇总记录转换为身份单元，并让详情、汇总和 Excel 输出消费同一份解析结果。

**Tech Stack:** Python 3、`dataclasses`、`typing`、`unittest`、现有 `openpyxl` 与 Jessca 后端模块。

## Global Constraints

- 不修改或写回源文件中的 Invoice Number。
- 每个 FTY/TC 源文件必须且只能进入一个已配或未配结果组。
- 匹配优先级固定为：非空表内号精确匹配 → 文件名号匹配 → 双向唯一完整业务指纹匹配。
- 空表内号、“只剩一个文件”、数量、金额和描述不得作为自动配组依据。
- 详情与汇总必须使用同一份批次级配组结果。
- 不修改前端、API 契约、上传字段、下载 URL 或其他业务模块。
- 不新增第三方依赖。
- 用户尚未授权 `git add`、`commit`、`push`；每个任务只做测试与 diff 检查点。

---

## File Map

- Create: `tms-backend/modules/jessca_invoice_identity.py` — 纯身份模型、文件名号码规范化、预检、分层解析。
- Create: `tms-backend/tests/test_jessca_invoice_identity.py` — 身份解析器的独立行为测试和覆盖不变量。
- Modify: `tms-backend/modules/jessca_module.py` — 构建身份单元、共享解析结果、比较行诊断与 Excel 展示。
- Modify: `tms-backend/tests/test_jessca_module.py` — Jessca 公共行为、详情/汇总一致性和真实输出结构回归。
- Modify: `docs/superpowers/plans/2026-08-11-jessca-invoice-identity-resolution.md` — 执行时勾选步骤并记录实际验证结果。

---

### Task 1: 纯发票身份解析器

**Files:**
- Create: `tms-backend/modules/jessca_invoice_identity.py`
- Create: `tms-backend/tests/test_jessca_invoice_identity.py`

**Interfaces:**
- Produces: `InvoiceIdentityCandidate`
- Produces: `ResolvedInvoiceIdentityGroup`
- Produces: `InvoiceIdentityResolution`
- Produces: `build_invoice_identity_candidate(side: str, source_file: str, internal_numbers: Iterable[str], business_keys: Iterable[Tuple[str, str, str]]) -> InvoiceIdentityCandidate`
- Produces: `resolve_invoice_identities(fty_candidates: Sequence[InvoiceIdentityCandidate], tc_candidates: Sequence[InvoiceIdentityCandidate]) -> InvoiceIdentityResolution`

- [x] **Step 1: 写号码规范化与单文件预检失败测试**

在 `tests/test_jessca_invoice_identity.py` 使用手工字面量断言：

```python
def test_candidate_normalizes_filename_number_and_reports_internal_mismatch(self):
    candidate = build_invoice_identity_candidate(
        side="FTY",
        source_file="FTY INV 10_08_26_1014.xls",
        internal_numbers=["10-08-26-1020"],
        business_keys=[("0902758178", "LH1934", "RC2616OW002")],
    )
    self.assertEqual(candidate.filename_numbers, ("10-08-26-1014",))
    self.assertIn("FTY 文件名与表内 Invoice Number 不一致", "；".join(candidate.diagnostics))
```

再覆盖：表内号缺失、同一文件多个表内号、文件名两个不同号码、`.` 与空格分隔格式。

- [x] **Step 2: 运行测试确认 RED**

Run: `cd tms-backend && python -m unittest tests.test_jessca_invoice_identity.InvoiceIdentityCandidateTests -v`

Expected: FAIL，原因是模块或接口尚不存在。

- [x] **Step 3: 实现最小身份模型与候选构建**

在新模块定义：

```python
@dataclass(frozen=True)
class InvoiceIdentityCandidate:
    side: str
    source_file: str
    internal_numbers: Tuple[str, ...]
    filename_numbers: Tuple[str, ...]
    business_fingerprint: Tuple[Tuple[str, str, str], ...]
    diagnostics: Tuple[str, ...]

    @property
    def usable_internal_number(self) -> str:
        return self.internal_numbers[0] if len(self.internal_numbers) == 1 else ""

    @property
    def usable_filename_number(self) -> str:
        return self.filename_numbers[0] if len(self.filename_numbers) == 1 else ""


@dataclass(frozen=True)
class ResolvedInvoiceIdentityGroup:
    fty_candidates: Tuple[InvoiceIdentityCandidate, ...]
    tc_candidates: Tuple[InvoiceIdentityCandidate, ...]
    match_basis: str
    match_value: str
    diagnostics: Tuple[str, ...]


@dataclass(frozen=True)
class InvoiceIdentityResolution:
    groups: Tuple[ResolvedInvoiceIdentityGroup, ...]
```

`build_invoice_identity_candidate` 去重并排序号码、把文件名的 `-`/`_`/`.`/空格格式规范为 `NN-NN-NN-NNNN`、规范化并排序完整业务多重集合，同时生成单文件诊断。

- [x] **Step 4: 运行候选测试确认 GREEN**

Run: `cd tms-backend && python -m unittest tests.test_jessca_invoice_identity.InvoiceIdentityCandidateTests -v`

Expected: PASS。

- [x] **Step 5: 写分层配组和不变量失败测试**

至少覆盖以下字面量场景：

测试方法固定命名为：

- `test_resolver_uses_unique_filename_after_internal_numbers_differ`
- `test_resolver_uses_unique_complete_business_fingerprint_as_last_fallback`
- `test_resolver_rejects_duplicate_business_fingerprint_candidates`
- `test_resolver_rejects_filename_bundle_with_conflicting_internal_numbers`
- `test_resolver_supports_split_files_with_same_internal_number`
- `test_resolution_accounts_for_every_source_file_once`

断言 `match_basis` 分别为 `internal_number`、`filename_number`、`business_fingerprint` 或 `unmatched`，并直接统计所有 group 中出现的源文件，证明没有重复和丢失。

- [x] **Step 6: 运行解析器测试确认 RED**

Run: `cd tms-backend && python -m unittest tests.test_jessca_invoice_identity.InvoiceIdentityResolverTests -v`

Expected: FAIL，原因是 `resolve_invoice_identities` 尚未实现或尚未满足分层/歧义规则。

- [x] **Step 7: 实现最小分层解析算法**

实现顺序：

```python
def resolve_invoice_identities(
    fty_candidates: Sequence[InvoiceIdentityCandidate],
    tc_candidates: Sequence[InvoiceIdentityCandidate],
) -> InvoiceIdentityResolution:
    matched_groups: List[ResolvedInvoiceIdentityGroup] = []
    consumed_fty: Set[int] = set()
    consumed_tc: Set[int] = set()
    # 依次调用内部精确号、文件名号和业务指纹三个匹配阶段；每个阶段只读取未消费下标。
    # 最终按 FTY 输入下标组装 matched/unmatched，再追加尚未消费的 TC 下标。
    ordered_groups = _order_resolved_groups(
        fty_candidates,
        tc_candidates,
        matched_groups,
        consumed_fty,
        consumed_tc,
    )
    return InvoiceIdentityResolution(groups=tuple(ordered_groups))
```

内部阶段函数必须由本任务一并定义并写类型：`_match_internal_number_groups`、`_match_filename_number_groups`、`_match_business_fingerprint_groups`、`_order_resolved_groups`。它们只修改本次调用创建的 `matched_groups`/消费下标集合，不使用模块全局状态。

歧义信息追加到相关未配组的 `diagnostics`，不得选择第一个候选。

- [x] **Step 8: 运行身份解析器全部测试确认 GREEN**

Run: `cd tms-backend && python -m unittest tests.test_jessca_invoice_identity -v`

Expected: 全部 PASS。

- [x] **Step 9: Task 1 diff 检查点**

Run: `git diff --check -- tms-backend/modules/jessca_invoice_identity.py tms-backend/tests/test_jessca_invoice_identity.py`

Expected: 无输出；不执行暂存或提交。

---

### Task 2: Jessca 详情与汇总共享身份解析结果

**Files:**
- Modify: `tms-backend/modules/jessca_module.py`
- Modify: `tms-backend/tests/test_jessca_module.py`

**Interfaces:**
- Consumes: Task 1 的 `InvoiceIdentityResolution` 与 `ResolvedInvoiceIdentityGroup`
- Produces: `JesscaModule._build_tc_invoice_identity_resolution(self, invoice_records: List[InvoiceRecord], tc_records: List[TcInvoiceRecord], invoice_summaries: Optional[List[InvoiceSummaryRecord]] = None, tc_summaries: Optional[List[TcInvoiceSummary]] = None) -> InvoiceIdentityResolution`
- Extends: `build_tc_invoice_comparison(self, invoice_records: List[InvoiceRecord], tc_records: List[TcInvoiceRecord], suppress_amount_differences: bool = False, identity_resolution: Optional[InvoiceIdentityResolution] = None) -> List[TcComparisonRow]`
- Extends: `build_tc_invoice_summary_comparison(self, invoice_summaries: List[InvoiceSummaryRecord], tc_summaries: List[TcInvoiceSummary], identity_resolution: Optional[InvoiceIdentityResolution] = None) -> List[TcSummaryComparisonRow]`
- Extends: `TcComparisonRow.identity_diagnostics`、`TcSummaryComparisonRow.identity_diagnostics`

- [x] **Step 1: 写业务指纹兜底的详情/汇总失败测试**

构造双方表内号不同、文件名都无号码、`PO + Article + Style` 唯一一致的明细与汇总。先调用 `_build_tc_invoice_identity_resolution`，再把同一 resolution 传给两个 build 方法，断言：

```python
self.assertEqual(len(detail_rows), 1)
self.assertEqual(len(summary_rows), 1)
self.assertEqual(detail_rows[0].status, "需核对")
self.assertEqual(summary_rows[0].status, "需核对")
self.assertIn("配组依据：唯一业务指纹 PO+Article+Style", detail_rows[0].identity_diagnostics)
self.assertEqual(detail_rows[0].invoice_number, summary_rows[0].invoice_number)
```

- [x] **Step 2: 运行定向测试确认 RED**

Run: `cd tms-backend && python -m unittest tests.test_jessca_module.JesscaModuleReferenceTableTests.test_tc_invoice_comparison_reuses_business_identity_resolution_for_detail_and_summary -v`

Expected: FAIL，原因是共享 resolution 接口或诊断字段尚不存在。

- [x] **Step 3: 实现身份单元适配与共享 resolution**

按首次出现的 `source_file` 聚合现有记录：

```python
def _build_tc_invoice_identity_resolution(
    self,
    invoice_records: List[InvoiceRecord],
    tc_records: List[TcInvoiceRecord],
    invoice_summaries: Optional[List[InvoiceSummaryRecord]] = None,
    tc_summaries: Optional[List[TcInvoiceSummary]] = None,
) -> InvoiceIdentityResolution:
    fty_candidates = self._build_fty_invoice_identity_candidates(
        invoice_records,
        invoice_summaries or [],
    )
    tc_candidates = self._build_tc_invoice_identity_candidates(
        tc_records,
        tc_summaries or [],
    )
    return resolve_invoice_identities(fty_candidates, tc_candidates)
```

详情和汇总不再各自按表内号贪心弹出 TC 组，而是按 resolution 中的 `source_file` 收集记录。没有显式传入 resolution 时，各方法用自身可用记录创建兼容 resolution。

- [x] **Step 4: 把身份诊断合并进比较结果**

为两个比较行 dataclass 增加带默认值的：

```python
identity_diagnostics: Tuple[str, ...] = ()
identity_match_basis: str = ""
```

文件名/业务指纹兜底、单文件预检冲突和跨侧表内号不一致都进入 `issue_detail`，因此已配但身份存在问题的状态必须是 `需核对`。源号码继续分别写入 `fty_invoice_number` 与 `tc_invoice_number`。

- [x] **Step 5: 运行定向测试确认 GREEN**

Run: `cd tms-backend && python -m unittest tests.test_jessca_module.JesscaModuleReferenceTableTests.test_tc_invoice_comparison_reuses_business_identity_resolution_for_detail_and_summary -v`

Expected: PASS。

- [x] **Step 6: 写空号码、单边预检和歧义失败测试**

覆盖：

- FTY-only 且文件名号与表内号不同，结果仍含预检诊断。
- TC-only 且表内号缺失，结果含“表内 Invoice Number 缺失”。
- 两个 TC 文件共享文件名号但表内号冲突，不与 FTY 自动配组。
- 空表内号且无其他证据时，即使批次只剩一份 FTY 和一份 TC 也不配组。

- [x] **Step 7: 运行新增测试确认 RED 后实现最小修正**

Run: `cd tms-backend && python -m unittest tests.test_jessca_module.JesscaModuleReferenceTableTests.test_tc_invoice_identity_precheck_is_reported_without_counterpart tests.test_jessca_module.JesscaModuleReferenceTableTests.test_tc_invoice_comparison_does_not_pair_without_identity_evidence -v`

Expected: 首次运行 FAIL；修正后再次运行全部 PASS。

- [x] **Step 8: Task 2 回归检查点**

Run: `cd tms-backend && python -m unittest tests.test_jessca_invoice_identity tests.test_jessca_module -v`

Expected: 全部 PASS。

---

### Task 3: 处理流程与 Excel 用户可见诊断

**Files:**
- Modify: `tms-backend/modules/jessca_module.py`
- Modify: `tms-backend/tests/test_jessca_module.py`

**Interfaces:**
- Consumes: Task 2 的共享 `InvoiceIdentityResolution`
- Produces: `_write_tc_identity_diagnostic_row(self, ws: openpyxl.worksheet.worksheet.Worksheet, row_idx: int, max_column: int, diagnostics: List[str], thin_border: Border) -> None`
- Preserves: 现有 13 列 TC INV 矩阵与 API/result 统计字段

- [x] **Step 1: 扩展 1014 工作簿失败测试**

在现有 1014 回归用例中断言组标题下出现唯一诊断行，内容同时包含：

```text
配组依据：文件名 Invoice Number=10-08-26-1014
FTY 文件名与表内 Invoice Number 不一致
FTY=10-08-26-1020
TC=10-08-26-1014
```

保留矩阵断言：FTY 行显示 1020、TC 行显示 1014、结果列为“不一致”。

- [x] **Step 2: 运行 1014 测试确认 RED**

Run: `cd tms-backend && python -m unittest tests.test_jessca_module.JesscaModuleReferenceTableTests.test_tc_invoice_comparison_pairs_unique_filename_number_and_flags_header_mismatch -v`

Expected: FAIL，原因是 Sheet 尚未输出身份诊断行。

- [x] **Step 3: 写用户可见诊断行**

在每个发票组标题之后收集 summary/detail 的 `identity_diagnostics`，去重并保持顺序。非空时新增一行合并 `A:M`：

```text
发票身份诊断：<诊断 1>；<诊断 2>
```

诊断行使用浅黄色填充、自动换行和现有细边框；无身份诊断的正常组不增加额外行，保持旧版布局紧凑。

- [x] **Step 4: 在主流程只解析一次身份**

`_build_tc_invoice_comparison_context` 在读取全部 FTY/TC 明细与汇总后调用一次 `_build_tc_invoice_identity_resolution`，将同一对象传给详情和汇总构建，确保两者关系完全一致。

- [x] **Step 5: 运行 1014 与共享解析测试确认 GREEN**

Run: `cd tms-backend && python -m unittest tests.test_jessca_module.JesscaModuleReferenceTableTests.test_tc_invoice_comparison_pairs_unique_filename_number_and_flags_header_mismatch tests.test_jessca_module.JesscaModuleReferenceTableTests.test_tc_invoice_comparison_reuses_business_identity_resolution_for_detail_and_summary -v`

Expected: 全部 PASS。

- [x] **Step 6: 运行 Jessca 全套专项测试**

Run: `cd tms-backend && python -m unittest tests.test_jessca_invoice_identity tests.test_jessca_module -v`

Expected: 全部 PASS，无 warning/error。

---

### Task 4: 真实样本与仓库级验证

**Files:**
- Verify: `tms-backend/modules/jessca_invoice_identity.py`
- Verify: `tms-backend/modules/jessca_module.py`
- Verify: `tms-backend/tests/test_jessca_invoice_identity.py`
- Verify: `tms-backend/tests/test_jessca_module.py`

**Interfaces:**
- Consumes: 完成后的 Jessca 处理链路
- Produces: 真实 1014 配组证据、完整测试结果与最终 diff 审计

- [x] **Step 1: 用真实 PDF/XLS 重跑解析与配组**

使用：

```text
C:/Users/Jax_shi/Documents/xwechat_files/wxid_3evca3d6xwvp22_a3e5/msg/file/2026-08/FTY INV-TMS26663 10-08-26-1014.xls
C:/Users/Jax_shi/Documents/xwechat_files/wxid_3evca3d6xwvp22_a3e5/msg/file/2026-08/TC Invoice 10-08-26-1014.pdf
```

断言详情与汇总各一个核对组，FTY/TC 表内号分别为 1020/1014，`PO/Article/Style/Quantity` 正常成对，身份诊断显示文件名配组依据与号码冲突。

- [x] **Step 2: 运行完整专项测试**

Run: `cd tms-backend && python -m unittest tests.test_jessca_invoice_identity tests.test_jessca_module -v`

Expected: 全部 PASS。

- [x] **Step 3: 运行变更范围检查**

Run: `npm run check:changed:dry-run`

Run: `npm run check:changed`

Expected: 识别并通过 Jessca 后端专项检查。

- [x] **Step 4: 最终 diff 与工作区审计**

Run: `git diff --check`

Run: `git diff --stat`

Run: `git status --short --branch`

Expected: 无空白错误；仅包含 Jessca 身份解析、专项测试和本任务设计/计划文档；不执行暂存、提交或推送。

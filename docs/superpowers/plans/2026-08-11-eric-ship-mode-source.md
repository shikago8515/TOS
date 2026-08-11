# Eric Ship Mode Source Resolution Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 `Destination_Extract.SHIP MODE` 按 `PO + Style` 读取 Size Breakdown 的实际 `Shipment Mode`，并对缺失和多值冲突输出明确诊断。

**Architecture:** 在现有 `EricModule` 内新增一个纯索引构建 helper，把 `final_data.records` 转换为 `(PO, Style) -> ShipmentModeResolution`。`build_destination_rows_for_reconciliation` 只消费该索引：J 列保留 Check Excel 原值，K 列写入唯一的 Size Breakdown 原值，L 列在缺失或冲突时写诊断；现有运输方式规范化只用于正常 Note 判断，不再决定 K 列数据。

**Tech Stack:** Python 3、`dataclasses`、`typing.Literal`、`openpyxl`、`unittest`、现有 `EricModule` 对账流程。

## Global Constraints

- Size Breakdown 的 `Final_Data.Shipment Mode` 是 K 列 `SHIP MODE` 的唯一权威数据源。
- Check Excel 的 `*SHIP MODE` 必须原样保留在 J 列。
- 匹配键固定为规范化后的 `(PO Number, Working Number/Style)`，不得降级为 PO 单字段匹配。
- 同一主键没有可用模式时 K 留空，L 写 `未匹配 Size Breakdown Shipment Mode`。
- 同一主键存在多个模式时 K 留空，L 写稳定排序的诊断，例如 `运输方式冲突：Ocean / SPEED TRUCK`。
- 运输方式去重忽略大小写和首尾空格；输出保留首次出现值的修剪后写法。
- 不修改 API、前端、Sheet 名称、列名、列顺序、上传下载契约、`SP_Extract` 或其他核对规则。
- 不新增第三方依赖。

---

## File Map

- Modify: `tms-backend/modules/eric_module.py` — 定义解析结果类型、构建 Size Breakdown 运输方式索引、回写 Destination 行。
- Modify: `tms-backend/tests/test_eric_module.py` — 覆盖唯一值、同 PO 多 Style、大小写去重、缺失、冲突和工作簿输出。
- Verify: `tms-backend/tests/test_eric_api_contract.py` — 证明 API 响应契约未变化。
- Verify: 用户提供的 `SS27-Pack-bulk-order-breakdown-0720-1L8012-新增826010-PO-汇总---2_eric_reconcile_20260811_084041.xlsx` — 真实 PO 回归，不作为仓库测试依赖。

---

### Task 1: Size Breakdown Shipment Mode 权威索引

**Files:**
- Modify: `tms-backend/modules/eric_module.py:109-120`
- Test: `tms-backend/tests/test_eric_module.py:259-264`

**Interfaces:**
- Produces: `ShipmentModeKey = Tuple[str, str]`
- Produces: `ShipmentModeStatus = Literal["resolved", "missing", "conflict"]`
- Produces: `ShipmentModeResolution(status: ShipmentModeStatus, value: str = "", diagnostic: str = "")`
- Produces: `EricModule.build_final_shipment_mode_index(final_data: Dict[str, Any]) -> Dict[ShipmentModeKey, ShipmentModeResolution]`

- [ ] **Step 1: 写唯一值、同 PO 多 Style 与格式去重失败测试**

在 `test_eric_module.py` 增加：

```python
def test_build_final_shipment_mode_index_uses_po_and_style(self):
    final_data = {
        "records": [
            {
                "PO Number1": 902885740,
                "Working Number": " rc2701ow008a ",
                "Shipment Mode": " SPEED TRUCK ",
            },
            {
                "PO Number1": "0902885740",
                "Working Number": "RC2701OW008A",
                "Shipment Mode": "speed truck",
            },
            {
                "PO Number1": "0902885740",
                "Working Number": "RC2701OW009A",
                "Shipment Mode": "Ocean",
            },
        ]
    }

    index = self.module.build_final_shipment_mode_index(final_data)

    speed_truck = index[("0902885740", "RC2701OW008A")]
    self.assertEqual(speed_truck.status, "resolved")
    self.assertEqual(speed_truck.value, "SPEED TRUCK")
    self.assertEqual(speed_truck.diagnostic, "")
    self.assertEqual(
        index[("0902885740", "RC2701OW009A")].value,
        "Ocean",
    )
```

- [ ] **Step 2: 写缺失与冲突失败测试**

```python
def test_build_final_shipment_mode_index_reports_missing_and_conflict(self):
    final_data = {
        "records": [
            {
                "PO Number1": "0902885741",
                "Working Number": "RC2701OW008A",
                "Shipment Mode": None,
            },
            {
                "PO Number1": "0902885742",
                "Working Number": "RC2701OW008A",
                "Shipment Mode": "SPEED TRUCK",
            },
            {
                "PO Number1": "0902885742",
                "Working Number": "RC2701OW008A",
                "Shipment Mode": "Ocean",
            },
        ]
    }

    index = self.module.build_final_shipment_mode_index(final_data)

    missing = index[("0902885741", "RC2701OW008A")]
    self.assertEqual(missing.status, "missing")
    self.assertEqual(missing.value, "")
    self.assertEqual(
        missing.diagnostic,
        "未匹配 Size Breakdown Shipment Mode",
    )
    conflict = index[("0902885742", "RC2701OW008A")]
    self.assertEqual(conflict.status, "conflict")
    self.assertEqual(conflict.value, "")
    self.assertEqual(
        conflict.diagnostic,
        "运输方式冲突：Ocean / SPEED TRUCK",
    )
```

- [ ] **Step 3: 运行两个测试确认 RED**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_eric_module.EricModuleYticSourceTests.test_build_final_shipment_mode_index_uses_po_and_style tests.test_eric_module.EricModuleYticSourceTests.test_build_final_shipment_mode_index_reports_missing_and_conflict -v
```

Expected: 两项均因 `build_final_shipment_mode_index` 尚不存在而 FAIL；不得在未观察到 RED 前写生产实现。

- [ ] **Step 4: 定义解析结果类型**

在 `eric_module.py` 顶部增加明确导入：

```python
from collections import defaultdict
from dataclasses import dataclass
from typing import DefaultDict, Literal
```

保留现有 `typing` 导入项并合并 `DefaultDict`、`Literal`，然后在类型别名区域定义：

```python
ShipmentModeKey = Tuple[str, str]
ShipmentModeStatus = Literal["resolved", "missing", "conflict"]


@dataclass(frozen=True)
class ShipmentModeResolution:
    status: ShipmentModeStatus
    value: str = ""
    diagnostic: str = ""
```

- [ ] **Step 5: 实现权威索引 helper**

在 `normalize_ship_mode` 附近增加：

```python
def build_final_shipment_mode_index(
    self,
    final_data: Dict[str, Any],
) -> Dict[ShipmentModeKey, ShipmentModeResolution]:
    modes_by_key: DefaultDict[ShipmentModeKey, Dict[str, str]] = defaultdict(dict)
    for record in final_data.get("records", []):
        po_key = self.normalize_po_key(record.get("PO Number1") or record.get("PO Number"))
        style_key = self.normalize_text_key(record.get("Working Number"))
        if not po_key or not style_key:
            continue
        modes_for_key = modes_by_key[(po_key, style_key)]
        source_value = str(record.get("Shipment Mode") or "").strip()
        normalized_value = self.normalize_text_key(source_value)
        if normalized_value and normalized_value not in modes_for_key:
            modes_for_key[normalized_value] = source_value

    resolutions: Dict[ShipmentModeKey, ShipmentModeResolution] = {}
    for key, modes_for_key in modes_by_key.items():
        if not modes_for_key:
            resolutions[key] = ShipmentModeResolution(
                status="missing",
                diagnostic="未匹配 Size Breakdown Shipment Mode",
            )
            continue
        if len(modes_for_key) == 1:
            resolutions[key] = ShipmentModeResolution(
                status="resolved",
                value=next(iter(modes_for_key.values())),
            )
            continue
        conflict_values = sorted(
            modes_for_key.values(),
            key=self.normalize_text_key,
        )
        resolutions[key] = ShipmentModeResolution(
            status="conflict",
            diagnostic=f"运输方式冲突：{' / '.join(conflict_values)}",
        )
    return resolutions
```

- [ ] **Step 6: 运行两个测试确认 GREEN**

Run Task 1 Step 3 的同一命令。

Expected: 2 tests PASS。

- [ ] **Step 7: 运行 Eric 模块测试并提交 Task 1**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_eric_module -v
```

Expected: 全部 Eric 模块测试 PASS。

Commit:

```powershell
git add tms-backend/modules/eric_module.py tms-backend/tests/test_eric_module.py
git commit -m "fix: 建立 Eric 运输方式权威索引"
```

---

### Task 2: Destination Extract 按 PO + Style 回写

**Files:**
- Modify: `tms-backend/modules/eric_module.py:1250-1318`
- Test: `tms-backend/tests/test_eric_module.py:373-606`

**Interfaces:**
- Consumes: `build_final_shipment_mode_index(final_data) -> Dict[ShipmentModeKey, ShipmentModeResolution]`
- Modifies: `EricModule.build_destination_rows_for_reconciliation(final_data: Dict[str, Any], ytic_data: Dict[str, Any]) -> List[List[Any]]`
- Preserves: `YTIC_DESTINATION_HEADERS` 的 18 列顺序和 J 列 `*SHIP MODE`

- [ ] **Step 1: 写 Destination 行回写失败测试**

增加一个局部 helper 构造 18 列 Destination 行，并写测试：

```python
def test_destination_rows_use_size_breakdown_mode_by_po_and_style(self):
    def destination_row(po: str, style: str, source_mode: str) -> list[object]:
        return [
            po,
            style,
            "SS27",
            "2027",
            "TM4",
            "ISC",
            date(2026, 11, 7),
            date(2026, 11, 7),
            0,
            source_mode,
            "wrong check-derived value",
            "",
            "Hong Kong",
            "HONG KONG",
            1,
            401,
            "2332,2432",
            "PIECES",
        ]

    final_data = {
        "records": [
            {
                "PO Number1": "0902885740",
                "Working Number": "RC2701OW008A",
                "Shipment Mode": "SPEED TRUCK",
                "PODD": date(2026, 11, 7),
            },
            {
                "PO Number1": "0902885740",
                "Working Number": "RC2701OW009A",
                "Shipment Mode": "Ocean",
                "PODD": date(2026, 11, 7),
            },
            {
                "PO Number1": "0902885742",
                "Working Number": "RC2701OW008A",
                "Shipment Mode": "SPEED TRUCK",
                "PODD": date(2026, 11, 7),
            },
            {
                "PO Number1": "0902885742",
                "Working Number": "RC2701OW008A",
                "Shipment Mode": "Ocean",
                "PODD": date(2026, 11, 7),
            },
        ]
    }
    ytic_data = {
        "destination_headers": list(YTIC_DESTINATION_HEADERS),
        "destination_rows": [
            destination_row("0902885740", "RC2701OW008A", "By Truck"),
            destination_row("0902885740", "RC2701OW009A", "By Sea"),
            destination_row("0902885742", "RC2701OW008A", "By Truck"),
            destination_row("0902885743", "RC2701OW008A", "By Sea"),
        ],
    }

    rows = self.module.build_destination_rows_for_reconciliation(final_data, ytic_data)

    self.assertEqual(rows[0][9], "By Truck")
    self.assertEqual(rows[0][10], "SPEED TRUCK")
    self.assertIsNone(rows[0][11])
    self.assertEqual(rows[1][10], "Ocean")
    self.assertIs(rows[1][11], True)
    self.assertIsNone(rows[2][10])
    self.assertEqual(rows[2][11], "运输方式冲突：Ocean / SPEED TRUCK")
    self.assertIsNone(rows[3][10])
    self.assertEqual(rows[3][11], "未匹配 Size Breakdown Shipment Mode")
```

- [ ] **Step 2: 运行新测试确认 RED**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_eric_module.EricModuleYticSourceTests.test_destination_rows_use_size_breakdown_mode_by_po_and_style -v
```

Expected: FAIL；当前 K 列仍保留 Check Excel 派生值，冲突/缺失也没有业务诊断。

- [ ] **Step 3: 在 Destination 构建中消费权威索引**

在 `build_destination_rows_for_reconciliation` 中：

```python
style_index = header_index.get("*STYLE NUMBER")
shipment_mode_index = self.build_final_shipment_mode_index(final_data)
```

每行在写 Note 前执行：

```python
shipment_mode_resolution = ShipmentModeResolution(
    status="missing",
    diagnostic="未匹配 Size Breakdown Shipment Mode",
)
if po_index is not None and style_index is not None:
    shipment_mode_key = (
        self.normalize_po_key(self.row_value(export_row, po_index)),
        self.normalize_text_key(self.row_value(export_row, style_index)),
    )
    shipment_mode_resolution = shipment_mode_index.get(
        shipment_mode_key,
        shipment_mode_resolution,
    )
if ship_mode_index is not None:
    while len(export_row) <= ship_mode_index:
        export_row.append(None)
    export_row[ship_mode_index] = (
        shipment_mode_resolution.value
        if shipment_mode_resolution.status == "resolved"
        else None
    )
```

写 L 列时，先输出异常诊断；仅 `resolved` 时继续现有 `By Sea/Ocean -> True` 规则：

```python
if shipment_mode_resolution.status != "resolved":
    export_row[ship_mode_note_index] = shipment_mode_resolution.diagnostic
else:
    export_row[ship_mode_note_index] = True if is_by_sea_ocean else None
```

- [ ] **Step 4: 运行新测试确认 GREEN**

Run Task 2 Step 2 的同一命令。

Expected: PASS。

- [ ] **Step 5: 更新既有工作簿测试的缺失语义**

现有 `test_reconciliation_workbook_contains_required_sheets_and_text_compare` 的 `final_data` 不包含 `Shipment Mode`。保持该 fixture 不变，并把原先 L2/L4 为 `True` 的断言改为：

```python
for cell_address in ("K2", "K3", "K4", "K5", "K6", "K7", "K8"):
    self.assertIsNone(destination_sheet[cell_address].value)
for cell_address in ("L2", "L3", "L4", "L5", "L6", "L7", "L8"):
    self.assertEqual(
        destination_sheet[cell_address].value,
        "未匹配 Size Breakdown Shipment Mode",
    )
```

正常 `By Sea/Ocean -> True` 已由 Task 2 Step 1 的 resolved 行覆盖。

- [ ] **Step 6: 运行 Eric 模块与 API 契约回归**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_eric_module tests.test_eric_api_contract -v
```

Expected: 全部 PASS；仅保留已知的 `StarletteDeprecationWarning`，无失败或错误。

- [ ] **Step 7: 提交 Task 2**

```powershell
git add tms-backend/modules/eric_module.py tms-backend/tests/test_eric_module.py
git commit -m "fix: 回写 Eric Size Breakdown 运输方式"
```

---

### Task 3: 真实样本与仓库级验证

**Files:**
- Verify: `tms-backend/modules/eric_module.py`
- Verify: `tms-backend/tests/test_eric_module.py`
- Source: `C:/Users/Jax_shi/Documents/xwechat_files/wxid_3evca3d6xwvp22_a3e5/msg/file/2026-08/SS27-Pack-bulk-order-breakdown-0720-1L8012-新增826010-PO-汇总---2_eric_reconcile_20260811_084041.xlsx`

**Interfaces:**
- Consumes: 用户结果工作簿中的 `Final_Data` 和 `Destination_Extract`。
- Produces: 真实 PO `0902885740`、`0902885741` 的可核验 J/K/L 值和最终测试证据。

- [ ] **Step 1: 用真实工作簿读取两侧数据并调用新逻辑**

使用只读 `openpyxl` 加载工作簿：

```python
from pathlib import Path

from openpyxl import load_workbook

from modules.eric_module import EricModule


result_path = Path(
    r"C:\Users\Jax_shi\Documents\xwechat_files\wxid_3evca3d6xwvp22_a3e5"
    r"\msg\file\2026-08"
    r"\SS27-Pack-bulk-order-breakdown-0720-1L8012-新增826010-PO-汇总"
    r"---2_eric_reconcile_20260811_084041.xlsx"
)
wb = load_workbook(result_path, read_only=True, data_only=False)
try:
    final_ws = wb["Final_Data"]
    destination_ws = wb["Destination_Extract"]
    final_headers = [cell.value for cell in next(final_ws.iter_rows())]
    final_data = {
        "headers": final_headers,
        "records": [
            dict(zip(final_headers, row))
            for row in final_ws.iter_rows(min_row=2, values_only=True)
        ],
    }
    destination_headers = [cell.value for cell in next(destination_ws.iter_rows())]
    ytic_data = {
        "destination_headers": destination_headers,
        "destination_rows": [
            list(row)
            for row in destination_ws.iter_rows(min_row=2, values_only=True)
        ],
    }
    rows = EricModule().build_destination_rows_for_reconciliation(final_data, ytic_data)
finally:
    wb.close()
```

- [ ] **Step 2: 断言真实 PO 的数据归属**

按 `CUSTOMER PO NUMBER` 找到两行并断言：

```python
po_index = destination_headers.index("CUSTOMER PO NUMBER")
target_rows = {
    str(row[po_index]).strip(): row
    for row in rows
    if str(row[po_index]).strip() in {"0902885740", "0902885741"}
}
assert target_rows["0902885740"][9] == "By Truck"
assert target_rows["0902885740"][10] == "SPEED TRUCK"
assert target_rows["0902885740"][11] is None
assert target_rows["0902885741"][9] == "By Truck"
assert target_rows["0902885741"][10] == "SPEED TRUCK"
assert target_rows["0902885741"][11] is None
sea_rows = [row for row in rows if row[9] == "By Sea"]
assert len(sea_rows) == 211
assert all(row[10] == "Ocean" for row in sea_rows)
```

这些断言同时确认两个 resolved Truck 行的 L 列为空，其他 211 个 `By Sea/Ocean` 行仍从 Size Breakdown 得到 `Ocean`。

- [ ] **Step 3: 运行变更范围检查**

Run:

```powershell
npm run check:changed:dry-run
npm run check:changed
git diff --check
git status --short --branch
```

Expected: 变更规划只覆盖 Eric 后端、Eric 测试和本任务文档；全部检查退出码为 0；工作区无未提交业务代码。

- [ ] **Step 4: 最终提交计划勾选更新（如有）**

若执行期间勾选了本计划步骤，只暂存本计划文件并提交：

```powershell
git add docs/superpowers/plans/2026-08-11-eric-ship-mode-source.md
git commit -m "docs: 记录 Eric 运输方式修复验证"
```

不得在本任务中执行 `push`、合并 `main` 或发布；这些操作等待用户单独确认。

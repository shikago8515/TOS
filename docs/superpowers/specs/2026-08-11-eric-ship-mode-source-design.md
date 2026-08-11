# Eric Destination Ship Mode 数据归属设计

## 目标

根治 Eric 对账结果中 `Destination_Extract.SHIP MODE` 抓取错误的问题。该列不再由 Check Excel 的 `*SHIP MODE` 转换得到，而是按业务主键从 Size Breakdown 的 `Final_Data.Shipment Mode` 读取权威原值。

真实回归样本必须满足：

- PO `0902885740`、Style `RC2701OW008A` 的 `SHIP MODE` 为 `SPEED TRUCK`。
- PO `0902885741`、Style `RC2701OW008A` 的 `SHIP MODE` 为 `SPEED TRUCK`。
- `*SHIP MODE` 继续保留 Check Excel 中的 `By Truck`，方便并排核对。

## 数据归属

- Size Breakdown 拥有实际运输方式，来源字段为 `Final_Data.Shipment Mode`。
- Check Excel 拥有待核对运输方式，来源字段为 `Destination_Extract.*SHIP MODE`。
- `Destination_Extract.SHIP MODE` 是 Size Breakdown 权威值在核对表中的投影，不再是 `*SHIP MODE` 的派生值。
- 现有 `normalize_ship_mode` 仅可用于比较诊断，不得再决定 `Destination_Extract.SHIP MODE` 的输出。

这条边界确保未来出现新的运输方式时，只要 Size Breakdown 已提供原值，核对结果就能自动显示，不需要继续扩充硬编码映射表。

## 匹配主键

使用规范化后的 `(PO Number, Working Number/Style)` 作为唯一匹配键：

- Size Breakdown：优先读取 `PO Number1`，回退到 `PO Number`；Style 读取 `Working Number`。
- Destination Extract：PO 读取 `CUSTOMER PO NUMBER`；Style 读取 `*STYLE NUMBER`。
- PO 继续使用现有 `normalize_po_key`，Style 使用现有 `normalize_text_key`，避免数字格式、大小写和首尾空格造成假性未匹配。

不使用 PO 单字段匹配，避免同一 PO 下多个 Style 相互串值。

## 解析结果

先遍历 `final_data.records`，为每个 `(PO, Style)` 收集去重后的非空 `Shipment Mode`，再形成三种状态。运输方式去重忽略大小写和首尾空格，但保留首次出现值的修剪后写法用于输出，避免仅格式不同就产生假冲突：

1. `resolved`：恰好一个非空值。
2. `missing`：没有可用值或 Destination 行找不到对应主键。
3. `conflict`：同一主键存在多个不同值。

输出规则：

- `resolved`：K 列 `SHIP MODE` 原样写入唯一的 Size Breakdown 值。
- `missing`：K 列留空，L 列 `SHIP MODE NOTE` 写入 `未匹配 Size Breakdown Shipment Mode`。
- `conflict`：K 列留空，L 列写入 `运输方式冲突：<值1> / <值2>`；冲突值稳定排序，保证输出和测试可重复。
- J 列 `*SHIP MODE` 在所有状态下保持 Check Excel 原值。

对成功匹配且没有异常的行，保留现有 `SHIP MODE NOTE` 行为，避免扩大本次变更范围。异常诊断优先于原有普通 Note 值。

## 模块边界

改动限定在现有 Eric 后端模块和测试：

- `tms-backend/modules/eric_module.py`
  - 新增带清晰类型的运输方式解析结果模型或等价明确结构。
  - 新增从 `final_data` 构建 `(PO, Style)` 索引的单一职责 helper。
  - 在 `build_destination_rows_for_reconciliation` 中消费索引并写入 K/L 列。
- `tms-backend/tests/test_eric_module.py`
  - 覆盖唯一值、缺失、冲突、大小写/空格、同 PO 多 Style 和真实 Truck 场景。

不修改前端、API path、上传字段、下载响应、Sheet 名称、列名、列顺序、日期/数量/目的地核对规则或 `SP_Extract`。

## 错误处理与兼容性

- 缺失或冲突是业务诊断，不中断整个工作簿生成。
- 不静默选择第一条、不按文件顺序碰运气，也不回退为由 Check Excel 推导 K 列。
- 空值不会参与冲突集合；`SPEED TRUCK` 等原值除首尾空格外不改写大小写或词义。同一模式仅大小写不同时视为一个值，并输出首次出现的修剪后写法。
- 找不到必要表头时继续沿用现有表头/工作簿诊断，不新增内部异常直出。
- 现有正常 `By Sea` / `Ocean` 样本的 K 列仍应得到 Size Breakdown 中的 `Ocean`，可见结果保持一致。

## 测试与验收

采用测试驱动实现，先添加失败用例，再修改生产代码：

1. 单元测试证明 K 列从 Size Breakdown 读取，而不是由 J 列派生。
2. 同一 PO 的不同 Style 分别解析，证明不会串值。
3. 同一 `PO + Style` 多个模式时 K 留空、L 输出稳定冲突诊断。
4. 缺失主键或 Shipment Mode 时 K 留空、L 输出缺失诊断。
5. 既有 Sea/Courier、日期、数量、目的地和工作簿结构测试继续通过。
6. 处理用户提供的真实结果/源数据，核对 `0902885740`、`0902885741` 的 J/K/L 可见值。

验证命令：

```powershell
cd tms-backend
python -m unittest tests.test_eric_module tests.test_eric_api_contract -v
```

完成后再运行仓库根目录的变更范围检查：

```powershell
npm run check:changed:dry-run
npm run check:changed
git diff --check
```

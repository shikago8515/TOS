# Eric 后端模块职责拆分设计

**日期：** 2026-08-24
**状态：** 已确认
**范围：** 在不改变 Eric Excel 处理行为和 API 契约的前提下，拆分 `tms-backend/modules/eric_module.py` 的工作簿工具、Pack Size 预处理、YTIC 解析和核对输出职责。

## 1. 背景

`tms-backend/modules/eric_module.py` 当前约 1,655 行，包含 68 个函数或方法，同时承担以下职责：

- Excel 日期、数值、样式、列宽和筛选处理。
- Pack Size 工作簿的辅助列写入、重复表头拆分和尺码列展开。
- `Final_Data` 读取与规范化。
- YTIC 工作簿的 PO 区块、小节表头、Destination、SP 和 Size 数据解析。
- Shipment Mode、PO、尺码和文本核对。
- 核对结果 Sheet 的生成、公式、格式和标色。
- `process_file()` 与 `process_reconciliation()` 的流程编排、日志捕获和返回结果组装。

这些职责集中在一个类中，使局部业务修改需要理解大部分文件，也增加了 Eric 最近 Shipment Mode、SP 表头和日期规则调整的回归风险。现有测试已经覆盖主要核对行为，适合先补特征测试，再做无行为变化的职责迁移。

## 2. 目标

1. 将工作簿通用工具、Pack Size 预处理、YTIC 解析和核对输出拆成独立内部模块。
2. 保留 `modules.eric_module.EricModule` 作为唯一公共门面。
3. 保持现有 API、方法签名、返回字典、Sheet、公式、样式、标色和业务规则不变。
4. 为拆分边界补充可重复的特征测试和模块级测试。
5. 使 `eric_module.py` 控制在约 450 行以内，只承担兼容代理和流程编排。

## 3. 非目标

- 不修改 Eric 前端页面、API 路径、上传字段、下载 URL 或 response schema。
- 不修改 Excel 字段名、Sheet 名称、Sheet 顺序、公式、样式、列宽、日期格式或标色规则。
- 不调整 Shipment Mode、Destination、PO、尺码和文本核对口径。
- 不引入新的领域对象、序列化格式、依赖或工具链。
- 不优化算法性能，不修复迁移过程中发现的既有业务缺陷。
- 不修改产品版本、发布配置或其他业务模块。

## 4. 总体架构

拆分后的依赖方向如下：

```text
api/eric_api.py
    ↓
modules/eric_module.py
    ├─ modules/eric_source_processing.py
    ├─ modules/eric_ytic_parser.py
    ├─ modules/eric_reconciliation.py
    └─ modules/eric_workbook_utils.py
```

`eric_module.py` 可以导入四个内部模块。三个业务内部模块可以导入 `eric_workbook_utils.py`；`eric_reconciliation.py` 可以消费 `eric_ytic_parser.py` 暴露的表头常量和解析结果。内部模块不得反向导入 `eric_module.py`，不得形成循环依赖。

内部实现优先使用带类型提示的模块级函数。当前逻辑基本无持久实例状态，本轮不引入 parser、writer 或 pipeline 对象体系。

## 5. 模块职责

### 5.1 `eric_workbook_utils.py`

只承载不包含 Eric 业务判断的工作簿能力：

- 实际数据行、空行和表头行判断。
- 单元格样式复制、列宽复制、自动列宽和自动筛选。
- Excel 日期序列号、文本日期和输出日期格式转换。
- 文本、数值、尺码和输出值的通用规范化。
- `.xls` 到可供 `openpyxl` 使用路径的准备逻辑。
- 被多个内部模块共同使用的 `SheetRows`、`WorkbookRows` 等轻量类型别名。

Germany courier、Peru 名称兼容、Shipment Mode 等业务规则不得放入该模块。

### 5.2 `eric_source_processing.py`

承载 Pack Size 输入到 `Final_Data` 的处理：

- 添加并填充 `PO Number1`、`Article Number1` 等现有辅助列。
- 拆分重复 PO 表头区块。
- 将尺码列展开为标准明细行。
- 读取生成后的 `Final_Data`，保持当前字段、顺序和数据结构。
- 保持旧格式转换、临时文件和输出路径语义。

该模块不解析 YTIC，不生成核对 Sheet。

### 5.3 `eric_ytic_parser.py`

只读取和解释 YTIC 输入：

- 读取 `.xls`、`.xlsx`、`.xlsm` 工作簿行。
- 识别 PO 区块、区块内小节表头和第一条有效数据行。
- 提取 Destination、SP 和 Size 数据。
- 保留 YTIC 表头标准化、日期差和 Destination 名称兼容规则。
- 暴露 `YTIC_DESTINATION_HEADERS` 与 `YTIC_SP_HEADERS`。

该模块不写输出文件，也不组装 API 返回结果。

### 5.4 `eric_reconciliation.py`

承载核对计算和结果工作簿写入：

- 文本、PO、数量和 Shipment Mode 核对键规范化。
- 建立按 `PO Number + Style` 解析 Shipment Mode 的索引。
- 生成 Size Check、PO Check、PO Text Compare 和 Destination 结果行。
- 保持 `OK`、`FINAL_ONLY`、`YTIC_ONLY`、`QTY_DIFF` 等现有状态。
- 写入现有 Sheet、表头、公式、样式、列宽、筛选和行标色。
- 返回当前流程需要的差异数量和行数统计。

该模块消费已经读取的 `Final_Data` 和 YTIC 解析结果，不负责上传文件、API 错误或历史归档。

### 5.5 `eric_module.py`

继续提供 `EricModule` 公共类，并仅承担：

- `process_file()` 与 `process_reconciliation()` 的执行顺序。
- 当前 `stdout` 日志捕获、成功/失败消息和返回字典组装。
- 对现有辅助方法的薄代理，确保测试和潜在隐藏调用方不因拆分失效。
- 对 `YTIC_DESTINATION_HEADERS`、`YTIC_SP_HEADERS` 和 `ShipmentModeResolution` 的兼容导出。

## 6. 公共兼容边界

以下入口必须保持：

```python
from modules.eric_module import EricModule
from modules.eric_module import YTIC_DESTINATION_HEADERS, YTIC_SP_HEADERS
```

`tms-backend/modules/__init__.py` 的惰性 `EricModule` 导出保持不变。`eric_api.py` 继续只实例化 `EricModule`，不直接依赖新内部模块。

本轮保留当前 `EricModule` 上已有的辅助方法名称和调用方式。无状态方法可通过 `staticmethod` 或显式薄代理转发；需要组合多个步骤的方法保留在门面层。代理不得改变位置参数、关键字参数、默认值或返回类型。

## 7. 数据流

### 7.1 单文件处理

```text
process_file
→ 准备 openpyxl 输入
→ 添加辅助列
→ 拆分重复表头
→ 展开尺码列
→ 输出 Final_Data
→ 组装现有结果字典
```

执行顺序、输出命名和日志顺序保持当前实现。

### 7.2 双文件核对

```text
process_reconciliation
→ 通过源文件处理模块生成 Final_Data
→ 读取并规范化 Final_Data
→ 解析 YTIC PO 区块与三个小节
→ 建立 Shipment Mode、PO、尺码和文本索引
→ 生成各核对结果行
→ 写入现有核对工作簿
→ 组装现有统计与结果字典
```

内部模块继续使用当前 `dict`、`list`、tuple key 和状态字符串传递数据，不在本轮引入新的领域序列化契约。

## 8. 错误处理与资源边界

- 内部模块不新增宽泛 `except Exception`，异常继续传播到 `EricModule` 的现有流程边界。
- `EricModule` 保留当前成功、失败、日志和输出路径返回语义。
- `eric_api.py` 保留现有脱敏 `500` 文案，不暴露路径、traceback 或工作簿内部信息。
- 旧格式转换文件、临时工作簿和输出目录的创建与清理时机保持不变。
- 模块导入错误、循环依赖和缺失函数必须直接使测试失败，不做静默兼容。
- 如果迁移时发现疑似既有业务缺陷，只记录为后续问题，不在本次结构提交中修改。

## 9. 迁移顺序

1. 在现有实现仍作为基线时补公共门面和代表性工作簿特征测试。
2. 迁移纯工作簿工具，保留 `EricModule` 代理并运行专项测试。
3. 迁移 Pack Size 预处理与 `Final_Data` 读取，运行单文件处理测试。
4. 迁移 YTIC 只读解析，运行区块顺序、空行和小节缺失边界测试。
5. 迁移核对计算与工作簿写入，运行 Shipment Mode、PO、尺码、公式、样式和标色测试。
6. 收缩 `eric_module.py`，检查依赖方向和公共导出。
7. 运行 Eric API、安全错误和变更范围门禁。

每一步只移动一个职责组；该组测试未通过时不继续下一组。

## 10. 测试设计

### 10.1 特征测试

实施前锁定：

- `EricModule` 导入路径、辅助方法和兼容常量。
- `process_file()`、`process_reconciliation()` 的返回字段和统计。
- 输出 Sheet 名称、顺序、表头、公式、日期格式、列宽和标色。
- Shipment Mode 的 resolved、missing、conflict 状态及 `PO Number + Style` 唯一键。
- `OK`、`FINAL_ONLY`、`YTIC_ONLY`、`QTY_DIFF` 状态。
- YTIC 小节顺序变化、空行和空核对结果。

工作簿断言比较单元格值、公式和样式语义，不使用容易受 ZIP 元数据影响的整个 `.xlsx` 字节哈希。

### 10.2 内部模块测试

- `eric_workbook_utils.py`：日期序列号、文本日期、公式宽度、数值和尺码规范化。
- `eric_source_processing.py`：重复表头、空行、辅助列和 Unpivot 行数。
- `eric_ytic_parser.py`：PO 区块、小节换序、缺失小节和有效首行。
- `eric_reconciliation.py`：数量状态、Shipment Mode 冲突、PO/Text 顺序、空 Size Check 和输出样式。

已有 `tests.test_eric_module` 继续通过公共门面验证兼容行为；新增测试可直接覆盖内部模块，但不得只测试代理是否被调用。

### 10.3 验证命令

```powershell
cd tms-backend
python -m unittest tests.test_eric_module tests.test_eric_api_contract -v
python -m unittest tests.test_file_security_utils.LegacyApiSecurityTests.test_eric_process_returns_sanitized_500_detail -v
python -m compileall modules/eric_module.py modules/eric_*.py api/eric_api.py

cd ..
npm run check:changed
git diff --check
```

## 11. 验收标准

- `eric_module.py` 约 450 行以内，只保留门面、兼容代理和流程编排。
- 四个内部模块职责单一，依赖方向清晰且无循环导入。
- API 路径、上传字段、response schema、下载 URL 和历史 module id 不变。
- 生成工作簿的 Sheet、字段、顺序、公式、样式、标色、日期和业务状态不变。
- Eric 专项测试、API 契约、脱敏错误测试、`compileall`、`npm run check:changed` 和 whitespace 检查全部通过。
- 变更仅包含 Eric 模块源码、对应测试、设计/计划文档和必要的长期说明；不修改版本、发布配置、前端或其他业务模块。
- 六个既有未跟踪的 2026-08-19 计划/设计文档保持不变。

## 12. 风险与回退

- **隐藏调用方风险：** 保留 `EricModule` 方法和常量兼容导出，并增加公共表面测试。
- **移动代码引入顺序变化：** 特征测试锁定 Sheet、行序、公式和日志关键结果，迁移按职责逐步进行。
- **循环导入风险：** 固定单向依赖，内部模块禁止导入门面。
- **超范围修复风险：** 发现既有业务问题时单独记录，不在本次结构改动中处理。

回退时可整体还原四个内部模块及 `eric_module.py` 门面调整；API 与调用方始终只依赖兼容门面，因此不需要同步回退前端或 API 层。

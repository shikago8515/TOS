# OC Available 批量维护与 Season/Pack 修正设计

日期：2026-08-10
状态：业务方案已确认，待编写实施计划
关联基线：`docs/superpowers/specs/2026-08-06-oc-available-design.md`

## 1. 背景与目标

现有 OC Available MVP 已在 TOS 中提供 All Styles、Factory OC 和 OC Available 三个页面，但实际试用暴露出以下问题：

- All Styles 和 Factory OC 只能逐条新增、修改和删除，不适合按工厂、月份维护大量数据。
- Factory Code 与 Factory 由用户分别输入，容易产生同一工厂的名称不一致。
- All Styles 的 FC Month、FC Quantity 当前为必填，不支持先保存基础款式资料、后补 Forecast。
- 筛选器不能基于已有值多选，搜索能力也不统一。
- OC Available 将 `SS26`、`FW26` 等 Season 错当成 Pack，导致 Pack 表头和筛选项错误。
- OC Available 的表头、汇总工厂显示、排序和数据刷新不符合业务使用方式。

本次改造继续使用 TOS 现有 Vue 3 + FastAPI + MySQL 架构，不引入简道云等第三方 SaaS，也不引入需要额外授权的专业表格组件。

## 2. 已确认业务规则

### 2.1 Factory

OC 模块初始工厂主数据为：

| Factory Code | Factory |
| --- | --- |
| 1L8006 | DDSLT |
| 1L8012 | VENT |
| 3LP001 | XO |

- Factory Code 是工厂业务标识。
- 用户选择 Factory Code 后，Factory 自动带出，不能自由输入另一个名称。
- 后续可以新增、改名和停用工厂。
- 已被业务数据引用的工厂不能物理删除。
- 本工厂主数据只服务 OC 模块，不修改其他 TOS 模块已有的工厂简称映射。

### 2.2 Season 与 Pack

- 一个 Season 可以对应多个 Pack。
- 同一业务 Pack 如果属于不同 Season，业务会调整 Pack 名称，因此数据库中的 `Season + Pack` 关系可以直接使用。
- `SS26`、`FW26`、`SS27` 是 Season，不是 Pack。
- 2026 年默认 Season 为 `SS26`、`FW26`、`SS27`；2027 年默认 Season 为 `SS27`、`FW27`、`SS28`，依次类推。
- OC Available 先按 Year/Season 筛选，再从数据库取得所选 Season 下的实际 Pack 并展开为动态列。

### 2.3 FC Month 与 FC Quantity

- FC Month 与 FC Quantity 必须同时填写或同时为空。
- 两者同时为空时允许保存；该行不贡献 Forecast 或 Planned 数量，但其 Season、实际 Pack 和 Working Number 归属仍用于展示和 Release Existing 映射。
- 只填写其中一个时拒绝保存，并返回具体行和字段错误。
- All Styles 和 Factory OC 的输入、数据库存储及计算单位均为 pcs。
- OC Available 页面和导出的显示单位为 K，最多保留三位小数。

### 2.4 Y/N 与 Planned Total Order

- Y/N 的持久化粒度保持为 `Factory Code + Month + Pack`。
- 用户可以对当前筛选范围内的整个 Pack 批量设置 Y/N。
- 用户可以勾选部分工厂/月行后，对指定 Pack 批量设置 Y/N。
- 用户仍可修改单个工厂/月/Pack 单元格。
- 用户可以删除人工覆盖并“恢复默认”。
- 默认状态规则：当 `Existing Order Qtty >= FC Quantity` 且 FC Quantity 大于 0 时为 Y，否则为 N。
- 当状态为 N 时：`Planned Quantity = max(FC Quantity - Existing Order Qtty, 0)`。
- 当状态为 Y 时：`Planned Quantity = 0`。

该规则确保部分下单不会把整笔 Forecast 再次计入 Planned，也不会在订单尚未下完时过早标记为 Y。

## 3. 方案选择

采用“现有 TOS 原生批量表格工作区”方案：

- 继续复用 Element Plus、现有 API 客户端和页面视觉规范。
- 在 OC feature 内新增共享的批量编辑状态、剪贴板解析和校验模型。
- 不把主表永久变成所有单元格始终可编辑的表格；用户显式进入批量编辑模式，避免浏览时误改。
- 通过批量 API 一次提交新增、修改和删除操作。
- 后端执行最终校验、并发校验和事务提交。

不采用以下方案：

- 仅在现有单条弹窗上增加少量按钮：无法解决连续月份录入和 Excel 粘贴效率问题。
- 引入 Handsontable、AG Grid Enterprise 等组件：当前需求不值得承担授权、包体和长期维护成本。

## 4. 模块与页面位置

### 4.1 Database -> Factories

新增 OC 工厂主数据页面，提供：

- Factory Code、Factory、启用状态和更新时间列表。
- 新增工厂。
- 修改 Factory 名称。
- 启用、停用工厂。
- 基于 Factory Code 或 Factory 的大小写不敏感部分搜索。

All Styles 和 Factory OC 的工厂下拉框底部提供“管理工厂”入口，跳转到该页面。

### 4.2 Database -> All Styles

保留现有查看、导入、模板下载、导出和单条编辑能力，同时增加：

- 批量编辑模式。
- 插入空行、复制行、删除选中行。
- 从 Excel 复制后按 Tab/换行矩阵粘贴。
- 复制选中区域为 TSV，便于粘贴回 Excel。
- 批量设置选中行的 Season、Factory、Merch、FC Month 等字段。
- 保存前预览新增、修改、删除数量和错误单元格。
- “资料待补充”筛选，用于查找 FC Month/FC Quantity 同时为空的数据。
- 列显示选择器。

### 4.3 Database -> Factory OC

除通用批量编辑能力外，增加“按月份生成”：

- 选择一个或多个 Factory。
- 选择开始月份和结束月份。
- 为每个工厂、每个月生成一行。
- 生成到前端编辑缓冲区的新行可以暂时不填 OC，随后通过粘贴或批量填充完成；提交保存前 OC 仍为必填。
- 对已存在的 `Factory Code + Month` 显示冲突提示，不静默覆盖。

### 4.4 Sophia -> OC Available

保留明细、汇总、Release 导入和导出能力，调整为：

- Year、Season、Pack、Factory、Month 均使用已有数据生成的筛选选项。
- Season、Pack、Factory、Month 支持多选和下拉搜索。
- Pack 选项随 Year/Season 联动。
- 明细默认按 Factory Code 升序、Month 升序排列。
- 支持按 Factory Code、Factory、Month、OC、Existing、Planned、Available 排序。
- 导出沿用当前筛选条件和排序。
- Y/N 支持列头批量、勾选行批量、单元格修改和恢复默认。

## 5. 数据库设计

### 5.1 新增 `tos_oc_factories`

建议字段：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| factory_code | VARCHAR(64) PK | 规范化为大写，创建后不可修改 |
| factory_name | VARCHAR(255) | 显示名称 |
| is_active | TINYINT(1) | 是否允许新数据选择 |
| created_by | VARCHAR(128) | 创建人 |
| updated_by | VARCHAR(128) | 更新人 |
| created_at | TIMESTAMP | 创建时间 |
| updated_at | TIMESTAMP | 更新时间 |

迁移时从 All Styles 和 Factory OC 现有数据合并去重，并确保写入已确认的三个初始工厂。第一阶段不增加物理外键，避免历史导入数据中的未知 Factory Code 阻断迁移；所有新写入由后端做工厂主数据校验。

业务表继续保留 `factory_name` 作为写入时快照，但查询展示优先使用工厂主数据中的当前名称。这样既能统一当前显示，也不会丢失历史原值。

### 5.2 调整 `tos_oc_all_styles`

- `fc_month` 改为可空。
- `fc_quantity` 改为可空。
- 后端请求模型、Excel 解析和批量保存入口共同保证两者同时为空或同时有值；数据库列允许 NULL，并通过生成列唯一索引约束空月份业务键。
- 增加规范化月份生成列，例如 `fc_month_key = COALESCE(fc_month, '')`。
- 业务唯一键调整为 `working_number + factory_code + pack + fc_month_key`，避免 MySQL 唯一索引允许多个 NULL 导致重复空月份记录。
- 保留 `factory_code + fc_month`、`pack + fc_month` 和 `working_number` 查询索引。

### 5.3 保留 `tos_oc_order_status_overrides`

现有 `factory_code + order_month + pack` 唯一键符合确认后的 Y/N 粒度，不改变键结构。

批量恢复默认通过删除对应人工覆盖记录实现，而不是写入一个新的默认值。

### 5.4 新增 `tos_oc_data_revision`

新增单行版本表：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| id | TINYINT PK | 固定为 1 |
| revision | BIGINT | 每次相关事务成功后递增 |
| updated_at | DATETIME | 最近变更时间 |

All Styles、Factory OC、Factories、Release import 和 Y/N override 的受支持写接口都必须在同一事务内递增 revision。直接绕过 TOS API 修改数据库不属于受支持写入路径。

## 6. API 设计

### 6.1 工厂主数据

- `GET /api/oc-master-data/factories`
- `POST /api/oc-master-data/factories`
- `PUT /api/oc-master-data/factories/{factory_code}`
- `PATCH /api/oc-master-data/factories/{factory_code}/status`

Factory Code 创建后不可改；改 Code 需要新建新工厂并停用旧工厂。

### 6.2 筛选选项

新增：

- `GET /api/oc-master-data/filter-options`

返回 All Styles 和 Factory OC 中实际存在的 Season、Pack、Factory、Merch 和 Month。

扩展：

- `GET /api/oc-available/filters?year=2026&seasons=SS26&seasons=FW26`

响应明确区分 `seasons` 和 `packs`，Pack 项包含所属 Season，前端不再调用 `defaultPacksForYear`。

### 6.3 批量保存

新增：

- `POST /api/oc-master-data/all-styles/batch`
- `POST /api/oc-master-data/factory-capacities/batch`

请求按操作类型分组：

```json
{
  "creates": [{ "values": {} }],
  "updates": [{ "id": 1, "expected_updated_at": "2026-08-10T10:00:00", "values": {} }],
  "deletes": [{ "id": 2, "expected_updated_at": "2026-08-10T10:00:00" }]
}
```

处理规则：

- 单批次限制最大记录数，初始值 1,000。
- 全批次先校验，再进入数据库事务。
- 新增、修改、删除要么全部成功，要么全部回滚。
- `expected_updated_at` 不匹配时返回 409，并列出冲突记录。
- 唯一键冲突、工厂停用、字段组合错误返回结构化行级错误。
- 成功响应返回新增/修改/删除数量和最新 revision。

现有单条 CRUD 和 Excel 导入接口继续保留，避免破坏已有调用。

### 6.4 OC Available 查询与排序

扩展 matrix/export 查询参数：

- `year`
- `seasons[]`
- `packs[]`
- `factory_codes[]`
- `months[]`
- `sort_by`
- `sort_order`

服务端仅允许白名单排序字段，不能把前端字段名直接拼接进 SQL。

### 6.5 Y/N 批量设置

新增：

- `PUT /api/oc-available/status-overrides/batch`

前端将当前筛选范围或勾选行展开为明确的单元格列表：

```json
{
  "cells": [
    {
      "factory_code": "1L8006",
      "month": "2026-09",
      "pack": "SS27 RC LIBERTY PACK",
      "status": "Y"
    }
  ]
}
```

`status` 为 Y/N 时执行 upsert；恢复默认时传递明确的 reset 操作并删除 override。批量操作执行前，前端显示影响单元格数量。

### 6.6 数据版本

- `GET /api/oc-available/revision`

返回：

```json
{
  "revision": 42,
  "updated_at": "2026-08-10T10:00:00"
}
```

## 7. 筛选、搜索与排序规则

- 多选筛选参数使用重复 query 参数传输，不使用逗号拼接，避免 Pack 名中出现标点时产生歧义。
- Factory Code 和 Season 写入时规范化为大写。
- 普通搜索使用 trim 后的部分匹配。
- 数据库查询显式使用项目统一的大小写不敏感规则，不依赖不同环境的默认 collation 偶然一致。
- All Styles 搜索覆盖 Pack、Season、Working Number、Factory Code、Factory、Merch。
- Factory OC 搜索覆盖 Factory Code、Factory。
- 下拉选项来自实际数据和工厂主数据，按显示名称稳定排序。
- OC Available 默认排序为 Factory Code ASC、Month ASC。

## 8. OC Available 计算与展示

### 8.1 Pack 选择

1. 根据 Year 得到默认 Season 序列。
2. 根据用户选择的 Season 查询实际 Pack。
3. 如果用户进一步选择 Pack，只计算选中的 Pack。
4. 不再把默认 Season 字符串写入 Pack 列表。

服务器测试数据已验证实际关系示例：

- Season `SS27`
- Pack `SS27 RC ANIMAL PACK- WOMEN`
- Pack `SS27 RC LIBERTY PACK`

### 8.2 计算公式

对每个 `Factory Code + Month + Pack`：

```text
Forecast = All Styles FC Quantity 合计
Existing = Release Order Quantity 合计
Default Status = Y，条件为 Existing >= Forecast 且 Forecast > 0；否则 N
Planned = 0，当最终 Status = Y
Planned = max(Forecast - Existing, 0)，当最终 Status = N
```

对每个 `Factory Code + Month`：

```text
Existing Order Qtty = 所选 Pack 的 Existing 合计
Planned Total Order = 所选 Pack 的 Planned 合计
OC available = OC - Existing Order Qtty - Planned Total Order
```

FC Month/FC Quantity 同时为空的 All Styles 行不贡献 Forecast 或 Planned 数量，仍用于实际 Pack 展示和 Release Existing 映射，并在 warnings 中返回待补充数量和示例。

缺少 Factory OC 时保持现有安全行为：OC 和 OC available 返回 null，不能按 0 计算。

### 8.3 明细表头

使用 PPT 确认的完整名称：

- `OC`
- `Existing Order Qtty`
- `Planned Total Order`
- `OC available`
- 每个实际 Pack 的 Forecast 数量列
- 每个实际 Pack 的 Y/N 列

页面表格上方显示 `Unit: K`。数量最多显示三位小数，并去除无意义的末尾 0；数据库和 API 计算值仍保持 pcs 精度。

### 8.4 汇总

- 汇总按 Month 聚合所选工厂。
- `Factories` 显示实际工厂，格式为 `Factory Code - Factory`。
- 多个工厂使用英文逗号和空格连接，例如 `1L8006 - DDSLT, 3LP001 - XO`。
- 不再把 Factories 显示为数量。
- 只要该月任一参与计算的工厂缺少 Factory OC，汇总 OC 和 OC available 返回 null，并给出缺失工厂提示。

## 9. 自动刷新与编辑保护

OC Available 页面：

- `onMounted` 和 `onActivated` 时立即读取 revision。
- 页面处于激活且浏览器可见状态时，每 10 秒读取一次 revision。
- revision 未变化时不重新请求 matrix。
- revision 变化时重新加载筛选项和当前 matrix。
- 页面失活或卸载时停止轮询。
- 同一客户端完成 OC 写操作后，通过前端共享 revision 状态立即触发检查，不等待下一次轮询。

All Styles 和 Factory OC 批量编辑页面：

- 没有未保存修改时可以自动刷新。
- 存在未保存修改时禁止自动覆盖本地编辑缓冲区。
- 检测到 revision 变化后显示“服务器数据已更新”提示，要求用户重新加载或先处理当前修改。
- 保存时仍通过 `expected_updated_at` 做最终并发校验。
- 所有更新入口必须让 `updated_at` 严格递增，不能依赖 `TIMESTAMP` 的秒级自动更新时间。
- 已有记录可在 Factory Code 保持原值时继续使用停用工厂并修改其他字段；新建、Excel 导入或改到其他停用工厂仍拒绝。
- Release Working Number 先基于目标年度全部完整 Forecast 与 FC 双空记录确定全局归属，再应用页面筛选；Existing 月份使用 Release `PODD`。
- 主数据 Excel 导入通过文件类型与 SHA-256 唯一键原子认领批次，不使用 revision 预锁，避免与普通业务行保存形成反向锁顺序。

本方案不使用 WebSocket/SSE。10 秒 revision 轮询只读取一个轻量版本号，能够覆盖多用户更新，并避免持续重新计算完整矩阵。

## 10. 错误处理与审计

- 所有批量请求由 Pydantic 做外层结构校验，业务模块做逐行字段和跨字段校验。
- 用户错误返回行号、字段名、错误代码和可读消息。
- 内部异常不直接返回数据库结构、SQL 或服务器路径。
- 文件导入继续执行 basename、扩展名和目录边界校验。
- 工厂新增、改名、停用，批量 CRUD、Release 导入和 Y/N 覆盖记录 actor 与时间。
- 生产代码不增加临时 `console.log()` 或 `print()`。

## 11. 迁移与兼容

迁移顺序：

1. `SCHEMA_DDL` 幂等创建 Factories、revision 和其他 OC 表。
2. 将 All Styles Forecast 两列调整为可空，增加 generated `fc_month_key`，再替换业务唯一索引。
3. 为旧环境的 Factories 表补齐 active 和 actor 字段。
4. 从现有业务表回填工厂主数据并写入三个确认工厂。
5. 幂等确保 revision 单行存在，不覆盖已有版本号。
6. 扩展 API，同时保留现有单条接口。
7. 切换前端筛选模型和 OC Available Season/Pack 逻辑。
8. 审计现有 status override；如果 override 的 pack 只等于 Season 且数据库不存在同名实际 Pack，列入迁移告警，不自动删除。

迁移必须是幂等的，重复启动后端不能重复创建索引、覆盖业务数据或重置 revision。

本迁移不提供自动 down migration。生产回滚优先回退应用并保留向前兼容的表结构；若必须恢复旧 All Styles 约束，需先备份、停止 OC 写入、处理所有空 Forecast 对和重复业务键，再按“删除 v2 唯一索引、删除 `fc_month_key`、恢复两列 `NOT NULL`、重建旧唯一索引”的顺序执行。Factories 和 revision 表默认保留，避免回滚过程丢失主数据和版本基线。

## 12. 测试与验收

### 12.1 后端

- 工厂主数据 CRUD、停用、引用保护和名称展示测试。
- FC Month/FC Quantity 同空、同填、只填一个的测试。
- 空月份业务唯一键和并发重复写入测试。
- 1,000 行批量创建、修改、删除事务测试。
- 批量保存中任意一行错误时整批回滚测试。
- `updated_at` 冲突返回 409 测试。
- 大小写不敏感和部分搜索测试。
- Year -> Season -> Pack 过滤测试。
- 部分下单时 Planned 使用剩余量测试。
- Pack 批量 Y/N、选中行 Y/N、单格覆盖和恢复默认测试。
- 汇总 Factories 文本、缺少 OC、排序和导出测试。
- revision 在所有受支持写操作后递增测试。

### 12.2 前端

- Excel TSV 复制、粘贴、空单元格和多行解析测试。
- 批量编辑脏状态、新增/复制/删除行和取消修改测试。
- Factory Code 自动填充 Factory 测试。
- 多选筛选、级联 Pack 选项和部分搜索测试。
- Y/N 批量范围和影响数量确认测试。
- 自动刷新、页面重新激活和脏数据保护测试。
- 表头、单位、汇总工厂显示和排序测试。

### 12.3 端到端验收场景

1. 一次生成 3 个工厂 12 个月的 36 行 Factory OC，并通过粘贴完成数值录入。
2. 从 Excel 粘贴多条 All Styles，部分记录 FC Month/FC Quantity 同时为空并成功保存。
3. 使用小写和部分 Pack/Factory 名搜索到已有数据。
4. 选择 Year=2026、Season=SS27，只显示 SS27 下的真实 Pack，不显示名为 SS27 的虚假 Pack 列。
5. 对一个 Pack 的当前筛选范围批量设为 Y，再将某个工厂/月单独改为 N。
6. 恢复该单元格默认状态后，按 Existing 与 Forecast 重新计算 Y/N。
7. 汇总显示实际工厂名称，按 Factory/Month 排序后导出顺序一致。
8. 另一个客户端修改 Factory OC 后，打开的 OC Available 页面在 10 秒内自动更新。

## 13. 本次明确不做

- 不迁移到简道云或其他第三方数据平台。
- 不引入付费表格组件。
- 不提供任意单元格字体、字体颜色、背景色的数据库持久化。
- 不改变 Release 数据来源的长期集成方式；本次继续保留现有上传流程和未来数据库接入边界。
- 不修改 OC 模块以外的工厂名称映射。
- 不删除现有单条 CRUD、Excel 导入和旧 API 兼容路径。

## 14. 构建判断

本方案可以在当前仓库内构建。主要风险集中在数据库幂等迁移、批量事务与并发冲突、Season/Pack 兼容和 keep-alive 页面自动刷新。上述风险均已有明确设计和可验证的验收场景，不需要外部平台或新的付费依赖。

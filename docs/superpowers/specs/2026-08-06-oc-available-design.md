# OC Available MVP Design

## 目标

在 TOS 内新增工厂产能主数据维护和剩余产能计算能力，用户可以直接维护或通过 Excel 导入数据，数据持久化到现有 MySQL，并在 Sophia 分组中查询、调整和导出 OC Available。

## 已确认口径

- OC 表示可生产数量，不表示小时。
- Factory OC、All Styles `FC Quantity` 和 Release `Order Quantity` 均以“件”为输入和数据库存储单位。
- OC Available 的页面和结果导出除以 1000 后以“千件（K pcs）”展示，后端 API 和计算过程仍保留件数。
- 千件展示保留三位小数，使 `0.001 K pcs` 对应 `1 件`；换算只发生在展示和 OC Available 导出层，不回写数据库。
- `OC Available = OC - Existing Order Quantity - Planned Total Order`。
- All Styles 预计数量按 `Factory Code + Pack + FC Month` 汇总。
- Factory OC 按 `Factory Code + Month` 匹配。
- Release 实际订单通过 `Working Number` 映射到 All Styles，再按 `PODD` 月份汇总。
- 默认完成状态采用数量判断：实际数量大于等于 FC Quantity 时为 `Y`，否则为 `N`。
- `N` 状态的 Planned Quantity 为 `max(FC Quantity - Existing Order Quantity, 0)`，避免部分下单时重复扣减。
- 用户可以覆盖单个 `Factory Code + Month + Pack` 的 `Y/N`，人工覆盖优先于默认状态。
- Release Excel 视为当前完整快照。新批次校验成功后整体替换当前有效 Release 数据，旧批次保留历史但不参与计算。

## 导航与页面

### Database -> All Styles

- 展示字段：Pack、Season、Working Number、Factory Code、Factory、Merch、FC Month、FC Quantity（件）。
- 支持筛选、排序、分页、显示/隐藏列、单行新增、编辑、删除、模板下载、Excel 导入和导出。
- Excel 导入按 `Working Number + Factory Code + Pack + FC Month` 更新或新增。

### Database -> Factory OC

- 展示字段：Factory Code、Factory、Month、OC（件）。
- 支持筛选、排序、分页、单行新增、编辑、删除、模板下载、Excel 导入和导出。
- Excel 导入按 `Factory Code + Month` 更新或新增。

### Sophia -> OC Available

- 筛选项：Year、Factory（多选）、Pack（多选）。
- 默认 Pack：年份 `YYYY` 对应 `SSYY`、`FWYY`、`SS(YY+1)`，同时合并数据库中实际存在的 Pack。
- 明细视图按工厂和月份以千件展示 OC、Existing Order Quantity、Planned Total Order、OC Available，并为每个 Pack 以千件展示 FC Quantity、Existing Quantity 和 Y/N。
- 汇总视图按月份合并所选工厂，不展示 Pack 明细。
- 页面内提供 Release Excel 导入、刷新、明细导出和汇总导出。
- 计算值只读；Pack 的 Y/N 可编辑。
- OC Available 明细和汇总 Excel 的数量列统一导出为千件，并在表头标记 `K pcs`。

## 数据模型

### `tos_oc_all_styles`

- 主键 `id`。
- 业务唯一键：`working_number + factory_code + pack + fc_month`。
- 数量字段使用 `DECIMAL(18, 2)`，字段值表示件数。
- 保存创建时间、更新时间和操作者。

### `tos_oc_factory_capacity`

- 主键 `id`。
- 业务唯一键：`factory_code + capacity_month`。
- `capacity_value` 使用 `DECIMAL(18, 2)`，字段值表示件数。

### `tos_oc_import_batches`

- 保存导入类型、文件名、SHA-256、状态、总行数、成功行数、错误明细和操作者。
- 同一文件 SHA-256 重复上传时返回已有结果，不重复写入。

### `tos_oc_release_orders`

- 保存批次、Working Number、Order Quantity、PODD、来源行号。
- 只有一个 Release 批次处于有效状态。

### `tos_oc_order_status_overrides`

- 业务唯一键：`factory_code + order_month + pack`。
- 保存 `Y/N`、操作者和更新时间。

## 后端边界

- `api/oc_master_data_api.py`：主数据 CRUD、Excel 导入、模板和导出。
- `modules/oc_master_data_module.py`：字段规范化、Excel 解析和主数据导出。
- `api/oc_available_api.py`：Release 导入、筛选项、计算、状态覆盖和结果导出。
- `modules/oc_available_module.py`：Release 解析、Working Number 映射、纯计算和结果 workbook。
- `utils/oc_store.py`：所有 OC MySQL 查询与事务。
- `utils/mysql_store.py`：只登记 OC 表 DDL，不加入业务查询。

## API

- `GET/POST /api/oc-master-data/all-styles`
- `PUT/DELETE /api/oc-master-data/all-styles/{record_id}`
- `POST /api/oc-master-data/all-styles/import`
- `GET /api/oc-master-data/all-styles/template`
- `GET /api/oc-master-data/all-styles/export`
- `GET/POST /api/oc-master-data/factory-capacities`
- `PUT/DELETE /api/oc-master-data/factory-capacities/{record_id}`
- `POST /api/oc-master-data/factory-capacities/import`
- `GET /api/oc-master-data/factory-capacities/template`
- `GET /api/oc-master-data/factory-capacities/export`
- `POST /api/oc-available/release-orders/import`
- `GET /api/oc-available/filters`
- `GET /api/oc-available/matrix`
- `PUT /api/oc-available/status-overrides`
- `GET /api/oc-available/export`

## 校验与错误处理

- 仅接受 `.xlsx`，上传文件名先取 basename 并校验扩展名。
- 使用共享 `excel_header_detection.py` 定位表头。
- 月份统一为 `YYYY-MM`，PODD 必须是有效日期。
- 数量必须为非负数；空行忽略。
- 新模板使用 `FC Quantity (Pieces)`、`OC (Pieces)` 和 `Order Quantity (Pieces)` 标明单位；解析器继续兼容旧表头 `FC Quantity`、`OC`、`Capacity` 和 `Order Quantity`。
- 导入先完整解析和校验，再开启事务写入；存在错误时整批不落业务表。
- 用户可见错误包含文件名、候选 Sheet 和缺失字段，不返回数据库异常或内部路径。
- Release 的 Working Number 无匹配或匹配到多个工厂/Pack 时不参与计算，并在响应 warnings 中列出数量和示例。
- 缺少 Factory OC 时返回 `null`，前端显示“缺少 OC”，不能按 0 计算。

## 初版不做

- 按小时、SMV、效率或工作日历换算。
- 单元格字体、背景色和公式编辑等完整 Excel 编辑器能力。
- 自动连接未来的大货订单数据库。
- 独立业务权限系统；初版沿用 TOS 当前访问边界，同时保存操作者字段。
- 删除导入历史和恢复任意历史快照的管理页面。

## 验收标准

- 三个页面均出现在约定导航位置，路由可直接访问。
- 两类主数据支持在线 CRUD、Excel 导入、模板和导出。
- Release 快照导入可重复执行且不会重复计算。
- 标准样本中明细和汇总结果符合公式，部分下单只计算剩余计划量。
- 人工 Y/N 覆盖后重新查询立即生效。
- 缺少 OC、无法映射 Working Number、重复业务键和非法文件均有明确提示。
- 后端专项测试、前端测试、类型检查和构建通过，页面经桌面和窄屏浏览器检查。

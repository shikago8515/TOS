# OC 工作簿编辑与汇总易用性设计

## 业务目标

完善 All Styles 与 Factory OC 的表格编辑体验，解决以下三个已复现问题：

1. 单元格输入框中的 `Delete` / `Backspace` 被表格容器劫持，无法正常删除文字，且会误进入删除行流程。
2. All Styles 的视图选择器在工具栏空间不足时被压缩，只能看到部分文字。
3. 空白草稿行误选 Factory Code 后没有清除入口，导致该行参与必填校验并阻断其他更改保存。

同时完善 OC Available 汇总视图：

4. 汇总结果改为按工厂、月份分组展示，Factory 位于最左列、Month 位于第二列；同一工厂连续月份的 Factory 单元格纵向合并并居中。
5. 汇总必须以用户在顶部 Factory 多选框中明确选择的工厂为范围，不再默认显示所有工厂合计。
6. 选择两个及以上工厂时，在各工厂分项之后增加“所选工厂合计”分组，按月份展示所选工厂的合计值。

## 输入材料与根因

- 用户截图显示 All Styles 的文本单元格按删除键后出现“请先选择需要删除的行”。根因是表格容器使用 `@keydown.delete.prevent="deleteSelectedRows"`；Vue 的 `.delete` 同时匹配 `Delete` 与 `Backspace`，输入框事件冒泡后默认编辑行为被阻止。
- All Styles 视图选择器声明了固定宽度，但作为 Flex 子项仍可收缩。工具栏按钮总宽度超过可用空间时，选择器被压缩到无法显示完整选项。
- All Styles 与 Factory OC 的行内 Factory Code `ElSelect` 均未启用 `clearable`。Element Plus 默认清除值为 `undefined`，而现有行模型要求 `string` 并调用 `.trim()`，因此不能只添加 `clearable`，还必须显式将清除值约束为 `''`。
- 现有保存逻辑会忽略完全空白的草稿行，因此不需要修改后端契约或放宽 Factory 必填规则。
- OC Available 顶部已有 `selectedFactoryCodes` 多选状态，`getOcMatrix()` 与 `exportOcMatrix()` 已将其映射为后端 `factory_codes` 参数；现有后端计算已经按该参数过滤 `details` 与按月 `summary`，无需新增筛选 API。
- 当前汇总表只消费按月聚合的 `matrix.summary`，将多个工厂拼在 `Factories` 一列，因此无法形成工厂分组。现有 `matrix.details` 已包含所需的工厂、月份和四项指标，可作为工厂分项；`matrix.summary` 可继续作为“所选工厂合计”。
- Element Plus `ElTable` 支持 `span-method`，可按连续分组返回 `[rowspan, colspan]`；汇总视图取消分页后，工厂分组不会在页边界被拆开。

## 交互设计

### 1. 删除键语义

- 当焦点位于可编辑控件（文本框、数字框、日期控件、下拉搜索输入框）内时，`Delete` 与 `Backspace` 保持控件原生编辑行为，不触发整行删除。
- 当表格容器持有焦点且存在单元格范围选择时，仅 `Delete` 清空所选的可编辑单元格；`Backspace` 不作为表格级快捷键，避免误操作及浏览器导航副作用。
- 清空单元格范围时只记录一次撤销快照，并将实际变化的行标记为待保存。
- All Styles 的只读汇总行和自动关联的 Factory Name 单元格不直接写入；清空 Factory Code 时联动清空 Factory Name。
- 删除整行只允许通过勾选行后点击工具栏“删除行”，不再由容器级删除键直接触发。

### 2. Factory Code 清除

- All Styles 与 Factory OC 的行内 Factory Code 下拉框增加标准清除按钮。
- 清除后的模型值必须为 `''`，同时清空关联的 Factory Name，并复用现有脏状态、撤销与草稿行补齐逻辑。
- 空白草稿行清除 Factory Code 后重新视为完全空白，不参与未保存计数、校验和批量保存，因此不会阻断其他行保存。
- 已保存或包含其他业务字段的非空行仍要求 Factory Code 必填；用户需要重新选择工厂、撤销修改或删除整行。不得把 Factory 改为可选字段。
- 批量修改面板中的 Factory Code 仍是显式“修改为某个工厂”的操作，本次不增加批量清空，以免生成无效主数据。

### 3. 视图选择器与工具栏

- All Styles 的视图选择器设置不可收缩的最小宽度，目标宽度为 `148px`，确保 `Forecast View` 与 `Style Identity` 完整可见。
- 当窗口宽度不超过 `1600px` 时，All Styles 工具栏换到标题下方并允许横向滚动，优先保证控件与操作按钮可读、可访问，不再通过压缩选择器腾挪空间。
- 保持现有颜色、控件高度、导航模型和工具栏操作顺序，不重新设计工作簿视觉语言。

### 4. OC Available 汇总分组与自选合计

- 汇总表移除 `#` 列，列顺序固定为 `Factory`、`Month`、`Factory OC`、`Existing Order Qtty`、`Planned Total Order`、`OC available`，确保 Factory 是真正的最左列、Month 是第二列。
- 工厂分项来自当前矩阵的 `details`，按 `factory_code`、`month` 升序排列。Factory 显示格式保持 `Factory Code - Factory Name`。
- 同一 `factory_code` 的连续月份使用 `ElTable` 的 `span-method` 纵向合并 Factory 单元格；单元格水平、垂直居中，只显示一次工厂名称。
- 当顶部 Factory 未选择任何值时，汇总表不展示 `matrix.summary` 的全工厂合计，改为显示“请先选择需要汇总的工厂”。明细视图仍保留现有空选即查询全部工厂的行为。
- 页面使用“最近一次成功查询所应用的 Factory 列表”构造汇总，不直接使用尚未点击“查询”的筛选框临时值；新查询开始时先使旧汇总失效，成功后再原子更新矩阵与已应用 Factory 快照，避免把旧的全工厂总计误标成所选工厂合计。
- 选择一个工厂时，只展示该工厂的月份分项，不追加内容相同的合计分组。
- 选择两个及以上工厂时，在所有工厂分项之后追加“所选工厂合计”分组；该分组按月份使用后端现有 `matrix.summary` 数值，并以同样方式合并左侧分组名称。
- 汇总视图不使用行分页，完整工厂分组在表格内部滚动区域展示；明细视图继续使用现有分页。
- 搜索框在汇总视图中匹配 Factory 与 Month；搜索结果重新计算当前可见行的 Factory 合并跨度。
- “复制当前视图”与“导出汇总”使用同一列顺序和分组语义。未选择 Factory 时禁止导出汇总并提示用户先选择工厂；导出 Excel 中同一工厂及“所选工厂合计”的 Factory 单元格纵向合并并居中。

## 影响范围

预计修改：

- `tms-frontend/src/pages/database-all-styles/DatabaseAllStylesPage.vue`
- `tms-frontend/src/pages/database-all-styles/database-all-styles.scss`
- `tms-frontend/src/pages/database-factory-oc/DatabaseFactoryOcPage.vue`
- 扩展 `tms-frontend/src/features/oc/components/useSpreadsheetRangeSelection.ts`，集中承载两个工作簿复用的键盘目标判断；具体业务字段清空仍留在各自页面。
- 对应的 Vitest 测试文件。
- `tms-frontend/src/pages/sophia-oc-available/ocSummaryTable.ts`：新增汇总展示行建模与 Factory 合并跨度纯函数。
- `tms-frontend/src/pages/sophia-oc-available/SophiaOcAvailablePage.vue`：改用分组汇总行、空选择提示和无分页汇总视图。
- `tms-frontend/src/pages/sophia-oc-available/useSophiaOcAvailable.ts`：阻止无 Factory 选择时的汇总导出。
- `tms-frontend/src/pages/sophia-oc-available/oc-available-workbook.scss`：汇总 Factory 单元格居中样式。
- `tms-backend/modules/oc_available_module.py`：调整汇总 Excel 的列顺序、分组行与纵向合并，不改变矩阵计算契约。

Delay Report 没有容器级删除键劫持，OC Available 是只读/状态操作表，Database / Factories 使用弹窗表单；本次不修改这些页面。

## 异常与边界处理

- 没有单元格范围选择时按 `Delete` 不做任何表格级操作，也不显示“请选择需要删除的行”。
- 汇总视图不允许清空底层数据。
- 范围内包含只读列时跳过只读单元格，只处理可编辑单元格。
- 清空后若非空行缺少必填字段，继续使用现有逐行校验提示，不向后端提交无效数据。
- 现有撤销、重做、复制、粘贴、排序、筛选和批量保存契约保持不变。
- 汇总 Factory 选择变化后仍以用户点击“查询”得到的当前矩阵和已应用 Factory 快照为准，保持现有筛选提交方式；不在本次改为逐项自动查询。
- 汇总搜索可能隐藏部分月份，Factory 合并跨度只覆盖搜索后仍可见的连续行。
- 单个工厂不显示重复的“所选工厂合计”；两个及以上工厂才显示合计分组。
- 明细视图允许 Factory 空选并显示全部；“汇总不默认全部”只作用于汇总表、复制汇总和导出汇总。

## 测试与验收

自动化测试采用 TDD：先补能稳定复现当前缺陷的失败测试，再写最小实现。

至少覆盖：

1. 输入框内 `Delete` / `Backspace` 不触发 `deleteSelectedRows`，原生文字编辑不被阻止。
2. 表格范围选择按 `Delete` 清空可编辑值，并可通过撤销恢复。
3. 清空 Factory Code 时 Factory Name 同步清空；空白草稿行不再进入保存校验。
4. Element Plus 清除行为写回空字符串而非 `undefined`。
5. Factory OC 具备与 All Styles 一致的键盘保护和 Factory 清除行为。
6. 视图选择器保持 `148px` 最小宽度，中等窗口下完整显示两个选项且工具栏操作仍可访问。
7. 汇总未选 Factory 时为空态；选一个工厂时按工厂、月份显示且无重复合计；选多个工厂时追加按月“所选工厂合计”。
8. 汇总 Factory 位于最左列、Month 位于第二列，相同工厂与合计分组纵向合并、水平垂直居中。
9. 搜索汇总行后合并跨度正确，不出现跨不同工厂合并或隐藏月份留下空白占位。
10. 复制与导出汇总的列顺序、分组、数值及 Factory 合并与页面一致；无 Factory 选择时不执行汇总导出。

实现后运行：

- All Styles、Factory OC 与共享表格选择逻辑的相关 Vitest。
- OC Available 汇总建模、页面接线、页面挂载行为和后端汇总 Excel 的相关测试。
- `cd tms-backend && python -m unittest tests.test_oc_available_module tests.test_oc_available_api -v`
- `cd tms-frontend && npm run lint`
- `cd tms-frontend && npm run typecheck`
- `cd tms-frontend && npm run build`
- 启动本地前端后，在接近用户截图的桌面窗口宽度以及较窄窗口中实际检查布局，并手动验证文字删除、范围清空、工厂清除、撤销和保存。

## 明确不做

- 不修改后端矩阵 API 响应结构、数据库字段或 Factory 必填业务契约。
- 不把整行删除重新绑定到任何无修饰键盘快捷键。
- 不重构全部工作簿工具栏或其他无关表格。
- 不新增独立的“汇总工厂”筛选器；复用顶部现有 Factory 多选。
- 不改变明细视图 Factory 空选即查询全部的现有语义。
- 不调整发布、版本、Electron 打包或服务器部署配置。

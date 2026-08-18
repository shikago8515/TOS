# 通用 Excel 模板映射正确性加固设计

## 背景

通用 Excel 处理当前包含“智能处理”和“模板映射”两条路径。本设计只处理模板映射路径的正确性风险：模板、Sheet 或表头配置变化后可能继续使用旧字段映射；前端声明的模板格式与后端实际保存能力不一致；写入多行时仅复制基础样式，可能丢失公式或保留模板中的旧数据。

智能识别候选排序、置信度解释、会话倒计时、聚合历史结果页和整体视觉收敛属于后续独立阶段，不纳入本次实现。

## 目标

1. 字段映射只能用于生成它的源文件、模板、Sheet 和表头上下文；上下文变化后不得继续处理。
2. 源文件与模板文件使用不同且明确的格式契约，前后端校验一致。
3. 生成结果默认替换模板的数据区，不残留旧业务行。
4. 新增行继承种子行的公式、基础单元格样式和行高；公式引用按目标行转换。
5. 保持现有 API path、上传字段和下载 URL 兼容，不修改智能处理流程。

## 非目标

- 不新增“追加写入”模式。本阶段只提供可预测的替换语义，避免在没有稳定主键或数据区边界时误追加。
- 不自动扩展合并单元格、条件格式、数据验证、PivotTable 或任意复杂 Excel 对象。
- 不修改智能识别规则、业务模块 registry、归档 Outbox、处理历史结构或页面整体视觉语言。
- 不引入新的前端或后端依赖。
- 不重命名兼容标识 `excel-template-mapper-test`、现有路由或 API prefix。

## 文件格式契约

### 源文件

源文件继续接受 `.xls`、`.xlsx` 和 `.xlsm`。源文件只用于读取数据，不执行或复制其中的宏。

### 模板文件

模板只接受 `.xlsx` 和 `.xlsm`：

- `.xlsx` 使用普通 `openpyxl` 工作簿读写，结果扩展名保持 `.xlsx`。
- `.xlsm` 必须以 `keep_vba=True` 打开，结果扩展名保持 `.xlsm`；存在 `vbaProject.bin` 时必须原样保留。
- 包含 VBA 数字签名或 ActiveX 控件的 `.xlsm` 不进入保存流程，返回明确 `400`，避免 `openpyxl` 重写工作簿后静默破坏签名或控件。
- `.xls` 模板在检查和处理阶段都返回 `400`，用户可见消息为“模板文件仅支持 .xlsx / .xlsm，请先另存为 .xlsx”。不在本阶段引入自动格式转换。

`/inspect` 增加可选表单字段 `workbook_role=source|template`。字段缺省时保持旧行为；模板映射页面显式传入角色，使后端可以对模板执行更严格的格式校验。`/process` 无论前端是否传入正确角色，都再次执行模板格式校验。

模板中心已有 `.xls` 记录不删除；当其用于本模块时显示相同的明确错误。模板上传入口在本模块上下文中只允许 `.xlsx/.xlsm`，不改变其他业务模块的模板格式策略。

下载接口根据结果扩展名返回正确媒体类型：

- `.xlsx`：`application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`
- `.xlsm`：`application/vnd.ms-excel.sheet.macroEnabled.12`

## 映射上下文

### 上下文模型

前端新增明确类型 `ExcelTemplateMappingContext`，至少包含：

- 源文件标识：`name`、`size`、`lastModified`。
- 模板来源：`upload` 或 `template-center`。
- 上传模板标识，或模板中心 `templateId`。
- `sourceSheetName`、`sourceHeaderRow`。
- `templateSheetName`、`templateHeaderRow`。

源数据起始行和模板写入起始行属于处理参数，不决定字段映射身份，因此不进入映射上下文；它们在提交前独立校验。

前端保留两个状态：

- `currentMappingContextKey`：由当前页面选择实时计算。
- `inspectedMappingContextKey`：只有源文件和模板都检查成功、自动映射生成后才写入。

`canProcess` 除现有文件与映射检查外，必须要求两个 key 非空且完全相等。后端仍执行完整配置校验，前端 key 只负责防止界面状态误用，不作为安全边界。

### 失效规则

以下任一变化都调用统一的 `invalidateMappingContext`：

- 更换或移除源文件。
- 更换模板文件。
- 在上传模板和模板中心之间切换来源。
- 更换模板中心记录。
- 修改源 Sheet、模板 Sheet、源表头行或模板表头行。

失效后：

- 清空字段映射、结果、成功状态和旧消息。
- 保留已获得的 Sheet 列表，方便用户选择后重新识别。
- 工具栏显示“文件或工作表设置已变化，请重新识别字段”。
- 禁止“生成结果”。

模板来源必须显式且互斥。选择模板中心记录时不再同时提交上传模板；切换回上传模板时不再提交 `templateId`。页面沿用现有卡片结构，只增加轻量的模板来源选择，不重做布局。

检查请求使用递增 generation。若页面上下文在请求完成前变化，旧请求结果不得覆盖新状态。

## 字段映射规则

自动映射继续保留当前“完全匹配优先、规范化匹配回退”逻辑，并增加以下边界：

1. 模板表头为空的列不生成映射项。
2. 非空模板字段继续默认必填，保持当前兼容行为；用户仍可手工取消必填。
3. 同一规范化源表头出现多次时不自动选择第一列，映射保持未匹配并显示“源文件存在重复字段”。
4. 同一规范化模板表头出现多次时保留各目标列，但标记重复诊断，要求用户逐项确认。
5. 本阶段不加入模糊相似度和跨语言别名，避免错误自动匹配；字段别名预设留作后续能力。

浏览器 `localStorage` 不再保存一份脱离上下文的全局字段映射。现有 `tos.excelTemplateMapperTest.mapping.v1` 在加载时忽略并清理，避免旧结构继续产生误导。按模板指纹保存可复用预设属于后续独立功能。

## 替换写入语义

### 管理数据区

模板表头中生成映射项的目标列构成“受管理列”。`template_data_start_row` 是种子行，也是受管理数据区的第一行。

处理开始时先快照种子行中受管理列的值、公式和样式，再清空受管理列从种子行到模板原 `max_row` 的现有值。未进入映射项的空表头列、其他 Sheet 和数据区外单元格不修改。

如果源文件没有有效数据行，仍生成结果文件，并清空原有受管理数据区；响应明确返回写入行数 `0`。

### 新行初始化

对每个源数据行：

1. 从种子行复制受管理列的 `_style`、数字格式、字体、填充、边框、对齐、保护属性和行高。
2. 种子单元格为公式时，使用 `openpyxl.formula.translate.Translator` 将引用转换到目标行。
3. 种子单元格为常量且该目标列未映射源字段时，复制该默认值。
4. 目标列已映射源字段时，源值覆盖种子值或公式。

写入结束后，模板原有数据行超过新结果行数的部分保持清空，从而避免旧业务数据残留。

### 不安全模板特性

如果受管理数据区与合并单元格相交，后端拒绝处理并返回脱敏、可操作的 `400` 消息：“模板数据区包含合并单元格，无法安全扩展，请取消合并后重试”。不静默拆分或复制合并区域。

现有条件格式、数据验证、Excel Table、命名区域和 PivotTable 保持工作簿原状，但本阶段不保证其引用范围随新增行扩展。后端在检测到种子行位于 Excel Table 或数据验证范围内时返回非阻断 warning，提示用户复核结果。该 warning 进入当前结果摘要和本机处理历史，不暴露内部路径。

`/process` 响应增加可选字段 `template_warnings: string[]`。前端将其作为模板结构 warning 展示并写入本机历史；字段缺省时按空数组处理。该字段是向后兼容的增量字段，不改变现有成功、文件名、行数或下载字段。

## 前端数据流

1. 用户选择源文件和唯一模板来源。
2. 用户点击“识别字段”。前端记录当前 generation，并分别以 `workbook_role=source`、`workbook_role=template` 调用 `/inspect`。
3. 两个检查都成功且 generation、上下文仍匹配时，写入检查结果、生成自动映射并保存 `inspectedMappingContextKey`。
4. 用户调整字段、必填状态、数据起始行和模板写入行。
5. 提交前重新检查上下文 key、必填映射、正整数行号和模板格式。
6. 后端重新验证格式和配置，在模板副本上执行替换写入。
7. 前端沿用现有结果摘要、下载和本机历史记录能力。

任一检查失败时不得保留半套可提交映射。已经成功取得的 Sheet 列表可保留，但 `inspectedMappingContextKey` 必须为空。

## 后端边界

改动继续保持现有 `api/excel_template_mapper_api.py` 与 `modules/excel_template_mapper_module.py` 分工：

- API 层负责上传文件名、扩展名、模板角色、下载媒体类型和错误响应。
- 模块层负责工作簿检查、映射配置验证、模板特性诊断和替换写入。
- 不将业务处理逻辑写回 API 层。
- 所有临时工作簿继续在 `finally` 中关闭和清理。
- 内部异常继续写受控日志；用户只看到格式、配置或模板结构相关的脱敏消息。

## 兼容性

- 保持 `/api/excel-template-mapper/inspect`、`/process` 和 `/download/{filename}` 路径不变。
- `workbook_role` 为可选字段，旧调用方不受影响。
- `ExcelTemplateMapperProcessConfig` 现有字段保持不变，不新增必填请求字段。
- module id、处理历史 id、结果下载路径形状和现有响应字段不删除、不重命名；仅增量增加可选 `template_warnings`。
- `.xlsx` 的正常映射结果保持当前字段写入逻辑，只增加上下文保护、旧行清理和公式/行格式复制。
- `.xls` 仍可作为源文件，但不再被误导为可用模板。

## 相关文件

预计修改：

- `tms-frontend/src/pages/excel-template-mapper-test/ExcelTemplateMapperTestPage.vue`
- `tms-frontend/src/pages/excel-template-mapper-test/excelTemplateMapperModel.ts`
- `tms-frontend/src/pages/excel-template-mapper-test/excelTemplateMapperApi.ts`
- `tms-frontend/src/pages/excel-template-mapper-test/excelTemplateMapperModel.test.ts`
- `tms-frontend/src/pages/excel-template-mapper-test/excelTemplateMapperApi.test.ts`
- `tms-backend/api/excel_template_mapper_api.py`
- `tms-backend/modules/excel_template_mapper_module.py`
- `tms-backend/tests/test_excel_template_mapper_module.py`
- `tms-backend/tests/test_excel_template_mapper_api.py`
- `tms-backend/README.md`

如实现中需要新增纯状态模型测试文件，可以放在同一页面目录；不增加新测试框架。

## 测试与验收

采用测试驱动实现，先添加失败用例，再修改生产代码。

### 前端

1. 切换源文件、模板来源、模板中心记录、源 Sheet、模板 Sheet 或任一表头行后，映射上下文立即失效，`canProcess=false`。
2. 重新检查成功后，只有当前上下文可恢复处理。
3. 检查期间切换上下文时，旧请求结果被丢弃。
4. 上传模板和模板中心记录不会同时进入 inspect/process 请求。
5. `.xls` 模板在界面显示明确限制，`.xls` 源文件仍可选择。
6. 空模板表头不生成映射；重复规范化源字段不自动匹配。

### 后端

1. `.xls` 源文件仍能检查和处理；`.xls` 模板在 inspect 和 process 均返回 `400`。
2. `.xlsx` 模板输出保持 `.xlsx`。
3. 使用最小 `.xlsm` fixture 验证输出保持 `.xlsm` 且 ZIP 中 `vbaProject.bin` 未丢失；带 VBA 数字签名或 ActiveX 的 fixture 在写入前被拒绝。
4. 切换 Sheet、表头行和无效起始行继续返回包含文件名、Sheet 和可用范围的诊断。
5. 结果行少于模板旧数据行时，受管理列中的多余旧行被清空。
6. 空源数据生成写入行数 `0` 的结果，并清空旧数据区。
7. 未映射列的种子常量、公式、单元格样式和行高按约定复制；公式引用随目标行变化。
8. 映射源值覆盖目标列种子公式或默认值。
9. 受管理数据区存在合并单元格时拒绝处理，不修改模板原文件。
10. Excel Table 或数据验证覆盖种子行时返回 `template_warnings`，且 warning 进入前端摘要和本机历史。
11. 无关 Sheet、数据区外单元格和结果下载路径保持兼容。

### 验证命令

```powershell
cd tms-frontend
npm exec -- vitest run src/pages/excel-template-mapper-test/excelTemplateMapperModel.test.ts src/pages/excel-template-mapper-test/excelTemplateMapperApi.test.ts
npm run typecheck
```

```powershell
cd tms-backend
python -m unittest tests.test_excel_template_mapper_module tests.test_excel_template_mapper_api -v
```

```powershell
cd D:\project\TOS-main
npm run check:changed:dry-run
npm run check:changed
git diff --check
```

前端实现完成后必须启动本地页面，实际检查上传模板、模板中心、Sheet 切换、过期映射禁用、错误提示、空状态、移动端换行和结果下载。

## 后续阶段

本设计完成并验收后，再分别设计和实施：

1. 智能识别证据展示、候选降噪、会话有效期和 replay audit 门禁。
2. 通用 Excel 聚合历史结果入口。
3. 初始页面信息密度和四步流程视觉收敛。
4. 按模板与表头指纹保存的可复用字段映射预设。

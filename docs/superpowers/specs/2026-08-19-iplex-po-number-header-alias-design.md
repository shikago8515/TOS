# iPlex 汇总表 PO Number 表头兼容设计

## 背景与根因

iPlex 双表核对会先在前端检查两份工作簿，再根据固定业务表头确定传给后端的列号。当前汇总表关键列只精确匹配 `PO #`；当业务文件把标题更新为 `PO Number` 后，前端无法生成处理请求，因此处理在调用后端前失败。

后端只消费前端提交的列号，不依赖 `PO #` 或 `PO Number` 文本。本次无需修改后端接口、Excel 处理逻辑或输出结构。

## 目标

- 将 `PO Number` 作为 iPlex 汇总表关键列的标准标题。
- 继续兼容历史汇总表标题 `PO #`。
- 两个标题同时存在时，稳定选择 `PO Number`。
- 缺失时向用户明确显示标准标题及兼容标题。

## 不在范围内

- 不增加包含匹配、标点剥离或其他模糊表头识别。
- 不修改目标表的 `BUYER ORDER NO.` 规则。
- 不修改后端 API、结果工作簿结构、路由或页面布局。
- 不调整其他业务模块中的 PO 字段规则。

## 设计

在 `iplexDualTableCompareModel.ts` 的表头选择层支持有序候选标题：先按现有的大小写不敏感、首尾空格忽略规则查找 `PO Number`，找不到时再查找 `PO #`。每个候选标题内部继续沿用现有 `preferredLetter: 'A'` 规则处理重复同名列。

候选标题的顺序代表业务优先级，因此即使 `PO #` 位于 A 列、`PO Number` 位于其他列，只要存在 `PO Number` 就选择标准标题。这样可以避免文件同时保留新旧列时继续读取即将淘汰的旧字段。

页面处理失败说明同步改为 `PO Number（兼容 PO #）`。缺列异常也同时展示标准标题和兼容标题，便于用户直接核对文件。

## 数据流

1. 前端调用工作簿检查接口，取得汇总表表头及列号。
2. 前端按 `PO Number`、`PO #` 的顺序进行精确别名匹配。
3. 匹配成功后，将列号作为 `lookup_key_column` 提交给现有处理接口。
4. 后端按既有列号契约生成核对结果，不感知标题别名。

## 测试与验收

前端模型测试覆盖：

- 只有 `PO Number` 时选择对应列。
- 只有 `PO #` 时保持历史兼容。
- 两者同时存在时优先选择 `PO Number`。
- 两者都不存在时错误信息包含 `PO Number` 和 `PO #`。
- 现有 `Adjustment_per_unit`、`Total Adjustment Amount` 和目标表字段匹配测试继续通过。

页面源码测试或等价断言覆盖失败说明已经使用新标准标题。验证命令为：

```powershell
cd tms-frontend
npm run test -- src/pages/iplex-dual-table-compare
npm run lint
npm run typecheck
```

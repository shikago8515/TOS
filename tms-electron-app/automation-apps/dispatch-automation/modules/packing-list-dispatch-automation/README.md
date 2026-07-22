# Packing List Dispatch Automation

该目录对应前端入口 `packing-list-dispatch-automation`，当前业务含义是 **Goods Dispatch 批量审批**。

## 当前执行流程

1. 读取 Excel 的 `PO NUMBER` 与 `inv number`，按单号分组。
2. 使用可见浏览器登录 Infor Nexus 并进入主页。
3. 点击主页精确菜单 `#navmenu__inprogressgoodsdispatch`，进入 `/en/trade/GoodsDispatchView.jsp`。
4. 按 PO 搜索；没有结果时，该单的 Validate、Approve 状态保持空白并继续下一单。
5. 找到结果后进入详情，不修改业务字段，直接进入 Preview。
6. 依次点击 Validate、Approve，并记录两个按钮是否实际点击。
7. 输出结果 Excel，字段固定为：`单号`、`是否点击validate`、`是否点击approve`。

本流程不要求用户选择本机保存目录，也不保存箱单文件。

## 文件职责

- `index.mjs`：模块入口、运行记录和最终结果归档。
- `request-session.mjs`：可见浏览器登录会话准备。
- `goods-dispatch-workflow.mjs`：Dispatch 搜索、Preview、Validate、Approve 和检查点流程。
- `artifacts.mjs`：生成结果 JSON 与结果 Excel。
- `langgraph-workflow.mjs`：顺序审批流程的图运行元数据。
- `workbook.mjs`：Excel 解析与按单号分组。

## 存储与续跑

- 自动化 ID：`packing-list-dispatch-automation`
- 独立 MinIO 配置键：`packing_list_dispatch_automation`
- 对象前缀：`packing-list-dispatch-automation`
- 每处理一个单号立即写入一次检查点。
- `continue` 跳过已成功处理的单号。
- `retry-failed` 只重试失败单号。
- 结果 Excel、JSON 在最终检查点归档到 MinIO，并关联当前运行记录。

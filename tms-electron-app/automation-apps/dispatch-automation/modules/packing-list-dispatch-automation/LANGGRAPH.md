# Dispatch Automation Graph

当前图采用顺序执行模式 `sequential-approval`。审批动作会改变远端单据状态，因此同一浏览器会话内逐单处理，不启用并发下载任务。

主节点：

`search-preview-validate-approve`

每个单号按以下状态推进：

`pending -> searching -> not-found(success)`

或：

`pending -> searching -> detail -> preview -> validate -> approve -> success`

技术错误或按钮未能完成时进入 `failed`。每个终态都会立即写入专属批次检查点，最终节点生成结果 Excel、JSON 并归档。

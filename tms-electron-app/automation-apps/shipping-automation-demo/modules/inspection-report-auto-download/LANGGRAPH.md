# 验货报告下载执行图

`index.mjs` 负责输入校验、独立下载目录、运行记录和批次存储；`langgraph-workflow.mjs` 将执行交给 `tradebeyond-workflow.mjs` 的并发工作池。

## 当前节点

- `prepare-input`：按当前来源读取手动 PO、Excel PO 或 Report Date，三种输入互斥。
- `request-auth`：通过本机隐藏 Chromium 刷新 TradeBeyond 官方登录会话。
- `process-groups-concurrently`：按页面设置的 1–6 路并发处理 PO。
- 每个 PO 先按 `list request → detail request` 完成纯请求查询。
- 所有查询结束后进入 `hidden-preview-print`，使用一个隐藏 Chromium 页面顺序打印原始 Preview Report，避免官网刷新 Cookie 竞争。
- `checkpoint`：每个 PO 完成后、处理下一个 PO 前立即写入 MySQL/MinIO 批次断点。
- `finalize`：汇总完成、失败、文件路径和隐藏 PDF 浏览器使用情况。

浏览器窗口始终不显示。隐藏 Chromium 先完成官方登录并取得当前用户会话；列表和详情查询继续走 HTTP 请求，最后由同一账号的隐藏 Profile 打开 Preview Report。浏览器或会话中断会保留已完成项目并将批次标记为 `interrupted`。

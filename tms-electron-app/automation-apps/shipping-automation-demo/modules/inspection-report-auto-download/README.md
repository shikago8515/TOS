# 验货报告下载模块

本模块是 Jessica → 浏览器自动化下的独立入口，与箱单下载模块前后端物理隔离。

- 前端入口：`inspection-report-auto-download`
- 前端路由：`/#/web-automation/scenarios/inspection-report-auto-download`
- 执行接口：`POST /api/run-inspection-report-auto-download-file`
- 会话接口：`GET/POST /api/inspection-report-auto-download/session`

## PO 输入

页面支持三种来源：

1. 手动输入多个 PO，支持换行、逗号、空格、中文/英文分号和竖线分隔。
2. 上传 `.xlsx` 或 `.xls`，只提取 `PO`、`PO Number`、`PO#`、`PO号` 等 PO 列。
3. 按 `Report Date` 分页读取并下载指定日期之后的报告。

执行器会为每个 PO 建立下载任务。手动 PO 会随批次源数据写入本模块自己的 MinIO/MySQL 记录，支持中断续跑。

## 请求优先与浏览器登录兜底

正常登录和下载不显示浏览器窗口；账号要求验证码、MFA 或外部 SSO 时，自动打开可见浏览器供用户完成登录，成功后保存共享会话并关闭窗口：

1. 小助手为账号启动本机持久化的 headless Chromium。
2. 浏览器在 TradeBeyond 官方 CAS 页面完成账号密码登录；需要人工验证时切换到可见窗口。
3. 小助手仅在内存中复用官网生成的短期 Bearer；刷新状态留在本机 Chromium Profile。
4. 以固定 6 路并发请求 `/api/inspectReport/view/inspectReportView`。
5. 请求 `/api/inspect_reports/{reportNo}/{version}` 获取报告详情。
6. 按页面设置的并发数启动 1–6 个相互隔离的隐藏 Chromium 上下文，每一路独立打开原始 Preview Report 页面并打印 PDF；单路失败时只重建该路并重试。

该链路不需要 OAuth Basic，不调用 TOS 服务器交换 Token。账号之间使用不可逆哈希隔离 Profile，账号密码、Ticket、Bearer 和浏览器 Profile 都不会写入 MySQL、MinIO、检查点、安装包或前端响应。

## PDF 边界

Preview Report 没有可直接下载的服务器 PDF 接口，因此最终 PDF 由隐藏 Chromium 使用 TradeBeyond 原始页面及打印样式生成，不使用自建模板。

## 独立存储

- 浏览器会话：小助手用户数据目录下按账号隔离的 Chromium Profile
- 下载目录：`YYYY-MM-DD-report`，同日重复依次追加 `-1`、`-2`
- PDF 文件名：`PO.pdf`；同一 PO 多份报告依次追加 `-1`、`-2`

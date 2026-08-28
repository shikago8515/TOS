# TOS Hybrid Backend Development Mode

Hybrid 模式用于本地前端开发时，同时使用服务器共享数据和本机执行能力。

## 启动方式

先确认旧的 `5174` Vite 进程已经停止，再运行：

```powershell
npm run dev:frontend
```

显式 Hybrid 别名也可使用：

```powershell
npm run dev:frontend:hybrid
```

浏览器仍访问：

```text
http://127.0.0.1:5174
```

## 开发模式入口

- `npm run dev:frontend`
  - 默认 Hybrid 模式，等价于 `npm run dev:frontend:hybrid`。
  - 服务器共享数据接口连接服务器后端。
  - 本机执行接口连接本地后端 `http://127.0.0.1:8000`。
- `npm run dev:frontend:server`
  - 本地前端全部连接服务器后端 `https://ai.tomwell.net:56130/tos/desktop-api`。
  - 数据和业务接口都来自服务器。
  - 适合只改前端并查看服务器真实数据。
- `npm run dev:frontend:hybrid`
  - 服务器共享数据接口连接服务器后端。
  - 本机执行接口连接本地后端 `http://127.0.0.1:8000`。
  - 适合本地开发自动化、Excel/PDF 处理等功能，同时读取服务器模板、版本记录和首页看板数据。
- `npm run dev:frontend:local`
  - 本地前端连接本地后端 `http://127.0.0.1:8000`。
  - 数据来自本地后端配置的本地 MySQL。
  - 适合纯本地后端开发和离线调试。

## Hybrid 分流规则

服务器后端：

- `/api/release-updates*`
- `/api/automation/templates*`
- 下载中心执行记录、筛选项、汇总与文件列表：`/api/download-center/*`
- 首页看板读取的处理历史：`/api/process-history/records*`
- 历史结果文件下载：`/api/process-history/files/*`
- OC 主数据与 OC Available 共享数据：`/api/oc-master-data*`、`/api/oc-available*`
- TOS Agent 的 `/api/agent/*` 会话、消息、附件上传、SSE、确认、取消和结果下载接口

本地后端：

- Excel 上传处理接口
- PDF 处理接口
- 浏览器自动化执行接口
- Desktop Utility / PackByScan 等依赖本机环境的接口
- 自动化运行记录创建、完成写入和旧文件链接兼容下载
- 当前处理结果下载：各 Excel 模块旧 `/download/{filename}` 接口

TOS Agent 显式使用服务器 backend target。本地 Vite、Electron 和服务器网页中的 JSON 请求、multipart 附件上传、SSE 事件流、confirmation challenge、确认执行、取消和 artifact 下载必须连接同一个服务器后端，不会把同一会话拆分到本地与服务器后端。本地客户端继续复用服务器 Agent，不安装模型，也不需要设置 `TOS_AGENT_ENABLED`。

Agent 会话、原始附件、工具调用记录和结果文件继续保存在 TOS 服务器。为生成动作，用户输入、附件分析结果、工具观察和必要的对话上下文会由 TOS 服务器发送到服务器配置的模型服务；上线前必须确认该模型服务的数据去向、留存和访问边界符合公司内部要求。服务器 runtime 的 `TOS_AGENT_PROVIDER`、`TOS_AGENT_BASE_URL`、`TOS_AGENT_MODEL` 和 `TOS_AGENT_API_KEY` 私有值不得写入仓库或日志。本地 Agent runtime 只用于 `docs/engineering-entrypoints.md` 说明的受控模型兼容性和 evaluator 专项验证。

Excel 处理结果历史归档：

- 本地后端处理 Excel 后，不直接连接本机 MinIO 保存历史结果。
- 配置 `TOS_PROCESS_HISTORY_ARCHIVE_URL`、`TOS_PROCESS_HISTORY_ARCHIVE_WRITER_ID` 和 `TOS_PROCESS_HISTORY_ARCHIVE_TOKEN` 后，本地后端会把结果文件 POST 到服务器 `/api/process-history/result-files`；无结果文件的受控失败写入同级 `/api/process-history/failures`。两者都由服务器按 writer 绑定的固定租户/账号写 MySQL（结果文件另写 MinIO）。
- 未配置远程归档或服务器暂不可用时，当前处理不失败，只返回 `history_warnings`；顶部“下载结果”仍下载本次本地结果，“下载历史结果”会在没有可归档历史文件时禁用。

## 注意事项

- Hybrid 模式不会让本地后端直连服务器 MySQL。
- 本机定时任务签名密钥首次启动时生成在 `.tos-local/backend/automation-checkpoint-signing.key`，后续重启必须复用；删除该文件会使已保存计划的执行令牌失效。原密钥无法恢复时，重启本地服务生成新密钥，并删除后重新创建已有定时计划。
- 不要把服务器 MySQL 密码、MinIO 密钥或连接串写入仓库。
- 不要把 `TOS_PROCESS_HISTORY_WRITE_TOKEN`、`TOS_PROCESS_HISTORY_ARCHIVE_TOKEN` 或 writer 绑定中的真实 token 写入仓库、日志、命令历史或提交信息；接收端绑定只保存 token SHA-256。
- 模板中心的新增、替换、停用、下载会直接作用服务器数据。
- 首页看板会读取服务器共享记录，并合并浏览器本机缓存中的处理历史。
- 如果本地后端没有启动，共享数据页面仍可读取服务器数据，但本地执行功能会显示后端连接错误。

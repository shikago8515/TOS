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

Vite 对三种模式使用固定代理拓扑：

- `local`：`/identity-api` 代理到 `127.0.0.1:8080`，`/api` 代理到 `127.0.0.1:8000`。
- `hybrid`：本机执行接口 `/api` 继续代理到 `8000`；共享接口使用同源 `/tos/desktop-api` 代理到远程 HTTPS origin；`/identity-api` 重写为远程 `/tos/identity-api`。
- `server`：`/api` 重写为远程 `/tos/desktop-api/api`，Identity 同样走远程同源代理。

远程 origin 只由 Vite 服务端环境变量 `TOS_VITE_REMOTE_ORIGIN` 读取，不注入浏览器。`VITE_REMOTE_BACKEND_URL` / `VITE_BACKEND_URL` 必须保持同源路径 `/tos/desktop-api`，Hybrid 的 `VITE_LOCAL_BACKEND_URL` 必须保持 `http://127.0.0.1:8000`；ignored `.env.hybrid.local` 中存在 HTTP、外站或错误路径覆盖时 Vite 会拒绝启动，并且不会自动修改该私有文件。代理会把远程 Cookie domain 改为当前开发域、path 改为 `/`。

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
- 本机默认 `TOS_PROCESS_HISTORY_ARCHIVE_MODE=disabled`。配置完整 HTTPS writer 三元组并显式设为 `remote` 后，业务接口只把结果或脱敏失败信息写入持久 Outbox 并立即返回；Worker 后台调用服务器 `/result-files` 或 `/failures`，不会让跨站网络、MinIO 或 MySQL 延迟占住本次处理请求。
- 未配置、配置错误或服务器暂不可用时，当前处理不失败；响应返回 `archive_status` / `history_warnings`，旧模块下载接口继续提供本次结果。状态可通过 `/api/process-history/archive-jobs/{request_id}` 和 `/api/process-history/archive-readiness` 查询。
- 历史结果页以服务器列表作为权威分页。本机尚未完成归档的结果显示在独立“待归档结果”区域；远端不可用时才进入明确的本机缓存回退模式，不再把 localStorage 记录混入服务器分页。

## 注意事项

- Hybrid 模式不会让本地后端直连服务器 MySQL。
- 本机定时任务签名密钥首次启动时生成在 `.tos-local/backend/automation-checkpoint-signing.key`，后续重启必须复用；删除该文件会使已保存计划的执行令牌失效。原密钥无法恢复时，重启本地服务生成新密钥，并删除后重新创建已有定时计划。
- 不要把服务器 MySQL 密码、MinIO 密钥或连接串写入仓库。
- 不要把 `TOS_PROCESS_HISTORY_WRITE_TOKEN`、`TOS_PROCESS_HISTORY_ARCHIVE_TOKEN` 或 writer 绑定中的真实 token 写入仓库、日志、命令历史或提交信息；接收端绑定只保存 token SHA-256。
- 模板中心的新增、替换、停用、下载会直接作用服务器数据。
- 首页看板和历史结果页读取服务器共享记录；本机待归档缓存仅作为独立提示或远端故障回退，不参与服务器分页总数。
- 如果本地后端没有启动，共享数据页面仍可读取服务器数据，但本地执行功能会显示后端连接错误。

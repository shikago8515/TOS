# TOS Agent 统一使用服务器后端设计

## 1. 背景与问题

TOS Agent 前端当前把 JSON、附件上传、SSE、确认、取消和结果下载全部显式绑定到
`local` backend target。Hybrid 本地开发因此固定访问 `http://127.0.0.1:8000/api/agent/*`，
本地后端又要求通过 `TOS_AGENT_ENABLED=true` 显式启用，并依赖可访问的 Ollama 兼容模型服务。

当前电脑未安装 Ollama，`127.0.0.1:11434` 不可连接，用户也明确不允许安装 Ollama 或
下载本地模型。因此，即使只打开 feature flag，也无法让本地 TOS Agent 完整工作。与此同时，
服务器 `/tos/desktop-api/api/agent/*` 已启用，历史会话接口返回 `HTTP 200`，并允许来自
`http://127.0.0.1:5174` 的跨域 JSON 和 POST 请求。

本设计让本地 Vite、Electron 客户端和服务器网页统一使用服务器 Agent 后端，从根源上移除
本地 Agent 对本地 Ollama 的运行依赖，同时保证一次会话的全部请求不会被拆分到不同后端。

## 2. 已确认决策

- 采用“前端直接使用服务器 Agent 后端”方案。
- 用户接受 Agent 对话、Excel/PDF 附件、会话历史和结果文件由服务器处理并保存。
- 不安装 Ollama，不下载本地模型，不修改本机系统环境。
- 不实现本地与服务器的运行时切换开关。
- 不通过本地后端代理服务器 Agent。
- 不修改 Agent 后端状态机、人工确认门禁、工具白名单或文件安全校验。
- 服务器不可用时明确失败，不自动回退本地后端。

## 3. 方案比较

### 3.1 直接使用服务器 backend target（采用）

所有 Agent 请求统一使用 `remote`。实现范围小，能够复用现有 backend client、服务器 CORS、
SSE 和下载能力，不再要求本地启动 Agent runtime。

### 3.2 增加本地/服务器配置开关（不采用）

该方案允许开发者切换模型位置，但会增加构建配置和排障分支，并可能再次造成 JSON、SSE 或
下载请求使用不同 target。当前没有继续支持本地模型的用户需求。

### 3.3 本地后端代理服务器（不采用）

该方案需要代理 multipart、SSE、确认和文件下载，增加一层故障点和数据转发，不提供额外业务价值。

## 4. 架构与数据流

在 `tms-frontend/src/pages/tos-agent/` 内建立唯一的 Agent backend target，固定为 `remote`。
以下调用必须共同复用该 target：

- 创建、列出和恢复 Thread；
- 提交消息及 multipart 附件；
- 建立和恢复 SSE 事件流；
- 领取 confirmation challenge 并确认执行；
- 取消 Run；
- 构建 Artifact 下载地址。

运行时解析规则：

- Hybrid 本地开发使用 `VITE_REMOTE_BACKEND_URL`；
- Electron 使用现有远程 backend URL；
- 服务器网页使用同源 `/tos/desktop-api`；
- 所有 `/api/agent/*` 请求始终落到同一个服务器后端和同一份会话存储。

`requireRuntimeVersion` 保持现有调用方式。共享 backend client 已对服务器地址跳过本地前后端版本
一致性检查，因此不会把服务器发布版本差异误报成本地后端未重启。

## 5. 界面与错误处理

- 初始连接文案由“正在连接本地 Agent”改为“正在连接 TOS Agent”。
- 初始化失败文案由“本地 Agent 暂不可用”改为“服务器 Agent 暂不可用”。
- 继续复用现有固定公开错误白名单，未知服务器异常统一转换为安全兜底文案。
- 不向前端显示服务器内部模型地址、模型配置、文件系统路径、凭据或 traceback。
- 服务器连接失败时不回退本地后端，避免本地创建 Thread 后又从服务器读取 SSE 或结果。

## 6. 隐私与安全边界

- Agent 对话、附件、会话状态、工具调用记录和结果文件将发送到服务器。
- 本地浏览器仅继续保存最后一次 Thread ID，不新增敏感本地持久化。
- 现有附件扩展名、数量、大小、basename、目录边界及 Artifact 下载校验保持不变。
- 现有冻结计划、一次性 confirmation challenge 和人工确认门禁保持不变。
- 模型仍只能选择封闭 Tool Registry 中的工具，不能绕过后端执行约束。
- 服务器地址继续由现有公开 Vite/Electron 配置提供，不新增密钥或私有地址到源码。

## 7. 代码与文档影响面

预计修改：

- `tms-frontend/src/pages/tos-agent/tosAgentApi.ts`
- `tms-frontend/src/pages/tos-agent/tosAgentApi.test.ts`
- `tms-frontend/src/pages/tos-agent/tosAgentEventStream.ts`
- `tms-frontend/src/pages/tos-agent/tosAgentEventStream.test.ts`
- `tms-frontend/src/pages/tos-agent/TosAgentPage.vue`
- `tms-frontend/src/pages/tos-agent/tosAgentPage.component.test.ts`
- Agent backend target 的单一来源文件或等价的现有模块内公共常量
- `AGENTS.md`
- `README.md`
- `docs/development-hybrid-backend.md`
- `docs/engineering-entrypoints.md`
- `tms-frontend/README.md`
- `tms-backend/README.md`

后端代码、数据库 schema、服务器部署配置和产品版本文件不在改动范围内。

## 8. 测试与验收

### 8.1 测试驱动实现

先修改前端测试，断言以下行为使用 `remote`，并观察测试因现有 `local` 实现而失败：

- JSON Thread API；
- multipart 消息和附件上传；
- confirmation challenge 与确认；
- Run 取消；
- SSE URL；
- Artifact 下载 URL；
- 页面不再包含“本地 Agent”连接状态文案。

随后实施最小代码改动并让测试转绿。

### 8.2 自动化验证

至少运行：

```powershell
cd tms-frontend
npm run test -- src/pages/tos-agent src/shared/api/backendClient.test.ts
npm run lint
npm run typecheck
```

再运行仓库根目录 `npm run check:changed:dry-run`，确认建议检查集与实际影响面一致，并执行尚未覆盖的建议检查。

### 8.3 浏览器验收

在本地 Hybrid 前端打开 `http://127.0.0.1:5174/#/agent`，验证：

1. 页面不再出现“本地 Agent 暂不可用”；
2. 能加载服务器已有历史会话；
3. 新建 Thread 和发送纯文本消息成功；
4. SSE 能收到该 Run 的状态变化；
5. 页面刷新后仍能恢复同一个服务器 Thread；
6. 不执行需要业务副作用的确认操作，不上传真实业务附件作为本次基础冒烟材料。

## 9. 验收标准

- 本地 Vite 和 Electron 使用 TOS Agent 时不依赖本地 Ollama 或本地 Agent feature flag。
- Agent 的 JSON、multipart、SSE、确认、取消和下载请求全部统一使用服务器 backend target。
- 服务器网页中的 Agent 行为保持同源兼容。
- 页面连接状态准确描述服务器 Agent，不再出现本地模型误导文案。
- 服务器不可用时安全失败且不回退本地后端。
- Agent 专项测试、lint、typecheck 和实际浏览器历史会话加载验证通过。
- 文档不再把 Hybrid Agent 描述为必须使用本地后端。

## 10. 明确不做

- 不安装或打包 Ollama。
- 不下载 `qwen3.5:9b` 或其他本地模型。
- 不自动修改用户环境变量或本机私有配置。
- 不改变 Agent 默认 feature flag 的安全值。
- 不新增模型供应商或 OpenAI-compatible gateway。
- 不修改服务器 Agent 业务能力、工具集合或确认机制。
- 不执行真实 Jessca 业务写入或服务器部署。

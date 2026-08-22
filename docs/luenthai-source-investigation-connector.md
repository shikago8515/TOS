# LuenThai 源码诊断连接器

> **当前范围**：连接器只自动领取 TOS 业务运行中的技术故障和原因不明确的部分完成，不自动领取通用系统异常。它现在支持租约内只读下载运行关联的上传文件和结果文件。完整协议、状态机和验收标准见 [business-failure-analysis-agent-technical-design.md](./business-failure-analysis-agent-technical-design.md)。

## 目标

Run Observer 先在服务器端基于运行事件、本机小助手证据和系统异常完成第一阶段分析；
LuenThai Agent 再在开发者电脑上读取允许的源码，完成第二阶段只读分析。两者通过稳定
HTTP 合同连接，任一侧均不导入另一侧的代码。

```text
TOS / 其他系统
  -> Run Observer 云端分析
  -> 源码调查任务（不含本机路径和源码正文）
  -> LuenThai Agent 出站长轮询
  -> 本机 allowlist 源码只读工具
  -> 二次分析、相对源码引用、待批准修复方案
  -> Run Observer 调查历史
```

## 边界

- Run Observer 位于本仓库 `run-observer/`，仍是可单独部署、可选启用的外挂服务。
- LuenThai 端实现在 LuenThai Agent 自身，禁止写入其内部的 `TOS/` 副本。
- 云端任务只能携带 `workspaceAlias`、模块、环境、故障指纹、运行或异常引用、脱敏后的
  云端分析；不得携带 `localPath`、任意命令、SQL、URL 或文件读取参数。
- 失败事实使用严格白名单 `failureEvidence`：`errorType`、脱敏后的 `message`、
  `normalizedStackSymbols`、`failedStep`、`fingerprint`、`correlationId`、`occurredAt`。
  不发送原始 stack、完整日志、源码正文、绝对路径或对象存储 locator。
- 本机连接配置把逻辑模块映射到 allowlist 工作区根目录。绝对路径永不注册到服务器。
- 本机结果默认只回传摘要、置信度以及
  `repoAlias + relativePath + startLine + endLine + symbol + contentHash`；不回传源码正文。
- Agent 工具集只有 `source.search`、`source.read`、`source.symbols`。没有 shell、网络、写文件、
  patch、Git 或进程工具。
- 任何修复建议只能成为 `approvalRequired=true` 的 proposal。源码修改必须另建任务，并再次
  获得用户明确授权。

## 会话隔离

本机持久会话使用以下复合键，不以普通聊天会话或自由记忆代替：

```text
connectionId / scopeKind / scopeId / sourceSystem / environment /
moduleId / fingerprint / occurrence-or-run
```

默认按模块分组，日期作为顶部筛选。这样同一模块的重复错误可以连续追踪，又能快速查看某天
00:00-24:00 的完整运行与诊断记录。

## 通用连接配置

一台 LuenThai Agent 可以保存多套独立连接：

```yaml
connections:
  - id: dongguan-production
    enabled: true
    baseUrl: https://tos.example.com/tos/desktop-api/api/run-observer
    sourceAgentCredentialRef: os-vault://dongguan-production
    environment: server
    agentId: luenthai-dongguan-001
    sourceSystem: tos
    scopeKind: tenant
    scopeId: tenant-server-issued-id
    pollSeconds: 20
    allowSourceToLocalModel: false
    workspaces:
      - alias: tos-main
        localPath: D:\projects\TOS
        modules: [shipping, cloud-drive, identity]
```

凭据必须保存在操作系统凭据库或仅本机账户可读的私有配置中，前端只显示 `hasCredential` 和
掩码提示。生产连接只允许 HTTPS；本机开发可显式允许 `http://127.0.0.1`。

桌面端必须连接 TOS 公网薄代理，不能直连仅供容器内使用的 Observer 地址。生产环境中的
`RUN_OBSERVER_SOURCE_AGENT_TOKEN` 是仅存在于 TOS/Observer 服务端的 HMAC 根密钥，不得复制到
LuenThai Agent。客户端只保存由服务端签发的 `lsa1` 限权凭据；TOS 薄代理必须原样转发该凭据，
Observer 再校验签名及 allowlist。浏览器不得选择或覆盖 `tenant/scope`，真实范围以签名声明为准。

签名声明固定包含：

```text
agentId + sourceSystem + environment + scopeKind + scopeId +
repoAlias/modules allowlist + issuedAt + expiresAt
```

注册请求可以从 allowlist 中减少工作区或模块，但不能新增 Agent、来源、环境、范围、工作区或模块。
轮询、心跳和完成请求中的 `agentId` 也必须与签名一致。凭据最长有效期为 90 天，推荐 30 天轮换。
可在 Observer 运行环境中使用以下命令签发到一个新文件；命令不会把根密钥或凭据打印到终端，
并且拒绝覆盖已有文件：

```powershell
python -m app.source_investigation.credential_cli `
  --agent-id luenthai-dongguan-001 `
  --source-system tos `
  --environment server `
  --scope-kind tenant `
  --scope-id <server-side-tenant-id> `
  --workspace tos-main=shipping,identity `
  --ttl-seconds 2592000 `
  --output .\luenthai-dongguan.credential
```

本地开发与自动化测试仍可直接使用第三枚共享 token，但仅当 Observer 的环境是
`local/test/testing/dev/development`。`server/production/staging` 等环境一律拒绝根 token 作为客户端
Bearer；生产根密钥还必须至少 32 字节。

推荐配置矩阵：

| 项目 | 标准服务器 | 本机开发 |
|---|---|---|
| LuenThai `baseUrl` | `https://<public-host>/tos/desktop-api/api/run-observer` | `http://127.0.0.1:8000/api/run-observer` |
| Observer 地址 | 仅容器内 `http://tos-run-observer:8090` | Backend 内部 `http://127.0.0.1:8090` |
| 客户端凭据 | `lsa1` 签名限权凭据 | `lsa1` 或第三枚本地共享 token |
| 服务端第三枚 token | HMAC 根密钥，仅服务器保存，至少 32 字节 | 本机启动器生成，三 token 仍相互独立 |
| `sourceSystem` | 与 `RUN_OBSERVER_INGEST_SOURCE_SYSTEM` 精确一致，通常 `tos` | 通常 `tos` |
| `environment` | 与事件实际写入值精确一致，标准 overlay 当前为 `server` | `local` |
| `scopeId` | 由可信服务端身份/数据库取得，不接受浏览器自由填写 | 测试范围可显式配置 |
| 模块 | 精确列出实际 `run.moduleId` / `incident.component` | 同生产；禁止 `*` |

`tos-backend` 与 Observer 必须同时读取同一份 `RUN_OBSERVER_ENVIRONMENT`，且 Backend 的
`RUN_OBSERVER_SOURCE_SYSTEM` 必须等于 Observer 的
`RUN_OBSERVER_INGEST_SOURCE_SYSTEM`。标准 overlay 会同时注入这两项；本机示例统一使用
`local + tos`。环境标识不一致时 Agent 精确 binding 不会领取任务，不能用 `*` 绕过。

`allowSourceToLocalModel` 默认关闭。开启后也只有回环地址上的本机模型可以接收源码工具结果；
远程模型始终只接收云端已脱敏分析，不接收源码正文。云端任务不能覆盖此本机安全边界。

## 并发与恢复

- 云端任务状态：`queued -> leased -> running -> completed|failed|canceled|expired`。
- poll 获得短租约；处理期间心跳续租，租约过期后可重新派发。
- `jobId`、完成请求和事件均幂等；同一任务最多一个有效租约。
- 服务端按 scope 公平调度，本机按连接和工作区限制并发，避免单个租户占满队列。
- 本机离线不影响 TOS 主业务；任务保留在云端，恢复后继续拉取。
- 面板显示注册、排队、租约、只读检索、文件读取、模型分析、结果上传的完整事件过程。
- Projector 持续消费进程内分析事件，并每 30 秒反查最近已持久化的 run/incident 分析；
  `analysisId` 派生的幂等键使重复反查不重复建 Job，进程重启或 EventHub 队列溢出后也可补投。
- 管理端还可按可信 canonical run key 或签名 Incident ID 手工同步最新分析；TOS Backend
  必须先读取资源并派生 scope，浏览器不能提交或覆盖 `scope/source/environment/module`。
- 管理页面订阅 `source-investigation.updated/step/progress/completed` SSE，并对连续事件做
  450 ms 合并刷新；断线时沿用可见页面轮询。

## 长期知识

普通对话记录不直接成为长期记忆。只有脱敏的故障知识候选经过管理员审核和一次成功验证后，
才可进入 active 知识库供后续 Agent 只读检索；未审核、未验证、过期或验证失败的知识不参与
回答。知识范围始终包含 `scopeKind + scopeId`，不能跨租户自动合并。

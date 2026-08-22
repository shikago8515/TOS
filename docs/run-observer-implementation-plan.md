# TOS Run Observer 实现方案

> 本文是广义 Run Observer 基础实施方案。业务故障只读分析的最新执行计划和已完成状态见 [business-failure-analysis-implementation-plan.md](./business-failure-analysis-implementation-plan.md)，完整技术设计见 [business-failure-analysis-agent-technical-design.md](./business-failure-analysis-agent-technical-design.md)。

## 1. 目标与边界

Run Observer 是挂载在 TOS 上的独立运行观察服务，代码固定放在仓库顶层 `run-observer/`。它不依赖 Hermes 源码，也不进入任一自动化业务模块。Hermes 仅作为可替换的 Agent Provider 设计参考。

第一版交付以下闭环：

1. 统一接收 TOS 和其他系统的运行事件，并以 append-only 方式保存。
2. 管理员端实时查看运行中、成功、部分成功、失败和中断任务。
3. 失败或部分成功时自动运行规则分析；可选调用只读 Agent Provider。
4. 本机小助手按 `runId + attemptId` 采集上一次失败链路，主动上传脱敏诊断证据包。
5. 按北京时间 `[00:00, 次日 00:00)` 汇总整日运行情况。
6. 结果文件继续由 TOS Download Center / MinIO 管理；Observer 只保存不透明 `artifactRef`。
7. 捕获 TOS 浏览器、后端和 Electron 的系统异常，按指纹聚合并触发 Agent 分析。
8. 管理员可持续问答，并查看每次 Agent 分析的尝试、取证工具、重试与降级时间线。

明确不做：远程任意读取用户磁盘、保存 Cookie/Token/密码、复制业务结果文件、让 Agent 自动改代码或执行服务器命令、强制每个自动化模块逐一接入。

## 2. 物理结构

```text
TOS/
├─ run-observer/                 # 独立 FastAPI 服务、SDK、迁移、测试
├─ tms-backend/
│  └─ api/run_observer_api.py   # TOS 身份鉴权后的薄代理
├─ tms-electron-app/
│  └─ run-observer-helper/      # registry/collector/outbox/transport/poller 模块
├─ tms-frontend/src/admin/
│  └─ pages/run-monitor/        # 管理员监控面板
└─ deploy/
   └─ run-observer.compose.yml  # 可选 Docker 服务片段
```

Observer 与 TOS 后端只通过 HTTP 合同通信。其他系统只要配置端点和服务令牌，就可直接使用 Python/Node SDK 接入。

## 3. 事件状态机

允许事件：

- `run.started`、`run.resumed`
- `run.step.started`、`run.step.finished`
- `run.progress`、`run.heartbeat`、`run.log`
- `run.artifact`
- `run.succeeded`、`run.partial`、`run.failed`、`run.interrupted`、`run.canceled`

同一运行的唯一范围是 `sourceSystem + environment + runId`。事件使用 `eventId` 幂等；同一 `eventId` 和相同内容重复提交返回成功，同一 `eventId` 不同内容返回 409。`sequence` 只允许快照向前推进；终态不可被旧事件回退，只有更高序列的 `run.resumed` 可以开始新 attempt。结果文件事件允许在终态后迟到。

## 4. 本机失败链路

服务端不能主动遍历用户电脑。本机小助手在任务进入 `failed` 或 `partial` 后执行：

1. 仅从小助手自己的 allowlist 目录读取日志：`userData/logs` 和对应自动化 app 的运行目录。
2. 仅保留包含精确 `runId`/`attemptId` 的日志行，以及该次运行的结构化步骤。
3. 限制最多 300 行、单行 4 KiB、总包 256 KiB；超限明确标记 `truncated`。
4. 对 `password/token/secret/cookie/authorization/session/apiKey` 等键和值脱敏。
5. 文件只上传名称、大小、SHA-256 和业务 `fileId`；不上传任意本地文件内容。
6. 通过当前登录会话提交到 TOS 薄代理，再由代理使用内部令牌转发给 Observer。
7. 采集或上传失败只写本地 outbox，不改变原任务状态，不阻断用户操作。

Agent 主动取证不使用固定“前后 100 行”上限。Observer 只下发逻辑条件
（`runId/attemptId/stepId/component/timeRange/query`），小助手在本机允许目录中检索，
再用 `cursor + direction + maxLines + maxBytes` 分页回传。单片默认不超过 2 MiB、
最高 5000 行；一次调查默认累计预算 64 MiB，均可部署配置。Agent 可根据证据充分度
连续扩展窗口，响应必须返回 `nextCursor/previousCursor/hasMore`，避免重复读取。
绝对路径、任意 SQL 和任意 URL 都不能进入远程请求。完整原始日志仍留在用户电脑，
管理员可根据证据引用继续展开，而不是一次把整份日志无差别塞进模型上下文。

管理员端详情按时间顺序呈现：步骤 -> 关键日志 -> 错误指纹 -> 规则/Agent 分析 -> 修复建议。诊断包保留期默认 30 天，并可按部署配置缩短。

## 5. 数据模型

Observer 使用独立数据库/表前缀，不建立指向 TOS 业务表的外键：

- `run_observer_events`：不可变事件及正文哈希。
- `run_observer_runs`：运行快照、最后心跳和当前步骤。
- `run_observer_diagnostic_bundles`：本机小助手脱敏证据包。
- `run_observer_analyses`：规则/Agent 分析与证据引用。
- `run_observer_daily_summaries`：北京时间日报。

管理员全局范围在 Observer 内统一定义为“不追加 tenant 条件”；租户管理员才按 `tenantId` 过滤，避免列表与详情范围不一致。

## 6. 安全合同

- 写入端使用独立 Bearer 服务令牌；令牌绑定的 source 由服务端配置，不信任请求体伪造身份。
- 管理读取只允许来自 TOS 后端的内部令牌，浏览器不持有 Observer 密钥。
- TOS 管理代理继续执行 `iam.user.manage` 权限校验。
- Observer 响应永不返回 MinIO bucket、objectKey、内部密钥或签名 URL。
- Agent 仅获得经 capability 授权的只读工具。每次调用绑定可信的租户、用户、实例和运行/异常范围；
  模型参数不能覆盖该范围，工具值不进入审计日志。
- 本机取证通过 Broker 下发逻辑条件，小助手自己映射 allowlist 日志；不存在任意路径、SQL、URL、
  Shell、写文件或执行命令工具。单页最多 5000 行/2 MiB，一次调查默认 64 MiB。
- Agent 上下文按证据预算压缩而不是固定 100 行；远程模型单次默认最多接收 8 MiB 的筛选证据，
  超出时明确保留稳定上下文头和最新证据尾。Agent 不可用时规则分析照常返回。

## 7. 实施顺序与验收

### Phase A（本次）

- 独立服务、MySQL 迁移、内存测试仓库、事件 API、SSE、规则分析、诊断包、日报。
- Python/Node 的 fail-open SDK 和本地 outbox。
- TOS 管理代理与管理员页面。
- Electron 受限采集器，并在统一完成入口对 `failed/partial` 自动调用。
- Docker 可选服务片段、环境变量样例和测试。

### Phase B（后续按需）

- 现有 TOS MySQL 只读投影，用于回填 Observer 上线前的历史运行。
- 可选 Hermes/OpenAI-compatible Agent Provider。
- 告警通知、长期趋势与跨版本相似故障检索。

验收条件：正常任务不触发诊断；失败/部分成功在 15 秒内进入面板；同一事件重复提交不重复；Observer 宕机不影响业务；诊断包看不到敏感值；日报严格遵守北京时间日界；Docker 服务可以单独启停和移除。

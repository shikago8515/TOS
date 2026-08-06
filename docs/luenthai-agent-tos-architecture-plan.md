# LuenThai Agent / TOS 架构整理与高并发规划

> 历史参考：本文是架构整理与高并发规划草案，不作为当前部署、发布或模块入口规则来源。当前部署与工程入口以 `docs/tos-ai-workflow.md`、`docs/server-deployment-runbook.md` 和 `docs/engineering-entrypoints.md` 为准。

> 状态：规划稿
> 范围：TOS 业务模块、Agent 工具接入、本地浏览器自动化、服务器队列、n8n/邮箱/企业微信等外部编排入口。

## 0. 当前已落地内容

- 已清理旧打包产物、helper payload、临时目录、缓存目录和开发备份目录。
- 已新增 TOS 后端队列基础设施：
  - `utils/task_queue.py`
  - `api/task_queue_api.py`
  - `/api/tasks/queue/*`
- 已支持 `memory | redis | rabbitmq` 三种队列模式。
- 默认仍是 `memory`，不依赖外部服务，不影响现有主链路。
- 已新增 TOS 队列服务 Docker Compose：
  - `TOS/deploy/docker-compose.queue.yml`
- 已补充 Redis/RabbitMQ/queue 配置项和环境变量覆盖。
- 已增加 memory 队列 API 单元测试。

## 1. 先确认一个关键原则

每台电脑不应该固定限制 1-2 个并发。

TOS 当前设计目标是让用户可以同时跑多个浏览器任务，所以本地执行端应该支持高并发浏览器运行。正确做法不是简单限流到 1-2，而是做“可配置的高并发 + 隔离 + 队列 + 资源保护”：

- 每个任务使用独立的 `userDataDir`、下载目录、运行目录、日志目录。
- 每个浏览器实例/上下文隔离 cookie、登录态、临时文件，避免互相抢会话。
- 按机器性能配置 `maxBrowserWorkers`，例如 4、8、12、16，而不是写死。
- 按账号、站点、模块做细粒度限制，例如同一个 TOS 账号最多 1 个会话，但不同账号/不同任务可以并行。
- 失败任务可以重试，卡死任务可以超时回收浏览器实例。
- 所有任务进入统一队列，避免 20 个任务一次性把机器打爆。

结论：本地电脑是高并发执行节点，不是只能跑 1-2 个任务的轻客户端。

## 2. 当前项目现状

当前仓库已经把 TOS 放在独立目录下：

```text
hermes-agent/
  TOS/
    tms-backend/        # TOS FastAPI 后端
    tms-frontend/       # TOS 前端
    tms-electron-app/   # TOS 桌面端和浏览器自动化模块
    docs/               # TOS 文档，建议后续都放这里
```

Agent 侧的 TOS 工具目前仍在 Hermes 根目录的 `tools/tos_*.py`，这是因为 Hermes 的工具注册机制从根目录 `tools/` 自动发现工具。这个结构可以保留，但需要继续做到：

- TOS 业务逻辑放在 `TOS/`。
- Agent 只保留薄适配层，负责语义识别、参数校验、调用 TOS API 或本地执行器。
- 不要把所有 TOS 逻辑继续塞回一个几千行文件。

## 3. 已清理/可清理内容

这次已经清理了一批可重新生成的构建产物和安装包产物，主要包括：

- `apps/desktop/release*` 下的旧安装包目录。
- `apps/desktop/build/prebuilt-runtime`。
- `apps/desktop/build/tos-*` 打包 payload。
- `TOS/.codex-tmp`。
- `TOS/tms-electron-app/backend-runtime`。
- `TOS/tms-electron-app/dist-frontend`。
- `TOS/tms-electron-app/dist-automation-modules`。
- 临时校验目录和临时运行目录。

复核后当前主要剩余体积大致是：

- `TOS/`：约 1.3 GB。
- `TOS/tms-electron-app/`：约 600 MB。
- `apps/desktop/build/`：约 14 MB。
- `apps/desktop/release-luenthai-agent-offline-icon/`：目录还在，但内容约 0 MB，可能被 Typora 或资源管理器短暂占用。

后续仍可清理，但需要分级处理：

| 类型 | 是否建议删 | 说明 |
|---|---:|---|
| `dist-*`、`release-*`、`backend-runtime`、helper payload | 可以 | 打包产物，可重新生成 |
| `apps/desktop/build/tos-*` | 可以 | 桌面端打包 payload，可重新生成 |
| `TOS/.codex-tmp`、`.tmp-*` | 可以 | 临时目录 |
| `node_modules` | 暂不建议 | 删除后需要重新安装依赖 |
| `.venv` | 暂不建议 | 删除后 Python 后端需要重新安装依赖 |
| `automation-apps` | 不删 | 这是浏览器自动化源码/模块 |
| `.git` | 不直接删 | 仓库历史大，需单独做 git gc/LFS/历史清理方案 |

## 4. TOS 是否应该完全单独一个文件夹

可以，而且当前已经具备雏形。

短期不建议大搬家，因为现在仍在开发阶段，已有 Electron 打包、Agent 工具注册、后端服务启动路径都依赖现有目录。更稳的方式是分阶段整理：

### 阶段 A：保持现有结构，先稳定边界

```text
hermes-agent/
  TOS/
    tms-backend/
    tms-frontend/
    tms-electron-app/
    docs/
    deploy/
  tools/
    tos_automation_tool.py      # 只做注册
    tos_runtime.py              # 共享运行时
    tos_task_planner.py         # 自然语言任务规划
    tos_parallel_dispatch.py    # 并发派发
    tos_*_modules.py            # 按模块拆分
```

目标：

- `TOS/` 内放业务系统代码。
- `tools/tos_*.py` 只做 Agent 适配。
- 新增部署文件放 `TOS/deploy/`。
- 新增架构文档放 `TOS/docs/`。

### 阶段 B：把自动化模块进一步标准化

建议目标结构：

```text
TOS/tms-electron-app/automation-apps/
  shipping-automation-demo/
    modules/
      packing-list-auto-download/
      po-auto-download/
      ticket-owner-statistics/
  shared/
    browser-pool/
    download-manager/
    account-pool/
    task-checkpoint/
```

目标：

- 所有浏览器任务共用浏览器池、下载目录管理、账号池、断点续跑、截图日志。
- 每个模块只写自己的业务步骤。

### 阶段 C：未来可拆成独立 TOS 仓库

等主链路稳定后，可以把 `TOS/` 单独拆成一个仓库或子模块：

```text
luenthai-tos/
  services/backend/
  apps/frontend/
  apps/desktop/
  automations/browser/
  deploy/
  docs/
```

但现在不建议立即做，因为路径迁移会影响打包、桌面端启动、Agent 工具调用和发布流程。

## 5. 推荐整体架构

```mermaid
flowchart LR
  U["业务用户 / Agent 页面 / 邮箱 / 企业微信"] --> A["LuenThai Agent 语义入口"]
  A --> P["任务规划与预检查"]
  P -->|"缺少文件/参数"| Q["向用户追问"]
  P -->|"信息完整"| API["TOS API / 任务队列"]

  API --> MQ["RabbitMQ 任务队列"]
  API --> R["Redis 状态/锁/进度"]

  MQ --> W1["本地电脑 Worker A"]
  MQ --> W2["本地电脑 Worker B"]
  W1 --> B1["多浏览器实例池"]
  W2 --> B2["多浏览器实例池"]

  B1 --> TOSWEB["TOS / 外部业务网站"]
  B2 --> TOSWEB

  W1 --> S["MinIO 文件结果"]
  W2 --> S
  R --> A
  S --> A

  API --> N["n8n 编排"]
  N --> M["邮件 / 企业微信 / 审批 / 告警"]
```

## 6. Redis 和 RabbitMQ 应该怎么用

### Redis 适合做什么

Redis 适合做轻状态、锁、进度和短期缓存：

- 任务运行状态：等待中、运行中、成功、失败、重试中。
- 浏览器 worker 心跳。
- 分布式锁：同一个账号、同一批文件、同一业务单据避免重复跑。
- 进度推送：当前处理到第几行、第几个 PO。
- 幂等标记：同一个 Excel/任务是否已经跑过。

Redis 不应该作为主要长期业务记录，长期记录仍然放 MySQL/MinIO。

### RabbitMQ 适合做什么

RabbitMQ 适合做真正的任务队列：

- Agent 一次识别出 20 个任务后，逐个投递到队列。
- 多台电脑上的本地 Worker 从队列领取任务。
- Worker 挂了，任务可以重新入队或重试。
- 不同模块可以使用不同队列，例如：
  - `tos.browser.packing-list`
  - `tos.browser.po-download`
  - `tos.excel.backend`
  - `tos.notify`

RabbitMQ 负责“任务排队和分发”，Redis 负责“状态、锁和进度”。

## 7. Redis/RabbitMQ 接入顺序

不建议一上来就把所有任务强行改成异步队列。建议按下面顺序：

1. 增加配置，不影响现有功能：
   - `queue.mode`: `memory | redis | rabbitmq`
   - `redis.host/port/db`
   - `rabbitmq.url/queue/exchange/routing_key`

2. 增加后端队列 API：
   - `POST /api/tasks/queue/submit`
   - `POST /api/tasks/queue/claim`
   - `GET /api/tasks/queue/jobs/{taskId}`
   - `POST /api/tasks/queue/jobs/{taskId}/complete`
   - `POST /api/tasks/queue/jobs/{taskId}/fail`
   - `GET /api/tasks/queue/stats`
   - `GET /api/tasks/queue/health`

3. 保持默认 `memory` 模式：
   - 本地开发不需要 Redis/RabbitMQ 也能跑。
   - 服务器部署时再切到 Redis/RabbitMQ。

4. 先接一个低风险模块试点：
   - 例如通知任务、n8n webhook 推送、简单 Excel 后端任务。

5. 再接浏览器自动化任务：
   - Packing List 下载。
   - PO 下载。
   - Ticket Owner Statistics。
   - Shipping 自动化。

6. 最后让 Agent 的自然语言规划器把多个任务投递到队列。

## 8. 高并发浏览器执行设计

本地 Worker 应该支持下面这些能力：

### 8.1 任务级隔离

每个任务独立：

```text
runtime/
  tasks/
    task-20260705-001/
      user-data-dir/
      downloads/
      screenshots/
      logs/
      checkpoints/
```

避免多个浏览器抢同一个下载目录、cookie、缓存文件。

### 8.2 浏览器池

建议配置：

```yaml
browserWorkers:
  maxBrowserWorkers: 8
  maxWorkersPerModule:
    packingListAutoDownload: 4
    poAutoDownload: 4
    ticketOwnerStatistics: 2
  maxWorkersPerAccount: 1
  launchSpacingMs: 1500
  taskTimeoutMinutes: 45
```

解释：

- 总并发可以高，比如 8 或 16。
- 同一个账号仍建议限制，避免网站会话互踢。
- 不同账号、不同模块可以并行。
- 浏览器启动要错峰，避免瞬间拉爆 CPU/内存。

### 8.3 多账号池

如果 TOS 或外部网站允许多个账号，建议做账号池：

```yaml
accounts:
  tos:
    - username: account_a
      maxConcurrent: 1
    - username: account_b
      maxConcurrent: 1
```

这样“机器高并发”和“账号不抢会话”可以同时成立。

## 9. n8n、邮箱网关、企业微信分别有什么用

### Agent 页面

主入口。适合：

- 用户自然语言下任务。
- 上传 Excel/PDF。
- 大模型识别意图、检查缺失信息、规划任务。
- 直接调用 TOS 工具或投递队列。

### Hermes 消息平台 Gateway

这是 Hermes 自带的消息入口，用来让 Agent 接入邮箱、企业微信、Telegram 等平台。

它的意思不是一定要再买一台服务器，而是：

- 如果网关跑在本机，就监听本机配置的邮箱/企业微信。
- 如果网关跑在服务器，就服务器统一监听和转发消息。
- 网关收到消息后，把消息转换成 Agent 对话。

邮箱发指令给 Agent，本质上是走这个 gateway。

### n8n

n8n 不建议替代 Agent 主链路。它更适合做高级编排：

- 任务完成后通知业务邮箱。
- 企业微信群告警。
- 审批流。
- 定时推送日报。
- 调外部系统 API。
- 失败任务自动创建工单。

建议定位：Agent/TOS 负责业务执行，n8n 负责跨系统通知和流程编排。

## 10. “缺什么自动分流”的目标状态

目标不是所有任务一次性失败，而是：

用户一次给 5 个任务：

- 3 个任务资料齐全，立即进入队列执行。
- 2 个任务缺 Excel/PDF/日期/业务类型，Agent 单独列出来追问。
- 已经执行的 3 个任务继续跑，不被缺资料的 2 个阻塞。

需要三个组件配合：

1. 统一模块清单：知道每个 TOS 模块需要什么输入。
2. 任务预检查：判断每个任务是否缺文件、缺字段、缺账号。
3. 并发派发器：ready 的任务投队列，blocked 的任务返回追问。

## 11. 推荐实施计划

### 第 1 步：文档与清理

- 保留本规划文档。
- 继续清理空的旧 release 目录。
- 明确哪些目录是源码，哪些是产物。

### 第 2 步：队列基础设施

- 在 TOS 后端增加可选 Redis/RabbitMQ 配置。
- 增加统一队列 API。
- 默认 memory 模式，不影响现有功能。
- 增加健康检查接口。

### 第 3 步：本地 Worker

- 增加本地 Worker 心跳。
- 增加浏览器任务领取、执行、回传结果。
- 增加任务级目录隔离。
- 增加浏览器池配置。

### 第 4 步：Agent 规划器接队列

- Agent 识别多个自然语言任务。
- 逐个预检查。
- ready 任务投队列。
- blocked 任务向用户追问。

### 第 5 步：n8n 和通知

- 任务完成后推送 n8n webhook。
- n8n 再发邮件、企业微信或审批。
- 失败任务进入告警流程。

### 第 6 步：服务器化

服务器适合放：

- TOS 后端 API。
- MySQL。
- MinIO。
- Redis。
- RabbitMQ。
- n8n。
- 任务状态中心。
- 文件结果存储。

本地电脑适合放：

- Electron 客户端。
- 浏览器自动化 Worker。
- 需要人工登录态/本机浏览器环境的任务。
- 本地可视化浏览器执行。

## 12. 验收标准

做到下面这些，才算稳定可用：

- Agent 一次收到 20 个自然语言任务，可以拆分成独立任务。
- 资料齐全的任务可以直接执行。
- 缺资料的任务会明确追问，不影响其他任务。
- 本地电脑能配置高并发浏览器数量。
- 多浏览器任务不会抢下载目录、cookie、账号会话。
- Worker 崩溃后任务状态可追踪。
- 任务结果统一进 MinIO/历史记录。
- 任务完成后可通过 n8n 发邮件/企业微信通知。
- Redis/RabbitMQ 挂掉时，本地开发仍可用 memory 模式。

## 13. 结论

推荐方向：

- TOS 保持独立目录，并继续把业务逻辑收敛到 `TOS/`。
- Agent 只保留 TOS 工具适配层。
- 本地电脑定位为高并发浏览器 Worker，不做 1-2 个并发的硬限制。
- Redis 做状态、锁、进度。
- RabbitMQ 做任务队列和多 Worker 分发。
- n8n 做通知、审批、跨系统编排，不替代核心业务执行。
- 先做队列基础设施和一个试点模块，再逐步把所有浏览器自动化迁过去。

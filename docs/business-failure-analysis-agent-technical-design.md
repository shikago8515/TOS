# TOS 技术分析、业务问题与 LuenThai Agent 全链路技术设计

> 状态：已按本文主链路实现，待部署环境联调。
> 适用范围：浏览器自动化、Excel 处理及其他接入 TOS 运行记录协议的业务模块。
> 核心约束：只记录和分析业务模块运行故障；分析阶段不修改源码、不执行修复、不自动发版。

## 1. 目标

系统需要完成以下闭环：

1. 业务模块运行时，由 TOS 小助手记录运行结果、错误摘要、上传文件和结果文件。
2. 云端先对故障做简要分析，并把符合条件的故障写入持久分析队列。
3. LuenThai Agent 离线时，故障留在云端，不丢失、不反复创建。
4. Agent 上线后主动登记在线，并且一次只领取一个故障。
5. Agent 在本机只读分析运行资料和白名单源码，返回结论、相关源码位置和修改建议。
6. 分析完成后通知对应人员，在管理页面等待评审。
7. “同意进入源码修改”只记录授权，不在当前链路直接修改任何文件。

## 2. 不做什么

- 不把所有前端报错、HTTP 5xx、渲染器异常自动发送给 LuenThai Agent。
- 不分析用户主动停止的运行。
- 不分析明确属于业务数据缺少、允许部分完成的运行。
- 不把 MinIO bucket、object key、服务器绝对路径或签名下载地址交给 Agent。
- 不允许 Agent 使用 shell、Git、文件写入或发布工具。
- 不因为 Agent 离线而阻塞业务模块完成或文件归档。
- 不在管理员点击“同意进入源码修改”时立即改代码。

## 3. 业务规则

### 3.1 路由决策表

| 运行结果 | 云端记录 | 云端简析 | 发送 Agent | 原因 |
|---|---:|---:|---:|---|
| 成功 | 是 | 否 | 否 | 没有故障 |
| 运行中 | 是 | 否 | 否 | 尚未形成结论 |
| 用户手动停止 | 是 | 否 | 否 | 用户行为，不是系统故障 |
| 明确缺少业务数据 | 是 | 否 | 否 | 业务条件未满足，不需要查源码 |
| 允许部分完成 | 是 | 否 | 否 | 预期业务结果 |
| 技术故障 | 是 | 是 | 是 | 需要结合运行资料和源码分析 |
| 部分完成但原因不明确 | 是 | 是 | 是 | 需要先确认是否存在技术问题 |
| 通用页面/后端系统异常 | 是 | 可选 | 否 | 留在系统异常监控，不进入业务源码分析 |

用户此前确认的“原因不明确的部分完成也要分析”落实为：

```text
outcomeCategory = needs_review
analysisPolicy  = automatic
```

这里的 `needs_review` 是内部协议值，页面对用户显示“待确认”，但仍自动进入分析链路。

### 3.2 分类优先级

服务端按以下固定顺序分类，前面的规则优先于后面的规则：

1. `run.succeeded`：成功，跳过分析。
2. `run.canceled`，或明确标记用户/人工停止：用户停止，跳过分析。
3. 明确业务缺少，且没有技术证据：业务未完成，跳过分析。
4. 存在技术故障标记、异常证据、`run.failed` 或 `run.interrupted`：自动分析。
5. 其余无法解释的部分完成：标记“待确认”，自动分析。

业务缺少必须同时满足“有业务缺少标记”和“没有技术证据”。如果同一运行既缺少数据又发生浏览器崩溃，技术证据优先，仍然分析。

### 3.3 标准原因码

应由各业务模块直接传标准原因码，不依赖错误文案猜测。

用户停止：

```text
user_stopped
user_canceled
manual_stop
operator_stopped
```

业务未完成：

```text
business_data_missing
business_incomplete
business_rule_not_met
required_item_missing
source_item_not_found
allowed_partial
```

技术故障：

```text
browser_crashed
dependency_unavailable
network_error
process_terminated
service_unavailable
technical_error
timeout
```

## 4. 总体架构

```mermaid
flowchart LR
    M["业务模块"] --> H["TOS 小助手"]
    H --> F["下载中心 / MinIO"]
    H --> O["Run Observer"]
    O --> C["结果分类"]
    C -->|"用户停止"| R["仅保留运行记录"]
    C -->|"明确业务未完成"| BI["业务问题管理队列"]
    BI --> BM["管理员了解 / 处理"]
    C -->|"技术故障 / 待确认"| A["云端简要分析"]
    A --> Q["MySQL 持久分析队列"]
    L["LuenThai Agent"] -->|"上线登记 + 轮询"| Q
    Q -->|"一次租约一个故障"| L
    L -->|"租约校验后下载"| B["TOS Backend 文件代理"]
    B --> F
    L --> S["本机白名单源码"]
    L -->|"结论 + 源码位置 + 建议"| Q
    Q --> N["个人通知"]
    Q --> U["管理员技术分析页"]
    U -->|"同意修改 / 无需修改"| V["评审记录"]
```

组件职责：

| 组件 | 责任 |
|---|---|
| 业务模块 | 产生标准运行事件和标准原因码 |
| TOS 小助手 | 采集有限错误记录，关联上传文件和结果文件 |
| 下载中心 | 保存运行文件、哈希、大小、类型和运行归属 |
| Run Observer | 运行归档、分类、云端简析、持久任务、租约和评审状态 |
| TOS Backend | 身份校验、管理员数据范围、受控文件下载、个人通知 |
| LuenThai Agent | 单任务领取、本机只读分析、结果回传 |
| 管理端 | 查看、筛选、重试和评审，不直接执行源码修改 |

## 5. 端到端链路

### 5.1 运行开始与文件归档

业务模块开始时创建运行记录，至少包含：

```json
{
  "sourceSystem": "tos",
  "environment": "dongguan-test",
  "moduleId": "shipping-automation",
  "runId": "run-20260814-001",
  "attemptId": "attempt-1",
  "ownerUserId": "user-123",
  "scopeKind": "tenant",
  "scopeId": "tenant-1"
}
```

上传的 Excel 和输出结果先通过下载中心保存。文件表保存：

- `file_id`
- `run_id`
- 原始文件名
- 文件角色
- MIME 类型
- 文件大小
- SHA-256
- MinIO 内部位置

Observer 事件只携带不透明引用：

```json
{
  "type": "run.artifact",
  "payload": {
    "fileId": "3188",
    "refId": "tos-download-center:file:3188",
    "fileName": "input.xlsx",
    "role": "source_excel",
    "contentType": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "size": 80421,
    "sha256": "<64位哈希>"
  }
}
```

文件保存失败不能伪造为业务成功。反过来，分析附件清单读取暂时失败也不能把已完成的业务运行改成失败；这时允许先完成运行，后续通过持久记录重试补齐。

### 5.2 小助手错误记录

只有技术故障和原因不明确的部分完成，才采集诊断包。用户停止和明确业务未完成不采集。

诊断包允许包含：

- 最近失败步骤；
- 有界的前端、Electron、自动化执行器和后端错误行；
- 已脱敏的错误类型、消息和调用符号；
- 运行关联编号。

诊断包不允许包含：

- 密钥、Cookie、Authorization；
- MinIO 内部地址；
- 任意本机绝对路径；
- 无界日志全文；
- 源码正文。

投递给 Agent 前再压缩为最多 120 条、每条最多 2,000 字符的 `diagnosticEvidence`。

### 5.3 运行结束与云端分类

业务模块结束时上报：

```json
{
  "status": "partial",
  "completionReason": "",
  "failureDomain": "unknown",
  "initiator": "system",
  "completedCount": 8,
  "missingCount": 2,
  "totalCount": 10
}
```

如果缺少原因且没有足够证据说明是业务缺少，分类结果为“待确认”，自动分析。

明确用户停止的正确上报示例：

```json
{
  "status": "canceled",
  "completionReason": "user_stopped",
  "failureDomain": "none",
  "initiator": "user"
}
```

明确业务条件未满足的正确上报示例：

```json
{
  "status": "partial",
  "completionReason": "required_item_missing",
  "failureDomain": "business",
  "initiator": "system",
  "completedCount": 8,
  "missingCount": 2,
  "totalCount": 10
}
```

### 5.3.1 非技术业务问题管理链路

明确属于资料缺少、业务条件不满足或允许部分完成的记录，不进入云端模型、LuenThai Agent 或源码评审队列，但不能只停留在普通运行记录里。服务端将这类记录同时投影到管理端“业务问题”视图。

进入条件固定为：

```text
outcomeCategory = business_incomplete
analysisPolicy = skip
failureDomain = business
不存在技术错误证据
```

管理状态只有三个，不设置业务负责人：

```mermaid
stateDiagram-v2
    [*] --> pending: 自动记录
    pending --> acknowledged: 管理员已了解
    acknowledged --> resolved: 管理员已处理
    acknowledged --> pending: 重新打开
    resolved --> pending: 重新打开
```

字段保存于 `run_observer_runs`：

| 字段 | 含义 |
|---|---|
| `business_status` | `pending`、`acknowledged`、`resolved` 或 `not_applicable` |
| `business_note` | 管理员可选处理备注 |
| `business_reviewed_by` | 操作管理员 ID |
| `business_reviewed_by_name` | 操作管理员名称 |
| `business_reviewed_at` | 最近操作时间 |

每次状态变化另外追加到 `run_observer_business_follow_up_events`，记录原状态、新状态、管理员、备注和时间。运行继续上报日志或文件时，投影器不得覆盖管理员已经确认的状态；同一运行重新开始新尝试时，业务状态才重置。

接口：

```text
GET  /internal/v1/runs?outcomeCategory=business_incomplete&businessStatus=pending
POST /internal/v1/runs/by-key/{canonicalRunKey}/business-follow-up

GET  /api/admin/run-observer/runs?outcomeCategory=business_incomplete&businessStatus=pending
POST /api/admin/run-observer/runs/by-key/{canonicalRunKey}/business-follow-up
```

状态写入只能由管理端可信身份发起。TOS Backend 先校验租户数据范围，再补充管理员 ID 和名称；浏览器不能伪造操作人。请求体只有状态和可选备注，不存在负责人或指派字段。

业务问题详情复用运行已归档的上传文件、结果文件和错误记录引用，不复制 MinIO 对象。列表只展示业务模块、业务情况、影响数量、处理状态和发生时间；详情提供“我已了解”“标记已处理”“重新打开”。该链路不创建分析、Agent 任务、源码读取任务或修改授权。

### 5.4 云端简要分析

只有 `analysisPolicy=automatic` 才进入云端分析。云端结果是第一阶段结论，包含：

```json
{
  "analysisId": "ana-001",
  "summary": "浏览器在提交步骤失去页面连接",
  "category": "browser-runtime",
  "rootCause": "页面会话可能已关闭或浏览器进程退出",
  "recommendations": ["检查失败步骤附近的页面生命周期"],
  "confidence": 0.72
}
```

云端分析完成后发出 `analysis.ready`。持久分析扫描器会定期重扫已落库分析，以恢复进程重启或内存事件拥塞期间丢失的投影信号。

通用 `incident.analysis.ready` 不自动生成本机源码分析任务。

### 5.5 创建持久 Agent 任务

投影器重新读取服务端可信运行记录，不信任浏览器提交的系统、模块或租户范围。只有以下条件同时成立才创建任务：

```text
subject.kind = run
outcomeCategory in [technical_failure, needs_review]
analysisPolicy = automatic
cloud analysis 已完成
```

任务由以下稳定字段生成幂等键：

```text
sourceSystem + environment + scopeKind + scopeId
+ canonicalRunKey + analysisId
```

同一运行、同一云端分析重复投影只生成一个任务。

持久任务包含：

- 业务模块；
- 运行引用和云端分析引用；
- 已脱敏错误事实；
- 小助手错误记录；
- 不透明文件清单；
- 待通知用户编号；
- 状态、租约、重试和评审字段。

### 5.6 Agent 离线与上线

Agent 离线时，任务状态保持 `queued` 并持久化在 MySQL。云端不会向离线桌面主动推送，也不会丢弃任务。

Agent 启动或重连时：

1. 读取本机加密保存的连接令牌。
2. 发现允许的源码仓库与业务模块绑定。
3. 调用上线登记接口。
4. 云端记录 Agent 在线有效期并返回 `readyForWork=true`。
5. Agent 开始长轮询。

登记响应固定声明：

```json
{
  "registered": true,
  "readyForWork": true,
  "maxConcurrentJobs": 1,
  "expiresAt": "2026-08-14T10:10:00Z"
}
```

Agent 每 5 分钟重新登记；服务端默认在线有效期 10 分钟。网络断开后无需专门发送“离线”，登记过期即视为离线。

### 5.7 单任务领取与租约

每台 Agent 同时只允许一个有效租约，Agent 本机执行器也固定为一个工作线程。即使离线期间积压 100 条，恢复后也是：

```text
领取第 1 条 -> 分析 -> 回传 -> 领取第 2 条 -> ...
```

领取使用数据库事务和行锁，避免两个 Agent 领取同一任务。默认租约 60 秒，分析期间通过心跳续租。

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> leased: Agent 领取
    leased --> leased: 心跳续租
    leased --> queued: 租约过期后可重新领取
    leased --> completed: 分析成功回传
    leased --> failed: 分析失败回传或超过尝试次数
    queued --> cancelled: 管理员取消
    failed --> queued: 管理员重新排队
```

完成请求使用 `agentId + leaseId + completion payload hash` 做幂等。网络超时导致 Agent 重发时，不会创建第二份结果，也不会再次通知。

### 5.8 受控下载运行文件

Agent 不接受云端传入的任意 URL。下载路径由 Agent 根据 `jobId` 和 `fileId` 本地拼接。

TOS Backend 下载前依次校验：

1. LSA1 Bearer 凭证有效；
2. 凭证允许当前 `agentId`、环境、范围、仓库和模块；
3. 任务当前为 `leased`；
4. `agentId` 与任务归属一致；
5. `leaseId` 一致且未过期；
6. `fileId` 存在于任务创建时的附件清单；
7. 文件仍属于同一个 `runId`；
8. 文件 SHA-256 没有变化；
9. 文件大小不超过限制，默认 100 MiB。

下载响应禁止缓存和重定向。Agent 下载后再次验证大小与哈希。校验失败或下载中断时删除不完整文件。

允许本机提取：

- `.xlsx` / `.xlsm` 的有限单元格文本；
- `.csv` / `.txt` / `.log` 的有限文本；
- `.docx` 的有限段落文本；
- 结构化 JSON 的有限字段。

原始附件只存在于分析临时目录，提取完成后删除；本机 SQLite 只保存有界摘要、时间线和云端引用，不保存原始附件路径。

### 5.9 本机只读源码分析

每个连接必须配置明确映射：

```text
云端来源 + 环境 + 数据范围 + 业务模块
    -> 本机 repoAlias + 本机源码根目录
```

通配符模块和空模块不允许注册。Agent 只能调用：

```text
source.search
source.read
source.symbols
```

强制禁止：

- shell/terminal；
- Git 写操作；
- apply patch；
- 文件创建、修改、删除；
- 网络搜索源码；
- 读取 `.env`、密钥、`.git`、`node_modules`；
- 跳出白名单源码根目录；
- 将源码正文返回云端。

远端模型永远不接收源码内容。只有显式允许的本机回环模型可以读取源码片段；未配置本机模型时使用本机规则关联。

回传结果只包含：

```json
{
  "summary": "提交按钮点击后页面会话被提前关闭",
  "confidence": 0.84,
  "proposal": {
    "summary": "检查提交后的页面关闭顺序，并在读取结果前等待新页面稳定",
    "approvalRequired": true
  },
  "sourceRefs": [
    {
      "repoAlias": "tos",
      "relativePath": "automation/shipping/workflow.mjs",
      "startLine": 214,
      "endLine": 238,
      "symbol": "submitShipping",
      "contentHash": "sha256:<摘要>"
    }
  ]
}
```

不回传源码正文和本机绝对路径。

### 5.10 分析完成、通知与评审

Agent 回传成功后：

```text
job.status       = completed
job.reviewStatus = pending
```

TOS Backend 向身份服务投递个人通知。通知失败不会回滚分析结果，因为待评审记录已经持久化并可在管理页面查询。

管理页面只保留两个核心筛选：

- 业务模块；
- 工作状态。

工作状态使用业务词汇：

```text
等待 Agent
正在分析
待我评审
分析失败
```

评审决策：

| 操作 | reviewStatus | 行为 |
|---|---|---|
| 同意进入源码修改 | `approved_for_change` | 只记录允许创建后续修改任务 |
| 无需修改，归档 | `dismissed` | 关闭当前分析 |

评审状态机：

```mermaid
stateDiagram-v2
    [*] --> not_ready
    not_ready --> pending: Agent 分析完成
    pending --> approved_for_change: 管理员同意
    pending --> dismissed: 管理员归档
```

`approved_for_change` 不是写权限。真正修改源码必须由另一个明确授权的任务执行，并重新应用仓库权限、测试、代码审查和发布流程。

## 6. 接口协议

Agent 的连接地址必须配置为 TOS Backend 的公开代理根地址，例如：

```text
https://tos.example.com/api/run-observer
```

不能配置成 MinIO 地址，也不能绕过 TOS Backend 直接下载业务文件。

### 6.1 Agent 接口

| 方法 | 路径 | 用途 |
|---|---|---|
| POST | `/api/run-observer/v1/source-agents/register` | 上线登记和模块绑定 |
| GET | `/api/run-observer/v1/source-investigations/poll` | 长轮询领取一个任务 |
| POST | `/api/run-observer/v1/source-investigations/{jobId}/heartbeat` | 续租和进度 |
| GET | `/api/run-observer/v1/source-investigations/{jobId}/evidence-files/{fileId}/download` | 租约内下载一个文件 |
| POST | `/api/run-observer/v1/source-investigations/{jobId}/complete` | 回传分析结果 |

所有请求使用：

```http
Authorization: Bearer <LSA1 scoped credential>
```

文件下载额外要求：

```http
X-LuenThai-Agent-Id: <agentId>
X-LuenThai-Job-Lease: <leaseId>
```

### 6.2 管理员接口

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/api/admin/run-observer/source-investigations` | 分页查询 |
| GET | `/api/admin/run-observer/source-investigations/{jobId}` | 查看完整详情和过程 |
| POST | `/api/admin/run-observer/source-investigations/{jobId}/retry` | 失败任务重新排队 |
| POST | `/api/admin/run-observer/source-investigations/{jobId}/cancel` | 取消等待任务 |
| POST | `/api/admin/run-observer/source-investigations/{jobId}/review` | 评审分析结果 |

评审请求：

```json
{
  "decision": "approve_change",
  "note": "同意创建后续修复任务"
}
```

管理员身份和数据范围由 TOS Backend 从登录态读取，前端不能自报 `actorId`、租户或用户名。

## 7. 数据模型

### 7.1 Agent 在线登记表

`run_observer_source_agents` 保存：

- `agent_id`
- `agent_version`
- 允许的系统、环境、范围、仓库和模块绑定
- `registered_at`
- `expires_at`

### 7.2 分析任务表

`run_observer_source_investigations` 关键字段：

- 任务和幂等键；
- 系统、环境、范围、模块；
- 运行引用与云端分析；
- 脱敏错误证据；
- 附件清单；
- 状态和尝试次数；
- 当前 Agent、租约和租约到期时间；
- 分析结果和完成哈希；
- 待通知用户；
- 评审状态、评审人、备注和时间。

### 7.3 任务事件表

每个关键动作写事件：

```text
created
leased
reassigned
heartbeat
completed
failed
retried
cancelled
reviewed
```

事件表用于页面过程展示和审计，不用来替代任务主状态。

## 8. 可靠性设计

### 8.1 云端任务不依赖 Agent 在线

任务先写 MySQL，再等待 Agent 领取。Agent 离线数天不会影响任务存在。上线登记只是表示“现在可以领取”，不是任务创建条件。

### 8.2 至少一次领取、幂等完成

租约可能因网络中断而重新投递，因此领取语义是至少一次。通过稳定任务幂等键、租约校验和完成哈希，将业务效果收敛为一次。

### 8.3 过期租约恢复

Agent 崩溃后不需要人工释放。租约到期的任务可以被重新领取；达到最大尝试次数后转为 `failed`，等待管理员重新排队。

### 8.4 云端投影恢复

内存 `analysis.ready` 只是低延迟通道。持久扫描器每 30 秒扫描最近的分析记录，并依靠幂等键补建遗漏任务。

### 8.5 通知失败降级

通知是提示通道，不是事实来源。通知失败时，任务仍保持“待我评审”，管理员页面始终可以找到。

## 9. 安全边界

1. LSA1 凭证由服务端根密钥签发，桌面端只保存范围受限凭证。
2. 生产连接强制 HTTPS；HTTP 仅允许 localhost。
3. Agent HTTP 客户端不读取系统代理、不跟随重定向。
4. 注册绑定必须与凭证中的系统、环境、范围、仓库和模块一致。
5. 文件访问同时受凭证、任务、租约、运行归属和哈希约束。
6. 任务结果拒绝绝对路径、签名 URL、存储地址、源码代码块和秘密值。
7. 本机令牌加密存储，不回显到桌面渲染进程。
8. Agent 只向云端返回相对源码路径、行号、符号和内容哈希。
9. 当前分析插件没有写源码工具。

## 10. 配置

服务端关键配置：

```text
RUN_OBSERVER_SOURCE_AGENT_TOKEN
RUN_OBSERVER_SOURCE_AGENT_LEASE_SECONDS=60
RUN_OBSERVER_SOURCE_AGENT_REGISTRATION_TTL_SECONDS=600
RUN_OBSERVER_SOURCE_AGENT_POLL_MAX_WAIT_SECONDS=25
RUN_OBSERVER_SOURCE_AGENT_MAX_ATTEMPTS=20
RUN_OBSERVER_SOURCE_FILE_MAX_BYTES=104857600
RUN_OBSERVER_SOURCE_INVESTIGATION_RECONCILE_SECONDS=30
RUN_OBSERVER_SOURCE_INVESTIGATION_RECONCILE_BATCH_SIZE=200
TOS_IDENTITY_INTERNAL_URL
TOS_IDENTITY_NOTIFICATION_INGRESS_SECRET
```

Agent 每个连接需要配置：

- TOS 公开地址；
- Agent 编号；
- LSA1 凭证；
- 来源系统和环境；
- 租户/人员/实例范围；
- 一个或多个源码白名单目录；
- 每个目录允许分析的业务模块。

## 11. 可观测指标和告警

建议采集：

| 指标 | 说明 | 建议告警 |
|---|---|---|
| `source_jobs_queued` | 云端等待数量 | 持续增长 30 分钟 |
| `source_job_oldest_age_seconds` | 最老等待时间 | 超过业务约定时间 |
| `source_agents_online` | 有效登记数量 | 工作时段为 0 |
| `source_jobs_leased` | 正在分析数量 | 单 Agent 应不大于 1 |
| `source_job_lease_expired_total` | 租约过期次数 | 短时异常增长 |
| `source_job_failed_total` | 分析失败次数 | 连续失败 |
| `source_review_pending` | 待评审数量 | 超过评审容量 |
| `source_notification_failed_total` | 通知失败 | 连续失败 |
| `source_file_download_rejected_total` | 文件下载拒绝 | 哈希或租约异常增长 |

## 12. 测试和验收

### 12.1 分类验收

- 用户点击停止：只出现运行记录，不出现 Agent 任务。
- Excel 缺少业务行且明确标记：只出现业务未完成，不出现 Agent 任务。
- 浏览器崩溃：产生云端分析和 Agent 任务。
- 原因不明确的部分完成：显示“待确认”并产生 Agent 任务。
- 普通页面脚本异常：进入系统异常页，不产生业务源码分析任务。

### 12.2 离线验收

1. 关闭 LuenThai Agent。
2. 连续产生 3 条技术故障。
3. 确认 3 条都为“等待 Agent”。
4. 启动 Agent。
5. 确认登记在线后只领取 1 条。
6. 第一条完成后再领取第二条。
7. 重启 Agent，确认过期租约能够恢复。

### 12.3 文件验收

- 上传 Excel 和结果 Excel 均出现在分析文件清单。
- 过期租约不能下载。
- 非任务附件不能下载。
- 文件被替换或哈希变化时返回冲突。
- 超限文件拒绝下载。
- Agent 临时目录在分析结束后没有原始附件残留。

### 12.4 只读验收

- Agent 工具清单只有三个源码只读工具。
- 尝试读取白名单外路径被拒绝。
- 尝试读取 `.env`、密钥和 `.git` 被拒绝。
- 回传内容不含源码正文、绝对路径和存储地址。
- 点击“同意进入源码修改”后工作区文件没有变化。

### 12.5 当前自动验证结果

- Run Observer 完整测试：135 项通过。
- TOS Backend Run Observer 链路测试：68 项通过。
- TOS 前端完整测试：832 项通过，1 项需真实环境的 E2E 测试跳过。
- LuenThai Agent 源码诊断插件：40 项后端测试和 3 项桌面插件测试通过。
- TOS 前端 TypeScript 类型检查和生产构建：通过。
- LuenThai Desktop 三套 TypeScript 类型检查：通过。

部署前仍需在测试服务器完成真实 MinIO、MySQL、身份通知和一台桌面 Agent 的离线/上线验收。

## 13. 上线计划

### 第一阶段：数据库和服务端

1. 备份 Observer 数据库。
2. 应用源码分析任务和评审字段迁移。
3. 配置 Agent 签名根密钥、文件限制和身份通知。
4. 启动 Run Observer 投影器和持久扫描器。
5. 验证管理员查询接口。

### 第二阶段：业务模块接入

1. 为浏览器自动化模块统一上报标准结果字段。
2. 为 Excel 模块关联上传文件和结果文件。
3. 校验用户停止和业务未完成不会进入分析。
4. 校验技术故障和待确认会进入分析。

### 第三阶段：Agent 小范围启用

1. 签发范围受限的 LSA1 凭证。
2. 配置一台 Agent 和一个业务模块。
3. 验证离线积压、上线登记和逐条分析。
4. 验证附件临时下载和删除。
5. 验证结果通知和管理员评审。

### 第四阶段：扩大范围

按业务模块逐个增加源码绑定，不使用全仓库通配符。观察积压、租约过期、失败率和评审量后再扩容 Agent。

## 14. 回滚

出现问题时按影响范围回滚：

1. 在 Agent 连接中关闭后台轮询：云端任务继续保留。
2. 停止投影器：不再创建新任务，已有运行记录和云端分析不受影响。
3. 隐藏管理端“技术分析”入口：不删除任何结果；“业务问题”记录仍独立保留。
4. 保留数据库表和数据，避免恢复后重新分析同一故障。

不通过删除队列表来回滚。

## 15. 实现位置

TOS：

- `run-observer/app/analysis_policy.py`：结果分类。
- `run-observer/app/source_investigation/`：任务协议、投影、持久队列、租约、评审。
- `tms-backend/api/run_observer_api.py`：Agent 公开代理、文件下载、管理员接口。
- `tms-backend/api/automation_storage_api.py`：上传文件和结果文件清单。
- `tms-frontend/src/shared/observability/runObserverBridge.ts`：小助手运行事件与诊断采集。
- `tms-frontend/src/admin/pages/run-monitor/components/BusinessFailureAnalysisPanel.vue`：技术分析核心列表。
- `tms-frontend/src/admin/pages/run-monitor/components/BusinessFailureAnalysisDrawer.vue`：分析和评审详情。
- `run-observer/migrations/014_business_follow_up.sql`：业务问题状态和操作留痕。
- `tms-frontend/src/admin/pages/run-monitor/components/BusinessFollowUpPanel.vue`：业务问题核心列表。
- `tms-frontend/src/admin/pages/run-monitor/components/BusinessFollowUpDrawer.vue`：业务信息、文件和处理记录。

LuenThai Agent：

- `plugins/source_diagnostics/service.py`：上线、轮询、单任务处理和回传。
- `plugins/source_diagnostics/transport.py`：安全网络传输和附件下载。
- `plugins/source_diagnostics/evidence.py`：附件有限提取和清理。
- `plugins/source_diagnostics/analyzer.py`：本机只读分析。
- `plugins/source_diagnostics/source_guard.py`：源码白名单边界。
- `plugins/source_diagnostics/store.py`：本机加密连接和分析历史。
- `apps/desktop/src/plugins/source-diagnostics/`：桌面技术分析页面。

## 16. 设计依据

- 入站过滤应尽量在昂贵处理前完成，可参考 [Sentry inbound data filters](https://docs.sentry.io/api/projects/update-an-inbound-data-filter/)。
- 人工批准应是明确的暂停点，可参考 [Argo Workflows intermediate inputs and approval](https://argo-workflows.readthedocs.io/en/release-3.5/intermediate-inputs/)。
- 长任务必须使用可续约或足够长的可见性窗口，可参考 [Celery SQS visibility timeout](https://docs.celeryq.dev/en/v5.3.5/getting-started/backends-and-brokers/sqs.html)。
- 工作进程异常退出后的任务应能重新投递，可参考 [BullMQ stalled jobs](https://docs.bullmq.io/guide/jobs/stalled)。

这些项目只作为可靠性模式参考；本文的业务分类、文件授权和只读源码边界以 TOS 实际协议为准。

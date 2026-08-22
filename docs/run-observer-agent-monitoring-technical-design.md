# Agent 智能监控模块技术设计与全链路说明

> **业务故障 Agent 的当前权威说明**：本文件保留 Run Observer 的广义监控设计；“只把业务模块技术故障和原因不明确的部分完成发送给 LuenThai Agent、用户停止和明确业务缺少不发送”的当前实现，以 [business-failure-analysis-agent-technical-design.md](./business-failure-analysis-agent-technical-design.md) 为准。通用页面、后端和 Electron 系统异常仍可在云端监控，但不自动进入本机源码分析。

> 文档性质：当前实现（As-built）与后续维护基线
> 适用范围：TOS 前端、Electron、TOS Backend、Run Observer、Agent Runtime、本机证据助手、本机源码复核 Agent
> 文档版本：2.0（As-built 技术设计 + 字段级 API 手册）
> 更新时间：2026-08-13
> 核验基线：当前本机工作区；本文件描述的是已落地实现、已知缺口和部署约束，不代表已经提交 Git 或部署生产

本文的实现事实以当前源码、数据库迁移、合同模型和自动化测试为准。若本文件与早期方案文档冲突，优先采用本文标记为“当前实现”的内容；“建议”“后续”或“风险”不应被理解为已经完成。

## 阅读导航

| 读者 | 建议章节 |
| --- | --- |
| 产品/管理员 | 1–5、7、10–16、38、47–48 |
| TOS 前后端开发 | 4–16、26–35、37–38、45–46 |
| Electron/本机助手开发 | 6–12、28、35、45–46 |
| LuenThai Agent 开发 | 13、30.4、36、45–46 |
| Observer/Agent 开发 | 17–20、27、30–41 |
| DBA/运维 | 17、21–22、39–44、46–48 |
| 其他系统接入方 | 27、30–35、41、45、50 |

第一部分（1–25）解释架构和业务链路；第二部分（26–50）提供字段级 API、数据字典、部署、排障、验收和联调模板。

## 1. 建设目标

Agent 智能监控模块负责把一次自动化运行从“开始、过程、结束”串成可追踪记录，并在真正的技术故障发生时自动完成证据收集、原因分析、追问、源码复核和知识沉淀。

模块遵循五条原则：

1. 业务运行优先。监控、诊断或模型服务失败，不能改变业务任务原本的成功或失败结果。
2. 先分类，后分析。用户主动停止、业务资料不全不调用大模型；系统故障和原因不明确的“待确认”自动分析。
3. 证据优先。模型只能根据本次运行、异常、诊断包、受控本机日志和已验证知识作答。
4. 权限不下放。浏览器不持有 Observer 内部令牌，租户、用户和运行归属由 TOS Backend 按登录身份重新注入。
5. 本机数据最小出域。日志通道只返回命中的受控片段；源码通道只返回文件相对位置、行号、符号和内容哈希，不返回完整源码。

## 2. 业务概念与技术编码

页面使用直观业务词，接口和数据库保留稳定编码。

| 页面名称 | 稳定编码 | 含义 | AI 处理 |
| --- | --- | --- | --- |
| 运行中 | `running` | 任务尚未结束 | 不分析 |
| 已完成 | `success` | 正常完成 | 不自动分析 |
| 用户已停止 | `user_stopped` | 操作人主动停止或取消 | 跳过分析 |
| 业务资料不全 | `business_incomplete` | 输入资料缺失、目标项目不存在等业务原因 | 跳过分析 |
| 系统异常 | `technical_failure` | 程序、网络、依赖服务、浏览器或进程故障 | 自动分析 |
| 待确认 | `needs_review` | 部分完成，但现有字段无法确定原因 | 自动分析 |

这里的“待确认”不是等待管理员决定要不要分析，而是表示结果原因尚不明确。系统仍自动运行 Agent，管理员查看分析结果后确认业务结论。

## 3. 总体架构

```mermaid
flowchart LR
    UI["TOS 管理端"]
    FE["业务前端运行桥"]
    EM["Electron 主进程"]
    BE["TOS Backend<br/>身份与数据范围边界"]
    RO["Run Observer<br/>事件、异常、投影与分析"]
    AR["Agent Runtime<br/>队列、重试、工具与追踪"]
    DB[("MySQL<br/>业务监控数据")]
    RT[("SQLite<br/>Agent 执行轨迹")]
    EH["本机证据助手<br/>受控日志读取"]
    SA["本机源码复核 Agent<br/>只返回源码引用"]
    LLM["规则分析器或兼容模型服务"]

    FE -->|"运行事件、诊断包、前端异常"| BE
    EM -->|"主进程异常、本机证据响应"| BE
    UI -->|"列表、详情、追问、审核"| BE
    BE -->|"可信身份、受控代理"| RO
    RO --> DB
    RO --> AR
    AR --> RT
    AR --> LLM
    AR -->|"逻辑证据请求"| EH
    EH -->|"脱敏日志片段"| AR
    RO -->|"云端分析结论"| SA
    SA -->|"相对路径、行号、哈希"| RO
    RO -->|"SSE 实时通知"| BE
    BE --> UI
```

### 3.1 组件职责

| 组件 | 主要职责 | 明确禁止 |
| --- | --- | --- |
| 业务前端 | 上报运行事件；技术故障时请求诊断采集；前端异常采集 | 自行决定租户范围；持有 Observer 令牌 |
| Electron 主进程 | 生成稳定设备标识；采集诊断；保存离线待发送数据；运行本机证据助手 | 把任意文件路径交给模型；因监控失败中断业务 |
| TOS Backend | 登录校验、运行归属校验、租户范围注入、Observer 代理、接口整形 | 信任浏览器提交的租户和所有者字段 |
| Run Observer | 验证合同、事件幂等、运行投影、异常聚合、分析路由、知识和源码复核任务 | 对外公开内部接口；保存业务文件内容 |
| Agent Runtime | 有界排队、按范围限流、模型调用、工具调用、重试、熔断、执行轨迹 | 任意 Shell、任意文件、任意网络或写入工具 |
| 本机证据助手 | 按注册的逻辑数据源查找本机日志，分页返回脱敏片段 | 接受绝对路径、SQL、命令、对象存储地址 |
| 本机源码复核 Agent | 根据云端结论检查本地仓库，返回可核验源码引用和修复建议 | 上传完整源文件；自动修改或提交代码 |

## 4. 信任边界与身份模型

### 4.1 三类服务凭据

Run Observer 使用两个服务间 Bearer Token，以及一枚 Source Agent 签名根密钥：

| 令牌 | 使用方 | 允许接口 |
| --- | --- | --- |
| `RUN_OBSERVER_INGEST_TOKEN` | TOS Backend 采集代理 | 运行事件、诊断包、系统异常、本机证据注册/轮询/响应 |
| `RUN_OBSERVER_INTERNAL_TOKEN` | TOS Backend 管理代理 | 列表、详情、分析重试、追问、模型配置、日报、SSE、知识、源码复核管理 |
| `RUN_OBSERVER_SOURCE_AGENT_TOKEN` | 只保存在 Observer/TOS Backend 的签名根密钥 | 验证和签发 `lsa1` 限权 Agent 凭据；生产客户端不得直接使用 |

三项密钥必须不同。生产 LuenThai Agent 在 Bearer 头中携带的是按 Agent、范围、工作区和模块签发的 `lsa1` 凭据，不是根密钥。浏览器只使用 TOS 登录态，不能看到以上任一密钥或 Agent 凭据。

### 4.2 数据范围

范围优先级为：

1. `tenant`：租户级隔离；
2. `owner`：用户级隔离；
3. `instance`：设备实例隔离；
4. `legacy`：仅用于兼容历史运行查询。

TOS Backend 从登录身份生成 `DataScope`。前端提交的 `tenantId`、`ownerUserId`、`sourceSystem` 和 `environment` 不作为可信边界，代理转发前会重建这些字段。

管理员查询也受范围限制。平台管理员可跨租户；租户管理员只能读取自己租户的数据。详情、重新分析、追问、知识审核和源码复核操作都先做范围校验。

### 4.3 运行唯一标识

服务端使用 `canonicalRunKey` 作为真正的运行主键。它是以下长度前缀字段的 SHA-256：

```text
run-key-v2
sourceSystem
environment
scopeKind
scopeId
instanceId
runId
```

`instanceId` 即使在租户范围内也参与计算，避免不同桌面助手生成相同展示运行号时互相覆盖。客户端不能指定 `canonicalRunKey`。

历史接口仍可使用 `sourceSystem + environment + runId` 查询；若匹配多条，返回 HTTP 409，调用方必须改用 `canonicalRunKey`。

## 5. 全链路一览

| 链路 | 起点 | 终点 | 主要结果 |
| --- | --- | --- | --- |
| 运行事件 | 业务前端 | 运行投影 | 时间线、状态、进度、耗时、产物引用 |
| 被动诊断 | Electron | 分析证据 | 步骤、日志、环境和产物元数据 |
| 系统异常 | 前端 / Backend / Electron | 异常聚合 | 同类异常次数、严重度、最近发生时间 |
| 自动分析 | 终态运行 / 聚合异常 | 分析记录 | 原因、证据引用、建议、可信度 |
| 管理员追问 | 详情抽屉 | 问答记录 | 基于当前证据的定向回答 |
| 主动日志取证 | Agent Runtime | 本机证据助手 | 受控、分页、脱敏的命中日志 |
| 本机源码复核 | 云端分析完成 | 本机源码 Agent | 源码定位引用和需审批的修复建议 |
| 知识闭环 | 分析结果 | 受控知识库 | 候选、审核、验证、启用、失效记录 |
| 实时刷新 | Observer 事件中心 | 管理端页面 | SSE 推送，失败时可见页面轮询 |

## 6. 运行事件链路

### 6.1 时序

```mermaid
sequenceDiagram
    participant M as 业务模块
    participant F as 前端运行桥
    participant E as Electron
    participant B as TOS Backend
    participant O as Run Observer
    participant D as MySQL

    M->>F: recordRunStartedFailOpen
    F->>B: POST /api/run-observer/events
    B->>B: 校验登录身份和运行归属
    B->>O: POST /v1/events:batch
    O->>O: 合同校验、事件幂等、顺序投影
    O->>D: 追加事件并保存运行快照

    M->>F: recordRunFinishedFailOpen
    F->>B: 先上报产物事件
    alt 技术故障或待确认
        F->>E: collectRunDiagnostic
        E-->>F: 脱敏诊断包或离线记录
        F->>B: POST /api/run-observer/diagnostic-bundles
        B->>O: POST /v1/diagnostic-bundles
    end
    F->>B: 最后上报终态事件
    B->>O: POST /v1/events:batch
    O->>D: 保存分类结果
    O->>O: 按 analysisPolicy 决定是否排队分析
```

### 6.2 事件类型

TOS Backend 仅接受白名单事件：

```text
run.started
run.resumed
run.step.started
run.step.finished
run.progress
run.heartbeat
run.log
run.artifact
run.succeeded
run.partial
run.failed
run.interrupted
run.canceled
```

### 6.3 前端发送规则

- 开始事件序号为 `0`。
- 同一个运行的发送由前端队列串行化，避免终态先于步骤或产物到达。
- 结束时先发送 `run.artifact`，再采集诊断，最后发送终态。这样第一次自动分析即可看到现有证据。
- 下载产物只保存不透明引用，如 `tos-download-center:file:{id}`。Observer 不保存 MinIO 桶名、对象键、签名链接或文件内容。
- 所有监控上报均为 fail-open，不向业务流程抛出监控异常。诊断包、Electron Incident 和 Evidence Response 有持久化本机 Outbox；普通运行事件目前只有按 run 串行化与异常吞吐，没有持久化 Outbox，网络故障时可能丢失，见 47.2。

### 6.4 服务端幂等与顺序

- `eventId + 请求体哈希` 用于幂等。同一个事件重复发送且内容相同，按重复成功处理；同一 ID 内容不同，返回 HTTP 409。
- 单个 Observer 进程内按 `canonicalRunKey` 使用分段锁，保证同一运行投影串行，不同运行可并行。该保证不跨进程，当前 Docker 因而固定使用单 Uvicorn worker。
- `sequence` 小于当前快照的事件不能回滚状态。
- 运行进入终态后保持不可逆；只允许晚到的日志、心跳、产物、步骤完成事件，或更高序号的 `run.resumed` 恢复运行。
- 事件先追加到 `run_observer_events`，再更新 `run_observer_runs` 投影。详情页同时读取原始事件和当前快照。
- 当前 MySQL 的事件追加和运行投影是两个独立事务。若进程恰好在两者之间退出，可能出现事件已存在但投影陈旧；同 `eventId` 重发会走 duplicate 分支，当前没有自动 replay/reconciler。生产监控应把它作为一致性加固项，见 47.2。

## 7. 结果分类与大模型过滤

分类在 Run Observer 服务端完成。前端可以提供证据字段，但不能直接指定最终分类或分析权限。

### 7.1 终态证据字段

```json
{
  "initiator": "user",
  "failureDomain": "none",
  "completionReason": "user_stopped",
  "completedCount": 8,
  "missingCount": 2,
  "totalCount": 10
}
```

| 字段 | 允许值或规则 |
| --- | --- |
| `initiator` | `user`、`system`、`scheduler`；兼容 `operator`、`human` |
| `failureDomain` | `none`、`business`、`technical`、`unknown` |
| `completionReason` | 最长 64 位稳定原因码，不用自然语言页面文案代替 |
| 数量字段 | 非负整数；未知时不传 |

### 7.2 决策顺序

```mermaid
flowchart TD
    A["收到终态事件"] --> S{"run.succeeded?"}
    S -->|是| OK["已完成 / 跳过自动分析"]
    S -->|否| U{"用户停止证据?"}
    U -->|是| STOP["用户已停止 / 跳过诊断和分析"]
    U -->|否| T{"存在技术证据?"}
    T -->|是| ERR["系统异常 / 自动分析"]
    T -->|否| B{"业务缺失证据?"}
    B -->|是| MISS["业务资料不全 / 跳过诊断和分析"]
    B -->|否| REVIEW["待确认 / 自动分析"]
```

技术证据包括：异常类型、错误码、异常堆栈、进程信号、HTTP 5xx、非零退出码、技术故障原因码或 `failureDomain=technical`。

技术证据优先于业务缺失。例如“缺少 2 条数据”同时出现 HTTP 503，必须归为系统异常，不能用业务字段掩盖依赖服务故障。

### 7.3 稳定原因码

用户停止包括：`user_stopped`、`user_canceled`、`manual_stop`、`operator_stopped` 等。

业务问题包括：`business_data_missing`、`required_item_missing`、`source_item_not_found`、`business_rule_not_met` 等。

技术问题包括：`network_error`、`service_unavailable`、`dependency_unavailable`、`timeout`、`browser_crashed`、`process_terminated` 等。

### 7.4 分析权限

| `analysisPolicy` | 自动分析 | 管理员重试 |
| --- | --- | --- |
| `skip` | 否 | 否 |
| `manual` | 否 | 是 |
| `automatic` | 是 | 是 |

当前规则把 `technical_failure` 和 `needs_review` 设为 `automatic`；`user_stopped`、`business_incomplete`、`success` 和 `running` 为 `skip`。用户停止和业务资料不全也禁止 Agent 追问，接口返回 HTTP 409。

## 8. 被动诊断链路

被动诊断指任务结束时一次性采集的运行上下文，不等模型发起请求。

### 8.1 采集内容

- 最近步骤及状态；
- 限量、脱敏后的运行日志；
- 产物元数据和不透明下载中心引用；
- 运行号、批次号、尝试号、触发方式；
- 允许的环境摘要。

禁止采集请求头、请求正文、查询参数值、Cookie、令牌、密码、完整业务文件和对象存储内部定位。

### 8.2 边界和上限

| 项目 | 上限 |
| --- | --- |
| Electron 单包 | 256 KiB |
| TOS Backend 接收体 | 300 KiB |
| 步骤 | 200 条 |
| 日志 | 300 条 |
| 单条日志 | 4 KiB |
| 产物 | 100 条 |
| 默认有效期 | 30 天 |

Electron 把未确认上传的诊断包写入 `userData/run-observer/outbox`，采用临时文件加原子重命名，收到服务端确认后删除。应用重启后继续补发。

Run Observer 收到诊断包后再次触发允许自动分析的运行。这样终态先到、诊断包晚到时，仍能生成包含新证据的分析记录。

诊断包写入时会设置 30 天默认过期时间，但当前服务没有内置定时清理 Worker。物理删除需要外部维护任务调用已有 purge 能力；因此“过期”不等于“已经从数据库删除”。

## 9. 系统异常链路

系统异常是应用自身的错误，不一定属于某次自动化运行。三类入口最终进入同一聚合和分析流程。

### 9.1 前端异常

前端在启动时注册：

- `window.error`；
- `unhandledrejection`；
- Vue `errorHandler`；
- 后端请求客户端发出的技术失败事件。

客户端按指纹 10 秒冷却，并限制每分钟最多 60 条。预期取消、用户停止和明确业务问题在前端丢弃。指纹由组件、异常类型、摘要、异常名和第一条堆栈位置生成。

### 9.2 Backend 异常

Backend 的 `BackendIncidentReporter` 接收：

- HTTP 500 及以上响应；
- 全局未处理异常。

它使用容量 1000 的有界异步队列和单工作线程，避免请求线程等待 Observer。`/api/run-observer/` 自身的代理异常不再次上报，防止递归。关闭服务时最多用 2 秒排空已接收事件。

### 9.3 Electron 异常

Electron 主进程采集未捕获异常、未处理 Promise 拒绝、渲染进程崩溃和异常退出等事件。非致命事件默认每分钟最多 20 条，离线时进入本机异常 outbox，默认每 30 秒补发。

### 9.4 聚合规则

聚合键为：

```text
sourceSystem + environment + scopeKind + scopeId + fingerprint
```

服务保留每次发生记录，同时更新聚合快照中的首次发生、最近发生、累计次数、最新摘要和最高严重度。相同异常不会每次都调用模型：默认冷却 900 秒；致命异常冷却不超过 60 秒；同一指纹还有在途锁，避免并发重复分析。

前端会在代理之前过滤用户停止和业务问题；Run Observer 对直接接收且带有分类字段的异常也会再次分类。TOS Portal 代理重建 Incident 时已经继续转发 `initiator`、`failureDomain`、`completionReason`，`details` 则只保留白名单。因此用户停止、业务资料不全和技术异常现在具备前端与服务端两道分类保护；旧客户端或前端过滤遗漏也不会再自动退化为技术故障。

## 10. Agent 自动分析链路

### 10.1 触发条件

- 运行终态且 `analysisPolicy=automatic`；
- 自动分析运行的诊断包晚到；
- 系统异常通过分类且不在冷却期；
- 管理员对允许分析的记录点击重新分析。

### 10.2 执行过程

```mermaid
sequenceDiagram
    participant O as ObserverService
    participant K as 受控知识库
    participant R as Agent Runtime
    participant T as Tool Gateway
    participant H as 本机证据助手
    participant P as 规则/模型 Provider
    participant D as MySQL

    O->>O: 读取快照、事件、诊断或异常发生记录
    O->>K: 查询同范围且已验证的有效知识
    K-->>O: 最多 3 条匹配知识
    O->>R: 提交分析任务
    R->>R: 按租户/设备排队并记录任务轨迹
    opt 需要更多本机证据
        R->>T: local_helper.search_evidence
        T->>H: 受控逻辑查询
        H-->>T: 分页、脱敏日志片段
        T-->>R: 证据页
    end
    R->>P: 发送压缩后的证据上下文
    P-->>R: 原因、建议、可信度、引用
    R->>R: 校验引用和再次脱敏
    R-->>O: 分析结果或规则回退结果
    O->>D: 保存分析记录
    O->>D: 生成知识候选
    O-->>O: 发布 analysis.ready
```

### 10.3 运行时控制

- 全局并发默认 4；
- 同一数据范围并发默认 1；
- 最大等待任务默认 256；
- 单任务默认超时 30 秒；
- 最大尝试 3 次；
- 指数退避从 0.5 秒开始，最大 8 秒，并加入抖动；
- 连续 3 次失败开启熔断，默认 30 秒后试探恢复；
- 队列按范围公平调度，单一租户不能占满全部工作线程。

任务、尝试和事件写入独立 SQLite。工具审计只记录工具名、参数键名、耗时和结果状态，不记录参数值。

### 10.4 回退策略

模型未配置、超时、队列满、运行时失败、熔断或返回引用不可信时，服务回退到确定性规则分析器。页面仍能显示基于现有证据的结论，而不是把模型故障变成监控页面不可用。

模型回答中的引用必须能映射到本次事件、诊断、异常发生记录、本机证据页或已验证知识。明确声称“编造、虚构、无证据”的输出直接丢弃并回退。输出中的密钥字面量还会再次脱敏。

## 11. 管理员追问链路

追问不是一个自由聊天窗口，而是当前运行或当前异常的证据问答。

1. 管理员在详情抽屉输入问题；
2. TOS Backend 校验当前管理员能读取该运行或异常；
3. Backend 使用 `canonicalRunKey` 或不透明异常 ID 调用 Observer 内部接口；
4. Observer 重建当前证据上下文；
5. Agent 可在权限内再取最多三页本机日志证据；
6. 输出答案、引用、时间和对应 Agent 执行轨迹；
7. SSE 通知页面刷新。

异常的前端 ID 是签名后的不透明编码，包含真实聚合键但不直接暴露范围组合。Backend 解码后仍会重新做数据范围校验。

用户已停止和业务资料不全不开放追问。待确认、系统异常和已有分析历史的记录可显示 Agent 页签。

## 12. 主动本机日志取证链路

主动日志取证是模型分析过程中按需请求的短时通道，与第 8 节一次性诊断包不同。

### 12.1 注册与轮询

Electron 本机证据助手注册：

- 来源系统、环境、设备实例；
- 当前租户和用户范围；
- 逻辑数据源 ID、组件名、能力和版本。

注册内容不包含本机真实路径。注册默认 10 分钟过期；助手定期续注册，并以最长 25 秒长轮询拉取请求。

### 12.2 受控查询

Agent Runtime 唯一可调用的本机工具是 `local_helper.search_evidence`。模型提供的来源、租户、设备、运行号和时间范围不会直接使用，Tool Gateway 用当前分析任务的可信上下文覆盖这些字段。

请求只允许组件、运行号、尝试号、步骤、关键词、时间范围、游标和页大小等逻辑条件。以下内容一律拒绝：

- 绝对或相对文件路径；
- 文件 URL、DSN、SQL；
- Shell、命令或脚本；
- Bucket、对象键、签名地址；
- 任意网络目标。

助手把逻辑组件映射到本机预配置来源，解析真实路径后再次确认它位于允许根目录内。日志轮转时游标版本失效，调用方必须重新查询，不能跨文件错读。

### 12.3 容量与生命周期

| 项目 | 默认值 |
| --- | --- |
| 单页最大行数 | 5000 |
| 单页最大证据 | 2 MiB |
| 单次调查累计 | 64 MiB |
| 提交模型前序列化 | 8 MiB，保留头尾并明确标记截断 |
| 请求 TTL | 120 秒 |
| 租约 | 45 秒 |
| 等待助手响应 | 8 秒 |
| 单助手待处理 | 64 |
| 全局待处理 | 10000 |

助手响应按请求 ID、来源、设备和范围校验。响应超限、范围不匹配、调查预算耗尽或请求过期均被拒绝。本机助手离线时返回 `helper_not_registered`、`helper_timeout` 或 `unavailable`，分析继续走已有证据和规则回退。

## 13. 本机源码复核链路

源码复核解决“云端分析只能看到运行证据，不能直接读取客户本机代码”的问题。它不属于模型工具调用，而是分析完成后的独立持久化工作流。

```mermaid
sequenceDiagram
    participant O as Run Observer
    participant J as 源码复核任务库
    participant B as TOS Backend
    participant A as 本机源码 Agent
    participant R as 本机仓库
    participant U as 管理员

    O->>O: 收到 analysis.ready / incident.analysis.ready
    O->>J: 按分析 ID 幂等创建任务
    A->>B: 使用源码 Agent Token 注册
    B->>O: 代理 repoAlias 和业务模块绑定
    A->>B: 长轮询任务
    B->>O: 受控代理轮询
    O-->>B: 租约、云端结论、证据引用
    B-->>A: 返回任务
    A->>R: 本机搜索、读取、符号定位
    A->>B: 心跳和安全进度
    B->>O: 代理心跳
    A->>B: 完成：摘要、可信度、源码引用、修复建议
    B->>O: 代理完成结果
    O->>J: 幂等完成并保存事件
    O-->>U: SSE 刷新源码复核页签
    U->>U: 审核建议；系统不自动改代码
```

### 13.1 任务创建

`AnalysisInvestigationProjector` 订阅 Observer 内部事件中心，只处理 `analysis.ready` 和 `incident.analysis.ready`。它读取已持久化的详情和分析，生成：

- 运行或异常主题引用；
- 云端分析摘要、严重度、类别、原因、建议、可信度；
- 最近最多 25 条事件或异常发生引用；
- 来源、环境、范围、模块；
- 由主题和 `analysisId` 计算的 SHA-256 幂等键。

源码通道未配置令牌时，只关闭这条可选链路，不影响事件、异常、分析、追问和知识功能。

### 13.2 状态与租约

状态为 `queued`、`leased`、`completed`、`failed`、`cancelled`。Agent 租约默认 60 秒，持续通过 heartbeat 续约；租约过期后任务可重新分配。Agent 注册默认 600 秒过期，任务最多尝试 20 次。管理员可取消失败前任务，也可重试失败或已取消任务。

完成请求按内容哈希幂等：同一任务重复提交相同结果安全成功；同一完成请求内容不同返回冲突。

### 13.3 输出合同

允许返回：

- 分析摘要和可信度；
- `approvalRequired=true` 的修复建议；
- `repoAlias`；
- 仓库内相对路径；
- 起止行号；
- 符号名；
- 对应内容的 SHA-256。

禁止返回完整源码、绝对路径、大段代码块、密钥、对象存储地址和可执行修改。进度事件中的工具名只允许 `source.search`、`source.read`、`source.symbols`。

## 14. 受控知识闭环

每次运行分析或异常分析保存成功后，Observer 尝试生成知识候选。知识写入失败不影响分析记录。

```mermaid
stateDiagram-v2
    [*] --> candidate: 分析生成候选
    candidate --> reviewed: 管理员通过
    candidate --> rejected: 管理员拒绝
    reviewed --> active: 验证通过后启用
    reviewed --> reviewed: 验证失败或待验证
    active --> stale: 版本或规则失效
    active --> superseded: 新知识替代
```

### 14.1 控制规则

- 模型不能直接写入 `active`；
- 审核、验证、启用和失效都记录操作者、时间、原因和期望版本号；
- 使用乐观并发，旧页面提交的 revision 不能覆盖新修改；
- 修订、证据和审计事件追加保存，不覆盖历史；
- 只有 `status=active` 且 `verification=passed` 的知识可进入新分析；
- 检索必须匹配数据范围、来源、环境和版本；再按指纹或“组件 + 异常类型”匹配；
- 单次分析最多引用 3 条知识；
- 知识证据只保存类型化引用，不复制原始日志、源码和路径。

## 15. 实时页面链路

### 15.1 页面结构

管理端提供三个核心视图：

- 运行：查看业务运行、结果分类、步骤、诊断、产物、Agent 分析和源码复核；
- 系统异常：查看应用异常聚合、发生记录、Agent 分析和源码复核；
- 故障知识：查看知识候选、审核、验证、启用和审计。

页面业务词统一使用“已完成、用户已停止、业务资料不全、系统异常、待确认”，不直接展示 `failureDomain`、`analysisPolicy`、`availability` 等内部编码。筛选区只应保留来源/状态、业务模块或组件、关键词等高频条件；内部范围字段由后台自动注入，不放到普通管理员页面。

### 15.2 SSE 与降级轮询

Observer 通过 `/internal/v1/stream` 发布运行、诊断、分析、异常和源码复核信号。TOS Backend 按管理员范围代理为 `/api/admin/run-observer/stream`。

前端 `useRunMonitorStream` 使用带登录态的 `EventSource`：

- 收到事件后 450 ms 合并刷新，避免连续事件造成重复请求；
- 默认 15 秒发送 keepalive；
- EventSource 不可用或断开时，每 15 秒轮询；
- 页面不可见时停止降级轮询；
- 页面明确显示“实时连接、轮询更新或已断开”，不能用假数据掩盖后端不可用。

Observer 会发布 `run.updated`、`diagnostic.received`、`analysis.ready`、`assistant.ready`、`incident.updated`、`incident.analysis.ready` 以及源码复核状态事件。前端实时 composable 已订阅 `source-investigation.updated/progress/step/completed`，并沿用 450 ms 合并刷新；SSE 正常时实时刷新列表和当前详情，断线时才回退 15 秒轮询。

### 15.3 24 小时摘要

日报按 Asia/Shanghai 的自然日 `[00:00, 次日 00:00)` 转为 UTC 查询。摘要按日期、时区、来源和租户缓存；管理员刷新时可使用 `force=true` 重建。

## 16. 模型配置链路

模型配置只允许平台管理员操作。支持：

- `rules`：纯规则模式，不向外发送证据；
- `openai-compatible`：兼容 Chat Completions 的模型服务；
- 保存前测试连接；
- DeepSeek 官方余额查询。

生产环境模型地址必须使用 HTTPS 且不能指向私网、环回、链路本地或保留地址；本地开发允许 localhost HTTP。API Key 使用 AES-256-GCM 加密后写入 MySQL，主密钥来自 base64 编码的 32 字节环境变量。页面只返回 `hasKey` 和脱敏提示，不回传明文。

配置更新采用原子切换，运行分析和异常分析共同读取当前有效配置。更新失败保留上一份可用配置。

## 17. 数据持久化

### 17.1 MySQL

| 表 | 类型 | 作用 |
| --- | --- | --- |
| `run_observer_events` | 追加 | 原始运行事件 |
| `run_observer_runs` | 投影 | 当前运行状态、范围、分类、计数 |
| `run_observer_run_key_aliases` | 兼容 | 运行唯一键迁移别名 |
| `run_observer_diagnostic_bundles` | 证据 | 脱敏诊断包 |
| `run_observer_analyses` | 追加 | 运行分析和问答结果 |
| `run_observer_daily_summaries` | 缓存 | 日报指标 |
| `run_observer_incident_events` | 追加 | 每次系统异常发生记录 |
| `run_observer_incidents` | 聚合 | 系统异常当前快照 |
| `run_observer_incident_analyses` | 追加 | 异常分析和问答结果 |
| `run_observer_model_config` | 配置 | 模型配置和加密密钥 |
| `run_observer_source_agents` | 注册 | 本机源码 Agent 在线信息 |
| `run_observer_source_agent_bindings` | 注册 | 模块与仓库别名绑定 |
| `run_observer_source_investigations` | 状态 | 源码复核任务 |
| `run_observer_source_investigation_events` | 追加 | 租约、心跳、完成和重试轨迹 |
| `run_observer_knowledge_items` | 修订 | 知识正文、状态和版本 |
| `run_observer_knowledge_evidence` | 追加 | 知识证据引用 |
| `run_observer_knowledge_events` | 追加 | 知识审核审计 |

### 17.2 SQLite

`RUN_OBSERVER_AGENT_RUNTIME_TRACE_PATH` 指向独立的 Agent 运行轨迹数据库，生产默认 `/var/lib/run-observer/agent-runtime.sqlite3`。表包括 `runtime_tasks`、`runtime_attempts` 和 `runtime_events`。

MySQL 保存业务可查询结果；SQLite 保存运行时内部轨迹。两者不能互相替代。

### 17.3 数据库迁移

迁移从 `001_initial.sql` 到 `011_partial_auto_analysis.sql`，依次加入异常聚合、模型配置、范围隔离、源码复核、受控知识、运行唯一键 v2、来源版本和分析分类。

当前迁移器不是带版本台账和 checksum 的 Flyway：`RUN_OBSERVER_INITIALIZE_SCHEMA=true` 时按文件名顺序重新执行全部 SQL，每个文件完成后独立提交；没有 `schema_migrations` 表。因此每份 SQL 都必须幂等，多副本不能并行迁移。设置为 `false` 时服务直接跳过迁移，也不自动验证表结构。生产必须先备份，再由单实例完整执行/人工核验 001–012 后启动业务流量。

## 18. 接口清单

### 18.1 TOS 对前端和 Electron 的接口

所有路径实际带 `/api` 前缀。

| 方法与路径 | 调用方 | 作用 |
| --- | --- | --- |
| `POST /api/run-observer/events` | 前端 | 上报运行事件 |
| `POST /api/run-observer/diagnostic-bundles` | 前端 / Electron | 上报诊断包 |
| `POST /api/run-observer/incidents` | 前端 / Electron | 上报系统异常 |
| `POST /api/run-observer/helpers/register` | 本机证据助手 | 注册逻辑日志来源 |
| `GET /api/run-observer/evidence-requests/poll` | 本机证据助手 | 拉取证据请求 |
| `POST /api/run-observer/evidence-responses` | 本机证据助手 | 返回证据页 |
| `GET /api/admin/run-observer/runs` | 管理端 | 运行列表 |
| `GET /api/admin/run-observer/runs/by-key/{key}` | 管理端 | 运行详情 |
| `POST /api/admin/run-observer/runs/by-key/{key}/analysis-retry` | 管理端 | 重新分析运行 |
| `POST /api/admin/run-observer/runs/by-key/{key}/assistant` | 管理端 | 运行追问 |
| `GET /api/admin/run-observer/incidents` | 管理端 | 异常列表 |
| `GET /api/admin/run-observer/incidents/{id}` | 管理端 | 异常详情 |
| `POST /api/admin/run-observer/incidents/{id}/reanalyze` | 管理端 | 重新分析异常 |
| `POST /api/admin/run-observer/incidents/{id}/assistant` | 管理端 | 异常追问 |
| `GET /api/admin/run-observer/source-investigations` | 管理端 | 源码复核任务列表 |
| `GET /api/admin/run-observer/source-investigations/{id}` | 管理端 | 源码复核详情 |
| `POST .../{id}/cancel`、`POST .../{id}/retry` | 管理端 | 取消或重试源码复核 |
| `GET /api/admin/run-observer/knowledge` | 管理端 | 知识列表 |
| `POST .../review`、`verify`、`promote`、`invalidate` | 管理端 | 审核、验证、启用、失效 |
| `GET /api/admin/run-observer/model-config` | 平台管理员 | 读取模型配置摘要 |
| `PUT /api/admin/run-observer/model-config` | 平台管理员 | 保存模型配置 |
| `POST .../model-config/test` | 平台管理员 | 测试模型连接 |
| `GET /api/admin/run-observer/daily/{date}` | 管理端 | 读取日摘要 |
| `GET /api/admin/run-observer/stream` | 管理端 | SSE 实时事件 |

源码 Agent 经独立令牌访问：

```text
POST /api/run-observer/v1/source-agents/register
GET  /api/run-observer/v1/source-investigations/poll
POST /api/run-observer/v1/source-investigations/{id}/heartbeat
POST /api/run-observer/v1/source-investigations/{id}/complete
```

### 18.2 Observer 服务接口

采集面：`/v1/events:batch`、`/v1/diagnostic-bundles`、`/v1/incidents:batch`、`/v1/helpers/register`、`/v1/evidence-requests/poll`、`/v1/evidence-responses`。

管理面：`/internal/v1/runs`、`/internal/v1/incidents`、对应详情/重试/追问接口、`/internal/v1/daily/{date}`、`/internal/v1/stream`、`/internal/v1/model-config`、`/internal/v1/knowledge/*`、`/internal/v1/source-investigations/*`。

源码 Agent 面：`/v1/source-agents/register`、`/v1/source-investigations/poll`、心跳和完成接口。`/healthz` 不需要令牌；API 文档端点在生产应用中关闭。

## 19. 安全控制

1. 所有外部结构使用严格 Pydantic 合同和长度限制，额外字段按合同规则拒绝或丢弃。
2. 采集面、管理面和源码 Agent 面使用不同令牌。
3. TOS Backend 校验运行归属并覆盖范围字段。
4. 日志和异常在采集端及服务端双重脱敏。
5. Observer 不保存业务文件内容和对象存储内部地址。
6. Agent 工具使用能力白名单，云端当前只有受控日志搜索和已启用知识检索；无 Shell、任意文件、任意网络和写入权限。
7. 源码复核只返回相对引用和哈希，修复建议必须人工审批。
8. 模型密钥加密保存，管理 API 不回传明文。
9. 每个批次、单项和请求体都有上限，避免证据放大和内存耗尽。
10. 容器只读运行、丢弃 Linux capabilities、启用 `no-new-privileges`，临时目录 `noexec,nosuid`。

## 20. 失败与降级矩阵

| 故障 | 对业务运行的影响 | 监控行为 | 恢复方式 |
| --- | --- | --- | --- |
| Observer 不可达 | 无 | fail-open；Electron 诊断/异常/Evidence 可入 outbox，普通浏览器运行事件可能丢失；页面显示断开 | 服务恢复后补发可恢复队列并刷新 |
| MySQL 不可达 | 无 | 采集/查询返回错误；若是启动后断开，`/healthz` 可能仍为 ready | 修复数据库连接并重启，另用真实列表探针监控 |
| 模型未配置 | 无 | 使用规则分析器 | 配置并测试模型后重试分析 |
| 模型超时或 5xx | 无 | 运行时重试、熔断、规则回退 | 恢复模型；管理员重新分析 |
| Agent 队列满 | 无 | 拒绝新模型任务并规则回退 | 扩容并发或降低输入频率 |
| 本机证据助手离线 | 无 | 使用已有事件和诊断分析 | 助手重新注册；管理员重试 |
| 诊断包晚到 | 无 | 保存后再次分析允许自动分析的运行 | 无需人工处理 |
| SSE 断开 | 无 | 页面切换为 15 秒可见轮询 | 连接恢复后自动回实时 |
| 源码 Agent 离线 | 无 | 任务保持 queued，租约过期可重派 | Agent 注册并轮询 |
| 源码复核失败 | 无 | 保存失败原因和事件 | 管理员点击重试 |
| 知识写入失败 | 无 | 分析结果仍保存 | 修复知识存储后重新捕获/审核 |

## 21. 部署与启动顺序

生产通过 `deploy/run-observer.compose.yml` 叠加到服务器私有 Compose：

- Observer 仅在共享 Docker 网络暴露 `8090`，不映射公网端口；
- TOS Backend 使用服务名访问 `http://run-observer:8090`；
- 健康检查读取 `/healthz` 的 `ready`；
- Agent SQLite 使用持久卷 `run-observer-runtime`；
- MySQL 数据保存在独立 `tos_run_observer` 数据库；
- `rules` 是安全默认分析器；
- 三类令牌和 AES 主密钥只能保存在服务器私有环境文件。

Observer 启动顺序：

1. 校验令牌和加密配置；
2. 初始化 MySQL 存储和迁移；
3. 初始化模型配置、知识库和源码复核仓库；
4. 启动 Agent Runtime 和 ObserverService；
5. 配置源码 Agent 令牌时，启动分析到源码复核的投影器；
6. 健康检查通过后，TOS Backend 开始代理流量。

关闭顺序相反，先停止投影和接收新任务，再关闭运行时、存储和 HTTP 客户端。

## 22. 运维排障顺序

### 22.1 页面显示“数据读取失败”

1. 请求 TOS Backend 健康接口，确认登录态有效；
2. 检查 `GET /api/admin/run-observer/runs` 的 HTTP 状态；
3. 检查 TOS Backend 的 `RUN_OBSERVER_URL` 和内部令牌；
4. 在 Backend 容器内访问 `http://run-observer:8090/healthz`；
5. 检查 Observer MySQL 连接和迁移；
6. 不要先排查模型。列表读取不依赖模型服务。

### 22.2 运行有记录但没有分析

1. 查看 `outcomeCategory` 和 `analysisPolicy`；
2. 用户停止、业务资料不全和成功记录没有自动分析是预期行为；
3. 待确认和系统异常应为 `automatic`；
4. 查看 `run_observer_analyses` 是否已有规则回退结果；
5. 查看 Agent SQLite 的任务、尝试和失败事件；
6. 检查模型配置测试、队列上限和熔断状态；
7. 检查诊断是否在终态后晚到并重新触发。

### 22.3 追问显示依赖服务或网络不可用

1. 先确认 Observer 自身可用；
2. 检查 Agent 运行轨迹中的 Provider 状态；
3. 测试当前模型配置，确认 endpoint、模型名和 API Key；
4. 检查模型地址是否被 SSRF 校验拒绝；
5. 如果问题需要本机日志，检查证据助手注册、设备实例和租户范围是否一致；
6. 助手离线时应返回可理解的“本机证据暂不可用”，同时保留已有证据回答。

### 22.4 源码复核长期排队

1. 确认源码 Agent Token 已配置；
2. 查看 Agent 注册是否在 600 秒 TTL 内；
3. 检查绑定的 source/environment/scope/module 是否匹配任务；
4. 查看租约和 heartbeat；
5. 租约过期应重新入队，超过最大尝试后管理员手工重试；
6. 检查完成内容是否违反绝对路径、源码正文或秘密字段限制。

## 23. 测试与验收基线

至少覆盖以下场景：

- 同事件重复发送幂等，相同 ID 不同内容冲突；
- 两台设备同一 runId 生成不同 canonicalRunKey；
- 用户点击停止：页面显示“用户已停止”，无诊断包、无模型任务；
- 完成 8/10 且缺少 2 条业务资料：显示“业务资料不全 8/10”，无模型任务；
- 缺少 2 条同时 HTTP 503：显示“系统异常”，生成诊断并自动分析；
- 仅有 `run.partial` 且无明确证据：显示“待确认”并自动分析；
- 模型引用不存在：丢弃答案并使用规则回退；
- 本机证据请求包含 path、SQL 或 command：合同拒绝；
- 不同租户不能查询、追问或重试对方记录；
- SSE 断开后切换轮询，恢复后回到实时；
- 源码 Agent 重复完成相同内容幂等，不同内容冲突；
- 未审核或验证失败的知识不能进入分析上下文；
- Observer、模型和本机助手分别断开时，业务任务均不被监控异常中断。

当前相关自动化测试分布在：

- `run-observer/tests/`：合同、投影、分类、分析、知识、源码复核、Agent Runtime；
- `tms-backend/tests/test_run_observer_*.py`：身份代理、范围校验、接口整形和异常上报；
- `tms-frontend/src/shared/observability/*.test.ts`：事件、诊断和异常桥；
- `tms-frontend/src/admin/pages/run-monitor/**/*.test.ts`：页面模型、实时刷新、详情和 Agent 轨迹；
- `tms-electron-app/scripts/run-observer-*.test.*`：本机诊断边界和证据助手。

## 24. 代码索引

| 关注点 | 入口文件 |
| --- | --- |
| Observer 组装和生命周期 | `run-observer/app/main.py` |
| HTTP 接口 | `run-observer/app/api.py` |
| 运行/异常业务编排 | `run-observer/app/service.py` |
| 运行投影 | `run-observer/app/projection.py` |
| 结果分类与过滤 | `run-observer/app/analysis_policy.py` |
| 事件和诊断合同 | `run-observer/app/contracts.py` |
| 异常合同和范围 | `run-observer/app/incident_contracts.py`、`incident_scope.py` |
| 分析器与模型适配 | `run-observer/app/analyzer.py`、`incident_analyzer.py`、`agent_provider.py` |
| Agent Runtime | `run-observer/agent_runtime/` |
| 主动本机日志取证 | `run-observer/app/evidence_broker.py`、`evidence_contracts.py`、`read_tools.py` |
| 源码复核 | `run-observer/app/source_investigation/` |
| 受控知识 | `run-observer/app/knowledge/` |
| 模型配置 | `run-observer/app/model_config/` |
| MySQL 存储与迁移 | `run-observer/app/store.py`、`run-observer/migrations/` |
| TOS 代理接口 | `tms-backend/api/run_observer_api.py` |
| TOS Observer 客户端 | `tms-backend/modules/run_observer_bridge/client.py` |
| Backend 异常上报 | `tms-backend/modules/run_observer_bridge/incident_reporter.py` |
| 前端运行桥 | `tms-frontend/src/shared/observability/runObserverBridge.ts` |
| 前端异常桥 | `tms-frontend/src/shared/observability/systemIncidentBridge.ts` |
| 管理页面 | `tms-frontend/src/admin/pages/run-monitor/` |
| Electron 诊断和异常 | `tms-electron-app/main-simple.js`、`preload.js` |
| Electron 本机证据助手 | `tms-electron-app/run-observer-helper/` |
| 部署 | `deploy/run-observer.compose.yml`、`deploy/run-observer.env.example` |

## 25. 当前限制与后续加固

1. Portal 异常代理已经把三项分类元数据转发给 Observer，并有代理合同测试；新增生产者仍必须遵守相同分类合同。
2. 本机证据 Broker 当前使用进程内队列。Observer 重启后未完成的主动请求会过期，由分析重试重新发起；若未来要求跨重启续查，应改为持久化请求队列。
3. Agent Runtime 轨迹存储在单实例 SQLite。横向扩容时每个实例各有轨迹文件，需通过实例标识汇总，或迁移到共享轨迹存储。
4. 异常状态目前主要使用 `open`，在增加“处理中、已解决、忽略”操作前，不应在页面提供没有后端审计接口的假筛选项。
5. 源码复核只产生建议，不能自动应用补丁。这是安全边界，不应通过前端快捷操作绕过审批。
6. TOS 模型配置入口在前端只向平台管理员展示，但 Backend 当前主要依据全局 `DataScope` 判定。若部署中的租户管理员也可能取得全局范围，必须再增加显式 `PLATFORM_ADMIN` 角色校验。
7. TOS 的 Helper 注册和请求租约目前是进程内状态。单 Backend 实例工作正常；多实例负载均衡必须使用粘性会话，或把注册与租约迁移到共享存储。
8. LuenThai Desktop 的模块提示文案已与合同统一：必须填写至少一个显式逻辑模块，例如 `orders` 或 `shipping.v2`；`*`、空列表和文件系统路径均被拒绝。
9. 普通运行事件没有持久化 Outbox，断网期间可能永久缺失开始、步骤或终态事件。
10. 源码复核使用 EventHub 即时投影，并每 30 秒幂等扫描最近 200 条持久分析补投；窗口可调至 2000。它能恢复重启和队列溢出，但还不是跨仓储原子 Outbox。
11. 事件追加与快照更新不是一个数据库事务，极端崩溃窗口可能留下陈旧运行投影，当前没有运行事件 replay 修复器。
12. 诊断包只有过期时间，没有内置定时物理清理任务；必须配置外部维护作业。
13. 生产 Source Agent 使用的 `lsa1` 凭据目前没有单凭据撤销表；单 Agent 正常依赖短有效期和轮换，全量紧急撤销需轮换服务端签名根密钥。

以上限制不影响当前运行事件、分类、自动分析、追问、日志取证、源码复核和知识审核的主链路，但应作为生产扩容和安全验收的必查项。

---

# 第二部分：字段级 API 与实施参考

## 26. 实施状态和交付边界

### 26.1 当前已经落地

| 能力 | 状态 | 主要落点 |
| --- | --- | --- |
| 独立 Run Observer 容器 | 已实现 | `run-observer/`、`deploy/run-observer.compose.yml` |
| 运行事件、投影、日报 | 已实现 | `run-observer/app/contracts.py`、`projection.py`、`service.py` |
| 系统异常聚合与分析 | 已实现 | `incident_contracts.py`、`incident_scope.py`、`incident_analyzer.py` |
| Agent Runtime 与全过程 Trace | 已实现 | `run-observer/agent_runtime/`、`app/trace_view.py` |
| 本机日志按需取证 | 已实现 | Observer Evidence Broker + Electron Helper |
| 模型配置弹窗与动态切换 | 已实现 | Observer `model_config/` + TOS 管理页面 |
| 管理员证据问答 | 已实现 | Run/Incident Assistant API + `RunAiPanel.vue` |
| LuenThai 本机源码复核 | 已实现 | Observer Job Broker + LuenThai `source_diagnostics` 插件 |
| 受控故障知识闭环 | 已实现 | Observer `knowledge/` + TOS 故障知识视图 |
| 本机和服务器可选启动 | 已实现 | `scripts/local/` + Docker Overlay |
| Incident 状态处置 | 仅查询预留 | 当前记录均为 `open`，尚无带审计的状态变更 API |
| Portal 分类元数据服务端转发 | 已实现 | Backend 透传三项分类字段并有合同测试，见 33.3 |

### 26.2 明确没有做

- 没有把 Observer 写进 TOS 业务模块内部；两者只通过 HTTP 合同通信。
- 没有让云端模型任意读取用户磁盘、任意 URL、数据库、Shell 或对象存储。
- 没有复制业务结果文件；只保存 `artifactRef`、文件 ID 或安全下载路径。
- 没有让 LuenThai Agent 自动应用代码修改、提交 Git 或部署。
- 没有把普通聊天历史直接当长期知识；只有经审核和验证的知识条目可复用。
- 本次文档增强没有部署服务器，也没有提交 Git。

### 26.3 核心目录

```text
TOS/
├─ run-observer/                       独立 FastAPI 服务、Agent Runtime、迁移、SDK、测试
├─ tms-backend/
│  ├─ api/run_observer_api.py          TOS 稳定代理
│  ├─ api/run_observer_knowledge_api.py
│  └─ modules/run_observer_bridge/     Client、DTO、范围、异常、Trace 安全投影
├─ tms-frontend/src/admin/pages/run-monitor/
│  ├─ RunMonitorPage.vue               仅页面编排
│  ├─ components/                      列表、抽屉、对话、Trace、模型、知识
│  └─ composables/                     各域状态和实时刷新
├─ tms-electron-app/run-observer-helper/
│  ├─ registry.mjs                     逻辑来源注册
│  ├─ collector.mjs                    流式读取、分页、脱敏
│  ├─ outbox.mjs                       原子离线队列
│  ├─ transport.mjs                    TOS HTTP 传输
│  └─ poller.mjs                       长轮询、退避、重注册
└─ deploy/run-observer.compose.yml     可选 Docker Overlay

hermes-agent/
├─ plugins/source_diagnostics/         独立 Python 插件、SQLite、只读工具、Dashboard API
└─ apps/desktop/src/plugins/source-diagnostics/
                                        常驻侧栏、三栏页面、连接配置弹窗
```

## 27. API 公共约定

### 27.1 三层 Base URL

| 层 | 示例 Base URL | 谁可以访问 |
| --- | --- | --- |
| TOS 浏览器/Portal | `https://tos.example.com/tos/desktop-api/api` | 已登录用户或管理员 |
| TOS 源码 Agent 代理 | `https://tos.example.com/tos/desktop-api/api/run-observer` | 持 `lsa1` 限权凭据的 LuenThai Agent |
| Observer 容器内网 | `http://run-observer:8090` | TOS Backend；禁止浏览器直连 |
| LuenThai 本机插件 | `/api/plugins/source-diagnostics` | LuenThai Desktop 已认证会话 |

文档中的 TOS 路径都包含 `/api`。Observer 路径不带 TOS 的 `/api` 前缀。

### 27.2 内容类型与时间

- 普通请求：`Content-Type: application/json; charset=utf-8`。
- SSE：`Content-Type: text/event-stream`。
- 时间字段：带时区的 ISO-8601；进入 Observer 后统一保存 UTC。
- 日报日期：`YYYY-MM-DD`，边界固定为 `Asia/Shanghai` 的 `[00:00, 次日 00:00)`。
- 所有分页从 1 开始；管理列表 `pageSize` 范围通常为 1–100。

### 27.3 ID 使用规则

| ID | 是否可由客户端生成 | 用途 |
| --- | --- | --- |
| `eventId` | 是，应全局唯一 | 事件幂等 |
| `runId` | 是，展示 ID，可重复 | 用户可见的运行号 |
| `canonicalRunKey` | 否 | 服务端真正运行身份，64 位小写 SHA-256 |
| `incidentId` | 生产者生成 | 单次异常幂等 |
| TOS `incident_id` | 否 | 签名不透明聚合 ID，格式 `i2.payload.hmac` |
| `bundleId` | 是，应全局唯一 | 诊断包幂等 |
| `requestId` | Observer 生成 | 本机证据请求租约与响应幂等 |
| `jobId` / `leaseId` | Observer 生成 | 源码复核任务与当前租约 |
| `itemId` / `revision` | Observer 生成 | 故障知识和乐观并发 |

### 27.4 鉴权矩阵

| 接口组 | TOS 侧鉴权 | Observer 侧鉴权 |
| --- | --- | --- |
| Portal 事件/诊断/异常/Helper | 登录态 + `tos.portal.use` + 可信 DataScope | Ingest Token |
| 管理查询/问答/知识 | 登录态 + `iam.user.manage` + 可信 DataScope | Internal Token |
| 模型配置 | UI 要求平台管理员；Backend 当前要求全局范围 | Internal Token |
| LuenThai 源码 Agent | `lsa1` Bearer 凭据；TOS 先验签和检查 allowlist | Observer 再验签；生产拒绝根密钥直用 |
| `/healthz` | 无 | 无 |

浏览器请求体中的 `tenantId`、`ownerUserId`、`sourceSystem` 和 `environment` 不能提升权限。TOS Backend 必须用认证上下文覆盖它们。

### 27.5 通用错误语义

| HTTP | 含义 | 客户端处理 |
| --- | --- | --- |
| 400 | 参数组合、内容长度或模型配置不合法 | 修正请求；不要自动重试 |
| 401 | Token 缺失或错误 | 重新认证或修复服务令牌 |
| 403 | 来源系统或角色不允许 | 不重试；检查权限/绑定 |
| 404 | 当前范围内资源不存在 | 当作不可见，避免泄露跨租户资源 |
| 409 | 幂等冲突、歧义 ID、状态机或租约冲突 | 读取最新资源后决定重试 |
| 413 | 请求或证据页超出容量 | 减小批次/分页 |
| 422 | DTO 字段校验失败 | 修正字段和值域 |
| 428 | TOS 知识状态变更缺少 `If-Match` | 带最新 revision 重发 |
| 429 | Incident 生产者超过限流 | 按退避策略重试 |
| 503 | Observer、模型配置或可选通道不可用 | 业务 fail-open；监控延迟恢复 |

Observer Token 失败统一返回：

```json
{"detail":"Invalid Run Observer token"}
```

TOS Bridge 不把 Observer 内部错误正文原样返回浏览器：400/422 归一为 400，409 保留为 409，网络和其他上游错误归一为可理解的 503。

## 28. TOS Portal 与 Electron 详细 API

这些接口面向已登录业务账号和本机小助手。生产环境由 `require_portal_data_scope` 强制登录身份、`tos.portal.use` 权限和租户范围。

### 28.1 上报运行事件

```http
POST /api/run-observer/events
```

请求：

```json
{
  "eventId": "evt-uuid",
  "runId": "display-run-001",
  "moduleId": "shipping",
  "attemptId": "attempt-1",
  "instanceId": "desktop-device-id",
  "sequence": 4,
  "type": "run.step.finished",
  "occurredAt": "2026-08-13T09:20:10+08:00",
  "payload": {
    "stepId": "download-order",
    "status": "succeeded"
  },
  "trigger": "manual"
}
```

校验与重写：

- `runId`、`instanceId` 必填，最长 128；`sequence >= 0`。
- `type` 只能使用第 6.2 节白名单。
- Backend 先确认本地运行记录属于当前用户。
- `source.system`、`source.environment`、`source.version`、范围和可信模块由 Backend 重建。
- 成功响应透传 Observer 的 `{ok, accepted, duplicates, runs}` 摘要。

### 28.2 上报诊断包

```http
POST /api/run-observer/diagnostic-bundles
```

Backend 接收体最大 300 KiB，Observer 合同上限 256 KiB。请求必须包含 `source` 和 `run`；Backend 只从客户端保留 `instanceId`、版本和安全运行引用，并用认证 DataScope 覆盖 scope。

```json
{
  "schemaVersion": "1.0",
  "bundleId": "diag-uuid",
  "source": {"instanceId":"desktop-device-id","version":"1.2.3"},
  "run": {
    "runId": "display-run-001",
    "attemptId": "attempt-1",
    "trigger": "manual"
  },
  "capturedAt": "2026-08-13T09:21:00+08:00",
  "trigger": "failed",
  "helperVersion": "1.0.0",
  "steps": [],
  "logs": [],
  "artifacts": [],
  "error": {},
  "context": {},
  "truncated": false
}
```

`trigger` 只允许 `failed|partial|interrupted|manual`。同一 `bundleId` 同内容重复按成功处理；同 ID 不同内容返回 409。

### 28.3 上报系统异常

```http
POST /api/run-observer/incidents
```

```json
{
  "schemaVersion": "1.0",
  "incidentId": "incident-uuid",
  "source": {"instanceId":"desktop-device-id","version":"1.2.3"},
  "occurredAt": "2026-08-13T09:22:00+08:00",
  "type": "renderer.api.error",
  "component": "renderer",
  "severity": "error",
  "fingerprint": "可空或64位SHA256",
  "summary": "请求失败",
  "initiator": "system",
  "failureDomain": "technical",
  "completionReason": "service_unavailable",
  "details": {
    "name": "HttpError",
    "message": "Request failed",
    "stack": "已脱敏摘要",
    "reason": "upstream_503",
    "exitCode": null
  }
}
```

Backend DTO 会校验并继续转发 `initiator`、`failureDomain`、`completionReason`；`details` 只保留 `name/message/stack/reason/exitCode`。分类字段不再依赖前端过滤才能到达 Observer。

### 28.4 注册本机证据助手

```http
POST /api/run-observer/helpers/register
```

```json
{
  "instanceId": "desktop-device-id",
  "helperVersion": "1.0.0",
  "capabilities": {"cursor":true},
  "logicalSources": [
    {
      "sourceId": "automation-log",
      "kind": "log",
      "component": "shipping",
      "label": "Shipping execution log",
      "capabilities": ["cursor","time-range"]
    }
  ]
}
```

注册只包含逻辑来源，不得包含路径。`logicalSources <= 128`，capability 键不超过 64 个。

### 28.5 轮询和返回本机证据

```http
GET /api/run-observer/evidence-requests/poll?instanceId=desktop-device-id&waitSeconds=25
POST /api/run-observer/evidence-responses
```

轮询一次最多返回 20 个请求。响应页最多 5000 行/2 MiB：

```json
{
  "requestId": "evidence-request-id",
  "status": "fulfilled",
  "reason": "",
  "nextCursor": "opaque-next",
  "previousCursor": "opaque-previous",
  "hasMore": true,
  "returnedBytes": 18234,
  "evidence": {
    "source": {"sourceId":"automation-log","component":"shipping"},
    "lines": [
      {"lineNumber":1201,"level":"error","message":"[redacted]","sourceId":"automation-log"}
    ],
    "refs": [],
    "sourceTruncated": false
  }
}
```

`status` 为 `fulfilled|unavailable|denied|failed`。`refs` 当前必须为空，防止助手把本机路径变成引用上传。注册、请求租约和 owner 均按登录范围隔离；错 owner、过期租约或注册丢失返回 409。

### 28.6 Electron 离线恢复合同

| Outbox | 单项上限 | 数量/总量 | 刷新行为 |
| --- | --- | --- | --- |
| 诊断包 | 256 KiB | 100 件 / 16 MiB | 每批最多 10，成功 ACK 后删除 |
| 全局 Incident | 32 KiB | 200 件 / 4 MiB | 每 30 秒最多 10；fatal 下次启动重放 |
| Evidence Response | 约 2.304 MiB | 64 件 / 64 MiB | 网络失败保留；陈旧租约 409 终态 ACK |

所有 Outbox 使用临时文件加原子重命名。坏 JSON 会隔离/清理，不能永久堵住后续队列。Helper 检测到 TOS 重启造成的注册丢失 409 时立即重新注册。

## 29. TOS 管理员详细 API

生产环境统一要求 `iam.user.manage`。租户管理员的范围由 Backend 强制覆盖；越权详情统一表现为 404。

### 29.1 运行列表和详情

```http
GET /api/admin/run-observer/runs?page=1&pageSize=20
    &status=failed&sourceSystem=tos&moduleId=shipping
    &keyword=order&dateFrom=2026-08-13T00:00:00%2B08:00
    &dateTo=2026-08-14T00:00:00%2B08:00

GET /api/admin/run-observer/runs/by-key/{canonicalRunKey}
GET /api/admin/run-observer/runs/{sourceSystem}/{environment}/{runId}
```

推荐始终使用 by-key。旧三段接口只在唯一命中时兼容，多条匹配返回 409。

详情稳定结构：

```json
{
  "ok": true,
  "run": {},
  "events": [],
  "diagnostics": [],
  "analyses": [],
  "agentTraces": []
}
```

重分析和追问：

```http
POST /api/admin/run-observer/runs/by-key/{canonicalRunKey}/analysis-retry
POST /api/admin/run-observer/runs/by-key/{canonicalRunKey}/assistant
Content-Type: application/json

{"question":"这次失败最可能发生在哪一步？"}
```

问题长度 1–2000。只有允许 AI 的运行可重分析/追问；用户停止、业务资料不全等返回 409。

### 29.2 系统异常

```http
GET /api/admin/run-observer/incidents?page=1&pageSize=20
    &status=open&severity=error&component=renderer
    &kind=renderer.api.error&keyword=503

GET  /api/admin/run-observer/incidents/{opaqueIncidentId}
POST /api/admin/run-observer/incidents/{opaqueIncidentId}/reanalyze
POST /api/admin/run-observer/incidents/{opaqueIncidentId}/assistant
```

`opaqueIncidentId` 是包含来源、环境、scope 和 fingerprint 的 HMAC 签名 `i2` 编码。无效签名、错误租户或被篡改 ID 均返回 404。当前只有 `open` 是可达状态；前端已隐藏尚未实现 mutation 的 `investigating/resolved/ignored`。

### 29.3 日报和 SSE

```http
GET /api/admin/run-observer/daily/2026-08-13?sourceSystem=tos&force=false
GET /api/admin/run-observer/stream?sourceSystem=tos
```

SSE 响应带 `Cache-Control: no-cache` 和 `X-Accel-Buffering: no`。连接正常时前端不再同时执行 15 秒轮询；断开时才启用可见页面轮询。

### 29.4 模型配置

```http
GET  /api/admin/run-observer/model-config
PUT  /api/admin/run-observer/model-config
POST /api/admin/run-observer/model-config/test
POST /api/admin/run-observer/model-config/deepseek-balance
```

```json
{
  "provider": "openai-compatible",
  "endpoint": "https://api.example.com/v1/chat/completions",
  "model": "model-name",
  "timeoutSeconds": 12,
  "apiKey": "仅更新/测试时可选提交",
  "clearApiKey": false
}
```

`apiKey` 与 `clearApiKey=true` 互斥。不提交 key 时保留已有密文；响应仅返回 `configured/hasApiKey/keyHint` 等摘要。DeepSeek 余额接口只读取官方 `https://api.deepseek.com/user/balance`，不持久化临时凭据。

### 29.5 源码复核管理

```http
GET  /api/admin/run-observer/source-investigations
GET  /api/admin/run-observer/source-investigations/{jobId}
POST /api/admin/run-observer/source-investigations/{jobId}/cancel
POST /api/admin/run-observer/source-investigations/{jobId}/retry
```

列表支持 `sourceSystem/environment/module/status/subjectKind/runId/canonicalRunKey/incidentId/fingerprint/dateFrom/dateTo`。按 canonical key 或不透明 Incident ID 查询前，Backend 会读取可信资源并派生 scope，浏览器不能自行指定跨租户范围。

### 29.6 故障知识管理

Prefix：`/api/admin/run-observer/knowledge`

| 方法 | 子路径 | 用途 |
| --- | --- | --- |
| GET | `` | 列表 |
| POST | `/search` | active 知识精确/结构检索 |
| GET | `/{itemId}` | 详情、证据和审计轨迹 |
| POST | `/{itemId}/review` | approve/reject |
| POST | `/{itemId}/verify` | passed/failed |
| POST | `/{itemId}/promote` | reviewed+passed → active |
| POST | `/{itemId}/invalidate` | active → stale/superseded |

所有状态变更必须带：

```http
If-Match: "{currentRevision}"
```

缺失返回 428，格式错误返回 400，版本过期返回 409。TOS Backend 会把可信不可变 `user_id` 作为 actor，并再次核对 Observer 返回的 `itemId` 与 scope。

## 30. Run Observer 原生 API

本节面向维护 Observer、编写其他系统 SDK 或排查 TOS Bridge 的开发人员。浏览器和普通业务客户端不应直连这些地址。

### 30.1 健康检查

```http
GET /healthz
```

```json
{
  "ok": true,
  "ready": true,
  "service": "run-observer",
  "version": "0.1.0"
}
```

`ready=true` 只表示启动阶段已完成 MySQL 初始化、服务装配和 Agent Runtime 启动。它不是持续数据库探针；服务启动后 MySQL 断开不会自动把 `ready` 改为 `false`。生产监控还应执行一个有界的管理员列表查询，并监控 MySQL 连接池。

### 30.2 Ingest 接入接口

统一请求头：

```http
Authorization: Bearer ${RUN_OBSERVER_INGEST_TOKEN}
Content-Type: application/json
```

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| POST | `/v1/events:batch` | 批量写入运行事件 |
| POST | `/v1/diagnostic-bundles` | 写入一次失败诊断包 |
| POST | `/v1/incidents:batch` | 批量写入系统异常 |
| POST | `/v1/helpers/register` | 注册本机证据助手 |
| GET | `/v1/evidence-requests/poll` | 长轮询取证请求 |
| POST | `/v1/evidence-responses` | 返回分页证据 |

若设置 `RUN_OBSERVER_INGEST_SOURCE_SYSTEM`，上述请求中的 `source.system` 必须一致，否则返回 403。一个 Token 不应同时授予多个互不信任的来源系统。

### 30.3 Internal 管理接口

统一请求头：

```http
Authorization: Bearer ${RUN_OBSERVER_INTERNAL_TOKEN}
```

| 方法 | 路径 |
| --- | --- |
| GET | `/internal/v1/runs` |
| GET | `/internal/v1/runs/{source}/{environment}/{runId}` |
| GET | `/internal/v1/runs/by-key/{canonicalRunKey}` |
| POST | `/internal/v1/runs/{source}/{environment}/{runId}/analysis:retry` |
| POST | `/internal/v1/runs/by-key/{canonicalRunKey}/analysis:retry` |
| POST | `/internal/v1/runs/{source}/{environment}/{runId}/assistant:answer` |
| POST | `/internal/v1/runs/by-key/{canonicalRunKey}/assistant:answer` |
| GET | `/internal/v1/incidents` |
| GET | `/internal/v1/incidents/{source}/{environment}/{scopeKind}/{scopeId}/{fingerprint}` |
| POST | 上述 Incident 路径 + `/analysis:retry` |
| POST | 上述 Incident 路径 + `/assistant:answer` |
| GET | `/internal/v1/daily/{YYYY-MM-DD}` |
| GET | `/internal/v1/stream` |
| GET | `/internal/v1/model-config` |
| PUT | `/internal/v1/model-config` |
| POST | `/internal/v1/model-config:test` |
| POST | `/internal/v1/model-config/deepseek-balance` |

源码调查和知识接口分别列在 30.4、30.5。Internal Token 是服务间管理凭据，不等价于最终用户权限。TOS Backend 必须先完成管理员鉴权和 DataScope 收敛，才能调用该通道。

### 30.4 Source Agent 接口

生产 Agent 通道使用服务端签发的限权凭据：

```http
Authorization: Bearer lsa1.<payload>.<signature>
```

| 方法 | 路径 | 调用方 |
| --- | --- | --- |
| POST | `/v1/source-agents/register` | LuenThai Agent |
| GET | `/v1/source-investigations/poll` | LuenThai Agent |
| POST | `/v1/source-investigations/{jobId}/heartbeat` | LuenThai Agent |
| POST | `/v1/source-investigations/{jobId}/complete` | LuenThai Agent |
| POST | `/internal/v1/source-investigations` | 管理/自动 projector |
| POST | `/internal/v1/source-investigations:project-run` | 从持久化 Run Analysis 可信补投 |
| POST | `/internal/v1/source-investigations:project-incident` | 从持久化 Incident Analysis 可信补投 |
| GET | `/internal/v1/source-investigations` | 管理端 |
| GET | `/internal/v1/source-investigations/{jobId}` | 管理端 |
| POST | `/internal/v1/source-investigations/{jobId}/cancel` | 管理端 |
| POST | `/internal/v1/source-investigations/{jobId}/retry` | 管理端 |

应用代码允许 Source Agent 根密钥为空，此时 Agent 接口返回 503，表示能力关闭；但当前标准服务器 overlay 使用 `${RUN_OBSERVER_SOURCE_AGENT_TOKEN:?required}`，因此标准 TOS 部署实际上要求配置签名根密钥。生产客户端直接拿根密钥调用会被拒绝，必须使用服务端签发的 `lsa1` 凭据。旧共享 Token 仅在 `local/test/testing/dev/development` 兼容。

### 30.5 受控故障知识接口

Prefix：`/internal/v1/knowledge`

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| POST | `/candidates` | 幂等创建候选知识 |
| GET | `` | 分页查询 |
| POST | `/search` | 供 Agent 使用的精确/结构检索 |
| GET | `/{source}/{environment}/{scopeKind}/{scopeId}/{itemId}` | 详情 |
| POST | 上述详情路径 + `/review` | 审核 |
| POST | 上述详情路径 + `/verify` | 验证 |
| POST | 上述详情路径 + `/promote` | 启用 |
| POST | 上述详情路径 + `/invalidate` | 失效/替代 |

Observer 原生 mutation 使用 body 中的 `expectedRevision`。TOS 稳定 API 把浏览器的 `If-Match` 解析为 revision 后再调用此接口。

## 31. 运行事件合同、状态机与幂等

### 31.1 原生事件结构

```json
{
  "schemaVersion": "1.0",
  "eventId": "01J...",
  "source": {
    "system": "tos",
    "instanceId": "desktop-machine-id",
    "environment": "production",
    "version": "2026.8.13"
  },
  "run": {
    "runId": "producer-run-id",
    "moduleId": "shipping",
    "attemptId": "attempt-1",
    "batchId": "",
    "parentRunId": "",
    "trigger": "manual"
  },
  "scope": {
    "tenantId": "tenant-a",
    "organizationId": "factory-a",
    "ownerUserId": "user-a",
    "ownerName": "用户A"
  },
  "sequence": 1,
  "type": "run.started",
  "occurredAt": "2026-08-13T09:00:00+08:00",
  "payload": {},
  "extensions": {}
}
```

约束：

- `occurredAt` 必须包含时区。
- schema 单批最多 500 条；运行配置默认最多 100 条。
- 默认请求体上限 256 KiB，可配置上限 1 MiB。
- 单条 `payload` 最大 32 KiB，`extensions` 最大 16 KiB。
- 日志消息最大 4 KiB。
- artifact 会递归拒绝 `bucket`、`objectKey`、`signedUrl`、`presignedUrl` 等内部存储定位信息；只能提交不透明业务引用。

响应：

```json
{
  "ok": true,
  "accepted": 2,
  "duplicates": 1,
  "runs": [
    {"runId":"...","canonicalRunKey":"64位小写十六进制","status":"running"}
  ]
}
```

### 31.2 事件类型

| 类别 | 事件 |
| --- | --- |
| 生命周期 | `run.started`、`run.resumed`、`run.succeeded`、`run.partial`、`run.failed`、`run.interrupted`、`run.canceled` |
| 步骤 | `step.started`、`step.finished` |
| 过程 | `run.progress`、`run.heartbeat`、`run.log` |
| 结果 | `run.artifact` |

TOS Portal API 使用较短别名，例如 `started`、`failed`；Backend 在可信代理层统一转换为原生类型。

### 31.3 运行状态机

```text
未创建 ── run.started ──> running
running ── run.succeeded ─> success
running ── run.partial ───> partial
running ── run.failed ────> failed
running ── run.interrupted > interrupted
running ── run.canceled ──> canceled

partial / failed / interrupted
   └─ 更高 sequence 的 run.resumed ──> running
```

终态之后：

- 允许补交 `run.artifact`、`run.log`、`run.heartbeat` 和 `step.finished`。
- 只有更高 sequence 的 `run.resumed` 能重新打开可恢复终态。
- 不允许把一个终态直接改成另一个终态；冲突返回 409。
- 低于当前 sequence 的非 side-event 不再改变运行快照。

### 31.4 幂等和批量重试

- 同一 `eventId` + 完全相同内容：视为 duplicate，安全成功。
- 同一 `eventId` + 不同内容：409。
- 批量写入不是数据库意义上的全有或全无；前面的事件可能已成功，后面的事件才冲突。
- 客户端遇到网络不确定性时，应以相同 `eventId` 重发整批；服务端会自动跳过已成功的同体事件。
- 不得在重试时重新生成 eventId，否则会产生重复业务事件。

当前一个事件的 append-only 落库与运行 snapshot 更新是两个独立事务。极端情况下，进程可能在事件落库后、snapshot 更新前退出；同 ID duplicate 分支不会自动重建 snapshot。生产加固项是把两者事务化，或增加按事件回放的 reconciler。

### 31.5 canonical run key v2

```text
canonicalRunKey = SHA-256(
  source.system
  + environment
  + authorization scope kind/id
  + source.instanceId
  + producer runId
)
```

使用版本化、length-prefixed 字段编码后再哈希，避免简单字符串拼接歧义。同一租户两台电脑即使复用了 `runId`，也会得到不同 key。数据库保留旧 v1 → v2 alias，历史链接可解析；旧三段查询在多条命中时返回 409，要求改用 canonical key。

## 32. 诊断包和系统异常合同

### 32.1 诊断包

原生入口：

```http
POST /v1/diagnostic-bundles
```

```json
{
  "schemaVersion": "1.0",
  "bundleId": "bundle-id",
  "source": {},
  "scope": {},
  "run": {
    "runId": "run-id",
    "canonicalRunKey": "可选；推荐",
    "moduleId": "shipping",
    "attemptId": "attempt-1"
  },
  "trigger": "failed",
  "occurredAt": "2026-08-13T09:02:00+08:00",
  "summary": "下载步骤失败",
  "steps": [],
  "logs": [],
  "artifacts": [],
  "environment": {}
}
```

| 项目 | 限制 |
| --- | --- |
| trigger | `failed / partial / interrupted / manual` |
| steps | 最多 200 |
| logs | 最多 300 |
| artifacts | 最多 100 |
| Observer 请求体 | 256 KiB 合同边界 |
| TOS Portal 入口 | 300 KiB，给可信重写预留空间 |
| 默认有效期 | 30 天，可配置 1–365 天 |

同 `bundleId` 同体幂等，不同体 409。30 天当前表示写入 `expires_at`；服务内虽有 purge 方法，但没有内置定时器主动调用，物理删除必须由外部维护任务执行。

### 32.2 Incident 原生结构

```json
{
  "schemaVersion": "1.0",
  "incidentId": "incident-id",
  "source": {
    "system": "tos",
    "instanceId": "desktop-machine-id",
    "environment": "production",
    "version": "2026.8.13"
  },
  "scope": {},
  "component": "renderer",
  "kind": "renderer.api.error",
  "severity": "error",
  "occurredAt": "2026-08-13T09:03:00+08:00",
  "message": "avatar upload returned 503",
  "stackSummary": "Error: ...",
  "requestContext": {
    "method": "POST",
    "path": "/api/v1/profile/avatar",
    "route": "/api/v1/profile/avatar",
    "statusCode": 503,
    "requestId": "...",
    "correlationId": "...",
    "userAgentFamily": "Edge"
  },
  "runRef": {"runId":"","moduleId":"","attemptId":""},
  "initiator": "system",
  "failureDomain": "technical",
  "completionReason": "unexpected_error",
  "fingerprint": "可选64位SHA-256",
  "details": {}
}
```

兼容别名：`type → kind`，`summary → message`。

| 项目 | 限制 |
| --- | --- |
| severity | `info / warning / error / fatal` |
| 单 incident | 64 KiB |
| details | 32 KiB |
| schema 单批 | 最多 200 |
| 默认配置单批 | 最多 100 |
| 默认请求体 | 2 MiB |
| message | 4096 字符 |
| stackSummary | 16384 字符 |

前端显示严重度可能映射成 `info / medium / high / critical`，这是 UI 语义，不是 ingest 枚举，接入方不得混用。

### 32.3 Incident 安全和聚合

- `requestContext.path` 不允许 query 或 fragment。
- `details` 只允许稳定白名单，例如 name、message、stack、reason、exitCode、signal、urlPath、view、operation、errorCode、statusCode、extra。
- token、cookie、authorization、password、apiKey、privateKey 等字段被拒绝或脱敏。
- bucket/objectKey/signedUrl 等存储定位被拒绝。
- 未提供 fingerprint 时，使用来源、环境、组件、kind、稳定 stack 和数字归一化 message 生成 SHA-256。
- 聚合键是 `source + environment + scopeKind + scopeId + fingerprint`。
- scope 由服务端按 tenant → owner → instance 派生，避免不同租户相同错误串成一条。
- per-instance token bucket 超限返回 429；in-flight guard 和 cooldown 阻止重复异常频繁调用模型。

当前 Incident 生命周期只有 `open`。`investigating/resolved/ignored` 是未来工单化扩展，不应在 API 或 UI 中伪装为已实现功能。

### 32.4 TOS Backend 全局异常采集

`BackendIncidentReporter` 采集未处理异常和非 Observer API 自身的 HTTP 5xx：

- 单后台 worker，内存队列上限 1000。
- 请求线程只入队，不等待 Observer。
- 队满丢弃单条并写有界告警，不影响业务响应。
- Observer 不可用时 fail-open，且不会对 Observer 自己的失败递归上报。
- shutdown 最多等待 2 秒尽量排空已接受事件。
- stack 最大 16 KiB，message 最大 2 KiB，并进行 secret 脱敏。

## 33. 结果分类和 AI 调度策略

### 33.1 分类输入

运行终态和 Incident 可携带：

```json
{
  "initiator": "system | user | business",
  "failureDomain": "technical | business | user_action",
  "completionReason": "unexpected_error | user_stopped | business_incomplete | ..."
}
```

服务端派生：

```json
{
  "outcomeCategory": "technical_failure | user_stopped | business_incomplete | ...",
  "analysisPolicy": "automatic | manual | skip",
  "needsReview": true,
  "reasonCode": "稳定机器码"
}
```

### 33.2 决策原则

1. 明确用户主动停止：`skip`。
2. 明确业务资料缺失、等待确认、页面无目标数据：`skip` 或仅业务提示。
3. 技术异常、系统 5xx、未捕获异常、自动化失败：`automatic`。
4. `partial` 默认 `automatic + needsReview=true`，避免把局部失败当成纯业务问题。
5. 缺失分类字段时保守归为 technical，防止真正系统错误被漏掉。

`manual` 当前主要作为兼容和扩展状态，尚没有一条独立、自然产生的完整 UI 流程。文档和产品不得把它描述为成熟入口。

### 33.3 Portal 分类的服务端保护

TOS 前端会过滤明确的用户停止/业务问题，并发送 `initiator/failureDomain/completionReason`；Backend DTO 接收并在重建 Observer Incident 时继续转发这三个字段。Observer 再执行保守分类：`user_stopped` 和明确的业务资料不全为 `skip`，技术异常为 `automatic`。代理字段合同测试已经覆盖字段不丢失；生产验收仍应保留 TOS → Observer 的三类 E2E，防止未来客户端或代理回归。

## 34. Agent Runtime 与 Hermes 设计采用情况

### 34.1 不是简单的一次模型调用

Observer 内的 Agent Runtime 采用了 Hermes 项目中适合本场景的核心结构：

| Hermes 优秀设计 | Observer 中的采用方式 |
| --- | --- |
| Provider Registry | rules 和 OpenAI-compatible 动态 provider |
| Task / Attempt / Event | 每次分析和追问有任务、尝试、工具、重试、结果全过程 |
| 作用域公平调度 | 不让单个租户或单台小助手占满全部 worker |
| Retry + Circuit Breaker | 仅 retryable 错误退避重试，连续失败熔断 |
| Evidence Compaction | 大日志分页、脱敏、压缩为可引用证据 |
| Tool Gateway | 工具白名单和能力校验，不把通用终端交给模型 |
| SQLite Trace Store | 保存可点击审计过程，不把运行时细节塞进 TOS 业务表 |

没有直接把 Hermes 整个项目嵌进 TOS，也没有复用其通用工具权限。这样既保留成熟设计，又维持 Observer 可独立迁移。

### 34.2 任务生命周期

```text
submitted
  └─ queued
       └─ running
            ├─ succeeded
            ├─ failed（不可重试）
            ├─ retry_wait ──> running
            ├─ timed_out
            └─ circuit_open / rejected / queue_full
```

每次 attempt 都记录 provider、开始/完成时间、duration、errorCode、retryable；工具事件记录工具名和参数键名，不保存参数值或完整日志正文。

### 34.3 默认运行参数

| 参数 | 默认值 |
| --- | ---: |
| Provider workers | 4 |
| 全局并发 | 4 |
| 单 scope 并发 | 1 |
| 等待队列 | 256 |
| 总任务超时 | 30 秒 |
| 最大 attempts | 3 |
| 退避 | 0.5–8 秒，含抖动 |
| 熔断阈值 | 连续 3 次 |
| 恢复窗口 | 30 秒 |

总任务超时包含执行和退避等待。SQLite Trace 是审计轨迹，不是可恢复任务队列；进程重启后，未完成 Agent 任务不会仅凭 SQLite 自动续跑。

### 34.4 工具权限

云端 Agent 并非“完全零工具”，而是默认拒绝、按场景只开放：

- `local_helper.search_evidence`：通过本机小助手的逻辑源和 cursor 取证。
- `incident_knowledge.search`：只读 active+passed 故障知识。

不开放：

- shell / terminal
- 任意文件路径
- 任意网络请求
- 写文件或改代码
- Git 操作
- 浏览器控制

本机源码复核由独立 LuenThai Source Agent 执行，云端模型不会借此直接获得本机路径或源码全文。

### 34.5 证据约束和规则降级

- 分析可使用 run snapshot、近期事件、最多 2 个诊断包、最多 3 条同 scope/环境/version 的 active 知识以及按需取回的本机证据。
- 问答额外读取近期分析，但回答必须引用本次授权证据。
- 无有效引用时，不接受模型凭空结论，降级为 rules 答案。
- provider 连接失败、HTTP 异常、无效 JSON、队列满、timeout、circuit open 都不会阻断运行数据落库。
- 模型输出若回显当前 API key，会在持久化和返回前按字面再次脱敏。

### 34.6 Trace 对外投影

管理员详情最多返回 50 条 trace；单 trace 最多 20 attempts、500 events、20 evidence。浏览器只看到：

- task / attempt / tool / retry / result 的时间线；
- provider、耗时、错误码、retryable、delay；
- 工具参数键名，不是参数值；
- 本机证据引用和截断状态；
- 脱敏后的最终结果。

Windows、UNC、POSIX、`file://` 路径以及 Bearer、token、cookie、password、apiKey 等会被替换为安全占位符。

### 34.7 Analysis 和问答幂等

分析记录 ID 由 canonical run key、分析种类和 provider 输出标识等稳定信息派生，MySQL 使用幂等插入。因此管理员连续点击“重新分析”，如果证据和 provider 输出标识完全相同，接口可以返回结果但不保证新增一条历史记录；证据或输出标识变化时才会追加新记录。

## 35. 本机小助手主动日志取证

### 35.1 设计目的

失败/部分成功时，首个诊断包可能不足以说明问题。云端 Agent 可以向“发生该运行的那台电脑、该用户、该逻辑组件”发起受控取证请求，由小助手读取允许目录中的日志并分页返回。

云端永远不下发绝对路径，也不能让模型自由搜索硬盘。

```mermaid
sequenceDiagram
    participant A as "云端 Agent Runtime"
    participant B as "EvidenceBroker"
    participant T as "TOS Backend 薄代理"
    participant H as "用户本机小助手"
    participant L as "Allowlist 日志"

    H->>T: register(instanceId, logicalSources)
    T->>B: 注册可信 source/scope
    loop 25 秒长轮询
        H->>T: poll(instanceId)
        T->>B: poll 精确 scope
    end
    A->>B: 请求 component + timeRange + cursor
    B-->>H: logical request（无路径）
    H->>L: 只读流式扫描、过滤、脱敏
    H->>T: evidence response page
    T->>B: 校验 lease/scope/component/预算
    B-->>A: typed evidence + cursor
```

### 35.2 Helper 注册

注册数据只暴露逻辑能力：

```json
{
  "source": {
    "system": "tos",
    "instanceId": "desktop-machine-id",
    "environment": "production"
  },
  "scope": {
    "tenantId": "tenant-a",
    "ownerUserId": "user-a"
  },
  "helperVersion": "1.0.0",
  "capabilities": {"cursor":true,"timeRange":true},
  "logicalSources": [
    {
      "sourceId": "automation-execution-log",
      "kind": "log",
      "component": "shipping",
      "label": "自动化执行日志",
      "capabilities": ["cursor","query"]
    }
  ]
}
```

`logicalSources` 不得含 `path/localPath/url/sql`。TOS Backend 还维护 10 分钟的 helper registration 和 request lease，并按 `(tenantId,userId,instanceId)` 防止串读。

### 35.3 请求和分页

```json
{
  "requestId": "request-id",
  "instanceId": "desktop-machine-id",
  "runId": "producer-run-id",
  "attemptId": "attempt-1",
  "stepId": "download",
  "component": "shipping",
  "timeRange": {
    "start": "2026-08-13T08:59:00+08:00",
    "end": "2026-08-13T09:03:00+08:00"
  },
  "cursor": "opaque-cursor",
  "direction": "before",
  "maxLines": 5000,
  "maxBytes": 2097152,
  "query": "download failed"
}
```

方向：

- `both`：首屏围绕目标时间点获取上下文。
- `before`：继续向更早日志翻页。
- `after`：继续向更新日志翻页。

修复后的 Agent 翻页状态机会锁定当前方向：初页 `both` 若返回 `previousCursor`，后续会沿 `before` 继续，不会错误地只追 `nextCursor` 或在两个方向间回弹。

### 35.4 证据响应

```json
{
  "source": {},
  "scope": {},
  "response": {
    "requestId": "request-id",
    "status": "fulfilled",
    "reason": "",
    "nextCursor": "",
    "previousCursor": "opaque-previous",
    "hasMore": true,
    "returnedBytes": 123456,
    "evidence": {
      "source": {"sourceId":"automation-execution-log"},
      "lines": [
        {
          "lineNumber": 938,
          "level": "error",
          "message": "download failed: [redacted]",
          "sourceId": "automation-execution-log"
        }
      ],
      "refs": [],
      "sourceTruncated": false
    }
  }
}
```

响应状态：`fulfilled / unavailable / denied / failed`。一页最多 5000 行、2 MiB；一次 investigation 默认累计最多 64 MiB。路径、token、API key、cookie、Authorization 及 query 中的敏感值在出站前脱敏。

### 35.5 Electron 采集器与 Outbox

模块化文件：

```text
tms-electron-app/run-observer-helper/
├─ registry.mjs
├─ collector.mjs
├─ outbox.mjs
├─ transport.mjs
├─ poller.mjs
└─ index.mjs
```

行为：

- 固定 3 个 TOS endpoint，不接受云端任意 URL。
- 注册每 5 分钟刷新，poll 最长 25 秒。
- 每个 helper 同时只有一个 poll；不同用户电脑可以并发。
- 离线退避从 1 秒增长到 30 秒。
- collector 使用流式读取扫描 allowlist 日志，不再固定读取“前后 100 行”。
- append-only 日志 cursor 可稳定续读；rotation 后旧 cursor 标记 stale。
- response outbox 上限 64 件/64 MiB，单件约 2.304 MiB，temp + rename 原子写。
- 同 requestId 幂等；坏 JSON 隔离清理。
- 旧 lease 409 视为终态 ACK，防止阻塞后续队列。
- TOS 重启导致注册丢失时，poll 409 会立即重新注册，不等待下一个 5 分钟周期。

### 35.6 多 Backend 实例限制

TOS `HelperEvidenceBridge` 的 registration 和 request lease 当前在 Backend 进程内存。单实例工作正常；若 TOS Backend 做多副本负载均衡，需要：

1. 临时使用 sticky session，确保同一 helper 的 register/poll/response 落到同一实例；或
2. 把 registration、lease 和 request ownership 迁到 Redis/MySQL 等共享存储。

在完成该改造前，不应宣称 helper 通道支持无状态横向扩容。

## 36. LuenThai Agent 本机源码复核

### 36.1 与日志 Helper 的区别

| 能力 | Electron Helper | LuenThai Source Diagnostics |
| --- | --- | --- |
| 读取对象 | 执行日志和诊断文件 | 配置白名单内的源码 |
| 所在项目 | TOS Electron | `learn-demo/hermes-agent` 插件 |
| 云端入口 | EvidenceBroker | Source Investigation Broker |
| 工具 | 日志分页查询 | search/read/symbols |
| 输出 | 脱敏日志行 | 摘要、建议、相对引用和 SHA-256 |
| 修改能力 | 无 | 无；建议必须待批准 |

### 36.2 插件式架构

LuenThai 侧不是把代码写回 TOS，而是安装独立插件：

```text
D:\DongGuan-DW\learn-demo\hermes-agent\plugins\source_diagnostics\
├─ contracts.py
├─ job_contract.py
├─ transport.py
├─ service.py
├─ analyzer.py
├─ source_guard.py
├─ tools.py
├─ store.py
├─ vault.py
└─ dashboard/plugin_api.py
```

Desktop 常驻板块：

```text
apps/desktop/src/plugins/source-diagnostics/
```

通过正式 plugin seam 注册路由 `/source-diagnostics`、侧边栏和命令面板，不修改 Hermes 普通会话的工具集合。

### 36.3 LuenThai 本机管理 API

Base URL：`/api/plugins/source-diagnostics`

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/status` | worker、inflight、各连接状态 |
| GET | `/connections` | 连接列表，不返回 token |
| PUT | `/connections/{connectionId}` | 新增或更新配置 |
| POST | `/connections/{connectionId}/test` | 用已保存 token 实际注册测试 |
| GET | `/investigations` | 多维筛选和分页的会话列表 |
| GET | `/investigations/{sessionId}` | 单次完整过程 |

`GET /investigations` 支持 `connectionId/sourceSystem/environment/scopeKind/scopeId/module/dateFrom/dateTo/offset/limit`；`limit` 为 1–200，默认 100。响应包含 `total/hasMore/nextOffset/modules`。页面默认锁定首个连接，只有管理员显式选择“全部连接”时才混合显示多个连接，避免生产、测试和不同租户的同名模块混在一起。

连接示例：

```json
{
  "name": "TOS Production",
  "baseUrl": "https://tos.example.com/tos/desktop-api/api/run-observer",
  "agentId": "luenthai-desktop-001",
  "sourceSystem": "tos",
  "environment": "server",
  "scopeKind": "tenant",
  "scopeId": "tenant-a",
  "enabled": true,
  "allowSourceToLocalModel": false,
  "pollSeconds": 15,
  "token": "服务端签发的 lsa1 限权凭据",
  "clearToken": false,
  "workspaces": [
    {
      "alias": "tos",
      "localPath": "D:\\projects\\TOS",
      "modules": ["orders","shipping.v2"]
    }
  ]
}
```

规则：

- `scopeKind` 仅 `tenant / owner / instance`。
- poll 5–300 秒。
- 1–32 个工作区；每个工作区 1–128 个显式逻辑模块。
- 模块示例 `orders`、`shipping.v2`，禁止空列表、`*` 和文件路径。
- 工作区本机路径必须是存在的绝对目录，但注册到云端时只发送 alias/modules。
- server/production URL 必须 HTTPS；loopback 开发可 HTTP。
- URL 禁止内嵌 username/password 和 fragment，不使用系统代理，不跟随重定向。
- `token` 与 `clearToken=true` 互斥；查询只返回 `hasToken`。

Desktop 配置提示与前后端合同现已一致：模块必须使用显式逻辑标识，不再提示或接受 `*` 通配符。

即使 LuenThai Desktop 的全局连接模式是 Remote/Cloud，本插件也通过独立 `localRest` IPC 固定访问当前 Profile 的本机 packaged backend；该 IPC 只允许 `/api/plugins/<plugin-id>`，拒绝核心 API、路径穿越和非本机后端，避免远端主机误读本机源码配置。

### 36.4 云端 Agent 合同

注册：

```json
{
  "agentId": "luenthai-desktop-001",
  "agentVersion": "1.0.0",
  "bindings": [
    {
      "sourceSystem": "tos",
      "environment": "server",
      "scopeKind": "tenant",
      "scopeId": "tenant-a",
      "workspaces": [
        {"repoAlias":"tos","modules":["orders","shipping.v2"]}
      ]
    }
  ]
}
```

注册每 300 秒刷新。请求没有 `localPath`。标准服务器不把 `RUN_OBSERVER_SOURCE_AGENT_TOKEN` 根密钥交给客户端，而是签发：

```text
lsa1.<base64url(canonical-json)>.<base64url(HMAC-SHA256)>
```

签名声明精确绑定 `agentId + sourceSystem + environment + scopeKind/scopeId + repoAlias/modules + issuedAt/expiresAt`。注册只能缩小工作区和模块；poll、heartbeat、complete 每次都校验 Agent ID。凭据最长 90 天，生产根密钥至少 32 字节；共享根 token 只在 local/test 兼容。

云端下发的 Job 还包含一个严格白名单、已脱敏的失败事实对象：

```json
{
  "failureEvidence": {
    "errorType": "SelectorError",
    "message": "等待目标按钮超时",
    "normalizedStackSymbols": ["shipping.download.submitOrder"],
    "failedStep": "提交订单",
    "fingerprint": "64-hex-or-stable-id",
    "correlationId": "trace-id",
    "occurredAt": "2026-08-13T10:30:00+08:00"
  }
}
```

限制为：`errorType<=128`、`message<=2000`、`normalizedStackSymbols<=64` 且单项不超过 256、`failedStep<=256`。合同不允许原始 stack、完整日志、源码正文、绝对路径、对象存储位置或签名 URL。LuenThai 只把 `normalizedStackSymbols` 和 `failedStep` 用于本机源码定位；`message` 只作为失败事实展示，不进入源码搜索词或源码模型输入。

任务心跳：

```json
{
  "agentId": "luenthai-desktop-001",
  "leaseId": "lease-id",
  "progress": {
    "phase": "tool",
    "title": "Read-only tool completed",
    "tool": "source.read",
    "status": "completed"
  }
}
```

稳定工具名只有 `source.search / source.read / source.symbols`。不会上报搜索词、源码正文、本机绝对路径或内部异常对象。

成功完成：

```json
{
  "agentId": "luenthai-desktop-001",
  "leaseId": "lease-id",
  "outcome": "completed",
  "result": {
    "summary": "本机只读分析摘要",
    "confidence": 0.91,
    "proposal": {
      "summary": "建议检查订单状态守卫",
      "approvalRequired": true
    },
    "sourceRefs": [
      {
        "repoAlias": "tos",
        "relativePath": "orders/service.py",
        "startLine": 80,
        "endLine": 112,
        "symbol": "create_order",
        "contentHash": "64位SHA-256"
      }
    ]
  }
}
```

失败完成只允许 `outcome=failed + error`，不得同时带 result。完成同体重发幂等，异体冲突；过期/错误 lease 返回 409。

### 36.5 源码 Guard

本机工具硬边界：

| 项目 | 上限/规则 |
| --- | --- |
| 工具 | 仅 search/read/symbols |
| 单文件 | 2 MiB |
| 单次读取 | 2000 行、500000 字符 |
| 搜索扫描 | 8000 文件 |
| 搜索返回 | 120 命中 |
| 符号返回 | 500 |
| 路径 | 工作区别名 + 相对路径 |

拒绝：

- 绝对路径、`..`、symlink 逃逸；
- `.env`、私钥、证书、凭据文件及疑似内嵌凭据；
- `.git`、`node_modules`、`dist`、`build`、`target`、虚拟环境；
- Web、Terminal、Patch、Git、写文件；
- 把完整源码正文放入 completion。

每条 sourceRef 的 `contentHash` 是实际读取行内容的 SHA-256，可用于以后判断源码是否已经变化。

### 36.6 本机模型与远端模型

- `static`：只用本机确定性规则关联，不调用模型。
- `luenthai-agent-local-model`：只有模型 endpoint 是 localhost/loopback，且用户显式开启时，才把受控源码片段交给本机模型。
- 任意远端模型：即使 UI 开关被误设，也会强制退回 static，不发送源码。
- 云端 TOS 模型只提供错误摘要、证据引用和初步分析，不直接读取源码。

### 36.7 Hermes 的真实采用点

LuenThai Source Agent 进一步采用：

- 插件优先、核心窄腰；
- 每个 Job 独立 AIAgent session；
- progressive tool disclosure，并继续验证底层目录严格只有三个源码工具；
- `skip_memory=True`、`skip_context_files=True`、不加载 soul、不启 checkpoints、不保存普通 trajectory；
- `max_iterations=14`；
- 专用 ContextVar 隔离工具上下文；
- 多 Profile 使用 `get_hermes_home()`，不硬编码用户目录。

长期记忆不会直接注入源码复核会话，避免跨任务、跨租户和跨代码版本污染。

### 36.8 会话唯一性和并发

```text
isolation key =
  connectionId
  + scopeKind/scopeId
  + subjectKind
  + canonicalRunKey 或 fingerprint
  + jobId
```

同一任务重复投递复用原会话；相同 raw runId、不同 canonical key 必须生成不同会话。默认 worker 并发 4、硬上限 8；每个 connection 独立轮询，工具 ContextVar、引用和 timeline 不共享。

### 36.9 本机存储和密钥

```text
$HERMES_HOME/source-diagnostics/source-diagnostics.sqlite3
$HERMES_HOME/source-diagnostics/agent-sessions.sqlite3
```

- SQLite 使用 WAL 和外键。
- 列表支持 `connection/sourceSystem/environment/scope/date/module` 过滤和 offset 分页，页面可继续加载，不再被固定最近 500 条截断；云端快照最多保留 1,000,000 字符并记录截断。
- Windows Token 使用当前用户 DPAPI；换 Windows 用户或迁移机器后需重新输入。
- 非 Windows 使用 AES-256-GCM 和 owner-only `0600` 本机 key。
- Token 从不回显给 Renderer。

若本机分析成功但向 Observer complete 失败，本地记录为 `partial` 并保留结果。completed Job 重投时会回放已持久化结果，不会重新运行 Analyzer。当前 completion 没有独立持久 outbox，主要依赖租约重派或管理员重试，这是后续可靠性加固项。

## 37. 故障知识生命周期和 Agent 使用规则

### 37.1 为什么不是“聊天长期记忆”

本模块接入的是受控、可审计、按 scope/version 隔离的故障知识，不是把管理员聊天原文或用户偏好直接当长期记忆。只有经过审核、验证和启用的知识才能进入 Agent。

### 37.2 Candidate 结构

```json
{
  "scope": {
    "sourceSystem": "tos",
    "environment": "production",
    "scopeKind": "tenant",
    "scopeId": "tenant-a"
  },
  "fingerprint": "64位SHA-256",
  "component": "shipping",
  "incidentKind": "automation.run.failed",
  "sourceVersion": "2026.8.13",
  "title": "下载接口返回503",
  "diagnosis": "反向代理未连接后端容器",
  "remediation": ["检查容器网络", "验证内部健康检查"],
  "confidence": 0.86,
  "originAnalysisId": "analysis-id",
  "origin": "ai_analysis",
  "evidence": [
    {
      "evidenceType": "run_analysis",
      "referenceId": "analysis-id",
      "claim": "Backend 内部请求返回连接失败"
    }
  ]
}
```

AI 分析可自动、幂等地产生 candidate，但不能自己审核或启用。

### 37.3 状态机

```mermaid
stateDiagram-v2
    [*] --> candidate
    candidate --> reviewed: "管理员 approve"
    candidate --> rejected: "管理员 reject"
    reviewed --> reviewed: "verify passed/failed"
    reviewed --> active: "verification=passed 后 promote"
    active --> stale: "验证失败/过期/人工失效"
    active --> superseded: "被另一 active 知识替代"
```

知识状态：`candidate / reviewed / rejected / active / stale / superseded`。验证状态：`pending / passed / failed`。

约束：

- 只有 candidate 可 review。
- 只有 reviewed 可 verify/promote。
- promote 前必须 verification=passed。
- 只有 active 可 invalidate。
- superseded 必须引用同范围内有效 replacement。
- Agent 永远只有读权限，不能执行 review/verify/promote。

### 37.4 搜索和注入

搜索必须提供 fingerprint，或同时提供 component+incidentKind。只返回：

```text
同 source + environment + scope + sourceVersion
status = active
verificationStatus = passed
```

排序优先级：精确 fingerprint → 结构匹配 → confidence/最新验证时间。默认最多向一次分析注入 3 条，并保留 `knowledgeId` 和 typed evidence 引用。

知识仓储不可用时 fail-open，返回空知识并继续 rules/普通分析，不能让知识库故障阻断错误记录。

### 37.5 乐观并发和审计

每次变更都追加 revision、typed evidence、knowledge event；不覆盖历史。TOS 浏览器使用：

```http
If-Match: "7"
```

两个管理员同时操作同 revision 时，一个成功，另一个返回 409。MySQL deadlock、lock timeout 或重复键竞态已规范化为 RevisionConflict，不暴露成 500。

### 37.6 作用域规则

- 租户管理员只能查看和操作自己 tenant 的知识，浏览器提交的 scope 会被覆盖。
- 平台管理员才可以选择 global/tenant/owner/instance 范围。
- Tenant 知识不会自动晋升为 global。
- test/prod 默认隔离；必须明确建成适用环境/版本才跨版本使用。

## 38. 管理员“AI 智能监控”页面说明

### 38.1 路由和权限

```text
/#/admin/run-monitor
```

页面标题为“AI 智能监控”，需要 `iam.user.manage`。页面本身是薄编排，数据 API、composable 和视觉组件分离，避免重新耦合成一个超大 Vue 文件。

### 38.2 三个视图

1. **运行记录**：任务、状态、模块、执行人、进度、耗时、最后心跳、24 小时分布。
2. **系统异常**：组件、kind、严重度、次数、首次/最近发生、关联运行。
3. **故障知识**：candidate 到 active 的审核、验证、启用和失效闭环。

### 38.3 Run 详情抽屉

展示：

- 基本信息、canonical key、运行归属和分类；
- 完整事件/步骤/日志/结果 artifact；
- 本机诊断证据和分页截断提示；
- 所有 AI 分析和问答历史；
- Agent task → attempt → tool → retry → result 全过程；
- 源码调查历史、心跳步骤、sourceRefs 和待批准建议；
- 失败/部分成功/中断的重分析按钮。

### 38.4 对话面板

`RunAiPanel` 从持久化 analysis 恢复 question/answer，不是关闭抽屉即丢失的临时聊天。每个 run/incident 独立上下文；发送问题后刷新详情，使新回答、引用和 trace 立即出现。

回答展示：

- 规则/模型 provider；
- summary、root cause、recommendations；
- evidence citations；
- knowledgeReferences；
- 置信度和分类；
- 失败/降级原因。

### 38.5 Agent 全过程时间线

时间线把 task、attempt、tool start/success/failure/denied、retry delay、final result 合并为真实时间顺序。相同工具的多次调用不会被错误去重；仅显示参数键名，避免密钥和日志正文泄漏。

### 38.6 实时刷新行为

Observer SSE 事件包括：

```text
run.updated
diagnostic.received
analysis.ready
assistant.ready
incident.updated
incident.analysis.ready
incident.assistant.ready
source-investigation.updated
source-investigation.step
source-investigation.progress
source-investigation.completed
```

前端 `useRunMonitorStream` 已订阅上述 source-investigation 系列事件，并与其他监控事件共用 450 ms debounce。SSE connected 时不再重复执行 15 秒轮询；源码复核创建、租约、工具进度和完成会刷新任务列表及当前打开的详情。SSE 断开后再启用轮询兜底。

### 38.7 24 小时色带与性能

- 初次按分页并发加载当天完整运行，避免只取最近 100 条导致色带缺失。
- 静默刷新只合并最新数据，不每 15 秒全量翻页。
- SSE connected 时不重复轮询；断线才启用 15 秒 fallback。
- 页面不可见时暂停非必要刷新。
- 运行行 key、详情身份和相等判断均 canonical 优先。

### 38.8 模型配置弹窗

支持 rules/OpenAI-compatible、endpoint、model、API key、timeout、测试、保存和清 key。GET 失败时禁用保存/测试，防止用默认 rules 覆盖真实配置。

前端仅对平台管理员显示配置入口；后端当前 `_require_platform_model_config_scope` 依赖 global DataScope，而 `iam.user.manage` 的可信管理员可能都得到 global。若平台/租户管理员是不同安全等级，Backend 还需像知识 API 一样显式检查 `PLATFORM_ADMIN`，不能只靠 UI 隐藏。

## 39. 数据持久化与数据字典

### 39.1 MySQL 是查询真源

当前最终结构共 17 张 MySQL 表，全部为 InnoDB、`utf8mb4_unicode_ci`。数据库没有外键约束，关联完整性由服务、唯一键和迁移维护。

| 表 | 用途 | 核心唯一性 |
| --- | --- | --- |
| `run_observer_events` | append-only 运行事件 | `event_id` |
| `run_observer_runs` | 运行查询投影 | `canonical_run_key` |
| `run_observer_diagnostic_bundles` | 失败/部分成功诊断包 | `bundle_id` |
| `run_observer_analyses` | 运行分析与问答 | `analysis_id` |
| `run_observer_daily_summaries` | 按日期/时区/source/tenant 缓存汇总 | 组合键 |
| `run_observer_incident_events` | 原始异常 occurrence | `incident_id` |
| `run_observer_incidents` | 异常聚合快照 | source/env/scope/fingerprint |
| `run_observer_incident_analyses` | 异常分析与问答 | `analysis_id` |
| `run_observer_model_config` | 单例动态模型配置 | `singleton_id=1` |
| `run_observer_source_agents` | Source Agent 注册 | agent identity |
| `run_observer_source_agent_bindings` | scope/module/workspace 精确绑定 | 组合绑定 |
| `run_observer_source_investigations` | 源码调查任务和租约 | `idempotency_key` |
| `run_observer_source_investigation_events` | 调查全过程 | `event_id`、`job_id+sequence` |
| `run_observer_knowledge_items` | 知识 revision | `item_id+revision_no` |
| `run_observer_knowledge_evidence` | typed evidence | `evidence_id` |
| `run_observer_knowledge_events` | append-only 审核事件 | `event_id` |
| `run_observer_run_key_aliases` | canonical v1→v2 兼容 | `old_key` |

### 39.2 SQLite 的边界

Observer 容器的：

```text
/var/lib/run-observer/agent-runtime.sqlite3
```

只保存 Agent task/attempt/event/evidence trace，服务于审计和页面全过程展示。它不是 MySQL 的替代，也不是任务恢复队列。

LuenThai 插件使用自己的两个 SQLite，见 36.9；Electron outbox 是文件队列。三者的生命周期和备份范围不同，不应混为一个数据库。

### 39.3 日报统计语义

- 时区固定 `Asia/Shanghai`，区间为 `[当天00:00, 次日00:00)`。
- runs 按 `started_at` 归日。
- incidents 当前按聚合快照的 `last_seen_at` 归日，不是把每个 occurrence 都逐条累计为完整日指标。
- `force=false` 优先读已保存快照；`force=true` 重新计算并覆盖该汇总键。

使用日报做正式 SLA 前，应明确 Incident 指标是“当日最后出现的聚合问题数”，不是原始异常总发生次数。

### 39.4 保留和清理现状

| 数据 | 当前策略 |
| --- | --- |
| 诊断包 | 写入 expires_at，读取排除过期；无内置定时物理删除 |
| Helper registration/request | 逻辑 TTL；Broker 内存回收 |
| Source Agent registration | `expires_at` 控制匹配；旧记录无自动删除任务 |
| Source lease | 过期可重新租赁 |
| 运行事件/快照/分析 | 无自动保留期 |
| Incident | 无自动保留期 |
| 日汇总 | 无自动保留期 |
| Knowledge | append-only，无自动保留期 |
| Source investigation | 无自动保留期 |
| Agent trace SQLite | 无自动清理 |

生产需新增有审计的 retention job，并先定义法律、隐私、排障和容量要求；不能直接用通用 DELETE 清空历史。

## 40. 数据库迁移 001–012

| 迁移 | 当前职责 |
| --- | --- |
| `001_initial.sql` | 事件、运行投影、诊断包、运行分析、日汇总 |
| `002_incidents.sql` | Incident occurrence、聚合快照、异常分析 |
| `003_model_config.sql` | 单例模型配置和 AES-GCM nonce/ciphertext |
| `004_incident_aggregation_scope.sql` | Incident 聚合加入 scope，并按 tenant→owner→instance 回填 |
| `005_source_investigations.sql` | Source Agent、bindings、jobs、job events |
| `006_controlled_incident_knowledge.sql` | Knowledge revisions/evidence/events |
| `007_canonical_run_key.sql` | 给 run 及子表加入 canonical/scope，并直接按当前 v2 计算 |
| `008_canonical_run_key_v2.sql` | 兼容曾执行旧版 007 的环境，重算 v2、同步子表和源码任务、建 alias |
| `009_run_source_version.sql` | runs 增加 source_version，并从最新事件回填 |
| `010_run_analysis_policy.sql` | outcome、initiator、failureDomain、completionReason、analysisPolicy 和计数字段 |
| `011_partial_auto_analysis.sql` | 把历史 partial+needs_review+manual 修为 automatic |
| `012_source_investigation_failure_evidence.sql` | Source Investigation 增加脱敏、白名单化的 failure_evidence_json |

重要说明：

- 007 当前文件本身已经按 v2 生成；008 是兼容升级补丁，不应再描述成“007 永远是 v1”。
- 009 使用 MySQL 8 窗口函数；当前真实验证目标为 MySQL 8.4。
- 迁移器没有 `schema_migrations` 台账、版本 checksum 或 Flyway 锁。
- `initialize_schema=true` 时，每次启动按文件名排序重放全部 SQL，每个文件使用单独连接，成功后独立 commit。
- 它不是 001–012 的全局事务；中途失败需人工核验已经完成的 DDL/DML。
- `initialize_schema=false` 会完全跳过迁移，也不会验证 schema 是否匹配代码。
- 多副本不得并行执行迁移。

生产建议：备份 → 单实例执行/启动 → 检查 17 表、关键列和索引 → Observer health → 真实列表查询 → 再启动 TOS Backend。长期应引入有 ledger/checksum/锁的迁移工具。

### 40.1 数据库权限

当前本地初始化账号在 `tos_run_observer.*` 上需要：

```text
SELECT, INSERT, UPDATE, DELETE,
CREATE, ALTER, DROP, INDEX, REFERENCES,
CREATE TEMPORARY TABLES
```

因为迁移含建表、改表、索引、临时表和数据回填。若生产预先执行迁移并设置 `INITIALIZE_SCHEMA=false`，运行账号可以考虑收敛到 DML 权限，但必须先跑完整 ingest/analysis/knowledge/source-investigation E2E 验证。

## 41. 完整环境变量参考

所有名称均以 `RUN_OBSERVER_` 开头。

### 41.1 身份、来源与数据库

| 后缀 | 默认值 | 范围/说明 | 敏感 |
| --- | --- | --- | --- |
| `ENVIRONMENT` | `local` | Observer 自身环境标签 | 否 |
| `INGEST_TOKEN` | 无 | 必填 | 是 |
| `INTERNAL_TOKEN` | 无 | 必填，必须不同于 ingest | 是 |
| `SOURCE_AGENT_TOKEN` | 空 | Source Agent HMAC 签名根密钥；应用层可空，标准 overlay 强制，生产至少 32 字节且不得交给客户端 | 是 |
| `INGEST_SOURCE_SYSTEM` | 空 | 非空时绑定允许来源，如 `tos` | 否 |
| `MYSQL_HOST` | `MYSQL_HOST` 或 `127.0.0.1` | 可解析主机名 | 否 |
| `MYSQL_PORT` | `3306` | 1–65535 | 否 |
| `MYSQL_USER` | `MYSQL_USER` 或 `tos_observer` | 专用账号 | 否 |
| `MYSQL_PASSWORD` | `MYSQL_PASSWORD` 或空 | 生产必填 | 是 |
| `MYSQL_DATABASE` | `tos_run_observer` | 专用 schema | 否 |
| `MYSQL_CONNECT_TIMEOUT_SECONDS` | `5` | 1–30 | 否 |
| `MYSQL_POOL_SIZE` | `16` | 2–64 | 否 |
| `INITIALIZE_SCHEMA` | `true` | false 时不迁移也不校验 | 否 |

### 41.2 模型与 Agent Runtime

| 后缀 | 默认值 | 范围/说明 | 敏感 |
| --- | --- | --- | --- |
| `ANALYZER_PROVIDER` | `rules` | rules/openai-compatible | 否 |
| `ANALYZER_ENDPOINT` | 空 | 动态配置可覆盖 | 否 |
| `ANALYZER_API_KEY` | 空 | 启动静态配置 | 是 |
| `ANALYZER_MODEL` | 空 | 模型名 | 否 |
| `ANALYZER_TIMEOUT_SECONDS` | `12` | 1–120 | 否 |
| `CONFIG_ENCRYPTION_KEY` | 空 | base64 解码后必须恰好 32 字节 | 是 |
| `ANALYZER_WORKERS` | `4` | 1–16 | 否 |
| `AGENT_RUNTIME_TRACE_PATH` | `:memory:` | 服务器指向持久卷 SQLite | 否 |
| `AGENT_RUNTIME_CONCURRENCY` | `4` | 1–32 | 否 |
| `AGENT_RUNTIME_SCOPE_CONCURRENCY` | `1` | 1–8 | 否 |
| `AGENT_RUNTIME_MAX_PENDING` | `256` | 1–10000 | 否 |
| `AGENT_RUNTIME_TASK_TIMEOUT_SECONDS` | `30` | 1–600 | 否 |
| `AGENT_RUNTIME_MAX_ATTEMPTS` | `3` | 1–8 | 否 |
| `AGENT_RUNTIME_RETRY_BASE_SECONDS` | `0.5` | 0–30 | 否 |
| `AGENT_RUNTIME_RETRY_MAX_SECONDS` | `8` | 0–120 | 否 |
| `AGENT_RUNTIME_CIRCUIT_FAILURES` | `3` | 1–100 | 否 |
| `AGENT_RUNTIME_CIRCUIT_RECOVERY_SECONDS` | `30` | 1–600 | 否 |

### 41.3 Ingest、Incident 与 Source Agent

| 后缀 | 默认值 | 范围 |
| --- | ---: | ---: |
| `DIAGNOSTIC_RETENTION_DAYS` | 30 | 1–365 |
| `EVENT_BATCH_LIMIT` | 100 | 1–500 |
| `EVENT_BATCH_BYTES` | 262144 | 16384–1048576 |
| `INCIDENT_BATCH_LIMIT` | 100 | 1–200 |
| `INCIDENT_BATCH_BYTES` | 2097152 | 65536–16777216 |
| `INCIDENT_ANALYSIS_COOLDOWN_SECONDS` | 900 | 0–86400 |
| `INCIDENT_RATE_PER_MINUTE` | 1200 | 1–1000000 |
| `INCIDENT_RATE_BURST` | 300 | 1–100000 |
| `INCIDENT_EVIDENCE_FRAGMENT_BYTES` | 2097152 | 65536–8388608 |
| `INCIDENT_INVESTIGATION_TOTAL_BYTES` | 67108864 | 2097152–268435456 |
| `SOURCE_AGENT_LEASE_SECONDS` | 60 | 15–600 |
| `SOURCE_AGENT_REGISTRATION_TTL_SECONDS` | 600 | 60–3600 |
| `SOURCE_AGENT_POLL_MAX_WAIT_SECONDS` | 25 | 0–25 |
| `SOURCE_AGENT_MAX_ATTEMPTS` | 20 | 1–100 |
| `SOURCE_INVESTIGATION_RECONCILE_SECONDS` | 30 | 5–3600 |
| `SOURCE_INVESTIGATION_RECONCILE_BATCH_SIZE` | 200 | 1–2000 |

数值环境变量的非法字符串会回退默认，越界数值会 clamp 到范围边界，而不是全部 fail-fast。变更后应通过有界启动日志和行为测试确认生效，不能只看 env 文件。

### 41.4 当前服务器 overlay 没有透传的配置

`deploy/run-observer.compose.yml` 当前没有显式传入：

- `MYSQL_CONNECT_TIMEOUT_SECONDS`
- `DIAGNOSTIC_RETENTION_DAYS`
- `EVENT_BATCH_LIMIT`
- `EVENT_BATCH_BYTES`

因此只在 env-file 中填写它们不会进入容器；当前容器使用代码默认值。需要可调时，应先把四项补入 overlay 的 `environment`，再部署，不能误以为已经生效。

### 41.5 模型 endpoint 安全

- server 环境只允许 HTTPS；local/test 只允许 loopback HTTP。
- 拒绝 URL 内嵌 username/password 和 fragment；当前不统一拒绝 query，兼容某些端点。
- 请求前重新 DNS 解析并固定目标 IP，拒绝 private/loopback/link-local/mixed 地址。
- Clash Fake-IP `198.18.0.0/15` 只对内置可信模型域名 + HTTPS 特例允许；自定义域名解析到该网段仍拒绝。
- 不跟随 redirect，不读取 `HTTP_PROXY/HTTPS_PROXY/ALL_PROXY`。
- 保留正确 Host/SNI，防止 DNS rebinding。
- rules 模式不向外部模型发送证据。

### 41.6 Token、Source Agent 凭据和加密密钥轮换

- ingest/internal Token 必须非空且不同；生产规范应使用独立、至少 32 随机字节的值。
- `RUN_OBSERVER_SOURCE_AGENT_TOKEN` 在生产是 HMAC 签名根密钥，服务端强制至少 32 字节且绝不能复制给 LuenThai 客户端。客户端保存的是 `lsa1` 限权凭据。
- 可用 `python -m app.source_investigation.credential_cli` 签发到一个新文件；CLI 不回显凭据、不覆盖旧文件。推荐 30 天有效期，代码最大 90 天。
- 当前没有单凭据 `jti` 撤销表。正常轮换可提前签发新凭据并更新 LuenThai DPAPI；紧急全量撤销需轮换根密钥并重新签发所有 Agent。
- 模型 API key 以 AES-GCM 保存，AAD 固定为 `run-observer:model-config:v1`。
- 直接替换 `CONFIG_ENCRYPTION_KEY` 会导致数据库中的旧密文无法解密。应先清除或用旧 key 读取后重新加密，再更换主密钥。

## 42. 本机开发启动

### 42.1 默认完整链路

```powershell
cd D:\DongGuan-DW\2026-5-29\TOS-main\TOS
npm run dev:services
```

当前默认会启用 Observer；`dev:services:observer` 是兼容别名。只有明确不需要 AI 智能监控的受限开发场景才使用：

```powershell
npm run dev:services:no-observer
```

启动顺序：

```text
identity → run-observer → backend
```

Backend 只会在 Observer ready 后启动，并注入 URL、ingest/internal Token 和本地 Source Agent 根密钥。预检/启动失败时，脚本只逆序停止本轮拥有的进程，不终止不相关服务。

### 42.2 本机私有状态

```text
.tos-local/config/run-observer.env
.tos-local/data/run-observer/agent-runtime.sqlite3
.tos-local/logs/...
.tos-local/run/...
```

启动器会：

- 创建专用 `tos_run_observer` schema；
- 创建最小权限 `tos_observer` 账号；
- 生成两枚服务 Token 和一枚本地 Source Agent 根密钥，三者不同且至少 32 字符；
- 生成 base64 32-byte 配置加密密钥；
- 验证 8090 没有陌生进程占用；
- 检查 Python 和 Observer 依赖。

这些文件已被 Git 忽略，不应复制到文档、聊天或服务器。`scripts/local/run-observer.env.example` 只描述字段，不被启动器作为真实配置读取。

### 42.3 停止本轮拥有的 Observer

```powershell
powershell -NoProfile -ExecutionPolicy Bypass `
  -File scripts/local/stop-owned-local-service.ps1 `
  -Service observer
```

停止脚本会核对仓库、service、PID、start time、命令行和监听端口，避免误杀其他 Python 进程。

## 43. Docker 服务器部署

### 43.1 权威文件

- 服务器私有基础 Compose：`docker-compose.tos.yml`，是服务器事实来源，仓库不覆盖。
- TOS 权威 Observer overlay：`deploy/run-observer.compose.yml`。
- `run-observer/docker-compose.fragment.yml` 仅模块开发参考，不是标准服务器部署合同。
- 私有环境文件：例如 `deploy/private/run-observer.env`，权限应为 `0600`。

### 43.2 前置条件

1. 外部 Docker 网络已存在。
2. `tos-backend`、MySQL 和新 Observer 能同时连接该网络。
3. `RUN_OBSERVER_MYSQL_HOST` 是该网络内真实可解析 alias，不复制其他服务器的容器名。
4. 已创建专用数据库/账号并确认迁移权限。
5. ingest/internal Token、Source Agent 签名根密钥和 32-byte base64 AES key 已生成且彼此独立。
6. 已备份 `tos_run_observer` 数据库和 `run-observer-runtime` volume。

### 43.3 Compose 预检

基础文件必须在前，overlay 在后：

```bash
docker compose \
  --env-file deploy/private/run-observer.env \
  --profile run-observer \
  -f docker-compose.tos.yml \
  -f deploy/run-observer.compose.yml \
  config
```

不要把包含密钥的完整 config 输出粘贴到聊天或工单。只检查服务、网络、volume 和必填变量是否解析。

### 43.4 启动顺序

```bash
docker compose \
  --env-file deploy/private/run-observer.env \
  --profile run-observer \
  -f docker-compose.tos.yml \
  -f deploy/run-observer.compose.yml \
  up -d --build run-observer
```

等待 Observer healthy 后，再重建 Backend：

```bash
docker compose \
  --env-file deploy/private/run-observer.env \
  --profile run-observer \
  -f docker-compose.tos.yml \
  -f deploy/run-observer.compose.yml \
  up -d --build tos-backend
```

标准更新脚本默认：

```bash
TOS_RUN_OBSERVER_ENABLED=0
```

正式启用需显式设置：

```bash
export TOS_RUN_OBSERVER_ENABLED=1
export TOS_RUN_OBSERVER_ENV_FILE=deploy/private/run-observer.env
```

“更新包中已包含 Observer 文件”不等于“服务器已启用 Observer”。

### 43.5 容器安全边界

当前 overlay/Dockerfile：

- Python 3.12，非 root `observer` 用户；
- Uvicorn 固定 `--workers 1`；
- `read_only: true`；
- `/tmp` 为 `noexec,nosuid` tmpfs；
- `cap_drop: ALL`；
- `no-new-privileges`；
- `pids_limit: 256`；
- 仅 `expose: 8090`，没有宿主机端口 publish；
- 只有 `/var/lib/run-observer` 持久卷可写；
- 通过外部网络与 Backend/MySQL 通信。

Dockerfile 启用 `--proxy-headers --forwarded-allow-ips=*`，所以 8090 绝不能直接暴露公网。公网只能访问 TOS 的窄代理，Observer Internal API 不应由 Nginx 公开。

### 43.6 单实例约束

当前生产容器固定 1 worker，因为以下状态是进程内的：

- EventHub/SSE 订阅；
- 部分分段锁和 in-flight guard；
- EvidenceBroker request/lease；
- Agent Runtime 队列和公平调度；
- TOS Helper bridge registration/lease。

不能简单把 workers 改成 4 或横向起多个副本。扩容前要把协调状态外置到 Redis/MySQL/消息队列，Trace 统一存储，并做 SSE fan-out。

### 43.7 回滚

代码/镜像可回滚，已执行 schema 不应盲目向后回滚：

1. 停止新流量和 Backend 写入。
2. 保存 Observer/Backend 有界日志。
3. 保留 runtime SQLite 以便取证。
4. 判断旧代码是否兼容当前 001–012 schema。
5. 若兼容，回退镜像/源码并重启。
6. 若不兼容，恢复部署前数据库备份，而不是手工 DROP 新列。
7. 验证 health、管理员列表、事件 ingest、问答和 Source Agent。

## 44. 运维探针与排障手册

### 44.1 安全的第一轮检查

```bash
docker compose \
  --env-file deploy/private/run-observer.env \
  --profile run-observer \
  -f docker-compose.tos.yml \
  -f deploy/run-observer.compose.yml \
  ps

docker compose \
  --env-file deploy/private/run-observer.env \
  --profile run-observer \
  -f docker-compose.tos.yml \
  -f deploy/run-observer.compose.yml \
  logs --since 10m --tail 300 run-observer tos-backend
```

从 Backend 容器内验证内部网络：

```bash
curl -fsS http://run-observer:8090/healthz
```

不要直接输出 `docker inspect`、`printenv` 或完整无界日志，以免泄漏 Token、数据库密码或模型密钥。

### 44.2 HTTP 错误定位矩阵

| HTTP | 常见原因 | 处理 |
| ---: | --- | --- |
| 400 | TOS Bridge 将 Observer 400/422 归一；字段/模型配置错误 | 看响应 detail 和字段合同 |
| 401 | 三类 Token 缺失/错误 | 核对通道，不能混用 Token |
| 403 | source system 或 trusted scope 不匹配 | 核对来源绑定和 DataScope |
| 404 | 资源不存在或越权被隐藏 | canonical/opaque ID 和租户 |
| 409 | 同 ID 异体、状态冲突、run 歧义、lease/revision 冲突 | 保留原 ID；刷新详情或用 canonical |
| 413 | batch/page/body 超限 | 减小批次/证据页，不盲目重试 |
| 422 | 直连 Observer schema/query 不合法 | 按 Pydantic 合同修正 |
| 428 | Knowledge 缺 If-Match | 带当前 revision |
| 429 | Incident per-instance 限流 | 退避、聚合并检查异常风暴 |
| 503 | Observer 不可达、通道关闭、上游 payload 非法、密钥不可用 | 查网络、Token、DB、配置和服务日志 |

### 44.3 “health 200，但管理列表 503”

优先检查：

1. MySQL 是否在启动后断开；
2. Backend 的 `RUN_OBSERVER_URL` 是否可解析；
3. Internal Token 是否同步；
4. 迁移列/索引是否完整；
5. TOS DataScope 和 Observer 回包 scope 是否一致。

这类问题通常不是模型配置，因为列表查询不依赖外部模型。

### 44.4 “运行存在，但没有 AI 分析”

检查顺序：

1. status 是否 `failed/partial/interrupted`；
2. `analysisPolicy` 是否 automatic；
3. 是否被识别为 user_stopped/business_incomplete；
4. terminal 之前诊断包是否已成功上传；
5. Runtime queue/circuit/timeout trace；
6. provider 配置和动态模型测试；
7. rules fallback 是否已经产生分析。

### 44.5 “源码复核一直排队”

检查：

- 标准 overlay 是否配置 Source Agent 签名根密钥，LuenThai 是否保存有效且未过期的 `lsa1` 凭据；
- LuenThai baseUrl 是否指向 TOS 公网窄代理，而不是 Observer；
- source/env/scope/module 是否精确匹配 binding；
- 模块是否错误使用 `*`；
- Agent 是否 needs-token/degraded；
- lease 是否反复过期；
- TOS/Observer 时钟是否偏差过大。

### 44.6 “本机日志取不到”

- helper 是否刚因 TOS 重启丢注册并正在重注册；
- logical component 是否注册；
- 请求是否落到另一 Backend 实例；
- cursor 是否因日志 rotation 失效；
- response 是否超过 2 MiB 或累计 64 MiB；
- outbox 是否达到容量上限；
- 本机目录是否不在固定 allowlist。

### 44.7 SQLite 或磁盘问题

- `/var/lib/run-observer` 只读/满盘会让 Agent trace 失败，但 MySQL 运行事件可能仍正常。
- 不要在服务运行时复制未 checkpoint 的 WAL 文件组合。
- 备份 volume 时停服务或使用 SQLite backup API。
- LuenThai DPAPI 密文不能在另一 Windows 用户下直接恢复；需重新输入 Token。

## 45. 其他系统最小接入指南

Observer 的可迁移边界是 `/v1/events:batch`、`/v1/diagnostic-bundles` 和 `/v1/incidents:batch`。其他系统可以直接使用仓库中的 Python/Node SDK，也可以按 HTTP 合同实现自己的生产者。

### 45.1 SDK 环境变量

通用 SDK 使用：

| 变量 | 含义 |
| --- | --- |
| `RUN_OBSERVER_ENDPOINT` | Observer ingest Base URL |
| `RUN_OBSERVER_TOKEN` | ingest token |
| `RUN_OBSERVER_SOURCE` | 来源系统 |
| `RUN_OBSERVER_ENVIRONMENT` | local/test/production |
| `RUN_OBSERVER_INSTANCE_ID` | 安装实例稳定 ID |
| `RUN_OBSERVER_SOURCE_VERSION` | 当前应用/模块版本 |
| `RUN_OBSERVER_OUTBOX_DIR` | 持久 outbox 目录 |
| `RUN_OBSERVER_FAIL_OPEN` | 默认 true |

`instanceId` 必须是安装实例稳定标识，不能每次进程启动随机生成。`runId` 可由业务产生，但推荐 UUID/ULID；canonical v2 会进一步纳入 instance/scope 防碰撞。

### 45.2 Python 示例

```python
from run_observer_sdk import RunObserverClient

observer = RunObserverClient.from_env()

if observer:
    observer.emit(
        "run.started",
        run_id="01J5RUN...",
        module_id="invoice-download",
        attempt_id="attempt-1",
        scope={"tenantId": "tenant-a", "ownerUserId": "user-a"},
        payload={"title": "发票下载"},
    )

try:
    # 真实业务
    result = execute_invoice_download()
except Exception as exc:
    if observer:
        observer.emit(
            "run.failed",
            run_id="01J5RUN...",
            module_id="invoice-download",
            attempt_id="attempt-1",
            scope={"tenantId": "tenant-a", "ownerUserId": "user-a"},
            payload={
                "message": str(exc),
                "initiator": "system",
                "failureDomain": "technical",
                "completionReason": "unexpected_error"
            },
        )
    raise
```

SDK 默认 fail-open：上报失败返回 false，并尝试写 outbox，不把监控故障抛进业务链路。

### 45.3 Node 示例

```javascript
import { RunObserverClient } from '@tos/run-observer-sdk'

const observer = RunObserverClient.fromEnv()

await observer?.emit('run.started', {
  runId: '01J5RUN...',
  moduleId: 'invoice-download',
  attemptId: 'attempt-1',
  scope: { tenantId: 'tenant-a', ownerUserId: 'user-a' },
  payload: { title: '发票下载' },
})
```

Node SDK 的 outbox 写入通过 Promise chain 串行化；不同业务运行仍可并发提交。

### 45.4 SDK Outbox 策略

- Python/Node 通用 SDK 默认上限 25 MiB。
- `run.heartbeat/progress/log` 优先级 10。
- 普通生命周期优先级 50。
- success/failed/partial/interrupted 优先级 90。
- diagnostic 优先级 100。
- 达到容量时先删除低优先级、较旧项目，目标回落到 80%。
- temp + rename 原子落盘；flush 成功才删除。

注意：TOS 浏览器 `runObserverBridge.ts` 的普通运行事件目前是 Promise 串行 + catch fail-open，没有使用这套通用 SDK 的持久 outbox。不要把 SDK 能力误写成所有 TOS 页面都已具备。

### 45.5 重试判定

| 结果 | 建议 |
| --- | --- |
| 网络错误/timeout/5xx | 保留同 eventId，退避重试 |
| 401/403 | 停止重试，修复 Token/source 绑定 |
| 400/422 | 丢弃或进入 dead-letter，修复 DTO |
| 409 同 ID 异体 | 不生成新 ID 掩盖问题；人工核对生产者幂等逻辑 |
| 409 lease/revision | 刷新 lease/revision 后按对应状态机重试 |
| 413 | 缩小 batch/page/body 后重发；事件 ID 不变 |
| 429 | 按 Retry/退避窗口重试并治理异常风暴 |

## 46. 测试与验收命令

以下结果是 2026-08-13 当前工作区快照，不是未来每次构建的永久保证。

### 46.1 Run Observer

```powershell
cd D:\DongGuan-DW\2026-5-29\TOS-main\TOS\run-observer
python -m unittest discover -s tests -v
python -m compileall app agent_runtime sdk
```

本轮实际执行：`116 tests`，全部通过。覆盖 ingest、canonical、Incident scope、动态模型、DNS pinning、Helper、Source Investigation、Knowledge、迁移与真实合同。

### 46.2 SDK

```powershell
cd D:\DongGuan-DW\2026-5-29\TOS-main\TOS\run-observer\sdk\node
npm test
```

Python SDK 可通过其 `pyproject.toml` 安装后运行对应项目测试/最小发送 smoke test。

### 46.3 TOS Backend 专项

```powershell
cd D:\DongGuan-DW\2026-5-29\TOS-main\TOS\tms-backend
python -m unittest discover -s tests -p "test_run_observer*.py" -v
```

重点测试文件：

- `test_run_observer_admin_wire_contract.py`
- `test_run_observer_bridge.py`
- `test_run_observer_run_api.py`
- `test_run_observer_incidents_api.py`
- `test_run_observer_helper_evidence_api.py`
- `test_run_observer_source_agent_proxy_api.py`
- `test_run_observer_source_investigation_api.py`
- `test_run_observer_knowledge_api.py`
- `test_run_observer_trace_dto.py`
- `test_run_observer_incident_reporter.py`

### 46.4 TOS Frontend

```powershell
cd D:\DongGuan-DW\2026-5-29\TOS-main\TOS\tms-frontend
npm run typecheck
npm run lint
npm run build
npm test -- runObserverApi.test.ts knowledgeApi.test.ts sourceInvestigationApi.test.ts agentTraceModel.test.ts
```

还应覆盖路由、Admin shell、architecture boundary、timeline loader、SSE fallback、model config 和 dark/responsive 人工验收。

### 46.5 Electron Helper

```powershell
cd D:\DongGuan-DW\2026-5-29\TOS-main\TOS\tms-electron-app
node --test scripts/run-observer-evidence-helper.test.mjs
node --test scripts/run-observer-diagnostic-boundary.test.js
```

真实隔离 E2E 脚本：`scripts/run-observer-electron-e2e-server.py`。验收包含离线积压/恢复、>100 行分页、双 instance 隔离、旧 lease 重注册和 source/path/secret 不出站。

### 46.6 LuenThai Source Diagnostics

```powershell
cd D:\DongGuan-DW\learn-demo\hermes-agent
.\.venv\Scripts\python.exe -m pytest plugins\source_diagnostics\tests -q
python -m ruff check --no-cache plugins\source_diagnostics

cd apps\desktop
npm test -- src/plugins/source-diagnostics/plugin.test.ts
npm run typecheck
npm exec eslint -- src/plugins/source-diagnostics
```

2026-08-13 当前验证快照：Python 29 项通过；Ruff 通过；Desktop 4 个文件 8 项测试通过；三套 TypeScript typecheck 与本任务相关 ESLint 通过。仓库全量 lint 仍存在与本模块无关的既有错误，未在本任务中扩大修改范围。

跨仓真实链路：

```powershell
cd D:\DongGuan-DW\2026-5-29\TOS-main\TOS\tms-backend
$env:LUENTHAI_AGENT_ROOT='D:\DongGuan-DW\learn-demo\hermes-agent'
python -m unittest tests.test_luenthai_source_agent_e2e -v
```

该测试真实执行 LuenThai `ObserverTransport → TOS FastAPI proxy → Bridge Client → Observer API/Broker → register/create/poll/heartbeat/complete`，并验证模块扩权、冒用 Agent、生产根 token 和过期凭据均被拒绝。

### 46.7 真实依赖验收

必须至少做：

1. MySQL 8.4 fresh 001–012。
2. populated DB 重启并重放迁移。
3. failed run → diagnostic → analysis → assistant。
4. 同 tenant+同 raw runId+不同 instance 的 canonical 隔离。
5. Incident ingest/list/detail/analysis。
6. Source Agent register/poll/heartbeat/complete。
7. Knowledge candidate→review→verify→promote→Agent 引用。
8. TOS Backend 真 client 连接 Observer。
9. Electron 离线 outbox 与分页取证。
10. LuenThai 只读源码工具前后文件 SHA-256 不变。

### 46.8 尚未完成的非功能验收

- 多租户高并发容量基准；
- 多实例故障转移；
- 长时间 SSE soak；
- 真实生产 TLS/反向代理全入口验收；
- 数据库和 SQLite 备份恢复演练；
- ingest/internal Token、Source Agent 根密钥/`lsa1` 和 AES key 轮换演练；
- retention 物理清理；
- 依赖安全扫描和渗透测试。

## 47. 已确认风险和处理优先级

### 47.1 P0：上线前应修复/验证

| 风险 | 影响 | 建议 |
| --- | --- | --- |
| 迁移无 ledger/lock | 多副本或失败恢复风险 | 单实例迁移；长期引入正式迁移器 |
| 生产配置/数据库未做真实服务器验收 | 服务看似 healthy 但管理 API 503 | Compose config + DB query + E2E |
| Internal Token 的最终用户授权完全依赖 TOS | 直连 Observer 可绕过角色模型 | 8090 不公网；只允许 Backend 网络 |

### 47.2 P1：可靠性和多实例

| 风险 | 影响 | 建议 |
| --- | --- | --- |
| 浏览器普通 run event 无持久 outbox | 短断网可能丢 started/terminal | 接入通用 SDK outbox 或 TOS 专用队列 |
| event 与 run snapshot 两事务 | 事件存在、投影陈旧 | 事务化或 replay reconciler |
| Helper bridge lease 在 Backend 内存 | 多副本随机 409 | sticky 或共享 lease store |
| Source Investigation 补投为有限窗口扫描 | 极端突发超过窗口且即时信号全丢时需手工补投 | 按容量提高 batch；长期同库事务 outbox + 游标 |
| LuenThai complete 无持久 outbox | 本机完成、云端未同步 | completion outbox + 幂等重放 |
| 诊断/Trace 无自动物理清理 | 数据持续增长 | retention scheduler + metrics |

### 47.3 P1：权限和产品完整性

| 风险 | 影响 | 建议 |
| --- | --- | --- |
| 模型配置 Backend 未显式校验 PLATFORM_ADMIN | 租户管理员可能通过 API 配模型 | 复用知识 API 的角色门禁 |
| Incident 只有 open | UI 无处置闭环 | 新增带审计的状态 mutation 后再展示筛选 |
| Source Agent 凭据无单体撤销表 | 单 Agent 紧急吊销依赖到期或根密钥全量轮换 | 增加 jti/revocation ledger |
| manual policy 无完整入口 | 文档/产品预期不一致 | 设计人工触发状态机或移除展示 |

### 47.4 P2：扩展与治理

- 把进程内 EventHub/locks/queues 外置后再横向扩容。
- 建立 metrics、队列深度、drop、429、provider/circuit、DB pool 仪表盘。
- Knowledge 增加命中、采用、修复成功/失败反馈和自动 stale 阈值。
- 对 sourceVersion 兼容范围建立显式策略，而非只做精确字符串。
- 日报按 Incident occurrence 增加第二套真实发生量指标。
- 给所有数据类型建立租户注销/隐私删除流程。

## 48. 发布验收签字清单

### 48.1 代码与合同

- [x] Observer 129 项测试通过（2026-08-13 当前工作树）。
- [x] TOS Backend Cloud Source 专项 29 项及跨仓 E2E 通过。
- [x] Frontend typecheck 与 Source Investigation 专项 17 项通过。
- [x] Electron Helper、离线恢复、分页取证和真实 E2E 通过（2026-08-13 当前工作树）。
- [x] LuenThai 插件 29 项、Ruff、Desktop 8 项与 typecheck 通过。
- [x] Portal 分类字段代理合同已补齐；服务器发布前仍需目标环境 E2E。

### 48.2 数据与安全

- [ ] 001–012 已在目标 MySQL 8.4 单实例执行并核验。
- [ ] 数据库和 runtime volume 有可恢复备份。
- [ ] ingest/internal Token 与 Source Agent 签名根密钥不同，且均满足生产随机强度要求。
- [ ] AES key 是 base64 32-byte，轮换方案明确。
- [ ] 8090 未 publish 到宿主机/公网。
- [ ] Source Agent 只走 TOS 公网窄代理。
- [ ] 模型 endpoint 通过 SSRF/DNS/redirect/proxy 校验。

### 48.3 功能

- [ ] 失败/部分成功运行自动分析。
- [ ] 用户停止和业务资料不全不会触发模型。
- [ ] 管理员问答能看到有效证据引用。
- [ ] Agent 全过程可点击查看。
- [ ] Helper 能翻阅超过 100 行且不泄漏路径/密钥。
- [ ] LuenThai 源码分析保持只读，修改建议必须批准。
- [ ] Knowledge 只有 reviewed+verified+active 才被引用。
- [ ] SSE 断线降级和恢复无重复流量风暴。

### 48.4 运维

- [ ] `docker compose ... config` 通过。
- [ ] Observer healthy 后才重建 Backend。
- [ ] Backend 容器能访问 `/healthz` 和管理员列表。
- [ ] 有界日志、队列、磁盘、DB pool 和 429 告警已配置。
- [ ] 回滚演练确认旧代码与当前 schema 的兼容性。

## 49. 文档维护规则

1. 本文是 As-Built 文档，不把计划项写成已实现。
2. API 变更必须同步：DTO、TOS Bridge、前端类型、本文和合同测试。
3. 新迁移必须追加编号，不修改已在服务器执行过的语义；若必须兼容旧版迁移，像 008 一样提供显式升级脚本。
4. 每次服务器发布记录：代码版本、迁移范围、模型 provider、测试数量、目标服务器和回滚点。
5. 测试数量是某日快照，不能替代本次发布实际执行结果。
6. 任何文档示例不得包含真实 Token、数据库密码、本机绝对源码路径、签名 URL 或原始敏感日志。

## 50. 最小 HTTP 联调模板

以下命令只用于受控开发/内网联调。示例变量必须在当前 shell 私下设置，不把真实值写入脚本或提交仓库。

### 50.1 健康检查

```powershell
curl.exe --fail --silent --show-error `
  http://127.0.0.1:8090/healthz
```

### 50.2 写入一条失败运行

```powershell
$observerToken = '<ingest-token>'
$eventId = [guid]::NewGuid().ToString()
$runId = [guid]::NewGuid().ToString()
$instanceId = 'dev-machine-stable-id'
$occurredAt = [DateTimeOffset]::Now.ToString('o')

$body = @{
  events = @(
    @{
      schemaVersion = '1.0'
      eventId = $eventId
      source = @{
        system = 'tos'
        instanceId = $instanceId
        environment = 'local'
        version = 'dev'
      }
      run = @{
        runId = $runId
        moduleId = 'smoke-test'
        attemptId = 'attempt-1'
        batchId = ''
        parentRunId = ''
        trigger = 'manual'
      }
      scope = @{
        tenantId = 'local-tenant'
        ownerUserId = 'local-user'
      }
      sequence = 0
      type = 'run.failed'
      occurredAt = $occurredAt
      payload = @{
        message = 'smoke test failure'
        initiator = 'system'
        failureDomain = 'technical'
        completionReason = 'unexpected_error'
      }
      extensions = @{}
    }
  )
} | ConvertTo-Json -Depth 3

curl.exe --fail --silent --show-error `
  -X POST 'http://127.0.0.1:8090/v1/events:batch' `
  -H "Authorization: Bearer $observerToken" `
  -H 'Content-Type: application/json' `
  --data-binary $body
```

注意 PowerShell 内 `ConvertTo-Json -Depth` 不要对文件系统/进程等 provider 对象使用大深度；这里只序列化手工构造的普通哈希表。

### 50.3 用 canonical key 查询

从 50.2 响应读取 `runs[0].canonicalRunKey` 后：

```powershell
$internalToken = '<internal-token>'
$canonicalRunKey = '<64-hex-key>'

curl.exe --fail --silent --show-error `
  "http://127.0.0.1:8090/internal/v1/runs/by-key/$canonicalRunKey" `
  -H "Authorization: Bearer $internalToken"
```

### 50.4 发起管理员追问

```powershell
$questionBody = @{ question = '请根据现有证据说明失败步骤和修复建议' } |
  ConvertTo-Json -Depth 2

curl.exe --fail --silent --show-error `
  -X POST "http://127.0.0.1:8090/internal/v1/runs/by-key/$canonicalRunKey/assistant:answer" `
  -H "Authorization: Bearer $internalToken" `
  -H 'Content-Type: application/json' `
  --data-binary $questionBody
```

若返回 rules 答案，应检查是否没有有效证据引用、模型未配置或 provider 已降级，而不是直接判定接口失败。

### 50.5 验证 SSE

```powershell
curl.exe --no-buffer --silent --show-error `
  'http://127.0.0.1:8090/internal/v1/stream?sourceSystem=tos&tenantId=local-tenant' `
  -H "Authorization: Bearer $internalToken"
```

另一个终端再写入事件，应看到 `event:` 和 `data:` 帧。15 秒无业务信号时会收到 keepalive 注释。

### 50.6 联调完成后的安全检查

- 删除 shell 中临时 Token 变量。
- 不把命令历史、完整响应或日志直接上传到工单。
- 删除只为 smoke test 生成的本机 outbox 测试文件。
- 保留数据库 smoke 数据时标记 source/module；需要删除时按明确 ID 精确清理，不执行宽泛 DELETE。
- 服务器环境始终从 TOS Backend 代理验证，不能临时把 8090 暴露公网。

## 51. LuenThai Agent 对接最终 As-Built 说明

本章专门回答“是否已经接入 LuenThai Agent、是否有独立面板、是否能读取本机源码、错误和云端 AI 分析如何同步、会话如何隔离、服务器和本机如何配置”。

### 51.1 当前完成状态

截至 2026-08-13，代码层已经完成以下闭环：

```text
TOS 运行失败或系统技术异常
  → Run Observer 持久化失败事实
  → 云端规则/大模型生成 Analysis
  → Source Investigation Projector 幂等创建源码复核任务
  → LuenThai Desktop 常驻 Worker 经 TOS 窄代理领取任务
  → 在显式配置的本机工作区内执行只读源码分析
  → 本机保存独立会话、全过程、结论和源码引用
  → 云端只接收摘要、置信度、待批准建议和相对源码引用
  → TOS 管理员端通过 SSE 查看创建、租约、工具步骤和完成结果
```

它不是把源码分析逻辑耦合进 TOS，也没有写入 Hermes 普通聊天链路。TOS 只负责可信身份、DataScope、窄代理和管理展示；Observer 负责云端任务；LuenThai 插件负责本机源码边界。

代码已经位于：

```text
D:\DongGuan-DW\learn-demo\hermes-agent\plugins\source_diagnostics
D:\DongGuan-DW\learn-demo\hermes-agent\apps\desktop\src\plugins\source-diagnostics
```

运行数据不会写进上述源码目录，而是写入当前 LuenThai Profile 的：

```text
$HERMES_HOME/source-diagnostics/source-diagnostics.sqlite3
$HERMES_HOME/source-diagnostics/agent-sessions.sqlite3
```

这样可避免运行日志污染 Git 工作区，也可保证不同 Profile 的本机数据隔离。当前工作树尚未提交 Git、未重新打包 LuenThai、未部署 TOS 服务器；因此“源码已完成”和“已安装版本可见”是两个不同发布阶段。

### 51.2 哪些错误会同步

不是任何非成功结果都交给模型。服务端分类规则为：

| 场景 | Analysis Policy | 是否自动创建源码复核 |
| --- | --- | --- |
| 技术故障、未处理异常、失败步骤 | `automatic` | 是，Analysis 持久化后创建 |
| 部分成功且存在技术失败 | `automatic` | 是 |
| 运行中断且证据指向技术原因 | `automatic` | 是 |
| 用户主动停止/取消 | `skip` | 否 |
| 业务资料不全、等待人工资料 | `skip` 或 `needs_review` | 默认否 |
| 管理员追问产生的 assistant 记录 | interactive | 不自动重复创建 |

Portal 已把 `initiator/failureDomain/completionReason` 转发到 Observer，服务端不再只依赖浏览器第一道过滤。旧客户端或过滤遗漏也会在 Observer 分析策略层再次判断，避免把“用户取消”误判为系统 Bug。

对已有历史 Analysis，管理员可以点击“同步最新分析”：

```http
POST /api/admin/run-observer/source-investigations/project-run/{canonicalRunKey}
POST /api/admin/run-observer/source-investigations/project-incident/{signedIncidentId}
Content-Type: application/json

{"analysisId":"可选；为空时使用最新合格 Analysis"}
```

Run 路径先按 canonical key 回读并校验管理员 DataScope；Incident 路径先验证签名 ID，再按可信 scope 回读。浏览器无权提交 source、environment、module、tenant 或 owner 来扩大范围。

### 51.3 自动投递可靠性

Projector 使用两层投递：

1. EventHub 收到 `analysis.ready / incident.analysis.ready` 后即时创建 Job；
2. 默认每 30 秒反查最近 200 条已持久 Analysis，补偿重启、队列溢出或瞬时信号丢失。

补偿参数：

| 环境变量 | 默认 | 范围 |
| --- | ---: | ---: |
| `RUN_OBSERVER_SOURCE_INVESTIGATION_RECONCILE_SECONDS` | 30 | 5–3600 |
| `RUN_OBSERVER_SOURCE_INVESTIGATION_RECONCILE_BATCH_SIZE` | 200 | 1–2000 |

Job 幂等键包含 Analysis ID；即时消费和周期反查不会创建重复任务。当前仍不是 Analysis 表和 Source Job 表之间的同事务 outbox：如果一次间隔内新 Analysis 数量超过扫描窗口、即时信号又全部丢失，较旧记录需要管理员可信补投或提高 batch。绝对无窗口方案需后续增加同库事务 outbox 和持久游标。

### 51.4 云端实际下发内容

LuenThai 收到的是“云端结论 + 脱敏失败事实 + 逻辑引用”，不是完整服务器日志：

```json
{
  "jobId": "job-id",
  "leaseId": "lease-id",
  "sourceSystem": "tos",
  "environment": "server",
  "module": "shipping",
  "scope": {"kind":"tenant","id":"trusted-tenant-id"},
  "subjectRef": {
    "kind": "run",
    "runId": "source-run-id",
    "canonicalRunKey": "64-hex-canonical-key",
    "analysisId": "analysis-id"
  },
  "cloudAnalysis": {
    "summary": "云端初步结论",
    "rootCause": "推断根因",
    "recommendations": ["建议一"],
    "confidence": 0.82
  },
  "failureEvidence": {
    "errorType": "SelectorError",
    "message": "等待目标按钮超时",
    "normalizedStackSymbols": ["shipping.download.submitOrder"],
    "failedStep": "提交订单",
    "fingerprint": "stable-fingerprint",
    "correlationId": "trace-id",
    "occurredAt": "2026-08-13T10:30:00+08:00"
  },
  "references": []
}
```

`message` 只在本机失败事实区展示；源码定位只使用规范化符号和失败步骤。原始 stack、完整日志、本机/服务器绝对路径、MinIO bucket/objectKey、签名 URL、源码正文和 Token 不属于合同。若需要更多运行日志，云端 Agent 通过独立 Evidence Helper 合同分页请求；不会借 Source Agent 绕过日志白名单。

### 51.5 本机源码读取与修改授权

LuenThai 调查会话只开放：

```text
source.search
source.read
source.symbols
```

它不能调用 Terminal、Web、Patch、Git 或写文件工具。源码访问必须经过工作区别名和相对路径，拒绝 `..`、symlink 逃逸、密钥文件、构建目录和疑似内嵌凭据。分析前后源码 SHA-256 在真实 E2E 中保持一致。

修复建议的固定合同为：

```json
{
  "proposal": {
    "summary": "建议调整等待条件并补回归测试",
    "approvalRequired": true
  }
}
```

当前实现比“修改前询问”更严格：它根本没有写入接口。用户批准建议后，也只能新建一个独立、明确授权的修复任务；不能把批准动作解释为 Source Diagnostics 自动写源码、提交 Git 或部署。

### 51.6 Hermes/LuenThai Agent 设计复用

核心链路真实采用了 Hermes 的优秀设计：

- 插件优先，源码诊断不侵入普通会话；
- 每个云端 Job 创建独立 AIAgent session；
- progressive tool disclosure 后继续检查底层工具目录，必须严格等于三个源码工具；
- `skip_memory=True`、`skip_context_files=True`、不加载 soul、不启 checkpoint；
- ContextVar 为每个并发 Job 隔离工作区、引用和工具时间线；
- Profile 状态使用 `get_hermes_home()`；
- 任务重投复用已持久化完成结果，不重新执行 Analyzer。

这里没有启用长期记忆。源码、版本和租户变化快，直接把历史聊天注入当前调查会造成污染；云端只把已经管理员审核、验证并启用的受控故障知识作为 typed evidence 使用。

### 51.7 独立面板和信息架构

LuenThai Desktop 已注册独立路由：

```text
/source-diagnostics
```

并提供常驻侧边栏和命令面板入口。页面采用“模块为主、日期为辅”，因为模块最适合聚合同一业务域的反复故障，日期用于当天排查和回溯。最终筛选维度为：

```text
连接 → 来源系统 → 环境 → scope kind/id → 日期 → 模块
```

默认只看首个连接；选择“全部连接”才允许跨连接混合。调查列表使用 `offset/limit` 分页和“继续加载”，不再固定截断 500 条。详情展示：

- 云端 AI 分析；
- 脱敏失败事实；
- 本机只读分析结论；
- 完整 task/attempt/tool/result 时间线；
- 相对源码路径、行号、符号和内容 SHA-256；
- 必须审批的修复建议；
- 本机同步失败时的 `partial` 状态和错误说明。

即使 Desktop 全局模式连接的是 Remote/Cloud Hermes，插件也通过通用 `localRest` IPC 固定访问当前 Profile 的本机 packaged backend。该 IPC 只允许 `/api/plugins/<plugin-id>`，拒绝核心 API、路径穿越和非法 Profile，避免远端主机读取本机源码。

### 51.8 会话与并发隔离

隔离键包含：

```text
connectionId
+ sourceSystem/environment
+ scopeKind/scopeId
+ subjectKind
+ canonicalRunKey 或 fingerprint
+ jobId
```

因此同一个 raw `runId` 在不同设备、tenant、environment 或 canonical key 下不会串会话。同一 Job 重投复用原会话；不同 Job 可并发。LuenThai 默认 worker 并发 4，硬上限 8；云端 Broker 用租约和 `FOR UPDATE SKIP LOCKED` 分发，过期租约可重新领取。

### 51.9 生产限权凭据

服务器的 `RUN_OBSERVER_SOURCE_AGENT_TOKEN` 是 HMAC 根密钥，只保存在 Observer 和 TOS Backend。客户端凭据格式：

```text
lsa1.<base64url(canonical-json)>.<base64url(HMAC-SHA256)>
```

Claims 绑定 Agent ID、source、environment、scope、工作区别名、模块和有效期。注册只能收窄，不能扩权；poll、heartbeat、complete 都校验 Agent ID。生产直接使用根密钥会返回 401。

签发示例：

```powershell
cd D:\DongGuan-DW\2026-5-29\TOS-main\TOS\run-observer

python -m app.source_investigation.credential_cli `
  --agent-id luenthai-dongguan-001 `
  --source-system tos `
  --environment server `
  --scope-kind tenant `
  --scope-id '<trusted-tenant-id>' `
  --workspace tos-main=shipping,identity `
  --ttl-seconds 2592000 `
  --output .\luenthai-dongguan.credential
```

CLI 从环境读取根密钥，只写新文件，不向 stdout 打印凭据，也不覆盖已有文件。LuenThai 保存凭据时使用 Windows 当前用户 DPAPI，不回显给 Renderer。当前没有单凭据 `jti` 撤销表；建议 30 天短有效期，紧急全量撤销需轮换根密钥并重新签发。

### 51.10 推荐配置矩阵

| 字段 | 服务器 TOS | 本机开发 TOS |
| --- | --- | --- |
| `baseUrl` | `https://<host>/tos/desktop-api/api/run-observer` | `http://127.0.0.1:8000/api/run-observer` |
| `sourceSystem` | 与 TOS Backend/Observer 一致，通常 `tos` | `tos` |
| `environment` | 与部署值逐字符一致，标准示例 `server` | `local` |
| Credential | `lsa1` | 推荐 `lsa1`；local/test 可兼容独立开发 Token |
| Scope | 服务端可信 tenant/owner/instance | 测试 scope，但仍必须与事件一致 |
| Workspace | LuenThai 本机绝对目录，仅留在本机 | 同左 |
| Modules | 实际 `run.moduleId` / `incident.component`，禁止 `*` | 同左 |
| Source-aware model | 仅本机 loopback 模型 | 仅本机 loopback 模型 |

`environment` 和 `sourceSystem` 不一致会导致 Agent 注册成功但永远领不到任务。标准 Compose 已把同一值注入 Observer 和 TOS Backend；LuenThai 连接仍必须填写相同值。

### 51.11 跨仓真实 E2E 证据

已执行：

```powershell
cd D:\DongGuan-DW\2026-5-29\TOS-main\TOS\tms-backend
$env:LUENTHAI_AGENT_ROOT='D:\DongGuan-DW\learn-demo\hermes-agent'
python -m unittest tests.test_luenthai_source_agent_e2e -v
```

真实调用路径：

```text
LuenThai ObserverTransport
→ TOS FastAPI public proxy
→ RunObserverBridgeClient
→ Observer credential verifier/API/Broker
→ register/create/poll/heartbeat/complete
```

测试同时验证模块扩权、冒用 Agent ID、生产根 token、过期凭据均被拒绝。2026-08-13 当前快照：Observer 129 项、TOS Cloud Source 专项 29 项、前端 Source Investigation 17 项、LuenThai Python 29 项、Desktop 4 个文件 8 项均通过；测试数量只代表当前工作树，不替代目标服务器发布验收。

### 51.12 发布边界

本轮没有执行：

- Git commit/push；
- LuenThai Windows portable 重新打包；
- TOS 前后端或 Observer 部署；
- 服务器 MySQL 001–012 迁移；
- 生产域名/TLS/反向代理验收。

因此，开发源码中的独立面板和链路已经完成；现有已安装 LuenThai 如果不是从这份工作树重新打包，不会自动出现新板块。后续发布必须作为单独任务执行：先冻结工作树和凭据范围，再打包 LuenThai，随后按 Observer → Backend → Frontend 顺序部署目标环境并执行本章 E2E。

# Run Observer

## System incident channel

Run Observer also accepts TOS-wide errors that are not automation runs. Browser,
backend and Electron producers send `POST /v1/incidents:batch` using
`contracts/incident-v1.schema.json`. Incidents are grouped by
`source.system + source.environment + scopeKind + scopeId + fingerprint`; the
trusted aggregation scope is derived server-side as tenant, then owner, then
the concrete source instance. An empty tenant is therefore never a global
bucket. Every occurrence remains
append-only while the group tracks `occurrenceCount`, `firstSeenAt` and
`lastSeenAt`.

- Ingest token: `POST /v1/incidents:batch`.
- Internal token: `GET /internal/v1/incidents`.
- Internal token: `GET /internal/v1/incidents/{source}/{environment}/{scopeKind}/{scopeId}/{fingerprint}`.
- Internal token: `POST .../{scopeKind}/{scopeId}/{fingerprint}/analysis:retry`.
- Internal token: `POST .../{scopeKind}/{scopeId}/{fingerprint}/assistant:answer` with
  `{ "question": "..." }`; answers are evidence-grounded and saved
  in the incident analysis history.
- The existing `/internal/v1/stream` emits `incident.updated` and
  `incident.analysis.ready` SSE events.
- Contract validation rejects request headers/bodies/query values, secret keys
  and internal object-storage fields. Persisted values are redacted again.
- A per-source-instance token bucket provides burst control. Fingerprint-level
  locking, an in-flight guard and the analysis cooldown prevent one Agent call
  per recurrence.
- Run and incident Agent tasks may use one capability-scoped read-only tool:
  `local_helper.search_evidence`. Trusted task metadata fixes source, tenant,
  user instance and run/incident scope before dispatch. There is no arbitrary
  path, network, shell, write or code-execution tool. Rule analysis remains the
  deterministic fallback.

Evidence budgets are configurable. The default maximum evidence fragment is
2 MiB and the default cumulative investigation budget is 128 MiB. Adaptive
cursor retrieval can continue for multiple pages; the model receives compacted
evidence under an 8 MiB per-call budget while complete source logs stay local.

## Global monitor and durable Helper evidence

The global monitor is not tied to a selected run. Internal callers must always
provide a non-empty trusted tenant and requester. It exposes the read tools
`resolve_user`, `list_user_runs`, `aggregate_user_failures`, and
`get_run_detail`; `request_run_evidence` is a separate capability. The HTTP
contract mirrors those tools:

- `POST /internal/v1/monitor/assistant:answer`
- `GET /internal/v1/monitor/users:resolve`
- `GET /internal/v1/monitor/runs`
- `GET /internal/v1/monitor/failures`
- `GET /internal/v1/monitor/runs/{canonicalRunKey}`
- `POST /internal/v1/monitor/evidence-requests`

The assistant body contains `tenantId`, `requesterUserId`, `question`, and
optional `userId`, `deviceId`, `workspaceId`, `dateFrom`, and `dateTo`. Its
answer includes a user resolution or disambiguation result, bounded structured
run evidence, and a tool trace. Tenant and user mismatches fail closed.

Helper registration, offline requests, leases, bounded responses, investigation
budgets, and response idempotency use MySQL as their fact source. A service
restart therefore does not drop queued work. Evidence requests contain only a
registered logical component, time range, cursor, query, and strict line/byte
limits; local paths are impossible in the contract. The append-only access
audit records requester, subject, device, workspace, run, purpose, scope,
outcome, and reason. Scheduled retention removes expired operational rows and
diagnostic payloads, but not access-audit rows.

## Read-only source investigation channel

The optional source-investigation broker lets an outbound local Agent perform
a second, read-only source review after `analysis.ready` or
`incident.analysis.ready`. It is independent from the ingest and admin tokens.
Set `RUN_OBSERVER_SOURCE_AGENT_TOKEN` to enable it; leaving that value empty
keeps all four Agent routes disabled with HTTP 503. On standard servers this
value is a server-only HMAC root of at least 32 bytes. A Desktop receives an
`lsa1` credential scoped to one Agent/source/environment/scope and an explicit
repository/module allowlist; the root value is never a client bearer. Direct
root-token use remains compatible only in local/test environments.

- Agent credential: `POST /v1/source-agents/register`.
- Agent credential: `GET /v1/source-investigations/poll?agentId=&waitSeconds=`.
- Agent credential: `POST /v1/source-investigations/{jobId}/heartbeat`.
- Agent credential: `POST /v1/source-investigations/{jobId}/complete`.
- Internal token: create/list/detail/cancel/retry under
  `/internal/v1/source-investigations`.
- Internal token: trusted persisted-resource projection via
  `POST /internal/v1/source-investigations:project-run` and
  `POST /internal/v1/source-investigations:project-incident`.

Registration contains only logical repository aliases and module names. Jobs
are matched by exact source/environment/scope/module, leased transactionally,
and reassigned after an expired lease. Progress heartbeats may report only a
phase, title, status and one of `source.search`, `source.read` or
`source.symbols`; every progress step is stored in the job event history.
Completion returns only a summary, confidence, an approval-required change
proposal, and SHA-256-addressed relative source references. Absolute paths,
source bodies, secret-bearing text and object-storage locators are rejected.
The signed credential is verified again on every Agent request. Registration
may narrow its allowlist but cannot change or add Agent IDs, scopes,
environments, repository aliases, or modules.
Run jobs carry both the user-facing `runId` and the opaque
`canonicalRunKey`. Automatic projection, idempotency, durable `subject_id`,
detail signals and precise list filtering use the canonical key, so a reused
display run ID cannot select another scoped run. The canonical run identity
also includes the concrete helper `instanceId`; tenant/owner remains the
authorization scope, while two computers in that scope can safely reuse the
same display run ID.

Each job also carries a bounded `failureEvidence` object containing only error
type, redacted message summary, normalized stack symbols, failed step,
fingerprint, correlation ID and UTC occurrence time. Raw stacks, logs, source
bodies, local paths and storage locators are not part of this contract.

The projector uses two delivery paths: immediate EventHub signals and a
periodic sweep of recent persisted run/incident analyses. The source-job
idempotency key acts as the durable acknowledgement, so restart recovery and
repeated sweeps do not duplicate jobs. TOS Backend and Observer must receive the
same environment/source identity; the supplied Docker overlays inject
`RUN_OBSERVER_ENVIRONMENT` and `RUN_OBSERVER_SOURCE_SYSTEM` into Backend from the
same values used by Observer.

独立、可迁移的运行监控服务。核心目录 `app/` 不 import TOS 或 Hermes；任何系统都能通过 HTTP 事件合同或 Python/Node SDK 接入。

## 能力

- append-only 运行事件与幂等快照
- 多用户、多本机助手并发写入
- 失败/部分成功的本机脱敏诊断包
- 规则分析与可选只读 HTTP Agent Provider
- SSE 实时信号和轮询查询
- 北京时间整日汇总
- 系统异常指纹聚合、AI 对话和可点击 Agent 执行轨迹
- 本机小助手主动长轮询取证与自适应游标分页
- MySQL 独立表、Docker 可选 profile

## 本地测试

```powershell
python -m unittest discover -s tests -v
cd sdk/node
npm test
```

## Docker 启动

1. 为 Observer 创建独立数据库和最小权限账号。
2. 从 `../deploy/run-observer.env.example` 创建权限为 `0600` 的服务器私有环境文件并替换所有占位值，
   不要把真实文件放进发布包或 Git。
3. 把 `RUN_OBSERVER_DOCKER_NETWORK` 设置为已同时连接 TOS 后端和 MySQL 的现有外部网络；
   把 `RUN_OBSERVER_MYSQL_HOST` 设置为该网络中实际可解析的数据库别名，不猜测服务器服务名。
4. Overlay 会把 `RUN_OBSERVER_URL` 以及相同的 ingest/internal/source-agent token 注入
   `tos-backend`。Desktop 只访问 TOS 公网薄代理，不直连 Observer。
5. 若生产环境设置 `RUN_OBSERVER_INITIALIZE_SCHEMA=false`，先备份数据库并手工执行包括
   `007_canonical_run_key.sql`、`008_canonical_run_key_v2.sql` 在内的全部未执行迁移。
6. 仅在服务器部署目录中，将 overlay 叠加到私有 `docker-compose.tos.yml` 后启动：

```text
docker compose \
  --env-file deploy/private/run-observer.env \
  --profile run-observer \
  -f docker-compose.tos.yml \
  -f deploy/run-observer.compose.yml \
  up -d --build run-observer tos-backend
```

标准更新脚本默认 `TOS_RUN_OBSERVER_ENABLED=0`。需要随服务器更新启用时，必须同时设置
`TOS_RUN_OBSERVER_ENABLED=1` 和 `TOS_RUN_OBSERVER_ENV_FILE=deploy/private/run-observer.env`；
脚本会在备份和复制前执行合并后的 `docker compose config`，配置不完整会直接失败。
Overlay 是仓库管理的可选合同，不会覆盖服务器私有 `docker-compose.tos.yml`。

令牌不得写入镜像、前端或本机小助手。浏览器和小助手只调用 TOS 鉴权代理。

## 通用接入

其他系统设置：

- `RUN_OBSERVER_ENDPOINT`
- `RUN_OBSERVER_TOKEN`
- `RUN_OBSERVER_SOURCE`
- `RUN_OBSERVER_ENVIRONMENT`
- `RUN_OBSERVER_INSTANCE_ID`
- `RUN_OBSERVER_OUTBOX_DIR`
- `RUN_OBSERVER_FAIL_OPEN=true`

事件传输失败进入本地 outbox，业务任务继续运行。诊断采集器只接收宿主明确给出的 allowlist 根目录；调用方不能从远端指定任意本机路径。

完整设计见 `../docs/run-observer-implementation-plan.md`。

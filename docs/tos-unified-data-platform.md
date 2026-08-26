# TOS 统一数据平台设计分析

> 状态：分析稿，未执行任何建表、改表、数据搬迁或删除操作
>
> 盘点日期：2026-08-11
>
> 适用范围：TOS Python 业务库、Java 身份权限库、Cloudreve 4.18 元数据库与 MinIO 对象存储

## 1. 结论

采用“同一环境内共享 MySQL 实例、按服务分 Schema、按数据库账号最小授权”的方式：

```text
每个环境独立部署
├─ MySQL
│  ├─ tos               FastAPI 业务数据
│  └─ tos_identity      Java 身份、租户、角色、权限、会话、审计
├─ Cloudreve SQLite     Cloudreve 4.18 自己维护的元数据（现状保持独立）
├─ Redis                验证码、限流和短期缓存，不作为事实库
└─ MinIO                TOS 产物、大 JSON 与 Cloudreve 文件对象
```

这里的“统一”是统一数据架构、统一 ID、统一迁移规范和统一备份治理，不是把所有表塞进一个 Schema。`tos` 与 `tos_identity` 通过不可变的 `tenant_id`、`user_id` 逻辑关联，不建立跨 Schema 外键；Cloudreve 保持供应商边界，不直接复用或修改 IAM 用户表。

两台服务器是两个独立环境，不能因为表结构相同就把业务行直接合并。统一工作只发布同一套 Schema 版本；是否进行跨环境业务数据汇总必须另立项目，先定义主数据来源、冲突规则和数据责任人。

## 2. 盘点口径与证据边界

本分析只读取数据库元数据和本地当前源码，没有读取或展示凭据、口令、Token、业务行或对象内容。

- MySQL：通过 `information_schema.tables`、`information_schema.columns`、`information_schema.statistics` 和 `information_schema.referential_constraints` 盘点。
- SQLite：通过 `sqlite_master`、`PRAGMA table_info`、`PRAGMA foreign_key_list` 盘点。
- TOS 当前 DDL：[`tms-backend/utils/mysql_store.py`](../tms-backend/utils/mysql_store.py) 与 [`tms-backend/utils/ticket_owner_schedule_store.py`](../tms-backend/utils/ticket_owner_schedule_store.py)。
- Java IAM 当前 DDL：[`V1__create_identity_schema.sql`](../tms-identity-service/src/main/resources/db/migration/V1__create_identity_schema.sql) 与 [`V2__add_profile_session_metadata.sql`](../tms-identity-service/src/main/resources/db/migration/V2__add_profile_session_metadata.sql)。
- Cloudreve 4.18 表模型：`cloudreve-deploy-src-4.18.0/ent/migrate/schema.go`；该代码在 TOS 仓库之外，由 Cloudreve 自己的迁移器维护。

字段裁剪使用以下范围做了 `rg` 引用扫描：当前 `tms-backend`、`tms-frontend` 运行时代码，排除 `tests`、`docs`、`node_modules`、`dist` 和恢复前端目录。判断规则是：

1. 仍被写入、查询、过滤、恢复流程或 API 输出消费的字段，不直接删除。
2. 可以从规范码稳定推导或已经有唯一主数据来源的冗余字段，先迁移调用方，再进入删除候选。
3. 只有 DDL 命中、没有运行时消费的字段，可以进入首批 Contract 候选，但仍需独立审批。
4. Cloudreve 字段不参与 TOS 的字段裁剪。

## 3. 服务器真实现状

### 3.1 两台 TOS MySQL

| 环境 | MySQL 版本 | Schema | 表数 | 数据与索引估算 | 外键 | 结构差异 |
|---|---|---|---:|---:|---:|---|
| 172 环境 | 8.0.35 | `tos` | 19 | 48.12 MiB | 0 | 与 218 环境未发现漂移 |
| 218 北京环境 | 8.4.10 | `tos` | 19 | 约 299.8 MiB | 0 | 与 172 环境未发现漂移 |

北京环境约为 172 环境的 6.2 倍体量。这是数据量和索引量差异，不是 Schema 漂移。迁移脚本必须同时兼容 MySQL 8.0.35 和 8.4.10；将 172 升级到 8.4 LTS 应作为独立运维变更，不能和本次租户化改表绑在一起。

### 3.2 `tos` 的 19 张表

| 领域 | 表 | 当前职责 | 目标处置 |
|---|---|---|---|
| 模块目录 | `tos_people` | 模块责任人/导航分组目录 | 保留；字段精简候选见第 7 节 |
| 模块目录 | `tos_modules` | 模块名、类型、页面路径及归属 | 保留，视为全局目录 |
| 活动与下载 | `tos_activity_records` | Excel、自动化等统一活动根记录 | 首轮增加可信租户与操作者上下文 |
| 活动与下载 | `tos_activity_files` | MinIO 文件对象元数据 | 保留；通过 `activity_id` 继承租户 |
| 自动化 | `tos_automation_batches` | 可恢复自动化批次根记录 | 首轮增加可信租户与所有者上下文 |
| 自动化 | `tos_automation_batch_attempts` | 批次尝试、重试和结果 | 保留；通过 `batch_id` 继承租户 |
| 配置 | `tos_module_templates` | 模块模板的 MinIO 指针 | 保留；后续明确全局/租户可见范围 |
| 外部凭据 | `tos_login_accounts` | 自动化访问外部系统的加密账号 | 首轮增加租户与所有者；绝不与 `iam_user` 合并 |
| 发布 | `tos_release_records` | 页面/模块发布记录 | 保留；操作者字符串迁移为 IAM ID |
| 发布 | `release_announcements` | 登录后版本公告和弹窗内容 | 保留；`groups_json` 当前仍被 API 消费 |
| Schema 治理 | `tos_schema_migrations` | Python 手写迁移标记 | 迁入正式版本化迁移体系后再评估退役 |
| OC | `tos_oc_factory_directory` | 工厂编码与名称唯一目录 | 保留，作为 OC 工厂名称事实源 |
| OC | `tos_oc_all_styles` | 款式、工厂、预测月份及数量 | 保留；第二轮租户化 |
| OC | `tos_oc_factory_capacity` | 工厂月产能 | 保留；第二轮租户化 |
| OC | `tos_oc_import_batches` | OC 文件导入批次与去重 | 保留核心溯源字段，裁剪未使用字段 |
| OC | `tos_oc_release_orders` | Release Order 导入明细 | 保留；通过批次继承租户 |
| OC | `tos_oc_order_status_overrides` | 工厂/月/Pack 状态覆盖 | 保留；第二轮租户化 |
| Ticket 定时任务 | `tos_ticket_owner_schedules` | Ticket Owner 调度定义 | 首轮增加可信租户与所有者上下文 |
| Ticket 定时任务 | `tos_ticket_owner_schedule_jobs` | 调度实例与运行结果 | 保留；通过 `schedule_id` 继承租户 |

当前 19 张表没有数据库外键，父子关系完全由应用代码和索引维持。首轮不补跨 Schema 外键，也不在存量数据未清洗前直接补同 Schema 外键。

服务器现有键和字段摘要如下，字段来自当前服务器元数据并与源码 DDL 对照：

| 表 | 当前主键/唯一键 | 当前主要字段 |
|---|---|---|
| `tos_people` | PK `person_id` | 中英文名、排序、启用状态、创建/更新时间 |
| `tos_modules` | PK `module_id` | `person_id`、中英文模块名、类型、页面路径、排序、启用状态、时间 |
| `tos_activity_records` | PK 自增 `id`；UQ `activity_id` | 模块/责任人、活动类型/名称、状态、消息、结果/元数据 JSON、耗时、起止时间、来源系统 |
| `tos_activity_files` | PK 自增 `file_id`；UQ `activity_id + file_role + object_key + file_name` | 文件角色、存储提供方、Bucket、对象键、文件名、类型、大小、SHA-256、时间 |
| `tos_automation_batches` | PK `batch_id` | 自动化/模块/运行 ID、源文件名和哈希、源文件 JSON、状态与计数、Checkpoint JSON、Bucket/对象前缀、时间 |
| `tos_automation_batch_attempts` | PK `attempt_id` | `batch_id`、`run_id`、执行模式、状态、消息、结果 JSON、起止时间 |
| `tos_module_templates` | PK 自增 `template_id`；UQ `module_id + template_key` | 模板名、Bucket、对象键、文件元数据、SHA-256、启用状态、时间 |
| `tos_login_accounts` | PK 自增 `account_id`；UQ `module_id + account_key` | 外部用户名、密码密文、启用状态、时间 |
| `tos_release_records` | PK 自增 `release_id`；UQ `release_key` | 版本/日期、变更类型、页面、标题、描述、创建人、时间 |
| `release_announcements` | PK 自增 `id`；UQ `notice_id` | 版本/日期、弹窗标志、级别、标题、分组 JSON、创建人、时间 |
| `tos_schema_migrations` | PK `migration_key` | 应用时间 |
| `tos_oc_factory_directory` | PK `factory_code` | 工厂名、创建/更新人、时间 |
| `tos_oc_all_styles` | PK 自增 `id`；UQ `working_number + factory_code + pack + fc_month` | Pack、Season、Working Number、工厂、Merch、预测月份/数量、来源、操作者、时间 |
| `tos_oc_factory_capacity` | PK 自增 `id`；UQ `factory_code + capacity_month` | 工厂、月份、产能、来源、操作者、时间 |
| `tos_oc_import_batches` | PK `batch_id`；UQ `import_type + source_file_sha256` | 导入类型、源文件、状态、活动标志、计数、错误 JSON、导入人、时间 |
| `tos_oc_release_orders` | PK 自增 `id` | `batch_id`、Working Number、订单数量、PODD、源行号、时间 |
| `tos_oc_order_status_overrides` | PK 自增 `id`；UQ `factory_code + order_month + pack` | 状态、更新人、时间 |
| `tos_ticket_owner_schedules` | PK `schedule_id` | 名称、外部账号键、频率/时间/时区、工作日 JSON、并发和选项、下次/上次运行、软删除、时间 |
| `tos_ticket_owner_schedule_jobs` | PK `job_id`；UQ `schedule_id + scheduled_for` | `run_id`、`batch_id`、`attempt_id`、状态、计划/领取/起止时间、消息、结果摘要 JSON |

### 3.3 Java `tos_identity`

Java 身份服务当前定义 8 张业务表，另有 Flyway 自己维护的 `flyway_schema_history` 元数据表：

| 表 | 职责 | 是否保留 |
|---|---|---|
| `iam_tenant` | 总部、工厂等租户 | 全部保留 |
| `iam_user` | 人类用户、密码哈希、锁定与登录状态 | 全部保留 |
| `iam_role` | 角色目录 | 全部保留 |
| `iam_permission` | 权限目录 | 全部保留 |
| `iam_role_permission` | 角色与权限关系 | 全部保留 |
| `iam_user_role` | 用户与角色关系 | 全部保留 |
| `iam_session` | 会话哈希、客户端与安全元数据 | 全部保留 |
| `iam_audit_log` | 不可变安全审计 | 全部保留 |

IAM 内部外键继续保留。`iam_user.password_hash`、`iam_session.token_hash` 等安全字段只能由 Java 身份服务账号访问，FastAPI 和 Cloudreve 不得获得该 Schema 的读取权限。

当前键设计为：`iam_tenant.tenant_code` 唯一；`iam_user.username`、`email` 各自唯一并在 Schema 内外键关联租户；角色码、权限码各自唯一；两张关系表使用复合主键并保持内部外键；会话的 `token_hash` 唯一并外键关联用户；审计表为写入时快照，按操作者、租户动作和资源建立查询索引，不依赖用户记录永久存在。V2 已为会话补充来源 IP、User-Agent 和最近活动索引。

### 3.4 北京 Cloudreve 4.18

北京服务器实际使用 Cloudreve 4.18 自带 SQLite 元数据库，约 0.76 MiB；文件内容在 MinIO。SQLite 当前 17 张供应商表如下：

| 表 | 领域 |
|---|---|
| `users`、`groups`、`passkeys` | Cloudreve 自己的用户与认证 |
| `oauth_clients`、`oauth_grants` | Cloudreve OAuth |
| `files`、`entities`、`file_entities`、`metadata`、`fs_events` | 文件树、对象实体、元数据与事件 |
| `shares`、`direct_links`、`dav_accounts` | 分享、直链和 WebDAV |
| `storage_policies`、`nodes` | 存储策略和节点 |
| `tasks` | Cloudreve 后台任务 |
| `settings` | Cloudreve 配置 |

Cloudreve 表和字段由供应商迁移器管理。TOS 不增加外键、不重命名、不删除字段、不直接写这些表。当前阶段 TOS 只做导航与授权入口；若后续需要 SSO，应使用 Cloudreve 支持的协议或受控适配层，而不是共享 `iam_user`、密码哈希或会话表。

## 4. 目标架构

### 4.1 每个环境独立、同版 Schema

172 和 218 各自保留独立数据，不互相覆盖。每次数据库发布由同一版本化迁移包按“172 验证、218 灰度”的顺序执行，并保存相同的迁移版本号。

### 4.2 MySQL 同实例分 Schema

| Schema | 所有者 | 运行时账号权限 | 禁止事项 |
|---|---|---|---|
| `tos` | TOS 业务数据 | FastAPI 只读写本 Schema | 不读取 IAM 密码、会话、角色关系 |
| `tos_identity` | Java 身份服务 | Java 只读写本 Schema | 不承载 Excel、自动化和 Cloudreve 业务 |
| 两者 | 独立迁移任务 | 发布窗口临时 DDL 权限 | 运行时服务账号不得持有 DDL 权限 |

可设置一个只读审计账号用于验收时跨 Schema 校验逻辑 ID；业务请求链路不做跨 Schema JOIN。

### 4.3 Cloudreve 边界

当前 SQLite + MinIO 保持不动。只有当并发、备份或高可用指标证明 SQLite 不再满足要求时，才另立 Cloudreve 数据库迁移项目，并优先使用 Cloudreve 官方支持的数据库引擎和迁移路径。即使未来迁到 MySQL，也必须使用独立 `cloudreve` Schema、独立账号和供应商迁移表，不能并入 `tos` 或 `tos_identity`。

### 4.4 迁移治理

- `tos_identity` 继续由 Java Flyway 管理。
- `tos` 从应用启动时执行 `CREATE TABLE IF NOT EXISTS` 逐步迁到部署阶段的版本化 SQL 迁移；迁移器独立于 FastAPI 运行时账号。
- 迁移文件一经进入已部署环境，只追加、不改写。
- 所有时间字段的新设计统一为 UTC `DATETIME(6)`；前端按用户时区展示。
- MySQL 是业务事实库，Redis 只保存可重建的验证码、限流和缓存。

## 5. 权限隔离与逻辑 ID

### 5.1 可信身份上下文

Nginx 覆盖客户端传入的身份头，并在 Java 授权通过后向 FastAPI 注入：

- `X-TOS-User-Id`
- `X-TOS-Tenant-Id`
- `X-TOS-Username`
- `X-TOS-Roles`
- `X-TOS-Permissions`
- `X-TOS-Workspace-Codes`
- 内部代理密钥头（仅用于服务间信任，不落业务表）

FastAPI 只使用经过服务端校验的 `tenant_id`、`user_id`。`username` 只能作为展示快照，不能作为权限键、关联键或行级过滤条件。

中间件把结果挂到 `request.state.tos_identity`。服务器模式要求内部代理密钥通过常量时间比较、用户与租户均为规范 UUID、用户名非空且不超过 64 字符；单个角色码最多 64 字符且最多 32 项，单个权限码最多 96 字符且最多 64 项，单个工作区代码最多 64 字符且最多 32 项。任一字段缺失、格式错误或超限，整组上下文都标记为 untrusted，不接受部分可信。纯本地模式忽略客户端传入的这些身份头，以免本地调试头被误当成服务器身份。

### 5.2 逻辑关联

```text
tos_identity.iam_tenant.tenant_id
    └─逻辑引用→ tos.<业务根表>.tenant_id

tos_identity.iam_user.user_id
    └─逻辑引用→ tos.<业务根表>.actor_user_id / owner_user_id
```

不建立跨 Schema 外键，原因是服务要能独立备份、恢复和发布，且 FastAPI 不应获得 `tos_identity` 查询权限。逻辑完整性由以下三层保证：

1. Java 签发可信请求上下文；
2. FastAPI 写入前校验 UUID 并禁止客户端覆盖；
3. 发布验收使用只读审计账号检查孤儿逻辑 ID。

所有租户业务查询必须由 Repository 层自动附加 `tenant_id = 当前租户`。前端隐藏菜单不是权限隔离；平台管理员跨租户查询必须使用单独权限并记录审计。

## 6. 首轮只扩展 4 张根表

Expand 阶段只新增可空列和复合索引，不回填、不改名、不删除、不加跨库外键：

| 根表 | 新增字段 | 索引 | 子表继承路径 |
|---|---|---|---|
| `tos_activity_records` | `tenant_id CHAR(36) NULL`、`actor_user_id CHAR(36) NULL`、`actor_username_snapshot VARCHAR(64) NULL` | `(tenant_id, created_at)` | `tos_activity_files.activity_id` |
| `tos_automation_batches` | `tenant_id CHAR(36) NULL`、`owner_user_id CHAR(36) NULL`、`owner_username_snapshot VARCHAR(64) NULL` | `(tenant_id, owner_user_id, automation_id, updated_at)` | `tos_automation_batch_attempts.batch_id` |
| `tos_ticket_owner_schedules` | `tenant_id CHAR(36) NULL`、`owner_user_id CHAR(36) NULL`、`owner_username_snapshot VARCHAR(64) NULL` | `(tenant_id, owner_user_id, deleted_at, updated_at)` | `tos_ticket_owner_schedule_jobs.schedule_id` |
| `tos_login_accounts` | `tenant_id CHAR(36) NULL`、`owner_user_id CHAR(36) NULL`、`owner_username_snapshot VARCHAR(64) NULL` | `(tenant_id, owner_user_id, module_id, account_key, is_active)` | 本表即外部自动化凭据根 |

选择这四张表，是因为它们覆盖活动下载、自动化恢复、定时任务和外部凭据四条高风险链路。全局模块目录暂不按租户复制；OC 在第二轮通过工厂租户映射改造，避免首轮范围过大。

存量行在 Migrate 阶段按可证明来源回填：能从可信创建记录、批次父链或明确工厂映射确认的才回填；无法证明归属的行进入隔离清单，不猜测租户。完成全量核验后，再单独审批把新列改为 `NOT NULL`。

`tos_login_accounts` 已通过幂等、带锁迁移把唯一键从 `(module_id, account_key)` 切换为 `(tenant_id, module_id, account_key)`；生产写入必须携带可信租户和账号范围，同一租户内保持账号键唯一，不同租户可以安全复用 `default`。本地 legacy 模式仍显式复用 `tenant_id IS NULL` 的旧记录，不允许 `ON DUPLICATE KEY` 抢占其他租户的凭据。

## 7. 字段保留、迁移和删除分类

### 7.1 立即保留

| 字段组 | 原因 |
|---|---|
| 所有主键、业务唯一键、父链 ID | 当前去重、恢复、下载和父子定位依赖这些字段 |
| `status`、计数器、开始/结束时间、`duration_ms` | 运行态、监控和恢复所需 |
| `bucket`、`object_key`、`object_prefix`、文件名、大小、SHA-256 | MinIO 对象定位、完整性校验和下载所需 |
| `source_system` | 下载中心当前可筛选并输出该字段 |
| `technical_message` | 下载中心和失败收口流程仍在读取 |
| `options_json`、`weekdays_json` | Ticket 调度创建、更新、执行和返回均在读取 |
| `groups_json` | 发布公告 API 仍解析并返回 |
| `iam_*` 当前安全字段 | 登录、锁定、会话撤销、权限和审计所需 |
| Cloudreve 全部字段 | 供应商管理，禁止 TOS 裁剪 |

### 7.2 完成替代后才能删除

| 现有字段 | `rg` 证据结论 | 替代方式 | 删除门槛 |
|---|---|---|---|
| `tos_people.person_name_en` | 仅在默认种子写入和 DDL 中命中，前端无消费 | 若仍需多语言，改由前端 i18n；否则只保留 `person_name` | 删除种子写入并完成 API 契约回归 |
| `tos_modules.module_name_en` | 默认种子和 `get_tos_module` SELECT 命中，但业务逻辑只消费 `module_name`、`person_id`、`module_type` | 前端 i18n 或模块目录代码 | 删除 SELECT/写入并完成模块名回归 |
| `tos_activity_records.status_label` | 多处写入、下载中心读取；其值由 `status` 映射函数生成 | API 根据规范 `status` 动态生成展示文本 | 所有读写切换后观察一个发布周期 |
| `tos_activity_files.file_role_label` | 多处写入、下载中心读取；其值由 `file_role` 映射生成 | API 根据 `file_role` 动态生成 | 所有读写切换后观察一个发布周期 |
| `tos_oc_all_styles.factory_name`、`tos_oc_factory_capacity.factory_name` | OC API、筛选和导出广泛使用，但已有 `tos_oc_factory_directory` 唯一目录并存在同步代码 | 查询 JOIN 工厂目录；写入只保存 `factory_code` | 目录覆盖率 100%，查询性能验收通过 |
| `created_by`、`updated_by`、`imported_by` 等权限用途字符串 | OC、发布记录仍在读写，当前值来自用户名请求头 | 改为 `*_user_id`；必要时仅保留 `*_username_snapshot` 展示快照 | UUID 回填和审计展示完成 |
| 大型结果/元数据 JSON | 多个 API、下载中心和恢复流程仍在读取 | 按第 8 节迁到 MinIO，只在 MySQL 留摘要和对象指针 | 双读验证、对象完整性及回滚窗口完成 |
| `tos_schema_migrations` | Python 当前迁移代码仍读取 | 迁入独立版本化迁移历史 | 所有环境版本对齐并归档旧标记 |

这些字段现在都不能直接 `DROP`。

### 7.3 可进入首批 Contract 审批清单

当前扫描确认 `tos_oc_import_batches.errors_json` 只在 DDL 中命中，没有运行时写入、读取或 API 消费，因此是最明确的删除候选。

同表的 `error_count`、`status`、`total_count` 当前只在 DDL、固定值写入或 `find_import_batch` 的 SELECT 中出现；两个调用方只消费 `batch_id` 和 `imported_count`。如果导入继续保持“事务成功才留批次，失败整体回滚”的同步模型，可先移除 SELECT/INSERT 契约，再把这三个字段提交删除审批。`source_file_name`、`source_file_sha256`、`imported_count`、`imported_by`/后续用户 ID、`created_at` 必须保留，用于去重和溯源。

本分析不执行任何 `DROP`。以上每一个字段的物理删除都必须在后续独立变更中提交：引用扫描结果、数据非空分布、备份位置、回滚方案、双读观察报告和明确审批。

### 7.4 不做表级删除

本轮不删除任何 TOS 表，不修改任何 Cloudreve 表。表结构重命名、合并 `tos_release_records` 与 `release_announcements`、移除 `tos_people` 等都没有足够收益证据，不进入当前方案。

## 8. 大 JSON 迁移到 MinIO

### 8.1 迁移对象

| 表 | 字段 | 目标 |
|---|---|---|
| `tos_activity_records` | `result_json`、`metadata_json` | MinIO 不可变 JSON 对象 + MySQL 摘要 |
| `tos_automation_batches` | `source_file_json`、大型 `checkpoint_json` 明细 | MinIO 清单；MySQL 保留恢复所需小状态 |
| `tos_automation_batch_attempts` | `result_json` | MinIO 结果对象 |
| `tos_ticket_owner_schedule_jobs` | 大型 `result_summary_json` | MinIO 结果对象；小计数仍留 MySQL |
| `tos_oc_import_batches` | 将来的逐行错误详情 | 直接写 MinIO，不再使用 `errors_json` |

`options_json`、`weekdays_json`、`groups_json` 是小型配置或展示契约，当前不迁移。

### 8.2 对象引用表

新增 `tos_payload_objects`，只保存元数据：

| 字段 | 用途 |
|---|---|
| `payload_id` | MySQL 主键 |
| `tenant_id` | 逻辑引用 IAM 租户 |
| `owner_type`、`owner_id` | `activity`、`batch`、`attempt`、`schedule_job` 等归属 |
| `payload_role` | `result`、`metadata`、`checkpoint_detail`、`import_errors` |
| `bucket`、`object_key` | MinIO 定位 |
| `sha256`、`content_length` | 完整性校验 |
| `schema_version` | JSON 契约版本 |
| `created_at` | 创建时间 |

唯一约束使用 `(tenant_id, owner_type, owner_id, payload_role, schema_version)`；对象键建议采用：

```text
tos-json/{tenant_id}/{owner_type}/{owner_id}/{payload_role}/{sha256}.json.gz
```

对象不可原地覆盖。写入顺序为：上传临时对象、校验 SHA-256、复制/提交为内容寻址对象、在 MySQL 事务中写引用、最后清理临时对象。数据库事务失败产生的孤儿对象由独立清理任务按安全等待期处理。

### 8.3 Checkpoint 特别处理

Checkpoint 关系到崩溃恢复，不能简单把整个字段移出数据库。先从现有 JSON 中识别稳定字段，保留或新增 `checkpoint_version`、`checkpoint_cursor`、`completed_count`、`failed_count`、`pending_count` 和对象指针；逐项明细放 MinIO。恢复流程先读 MySQL 小状态，再按指针校验并读取明细对象。

迁移期间采用“新指针优先、旧 JSON 回退”的双读；完成对象校验和至少一个发布周期观察后，只把旧大字段置空。物理删除仍需独立审批。

## 9. Expand-Migrate-Contract 实施顺序

### 9.1 Phase 0：冻结基线

1. 导出两台 MySQL 的 Schema、表行数、索引和约束清单。
2. 备份 `tos`；备份 `tos_identity`（若目标环境已部署）。
3. 对 Cloudreve SQLite 做一致性备份，同时保存 MinIO 版本/快照基线。
4. 固化本次 `rg` 引用扫描结果和 API 契约测试结果。

### 9.2 Expand：只加不删

1. 对第 6 节四张根表新增可空租户/用户字段和复合索引。
2. 发布可信身份上下文中间件；`server` 模式只接收代理验证后的 UUID，`local` 模式忽略外部身份头。
3. 新写入双写旧字段和新 ID；读路径仍兼容存量空值。
4. 新增 `tos_payload_objects`，大 JSON 开始双写 MinIO 与旧列。

### 9.3 Migrate：可证明地回填

1. 按父链回填子数据，不给无法证明归属的记录猜租户。
2. 将用户名字符串映射到 `iam_user.user_id`；冲突、缺失和禁用账号进入人工清单。
3. 将大 JSON 上传为不可变对象，写入 SHA-256 和对象引用。
4. 比较新旧读结果、行数、状态计数和对象哈希。
5. 第二轮再处理 OC 工厂租户映射、模板可见范围和发布记录操作者 ID。

### 9.4 Contract：收紧和裁剪

1. Repository 全量启用 `tenant_id` 过滤，旧的无身份请求在服务器模式拒绝。
2. 数据覆盖率 100% 后，独立审批把根表 `tenant_id` 改为 `NOT NULL`。
3. 逐个移除旧字段的代码读写，观察至少一个发布周期。
4. 每一个 `DROP COLUMN` 单独提交审批；禁止把多个无关删除打包。
5. Cloudreve 不参与 Contract 裁剪。

## 10. 备份与回滚

### 10.1 MySQL

改表前对每个环境分别执行一致性逻辑备份，并保留 Schema-only 与 data 两份清单。备份命令从受控配置读取连接参数，不把凭据写入脚本、文档或命令历史。最低要求：

- `--single-transaction`
- `--routines --triggers --events`
- `--hex-blob`
- 输出文件 SHA-256
- 实际恢复演练到临时 Schema

Expand 回滚优先回滚应用读取开关，不立即删除新增列。Migrate 回滚切换到旧列/旧对象指针。Contract 只有在独立审批后执行；若发生问题，使用备份恢复到新建临时 Schema，校验后再切换连接，禁止在原 Schema 上盲目覆盖。

### 10.2 Cloudreve 与 MinIO

- SQLite：在获得一致性点后使用 SQLite 备份机制，执行 `PRAGMA integrity_check`；不能在写入中的数据库文件上直接做不一致复制。
- MinIO：启用版本控制或等价快照；备份 bucket policy、对象版本清单和关键对象 SHA-256，不记录访问密钥。
- 数据库对象引用和 MinIO 对象必须使用同一批次清单验收；回滚时同时回滚指针版本，不能只恢复一侧。

## 11. 验收 SQL

以下 SQL 只用于只读验收。Schema 名按环境实际配置替换；不包含任何连接信息。

### 11.1 表数量与结构版本

```sql
SELECT table_schema, COUNT(*) AS table_count,
       ROUND(SUM(data_length + index_length) / 1024 / 1024, 2) AS total_mib
FROM information_schema.tables
WHERE table_schema IN ('tos', 'tos_identity')
GROUP BY table_schema;

SELECT table_name, column_name, column_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'tos'
ORDER BY table_name, ordinal_position;

SELECT version, description, success
FROM tos_identity.flyway_schema_history
ORDER BY installed_rank;
```

### 11.2 首轮新字段覆盖率

```sql
SELECT
  COUNT(*) AS total_rows,
  SUM(tenant_id IS NULL) AS missing_tenant,
  SUM(actor_user_id IS NULL) AS missing_actor
FROM tos.tos_activity_records;

SELECT COUNT(*) AS missing_tenant
FROM tos.tos_automation_batches
WHERE tenant_id IS NULL;

SELECT COUNT(*) AS missing_tenant
FROM tos.tos_ticket_owner_schedules
WHERE deleted_at IS NULL AND tenant_id IS NULL;

SELECT COUNT(*) AS missing_tenant
FROM tos.tos_login_accounts
WHERE is_active = 1 AND tenant_id IS NULL;
```

### 11.3 逻辑 ID 孤儿检查

验收账号可以只读跨 Schema，运行时业务账号不能：

```sql
SELECT COUNT(*) AS orphan_tenants
FROM tos.tos_activity_records a
LEFT JOIN tos_identity.iam_tenant t ON t.tenant_id = a.tenant_id
WHERE a.tenant_id IS NOT NULL AND t.tenant_id IS NULL;

SELECT COUNT(*) AS orphan_actors
FROM tos.tos_activity_records a
LEFT JOIN tos_identity.iam_user u ON u.user_id = a.actor_user_id
WHERE a.actor_user_id IS NOT NULL AND u.user_id IS NULL;

SELECT COUNT(*) AS orphan_batches
FROM tos.tos_automation_batch_attempts a
LEFT JOIN tos.tos_automation_batches b ON b.batch_id = a.batch_id
WHERE b.batch_id IS NULL;

SELECT COUNT(*) AS orphan_jobs
FROM tos.tos_ticket_owner_schedule_jobs j
LEFT JOIN tos.tos_ticket_owner_schedules s ON s.schedule_id = j.schedule_id
WHERE s.schedule_id IS NULL;
```

全部结果必须为 `0`，否则不能进入 Contract。

### 11.4 重复与租户索引检查

```sql
SELECT tenant_id, activity_id, COUNT(*) AS duplicate_count
FROM tos.tos_activity_records
GROUP BY tenant_id, activity_id
HAVING COUNT(*) > 1;

SELECT table_name, index_name,
       GROUP_CONCAT(column_name ORDER BY seq_in_index) AS columns_in_order
FROM information_schema.statistics
WHERE table_schema = 'tos'
  AND table_name IN (
    'tos_activity_records',
    'tos_automation_batches',
    'tos_ticket_owner_schedules',
    'tos_login_accounts'
  )
GROUP BY table_name, index_name
ORDER BY table_name, index_name;
```

### 11.5 大 JSON 迁移检查

```sql
SELECT owner_type, payload_role, COUNT(*) AS object_count,
       SUM(content_length) AS content_bytes
FROM tos.tos_payload_objects
GROUP BY owner_type, payload_role;

SELECT COUNT(*) AS missing_object_pointer
FROM tos.tos_payload_objects
WHERE bucket = '' OR object_key = '' OR sha256 = '' OR content_length < 0;
```

SQL 只能校验元数据完整性。对象是否真实存在、大小和 SHA-256 是否一致必须通过受控 MinIO 验收程序检查；未通过前不能清空旧 JSON。

### 11.6 Cloudreve SQLite

```sql
PRAGMA integrity_check;
PRAGMA foreign_key_check;

SELECT COUNT(*) AS vendor_table_count
FROM sqlite_master
WHERE type = 'table'
  AND name NOT LIKE 'sqlite_%';
```

预期业务表数为 17，完整性检查返回 `ok`，外键检查无结果行。

## 12. 发布门禁

进入实施前必须逐项确认：

- 两台服务器 Schema 快照仍为同一版本；
- 备份已完成且恢复演练通过；
- 新索引在 218 大数据量环境完成执行时间和锁影响评估；
- 所有新查询从可信上下文取得租户，不能接受请求参数覆盖；
- 无法证明租户归属的存量数据有明确隔离和人工处理清单；
- MinIO 对象清单、SHA-256 和数据库引用一致；
- Cloudreve 供应商表零改动；
- 任意 `DROP`、`RENAME`、`NOT NULL` 收紧均有后续独立审批。

在这些门禁完成前，本文件只作为目标设计和迁移分析，不作为直接执行脚本。

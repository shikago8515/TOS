# TOS 数据库设计说明

更新时间：2026-08-10

本文件记录服务器 `tos` 数据库当前真实结构。数据库已重构为一套新的 `tos_*` 表，旧表已完成数据迁移并删除。

## 设计原则

- 以人员、模块、处理记录、文件产物为主线，首页看板和历史页面都从同一套记录表读取。
- 表名统一使用 `tos_` 前缀，字段名使用直观业务含义，避免旧表中自动化、Excel、发布记录各自散落。
- 自动化运行记录和本地 Excel 处理历史统一进入 `tos_activity_records`。
- 自动化结果文件、Excel 上传备份、本地处理产物统一进入 `tos_activity_files`。
- 凭据、模板、版本记录保留独立表，避免把安全数据或配置数据混入处理流水。

## 当前表总览

| 表名 | 当前行数 | 用途 |
| --- | ---: | --- |
| `tos_people` | 7 | 人员主数据，用于首页按人员分组、排序和展示。 |
| `tos_modules` | 24 | 模块主数据，维护模块归属人员、页面路径、模块类型。 |
| `tos_activity_records` | 115 | 统一处理记录表，承载自动化执行、本地 Excel/PDF 等处理历史。 |
| `tos_activity_files` | 226 | 统一文件产物表，承载结果文件、上传备份、MinIO 对象索引。 |
| `tos_module_templates` | 6 | 模块模板表，维护 Excel 模板等可下载模板文件。 |
| `tos_login_accounts` | 12 | 模块登录账号表，保存加密后的自动化登录凭据。 |
| `tos_release_records` | 223 | 版本更新记录表，支撑 `/release-updates` 历史时间线。 |
| `tos_oc_all_styles` | - | OC All Styles 主数据，保存 Season、实际 Pack、工厂及可空 Forecast。 |
| `tos_oc_factory_capacity` | - | Factory OC 月产能，输入和存储单位为 pcs。 |
| `tos_oc_import_batches` | - | OC Release 快照导入批次及当前有效批次标识。 |
| `tos_oc_release_orders` | - | Release 订单快照明细。 |
| `tos_oc_order_status_overrides` | - | `Factory Code + Month + Pack` 粒度的人工 Y/N 覆盖。 |
| `tos_oc_factories` | - | OC 工厂代码、当前名称和启停状态主数据。 |
| `tos_oc_data_revision` | 1 | OC 单行数据版本，用于多客户端变更检测。 |

OC 业务表行数随工厂计划和 Release 快照变化，因此不在本设计文档中固化环境行数；以目标数据库查询结果为准。

## 已删除旧表

迁移完成后已删除以下旧表：

`automation_credentials`, `automation_run_files`, `automation_runs`, `excel_templates`, `excel_upload_backups`, `process_history_records`, `release_announcements`, `release_update_records`

迁移对应关系：

| 旧表 | 新表 |
| --- | --- |
| `automation_runs` | `tos_activity_records` |
| `process_history_records` | `tos_activity_records` |
| `automation_run_files` | `tos_activity_files` |
| `excel_upload_backups` | `tos_activity_files` |
| `excel_templates` | `tos_module_templates` |
| `automation_credentials` | `tos_login_accounts` |
| `release_update_records` | `tos_release_records` |
| `release_announcements` | 无有效数据，删除 |

## 表结构

### `tos_people`

用途：人员维表，首页左侧人员分组和参与人员统计使用。

| 字段 | 类型 | 可空 | 键 | 默认值 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `person_id` | `varchar(64)` | 否 | PK |  | 人员唯一标识，如 `jessica`。 |
| `person_name` | `varchar(96)` | 否 |  |  | 中文或业务展示名。 |
| `person_name_en` | `varchar(96)` | 否 |  |  | 英文展示名。 |
| `sort_order` | `int` | 否 |  | `100` | 首页和导航排序。 |
| `is_active` | `tinyint(1)` | 否 |  | `1` | 是否启用。 |
| `created_at` | `timestamp` | 否 |  | `CURRENT_TIMESTAMP` | 创建时间。 |
| `updated_at` | `timestamp` | 否 |  | `CURRENT_TIMESTAMP` | 更新时间，自动更新。 |

索引：`PRIMARY(person_id)`

### `tos_modules`

用途：模块维表，定义模块属于谁、是什么类型、前端跳转到哪里。

| 字段 | 类型 | 可空 | 键 | 默认值 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `module_id` | `varchar(128)` | 否 | PK |  | 模块唯一标识。 |
| `person_id` | `varchar(64)` | 否 | IDX |  | 归属人员，对应 `tos_people.person_id`。 |
| `module_name` | `varchar(255)` | 否 |  |  | 中文模块名。 |
| `module_name_en` | `varchar(255)` | 否 |  |  | 英文模块名。 |
| `module_type` | `varchar(64)` | 否 | IDX | `excel` | 模块类型，如 `excel`、`browser-automation`、`pdf`。 |
| `page_path` | `varchar(255)` | 否 |  |  | 前端页面路径。 |
| `sort_order` | `int` | 否 |  | `100` | 人员下模块排序。 |
| `is_active` | `tinyint(1)` | 否 |  | `1` | 是否启用。 |
| `created_at` | `timestamp` | 否 |  | `CURRENT_TIMESTAMP` | 创建时间。 |
| `updated_at` | `timestamp` | 否 |  | `CURRENT_TIMESTAMP` | 更新时间，自动更新。 |

索引：`PRIMARY(module_id)`, `idx_tos_modules_person(person_id, sort_order)`, `idx_tos_modules_type(module_type)`

### `tos_activity_records`

用途：统一处理流水。首页“今日处理/成功/失败/人员动态/最近处理”以及自动化记录列表都从这里读取。

| 字段 | 类型 | 可空 | 键 | 默认值 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `id` | `bigint unsigned` | 否 | PK |  | 自增主键。 |
| `activity_id` | `varchar(128)` | 否 | UK |  | 业务记录 ID，自动化 run_id 或本地处理 record_id。 |
| `module_id` | `varchar(128)` | 否 | IDX |  | 关联模块。 |
| `person_id` | `varchar(64)` | 否 | IDX |  | 记录归属人员。 |
| `activity_type` | `varchar(64)` | 否 | IDX | `excel` | 记录类型，如 `automation`、`excel`、`pdf`。 |
| `activity_name` | `varchar(255)` | 否 |  |  | 展示名称。 |
| `status` | `varchar(32)` | 否 | IDX | `pending` | 状态，如 `success`、`failed`、`running`、`error`。 |
| `status_label` | `varchar(32)` | 否 |  |  | 中文状态，如成功、失败、执行中。 |
| `message` | `text` | 是 |  |  | 用户可读消息。 |
| `technical_message` | `text` | 是 |  |  | 技术错误或详细消息。 |
| `result_json` | `longtext` | 是 |  |  | 自动化结果 JSON。 |
| `metadata_json` | `longtext` | 是 |  |  | 本地处理输入文件、输出文件、摘要等扩展信息。 |
| `duration_ms` | `bigint unsigned` | 否 |  | `0` | 处理耗时。 |
| `started_at` | `datetime` | 是 |  |  | 开始时间。 |
| `finished_at` | `datetime` | 是 |  |  | 完成时间。 |
| `retention_at` | `datetime` | 是 | IDX |  | 下载中心预计清理时间。 |
| `retention_hold` | `tinyint(1)` | 否 | IDX | `0` | 是否暂停自动清理。 |
| `retention_policy_days` | `smallint unsigned` | 是 |  |  | 计算清理时间时采用的保留天数。 |
| `created_at` | `datetime` | 否 | IDX | `CURRENT_TIMESTAMP` | 业务发生时间。 |
| `updated_at` | `timestamp` | 否 |  | `CURRENT_TIMESTAMP` | 更新时间，自动更新。 |
| `source_system` | `varchar(96)` | 否 |  | `tos` | 数据来源，如 `web-automation`、`frontend.process-history`、`backend.result-history`。 |

索引：`PRIMARY(id)`, `uq_tos_activity_id(activity_id)`, `idx_tos_activity_created(created_at)`, `idx_tos_activity_person_created(person_id, created_at)`, `idx_tos_activity_module_created(module_id, created_at)`, `idx_tos_activity_status_created(status, created_at)`, `idx_tos_activity_type_created(activity_type, created_at)`, `idx_tos_activity_retention(retention_hold, status, retention_at, id)`

### `tos_download_retention_settings` / `tos_download_retention_runs`

用途：前者保存全局下载中心保留策略；后者记录每次定时或手动预演/清理的候选数、删除数、释放空间和失败原因。MinIO 删除仍由 `tos_object_cleanup_jobs` 异步执行，保留策略表不直接保存对象凭据。

### `tos_activity_files`

用途：统一记录处理相关文件。自动化源文件、结果文件、失败明细、Excel 上传备份、Excel 历史结果文件、本地输出都写入这里。

| 字段 | 类型 | 可空 | 键 | 默认值 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `file_id` | `bigint unsigned` | 否 | PK |  | 自增主键。 |
| `activity_id` | `varchar(128)` | 否 | IDX |  | 关联 `tos_activity_records.activity_id`。 |
| `file_role` | `varchar(64)` | 否 |  |  | 文件角色，如 `source_excel`、`result_excel`、`result_file`、`upload_backup`。 |
| `file_role_label` | `varchar(96)` | 否 |  |  | 中文文件角色。 |
| `storage_provider` | `varchar(32)` | 否 |  | `minio` | 存储类型，如 `minio`、`local-path`。 |
| `bucket` | `varchar(128)` | 否 |  |  | MinIO bucket。 |
| `object_key` | `varchar(1024)` | 否 |  |  | MinIO object key 或本地路径。 |
| `file_name` | `varchar(255)` | 否 |  |  | 原始文件名或展示文件名。 |
| `content_type` | `varchar(128)` | 否 |  |  | MIME 类型。 |
| `file_size` | `bigint unsigned` | 否 |  | `0` | 文件大小。 |
| `sha256` | `char(64)` | 否 |  |  | 文件哈希。 |
| `archive_key` | `char(32)` | 是 | UQ |  | 处理结果稳定幂等键；旧记录可为空。 |
| `availability_status` | `varchar(16)` | 否 | IDX | `unknown` | 对象状态：`unknown`、`available`、`missing`、`superseded`。 |
| `availability_checked_at` | `datetime` | 是 |  |  | 最近一次对象可用性核对时间。 |
| `unavailable_reason` | `varchar(255)` | 否 |  |  | 脱敏不可用原因；可用/未知时为空。 |
| `created_at` | `timestamp` | 否 |  | `CURRENT_TIMESTAMP` | 归档时间。 |

索引：`PRIMARY(file_id)`, `uq_tos_activity_file_object(activity_id, file_role, object_key, file_name)`, `uq_tos_activity_file_archive(activity_id, file_role, archive_key)`, `idx_tos_activity_files_activity(activity_id, created_at)`, `idx_tos_activity_file_available(activity_id, file_role, storage_provider, availability_status, file_id)`

### `tos_module_templates`

用途：模块模板中心。前端模板中心和下载接口使用。

| 字段 | 类型 | 可空 | 键 | 默认值 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `template_id` | `bigint unsigned` | 否 | PK |  | 自增主键。 |
| `module_id` | `varchar(128)` | 否 | IDX |  | 所属模块。 |
| `template_key` | `varchar(128)` | 否 |  | `default` | 模板业务键。 |
| `template_name` | `varchar(255)` | 否 |  |  | 模板展示名称。 |
| `bucket` | `varchar(128)` | 否 |  |  | MinIO bucket。 |
| `object_key` | `varchar(1024)` | 否 |  |  | MinIO object key。 |
| `file_name` | `varchar(255)` | 否 |  |  | 原始文件名。 |
| `content_type` | `varchar(128)` | 否 |  |  | MIME 类型。 |
| `file_size` | `bigint unsigned` | 否 |  | `0` | 文件大小。 |
| `sha256` | `char(64)` | 否 |  |  | 文件哈希。 |
| `is_active` | `tinyint(1)` | 否 |  | `1` | 是否启用。 |
| `created_at` | `timestamp` | 否 |  | `CURRENT_TIMESTAMP` | 创建时间。 |
| `updated_at` | `timestamp` | 否 |  | `CURRENT_TIMESTAMP` | 更新时间，自动更新。 |

索引：`PRIMARY(template_id)`, `uq_tos_module_templates(module_id, template_key)`, `idx_tos_module_templates_module(module_id, is_active)`

### `tos_login_accounts`

用途：自动化登录账号。密码只保存加密密文，前端只回显账号名。

| 字段 | 类型 | 可空 | 键 | 默认值 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `account_id` | `bigint unsigned` | 否 | PK |  | 自增主键。 |
| `module_id` | `varchar(128)` | 否 | IDX |  | 所属自动化模块。 |
| `account_key` | `varchar(128)` | 否 |  | `default` | 账号槽位，如 `default`。 |
| `username` | `varchar(255)` | 否 |  |  | 登录账号。 |
| `password_ciphertext` | `text` | 否 |  |  | 加密后的密码密文。 |
| `is_active` | `tinyint(1)` | 否 |  | `1` | 是否启用。 |
| `created_at` | `timestamp` | 否 |  | `CURRENT_TIMESTAMP` | 创建时间。 |
| `updated_at` | `timestamp` | 否 |  | `CURRENT_TIMESTAMP` | 更新时间，自动更新。 |

索引：`PRIMARY(account_id)`, `uq_tos_login_accounts(module_id, account_key)`, `idx_tos_login_accounts_module(module_id, is_active)`

### `tos_release_records`

用途：版本发布和更新历史。`/release-updates` 页面和部署同步流程使用。

| 字段 | 类型 | 可空 | 键 | 默认值 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `release_id` | `bigint unsigned` | 否 | PK |  | 自增主键。 |
| `release_key` | `varchar(160)` | 否 | UK |  | 发布记录唯一键。 |
| `release_version` | `varchar(64)` | 否 |  |  | 版本号。 |
| `release_date` | `date` | 是 | IDX |  | 发布日期。 |
| `change_type` | `varchar(32)` | 否 |  | `improved` | 变更类型，如 `added`、`improved`、`fixed`。 |
| `page_name` | `varchar(255)` | 否 |  |  | 页面或模块名称。 |
| `page_path` | `varchar(255)` | 否 | IDX |  | 页面路径。 |
| `title` | `varchar(255)` | 否 |  |  | 更新标题。 |
| `description` | `text` | 是 |  |  | 更新描述。 |
| `created_by` | `varchar(96)` | 否 |  | `system` | 创建来源。 |
| `created_at` | `timestamp` | 否 |  | `CURRENT_TIMESTAMP` | 创建时间。 |
| `updated_at` | `timestamp` | 否 |  | `CURRENT_TIMESTAMP` | 更新时间，自动更新。 |

索引：`PRIMARY(release_id)`, `uq_tos_release_key(release_key)`, `idx_tos_release_date(release_date, release_id)`, `idx_tos_release_page(page_path)`

## OC Available 数据模型

OC 模块不使用物理外键。历史业务表保留写入时的 `factory_name` 快照，查询展示优先使用 `tos_oc_factories` 中的当前名称；所有受支持的新写入由后端校验 Factory Code 必须存在且为 active。

### `tos_oc_all_styles`

用途：保存款式、Season、实际 Pack、工厂和 Forecast。`FC Month` 与 `FC Quantity` 允许同时为空，但不允许只填写一个；同空记录不贡献 Forecast 或 Planned 数量，仍保留实际 Pack 和 Working Number 归属以映射 Release Existing。

| 字段 | 类型 | 可空 | 键/默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `id` | `bigint unsigned` | 否 | PK, auto increment | 记录主键。 |
| `pack` | `varchar(64)` | 否 |  | 实际 Pack 名称，不保存 Season 占位值。 |
| `season` | `varchar(96)` | 否 | `''` | Season，如 `SS27`。 |
| `working_number` | `varchar(128)` | 否 |  | Working Number。 |
| `factory_code` | `varchar(64)` | 否 |  | 工厂代码。 |
| `factory_name` | `varchar(255)` | 否 | `''` | 写入时工厂名称快照。 |
| `merch` | `varchar(128)` | 否 | `''` | Merch。 |
| `fc_month` | `char(7)` | 是 |  | Forecast 月份，格式 `YYYY-MM`。 |
| `fc_quantity` | `decimal(18,2)` | 是 |  | Forecast 数量，单位 pcs。 |
| `fc_month_key` | `char(7)` | 否 | generated stored | `COALESCE(fc_month, '')`，用于把空月份纳入业务唯一键。 |
| `source_system` | `varchar(32)` | 否 | `manual` | 数据来源。 |
| `created_by` / `updated_by` | `varchar(96)` | 否 | `tos-user` | 创建和更新来源。 |
| `created_at` / `updated_at` | `timestamp` | 否 | current timestamp | 创建和更新时间，`updated_at` 自动更新。 |

索引：`PRIMARY(id)`, `uq_tos_oc_all_styles_business_v2(working_number, factory_code, pack, fc_month_key)`, `idx_tos_oc_all_styles_factory_month(factory_code, fc_month)`, `idx_tos_oc_all_styles_pack_month(pack, fc_month)`, `idx_tos_oc_all_styles_working(working_number)`。

Forecast 成对规则由 Pydantic 请求模型、Excel 导入解析和批量保存入口统一校验；数据库使用可空列和 `fc_month_key` 唯一索引保证空月份业务键不会重复，但不单独使用 `CHECK` 约束表达成对规则。

### `tos_oc_factory_capacity`

用途：保存每个工厂每月的 Factory OC。Month 和 OC 必填，`capacity_value` 非负，输入和存储单位为 pcs。

| 字段 | 类型 | 可空 | 键/默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `id` | `bigint unsigned` | 否 | PK, auto increment | 记录主键。 |
| `factory_code` | `varchar(64)` | 否 |  | 工厂代码。 |
| `factory_name` | `varchar(255)` | 否 | `''` | 写入时工厂名称快照。 |
| `capacity_month` | `char(7)` | 否 |  | 月份，格式 `YYYY-MM`。 |
| `capacity_value` | `decimal(18,2)` | 否 | `0` | OC，单位 pcs。 |
| `source_system` | `varchar(32)` | 否 | `manual` | 数据来源。 |
| `created_by` / `updated_by` | `varchar(96)` | 否 | `tos-user` | 创建和更新来源。 |
| `created_at` / `updated_at` | `timestamp` | 否 | current timestamp | 创建和更新时间。 |

索引：`PRIMARY(id)`, `uq_tos_oc_factory_capacity_business(factory_code, capacity_month)`, `idx_tos_oc_factory_capacity_month(capacity_month, factory_code)`。列表与导出查询额外按 `factory_code ASC, capacity_month ASC` 稳定排序。

### `tos_oc_import_batches` 与 `tos_oc_release_orders`

`tos_oc_import_batches` 记录 Release 完整快照的文件哈希、导入状态、有效标记、数量和错误摘要；相同 `import_type + source_file_sha256` 只保留一个批次。`tos_oc_release_orders` 保存批次下的 `working_number`、`order_quantity`、`podd` 和源行号，数量单位为 pcs。

关键索引：

- `tos_oc_import_batches`: `PRIMARY(batch_id)`, `uq_tos_oc_import_batch_file(import_type, source_file_sha256)`, `idx_tos_oc_import_batch_active(import_type, is_active, created_at)`。
- `tos_oc_release_orders`: `PRIMARY(id)`, `idx_tos_oc_release_batch(batch_id)`, `idx_tos_oc_release_working_podd(working_number, podd)`。

成功导入的新快照会在同一事务中切换 active 批次并递增 revision；相同文件的重复导入是 no-op，不递增 revision。

### `tos_oc_order_status_overrides`

用途：保存人工 Y/N。业务键固定为 `factory_code + order_month + pack`；`status` 只能为 `Y` 或 `N`。恢复默认值通过删除该业务键记录完成，不写入第三种状态。

主要字段：`id`、`factory_code`、`order_month`、`pack`、`status`、`updated_by`、`created_at`、`updated_at`。

索引：`PRIMARY(id)`, `uq_tos_oc_status_override_business(factory_code, order_month, pack)`, `idx_tos_oc_status_override_month(order_month, factory_code)`。

### `tos_oc_factories`

用途：统一 Factory Code 与当前显示名称，并控制是否允许新业务数据选择。

| 字段 | 类型 | 可空 | 键/默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `factory_code` | `varchar(64)` | 否 | PK | 规范化为大写，创建后不可修改。 |
| `factory_name` | `varchar(255)` | 否 | `''` | 当前显示名称。 |
| `is_active` | `tinyint(1)` | 否 | `1` | 是否允许出现在新写入下拉和已有值筛选中。 |
| `created_by` / `updated_by` | `varchar(128)` | 否 | `''` | 创建和更新来源。 |
| `created_at` / `updated_at` | `timestamp` | 否 | current timestamp | 创建和更新时间。 |

索引：`PRIMARY(factory_code)`。确认的初始数据为 `1L8006 - DDSLT`、`1L8012 - VENT`、`3LP001 - XO`；迁移还会从 All Styles 和 Factory OC 现有数据合并回填工厂。

### `tos_oc_data_revision`

用途：为 OC 受支持写入提供单调递增的数据版本。表固定使用 `id=1` 的一行。

| 字段 | 类型 | 可空 | 键/默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `id` | `tinyint unsigned` | 否 | PK | 固定为 1。 |
| `revision` | `bigint unsigned` | 否 | `0` | 每个成功 OC 写事务递增一次。 |
| `updated_at` | `timestamp` | 否 | current timestamp | 最近递增时间，自动更新。 |

Factories、All Styles、Factory OC、有效 Release 导入和 Y/N 覆盖通过 TOS API 成功写入时，在业务事务内递增 revision。直接绕过 API 修改数据库不会自动递增，不属于受支持写入路径。

## OC Schema 迁移与回滚

后端启动时，`utils/mysql_store.py::ensure_schema()` 先按 `SCHEMA_DDL` 执行所有 `CREATE TABLE IF NOT EXISTS`，再调用 `utils/oc_schema.py::ensure_oc_schema()`。兼容迁移按以下顺序执行：

1. 将既有 `tos_oc_all_styles.fc_month`、`fc_quantity` 调整为可空。
2. 不存在时增加 stored generated `fc_month_key`。
3. 删除旧 `uq_tos_oc_all_styles_business`，并确保新 `uq_tos_oc_all_styles_business_v2` 存在。
4. 为旧环境的 `tos_oc_factories` 补齐 `is_active`、`created_by`、`updated_by`。
5. 从 All Styles、Factory OC 回填工厂，再幂等写入三个确认工厂。
6. 幂等确保 `tos_oc_data_revision(id=1)` 存在，不覆盖已有 revision。

每个 `ALTER` 前均通过 `information_schema.COLUMNS` 或 `information_schema.STATISTICS` 检查当前状态；重复启动不会重复添加列、重复创建索引、覆盖非空工厂名称或重置 revision。

本迁移没有自动 down migration。生产回滚优先恢复上一版应用并保留新增表和可空列，以便重新前滚；执行 schema 级回滚前必须先备份数据库并停止所有 OC 写入。若必须恢复旧 All Styles 约束，应先处理所有空 Forecast 对并确认旧业务键无重复，再依次删除 `uq_tos_oc_all_styles_business_v2`、删除 `fc_month_key`、将 `fc_month`/`fc_quantity` 恢复为 `NOT NULL`、重建 `uq_tos_oc_all_styles_business(working_number, factory_code, pack, fc_month)`。`tos_oc_factories` 和 `tos_oc_data_revision` 只有在确认旧应用不再引用且数据已备份后才能删除；默认回滚不删除这两张表。

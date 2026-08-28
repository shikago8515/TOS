# 下载中心文件保留与自动清理

## 目标

下载中心以 MySQL 为生命周期主源。默认保留策略为 60 天，只有管理员显式启用后才运行；首次上线默认开启预演模式，不删除数据。

清理范围包括：

- `tos_activity_records` 中已结束且到期的执行记录。
- `tos_automation_batches` 和 `tos_automation_batch_attempts` 中与记录关联或独立存在的终态批次。
- `tos_activity_files` 中的文件索引。
- 对应 MinIO 对象，由持久化清理队列异步删除。

`running`、`started`、`pending`、`processing`、`partial`、`interrupted` 不进入自动清理范围，避免删除运行中或可断点恢复的数据。

## 数据一致性

清理扫描器不在 MySQL 事务中调用 MinIO。每批处理按以下顺序执行：

1. 使用 MySQL 命名锁保证多实例只有一个扫描器运行。
2. 把批次 `source_file_json`、`checkpoint_json` 和 attempt `result_json` 中的对象引用补录到 `tos_activity_files`。
3. 锁定到期记录和批次。
4. 同一事务写入删除墓碑和 `tos_object_cleanup_jobs`。
5. 删除 attempt、batch、file 和 activity 行并提交。
6. 唤醒对象清理 Worker；MinIO 失败按队列重试。

共享对象在物理删除前再次查询 `tos_activity_files`。只要还有其他记录引用，清理任务会完成但不删除该对象。

## 配置

默认配置位于 `tms-backend/config/settings.example.yaml`：

```yaml
download_center:
  retention:
    enabled: false
    retention_days: 60
    scan_interval_seconds: 3600
    batch_size: 500
    dry_run: true
```

管理员在下载中心保存设置后，数据库 `tos_download_retention_settings` 覆盖文件默认值。

管理 API：

- `GET /api/download-center/retention/status`
- `GET /api/download-center/retention/preview`
- `PUT /api/download-center/retention/settings`
- `POST /api/download-center/retention/run`

以上接口均要求管理员权限。

## 上线步骤

1. 部署后保持 `enabled=false`，确认数据库迁移成功。
2. 在管理端设置 60 天、启用自动清理并保持“预演模式”。
3. 至少观察一周，核对预计记录数、文件数、空间和失败队列。
4. 确认预演候选范围后，关闭预演模式并手动执行一次真实清理。
5. 确认下载中心、断点续跑、MinIO 对象和清理队列一致后，交由每小时扫描器运行。

## MinIO 生命周期兜底

MinIO ILM 不能替代应用清理，否则会留下仍可见但无法下载的 MySQL 文件索引。应用清理稳定前保留现有 180 天规则；稳定后可将 ILM 设置为 90 天，晚于应用的 60 天策略，用于兜底孤儿对象。

如果 bucket 开启版本控制，还要配置非当前版本和删除标记过期，否则普通删除只会生成 delete marker，不能及时释放空间。

## 跨站镜像站点的额外门禁

业务站点如果计划在完整数据已镜像到公司归档站后缩短本地保留期，不能只依据 `retention_at` 删除。
真实删除前还必须证明同一 `activity_id` 的全部源文件和结果文件镜像任务均已完成，并通过接收端
MySQL 索引、对象大小和 SHA-256 对账。任何 `waiting_config`、`queued`、`processing`、`retry_wait`、
`failed` 或缺少结果文件的记录都必须继续保留。

当前扫描器尚未实现这项跨站确认条件，因此已启用镜像的北京等站点仍应保持 `enabled=false`，或只启用
`dry_run=true`。在镜像状态门禁、接收端对账和断网恢复验收全部上线之前，不得因为公司服务器已有部分
副本就启用真实删除。公司镜像 bucket 也不能直接作为训练集；训练候选的授权、脱敏、版本和删除传播
由独立流程管理。

## 运维检查

- 管理端“清理失败”必须为 0。
- `tos_object_cleanup_jobs` 中 `failed` 任务需要保留并排查，不能定时抹除。
- `tos_download_retention_runs` 记录每次预演和真实执行的候选数、删除数及错误。
- 完成的对象清理任务保留 30 天；清理运行记录保留 180 天；无任何关联的墓碑保留 365 天。

# Excel/PDF 处理文件历史归档、镜像与下载

本文档说明共享 Excel/PDF 处理链路的源文件、历史结果如何在本站归档，并可选异步镜像到另一台 TOS 服务器。

## 目标

- 当前处理结果下载保持兼容：各模块继续保留旧 `/download/{filename}` 接口。
- 历史结果下载走服务器持久化：结果文件进服务器 MinIO `tos-results` bucket，索引写入 MySQL `tos_activity_files`。
- 本地后端不默认连接本机 MinIO，也不保存服务器 MinIO 密钥。
- 项目后端单元测试和 CI 通过 `TOS_PROCESS_HISTORY_DISABLE_LOCAL_ARCHIVE=true` 跳过本地归档尝试，不要求开发机或 runner 提供 MinIO。
- 前端不接触归档 token、MinIO access key/secret 或 MySQL 连接串。
- 北京等业务站点保持本站归档和下载，同时可把源文件与结果异步镜像到公司测试服务器；镜像故障不改变业务接口成败。

## 数据流

1. 用户在本地前端上传 Excel 并点击处理。
2. 本地后端执行对应模块逻辑，生成当前结果文件。
3. 本地后端读取 `TOS_PROCESS_HISTORY_ARCHIVE_URL`、`TOS_PROCESS_HISTORY_ARCHIVE_WRITER_ID` 和 `TOS_PROCESS_HISTORY_ARCHIVE_TOKEN`。
4. 如果配置存在，本地后端把结果文件和历史元数据 POST 到服务器 `/api/process-history/result-files`。
5. 服务器后端用 `writer id` 找到部署时配置的 token SHA-256 与固定租户/账号，校验成功后写入：
   - MinIO bucket：`tos-results`
   - object key：`process-results/{moduleId}/{yyyy}/{mm}/{dd}/{requestId}/result_file/{timestamp}-{filename}`
   - MySQL：`tos_activity_records` 和 `tos_activity_files`，其中 `file_role='result_file'`
   - 当前可信请求的 `tenant_id`、`actor_user_id` 和用户名快照；结果记录创建时即写入归属，不依赖前端随后补写
6. 服务器返回 `history_id`、`result_file_id`、`result_download_path`、`result_file` 和 `result_download_backend_target='remote'`。
7. 前端把记录合并到本机最近 20 条缓存；有远程下载路径时，顶部“下载历史结果”走服务器后端下载。

跨站镜像是独立的第二条链路：源文件落盘或结果生成后先写入持久 Outbox，后台 Worker 再调用目标服务器的 `source-files` / `result-files` 接口。主站的 MinIO/MySQL 归档、当前结果下载和历史下载均不切换到镜像站。没有结果文件的受控失败通过同级 `failures` 接口写入，并沿用相同 writer binding。

当接收端位于需要浏览器登录的公网 TOS 入口后方时，Nginx 只允许精确的
`POST /tos/desktop-api/api/process-history/source-files`、`result-files` 与 `failures` 跳过 Java 浏览器会话鉴权。
这三个 location 必须清空 Cookie、Authorization 和全部可信身份头，只转发
`X-TOS-History-Writer-Id` 与 `X-TOS-History-Write-Token`。Nginx 先通过内部
`/_tos_process_history_archive_auth` 子请求验证凭据，再读取和转发最大 `128m` 的 multipart body；
归档路由还必须使用独立的请求速率与并发连接限制。FastAPI 在真正写入前再次校验凭据，且租户/用户
范围只来自服务器 writer 绑定；multipart 中的身份字段只用于一致性检查，不能选择写入范围。不得把整个
`/api/process-history/**` 设为匿名，也不得把 MinIO 或 MySQL 端口暴露给发送站点。

## 接口

服务器归档接口：

```text
POST /api/process-history/result-files
Header: X-TOS-History-Writer-Id: <deployment writer id>
Header: X-TOS-History-Write-Token: <server write token>
Content-Type: multipart/form-data
```

必填字段：

- `moduleId`
- `requestId`
- `originalFilename`
- `file`

可选字段：

- `moduleName`
- `status`
- `durationMs`
- `message`
- `inputFiles`
- `outputFile`
- `summary`
- `createdAt`
- `contentType`

无结果文件的失败记录接口：

```text
POST /api/process-history/failures
Header: X-TOS-History-Writer-Id: <deployment writer id>
Header: X-TOS-History-Write-Token: <server write token>
Content-Type: application/x-www-form-urlencoded
```

必填字段为 `moduleId`、`requestId`；可选字段为 `message`、`durationMs`。发送端不得提交租户或用户字段，接收端只使用 writer binding 决定写入范围。

历史下载接口：

```text
GET /api/process-history/files/{file_id}/download
```

该接口只允许下载非 automation 的 `result_file`，并通过后端代理从 MinIO streaming 返回文件。

## 环境变量

服务器后端（推荐，公网跨站归档必须使用）：

```text
TOS_PROCESS_HISTORY_WRITER_BINDINGS_JSON=[{"id":"beijing-site","tokenSha256":"<64-char-sha256>","tenantId":"<iam-tenant-uuid>","actorUserId":"<iam-user-uuid>","actorUsername":"beijing-archive"}]
TOS_EXCEL_UPLOAD_BACKUP_ENABLED=true
```

每个发送站使用独立 `id` 和随机 token；接收端只保存 token 的 SHA-256。绑定中的租户 ID、用户 ID
必须是 Java IAM 中真实、不可变的规范 UUID。JSON 无法解析、字段不完整、重复 `id` 或 hash 格式错误时，
接收端以 `503` 安全失败，不接受任何该类写入。

旧 `TOS_PROCESS_HISTORY_WRITE_TOKEN` 仅保留给单一内部服务兼容使用；启用时必须同时配置
`TOS_PROCESS_HISTORY_SERVICE_TENANT_ID`、`TOS_PROCESS_HISTORY_SERVICE_USER_ID` 和
`TOS_PROCESS_HISTORY_SERVICE_USERNAME`。旧 token 的请求体身份不能覆盖这个固定服务身份；完成
writer 绑定迁移后应移除旧共享 token。

本地后端：

```text
TOS_PROCESS_HISTORY_ARCHIVE_URL=https://ai.tomwell.net:56130/tos/desktop-api/api/process-history/result-files
TOS_PROCESS_HISTORY_ARCHIVE_WRITER_ID=<assigned-writer-id>
TOS_PROCESS_HISTORY_ARCHIVE_TOKEN=<assigned-random-token>
```

本地单元测试 / CI：

```text
TOS_PROCESS_HISTORY_DISABLE_LOCAL_ARCHIVE=true
```

业务站点向公司测试服务器镜像时，仅在发送端私有环境设置：

```text
TOS_PROCESS_ARTIFACT_MIRROR_ENABLED=true
TOS_PROCESS_ARTIFACT_MIRROR_BASE_URL=<target-backend-base-url>
TOS_PROCESS_ARTIFACT_MIRROR_WRITER_ID=<assigned-writer-id>
TOS_PROCESS_ARTIFACT_MIRROR_TOKEN=<target-write-token>
TOS_PROCESS_ARTIFACT_MIRROR_OUTBOX_MAX_BYTES=10737418240
```

接收端 `TOS_PROCESS_HISTORY_WRITER_BINDINGS_JSON` 中必须存在相同 writer id，且其 `tokenSha256`
必须与发送端 mirror token 的 SHA-256 匹配。公司测试服务器作为接收端时不应再把镜像指向自己。

注意：

- token 值只能放在环境变量、服务器私有配置或已忽略的本机私有配置中。
- 不要提交 `settings.yaml`、`.env.server`、MinIO 密钥、MySQL 密码或归档 token。
- 不要把 token 写入命令历史、remote URL、日志或提交信息。
- `TOS_PROCESS_HISTORY_DISABLE_LOCAL_ARCHIVE` 只用于本地测试隔离；服务器真实归档仍应使用远程归档接口或服务器侧受控 MinIO/MySQL 配置。
- 服务端页面直接处理 Excel/PDF 时，业务端点必须注入当前可信 `DataScope` 并显式传给共享归档函数；后台线程和 Agent 工具不得依赖隐式请求上下文。
- 通用 Excel 智能处理的后台归档队列只持久化租户 ID、用户 ID 和用户名快照，不写权限、Cookie、Token 或代理密钥；该范围供本站 local 归档使用，writer-authenticated remote 上传会忽略它。
- 远程 writer 代表部署级服务身份，发送端不得转发当前终端用户的上述三项归属字段；这样同一业务站点的多个用户都统一落到接收端绑定的服务账号。接收端仍兼容旧客户端的三项完整声明，但只把它们作为一致性断言；任何与 binding 不一致的声明返回 `403`，且发生在 MinIO/MySQL 写入前。
- 服务器发布前置检查要求 `TOS_EXCEL_UPLOAD_BACKUP_ENABLED=true`；若启用跨站镜像，还会要求 base URL、writer id 与 token 同时存在，避免不完整配置导致静默停备份。
- 镜像 Outbox 只保存最小任务元数据和 payload，不保存 token。目标服务器只接受 basename、受支持扩展名和格式合法的 module/request/archive/file-role 标识。

## 前端规则

- 顶部“下载结果”下载当前刚生成的本地结果文件。
- `result_file` / `output_file` 同时兼容历史文件名和带 `downloadPath` 的归档对象，页面统一通过 `shared/process/processHistory.ts` 解析；当前本地下载失败且归档地址可用时，自动回退到服务器归档文件。
- 顶部“下载历史结果”下载当前模块最新一条带 `resultDownloadPath` 的历史结果文件。
- 没有可下载历史结果时，“下载历史结果”禁用，并通过 title 提示历史结果未归档。
- 右侧 `ProcessHistoryPanel` 只展示处理记录、输入文件和结果文件名，不显示行内下载按钮。

## 失败策略

- 本地/CI 设置 `TOS_PROCESS_HISTORY_DISABLE_LOCAL_ARCHIVE=true` 且未配置远程归档：不尝试连接本机 MinIO，返回 `history_warnings`。
- 服务器侧本地归档依赖受控 MinIO/MySQL 配置；不可用时返回 `history_warnings`，不要求普通开发机模拟该环境。
- 服务器归档接口未部署、token 不匹配、服务器 MinIO/MySQL 不可用：当前处理不失败，当前结果仍可通过旧“下载结果”下载；镜像任务保留并按退避策略重试。
- 源文件镜像以 `running` 状态补建记录时必须使用 preserve 模式；若同一 `requestId` 已是 `success`、`failed`、`error` 或 `dead`，不得被异步到达的源文件回退为运行中。
- 旧记录不会自动补历史结果文件；需要功能上线并配置服务器归档后重新处理一次，才会生成可下载历史 Excel。
- 跨站镜像不等于可直接训练。镜像 bucket 是原始隔离区；进入训练集前仍需授权、脱敏、去重、质量筛选、数据版本和删除追踪。

## 两站存储拓扑与训练候选边界

- 北京等业务站点是近期业务主站：源文件和结果文件都先写本站 MinIO/MySQL，处理与用户下载不依赖跨站网络。
- 公司测试服务器是长期完整归档站：通过持久 Outbox 异步接收同一 `requestId` 下的源文件、结果文件和租户/用户归属，不采用“源文件只在公司、结果只在业务站点”的拆分保存。
- 业务站点只有在源文件和结果文件镜像任务均为 `completed`、接收端 MySQL 索引存在且对象 SHA-256/大小一致后，才具备缩短本站保留期的前提。镜像失败、`waiting_config`、`retry_wait` 或缺少结果文件时不得提前删除本站文件。
- 当前下载中心保留扫描器尚未把跨站镜像状态作为删除条件。启用“镜像成功后缩短北京保留期”前必须先实现并验证该门禁；在此之前北京保持自动清理关闭或 `dry_run=true`。
- 公司镜像 bucket 仍是受控原始归档区，不是训练集。训练数据必须通过独立的候选清单与审批流程复制到隔离 bucket，记录来源 `requestId`、源/结果 SHA-256、授权、脱敏规则、数据集版本和删除追踪；生产下载接口不得直接读取训练 bucket。

## 验证

后端目标测试：

```powershell
cd tms-backend
python -m unittest tests.test_process_history_api tests.test_excel_result_history tests.test_process_artifact_mirror tests.test_excel_smart_archive_outbox -v
```

前端目标和完整检查：

```powershell
cd tms-frontend
npm run lint
npm run typecheck
npm run test
```

跨模块验证：

```powershell
npm run check:quick
```

手工集成检查：

1. 服务器后端部署本接口并配置 `TOS_PROCESS_HISTORY_WRITER_BINDINGS_JSON`。
2. 本地后端配置 `TOS_PROCESS_HISTORY_ARCHIVE_URL`、`TOS_PROCESS_HISTORY_ARCHIVE_WRITER_ID` 和 `TOS_PROCESS_HISTORY_ARCHIVE_TOKEN`。
3. 重新处理任一 Excel 模块，例如 Jane 成品表。
4. 确认响应包含 `result_download_backend_target='remote'` 和 `result_download_path`。
5. 前端顶部“下载历史结果”可下载服务器归档 Excel。

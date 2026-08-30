# 本地服务入口

新电脑首次初始化时，先生成被 Git 忽略的 Identity 本地配置。脚本只在
`tms-identity-service/.env` 不存在时写入不同的随机本机密钥，不打印 bootstrap 密码，
也不会覆盖已有配置：

```powershell
node scripts/local/initialize-identity-env.mjs
```

然后运行数据库初始化脚本，确认本机 `127.0.0.1:3307` 的 `tos` / `tos_identity` schema、`127.0.0.1:6380` Redis、ignored `.tos-local/config/backend-settings.yaml` 与 `tms-identity-service/.env` 已就绪：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/local/setup-tos-databases.ps1
```

然后启动本地应用服务：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/local/start-local-services.ps1
```

也可以直接在仓库根目录运行统一开发入口；它会启动或复用 Java、Python 与 Run Observer，
随后启动前端，无需手工填写 Observer 配置：

```powershell
npm run dev
```

单独运行 `npm run dev:backend:restart` 时，工程脚本会先确保 Identity MinIO 可用，
并校验本机 Python、`127.0.0.1:3307` MySQL 与 `127.0.0.1:6380` Redis；只有前置检查
全部通过后才停止并重启 `127.0.0.1:8000` 后端。前置检查失败时，已有健康后端保持运行，
避免本机依赖故障把开发环境变成半停止状态。需要只诊断运行时依赖、不启动应用进程时可运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/local/start-local-services.ps1 -ValidateRuntimePrerequisitesOnly
```

若 IntelliJ 已运行本模块的健康 `TosIdentityApplication`，可显式复用它：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/local/start-local-services.ps1 -UseExistingIdentity
```

该开关只接受精确监听 `127.0.0.1:8080` 的 Java 进程，且命令行必须包含 `TosIdentityApplication` 或仓库内 `tms-identity-service/target` 可执行 JAR；readiness 与公开 capabilities 均通过后才复用。外部 identity 不会被停止，也不会写成 launcher-owned PID。未传该开关时，任何未知 8080 监听仍会失败。launcher 无法验证 IDE 进程内部的数据源；使用该开关前还须确认 IntelliJ Run Configuration 的 MySQL/Redis 分别指向 `127.0.0.1:3307` 与 `127.0.0.1:6380/5`。

入口只允许数据库、Redis、Java identity 与 FastAPI 使用 loopback 配置，并强制 Java identity、FastAPI 分别监听 `127.0.0.1:8080`、`127.0.0.1:8000`。个人头像使用独立的本地 MinIO：API 为 `127.0.0.1:19010`、控制台为 `127.0.0.1:19011`，数据保存在 Docker 命名卷 `tos-identity-minio-data`。启动器通过 ignored `tms-identity-service/.env` 注入凭据并等待健康检查，不输出密钥，也不会复用或修改知识库的 `19000` MinIO。外部 MinIO 由运维管理；将 `TOS_IDENTITY_MINIO_MANAGED_LOCAL=false` 后启动器只校验配置、不管理容器。Java 要求 portal 与 Cloud Drive 的 hostname 不同，因此仅返回给前端的 Cloud Drive 导航目标使用 `localhost`；它不是 identity 主动连接的服务地址。任一端口被非本入口记录的进程占用时会直接失败，不会停止该进程。可先用 `-ValidateConfigurationOnly` 只检查配置，不启动服务。

处理历史主归档默认明确为 `disabled`，不会尝试连接本机 MinIO/MySQL。需要 hybrid 把结果异步归档到服务器时，在已被 Git 忽略的 `.tos-local/config/process-history-archive.env` 写入以下私有配置；启动器只校验并注入，不会创建、覆盖、清空或打印其中的 writer token：

```text
TOS_PROCESS_HISTORY_ARCHIVE_MODE=remote
TOS_PROCESS_HISTORY_ARCHIVE_URL=https://<approved-origin>/tos/desktop-api/api/process-history/result-files
TOS_PROCESS_HISTORY_ARCHIVE_WRITER_ID=<assigned-writer-id>
TOS_PROCESS_HISTORY_ARCHIVE_TOKEN=<assigned-token>
```

该文件缺失时，启动/配置校验输出会显示 `Process history archive mode: disabled`。remote URL 必须为 HTTPS 且指向登记的 `result-files` 端点；三元组不完整、语法错误或 URL 不安全时，启动器拒绝采用全部私有值并安全降级为 `remote waiting_config`，但不会阻断本地业务后端启动。输出只显示脱敏配置问题，不回显 URL、writer ID 或 token；修复该只读私有文件并重启后，Outbox 会继续处理等待任务。

本地 Cloudreve 与服务器部署配置必须隔离。本地代理在每次 SSO 进入前会把活动 SQLite 的 `siteURL` 校正为 `http://localhost:15212/tos/cloudreve`，并把普通用户组的本地存储策略校正为 `/cloudreve/data/uploads/{uid}/{path}`；校正器只接受 loopback URL 和 `/cloudreve/data/` 下的路径，拒绝 `218.240.184.58`、`/home/tosadmin/...` 等服务器值。本机 Cloudreve 的 ignored `conf.ini` 还应使用 `[OptionOverwrite]` 固定相同的本地 `siteURL`，确保 Cloudreve 启动缓存不会读取迁移快照里的服务器地址。服务器 `siteURL`、对象存储和 Linux 目录只由服务器部署环境提供，不回写本地开发运行数据。

头像与个人通知的真实 HTTP 冒烟测试会在结束时恢复原头像。管理员尚未修改初始密码时可直接运行；修改密码后必须通过 `Get-Credential` 临时传入当前凭据，脚本不会保存或输出密码：

```powershell
$identitySmokeCredential = Get-Credential
& .\scripts\local\test-identity-avatar-http.ps1 -Credential $identitySmokeCredential
```

邮件默认仍使用 `127.0.0.1:1025` 的本地 SMTP sink。若 ignored `tms-identity-service/.env` 设置 `TOS_IDENTITY_DEV_SMTP_CONFIG_PATH`，启动器只读取目标 YAML 的 `email.send-email`、`email.auth-code`、`email.smtp-host` 与 `email.smtp-port`，校验为 `smtp.qq.com:465` 后通过进程环境启用 SSL/TLS 1.2，并跳过本地 sink。邮箱与授权码不会复制进仓库或输出到日志。该路径仅用于开发；生产环境必须不设置它，并继续通过部署环境的 `TOS_IDENTITY_SMTP_*` 与 `TOS_IDENTITY_MAIL_FROM` 注入正式邮件服务。

隐藏的服务进程由同一脚本监督。PID 与有界 stdout/stderr 位于 ignored `.tos-local/`。仅当使用本地 SMTP sink 时，最近 50 封邮件位于 `.tos-local/mail/`；单封邮件上限 1 MiB，邮件总量上限 10 MiB。`.eml` 含验证码和收件地址，仅用于本机开发，不要分享或提交。可在停止服务后清理 `.tos-local/mail/` 与 `.tos-local/runtime/`；不要随意删除 `.tos-local/backend/credential.key`，否则本地数据库中已加密的自动化凭据将无法解密；也不要删除 `.tos-local/backend/automation-checkpoint-signing.key`，否则已保存定时计划中的长期执行令牌将失效。签名密钥无法恢复时，重启本地服务生成新密钥，并删除后重新创建已有定时计划。

专项测试：

```powershell
node --test scripts/local/local-services.test.mjs
```

身份服务和专用 MinIO 启动后，可运行真实头像 HTTP 闭环；脚本从 ignored `.env` 读取本地
bootstrap 账号，不输出凭据，并在验证上传、回读、删除后恢复原头像状态：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/local/test-identity-avatar-http.ps1
```

## AI 智能监控

默认本地启动链会启动 Run Observer，并向 FastAPI 注入 Observer 配置。可使用统一入口：

```powershell
npm run dev:services
```

旧的 `npm run dev:services:observer` 仍作为兼容别名保留。只有在不需要 AI 智能监控的受限开发环境中，
才应显式运行 `npm run dev:services:no-observer`。

默认入口先校验 `8090` 端口和本机 Python 依赖，再在本机 MySQL 中创建独立
`tos_run_observer` schema 与最小权限 `tos_observer` 账号。三枚不同 token、数据库密码和配置加密密钥
只写入已被 Git 忽略的 `.tos-local/config/run-observer.env`。Observer 健康后才启动并向 backend 注入
`RUN_OBSERVER_URL` 与三枚 token；Observer 预检或启动失败会停止本次入口刚启动的进程，不会留下一个
未配置的 backend。若无 Observer 配置的旧 backend 仍在运行，入口会要求先停止它，避免误以为旧进程已经接入。

停止该入口拥有的 Observer：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/local/stop-owned-local-service.ps1 -Service observer
```

`scripts/local/run-observer.env.example` 仅说明字段，不包含真实凭据，也不会被启动器读取。

# TOS 身份服务接入

本目录提供 `tms-identity-service` 的服务器侧接入模板。身份服务与现有
FastAPI 业务后端、Cloudreve 分开部署，使用独立 MySQL schema 和数据库账号。

## 访问与权限边界

- `/tos/`：TOS 前端，必须保持公开，未登录用户由 Vue 路由进入 `/login`。
- `/tos/identity-api/**`：Java 身份服务代理入口。
- `/tos/desktop-api/**`：现有 FastAPI；默认必须先由 Nginx 调用 Java `/api/v1/authz`。其中面向服务调用的例外包括
  精确的 `/api/run-observer/helpers/register`、`/api/run-observer/evidence-requests/poll`、
  `/api/run-observer/evidence-responses`，它们只接受设备绑定的短期 `Authorization: Helper`，
  由 FastAPI 使用独立内网密钥向 Identity 校验，不接受浏览器 Cookie/Bearer；以及
  `/tos/desktop-api/api/run-observer/v1/source-agents/**` 与
  `/tos/desktop-api/api/run-observer/v1/source-investigations/**`：它们只供本机 LuenThai Source Agent
  使用，并由 FastAPI 独立校验 `RUN_OBSERVER_SOURCE_AGENT_TOKEN` Bearer token；以及跨站文件镜像使用的
  精确 `POST /tos/desktop-api/api/process-history/source-files`、`result-files`、`failures`。Nginx 先通过内部预鉴权
  校验 `X-TOS-History-Writer-Id` 与 `X-TOS-History-Write-Token`，FastAPI 写入前再次校验并使用
  服务器 writer 绑定的固定租户/账号；不得放宽为整个 `process-history` 前缀。
- `/tos/cloudreve/`：可通过受控 SSO bridge 与 TOS 同源部署。用户先由 Java 校验 TOS
  会话，再使用 Redis 中的短时一次性票据建立 Cloudreve 会话；bridge 向原始 Cloudreve
  反代前会移除 TOS 会话 Cookie，Cloudreve 不直接信任该 Cookie。
- 仍支持独立 Cloudreve hostname；同源部署必须显式启用
  `TOS_IDENTITY_ALLOW_SAME_ORIGIN_CLOUD_DRIVE=true` 和
  `TOS_ALLOW_SAME_ORIGIN_CLOUDREVE=1`，不能因配置错误自动降级。

权限码固定为：

| 权限 | 用途 |
|---|---|
| `tos.portal.use` | 访问现有 TOS 工作台及 FastAPI 业务接口 |
| `cloud.drive.open` | 打开共享云盘入口 |
| `iam.user.manage` | 管理组织、工厂与账号 |

工厂账号只授予 `FACTORY_CLOUD` 角色，因此只能进入云盘页；总部业务账号使用
`TOS_BUSINESS`；平台管理员使用 `PLATFORM_ADMIN`。

## 上线前置条件

1. 先为公开入口配置 HTTPS。生产环境保持
   `TOS_IDENTITY_SECURE_COOKIE=true` 和
   `TOS_IDENTITY_SESSION_COOKIE_NAME=__Host-TOS_SESSION`，不得在明文 HTTP 上承载正式
   账号密码。`__Host-` Cookie 固定 `Path=/` 且不设置 Domain，Cloudreve sibling
   subdomain 不能伪造 TOS 会话。
2. 创建独立 `tos_identity` schema 和最小权限数据库账号。真实密码仅写入服务器
   私有环境文件，不提交仓库。
3. 为注册和找回密码配置独立 Redis database、验证码 HMAC secret 与 SMTP。
   Redis 保存验证码摘要、发送频控和尝试次数，并为个人通知提供不含正文的跨实例唤醒；
   MySQL 仍是账号、订阅、通知、邮件 Outbox、权限和会话事实源。
   Redis 或 SMTP 不可用时验证码接口应安全失败，不能绕过验证继续注册或重置密码。
4. `TOS_IDENTITY_PORTAL_URL` 和 `TOS_IDENTITY_CLOUD_DRIVE_URL` 使用完整 URL。默认要求
   不同 hostname；启用同源 SSO 模式时，两者必须使用完全相同的 scheme、hostname、port，
   且云盘固定部署在 `/tos/cloudreve/`。Electron 的 `file://` 页面没有可用于解析相对地址的
   Web origin，因此云盘入口不得只写相对路径。
证书尚未就绪时可短期同时设置 `TOS_IDENTITY_ALLOW_INSECURE_TRUSTED_HTTP=true`、
   `TOS_ALLOW_INSECURE_HTTP=1`，并改用非 `__Host-`、非 Secure Cookie；该模式不会默认开启，
   TLS 上线后必须撤销。
5. 生成至少 32 字节的网关随机密钥，并让 Nginx 私有片段与
   `TOS_IDENTITY_GATEWAY_SECRET` 使用同一值。
6. 仅在空库首次启动时临时设置 `TOS_IDENTITY_BOOTSTRAP_USERNAME`、
   `TOS_IDENTITY_BOOTSTRAP_EMAIL`、`TOS_IDENTITY_BOOTSTRAP_PASSWORD`、
   `TOS_IDENTITY_BOOTSTRAP_DISPLAY_NAME`。缺少任一项时服务必须 fail-fast；创建的
   `PLATFORM_ADMIN` 首次登录必须改密。改密成功后从私有环境移除全部
   `TOS_IDENTITY_BOOTSTRAP_*`，并以 `--force-recreate` 重建容器，不能只执行 restart。
7. TOS 路径必须取消 Authelia 表单登录；Authelia 只允许保留给 TOS 之外的运维入口。
   `/tos/`、`/tos/identity-api/`、`/tos/cloudreve/` 与内部 `/_tos_identity_authz` 必须显式
   `auth_request off`；除下述 Source Agent 精确前缀、跨站归档精确 POST 路径和只读安装入口外，
   `/tos/desktop-api/` 必须且只能使用 Java 身份服务的
   `auth_request`，避免双登录、子请求递归和登出状态不一致。同源 Cloudreve 只能由 SSO
   bridge 进入，不能暴露原始 Cloudreve 登录接口。
8. `tos-backend` 生产容器必须显式设置 `TOS_FASTAPI_IDENTITY_MODE=server`，并配置至少
   32 字节的独立 `TOS_FASTAPI_PROXY_SECRET`。Nginx 私有配置中的
   `$tos_fastapi_proxy_secret` 必须使用同一值；二者不得复用 Java gateway secret，也不得
   写入仓库。FastAPI 只有在该证明通过后才信任 `X-TOS-User-Id`、`X-TOS-Tenant-Id`、
   `X-TOS-Username`、权限头和 `X-TOS-Workspace-Codes` 工作区头。
   Source Agent 两个公网前缀不使用 `$tos_fastapi_proxy_secret` 建立门户身份，模板会主动清空
   `X-TOS-Proxy-Secret`、全部 `X-TOS-*` 身份头及兼容用户头，只透传 `Authorization: Bearer ...`。
   因此它们不能访问管理员 API，也不能被扩展成 `/api/run-observer/` 的宽泛免登录前缀。
9. 下载中心当前产品规则是总部业务账号可查看和下载其他业务人员的文件，因此生产默认保持
   `TOS_DOWNLOAD_CENTER_TENANT_ISOLATION_ENABLED=false`。该开关只关闭下载数据过滤，不会
   绕过 `tos.portal.use`；工厂云盘账号仍无权调用下载中心。以后确认启用租户隔离时改为
   `true` 并先完成存量 `tenant_id` 回填。
10. 公网跨站归档必须在私有 `TOS_PROCESS_HISTORY_WRITER_BINDINGS_JSON` 中按发送站分别配置
    writer id、token SHA-256、`tenantId`、`actorUserId` 和 `actorUsername`。两个 ID 使用 Java IAM
    中真实、不可变的 UUID；发送端不得转发当前终端用户身份，写入统一归属该 writer 的固定服务账号。
    接收端只把旧客户端仍携带的请求体身份作为一致性断言，不能让它决定写入范围。若为兼容单一内部任务
    保留旧 `TOS_PROCESS_HISTORY_WRITE_TOKEN`，必须同时设置 `TOS_PROCESS_HISTORY_SERVICE_TENANT_ID`、
    `TOS_PROCESS_HISTORY_SERVICE_USER_ID` 和 `TOS_PROCESS_HISTORY_SERVICE_USERNAME`，迁移后移除旧共享 token。
11. 头像由 Java 身份服务写入私有 MinIO 桶。服务器私有 `tos-identity.env` 必须配置
    `TOS_IDENTITY_MINIO_ENDPOINT`、`TOS_IDENTITY_MINIO_ACCESS_KEY` 和
    `TOS_IDENTITY_MINIO_SECRET_KEY`；默认桶名是 `tos-profile-assets`。生产环境应由运维预建
    私有桶并设置 `TOS_IDENTITY_MINIO_CREATE_BUCKET=false`，服务账号只授予该桶的
    `GetObject`、`PutObject`、`DeleteObject` 权限，不允许匿名读取或生成长期公开 URL。
12. 为 Cloudreve 上传事件生成独立的至少 32 字节随机密钥，在 Java 私有环境中配置
    `TOS_IDENTITY_NOTIFICATION_INGRESS_SECRET`，并在 Cloudreve 权限为 `0600` 的
    `.env.tos-notifications` 中以 `TOS_NOTIFICATION_INGRESS_SECRET` 配置同一值。该密钥
    不得复用网关或 SSO 密钥。Cloudreve 同时配置 Java 内部事件 URL；跨主机必须使用
    HTTPS。首次上线必须用工厂账号上传测试文件，确认订阅业务账号同时收到站内、桌面提醒，
    并在个人主页开启邮箱开关后确认邮件 Outbox 最终进入 `SENT`。
13. TOS 二开的 Cloudreve “与我共享”虚拟文件系统会直接查询 Identity 共享群组接口。
    原始 Cloudreve 进程必须同时获得 `TOS_CLOUD_GROUP_API_URL` 和至少 32 字节的
    `TOS_CLOUD_SSO_SECRET`；systemd 部署应通过 root-only 的 Cloudreve SSO 环境文件注入，
    Compose 部署应通过服务专用的 mode `0600` env 文件注入。只给 Node SSO bridge 配置密钥
    会导致普通文件可用、但“与我共享”返回业务错误。部署验收必须从原始 Cloudreve 进程环境
    校验两个变量已生效，并用一个已建立外部身份链接的账号实际读取共享群组列表。

邮件配置沿用服务器私有配置方式，不把 SMTP 密码写入数据库或仓库。需要配置：
`TOS_IDENTITY_SMTP_HOST`、`TOS_IDENTITY_SMTP_PORT`、
`TOS_IDENTITY_SMTP_USERNAME`、`TOS_IDENTITY_SMTP_PASSWORD`、
`TOS_IDENTITY_SMTP_STARTTLS`、`TOS_IDENTITY_MAIL_FROM`。这些参数同时用于用户主动开启的
工厂文件邮件通知；邮件先写 MySQL Outbox，SMTP 短暂故障不会阻塞 Cloudreve 上传。

北京环境的验证码和通知邮件必须复用正在运行的 Ticket 定时任务 SMTP Relay，不能另配
QQ 等外部发件通道。仓库工作流不携带生产凭据，因此部署时必须在服务器内读取活动的
`ticket-owner-scheduled-collection` 工作流，确认其 `emailSend` 节点实际引用的 SMTP
凭据，再将 `host`、`port`、`secure`、可选的 `user/password` 以及节点 `fromEmail`
映射到身份服务私有环境文件。无账号密码的内网 Relay 必须显式设置
`TOS_IDENTITY_SMTP_AUTH=false` 并清空旧账号密码；Relay 不公布 STARTTLS 时同时设置
`TOS_IDENTITY_SMTP_STARTTLS=false`、`TOS_IDENTITY_SMTP_STARTTLS_REQUIRED=false` 和
`TOS_IDENTITY_SMTP_SSL=false`。不得把 n8n 解密后的凭据输出到终端、日志或 Git。

切换前备份私有环境文件，只重建 `tos-identity`。验收必须同时满足：容器健康、运行态参数
与 Ticket Relay 一致、Relay 接受一封发往公司邮箱的无验证码测试邮件，以及真实验证码请求
出现 `VERIFICATION_EMAIL_SEND` 成功日志并到达邮箱。SMTP 客户端返回成功只代表上游服务器
已接受邮件，不代表公司收件网关最终投递；若外部 SMTP 成功但邮箱未收到，应先排查收件网关
隔离，而不是继续增加验证码重试。

## Compose 接入

将 `docker-compose.identity.example.yml` 中的 `tos-identity` 服务合并到服务器私有
`docker-compose.tos.yml`。模板只绑定回环健康检查端口 `18088`；Nginx 与身份服务
位于同一主机时，不要公开 Java 端口。

模板在容器环境中固定头像桶名和 3 MB 上传上限；MinIO endpoint 与凭据只放在
`./private/tos-identity.env`，不要写入 Compose 或提交仓库。若 MinIO 运行在同一个
`tos-network`，endpoint 应使用其 Compose 服务名与 API 端口，不能填写容器自身的
`127.0.0.1`。

标准服务器更新包会携带本目录全部模板，供运维与服务器私有配置核对；应用脚本不会自动
覆盖私有 Compose、Nginx 或环境文件。现在 `tos-identity` 是标准更新的必需服务。包内
`apply-server-update.sh` 会在备份、复制或 Docker 重建前执行 `docker compose config
--services`；Compose 缺少 `tos-identity`、配置无法解析或环境 URL 不合格时立即退出，不能再
以“只更新原前后端”的方式报告成功。

服务首次启动会由 Flyway 创建表并写入固定角色/权限。Flyway 不创建数据库本身，
数据库和账号必须由运维先行创建。

## 标准更新公开 URL 门禁

每次应用标准服务器包前，部署进程必须通过以下三个非敏感环境变量提供实际公开地址。可从
`public-deployment-urls.env.example` 复制一份服务器侧配置再替换示例 hostname；不要在这些
URL 中加入账号、密码、query 或 fragment。

```bash
export TOS_PORTAL_PUBLIC_URL=https://tos.example.internal/tos/
export TOS_IDENTITY_PUBLIC_BASE_URL=https://tos.example.internal/tos/identity-api
export TOS_CLOUDREVE_PUBLIC_BASE_URL=https://tos.example.internal/tos/cloudreve/
export TOS_ALLOW_SAME_ORIGIN_CLOUDREVE=1
```

三项默认都必须使用 HTTPS。Cloudreve 使用独立 hostname 时维持浏览器隔离；使用同源 bridge
时三项 origin 必须完全一致，并固定使用上述三个 `/tos/` 子路径。临时 HTTP 过渡还必须显式
设置 `TOS_ALLOW_INSECURE_HTTP=1`，否则发布脚本会在复制文件前拒绝执行。

北京临时 HTTP 同源 edge 的首次接入，或后续明确的 Nginx、Compose、公开 origin 等基础设施变更，使用
`scripts/server/configure-beijing-integrated-http-edge.sh`，并由管理员在独立维护窗口中人工审核和执行。脚本只有在显式传入
`TOS_ACCEPT_INSECURE_HTTP_LOGIN_RISK=YES` 时才执行，并为 Java 环境、Cloudreve SQLite、
systemd 与 Nginx 创建回滚备份。脚本更新 `private/tos-fastapi-identity.env` 时只替换
`TOS_FASTAPI_IDENTITY_MODE` 和 `TOS_FASTAPI_PROXY_SECRET`，必须保留其他私有变量、注释与顺序；
目标键重复时立即失败，禁止通过整文件重写清空后端扩展配置。验收不仅检查 capabilities GET，还会向登录路径发送一个
不带 CSRF 的空 POST；必须得到 Java 的 `CSRF_TOKEN_INVALID` JSON 403，任何静态 Nginx
HTML 405 都会让发布失败并回滚。

日常 `npm run server:deploy:beijing:http` 复用已经验收的 edge 基线，在完整应用参数基础上启用
HTTP/same-origin profile、Identity overlay 和内网探针，并交给包内 `deploy/apply-server-update.sh`；不得重复调用 edge 配置脚本，也不需要预先运行
`sudo -v`。若 edge 基线尚未完成，应先停止日常应用发布并完成上述一次性 bootstrap，不得临时扩大 sudoers。

`private/tos-fastapi-identity.env`、Identity 环境和 Cloudreve SSO 环境必须继续保持
`root:root`、mode `0600`，不得为了让部署用户直接读取而放宽权限。通用应用脚本通过提权后的
`docker compose config --format json` 解析有效配置，并只校验 FastAPI identity mode 与共享密钥长度；
校验过程不得输出共享密钥或完整环境。若部署在创建应用备份前报告该私有文件 `Permission denied`，
说明使用的是仍会直接读取 root-only 文件的旧发布包，应改用包含该 Compose 校验的新版包，不能执行
`chown` 或 `chmod` 绕过。
日常 sudoers 不得为此增加 `python3`、`cat`、`sh` 或 `env` 通配权限。预构建 Identity 只通过
`docker compose build --build-arg` 传入非敏感的 JRE 镜像引用，不需要扩大提权边界。
北京 edge 脚本运行前还必须由部署用户预先创建并验证 `backups/` 父目录：与部署根目录
同 UID/GID、mode `0700`、非 symlink 且可写。不得让提权的 edge 步骤首次创建该父目录，
以免它变成常规部署用户无法写入的 root-owned 目录。

正式服务器包包含本机 Maven 构建并测试过的 Identity JAR，以及
`Dockerfile.prebuilt` / `docker-compose.identity-prebuilt.yml`。服务器只组装 JRE 运行镜像，
不安装 Maven，也不在部署期间下载 Java 依赖。设置
`TOS_USE_PREBUILT_IDENTITY_JAR=1` 才启用预构建 JAR；标准北京同源发布入口会显式传入该值，
通用更新脚本为了兼容旧包保持默认值 `0`。

默认 JRE 基础镜像仍是 `eclipse-temurin:21-jre-alpine`。离线或受限网络服务器必须先预载
可信的 Java 21 JRE 镜像，再通过 `TOS_IDENTITY_RUNTIME_BASE=<本地镜像引用>` 显式选择；
Compose 只把该值作为 `Dockerfile.prebuilt` 的 `FROM` build arg，不在仓库中固化私有仓库地址。

服务启动后，包内脚本依次执行以下 fail-closed 探针：

1. 本机 `http://127.0.0.1:18088/actuator/health/readiness` 必须返回 HTTP 200，且 JSON
   `status` 为 `UP`。
2. `TOS_PORTAL_PUBLIC_URL` 必须直接返回 200，且正文包含 TOS 的应用挂载点和页面标题，不能
   是换皮后的认证网关 HTML。
3. identity base 下的 `/api/v1/auth/capabilities` 必须直接返回 200，且 JSON 同时包含布尔型
   `registrationEnabled` 和 `passwordResetEnabled`。
4. identity base 下的 `/api/v1/auth/login` 空 POST 必须返回 Java 的
   `CSRF_TOKEN_INVALID` JSON 403；静态前端 Nginx 的 HTML 405 不得通过。
5. Cloudreve base 下的 `/api/v4/site/ping` 必须直接返回 200，且响应符合 Cloudreve v4
   `code=0` 与非空版本字符串契约。

公开探针不跟随重定向；任何非 200、TLS/DNS 错误，或响应头/正文中出现 Authelia，都会让
更新失败。失败时脚本不会打印 `Applied TOS server update`，也不会把包移入
`.deploy_uploads/applied/`。应先修复私有 Compose/Nginx/证书/DNS，再重新应用同一更新包。

## Nginx 接入

1. 把 `nginx-identity.locations.conf` 的 server 级 location 合并到现有 TOS
   `server {}`；并在 Nginx `http {}` 中只引入一次
   `nginx-identity-rate-limit.http.conf`。未声明 zone 时不要单独启用 location 文件。
2. 只在现有 `/tos/` 前端 location 内引入 `nginx-public-tos-no-authelia.inc.conf`，
   并删除其中既有的 Authelia include。
3. 同源部署合并 `nginx-cloudreve-integrated.locations.conf`，让 `15212` 只运行 Node SSO
   bridge，并把原始 Cloudreve 移到另一个回环端口。独立 hostname 部署才使用
   `nginx-cloudreve-independent-server.example.conf`。Nginx 不得绕过 bridge 直连原始
   Cloudreve，否则会失去 TOS 入口校验与 Cookie 过滤。
4. 把 `nginx-fastapi-auth.inc.conf` 的鉴权与可信身份头覆盖指令全部加入现有
   `/tos/desktop-api/` location，且放在 `proxy_pass` 之前；不得保留客户端自带的
   `X-TOS-*` 身份头。
   同时把 `nginx-identity.locations.conf` 中的 Source Agent location 原样合并到同一
   `server {}`。它们必须直接改写到 FastAPI `/api/run-observer/v1/source-agents/` 和
   `/api/run-observer/v1/source-investigations/`，保持 `client_max_body_size 256k`，并让
   `proxy_read_timeout` 大于最长 25 秒轮询时间。不得给 `/api/admin/run-observer/` 或其他
   `/tos/desktop-api/` 路径增加 `auth_request off`。唯一额外例外是所有本机自动化助手共用的
   `GET /api/system/config/automation-modules`、严格匹配的模块包下载，以及客户端启动前必需的
   `installer-versions`、`automation-helper`、`tos-desktop` 与 `tos-desktop-full` 精确安装包/热更新
   payload 读取路径。这些只读入口不携带浏览器 Cookie，必须跳过 Java 会话鉴权，但 Nginx 必须
   清空 Authorization、Cookie 与全部可信身份头，并用 `limit_except GET` 拒绝写方法；不得放宽到
   其他 `/api/system/config/**` 路径。跨站归档只允许精确 `source-files`、`result-files`、`failures` POST，必须清空
   浏览器 Cookie、Authorization 和可信身份头，只转发 `X-TOS-History-Writer-Id` 与
   `X-TOS-History-Write-Token`。模板通过内部 `/_tos_process_history_archive_auth` 在读取大请求体前
   完成凭据预鉴权，并对三个精确路由设置 `128m` body 上限、独立 IP 速率和并发连接限制；FastAPI
   对 writer 凭据以及服务器绑定的租户、用户范围做第二次校验。
5. 将模板中的 `__TOS_IDENTITY_GATEWAY_SECRET__` 替换为服务器私有值；替换后的文件
   不回传仓库。
6. 确认 `/tos/desktop-api/` 中没有 Authelia `auth_request`，再运行 `nginx -t` 和 reload。

Source Agent 公网验收必须同时证明：不带 Bearer token 请求上述两个前缀返回 FastAPI 401（不是
Authelia 302/HTML，也不是 Java 登录页）；有效 token 可以完成注册及最长 25 秒轮询；普通
`/tos/desktop-api/api/admin/run-observer/**` 未登录仍由 Java 返回 401。真实 token 只保存在服务器
私有环境和本机 LuenThai Agent 的安全凭据存储中，不写入 Nginx、仓库、命令行或日志。

自动化模块热更新验收必须同时证明：未登录助手可读取全局模块清单，并逐个下载清单中声明的
全部 zip；每个文件的 SHA-256 必须与清单一致；对清单路径发起 POST 等写请求返回 403；其他
FastAPI API 未登录仍由 Java 返回 401。模块清单只包含版本、文件名、哈希和下载位置，不包含
账号、密码、网盘内容或自动化业务配置。

身份 API 的边缘 Nginx 必须覆盖 `X-Forwarded-For` 为受信连接的 `$remote_addr`，不得使用
会拼接客户端自带值的转发链；否则登录和验证码的来源 IP 频控可被伪造请求头绕过。若前面
还有受控负载均衡器，应先配置 Nginx `real_ip` 信任网段，再继续用解析后的 `$remote_addr`。
同时必须清空客户端提交的 RFC 7239 `Forwarded`，因为 Spring 会优先解析该头；不能只覆盖
`X-Forwarded-For`。`X-Forwarded-Port` 由 Nginx 依据受信连接重写。
`tos_identity_edge_ip` 是第二层粗粒度 IP 洪水保护；Java 内部仍负责登录标识、邮箱收件人和
全局验证码配额，两层不能互相替代。Nginx 返回 429 时不得改写成 Authelia 登录页。

Java `/authz` 根据原始 URI 固定映射权限，客户端请求头不能自行抬高权限。Nginx
鉴权失败时原样返回 401/403；前端分别转到登录页或无权限页。

## 验证顺序

1. `GET http://127.0.0.1:18088/actuator/health/readiness` 返回 `UP`。
2. `GET /tos/identity-api/api/v1/auth/csrf` 返回 CSRF token 并设置 Cookie。
3. 管理员可登录、创建总部业务账号和工厂云盘账号。
4. 注册验证码通过后账号状态为 `PENDING`，管理员审批前不能登录；审批时才绑定组织和角色。
5. 找回密码验证码只能消费一次，成功重置后该用户的所有旧会话立即失效。
6. 工厂账号直接请求 `/tos/desktop-api/health` 返回 403。
7. 总部业务账号可访问工作台并看到共享云盘入口，但看不到账号管理。
8. 管理员禁用账号后，该账号的现有会话立即失效。
9. 从 TOS 进入 Cloudreve 时无需再次输入密码；一次性票据只能兑换一次，直接打开原始
   Cloudreve 登录 API 会被 bridge 拒绝。bridge 向 Cloudreve 上游转发请求时不得包含
   `__Host-TOS_SESSION`、`TOS_SESSION` 或 Java `XSRF-TOKEN`。
10. 在 TOS 个人主页上传 PNG、JPEG 或 WebP 头像后，刷新页面仍可读取；左侧“我的工作台”、
    右上角账号按钮和个人主页使用同一头像。删除头像后这些位置同时恢复为姓名首字母占位。
11. 从 TOS 打开共享云盘时使用新浏览器标签；Cloudreve 账号菜单只显示“返回 TOS”，
    不显示退出登录。普通共享云盘账号的身份资料只读，昵称和头像在每次 SSO 进入时与 TOS 同步，
    偏好等非身份设置仍可修改。

北京身份服务还必须合并 `docker-compose.identity-minio-shared.yml`，让 `tos-identity` 同时加入
`tos_default` 与既有 `automation-stack_default`。前者连接身份数据库/Redis，后者仅用于通过
容器 DNS `minio:9000` 读取头像对象；不得把 MinIO 9000/9001 端口改为公网监听。部署后必须从
身份容器内验证 `/minio/health/live`，否则头像接口会返回 503，即使账号和头像元数据仍完整。

正式切换前保留原 Nginx/Compose 备份；回滚只恢复入口配置和旧前端，不删除
`tos_identity` 数据库，以保留账号与审计记录。

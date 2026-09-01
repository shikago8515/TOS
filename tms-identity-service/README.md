# TOS Identity Service

独立的 TOS 账号、组织、角色、权限与 opaque 会话服务。它不接管现有 Python 自动化业务，也不复用自动化模块中的浏览器/SAP 凭据表。Cloudreve 仍是独立系统；本服务只根据权限返回导航地址，并为 Nginx `auth_request` 提供固定 URI 鉴权。

## 技术边界

- Java 21、Spring Boot 4.1、Spring Security、MyBatis + MyBatis-Plus、Flyway、MySQL。
- MyBatis-Plus 仅用于用户/组织简单 CRUD；分页、锁定、角色权限和乐观锁使用显式 Mapper/XML，不存在第二套 DAO。
- MySQL `tos_identity` 是账号、权限、审计和会话的唯一事实源。
- 会话是 256-bit opaque token，数据库只保存 SHA-256 摘要；生产浏览器只使用 `HttpOnly; Secure; SameSite=Lax; Path=/` 的 `__Host-TOS_SESSION`，不设置 Domain，响应不返回 token，从而阻止 sibling subdomain 伪造同名会话。仅请求头 `X-TOS-Client: ELECTRON` 签发的 Electron 会话返回 Bearer，并且只能保存在主进程内存，禁止写入 renderer、localStorage 或日志。
- Redis 保存邮箱验证码摘要、TTL、收件人/IP/全局发送频控和登录入口频控，并用 Pub/Sub 传播不含正文的通知唤醒信号。验证码链路在 Redis 不可用时 fail closed；登录限流则进入短路和有界进程内 fallback；通知链路回退到 MySQL 分页查询和客户端轮询。账号、订阅、通知、邮件 Outbox、权限与会话仍以 MySQL 为准。
- SMTP 连接、账号与发件地址全部通过环境变量注入。仓库没有任何真实主机、账号或密码。
- 个人头像由 Java 身份服务校验并写入私有 MinIO 桶；MySQL 只保存对象键、类型、大小、ETag 和更新时间，不保存二进制，也不生成公开 URL。

## 权限模型

| 角色 | 组织类型 | 权限 |
| --- | --- | --- |
| `PLATFORM_ADMIN` | `HEADQUARTERS` | `tos.portal.use`, `cloud.drive.open`, `iam.user.manage`, `device.self.manage`, `run.monitor.view`, `run.monitor.evidence.read` |
| `TOS_BUSINESS` | `HEADQUARTERS` | `tos.portal.use`, `cloud.drive.open`, `device.self.manage` |
| `FACTORY_CLOUD` | `FACTORY` | `cloud.drive.open`, `device.self.manage` |

创建、编辑和审批都会在 Service 层强制校验：工厂账号只能且必须是 `FACTORY_CLOUD`；总部不能绑定 `FACTORY_CLOUD`。前端下拉框不是安全边界。

## API 契约

所有业务接口前缀均为 `/api/v1`。

### 认证与注册

- `GET /auth/capabilities` → `{registrationEnabled,passwordResetEnabled,emailCodeLoginEnabled,oidcEnabled,oidcProviderLabel,oidcAuthorizationPath}`。登录页据此决定展示哪些公开入口；OIDC 只返回受约束的同源授权路径，不暴露 Issuer、Client ID、Redis、SMTP 或密钥配置细节。
- `GET /auth/csrf` → `{headerName, parameterName, token}`。浏览器先调用此接口，再以 `X-XSRF-TOKEN` 提交 Cookie 写请求。
- `POST /auth/login` `{username,password,rememberMe}` → 浏览器 `{tokenType,expiresAt,user}` 并写 HttpOnly Cookie；只有 `X-TOS-Client: ELECTRON` 响应增加 `accessToken`。兼容字段名 `username`，其值可填写用户名或邮箱（例如 `admin@dg.luenthai.com`）。
- `POST /auth/email-login/code` `{email}` → 防枚举统一 `202 {accepted:true,retryAfterSeconds}`；只有 ACTIVE 且启用账号会收到邮件。
- `POST /auth/email-login` `{email,code,rememberMe}` → 与密码登录相同的 Cookie/Bearer 会话响应；验证码原子单次消费后仍会重新检查账号锁定、审批与启用状态。
- `GET /auth/me` → 当前 `UserResponse`。
- `POST /auth/logout` → `204`，立即撤销当前会话。
- `POST /auth/change-password/code` → 向当前登录账号的验证邮箱发送改密验证码，返回 `202 {accepted:true,retryAfterSeconds}`。
- `POST /auth/change-password` `{currentPassword,newPassword,verificationCode,rememberMe}` → 新 `LoginResponse`，全部旧会话立即撤销；常规自助改密强制校验验证码，首登强制改密可省略。
- `POST /auth/registration/code` `{email}` → 防枚举统一 `202 {accepted:true,retryAfterSeconds}`。
- `POST /auth/register` `{email,code,username,displayName,password}` → `202 {id,status:"PENDING"}`；不创建会话、组织或角色。
- `POST /auth/password-reset/code` `{email}` → 防枚举统一 `202`。
- `POST /auth/password-reset/confirm` `{email,code,newPassword}` → `204` 并撤销全部会话。

### 企业统一登录（OIDC）

TOS 可作为标准 OIDC 客户端接入 Microsoft Entra ID、Keycloak 或其他兼容身份平台。启用后，登录页显示企业统一登录按钮；浏览器在 IdP 完成认证后回到 `/login/oauth2/code/{registrationId}`。Spring Security 负责 discovery、授权码交换、签名、Issuer、Audience、Nonce、State 与 PKCE 校验，外部访问令牌和 ID Token 不返回前端。TOS 随后只签发自己的 opaque HttpOnly 会话。

首次企业登录不会自动创建账号：服务只允许将 IdP 邮箱声明绑定到一个已存在、已审批、启用的 TOS 账号。绑定完成后使用 `Issuer + Subject` 的摘要识别用户，不再依赖可能变更或回收的邮箱。若企业账号未开通、邮箱域不在白名单、账号已绑定其他主体或本地账号被停用，统一登录会失败并返回登录页。OIDC 会话不会要求用户修改不参与本次认证的本地密码；如果改用密码登录，原有首登强制改密策略仍然生效。密码和邮箱验证码入口继续保留，供管理员应急使用。

主要配置如下，真实密钥只能放在服务器私有环境或 Secret 管理系统中：

```properties
TOS_IDENTITY_OIDC_ENABLED=true
TOS_IDENTITY_OIDC_REGISTRATION_ID=tos-enterprise
TOS_IDENTITY_OIDC_PROVIDER_LABEL=Microsoft Entra ID
TOS_IDENTITY_OIDC_ISSUER_URI=https://login.microsoftonline.com/<tenant-id>/v2.0
TOS_IDENTITY_OIDC_CLIENT_ID=<client-id>
TOS_IDENTITY_OIDC_CLIENT_SECRET=<client-secret>
TOS_IDENTITY_OIDC_SCOPES=openid,profile,email
TOS_IDENTITY_OIDC_EMAIL_CLAIM=preferred_username
TOS_IDENTITY_OIDC_ALLOWED_EMAIL_DOMAINS=dg.luenthai.com
```

IdP 中登记的回调地址必须与用户实际访问身份服务时生成的地址完全一致。例如生产身份基址为 `https://tos.example.internal/tos/identity-api`，则回调为 `https://tos.example.internal/tos/identity-api/login/oauth2/code/tos-enterprise`。生产必须使用 HTTPS，并保留反向代理的 `Host`、`X-Forwarded-Proto` 与 `X-Forwarded-Prefix`。授权期间的临时 state/nonce/PKCE 数据保存在独立 Redis Session 命名空间，成功或失败回调后立即清除；它不替代 MySQL 中的 TOS 业务会话。

公网边缘还应对 `/oauth2/authorization/` 和 `/login/oauth2/code/` 设置按来源地址的请求速率与连接数限制，并继续使用现有 TLS、安全响应头、请求体上限和访问日志脱敏策略；应用层不能替代公网入口的抗连接耗尽能力。

当前实现是单点登录，不主动结束 IdP 的全局浏览器会话；从 TOS 退出会立即撤销 TOS 自己的会话。若企业后续要求单点退出，应按所选 IdP 的标准 RP-Initiated Logout 能力单独启用，不能用前端拼接任意退出 URL。

验证码用途固定为 `LOGIN`、`REGISTRATION`、`PASSWORD_RESET` 与 `PASSWORD_CHANGE`，键空间隔离、摘要保存、原子单次消费。公开发送先持久化摘要，再放入有界内部邮件队列并统一返回 202；SMTP 失败只销毁未送达验证码和写内部审计，不根据邮箱是否存在返回不同状态。公开注册可由 `TOS_IDENTITY_PUBLIC_REGISTRATION_ENABLED=false` 关闭。

### 账号与组织管理

- `GET /admin/users?page=1&pageSize=20&keyword=&tenantId=&enabled=&status=&roleCode=` → `{items,page,pageSize,total}`。
- `POST /admin/users`、`PUT /admin/users/{id}`。
- `PATCH /admin/users/{id}/status`。
- `POST /admin/users/{id}/reset-password`。
- `POST /admin/users/{id}/approval` `{approved,tenantId,roleCodes,reason,version}`。
- `GET /admin/roles`。
- `GET|POST /admin/tenants`。
- `PUT /admin/tenants/{id}` `{code,name,version}`。
- `PATCH /admin/tenants/{id}/status` `{enabled,version}`。

账号响应字段为 `id, username, email, displayName, tenantId, tenantName, tenantType, roleCodes, permissions, mustChangePassword, status, enabled, lockedUntil, lastLoginAt, createdAt, version`。状态固定为 `PENDING | ACTIVE | REJECTED`。所有并发编辑带 `version`；不存在物理删除。

### 可信设备与 Helper Token

- `POST /api/v1/device-pairings`：helper 匿名提交 Ed25519 SPKI 公钥、设备元数据和 start proof，返回高熵 `deviceCode`、短 `userCode`、`verificationUri`、过期时间和轮询间隔。数据库只保存两个 code 的 SHA-256 摘要。
- `GET /api/v1/device-pairings/authorization?userCode=...`、`POST /api/v1/device-pairings/approve|reject`：已登录 Web 在用户点击下载安装包后，自动预览并批准本机 helper；没有独立配对页面，账号密码、Cookie 和用户 Bearer 不进入 helper。
- `POST /api/v1/device-pairings/token`：helper 使用 `deviceCode` 和每次新 nonce 的 Ed25519 签名轮询；批准后一次性创建用户设备绑定并返回 15 分钟 `Helper` opaque token。若同账号已有另一台 helper，只有新 helper 持私钥实际领取令牌时才原子撤销旧绑定与旧 token，单纯下载或批准不会中断旧设备。
- `POST /api/v1/helper-auth/challenges`、`POST /api/v1/helper-auth/tokens`：已绑定 helper 后续只凭设备私钥续取短期 token，挑战单次消费且绑定、设备、用户或组织撤销后立即失败。
- `POST /api/v1/internal/helper-tokens/introspect`：TMS 后端以 `X-TOS-Helper-Introspection-Secret` 校验短期 token，返回可信 `tenantId,userId,username,bindingId,deviceId,scopes,expiresAt`。专用秘密来自 `TOS_IDENTITY_HELPER_INTROSPECTION_SECRET`，不得复用网关密钥或交给 helper。
- `GET /api/v1/profile/devices`、`POST /api/v1/profile/devices/{bindingId}/revoke`：保留为兼容 API，不再在个人主页暴露手动绑定界面；`GET /api/v1/admin/devices`、`POST /api/v1/admin/devices/{deviceId}/revoke` 供 `iam.user.manage` 管理员查看和应急撤销。
- `POST /api/v1/devices/enrollment-challenges`、`POST /api/v1/devices/enroll`：保留给已有 Electron Bearer 客户端的兼容登录态绑定流程，仍必须完成 Ed25519 签名挑战。

Helper token 固定只含 `run.monitor.helper.poll` 与 `run.monitor.evidence.submit` scope，不继承用户的管理权限。挑战、配对和 token 明文不进入数据库或审计；定时任务每 15 分钟按配置批量清理过保留期临时凭据，审计表不在自动删除范围。默认挑战/配对保留 7 天、Helper Token 历史保留 30 天，每表每轮最多 1000 行，可通过 `.env.example` 中的 `TOS_IDENTITY_*_RETENTION` 与批量配置覆盖。

### 个人头像

- `PUT /profile/avatar`：当前登录用户上传或替换自己的头像，请求体为原始图片字节，支持 `image/png`、`image/jpeg`、`image/webp`，默认最大 3 MB。
- `GET /profile/avatar`：读取当前登录用户自己的头像；未设置时返回 `404 AVATAR_NOT_FOUND`。
- `DELETE /profile/avatar`：删除当前登录用户自己的头像并恢复前端默认字母头像。

头像归属只从认证主体读取，不接受用户 ID 或组织 ID 参数。服务端同时校验 `Content-Type` 与文件魔数；MinIO 网络调用在数据库事务外执行，引用切换失败时会补偿清理新对象。配置使用 `TOS_IDENTITY_MINIO_*`，未设置时可回退到同进程的 `TOS_MINIO_*`；头像桶应保持私有。生产环境应预建头像桶并设置 `TOS_IDENTITY_MINIO_CREATE_BUCKET=false`，此时服务账号只需头像对象的 `GetObject`、`PutObject`、`DeleteObject` 权限，不需要桶管理权限。

### 工厂文件通知偏好

- `GET|PUT /profile/notification-preferences`：当前 `TOS_BUSINESS` 用户读取或更新已订阅工厂及 `factoryEmailEnabled`。邮件默认关闭，调用方不能替其他用户提交偏好。
- `GET /notifications/stream`：当前用户的 SSE 通知唤醒流；Redis 仅负责跨实例实时信号，客户端仍从 MySQL 通知分页接口读取正文。
- `POST /internal/cloud-drive/groups/{groupId}/files`：Cloudreve 提交成功后登记共享群组文件。Java 在同一事务内更新文件清单并为首次登记写入通知 Inbox/Outbox；历史文件、覆盖版本、移动和重复登记不会补发。`POST /internal/events/file-uploaded` 继续作为其他可信生产方的兼容事件入口，使用 `X-TOS-Notification-Secret`。两个入口都根据 SSO 外部用户映射识别工厂，不接受调用方提交租户或收件人。

Java 只向主动订阅该工厂的已启用总部业务账号写入个人通知。开启邮件的账号同时生成 MySQL Outbox，调度器异步投递并最多重试 8 次，因此 Cloudreve 上传与站内通知均不等待 SMTP。接口、幂等键、Redis 降级和日志约定详见 `../docs/personal-notification-integration.md`。

### 导航和网关

- `GET /navigation` 返回当前权限可见导航。
- `GET /navigation/cloud-drive` → `{url}`，要求 `cloud.drive.open`。
- `GET /navigation/portal` → `{url}`，要求 `tos.portal.use`。
- `GET /authz` 仅供网关调用。网关必须提供服务器私有的 `X-TOS-Gateway-Secret` 和 `X-TOS-Original-URI`。服务只按 `/tos/**` 与 `/tos/cloudreve/**` 固定映射权限，不接受客户端提交权限码。

生产导航必须配置为两个绝对 HTTPS URL，例如 `https://tos.example.internal/tos/` 与 `https://cloud.tos.example.internal/tos/cloudreve/`。启动校验会拒绝相同 hostname（包括大小写、IDN 与尾点变体）、生产关闭 Secure Cookie、生产会话不是 `__Host-TOS_SESSION`/`Path=/`，以及 CORS allowlist 包含 Cloudreve origin；同源 `/tos/cloudreve/` 不能作为正式安全边界。生产 CORS 只配置 TOS portal origin，Electron 不依赖 CORS。仅本机开发可同时设置 `TOS_IDENTITY_SECURE_COOKIE=false`、`TOS_IDENTITY_ALLOW_INSECURE_LOOPBACK=true` 和 `TOS_IDENTITY_SESSION_COOKIE_NAME=TOS_SESSION_DEV`，且两个 loopback hostname 仍必须不同。

## 本地运行

1. 创建独立 MySQL schema：`CREATE DATABASE tos_identity CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`。
2. 新电脑优先在仓库根目录运行 `node scripts/local/initialize-identity-env.mjs`：它从 `.env.example` 创建模块目录下被 Git 忽略的 `.env`，为数据库、bootstrap、网关、Cloud SSO、通知入口、MinIO 和验证码生成互不相同的本机密钥，不打印密钥，也不覆盖已有 `.env`。需要手工配置时才复制 `.env.example` 并替换所有已启用能力所需的秘密占位符。示例中的数据库、Redis、SMTP、Portal 与 Cookie 均是受控本地开发值；服务器必须通过私有环境文件显式覆盖为生产地址和安全 Cookie 配置。`.env` 使用 UTF-8 的 Java Properties 语法（`KEY=value`），不要加 `export`，也不要提交该文件。
3. 空库第一次启动必须提供 bootstrap 用户名、邮箱、一次性强密码和显示名；示例使用 `USERNAME=admin` 与 `EMAIL=admin@dg.luenthai.com`，密码必须由部署方随机生成，不能使用示例弱密码。缺少任一项会 fail-fast。创建出的首个平台管理员也标记为首登强制改密；创建成功后应从长期环境同时移除四个 `TOS_IDENTITY_BOOTSTRAP_*` 变量。服务不会把引导凭据写入日志。
4. 启动 Redis（验证码与登录入口频控）、SMTP（注册/找回密码邮件）和 MinIO（个人头像私有存储），再运行：

```powershell
mvn spring-boot:run
```

服务启动时会按顺序尝试读取当前工作目录的 `.env` 和 `tms-identity-service/.env`，后者优先。因此无论在模块目录执行 `mvn spring-boot:run`，还是在仓库根目录执行 `npm run dev:identity`，都会使用同一个模块 `.env`。IntelliJ 直接运行 `TosIdentityApplication` 时，工作目录可使用模块目录或仓库根目录，不需要 EnvFile 插件。操作系统环境变量、Java System Properties 和命令行参数仍优先于 `.env`，部署环境应继续使用外部环境变量。

本地默认只监听 `127.0.0.1:8080`。容器镜像与 Compose 模板显式设置 `TOS_IDENTITY_BIND_ADDRESS=0.0.0.0`，同时只把宿主机端口发布到回环地址；不要为了本地调试把身份服务直接暴露到局域网。

源码中的无秘密本地连接默认值固定为 MySQL `127.0.0.1:3307/tos_identity`、账号 `tos_identity_app` 与 Redis `127.0.0.1:6380/5`；数据库密码仍无默认值，缺少受控本地 `.env` 时必须启动失败，不能回退到另一套本机或远程数据库。

验证码 HMAC 密钥的正式键名是 `TOS_IDENTITY_VERIFICATION_SECRET`。旧私有配置中的 `TOS_IDENTITY_VERIFICATION_HMAC_SECRET` 暂时只作回退，且正式键总是优先；迁移完正式键后应删除旧键，不要长期保留重复字段。

`.env` 同时被 Git 和 Docker build context 忽略，不会被复制进应用 classpath 或构建产物。

服务默认监听 `8080`，本地前端身份 API 基址应为 `http://127.0.0.1:8080`。生产环境必须由 HTTPS 反向代理访问并保持 `TOS_IDENTITY_SECURE_COOKIE=true`。

## 构建与健康检查

```powershell
mvn test
docker build -t tos-identity-service:local .
```

健康探针为 `GET /actuator/health/readiness`。Alpine 运行镜像显式安装了 `wget`，可与部署 compose 的 wget healthcheck 直接配合。容器以非 root 用户运行，默认暴露 `8080`。

## 错误与安全约束

- API 错误使用 `application/problem+json`（RFC 9457），并带稳定 `errorCode` 与中文说明。
- 登录失败对外始终返回相同 `401 INVALID_CREDENTIALS`；连续 5 次失败仍在 MySQL 内部锁定 15 分钟，不存在账号仍执行 fake BCrypt 校验。Redis 额外按可信 remote IP 与规范化登录标识限流。
- 密码统一由 `PasswordPolicy` 校验，除字符强度外限制 UTF-8 编码不超过 BCrypt 的 72 字节边界；登录超长输入使用固定安全值校验，不截断、不抛出编码器异常。
- 首次登录必须先改密；禁用、重置密码、改密和审批拒绝会立即撤销会话。
- 禁止当前管理员自禁用；编辑和启禁先获取稳定角色不变量锁，再使用 MySQL 当前锁定读保护最后一个启用的 `PLATFORM_ADMIN`。
- Cookie 写请求必须提供 CSRF；仅已成功认证且数据库会话类型为 `ELECTRON` 的 Bearer 写请求可豁免，伪造 Authorization 头或 Browser 会话 Bearer 均不能豁免。
- CORS 只接受 `TOS_IDENTITY_CORS_ALLOWED_ORIGINS` 的完整 Origin，不允许通配符。
- 业务与安全审计不会记录密码、验证码、原始会话、Authorization 或 Cookie。

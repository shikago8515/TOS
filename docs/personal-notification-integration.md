# TOS 个人通知接入约定

个人通知中心由 Java 身份控制面统一保存通知归属和已读状态，业务模块只负责发布事件。通知记录同时绑定 `tenant_id` 与 `recipient_user_id`；普通浏览器接口不会接收这两个字段，而是始终从当前会话恢复，避免账号之间串通知。

## 用户侧接口

- `GET /api/v1/notifications?unreadOnly=false&limit=12&cursor=...`：查询当前登录用户的一页通知和未读总数；首屏省略 `cursor`，响应中的 `hasMore` 与 `nextCursor` 用于继续加载。
- `GET /api/v1/notifications/stream`：当前登录用户的 SSE 唤醒流。事件只表示“有新通知”，客户端收到后再从上面的分页接口读取正文；Redis 或 SSE 暂时不可用时，前端保留 60 秒轮询补偿。
- `POST /api/v1/notifications/{notificationId}/read`：标记当前用户名下的一条通知为已读。
- `POST /api/v1/notifications/read-all`：标记当前用户的全部通知为已读。
- `GET /api/v1/profile/notification-preferences`：读取当前业务人员可订阅的工厂、已订阅工厂和工厂文件邮件开关。
- `PUT /api/v1/profile/notification-preferences`：原子更新当前用户的工厂订阅与邮件开关；请求体为 `{"factoryTenantIds":["..."],"emailEnabled":true}`。

这些接口使用现有 TOS Cookie / Electron Bearer 会话，浏览器写请求继续执行 CSRF 校验。前端禁止提交 `userId` 或 `tenantId`。

## 业务事件写入接口

受信任的 Python 后端、自动化执行器或工厂文件服务调用：

```http
POST /api/v1/internal/notifications
X-TOS-Notification-Secret: <service-only-secret>
Content-Type: application/json
```

服务密钥通过 `TOS_IDENTITY_NOTIFICATION_INGRESS_SECRET` 注入，至少 32 个字符，只能保存在服务端环境中，禁止下发到浏览器、写入日志或提交到仓库。

请求示例：

```json
{
  "recipientUserId": "11111111-1111-1111-1111-111111111111",
  "eventKey": "packing-list-run:20260811:42",
  "sourceType": "AUTOMATION",
  "sourceId": "run-42",
  "category": "TASK",
  "severity": "SUCCESS",
  "title": "Packing List 任务已完成",
  "message": "本次共处理 128 条记录，结果文件已经生成。",
  "actionPath": "/process-history?runId=run-42",
  "occurredAt": "2026-08-11T08:00:00Z"
}
```

响应状态：

- 首次事件：`201 {"id":"...","created":true}`
- 相同接收人、`sourceType` 和 `eventKey` 的重复事件：`200 {"id":"...","created":false}`

身份服务根据 `recipientUserId` 查询账号并在服务端推导租户；调用方不得提交租户。接收人必须是已启用的 `ACTIVE` 账号。

## 稳定枚举

通知分类：

- `FILE`：工厂上传、共享文件、结果文件就绪。
- `TASK`：任务排队、完成、失败或需要人工检查。
- `SECURITY`：账号和安全状态变化。
- `SYSTEM`：平台级消息。

通知级别：`INFO | SUCCESS | WARNING | ERROR`。

`actionPath` 只能使用以 `/` 开头的 TOS 站内路由，不能写外部 URL。通知正文不得包含密码、验证码、会话令牌或文件中的敏感明细。

## 事件生产方规则

1. 从已经通过身份网关校验的服务端上下文读取目标 `X-TOS-User-Id`，不要相信浏览器自报的用户标识。
2. 为每个业务事实生成稳定 `eventKey`；重试时复用同一个键，避免重复通知。
3. 文件上传完成使用 `FILE`，自动化最终状态使用 `TASK`；失败和需人工处理分别使用 `ERROR`、`WARNING`。
4. 只有真正进入最终状态后才发布完成通知；过程日志继续留在原业务模块，不要把通知中心当日志系统。

## 共享云盘工厂上传链路

Cloudreve 在文件提交成功后调用共享群组文件登记接口；Java 以群组与 Cloudreve 文件标识为幂等键，在同一个 MySQL 事务内更新文件清单、原子领取首次通知，并写入事件 Inbox、个人通知和邮件 Outbox。历史文件在数据库迁移时统一标记为已处理，因此导入已有文件、覆盖版本、移动文件和重复登记都不会补发或制造重复通知：

```http
POST /api/v1/internal/cloud-drive/groups/{groupId}/files
X-TOS-Cloud-Drive-Secret: <service-only-secret>
Content-Type: application/json
```

请求中的 `actorExternalSubject` 是 Cloudreve 稳定用户 ID。TOS 在 SSO 建链时把它与 Java 账号及工厂租户绑定；Cloudreve 不提交租户，也不按邮箱猜测账号。Java 只接受仍属于目标共享群组的启用账号，并且只有仍为 `FACTORY`、账号角色仍为 `FACTORY_CLOUD` 的上传者才会向主动订阅该工厂的、已启用的总部 `TOS_BUSINESS` 账号扇出。

文件登记与 Inbox/Outbox 要么一起提交，要么一起回滚；SMTP 仍由 Outbox 调度器异步发送，上传链路不等待邮件。`POST /api/v1/internal/events/file-uploaded` 保留为其他可信事件生产方的兼容入口，使用 `X-TOS-Notification-Secret`，但共享群组上传不再依赖一个未落地的 Cloudreve 通知持久任务。两个入口最终复用同一通知命令服务和事件 Inbox，同一个事件重试不会生成重复通知或重复邮件。

## 共享文件夹邀请提醒

共享文件夹群主首次邀请账号，或在对方拒绝后重新邀请时，身份服务会在同一个数据库事务内写入一条 `FILE / INFO` 个人通知。通知标题为“共享文件夹邀请”，正文包含邀请人和共享文件夹名称，点击后进入 TOS 的 `/cloud-drive` 入口。对同一轮仍处于 `INVITED` 状态的重复请求保持幂等，不重复制造通知。

Cloudreve 通过 `GET /api/v4/tos/groups/invitations/count` 读取当前登录账号仍待处理的邀请数量；该接口由 Cloudreve 使用既有服务间鉴权代理到 `GET /api/v1/internal/cloud-drive/groups/invitations/count`，浏览器不能提交或覆盖用户标识。左侧“共享文件夹”导航只展示大于零的红色数字徽标，最多显示 `99+`，并在页面聚焦、重新可见、接受/拒绝邀请以及每 30 秒轮询时刷新。接受或拒绝后，数据库状态不再是 `INVITED`，徽标会立即减少；个人通知的已读状态仍由通知中心独立管理。

## 实时提醒与邮件

- MySQL 是通知、订阅和邮件状态的事实源。
- Redis Pub/Sub 只传播 `userId`、`notificationId`、实例 ID 和发生时间，用于跨 Java 实例唤醒 SSE，不保存文件名、邮箱或通知正文。Redis 故障只降低即时性，数据库通知和轮询仍可恢复。
- Electron 主进程持有 Bearer 会话并订阅 SSE。工厂文件通知到达时，除了右上角个人通知中心，还会调用系统原生通知；点击后聚焦 TOS 并进入共享云盘。浏览器只在用户已经授予系统通知权限时显示，不主动弹权限请求。
- 工厂文件邮件默认关闭。用户只能在个人主页为自己开启或关闭；开启后仍只针对已订阅工厂。
- 邮件先与站内通知一起写入 MySQL Outbox，再由调度器异步发送。发送失败最多重试 8 次并采用指数退避，上传请求和站内通知不会被 SMTP 拖慢。终止失败保留在 Outbox 中供运维审计或重放。

每次订阅变更、上传事件接收、通知扇出、Redis 发布和邮件投递都输出结构化 `business_action=...` 日志；日志只记录稳定主键、数量、耗时和错误类型，不记录密钥、会话、完整通知正文或文件存储路径。

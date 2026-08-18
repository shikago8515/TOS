# Ticket 归属定时采集

独立的服务器定时链路，不改变桌面小助手现有的本机浏览器执行方式。

## 执行链路

1. n8n 每分钟触发自定义节点。
2. 自定义节点向 TOS 后端领取一条到期计划。
3. 节点在当前 n8n 容器内临时启动 Playwright 执行器和 Chromium。
4. 采集过程持续写入现有 Ticket 断点接口。
5. Excel、JSON 和运行记录由 TOS 后端归档。
6. 节点结束时关闭执行器和浏览器进程。

## 安全边界

- 计划和历史接口不接收前端静态密钥。当前默认沿用现有自动化账号接口
  的共享访问边界，因此不会让现有公网入口或桌面安装包突然返回 401。
  当服务器已确认 `/tos/desktop-api/` 只使用 Java 身份服务鉴权，且 Nginx 已用
  Java `/api/v1/authz` 返回的用户名覆盖写入 `Remote-User` 和
  `X-Forwarded-User` 后，
  才可设置 `TOS_TICKET_SCHEDULER_TRUST_PROXY_IDENTITY=1`；此时后端只保存
  身份的 SHA-256 摘要，并按摘要隔离计划和历史。FastAPI 端口必须保持回环绑定，
  不得允许客户端绕过 Nginx 直接提交这些身份头。
- Playwright 只在 n8n 容器内监听 `127.0.0.1:3102`，不映射宿主机端口。
- 容器通过阿里云 Debian 镜像安装 Chromium，并在容器内部提供 Playwright `chrome` 通道兼容入口；桌面小助手仍使用原有 Google Chrome 策略。
- n8n 管理端默认只绑定宿主机 `127.0.0.1:5678`。
- 容器使用非 root 用户、只读根文件系统、Chrome 沙箱、最小 Linux capabilities 和资源上限。
- Microsoft / SAP 密码仅在单次节点执行期间从后端解密到内存，不写入工作流参数、执行历史或持久卷。
- 执行器配置、浏览器临时文件和本地结果使用 `/data/executor` 内存盘，容器重启后自动清除。
- n8n 成功、失败和手工执行数据均不持久化；业务结果只保存在 TOS 后端。
- `.env` 只保存在服务器，不进入 Git。

## 部署

1. 复制 `.env.example` 为 `.env`，生成四个独立随机密钥。
2. 将同一个 `TOS_N8N_SERVICE_TOKEN` 配置到 TOS 后端。
3. 可选：确认 TOS 的 `/tos/desktop-api/` 已引入
   `deploy/tos-identity/nginx-fastapi-auth.inc.conf`，只执行 Java
   `auth_request /_tos_identity_authz`，并覆盖转发登录身份，再启用身份隔离。
   兼容现有 Ticket 后端的关键指令为：

   ```nginx
   auth_request_set $tos_identity_username $upstream_http_x_tos_username;
   proxy_set_header Remote-User $tos_identity_username;
   proxy_set_header X-Forwarded-User $tos_identity_username;
   ```

   同时给后端设置：

   ```bash
   TOS_TICKET_SCHEDULER_TRUST_PROXY_IDENTITY=1
   ```

   未确认 Java 鉴权、身份头覆盖和后端回环绑定时不要设置该开关；服务仍按现有共享边界运行。
4. 构建并启动：

   ```bash
   docker compose up -d --build
   ```

5. 导入并启用工作流：

   ```bash
   docker compose exec -T tos-ticket-n8n \
     n8n import:workflow --input=/workflows/ticket-owner-scheduled-collection.json
   docker compose exec -T tos-ticket-n8n \
     n8n publish:workflow --id=ticket-owner-scheduled-collection
   ```

6. 验证：

   ```bash
   docker compose ps
   docker compose exec -T tos-ticket-n8n n8n list:workflow
   docker compose logs --tail=100 tos-ticket-n8n
   ```

## 本地验证

```bash
npm --prefix custom-nodes/n8n-nodes-tos-ticket-owner run check
npm --prefix custom-nodes/n8n-nodes-tos-ticket-owner test
docker compose config --quiet
```

集成测试会启动一个隔离的假后端和假执行器，完整验证领取任务、读取一次性账号负载、启动执行器、提交结果、返回 Excel 下载地址并关闭执行器端口。

## 运维

- 工作流并发限制为 `1`，避免同一服务器同时启动多组浏览器。
- 单次 Playwright 全量采集默认最多等待 12 小时，n8n 工作流保留到 13 小时，
  为执行器启动、结果归档和进程清理留出明确余量。
- 服务器无法通过 Microsoft 条件访问或 MFA 时，任务会记录失败，不会影响下一次计划。
- 更新该链路只重建本目录的 compose 项目，不覆盖桌面小助手热补丁。

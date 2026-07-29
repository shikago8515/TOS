# Ticket 归属定时采集

独立的服务器定时链路，不改变桌面小助手现有的本机浏览器执行方式。

## 执行链路

1. n8n 每分钟触发自定义节点。
2. 自定义节点向 TOS 后端领取一条到期计划。
3. 节点在当前 n8n 容器内临时启动 Playwright 执行器和 Chrome。
4. 采集过程持续写入现有 Ticket 断点接口。
5. Excel、JSON 和运行记录由 TOS 后端归档。
6. 节点结束时关闭执行器和浏览器进程。

## 安全边界

- Playwright 只在 n8n 容器内监听 `127.0.0.1:3102`，不映射宿主机端口。
- n8n 管理端默认只绑定宿主机 `127.0.0.1:5678`。
- 容器使用非 root 用户、只读根文件系统、Chrome 沙箱、最小 Linux capabilities 和资源上限。
- Microsoft / SAP 密码仅在单次节点执行期间从后端解密到内存，不写入工作流参数和执行历史。
- n8n 成功、失败和手工执行数据均不持久化；业务结果只保存在 TOS 后端。
- `.env` 只保存在服务器，不进入 Git。

## 部署

1. 复制 `.env.example` 为 `.env`，生成四个独立随机密钥。
2. 将同一个 `TOS_N8N_SERVICE_TOKEN` 配置到 TOS 后端。
3. 构建并启动：

   ```bash
   docker compose up -d --build
   ```

4. 导入并启用工作流：

   ```bash
   docker compose exec -T tos-ticket-n8n \
     n8n import:workflow --input=/workflows/ticket-owner-scheduled-collection.json
   docker compose exec -T tos-ticket-n8n \
     n8n update:workflow --id=ticket-owner-scheduled-collection --active=true
   ```

5. 验证：

   ```bash
   docker compose ps
   docker compose exec -T tos-ticket-n8n n8n list:workflow
   docker compose logs --tail=100 tos-ticket-n8n
   ```

## 运维

- 工作流并发限制为 `1`，避免同一服务器同时启动多组浏览器。
- 服务器无法通过 Microsoft 条件访问或 MFA 时，任务会记录失败，不会影响下一次计划。
- 更新该链路只重建本目录的 compose 项目，不覆盖桌面小助手热补丁。

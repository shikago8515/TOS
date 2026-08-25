# TOS 服务器无中断发布设计

## 1. 目标

消除标准服务器发布过程中因 `tos-backend` 或 `tos-frontend` 被直接替换而产生的 HTTP 502 窗口。发布必须满足：旧实例在候选实例通过检查前持续服务，Nginx 只切向已就绪实例，旧连接排空后才能替换正式实例，失败时保持或恢复到健康实例。

本设计先在自己的测试服务器 `tos-own` 验证。北京服务器不在本次部署范围内，也不修改其 Nginx、Compose 或容器。

## 2. 当前问题

当前 `scripts/server/apply-server-update.sh` 的核心顺序是：

1. 更新部署目录源码。
2. 构建 Docker 镜像。
3. 执行 `docker compose up -d` 替换正式容器。
4. 替换完成后检查本地和公开入口。

构建阶段不会中断服务，但正式容器被停止到新进程完成启动之间没有可用 upstream。部署后的健康检查只能发现故障，无法阻止请求在切换窗口收到 Nginx 502。单纯增加 Compose healthcheck、`--wait` 或前端重试不能消除这个窗口。

## 3. 范围

### 3.1 本次实现

- 为 `tos-backend` 和 `tos-frontend` 增加桥接式蓝绿发布。
- 使用固定的 loopback 候选端口：backend `18001`，frontend `18081`。
- 使用 Nginx upstream 名称替代 TOS 路由中的固定 `127.0.0.1:18000` 和 `127.0.0.1:18080`。
- 在发布脚本中增加候选启动、健康验证、原子切流、连接排空、正式实例替换、切回及失败恢复。
- 增加部署互斥锁，拒绝并发发布。
- 为测试服务器提供一次性、严格校验的 Nginx 接入脚本和非敏感模板。
- 更新服务器部署 Runbook、工程入口说明和 TOS-AI 工作流。
- 在 `tos-own` 上进行成功发布和失败回退演练。

### 3.2 明确不做

- 不部署或修改北京服务器。
- 不改变业务 API、认证契约、数据库结构或业务处理逻辑。
- 不在 Nginx 中对非幂等 POST 请求启用自动重试，避免重复执行业务操作。
- 不把服务器私有 Nginx、Compose、域名、凭据或环境文件提交到仓库。
- 不在本次任务中改造独立部署的身份服务；它继续遵循当前身份服务部署和 readiness 门禁。
- 不允许破坏性或不向后兼容的数据迁移走蓝绿路径；此类变更必须使用单独维护窗口。

## 4. 方案比较

### 4.1 桥接式蓝绿发布（采用）

先在候选端口运行新镜像，验证后将 Nginx 原子切到候选实例；正式端口完成替换和验证后，再切回正式实例。最终仍保持现有 `18000/18080` 正式端口和 Compose 服务名，不引入长期双副本运维状态。

优点是能够消除容器重建窗口，失败可恢复，并兼容现有 Compose 和运维习惯。代价是需要一次性调整主机 Nginx upstream，并增加候选容器与连接排空编排。

### 4.2 长期 blue/green 双槽

长期保留两套正式服务，每次只更新非活动槽并切换颜色。切换路径最短，但需要长期维护两套 Compose 服务、端口、状态和清理规则，并会扩大身份、数据持久化及运维复杂度。本项目当前没有长期双槽基础，不采用。

### 4.3 维护状态或 Compose `--wait`

替换时返回维护页/JSON 503，或等待新容器健康后才报告完成。实现简单，但仍然存在业务中断，不能满足“发布全过程 5xx 为 0”，不采用为根治方案。

## 5. 架构

### 5.1 固定端口

| 服务 | 正式端口 | 候选端口 | 容器端口 |
| --- | ---: | ---: | ---: |
| `tos-backend` | `127.0.0.1:18000` | `127.0.0.1:18001` | `8000` |
| `tos-frontend` | `127.0.0.1:18080` | `127.0.0.1:18081` | `80` |

候选端口只能绑定到 `127.0.0.1`，不能暴露到外部网卡。

### 5.2 Nginx upstream

主机 Nginx 使用两个稳定名称：

```nginx
upstream tos_backend_active {
    server 127.0.0.1:18000;
}

upstream tos_frontend_active {
    server 127.0.0.1:18080;
}
```

所有当前指向 `127.0.0.1:18000` 的 TOS backend 路由改为 `tos_backend_active`；指向 `127.0.0.1:18080` 的 TOS portal 路由改为 `tos_frontend_active`。旧 `/tos/api/` 兼容入口也直接使用 backend active upstream，不能继续绕到 frontend 容器后再解析固定的 `tos-backend` DNS。

切流只修改 `/etc/nginx/conf.d/tos-active-upstreams.conf`。该文件必须是 `root:root`、mode `0644` 的普通文件。脚本先写同目录临时文件，校验内容仅含批准的 upstream 名称、loopback 地址和四个固定端口，再执行 `nginx -t`。校验通过后以原子 rename 替换并 reload；失败时恢复原文件并再次校验，不能留下部分配置。

### 5.3 候选实例

候选实例通过当前有效的 Compose 参数执行 `docker compose run -d --no-deps`，继承正式服务的镜像、命令、环境、网络和持久化挂载，但使用唯一容器名和候选 host port。脚本必须核对候选容器实际 Image ID 等于本次构建出的 Image ID。

候选实例不使用 `restart: unless-stopped`，不作为长期服务。只有在故障恢复需要继续承载流量时才允许暂时保留。状态写入 `$TOS_ROOT/.deploy_uploads/graceful-state.json`，文件必须是当前部署用户所有、mode `0600` 的普通文件，并记录 deploy ID、active 端口、候选容器 ID 和候选 Image ID；不能记录环境变量、URL query、凭据或业务数据。

## 6. 发布状态机

### 6.1 前置门禁

1. 使用 `$TOS_ROOT/.deploy.lock` 和 `flock -n` 获取独占锁；已有发布时立即失败。
2. 完成现有公开 URL、身份服务、持久化目录、Compose 和包完整性预检。
3. 仅当 `TOS_GRACEFUL_DEPLOY_ENABLED=1` 时进入本流程；校验 upstream 文件是 `root:root`、mode `0644` 的普通文件且不是 symlink。
4. 校验 active upstream 当前指向正式端口 `18000/18080`，且候选端口未被占用。
5. 校验服务器没有未处理的上一次 graceful 发布状态；存在时停止并给出不含敏感信息的恢复指引。

这些门禁必须发生在备份、复制源码、构建、启动或 Nginx 修改之前。

### 6.2 正常流程

1. 保持正式实例在线，备份并更新部署目录源码。
2. 构建 backend、frontend 以及现有流程要求的其他镜像。
3. 从本次构建镜像启动 backend/frontend 候选实例。
4. 按现有 `TOS_VERIFY_RETRIES` 和 `TOS_VERIFY_DELAY` 等待候选端口健康：backend 根接口为 JSON 且版本等于包 manifest；frontend 返回 HTTP 200 且能读取当前构建的静态入口。
5. 将两个 active upstream 在一次 Nginx reload 中切到 `18001/18081`。
6. 运行本地 active-upstream 探针和现有公开入口探针。公开 backend 探针固定使用只读 `GET /tos/desktop-api/api/system/config/installer-versions` 并要求 HTTP 200 JSON；失败时立即切回正式端口并清理候选实例。
7. 等待正式端口上的活动 TCP 连接归零。新请求已经进入候选端口；超时不得停止正式实例。
8. 使用 `docker compose up -d --no-deps` 替换正式 backend/frontend，并执行现有 Image ID、挂载、身份代理配置和健康检查。
9. 将 active upstream 原子切回 `18000/18080`，再次运行本地及公开探针。
10. 等待候选端口活动连接归零，停止并删除候选实例和状态文件。
11. 继续现有发布记录同步、归档和最终报告流程。

### 6.3 连接排空

连接排空不是固定 `sleep`。脚本使用 `ss` 只统计对应 loopback 端口处于 `ESTABLISHED` 的连接，每秒检查一次。`TOS_GRACEFUL_DRAIN_TIMEOUT_SECONDS` 默认 `3600`，只接受 `60` 到 `7200` 的十进制整数，以覆盖当前 Nginx 最长 3600 秒的 Excel 请求。

排空超时时：

- 如果流量已切到候选实例，候选实例继续服务。
- 正式实例不被停止。
- 部署返回非零并保留最小状态文件，等待人工确认后继续或回切。

这样不会为了完成部署而杀死正在执行的业务请求。

## 7. 失败与恢复

| 失败阶段 | 行为 |
| --- | --- |
| 构建或候选启动失败 | 正式 upstream 不变；删除失败候选实例；部署失败。 |
| 候选健康检查失败 | 正式 upstream 不变；保留受限日志摘要后删除候选实例；部署失败。 |
| Nginx 配置测试或 reload 失败 | 恢复原 active-upstream 文件并复检；正式实例继续服务。 |
| 切到候选后的公开探针失败 | 立即切回仍在线的正式实例；验证恢复后删除候选实例。 |
| 正式端口排空超时 | 保持候选处理新流量，保留正式实例处理旧连接；中止后续替换。 |
| 正式实例替换或健康检查失败 | 保持 Nginx 指向健康候选实例；不得自动删除候选实例。 |
| 切回正式实例后的探针失败 | 立即切回候选实例，保留正式实例供诊断；部署失败。 |
| 候选端口排空超时 | 保留候选实例，部署失败；不强杀活动请求。 |

恢复操作只能在状态文件、实际 Nginx upstream、容器 ID、Image ID 和健康探针一致时执行。不得根据容器名猜测当前 active 实例。

## 8. 数据与兼容性约束

蓝绿期间旧版本和新版本可能短暂同时访问 MySQL、MinIO、共享上传目录及本地持久化数据。因此：

- 新版本必须兼容旧版本当前使用的数据结构和文件格式。
- 数据库变更遵循 expand/migrate/contract；本次切流不能同时删除旧字段或执行不可逆迁移。
- 候选健康检查不得写入业务数据。
- 候选和正式实例必须通过现有持久化 validator，挂载和 Image ID 任一不符都禁止切流。
- 需要单实例独占或破坏性迁移的版本必须显式关闭 graceful 模式并进入经授权的维护窗口。

## 9. 文件边界

预计修改：

- `scripts/server/apply-server-update.sh`：接入锁、状态机和 fail-safe 编排。
- `scripts/server/deploy-gitea-main.sh`：传递并验证 graceful 发布开关，保持标准包入口不变。
- `scripts/engineering/package-server-update.test.mjs`：覆盖事件顺序、失败恢复和打包内容。
- `scripts/engineering/package-server-update.mjs`：仅在新增部署 helper/template 需要进入标准包时更新清单。
- `docs/server-deployment-runbook.md`：测试服务器一次性接入、部署、观察和恢复命令。
- `docs/tos-ai-workflow.md`、`docs/engineering-entrypoints.md`、`README.md`：同步发布流程事实。

预计新增：

- `scripts/server/configure-graceful-upstreams.sh`：一次性配置并严格验证主机 Nginx upstream；默认 dry-run，只有显式 `--apply --site-file <absolute-path>` 才修改目标站点。
- `scripts/server/graceful-deploy-lib.sh`：候选实例、原子切流、探针、排空和恢复的独立函数边界。
- `deploy/nginx/tos-active-upstreams.conf.example`：不含域名和凭据的 upstream 模板。

不修改服务器私有 `docker-compose.tos.yml`、域名站点文件或 secret include 的仓库版本。测试服务器接入时先创建时间戳备份，再由配置脚本只替换批准的 upstream origin。

## 10. 测试策略

### 10.1 自动化测试

按 TDD 增加真实 Bash 行为夹具，至少覆盖：

- 锁冲突发生在任何部署副作用之前。
- 候选实例必须在 Nginx 切流前健康且 Image ID 正确。
- `nginx -t` 失败不 reload、不切流。
- 候选探针失败时正式实例保持 active。
- 切流、排空、正式替换、切回和候选清理的事件顺序固定。
- 正式端口排空超时不执行 `docker compose up`。
- 正式实例失败时 active upstream 保持候选端口。
- 切回后探针失败会回到候选端口。
- 非法端口、路径、symlink、权限和多行命令输出 fail closed。
- graceful helper 和 Nginx 模板进入标准服务器包且保持 LF。

执行：

```powershell
npm run test:server-package
npm run server:package:dry-run
npm run check:changed:dry-run
npm run check:changed
git diff --check
```

若 `check:changed` 因部署核心边界升级到更完整门禁，则按其输出补跑，不跳过发布专项检查。

### 10.2 测试服务器验收

1. 只在 `tos-own` 配置 graceful upstream，并先执行配置 dry-run。应用时将原站点配置备份到 `/etc/nginx/tos-backups/<timestamp>/`、设置备份为 mode `0600`，再执行 `nginx -t`。
2. 从 `codex/graceful-server-deploy` 分支执行标准 `deploy-tos` 链路，不合并 `main`。
3. 部署前启动持续探针，同时请求 portal、backend 健康入口和一个无副作用 API 契约；采样间隔不高于 250ms。
4. 正常部署验收：全过程 `5xx = 0`，候选与正式版本匹配 manifest，最终 upstream 回到正式端口，候选容器被清理。
5. 失败演练验收：人为让候选健康检查失败，确认没有切流且正式服务持续可用；再人为让正式实例健康检查失败，确认 Nginx 保持指向候选实例且公开入口无 5xx。
6. 核对 Docker restart count、Nginx error log、部署状态文件和公开探针摘要；不得输出 Cookie、Token、环境值或业务文件内容。

只有测试服务器成功发布和失败演练都通过后，才形成北京服务器接入建议；北京服务器仍需用户另行明确授权。

## 11. 验收标准

- 自动化部署专项测试全部通过。
- 测试服务器正常发布期间 portal 与 backend 公开探针 `5xx = 0`。
- 发布时旧连接不会因容器替换被强制终止。
- 候选失败不会改变当前 active upstream。
- 正式实例失败时健康候选实例继续服务。
- 最终正式端口、容器、Image ID、版本和持久化挂载一致。
- 测试服务器之外的主机没有任何状态变更。
- 仓库和日志中没有新增密钥、Token、Cookie、连接串或服务器私有配置。

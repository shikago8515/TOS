# TOS 服务器部署 Runbook

本文记录服务器 `~/TOS` 目录式 Docker Compose 更新流程。完整开发、Gitea、版本和发布门禁见 `docs/tos-ai-workflow.md`；本文只保留服务器实操步骤。

## 适用边界

- 服务器路径：`/home/obito_li/TOS`
- 包落地目录：`/home/obito_li/TOS/.deploy_uploads/`
- Compose 文件：`docker-compose.tos.yml`
- 后端服务：`tos-backend`，本机端口 `127.0.0.1:18000`
- 前端服务：`tos-frontend`，本机端口 `127.0.0.1:18080`
- 身份服务：`tos-identity`，建议本机端口 `127.0.0.1:18088`；首次接入按 `deploy/tos-identity/README.md` 完成私有 Compose/Nginx 配置
- 外层认证：现有 `tos-authelia` 容器和配置可保留给其他站点，但不得继续保护任何 TOS 路径；TOS 路径只使用本次 Java 登录和权限鉴权

### Java 登录切换硬规则

正式切换时，下面四类 TOS 路径都不得继承 server 级或上级 `location` 的 Authelia
`auth_request`/include：

| 路径 | 切换后的唯一认证边界 |
| --- | --- |
| `/tos/` | 对未登录请求公开静态前端，由 Vue 首屏显示登录页 |
| `/tos/identity-api/` | 对登录、CSRF、注册和找回密码接口公开到 Java；其余权限由 Spring Security 控制 |
| `/tos/desktop-api/` | 只执行 `auth_request /_tos_identity_authz`，不得再串联 Authelia |
| `/tos/desktop-api/api/run-observer/v1/source-agents/` | 仅供本机 Source Agent；关闭 Java/Authelia 子请求，由 FastAPI 独立 Bearer token 校验 |
| `/tos/desktop-api/api/run-observer/v1/source-investigations/` | 仅供本机 Source Agent；关闭 Java/Authelia 子请求，由 FastAPI 独立 Bearer token 校验 |
| 独立 `https://cloud.<企业域名>/tos/cloudreve/` | 不继承 Authelia；Cloudreve 保留自己的独立登录，TOS 只提供经授权的跨 origin 导航入口 |

如果 Authelia 指令配置在 `server {}`，应在 `/tos/`、`/tos/identity-api/`、上述两个 Source Agent
最长前缀和内部 `/_tos_identity_authz` location 显式配置 `auth_request off;`，并让其余
`/tos/desktop-api/` 请求的当前层 `auth_request` 只指向 Java 鉴权。两个 Source Agent location
必须清空门户身份头及 `X-TOS-Proxy-Secret`，只把 Bearer token 交给 FastAPI 校验；不得放宽到
`/api/run-observer/`、`/api/admin/run-observer/` 或其他业务 API。Cloudreve 必须迁移到不同的
HTTPS hostname，其独立 server 中同样显式关闭继承的 Authelia。现有 Authelia 可继续保护
其他站点或运维入口。不要删除整个 Authelia 服务来实现切换，也不要让同一请求先后经过
Authelia 和 Java 两套登录。

禁止把 Cloudreve 继续反向代理在 TOS hostname 下。即使使用不同端口，浏览器 Cookie 仍按
hostname 而不是端口隔离；同 origin 的 Cloudreve 页面还可以携带 TOS HttpOnly Cookie 调用
identity API。部署模板见 `deploy/tos-identity/nginx-cloudreve-independent-server.example.conf`。

服务器 `~/TOS` 不是 Git 仓库，不能在该目录使用 `git pull` 更新。默认部署方式是：本地改完后合并并推送到 Gitea `main`，服务器执行 `deploy-tos`，通过 Gitea deploy key 免密拉取代码，再在服务器本地生成标准更新包并部署到 `~/TOS`。

只有 Gitea 或服务器拉代码不可用时，才退回旧备用方案：本机从 clean commit 生成标准更新包，通过 MobaXterm SFTP 上传到 `.deploy_uploads/`，再在服务器解压并执行包内脚本。

截图中如存在 `_deploy_uploads` 或 `_source_uploads`，视为历史目录；新流程只使用 `.deploy_uploads`。

服务器部署不等于 Windows Electron 打包。只有发布桌面安装包、自动更新包或正式 Windows 客户端时，才运行 `npm run build:win`。

## 备用方案：本机准备

默认 Gitea main 部署不需要在本机生成 `.tar.gz`。只有 Gitea 或服务器拉代码不可用时，才在 Windows PowerShell 执行：

```powershell
cd D:\project\TOS-main

git status --short --branch
npm run check:changed:dry-run
npm run check:changed
npm run server:package:dry-run
npm run server:package
```

`server:package` 会：

- 要求正式打包时工作区 clean。
- 校验 `app-version.json` 与 `releaseNotes.json` 版本一致。
- 以 `VITE_BACKEND_URL=/tos/desktop-api` 构建前端。
- 生成 `release/server/tos-server-update-v<version>-<yyyyMMddHHmmss>-<gitShortSha>.tar.gz`。
- 写入包内 `deploy/manifest.json` 和 `deploy/apply-server-update.sh`，并携带
  `deploy/tos-identity/` 的 Compose/Nginx/公开 URL 模板，以及不含真实密钥的
  `deploy/run-observer.compose.yml`、`deploy/run-observer.env.example` 可选接入合同。

备用上传前确认包名包含本次版本和 Git commit 短 SHA。只上传生成的 `.tar.gz`，不要上传源码目录、`node_modules`、`dist` 散文件、Dockerfile、`nginx.conf` 或 `docker-compose.tos.yml`。

服务器更新包覆盖 `tms-backend`、`tms-frontend`、`tms-identity-service`、`run-observer` 和 `app-version.json` 等源码/构建内容，不包含 `tms-electron-app/automation-apps`、`automation-launcher`、`browser-plugins` 或 `external-apps`。服务器私有 Compose 必须预先定义 `tos-backend` 和 `tos-identity`；缺少任一服务时应用脚本会在备份和复制前退出。更新包始终不包含也不覆盖服务器私有 `docker-compose.tos.yml` 或真实 Observer 环境文件。桌面自动化、automation helper 或 Electron 外部应用修复需要走对应桌面发布链路。

## 可选启用 backend/frontend/identity 无中断更新

默认 `TOS_GRACEFUL_DEPLOY_ENABLED=0`，继续使用现有 Compose recreate 路径。无中断模式把
`tos-backend`、`tos-frontend` 和 `tos-identity` 纳入同一个候选、切流、排空和正式替换事务。
标准服务器包携带 `deploy/graceful-deploy-lib.sh`、`deploy/configure-graceful-upstreams.sh` 和
`deploy/nginx/tos-active-upstreams.conf.example`，但不会携带或覆盖服务器真实 Nginx 站点文件。

### 一次性 Nginx 接入

必须先在目标服务器源码目录 dry-run，`--site-file` 替换为该服务器实际 TOS 站点文件。脚本只允许把
backend `127.0.0.1:18000`、frontend `127.0.0.1:18080` 和 identity `127.0.0.1:18089`
改为三个命名 upstream，不修改 Cloudreve `15212` 或其他站点：

```bash
cd "$HOME/TOS-source"
bash scripts/server/configure-graceful-upstreams.sh \
  --site-file /etc/nginx/sites-enabled/example.conf \
  --upstream-file /etc/nginx/conf.d/tos-active-upstreams.conf
```

核对 dry-run 后显式应用：

```bash
sudo bash scripts/server/configure-graceful-upstreams.sh --apply \
  --site-file /etc/nginx/sites-enabled/example.conf \
  --upstream-file /etc/nginx/conf.d/tos-active-upstreams.conf

sudo nginx -t
sudo stat -c '%U:%G %a %n' /etc/nginx/conf.d/tos-active-upstreams.conf
```

目标 upstream 文件必须是 `root:root`、mode `0644` 的普通文件且不是 symlink。配置器会保留 mode
`0600` 的时间戳备份；`nginx -t` 或 reload 失败会恢复原站点和原 upstream。零匹配、相对路径、
路径中的 symlink 或遗留旧 origin 都会在 reload 前失败。

### 启用与验收

仅在一次性接入、配置回滚和候选端口空闲均已验证后启用。分支命令只用于自己的测试服务器验收；正式
流程仍应先合并到 Gitea `main`：

```bash
TOS_DEPLOY_BRANCH=codex/graceful-server-deploy \
TOS_GRACEFUL_DEPLOY_ENABLED=1 \
bash "$HOME/server-scripts/deploy-tos.sh"
```

正式端口保持 backend `18000`、frontend `18080`、identity `18089`，临时候选端口固定为 loopback
backend `18001`、frontend `18081`、identity `18090`。脚本先构建并验证候选 Image ID、版本、页面和
identity readiness，再原子切流；只有正式端口实际
`ESTABLISHED` 连接归零后才 recreate 正式服务，最后切回正式端口并排空、删除候选。排空超时默认
`3600` 秒，只接受 `60..7200` 的十进制整数；超时不会强杀请求。切流后的公共 backend 探针固定为只读
`GET /tos/desktop-api/api/system/config/installer-versions`，identity 探针固定为只读 capabilities 接口，
不重试业务 POST。

identity 的正式端口为 `18089`，候选端口为 `18090`；两者都只绑定 loopback。

### 状态文件与恢复方向

未完成发布会保留 `~/TOS/.deploy_uploads/graceful-state.json`，mode 必须为 `0600`。当前状态使用
`"schema": 2`，只记录 deploy ID、phase、三组 active 端口、三个候选容器 ID 和 Image ID，不记录 URL、
凭据或业务数据。成功清理后该文件不存在。

| `phase` | 预期 active upstream | 允许的恢复方向 |
| --- | --- | --- |
| `candidates-ready` | `18000/18080/18089` | 校验三个候选 ID/Image ID 后删除候选，或重新验证候选后继续；不得直接切流 |
| `candidate-active` | `18001/18081/18090` | 保持候选承载；只有三项正式实例版本和健康均确认后才可切回正式 |
| `formal-replacing` | `18001/18081/18090` | 保持候选，按下方受控恢复块重新创建并验证三项正式服务，再切回 |
| `formal-active` | `18000/18080/18089` | 保持正式，等待 `18001/18081/18090` 连接归零后删除候选 |
| `rollback-required` | 通常为 `18001/18081/18090` | 停止自动操作，核对实际 Nginx、候选与正式实例；任何不一致均人工升级处理 |

任何 phase、端口、文件权限、容器 ID、实际 Image ID、running 状态或健康结果与状态文件不一致时，
立即停止；不得按容器名猜测、不得删除候选、不得强制切流。状态文件存在时不要启动第二次部署。

以下块只适用于已确认 `phase=formal-replacing` 的恢复。`ACTIVE_COMPOSE_ARGS` 必须补齐本次部署实际使用的
私有 overlay；不确定时停止，不要用基础 Compose 猜测：

```bash
cd "$HOME/TOS"
STATE="$PWD/.deploy_uploads/graceful-state.json"
test -f "$STATE" && test ! -L "$STATE"
test "$(stat -c '%a' "$STATE")" = 600
test "$(stat -c '%u' "$STATE")" = "$(id -u)"

mapfile -t FIELDS < <(python3 - "$STATE" <<'PY'
import json
from pathlib import Path
import re
import sys

payload = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
required = {
    "schema", "deploy_id", "phase", "backend_port", "frontend_port", "identity_port",
    "backend_container_id", "frontend_container_id", "identity_container_id",
    "backend_image_id", "frontend_image_id", "identity_image_id",
}
if set(payload) != required or payload["schema"] != 2 or payload["phase"] != "formal-replacing":
    raise SystemExit("state schema or phase is not eligible for this recovery")
if (payload["backend_port"], payload["frontend_port"], payload["identity_port"]) != (18001, 18081, 18090):
    raise SystemExit("candidate ports do not match the recovery contract")
for key in ("backend_container_id", "frontend_container_id", "identity_container_id"):
    if not re.fullmatch(r"[0-9a-f]{64}", payload[key]):
        raise SystemExit(f"invalid {key}")
for key in ("backend_image_id", "frontend_image_id", "identity_image_id"):
    if not re.fullmatch(r"sha256:[0-9a-f]{64}", payload[key]):
        raise SystemExit(f"invalid {key}")
for key in (
    "phase", "deploy_id", "backend_container_id", "frontend_container_id", "identity_container_id",
    "backend_image_id", "frontend_image_id", "identity_image_id",
):
    print(payload[key])
PY
)
test "${#FIELDS[@]}" = 8
PHASE="${FIELDS[0]}"
DEPLOY_ID="${FIELDS[1]}"
BACKEND_ID="${FIELDS[2]}"
FRONTEND_ID="${FIELDS[3]}"
IDENTITY_ID="${FIELDS[4]}"
BACKEND_IMAGE_ID="${FIELDS[5]}"
FRONTEND_IMAGE_ID="${FIELDS[6]}"
IDENTITY_IMAGE_ID="${FIELDS[7]}"

LIB="$PWD/.deploy_uploads/work/$DEPLOY_ID/deploy/graceful-deploy-lib.sh"
MANIFEST="$PWD/.deploy_uploads/work/$DEPLOY_ID/deploy/manifest.json"
test -f "$LIB" && test ! -L "$LIB" && test -f "$MANIFEST"
EXPECTED_VERSION="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1], encoding="utf-8"))["version"])' "$MANIFEST")"

ACTIVE_COMPOSE_ARGS=(-f docker-compose.tos.yml) # 按原部署补齐已核实的私有 overlay
docker_compose() { sudo docker compose "${ACTIVE_COMPOSE_ARGS[@]}" "$@"; }
docker_compose config >/dev/null

TOS_ROOT="$PWD"
TOS_GRACEFUL_DEPLOY_ENABLED=1
TOS_GRACEFUL_DEPLOY_ID="$DEPLOY_ID"
source "$LIB"
graceful_validate_active_upstream_file
graceful_assert_active_ports 18001 18081 18090

test "$(sudo docker inspect --format '{{.Id}} {{.Image}} {{.State.Running}}' "$BACKEND_ID")" = "$BACKEND_ID $BACKEND_IMAGE_ID true"
test "$(sudo docker inspect --format '{{.Id}} {{.Image}} {{.State.Running}}' "$FRONTEND_ID")" = "$FRONTEND_ID $FRONTEND_IMAGE_ID true"
test "$(sudo docker inspect --format '{{.Id}} {{.Image}} {{.State.Running}}' "$IDENTITY_ID")" = "$IDENTITY_ID $IDENTITY_IMAGE_ID true"
graceful_verify_backend 18001 "$EXPECTED_VERSION"
graceful_verify_frontend 18081
graceful_verify_identity 18090

docker_compose up -d tos-backend tos-frontend tos-identity
graceful_verify_backend 18000 "$EXPECTED_VERSION"
graceful_verify_frontend 18080
graceful_verify_identity 18089
graceful_switch_upstreams 18000 18080 18089
graceful_write_state formal-active 18000 18080 18089 \
  "$BACKEND_ID" "$FRONTEND_ID" "$IDENTITY_ID" \
  "$BACKEND_IMAGE_ID" "$FRONTEND_IMAGE_ID" "$IDENTITY_IMAGE_ID"
graceful_wait_for_drain candidate-backend 18001
graceful_wait_for_drain candidate-frontend 18081
graceful_wait_for_drain candidate-identity 18090
graceful_remove_candidates "$BACKEND_ID" "$FRONTEND_ID" "$IDENTITY_ID"
rm -f -- "$STATE"
```

该恢复块恢复 backend/frontend/identity。Run Observer、FastAPI identity overlay、持久化挂载或公开入口有任何特殊
配置时，必须先把原 Compose 参数和对应验证补回，再执行切流。北京服务器当前未完成 active-upstream
接入，`TOS_GRACEFUL_DEPLOY_ENABLED` 必须保持 `0`；本次只部署自己的测试服务器，不操作北京服务器。

### 可选启用 Run Observer

默认 `TOS_RUN_OBSERVER_ENABLED=0`：更新包会同步 Observer 源码和接入模板，但脚本会明确输出
`Run Observer integration: DISABLED`，不会把“文件已复制”当成“服务已接入”。要随一次更新正式启用：

1. 先从服务器实际运行状态确认一个已同时连接 `tos-backend` 与 MySQL 的 Docker 外部网络；
   不复制另一台服务器的网络名、数据库服务名或容器名。
2. 从包内 `deploy/run-observer.env.example` 创建服务器私有的 `0600` 环境文件，填写
   `RUN_OBSERVER_DOCKER_NETWORK`、真实 `RUN_OBSERVER_MYSQL_HOST`、数据库凭据、三枚不同令牌和
   32 字节配置加密密钥。`RUN_OBSERVER_URL` 在该共享网络中通常为 `http://run-observer:8090`。
3. 执行包内脚本前设置：

```bash
export TOS_RUN_OBSERVER_ENABLED=1
export TOS_RUN_OBSERVER_ENV_FILE=deploy/private/run-observer.env
```

启用后，应用脚本固定以以下合同合并 Compose，并在任何备份/复制前校验完整配置：

```bash
docker compose \
  --env-file deploy/private/run-observer.env \
  --profile run-observer \
  -f docker-compose.tos.yml \
  -f deploy/run-observer.compose.yml \
  config
```

Overlay 只扩展已存在的 `tos-backend`，向它注入 `RUN_OBSERVER_URL`、ingest/internal/source-agent
token，并新增仓库管理的 `run-observer` 服务；私有 Compose 仍是服务器事实来源。若环境文件缺失、
变量不全、外部网络不兼容、Observer 不健康或后台无法与其共享网络，部署必须失败而不是降级为成功。

## 备用方案：上传

把本地生成的更新包上传到：

```text
/home/obito_li/TOS/.deploy_uploads/
```

如果目录不存在，先在服务器执行：

```bash
mkdir -p ~/TOS/.deploy_uploads
```

## 备用方案：服务器更新

在服务器终端执行，替换 `PKG` 为实际上传文件名：

```bash
cd ~/TOS

export TOS_PORTAL_PUBLIC_URL=https://tos.example.internal/tos/
export TOS_IDENTITY_PUBLIC_BASE_URL=https://tos.example.internal/tos/identity-api
export TOS_CLOUDREVE_PUBLIC_BASE_URL=https://cloud.tos.example.internal/tos/cloudreve/

PKG=".deploy_uploads/tos-server-update-v你的版本-你的时间戳-你的SHA.tar.gz"
DEPLOY_ID="$(date +%Y%m%d%H%M%S)"
WORK=".deploy_uploads/work/${DEPLOY_ID}"

test -f "$PKG" || { echo "找不到上传包: $PKG"; exit 1; }

rm -rf "$WORK"
mkdir -p "$WORK"
tar -xzf "$PKG" -C "$WORK"

PKG="$PKG" DEPLOY_ID="$DEPLOY_ID" bash "$WORK/deploy/apply-server-update.sh"
```

包内脚本会：

- 校验 `deploy/manifest.json`，包括包内 `tms-frontend/dist` 的完整文件清单、逐文件 SHA-256 和目录树 SHA-256。
- 备份 `tms-backend`、`tms-frontend`、已有 `tms-identity-service` 和 `app-version.json`。
- 覆盖 FastAPI 后端、前端、Java 身份服务源码和前端 `dist`。
- 保留服务器已有 `tms-backend/Dockerfile`、`tms-frontend/Dockerfile`、`tms-frontend/nginx.conf`、`docker-compose.tos.yml` 和 `authelia/`。
- 在任何备份/复制前确认私有 Compose 包含 `tos-identity`，并校验三个公开 URL 环境变量均为
  HTTPS，且 Cloudreve 使用独立 hostname。
- 默认重建 `tos-backend` 和 `tos-identity`，并复用已有 `tos-frontend` 镜像；显式开启并通过 graceful preflight 时改走候选切流与连接排空。仅当显式设置 Observer 开关和私有环境文件时，才以可选 overlay 更新 `run-observer`。
- `tos-frontend` 必须已有服务器私有镜像。应用脚本禁止在服务器重新构建前端，启动正式容器后先备份 webroot，再清空 `/usr/share/nginx/html`、原样写入包内唯一的预构建 `dist`，最后按文件数和逐文件 SHA-256 校验；失败时恢复原 webroot。
- 必检后端、前端、Java 本地 readiness，以及公开 portal、只读 backend installer versions、identity capabilities 和 Cloudreve
  ping；任何 302、Authelia、非 200 或 capabilities 契约错误都使部署失败。
- 成功后将上传包移动到 `.deploy_uploads/applied/`。

同一版本发布东莞和北京时，必须执行“构建一次、两边复用”：只生成一个标准 `.tar.gz` 和它的 `.sha256`，先在东莞应用并验证，再把这两个完全相同的文件上传北京应用。第二台服务器不得重新运行 `npm run server:package`，也不得使用会重新生成包的一键入口；两边最终以 `deploy/manifest.json.frontendDist.treeSha256` 作为前端产物身份，而不是比较文件时间或仅检查首页能否打开。

默认备份路径：

```text
~/TOS/backups/tms-backend.<DEPLOY_ID>
~/TOS/backups/tms-frontend.<DEPLOY_ID>
~/TOS/backups/tms-identity-service.<DEPLOY_ID>
~/TOS/backups/app-version.<DEPLOY_ID>.json
```

如需整目录备份，在执行包内脚本前额外执行：

```bash
FULL_STAMP=$(date +%Y%m%d%H%M%S)
cp -a ~/TOS ~/TOS.backup.full.$FULL_STAMP
```

## 首个平台管理员一次性引导

仅在 `tos_identity` 空库第一次启动时执行以下流程：

1. 先备份服务器私有 Compose、Nginx 和 `tos-identity.env`，确认数据库确实为空。
2. 在服务器私有环境文件中临时设置
   `TOS_IDENTITY_BOOTSTRAP_USERNAME`、`TOS_IDENTITY_BOOTSTRAP_EMAIL`、
   `TOS_IDENTITY_BOOTSTRAP_PASSWORD`、`TOS_IDENTITY_BOOTSTRAP_DISPLAY_NAME`。一次性密码必须是
   新生成的强密码，不得出现在命令参数、Git、部署包、工单或聊天记录中。
3. 启动 `tos-identity`。Flyway 创建表后，服务只在用户表为空时创建一个
   `PLATFORM_ADMIN`，并把该账号标记为首次登录强制改密；缺少任一引导变量时空库启动必须失败。
4. 使用该账号完成第一次登录和强制改密，验证旧的一次性密码已经不能再次登录。
5. 立即从服务器私有环境文件中删除全部 `TOS_IDENTITY_BOOTSTRAP_*` 变量，并强制重建容器；
   仅执行 `restart` 不会移除容器创建时已经注入的环境变量：

```bash
cd ~/TOS
sudo docker compose -f docker-compose.tos.yml up -d --force-recreate tos-identity
sudo docker compose -f docker-compose.tos.yml exec -T tos-identity sh -c \
  'if env | grep -q "^TOS_IDENTITY_BOOTSTRAP_"; then exit 1; fi'
curl -fsS http://127.0.0.1:18088/actuator/health/readiness
```

6. 验收账号仍可使用新密码登录、拥有 `PLATFORM_ADMIN`，且 `mustChangePassword=false`。
   引导变量删除后，已有用户的数据库应能正常重启；不得通过重新放回引导变量来做日常密码重置。

回滚身份接入时保留 `tos_identity` schema 和审计数据，不恢复或重新注入一次性引导变量。
只有在确认仍是从未成功创建过用户的空库时，才允许重新生成一套全新的引导密码再次执行本节。

## 验证

包内脚本会执行基础验证。发布完成后建议再次执行：

```bash
cd ~/TOS

sudo docker compose -f docker-compose.tos.yml ps
curl -s http://127.0.0.1:18000/
curl -I http://127.0.0.1:18080/
```

后端版本应返回当前产品版本，例如：

```json
{"message":"TMS Backend API is running","version":"0.9.8-beta.3.2","docs":"/docs"}
```

如果脚本刚重启后 `curl` 为空，等待几秒后重新执行：

```bash
curl -s http://127.0.0.1:18000/
sudo docker compose -f docker-compose.tos.yml logs --tail=120 tos-backend
```

启用 Java 登录后还必须完成以下边界验收。状态码可记录，响应 Cookie、Bearer、CSRF token 和
网关密钥不得写入发布记录：

```bash
curl -sS -o /dev/null -w 'tos_frontend=%{http_code}\n' https://你的域名/tos/
curl -sS -o /dev/null -w 'identity_csrf=%{http_code}\n' https://你的域名/tos/identity-api/api/v1/auth/csrf
curl -sS -o /dev/null -w 'desktop_unauthenticated=%{http_code}\n' https://你的域名/tos/desktop-api/health
curl -sS -o /dev/null -w 'cloudreve_entry=%{http_code}\n' https://cloud.你的域名/tos/cloudreve/
```

验收结果必须满足：`/tos/` 和 CSRF 接口不跳转 Authelia；未登录访问
`/tos/desktop-api/health` 由 Java 返回 401，而不是 Authelia 的 302/登录 HTML；工厂账号访问该
接口返回 403；总部业务账号可访问；独立 Cloudreve hostname 只进入 Cloudreve 自身入口，
不出现 Authelia。浏览器开发者工具中，Cloudreve 请求不得携带 TOS 的 `__Host-TOS_SESSION` 或
`XSRF-TOKEN`。浏览器退出 TOS 后再次访问业务接口必须回到 TOS 登录页，不得残留第二套
Authelia 登录状态。

最后打开线上页面，按 `Ctrl + F5` 强制刷新，进入“系统设置”，确认版本卡片显示当前版本。

发布记录使用 `docs/templates/server-release-record.md`。

## 桌面安装包与 MinIO

TOS 桌面安装包不放在服务器 `~/TOS` 源码目录里，而是放在 `automation-stack` 的 MinIO Docker volume 中。

服务器实际位置：

```text
MinIO compose: /home/obito_li/automation-stack/compose.yaml
MinIO container: minio
Container data path: /data
Host Docker volume: /var/lib/docker/volumes/automation-stack_minio_data/_data
TOS downloads bucket path: /var/lib/docker/volumes/automation-stack_minio_data/_data/tos-downloads
```

`tos-downloads` bucket 的安装包对象约定：

```text
tos-desktop/TOS-Desktop-Setup.exe
tos-desktop/installers/<version>/TOS-Desktop-Setup.<version>.exe
tos-desktop/TOS-Desktop-Payload.zip
tos-desktop/payloads/<payload-sha256>/TOS-Desktop-Payload.zip
tos-desktop-full/TOS-Desktop-Full-Setup.exe
tos-desktop-full/installers/<version>/TOS-Desktop-Full-Setup.<version>.exe
automation-helper/TOS-Automation-Helper-Setup.exe
automation-helper/installers/<version>/TOS-Automation-Helper-Setup.<version>.exe
automation-helper/TOS-Automation-Helper-Payload.zip
automation-helper/payloads/<payload-sha256>/TOS-Automation-Helper-Payload.zip
```

`tos-desktop/TOS-Desktop-Setup.exe`、`tos-desktop-full/TOS-Desktop-Full-Setup.exe` 和 `automation-helper/TOS-Automation-Helper-Setup.exe` 是兼容旧下载入口的 latest 对象；每次更新必须同时保留对应的 `<prefix>/installers/<version>/*.<version>.exe` 版本归档对象。发布自动化助手时必须先提升
`app-version.json`、`tms-electron-app/package.json`、`tms-backend/app_version.py` 的版本号，再构建和上传安装包。

不要直接替换 Docker volume 下的 `part.*` 文件。MinIO 大对象由 metadata 和分片组成，必须通过 MinIO API、`mc cp` 或后端上传辅助流程写入。

服务器必须在私有 Compose 环境中设置 `TOS_EXCEL_UPLOAD_BACKUP_ENABLED=true`，并确认 MinIO/MySQL 可用；该兼容变量同时启用共享处理链路的 Excel/PDF 原始上传备份。发布前置检查和容器验证都会拒绝缺少该真值的配置，避免部署后静默停备份。原始文件进入 `tos-upload-backups` bucket，业务元数据统一写入 MySQL `tos_activity_files` 表。该 bucket 只作为审计追溯用途，不对前端暴露公开下载入口；服务器上应配置 180 天自动清理：

```bash
mc ilm rule add ALIAS/tos-upload-backups --expire-days 180
mc ilm rule ls ALIAS/tos-upload-backups
```

Excel 处理结果历史文件保存到 `tos-results` bucket，MySQL 索引写入 `tos_activity_files`，`file_role='result_file'`。本地后端只调用服务器归档接口 `/api/process-history/result-files`，无结果文件的受控失败写入同级 `/api/process-history/failures`；两者都不得直连本机 MinIO 或在前端保存服务器写入 token。服务器应为结果历史预留 180 天清理策略：

```bash
mc ilm rule add ALIAS/tos-results --expire-days 180 --prefix process-results/
mc ilm rule ls ALIAS/tos-results
```

下载中心现已提供应用层保留策略，必须由应用先同步删除 MySQL 索引并登记 MinIO 清理任务。上述 180 天 ILM 是上线初期的兜底规则，不能代替应用清理。应用层 60 天策略稳定运行后，可按 `docs/download-center-retention.md` 将 ILM 调整为 90 天；不要把 ILM 设置得早于应用保留期。

服务器后端必须显式设置 `TOS_PROCESS_HISTORY_ARCHIVE_MODE=local`，并在私有 `TOS_PROCESS_HISTORY_WRITER_BINDINGS_JSON` 中为每个发送方配置独立 writer id、token SHA-256 和固定 IAM 租户/账号；业务站点发送端设置 `TOS_PROCESS_HISTORY_ARCHIVE_MODE=remote`，并配置对应的 `TOS_PROCESS_HISTORY_ARCHIVE_WRITER_ID`、原始 `TOS_PROCESS_HISTORY_ARCHIVE_TOKEN` 和 HTTPS 服务器归档地址 `TOS_PROCESS_HISTORY_ARCHIVE_URL`。真实 token 只放在发送端私有环境中，不写入仓库。旧 `TOS_PROCESS_HISTORY_WRITE_TOKEN`、`TOS_PROCESS_HISTORY_DISABLE_LOCAL_ARCHIVE` 和 `TOS_ALLOW_REMOTE_HISTORY_ARCHIVE` 仅兼容一个版本，不能再作为新部署配置或接受请求体自报租户/账号。

需要从业务站点向公司测试服务器保留第二份处理数据时，在业务站点私有环境中额外设置 `TOS_PROCESS_ARTIFACT_MIRROR_ENABLED=true`、`TOS_PROCESS_ARTIFACT_MIRROR_BASE_URL`、`TOS_PROCESS_ARTIFACT_MIRROR_WRITER_ID` 和 `TOS_PROCESS_ARTIFACT_MIRROR_TOKEN`。目标 writer id 与 token SHA-256 必须存在于公司测试服务器的 writer 绑定中。镜像采用 `TMS_BACKEND_DATA_DIR/process-artifact-mirror-outbox` 持久队列，不能把该目录挂到临时文件系统；业务站点仍使用本站 MinIO/MySQL 提供下载，不把用户下载切到测试服务器。启用镜像但缺少地址、writer id 或 token 时部署前置检查必须失败。

`ALIAS` 使用服务器 MinIO client 已配置的别名，不要把 MinIO access key 或 secret key 写入仓库、命令记录或交付文档。

替换 TOS 桌面安装包时，先删除旧的 TOS desktop 对象：

```text
tos-desktop/TOS-Desktop-Setup.exe
tos-desktop/installers/*
tos-desktop/TOS-Desktop-Payload.zip
tos-desktop/payloads/*
tos-desktop-full/TOS-Desktop-Full-Setup.exe
tos-desktop-full/installers/*
```

不要删除 `automation-helper/*`，除非本次也重新构建并验证了小助手安装包。

浏览器页面使用后端代理下载地址，不直接暴露 MinIO：

```text
https://ai.tomwell.net:56130/tos/tos-desktop/download
https://ai.tomwell.net:56130/tos/tos-desktop-full/download
https://ai.tomwell.net:56130/tos/automation-helper/download
https://ai.tomwell.net:56130/tos/desktop-api/api/process-history/files/{file_id}/download
```

## 从 Gitea main 默认部署

“合并到 Gitea `main` 后，在服务器本地生成发布包并更新”是默认服务器发布流程。仍然不要把 `~/TOS` 改成 Git 仓库，保持两个目录：

```text
/home/obito_li/TOS-source   # Git 源码目录，跟踪 Gitea main
/home/obito_li/TOS          # Docker Compose 部署目录，不执行 git pull
```

服务器首次准备：

```bash
cd ~
git clone ssh://git@gitea-tos/luenthai-ai/TOS.git TOS-source
chmod +x ~/TOS-source/scripts/server/deploy-gitea-main.sh
```

服务器免密部署约定：

```text
Gitea SSH clone URL: ssh://git@172.16.48.208:222/luenthai-ai/TOS.git
SSH host alias: gitea-tos
部署 wrapper: /home/obito_li/server-scripts/deploy-tos.sh
快捷命令: deploy-tos
```

`gitea-tos` 由服务器 `~/.ssh/config` 指向 `172.16.48.208:222`，使用只读 deploy key。不要把私钥、token 或密码写入仓库、remote URL、命令历史或发布记录。

`/home/obito_li/server-scripts/deploy-tos.sh` 内容约定：

```bash
#!/usr/bin/env bash
set -euo pipefail
cd "$HOME/TOS-source"
TOS_GITEA_REMOTE_URL="ssh://git@gitea-tos/luenthai-ai/TOS.git" bash scripts/server/deploy-gitea-main.sh
```

快捷命令由服务器 shell 配置提供：

```bash
alias deploy-tos="$HOME/server-scripts/deploy-tos.sh"
```

以后 Gitea 合并到 `main` 后，优先在服务器执行：

```bash
deploy-tos
```

手动排障时可展开执行：

```bash
cd ~/TOS-source
git pull --ff-only origin main
bash scripts/server/deploy-gitea-main.sh
```

脚本会执行：

- 确认 `~/TOS-source` 是 clean checkout，并通过 `git pull --ff-only origin main` 对齐 Gitea `main`；如存在未提交改动或无法 fast-forward，直接失败并要求人工处理。
- 拒绝把 `~/TOS` 当成 Git 仓库更新，避免覆盖服务器专用的 `docker-compose.tos.yml`、`authelia/`、Dockerfile 和备份目录。
- 运行服务器部署专用包检查：`npm run test:server-package`、`npm run server:package:dry-run` 和 `npm run server:package`。默认不重复运行前端 `typecheck/test` 和后端 `unittest`；需要服务器现场复核完整测试时，显式设置 `TOS_RUN_DEPLOY_TESTS=1`。
- 把生成的 `release/server/tos-server-update-*.tar.gz` 复制到 `~/TOS/.deploy_uploads/`。
- 解压更新包并调用包内 `deploy/apply-server-update.sh`，完成备份、复制、Docker 重建、启动和本地验证。Docker 构建默认复用 layer cache；需要强制干净重建时，显式设置 `TOS_DOCKER_NO_CACHE=1`。

常用环境变量：

```bash
export TOS_PORTAL_PUBLIC_URL=https://tos.example.internal/tos/
export TOS_IDENTITY_PUBLIC_BASE_URL=https://tos.example.internal/tos/identity-api
export TOS_CLOUDREVE_PUBLIC_BASE_URL=https://cloud.tos.example.internal/tos/cloudreve/
TOS_SKIP_INSTALL=1 bash ~/TOS-source/scripts/server/deploy-gitea-main.sh
TOS_RUN_DEPLOY_TESTS=1 bash ~/TOS-source/scripts/server/deploy-gitea-main.sh
TOS_DOCKER_NO_CACHE=1 bash ~/TOS-source/scripts/server/deploy-gitea-main.sh
TOS_GITEA_REMOTE_URL=ssh://git@gitea-tos/luenthai-ai/TOS.git bash ~/TOS-source/scripts/server/deploy-gitea-main.sh
TOS_SOURCE_DIR=/home/obito_li/TOS-source TOS_DEPLOY_ROOT=/home/obito_li/TOS bash ~/TOS-source/scripts/server/deploy-gitea-main.sh
```

## TOS Agent 私有模型配置

TOS Agent 的服务器配置只保存在 `/home/obito_li/TOS/.env` 和服务器专用 `docker-compose.tos.yml`，两者都由部署流程保留，不进入 Git 或发布包。默认代码仍关闭 Agent 并使用 Ollama Provider；服务器确认模型控制平面可用后，私有 `.env` 应配置以下键：

| 变量 | 服务器要求 |
| --- | --- |
| `TOS_AGENT_ENABLED` | 启用时为 `true`，紧急回退时改为 `false`。 |
| `TOS_AGENT_PROVIDER` | 显式使用 `openai-compatible`。 |
| `TOS_AGENT_BASE_URL` | 填写服务器可达的私有模型基址，不写入终端输出或部署记录。 |
| `TOS_AGENT_MODEL` | 使用 `qwen3.5:9b`。 |
| `TOS_AGENT_API_KEY` | 仅在模型服务要求认证时填写；不得输出、提交或复制到命令行参数。 |

使用 `sudoedit /home/obito_li/TOS/.env` 在服务器内填写值，并限制权限：

```bash
sudo chmod 600 /home/obito_li/TOS/.env
sudo stat -c '%a %n' /home/obito_li/TOS/.env
```

服务器专用 Compose 的 `tos-backend.environment` 只声明变量注入，不写真实值：

```yaml
services:
  tos-backend:
    environment:
      TOS_AGENT_ENABLED: ${TOS_AGENT_ENABLED:-false}
      TOS_AGENT_PROVIDER: ${TOS_AGENT_PROVIDER:-ollama}
      TOS_AGENT_BASE_URL: ${TOS_AGENT_BASE_URL:-http://127.0.0.1:11434}
      TOS_AGENT_MODEL: ${TOS_AGENT_MODEL:-qwen3.5:9b}
      TOS_AGENT_API_KEY: ${TOS_AGENT_API_KEY:-}
```

更新私有环境后只重建后端容器，不重启前端、认证服务或模型控制平面：

```bash
cd /home/obito_li/TOS
sudo docker compose -f docker-compose.tos.yml up -d --no-deps --force-recreate tos-backend
sudo docker compose -f docker-compose.tos.yml ps tos-backend
```

先用不含业务数据的接口确认 Agent 已启用，再在页面新建无附件测试会话并发送不含公司信息的简单能力询问，确认不再出现模型服务 `503`：

```bash
curl -fsS "http://127.0.0.1:18000/api/agent/threads?limit=1" > /dev/null
```

不要使用会打印容器完整环境变量的排障命令。应用日志只允许出现脱敏错误 code、异常类型和 HTTP 状态，不得出现模型基址、API Key、用户输入或文件内容。上线前必须确认用户输入、附件分析结果、工具观察和对话上下文发送到模型服务的数据边界符合公司内部要求。

需要立即回退时，只在私有 `.env` 中把 `TOS_AGENT_ENABLED` 改为 `false`，然后按上面的命令仅重建 `tos-backend`。回退不会停止共享模型服务，也不会删除已有 Agent 会话或附件；`/api/agent/*` 将固定返回功能未启用的 `503`。

## 同版本后端数据持久化迁移（生产维护窗口）

本节是待执行的生产 Runbook，不表示任何阶段已经获批或执行。它只适用于 `/home/obito_li/TOS` 和明确命名的 TOS Docker 对象；不得扫描、读取或修改同事目录，不发布新版本，不执行 `git pull`，也不执行标准包中的 `deploy/apply-server-update.sh`。北京测试服务器继续遵循下一节的 `/app/backend-data` 契约。

停止旧容器、重命名旧容器、开放流量、T+24h 后改为 Compose 纳管、删除任一容器，分别需要新的明确授权。每次授权只覆盖对应阶段；未获下一阶段授权时保持现场。任何记录都不得包含完整 Compose、环境值、secret、token、业务文件名、正文、路径列表或原始异常。禁止 `docker commit`，禁止 build、pull 或浮动 tag。

### 1. 验证标准包；只准备两个工具

先由变更负责人给出本次标准服务器归档、配套 `.sha256`、独立人工批准的归档 SHA-256、预期完整 Git commit 和迁移 ID。人工批准值是信任锚，不能从 sidecar 或服务器现算值派生。以下命令仅供获得“包校验与工具准备”授权后执行；它们不得应用整个包。

```bash
set -Eeuo pipefail
umask 077
export TOS_ROOT=/home/obito_li/TOS
export TOS_MIGRATION_ID='<approved-migration-id>'
export TOS_INCOMING_DIR="$TOS_ROOT/.deploy_uploads/incoming/$TOS_MIGRATION_ID"
export TOS_ARCHIVE="$TOS_INCOMING_DIR/<standard-server-archive>.tar.gz"
export TOS_EXPECTED_ARCHIVE_SHA='<independently-approved-archive-sha256>'
export TOS_EXPECTED_COMMIT='<approved-full-git-commit>'

[[ "$TOS_MIGRATION_ID" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$ ]]
test -d "$TOS_ROOT"
test ! -L "$TOS_ROOT"
test "$(realpath -e -- "$TOS_ROOT")" = /home/obito_li/TOS
test -d "$TOS_ROOT/.deploy_uploads"
test ! -L "$TOS_ROOT/.deploy_uploads"
test -d "$TOS_ROOT/.deploy_uploads/incoming"
test ! -L "$TOS_ROOT/.deploy_uploads/incoming"
test -d "$TOS_INCOMING_DIR"
test ! -L "$TOS_INCOMING_DIR"
test "$(realpath -e -- "$TOS_INCOMING_DIR")" = "$TOS_ROOT/.deploy_uploads/incoming/$TOS_MIGRATION_ID"
test -f "$TOS_ARCHIVE"
test ! -L "$TOS_ARCHIVE"
test -f "$TOS_ARCHIVE.sha256"
test ! -L "$TOS_ARCHIVE.sha256"
test "$(dirname "$(realpath -e "$TOS_ARCHIVE")")" = "$TOS_INCOMING_DIR"
test "$(dirname "$(realpath -e "$TOS_ARCHIVE.sha256")")" = "$TOS_INCOMING_DIR"
# BACKEND_ARCHIVE_TRUST_BEGIN
test ${#TOS_EXPECTED_ARCHIVE_SHA} -eq 64
case "$TOS_EXPECTED_ARCHIVE_SHA" in *[!0-9a-f]*) exit 2 ;; esac
test "$(wc -l < "$TOS_ARCHIVE.sha256")" -eq 1
read -r TOS_ARCHIVE_SHA TOS_SIDECAR_NAME TOS_SIDECAR_EXTRA < "$TOS_ARCHIVE.sha256"
test ${#TOS_ARCHIVE_SHA} -eq 64
case "$TOS_ARCHIVE_SHA" in *[!0-9a-f]*) exit 2 ;; esac
test "$TOS_SIDECAR_NAME" = "$(basename "$TOS_ARCHIVE")"
test -z "$TOS_SIDECAR_EXTRA"
test "$TOS_ARCHIVE_SHA" = "$TOS_EXPECTED_ARCHIVE_SHA"
TOS_ACTUAL_ARCHIVE_SHA="$(sha256sum "$TOS_ARCHIVE")"
test "${TOS_ACTUAL_ARCHIVE_SHA%% *}" = "$TOS_EXPECTED_ARCHIVE_SHA"
unset TOS_ARCHIVE_SHA TOS_SIDECAR_NAME TOS_SIDECAR_EXTRA TOS_ACTUAL_ARCHIVE_SHA
# BACKEND_ARCHIVE_TRUST_END

while IFS= read -r archive_entry; do
  case "$archive_entry" in
    /*|../*|*/../*|*/..) exit 2 ;;
    deploy/|deploy/apply-server-update.sh|deploy/manifest.json|deploy/migrate-backend-data.py|deploy/validate-backend-persistence.py|app-version.json|tms-backend|tms-backend/*|tms-frontend|tms-frontend/*) ;;
    *) exit 2 ;;
  esac
done < <(tar -tzf "$TOS_ARCHIVE")

python3 - "$TOS_ARCHIVE" "$TOS_EXPECTED_COMMIT" <<'PY'
import hashlib
import json
import re
import sys
import tarfile

wanted = {
    "deploy/manifest.json",
    "deploy/migrate-backend-data.py",
    "deploy/validate-backend-persistence.py",
}
tool_paths = wanted - {"deploy/manifest.json"}
with tarfile.open(sys.argv[1], "r:gz") as archive:
    members = archive.getmembers()
    for name in wanted:
        matches = [member for member in members if member.name == name]
        if len(matches) != 1 or not matches[0].isreg():
            raise SystemExit(2)
    manifest = json.load(archive.extractfile("deploy/manifest.json"))
    tools = manifest.get("migrationTools")
    if manifest.get("kind") != "tos-server-update" or manifest.get("gitCommit") != sys.argv[2]:
        raise SystemExit(2)
    if not isinstance(tools, list) or len(tools) != 2:
        raise SystemExit(2)
    if {item.get("path") for item in tools if isinstance(item, dict)} != tool_paths:
        raise SystemExit(2)
    for item in tools:
        if set(item) != {"path", "sha256"} or not re.fullmatch(r"[0-9a-f]{64}", item["sha256"]):
            raise SystemExit(2)
        payload = archive.extractfile(item["path"])
        if payload is None or hashlib.sha256(payload.read()).hexdigest() != item["sha256"]:
            raise SystemExit(2)
PY
```

归档条目白名单、sidecar 和 manifest 任一验证失败即停止，不解包、不覆盖旧工具、不打印 manifest。包验证成功后才能进入下一阶段。

### 2. 创建受限工具和状态目录

在单独授权下创建本次目录并仅解出两个工具。真实目录必须由当前运维账号持有且模式精确为 `0700`；工具和状态记录模式为 `0600`。校验完成后把归档及 sidecar 移入本次 applied 缓存；该缓存至少保留 90 天且至少保留最近 10 个，本任务不删除任何历史包。

```bash
set -Eeuo pipefail
umask 077
export TOS_ROOT=/home/obito_li/TOS
export TOS_MIGRATION_ID='<approved-migration-id>'
export TOS_INCOMING_DIR="$TOS_ROOT/.deploy_uploads/incoming/$TOS_MIGRATION_ID"
export TOS_ARCHIVE="$TOS_INCOMING_DIR/<standard-server-archive>.tar.gz"
export TOS_EXPECTED_ARCHIVE_SHA='<independently-approved-archive-sha256>'
export TOS_EXPECTED_COMMIT='<approved-full-git-commit>'
[[ "$TOS_MIGRATION_ID" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$ ]]
test -d "$TOS_ROOT"
test ! -L "$TOS_ROOT"
test "$(realpath -e -- "$TOS_ROOT")" = /home/obito_li/TOS
test -d "$TOS_ROOT/.deploy_uploads"
test ! -L "$TOS_ROOT/.deploy_uploads"
test -d "$TOS_ROOT/.deploy_uploads/incoming"
test ! -L "$TOS_ROOT/.deploy_uploads/incoming"
test -d "$TOS_INCOMING_DIR"
test ! -L "$TOS_INCOMING_DIR"
test "$(realpath -e -- "$TOS_INCOMING_DIR")" = "$TOS_ROOT/.deploy_uploads/incoming/$TOS_MIGRATION_ID"
test -f "$TOS_ARCHIVE"
test ! -L "$TOS_ARCHIVE"
test -f "$TOS_ARCHIVE.sha256"
test ! -L "$TOS_ARCHIVE.sha256"
test "$(dirname "$(realpath -e -- "$TOS_ARCHIVE")")" = "$TOS_INCOMING_DIR"
test "$(dirname "$(realpath -e -- "$TOS_ARCHIVE.sha256")")" = "$TOS_INCOMING_DIR"
test ${#TOS_EXPECTED_ARCHIVE_SHA} -eq 64
case "$TOS_EXPECTED_ARCHIVE_SHA" in *[!0-9a-f]*) exit 2 ;; esac
test "$(wc -l < "$TOS_ARCHIVE.sha256")" -eq 1
read -r TOS_ARCHIVE_SHA TOS_SIDECAR_NAME TOS_SIDECAR_EXTRA < "$TOS_ARCHIVE.sha256"
test ${#TOS_ARCHIVE_SHA} -eq 64
case "$TOS_ARCHIVE_SHA" in *[!0-9a-f]*) exit 2 ;; esac
test "$TOS_SIDECAR_NAME" = "$(basename "$TOS_ARCHIVE")"
test -z "$TOS_SIDECAR_EXTRA"
test "$TOS_ARCHIVE_SHA" = "$TOS_EXPECTED_ARCHIVE_SHA"
TOS_ACTUAL_ARCHIVE_SHA="$(sha256sum "$TOS_ARCHIVE")"
test "${TOS_ACTUAL_ARCHIVE_SHA%% *}" = "$TOS_EXPECTED_ARCHIVE_SHA"
python3 - "$TOS_ARCHIVE" "$TOS_EXPECTED_COMMIT" <<'PY'
import hashlib
import json
import re
import sys
import tarfile

wanted = {
    "deploy/migrate-backend-data.py",
    "deploy/validate-backend-persistence.py",
}
with tarfile.open(sys.argv[1], "r:gz") as archive:
    members = archive.getmembers()
    names = [member.name for member in members]
    for name in {*wanted, "deploy/manifest.json"}:
        matches = [member for member in members if member.name == name]
        if len(matches) != 1 or not matches[0].isreg():
            raise SystemExit(2)
    for name in names:
        allowed = (
            name in {"deploy", "deploy/", "deploy/apply-server-update.sh", "deploy/manifest.json", *wanted, "app-version.json", "tms-backend", "tms-frontend"}
            or name.startswith("tms-backend/")
            or name.startswith("tms-frontend/")
        )
        if not allowed or name.startswith("/") or ".." in name.split("/"):
            raise SystemExit(2)
    manifest = json.load(archive.extractfile("deploy/manifest.json"))
    tools = manifest.get("migrationTools")
    if manifest.get("kind") != "tos-server-update" or manifest.get("gitCommit") != sys.argv[2]:
        raise SystemExit(2)
    if not isinstance(tools, list) or len(tools) != 2 or {item.get("path") for item in tools if isinstance(item, dict)} != wanted:
        raise SystemExit(2)
    if any(not isinstance(item.get("sha256"), str) or not re.fullmatch(r"[0-9a-f]{64}", item["sha256"]) for item in tools):
        raise SystemExit(2)
    for item in tools:
        payload = archive.extractfile(item["path"])
        if payload is None or hashlib.sha256(payload.read()).hexdigest() != item["sha256"]:
            raise SystemExit(2)
PY
export TOS_TOOL_DIR="$TOS_ROOT/ops/migrations/$TOS_MIGRATION_ID"
export TOS_STATE_DIR="$TOS_ROOT/state/migrations/$TOS_MIGRATION_ID"
export TOS_APPLIED_DIR="$TOS_ROOT/cache/deploy/applied/$TOS_MIGRATION_ID"

for restricted_path in \
  "$TOS_ROOT/ops" "$TOS_ROOT/ops/migrations" "$TOS_TOOL_DIR" \
  "$TOS_ROOT/state" "$TOS_ROOT/state/migrations" "$TOS_STATE_DIR" \
  "$TOS_ROOT/cache" "$TOS_ROOT/cache/deploy" "$TOS_ROOT/cache/deploy/applied" "$TOS_APPLIED_DIR"; do
  if test -e "$restricted_path" || test -L "$restricted_path"; then
    test ! -L "$restricted_path"
    test -d "$restricted_path"
  fi
done

install -d -m 700 "$TOS_ROOT/ops" "$TOS_ROOT/ops/migrations" "$TOS_TOOL_DIR"
install -d -m 700 "$TOS_ROOT/state" "$TOS_ROOT/state/migrations" "$TOS_STATE_DIR"
install -d -m 700 "$TOS_ROOT/cache" "$TOS_ROOT/cache/deploy" "$TOS_ROOT/cache/deploy/applied" "$TOS_APPLIED_DIR"

for restricted_dir in \
  "$TOS_ROOT/ops" "$TOS_ROOT/ops/migrations" "$TOS_TOOL_DIR" \
  "$TOS_ROOT/state" "$TOS_ROOT/state/migrations" "$TOS_STATE_DIR" \
  "$TOS_ROOT/cache" "$TOS_ROOT/cache/deploy" "$TOS_ROOT/cache/deploy/applied" "$TOS_APPLIED_DIR"; do
  test ! -L "$restricted_dir"
  test -d "$restricted_dir"
  case "$(realpath -e -- "$restricted_dir")/" in
    "$TOS_ROOT"/*/) ;;
    *) exit 2 ;;
  esac
  test "$(stat -c '%u' "$restricted_dir")" -eq "$(id -u)"
  test "$(stat -c '%a' "$restricted_dir")" = 700
done

for restricted_dir in "$TOS_TOOL_DIR" "$TOS_STATE_DIR" "$TOS_APPLIED_DIR"; do
  test -z "$(find "$restricted_dir" -mindepth 1 -maxdepth 1 -print -quit)"
done

test "$(dirname "$(realpath -e -- "$TOS_ARCHIVE")")" = "$TOS_INCOMING_DIR"
test "$(dirname "$(realpath -e -- "$TOS_ARCHIVE.sha256")")" = "$TOS_INCOMING_DIR"
test ! -e "$TOS_TOOL_DIR/manifest.json"
test ! -L "$TOS_TOOL_DIR/manifest.json"
test ! -e "$TOS_TOOL_DIR/migrate-backend-data.py"
test ! -L "$TOS_TOOL_DIR/migrate-backend-data.py"
test ! -e "$TOS_TOOL_DIR/validate-backend-persistence.py"
test ! -L "$TOS_TOOL_DIR/validate-backend-persistence.py"

# BACKEND_TOOL_EXTRACTION_BEGIN
tar -xOf "$TOS_ARCHIVE" deploy/manifest.json > "$TOS_TOOL_DIR/manifest.json"
tar -xOf "$TOS_ARCHIVE" deploy/migrate-backend-data.py > "$TOS_TOOL_DIR/migrate-backend-data.py"
tar -xOf "$TOS_ARCHIVE" deploy/validate-backend-persistence.py > "$TOS_TOOL_DIR/validate-backend-persistence.py"
chmod 600 "$TOS_TOOL_DIR/manifest.json" "$TOS_TOOL_DIR/migrate-backend-data.py" "$TOS_TOOL_DIR/validate-backend-persistence.py"
# BACKEND_TOOL_EXTRACTION_END

python3 -c 'import hashlib, json, pathlib, sys
root=pathlib.Path(sys.argv[1]); m=json.load(open(root / "manifest.json", encoding="utf-8"))
for item in m["migrationTools"]:
    path=root/pathlib.PurePosixPath(item["path"]).name
    if hashlib.sha256(path.read_bytes()).hexdigest()!=item["sha256"]: raise SystemExit(2)' "$TOS_TOOL_DIR"

mv "$TOS_ARCHIVE" "$TOS_APPLIED_DIR/"
mv "$TOS_ARCHIVE.sha256" "$TOS_APPLIED_DIR/"
chmod 600 "$TOS_APPLIED_DIR"/*
test "$(stat -c '%a' "$TOS_APPLIED_DIR/$(basename "$TOS_ARCHIVE")")" = 600
test "$(stat -c '%a' "$TOS_APPLIED_DIR/$(basename "$TOS_ARCHIVE.sha256")")" = 600
```

下面的 phase writer 是本节唯一允许的阶段状态写入器。将 marker 内代码块原样保存为 `$TOS_STATE_DIR/phase-writer.py`，核对 owner 为当前运维账号、mode `0600` 且不是 symlink，再加载到受控 Python 会话；只能用现场重新读取的真实 Container ID、Image ID 和 UTC/RFC 3339 时间调用 `write_phase(Path(os.environ["TOS_STATE_DIR"]), payload)`。不得手写或宽松覆盖 `phase.json`，后续 T+24 纳管也只加载这个已核对文件。

BACKEND_PHASE_WRITER_BEGIN
```python
from __future__ import annotations

import json
import os
import re
import stat
import unicodedata
from collections.abc import Mapping
from pathlib import Path


_PHASE_KEYS = {
    "migration_id",
    "phase",
    "recorded_at",
    "container_id",
    "image_id",
    "result",
}
_PHASE_RESULTS = {
    "preflight": "succeeded",
    "source_stopped": "succeeded",
    "verifying": "in_progress",
    "publish_partial": "partial",
    "published": "succeeded",
    "source_renamed": "succeeded",
    "candidate_offline": "succeeded",
    "candidate_validated": "succeeded",
    "traffic_open": "succeeded",
    "compose_managed": "succeeded",
}
_PHASE_TRANSITIONS = {
    "preflight": frozenset({"source_stopped"}),
    "source_stopped": frozenset({"verifying"}),
    "verifying": frozenset({"published", "publish_partial"}),
    "published": frozenset({"source_renamed"}),
    "source_renamed": frozenset({"candidate_offline"}),
    "candidate_offline": frozenset({"candidate_validated"}),
    "candidate_validated": frozenset({"traffic_open"}),
    "traffic_open": frozenset({"compose_managed"}),
    "compose_managed": frozenset(),
    "publish_partial": frozenset(),
}
_VALUE_LIMITS = {
    "migration_id": 64,
    "phase": 64,
    "recorded_at": 128,
    "container_id": 256,
    "image_id": 256,
    "result": 32,
}
_MIGRATION_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}\Z")
_PHASE_FILE_LIMIT = 4096
_PHASE_ERROR = "Invalid phase record."


def _has_control(value: str) -> bool:
    return any(unicodedata.category(character).startswith("C") for character in value)


def _owner_is_current(metadata: os.stat_result) -> bool:
    get_effective_uid = getattr(os, "geteuid", None)
    return get_effective_uid is None or metadata.st_uid == get_effective_uid()


def _mode_is(metadata: os.stat_result, expected: int) -> bool:
    return os.name == "nt" or stat.S_IMODE(metadata.st_mode) == expected


def _validated_payload(payload: Mapping[str, str]) -> dict[str, str]:
    if not isinstance(payload, Mapping) or set(payload) != _PHASE_KEYS:
        raise ValueError(_PHASE_ERROR)
    record = dict(payload)
    if any(type(record[key]) is not str for key in _PHASE_KEYS):
        raise TypeError(_PHASE_ERROR)
    if any(
        not record[key]
        or len(record[key]) > _VALUE_LIMITS[key]
        or _has_control(record[key])
        for key in _PHASE_KEYS
    ):
        raise ValueError(_PHASE_ERROR)
    if not _MIGRATION_ID.fullmatch(record["migration_id"]):
        raise ValueError(_PHASE_ERROR)
    for identifier in (record["migration_id"], record["container_id"], record["image_id"]):
        if any(character.isspace() for character in identifier):
            raise ValueError(_PHASE_ERROR)
    if _PHASE_RESULTS.get(record["phase"]) != record["result"]:
        raise ValueError(_PHASE_ERROR)
    return record


def _trusted_state_directory(state_dir: Path) -> None:
    try:
        metadata = state_dir.lstat()
    except OSError as error:
        raise ValueError(_PHASE_ERROR) from error
    if (
        stat.S_ISLNK(metadata.st_mode)
        or not stat.S_ISDIR(metadata.st_mode)
        or not _owner_is_current(metadata)
        or not _mode_is(metadata, 0o700)
    ):
        raise ValueError(_PHASE_ERROR)


def _reject_duplicate_keys(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result: dict[str, object] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(_PHASE_ERROR)
        result[key] = value
    return result


def _trusted_existing_phase(phase_path: Path) -> dict[str, str] | None:
    try:
        metadata = phase_path.lstat()
    except FileNotFoundError:
        return None
    except OSError as error:
        raise ValueError(_PHASE_ERROR) from error
    if (
        stat.S_ISLNK(metadata.st_mode)
        or not stat.S_ISREG(metadata.st_mode)
        or not _owner_is_current(metadata)
        or not _mode_is(metadata, 0o600)
        or metadata.st_size > _PHASE_FILE_LIMIT
    ):
        raise ValueError(_PHASE_ERROR)
    try:
        flags = (
            os.O_RDONLY
            | getattr(os, "O_NOFOLLOW", 0)
            | getattr(os, "O_BINARY", 0)
        )
        descriptor = os.open(phase_path, flags)
        with os.fdopen(descriptor, "rb") as phase_file:
            opened_metadata = os.fstat(phase_file.fileno())
            if (
                stat.S_ISLNK(opened_metadata.st_mode)
                or not stat.S_ISREG(opened_metadata.st_mode)
                or not _owner_is_current(opened_metadata)
                or not _mode_is(opened_metadata, 0o600)
                or (metadata.st_dev, metadata.st_ino)
                != (opened_metadata.st_dev, opened_metadata.st_ino)
            ):
                raise ValueError(_PHASE_ERROR)
            raw_record = phase_file.read(_PHASE_FILE_LIMIT + 1)
        if len(raw_record) > _PHASE_FILE_LIMIT:
            raise ValueError(_PHASE_ERROR)
        parsed = json.loads(
            raw_record.decode("utf-8"), object_pairs_hook=_reject_duplicate_keys
        )
        if not isinstance(parsed, Mapping):
            raise ValueError(_PHASE_ERROR)
        return _validated_payload(parsed)
    except (OSError, UnicodeDecodeError, json.JSONDecodeError, TypeError, ValueError) as error:
        raise ValueError(_PHASE_ERROR) from error


def _fsync_state_directory(state_dir: Path) -> None:
    try:
        descriptor = os.open(
            state_dir, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0)
        )
    except OSError as error:
        if os.name == "nt":
            return
        raise ValueError(_PHASE_ERROR) from error
    try:
        os.fsync(descriptor)
    except OSError as error:
        raise ValueError(_PHASE_ERROR) from error
    finally:
        try:
            os.close(descriptor)
        except OSError as error:
            raise ValueError(_PHASE_ERROR) from error


def write_phase(state_dir: Path, payload: Mapping[str, str]) -> None:
    record = _validated_payload(payload)
    _trusted_state_directory(state_dir)
    phase_path = state_dir / "phase.json"
    temporary_path = state_dir / ".phase.json.tmp"
    existing_record = _trusted_existing_phase(phase_path)
    if existing_record is None:
        if record["phase"] != "preflight":
            raise ValueError(_PHASE_ERROR)
    else:
        for identity_key in ("migration_id", "container_id", "image_id"):
            if record[identity_key] != existing_record[identity_key]:
                raise ValueError(_PHASE_ERROR)
        if record["phase"] not in _PHASE_TRANSITIONS[existing_record["phase"]]:
            raise ValueError(_PHASE_ERROR)

    serialized = (
        json.dumps(record, ensure_ascii=True, sort_keys=True, separators=(",", ":")) + "\n"
    ).encode("utf-8")
    if len(serialized) > _PHASE_FILE_LIMIT:
        raise ValueError(_PHASE_ERROR)

    descriptor: int | None = None
    created = False
    try:
        flags = (
            os.O_WRONLY
            | os.O_CREAT
            | os.O_EXCL
            | getattr(os, "O_NOFOLLOW", 0)
            | getattr(os, "O_BINARY", 0)
        )
        descriptor = os.open(temporary_path, flags, 0o600)
        created = True
        if hasattr(os, "fchmod"):
            os.fchmod(descriptor, 0o600)
        offset = 0
        while offset < len(serialized):
            written = os.write(descriptor, serialized[offset:])
            if written <= 0:
                raise OSError("Phase record write failed.")
            offset += written
        os.fsync(descriptor)
        os.close(descriptor)
        descriptor = None

        metadata = temporary_path.lstat()
        if (
            stat.S_ISLNK(metadata.st_mode)
            or not stat.S_ISREG(metadata.st_mode)
            or not _owner_is_current(metadata)
            or not _mode_is(metadata, 0o600)
            or metadata.st_size != len(serialized)
        ):
            raise ValueError(_PHASE_ERROR)
        os.replace(temporary_path, phase_path)
        created = False
        _fsync_state_directory(state_dir)
    finally:
        if descriptor is not None:
            try:
                os.close(descriptor)
            except OSError:
                pass
        if created:
            try:
                temporary_path.unlink()
            except FileNotFoundError:
                pass
```
BACKEND_PHASE_WRITER_END

### 3. 在线只读 inventory、容量、SQLite 和运行基线

此阶段要求旧容器保持运行。先重新取得并核对真实 Container ID 与 Image ID，再运行 `inventory`。工具只输出 `container_running`、`free_bytes`、`targets_ready` 三键，并写受限 `capacity.json`；容量门槛是精确的 `2*S + max(1 GiB, 20%)`，inode 门槛是两份源文件数再加 20%。`copy` 和 `verify` 之后都必须复用这份可信快照并核对同一 Container ID。

```bash
set -Eeuo pipefail
umask 077
export TOS_ROOT=/home/obito_li/TOS
export TOS_MIGRATION_ID='<approved-migration-id>'
[[ "$TOS_MIGRATION_ID" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$ ]]
test -d "$TOS_ROOT"
test ! -L "$TOS_ROOT"
test "$(realpath -e -- "$TOS_ROOT")" = /home/obito_li/TOS
export TOS_TOOL_DIR="$TOS_ROOT/ops/migrations/$TOS_MIGRATION_ID"
export TOS_STATE_DIR="$TOS_ROOT/state/migrations/$TOS_MIGRATION_ID"
test ! -L "$TOS_TOOL_DIR"
test ! -L "$TOS_STATE_DIR"
test "$(stat -c '%a' "$TOS_TOOL_DIR")" = 700
test "$(stat -c '%a' "$TOS_STATE_DIR")" = 700
TOS_SOURCE_CONTAINER_ID="$(sudo docker inspect --format '{{.Id}}' tos-backend)"
TOS_SOURCE_IMAGE_ID="$(sudo docker inspect --format '{{.Image}}' tos-backend)"
export TOS_SOURCE_CONTAINER_ID TOS_SOURCE_IMAGE_ID
test -n "$TOS_SOURCE_CONTAINER_ID"
test -n "$TOS_SOURCE_IMAGE_ID"
test "$(sudo docker inspect --format '{{.Name}}' "$TOS_SOURCE_CONTAINER_ID")" = /tos-backend
test "$(sudo docker inspect --format '{{.State.Running}}' "$TOS_SOURCE_CONTAINER_ID")" = true

python3 "$TOS_TOOL_DIR/migrate-backend-data.py" inventory \
  --tos-root "$TOS_ROOT" --migration-id "$TOS_MIGRATION_ID" \
  > "$TOS_STATE_DIR/inventory.json"
chmod 600 "$TOS_STATE_DIR/inventory.json" "$TOS_STATE_DIR/capacity.json"
```

继续前确认 inventory 的三键精确为 `container_running=true`、`targets_ready=true` 和非负 `free_bytes`，并确认 capacity snapshot 的 owner/mode、Container ID、字节与 inode 门槛均可信。不要打印 snapshot。

SQLite 基线必须先 `lstat` 确认为普通非 symlink 文件，再以 URI 只读方式连接。下面只输出 `integrity_check` 和固定表的聚合计数；异常只输出固定错误消息。

```bash
set -Eeuo pipefail
umask 077
export TOS_ROOT=/home/obito_li/TOS
export TOS_MIGRATION_ID='<approved-migration-id>'
[[ "$TOS_MIGRATION_ID" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$ ]]
export TOS_STATE_DIR="$TOS_ROOT/state/migrations/$TOS_MIGRATION_ID"
test ! -L "$TOS_STATE_DIR"
test "$(stat -c '%a' "$TOS_STATE_DIR")" = 700
export TOS_SOURCE_CONTAINER_ID='<verified-source-container-id>'
test "$(sudo docker inspect --format '{{.Id}}' tos-backend)" = "$TOS_SOURCE_CONTAINER_ID"
test "$(sudo docker inspect --format '{{.State.Running}}' "$TOS_SOURCE_CONTAINER_ID")" = true
sudo docker exec -i "$TOS_SOURCE_CONTAINER_ID" python - <<'PY' > "$TOS_STATE_DIR/sqlite-before.json"
import json
import sqlite3
import stat
import sys
from pathlib import Path

try:
    database = Path('/app/data/tos-agent/agent.sqlite3')
    metadata = database.lstat()
    if stat.S_ISLNK(metadata.st_mode) or not stat.S_ISREG(metadata.st_mode):
        raise RuntimeError
    with sqlite3.connect(
        'file:/app/data/tos-agent/agent.sqlite3?mode=ro', uri=True
    ) as connection:
        connection.execute('PRAGMA query_only=ON')
        payload = {
            'integrity_check': connection.execute('PRAGMA integrity_check').fetchone()[0],
            'counts': {
                table: connection.execute(f'SELECT COUNT(*) FROM "{table}"').fetchone()[0]
                for table in ('agent_threads', 'stored_attachments', 'task_runs', 'artifacts')
            },
        }
    print(json.dumps(payload, sort_keys=True))
except Exception:
    print('Read-only SQLite baseline failed.', file=sys.stderr)
    raise SystemExit(2)
PY
chmod 600 "$TOS_STATE_DIR/sqlite-before.json"
```

再用下面的固定字段采集器原子写入 `$TOS_STATE_DIR/runtime-baseline.json`。它只接收 `docker inspect --format` 筛选出的 Container ID、Image ID、RestartPolicy、端口、网络名/别名、重启次数，`docker exec id -u/id -g` 的数字结果，以及根接口 JSON 的 `version` 字段；不会读取、打印或保存 `Env`。`restart_policy.restore_argument` 是后续唯一允许使用的恢复参数；只接受 `no`、`always`、`unless-stopped`、`on-failure` 或 `on-failure:N`，非法组合立即失败。

```bash
set -Eeuo pipefail
umask 077
export TOS_ROOT=/home/obito_li/TOS
export TOS_MIGRATION_ID='<approved-migration-id>'
export TOS_SOURCE_CONTAINER_ID='<verified-source-container-id>'
export TOS_SOURCE_IMAGE_ID='<verified-source-image-id>'
[[ "$TOS_MIGRATION_ID" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$ ]]
test -d "$TOS_ROOT"
test ! -L "$TOS_ROOT"
test "$(realpath -e -- "$TOS_ROOT")" = /home/obito_li/TOS
export TOS_STATE_DIR="$TOS_ROOT/state/migrations/$TOS_MIGRATION_ID"
test ! -L "$TOS_STATE_DIR"
test "$(stat -c '%a' "$TOS_STATE_DIR")" = 700
test "$(sudo docker inspect --format '{{.Id}}' tos-backend)" = "$TOS_SOURCE_CONTAINER_ID"
test "$(sudo docker inspect --format '{{.Image}}' "$TOS_SOURCE_CONTAINER_ID")" = "$TOS_SOURCE_IMAGE_ID"
test "$(sudo docker inspect --format '{{.State.Running}}' "$TOS_SOURCE_CONTAINER_ID")" = true

TOS_BASE_UID="$(sudo docker exec "$TOS_SOURCE_CONTAINER_ID" id -u)"
TOS_BASE_GID="$(sudo docker exec "$TOS_SOURCE_CONTAINER_ID" id -g)"
TOS_BASE_RESTART_NAME="$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$TOS_SOURCE_CONTAINER_ID")"
TOS_BASE_RESTART_MAX="$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.MaximumRetryCount}}' "$TOS_SOURCE_CONTAINER_ID")"
TOS_BASE_RESTART_COUNT="$(sudo docker inspect --format '{{.RestartCount}}' "$TOS_SOURCE_CONTAINER_ID")"
TOS_BASE_PORTS="$(sudo docker inspect --format '{{json .NetworkSettings.Ports}}' "$TOS_SOURCE_CONTAINER_ID")"
TOS_BASE_NETWORKS="$(sudo docker inspect --format '{{range $name, $network := .NetworkSettings.Networks}}{{printf "%s\\t" $name}}{{json $network.Aliases}}{{println}}{{end}}' "$TOS_SOURCE_CONTAINER_ID")"
TOS_BASE_VERSION="$(curl -fsS http://127.0.0.1:18000/ | python3 -c 'import json,sys
value=json.load(sys.stdin).get("version")
raise SystemExit(2) if not isinstance(value,str) or not value or len(value)>128 else print(value)')"
export TOS_BASE_UID TOS_BASE_GID TOS_BASE_RESTART_NAME TOS_BASE_RESTART_MAX
export TOS_BASE_RESTART_COUNT TOS_BASE_PORTS TOS_BASE_NETWORKS TOS_BASE_VERSION

python3 - "$TOS_STATE_DIR/runtime-baseline.json" <<'PY'
import json
import os
import re
import stat
import sys
import tempfile
from pathlib import Path

def decimal(name: str) -> int:
    value = os.environ[name]
    if not re.fullmatch(r"0|[1-9][0-9]*", value):
        raise SystemExit(2)
    return int(value)

name = os.environ["TOS_BASE_RESTART_NAME"]
maximum = decimal("TOS_BASE_RESTART_MAX")
if name in {"no", "always", "unless-stopped"}:
    if maximum != 0:
        raise SystemExit(2)
    restore = name
elif name == "on-failure":
    restore = name if maximum == 0 else f"{name}:{maximum}"
else:
    raise SystemExit(2)

networks = []
for line in os.environ["TOS_BASE_NETWORKS"].splitlines():
    network_name, separator, aliases_text = line.partition("\t")
    aliases = json.loads(aliases_text) if separator else None
    if aliases is None:
        aliases = []
    if not network_name or len(network_name) > 128 or not isinstance(aliases, list):
        raise SystemExit(2)
    if any(not isinstance(alias, str) or not alias or len(alias) > 128 for alias in aliases):
        raise SystemExit(2)
    networks.append({"name": network_name, "aliases": aliases})
if not networks:
    raise SystemExit(2)

payload = {
    "schema": "tos-backend-runtime-baseline-v1",
    "migration_id": os.environ["TOS_MIGRATION_ID"],
    "container_id": os.environ["TOS_SOURCE_CONTAINER_ID"],
    "image_id": os.environ["TOS_SOURCE_IMAGE_ID"],
    "uid": decimal("TOS_BASE_UID"),
    "gid": decimal("TOS_BASE_GID"),
    "restart_policy": {
        "name": name,
        "maximum_retry_count": maximum,
        "restore_argument": restore,
    },
    "product_version": os.environ["TOS_BASE_VERSION"],
    "ports": json.loads(os.environ["TOS_BASE_PORTS"]),
    "networks": networks,
    "restart_count": decimal("TOS_BASE_RESTART_COUNT"),
}
for key in ("migration_id", "container_id", "image_id", "product_version"):
    value = payload[key]
    if not isinstance(value, str) or not value or len(value) > 256 or any(c.isspace() for c in value):
        raise SystemExit(2)
target = Path(sys.argv[1])
if target.is_symlink() or (target.exists() and not target.is_file()):
    raise SystemExit(2)
encoded = (json.dumps(payload, sort_keys=True, separators=(",", ":")) + "\n").encode()
descriptor, temporary_name = tempfile.mkstemp(prefix=".runtime-baseline.", dir=target.parent)
try:
    os.fchmod(descriptor, 0o600)
    with os.fdopen(descriptor, "wb", closefd=True) as stream:
        stream.write(encoded)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temporary_name, target)
    directory = os.open(target.parent, os.O_RDONLY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)
finally:
    try:
        os.unlink(temporary_name)
    except FileNotFoundError:
        pass
metadata = target.lstat()
if not stat.S_ISREG(metadata.st_mode) or stat.S_IMODE(metadata.st_mode) != 0o600:
    raise SystemExit(2)
PY
```

完成且复核该文件精确符合上述 schema 后，用 phase writer 写 `preflight/succeeded`；不得把任何现有非 JSON 文件视为可信 phase。

### 4. 报告预检并申请停机授权

向授权人只报告：迁移 ID、旧 Container ID/Image ID 的受限标识、三键 inventory、容量/inode 是否达标、SQLite `ok` 与四个聚合计数是否已记录、运行基线是否完整，以及未执行的下一步。不要附 Compose、环境、业务路径清单或原始异常。

只有收到针对本次迁移 ID 和准确 Container ID 的明确“停止旧容器”授权，才能进入下一阶段。未授权时旧容器继续在线，且不得预先复制、重命名、启动 candidate 或打开流量。

### 5. 停止、copy/verify/merge 与补偿发布

获得停机授权后，先从受限运行基线读取并验证原 RestartPolicy，再核对准确容器名、Container ID、Image ID 和运行状态。所有检查通过后，先把旧容器设为 `restart=no` 并以 inspect 验证，之后才能停止；这样 Docker daemon 重启也不会把旧数据自动带回在线。不得使用 `|| true`。

```bash
set -Eeuo pipefail
umask 077
export TOS_ROOT=/home/obito_li/TOS
export TOS_MIGRATION_ID='<approved-migration-id>'
export TOS_SOURCE_CONTAINER_ID='<verified-source-container-id>'
export TOS_SOURCE_IMAGE_ID='<verified-source-image-id>'
[[ "$TOS_MIGRATION_ID" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$ ]]
export TOS_STATE_DIR="$TOS_ROOT/state/migrations/$TOS_MIGRATION_ID"
test ! -L "$TOS_STATE_DIR/runtime-baseline.json"
test "$(stat -c '%a' "$TOS_STATE_DIR/runtime-baseline.json")" = 600
TOS_SOURCE_RESTART_NAME="$(python3 -c 'import json,sys
p=json.load(open(sys.argv[1], encoding="utf-8")); print(p["restart_policy"]["name"])' "$TOS_STATE_DIR/runtime-baseline.json")"
TOS_SOURCE_RESTART_MAX="$(python3 -c 'import json,sys
p=json.load(open(sys.argv[1], encoding="utf-8")); print(p["restart_policy"]["maximum_retry_count"])' "$TOS_STATE_DIR/runtime-baseline.json")"
TOS_SOURCE_RESTART_ARG="$(python3 -c 'import json,sys
p=json.load(open(sys.argv[1], encoding="utf-8")); print(p["restart_policy"]["restore_argument"])' "$TOS_STATE_DIR/runtime-baseline.json")"
case "$TOS_SOURCE_RESTART_NAME:$TOS_SOURCE_RESTART_MAX:$TOS_SOURCE_RESTART_ARG" in
  no:0:no|always:0:always|unless-stopped:0:unless-stopped|on-failure:0:on-failure) ;;
  on-failure:*:on-failure:*)
    [[ "$TOS_SOURCE_RESTART_MAX" =~ ^[1-9][0-9]*$ ]]
    test "$TOS_SOURCE_RESTART_ARG" = "on-failure:$TOS_SOURCE_RESTART_MAX"
    ;;
  *) exit 2 ;;
esac
test "$(sudo docker inspect --format '{{.Id}}' tos-backend)" = "$TOS_SOURCE_CONTAINER_ID"
test "$(sudo docker inspect --format '{{.Name}}' "$TOS_SOURCE_CONTAINER_ID")" = /tos-backend
test "$(sudo docker inspect --format '{{.Image}}' "$TOS_SOURCE_CONTAINER_ID")" = "$TOS_SOURCE_IMAGE_ID"
test "$(sudo docker inspect --format '{{.State.Running}}' "$TOS_SOURCE_CONTAINER_ID")" = true
test "$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$TOS_SOURCE_CONTAINER_ID")" = "$TOS_SOURCE_RESTART_NAME"
test "$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.MaximumRetryCount}}' "$TOS_SOURCE_CONTAINER_ID")" = "$TOS_SOURCE_RESTART_MAX"

sudo docker update --restart=no "$TOS_SOURCE_CONTAINER_ID" > /dev/null
test "$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$TOS_SOURCE_CONTAINER_ID")" = no
test "$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.MaximumRetryCount}}' "$TOS_SOURCE_CONTAINER_ID")" = 0
sudo docker stop "$TOS_SOURCE_CONTAINER_ID" > /dev/null
test "$(sudo docker inspect --format '{{.Id}}' tos-backend)" = "$TOS_SOURCE_CONTAINER_ID"
test "$(sudo docker inspect --format '{{.State.Running}}' "$TOS_SOURCE_CONTAINER_ID")" = false
```

停止成功后立即用 phase writer 写 `source_stopped/succeeded`，再在同一停机授权内运行 copy/verify。Task 3 工具在成功路径依次写 `verifying/in_progress` 和 `published/succeeded`；失败可能留下 `verifying/in_progress` 并把内部 attempt 标为 `manual_recovery`，也可能写 `publish_partial/partial` 及精确拓扑。任一非零返回都立即停止，Runbook 不得修改 attempt/phase 来绕过；Runbook writer 只验证并继续成功路径，不跳过或覆盖工具记录。

```bash
set -Eeuo pipefail
umask 077
export TOS_ROOT=/home/obito_li/TOS
export TOS_MIGRATION_ID='<approved-migration-id>'
export TOS_SOURCE_CONTAINER_ID='<verified-source-container-id>'
export TOS_SOURCE_IMAGE_ID='<verified-source-image-id>'
export TOS_TOOL_DIR="$TOS_ROOT/ops/migrations/$TOS_MIGRATION_ID"
export TOS_STATE_DIR="$TOS_ROOT/state/migrations/$TOS_MIGRATION_ID"
[[ "$TOS_MIGRATION_ID" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$ ]]
test ! -L "$TOS_TOOL_DIR"
test "$(stat -c '%a' "$TOS_TOOL_DIR")" = 700
test "$(sudo docker inspect --format '{{.Id}}' tos-backend)" = "$TOS_SOURCE_CONTAINER_ID"
test "$(sudo docker inspect --format '{{.State.Running}}' "$TOS_SOURCE_CONTAINER_ID")" = false
test "$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$TOS_SOURCE_CONTAINER_ID")" = no
test "$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.MaximumRetryCount}}' "$TOS_SOURCE_CONTAINER_ID")" = 0
python3 "$TOS_TOOL_DIR/migrate-backend-data.py" copy \
  --tos-root "$TOS_ROOT" --migration-id "$TOS_MIGRATION_ID"
python3 "$TOS_TOOL_DIR/migrate-backend-data.py" verify \
  --tos-root "$TOS_ROOT" --migration-id "$TOS_MIGRATION_ID"

# BACKEND_PUBLISH_VALIDATION_BEGIN
python3 - "$TOS_ROOT" "$TOS_STATE_DIR" "$TOS_MIGRATION_ID" "$TOS_SOURCE_CONTAINER_ID" "$TOS_SOURCE_IMAGE_ID" <<'PY'
import hashlib
import json
import os
import re
import stat
import sys
from pathlib import Path

FAILURE = "Published migration validation failed."

def reject_duplicates(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError
        result[key] = value
    return result

def private_json(path, keys, limit):
    metadata = path.lstat()
    if (stat.S_ISLNK(metadata.st_mode) or not stat.S_ISREG(metadata.st_mode)
            or metadata.st_uid != os.geteuid()
            or stat.S_IMODE(metadata.st_mode) != 0o600 or metadata.st_size > limit):
        raise ValueError
    descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    with os.fdopen(descriptor, "rb") as source:
        opened = os.fstat(source.fileno())
        if ((metadata.st_dev, metadata.st_ino) != (opened.st_dev, opened.st_ino)
                or not stat.S_ISREG(opened.st_mode)
                or opened.st_uid != os.geteuid()
                or stat.S_IMODE(opened.st_mode) != 0o600):
            raise ValueError
        raw = source.read(limit + 1)
    if len(raw) > limit:
        raise ValueError
    payload = json.loads(raw.decode("utf-8"), object_pairs_hook=reject_duplicates)
    if not isinstance(payload, dict) or set(payload) != keys:
        raise ValueError
    return payload

def tree_digest(root, owner_uid, owner_gid):
    metadata = root.lstat()
    if (stat.S_ISLNK(metadata.st_mode) or not stat.S_ISDIR(metadata.st_mode)
            or (metadata.st_uid, metadata.st_gid) != (owner_uid, owner_gid)):
        raise ValueError
    digest = hashlib.sha256()
    file_count = 0
    total_bytes = 0
    for entry in sorted(root.rglob("*"), key=lambda item: item.relative_to(root).as_posix()):
        metadata = entry.lstat()
        if stat.S_ISLNK(metadata.st_mode) or (metadata.st_uid, metadata.st_gid) != (owner_uid, owner_gid):
            raise ValueError
        relative = entry.relative_to(root).as_posix()
        if stat.S_ISDIR(metadata.st_mode):
            digest.update(f"directory\0{relative}\n".encode())
            continue
        if not stat.S_ISREG(metadata.st_mode):
            raise ValueError
        content_digest = hashlib.sha256()
        with entry.open("rb") as source:
            for chunk in iter(lambda: source.read(1024 * 1024), b""):
                content_digest.update(chunk)
        digest.update(f"file\0{relative}\0{metadata.st_size}\0{content_digest.hexdigest()}\n".encode())
        file_count += 1
        total_bytes += metadata.st_size
    return {"file_count": file_count, "total_bytes": total_bytes, "sha256": digest.hexdigest()}

try:
    root = Path(sys.argv[1])
    state = Path(sys.argv[2])
    migration_id, container_id, image_id = sys.argv[3:6]
    manifest = private_json(
        state / "publish-manifest.json",
        {"migration_id", "attempt_id", "container_id", "image_id", "owner_uid", "owner_gid", "backend", "uploads"},
        16384,
    )
    attempt = private_json(
        state / "attempt.json",
        {"migration_id", "attempt_id", "container_id", "capacity_sha256", "phase", "staging", "verification", "merged", "topology"},
        16384,
    )
    phase = private_json(
        state / "phase.json",
        {"migration_id", "phase", "recorded_at", "container_id", "image_id", "result"},
        4096,
    )
    baseline = private_json(
        state / "runtime-baseline.json",
        {"schema", "migration_id", "container_id", "image_id", "uid", "gid", "restart_policy", "product_version", "ports", "networks", "restart_count"},
        65536,
    )
    digest_keys = {"file_count", "total_bytes", "sha256"}
    if any(not isinstance(manifest[name], dict) or set(manifest[name]) != digest_keys for name in ("backend", "uploads")):
        raise ValueError
    if any(type(manifest[name][key]) is not int or manifest[name][key] < 0 for name in ("backend", "uploads") for key in ("file_count", "total_bytes")):
        raise ValueError
    if any(not isinstance(manifest[name]["sha256"], str) or not re.fullmatch(r"[a-f0-9]{64}", manifest[name]["sha256"]) for name in ("backend", "uploads")):
        raise ValueError
    for field in ("staging", "verification", "merged"):
        pair = attempt[field]
        if not isinstance(pair, dict) or set(pair) != {"backend", "uploads"}:
            raise ValueError
        for name in ("backend", "uploads"):
            if not isinstance(pair[name], dict) or set(pair[name]) != digest_keys:
                raise ValueError
            if any(type(pair[name][key]) is not int or pair[name][key] < 0 for key in ("file_count", "total_bytes")):
                raise ValueError
            if not isinstance(pair[name]["sha256"], str) or not re.fullmatch(r"[a-f0-9]{64}", pair[name]["sha256"]):
                raise ValueError
    if (manifest["migration_id"], manifest["container_id"], manifest["image_id"]) != (migration_id, container_id, image_id):
        raise ValueError
    if (manifest["owner_uid"], manifest["owner_gid"]) != (baseline["uid"], baseline["gid"]):
        raise ValueError
    if (attempt["migration_id"], attempt["attempt_id"], attempt["container_id"], attempt["phase"], attempt["topology"]) != (migration_id, manifest["attempt_id"], container_id, "published", "published"):
        raise ValueError
    final_pair = {"backend": manifest["backend"], "uploads": manifest["uploads"]}
    if attempt["staging"] != final_pair or attempt["merged"] != final_pair:
        raise ValueError
    if (phase["migration_id"], phase["container_id"], phase["image_id"], phase["phase"], phase["result"]) != (migration_id, container_id, image_id, "published", "succeeded"):
        raise ValueError
    if tree_digest(root / "data" / "backend", manifest["owner_uid"], manifest["owner_gid"]) != manifest["backend"]:
        raise ValueError
    if tree_digest(root / "data" / "uploads", manifest["owner_uid"], manifest["owner_gid"]) != manifest["uploads"]:
        raise ValueError
    verification_pair = {
        name: tree_digest(
            state / "verification" / name,
            manifest["owner_uid"],
            manifest["owner_gid"],
        )
        for name in ("backend", "uploads")
    }
    if verification_pair != attempt["verification"]:
        raise ValueError
    for moved in (state / "staging" / "backend", state / "staging" / "uploads"):
        if moved.exists() or moved.is_symlink():
            raise ValueError
except Exception:
    print(FAILURE, file=sys.stderr)
    raise SystemExit(2)
print("PUBLISHED_MIGRATION_OK")
PY
# BACKEND_PUBLISH_VALIDATION_END
```

`copy` 写 staging；`verify` 在旧容器仍停止且 Container ID 相同时生成独立 verification，比较两棵原始树，只在 staging 中合并 uploads，并由迁移工具完成数字 UID/GID 所有权设置、两个固定写探针、`publish-manifest.json` 的 durable 写入、两次受控 rename 及 attempt/phase 提交。Runbook 只执行上面的只读复验，不得在 `published` 前后手工 `chown`、补探针、补 manifest 或改 `attempt.json`。两次 rename 不是原子发布；第二次失败会补偿第一次。`phase.json=publish_partial/partial`、内部 attempt 的 `manual_recovery`、任何不一致状态或工具非零返回都禁止启动任何容器；保留 final/staging/verification、manifest（若已 durable）和旧容器并转人工恢复。只有 manifest、`attempt.json=published/published`、`phase.json=published/succeeded`、final 摘要/所有权、verification 和已移走的 staging 源目录全部通过，才允许申请下一项授权。

旧容器重命名需要新的明确授权。获批后重新核对原名、ID 和 stopped 状态，再执行并写 `source_renamed/succeeded`：

```bash
set -Eeuo pipefail
export TOS_ROOT=/home/obito_li/TOS
export TOS_MIGRATION_ID='<approved-migration-id>'
export TOS_SOURCE_CONTAINER_ID='<verified-source-container-id>'
export TOS_SOURCE_IMAGE_ID='<verified-source-image-id>'
[[ "$TOS_MIGRATION_ID" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$ ]]
test "$(sudo docker inspect --format '{{.Id}}' tos-backend)" = "$TOS_SOURCE_CONTAINER_ID"
test "$(sudo docker inspect --format '{{.Image}}' tos-backend)" = "$TOS_SOURCE_IMAGE_ID"
test "$(sudo docker inspect --format '{{.State.Running}}' tos-backend)" = false
test "$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' tos-backend)" = no
test "$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.MaximumRetryCount}}' tos-backend)" = 0
if sudo docker inspect "tos-backend.predata.$TOS_MIGRATION_ID" > /dev/null 2>&1; then exit 2; fi
sudo docker rename tos-backend "tos-backend.predata.$TOS_MIGRATION_ID"
test "$(sudo docker inspect --format '{{.Id}}' "tos-backend.predata.$TOS_MIGRATION_ID")" = "$TOS_SOURCE_CONTAINER_ID"
test "$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$TOS_SOURCE_CONTAINER_ID")" = no
```

### 6. 启动无流量的离线 candidate

在受限目录创建 mode `0600` 的 candidate override。它只能固定原 Image ID、`TMS_BACKEND_DATA_DIR=/app/data` 和三个 bind mount；基础私有 Compose 只从 `$TOS_ROOT/docker-compose.tos.yml` 读取，不复制到仓库或终端。

```bash
set -Eeuo pipefail
umask 077
export TOS_ROOT=/home/obito_li/TOS
export TOS_MIGRATION_ID='<approved-migration-id>'
export TOS_SOURCE_CONTAINER_ID='<verified-source-container-id>'
export TOS_SOURCE_IMAGE_ID='<verified-source-image-id>'
[[ "$TOS_MIGRATION_ID" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$ ]]
test -d "$TOS_ROOT"
test ! -L "$TOS_ROOT"
test "$(realpath -e -- "$TOS_ROOT")" = /home/obito_li/TOS
export TOS_TOOL_DIR="$TOS_ROOT/ops/migrations/$TOS_MIGRATION_ID"
export TOS_STATE_DIR="$TOS_ROOT/state/migrations/$TOS_MIGRATION_ID"
export TOS_CANDIDATE_OVERRIDE="$TOS_STATE_DIR/candidate.override.yml"
export TOS_OFFLINE_NAME="tos-backend.candidate.$TOS_MIGRATION_ID"
test ! -L "$TOS_TOOL_DIR"
test ! -L "$TOS_STATE_DIR"
test "$(stat -c '%a' "$TOS_TOOL_DIR")" = 700
test "$(stat -c '%a' "$TOS_STATE_DIR")" = 700
test ! -e "$TOS_CANDIDATE_OVERRIDE"
test ! -L "$TOS_CANDIDATE_OVERRIDE"
if sudo docker inspect "$TOS_OFFLINE_NAME" > /dev/null 2>&1; then exit 2; fi
TOS_OVERRIDE_TMP="$(mktemp "$TOS_STATE_DIR/.candidate.override.XXXXXX")"
trap 'rm -f -- "$TOS_OVERRIDE_TMP"' EXIT
chmod 600 "$TOS_OVERRIDE_TMP"
cat > "$TOS_OVERRIDE_TMP" <<EOF
services:
  tos-backend:
    image: "$TOS_SOURCE_IMAGE_ID"
    environment:
      TMS_BACKEND_DATA_DIR: /app/data
    volumes:
      - "$TOS_ROOT/data/backend:/app/data"
      - "$TOS_ROOT/data/uploads:/app/data/uploads"
      - "$TOS_ROOT/data/uploads:/app/uploads"
EOF
test "$(stat -c '%a' "$TOS_OVERRIDE_TMP")" = 600
mv "$TOS_OVERRIDE_TMP" "$TOS_CANDIDATE_OVERRIDE"
trap - EXIT
test ! -L "$TOS_CANDIDATE_OVERRIDE"
test "$(stat -c '%a' "$TOS_CANDIDATE_OVERRIDE")" = 600

sudo docker compose -f "$TOS_ROOT/docker-compose.tos.yml" -f "$TOS_CANDIDATE_OVERRIDE" config --format json \
  | python3 "$TOS_TOOL_DIR/validate-backend-persistence.py" \
      --input-kind compose \
      --approved-host-root "$TOS_ROOT" \
      --expected-host-dir "$TOS_ROOT/data/backend" \
      --expected-container-dir /app/data \
      --expected-shared-uploads-host-dir "$TOS_ROOT/data/uploads"

# BACKEND_OFFLINE_LAUNCH_BEGIN
sudo docker compose -f "$TOS_ROOT/docker-compose.tos.yml" -f "$TOS_CANDIDATE_OVERRIDE" run -d \
  --name "$TOS_OFFLINE_NAME" \
  --pull never --no-deps tos-backend
# BACKEND_OFFLINE_LAUNCH_END
TOS_OFFLINE_ID="$(sudo docker inspect --format '{{.Id}}' "$TOS_OFFLINE_NAME")"
sudo docker update --restart=no "$TOS_OFFLINE_ID" > /dev/null
test "$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$TOS_OFFLINE_ID")" = no
test "$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.MaximumRetryCount}}' "$TOS_OFFLINE_ID")" = 0
```

启动命令成功返回后立即用 phase writer 写 `candidate_offline/succeeded`。之后在新的严格 shell 中验证准确对象；inspect 原始 JSON 只经 stdin 交给 validator 或固定字段检查器，不落盘、不回显：

```bash
set -Eeuo pipefail
export TOS_ROOT=/home/obito_li/TOS
export TOS_MIGRATION_ID='<approved-migration-id>'
export TOS_SOURCE_IMAGE_ID='<verified-source-image-id>'
[[ "$TOS_MIGRATION_ID" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$ ]]
export TOS_TOOL_DIR="$TOS_ROOT/ops/migrations/$TOS_MIGRATION_ID"
export TOS_STATE_DIR="$TOS_ROOT/state/migrations/$TOS_MIGRATION_ID"
export TOS_OFFLINE_NAME="tos-backend.candidate.$TOS_MIGRATION_ID"
TOS_OFFLINE_ID="$(sudo docker inspect --format '{{.Id}}' "$TOS_OFFLINE_NAME")"
test "$(sudo docker inspect --format '{{.Name}}' "$TOS_OFFLINE_ID")" = "/$TOS_OFFLINE_NAME"
test "$(sudo docker inspect --format '{{.Image}}' "$TOS_OFFLINE_ID")" = "$TOS_SOURCE_IMAGE_ID"
test "$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$TOS_OFFLINE_ID")" = no
test "$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.MaximumRetryCount}}' "$TOS_OFFLINE_ID")" = 0
test -z "$(sudo docker port "$TOS_OFFLINE_ID")"
sudo docker inspect "$TOS_OFFLINE_ID" \
  | python3 "$TOS_TOOL_DIR/validate-backend-persistence.py" \
      --input-kind inspect \
      --approved-host-root "$TOS_ROOT" \
      --expected-host-dir "$TOS_ROOT/data/backend" \
      --expected-container-dir /app/data \
      --expected-shared-uploads-host-dir "$TOS_ROOT/data/uploads" \
      --expected-image-id "$TOS_SOURCE_IMAGE_ID"
sudo docker inspect "$TOS_OFFLINE_ID" | python3 -c 'import json,sys
c=json.load(sys.stdin)[0]
ports=c["NetworkSettings"]["Ports"] or {}
aliases=[a for n in c["NetworkSettings"]["Networks"].values() for a in (n.get("Aliases") or [])]
raise SystemExit(0 if not any(ports.values()) and "tos-backend" not in aliases else 2)'

TOS_OFFLINE_UID="$(sudo docker exec "$TOS_OFFLINE_ID" id -u)"
TOS_OFFLINE_GID="$(sudo docker exec "$TOS_OFFLINE_ID" id -g)"
TOS_OFFLINE_ROOT="$(sudo docker exec "$TOS_OFFLINE_ID" python - <<'PY'
import json
import urllib.request

with urllib.request.urlopen("http://127.0.0.1:8000/", timeout=10) as response:
    payload = json.load(response)
version = payload.get("version")
if not isinstance(version, str) or not version or len(version) > 128:
    raise SystemExit(2)
print(json.dumps({"health_ok": True, "version": version}, separators=(",", ":")))
PY
)"
TOS_OFFLINE_SQLITE="$(sudo docker exec -i "$TOS_OFFLINE_ID" python - <<'PY'
import json
import sqlite3
import stat
from pathlib import Path

database = Path("/app/data/tos-agent/agent.sqlite3")
metadata = database.lstat()
if stat.S_ISLNK(metadata.st_mode) or not stat.S_ISREG(metadata.st_mode):
    raise SystemExit(2)
with sqlite3.connect("file:/app/data/tos-agent/agent.sqlite3?mode=ro", uri=True) as connection:
    connection.execute("PRAGMA query_only=ON")
    payload = {
        "integrity_check": connection.execute("PRAGMA integrity_check").fetchone()[0],
        "counts": {
            table: connection.execute(f'SELECT COUNT(*) FROM "{table}"').fetchone()[0]
            for table in ("agent_threads", "stored_attachments", "task_runs", "artifacts")
        },
    }
print(json.dumps(payload, sort_keys=True, separators=(",", ":")))
PY
)"
export TOS_OFFLINE_UID TOS_OFFLINE_GID TOS_OFFLINE_ROOT TOS_OFFLINE_SQLITE
python3 - "$TOS_STATE_DIR/runtime-baseline.json" "$TOS_STATE_DIR/sqlite-before.json" <<'PY'
import json
import os
import stat
import sys
from pathlib import Path

def reject_duplicates(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError
        result[key] = value
    return result

def load_private(path_text):
    path = Path(path_text)
    metadata = path.lstat()
    if not stat.S_ISREG(metadata.st_mode) or stat.S_ISLNK(metadata.st_mode):
        raise SystemExit(2)
    if metadata.st_uid != os.geteuid() or stat.S_IMODE(metadata.st_mode) != 0o600:
        raise SystemExit(2)
    with path.open("r", encoding="utf-8") as stream:
        return json.load(stream, object_pairs_hook=reject_duplicates)

baseline = load_private(sys.argv[1])
sqlite_before = load_private(sys.argv[2])
sqlite_now = json.loads(os.environ["TOS_OFFLINE_SQLITE"], object_pairs_hook=reject_duplicates)
root_now = json.loads(os.environ["TOS_OFFLINE_ROOT"], object_pairs_hook=reject_duplicates)
tables = {"agent_threads", "stored_attachments", "task_runs", "artifacts"}
ok = (
    baseline.get("schema") == "tos-backend-runtime-baseline-v1"
    and set(sqlite_before) == {"integrity_check", "counts"}
    and set(sqlite_now) == {"integrity_check", "counts"}
    and sqlite_before["integrity_check"] == "ok"
    and sqlite_now["integrity_check"] == "ok"
    and set(sqlite_before["counts"]) == tables
    and sqlite_now["counts"] == sqlite_before["counts"]
    and int(os.environ["TOS_OFFLINE_UID"]) == baseline.get("uid")
    and int(os.environ["TOS_OFFLINE_GID"]) == baseline.get("gid")
    and root_now == {"health_ok": True, "version": baseline.get("product_version")}
)
raise SystemExit(0 if ok else 2)
PY
```

离线命令不得增加 `--service-ports` 或 `--use-aliases`。不得 build、pull 或把 Image ID 换成 tag。上述门禁会把实际 Image ID、三个 mounts、`restart=no`、无端口/服务别名、只读 SQLite 完整性与四个精确基线计数、UID/GID、产品版本和容器内部健康全部与受限 baseline 比较；全部成功后才能写 `candidate_validated/succeeded`。离线 candidate 失败时停止并保留该容器，不删除现场。

### 7. 在单独授权下开放在线隔离 candidate

先停止离线 candidate并确认其状态；不得删除。只有收到“开放流量”明确授权后，才能用另一个准确名称启动在线隔离 candidate。开放任何端口前，必须把合并后 Compose service 的 `restart` 规范化为 Docker 的 `Name + MaximumRetryCount`，并与受限 baseline 精确相等。启动命令必须同时包含 service ports 与 aliases；`compose run` 一旦成功，不能先运行 inspect、RestartPolicy update、健康检查或业务冒烟，必须把 `traffic_open/succeeded` 作为紧接着的 durable phase 提交。提交完成后才恢复并验证在线 candidate 的准确 RestartPolicy。

```bash
set -Eeuo pipefail
export TOS_ROOT=/home/obito_li/TOS
export TOS_MIGRATION_ID='<approved-migration-id>'
export TOS_SOURCE_CONTAINER_ID='<verified-source-container-id>'
export TOS_SOURCE_IMAGE_ID='<verified-source-image-id>'
[[ "$TOS_MIGRATION_ID" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$ ]]
export TOS_STATE_DIR="$TOS_ROOT/state/migrations/$TOS_MIGRATION_ID"
export TOS_CANDIDATE_OVERRIDE="$TOS_STATE_DIR/candidate.override.yml"
export TOS_TOOL_DIR="$TOS_ROOT/ops/migrations/$TOS_MIGRATION_ID"
export TOS_OFFLINE_NAME="tos-backend.candidate.$TOS_MIGRATION_ID"
export TOS_ONLINE_NAME=tos-backend
test -f "$TOS_CANDIDATE_OVERRIDE"
test ! -L "$TOS_CANDIDATE_OVERRIDE"
test "$(stat -c '%a' "$TOS_CANDIDATE_OVERRIDE")" = 600
sudo docker compose -f "$TOS_ROOT/docker-compose.tos.yml" -f "$TOS_CANDIDATE_OVERRIDE" config --format json \
  | python3 "$TOS_TOOL_DIR/validate-backend-persistence.py" \
      --input-kind compose \
      --approved-host-root "$TOS_ROOT" \
      --expected-host-dir "$TOS_ROOT/data/backend" \
      --expected-container-dir /app/data \
      --expected-shared-uploads-host-dir "$TOS_ROOT/data/uploads"
TOS_COMPOSE_IMAGE_REF="$(sudo docker compose -f "$TOS_ROOT/docker-compose.tos.yml" -f "$TOS_CANDIDATE_OVERRIDE" config --format json \
  | python3 -c 'import json,sys
config=json.load(sys.stdin)
value=config["services"]["tos-backend"]["image"]
raise SystemExit(2) if not isinstance(value,str) or not value else print(value)')"
test "$(sudo docker image inspect --format '{{.Id}}' "$TOS_COMPOSE_IMAGE_REF")" = "$TOS_SOURCE_IMAGE_ID"
TOS_SOURCE_RESTART_NAME="$(python3 -c 'import json,sys
p=json.load(open(sys.argv[1], encoding="utf-8")); print(p["restart_policy"]["name"])' "$TOS_STATE_DIR/runtime-baseline.json")"
TOS_SOURCE_RESTART_MAX="$(python3 -c 'import json,sys
p=json.load(open(sys.argv[1], encoding="utf-8")); print(p["restart_policy"]["maximum_retry_count"])' "$TOS_STATE_DIR/runtime-baseline.json")"
TOS_SOURCE_RESTART_ARG="$(python3 -c 'import json,sys
p=json.load(open(sys.argv[1], encoding="utf-8")); print(p["restart_policy"]["restore_argument"])' "$TOS_STATE_DIR/runtime-baseline.json")"
case "$TOS_SOURCE_RESTART_NAME:$TOS_SOURCE_RESTART_MAX:$TOS_SOURCE_RESTART_ARG" in
  no:0:no|always:0:always|unless-stopped:0:unless-stopped|on-failure:0:on-failure) ;;
  on-failure:*:on-failure:*)
    [[ "$TOS_SOURCE_RESTART_MAX" =~ ^[1-9][0-9]*$ ]]
    test "$TOS_SOURCE_RESTART_ARG" = "on-failure:$TOS_SOURCE_RESTART_MAX"
    ;;
  *) exit 2 ;;
esac
sudo docker compose -f "$TOS_ROOT/docker-compose.tos.yml" -f "$TOS_CANDIDATE_OVERRIDE" config --format json \
  | TOS_EXPECTED_RESTART_NAME="$TOS_SOURCE_RESTART_NAME" TOS_EXPECTED_RESTART_MAX="$TOS_SOURCE_RESTART_MAX" python3 -c 'import json,os,re,sys
value=json.load(sys.stdin)["services"]["tos-backend"].get("restart", "no")
if not isinstance(value,str): raise SystemExit(2)
if value in {"no","always","unless-stopped"}: actual=(value,0)
elif value == "on-failure": actual=(value,0)
elif re.fullmatch(r"on-failure:[1-9][0-9]*", value): actual=("on-failure",int(value.split(":",1)[1]))
else: raise SystemExit(2)
expected=(os.environ["TOS_EXPECTED_RESTART_NAME"],int(os.environ["TOS_EXPECTED_RESTART_MAX"]))
raise SystemExit(0 if actual == expected else 2)'
TOS_OFFLINE_ID="$(sudo docker inspect --format '{{.Id}}' "$TOS_OFFLINE_NAME")"
test "$(sudo docker inspect --format '{{.Name}}' "$TOS_OFFLINE_ID")" = "/$TOS_OFFLINE_NAME"
test "$(sudo docker inspect --format '{{.Image}}' "$TOS_OFFLINE_ID")" = "$TOS_SOURCE_IMAGE_ID"
test "$(sudo docker inspect --format '{{.State.Running}}' "$TOS_OFFLINE_ID")" = true
test "$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$TOS_OFFLINE_ID")" = no
if sudo docker inspect "$TOS_ONLINE_NAME" > /dev/null 2>&1; then exit 2; fi

sudo docker stop "$TOS_OFFLINE_ID" > /dev/null
test "$(sudo docker inspect --format '{{.State.Running}}' "$TOS_OFFLINE_ID")" = false

# BACKEND_ONLINE_LAUNCH_BEGIN
sudo docker compose -f "$TOS_ROOT/docker-compose.tos.yml" -f "$TOS_CANDIDATE_OVERRIDE" run -d \
  --name "$TOS_ONLINE_NAME" \
  --pull never --no-deps --service-ports --use-aliases tos-backend
# BACKEND_ONLINE_LAUNCH_END
```

上一个块成功返回后，不执行任何其他 shell 或 Docker 命令，立即在已加载 `BACKEND_PHASE_WRITER` 的同一受控 Python 会话执行下面的 durable 提交。字段只能使用本次已验证并仍在受控环境中的准确值；提交失败时不得进入 pretraffic 旧数据回滚，必须先按第 8 节检查准确 online candidate：

```python
from datetime import datetime, timezone

write_phase(
    Path(os.environ["TOS_STATE_DIR"]),
    {
        "migration_id": os.environ["TOS_MIGRATION_ID"],
        "phase": "traffic_open",
        "recorded_at": datetime.now(timezone.utc).isoformat(),
        "container_id": os.environ["TOS_SOURCE_CONTAINER_ID"],
        "image_id": os.environ["TOS_SOURCE_IMAGE_ID"],
        "result": "succeeded",
    },
)
```

`traffic_open` 提交成功后不得再覆盖该 phase；旧 predata 容器永久保持 `restart=no`。再从受限 baseline 读取原 RestartPolicy，准确恢复并核对在线 candidate，随后把 inspect stdout 直接管道给 validator，验证同一 Image ID、三个 mounts、端口与网络别名：

```bash
set -Eeuo pipefail
export TOS_ROOT=/home/obito_li/TOS
export TOS_MIGRATION_ID='<approved-migration-id>'
export TOS_SOURCE_CONTAINER_ID='<verified-source-container-id>'
export TOS_SOURCE_IMAGE_ID='<verified-source-image-id>'
[[ "$TOS_MIGRATION_ID" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$ ]]
export TOS_TOOL_DIR="$TOS_ROOT/ops/migrations/$TOS_MIGRATION_ID"
export TOS_STATE_DIR="$TOS_ROOT/state/migrations/$TOS_MIGRATION_ID"
export TOS_ONLINE_NAME=tos-backend
TOS_ONLINE_ID="$(sudo docker inspect --format '{{.Id}}' "$TOS_ONLINE_NAME")"
TOS_SOURCE_RESTART_NAME="$(python3 -c 'import json,sys
p=json.load(open(sys.argv[1], encoding="utf-8")); print(p["restart_policy"]["name"])' "$TOS_STATE_DIR/runtime-baseline.json")"
TOS_SOURCE_RESTART_MAX="$(python3 -c 'import json,sys
p=json.load(open(sys.argv[1], encoding="utf-8")); print(p["restart_policy"]["maximum_retry_count"])' "$TOS_STATE_DIR/runtime-baseline.json")"
TOS_SOURCE_RESTART_ARG="$(python3 -c 'import json,sys
p=json.load(open(sys.argv[1], encoding="utf-8")); print(p["restart_policy"]["restore_argument"])' "$TOS_STATE_DIR/runtime-baseline.json")"
case "$TOS_SOURCE_RESTART_NAME:$TOS_SOURCE_RESTART_MAX:$TOS_SOURCE_RESTART_ARG" in
  no:0:no|always:0:always|unless-stopped:0:unless-stopped|on-failure:0:on-failure) ;;
  on-failure:*:on-failure:*)
    [[ "$TOS_SOURCE_RESTART_MAX" =~ ^[1-9][0-9]*$ ]]
    test "$TOS_SOURCE_RESTART_ARG" = "on-failure:$TOS_SOURCE_RESTART_MAX"
    ;;
  *) exit 2 ;;
esac
test "$(sudo docker inspect --format '{{.Image}}' "$TOS_ONLINE_ID")" = "$TOS_SOURCE_IMAGE_ID"
test "$(sudo docker inspect --format '{{.State.Running}}' "$TOS_ONLINE_ID")" = true
test "$(sudo docker inspect --format '{{.Id}}' "tos-backend.predata.$TOS_MIGRATION_ID")" = "$TOS_SOURCE_CONTAINER_ID"
test "$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$TOS_SOURCE_CONTAINER_ID")" = no
sudo docker update --restart="$TOS_SOURCE_RESTART_ARG" "$TOS_ONLINE_ID" > /dev/null
test "$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$TOS_ONLINE_ID")" = "$TOS_SOURCE_RESTART_NAME"
test "$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.MaximumRetryCount}}' "$TOS_ONLINE_ID")" = "$TOS_SOURCE_RESTART_MAX"
sudo docker inspect "$TOS_ONLINE_ID" \
  | python3 "$TOS_TOOL_DIR/validate-backend-persistence.py" \
      --input-kind inspect \
      --approved-host-root "$TOS_ROOT" \
      --expected-host-dir "$TOS_ROOT/data/backend" \
      --expected-container-dir /app/data \
      --expected-shared-uploads-host-dir "$TOS_ROOT/data/uploads" \
      --expected-image-id "$TOS_SOURCE_IMAGE_ID"
sudo docker inspect "$TOS_ONLINE_ID" | python3 -c 'import json,sys
c=json.load(sys.stdin)[0]
ports=c["NetworkSettings"]["Ports"] or {}
aliases=[a for n in c["NetworkSettings"]["Networks"].values() for a in (n.get("Aliases") or [])]
raise SystemExit(0 if any(ports.values()) and "tos-backend" in aliases else 2)'

test "$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$TOS_ONLINE_ID")" = "$TOS_SOURCE_RESTART_NAME"
test "$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.MaximumRetryCount}}' "$TOS_ONLINE_ID")" = "$TOS_SOURCE_RESTART_MAX"
sudo docker inspect "$TOS_ONLINE_ID" \
  | python3 "$TOS_TOOL_DIR/validate-backend-persistence.py" \
      --input-kind inspect \
      --approved-host-root "$TOS_ROOT" \
      --expected-host-dir "$TOS_ROOT/data/backend" \
      --expected-container-dir /app/data \
      --expected-shared-uploads-host-dir "$TOS_ROOT/data/uploads" \
      --expected-image-id "$TOS_SOURCE_IMAGE_ID"
sudo docker inspect "$TOS_ONLINE_ID" | python3 -c 'import json,sys
c=json.load(sys.stdin)[0]
ports=c["NetworkSettings"]["Ports"] or {}
aliases=[a for n in c["NetworkSettings"]["Networks"].values() for a in (n.get("Aliases") or [])]
raise SystemExit(0 if any(ports.values()) and "tos-backend" in aliases else 2)'
```

然后完成只读 SQLite 与聚合计数、产品版本、健康、重启次数和受控业务冒烟；结果只追加到 `observations.ndjson`。任何失败都进入下一节，不能自动启动旧数据容器。

从在线 `run` 成功开始到 T+24h 正式纳管块获得独立授权之前，禁止针对本 Compose 项目执行普通 `docker compose up`、`down`、`restart` 或 `rm`，也禁止普通发布。期间只允许本节已经列出的只读 `config`、准确对象 `inspect/exec`、固定在线容器的策略恢复和观察命令；不得让 Compose 提前处理仍带旧 labels 的 predata 或 candidate。

### 8. 分阶段回滚和故障处理

任一回滚先重新读取并核对准确容器名称、Container ID、Image ID 和状态，不使用 `|| true`，不删除容器或迁移目录。

- `source_stopped` 前：旧容器仍在线，只停止后续操作。
- `source_stopped` 后、`traffic_open` 前：可信 phase 只允许 `source_stopped|verifying|published|source_renamed|candidate_offline|candidate_validated`。获恢复授权后，按 phase 推导旧容器仍名为 `tos-backend` 或已经是 predata；停止准确 offline candidate（如该 phase 应存在）、核对原 Container ID，再恢复准确名称与原策略并启动。保留 staging、verification 和 final 供取证。
- `publish_partial`：禁止启动，禁止自动补删或再 rename；保持两个最终目录的实际拓扑，转人工恢复。
- `traffic_open` 后：旧 predata 数据已经过期，禁止重新启动。故障恢复只能使用当前宿主机 `data/backend` 与 `data/uploads`、同一原 Image ID 和新的隔离容器；修复前继续保留旧容器与所有记录。

在 `traffic_open` 前若获批恢复旧容器，只允许下面的 fail-closed 形态：可信 phase 的 schema、身份与精确 allowlist，所有容器身份、停止状态、原策略字段与当前 `restart=no` 都先核对。即使 phase 尚停在 `candidate_validated`，准确 online candidate 只要已存在（运行或停止）也证明流量开放动作可能发生，必须固定拒绝旧数据恢复，改走当前宿主数据 + 同 Image ID 的 traffic-open 后恢复路线。online candidate 的 inspect 非零不能直接视为不存在；还必须以准确名称查询成功且结果为空，任何查询错误或不确定结果都 fail closed。若门禁确认不存在且旧容器已改名，才可在 stopped 状态恢复原名，然后准确恢复原 RestartPolicy 并验证，最后才启动。`preflight`、`traffic_open`、`publish_partial`、未知或损坏 phase 一律拒绝。

```bash
set -Eeuo pipefail
export TOS_ROOT=/home/obito_li/TOS
export TOS_MIGRATION_ID='<approved-migration-id>'
export TOS_SOURCE_CONTAINER_ID='<verified-source-container-id>'
export TOS_SOURCE_IMAGE_ID='<verified-source-image-id>'
[[ "$TOS_MIGRATION_ID" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$ ]]
export TOS_STATE_DIR="$TOS_ROOT/state/migrations/$TOS_MIGRATION_ID"
TOS_PHASE="$(python3 - "$TOS_STATE_DIR/phase.json" <<'PY'
import json
import os
import re
import stat
import sys

path = sys.argv[1]
metadata = os.lstat(path)
if (stat.S_ISLNK(metadata.st_mode) or not stat.S_ISREG(metadata.st_mode)
        or stat.S_IMODE(metadata.st_mode) != 0o600
        or metadata.st_uid != os.geteuid() or metadata.st_size > 4096):
    raise SystemExit(2)
def reject_duplicates(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError
        result[key] = value
    return result
flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
descriptor = os.open(path, flags)
with os.fdopen(descriptor, "rb") as source:
    opened = os.fstat(source.fileno())
    if ((metadata.st_dev, metadata.st_ino) != (opened.st_dev, opened.st_ino)
            or not stat.S_ISREG(opened.st_mode)
            or stat.S_IMODE(opened.st_mode) != 0o600
            or opened.st_uid != os.geteuid()):
        raise SystemExit(2)
    raw = source.read(4097)
if len(raw) > 4096:
    raise SystemExit(2)
record = json.loads(raw.decode("utf-8"), object_pairs_hook=reject_duplicates)
keys = {"migration_id", "phase", "recorded_at", "container_id", "image_id", "result"}
limits = {"migration_id":64, "phase":64, "recorded_at":128, "container_id":256, "image_id":256, "result":32}
results = {"preflight":"succeeded", "source_stopped":"succeeded", "verifying":"in_progress",
           "publish_partial":"partial", "published":"succeeded", "source_renamed":"succeeded",
           "candidate_offline":"succeeded", "candidate_validated":"succeeded", "traffic_open":"succeeded",
           "compose_managed":"succeeded"}
if not isinstance(record, dict) or set(record) != keys:
    raise SystemExit(2)
if any(type(record[key]) is not str or not record[key] or len(record[key]) > limits[key]
       or any(ord(character) < 32 for character in record[key]) for key in keys):
    raise SystemExit(2)
if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", record["migration_id"]):
    raise SystemExit(2)
if any(any(character.isspace() for character in record[key]) for key in ("migration_id", "container_id", "image_id")):
    raise SystemExit(2)
if results.get(record["phase"]) != record["result"]:
    raise SystemExit(2)
if (record["migration_id"] != os.environ["TOS_MIGRATION_ID"]
        or record["container_id"] != os.environ["TOS_SOURCE_CONTAINER_ID"]
        or record["image_id"] != os.environ["TOS_SOURCE_IMAGE_ID"]):
    raise SystemExit(2)
print(record["phase"])
PY
)"
case "$TOS_PHASE" in
  source_stopped|verifying|published)
    TOS_CURRENT_SOURCE_NAME=tos-backend
    TOS_EXPECT_OFFLINE=false
    ;;
  source_renamed)
    TOS_CURRENT_SOURCE_NAME="tos-backend.predata.$TOS_MIGRATION_ID"
    TOS_EXPECT_OFFLINE=false
    ;;
  candidate_offline|candidate_validated)
    TOS_CURRENT_SOURCE_NAME="tos-backend.predata.$TOS_MIGRATION_ID"
    TOS_EXPECT_OFFLINE=true
    ;;
  *) exit 2 ;;
esac
TOS_ONLINE_NAME=tos-backend
# BACKEND_PRETRAFFIC_ROLLBACK_GUARD_BEGIN
if test "$TOS_CURRENT_SOURCE_NAME" = tos-backend; then
  TOS_FIXED_NAME_SOURCE_STATUS=0
  TOS_FIXED_NAME_SOURCE="$(sudo docker inspect --type container \
    --format '{{.Id}} {{.State.Running}}' "$TOS_ONLINE_NAME")" \
    || TOS_FIXED_NAME_SOURCE_STATUS=$?
  if test "$TOS_FIXED_NAME_SOURCE_STATUS" -ne 0 \
      || test "$TOS_FIXED_NAME_SOURCE" != "$TOS_SOURCE_CONTAINER_ID false"; then
    printf '%s\n' 'Pretraffic rollback rejected.' >&2
    exit 2
  fi
else
  TOS_ONLINE_INSPECT_STATUS=0
  sudo docker inspect --type container --format '{{.Id}}' "$TOS_ONLINE_NAME" > /dev/null 2>&1 \
    || TOS_ONLINE_INSPECT_STATUS=$?
  if test "$TOS_ONLINE_INSPECT_STATUS" -eq 0; then
    printf '%s\n' 'Pretraffic rollback rejected.' >&2
    exit 2
  fi
  TOS_ONLINE_LIST_STATUS=0
  TOS_ONLINE_MATCHES="$(sudo docker container ls -a \
    --filter "name=^/${TOS_ONLINE_NAME}$" --format '{{.Names}}')" \
    || TOS_ONLINE_LIST_STATUS=$?
  if test "$TOS_ONLINE_LIST_STATUS" -ne 0; then
    printf '%s\n' 'Pretraffic rollback rejected.' >&2
    exit 2
  fi
  case "$TOS_ONLINE_MATCHES" in
    '') ;;
    *)
      printf '%s\n' 'Pretraffic rollback rejected.' >&2
      exit 2
      ;;
  esac
fi
# BACKEND_PRETRAFFIC_ROLLBACK_GUARD_END
TOS_SOURCE_RESTART_NAME="$(python3 -c 'import json,sys
p=json.load(open(sys.argv[1], encoding="utf-8")); print(p["restart_policy"]["name"])' "$TOS_STATE_DIR/runtime-baseline.json")"
TOS_SOURCE_RESTART_MAX="$(python3 -c 'import json,sys
p=json.load(open(sys.argv[1], encoding="utf-8")); print(p["restart_policy"]["maximum_retry_count"])' "$TOS_STATE_DIR/runtime-baseline.json")"
TOS_SOURCE_RESTART_ARG="$(python3 -c 'import json,sys
p=json.load(open(sys.argv[1], encoding="utf-8")); print(p["restart_policy"]["restore_argument"])' "$TOS_STATE_DIR/runtime-baseline.json")"
case "$TOS_SOURCE_RESTART_NAME:$TOS_SOURCE_RESTART_MAX:$TOS_SOURCE_RESTART_ARG" in
  no:0:no|always:0:always|unless-stopped:0:unless-stopped|on-failure:0:on-failure) ;;
  on-failure:*:on-failure:*)
    [[ "$TOS_SOURCE_RESTART_MAX" =~ ^[1-9][0-9]*$ ]]
    test "$TOS_SOURCE_RESTART_ARG" = "on-failure:$TOS_SOURCE_RESTART_MAX"
    ;;
  *) exit 2 ;;
esac
test "$(sudo docker inspect --format '{{.Id}}' "$TOS_CURRENT_SOURCE_NAME")" = "$TOS_SOURCE_CONTAINER_ID"
test "$(sudo docker inspect --format '{{.Image}}' "$TOS_CURRENT_SOURCE_NAME")" = "$TOS_SOURCE_IMAGE_ID"
test "$(sudo docker inspect --format '{{.State.Running}}' "$TOS_CURRENT_SOURCE_NAME")" = false
test "$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$TOS_CURRENT_SOURCE_NAME")" = no
test "$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.MaximumRetryCount}}' "$TOS_CURRENT_SOURCE_NAME")" = 0
TOS_OFFLINE_NAME="tos-backend.candidate.$TOS_MIGRATION_ID"
if test "$TOS_EXPECT_OFFLINE" = true; then
  TOS_OFFLINE_ID="$(sudo docker inspect --format '{{.Id}}' "$TOS_OFFLINE_NAME")"
  test "$(sudo docker inspect --format '{{.Name}}' "$TOS_OFFLINE_ID")" = "/$TOS_OFFLINE_NAME"
  test "$(sudo docker inspect --format '{{.Image}}' "$TOS_OFFLINE_ID")" = "$TOS_SOURCE_IMAGE_ID"
else
  if sudo docker inspect "$TOS_OFFLINE_NAME" > /dev/null 2>&1; then exit 2; fi
fi
if test "$TOS_CURRENT_SOURCE_NAME" != tos-backend; then
  if sudo docker inspect tos-backend > /dev/null 2>&1; then exit 2; fi
fi

if test "$TOS_EXPECT_OFFLINE" = true; then
  sudo docker update --restart=no "$TOS_OFFLINE_ID" > /dev/null
  test "$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$TOS_OFFLINE_ID")" = no
  test "$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.MaximumRetryCount}}' "$TOS_OFFLINE_ID")" = 0
  if test "$(sudo docker inspect --format '{{.State.Running}}' "$TOS_OFFLINE_ID")" = true; then
    sudo docker stop "$TOS_OFFLINE_ID" > /dev/null
  fi
  test "$(sudo docker inspect --format '{{.State.Running}}' "$TOS_OFFLINE_ID")" = false
fi
if test "$TOS_CURRENT_SOURCE_NAME" != tos-backend; then
  sudo docker rename "$TOS_CURRENT_SOURCE_NAME" tos-backend
  test "$(sudo docker inspect --format '{{.Id}}' tos-backend)" = "$TOS_SOURCE_CONTAINER_ID"
fi
sudo docker update --restart="$TOS_SOURCE_RESTART_ARG" "$TOS_SOURCE_CONTAINER_ID" > /dev/null
test "$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$TOS_SOURCE_CONTAINER_ID")" = "$TOS_SOURCE_RESTART_NAME"
test "$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.MaximumRetryCount}}' "$TOS_SOURCE_CONTAINER_ID")" = "$TOS_SOURCE_RESTART_MAX"
sudo docker start "$TOS_SOURCE_CONTAINER_ID" > /dev/null
test "$(sudo docker inspect --format '{{.State.Running}}' "$TOS_SOURCE_CONTAINER_ID")" = true
```

回滚或恢复动作本身也必须先报告当前阶段与准确对象并取得对应授权。任何命令失败都原样停止流程，但对外报告只用脱敏摘要，不回显原始异常。`traffic_open` 之后唯一允许的恢复路线是当前宿主机数据、同一 Image ID 与新的隔离容器；旧容器必须永久保持 `restart=no`，不得恢复旧数据。

### 9. T+0、T+1h、T+6h、T+24h 观察

固定名称 `tos-backend` 的在线隔离容器通过后，在 T+0、T+1h、T+6h、T+24h 各执行一次独立观察。每次重新验证：Image ID、三个 mounts、SQLite 普通非 symlink 文件、URI `mode=ro` + `PRAGMA query_only=ON` + `integrity_check`、四个聚合计数、数字 UID/GID、产品版本、健康、RestartPolicy、端口、网络、aliases 和重启次数；并核对用户可见错误、Agent 附件访问、Excel 上传/下载和 Run Observer。

观察结果只以固定字段和计数追加到 `$TOS_STATE_DIR/observations.ndjson`，文件模式必须保持 `0600`。不得写环境值、文件名、正文、路径列表或原始异常。T+24h 前不得自动清理旧容器、offline/online candidate、staging、verification、迁移记录、applied 包、Compose 备份或受保护镜像。

把下面 marker 内的完整脚本保存为 `$TOS_STATE_DIR/observe-backend.sh`，owner 为当前运维账号且 mode `0700`。流量隔离观察依次用参数 `traffic_open T+0`、`traffic_open T+1h`、`traffic_open T+6h`、`traffic_open T+24h` 执行；正式 Compose 容器创建后必须复用同一脚本并传 `compose_managed compose_managed`。脚本重新采集固定字段并原子写入 mode `0600` 的 `current-observation.json`，再重新读取受限 baseline、迁移前 SQLite baseline 与当前快照，计算固定布尔门禁。端口按 container port、`HostIp`、`HostPort` 规范化后精确比较；网络名和 aliases 去除的只有动态 Container ID，不把固定服务名 `tos-backend` 当作动态 alias。writer 拒绝重复 JSON key，以文件锁执行单次 `O_APPEND` 并 `fsync`；任一布尔值为 false 时先记录安全摘要再退出 2，阻断下一阶段。两个文件都不会保存正文、文件名、路径、环境或原始异常。

```bash
# BACKEND_OBSERVATION_BEGIN
set -Eeuo pipefail
umask 077
TOS_OBSERVATION_CONTEXT="${1:?}"
TOS_OBSERVATION_LABEL="${2:?}"
export TOS_ROOT=/home/obito_li/TOS
export TOS_MIGRATION_ID='<approved-migration-id>'
export TOS_SOURCE_CONTAINER_ID='<verified-source-container-id>'
export TOS_SOURCE_IMAGE_ID='<verified-source-image-id>'
[[ "$TOS_MIGRATION_ID" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$ ]]
case "$TOS_OBSERVATION_CONTEXT:$TOS_OBSERVATION_LABEL" in
  traffic_open:T+0|traffic_open:T+1h|traffic_open:T+6h|traffic_open:T+24h|recovery_current:recovery_current|compose_managed:compose_managed) ;;
  *) exit 2 ;;
esac
export TOS_STATE_DIR="$TOS_ROOT/state/migrations/$TOS_MIGRATION_ID"
export TOS_TOOL_DIR="$TOS_ROOT/ops/migrations/$TOS_MIGRATION_ID"
TOS_OBSERVED_NAME=tos-backend
TOS_OBSERVED_ID="$(sudo docker inspect --format '{{.Id}}' "$TOS_OBSERVED_NAME")"
export TOS_OBSERVED_ID TOS_OBSERVED_NAME TOS_OBSERVATION_CONTEXT
test "$(sudo docker inspect --format '{{.Name}}' "$TOS_OBSERVED_ID")" = "/$TOS_OBSERVED_NAME"
test "$(sudo docker inspect --format '{{.State.Running}}' "$TOS_OBSERVED_ID")" = true
if test "$TOS_OBSERVATION_CONTEXT" = traffic_open; then
  test "$(sudo docker inspect --format '{{.Id}}' "tos-backend.predata.$TOS_MIGRATION_ID")" = "$TOS_SOURCE_CONTAINER_ID"
  test "$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$TOS_SOURCE_CONTAINER_ID")" = no
else
  TOS_PREDATA_LIST_STATUS=0
  TOS_PREDATA_MATCHES="$(sudo docker container ls -a \
    --filter "name=^/tos-backend.predata.${TOS_MIGRATION_ID}$" --format '{{.Names}}')" \
    || TOS_PREDATA_LIST_STATUS=$?
  test "$TOS_PREDATA_LIST_STATUS" -eq 0
  test -z "$TOS_PREDATA_MATCHES"
fi
if sudo docker inspect "$TOS_OBSERVED_ID" \
    | python3 "$TOS_TOOL_DIR/validate-backend-persistence.py" \
        --input-kind inspect \
        --approved-host-root "$TOS_ROOT" \
        --expected-host-dir "$TOS_ROOT/data/backend" \
        --expected-container-dir /app/data \
        --expected-shared-uploads-host-dir "$TOS_ROOT/data/uploads" \
        --expected-image-id "$TOS_SOURCE_IMAGE_ID"; then
  TOS_OBS_MOUNTS_OK=true
else
  TOS_OBS_MOUNTS_OK=false
fi

TOS_OBS_IMAGE_ID="$(sudo docker inspect --format '{{.Image}}' "$TOS_OBSERVED_ID")"
TOS_OBS_UID="$(sudo docker exec "$TOS_OBSERVED_ID" id -u)"
TOS_OBS_GID="$(sudo docker exec "$TOS_OBSERVED_ID" id -g)"
TOS_OBS_RESTART_NAME="$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$TOS_OBSERVED_ID")"
TOS_OBS_RESTART_MAX="$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.MaximumRetryCount}}' "$TOS_OBSERVED_ID")"
TOS_OBS_RESTART_COUNT="$(sudo docker inspect --format '{{.RestartCount}}' "$TOS_OBSERVED_ID")"
TOS_OBS_PORTS="$(sudo docker inspect --format '{{json .NetworkSettings.Ports}}' "$TOS_OBSERVED_ID")"
TOS_OBS_NETWORKS="$(sudo docker inspect --format '{{range $name, $network := .NetworkSettings.Networks}}{{printf "%s\\t" $name}}{{json $network.Aliases}}{{println}}{{end}}' "$TOS_OBSERVED_ID")"
TOS_OBS_HEALTH="$(sudo docker exec -i "$TOS_OBSERVED_ID" python - <<'PY'
import json
import urllib.request

try:
    with urllib.request.urlopen("http://127.0.0.1:8000/", timeout=10) as response:
        raw = response.read(65537)
    if len(raw) > 65536:
        raise ValueError
    version = json.loads(raw.decode("utf-8")).get("version")
    if not isinstance(version, str) or not version or len(version) > 128:
        raise ValueError
    result = {"health_ok": True, "product_version": version}
except Exception:
    result = {"health_ok": False, "product_version": ""}
print(json.dumps(result, sort_keys=True, separators=(",", ":")))
PY
)"
TOS_OBS_RECORDED_AT="$(date --iso-8601=seconds)"
TOS_OBS_SQLITE="$(sudo docker exec -i "$TOS_OBSERVED_ID" python - <<'PY'
import json
import sqlite3
import stat
from pathlib import Path

tables = ("agent_threads", "stored_attachments", "task_runs", "artifacts")
try:
    database = Path("/app/data/tos-agent/agent.sqlite3")
    metadata = database.lstat()
    if stat.S_ISLNK(metadata.st_mode) or not stat.S_ISREG(metadata.st_mode):
        raise ValueError
    with sqlite3.connect("file:/app/data/tos-agent/agent.sqlite3?mode=ro", uri=True) as connection:
        connection.execute("PRAGMA query_only=ON")
        result = {
            "integrity_check": connection.execute("PRAGMA integrity_check").fetchone()[0],
            "counts": {
                table: connection.execute(f'SELECT COUNT(*) FROM "{table}"').fetchone()[0]
                for table in tables
            },
        }
except Exception:
    result = {"integrity_check": "failed", "counts": {table: -1 for table in tables}}
print(json.dumps(result, sort_keys=True, separators=(",", ":")))
PY
)"
export TOS_OBS_MOUNTS_OK TOS_OBS_IMAGE_ID TOS_OBS_UID TOS_OBS_GID
export TOS_OBS_RESTART_NAME TOS_OBS_RESTART_MAX TOS_OBS_RESTART_COUNT
export TOS_OBS_PORTS TOS_OBS_NETWORKS TOS_OBS_HEALTH TOS_OBS_RECORDED_AT TOS_OBS_SQLITE

python3 - \
  "$TOS_STATE_DIR/runtime-baseline.json" \
  "$TOS_STATE_DIR/sqlite-before.json" \
  "$TOS_STATE_DIR/current-observation.json" \
  "$TOS_STATE_DIR/observations.ndjson" <<'PY'
import fcntl
import json
import os
import re
import stat
import sys
import tempfile
from pathlib import Path

TABLES = {"agent_threads", "stored_attachments", "task_runs", "artifacts"}

def decimal(name: str) -> int:
    value = os.environ[name]
    if not re.fullmatch(r"0|[1-9][0-9]*", value):
        raise SystemExit(2)
    return int(value)

def reject_duplicates(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError
        result[key] = value
    return result

def trusted_json(path_text: str) -> dict[str, object]:
    path = Path(path_text)
    metadata = path.lstat()
    if (stat.S_ISLNK(metadata.st_mode) or not stat.S_ISREG(metadata.st_mode)
            or stat.S_IMODE(metadata.st_mode) != 0o600
            or metadata.st_uid != os.geteuid() or metadata.st_size > 65536):
        raise SystemExit(2)
    descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    with os.fdopen(descriptor, "rb") as source:
        opened = os.fstat(source.fileno())
        if ((metadata.st_dev, metadata.st_ino) != (opened.st_dev, opened.st_ino)
                or not stat.S_ISREG(opened.st_mode)
                or stat.S_IMODE(opened.st_mode) != 0o600
                or opened.st_uid != os.geteuid()):
            raise SystemExit(2)
        raw = source.read(65537)
    if len(raw) > 65536:
        raise SystemExit(2)
    value = json.loads(raw.decode("utf-8"), object_pairs_hook=reject_duplicates)
    if not isinstance(value, dict):
        raise SystemExit(2)
    return value

def parse_networks(text: str) -> list[dict[str, object]]:
    result = []
    for line in text.splitlines():
        name, separator, aliases_text = line.partition("\t")
        aliases = json.loads(aliases_text, object_pairs_hook=reject_duplicates) if separator else None
        aliases = [] if aliases is None else aliases
        if (not name or len(name) > 128 or not isinstance(aliases, list)
                or any(not isinstance(alias, str) or not alias or len(alias) > 128 for alias in aliases)):
            raise SystemExit(2)
        result.append({"name": name, "aliases": aliases})
    if not result:
        raise SystemExit(2)
    return result

def normalize_ports(value: object) -> tuple[tuple[str, tuple[tuple[str, str], ...]], ...]:
    if not isinstance(value, dict):
        raise SystemExit(2)
    result = []
    for container_port, bindings in value.items():
        if not isinstance(container_port, str) or not container_port or len(container_port) > 128:
            raise SystemExit(2)
        if bindings is None:
            result.append((container_port, ()))
            continue
        if not isinstance(bindings, list):
            raise SystemExit(2)
        normalized_bindings = []
        for binding in bindings:
            if not isinstance(binding, dict) or set(binding) != {"HostIp", "HostPort"}:
                raise SystemExit(2)
            host_ip, host_port = binding["HostIp"], binding["HostPort"]
            if (not isinstance(host_ip, str) or len(host_ip) > 128
                    or not isinstance(host_port, str) or len(host_port) > 16):
                raise SystemExit(2)
            normalized_bindings.append((host_ip, host_port))
        result.append((container_port, tuple(sorted(normalized_bindings))))
    return tuple(sorted(result))

def normalize_networks(value: object, dynamic: set[str]) -> tuple[tuple[str, tuple[str, ...]], ...]:
    if not isinstance(value, list) or not value:
        raise SystemExit(2)
    result = []
    for network in value:
        if not isinstance(network, dict) or set(network) != {"name", "aliases"}:
            raise SystemExit(2)
        name, aliases = network["name"], network["aliases"]
        if (not isinstance(name, str) or not name or len(name) > 128 or not isinstance(aliases, list)
                or any(not isinstance(alias, str) or not alias or len(alias) > 128 for alias in aliases)):
            raise SystemExit(2)
        result.append((name, tuple(sorted(set(aliases) - dynamic))))
    return tuple(sorted(result))

sqlite_result = json.loads(os.environ["TOS_OBS_SQLITE"], object_pairs_hook=reject_duplicates)
health_result = json.loads(os.environ["TOS_OBS_HEALTH"], object_pairs_hook=reject_duplicates)
if (not isinstance(sqlite_result, dict) or set(sqlite_result) != {"integrity_check", "counts"}
        or not isinstance(sqlite_result["integrity_check"], str)
        or not isinstance(sqlite_result["counts"], dict) or set(sqlite_result["counts"]) != TABLES
        or any(type(value) is not int or value < -1 for value in sqlite_result["counts"].values())):
    raise SystemExit(2)
if (not isinstance(health_result, dict) or set(health_result) != {"health_ok", "product_version"}
        or type(health_result["health_ok"]) is not bool
        or not isinstance(health_result["product_version"], str)
        or len(health_result["product_version"]) > 128):
    raise SystemExit(2)

current = {
    "schema": "tos-backend-current-observation-v1",
    "migration_id": os.environ["TOS_MIGRATION_ID"],
    "container_id": os.environ["TOS_OBSERVED_ID"],
    "container_name": os.environ["TOS_OBSERVED_NAME"],
    "context": os.environ["TOS_OBSERVATION_CONTEXT"],
    "image_id": os.environ["TOS_OBS_IMAGE_ID"],
    "mounts_ok": os.environ["TOS_OBS_MOUNTS_OK"] == "true",
    "uid": decimal("TOS_OBS_UID"),
    "gid": decimal("TOS_OBS_GID"),
    "restart_policy": {"name": os.environ["TOS_OBS_RESTART_NAME"], "maximum_retry_count": decimal("TOS_OBS_RESTART_MAX")},
    "restart_count": decimal("TOS_OBS_RESTART_COUNT"),
    "product_version": health_result["product_version"],
    "health_ok": health_result["health_ok"],
    "ports": json.loads(os.environ["TOS_OBS_PORTS"], object_pairs_hook=reject_duplicates),
    "networks": parse_networks(os.environ["TOS_OBS_NETWORKS"]),
    "sqlite": sqlite_result,
}
current_path = Path(sys.argv[3])
if current_path.is_symlink() or (current_path.exists() and not current_path.is_file()):
    raise SystemExit(2)
encoded_current = (json.dumps(current, sort_keys=True, separators=(",", ":")) + "\n").encode()
if len(encoded_current) > 32768:
    raise SystemExit(2)
descriptor, temporary_name = tempfile.mkstemp(prefix=".current-observation.", dir=current_path.parent)
try:
    os.fchmod(descriptor, 0o600)
    with os.fdopen(descriptor, "wb", closefd=True) as stream:
        stream.write(encoded_current)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temporary_name, current_path)
    directory = os.open(current_path.parent, os.O_RDONLY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)
finally:
    try:
        os.unlink(temporary_name)
    except FileNotFoundError:
        pass

baseline = trusted_json(sys.argv[1])
sqlite_before = trusted_json(sys.argv[2])
current = trusted_json(sys.argv[3])
baseline_keys = {"schema", "migration_id", "container_id", "image_id", "uid", "gid", "restart_policy", "product_version", "ports", "networks", "restart_count"}
current_keys = {"schema", "migration_id", "container_id", "container_name", "context", "image_id", "mounts_ok", "uid", "gid", "restart_policy", "restart_count", "product_version", "health_ok", "ports", "networks", "sqlite"}
if set(baseline) != baseline_keys or set(current) != current_keys:
    raise SystemExit(2)
if baseline["schema"] != "tos-backend-runtime-baseline-v1" or current["schema"] != "tos-backend-current-observation-v1":
    raise SystemExit(2)
if baseline["migration_id"] != os.environ["TOS_MIGRATION_ID"] or current["migration_id"] != os.environ["TOS_MIGRATION_ID"]:
    raise SystemExit(2)
if baseline["container_id"] != os.environ["TOS_SOURCE_CONTAINER_ID"] or baseline["image_id"] != os.environ["TOS_SOURCE_IMAGE_ID"]:
    raise SystemExit(2)
if (current["container_id"] != os.environ["TOS_OBSERVED_ID"]
        or current["container_name"] != os.environ["TOS_OBSERVED_NAME"]
        or current["context"] != os.environ["TOS_OBSERVATION_CONTEXT"]):
    raise SystemExit(2)
if (not isinstance(baseline["restart_policy"], dict)
        or set(baseline["restart_policy"]) != {"name", "maximum_retry_count", "restore_argument"}
        or not isinstance(current["restart_policy"], dict)
        or set(current["restart_policy"]) != {"name", "maximum_retry_count"}):
    raise SystemExit(2)
if (set(sqlite_before) != {"integrity_check", "counts"}
        or not isinstance(sqlite_before["counts"], dict) or set(sqlite_before["counts"]) != TABLES
        or any(type(value) is not int or value < 0 for value in sqlite_before["counts"].values())):
    raise SystemExit(2)

baseline_dynamic = {str(baseline["container_id"]), str(baseline["container_id"])[:12]}
current_dynamic = {str(current["container_id"]), str(current["container_id"])[:12]}
baseline_networks = normalize_networks(baseline["networks"], baseline_dynamic)
current_networks = normalize_networks(current["networks"], current_dynamic)
checks = {
    "image": current["image_id"] == baseline["image_id"],
    "mounts": current["mounts_ok"] is True,
    "sqlite_integrity": sqlite_before["integrity_check"] == "ok" and current["sqlite"]["integrity_check"] == "ok",
    "counts_non_decreasing": all(current["sqlite"]["counts"][table] >= sqlite_before["counts"][table] for table in TABLES),
    "uid_gid": (current["uid"], current["gid"]) == (baseline["uid"], baseline["gid"]),
    "version": current["product_version"] == baseline["product_version"],
    "restart_policy": current["restart_policy"] == {"name": baseline["restart_policy"]["name"], "maximum_retry_count": baseline["restart_policy"]["maximum_retry_count"]},
    "ports": normalize_ports(current["ports"]) == normalize_ports(baseline["ports"]),
    "networks": tuple(name for name, _ in current_networks) == tuple(name for name, _ in baseline_networks),
    "aliases": current_networks == baseline_networks,
    "health": current["health_ok"] is True,
    "restart_count": current["restart_count"] == 0,
}
payload = {
    "schema": "tos-backend-observation-v2",
    "migration_id": os.environ["TOS_MIGRATION_ID"],
    "checkpoint": os.environ["TOS_OBSERVATION_LABEL"],
    "recorded_at": os.environ["TOS_OBS_RECORDED_AT"],
    "container_id": current["container_id"],
    "checks": checks,
    "counts": current["sqlite"]["counts"],
    "restart_count": current["restart_count"],
}
for key in ("migration_id", "checkpoint", "recorded_at", "container_id"):
    value = payload[key]
    if not isinstance(value, str) or not value or len(value) > 256 or any(ord(character) < 32 for character in value):
        raise SystemExit(2)
encoded = (json.dumps(payload, sort_keys=True, separators=(",", ":")) + "\n").encode()
if len(encoded) > 16384:
    raise SystemExit(2)
flags = os.O_WRONLY | os.O_CREAT | os.O_APPEND | getattr(os, "O_NOFOLLOW", 0)
descriptor = os.open(sys.argv[4], flags, 0o600)
try:
    fcntl.flock(descriptor, fcntl.LOCK_EX)
    metadata = os.fstat(descriptor)
    if not stat.S_ISREG(metadata.st_mode) or stat.S_IMODE(metadata.st_mode) != 0o600 or metadata.st_uid != os.geteuid():
        raise SystemExit(2)
    offset = 0
    while offset < len(encoded):
        written = os.write(descriptor, encoded[offset:])
        if written <= 0:
            raise OSError
        offset += written
    os.fsync(descriptor)
finally:
    os.close(descriptor)
if not all(checks.values()):
    raise SystemExit(2)
PY
# BACKEND_OBSERVATION_END
```

### 10. T+24h 后另行授权 Compose 纳管与清理评估

T+24h 观察通过不等于自动纳管。先另行申请“Compose 纳管预检”授权；获批后备份服务器私有 Compose 到 mode `0600` 的 `$TOS_ROOT/archive/recovery/compose/`，只为 `tos-backend` 合并同一原 Image ID、`TMS_BACKEND_DATA_DIR=/app/data` 与三个 mounts。把 `docker compose config --format json` 直接管道给本次标准包的 validator，参数同时包含 backend host dir、container dir 和 shared uploads host dir；不得落盘或显示完整 Compose。这个预检块不停止容器、不调用 Compose 生命周期命令。

以下块中的 Compose 编辑是交互式私有编辑：同时写入原准确 RestartPolicy；不得改变其他服务。备份、编辑后只执行 config validator、Image ID 解析与固定在线容器身份检查。`docker diff`、保护 Image ID、旧 Compose labels inventory 和逐容器删除授权全部在后续独立门禁中完成。

```bash
set -Eeuo pipefail
umask 077
export TOS_ROOT=/home/obito_li/TOS
export TOS_MIGRATION_ID='<approved-migration-id>'
export TOS_SOURCE_IMAGE_ID='<verified-source-image-id>'
[[ "$TOS_MIGRATION_ID" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$ ]]
test -d "$TOS_ROOT"
test ! -L "$TOS_ROOT"
test "$(realpath -e -- "$TOS_ROOT")" = /home/obito_li/TOS
export TOS_TOOL_DIR="$TOS_ROOT/ops/migrations/$TOS_MIGRATION_ID"
export TOS_STATE_DIR="$TOS_ROOT/state/migrations/$TOS_MIGRATION_ID"
export TOS_COMPOSE_FILE="$TOS_ROOT/docker-compose.tos.yml"
export TOS_CANDIDATE_OVERRIDE="$TOS_STATE_DIR/candidate.override.yml"
export TOS_ONLINE_NAME=tos-backend
export TOS_COMPOSE_BACKUP_DIR="$TOS_ROOT/archive/recovery/compose"
export TOS_COMPOSE_BACKUP="$TOS_COMPOSE_BACKUP_DIR/docker-compose.tos.$TOS_MIGRATION_ID.yml"
TOS_OPERATOR_UID="$(id -u)"
TOS_OPERATOR_GID="$(id -g)"
for restricted_path in "$TOS_ROOT/archive" "$TOS_ROOT/archive/recovery" "$TOS_COMPOSE_BACKUP_DIR"; do
  if test -e "$restricted_path" || test -L "$restricted_path"; then
    test ! -L "$restricted_path"
    test -d "$restricted_path"
  fi
done
test -f "$TOS_COMPOSE_FILE"
test ! -L "$TOS_COMPOSE_FILE"
test ! -e "$TOS_COMPOSE_BACKUP"
test ! -L "$TOS_COMPOSE_BACKUP"
sudo install -d -o "$TOS_OPERATOR_UID" -g "$TOS_OPERATOR_GID" -m 700 \
  "$TOS_ROOT/archive" "$TOS_ROOT/archive/recovery" "$TOS_COMPOSE_BACKUP_DIR"
for restricted_dir in "$TOS_ROOT/archive" "$TOS_ROOT/archive/recovery" "$TOS_COMPOSE_BACKUP_DIR"; do
  test "$(stat -c '%u' "$restricted_dir")" = "$TOS_OPERATOR_UID"
  test "$(stat -c '%g' "$restricted_dir")" = "$TOS_OPERATOR_GID"
  test "$(stat -c '%a' "$restricted_dir")" = 700
done
sudo install -o "$TOS_OPERATOR_UID" -g "$TOS_OPERATOR_GID" -m 600 "$TOS_COMPOSE_FILE" "$TOS_COMPOSE_BACKUP"
test ! -L "$TOS_COMPOSE_BACKUP"
test "$(stat -c '%u' "$TOS_COMPOSE_BACKUP")" = "$TOS_OPERATOR_UID"
test "$(stat -c '%g' "$TOS_COMPOSE_BACKUP")" = "$TOS_OPERATOR_GID"
test "$(stat -c '%a' "$TOS_COMPOSE_BACKUP")" = 600

sudoedit "$TOS_COMPOSE_FILE"
test -f "$TOS_COMPOSE_FILE"
test ! -L "$TOS_COMPOSE_FILE"
TOS_SOURCE_RESTART_NAME="$(python3 -c 'import json,sys
p=json.load(open(sys.argv[1], encoding="utf-8")); print(p["restart_policy"]["name"])' "$TOS_STATE_DIR/runtime-baseline.json")"
TOS_SOURCE_RESTART_MAX="$(python3 -c 'import json,sys
p=json.load(open(sys.argv[1], encoding="utf-8")); print(p["restart_policy"]["maximum_retry_count"])' "$TOS_STATE_DIR/runtime-baseline.json")"
TOS_SOURCE_RESTART_ARG="$(python3 -c 'import json,sys
p=json.load(open(sys.argv[1], encoding="utf-8")); print(p["restart_policy"]["restore_argument"])' "$TOS_STATE_DIR/runtime-baseline.json")"
case "$TOS_SOURCE_RESTART_NAME:$TOS_SOURCE_RESTART_MAX:$TOS_SOURCE_RESTART_ARG" in
  no:0:no|always:0:always|unless-stopped:0:unless-stopped|on-failure:0:on-failure) ;;
  on-failure:*:on-failure:*)
    [[ "$TOS_SOURCE_RESTART_MAX" =~ ^[1-9][0-9]*$ ]]
    test "$TOS_SOURCE_RESTART_ARG" = "on-failure:$TOS_SOURCE_RESTART_MAX"
    ;;
  *) exit 2 ;;
esac
sudo docker compose -f "$TOS_COMPOSE_FILE" config --format json \
  | python3 "$TOS_TOOL_DIR/validate-backend-persistence.py" \
      --input-kind compose \
      --approved-host-root "$TOS_ROOT" \
      --expected-host-dir "$TOS_ROOT/data/backend" \
      --expected-container-dir /app/data \
      --expected-shared-uploads-host-dir "$TOS_ROOT/data/uploads"
sudo docker compose -f "$TOS_COMPOSE_FILE" config --format json \
  | TOS_EXPECTED_RESTART="$TOS_SOURCE_RESTART_ARG" python3 -c 'import json,os,sys
config=json.load(sys.stdin)
raise SystemExit(0 if config["services"]["tos-backend"].get("restart") == os.environ["TOS_EXPECTED_RESTART"] else 2)'
TOS_COMPOSE_IMAGE_REF="$(sudo docker compose -f "$TOS_COMPOSE_FILE" config --format json \
  | python3 -c 'import json,sys
config=json.load(sys.stdin)
value=config["services"]["tos-backend"]["image"]
raise SystemExit(2) if not isinstance(value,str) or not value else print(value)')"
test "$(sudo docker image inspect --format '{{.Id}}' "$TOS_COMPOSE_IMAGE_REF")" = "$TOS_SOURCE_IMAGE_ID"
TOS_ONLINE_ID="$(sudo docker inspect --format '{{.Id}}' "$TOS_ONLINE_NAME")"
test "$(sudo docker inspect --format '{{.Name}}' "$TOS_ONLINE_ID")" = "/$TOS_ONLINE_NAME"
test "$(sudo docker inspect --format '{{.Image}}' "$TOS_ONLINE_ID")" = "$TOS_SOURCE_IMAGE_ID"
test "$(sudo docker inspect --format '{{.State.Running}}' "$TOS_ONLINE_ID")" = true
```

对旧 predata 容器执行 `docker diff` 前另行授权。将下面代码块原样保存为本次 `0600` 受限 classifier；原始 `docker diff` stdout 只能直接管道给它，不能落盘、tee 或回显。白名单外任何变更都会退出 2 并阻断删除。

BACKEND_DIFF_CLASSIFIER_BEGIN
```python
from __future__ import annotations

import re
import sys
import unicodedata


_ALLOWED_ROOTS = ("/app/data", "/app/uploads")
_LINE_PATTERN = re.compile(r"[ACD] (/.*)\Z")
_FAILURE_MESSAGE = "Container recovery diff check failed."


def _path_is_allowed(path: str) -> bool:
    if not any(path == root or path.startswith(root + "/") for root in _ALLOWED_ROOTS):
        return False
    components = path.split("/")[1:]
    return all(component not in ("", ".", "..") for component in components)


def main() -> int:
    try:
        text = sys.stdin.buffer.read().decode("utf-8", errors="strict")
        if any(
            character != "\n" and unicodedata.category(character).startswith("C")
            for character in text
        ):
            raise ValueError
        if text:
            lines = text[:-1].split("\n") if text.endswith("\n") else text.split("\n")
            if not lines or any(not line for line in lines):
                raise ValueError
            for line in lines:
                match = _LINE_PATTERN.fullmatch(line)
                if match is None or not _path_is_allowed(match.group(1)):
                    raise ValueError
    except Exception:
        sys.stderr.buffer.write((_FAILURE_MESSAGE + "\n").encode("ascii"))
        return 2
    sys.stdout.buffer.write(b"CONTAINER_DIFF_OK\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
```
BACKEND_DIFF_CLASSIFIER_END

将上面 marker 内的代码块保存为 `$TOS_STATE_DIR/docker-diff-classifier.py` 并核对 mode `0600` 后，唯一允许的调用形态是：

```bash
set -Eeuo pipefail
export TOS_ROOT=/home/obito_li/TOS
export TOS_MIGRATION_ID='<approved-migration-id>'
export TOS_SOURCE_CONTAINER_ID='<verified-source-container-id>'
export TOS_SOURCE_IMAGE_ID='<verified-source-image-id>'
[[ "$TOS_MIGRATION_ID" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$ ]]
export TOS_STATE_DIR="$TOS_ROOT/state/migrations/$TOS_MIGRATION_ID"
test -f "$TOS_STATE_DIR/docker-diff-classifier.py"
test ! -L "$TOS_STATE_DIR/docker-diff-classifier.py"
test "$(stat -c '%u' "$TOS_STATE_DIR/docker-diff-classifier.py")" -eq "$(id -u)"
test "$(stat -c '%a' "$TOS_STATE_DIR/docker-diff-classifier.py")" = 600
test "$(sudo docker inspect --format '{{.Id}}' "tos-backend.predata.$TOS_MIGRATION_ID")" = "$TOS_SOURCE_CONTAINER_ID"
test "$(sudo docker inspect --format '{{.Image}}' "$TOS_SOURCE_CONTAINER_ID")" = "$TOS_SOURCE_IMAGE_ID"
test "$(sudo docker inspect --format '{{.State.Running}}' "$TOS_SOURCE_CONTAINER_ID")" = false
test "$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$TOS_SOURCE_CONTAINER_ID")" = no
# BACKEND_DIFF_INVOCATION_BEGIN
sudo docker diff "$TOS_SOURCE_CONTAINER_ID" \
  | python3 "$TOS_STATE_DIR/docker-diff-classifier.py"
# BACKEND_DIFF_INVOCATION_END
```

这里的 `set -o pipefail` 由 `set -Eeuo pipefail` 显式启用：空 stdout 仍表示真实“无 diff”，但 `docker diff` producer 或 classifier 任一失败都会让整个 pipeline 非零；原 stdout 不落盘也不经过其他消费者。只有 classifier 返回 `CONTAINER_DIFF_OK` 才能进入删除评估。

随后把原 Image ID 原子合并到 `$TOS_ROOT/state/protected-images.json`。下面 writer 拒绝 symlink、非当前 owner、错误 mode、重复 JSON key、额外字段和非法 Image ID；新文件与临时文件均为 `0600`，写入和目录都 `fsync`。它不打印现有清单或其他私有数据。

```bash
# BACKEND_PROTECTED_IMAGE_WRITE_BEGIN
set -Eeuo pipefail
umask 077
export TOS_ROOT=/home/obito_li/TOS
export TOS_MIGRATION_ID='<approved-migration-id>'
export TOS_SOURCE_CONTAINER_ID='<verified-source-container-id>'
export TOS_SOURCE_IMAGE_ID='<verified-source-image-id>'
[[ "$TOS_MIGRATION_ID" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$ ]]
test -d "$TOS_ROOT"
test ! -L "$TOS_ROOT"
test "$(realpath -e -- "$TOS_ROOT")" = /home/obito_li/TOS
test -d "$TOS_ROOT/state"
test ! -L "$TOS_ROOT/state"
test "$(realpath -e -- "$TOS_ROOT/state")" = "$TOS_ROOT/state"
python3 - "$TOS_ROOT/state/protected-images.json" "$TOS_SOURCE_IMAGE_ID" <<'PY'
import json
import os
import re
import stat
import sys
import tempfile
from pathlib import Path

def reject_duplicates(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError
        result[key] = value
    return result

target = Path(sys.argv[1])
image_id = sys.argv[2]
if not re.fullmatch(r"sha256:[0-9a-f]{64}", image_id):
    raise SystemExit(2)
images = set()
try:
    metadata = target.lstat()
except FileNotFoundError:
    metadata = None
if metadata is not None:
    if not stat.S_ISREG(metadata.st_mode) or stat.S_ISLNK(metadata.st_mode):
        raise SystemExit(2)
    if metadata.st_uid != os.geteuid() or stat.S_IMODE(metadata.st_mode) != 0o600 or metadata.st_size > 65536:
        raise SystemExit(2)
    with target.open("r", encoding="utf-8") as stream:
        payload = json.load(stream, object_pairs_hook=reject_duplicates)
    if set(payload) != {"schema", "image_ids"} or payload["schema"] != "tos-protected-images-v1":
        raise SystemExit(2)
    if not isinstance(payload["image_ids"], list) or any(not isinstance(value, str) or not re.fullmatch(r"sha256:[0-9a-f]{64}", value) for value in payload["image_ids"]):
        raise SystemExit(2)
    images.update(payload["image_ids"])
images.add(image_id)
encoded = (json.dumps({"schema": "tos-protected-images-v1", "image_ids": sorted(images)}, separators=(",", ":")) + "\n").encode()
descriptor, temporary_name = tempfile.mkstemp(prefix=".protected-images.", dir=target.parent)
try:
    os.fchmod(descriptor, 0o600)
    with os.fdopen(descriptor, "wb", closefd=True) as stream:
        stream.write(encoded)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temporary_name, target)
    directory = os.open(target.parent, os.O_RDONLY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)
finally:
    try:
        os.unlink(temporary_name)
    except FileNotFoundError:
        pass
metadata = target.lstat()
if not stat.S_ISREG(metadata.st_mode) or stat.S_IMODE(metadata.st_mode) != 0o600:
    raise SystemExit(2)
PY
# BACKEND_PROTECTED_IMAGE_WRITE_END

# BACKEND_OLD_COMPOSE_INVENTORY_BEGIN
export TOS_STATE_DIR="$TOS_ROOT/state/migrations/$TOS_MIGRATION_ID"
export TOS_OLD_INVENTORY="$TOS_STATE_DIR/old-compose-containers.tsv"
test "$(sudo docker inspect --format '{{.Id}}' "tos-backend.predata.$TOS_MIGRATION_ID")" = "$TOS_SOURCE_CONTAINER_ID"
test "$(sudo docker inspect --format '{{.Image}}' "$TOS_SOURCE_CONTAINER_ID")" = "$TOS_SOURCE_IMAGE_ID"
TOS_OLD_PROJECT="$(sudo docker inspect --format '{{ index .Config.Labels "com.docker.compose.project" }}' "$TOS_SOURCE_CONTAINER_ID")"
TOS_OLD_SERVICE="$(sudo docker inspect --format '{{ index .Config.Labels "com.docker.compose.service" }}' "$TOS_SOURCE_CONTAINER_ID")"
[[ "$TOS_OLD_PROJECT" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]]
test "$TOS_OLD_SERVICE" = tos-backend
TOS_OLD_IDS_TEXT="$(sudo docker container ls -a --no-trunc \
  --filter "label=com.docker.compose.project=$TOS_OLD_PROJECT" \
  --filter "label=com.docker.compose.service=$TOS_OLD_SERVICE" \
  --format '{{.ID}}')"
test -n "$TOS_OLD_IDS_TEXT"
test ! -e "$TOS_OLD_INVENTORY"
test ! -L "$TOS_OLD_INVENTORY"
install -m 600 /dev/null "$TOS_OLD_INVENTORY"
declare -A TOS_OLD_SEEN=()
while IFS= read -r container_id; do
  [[ "$container_id" =~ ^[0-9a-f]{64}$ ]]
  test -z "${TOS_OLD_SEEN[$container_id]+x}"
  TOS_OLD_SEEN[$container_id]=1
  test "$(sudo docker inspect --format '{{.Id}}' "$container_id")" = "$container_id"
  test "$(sudo docker inspect --format '{{ index .Config.Labels "com.docker.compose.project" }}' "$container_id")" = "$TOS_OLD_PROJECT"
  test "$(sudo docker inspect --format '{{ index .Config.Labels "com.docker.compose.service" }}' "$container_id")" = "$TOS_OLD_SERVICE"
  container_name="$(sudo docker inspect --format '{{.Name}}' "$container_id")"
  [[ "$container_name" =~ ^/[A-Za-z0-9][A-Za-z0-9_.-]*$ ]]
  container_image="$(sudo docker inspect --format '{{.Image}}' "$container_id")"
  test "$container_image" = "$TOS_SOURCE_IMAGE_ID"
  container_running="$(sudo docker inspect --format '{{.State.Running}}' "$container_id")"
  case "$container_running" in true|false) ;; *) exit 2 ;; esac
  printf '%s\t%s\t%s\t%s\n' "$container_id" "$container_name" "$container_image" "$container_running" >> "$TOS_OLD_INVENTORY"
  printf 'OLD_COMPOSE_OBJECT id=%s name=%s image=%s running=%s\n' \
    "$container_id" "$container_name" "$container_image" "$container_running"
done <<< "$TOS_OLD_IDS_TEXT"
for required_name in \
  "tos-backend.predata.$TOS_MIGRATION_ID" \
  "tos-backend.candidate.$TOS_MIGRATION_ID" \
  tos-backend; do
  required_id="$(sudo docker inspect --format '{{.Id}}' "$required_name")"
  test -n "${TOS_OLD_SEEN[$required_id]+x}"
done
python3 - "$TOS_OLD_INVENTORY" <<'PY'
import os
import sys
from pathlib import Path

target = Path(sys.argv[1])
with target.open("rb") as stream:
    os.fsync(stream.fileno())
directory = os.open(target.parent, os.O_RDONLY)
try:
    os.fsync(directory)
finally:
    os.close(directory)
PY
test "$(stat -c '%u' "$TOS_OLD_INVENTORY")" -eq "$(id -u)"
test "$(stat -c '%a' "$TOS_OLD_INVENTORY")" = 600
# BACKEND_OLD_COMPOSE_INVENTORY_END
```

镜像清理器必须把这个文件作为 fail-closed 输入：缺失、不可读、schema 非法或权限不可信时整次清理失败；任何 `image_ids` 成员均从候选删除集合中排除。禁止 `docker commit`。verification、迁移记录和 protected image 在人工关闭迁移前不得自动清理。

以上准确清单、`docker diff` 通过、镜像保护和 T+24h 观察都不构成容器删除授权。变更负责人必须针对清单中的每一个准确 Container ID 分别取得删除授权，再把每项批准按 `ContainerID<TAB>delete_authorized` 写入 `$TOS_STATE_DIR/approved-compose-deletions.tsv`；文件不得有额外列、漏项、重复项或清单外对象，owner 必须是当前运维账号且 mode `0600`。未获得全部逐容器授权时保持现场，不执行下面的 takeover。把 marker 内完整块保存为 `$TOS_STATE_DIR/compose-takeover.sh`、mode `0700`；正式纳管以参数 `takeover` 执行。它重新比对当前旧 labels 集合，先逐个删除所有已批准的旧 Compose 对象，确认集合为空后才运行唯一批准的 `compose up`，因此不会让 Compose 接管 predata。

如果 `compose up`、正式观察或 `compose_managed` 提交前失败，保持 `traffic_open` phase 并先报告准确现场。另行获得“当前宿主数据恢复”授权后，以参数 `recover_current_data` 重跑同一脚本；若固定名称已被失败的 Compose 创建，还必须把该准确 Container ID 单独批准到 `$TOS_STATE_DIR/approved-failed-compose-recovery.tsv`。恢复只使用 `$TOS_ROOT/data/backend`、`$TOS_ROOT/data/uploads` 和受保护的原 Image ID；绝不恢复 Compose 备份中的旧数据容器，也不启动、重命名或读取已删除的 predata。任何 `tos-backend` inspect/精确列表查询不确定都立即失败。

```bash
# BACKEND_COMPOSE_TAKEOVER_BEGIN
set -Eeuo pipefail
umask 077
TOS_TAKEOVER_ACTION="${1:?takeover-or-recover_current_data}"
export TOS_ROOT=/home/obito_li/TOS
export TOS_MIGRATION_ID='<approved-migration-id>'
export TOS_SOURCE_CONTAINER_ID='<verified-source-container-id>'
export TOS_SOURCE_IMAGE_ID='<verified-source-image-id>'
[[ "$TOS_MIGRATION_ID" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$ ]]
[[ "$TOS_SOURCE_IMAGE_ID" =~ ^sha256:[0-9a-f]{64}$ ]]
export TOS_STATE_DIR="$TOS_ROOT/state/migrations/$TOS_MIGRATION_ID"
export TOS_TOOL_DIR="$TOS_ROOT/ops/migrations/$TOS_MIGRATION_ID"
export TOS_COMPOSE_FILE="$TOS_ROOT/docker-compose.tos.yml"
export TOS_COMPOSE_BACKUP="$TOS_ROOT/archive/recovery/compose/docker-compose.tos.$TOS_MIGRATION_ID.yml"
export TOS_CANDIDATE_OVERRIDE="$TOS_STATE_DIR/candidate.override.yml"
export TOS_ONLINE_NAME=tos-backend
export TOS_OLD_INVENTORY="$TOS_STATE_DIR/old-compose-containers.tsv"
export TOS_PHASE_WRITER="$TOS_STATE_DIR/phase-writer.py"
for retained_path in \
  "$TOS_STATE_DIR/verification/backend" \
  "$TOS_STATE_DIR/verification/uploads"; do
  test -d "$retained_path"
  test ! -L "$retained_path"
done
for retained_file in \
  "$TOS_STATE_DIR/publish-manifest.json" \
  "$TOS_STATE_DIR/attempt.json" \
  "$TOS_STATE_DIR/phase.json" \
  "$TOS_ROOT/state/protected-images.json" \
  "$TOS_PHASE_WRITER" \
  "$TOS_STATE_DIR/observe-backend.sh"; do
  test -f "$retained_file"
  test ! -L "$retained_file"
done
test "$(stat -c '%u' "$TOS_PHASE_WRITER")" -eq "$(id -u)"
test "$(stat -c '%a' "$TOS_PHASE_WRITER")" = 600
test "$(stat -c '%u' "$TOS_ROOT/state/protected-images.json")" -eq "$(id -u)"
test "$(stat -c '%a' "$TOS_ROOT/state/protected-images.json")" = 600
python3 - "$TOS_ROOT/state/protected-images.json" "$TOS_SOURCE_IMAGE_ID" <<'PY'
import json
import re
import sys

def reject_duplicates(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError
        result[key] = value
    return result

with open(sys.argv[1], encoding="utf-8") as stream:
    payload = json.load(stream, object_pairs_hook=reject_duplicates)
if not isinstance(payload, dict) or set(payload) != {"schema", "image_ids"}:
    raise SystemExit(2)
image_ids = payload["image_ids"]
if (
    payload["schema"] != "tos-protected-images-v1"
    or not isinstance(image_ids, list)
    or len(image_ids) != len(set(image_ids))
    or any(not isinstance(value, str) or not re.fullmatch(r"sha256:[0-9a-f]{64}", value) for value in image_ids)
    or sys.argv[2] not in image_ids
):
    raise SystemExit(2)
PY

TOS_SOURCE_RESTART_NAME="$(python3 -c 'import json,sys
p=json.load(open(sys.argv[1], encoding="utf-8")); print(p["restart_policy"]["name"])' "$TOS_STATE_DIR/runtime-baseline.json")"
TOS_SOURCE_RESTART_MAX="$(python3 -c 'import json,sys
p=json.load(open(sys.argv[1], encoding="utf-8")); print(p["restart_policy"]["maximum_retry_count"])' "$TOS_STATE_DIR/runtime-baseline.json")"
TOS_SOURCE_RESTART_ARG="$(python3 -c 'import json,sys
p=json.load(open(sys.argv[1], encoding="utf-8")); print(p["restart_policy"]["restore_argument"])' "$TOS_STATE_DIR/runtime-baseline.json")"
case "$TOS_SOURCE_RESTART_NAME:$TOS_SOURCE_RESTART_MAX:$TOS_SOURCE_RESTART_ARG" in
  no:0:no|always:0:always|unless-stopped:0:unless-stopped|on-failure:0:on-failure) ;;
  on-failure:*:on-failure:*)
    [[ "$TOS_SOURCE_RESTART_MAX" =~ ^[1-9][0-9]*$ ]]
    test "$TOS_SOURCE_RESTART_ARG" = "on-failure:$TOS_SOURCE_RESTART_MAX"
    ;;
  *) exit 2 ;;
esac

case "$TOS_TAKEOVER_ACTION" in
  takeover)
    export TOS_DELETE_APPROVALS="$TOS_STATE_DIR/approved-compose-deletions.tsv"
    test -f "$TOS_OLD_INVENTORY"
    test ! -L "$TOS_OLD_INVENTORY"
    test "$(stat -c '%u' "$TOS_OLD_INVENTORY")" -eq "$(id -u)"
    test "$(stat -c '%a' "$TOS_OLD_INVENTORY")" = 600
    test -f "$TOS_DELETE_APPROVALS"
    test ! -L "$TOS_DELETE_APPROVALS"
    test "$(stat -c '%u' "$TOS_DELETE_APPROVALS")" -eq "$(id -u)"
    test "$(stat -c '%a' "$TOS_DELETE_APPROVALS")" = 600
    declare -A TOS_INVENTORY_IDS=() TOS_APPROVED_IDS=() TOS_CURRENT_IDS=()
    while IFS=$'\t' read -r container_id container_name container_image container_running extra; do
      [[ "$container_id" =~ ^[0-9a-f]{64}$ ]]
      [[ "$container_name" =~ ^/[A-Za-z0-9][A-Za-z0-9_.-]*$ ]]
      test "$container_image" = "$TOS_SOURCE_IMAGE_ID"
      case "$container_running" in true|false) ;; *) exit 2 ;; esac
      test -z "$extra"
      test -z "${TOS_INVENTORY_IDS[$container_id]+x}"
      TOS_INVENTORY_IDS[$container_id]=1
    done < "$TOS_OLD_INVENTORY"
    test "${#TOS_INVENTORY_IDS[@]}" -gt 0
    while IFS=$'\t' read -r container_id decision extra; do
      [[ "$container_id" =~ ^[0-9a-f]{64}$ ]]
      test "$decision" = delete_authorized
      test -z "$extra"
      test -n "${TOS_INVENTORY_IDS[$container_id]+x}"
      test -z "${TOS_APPROVED_IDS[$container_id]+x}"
      TOS_APPROVED_IDS[$container_id]=1
    done < "$TOS_DELETE_APPROVALS"
    test "${#TOS_APPROVED_IDS[@]}" -eq "${#TOS_INVENTORY_IDS[@]}"
    test "$(sudo docker inspect --format '{{.Id}}' "tos-backend.predata.$TOS_MIGRATION_ID")" = "$TOS_SOURCE_CONTAINER_ID"
    TOS_OLD_PROJECT="$(sudo docker inspect --format '{{ index .Config.Labels "com.docker.compose.project" }}' "$TOS_SOURCE_CONTAINER_ID")"
    [[ "$TOS_OLD_PROJECT" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]]
    TOS_CURRENT_IDS_TEXT="$(sudo docker container ls -a --no-trunc \
      --filter "label=com.docker.compose.project=$TOS_OLD_PROJECT" \
      --filter label=com.docker.compose.service=tos-backend --format '{{.ID}}')"
    test -n "$TOS_CURRENT_IDS_TEXT"
    while IFS= read -r container_id; do
      [[ "$container_id" =~ ^[0-9a-f]{64}$ ]]
      test -z "${TOS_CURRENT_IDS[$container_id]+x}"
      TOS_CURRENT_IDS[$container_id]=1
      test -n "${TOS_INVENTORY_IDS[$container_id]+x}"
    done <<< "$TOS_CURRENT_IDS_TEXT"
    test "${#TOS_CURRENT_IDS[@]}" -eq "${#TOS_INVENTORY_IDS[@]}"
    while IFS=$'\t' read -r container_id container_name container_image container_running; do
      test "$(sudo docker inspect --format '{{.Id}}' "$container_id")" = "$container_id"
      test "$(sudo docker inspect --format '{{.Name}}' "$container_id")" = "$container_name"
      test "$(sudo docker inspect --format '{{.Image}}' "$container_id")" = "$container_image"
      test "$(sudo docker inspect --format '{{.State.Running}}' "$container_id")" = "$container_running"
    done < "$TOS_OLD_INVENTORY"

    TOS_ONLINE_ID="$(sudo docker inspect --format '{{.Id}}' "$TOS_ONLINE_NAME")"
    test -n "${TOS_APPROVED_IDS[$TOS_ONLINE_ID]+x}"
    test "$(sudo docker inspect --format '{{.Image}}' "$TOS_ONLINE_ID")" = "$TOS_SOURCE_IMAGE_ID"
    sudo docker update --restart=no "$TOS_ONLINE_ID" > /dev/null
    test "$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$TOS_ONLINE_ID")" = no
    sudo docker stop "$TOS_ONLINE_ID" > /dev/null
    test "$(sudo docker inspect --format '{{.State.Running}}' "$TOS_ONLINE_ID")" = false
    while IFS=$'\t' read -r container_id _rest; do
      test -n "${TOS_APPROVED_IDS[$container_id]+x}"
      test "$(sudo docker inspect --format '{{.Id}}' "$container_id")" = "$container_id"
      sudo docker rm "$container_id" > /dev/null
      TOS_REMOVED_LIST_STATUS=0
      TOS_REMOVED_MATCHES="$(sudo docker container ls -a --no-trunc \
        --filter "id=$container_id" --format '{{.ID}}')" || TOS_REMOVED_LIST_STATUS=$?
      test "$TOS_REMOVED_LIST_STATUS" -eq 0
      test -z "$TOS_REMOVED_MATCHES"
    done < "$TOS_OLD_INVENTORY"
    TOS_LABEL_LIST_STATUS=0
    TOS_LABEL_MATCHES="$(sudo docker container ls -a --no-trunc \
      --filter "label=com.docker.compose.project=$TOS_OLD_PROJECT" \
      --filter label=com.docker.compose.service=tos-backend --format '{{.ID}}')" \
      || TOS_LABEL_LIST_STATUS=$?
    test "$TOS_LABEL_LIST_STATUS" -eq 0
    test -z "$TOS_LABEL_MATCHES"
    for removed_name in \
      "tos-backend.predata.$TOS_MIGRATION_ID" \
      "tos-backend.candidate.$TOS_MIGRATION_ID" \
      tos-backend; do
      if sudo docker inspect "$removed_name" > /dev/null 2>&1; then
        exit 2
      fi
      TOS_NAME_LIST_STATUS=0
      TOS_NAME_MATCHES="$(sudo docker container ls -a --no-trunc \
        --filter "name=^/${removed_name}$" --format '{{.ID}}')" \
        || TOS_NAME_LIST_STATUS=$?
      test "$TOS_NAME_LIST_STATUS" -eq 0
      test -z "$TOS_NAME_MATCHES"
    done

    sudo docker compose -f "$TOS_COMPOSE_FILE" up -d --no-build --pull never --no-deps tos-backend
    TOS_FORMAL_ID="$(sudo docker inspect --format '{{.Id}}' tos-backend)"
    test "$(sudo docker inspect --format '{{.Name}}' "$TOS_FORMAL_ID")" = /tos-backend
    test "$(sudo docker inspect --format '{{.Image}}' "$TOS_FORMAL_ID")" = "$TOS_SOURCE_IMAGE_ID"
    "$TOS_STATE_DIR/observe-backend.sh" compose_managed compose_managed
    python3 - "$TOS_PHASE_WRITER" "$TOS_STATE_DIR" "$TOS_MIGRATION_ID" "$TOS_SOURCE_CONTAINER_ID" "$TOS_SOURCE_IMAGE_ID" <<'PY'
from datetime import datetime, timezone
from pathlib import Path
import runpy
import sys

namespace = runpy.run_path(sys.argv[1])
namespace["write_phase"](
    Path(sys.argv[2]),
    {
        "migration_id": sys.argv[3],
        "phase": "compose_managed",
        "recorded_at": datetime.now(timezone.utc).isoformat(),
        "container_id": sys.argv[4],
        "image_id": sys.argv[5],
        "result": "succeeded",
    },
)
PY
    python3 -c 'import json,sys
p=json.load(open(sys.argv[1], encoding="utf-8")); raise SystemExit(0 if p["phase"] == "compose_managed" and p["result"] == "succeeded" else 2)' "$TOS_STATE_DIR/phase.json"
    ;;
  recover_current_data)
    export TOS_FAILED_APPROVAL="$TOS_STATE_DIR/approved-failed-compose-recovery.tsv"
    if TOS_FAILED_ID="$(sudo docker inspect --format '{{.Id}}' tos-backend 2>/dev/null)"; then
      [[ "$TOS_FAILED_ID" =~ ^[0-9a-f]{64}$ ]]
      test "$(sudo docker inspect --format '{{.Image}}' "$TOS_FAILED_ID")" = "$TOS_SOURCE_IMAGE_ID"
      test -f "$TOS_FAILED_APPROVAL"
      test ! -L "$TOS_FAILED_APPROVAL"
      test "$(stat -c '%u' "$TOS_FAILED_APPROVAL")" -eq "$(id -u)"
      test "$(stat -c '%a' "$TOS_FAILED_APPROVAL")" = 600
      test "$(cat "$TOS_FAILED_APPROVAL")" = "$TOS_FAILED_ID"$'\t'delete_authorized
      sudo docker update --restart=no "$TOS_FAILED_ID" > /dev/null
      if test "$(sudo docker inspect --format '{{.State.Running}}' "$TOS_FAILED_ID")" = true; then
        sudo docker stop "$TOS_FAILED_ID" > /dev/null
      fi
      sudo docker rm "$TOS_FAILED_ID" > /dev/null
    else
      TOS_RECOVERY_LIST_STATUS=0
      TOS_RECOVERY_MATCHES="$(sudo docker container ls -a --no-trunc \
        --filter 'name=^/tos-backend$' --format '{{.ID}}')" \
        || TOS_RECOVERY_LIST_STATUS=$?
      test "$TOS_RECOVERY_LIST_STATUS" -eq 0
      test -z "$TOS_RECOVERY_MATCHES"
    fi
    test -f "$TOS_COMPOSE_BACKUP"
    test ! -L "$TOS_COMPOSE_BACKUP"
    TOS_COMPOSE_RESTORE_TMP="$TOS_ROOT/.docker-compose.tos.$TOS_MIGRATION_ID.restore"
    test ! -e "$TOS_COMPOSE_RESTORE_TMP"
    test ! -L "$TOS_COMPOSE_RESTORE_TMP"
    install -m 600 "$TOS_COMPOSE_BACKUP" "$TOS_COMPOSE_RESTORE_TMP"
    mv "$TOS_COMPOSE_RESTORE_TMP" "$TOS_COMPOSE_FILE"
    test -f "$TOS_CANDIDATE_OVERRIDE"
    test ! -L "$TOS_CANDIDATE_OVERRIDE"
    sudo docker compose -f "$TOS_COMPOSE_FILE" -f "$TOS_CANDIDATE_OVERRIDE" config --format json \
      | python3 "$TOS_TOOL_DIR/validate-backend-persistence.py" \
          --input-kind compose \
          --approved-host-root "$TOS_ROOT" \
          --expected-host-dir "$TOS_ROOT/data/backend" \
          --expected-container-dir /app/data \
          --expected-shared-uploads-host-dir "$TOS_ROOT/data/uploads"
    sudo docker compose -f "$TOS_COMPOSE_FILE" -f "$TOS_CANDIDATE_OVERRIDE" run -d \
      --name tos-backend --pull never --no-deps --service-ports --use-aliases tos-backend
    TOS_RECOVERY_ID="$(sudo docker inspect --format '{{.Id}}' tos-backend)"
    test "$(sudo docker inspect --format '{{.Image}}' "$TOS_RECOVERY_ID")" = "$TOS_SOURCE_IMAGE_ID"
    sudo docker update --restart="$TOS_SOURCE_RESTART_ARG" "$TOS_RECOVERY_ID" > /dev/null
    test "$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$TOS_RECOVERY_ID")" = "$TOS_SOURCE_RESTART_NAME"
    test "$(sudo docker inspect --format '{{.HostConfig.RestartPolicy.MaximumRetryCount}}' "$TOS_RECOVERY_ID")" = "$TOS_SOURCE_RESTART_MAX"
    "$TOS_STATE_DIR/observe-backend.sh" recovery_current recovery_current
    python3 -c 'import json,sys
p=json.load(open(sys.argv[1], encoding="utf-8")); raise SystemExit(0 if p["phase"] == "traffic_open" and p["result"] == "succeeded" else 2)' "$TOS_STATE_DIR/phase.json"
    ;;
  *) exit 2 ;;
esac

for retained_path in \
  "$TOS_STATE_DIR/verification/backend" \
  "$TOS_STATE_DIR/verification/uploads"; do
  test -d "$retained_path"
  test ! -L "$retained_path"
done
for retained_file in \
  "$TOS_STATE_DIR/phase.json" \
  "$TOS_STATE_DIR/publish-manifest.json" \
  "$TOS_ROOT/state/protected-images.json"; do
  test -f "$retained_file"
  test ! -L "$retained_file"
done
# BACKEND_COMPOSE_TAKEOVER_END
```

`compose_managed/succeeded` 是本次迁移的正式纳管终态，但不授权清理 verification、phase、attempt、publish manifest、观察记录、Compose 备份或 protected image。后续镜像清理必须继续把 protected image 文件作为 fail-closed 输入；迁移关闭和任何记录清理都需要新的独立流程与授权。

## 北京测试服务器手动包部署

北京测试服务器不能访问 LT 内网 Gitea，也不能从公司测试服务器稳定接收 SSH 推送。北京部署不使用从公司测试服务器中转的 SSH 推送脚本，不在北京服务器 `~/TOS` 里执行 `git pull`，也不要把整仓源码覆盖到 `~/TOS`。

北京服务器当前未完成 graceful active-upstream 接入，必须保持 `TOS_GRACEFUL_DEPLOY_ENABLED=0`。本次无中断发布改造只在自己的测试服务器验证，不运行 `server:deploy:beijing`，也不修改北京服务器的 Nginx、Compose 或容器。

固定流程是：本机 PowerShell 从最新 Gitea `main` 生成标准服务器包，通过本机 `scp` 上传到北京服务器 `~/TOS-source/release/server/`，再自动 SSH 到北京服务器执行包内 `deploy/apply-server-update.sh`。脚本只上传标准 `.tar.gz` 包，不把整仓源码覆盖到 `~/TOS`。

北京服务器必须在私有 `/home/tosadmin/TOS/.env` 中配置 `TOS_RELEASE_UPDATE_WRITE_TOKEN`，并在服务器专用 `docker-compose.tos.yml` 的 `tos-backend.environment` 中使用 `${TOS_RELEASE_UPDATE_WRITE_TOKEN}` 注入同名变量。`.env` 权限保持 `600`，令牌只在服务器生成和保存，不写入仓库、命令参数或部署日志。包内 `apply-server-update.sh` 会在后端健康检查通过后从运行中的 `tos-backend` 容器读取该令牌到内存，用于同步版本记录和更新公告；未配置时跳过写入并输出非阻断警告。

`tos-backend` 必须设置 `TMS_BACKEND_DATA_DIR=/app/backend-data`，并把宿主机 `./backend-data` bind mount 到 `/app/backend-data`。部署脚本在上传包和重建容器前检查这两个条件，部署后检查实际容器；缺少任一条件时部署失败。修改私有 Compose 前先做时间戳备份，配置与备份均不得进入 Git。

北京同源 Identity 配置生成的 `private/tos-fastapi-identity.env` 固定为 `root:root`、mode `0600`。
部署用户不需要、也不允许直接读取该文件；`apply-server-update.sh` 必须通过提权后的有效 Compose
配置校验 `TOS_FASTAPI_IDENTITY_MODE` 和共享密钥长度，且不得输出完整环境或共享密钥。若旧包在
Identity 构建后、应用备份创建前因该文件 `Permission denied` 退出，保持现有服务运行并改用修复后的
新标准包重试；禁止通过放宽私有文件权限继续部署。

日常部署的 sudoers 只保留已审核的 Docker 和系统服务命令，不得新增 `python3`、`cat`、`sh` 或
`env` 这类可扩展为任意 root 执行的通配入口。预构建 Identity 的非敏感 JRE 镜像引用由
`docker compose build --build-arg TOS_IDENTITY_RUNTIME_BASE=...` 传入，不依赖 `sudo env`；`sudo -v` 只能用于
人工应急操作，不得作为无人值守发布的前置条件。

`deploy/configure-beijing-integrated-http-edge.sh` 只用于首次接入 HTTP edge 或后续明确的 Nginx、Compose、
公开 origin 等基础设施变更，必须在独立维护窗口中由管理员人工审核并执行。日常
`npm run server:deploy:beijing:http` 继续把公开 URL、数据持久化目录、Docker build、Identity、Run Observer、
graceful/candidate 开关和包路径等完整应用参数传给 `deploy/apply-server-update.sh`。其中 HTTP profile 明确设置
`TOS_ALLOW_SAME_ORIGIN_CLOUDREVE=1`、`TOS_ALLOW_INSECURE_HTTP=1`、
`TOS_IDENTITY_COMPOSE_FILE=docker-compose.identity-staging.yml` 和
`TOS_PUBLIC_PROBE_ORIGIN=http://172.16.8.13`，并按同源 profile 启用预构建 Identity、FastAPI identity、
Identity MinIO 共享与 Run Observer。日常发布不得重复调用 edge 配置脚本，也不需要预先运行 `sudo -v`。
若 edge 基线尚未完成，应先停止日常发布并完成一次性 bootstrap，不得在应用发布脚本中临时扩大 sudoers。

北京 edge 提权配置前，部署用户必须先创建 `/home/tosadmin/TOS/backups`：它必须是非 symlink
真实目录、与部署根目录拥有相同 UID/GID、mode `0700` 且对部署用户可写。edge 脚本只能在
这个已验证的父目录下创建 `root:root 0700` 的单次回滚子目录，不得由 root 隐式创建应用备份
父目录；否则后续应用备份会在任何正式替换前失败。

本机一键打包、上传并部署：

```powershell
Set-Location D:\project\TOS-main
$env:TOS_PORTAL_PUBLIC_URL = "https://tos.example.internal/tos/"
$env:TOS_IDENTITY_PUBLIC_BASE_URL = "https://tos.example.internal/tos/identity-api"
$env:TOS_CLOUDREVE_PUBLIC_BASE_URL = "https://cloud.tos.example.internal/tos/cloudreve/"
npm run server:deploy:beijing
```

Windows 包装器会优先选择 PATH 中的 `pwsh.exe`，未安装 PowerShell 7 时自动回退到 `powershell.exe`。部署源码固定保存在 `scripts/server/deploy-beijing-from-local.ps1.txt`，由 Node 对命令参数做 allowlist 校验后通过 stdin 交给 `-NoProfile -NonInteractive` PowerShell 执行，避免本机端点防护延迟删除仓库中的可执行 `.ps1`；不要直接把该文件改回 `.ps1`。脚本内容仍保持 PowerShell 5.1 兼容。

如需先预演本地检查和远端动作，不上传、不部署：

```powershell
Set-Location D:\project\TOS-main
npm run server:deploy:beijing -- -DryRun
```

脚本默认参数：

```text
RemoteHost=218.240.184.58
RemoteUser=tosadmin
RemoteSourceDir=/home/tosadmin/TOS-source
RemoteDeployDir=/home/tosadmin/TOS
```

脚本会：

- 确认本地在 `main` 分支、工作区 clean。
- `git fetch gitea main --prune` 并 `git merge --ff-only gitea/main`。
- 确认本地 `HEAD` 与 `gitea/main` 一致。
- 运行 `npm run test:server-package`、`npm run server:package:dry-run` 和 `npm run server:package`。
- 把本机 `release/server/tos-server-update-*.tar.gz` 上传到北京服务器 `/home/tosadmin/TOS-source/release/server/`。
- 在北京服务器复制该包到 `/home/tosadmin/TOS/.deploy_uploads/`，解压到 `.deploy_uploads/work/<deployId>/`，再执行包内 `deploy/apply-server-update.sh`。
- 把三个非敏感公开 URL 从当前 PowerShell 进程安全传给远端应用脚本；部署后执行 Docker
  Compose、本地后端/前端/Java readiness 与三个符合所选 HTTP/HTTPS 协议的公开入口门禁。
- 部署后验证 Docker Compose、`http://127.0.0.1/tos/` 和 `http://127.0.0.1/tos/desktop-api/health`。
- 确认部署日志没有 `failed to sync release update record` 或 `failed to sync release announcement`，并通过公开 GET 接口核对当前版本记录与公告；不得为排错打印 `TOS_RELEASE_UPDATE_WRITE_TOKEN` 的值。

本机手动生成包备用：

```powershell
Set-Location D:\project\TOS-main

git status --short --branch
git fetch gitea main --prune
git merge --ff-only gitea/main

npm run test:server-package
npm run server:package:dry-run
npm run server:package

$pkg = Get-ChildItem .\release\server\tos-server-update-*.tar.gz |
  Sort-Object LastWriteTime -Descending |
  Select-Object -First 1

$pkg.FullName
```

本机手动上传到北京服务器源码包目录：

```powershell
scp $pkg.FullName tosadmin@218.240.184.58:/home/tosadmin/TOS-source/release/server/
```

如果使用 MobaXterm，也可以在 SFTP 面板把 `$pkg.FullName` 对应的 `.tar.gz` 上传到：

```text
/home/tosadmin/TOS-source/release/server/
```

北京服务器执行部署：

```bash
cd ~/TOS

PKG_SOURCE="$(ls -t ~/TOS-source/release/server/tos-server-update-*.tar.gz | head -n 1)"
PKG=".deploy_uploads/$(basename "$PKG_SOURCE")"
DEPLOY_ID="$(date +%Y%m%d%H%M%S)"
WORK=".deploy_uploads/work/$DEPLOY_ID"

test -f "$PKG_SOURCE" || { echo "missing $PKG_SOURCE"; exit 1; }
mkdir -p .deploy_uploads
cp -f "$PKG_SOURCE" "$PKG"
test -f "$PKG" || { echo "missing $PKG"; exit 1; }

rm -rf "$WORK"
mkdir -p "$WORK"
tar -xzf "$PKG" -C "$WORK"

export TOS_PORTAL_PUBLIC_URL=https://tos.example.internal/tos/
export TOS_IDENTITY_PUBLIC_BASE_URL=https://tos.example.internal/tos/identity-api
export TOS_CLOUDREVE_PUBLIC_BASE_URL=https://cloud.tos.example.internal/tos/cloudreve/
PKG="$PWD/$PKG" DEPLOY_ID="$DEPLOY_ID" TOS_ROOT="$PWD" bash "$WORK/deploy/apply-server-update.sh"
```

北京部署更新 `tms-backend`、`tms-frontend`、`tms-identity-service` 和 `app-version.json` 等应用内容，保留北京服务器侧 `docker-compose.tos.yml`、Dockerfile、Nginx、`authelia/` 和私有配置。首次应用新版标准包前，必须按 `deploy/tos-identity/README.md` 完成 Compose/Nginx/Redis/SMTP/HTTPS 接入，并为部署进程设置三个公开 URL 环境变量；缺少 `tos-identity` 或公开入口仍返回 Authelia/重定向时，应用脚本会失败且不报告成功。

## 回滚

如果重建失败或页面异常，使用本次部署记录的 `DEPLOY_ID` 回滚。若本次同时进行了首次 Java
登录切换，应先按切换前 Compose 停止当前 `tos-identity`，再用备份恢复服务器私有
Nginx/Compose 配置并执行 `nginx -t` 和 reload；恢复旧入口时可以重新启用旧前端所需的
Authelia 规则，但不得删除 `tos_identity` 数据库，也不得重新注入
`TOS_IDENTITY_BOOTSTRAP_*`。然后执行应用源码回滚：

```bash
cd ~/TOS

SERVICES=(tos-backend tos-frontend)
if sudo docker compose -f docker-compose.tos.yml config --services | grep -Fxq tos-identity; then
  SERVICES+=(tos-identity)
fi
sudo docker compose -f docker-compose.tos.yml stop "${SERVICES[@]}"

mv tms-backend "tms-backend.failed.$DEPLOY_ID"
mv tms-frontend "tms-frontend.failed.$DEPLOY_ID"
mv "backups/tms-backend.$DEPLOY_ID" tms-backend
mv "backups/tms-frontend.$DEPLOY_ID" tms-frontend
if [ -d "backups/tms-identity-service.$DEPLOY_ID" ]; then
  if [ -d tms-identity-service ]; then
    mv tms-identity-service "tms-identity-service.failed.$DEPLOY_ID"
  fi
  mv "backups/tms-identity-service.$DEPLOY_ID" tms-identity-service
else
  echo "No previous identity source backup; keep the staged source and roll back its private Compose/Nginx entry only."
fi
if [ -f "backups/app-version.$DEPLOY_ID.json" ]; then
  cp -a "backups/app-version.$DEPLOY_ID.json" app-version.json
fi

sudo docker compose -f docker-compose.tos.yml build --no-cache "${SERVICES[@]}"
sudo docker compose -f docker-compose.tos.yml up -d "${SERVICES[@]}"
sudo docker compose -f docker-compose.tos.yml ps
```

如果切换前 Compose 没有 `tos-identity`，恢复 Compose 后 `SERVICES` 不会包含它；首次接入留下的
身份服务源码可以保留用于排障，容器应停止，数据库继续保留。若切换前已经启用身份服务，上述
流程会恢复 `backups/tms-identity-service.<DEPLOY_ID>` 并一起重建。回滚后再次执行四类 TOS 路径
验收，确认实际入口与恢复后的认证方案一致。

如果执行过整目录备份，也可以在停服务后恢复 `~/TOS.backup.full.<STAMP>`，但恢复前必须确认目标路径和备份路径，避免覆盖错误目录。

回滚记录使用 `docs/templates/rollback-record.md`。

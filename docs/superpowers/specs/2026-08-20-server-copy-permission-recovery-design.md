# 服务器部署文件所有权兼容修复设计

## 背景

`v1.0.0-beta.3.157` 在公司服务器执行 `deploy-tos` 时，标准更新包生成成功，但应用阶段在覆盖 `tms-frontend/index.html` 时失败：

```text
cp: preserving times for 'tms-frontend/index.html': Operation not permitted
```

服务器证据表明，`tms-frontend` 目录属于部署用户 `obito_li`，但六个前端顶层工程文件历史上属于 `root:root`。部署脚本以普通用户执行 `cp -a` 原位覆盖这些文件；文件内容可因宽松权限被写入，但部署用户不能为 root 所有文件恢复源时间戳，因此复制在写入后失败。

失败时 Docker 镜像尚未重建，运行中的前后端仍为 `1.0.0-beta.3.143`。本次部署目录已使用 `deployId=20260820025312` 的备份恢复，失败态目录保留用于审计。

## 目标

- 让标准服务器更新脚本兼容目标顶层文件由 `root` 或其他用户所有的历史部署目录。
- 保持“先完整备份、再替换应用文件、最后重建和验证”的现有事务边界。
- 只替换更新包明确负责的应用文件，不修改服务器专用 Dockerfile、Nginx、Compose、Authelia 或私有配置。
- 为此次故障增加自动化回归约束，并在真实 Linux 服务器完成集成验证。

## 非目标

- 不批量 `chown` 服务器部署目录。
- 不改变 Docker 服务、网络、volume 或服务器私有环境变量。
- 不重构服务器发布包格式或备份目录结构。
- 不清理本次失败态目录；清理需要单独确认。

## 方案比较

### 方案 1：复制前删除显式目标文件（采用）

在现有备份完成后，使用固定白名单删除即将由更新包重新创建的顶层应用文件，再执行原有 `cp -a`。删除依赖父目录写权限，不要求部署用户拥有旧文件，也不会要求提升权限。

优点：行为明确、兼容常见 POSIX 工具、删除范围可审计。缺点：文件白名单必须与后续复制清单同步维护。

### 方案 2：使用 `cp --remove-destination -a`

让 GNU `cp` 在复制时先 unlink 目标文件。实现更短，但依赖 GNU 专属参数，复制意图不如显式清单直观。

### 方案 3：部署前执行 `sudo chown`

把部署目录统一改为部署用户所有。该方案扩大权限变更范围，并可能覆盖服务器维护人员设置的所有权边界，因此不采用。

## 详细设计

### 备份与替换顺序

`scripts/server/apply-server-update.sh` 继续按以下顺序执行：

1. 校验 manifest 和包内前后端目录。
2. 创建 `tms-backend`、`tms-frontend` 和 `app-version.json` 备份。
3. 删除部署包负责的目录和显式顶层文件。
4. 从包内复制新的前后端源码、前端构建产物和版本文件。
5. 重建并启动 `tos-backend`、`tos-frontend`。
6. 验证本地端口和版本，随后同步发布记录并归档更新包。

只有第 2 步成功后才能进入第 3 步，确保任何被删除的旧文件都有本次 `DEPLOY_ID` 对应备份。

### 删除白名单

后端只删除并重建以下顶层文件：

- `tms-backend/app_version.py`
- `tms-backend/main.py`
- `tms-backend/backend_launcher.py`
- `tms-backend/requirements.txt`

前端只删除并重建以下顶层文件：

- `tms-frontend/index.html`
- `tms-frontend/package.json`
- `tms-frontend/package-lock.json`
- `tms-frontend/tsconfig.json`
- `tms-frontend/tsconfig.node.json`
- `tms-frontend/vite.config.ts`

根目录只删除并重建 `app-version.json`。

现有应用目录删除清单保持不变，包括后端 `api`、`data`、`modules`、`scripts`、`templates`、`utils`，以及前端 `src`、`dist`。

### 受保护文件

以下服务器文件不进入删除白名单，也不由更新包覆盖：

- `tms-backend/Dockerfile`
- `tms-frontend/Dockerfile`
- `tms-frontend/nginx.conf`
- `docker-compose.tos.yml`
- `authelia/`
- `.private/`、`.env`、secrets 与服务器专用 compose 扩展

## 错误处理与回滚

- 任一备份、删除或复制命令失败时，脚本通过 `set -euo pipefail` 立即停止，不进入 Docker 重建。
- 失败后沿用 runbook：将当前目录移动为 `*.failed.<DEPLOY_ID>`，再恢复对应备份和版本文件。
- 不自动删除失败目录或备份，便于确认失败点和人工回滚。
- 更新包只有在构建、启动、健康检查和版本同步流程结束后才移动到 `.deploy_uploads/applied/`。

## 测试与验收

### 自动化回归

在 `scripts/engineering/package-server-update.test.mjs` 增加约束：

- 顶层应用文件必须在对应 `cp -a` 之前被显式删除。
- 删除发生在三类备份命令之后。
- Dockerfile、Nginx、Compose 和私有配置不得出现在删除白名单。
- 既有服务器打包、版本、更新记录和部署脚本测试继续通过。

### 验证命令

```text
npm run test:server-package
npm run check
npm run server:package:dry-run
```

### 真实服务器验收

1. 合并并推送 Gitea `main`，等待 semantic-release 生成新版本。
2. 在公司服务器执行 `deploy-tos`。
3. 确认旧的 root 所有前端文件不再阻断复制。
4. 确认 `tos-backend`、`tos-frontend` 运行，前端返回 HTTP 200。
5. 确认根接口与 `/api/release-updates` 返回新版本。
6. 确认 Authelia、身份服务和其他旁路容器未被重建或删除。

## 风险控制

- 白名单遗漏会导致未来新增顶层文件仍可能出现同类问题；自动化测试必须同时锁定删除和复制清单。
- 删除白名单写错会扩大影响，因此只使用固定相对路径，不使用 glob、变量拼接或递归删除顶层目录。
- 本次修复不改变已有目录复制逻辑，控制发布敏感改动范围。

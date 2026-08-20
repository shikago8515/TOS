# Server Copy Permission Recovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让标准服务器更新脚本在部署目录顶层文件属于 `root` 或其他用户时仍能安全替换应用文件，并重新完成服务器发布。

**Architecture:** 保留现有“校验 → 备份 → 替换 → Docker 重建 → 健康检查 → 发布记录同步”的流程，只在完整备份之后、复制之前增加固定文件白名单删除。Node 回归测试锁定备份、删除、复制的顺序和受保护配置边界，真实 Linux 部署作为最终集成验证。

**Tech Stack:** Bash、Node.js `node:test`、PowerShell/Git、Docker Compose、Gitea semantic-release

## Global Constraints

- 只修改 `scripts/server/apply-server-update.sh` 和 `scripts/engineering/package-server-update.test.mjs`，不做无关重构。
- 删除必须发生在 `tms-backend`、`tms-frontend`、`app-version.json` 三类备份完成之后。
- 只删除设计规格列出的 11 个应用顶层文件；不得使用 glob，不得递归删除顶层项目目录。
- 不删除或覆盖服务器专用 Dockerfile、`nginx.conf`、`docker-compose.tos.yml`、`authelia/`、`.private/`、`.env` 或 secrets。
- 保留现有应用目录替换、Docker cache、健康检查、发布记录同步和更新包归档行为。
- 不自动清理 `/home/obito_li/TOS/tms-*.failed.20260820025312`；清理需要用户另行确认。
- 服务器当前已回滚并稳定运行 `1.0.0-beta.3.143`，新发布部署成功前不得声称线上已更新。

---

### Task 1: 锁定备份、删除和复制顺序

**Files:**
- Modify: `scripts/engineering/package-server-update.test.mjs`
- Test: `scripts/engineering/package-server-update.test.mjs`

**Interfaces:**
- Consumes: `scripts/server/apply-server-update.sh` 的 UTF-8 源码文本。
- Produces: 回归测试 `server apply script removes deploy-owned top-level files after backup and before copy`，约束三个删除块及受保护文件边界。

- [ ] **Step 1: 在现有 data-copy 测试之后增加失败回归测试**

```javascript
test('server apply script removes deploy-owned top-level files after backup and before copy', async () => {
  const deployScript = await readFile(new URL('../server/apply-server-update.sh', import.meta.url), 'utf8')
  const backendBackup = 'cp -a tms-backend "backups/tms-backend.$DEPLOY_ID"'
  const frontendBackup = 'cp -a tms-frontend "backups/tms-frontend.$DEPLOY_ID"'
  const versionBackup = 'cp -a app-version.json "backups/app-version.$DEPLOY_ID.json"'
  const backendRemove = [
    'rm -f \\',
    '  tms-backend/app_version.py \\',
    '  tms-backend/main.py \\',
    '  tms-backend/backend_launcher.py \\',
    '  tms-backend/requirements.txt',
  ].join('\n')
  const frontendRemove = [
    'rm -f \\',
    '  tms-frontend/index.html \\',
    '  tms-frontend/package.json \\',
    '  tms-frontend/package-lock.json \\',
    '  tms-frontend/tsconfig.json \\',
    '  tms-frontend/tsconfig.node.json \\',
    '  tms-frontend/vite.config.ts',
  ].join('\n')
  const versionRemove = 'rm -f app-version.json'

  const backendRemoveIndex = deployScript.indexOf(backendRemove)
  const frontendRemoveIndex = deployScript.indexOf(frontendRemove)
  const versionRemoveIndex = deployScript.indexOf(versionRemove)

  assert(backendRemoveIndex > deployScript.indexOf(backendBackup))
  assert(frontendRemoveIndex > deployScript.indexOf(frontendBackup))
  assert(versionRemoveIndex > deployScript.indexOf(versionBackup))
  assert(backendRemoveIndex < deployScript.indexOf('cp -a "$SRC/tms-backend/app_version.py" tms-backend/'))
  assert(frontendRemoveIndex < deployScript.indexOf('cp -a "$SRC/tms-frontend/index.html" tms-frontend/'))
  assert(versionRemoveIndex < deployScript.indexOf('cp -a "$SRC/app-version.json" ./'))

  assert.doesNotMatch(deployScript, /rm[^\n]*(Dockerfile|nginx\.conf|docker-compose\.tos\.yml|authelia|\.private|\.env|secrets)/)
})
```

- [ ] **Step 2: 运行专项测试并确认 RED 原因正确**

Run:

```text
npm run test:server-package
```

Expected: 新测试失败，`backendRemoveIndex`、`frontendRemoveIndex` 或 `versionRemoveIndex` 为 `-1`；既有测试继续通过。失败必须来自删除块尚不存在，而不是语法、路径或换行错误。

- [ ] **Step 3: 暂不提交，进入 Task 2 完成同一个 TDD 周期**

---

### Task 2: 最小实现显式文件替换

**Files:**
- Modify: `scripts/server/apply-server-update.sh:38-67`
- Test: `scripts/engineering/package-server-update.test.mjs`

**Interfaces:**
- Consumes: Task 1 定义的三个精确删除块。
- Produces: 在备份之后解除旧文件所有权约束的部署脚本；后续 `cp -a` 会在部署用户可写的父目录中新建目标文件。

- [ ] **Step 1: 在后端目录删除之后、后端文件复制之前加入后端文件白名单**

```bash
rm -rf tms-backend/api tms-backend/data tms-backend/modules tms-backend/scripts tms-backend/templates tms-backend/utils
rm -f \
  tms-backend/app_version.py \
  tms-backend/main.py \
  tms-backend/backend_launcher.py \
  tms-backend/requirements.txt
```

- [ ] **Step 2: 在前端目录删除之后、前端文件复制之前加入前端文件白名单**

```bash
rm -rf tms-frontend/src tms-frontend/dist
rm -f \
  tms-frontend/index.html \
  tms-frontend/package.json \
  tms-frontend/package-lock.json \
  tms-frontend/tsconfig.json \
  tms-frontend/tsconfig.node.json \
  tms-frontend/vite.config.ts
```

- [ ] **Step 3: 在根版本文件复制之前删除旧版本文件**

```bash
rm -f app-version.json
cp -a "$SRC/app-version.json" ./
```

- [ ] **Step 4: 运行专项测试并确认 GREEN**

Run:

```text
npm run test:server-package
```

Expected: Windows 上 20 项全部通过；缺少 PowerShell 的 Linux 上 19 项通过、1 项按条件跳过、0 失败。

- [ ] **Step 5: 检查 Bash 语法、diff 和受保护路径**

Run:

```text
bash -n scripts/server/apply-server-update.sh
git diff --check
git diff -- scripts/server/apply-server-update.sh scripts/engineering/package-server-update.test.mjs
```

Expected: Bash 语法和 whitespace 检查退出码均为 0；diff 只有测试和三个固定删除块，受保护文件未进入任何删除命令。

- [ ] **Step 6: 提交 TDD 修复**

```text
git add -- scripts/server/apply-server-update.sh scripts/engineering/package-server-update.test.mjs
git commit -m "fix: 兼容不同所有者的服务器部署文件"
```

---

### Task 3: 完整验证发布敏感改动

**Files:**
- Verify: `scripts/server/apply-server-update.sh`
- Verify: `scripts/engineering/package-server-update.test.mjs`
- Verify: `docs/superpowers/specs/2026-08-20-server-copy-permission-recovery-design.md`
- Verify: `docs/superpowers/plans/2026-08-20-server-copy-permission-recovery.md`

**Interfaces:**
- Consumes: Task 2 的提交。
- Produces: 可合并、可发布的洁净功能分支和新鲜验证证据。

- [ ] **Step 1: 运行完整仓库检查**

Run:

```text
npm run check
```

Expected: 退出码 0；前端 lint/typecheck/test/build、后端 unittest、Electron test 和工程脚本测试全部通过，平台前置条件测试只允许已有的明确 skip。

- [ ] **Step 2: 运行服务器发布专项检查**

Run:

```text
npm run server:package:dry-run
```

Expected: `version` 与当前分支产品版本一致，`gitBranch` 为 `codex/fix-server-copy-permissions`，包内路径只包含可部署文件，命令退出码 0。

- [ ] **Step 3: 核对提交范围与工作区**

Run:

```text
git status --short --branch
git diff --check main...HEAD
git diff --stat main...HEAD
git log --oneline main..HEAD
```

Expected: 工作区无未提交改动；差异只包含规格、计划、测试和部署脚本。

---

### Task 4: 合并、发布并同步新版本

**Files:**
- Generated by semantic-release: `app-version.json`、`CHANGELOG.md`、前后端版本和发布记录文件。

**Interfaces:**
- Consumes: Task 3 的绿灯功能分支。
- Produces: Gitea `main` 上的新 `fix:` 发布版本和 tag。

- [ ] **Step 1: 推送功能分支**

```text
git push -u gitea codex/fix-server-copy-permissions
```

- [ ] **Step 2: 在本地 `main` 非快进合并并推送**

执行前必须在主工作区运行 `git status --short --branch`，确认六份用户未跟踪文档仍未进入提交。

```text
git merge --no-ff codex/fix-server-copy-permissions -m "chore: 合并服务器部署文件权限修复"
npm run check
git push gitea main
```

Expected: 合并后完整检查退出码 0，Gitea 接受 `main` 推送。

- [ ] **Step 3: 等待 Gitea Actions 和 semantic-release**

通过只读远端引用轮询确认 `main` 从合并提交移动到新的 `chore(release): v*` 提交，并出现同 SHA 的新 tag。不得根据发布记录排序猜测版本。

- [ ] **Step 4: 快进本地 `main` 并验证版本链路**

```text
git fetch gitea main --tags
git merge --ff-only gitea/main
npm run test:version
npm run release:updates:check-local
npm run server:package:dry-run
npm run dev:backend:restart
npm run check:backend-version
```

Expected: 所有命令退出码 0；本地根接口和 `/api/release-updates` 返回新版本。

---

### Task 5: 在公司服务器重新部署并验证

**Files:**
- Remote source: `/home/obito_li/TOS-source`
- Remote deployment: `/home/obito_li/TOS`
- Remote wrapper: `/home/obito_li/server-scripts/deploy-tos.sh`

**Interfaces:**
- Consumes: Task 4 发布后的 Gitea `main`。
- Produces: 公司服务器前后端运行新版本；失败时保留可恢复备份和失败目录。

- [ ] **Step 1: 只读预检服务器状态**

确认 `TOS-source` 干净、部署 wrapper 可执行、当前根接口仍返回 `.143`，并记录新 `DEPLOY_ID`。不得删除 `tms-backend.failed.20260820025312` 或 `tms-frontend.failed.20260820025312`。

- [ ] **Step 2: 执行默认部署 wrapper**

```text
ssh -o BatchMode=yes -o ServerAliveInterval=20 -o ServerAliveCountMax=6 tos-own '$HOME/server-scripts/deploy-tos.sh'
```

Expected: Linux `test:server-package` 对 PowerShell 边界测试按条件 skip；复制 root 所有旧前端文件时不再出现 `preserving times`；脚本完成 Docker build、up、健康检查、发布记录同步并输出 `Applied TOS server update <version>`。

- [ ] **Step 3: 独立验证容器、版本和前端**

```text
cd /home/obito_li/TOS
sudo docker compose -f docker-compose.tos.yml ps tos-backend tos-frontend
curl -fsS http://127.0.0.1:18000/
curl -fsS http://127.0.0.1:18000/api/release-updates
curl -fsSI http://127.0.0.1:18080/
```

Expected: 两个容器运行；根接口和发布记录顶层版本等于新 tag；前端 HTTP 200。

- [ ] **Step 4: 确认旁路服务未受影响**

检查 Authelia、身份服务、Cloudreve 和 run-observer 容器仍运行；不执行 `--remove-orphans`，不重建或删除这些服务。

- [ ] **Step 5: 如果应用阶段再次失败，立即按新 `DEPLOY_ID` 回滚**

仅在确认新备份目录完整后，将当前前后端目录移动为 `*.failed.<DEPLOY_ID>`，恢复 `backups/tms-*.<DEPLOY_ID>` 和 `backups/app-version.<DEPLOY_ID>.json`，重新启动两个应用容器并验证旧版本。保留失败目录，不使用 `rm -rf` 清理生产数据。

---

### Task 6: 最终交付记录

**Files:**
- No production file changes.

**Interfaces:**
- Consumes: Task 5 的服务器验证结果。
- Produces: 可核验的提交、版本、部署 ID、测试和剩余清理项摘要。

- [ ] **Step 1: 报告完成证据**

报告以下信息：功能提交、合并提交、发布提交和 tag；`npm run check`、服务器包测试与版本检查结果；服务器 `DEPLOY_ID`；前后端容器和接口状态。

- [ ] **Step 2: 明确保留项**

说明六份主工作区用户文档未提交；功能分支和工作区未删除；两组 `*.failed.<DEPLOY_ID>` 目录仍保留，后续清理必须得到用户明确授权。

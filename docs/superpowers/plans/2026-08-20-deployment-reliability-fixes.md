# Deployment Reliability Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让标准北京部署入口稳定兼容 Windows PowerShell 5.1，并让部署后的版本记录与公告携带服务器私有令牌成功写入。

**Architecture:** 保持现有 Node → PowerShell → SSH → Bash → Docker Compose 链路。PowerShell 临时文件改用无模块依赖的 .NET API；服务器令牌由私有 `.env` 注入后端容器，部署脚本在服务器本机从已启动容器读取到内存后调用现有 FastAPI upsert 接口。

**Tech Stack:** Node.js test runner、PowerShell 5.1/7、Bash、Docker Compose、FastAPI、Gitea。

## Global Constraints

- 令牌值不得进入仓库、日志、命令参数、remote URL 或最终报告。
- 不修改数据库 schema、API 路径、Header 名称和产品版本。
- 服务器 `.env` 保持 `600` 权限，修改前备份 `.env` 与 `docker-compose.tos.yml`。
- 两个修复分别提交，服务器私有配置不提交 Git。
- 当前主工作区的 6 份未跟踪计划/设计文档不得进入提交。

---

### Task 1: 修复 PowerShell 临时文件兼容性

**Files:**
- Modify: `scripts/engineering/package-server-update.test.mjs`
- Modify: `scripts/server/deploy-beijing-from-local.ps1.txt`
- Modify: `scripts/server/run-deploy-beijing-from-local.mjs`

**Interfaces:**
- Consumes: `New-Utf8NoBomTemporaryFile -InputText <string>`。
- Produces: 仍返回具有 `FullName` 的 `FileInfo`，调用方无需变化。

- [ ] **Step 1: 写失败测试**

将现有 `New-TemporaryFile` 断言替换为：

```js
assert.match(deployScript, /\[System\.IO\.Path\]::GetTempFileName\(\)/)
assert.doesNotMatch(deployScript, /New-TemporaryFile/)
```

- [ ] **Step 2: 验证 RED**

Run: `npm run test:server-package`

Expected: FAIL，因为当前脚本仍包含 `New-TemporaryFile` 且没有 `GetTempFileName()`。

- [ ] **Step 3: 写最小实现**

```powershell
$inputFilePath = [System.IO.Path]::GetTempFileName()
$inputFile = Get-Item -LiteralPath $inputFilePath
$utf8NoBom = New-Object System.Text.UTF8Encoding -ArgumentList $false
[System.IO.File]::WriteAllText($inputFile.FullName, $normalizedInputText, $utf8NoBom)
return $inputFile
```

- [ ] **Step 4: 验证 GREEN 与真实进程边界**

Run: `npm run test:server-package`

Expected: 15 tests PASS。

Run a Node child process that starts `powershell.exe` and evaluates `[System.IO.Path]::GetTempFileName()`，随后删除该临时文件。

Expected: exit `0`，stderr 为空。

- [ ] **Step 5: 提交**

```bash
git add scripts/engineering/package-server-update.test.mjs scripts/server/deploy-beijing-from-local.ps1.txt scripts/server/run-deploy-beijing-from-local.mjs
git commit -m "fix: 修复北京部署脚本兼容性"
```

### Task 2: 修复发布记录与公告令牌同步

**Files:**
- Modify: `scripts/engineering/package-server-update.test.mjs`
- Modify: `scripts/server/apply-server-update.sh`
- Modify: `docs/server-deployment-runbook.md`
- Modify: `docs/engineering-entrypoints.md`

**Interfaces:**
- Consumes: 后端容器环境变量 `TOS_RELEASE_UPDATE_WRITE_TOKEN`。
- Produces: shell 变量 `TOS_RELEASE_UPDATE_WRITE_TOKEN`，仅供现有两个 curl Header 使用。

- [ ] **Step 1: 写失败测试**

为服务器应用脚本增加以下契约断言：

```js
assert.match(deployScript, /function load_release_update_write_token|load_release_update_write_token\(\)/)
assert.match(deployScript, /docker exec tos-backend printenv TOS_RELEASE_UPDATE_WRITE_TOKEN/)
assert.match(deployScript, /release update write token is not configured/)
```

同时断言令牌加载发生在 `wait_for_command "backend API"` 之后、`sync_release_update_record` 调用之前。

- [ ] **Step 2: 验证 RED**

Run: `npm run test:server-package`

Expected: FAIL，因为当前脚本不会从后端容器读取令牌。

- [ ] **Step 3: 写最小实现**

在后端健康检查后添加：

```bash
load_release_update_write_token() {
  if [ -n "${TOS_RELEASE_UPDATE_WRITE_TOKEN:-}" ]; then
    return 0
  fi

  local container_token=""
  if container_token="$(sudo docker exec tos-backend printenv TOS_RELEASE_UPDATE_WRITE_TOKEN 2>/dev/null)"; then
    TOS_RELEASE_UPDATE_WRITE_TOKEN="$container_token"
  fi
}

load_release_update_write_token
```

两个同步函数在变量仍为空时返回 `0` 并输出不含秘密的配置警告，不再发送必然返回 `503` 的 POST。

- [ ] **Step 4: 更新运行文档**

记录以下事实：服务器 `.env` 必须配置该变量、`docker-compose.tos.yml` 必须注入 `tos-backend`、部署脚本只从容器读取且不打印令牌、配置缺失时元数据同步仍为非阻断警告。

- [ ] **Step 5: 验证 GREEN**

Run: `npm run test:server-package`

Expected: all tests PASS。

Run: `npm run server:package:dry-run`

Expected: exit `0`，manifest 仍包含 `releaseUpdateRecord` 与 `releaseAnnouncement`。

- [ ] **Step 6: 提交**

```bash
git add scripts/engineering/package-server-update.test.mjs scripts/server/apply-server-update.sh docs/server-deployment-runbook.md docs/engineering-entrypoints.md
git commit -m "fix: 修复发布记录同步令牌配置"
```

### Task 3: 全量验证、合并与推送

**Files:**
- Verify only.

**Interfaces:**
- Consumes: Tasks 1-2 commits。
- Produces: 通过门禁且已推送的 Gitea `main`。

- [ ] **Step 1: 运行全量门禁**

Run: `npm run check`

Expected: frontend、backend、Electron 和版本/发布脚本检查均无失败；平台前置不足的既有 skip 可保留。

- [ ] **Step 2: 推送功能分支并快进合并**

先运行 `git status --short --branch`，再推送 `codex/fix-deployment-reliability`。在主工作区暂存 6 份未跟踪文档到仓库外，执行 `git merge --ff-only codex/fix-deployment-reliability` 并推送 `gitea/main`。

- [ ] **Step 3: 合并后复核**

Run: `npm run test:server-package`

Expected: all tests PASS，`git rev-parse HEAD` 与 `git rev-parse gitea/main` 一致。

### Task 4: 配置服务器私有令牌并重新部署

**Files:**
- Server private: `/home/tosadmin/TOS/.env`
- Server private: `/home/tosadmin/TOS/docker-compose.tos.yml`

**Interfaces:**
- Consumes: 随机 64 位十六进制令牌，仅在服务器生成。
- Produces: 后端容器可读取同名环境变量，宿主部署脚本可从容器内存取得令牌。

- [ ] **Step 1: 创建可恢复备份**

在服务器生成部署时间戳，将 `.env` 与 `docker-compose.tos.yml` 复制为同目录带时间戳的备份；验证源路径均位于 `/home/tosadmin/TOS`。

- [ ] **Step 2: 安全写入服务器配置**

在服务器执行 `openssl rand -hex 32`，仅通过 shell 变量写入 `.env`，删除旧同名键并保持权限 `600`。在 `tos-backend.environment` 中增加：

```yaml
TOS_RELEASE_UPDATE_WRITE_TOKEN: ${TOS_RELEASE_UPDATE_WRITE_TOKEN}
```

不得输出 Compose 展开结果或令牌值。

- [ ] **Step 3: 验证配置结构**

Run on server: `docker compose -f docker-compose.tos.yml config --quiet`

Expected: exit `0`。只输出令牌为 `SET/UNSET` 的状态，预期 `.env` 和容器配置均为 `SET`。

- [ ] **Step 4: 使用标准入口部署**

Run: `npm run server:deploy:beijing`

Expected: 使用 Windows PowerShell 5.1 包装器成功完成；日志不再出现 release record/announcement 的 `503`。

- [ ] **Step 5: 线上验收与回滚点**

验证两个容器为 `Up`、后端根接口版本正确、代理健康接口 `200`、release record 与 announcement GET 均包含当前版本。如配置或重建失败，恢复两个带时间戳备份并重新创建 `tos-backend`。

### Task 5: 恢复本地文档并交付

**Files:**
- Restore only: 主工作区原有 6 份未跟踪计划/设计文档。

**Interfaces:**
- Consumes: 仓库外暂存文档。
- Produces: 文档原路径与原大小恢复，主分支仅保留这些已知未跟踪文件。

- [ ] **Step 1: 恢复并核验文档**

逐文件使用绝对路径移动回原目录，校验 6 个文件均存在且大小未变。

- [ ] **Step 2: 最终状态检查**

Run: `git status --short --branch`

Expected: `main...gitea/main` 同步，仅列出这 6 份已知未跟踪文档。

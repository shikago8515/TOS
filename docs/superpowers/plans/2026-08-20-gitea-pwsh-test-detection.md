# Gitea PowerShell Test Runtime Detection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让服务器打包测试在缺少 PowerShell 的 Linux Gitea runner 上明确跳过仅 PowerShell 可执行的边界用例，同时继续执行其余检查并允许 `semantic-release` 运行。

**Architecture:** 在现有 Node test 文件中增加一个可注入命令探测器的 PowerShell 运行时解析函数。边界测试找到解释器时保持原有真实执行路径；找不到时通过 Node test context 记录明确的 `skip`，不修改生产部署脚本或 CI 系统依赖。

**Tech Stack:** Node.js `node:test`、`node:child_process`、Gitea Actions、PowerShell 5.1/PowerShell 7。

## Global Constraints

- 仅修改 `scripts/engineering/package-server-update.test.mjs` 的测试运行时选择逻辑。
- Windows 依次探测 `pwsh.exe`、`powershell.exe`；非 Windows 仅探测 `pwsh`。
- 只有解释器不存在时允许跳过；解释器存在后的脚本解析、编码、换行或清理错误仍必须失败。
- 不修改 `.gitea/workflows/tos-check.yml`、北京部署入口、发布令牌或服务器配置。
- 不暂存或提交现有 6 份 `2026-08-19` 未跟踪规划文档。

---

## File Map

- Modify/Test: `scripts/engineering/package-server-update.test.mjs` — 解析可用 PowerShell 命令、覆盖候选优先级，并控制边界测试执行或跳过。
- Existing reference: `scripts/server/run-deploy-beijing-from-local.mjs` — Windows 部署入口当前的 `pwsh.exe` 到 `powershell.exe` 回退顺序；本任务不修改。
- Existing CI: `.gitea/workflows/tos-check.yml` — Linux runner 运行 `npm run check`；本任务不修改。

### Task 1: 让 PowerShell 边界测试识别运行时能力

**Files:**
- Modify: `scripts/engineering/package-server-update.test.mjs:1-12`
- Modify: `scripts/engineering/package-server-update.test.mjs:195-258`
- Test: `scripts/engineering/package-server-update.test.mjs`

**Interfaces:**
- Produces: `resolvePowerShellCommand({ platform, commandAvailable }): string | null`
- Consumes: `spawnSync(command, ['-NoProfile', '-NonInteractive', '-Command', '$null'], { stdio: 'ignore' })`

- [ ] **Step 1: 添加运行时解析的失败测试**

在现有边界测试之前新增：

```js
test('PowerShell runtime resolution returns null when pwsh is unavailable on Linux', () => {
  const powershell = resolvePowerShellCommand({
    platform: 'linux',
    commandAvailable: () => false,
  })

  assert.equal(powershell, null)
})

test('PowerShell runtime resolution prefers pwsh and falls back on Windows', () => {
  assert.equal(resolvePowerShellCommand({
    platform: 'win32',
    commandAvailable: (command) => command === 'pwsh.exe',
  }), 'pwsh.exe')
  assert.equal(resolvePowerShellCommand({
    platform: 'win32',
    commandAvailable: (command) => command === 'powershell.exe',
  }), 'powershell.exe')
})
```

- [ ] **Step 2: 运行专项测试并确认 RED**

Run:

```powershell
npm run test:server-package
```

Expected: 新增用例以 `ReferenceError: resolvePowerShellCommand is not defined` 失败；原有 Windows 边界测试仍可运行。

- [ ] **Step 3: 实现最小运行时探测**

把导入改为：

```js
import { execFile, spawnSync } from 'node:child_process'
```

在 `execFileAsync` 后新增：

```js
function isCommandAvailable(command) {
  const probe = spawnSync(
    command,
    ['-NoProfile', '-NonInteractive', '-Command', '$null'],
    { stdio: 'ignore' },
  )
  return probe.status === 0 && !probe.error
}

function resolvePowerShellCommand({
  platform = process.platform,
  commandAvailable = isCommandAvailable,
} = {}) {
  const candidates = platform === 'win32'
    ? ['pwsh.exe', 'powershell.exe']
    : ['pwsh']
  return candidates.find((command) => commandAvailable(command)) ?? null
}
```

- [ ] **Step 4: 让边界测试在缺少解释器时明确跳过**

将用例回调改为接收 `testContext`，并在构造 `runtimeCheck` 前解析运行时：

```js
test('Beijing deployment temp files work through the Node to PowerShell boundary', async (testContext) => {
  const powershell = resolvePowerShellCommand()
  if (!powershell) {
    testContext.skip('PowerShell runtime is not available on this platform.')
    return
  }

  const deployScriptPath = fileURLToPath(
    new URL('../server/deploy-beijing-from-local.ps1.txt', import.meta.url),
  )
```

删除原有：

```js
const powershell = process.platform === 'win32' ? 'powershell.exe' : 'pwsh'
```

- [ ] **Step 5: 运行专项测试并确认 GREEN**

Run:

```powershell
npm run test:server-package
```

Expected on Windows: 所有用例通过，边界测试实际输出 `TEMP_FILE_OK` 后通过，没有跳过。

- [ ] **Step 6: 检查差异并提交单一修复**

```powershell
git status --short --branch
git diff --check
git diff -- scripts/engineering/package-server-update.test.mjs
git add -- scripts/engineering/package-server-update.test.mjs
git commit -m "test: 兼容缺少PowerShell的Gitea运行器"
```

Expected: 提交仅包含 `scripts/engineering/package-server-update.test.mjs`。

### Task 2: 验证、合并并触发 Gitea 重跑

**Files:**
- Verify only: repository-wide checks
- Git integration: `codex/fix-gitea-pwsh-test` → `main`

**Interfaces:**
- Consumes: Task 1 的能力感知边界测试。
- Produces: Gitea `main` 上的新提交和重新触发的 `tos-check` 工作流。

- [ ] **Step 1: 运行全量仓库检查**

Run:

```powershell
npm run check
```

Expected: 命令退出码为 `0`；服务器打包测试、前端、后端和 Electron 检查均无失败。

- [ ] **Step 2: 确认提交边界并推送功能分支**

```powershell
git status --short --branch
git log -3 --oneline --decorate
git push -u gitea codex/fix-gitea-pwsh-test
```

Expected: 工作区只剩原有 6 份未跟踪规划文档，功能分支成功推送。

- [ ] **Step 3: 合并到本地 main 并推送**

```powershell
git status --short --branch
git switch main
git merge --no-ff codex/fix-gitea-pwsh-test -m "chore: 合并Gitea PowerShell测试兼容修复"
git push gitea main
```

Expected: `gitea/main` 包含规格、实施计划和测试修复；推送触发 `tos-check`。

- [ ] **Step 4: 核对远端工作流结果**

在 Gitea `工作流` 页面打开最新 `main` 运行，确认：

```text
Full repository checks: success
Beijing deployment temp files work through the Node to PowerShell boundary: skipped
Semantic release: executed
```

若工作流成功，运行：

```powershell
git ls-remote --tags gitea refs/tags/v1.0.0-beta.3.157
```

Expected: 返回 `refs/tags/v1.0.0-beta.3.157`；若没有返回，先核对工作流中的 `Semantic release` 步骤，不重复部署旧版本。

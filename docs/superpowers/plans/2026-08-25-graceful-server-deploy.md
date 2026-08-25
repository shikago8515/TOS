# TOS Graceful Server Deploy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为标准服务器包增加 backend/frontend 桥接式蓝绿发布，使测试服务器部署全过程公开 portal 与只读 backend 探针不出现 5xx，并在任一步失败时保持或恢复健康实例。

**Architecture:** 保留现有 Compose 正式服务和 `18000/18080` 端口，临时在 `18001/18081` 启动本次镜像的候选实例。主机 Nginx 通过稳定 upstream 名称在正式和候选端口之间原子切换；脚本验证镜像、健康、公开入口和活动连接后才替换正式实例，最终切回正式端口并清理候选实例。

**Tech Stack:** Bash 5、Docker Engine 29、Docker Compose 5、Nginx、Python 3 标准库、Node.js `node:test`、PowerShell/SSH 测试服务器编排。

## Global Constraints

- 全程只修改 `codex/graceful-server-deploy` 分支和隔离工作树。
- 本次只部署 `tos-own`；不得连接、修改或重启北京服务器。
- 不修改业务 API、认证契约、数据库结构和业务处理逻辑。
- 候选端口固定为 loopback backend `18001`、frontend `18081`；正式端口保持 `18000/18080`。
- 不对非幂等 POST 启用 Nginx 自动重试。
- `TOS_GRACEFUL_DRAIN_TIMEOUT_SECONDS` 默认 `3600`，只接受 `60..7200`。
- upstream 文件固定为 `/etc/nginx/conf.d/tos-active-upstreams.conf`，必须是 `root:root` mode `0644` 的普通文件。
- 状态文件固定为 `$TOS_ROOT/.deploy_uploads/graceful-state.json`，必须是部署用户所有 mode `0600` 的普通文件，且不得包含环境值、凭据、URL query 或业务数据。
- graceful 模式只能由 `TOS_GRACEFUL_DEPLOY_ENABLED=1` 显式开启；未开启时保持当前部署行为兼容。
- 蓝绿发布只允许数据结构和文件格式向后兼容的版本；破坏性迁移继续使用单独维护窗口。
- 不提交服务器私有 Nginx/Compose、域名、Token、Cookie、密码或连接串。

---

## File Map

- Create `scripts/server/graceful-deploy-lib.sh`: 无副作用加载的 Bash 函数库，负责配置验证、锁、状态、候选生命周期、upstream 切换、探针和排空。
- Create `scripts/server/configure-graceful-upstreams.sh`: 测试服务器一次性 Nginx 接入；默认 dry-run，`--apply` 时备份、改写、`nginx -t` 和 reload。
- Create `deploy/nginx/tos-active-upstreams.conf.example`: 仅包含正式端口的非敏感 upstream 模板。
- Modify `scripts/server/apply-server-update.sh`: source 函数库并把 backend/frontend 直接 recreate 替换为 graceful 状态机；关闭开关时保留旧路径。
- Modify `scripts/server/deploy-gitea-main.sh`: 验证并向包内应用脚本传递 graceful 开关和数值配置，不改变 Gitea/标准包入口。
- Modify `scripts/engineering/package-server-update.mjs`: 将两个 helper 和 Nginx 模板以 LF 形式打入 `deploy/`。
- Modify `scripts/engineering/package-server-update.test.mjs`: 复用现有 Linux Bash fixture，覆盖配置器、函数库、应用状态机和包内容。
- Modify `README.md`, `docs/server-deployment-runbook.md`, `docs/tos-ai-workflow.md`, `docs/engineering-entrypoints.md`: 同步开关、一次性接入、正常部署、失败恢复和验收命令。

---

### Task 1: Nginx active-upstream 一次性接入

**Files:**

- Create: `deploy/nginx/tos-active-upstreams.conf.example`
- Create: `scripts/server/configure-graceful-upstreams.sh`
- Test: `scripts/engineering/package-server-update.test.mjs`

**Interfaces:**

- Consumes: CLI `--site-file ABSOLUTE_PATH`, optional `--upstream-file ABSOLUTE_PATH`, optional `--apply`.
- Produces: exit `0` 的 dry-run 报告；应用时生成 `tos_backend_active`/`tos_frontend_active` upstream，并把目标站点中批准的 `http://127.0.0.1:18000` 与 `http://127.0.0.1:18080` origin 改为 upstream 名称。
- Guarantees: 不修改 `18089` identity、`15212` Cloudreve 或其他站点；任何 symlink、相对路径、零匹配、残留旧 origin、`nginx -t` 失败均 fail closed。

- [ ] **Step 1: 添加配置器失败测试**

在 `package-server-update.test.mjs` 增加测试，先要求不存在的脚本和模板：

```js
test('graceful upstream configurator is dry-run by default and rewrites only approved TOS origins', async (t) => {
  const fixture = await createGracefulNginxFixture(t)
  const result = runLinuxBehavior(fixture, [
    '--site-file', fixture.siteFile,
    '--upstream-file', fixture.upstreamFile,
  ])

  assert.equal(result.status, 0)
  assert.match(result.stdout, /dry-run/)
  assert.equal(await readFile(fixture.siteFile, 'utf8'), fixture.originalSite)
  assert.equal(existsSync(fixture.upstreamFile), false)
})

test('graceful upstream configurator rejects symlinks and failed nginx validation without mutation', async (t) => {
  const fixture = await createGracefulNginxFixture(t, { nginxExitCode: 1 })
  const result = runLinuxBehavior(fixture, [
    '--apply', '--site-file', fixture.siteFile, '--upstream-file', fixture.upstreamFile,
  ])

  assert.notEqual(result.status, 0)
  assert.equal(await readFile(fixture.siteFile, 'utf8'), fixture.originalSite)
  assert.equal(fixture.events.includes('reload'), false)
})
```

- [ ] **Step 2: 验证 RED**

Run:

```powershell
node --test --test-name-pattern="graceful upstream configurator" scripts/engineering/package-server-update.test.mjs
```

Expected: FAIL because `scripts/server/configure-graceful-upstreams.sh` and the fixture helper do not exist.

- [ ] **Step 3: 实现模板和配置器**

模板内容固定为：

```nginx
upstream tos_backend_active {
    server 127.0.0.1:18000;
}

upstream tos_frontend_active {
    server 127.0.0.1:18080;
}
```

配置器使用 Python 3 标准库完成精确文本转换，并要求 backend/frontend origin 各至少匹配一次：

```bash
python3 - "$SITE_FILE" "$SITE_CANDIDATE" <<'PY'
from pathlib import Path
import sys

source = Path(sys.argv[1]).read_text(encoding="utf-8")
backend_count = source.count("http://127.0.0.1:18000")
frontend_count = source.count("http://127.0.0.1:18080")
if backend_count < 1 or frontend_count < 1:
    raise SystemExit("missing approved TOS upstream origins")
rewritten = source.replace("http://127.0.0.1:18000", "http://tos_backend_active")
rewritten = rewritten.replace("http://127.0.0.1:18080", "http://tos_frontend_active")
if "http://127.0.0.1:18000" in rewritten or "http://127.0.0.1:18080" in rewritten:
    raise SystemExit("legacy TOS upstream origin remains")
Path(sys.argv[2]).write_text(rewritten, encoding="utf-8", newline="\n")
PY
```

`--apply` 的顺序必须是：校验绝对路径和非 symlink → 写同目录候选文件 → 备份到 `/etc/nginx/tos-backups/YYYYMMDDTHHMMSSZ/` mode `0600` → `sudo install` 候选站点与 upstream → `sudo nginx -t` → reload；失败 trap 恢复两个备份并再次 `nginx -t`。

- [ ] **Step 4: 验证 GREEN**

Run the targeted command from Step 2.

Expected: PASS for dry-run, apply, symlink, missing-origin and `nginx -t` rollback cases.

- [ ] **Step 5: 提交 Task 1**

```powershell
git status --short --branch
git add -- deploy/nginx/tos-active-upstreams.conf.example scripts/server/configure-graceful-upstreams.sh scripts/engineering/package-server-update.test.mjs
git commit -m "feat: 添加无中断发布 Nginx 接入"
```

---

### Task 2: Graceful 发布安全原语

**Files:**

- Create: `scripts/server/graceful-deploy-lib.sh`
- Test: `scripts/engineering/package-server-update.test.mjs`

**Interfaces:**

- Produces Bash functions:
  - `graceful_validate_configuration`
  - `graceful_acquire_lock`
  - `graceful_resolve_service_image_id SERVICE OUTPUT_VARIABLE`
  - `graceful_start_candidate SERVICE CONTAINER_NAME HOST_PORT CONTAINER_PORT EXPECTED_IMAGE_ID OUTPUT_VARIABLE`
  - `graceful_verify_backend PORT EXPECTED_VERSION`
  - `graceful_verify_frontend PORT`
  - `graceful_switch_upstreams BACKEND_PORT FRONTEND_PORT`
  - `graceful_wait_for_drain LABEL PORT`
  - `graceful_write_state PHASE BACKEND_PORT FRONTEND_PORT BACKEND_ID FRONTEND_ID BACKEND_IMAGE_ID FRONTEND_IMAGE_ID`
  - `graceful_remove_candidates BACKEND_ID FRONTEND_ID`
- Consumes caller function `docker_compose`; all Docker/Nginx mutations remain visible through this interface for fixture tests.

- [ ] **Step 1: 添加 flag、路径、权限和锁的失败测试**

```js
test('graceful deploy validates every input and locks before side effects', async (t) => {
  const fixture = await createGracefulDeployFixture(t, { lockHeld: true })
  const result = await fixture.run('graceful_validate_configuration; graceful_acquire_lock')

  assert.notEqual(result.status, 0)
  assert.deepEqual(await fixture.events(), ['lock-attempt'])
})

test('graceful deploy accepts only drain timeout 60 through 7200', async (t) => {
  for (const value of ['59', '7201', '+60', '60s', '']) {
    const fixture = await createGracefulDeployFixture(t, { drainTimeout: value })
    assert.notEqual((await fixture.run('graceful_validate_configuration')).status, 0)
  }
})
```

- [ ] **Step 2: 添加 upstream 原子切换和回滚失败测试**

```js
test('graceful upstream switch restores the original file when nginx validation fails', async (t) => {
  const fixture = await createGracefulDeployFixture(t, { nginxTestExitCode: 1 })
  const result = await fixture.run('graceful_switch_upstreams 18001 18081')

  assert.notEqual(result.status, 0)
  assert.equal(await fixture.activePorts(), '18000,18080')
  assert.deepEqual(await fixture.events(), ['render:18001,18081', 'nginx-test', 'restore', 'nginx-test'])
})
```

- [ ] **Step 3: 添加候选 Image ID、健康和状态文件测试**

```js
test('candidate is accepted only when its image id matches the built service image', async (t) => {
  const fixture = await createGracefulDeployFixture(t, { candidateImageId: oldContainerImageId })
  const result = await fixture.run(
    `graceful_start_candidate tos-backend candidate 18001 8000 ${newBuildImageId} candidate_id`,
  )

  assert.notEqual(result.status, 0)
  assert.equal((await fixture.events()).includes('switch'), false)
})
```

- [ ] **Step 4: 添加真实连接排空顺序测试**

fixture 的 fake `ss` 前两次返回一条 `ESTABLISHED`，第三次返回空：

```js
test('drain waits for established connections to reach zero', async (t) => {
  const fixture = await createGracefulDeployFixture(t, { establishedCounts: [1, 1, 0] })
  const result = await fixture.run('graceful_wait_for_drain backend 18000')

  assert.equal(result.status, 0)
  assert.deepEqual(await fixture.events(), ['ss:18000:1', 'sleep:1', 'ss:18000:1', 'sleep:1', 'ss:18000:0'])
})
```

- [ ] **Step 5: 验证 RED**

Run:

```powershell
node --test --test-name-pattern="graceful deploy|candidate|drain" scripts/engineering/package-server-update.test.mjs
```

Expected: FAIL because `graceful-deploy-lib.sh` and the new fixture functions do not exist.

- [ ] **Step 6: 实现最小函数库**

实现时保持加载无副作用，入口处只能定义常量默认值和函数。关键排空循环固定为：

```bash
graceful_wait_for_drain() {
  local label="$1"
  local port="$2"
  local elapsed=0
  while ss -Htn state established "( sport = :$port )" | grep -q .; do
    if [ "$elapsed" -ge "$TOS_GRACEFUL_DRAIN_TIMEOUT_SECONDS" ]; then
      echo "Graceful drain timed out for $label" >&2
      return 1
    fi
    sleep 1
    elapsed=$((elapsed + 1))
  done
}
```

候选启动必须使用固定 loopback publish：

```bash
docker_compose run -d --no-deps \
  --name "$container_name" \
  -p "127.0.0.1:${host_port}:${container_port}" \
  "$service"
```

状态文件由 Python `json.dump` 写入同目录临时文件，`chmod 600` 后 `os.replace`；JSON keys 固定为 `schema`, `deploy_id`, `phase`, `backend_port`, `frontend_port`, `backend_container_id`, `frontend_container_id`, `backend_image_id`, `frontend_image_id`。

- [ ] **Step 7: 验证 GREEN**

Run the targeted command from Step 5.

Expected: PASS; fixture event order exactly matches tests and no raw Docker/Nginx output leaks into assertions.

- [ ] **Step 8: 提交 Task 2**

```powershell
git status --short --branch
git add -- scripts/server/graceful-deploy-lib.sh scripts/engineering/package-server-update.test.mjs
git commit -m "feat: 添加无中断发布安全原语"
```

---

### Task 3: 在标准应用脚本中接入状态机

**Files:**

- Modify: `scripts/server/apply-server-update.sh`
- Modify: `scripts/server/deploy-gitea-main.sh`
- Test: `scripts/engineering/package-server-update.test.mjs`

**Interfaces:**

- `apply-server-update.sh` sources `$SRC/deploy/graceful-deploy-lib.sh` only when `TOS_GRACEFUL_DEPLOY_ENABLED=1`.
- `apply_graceful_frontend_backend_update` owns candidate → switch → drain → formal recreate → switch-back → drain → cleanup flow.
- 切到候选和切回正式实例后都调用现有公开探针，并新增只读 `GET /tos/desktop-api/api/system/config/installer-versions` 探针，要求 HTTP 200、JSON content type 且响应不包含 Authelia HTML。
- Existing persistence validator and FastAPI identity checks remain attached to the formal backend verification。Run Observer 在正式 backend/frontend 就绪后通过 `docker_compose up -d "$RUN_OBSERVER_SERVICE"` 更新，随后执行 readiness；Java identity 继续按当前独立 build/up 和 readiness 顺序执行。
- Disabled mode executes the current `docker_compose up -d ... tos-backend tos-frontend` path unchanged.

- [ ] **Step 1: 扩展现有 apply fixture 并写完整成功顺序测试**

```js
test('graceful server apply switches only after candidate readiness and drains before recreate', async (t) => {
  const fixture = await runServerApplyFixture(t, { graceful: true })
  assert.equal(fixture.result.status, 0)
  assert.deepEqual(fixture.gracefulEvents, [
    'lock',
    'build',
    'candidate-backend:start',
    'candidate-frontend:start',
    'candidate-backend:ready',
    'candidate-frontend:ready',
    'switch:18001,18081',
    'public-probe',
    'drain:18000',
    'drain:18080',
    'formal-up',
    'formal-backend:ready',
    'formal-frontend:ready',
    'switch:18000,18080',
    'public-probe',
    'drain:18001',
    'drain:18081',
    'candidate-cleanup',
  ])
})
```

- [ ] **Step 2: 写三个失败阶段测试**

```js
test('candidate failure leaves formal upstream active', async (t) => {
  const fixture = await runServerApplyFixture(t, { graceful: true, failStage: 'candidate-ready' })
  assert.notEqual(fixture.result.status, 0)
  assert.equal(fixture.activePorts, '18000,18080')
  assert.equal(fixture.events.includes('formal-up'), false)
})

test('formal drain timeout keeps both formal and candidate containers', async (t) => {
  const fixture = await runServerApplyFixture(t, { graceful: true, failStage: 'formal-drain' })
  assert.notEqual(fixture.result.status, 0)
  assert.equal(fixture.activePorts, '18001,18081')
  assert.equal(fixture.events.includes('formal-up'), false)
})

test('formal readiness failure keeps healthy candidate active', async (t) => {
  const fixture = await runServerApplyFixture(t, { graceful: true, failStage: 'formal-ready' })
  assert.notEqual(fixture.result.status, 0)
  assert.equal(fixture.activePorts, '18001,18081')
  assert.equal(fixture.events.includes('candidate-cleanup'), false)
})
```

- [ ] **Step 3: 验证 RED**

Run:

```powershell
node --test --test-name-pattern="graceful server apply|candidate failure|formal drain|formal readiness" scripts/engineering/package-server-update.test.mjs
```

Expected: FAIL because `apply-server-update.sh` still directly recreates formal services.

- [ ] **Step 4: 在 apply 脚本中接入 graceful 分支**

在现有 preflight 之后、第一次备份/复制之前获取锁；在镜像 build 完成后调用：

```bash
if [ "$TOS_GRACEFUL_DEPLOY_ENABLED" = "1" ]; then
  apply_graceful_frontend_backend_update
elif [ -n "$RUN_OBSERVER_SERVICE" ]; then
  docker_compose up -d "$RUN_OBSERVER_SERVICE" tos-backend tos-frontend
else
  docker_compose up -d tos-backend tos-frontend
fi
```

`apply_graceful_frontend_backend_update` 任何失败都必须根据状态 phase 选择回切或保活：切换候选之前可清理；切换后只有确认正式实例仍健康才可回切；正式实例已替换且不健康时保持候选 active。

- [ ] **Step 5: 验证 disabled 兼容路径和 GREEN**

Run:

```powershell
node --test --test-name-pattern="default server apply|graceful server apply|candidate failure|formal drain|formal readiness" scripts/engineering/package-server-update.test.mjs
```

Expected: PASS for existing default fixture and all graceful fixtures.

- [ ] **Step 6: 提交 Task 3**

```powershell
git status --short --branch
git add -- scripts/server/apply-server-update.sh scripts/server/deploy-gitea-main.sh scripts/engineering/package-server-update.test.mjs
git commit -m "feat: 接入服务器无中断发布状态机"
```

---

### Task 4: 标准服务器包契约

**Files:**

- Modify: `scripts/engineering/package-server-update.mjs`
- Modify: `scripts/engineering/package-server-update.test.mjs`

**Interfaces:**

- Package targets:
  - `deploy/graceful-deploy-lib.sh`
  - `deploy/configure-graceful-upstreams.sh`
  - `deploy/nginx/tos-active-upstreams.conf.example`
- All three text files are normalized to LF.
- `deploy/manifest.json.includedPaths` records all three targets; no private Nginx site is included.

- [ ] **Step 1: 写包内容失败测试**

扩展现有 archive test：

```js
for (const entry of [
  'deploy/graceful-deploy-lib.sh',
  'deploy/configure-graceful-upstreams.sh',
  'deploy/nginx/tos-active-upstreams.conf.example',
]) {
  assert(entries.includes(entry))
  assert(manifest.includedPaths.includes(entry))
}
assert(!entries.some((entry) => entry.includes('sites-enabled')))
```

- [ ] **Step 2: 验证 RED**

Run:

```powershell
node --test --test-name-pattern="creates a server update archive" scripts/engineering/package-server-update.test.mjs
```

Expected: FAIL because the three targets are absent.

- [ ] **Step 3: 实现 package staging**

在 `package-server-update.mjs` 定义固定映射并通过 `copyTextFileWithLf` staging；把 target 添加到 `packagePlan.includedPaths`，并在 `assertRequiredFiles` 中要求 source 存在。不要把 `/etc/nginx` 或测试服务器站点文件加入包。

- [ ] **Step 4: 验证 GREEN 和完整发布专项**

Run:

```powershell
node --test --test-name-pattern="creates a server update archive" scripts/engineering/package-server-update.test.mjs
npm run test:server-package
npm run server:package:dry-run
```

Expected: archive test PASS; full server package suite PASS; dry-run lists three graceful targets and creates no archive.

- [ ] **Step 5: 提交 Task 4**

```powershell
git status --short --branch
git add -- scripts/engineering/package-server-update.mjs scripts/engineering/package-server-update.test.mjs
git commit -m "feat: 打包服务器无中断发布工具"
```

---

### Task 5: 运维文档与工程门禁

**Files:**

- Modify: `README.md`
- Modify: `docs/server-deployment-runbook.md`
- Modify: `docs/tos-ai-workflow.md`
- Modify: `docs/engineering-entrypoints.md`

**Interfaces:**

- Documents exact enable command, dry-run/apply configuration, status-file meanings, rollback rules and test-server-only boundary.
- Existing Beijing deployment section remains unchanged except a note that graceful mode is not enabled there.

- [ ] **Step 1: 更新 Runbook**

增加以下可复制流程，不包含真实域名或凭据：

```bash
cd "$HOME/TOS-source"
bash scripts/server/configure-graceful-upstreams.sh \
  --site-file /etc/nginx/sites-enabled/example.conf \
  --upstream-file /etc/nginx/conf.d/tos-active-upstreams.conf

sudo bash scripts/server/configure-graceful-upstreams.sh --apply \
  --site-file /etc/nginx/sites-enabled/example.conf \
  --upstream-file /etc/nginx/conf.d/tos-active-upstreams.conf

TOS_DEPLOY_BRANCH=codex/graceful-server-deploy \
TOS_GRACEFUL_DEPLOY_ENABLED=1 \
bash "$HOME/server-scripts/deploy-tos.sh"
```

明确写出状态表：`preparing`, `candidate_active`, `formal_replacing`, `formal_active`, `draining_candidate`，以及每个状态允许的恢复方向。`formal_replacing` 的 Runbook 恢复块必须从 `graceful-state.json` 读取并校验容器 ID/Image ID，重新创建并验证正式服务，调用 `graceful_switch_upstreams 18000 18080`，排空 `18001/18081`，再调用 `graceful_remove_candidates`；任何字段、镜像或健康不一致都立即停止。

- [ ] **Step 2: 同步三个入口文档**

在 README、TOS-AI 工作流和工程入口中写明：默认仍兼容 recreate；已完成一次性 upstream 接入的服务器通过 `TOS_GRACEFUL_DEPLOY_ENABLED=1` 开启；北京服务器未启用且本任务不部署。

- [ ] **Step 3: 运行文档/变更规划检查**

Run:

```powershell
npm run check:changed:dry-run
git diff --check
```

Expected: planner includes server package/deploy专项；`git diff --check` has no output.

- [ ] **Step 4: 提交 Task 5**

```powershell
git status --short --branch
git add -- README.md docs/server-deployment-runbook.md docs/tos-ai-workflow.md docs/engineering-entrypoints.md
git commit -m "docs: 更新服务器无中断发布流程"
```

---

### Task 6: 完整本地验证、推送和测试服务器演练

**Files:**

- No new repository files unless a test failure requires an in-scope fix.
- Remote test-only changes: Nginx site backup, active-upstream file, `~/TOS-source` branch, standard deployment package and containers on `tos-own`.

**Interfaces:**

- Gitea branch: `codex/graceful-server-deploy`.
- Test server: SSH alias `tos-own`; never reuse Beijing alias/IP.
- Public monitor endpoints: portal plus read-only installer-version JSON endpoint; no credentials.

- [ ] **Step 1: 运行完整本地门禁**

```powershell
npm run test:server-package
npm run server:package:dry-run
npm run check:changed:dry-run
npm run check:changed
git diff --check
git status --short --branch
```

Expected: all commands exit `0`; worktree clean; planner-selected deploy/package checks complete.

- [ ] **Step 2: 推送功能分支**

```powershell
git status --short --branch
git push gitea codex/graceful-server-deploy
```

Expected: remote branch fast-forwards; `main` remains unchanged.

- [ ] **Step 3: 测试服务器只读预检**

通过 `ssh tos-own` 核对：hostname 为测试服务器、`~/TOS-source` clean、候选端口未占用、upstream/site 路径为普通文件、Docker/Compose/Nginx 可用、当前 portal/backend 健康。任何主机身份不符立即停止。

- [ ] **Step 4: 配置测试服务器 upstream**

先 fetch/checkout 功能分支，再执行配置器 dry-run；检查 diff 只替换 TOS backend/frontend origin。随后 `--apply`，验证 `nginx -t`、当前 active 端口仍为 `18000/18080`、公开 portal 和只读 backend endpoint 均正常。

- [ ] **Step 5: 启动持续探针并执行正常部署**

在测试服务器用 mode `0600` 的 `mktemp` 文件记录每 250ms 的时间戳和 HTTP status，只记录 endpoint 标签与状态码。执行：

```bash
TOS_DEPLOY_BRANCH=codex/graceful-server-deploy \
TOS_GRACEFUL_DEPLOY_ENABLED=1 \
TOS_GRACEFUL_DRAIN_TIMEOUT_SECONDS=3600 \
bash "$HOME/server-scripts/deploy-tos.sh"
```

验收：探针样本 `5xx = 0`；最终 active upstream 为 `18000/18080`；root version 等于包 manifest；候选容器和 graceful state file 已清理；restart count 没有异常增长。

- [ ] **Step 6: 演练候选失败**

使用固定 `TOS_DEPLOY_ID=graceful-candidate-failure`，启动受控后台 watcher，在候选 backend 容器出现后立即停止它。重新运行 graceful 部署并预期非零退出。验收：active upstream 始终为 `18000/18080`，未执行正式 recreate，持续探针 `5xx = 0`，失败候选被清理。

- [ ] **Step 7: 演练正式实例失败与恢复**

使用固定 `TOS_DEPLOY_ID=graceful-formal-failure`，后台 watcher 只在 upstream 已切到 `18001/18081` 且正式 backend 容器 ID 改变后停止新正式 backend。验收：部署非零退出，active upstream 保持 `18001/18081`，候选实例继续返回正确版本，持续探针 `5xx = 0`。

按 Runbook 恢复流程重新创建并验证正式 backend/frontend，原子切回 `18000/18080`，排空后删除候选容器和状态文件。恢复后再次执行正常 graceful 部署，确认最终状态干净。

- [ ] **Step 8: 收集脱敏证据并结束**

记录测试总样本数、各状态码计数、版本、active 端口、容器 health/restart count、Nginx error log 中本次 deploy ID 的 5xx 数量。删除 `/tmp` 探针文件和 watcher；不得复制 Cookie、Token、环境值、业务文件名或完整私有配置。

- [ ] **Step 9: 提交测试中产生的必要修复并重新验证**

只有测试暴露代码缺陷时才修改仓库，并遵循 RED→GREEN。提交只包含对应缺陷：

```powershell
git status --short --branch
git add -- scripts/server/graceful-deploy-lib.sh scripts/server/configure-graceful-upstreams.sh scripts/server/apply-server-update.sh scripts/server/deploy-gitea-main.sh scripts/engineering/package-server-update.mjs scripts/engineering/package-server-update.test.mjs deploy/nginx/tos-active-upstreams.conf.example README.md docs/server-deployment-runbook.md docs/tos-ai-workflow.md docs/engineering-entrypoints.md
git commit -m "fix: 修复无中断发布验证问题"
npm run test:server-package
npm run check:changed
git push gitea codex/graceful-server-deploy
```

若无代码缺陷，不创建空提交。

# TOS 身份服务无中断发布 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 `tos-identity` 纳入服务器蓝绿切换，使门户、受保护 API 和身份接口在完整发布窗口内保持零 5xx、零断连。

**Architecture:** 扩展现有 active-upstream 文件与发布状态为 backend/frontend/identity 三元组，identity 正式端口固定为 `18089`、候选端口固定为 `18090`。发布脚本先构建并验证三项候选，再原子切流、排空和替换三项正式实例；失败时保留当前健康 upstream 与候选容器。

**Tech Stack:** Bash、Docker Compose、Nginx、Node.js `node:test`、Python 3 fixture validator、SSH 测试服探针。

## Global Constraints

- 全程只操作自有测试服务器 SSH alias `tos-own`，每次连接先核验 hostname 为 `ai-team`；不得连接或部署北京服务器。
- 不改变身份业务 API、MySQL/Redis 数据结构、认证契约或前端业务功能。
- 不新增依赖，不读取或输出私有 Token；环境变量只验证“已加载”布尔值。
- 任何失败不得删除仍承担流量的候选容器，不得绕过部署锁、镜像一致性、Nginx 校验或持久化校验。
- 每项生产改动必须先由对应失败测试证明缺失行为，再实施最小修复。

---

### Task 1: 扩展 Nginx active upstream 为三服务原子配置

**Files:**
- Modify: `deploy/nginx/tos-active-upstreams.conf.example`
- Modify: `scripts/server/configure-graceful-upstreams.sh`
- Test: `scripts/engineering/package-server-update.test.mjs`

**Interfaces:**
- Consumes: 服务器站点中已存在的 `http://127.0.0.1:18000`、`http://127.0.0.1:18080`、`http://127.0.0.1:18089` origin。
- Produces: `tos_backend_active`、`tos_frontend_active`、`tos-identity-active` 三个 Nginx upstream；站点中的 identity proxy 统一指向 `http://tos-identity-active`。identity upstream 使用不含下划线的 RFC 合法 Host，避免未显式覆盖 Host 的 `auth_request` 被身份服务拒绝为 400。

- [ ] **Step 1: 写入失败测试**

在 `package-server-update.test.mjs` 的 graceful 配置测试中增加真实契约断言：

```js
assert.match(activeConfig, /upstream tos-identity-active/)
assert.match(activeConfig, /127\.0\.0\.1:18089/)
assert.match(rewrittenSite, /proxy_pass http:\/\/tos-identity-active\/api\/v1\/authz/)
assert.doesNotMatch(rewrittenSite, /127\.0\.0\.1:18089/)
```

另加用例：站点缺少 identity origin 或 upstream 模板缺少 `tos-identity-active` 时，配置器必须非零退出且不 reload Nginx。

- [ ] **Step 2: 运行定向测试并确认 RED**

Run:

```bash
node --test --test-name-pattern="graceful upstream|configure graceful" scripts/engineering/package-server-update.test.mjs
```

Expected: FAIL，原因是当前模板只有 backend/frontend，且配置器不会重写 `18089`。

- [ ] **Step 3: 实施最小配置改动**

将模板扩展为：

```nginx
upstream tos_backend_active {
    server 127.0.0.1:18000;
}

upstream tos_frontend_active {
    server 127.0.0.1:18080;
}

upstream tos-identity-active {
    server 127.0.0.1:18089;
}
```

`configure-graceful-upstreams.sh` 的 `rewrite_site()` 必须统计并替换三个 origin，输出 `identity_matches`，并拒绝任何遗留的 `127.0.0.1:18089`。通用 `deploy/tos-identity/nginx-identity.locations.conf` 继续保留独立部署默认值，避免未接入 active upstream 的非 graceful 服务器出现无效 Nginx 配置。

- [ ] **Step 4: 运行测试并确认 GREEN**

Run:

```bash
node --test --test-name-pattern="graceful upstream|configure graceful" scripts/engineering/package-server-update.test.mjs
```

Expected: PASS，失败场景不产生 `systemctl reload nginx` 事件。

- [ ] **Step 5: 提交本任务**

```bash
git add deploy/nginx/tos-active-upstreams.conf.example scripts/server/configure-graceful-upstreams.sh scripts/engineering/package-server-update.test.mjs docs/superpowers/plans/2026-08-26-graceful-identity-deploy.md
git commit -m "fix: 扩展身份服务无中断上游"
```

---

### Task 2: 扩展 graceful library 的 identity 候选与状态契约

**Files:**
- Modify: `scripts/server/graceful-deploy-lib.sh`
- Test: `scripts/engineering/package-server-update.test.mjs`

**Interfaces:**
- Consumes: `docker_compose()`、`TOS_GRACEFUL_IDENTITY_FORMAL_PORT=18089`、`TOS_GRACEFUL_IDENTITY_CANDIDATE_PORT=18090`。
- Produces: `graceful_verify_identity PORT`、支持 `tos-identity` 的 `graceful_resolve_service_image_id()` / `graceful_start_candidate()`、三元组版 `graceful_switch_upstreams()` / `graceful_write_state()` / `graceful_remove_candidates()`。

- [ ] **Step 1: 写入三元组和 identity 失败测试**

增加以下行为测试：

```js
test('graceful deploy verifies identity candidate and writes schema 2 state', async (testContext) => {
  // fixture 调用 identity image 解析、18090 readiness 与三元组 state 写入
  assert.equal(state.schema, 2)
  assert.equal(state.identity_port, 18090)
  assert.equal(state.identity_container_id, identityCandidateContainerId)
  assert.equal(state.identity_image_id, identityImageId)
})
```

再覆盖：`18000/18081/18089` 混搭被拒绝、identity image ID 不一致时删除该未承载流量的候选并失败、`graceful_wait_for_drain identity 18089` 受允许端口白名单约束。

- [ ] **Step 2: 运行定向测试并确认 RED**

Run:

```bash
node --test --test-name-pattern="graceful deploy.*identity|atomic state|unapproved.*port" scripts/engineering/package-server-update.test.mjs
```

Expected: FAIL，原因是现有函数只接受 backend/frontend 双元组和 schema 1。

- [ ] **Step 3: 实施 library 最小改动**

具体契约：

```bash
TOS_GRACEFUL_IDENTITY_FORMAL_PORT="${TOS_GRACEFUL_IDENTITY_FORMAL_PORT-18089}"
TOS_GRACEFUL_IDENTITY_CANDIDATE_PORT="${TOS_GRACEFUL_IDENTITY_CANDIDATE_PORT-18090}"

graceful_render_upstreams BACKEND_PORT FRONTEND_PORT IDENTITY_PORT OUTPUT_FILE
graceful_validate_port_triplet BACKEND_PORT FRONTEND_PORT IDENTITY_PORT
graceful_verify_identity PORT
graceful_switch_upstreams BACKEND_PORT FRONTEND_PORT IDENTITY_PORT
graceful_write_state PHASE BACKEND_PORT FRONTEND_PORT IDENTITY_PORT BACKEND_ID FRONTEND_ID IDENTITY_ID BACKEND_IMAGE FRONTEND_IMAGE IDENTITY_IMAGE
graceful_remove_candidates BACKEND_ID FRONTEND_ID IDENTITY_ID
```

`graceful_verify_identity()` 只允许 `18089/18090`，轮询 `/actuator/health/readiness` 并要求 HTTP 200 与 JSON `status=UP`。状态文件升级为 schema 2，仍原子写入、mode `0600`，且不记录 URL 或凭据。

- [ ] **Step 4: 运行定向与完整 package 测试**

Run:

```bash
node --test --test-name-pattern="graceful" scripts/engineering/package-server-update.test.mjs
node --test scripts/engineering/package-server-update.test.mjs
```

Expected: PASS；非 graceful 旧路径测试仍通过。

- [ ] **Step 5: 提交本任务**

```bash
git add scripts/server/graceful-deploy-lib.sh scripts/engineering/package-server-update.test.mjs
git commit -m "fix: 支持身份服务候选实例"
```

---

### Task 3: 把 identity 构建、切流和正式替换纳入单个发布事务

**Files:**
- Modify: `scripts/server/apply-server-update.sh`
- Test: `scripts/engineering/package-server-update.test.mjs`

**Interfaces:**
- Consumes: Task 2 的三服务 graceful library 契约与现有 `docker_compose_with_identity_runtime()`。
- Produces: `apply_graceful_server_update()`，在一次受锁事务中管理 backend/frontend/identity；非 graceful 路径保持原有 recreate 语义。

- [ ] **Step 1: 修改 fixture 写入失败的事件顺序测试**

目标正常事件必须包含：

```js
assertEventsInOrder(events, [
  'lock',
  'build',
  'identity-build',
  'candidate-backend:start',
  'candidate-frontend:start',
  'candidate-identity:start',
  'candidate-backend:ready',
  'candidate-frontend:ready',
  'candidate-identity:ready',
  'switch:18001,18081,18090',
  'public-probe',
  'drain:18000',
  'drain:18080',
  'drain:18089',
  'formal-up',
  'formal-backend:ready',
  'formal-frontend:ready',
  'formal-identity:ready',
  'switch:18000,18080,18089',
  'public-probe',
  'drain:18001',
  'drain:18081',
  'drain:18090',
  'candidate-identity:cleanup',
])
```

增加 `candidate-identity-ready` 失败、`formal-identity-ready` 失败和切回后公开探针失败用例，分别断言正式 upstream 未切走或候选三元组仍 active，且 identity 候选未被误删。

- [ ] **Step 2: 运行事件测试并确认 RED**

Run:

```bash
node --test --test-name-pattern="graceful server apply" scripts/engineering/package-server-update.test.mjs
```

Expected: FAIL，当前事件中 identity build/up 位于 graceful 事务之后，没有 identity 候选与三元组切流。

- [ ] **Step 3: 实施发布编排**

在任何候选启动前完成 identity image build。将 `apply_graceful_frontend_backend_update()` 改为三服务事务，并遵循：

```bash
graceful_start_candidate tos-identity "$identity_candidate_name" 18090 8080 "$identity_image_id" identity_candidate_id
graceful_verify_identity 18090
graceful_switch_upstreams 18001 18081 18090
graceful_wait_for_drain formal-identity 18089
docker_compose_with_identity_runtime up -d tos-backend tos-frontend tos-identity
graceful_verify_identity 18089
graceful_switch_upstreams 18000 18080 18089
graceful_wait_for_drain candidate-identity 18090
```

`verify_public_active_tos_routes()` 同时执行现有门户/backend 探针与 `verify_public_identity_capabilities`。graceful 成功后不得再次单独 build/up identity；非 graceful 分支继续执行现有 identity build/up。

- [ ] **Step 4: 运行完整发布脚本测试和语法检查**

Run:

```bash
node --test scripts/engineering/package-server-update.test.mjs
bash -n scripts/server/apply-server-update.sh
bash -n scripts/server/graceful-deploy-lib.sh
bash -n scripts/server/configure-graceful-upstreams.sh
npm run server:package:dry-run
```

Expected: 全部 PASS，dry-run manifest 包含三个 graceful 文件且不包含私有配置。

- [ ] **Step 5: 提交本任务**

```bash
git add scripts/server/apply-server-update.sh scripts/server/graceful-deploy-lib.sh scripts/engineering/package-server-update.test.mjs
git commit -m "fix: 实现身份服务无中断切换"
```

---

### Task 4: 同步运维文档与受控恢复契约

**Files:**
- Modify: `docs/server-deployment-runbook.md`
- Modify: `docs/engineering-entrypoints.md`
- Modify: `docs/tos-ai-workflow.md`
- Test: `scripts/engineering/package-server-update.test.mjs`

**Interfaces:**
- Consumes: schema 2 状态字段、三元组端口和 Task 3 的真实命令。
- Produces: 可复制执行的 identity-aware 一次性接入、发布、恢复和验收说明。

- [ ] **Step 1: 写文档契约失败测试**

断言 runbook 不再包含“无中断模式只覆盖 `tos-backend` 和 `tos-frontend`”，且包含 `18089/18090`、schema 2 的 `identity_container_id` / `identity_image_id` 和三参数 `graceful_switch_upstreams` 恢复命令。

- [ ] **Step 2: 运行测试并确认 RED**

Run:

```bash
node --test --test-name-pattern="graceful.*documentation|recovery" scripts/engineering/package-server-update.test.mjs
```

Expected: FAIL，现有 runbook 仍记录双服务 schema 1。

- [ ] **Step 3: 更新当前有效文档**

更新一次性 Nginx 接入、三个候选端口、状态表、恢复脚本和三路探针。保留“北京服务器未接入且不得启用”边界；历史文档不改写。

- [ ] **Step 4: 运行文档/包一致性检查**

Run:

```bash
node --test scripts/engineering/package-server-update.test.mjs
npm run server:package:dry-run
git diff --check
```

Expected: PASS，无私有 URL、Token 或服务器密码进入 diff。

- [ ] **Step 5: 提交本任务**

```bash
git add docs/server-deployment-runbook.md docs/engineering-entrypoints.md docs/tos-ai-workflow.md scripts/engineering/package-server-update.test.mjs
git commit -m "docs: 更新三服务无中断发布说明"
```

---

### Task 5: 测试服发布、零中断探针与 Gitea 合并

**Files:**
- Verify only: repository and `/home/obito_li/TOS-source`
- Server deploy target: `/home/obito_li/TOS`

**Interfaces:**
- Consumes: 前四项提交、SSH alias `tos-own`、测试服私有 `.env` 与现有 wrapper。
- Produces: 可审计测试结果、测试服三服务成功切换、Gitea `main` 合并提交。

- [ ] **Step 1: 执行本地完整验证**

Run:

```bash
node --test scripts/engineering/package-server-update.test.mjs
npm run server:package:dry-run
git diff --check
git status --short --branch
```

Expected: 全部通过且工作区只包含计划内改动。

- [ ] **Step 2: 推送功能分支并创建 Gitea PR**

先再次检查 `git status --short --branch`，然后推送当前分支。PR 说明包含根因证据、TDD/包测试结果、测试服验收计划与回滚边界，不包含 Token。

- [ ] **Step 3: 在测试服安装三 upstream 配置并启动连续探针**

连接后先执行 `hostname` 并要求精确输出 `ai-team`。配置器先 dry-run，再 `--apply`；随后启动 250 ms 三路探针，分别记录门户、受保护 API、identity capabilities 的 HTTP code 与连接错误。

- [ ] **Step 4: 部署分支并观察完整切换**

使用现有 `/home/obito_li/server-scripts/deploy-tos-graceful-test.sh`，将 `TOS_DEPLOY_BRANCH` 指向功能分支。持续检查三路探针、候选 readiness、Nginx reload、正式替换、连接排空、版本记录和公告同步；任何 5xx/000 均视为失败并返回根因调查。

- [ ] **Step 5: 执行最终服务器验收**

验证：hostname、三个正式容器状态与 restart count、候选容器不存在、active upstream 指向 `18000/18080/18089`、`nginx -t`、部署状态清空、锁空闲、backend 版本、identity readiness、版本记录当前版本恰有记录、公告版本匹配、Token 仅布尔确认已加载。

- [ ] **Step 6: 合并 Gitea PR 到 `main` 并核验远端**

测试服零中断验收通过后，通过 Gitea 合并 PR；随后 fetch 并核验 `gitea/main` 包含功能分支 tip。未经新的明确要求，不把合并后的 `main` 再部署到北京服务器。

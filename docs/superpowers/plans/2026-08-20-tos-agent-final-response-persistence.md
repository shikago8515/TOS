# TOS Agent 最终回答与数据持久化修复 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让成功完成只读附件分析的模型可以用安全普通文本结束回答，并保证服务器重建 `tos-backend` 后 Agent 会话与附件仍然存在。

**Architecture:** Orchestrator 只在“已有成功只读 trace、无待修复参数、零 tool call、正文非空”时把普通文本转换为现有 `RespondAction`，其余协议与安全检查不变。北京部署脚本在重建容器前通过 `docker compose config --format json` 验证 `TMS_BACKEND_DATA_DIR`、`type=bind`、经 `os.path.realpath` 规范化后的固定 `$REMOTE_DEPLOY_DIR/backend-data` source 与固定 `/app/backend-data` target，并在部署后以同一契约检查实际容器；服务器私有 Compose 使用宿主机 bind mount，不把私有配置提交到仓库。

**Tech Stack:** Python 3、Pydantic、`unittest`、PowerShell 5.1、Bash、Docker Compose、Node.js `node:test`

## Global Constraints

- 不放宽工具白名单、工具参数校验、敏感输出过滤和 execution 人工确认边界。
- 普通文本只在至少一个 `ReadOnlyToolTrace.status == "succeeded"` 后开放。
- 首轮普通文本、空文本、多 tool call、参数修复期间普通文本仍按协议错误处理。
- 服务器数据目录固定为宿主机 `./backend-data` 到容器 `/app/backend-data`，环境变量固定为 `TMS_BACKEND_DATA_DIR=/app/backend-data`。
- 私有 Compose、模型地址、Token、附件内容和内部路径不得写入仓库或部署日志。
- 已丢失的旧容器会话和附件不在本次恢复范围；用户需要重新上传原业务 Excel。
- 不实现会话清理、多用户隔离、文件分类扩展或新增 execution 工具。

---

### Task 1: Orchestrator 安全普通文本收尾

**Files:**
- Modify: `tms-backend/modules/tos_agent/orchestrator.py:776-833`
- Test: `tms-backend/tests/test_tos_agent_orchestrator.py:640-1130`

**Interfaces:**
- Consumes: `ModelReply.content`、`ModelReply.tool_calls`、`repair_tool_name: str | None`、`Sequence[ReadOnlyToolTrace]`
- Produces: `AgentOrchestrator._plain_response_action(reply, repair_tool_name, tool_traces) -> RespondAction | None`
- Preserves: `_contains_unsafe_text`、`_contains_unsafe_value`、`_contains_disallowed_public_message` 和 `OrchestratorOutcome(status="responded")`

- [ ] **Step 1: 添加成功只读调用后普通文本可收尾的失败测试**

在 `TosAgentOrchestratorTest` 中加入：

```python
def test_safe_plain_response_after_successful_read_only_tool_is_accepted(self) -> None:
    message = "两个 Excel 的结构检查均已完成。"
    model = _ScriptedModel(
        (
            _reply(
                "inspect_excel_structure",
                arguments={"attachment_id": ATTACHMENT_ID},
            ),
            _invalid_reply(content=message),
        )
    )

    outcome = self._orchestrator(model).run(self.read_only_context, self.events.append)

    self.assertEqual("responded", outcome.status)
    self.assertIsInstance(outcome.action, RespondAction)
    self.assertEqual(message, outcome.message)
    self.assertEqual(1, self.read_only_call_count)
    self.assertEqual(0, self.execution_call_count)
    self.assertEqual("succeeded", outcome.tool_traces[0].status)
```

- [ ] **Step 2: 添加协议和安全边界失败测试**

加入四个独立测试，分别锁定首轮普通文本、参数修复期间普通文本、内部工具名泄漏和 execution 边界：

```python
def test_initial_plain_response_still_exhausts_protocol_repair(self) -> None:
    model = _ScriptedModel(
        (
            _invalid_reply(content="直接回答。"),
            _invalid_reply(content="仍然直接回答。"),
        )
    )
    outcome = self._orchestrator(model).run(self.read_only_context, self.events.append)
    self.assertEqual("failed", outcome.status)
    self.assertEqual("model_protocol_error", outcome.error_code)
    self.assertEqual(2, len(model.calls))
    self.assertEqual((), outcome.tool_traces)

def test_plain_response_during_argument_repair_is_rejected(self) -> None:
    model = _ScriptedModel(
        (
            _reply(
                "inspect_excel_structure",
                arguments={"attachment_ids": [ATTACHMENT_ID]},
            ),
            _invalid_reply(content="附件已存在，我直接总结。"),
        )
    )
    outcome = self._orchestrator(model).run(self.read_only_context, self.events.append)
    self.assertEqual("failed", outcome.status)
    self.assertEqual("model_protocol_error", outcome.error_code)
    self.assertEqual(0, self.read_only_call_count)
    self.assertEqual("failed", outcome.tool_traces[0].status)

def test_plain_response_after_read_only_tool_still_filters_internal_tool_names(self) -> None:
    model = _ScriptedModel(
        (
            _reply(
                "inspect_excel_structure",
                arguments={"attachment_id": ATTACHMENT_ID},
            ),
            _invalid_reply(content="我会继续调用 execute_jessca_invoice_check。"),
        )
    )
    outcome = self._orchestrator(model).run(self.read_only_context, self.events.append)
    self.assertEqual("failed", outcome.status)
    self.assertEqual("unsafe_model_output", outcome.error_code)
    self.assertEqual(0, self.execution_call_count)

def test_plain_response_after_read_only_tool_still_filters_sensitive_text(self) -> None:
    model = _ScriptedModel(
        (
            _reply(
                "inspect_excel_structure",
                arguments={"attachment_id": ATTACHMENT_ID},
            ),
            _invalid_reply(content=r"请打开 C:\private\source.xlsx。"),
        )
    )
    outcome = self._orchestrator(model).run(self.read_only_context, self.events.append)
    self.assertEqual("failed", outcome.status)
    self.assertEqual("unsafe_model_output", outcome.error_code)
    self.assertEqual(0, self.execution_call_count)
```

- [ ] **Step 3: 运行新增测试并确认红灯原因正确**

Run:

```powershell
Set-Location tms-backend
python -W error -m unittest tests.test_tos_agent_orchestrator.TosAgentOrchestratorTest.test_safe_plain_response_after_successful_read_only_tool_is_accepted tests.test_tos_agent_orchestrator.TosAgentOrchestratorTest.test_initial_plain_response_still_exhausts_protocol_repair tests.test_tos_agent_orchestrator.TosAgentOrchestratorTest.test_plain_response_during_argument_repair_is_rejected tests.test_tos_agent_orchestrator.TosAgentOrchestratorTest.test_plain_response_after_read_only_tool_still_filters_internal_tool_names tests.test_tos_agent_orchestrator.TosAgentOrchestratorTest.test_plain_response_after_read_only_tool_still_filters_sensitive_text -v
```

Expected: 第一项因当前零 tool call 被视为 `model_protocol_error` 而 FAIL；另外四项保持 PASS，证明现有边界基线未被弱化。

- [ ] **Step 4: 实现最小普通文本转换入口**

在 `AgentOrchestrator` 增加只负责判定和构造动作的静态方法：

```python
@staticmethod
def _plain_response_action(
    reply: ModelReply,
    repair_tool_name: str | None,
    tool_traces: Sequence[ReadOnlyToolTrace],
) -> RespondAction | None:
    if (
        reply.tool_calls
        or not reply.content.strip()
        or repair_tool_name is not None
        or not any(trace.status == "succeeded" for trace in tool_traces)
    ):
        return None
    try:
        return RespondAction(action="respond", message=reply.content)
    except (ValidationError, TypeError, ValueError):
        raise ModelProtocolError(PROTOCOL_ERROR_MESSAGE) from None
```

在 `run` 的现有安全文本检查之后、`_parse_action` 之前调用；只有该方法返回 `None` 时才走原 `_parse_action`：

```python
action = self._plain_response_action(reply, repair_tool_name, tool_traces)
if action is None:
    action = self._parse_action(reply, read_only_names)
```

不要修改 `_parse_action` 的单 tool call 契约，也不要改变后续三层输出安全检查和 confirmation 分支。

- [ ] **Step 5: 运行 Orchestrator 全文件测试并确认绿灯**

Run:

```powershell
Set-Location tms-backend
python -W error -m unittest tests.test_tos_agent_orchestrator -v
```

Expected: 全部 PASS，新增普通文本成功测试的 outcome 为 `responded`，所有安全边界测试继续 PASS。

- [ ] **Step 6: 提交 Orchestrator 修复**

```powershell
git status --short --branch
git add -- tms-backend/modules/tos_agent/orchestrator.py tms-backend/tests/test_tos_agent_orchestrator.py
git diff --cached --check
git commit -m "fix: 允许只读分析安全返回普通文本"
```

---

### Task 2: 北京部署 Agent 数据持久化门禁

**Files:**
- Modify: `scripts/server/deploy-beijing-from-local.ps1.txt:197-251`
- Test: `scripts/engineering/package-server-update.test.mjs:194-252`
- Modify: `docs/server-deployment-runbook.md:335-377`
- Modify: `docs/tos-ai-workflow.md:275-304`

**Interfaces:**
- Consumes: `docker compose -f docker-compose.tos.yml config --format json`
- Produces: 部署前结构校验，要求 `tos-backend.environment.TMS_BACKEND_DATA_DIR == "/app/backend-data"`，且某个 volume 的 `type == "bind"`、`os.path.realpath(source) == os.path.realpath($REMOTE_DEPLOY_DIR/backend-data)`、`target == "/app/backend-data"`
- Produces: 宿主机 `$REMOTE_DEPLOY_DIR/backend-data` 目录和部署后按相同 env/bind type/规范化 source/target 验证实际容器
- Preserves: 私有 `docker-compose.tos.yml` 不进入发布包，脚本不输出 Compose JSON 或任何 Token

- [ ] **Step 1: 添加门禁契约和验证器行为测试**

在 `package-server-update.test.mjs` 中增加 `spawnSync` 调用，从部署脚本的固定标记之间提取 Python 验证器，并用模拟 Compose JSON 验证失败/成功：

```javascript
function extractAgentPersistenceValidator(deployScript) {
  const match = deployScript.match(
    /# AGENT_PERSISTENCE_VALIDATOR_BEGIN\r?\n([\s\S]*?)\r?\n# AGENT_PERSISTENCE_VALIDATOR_END/,
  )
  assert(match, 'Agent persistence validator was not found')
  return match[1]
}

function runAgentPersistenceValidator(
  source,
  composeConfig,
  agentPersistenceDataDir = '/srv/tos/backend-data',
) {
  return spawnSync('python', ['-c', source], {
    encoding: 'utf8',
    env: {
      ...process.env,
      AGENT_PERSISTENCE_DATA_DIR: agentPersistenceDataDir,
      COMPOSE_CONFIG_JSON: JSON.stringify(composeConfig),
    },
  })
}
```

新增测试用例：

```javascript
test('Beijing deployment rejects missing Agent persistence and accepts valid compose config', async () => {
  const deployScript = await readFile(
    new URL('../server/deploy-beijing-from-local.ps1.txt', import.meta.url),
    'utf8',
  )
  const validator = extractAgentPersistenceValidator(deployScript)
  const missing = runAgentPersistenceValidator(validator, {
    services: { 'tos-backend': { environment: {}, volumes: [] } },
  })
  assert.notEqual(missing.status, 0)
  assert.match(missing.stderr, /Agent data persistence preflight failed/)

  const valid = runAgentPersistenceValidator(validator, {
    services: {
      'tos-backend': {
        environment: { TMS_BACKEND_DATA_DIR: '/app/backend-data' },
        volumes: [{ type: 'bind', source: '/srv/tos/backend-data', target: '/app/backend-data' }],
      },
    },
  })
  assert.equal(valid.status, 0, valid.stderr)
})
```

不新增“源码必须包含某段文字”的正则断言。目录创建与部署后容器检查通过现有 PowerShell 解析测试、部署 dry-run，以及 Task 4 的真实生产回归验证；Compose 门禁本身由上述从部署脚本提取并实际执行的 Python 验证器行为测试覆盖。

- [ ] **Step 2: 运行服务器包测试并确认红灯**

Run:

```powershell
npm run test:server-package
```

Expected: 新测试因找不到 `AGENT_PERSISTENCE_VALIDATOR_BEGIN` 标记而 FAIL；既有服务器包测试保持 PASS。

- [ ] **Step 3: 在北京部署脚本中实现重建前门禁**

在 `$prepareRemoteScript` 中先检查 Compose 文件，再创建持久目录，读取规范化 Compose JSON 并执行不输出配置值的 Python 验证器：

```bash
mkdir -p "$REMOTE_RELEASE_DIR" "$REMOTE_DEPLOY_DIR/.deploy_uploads" "$REMOTE_DEPLOY_DIR/backend-data"
COMPOSE_CONFIG_JSON="$(
  cd "$REMOTE_DEPLOY_DIR"
  sudo docker compose -f docker-compose.tos.yml config --format json
)"
AGENT_PERSISTENCE_DATA_DIR="$REMOTE_DEPLOY_DIR/backend-data"
export COMPOSE_CONFIG_JSON AGENT_PERSISTENCE_DATA_DIR
python3 - <<'PY'
# AGENT_PERSISTENCE_VALIDATOR_BEGIN
import json
import os

config = json.loads(os.environ["COMPOSE_CONFIG_JSON"])
service = config.get("services", {}).get("tos-backend", {})
environment = service.get("environment", {})
volumes = service.get("volumes", [])
if environment.get("TMS_BACKEND_DATA_DIR") != "/app/backend-data":
    raise SystemExit(
        "Agent data persistence preflight failed: invalid TMS_BACKEND_DATA_DIR."
    )
expected_data_dir = os.path.realpath(os.environ["AGENT_PERSISTENCE_DATA_DIR"])
if not any(
    isinstance(volume, dict)
    and volume.get("type") == "bind"
    and isinstance(volume.get("source"), str)
    and os.path.realpath(volume["source"]) == expected_data_dir
    and volume.get("target") == "/app/backend-data"
    for volume in volumes
):
    raise SystemExit(
        "Agent data persistence preflight failed: missing required backend-data bind mount."
    )
# AGENT_PERSISTENCE_VALIDATOR_END
PY
unset COMPOSE_CONFIG_JSON AGENT_PERSISTENCE_DATA_DIR
```

该代码通过 `AGENT_PERSISTENCE_DATA_DIR="$REMOTE_DEPLOY_DIR/backend-data"` 传入固定 source，且不得打印 Compose 内容；`set -euo pipefail` 保证缺少 env、bind type、规范化固定 source 或固定 target 时在上传和容器重建前退出。

- [ ] **Step 4: 增加部署后实际容器检查**

在 `apply-server-update.sh` 返回后、现有健康检查前加入：

```bash
test "$(sudo docker exec tos-backend printenv TMS_BACKEND_DATA_DIR)" = "/app/backend-data" || {
  echo "Agent data persistence verification failed: invalid container data directory." >&2
  exit 1
}
AGENT_PERSISTENCE_DATA_DIR="$REMOTE_DEPLOY_DIR/backend-data"
export AGENT_PERSISTENCE_DATA_DIR
sudo docker inspect tos-backend 2>/dev/null | python3 -c '
import json, os, sys
containers = json.load(sys.stdin)
mounts = containers[0].get("Mounts", []) if containers else []
expected_data_dir = os.path.realpath(os.environ["AGENT_PERSISTENCE_DATA_DIR"])
assert any(
    mount.get("Type") == "bind"
    and isinstance(mount.get("Source"), str)
    and os.path.realpath(mount["Source"]) == expected_data_dir
    and mount.get("Destination") == "/app/backend-data"
    for mount in mounts
), "Agent data persistence verification failed: missing required container bind mount."
'
```

只核对固定公开 env、bind type、经 `os.path.realpath` 规范化后的固定 source 和固定 target，不读取或输出其他环境变量或 Compose 内容。

- [ ] **Step 5: 更新部署文档**

在 `docs/server-deployment-runbook.md` 的北京部署章节明确：

```text
tos-backend 必须设置 TMS_BACKEND_DATA_DIR=/app/backend-data，并把宿主机
./backend-data bind mount 到 /app/backend-data。部署脚本在上传包和重建容器前
检查这两个条件，部署后检查实际容器；缺少任一条件时部署失败。修改私有 Compose
前先做时间戳备份，配置与备份均不得进入 Git。
```

在 `docs/tos-ai-workflow.md` 的部署后验证清单增加 Agent 数据目录 env/mount 和“重启后会话仍存在”的验证项。

- [ ] **Step 6: 运行门禁测试、语法检查和打包预演**

Run:

```powershell
npm run test:server-package
npm run server:package:dry-run
git diff --check
```

Expected: 服务器包测试全部 PASS；dry-run 成功生成清单但不部署；PowerShell 解析测试继续 PASS；`git diff --check` 无输出。

- [ ] **Step 7: 提交部署门禁和文档**

```powershell
git status --short --branch
git add -- scripts/server/deploy-beijing-from-local.ps1.txt scripts/engineering/package-server-update.test.mjs docs/server-deployment-runbook.md docs/tos-ai-workflow.md
git diff --cached --check
git commit -m "fix: 持久化服务器 Agent 运行数据"
```

---

### Task 3: 按改动范围完成验证与代码审查

**Files:**
- Verify: `tms-backend/modules/tos_agent/orchestrator.py`
- Verify: `tms-backend/tests/test_tos_agent_orchestrator.py`
- Verify: `scripts/server/deploy-beijing-from-local.ps1.txt`
- Verify: `scripts/engineering/package-server-update.test.mjs`

**Interfaces:**
- Consumes: Task 1 和 Task 2 的两个独立提交
- Produces: 可合并的审查结论和完整验证证据

- [ ] **Step 1: 运行项目规定的 Agent 专项测试**

Run:

```powershell
Set-Location tms-backend
python -W error -m unittest tests.test_tos_agent_store tests.test_tos_agent_config tests.test_tos_agent_ollama tests.test_tos_agent_file_intelligence tests.test_tos_agent_tool_registry tests.test_tos_agent_jessca_tool tests.test_tos_agent_orchestrator tests.test_tos_agent_service tests.test_tos_agent_api tests.test_tos_agent_evaluator tests.test_jessca_module -v
python -m compileall api/tos_agent_api.py modules/tos_agent scripts/evaluate_tos_agent.py
```

Expected: 所有测试 PASS（项目现有环境跳过项可保持 SKIP），`compileall` 无错误。

- [ ] **Step 2: 运行前端 Agent 契约测试**

Run:

```powershell
Set-Location tms-frontend
npm run test -- src/pages/tos-agent src/shared/api/backendClient.test.ts src/domain/moduleCatalog.test.ts src/app/router.test.ts
```

Expected: 全部 PASS；本次不修改前端源码。

- [ ] **Step 3: 运行部署与改动映射检查**

Run:

```powershell
Set-Location ..
npm run test:server-package
npm run server:package:dry-run
npm run check:changed
git diff --check
git status --short --branch
```

Expected: 所有命令成功；工作区只包含计划允许的文件；没有发布产物被暂存。

- [ ] **Step 4: 请求代码审查并处理发现**

按 `superpowers:requesting-code-review` 对 `eee310eb..HEAD` 审查：

```text
重点核对普通文本入口是否只能在成功只读 trace 后生效、参数修复和 execution
边界是否保持、敏感输出是否仍经原过滤链，以及部署门禁是否在容器重建前失败且不打印私有配置。
```

如审查提出问题，按 `superpowers:receiving-code-review` 逐条验证后修改，并重新运行受影响的最小测试与本任务完整检查。

---

### Task 4: 合并、发布、私有 Compose 配置与生产回归

**Files:**
- Remote-only private file: `/home/tosadmin/TOS/docker-compose.tos.yml`
- Remote-only private backup: `/home/tosadmin/TOS/backups/docker-compose.tos.yml.<timestamp>`
- Remote-only data directory: `/home/tosadmin/TOS/backend-data`

**Interfaces:**
- Consumes: 已审查且验证通过的 `codex/fix-agent-final-response-persistence`
- Produces: Gitea `main` 新 release、北京服务器新版本、可重启后仍存在的合成 Agent 会话

- [ ] **Step 1: 推送修复分支并 fast-forward 合并 Gitea main**

先确认分支和工作区，再推送当前分支；在干净主线工作区只执行 fast-forward：

```powershell
git status --short --branch
git push -u gitea codex/fix-agent-final-response-persistence
git fetch gitea main --prune
git merge-base --is-ancestor gitea/main HEAD
git push gitea HEAD:main
```

Expected: push 成功且远端 `main` 指向修复提交；不使用 force push。

- [ ] **Step 2: 等待并核对 semantic-release 产物**

反复使用只读 fetch 核对远端 `main` 和新 tag，直到 release commit 出现；记录实际版本，不预设版本号：

```powershell
git fetch gitea main --tags --prune
git log -3 --oneline --decorate gitea/main
git tag --points-at gitea/main
```

Expected: `gitea/main` 指向新的 `chore(release)` 提交，且同提交存在对应版本 tag。

- [ ] **Step 3: 备份并修改服务器私有 Compose**

在远端只执行结构化修改，不把 Compose 内容回显到本地：

```bash
cd /home/tosadmin/TOS
stamp="$(date +%Y%m%d%H%M%S)"
mkdir -p backups backend-data
cp -a docker-compose.tos.yml "backups/docker-compose.tos.yml.$stamp"
```

随后用不回显文件内容的远端 Python 定向补丁为 `tos-backend` 的现有 mapping/list 增加配置：

```bash
python3 - <<'PY'
from pathlib import Path

compose_path = Path("docker-compose.tos.yml")
lines = compose_path.read_text(encoding="utf-8").splitlines()

service_start = next(
    index for index, line in enumerate(lines)
    if line == "  tos-backend:"
)

def service_end() -> int:
    for index in range(service_start + 1, len(lines)):
        line = lines[index]
        if line and not line.startswith(" "):
            return index
        if line.startswith("  ") and not line.startswith("    ") and line.endswith(":"):
            return index
    return len(lines)

def section_end(section_start: int) -> int:
    for index in range(section_start + 1, service_end()):
        line = lines[index]
        if line.startswith("    ") and not line.startswith("      "):
            return index
    return service_end()

if not any(
    line.lstrip().startswith("TMS_BACKEND_DATA_DIR:")
    for line in lines[service_start + 1:service_end()]
):
    environment_start = next(
        (
            index for index in range(service_start + 1, service_end())
            if lines[index] == "    environment:"
        ),
        None,
    )
    if environment_start is None:
        lines[service_end():service_end()] = [
            "    environment:",
            "      TMS_BACKEND_DATA_DIR: /app/backend-data",
        ]
    else:
        lines[section_end(environment_start):section_end(environment_start)] = [
            "      TMS_BACKEND_DATA_DIR: /app/backend-data"
        ]

volumes_start = next(
    (
        index for index in range(service_start + 1, service_end())
        if lines[index] == "    volumes:"
    ),
    None,
)
if volumes_start is None:
    lines[service_end():service_end()] = [
        "    volumes:",
        "      - ./backend-data:/app/backend-data",
    ]
elif not any(
    "/app/backend-data" in line
    for line in lines[volumes_start + 1:section_end(volumes_start)]
):
    lines[section_end(volumes_start):section_end(volumes_start)] = [
        "      - ./backend-data:/app/backend-data"
    ]

compose_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
PY
```

补丁必须保留原有 environment、secret mounts 和其他服务；完成后只运行以下无敏感输出检查：

```bash
sudo docker compose -f docker-compose.tos.yml config --quiet
sudo docker compose -f docker-compose.tos.yml config --format json | python3 -c 'import json,os,sys; c=json.load(sys.stdin); s=c["services"]["tos-backend"]; expected_source=os.path.realpath("/home/tosadmin/TOS/backend-data"); assert s["environment"]["TMS_BACKEND_DATA_DIR"]=="/app/backend-data"; assert any(v.get("type")=="bind" and isinstance(v.get("source"),str) and os.path.realpath(v["source"])==expected_source and v.get("target")=="/app/backend-data" for v in s["volumes"]); print("AGENT_PERSISTENCE_OK")'
```

Expected: 只输出 `AGENT_PERSISTENCE_OK`；任何失败立即恢复时间戳备份并停止部署。

- [ ] **Step 4: 从干净 Gitea main 部署北京服务器**

使用独立干净部署 clone，使 `HEAD == gitea/main`，安装项目已有依赖后先 dry-run 再真实部署：

```powershell
npm run server:deploy:beijing -- -DryRun -SkipFetch
npm run server:deploy:beijing -- -SkipFetch
```

Expected: 门禁通过；输出实际包名与 `deployId`；后端版本等于 Task 4 Step 2 的 release tag；前端和 `/health` 正常。

- [ ] **Step 5: 执行生产双 Excel 与重启持久化回归**

通过服务器本机 API 创建两个仅含通用测试数据的 `.xlsx`，上传到同一个新 Agent thread 并发起分析；只记录 shape 级结果：

```text
- 两次 inspect_excel_structure 的 status 均为 succeeded。
- 两次 normalizedArguments 的键均严格等于 ["attachment_id"]。
- execution 工具调用次数为 0。
- Run 最终状态不是 failed，公开结果不含内部路径、附件正文、Token 或工具协议名。
```

记录合成 thread id 后执行：

```bash
cd /home/tosadmin/TOS
sudo docker compose -f docker-compose.tos.yml restart tos-backend
```

等待 `/health` 恢复，再查询同一 thread；Expected: thread、附件元数据和消息仍存在，证明 bind mount 生效。删除远端合成 Excel 临时源文件，保留 Agent 运行记录作为持久化证据。

- [ ] **Step 6: 记录交付和不可恢复项**

最终报告必须列出：修改文件、提交与实际版本、各验证命令结果、生产 package/deployId、容器 mount/env 证据、双 Excel 结果、重启后会话证据。明确说明旧容器中已丢失的历史会话和附件无法恢复，原业务 Excel 仍需用户重新上传；不声称已用原业务文件完成回归。

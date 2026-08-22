# TOS Migrator sudo Docker Compatibility Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让生产 POSIX CLI 通过非交互式 sudo 执行迁移器的固定 Docker 命令，同时修复 Runbook 重复归档校验并重新生成、上传可信服务器包。

**Architecture:** 保持迁移函数的 `RunCommand` 注入接口和 `inventory|copy|verify` 三动作不变，只在 CLI 最后一层 `_subprocess_run()` 校验固定 `docker` 命令并做平台前缀转换。Runbook 回归测试从 Markdown 提取真实 Python heredoc，用临时归档执行，避免再次出现只通过语法但运行时 `TarFile is closed` 的错误。

**Tech Stack:** Python 3、`unittest`、`unittest.mock`、`tarfile`、Bash、Node.js 工程入口、Git、SSH/SCP。

## Global Constraints

- POSIX CLI 精确执行 `sudo -n -- docker ...`；Windows 精确执行原始 `docker ...`。
- 不先尝试直接 Docker，不在失败后重试或回退。
- 空命令或非 Docker 命令不得调用子进程，必须进入现有固定脱敏错误路径。
- 内部 `RunCommand` 注入收到的命令、三个 CLI 动作、参数、JSON 输出和固定数据源不变。
- 不新增环境变量、CLI 参数、服务器 wrapper、Docker group、sudoers 或 Docker socket 改动。
- 不清理 `tos-backend-20260822-01`；新包只上传到 `tos-backend-20260822-02`。
- 重新上传不构成停机授权；本计划不得停止、重命名或删除生产容器。
- 保护四个既有未跟踪设计/计划文件，禁止加入任何提交。

---

### Task 1: CLI sudo Docker 平台边界

**Files:**
- Modify: `scripts/server/migrate-backend-data.py:3193-3194`
- Test: `scripts/server/test_migrate_backend_data.py`

**Interfaces:**
- Consumes: `_subprocess_run(command: Sequence[str]) -> subprocess.CompletedProcess[str]`，输入来自迁移器内部固定 Docker 命令。
- Produces: POSIX 子进程 argv `['sudo', '-n', '--', 'docker', ...]`；Windows argv 保持 `['docker', ...]`。

- [ ] **Step 1: 写入平台 argv 和拒绝边界的失败测试**

在 `BackendDataMigrationTests` 的 CLI 测试附近加入：

```python
def test_cli_subprocess_uses_noninteractive_sudo_for_docker_on_posix(self) -> None:
    command = ["docker", "inspect", "--format", "{{.Id}}", "tos-backend"]
    completed = subprocess.CompletedProcess(command, 0, stdout="id\n", stderr="")
    with (
        mock.patch.object(MIGRATION_MODULE.os, "name", "posix"),
        mock.patch.object(MIGRATION_MODULE.subprocess, "run", return_value=completed) as run,
    ):
        result = MIGRATION_MODULE._subprocess_run(command)
    self.assertIs(result, completed)
    run.assert_called_once_with(
        ["sudo", "-n", "--", *command],
        check=False,
        text=True,
        capture_output=True,
    )

def test_cli_subprocess_keeps_direct_docker_on_windows(self) -> None:
    command = ["docker", "inspect", "--format", "{{.Id}}", "tos-backend"]
    completed = subprocess.CompletedProcess(command, 0, stdout="id\n", stderr="")
    with (
        mock.patch.object(MIGRATION_MODULE.os, "name", "nt"),
        mock.patch.object(MIGRATION_MODULE.subprocess, "run", return_value=completed) as run,
    ):
        result = MIGRATION_MODULE._subprocess_run(command)
    self.assertIs(result, completed)
    run.assert_called_once_with(command, check=False, text=True, capture_output=True)

def test_cli_subprocess_rejects_commands_outside_fixed_docker_boundary(self) -> None:
    for command in ([], ["python", "-c", "private-value"]):
        with self.subTest(command=command):
            with mock.patch.object(MIGRATION_MODULE.subprocess, "run") as run:
                with self.assertRaises(MigrationStateError):
                    MIGRATION_MODULE._subprocess_run(command)
            run.assert_not_called()
```

- [ ] **Step 2: 写入 sudo 失败仍脱敏的失败测试**

```python
def test_posix_sudo_docker_failure_is_sanitized_by_cli(self) -> None:
    output = io.StringIO()
    error_output = io.StringIO()
    completed = subprocess.CompletedProcess(
        ["sudo", "-n", "--", "docker"],
        1,
        stdout="",
        stderr="private sudo diagnostic",
    )
    with contextlib.redirect_stdout(output), contextlib.redirect_stderr(error_output):
        with (
            mock.patch.object(MIGRATION_MODULE, "APPROVED_TOS_ROOT", self.root),
            mock.patch.object(MIGRATION_MODULE.os, "name", "posix"),
            mock.patch.object(MIGRATION_MODULE.subprocess, "run", return_value=completed),
            mock.patch.object(
                sys,
                "argv",
                [
                    "migrate-backend-data.py",
                    "inventory",
                    "--tos-root",
                    str(self.root),
                    "--migration-id",
                    "migration-001",
                ],
            ),
        ):
            self.assertEqual(main(), 2)
    self.assertEqual(output.getvalue(), "")
    self.assertEqual(error_output.getvalue(), "Migration action failed safely.\n")
    self.assertNotIn("private sudo diagnostic", error_output.getvalue())
```

- [ ] **Step 3: 运行聚焦测试确认 RED**

```powershell
python -m unittest `
  scripts.server.test_migrate_backend_data.BackendDataMigrationTests.test_cli_subprocess_uses_noninteractive_sudo_for_docker_on_posix `
  scripts.server.test_migrate_backend_data.BackendDataMigrationTests.test_cli_subprocess_keeps_direct_docker_on_windows `
  scripts.server.test_migrate_backend_data.BackendDataMigrationTests.test_cli_subprocess_rejects_commands_outside_fixed_docker_boundary `
  scripts.server.test_migrate_backend_data.BackendDataMigrationTests.test_posix_sudo_docker_failure_is_sanitized_by_cli -v
```

Expected: POSIX argv、非 Docker 拒绝和 sudo 脱敏测试失败；Windows 旧行为可以先通过。

- [ ] **Step 4: 实现最小 CLI 平台转换**

```python
def _subprocess_run(command: Sequence[str]) -> subprocess.CompletedProcess[str]:
    if not command or command[0] != "docker":
        raise MigrationStateError(CLI_FAILURE_MESSAGE)
    cli_command = list(command) if os.name == "nt" else ["sudo", "-n", "--", *command]
    return subprocess.run(cli_command, check=False, text=True, capture_output=True)
```

- [ ] **Step 5: 运行迁移器专项确认 GREEN**

```powershell
python -m unittest scripts/server/test_migrate_backend_data.py -v
```

Expected: 全部通过；仅保留现有 Windows capability skips。

- [ ] **Step 6: 提交迁移器修复**

```powershell
git status --short --branch
git add -- scripts/server/migrate-backend-data.py scripts/server/test_migrate_backend_data.py
git diff --cached --check
git commit -m "fix: 兼容生产迁移器 sudo Docker"
```

### Task 2: Runbook 重复归档校验运行时回归

**Files:**
- Modify: `docs/server-deployment-runbook.md:485-511`
- Test: `scripts/server/test_backend_persistence_runbook.py`

**Interfaces:**
- Consumes: Runbook 第 2 阶段 `python3 - "$TOS_ARCHIVE" "$TOS_EXPECTED_COMMIT" <<'PY'` 的真实 heredoc。
- Produces: 在打开的 `tarfile.TarFile` 生命周期内完成 manifest 和两个工具逐字节 SHA256 校验。

- [ ] **Step 1: 写入真实临时归档行为测试**

在测试文件加入 `import tarfile`，并在 `RunbookExecutableContractTests` 增加：

```python
def test_tool_preparation_archive_validator_hashes_tools_while_archive_is_open(self) -> None:
    section = migration_section(self).split("### 2. 创建受限工具和状态目录", 1)[1].split(
        "### 3. 在线只读 inventory、容量、SQLite 和运行基线", 1
    )[0]
    match = re.search(
        r'python3 - "\$TOS_ARCHIVE" "\$TOS_EXPECTED_COMMIT" <<\'PY\'\r?\n(?P<code>.*?)\r?\nPY',
        section,
        flags=re.DOTALL,
    )
    self.assertIsNotNone(match)
    assert match is not None
    expected_commit = "f" * 40
    with tempfile.TemporaryDirectory() as temporary_root:
        root = Path(temporary_root)
        deploy = root / "deploy"
        deploy.mkdir()
        tools = {
            "deploy/migrate-backend-data.py": b"print('migrate')\n",
            "deploy/validate-backend-persistence.py": b"print('validate')\n",
        }
        manifest = {
            "kind": "tos-server-update",
            "gitCommit": expected_commit,
            "migrationTools": [
                {"path": path, "sha256": hashlib.sha256(payload).hexdigest()}
                for path, payload in tools.items()
            ],
        }
        (deploy / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        for path, payload in tools.items():
            (root / path).write_bytes(payload)
        archive_path = root / "server.tar.gz"
        with tarfile.open(archive_path, "w:gz") as archive:
            archive.add(deploy, arcname="deploy")
        result = subprocess.run(
            [sys.executable, "-c", match.group("code"), str(archive_path), expected_commit],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )
    self.assertEqual(result.returncode, 0, result.stderr.decode(errors="replace"))
```

- [ ] **Step 2: 运行聚焦测试确认 RED**

```powershell
python -m unittest `
  scripts.server.test_backend_persistence_runbook.RunbookExecutableContractTests.test_tool_preparation_archive_validator_hashes_tools_while_archive_is_open -v
```

Expected: FAIL，stderr 包含 `TarFile is closed`。

- [ ] **Step 3: 修复 Runbook Python 块缩进**

把 `tools = manifest.get("migrationTools")` 至工具哈希循环整体缩进到 `with tarfile.open(...) as archive:` 内；不改变白名单、commit 或哈希条件。

- [ ] **Step 4: 运行 Runbook 专项确认 GREEN**

```powershell
python -m unittest scripts/server/test_backend_persistence_runbook.py -v
```

Expected: 全部通过；仅保留现有 Windows capability skips。

- [ ] **Step 5: 提交 Runbook 修复**

```powershell
git status --short --branch
git add -- docs/server-deployment-runbook.md scripts/server/test_backend_persistence_runbook.py
git diff --cached --check
git commit -m "docs: 修复迁移工具归档校验流程"
```

### Task 3: 完整验证与 Gitea 集成

**Files:**
- Verify: `scripts/server/migrate-backend-data.py`
- Verify: `scripts/server/test_migrate_backend_data.py`
- Verify: `docs/server-deployment-runbook.md`
- Verify: `scripts/server/test_backend_persistence_runbook.py`

**Interfaces:**
- Consumes: Task 1 和 Task 2 的两个独立提交。
- Produces: 与最新 `gitea/main` 合并且通过完整服务器存储/打包检查的 commit。

- [ ] **Step 1: 运行全部相关检查**

```powershell
python -m unittest scripts/server/test_migrate_backend_data.py -v
python -m unittest scripts/server/test_backend_persistence_runbook.py -v
npm run test:server-storage
npm run test:server-package
python -m py_compile `
  scripts/server/migrate-backend-data.py `
  scripts/server/test_migrate_backend_data.py `
  scripts/server/test_backend_persistence_runbook.py
git diff --check
```

Expected: 所有命令退出码 `0`；skip 仅来自 Windows 缺少 POSIX symlink/FIFO/权限能力。

- [ ] **Step 2: 在 WSL 验证真实 POSIX 分支**

```powershell
wsl.exe bash -lc 'cd /mnt/c/Users/Jax_shi/.codex/worktrees/96f5/TOS-main && python3 -m unittest scripts/server/test_migrate_backend_data.py scripts/server/test_backend_persistence_runbook.py -v'
```

Expected: 退出码 `0`，POSIX sudo argv 测试通过。

- [ ] **Step 3: 自审安全边界**

```text
仅 _subprocess_run 修改生产命令
内部注入命令仍以 docker 开头
没有环境变量、wrapper、Docker group 或 sudoers 改动
sudo 非零 stderr 不进入 CLI 输出
Runbook 只改变错误缩进
四个既有未跟踪文件未进入 diff/index
```

- [ ] **Step 4: 合并最新 Gitea main 并重跑关键入口**

```powershell
git status --short --branch
git fetch gitea main
git merge --no-edit gitea/main
npm run test:server-storage
npm run test:server-package
git diff --check
```

- [ ] **Step 5: 推送功能分支和 Gitea main**

仅在 `git merge-base --is-ancestor gitea/main HEAD` 成功后执行：

```powershell
git push gitea codex/backend-persistence-bootstrap
git push gitea HEAD:main
git ls-remote gitea refs/heads/main refs/heads/codex/backend-persistence-bootstrap
```

Expected: 两个远端引用指向同一最终 commit；禁止 force push。

### Task 4: clean-main 打包和新编号上传

**Files:**
- Generate: `release/server/tos-server-update-*.tar.gz`
- Generate: `release/server/tos-server-update-*.tar.gz.sha256`
- Server-only: `/home/obito_li/TOS/.deploy_uploads/incoming/tos-backend-20260822-02/`

**Interfaces:**
- Consumes: Task 3 的最终 Gitea `main` commit。
- Produces: `gitBranch=main`、`gitDirty=false`、commit 精确匹配的正式归档和 sidecar。

- [ ] **Step 1: 从独立 clean main 克隆生成包**

使用下面的 PowerShell 表达式创建独立 shared clone 路径，切到最终 `main` commit；只为前端构建创建指向现有依赖的临时 junction：

```powershell
$packageRoot = Join-Path ([IO.Path]::GetTempPath()) (
  "tos-main-package-" + [guid]::NewGuid().ToString("N")
)
```

然后运行：

```powershell
npm run server:package
```

- [ ] **Step 2: 独立验证归档**

用 Python `tarfile` 和 `hashlib` 断言：

```text
sidecar SHA256 == 归档实际 SHA256
deploy/manifest.json gitBranch == main
deploy/manifest.json gitCommit == 最终远端 main commit
gitDirty == false
migrationTools 精确为两个路径且逐字节 SHA256 匹配
归档无绝对路径或 .. 条目
```

- [ ] **Step 3: 上传到新迁移编号**

只创建并写入：

```text
/home/obito_li/TOS/.deploy_uploads/incoming/tos-backend-20260822-02/
```

目录 mode `0700`，归档和 sidecar mode `0600`。先上传为隐藏 `.uploading` 名称，服务器核对独立人工 SHA 后原子改名；不得覆盖已有文件。

- [ ] **Step 4: 服务器端只读终检并停止**

确认目录中精确只有归档和 sidecar、无 `.uploading`，运行 `sha256sum -c`。报告包名、版本、commit、SHA 和路径；不解包、不运行 `inventory`，更不得停止生产容器。

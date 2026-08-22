# TOS Backend Persistence Bootstrap Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在不升级 TOS 版本的前提下，把生产 `tos-backend` 的容器内数据迁移到 `/home/obito_li/TOS/data/`，经过 24 小时隔离观察后安全纳入正常 Compose 管理。

**Architecture:** 保留现有两个自包含 Python 工具：迁移器负责固定源复制、容量门禁、独立复验和发布，校验器负责 Compose 与运行容器的持久化契约。标准服务器包携带工具及哈希，但迁移阶段只解包工具、不执行应用部署；生产切换使用离线候选、在线隔离容器和明确状态机，开放流量后不允许恢复过期旧数据。

**Tech Stack:** Python 3、Node.js `node:test`、Bash、PowerShell、Docker Compose、SQLite、现有服务器打包工具。

## Global Constraints

- 权威规格：`docs/superpowers/specs/2026-08-21-tos-backend-persistence-bootstrap-design.md`。
- TOS 根目录固定为 `/home/obito_li/TOS`。
- 迁移源固定为 `tos-backend:/app/data/.` 与 `tos-backend:/app/uploads/.`；不得添加 `--container` 或源路径覆盖参数。
- `inventory` 标准输出严格只有 `container_running`、`free_bytes`、`targets_ready`。
- 不放宽路径、符号链接、哈希、权限、脱敏或 Docker 对象白名单。
- 同版本迁移禁止 build、pull、产品升级和普通部署。
- 北京测试服务器继续使用 `/app/backend-data` 单挂载契约。
- 不执行 `docker commit`，不执行全局 Docker prune，不触及同事目录或共享服务。
- 生产 Compose、环境变量、Token、原始日志和业务文件名不得写入 Git 或终端输出。
- 当前 worktree 已有 Tasks 1–3 的未提交实现；只增量修正，不回滚现有改动。
- 每个 commit、push、merge、上传、停容器和删除容器步骤都需要当时的明确授权。

---

## File Structure

- Modify: `scripts/server/validate-backend-persistence.py` — 增加公共服务器三挂载及运行时 inspect 校验，保留北京单挂载兼容。
- Modify: `scripts/server/test_validate_backend_persistence.py` — Compose、inspect、重复目标、Image ID 和脱敏用例。
- Modify: `scripts/server/migrate-backend-data.py` — 容量/inode 门禁、受限状态、uploads 合并和补偿发布。
- Modify: `scripts/server/test_migrate_backend_data.py` — 迁移器新增边界与失败恢复测试。
- Modify: `scripts/engineering/package-server-update.mjs` — 打包迁移器、写入工具哈希和归档 SHA-256。
- Modify: `scripts/engineering/package-server-update.test.mjs` — 归档、manifest、部署顺序和 Linux 控制流契约。
- Modify: `scripts/server/apply-server-update.sh` — 公共服务器三挂载的发布前后门禁。
- Modify: `scripts/server/deploy-beijing-from-local.ps1.txt` — 显式关闭公共服务器 uploads 契约，保持北京现状。
- Modify: `scripts/engineering/run-checks.mjs` — 继续纳入完整服务器存储测试。
- Modify: `package.json` — 把 Runbook 契约测试加入 `test:server-storage`。
- Create: `scripts/server/test_backend_persistence_runbook.py` — 执行并验证 Runbook 内 phase writer 与 diff classifier 的真实行为。
- Modify: `docs/server-deployment-runbook.md` — 重写同版本持久化迁移、观察和纳管章节。

### Task 1: 扩展 Compose 与运行时持久化校验器

**Files:**
- Modify: `scripts/server/validate-backend-persistence.py:10-66`
- Modify: `scripts/server/test_validate_backend_persistence.py`

**Interfaces:**
- Consumes: Compose `config --format json` 或 `docker inspect tos-backend` JSON。
- Produces: `BindMountExpectation(host_dir: Path, container_dir: PurePosixPath)`。
- Produces: `validate_compose_persistence(compose: Mapping[str, object], expected_data_dir: PurePosixPath, expectations: Sequence[BindMountExpectation]) -> None`。
- Produces: `validate_runtime_persistence(containers: object, expected_data_dir: PurePosixPath, expected_image_id: str | None, expectations: Sequence[BindMountExpectation]) -> None`。
- Preserves: `validate_backend_persistence(compose: Mapping[str, object], expected_host_dir: Path, expected_container_dir: PurePosixPath) -> None` 单挂载包装器。

- [x] **Step 1: 写三挂载和运行时失败测试**

```python
def test_accepts_public_server_three_mount_contract(self) -> None:
    compose = {
        "services": {
            "tos-backend": {
                "environment": {"TMS_BACKEND_DATA_DIR": "/app/data"},
                "volumes": [
                    {"type": "bind", "source": str(self.backend), "target": "/app/data"},
                    {"type": "bind", "source": str(self.uploads), "target": "/app/data/uploads"},
                    {"type": "bind", "source": str(self.uploads), "target": "/app/uploads"},
                ],
            }
        }
    }
    expectations = (
        BindMountExpectation(self.backend, PurePosixPath("/app/data")),
        BindMountExpectation(self.uploads, PurePosixPath("/app/data/uploads")),
        BindMountExpectation(self.uploads, PurePosixPath("/app/uploads")),
    )
    validate_compose_persistence(
        compose=compose,
        expected_data_dir=PurePosixPath("/app/data"),
        expectations=expectations,
    )

def test_runtime_rejects_wrong_image_or_duplicate_upload_target(self) -> None:
    containers = [{
        "Image": "sha256:wrong",
        "Config": {"Env": ["TMS_BACKEND_DATA_DIR=/app/data"]},
        "Mounts": [
            {"Type": "bind", "Source": str(self.backend), "Destination": "/app/data"},
            {"Type": "bind", "Source": str(self.uploads), "Destination": "/app/data/uploads"},
            {"Type": "bind", "Source": str(self.uploads), "Destination": "/app/uploads"},
            {"Type": "bind", "Source": str(self.uploads), "Destination": "/app/uploads"},
        ],
    }]
    with self.assertRaises(PersistenceContractError):
        validate_runtime_persistence(
            containers=containers,
            expected_data_dir=PurePosixPath("/app/data"),
            expected_image_id="sha256:expected",
            expectations=expectations,
        )
```

覆盖：任一 uploads mount 缺失、同一 target 重复、非 bind、错误 realpath、错误 `TMS_BACKEND_DATA_DIR`、错误 Image ID、inspect 不是单元素数组、悬空链接和异常解析。

- [x] **Step 2: 运行测试确认新契约尚未实现**

Run: `python -m unittest scripts/server/test_validate_backend_persistence.py -v`

Expected: FAIL，提示 `BindMountExpectation` 或新校验函数不存在。

- [x] **Step 3: 实现统一挂载匹配函数**

```python
CLI_FAILURE_MESSAGE = "Backend data persistence preflight failed."


@dataclass(frozen=True)
class BindMountExpectation:
    host_dir: Path
    container_dir: PurePosixPath


def _validate_mounts(
    mounts: object,
    expectations: Sequence[BindMountExpectation],
    *,
    target_key: str,
    source_key: str,
    type_key: str,
) -> None:
    if not isinstance(mounts, list):
        raise PersistenceContractError(CLI_FAILURE_MESSAGE)
    for expectation in expectations:
        expected_source = expectation.host_dir.resolve(strict=True)
        matches = [
            mount for mount in mounts
            if isinstance(mount, dict)
            and mount.get(target_key) == str(expectation.container_dir)
        ]
        if len(matches) != 1 or matches[0].get(type_key) != "bind":
            raise PersistenceContractError(CLI_FAILURE_MESSAGE)
        source = matches[0].get(source_key)
        if not isinstance(source, str) or Path(source).resolve(strict=True) != expected_source:
            raise PersistenceContractError(CLI_FAILURE_MESSAGE)
```

Compose 使用 `target/source/type`，inspect 使用 `Destination/Source/Type`。`validate_runtime_persistence` 还要从 `Config.Env` 精确解析一个 `TMS_BACKEND_DATA_DIR`，并在传入 `expected_image_id` 时比较容器顶层 `Image`。

- [x] **Step 4: 扩展 CLI 且保持北京兼容**

CLI 保留现有参数并新增：

```text
--input-kind compose|inspect
--expected-shared-uploads-host-dir /home/obito_li/TOS/data/uploads
--expected-image-id sha256:expected
```

默认 `--input-kind compose`；未传 uploads 参数时只校验现有单挂载。任何参数组合错误仍只输出 `Backend data persistence preflight failed.` 并退出 2。

- [x] **Step 5: 运行校验器测试**

Run: `python -m unittest scripts/server/test_validate_backend_persistence.py -v`

Expected: PASS，包括单挂载旧用例和三挂载新用例。

- [ ] **Step 6: Commit（仅在获得明确授权后）**

```bash
git status --short --branch
git add scripts/server/validate-backend-persistence.py scripts/server/test_validate_backend_persistence.py
git commit -m "feat: 扩展后端持久化挂载校验"
```

### Task 2: 增加容量、inode 与重试状态门禁

**Files:**
- Modify: `scripts/server/migrate-backend-data.py:35-210`
- Modify: `scripts/server/test_migrate_backend_data.py:108-277`

**Interfaces:**
- Produces: `SourceUsage(total_bytes: int, file_count: int)`。
- Produces: `CapacitySnapshot(migration_id: str, container_id: str, source_usage: SourceUsage, required_bytes: int, required_inodes: int)`。
- Produces: `required_free_bytes(usage: SourceUsage) -> int`、`required_free_inodes(usage: SourceUsage) -> int`。
- Preserves: `inventory_backend_data(root: Path, migration_id: str, run_command: RunCommand) -> MigrationInventory`；测试通过 patch 模块函数注入容量边界。
- Persists: `state/migrations/$TOS_MIGRATION_ID/capacity.json`，权限 `600`，只包含聚合数字、Container ID 和计算结果。

- [x] **Step 1: 写容量边界失败测试**

```python
def test_inventory_marks_targets_unready_when_capacity_is_short(self) -> None:
    usage = SourceUsage(total_bytes=10_000, file_count=100)
    self.assertEqual(required_free_bytes(usage), 1_073_761_824)
    def run_command(command: list[str]) -> subprocess.CompletedProcess[str]:
        return subprocess.CompletedProcess(command, 0, stdout="true\n", stderr="")
    with (
        mock.patch.object(MIGRATION_MODULE, "_read_source_usage", return_value=usage),
        mock.patch.object(MIGRATION_MODULE.shutil, "disk_usage", return_value=SimpleNamespace(free=1_000)),
        mock.patch.object(MIGRATION_MODULE.os, "statvfs", return_value=SimpleNamespace(f_favail=500)),
    ):
        result = inventory_backend_data(self.root, "migration-001", run_command)
    self.assertFalse(result.targets_ready)
```

另测：恰好达到阈值、inode 不足、最终目录已存在返回 `targets_ready=False`、符号链接仍抛异常、停止容器有匹配 `capacity.json` 时可重试、停止容器没有基线时安全返回不可继续。

- [x] **Step 2: 运行迁移器测试确认失败**

Run: `python -m unittest scripts/server/test_migrate_backend_data.py -v`

Expected: FAIL，原因是容量模型和持久化快照尚不存在。

- [x] **Step 3: 实现精确容量公式和受限快照**

```python
@dataclass(frozen=True)
class SourceUsage:
    total_bytes: int
    file_count: int


@dataclass(frozen=True)
class CapacitySnapshot:
    migration_id: str
    container_id: str
    source_usage: SourceUsage
    required_bytes: int
    required_inodes: int


def required_free_bytes(usage: SourceUsage) -> int:
    margin = max(1024**3, (usage.total_bytes + 4) // 5)
    return usage.total_bytes * 2 + margin


def required_free_inodes(usage: SourceUsage) -> int:
    return usage.file_count * 2 + (usage.file_count + 4) // 5
```

运行中容器使用固定 `docker exec tos-backend python -c SOURCE_USAGE_SCRIPT`。脚本内容定义为常量，不拼接用户输入，也不输出遍历路径：

```python
SOURCE_USAGE_SCRIPT = """import json
import os

total_bytes = 0
file_count = 0
pending = ['/app/data', '/app/uploads']
while pending:
    directory = pending.pop()
    with os.scandir(directory) as entries:
        for entry in entries:
            if entry.is_symlink():
                raise SystemExit(2)
            if entry.is_dir(follow_symlinks=False):
                pending.append(entry.path)
            elif entry.is_file(follow_symlinks=False):
                total_bytes += entry.stat(follow_symlinks=False).st_size
                file_count += 1
            else:
                raise SystemExit(2)
print(json.dumps({'total_bytes': total_bytes, 'file_count': file_count}, sort_keys=True))
"""
```

调用方先创建模式 `700` 的迁移状态目录。inventory 用临时文件、`os.fsync`、`os.replace` 写 `capacity.json`，并强制 `0o600`；它不自行创建状态目录。

- [x] **Step 4: 让 copy 使用匹配的容量基线**

`copy` 必须验证 capacity 中的 migration ID 和 Container ID 与当前停止容器一致，再重新检查宿主机 free bytes/inodes；不重新启动容器，也不信任过期或可被同组写入的状态文件。

- [x] **Step 5: 确认 inventory 公共输出未扩大**

Run: `npm run test:server-storage`

Expected: JSON 键集合仍严格等于 `container_running`、`free_bytes`、`targets_ready`，容量文件不包含源路径、业务文件名或摘要。

- [ ] **Step 6: Commit（仅在获得明确授权后）**

```bash
git status --short --branch
git add scripts/server/migrate-backend-data.py scripts/server/test_migrate_backend_data.py
git commit -m "feat: 添加后端迁移容量门禁"
```

### Task 3: 合并 uploads 并实现补偿发布

**Files:**
- Modify: `scripts/server/migrate-backend-data.py:212-248`
- Modify: `scripts/server/test_migrate_backend_data.py:384-450`

**Interfaces:**
- Produces: `merge_staged_uploads(backend_root: Path, uploads_root: Path) -> TreeDigest`。
- Produces: `RenamePath = Callable[[Path, Path], None]`。
- Produces: `publish_staged_directories(root: Path, migration_id: str, rename_path: RenamePath) -> None`。
- Persists: `phase.json` 中的 `verifying`、`publish_partial`、`published`。

- [x] **Step 1: 写 uploads 合并失败测试**

```python
def test_conflicting_nested_upload_stops_before_mutation(self) -> None:
    nested = self.staging / "backend" / "uploads" / "same.xlsx"
    legacy = self.staging / "uploads" / "same.xlsx"
    nested.parent.mkdir(parents=True)
    legacy.parent.mkdir(parents=True)
    nested.write_bytes(b"nested")
    legacy.write_bytes(b"legacy")
    with self.assertRaises(MigrationStateError):
        merge_staged_uploads(self.staging / "backend", self.staging / "uploads")
    self.assertEqual(nested.read_bytes(), b"nested")
    self.assertEqual(legacy.read_bytes(), b"legacy")
```

另测：仅 nested 存在时移动、仅 legacy 存在时保留、相同文件去重、目录/文件类型冲突、符号链接拒绝、verification 保持原始结构。

- [x] **Step 2: 写第二次 rename 失败测试**

注入 `rename_path`，让 uploads rename 抛 `OSError`；断言 backend 被移回 staging、final 均不存在。再让补偿 rename 也失败，断言 `phase.json.phase == "publish_partial"` 且 CLI 退出 2。

- [x] **Step 3: 运行失败测试**

Run: `python -m unittest scripts/server/test_migrate_backend_data.py -v`

Expected: FAIL，原因是 staging 合并和补偿发布接口不存在。

- [x] **Step 4: 实现先扫描、后变换的合并**

在修改任何文件前完成全量相对路径冲突扫描。无冲突后，唯一文件使用同文件系统 rename，重复且摘要相同的 nested 文件删除；最后只删除已经为空的 `backend/uploads`。verification 不参与变换。

- [x] **Step 5: 实现补偿发布与原子 phase 写入**

```python
rename_path(backend_staging, backend_target)
try:
    rename_path(uploads_staging, uploads_target)
except OSError as publish_error:
    try:
        rename_path(backend_target, backend_staging)
    except OSError as rollback_error:
        write_phase(state_root, "publish_partial")
        raise MigrationStateError(CLI_FAILURE_MESSAGE) from rollback_error
    raise MigrationStateError(CLI_FAILURE_MESSAGE) from publish_error
write_phase(state_root, "published")
```

phase 文件只保存 migration ID、阶段、时间、Container ID、Image ID 和脱敏结果，模式 `600`。

- [x] **Step 6: 运行服务器存储测试**

Run: `npm run test:server-storage`

Expected: PASS，包含摘要、合并、补偿、重试和脱敏用例。

- [ ] **Step 7: Commit（仅在获得明确授权后）**

```bash
git status --short --branch
git add scripts/server/migrate-backend-data.py scripts/server/test_migrate_backend_data.py
git commit -m "feat: 安全发布后端迁移数据"
```

### Task 4: 把迁移器和工具哈希写入标准服务器包

**Files:**
- Modify: `scripts/engineering/package-server-update.mjs:63-214`
- Modify: `scripts/engineering/package-server-update.test.mjs`

**Interfaces:**
- Produces: `deploy/migrate-backend-data.py`、`manifest.migrationTools[]`、`${archivePath}.sha256`。

- [x] **Step 1: 写归档内容和哈希失败测试**

生成临时真实包，断言 tar entries 同时包含两个工具；读取 `deploy/manifest.json` 并逐项重新计算 SHA-256：

```javascript
async function sha256(path) {
  const content = await readFile(path)
  return createHash('sha256').update(content).digest('hex')
}

assert.deepEqual(
  manifest.migrationTools.map((entry) => entry.path),
  [
    'deploy/migrate-backend-data.py',
    'deploy/validate-backend-persistence.py',
  ],
)
assert.equal(await sha256(toolPath), entry.sha256)
const archiveHashLine = (await readFile(`${archivePath}.sha256`, 'utf8')).trim()
assert.equal(archiveHashLine.split(/\s+/)[0], await sha256(archivePath))
```

- [x] **Step 2: 运行服务器包测试确认失败**

Run: `npm run test:server-package`

Expected: FAIL，缺少迁移器、`migrationTools` 或归档 SHA 文件。

- [x] **Step 3: 阶段化两个 LF 工具并生成 manifest 哈希**

在 `stageDeployableFiles` 中先 `copyTextFileWithLf` 两个工具，再对 staging 内文件计算 SHA-256，最后写 manifest。工具条目按 path 排序，hash 使用 64 位小写十六进制。

- [x] **Step 4: 在 tar 成功后写归档 SHA-256 文件**

使用 Node `createHash('sha256')` 流式读取归档，并按以下形式写入；返回结果增加 `archiveSha256Path`，dry-run 不声称已生成文件。

```javascript
await writeFile(`${archivePath}.sha256`, `${archiveHash}  ${basename(archivePath)}\n`)
```

- [x] **Step 5: 运行包测试**

Run: `npm run test:server-package`

Expected: PASS，并保持现有版本记录、公告和前端构建测试不变。

- [ ] **Step 6: Commit（仅在获得明确授权后）**

```bash
git status --short --branch
git add scripts/engineering/package-server-update.mjs scripts/engineering/package-server-update.test.mjs
git commit -m "feat: 随服务器包交付迁移工具"
```

### Task 5: 把三挂载契约接入普通服务器部署门禁

**Files:**
- Modify: `scripts/server/apply-server-update.sh:10-163`
- Modify: `scripts/server/deploy-beijing-from-local.ps1.txt:206-305`
- Modify: `scripts/engineering/package-server-update.test.mjs:159-360`

**Interfaces:**
- Consumes: Task 1 校验器。
- Produces: 公共服务器启动前 Compose 和启动后 inspect 的三挂载门禁；北京仍为单挂载。

- [x] **Step 1: 写公共三挂载和北京单挂载测试**

扩展现有假 `sudo`/Docker/Compose fixture，真实运行发布脚本：

- 公共服务器 fixture 提供 `/app/data`、`/app/data/uploads`、`/app/uploads` 三个正确 bind mount，断言脚本通过持久化门禁并继续到后续 marker；
- 分别移除 `/app/data/uploads` 与 `/app/uploads`，断言脚本在 backup、source remove/copy、build、up 等任何变更 marker 前失败；
- 北京脚本通过假 Python validator 捕获实际 CLI 参数，断言仍只请求 `/app/backend-data` 的单挂载契约，不依赖源码文本搜索。

- [x] **Step 2: 写 Linux 失败控制流测试**

使用现有假 `sudo`/Docker fixture，让 uploads mount 缺失；断言退出只显示固定错误，且 backup、source remove/copy、build、up marker 都不存在。

- [x] **Step 3: 运行服务器包测试确认失败**

Run: `npm run test:server-package`

Expected: FAIL，当前脚本只验证 `/app/data`。

- [x] **Step 4: 实现公共/北京显式分支**

```bash
BACKEND_HOST_UPLOADS_DIR="${TOS_BACKEND_HOST_UPLOADS_DIR:-$ROOT/data/uploads}"
VALIDATE_SHARED_UPLOADS="${TOS_BACKEND_VALIDATE_SHARED_UPLOADS:-1}"
VALIDATOR_ARGS=(
  --expected-host-dir "$BACKEND_HOST_DATA_DIR"
  --expected-container-dir "$BACKEND_CONTAINER_DATA_DIR"
)
if [ "$VALIDATE_SHARED_UPLOADS" = "1" ]; then
  VALIDATOR_ARGS+=(--expected-shared-uploads-host-dir "$BACKEND_HOST_UPLOADS_DIR")
fi
```

公共脚本在任何备份或源替换前创建并验证两个宿主机目录。启动后把 `docker inspect` JSON 管道给 Task 1 校验器的 inspect 模式。北京调用显式设置开关为 `0`。

- [x] **Step 5: 运行包与工程入口测试**

Run: `npm run test:server-package`

Run: `node --test scripts/engineering/run-checks.test.mjs`

Expected: PASS；Windows 上 Linux-only 用例明确 skip，Linux 环境必须通过。

- [ ] **Step 6: Commit（仅在获得明确授权后）**

```bash
git status --short --branch
git add scripts/server/apply-server-update.sh scripts/server/deploy-beijing-from-local.ps1.txt scripts/engineering/package-server-update.test.mjs
git commit -m "fix: 校验服务器后端完整持久化挂载"
```

### Task 6: 重写生产 Runbook 并锁定命令契约

**Files:**
- Modify: `docs/server-deployment-runbook.md:335-496`
- Create: `scripts/server/test_backend_persistence_runbook.py`
- Modify: `package.json`
- Modify: `scripts/engineering/run-checks.mjs`

**Interfaces:**
- Produces: 工具交付、预检、离线候选、在线隔离、状态回滚、观察和 T+24 纳管的可执行章节。

- [x] **Step 1: 写 Runbook 可执行片段失败测试**

测试只提取两个带稳定 marker 的 Python 代码块并真实执行，不对说明文字做字符串搜索：

```python
def test_diff_classifier_accepts_only_allowed_path_boundaries(self) -> None:
    # 允许 /app/data、/app/uploads 及其子路径；拒绝 /app/database、空行和未知 action。
    # 失败输出只能是固定消息，不能泄露输入路径。


def test_phase_writer_atomically_writes_restricted_payload(self) -> None:
    # 只允许白名单 phase 和固定键；拒绝 symlink state dir。
    # 成功后 phase.json 模式为 0600，且没有残留临时文件。
```

`T+0/T+1h/T+6h/T+24h`、三个 mount、`protected-images.json`、工具调用路径、只读 SQLite URI 和禁止 `docker commit` 等说明性契约由 Task 6 的规格审查核对，不创建仅搜索文档文本的 change-detector 测试。

- [x] **Step 2: 运行失败测试**

Run: `python -m unittest scripts/server/test_backend_persistence_runbook.py -v`

Expected: FAIL，现有章节尚未提供带稳定 marker、可被测试提取执行的两个安全代码块。

- [x] **Step 3: 按规格重写章节**

章节顺序固定为：标准包只解工具 → 受限状态目录 → 在线 inventory → 只读 SQLite 基线 → 记录 UID/GID/Image/RestartPolicy → 停止和双复制 → uploads 合并/补偿发布 → 离线 candidate → 在线隔离 → 分阶段回滚 → 四个观察点 → T+24 Compose 纳管。

SQLite 代码必须先 `is_file()` 且拒绝 symlink，再使用：

```python
uri = "file:/app/data/tos-agent/agent.sqlite3?mode=ro"
with sqlite3.connect(uri, uri=True) as connection:
    connection.execute("PRAGMA query_only = ON")
    integrity = connection.execute("PRAGMA integrity_check").fetchone()[0]
```

- [x] **Step 4: 写受控 phase 和 docker diff 命令**

phase 写入使用临时文件、文件 `fsync`、`os.replace` 和父目录 `fsync`，不把 Compose 或环境写入 JSON。代码块前后使用 `BACKEND_PHASE_WRITER_BEGIN` / `BACKEND_PHASE_WRITER_END` marker，供行为测试提取执行。以下片段仅表达核心提交顺序；实际函数还必须执行既有记录校验、状态转换与 descriptor 清理：

```python
def write_phase(state_dir: Path, payload: Mapping[str, str]) -> None:
    allowed_keys = {"migration_id", "phase", "recorded_at", "container_id", "image_id", "result"}
    if set(payload) != allowed_keys or state_dir.is_symlink() or not state_dir.is_dir():
        raise SystemExit(2)
    target = state_dir / "phase.json"
    temporary = state_dir / f".phase.{os.getpid()}.tmp"
    descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
        json.dump(payload, handle, sort_keys=True)
        handle.write("\n")
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temporary, target)
    directory_fd = os.open(state_dir, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(directory_fd)
    finally:
        os.close(directory_fd)
```

`docker diff` 标准输出只通过管道交给受测试锁定的内联 Python 分类器；分类器只输出固定 PASS/FAIL，不显示路径。代码块前后使用 `BACKEND_DIFF_CLASSIFIER_BEGIN` / `BACKEND_DIFF_CLASSIFIER_END` marker，供行为测试提取执行。

分类器核心必须使用路径边界比较，不能用宽泛字符串包含判断：

```python
import sys

allowed_roots = ("/app/data", "/app/uploads")
valid = True
for raw_line in sys.stdin:
    action_and_path = raw_line.rstrip("\n").split(" ", 1)
    if len(action_and_path) != 2 or action_and_path[0] not in {"A", "C", "D"}:
        valid = False
        continue
    path = action_and_path[1]
    if not any(path == root or path.startswith(f"{root}/") for root in allowed_roots):
        valid = False
if not valid:
    print("Container recovery diff check failed.", file=sys.stderr)
    raise SystemExit(2)
print("CONTAINER_DIFF_OK")
```

- [x] **Step 5: 加入工程入口并运行测试**

把新测试加入 `test:server-storage`，并确保 `run-checks.mjs` 的服务器存储入口仍调用该 script。

Run: `npm run test:server-storage`

Expected: PASS。

- [ ] **Step 6: Commit（仅在获得明确授权后）**

```bash
git status --short --branch
git add docs/server-deployment-runbook.md scripts/server/test_backend_persistence_runbook.py package.json scripts/engineering/run-checks.mjs
git commit -m "docs: 重写后端持久化迁移流程"
```

### Task 7: 完成本地专项验证和独立复审

**Files:**
- Verify only; 修复时只修改前述范围内文件。

**Interfaces:**
- Produces: 可复现的本地测试证据和无未解释差异的最终改动集。

- [x] **Step 1: 运行服务器存储测试**

Run: `npm run test:server-storage`

Expected: 全部 PASS；Windows 只允许符号链接权限限制导致的已说明 skip。

- [x] **Step 2: 运行服务器包与 Linux 契约测试**

Run: `npm run test:server-package`

Run: `node --test scripts/engineering/run-checks.test.mjs`

Expected: 当前平台可运行用例全部 PASS；Linux-only 用例在 Linux 补跑后必须 PASS。

- [x] **Step 3: 运行 Python 编译检查**

Run: `python -m compileall scripts/server/validate-backend-persistence.py scripts/server/migrate-backend-data.py scripts/server/test_validate_backend_persistence.py scripts/server/test_migrate_backend_data.py scripts/server/test_backend_persistence_runbook.py`

Expected: exit 0，无 SyntaxError。

- [x] **Step 4: 运行 Agent 存储相关回归**

Run: `cd tms-backend && python -W error -m unittest tests.test_tos_agent_store tests.test_tos_agent_service tests.test_tos_agent_api -v`

Expected: PASS，证明持久化路径设计未改变现有 Agent 存储契约。

- [x] **Step 5: 检查差异和文本卫生**

```bash
git status --short --branch
git diff --check
git diff --stat
```

Expected: 无空白错误；只有本计划列出的文件发生变化。

- [x] **Step 6: 请求独立两阶段复审**

第一阶段按已确认规格核对覆盖；第二阶段只审代码质量、安全边界和测试真实性。所有有效问题修复后重跑 Steps 1–5。

### Task 8: Gitea 集成与受控工具包交付（授权门禁）

**Files:**
- Git/Gitea and generated archive only。

- [ ] **Step 1: 获得 commit、push、merge 的新授权**

在执行前列出三个逻辑提交将包含的准确文件；没有授权则停在 Task 7。

- [ ] **Step 2: 检查分支和工作区后拆分提交**

```bash
git status --short --branch
git switch -c codex/backend-persistence-bootstrap
git add scripts/server/validate-backend-persistence.py scripts/server/test_validate_backend_persistence.py scripts/server/migrate-backend-data.py scripts/server/test_migrate_backend_data.py
git commit -m "feat: 添加后端持久化迁移工具"

git add scripts/engineering/package-server-update.mjs scripts/engineering/package-server-update.test.mjs scripts/server/apply-server-update.sh scripts/server/deploy-beijing-from-local.ps1.txt
git commit -m "fix: 校验服务器后端持久化挂载"

git add scripts/engineering/run-checks.mjs package.json docs/server-deployment-runbook.md scripts/server/test_backend_persistence_runbook.py docs/superpowers/specs/2026-08-21-tos-backend-persistence-bootstrap-design.md docs/superpowers/plans/2026-08-21-tos-backend-data-persistence.md
git commit -m "docs: 完善后端持久化迁移流程"
```

不得把其他三个目录整理计划、私有配置或生成包加入提交。

- [ ] **Step 3: 推送、合并到 Gitea main 并核对远端 commit**

执行项目前再次运行 `git status --short --branch`。当前分支落后于 `gitea/main` 时，先获取并合并主线，再完整重跑 Task 7：

```bash
git fetch gitea
git merge --no-edit gitea/main
git push -u gitea codex/backend-persistence-bootstrap
```

不做 force push。随后通过 Gitea 的常规合并流程把该分支合入 `main`；合并后从干净的 `main` worktree 读取 commit SHA。

- [ ] **Step 4: 从干净 main 生成正式服务器包**

Run: `npm run server:package`

Expected: 生成 `.tar.gz` 和 `.sha256`；manifest 的 `gitBranch` 为 `main`，`gitDirty=false`，两个工具哈希与归档内容一致。

- [ ] **Step 5: 获得上传生产服务器的独立授权**

上传前报告包名、产品版本、Git commit、归档 SHA-256 和目标 `/home/obito_li/TOS/.deploy_uploads/incoming/$TOS_MIGRATION_ID/`。没有授权不得连接服务器写入。

### Task 9: 生产只读预检与维护窗口迁移（授权门禁）

**Files:**
- Server-only under `/home/obito_li/TOS`。

- [ ] **Step 1: 校验包并只解两个工具**

服务器比较归档 SHA、manifest commit 和两个工具 SHA；拒绝额外路径。工具安装到 `ops/migrations/$TOS_MIGRATION_ID`，模式 `700`，不执行 `apply-server-update.sh`。验证完成后把包移入 `cache/deploy/applied/$TOS_MIGRATION_ID/`，登记“90 天且至少保留最近 10 个”的后续规则，本任务不执行历史包删除。

- [ ] **Step 2: 执行只读 inventory 和基线**

创建权限 `700` 的迁移状态目录；运行 `inventory` 并确认三个字段。用只读 SQLite URI记录完整性和聚合计数；记录数字 UID/GID、Container ID、Image ID、RestartPolicy、端口和网络，不输出环境。

- [ ] **Step 3: 报告预检并获得停机授权**

只报告：`targets_ready`、可用空间是否达到门槛、基线验证是否通过、预计 10–20 分钟维护窗口和准确回滚阶段。未经确认不停止容器。

- [ ] **Step 4: 停止、复制、复验和发布**

按状态机写 `source_stopped`，运行 `copy` 和 `verify`；冲突、摘要不一致、权限或补偿失败都停止，不清理现场。

- [ ] **Step 5: 启动离线候选并验证**

固定旧 Image ID，使用临时 override 和 `--pull never --no-deps` 启动 `tos-backend.candidate.$TOS_MIGRATION_ID`；不传 `--service-ports`、`--use-aliases`。通过容器内写入探针、三个 mount、只读 SQLite、内部健康和版本检查后停止候选。

- [ ] **Step 6: 启动在线隔离容器**

使用 `--pull never --no-deps --service-ports --use-aliases --name tos-backend`。命令开始后立即记录 `traffic_open`；无法证明端口未发布时也按该状态处理。验证失败不得自动启动旧数据。

- [ ] **Step 7: 执行 T+0 冒烟并开始观察**

检查旧 Agent 会话/附件、一次无公司数据的 Excel 只读分析、普通 Excel 上传下载和 Run Observer 新记录。写入 `observations.ndjson`，不记录正文或文件名。

### Task 10: T+24 正常 Compose 纳管（再次授权门禁）

**Files:**
- Server-only private Compose and `/home/obito_li/TOS/state/`。

- [ ] **Step 1: 完成 T+1h、T+6h、T+24h 观察**

每次核对 Image ID、三个 mount、只读 SQLite、聚合计数、健康、RestartPolicy、网络和重启次数。任一失败保持隔离模式并进入 `traffic_open` 故障路径。

- [ ] **Step 2: 验证纳管门槛并获得短维护授权**

报告 24 小时观察摘要、当前持久化数据状态、将停止的容器和恢复策略；未经确认不修改私有 Compose。

- [ ] **Step 3: 备份并修改私有 Compose**

只合并已验证的三挂载和同一 Image ID，运行 Task 1 的 Compose 校验器；不打印完整配置。

- [ ] **Step 4: 执行受控 docker diff**

原始 diff 只经管道进入分类器。存在 `/app/data`、`/app/uploads` 外改动时停止，不删除旧容器。无白名单外改动时，把 Image ID 写入权限 `600` 的 `state/protected-images.json`。

- [ ] **Step 5: 获得删除停止容器的破坏性操作确认**

列出 predata、candidate 和在线隔离容器的准确名称、ID、状态，以及 verification、Compose 备份和受保护 Image ID。没有确认不得 `docker rm`。

- [ ] **Step 6: 创建正式 Compose 容器并验证**

删除获准的停止容器后，使用 `docker compose up -d --no-deps --no-build --pull never tos-backend`。重复三个 mount、Image ID、只读 SQLite、健康、版本、网络和重启策略检查。

- [ ] **Step 7: 关闭迁移但保留恢复资产**

记录 `compose_managed`。verification、迁移记录和 protected Image ID 继续保留，直到后续单独人工宣布迁移关闭；本任务不启用自动删除。

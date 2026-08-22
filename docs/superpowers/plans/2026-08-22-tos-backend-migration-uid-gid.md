# TOS 后端数据迁移 UID/GID 修复实施计划

> 依据：`docs/superpowers/specs/2026-08-22-tos-backend-migration-uid-gid-design.md`

## 任务 1：冻结复制与源所有权回归契约

修改：

- `scripts/server/test_migrate_backend_data.py`

步骤：

1. 更新现有 copy fake，使其理解 `docker cp --archive <source> <absent-destination>`。
2. 新增断言：命令执行前 `backend/uploads` 叶目录不存在，payload 精确包含 `--archive`。
3. 扩展真实执行的 `SOURCE_USAGE_SCRIPT` fake-os 测试，覆盖源根/子目录/普通文件 owner 一致的成功路径。
4. 新增 owner 不一致失败测试，断言无 JSON 输出且所有 descriptor 关闭。
5. 运行专项测试，记录预期 RED。

## 任务 2：冻结隔离写探针与发布门禁回归契约

修改：

- `scripts/server/test_migrate_backend_data.py`

步骤：

1. 新增 Docker 写探针 payload 契约测试，锁定 `--rm`、`--network none`、`--read-only`、`--cap-drop ALL`、`--pull never`、精确 user、单 bind mount、冻结镜像和固定脚本。
2. 新增探针命令失败测试，证明第一次 publish rename 前失败或未提交发布时完成补偿，且 phase 不得为 `published`。
3. 把旧 owner-update 测试改为只读 owner gate：不得调用 `fchown`，owner 偏差必须 fail closed。
4. 运行专项测试，记录预期 RED。

## 任务 3：最小实现

修改：

- `scripts/server/migrate-backend-data.py`

步骤：

1. 在 `SOURCE_USAGE_SCRIPT` 中冻结 UID/GID并验证根及所有条目 owner。
2. 改为不预建叶目录的 `docker cp --archive`。
3. 移除发布流程中的 owner mutation，只保留 descriptor/no-follow owner assertion。
4. 实现固定 Docker probe 脚本和命令生成，使用既有 `_run_docker_command()`。
5. 将 `RunCommand` 及冻结 image ID传入发布与最终状态复验路径。
6. 保持 CLI、JSON schema、错误脱敏和状态转换不变。

## 任务 4：验证与审查

步骤：

1. 运行迁移专项：`python -m unittest scripts/server/test_migrate_backend_data.py -v`。
2. 运行存储集合：`npm run test:server-storage`。
3. 运行服务器包集合：`npm run test:server-package`。
4. 运行 Python 编译检查。
5. 运行 `git diff --check`，核对只包含本任务文件且不包含用户原有未跟踪文档。
6. 对 Docker payload、失败清理、owner mismatch 和 publish phase 做最终人工审查。

## 任务 5：同步与候选包

步骤：

1. 提交本任务设计、计划、代码和测试，提交信息保持单一主题。
2. 同步并合并到 Gitea `main`，不强推。
3. 从最新 Gitea `main` 的干净检出生成服务器更新包。
4. 上传到 `/home/obito_li/TOS/.deploy_uploads/incoming/tos-backend-20260822-03/`。
5. 只读核对 archive、sidecar、manifest、commit 与迁移工具 hash。
6. 不停止容器、不运行迁移、不部署；报告结果并等待维护窗口确认。

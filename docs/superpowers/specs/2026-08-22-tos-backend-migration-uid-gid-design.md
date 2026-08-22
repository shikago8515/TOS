# TOS 后端数据迁移 UID/GID 修复设计

## 目标

修复生产迁移器由普通运维用户运行时，无法把 staging/verification 数据调整为容器运行 UID/GID、也无法以该身份执行发布前写探针的问题。修复必须同时支持当前生产容器的 `0:0` 与未来非 root UID/GID，并保持现有三动作 CLI、状态机、容量门禁、目录发布和人工维护窗口边界不变。

## 已确认事实

- 迁移器只允许 `_subprocess_run()` 经 `sudo -n --` 执行 `docker`，不允许普通主机命令借此提权。
- 当前 `_copy_container_data()` 先以主机运维用户创建目标叶目录，再执行普通 `docker cp`。这会令叶目录属于主机用户；后续普通 Python 进程无法 `fchown` 到容器的 `0:0`。
- `_run_write_probe()` 在迁移器 UID/GID 与容器 UID/GID 不同时要求迁移器本身是 root，因此当前生产也会在发布前失败。
- Docker 官方契约说明：普通 `docker cp` 使用命令执行者的 UID/GID；`docker cp --archive` 保留源 UID/GID；源目录复制到不存在的目标目录时会创建目标目录。

## 方案比较

### 方案 A：整个迁移器以 root 运行

实现简单，但会把 Python 文件系统、状态文件和全部迁移逻辑都扩大到 root 权限，破坏当前“仅 Docker 可经 sudo”的边界，不采用。

### 方案 B：增加 `sudo chown` / `sudo runuser`

可以修复所有权和写探针，但需要扩大 sudoers 白名单，还会引入路径竞态与命令边界审计，风险与改动面较大，不采用。

### 方案 C：archive copy + 隔离 Docker 写探针

使用 `docker cp --archive` 在复制时保留源 UID/GID，不再由主机 Python 修复所有权；发布前使用同一镜像启动短生命周期、无网络、只读根文件系统、丢弃 capabilities 的探针容器，仅把一个候选目录以读写 bind mount 暴露给它，并以冻结 UID/GID 执行 write–fsync–unlink。该方案继续只通过 Docker sudo 边界工作，支持 root 和非 root 容器，采用此方案。

## 详细设计

### 源数据所有权契约

`SOURCE_USAGE_SCRIPT` 在已有 descriptor/no-follow 遍历中，冻结容器进程有效 UID/GID，并要求两个源根及每个普通文件、目录均严格匹配。任何不一致、symlink 或特殊文件都以现有固定错误失败，不输出路径或文件名。

这样 `docker cp --archive` 得到的两棵树天然满足 publish manifest 的统一 owner 契约，不需要事后提权修复。

### 复制契约

`_copy_container_data()` 只创建受限的 staging 父目录，不预创建 `backend` 和 `uploads` 叶目录。每次执行固定参数：

```text
docker cp --archive tos-backend:/app/data/. <staging>/backend
docker cp --archive tos-backend:/app/uploads/. <staging>/uploads
```

每次返回后立即要求目标是未跟随 symlink 的真实目录；后续既有 digest、attempt 与 owner 校验继续生效。复制失败或目标形状异常时保留既有可重入/人工恢复语义。

### 所有权门禁

发布前不再调用 `_set_recursive_owner()` 修改 staging 或 verification。改为只调用 `_assert_recursive_owner()`，发现任何 owner 偏差都在第一次 rename 前固定失败。这样迁移器不会以普通用户“尝试修复”一个实际上需要提权的状态。

### 隔离写探针

POSIX 生产路径通过注入的 `RunCommand` 执行固定 Docker 命令：

- `docker run --rm`
- `--network none`
- `--read-only`
- `--cap-drop ALL`
- `--pull never`
- `--user <owner_uid>:<owner_gid>`
- 仅 bind mount 当前已验证的一个最终目录到固定 `/probe`
- 使用冻结的源镜像 ID和固定 Python 探针脚本

探针脚本只在 `/probe` 内以 `O_CREAT|O_EXCL|O_NOFOLLOW` 创建固定文件，写入固定内容，执行文件 `fsync`，删除文件，再执行目录 `fsync`。碰撞、权限不足、镜像缺失、Docker 命令失败或清理异常全部 fail closed；输出继续由 `_run_docker_command()` 脱敏。

Windows 离线测试继续使用本地探针分支，不声明其等价于 Linux/Docker 运行时验证。

### API 与状态兼容性

- CLI 仍为 `inventory|copy|verify`，不增加人工参数。
- `capacity.json`、`attempt.json`、`phase.json`、`publish-manifest.json` schema 不变。
- `publish_staged_directories()` 增加内部可注入的 `RunCommand` 与镜像信息传递，不扩大外部 CLI。
- 工具白名单仍只允许 Docker，所有参数均为固定值、冻结 ID 或受 TOS 根目录约束的绝对路径。

## 测试与验收

先加入失败测试，再实现：

1. copy payload 必须包含 `--archive`，目标叶目录在命令前不存在。
2. SOURCE_USAGE_SCRIPT 拒绝根或任意子项 owner 不一致，并关闭全部 descriptor。
3. 发布前只有 owner 校验，不调用 `fchown`；偏差发生在第一次 rename 前。
4. Docker 写探针参数锁定网络、rootfs、capabilities、pull、user、镜像和单目录 mount。
5. Docker 探针失败、路径不安全或固定探针文件冲突时不得发布、不得写 `published`。
6. 现有重入、容量、digest、manifest、补偿和安全边界测试全部保持通过。

验证入口至少包括：

```text
python -m unittest scripts/server/test_migrate_backend_data.py -v
npm run test:server-storage
npm run test:server-package
python -m py_compile scripts/server/migrate-backend-data.py scripts/server/test_migrate_backend_data.py
```

## 发布边界

修复完成后提交并同步 Gitea `main`，从最新 `main` 生成新的 `-03` 服务器包并上传到新的 incoming 目录。上传完成只做 hash/manifest/工具只读校验；停止生产容器、执行 `inventory/copy/verify` 或部署仍需单独维护窗口确认。

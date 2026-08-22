# TOS 后端持久化引导迁移设计

状态：设计已由用户逐节确认，尚未实施、提交或操作生产服务器。

## 1. 背景与问题

生产 `tos-backend` 当前把 `/app/data` 和 `/app/uploads` 保存在容器文件系统中，没有明确绑定到宿主机持久化目录。直接使用常规 `docker compose up` 重建服务，可能删除仍持有原始数据的旧容器；现有迁移 Runbook 还存在工具无法从服务器获得、错误依赖未来源码路径、旧 Compose 标签冲突、回滚阶段不明确、容量与权限门禁不足、两次重命名被误称为原子发布等问题。

本设计是《TOS 服务器目录与数据保留设计》的后端持久化引导子设计。它只处理 `/home/obito_li/TOS` 内的 TOS 后端数据与相关运维资产，不整理其他项目，不升级 TOS 产品版本。

## 2. 目标

1. 把容器内 `/app/data` 和 `/app/uploads` 安全迁移到：
   - `/home/obito_li/TOS/data/backend`
   - `/home/obito_li/TOS/data/uploads`
2. 保持迁移前实际 Image ID、产品版本、端口、网络、环境契约和业务功能不变。
3. 在开放业务流量前保留可直接启动的旧容器回退点。
4. 开放业务流量后优先保护新增数据，禁止自动恢复过期旧数据。
5. 通过 24 小时隔离观察后，再把后端纳入正常 Compose 管理。
6. 所有工具、路径、输出、权限、状态转换和清理动作都可机器校验。

## 3. 不在范围

- 不迁移 `/home/obito_li/TOS-source` 或其他散落目录。
- 不升级、构建或拉取 TOS 镜像。
- 不修改 Agent 或其他业务模块行为。
- 不处理 Cloudreve、Identity、Redis、Run Observer、共享 MinIO 或 Docker named volume。
- 不执行全局 `docker prune`。
- 不自动删除旧容器、verification、关键恢复资产或同事数据。
- 不把生产私有 Compose、环境变量、Token 或原始业务日志写入 Git。

## 4. 不变量与安全边界

- TOS 根目录固定为 `/home/obito_li/TOS`。
- 迁移源固定为 `tos-backend:/app/data/.` 与 `tos-backend:/app/uploads/.`，CLI 不接受容器名或源路径覆盖参数。
- 所有目标必须是 TOS 根目录内的普通目录，拒绝普通、悬空和越界符号链接。
- 迁移采用复制、独立复验、发布；任何阶段都不修改或删除旧容器内数据。
- 工具错误只输出固定脱敏消息，不输出业务文件名、内部路径、Compose JSON、环境变量或 traceback。
- 生产变更、Git 提交、合并、上传、停止容器和删除容器分别需要对应授权；设计批准不等于生产执行授权。

## 5. 迁移工具交付

标准服务器更新包同时包含：

- `deploy/migrate-backend-data.py`
- `deploy/validate-backend-persistence.py`

现有 `deploy/manifest.json` 增加 `migrationTools` 清单，逐项记录固定包内路径和 SHA-256，并继续记录产品版本与 Git commit。归档外另生成整个包的 SHA-256 文件。

交付流程如下：

1. 所有相关测试通过后，经单独授权提交并合并到 Gitea `main`。
2. 只从干净的 Gitea `main` 工作区生成标准服务器包。
3. 上传到 `/home/obito_li/TOS/.deploy_uploads/incoming/<migration-id>/`。
4. 服务器比较本地预期包哈希、归档哈希、manifest commit 和两个工具哈希。
5. 只允许解出 manifest 和两个工具，写入 `/home/obito_li/TOS/ops/migrations/<migration-id>/`；目录权限为 `700`。
6. 不执行包内 `apply-server-update.sh`，不部署包内应用文件，也不依赖尚未建立的 `/home/obito_li/TOS/source`。
7. 已校验包转入 `/home/obito_li/TOS/cache/deploy/applied/<migration-id>/`，以后应用“保留 90 天且至少保留最近 10 个”的规则。

## 6. 工具接口与只读预检

迁移器继续提供 `inventory`、`copy`、`verify` 三个动作，不新增容器或源路径参数。

`inventory` 必须满足：

- 可在原容器运行时执行。
- 不复制数据、不计算内容摘要、不创建目录。
- 对外 JSON 严格只有 `container_running`、`free_bytes`、`targets_ready`。
- 内部只统计聚合字节数与 inode 数，不读取或输出业务文件名。
- `targets_ready` 同时表示根目录、符号链接、目标占用、容量和 inode 门禁通过。

调用方先以 `umask 077` 创建受限状态目录，再把 `inventory` 标准输出重定向到 `state/migrations/<migration-id>/inventory.json`；迁移器自身不创建该目录。

容量门槛为：

```text
required_free_bytes = 2 * source_total_bytes
                    + max(1 GiB, ceil(source_total_bytes * 20%))
```

可用 inode 必须至少覆盖两份源文件数量并额外保留 20%。`copy` 开始前再次执行同一检查，消除预检到停机之间的状态变化风险。

## 7. 复制、复验与 uploads 合并

1. 记录旧容器的 Container ID、实际 Image ID、运行 UID/GID、RestartPolicy、产品版本、端口和网络；只保存脱敏字段。
2. 停止旧容器后，`copy` 将两个固定源复制到 `state/migrations/<migration-id>/staging/`。
3. `verify` 再从保持停止的旧容器复制到独立 `verification/`，按相对路径、文件类型、大小和内容哈希比较两次副本。发现符号链接或摘要不一致即停止。
4. `/app/data` 内可能包含 `uploads`，同时容器还存在 `/app/uploads`。两份原始副本验证完成后，只转换 staging：
   - 仅一侧存在的相对路径移动到 staging uploads；
   - 两侧内容完全相同的文件只保留一份；
   - 相同相对路径但内容不同则阻断，不自动覆盖；
   - verification 始终保留合并前的两份原始结构。
5. `data/backend` 与 `data/uploads` 分两次受控重命名发布，不称为原子发布。第二次失败时立即把第一次移回 staging；补偿失败则记录 `publish_partial` 并禁止启动。
6. 只有两个最终目录、发布清单、所有权和写入探针全部通过，状态才进入 `published`。

## 8. 权限与路径

- `state`、`ops` 和每次迁移目录不得是符号链接，目录权限为 `700`，记录文件权限为 `600`。
- `data` 及最终数据目录必须与 staging 位于同一文件系统，保证重命名不退化为复制。
- 最终数据按旧容器实际数字 UID/GID 设置所有权，不使用 `777`，不猜测账号名称。
- 启动前分别在 backend 和 uploads 创建、写入并删除固定名称的迁移探针；探针失败或残留都阻断启动。
- 私有 Compose 只保存在服务器，任何命令不得把完整解析结果显示在终端。

## 9. 24 小时隔离容器

生成权限 `600` 的临时 Compose override，只覆盖：

- 镜像固定为旧容器实际 Image ID；
- `TMS_BACKEND_DATA_DIR=/app/data`；
- `/home/obito_li/TOS/data/backend:/app/data`；
- `/home/obito_li/TOS/data/uploads:/app/data/uploads`；
- `/home/obito_li/TOS/data/uploads:/app/uploads`。

启动前用基础 Compose 与 override 生成合并 JSON并写入受限文件，校验环境变量和三个唯一 bind mount。Compose volume 按容器目标路径覆盖，不修改生产基础 Compose 文件。

旧 `tos-backend` 停止后重命名为 `tos-backend.predata.<migration-id>`。为使“开放业务流量”成为可判定的回滚分界，启动分两步进行：

1. 先使用 `--pull never --no-deps --name tos-backend.candidate.<migration-id>` 创建离线候选，不传 `--service-ports` 或 `--use-aliases`。只通过 `docker exec` 和固定容器名执行挂载、SQLite、权限和内部健康检查；普通前端和其他服务不能通过原服务入口访问它。
2. 离线候选通过后将其停止并保留。再创建固定名称为 `tos-backend` 的在线隔离容器，使用原服务启动命令，并使用：

- `--pull never`
- `--no-deps`
- `--service-ports`
- `--use-aliases`

启动后把 RestartPolicy 设置并校验为迁移前的准确值。24 小时内禁止普通发布，以及针对该 Compose 项目的 `up`、`down`、`restart`、`rm`，避免旧标签容器被 Compose 错误处理。

## 10. 状态机与回滚

状态记录使用临时文件、`fsync` 和同目录替换写入 `phase.json`，只保存迁移 ID、阶段、时间、Container ID、Image ID 和脱敏结果。

| 状态 | 可执行恢复 |
|---|---|
| `preflight` | 后端未停止；失败只终止迁移。 |
| `source_stopped` | 名称仍为 `tos-backend`；校验 ID 后重新启动旧容器。 |
| `source_renamed` | 新容器未开放流量；把旧容器恢复名称并启动。 |
| `candidate_offline` | 离线候选未发布端口或服务别名；失败时停止并保留候选，再恢复旧容器。 |
| `candidate_validated` | 离线候选已通过且保持停止；在线容器尚未创建时仍可恢复旧容器。 |
| `traffic_open` | 禁止直接启动旧数据；使用当前宿主机数据重启或重建同 Image ID 隔离容器。 |
| `publish_partial` | 禁止启动；保留所有副本并转人工恢复。 |

执行带 `--service-ports --use-aliases` 的在线容器启动后立即进入 `traffic_open`；如果无法证明端口从未发布，也按 `traffic_open` 处理。此后旧容器数据已经过期；如果怀疑当前持久化数据损坏，进入维护状态并保留旧容器、当前数据、staging 和 verification，由人工决定恢复点。任何回滚都先校验准确名称、Container ID 和状态，不使用 `|| true` 掩盖错误。

## 11. 机器验证与观察

迁移前、启动后、`T+1h`、`T+6h`、`T+24h` 执行同一组验证：

- 新旧实际 Image ID 完全一致；没有 build、pull 或浮动 tag 解析。
- `/app/data` 唯一绑定到 `data/backend`。
- `/app/data/uploads` 与 `/app/uploads` 都唯一绑定到同一个 `data/uploads`。
- 三个 mount 的类型为 `bind`，宿主机源经过 `realpath` 后完全匹配。
- `agent.sqlite3` 是普通文件且不是符号链接。
- SQLite 使用 `file:/app/data/tos-agent/agent.sqlite3?mode=ro`、`uri=True` 打开并运行 `PRAGMA integrity_check`。
- 只记录线程、消息、附件、任务和产物的聚合计数，不输出正文或文件名。
- 健康接口、产品版本、端口、网络别名、RestartPolicy 和重启次数符合基线。
- 原始日志只在服务器受控查看；观察文件只记录固定错误类别和计数。

结果追加到权限 `600` 的 `observations.ndjson`。24 小时内健康持续正常、挂载和镜像未漂移、SQLite 正常、聚合计数无异常减少、没有存储权限或异常重启，才允许进入正常 Compose 纳管。

## 12. T+24 正常 Compose 纳管

1. 预约独立短维护窗口，备份服务器私有 Compose。
2. 把已验证的三个挂载写入私有 Compose，固定同一 Image ID，并运行完整配置门禁。
3. 停止隔离容器。
4. 对旧 predata 容器执行受控 `docker diff`，把标准输出直接通过管道交给 Runbook 中受测试锁定的内联 Python 分类器，不写原始 diff 文件。分类器只判断 `/app/data`、`/app/uploads` 以外是否有改动，不输出具体路径。
5. 存在白名单外改动时禁止删除旧容器，转人工检查。
6. 不存在白名单外改动时，恢复能力由原 Image ID、verification、Compose 备份和数据库验证记录共同保证。禁止使用 `docker commit`，避免私有环境配置固化到恢复镜像元数据。
7. 原 Image ID 写入权限 `600` 的 `state/protected-images.json` 并标记为关键迁移恢复资产；后续镜像清理器必须读取该保护清单并排除它。
8. 经再次明确授权后，删除 predata、离线 candidate 和在线隔离容器等带旧 Compose 标签的停止容器。
9. 使用 `--no-build --pull never --no-deps` 创建正式 Compose 容器，并重复全部机器验证。
10. 纳管失败时恢复 Compose 备份，使用当前宿主机数据重新启动隔离容器，不恢复过期旧数据。

verification、迁移记录和受保护 Image ID 在人工宣布迁移关闭前不自动清理。

## 13. 测试设计

实现继续遵循先失败测试、后最小实现：

### Python 迁移工具

- `inventory` 字段严格固定且不创建目录。
- 容量与 inode 临界值。
- 普通、悬空和越界符号链接。
- UID/GID、权限探针和残留探针。
- 两次复制摘要一致与不一致。
- nested uploads 的缺失、相同、冲突合并。
- 第二次发布失败、补偿成功和补偿失败。
- 每个状态的重复执行与中断恢复。
- 错误输出不包含路径、文件名或 traceback。

### 包与部署门禁

- 包内同时存在迁移器、校验器及准确工具哈希。
- 包、manifest 或工具哈希不一致时拒绝解包。
- preflight 发生在备份、停止、删除、复制、构建之前。
- 启动前和启动后都验证三个 mount、Image ID 与环境变量。
- Linux 假 Docker/Compose 控制流证明失败路径不会继续破坏性步骤。

### 文档契约

- 不出现不存在的 `--container` 参数。
- 不依赖 `/home/obito_li/TOS/source`。
- 不把双重命名描述为原子发布。
- SQLite 检查使用只读 URI。
- 北京测试服务器继续保持独立 `/app/backend-data` 契约。

### 本地验收命令

- `npm run test:server-storage`
- `npm run test:server-package`
- 部署脚本和工程入口相关 Node 测试
- 相关 Python `compileall`
- 生成真实服务器包并检查 manifest、工具路径和 SHA-256
- `git diff --check`

生产只读预检、维护窗口复制、容器切换、24 小时纳管和停止容器删除分别在实施时获取明确授权。

## 14. 完成标准

- 同一 Image ID 的后端在三个受控 bind mount 上稳定运行。
- 迁移前数据通过双复制摘要、SQLite 完整性和聚合计数核对。
- TOS Agent 可读取旧会话与附件并完成 Excel 只读分析。
- 普通 Excel 上传、处理、结果下载与历史记录通过冒烟测试。
- 24 小时内无存储权限、挂载漂移、异常重启或计数倒退。
- 正常 Compose 纳管完成，且恢复材料仍受保护。
- 全过程只触及 `/home/obito_li/TOS` 和明确的 TOS Docker 对象，不影响同事目录或共享服务。

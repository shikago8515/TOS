# 北京服务器部署可靠性修复设计

## 目标

修复北京服务器部署完成后版本记录与公告同步返回 `503`，以及标准入口 `npm run server:deploy:beijing` 在当前 Windows 环境中无法创建临时脚本的问题。修复后继续使用现有服务器更新包、Docker Compose 和 FastAPI 接口，不改变产品版本、数据库结构或部署目录。

## 已确认根因

### 发布元数据同步

- `GET /api/release-updates` 与 `GET /api/release-announcements/latest` 均返回 `200`，MySQL 读取链路正常。
- 两个写接口都通过 `TOS_RELEASE_UPDATE_WRITE_TOKEN` 做 fail-closed 校验；未配置时明确返回 `503`。
- 服务器 `/home/tosadmin/TOS/.env` 未设置该变量，`docker-compose.tos.yml` 也未将其注入 `tos-backend`，部署宿主 shell 同样无法取得令牌。
- `apply-server-update.sh` 因未携带请求头而触发两个 `503`。

### Windows 临时文件

- Node 包装器在 Windows 上启动 `powershell.exe`。
- Node 子进程继承的 `PSModulePath` 会优先发现 PowerShell 7 模块，Windows PowerShell 5.1 因而无法稳定自动加载 `New-TemporaryFile`。
- `[System.IO.Path]::GetTempFileName()` 不依赖 PowerShell 模块，在同一 Node → Windows PowerShell 5.1 边界中可用。
- 正式回归进一步发现：当前主机的 `powershell.exe` 在远端目录准备完成后以 `0x40000015` 异常终止，且本机端点防护会延迟删除执行过的仓库 `.ps1`。包装器因此优先选择可用的 PowerShell 7、保留 Windows PowerShell 5.1 回退，并从非可执行 `.ps1.txt` 读取源码后通过 stdin 执行。

## 方案比较与选择

### 发布令牌

1. **选择：Compose 注入令牌，部署脚本从已启动容器内存读取。** 服务器 `.env` 保存唯一随机令牌，Compose 将其注入后端；部署脚本在健康检查通过后用 `docker exec ... printenv` 捕获到 shell 变量，再加入请求头。令牌不经过本机、不写日志、不提交仓库。
2. 直接 `source .env`。实现较短，但会把 `.env` 中全部变量导入部署 shell，并受 dotenv 与 shell 语法差异影响，不采用。
3. 把令牌从本机传给 SSH。会扩大秘密暴露面，并可能进入命令历史或进程参数，不采用。

### PowerShell 兼容性

1. **选择：用 .NET 临时文件 API 替换 `New-TemporaryFile`。** 保持 `#requires -Version 5.1` 契约，同时兼容 PowerShell 7。
2. **选择：包装器优先使用可用的 `pwsh.exe`，缺失时回退 `powershell.exe`。** 不强制目标机器安装 PowerShell 7，同时绕开当前主机 Windows PowerShell 5.1 的异常终止。
3. 清洗 `PSModulePath`。容易依赖机器安装路径且不能解决脚本对模块的非必要依赖，不采用。

## 组件与数据流

1. `/home/tosadmin/TOS/.env` 保存随机 `TOS_RELEASE_UPDATE_WRITE_TOKEN`，权限继续保持 `600`。
2. 服务器 `docker-compose.tos.yml` 的 `tos-backend.environment` 引用该变量；实际值不进入仓库。
3. `apply-server-update.sh` 在后端健康检查通过后读取容器中的令牌。读取失败时跳过两个 POST，并输出不含秘密的明确警告；读取成功时复用现有 Header 逻辑。
4. `deploy-beijing-from-local.ps1.txt` 使用 `[System.IO.Path]::GetTempFileName()` 创建 UTF-8 无 BOM 的远端临时脚本；Node 包装器只接受 allowlist 中的部署参数，并用 JSON/hashtable 绑定到 PowerShell 脚本块。
5. 版本记录和公告继续调用现有 upsert 接口，重复部署不会生成重复业务记录。

## 安全与错误处理

- 不在仓库、命令行参数、remote URL、日志或最终报告中写入令牌值。
- Compose 缺少令牌时后端继续 fail closed；部署脚本给出配置缺失警告，不发起无令牌写请求。
- 令牌读取仅发生在服务器本机 Docker 边界，变量使用完后不输出。
- 不改变 GET 接口公开读取行为。
- 不因版本元数据同步失败回滚已经健康运行的前后端容器，保持现有非阻断策略。

## 测试与验收

- 先修改 `package-server-update.test.mjs`，让现有实现因缺少容器令牌读取与仍使用 `New-TemporaryFile` 而失败。
- 最小修改两个部署脚本后，专项测试必须通过。
- 运行 `npm run check`、`npm run server:package:dry-run`。
- 使用标准入口 `npm run server:deploy:beijing` 完成正式部署。
- 验证容器均为 `Up`、健康接口为 `200`、后端版本正确、部署日志不再出现两个同步 `503`。
- 验证当前版本对应的 release record 与 announcement 可从 GET 接口读取。

## 明确不做

- 不修改数据库 schema、API 路径或鉴权 Header 名称。
- 不把服务器 `docker-compose.tos.yml` 纳入仓库发布包。
- 不手工递增产品版本。
- 不处理本任务以外的 PowerShell 模块路径或服务器秘密配置。

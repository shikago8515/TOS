# Engineering Entrypoints

本文件说明仓库根目录 `package.json` 提供的工程入口。根目录脚本只负责编排现有子项目命令，不迁移 workspace，不新增依赖，也不触发正式发布。

## 命令矩阵

| 命令 | 覆盖范围 | 会运行 |
| --- | --- | --- |
| `npm run check:quick` | 快速检查 | 工程脚本测试、前端 `lint`、前端 `typecheck`、前端 `test`、FastAPI `unittest`、Run Observer Python/Node SDK 测试、`scripts/local` 测试、Source Diagnostics 独立测试、Java identity tests、Electron 与自动化应用测试 |
| `npm run check:frontend` | 前端完整检查 | `npm run lint`、`npm run typecheck`、`npm run test`、`npm run build` |
| `npm run check:backend` | 后端完整检查 | `python -m unittest discover -s tests -t . -v`、`python -m compileall .` |
| `npm run check:identity` | Java 身份服务检查 | `mvn -f tms-identity-service/pom.xml test` |
| `npm run check:electron` | Electron 与自动化测试 | 递归发现 `tms-electron-app/scripts` 和 `tms-electron-app/automation-apps` 下受支持的 JS/MJS 测试并运行 `node --test` |
| `npm run check:changed:dry-run` | 变更范围检查预览 | 基于 `gitea/main...HEAD`、staged、working tree 和 untracked 文件打印建议检查，不执行命令 |
| `npm run check:changed` | 变更范围检查 | 执行 `check:changed:dry-run` 建议的最小检查集；能映射到专项门禁时不升级到 `npm run check:quick` |
| `npm run check:backend-version` | 本地后端版本哨兵 | 检查本机 `127.0.0.1:8000` 返回版本是否与 `app-version.json` 一致 |
| `npm run check` | 完整工程检查 | 工程脚本测试、前端完整检查、FastAPI 后端完整检查、Run Observer Python/Node SDK 测试、`scripts/local` 测试、Source Diagnostics 独立测试、Java 身份服务测试、Electron 与自动化应用测试 |
| `npm run ci:install` | Gitea 检查环境依赖安装 | 根目录、前端、Electron、注册表内全部自动化应用的 `npm ci`，以及在 CI `.venv` 中依次安装后端 `requirements.txt` 和 Source Diagnostics `requirements-ci.txt` |
| `npm run test:server-package` | 服务器包脚本测试 | `node --test scripts/engineering/package-server-update.test.mjs` |
| `npm run eval:jessca-agent -- --base-url http://127.0.0.1:8000 --runs 20` | 历史 Jessca Agent 合成评估入口 | 仅保留旧 PoC 工程入口事实；当前通用 TOS Agent 验收使用下方 Python evaluator，不使用此命令 |
| `npm run release:dry-run` | 自动发布预演 | 运行 `semantic-release --dry-run`，预览版本计算、CHANGELOG 和 release notes 生成 |
| `npm run release` | 自动发布 | 由 Gitea 发布环境在 Gitea `main` push 后运行，生成版本提交、tag、当前 release notes、release manifest 和 Gitea Release |
| `npm run version:set` | 手工指定本地产品版本 | 调用 `scripts/engineering/sync-version.mjs --set` 同步产品版本及随包 Electron/helper/registry/automation app 元数据；只在用户明确指定版本且已核对权威 release 时使用，不能代替分支同步 |
| `npm run version:bump` | 本地版本递增 | 调用 `scripts/engineering/sync-version.mjs --bump`，普通开发不手动运行 |
| `npm run release:updates:pull` | 版本记录同步 | 从服务器 `/api/release-updates` 拉取记录，合并更新本地 fallback 和后端默认 seed |
| `npm run release:updates:push` | 版本记录写入 | 将当前 commit 的版本记录写入服务器 `/api/release-updates` |
| `npm run release:updates:push:dry-run` | 版本记录写入预览 | 预览当前 commit 将写入的记录，不 POST |
| `npm run release:updates:dry-run` | 版本记录同步预览 | 预览服务器记录与本地缓存合并结果，不写文件、不 POST |
| `npm run release:updates:sync-local` | 本地版本记录缓存同步 | 只同步本地 `releaseHistory.json` 和后端默认 seed，不访问服务器 |
| `npm run release:updates:check-local` | 本地版本记录缓存检查 | 检查前端 fallback 与后端默认 seed 是否一致 |
| `npm run server:package:dry-run` | 服务器包计划检查 | 校验版本、更新内容和包清单，不生成正式包 |
| `npm run server:package` | 服务器更新包生成 | 校验 clean worktree，只在发布端构建一次服务器前端，把 `dist` 文件集合与 SHA-256 写入 manifest，并生成 `release/server/tos-server-update-*.tar.gz`；同一版本跨服务器发布必须复用这一个包 |
| `bash scripts/server/configure-graceful-upstreams.sh ...` | 无中断发布 Nginx 一次性接入 | 默认只 dry-run；仅显式 `--apply` 才备份、原子替换、运行 `nginx -t` 并 reload |
| `TOS_GRACEFUL_DEPLOY_ENABLED=1 bash scripts/server/deploy-gitea-main.sh` | 已接入服务器的无中断发布 | backend/frontend/identity 候选 `18001/18081/18090` 验证并切流，排空正式连接后 recreate，最终切回 `18000/18080/18089`；状态异常 fail closed |
| `npm run server:deploy:beijing` | 北京测试服务器本机一键部署 | 在本机生成标准服务器包，上传到北京服务器 `/home/tosadmin/TOS-source/release/server/`，再通过 SSH 在北京服务器应用更新 |
| `npm run server:deploy:beijing:http` | 北京临时 HTTP 同源一键部署 | 复用已完成的一次性 edge bootstrap；沿用完整应用参数并启用 HTTP/same-origin profile、Identity overlay 与内网探针，日常发布不重复配置 edge，也不依赖 `sudo -v` |
| `npm run server:deploy:beijing:http:dry-run` | 北京临时 HTTP 部署预检 | 使用同一 HTTP/same-origin 参数完成本地 Git、服务器包合同和打包条件检查，不上传或应用服务器包 |
| `npm run dev:backend:restart` | 本地后端重启 | 先校验 Docker/Identity MinIO、Python、MySQL 与 Redis，再重启本机 `127.0.0.1:8000` 后端；前置检查失败时不停止已有后端 |
| `npm run dev:identity` | 本地身份服务 | 先校验并确保独立头像 MinIO `127.0.0.1:19010` 可用，再在 `127.0.0.1:8080` 启动 Spring Boot；敏感配置只从 ignored `.env` 注入 |
| `npm run cleanup:local:dry-run` | 本地运行产物清理预览 | 预览可清理的本地缓存、日志或运行产物，不删除文件 |
| `npm run cleanup:local` | 本地运行产物清理 | 按清理脚本规则删除本地运行产物；执行前先用 dry-run 核对范围 |
| `cd tms-backend && python scripts/evaluate_tos_agent.py --scenario-manifest <ignored-local-manifest.json> --runs 20 --output <ignored-local-report.json>` | TOS Agent 本地无执行评估 | 使用私有场景和本地模型；每场景 warmup 后聚合工具选择、补充输入、耗时和执行审计，不确认或执行工具 |

## 验证分层

日常开发按风险选择最小真实检查，避免把 `npm run check:quick` 变成所有普通改动的默认成本：

- 不确定该跑什么时，先运行 `npm run check:changed:dry-run`；确认建议合理后运行 `npm run check:changed`。
- 前端 UI、文案或局部路由小改：运行 `cd tms-frontend && npm run lint`、`npm run typecheck` 和相关 `vitest`；需要确认构建产物时再运行 `npm run build`。
- 后端单模块小改：运行对应 `python -m unittest tests.test_xxx -v`、class 或 method；涉及导入边界时再补 `python -m compileall .`。
- Run Observer、本地服务脚本或 Source Diagnostics 改动：先运行 `npm run check:changed:dry-run`，规划器分别映射到专项目录门禁，不应仅依赖通用工程脚本测试。
- 新电脑首次准备本地 Identity 时，先运行 `node scripts/local/initialize-identity-env.mjs` 生成被 Git 忽略且不输出密钥的 `.env`，再运行 `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/local/setup-tos-databases.ps1` 初始化本地 Docker 数据服务。
- Java 身份服务改动：运行 `npm run check:identity`；涉及登录、会话、验证码、权限或数据库迁移时，不得只用 `-DskipTests compile` 代替测试。
- 文档、规则、说明或低风险清理改动：先运行 `npm run check:changed:dry-run`，确认后运行 `npm run check:changed`；docs-only 改动应只规划 committed、staged 和 working tree 的 whitespace 检查。
- 全量文档审计：先用当前源码、`package.json` scripts、`run-checks.mjs`、`run-changed-checks.mjs`、`.gitea/workflows/tos-check.yml`、`moduleCatalog.ts`、后端 API/modules 和 Electron `automation-apps/registry.json` 核对事实；当前有效文档直接修正，历史/恢复/parity/审计类文档只加状态提示和当前权威入口。
- 公共工具、前后端契约、依赖、版本发布、CI/CD、服务器部署、Electron 打包、认证、下载、发布/打包配置等高风险区域：先运行 `check:changed`，优先执行 workflow、发布配置、服务器包、Electron 脚本或后端专项检查；无法安全缩小范围时再运行 `npm run check:quick`。
- 合并或推送 Gitea `main` 前：确认当前 commit 已按 `check:changed` 建议完成一次本地检查；同一 commit 合并进本地 `main` 后不重复跑相同检查。只有远端新增提交与当前改动有交集、触及核心边界，或 `check:changed` 明确升级时，才补跑专项检查或 `npm run check:quick`。Gitea `main` push 后远端仍运行完整检查。
- 正式大版本、Windows 打包发布、自动更新或安装器链路：运行 `npm run check` 或 `AGENTS.md` 要求的发布专项验证。
- `npm run check:quick` 若超过 12-15 分钟或长时间无新输出，应先确认当前测试、进程栈和网络重试，不直接判断为死锁，也不移除安全、契约、发布、部署关键测试。
- 项目后端检查入口通过 `python -m unittest discover -s tests -t . -v` 加载 `tms-backend/tests/__init__.py`，兼容旧开关禁用处理历史归档；新配置使用 `TOS_PROCESS_HISTORY_ARCHIVE_MODE=disabled`。普通本地/CI unittest 不依赖本机 MinIO。真实 Outbox、远程 writer 和 MinIO/MySQL 只在受控集成环境验证。
- 旧历史文件对账从 `tms-backend` 运行 `python scripts/reconcile_process_history.py --batch-size 500`，默认严格 dry-run；`--apply` 只能在生产 dry-run 统计经单独审阅确认后执行，不删除对象或活动记录。

`npm run check:electron` 递归执行 `tms-electron-app/scripts` 与 `tms-electron-app/automation-apps` 下的 `.test.js`、`.test.mjs`，并排除依赖、构建和运行数据目录。指定真实 Chrome 集成测试在系统未安装 Google Chrome 时会显示明确的 skip 原因；普通契约和单元测试不得因此跳过。

新增的跨项目门禁可单独运行，便于定位失败：

```powershell
node scripts/engineering/run-checks.mjs observability
node scripts/engineering/run-checks.mjs local-scripts
node scripts/engineering/run-checks.mjs source-diagnostics
```

`observability` 在确认 `run-observer/tests/` 至少存在一个根目录 `test*.py` 后运行 Python 测试与 Node SDK 测试；`local-scripts` 以稳定排序发现并执行 `scripts/local/` 根目录的 `.test.js`、`.test.mjs`；`source-diagnostics` 在集成目录以 `DeprecationWarning` 作为错误并固定 `asyncio_default_fixture_loop_scope=function` 运行插件测试。Source Diagnostics 的真实 Hermes/AIAgent 宿主集成用例仅在顶层或目标 Hermes 模块确实不存在时明确 skip，模块存在但内部导入失败必须使门禁失败。

## 开发入口

日常前端开发默认使用 Hybrid 模式：`npm run dev:frontend` 与 `npm run dev:frontend:hybrid` 等价，用于“服务器共享数据接口 + 本地执行接口”的混合场景，具体分流规则见 `docs/development-hybrid-backend.md`。纯本地后端联调必须显式使用 `npm run dev:frontend:local`，连接 `http://127.0.0.1:8000`；远程服务器联调必须显式使用 `npm run dev:frontend:server`，该模式才会读取 `tms-frontend/.env.server` 的公开 `VITE_BACKEND_URL`。这些模式都占用 `http://127.0.0.1:5174`，同一时间只能运行一种模式；切换模式前先停止旧 Vite 进程。

| 命令 | 等价子项目命令 |
| --- | --- |
| `npm run dev:frontend` | `node scripts/engineering/run-npm.mjs --prefix tms-frontend run dev:hybrid`，默认 Hybrid 联调模式 |
| `npm run dev:frontend:server` | `node scripts/engineering/run-npm.mjs --prefix tms-frontend run dev:server`，显式服务器联调模式 |
| `npm run dev:frontend:hybrid` | `node scripts/engineering/run-npm.mjs --prefix tms-frontend run dev:hybrid`，显式 Hybrid 联调模式 |
| `npm run dev:frontend:local` | `node scripts/engineering/run-npm.mjs --prefix tms-frontend run dev:local`，显式本地后端模式 |
| `npm run preview:frontend` | `node scripts/engineering/run-npm.mjs --prefix tms-frontend run preview` |
| `npm run dev:electron` | `node scripts/engineering/run-npm.mjs --prefix tms-electron-app run dev` |
| `npm run dev:backend:restart` | `node scripts/engineering/restart-local-backend.mjs` |
| `npm run dev:identity` | `scripts/local/start-local-identity.ps1`：确保本地头像 MinIO 就绪后运行 `mvn -f tms-identity-service/pom.xml spring-boot:run` |

排查页面提示“无法连接后端服务”时，先确认：

1. `Invoke-RestMethod http://127.0.0.1:8000/` 能返回当前 `app-version.json` 版本。
2. `npm run check:backend-version` 通过。
3. Vite 实际输出的 `import.meta.env` 是否符合当前启动模式；只有 `dev:frontend` / `dev:frontend:hybrid` 和 `dev:frontend:server` 会读取服务器后端相关公开配置。
4. `netstat -ano | Select-String -Pattern ':5174|:8000'` 显示当前本地前后端进程符合预期。

## 边界

- 根目录入口不运行 `npm run pack`、`npm run build:win`、`verify:renderer-package`、`verify:release-package`、`write:update-changelog` 或 `write:manual-downloads`。
- `check:changed` 是日常开发和本地主线推送前的默认入口；服务器部署、CI/CD、发布、Electron 打包和高风险工程脚本优先使用其专项映射，无法安全缩小时才使用 `check:quick`。
- 发布、打包、更新清单和安装包校验仍按 `tms-electron-app/README.md` 与 `AGENTS.md` 的发布敏感规则单独执行。
- `server:package` 只生成服务器 Docker Compose 部署用更新包，不生成 Windows Electron 安装包。默认自己的测试服务器发布由 `scripts/server/deploy-gitea-main.sh` 在服务器 `~/TOS-source` 内调用；北京测试服务器使用 `server:deploy:beijing` 从本机打包、上传并远端应用。
- 包内 `apply-server-update.sh` 禁止构建 `tos-frontend`；它要求已有前端镜像，使用 `up -d --no-build` 后将包内唯一 `dist` 原样同步到运行容器，并按 manifest 逐文件校验。同一版本发布东莞和北京时只生成一次包，先东莞后北京复用相同 `.tar.gz` 和 `.sha256`，第二台服务器不得重新打包。
- 服务器应用脚本默认兼容原 recreate 路径。`TOS_GRACEFUL_DEPLOY_ENABLED=1` 只允许用于已完成 backend/frontend/identity active-upstream 一次性配置和回滚演练的服务器；identity 候选固定使用 loopback `18090`，包内会携带函数库、配置器和示例 upstream，但不携带真实 Nginx 站点。当前自己的测试服务器用于 graceful 验收，北京服务器未启用且本任务不部署。
- 标准服务器包包含 `tms-identity-service` 源码和 `deploy/tos-identity/` 运维模板。应用脚本要求服务器私有 Compose 必须定义 `tos-identity`，并要求部署进程提供 portal、identity、Cloudreve 的三个公开 URL；默认三项使用 HTTPS 且 Cloudreve 使用独立 hostname，只有北京已完成一次性 edge bootstrap 的临时同源 profile 才允许三项使用 HTTP。本地 readiness 与三个符合所选协议的公开探针全部通过后才报告成功。首次 HTTPS 上线需先按 `deploy/tos-identity/README.md` 配置私有环境变量、Redis、SMTP、Nginx、DNS 和证书。
- Windows 上的 `server:deploy:beijing` 包装器优先使用 PATH 中可用的 `pwsh.exe`，未安装 PowerShell 7 时回退到 `powershell.exe`。部署源码以非可执行 `.ps1.txt` 保存，由 Node 校验参数后通过 stdin 交给非交互 PowerShell，避免端点防护删除仓库源文件；脚本本身继续保持 PowerShell 5.1 兼容。包内 `configure-beijing-integrated-http-edge.sh` 只用于首次接入或明确的基础设施变更，由管理员在独立维护窗口交互执行，不属于例行包装器流程。
- 子项目原生命令仍然可用；根目录入口只是日常开发检查的统一编排层。

## TOS Agent 服务器客户端与本地专项评估

日常 Vite、Electron 和服务器网页客户端统一使用服务器 `/api/agent/*`，不要求本机安装模型或设置 `TOS_AGENT_ENABLED`。以下环境变量和命令只用于开发者显式启动本地 Agent runtime 做模型兼容性与 evaluator 专项验证。

本地专项验证的真实模型配置只保存在本机私有环境中。模型配置变量为
`TOS_AGENT_PROVIDER`、`TOS_AGENT_BASE_URL` 和 `TOS_AGENT_MODEL`；默认 Provider 是
`ollama`，验证带 API 前缀的 OpenAI-compatible 服务时必须显式设置
`TOS_AGENT_PROVIDER=openai-compatible`。模型服务要求认证时再通过私有环境设置可选的
`TOS_AGENT_API_KEY`，不得写入仓库、日志或命令示例。启用并启动纯本地 runtime：

```powershell
$env:TOS_AGENT_ENABLED='true'
npm run dev:backend:restart
npm run dev:frontend:local
# 浏览器访问 http://127.0.0.1:5174/#/agent
```

关闭或移除 `TOS_AGENT_ENABLED` 后，后端固定按 feature flag 关闭处理，不创建 Agent 运行资源，
也不尝试连接模型服务。场景清单、业务附件和评估报告只能位于仓库外或 Git ignored 的本地运行
目录；tracked 文档不得记录真实模型地址、账号、凭据或场景路径。

```powershell
cd tms-backend
python scripts/evaluate_tos_agent.py --scenario-manifest <ignored-local-manifest.json> --runs 20 --output <ignored-local-report.json>
python -W error -m unittest tests.test_tos_agent_evaluator -v
python -W error -m unittest tests.test_tos_agent_store tests.test_tos_agent_config tests.test_tos_agent_ollama tests.test_tos_agent_openai_compatible tests.test_tos_agent_model_gateway_factory tests.test_tos_agent_file_intelligence tests.test_tos_agent_tool_registry tests.test_tos_agent_jessca_tool tests.test_tos_agent_orchestrator tests.test_tos_agent_service tests.test_tos_agent_api tests.test_tos_agent_evaluator tests.test_jessca_module -v
python -m compileall api/tos_agent_api.py modules/tos_agent scripts/evaluate_tos_agent.py
```

评估器每个场景先执行一次不计入聚合结果的 warmup，只运行分析 worker 并读取最终 Run/ToolCall
审计；它不会发起 confirmation、不会执行业务工具，输出只保留 safe basename、聚合计数和耗时。
PoC 的本地回退是关闭 feature flag，并删除本地试验 worktree/branch；不涉及服务器或发行包操作。

## 请求边界

- 普通前端后端请求必须经过 `tms-frontend/src/shared/api/backendClient.ts` 或页面级 API 模块，确保版本哨兵、错误归一化和本地/服务器后端切换规则生效。
- 本地 automation executor/launcher 的直连 `fetch` 是显式例外，只允许出现在 `scripts/engineering/frontend-direct-fetch-boundary.test.mjs` 的白名单文件内。
- 新增直接 `fetch`、`XMLHttpRequest` 或 executor token 传递前，先确认是否能复用 `backendClient`；确需直连时必须说明本地边界、URL 来源、token 暴露面和错误脱敏策略，并同步更新白名单测试。

## 版本记录同步

- 版本发布事实以 Git tag、`tms-frontend/src/shared/version/releaseManifest.json` 和服务器包 `deploy/manifest.json` 为准；版本更新记录以服务器数据库为查询主源，本地 `releaseHistory.json` 和后端默认 seed `tms-backend/data/release_updates_seed.json` 是可再生成缓存。
- TOS 产品版本、随安装包同步的 bundled snapshot 元数据、helper/module 独立热更新版本属于不同命名空间。只在同一命名空间内比较版本，不得取 `tos_release_records` 或 `releaseHistory.json` 的最大版本作为当前 TOS 产品版本。
- `/api/release-updates` 顶层 `version` 必须等于后端 `APP_VERSION`；`records[*].version` 保留对应产品、helper 或 module 的独立版本，允许高于顶层产品版本。
- 本地缓存落后服务器时运行 `npm run release:updates:pull`；先用 `npm run release:updates:dry-run` 检查合并结果。
- 手动写入服务器前先运行 `npm run release:updates:push:dry-run` 检查当前 commit 将生成的记录；不要依赖 `npm run release:updates:push -- --dry-run` 这类参数透传。
- commit/merge 自动记录通过 `.githooks` 调用 `scripts/release_update_sync.py`，默认从 `TOS_RELEASE_UPDATES_API_URL` 或 `tms-frontend/.env.server` 解析服务器 `/api/release-updates`，不得提交数据库账号或写入 token；该 hook 只作为辅助记录或预览，不作为正式版本发布事实来源。
- `POST /api/release-updates` 与 `POST /api/release-announcements` 由服务器环境变量 `TOS_RELEASE_UPDATE_WRITE_TOKEN` 保护；`GET /api/release-updates` 与公告读取接口必须保持公开读取，避免版本页不可用。服务器私有 `.env` 保存令牌，服务器专用 Compose 将同名变量注入 `tos-backend`；`apply-server-update.sh` 只从已启动容器读取令牌到内存并且不得输出令牌值。缺少令牌时写接口保持 fail closed，部署只记录非阻断警告。
- `semantic-release` 只在 Gitea `main` push 后由 `.gitea/workflows/tos-check.yml` 运行；发布环境使用 Gitea Actions 内置 `GITEA_TOKEN`，并同步暴露为 `TOS_GITEA_TOKEN`。`main` 作为 `beta.3` prerelease 分支，`stable` 仅作为 semantic-release 要求的稳定 release branch；发布基线以当前最新 `v*` release tag、`app-version.json` 和 `releaseManifest.json` 为准，不在文档中固定历史 bootstrap tag。
- 普通功能、修复和文档清理不要手工维护 `releaseNotes.json` 或运行 `version:bump`；当前版本说明和 release manifest 由 `semantic-release` 根据 Conventional Commits 写入，服务器包生成前会校验版本一致，并在 manifest 存在时优先用它生成部署记录。
- Conventional Commit 的类型与可选 scope 保留英文，冒号后的标题和正文使用中文；`semantic-release` 的 Release/CHANGELOG 分组以及自动发布提交说明也由配置生成中文。历史发布记录不回写。
- 功能分支版本落后 Gitea `main` 时先同步主线；只有用户明确指定产品版本并提供可核验 release 元数据时才运行 `version:set`。执行后必须检查 Electron/helper/registry/automation app 等全部随包元数据的 diff。
- 修改版本文件或重启后端后运行 `npm run check:backend-version`；非默认端口使用 `npm run check:backend-version -- http://127.0.0.1:<port>`。

## Gitea 远端检查

- 当前远端检查和发布以 Gitea `main` 为准，入口是 `.gitea/workflows/tos-check.yml`。
- `main` push 和面向 `main` 的合并请求会运行完整 `npm run check`；`codex/**` 分支 push 不再触发远端全量 CI。
- 只有 `refs/heads/main` push 且上一条提交不是 `chore(release):` 时，workflow 才会继续运行 `npm run release -- --no-ci`。
- CI 会设置 `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`，并在 runner 内通过系统包安装 `nodejs`、`npm`、`python3`、`pip`、venv 支持、Java 21、Maven，以及 Electron 自动化脚本测试使用的 `zip`、`unzip`、`lsof`；依赖安装与完整检查都会通过仓库内 `.venv` 暴露的 `PYTHON` 和 `PATH` 运行，避免在 Alpine runner 的 PEP 668 系统 Python 环境中直接安装后端依赖。Alpine CI 只为脚本级检查跳过 `rapidocr` 和 `onnxruntime` 这组可选 OCR engine runtime，正式后端 `requirements.txt` 仍保留完整依赖。当前远端检查不下载浏览器，也不做真实浏览器自动化 smoke。
- 远端检查不运行 `npm run pack`、`npm run build:win`、发布清单写入命令或任何上传发布产物的命令。

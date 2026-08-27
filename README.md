# TOS Source Workspace

TOS 是一个 Windows x64 桌面工具，当前源码工作区由四部分组成：

- `tms-electron-app/`：Electron 主进程、preload、打包与发布脚本。
- `tms-frontend/`：Vue 3、TypeScript、Vite 前端重建源码。
- `tms-backend/`：Python FastAPI 后端与 Excel 处理模块。
- `tms-identity-service/`：Java 21、Spring Boot、Spring Security、MyBatis-Plus 身份与账号权限服务。

`tms-electron-app/recovered-frontend/` 是恢复出的打包前端基线，只作为行为和视觉参考，不是长期源码。

## 当前工程事实

- 后端入口是 `tms-backend/main.py`，默认监听 `http://127.0.0.1:8000`，用于本机执行、Excel/PDF 处理和显式 local dev。
- 身份服务入口是 `tms-identity-service/`，本地默认监听 `http://127.0.0.1:8080`；负责登录、注册、找回密码、账号审批、组织/角色/权限和审计，不承载 Excel 或浏览器自动化业务。
- 前端开发服务器由 `tms-frontend/package.json` 定义，当前是 `http://127.0.0.1:5174`；默认 `dev:frontend` 使用 hybrid 模式（服务器共享数据接口 + 本地执行接口），纯本地联调必须显式使用 `dev:frontend:local`，全量服务器联调必须显式使用 `dev:frontend:server`，入口细节见 `docs/engineering-entrypoints.md` 和 `docs/development-hybrid-backend.md`。
- Electron 打包默认使用 `tms-frontend/dist`；`TOS_FRONTEND_SOURCE=recovered` 仅用于紧急回退。
- 仓库根目录 `package.json` 提供工程入口 scripts，用于编排前端、后端、身份服务、Electron、Run Observer、本地脚本和集成插件的现有检查命令。
- 新电脑首次运行本地 Identity 前，执行 `node scripts/local/initialize-identity-env.mjs` 生成不会提交且不会输出密钥的 `tms-identity-service/.env`，再执行 `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/local/setup-tos-databases.ps1` 初始化本地数据服务；完整顺序见 `scripts/local/README.md`。
- `run-observer/` 提供运行观测服务和 Node SDK；`integrations/luenthai-source-diagnostics/` 提供 LuenThai Desktop 的源码诊断插件。两者均纳入根目录完整与快速检查门禁。
- TOS Agent 的 canonical 入口是 `/#/agent`，Vite、Electron 和服务器网页客户端统一使用服务器 Agent 后端；后端 runtime 仍由显式 feature flag 管理，旧 `/#/jessca/agent` 只保留兼容重定向，当前执行能力仅接入受人工确认保护的 Jessca 发票核对。
- Delay Report 的 canonical 入口是 `/#/database/delay-report`，使用独立 MySQL 台账和动态 Excel 映射，不与 OC 主数据共用业务表。
- Jane 成品表生成与成品表合并统一在结果工作簿中覆盖生成 `PO_Text_Compare` 和 `Details_Compare`，核对异常只作为业务诊断，不阻断主结果生成。
- Gitea `main` 是当前服务器部署主线；本地改完后优先推送并合并到 Gitea `main`。
- Gitea 是当前唯一主线远端；服务器部署、远端检查和自动版本发布都以 Gitea `main` 为准。历史旧远端不作为当前检查或发布路径，旧 CI workflow 不再保留。

## 文档地图

当前有效说明以源码和脚本为准维护；历史/恢复/审计类文档保留当时记录，只作为参考入口，不作为当前开发规则来源。

- `AGENTS.md`：AI 代码助手必须遵守的项目级执行规则、工程边界、安全要求和验证分层。
- `tms-frontend/README.md`：前端源码工作区、命令、源码约定、页面清单和本地开发入口。
- `docs/frontend-engineering-standards.md`：前端重建的 Vue/TypeScript 可执行规范、共享组件复用、API 边界和变更接收检查项。
- `docs/engineering-entrypoints.md`：根目录工程入口、检查矩阵、验证分层和命令边界。
- `docs/engineering-closure-roadmap.md`：未完全工程化部分的优先级、边界和验收标准。
- `docs/software-development-lifecycle.md`：TOS 轻量企业版 SDLC 流程，覆盖需求、设计、开发、测试、上线和运维阶段。
- `docs/sdlc-document-map.md`：标准企业文档与当前仓库现有资料的映射表，说明已覆盖、部分覆盖和待补齐项。
- `docs/templates/sdlc/`：需求、设计、测试、上线、运维类文档模板。
- `docs/tos-ai-workflow.md`：TOS-AI 从 Gitea 同步、分支开发、版本、CI 到服务器发布的完整工作流。
- `docs/server-deployment-runbook.md`：服务器 `~/TOS` 目录式 Docker Compose 更新、备份、验证和回滚流程。
- `deploy/tos-identity/README.md`：身份服务的一次性 Compose/Nginx 接入、HTTPS、Redis、SMTP 和 Authelia 边界。
- `docs/server-deployment-runbook.md` 同时记录桌面安装包在服务器 MinIO Docker volume 中的物理位置、对象 key、旧安装包删除规则和公开下载代理地址。
- `docs/excel-result-history.md`：Excel 处理结果历史归档、服务器下载、环境变量和验证说明。
- `docs/browser-automation-module-standards.md`：浏览器自动化按业务模块拆分、执行器边界和前后端入口映射规则。
- `docs/frontend-*-parity.md`、`docs/frontend-rebuild-roadmap.md`、`docs/source-recovery-and-engineering-plan.md`、`docs/project-redundancy-audit-2026-06-12.md`：历史恢复、parity 或审计记录；只作基线参考，当前入口以源码和活跃 README 为准。
- `tms-backend/README.md`：后端运行、模块、API 兼容、代码规范和测试说明。
- `tms-identity-service/README.md`：身份服务架构、配置、接口、安全边界和验证说明。
- `tms-electron-app/README.md`：Electron 运行、打包、独立运行边界和发布敏感配置说明。

## 如何选择文档

- 做 AI 协作、改规则、处理 Git/验证/安全/发布边界：先看 `AGENTS.md`。
- 做前端页面、路由、状态、样式、请求封装或 Excel 处理页复用：看 `docs/frontend-engineering-standards.md` 和 `tms-frontend/README.md`。
- 做后端 API、Excel/PDF 处理、上传下载、错误脱敏或模块测试：看 `tms-backend/README.md`。
- 做登录、注册、找回密码、账号/组织/角色权限或 Java 身份服务：看 `tms-identity-service/README.md` 和 `deploy/tos-identity/README.md`。
- 做 Electron 主进程、preload、自动化 helper、安装包、更新清单或发布产物：看 `tms-electron-app/README.md`。
- 做需求、设计、测试、UAT、上线或运维文档归档：看 `docs/software-development-lifecycle.md` 和 `docs/sdlc-document-map.md`。
- 不确定该运行哪个命令：看 `docs/engineering-entrypoints.md`，先用 `npm run check:changed:dry-run` 预览最小检查集。
- 做从需求到 Gitea `main`、自动版本、服务器部署和回滚的完整流程：看 `docs/tos-ai-workflow.md`。

## 常用验证命令

优先从仓库根目录运行编排入口；这些命令只调用各子项目已有工具链，不触发正式发布。

```powershell
npm run check:quick
npm run check:frontend
npm run check:backend
npm run check:identity
npm run check:electron
npm run check:changed:dry-run
npm run check:changed
npm run check
npm run server:package:dry-run
npm run server:package
```

`npm run check:quick` 运行工程脚本测试、前端 lint/typecheck/test、FastAPI unittest、Run Observer Python/Node SDK 测试、`scripts/local` 测试、Source Diagnostics 独立测试、Java identity tests，以及 Electron 与自动化应用测试；`npm run check` 在相同跨项目门禁基础上运行完整前端和完整 FastAPI 后端检查。Source Diagnostics 中依赖 LuenThai Desktop Hermes runtime 的真实宿主集成用例只在该 runtime 缺失时明确跳过，其他独立测试仍必须通过。

日常开发按风险分层验证：先运行 `npm run check:changed:dry-run` 查看当前分支和工作区建议的最小检查集；确认无误后可运行 `npm run check:changed` 执行。文档、规则或说明改动通常只需 whitespace 检查；前端 UI、文案或局部路由小改优先运行前端 `lint`、`typecheck` 和相关 `vitest`；后端单模块小改优先运行对应 `python -m unittest tests.test_xxx -v`。公共工具、前后端契约、依赖、版本发布、CI/CD、部署、打包、认证、下载等高风险改动也先走 `check:changed` 的专项映射；只有无法安全缩小范围或触及核心边界且没有专项门禁时，才运行 `npm run check:quick`。同一 commit 已完成本地检查后，合并进本地 `main` 不重复跑相同检查；Gitea `main` push 后远端仍运行完整检查。

默认服务器发布在服务器执行 `deploy-tos`，通过 Gitea deploy key 免密拉取 `main`，再调用 `scripts/server/deploy-gitea-main.sh` 本地生成并应用服务器发布包。备用方案才在本机生成发布包：

```powershell
npm run server:package
```

正式服务器发布前必须先推送并合并到 Gitea `main`。服务器 `~/TOS` 目录不是 Git 仓库，不在 `~/TOS` 执行 `git pull`；只有 `~/TOS-source` 是跟踪 Gitea `main` 的源码目录。手动排障时才进入 `~/TOS-source` 执行 `git pull --ff-only origin main` 和 `bash scripts/server/deploy-gitea-main.sh`。

服务器更新默认保持原有 Compose recreate 路径。只有先按 `docs/server-deployment-runbook.md` 完成一次性 Nginx active-upstream 接入并验证回滚的服务器，才可用 `TOS_GRACEFUL_DEPLOY_ENABLED=1 deploy-tos` 开启候选端口 `18001/18081` 的无中断更新；正式端口仍是 `18000/18080`。当前只在自己的测试服务器启用和验收，北京服务器未启用，本流程不会修改或部署北京服务器。

Gitea 检查环境使用同一套根目录入口：先在 runner 的仓库工作区创建 `.venv`，通过该虚拟环境运行 `npm run ci:install` 安装依赖，再复用同一 `.venv` 运行 `npm run check`。CI 系统包需包含 `nodejs`、`npm`、Python venv 支持、Java 21、Maven，以及 Electron 自动化脚本测试使用的 `zip`、`unzip`、`lsof`。Alpine CI 会跳过 `rapidocr` 和 `onnxruntime` 这组可选 OCR engine runtime，正式后端依赖文件仍保留完整依赖。该远端检查不触发 `npm run pack`、`npm run build:win` 或发布清单写入命令。

版本和发布记录入口只在对应场景使用：`npm run release:dry-run` 用于预演 `semantic-release`，`npm run release` 由 Gitea `main` 发布环境运行，`npm run release:updates:*` 只维护服务器版本记录与本地 fallback。纯文档或规则维护不手改 `releaseNotes.json`、`releaseManifest.json` 或 `app-version.json`。

常用前端开发入口：

```powershell
npm run dev:frontend
npm run dev:frontend:local
npm run dev:frontend:server
npm run dev:frontend:hybrid
```

`dev:frontend` 与 `dev:frontend:hybrid` 等价，默认用于服务器共享数据接口 + 本地执行接口的混合联调；`dev:frontend:local` 连接本地后端；`dev:frontend:server` 全部连接服务器后端。

也可以进入子目录运行单项命令：

```powershell
cd tms-frontend
npm run lint
npm run typecheck
npm run test
npm run build
```

```powershell
cd tms-backend
python -m unittest discover -s tests -t . -v
python -m compileall .
```

`npm run pack` 只用于普通打包/校验，不是正式 Windows 发行入口。

发布前完整验证使用：

```powershell
cd tms-electron-app
npm run build:win
```

## 开发规则摘要

- 开发任务先读取项目级 `AGENTS.md`，再按当前源码和 `package.json` scripts 核实。
- 完整工作流以 `docs/tos-ai-workflow.md` 为准；新任务从最新 `gitea/main` 创建 `codex/<topic>` 分支。
- 更新模块入口、工程入口、验证分层、发布流程或长期维护边界时，同步更新 `AGENTS.md`、相关 README、`docs/engineering-entrypoints.md` 和 `docs/tos-ai-workflow.md`，不要只改源码或只改单份说明。
- 搜索默认排除 `node_modules`、`dist`、`build`、恢复基线、归档目录和运行数据目录。
- 前端新增或调整页面时同步 `src/domain/moduleCatalog.ts`、`src/app/routeCatalog.ts`、`src/app/router.ts`。
- 当前模块入口以 `tms-frontend/src/domain/moduleCatalog.ts` 为准；旧 `/browser-plugins`、`/jessica-infornexus` 仅作为兼容重定向保留，不作为新功能入口。
- `/web-automation/scenarios/infornexus-auto-add` 和 `/web-automation/scenarios/shipping-automation-2` 仅按兼容通用场景维护；当前侧边栏 canonical 入口分别是 `/#/eric-infornexus` 和 `/#/jane-infornexus`。
- TOS Agent 的服务器模型配置和本地专项评估配置只保存在对应 runtime 的私有环境；日常客户端会把对话、附件、会话和结果发送到服务器，安全门禁和专项验证见 `AGENTS.md`、`tms-backend/README.md` 与 `docs/engineering-entrypoints.md`。
- Jane 成品表核对规则以 `tms-backend/modules/jane_workbook_compare_module.py` 为准；不要把核对异常改成主流程失败，也不要让两个核对 Sheet 参与后续款号合并。
- 后端保持 `api/{module}_api.py` + `modules/{module}_module.py` 边界，上传和下载文件名必须做 basename、扩展名和目录边界校验。
- Excel 处理历史结果下载由服务器归档接口持久化，规则见 `docs/excel-result-history.md`；不要把服务器 MinIO/MySQL 凭据或归档 token 写入仓库。
- 未经明确要求，不执行 `git add`、`commit`、`push`、`pull`、`merge`、`rebase`、`reset` 或发布操作。

## 后续重点

1. 按 `docs/engineering-closure-roadmap.md` 继续逐模块收口 Excel 后端长函数、response schema、桌面后端契约和系统接口说明。
2. 单独收紧 Electron 外部 URL 打开策略、CORS 本地 allowlist 和本地 executor token 配置；自动化重复副本治理单独立项，不夹在普通重构里做。
3. 补齐发布验收 smoke，覆盖关键业务页面、版本更新记录、处理历史下载和 TOS 桌面下载入口。

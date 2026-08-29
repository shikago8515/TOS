# TOS-AI 完整工作流

本文定义 TOS 项目从开始需求到 Gitea 留痕、验证、服务器部署和回滚的标准流程。服务器 `~/TOS` 不是 Git 仓库，不在 `~/TOS` 执行 `git pull`；服务器发布默认执行 `deploy-tos`，由 `~/TOS-source` 通过 Gitea deploy key 拉取 `main` 后在服务器本地生成并应用标准更新包。

## 1. 开始任务

每次开发前先确认当前仓库状态：

```powershell
cd D:\project\TOS-main
git status --short --branch
```

开始大任务前先形成简短摘要：

- 业务目标
- 输入材料
- 相关文件
- 验收标准
- 明确不做范围

摘要可使用 `docs/templates/change-summary.md`。

## 2. 同步 Gitea 主线

新任务必须从 Gitea 最新主线开始：

```powershell
git fetch gitea main --prune
git switch -c codex/<topic> gitea/main
```

继续已有 `codex/<topic>` 分支时，先确认工作区 clean：

```powershell
git status --short --branch
git fetch gitea main --prune
git rebase gitea/main
```

如果工作区存在未提交改动，不自动 rebase。先确认这些改动是否属于当前任务，再决定继续、提交或另开分支。

## 3. 开发与本地验证

改动必须聚焦当前需求，遵循 `AGENTS.md` 的模块边界和验证要求。

如果改动会改变模块入口、工程命令、验证分层、发布/部署流程、长期维护边界或用户可见文档地图，必须同步更新项目级规则和说明文档。常见同步对象包括 `AGENTS.md`、根 `README.md`、子项目 README、`docs/engineering-entrypoints.md`、`docs/engineering-closure-roadmap.md` 和本工作流文档；不要只改源码或只改单份说明。

做全量文档审计时，先把文档分成当前有效文档和历史/恢复/parity/审计文档。当前有效文档必须按源码事实同步；历史类文档保留当时记录，只添加“历史参考”和当前权威入口，不逐条改写成当前工程状态。模块清单以 `tms-frontend/src/domain/moduleCatalog.ts`、后端 `api/` 与 `modules/`、Electron `automation-apps/registry.json` 为准；命令清单以根目录 `package.json` 和 `scripts/engineering/` 为准。

按范围运行最接近的检查，日常开发不默认把 `npm run check:quick` 当成所有小改的起步门禁：

- 不确定检查范围时，先运行 `npm run check:changed:dry-run` 查看建议；确认无误后运行 `npm run check:changed` 执行。
- 文档、规则、说明或低风险清理改动：通常只需 `check:changed` 规划出的 whitespace 或针对性检查。
- 前端 UI、文案或局部路由小改：优先运行 `cd tms-frontend && npm run lint`、`npm run typecheck` 和相关 `vitest`。
- 后端单模块小改：优先运行对应 `python -m unittest tests.test_xxx -v`。
- 公共工具、前后端契约、依赖、版本发布、CI/CD、部署、打包、认证、下载等高风险改动：仍先运行 `check:changed`，优先使用其映射出的 workflow、发布配置、服务器包、Electron 脚本或后端专项检查。
- 合并或推送 Gitea `main` 前：确认当前 commit 已完成一次 `check:changed` 建议的本地检查；同一 commit 合并进本地 `main` 后不重复跑相同检查。只有远端新增提交与当前改动有交集、触及核心边界，或 `check:changed` 无法安全缩小范围时，才补跑专项检查或 `npm run check:quick`。Gitea `main` push 后远端仍运行完整检查。
- 正式大版本、Windows 打包发布或自动更新链路：运行 `npm run check` 或发布专项验证。

可用根目录检查入口：

```powershell
npm run check:quick
npm run check:frontend
npm run check:backend
npm run check:electron
npm run check:changed:dry-run
npm run check:changed
npm run check
```

根目录 `check:quick` 与 `check` 除前端、FastAPI、身份服务和 Electron 外，还会执行 Run Observer Python/Node SDK、`scripts/local` 和 Source Diagnostics 独立测试。`check:changed` 对 `run-observer/**`、`scripts/local/**`、`integrations/luenthai-source-diagnostics/**` 分别映射到对应专项门禁；Source Diagnostics 只有真实 Hermes/AIAgent 宿主集成用例可在本机未安装 LuenThai Desktop runtime 时明确 skip。

发布、部署、CI/CD、打包或版本链路相关改动先运行：

```powershell
npm run check:changed:dry-run
npm run check:changed
```

若 `check:changed` 无法安全映射到专项门禁，或改动触及 CI runner、发布、部署、打包、认证、版本生成等核心边界且没有专项检查覆盖，再升级到 `npm run check:quick`。

项目后端检查入口通过 `python -m unittest discover -s tests -t . -v` 加载 `tms-backend/tests/__init__.py`，由其设置 `TOS_PROCESS_HISTORY_DISABLE_LOCAL_ARCHIVE=true`；普通本地/CI 检查不依赖本机 MinIO。若后端全量测试长时间没有新输出，先看当前执行到的测试和进程栈；真实历史归档只在显式配置服务器归档接口或受控 MinIO/MySQL 集成环境时验证。处理顺序如下：

1. 记录最后一个测试名称、调用栈和已等待时间，确认进程仍在运行。
2. 当前任务先运行对应 module/API 专项测试，避免把外部归档集成问题混入普通单元测试判断。
3. 需要中止全量检查时，保留已通过范围并明确标记全量门禁未完成。
4. 不通过删除测试、缩短安全重试或绕过归档契约来制造“通过”；Gitea `main` 的可控 CI 环境继续执行完整检查。

## 4. 自动版本与更新内容

用户可见改动默认使用 Conventional Commits，由 Gitea `main` push 后的 `semantic-release` 自动递增版本；开发阶段可先预演：

提交类型和可选 scope 为了兼容自动版本分析继续使用英文，冒号后的标题和正文必须使用中文，例如
`feat(storage): 将处理文件镜像到公司归档存储`。创建合并提交时显式使用
`chore(merge): 同步最新 Gitea main` 等中文标题，不接受 Git 自动生成的 `Merge ...` 英文标题。
`semantic-release` 生成的 Gitea Release 与 `CHANGELOG.md` 使用“新增功能”“问题修复”“性能优化”
和“回退变更”等中文分组，自动发布提交使用 `chore(release): 发布 v...`。历史 commit、release 和 tag
保持不可变，不为语言统一改写。

```powershell
npm run release:dry-run
```

用户指定版本时使用：

```powershell
npm run version:set -- 0.9.8-beta.3.3
```

### 4.1 版本命名空间

版本页面同时展示产品发布和模块热更新记录，因此必须先确定版本属于哪个命名空间：

| 命名空间 | 权威来源 | 用途 |
| --- | --- | --- |
| TOS 产品版本 | Gitea 最新 TOS `v*` release/tag、`releaseManifest.json`、服务器包 `deploy/manifest.json` | 前端、后端、Electron 和服务器包的当前产品版本 |
| Bundled snapshot 元数据 | `npm run version:set` 同步的 Electron/helper/registry/automation app package 文件 | 描述某个 TOS 安装包内置的组件快照，不代表组件独立热更新序列 |
| Helper/module 热更新版本 | `tos_release_records` 中带 `moduleId` 或对应 module release 标识的记录 | 独立下载、热更新和回滚 |

不同命名空间只在各自序列内比较。比如 TOS 产品为 `1.0.0-beta.3.56`，历史记录里某 automation module 为 `1.0.0-beta.3.61`，当前 TOS 产品版本仍是 `1.0.0-beta.3.56`；不能取历史记录最大值作为产品版本。

`GET /api/release-updates` 的顶层 `version` 固定来自后端 `APP_VERSION`。`records[*].version` 保留每条 TOS/helper/module 发布记录自己的版本，两者职责不同。

### 4.2 版本计算与分支对齐

TOS 产品版本只由 Gitea `main` 上的 `semantic-release` 计算：以最新 TOS `v*` tag 为基线，分析该 tag 之后的 Conventional Commits，再递增当前 `beta.3` 预发布序号。功能分支不会自行发布，因此分支显示旧版本通常表示它没有同步最新主线。

分支版本落后时按以下顺序处理：

1. 运行 `git status --short --branch`，保护工作区已有改动。
2. 获取 Gitea `main` 和最新 TOS `v*` release/tag，核对 tag、commit、发布日期及 release notes。
3. 优先通过正常分支同步流程取得主线版本文件；不要运行 `version:set` 代替 fetch、merge 或 rebase。
4. 只有用户明确要求手工指定产品版本，且权威 release 元数据已经核实时，才运行 `npm run version:set -- <version>`。
5. 命令执行后检查完整 diff。该命令会同时修改 `app-version.json`、前后端版本常量、Electron package/lock、`automation-helper-version.json`、automation registry 和部分 automation app package 元数据。
6. `releaseNotes.json` 只保留当前 TOS 产品版本说明；`releaseHistory.json` 和后端 seed 保留多命名空间历史，二者不能互相替代。

需要自动递增版本的改动：

- 新功能
- UI 可见变化
- 后端业务逻辑或处理结果变化
- API 契约变化
- 服务器部署流程变化
- Electron 发布或更新行为变化

默认不递增版本的改动：

- 纯文档
- 纯测试
- 纯注释
- 不影响产品行为的内部脚本整理

当前版本弹窗内容保存在：

```text
tms-frontend/src/shared/version/releaseNotes.json
```

规则：

- 普通用户可见改动通过 Conventional Commits 进入 `semantic-release`，由 Gitea `main` push 后自动生成版本号、`CHANGELOG.md`、Git tag 和当前版本 `releaseNotes.json`。
- `semantic-release` 同时生成当前版本发布档案 `tms-frontend/src/shared/version/releaseManifest.json`，记录 version、tag、gitSha、releaseDate、channel、releaseNotes 和构建产物占位。
- `feat:` 进入 `added`，`fix:` 进入 `fixed`，`perf:`、`refactor:`、`build:`、`ci:` 等进入 `improved`。
- Conventional Commit 的类型和 scope 可保留英文，冒号后的描述必须使用中文；库名、API、字段名、版本号和错误原文可以保留英文。
- Gitea Release 与 `CHANGELOG.md` 的分组标题必须由发布配置生成中文，不在发布后手工翻译；合并提交也必须显式填写中文标题。
- 文档、测试和规则清理默认不手改 `releaseNotes.json`，也不运行 `version:bump`。
- 本地需要指定版本时使用 `npm run version:set -- <version>`；指定后必须确认 `releaseNotes.json.version` 等于 `app-version.json`，且当前版本说明不带上一版本遗留条目。
- 服务器发布包仍会校验 `releaseNotes.json` 至少有一个 `added`、`improved` 或 `fixed` 条目。

模板见 `docs/templates/release-notes.md`。

版本发布事实以 Git tag、`releaseManifest.json` 和服务器包 `deploy/manifest.json` 为准；版本更新历史页面以服务器 MySQL `tos_release_records` 为查询主源，本地 `tms-frontend/src/shared/version/releaseHistory.json` 和 `tms-backend/data/release_updates_seed.json` 只是可再生成缓存。更新版本记录时使用：

```powershell
npm run release:updates:push:dry-run
npm run release:updates:push
npm run release:updates:dry-run
npm run release:updates:pull
```

`release:updates:push` 通过服务器 `/api/release-updates` 写入记录，不直连数据库账号；`release:updates:pull` 从服务器拉取并合并更新本地缓存。同步缓存类提交如需避免 post-commit 再次写入服务器，可以临时设置 `TOS_RELEASE_UPDATES_SKIP=1`。本地 commit/merge hook 只用于辅助记录或预览，不作为正式版本发布事实来源。

版本号、`CHANGELOG.md`、当前版本 `releaseNotes.json`、`releaseManifest.json` 和 Git tag 默认由 `.gitea/workflows/tos-check.yml` 在 Gitea `main` push 后通过 `semantic-release` 自动生成。`main` 当前继续发布 `beta.3` 预发布版本；`stable` 仅作为 semantic-release 要求的稳定 release branch，占位保持在当前基线。发布基线以当前最新 `v*` release tag、`app-version.json` 和 `releaseManifest.json` 为准，不在流程文档中固定历史 bootstrap tag；Gitea 发布环境会在缺少 `stable` 分支时自动创建。

版本手工对齐或版本接口改动后，至少运行：

```powershell
npm run test:version
cd tms-backend
python -m unittest tests.test_app_version tests.test_release_updates_api -v
cd ..
npm run release:updates:check-local
npm run server:package:dry-run
npm run dev:backend:restart
npm run check:backend-version
```

若本地后端使用非默认端口，将完整后端 URL 作为 `check:backend-version` 参数传入。检查必须同时确认根接口和 `/api/release-updates` 的产品版本，避免旧后端进程或历史记录排序造成假不一致。

## 5. Gitea 提交与验证门禁

提交前确认状态和验证结果。普通小改按开发验证分层记录对应检查，至少先确认：

```powershell
git status --short --branch
```

涉及版本发布、部署、CI/CD、打包或 `check:changed` 建议升级的高风险主线合并/推送时，按变更范围补充：

```powershell
npm run check:backend-version
npm run release:updates:dry-run
npm run release:updates:push:dry-run
```

只有检查规划器无法安全缩小范围，或上述专项检查不能覆盖触及的核心边界时，才补跑 `npm run check:quick`。

提交只包含当前任务相关文件：

```powershell
git add <files>
git commit -m "类型: 描述"
git push -u gitea codex/<topic>
```

Gitea 远端检查以 Gitea `main` push 和面向 `main` 的合并请求为准，远端检查运行完整 `npm run check`。`codex/**` 分支 push 不再触发远端全量 CI，避免分支阶段和 `main` 阶段重复检查。触发正式自动版本发布时，Gitea Actions 使用内置 `GITEA_TOKEN` 在发布环境运行 `npm run release`；默认服务器部署不再依赖“先本机打包再上传”。

分支合并进本地 `main` 前，确认目标 commit 已按 `npm run check:changed` 建议完成一次本地检查；同一 commit 合并后不重复跑相同检查，直接推送 `main` 到 Gitea。Gitea 远端会在 `main` push 后继续运行完整检查。

服务器正式发布前，必须满足：

- 当前代码已 push 并合并到 Gitea `main`
- 本地工作区 clean
- 本地 commit 与准备发布的 Gitea `main` commit 一致

检查清单见 `docs/templates/gitea-checklist.md`。

## 6. 服务器更新包

备用上传流程中，可从 clean commit 生成标准包：

```powershell
npm run server:package
```

仅检查包生成条件，不生成正式包：

```powershell
npm run server:package:dry-run
```

标准包名：

```text
release/server/tos-server-update-v<version>-<yyyyMMddHHmmss>-<gitShortSha>.tar.gz
```

包内必须包含：

```text
deploy/manifest.json
deploy/apply-server-update.sh
deploy/graceful-deploy-lib.sh
deploy/configure-graceful-upstreams.sh
deploy/nginx/tos-active-upstreams.conf.example
app-version.json
tms-backend/
tms-frontend/dist/
```

`npm run server:package` 只在发布端构建一次前端，并把 `dist` 的完整文件集合、逐文件 SHA-256 和目录树 SHA-256 写入 `deploy/manifest.json.frontendDist`。服务器应用包时不再构建 `tos-frontend`：它只启动已有镜像，清空运行容器 webroot，复制包内这套 `dist` 并逐文件校验。

同一版本同时发布东莞和北京时，只允许生成一个标准包和一个 `.sha256`：先部署东莞并验证，再把完全相同的两个文件上传北京。不要在北京重新执行 `server:package`，也不要让两台服务器分别运行前端构建。

包内不得包含：

```text
node_modules
.git
__pycache__
uploads
runs
logs
backend-data
Dockerfile
nginx.conf
docker-compose.tos.yml
authelia
```

## 7. Gitea main 服务器部署

默认服务器部署流程：

```bash
deploy-tos
```

`deploy-tos` 指向 `/home/obito_li/server-scripts/deploy-tos.sh`，通过 `TOS_GITEA_REMOTE_URL=ssh://git@gitea-tos/luenthai-ai/TOS.git` 使用只读 deploy key 免密拉取 Gitea `main`，再调用 `scripts/server/deploy-gitea-main.sh`。脚本会在单服务器发布场景中运行部署包检查、生成 `tos-server-update-*.tar.gz`，复制到 `~/TOS/.deploy_uploads/`，再部署到 `~/TOS`；后端、身份服务和可选 Observer 按需构建，前端只加载包内预构建 `dist`，不会在服务器重新构建。默认不重复运行前端/后端全量测试，必要时用 `TOS_RUN_DEPLOY_TESTS=1 deploy-tos` 显式开启；`TOS_DOCKER_NO_CACHE=1` 只影响仍需构建的后端、身份服务和 Observer。东莞、北京联合发布必须改用上一节的同一标准包，不能在两边各运行一次 `deploy-tos`。

北京临时 HTTP 发布入口 `npm run server:deploy:beijing:http` 只负责打包、上传和执行标准包，并把 HTTP apply、
Identity overlay 与内网探针参数传给 `deploy/apply-server-update.sh`。包内
`deploy/configure-beijing-integrated-http-edge.sh` 是首次接入或基础设施变更时的人工 bootstrap，不属于日常发布，
不得由该入口重复执行，也不得要求通过 `sudo -v` 维持无人值守发布。详细边界见
`docs/server-deployment-runbook.md` 的“北京测试服务器手动包部署”。

默认 `TOS_GRACEFUL_DEPLOY_ENABLED=0`，保持原 Compose recreate 行为。只有已按
`docs/server-deployment-runbook.md` 完成 Nginx active-upstream 一次性接入、权限校验和回滚演练的服务器，
才允许以 `TOS_GRACEFUL_DEPLOY_ENABLED=1 deploy-tos` 启用 backend/frontend/identity 无中断更新。该模式使用临时
loopback `18001/18081/18090`，最终仍回到正式 `18000/18080/18089`；锁冲突、状态文件残留、候选 Image ID 不一致、
连接排空超时或公开只读探针失败均 fail closed。当前只在自己的测试服务器启用并验收，北京服务器未启用，
不得把本次分支部署到北京服务器。

手动排障时可展开执行：

```bash
cd ~/TOS-source
git pull --ff-only origin main
bash scripts/server/deploy-gitea-main.sh
```

只有 Gitea 或服务器拉代码不可用时，才使用备用上传流程：在本机生成 `tos-server-update-*.tar.gz`，手动上传到 `/home/obito_li/TOS/.deploy_uploads/`，再按 `docs/server-deployment-runbook.md` 执行包内脚本。发布记录使用 `docs/templates/server-release-record.md`。

部署后至少验证：

```bash
cd ~/TOS
sudo docker compose -f docker-compose.tos.yml ps
curl -s http://127.0.0.1:18000/
curl -I http://127.0.0.1:18080/
```

启用 TOS Agent 时，还必须验证 `tos-backend` 容器的 `TMS_BACKEND_DATA_DIR` 为 `/app/backend-data`，且实际 mount 包含 `/app/backend-data`；重启 `tos-backend` 后，新建会话前确认既有 Agent 会话仍存在。

最后打开线上页面，按 `Ctrl + F5` 强制刷新，确认系统设置里的版本号等于发布版本。

## 8. 回滚

发布失败或线上验证异常时，使用本次发布记录中的 `deployId` 回滚。回滚过程按 `docs/server-deployment-runbook.md` 执行，并填写 `docs/templates/rollback-record.md`。

回滚后必须重新验证：

```bash
sudo docker compose -f docker-compose.tos.yml ps
curl -s http://127.0.0.1:18000/
curl -I http://127.0.0.1:18080/
```

# AGENTS.md - TOS-main AI 协作规则

生效范围：`D:\project\TOS-main` 当前仓库。`E:\project\TOS-main` 是移动硬盘参考副本，除非用户明确切换工作区，否则不作为本仓库生效规则。

## 最高优先级

1. 全程使用中文沟通；代码、命令、库名、文件路径、API 名称和错误信息保留英文。
2. 开始任何开发任务前，先读取本文件，并以当前仓库源码和 `package.json` scripts 为准。旧 README 或 docs 与源码冲突时，先核实当前源码，不按旧文档盲做。
3. 执行 Git 操作前必须先运行 `git status --short --branch`。禁止在未确认工作区状态时切分支、pull、commit、reset、rebase 或 push。
4. 保护已有改动。发现未提交变更时，只改当前任务必需文件；不得回滚、覆盖或删除用户已有改动。
5. 严禁硬编码密钥、Token、密码、Cookie、连接串或内部凭据。用户误发密钥时，视为已泄露，提醒撤销并重新生成，不能写入文件、命令历史、remote URL 或提交信息。

## Codex 任务命名

1. 新建或开始处理 Codex 任务时，在主目标明确后将侧边栏任务标题命名为 `YYYY-MM-DD｜<模块或功能>｜<具体改动>`；日期使用 Asia/Shanghai 时区的任务创建日，月份和日期必须补零，任务跨天执行时不修改日期。
2. `<模块或功能>` 使用当前源码或模块目录中的具体业务名称；`<具体改动>` 必须同时说明处理对象或问题与动作类型，动作类型优先使用“修复”“优化”“新增”“重构”“排查”或“文档同步”，不得只写“模块修复”“功能优化”等宽泛标题。
3. 任务初期尚未确定根因或交付物时，可暂用 `YYYY-MM-DD｜<模块或功能>｜<具体问题>排查`；目标明确后应更新为最终修复或交付名称。
4. 一个任务标题只表达一个主要目标；多个互不相关的改动应拆分为不同任务，不在标题中堆叠功能清单或加入“进行中”“已完成”等状态词。
5. 本节只约束 Codex 侧边栏任务标题；Git 分支、Commit 和 Pull Request 继续遵循下文 Git 规则，不添加日期或直接复用中文任务标题。

## 规则定位与文档分工

1. 本文件是 AI 代码助手的执行约束，不是通用编程教材；只记录会影响任务执行、工程边界、安全、验证和交付的硬规则。
2. 通用建议必须写成可执行、可检查的项目规则。例如不要只写“代码简洁”，应明确“不做无关重构”“复用现有 API 层”“按改动范围运行检查”。
3. 更细的实现说明放在对应文档：前端规范见 `docs/frontend-engineering-standards.md`，后端模块与接口说明见 `tms-backend/README.md`，Electron 打包和发布说明见 `tms-electron-app/README.md`，命令矩阵见 `docs/engineering-entrypoints.md`，完整 AI 工作流见 `docs/tos-ai-workflow.md`。
4. 更新模块入口、工程入口、验证分层、发布流程或长期维护边界时，必须同步更新对应说明文档和文档地图，避免 `README.md`、子项目 README、`docs/engineering-entrypoints.md`、`docs/tos-ai-workflow.md` 与源码漂移。
5. 若本文件与更细文档冲突，先以当前源码、`package.json` scripts 和本文件的安全/发布/Git 边界为准，再修正文档漂移。
6. 全量文档审计时必须先区分当前有效文档和历史/恢复/审计文档。当前有效文档要同步到源码事实；历史类文档只添加状态提示和当前权威入口，不把当时记录逐条改写成当前事实。
7. 文档中的模块清单以 `tms-frontend/src/domain/moduleCatalog.ts`、后端 `api/` 与 `modules/`、Electron `tms-electron-app/automation-apps/registry.json` 为准；命令清单以根目录 `package.json`、`scripts/engineering/run-checks.mjs` 和 `scripts/engineering/run-changed-checks.mjs` 为准。

## 项目事实

- TOS 是 Windows x64 桌面应用，架构为 Electron 主进程 + Vue 3/TypeScript/Vite 前端 + Python FastAPI 业务后端 + Java 21/Spring Boot 身份服务。
- 当前前端源码是重建工作区，位置是 `tms-frontend/src`。
- `tms-electron-app/recovered-frontend/` 是恢复出的打包前端基线，只读参考，不是长期源码。
- 后端入口是 `tms-backend/main.py`，默认监听 `127.0.0.1:8000`。
- 身份服务位于 `tms-identity-service/`，本地默认监听 `127.0.0.1:8080`，只负责认证、账号、组织、角色权限和审计；不得把 Excel、浏览器自动化或 Cloudreve 业务实现耦合进身份服务。
- 前端开发服务器端口以 `tms-frontend/package.json` 为准，当前是 `127.0.0.1:5174`。
- Electron 打包默认使用 `tms-frontend/dist`；`TOS_FRONTEND_SOURCE=recovered` 只用于紧急回退。
- 仓库根目录 `package.json` 提供工程入口 scripts，用于编排前端、后端和 Electron 子项目的现有检查命令。
- 新电脑首次准备本地 Identity 时，先运行 `node scripts/local/initialize-identity-env.mjs` 生成被 Git 忽略的随机本机密钥，再运行 `scripts/local/setup-tos-databases.ps1`；初始化器不得覆盖已有 `.env` 或输出生成的密钥。
- Gitea `main` 是当前服务器部署主线；本地改完后优先推送并合并到 Gitea `main`。
- Gitea 是当前唯一主线远端；服务器部署、远端检查和自动版本发布都以 Gitea `main` 为准。历史旧远端不作为当前检查或发布路径，旧 CI workflow 不再保留。
- 完整 TOS-AI 工作流位于 `docs/tos-ai-workflow.md`，覆盖 Gitea 同步、分支开发、自动版本、更新内容、CI、服务器发布和回滚。
- 当前说明文档的活跃入口包括 `README.md`、`docs/engineering-entrypoints.md`、`docs/tos-ai-workflow.md`、`docs/frontend-engineering-standards.md`、`docs/browser-automation-module-standards.md`、`docs/server-deployment-runbook.md`、`docs/development-hybrid-backend.md`、`docs/excel-result-history.md`、`docs/sdlc-document-map.md`、`deploy/tos-identity/README.md` 和四个子项目 README；恢复、parity、历史审计类文档仅作历史参考。

## 默认探索边界

1. 搜索优先使用 `rg`，并默认排除：
   - `node_modules/**`
   - `.venv/**`
   - `dist/**`、`dist-*/**`、`dist-frontend/**`
   - `build/**`、`out/**`、`release/**`
   - `package-lock.json`
   - `*.min.js`
   - `tms-electron-app/recovered-frontend/**`
   - `tms-electron-app/archive/**`
   - `tms-electron-app/backend-runtime/**`
   - 运行数据目录：`uploads/**`、`runs/**`、`logs/**`、`run-artifacts/**`、`backend-data/**`、`playwright-user-data/**`
2. 只有在任务明确涉及依赖、打包产物、恢复基线、归档包或运行日志时，才读取上述目录。
3. 大任务开始前先形成简短结构化摘要：业务目标、输入材料、相关文件、验收标准、明确不做的范围。
4. 不默认读取完整仓库、完整日志、整批 Excel/PDF 或完整历史对话。先定位关键文件、字段和错误片段。

## 代码修改规则

1. 改动严格聚焦当前需求，不做无关重构。
2. 优先遵循项目现有目录、命名、样式和工具链。
3. 新代码必须有清晰类型：TypeScript 禁止无理由 `any`；Python 新增函数必须写参数和返回值类型提示；API 请求、响应和文件处理结果不得用含糊结构绕过契约。
4. 旧恢复源码中超长函数、CommonJS 或历史结构不要求一次性重写；只在触及相关逻辑时做局部、可验证的改善。
5. 命名必须表达业务含义，避免 `temp`、`data2`、`handleThing` 这类无法说明职责的名称；已有历史命名只在触及相关逻辑且风险可控时局部改善。
6. 新增或修改的业务代码注释、`TODO` / `FIXME`、边界条件、安全处理和非显然实现说明使用中文；自解释代码不加空洞注释。库名、API 名、协议字段、错误原文、引用的上游注释和自动生成内容可保留英文，不为统一语言批量翻译未触及的历史代码。
7. 生产代码不要新增 `console.log()` 或 `print()`。Electron/Node 脚本可保留现有命令行输出风格；后端应使用项目已有日志或诊断返回方案。
8. 文件、数据库连接、浏览器实例、临时目录、网络请求等资源必须及时释放，优先使用语言或项目已有的自动资源管理方式。
9. 所有外部输入进入文件路径、命令、数据库、HTML、日志或下载响应前，必须按场景做校验、转义或脱敏；不得新增内部异常细节直出给用户。
10. 新增依赖、大版本升级、公共抽象或跨模块复用前，先确认项目已有能力无法满足，并说明影响面；普通任务不引入新工具链。
11. 测试和验证按“日常开发验证分层”选择最接近的真实检查；不得为了省时间删除或弱化安全、契约、发布、部署关键测试。

## 前端规则

1. 不做营销页、说明页或占位替代；优先实现真实可用界面。
2. 前端重建必须对照恢复基线，保持原产品体验，不重新设计导航模型或视觉语言。
3. 新增或调整页面时，通常需要同步：
   - `tms-frontend/src/domain/moduleCatalog.ts`
   - `tms-frontend/src/app/routeCatalog.ts`
   - `tms-frontend/src/app/router.ts`
4. 页面组件使用 Vue 3 Composition API 和 `<script setup>`。
5. 组件样式默认 scoped；全局 CSS 仅限 reset、design tokens 和项目级基础样式。
6. 后端请求通过 `tms-frontend/src/shared/api/backendClient.ts` 或 feature API 模块；组件不要散落直接 `fetch`。少数本地 automation executor/launcher 直连属于显式例外，必须由 `scripts/engineering/frontend-direct-fetch-boundary.test.mjs` 白名单锁定。
7. 文件上传、进度、结果展示、处理历史优先复用 `shared/ui` 和 `shared/process` 中已有组件。
8. Excel 处理型页面优先复用 `shared/ui/excel-process`、`FilePrecheckPanel`、`ProcessHistoryPanel`、`ResultSummary`、`shared/process` 与 `shared/styles/jane-page.scss`；页面内只保留业务字段、按钮文案、API 参数映射、结果摘要转换和历史 module id 等差异。
9. Excel 处理型页面的历史结果下载入口统一放在顶部工具栏“下载历史结果”；右侧 `ProcessHistoryPanel` 只展示历史记录、输入文件和结果文件名，不在历史行内放下载按钮。
10. Excel 处理响应中的 `result_file` / `output_file` 可能是文件名或带 `downloadPath` 的对象；页面必须通过 `shared/process/processHistory.ts` 的共享解析与下载能力读取，当前本地下载失败且存在归档地址时应回退到服务器归档，不得在页面重复实现字段分支。
11. 浏览器自动化完成运行记录后，当前结果链接必须优先使用 `finishAutomationRunRecord()` 返回的持久化文件 `downloadPath`，通过 `persistedAutomationArtifacts.ts` 转成服务器下载 URL；不得只保留会随执行器重启失效的本机 URL。
12. 当左侧导航和路由已经表达子流程时，不在页面内容区重复做大卡片式流程切换入口，除非产品明确要求。
13. 当前前端已配置低侵入 ESLint 静态门禁，命令以 `tms-frontend/package.json` 为准，当前有 `npm run lint`、`npm run typecheck`、`npm run test` 和 `npm run build`；尚未配置 Prettier，不要在规则或报告中声称已经运行不存在的格式化命令。
14. 本地开发默认前端入口 `npm run dev:frontend` 使用“服务器共享数据接口 + 本地执行接口”的 hybrid 模式；不得让默认 `dev` 脚本加载 `--mode server` 或 `tms-frontend/.env.server`。
15. 纯本地后端联调必须显式运行 `npm run dev:frontend:local`；全量服务器联调必须显式运行 `npm run dev:frontend:server`，该模式才允许读取 `tms-frontend/.env.server` 中的公开 `VITE_BACKEND_URL`。
16. `npm run dev:frontend` 与 `npm run dev:frontend:hybrid` 等价；切换 local/server/hybrid 模式前必须停止旧的 `5174` Vite 进程，分流规则以 `docs/development-hybrid-backend.md` 为准。
17. 前端页面出现“无法连接后端服务”时，先检查 Vite 实际注入的 `import.meta.env`、当前 `5174` 前端启动模式和 `npm run check:backend-version`，不得直接判断为业务模块处理失败。
18. 运行 `npm run version:bump`、切换分支、拉取同事更新或修改 `tms-backend/app_version.py` 后，先运行 `npm run dev:backend:restart` 和 `npm run check:backend-version`，再刷新本地 `5174` 前端页面，避免旧 `8000` 后端进程继续返回上一版本。

## TOS Agent 模块边界

1. TOS Agent 的 canonical 前端入口是 `/#/agent`，页面、组件、模型、API client 和 SSE client 位于 `tms-frontend/src/pages/tos-agent/`；旧 `/#/jessca/agent` 只保留兼容重定向，不得恢复旧 `jessca-agent` 页面或侧边栏入口。
2. 后端 API prefix 是 `/api/agent/*`，接口位于 `tms-backend/api/tos_agent_api.py`，配置、状态存储、文件识别、模型网关、编排器、工具注册和 Jessca adapter 位于 `tms-backend/modules/tos_agent/`。后端 runtime 继续由 `TOS_AGENT_ENABLED=true` 显式启用；日常 Vite、Electron 和服务器网页客户端统一使用已配置的服务器 Agent 后端，本地 runtime 只用于受控专项验证。
3. Agent 工具注册表必须保持封闭白名单。`classify_business_files`、`inspect_excel_structure`、`inspect_pdf_document_type`、`preview_jessca_requirements` 只能执行只读分析；当前唯一副作用工具 `execute_jessca_invoice_check` 必须经过冻结计划、一次性 confirmation challenge 和用户确认，模型输出不得直接绕过确认门禁执行业务工具。
4. Agent 附件只接受 `.xls`、`.xlsx`、`.xlsm`、`.pdf`，最多 20 个、单文件最大 20 MiB、单次提交最大 100 MiB；文件名、attachment id、artifact 扩展名和下载路径必须继续执行现有安全校验。文件检查结果不得暴露原始正文、内部路径、traceback 或未脱敏异常。
5. 真实模型地址、私有模型覆盖值、账号、凭据、场景清单、业务附件路径和评估报告不得写入仓库、日志或提交信息；运行数据继续放在 `TMS_BACKEND_DATA_DIR/tos-agent`。Hybrid、Electron 和服务器网页中的 Agent JSON、上传、SSE、确认和结果下载必须统一使用服务器后端，不得把同一会话拆分到本地与服务器后端。
6. 修改 Agent API、状态机、工具定义、确认门禁、附件处理、事件流、回答展示或 Jessca adapter 时，至少运行：
   - `cd tms-backend && python -W error -m unittest tests.test_tos_agent_store tests.test_tos_agent_config tests.test_tos_agent_ollama tests.test_tos_agent_file_intelligence tests.test_tos_agent_tool_registry tests.test_tos_agent_jessca_tool tests.test_tos_agent_orchestrator tests.test_tos_agent_service tests.test_tos_agent_api tests.test_tos_agent_evaluator tests.test_jessca_module -v`
   - `cd tms-backend && python -m compileall api/tos_agent_api.py modules/tos_agent scripts/evaluate_tos_agent.py`
   - `cd tms-frontend && npm run test -- src/pages/tos-agent src/shared/api/backendClient.test.ts src/domain/moduleCatalog.test.ts src/app/router.test.ts`

## 浏览器自动化模块边界

1. 新增或中大型改造浏览器自动化前，先读取 `docs/browser-automation-module-standards.md`。
2. 浏览器自动化按业务页面 / 自动化功能建模块，不按纯技术层先拆。一个页面入口对应一个 `modules/<business-module>/`。
3. `server.mjs` 只负责启动服务、注册路由和分发模块；不得继续把新业务 Excel 解析、Playwright 页面步骤、业务 selector、错误文案和结果导出堆进单个 `server.mjs`。
4. 公共能力才放 `shared/`，例如浏览器生命周期、Infor Nexus 登录、ExtJS 弹窗、Desktop Utility 连接检测、运行产物写入；业务专属列名、按钮、失败步骤和结果字段必须留在业务模块内。
5. 当前 `shipping-automation-demo/server.mjs` 是历史遗留兼容结构。小型故障修复可局部补丁；新增自动化或大块流程调整必须优先新建或迁移到业务模块目录。

## Delay Report 模块边界

1. Delay Report 的 canonical 前端入口是 `/#/database/delay-report`，页面、导入向导、模型和 API client 位于 `tms-frontend/src/pages/database-delay-report/`；界面继续复用 All Styles 的工作簿视觉与 `src/features/oc/` 中的工作台壳层，不与 OC 主数据共用业务表。
2. 后端 API prefix 是 `/api/delay-reports/*`，接口位于 `tms-backend/api/delay_report_api.py`，Excel 解析位于 `tms-backend/modules/delay_report_module.py`，MySQL 台账与映射方案存储位于 `tms-backend/utils/delay_report_store.py`。
3. 24 个目标字段以用户提供的 `New Sheet.xlsx` 中 `Delay 汇总表` 为基线；`PO Number` 必填且标识字段按文本保存。动态导入必须尊重用户选择的 Sheet、表头行、字段映射和重复策略，提交前保持预览校验与事务写入边界。
4. Delay Report 导入抽屉复用 `tms-frontend/src/shared/ui/FileUploadBox.vue` 的点击选择和拖放能力；页面继续复用 All Styles 的工作簿工具栏、表格、筛选和分页交互，不另建平行上传组件或工作簿 UI。
5. 修改 Delay Report 的表头、映射、重复策略、保存契约或数据库字段时，必须同步核对前后端类型，并运行：
   - `cd tms-backend && python -m unittest tests.test_delay_report_module tests.test_delay_report_store tests.test_delay_report_api -v`
   - `cd tms-frontend && npm run test -- src/pages/database-delay-report/DatabaseDelayReportPage.test.ts src/pages/database-delay-report/DelayReportImportDrawer.test.ts src/pages/database-delay-report/delayReportApi.test.ts src/pages/database-delay-report/delayReportModel.test.ts`

## Jessica / Jessca 模块边界

1. Jessica 组当前包含 `/#/jessca`、`/#/jessca/tc-inv-template`、`/#/jessca/packing-goods-description-check`、`/#/draft-packing-compare`、`/#/web-automation/scenarios/shipping-automation`、`/#/web-automation/scenarios/xinlongtai-shipping-automation`、`/#/web-automation/scenarios/tc-inv-automation`、`/#/web-automation/scenarios/xo-tc-inv-automation`、`/#/web-automation/scenarios/po-auto-download`、`/#/web-automation/scenarios/packing-list-auto-download`、`/#/web-automation/scenarios/inspection-report-auto-download`、`/#/web-automation/scenarios/packing-list-dispatch-automation` 和 `/#/web-automation/scenarios/dispatch-automation` 等入口；分组与排序以 `tms-frontend/src/domain/moduleCatalog.ts` 为准。
2. Jessca 发票核对前端主要位于 `tms-frontend/src/pages/jessca/`，后端主要位于 `tms-backend/api/jessca_api.py` 和 `tms-backend/modules/jessca_module.py`；修改 invoice 表头、参考表诊断或 optional packing PDF 逻辑时必须同步核对前后端契约和 `tms-backend/tests/test_jessca_module.py`。
3. Jessca TC INV 生成 TMS Invoice 前端位于 `tms-frontend/src/pages/jessca-tc-inv-template/`，后端复用 `tms-backend/api/jessca_api.py` 中的 `/api/jessca/tc-inv-template/process` 和 `/api/jessca/download/{filename}`，处理模块位于 `tms-backend/modules/jessca_tc_inv_template_module.py`；修改 TC INV PDF 解析、模板写入或下载结果字段时必须运行 `python -m unittest tests.test_jessca_tc_inv_template_module tests.test_jessca_tc_inv_template_api -v`。
4. Jessca Packing List Goods Description 检测前端位于 `tms-frontend/src/pages/jessca-packing-goods-description-check/`，后端位于 `tms-backend/api/jessca_packing_goods_description_api.py` 和 `tms-backend/modules/jessca_packing_goods_description_module.py`；修改 Goods Description 提取、缺失判定、结果 workbook 或归档字段时必须运行 `python -m unittest tests.test_jessca_packing_goods_description_module tests.test_jessca_packing_goods_description_api -v`。
5. 产地证核对前端位于 `tms-frontend/src/pages/draft-packing-compare/`，后端位于 `tms-backend/api/draft_packing_compare_api.py`、`tms-backend/modules/draft_packing_compare_module.py` 和 `tms-backend/modules/origin_certificate_ocr.py`；修改 PDF 解析、多文件批量、Form D/Form E 或 Packing List 表格规则时至少运行 `python -m unittest tests.test_draft_packing_compare_module -v`。
6. Jessica browser automation 场景的业务入口已直接出现在侧边栏；不要重新引入只作为中转的大卡片入口。旧 `/browser-plugins` 和 `/jessica-infornexus` 不再是当前模块入口，前端只保留兼容重定向到 `/eric-infornexus`。
7. PO 自动下载前端位于 `tms-frontend/src/pages/po-auto-download/`，执行器逻辑位于 `tms-electron-app/automation-apps/shipping-automation-demo/po-auto-download/`；模板下载走后端 `/api/system/config/po-auto-download/template/download`，不要把模板固定放进前端 public 目录。
8. TC INV、XO TC INV、Packing List 下载、验货报告下载、Packing List Dispatch 和样品自动化前端分别位于 `tms-frontend/src/pages/tc-inv-automation/`、`tms-frontend/src/pages/xo-tc-inv-automation/`、`tms-frontend/src/pages/packing-list-auto-download/`、`tms-frontend/src/pages/inspection-report-auto-download/`、`tms-frontend/src/pages/packing-list-dispatch-automation/` 和 `tms-frontend/src/pages/sample-automation/`；执行器业务逻辑分别位于 `tms-electron-app/automation-apps/shipping-automation-demo/modules/tc-inv-automation/`、`modules/xo-tc-inv-automation/`、`modules/packing-list-auto-download/`、`modules/inspection-report-auto-download/`、`tms-electron-app/automation-apps/dispatch-automation/modules/packing-list-dispatch-automation/` 和 `tms-electron-app/automation-apps/dispatch-automation/modules/sample-automation/`。样品自动化当前以 VENT 为独立物理副本基线，后续业务微调不得回写 VENT 原页面或 `shipping-automation-demo` 核心流程。修改这些自动化流程时必须同步核对前端入口、执行器模块、运行记录和直连 fetch 白名单。
9. XO TC INV 在 Validate 和 PDF 下载后只读检查页面是否出现 Approve，该状态只写入结果，不参与既有流程成败判断；结果 Excel 固定使用 `结果` Sheet，列为 `发票号`、`是否点击validate`、`是否变成approve`。修改该结果表或审批状态逻辑时运行 `node --test tms-electron-app/automation-apps/shipping-automation-demo/modules/xo-tc-inv-automation/artifacts.test.mjs tms-electron-app/automation-apps/shipping-automation-demo/modules/xo-tc-inv-automation/workflow.test.mjs`。

## Jane 模块边界

1. Jane 相关前端源码主要位于：
   - `tms-frontend/src/pages/jane/`
   - `tms-frontend/src/pages/jane-finished-goods-merge/`
   - `tms-frontend/src/pages/jane-sap/`
   - `tms-frontend/src/pages/jane-infornexus/`
   - `tms-frontend/src/pages/jane-bom-compare/`
   - `tms-frontend/src/pages/jane-bom-summary/`
   - `tms-frontend/src/pages/jane-outbound-compare/`
   - `tms-frontend/src/shared/styles/jane-page.scss`
2. Jane 相关后端源码主要位于：
   - `tms-backend/api/jane_api.py`
   - `tms-backend/api/jane_finished_goods_merge_api.py`
   - `tms-backend/api/jane_bom_compare_api.py`
   - `tms-backend/api/jane_bom_summary_api.py`
   - `tms-backend/api/jane_outbound_compare_api.py`
   - `tms-backend/modules/jane_module.py`
   - `tms-backend/modules/jane_finished_goods_merge_module.py`
   - `tms-backend/modules/jane_workbook_compare_module.py`
   - `tms-backend/modules/jane_bom_compare_module.py`
   - `tms-backend/modules/jane_bom_summary_module.py`
   - `tms-backend/modules/jane_outbound_compare_module.py`
3. Jane 成品表合并入口是 `/#/jane/finished-goods-merge`，前端位于 `tms-frontend/src/pages/jane-finished-goods-merge/`，后端 API prefix 是 `/api/jane-finished-goods-merge/*`；修改上传字段、合并结果、下载路径或历史 module id 时运行 `python -m unittest tests.test_jane_finished_goods_merge_module tests.test_jane_finished_goods_merge_api -v`，并同步核对前端页面模型测试。
4. Jane 成品表生成和成品表合并统一调用 `jane_workbook_compare_module.py`。生成流程以 `Result Set` 为来源，合并流程以“原成品表 + 新下单部分表”为来源；明细必须按规范化后的 `PO Number + PO Line Item #` 唯一键逐行核对，不得改为数量汇总匹配。
5. 两种流程的最终工作簿都必须覆盖写入且只保留一份 `PO_Text_Compare` 和 `Details_Compare`。核对状态包括 `OK`、`DIFFERENT`、`MISSING_IN_SOURCE`、`MISSING_IN_OUTPUT`、`DUPLICATE_KEY`；字段差异只标记对应值，缺失或重复键只标记关键诊断单元格。核对异常不得阻断主业务结果生成，旧核对 Sheet 也不得在后续合并中被识别为款号 Sheet。
6. 修改 Jane 成品表来源解析、唯一键、可比字段、核对 Sheet、状态、标色或合并忽略列表时，必须运行 `cd tms-backend && python -m unittest tests.test_jane_workbook_compare_module tests.test_jane_module tests.test_jane_finished_goods_merge_module tests.test_jane_finished_goods_merge_api -v`。
7. Jane SAP 与 Jane Infornexus 是 Jane 组内浏览器自动化入口；`/#/jane-infornexus` 是 released Bulk 自动化的 canonical 侧边栏入口，页面复用 `shipping-automation-2` 执行器能力，旧 `/web-automation/scenarios/shipping-automation-2` 只按现有兼容路径维护，不作为新扩展入口。
8. 优化 Jane 模块时先核对现有页面、API 模块和后端处理模块的契约；不要只改单端并假设另一端兼容。
9. Jane 前端 UI 调整必须保持现有产品体验和共享样式一致，避免重新设计导航模型或视觉语言。

## Jason 模块边界

1. Jason / 发票 PDF 重排序的 canonical 前端入口是 `/#/jason/pdf-reorder`，canonical 后端 API prefix 是 `/api/jason/pdf-reorder/*`。
2. `it-invoice-pdf-reorder` 是历史兼容技术标识；旧前端路由、旧 API prefix 和 legacy `/api/preview-invoice`、`/api/preview-po`、`/api/extract-numbers`、`/api/process` 在未确认历史包无调用前不得删除。
3. Jason 前端源码主要位于 `tms-frontend/src/pages/jason-pdf-reorder/`；后端 API 仍位于 `tms-backend/api/it_invoice_pdf_reorder_api.py`，响应 schema 位于 `tms-backend/api/jason_pdf_reorder_schemas.py`。
4. 修改 Jason 模块时不得改动业务字段名 `invoice_pdf`、`po_pdf`、下载 URL 形状或旧接口响应字段，除非明确进行 breaking change。
5. Jason Result Set Excel 入口是 `/#/jason/result-set-excel`，前端位于 `tms-frontend/src/pages/jason-result-set-excel/`，后端位于 `tms-backend/api/jason_result_set_excel_api.py` 和 `tms-backend/modules/jason_result_set_excel_module.py`；修改该流程时同步核对处理历史 module id 和下载 URL。
6. Jason Result Set 的 Bulk 接受 `ZGPS/ZREG` 并继续使用源码中的 Bulk GPS 白名单，当前包含 `825066/825057/825254/825054/825056/825065`；Sample 接受 `ZSAM/ZSAN/ZSAP/ZSAS` 并继续使用源码中的 Sample GPS 白名单，当前包含 `825059`，`bulk_sample` 必须分别应用两类规则。输出 `目标表` J1 和 `Sheet1` 日期列表头统一为 `PODD`；Bulk 和 Sample 日期筛选及输出都使用源文件 `PODD`，模板 lookup 仅用于保留既有订单匹配诊断。
7. 修改 Jason Result Set 的筛选、模板写入、下载响应或输出字段时运行 `cd tms-backend && python -m unittest tests.test_jason_result_set_excel_module tests.test_jason_result_set_excel_api -v`，并覆盖 Bulk GPS 白名单、Sample 非白名单 GPS 和 `bulk_sample` 混合规则。

## Eric / Infornexus 模块边界

1. Eric Excel 数据处理前端主要位于 `tms-frontend/src/pages/eric/`，后端主要位于 `tms-backend/api/eric_api.py` 和 `tms-backend/modules/eric_module.py`。
2. Eric Excel 后端公共门面保持 `tms-backend/modules/eric_module.py`；工作簿工具、Pack Size 源文件处理、YTIC 解析和核对输出分别位于 `eric_workbook_utils.py`、`eric_source_processing.py`、`eric_ytic_parser.py` 和 `eric_reconciliation.py`。后续业务调整放入对应内部模块，不把实现重新堆回门面。
3. iPlex 双表核对前端位于 `tms-frontend/src/pages/iplex-dual-table-compare/`，属于 Eric 组，不属于 Lucia/TMS Finance 组。
4. Eric Infornexus canonical 前端入口是 `/#/eric-infornexus`，页面组件位于 `tms-frontend/src/pages/infornexus-auto-add/`；旧 `/browser-plugins`、`/jessica-infornexus` 仅保留历史重定向，不得作为新功能入口继续扩展。
5. 修改 Infornexus 本地自动化直连时，先核对 `scripts/engineering/frontend-direct-fetch-boundary.test.mjs` 白名单、`tms-frontend/src/pages/web-automation/` 共享执行器约束、`tms-electron-app/automation-apps/registry.json` 和对应执行器 README/启动脚本。

## Lucia / TMS Finance 模块边界

1. Lucia 组当前包含 `/#/tms-finance-internal-reconciliation` 与 `/#/tms-finance-work-sales`，前端共享 `tms-frontend/src/pages/tms-finance-internal-reconciliation/TmsFinanceInternalReconciliationPage.vue`，具体流程由 `tmsFinancePageModel.ts` 按 route name 解析。
2. 内销对账后端位于 `tms-backend/api/tms_finance_internal_reconciliation_api.py` 和 `tms-backend/modules/tms_finance_internal_reconciliation_module.py`；修改 Sample/Bulk 来源行写入、附加费列或目标 workbook 格式时运行 `python -m unittest tests.test_tms_finance_internal_reconciliation_module -v`。
3. Work Sales 后端位于 `tms-backend/api/tms_finance_work_sales_api.py` 和 `tms-backend/modules/tms_finance_work_sales_module.py`；目标同时兼容旧版单 Sheet `Turnover Details` 和新版 `Sales Details` / `Purchase Details` 双 Sheet 模板。新模板第 2 行是表头、第 3 行开始写明细，`B1` 只保留月份标识且不参与来源行筛选；目标日期列兼容 `PODD` 和 `HANDOVER DATE`，来源仍读取 `HANDOVER DATE`。
4. 修改 Work Sales 写入逻辑时运行 `cd tms-backend && python -m unittest tests.test_tms_finance_work_sales_module -v`，并用真实 bulk `.XLS` 和空 TURNOVER 模板做接口级回归；新模板至少核对 Sales/Purchase 写入数量、`B1` 保留和 `PODD` 写入，旧模板仍需覆盖兼容路径和空模板边界。
5. Lucia 前端只保留业务字段、按钮文案、API 参数映射、结果摘要转换和历史 module id 等差异；不要恢复内容区大卡片流程切换器。

## Sophia/Tina 模块边界

1. Sophia/Tina 报表使用原生 PivotTable 模板刷新路线；不要用 `openpyxl` 从零创建 PivotTable，也不要回退为静态汇总 sheet，除非用户明确改需求。
2. `tms-backend/templates/sophia_tina_pivot_template.xlsx` 是后端运行必需资源。修改模板、生成逻辑或发行配置时，必须同时验证源码环境和 PyInstaller runtime 环境都能找到模板。
3. 发行包内模板必须同时存在于 `resources/backend/templates/sophia_tina_pivot_template.xlsx` 和 `resources/backend-runtime/tos-backend/_internal/templates/sophia_tina_pivot_template.xlsx`。
4. 修改 Sophia/Tina 报表生成逻辑后，至少运行 `python -m unittest tests.test_sophia_tina_module -v`，并检查生成文件仍保留原生 pivot XML、`Table1` 范围和 PivotCache source range。

## 后端规则

1. 保持现有 FastAPI API 兼容，除非用户明确要求 breaking change。
2. 每个业务模块保持 `api/{module}_api.py` + `modules/{module}_module.py` 的边界。
3. Excel 处理逻辑放在 `tms-backend/modules/`；API 层负责上传、下载、参数校验和响应封装。
4. 固定业务模板的 Excel 表头和 Sheet 定位优先复用 `tms-backend/utils/excel_header_detection.py`；解析失败时，用户可见诊断应包含文件名、候选 Sheet 信息和缺失字段，避免只报“未找到表头”。
5. 用户显式选择 Sheet、表头行或字段映射的通用工具必须尊重用户配置；这类工具只增强文件名、选中 Sheet、可用 Sheet、越界范围和缺失字段诊断，不自动改选其他 Sheet。
6. 所有上传文件名和下载文件名必须做 basename、扩展名和目录边界校验，避免路径遍历。
7. 不新增 `HTTPException(status_code=500, detail=str(e))` 这类内部异常直出。对用户返回脱敏消息，内部细节写入受控日志或诊断信息。
8. CORS 默认只允许本地前端来源；服务器或特殊部署必须通过 `TMS_CORS_ALLOW_ORIGINS` 显式配置允许来源。禁止恢复 `allow_origins=["*"]` + `allow_credentials=True`，除非先完成 Electron、浏览器和服务器暴露面的风险评估。
9. Excel 处理结果历史归档统一走 `tms-backend/utils/excel_result_history.py`。本地后端不得默认直连本机 MinIO 保存历史结果；需要服务器持久化时，通过 `TOS_PROCESS_HISTORY_ARCHIVE_URL` + `TOS_PROCESS_HISTORY_ARCHIVE_WRITER_ID` + `TOS_PROCESS_HISTORY_ARCHIVE_TOKEN` 调用服务器 `/api/process-history/result-files`，由服务器后端写 `tos-results` 和 MySQL。
10. 历史结果归档失败不得阻断当前 Excel 处理；当前结果仍保留旧 `/download/{filename}` 下载能力，响应中用 `history_warnings` 提示历史归档缺失。
11. `TOS_PROCESS_HISTORY_WRITE_TOKEN`、`TOS_PROCESS_HISTORY_ARCHIVE_TOKEN`、MinIO access key/secret 和 MySQL 密码只能通过环境变量或已忽略的私有配置注入，禁止写入仓库、日志、remote URL 或提交信息。
12. 公网跨站归档必须使用 `X-TOS-History-Writer-Id` + token，并由接收端 `TOS_PROCESS_HISTORY_WRITER_BINDINGS_JSON` 把每个发送方绑定到固定租户和服务账号；发送端不得转发当前终端用户的 `tenantId`、`actorUserId`、`actorUsername`，避免同一站点多用户与固定 writer 范围冲突。接收端仍只把旧客户端携带的三项字段作为一致性校验，禁止作为授权范围事实源。Nginx 必须在读取大文件 body 前走内部预鉴权，并保留独立速率、并发和 body 上限。
13. 后端依赖当前使用 `requirements.txt`，不要为普通任务强制迁移到 `pyproject.toml`。

## 版本更新记录边界

1. `/release-updates` 页面从后端 `/api/release-updates` 读取记录，后端不可用时使用 `tms-frontend/src/shared/version/releaseHistory.json` 作为本地 fallback。
2. 版本发布事实以 `semantic-release` 生成的 Git tag、`tms-frontend/src/shared/version/releaseManifest.json` 和服务器包 `deploy/manifest.json` 为准；本地 Git hook 记录只作为辅助，不作为正式发布事实来源。
3. 服务器 MySQL `tos_release_records` 是版本更新页面查询主源；本地 `releaseHistory.json` 和后端默认 seed 是可再生成缓存，使用 `npm run release:updates:pull` 从服务器拉取合并。
4. 写入版本更新记录默认通过服务器 `/api/release-updates`，使用 `npm run release:updates:push:dry-run` 预览、`npm run release:updates:push` 写入；禁止提交数据库账号、写入 token 或连接串。
5. 后端默认 seed 位于 `tms-backend/data/release_updates_seed.json`，必须与 `releaseHistory.json` 保持同步；新增历史条目时运行相关一致性测试。
6. 服务器发布包优先使用 release manifest 生成 `releaseUpdateRecord` 并在部署脚本中同步到后端记录接口；修改该链路时必须同时核对 `scripts/engineering/package-server-update.mjs`、`scripts/server/apply-server-update.sh` 和相关测试。
7. 必须区分三个版本命名空间：TOS 产品版本、随 TOS 安装包同步的 Electron/automation bundled snapshot 元数据、独立 automation module/helper 热更新记录。不同命名空间的版本号不得直接比较，也不得用历史记录中的最大版本反推 TOS 产品版本。
8. `GET /api/release-updates` 顶层 `version` 必须返回当前后端 `APP_VERSION`；`records[*].version` 可以是 TOS、helper 或具体 module 的独立发布版本，即使数值高于产品版本也不得覆盖顶层 `version`。
9. `npm run version:set -- <version>` 会同步 `app-version.json`、前后端版本常量、Electron package/lock、automation helper、automation registry 和部分 automation app package 元数据。它只用于用户明确指定产品版本的场景；分支落后主线时应优先同步最新 Gitea `main`，不得用 `version:set` 代替 fetch、合并或 rebase。
10. TOS 产品版本由 Gitea `main` 上的 `semantic-release` 基于最新 TOS `v*` tag 和 Conventional Commits 计算。功能分支显示旧版本通常表示分支基线落后，不表示需要在分支上自行递增版本。
11. 手工对齐版本前必须取得可核验的 Gitea release/tag、commit、发布日期和 release notes；不得根据页面记录排序、模块版本或记忆猜测版本。手工对齐后必须检查 `version:set` 的完整 diff，避免把独立模块热更新版本误写成产品版本。
12. 版本链路改动至少运行 `npm run test:version`、后端 app/release-updates 专项测试、`npm run release:updates:check-local` 和 `npm run server:package:dry-run`；重启本地后端后再运行 `npm run check:backend-version`，确认根接口与 `/api/release-updates` 都返回当前产品版本。
13. Conventional Commit 的类型与可选 scope 保留机器可识别的英文，冒号后的标题和正文必须使用中文；`semantic-release` 生成的 Gitea Release、`CHANGELOG.md` 分组标题和自动发布提交说明也必须使用中文。技术标识、版本号和错误原文可保留英文，历史 release/tag 不回写。

## Electron、自动化和发布规则

1. 修改 `tms-electron-app/main-simple.js`、`preload.js`、`package.json`、`scripts/`、自动更新、协议注册或 NSIS 配置前，先说明影响面。
2. `electron-builder`、自动更新 feed、`manual-downloads.json`、`update-changelog.json`、COS/CDN 地址、`TOS_FRONTEND_SOURCE`、安装包输出规则、TOS 桌面安装器和 payload 生成链路属于发布敏感区域。
3. 发布敏感改动必须成套验证，不能只改单文件后建议发布。
4. 正式 Windows 本地发行入口是 `cd tms-electron-app && npm run build:win`；`npm run pack` 不是正式发行入口。
5. 修改 `electron-builder`、`backend-runtime`、`extraResources`、`afterPack`、更新清单、TOS 桌面安装器脚本或发行校验脚本时，必须成套运行 `verify-renderer-package` 和 `verify-release-package`。
6. `app.asar` 必须保持瘦身校验，不得包含 `backend-runtime/`、`automation-apps/`、`automation-launcher/`、`browser-plugins/`、`external-apps/`、旧 `dist*` 或嵌套 `app.asar`。
7. 本地发行产物默认只保留在 `tms-electron-app/dist`，不上传 Gitea/GitHub Release，除非用户明确要求。
8. 发行完成后报告 installer、免安装 zip、`app.asar`、`backend-runtime`、`external-apps` 的实际大小。
9. `backend-runtime` 依赖瘦身是独立优化项；不要在普通打包修复里顺手移除 `torch`、`cv2`、`pyarrow`、`scipy` 等大依赖。
10. `automation-apps/`、`automation-launcher/`、`browser-plugins/`、`external-apps/` 是独立运行边界。修改时先读对应 README、registry 和启动脚本。
11. 不修改 `archive/legacy-packaging/`，除非任务明确是处理历史打包方案。
12. TOS 桌面轻量在线安装器脚本是 `scripts/build-tos-desktop-nsis-installer.ps1`，完整安装包脚本是 `scripts/build-tos-desktop-full-nsis-installer.ps1`；对应后端下载配置接口为 `/api/system/config/tos-desktop/*` 和 `/api/system/config/tos-desktop-full/download`。

## 服务器部署规则

1. 服务器 `~/TOS` 目录式 Docker Compose 部署必须遵循 `docs/server-deployment-runbook.md`，不要把 `~/TOS` 当作 Git 仓库直接 `git pull`。
2. 默认服务器发布流程是：本地合并并推送到 Gitea `main`，服务器执行快捷命令 `deploy-tos`。该命令指向 `/home/obito_li/server-scripts/deploy-tos.sh`，通过 `TOS_GITEA_REMOTE_URL=ssh://git@gitea-tos/luenthai-ai/TOS.git` 使用 Gitea deploy key 免密拉取代码，并调用 `scripts/server/deploy-gitea-main.sh` 在服务器本地生成发布包并部署到 `~/TOS`。
3. 服务器发布包同步 `tms-backend`、`tms-frontend` 和 `tms-identity-service` 源码；只有服务器私有 Compose 已定义 `tos-identity` 时才构建并启动 Java 身份服务。始终保留服务器侧 Dockerfile、`nginx.conf`、`docker-compose.tos.yml` 和 TOS 之外仍在使用的 `authelia/`；TOS 路径本身不得继续继承 Authelia 登录。
4. 服务器部署不等于 Windows Electron 打包；只有发布桌面安装包、自动更新包或正式 Windows 客户端时，才运行 `npm run build:win`。
5. `~/TOS/.deploy_uploads/` 仍作为部署脚本内部包落地和应用目录；只有 Gitea 或服务器拉代码不可用时，才退回“本机生成 `.tar.gz` 后手动上传 `.deploy_uploads`”的备用流程。
6. 自己的测试服务器继续使用 `deploy-tos`；北京测试服务器固定使用 `npm run server:deploy:beijing`，由 Node 包装器读取 `scripts/server/deploy-beijing-from-local.ps1.txt` 并通过 stdin 交给 PowerShell，生成标准服务器包后由本机 `scp` 上传到 `/home/tosadmin/TOS-source/release/server/`，最后自动在北京服务器执行包内 `deploy/apply-server-update.sh`。北京临时 HTTP edge bootstrap 只在首次接入或明确的基础设施变更时由管理员交互执行；日常 `server:deploy:beijing:http` 不得重复调用 edge 配置脚本，也不得依赖 `sudo -v`。不要把部署源码改回可执行 `.ps1`，也不要使用或恢复 `scripts/server/deploy-to-beijing.sh` 这类从公司测试服务器中转北京的 SSH 推送脚本。
7. 服务器发布包不包含 `tms-electron-app/automation-apps`、`automation-launcher`、`browser-plugins` 或 `external-apps`；桌面自动化修复需要单独走 Electron/automation helper 交付链路。
8. 截图或服务器中如存在 `_deploy_uploads`、`_source_uploads`，视为历史目录；新流程不写入这些目录。
9. `~/TOS-source` 仍是源码 Git checkout；`~/TOS` 仍是 Docker Compose 部署目录，不允许在 `~/TOS` 中执行 `git pull`。
10. 同一版本同时发布东莞和北京时，前端只能在发布端构建一次：生成一个标准服务器包后，必须先在东莞验证，再把同一个 `.tar.gz`（以及同一个 `.sha256`）原样上传北京；不得在第二台服务器重新运行 `server:package`，也不得让 `apply-server-update.sh` 执行 `docker compose build tos-frontend`。包内 `deploy/manifest.json.frontendDist`、宿主机 `tms-frontend/dist` 和运行容器 `/usr/share/nginx/html` 的文件集合及 SHA-256 必须完全一致。

## 可用检查命令

按改动范围选择最接近的真实命令。若命令不存在，明确说明未运行原因。优先使用仓库根目录工程入口；需要调试单个子项目时，再切到对应子项目目录运行原生命令。

### 根目录入口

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

`npm run check:quick` 运行工程脚本测试、前端 lint/typecheck/test、FastAPI unittest、Run Observer Python/Node SDK 测试、`scripts/local` 测试、Source Diagnostics 独立测试、Java identity tests 和 Electron script tests；`npm run check:changed:dry-run` 基于当前分支和工作区预览最小检查集，`npm run check:changed` 执行该检查集；`npm run check` 运行相同跨项目门禁、完整前端、完整 FastAPI 后端、Java 身份服务和 Electron 脚本检查。Source Diagnostics 只有真实 Hermes/AIAgent 宿主集成用例可在 LuenThai Desktop Hermes runtime 缺失时明确 skip。根目录入口不运行 `npm run pack`、`npm run build:win` 或发布清单写入命令。

### 日常开发验证分层

日常开发验证按风险分层选择，不把 `npm run check:quick` 作为所有普通改动的默认门禁：

1. 文档、规则、说明或低风险清理改动，先运行 `npm run check:changed:dry-run`；确认建议合理后运行 `npm run check:changed`。docs-only 改动应只规划 committed、staged 和 working tree 的 whitespace 检查。
2. 小范围前端 UI、文案或局部路由改动，优先运行 `cd tms-frontend && npm run lint`、`npm run typecheck` 和相关 `vitest`；必要时再补 `npm run build`。
3. 小范围后端单模块改动，优先运行对应 `python -m unittest tests.test_xxx -v`、相关 class 或相关 method；涉及语法或导入边界时再补 `python -m compileall .`。
4. Java 身份服务改动运行 `npm run check:identity`；登录、会话、验证码、权限、Flyway 或安全配置改动不得只编译不测试。
5. 涉及公共工具、前后端契约、依赖、版本发布、CI/CD、服务器部署、Electron 打包、认证、下载、发布/打包配置等高风险区域时，先运行 `npm run check:changed:dry-run`，按其映射出的 workflow 配置测试、发布配置测试、服务器包测试、Electron 脚本测试或其他专项检查执行；只有检查规划器无法安全缩小范围，或变更触及 CI runner、发布、部署、打包、认证、版本生成等核心边界且没有专项门禁时，才升级到 `npm run check:quick`。
6. 合并或推送 Gitea `main` 前，先确认当前 commit 已按 `check:changed` 建议完成一次本地检查；同一 commit 合并进本地 `main` 后不重复跑相同检查。推送 `gitea/main` 后以远端完整 CI 作为最终门禁；只有远端新增提交与当前改动有交集、触及核心边界，或 `check:changed` 明确升级时，才补跑对应专项检查或 `npm run check:quick`。
7. 主线推送被拒绝或发现远端 `main` 前进时，先 `fetch` 并检查新增提交影响面。如果远端新增提交与当前改动无文件交集，且不涉及公共 API、发布、部署、下载、版本、认证等高风险区域，只需重新合并后运行针对性检查和 `git diff --check`；如果新增提交触及高风险区域或与当前改动文件有交集，运行相关专项测试。远端频繁前进时，不应每合并一次都重复全量运行，除非新增提交改变了高风险边界。
8. 正式大版本、Windows 桌面打包发布、自动更新或安装器链路改动，按发布敏感规则运行 `npm run check` 或发布专项验证。
9. 若 `npm run check:quick` 超过 12-15 分钟或长时间无新输出，应先确认当前子命令、进程状态和最后一个测试栈，再定位慢测试、网络重试或重复覆盖，不得直接判断为死锁，也不得简单删除安全、契约、发布或部署关键测试。
10. 项目后端检查入口必须通过 `python -m unittest discover -s tests -t . -v` 加载 `tms-backend/tests/__init__.py`，由其设置 `TOS_PROCESS_HISTORY_DISABLE_LOCAL_ARCHIVE=true`；普通本地/CI unittest 不依赖本机 MinIO。需要验证真实历史归档时，单独配置服务器归档接口或受控的服务器本地 MinIO/MySQL 集成环境。
11. 若因确认外部服务重试而中止全量检查，必须明确报告“全量检查未完成”、已通过范围和中止位置；修复或补测后只重跑失败/受影响专项，未取得完整结果前不得声称 `check:quick` 或 `check` 已通过。

Gitea 检查环境会先在 runner 的仓库工作区创建 `.venv`，通过该虚拟环境运行 `npm run ci:install` 安装依赖，并复用同一 `.venv` 运行 `npm run check` 做远端完整检查。CI 系统包需包含 `nodejs`、`npm`、Python venv 支持、Java 21、Maven，以及 Electron 自动化脚本测试使用的 `zip`、`unzip`、`lsof`。Alpine CI 只为脚本级检查跳过 `rapidocr` 和 `onnxruntime` 这组可选 OCR engine runtime，正式后端 `requirements.txt` 仍保留完整依赖。远端检查不得顺手加入 `pack`、`build:win`、发布清单写入、上传或正式发布步骤；历史旧远端工作流不作为当前发布路径。

用户可见改动默认由 `semantic-release` 根据 Conventional Commits 自动判断版本，并维护 `tms-frontend/src/shared/version/releaseNotes.json` 与 `tms-frontend/src/shared/version/releaseManifest.json`。普通功能、修复和文档清理不要手改 `releaseNotes.json` 或运行 `version:bump`；只有用户明确指定本地版本时才使用 `npm run version:set -- <version>`。
`releaseNotes.json` 只描述当前版本变更；自动发布会重写 `added`、`improved`、`fixed` 数组。若确实手工指定版本，必须确认 `releaseNotes.json.version` 与 `app-version.json` 一致，并移除上一版本遗留条目。
`releaseManifest.json` 是当前版本发布档案，包含版本、tag、commit、通道、发布日期、当前 release notes 和构建产物占位；服务器包存在该文件时优先用它生成部署记录。`/release-updates` 的内置历史时间线由 `tms-frontend/src/shared/version/releaseHistory.json` 和后端默认 seed 同步维护；新增历史条目时必须用测试校验前后端内容一致。

### 前端

```powershell
cd tms-frontend
npm run lint
npm run typecheck
npm run test
npm run build
npm run preview
```

### 后端

```powershell
cd tms-backend
python -m unittest discover -s tests -t . -v
python -m compileall .
```

### Electron

```powershell
cd tms-electron-app
npm run build:frontend
npm run pack
npm run verify:renderer-package
npm run verify:release-package
node --test scripts/build-backend-runtime.test.js scripts/run-pack-default.test.js scripts/legacy-archive.test.js scripts/verify-release-package.test.js
```

`npm run pack` 只用于普通打包/校验，不作为正式 Windows 发行入口。

### 发布前完整验证

```powershell
cd tms-electron-app
npm run build:win
node scripts/verify-renderer-package.js
node scripts/verify-release-package.js
```

发布前还应手动验证 Electron 启动、后端 `/health`、主要业务模块 Excel 上传/处理/下载、更新状态和诊断导出。

## Git 规则

1. 默认从 `gitea/main` 更新主线，除非用户明确要求处理历史远端，否则不以其他远端作为主线。
2. 新任务先执行 `git fetch gitea main --prune`，再从最新 `gitea/main` 创建 `codex/<topic>` 分支；继续已有分支时，在工作区 clean 的前提下 `git rebase gitea/main`。
3. 新功能或项目规则改动使用 `codex/` 前缀分支，例如 `codex/update-tos-agents-rules`。
4. 提交信息使用 Conventional Commits。类型和可选 scope 保留英文，冒号后的标题及正文使用中文，例如 `feat(storage): 将处理文件镜像到公司归档存储`、`docs: 添加 TOS AI 协作规则`。创建合并提交时必须显式填写中文标题，例如 `chore(merge): 同步最新 Gitea main`；不得直接采用 Git 自动生成的 `Merge ...` 英文标题。
5. 每次提交只包含一个功能或一个明确规则改动。
6. 未经用户明确要求，不执行 `git add`、`commit`、`pull`、`merge`、`rebase`、`reset`、`force push`、删除分支或发布操作。
7. 推送 `main` 遇到远端更新或非 fast-forward 拒绝时，按“日常开发验证分层”的主线推送验证节流规则处理：先看新增提交影响面，再决定针对性补测、专项测试或是否需要升级到 `npm run check:quick`。

## Token 用量治理

1. 单人一周 430,000,000 tokens 视为异常红线，达到该量级先做用量审计。
2. 单 session 超过 1,000,000 tokens 时，复盘是否读取了过多上下文；超过 5,000,000 tokens 时，拆分任务并收敛输入。
3. 单日超过 30,000,000 tokens 时，当天先做用量审计再继续扩大上下文。
4. 用量审计默认看 Top 10 高消耗 session、按天/软件/模型分布、input/output 比例、单 session 峰值、工具调用次数和文件读取次数。
5. input tokens 占比异常偏高时，优先减少输入上下文，而不是只更换模型。

## 交付格式

完成任务后简洁说明：

- 修改了哪些文件
- 运行了哪些验证
- 是否有风险或未完成项

不要输出完整日志、大段代码复述或无关解释，除非用户明确要求。

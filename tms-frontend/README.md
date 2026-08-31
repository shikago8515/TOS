# tms-frontend

`tms-frontend` 是 TOS 当前长期维护的前端源码工作区。恢复出的打包前端保留在：

```text
../tms-electron-app/recovered-frontend
```

该恢复包只作为视觉和行为基线。默认 Electron 打包使用本目录生成的 `dist`；只有紧急回退时才设置 `TOS_FRONTEND_SOURCE=recovered`。

## 技术栈

- Vue 3
- TypeScript
- Vite
- Vue Router
- Sass
- Vitest
- ESLint

当前项目已配置低侵入 ESLint 静态门禁；尚未配置 Prettier，不要在交付说明中声称已运行不存在的格式化命令。

## 命令

```powershell
npm run dev
npm run dev:hybrid
npm run dev:server
npm run dev:local
npm run lint
npm run typecheck
npm run test
npm run build
npm run preview
```

`npm run dev` 与 `npm run dev:hybrid` 使用 Hybrid 模式：服务器共享数据接口读取远程后端，本地执行、Excel/PDF 处理和写入接口继续走本机 FastAPI `http://127.0.0.1:8000`。`npm run dev:local` 是纯本地后端模式；只有 `npm run dev:server` 使用 server mode，并读取 `.env.server` 的公开 `VITE_BACKEND_URL` 连接服务器后端。四者都占用 `5174`，切换模式前先停止旧 Vite 进程；根目录入口矩阵见 `../docs/engineering-entrypoints.md`。

当前端口：

- dev / dev:hybrid / dev:server / dev:local：`http://127.0.0.1:5174`
- preview：`http://127.0.0.1:4174`

## 身份服务运行边界

- Web 页面部署在 `/tos` 下时通过同源 `/tos/identity-api` 访问 Java 身份服务。显式配置时优先读取 `VITE_IDENTITY_API_URL`，非本机地址必须使用 HTTPS。
- 本机联调未配置 `VITE_IDENTITY_API_URL` 时，身份服务默认地址为 `http://127.0.0.1:8080`。
- Electron 生产 renderer 使用 `file://`；身份请求统一走受限 main-process IPC，远程 FastAPI 的 JSON、multipart、Blob 和用户文件下载在目标为 HTTPS `/tos/desktop-api` 时也走受限 IPC。renderer 不发送、不读取 Bearer，也不能选择远程 origin、认证 header 或本机保存路径。
- Web 身份请求使用 HttpOnly Cookie 与 CSRF；Electron opaque Bearer 只保存在主进程内存，401、注销和清会话会移除。两种运行形态都禁止把令牌写入 `localStorage` / `sessionStorage`。
- Electron 远程 FormData 使用 MessagePort 分块背压，程序化 Blob 有 128 MiB 上限，用户下载由主进程直接流式落到 Downloads；三者只允许共享 client 登记的 method/path。Web 请求统一携带同源 Cookie，任一上传、JSON 或下载 `401` 都进入统一重新登录流程。不能在 URL 中携带令牌；正式端点和落盘边界见 `../tms-electron-app/README.md`。

## 源码约定

- 后端请求通过 `src/shared/api/backendClient.ts` 或页面级 API 模块封装。
- 导航和模块元数据来自 `src/domain/moduleCatalog.ts`。
- 路由定义来自 `src/app/routeCatalog.ts` 和 `src/app/router.ts`。
- 文件上传、进度、结果展示和处理历史优先复用 `src/shared/ui` 与 `src/shared/process`。
- Excel 处理型页面优先复用 `src/shared/ui/excel-process`、`FilePrecheckPanel`、`ProcessHistoryPanel`、`ResultSummary` 和 `src/shared/styles/jane-page.scss`；已有侧边栏和路由表达子流程时，不在内容区重复实现大卡片式流程切换。
- Excel 当前结果统一通过 `src/shared/process/processHistory.ts` 兼容文件名和归档对象；本地下载失败而归档地址存在时使用服务器归档兜底。浏览器自动化运行完成后使用 `src/pages/web-automation/persistedAutomationArtifacts.ts` 把后端持久化文件转为当前结果链接，避免执行器重启后继续展示失效的本机 URL。
- 历史结果页以服务器记录作为权威分页；localStorage 只保存本机待归档/故障回退记录。缓存读写、损坏 JSON、配额和安全异常均只产生 warning，不得改变业务处理成功状态。“清空本机记录”不删除服务器历史。
- 页面组件使用 Vue 3 Composition API 和 `<script setup>`。
- 组件样式默认 scoped；全局 CSS 仅用于 reset、design tokens 和项目级基础样式。

## 当前重建状态

当前侧边栏和模块顺序以 `src/domain/moduleCatalog.ts` 为准。canonical 页面入口包括：

- 基础、主数据与 Excel/PDF 处理：`/`、`/database/factories`、`/database/all-styles`、`/database/delay-report`、`/database/factory-oc`、`/jessca`、`/jessca/tc-inv-template`、`/jessca/packing-goods-description-check`、`/sophia-tina`、`/sophia/oc-available`、`/jane`、`/jane/finished-goods-merge`、`/jane-bom-summary`、`/jane-bom-compare`、`/jane-outbound-compare`、`/eric`、`/jason/pdf-reorder`、`/jason/result-set-excel`、`/draft-packing-compare`、`/tms-finance-internal-reconciliation`、`/tms-finance-work-sales`、`/iplex/dual-table-compare`、`/excel-template-mapper-test`。
- Jessica 浏览器自动化：`/web-automation/scenarios/shipping-automation`、`/web-automation/scenarios/xinlongtai-shipping-automation`、`/web-automation/scenarios/tc-inv-automation`、`/web-automation/scenarios/xo-tc-inv-automation`、`/web-automation/scenarios/po-auto-download`、`/web-automation/scenarios/packing-list-auto-download`、`/web-automation/scenarios/inspection-report-auto-download`、`/web-automation/scenarios/packing-list-dispatch-automation`、`/web-automation/scenarios/dispatch-automation`。
- 其他浏览器自动化和工具：`/agent`、`/web-automation`、`/jane-sap`、`/jane-infornexus`、`/eric-infornexus`、`/adidas-materials`、`/automation-templates`、`/settings`。

系统和辅助路由由 `src/app/router.ts` 维护，不一定出现在侧边栏模块清单中：

- `/admin`
- `/admin/organizations`
- `/download-center`
- `/release-updates`
- `/process-history/:personId`

当前模块目录不保留隐藏 placeholder 模块；`src/pages/RoutePlaceholder.vue` 只作为路由接线异常时的开发期兜底。旧 `/#/it-invoice-pdf-reorder` 已作为历史链接重定向到 Jason canonical 路由 `/#/jason/pdf-reorder`。旧 `/#/browser-plugins` 和 `/#/jessica-infornexus` 已重定向到 `/#/eric-infornexus`，不再作为当前源码页面扩展。

OC 主数据页面位于 `src/pages/database-all-styles/` 和 `src/pages/database-factory-oc/`，计算页面位于 `src/pages/sophia-oc-available/`；三者通过 `src/features/oc/` 共享类型、API client、数量格式化和工作台样式。All Styles 使用 Excel 式可编辑工作台，支持批量保存、撤销/重做、复制粘贴、多选筛选及 Factory Code 自动回填 Factory；FC Month 与 FC Qty (pcs) 均可留空。Factory OC 和 Release Order Quantity 的输入及数据库值均以件为单位；OC Available 页面转换为千件（`K pcs`）并最多显示三位小数。

Delay Report 位于 `src/pages/database-delay-report/`，使用独立的 `/api/delay-reports/*` 持久化台账。页面沿用 All Styles 的 Excel 式工作台，复用工作簿工具栏、表格、筛选和分页交互，固定展示 `Delay 汇总表` 的 24 个目标字段。导入抽屉复用 `src/shared/ui/FileUploadBox.vue`，点击选择和拖放使用同一文件校验；五步导入继续支持选择 Sheet、表头行、来源列映射、预览校验、追加/更新/跳过重复数据和保存映射方案。

Eric Infornexus 的 canonical 侧边栏入口是 `/#/eric-infornexus`，复用 `src/pages/infornexus-auto-add/`；Jane released Bulk 的 canonical 侧边栏入口是 `/#/jane-infornexus`，复用 `src/pages/shipping-automation-2/`。`/#/web-automation/scenarios/infornexus-auto-add` 和 `/#/web-automation/scenarios/shipping-automation-2` 只按现有通用场景兼容路径维护，不作为新功能扩展入口。

Jessica 自动化页面按业务拥有独立源码目录：`src/pages/po-auto-download/`、`src/pages/packing-list-auto-download/`、`src/pages/inspection-report-auto-download/`、`src/pages/packing-list-dispatch-automation/` 和 `src/pages/sample-automation/`。页面负责上传、参数、运行状态和结果展示；Infor Nexus 登录、页面请求、文件下载、断点续跑和落盘细节留在 Electron automation executor 模块内处理。模板文件不固定放入前端 public，统一通过后端系统配置下载接口或自动化模板管理能力取得。

浏览器开发模式默认使用 Hybrid：共享数据接口连接服务器后端，本机执行与处理接口连接本机 FastAPI `http://127.0.0.1:8000`。只有显式运行 `npm run dev:local` 时才是全本机后端联调；只有 `npm run dev:server` 或部署在 `/tos` 路径下时才是全量服务器后端。

## TOS Agent 服务器工作台

TOS Agent 的 canonical 入口是 `/#/agent`，页面、组件、模型、API client 和 SSE client 位于 `src/pages/tos-agent/`。旧 `/#/jessca/agent` 只兼容重定向到当前入口，不再维护独立的 Jessca Agent 页面或侧边栏模块。

页面统一通过服务器 `/api/agent/*` 提供持续会话、历史对话切换、会话区拖放 Excel/PDF、SSE 状态更新、冻结计划确认、任务取消和结果下载。本地 Vite、Electron 和服务器网页使用同一个服务器 backend target；对话、附件、会话历史和结果文件都会发送并保存到服务器。Agent 回答先转换为安全、简洁的业务展示，不直接渲染原始 Markdown、转义字符、内部工具名或后端异常。附件支持 `.xls`、`.xlsx`、`.xlsm` 和 `.pdf`，前端保持最多 20 个文件的交互门禁，后端继续执行文件大小、文件名和路径安全校验。

当前只有 Jessca 发票核对接入副作用执行能力。只读文件识别可以在分析阶段运行，实际执行必须先展示冻结计划，再通过后端一次性 confirmation challenge 由用户确认；前端不持久化 confirmation token，也不得绕过后端状态机直接调用业务处理模块。服务器 Agent 不可用或用户需要确定性人工流程时，继续使用 `/#/jessca`。

浏览器验证应使用私有或合成材料；真实模型地址、账号、凭据、业务附件路径和评估报告不得写入仓库。前端专项检查：

```powershell
npm run test -- src/pages/tos-agent src/shared/api/backendClient.test.ts src/domain/moduleCatalog.test.ts src/app/router.test.ts
```

## 迁移规则

不要用全新设计替换恢复基线。新增或调整页面时，按一个路由一个路由迁移，对照恢复 UI 保持原产品体验，并运行最接近的真实检查命令。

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

## 源码约定

- 后端请求通过 `src/shared/api/backendClient.ts` 或页面级 API 模块封装。
- 导航和模块元数据来自 `src/domain/moduleCatalog.ts`。
- 路由定义来自 `src/app/routeCatalog.ts` 和 `src/app/router.ts`。
- 文件上传、进度、结果展示和处理历史优先复用 `src/shared/ui` 与 `src/shared/process`。
- Excel 处理型页面优先复用 `src/shared/ui/excel-process`、`FilePrecheckPanel`、`ProcessHistoryPanel`、`ResultSummary` 和 `src/shared/styles/jane-page.scss`；已有侧边栏和路由表达子流程时，不在内容区重复实现大卡片式流程切换。
- 页面组件使用 Vue 3 Composition API 和 `<script setup>`。
- 组件样式默认 scoped；全局 CSS 仅用于 reset、design tokens 和项目级基础样式。

## 当前重建状态

当前侧边栏和模块顺序以 `src/domain/moduleCatalog.ts` 为准。canonical 页面入口包括：

- 基础、主数据与 Excel/PDF 处理：`/`、`/database/factories`、`/database/all-styles`、`/database/factory-oc`、`/jessca`、`/jessca/tc-inv-template`、`/jessca/packing-goods-description-check`、`/sophia-tina`、`/sophia/oc-available`、`/jane`、`/jane/finished-goods-merge`、`/jane-bom-summary`、`/jane-bom-compare`、`/jane-outbound-compare`、`/eric`、`/jason/pdf-reorder`、`/jason/result-set-excel`、`/draft-packing-compare`、`/tms-finance-internal-reconciliation`、`/tms-finance-work-sales`、`/iplex/dual-table-compare`、`/excel-template-mapper-test`。
- Jessica 浏览器自动化：`/web-automation/scenarios/shipping-automation`、`/web-automation/scenarios/xinlongtai-shipping-automation`、`/web-automation/scenarios/tc-inv-automation`、`/web-automation/scenarios/xo-tc-inv-automation`、`/web-automation/scenarios/po-auto-download`、`/web-automation/scenarios/packing-list-auto-download`、`/web-automation/scenarios/inspection-report-auto-download`、`/web-automation/scenarios/packing-list-dispatch-automation`、`/web-automation/scenarios/dispatch-automation`。
- 其他浏览器自动化和工具：`/web-automation`、`/jane-sap`、`/jane-infornexus`、`/eric-infornexus`、`/adidas-materials`、`/automation-templates`、`/settings`。

系统和辅助路由由 `src/app/router.ts` 维护，不一定出现在侧边栏模块清单中：

- `/download-center`
- `/release-updates`
- `/process-history/:personId`

当前模块目录不保留隐藏 placeholder 模块；`src/pages/RoutePlaceholder.vue` 只作为路由接线异常时的开发期兜底。旧 `/#/it-invoice-pdf-reorder` 已作为历史链接重定向到 Jason canonical 路由 `/#/jason/pdf-reorder`。旧 `/#/browser-plugins` 和 `/#/jessica-infornexus` 已重定向到 `/#/eric-infornexus`，不再作为当前源码页面扩展。

OC 工厂主数据页面位于 `src/pages/database-factories/`，All Styles 和 Factory OC 页面位于 `src/pages/database-all-styles/`、`src/pages/database-factory-oc/`，计算页面位于 `src/pages/sophia-oc-available/`；各页面通过 `src/features/oc/` 共享类型、API client、批量草稿工具、revision 判定、数量格式化和工作台样式。

- `/database/factories` 维护 Factory Code、当前 Factory 名称和 active 状态。All Styles 与 Factory OC 使用 active 工厂下拉，选择代码后自动带入名称；新增工厂、改名或停用均保留历史业务表中的名称快照。
- `/database/all-styles` 支持新增、复制、选中删除、Excel 矩阵粘贴、批量填充和数量增减，并通过单个事务保存 create/update/delete。`FC Month` 与 `FC Quantity (pcs)` 必须同时填写或同时为空；已有值筛选支持 Season、Pack、Factory、Month、Merch 多选，下拉搜索和自由搜索均支持大小写不敏感的部分匹配。历史记录可保留原停用工厂，但新增行或改成停用工厂仍禁止保存。
- `/database/factory-oc` 提供相同的批量草稿、复制粘贴、填充和增减能力，并可按多个工厂和起止月份生成缺失草稿。生成前会扫描完整数据集并列出已存在的 `Factory Code + Month` 冲突，不覆盖已有记录；保存前 `OC (pcs)` 必须填写且非负。All Styles 与 Factory OC 从完整导出/模板行粘贴时会忽略只读 Factory 名称列，同时继续兼容仅含可编辑列的紧凑粘贴。默认列表和导出按 Factory Code、Month 升序。
- All Styles 与 Factory OC 的批量草稿与服务端数据分离。保存使用 `updated_at` 乐观锁；409 时保留草稿并标记冲突。页面检测到 revision 变化时，干净页面自动加载，存在未保存草稿时只显示重载提示，不覆盖本地缓冲区。
- `/sophia/oc-available` 先按 Year/Season 取得数据库中的实际 Pack，`SS26`、`FW26`、`SS27` 等 Season 不会作为 Pack 动态列。页面显示完整表头、`Unit: K` 和实际 `code - name` Factories；Y/N 可按当前筛选范围、选中行或单格设置，`null` 操作恢复计算默认值。
- OC Available 默认按 Factory Code ASC、Month ASC；表头自定义排序和导出共享同一查询。页面仅在激活且浏览器可见时每 10 秒检查 revision，版本变化后原子刷新筛选和矩阵；版本检查或刷新失败时保持只读并重试，避免旧矩阵覆盖新数据。
- All Styles FC Quantity、Factory OC 和 Release Order Quantity 的输入、数据库值及计算单位均为 pcs；OC Available 页面和导出转换为千件，标识为 `Unit: K`，最多显示三位小数。

Eric Infornexus 的 canonical 侧边栏入口是 `/#/eric-infornexus`，复用 `src/pages/infornexus-auto-add/`；Jane released Bulk 的 canonical 侧边栏入口是 `/#/jane-infornexus`，复用 `src/pages/shipping-automation-2/`。`/#/web-automation/scenarios/infornexus-auto-add` 和 `/#/web-automation/scenarios/shipping-automation-2` 只按现有通用场景兼容路径维护，不作为新功能扩展入口。

Jessica 自动化页面按业务拥有独立源码目录：`src/pages/po-auto-download/`、`src/pages/packing-list-auto-download/`、`src/pages/inspection-report-auto-download/`、`src/pages/packing-list-dispatch-automation/` 和 `src/pages/sample-automation/`。页面负责上传、参数、运行状态和结果展示；Infor Nexus 登录、页面请求、文件下载、断点续跑和落盘细节留在 Electron automation executor 模块内处理。模板文件不固定放入前端 public，统一通过后端系统配置下载接口或自动化模板管理能力取得。

浏览器开发模式默认使用 Hybrid：共享数据接口连接服务器后端，本机执行与处理接口连接本机 FastAPI `http://127.0.0.1:8000`。只有显式运行 `npm run dev:local` 时才是全本机后端联调；只有 `npm run dev:server` 或部署在 `/tos` 路径下时才是全量服务器后端。

## 迁移规则

不要用全新设计替换恢复基线。新增或调整页面时，按一个路由一个路由迁移，对照恢复 UI 保持原产品体验，并运行最接近的真实检查命令。

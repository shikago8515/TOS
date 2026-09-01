# TOS 全项目功能设计说明

> 审计基准：2026-08-06 当前工作区维护源码，应用版本 `1.0.0-beta.3.106`。
> 文档结构：先总述全项目，再分述 Excel/PDF、浏览器自动化、平台与数据设计，最后给出总脑图。  
> 真实性原则：当前源码优先于旧说明、立项书、历史报告和目录名称；文中分别标注“生产/验证”“已实现/部分实现/未接入”“自动/人工确认”，不把这些概念混为同一状态。

## 0. 审计范围与阅读口径

### 0.1 已纳入范围

- `tms-frontend/`：Vue 3 + TypeScript + Vite + Element Plus 管理端、34 个目录模块、实用页、路由与共享组件。
- `tms-backend/`：FastAPI API、15 类 Excel/PDF 数据处理、OCR、MySQL、MinIO、历史记录、模板、发布与任务队列。
- `tms-electron-app/`：Electron 主进程、preload、安装/更新、诊断、自动化 Launcher、Playwright 执行器、adidas 采集器。
- `deploy/`、`scripts/`、根目录工程入口：开发检查、构建、服务器部署、安装器与发布链路。
- 当前维护文档、立项书附录、`bTP.pptx`、`页面情况.md`、根目录自动化模板及 Excel 测试样本。

### 0.2 排除范围

- `node_modules/`、虚拟环境、`dist*`、`release*`、缓存、运行日志、上传/下载产物。
- `backups/`、`archive/`、`recovered-frontend/` 等历史备份或恢复源码。
- 服务器外置且仓库未包含的 Nginx、Authelia、正式服务器 Compose 细节。

### 0.3 状态图例

| 标记 | 含义 |
|---|---|
| 生产 | `moduleCatalog` 标记 `production`；表示正式入口，不保证每个子步骤都全自动 |
| 验证 | `moduleCatalog` 标记 `validation`；已有真实页面/代码，但仍处于测试或验收阶段 |
| 已实现 | 当前维护源码中存在可达页面/API/执行链 |
| 部分实现 | 只完成子链路、需要人工最终确认，或与立项要求存在差距 |
| 仅声明/未接入 | 只有卡片、旧代码或实验骨架，没有当前可执行入口 |
| 缺口 | 立项有需求，但当前维护源码没有独立实现 |

---

# 第一部分　总：全项目功能设计

## 1. 项目总体定位

TOS 已从单页 Excel 工具发展为一个“桌面端业务处理与浏览器自动化平台”。它同时承担五类职责：

1. Excel/PDF 文件上传、解析、核对、汇总与模板化输出。
2. Infor Nexus、SAP BTP、adidas ACP 等外部系统的本机可见浏览器自动化。
3. 自动化账号、模板、运行记录、批次检查点和结果文件管理。
4. Electron 桌面运行、后端拉起、诊断、安装包、模块热更新与版本发布。
5. MySQL 业务索引、MinIO 文件归档和可选 Memory/Redis/RabbitMQ 任务队列基础设施。

当前前端目录登记 34 个模块，其中 22 个为生产、12 个为验证，所有目录项都绑定真实 Vue 页面；另外还有下载中心、发布记录、人员处理历史、动态自动化场景和兼容重定向等非目录页。

## 2. 总体架构与执行链

| 层级 | 主要技术 | 设计职责 |
|---|---|---|
| 管理端 | Vue 3、TypeScript、Vite、Element Plus、Hash Router | 文件选择、参数配置、执行控制、进度、结果、历史、模板与设置 |
| 业务后端 | FastAPI、Pydantic、openpyxl/xlrd、pdfplumber/pypdf、RapidOCR | Excel/PDF/OCR 处理、业务 API、文件归档、批次与配置 |
| 桌面壳 | Electron | 托管前端、拉起后端、单实例、版本更新、诊断、目录选择、自动化 IPC |
| 本机 Launcher | Node HTTP 服务 | 自动化应用注册、下载/同步、启停、取消、代理、热更新缓存 |
| 自动化执行器 | Playwright/Chromium/Edge、HTTP request-first | 本机解析 Excel，操作可见浏览器或复用登录会话发 HTTP 请求 |
| 数据与文件 | MySQL、MinIO、本地回退 | 人员/模块/记录/批次/模板/账号索引及源文件、结果、截图、PDF 保存 |
| 发布与部署 | Electron Builder、Docker、脚本化发布 | 桌面轻量/完整安装器、Helper、服务器包、下载清单和版本校验 |

### 2.1 典型浏览器自动化数据流

1. 用户在 Vue 页面选账号、上传 Excel、选择目录并点击开始。
2. 前端将工作簿字节和参数提交到本机 `127.0.0.1:3210` Launcher 代理。
3. Launcher 拉起对应执行器；执行器在本机解析工作簿，而不是把绝对路径交给远程系统。
4. 执行器打开可见 Edge/Chromium，登录外部网站，按页面状态执行点击、输入、选择和下载。
5. 运行结果返回前端，同时按模块写入运行记录、失败明细、截图、Excel/PDF 等产物。
6. 已接入存储的模块把索引写 MySQL、文件写 MinIO；断点模块同时写 batch、attempt 和 checkpoint。

### 2.2 端口与运行方式

| 服务 | 端口/范围 | 说明 |
|---|---:|---|
| Vite 开发前端 | 5174 | local、hybrid、server 三种开发模式共用，不能同时启动 |
| Electron 本机后端 | 8000–8005 | Electron 从范围内选可用端口；手工 `uvicorn` 常用 8000 |
| 直接运行后端脚本 | 18740 | `main.py`/`backend_launcher.py` 源码默认值，与部分旧文档的 8000 不同 |
| Automation Launcher | 3210 | 统一启停和反向代理入口 |
| Microsoft/SAP 执行器 | 3002 | SAP BTP、Ticket 相关 |
| Shipping 执行器 | 3003 | Infor Nexus Shipping、Bulk、TC INV、下载等 |
| Dispatch 执行器 | 3003 | 与 Shipping 相同，直接并行启动会端口冲突 |
| Playwright Console | 3100 | 实验自动化控制台 |
| n8n | 5678 | 可选编排入口；当前正式主链以本机直连为主 |
| 服务器前端/后端 | 18080 / 18000 | 服务器部署手册中的正式代理端口 |

### 2.3 Hybrid 数据分流

- Excel/PDF 计算与浏览器执行始终在本机后端/执行器完成。
- 共享读取能力可走服务器，如发布记录、模板、历史和下载中心；实际是否默认远程受当前环境变量控制。
- 本地处理完成后可调用服务器 `/api/process-history/result-files` 归档，由服务器写 MySQL/MinIO。
- 归档失败只形成警告，不应把已经完成的本地业务结果判为失败。
- Hybrid 不允许本地后端直接持有服务器 MySQL/MinIO 密钥。

关键源码：`tms-frontend/src/domain/moduleCatalog.ts`、`tms-backend/main.py:109-157`、`tms-electron-app/main-simple.js:1806-1823`、`tms-electron-app/automation-launcher/server.js`、`docs/development-hybrid-backend.md`。

## 3. 全部前端功能模块总表

| 分组 | 模块/路径 | 阶段 | 功能设计 |
|---|---|---|---|
| 首页 | 运营看板 `/` | 生产 | 今日执行量、成功/失败、处理人数、快捷入口；远程数据失败时本地缓存兜底 |
| Jessica | Invoice 核对 `/jessca` | 生产 | 多张 FTY 发票与参考价表核对，可叠加 TC INV PDF，输出差异、汇总和金额大写核对 |
| Jessica | TC INV 生成 TMS Invoice `/jessca/tc-inv-template` | 生产 | 一次选择最多 20 个 TC INV PDF，按顺序逐份填入固定 TMS Invoice Excel 模板 |
| Jessica | Packing List GD 检测 `/jessca/packing-goods-description-check` | 生产 | 批量识别 Packing List 的 Goods Description 是否缺失 |
| Sophia | 报表合并 `/sophia-tina` | 生产 | 汇总 TMS、价格、工厂、Allocation、Shipment，多 Sheet 输出透视表、图表、切片器 |
| Jane | 成品表 `/jane` | 生产 | Copy of TMS + country 映射，按 Working/Article/尺码/国家生成成品表和 Summary |
| Jane | 成品表合并 `/jane/finished-goods-merge` | 生产 | 合并原成品表和新下单部分表，并更新 Summary |
| Jane | BOM 汇总 `/jane-bom-summary` | 生产 | 多份 BOM + Pack 映射，提取 MAIN COMPONENT |
| Jane | PRODUCTION 核对 `/jane-bom-compare` | 生产 | PRODUCTION 与 BOM 汇总核对材料多缺、一致性、供应商和料率 |
| Jane | OUTBOUND 核对 `/jane-outbound-compare` | 生产 | OUTBOUND 与 Copy of TMS 核对 PODD、数量、单位和 Working Number |
| Eric | 数据处理 `/eric` | 验证 | 拆分 Pack 格式工作簿，展开 Size，生成 Final_Data；后端另有 Reconcile 能力 |
| Jason | 发票 PDF 重排 `/jason/pdf-reorder` | 生产 | 预览/提取 Invoice 与 PO 编号，按发票 PO 顺序重排 PDF 并生成汇总页 |
| Jason | Result Set Excel `/jason/result-set-excel` | 验证 | 按 Bulk/Sample 规则筛选 adidas Result Set，统一输出 PODD 并生成 Purchase/Sales 汇总 |
| Jessica | 产地证核对 `/draft-packing-compare` | 验证 | 文本/OCR 解析产地证和 Packing List，按 Invoice 分 Sheet 上下对照 |
| Jessica 自动化 | VENT `/web-automation/scenarios/shipping-automation` | 生产 | Shipment Scan 指派 Equipment ID，再按 Equipment 建 Shipment/Preview/PDF |
| Jessica 自动化 | YUEN TAI+XO `/web-automation/scenarios/xinlongtai-shipping-automation` | 生产 | Shipment Scan Remove/Change Equipment ID、Create Shipment、产地声明与 PDF |
| Jessica 自动化 | VENT+YUEN TAI TC INV `/web-automation/scenarios/tc-inv-automation` | 生产 | Infor Nexus Invoice 日期、ZADD/ZDOC/ZEQS 费用、Preview、Validate、PDF |
| Jessica 自动化 | XO TC INV `/web-automation/scenarios/xo-tc-inv-automation` | 生产 | XO SOR 解析、ZEQS/无费用分支、Preview、Validate、PDF 和 Approve 状态结果表 |
| Jessica 自动化 | Invoice 下载 `/web-automation/scenarios/po-auto-download` | 生产 | Excel 驱动、HTTP request-first 批量下载 Invoice PDF |
| Jessica 自动化 | Packing List 下载 `/web-automation/scenarios/packing-list-auto-download` | 验证 | PO/NO 分组下载箱单，含 Approve、PDF、多候选 PO、LangGraph/断点恢复 |
| Jessica 自动化 | 验货报告下载 `/web-automation/scenarios/inspection-report-auto-download` | 验证 | 按 PO、Excel 或报告日期批量下载验货报告 PDF，支持断点续跑与文件归档 |
| Jessica 自动化 | Packing List Dispatch `/web-automation/scenarios/packing-list-dispatch-automation` | 验证 | 独立 Dispatch 自动化入口，当前复用 Packing List 下载基线并承接后续 Dispatch 逻辑 |
| Jessica 自动化 | 样品自动化 `/web-automation/scenarios/dispatch-automation` | 验证 | 独立执行 Infor Nexus 样品自动化，当前业务链路沿用 Dispatch 执行器 |
| Lucia | 内销对账 `/tms-finance-internal-reconciliation` | 验证 | Sample/Bulk 来源向内销对账大表追加缺失或相似记录 |
| Lucia | Turnover `/tms-finance-work-sales` | 验证 | 用 BULK Sales/iPLEX 数据重建旧 Turnover Details 或新 Sales/Purchase 双 Sheet |
| Eric | iPlex 双表核对 `/iplex/dual-table-compare` | 验证 | 指定 key 与比较列，生成 Lookup、VLOOKUP 差值和异常表 |
| Eric 自动化 | InforNexus `/eric-infornexus` | 生产 | 固定读取 Excel B 列 10 位 ID，搜索、勾选、Add，并支持继续上传 |
| 通用工具 | 网页自动化 `/web-automation` | 验证 | 场景卡片、在线/即将上线/离线状态、执行器启停与统一跳转 |
| 通用工具 | 通用 Excel 映射 `/excel-template-mapper-test` | 验证 | 检查工作表/表头，手工映射源字段到模板字段并复制模板样式 |
| Jane 自动化 | SAP `/jane-sap` | 生产 | 聚合导航壳：复用 Microsoft/SAP PO Decision 与 Ticket Owner 场景，无独立执行链 |
| Jane 自动化 | InforNexus `/jane-infornexus` | 生产 | 聚合导航壳：复用 Released/Unreleased Bulk 场景，无独立执行链 |
| 通用工具 | adidas Materials `/adidas-materials` | 生产 | 拉起外部 Edge/Chrome，采集 ACP Materials 接口，分批保存 JSON/CSV/XLSX |
| 运维 | 下载中心 `/download-center` | 生产 | “全部执行记录”统一展示 Excel 与自动化任务状态；“可下载文件”统一展示已归档的 Excel、PDF、截图等产物 |
| 运维 | 自动化模板 `/automation-templates` | 生产 | 按模块/template_key 上传、改名、启停、下载和逻辑删除模板 |
| 运维 | 系统设置 `/settings` | 生产 | 版本、运行环境、语言、后端状态、桌面/Helper/模块安装器下载与更新 |

### 3.1 目录外实际页面与兼容入口

- `/release-updates`：版本更新记录时间线、发布公告。
- `/process-history/:personId`：按人员、模块、日期、状态筛选普通 Excel/PDF 处理历史并下载结果。
- `/web-automation/scenarios/shipping-automation-2`：Released/Unreleased Bulk 兼容显式入口。
- `/web-automation/scenarios/infornexus-auto-add`：Auto Add 兼容显式入口。
- `/web-automation/scenarios/:scenarioId`：通用动态自动化页；承载目录外场景。
- `/it-invoice-pdf-reorder` → `/jason/pdf-reorder`。
- `/jessica-infornexus`、`/browser-plugins` → `/eric-infornexus`。

现状边界：部分自动化场景同时存在目录生成路由和兼容显式路由，存在重复注册风险；当前也没有全局 404 路由。侧栏隐藏设置、执行记录和模板中心，改由右上角菜单进入。

关键源码：`tms-frontend/src/domain/moduleCatalog.ts`、`tms-frontend/src/app/router.ts`、`tms-frontend/src/layout/useAppShellModel.ts`。

## 4. 立项书 21 项与当前实现映射

| # | 立项功能 | 当前对应 | 结论 |
|---:|---|---|---|
| 1 | SLT/VENT/XO Scan、出货明细、交期费用 | VENT、YUEN TAI+XO Shipping | 已实现；当前两种 Shipment Scan 动作不同 |
| 2 | TC INV 交期与费用录入 | TC INV、XO TC INV | 已实现 |
| 3 | 两份 PDF 逐行核对并标差异 | 产地证与 Packing List 核对 | 部分/验证；采用解析/OCR 后输出 Excel |
| 4 | Invoice 对比 | Invoice 核对 | 已实现 |
| 5 | Invoice 下载 | Invoice 自动下载 | 已实现，HTTP 请求优先 |
| 6 | Excel 汇总、报表、透视、图表、切片器 | Sophia/Tina | 已实现 |
| 7 | 面辅料信息自动下载 | adidas Materials 最接近 | 部分/推断映射，业务命名和责任人不同 |
| 8 | aTP PDF 测试报告上传及网页录入 | 无独立模块 | 缺口 |
| 9 | bTP Ticket 统计、Excel Accept/Reject | Jane SAP、Ticket Owner、SAP PO Decision | 主链已实现；Ticket 默认快速路径与 PPT 逐票操作有差距 |
| 10 | SMTT 搜 BOM、下载、汇总、PRODUCTION/OUTBOUND 核对 | BOM 汇总、PRODUCTION、OUTBOUND | 部分；Excel 后半段完成，网页自动搜/下载 BOM 未见独立链 |
| 11 | adidas Size Breakdown | Jane 成品表 | 已实现/语义对应 |
| 12 | TP PDF 转 BOM | 无独立模块 | 缺口 |
| 13 | 上传 BOM 并网页搜索录入 | 无独立模块 | 缺口 |
| 14 | iPlex PO 下载、Add to Batch Print | Eric InforNexus Auto Add | 已实现/语义近似 |
| 15 | Size Breakdown 生成核对表 | Eric 数据处理/Reconcile | 已实现但目录处于验证；Reconcile 未在正式页暴露 |
| 16 | SHAS/VAS Price、Total Adjustment 核对 | Jason PDF 提取 + iPlex 双表 | 部分；能力分散，未形成明确一键端到端链 |
| 17 | 提取 PO Tax，按 Working 分文件 | 无独立模块 | 缺口 |
| 18 | PO 下载及按 Invoice 排序 | Jason PDF 重排 + Invoice 下载 | 部分；两段未形成明确端到端链 |
| 19 | 交期批量修改 | 无独立模块 | 缺口 |
| 20 | 内账单对比表 | 内销对账 | 已实现/验证 |
| 21 | Turnover 表生成 | Turnover 数据写入 | 已实现/验证 |

工程规范也把 `atp-report-upload`、`bom-upload`、`delivery-date-update` 明确列作未来目录，因此不能把立项条目 8、13、19 记为已交付。

## 5. 后端 API 总设计

FastAPI 在 `tms-backend/main.py:109-132` 统一挂载路由；`/` 与 `/health` 返回运行状态和版本。

| API 组 | 功能族 |
|---|---|
| `/api/automation/credentials/*` | 自动化账号列表、读取、加密保存、删除、解析明文给本机执行器 |
| `/api/automation/templates/*` | 模板列表、上传、修改、停用、下载 |
| `/api/automation/runs`、`/api/automation/runs/{id}` | 创建和完成自动化运行记录；不再承担历史列表、详情和删除 |
| `/api/download-center/*` | 统一查询 Excel/自动化执行记录、详情、筛选项、汇总指标和可下载文件 |
| `/api/automation/packing-list-auto-download/batches/*` | batch、latest/detail、source、attempt、checkpoint、interrupt |
| `/api/automation/ticket-owner-statistics/batches/*` | attempt、checkpoint、interrupt、delete；当前缺正式 batch create |
| `/api/draft-packing-compare/*` | 产地证/Packing 处理与下载 |
| `/api/eric/*` | 主处理、Reconcile、下载 |
| `/api/excel-template-mapper/*` | inspect、process、download |
| `/api/iplex/dual-table-compare/*` | inspect、process、download |
| `/api/jason/pdf-reorder/*` | health、Invoice/PO preview、号码提取、process、download；另保留兼容和旧路径 |
| `/api/jason-result-set-excel/*` | Result Set 处理与下载 |
| `/api/jane/*` | test、成品表处理与下载 |
| `/api/jane-bom-summary/*` | BOM 汇总与下载 |
| `/api/jane-bom-compare/*` | PRODUCTION 核对与下载 |
| `/api/jane-outbound-compare/*` | OUTBOUND 核对与下载 |
| `/api/jessca/*` | Invoice 核对、TC INV 模板生成、下载 |
| Jessca Packing GD API | Goods Description 批量检测与下载 |
| `/api/sophia-tina/*` | 多源报表处理与下载 |
| Finance Internal API | 内销对账处理与下载 |
| Finance Work Sales API | Turnover 处理与下载 |
| `/api/process-history/*` | 记录读写、服务器结果归档、文件下载 |
| `/api/release-updates` 与公告 | 发布记录读写、最新公告 |
| `/api/system-config/*` | 配置摘要、安装器版本、自动化模块/Helper/桌面安装包/PO 模板下载 |
| `/api/task-queue/*` | submit、claim、get、complete、fail、stats、health |

任务队列提供 Memory、Redis、RabbitMQ 适配器，但当前业务流程尚未形成真实 worker 消费链，属于基础设施而非已投入生产的异步任务系统。

## 6. 数据库与文件存储设计

当前 DDL 以 `tms-backend/utils/mysql_store.py:1924-2110` 为准，共 10 张表；旧数据库说明的 7 表口径已经过期。

| 表 | 主要作用 | 关键设计 |
|---|---|---|
| `tos_people` | 人员目录 | 中英文名、排序、启停 |
| `tos_modules` | 模块主数据 | 人员、模块类型、页面路径、排序 |
| `tos_activity_records` | 普通处理/自动化运行主记录 | 状态、消息、技术消息、JSON、耗时、起止时间、来源系统 |
| `tos_activity_files` | 活动文件索引 | 角色、bucket、object key、文件名、类型、大小、SHA-256 |
| `tos_automation_batches` | 可恢复自动化批次 | 源文件摘要、计数、checkpoint JSON、对象前缀 |
| `tos_automation_batch_attempts` | 每次执行/重试 | mode、状态、结果、起止时间 |
| `tos_module_templates` | 模板中心 | `module_id + template_key` 唯一、MinIO 元数据、逻辑启停 |
| `tos_login_accounts` | 自动化账号 | `module_id + account_key` 唯一，密码保存 Fernet 密文 |
| `tos_release_records` | 页面级发布记录 | 版本、日期、变更类型、页面、标题与说明 |
| `release_announcements` | 发布公告 | 弹窗开关、等级、标题、分组 JSON |

### 6.1 存储策略

- MySQL 负责结构化索引；DDL 运行时懒创建，无 Alembic/ORM 迁移，也没有数据库外键。
- MinIO 优先保存源文件、结果、模板、截图和 PDF；不可用时部分模块回退本地文件。
- 普通 Excel 输入备份对象：`upload-backups/{moduleId}/{yyyy}/{mm}/{dd}/{requestId}/{fileRole}/{timestamp}-{filename}`。
- 普通处理结果对象：`process-results/{moduleId}/{yyyy}/{mm}/{dd}/{requestId}/result_file/{timestamp}-{filename}`。
- 浏览器自动化使用 Automation Runs/Files/Batches；普通 Excel/PDF 使用 Process History。两者相邻但尚未统一。
- 前端目录有 32 项，而数据库默认 seed 约 27 项，模块主数据存在双源和历史 ID 不一致。

## 7. Electron、Launcher 与发布设计

### 7.1 Electron 桌面端

- 主窗体约 1400×900，关闭 Node 集成、开启 Context Isolation。
- 开发加载 Vite 5174，打包加载 `tms-frontend/dist`。
- 启动时处理单实例、协议、本机后端、自动更新和窗口生命周期。
- Preload 仅暴露受控 IPC：后端状态、版本/更新、安装、外链、诊断、自动化应用、目录选择和 adidas collector。
- 可导出诊断记录；支持桌面轻量/完整安装器及自动化 Helper 下载。

### 7.2 Automation Launcher

- `127.0.0.1:3210` 提供 health、更新状态、模块同步、apps、app start/stop/proxy、run cancel、adidas start。
- 自动化模块可从服务器 manifest 下载到本机缓存，校验版本/SHA-256，并在需要时标记重启。
- 注册应用：Microsoft/SAP、Playwright Console、Shipping、Dispatch。
- Shipping 与 Dispatch 都声明 3003，必须由 Launcher 串行管理或调整端口。

### 7.3 发布

- Electron 打包包括前端 dist、后端运行时/源码、自动化应用、Launcher、浏览器插件和配置。
- 服务器发布脚本负责前端构建、后端同步、Docker 服务刷新、健康检查和安装包清单。
- 当前代码版本为 `.49`，部分发布清单仍停在 `.46`，所以“工作区版本”不能直接等同“服务器已发布版本”。

---

# 第二部分　分：Excel 与 PDF 数据处理设计

## 8. Excel/PDF 公共处理框架

### 8.1 统一页面交互

多数数据处理页遵循同一操作结构：

1. 页面展示模块说明、输入要求、统计卡和处理记录。
2. 用户向一个或多个文件组拖拽/选择 `.xls`、`.xlsx`、`.xlsm` 或 PDF。
3. 前端检查必传组、文件数量、扩展名和可选业务参数。
4. 以 multipart/form-data 调用本机 FastAPI。
5. 后端为本次请求建立 request ID，备份输入文件，解析并执行业务规则。
6. 页面展示成功数、异常数、警告和结果下载按钮。
7. 当前文件可从模块旧下载接口取得；归档成功后也可在人员处理历史中重新下载。
8. 本地列表通常保留最近 20 条；服务器历史支持分页、人员、模块、日期、状态和“是否有文件”筛选。

共享实现：`tms-frontend/src/shared/ui/excel-process/`、`tms-frontend/src/shared/files/fileGroups.ts:31-83`、`tms-frontend/src/shared/process/processHistory.ts`。

### 8.2 输入备份和结果归档

- 输入文件先写 MinIO，再在 MySQL 写 `source_file` 等角色索引。
- 结果优先归档 MinIO，并写 `result_file` 索引；下载时先查归档，找不到再回退当前输出目录。
- 可配置服务器归档 API，使本机 Hybrid 处理结果由服务器落库。
- 归档故障不会推翻已经成功的业务计算，只返回 archive warning。
- 该体系与浏览器自动化的 Runs/Files/Batches 分开。

### 8.3 Excel 表头定位与诊断

- 固定业务模板的后端解析优先使用统一表头检测能力，支持跨候选 Sheet 扫描，并规范化首尾空白、换行、NBSP、多空格和大小写。
- 表头或 Sheet 定位失败时，错误诊断应包含文件名、候选 Sheet 信息和缺失字段；用户显式选择 Sheet/表头/字段映射的通用工具只增强诊断，不自动改选其他 Sheet。

关键源码：`tms-backend/utils/excel_upload_backup.py`、`tms-backend/utils/excel_result_history.py:83-375`、`tms-backend/utils/excel_header_detection.py`、`tms-backend/api/process_history_api.py`。

### 8.4 模板来源

项目同时存在三类模板源：

1. 后端内置模板：如 `jessca_tms_invoice_template.xlsx`、`jason_result_set_excel_template.xlsx`、`sophia_tina_pivot_template.xlsx`。
2. 根目录/项目样本模板：供自动化和人工测试使用。
3. MinIO 模板中心：按 `module_id + template_key` 管理当前启用模板。

模板中心支持 `.xls/.xlsx/.xlsm` 上传、重命名、所属模块/类型修改、启停、下载和逻辑删除；文件保存 SHA-256、大小和内容类型。运维上需要明确每个模块的权威模板来源，避免三套模板漂移。

## 9. Excel/PDF 模块总表

| 模块 | 阶段 | 主要输入 | 主要输出 |
|---|---|---|---|
| Invoice 核对 | 生产 | 多张 FTY 发票、参考价表、可选 TC INV PDF | 核对结果、汇总、大写金额、TC INV 核对 |
| TC INV 生成 TMS Invoice | 生产 | 最多 20 个 TC INV PDF（逐份独立处理） | 每份 PDF 对应一份固定格式的 TMS Invoice |
| Packing Goods Description | 生产 | 多个 Packing List PDF | 缺失清单、全部 PO 明细 |
| Sophia/Tina | 生产 | TMS、TMS Price、Factory Price、可选 Allocation/Shipment | 综合 Result、诊断、透视表、图表、切片器 |
| Jane 成品表 | 生产 | Copy of TMS、country.xlsx、可选 Working 过滤 | 各 Working 成品表、Summary |
| Jane BOM 汇总 | 生产 | 多份 BOM、Pack 表 | MAIN COMPONENT 汇总 |
| Jane PRODUCTION | 生产 | PRODUCTION、BOM 汇总 | 原表增列、补删料、料率诊断 |
| Jane OUTBOUND | 生产 | OUTBOUND、Copy of TMS | 原表增列并标红差异 |
| Eric | 验证 | Pack 格式 Excel；Reconcile 另需 YTIC | Final_Data 或多 Sheet 对账结果 |
| Jason Result Set | 验证 | adidas Result Set、日期/订单类型 | 日期列为 PODD 的固定目标表与摘要 |
| 产地证核对 | 验证 | 产地证 PDF、Packing List PDF | 按 Invoice 分 Sheet 的上下对照 |
| 内销对账 | 验证 | Sample/Bulk、目标对账单 | 追加后的对账工作簿 |
| Turnover | 验证 | iPLEX/BULK Sales、Turnover | 重建的旧 Turnover Details 或新 Sales/Purchase 双 Sheet |
| iPlex 双表 | 验证 | Lookup/汇总表、目标表、列配置 | 异常、目标副本、隐藏 Lookup |
| 通用映射 | 验证 | 任意源表、标准模板、字段映射 | 保留模板样式的新工作簿 |

## 10. Jessica 数据处理

### 10.1 Invoice 核对（生产）

**输入**

- 多份 FTY 发票 `.xls/.xlsx/.xlsm`。
- 1 份参考价表。
- 可选多份 TC INV PDF；后端仍兼容旧字段名。

**解析与核对规则**

1. 发票不是普通首行表头，解析器按排版和位置提取 Invoice Number、Date、PO、Article、Style、Quantity、Price、Line Amount 和 Goods Description。
2. 从底部读取 Total、Freight、Documentation Charge、Discount、Final Total，并把英文金额大写转换为数值。
3. 参考表识别 Article、Style、Price 的中英文/大小写别名，价格统一按“分”比较。
4. 诊断优先级：Article+Style+Price 全匹配 → Article+Style 价格不同 → Article+Price 推断 Style 错 → Style+Price 推断 Article 错 → 多候选 → 未找到 → 参考表独有。
5. 若 FTY 与 TC INV 已完全一致，系统倾向把剩余差异判为“参考表需维护”。
6. TC INV 明细按 PO + Article + Working/Style 关联，核对 Quantity、Goods Description 和双边缺失。
7. 整单同时核对总数量、总额、Freight/Additional、Documentation、Discount、VAT、Invoice Total、Carton 和重量等。

**输出**

- 文件：`{参考表名}_批量核对结果_{timestamp}.xlsx`。
- Sheet：`核对结果`、`汇总表`、`大写金额核对`；上传 TC INV 时增加 `TC INV核对`。
- 绿色表示一致，红色表示异常，黄色表示缺失/需关注。

关键源码：`tms-backend/modules/jessca_module.py:282-1340,2304-2449,3986-4241`。

### 10.2 TC INV 生成 TMS Invoice（生产）

**输入与提取**

- 前端单次最多选择 20 个 TC INV PDF，并按选择顺序逐份调用现有单文件端点 `/api/jessca/tc-inv-template/process`。
- 每份 PDF 独立生成产物并写入一条处理历史；单份失败不阻断后续文件，失败项可单独重试。
- 提取 Invoice Number/Date、Ex-Factory Date、PO、Working、Article、Goods Description、Quantity、Price、金额、Carton、SHAS、VAT、Final Total。
- 明细条数大于识别出的金额行时给出警告。

**模板写入**

1. 复制 `tms-backend/templates/jessca_tms_invoice_template.xlsx`，使用 `TMS INV` Sheet。
2. A17 写发票号，C17 写 Invoice Date，J17 写 Delivery/Ex-Factory Date。
3. 从第 26 行开始写明细：B=`Working/PO`、D=简化 Goods Description、F=Quantity、I=Price、J=`=I*F`。
4. 超出模板明细容量时复制最后一条明细行的样式与合并关系。
5. 写总数量、Carton、SHAS、VAT、Final Total，并把总额转为英文 RMB 大写金额。

**输出**：每份 PDF 对应一个 `TMS_INV_{安全化 invoiceNumber}_{yyyyMMdd_HHmmss_ffffff}_{requestId}.xlsx`；时间戳使用 UTC。

关键源码：`tms-backend/modules/jessca_tc_inv_template_module.py:52-247,310-483`。

### 10.3 Packing List Goods Description 检测（生产）

**输入**：多份 Packing List PDF。

**规则**

1. 复用产地证模块的 Packing List 解析器。
2. 逐 PO 提取 Invoice、页码、PO、Working、Article、Market PO、Quantity、Cartons、HTS、Goods Description。
3. Goods Description 非空为“正常”，为空为“缺失”，无法解析或无 PO Details 为“未识别”。

**输出**

- `packing_goods_description_check_{uuid}.xlsx`。
- `缺失货描PO`、`全部PO明细` 两个 Sheet。
- 绿色正常、红色缺失、黄色未识别。

关键源码：`tms-backend/modules/jessca_packing_goods_description_module.py:43-299`。

### 10.4 产地证与 Packing List 核对（验证）

**输入**：多份产地证 PDF + 多份 Packing List PDF。

**解析与匹配**

1. 产地证优先提取文本，内容不足时用 RapidOCR；识别 PO、Working/Style、Article、Customer、Quantity、Cartons、Cartons In Words、Description、HS Code。
2. Packing 用 pdfplumber 读取文本/表格，识别 Invoice、PO Summary、明细、Quantity、Cartons、Goods Description、HTS。
3. 主键为 `PO + Working/Style + Article`；产地证缺 Working 且 `PO + Article` 在 Packing 唯一时允许回退。
4. 核对 Working、Article、Customer/Market PO、Quantity、Cartons、Description、HS/HTS。
5. 状态为“一致”“需核对”（值不同）或“需反馈”（字段缺失/定位困难）。

**输出**

- `draft_packing_compare_{uuid}.xlsx`。
- 按 Packing Invoice Number 建 Sheet；每组固定两行“产地证/Packing List”，中间空行。
- `Issues` 汇总全部异常。

关键源码：`tms-backend/modules/draft_packing_compare_module.py:99-191,260-521,851-1103`。

## 11. Sophia/Tina 报表合并（生产）

**输入**

- 必传：多份 TMS、多份 TMS Price、多份 Factory Price。
- 可选：Allocation Factory、Shipment Method；后端兼容旧 article/pack 字段。

**主要语义字段**

- TMS：Factory、Working、Article、Description、CRD、PODD、GPS Customer、Country、Ordered Quantity、可选 PO/Shipment Method。
- TMS Price：Working、Article、Season、Marketing Forecast、Milestone、Intl FOB、可选 Factory Group Code。
- Factory Price：Season、Working、Article、Factory、Factory Price、可选 Pack/TMS Price。

**核心规则**

1. TMS 按 PO、Factory、Working、Article、交期、客户等维度分组，Quantity 求和。
2. Allocation 按 PO 关联；一个 PO 多个 Allocation 记录歧义。
3. Shipment 来源可替换 Shipment Method、PODD 和 Quantity。
4. 同一 PO 对应多个 TMS 组合时保留原数据并写 Diagnostics。
5. TMS Price 候选优先级：`Final > P2 > P1 > PREC`。
6. Factory Price 先按 Season+Working+Factory 精确匹配，再按来源工厂或 Working+Factory 回退。
7. Pack 先精确匹配，再按 Working 唯一值回退。
8. 计算 `Factory Amount = Factory Price × Quantity`、`TMS Amount = TMS Price × Quantity`。

**输出设计**

- 使用 `sophia_tina_pivot_template.xlsx`，替换原生 OOXML 数据区并刷新 Pivot/Chart，而非简单新建表。
- 主要 Sheet：Monthly/Seasonal Summary、Country Analysis、Y2Y、Factory Order、Ship Method、Development、Result、Rules、Diagnostics 及隐藏数据源。
- 文件：`Sophia_Tina_Result_{timestamp}.xlsx`。

关键源码：`tms-backend/modules/sophia_tina_module.py:167-532,3317-3944`。

## 12. Jane 数据处理

### 12.1 成品表生成（生产）

**输入**：Copy of TMS、`country.xlsx`，可选 Working Number 过滤。

**规则**

1. TMS 需包含 Working、Article、PO、PO Line、Factory、Quantity、Country/Destination、CRD/PODD、Shipment Method、GPS Customer、Size 等；主要字段有效率约需达到 90%，数量必须为正数。
2. country 表要求 CST NO、DESTINATION、REGION，可选 CATEGORY；重复 Customer 后者覆盖。
3. 分类：China→中国单；South Africa/EMEA/NAM/LAM→欧美单；GCA/APAC→亚洲单；其余→其他。
4. Customer 匹配率为 0 或低于 80% 都是硬错误。
5. 按 Working、Destination、GPS、Article、PO 排序，每个 Working 建 Sheet；Size 横向展开，`A2XL` 标准化为 `A/2XL`。
6. 韩国订单使用独立结构；PO+Line+Article 重复键以后者覆盖。
7. Summary 写 Sketch、Working、Article、Color、Factory、QTY、Remark。

**输出**：`{源文件名}_成品表_{timestamp}.xlsx`。

关键源码：`tms-backend/modules/jane_module.py:28-73,316-617,1028-1847`。

### 12.2 BOM 汇总（生产）

**输入**：多份 BOM `.xlsx/.xlsm` + 1 份 Pack 表。

**规则**

1. Pack 前 10 行识别 Pack、Season、Working；以 `(Working, Season)` 映射，同键不同 Pack 直接报错。
2. BOM 固定读取 B1 Working、B3 Season、B5 Factory；前 30 行寻找 Part Group、Material Ref/Name、Supplier、Description、Color。
3. 只处理 `MAIN COMPONENT` 区段。
4. 重复 Color 行从上一行以 `|` 分隔的文本提取 Article，每个有效 Article/Color 形成记录。
5. 按 Article、Factory、Working、Pack、Season 排序；Description 同时不含 `RECYCLED` 与 `COTTON` 时黄色提醒。

**输出**：`jane_bom_summary_{timestamp}.xlsx`，`Sheet1` 共 12 个业务字段。

关键源码：`tms-backend/modules/jane_bom_summary_module.py:22-273`。

### 12.3 PRODUCTION 核对（生产）

**输入**：T1 PRODUCTION + BOM 汇总；后端兼容原始 BOM，当前前端只上传汇总。

**规则**

1. 优先读 `PRODUCTION`，按 Style ID + Production Lot ID 分组。
2. BOM 按 Article + Factory + Material Ref 去重，首条有效记录保留。
3. 组内核对 Quantity、Unit、Date、Factory，以及 Input Material/Seller Facility 与 BOM。
4. Production 多出材料标红并写“需删除”；BOM 缺入材料插入黄色行并写“需补入”。
5. 新增 Correct Material Ref、Correct Group Supplier、料率、颜色、Check Result、Mismatch Source/Detail、BOM Source File/Row。
6. 料率按 Style/Lot/Material 以 SUMIFS 逻辑计算用料量/生产量。

**输出**：`production_compare_{timestamp}.xlsx`。

关键源码：`tms-backend/modules/jane_bom_compare_module.py:53-89,373-990`。

### 12.4 OUTBOUND 核对（生产）

**输入**：T1 OUTBOUND + Copy of TMS。

**规则**

1. 匹配键为大写标准化的 `Style + PO + Line + Factory`；TMS 重复键以后者覆盖。
2. 核对 PODD、Ordered Quantity、Units（必须 `Each`）、Other Reason 对 Working Number 和双边缺失。
3. 增加 Correct PODD/Quantity/Units/Working、Check Result、Mismatch Source、Check Detail。
4. 只对 OUTBOUND 当前已出现的 Working 范围补统计 TMS 独有记录。

**输出**：`jane_outbound_compare_{timestamp}.xlsx`。

**当前边界**：代码会删除旧 `OUTBOUND_Check`，但没有新建独立问题 Sheet；问题仅保留在原表诊断列。

关键源码：`tms-backend/modules/jane_outbound_compare_module.py:40-64,212-629`。

## 13. Eric 与 iPlex

### 13.1 Eric 数据处理（验证）

**当前正式页面输入**：单个 `.xlsx/.xlsm`。

**主处理三步**

1. 每个 Sheet 插 H=`PO Number1`（A 列向下填充）、I=`Article Number1`（C 列向下填充）。
2. 遇 A 列包含 `PO Number` 时切分数据块，每块建编号 Sheet，只保留值。
3. 所有块转成长表 `Final_Data`：PO、Working、Article、PODD、Shipment Mode、GPS Customer、Country、PO1、Article1、Size、Quantity；J 列以后尺码横向转纵向，只输出正数。

**输出**：`{base}_eric_{timestamp}_final.xlsx`；中间 step1/split 文件仍在输出目录，但 API 只返回最终文件。

**Reconcile 子能力**

- 后端 `/api/eric/reconcile` 支持 Pack + YTIC，并生成 `Size_Check`、`Final_Data`、`Destination_Extract`、`SP_Extract`、`PO_Text_Compare`。
- 当前没有对应正式前端入口，所以应标“后端已实现、页面未暴露”。

关键源码：`tms-backend/modules/eric_module.py:296-447,1198-1463`、`tms-backend/api/eric_api.py:100-228`。

### 13.2 iPlex 双表核对（验证）

**输入**：Total Adjustment & SHAS/VAS Price 汇总表 + 目标表；可选 Sheet、表头行、key、比较列配置。

**默认映射**

- `PO#` ↔ `BUYER ORDER NO`。
- `Adjustment_per_unit` ↔ `SHAS PRICE PER UNIT`。
- `Total Adjustment Amount` ↔ `TOTAL ADJUSTMENT`。

**规则与输出**

1. `.xls` 用 xlrd，其他用 openpyxl；Lookup 重复 key 首条生效。
2. 在目标副本末尾增加 VLOOKUP 和差值公式；单价四舍五入 4 位，总额 2 位。
3. 未匹配/不一致整行红色；异常表只写未匹配或差异行。
4. 输出 `核对异常列表`、目标表副本、隐藏 `_iplex_lookup`。

**边界**：无法转数字的比较值可能得到空差值，当前判断不一定计为 mismatch。

关键源码：`tms-backend/modules/iplex_dual_table_compare_module.py:20-524`。

## 14. Jason 数据处理

### 14.1 Result Set Excel（验证）

**输入与筛选**

- 一个 `.xlsx/.xlsm`，可选日期范围和 Bulk/Sample/Bulk+Sample。
- 必需 Working、Article、PO、Market PO、GPS、Factory、PODD、Price、Adjustment、Ordered/Shipped Qty、Shipped Status、Order Type。
- Bulk 接受 ZGPS/ZREG，并按 Bulk GPS 白名单过滤；Sample 接受 ZSAM/ZSAN/ZSAP/ZSAS，不限制 GPS。
- 跳过 Fully Shipped、数量≤0、日期范围外；Partially Shipped 输出 `Ordered - Shipped`，Adjustment 按已出货比例折算。
- 文件名含日期时，前端默认推断其“下一自然月”，用户仍需检查日期控件。

**模板 Lookup 与输出**

1. 复制 `jason_result_set_excel_template.xlsx`。
2. `目标表` 保存目标格式/历史 PODD 日期，`Sheet2` 映射 GPS→Warehouse，`Sheet3` 映射 Factory Code→Display Name。
3. 固定覆盖两个常用工厂代码；Bulk PODD 日期先按 Working+Article，再按 Article 唯一值，最后使用源文件 PODD 并警告；Sample PODD 日期直接使用源文件 PODD。
4. `目标表` J1 和 `Sheet1` 摘要日期列表头统一为 `PODD`，不再输出 `Bulk Handover Date`。
5. 输出 `jason_result_set_excel_{uuid}.xlsx`，Sheet 顺序为 Sheet1 摘要、目标表、Sheet2、Sheet3；目标表含 Purchase/Sales/税额/Adjustment/总计公式。

关键源码：`tms-backend/modules/jason_result_set_excel_module.py:100-637`。

### 14.2 发票 PDF 重排（生产，PDF 模块）

1. 上传 Invoice PDF 与 PO PDF。
2. 可先预览 Invoice/PO 解析结果或单独抽取编号。
3. 从 Invoice 中取得目标 PO 顺序，从 PO PDF 中建立页/PO 对应关系。
4. 按目标顺序重排，处理重复/缺失/未识别编号，并生成汇总页。
5. 下载重排后的 PDF；API 同时保留 canonical、compat 和 legacy 路径。

该模块也能提取/汇总 SHAS/VAS Price 与 Total Adjustment，但与 iPlex 核对尚未组合成一键链路。

关键源码：`tms-backend/api/it_invoice_pdf_reorder_api.py:45-252`、`tms-backend/modules/it_invoice_pdf_reorder_module.py`。

## 15. Lucia 财务 Excel

### 15.1 内销对账单数据写入（验证）

**输入**：多份 Sample/Bulk 来源 + 一份内销对账单，均为 `.xlsx/.xlsm`。

**规则**

1. 扫描所有可见 Sheet 前 10 行寻找双层表头，读取款号、颜色、描述、订单、客户、仓库、交期、数量、业务、工厂/TMS 金额与工厂信息，遇首个全空行停止。
2. MSO→Sample，其余→Bulk；工厂代码映射新龙泰/万代；Customer 固定 adidas。
3. 采购额优先源值，否则数量×单价并加 13%；销售额优先源值，否则按 TMS 单价、VAS、税率计算。
4. 业务键为 Remark+Style+Order+Article；完整 15 字段指纹相同跳过，业务键相同但其他字段不同仍追加并计 similar。
5. 目标固定 `未清账`，保留样式，在首个空行追加；Date、Invoice 等保留人工维护。
6. `_Exclude_Rows_Cols` 的排除列会生效；排除行虽已解析，当前主流程未实际使用。

**输出**：`tms_finance_internal_reconciliation_{uuid}.xlsx`。

关键源码：`tms-backend/modules/tms_finance_internal_reconciliation_module.py:168-816`。

### 15.2 Turnover 数据写入（验证）

**输入**：iPLEX/BULK Sales + Turnover。

**规则**

1. 读取 Invoice、Style、Buyer/Factory Unit Price、Shipment Quantity、Sales Net、Purchase Amount、Handover Date，跳过无 Invoice 或 Style。
2. 目标支持旧版单 Sheet `Turnover Details`，也支持新版 `Sales Details` / `Purchase Details` 双 Sheet 模板；新版模板第 2 行是表头、第 3 行开始写明细，B1 月份只作为模板标识保留，不参与来源行筛选。
3. 目标日期列兼容 `PODD` 和 `HANDOVER DATE`，两者都写入来源 `HANDOVER DATE`；处理过程不会覆盖新模板 B1。
4. 不是增量追加：先清理旧明细，再为每条来源同时重建 Sales 和 Purchase，并重设小计公式。
5. Sales 主要公式：`E=C×D`、`F=0.483581×D`、`H=E+F+G`、`I=H×13%`、`J=H+I`、`K=J`、`N=J-L`。
6. Purchase 主要公式：`E=C×D`、`G=E×13%`、`I=E+G+F`、`J=L+G`、`M=E-L`。

**输出**：`tms_finance_work_sales_{uuid}.xlsx`。

**边界**：当前流程不做去重，`duplicate_count` 固定为 0。

关键源码：`tms-backend/modules/tms_finance_work_sales_module.py:87-620`。

## 16. 通用 Excel 模板映射（验证）

**输入**

- 源 Excel `.xls/.xlsx/.xlsm`。
- 本地上传 `.xlsx/.xlsm` 模板，或模板中心 `template_id`。
- 源/模板 Sheet、表头行、数据起始行、目标→源字段映射、必填标志。

**处理**

1. `inspect` 返回 Sheet、候选表头和字段，供页面配置。
2. 自动匹配先做忽略大小写精确比较，再去空格/下划线/连字符标准化比较。
3. 必填目标字段未映射直接报错；全空源行跳过。
4. 只复制值，不复制源公式；套用模板起始数据行的样式和数字格式。
5. 不清理模板已有明细，不做业务去重、类型转换或公式求值。

**输出**：`excel_template_mapper_{uuid}.xlsx`。

关键源码：`tms-frontend/src/pages/excel-template-mapper-test/ExcelTemplateMapperTestPage.vue:269-535`、`tms-backend/modules/excel_template_mapper_module.py:19-267`。

## 17. Excel 模板与样本资产审计

- 根目录自动化模板目录发现 22 个 Excel，覆盖 Packing List、Invoice 下载、SAP BTP、Released/Unreleased、TC INV/XO、VENT/YUEN TAI+XO、Ticket Factory Price、Copy of TMS、country 等。
- Released/Unreleased 模板含 Item Key、Hash Code、Activity Info、Writable Cells、Row Suffix 等网页内部元数据，执行器明确排除这些列。
- 后端内置模板包括 Jason Result Set、Jessca TMS Invoice、Sophia/Tina Pivot 及 Shipping 模板。
- Excel 测试目录发现 19 个工作簿，覆盖 BOM、Invoice、PRODUCTION、产地证和成品表。
- 当前样本未完整覆盖 Sophia/Tina、Jason Result Set、Eric Reconcile、OUTBOUND、Finance、iPlex 和通用映射，应补回归样本。

---

# 第三部分　分：浏览器自动化逐点击设计

## 18. 自动化总览

### 18.1 当前真实性分级

| 自动化功能 | 实际状态 | 执行方式 |
|---|---|---|
| Microsoft Login / SAP BTP PO Decision | 已实现 | Microsoft/SAP 执行器，可见浏览器，Case 级 checkpoint |
| Ticket Owner Statistics | 已实现但与 PPT 有差距 | 默认 OData/request-first，详情 fallback 才逐票点击 |
| VENT Shipping | 已实现 | Infor Nexus Shipment Scan + Create Shipment |
| YUEN TAI+XO Shipping | 已实现 | Infor Nexus Shipment Scan + Create Shipment + PDF/声明 |
| Released/Unreleased Bulk | 已实现/人工收口 | 自动填表，最终 Save 由用户决定 |
| InforNexus Auto Add | 已实现 | Excel B 列 ID 搜索、勾选、Add |
| Invoice Auto Download | 已实现 | HTTP request-first；仅登录失败时借浏览器取 cookie |
| TC INV / XO TC INV | 已实现 | Invoice 详情、日期、费用、Preview/Validate/PDF；XO 另记录 Validate/Approve 状态 |
| Packing List Download | 已实现/验证 | LangGraph、多候选 PO、Approve、PDF、checkpoint |
| Dispatch | 仅登录和主页 | 返回 `automationImplemented:false`，业务未实现 |
| adidas Materials | 已实现 | 外部 Edge/Chrome + CDP 接口采集 |
| Playwright Console | 实验 | 1 个可用、2 个禁用、2 个无配置 |
| InforNexus Sync / Email Report / Form Auto Fill | 仅前端声明 | 无有效执行器链路 |

### 18.2 自动化页面的共用操作

1. 打开模块页面，查看执行器状态；必要时由 Launcher 启动或更新执行器。
2. 在账号档案中选择/维护登录账号；密码只在后端以 Fernet 密文保存。
3. 下载或上传模块模板，选择工作簿和可选输出目录。
4. 页面把 Excel 内容、凭据解析结果和参数发给本机执行器。
5. 执行器启动非无头浏览器，并在页面内注入运行状态徽标/进度。
6. 用户可观察浏览器；支持取消的模块由 Launcher 发送 cancel/interrupt。
7. 完成后页面展示处理数、成功/失败、失败原因、截图、JSON/XLSX/PDF。
8. 自动化执行记录页可筛选、查看详情、下载文件和删除运行记录。

安全说明：本文不会抄录源码中的执行器 token、账号、连接串或密钥值。

## 19. Microsoft 登录与 SAP BTP PO Decision

**入口与数据**

- 当前正式链路为“前端直传 Excel → Launcher 代理 → 本机执行器 → Playwright”，不经过 n8n。
- 执行器兼容 ID 仍为 `microsoft-login-n8n-demo`（历史命名），本机端口 3002，经 Launcher 代理。
- 输入工作簿有效行要求 `Case Number`、`PO`、`Decision`；Decision 标准化为 Accept/Reject。
- 输出 result JSON，以及失败行 JSON/CSV/XLSX；按 Case 保存本地 checkpoint。

### 19.1 浏览器逐步操作

| 步骤 | 浏览器动作 | 成功判定与分支 |
|---:|---|---|
| 1 | 启动可见 Edge/Chromium，打开 SAP BTP Launchpad 登录地址 | 页面出现账号选择、用户名输入或已登录 Launchpad |
| 2 | 若出现账号卡片，点击包含当前用户名的卡片 | 找不到时点击 `Use another account`/`#otherTile` |
| 3 | 在 `input[name=loginfmt]` 填用户名 | 点击 Next/`#idSIButton9` |
| 4 | 在 `input[name=passwd]` 填密码 | 点击 Sign in；密码页最多重试两次 |
| 5 | 若出现 `Stay signed in?`，按配置点击 Yes 或 No/`#idBtn_Back` | 出现 OTP/MFA 输入即停止自动执行，交给人工认证 |
| 6 | 在 Launchpad 点击 `Task Center` tile/link | 后备使用 tile ID、`taskcenter-display` href 或文字定位 |
| 7 | 点击 `Task Type` 多选箭头 | 箭头不可用时点击 combobox 后按 `Alt+ArrowDown` |
| 8 | 枚举所有 Task Type，逐项设为选中 | 唯一取消 `Initiate Cancellation Request`，逐项回读验证 |
| 9 | 按 `Escape` 关闭下拉，点击 `Go` | 等任务列表刷新 |
| 10 | 以 Case Number 分组；先查 checkpoint | 工作簿 fingerprint 与 Case 签名一致且已保存则跳过该 Case |
| 11 | 点击 Task Center 搜索框，`Ctrl+A`，清空，填 Case Number，按 Enter | 5 秒未刷新则点击 Search/Go，再等 12 秒 |
| 12 | 在匹配行点击 `Open Menu` | 最多重开两次，重开前按 Escape |
| 13 | 点击 menu item `Open in App` | 兼容 popup、当前页跳转和同页嵌入 |
| 14 | 查找 `Claim`，可用则点击 | Claim 消失或 Release 出现表示认领成功；若已有 Release/Save footer，视为已认领；disabled 为失败 |
| 15 | 对 Case 内每个 PO，在一级树表行中滚动查找 | 找不到即该 PO 失败 |
| 16 | 点击该 PO 行的树形展开按钮 | 打开二级 Feedback/Decision 行 |
| 17 | 点击 Decision combobox/`Select Options` | 只有 input 时点击后按 `Alt+ArrowDown` |
| 18 | Excel Accept/Resolve/Resolved 选择页面 `Resolved`；Reject 选择 `Reject` | 只点击文字完全匹配的 option |
| 19 | 回读 input/cell/row，确认目标 Decision 已提交到控件 | 单 PO 失败时回到表格顶部重试一次 |
| 20 | 只有 Case 内全部 PO 成功后才点击精确 `Save` | 监听写请求与成功/错误提示 |
| 21 | 验证 Save | 有失败 mutation、错误 toast，或既无成功请求也无成功提示，均判失败 |
| 22 | 写入 Case checkpoint | 任一 PO/Save 失败时，本 Case 已选中的 PO 也全部标失败，避免把未持久化状态报成成功 |
| 23 | 关闭 popup 或重新导航 Task Center | 继续下一个 Case |

当前 Task Type 下拉中已验证的 5 个业务项为 `Handle Request`、`Provide Feedback`、`Provide Final Cost`、`Review Sub-Ticket Resolution`、`Initiate Cancellation Request`；前 4 项选中，最后 1 项取消。`Select All (...)` 是汇总项，自动化会忽略。执行时仍以页面实时枚举结果为准：新增业务项默认选中，只有 `Initiate Cancellation Request` 被明确排除。

### 19.2 恢复与幂等边界

- 每个 PO 最多两次；第二次重新从表格顶部定位。
- 浏览器目标意外关闭时，可用登录后的 storage state 恢复一次。
- checkpoint 粒度为 Case；全部完成后删除，有失败则保留供下次跳过成功 Case。
- 只有 Save 成功才把整个 Case 标完成，避免把页面内尚未保存的选择当成结果。

关键源码：`tms-electron-app/automation-apps/microsoft-login-n8n-demo/server.mjs:1189-1784,1829-2511,2631-2854,3338-3758`。

## 20. Ticket Owner Statistics

**输出字段**：`Case Number / Task Type / Request / PO Number / Working Number / Factory / Merch`。

**辅助 Excel**

- Release/Unrelease：扫描所有 Sheet 前 40 行，至少识别 PO + Factory。
- Factory Price：Factory/Working/Merch 至少识别两类，可选 PO。
- 输出 `Ticket ownership.xlsx`，同时保存 JSON 和 last workbook。

### 20.1 实际默认路径

1. 登录 Microsoft/SAP BTP。
2. 点击 Task Center。
3. Task Type 全选，取消 `Initiate Cancellation Request`。
4. 点击 Go。
5. 请求 Task Center API/OData 并解析可见任务。
6. 正常 OData 已返回完整行时，直接进入字段补全和 Excel 导出，不逐票 Claim/Open in App。
7. OData 不完整或显式传 `detailFirst=true` 时才进入下述详情浏览器路径。

这意味着当前前端默认成功链通常不是 `bTP.pptx` 所描述的逐票浏览器操作。

### 20.2 详情/fallback 路径逐步操作

| 步骤 | 浏览器动作 | 提取/分支 |
|---:|---|---|
| 1 | 完成登录、Task Center、Task Type 选择和 Go | 只保留 Provide Feedback、Review Main Ticket Resolution、Review Sub-Ticket Resolution |
| 2 | 优先用 Task Center API 的 `uiLink` 打开详情 | 等待详情 footer |
| 3 | 点击 Claim | 无 Claim 视为已认领；失败只记当前 ticket |
| 4 | 点击直接 `Open in App` | 没有直接按钮则点击 Open Menu → Open in App；兼容 popup/同页/iframe |
| 5 | 识别业务 frame | Provide Feedback 识别 ObjectPage；Review 识别 PO Details SmartTable/section |
| 6 | 最多点击四次 `Show More` | 展开折叠内容 |
| 7 | 依次点击存在的 PO Information、Customer Information、Product Information、Release、Unrelease、Information | 每次重新读取正文 |
| 8 | Provide Feedback 提取 Ticket Number、Task Type、Request、PO、Working、Factory | Merch 通常需要 Factory Price 补全 |
| 9 | Review Main/Sub 从 PO Details 表头/行提取 PO、Working、Factory | 页面缺字段则进入 OData/Excel lookup |
| 10 | 用 Release/Unrelease 和 Factory Price 补 Factory/Working/Merch | 匹配优先级含 PO、Factory+Working、唯一 Factory、已知 Working 等 |
| 11 | 关闭详情页 | 继续下一 ticket；单票失败不终止全批 |
| 12 | 生成七列 Ticket ownership workbook | 保存运行结果和失败票据 |

### 20.3 与 PPT/页面说明的差距

1. 前端默认没有传 `detailFirst`，所以正常 OData 路径会跳过逐票 Claim/Open in App。
2. Review Main/Sub 的 Release/Unrelease 解析器当前只建立 PO→Factory，没有读取其中的 Working Number；若页面/OData 缺 Working 且同 Factory 在 Factory Price 有多行，Working/Merch 无法按 PPT 规则唯一确定。
3. Ticket 的 LangGraph/checkpoint 代码已存在，但当前入口仍调用普通 workflow；后端有 attempt/checkpoint/interrupt/delete，却没有正式 ticket batch create API，故断点链尚未接通。
4. Provide Feedback 的 Factory Price lookup 比 PPT 规定的 `Working + Factory` 更宽松，需业务确认是否允许回退。

关键源码：`ticket-owner-statistics/task-center-page.mjs:172-199,685-924,1215-1963`、`excel-lookups.mjs:206-325`、`WebAutomationScenarioPage.vue:1274-1284`。

## 21. Infor Nexus 公共登录

以下 Shipping、TC INV、Packing、Auto Add、Bulk 共用登录思想：

1. 打开 Infor Nexus 登录地址。
2. 若 `#navmenu__applications` 已可见，直接判已登录。
3. 在 placeholder `Username` 输入用户名。
4. 在 placeholder `Password` 输入密码。
5. 点击角色按钮 `Log In`。
6. 连按两次 `Escape`，关闭浏览器密码管理提示。
7. 等待 Applications、业务导航或 trade 页面。
8. 若出现 Access Code，停止等待人工处理；若出现账号/密码错误，立即失败而不重试业务动作。

关键源码：`shipping-automation-demo/server.mjs:3265-3365`。

## 22. VENT 与 YUEN TAI+XO Shipping

**输入 Excel**

- PO、Change Equipment ID 必需。
- 可选 Cartons、Issue Date/PODD、Invoice Number、Remark。
- 按 Change Equipment ID 分组执行 Create Shipment。
- YUEN TAI+XO 对 PODD 做强业务日期校验。

### 22.1 两个模块的关键差异

| 项目 | VENT | YUEN TAI+XO |
|---|---|---|
| Shipment Scan 动作 | `Assign Equipment ID` | `Remove/Change Equipment ID` |
| PDF | 可按参数下载 | 强制 Preview PDF |
| Origin Declaration | 通常不写 | 可写固定 XO exporter declaration + Excel Remark |
| 日期要求 | Issue Date 可选/按数据 | PODD/Issue Date 强校验 |

旧报告中曾把两者动作写反；此表以当前 `server.mjs` 为准。

### 22.2 Shipment Scan：每个 PO 的逐步操作

| 步骤 | 浏览器动作 | 验证/异常边界 |
|---:|---|---|
| 1 | 点击 Applications `#navmenu__applications` | 菜单展开 |
| 2 | 点击 Print-Scan-Ship `#navmenu__inprogressmanifestsprintscanship` | 等 URL `/en/trade/PackByScan/` |
| 3 | 点击侧栏 `Shipment Scan` | `a[href="#Shipment%20Scan"]` |
| 4 | 等待 `Shipment Scan - Select Filters` 弹窗 | 弹窗必须可见 |
| 5 | 定位 `poNum/poNumbers` 输入框 | 清空旧值 |
| 6 | 选择动作 radio | VENT=Assign；YUEN TAI+XO=Remove/Change；依次尝试 check、label、wrapper、DOM event |
| 7 | 填 PO，按 Tab | 回读输入值 |
| 8 | 点击弹窗 `OK` | 等 ExtJS grid；弹窗仍在时最多重提交两次 |
| 9 | 检查业务错误、空结果和 Carton Range | 空业务结果记录该 PO 失败/跳过 |
| 10 | 选择匹配结果行 | 行 checker；需要时点 header checker |
| 11 | 超过单页容量时打开选择菜单并点 `Select All` | 确认所有目标行已选 |
| 12 | 点击工具栏精确动作名 | 必须与所选模块动作一致 |
| 13 | 在设备 ID 弹窗的首个 text/textarea 填 Change Equipment ID | 回读输入 |
| 14 | 点击 `Apply` | 从此进入不可盲目重放区 |
| 15 | 若出现冲突提示，点击 `Continue Anyway` | 继续等待完成 |
| 16 | 等弹窗关闭或成功状态 | 保存 PO 结果、Carton snapshot 和截图 |
| 17 | 返回/重新打开 Shipment Scan | 处理下一个 PO |

重试边界：filter、grid、选择等 Apply 前步骤允许整段重试；Apply 后不自动重放，以避免同一 PO 重复写入。

### 22.3 Create Shipment：每个 Equipment ID 批次的逐步操作

| 步骤 | 浏览器动作 | 验证/分支 |
|---:|---|---|
| 1 | 点击侧栏 `Create Shipment` | 等 filter/workspace |
| 2 | 清空 `input[name=poNum]` | PO filter 留空 |
| 3 | 在 `executionDateDays` 填 `601` | 扩大 Browse Days 查询范围 |
| 4 | 在 `EquipmentJM` 填当前 Equipment ID | 回读值 |
| 5 | 点击 filter `OK` | 等 grid |
| 6 | 按 Excel 的 PO/Equipment 精确勾选行 | 不选无关 PO |
| 7 | 点击 workspace `Create Shipment` | 打开 shipment detail |
| 8 | 填 Issue Date | 使用 Excel 日期/业务日期 |
| 9 | 填 Invoice Number | 目标字段为 Shipment Detail Invoice Number |
| 10 | 填 Ex-Factory Date | 当前规则与 Issue Date 相同 |
| 11 | YUEN TAI+XO 时填 Statement on Origin | 写 reference property/动态 textarea |
| 12 | YUEN TAI+XO 时填 Packing List Notes | 追加固定声明与 Excel Remark |
| 13 | 点击 `Preview`/Review step | 等预览页面 |
| 14 | 点击 Print/PDF | 打开 PDF 入口 |
| 15 | 点击 `View PDF` | 监听 download、popup、PDF response |
| 16 | 若未直接下载，依次尝试 viewer/embed URL、直接 fetch | 保存到所选目录/运行子目录 |
| 17 | 关闭预览/PDF 弹窗 | 收集下载结果或失败原因 |
| 18 | 返回 Applications → Print-Scan-Ship | 处理下一 Equipment 批次 |

### 22.4 产物与失败策略

- 单 PO 失败记录后继续；Create Shipment 按 Equipment 批次独立记录。
- 浏览器关闭/崩溃会中断整个运行。
- 产物包括 result/failed JSON+XLSX、Carton Range Check、截图和 Preview PDF。
- `ok=true` 不能替代内部失败数；前端必须读取 PO/Create Shipment failure count。

关键源码：`shipping-automation-demo/server.mjs:2632-3263,3635-5113,5115-7821,9947-10324`。

## 23. Released / Unreleased Bulk

**输入 Excel**

- 前 21 行内寻找表头，按 PO 去重。
- Released 常用字段：PO Del Date、Last Prod Date、Delay-PO PSDD/PD Update、Supplier Confirmed。
- Unreleased 常用字段：PO Statistical Delivery Date、First Production Date、Delay/Early Confirmation CRD/PD、Supplier Confirmed。
- 除内部元数据列外，其他非空表头都会尝试映射网页同名列。

### 23.1 公共进入步骤

1. 完成 Infor Nexus 登录。
2. 点击 Applications。
3. 点击 Event Management `#navmenu__inprogresseventmanagement`。
4. 普通点击失败时用 DOM click；仍失败时直接导航 In Progress Event Management URL。
5. 在列表点击 `TrackingWorksheet` 链接，文字必须为 `Released Bulk` 或 `Unreleased Bulk`。
6. 等待 Tracking Worksheet 页面。

### 23.2 Released Bulk 逐步操作

1. 点击标题为 `PO No` 的 worksheet header/filter。
2. 找到 filter textarea，以每行一个 PO 填入。
3. 点击 `Query`。
4. 等待过滤结果。
5. 对每个 PO 找到对应 worksheet 行并勾选 checkbox。
6. 按 Excel 表头动态定位网页 column。
7. 日期字段：双击/点击 cell → 填日期 → Enter/Tab；必要时用日历选择。
8. 下拉字段：点击 cell/control → 优先 `selectOption` → 必要时操作 menu/隐藏值。
9. 布尔字段：点击对应 true/false/Supplier Confirmed 控件。
10. 普通字段：填值并触发 input、change、blur。
11. 回读每个单元格，验证值确已落入页面模型。
12. 单字段/单行失败记明细，继续下一行。
13. 所有行完成后，执行器在业务页面注入人工决策面板。
14. 用户选择：在原页面点击顶部蓝色 `Save`，或点击“不保存关闭”。
15. 执行器监听选择并关闭浏览器；最长等待 30 分钟。

### 23.3 Unreleased Bulk 差异

- 进入步骤与保存规则相同。
- 使用 Unreleased 专属 PO filter textarea 和表头。
- 日期、Delay/Early 下拉、Supplier Confirmed 布尔、普通字段分别用专属选择器编辑并回读。
- 每行记录 success/failed，最终同样不由执行器自动点击 Save。

### 23.4 重要边界

- 该模块是“自动填表 + 人工提交”，不是完全无人值守。
- 同 PO 多行会因去重而可能忽略后续不同数据。
- 模板多余业务列会被尝试写入网页，找不到可编辑 cell 时形成失败。
- 当前响应有 rowResults/count/saveDecision，但没有像 Packing List 那样稳定的专用 batch artifact 链。

关键源码：`shipping2-released-bulk.mjs:210-2099`、`shipping2-unreleased-bulk.mjs:721-2516`。

## 24. InforNexus Auto Add

**输入**

- 首个或指定 Sheet，跳过第一行，固定读取 B 列。
- 每个 ID 必须正好 10 个字符，至少一个有效 ID。

### 24.1 浏览器逐步操作

1. 完成 Infor Nexus 登录。
2. 直接导航到 Trade Search/Search Results 页面。
3. 找到 `TradeSearchCriteria_newSearchParams_searchText` 搜索框和 Search 按钮。
4. 首批开始前，若 Batch Print 区域已有 item 且显示 `Remove`：点击 Remove → 接受 dialog → 重新进入搜索页。
5. 对每个 ID 等待搜索表单就绪。
6. 用原生 value setter 填 ID，并派发 input/change。
7. 点击 Search，等待 navigation 和结果加载。
8. 统计页面中该 ID 出现次数：两次或更多记为 `already added`，不重复 Add。
9. 否则勾选首个结果行 checkbox。
10. 点击 `searchResults` 区域内首个 Add 按钮。
11. 等待 navigation，记录 success。
12. 单 ID 失败只写入结果，继续下一个 ID。
13. 首批完成后不关闭浏览器，注入“继续上传”面板。
14. 用户继续上传时：回主页 → 重新进 Search → Remove 上一批 → 处理新工作簿。
15. 成功/失败均保存截图。

关键源码：`tms-frontend/src/pages/infornexus-auto-add/`、`tms-electron-app/automation-apps/shipping-automation-demo/modules/infornexus-auto-add/`。

## 25. Invoice Auto Download（HTTP request-first）

**输入**：Invoice Number、可选 Status；只处理 `active/new`，其他状态记 skipped/failure detail。

### 25.1 正常路径：没有逐张浏览器点击

1. HTTP GET 登录入口，取得初始 cookie。
2. HTTP POST `/en/trade/login.jsp`。
3. GET Home/InvoicesView，验证 session。
4. 对每个 Invoice POST InProgressInvoices 搜索条件。
5. 从 HTML 提取 Invoice `PageResolver` link。
6. GET invoice detail。
7. 从详情 HTML 提取 PDF URL。
8. GET PDF 并保存为 `TC Invoice {invoice}.pdf`。
9. 默认并发 6（允许 1–8）；网络、408/425/429/5xx 最多重试 3 次并指数退避。

### 25.2 仅登录失败时的浏览器辅助步骤

1. 打开可见 Infor Nexus 登录页。
2. 执行公共登录。
3. 导航 `/en/trade/InvoicesView.jsp`。
4. 从浏览器 context 读取 cookie。
5. 关闭浏览器。
6. 回到 HTTP 批量下载路径。

### 25.3 输出

- 目录：`TC Invoice YYYY-MM-DD[-n]`。
- PDF、result JSON/XLSX、failed JSON/XLSX、可选 diagnostics HTML/summary。

该模块的设计重点是“登录复用 + HTTP 下载”，不能虚构成逐张点击 Invoices/Apply/View PDF 的浏览器流程。

关键源码：`po-auto-download/po-auto-download.mjs:39-120,537-776,870-901,1398-1843`。

## 26. TC INV 自动化

**输入 Excel**

- Invoice#、PODD、ZADD、ZDOC、ZEQS、Other Cost。
- Invoice 向下填充至 Total/Subtotal；有 Total 行优先用 Total，否则汇总明细。
- ZADD 与 Other Cost 合并为一个金额，ZDOC/ZEQS 独立。

### 26.1 每个 Invoice 的浏览器逐步操作

| 步骤 | 浏览器动作 | 分支/验证 |
|---:|---|---|
| 1 | 公共登录 Infor Nexus | 进入业务主页 |
| 2 | 点击 Applications → Invoices | 菜单失败时直接导航 InvoicesView |
| 3 | 填 `InProgressInvoicePageManagerinvoiceFilterInvoice` | 写当前 Invoice |
| 4 | 点击 `Apply` | 等结果 |
| 5 | 点击文字精确匹配 Invoice 的 PageResolver link | 无结果/超时记当前 Invoice 失败 |
| 6 | 检查是否已处于 Preview | 已 Preview 则跳过日期和 Build，直接 Validate |
| 7 | 未 Preview 时，按 PODD 打开 Cargo handover/FCR date 日历 | 先触发 calendar，必要时回退 month/day/year select |
| 8 | 选择/填日期并回读 | 日期不一致则失败 |
| 9 | 点击精确 `Build` | 打开 adjustment rows |
| 10 | 处理 ZADD：定位第 2 行 | 金额=`ZADD + Other Cost` |
| 11 | Apply As 选择 `Fee`/Charge | 回读选择值 |
| 12 | 点击 ReasonCatalog lookup | 在 popup/当前页/frame 选精确 `ZADD` |
| 13 | 填 adjustment amount 并验证 | 关闭 reason modal：Close/×/Escape |
| 14 | 对第 3 行重复，Reason=`ZDOC` | 无金额可跳过 |
| 15 | 对第 4 行重复，Reason=`ZEQS` | 无金额可跳过 |
| 16 | 点击 Review/`Preview` | 等预览 |
| 17 | 点击 `Validate` | 同时监听 navigation/download/popup/response |
| 18 | 依次尝试直接 PDF URL、Print/PDF、View PDF、viewer/embed/fetch | 保存 Preview PDF |
| 19 | 返回 Invoices | 继续下一 Invoice；单票失败不终止全批 |

**产物**：执行摘要、原始行、Invoice 结果、JSON/XLSX、Preview PDF、截图。

边界：工作流顶层可能返回 `ok:true`，内部仍含 `failedInvoices`；前端/记录层必须读取失败数。

关键源码：`modules/tc-inv-automation/workbook.mjs`、`workflow.mjs:559-1193`、`artifacts.mjs`。

## 27. XO TC INV

**输入差异**

- 优先读取 `SOR` Sheet，否则自动找表头。
- 识别 Invoice、Charge Code、Amount、PODD、PO；有金额无 Charge Code 默认 ZEQS。
- 按 Invoice 聚合，只累计 ZEQS。

### 27.1 每个 Invoice 的浏览器逐步操作

1. 公共登录并进入 Invoices。
2. 填 Invoice filter → Apply → 点击精确 Invoice link。
3. 按 PODD 填 Cargo handover/FCR date 并回读。
4. 若该 Invoice 没有 ZEQS：标 `noCharge/skipBuild`，跳过 Build 和费用行。
5. 若有 ZEQS：点击 Build。
6. 定位固定 adjustment 第 2 行。
7. Apply As 选择 Charge/Fee。
8. 打开 ReasonCatalog，选择精确 `ZEQS`。
9. 填该 Invoice 的 ZEQS 合计金额并验证。
10. 点击 Preview。
11. 点击 Validate。
12. 监听 download/popup/response，并以 viewer/embed/fetch 后备保存 PDF。
13. PDF 下载完成后只读检查页面是否出现 Approve；未出现或读取失败只记录状态，不改变该票既有成败判断。
14. 返回 Invoices；单票失败记录后继续。

### 27.2 结果产物

- JSON 保留逐票处理结果、失败信息、PDF 路径和执行摘要。
- Excel 固定使用 `结果` Sheet，按全部目标 Invoice 输出 `发票号`、`是否点击validate`、`是否变成approve`。
- 两个状态列使用 `√/×`，并分别填充绿色或红色；Approve 仅用于结果诊断，不作为工作流成功条件。
- 产物还包括 Preview PDF 和必要的页面截图。

关键源码：`modules/xo-tc-inv-automation/workbook.mjs`、`workflow.mjs`、`artifacts.mjs`。

## 28. Packing List Auto Download

**输入与分组**

- 必需 PO + NO，可选 PODD/Status。
- NO 向下填充；一个 PO 单元格可按逗号、分号、换行拆分。
- 按 NO 分组；同 NO 下任一个候选 PO 成功下载即可完成该组。
- 当前入口确实走 LangGraph，支持 `new / continue / retry-failed / restart`。

### 28.1 每个 NO/候选 PO 的浏览器逐步操作

| 步骤 | 浏览器动作 | 验证/重试 |
|---:|---|---|
| 1 | 建立 request/browser authentication session | 登录 cookie 可复用 |
| 2 | 访问 Homepage；若仍为登录页，执行公共登录 | 验证已登录 |
| 3 | 导航 `/en/trade/PackingManifestView.jsp` | 等 query 页面 |
| 4 | 对当前 NO 取第一个候选 PO | 失败再取下一个 |
| 5 | 确保回到 Packing Manifest query 页 | 避免在旧详情中填条件 |
| 6 | 打开 `PO Number(s)` filter | 定位 PO input |
| 7 | 点击 input，Ctrl+A，Backspace | 清空旧 PO |
| 8 | 依次尝试 type、fill、原生 setter 写 PO | 派发 input/change/blur |
| 9 | 按 Tab 并回读输入 | 值不一致则重填 |
| 10 | 按 Enter | 观察 flexView POST |
| 11 | 若未发请求，点击精确 `Apply` | 普通 click、文字、DOM event、坐标依次 fallback |
| 12 | filter/query 整段最多重试 3 次 | 保存调试信息 |
| 13 | 查找 PackingManifest PageResolver 结果链接 | 可从主页面、frame 或 response HTML 识别 |
| 14 | 点击结果 link | 失败时 DOM mouse event 或直接 detail URL |
| 15 | 在详情中定位 `Approve` | 最多 3 次；未验证 Approve 禁止下载 |
| 16 | 点击 Approve，并自动接受 JS dialog | 若出现签名 modal，点击 PasswordSignDoc 的 Ok |
| 17 | 等 Approve action 消失、dialog 关闭或 approved 状态 | 未达成则当前 PO 失败 |
| 18 | 文件名确定为 `Packing list {NO}.pdf` | 防止同组多个 PO 生成多个业务文件 |
| 19 | 优先尝试 detail request/直接 PDF URL | 无需多余 UI 点击 |
| 20 | 直接路径失败时点击 Print/PDF → View PDF | 监听 popup/download/response |
| 21 | PDF viewer fallback：点保存、Ctrl+S、坐标点击、从 embed URL fetch | 校验实际 PDF 内容 |
| 22 | 保存 PDF，写当前 group checkpoint | 当前 NO 成功，不再试其他 PO |
| 23 | 当前 PO 失败则返回 query，尝试同 NO 的下一个 PO | 全候选失败才标 NO 失败 |
| 24 | 每组完成/失败/中断都持久化 checkpoint 和 debug snapshot | 可在浏览器关闭后继续 |

### 28.2 并发、恢复和存储

- 分组并发默认 6，限制 3–6；每个 NO 内候选 PO 串行。
- 后端保存源 Excel、batch、attempt、checkpoint、PDF 以及执行记录到 MySQL/MinIO。
- `continue` 继续未完成项；`retry-failed` 只重试失败组；`restart` 丢弃旧进度重新开始。
- 浏览器关闭/崩溃后可用最近 checkpoint 继续，不需重复成功 NO。

关键源码：`modules/packing-list-auto-download/index.mjs`、`workbook.mjs:1-268`、`workflow.mjs:567-767,1583-2167,2795-5539`、`automation_storage_api.py:416-679`。

## 29. Packing List Dispatch 与样品自动化

当前有两个容易混淆的入口：

1. `/#/web-automation/scenarios/packing-list-dispatch-automation` 是 Packing List Dispatch 自动化入口，前端物理目录为 `src/pages/packing-list-dispatch-automation/`，执行器业务目录为 `automation-apps/dispatch-automation/modules/packing-list-dispatch-automation/`。当前仍处于验证阶段，后续 Dispatch 业务动作只在该独立目录内演进。
2. `/#/web-automation/scenarios/dispatch-automation` 在当前侧边栏中显示为“样品自动化”，前端物理目录为 `src/pages/sample-automation/`，执行器业务目录为 `automation-apps/dispatch-automation/modules/sample-automation/`。它以 VENT Infor Nexus 自动化为独立物理副本基线，后续微调不得回写 VENT 原页面或 `shipping-automation-demo` 核心流程。

旧 `shipping-automation-demo/modules/dispatch-automation/` 只作为历史兼容执行器模块参考，不作为当前新增前端入口命名来源。

关键源码：`tms-frontend/src/domain/moduleCatalog.ts`、`tms-frontend/src/pages/packing-list-dispatch-automation/`、`tms-frontend/src/pages/sample-automation/`、`tms-electron-app/automation-apps/dispatch-automation/modules/packing-list-dispatch-automation/`、`tms-electron-app/automation-apps/dispatch-automation/modules/sample-automation/`。

## 30. adidas Materials Collector

该模块不是普通 Playwright executor，而是 Launcher 拉起外部 Edge/Chrome，再用 CDP 给业务 tab 注入采集面板。

### 30.1 启动与人工导航步骤

1. 用户在 TOS 点击“打开外部浏览器”。
2. Launcher 查找 Edge，找不到再找 Chrome。
3. 分配空闲 remote-debugging 端口，使用独立 profile，并新开窗口。
4. 浏览器先显示 data URL 起始页，不自动进入 ACP。
5. 执行器每 1.5 秒扫描新 tab，并在 tab 右侧注入采集面板。
6. 用户在面板“网页地址”输入登录入口，点击“前往”或按 Enter。
7. 用户手工登录并进入 ACP Materials 列表。
8. 面板显示接口捕获状态；执行器监听 URL 含 `material` 的 Fetch/XHR。
9. 从 response body 的 `_embedded.items/items/content/results/data` 提取材料记录。

### 30.2 面板可点击功能

- `获取当前页`：刷新/重触发当前页接口并抓取。
- `开始自动翻页`：建立 auto-run session，从当前页连续采集。
- `暂停`：清除 session，在当前等待点结束循环。
- `保存当前批次`：立即落盘尚未达到批次阈值的数据。
- `选择目录`、`打开目录`：Electron 模式可选择；独立 Web helper 的目录 dialog 当前总是 canceled。
- `刷新状态`：重新读取采集状态。
- `清空进度`：确认后清除页进度/pending 状态，已保存文件保留。
- `设置批次`：范围 100–20000，默认 2000。
- `后退/前进/刷新`：控制当前业务 tab。

### 30.3 自动翻页逐步操作

1. 点击“开始自动翻页”。
2. 在 sessionStorage 写 auto-run session。
3. 刷新当前页，重新触发第一页接口。
4. 最多等 60 秒收到新 response。
5. 查找 Next：优先分页 icon class，再按 next/right/forward 语义，最后按 page input 左右几何关系判断。
6. 点击 Next。
7. 最多等 60 秒收到下一页接口。
8. 若 pending 达到批次阈值，等自动保存，最长 180 秒。
9. 每页冷却 1.8 秒。
10. 每 100 页软刷新一次，并由 sessionStorage 续跑。
11. 连续 3 页未捕获接口，自动暂停。
12. 找不到可用 Next，标记完成。
13. 用户可随时暂停或保存当前批次。

### 30.4 本地存储与边界

- `collector-state.json` 保存页 key、总数、批次号、目录；`pending-batch.json` 保存未落盘批次，写入采用临时文件后 rename。
- 每批按 Fabric/Trim 生成 JSON、CSV，并追加 Fabric/Trim master XLSX；mixed 类型有 fallback。
- `collectedIds` 虽会持久化，但采集阶段没有逐 item 使用，实际先按整页 pageKey 去重。
- master Excel 再按 Supplier Material ID 或 Material ID+Supplier 去重，但同 ID 内容变更会被直接跳过而不更新。
- 批次先写 JSON/CSV，再清 pending，最后追加 Excel；Excel 追加失败时不会自动把该批放回 pending。
- 当前只保存本地文件，没有接入 MySQL/MinIO 自动化运行记录。

关键源码：`tms-electron-app/adidas-materials-main.js:184-281,464-513,901-1226,1317-1733`、`adidas-materials-preload.js:67-359,645-733`。

## 31. Playwright Console 与仅声明场景

### 31.1 Console 实际能力

| Workflow | 当前状态 | 浏览器动作 |
|---|---|---|
| `sap-btp-po-decisions` | 默认可用 | 等人工登录 → Task Center → iframe → 选 Proceed/Review Sub → Go → Case → Open Menu/Open in App → PO → Decision → 可选 Comments → Case Save |
| `shipment-scan` | `available:false` | 骨架为等 ready → 填 scanValue → click submit/Enter；关键 selector 仍是 TODO |
| `invoice-adjustments` | `available:false` | 骨架为建 adjustment 行 → Charge → PO → Reason → Amount/Comment → Update Totals；关键 selector 仍是 TODO |
| `btp-upload-accept` | 有代码无 default config | 固定 ID/文字流程，无 Save；通过 API 会先报 workflow not found |
| `generic-form-fill` | 有代码无 default config | 实为另一版 SAP Decision 固定流程，无 Save；API 不可达 |

Console registry 有 5 个 workflow，但配置只有 3 个；capture 模式虽然声明 supported，进入时会直接抛 `Capture mode is not wired yet`。它是实验工具，不等同于 Shipping/SAP 正式执行链。

### 31.2 前端仅声明场景

- `infornexus-sync`：状态 soon，无注册执行器。
- `email-report-bot`：offline，无注册执行器。
- `form-auto-fill`：offline，无注册执行器。

### 31.3 Jane 聚合入口

- `/jane-sap` 只过滤并展示 `microsoft-login-n8n`、`ticket-owner-statistics` 卡片，然后跳转现有场景。
- `/jane-infornexus` 只展示 `shipping-automation-2`。
- 两个页面都是聚合导航壳，不应另算一套浏览器工作流。

关键源码：`playwright-console/config/default.config.json`、`lib/workflows/`、`JaneSapPage.vue`、`JaneInfornexusPage.vue`、`AutomationPageShell.vue:170-200`。

## 32. 自动化存储、检查点与运行记录

| 能力 | 设计现状 |
|---|---|
| 凭据 | 模块+账号档案；密码后端 Fernet 加密；resolve 给本机执行器 |
| 模板 | MinIO 文件 + MySQL 元数据；模板中心统一维护 |
| 通用 Run | 创建、PATCH 状态/结果、文件索引、列表/详情/删除/下载 |
| Packing batch | source、batch、attempt、checkpoint、interrupt 全链已接入 |
| Ticket batch | attempt/checkpoint/interrupt/delete API 存在，但 batch create 与 LangGraph writer 未接入 |
| Bulk | 主要使用通用 Run，无专用 checkpoint |
| adidas | 本机 JSON 状态与工作簿，不进入 MySQL/MinIO |

运行状态必须同时考虑：顶层 HTTP/`ok`、业务子项失败数、人工 Save decision、产物归档 warning 和浏览器中断原因。

---

# 第四部分　分：工程边界、风险与改进优先级

## 33. 已确认的实现边界

### 33.1 功能边界

1. Dispatch 只完成登录/主页，不含任何 Dispatch 业务动作。
2. Ticket Owner 默认 OData 路径不逐票 Claim/Open in App，且 Review lookup 可能无法唯一补 Working/Merch。
3. Released/Unreleased 最终 Save 由用户确认，因此是半自动闭环。
4. Packing List 已接完整 batch/checkpoint；Ticket checkpoint 代码存在但未接主入口；其他自动化大多只有通用 Run。
5. Eric Reconcile 后端存在，正式页面只暴露基础处理。
6. Playwright Console 除一个 SAP workflow 外，其余是禁用或不可达骨架。
7. `infornexus-sync`、`email-report-bot`、`form-auto-fill` 只有前端卡片声明。
8. 普通 Excel 历史和浏览器自动化历史是两套体系。

### 33.2 Excel 业务边界

1. 内销对账“排除行”已解析但未应用，只有排除列生效。
2. Turnover 会重建明细、不做去重，并非增量追加。
3. OUTBOUND 不会新建独立问题 Sheet，异常在原表诊断列。
4. iPlex 非法数值可能形成空差值而漏计 mismatch。
5. Jason Result Set 会根据文件名推断下一自然月，日期仍需人工核对。
6. Shipping/Bulk 以 PO 去重，同 PO 后续差异行可能被忽略。
7. Auto Add 固定读 B 列，对模板位置依赖强。
8. 根目录模板、内置模板、MinIO 模板中心并存，权威源未统一。

## 34. 安全与权限风险

### P0：应优先处理

1. 当前没有完整用户登录、会话、角色、菜单权限或 FastAPI 全局认证；UI“系统管理员”为静态展示。
2. 凭据 resolve API 能返回解密账号密码，未见完整鉴权。
3. 多数业务处理、下载、模板、运行记录、系统配置和任务队列 API 默认未鉴权。
4. 维护源码存在硬编码 executor token；配置文件含敏感连接信息，Electron 打包规则还会包含配置/credential key。本文已主动隐藏具体值。
5. 本机 Launcher 虽只绑定 loopback，但使用宽松 CORS 且没有 Launcher 层认证。

### P1：建议同步处理

- 把 executor token、数据库/MinIO 凭据和 credential key 移出代码/安装包，改为机器级安全存储或运行时注入。
- 给账号解析、模板写入、记录删除、配置/安装器、队列和发布写接口增加统一认证/授权。
- 校准 Electron `file://` 生产 origin 与 FastAPI CORS allowlist。
- 对外部 URL 打开策略、下载目录和 object key 再做 allowlist/路径边界审计。

关键源码：`tms-backend/api/automation_storage_api.py:182-258`、`tms-backend/utils/credential_crypto.py`、`tms-backend/main.py:47-80`、`tms-electron-app/package.json:179-193`、`automation-launcher/server.js`。

## 35. 一致性与可维护性风险

| 优先级 | 问题 | 建议 |
|---|---|---|
| P0 | Ticket 默认路径与业务 PPT 定义不同 | 业务确认 OData 快速路径是否允许；若不允许，前端默认传 detailFirst 并补完整 checkpoint |
| P0 | Dispatch 与样品自动化入口命名容易混淆 | 文档和 UI 说明区分 `packing-list-dispatch-automation` 与 `dispatch-automation`，新增业务只改对应独立目录 |
| P1 | Shipping 与 Dispatch 都用 3003 | 注册表分配唯一端口，或由 Launcher 明确互斥并在 UI 显示 |
| P1 | 34 项前端目录与 DB seed 不一致风险 | 建立单一模块主数据源和自动一致性测试 |
| P1 | 自动化目录路由与兼容显式路由重复注册、无 404 | 去重显式/目录路由并增加 NotFound |
| P1 | 三套模板源并存 | 为每个模块声明 source-of-truth、版本、SHA 和回滚规则 |
| P1 | Ticket LangGraph 未接、后端缺 batch create | 完成 create→attempt→checkpoint→resume→interrupt 全链 |
| P2 | Queue 有适配器无消费者 | 要么接真实 worker，要么明确标为预留基础设施 |
| P2 | adidas item 去重和失败恢复不完整 | 用 collectedIds 做逐 item 去重；Excel 失败时恢复 pending batch |
| P2 | CI 不跑真实浏览器 smoke | 为关键页面建立受控环境的 selector/登录后 smoke，避免仅脚本测试 |

## 36. 旧文档与当前源码不一致

1. **Shipping 动作**：当前 VENT=`Assign Equipment ID`，YUEN TAI+XO=`Remove/Change Equipment ID`；旧报告曾写反。
2. **数据库**：旧说明写 7 表，当前 DDL 为 10 表，且 `release_announcements` 仍存在。
3. **后端端口**：文档常写 8000；Electron 在 8000–8005 选择，而直接运行脚本默认 18740。
4. **Hybrid**：旧说明称共享读取默认远程，当前 `.env.hybrid` 默认开关并不必然启用远程 defaults。
5. **版本**：工作区为 `.49`，部分 release manifest 仍为 `.46`，不能等同服务器已发布事实。
6. **Dispatch**：场景模型显示 online，工作流明确 `automationImplemented:false`。
7. **工程路线图**：部分模块仍被写成“下一阶段”，但当前已存在真实 Pydantic schema/页面/API。
8. **Jane 页面**：Jane SAP/Jane InforNexus 是场景聚合壳，不是空占位，也不是新的独立执行器。

## 37. 建议的验收优先顺序

1. 先验收安全基线：统一认证、凭据/API 权限、secret 移出安装包。
2. 再验收核心自动化：SAP PO Decision、Ticket 逐票定义、VENT/YUEN TAI+XO、TC INV、Packing checkpoint。
3. 再验收自动化幂等：Apply/Save 前后重试边界、Case/NO checkpoint、浏览器崩溃恢复、失败行重跑。
4. 再验收 Excel 财务和核对边界：Turnover 重建、内销排除行、iPlex 非法值、OUTBOUND 问题表。
5. 统一模块目录/DB seed/模板中心/发布版本四类主数据。
6. 最后补立项缺口：aTP 报告、TP 转 BOM、BOM 网页上传、PO Tax、交期批量修改和完整 Dispatch。

## 38. 关键源码索引

| 主题 | 主要位置 |
|---|---|
| 32 模块目录 | `tms-frontend/src/domain/moduleCatalog.ts` |
| 路由 | `tms-frontend/src/app/router.ts` |
| 自动化场景模型 | `tms-frontend/src/pages/web-automation/webAutomationModel.ts` |
| 后端总入口 | `tms-backend/main.py` |
| Excel/PDF 业务 | `tms-backend/modules/` |
| 后端 API | `tms-backend/api/` |
| MySQL DDL/记录 | `tms-backend/utils/mysql_store.py` |
| MinIO | `tms-backend/utils/minio_storage.py` |
| 普通处理历史 | `tms-backend/utils/excel_result_history.py`、`api/process_history_api.py` |
| Electron | `tms-electron-app/main-simple.js`、`preload.js` |
| Launcher | `tms-electron-app/automation-launcher/` |
| 自动化注册 | `tms-electron-app/automation-apps/registry.json` |
| Infor Nexus 正式执行器 | `tms-electron-app/automation-apps/shipping-automation-demo/` |
| SAP/Ticket 执行器 | `tms-electron-app/automation-apps/microsoft-login-n8n-demo/` |
| 实验 Console | `tms-electron-app/automation-apps/playwright-console/` |
| adidas Collector | `tms-electron-app/adidas-materials-main.js`、`adidas-materials-preload.js` |
| 工程入口/检查 | `package.json`、`docs/engineering-entrypoints.md` |
| 自动化标准 | `docs/browser-automation-module-standards.md` |

---

# 第五部分　总：全项目脑图

```mermaid
mindmap
  root((TOS 全项目功能设计))
    平台架构
      Vue3 管理端
        34 个目录模块
        22 个生产
        12 个验证
        发布记录与处理历史
      FastAPI 后端
        Excel PDF OCR
        自动化存储 API
        系统配置与下载
        任务队列基础设施
      Electron 桌面端
        本机后端拉起
        更新与安装器
        诊断与 IPC
      Automation Launcher
        应用启停与代理
        模块同步与热更新
        取消与状态
      数据存储
        MySQL 十表
        MinIO 文件
        本地回退
        Fernet 凭据密文
    Excel 与 PDF
      Jessica
        Invoice 核对 生产
        TC INV 生成模板 生产
        Packing GD 检测 生产
        产地证核对 验证
      Sophia Tina
        多源报表合并 生产
        Price 与 Factory 匹配
        Pivot Chart Slicer
      Jane
        成品表 生产
        BOM 汇总 生产
        PRODUCTION 核对 生产
        OUTBOUND 核对 生产
      Eric Jason
        Eric Final Data 验证
        Eric Reconcile 页面未暴露
        iPlex 双表 验证
        Jason Result Set 验证
        Jason PDF 重排 生产
      Lucia
        内销对账 验证
        Turnover 重建 验证
      通用映射
        Inspect 表头
        字段映射
        模板样式复制
      公共能力
        输入备份
        结果归档
        人员处理历史
        模板中心
    浏览器自动化
      SAP BTP
        Microsoft 登录
        Task Center
        PO Decision
          Case checkpoint
          Claim 与 Open in App
          Resolved 或 Reject
          Case Save
        Ticket Owner
          默认 OData 快速路径
          详情 fallback
          Factory Price 补全
          PPT 定义差距
      Infor Nexus
        VENT 生产
          Assign Equipment ID
          Create Shipment
          可选 Preview PDF
        YUEN TAI 与 XO 生产
          Remove Change Equipment ID
          Create Shipment
          Origin Declaration
          强制 Preview PDF
        TC INV 生产
          PODD
          ZADD ZDOC ZEQS
          Preview Validate PDF
        XO TC INV 生产
          SOR
          ZEQS 或 No Charge
          Preview Validate PDF
        Invoice 下载 生产
          HTTP request first
          浏览器仅辅助登录
        Packing List 验证
          PO NO 分组
          Approve
          PDF
          LangGraph checkpoint
        Released Unreleased 生产
          自动填表
          人工 Save
        Auto Add 生产
          Excel B 列 ID
          Search Check Add
        Dispatch 验证
          仅登录与主页
          业务未实现
      adidas Materials 生产
        外部 Edge Chrome
        CDP 接口捕获
        自动翻页
        分批 JSON CSV XLSX
        本地恢复
      Playwright Console 实验
        SAP Decision 可用
        Shipment Scan 禁用
        Invoice Adjustments 禁用
        两个 Workflow 无配置
      仅声明场景
        InforNexus Sync
        Email Report
        Form Auto Fill
    运营管理
      首页看板
      自动化执行记录
      自动化模板管理
      Excel 处理历史
      账号档案
      批次与检查点
      发布公告
      系统设置
      安装器下载
    立项缺口与重点风险
      功能缺口
        aTP 报告上传
        TP 转 BOM
        BOM 网页上传
        PO Tax
        交期批量修改
        完整 Dispatch
      安全
        统一认证与角色
        API 鉴权
        Secret 移出源码安装包
      一致性
        目录与 DB Seed
        三套模板源
        文档与源码
        工作区与发布版本
      自动化可靠性
        幂等边界
        断点恢复
        真实浏览器 Smoke
```

## 39. 总结

TOS 当前已经具备“桌面运行平台 + 15 类 Excel/PDF 处理 + 多套正式浏览器自动化 + 记录/模板/版本/安装器运维”的完整产品骨架。最成熟的自动化链路是 SAP PO Decision、VENT/YUEN TAI+XO、TC INV 和 Packing List；最需要澄清或补齐的是 Ticket 默认路径、人工 Save 的 Bulk、未实现的 Dispatch、实验 Console 以及尚未交付的五项立项功能。下一阶段不宜继续只增加入口，应优先完成统一认证、secret 治理、主数据一致性、模板权威源和端到端可恢复验收。

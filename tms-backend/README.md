# tms-backend

`tms-backend` 是 TOS 当前维护的 Python FastAPI 后端源码，负责业务文件处理、自动化存储、系统配置下载和版本更新记录接口。

## Entry Point

```text
main.py
```

默认本地服务地址：

```text
http://127.0.0.1:8000
```

## Commands

```powershell
python -m unittest discover -s tests -t . -v
python -m compileall .
```

上述 unittest 入口会加载 `tests/__init__.py` 并通过兼容开关禁用处理历史主归档，普通本地测试不需要本机 MinIO。新环境统一使用 `TOS_PROCESS_HISTORY_ARCHIVE_MODE=disabled|local|remote`：桌面和普通本地默认 `disabled`，服务器显式 `local`，Hybrid 只有 writer 三元组完整时使用 `remote`。

普通本地、桌面和 unittest 环境默认不启用业务上传备份，不会连接本机 MinIO/MySQL。服务器必须在私有环境中显式设置 `TOS_EXCEL_UPLOAD_BACKUP_ENABLED=true`；该兼容变量同时控制共享处理链路中的 Excel/PDF 源文件本地备份。备份失败不阻断当前业务处理，服务器部署门禁会拒绝缺少该配置的 Compose。

日常工程检查优先从仓库根目录运行：

```powershell
npm run check:backend
```

## Modules

| Area | API router | Processing / storage module |
| --- | --- | --- |
| Jessca | `api/jessca_api.py` | `modules/jessca_module.py` |
| TOS Agent | `api/tos_agent_api.py` (`/api/agent/*`) | `modules/tos_agent/` |
| Jessca TC INV Template | `api/jessca_api.py` | `modules/jessca_tc_inv_template_module.py` |
| Jessca Packing Goods Description Check | `api/jessca_packing_goods_description_api.py` | `modules/jessca_packing_goods_description_module.py` |
| Sophia/Tina | `api/sophia_tina_api.py` | `modules/sophia_tina_module.py` |
| OC Master Data | `api/oc_master_data_api.py` | `modules/oc_master_data_module.py`, `utils/oc_store.py` |
| OC Available | `api/oc_available_api.py` | `modules/oc_available_module.py`, `utils/oc_store.py` |
| Delay Report | `api/delay_report_api.py` | `modules/delay_report_module.py`, `utils/delay_report_store.py` |
| Jane | `api/jane_api.py` | `modules/jane_module.py`, `modules/jane_workbook_compare_module.py` |
| Jane Finished Goods Merge | `api/jane_finished_goods_merge_api.py` | `modules/jane_finished_goods_merge_module.py`, `modules/jane_workbook_compare_module.py` |
| Jane BOM Summary | `api/jane_bom_summary_api.py` | `modules/jane_bom_summary_module.py` |
| Jane PRODUCTION Compare | `api/jane_bom_compare_api.py` | `modules/jane_bom_compare_module.py` |
| Jane Outbound Compare | `api/jane_outbound_compare_api.py` | `modules/jane_outbound_compare_module.py` |
| Eric | `api/eric_api.py` | `modules/eric_module.py`（兼容门面）、`modules/eric_workbook_utils.py`、`modules/eric_source_processing.py`、`modules/eric_ytic_parser.py`、`modules/eric_reconciliation.py` |
| Jason PDF Reorder | `api/it_invoice_pdf_reorder_api.py` | `modules/it_invoice_pdf_reorder_module.py` |
| Jason Result Set Excel | `api/jason_result_set_excel_api.py` | `modules/jason_result_set_excel_module.py` |
| Draft & Packing List Compare | `api/draft_packing_compare_api.py` | `modules/draft_packing_compare_module.py` |
| iPlex Dual Table Compare | `api/iplex_dual_table_compare_api.py` | `modules/iplex_dual_table_compare_module.py` |
| Generic Excel Template Mapper | `api/excel_template_mapper_api.py` | `modules/excel_template_mapper_module.py` |
| TMS Finance Internal Reconciliation | `api/tms_finance_internal_reconciliation_api.py` | `modules/tms_finance_internal_reconciliation_module.py` |
| TMS Finance Work Sales | `api/tms_finance_work_sales_api.py` | `modules/tms_finance_work_sales_module.py` |
| Automation Storage | `api/automation_storage_api.py` | `utils/mysql_store.py`, `utils/minio_storage.py` |
| Process History | `api/process_history_api.py` | `utils/process_history_outbox.py`, `utils/excel_result_history.py`, `utils/mysql_store.py`, `utils/minio_storage.py` |
| Download Center | `modules/download_center_service/api.py` | `modules/download_center_service/service.py`, `modules/download_center_service/repository.py`, `modules/download_center_service/cleanup_worker.py`, `modules/download_center_service/retention_worker.py` |
| Inspection Report Storage | `api/inspection_report_storage_api.py` | `modules/inspection_report_storage_module.py` |
| Packing List Dispatch Storage | `api/packing_list_dispatch_storage_api.py` | `modules/packing_list_dispatch_storage_module.py` |
| Sample Automation PDF | `api/sample_automation_pdf_api.py` | `modules/sample_automation_pdf_module.py` |
| Shipping PDF Reconciliation | `api/shipping_pdf_reconciliation_api.py` | `modules/shipping_pdf_reconciliation_module.py` |
| Task Queue | `api/task_queue_api.py` | `utils/task_queue.py` |
| Ticket Owner Scheduler | `api/ticket_owner_scheduler_api.py` | `utils/ticket_owner_schedule_store.py`, `utils/mysql_store.py`, `utils/minio_storage.py` |
| System Config / Downloads | `api/system_config_api.py` | `utils/settings.py`, `utils/minio_storage.py`, `utils/automation_module_manifest.py` |
| Release Updates | `api/release_updates_api.py` | `utils/mysql_store.py` |

## TOS Agent 运行与本地专项验证

日常 Vite、Electron 和服务器网页客户端统一使用已配置的服务器 Agent runtime。本模块自身继续默认关闭；服务器部署或本地专项验证都必须在对应私有环境启用。默认 Provider 仍为 Ollama；服务器必须显式选择 OpenAI-compatible Provider，当前模型 ID 为 `qwen3.5:9b`。

| 环境变量 | 默认值 / 要求 | 说明 |
| --- | --- | --- |
| `TOS_AGENT_ENABLED` | `false` | 只有私有运行环境确认就绪后才设为 `true`。 |
| `TOS_AGENT_PROVIDER` | `ollama` | 可选 `ollama` 或 `openai-compatible`；服务器显式使用后者。 |
| `TOS_AGENT_BASE_URL` | Provider 私有基址 | Ollama 只接受服务根地址；OpenAI-compatible 可使用带路径前缀的基址。 |
| `TOS_AGENT_MODEL` | `qwen3.5:9b` | 健康检查要求模型服务返回完全相同的模型 ID。 |
| `TOS_AGENT_API_KEY` | 空 | OpenAI-compatible 服务需要认证时使用；不得提交或打印。 |

真实模型地址、API Key、账号、文件内容、场景清单和业务文件路径不得写入仓库或日志。关闭或移除 `TOS_AGENT_ENABLED` 后，该后端实例的 Agent API 固定按功能关闭处理，不创建运行资源，也不回退到其他服务。

模型聊天请求遇到瞬时 `ConnectError` 或 HTTP `502/503/504` 时会按 `0.25s`、`0.75s` 最多重试两次；超时、其他 HTTP 状态和模型协议错误不重试。持续故障仍使用固定脱敏错误结束当前 Run，不会重复执行业务工具。

`GET /api/agent/threads?limit=50` 仅返回最近会话的 `threadId`、`title`、`updatedAt` 和
`latestRunStatus`，不包含消息、附件、运行详情或确认凭据。

当前 `/api/agent/*` 契约包括：

- `POST /threads`、`GET /threads`、`GET /threads/{thread_id}`：创建、列出和恢复持续会话。
- `POST /threads/{thread_id}/messages`：提交自然语言消息及 Excel/PDF 附件并创建分析 Run。
- `GET /threads/{thread_id}/events`：通过 SSE 返回会话事件，支持 query cursor 和 `Last-Event-ID` 恢复。
- `POST /runs/{run_id}/confirmation-challenge`、`POST /runs/{run_id}/confirm`：为冻结计划签发一次性 challenge 并确认执行。
- `POST /runs/{run_id}/cancel`、`GET /artifacts/{artifact_id}/download`：取消当前 Run 和下载受控结果文件。

工具注册表只允许 `classify_business_files`、`inspect_excel_structure`、`inspect_pdf_document_type`、`preview_jessca_requirements` 四个只读工具，以及必须经过确认的 `execute_jessca_invoice_check`。模型只能选择和填充工具参数，不能直接调用 Jessca adapter 或绕过后端状态机产生业务副作用。附件只接受 `.xls`、`.xlsx`、`.xlsm`、`.pdf`，最多 20 个、单文件最大 20 MiB、单次提交最大 100 MiB；文件检查观测不得返回原始正文、内部路径或 traceback。

只有进行模型兼容性或 evaluator 专项验证时，才从仓库根目录启动本地 runtime：

```powershell
$env:TOS_AGENT_ENABLED='true'
npm run dev:backend:restart
npm run dev:frontend:local
# 浏览器访问 http://127.0.0.1:5174/#/agent
```

本地场景清单、业务文件和报告必须放在仓库外，或仓库内已被 Git ignore 覆盖的运行目录。
评估器每个场景先执行一次不计入指标的 warmup，再执行 `--runs` 次；它只分析到
`awaiting_confirmation` 或 `needs_input`，不会确认或执行工具：

```powershell
cd tms-backend
python scripts/evaluate_tos_agent.py --scenario-manifest <ignored-local-manifest.json> --runs 20 --output <ignored-local-report.json>
```

自动化回归：

```powershell
cd tms-backend
python -W error -m unittest tests.test_tos_agent_evaluator -v
python -W error -m unittest tests.test_tos_agent_store tests.test_tos_agent_config tests.test_tos_agent_ollama tests.test_tos_agent_openai_compatible tests.test_tos_agent_model_gateway_factory tests.test_tos_agent_file_intelligence tests.test_tos_agent_tool_registry tests.test_tos_agent_jessca_tool tests.test_tos_agent_orchestrator tests.test_tos_agent_service tests.test_tos_agent_api tests.test_tos_agent_evaluator tests.test_jessca_module -v
python -m compileall api/tos_agent_api.py modules/tos_agent scripts/evaluate_tos_agent.py
```

当前 validation 功能的回退方式是关闭 feature flag；不需要服务器或发行包操作。原 `/#/jessca`
与既有 `/api/jessca/*` 不受影响。

## API Compatibility

- Automation module hot updates use `/api/system/config/automation-modules` and `/api/system/config/automation-modules/{module_id}/download`; the manifest and zip packages are stored in MinIO under the downloads bucket.
- Jessca TC INV 生成 TMS Invoice 使用 `/api/jessca/tc-inv-template/process`，结果仍通过 `/api/jessca/download/{filename}` 下载。
- Jessca Packing List Goods Description 检测使用 `/api/jessca/packing-goods-description-check/process` 和 `/api/jessca/packing-goods-description-check/download/{filename}`。
- Jane 成品表合并使用 `/api/jane-finished-goods-merge/process` 和 `/api/jane-finished-goods-merge/download/{filename}`，处理历史 module id 为 `excel-jane-finished-goods-merge`。成品表生成和合并的上传字段、API 响应及下载 URL 保持不变；两种流程只在最终工作簿中新增或覆盖 `PO_Text_Compare` 和 `Details_Compare`。
- Jason 的 canonical API prefix 是 `/api/jason/pdf-reorder/*`。
- 旧 `/api/it-invoice-pdf-reorder/*` 和 legacy `/api/preview-invoice`、`/api/preview-po`、`/api/extract-numbers`、`/api/process` 继续保留兼容。
- Jason Result Set Excel 的 API prefix 是 `/api/jason/result-set-excel/*`。
- 通用 Excel 处理 API prefix 是 `/api/excel-template-mapper/*`。默认智能模式通过 `POST /detect` 轻量读取 Sheet 和前 12 行、返回五个业务候选及文件角色；用户确认后通过 `POST /dispatch` 调用现有 Sophia/Tina、Jason Result Set、Lucia 内销对账、Lucia Work Sales 或 Jane Outbound 处理模块。检测文件只在会话内保存，`DELETE /detections/{detection_id}` 可主动清理，会话默认 30 分钟过期。
- 原模板映射能力继续兼容：`POST /inspect`、`POST /process` 和 `/download/{filename}` 的请求参数、下载路径及 module id `excel-template-mapper-test` 不变。智能分发的源文件和结果文件先进入本地持久化 Outbox，再由单 Worker 后台归档；`POST /dispatch` 不等待远程 MinIO/MySQL。归档和本地处理历史使用所确认的真实业务 module id，不合并或重写现有业务模块。
- 模板映射源文件支持 `.xls/.xlsx/.xlsm`；模板文件只支持 `.xlsx/.xlsm`。`.xlsm` 结果保留 VBA 项目，但带 VBA 数字签名或 ActiveX 的模板会在写入前拒绝。
- 模板映射默认替换所映射目标列的数据区；未映射列和其他 Sheet 不改写。`/inspect` 可选 `workbook_role=source|template`，`/process` 响应可增量返回 `template_warnings`，现有请求字段和下载路径保持兼容。
- 系统配置下载接口包含自动化助手、TOS 轻量在线安装器、完整安装包、payload 和 PO 自动下载模板下载路径，例如 `/api/system/config/tos-desktop/download`、`/api/system/config/tos-desktop-full/download` 与 `/api/system/config/po-auto-download/template/download`。
- `/api/process-history/*` 提供 Excel/PDF 处理历史、持久 Outbox 状态/readiness、幂等结果归档、失败记录和历史下载。共享模块只同步写 Outbox 后立即返回；Worker 的 local 模式写本站 MinIO/MySQL，remote 模式调用 `/result-files` / `/failures`，配置或存储故障不改变当前业务结果。旧模块 `/download/{filename}` 继续兼容。
- `/api/download-center/*` 统一读取 `tos_activity_records` 和 `tos_activity_files`，同时展示 Excel 处理与浏览器自动化的全部执行记录，并只在文件视图展示已写入 MinIO/对象存储的可下载文件。自动化创建、完成和断点续跑仍使用原写入接口，不复制历史数据。
- `/api/download-center/retention/*` 提供管理员保留策略、到期预览和立即执行接口。保留期扫描只清理终态记录，先事务写入墓碑与 `tos_object_cleanup_jobs`，再由对象清理 Worker 删除 MinIO；详细上线和运维规则见 `docs/download-center-retention.md`。
- 验货报告下载、Packing List Dispatch 和样品自动化的文件归档分别由 `inspection_report_storage_api.py`、`packing_list_dispatch_storage_api.py` 和 `sample_automation_pdf_api.py` 支撑；这些接口只承接对应自动化模块的运行产物，不替代通用 Excel 处理历史。
- VENT 与 YUEN TAI+XO 的 PDF 结果核对使用 `/api/shipping-pdf-reconciliation/process`。该接口独立读取源 Excel 和已下载 PDF，按 Invoice Number 汇总 QTY/cartons、检查 Shipment Number 与日期，并生成核对结果 Excel；它不参与原浏览器自动化的页面步骤或成败判定。
- `task_queue_api.py` 与 `ticket_owner_scheduler_api.py` 承接本地/服务器任务队列和 Ticket Owner 定时统计辅助能力；修改时必须同步核对对应前端调用、scheduler 配置和数据库写入边界。
- `/api/release-updates` 提供版本更新记录读取和部署同步写入；响应顶层 `version` 始终是当前后端 `APP_VERSION`，不得由历史记录排序或最大版本推导。服务器 MySQL `tos_release_records` 是记录主源，本地默认 seed `data/release_updates_seed.json` 需要通过 `npm run release:updates:pull` 与 `tms-frontend/src/shared/version/releaseHistory.json` 保持一致。
- 自动化凭据接口 `/api/automation/credentials/{automation_id}` 负责保存 Infor Nexus 等登录凭据；`po-auto-download/default` 使用同一张 `tos_login_accounts` 表，前端只回显账号，执行时通过 resolve 接口取加密密码。
- OC 主数据 API prefix 是 `/api/oc-master-data/*`，覆盖工厂主数据、All Styles 和 Factory OC 的 CRUD、两代事务型批量保存契约、工厂字典、多选筛选项、汇总、`.xlsx` 导入、模板及导出；All Styles 的 FC Month 与 FC Qty (pcs) 可同时为空。OC 计算 API prefix 是 `/api/oc-available/*`，覆盖 Release 快照导入、Season/Pack 筛选、矩阵计算、Y/N 单格与批量覆盖、revision 和明细/汇总导出。
- Delay Report API prefix 是 `/api/delay-reports/*`，覆盖长期台账查询、事务型批量保存、筛选项、导出、Excel 检查/预览/提交和映射方案管理；上传会话使用临时不透明 token，提交前必须先完成无错误预览。

## Jane 成品表共享核对

- `modules/jane_workbook_compare_module.py` 同时服务成品表生成与成品表合并。生成流程以用户上传文件的 `Result Set` 为来源，合并流程以原成品表和新下单部分表的全部款号明细为来源。
- 明细按规范化后的 `PO Number + PO Line Item #` 唯一键逐行比较，不做数量汇总匹配；Sheet 名称作为 `Working Sheet` 字段参与核对，但不属于唯一键。
- 每次处理先删除旧同名核对 Sheet，再覆盖生成唯一一份 `PO_Text_Compare` 和 `Details_Compare`。状态包括 `OK`、`DIFFERENT`、`MISSING_IN_SOURCE`、`MISSING_IN_OUTPUT`、`DUPLICATE_KEY`。
- `Details_Compare` 按可见业务字段生成 `Source - <字段名>` / `Generated - <字段名>` 成对列。字段差异只标记对应值单元格，缺失或重复键只标记唯一键、状态和备注等关键诊断单元格，不整行着色。
- 核对异常只进入结果工作簿和统计日志，不阻断主业务结果生成。`Summary`、`Sheet1`、`错误信息`、`PO_Text_Compare`、`Details_Compare` 都不参与款号明细提取，带旧核对 Sheet 的工作簿可以继续作为下一次合并输入。
- 专项验证命令：`python -m unittest tests.test_jane_workbook_compare_module tests.test_jane_module tests.test_jane_finished_goods_merge_module tests.test_jane_finished_goods_merge_api -v`。

## Delay Report

- `Delay 汇总表` 的 24 个固定目标字段由 `modules/delay_report_module.py` 统一定义；`PO Number` 必填，PO、Working Number 等标识按文本保存，避免丢失前导零。
- 导入支持用户显式选择 Sheet、表头行和字段映射；用户选择优先于自动建议。同一来源列不可映射到多个目标字段。
- 重复处理支持 `append`、`update`、`skip`。`update` 与 `skip` 必须选择已映射的匹配字段，并在单事务内写入；数据库不强制业务唯一键。
- LPD/PODD Detail Reason 与 DRC 代码联动，Supplier Confirmed 仅允许 `Yes`、`No`、`Null`。公式单元格没有可读取缓存值时，预览会返回行级错误，不静默导入空值。
- 专项验证命令：`python -m unittest tests.test_delay_report_module tests.test_delay_report_store tests.test_delay_report_api -v`。

## OC Available

- 工厂主数据接口为 `GET/POST /api/oc-master-data/factories`、`PUT /api/oc-master-data/factories/{factory_code}` 和 `PATCH /api/oc-master-data/factories/{factory_code}/status`。工厂代码创建后不可修改；停用会阻止新建、Excel 导入或把其他记录改到该工厂，但原本属于该工厂的历史记录仍可保持工厂代码不变并修改其他字段。停用不删除历史记录。初始工厂为 `1L8006 - DDSLT`、`1L8012 - VENT`、`3LP001 - XO`。
- `GET /api/oc-master-data/filter-options` 返回 All Styles 与 Factory OC 中实际存在、且工厂仍为 active 的 `factories`、`seasons`、`packs`、`months`、`merchs`。列表查询支持重复 query 参数传递多选值，同时保留旧单值参数；文本搜索为大小写不敏感的部分匹配。
- `POST /api/oc-master-data/all-styles/batch` 和 `POST /api/oc-master-data/factory-capacities/batch` 接收 `creates`、`updates`、`deletes`，单次合计最多 1000 条。更新和删除必须携带 `expected_updated_at`；任一记录冲突时返回 409，整批事务回滚。成功响应包含 `created`、`updated`、`deleted` 和最新 `revision`。
- All Styles 与 Factory OC 的单条更新、批量更新和 Excel upsert 都会让已有记录的 `updated_at` 严格递增，保证同一秒内的连续写入也能被乐观锁识别。主数据 Excel 导入通过 `(import_type, source_file_sha256)` 唯一键原子认领批次；并发重复导入返回已完成批次，不提前锁 revision。
- `PUT /api/oc-available/status-overrides/batch` 接收 1 到 1000 个唯一的 `Factory Code + Month + Pack` 单元格；`status` 为 `Y`/`N` 时 upsert，为 `null` 时删除人工覆盖并恢复计算值。整批只提交一次事务并递增一次 revision。旧单格接口 `PUT /api/oc-available/status-overrides` 继续兼容。
- `GET /api/oc-master-data/revision` 返回存储层的 `revision`、`updated_at`；`GET /api/oc-available/revision` 对页面返回 `revision`、`timestamp`。Factories、All Styles、Factory OC、有效 Release 快照导入和 Y/N 覆盖成功写入时，都在同一事务内递增 revision；重复 Release 文件的 no-op 不递增。
- All Styles 新模板表头为：`Pack`、`Season`、`Working Number`、`Factory Code`、`Factory`、`Merch`、`FC Month`、`FC Quantity (pcs)`；导入继续兼容 `FC Quantity (Pieces)` 和 `FC Quantity`。
- Factory OC 新模板表头为：`Factory Code`、`Factory`、`Month`、`OC (pcs)`；导入继续兼容 `OC (Pieces)`、`OC` 和 `Capacity`。Factory OC 的 Month 与 OC 必填，OC 必须为非负数。
- All Styles 的 `FC Month` 与 `FC Quantity` 必须同时填写或同时为空；同空记录可以保存，不贡献 Forecast 或 Planned 数量，但仍提供 Season、实际 Pack 和 Working Number 归属以映射 Release Existing，半空请求会被拒绝。
- Release 的 Working Number 归属先使用目标年度全部完整 Forecast 与 FC 双空记录计算，再应用 Factory、Season、Pack、Month 页面筛选；筛选不会把全局歧义误判为唯一归属。Existing 的月份始终取 Release `PODD`，不取 Forecast 月份。
- Release 必需表头为 `Working Number`、`Order Quantity (Pieces)`、`PODD`，旧 `Order Quantity` 表头继续兼容；每次成功导入作为当前完整快照，旧批次保留但不参与计算。
- `Season` 与实际 `Pack` 是不同维度：一个 Season 可包含多个 Pack，`SS26`、`FW26`、`SS27` 等值只作为 Season；`/api/oc-available/filters` 的 Pack 项携带所属 Season，矩阵动态列只使用数据库中所选 Season 下的实际 Pack。
- Factory OC、All Styles FC Quantity 和 Release Order Quantity 的输入、数据库值及计算 API 均以件（pcs）为单位并使用 `Decimal` 精确值；OC Available 页面和明细/汇总 Excel 导出转换为千件，标识为 `Unit: K`，最多保留三位小数。
- `OC Available = OC - Existing Order Quantity - Planned Total Order`；部分下单的 Planned Quantity 为 `max(FC Quantity - Existing Order Quantity, 0)`，人工 `Y/N` 覆盖优先。
- OC Available 默认按 Factory Code ASC、Month ASC 排序；自定义排序与导出使用同一查询。明细表头使用 `OC`、`Existing Order Qtty`、`Planned Total Order`、`OC available`，汇总 Factories 返回实际 `code - name` 列表。
- 专项验证命令：`python -m unittest tests.test_oc_schema tests.test_oc_schemas tests.test_oc_master_data_module tests.test_oc_available_module tests.test_oc_store_contract tests.test_oc_master_data_api tests.test_oc_available_api -v`。

## 通用 Excel 智能归档

- Outbox 位于 `TMS_BACKEND_DATA_DIR/excel-smart-archive-outbox/jobs/`。源文件在业务执行前暂存，结果文件生成后暂存；硬链接不可用时自动回退复制。未完成任务保留并在后端重启后继续处理，完成任务删除 payload，只保留 manifest 7 天。
- `TOS_EXCEL_SMART_ARCHIVE_MODE=local|remote` 选择归档目标。公司服务器和北京服务器使用 `local`，分别写入本站 MinIO/MySQL；本地后端或 Electron 使用 `remote`，只连接所属站点服务器，不跨站点回退。
- `remote` 模式通过 `TOS_EXCEL_SMART_ARCHIVE_BASE_URL`、`TOS_EXCEL_SMART_ARCHIVE_WRITER_ID` 和 `TOS_EXCEL_SMART_ARCHIVE_TOKEN` 配置目标。缺少任一配置时任务进入 `waiting_config`，不会尝试连接本机 MinIO。Writer id 与 token SHA-256 必须匹配目标服务器 `TOS_PROCESS_HISTORY_WRITER_BINDINGS_JSON` 中的固定租户/服务账号绑定；remote 上传不转发当前终端用户范围，原始 token 只能通过环境变量或已忽略的私有配置注入。
- `TOS_EXCEL_SMART_OUTBOX_MAX_BYTES` 控制未完成 payload 的逻辑容量上限，默认 `10737418240`（10 GiB）。容量不足只产生归档警告，不阻断当前结果下载。
- `GET /api/excel-template-mapper/archive-jobs/{request_id}` 查询归档状态；`POST /api/excel-template-mapper/archive-jobs/{request_id}/retry` 手工重试未完成任务。当前结果始终保留 `/api/excel-template-mapper/download/{filename}` 兜底下载路径。

## 处理文件跨站镜像

- 共享 Excel/PDF 处理链路的源文件和结果可以额外镜像到另一台 TOS 服务器。主站本地 MinIO/MySQL 归档与下载路径保持不变，镜像只做第二份异步副本。
- 镜像 Outbox 位于 `TMS_BACKEND_DATA_DIR/process-artifact-mirror-outbox/jobs/`，支持 `.xls`、`.xlsx`、`.xlsm`、`.pdf`。任务先硬链接或复制到持久目录，再由单 Worker 上传；网络故障自动重试，后端重启后恢复，镜像失败不阻断本次处理。
- 发送端私有环境设置 `TOS_PROCESS_ARTIFACT_MIRROR_ENABLED=true`、`TOS_PROCESS_ARTIFACT_MIRROR_BASE_URL=<target-backend-base-url>`、`TOS_PROCESS_ARTIFACT_MIRROR_WRITER_ID=<assigned-writer-id>` 和 `TOS_PROCESS_ARTIFACT_MIRROR_TOKEN=<target-write-token>`。目标 writer id 与 token SHA-256 必须存在于接收端 `TOS_PROCESS_HISTORY_WRITER_BINDINGS_JSON`。
- `TOS_PROCESS_ARTIFACT_MIRROR_OUTBOX_MAX_BYTES` 控制未完成镜像 payload 的逻辑容量上限，默认 10 GiB。启用镜像但缺少目标地址、writer id 或 token 时，任务保留为 `waiting_config`，部署门禁会拒绝该不完整配置。
- 接收端 `/api/process-history/source-files` 接受 Excel/PDF 源文件并写入 `tos-upload-backups`，`/api/process-history/result-files` 写入 `tos-results`；两类索引都写入 MySQL。发送端不会把 Outbox 中的终端用户范围发往接收端，真正写入范围来自服务器 writer 绑定；旧客户端若仍携带请求体租户/账号，接收端只做一致性校验。Outbox manifest 不保存 token、Cookie、权限或原文件路径。
- 该 Outbox 当前覆盖接入共享上传/结果历史工具的业务处理模块。浏览器自动化运行产物仍走 automation storage 的本站持久化链路；跨站复制应通过受控对象存储复制或单独的自动化归档任务实施，不能误称已由本 Outbox 覆盖。

## Excel 表头定位与诊断

- 固定业务模板模块优先复用 `utils/excel_header_detection.py`，统一处理首尾空白、换行、NBSP、多空格和大小写差异。
- 这类模块可以按“首选 Sheet、active Sheet、其他可见 Sheet、hidden Sheet 兜底”的顺序扫描候选 Sheet，并在失败时返回文件名、候选 Sheet、缺失字段和最接近候选。
- 用户显式配置 Sheet、表头行或字段映射的工具只增强错误信息，不自动切换用户选择。

## 版本接口口径

- TOS 产品版本以 `app-version.json`、`app_version.APP_VERSION`、Gitea TOS `v*` tag 和 release manifest 为同一产品版本链路。
- `/api/release-updates` 的 `records[*].version` 可以属于 TOS 产品、automation helper 或具体 automation module；这些记录是历史时间线，不是当前产品版本源。
- 模块热更新版本允许高于当前 TOS 产品版本。例如某 module 记录为 `1.0.0-beta.3.61` 时，若 `APP_VERSION` 为 `1.0.0-beta.3.56`，接口顶层仍返回 `1.0.0-beta.3.56`。
- 修改产品版本或版本接口后，运行 `python -m unittest tests.test_app_version tests.test_release_updates_api -v`，重启后端，再从仓库根目录运行 `npm run check:backend-version`。本地后端不是默认端口时传入完整 URL。

## Engineering Notes

- 保持现有 FastAPI path、method、form field、下载 URL 和 JSON 字段兼容，除非任务明确要求 breaking change。
- Jason 模块已先行补充 Pydantic response models；其他高频模块按工程化路线图逐步 schema 化。
- Excel 业务模块治理按模块推进；Sophia/Tina、Jessca 主流程、Jane 主流程和 Eric 已完成首轮拆分与关键中文注释补强，后续继续处理其他模块时仍保持 API、下载 URL 和历史 module id 兼容。
- 文件上传和下载路径必须继续使用现有 basename、扩展名和目录边界校验工具，避免路径遍历。
- CORS 默认只允许本地前端来源 `http://127.0.0.1:5174` 和 `http://localhost:5174`；服务器或特殊部署通过 `TMS_CORS_ALLOW_ORIGINS` 显式配置允许来源。不要恢复 `allow_origins=["*"]` + `allow_credentials=True`。

## Code Standards

- 新增 Python 函数必须写参数和返回值类型提示；复杂返回结构优先使用已有 Pydantic schema、dataclass 或明确的 typed dict 形状，不用裸 `dict` 掩盖契约。
- API 层负责上传、下载、参数校验和响应封装；Excel/PDF 业务处理逻辑放在 `modules/`，公共存储、配置和历史结果能力放在 `utils/`。
- 不新增 `HTTPException(status_code=500, detail=str(e))` 这类内部异常直出。用户可见错误使用脱敏文案，内部细节写入项目已有日志、诊断字段或受控调试输出。
- 上传文件名、下载文件名、模板对象 key、临时路径和输出路径必须做 basename、扩展名和目录边界校验；不得信任前端传入的路径片段。
- 资源管理优先使用 `with`、临时目录上下文、显式关闭或项目已有 helper；处理 workbook、PDF、网络连接和临时文件时不得遗留句柄。
- 新增或修改 schema 时保持旧字段兼容，除非任务明确要求 breaking change；兼容字段删除前必须确认历史 Electron 包、前端页面和服务器部署无调用。
- 模块测试优先选择对应 `tests.test_xxx`、class 或 method；涉及导入边界、动态加载或跨模块工具时再补 `python -m compileall .`。

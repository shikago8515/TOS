# TOS 工程化收口路线图

本文档跟踪当前仓库中“功能可运行但工程化未完全收口”的部分。执行时按小任务推进，避免把前端重建、后端契约、安全和发布链路混在一次高风险改动里。

## 当前状态

- 基础工程入口已经存在：根目录 `npm run check:*`、Gitea 远端检查、服务器包 dry-run、Electron 包校验脚本。
- 第一阶段入口一致性已收口：`/web-automation` 作为真实模块入口接入模块目录、侧边栏、首页快捷入口和 Vue 页面组件。
- Jason / 发票 PDF 重排序已经完成前端源码化：真实 Vue 页面、typed API/model 层和 source guard 测试替代了 raw HTML + `new Function` 包装。
- Jason 已完成 canonical 前后端命名：`/#/jason/pdf-reorder` 和 `/api/jason/pdf-reorder/*` 是当前主入口；`it-invoice-pdf-reorder` 是历史兼容技术标识，只作为旧路由和旧 API alias 保留。
- Jason、Jessca TC INV Template、Jessca Packing Goods Description、`release-updates`、`system-config` 等接口已先行补齐 response schema，并纳入对应 API 或桌面后端契约测试；后续 schema 化应继续推广到其他高频业务接口。
- Excel 处理型前端页面已形成共享复用边界：页面壳、上传区、结果提示、历史下载入口和历史面板优先复用 `src/shared/ui/excel-process`、`FilePrecheckPanel`、`ProcessHistoryPanel`、`ResultSummary` 与 `shared/process`；页面内只保留业务字段、API 参数、结果摘要转换和历史 module id。
- Excel 后端首轮低风险治理已覆盖 Sophia/Tina、Jessca 主流程和 Jane 主流程：只拆模块内部 helper、补关键中文注释并保持 API、下载 URL、response schema 和历史 module id 兼容。
- Eric 已完成首轮模块拆分：`eric_module.py` 保持兼容门面，工作簿工具、Pack Size 源文件处理、YTIC 解析和核对输出已分离到对应内部模块。
- 前端已接入低侵入 ESLint 静态门禁，`check:quick` 与 `check:frontend` 会运行 `npm run lint`；Prettier 暂未引入，避免制造全仓格式化 diff。
- 日常开发验证已按风险分层：小范围前端/后端改动优先运行相关最小检查，发布、部署、CI/CD 和打包链路优先走专项检查；无法安全缩小范围时再使用 `npm run check:quick` 作为兜底门禁。
- 系统设置页已接入 TOS 轻量在线安装器和完整安装包下载链路；相关 MinIO 下载接口仍属于发布敏感链路。
- `recovered-frontend` 仍作为回退和视觉参考保留；没有移除或更改回退开关。

## 优先级

| Priority | Area | 目标 | 验收标准 |
| --- | --- | --- | --- |
| P0 | 前端入口一致性 | 已有页面源码必须有真实模块入口，不能落到 `RoutePlaceholder` | 模块目录、路由和首页入口一致；前端测试覆盖 `/web-automation` 主入口 |
| P1 | Jason / 发票 PDF 重排序源码化 | 将 raw HTML + `new Function` 包装迁移为 Vue 组件 | 已完成；页面状态、上传、预览、处理、下载流程与当前行为一致 |
| P1 | Jason 前后端 canonical 命名 | 新增 `/#/jason/pdf-reorder` 和 `/api/jason/pdf-reorder/*`，旧入口保留 alias | 已完成；新旧路由/API 均有契约测试；前端只调用 canonical API；旧下载 URL 继续可用 |
| P1 | Excel 前端复用 | Excel 处理型页面复用共享 page shell、toolbar、历史下载和结果摘要能力 | 已完成首轮；新页面或后续调整继续遵循共享组件边界，不能重新散落历史下载和上传逻辑 |
| P1 | Excel 后端模块拆分 | 按单模块拆分长函数、补关键注释，保持公开 API 和下载兼容 | Sophia/Tina、Jessca 主流程、Jane 主流程、Eric 已完成首轮；下一批按 Jason Result Set、Lucia Finance、iPlex、Excel Template Mapper 等模块逐个推进 |
| P1 | 后端 API schema 化 | 为高频业务接口逐步补 typed request/response models | Jason、Jessca TC INV Template、Jessca Packing Goods Description、`release-updates`、`system-config` 已完成；下一批优先继续收口 Jane、Eric、Draft/Packing、Finance 和仍未 schema 化的高频 Jessca 主流程 |
| P2 | 安全硬化 | 收紧桌面场景下的 CORS、外链打开和本地 executor token 管理 | Electron 外链使用 allowlist；CORS 使用本地 allowlist；executor token 从本机配置或安全存储读取；敏感配置不进入 Git 或发行包 |
| P2 | 发布验收自动化 | 补齐浏览器 smoke、Electron 启动和外部二进制供应链验证 | 发布前验证脚本能发现缺失外部资源、前端入口异常和关键页面加载失败 |
| P2 | 前端静态门禁 | 已接入低侵入 ESLint；Prettier 暂缓 | `npm run lint` 已纳入 `check:quick` 和 `check:frontend`；后续逐步收紧自动化响应类型相关规则 |
| P2 | 后端慢测试治理 | 优化或拆分 `test_file_security_utils.LegacyApiSecurityTests` 等耗时测试 | 保留安全覆盖，不删除关键断言；优先减少重复 setup 或单独标识 slow test，避免在可专项验证的场景反复运行整套 `check:quick` |

## 执行边界

- 每个任务单独分支、单独验证；不在一个提交里混合安全、重构、发布配置和 UI 行为。
- 不移除 `tms-electron-app/recovered-frontend/`，除非已有足够 burn-in 结论并同步更新 `copy-frontend.js`、文档和打包校验。
- 不删除 Jason 模块的旧 `it-invoice-pdf-reorder` API prefix 或 legacy router，直到确认没有旧前端、脚本或发布包仍在调用旧路径。
- 不把 `/api/system/config/*` 下载接口当作普通业务接口随手调整；自动化助手、TOS 轻量在线安装器、完整安装包和 payload 下载均属于发布敏感链路。
- 自动化重复副本治理单独立项，不能夹在普通前端复用或 Excel 后端重构里做；它牵涉 Electron 打包、执行器 registry、前端直连白名单和运行记录。
- 不把 `external-apps/infornexus` 二进制直接纳入 Git；后续应选择 Git LFS、release cache 或内部 artifact copy step。

## 建议实施顺序

1. 保持 P0 入口一致性和 Jason 已完成项的回归测试覆盖。
2. 继续按单模块推进 Excel 后端拆分，优先选择测试覆盖充分且边界清楚的 Jason Result Set、Lucia Finance、iPlex 和 Excel Template Mapper；每次只处理一个模块。
3. 推广后端 response schema 化和桌面后端契约测试，下一批优先 Jane、Eric、Draft/Packing、Finance 和仍未 schema 化的高频 Jessca 主流程。
4. 单独处理 Electron 外链 allowlist、CORS 本地 allowlist 和 executor token 配置化，补 secret hygiene 测试。
5. 自动化重复副本治理单独开任务，先核对 Electron 打包、执行器 registry、前端直连白名单和运行记录，再决定是否合并或保留物理副本。
6. 在发布脚本中增加可选 smoke 验证，覆盖 `/release-updates`、处理历史下载、TOS 桌面下载入口和关键业务页面，先本地跑通，再考虑纳入 Gitea 远端检查。
7. 单独优化后端慢测试，优先处理 `tms-backend/tests/test_file_security_utils.py` 中 legacy API security 覆盖的重复 setup；不得通过删除安全断言来缩短检查时间。

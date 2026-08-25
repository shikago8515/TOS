# 处理结果下载回退修复设计

## 目标

修复 Jane PRODUCTION 核对完成后“下载结果”返回“处理结果文件不存在或已被清理”的问题，同时保持历史结果的租户隔离和 MinIO 故障可见性。

## 已确认原因

- 当前结果按钮在响应包含 `result_download_path` 时优先调用历史归档下载接口。
- 历史归档下载会按当前登录用户的 tenant 查询 MySQL 记录；未绑定当前请求范围或归属配置不一致的记录会返回 404。
- 前端收到历史接口 404 后不会使用仍然存在的模块下载接口，因此本地/当前结果文件即使可用也无法下载。

## 方案

### 当前结果下载

`downloadCurrentProcessResult` 在 `outputFile` 存在时始终调用页面提供的 `legacyDownloadPath`。只有没有当前输出文件、但存在归档结果地址时，才使用历史归档下载地址。

这使“下载结果”和“下载历史结果”职责分离：前者下载本次处理实例的结果，后者下载 MinIO 中的持久化副本。历史接口的 404、503 或网络错误不会再阻断当前结果下载，也不会被错误吞掉。

### Jane 归档数据范围

Jane PRODUCTION 处理接口通过现有 `require_portal_data_scope` 获取可信请求范围，并将其传给 `archive_process_output_history`。共享归档函数新增可选 `data_scope` 参数，本地归档时继续向 `store_excel_result_history` 传递该范围。

- 本机 `local` identity mode 继续使用 `LEGACY_LOCAL_DATA_SCOPE`，保持桌面和本地开发兼容。
- 服务器网页请求使用 Nginx/FastAPI 已验证的 tenant/user 身份，归档记录可被同 tenant 的历史查询读取。
- 远程归档仍由 `TOS_PROCESS_HISTORY_SERVICE_*` 绑定的服务身份写入，不接受浏览器或请求体自报 tenant/user，避免越权。

## 错误处理

- 当前模块下载失败时原样展示对应错误，不伪装成历史归档错误。
- 历史下载 404 仍表示记录不存在、已清理或不在当前数据范围。
- MinIO 连接失败仍返回 503，不降级为其他文件，避免下载到错误结果。

## 测试与验收

- 前端新增失败用例：同时有 `outputFile` 和归档地址时必须使用模块下载接口。
- 前端保留用例：没有 `outputFile` 时可使用归档下载地址。
- 后端新增失败用例：Jane 处理成功后传给归档函数的 `data_scope` 必须是依赖注入的可信范围。
- 后端共享归档测试确认 `data_scope` 传递到本地存储；远程归档请求不新增 tenant/user 字段。
- 运行 Jane API/模块、Excel 历史归档、处理历史 API 和前端下载相关专项测试，并补充前端 `lint`、`typecheck`。

## 不做范围

- 不修改 MinIO/MySQL 凭据或生产私有环境变量。
- 不放宽历史下载的 tenant 隔离。
- 不改 Jane PRODUCTION 的 Excel 核对算法、输出格式或文件名契约。
- 不改其他业务模块的处理接口身份注入；共享的当前结果下载行为会自动覆盖使用该工具的页面。

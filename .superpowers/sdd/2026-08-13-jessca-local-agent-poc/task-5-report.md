# Task 5：Jessca 本地 Agent API 执行报告

## 实现范围

- 新增 `/api/agent/jessca` 类型化路由，并在 `main.py` 使用 `/api` 前缀注册；原有 `/api/jessca/*` 路由未改动。
- 新增运行编排服务：所有上传保存到 `<data_dir>/runs/<run_id>/inputs`，按生成的 input id 命名；规划、确认、取消和查询均使用 SQLite 状态机。
- 上传名经既有 `validate_upload_filename()` 校验，限制 Excel/PDF 类型、每文件 25 MiB、20 个发票和 20 个 TC INV PDF；计算 SHA-256 时采用有界分块读取。
- 模型调用前强制执行 `config.require_enabled()`；模型继续仅通过既有单个 `inspect_jessca_inputs` 工具读取脱敏元数据。
- 规划响应只在新建的 ready 确认挑战中返回一次性 token；查询和其他响应不包含 token 或本地路径。内部 `confirmed` 对外映射为 `running`。
- 确认使用 `planVersion` + token 原子消费，且仅允许固定 `jessca_invoice_check` 动作调用共享执行服务；结果文件必须位于本次运行的 `outputs` 目录后才会持久化，下载字段固定指向既有 Jessca 下载 API。
- 服务初始化时将遗留 `confirmed`/`running` 状态标记为失败，不自动重放执行，公开文案为“上次本地执行被中断，请创建新任务重试。”

## TDD 证据

- RED：新增 `test_jessca_agent_api` 时因 `api.jessca_agent_api` 不存在而导入失败。
- GREEN：实现路由、服务、公开 schema 与恢复状态后，生命周期、上传边界、确认重放、模型不可用和恢复测试通过。

## 验证

- `cd tms-backend && python -m unittest tests.test_jessca_agent_api tests.test_jessca_agent_ollama tests.test_jessca_agent_inspection tests.test_jessca_agent_planner tests.test_jessca_agent_store tests.test_jessca_execution_service tests.test_jessca_api_contract tests.test_jessca_module -v`：108 项通过。
- `cd tms-backend && python -m compileall api/jessca_agent_api.py modules/jessca_agent modules/jessca_execution_service.py`：通过。
- `git diff --check`：通过。

## 范围说明

- 未改动主代理维护的 `docs/superpowers/plans/2026-08-13-jessca-local-agent-poc.md`。
- 未执行 push、merge 或 rebase。

## Review round 1

### 修复内容

- 真实工厂先读取并执行 `config.require_enabled()`，随后才创建网关、SQLite 或目录；应用启动禁用/配置不完整时不落盘。
- 将恢复动作移出服务构造器，改为 FastAPI startup 显式调用；shutdown 关闭自建 Ollama client。
- 输入检查上限统一为 41，覆盖 20 发票 + 1 参考表 + 20 TC INV PDF。
- `ModelProtocolError`、规划异常及 inspection Pydantic 校验异常均收敛到受控失败状态，不保留 `planning`，对外不泄露原始异常。
- Agent 路由专属请求校验统一映射为 400，未影响旧 API 的默认 422 行为。
- 结果下载改为运行专属 `/api/agent/jessca/runs/{run_id}/download`，只读取当前 run 的 `outputs` 目录；全局 Jessca 下载目录不再参与 Agent 结果交付。
- 上传采用 `.pending-<run_id>` 临时目录：全部写入、哈希和边界校验完成后再重命名并插入 SQLite；失败会清理目录且不留下 DB run。通用 API 日志仅记录固定错误码。
- 增加篡改 action 的确认回归，确认不会执行非 `jessca_invoice_check` 动作。

### 新增验证

- API 回归增加：禁用启动无运行时数据、启用 startup 恢复与 shutdown、41 文件组合、协议/校验异常状态收敛、400 参数契约、同名结果跨 run 隔离、上传失败原子性与日志脱敏、篡改 action 拦截。
- `cd tms-backend && python -m unittest tests.test_jessca_agent_api tests.test_jessca_agent_ollama tests.test_jessca_agent_inspection tests.test_jessca_agent_planner tests.test_jessca_agent_store tests.test_jessca_execution_service tests.test_jessca_api_contract tests.test_jessca_module -v`：117 项通过。
- `cd tms-backend && python -m compileall api/jessca_agent_api.py modules/jessca_agent modules/jessca_execution_service.py`：通过。
- `git diff --check`：通过。

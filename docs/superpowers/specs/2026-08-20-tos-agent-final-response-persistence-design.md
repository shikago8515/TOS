# TOS Agent 最终回答与数据持久化修复设计

## 背景与目标

`v1.0.0-beta.3.161` 已解决双 Excel 场景下 `inspect_excel_structure` 被错误生成 `attachment_ids` 的问题。生产回归证明两个独立只读工具调用均使用 `attachment_id` 并成功，但模型随后以普通文本返回总结，现有 Orchestrator 因没有 `respond` function call 而将 Run 标记为 `model_protocol_error`。

同次部署还确认服务器 `tos-backend` 没有持久化 `TMS_BACKEND_DATA_DIR`。Agent SQLite、会话和附件因此保存在容器可写层，容器重建后丢失。

本次修复目标：

- 允许已经成功执行至少一次只读工具的分析流程，用经过现有公开内容安全检查的普通文本结束回答。
- 把服务器 Agent 运行数据固定到宿主机持久目录，并在部署前拒绝缺少该配置的 Compose。
- 保持工具白名单、参数校验、敏感输出过滤和 execution 人工确认边界不变。

## 方案比较

### 最终回答

1. 推荐：仅在已有成功只读工具 trace、当前没有参数修复约束、且模型没有返回 tool call 时，把非空文本转换为 `RespondAction`。范围最窄，符合生产模型实际行为。
2. 只加强 repair prompt：不改变协议，但生产已证明模型在 repair 后仍返回普通文本，稳定性不足。
3. 全局接受普通文本：实现简单，但会扩大所有分析阶段的协议入口，可能绕过 `ask_user` / `propose_plan` 的结构化意图，不采用。

### 数据持久化

1. 推荐：宿主机 `./backend-data` bind mount 到容器 `/app/backend-data`，并设置 `TMS_BACKEND_DATA_DIR=/app/backend-data`。静态 `/app/data` 不受影响，数据可检查、备份和恢复。
2. 挂载整个 `/app/data`：会遮蔽镜像内发布 seed 等静态资源，不采用。
3. Docker named volume：可持久化，但服务器备份和人工检查不如 bind mount 直接，不采用。

## 详细设计

### Orchestrator

- 在 `AgentOrchestrator.run` 的模型回复解析阶段增加一个窄入口：
  - `reply.tool_calls` 为空；
  - `reply.content` 非空；
  - 已有至少一个 `status == "succeeded"` 的只读工具 trace；
  - 当前不存在待修复工具参数约束。
- 满足条件时构造现有 `RespondAction(message=reply.content)`，后续继续经过：
  - `_contains_unsafe_text`；
  - `_contains_unsafe_value`；
  - `_contains_disallowed_public_message`；
  - `PublicMessage` 长度与格式校验。
- 首轮普通文本、空文本、多个 tool calls、参数修复期间的普通文本仍按现有协议错误处理。
- execution 工具仍只能生成冻结计划，确认 challenge 和人工确认流程不变。

### 服务器持久化与部署门禁

- 私有服务器 `docker-compose.tos.yml` 的 `tos-backend` 增加：
  - 环境变量 `TMS_BACKEND_DATA_DIR=/app/backend-data`；
  - bind mount `./backend-data:/app/backend-data`。
- 部署前创建宿主机 `backend-data` 目录。
- `deploy-beijing-from-local.ps1.txt` 在容器重建前读取 `docker compose config --format json`，只验证以下结构，不输出配置值：
  - `tos-backend.environment.TMS_BACKEND_DATA_DIR == "/app/backend-data"`；
  - `tos-backend.volumes` 存在一个 `type == "bind"` 的 volume，其 `source` 经 `os.path.realpath` 规范化后等于固定宿主机目录 `$REMOTE_DEPLOY_DIR/backend-data`，且 `target == "/app/backend-data"`。
- 缺少任一条件时部署立即失败，避免再次重建无持久化数据的容器。
- 部署后以同一 env、bind type、规范化固定 source 和固定 target 验证实际容器 mount，再核对版本和 `/health`；随后创建一个双 Excel 回归会话，重启 `tos-backend` 后确认该会话仍存在。

## 测试与验收

- Orchestrator 回归测试：
  - 成功只读 trace 后接受安全普通文本并返回 `responded`；
  - 首轮普通文本仍触发协议修复；
  - 参数修复期间普通文本仍失败；
  - 普通文本中的敏感内容或内部工具名仍被拒绝；
  - execution 工具不得通过普通文本触发。
- 部署脚本测试：
  - 包装脚本包含持久化目录预创建与 Compose 门禁；
  - 缺少环境变量或 mount 时门禁失败；
  - 合法 Compose 时继续既有 dry-run/打包路径。
- 运行 Agent 专项测试、服务器包专项测试、后端完整检查和前端 Agent 契约测试。
- 生产验收：双 Excel 的两个 `inspect_excel_structure` 均成功且参数键为 `attachment_id`，Run 最终不是 `failed`；容器重启后测试会话仍可查询。

## 风险、回滚与不做范围

- 普通文本只在成功只读工具之后开放，不改变首轮协议或执行计划边界。
- 私有 Compose 修改前生成带时间戳备份；若容器启动失败，恢复 Compose 备份并使用部署产生的 backup/deploy ID 回滚。
- 已被旧容器删除的历史会话和附件无法由本次修复恢复，原业务 Excel 需要用户重新上传。
- 本次不实现会话清理策略、多用户隔离、更多业务工具或文件分类扩展。

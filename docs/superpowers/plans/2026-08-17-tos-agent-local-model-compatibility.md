# TOS Agent 本地模型兼容性实施计划

> **执行约束：** 本计划仅用于本机测试分支 `codex/jessca-local-agent-poc`。不得执行 `git add`、`commit`、`push`、`pull`、`merge`、`rebase`、部署或上传 Gitea。

**目标：** 让本地 `qwen3.5:9b` 能基于确定性文件识别结果生成 Jessca 发票核对计划；缺少参考表或附件类型不匹配时，必须请求用户补充信息，不得编造可确认计划。

**实现原则：** 文件类型由后端确定性分类器判定，模型只负责选择已验证附件并发起受监督计划。模型看到的计划工具使用 Jessca 执行参数的扁平 schema；计划展示文本由后端固定生成。确认、执行和一次性凭据状态机保持不变。

**技术栈：** Python 3、Pydantic、现有 TOS Agent Orchestrator/Tool Registry、`unittest`、本地 Ollama 兼容接口。

---

## Task 1：兼容真实旧版发票 `.xls` 表头

**文件：**

- 修改：`tms-backend/modules/tos_agent/file_intelligence.py`
- 修改：`tms-backend/tests/test_tos_agent_file_intelligence.py`

### 1.1 先写失败测试

新增旧版发票表头测试，输入包含 `Inv No.:`、`Date:`、`Unit Price(PC)`、`Total`、`Final Total`，断言：

- 分类为 `invoice`；
- 置信度为 `1.0`；
- 候选表头只输出受控标准字段，不泄漏原始路径或任意单元格内容；
- 仅有 `Date:`、`Total` 等不足证据时仍为 `unknown`，避免扩大误判。

运行：

```powershell
cd tms-backend
python -W error -m unittest tests.test_tos_agent_file_intelligence -v
```

预期：新增真实表头用例失败，现有回归保持通过。

### 1.2 最小实现并验证

仅向精确别名表添加真实模板所需映射，不引入模糊匹配或内容猜测。

重复运行 Task 1.1 命令，预期全部通过。

---

## Task 2：用 Jessca 专用计划工具替换通用计划 schema

**文件：**

- 修改：`tms-backend/modules/tos_agent/orchestrator.py`
- 修改：`tms-backend/tests/test_tos_agent_orchestrator.py`

### 2.1 先写工具契约失败测试

为“已识别至少一份发票且恰好一份参考表”的上下文新增测试，断言模型只看到：

- `ask_user`；
- `propose_jessca_invoice_check`；
- `respond`。

并断言不暴露通用 `propose_plan`，也不在这一确定性就绪路径暴露会干扰小模型的 `call_tool` 包装器。

专用工具参数必须与 `JesscaExecutionArguments` 一致：

- `invoice_attachment_ids`；
- `reference_attachment_id`；
- `tc_invoice_attachment_ids`。

模型不再生成 `summary`、`steps`、`expected_artifacts` 或 `warnings`。

### 2.2 后端固定生成计划展示内容

专用工具调用解析成功后，由后端生成固定计划：

- 摘要：`核对发票与参考表价格差异。`
- 步骤：校验文件、执行 Jessca 核对、生成结果文件；
- 预期产物：`Jessca 发票核对结果.xlsx`；
- 警告：执行前需人工确认，未选择文件不会作为 TC Invoice 使用。

断言进入 `awaiting_confirmation` 前执行 handler 调用次数仍为 `0`。

### 2.3 缺少参考表时禁止生成计划

新增测试：已识别发票但参考表数量为 `0` 或大于 `1` 时：

- 不暴露 `propose_jessca_invoice_check`；
- 允许 `ask_user`/`respond`；
- 模型请求补充参考表后结果为 `needs_input`；
- 若模型伪造一个未暴露的专用工具调用，固定按协议错误拒绝，不进入确认态。

### 2.4 保留不确定场景的只读探索能力

新增测试：当文件分类仍不确定、且尚不能形成 Jessca 计划时，继续暴露现有 `call_tool`、`ask_user`、`respond`，允许模型收集只读证据，但不暴露任何计划工具。

运行：

```powershell
cd tms-backend
python -W error -m unittest tests.test_tos_agent_orchestrator -v
```

预期：新测试先失败；实现后专项全部通过。

---

## Task 3：计划阶段校验附件类型与归属

**文件：**

- 修改：`tms-backend/modules/tos_agent/orchestrator.py`
- 修改：`tms-backend/tests/test_tos_agent_orchestrator.py`

### 3.1 先写越权/错配失败测试

覆盖以下模型输出：

- 把 packing/unknown 附件作为参考表；
- 把 reference/packing 附件作为发票；
- 把 packing/unknown 附件作为可选 TC Invoice；
- 使用当前 Run 不存在的附件 ID；
- 重复或交叉使用同一附件。

断言全部在 `awaiting_confirmation` 之前固定拒绝，执行 handler 为 `0`，公开事件和错误中不包含附件路径、原始参数或敏感模型文本。

### 3.2 使用当前 ToolContext 做确定性校验

在计划验证入口同时校验：

- ID 必须属于当前 Run；
- 发票 ID 的分类必须为 `invoice`；
- 参考表 ID 的分类必须为 `reference`；
- TC Invoice ID 的分类必须为 `tc_invoice`；
- 同一 ID 不得跨角色重复使用。

不修改 Tool Registry，不在执行阶段静默修正模型参数。

运行 Task 2.4 的 Orchestrator 专项命令，预期全部通过。

---

## Task 4：回归验证与本地真实模型冒烟

### 4.1 后端联合回归

```powershell
cd tms-backend
python -W error -m unittest tests.test_tos_agent_file_intelligence tests.test_tos_agent_tool_registry tests.test_tos_agent_orchestrator tests.test_tos_agent_service tests.test_tos_agent_evaluator -v
python -m compileall modules/tos_agent scripts/evaluate_tos_agent.py
```

### 4.2 文件质量检查

```powershell
git diff --check -- tms-backend/modules/tos_agent/file_intelligence.py tms-backend/modules/tos_agent/orchestrator.py tms-backend/tests/test_tos_agent_file_intelligence.py tms-backend/tests/test_tos_agent_orchestrator.py
```

### 4.3 本地真实模型冒烟

使用已忽略的本地评估清单，各运行一次：

- 完整发票 + 单一参考表：预期 `awaiting_confirmation`，工具为 Jessca 发票核对；
- 缺少参考表：预期 `needs_input`，不得生成计划；
- 两种场景均不得执行写工具、不得产生结果文件、不得在输出中泄漏确认凭据或本地路径。

只有两次冒烟稳定通过后，才考虑扩大到多轮评估；本 Task 不执行确认、不执行真实 Excel 写入。

---

## 验收标准

- 9 份真实旧版发票均由确定性分类器识别为 `invoice`；
- 就绪场景使用扁平 Jessca 专用工具，一次生成受监督计划；
- 缺参考表、多参考表、错类型或未知附件不能进入 `awaiting_confirmation`；
- handler 在确认前始终为 `0`；
- 专项、联合回归、`compileall`、`git diff --check` 全部通过；
- 完整与缺参考表两次本地模型冒烟符合预期；
- 无 Git 写入、无 Gitea 上传、无部署。

# Run Observer 对 Hermes Agent 设计的采用说明

## 结论

Run Observer 确实参考并迁移了 Hermes Agent 的核心运行时模式，但没有复制 Hermes
源码，也没有让 TOS 或 Run Observer 依赖 Hermes。迁移目标是保留可观测、可恢复、可控工具、
并发执行和上下文治理这些优秀设计，同时把权限收敛到“只读取证”。

## 代码级对应关系

| Hermes 设计 | Run Observer 落点 | 采用方式 |
| --- | --- | --- |
| `agent/context_compressor.py::ContextCompressor` 的头尾保护、旧工具结果裁剪和中段压缩 | `run-observer/agent_runtime/context.py::EvidenceCompactor`、`ContextBuilder` | 面向日志和结构化证据重写；按字节预算压缩，并保留稳定头部、最新尾部和证据引用 |
| `agent/agent_init.py` 与 `agent/tool_executor.py::execute_tool_calls_concurrent` 的并发、工作线程跟踪和中断边界 | `run-observer/agent_runtime/runtime.py::AgentRuntime` | 改为全局有界队列、按 `scope_id` 公平调度和每范围并发上限，适配多用户独立小助手 |
| Hermes 的 provider/fallback 链和外层重试 | `run-observer/agent_runtime/providers.py::ProviderRegistry`、`runtime.py::RetryPolicy`、`_CircuitBreaker` | provider 无关注册；使用截止时间、指数退避、抖动、熔断和规则降级 |
| Hermes 的 session/activity 持久化和执行进度 | `run-observer/agent_runtime/store.py::SQLiteRuntimeStore`、`app/trace_view.py` | 持久化 task、attempt、event、tool event；页面可按一次分析回看完整过程 |
| Hermes 工具调用前置校验、工具集过滤和执行审计 | `run-observer/agent_runtime/tools.py::ToolGateway`、`app/read_tools.py` | capability 默认拒绝；可信 scope 强制覆盖模型参数；只暴露本机证据读取工具 |
| Hermes 长任务上下文持续管理 | `run-observer/app/agent_evidence.py` 与 helper cursor 分页 | 不固定“前后 100 行”；Agent 可按 cursor 继续取证，单页和累计预算均有明确上限 |

## 有意没有迁移的能力

以下能力适合通用编码 Agent，但不适合生产监控 Agent，因此没有接入：

- Shell、任意命令执行、任意本地文件路径读写；
- 浏览器控制和自动修改业务数据；
- 任意 URL、SQL 或 MinIO 内部对象地址访问；
- Hermes 的长期记忆、子 Agent 自由委派和完整工具生态；
- Hermes 运行库、配置目录或数据库的直接依赖。

Run Observer 的模型只能提出逻辑取证请求。TOS 后端注入可信租户、用户、实例和运行范围，
本机小助手再把逻辑来源映射到本机 allowlist。模型不能指定真实路径，也不能扩大数据范围。

## 长期记忆采用策略

Run Observer 需要跨故障学习，但不采用自由写入的通用 Agent memory。长期记忆拆成独立的
`incident knowledge` 模块：

- 事实记忆保存错误指纹、系统、组件、版本、脱敏证据引用和根因；
- 修复记忆保存管理员确认的处置方案、验证结果和复发情况；
- 反馈记忆保存建议是否有效，用于相似案例排序；
- 模型生成内容只能作为候选，管理员确认或后续成功运行验证后才能晋升；
- 检索始终绑定租户、权限、系统、组件和版本，不跨范围共享原始证据；
- 首期使用指纹和全文检索，向量索引保持为可选外挂，不进入核心依赖。

分析回答引用历史记忆时必须返回案例 ID 与证据来源；没有有效命中时明确降级为当前证据分析，
不能把相似文本伪装成已验证修复。

## 解耦边界

`run-observer/` 是独立 FastAPI 服务和独立 Docker 容器；TOS 只保留 HTTP 薄代理、管理员页面
以及本机小助手 transport。其他系统接入时只需要实现事件合同和 helper transport，无需复制
TOS 业务模块，也无需安装 Hermes。

## 验收要求

1. 并发任务必须遵守全局队列与每 scope 上限，单个用户不能饿死其他用户。
2. 每次分析必须能回放排队、尝试、工具调用、重试、降级和最终答案。
3. 工具审计只记录工具名、参数键、时长和结果状态，不保存路径、令牌或原始敏感参数。
4. 模型不可用、helper 离线或证据不足时必须返回明确降级答案，不能伪造分析证据。
5. Run Observer 停止或移除时，不影响 TOS 主业务运行。

# Source Diagnostics Router Lifespan 迁移设计

状态：已确认
日期：2026-08-24

## 目标

将 Source Diagnostics 插件 API 从已弃用的 `APIRouter.on_event` 迁移到 FastAPI lifespan，同时保持插件路由、运行时懒加载、后台轮询服务和宿主集成方式不变。专项测试在弃用警告按错误处理时必须通过。

## 当前问题

`plugins/source_diagnostics/dashboard/plugin_api.py` 在 router 上注册 `startup` 和 `shutdown` 事件。当前 FastAPI `0.136.1` 会为这两个调用产生 `DeprecationWarning`。插件由 LuenThai Desktop 宿主通过 `include_router` 加载，不能要求宿主为单个插件新增生命周期接线。

## 设计决策

使用 router 级 lifespan：

- 新增一个 `asynccontextmanager` 生命周期函数。
- 进入 lifespan 时通过 `_runtime()` 获取服务并调用 `start()`。
- 退出 lifespan 时在 `finally` 中停止当前服务；未创建服务时不额外初始化运行时。
- 使用 `APIRouter(lifespan=...)` 创建现有 `router`。
- 删除 `@router.on_event("startup")` 和 `@router.on_event("shutdown")` 注册。

FastAPI `0.136.1` 在 `include_router` 时会合并子 router 的 lifespan，因此该方案不改变 Desktop 宿主的插件加载接口。

## 生命周期与数据流

1. 宿主创建 FastAPI 应用并包含 Source Diagnostics router。
2. 宿主应用进入 lifespan，插件 lifespan 调用 `_runtime()`；状态目录、Store 和 Service 仍只在此时或首次请求时创建。
3. Service 启动现有轮询线程；API 请求继续复用模块级 `store` 和 `service`。
4. 宿主应用退出 lifespan，无论正常退出还是上下文内部抛出异常，都在 `finally` 中调用 `service.stop()`。

现有 API 端点继续保留幂等 `start()` 调用，避免插件被不执行 lifespan 的测试工具或特殊宿主直接调用时失去现有自恢复行为。

## 错误与兼容边界

- 启动失败继续向宿主传播，不吞掉初始化异常或伪造可用状态。
- 停止逻辑保持幂等，不引入超时、重试或新的线程管理抽象。
- 兼容当前 FastAPI `0.136.1` 和现行 LuenThai Desktop runtime。
- 不为仅支持旧 `on_event` 的历史 FastAPI 宿主增加双分支兼容层。

## 修改范围

- 修改 `integrations/luenthai-source-diagnostics/plugins/source_diagnostics/dashboard/plugin_api.py`。
- 在现有 Source Diagnostics 测试中补充 router lifespan 启停回归。
- 不修改 API 路径、请求响应契约、Store 数据结构、轮询协议或 Desktop 插件清单。

## 测试与验收

1. 新回归测试在旧实现上因 `on_event` 弃用警告或缺少 lifespan 行为而失败。
2. `TestClient` 生命周期中 Service 启动，退出后 Service 停止。
3. `python -W error::DeprecationWarning -m pytest -o asyncio_default_fixture_loop_scope=function plugins/source_diagnostics/tests -q` 不再因插件 `on_event` 产生错误；其中 `-o` 显式固定当前环境的 pytest-asyncio fixture loop scope，避免收集前的环境级弃用提示干扰本专项门禁。
4. `node scripts/engineering/run-checks.mjs source-diagnostics` 通过。
5. `npm run check:changed` 通过。

本次专项验收输出不得包含 `DeprecationWarning`；若未来第三方依赖新增无关警告，应单独定位，不能通过放宽本插件生命周期门禁掩盖。

## 明确不做

- 不重构 Source Diagnostics Service、Store 或线程模型。
- 不改造 LuenThai Desktop 的全局插件加载器。
- 不升级 FastAPI 或新增依赖。
- 不执行提交、推送、合并、发布或服务重启。

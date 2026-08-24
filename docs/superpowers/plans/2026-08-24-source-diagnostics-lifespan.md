# Source Diagnostics Router Lifespan Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用 FastAPI router lifespan 替换 Source Diagnostics 的 `APIRouter.on_event`，保持现有启停行为并消除专项测试中的弃用警告。

**Architecture:** 生命周期继续归属 Source Diagnostics router，LuenThai Desktop 宿主仍只需 `include_router`。异步 lifespan 进入时启动现有 `SourceDiagnosticsService`，退出时通过 `finally` 停止服务；请求级幂等 `start()` 和 `_runtime()` 懒加载保持不变。

**Tech Stack:** Python 3、FastAPI 0.136.1、Starlette `TestClient`、pytest、`contextlib.asynccontextmanager`

## Global Constraints

- 只兼容当前 FastAPI `0.136.1` 和现行 LuenThai Desktop runtime，不增加旧 `on_event` 双分支。
- 不修改 API 路径、请求响应契约、Store、轮询协议、插件清单或宿主加载器。
- 不升级依赖，不新增依赖。
- 当前工作区已有其他修改；只编辑本计划列出的文件。
- 未经用户另行授权，不执行 `git add`、`commit`、`push`、`merge` 或服务重启。
- 验收时 Source Diagnostics 专项输出不得包含 `DeprecationWarning`。

---

### Task 1: Router lifespan 迁移与回归测试

**Files:**
- Modify: `integrations/luenthai-source-diagnostics/plugins/source_diagnostics/dashboard/plugin_api.py:5-37`
- Modify: `integrations/luenthai-source-diagnostics/plugins/source_diagnostics/dashboard/plugin_api.py:108-116`
- Test: `integrations/luenthai-source-diagnostics/plugins/source_diagnostics/tests/test_e2e_http_bridge.py`

**Interfaces:**
- Consumes: `_runtime() -> tuple[DiagnosticsStore, SourceDiagnosticsService]`、模块级 `service`、`SourceDiagnosticsService.start() -> None`、`SourceDiagnosticsService.stop() -> None`
- Produces: `_router_lifespan(_app: object) -> AsyncIterator[None]`，并由 `router = APIRouter(lifespan=_router_lifespan)` 暴露给宿主 `include_router`

- [ ] **Step 1: 编写 router 生命周期回归测试**

在 `test_e2e_http_bridge.py` 增加一个最小的计数型 Service stub，并通过真实 `FastAPI.include_router` 与 `TestClient` 验证启动和停止：

```python
def test_plugin_router_lifespan_starts_and_stops_runtime_service() -> None:
    from plugins.source_diagnostics.dashboard import plugin_api

    class LifecycleService:
        def __init__(self) -> None:
            self.store = object()
            self.start_calls = 0
            self.stop_calls = 0

        def start(self) -> None:
            self.start_calls += 1

        def stop(self) -> None:
            self.stop_calls += 1

    lifecycle_service = LifecycleService()
    plugin_api.store = lifecycle_service.store
    plugin_api.service = lifecycle_service
    app = FastAPI()
    app.include_router(plugin_api.router, prefix="/plugins/source-diagnostics")

    try:
        with TestClient(app):
            assert lifecycle_service.start_calls == 1
            assert lifecycle_service.stop_calls == 0
        assert lifecycle_service.stop_calls == 1
    finally:
        plugin_api.store = None
        plugin_api.service = None
```

- [ ] **Step 2: 运行测试并确认旧实现因弃用警告失败**

Run:

```powershell
cd integrations/luenthai-source-diagnostics
python -W error::DeprecationWarning -m pytest -o asyncio_default_fixture_loop_scope=function plugins/source_diagnostics/tests/test_e2e_http_bridge.py::test_plugin_router_lifespan_starts_and_stops_runtime_service -q
```

Expected: FAIL；`-o asyncio_default_fixture_loop_scope=function` 用于显式固定当前环境的 pytest-asyncio fixture loop scope，避免收集前的环境级弃用提示干扰门禁。随后导入 `plugin_api.py` 时，`@router.on_event("startup")` 或 `@router.on_event("shutdown")` 的 `DeprecationWarning` 被提升为错误。若测试仅因断言或测试夹具错误失败，先修正测试，直到失败原因准确指向旧生命周期 API。

- [ ] **Step 3: 实现最小 router lifespan**

在 `plugin_api.py` 中引入 `AsyncIterator` 和 `asynccontextmanager`，将 router 创建移动到 `_runtime()` 之后，并删除两个 `on_event` 装饰函数：

```python
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager


@asynccontextmanager
async def _router_lifespan(_app: object) -> AsyncIterator[None]:
    _runtime()[1].start()
    try:
        yield
    finally:
        if service is not None:
            service.stop()


router = APIRouter(lifespan=_router_lifespan)
```

保留 `_runtime()` 原有锁、Store/Service 懒初始化和所有端点中的幂等 `start()` 调用。

- [ ] **Step 4: 重跑目标测试并确认通过且无警告**

Run:

```powershell
cd integrations/luenthai-source-diagnostics
python -W error::DeprecationWarning -m pytest -o asyncio_default_fixture_loop_scope=function plugins/source_diagnostics/tests/test_e2e_http_bridge.py::test_plugin_router_lifespan_starts_and_stops_runtime_service -q
```

Expected: `1 passed`，无 warning summary。

- [ ] **Step 5: 运行完整 Source Diagnostics 专项测试**

Run:

```powershell
cd integrations/luenthai-source-diagnostics
python -W error::DeprecationWarning -m pytest -o asyncio_default_fixture_loop_scope=function plugins/source_diagnostics/tests -q
```

Expected: 所有可独立运行的测试通过；未安装 LuenThai Desktop Hermes runtime 时，真实 `AIAgent` 宿主集成用例保持 1 个明确 skip；输出不包含 `DeprecationWarning`。其中 `-o asyncio_default_fixture_loop_scope=function` 保证当前环境的 pytest-asyncio 配置提示不会在收集阶段抢先失败。

- [ ] **Step 6: 运行仓库门禁和差异检查**

Run:

```powershell
node scripts/engineering/run-checks.mjs source-diagnostics
npm run check:changed
git diff --check
```

Expected: 三条命令均退出 `0`；`check:changed` 继续运行本分支已映射的 Run Observer、工程脚本、TOS Agent evaluator 与 Source Diagnostics 专项门禁。

- [ ] **Step 7: 核对范围并交付未提交变更**

Run:

```powershell
git status --short --branch
git diff -- integrations/luenthai-source-diagnostics/plugins/source_diagnostics/dashboard/plugin_api.py integrations/luenthai-source-diagnostics/plugins/source_diagnostics/tests/test_e2e_http_bridge.py docs/superpowers/specs/2026-08-24-source-diagnostics-lifespan-design.md docs/superpowers/plans/2026-08-24-source-diagnostics-lifespan.md
```

Expected: 本任务只新增设计/计划文档并修改 `plugin_api.py` 与对应测试；不包含暂存、提交、推送或服务重启操作。

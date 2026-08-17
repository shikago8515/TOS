# TOS Agent 固定对话工作台与历史会话 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将 TOS Agent 页面改造成固定视口的对话工作台，支持消息区独立滚动、回车发送、右侧任务详情/历史对话双 Tab，以及由本地后端持久化驱动的真实会话切换。

**Architecture:** 后端在现有 SQLite Store、Service、FastAPI API 分层中增加首条消息自动标题和只含安全摘要的 Thread 列表接口；前端在现有 model/API/controller 边界中加入严格解析，并把滚动、输入、历史列表和侧栏外壳拆成职责单一的 Vue 组件。`TosAgentPage.vue` 只负责活动 Thread、历史摘要、SSE、确认凭据和异步竞态编排，切换失败时保留当前工作区。

**Tech Stack:** Python 3.13、FastAPI、Pydantic v2、SQLite、Vue 3 Composition API、TypeScript、Vitest/jsdom、Vite、SCSS。

## Global Constraints

- 工作区固定为 `D:\project\TOS-main\.worktrees\jessca-local-agent-poc`，分支固定为 `codex/jessca-local-agent-poc`。
- 本功能仍是仅供用户本人本机试验的验证版本；不得执行 `git add`、`commit`、`push`、`pull`、`merge`、`rebase` 或部署。
- 保护当前脏工作区，只修改本计划列出的 TOS Agent 文件和本地报告；不得回滚、覆盖或删除已有改动。
- 不新增第三方依赖，不改 Agent 工具协议、确认状态机、附件安全边界、全局导航或品牌视觉。
- 确认 token 继续只存在 Task 8 已实现的内存 `WeakMap`，不得进入 DTO、页面状态、DOM、`localStorage`、日志或历史摘要。
- 历史摘要最多 50 条，固定按 `updatedAt` 倒序；只返回 `threadId`、`title`、`updatedAt`、`latestRunStatus`。
- 自动标题只使用第一条用户消息，合并连续空白，最多 24 个 Unicode 字符，超出追加 `…`；不得使用模型回复、文件名或文件内容。
- `Enter` 发送、`Shift+Enter` 换行、输入法组合态 `Enter` 不发送；空内容、忙碌、不可提交状态不发送。
- 消息滚动底部阈值固定为 80px；初次加载和切换 Thread 到底部，用户上滚后不强拉，显示“回到最新”。
- 桌面工作台使用 `height: calc(100dvh - 150px)` 和 `minmax(0, 1fr) 360px`；小于 1024px 继续使用抽屉，小于 640px 不允许编辑器遮挡消息。
- 每个任务先写失败测试并确认 RED，再写最小实现并确认 GREEN；所有公开错误继续使用现有固定脱敏文案。
- 所有计划内 Git 检查只允许只读命令；不添加任何提交步骤。

## File and Interface Map

### Backend

- Modify: `tms-backend/modules/tos_agent/schemas.py` — 定义内部不可变 `AgentThreadSummary`。
- Modify: `tms-backend/modules/tos_agent/store.py` — 首条消息事务内自动标题、历史摘要查询。
- Modify: `tms-backend/modules/tos_agent/service.py` — 映射公开 camelCase 摘要 DTO。
- Modify: `tms-backend/api/tos_agent_api.py` — 暴露 `GET /api/agent/threads?limit=50` 并固定非法参数为 400。
- Modify: `tms-backend/tests/test_tos_agent_store.py` — 标题事务性与摘要排序/脱敏测试。
- Modify: `tms-backend/tests/test_tos_agent_service.py` — Service DTO 和 strict/camelCase 测试。
- Modify: `tms-backend/tests/test_tos_agent_api.py` — 路由、limit、错误映射测试。
- Modify: `tms-backend/README.md` — 记录本地历史摘要接口及其四字段脱敏边界。

### Frontend

- Modify: `tms-frontend/src/pages/tos-agent/tosAgentModel.ts` — 定义并严格解析 `AgentThreadSummary`。
- Modify: `tms-frontend/src/pages/tos-agent/tosAgentModel.test.ts` — 摘要解析和深冻结测试。
- Modify: `tms-frontend/src/pages/tos-agent/tosAgentApi.ts` — 增加 `listAgentThreads(limit)`。
- Modify: `tms-frontend/src/pages/tos-agent/tosAgentApi.test.ts` — 请求目标、解析、固定错误测试。
- Modify: `tms-frontend/src/pages/tos-agent/tosAgentPageController.ts` — 历史排序/更新、草稿判定、状态文案纯函数。
- Modify: `tms-frontend/src/pages/tos-agent/tosAgentPageController.test.ts` — controller 单元测试。
- Modify: `tms-frontend/src/pages/tos-agent/components/AgentConversationPane.vue` — 内部滚动、自动跟随和“回到最新”。
- Modify: `tms-frontend/src/pages/tos-agent/components/AgentComposer.vue` — Enter/Shift+Enter/IME 和输入框高度。
- Create: `tms-frontend/src/pages/tos-agent/components/AgentThreadHistory.vue` — 历史摘要列表及新建/切换事件。
- Create: `tms-frontend/src/pages/tos-agent/components/AgentWorkspaceSidebar.vue` — 双 Tab、桌面侧栏、窄屏抽屉。
- Modify: `tms-frontend/src/pages/tos-agent/components/AgentExecutionPanel.vue` — 收敛为任务详情内容组件。
- Modify: `tms-frontend/src/pages/tos-agent/TosAgentPage.vue` — 历史加载、新建、切换、SSE/确认竞态编排。
- Modify: `tms-frontend/src/pages/tos-agent/tos-agent.scss` — 完整 `min-height: 0` 收缩链和视口锁定布局。
- Modify: `tms-frontend/src/pages/tos-agent/tosAgentPage.component.test.ts` — 页面级交互、竞态、滚动和可访问性测试。
- Create: `.superpowers/sdd/2026-08-14-tos-supervised-agent-workspace/fixed-chat-history-report.md` — 记录每个 RED/GREEN、验证命令和本地限制。

---

### Task 1: 首条用户消息自动生成事务性标题

**Files:**
- Modify: `tms-backend/modules/tos_agent/store.py`
- Modify: `tms-backend/tests/test_tos_agent_store.py`
- Create: `.superpowers/sdd/2026-08-14-tos-supervised-agent-workspace/fixed-chat-history-report.md`

**Interfaces:**
- Consumes: 现有 `TosAgentStore.create_submission(thread_id, run_id, content, attachments) -> TaskRun` 和 `AgentThread(title="新对话")`。
- Produces: 私有纯函数 `_derive_thread_title(content: str) -> str`；`create_submission(thread_id, run_id, content, attachments) -> tuple[AgentMessage, TaskRun, tuple[StoredAttachment, ...]]` 在原事务内更新默认标题，但公共签名不变。

- [ ] **Step 1: 写自动标题和不覆盖标题的失败测试**

在 `test_tos_agent_store.py` 增加以下行为断言；复用文件中已有 Store/临时数据库 fixture，不新建另一套数据库辅助层：

```python
def test_first_submission_derives_normalized_thread_title(self) -> None:
    thread = self.store.create_thread("新对话")

    self.store.create_submission(
        thread_id=thread.thread_id,
        run_id="b" * 32,
        content="  核对\n\t发票与参考表的价格差异，并导出结果  ",
        attachments=(),
    )

    saved = self.store.get_thread(thread.thread_id)
    self.assertEqual(saved.title, "核对 发票与参考表的价格差异，并导出结果")

def test_later_submission_does_not_replace_first_title(self) -> None:
    thread = self.store.create_thread("新对话")
    self.store.create_submission(thread.thread_id, "d" * 32, "第一条问题", ())
    self.store.create_submission(thread.thread_id, "e" * 32, "第二条问题", ())
    self.assertEqual(self.store.get_thread(thread.thread_id).title, "第一条问题")

def test_first_submission_truncates_title_to_24_unicode_characters(self) -> None:
    content = "甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥天地玄黄"
    thread = self.store.create_thread("新对话")
    self.store.create_submission(thread.thread_id, "1" * 32, content, ())
    self.assertEqual(self.store.get_thread(thread.thread_id).title, content[:24] + "…")
```

- [ ] **Step 2: 运行测试并确认 RED**

Run:

```powershell
cd tms-backend
python -W error -m unittest tests.test_tos_agent_store.TosAgentStoreTests.test_first_submission_derives_normalized_thread_title tests.test_tos_agent_store.TosAgentStoreTests.test_later_submission_does_not_replace_first_title tests.test_tos_agent_store.TosAgentStoreTests.test_first_submission_truncates_title_to_24_unicode_characters -v
```

Expected: 新 Thread 标题仍为 `新对话`，三个新增行为至少两个失败；不得因为测试语法或 fixture 名称错误而 RED。

- [ ] **Step 3: 在同一 SQLite 事务中实现标题更新**

在 `store.py` 增加：

```python
_DEFAULT_THREAD_TITLE = "新对话"
_THREAD_TITLE_LIMIT = 24


def _derive_thread_title(content: str) -> str:
    normalized = " ".join(content.split())
    if len(normalized) <= _THREAD_TITLE_LIMIT:
        return normalized
    return f"{normalized[:_THREAD_TITLE_LIMIT]}…"
```

在 `create_submission` 已开启的事务中，把现有 `_fetch_thread(connection, thread_id)` 改为 `thread = _fetch_thread(connection, thread_id)`，随后在附件和首条用户消息插入之前执行一次存在性查询，并且只在默认标题且不存在旧用户消息时更新：

```python
has_user_message = connection.execute(
    """
    SELECT 1
    FROM agent_messages
    WHERE thread_id = ? AND role = 'user'
    LIMIT 1
    """,
    (thread_id,),
).fetchone()

if thread.title == _DEFAULT_THREAD_TITLE and has_user_message is None:
    derived_title = _derive_thread_title(normalized_content)
    connection.execute(
        """
        UPDATE agent_threads
        SET title = ?, updated_at = ?
        WHERE thread_id = ? AND title = ?
        """,
        (derived_title, now, thread_id, _DEFAULT_THREAD_TITLE),
    )
```

不得在 `resume_submission` 中更新标题；不得在事务外二次写库。

- [ ] **Step 4: 增加事务回滚测试**

使用现有 SQLite trigger 注入方式，在标题更新后的消息插入或 Run 插入位置抛错，并断言标题仍为 `新对话`、消息/附件/Run/事件数量均未增加：

```python
def test_title_update_rolls_back_when_submission_fails(self) -> None:
    thread = self.store.create_thread("新对话")
    before = self._table_counts()
    self._install_abort_trigger(
        "fail_first_message",
        "agent_messages",
        "INSERT",
        "1 = 1",
    )
    try:
        with self.assertRaises(sqlite3.IntegrityError):
            self.store.create_submission(thread.thread_id, "3" * 32, "不能留下标题", ())
    finally:
        self._drop_trigger("fail_first_message")

    self.assertEqual(self.store.get_thread(thread.thread_id).title, "新对话")
    self.assertEqual(self._table_counts(), before)
```

- [ ] **Step 5: 运行 Store 全套并记录 GREEN**

Run:

```powershell
cd tms-backend
python -W error -m unittest tests.test_tos_agent_store -v
python -m compileall modules\tos_agent
```

Expected: 全部通过；仅保留仓库已有且有明确平台原因的 symlink skip。把 RED 根因、GREEN 计数和命令追加到本地报告，不做提交。

---

### Task 2: 安全历史摘要 Store、Service 和 API

**Files:**
- Modify: `tms-backend/modules/tos_agent/schemas.py`
- Modify: `tms-backend/modules/tos_agent/store.py`
- Modify: `tms-backend/modules/tos_agent/service.py`
- Modify: `tms-backend/api/tos_agent_api.py`
- Modify: `tms-backend/tests/test_tos_agent_store.py`
- Modify: `tms-backend/tests/test_tos_agent_service.py`
- Modify: `tms-backend/tests/test_tos_agent_api.py`
- Modify: `tms-backend/README.md`
- Modify: `.superpowers/sdd/2026-08-14-tos-supervised-agent-workspace/fixed-chat-history-report.md`

**Interfaces:**
- Consumes: `TaskRunStatus`、`TosAgentStore.get_thread()`、Service 的 `_PublicModel` camelCase 序列化和 API 的 `_invoke()` 固定错误边界。
- Produces:
  - `AgentThreadSummary(thread_id: str, title: str, updated_at: str, latest_run_status: TaskRunStatus | None)`
  - `TosAgentStore.list_threads(limit: int = 50) -> tuple[AgentThreadSummary, ...]`
  - `PublicAgentThreadSummary`
  - `TosAgentService.list_threads(limit: int = 50) -> tuple[PublicAgentThreadSummary, ...]`
  - `GET /api/agent/threads?limit=50`

- [ ] **Step 1: 写 Store 摘要 RED 测试**

增加三个 Thread，制造相同 `updated_at` 边界和不同 Run 状态，断言稳定排序、上限与字段集合：

```python
def test_list_threads_returns_safe_recent_summaries(self) -> None:
    self.store.create_thread("较早")
    latest = self.store.create_thread("最近")
    self.store.create_submission(latest.thread_id, "6" * 32, "最近任务", ())

    summaries = self.store.list_threads(limit=1)

    self.assertEqual(len(summaries), 1)
    self.assertEqual(summaries[0].thread_id, latest.thread_id)
    self.assertEqual(summaries[0].latest_run_status, "collecting")
    self.assertEqual(
        set(summaries[0].model_dump().keys()),
        {"thread_id", "title", "updated_at", "latest_run_status"},
    )

def test_list_threads_uses_thread_id_as_stable_tie_breaker(self) -> None:
    first = self.store.create_thread("甲")
    second = self.store.create_thread("乙")
    connection = sqlite3.connect(self.runtime_dir / "agent.sqlite3")
    try:
        connection.execute(
            "UPDATE agent_threads SET updated_at = ? WHERE thread_id IN (?, ?)",
            ("2026-08-17T00:00:00+00:00", first.thread_id, second.thread_id),
        )
        connection.commit()
    finally:
        connection.close()

    summaries = self.store.list_threads(limit=50)
    tied_ids = tuple(
        item.thread_id
        for item in summaries
        if item.thread_id in {first.thread_id, second.thread_id}
    )
    self.assertEqual(tied_ids, tuple(sorted((first.thread_id, second.thread_id))))
```

另加 `limit=0`、`limit=51`、`True` 和非 exact `int` 拒绝测试，以及无 Run 时 `latest_run_status is None`。

- [ ] **Step 2: 运行 Store 摘要测试并确认 RED**

Run:

```powershell
cd tms-backend
python -W error -m unittest tests.test_tos_agent_store -k list_threads -v
```

Expected: `AgentThreadSummary` 或 `list_threads` 不存在导致 RED。

- [ ] **Step 3: 实现不可变摘要模型和确定性查询**

在 `schemas.py` 中沿用 `_FrozenRecord`：

```python
class AgentThreadSummary(_FrozenRecord):
    thread_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    title: str = Field(min_length=1, max_length=500)
    updated_at: str = Field(min_length=1, max_length=64)
    latest_run_status: TaskRunStatus | None = None
```

在 `store.py` 中先严格校验 `type(limit) is int and 1 <= limit <= 50`，然后执行参数化 SQL：

```sql
SELECT
  thread.thread_id,
  thread.title,
  thread.updated_at,
  (
    SELECT run.status
    FROM task_runs AS run
    WHERE run.thread_id = thread.thread_id
    ORDER BY run.created_at DESC, run.run_id DESC
    LIMIT 1
  ) AS latest_run_status
FROM agent_threads AS thread
ORDER BY thread.updated_at DESC, thread.thread_id ASC
LIMIT ?
```

将每行重新构造成基础 `AgentThreadSummary`，不返回 SQLite Row 或可变 dict。

- [ ] **Step 4: 写 Service 公开 DTO RED 测试**

Fake Store 返回内部摘要，断言 Service 输出 camelCase、tuple、strict/frozen，且 JSON 中没有敏感键：

```python
def test_list_threads_returns_public_safe_summaries(self) -> None:
    summaries = self.service.list_threads(limit=25)
    dumped = [item.model_dump(mode="json", by_alias=True) for item in summaries]
    self.assertEqual(
        set(dumped[0]),
        {"threadId", "title", "updatedAt", "latestRunStatus"},
    )
    serialized = json.dumps(dumped, ensure_ascii=False)
    for forbidden in ("messages", "attachments", "storedPath", "confirmationToken"):
        self.assertNotIn(forbidden, serialized)
```

- [ ] **Step 5: 实现 Service DTO 和映射**

在 `service.py` 定义：

```python
class PublicAgentThreadSummary(_PublicModel):
    thread_id: str
    title: str
    updated_at: str
    latest_run_status: TaskRunStatus | None = None
```

实现：

```python
def list_threads(self, limit: int = 50) -> tuple[PublicAgentThreadSummary, ...]:
    return tuple(
        PublicAgentThreadSummary.model_validate(summary.model_dump(mode="python"))
        for summary in self._store.list_threads(limit=limit)
    )
```

不得通过完整 `get_thread()` 拼装摘要，避免无谓加载消息、附件和 Run 详情。

- [ ] **Step 6: 写 API RED 测试**

在 Fake Service 增加 `list_threads_calls: list[int]`、`list_threads_error: Exception | None` 和以下方法：

```python
def list_threads(self, limit: int = 50) -> tuple[PublicAgentThreadSummary, ...]:
    self.list_threads_calls.append(limit)
    if self.list_threads_error is not None:
        raise self.list_threads_error
    return self.thread_summaries[:limit]
```

覆盖默认 50、显式 1/50、`0`、`51`、`-1`、`1.5`、空字符串、全角数字和 5000 位数字：

```python
def test_list_threads_uses_same_service_and_returns_safe_camel_case(self) -> None:
    response = self.client.get("/api/agent/threads?limit=25")
    self.assertEqual(response.status_code, 200)
    self.assertEqual(self.service.list_threads_calls, [25])
    self.assertEqual(
        set(response.json()[0]),
        {"threadId", "title", "updatedAt", "latestRunStatus"},
    )

def test_list_threads_rejects_invalid_limit_before_service(self) -> None:
    for raw in ("0", "51", "-1", "1.5", "", "５０", "9" * 5000):
        response = self.client.get("/api/agent/threads", params={"limit": raw})
        self.assertEqual(response.status_code, 400, raw)
        self.assertEqual(response.json(), {"detail": "请求参数无效。"})
    self.assertEqual(self.service.list_threads_calls, [])

def test_list_threads_maps_unknown_failure_to_fixed_safe_error(self) -> None:
    self.service.list_threads_error = RuntimeError(
        r"C:\private\agent.sqlite3 Bearer should-not-leak"
    )
    response = self.client.get("/api/agent/threads")
    self.assertEqual(response.status_code, 500)
    self.assertEqual(
        response.json(),
        {"detail": "TOS Agent 服务暂时不可用，请稍后重试。"},
    )
    self.assertNotIn("agent.sqlite3", response.text)
    self.assertNotIn("Bearer", response.text)
```

- [ ] **Step 7: 实现流前有界 `limit` 解析和路由**

避免让 FastAPI 默认校验产生 422，路由先接收字符串再使用固定解析器：

```python
_MAX_LIMIT_TEXT_LENGTH = 2


def _parse_thread_limit(value: str | None) -> int:
    if value is None:
        return 50
    if (
        not value
        or len(value) > _MAX_LIMIT_TEXT_LENGTH
        or not value.isascii()
        or not value.isdecimal()
    ):
        raise HTTPException(status_code=400, detail="请求参数无效。")
    parsed = int(value)
    if not 1 <= parsed <= 50:
        raise HTTPException(status_code=400, detail="请求参数无效。")
    return parsed


@router.get("/threads", response_model=tuple[PublicAgentThreadSummary, ...])
def list_threads(limit: str | None = Query(default=None)) -> tuple[PublicAgentThreadSummary, ...]:
    parsed_limit = _parse_thread_limit(limit)
    service = _get_service()
    return _invoke(service, lambda: service.list_threads(parsed_limit))
```

确保静态 `/threads` 路由不会被 `/{thread_id}` 动态路由吞掉；必要时把它声明在动态 GET 路由之前。

- [ ] **Step 8: 运行后端三层门禁并记录 GREEN**

先在 `tms-backend/README.md` 的 “TOS Agent 本地 PoC” 小节增加一条事实说明：`GET /api/agent/threads?limit=50` 只返回 `threadId`、`title`、`updatedAt`、`latestRunStatus`，不返回消息、附件、计划、路径或确认信息。

Run:

```powershell
cd tms-backend
python -W error -m unittest tests.test_tos_agent_store tests.test_tos_agent_service tests.test_tos_agent_api -v
python -m compileall api\tos_agent_api.py modules\tos_agent
```

Expected: 全部通过；错误响应不含 SQL、路径、Token 或原始异常。把准确计数追加到报告。

---

### Task 3: 前端历史摘要数据契约和纯函数

**Files:**
- Modify: `tms-frontend/src/pages/tos-agent/tosAgentModel.ts`
- Modify: `tms-frontend/src/pages/tos-agent/tosAgentModel.test.ts`
- Modify: `tms-frontend/src/pages/tos-agent/tosAgentApi.ts`
- Modify: `tms-frontend/src/pages/tos-agent/tosAgentApi.test.ts`
- Modify: `tms-frontend/src/pages/tos-agent/tosAgentPageController.ts`
- Modify: `tms-frontend/src/pages/tos-agent/tosAgentPageController.test.ts`
- Modify: `.superpowers/sdd/2026-08-14-tos-supervised-agent-workspace/fixed-chat-history-report.md`

**Interfaces:**
- Consumes: `TaskRunStatus`、现有 `normalizeTosAgentError()`、`requestBackendJson()` 和 Task 8 的严格 JSON 快照工具。
- Produces:
  - `AgentThreadSummary`
  - `parseAgentThreadSummaries(value: unknown) -> readonly AgentThreadSummary[]`
  - `listAgentThreads(limit?: number) -> Promise<readonly AgentThreadSummary[]>`
  - `hasUnsavedComposerInput(draft: string, files: readonly File[]) -> boolean`
  - `upsertThreadSummary(summaries, thread) -> readonly AgentThreadSummary[]`
  - `threadStatusLabel(status) -> string`
  - `formatThreadUpdatedAt(value: string) -> string`

- [ ] **Step 1: 写严格摘要解析 RED 测试**

```ts
function validSummary(index = 0): Record<string, unknown> {
  return {
    threadId: index.toString(16).padStart(32, '0'),
    title: `会话 ${index}`,
    updatedAt: '2026-08-17T10:00:00+08:00',
    latestRunStatus: null,
  }
}

const validSummaryPayload = [validSummary(1)]

it('parses and deeply freezes safe thread summaries', () => {
  const parsed = parseAgentThreadSummaries([{
    ...validSummary(10),
    title: '核对发票',
    latestRunStatus: 'awaiting_confirmation',
  }])

  expect(parsed).toHaveLength(1)
  expect(Object.isFrozen(parsed)).toBe(true)
  expect(Object.isFrozen(parsed[0])).toBe(true)
})

it.each([
  [{ threadId: 'a'.repeat(32), title: 'x', updatedAt: 'now', latestRunStatus: null, messages: [] }],
  [{ threadId: 'bad', title: 'x', updatedAt: 'now', latestRunStatus: null }],
  [{ threadId: 'a'.repeat(32), title: 'x', updatedAt: 'now', latestRunStatus: 'unknown' }],
  Array.from({ length: 51 }, (_, index) => validSummary(index)),
])('rejects unsafe summary payload %#', (payload) => {
  expect(() => parseAgentThreadSummaries(payload)).toThrow('历史对话数据无效。')
})
```

- [ ] **Step 2: 运行 model 测试确认 RED**

Run:

```powershell
cd tms-frontend
npm run test -- --run src/pages/tos-agent/tosAgentModel.test.ts
```

Expected: `parseAgentThreadSummaries` 未定义或未导出导致 RED。

- [ ] **Step 3: 实现 strict summary parser**

定义：

```ts
export interface AgentThreadSummary {
  readonly threadId: string
  readonly title: string
  readonly updatedAt: string
  readonly latestRunStatus: TaskRunStatus | null
}
```

解析器必须验证数组长度 `<= 50`、对象原型、exact keys、32 位小写十六进制 ID、非空标题、非空更新时间和已知状态；输出使用现有安全快照机制断引用并深冻结。禁止保留传入对象引用。

- [ ] **Step 4: 写 API 请求 RED 测试**

```ts
it('lists thread summaries through the local backend client', async () => {
  vi.mocked(requestBackendJson).mockResolvedValueOnce(validSummaryPayload)
  const result = await listAgentThreads(25)

  expect(vi.mocked(requestBackendJson)).toHaveBeenCalledWith({
    path: '/api/agent/threads?limit=25',
    backendTarget: 'local',
    requireRuntimeVersion: true,
  })
  expect(result[0]?.title).toBe('核对发票')
})

it.each([0, 51, 1.5, Number.NaN])('rejects invalid limit %s without a request', async (limit) => {
  await expect(listAgentThreads(limit)).rejects.toThrow('历史对话请求无效。')
  expect(vi.mocked(requestBackendJson)).not.toHaveBeenCalled()
})
```

- [ ] **Step 5: 实现 `listAgentThreads`**

```ts
export async function listAgentThreads(
  limit = 50,
): Promise<readonly AgentThreadSummary[]> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw new Error('历史对话请求无效。')
  }
  const payload = await requestBackendJson<unknown>({
    path: `/api/agent/threads?limit=${encodeURIComponent(String(limit))}`,
    ...localAgentRequestOptions,
  })
  return parseAgentThreadSummaries(payload)
}
```

- [ ] **Step 6: 写并实现 controller 纯函数测试**

测试并实现：

```ts
export function hasUnsavedComposerInput(
  draft: string,
  files: readonly File[],
): boolean {
  return draft.trim().length > 0 || files.length > 0
}

export function upsertThreadSummary(
  summaries: readonly AgentThreadSummary[],
  thread: AgentThread,
): readonly AgentThreadSummary[] {
  const currentRun = thread.runs.at(-1)
  const next = summaries.filter((item) => item.threadId !== thread.threadId)
  return Object.freeze([
    Object.freeze({
      threadId: thread.threadId,
      title: thread.title,
      updatedAt: thread.updatedAt,
      latestRunStatus: currentRun?.status ?? null,
    }),
    ...next,
  ].sort(compareSummaryByUpdatedAtThenId).slice(0, 50))
}

function compareSummaryByUpdatedAtThenId(
  left: AgentThreadSummary,
  right: AgentThreadSummary,
): number {
  const leftTime = Date.parse(left.updatedAt)
  const rightTime = Date.parse(right.updatedAt)
  if (Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime !== rightTime) {
    return rightTime - leftTime
  }
  return left.threadId.localeCompare(right.threadId)
}
```

`threadStatusLabel` 必须对所有 `TaskRunStatus | null` 返回固定中文短文案，不直接显示不可信字符串。时间格式函数使用 `Intl.DateTimeFormat('zh-CN', ...)`，非法日期返回固定 `时间未知`。

- [ ] **Step 7: 运行前端数据层门禁并记录 GREEN**

Run:

```powershell
cd tms-frontend
npm run test -- --run src/pages/tos-agent/tosAgentModel.test.ts src/pages/tos-agent/tosAgentApi.test.ts src/pages/tos-agent/tosAgentPageController.test.ts
npm run lint
npm run typecheck
```

Expected: 三个 suite 全绿，lint/typecheck exit 0。

---

### Task 4: 消息区独立滚动与编辑器键盘发送

**Files:**
- Modify: `tms-frontend/src/pages/tos-agent/components/AgentConversationPane.vue`
- Modify: `tms-frontend/src/pages/tos-agent/components/AgentComposer.vue`
- Modify: `tms-frontend/src/pages/tos-agent/tos-agent.scss`
- Modify: `tms-frontend/src/pages/tos-agent/tosAgentPage.component.test.ts`
- Modify: `.superpowers/sdd/2026-08-14-tos-supervised-agent-workspace/fixed-chat-history-report.md`

**Interfaces:**
- Consumes: `AgentConversationPane` 现有 `messages`、`attachments`、`run` props；`AgentComposer` 现有 `submit` emit 和内部 `busy = disabled || submitting` 语义。
- Produces:
  - `AgentConversationPane` 新 prop `threadId: string | null`
  - 独立滚动容器、80px 底部阈值、“回到最新”按钮
  - `AgentComposer` 的 Enter/Shift+Enter/IME 行为，emit 名称保持不变

- [ ] **Step 1: 写键盘交互 RED 测试**

沿用当前测试文件已有的 `createApp`、`h`、`mount()` 和 DOM 事件方式挂载真实组件：

```ts
it('submits on Enter and keeps newline on Shift+Enter', async () => {
  const submitted: Array<{ content: string; files: File[] }> = []
  mount(AgentComposer, {
    modelValue: '核对文件',
    files: [],
    disabled: false,
    submitting: false,
    uploadProgress: null,
    onSubmit: (payload: { content: string; files: File[] }) => submitted.push(payload),
  })
  const textarea = document.querySelector('textarea') as HTMLTextAreaElement

  textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  expect(submitted).toHaveLength(1)

  textarea.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Enter',
    shiftKey: true,
    bubbles: true,
  }))
  expect(submitted).toHaveLength(1)
})

it('does not submit while Chinese IME is composing', async () => {
  const submitted: unknown[] = []
  mount(AgentComposer, {
    modelValue: '核对',
    files: [],
    disabled: false,
    submitting: false,
    uploadProgress: null,
    onSubmit: (payload: unknown) => submitted.push(payload),
  })
  const textarea = document.querySelector('textarea') as HTMLTextAreaElement
  textarea.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  const composingEnter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
  Object.defineProperties(composingEnter, {
    isComposing: { value: true },
    keyCode: { value: 229 },
  })
  textarea.dispatchEvent(composingEnter)
  textarea.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
  expect(submitted).toHaveLength(0)
})
```

另断言空白草稿、`submitting=true`、`disabled=true` 和连续两次 Enter 在父组件同步进入 busy 后不会触发第二次提交。

- [ ] **Step 2: 写滚动行为 RED 测试**

为 jsdom 元素显式定义 `clientHeight`、`scrollHeight`、`scrollTop` 并 mock `scrollTo`：

```ts
it('keeps reading position and exposes return-to-latest for new messages', async () => {
  const messages = ref<readonly AgentMessage[]>([
    { ...messageFixture('user', '第一条'), messageId: '1'.repeat(32) },
    { ...messageFixture('assistant', '第二条'), messageId: '2'.repeat(32) },
  ])
  const Wrapper = {
    setup() {
      return () => h(AgentConversationPane, {
        threadId,
        messages: messages.value,
        attachments: [],
        run: null,
      })
    },
  }
  mount(Wrapper)
  await flushUi()
  const scroller = document.querySelector(
    '[data-testid="agent-message-scroller"]',
  ) as HTMLElement
  Object.defineProperties(scroller, {
    clientHeight: { configurable: true, value: 400 },
    scrollHeight: { configurable: true, value: 1200 },
    scrollTop: { configurable: true, value: 300, writable: true },
  })
  Object.defineProperty(scroller, 'scrollTo', {
    configurable: true,
    value: vi.fn(({ top }: ScrollToOptions) => { scroller.scrollTop = Number(top ?? 0) }),
  })
  scroller.dispatchEvent(new Event('scroll'))
  messages.value = [...messages.value, {
    ...messageFixture('assistant', '第三条'),
    messageId: '3'.repeat(32),
  }]
  await flushUi()

  expect(scroller.scrollTop).toBe(300)
  expect(document.querySelector('[data-testid="return-to-latest"]')).not.toBeNull()
})
```

补充初次挂载、`threadId` 变化和处于底部时新消息自动到底；点击按钮使用 `scrollTo({ top: scrollHeight, behavior: 'smooth' })`。

- [ ] **Step 3: 实现 `AgentComposer` 组合态守卫**

```ts
const composing = ref(false)

function handleKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter' || event.shiftKey) return
  if (event.isComposing || composing.value || event.keyCode === 229) return
  event.preventDefault()
  if (busy.value || props.modelValue.trim().length === 0) return
  submit()
}
```

模板增加 `@keydown`、`@compositionstart`、`@compositionend`；不要在组件内直接调用 API。输入框 CSS 使用 `min-height` 对应约 2 行、`max-height` 对应约 6 行、`overflow-y: auto`，保留用户拖入文件行为。

为 textarea 增加 `ref="textarea"`，并在输入与外部清空后自动调整高度：

```ts
const textarea = ref<HTMLTextAreaElement | null>(null)
const COMPOSER_MIN_HEIGHT_PX = 56
const COMPOSER_MAX_HEIGHT_PX = 144

function resizeTextarea(): void {
  const element = textarea.value
  if (!element) return
  element.style.height = 'auto'
  const nextHeight = Math.min(
    COMPOSER_MAX_HEIGHT_PX,
    Math.max(COMPOSER_MIN_HEIGHT_PX, element.scrollHeight),
  )
  element.style.height = `${nextHeight}px`
  element.style.overflowY = element.scrollHeight > COMPOSER_MAX_HEIGHT_PX ? 'auto' : 'hidden'
}

watch(() => props.modelValue, async () => {
  await nextTick()
  resizeTextarea()
}, { immediate: true })
```

CSS 设置 `resize: none`。测试把 `scrollHeight` 分别设为 80 和 220，断言高度为 `80px`/`144px`，超限时 `overflowY === 'auto'`。

- [ ] **Step 4: 实现 `AgentConversationPane` 滚动状态**

核心状态与阈值：

```ts
const BOTTOM_THRESHOLD_PX = 80
const scroller = ref<HTMLElement | null>(null)
const followingLatest = ref(true)
const hasUnseenContent = ref(false)

function isNearBottom(element: HTMLElement): boolean {
  return element.scrollHeight - element.scrollTop - element.clientHeight <= BOTTOM_THRESHOLD_PX
}
```

在消息变化前保留 `followingLatest`，DOM 更新后仅在跟随态滚到底；`threadId` 改变时强制无动画到底并恢复跟随。滚动事件更新跟随态，按钮点击平滑到底。组件卸载后不得执行遗留 `nextTick` 写操作。

消息容器增加 `tabindex="0"` 和 `aria-label="Agent 消息记录"`，让获得焦点后的 `PageUp`/`PageDown` 使用浏览器原生滚动行为；测试聚焦该元素并断言事件不被组件阻止。

- [ ] **Step 5: 锁定视口高度和完整收缩链**

在 `tos-agent.scss` 将根布局改为：

```scss
.tos-agent-page {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  height: calc(100dvh - 150px);
  min-height: 0;
  overflow: hidden;
}

.tos-agent-workspace {
  flex: 1 1 auto;
  min-height: 0;
  grid-template-columns: minmax(0, 1fr) 360px;
  overflow: hidden;
}

.tos-agent-workspace__conversation,
.agent-conversation,
.agent-conversation__scroller {
  min-height: 0;
}

.agent-conversation__scroller {
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
}
```

不要把 `overflow: hidden` 加到承载窄屏抽屉遮罩的全局 AppShell。小于 1024px 时对话仍占满剩余高度；小于 640px 时发送按钮和文件条不能覆盖 textarea。

- [ ] **Step 6: 运行组件门禁并记录 GREEN**

Run:

```powershell
cd tms-frontend
npm run test -- --run src/pages/tos-agent/tosAgentPage.component.test.ts
npm run lint
npm run typecheck
```

Expected: 新增滚动和键盘测试全绿，现有拖放、确认和提交测试不回归。

---

### Task 5: 历史列表与任务详情/历史对话双 Tab

**Files:**
- Create: `tms-frontend/src/pages/tos-agent/components/AgentThreadHistory.vue`
- Create: `tms-frontend/src/pages/tos-agent/components/AgentWorkspaceSidebar.vue`
- Modify: `tms-frontend/src/pages/tos-agent/components/AgentExecutionPanel.vue`
- Modify: `tms-frontend/src/pages/tos-agent/tos-agent.scss`
- Modify: `tms-frontend/src/pages/tos-agent/tosAgentPage.component.test.ts`
- Modify: `.superpowers/sdd/2026-08-14-tos-supervised-agent-workspace/fixed-chat-history-report.md`

**Interfaces:**
- Consumes: Task 3 的 `AgentThreadSummary`、`threadStatusLabel`、时间格式函数和现有 `WorkspaceView`。
- Produces:
  - `AgentThreadHistory` emits `create`, `select(threadId)`, `retry`
  - `AgentWorkspaceSidebar` prop `view: WorkspaceView`，slots `details`、`history`，默认活动 Tab 为 `details`
  - `AgentExecutionPanel` 仅保留详情 props/emits，不再拥有抽屉和 viewport 宽度逻辑

- [ ] **Step 1: 写历史列表状态和事件 RED 测试**

先在测试文件增加确定性 fixture：

```ts
function threadSummaryFixture(
  overrides: Partial<AgentThreadSummary> = {},
): AgentThreadSummary {
  return {
    threadId: 'a'.repeat(32),
    title: '核对发票',
    updatedAt: '2026-08-17T10:00:00+08:00',
    latestRunStatus: 'awaiting_confirmation',
    ...overrides,
  }
}
```

再沿用当前文件的 `mount()`、`click()` 和 DOM 查询增加：

```ts
it('renders active thread text without HTML injection', () => {
  const selected: string[] = []
  mount(AgentThreadHistory, {
    threads: [threadSummaryFixture({ title: '<img src=x onerror=alert(1)>' })],
    activeThreadId: 'a'.repeat(32),
    loading: false,
    error: false,
    creating: false,
    switchingThreadId: null,
    onSelect: (value: string) => selected.push(value),
  })

  const active = document.querySelector('[aria-current="true"]') as HTMLElement
  expect(document.querySelector('img')).toBeNull()
  expect(active.textContent).toContain('<img src=x onerror=alert(1)>')
  click(active)
  expect(selected).toEqual(['a'.repeat(32)])
})
```

另用三个独立挂载分别断言加载、空、错误+重试状态，并点击 `[data-testid="new-thread"]` 断言 `onCreate` 只触发一次。加载、错误、空状态必须互斥；错误态只显示固定 `暂时无法加载历史对话。` 和重试按钮。

- [ ] **Step 2: 写双 Tab 和窄屏抽屉 RED 测试**

断言 `role=tablist/tab/tabpanel`、`aria-selected`、左右方向键、Home/End、首次默认详情、切换 Thread 后不重置 Tab、关闭再打开抽屉不重置 Tab、重新挂载才恢复详情。

```ts
it('switches accessible tabs with keyboard and preserves the tab while mounted', async () => {
  const view = ref<WorkspaceView>({
    label: '等待任务',
    tone: 'neutral',
    executionPanelMode: 'sidebar',
    primaryAction: 'none',
  })
  const Wrapper = {
    setup() {
      return () => h(AgentWorkspaceSidebar, { view: view.value }, {
        details: () => h('p', '详情内容'),
        history: () => h('p', '历史内容'),
      })
    },
  }
  mount(Wrapper)
  const historyTab = document.querySelector(
    '[role="tab"][data-tab="history"]',
  ) as HTMLButtonElement
  click(historyTab)
  await nextTick()
  expect(historyTab.getAttribute('aria-selected')).toBe('true')
  view.value = { ...view.value, label: '执行中', tone: 'info' }
  await nextTick()
  expect(historyTab.getAttribute('aria-selected')).toBe('true')
})
```

- [ ] **Step 3: 实现 `AgentThreadHistory.vue`**

Props 使用 readonly 类型：

```ts
interface Props {
  threads: readonly AgentThreadSummary[]
  activeThreadId: string | null
  loading: boolean
  error: boolean
  creating: boolean
  switchingThreadId: string | null
}
```

标题使用 Vue 文本插值；活动项设置 `aria-current="true"`，`creating` 时禁用新建和所有切换，切换中的目标项禁用重复点击并显示固定进度文案。组件不持有 API、不访问 `localStorage`、不显示正文或附件。

- [ ] **Step 4: 实现 `AgentWorkspaceSidebar.vue`**

组件内部持有：

```ts
type SidebarTab = 'details' | 'history'
const props = defineProps<{ view: WorkspaceView }>()
const activeTab = ref<SidebarTab>('details')
```

窄屏由 `props.view.executionPanelMode !== 'sidebar'` 推导；抽屉初始打开规则继续使用 `drawer-open`/`drawer-closed`，不另装依赖。Tab 键盘移动后调用 `focus()`；面板使用稳定 `id` 与 `aria-controls`/`aria-labelledby`。抽屉入口显示 `props.view.label` 和 `props.view.tone`，Escape 关闭抽屉。

- [ ] **Step 5: 收敛 `AgentExecutionPanel.vue`**

删除组件中的 viewport、drawer trigger、overlay、aside 外壳，只保留任务目标、工具调用、确认卡、错误、产物下载内容。原 `confirm`、`cancel`、`replan`、`skip-tc-inv`、`replace-file` emits 和所有公开文案不变，避免破坏 Task 9 已验证的确认状态机。

- [ ] **Step 6: 运行侧栏组件门禁并记录 GREEN**

Run:

```powershell
cd tms-frontend
npm run test -- --run src/pages/tos-agent/tosAgentPage.component.test.ts
npm run lint
npm run typecheck
```

Expected: 历史列表、Tab、抽屉、ExecutionPanel 回归全部通过。

---

### Task 6: 页面历史加载、新建、切换与竞态编排

**Files:**
- Modify: `tms-frontend/src/pages/tos-agent/TosAgentPage.vue`
- Modify: `tms-frontend/src/pages/tos-agent/tosAgentPage.component.test.ts`
- Modify: `tms-frontend/src/pages/tos-agent/tos-agent.scss`
- Modify: `.superpowers/sdd/2026-08-14-tos-supervised-agent-workspace/fixed-chat-history-report.md`

**Interfaces:**
- Consumes: Task 2 的后端接口；Task 3 的 `listAgentThreads`、`upsertThreadSummary`、`hasUnsavedComposerInput`；Task 4 的 `threadId`/滚动/提交接口；Task 5 的 sidebar/history emits。
- Produces: 一个活动 Thread 的稳定页面编排；历史列表失败不影响当前对话；最后一次切换请求获胜；切换成功才关闭旧 SSE。

- [ ] **Step 1: 写首次加载和历史失败隔离 RED 测试**

先把 `listAgentThreads: vi.fn()` 加入测试文件现有 `apiMocks`，并在 `beforeEach` 中默认返回当前 Thread 摘要。随后增加：

```ts
it('loads the current thread and history independently', async () => {
  apiMocks.listAgentThreads.mockRejectedValueOnce(new Error('C:\\private\\db.sqlite'))
  apiMocks.getAgentThread.mockResolvedValueOnce(threadFixture())
  window.localStorage.setItem('tos:agent:last-thread-id', threadId)
  mount(TosAgentPage)
  await flushUi()

  expect(document.body.textContent).toContain('发票核对')
  expect(document.body.textContent).toContain('暂时无法加载历史对话。')
  expect(document.body.textContent).not.toContain('C:\\private\\db.sqlite')
})
```

历史加载不能控制全页 `loading`，不能关闭当前 SSE，不能清空草稿。

- [ ] **Step 2: 写安全切换 RED 测试**

覆盖：

1. 无草稿直接切换。
2. 有草稿/文件时 `window.confirm` 取消，零 GET、零状态变化。
3. 切换 GET 失败，原 Thread、草稿、文件、SSE 保持。
4. A→B 快速切换，B 先返回后 A 的晚响应被丢弃。
5. 切换成功清旧确认凭据、持久化新 ID、创建新 SSE、消息到最后。
6. 后台 running Thread 可切走，页面不调用 cancel。

关键断言：

```ts
const targetId = 'd'.repeat(32)
const targetThread = { ...threadFixture(), threadId: targetId, title: '目标会话' }
const targetThreadRequest = deferred<AgentThread>()
const closeOldStream = vi.fn()
apiMocks.getAgentThread.mockReturnValueOnce(targetThreadRequest.promise)
eventStreamMocks.openAgentEventStream
  .mockResolvedValueOnce(closeOldStream)
  .mockResolvedValueOnce(vi.fn())

expect(closeOldStream).not.toHaveBeenCalled()
targetThreadRequest.resolve(targetThread)
await flushUi()
expect(closeOldStream).toHaveBeenCalledTimes(1)
expect(document.querySelector(`[data-thread-id="${targetId}"]`)?.getAttribute('aria-current')).toBe('true')
expect(localStorage.getItem('tos:agent:last-thread-id')).toBe(targetId)
```

- [ ] **Step 3: 写新建会话 RED 测试**

新建成功后清草稿/文件、关闭旧 SSE、把“新对话”置顶并连接新 SSE；失败保留原状态。带未发送内容时沿用同一个确认文案：

```ts
const DISCARD_DRAFT_MESSAGE = '当前有未发送内容，切换后将丢失。确定继续吗？'
```

- [ ] **Step 4: 写跨 Thread SSE/确认凭据隔离 RED 测试**

切换后手动触发旧 SSE 的 message/error/open/reconnect 回调，断言零 GET、零 timeline 写入、零 challenge。目标 Thread 为 `awaiting_confirmation` 时只领取一次 challenge；旧 Run token 无法用于新 Run。`confirmation_challenge_issued` 事件仍只进 timeline，不形成 challenge 自激循环。

- [ ] **Step 5: 实现独立历史和切换请求状态**

在 `TosAgentPage.vue` 增加：

```ts
const threadSummaries = ref<readonly AgentThreadSummary[]>(Object.freeze([]))
const historyLoading = ref(false)
const historyError = ref(false)
const creatingThread = ref(false)
const switchingThreadId = ref<string | null>(null)
let historyRequestId = 0
let creationRequestId = 0
let threadSwitchRequestId = 0
```

`loadThreadSummaries` 只更新历史 refs，并拒绝过期响应：

```ts
async function loadThreadSummaries(): Promise<void> {
  const requestId = ++historyRequestId
  historyLoading.value = true
  historyError.value = false
  try {
    const summaries = await listAgentThreads(50)
    if (disposed || requestId !== historyRequestId) return
    threadSummaries.value = thread.value
      ? upsertThreadSummary(summaries, thread.value)
      : summaries
  } catch {
    if (!disposed && requestId === historyRequestId) historyError.value = true
  } finally {
    if (requestId === historyRequestId) historyLoading.value = false
  }
}
```

所有异常直接转换为固定历史状态，不能把异常文本写入 DOM 或当前 Run 错误。

- [ ] **Step 6: 实现“成功后再切断旧连接”的激活流程**

```ts
async function activateThreadSnapshot(snapshot: AgentThread): Promise<void> {
  snapshotCoordinator.invalidateForUserInput()
  mutationRequestId += 1
  challengeRequestId += 1
  closeEventStream?.()
  closeEventStream = null
  if (currentRun.value) clearConfirmation(currentRun.value)
  confirmationReady.value = false
  pageState.value = applyAgentThreadSnapshot(createInitialTosAgentPageState(), snapshot)
  draft.value = ''
  composerFiles.value = []
  savePersistedThreadId(window.localStorage, snapshot.threadId)
  threadSummaries.value = upsertThreadSummary(threadSummaries.value, snapshot)
  await connectEventStream(snapshot.threadId)
  await refreshConfirmationChallenge(pageState.value.currentRun)
}

async function switchConversation(threadId: string): Promise<void> {
  if (
    threadId === pageState.value.thread?.threadId
    || switchingThreadId.value === threadId
  ) return
  if (!confirmDiscardComposerInput()) return

  const requestId = ++threadSwitchRequestId
  switchingThreadId.value = threadId
  try {
    const snapshot = await getAgentThread(threadId)
    if (disposed || requestId !== threadSwitchRequestId) return
    await activateThreadSnapshot(snapshot)
  } catch {
    if (!disposed && requestId === threadSwitchRequestId) {
      errorMessage.value = '暂时无法切换历史对话。'
    }
  } finally {
    if (requestId === threadSwitchRequestId) switchingThreadId.value = null
  }
}
```

不要把旧 `pageState.timeline` 或 `lastEventId` 带入新 Thread；必须从 `createInitialTosAgentPageState()` 开始应用目标快照。

- [ ] **Step 7: 实现新建和摘要刷新**

`newConversation()` 使用同一“最后请求获胜”序列，创建成功后复用安全激活逻辑但不得再次 GET：

```ts
async function newConversation(): Promise<void> {
  if (creatingThread.value || !confirmDiscardComposerInput()) return
  const currentCreationRequestId = ++creationRequestId
  const requestId = ++threadSwitchRequestId
  switchingThreadId.value = null
  creatingThread.value = true
  try {
    const snapshot = await createAgentThread()
    if (
      disposed
      || currentCreationRequestId !== creationRequestId
      || requestId !== threadSwitchRequestId
    ) return
    await activateThreadSnapshot(snapshot)
  } catch {
    if (
      !disposed
      && currentCreationRequestId === creationRequestId
      && requestId === threadSwitchRequestId
    ) {
      errorMessage.value = '暂时无法新建对话。'
    }
  } finally {
    if (currentCreationRequestId === creationRequestId) creatingThread.value = false
  }
}
```

`confirmDiscardComposerInput()` 使用固定实现；仅存在未发送内容时才调用浏览器确认：

```ts
function confirmDiscardComposerInput(): boolean {
  if (!hasUnsavedComposerInput(draft.value, composerFiles.value)) return true
  return window.confirm(DISCARD_DRAFT_MESSAGE)
}
```

消息提交接口只返回 `AcceptedAgentRun`，因此提交被后端接受后先沿用现有 `refreshThread()` 获取完整快照，再用该快照 upsert 标题与状态；后续 SSE/GET refresh 得到变化时再次 upsert。禁止每个 SSE event 都重新请求完整历史列表，避免请求风暴。

- [ ] **Step 8: 接入新组件和固定布局**

模板形状保持：

```vue
<section class="tos-agent-workspace">
  <section class="tos-agent-workspace__conversation">
    <AgentConversationPane
      :thread-id="pageState.thread?.threadId ?? null"
      :messages="pageState.thread?.messages ?? []"
      :attachments="pageState.thread?.attachments ?? []"
      :run="pageState.currentRun"
    />
    <AgentComposer
      v-model="draft"
      :files="composerFiles"
      :submitting="submitting"
      :disabled="composerDisabled"
      :upload-progress="uploadProgress"
      @update:files="composerFiles = $event"
      @draft-change="handleDraftChange"
      @submit="submitMessage"
    />
  </section>

  <AgentWorkspaceSidebar :view="workspaceView">
    <template #details>
      <AgentExecutionPanel
        :run="currentRun"
        :attachments="thread?.attachments ?? []"
        :busy="actionBusy"
        :confirmation-ready="confirmationReady"
        @confirm="confirmRun"
        @cancel="cancelRun"
        @replan="createRecoveryPlan"
        @skip-tc-inv="skipTcInvoice"
        @replace-file="focusFileInput"
      />
    </template>
    <template #history>
      <AgentThreadHistory
        :threads="threadSummaries"
        :active-thread-id="pageState.thread?.threadId ?? null"
        :loading="historyLoading"
        :error="historyError"
        :creating="creatingThread"
        :switching-thread-id="switchingThreadId"
        @create="newConversation"
        @select="switchConversation"
        @retry="loadThreadSummaries"
      />
    </template>
  </AgentWorkspaceSidebar>
</section>
```

- [ ] **Step 9: 运行页面级和 Task 8/9 契约联合门禁**

Run:

```powershell
cd tms-frontend
npm run test -- --run src/pages/tos-agent/tosAgentPage.component.test.ts src/pages/tos-agent/tosAgentModel.test.ts src/pages/tos-agent/tosAgentApi.test.ts src/pages/tos-agent/tosAgentPageController.test.ts
npm run lint
npm run typecheck
```

Expected: 历史、SSE、confirmation WeakMap、submit/cancel 恢复、拖放和键盘测试全部通过。

---

### Task 7: 全量回归和真实页面验收

**Files:**
- Modify only if a real defect is found: files already listed in Tasks 1–6
- Modify: `.superpowers/sdd/2026-08-14-tos-supervised-agent-workspace/fixed-chat-history-report.md`

**Interfaces:**
- Consumes: Tasks 1–6 的完整实现。
- Produces: 可复查的本地验证报告；不产生提交、远端分支或部署产物。

- [ ] **Step 1: 运行后端联合回归**

Run:

```powershell
cd tms-backend
python -W error -m unittest tests.test_tos_agent_store tests.test_tos_agent_service tests.test_tos_agent_api tests.test_tos_agent_orchestrator tests.test_tos_agent_tool_registry -v
python -m compileall api\tos_agent_api.py modules\tos_agent
```

Expected: 全部业务断言通过；平台 symlink skip 必须记录数量和原因。

- [ ] **Step 2: 运行前端完整门禁**

Run:

```powershell
cd tms-frontend
npm run test
npm run lint
npm run typecheck
npm run build
```

Expected: 四条命令 exit 0；只允许记录仓库既有且不影响本功能的构建警告。

- [ ] **Step 3: 运行前端直连边界检查**

Run:

```powershell
cd D:\project\TOS-main\.worktrees\jessca-local-agent-poc
node --test scripts\engineering\frontend-direct-fetch-boundary.test.mjs
```

Expected: 组件没有新增直接 `fetch`，历史请求仍通过 feature API/backendClient。

- [ ] **Step 4: 使用已启动的本地服务验证桌面页面**

执行本步骤前读取并使用 `playwright` skill。使用 Playwright 打开 `http://127.0.0.1:5174/#/agent`，在 1440×900 下检查：

1. 发送至少 8 轮短消息，记录 `.tos-agent-page` 和对话卡片高度；首轮和末轮高度差不超过 2px。
2. 页面外层 `scrollHeight - clientHeight` 不因消息增加持续增长；消息容器自身 `scrollHeight` 增长并出现滚动条。
3. 上滚超过 80px 后新消息不改变 `scrollTop`，出现“回到最新”；点击后到底。
4. `Enter` 发消息、`Shift+Enter` 保留换行；中文输入法组合期间 Enter 不触发网络请求。
5. 右侧切到“历史对话”，新建第二会话并在两个会话间切换；标题来自各自第一条消息。
6. 切回等待确认的 Thread 时只出现一次有效确认凭据流程，不出现连续 challenge 请求。

截图保存到已忽略的本地报告目录，不加入 Git。

- [ ] **Step 5: 验证窄屏抽屉**

在 390×844 下检查：抽屉能打开/关闭，Tab 键盘语义仍正确，消息区和编辑器不重叠，历史列表独立滚动，文件条和发送按钮不横向溢出。

- [ ] **Step 6: 检查文件范围和文本质量**

只读检查：

```powershell
git status --short --branch
git diff --check
```

再用 PowerShell 对计划内变更文件检查 UTF-8、无 BOM/NUL、末尾换行、无尾随空白和无 merge marker。确认不存在 `git add`、commit、push、merge 或部署结果。

- [ ] **Step 7: 完成本地报告**

报告必须逐项记录：每个任务的 RED 失败原因、GREEN 计数、完整命令、真实页面桌面/窄屏结果、已知平台 skip、当前分支和“仅本地测试，未执行任何 Git 写入/上传/合并/部署”。若任一验收未通过，明确标为未完成，不能宣称功能完成。

## Final Acceptance Checklist

- [ ] 长对话只扩大消息容器的 `scrollHeight`，不扩大工作台或整页高度。
- [ ] 初次加载/切换到最后一条；用户上滚后不抢滚动位置，按钮可回到最新。
- [ ] `Enter`、`Shift+Enter`、IME、空内容、busy 和重复按键行为全部有自动化测试。
- [ ] 历史接口严格 1–50、固定 400、安全四字段、稳定倒序。
- [ ] 第一条用户消息在原事务内生成标题，回滚和不覆盖行为有测试。
- [ ] 历史加载失败不影响当前对话；切换失败保留旧 Thread/SSE/草稿。
- [ ] 快速切换、旧 SSE、旧 challenge 和旧确认凭据不能污染活动 Thread。
- [ ] 右侧双 Tab 与窄屏抽屉满足 ARIA 和键盘要求。
- [ ] 前后端专项、联合回归、lint、typecheck、build、direct-fetch 和真实页面验收通过。
- [ ] 未执行 Git 写入、Gitea 上传、main 合并或服务器部署。

# OC Available Batch Enhancement Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 TOS 内完成 OC 工厂主数据、All Styles/Factory OC 批量维护、正确的 Season/Pack 计算、Y/N 批量设置、完整表头、排序、汇总工厂显示和跨客户端自动刷新。

**Architecture:** 保留 Vue 3 + TypeScript + Element Plus 前端、FastAPI + Python 后端和 MySQL 持久化。后端新增幂等 OC schema 迁移、工厂主数据、事务型批量 API 和 revision 版本号；前端新增纯函数批量编辑模型及轻量 revision watcher，再分别接入三个业务页面。

**Tech Stack:** Vue 3 Composition API、TypeScript、Element Plus、Vite/Vitest、Python 3、FastAPI、Pydantic、PyMySQL、openpyxl、MySQL。

## Global Constraints

- 全程保留现有 TOS 技术栈，不接入简道云等第三方 SaaS，不新增付费表格组件或其他运行依赖。
- Factory OC、All Styles FC Quantity、Release Order Quantity 的输入、存储和计算单位为 pcs；OC Available 展示和导出单位为 K，最多三位小数。
- 2026 年默认 Season 为 `SS26`、`FW26`、`SS27`；动态列必须来自这些 Season 下数据库中的实际 Pack。
- FC Month 与 FC Quantity 必须同时填写或同时为空；同空数据不贡献 Forecast 或 Planned 数量，但保留实际 Pack 和 Working Number 归属以映射 Release Existing。
- 默认 Y/N：`Existing >= Forecast` 且 `Forecast > 0` 时为 Y，否则为 N；N 的 Planned 为 `max(Forecast - Existing, 0)`。
- 工厂初始主数据固定为 `1L8006/DDSLT`、`1L8012/VENT`、`3LP001/XO`；本次不修改其他业务模块的工厂映射。
- 批量 API 单次最多处理 1,000 条，并使用全批次事务和 `updated_at` 乐观并发校验。
- OC Available 仅在 revision 变化时刷新；激活页面每 10 秒检查一次，存在未保存编辑时不得覆盖本地缓冲区。
- 保留现有单条 CRUD、Excel 导入、模板、导出和旧 API 路径；新增能力不得形成 breaking change。
- 所有 Git 暂存必须显式列出本任务文件，严禁暂存或恢复用户已有删除 `scripts/server/deploy-beijing-from-local.ps1`。
- 不硬编码连接串、密码、Token、Cookie 或服务器私有配置。

---

## File Map

### Backend schema and persistence

- Create: `tms-backend/utils/oc_schema.py` — OC 专属幂等迁移、初始工厂、revision 表。
- Modify: `tms-backend/utils/mysql_store.py` — 新安装 DDL，并在 `ensure_schema()` 中调用 OC 迁移。
- Modify: `tms-backend/utils/oc_store.py` — 工厂主数据、筛选、批量事务、revision、Y/N 批量持久化。
- Modify: `tms-backend/api/oc_schemas.py` — 可空字段配对校验、工厂和批量请求契约。
- Modify: `tms-backend/api/oc_master_data_api.py` — 工厂、筛选选项和批量 CRUD 路由。
- Modify: `tms-backend/api/oc_available_api.py` — Season/Pack 查询、排序、Y/N 批量和 revision 路由。
- Modify: `tms-backend/modules/oc_master_data_module.py` — 可空 Forecast Excel 解析和 pcs 表头。
- Modify: `tms-backend/modules/oc_available_module.py` — Season/Pack 计算、排序、汇总工厂和完整导出表头。

### Backend tests

- Create: `tms-backend/tests/test_oc_schema.py` — 迁移幂等性和初始数据契约。
- Create: `tms-backend/tests/test_oc_schemas.py` — Pydantic 跨字段及批量上限测试。
- Modify: `tms-backend/tests/test_oc_store_contract.py` — 新表、参数化多选、事务和 revision 契约。
- Modify: `tms-backend/tests/test_oc_master_data_module.py` — 可空 Forecast、模板表头和导入边界。
- Modify: `tms-backend/tests/test_oc_master_data_api.py` — 工厂、筛选和批量 API。
- Modify: `tms-backend/tests/test_oc_available_module.py` — 实际 Pack、部分下单、汇总、排序、导出。
- Modify: `tms-backend/tests/test_oc_available_api.py` — Season/Pack、Y/N batch 和 revision API。

### Frontend shared OC feature

- Modify: `tms-frontend/src/features/oc/ocTypes.ts` — 新后端契约的完整类型。
- Modify: `tms-frontend/src/features/oc/ocApi.ts` — 工厂、筛选、batch、status batch、revision API client。
- Modify: `tms-frontend/src/features/oc/ocFormatters.ts` — `defaultSeasonsForYear()` 和 Factories 格式化。
- Modify: `tms-frontend/src/features/oc/ocFormatters.test.ts` — Season 默认值和工厂文本。
- Create: `tms-frontend/src/features/oc/ocBatchEditor.ts` — TSV 解析、矩阵粘贴和 batch 请求生成纯函数。
- Create: `tms-frontend/src/features/oc/ocBatchEditor.test.ts` — 批量编辑纯函数测试。
- Create: `tms-frontend/src/features/oc/ocRevision.ts` — 共享 revision 状态与刷新判定。
- Create: `tms-frontend/src/features/oc/ocRevision.test.ts` — revision 和脏数据保护测试。
- Create: `tms-frontend/src/features/oc/components/OcBatchToolbar.vue` — 两个主数据页共用批量命令工具栏。
- Create: `tms-frontend/src/features/oc/components/OcFactorySelect.vue` — Factory Code 下拉和 Factory 自动显示。
- Modify: `tms-frontend/src/features/oc/oc-page.scss` — 编辑态、错误态、固定工具栏、响应式表格样式。

### Frontend pages and navigation

- Create: `tms-frontend/src/pages/database-factories/DatabaseFactoriesPage.vue` — 工厂主数据页面。
- Create: `tms-frontend/src/pages/database-factories/databaseFactoriesPageSource.test.ts` — 工厂页面源码契约。
- Modify: `tms-frontend/src/pages/database-all-styles/DatabaseAllStylesPage.vue` — 多选筛选和批量编辑。
- Modify: `tms-frontend/src/pages/database-all-styles/databaseAllStylesPageSource.test.ts` — All Styles 页面契约。
- Modify: `tms-frontend/src/pages/database-factory-oc/DatabaseFactoryOcPage.vue` — 月份生成和批量编辑。
- Create: `tms-frontend/src/pages/database-factory-oc/factoryOcPageModel.ts` — 工厂/月范围展开和冲突检测纯函数。
- Create: `tms-frontend/src/pages/database-factory-oc/factoryOcPageModel.test.ts` — 月份生成模型测试。
- Modify: `tms-frontend/src/pages/database-factory-oc/databaseFactoryOcPageSource.test.ts` — Factory OC 页面契约。
- Create: `tms-frontend/src/pages/sophia-oc-available/useSophiaOcAvailable.ts` — 页面查询、排序、Y/N 和 revision 状态。
- Create: `tms-frontend/src/pages/sophia-oc-available/useSophiaOcAvailable.test.ts` — 页面模型测试。
- Modify: `tms-frontend/src/pages/sophia-oc-available/SophiaOcAvailablePage.vue` — 实际 Pack 表、完整表头和批量状态交互。
- Modify: `tms-frontend/src/pages/sophia-oc-available/sophiaOcAvailablePageSource.test.ts` — Sophia 页面源码契约。
- Modify: `tms-frontend/src/domain/moduleCatalog.ts` — 新增 Database / Factories。
- Modify: `tms-frontend/src/domain/moduleCatalog.test.ts` — Database 分组顺序。
- Modify: `tms-frontend/src/app/router.ts` — Factories 页面组件接线。
- Modify: `tms-frontend/src/app/router.test.ts` — Factories 路由真实组件测试。

### Documentation

- Modify: `tms-backend/README.md` — 新 API、单位、迁移和专项测试。
- Modify: `tms-frontend/README.md` — 新页面和批量/revision 边界。
- Modify: `docs/tos-database-design.md` — 新表、可空字段和索引。
- Keep: `docs/superpowers/specs/2026-08-10-oc-available-batch-enhancement-design.md` — 已确认设计依据。

---

### Task 1: Add idempotent OC schema migration

**Files:**
- Create: `tms-backend/utils/oc_schema.py`
- Modify: `tms-backend/utils/mysql_store.py`
- Create: `tms-backend/tests/test_oc_schema.py`
- Modify: `tms-backend/tests/test_oc_store_contract.py`

**Interfaces:**
- Consumes: `mysql_store.ensure_schema()` 提供的活动 DictCursor。
- Produces: `ensure_oc_schema(cursor: Any) -> None`，供 `mysql_store.ensure_schema()` 在基础 DDL 后调用。

- [ ] **Step 1: Write failing schema contract tests**

Add assertions for the two new tables, nullable Forecast columns, generated month key, revised unique index, three factory seeds, and repeatable migration calls:

```python
def test_schema_contains_factory_master_and_revision_tables(self) -> None:
    ddl = "\n".join(mysql_store.SCHEMA_DDL)
    self.assertIn("CREATE TABLE IF NOT EXISTS tos_oc_factories", ddl)
    self.assertIn("CREATE TABLE IF NOT EXISTS tos_oc_data_revision", ddl)
    self.assertIn("fc_month_key", ddl)
    self.assertIn("uq_tos_oc_all_styles_business_v2", ddl)

def test_default_factories_are_stable(self) -> None:
    self.assertEqual(
        DEFAULT_OC_FACTORIES,
        (("1L8006", "DDSLT"), ("1L8012", "VENT"), ("3LP001", "XO")),
    )
```

- [ ] **Step 2: Run schema tests and verify failure**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_oc_schema tests.test_oc_store_contract -v
```

Expected: FAIL because `oc_schema.py`, the tables, and the v2 unique index do not exist.

- [ ] **Step 3: Implement migration helper and new-install DDL**

Create this public boundary in `oc_schema.py`:

```python
DEFAULT_OC_FACTORIES: tuple[tuple[str, str], ...] = (
    ("1L8006", "DDSLT"),
    ("1L8012", "VENT"),
    ("3LP001", "XO"),
)

def ensure_oc_schema(cursor: Any) -> None:
    _make_forecast_columns_nullable(cursor)
    _ensure_forecast_month_key(cursor)
    _seed_factories_from_business_tables(cursor)
    _seed_confirmed_factories(cursor)
    cursor.execute(
        "INSERT INTO tos_oc_data_revision (id, revision) VALUES (1, 0) "
        "ON DUPLICATE KEY UPDATE id = VALUES(id)"
    )
```

Update `SCHEMA_DDL` so fresh installs use:

```sql
fc_month CHAR(7) NULL,
fc_quantity DECIMAL(18, 2) NULL,
fc_month_key CHAR(7) GENERATED ALWAYS AS (COALESCE(fc_month, '')) STORED,
UNIQUE KEY uq_tos_oc_all_styles_business_v2
  (working_number, factory_code, pack, fc_month_key)
```

Call `ensure_oc_schema(cursor)` after all `SCHEMA_DDL` statements and before `_seed_default_tos_modules(cursor)`. Migration helpers must query `information_schema.COLUMNS` and `information_schema.STATISTICS` before every ALTER/DROP/ADD so a second call performs no destructive statement.

- [ ] **Step 4: Run schema tests and verify pass**

Run:

```powershell
cd tms-backend
python -m unittest tests.test_oc_schema tests.test_oc_store_contract -v
```

Expected: PASS; captured SQL contains no duplicate ALTER on a simulated second migration.

- [ ] **Step 5: Commit schema migration**

```powershell
git add tms-backend/utils/oc_schema.py tms-backend/utils/mysql_store.py tms-backend/tests/test_oc_schema.py tms-backend/tests/test_oc_store_contract.py
git commit -m "feat: 添加 OC 工厂主数据与版本表迁移"
```

### Task 2: Add factory master persistence and APIs

**Files:**
- Modify: `tms-backend/api/oc_schemas.py`
- Modify: `tms-backend/utils/oc_store.py`
- Modify: `tms-backend/api/oc_master_data_api.py`
- Create: `tms-backend/tests/test_oc_schemas.py`
- Modify: `tms-backend/tests/test_oc_store_contract.py`
- Modify: `tms-backend/tests/test_oc_master_data_api.py`

**Interfaces:**
- Consumes: `tos_oc_factories` and `tos_oc_data_revision` from Task 1.
- Produces: `list_oc_factories()`, `create_oc_factory()`, `update_oc_factory()`, `set_oc_factory_active()`, `get_oc_master_filter_options()`, `get_oc_revision()` and factory/filter HTTP endpoints.

- [ ] **Step 1: Write failing schema, store, and API tests**

Cover uppercase code normalization, duplicate code rejection, current-name lookup, soft disable, disabled-factory exclusion, case-insensitive partial search, and structured filter options:

```python
def test_factory_payload_normalizes_code(self) -> None:
    payload = FactoryPayload(factory_code=" 1l8006 ", factory_name=" DDSLT ")
    self.assertEqual(payload.factory_code, "1L8006")
    self.assertEqual(payload.factory_name, "DDSLT")

def test_factory_list_search_is_parameterized(self) -> None:
    sql, params = _build_factory_filters(search="dds")
    self.assertIn("LIKE %s", sql)
    self.assertNotIn("dds", sql)
    self.assertEqual(params, ("%dds%", "%dds%"))
```

API tests must assert `PATCH /oc-master-data/factories/1L8006/status` changes only `is_active`, and `GET /oc-master-data/filter-options` returns `factories`, `seasons`, `packs`, `months`, and `merchs`.

- [ ] **Step 2: Run focused tests and verify failure**

```powershell
cd tms-backend
python -m unittest tests.test_oc_schemas tests.test_oc_store_contract tests.test_oc_master_data_api -v
```

Expected: FAIL because factory schemas, store functions, and routes are absent.

- [ ] **Step 3: Implement factory schemas, store functions, and routes**

Add explicit Pydantic contracts:

```python
class FactoryPayload(BaseModel):
    factory_code: str = Field(min_length=1, max_length=32)
    factory_name: str = Field(min_length=1, max_length=128)

class FactoryUpdatePayload(BaseModel):
    factory_name: str = Field(min_length=1, max_length=128)

class FactoryStatusPayload(BaseModel):
    is_active: bool
```

Add these exact public store signatures: `list_oc_factories(*, search: str = "", include_inactive: bool = False) -> list[dict[str, Any]]`, `create_oc_factory(payload: dict[str, Any], actor: str) -> dict[str, Any]`, `update_oc_factory(factory_code: str, factory_name: str, actor: str) -> dict[str, Any] | None`, `set_oc_factory_active(factory_code: str, is_active: bool, actor: str) -> dict[str, Any] | None`, `get_oc_master_filter_options() -> dict[str, Any]`, and `get_oc_revision() -> dict[str, Any]`.

All write functions must call `_increment_oc_revision(cursor)` before their transaction commit. Query display names with `COALESCE(f.factory_name, business_table.factory_name)` while retaining the snapshot column.

- [ ] **Step 4: Run focused tests and verify pass**

```powershell
cd tms-backend
python -m unittest tests.test_oc_schemas tests.test_oc_store_contract tests.test_oc_master_data_api -v
```

Expected: PASS with parameterized SQL and one commit per write.

- [ ] **Step 5: Commit factory master backend**

```powershell
git add tms-backend/api/oc_schemas.py tms-backend/utils/oc_store.py tms-backend/api/oc_master_data_api.py tms-backend/tests/test_oc_schemas.py tms-backend/tests/test_oc_store_contract.py tms-backend/tests/test_oc_master_data_api.py
git commit -m "feat: 添加 OC 工厂主数据接口"
```

### Task 3: Add optional Forecast validation and transactional batch CRUD

**Files:**
- Modify: `tms-backend/api/oc_schemas.py`
- Modify: `tms-backend/modules/oc_master_data_module.py`
- Modify: `tms-backend/utils/oc_store.py`
- Modify: `tms-backend/api/oc_master_data_api.py`
- Modify: `tms-backend/tests/test_oc_schemas.py`
- Modify: `tms-backend/tests/test_oc_master_data_module.py`
- Modify: `tms-backend/tests/test_oc_store_contract.py`
- Modify: `tms-backend/tests/test_oc_master_data_api.py`

**Interfaces:**
- Consumes: active factory lookup and `_increment_oc_revision()` from Task 2.
- Produces: `AllStyleBatchRequest`, `FactoryCapacityBatchRequest`, `save_all_styles_batch()` and `save_factory_capacities_batch()`.

- [ ] **Step 1: Write failing optional-field and batch transaction tests**

Add Pydantic pair validation tests:

```python
def test_all_style_allows_both_forecast_fields_empty(self) -> None:
    payload = AllStylePayload(**base_style, fc_month=None, fc_quantity=None)
    self.assertIsNone(payload.fc_month)
    self.assertIsNone(payload.fc_quantity)

def test_all_style_rejects_half_complete_forecast(self) -> None:
    with self.assertRaises(ValidationError):
        AllStylePayload(**base_style, fc_month="2026-09", fc_quantity=None)
```

Add store/API tests for 1,000 item acceptance, 1,001 item rejection, full rollback after a row conflict, `expected_updated_at` mismatch returning 409, and disabled/unknown factory rejection. Assert the batch request has concrete create/update/delete values and returns counts plus revision.

- [ ] **Step 2: Run focused tests and verify failure**

```powershell
cd tms-backend
python -m unittest tests.test_oc_schemas tests.test_oc_master_data_module tests.test_oc_store_contract tests.test_oc_master_data_api -v
```

Expected: FAIL because optional pair validation and batch endpoints are not implemented.

- [ ] **Step 3: Implement schemas, workbook parsing, store transactions, and routes**

Use a model validator for the pair rule:

```python
@model_validator(mode="after")
def validate_forecast_pair(self) -> "AllStylePayload":
    if (self.fc_month is None) != (self.fc_quantity is None):
        raise ValueError("FC Month 与 FC Quantity 必须同时填写或同时为空。")
    return self
```

Define concrete batch item types:

```python
class BatchDeleteItem(BaseModel):
    id: int = Field(gt=0)
    expected_updated_at: datetime

class AllStyleBatchUpdate(BaseModel):
    id: int = Field(gt=0)
    expected_updated_at: datetime
    values: AllStylePayload

class AllStyleBatchCreate(BaseModel):
    values: AllStylePayload

class AllStyleBatchRequest(BaseModel):
    creates: list[AllStyleBatchCreate] = Field(default_factory=list)
    updates: list[AllStyleBatchUpdate] = Field(default_factory=list)
    deletes: list[BatchDeleteItem] = Field(default_factory=list)

class FactoryCapacityBatchCreate(BaseModel):
    values: FactoryCapacityPayload

class FactoryCapacityBatchUpdate(BaseModel):
    id: int = Field(gt=0)
    expected_updated_at: datetime
    values: FactoryCapacityPayload

class FactoryCapacityBatchRequest(BaseModel):
    creates: list[FactoryCapacityBatchCreate] = Field(default_factory=list)
    updates: list[FactoryCapacityBatchUpdate] = Field(default_factory=list)
    deletes: list[BatchDeleteItem] = Field(default_factory=list)
```

Validate `len(creates) + len(updates) + len(deletes) <= 1000`. Factory capacity uses equivalent typed items and keeps Month/OC required.

Update workbook parsing so a row with both Forecast cells blank yields `None`, while exactly one blank raises a row-numbered error. Emit new template headers `FC Quantity (pcs)` and `OC (pcs)` while continuing to accept existing `FC Quantity (Pieces)`, `FC Quantity`, `OC (Pieces)`, `OC`, and `Capacity` aliases.

Batch store functions must use one connection and transaction, resolve factory names from `tos_oc_factories`, update rows with `WHERE id = %s AND updated_at = %s`, roll back on any mismatch, and increment revision once after all operations succeed.

Extend list filters with repeated query parameters. `_build_all_styles_filters()` must accept `seasons`, `packs`, `factory_codes`, `months`, and `merchs` sequences; `_build_capacity_filters()` must accept `factory_codes` and `months`. Build every IN clause from `%s` placeholders, normalize user search with trim, and compare Pack/Season/Working Number/Factory Code/Factory/Merch through an explicit case-insensitive expression. Keep the existing singular `pack`, `factory_code`, and `month` query parameters as compatibility aliases and merge them into the sequence filters.

Add revision increments to existing single create/update/delete and Excel bulk-upsert paths, not only to the new batch routes.

- [ ] **Step 4: Run focused tests and verify pass**

```powershell
cd tms-backend
python -m unittest tests.test_oc_schemas tests.test_oc_master_data_module tests.test_oc_store_contract tests.test_oc_master_data_api -v
```

Expected: PASS; a simulated third-row conflict results in one rollback, zero commits, and HTTP 409.

- [ ] **Step 5: Commit batch master-data backend**

```powershell
git add tms-backend/api/oc_schemas.py tms-backend/modules/oc_master_data_module.py tms-backend/utils/oc_store.py tms-backend/api/oc_master_data_api.py tms-backend/tests/test_oc_schemas.py tms-backend/tests/test_oc_master_data_module.py tms-backend/tests/test_oc_store_contract.py tms-backend/tests/test_oc_master_data_api.py
git commit -m "feat: 支持 OC 主数据批量事务维护"
```

### Task 4: Correct Season/Pack calculation, summary, sorting, and export

**Files:**
- Modify: `tms-backend/modules/oc_available_module.py`
- Modify: `tms-backend/utils/oc_store.py`
- Modify: `tms-backend/tests/test_oc_available_module.py`
- Modify: `tms-backend/tests/test_oc_store_contract.py`

**Interfaces:**
- Consumes: nullable All Styles rows and factory display names from Tasks 1-3.
- Produces: `default_seasons_for_year()`, extended `calculate_oc_matrix()`, structured summary factories, incomplete Forecast warnings, deterministic sort, and corrected workbooks.

- [ ] **Step 1: Write failing calculation and export tests**

Use data where `season="SS27"` and actual packs are `SS27 RC ANIMAL PACK- WOMEN` and `SS27 RC LIBERTY PACK`. Assert:

```python
self.assertEqual(default_seasons_for_year(2026), ["SS26", "FW26", "SS27"])
self.assertEqual(result["packs"], [
    "SS27 RC ANIMAL PACK- WOMEN",
    "SS27 RC LIBERTY PACK",
])
self.assertNotIn("SS27", result["packs"])
```

Add tests for partial order `forecast=100000`, `existing=30000`, default N, planned 70000; manual Y planned 0; null Forecast rows excluded with warning; Factory then Month default sorting; reverse Factory sorting; and summary factories returned as structured code/name values.

Export tests must assert headers exactly include `OC`, `Existing Order Qtty`, `Planned Total Order`, `OC available`, actual Pack names, Y/N columns, and `Unit: K`.

- [ ] **Step 2: Run calculation tests and verify failure**

```powershell
cd tms-backend
python -m unittest tests.test_oc_available_module tests.test_oc_store_contract -v
```

Expected: FAIL because defaults are still named packs, summary only has `factory_count`, and headers are abbreviated.

- [ ] **Step 3: Implement corrected calculation contract**

Change the public signature to:

```python
def calculate_oc_matrix(
    styles: list[dict[str, Any]],
    capacities: list[dict[str, Any]],
    release_orders: list[dict[str, Any]],
    overrides: list[dict[str, Any]],
    *,
    year: int,
    factory_codes: Sequence[str],
    seasons: Sequence[str],
    packs: Sequence[str],
    months: Sequence[str] = (),
    sort_by: str = "factory_code",
    sort_order: str = "asc",
) -> dict[str, Any]:
```

Skip rows where both Forecast fields are null and append one warning with count/examples. Preserve the confirmed default status and remaining Planned formula. Build each summary row with:

```python
"factories": [
    {"factory_code": code, "factory_name": name}
    for code, name in sorted(factory_pairs)
],
"factory_count": len(factory_pairs),
```

Keep `factory_count` in the API for compatibility, but do not use it as the visible Factories value. Implement matrix sorting with a fixed key-function map, not dynamic evaluation or SQL fragments.

- [ ] **Step 4: Run calculation tests and verify pass**

```powershell
cd tms-backend
python -m unittest tests.test_oc_available_module tests.test_oc_store_contract -v
```

Expected: PASS for actual Pack columns, partial ordering, summary factories, sort directions, null warnings, and workbook headers.

- [ ] **Step 5: Commit corrected OC calculation**

```powershell
git add tms-backend/modules/oc_available_module.py tms-backend/utils/oc_store.py tms-backend/tests/test_oc_available_module.py tms-backend/tests/test_oc_store_contract.py
git commit -m "fix: 修正 OC Available 的 Season 和 Pack 计算"
```

### Task 5: Extend OC Available API with filters, status batch, sorting, and revision

**Files:**
- Modify: `tms-backend/api/oc_schemas.py`
- Modify: `tms-backend/utils/oc_store.py`
- Modify: `tms-backend/api/oc_available_api.py`
- Modify: `tms-backend/tests/test_oc_schemas.py`
- Modify: `tms-backend/tests/test_oc_store_contract.py`
- Modify: `tms-backend/tests/test_oc_available_api.py`

**Interfaces:**
- Consumes: calculation contract from Task 4 and revision persistence from Task 2.
- Produces: repeated-query Season/Pack/month filters, `StatusOverrideBatchRequest`, `/status-overrides/batch`, `/revision`, and backward-compatible single-status API.

- [ ] **Step 1: Write failing API and store tests**

Assert `/filters?year=2026&seasons=SS27` returns:

```json
{
  "year": 2026,
  "seasons": ["SS26", "FW26", "SS27"],
  "packs": [
    {"season": "SS27", "pack": "SS27 RC ANIMAL PACK- WOMEN"},
    {"season": "SS27", "pack": "SS27 RC LIBERTY PACK"}
  ]
}
```

Add tests that repeated `factory_codes`, `seasons`, `packs`, and `months` reach `_matrix()`, invalid `sort_by` returns 422, a batch with Y/N/null performs upsert/upsert/delete in one commit, and `/revision` returns revision plus timestamp.

- [ ] **Step 2: Run API tests and verify failure**

```powershell
cd tms-backend
python -m unittest tests.test_oc_schemas tests.test_oc_store_contract tests.test_oc_available_api -v
```

Expected: FAIL because filter response and batch/revision routes are absent.

- [ ] **Step 3: Implement API contracts and store batch operation**

Define:

```python
class StatusOverrideBatchCell(BaseModel):
    factory_code: str = Field(min_length=1, max_length=64)
    order_month: str = Field(pattern=MONTH_PATTERN)
    pack: str = Field(min_length=1, max_length=64)
    status: Literal["Y", "N"] | None = None

class StatusOverrideBatchRequest(BaseModel):
    cells: list[StatusOverrideBatchCell] = Field(min_length=1, max_length=1000)
```

`status=None` means delete the manual override and restore calculated status. Implement `save_status_overrides_batch(cells, actor)` with one transaction and one revision increment. Keep `PUT /status-overrides` by delegating its single cell to the new store function.

Update `replace_release_orders()` so a successful new Release snapshot increments revision in the same transaction. A duplicate-file no-op must return the existing batch without incrementing revision. Add matching contract assertions for commit and revision SQL.

Use FastAPI repeated-list query parameters and a `Literal` whitelist for `sort_by`/`sort_order`. Export must consume the same query object as matrix so order remains identical.

- [ ] **Step 4: Run the complete OC backend suite**

```powershell
cd tms-backend
python -m unittest tests.test_oc_schema tests.test_oc_schemas tests.test_oc_master_data_module tests.test_oc_available_module tests.test_oc_store_contract tests.test_oc_master_data_api tests.test_oc_available_api -v
```

Expected: PASS with no existing OC endpoint regressions.

- [ ] **Step 5: Commit OC API extensions**

```powershell
git add tms-backend/api/oc_schemas.py tms-backend/utils/oc_store.py tms-backend/api/oc_available_api.py tms-backend/tests/test_oc_schemas.py tms-backend/tests/test_oc_store_contract.py tms-backend/tests/test_oc_available_api.py
git commit -m "feat: 添加 OC 批量状态与自动刷新接口"
```

### Task 6: Build typed frontend OC batch and revision foundations

**Files:**
- Modify: `tms-frontend/src/features/oc/ocTypes.ts`
- Modify: `tms-frontend/src/features/oc/ocApi.ts`
- Modify: `tms-frontend/src/features/oc/ocFormatters.ts`
- Modify: `tms-frontend/src/features/oc/ocFormatters.test.ts`
- Create: `tms-frontend/src/features/oc/ocBatchEditor.ts`
- Create: `tms-frontend/src/features/oc/ocBatchEditor.test.ts`
- Create: `tms-frontend/src/features/oc/ocRevision.ts`
- Create: `tms-frontend/src/features/oc/ocRevision.test.ts`
- Create: `tms-frontend/src/features/oc/components/OcBatchToolbar.vue`
- Create: `tms-frontend/src/features/oc/components/OcFactorySelect.vue`

**Interfaces:**
- Consumes: Tasks 2, 3, and 5 HTTP response/request shapes.
- Produces: typed API functions, `parseClipboardMatrix()`, `applyClipboardMatrix()`, `buildBatchRequest()`, `markOcRevision()`, `shouldReloadOcData()`, and two reusable components.

- [ ] **Step 1: Write failing pure-function and formatter tests**

Use concrete clipboard input:

```typescript
expect(parseClipboardMatrix('1L8006\t2026-09\t230000\r\n1L8012\t2026-09\t200000')).toEqual([
  ['1L8006', '2026-09', '230000'],
  ['1L8012', '2026-09', '200000'],
])

expect(defaultSeasonsForYear(2026)).toEqual(['SS26', 'FW26', 'SS27'])
expect(formatFactories([
  { factory_code: '1L8006', factory_name: 'DDSLT' },
  { factory_code: '3LP001', factory_name: 'XO' },
])).toBe('1L8006 - DDSLT, 3LP001 - XO')
```

Test matrix paste starting at a middle column, row creation when pasted data exceeds current rows, unchanged-row omission from batch requests, delete/update/create grouping, and revision decisions for clean versus dirty buffers.

- [ ] **Step 2: Run focused Vitest and verify failure**

```powershell
cd tms-frontend
npm run test -- src/features/oc/ocFormatters.test.ts src/features/oc/ocBatchEditor.test.ts src/features/oc/ocRevision.test.ts
```

Expected: FAIL because the new files and functions do not exist.

- [ ] **Step 3: Implement types, API client, pure helpers, and components**

Add exact shared types:

```typescript
export interface OcPackOption { season: string; pack: string }
export interface OcFactoryRecord extends OcFactoryOption {
  is_active: boolean
  updated_at: string
}
export interface BatchUpdate<T> { id: number; expected_updated_at: string; values: T }
export interface BatchDelete { id: number; expected_updated_at: string }
export interface BatchCreate<T> { values: T }
export interface BatchSaveResponse {
  created_count: number
  updated_count: number
  deleted_count: number
  revision: number
}
export interface BatchRequest<T> {
  creates: BatchCreate<T>[]
  updates: BatchUpdate<T>[]
  deletes: BatchDelete[]
}
export interface OcRevisionResponse { revision: number; updated_at: string }
export interface OcDraftRow<T> {
  key: string
  id?: number
  expectedUpdatedAt?: string
  values: T
  original?: T
  deleted: boolean
}
export interface StatusOverrideBatchCell {
  factory_code: string
  order_month: string
  pack: string
  status: 'Y' | 'N' | null
}
export interface StatusOverrideBatchRequest { cells: StatusOverrideBatchCell[] }
export type OcSortBy = 'factory_code' | 'factory_name' | 'month' | 'capacity_value'
  | 'existing_order_quantity' | 'planned_total_order' | 'oc_available'
export type OcSortOrder = 'asc' | 'desc'
export interface OcQuery {
  year: number
  factoryCodes: string[]
  seasons: string[]
  packs: string[]
  months: string[]
  sortBy: OcSortBy
  sortOrder: OcSortOrder
}
export interface OcFiltersResponse {
  year: number
  factories: OcFactoryOption[]
  seasons: string[]
  packs: OcPackOption[]
  months: string[]
}
export interface OcMasterFilterOptions {
  factories: OcFactoryOption[]
  seasons: string[]
  packs: OcPackOption[]
  months: string[]
  merchs: string[]
}
export interface OcSummaryRow {
  month: string
  factories: OcFactoryOption[]
  factory_count: number
  capacity_value: QuantityValue
  existing_order_quantity: QuantityValue
  planned_total_order: QuantityValue
  oc_available: QuantityValue
}
```

Change `AllStyleRecord.fc_month` and `fc_quantity` to nullable, retain `factory_name` in response types, and make new write payloads send Factory Code while allowing the compatibility Factory field expected by existing endpoints.

Implement:

```typescript
export function parseClipboardMatrix(text: string): string[][]
export function applyClipboardMatrix<T extends Record<string, unknown>>(
  rows: T[],
  matrix: string[][],
  startRow: number,
  startColumn: number,
  columns: readonly (keyof T)[],
  createRow: () => T,
): T[]
export function buildBatchRequest<T>(rows: readonly OcDraftRow<T>[]): BatchRequest<T>
```

`OcBatchToolbar` emits `begin`, `add`, `duplicate`, `delete`, `save`, and `cancel`; `OcFactorySelect` emits the selected code and resolved factory record. Use existing Element Plus controls and AppIcon/lucide-backed icons already available in the project.

Add API functions with these exact names and request paths:

```typescript
export function saveAllStylesBatch(payload: BatchRequest<AllStylePayload>) {
  return requestBackendJson<BatchSaveResponse>({
    method: 'POST', path: '/api/oc-master-data/all-styles/batch', body: payload,
  })
}
export function saveFactoryCapacitiesBatch(payload: BatchRequest<FactoryCapacityPayload>) {
  return requestBackendJson<BatchSaveResponse>({
    method: 'POST', path: '/api/oc-master-data/factory-capacities/batch', body: payload,
  })
}
export function getOcRevision() {
  return requestBackendJson<OcRevisionResponse>({ path: '/api/oc-available/revision' })
}
export function saveStatusOverridesBatch(payload: StatusOverrideBatchRequest) {
  return requestBackendJson<BatchSaveResponse>({
    method: 'PUT', path: '/api/oc-available/status-overrides/batch', body: payload,
  })
}
export function listOcFactories(search = '', includeInactive = false) {
  return requestBackendJson<OcFactoryRecord[]>({
    path: `/api/oc-master-data/factories${buildQuery({
      search, include_inactive: includeInactive ? 'true' : undefined,
    })}`,
  })
}
export function createOcFactory(payload: { factory_code: string; factory_name: string }) {
  return requestBackendJson<OcFactoryRecord>({
    method: 'POST', path: '/api/oc-master-data/factories', body: payload,
  })
}
export function updateOcFactory(factoryCode: string, factoryName: string) {
  return requestBackendJson<OcFactoryRecord>({
    method: 'PUT', path: `/api/oc-master-data/factories/${encodeURIComponent(factoryCode)}`,
    body: { factory_name: factoryName },
  })
}
export function setOcFactoryActive(factoryCode: string, isActive: boolean) {
  return requestBackendJson<OcFactoryRecord>({
    method: 'PATCH',
    path: `/api/oc-master-data/factories/${encodeURIComponent(factoryCode)}/status`,
    body: { is_active: isActive },
  })
}
export function getOcMasterFilterOptions() {
  return requestBackendJson<OcMasterFilterOptions>({
    path: '/api/oc-master-data/filter-options',
  })
}
```

- [ ] **Step 4: Run focused tests, typecheck, and lint**

```powershell
cd tms-frontend
npm run test -- src/features/oc/ocFormatters.test.ts src/features/oc/ocBatchEditor.test.ts src/features/oc/ocRevision.test.ts
npm run typecheck
npm run lint
```

Expected: PASS with no `any`, direct fetch, or lint violations.

- [ ] **Step 5: Commit frontend foundations**

```powershell
git add tms-frontend/src/features/oc/ocTypes.ts tms-frontend/src/features/oc/ocApi.ts tms-frontend/src/features/oc/ocFormatters.ts tms-frontend/src/features/oc/ocFormatters.test.ts tms-frontend/src/features/oc/ocBatchEditor.ts tms-frontend/src/features/oc/ocBatchEditor.test.ts tms-frontend/src/features/oc/ocRevision.ts tms-frontend/src/features/oc/ocRevision.test.ts tms-frontend/src/features/oc/components/OcBatchToolbar.vue tms-frontend/src/features/oc/components/OcFactorySelect.vue
git commit -m "feat: 添加 OC 前端批量编辑基础能力"
```

### Task 7: Add Database / Factories page and navigation

**Files:**
- Create: `tms-frontend/src/pages/database-factories/DatabaseFactoriesPage.vue`
- Create: `tms-frontend/src/pages/database-factories/databaseFactoriesPageSource.test.ts`
- Modify: `tms-frontend/src/domain/moduleCatalog.ts`
- Modify: `tms-frontend/src/domain/moduleCatalog.test.ts`
- Modify: `tms-frontend/src/app/router.ts`
- Modify: `tms-frontend/src/app/router.test.ts`
- Modify: `tms-frontend/src/features/oc/oc-page.scss`

**Interfaces:**
- Consumes: factory API functions and `OcFactoryRecord` from Task 6.
- Produces: canonical route `/database/factories` with route name `database-factories`.

- [ ] **Step 1: Write failing catalog, router, and page source tests**

Require Database order:

```typescript
expect(databaseModules.map((module) => module.id)).toEqual([
  'database-factories',
  'database-all-styles',
  'database-factory-oc',
])
```

Source tests must require filterable search, create/edit dialog, active switch, loading/error/empty states, and no free-form Factory Code edit after creation.

- [ ] **Step 2: Run focused frontend tests and verify failure**

```powershell
cd tms-frontend
npm run test -- src/domain/moduleCatalog.test.ts src/app/router.test.ts src/pages/database-factories/databaseFactoriesPageSource.test.ts
```

Expected: FAIL because page, route, and module definition do not exist.

- [ ] **Step 3: Implement Factories page, module catalog, route, and styles**

Add module metadata:

```typescript
{
  id: 'database-factories',
  path: '/database/factories',
  routeName: 'database-factories',
  title: 'Database / Factories',
  titleEn: 'Database / Factories',
  navLabel: 'Factories',
  navLabelEn: 'Factories',
  group: 'database',
  category: 'data',
  stage: 'production',
  description: '维护 OC 工厂代码和名称',
  descriptionEn: 'Maintain OC factory codes and names',
  order: 5,
}
```

Use an unframed work surface matching existing OC pages. The table must show code, name, active state, updated time, edit action, and loading/error/empty states. Deactivation requires confirmation and clearly states that historical data remains.

- [ ] **Step 4: Run focused tests, typecheck, and build**

```powershell
cd tms-frontend
npm run test -- src/domain/moduleCatalog.test.ts src/app/router.test.ts src/pages/database-factories/databaseFactoriesPageSource.test.ts
npm run typecheck
npm run build
```

Expected: PASS and `/database/factories` resolves to the real page component.

- [ ] **Step 5: Commit factory management UI**

```powershell
git add tms-frontend/src/pages/database-factories/DatabaseFactoriesPage.vue tms-frontend/src/pages/database-factories/databaseFactoriesPageSource.test.ts tms-frontend/src/domain/moduleCatalog.ts tms-frontend/src/domain/moduleCatalog.test.ts tms-frontend/src/app/router.ts tms-frontend/src/app/router.test.ts tms-frontend/src/features/oc/oc-page.scss
git commit -m "feat: 添加 Database 工厂管理页面"
```

### Task 8: Upgrade All Styles to multi-filter batch editing

**Files:**
- Modify: `tms-frontend/src/pages/database-all-styles/DatabaseAllStylesPage.vue`
- Modify: `tms-frontend/src/pages/database-all-styles/databaseAllStylesPageSource.test.ts`
- Modify: `tms-frontend/src/features/oc/oc-page.scss`

**Interfaces:**
- Consumes: batch helpers/components/API from Task 6 and factory route from Task 7.
- Produces: All Styles filter/query model and transactional batch editor.

- [ ] **Step 1: Write failing All Styles page contract tests**

Require source evidence for:

```typescript
expect(pageSource).toContain('multiple')
expect(pageSource).toContain('filterable')
expect(pageSource).toContain('OcBatchToolbar')
expect(pageSource).toContain('OcFactorySelect')
expect(pageSource).toContain('@paste')
expect(pageSource).toContain('saveAllStylesBatch')
expect(pageSource).toContain('FC Quantity (pcs)')
expect(pageSource).toContain('资料待补充')
```

Also require column chooser, selected-row operations, batch error display, conflict banner, loading/error/empty states, and a link to `/database/factories`.

- [ ] **Step 2: Run focused page tests and verify failure**

```powershell
cd tms-frontend
npm run test -- src/pages/database-all-styles/databaseAllStylesPageSource.test.ts src/features/oc/ocBatchEditor.test.ts
```

Expected: FAIL because the current page only supports single-row dialogs and text inputs.

- [ ] **Step 3: Implement All Styles batch workflow**

Replace free-text exact filters with filterable multi-selects for Season, Pack, Factory, FC Month, and Merch while retaining a partial search input. In batch mode:

- Keep a draft copy separate from loaded records.
- Render inputs only in editable cells.
- Track focused row/column for matrix paste.
- Use `OcFactorySelect` to set both code and display name.
- Allow new rows, duplicate selection, selected delete, and batch field fill.
- Treat FC Month/FC Quantity both blank as valid and half-complete as a cell error.
- Show create/update/delete counts before calling `saveAllStylesBatch()`.
- On 409, preserve draft values and mark conflicting rows.
- When revision changes during dirty editing, show a reload banner instead of overwriting drafts.

Keep single-row dialog, Excel import, template, and export as compatibility paths.

- [ ] **Step 4: Run All Styles tests, typecheck, lint, and build**

```powershell
cd tms-frontend
npm run test -- src/pages/database-all-styles/databaseAllStylesPageSource.test.ts src/features/oc/ocBatchEditor.test.ts src/features/oc/ocRevision.test.ts
npm run typecheck
npm run lint
npm run build
```

Expected: PASS; no text overflow or missing loading/error/empty state in the compiled page.

- [ ] **Step 5: Commit All Styles batch UI**

```powershell
git add tms-frontend/src/pages/database-all-styles/DatabaseAllStylesPage.vue tms-frontend/src/pages/database-all-styles/databaseAllStylesPageSource.test.ts tms-frontend/src/features/oc/oc-page.scss
git commit -m "feat: 支持 All Styles 批量编辑和多选筛选"
```

### Task 9: Upgrade Factory OC with month generation and batch editing

**Files:**
- Modify: `tms-frontend/src/pages/database-factory-oc/DatabaseFactoryOcPage.vue`
- Create: `tms-frontend/src/pages/database-factory-oc/factoryOcPageModel.ts`
- Create: `tms-frontend/src/pages/database-factory-oc/factoryOcPageModel.test.ts`
- Modify: `tms-frontend/src/pages/database-factory-oc/databaseFactoryOcPageSource.test.ts`
- Modify: `tms-frontend/src/features/oc/oc-page.scss`

**Interfaces:**
- Consumes: batch helpers/components/API from Task 6 and factory master from Task 7.
- Produces: `generateFactoryMonthRows(factoryCodes, startMonth, endMonth, existingKeys)` page helper and batch capacity workflow.

- [ ] **Step 1: Write failing Factory OC source and month-generation tests**

Create `factoryOcPageModel.ts` with these exact types and function:

```typescript
export interface GeneratedFactoryMonthRow {
  factory_code: string
  capacity_month: string
  capacity_value: null
}
export interface FactoryMonthGenerationResult {
  rows: GeneratedFactoryMonthRow[]
  conflicts: string[]
}
export function generateFactoryMonthRows(
  factoryCodes: string[],
  startMonth: string,
  endMonth: string,
  existingKeys: ReadonlySet<string>,
): FactoryMonthGenerationResult
```

Assert three factories across September-December produce 12 unique rows and existing `1L8006/2026-09` is reported as a conflict rather than overwritten. When end month is earlier than start month, throw `RangeError("结束月份不能早于开始月份。")` and render that message in the dialog.

Source tests must require `OC (pcs)`, factory multi-select, month range, generate action, paste, batch save, thousand formatting, multi-select filters, and management link.

- [ ] **Step 2: Run focused tests and verify failure**

```powershell
cd tms-frontend
npm run test -- src/pages/database-factory-oc/factoryOcPageModel.test.ts src/pages/database-factory-oc/databaseFactoryOcPageSource.test.ts src/features/oc/ocBatchEditor.test.ts
```

Expected: FAIL because month generation and batch editing are absent.

- [ ] **Step 3: Implement Factory OC batch and month generation UX**

Add a compact generator dialog with Factory multi-select, start month, and end month. Generate unsaved draft rows sorted by Factory Code then Month. OC may be blank in the draft but must be present and non-negative before save. Show duplicate keys in a conflict list and do not modify their loaded values.

Use filterable multi-select Factory and Month filters, case-insensitive partial search, `OcBatchToolbar`, clipboard matrix paste, batch fill, conflict handling, revision banner, and existing import/export compatibility actions.

- [ ] **Step 4: Run Factory OC tests, typecheck, lint, and build**

```powershell
cd tms-frontend
npm run test -- src/pages/database-factory-oc/factoryOcPageModel.test.ts src/pages/database-factory-oc/databaseFactoryOcPageSource.test.ts src/features/oc/ocBatchEditor.test.ts src/features/oc/ocRevision.test.ts
npm run typecheck
npm run lint
npm run build
```

Expected: PASS; generated rows remain stable while values are entered and duplicate keys do not overwrite existing records.

- [ ] **Step 5: Commit Factory OC batch UI**

```powershell
git add tms-frontend/src/pages/database-factory-oc/DatabaseFactoryOcPage.vue tms-frontend/src/pages/database-factory-oc/factoryOcPageModel.ts tms-frontend/src/pages/database-factory-oc/factoryOcPageModel.test.ts tms-frontend/src/pages/database-factory-oc/databaseFactoryOcPageSource.test.ts tms-frontend/src/features/oc/oc-page.scss
git commit -m "feat: 支持 Factory OC 按月份批量维护"
```

### Task 10: Upgrade Sophia OC Available display, Y/N batch, sorting, and auto-refresh

**Files:**
- Create: `tms-frontend/src/pages/sophia-oc-available/useSophiaOcAvailable.ts`
- Create: `tms-frontend/src/pages/sophia-oc-available/useSophiaOcAvailable.test.ts`
- Modify: `tms-frontend/src/pages/sophia-oc-available/SophiaOcAvailablePage.vue`
- Modify: `tms-frontend/src/pages/sophia-oc-available/sophiaOcAvailablePageSource.test.ts`
- Modify: `tms-frontend/src/features/oc/oc-page.scss`

**Interfaces:**
- Consumes: new `OcFiltersResponse`, matrix/status/revision API and formatters from Task 6.
- Produces: `useSophiaOcAvailable()` composable that owns filters, matrix, selection, sort, bulk status, export, and polling lifecycle.

- [ ] **Step 1: Write failing composable and page contract tests**

Test default Year=2026 selects `SS26/FW26/SS27`, derives only actual Pack options, creates explicit batch cells for all filtered rows versus selected rows, formats Factories text, maps sort events to API query, and reloads only when revision changes.

Source contract must require:

```typescript
expect(pageSource).toContain('Existing Order Qtty')
expect(pageSource).toContain('Planned Total Order')
expect(pageSource).toContain('OC available')
expect(pageSource).toContain('Unit: K')
expect(pageSource).toContain('sortable="custom"')
expect(pageSource).toContain('@selection-change')
expect(pageSource).toContain('批量设为 Y')
expect(pageSource).toContain('恢复默认')
```

- [ ] **Step 2: Run focused Sophia tests and verify failure**

```powershell
cd tms-frontend
npm run test -- src/pages/sophia-oc-available/useSophiaOcAvailable.test.ts src/pages/sophia-oc-available/sophiaOcAvailablePageSource.test.ts src/features/oc/ocRevision.test.ts
```

Expected: FAIL because the composable and new table contract do not exist.

- [ ] **Step 3: Implement composable and page UI**

Expose this page model shape:

```typescript
export interface SophiaOcAvailableModel {
  year: Ref<number>
  selectedSeasons: Ref<string[]>
  selectedPacks: Ref<string[]>
  selectedFactoryCodes: Ref<string[]>
  selectedMonths: Ref<string[]>
  selectedRows: Ref<OcDetailRow[]>
  matrix: Ref<OcMatrixResponse>
  loadMatrix(): Promise<void>
  applyStatus(pack: string, status: 'Y' | 'N' | null, scope: 'filtered' | 'selected'): Promise<void>
  changeSort(sortBy: OcSortBy, sortOrder: OcSortOrder): Promise<void>
}
```

Render one quantity column and one Y/N column per actual Pack. Column-header actions apply to the filtered scope; selected-row toolbar actions apply to selected rows; cell controls send one cell. Confirm batch count before mutation and reload after success.

Render summary Factories through `formatFactories(row.factories)`, not `factory_count`. Use complete PPT names and `Unit: K`. Set default sort to Factory Code ASC then Month ASC; custom sort and export share the query.

Use `onActivated`, `onDeactivated`, `onBeforeUnmount`, and `document.visibilityState` so revision polling runs every 10 seconds only while active/visible and never leaks timers.

- [ ] **Step 4: Run Sophia tests and the full frontend suite**

```powershell
cd tms-frontend
npm run test -- src/pages/sophia-oc-available/useSophiaOcAvailable.test.ts src/pages/sophia-oc-available/sophiaOcAvailablePageSource.test.ts src/features/oc/ocFormatters.test.ts src/features/oc/ocRevision.test.ts
npm run test
npm run typecheck
npm run lint
npm run build
```

Expected: all Vitest, typecheck, lint, and Vite build checks PASS.

- [ ] **Step 5: Commit Sophia OC Available UI**

```powershell
git add tms-frontend/src/pages/sophia-oc-available/useSophiaOcAvailable.ts tms-frontend/src/pages/sophia-oc-available/useSophiaOcAvailable.test.ts tms-frontend/src/pages/sophia-oc-available/SophiaOcAvailablePage.vue tms-frontend/src/pages/sophia-oc-available/sophiaOcAvailablePageSource.test.ts tms-frontend/src/features/oc/oc-page.scss
git commit -m "feat: 完善 OC Available 展示和自动刷新"
```

### Task 11: Update documentation and run end-to-end verification

**Files:**
- Modify: `tms-backend/README.md`
- Modify: `tms-frontend/README.md`
- Modify: `docs/tos-database-design.md`
- Verify: all files from Tasks 1-10

**Interfaces:**
- Consumes: complete backend/frontend feature set.
- Produces: synchronized engineering documentation and verification evidence suitable for branch review.

- [ ] **Step 1: Update active documentation**

Document:

- `/api/oc-master-data/factories`, filter options, both batch endpoints.
- `/api/oc-available/status-overrides/batch` and `/revision`.
- FC nullable pair rule and Factory OC required OC.
- Season versus actual Pack behavior.
- `tos_oc_factories`, `tos_oc_data_revision`, generated `fc_month_key`, indexes, migration order, and rollback note.
- Frontend `/database/factories`, batch edit/paste, month generation, revision polling, and dirty-buffer protection.

- [ ] **Step 2: Run complete backend and frontend verification**

```powershell
cd D:\project\TOS-main\tms-backend
python -m unittest tests.test_oc_schema tests.test_oc_schemas tests.test_oc_master_data_module tests.test_oc_available_module tests.test_oc_store_contract tests.test_oc_master_data_api tests.test_oc_available_api -v

cd D:\project\TOS-main
npm run check:backend
npm run check:frontend
```

Expected: all checks PASS. If a repository-wide unrelated failure references the pre-existing deleted deployment script, record it separately and do not restore that file.

- [ ] **Step 3: Start local backend and frontend in local mode**

```powershell
cd D:\project\TOS-main
npm run dev:backend:restart
npm run check:backend-version
npm run dev:frontend:local
```

Expected: backend responds at `http://127.0.0.1:8000`, frontend at `http://127.0.0.1:5174`, and both report the current product version. Keep the frontend process running for browser verification.

- [ ] **Step 4: Perform Playwright workflow and visual verification**

Verify desktop 1440x900 and mobile 390x844:

1. `/database/factories`: add a disposable local test factory, rename it, deactivate it, and verify dropdown exclusion.
2. `/database/all-styles`: paste multiple rows, verify optional Forecast pair errors, save, filter using lowercase partial text, copy back to clipboard, and verify column chooser.
3. `/database/factory-oc`: generate three factories across four months, paste OC values, verify conflict handling and thousand formatting.
4. `/sophia/oc-available`: select SS27, confirm only actual Pack columns, batch Y/N for filtered/selected scopes, restore one default, sort by Factory, verify full headers and summary Factories.
5. With OC Available open, change Factory OC in another tab and confirm refresh within 10 seconds.
6. Capture screenshots and inspect text fit, horizontal scrolling, loading, error, empty, edit, and conflict states; verify no overlap at either viewport.

Expected: every workflow succeeds, canvas/table content is nonblank, controls remain stable, and no text overlaps or layout shifts occur.

- [ ] **Step 5: Commit documentation and verification-ready state**

```powershell
git add tms-backend/README.md tms-frontend/README.md docs/tos-database-design.md docs/superpowers/specs/2026-08-10-oc-available-batch-enhancement-design.md docs/superpowers/plans/2026-08-10-oc-available-batch-enhancement.md
git commit -m "docs: 更新 OC 批量维护设计与验证说明"
```

Before staging, run `git status --short --branch` and confirm `scripts/server/deploy-beijing-from-local.ps1` remains unstaged and untouched.

---

## Final Acceptance Checklist

- [ ] Factory Code 下拉能自动填充当前 Factory 名称，三条初始工厂正确，新增/改名/停用可用。
- [ ] All Styles 和 Factory OC 支持插入、复制、删除、Excel 矩阵粘贴、批量修改和原子保存。
- [ ] 3 个工厂 x 12 个月可一次生成 36 条 Factory OC 草稿。
- [ ] FC Month/FC Quantity 同空可保存，半空被拒绝；同空数据不贡献 Forecast/Planned，但仍展示实际 Pack 并映射 Release Existing。
- [ ] 所有关键筛选是已有值的可搜索多选，搜索大小写不敏感且支持部分匹配。
- [ ] Year=2026 默认 Season 正确，Pack 列只使用真实 Pack，不出现名为 SS26/FW26/SS27 的虚假 Pack。
- [ ] 明细表头完整，单位为 K，Factory OC/FC Quantity 输入标签为 pcs。
- [ ] Y/N 支持过滤范围批量、选中行批量、单格覆盖和恢复默认。
- [ ] 部分下单 100,000/30,000 的 Planned 为 70,000，默认状态为 N。
- [ ] Summary Factories 显示 `1L8006 - DDSLT, 3LP001 - XO`，不显示数量代替名称。
- [ ] 默认按 Factory/Month 排序，用户排序和导出顺序一致。
- [ ] 其他客户端变更后 OC Available 在 10 秒内刷新，未保存批量编辑不被覆盖。
- [ ] 后端专项测试、前端全量测试、typecheck、lint、build 和浏览器验证全部通过。

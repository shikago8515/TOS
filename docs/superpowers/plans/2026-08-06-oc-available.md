# OC Available Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 TOS 中交付可维护、可导入、可计算和可导出的工厂剩余产能 MVP。

**Architecture:** FastAPI 提供两个边界清晰的 OC router，业务模块负责 Excel 与纯计算，`oc_store.py` 负责 MySQL 事务。Vue 3 页面通过共享 backend client 访问接口，主数据页面与计算页面共享类型和格式化函数。

**Tech Stack:** Python 3、FastAPI、Pydantic、PyMySQL、openpyxl、Vue 3、TypeScript、Element Plus、Vitest。

## Global Constraints

- Factory OC、All Styles FC Quantity 和 Release Order Quantity 以件为输入、存储和计算单位；OC Available 页面和导出以千件（K pcs）展示并保留三位小数。
- 不新增前后端依赖，不实现单元格样式编辑。
- 所有 Python 新函数必须有类型提示，TypeScript 不使用无理由 `any`。
- 上传文件和用户可见错误遵循仓库现有安全边界。
- 未经用户明确要求，不执行 `git add`、`commit` 或 `push`。

---

### Task 1: OC 领域计算与 Excel 解析

**Files:**
- Create: `tms-backend/modules/oc_available_module.py`
- Create: `tms-backend/modules/oc_master_data_module.py`
- Create: `tms-backend/tests/test_oc_available_module.py`
- Create: `tms-backend/tests/test_oc_master_data_module.py`

**Interfaces:**
- Produces: `calculate_oc_matrix(styles, capacities, release_orders, overrides, year, factory_codes, packs) -> dict[str, Any]`
- Produces: `parse_all_styles_workbook(path, file_label) -> list[dict[str, Any]]`
- Produces: `parse_factory_capacity_workbook(path, file_label) -> list[dict[str, Any]]`
- Produces: `parse_release_orders_workbook(path, file_label) -> list[dict[str, Any]]`
- Produces: workbook builders returning `io.BytesIO`.

- [ ] Write calculation tests covering no orders, partial orders, completed orders, manual overrides, missing capacity, multi-factory summary and ambiguous Working Number mappings.
- [ ] Run `python -m unittest tests.test_oc_available_module -v` and verify the new tests fail because the module does not exist.
- [ ] Implement normalized month, decimal conversion, Working Number mapping, Pack status and detail/summary aggregation.
- [ ] Write workbook parsing tests with header rows after cover rows, aliases, invalid month/date, negative quantities and missing headers.
- [ ] Run `python -m unittest tests.test_oc_master_data_module tests.test_oc_available_module -v` until all tests pass.

### Task 2: MySQL schema and OC store

**Files:**
- Modify: `tms-backend/utils/mysql_store.py`
- Create: `tms-backend/utils/oc_store.py`
- Create: `tms-backend/tests/test_oc_store_contract.py`

**Interfaces:**
- Produces: CRUD functions for all styles and factory capacities.
- Produces: `replace_release_orders(batch, rows) -> dict[str, Any]` as one transaction.
- Produces: `load_oc_calculation_inputs(year, factory_codes, packs) -> dict[str, list[dict[str, Any]]]`.
- Produces: `upsert_status_override(payload) -> dict[str, Any]`.

- [ ] Add tests that inspect `SCHEMA_DDL` for required tables, unique keys and indexes.
- [ ] Run `python -m unittest tests.test_oc_store_contract -v` and verify missing OC schema failures.
- [ ] Add five OC DDL entries to `SCHEMA_DDL`.
- [ ] Implement parameterized SQL, pagination, filtering, upsert, delete, import batch and snapshot replacement functions in `oc_store.py`.
- [ ] Run `python -m unittest tests.test_oc_store_contract -v` and verify all contract tests pass.

### Task 3: Master-data FastAPI

**Files:**
- Create: `tms-backend/api/oc_schemas.py`
- Create: `tms-backend/api/oc_master_data_api.py`
- Create: `tms-backend/tests/test_oc_master_data_api.py`
- Modify: `tms-backend/main.py`

**Interfaces:**
- Consumes: master-data parsers/exporters and `oc_store` CRUD functions.
- Produces: `/api/oc-master-data/all-styles/*` and `/api/oc-master-data/factory-capacities/*`.

- [ ] Add TestClient tests for list/create/update/delete validation, `.xlsx` rejection, import diagnostics, template and export responses while mocking store writes.
- [ ] Run `python -m unittest tests.test_oc_master_data_api -v` and verify route/module failures.
- [ ] Implement Pydantic request/response models and master-data router with sanitized exceptions.
- [ ] Register the router in `main.py`.
- [ ] Run `python -m unittest tests.test_oc_master_data_module tests.test_oc_master_data_api -v` and verify all tests pass.

### Task 4: OC Available FastAPI

**Files:**
- Create: `tms-backend/api/oc_available_api.py`
- Create: `tms-backend/tests/test_oc_available_api.py`
- Modify: `tms-backend/main.py`

**Interfaces:**
- Consumes: release parser, calculation function, exporters and `oc_store`.
- Produces: `/api/oc-available/release-orders/import`, `/filters`, `/matrix`, `/status-overrides` and `/export`.

- [ ] Add TestClient tests for filter parsing, matrix response, Release snapshot upload, status override validation and both export views.
- [ ] Run `python -m unittest tests.test_oc_available_api -v` and verify failures before implementation.
- [ ] Implement the router, temporary upload cleanup, SHA-256 calculation and safe user-visible errors.
- [ ] Register the router in `main.py`.
- [ ] Run all four OC backend test modules and verify they pass.

### Task 5: 前端目录、路由和共享 OC client

**Files:**
- Modify: `tms-frontend/src/domain/moduleCatalog.ts`
- Modify: `tms-frontend/src/domain/moduleCatalog.test.ts`
- Modify: `tms-frontend/src/app/router.ts`
- Modify: `tms-frontend/src/app/router.test.ts`
- Create: `tms-frontend/src/features/oc/ocTypes.ts`
- Create: `tms-frontend/src/features/oc/ocApi.ts`
- Create: `tms-frontend/src/features/oc/ocFormatters.ts`
- Create: `tms-frontend/src/features/oc/ocFormatters.test.ts`

**Interfaces:**
- Produces: `database-all-styles`, `database-factory-oc` and `sophia-oc-available` route entries.
- Produces: typed CRUD/import/query/export functions through `requestBackendJson`, `postFormData` and `requestBackendBlob`.

- [ ] Extend catalog tests to require the Database group, two Database modules and Sophia OC Available ordering.
- [ ] Add formatter tests for K display, month normalization and default Packs.
- [ ] Run `npm run test -- moduleCatalog ocFormatters` in `tms-frontend` and verify failures.
- [ ] Implement catalog entries, typed API client and formatters.
- [ ] Register lazy page imports in `router.ts` and update router tests.
- [ ] Run the focused Vitest files until they pass.

### Task 6: All Styles and Factory OC pages

**Files:**
- Create: `tms-frontend/src/pages/database-all-styles/DatabaseAllStylesPage.vue`
- Create: `tms-frontend/src/pages/database-factory-oc/DatabaseFactoryOcPage.vue`
- Create: `tms-frontend/src/features/oc/OcMasterDataToolbar.vue`
- Create: `tms-frontend/src/features/oc/oc-page.scss`
- Create: `tms-frontend/src/pages/database-all-styles/databaseAllStylesPageSource.test.ts`
- Create: `tms-frontend/src/pages/database-factory-oc/databaseFactoryOcPageSource.test.ts`

**Interfaces:**
- Consumes: typed functions from `features/oc/ocApi.ts`.
- Produces: online CRUD, filters, pagination, import, template and export user flows.

- [ ] Add source-level tests requiring loading/error/empty states, CRUD dialogs, import controls and pagination.
- [ ] Run the two source tests and verify they fail because pages do not exist.
- [ ] Implement full-width work-focused pages using Element Plus table, dialogs, upload and icon buttons.
- [ ] Add scoped responsive styles and ensure long values do not overflow cells or controls.
- [ ] Run focused source tests and frontend typecheck.

### Task 7: OC Available page

**Files:**
- Create: `tms-frontend/src/pages/sophia-oc-available/SophiaOcAvailablePage.vue`
- Create: `tms-frontend/src/pages/sophia-oc-available/sophiaOcAvailablePageSource.test.ts`
- Modify: `tms-frontend/src/features/oc/oc-page.scss`

**Interfaces:**
- Consumes: filter, matrix, override, Release import and export functions.
- Produces: detail/summary views with dynamic Pack columns and editable Y/N.

- [ ] Add source test requirements for Year/Factory/Pack filters, multi-select, Release import, detail/summary views, missing OC, negative OC and export.
- [ ] Run the source test and verify it fails before the page exists.
- [ ] Implement filter toolbar, dynamic table columns, status select, warning panel, summary table, loading/error/empty states and export controls.
- [ ] Add responsive constraints and stable table dimensions.
- [ ] Run the focused source test, typecheck and frontend test suite.

### Task 8: Integration verification and documentation

**Files:**
- Modify: `tms-backend/README.md`
- Modify: `tms-frontend/README.md`

**Interfaces:**
- Documents: module routes, API prefixes, Excel headers, calculation formula and validation commands.

- [ ] Run OC backend tests and the existing Sophia/Tina regression tests.
- [ ] Run `npm run check:frontend` from the repository root.
- [ ] Run `npm run check:backend` from the repository root.
- [ ] Start the local backend and frontend using the documented development scripts.
- [ ] Inspect all three routes at desktop and mobile widths, including loading, empty, error, dialogs and dynamic table overflow.
- [ ] Update both README files with the verified routes, API prefixes and Excel template headers.
- [ ] Run `git diff --check` and `git status --short --branch`; do not stage, commit or push.

### Task 9: Unit contract alignment

**Files:**
- Modify: `tms-backend/modules/oc_master_data_module.py`
- Modify: `tms-backend/modules/oc_available_module.py`
- Modify: `tms-backend/tests/test_oc_master_data_module.py`
- Modify: `tms-backend/tests/test_oc_available_module.py`
- Modify: `tms-backend/tests/test_oc_available_api.py`
- Modify: `tms-frontend/src/features/oc/ocFormatters.ts`
- Modify: `tms-frontend/src/features/oc/ocFormatters.test.ts`
- Modify: `tms-frontend/src/pages/database-all-styles/DatabaseAllStylesPage.vue`
- Modify: `tms-frontend/src/pages/database-factory-oc/DatabaseFactoryOcPage.vue`
- Modify: `tms-frontend/src/pages/sophia-oc-available/SophiaOcAvailablePage.vue`
- Modify: `tms-backend/README.md`
- Modify: `tms-frontend/README.md`

**Interfaces:**
- Keeps all API and database quantity values in pieces.
- Produces OC Available workbooks whose quantity values are divided by `Decimal("1000")` and whose headers include `K pcs`.
- Produces new master-data template headers with `(Pieces)` while retaining legacy header aliases.

- [ ] Add failing workbook tests for K-unit export values and headers.
- [ ] Add failing parser tests proving new `(Pieces)` headers are accepted while legacy headers remain accepted.
- [ ] Add a failing frontend formatter test proving one piece renders as `0.001` K pcs.
- [ ] Implement minimal workbook conversion, header aliases, labels and formatter precision changes.
- [ ] Run all OC backend tests and the full frontend check.
- [ ] Reinspect the three routes at desktop and 390px widths.

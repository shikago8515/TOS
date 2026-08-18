# Delay Report Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a persistent Database / Delay Report ledger with All Styles-style editing and a JianDaoYun-like dynamic Excel column mapping import flow.

**Architecture:** Add a focused FastAPI router, workbook/domain module, MySQL store, and schemas for the 24 canonical Delay Report fields. Add a Vue page that reuses the existing OC workbook shell/styles, with typed API/model modules and a staged import drawer; every behavior is introduced test-first.

**Tech Stack:** Python 3, FastAPI, Pydantic, openpyxl/xlrd-compatible project utilities, PyMySQL, Vue 3 Composition API, TypeScript, Element Plus, Vitest.

## Global Constraints

- The target schema is fixed to the 24 headers from `New Sheet.xlsx` / `Delay 汇总表`.
- `PO Number` is required and identifier fields remain text so leading zeros survive.
- `Detail Reason` and DRC must remain consistent; `Supplier Confirmed` is limited to `Yes`, `No`, and `Null`.
- Preview performs no business-table writes; commit revalidates the file token and mapping and writes atomically.
- Existing All Styles, Factory OC, and OC Available contracts remain unchanged.
- No new dependency or major dependency upgrade.
- Do not run `git add`, `git commit`, `git push`, deployment, or release commands without a new explicit user request.

---

### Task 1: Delay Report domain and workbook inspection

**Files:**
- Create: `tms-backend/modules/delay_report_module.py`
- Create: `tms-backend/tests/test_delay_report_module.py`

**Interfaces:**
- Produces `DELAY_REPORT_FIELDS`, `DETAIL_REASON_OPTIONS`, `SUPPLIER_CONFIRMED_OPTIONS`.
- Produces `inspect_delay_report_workbook(path, sheet_name=None, header_row=None) -> dict`.
- Produces `preview_delay_report_import(path, sheet_name, header_row, mapping, duplicate_mode, match_fields) -> dict`.
- Produces `build_delay_report_workbook(rows) -> bytes`.

- [ ] Write failing unit tests that assert all 24 canonical fields, sheet/header inspection, exact/alias automatic mapping, text identifier preservation, date and decimal normalization, reason/DRC consistency, formula-cache diagnostics, and preview row error aggregation.
- [ ] Run `cd tms-backend && python -m unittest tests.test_delay_report_module -v`; verify failures are caused by the missing module.
- [ ] Implement immutable field metadata and pure normalization/mapping helpers. Reuse project upload/header utilities where their contracts fit; keep Delay-specific aliases and validation in this module.
- [ ] Implement workbook inspection that returns sheet names, candidate header rows, source headers, sample values, automatic mapping suggestions, and a stable workbook/header fingerprint.
- [ ] Implement preview with `{summary, rows, errors, warnings, normalized_rows}` and prohibit commit-ready status when a blocking error exists.
- [ ] Implement export workbook generation with the exact 24 headers and typed date/number cells.
- [ ] Re-run the unit tests and record the passing count in the task log.

### Task 2: Persistent MySQL schema and store

**Files:**
- Create: `tms-backend/utils/delay_report_store.py`
- Modify: `tms-backend/utils/mysql_store.py`
- Create: `tms-backend/tests/test_delay_report_store.py`
- Modify: `tms-backend/tests/test_mysql_schema.py` if schema DDL coverage is centralized there.

**Interfaces:**
- Produces `list_delay_reports(filters, page, page_size, sort_by, sort_order) -> dict`.
- Produces `save_delay_report_batch(creates, updates, deletes) -> dict`.
- Produces `commit_delay_report_import(rows, duplicate_mode, match_fields, import_metadata) -> dict`.
- Produces mapping profile CRUD: `list_mapping_profiles`, `save_mapping_profile`, `delete_mapping_profile`.
- Consumes `mysql_store.mysql_connection` and the project schema bootstrap.

- [ ] Write failing contract tests with fake connections for parameterized filters, schema DDL, optimistic concurrency, atomic batch rollback, append/update/skip import modes, ambiguous duplicate rejection, import batch persistence, and mapping profile ownership/name uniqueness.
- [ ] Run `cd tms-backend && python -m unittest tests.test_delay_report_store -v`; verify expected failures.
- [ ] Add schema DDL for `tos_delay_reports`, `tos_delay_report_import_batches`, and `tos_delay_report_mapping_profiles`, including indexes for PO, factory, New PODD, T2, supplier status, and timestamps.
- [ ] Implement the focused store using parameterized SQL only; dynamically selected match-field column names must come from a fixed allowlist before SQL construction.
- [ ] Make page batch saves and import commits single transactions and preserve local data on optimistic-concurrency conflicts.
- [ ] Re-run store and schema tests; ensure rollback assertions prove no partial writes.

### Task 3: FastAPI contracts and temporary import sessions

**Files:**
- Create: `tms-backend/api/delay_report_schemas.py`
- Create: `tms-backend/api/delay_report_api.py`
- Modify: `tms-backend/main.py`
- Create: `tms-backend/tests/test_delay_report_api.py`

**Interfaces:**
- Routes under `/api/delay-reports`:
  - `GET /`
  - `GET /filter-options`
  - `POST /batch`
  - `GET /export`
  - `POST /import/inspect`
  - `POST /import/preview`
  - `POST /import/commit`
  - `GET|POST|DELETE /mapping-profiles`
- Temporary session response uses an opaque `upload_token`; it never returns server paths.

- [ ] Write failing API tests for response schemas, safe filename/extension validation, token expiry/not-found, inspect/preview/commit sequencing, duplicate-mode constraints, sanitized errors, route registration, upload closure, and export filename.
- [ ] Run `cd tms-backend && python -m unittest tests.test_delay_report_api -v`; verify failures are due to missing routes.
- [ ] Implement Pydantic request/response types with explicit field aliases and bounded pagination/mapping inputs.
- [ ] Implement a TTL session registry rooted under the configured backend data directory. Store uploaded workbooks by opaque token, hash them, and clean them after successful commit or expiration.
- [ ] Delegate all parsing and persistence to module/store functions via `run_in_threadpool`; close every `UploadFile` and sanitize unexpected errors.
- [ ] Register the router in `main.py`, then re-run API and main contract tests.

### Task 4: Frontend typed model and API client

**Files:**
- Create: `tms-frontend/src/pages/database-delay-report/delayReportModel.ts`
- Create: `tms-frontend/src/pages/database-delay-report/delayReportModel.test.ts`
- Create: `tms-frontend/src/pages/database-delay-report/delayReportApi.ts`
- Create: `tms-frontend/src/pages/database-delay-report/delayReportApi.test.ts`

**Interfaces:**
- Produces typed `DelayReportRecord`, `EditableDelayReportRow`, `DelayReportFieldDefinition`, import inspection/preview/profile types.
- Produces row normalization, validation, batch request conversion, automatic mapping state, and import-step guards.
- API client uses `shared/api/backendClient.ts`; no component-level `fetch`.

- [ ] Write failing Vitest cases for 24 field definitions, blank-row behavior, text identifier normalization, date/quantity conversion, reason/DRC linkage, dirty-row batch conversion, duplicate-strategy guards, and API request shapes.
- [ ] Run `cd tms-frontend && npm run test -- src/pages/database-delay-report/delayReportModel.test.ts src/pages/database-delay-report/delayReportApi.test.ts`; verify expected missing-module failures.
- [ ] Implement the model as pure TypeScript with no Vue dependency.
- [ ] Implement typed multipart/JSON/download API calls through existing shared helpers.
- [ ] Re-run focused tests and keep all new exported functions strongly typed without `any`.

### Task 5: Import mapping drawer

**Files:**
- Create: `tms-frontend/src/pages/database-delay-report/DelayReportImportDrawer.vue`
- Create: `tms-frontend/src/pages/database-delay-report/delayReportImportDrawerSource.test.ts`
- Create: `tms-frontend/src/pages/database-delay-report/delay-report.scss`

**Interfaces:**
- Props: `modelValue: boolean`.
- Emits: `update:modelValue`, `imported` with created/updated/skipped counts.
- Consumes Task 4 inspection, preview, profile, and commit API functions.

- [ ] Write a failing source/behavior test that requires the five stages: upload, data area, mapping, preview, and duplicate strategy/commit.
- [ ] Run the focused test and confirm it fails because the component does not exist.
- [ ] Implement file upload plus Sheet/header selection; changing the file, Sheet, or header invalidates downstream preview state.
- [ ] Implement grouped target-field mapping with auto/manual/unmapped/conflict states, searchable source columns, and saved profile application.
- [ ] Implement preview summary, error-only filter, first 20 normalized rows, append/update/skip strategy, match-field selection, and commit confirmation.
- [ ] Add responsive styles that stay inside the drawer at desktop and narrow widths.
- [ ] Re-run focused model and drawer tests.

### Task 6: All Styles-style Delay Report ledger page

**Files:**
- Create: `tms-frontend/src/pages/database-delay-report/DatabaseDelayReportPage.vue`
- Create: `tms-frontend/src/pages/database-delay-report/databaseDelayReportPageSource.test.ts`
- Modify: `tms-frontend/src/features/oc/components/OcWorkbookTabs.vue`
- Reuse: `tms-frontend/src/pages/database-all-styles/database-all-styles.scss`

**Interfaces:**
- Uses `OcWorkbookShell`, `OcWorkbookTabs`, Task 4 API/model, and Task 5 drawer.
- Exposes no public component contract beyond the route.

- [ ] Write failing source tests for the workbook shell, toolbar actions, search/filter controls, loading/error/empty states, 24-column grid, bottom Delay Report tab, pagination, unsaved-change protection, and import drawer integration.
- [ ] Run the focused test and confirm expected failures.
- [ ] Implement list loading and filters: global search, Factory Code, PO Number, New PODD range, T2 Name, Supplier Confirmed.
- [ ] Implement editable spreadsheet rows, selection, copy/paste, insert/delete, batch edit, undo/redo, dirty tracking, optimistic batch save, and export.
- [ ] Use date/number/select editors by field metadata and link Detail Reason to DRC.
- [ ] Add Delay Report to `OcWorkbookTabs` and preserve workbook fullscreen/zoom behavior.
- [ ] Re-run focused page tests.

### Task 7: Navigation, route, and documentation integration

**Files:**
- Modify: `tms-frontend/src/domain/moduleCatalog.ts`
- Modify: `tms-frontend/src/domain/moduleCatalog.test.ts`
- Modify: `tms-frontend/src/app/router.ts`
- Modify: `tms-frontend/src/app/router.test.ts`
- Modify: `tms-frontend/README.md`
- Modify: `tms-backend/README.md`
- Modify: `AGENTS.md` only if the module becomes a long-term maintenance boundary requiring explicit commands.

**Interfaces:**
- Module id/route name: `database-delay-report`.
- Path: `/database/delay-report`.
- Navigation order: after All Styles and before Factory OC.

- [ ] Add failing catalog/router tests for the canonical path, label, group, order, real component, and keep-alive name.
- [ ] Run focused frontend tests and verify expected failures.
- [ ] Add the module catalog entry and router component binding.
- [ ] Update active README module/API lists and verification commands without rewriting historical documents.
- [ ] Re-run catalog/router tests.

### Task 8: Integrated verification and browser smoke

**Files:**
- Verify all files from Tasks 1–7.

- [ ] Run backend focused tests:
  `cd tms-backend && python -m unittest tests.test_delay_report_module tests.test_delay_report_store tests.test_delay_report_api -v`.
- [ ] Run frontend focused tests:
  `cd tms-frontend && npm run test -- src/pages/database-delay-report src/app/router.test.ts src/domain/moduleCatalog.test.ts`.
- [ ] Run `cd tms-frontend && npm run lint`.
- [ ] Run `cd tms-frontend && npm run typecheck`.
- [ ] Run `npm run check:changed:dry-run`, then execute the recommended in-scope check when it does not trigger release/deployment actions.
- [ ] Start the appropriate local frontend/backend mode and inspect `/#/database/delay-report` in a real browser. Check loading, empty, error, populated grid, horizontal scrolling, import stages, preview errors, narrow viewport, and successful save/import where the local database is available.
- [ ] Run `git status --short --branch` and `git diff --check`; review the complete diff for unrelated changes, secrets, generated files, and missing tests.
- [ ] Report modified files, exact verification results, browser smoke status, and any environment-limited checks. Do not claim completion if any required evidence is missing.

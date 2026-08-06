# TMS Finance Page Parity Notes

> 历史参考：本文记录 TMS Finance 页面 parity 与复用过程，不作为当前模块入口或开发规则来源。当前入口以 `tms-frontend/src/domain/moduleCatalog.ts`、`tms-frontend/README.md` 和 Lucia 模块边界规则为准。

This record constrains the source implementation for the TMS finance Excel
processing pages.

## Routes And Ownership

- `/tms-finance-internal-reconciliation`: internal reconciliation backfill.
- `/tms-finance-work-sales`: Work Sales extraction.
- Both routes use `tms-frontend/src/pages/tms-finance-internal-reconciliation/TmsFinanceInternalReconciliationPage.vue`.
- The active process is resolved from the route name through `tmsFinancePageModel.ts`.

## UI Contract

- The left sidebar submenu and route are the only process-switching entry points.
- Do not add a second large card-style process switcher inside the page content
  unless product requirements explicitly ask for it.
- The page should keep the same Excel processing structure as Jessca, Jane,
  Sophia/Tina, and Eric: title and stats, status toolbar, file upload,
  precheck panel, result notice, and process history.

## Reuse Boundary

- Reuse `ExcelProcessPageShell`, `ExcelUploadSection`, `ExcelResultNotice`,
  `FilePrecheckPanel`, `ProcessHistoryPanel`, `ResultSummary`,
  `shared/process`, and `shared/styles/jane-page.scss`.
- Keep finance-specific behavior in model/API modules: upload fields, button
  labels, progress labels, backend endpoint mapping, result summary conversion,
  and history module ids.
- Do not change backend APIs, upload field names, route schema, or Electron
  APIs for visual-only parity work.
- Internal reconciliation is an append/fill workflow: keep Sample/Bulk source
  uploads separate from the target workbook, and preserve rules such as leaving
  promotion/extra fee fields blank when backend logic requires it.

## Verification

- `#/tms-finance-internal-reconciliation` shows internal reconciliation labels:
  `Sample/Bulk 来源文件`, `内销对账单`, and `开始回填`.
- `#/tms-finance-work-sales` shows Work Sales labels:
  `iPlix 导出 Excel`, `补充参考表`, and `开始提取`.
- Backend Work Sales changes should be checked with a real bulk `.XLS` and an
  empty TURNOVER template through `/api/tms-finance/work-sales/process`.
- Desktop and mobile checks must confirm no horizontal scrolling, no top-bar
  overlap, and no `.tms-finance-switcher` content block.

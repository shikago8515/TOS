# Ticket Owner Statistics Automation

Frontend entry:

- `ticket-owner-statistics`
- `/#/web-automation/scenarios/ticket-owner-statistics`

Executor route:

- `POST /api/run-ticket-owner-statistics`
- `POST /run-ticket-owner-statistics`

Boundary:

- Reuses the Microsoft / SAP BTP credential panel and launches a visible local Google Chrome through Playwright.
- Its Chrome policy is module-local; the shared executor browser channel and other automations remain unchanged.
- Does not require an input Excel workbook. Excel is the output artifact.
- Owns SAP BTP Task Center collection and `Ticket ownership.xlsx` generation.
- Optional lookup workbooks can enrich fields that are not available in the browser page:
  `Release / Unrelease` resolves `PO Number -> Factory / Working Number`; `Factory Price` resolves `Working Number -> Merch` only.

Workflow:

1. Open Google Chrome and log in to Microsoft / SAP BTP.
2. Open Task Center, record its request traffic, and accumulate every virtual-scroll page row until the filtered list is complete.
3. In Task Type, select only the explicitly designed types, including `Provide Information`, then click `Go`. Future unknown Task Types are left unchecked.
4. Merge request tasks with the accumulated Task Center rows by task ID / Case Number. Page-row Task Type values repair missing task-definition mappings. A/B/C/D/F/G/H all use the established authenticated request/OData queue. Future unknown types are counted and reported as ignored; they are not crawled and never block export.
5. Resolve fields with the A/B/C/D/F/G/H rules:
   - A: `Provide Feedback`.
   - B: `Review Main Ticket Resolution`; use the same authenticated multi-PO OData flow as the completed types. Read Case Number and Request Category from the Task Center request, consume the complete `ProcessRequests_Head/Items` or `MainAndSubProcessRequestItems` collection, and map each row's `POContractNumber` plus `POsWithItemAttributes_workingNumber` (flat or nested). Optional Factory data does not trigger a separate per-PO scan. It does not open a child page during the normal run.
   - C: `Review Sub-Ticket Resolution`; use optional lookup workbooks when provided.
   - D: `Handle Request`; strip the `Case Number:` label, map `Request Area` to `Request`, and collect every actual PO from request/OData data or the PO table. It stays on the request/OData path.
   - F: `Proceed with Request`; read Request, Case Number, PO Number, Factory, and Working Number from intercepted Task Center request attributes and OData, without opening a child page.
   - G: `Update System and Proceed with Request`; read Request, Case Number, PO Number, Factory, and Working Number from the same intercepted Task Center request attributes and OData batch, without opening a child page.
   - H: `Provide Information`; strip the `Case Number:` label, map `Request Area` to `Request`, collect every PO table value, and use the same Task Center request/OData batch without opening a child page. Factory and Working Number may remain blank when no lookup data exists.
6. Merge and deduplicate A/B/C/D/F/G/H rows, then generate and download one `Ticket ownership.xlsx`.
7. Add a compact `执行汇总` worksheet with the filtered system count, exported count, not-exported count, the Task Types selected in this run, and the designed type implementation status.

Multi-PO output invariant:

- This rule applies to every current and future Task Type, regardless of whether its data comes from Task Center requests, OData, or a detail-page DOM fallback.
- One Task Center task / Case with `N` unique PO Numbers must produce exactly `N` `Ticket ownership` rows.
- Prefer authenticated simulated OData requests over opening object pages. Read the complete PO collection for the Case, not only the head-level scalar PO field.
- Current verified collection sources are the expanded `ProcessRequests_Head/Items` navigation collection for request tasks and `ProcessRequests_Details_AggregationTree` or `MainAndSubProcessRequestItems` `d.results` collections for review tasks. The normalizer also recursively discovers future navigation-field names when their records contain a recognized PO field.
- Follow every OData `__next` / `@odata.nextLink` page (or bounded `$skip` fallback) before marking the Case complete. If collection pagination fails or repeats, fail only that Case and continue the batch instead of silently exporting a partial Case.
- Repeat Case Number, Task Type, and Request on every PO row. Resolve Working Number, Factory, and Merch separately for that row's PO.
- Normalize and deduplicate by PO Number inside one task, but never collapse different POs into the first PO and never stop a table scan after the first matching row.
- A missing Working Number, Factory, or Merch must not remove an otherwise valid Case + Task Type + Request + PO row. Optional Release / Unrelease and Factory Price files enrich each PO row independently.
- Omitting `maxTicketCount`, or setting it to `0`, processes every filtered Task Center task without the previous 200-task default cap. A positive `maxTicketCount` remains an explicit task limit for small verification runs; once a task starts, all of its PO rows are emitted even when the final Excel row count exceeds that task limit. Coverage checks apply only to tasks actually admitted to that run's processing queue.
- Checkpoints and resume identities include PO Number so multiple PO rows belonging to the same Case cannot overwrite or restore one another.
- The execution summary counts exported tickets by unique Case Number + Task Type; the `Ticket ownership` worksheet row count may be larger because one ticket can contain multiple POs.

Checklist for every newly added Task Type:

1. Add exact Task Type detection and the correct request/OData or detail-page route.
2. Identify the response's PO collection navigation field and prove that all pages are consumed; never infer completeness from a scalar head field.
3. Return a `poItems` collection containing every PO, plus row-specific Working Number and Factory when available.
4. Pass `poItems` through the shared row expander; do not select `items[0]`, `find(Boolean)`, or break after the first PO.
5. Add a regression fixture with at least three POs plus a paginated/nextLink fixture, and assert one Excel row per PO with existing Task Types unchanged.

Transient Task Center recovery:

- Detects the SAP page containing `An error has occurred` and `Please refresh the page after a few minutes`.
- Keeps the signed-in Chrome session, reloads the current page immediately, then retries with a delay and a normalized Task Center route.
- Stops after three recovery attempts and returns a user-facing retry/resume message instead of restarting the whole batch indefinitely.
- Closing Chrome interrupts the current batch immediately and records an interrupted checkpoint; the module does not wait five minutes or relaunch the browser automatically.

Current live-test finding:

- The Task Center request API exposes useful candidates such as `Case Number`, `Task Type`, `Request`, and `PO Number`.
- A `Provide Feedback` page exposes Case Number, Task Type, Request, PO Number, Factory, and Working Number from SAPUI5 SmartField controls.
- `Working Number`, `Factory`, and `Merch` are no longer hard-fail fields. If a browser page or optional lookup workbook cannot provide them, they remain blank and the row carries warnings in JSON diagnostics.
- `Factory Price` matches `Merch` only by normalized `Working Number` / `Working#`; Factory and PO are ignored. Without a Factory Price upload, `Merch` stays blank.
- The captured live B task exposes Case Number, Request Area, Request Category, and Factory Code in Task Center attributes; its PO collection and per-PO Working Number now use the authenticated OData route.

Output columns:

- `Case Number`
- `Task Type`
- `Request`
- `PO Number`
- `Working Number`
- `Factory`
- `Merch`

Output worksheets:

- `Ticket ownership`: exported ticket rows.
- `执行汇总`: three colored count cards plus the actual dropdown selections and implementation status. `Provide Information` is selected and reported as `已做`.

Files:

- `index.mjs`: module definition and route handler factory.
- `browser-policy.mjs`: module-only Google Chrome launch policy and run metadata.
- `workflow.mjs`: login handoff, collection, and artifact orchestration.
- `request-first.mjs`: Task Center request recorder and request-response field extraction.
- `task-center-page.mjs`: SAP BTP Task Center browser operations.
- `ticket-fields.mjs`: A/B/C/D/F/G/H classification and field extraction.
- `excel-lookups.mjs`: optional Release / Unrelease and Factory Price workbook lookup rules.
- `artifacts.mjs`: `Ticket ownership.xlsx` and JSON artifact generation.

Expected request body:

```json
{
  "username": "user@example.com",
  "password": "<resolved by TOS backend>",
  "token": "<executor token>",
  "headless": false,
  "releaseLookupFileName": "Release.xlsx",
  "releaseLookupFileBase64": "<optional base64 workbook>",
  "factoryPriceFileName": "Factory Price.xlsx",
  "factoryPriceFileBase64": "<optional base64 workbook>"
}
```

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
4. Merge request tasks with the accumulated Task Center rows by task ID / Case Number. Page-row Task Type values repair missing task-definition mappings, so every supported A/C/D/F/G item enters the same request/OData queue. Selected but unimplemented types such as `Provide Information` are counted and reported as ignored; they are not crawled and never block export.
5. Resolve fields with the A/B/C/D/F/G rules:
   - A: `Provide Feedback`.
   - B: `Review Main Ticket Resolution`; leave detail-only fields blank until a live B page is available.
   - C: `Review Sub-Ticket Resolution`; use optional lookup workbooks when provided.
   - D: `Handle Request`; strip the `Case Number:` label, map `Request Area` to `Request`, and collect the actual PO from request/OData data or the first PO table value. It stays on the request/OData path.
   - F: `Proceed with Request`; read Request, Case Number, PO Number, Factory, and Working Number from intercepted Task Center request attributes and OData, without opening a child page.
   - G: `Update System and Proceed with Request`; read Request, Case Number, PO Number, Factory, and Working Number from the same intercepted Task Center request attributes and OData batch, without opening a child page.
6. Merge and deduplicate A/C/D/F/G rows, then generate and download one `Ticket ownership.xlsx`.
7. Add a compact `执行汇总` worksheet with the filtered system count, exported count, not-exported count, the Task Types selected in this run, and the designed type implementation status.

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
- The next production step is to capture a live B-page sample and add its exact selectors.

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
- `执行汇总`: three colored count cards plus the actual dropdown selections and implementation status. `Provide Information` is selected but remains `未做`, so it contributes to the not-exported count without entering the crawl queue.

Files:

- `index.mjs`: module definition and route handler factory.
- `browser-policy.mjs`: module-only Google Chrome launch policy and run metadata.
- `workflow.mjs`: login handoff, collection, and artifact orchestration.
- `request-first.mjs`: Task Center request recorder and request-response field extraction.
- `task-center-page.mjs`: SAP BTP Task Center browser operations.
- `ticket-fields.mjs`: A/B/C/D/F/G classification and field extraction.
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

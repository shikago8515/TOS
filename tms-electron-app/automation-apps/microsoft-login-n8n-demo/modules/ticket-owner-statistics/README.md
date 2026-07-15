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
  `Release / Unrelease` resolves `PO Number -> Factory`; `Factory Price` resolves `PO/Factory/Working Number -> Merch`.

Workflow:

1. Open Google Chrome and log in to Microsoft / SAP BTP.
2. Open Task Center and record the Task Center request traffic.
3. In Task Type, select every option except `Initiate Cancellation Request`, then click `Go`.
4. Build one candidate queue for A/C/D. A and C keep the existing request/OData lookup; D uses its detail-page selectors only for field extraction. All resolved rows stay in the same result set, workbook, and download.
5. Resolve fields with the A/B/C/D rules:
   - A: `Provide Feedback`.
   - B: `Review Main Ticket Resolution`; leave detail-only fields blank until a live B page is available.
   - C: `Review Sub-Ticket Resolution`; use optional lookup workbooks when provided.
   - D: `Handle Request`; read `Task Type` from `__title0-inner`, read `Request` and `Case Number` from the header title, and map `Request Area` to `PO Number`.
6. Merge and deduplicate A/C/D rows, then generate and download one `Ticket ownership.xlsx`.

Transient Task Center recovery:

- Detects the SAP page containing `An error has occurred` and `Please refresh the page after a few minutes`.
- Keeps the signed-in Chrome session, reloads the current page immediately, then retries with a delay and a normalized Task Center route.
- Stops after three recovery attempts and returns a user-facing retry/resume message instead of restarting the whole batch indefinitely.

Current live-test finding:

- The Task Center request API exposes useful candidates such as `Case Number`, `Task Type`, `Request`, and `PO Number`.
- A `Provide Feedback` page exposes Case Number, Task Type, Request, PO Number, Factory, and Working Number from SAPUI5 SmartField controls.
- `Working Number`, `Factory`, and `Merch` are no longer hard-fail fields. If a browser page or optional lookup workbook cannot provide them, they remain blank and the row carries warnings in JSON diagnostics.
- The next production step is to capture a live B-page sample and add its exact selectors.

Output columns:

- `Case Number`
- `Task Type`
- `Request`
- `PO Number`
- `Working Number`
- `Factory`
- `Merch`

Files:

- `index.mjs`: module definition and route handler factory.
- `browser-policy.mjs`: module-only Google Chrome launch policy and run metadata.
- `workflow.mjs`: login handoff, collection, and artifact orchestration.
- `request-first.mjs`: Task Center request recorder and request-response field extraction.
- `task-center-page.mjs`: SAP BTP Task Center browser operations.
- `ticket-fields.mjs`: A/B/C/D classification and field extraction.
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

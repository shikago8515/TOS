# Microsoft Login / SAP BTP Direct Executor

The production path is fully machine-local and does not use n8n:

`TOS frontend -> launcher proxy (3210) -> local executor (3002) -> visible Playwright browser`

The directory name and app ID `microsoft-login-n8n-demo` are retained only for compatibility with released clients, run history, templates, and hot-update manifests.

## Production flow

1. Open `/#/web-automation/scenarios/microsoft-login-n8n` in TOS.
2. Select an `.xlsx` or `.xls` workbook and start local direct execution.
3. The frontend converts the workbook to base64 and posts it to the launcher proxy route ending in `/api/run-login-file`.
4. The executor validates the request token, parses the workbook with `xlsx`, and always reads `Case Number`. `Proceed with Request` tasks may contain only `Case Number` or `Case Number` plus `PO`; other task types still require their task-specific fields. When every Excel row has an explicit non-Proceed `Task Type`, the executor skips the expensive Proceed API discovery and opens Task Center immediately.
5. Playwright opens a visible Google Chrome window and completes Microsoft login. Task Center launch uses the real `taskcenter-display` anchor and falls back to the same URL directly within a bounded delay instead of depending on dynamic SAP tile IDs.
6. For `Proceed with Request`, the executor resolves the exact active task and business `RequestID`, then calls the SAP OData action directly with at most four Cases in flight. It does not open the child page or wait for the two confirmation dialogs and final `OK`.
7. `Provide Feedback` uses one Case-level action. `Decision=Reject` selects the exact rejection reason and fills `Comment`; `Decision=Accept` requires `Feedback PODD`, `Feedback LPD`, and `Cost`, fills either exact DRC option only when supplied, and treats `Comment` plus both DRC fields as optional. The executor submits the matching dialog once. `Review Sub-Ticket Resolution` and other Decision-based task types keep their existing child-page flow.
8. The executor persists a total result workbook plus only the Task Type result sheets present in the current run, named `A-<Task Type>`, `B-<Task Type>`, and so on. Empty type sheets are not created.

## Endpoints

- Launcher-proxied health: `GET http://127.0.0.1:3210/api/apps/microsoft-login-n8n-demo/proxy/api/health`
- Launcher-proxied run: `POST http://127.0.0.1:3210/api/apps/microsoft-login-n8n-demo/proxy/api/run-login-file`
- Direct executor health: `GET http://127.0.0.1:3002/api/health`
- Direct executor run: `POST http://127.0.0.1:3002/api/run-login-file`

## Files

- `demo-upload.html`: standalone direct-upload diagnostic page.
- `executor.config.json`: non-secret local executor configuration.
- `server.mjs`: workbook parsing, Microsoft login, SAP BTP Task Center, and artifact handling.
- `modules/sap-btp-login/proceed-with-request-api.mjs`: authenticated Task Center/OData lookup, validation, CSRF handling, four-worker Case queue, and completion verification.
- `modules/sap-btp-login/provide-feedback-accept-*.mjs`: isolated Provide Feedback Accept workflow and page component.
- `modules/sap-btp-login/provide-feedback-reject-*.mjs`: isolated Provide Feedback Reject workflow and page component.
- `modules/sap-btp-login/task-center-launch.mjs`: bounded real-link Task Center launch and direct navigation fallback.
- `modules/sap-btp-login/result-workbook.mjs`: dynamic Task Type result-sheet generation.
- `modules/sap-btp-login/`: direct workbook route registration, task routing, and task-specific workbook validation.
- `start-ms-login-executor.ps1` / `stop-ms-login-executor.ps1`: local executor lifecycle scripts.
- `n8n-webhook-microsoft-login-demo.json`: legacy reference only; it is not part of the production click path.

Credentials are managed by the TOS backend account profiles and are supplied to the executor per run. The legacy row endpoint `POST /api/run-login` remains available only for compatibility.

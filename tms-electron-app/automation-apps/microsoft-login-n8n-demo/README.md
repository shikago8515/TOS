# Microsoft Login / SAP BTP Direct Executor

The production path is fully machine-local and does not use n8n:

`TOS frontend -> launcher proxy (3210) -> local executor (3002) -> visible Playwright browser`

The directory name and app ID `microsoft-login-n8n-demo` are retained only for compatibility with released clients, run history, templates, and hot-update manifests.

## Production flow

1. Open `/#/web-automation/scenarios/microsoft-login-n8n` in TOS.
2. Select an `.xlsx` or `.xls` workbook and start local direct execution.
3. The frontend converts the workbook to base64 and posts it to the launcher proxy route ending in `/api/run-login-file`.
4. The executor validates the request token, parses the workbook with `xlsx`, and always reads `Case Number`. `Proceed with Request` tasks may contain only `Case Number` or `Case Number` plus `PO`; other task types still require both `PO` and `Decision`.
5. Playwright opens a visible Google Chrome window and completes Microsoft login. For `Proceed with Request`, the executor resolves the exact active task and business `RequestID`, then calls the SAP OData action directly with at most four Cases in flight. It does not open the child page or wait for the two confirmation dialogs and final `OK`. The upper-left browser status card shows the active Case numbers and completed/success/failed counts.
6. `Review Sub-Ticket Resolution` and other Decision-based task types keep the existing Task Center child-page flow and continue to require `PO` plus `Decision`.
7. The executor returns JSON and persists run artifacts and failed-row workbooks.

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
- `modules/sap-btp-login/`: direct workbook route registration and task-specific workbook validation.
- `start-ms-login-executor.ps1` / `stop-ms-login-executor.ps1`: local executor lifecycle scripts.
- `n8n-webhook-microsoft-login-demo.json`: legacy reference only; it is not part of the production click path.

Credentials are managed by the TOS backend account profiles and are supplied to the executor per run. The legacy row endpoint `POST /api/run-login` remains available only for compatibility.

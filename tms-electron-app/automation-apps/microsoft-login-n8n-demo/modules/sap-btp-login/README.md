# SAP BTP Login Automation

Frontend entry:

- `microsoft-login-n8n`
- `/#/web-automation/scenarios/microsoft-login-n8n`

Executor route:

- `POST /api/run-login-file`
- `POST /run-login-file`

Boundary:

- This module preserves the existing Microsoft Login / SAP BTP local-file workflow.
- It owns the direct Excel route that used to live directly in `server.mjs`.
- `server.mjs` now only registers this module route and passes shared executor dependencies.

Expected workbook:

- `Case Number` is always required.
- `Proceed with Request` may use only `Case Number`, or `Case Number` plus an optional `PO`.
- `Provide Feedback` requires `Decision`. Reject also requires `Rejection Reason` and `Comment`. Accept requires `Feedback PODD`, `Feedback LPD`, and `Cost`; `Comment`, `DRCs (PODD vs POSDD)`, and `DRCs (LPD Vs FPD)` are optional.
- Other Task Types keep the existing `Case Number` + `PO` + `Decision` contract.

The legacy n8n row endpoint, `POST /api/run-login`, remains in `server.mjs` for compatibility.

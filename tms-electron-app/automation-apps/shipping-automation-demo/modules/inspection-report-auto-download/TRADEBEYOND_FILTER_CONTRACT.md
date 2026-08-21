# TradeBeyond inspection report filter contract

Verified against the authenticated Adidas TradeBeyond inspection-report page.

## Dynamic metadata

- `GET /api/users/current`: read `accountCompanyList`; factory options are entries whose `refEntity` is `Fact`.
- `GET /api/views/v2/inspectReportView`: resolve the current field ids and labels instead of relying on UI DOM order.
- `GET /api/inspectReport/view/inspectReportView`: read current report rows and collect distinct `Inspector(s)` values for suggestions.

The frontend must render values returned by the local helper. Inspector selection allows newly typed values because TradeBeyond exposes this filter as text rather than a fixed lookup.

## Working For factory context

The factory column filter alone cannot query another factory: TradeBeyond returns zero rows until the account is switched to that factory's `Working For` context. For every selected factory the helper therefore performs the same request chain observed in the authenticated page:

1. Resolve the live factory `domainId` from `accountCompanyList` (never from a hardcoded factory table).
2. `GET /api/users/checkSwitchVendor/domainId={domainId}` with the current Bearer authorization.
3. Read the returned factory-scoped Bearer token.
4. `POST /api/auth/login?action=CREATE` with `Content-Type: text/plain`, using the factory-scoped token as both the Bearer credential and request body.
5. Query the report list and details with that factory-scoped authorization, then merge/deduplicate reports by Inspection Report No.

The final hidden Preview Report renderer selects the matching factory-scoped authorization per report. Tokens remain memory-only and are never written to MySQL, MinIO, checkpoints, logs, or frontend responses.

## Filter expression

- Date after: `reportDate>YYYY/MM/DD`
- Date range: `reportDate>YYYY/MM/DD;,;reportDate<YYYY/MM/DD`
- Multiple inspectors: `inspectors~Name A;||;inspectors~Name B`
- Multiple factories: `factory~Factory A;||;factory~Factory B`
- Different dimensions are joined with `;,;`.

The local helper URL-encodes the complete expression into the `cbxql` query parameter and persists the selected filters in the batch source/checkpoint metadata.

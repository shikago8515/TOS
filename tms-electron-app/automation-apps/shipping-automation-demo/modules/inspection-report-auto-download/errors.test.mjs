import assert from "node:assert/strict";
import test from "node:test";

import { formatInspectionReportAutoDownloadError } from "./errors.mjs";

test("maps an empty TradeBeyond filter result to a business response", () => {
  const error = new Error("TradeBeyond 筛选结果中没有验货报告。");
  error.code = "TRADEBEYOND_REPORT_DATE_NO_RESULTS";
  error.noResults = true;

  const formatted = formatInspectionReportAutoDownloadError(error);

  assert.equal(formatted.statusCode, 200);
  assert.equal(formatted.stage, "TradeBeyond 筛选结果");
  assert.match(formatted.detail, /业务空结果/);
});

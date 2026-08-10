import assert from "node:assert/strict";
import test from "node:test";
import {
  isInforNexusRequestContractCaptureEnabled,
  sanitizeRequestContractHeaders,
  sanitizeRequestContractResponseBody,
  sanitizeRequestContractUrl,
  summarizeRequestContractPostData,
} from "./infornexus-request-contract-recorder.mjs";

test("request contract capture stays disabled unless explicitly enabled", () => {
  assert.equal(isInforNexusRequestContractCaptureEnabled(undefined), false);
  assert.equal(isInforNexusRequestContractCaptureEnabled(false), false);
  assert.equal(isInforNexusRequestContractCaptureEnabled("false"), false);
  assert.equal(isInforNexusRequestContractCaptureEnabled(true), true);
  assert.equal(isInforNexusRequestContractCaptureEnabled("true"), true);
});

test("request contract response bodies redact nested sensitive keys", () => {
  assert.deepEqual(sanitizeRequestContractResponseBody(JSON.stringify({
    result: { password: "secret", rows: [{ token: "secret", refId: 123 }] },
  })), {
    format: "json",
    value: {
      result: {
        password: "[REDACTED]",
        rows: [{ token: "[REDACTED]", refId: 123 }],
      },
    },
  });
});

test("request contract headers redact cookies and authorization", () => {
  assert.deepEqual(sanitizeRequestContractHeaders({
    Accept: "text/html",
    Authorization: "Bearer secret",
    Cookie: "session=secret",
    Origin: "https://network.infornexus.com",
  }), {
    accept: "text/html",
    authorization: "[REDACTED]",
    cookie: "[REDACTED]",
    origin: "https://network.infornexus.com",
  });
});

test("request contract URL and form fields redact sensitive values", () => {
  assert.equal(
    sanitizeRequestContractUrl("https://network.infornexus.com/en/trade/Test?sToken=secret&key=123"),
    "https://network.infornexus.com/en/trade/Test?sToken=%5BREDACTED%5D&key=123",
  );
  assert.deepEqual(
    summarizeRequestContractPostData(
      "userAction=validate&sToken=secret&password=DUMMY&step=Review",
      "application/x-www-form-urlencoded",
    ),
    {
      fieldCount: 4,
      fields: [
        { name: "userAction", value: "validate" },
        { name: "sToken", value: "[REDACTED]" },
        { name: "password", value: "[REDACTED]" },
        { name: "step", value: "Review" },
      ],
      format: "application/x-www-form-urlencoded",
    },
  );
});

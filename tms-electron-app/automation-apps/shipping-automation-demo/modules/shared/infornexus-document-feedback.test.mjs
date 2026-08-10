import assert from "node:assert/strict";
import test from "node:test";

import {
  buildInforNexusDocumentFeedback,
  formatInforNexusDocumentFeedback,
  formatInforNexusFeedbackType,
  groupInforNexusValidationDescriptions,
  normalizeInforNexusValidationDescriptionSignature,
} from "./infornexus-document-feedback.mjs";

test("formats complete Infor Nexus validation rows and warnings without duplicates", () => {
  const feedback = buildInforNexusDocumentFeedback({
    validationErrors: [
      "FCR date is after the PODD for PO#0902600205, LineNumber 40.",
      "FCR date is after the PODD for PO#0902600205, LineNumber 40.",
      "FCR date is after the PODD for PO#0902600205, LineNumber 30.",
    ],
    warnings: ["FCR date is not the same as RCV date, please confirm you want to proceed."],
  });

  assert.equal(feedback.type, "validation-error");
  assert.equal(feedback.typeLabel, "校验错误");
  assert.equal(feedback.hasBlockingError, true);
  assert.deepEqual(feedback.validationErrors, [
    "FCR date is after the PODD for PO#0902600205, LineNumber 40.",
    "FCR date is after the PODD for PO#0902600205, LineNumber 30.",
  ]);
  assert.equal(feedback.validationGroups.length, 1);
  assert.equal(feedback.validationGroups[0].count, 2);
  assert.equal(
    feedback.message,
    "校验错误 1: FCR date is after the PODD for PO#0902600205, LineNumber 40.（同类 2 行）\n"
      + "警告 1: FCR date is not the same as RCV date, please confirm you want to proceed.",
  );
});

test("classifies warning-only and page-error feedback", () => {
  const warning = buildInforNexusDocumentFeedback({ warnings: ["Please confirm."] });
  assert.equal(warning.type, "warning");
  assert.equal(warning.hasBlockingError, false);

  const pageError = buildInforNexusDocumentFeedback({ pageErrors: ["Updates have not been committed."] });
  assert.equal(pageError.type, "page-error");
  assert.equal(pageError.typeLabel, "页面错误");
  assert.equal(pageError.hasBlockingError, true);
  assert.equal(formatInforNexusFeedbackType("runtime-error"), "运行错误");
  assert.equal(formatInforNexusDocumentFeedback({}), "");
});

test("groups the seven real validation rows into one changing-value description", () => {
  const messages = [40, 30, 60, 50, 70, 20, 10].map((lineNumber) => (
    `FCR date 2026-07-31 should be before podd date 2026-07-22. `
      + `FCR date is after the PODD for PO#0902600205, LineNumber ${lineNumber}.`
  ));
  const groups = groupInforNexusValidationDescriptions(messages);

  assert.equal(groups.length, 1);
  assert.equal(groups[0].count, 7);
  assert.equal(groups[0].representative, messages[0]);
  assert.equal(
    groups[0].signature,
    "fcr date <date> should be before podd date <date>. fcr date is after the podd for po#<po>, linenumber <line>.",
  );
});

test("keeps genuinely different validation descriptions separate", () => {
  const fcr = normalizeInforNexusValidationDescriptionSignature(
    "FCR date 2026-07-31 should be before PODD date 2026-07-22 for PO#0902600205, LineNumber 40.",
  );
  const cartons = normalizeInforNexusValidationDescriptionSignature(
    "Carton quantity is invalid for PO#0902600205, LineNumber 40.",
  );
  assert.notEqual(fcr, cartons);
  assert.equal(groupInforNexusValidationDescriptions([fcr, cartons]).length, 2);
});

import {
  SAMPLE_AUTOMATION_ID,
  SAMPLE_AUTOMATION_INPUT_MODE,
} from "./module-definition.mjs";

export function prepareSampleAutomationRequest(body, deps) {
  const credentials = deps.resolveCredentials(body);
  const headless = deps.resolveRunHeadless(body);
  const inputFileName = deps.normalizeUploadFileName(body);
  const poRows = deps.extractSamplePoRows(body);
  const downloadPreviewPdf = deps.shouldDownloadSamplePreviewPdf(body);
  const previewPdfDownloadRootDirectory = downloadPreviewPdf
    ? deps.resolveSamplePreviewPdfDownloadDirectory(body)
    : "";
  const previewPdfDownloadDirectory = previewPdfDownloadRootDirectory
    ? deps.createSamplePreviewPdfRunDirectory(previewPdfDownloadRootDirectory)
    : "";

  return {
    automationId: SAMPLE_AUTOMATION_ID,
    credentials,
    downloadPreviewPdf,
    headless,
    inputFileName,
    inputMode: SAMPLE_AUTOMATION_INPUT_MODE,
    poRows,
    previewPdfDownloadDirectory,
    previewPdfDownloadRootDirectory,
  };
}

import { createLocalWorkbookRouteHandler } from "../../shared/local-file-runner.mjs";
import {
  applyGoogleChromeBrowserMetadata,
  createGoogleChromeBrowserRunOptions,
} from "../../shared/google-chrome-browser-policy.mjs";
import {
  isProceedWithRequestUiSheetName,
  PROCEED_WITH_REQUEST_UI_WORKFLOW_LABEL,
  PROCEED_WITH_REQUEST_UI_WORKFLOW_MODE,
  validateProceedWithRequestUiRows,
} from "./proceed-with-request-ui-mode.mjs";

export const moduleDefinition = {
  id: "sap-btp-login",
  title: "Microsoft Login / SAP BTP",
  frontendEntryId: "microsoft-login-n8n",
  routePaths: [
    "/run-login-file",
    "/api/run-login-file",
  ],
};

export function createSapBtpLoginHandler(deps) {
  if (typeof deps?.runLogin !== "function") {
    throw new Error("sap-btp-login module dependency is missing: runLogin");
  }

  return createLocalWorkbookRouteHandler(deps, {
    moduleDefinition,
    runWorkflow: async ({ activeRun, rows, runOptions }) => {
      const chromeRunOptions = createGoogleChromeBrowserRunOptions(runOptions);
      const proceedWithRequestUiMode = isProceedWithRequestUiSheetName(
        rows?.sourceSheetName
      );
      if (proceedWithRequestUiMode) {
        const validation = validateProceedWithRequestUiRows(rows);
        if (!validation.ok) {
          const error = new Error(validation.error);
          error.statusCode = 400;
          throw error;
        }
        chromeRunOptions.workflowMode = PROCEED_WITH_REQUEST_UI_WORKFLOW_MODE;
        chromeRunOptions.workflowLabel = PROCEED_WITH_REQUEST_UI_WORKFLOW_LABEL;
      }
      applyGoogleChromeBrowserMetadata(activeRun, chromeRunOptions);
      return deps.runLogin(rows, { ...chromeRunOptions, activeRun });
    },
    buildLastRun: ({ result, startedAt }) => ({
      startedAt,
      finishedAt: result.generatedAt,
      loginSuccess: result.loginSuccess,
      uploadedRowCount: result.uploadedRowCount,
      finalUrl: result.finalUrl,
      searchedCaseCount: result.taskCenter?.searchedCaseCount ?? 0,
      moduleId: moduleDefinition.id,
    }),
  });
}

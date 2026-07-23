export const SAMPLE_AUTOMATION_ID = "dispatch-automation";
export const SAMPLE_AUTOMATION_INPUT_MODE = "sample-automation";

export const moduleDefinition = Object.freeze({
  id: SAMPLE_AUTOMATION_ID,
  title: "样品自动化",
  frontendEntryId: SAMPLE_AUTOMATION_ID,
  routePaths: Object.freeze([
    "/run-sample-automation-file",
    "/api/run-sample-automation-file",
    "/run-dispatch-automation-file",
    "/api/run-dispatch-automation-file",
  ]),
});

export function isSampleAutomationRoute(requestPath) {
  return moduleDefinition.routePaths.includes(String(requestPath || ""));
}

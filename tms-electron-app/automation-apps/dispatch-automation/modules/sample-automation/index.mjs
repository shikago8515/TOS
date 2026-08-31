import {
  isSampleAutomationRoute,
  moduleDefinition,
} from "./module-definition.mjs";
import {
  prepareSampleAutomationRequest,
  prepareSampleAutomationWorkbook,
} from "./request.mjs";
import { runSampleModuleWorkflow } from "./workflow.mjs";

export { isSampleAutomationRoute, moduleDefinition };

export function createSampleAutomation(deps) {
  return {
    moduleDefinition,
    async handleRequest(body) {
      try {
        if (body?.preflightOnly === true) {
          const workbook = prepareSampleAutomationWorkbook(body, deps);
          return {
            statusCode: 200,
            body: {
              ok: true,
              preflightOnly: true,
              message: `Excel 前置校验通过，共 ${workbook.validation.rowCount} 行业务数据。`,
              validation: workbook.validation,
            },
          };
        }
        const request = prepareSampleAutomationRequest(body, deps);
        const result = await runSampleModuleWorkflow(request, deps);
        return {
          statusCode: result.ok ? 200 : 500,
          body: result,
        };
      } catch (error) {
        const statusCode = Number(error?.statusCode || error?.status || 500);
        return {
          statusCode: Number.isFinite(statusCode) ? statusCode : 500,
          body: {
            ok: false,
            automationId: moduleDefinition.id,
            inputMode: "sample-automation",
            generatedAt: new Date().toISOString(),
            message: error instanceof Error ? error.message : String(error || "样品自动化执行失败。"),
            ...(error?.validation ? { validation: error.validation } : {}),
          },
        };
      }
    },
  };
}

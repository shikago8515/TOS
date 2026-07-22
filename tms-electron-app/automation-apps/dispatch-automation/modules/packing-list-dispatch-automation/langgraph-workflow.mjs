import { runGoodsDispatchApprovalWorkflow } from "./goods-dispatch-workflow.mjs";

const GRAPH_NAME = "packing-list-dispatch-automation";

export async function runPackingListDispatchAutomationLangGraphWorkflow(options) {
  const startedAt = new Date().toISOString();
  const result = await runGoodsDispatchApprovalWorkflow(options);
  const finishedAt = new Date().toISOString();

  return {
    ...result,
    langGraph: {
      enabled: true,
      graph: GRAPH_NAME,
      mode: "sequential-approval",
      status: result.ok ? "success" : "partial",
      currentNode: "search-preview-validate-approve",
      startedAt,
      finishedAt,
      durationMs: Math.max(0, new Date(finishedAt).getTime() - new Date(startedAt).getTime()),
      nodeCount: 1,
      processedGroupCount: Array.isArray(result.groupResults) ? result.groupResults.length : 0,
      checkpointEnabled: Boolean(options?.checkpoint?.enabled),
      events: [{
        graph: GRAPH_NAME,
        node: "search-preview-validate-approve",
        status: result.ok ? "success" : "partial",
        message: result.message || "Goods Dispatch approval workflow completed.",
        detail: {
          totalDispatchCount: result.totalDispatchCount || 0,
          validateClickedCount: result.validateClickedCount || 0,
          approveClickedCount: result.approveClickedCount || 0,
          failedDispatchCount: result.failedDispatchCount || 0,
        },
        startedAt,
        finishedAt,
        durationMs: Math.max(0, new Date(finishedAt).getTime() - new Date(startedAt).getTime()),
      }],
    },
  };
}

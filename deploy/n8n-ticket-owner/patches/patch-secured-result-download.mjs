import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HTTP_REQUEST_TYPE = "n8n-nodes-base.httpRequest";
const HEADER_CREDENTIAL_TYPE = "httpHeaderAuth";
const AI_AGENT_TYPE = "@n8n/n8n-nodes-langchain.agent";
const CODE_NODE_TYPE = "n8n-nodes-base.code";


export function patchSecuredResultDownload(
  workflowDocument,
  { credentialId, credentialName }
) {
  const workflows = Array.isArray(workflowDocument)
    ? workflowDocument
    : [workflowDocument];
  if (!credentialId || !credentialName) {
    throw new Error("Ticket result download credential id and name are required.");
  }

  let patchedCount = 0;
  for (const workflow of workflows) {
    for (const node of workflow?.nodes || []) {
      if (node?.type !== HTTP_REQUEST_TYPE || !isResultDownloadNode(node)) continue;
      node.parameters = {
        ...(node.parameters || {}),
        authentication: "genericCredentialType",
        genericAuthType: HEADER_CREDENTIAL_TYPE,
      };
      node.credentials = {
        ...(node.credentials || {}),
        [HEADER_CREDENTIAL_TYPE]: {
          id: credentialId,
          name: credentialName,
        },
      };
      patchedCount += 1;
    }
  }

  if (patchedCount !== 1) {
    throw new Error(
      `Expected exactly one Ticket result download node, found ${patchedCount}.`
    );
  }
  patchAiSummaryFallback(workflowDocument);
  return workflowDocument;
}


export function patchAiSummaryFallback(workflowDocument) {
  const workflows = Array.isArray(workflowDocument)
    ? workflowDocument
    : [workflowDocument];
  let patchedCount = 0;

  for (const workflow of workflows) {
    const nodesByName = new Map(
      (workflow?.nodes || []).map((node) => [String(node?.name || ""), node]),
    );
    for (const node of workflow?.nodes || []) {
      if (node?.type !== AI_AGENT_TYPE) continue;
      const targetName = workflow?.connections?.[node.name]?.main?.[0]?.[0]?.node;
      const targetNode = nodesByName.get(String(targetName || ""));
      const code = String(targetNode?.parameters?.jsCode || "");
      if (
        targetNode?.type !== CODE_NODE_TYPE
        || !code.includes("summary.output || summary.text")
        || !code.includes("AI \u603b\u7ed3\u672a\u751f\u6210")
      ) {
        continue;
      }

      node.onError = "continueRegularOutput";
      patchedCount += 1;
    }
  }

  if (patchedCount !== 1) {
    throw new Error(
      `Expected exactly one Ticket AI summary fallback chain, found ${patchedCount}.`
    );
  }
  return workflowDocument;
}


function isResultDownloadNode(node) {
  const url = String(node?.parameters?.url || "");
  return (
    url.includes("tos-backend:8000")
    && url.includes("files.find")
    && url.includes("downloadPath")
    && url.includes("result_excel")
  );
}


function main(argv) {
  const [workflowPath, credentialId, credentialName] = argv;
  if (!workflowPath) {
    throw new Error(
      "Usage: node patch-secured-result-download.mjs <workflow.json> "
      + "<credential-id> <credential-name>"
    );
  }
  const absolutePath = path.resolve(workflowPath);
  const document = JSON.parse(fs.readFileSync(absolutePath, "utf8"));
  patchSecuredResultDownload(document, { credentialId, credentialName });
  fs.writeFileSync(absolutePath, `${JSON.stringify(document, null, 2)}\n`, "utf8");
}


if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}

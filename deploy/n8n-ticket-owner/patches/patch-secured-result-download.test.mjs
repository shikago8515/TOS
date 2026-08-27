import assert from "node:assert/strict";
import test from "node:test";

import {
  patchAiSummaryFallback,
  patchSecuredResultDownload,
} from "./patch-secured-result-download.mjs";


function workflow() {
  return [{
    id: "ticket-owner-scheduled-collection",
    nodes: [
      {
        id: "download-result",
        type: "n8n-nodes-base.httpRequest",
        parameters: {
          method: "GET",
          url: "={{ 'http://tos-backend:8000' + $json.files.find((file) => file.fileRole === 'result_excel').downloadPath }}",
          authentication: "none",
        },
      },
      {
        id: "send-report",
        type: "n8n-nodes-base.emailSend",
        credentials: {
          smtp: { id: "smtp-existing", name: "existing relay" },
        },
      },
      {
        id: "ai-summary",
        name: "AI Agent: summarize",
        type: "@n8n/n8n-nodes-langchain.agent",
        parameters: { text: "={{ $json.prompt }}" },
      },
      {
        id: "format-email",
        name: "Format email with fallback",
        type: "n8n-nodes-base.code",
        parameters: {
          jsCode: [
            "const summary = $input.first().json ?? {};",
            "const rawSummary = String(summary.output || summary.text || '').trim();",
            "if (!rawSummary) return [{ json: { emailText: 'AI \u603b\u7ed3\u672a\u751f\u6210' } }];",
          ].join("\\n"),
        },
      },
    ],
    connections: {
      "AI Agent: summarize": {
        main: [[{ node: "Format email with fallback", type: "main", index: 0 }]],
      },
    },
  }];
}


test("patches only the Ticket result download with encrypted header auth", () => {
  const document = workflow();
  patchSecuredResultDownload(document, {
    credentialId: "tos-ticket-scheduler-download-auth",
    credentialName: "TOS Ticket scheduler download",
  });

  const [download, email, agent] = document[0].nodes;
  assert.equal(download.parameters.authentication, "genericCredentialType");
  assert.equal(download.parameters.genericAuthType, "httpHeaderAuth");
  assert.deepEqual(download.credentials.httpHeaderAuth, {
    id: "tos-ticket-scheduler-download-auth",
    name: "TOS Ticket scheduler download",
  });
  assert.deepEqual(email.credentials.smtp, {
    id: "smtp-existing",
    name: "existing relay",
  });
  assert.equal(agent.onError, "continueRegularOutput");
  assert.doesNotMatch(JSON.stringify(document), /scheduler-token|X-TOS-Scheduler-Token/);
});


test("is idempotent and rejects an unexpected workflow shape", () => {
  const document = workflow();
  const options = {
    credentialId: "tos-ticket-scheduler-download-auth",
    credentialName: "TOS Ticket scheduler download",
  };
  patchSecuredResultDownload(document, options);
  const once = JSON.stringify(document);
  patchSecuredResultDownload(document, options);
  assert.equal(JSON.stringify(document), once);

  assert.throws(
    () => patchSecuredResultDownload([{ nodes: [] }], options),
    /Expected exactly one/
  );
});


test("AI quota failures continue into the existing non-AI email fallback", () => {
  const document = workflow();
  patchAiSummaryFallback(document);
  const agent = document[0].nodes.find((node) => node.id === "ai-summary");
  const email = document[0].nodes.find((node) => node.id === "send-report");

  assert.equal(agent.onError, "continueRegularOutput");
  assert.deepEqual(email.credentials.smtp, {
    id: "smtp-existing",
    name: "existing relay",
  });
  assert.throws(
    () => patchAiSummaryFallback([{
      nodes: [{ name: "AI", type: "@n8n/n8n-nodes-langchain.agent" }],
      connections: {},
    }]),
    /Expected exactly one/
  );
});

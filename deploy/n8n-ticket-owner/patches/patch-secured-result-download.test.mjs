import assert from "node:assert/strict";
import test from "node:test";

import { patchSecuredResultDownload } from "./patch-secured-result-download.mjs";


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
    ],
  }];
}


test("patches only the Ticket result download with encrypted header auth", () => {
  const document = workflow();
  patchSecuredResultDownload(document, {
    credentialId: "tos-ticket-scheduler-download-auth",
    credentialName: "TOS Ticket scheduler download",
  });

  const [download, email] = document[0].nodes;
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

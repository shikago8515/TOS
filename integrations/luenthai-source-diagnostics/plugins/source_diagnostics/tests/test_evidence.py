import hashlib
import json
import zipfile
import base64
from pathlib import Path

from plugins.source_diagnostics.evidence import materialized_evidence
from plugins.source_diagnostics.workspace_modules import (
    expand_connection_modules,
    expand_workspace_modules,
)
from plugins.source_diagnostics.contracts import ConnectionConfig, WorkspaceConfig


class DownloadTransport:
    def __init__(self, content: bytes):
        self.content = content
        self.calls = []

    def download_evidence_file(self, job_id, file_id, **kwargs):
        self.calls.append((job_id, file_id, kwargs["agent_id"], kwargs["lease_id"]))
        kwargs["destination"].write_bytes(self.content)
        return {
            "size": len(self.content),
            "sha256": hashlib.sha256(self.content).hexdigest(),
            "contentType": "text/csv",
        }


def test_materialized_evidence_combines_logs_and_verified_business_file(tmp_path: Path) -> None:
    content = b"order,status\nA-1,failed\n"
    transport = DownloadTransport(content)
    job = {
        "jobId": "job-1",
        "failureEvidence": {"diagnosticEvidence": ["error checkout failed"]},
        "evidenceFiles": [{
            "fileId": "42",
            "refId": "tos-download-center:file:42",
            "fileName": "result.csv",
            "role": "result_file",
            "contentType": "text/csv",
            "size": len(content),
            "sha256": hashlib.sha256(content).hexdigest(),
        }],
    }

    with materialized_evidence(
        transport, job, agent_id="desktop-1", lease_id="lease-1"
    ) as documents:
        assert [item["role"] for item in documents] == ["diagnostic_log", "result_file"]
        assert all(item["status"] == "ready" for item in documents)
        assert "checkout failed" in documents[0]["text"]
        assert "A-1\tfailed" in documents[1]["text"]

    assert transport.calls == [("job-1", "42", "desktop-1", "lease-1")]


def test_xlsx_cells_are_extracted_without_persisting_a_raw_path(tmp_path: Path) -> None:
    workbook = tmp_path / "sample.xlsx"
    with zipfile.ZipFile(workbook, "w") as archive:
        archive.writestr(
            "xl/sharedStrings.xml",
            '<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>Order</t></si><si><t>Failed</t></si></sst>',
        )
        archive.writestr(
            "xl/worksheets/sheet1.xml",
            '<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row><c t="s"><v>0</v></c><c t="s"><v>1</v></c></row></sheetData></worksheet>',
        )
    content = workbook.read_bytes()
    transport = DownloadTransport(content)
    job = {"jobId": "job-xlsx", "evidenceFiles": [{
        "fileId": "7", "refId": "tos-download-center:file:7",
        "fileName": "result.xlsx", "role": "result_file",
        "contentType": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "size": len(content), "sha256": hashlib.sha256(content).hexdigest(),
    }]}

    with materialized_evidence(
        transport, job, agent_id="desktop-1", lease_id="lease-x"
    ) as documents:
        assert documents[0]["parser"] == "xlsx"
        assert "Order\tFailed" in documents[0]["text"]
        assert "destination" not in documents[0]


def test_pdf_evidence_is_neither_downloaded_nor_parsed(tmp_path: Path) -> None:
    class RefusingTransport:
        def download_evidence_file(self, *_args, **_kwargs):
            raise AssertionError("PDF evidence must not be downloaded")

    job = {
        "jobId": "pdf-job",
        "evidenceFiles": [
            {
                "fileId": "9",
                "refId": "tos-download-center:file:9",
                "fileName": "irrelevant-manual.pdf",
                "role": "attachment",
                "contentType": "application/pdf",
                "size": 1024,
                "sha256": "a" * 64,
            }
        ],
    }
    with materialized_evidence(
        RefusingTransport(), job, agent_id="agent", lease_id="lease"
    ) as documents:
        assert documents == []


def test_tos_workspace_discovers_business_modules_from_versioned_manifest(tmp_path: Path) -> None:
    manifest = tmp_path / "tms-electron-app" / "automation-apps" / "agent-capabilities.json"
    manifest.parent.mkdir(parents=True)
    manifest.write_text(
        json.dumps({"capabilities": [
            {"module": "shipping-automation"},
            {"module": "ticket-owner-statistics"},
            {"module": "../invalid"},
        ]}),
        encoding="utf-8",
    )

    expanded = expand_workspace_modules(
        WorkspaceConfig("tos", str(tmp_path), ("tms-backend",))
    )

    assert expanded.modules == (
        "tms-backend", "shipping-automation", "ticket-owner-statistics"
    )


def test_signed_credential_claims_narrow_discovered_modules(tmp_path: Path) -> None:
    manifest = tmp_path / "tms-electron-app" / "automation-apps" / "agent-capabilities.json"
    manifest.parent.mkdir(parents=True)
    manifest.write_text(json.dumps({"capabilities": [
        {"module": "shipping-automation"}, {"module": "ticket-owner-statistics"},
    ]}), encoding="utf-8")
    payload = json.dumps({"workspaces": [{
        "repoAlias": "tos", "modules": ["shipping-automation"],
    }]}).encode("utf-8")
    token = "lsa1." + base64.urlsafe_b64encode(payload).decode("ascii").rstrip("=") + ".signature"
    connection = ConnectionConfig(
        id="one", name="one", base_url="https://observer.example.com",
        agent_id="agent", source_system="tos", environment="production",
        scope_kind="tenant", scope_id="tenant-a", enabled=True,
        allow_source_to_local_model=True, poll_seconds=15, has_token=True,
        workspaces=(WorkspaceConfig("tos", str(tmp_path), ()),),
    )

    expanded = expand_connection_modules(connection, token)

    assert expanded.workspaces[0].modules == ("shipping-automation",)

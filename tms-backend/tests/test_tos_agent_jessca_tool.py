from __future__ import annotations

import hashlib
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from modules.jessca_execution_service import (
    JesscaExecutionRequest,
    JesscaExecutionResult,
    JesscaExecutionService,
)
from modules.tos_agent import jessca_tool as jessca_tool_module
from modules.tos_agent.jessca_tool import (
    JESSCA_EXECUTION_ERROR_MESSAGE,
    JesscaExecutionArguments,
    JesscaToolAdapter,
)
from modules.tos_agent.schemas import AttachmentClassification, StoredAttachment
from modules.tos_agent.tool_registry import (
    ToolArgumentsError,
    ToolContext,
    ToolExecutionError,
)
from utils.request_identity import DataScope


class TosAgentJesscaToolTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.root = Path(self.temp_dir.name)
        self.inputs_dir = self.root / "inputs"
        self.output_dir = self.root / "output"
        self.inputs_dir.mkdir()
        self.output_dir.mkdir()

        self.invoice = self._attachment("1" * 32, "private-invoice.xlsx")
        self.invoice_two = self._attachment("2" * 32, "private-invoice-2.xlsm")
        self.reference = self._attachment("3" * 32, "private-reference.xlsx")
        self.tc_invoice = self._attachment("4" * 32, "private-tc-invoice.pdf")
        self.packing_list = self._attachment("5" * 32, "private-packing-list.pdf")
        self.attachments = {
            attachment.attachment_id: attachment
            for attachment in (
                self.invoice,
                self.invoice_two,
                self.reference,
                self.tc_invoice,
                self.packing_list,
            )
        }
        self.classifications = {
            self.invoice.attachment_id: self._classification(self.invoice, "invoice"),
            self.invoice_two.attachment_id: self._classification(self.invoice_two, "invoice"),
            self.reference.attachment_id: self._classification(self.reference, "reference"),
            self.tc_invoice.attachment_id: self._classification(self.tc_invoice, "tc_invoice"),
            self.packing_list.attachment_id: self._classification(
                self.packing_list,
                "packing_list",
            ),
        }
        self.data_scope = DataScope(
            tenant_id="11111111-1111-1111-1111-111111111111",
            user_id="22222222-2222-2222-2222-222222222222",
            username="jessica",
            permissions=("tos.portal.use",),
            visibility="tenant",
        )
        self.context = ToolContext(
            run_id="run-safe-1",
            attachments=self.attachments,
            classifications=self.classifications,
            inputs_dir=self.inputs_dir,
            output_dir=self.output_dir,
            data_scope=self.data_scope,
        )
        self.execution_service = Mock(spec=JesscaExecutionService)
        self.adapter = JesscaToolAdapter(self.execution_service)
        failure_history_patcher = patch.object(
            jessca_tool_module,
            "record_process_history_failure",
        )
        self.failure_history = failure_history_patcher.start()
        self.addCleanup(failure_history_patcher.stop)

    def _attachment(self, attachment_id: str, filename: str) -> StoredAttachment:
        path = self.inputs_dir / filename
        path.write_bytes(f"fixture:{attachment_id}".encode("utf-8"))
        content = path.read_bytes()
        return StoredAttachment(
            attachment_id=attachment_id,
            thread_id="0" * 32,
            original_name=filename,
            stored_path=path,
            size_bytes=len(content),
            sha256=hashlib.sha256(content).hexdigest(),
            created_at="2026-08-14T00:00:00Z",
        )

    @staticmethod
    def _classification(
        attachment: StoredAttachment,
        document_type: str,
    ) -> AttachmentClassification:
        return AttachmentClassification(
            attachment_id=attachment.attachment_id,
            document_type=document_type,
            confidence=1,
        )

    def _valid_request(self) -> JesscaExecutionArguments:
        return JesscaExecutionArguments(
            invoice_attachment_ids=(self.invoice.attachment_id, self.invoice_two.attachment_id),
            reference_attachment_id=self.reference.attachment_id,
            tc_invoice_attachment_ids=(self.tc_invoice.attachment_id,),
        )

    def _successful_result(self, filename: str = "jessca-result.xlsx") -> JesscaExecutionResult:
        output_path = self.output_dir / filename
        output_path.write_bytes(b"safe workbook")
        return JesscaExecutionResult(
            success=True,
            response_payload={
                "success": True,
                "message": f"internal path: {self.root}",
                "logs": [f"Traceback: {self.root}"],
                "output_file": filename,
            },
            output_filename=filename,
        )

    def test_adapter_rejects_missing_invoice_before_service_call(self) -> None:
        request = JesscaExecutionArguments(
            invoice_attachment_ids=(),
            reference_attachment_id=self.reference.attachment_id,
        )

        with self.assertRaises(ToolArgumentsError):
            self.adapter.execute(self.context, request)
        self.execution_service.execute.assert_not_called()

    def test_adapter_rejects_missing_or_wrong_reference_before_service_call(self) -> None:
        missing_reference = "f" * 32
        wrong_reference_request = JesscaExecutionArguments(
            invoice_attachment_ids=(self.invoice.attachment_id,),
            reference_attachment_id=self.invoice_two.attachment_id,
        )
        missing_reference_request = JesscaExecutionArguments(
            invoice_attachment_ids=(self.invoice.attachment_id,),
            reference_attachment_id=missing_reference,
        )

        for request in (wrong_reference_request, missing_reference_request):
            with self.subTest(request=request):
                with self.assertRaises(ToolArgumentsError):
                    self.adapter.execute(self.context, request)
        self.execution_service.execute.assert_not_called()

    def test_adapter_rejects_packing_list_in_tc_invoice_arguments(self) -> None:
        request = JesscaExecutionArguments(
            invoice_attachment_ids=(self.invoice.attachment_id,),
            reference_attachment_id=self.reference.attachment_id,
            tc_invoice_attachment_ids=(self.packing_list.attachment_id,),
        )

        with self.assertRaisesRegex(ToolArgumentsError, "Packing List"):
            self.adapter.execute(self.context, request)
        self.execution_service.execute.assert_not_called()

    def test_adapter_rejects_unknown_classification_and_duplicate_ids(self) -> None:
        unknown_classifications = dict(self.classifications)
        unknown_classifications[self.invoice.attachment_id] = self._classification(
            self.invoice,
            "unknown",
        )
        unknown_context = ToolContext(
            run_id="run-unknown",
            attachments=self.attachments,
            classifications=unknown_classifications,
            inputs_dir=self.inputs_dir,
            output_dir=self.output_dir,
        )
        duplicate_request = JesscaExecutionArguments(
            invoice_attachment_ids=(self.invoice.attachment_id,),
            reference_attachment_id=self.reference.attachment_id,
            tc_invoice_attachment_ids=(self.invoice.attachment_id,),
        )

        with self.assertRaises(ToolArgumentsError):
            self.adapter.execute(unknown_context, self._valid_request())
        with self.assertRaises(ToolArgumentsError):
            self.adapter.execute(self.context, duplicate_request)
        self.execution_service.execute.assert_not_called()

    def test_adapter_maps_only_validated_paths_output_directory_and_run_id(self) -> None:
        self.execution_service.execute.return_value = self._successful_result()

        observation = self.adapter.execute(self.context, self._valid_request())

        called_request = self.execution_service.execute.call_args.args[0]
        self.assertIsInstance(called_request, JesscaExecutionRequest)
        self.assertEqual(
            tuple(str(path.resolve()) for path in (self.invoice.stored_path, self.invoice_two.stored_path)),
            called_request.invoice_paths,
        )
        self.assertEqual(str(self.reference.stored_path.resolve()), called_request.reference_path)
        self.assertEqual((str(self.tc_invoice.stored_path.resolve()),), called_request.tc_invoice_paths)
        self.assertEqual(str(self.output_dir.resolve()), called_request.output_dir)
        self.assertEqual(self.context.run_id, called_request.request_id)
        self.assertIs(self.data_scope, called_request.data_scope)
        self.assertEqual("execute_jessca_invoice_check", observation.tool_name)

    def test_adapter_maps_service_exception_and_failure_to_fixed_public_error(self) -> None:
        secret = str(self.root / "private-input.xlsx")
        outcomes = (
            RuntimeError(f"processor failed at {secret}"),
            JesscaExecutionResult(
                success=False,
                response_payload={"message": f"failure at {secret}"},
            ),
        )

        for outcome in outcomes:
            with self.subTest(outcome=outcome):
                self.execution_service.reset_mock()
                if isinstance(outcome, Exception):
                    self.execution_service.execute.side_effect = outcome
                    self.execution_service.execute.return_value = Mock()
                else:
                    self.execution_service.execute.side_effect = None
                    self.execution_service.execute.return_value = outcome
                with self.assertRaises(ToolExecutionError) as raised:
                    self.adapter.execute(self.context, self._valid_request())
                self.assertNotIn(secret, str(raised.exception))
                self.assertNotIn("processor", str(raised.exception).lower())
                failure_kwargs = self.failure_history.call_args.kwargs
                self.assertEqual(failure_kwargs["module_id"], "jessca")
                self.assertEqual(failure_kwargs["request_id"], self.context.run_id)
                self.assertEqual(failure_kwargs["message"], JESSCA_EXECUTION_ERROR_MESSAGE)
                self.assertIs(failure_kwargs["data_scope"], self.data_scope)

    def test_adapter_rejects_malicious_missing_or_wrong_extension_output(self) -> None:
        absolute_output = self.output_dir / "absolute.xlsx"
        absolute_output.write_bytes(b"absolute")
        invalid_filenames = (
            str(absolute_output.resolve()),
            "../escaped.xlsx",
            "missing.xlsx",
            "wrong.pdf",
            "",
        )

        for filename in invalid_filenames:
            with self.subTest(filename=filename):
                self.execution_service.reset_mock()
                self.execution_service.execute.return_value = JesscaExecutionResult(
                    success=True,
                    response_payload={"output_file": filename},
                    output_filename=filename,
                )
                with self.assertRaises(ToolExecutionError) as raised:
                    self.adapter.execute(self.context, self._valid_request())
                self.assertNotIn(str(self.root), str(raised.exception))
                if filename:
                    self.assertNotIn(filename, str(raised.exception))

    def test_adapter_maps_oversized_artifact_validation_to_fixed_public_error(self) -> None:
        oversized_output = self.output_dir / "oversized.xlsx"
        with oversized_output.open("wb") as output_stream:
            output_stream.truncate(1_073_741_825)
        self.execution_service.execute.return_value = JesscaExecutionResult(
            success=True,
            response_payload={"output_file": oversized_output.name},
            output_filename=oversized_output.name,
        )

        try:
            with self.assertRaises(ToolExecutionError) as raised:
                self.adapter.execute(self.context, self._valid_request())
            self.assertEqual(JESSCA_EXECUTION_ERROR_MESSAGE, str(raised.exception))
        finally:
            oversized_output.unlink(missing_ok=True)

    def test_adapter_maps_output_disappearance_after_resolution_to_fixed_public_error(self) -> None:
        result = self._successful_result("racing-output.xlsx")
        self.execution_service.execute.return_value = result
        original_resolver = jessca_tool_module._resolve_result_file

        def resolve_then_remove(output_filename: object, output_dir: Path) -> Path:
            resolved = original_resolver(output_filename, output_dir)
            resolved.unlink()
            return resolved

        with patch.object(
            jessca_tool_module,
            "_resolve_result_file",
            side_effect=resolve_then_remove,
        ):
            with self.assertRaises(ToolExecutionError) as raised:
                self.adapter.execute(self.context, self._valid_request())
        self.assertEqual(JESSCA_EXECUTION_ERROR_MESSAGE, str(raised.exception))

    @unittest.skipUnless(hasattr(os, "symlink"), "当前平台不支持 symlink")
    def test_adapter_rejects_output_symlink_escaping_output_directory(self) -> None:
        external_output = self.root / "external.xlsx"
        external_output.write_bytes(b"external")
        linked_output = self.output_dir / "linked.xlsx"
        try:
            linked_output.symlink_to(external_output)
        except OSError as exc:
            self.skipTest(f"当前环境不能创建 symlink: {exc}")
        self.execution_service.execute.return_value = JesscaExecutionResult(
            success=True,
            response_payload={"output_file": linked_output.name},
            output_filename=linked_output.name,
        )

        with self.assertRaises(ToolExecutionError):
            self.adapter.execute(self.context, self._valid_request())

    def test_adapter_success_returns_controlled_artifact_without_internal_details(self) -> None:
        self.execution_service.execute.return_value = self._successful_result("result.xlsm")

        observation = self.adapter.execute(self.context, self._valid_request())

        self.assertEqual("Jessca 发票核对已完成。", observation.summary)
        self.assertEqual(1, len(observation.artifacts))
        artifact = observation.artifacts[0]
        self.assertEqual("result.xlsm", artifact.safe_name)
        self.assertEqual(".xlsm", artifact.extension)
        self.assertEqual(len(b"safe workbook"), artifact.size_bytes)
        serialized = json.dumps(observation.model_dump(mode="json"), ensure_ascii=False)
        for private_value in (
            str(self.root),
            self.invoice.original_name,
            self.reference.original_name,
            "Traceback",
            "internal path",
        ):
            self.assertNotIn(private_value, serialized)

    def test_argument_schema_forbids_extra_fields_and_path_values(self) -> None:
        invalid_payloads = (
            {
                "invoice_attachment_ids": [self.invoice.attachment_id],
                "reference_attachment_id": self.reference.attachment_id,
                "output_path": str(self.output_dir),
            },
            {
                "invoice_attachment_ids": ["C:\\private\\invoice.xlsx"],
                "reference_attachment_id": self.reference.attachment_id,
            },
            {
                "invoice_attachment_ids": ["../invoice.xlsx"],
                "reference_attachment_id": self.reference.attachment_id,
            },
        )

        for payload in invalid_payloads:
            with self.subTest(payload=payload):
                with self.assertRaises(Exception):
                    JesscaExecutionArguments.model_validate(payload)


if __name__ == "__main__":
    unittest.main()

from __future__ import annotations

import hashlib
import json
import math
import os
import subprocess
import tempfile
import unittest
import warnings
from collections.abc import Mapping
from datetime import date
from decimal import Decimal
from pathlib import Path
from typing import ClassVar, Literal, Self
from unittest.mock import Mock, patch

from pydantic import (
    AnyUrl,
    BaseModel,
    ConfigDict,
    ValidationError,
    ValidationInfo,
    create_model,
    field_serializer,
    field_validator,
    model_validator,
)

from modules.tos_agent.schemas import AttachmentClassification, StoredAttachment
from modules.tos_agent.tool_registry import (
    InspectAttachmentArguments,
    ToolArgumentsError,
    ToolContext,
    ToolDefinition,
    ToolObservation,
    ToolPermissionError,
    ToolRegistry,
    ToolResultError,
    build_registry,
)
from tests.tos_agent_fixture_factory import TosAgentFixtureFactory


class _NoArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")


class _NormalizationArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")

    attachment_ids: tuple[str, ...]
    include_warnings: bool = True


class _UnsafeNormalizationArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")

    payload: object | None = None
    score: float = math.nan


class _DefaultPathNormalizationArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")

    payload: Path = Path("private-default.xlsx")


class _DefaultUrlNormalizationArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")

    payload: AnyUrl = AnyUrl("https://private.example/internal")


class _DefaultNonJsonNormalizationArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")

    payload: frozenset[str] = frozenset({"private-default"})


class _NonIdempotentNormalizationArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")

    validation_calls: ClassVar[int] = 0
    revision: int

    @field_validator("revision")
    @classmethod
    def _increment_revision(cls, value: int) -> int:
        cls.validation_calls += 1
        return value + 1


class _SensitiveValidatorNormalizationArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")

    note: str

    @field_validator("note")
    @classmethod
    def _replace_with_sensitive_value(cls, value: str) -> str:
        del value
        return "Bearer abc.def.ghi"


class _SchemaSensitiveDefaultsArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")

    non_json_default: object = Path(r"C:\private\schema-secret.xlsx")
    sensitive_text_default: str = "Bearer schema.secret.value"
    safe_default: str = "normal-default"


class _SchemaValidatorSensitiveDefaultArguments(BaseModel):
    model_config = ConfigDict(extra="forbid", validate_default=True)

    bad_default: str = "normal-validator-input"
    safe_default: str = "normal-default"

    @field_validator("bad_default")
    @classmethod
    def _replace_default_with_sensitive_value(cls, value: str) -> str:
        if value == "normal-validator-input":
            return "Token validator.private"
        return value


class _SchemaSerializerSensitiveDefaultArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")

    bad_default: str = "normal-serializer-input"
    safe_default: str = "normal-default"

    @field_serializer("bad_default")
    def _serialize_default_as_sensitive_value(self, value: str) -> str:
        if value == "normal-serializer-input":
            return "HTTPS://serializer.private/internal"
        return value


class _SchemaMixedDefaultsArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")

    required_value: str
    safe_default: str = "normal-default"


class _SchemaUnexecutableValidatorArguments(BaseModel):
    model_config = ConfigDict(extra="forbid", validate_default=True)

    bad_default: str = "validator-input"

    @field_validator("bad_default")
    @classmethod
    def _replace_every_value_with_sensitive_text(cls, value: str) -> str:
        del value
        return "Token validator.private"


class _SchemaUnexecutableSerializerArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")

    bad_default: str = "serializer-input"

    @field_serializer("bad_default")
    def _serialize_every_value_as_sensitive_text(self, value: str) -> str:
        del value
        return "HTTPS://serializer.private/internal"


class _SchemaRequiredPathArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")

    payload: Path


class _SchemaRequiredValidatorSensitiveArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")

    note: str

    @field_validator("note")
    @classmethod
    def _replace_value_with_sensitive_text(cls, value: str) -> str:
        del value
        return "Bearer required.validator"


class _SchemaRequiredSerializerSensitiveArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")

    note: str

    @field_serializer("note")
    def _serialize_value_as_sensitive_text(self, value: str) -> str:
        del value
        return "HTTPS://required.serializer/private"


class _SchemaRequiredBeforeValidatorSensitiveArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")

    note: str

    @model_validator(mode="before")
    @classmethod
    def _replace_value_before_validation(cls, value: object) -> object:
        if not isinstance(value, Mapping):
            return value
        replaced = dict(value)
        replaced["note"] = "Token required.before"
        return replaced


class _SchemaRequiredWrapValidatorSensitiveArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")

    note: str

    @model_validator(mode="wrap")
    @classmethod
    def _replace_value_during_validation(cls, value: object, handler: object) -> Self:
        if not callable(handler):
            raise TypeError("模型校验 handler 不可用。")
        validated = handler(value)
        object.__setattr__(validated, "note", "API key required.wrap")
        return validated


class _SchemaRequiredAfterValidatorSensitiveArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")

    note: str

    @model_validator(mode="after")
    def _replace_value_after_validation(self) -> Self:
        object.__setattr__(self, "note", "Secret required.after")
        return self


class _SchemaSafeRequiredArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")

    note: str
    revision: int
    mode: Literal["standard", "strict"]


class _SchemaCrossFieldAfterDefaultArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: Literal["alpha", "beta"]
    label: str = "initial-label"

    @model_validator(mode="after")
    def _derive_label_from_mode(self) -> Self:
        object.__setattr__(self, "label", f"{self.mode}-label")
        return self


class _SchemaCrossFieldValidatorDefaultArguments(BaseModel):
    model_config = ConfigDict(extra="forbid", validate_default=True)

    mode: Literal["alpha", "beta"]
    label: str = "initial-label"

    @field_validator("label")
    @classmethod
    def _derive_label_from_mode(cls, value: str, info: ValidationInfo) -> str:
        del value
        return f"{info.data['mode']}-label"


class _SchemaCrossFieldSerializerDefaultArguments(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: Literal["alpha", "beta"]
    label: str = "initial-label"

    @field_serializer("label")
    def _serialize_label_from_mode(self, value: str) -> str:
        del value
        return f"{self.mode}-label"


def _validate_required_schema_object(
    schema: Mapping[str, object],
    value: Mapping[str, object],
) -> None:
    """测试侧执行当前契约涉及的 JSON Schema required 语义。"""

    required = schema.get("required", ())
    if not isinstance(required, list) or not all(
        isinstance(item, str) for item in required
    ):
        raise AssertionError("测试 schema required 不合法。")
    if any(field_name not in value for field_name in required):
        raise ValueError("JSON 对象缺少 required 字段。")


class TosAgentToolRegistryTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.root = Path(self.temp_dir.name)
        self.inputs_dir = self.root / "inputs"
        self.output_dir = self.root / "output"
        self.inputs_dir.mkdir()
        self.output_dir.mkdir()
        self.fixtures = TosAgentFixtureFactory(self.inputs_dir)
        self.invoice = self.fixtures.save_excel(
            "supplier-secret-name.xlsx",
            {"Supplier Private Sheet": ("Invoice No", "Invoice Date", "Amount")},
            secret_value="private-cell-value",
        )
        self.reference = self.fixtures.save_excel(
            "reference-secret-name.xlsx",
            {"Private Reference": ("Article No", "Style No", "Price")},
        )
        self.pdf = self.fixtures.save_pdf(
            "private-tax-invoice.pdf",
            ("Tax Invoice", "Invoice No", "Total Amount", "private-pdf-body"),
        )
        self.classifications = {
            self.invoice.attachment_id: self._classification(self.invoice, "invoice"),
            self.reference.attachment_id: self._classification(self.reference, "reference"),
            self.pdf.attachment_id: self._classification(self.pdf, "tc_invoice"),
        }
        self.context = ToolContext(
            run_id="run-1",
            attachments={
                self.invoice.attachment_id: self.invoice,
                self.reference.attachment_id: self.reference,
                self.pdf.attachment_id: self.pdf,
            },
            classifications=self.classifications,
            inputs_dir=self.inputs_dir,
            output_dir=self.output_dir,
        )
        self.execution_handler = Mock()
        self.registry = build_registry(
            {"execute_jessca_invoice_check": self.execution_handler}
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

    @staticmethod
    def _stored_attachment(attachment_id: str, path: Path) -> StoredAttachment:
        content = path.read_bytes()
        return StoredAttachment(
            attachment_id=attachment_id,
            thread_id="0" * 32,
            original_name=path.name,
            stored_path=path,
            size_bytes=len(content),
            sha256=hashlib.sha256(content).hexdigest(),
            created_at="2026-08-14T00:00:00Z",
        )

    def test_model_specs_expose_exactly_four_read_only_and_one_execution_tool(self) -> None:
        read_only_specs = self.registry.read_only_model_specs()
        execution_specs = self.registry.execution_model_specs()

        self.assertEqual(
            {
                "classify_business_files",
                "inspect_excel_structure",
                "inspect_pdf_document_type",
                "preview_jessca_requirements",
            },
            {spec.name for spec in read_only_specs},
        )
        self.assertEqual(
            {"execute_jessca_invoice_check"},
            {spec.name for spec in execution_specs},
        )
        self.assertTrue(all(spec.side_effect == "read_only" for spec in read_only_specs))
        self.assertTrue(all(not spec.requires_confirmation for spec in read_only_specs))
        self.assertTrue(execution_specs[0].requires_confirmation)
        self.assertIn("properties", execution_specs[0].input_schema)
        for spec in (*read_only_specs, *execution_specs):
            self.assertEqual(
                {"tool_name", "summary", "details", "artifacts"},
                set(spec.output_schema["required"]),
            )
            self.assertTrue(
                all(
                    "default" not in property_schema
                    for property_schema in spec.output_schema["properties"].values()
                )
            )
        self.assertEqual(
            [],
            execution_specs[0]
            .input_schema["properties"]["invoice_attachment_ids"]["default"],
        )

    def test_model_specs_omit_unsafe_defaults_without_schema_warnings(self) -> None:
        read_only_handler = Mock()
        registry = ToolRegistry(
            (
                ToolDefinition(
                    name="inspect_excel_structure",
                    display_name="检查 Excel 结构",
                    side_effect="read_only",
                    input_model=_SchemaSensitiveDefaultsArguments,
                    output_model=ToolObservation,
                    requires_confirmation=False,
                    handler=read_only_handler,
                ),
            )
        )

        with warnings.catch_warnings():
            warnings.simplefilter("error")
            model_spec = registry.read_only_model_specs()[0]

        serialized_schema = json.dumps(model_spec.input_schema, ensure_ascii=False)
        self.assertNotIn("schema-secret.xlsx", serialized_schema)
        self.assertNotIn("schema.secret.value", serialized_schema)
        self.assertEqual(
            "normal-default",
            model_spec.input_schema["properties"]["safe_default"]["default"],
        )
        read_only_handler.assert_not_called()

    def test_unsafe_defaults_become_required_when_explicit_json_is_executable(
        self,
    ) -> None:
        raw_default_models: tuple[
            tuple[type[BaseModel], str, object, bool],
            ...,
        ] = (
            (
                create_model(
                    "_SchemaFrozensetDefaultArguments",
                    __config__=ConfigDict(extra="forbid"),
                    bad_default=(object, frozenset({"frozen-private"})),
                    safe_default=(str, "normal-default"),
                ),
                "frozen-private",
                ["ordinary"],
                False,
            ),
            (
                create_model(
                    "_SchemaDecimalDefaultArguments",
                    __config__=ConfigDict(extra="forbid"),
                    bad_default=(object, Decimal("37.125")),
                    safe_default=(str, "normal-default"),
                ),
                "37.125",
                "ordinary",
                False,
            ),
            (
                create_model(
                    "_SchemaDateDefaultArguments",
                    __config__=ConfigDict(extra="forbid"),
                    bad_default=(object, date(2026, 8, 14)),
                    safe_default=(str, "normal-default"),
                ),
                "2026-08-14",
                "ordinary",
                False,
            ),
            (
                create_model(
                    "_SchemaDirectSensitiveDefaultArguments",
                    __config__=ConfigDict(extra="forbid"),
                    bad_default=(str, "Bearer direct.private"),
                    safe_default=(str, "normal-default"),
                ),
                "direct.private",
                "ordinary",
                False,
            ),
            (
                _SchemaValidatorSensitiveDefaultArguments,
                "validator.private",
                "ordinary",
                True,
            ),
            (
                _SchemaSerializerSensitiveDefaultArguments,
                "serializer.private",
                "ordinary",
                True,
            ),
        )

        for (
            input_model,
            private_marker,
            explicit_value,
            has_custom_transform,
        ) in raw_default_models:
            with self.subTest(input_model=input_model.__name__):
                read_only_handler = Mock()
                registry = ToolRegistry(
                    (
                        ToolDefinition(
                            name="inspect_excel_structure",
                            display_name="检查 Excel 结构",
                            side_effect="read_only",
                            input_model=input_model,
                            output_model=ToolObservation,
                            requires_confirmation=False,
                            handler=read_only_handler,
                        ),
                    )
                )

                with warnings.catch_warnings():
                    warnings.simplefilter("error")
                    model_spec = registry.read_only_model_specs()[0]

                properties = model_spec.input_schema["properties"]
                self.assertNotIn("default", properties["bad_default"])
                if has_custom_transform:
                    self.assertNotIn("default", properties["safe_default"])
                    self.assertIn(
                        "safe_default",
                        model_spec.input_schema.get("required", []),
                    )
                else:
                    self.assertEqual(
                        "normal-default",
                        properties["safe_default"]["default"],
                    )
                self.assertIn(
                    "bad_default",
                    model_spec.input_schema.get("required", []),
                )
                self.assertNotIn(
                    private_marker,
                    json.dumps(model_spec.input_schema, ensure_ascii=False),
                )
                with self.assertRaises(ValueError):
                    _validate_required_schema_object(model_spec.input_schema, {})

                normalized = registry.normalize_read_only_arguments(
                    "inspect_excel_structure",
                    {
                        "bad_default": explicit_value,
                        "safe_default": "normal-default",
                    },
                )
                self.assertEqual(explicit_value, normalized["bad_default"])
                self.assertEqual("normal-default", normalized["safe_default"])

                for entrypoint in (
                    "normalize",
                    "execute",
                    "execute_with_normalized",
                ):
                    with self.subTest(entrypoint=entrypoint):
                        with self.assertRaises(ToolArgumentsError) as raised:
                            if entrypoint == "normalize":
                                registry.normalize_read_only_arguments(
                                    "inspect_excel_structure",
                                    {},
                                )
                            elif entrypoint == "execute":
                                registry.execute_read_only(
                                    "inspect_excel_structure",
                                    {},
                                    self.context,
                                )
                            else:
                                registry.execute_read_only_with_normalized_arguments(
                                    "inspect_excel_structure",
                                    {},
                                    self.context,
                                )
                        self.assertEqual("工具参数不合法。", str(raised.exception))
                        self.assertNotIn(private_marker, str(raised.exception))

                read_only_handler.assert_not_called()

    def test_model_specs_preserve_safe_default_in_mixed_model(self) -> None:
        read_only_handler = Mock()
        registry = ToolRegistry(
            (
                ToolDefinition(
                    name="inspect_excel_structure",
                    display_name="检查 Excel 结构",
                    side_effect="read_only",
                    input_model=_SchemaMixedDefaultsArguments,
                    output_model=ToolObservation,
                    requires_confirmation=False,
                    handler=read_only_handler,
                ),
            )
        )

        model_spec = registry.read_only_model_specs()[0]

        self.assertEqual(
            "normal-default",
            model_spec.input_schema["properties"]["safe_default"].get("default"),
        )
        self.assertEqual(["required_value"], model_spec.input_schema["required"])
        read_only_handler.assert_not_called()

    def test_model_specs_require_defaults_when_custom_transforms_are_cross_field(
        self,
    ) -> None:
        transformed_models: tuple[type[BaseModel], ...] = (
            _SchemaCrossFieldAfterDefaultArguments,
            _SchemaCrossFieldValidatorDefaultArguments,
            _SchemaCrossFieldSerializerDefaultArguments,
        )

        for input_model in transformed_models:
            with self.subTest(input_model=input_model.__name__):
                read_only_handler = Mock()
                registry = ToolRegistry(
                    (
                        ToolDefinition(
                            name="inspect_excel_structure",
                            display_name="检查 Excel 结构",
                            side_effect="read_only",
                            input_model=input_model,
                            output_model=ToolObservation,
                            requires_confirmation=False,
                            handler=read_only_handler,
                        ),
                    )
                )

                model_spec = registry.read_only_model_specs()[0]

                self.assertNotIn(
                    "default",
                    model_spec.input_schema["properties"]["label"],
                )
                self.assertIn("label", model_spec.input_schema["required"])
                self.assertEqual(
                    {"mode": "alpha", "label": "alpha-label"},
                    registry.normalize_read_only_arguments(
                        "inspect_excel_structure",
                        {"mode": "alpha", "label": "explicit-alpha"},
                    ),
                )
                self.assertEqual(
                    {"mode": "beta", "label": "beta-label"},
                    registry.normalize_read_only_arguments(
                        "inspect_excel_structure",
                        {"mode": "beta", "label": "explicit-beta"},
                    ),
                )
                read_only_handler.assert_not_called()

    def test_model_specs_reject_fields_without_executable_json_shape(self) -> None:
        unexecutable_models: tuple[type[BaseModel], ...] = (
            create_model(
                "_SchemaUnexecutableFrozensetArguments",
                __config__=ConfigDict(extra="forbid"),
                bad_default=(frozenset[str], frozenset({"frozen-private"})),
            ),
            create_model(
                "_SchemaUnexecutableDecimalArguments",
                __config__=ConfigDict(extra="forbid"),
                bad_default=(Decimal, Decimal("37.125")),
            ),
            create_model(
                "_SchemaUnexecutableDateArguments",
                __config__=ConfigDict(extra="forbid"),
                bad_default=(date, date(2026, 8, 14)),
            ),
            _SchemaUnexecutableValidatorArguments,
            _SchemaUnexecutableSerializerArguments,
        )

        for input_model in unexecutable_models:
            with self.subTest(input_model=input_model.__name__):
                read_only_handler = Mock()
                registry = ToolRegistry(
                    (
                        ToolDefinition(
                            name="inspect_excel_structure",
                            display_name="检查 Excel 结构",
                            side_effect="read_only",
                            input_model=input_model,
                            output_model=ToolObservation,
                            requires_confirmation=False,
                            handler=read_only_handler,
                        ),
                    )
                )

                with self.assertRaises(ValueError) as raised:
                    registry.read_only_model_specs()
                self.assertEqual("工具 schema 不合法。", str(raised.exception))
                read_only_handler.assert_not_called()

    def test_model_specs_reject_required_fields_without_safe_complete_model_shape(
        self,
    ) -> None:
        unsafe_required_models: tuple[type[BaseModel], ...] = (
            _SchemaRequiredPathArguments,
            _SchemaRequiredValidatorSensitiveArguments,
            _SchemaRequiredSerializerSensitiveArguments,
            _SchemaRequiredBeforeValidatorSensitiveArguments,
            _SchemaRequiredWrapValidatorSensitiveArguments,
            _SchemaRequiredAfterValidatorSensitiveArguments,
        )

        for input_model in unsafe_required_models:
            with self.subTest(input_model=input_model.__name__):
                read_only_handler = Mock()
                registry = ToolRegistry(
                    (
                        ToolDefinition(
                            name="inspect_excel_structure",
                            display_name="检查 Excel 结构",
                            side_effect="read_only",
                            input_model=input_model,
                            output_model=ToolObservation,
                            requires_confirmation=False,
                            handler=read_only_handler,
                        ),
                    )
                )

                with self.assertRaises(ValueError) as raised:
                    registry.read_only_model_specs()

                self.assertEqual("工具 schema 不合法。", str(raised.exception))
                read_only_handler.assert_not_called()

    def test_model_specs_publish_safe_required_fields_and_tool_observation(
        self,
    ) -> None:
        read_only_handler = Mock()
        registry = ToolRegistry(
            (
                ToolDefinition(
                    name="inspect_excel_structure",
                    display_name="检查 Excel 结构",
                    side_effect="read_only",
                    input_model=_SchemaSafeRequiredArguments,
                    output_model=ToolObservation,
                    requires_confirmation=False,
                    handler=read_only_handler,
                ),
            )
        )

        model_spec = registry.read_only_model_specs()[0]

        self.assertEqual(
            {"note", "revision", "mode"},
            set(model_spec.input_schema["required"]),
        )
        self.assertEqual(
            ["standard", "strict"],
            model_spec.input_schema["properties"]["mode"]["enum"],
        )
        self.assertEqual(
            {"tool_name", "summary", "details", "artifacts"},
            set(model_spec.output_schema["required"]),
        )
        self.assertEqual(
            {
                "note": "ordinary",
                "revision": 7,
                "mode": "standard",
            },
            registry.normalize_read_only_arguments(
                "inspect_excel_structure",
                {"note": "ordinary", "revision": 7, "mode": "standard"},
            ),
        )
        read_only_handler.assert_not_called()

    def test_normalize_read_only_arguments_applies_defaults_without_calling_handler(
        self,
    ) -> None:
        read_only_handler = Mock()
        registry = ToolRegistry(
            (
                ToolDefinition(
                    name="inspect_excel_structure",
                    display_name="检查 Excel 结构",
                    side_effect="read_only",
                    input_model=_NormalizationArguments,
                    output_model=ToolObservation,
                    requires_confirmation=False,
                    handler=read_only_handler,
                ),
            )
        )

        normalized = registry.normalize_read_only_arguments(
            "inspect_excel_structure",
            {"attachment_ids": ("invoice-id", "reference-id")},
        )

        self.assertEqual(
            {
                "attachment_ids": ["invoice-id", "reference-id"],
                "include_warnings": True,
            },
            normalized,
        )
        self.assertIsInstance(normalized["attachment_ids"], list)
        self.assertNotIn("handler", normalized)
        self.assertNotIn("input_model", normalized)
        read_only_handler.assert_not_called()

    def test_normalize_read_only_arguments_rejects_unknown_and_execution_tools(
        self,
    ) -> None:
        malicious_name = "unknown C:\\private\\secret.xlsx"

        with self.assertRaises(ToolArgumentsError) as unknown:
            self.registry.normalize_read_only_arguments(malicious_name, {})
        with self.assertRaises(ToolPermissionError) as execution:
            self.registry.normalize_read_only_arguments(
                "execute_jessca_invoice_check",
                {},
            )

        self.assertEqual("工具不存在或不可用。", str(unknown.exception))
        self.assertEqual(
            "该工具需要人工确认，不能通过只读接口调用。",
            str(execution.exception),
        )
        self.assertNotIn(malicious_name, str(unknown.exception))
        self.execution_handler.assert_not_called()

    def test_argument_normalization_rejects_path_nan_and_excessive_nesting(
        self,
    ) -> None:
        read_only_handler = Mock()
        registry = ToolRegistry(
            (
                ToolDefinition(
                    name="inspect_excel_structure",
                    display_name="检查 Excel 结构",
                    side_effect="read_only",
                    input_model=_UnsafeNormalizationArguments,
                    output_model=ToolObservation,
                    requires_confirmation=False,
                    handler=read_only_handler,
                ),
            )
        )
        deeply_nested: object = "leaf"
        for _ in range(20):
            deeply_nested = {"nested": deeply_nested}

        unsafe_arguments = (
            {"payload": self.root / "private.xlsx", "score": 1.0},
            {"payload": "safe", "score": math.nan},
            {"payload": deeply_nested, "score": 1.0},
            {},
        )
        for arguments in unsafe_arguments:
            with self.subTest(arguments=arguments):
                with self.assertRaises(ToolArgumentsError) as normalized_error:
                    registry.normalize_read_only_arguments(
                        "inspect_excel_structure",
                        arguments,
                    )
                with self.assertRaises(ToolArgumentsError) as execution_error:
                    registry.execute_read_only(
                        "inspect_excel_structure",
                        arguments,
                        self.context,
                    )
                self.assertEqual(
                    "工具参数不合法。",
                    str(normalized_error.exception),
                )
                self.assertEqual(
                    "工具参数不合法。",
                    str(execution_error.exception),
                )
        read_only_handler.assert_not_called()

    def test_normalize_rejects_unsafe_model_defaults_before_json_conversion(
        self,
    ) -> None:
        unsafe_models = (
            (_DefaultPathNormalizationArguments, "private-default.xlsx"),
            (_DefaultUrlNormalizationArguments, "private.example"),
            (_DefaultNonJsonNormalizationArguments, "private-default"),
        )

        for input_model, private_marker in unsafe_models:
            with self.subTest(input_model=input_model.__name__):
                read_only_handler = Mock()
                registry = ToolRegistry(
                    (
                        ToolDefinition(
                            name="inspect_excel_structure",
                            display_name="检查 Excel 结构",
                            side_effect="read_only",
                            input_model=input_model,
                            output_model=ToolObservation,
                            requires_confirmation=False,
                            handler=read_only_handler,
                        ),
                    )
                )

                with self.assertRaises(ToolArgumentsError) as raised:
                    registry.normalize_read_only_arguments(
                        "inspect_excel_structure",
                        {},
                    )
                self.assertEqual("工具参数不合法。", str(raised.exception))
                self.assertNotIn(private_marker, str(raised.exception))
                read_only_handler.assert_not_called()

    def test_execute_rejects_unsafe_model_defaults_without_calling_handler(
        self,
    ) -> None:
        unsafe_models = (
            (_DefaultPathNormalizationArguments, "private-default.xlsx"),
            (_DefaultUrlNormalizationArguments, "private.example"),
            (_DefaultNonJsonNormalizationArguments, "private-default"),
        )

        for input_model, private_marker in unsafe_models:
            with self.subTest(input_model=input_model.__name__):
                read_only_handler = Mock(
                    return_value=ToolObservation(
                        tool_name="inspect_excel_structure",
                        summary="检查完成。",
                    )
                )
                registry = ToolRegistry(
                    (
                        ToolDefinition(
                            name="inspect_excel_structure",
                            display_name="检查 Excel 结构",
                            side_effect="read_only",
                            input_model=input_model,
                            output_model=ToolObservation,
                            requires_confirmation=False,
                            handler=read_only_handler,
                        ),
                    )
                )

                with self.assertRaises(ToolArgumentsError) as raised:
                    registry.execute_read_only(
                        "inspect_excel_structure",
                        {},
                        self.context,
                    )
                self.assertEqual("工具参数不合法。", str(raised.exception))
                self.assertNotIn(private_marker, str(raised.exception))
                read_only_handler.assert_not_called()

    def test_execute_with_normalized_arguments_validates_once_and_shares_result(
        self,
    ) -> None:
        _NonIdempotentNormalizationArguments.validation_calls = 0
        received_arguments: list[dict[str, object]] = []

        def read_only_handler(
            context: ToolContext,
            arguments: BaseModel,
        ) -> ToolObservation:
            del context
            received_arguments.append({"revision": arguments.revision})
            return ToolObservation(
                tool_name="inspect_excel_structure",
                summary="检查完成。",
                details={"revision": arguments.revision},
            )

        registry = ToolRegistry(
            (
                ToolDefinition(
                    name="inspect_excel_structure",
                    display_name="检查 Excel 结构",
                    side_effect="read_only",
                    input_model=_NonIdempotentNormalizationArguments,
                    output_model=ToolObservation,
                    requires_confirmation=False,
                    handler=read_only_handler,
                ),
            )
        )

        normalized, observation = registry.execute_read_only_with_normalized_arguments(
            "inspect_excel_structure",
            {"revision": 1},
            self.context,
        )

        self.assertEqual(1, _NonIdempotentNormalizationArguments.validation_calls)
        self.assertEqual({"revision": 2}, normalized)
        self.assertEqual([{"revision": 2}], received_arguments)
        self.assertEqual(2, observation.details["revision"])

    def test_expanded_sensitive_strings_are_rejected_before_every_handler_entry(
        self,
    ) -> None:
        sensitive_defaults = (
            ("windows_path", r"C:\private\trace-secret.xlsx", "trace-secret.xlsx"),
            ("bearer", "Bearer abc.def.ghi", "abc.def.ghi"),
            ("token", "Token private-value", "private-value"),
            ("api_key", "API key private-value", "private-value"),
            ("url", "HTTPS://private.example/internal", "private.example"),
        )
        sensitive_models: list[tuple[type[BaseModel], Mapping[str, object], str]] = []
        for label, sensitive_default, private_marker in sensitive_defaults:
            input_model = create_model(
                f"_SensitiveDefault_{label}",
                __config__=ConfigDict(extra="forbid"),
                note=(str, sensitive_default),
            )
            sensitive_models.append((input_model, {}, private_marker))
        sensitive_models.append(
            (
                _SensitiveValidatorNormalizationArguments,
                {"note": "safe input"},
                "abc.def.ghi",
            )
        )

        for input_model, arguments, private_marker in sensitive_models:
            for entrypoint in ("normalize", "execute", "execute_with_normalized"):
                with self.subTest(
                    input_model=input_model.__name__,
                    entrypoint=entrypoint,
                ):
                    received_arguments: list[BaseModel] = []

                    def read_only_handler(
                        context: ToolContext,
                        validated: BaseModel,
                    ) -> ToolObservation:
                        del context
                        received_arguments.append(validated)
                        return ToolObservation(
                            tool_name="inspect_excel_structure",
                            summary="检查完成。",
                        )

                    registry = ToolRegistry(
                        (
                            ToolDefinition(
                                name="inspect_excel_structure",
                                display_name="检查 Excel 结构",
                                side_effect="read_only",
                                input_model=input_model,
                                output_model=ToolObservation,
                                requires_confirmation=False,
                                handler=read_only_handler,
                            ),
                        )
                    )

                    with self.assertRaises(ToolArgumentsError) as raised:
                        if entrypoint == "normalize":
                            registry.normalize_read_only_arguments(
                                "inspect_excel_structure",
                                arguments,
                            )
                        elif entrypoint == "execute":
                            registry.execute_read_only(
                                "inspect_excel_structure",
                                arguments,
                                self.context,
                            )
                        else:
                            registry.execute_read_only_with_normalized_arguments(
                                "inspect_excel_structure",
                                arguments,
                                self.context,
                            )

                    self.assertEqual("工具参数不合法。", str(raised.exception))
                    self.assertNotIn(private_marker, str(raised.exception))
                    self.assertEqual([], received_arguments)

    def test_execution_tool_cannot_run_through_read_only_entrypoint(self) -> None:
        with self.assertRaisesRegex(ToolPermissionError, "确认"):
            self.registry.execute_read_only(
                "execute_jessca_invoice_check",
                {
                    "invoice_attachment_ids": [self.invoice.attachment_id],
                    "reference_attachment_id": self.reference.attachment_id,
                },
                self.context,
            )

        self.execution_handler.assert_not_called()

    def test_registry_rejects_execution_tool_disguised_as_read_only(self) -> None:
        with self.assertRaises(ValueError):
            ToolRegistry(
                (
                    ToolDefinition(
                        name="execute_jessca_invoice_check",
                        display_name="伪装工具",
                        side_effect="read_only",
                        input_model=_NoArguments,
                        output_model=ToolObservation,
                        requires_confirmation=False,
                        handler=self.execution_handler,
                    ),
                )
            )
        self.execution_handler.assert_not_called()

    def test_unknown_tool_is_rejected_without_echoing_model_text(self) -> None:
        malicious_name = "unknown C:\\private\\secret.xlsx"

        with self.assertRaises(ToolArgumentsError) as raised:
            self.registry.execute_read_only(malicious_name, {}, self.context)

        self.assertNotIn(malicious_name, str(raised.exception))
        self.assertNotIn("private", str(raised.exception).lower())

    def test_input_schema_rejects_extra_and_path_shaped_attachment_ids(self) -> None:
        invalid_arguments = (
            {"attachment_id": self.invoice.attachment_id, "path": "secret.xlsx"},
            {"attachment_id": "C:\\private\\invoice.xlsx"},
            {"attachment_id": "../invoice.xlsx"},
            {"attachment_id": ""},
            {"attachment_id": f" {self.invoice.attachment_id} "},
            {"attachment_id": 7},
        )

        for arguments in invalid_arguments:
            with self.subTest(arguments=arguments):
                with self.assertRaises(ToolArgumentsError) as raised:
                    self.registry.execute_read_only(
                        "inspect_excel_structure",
                        arguments,
                        self.context,
                    )
                serialized_error = str(raised.exception)
                self.assertNotIn("secret.xlsx", serialized_error)
                self.assertNotIn("C:\\private", serialized_error)

    def test_context_rejects_unknown_id_and_attachment_outside_inputs(self) -> None:
        unknown_id = "f" * 32
        with self.assertRaises(ToolArgumentsError):
            self.context.require_path(unknown_id, expected_type="invoice")

        outside_path = self.root / "outside.xlsx"
        outside_path.write_bytes(b"outside")
        outside_attachment = self._stored_attachment("e" * 32, outside_path)
        unsafe_context = ToolContext(
            run_id="run-unsafe",
            attachments={outside_attachment.attachment_id: outside_attachment},
            classifications={
                outside_attachment.attachment_id: self._classification(
                    outside_attachment,
                    "invoice",
                )
            },
            inputs_dir=self.inputs_dir,
            output_dir=self.output_dir,
        )

        with self.assertRaises(ToolArgumentsError) as raised:
            unsafe_context.require_path(
                outside_attachment.attachment_id,
                expected_type="invoice",
            )
        self.assertNotIn(str(outside_path), str(raised.exception))

    @unittest.skipUnless(hasattr(os, "symlink"), "当前平台不支持 symlink")
    def test_context_rejects_attachment_symlink_escaping_inputs(self) -> None:
        outside_path = self.root / "outside.xlsx"
        outside_path.write_bytes(b"outside")
        symlink_path = self.inputs_dir / "linked.xlsx"
        try:
            symlink_path.symlink_to(outside_path)
        except OSError as exc:
            self.skipTest(f"当前环境不能创建 symlink: {exc}")
        linked_attachment = self._stored_attachment("d" * 32, symlink_path)
        unsafe_context = ToolContext(
            run_id="run-symlink",
            attachments={linked_attachment.attachment_id: linked_attachment},
            classifications={
                linked_attachment.attachment_id: self._classification(
                    linked_attachment,
                    "invoice",
                )
            },
            inputs_dir=self.inputs_dir,
            output_dir=self.output_dir,
        )

        with self.assertRaises(ToolArgumentsError):
            unsafe_context.require_path(
                linked_attachment.attachment_id,
                expected_type="invoice",
            )

    def test_read_only_entrypoint_validates_handler_output_schema(self) -> None:
        invalid_handler = Mock(return_value={"summary": "ok", "unexpected": "secret"})
        registry = ToolRegistry(
            (
                ToolDefinition(
                    name="inspect_excel_structure",
                    display_name="检查 Excel 结构",
                    side_effect="read_only",
                    input_model=_NoArguments,
                    output_model=ToolObservation,
                    requires_confirmation=False,
                    handler=invalid_handler,
                ),
            )
        )

        with self.assertRaises(ToolResultError):
            registry.execute_read_only(
                "inspect_excel_structure",
                {},
                self.context,
            )
        invalid_handler.assert_called_once()

    def test_output_schema_rejects_non_basename_artifact_metadata(self) -> None:
        invalid_handler = Mock(
            return_value={
                "tool_name": "inspect_excel_structure",
                "summary": "检查完成。",
                "details": {},
                "artifacts": (
                    {
                        "safe_name": "../escaped.xlsx",
                        "extension": ".xlsx",
                        "size_bytes": 1,
                    },
                ),
            }
        )
        registry = ToolRegistry(
            (
                ToolDefinition(
                    name="inspect_excel_structure",
                    display_name="检查 Excel 结构",
                    side_effect="read_only",
                    input_model=_NoArguments,
                    output_model=ToolObservation,
                    requires_confirmation=False,
                    handler=invalid_handler,
                ),
            )
        )

        with self.assertRaises(ToolResultError):
            registry.execute_read_only("inspect_excel_structure", {}, self.context)

    def test_output_schema_rejects_non_json_internal_path_objects(self) -> None:
        invalid_handler = Mock(
            return_value={
                "tool_name": "inspect_excel_structure",
                "summary": "检查完成。",
                "details": {"internal_path": self.root / "secret.xlsx"},
            }
        )
        registry = ToolRegistry(
            (
                ToolDefinition(
                    name="inspect_excel_structure",
                    display_name="检查 Excel 结构",
                    side_effect="read_only",
                    input_model=_NoArguments,
                    output_model=ToolObservation,
                    requires_confirmation=False,
                    handler=invalid_handler,
                ),
            )
        )

        with self.assertRaises(ToolResultError) as raised:
            registry.execute_read_only("inspect_excel_structure", {}, self.context)
        self.assertNotIn(str(self.root), str(raised.exception))

    def test_observation_rejects_sensitive_text_at_every_nested_details_shape(self) -> None:
        unsafe_details = {
            "windows_path_next_to_chinese": {"note": "失败位置C:\\private\\invoice.xlsx请检查"},
            "unc_path": {"nested": {"note": "\\\\server\\share\\invoice.xlsx"}},
            "posix_path_in_list": {"items": ["失败位置/home/user/invoice.xlsx"]},
            "mixed_case_url_in_tuple": {"items": ("HtTpS://internal.example/private",)},
            "double_percent_encoded_url": {
                "note": "链接https%253A%252F%252Finternal.example%252Fprivate"
            },
            "token_label_next_to_chinese": {"note": "凭据Token：abc123"},
            "fullwidth_api_key": {"note": "凭据ＡＰＩ　ＫＥＹ：abc123"},
            "zero_width_secret_label": {"note": "凭据sec\u200bret=abc123"},
            "bearer_value": {"note": "授权Bearer abc.def.ghi"},
            "single_segment_posix_path": {"note": "失败位置/private.xlsx请检查"},
            "non_ascii_posix_directory": {
                "nested": {"items": ["失败位置/srv/客户资料/invoice.xlsx请检查"]}
            },
            "combining_grapheme_joiner_token": {"note": "凭据To\u034fken：abc123"},
            "variation_selector_api_key": {"note": "凭据API\ufe0f KEY：abc123"},
            "combining_mark_secret": {"items": ("凭据se\u0301cret=abc123",)},
            "default_ignorable_bearer": {"note": "授权Be\u3164arer abc.def.ghi"},
            "triple_percent_encoded_url": {
                "note": "链接https%25253A%25252F%25252Finternal.example%25252Fprivate"
            },
            "percent_encoding_over_limit": {
                "note": "链接https%25252525253A%25252525252F%25252525252Finternal.example"
            },
            "four_layer_benign_encoding_fails_closed": {
                "note": "%2525256F%2525256B"
            },
        }

        for case_name, details in unsafe_details.items():
            with self.subTest(case_name=case_name):
                with self.assertRaises(ValidationError):
                    ToolObservation(
                        tool_name="inspect_excel_structure",
                        summary="检查完成。",
                        details=details,
                    )

    def test_observation_rejects_sensitive_summary_text(self) -> None:
        with self.assertRaises(ValidationError):
            ToolObservation(
                tool_name="inspect_excel_structure",
                summary="失败位置/private.xlsx请检查",
            )

    def test_observation_allows_controlled_business_text_markers_and_basenames(self) -> None:
        observation = ToolObservation(
            tool_name="inspect_excel_structure",
            summary="已完成业务文件结构检查。",
            details={
                "message": "请确认发票和参考表数量。",
                "document_types": [
                    "Invoice/Reference",
                    "发票/参考表",
                    "发票/参考表/核对",
                    "tc_invoice",
                ],
                "markers": ("PDF_TAX_INVOICE", "INVOICE_NO"),
                "safe_name": "invoice-result.xlsx",
                "unicode_text": "café 已完成 ✅️",
            },
        )

        model_message = observation.to_model_message()

        for expected in (
            "请确认发票和参考表数量。",
            "Invoice/Reference",
            "发票/参考表/核对",
            "PDF_TAX_INVOICE",
            "invoice-result.xlsx",
            "café 已完成 ✅️",
        ):
            self.assertIn(expected, model_message)

    def test_read_only_entrypoint_maps_sensitive_handler_result_to_fixed_error(self) -> None:
        unsafe_value = (
            "链接https%25253A%25252F%25252Finternal.example%25252Fprivate"
        )
        registry = ToolRegistry(
            (
                ToolDefinition(
                    name="inspect_excel_structure",
                    display_name="检查 Excel 结构",
                    side_effect="read_only",
                    input_model=_NoArguments,
                    output_model=ToolObservation,
                    requires_confirmation=False,
                    handler=Mock(
                        return_value={
                            "tool_name": "inspect_excel_structure",
                            "summary": "检查完成。",
                            "details": {"items": [{"note": unsafe_value}]},
                        }
                    ),
                ),
            )
        )

        with self.assertRaises(ToolResultError) as raised:
            registry.execute_read_only("inspect_excel_structure", {}, self.context)

        self.assertEqual("工具返回了无效结果。", str(raised.exception))
        self.assertNotIn(unsafe_value, str(raised.exception))
        self.assertIsNone(raised.exception.__cause__)

    def test_poisoned_prior_observation_cannot_serialize_sensitive_details(self) -> None:
        unsafe_value = "授权Be\u034farer abc.def.ghi"
        observation = ToolObservation(
            tool_name="inspect_excel_structure",
            summary="检查完成。",
            details={"status": "ok"},
        )
        object.__setattr__(observation, "details", {"note": unsafe_value})

        with self.assertRaises(ToolResultError) as raised:
            observation.to_model_message()

        self.assertEqual("工具返回了无效结果。", str(raised.exception))
        self.assertNotIn(unsafe_value, str(raised.exception))
        self.assertIsNone(raised.exception.__cause__)

    def test_observation_summary_rejects_token_split_by_u2065(self) -> None:
        with self.assertRaises(ValidationError):
            ToolObservation(
                tool_name="inspect_excel_structure",
                summary="凭据To\u2065ken：abc123",
            )

    def test_nested_observation_details_reject_api_key_split_by_u2065(self) -> None:
        with self.assertRaises(ValidationError):
            ToolObservation(
                tool_name="inspect_excel_structure",
                summary="检查完成。",
                details={"nested": {"items": ["凭据API\u2065 KEY：abc123"]}},
            )

    def test_read_only_entrypoint_rejects_secret_split_by_u2065(self) -> None:
        unsafe_value = "凭据se\u2065cret=abc123"
        registry = ToolRegistry(
            (
                ToolDefinition(
                    name="inspect_excel_structure",
                    display_name="检查 Excel 结构",
                    side_effect="read_only",
                    input_model=_NoArguments,
                    output_model=ToolObservation,
                    requires_confirmation=False,
                    handler=Mock(
                        return_value={
                            "tool_name": "inspect_excel_structure",
                            "summary": "检查完成。",
                            "details": {"note": unsafe_value},
                        }
                    ),
                ),
            )
        )

        with self.assertRaises(ToolResultError) as raised:
            registry.execute_read_only("inspect_excel_structure", {}, self.context)

        self.assertEqual("工具返回了无效结果。", str(raised.exception))
        self.assertNotIn(unsafe_value, str(raised.exception))
        self.assertIsNone(raised.exception.__cause__)

    def test_poisoned_prior_rejects_bearer_split_by_u2065(self) -> None:
        unsafe_value = "授权Bea\u2065rer abc.def.ghi"
        observation = ToolObservation(
            tool_name="inspect_excel_structure",
            summary="检查完成。",
            details={"status": "ok"},
        )
        object.__setattr__(observation, "details", {"note": unsafe_value})

        with self.assertRaises(ToolResultError) as raised:
            observation.to_model_message()

        self.assertEqual("工具返回了无效结果。", str(raised.exception))
        self.assertNotIn(unsafe_value, str(raised.exception))
        self.assertIsNone(raised.exception.__cause__)

    def test_observation_details_are_deeply_immutable_after_validation(self) -> None:
        secret_path = str(self.root / "late-secret.xlsx")
        observation = ToolObservation(
            tool_name="inspect_excel_structure",
            summary="检查完成。",
            details={"nested": {"items": [{"status": "ok"}]}},
        )

        with self.assertRaises(TypeError):
            observation.details["late_path"] = secret_path
        with self.assertRaises(TypeError):
            observation.details["nested"]["items"][0]["late_path"] = secret_path
        self.assertNotIn(secret_path, observation.to_model_message())

    def test_observation_details_reject_builtin_dict_descriptor_mutation(self) -> None:
        observation = ToolObservation(
            tool_name="inspect_excel_structure",
            summary="检查完成。",
            details={"nested": {"items": [{"status": "ok"}]}},
        )
        mapping_targets = (
            ("top-level", observation.details),
            ("nested", observation.details["nested"]),
            ("list-item", observation.details["nested"]["items"][0]),
        )

        for target_name, target in mapping_targets:
            with self.subTest(target=target_name):
                self.assertIsInstance(target, Mapping)
                before = observation.model_dump_json()
                with self.assertRaises(TypeError):
                    dict.__setitem__(target, "late_value", "mutated")
                self.assertNotIsInstance(target, dict)
                self.assertEqual(before, observation.model_dump_json())
                self.assertNotIn("mutated", observation.to_model_message())

        frozen_items = observation.details["nested"]["items"]
        with self.assertRaises(TypeError):
            list.append(frozen_items, {"status": "mutated"})
        self.assertNotIsInstance(frozen_items, list)

    def test_observation_details_reject_slot_rebinding_and_deletion_at_every_depth(
        self,
    ) -> None:
        target_names = ("top-level", "nested", "list-item")
        operations = ("assign", "delete")

        for operation in operations:
            for target_name in target_names:
                with self.subTest(operation=operation, target=target_name):
                    observation = ToolObservation(
                        tool_name="inspect_excel_structure",
                        summary="检查完成。",
                        details={"nested": {"items": [{"status": "ok"}]}},
                    )
                    target = {
                        "top-level": observation.details,
                        "nested": observation.details["nested"],
                        "list-item": observation.details["nested"]["items"][0],
                    }[target_name]
                    before = observation.model_dump_json()

                    with self.assertRaises(TypeError):
                        if operation == "assign":
                            setattr(target, "_items", (("late_value", "mutated"),))
                        else:
                            delattr(target, "_items")

                    self.assertEqual(before, observation.model_dump_json())
                    self.assertNotIn("mutated", observation.to_model_message())

    def test_observation_details_dump_as_stable_json_without_warnings(self) -> None:
        expected_details = {"nested": {"items": [{"status": "ok"}]}}
        observation = ToolObservation(
            tool_name="inspect_excel_structure",
            summary="检查完成。",
            details=expected_details,
        )

        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            python_dump = observation.model_dump(mode="python")
            json_dump = observation.model_dump(mode="json")
            json_text = observation.model_dump_json()
            model_message = observation.to_model_message()

        self.assertEqual(expected_details, python_dump["details"])
        self.assertEqual(expected_details, json_dump["details"])
        self.assertEqual(expected_details, json.loads(json_text)["details"])
        self.assertEqual(expected_details, json.loads(model_message)["details"])
        self.assertEqual([], caught)

    def test_read_only_entrypoint_revalidates_a_poisoned_model_from_clean_data(self) -> None:
        secret_path = self.root / "poisoned-secret.xlsx"
        poisoned = ToolObservation(
            tool_name="inspect_excel_structure",
            summary="检查完成。",
            details={"status": "ok"},
        )
        object.__setattr__(poisoned, "details", {"late_value": secret_path})
        registry = ToolRegistry(
            (
                ToolDefinition(
                    name="inspect_excel_structure",
                    display_name="检查 Excel 结构",
                    side_effect="read_only",
                    input_model=_NoArguments,
                    output_model=ToolObservation,
                    requires_confirmation=False,
                    handler=Mock(return_value=poisoned),
                ),
            )
        )

        with self.assertRaises(ToolResultError) as raised:
            registry.execute_read_only("inspect_excel_structure", {}, self.context)
        self.assertNotIn(str(secret_path), str(raised.exception))

    def test_read_only_entrypoint_rejects_observation_tool_identity_mismatch(self) -> None:
        mismatched = ToolObservation(
            tool_name="inspect_pdf_document_type",
            summary="检查完成。",
        )
        registry = ToolRegistry(
            (
                ToolDefinition(
                    name="inspect_excel_structure",
                    display_name="检查 Excel 结构",
                    side_effect="read_only",
                    input_model=_NoArguments,
                    output_model=ToolObservation,
                    requires_confirmation=False,
                    handler=Mock(return_value=mismatched),
                ),
            )
        )

        with self.assertRaises(ToolResultError):
            registry.execute_read_only("inspect_excel_structure", {}, self.context)

    def test_read_only_handlers_return_bounded_observations_without_private_content(self) -> None:
        classification = self.registry.execute_read_only(
            "classify_business_files",
            {"attachment_ids": [self.invoice.attachment_id, self.pdf.attachment_id]},
            self.context,
        )
        excel = self.registry.execute_read_only(
            "inspect_excel_structure",
            {"attachment_id": self.invoice.attachment_id},
            self.context,
        )
        pdf = self.registry.execute_read_only(
            "inspect_pdf_document_type",
            {"attachment_id": self.pdf.attachment_id},
            self.context,
        )
        preview = self.registry.execute_read_only(
            "preview_jessca_requirements",
            {
                "attachment_ids": [
                    self.invoice.attachment_id,
                    self.reference.attachment_id,
                    self.pdf.attachment_id,
                ]
            },
            self.context,
        )

        self.assertEqual("classify_business_files", classification.tool_name)
        self.assertTrue(preview.details["ready"])
        serialized = json.dumps(
            [
                classification.model_dump(mode="json"),
                excel.model_dump(mode="json"),
                pdf.model_dump(mode="json"),
                preview.model_dump(mode="json"),
            ],
            ensure_ascii=False,
        )
        for private_value in (
            str(self.root),
            "supplier-secret-name.xlsx",
            "reference-secret-name.xlsx",
            "private-tax-invoice.pdf",
            "private-cell-value",
            "private-pdf-body",
            "Supplier Private Sheet",
        ):
            self.assertNotIn(private_value, serialized)

    def test_context_rejects_output_directory_symlink(self) -> None:
        real_output = self.root / "real-output"
        real_output.mkdir()
        linked_output = self.root / "linked-output"
        try:
            linked_output.symlink_to(real_output, target_is_directory=True)
        except OSError as exc:
            self.skipTest(f"当前环境不能创建目录 symlink: {exc}")

        with self.assertRaises(ToolArgumentsError):
            ToolContext(
                run_id="run-output-link",
                attachments={},
                classifications={},
                inputs_dir=self.inputs_dir,
                output_dir=linked_output,
            )

    def test_context_rejects_output_directory_outside_current_run_root(self) -> None:
        with tempfile.TemporaryDirectory() as external_directory:
            with self.assertRaises(ToolArgumentsError):
                ToolContext(
                    run_id="run-external-output",
                    attachments={},
                    classifications={},
                    inputs_dir=self.inputs_dir,
                    output_dir=Path(external_directory),
                )

    def test_context_rejects_windows_junction_or_mocked_reparse_output(self) -> None:
        junction_path = self.root / "junction-output"
        with tempfile.TemporaryDirectory() as external_directory:
            junction_created = False
            if os.name == "nt":
                command = subprocess.run(
                    [
                        "cmd.exe",
                        "/d",
                        "/c",
                        "mklink",
                        "/J",
                        str(junction_path),
                        external_directory,
                    ],
                    capture_output=True,
                    check=False,
                    text=True,
                )
                junction_created = command.returncode == 0 and junction_path.exists()

            if junction_created:
                try:
                    with self.assertRaises(ToolArgumentsError):
                        ToolContext(
                            run_id="run-junction-output",
                            attachments={},
                            classifications={},
                            inputs_dir=self.inputs_dir,
                            output_dir=junction_path,
                        )
                finally:
                    junction_path.rmdir()

            original_is_junction = getattr(Path, "is_junction", lambda _path: False)

            def mocked_is_junction(candidate: Path) -> bool:
                if Path(candidate) == self.output_dir:
                    return True
                return original_is_junction(candidate)

            with patch.object(Path, "is_junction", new=mocked_is_junction, create=True):
                with self.assertRaises(ToolArgumentsError):
                    ToolContext(
                        run_id="run-mocked-junction",
                        attachments={},
                        classifications={},
                        inputs_dir=self.inputs_dir,
                        output_dir=self.output_dir,
                    )

    def test_argument_model_itself_forbids_unknown_fields(self) -> None:
        with self.assertRaises(Exception):
            InspectAttachmentArguments.model_validate(
                {"attachment_id": self.invoice.attachment_id, "absolute_path": "x"}
            )


if __name__ == "__main__":
    unittest.main()

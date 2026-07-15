from __future__ import annotations

from modules.excel_smart_dispatch.models import ModuleRule, ParameterRule, RoleRule


def _headers(*headers: str) -> tuple[tuple[str, ...], ...]:
    return tuple((header,) for header in headers)


SOPHIA_TINA_RULE = ModuleRule(
    module_id="sophia-tina",
    module_name="Sophia/Tina 报表",
    roles=(
        RoleRule(
            role_id="tms_files",
            label="TMS 文件",
            required_headers=_headers(
                "Factory",
                "Working Number",
                "Article Number",
                "Article Description",
                "Customer Request Date (CRD)",
                "PODD",
                "Gps Customer Number",
                "Country/Region",
                "Ordered Quantity",
            ),
            multiple=True,
            max_count=30,
            filename_tokens=("released", "unreleased", "tms"),
        ),
        RoleRule(
            role_id="tms_price_files",
            label="TMS Price 文件",
            required_headers=_headers(
                "Working Number (M)",
                "Article Number (A)",
                "Season (M)",
                "Marketing Forecast (M)",
                "Milestone (C)",
                "Intl. FOB (C)",
            ),
            multiple=True,
            max_count=30,
            filename_tokens=("article season", "cbd", "tms price"),
        ),
        RoleRule(
            role_id="price_files",
            label="Factory Price 文件",
            required_headers=_headers(
                "Season",
                "Working Number",
                "Article Number",
                "Factory",
                "Factory Price",
            ),
            multiple=True,
            max_count=30,
            filename_tokens=("factory price", "price"),
        ),
        RoleRule(
            role_id="pack_files",
            label="Pack 文件",
            required_headers=_headers("Working Number", "Pack"),
            required=False,
            multiple=True,
            min_count=0,
            max_count=30,
            filename_tokens=("pack",),
        ),
        RoleRule(
            role_id="allocation_files",
            label="Allocation Factory 文件",
            required_headers=_headers("Allocation", "PO"),
            required=False,
            multiple=True,
            min_count=0,
            max_count=30,
            filename_tokens=("allocation",),
        ),
        RoleRule(
            role_id="shipment_method_files",
            label="Shipment Method 文件",
            required_headers=(
                ("purchasingdocument",),
                ("shippinginstruction_desc",),
                ("po_delivery_date",),
                ("pord_order_qty", "Sum of pord_order_qty"),
            ),
            required=False,
            multiple=True,
            min_count=0,
            max_count=30,
            filename_tokens=("shipment", "shipping"),
        ),
    ),
)


JASON_RESULT_SET_RULE = ModuleRule(
    module_id="jason-result-set-excel",
    module_name="Jason Result Set Excel",
    roles=(
        RoleRule(
            role_id="result_set_file",
            label="To ERIC Result Set",
            required_headers=_headers(
                "Working Number",
                "Article Number",
                "PO Number",
                "Market PO Number",
                "Gps Customer Number",
                "Assigned Factory",
                "PODD",
                "Price Per Unit",
                "Total Adjustments",
                "Ordered Quantity",
                "Shipped Qty",
                "Shipped Status",
                "Order Type",
            ),
            filename_tokens=("result set", "to eric"),
        ),
    ),
    parameters=(
        ParameterRule("date_from", "开始日期", "date", required=True),
        ParameterRule("date_to", "结束日期", "date", required=True),
        ParameterRule(
            "order_type_filter",
            "Order Type",
            "select",
            required=True,
            default_value="bulk",
            options=(
                ("bulk", "BULK"),
                ("sample", "SAMPLE"),
                ("bulk_sample", "BULK + SAMPLE"),
            ),
        ),
    ),
)


INTERNAL_RECONCILIATION_RULE = ModuleRule(
    module_id="tms-finance-internal-reconciliation",
    module_name="Lucia 内销对账",
    roles=(
        RoleRule(
            role_id="source_files",
            label="Sample/Bulk 来源文件",
            required_headers=_headers(
                "款号",
                "颜色",
                "描述",
                "订单号",
                "客户订单号",
                "客户编号",
                "客户仓库",
                "大货交期",
                "数量",
                "TMS业务",
            ),
            multiple=True,
            max_count=30,
            filename_tokens=("sample", "bulk", "source"),
        ),
        RoleRule(
            role_id="target_file",
            label="内销对账单",
            required_headers=_headers(
                "Date1",
                "Sales invoice",
                "Purchase invoice",
                "REMARK",
                "VENDOR",
                "CUSTOMER",
                "QTY",
                "Purchase amount",
                "WORKING NO.(款号)",
                "PO ORDER NO.",
                "ARTICLE NO.(货号)",
            ),
            sheet_names=("未清账",),
            filename_tokens=("内销", "对账"),
        ),
    ),
)


WORK_SALES_RULE = ModuleRule(
    module_id="tms-finance-work-sales",
    module_name="Lucia Work Sales",
    roles=(
        RoleRule(
            role_id="bulk_sales_file",
            label="iPLEX 导出表",
            required_headers=(
                ("SALES INVOICE NUMBER", "INVOICE NUMBER"),
                ("STYLE NUMBER",),
                ("BUYER UNIT PX", "BUYER  UNIT PX"),
                ("FACTORY UNIT PX", "FACTORY  UNIT PX"),
                ("SHIP QTY", "SHIP QUANTITY"),
                ("*SALES INVOICE AMT (NET)", "SALES INVOICE AMT (NET)"),
                ("PUR INVOICE AMOUNT", "PURCHASE INVOICE AMOUNT"),
                ("HANDOVER DATE",),
            ),
            filename_tokens=("iplex", "bulk sales"),
        ),
        RoleRule(
            role_id="turnover_file",
            label="Turnover Excel",
            required_headers=(
                ("STYLE NUMBER",),
                ("UNIT PRICE(EXCLUDE VAT)", "UNIT PRICE EXCLUDE VAT"),
                ("SHIP QUANTITY", "SHIP QTY"),
                ("MERCH", "MERCHANDISER"),
                ("HANDOVER DATE", "PODD"),
                ("SALES INVOICE NUMBER", "INVOICE NUMBER"),
            ),
            sheet_names=("Turnover Details", "Sales Details", "Purchase Details"),
            filename_tokens=("turnover",),
        ),
    ),
)


JANE_OUTBOUND_RULE = ModuleRule(
    module_id="jane-outbound-compare",
    module_name="Jane Outbound Compare",
    roles=(
        RoleRule(
            role_id="outbound_file",
            label="T1 OUTBOUND",
            required_headers=_headers(
                    "Style Number",
                    "Invoice Date/Delivery Date",
                    "Outbound Quantity (in Units)",
                    "Units",
                    "PO Number",
                    "Line Number",
                    "Recording Facility ID",
                    "Other Reason",
            ),
            sheet_names=("OUTBOUND",),
            filename_tokens=("outbound",),
        ),
        RoleRule(
            role_id="tms_file",
            label="Copy of TMS",
            required_headers=_headers(
                    "Factory",
                    "PO Number",
                    "PO Line Item #",
                    "Working Number",
                    "Article Number",
                    "PODD",
                    "Ordered Quantity",
            ),
            filename_tokens=("tms", "result set"),
        ),
    ),
)


MODULE_RULES: tuple[ModuleRule, ...] = (
    SOPHIA_TINA_RULE,
    JASON_RESULT_SET_RULE,
    INTERNAL_RECONCILIATION_RULE,
    WORK_SALES_RULE,
    JANE_OUTBOUND_RULE,
)


def get_module_rule(module_id: str) -> ModuleRule | None:
    return next((rule for rule in MODULE_RULES if rule.module_id == module_id), None)

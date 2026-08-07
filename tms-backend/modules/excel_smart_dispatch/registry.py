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
                ("purchasingdocument", "Purchasing Document Market"),
                ("shippinginstruction_desc", "Shipping Instruction"),
                ("po_delivery_date", "Customer Requested Date"),
                ("pord_order_qty", "Sum of pord_order_qty", "T1 Supplier ID"),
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


JANE_RULE = ModuleRule(
    module_id="jane",
    module_name="Jane 成品表",
    roles=(
        RoleRule(
            role_id="tms_file",
            label="TMS Result Set",
            required_headers=_headers(
                "Working Number",
                "PO Number",
                "Market PO Number",
                "PO Line Item #",
                "Company Code",
                "Article Number",
                "Customer Request Date (CRD)",
                "PODD",
                "Plant Code",
                "Customer Size Run",
                "Technical Notation",
                "Shipment Mode",
                "Technical Size",
                "Ordered Quantity",
                "Gps Customer Number",
            ),
            sheet_names=("Result Set",),
            filename_tokens=("result set", "tms"),
        ),
        RoleRule(
            role_id="country_file",
            label="country.xlsx",
            required_headers=(
                ("CST NO", "CSTNO", "Gps Customer Number"),
                ("DESTINATION", "Destination"),
                ("REGION", "Region"),
            ),
            filename_tokens=("country",),
        ),
    ),
)


JESSCA_RULE = ModuleRule(
    module_id="jessca",
    module_name="Jessca 发票核对",
    roles=(
        RoleRule(
            role_id="invoices",
            label="FTY Invoice",
            required_headers=(
                ("PO NO.", "PO NO", "PO#"),
                ("STOCK NO.", "STOCK NO"),
                ("DESCRIPTIONS", "DESCRIPTION"),
                ("QTY(PC)", "QTY", "QUANTITY"),
                ("UNIT PRICE(PC)", "UNIT PRICE", "PRICE"),
                ("FOB", "FOB DALIAN"),
            ),
            multiple=True,
            max_count=30,
            filename_tokens=("invoice", "inv", "fty"),
        ),
        RoleRule(
            role_id="reference_file",
            label="参考表",
            required_headers=(
                ("Style No.", "Style No", "Style Number", "Style", "款式号"),
                ("Article No.", "Article No", "Article Number", "Article", "款号"),
                ("Price", "Unit Price", "Reference Price", "参考价", "价格"),
            ),
            filename_tokens=("reference", "ref", "参考"),
        ),
    ),
)


JANE_BOM_SUMMARY_RULE = ModuleRule(
    module_id="jane-bom-summary",
    module_name="Jane BOM 汇总",
    roles=(
        RoleRule(
            role_id="bom_files",
            label="BOM",
            required_headers=_headers(
                "Part Group #",
                "Material Reference #",
                "Material Name",
                "Group Code Supplier",
                "Supplier Name",
                "Material Description",
                "Color",
            ),
            multiple=True,
            max_count=30,
            filename_tokens=("bom",),
        ),
        RoleRule(
            role_id="pack_file",
            label="Pack",
            required_headers=_headers(
                "Pack",
                "Season",
                "Working Number",
            ),
            filename_tokens=("pack",),
        ),
    ),
)


JANE_BOM_COMPARE_RULE = ModuleRule(
    module_id="jane-bom-compare",
    module_name="Jane BOM Compare",
    roles=(
        RoleRule(
            role_id="production_file",
            label="T1 PRODUCTION",
            required_headers=_headers(
                "Style ID",
                "Production Lot ID",
                "Production Quantity (in Units)",
                "Units",
                "Production Date",
                "Recording Facility ID",
                "Input Material UID/ID",
                "Input Lot Quantity Used (In Units)",
                "Seller Facility ID",
            ),
            sheet_names=("PRODUCTION",),
            filename_tokens=("production",),
        ),
        RoleRule(
            role_id="bom_summary_file",
            label="BOM Summary",
            required_headers=_headers(
                "Factory",
                "Articles",
                "Material Reference #",
                "Group Code Supplier",
                "Color",
            ),
            filename_tokens=("bom summary", "summary"),
        ),
    ),
)


MODULE_RULES: tuple[ModuleRule, ...] = (
    SOPHIA_TINA_RULE,
    JASON_RESULT_SET_RULE,
    INTERNAL_RECONCILIATION_RULE,
    WORK_SALES_RULE,
    JANE_OUTBOUND_RULE,
    JANE_RULE,
    JESSCA_RULE,
    JANE_BOM_SUMMARY_RULE,
    JANE_BOM_COMPARE_RULE,
)


def get_module_rule(module_id: str) -> ModuleRule | None:
    return next((rule for rule in MODULE_RULES if rule.module_id == module_id), None)

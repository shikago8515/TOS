package com.luenthai.tos.identity.insight.model;

import java.util.Map;
import java.util.regex.Pattern;

/**
 * 首页目录模块 ID 与历史处理记录 ID 的统一映射。
 */
public final class HomeModuleIdAliases {

    private static final Pattern SQL_COLUMN = Pattern.compile("[A-Za-z][A-Za-z0-9_.]*");
    private static final Map<String, String> CANONICAL_BY_ALIAS = Map.ofEntries(
            Map.entry("excel-jessca", "jessca"),
            Map.entry("pdf-draft-packing-compare", "draft-packing-compare"),
            Map.entry("excel-jane", "jane"),
            Map.entry("excel-jane-finished-goods-merge", "jane-finished-goods-merge"),
            Map.entry("excel-jane-bom-compare", "jane-bom-compare"),
            Map.entry("excel-jane-bom-summary", "jane-bom-summary"),
            Map.entry("excel-jane-outbound-compare", "jane-outbound-compare"),
            Map.entry("excel-sophia-tina", "sophia-tina"),
            Map.entry(
                    "excel-tms-finance-internal-reconciliation",
                    "tms-finance-internal-reconciliation"
            ),
            Map.entry("excel-tms-finance-work-sales", "tms-finance-work-sales")
    );

    private HomeModuleIdAliases() {
    }

    /**
     * 将历史处理记录 ID 归一为首页目录 ID。
     *
     * @param moduleId 路由目录或历史记录模块 ID
     * @return 首页目录使用的模块 ID
     */
    public static String canonicalize(String moduleId) {
        if (moduleId == null) {
            return null;
        }
        return CANONICAL_BY_ALIAS.getOrDefault(moduleId, moduleId);
    }

    /**
     * 为固定列名生成与 {@link #canonicalize(String)} 一致的 SQL CASE 表达式。
     *
     * @param columnName 受控的 SQL 列名
     * @return SQL CASE 表达式
     */
    public static String sqlExpression(String columnName) {
        if (columnName == null || !SQL_COLUMN.matcher(columnName).matches()) {
            throw new IllegalArgumentException("首页模块 ID 列名无效");
        }
        StringBuilder expression = new StringBuilder("CASE ");
        CANONICAL_BY_ALIAS.entrySet().stream()
                .sorted(Map.Entry.comparingByKey())
                .forEach(entry -> expression
                        .append("WHEN ").append(columnName).append(" = '")
                        .append(entry.getKey()).append("' THEN '")
                        .append(entry.getValue()).append("' "));
        return expression.append("ELSE ").append(columnName).append(" END").toString();
    }
}

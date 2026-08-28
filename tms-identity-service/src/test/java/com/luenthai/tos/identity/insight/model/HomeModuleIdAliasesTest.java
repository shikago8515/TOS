package com.luenthai.tos.identity.insight.model;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Map;
import org.junit.jupiter.api.Test;

class HomeModuleIdAliasesTest {

    @Test
    void canonicalizesEverySupportedProcessHistoryAlias() {
        Map<String, String> aliases = Map.ofEntries(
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

        aliases.forEach((alias, canonical) ->
                assertEquals(canonical, HomeModuleIdAliases.canonicalize(alias)));
        assertEquals("jason-result-set-excel", HomeModuleIdAliases.canonicalize("jason-result-set-excel"));
        assertNull(HomeModuleIdAliases.canonicalize(null));
    }

    @Test
    void sqlExpressionUsesTheSameAliasesAndRejectsUntrustedColumnNames() {
        String expression = HomeModuleIdAliases.sqlExpression("ar.module_id");

        assertTrue(expression.contains("WHEN ar.module_id = 'excel-jessca' THEN 'jessca'"));
        assertTrue(expression.contains(
                "WHEN ar.module_id = 'excel-jane-finished-goods-merge' "
                        + "THEN 'jane-finished-goods-merge'"
        ));
        assertTrue(expression.endsWith("ELSE ar.module_id END"));
        assertThrows(
                IllegalArgumentException.class,
                () -> HomeModuleIdAliases.sqlExpression("ar.module_id; DROP TABLE tos_modules")
        );
    }
}

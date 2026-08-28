package com.luenthai.tos.identity.insight.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.insight.config.InsightDataSourceProperties;
import com.luenthai.tos.identity.insight.config.InsightReadTransactionExecutor;
import com.luenthai.tos.identity.insight.dto.HomeDashboardRequest;
import com.luenthai.tos.identity.insight.dto.HomeDashboardResponse;
import com.luenthai.tos.identity.insight.mapper.HomeInsightMapper;
import com.luenthai.tos.identity.insight.model.InsightRecords;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.List;
import java.util.function.Supplier;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.http.HttpStatus;

/**
 * 首页洞察服务的数据范围、聚合组装与稳定失败语义测试。
 */
class HomeInsightQueryServiceTest {

    private static final Instant NOW = Instant.parse("2026-08-12T03:00:00Z");
    private static final String TENANT_ID = "22222222-2222-2222-2222-222222222222";

    private HomeInsightMapper mapper;
    private InsightReadTransactionExecutor transactions;
    private HomeInsightQueryService service;

    @BeforeEach
    void setUp() {
        mapper = mock(HomeInsightMapper.class);
        transactions = mock(InsightReadTransactionExecutor.class);
        when(transactions.execute(any())).thenAnswer(invocation -> {
            Supplier<?> supplier = invocation.getArgument(0);
            return supplier.get();
        });
        service = new HomeInsightQueryService(
                mapper,
                properties(true),
                transactions,
                Clock.fixed(NOW, ZoneOffset.UTC)
        );
    }

    @Test
    void assemblesDashboardInsideTenantScopedReadTransaction() {
        when(mapper.selectCatalogPeople()).thenReturn(List.of(
                new InsightRecords.CatalogPerson("jessica", "Jessica", "Jessica", 1, "/jessica"),
                new InsightRecords.CatalogPerson("general-tools", "通用工具", "General tools", 1, "/tools")
        ));
        when(mapper.selectCatalogModules()).thenReturn(List.of(
                new InsightRecords.CatalogModule(
                        "invoice-check", "jessica", "Invoice 核对", "Invoice check", "/jessica/invoice"
                ),
                new InsightRecords.CatalogModule(
                        "download-center", "general-tools", "下载中心", "Download center", "/download-center"
                )
        ));
        when(mapper.selectSummary(any())).thenReturn(new InsightRecords.Summary(4, 3, 1, 0, 0, 1, 1));
        when(mapper.selectModuleAggregates(any())).thenReturn(List.of(new InsightRecords.ModuleAggregate(
                "invoice-check", "Invoice 核对", "Invoice check", "jessica", "Jessica", "Jessica",
                "/jessica/invoice", 4, 3, 1, 0, 0, 1200L, NOW.minusSeconds(60)
        )));
        when(mapper.selectPersonAggregates(any())).thenReturn(List.of(new InsightRecords.PersonAggregate(
                "jessica", 4, 3, 1, 0, 0, 2, 1200L
        )));
        when(mapper.selectDailyAggregates(any())).thenReturn(List.of(new InsightRecords.DailyAggregate(
                LocalDate.of(2026, 8, 11), 4, 3, 1, 1
        )));
        when(mapper.selectExportActivities(any(), any(Integer.class))).thenReturn(List.of(
                new InsightRecords.ExportActivity(
                        "activity-1", "invoice-check", "Invoice 核对", "Invoice check", "jessica",
                        "Jessica", "Jessica", "/jessica/invoice", "automation", "success",
                        NOW.minusSeconds(60), 1200L
                )
        ));

        HomeDashboardResponse response = service.query(
                principal(TENANT_ID),
                new HomeDashboardRequest(7, " jessica ", "invoice-check")
        );

        ArgumentCaptor<InsightRecords.QueryScope> scopeCaptor =
                ArgumentCaptor.forClass(InsightRecords.QueryScope.class);
        verify(mapper).selectSummary(scopeCaptor.capture());
        InsightRecords.QueryScope scope = scopeCaptor.getValue();
        assertEquals(TENANT_ID, scope.tenantId());
        assertTrue(scope.tenantIsolationEnabled());
        assertFalse(scope.includeLegacyUnscoped());
        assertEquals(NOW.minus(Duration.ofDays(7)), scope.rangeStart());
        assertEquals(NOW, scope.rangeEnd());
        assertEquals("jessica", scope.personId());
        assertEquals("invoice-check", scope.moduleId());

        assertEquals(4, response.summary().total());
        assertEquals(0.75D, response.summary().successRate());
        assertEquals("attention", response.modules().getFirst().health());
        assertEquals(1, response.people().size());
        assertEquals(1, response.moduleOptions().size());
        assertEquals(1, response.coverage().configured());
        assertEquals("failure-invoice-check", response.recommendations().getFirst().key());
        assertEquals(1, response.exportActivities().size());
        assertTrue(response.exportTruncated());
    }

    @Test
    void canonicalizesLegacyModuleFilterAndLimitsUnscopedCompatibilityToPlatformAdmins() {
        when(mapper.selectCatalogPeople()).thenReturn(List.of(
                new InsightRecords.CatalogPerson("jessica", "Jessica", "Jessica", 1, "/jessca")
        ));
        when(mapper.selectCatalogModules()).thenReturn(List.of(
                new InsightRecords.CatalogModule(
                        "jessca", "jessica", "Invoice 核对", "Invoice compare", "/jessca"
                )
        ));
        when(mapper.selectSummary(any())).thenReturn(new InsightRecords.Summary(2, 1, 1, 0, 0, 1, 1));
        when(mapper.selectModuleAggregates(any())).thenReturn(List.of(new InsightRecords.ModuleAggregate(
                "jessca", "Invoice 核对", "Invoice compare", "jessica", "Jessica", "Jessica",
                "/jessca", 2, 1, 1, 0, 0, 1000L, NOW.minusSeconds(30)
        )));
        when(mapper.selectPersonAggregates(any())).thenReturn(List.of(new InsightRecords.PersonAggregate(
                "jessica", 2, 1, 1, 0, 0, 1, 1000L
        )));
        when(mapper.selectDailyAggregates(any())).thenReturn(List.of());
        when(mapper.selectExportActivities(any(), any(Integer.class))).thenReturn(List.of(
                new InsightRecords.ExportActivity(
                        "activity-1", "jessca", "Invoice 核对", "Invoice compare", "jessica",
                        "Jessica", "Jessica", "/jessca", "local", "success",
                        NOW.minusSeconds(30), 1000L
                )
        ));

        HomeDashboardResponse response = service.query(
                principal(TENANT_ID, List.of("tos.portal.use", "iam.user.manage")),
                new HomeDashboardRequest(30, null, "excel-jessca")
        );

        ArgumentCaptor<InsightRecords.QueryScope> scopeCaptor =
                ArgumentCaptor.forClass(InsightRecords.QueryScope.class);
        verify(mapper).selectSummary(scopeCaptor.capture());
        InsightRecords.QueryScope scope = scopeCaptor.getValue();
        assertEquals("jessca", scope.moduleId());
        assertTrue(scope.includeLegacyUnscoped());
        assertEquals("jessca", response.moduleOptions().getFirst().id());
        assertEquals(1, response.coverage().configured());
        assertEquals(1, response.coverage().active());
        assertEquals("jessca", response.modules().getFirst().moduleId());
        assertEquals("jessca", response.exportActivities().getFirst().moduleId());
    }

    @Test
    void rejectsMissingTenantBeforeOpeningInsightTransaction() {
        BusinessException exception = assertThrows(
                BusinessException.class,
                () -> service.query(principal(""), new HomeDashboardRequest(30, null, null))
        );

        assertEquals(HttpStatus.FORBIDDEN, exception.getStatus());
        assertEquals(ErrorCode.ACCESS_DENIED, exception.getErrorCode());
        verifyNoInteractions(transactions, mapper);
    }

    @Test
    void rejectsUnsupportedRangeAndUnsafeFilterBeforeDatabaseAccess() {
        BusinessException rangeException = assertThrows(
                BusinessException.class,
                () -> service.query(principal(TENANT_ID), new HomeDashboardRequest(8, null, null))
        );
        BusinessException filterException = assertThrows(
                BusinessException.class,
                () -> service.query(
                        principal(TENANT_ID),
                        new HomeDashboardRequest(7, "jessica' OR 1=1", null)
                )
        );

        assertEquals(ErrorCode.VALIDATION_FAILED, rangeException.getErrorCode());
        assertEquals(ErrorCode.VALIDATION_FAILED, filterException.getErrorCode());
        verifyNoInteractions(transactions, mapper);
    }

    @Test
    void mapsUnexpectedDatabaseFailureToStableUnavailableError() {
        doThrow(new IllegalStateException("database-secret-detail"))
                .when(transactions).execute(any());

        BusinessException exception = assertThrows(
                BusinessException.class,
                () -> service.query(principal(TENANT_ID), new HomeDashboardRequest(30, null, null))
        );

        assertEquals(HttpStatus.SERVICE_UNAVAILABLE, exception.getStatus());
        assertEquals(ErrorCode.INSIGHT_UNAVAILABLE, exception.getErrorCode());
        assertFalse(exception.getMessage().contains("database-secret-detail"));
    }

    private InsightDataSourceProperties properties(boolean tenantIsolationEnabled) {
        return new InsightDataSourceProperties(
                "jdbc:mysql://127.0.0.1:3307/tos", "reader", "", 4, 0,
                Duration.ofSeconds(5), Duration.ofSeconds(3), tenantIsolationEnabled
        );
    }

    private IdentityPrincipal principal(String tenantId) {
        return principal(tenantId, List.of("tos.portal.use"));
    }

    private IdentityPrincipal principal(String tenantId, List<String> permissions) {
        return new IdentityPrincipal(
                "11111111-1111-1111-1111-111111111111", "jessica", tenantId, "HEADQUARTERS",
                List.of("TOS_BUSINESS"), permissions, false
        );
    }
}

package com.luenthai.tos.identity.insight.controller;

import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.luenthai.tos.identity.common.error.GlobalExceptionHandler;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.insight.dto.HomeDashboardRequest;
import com.luenthai.tos.identity.insight.dto.HomeDashboardResponse;
import com.luenthai.tos.identity.insight.service.HomeInsightQueryService;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * 首页洞察 HTTP 契约与服务端身份注入测试。
 */
class HomeInsightControllerTest {

    private HomeInsightQueryService service;
    private IdentityPrincipal principal;
    private UsernamePasswordAuthenticationToken authentication;
    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        service = mock(HomeInsightQueryService.class);
        principal = new IdentityPrincipal(
                "11111111-1111-1111-1111-111111111111", "jessica",
                "22222222-2222-2222-2222-222222222222", "HEADQUARTERS",
                List.of("TOS_BUSINESS"), List.of("tos.portal.use"), false
        );
        authentication = UsernamePasswordAuthenticationToken.authenticated(principal, null, List.of());
        mockMvc = MockMvcBuilders.standaloneSetup(new HomeInsightController(service))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void returnsSingleDashboardContractAndIgnoresInjectedTenantParameter() throws Exception {
        HomeDashboardRequest request = new HomeDashboardRequest(7, "jessica", "invoice-check");
        when(service.query(principal, request)).thenReturn(emptyResponse());

        mockMvc.perform(get("/api/v1/insights/home")
                        .param("rangeDays", "7")
                        .param("personId", "jessica")
                        .param("moduleId", "invoice-check")
                        .param("tenantId", "victim-tenant")
                        .principal(authentication))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.generatedAt").value("2026-08-12T03:00:00Z"))
                .andExpect(jsonPath("$.summary.total").value(0))
                .andExpect(jsonPath("$.trendBuckets").isArray())
                .andExpect(jsonPath("$.modules").isArray())
                .andExpect(jsonPath("$.people").isArray())
                .andExpect(jsonPath("$.exportTruncated").value(false));

        verify(service).query(principal, request);
    }

    private HomeDashboardResponse emptyResponse() {
        Instant now = Instant.parse("2026-08-12T03:00:00Z");
        return new HomeDashboardResponse(
                now,
                now.minusSeconds(7 * 24 * 60 * 60L),
                now,
                new HomeDashboardResponse.Summary(0, 0, 0, 0, 0, null, 0, 0),
                List.of(),
                List.of(),
                List.of(),
                List.of(),
                new HomeDashboardResponse.Coverage(0, 0, 0, 0, 0),
                List.of(),
                List.of(),
                false
        );
    }
}

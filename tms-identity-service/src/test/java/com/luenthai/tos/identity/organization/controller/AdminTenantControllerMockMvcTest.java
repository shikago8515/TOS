package com.luenthai.tos.identity.organization.controller;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.common.web.AuditContextFactory;
import com.luenthai.tos.identity.organization.service.OrganizationService;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * 组织删除 HTTP 契约与认证主体传递测试。
 */
class AdminTenantControllerMockMvcTest {

    private OrganizationService organizationService;
    private IdentityPrincipal principal;
    private UsernamePasswordAuthenticationToken authentication;
    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        organizationService = mock(OrganizationService.class);
        principal = new IdentityPrincipal(
                "admin", "admin", "hq-1", "HEADQUARTERS",
                List.of("PLATFORM_ADMIN"), List.of("iam.user.manage"), false
        );
        authentication = UsernamePasswordAuthenticationToken.authenticated(principal, null, List.of());
        mockMvc = MockMvcBuilders.standaloneSetup(
                new AdminTenantController(organizationService, new AuditContextFactory())
        ).build();
    }

    @Test
    void deletePassesVersionAndAuthenticatedPrincipal() throws Exception {
        mockMvc.perform(delete("/api/v1/admin/tenants/tenant-1?version=4").principal(authentication))
                .andExpect(status().isNoContent());

        verify(organizationService).deleteTenant(
                org.mockito.ArgumentMatchers.eq("tenant-1"),
                org.mockito.ArgumentMatchers.eq(4L),
                org.mockito.ArgumentMatchers.eq(principal),
                any()
        );
    }
}

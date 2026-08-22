package com.luenthai.tos.identity.profile.controller;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.luenthai.tos.identity.common.error.GlobalExceptionHandler;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.common.security.SecurityConstants;
import com.luenthai.tos.identity.common.web.AuditContextFactory;
import com.luenthai.tos.identity.profile.dto.ProfileOverviewResponse;
import com.luenthai.tos.identity.profile.dto.ProfileUpdateRequest;
import com.luenthai.tos.identity.profile.service.ProfileCommandService;
import com.luenthai.tos.identity.profile.service.ProfileAvatarService;
import com.luenthai.tos.identity.profile.service.ProfileQueryService;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * 个人主页 JSON 契约和服务端主体注入 MockMvc 测试。
 */
class ProfileControllerMockMvcTest {

    private ProfileQueryService queryService;
    private ProfileCommandService commandService;
    private ProfileAvatarService avatarService;
    private IdentityPrincipal principal;
    private UsernamePasswordAuthenticationToken authentication;
    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        queryService = mock(ProfileQueryService.class);
        commandService = mock(ProfileCommandService.class);
        avatarService = mock(ProfileAvatarService.class);
        principal = new IdentityPrincipal(
                "user-1", "factory.user", "tenant-1", "FACTORY",
                List.of("TOS_BUSINESS"), List.of("tos.portal.use"), false
        );
        authentication = UsernamePasswordAuthenticationToken.authenticated(principal, null, List.of());
        ProfileController controller = new ProfileController(
                queryService, commandService, avatarService, new AuditContextFactory()
        );
        mockMvc = MockMvcBuilders.standaloneSetup(controller)
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void updateUsesAuthenticatedPrincipalAndIgnoresInjectedUserId() throws Exception {
        ProfileOverviewResponse response = overview();
        when(commandService.updateProfile(eq(principal), any(ProfileUpdateRequest.class), any())).thenReturn(response);

        mockMvc.perform(patch("/api/v1/profile")
                        .principal(authentication)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"displayName":"Updated Name","version":4,"userId":"victim-user"}
                                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value("user-1"))
                .andExpect(jsonPath("$.email").value("factory.user@example.test"));

        verify(commandService).updateProfile(eq(principal), any(ProfileUpdateRequest.class), any());
    }

    @Test
    void invalidDisplayNameReturnsStableValidationProblem() throws Exception {
        mockMvc.perform(patch("/api/v1/profile")
                        .principal(authentication)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"displayName\":\"\",\"version\":4}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.errorCode").value("VALIDATION_FAILED"))
                .andExpect(jsonPath("$.fieldErrors.displayName").isNotEmpty());
    }

    @Test
    void sessionsRequireServerInjectedCurrentSessionId() throws Exception {
        mockMvc.perform(get("/api/v1/profile/sessions").principal(authentication))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.errorCode").value("AUTHENTICATION_REQUIRED"));

        mockMvc.perform(get("/api/v1/profile/sessions")
                        .principal(authentication)
                        .requestAttr(SecurityConstants.CURRENT_SESSION_ID, "session-1"))
                .andExpect(status().isOk());
        verify(queryService).sessions(principal, "session-1");
    }

    @Test
    void malformedActivityLimitReturnsStableValidationProblem() throws Exception {
        mockMvc.perform(get("/api/v1/profile/activities?limit=not-a-number").principal(authentication))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.errorCode").value("VALIDATION_FAILED"))
                .andExpect(jsonPath("$.detail").value("请求参数格式无效"));
    }

    @Test
    void avatarUploadUsesAuthenticatedPrincipalAndRawImageBody() throws Exception {
        byte[] pngHeader = new byte[] {(byte) 0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A};

        mockMvc.perform(put("/api/v1/profile/avatar")
                        .principal(authentication)
                        .contentType(MediaType.IMAGE_PNG)
                        .content(pngHeader))
                .andExpect(status().isNoContent());

        verify(avatarService).replace(
                eq(principal), any(), eq(MediaType.IMAGE_PNG_VALUE), anyLong(), any()
        );
    }

    @Test
    void missingAvatarReturnsNormalNoContentResponse() throws Exception {
        when(avatarService.loadIfPresent(principal)).thenReturn(null);

        mockMvc.perform(get("/api/v1/profile/avatar").principal(authentication))
                .andExpect(status().isNoContent());

        verify(avatarService).loadIfPresent(principal);
    }

    private ProfileOverviewResponse overview() {
        return new ProfileOverviewResponse(
                "user-1", "factory.user", "factory.user@example.test", "Updated Name",
                "tenant-1", "Factory A", "FACTORY", List.of("TOS_BUSINESS"),
                List.of("tos.portal.use"), false, "ACTIVE", true,
                Instant.parse("2026-08-10T01:00:00Z"), Instant.parse("2026-01-01T00:00:00Z"), 5L, 1
        );
    }
}

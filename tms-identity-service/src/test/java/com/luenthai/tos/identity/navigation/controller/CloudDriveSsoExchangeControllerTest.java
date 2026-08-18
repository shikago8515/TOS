package com.luenthai.tos.identity.navigation.controller;

import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.luenthai.tos.identity.common.error.GlobalExceptionHandler;
import com.luenthai.tos.identity.navigation.dto.CloudDriveSsoClaims;
import com.luenthai.tos.identity.navigation.service.CloudDriveSsoService;
import com.luenthai.tos.identity.profile.service.ProfileAvatarContent;
import java.time.Instant;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * 共享云盘内部票据兑换接口的请求头与参数契约测试。
 */
class CloudDriveSsoExchangeControllerTest {

    private CloudDriveSsoService service;
    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        service = org.mockito.Mockito.mock(CloudDriveSsoService.class);
        mockMvc = MockMvcBuilders.standaloneSetup(new CloudDriveSsoExchangeController(service))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void exchangesTicketUsingDedicatedServiceHeader() throws Exception {
        String secret = "service-secret-that-is-at-least-32-characters";
        String ticket = "a".repeat(43);
        when(service.exchange(secret, ticket)).thenReturn(
                new CloudDriveSsoClaims("user-1", "user@example.test", "User")
        );

        mockMvc.perform(post("/api/v1/internal/cloud-drive/sso/exchange")
                        .header("X-TOS-Cloud-Sso-Secret", secret)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"code\":\"" + ticket + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.subject").value("user-1"))
                .andExpect(jsonPath("$.email").value("user@example.test"));
        verify(service).exchange(secret, ticket);
    }

    @Test
    void rejectsBlankTicketBeforeCallingService() throws Exception {
        mockMvc.perform(post("/api/v1/internal/cloud-drive/sso/exchange")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"code\":\"\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.errorCode").value("VALIDATION_FAILED"));
    }

    @Test
    void returnsPrivateAvatarOnlyThroughDedicatedServiceHeader() throws Exception {
        String secret = "service-secret-that-is-at-least-32-characters";
        byte[] avatar = new byte[] {1, 2, 3};
        when(service.loadAvatar(secret, "user-1")).thenReturn(
                new ProfileAvatarContent(avatar, "image/png", "etag-1", Instant.parse("2026-08-11T00:00:00Z"))
        );

        mockMvc.perform(get("/api/v1/internal/cloud-drive/sso/avatar/user-1")
                        .header("X-TOS-Cloud-Sso-Secret", secret))
                .andExpect(status().isOk())
                .andExpect(content().contentType("image/png"))
                .andExpect(content().bytes(avatar))
                .andExpect(header().string("Cache-Control", "no-store"));
        verify(service).loadAvatar(secret, "user-1");
    }
}

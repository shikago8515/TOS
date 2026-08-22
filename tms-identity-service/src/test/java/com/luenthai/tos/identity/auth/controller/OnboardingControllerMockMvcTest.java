package com.luenthai.tos.identity.auth.controller;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.luenthai.tos.identity.auth.service.OnboardingService;
import com.luenthai.tos.identity.common.error.GlobalExceptionHandler;
import com.luenthai.tos.identity.common.web.AuditContextFactory;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * Onboarding JSON 参数与 RFC 9457 错误契约 MockMvc 测试。
 */
class OnboardingControllerMockMvcTest {

    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        OnboardingController controller = new OnboardingController(
                org.mockito.Mockito.mock(OnboardingService.class), new AuditContextFactory()
        );
        mockMvc = MockMvcBuilders.standaloneSetup(controller)
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void invalidEmailReturnsProblemDetails() throws Exception {
        mockMvc.perform(post("/api/v1/auth/registration/code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"not-an-email\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.errorCode").value("VALIDATION_FAILED"))
                .andExpect(jsonPath("$.detail").value("请求参数校验失败"))
                .andExpect(jsonPath("$.fieldErrors.email").value("邮箱格式无效"))
                .andExpect(jsonPath("$.traceId").isNotEmpty());
    }

    @Test
    void registerAndPasswordResetRejectEmailBeyond254Characters() throws Exception {
        String email = "a".repeat(242) + "@example.test";
        String registerBody = """
                {"email":"%s","code":"123456","username":"valid.user",
                 "displayName":"Valid User","password":"StrongPassw0rd!"}
                """.formatted(email);
        mockMvc.perform(post("/api/v1/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(registerBody))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.fieldErrors.email").isNotEmpty());

        String resetBody = """
                {"email":"%s","code":"123456","newPassword":"StrongPassw0rd!"}
                """.formatted(email);
        mockMvc.perform(post("/api/v1/auth/password-reset/confirm")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(resetBody))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.fieldErrors.email").isNotEmpty());
    }
}

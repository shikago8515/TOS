package com.luenthai.tos.identity.auth.controller;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.luenthai.tos.identity.auth.service.AuthCapabilityService;
import com.luenthai.tos.identity.auth.service.AuthService;
import com.luenthai.tos.identity.common.error.GlobalExceptionHandler;
import com.luenthai.tos.identity.common.security.SessionCookieWriter;
import com.luenthai.tos.identity.common.web.AuditContextFactory;
import com.luenthai.tos.identity.user.service.UserQueryService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * 当前账号改密请求参数的 HTTP 契约测试。
 */
class AuthControllerMockMvcTest {

    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        AuthController controller = new AuthController(
                org.mockito.Mockito.mock(AuthService.class),
                org.mockito.Mockito.mock(AuthCapabilityService.class),
                org.mockito.Mockito.mock(UserQueryService.class),
                org.mockito.Mockito.mock(SessionCookieWriter.class),
                new AuditContextFactory()
        );
        mockMvc = MockMvcBuilders.standaloneSetup(controller)
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void malformedPasswordChangeCodeReturnsProblemDetails() throws Exception {
        mockMvc.perform(post("/api/v1/auth/change-password")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"currentPassword":"CurrentPassw0rd!","newPassword":"ReplacementPassw0rd!",
                                 "verificationCode":"not-a-code","rememberMe":false}
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.errorCode").value("VALIDATION_FAILED"))
                .andExpect(jsonPath("$.fieldErrors.verificationCode").value("邮箱验证码格式无效"));
    }

    @Test
    void malformedEmailLoginReturnsProblemDetails() throws Exception {
        mockMvc.perform(post("/api/v1/auth/email-login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"email":"not-an-email","code":"not-a-code","rememberMe":false}
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.errorCode").value("VALIDATION_FAILED"))
                .andExpect(jsonPath("$.fieldErrors.email").value("邮箱格式无效"))
                .andExpect(jsonPath("$.fieldErrors.code").value("邮箱验证码格式无效"));
    }

    @Test
    void malformedEmailLoginCodeRequestReturnsProblemDetails() throws Exception {
        mockMvc.perform(post("/api/v1/auth/email-login/code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"not-an-email\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.errorCode").value("VALIDATION_FAILED"))
                .andExpect(jsonPath("$.fieldErrors.email").value("邮箱格式无效"));
    }
}

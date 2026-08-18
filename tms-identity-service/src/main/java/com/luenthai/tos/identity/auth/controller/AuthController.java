package com.luenthai.tos.identity.auth.controller;

import com.luenthai.tos.identity.auth.dto.ChangePasswordRequest;
import com.luenthai.tos.identity.auth.dto.AuthCapabilitiesResponse;
import com.luenthai.tos.identity.auth.dto.CodeAcceptedResponse;
import com.luenthai.tos.identity.auth.dto.CsrfResponse;
import com.luenthai.tos.identity.auth.dto.EmailCodeLoginRequest;
import com.luenthai.tos.identity.auth.dto.EmailCodeRequest;
import com.luenthai.tos.identity.auth.dto.LoginRequest;
import com.luenthai.tos.identity.auth.dto.LoginResponse;
import com.luenthai.tos.identity.auth.service.AuthService;
import com.luenthai.tos.identity.auth.service.AuthCapabilityService;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.common.security.SecurityConstants;
import com.luenthai.tos.identity.common.security.SessionCookieWriter;
import com.luenthai.tos.identity.common.web.AuditContextFactory;
import com.luenthai.tos.identity.user.dto.UserResponse;
import com.luenthai.tos.identity.user.service.UserQueryService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.Authentication;
import org.springframework.security.web.csrf.CsrfToken;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/**
 * 密码与邮箱验证码登录、当前身份、注销、改密和 CSRF 初始化接口。
 */
@RestController
@RequestMapping("/api/v1/auth")
public class AuthController {

    private final AuthService authService;
    private final AuthCapabilityService capabilityService;
    private final UserQueryService userQueryService;
    private final SessionCookieWriter cookieWriter;
    private final AuditContextFactory auditContextFactory;

    public AuthController(
            AuthService authService,
            AuthCapabilityService capabilityService,
            UserQueryService userQueryService,
            SessionCookieWriter cookieWriter,
            AuditContextFactory auditContextFactory
    ) {
        this.authService = authService;
        this.capabilityService = capabilityService;
        this.userQueryService = userQueryService;
        this.cookieWriter = cookieWriter;
        this.auditContextFactory = auditContextFactory;
    }

    /**
     * 返回登录页可公开使用的注册与找回密码能力开关。
     */
    @GetMapping("/capabilities")
    public AuthCapabilitiesResponse capabilities() {
        return capabilityService.capabilities();
    }

    /**
     * 强制初始化并返回浏览器写请求所需 CSRF 令牌。
     */
    @GetMapping("/csrf")
    public CsrfResponse csrf(CsrfToken token) {
        return new CsrfResponse(token.getHeaderName(), token.getParameterName(), token.getToken());
    }

    /**
     * 登录并同时提供安全 Cookie 与仅供 Electron 内存保存的 Bearer 令牌。
     */
    @PostMapping("/login")
    public LoginResponse login(
            @Valid @RequestBody LoginRequest request,
            HttpServletRequest servletRequest,
            HttpServletResponse servletResponse
    ) {
        String clientType = clientType(servletRequest);
        LoginResponse response = authService.login(
                request.username(), request.password(), request.rememberMe(), clientType,
                auditContextFactory.from(servletRequest)
        );
        cookieWriter.write(servletResponse,
                new com.luenthai.tos.identity.auth.model.IssuedSession(response.accessToken(), response.expiresAt()),
                request.rememberMe());
        return publicResponse(response, clientType);
    }

    /**
     * 发送邮箱登录验证码；账号不存在或不可登录时仍返回统一 202。
     */
    @PostMapping("/email-login/code")
    @ResponseStatus(HttpStatus.ACCEPTED)
    public CodeAcceptedResponse emailLoginCode(
            @Valid @RequestBody EmailCodeRequest request,
            HttpServletRequest servletRequest
    ) {
        return authService.requestEmailLoginCode(
                request.email(), auditContextFactory.from(servletRequest)
        );
    }

    /**
     * 使用企业邮箱验证码登录，并写入与密码登录相同的安全会话 Cookie。
     */
    @PostMapping("/email-login")
    public LoginResponse emailLogin(
            @Valid @RequestBody EmailCodeLoginRequest request,
            HttpServletRequest servletRequest,
            HttpServletResponse servletResponse
    ) {
        String clientType = clientType(servletRequest);
        LoginResponse response = authService.loginWithEmailCode(
                request.email(), request.code(), request.rememberMe(), clientType,
                auditContextFactory.from(servletRequest)
        );
        cookieWriter.write(servletResponse,
                new com.luenthai.tos.identity.auth.model.IssuedSession(response.accessToken(), response.expiresAt()),
                request.rememberMe());
        return publicResponse(response, clientType);
    }

    /**
     * 返回当前完整账号视图。
     */
    @GetMapping("/me")
    public UserResponse me(Authentication authentication) {
        IdentityPrincipal principal = principal(authentication);
        return userQueryService.requireUser(principal.userId())
                .withMustChangePassword(principal.mustChangePassword());
    }

    /**
     * 撤销当前会话并清除 Cookie。
     */
    @PostMapping("/logout")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void logout(HttpServletRequest request, HttpServletResponse response) {
        authService.logout((String) request.getAttribute(SecurityConstants.RAW_SESSION_TOKEN));
        cookieWriter.clear(response);
    }

    /**
     * 向当前登录账号的验证邮箱发送一次性改密验证码。
     */
    @PostMapping("/change-password/code")
    @ResponseStatus(HttpStatus.ACCEPTED)
    public CodeAcceptedResponse passwordChangeCode(
            Authentication authentication,
            HttpServletRequest servletRequest
    ) {
        return authService.requestPasswordChangeCode(
                principal(authentication), auditContextFactory.from(servletRequest)
        );
    }

    /**
     * 校验旧密码、轮换会话并返回新的登录响应。
     */
    @PostMapping("/change-password")
    public LoginResponse changePassword(
            @Valid @RequestBody ChangePasswordRequest request,
            Authentication authentication,
            HttpServletRequest servletRequest,
            HttpServletResponse servletResponse
    ) {
        LoginResponse response = authService.changePassword(
                principal(authentication), request.currentPassword(), request.newPassword(),
                request.verificationCode(), request.rememberMe(), clientType(servletRequest),
                auditContextFactory.from(servletRequest)
        );
        cookieWriter.write(servletResponse,
                new com.luenthai.tos.identity.auth.model.IssuedSession(response.accessToken(), response.expiresAt()),
                request.rememberMe());
        return publicResponse(response, clientType(servletRequest));
    }

    private IdentityPrincipal principal(Authentication authentication) {
        return (IdentityPrincipal) authentication.getPrincipal();
    }

    private String clientType(HttpServletRequest request) {
        return "electron".equalsIgnoreCase(request.getHeader("X-TOS-Client")) ? "ELECTRON" : "BROWSER";
    }

    private LoginResponse publicResponse(LoginResponse response, String clientType) {
        if ("ELECTRON".equals(clientType)) {
            return response;
        }
        return new LoginResponse(null, response.tokenType(), response.expiresAt(), response.user());
    }
}

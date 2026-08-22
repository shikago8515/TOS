package com.luenthai.tos.identity.auth.service;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.auth.dto.CodeAcceptedResponse;
import com.luenthai.tos.identity.auth.dto.LoginResponse;
import com.luenthai.tos.identity.auth.model.IssuedSession;
import com.luenthai.tos.identity.auth.model.VerificationPurpose;
import com.luenthai.tos.identity.auth.oidc.EnterpriseOidcAccountService;
import com.luenthai.tos.identity.auth.oidc.EnterpriseOidcIdentity;
import com.luenthai.tos.identity.common.config.IdentityProperties;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.common.service.IdentityNormalizer;
import com.luenthai.tos.identity.user.dto.UserResponse;
import com.luenthai.tos.identity.user.service.AuthenticatedUser;
import com.luenthai.tos.identity.user.service.UserAuthenticationService;
import com.luenthai.tos.identity.user.service.UserCommandService;
import com.luenthai.tos.identity.user.service.UserQueryService;
import org.springframework.stereotype.Service;

/**
 * 认证应用服务，编排用户凭据领域和 opaque 会话领域。
 */
@Service
public class AuthService {

    private final UserAuthenticationService authenticationService;
    private final UserCommandService userCommandService;
    private final UserQueryService userQueryService;
    private final SessionService sessionService;
    private final VerificationCodeService verificationCodeService;
    private final VerificationDeliveryService verificationDeliveryService;
    private final EnterpriseOidcAccountService enterpriseOidcAccountService;
    private final IdentityProperties properties;

    public AuthService(
            UserAuthenticationService authenticationService,
            UserCommandService userCommandService,
            UserQueryService userQueryService,
            SessionService sessionService,
            VerificationCodeService verificationCodeService,
            VerificationDeliveryService verificationDeliveryService,
            EnterpriseOidcAccountService enterpriseOidcAccountService,
            IdentityProperties properties
    ) {
        this.authenticationService = authenticationService;
        this.userCommandService = userCommandService;
        this.userQueryService = userQueryService;
        this.sessionService = sessionService;
        this.verificationCodeService = verificationCodeService;
        this.verificationDeliveryService = verificationDeliveryService;
        this.enterpriseOidcAccountService = enterpriseOidcAccountService;
        this.properties = properties;
    }

    /**
     * 向当前登录账号的已验证邮箱发送自助改密验证码；收件地址只从服务端身份读取。
     */
    public CodeAcceptedResponse requestPasswordChangeCode(
            IdentityPrincipal principal,
            AuditContext context
    ) {
        UserResponse user = userQueryService.requireUser(principal.userId());
        String email = IdentityNormalizer.email(user.email());
        String code = verificationCodeService.issue(
                email, VerificationPurpose.PASSWORD_CHANGE, sourceIp(context)
        );
        verificationDeliveryService.enqueue(email, VerificationPurpose.PASSWORD_CHANGE, code, context);
        return new CodeAcceptedResponse(true, properties.verification().sendInterval().toSeconds());
    }

    /**
     * 请求邮箱验证码登录；未注册、未审批或已停用邮箱仍返回相同受理结构。
     */
    public CodeAcceptedResponse requestEmailLoginCode(String emailValue, AuditContext context) {
        String email = IdentityNormalizer.email(emailValue);
        if (!userQueryService.isActiveEmail(email)) {
            verificationCodeService.reserveWithoutDelivering(
                    email, VerificationPurpose.LOGIN, sourceIp(context)
            );
            return acceptedCode();
        }
        String code = verificationCodeService.issue(email, VerificationPurpose.LOGIN, sourceIp(context));
        verificationDeliveryService.enqueue(email, VerificationPurpose.LOGIN, code, context);
        return acceptedCode();
    }

    /**
     * 校验凭据并签发只在当前响应明文出现一次的新会话。
     */
    public LoginResponse login(
            String username,
            String password,
            boolean rememberMe,
            String clientType,
            AuditContext context
    ) {
        AuthenticatedUser authenticated = authenticationService.authenticate(username, password, context);
        return issue(authenticated.userId(), rememberMe, clientType, context);
    }

    /**
     * 原子消费邮箱验证码后再次校验账号状态，并签发与密码登录相同的 opaque 会话。
     */
    public LoginResponse loginWithEmailCode(
            String emailValue,
            String code,
            boolean rememberMe,
            String clientType,
            AuditContext context
    ) {
        String email = IdentityNormalizer.email(emailValue);
        verificationCodeService.verifyAndConsume(email, VerificationPurpose.LOGIN, code);
        AuthenticatedUser authenticated = authenticationService.authenticateVerifiedEmail(email, context);
        return issue(authenticated.userId(), rememberMe, clientType, context);
    }

    /**
     * 使用已由 Spring Security 完成协议校验的企业 OIDC 身份签发 TOS 本地 opaque 会话。
     */
    public LoginResponse loginWithOidc(EnterpriseOidcIdentity identity, AuditContext context) {
        AuthenticatedUser authenticated = enterpriseOidcAccountService.authenticate(identity, context);
        return issue(authenticated.userId(), false, "OIDC_BROWSER", context);
    }

    /**
     * 修改密码会先撤销全部旧会话，再签发一个新会话。
     */
    public LoginResponse changePassword(
            IdentityPrincipal principal,
            String currentPassword,
            String newPassword,
            String verificationCode,
            boolean rememberMe,
            String clientType,
            AuditContext context
    ) {
        if (!principal.mustChangePassword()) {
            UserResponse user = userQueryService.requireUser(principal.userId());
            verificationCodeService.verifyAndConsume(
                    IdentityNormalizer.email(user.email()),
                    VerificationPurpose.PASSWORD_CHANGE,
                    verificationCode
            );
        }
        userCommandService.changeOwnPassword(principal.userId(), currentPassword, newPassword, context);
        return issue(principal.userId(), rememberMe, clientType, context);
    }

    /**
     * 幂等撤销当前会话。
     */
    public void logout(String rawSessionToken) {
        sessionService.revoke(rawSessionToken);
    }

    private LoginResponse issue(String userId, boolean rememberMe, String clientType, AuditContext context) {
        IssuedSession issued = sessionService.create(userId, rememberMe, clientType, context);
        UserResponse user = userQueryService.requireUser(userId);
        return new LoginResponse(issued.token(), "Bearer", issued.expiresAt(), user);
    }

    private String sourceIp(AuditContext context) {
        return context == null ? "unknown" : context.sourceIp();
    }

    private CodeAcceptedResponse acceptedCode() {
        return new CodeAcceptedResponse(true, properties.verification().sendInterval().toSeconds());
    }
}

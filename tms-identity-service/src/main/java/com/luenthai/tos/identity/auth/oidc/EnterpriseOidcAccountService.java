package com.luenthai.tos.identity.auth.oidc;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.service.IdentityNormalizer;
import com.luenthai.tos.identity.integration.service.ExternalIdentityLinkService;
import com.luenthai.tos.identity.user.service.AuthenticatedUser;
import com.luenthai.tos.identity.user.service.UserAuthenticationService;
import com.luenthai.tos.identity.user.service.UserQueryService;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

/** 企业 OIDC 身份与预先审批的 TOS 账号之间的安全绑定服务。 */
@Service
public class EnterpriseOidcAccountService {

    private static final String PROVIDER_PREFIX = "OIDC_";
    private static final int PROVIDER_HASH_LENGTH = 59;

    private final EnterpriseOidcProperties properties;
    private final ExternalIdentityLinkService externalIdentityLinkService;
    private final UserQueryService userQueryService;
    private final UserAuthenticationService userAuthenticationService;

    public EnterpriseOidcAccountService(
            EnterpriseOidcProperties properties,
            ExternalIdentityLinkService externalIdentityLinkService,
            UserQueryService userQueryService,
            UserAuthenticationService userAuthenticationService
    ) {
        this.properties = properties;
        this.externalIdentityLinkService = externalIdentityLinkService;
        this.userQueryService = userQueryService;
        this.userAuthenticationService = userAuthenticationService;
    }

    /**
     * 优先使用不可变的 issuer + subject 映射；首次登录只允许绑定已存在、已审批且启用的同邮箱账号。
     * 邮箱完成首次绑定后不再参与后续身份识别，避免邮箱改名或回收造成账号接管。
     */
    public AuthenticatedUser authenticate(EnterpriseOidcIdentity identity, AuditContext context) {
        String providerCode = providerCode(identity.issuer());
        String subjectDigest = digest(required(identity.subject(), "OIDC 主体标识缺失"));
        String linkedUserId = externalIdentityLinkService.findUserId(providerCode, subjectDigest);
        if (linkedUserId != null) {
            return userAuthenticationService.authenticateTrustedExternalIdentity(linkedUserId, context);
        }

        String email = IdentityNormalizer.email(required(identity.email(), "OIDC 邮箱声明缺失"));
        enforceAllowedEmailDomain(email);
        String candidateUserId = userQueryService.findActiveUserIdByEmail(email);
        if (candidateUserId == null) {
            throw rejected("该企业账号尚未由 TOS 管理员开通");
        }
        externalIdentityLinkService.linkIfAbsent(providerCode, subjectDigest, candidateUserId);
        return userAuthenticationService.authenticateTrustedExternalIdentity(candidateUserId, context);
    }

    private String providerCode(String issuer) {
        return PROVIDER_PREFIX + digest(required(issuer, "OIDC Issuer 缺失")).substring(0, PROVIDER_HASH_LENGTH);
    }

    private void enforceAllowedEmailDomain(String email) {
        List<String> configured = properties.allowedEmailDomains() == null
                ? List.of()
                : properties.allowedEmailDomains();
        List<String> allowed = configured.stream()
                .map(value -> value == null ? "" : value.trim().toLowerCase(Locale.ROOT))
                .filter(value -> !value.isBlank())
                .distinct()
                .toList();
        if (allowed.isEmpty()) {
            return;
        }
        String domain = email.substring(email.lastIndexOf('@') + 1).toLowerCase(Locale.ROOT);
        if (!allowed.contains(domain)) {
            throw rejected("该企业邮箱域未获准登录 TOS");
        }
    }

    private String required(String value, String message) {
        String normalized = value == null ? "" : value.trim();
        if (normalized.isBlank()) {
            throw rejected(message);
        }
        return normalized;
    }

    private String digest(String value) {
        try {
            return HexFormat.of().formatHex(
                    MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8))
            ).toUpperCase(Locale.ROOT);
        } catch (NoSuchAlgorithmException exception) {
            throw new IllegalStateException("SHA-256 is unavailable", exception);
        }
    }

    private BusinessException rejected(String message) {
        return new BusinessException(HttpStatus.UNAUTHORIZED, ErrorCode.INVALID_CREDENTIALS, message);
    }
}

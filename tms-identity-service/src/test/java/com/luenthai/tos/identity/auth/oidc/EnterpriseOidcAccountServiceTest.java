package com.luenthai.tos.identity.auth.oidc;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.integration.service.ExternalIdentityLinkService;
import com.luenthai.tos.identity.user.service.AuthenticatedUser;
import com.luenthai.tos.identity.user.service.UserAuthenticationService;
import com.luenthai.tos.identity.user.service.UserQueryService;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

/** 企业 OIDC 首次绑定与稳定主体解析的安全回归测试。 */
class EnterpriseOidcAccountServiceTest {

    private ExternalIdentityLinkService linkService;
    private UserQueryService userQueryService;
    private UserAuthenticationService authenticationService;
    private EnterpriseOidcAccountService service;

    @BeforeEach
    void setUp() {
        linkService = mock(ExternalIdentityLinkService.class);
        userQueryService = mock(UserQueryService.class);
        authenticationService = mock(UserAuthenticationService.class);
        service = service(List.of("dg.luenthai.com"));
    }

    @Test
    void linkedImmutableSubjectDoesNotDependOnCurrentEmailClaim() {
        when(linkService.findUserId(anyString(), anyString())).thenReturn("user-1");
        when(authenticationService.authenticateTrustedExternalIdentity("user-1", audit()))
                .thenReturn(new AuthenticatedUser("user-1"));

        AuthenticatedUser result = service.authenticate(
                new EnterpriseOidcIdentity(
                        "https://login.microsoftonline.com/tenant/v2.0",
                        "stable-object-subject",
                        "renamed@other.example"
                ),
                audit()
        );

        assertEquals("user-1", result.userId());
        verify(userQueryService, never()).findActiveUserIdByEmail(anyString());
    }

    @Test
    void firstLoginBindsOnlyAnExistingActiveAccountByCanonicalEmail() {
        when(linkService.findUserId(anyString(), anyString())).thenReturn(null);
        when(userQueryService.findActiveUserIdByEmail("employee@dg.luenthai.com"))
                .thenReturn("user-2");
        when(authenticationService.authenticateTrustedExternalIdentity("user-2", audit()))
                .thenReturn(new AuthenticatedUser("user-2"));

        AuthenticatedUser result = service.authenticate(
                new EnterpriseOidcIdentity(
                        "https://login.microsoftonline.com/tenant/v2.0",
                        "stable-object-subject",
                        " Employee@DG.LUENTHAI.COM "
                ),
                audit()
        );

        assertEquals("user-2", result.userId());
        ArgumentCaptor<String> provider = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<String> subject = ArgumentCaptor.forClass(String.class);
        verify(linkService).linkIfAbsent(provider.capture(), subject.capture(), eq("user-2"));
        assertTrue(provider.getValue().matches("OIDC_[0-9A-F]{59}"));
        assertTrue(subject.getValue().matches("[0-9A-F]{64}"));
    }

    @Test
    void unknownEnterpriseAccountIsNotProvisionedAutomatically() {
        when(linkService.findUserId(anyString(), anyString())).thenReturn(null);
        when(userQueryService.findActiveUserIdByEmail("unknown@dg.luenthai.com")).thenReturn(null);

        assertThrows(BusinessException.class, () -> service.authenticate(
                new EnterpriseOidcIdentity("https://idp.example.test", "subject-1",
                        "unknown@dg.luenthai.com"),
                audit()
        ));

        verify(linkService, never()).linkIfAbsent(anyString(), anyString(), anyString());
        verify(authenticationService, never()).authenticateTrustedExternalIdentity(anyString(), eq(audit()));
    }

    @Test
    void firstBindingRejectsAnEmailOutsideTheConfiguredDomain() {
        when(linkService.findUserId(anyString(), anyString())).thenReturn(null);

        assertThrows(BusinessException.class, () -> service.authenticate(
                new EnterpriseOidcIdentity("https://idp.example.test", "subject-1",
                        "employee@external.example"),
                audit()
        ));

        verify(userQueryService, never()).findActiveUserIdByEmail(anyString());
    }

    private EnterpriseOidcAccountService service(List<String> domains) {
        EnterpriseOidcProperties properties = new EnterpriseOidcProperties(
                true,
                "tos-enterprise",
                "Microsoft Entra ID",
                "https://login.microsoftonline.com/tenant/v2.0",
                "client-id",
                "client-secret-value",
                List.of("openid", "profile", "email"),
                "preferred_username",
                domains
        );
        return new EnterpriseOidcAccountService(
                properties, linkService, userQueryService, authenticationService
        );
    }

    private AuditContext audit() {
        return new AuditContext("127.0.0.1", "test-agent", "oidc-trace");
    }
}

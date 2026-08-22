package com.luenthai.tos.identity.navigation.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.luenthai.tos.identity.common.config.CloudDriveSsoProperties;
import com.luenthai.tos.identity.common.config.IdentityProperties;
import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.model.PermissionCode;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.navigation.dto.CloudDriveSsoClaims;
import com.luenthai.tos.identity.profile.service.ProfileAvatarService;
import com.luenthai.tos.identity.user.dto.UserResponse;
import com.luenthai.tos.identity.user.service.UserQueryService;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;
import tools.jackson.databind.json.JsonMapper;

/**
 * 共享云盘一次性票据的签发、服务鉴权和防重放测试。
 */
class CloudDriveSsoServiceTest {

    private static final String SERVICE_SECRET = "service-secret-that-is-at-least-32-characters";

    private StringRedisTemplate redisTemplate;
    private ValueOperations<String, String> valueOperations;
    private UserQueryService userQueryService;
    private CloudDriveSsoService service;

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        redisTemplate = mock(StringRedisTemplate.class);
        valueOperations = mock(ValueOperations.class);
        userQueryService = mock(UserQueryService.class);
        IdentityProperties identityProperties = mock(IdentityProperties.class);
        when(redisTemplate.opsForValue()).thenReturn(valueOperations);
        when(identityProperties.navigation()).thenReturn(new IdentityProperties.Navigation(
                "http://127.0.0.1:5174/", "http://localhost:15212/tos/cloudreve/", true, false, false
        ));
        service = new CloudDriveSsoService(
                redisTemplate,
                JsonMapper.builder().build(),
                userQueryService,
                mock(ProfileAvatarService.class),
                identityProperties,
                new CloudDriveSsoProperties(SERVICE_SECRET, Duration.ofMinutes(1))
        );
    }

    @Test
    void issueStoresOnlyClaimsBehindHashedKeyAndReturnsShortTicketUrl() {
        when(userQueryService.requireUser("user-1")).thenReturn(user());

        String url = service.issueNavigationUrl(principal());

        ArgumentCaptor<String> key = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<String> payload = ArgumentCaptor.forClass(String.class);
        verify(valueOperations).set(key.capture(), payload.capture(), any(Duration.class));
        assertTrue(key.getValue().startsWith("tos:identity:cloud-drive-sso:"));
        assertTrue(key.getValue().matches("tos:identity:cloud-drive-sso:[a-f0-9]{64}"));
        assertTrue(payload.getValue().contains("factory.user@example.test"));
        assertTrue(url.matches("http://localhost:15212/tos/cloudreve-sso\\?code=[A-Za-z0-9_-]{43}"));
    }

    @Test
    @SuppressWarnings({"rawtypes", "unchecked"})
    void exchangeConsumesTicketOnceAndRejectsReplay() throws Exception {
        String serialized = JsonMapper.builder().build().writeValueAsString(
                new CloudDriveSsoClaims("user-1", "factory.user@example.test", "Factory User")
        );
        when(redisTemplate.execute(any(org.springframework.data.redis.core.script.RedisScript.class), anyList()))
                .thenReturn(serialized, null);
        String ticket = "a".repeat(43);

        CloudDriveSsoClaims claims = service.exchange(SERVICE_SECRET, ticket);

        assertEquals("user-1", claims.subject());
        BusinessException replay = assertThrows(
                BusinessException.class,
                () -> service.exchange(SERVICE_SECRET, ticket)
        );
        assertEquals(ErrorCode.CLOUD_DRIVE_SSO_TICKET_INVALID, replay.getErrorCode());
    }

    @Test
    void wrongServiceSecretFailsBeforeRedisLookup() {
        BusinessException exception = assertThrows(
                BusinessException.class,
                () -> service.exchange("wrong-secret", "a".repeat(43))
        );

        assertEquals(ErrorCode.CLOUD_DRIVE_SSO_AUTH_FAILED, exception.getErrorCode());
        verify(redisTemplate, never()).execute(any(), anyList(), anyString());
    }

    private IdentityPrincipal principal() {
        return new IdentityPrincipal(
                "user-1", "factory.user", "factory-1", "FACTORY",
                List.of("FACTORY_CLOUD"), List.of(PermissionCode.CLOUD_DRIVE_OPEN), false
        );
    }

    private UserResponse user() {
        return new UserResponse(
                "user-1", "factory.user", "factory.user@example.test", "Factory User",
                "factory-1", "Factory One", "FACTORY", List.of("FACTORY_CLOUD"),
                List.of(PermissionCode.CLOUD_DRIVE_OPEN), List.of(), false, "ACTIVE", true,
                null, null, null, 0
        );
    }
}

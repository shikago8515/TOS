package com.luenthai.tos.identity.auth.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.luenthai.tos.identity.auth.mapper.SessionMapper;
import com.luenthai.tos.identity.auth.model.IssuedSession;
import com.luenthai.tos.identity.auth.model.SessionRecord;
import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.common.config.IdentityProperties;
import java.time.Duration;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

/**
 * Opaque 会话只保存摘要和记住登录硬上限测试。
 */
class SessionServiceTest {

    @Test
    void storesOnlySha256Digest() {
        SessionMapper mapper = mock(SessionMapper.class);
        when(mapper.insert(any(SessionRecord.class))).thenReturn(1);
        SessionService service = new SessionService(mapper, properties());

        IssuedSession issued = service.create(
                "user-1", false, "ELECTRON",
                new AuditContext("127.0.0.1\r\nforged", "TOS Desktop\t1.0", "trace")
        );

        ArgumentCaptor<SessionRecord> captor = ArgumentCaptor.forClass(SessionRecord.class);
        verify(mapper).insert(captor.capture());
        SessionRecord stored = captor.getValue();
        assertEquals(43, issued.token().length());
        assertEquals(64, stored.getTokenHash().length());
        assertFalse(stored.getTokenHash().contains(issued.token()));
        assertEquals(service.hashToken(issued.token()), stored.getTokenHash());
        assertEquals("127.0.0.1  forged", stored.getSourceIp());
        assertEquals("TOS Desktop 1.0", stored.getUserAgent());
    }

    @Test
    void preservesTheServerOnlyOidcBrowserSessionType() {
        SessionMapper mapper = mock(SessionMapper.class);
        when(mapper.insert(any(SessionRecord.class))).thenReturn(1);
        SessionService service = new SessionService(mapper, properties());

        service.create("user-1", false, "OIDC_BROWSER", new AuditContext("127.0.0.1", "test", "trace"));

        ArgumentCaptor<SessionRecord> captor = ArgumentCaptor.forClass(SessionRecord.class);
        verify(mapper).insert(captor.capture());
        assertEquals("OIDC_BROWSER", captor.getValue().getClientType());
    }

    private IdentityProperties properties() {
        return new IdentityProperties(
                new IdentityProperties.Session("TOS_SESSION", true, "Lax", "/",
                        Duration.ofHours(8), Duration.ofDays(60), Duration.ofDays(30)),
                new IdentityProperties.Login(5, Duration.ofMinutes(15), Duration.ofMinutes(5), 100, 20),
                new IdentityProperties.Cors(java.util.List.of("http://127.0.0.1:5174")),
                new IdentityProperties.Bootstrap("", "", "", ""),
                new IdentityProperties.Gateway(""),
                new IdentityProperties.Navigation(
                        "https://tos.example.test/", "https://cloud.example.test/", false, false, false
                ),
                new IdentityProperties.Registration(false),
                new IdentityProperties.Verification(
                        "x".repeat(32), 6, Duration.ofMinutes(10), Duration.ofMinutes(1), 5,
                        Duration.ofMinutes(10), 10, Duration.ofMinutes(1), 100
                ),
                new IdentityProperties.Mail("noreply@example.test", "[TOS]")
        );
    }
}

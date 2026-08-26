package com.luenthai.tos.identity.auth.controller;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.luenthai.tos.identity.common.config.IdentityProperties;
import com.luenthai.tos.identity.common.model.PermissionCode;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.user.service.WorkspaceService;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.http.ResponseEntity;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;

/**
 * 网关固定请求头、URI 映射和身份响应头契约测试。
 */
class AuthorizationControllerTest {

    private static final String SECRET = "01234567890123456789012345678901";

    @Test
    void cloudDriveUriReturnsIdentityAndPermissionHeaders() {
        WorkspaceService workspaceService = mock(WorkspaceService.class);
        when(workspaceService.listWorkspaceCodes("user-1")).thenReturn(List.of("jane", "jessica"));
        AuthorizationController controller = new AuthorizationController(properties(), workspaceService);
        IdentityPrincipal principal = new IdentityPrincipal(
                "user-1", "factory.user", "factory-1", "FACTORY",
                List.of("FACTORY_CLOUD"), List.of(PermissionCode.CLOUD_DRIVE_OPEN), false
        );

        ResponseEntity<Void> response = controller.authorize(
                SECRET,
                "/tos/cloudreve/files",
                UsernamePasswordAuthenticationToken.authenticated(principal, null, List.of())
        );

        assertEquals(204, response.getStatusCode().value());
        assertEquals("user-1", response.getHeaders().getFirst("X-TOS-User-Id"));
        assertEquals("cloud.drive.open", response.getHeaders().getFirst("X-TOS-Permissions"));
        assertEquals("jane,jessica", response.getHeaders().getFirst("X-TOS-Workspace-Codes"));
    }

    private IdentityProperties properties() {
        return new IdentityProperties(
                new IdentityProperties.Session("TOS_SESSION", true, "Lax", "/",
                        Duration.ofHours(8), Duration.ofDays(7), Duration.ofDays(30)),
                new IdentityProperties.Login(5, Duration.ofMinutes(15), Duration.ofMinutes(5), 100, 20),
                new IdentityProperties.Cors(List.of("http://127.0.0.1:5174")),
                new IdentityProperties.Bootstrap("", "", "", ""),
                new IdentityProperties.Gateway(SECRET),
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

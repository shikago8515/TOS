package com.luenthai.tos.identity.navigation.controller;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.luenthai.tos.identity.common.config.IdentityProperties;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.navigation.dto.NavigationItem;
import com.luenthai.tos.identity.navigation.service.CloudDriveSsoService;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.security.core.Authentication;

class NavigationControllerTest {

    @Test
    void authenticatedAccountSeesCloudDriveWithoutLegacyPermission() {
        IdentityProperties properties = new IdentityProperties(
                null, null, null, null, null,
                new IdentityProperties.Navigation(
                        "https://tos.example.test/", "https://cloud.example.test/tos/cloudreve/", false, false, false
                ),
                null, null, null
        );
        CloudDriveSsoService ssoService = mock(CloudDriveSsoService.class);
        NavigationController controller = new NavigationController(properties, ssoService);
        IdentityPrincipal principal = new IdentityPrincipal(
                "user-1", "ordinary-user", "tenant-1", "HEADQUARTERS",
                List.of(), List.of(), false
        );
        Authentication authentication = mock(Authentication.class);
        when(authentication.getPrincipal()).thenReturn(principal);

        List<NavigationItem> items = controller.navigation(authentication);

        assertEquals(1, items.size());
        assertTrue(items.stream().anyMatch(item -> "cloud-drive".equals(item.code())));
    }
}

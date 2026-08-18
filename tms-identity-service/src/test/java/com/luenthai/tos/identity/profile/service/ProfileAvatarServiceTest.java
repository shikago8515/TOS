package com.luenthai.tos.identity.profile.service;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.profile.storage.ProfileAvatarImageValidator;
import com.luenthai.tos.identity.profile.storage.ProfileAvatarStorage;
import com.luenthai.tos.identity.profile.storage.StoredAvatarObject;
import com.luenthai.tos.identity.profile.storage.ValidatedAvatarImage;
import com.luenthai.tos.identity.profile.model.ProfileAvatarRecord;
import java.io.ByteArrayInputStream;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** MinIO 与数据库引用切换的补偿清理测试。 */
class ProfileAvatarServiceTest {

    private ProfileAvatarImageValidator validator;
    private ProfileAvatarStorage storage;
    private ProfileAvatarTransactionService transactionService;
    private ProfileAvatarService service;

    @BeforeEach
    void setUp() {
        validator = mock(ProfileAvatarImageValidator.class);
        storage = mock(ProfileAvatarStorage.class);
        transactionService = mock(ProfileAvatarTransactionService.class);
        service = new ProfileAvatarService(validator, storage, transactionService);
    }

    @Test
    void deletesNewObjectWhenDatabaseSwitchFails() {
        ValidatedAvatarImage image = new ValidatedAvatarImage(new byte[] {1, 2, 3}, "image/png", "png");
        StoredAvatarObject stored = new StoredAvatarObject("avatars/new.png", "etag-new");
        when(validator.validate(any(), eq("image/png"), eq(3L))).thenReturn(image);
        when(storage.put("tenant-1", "user-1", image)).thenReturn(stored);
        when(transactionService.replace(eq(principal()), eq(stored), eq(image), any(), any()))
                .thenThrow(new IllegalStateException("database unavailable"));

        assertThrows(IllegalStateException.class, () -> service.replace(
                principal(), new ByteArrayInputStream(new byte[] {1, 2, 3}), "image/png", 3L, audit()
        ));

        verify(storage).delete("avatars/new.png");
    }

    @Test
    void removesPreviousObjectOnlyAfterSuccessfulSwitch() {
        ValidatedAvatarImage image = new ValidatedAvatarImage(new byte[] {1, 2, 3}, "image/png", "png");
        StoredAvatarObject stored = new StoredAvatarObject("avatars/new.png", "etag-new");
        when(validator.validate(any(), eq("image/png"), eq(3L))).thenReturn(image);
        when(storage.put("tenant-1", "user-1", image)).thenReturn(stored);
        when(transactionService.replace(eq(principal()), eq(stored), eq(image), any(), any()))
                .thenReturn(new ProfileAvatarMutation("avatars/old.png", true));

        service.replace(
                principal(), new ByteArrayInputStream(new byte[] {1, 2, 3}), "image/png", 3L, audit()
        );

        verify(storage).delete("avatars/old.png");
    }

    @Test
    void loadsAvatarForTrustedCloudDriveSyncWithoutExposingStorageAddress() {
        ProfileAvatarRecord metadata = new ProfileAvatarRecord();
        metadata.setObjectKey("avatars/private/user-1.png");
        metadata.setContentType("image/png");
        metadata.setEtag("etag-1");
        when(transactionService.requireMetadataByUserId("user-1")).thenReturn(metadata);
        when(storage.get("avatars/private/user-1.png")).thenReturn(new byte[] {1, 2, 3});

        ProfileAvatarContent content = service.loadByUserId("user-1");

        assertArrayEquals(new byte[] {1, 2, 3}, content.bytes());
        verify(storage).get("avatars/private/user-1.png");
    }

    @Test
    void returnsEmptyCurrentAvatarWithoutReadingObjectStorage() {
        when(transactionService.findMetadata(principal())).thenReturn(null);

        assertNull(service.loadIfPresent(principal()));

        verifyNoInteractions(storage);
    }

    private IdentityPrincipal principal() {
        return new IdentityPrincipal(
                "user-1", "factory.user", "tenant-1", "FACTORY",
                List.of("TOS_BUSINESS"), List.of("tos.portal.use"), false
        );
    }

    private AuditContext audit() {
        return new AuditContext("127.0.0.1", "test", "trace");
    }
}

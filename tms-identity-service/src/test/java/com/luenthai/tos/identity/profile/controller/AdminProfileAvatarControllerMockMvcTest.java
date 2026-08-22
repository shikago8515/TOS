package com.luenthai.tos.identity.profile.controller;

import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.luenthai.tos.identity.profile.service.ProfileAvatarContent;
import com.luenthai.tos.identity.profile.service.ProfileAvatarService;
import java.time.Instant;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/** 管理员头像读取接口的二进制响应契约测试。 */
class AdminProfileAvatarControllerMockMvcTest {

    @Test
    void returnsTheRequestedUsersPrivateAvatarWithoutExposingStorageDetails() throws Exception {
        ProfileAvatarService avatarService = mock(ProfileAvatarService.class);
        byte[] bytes = new byte[] {(byte) 0x89, 'P', 'N', 'G'};
        when(avatarService.loadByUserId("user-1")).thenReturn(new ProfileAvatarContent(
                bytes, MediaType.IMAGE_PNG_VALUE, "avatar-etag", Instant.parse("2026-08-14T02:30:00Z")
        ));
        MockMvc mockMvc = MockMvcBuilders
                .standaloneSetup(new AdminProfileAvatarController(avatarService))
                .build();

        mockMvc.perform(get("/api/v1/admin/users/user-1/avatar"))
                .andExpect(status().isOk())
                .andExpect(content().contentType(MediaType.IMAGE_PNG))
                .andExpect(content().bytes(bytes))
                .andExpect(header().string(HttpHeaders.ETAG, "\"avatar-etag\""))
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "max-age=300, private"));

        verify(avatarService).loadByUserId("user-1");
    }
}

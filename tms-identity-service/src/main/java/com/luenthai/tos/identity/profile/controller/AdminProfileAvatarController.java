package com.luenthai.tos.identity.profile.controller;

import com.luenthai.tos.identity.profile.service.ProfileAvatarContent;
import com.luenthai.tos.identity.profile.service.ProfileAvatarService;
import java.time.Duration;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 为具有账号管理权限的管理员返回指定用户的私有头像。 */
@RestController
@RequestMapping("/api/v1/admin/users")
public class AdminProfileAvatarController {

    private final ProfileAvatarService profileAvatarService;

    public AdminProfileAvatarController(ProfileAvatarService profileAvatarService) {
        this.profileAvatarService = profileAvatarService;
    }

    /**
     * 头像仍从身份服务私有 MinIO 读取，不生成公开对象地址；权限由 /api/v1/admin/** 统一保护。
     */
    @GetMapping("/{userId}/avatar")
    public ResponseEntity<byte[]> avatar(@PathVariable String userId) {
        ProfileAvatarContent content = profileAvatarService.loadByUserId(userId);
        ResponseEntity.BodyBuilder response = ResponseEntity.ok()
                .contentType(MediaType.parseMediaType(content.contentType()))
                .contentLength(content.bytes().length)
                .cacheControl(CacheControl.maxAge(Duration.ofMinutes(5)).cachePrivate());
        if (content.updatedAt() != null) {
            response.lastModified(content.updatedAt().toEpochMilli());
        }
        if (content.etag() != null && !content.etag().isBlank()) {
            response.eTag('"' + content.etag().replace("\"", "") + '"');
        }
        return response.body(content.bytes());
    }
}

package com.luenthai.tos.identity.profile.controller;

import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.common.security.SecurityConstants;
import com.luenthai.tos.identity.common.web.AuditContextFactory;
import com.luenthai.tos.identity.profile.dto.ProfileActivityResponse;
import com.luenthai.tos.identity.profile.dto.ProfileOverviewResponse;
import com.luenthai.tos.identity.profile.dto.ProfileSessionResponse;
import com.luenthai.tos.identity.profile.dto.ProfileUpdateRequest;
import com.luenthai.tos.identity.profile.dto.RevokedSessionsResponse;
import com.luenthai.tos.identity.profile.service.ProfileAvatarContent;
import com.luenthai.tos.identity.profile.service.ProfileAvatarService;
import com.luenthai.tos.identity.profile.service.ProfileCommandService;
import com.luenthai.tos.identity.profile.service.ProfileQueryService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.io.IOException;
import java.time.Duration;
import java.util.List;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 当前主体个人主页 API；所有资源归属均来自认证上下文，不接受用户 ID。
 */
@RestController
@RequestMapping("/api/v1/profile")
public class ProfileController {

    private final ProfileQueryService profileQueryService;
    private final ProfileCommandService profileCommandService;
    private final ProfileAvatarService profileAvatarService;
    private final AuditContextFactory auditContextFactory;

    public ProfileController(
            ProfileQueryService profileQueryService,
            ProfileCommandService profileCommandService,
            ProfileAvatarService profileAvatarService,
            AuditContextFactory auditContextFactory
    ) {
        this.profileQueryService = profileQueryService;
        this.profileCommandService = profileCommandService;
        this.profileAvatarService = profileAvatarService;
        this.auditContextFactory = auditContextFactory;
    }

    /**
     * 返回当前主体个人资料概览。
     */
    @GetMapping
    public ProfileOverviewResponse overview(Authentication authentication) {
        return profileQueryService.overview(principal(authentication));
    }

    /**
     * 更新当前主体显示名，邮箱不会通过本接口修改。
     */
    @PatchMapping
    public ProfileOverviewResponse update(
            @Valid @RequestBody ProfileUpdateRequest request,
            Authentication authentication,
            HttpServletRequest servletRequest
    ) {
        return profileCommandService.updateProfile(
                principal(authentication), request, auditContextFactory.from(servletRequest)
        );
    }

    /** 上传或替换当前登录主体的头像；文件身份不接受客户端用户 ID。 */
    @PutMapping(value = "/avatar", consumes = MediaType.ALL_VALUE)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void replaceAvatar(Authentication authentication, HttpServletRequest request) throws IOException {
        profileAvatarService.replace(
                principal(authentication), request.getInputStream(), request.getContentType(),
                request.getContentLengthLong(), auditContextFactory.from(request)
        );
    }

    /** 从私有 MinIO 桶读取当前登录主体自己的头像。 */
    @GetMapping("/avatar")
    public ResponseEntity<byte[]> avatar(Authentication authentication) {
        ProfileAvatarContent content = profileAvatarService.loadIfPresent(principal(authentication));
        if (content == null) {
            return ResponseEntity.noContent().build();
        }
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

    /** 删除当前登录主体的头像引用并容错清理旧对象。 */
    @DeleteMapping("/avatar")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void removeAvatar(Authentication authentication, HttpServletRequest request) {
        profileAvatarService.remove(principal(authentication), auditContextFactory.from(request));
    }

    /**
     * 返回当前主体活跃会话并标记当前请求会话。
     */
    @GetMapping("/sessions")
    public List<ProfileSessionResponse> sessions(
            Authentication authentication,
            HttpServletRequest servletRequest
    ) {
        return profileQueryService.sessions(principal(authentication), currentSessionId(servletRequest));
    }

    /**
     * 撤销当前主体指定的其他会话。
     */
    @PostMapping("/sessions/{sessionId}/revoke")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void revokeSession(
            @PathVariable String sessionId,
            Authentication authentication,
            HttpServletRequest servletRequest
    ) {
        profileCommandService.revokeSession(
                principal(authentication), currentSessionId(servletRequest), sessionId,
                auditContextFactory.from(servletRequest)
        );
    }

    /**
     * 撤销当前主体除当前请求会话外的所有活跃会话。
     */
    @PostMapping("/sessions/revoke-others")
    public RevokedSessionsResponse revokeOtherSessions(
            Authentication authentication,
            HttpServletRequest servletRequest
    ) {
        return profileCommandService.revokeOtherSessions(
                principal(authentication), currentSessionId(servletRequest),
                auditContextFactory.from(servletRequest)
        );
    }

    /**
     * 有界返回当前主体本人最近安全活动。
     */
    @GetMapping("/activities")
    public List<ProfileActivityResponse> activities(
            @RequestParam(defaultValue = "20") int limit,
            Authentication authentication
    ) {
        return profileQueryService.activities(principal(authentication), limit);
    }

    private IdentityPrincipal principal(Authentication authentication) {
        return (IdentityPrincipal) authentication.getPrincipal();
    }

    private String currentSessionId(HttpServletRequest request) {
        Object value = request.getAttribute(SecurityConstants.CURRENT_SESSION_ID);
        if (!(value instanceof String sessionId) || sessionId.isBlank()) {
            throw new BusinessException(
                    HttpStatus.UNAUTHORIZED, ErrorCode.AUTHENTICATION_REQUIRED, "当前会话无效，请重新登录"
            );
        }
        return sessionId;
    }
}

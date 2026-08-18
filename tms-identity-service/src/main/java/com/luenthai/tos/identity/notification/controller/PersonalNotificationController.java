package com.luenthai.tos.identity.notification.controller;

import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.notification.dto.NotificationReadAllResponse;
import com.luenthai.tos.identity.notification.dto.PersonalNotificationFeedResponse;
import com.luenthai.tos.identity.notification.service.PersonalNotificationCommandService;
import com.luenthai.tos.identity.notification.service.PersonalNotificationQueryService;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/**
 * 当前登录主体的个人通知 API，不接受任何用户或租户归属参数。
 */
@RestController
@RequestMapping("/api/v1/notifications")
public class PersonalNotificationController {

    private final PersonalNotificationQueryService queryService;
    private final PersonalNotificationCommandService commandService;

    public PersonalNotificationController(
            PersonalNotificationQueryService queryService,
            PersonalNotificationCommandService commandService
    ) {
        this.queryService = queryService;
        this.commandService = commandService;
    }

    /**
     * 按不透明游标查询本人通知与未读总数。
     */
    @GetMapping
    public PersonalNotificationFeedResponse feed(
            @RequestParam(defaultValue = "false") boolean unreadOnly,
            @RequestParam(defaultValue = "30") int limit,
            @RequestParam(required = false) String cursor,
            Authentication authentication
    ) {
        return queryService.feed(principal(authentication), unreadOnly, limit, cursor);
    }

    /**
     * 标记本人名下的一条通知为已读。
     */
    @PostMapping("/{notificationId}/read")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void markRead(
            @PathVariable String notificationId,
            Authentication authentication
    ) {
        commandService.markRead(principal(authentication), notificationId);
    }

    /**
     * 标记本人当前全部通知为已读。
     */
    @PostMapping("/read-all")
    public NotificationReadAllResponse markAllRead(Authentication authentication) {
        return commandService.markAllRead(principal(authentication));
    }

    private IdentityPrincipal principal(Authentication authentication) {
        return (IdentityPrincipal) authentication.getPrincipal();
    }
}

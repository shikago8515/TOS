package com.luenthai.tos.identity.notification.controller;

import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.notification.realtime.NotificationSseHub;
import org.springframework.http.MediaType;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

/** 当前主体的实时通知唤醒流；完整通知仍从 MySQL feed 查询。 */
@RestController
@RequestMapping("/api/v1/notifications")
public class PersonalNotificationStreamController {

    private final NotificationSseHub sseHub;

    public PersonalNotificationStreamController(NotificationSseHub sseHub) {
        this.sseHub = sseHub;
    }

    @GetMapping(value = "/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public SseEmitter stream(Authentication authentication) {
        IdentityPrincipal principal = (IdentityPrincipal) authentication.getPrincipal();
        return sseHub.subscribe(principal.userId());
    }
}

package com.luenthai.tos.identity.notification.controller;

import com.luenthai.tos.identity.notification.dto.NotificationPublishRequest;
import com.luenthai.tos.identity.notification.dto.NotificationPublishResponse;
import com.luenthai.tos.identity.notification.service.PersonalNotificationCommandService;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * 工厂上传、自动化任务等受信任业务服务投递个人通知的内部入口。
 */
@RestController
@RequestMapping("/api/v1/internal/notifications")
public class NotificationIngressController {

    private final PersonalNotificationCommandService commandService;

    public NotificationIngressController(PersonalNotificationCommandService commandService) {
        this.commandService = commandService;
    }

    /**
     * 使用服务间密钥幂等发布通知，浏览器客户端不会获得该密钥。
     */
    @PostMapping
    public ResponseEntity<NotificationPublishResponse> publish(
            @RequestHeader(value = "X-TOS-Notification-Secret", required = false) String serviceSecret,
            @Valid @RequestBody NotificationPublishRequest request
    ) {
        NotificationPublishResponse response = commandService.publish(serviceSecret, request);
        return ResponseEntity.status(response.created() ? HttpStatus.CREATED : HttpStatus.OK).body(response);
    }
}

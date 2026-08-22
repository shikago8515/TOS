package com.luenthai.tos.identity.notification.realtime;

import java.util.UUID;
import org.springframework.stereotype.Component;

/** 标识当前服务实例，用于避免 Redis 回环产生重复 SSE 信号。 */
@Component
public class NotificationRealtimeInstance {

    private final String id = UUID.randomUUID().toString();

    public String id() {
        return id;
    }
}

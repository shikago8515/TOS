package com.luenthai.tos.identity.notification.realtime;

import java.nio.charset.StandardCharsets;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.redis.connection.Message;
import org.springframework.data.redis.connection.MessageListener;
import org.springframework.stereotype.Component;
import tools.jackson.databind.ObjectMapper;

/** 接收其他 Java 实例发布的实时信号并唤醒本机 SSE 连接。 */
@Component
public class NotificationRedisMessageListener implements MessageListener {

    private static final Logger log = LoggerFactory.getLogger(NotificationRedisMessageListener.class);
    private final ObjectMapper objectMapper;
    private final NotificationRealtimeInstance instance;
    private final NotificationSseHub sseHub;

    public NotificationRedisMessageListener(
            ObjectMapper objectMapper,
            NotificationRealtimeInstance instance,
            NotificationSseHub sseHub
    ) {
        this.objectMapper = objectMapper;
        this.instance = instance;
        this.sseHub = sseHub;
    }

    @Override
    public void onMessage(Message message, byte[] pattern) {
        try {
            NotificationRealtimeSignal signal = objectMapper.readValue(
                    new String(message.getBody(), StandardCharsets.UTF_8),
                    NotificationRealtimeSignal.class
            );
            if (!instance.id().equals(signal.originId())) {
                sseHub.publish(signal);
            }
        } catch (RuntimeException exception) {
            log.warn("business_action=notification_realtime_consume_failed errorType={}",
                    exception.getClass().getSimpleName());
        }
    }
}

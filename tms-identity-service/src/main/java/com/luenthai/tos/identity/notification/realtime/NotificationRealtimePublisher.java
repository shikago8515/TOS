package com.luenthai.tos.identity.notification.realtime;

import com.luenthai.tos.identity.notification.config.NotificationRealtimeConfig;
import java.util.concurrent.RejectedExecutionException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.core.task.TaskExecutor;
import org.springframework.dao.DataAccessException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.ObjectMapper;

/** 数据提交后先唤醒本实例，再异步发布 Redis 跨实例信号。 */
@Component
public class NotificationRealtimePublisher {

    private static final Logger log = LoggerFactory.getLogger(NotificationRealtimePublisher.class);
    private final NotificationSseHub sseHub;
    private final StringRedisTemplate redisTemplate;
    private final ObjectMapper objectMapper;
    private final NotificationRealtimeInstance instance;
    private final TaskExecutor executor;

    public NotificationRealtimePublisher(
            NotificationSseHub sseHub,
            StringRedisTemplate redisTemplate,
            ObjectMapper objectMapper,
            NotificationRealtimeInstance instance,
            @Qualifier("notificationRealtimeExecutor") TaskExecutor executor
    ) {
        this.sseHub = sseHub;
        this.redisTemplate = redisTemplate;
        this.objectMapper = objectMapper;
        this.instance = instance;
        this.executor = executor;
    }

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
    public void afterNotificationCreated(NotificationCreatedEvent event) {
        NotificationRealtimeSignal signal = new NotificationRealtimeSignal(
                event.userId(), event.notificationId(), instance.id(), event.occurredAt()
        );
        sseHub.publish(signal);
        try {
            executor.execute(() -> publishRedis(signal));
        } catch (RejectedExecutionException exception) {
            log.warn("business_action=notification_realtime_publish_dropped notificationId={} reason=queue_full",
                    event.notificationId());
        }
    }

    private void publishRedis(NotificationRealtimeSignal signal) {
        try {
            redisTemplate.convertAndSend(
                    NotificationRealtimeConfig.CHANNEL,
                    objectMapper.writeValueAsString(signal)
            );
        } catch (DataAccessException | JacksonException exception) {
            // MySQL 通知已经提交，Redis 故障只影响即时性，客户端轮询会补偿。
            log.warn("business_action=notification_realtime_publish_failed notificationId={} errorType={}",
                    signal.notificationId(), exception.getClass().getSimpleName());
        }
    }
}

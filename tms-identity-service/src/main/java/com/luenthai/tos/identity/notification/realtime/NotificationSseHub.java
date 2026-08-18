package com.luenthai.tos.identity.notification.realtime;

import java.io.IOException;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

/** 当前实例的有界 SSE 连接注册表。 */
@Component
public class NotificationSseHub {

    private static final Logger log = LoggerFactory.getLogger(NotificationSseHub.class);
    private static final int MAXIMUM_CONNECTIONS_PER_USER = 5;
    private static final long EMITTER_TIMEOUT_MILLIS = Duration.ofMinutes(30).toMillis();
    private final ConcurrentHashMap<String, ConcurrentHashMap<String, SseEmitter>> emitters =
            new ConcurrentHashMap<>();

    public SseEmitter subscribe(String userId) {
        ConcurrentHashMap<String, SseEmitter> userEmitters = emitters.computeIfAbsent(
                userId, ignored -> new ConcurrentHashMap<>()
        );
        if (userEmitters.size() >= MAXIMUM_CONNECTIONS_PER_USER) {
            userEmitters.entrySet().stream().findFirst().ifPresent(entry -> {
                userEmitters.remove(entry.getKey());
                entry.getValue().complete();
            });
        }
        String connectionId = UUID.randomUUID().toString();
        SseEmitter emitter = new SseEmitter(EMITTER_TIMEOUT_MILLIS);
        userEmitters.put(connectionId, emitter);
        emitter.onCompletion(() -> remove(userId, connectionId));
        emitter.onTimeout(() -> remove(userId, connectionId));
        emitter.onError(ignored -> remove(userId, connectionId));
        try {
            emitter.send(SseEmitter.event().name("ready").data(Map.of("connected", true)));
        } catch (IOException exception) {
            remove(userId, connectionId);
            emitter.completeWithError(exception);
        }
        return emitter;
    }

    public void publish(NotificationRealtimeSignal signal) {
        ConcurrentHashMap<String, SseEmitter> userEmitters = emitters.get(signal.userId());
        if (userEmitters == null) {
            return;
        }
        userEmitters.forEach((connectionId, emitter) -> {
            try {
                emitter.send(SseEmitter.event().name("notification").data(Map.of(
                        "notificationId", signal.notificationId(),
                        "occurredAt", signal.occurredAt().toString()
                )));
            } catch (IOException | IllegalStateException exception) {
                remove(signal.userId(), connectionId);
            }
        });
    }

    @Scheduled(fixedDelay = 25_000L)
    public void heartbeat() {
        emitters.forEach((userId, userEmitters) -> userEmitters.forEach((connectionId, emitter) -> {
            try {
                emitter.send(SseEmitter.event().name("heartbeat").data(Map.of("at", Instant.now().toString())));
            } catch (IOException | IllegalStateException exception) {
                remove(userId, connectionId);
            }
        }));
    }

    private void remove(String userId, String connectionId) {
        ConcurrentHashMap<String, SseEmitter> userEmitters = emitters.get(userId);
        if (userEmitters == null) {
            return;
        }
        userEmitters.remove(connectionId);
        if (userEmitters.isEmpty()) {
            emitters.remove(userId, userEmitters);
        }
        log.debug("notification SSE disconnected userId={} connectionId={}", userId, connectionId);
    }
}

package com.luenthai.tos.identity.notification.service;

import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.notification.dto.PersonalNotificationFeedResponse;
import com.luenthai.tos.identity.notification.dto.PersonalNotificationResponse;
import com.luenthai.tos.identity.notification.mapper.PersonalNotificationMapper;
import com.luenthai.tos.identity.notification.model.PersonalNotificationRecord;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.Base64;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 当前主体个人通知的只读用例，查询归属始终来自认证上下文。
 */
@Service
public class PersonalNotificationQueryService {

    public static final int MAXIMUM_FEED_LIMIT = 50;

    private final PersonalNotificationMapper notificationMapper;

    public PersonalNotificationQueryService(PersonalNotificationMapper notificationMapper) {
        this.notificationMapper = notificationMapper;
    }

    /**
     * 返回当前用户的一页通知和未读总数，游标只表达稳定排序边界，不包含用户归属。
     */
    @Transactional(readOnly = true, timeout = 5)
    public PersonalNotificationFeedResponse feed(
            IdentityPrincipal principal,
            boolean unreadOnly,
            int limit,
            String cursor
    ) {
        if (limit < 1 || limit > MAXIMUM_FEED_LIMIT) {
            throw new BusinessException(
                    HttpStatus.BAD_REQUEST,
                    ErrorCode.VALIDATION_FAILED,
                    "通知条数必须在 1 至 50 之间"
            );
        }
        FeedCursor decodedCursor = decodeCursor(cursor);
        List<PersonalNotificationRecord> records = notificationMapper.selectFeed(
                principal.tenantId(), principal.userId(), unreadOnly,
                decodedCursor.occurredAt(), decodedCursor.notificationId(), limit + 1
        );
        boolean hasMore = records.size() > limit;
        List<PersonalNotificationRecord> visibleRecords = hasMore
                ? records.subList(0, limit)
                : records;
        List<PersonalNotificationResponse> items = visibleRecords.stream().map(this::toResponse).toList();
        String nextCursor = hasMore ? encodeCursor(visibleRecords.getLast()) : null;
        int unreadCount = notificationMapper.countUnread(principal.tenantId(), principal.userId());
        return new PersonalNotificationFeedResponse(items, unreadCount, hasMore, nextCursor);
    }

    private FeedCursor decodeCursor(String cursor) {
        if (cursor == null || cursor.isBlank()) {
            return new FeedCursor(null, null);
        }
        if (cursor.length() > 512) {
            throw invalidCursor();
        }
        try {
            String decoded = new String(
                    Base64.getUrlDecoder().decode(cursor.trim()),
                    StandardCharsets.UTF_8
            );
            String[] parts = decoded.split("\\|", -1);
            if (parts.length != 2) {
                throw invalidCursor();
            }
            Instant occurredAt = Instant.parse(parts[0]);
            String notificationId = UUID.fromString(parts[1]).toString();
            return new FeedCursor(occurredAt, notificationId);
        } catch (IllegalArgumentException | DateTimeParseException exception) {
            throw invalidCursor();
        }
    }

    private String encodeCursor(PersonalNotificationRecord record) {
        String value = record.getOccurredAt() + "|" + record.getNotificationId();
        return Base64.getUrlEncoder().withoutPadding()
                .encodeToString(value.getBytes(StandardCharsets.UTF_8));
    }

    private BusinessException invalidCursor() {
        return new BusinessException(
                HttpStatus.BAD_REQUEST,
                ErrorCode.VALIDATION_FAILED,
                "通知游标无效"
        );
    }

    private PersonalNotificationResponse toResponse(PersonalNotificationRecord record) {
        return new PersonalNotificationResponse(
                record.getNotificationId(), record.getCategory(), record.getSeverity(),
                record.getTitle(), record.getMessage(), record.getActionPath(),
                record.getSourceType(), record.getSourceId(), record.getOccurredAt(), record.getReadAt()
        );
    }

    private record FeedCursor(Instant occurredAt, String notificationId) {
    }
}

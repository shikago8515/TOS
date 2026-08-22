package com.luenthai.tos.identity.audit.service;

import com.luenthai.tos.identity.audit.mapper.AuditMapper;
import com.luenthai.tos.identity.audit.model.AuditContext;
import com.luenthai.tos.identity.audit.model.AuditRecord;
import java.util.UUID;
import org.springframework.stereotype.Service;

/**
 * 追加写安全审计服务，主动截断控制字符以保护日志与数据库边界。
 */
@Service
public class AuditService {

    private final AuditMapper auditMapper;

    public AuditService(AuditMapper auditMapper) {
        this.auditMapper = auditMapper;
    }

    /**
     * 在调用方事务中追加审计事实，不保存密码、验证码、会话或 Cookie。
     */
    public void append(
            String actorUserId,
            String actorUsername,
            String tenantId,
            String actionCode,
            String resourceType,
            String resourceId,
            String resultCode,
            AuditContext context
    ) {
        AuditRecord record = new AuditRecord();
        record.setAuditId(UUID.randomUUID().toString());
        record.setActorUserId(blankToNull(actorUserId));
        record.setActorUsername(clean(actorUsername, 64));
        record.setTenantId(blankToNull(tenantId));
        record.setActionCode(clean(actionCode, 96));
        record.setResourceType(clean(resourceType, 64));
        record.setResourceId(clean(resourceId, 128));
        record.setResultCode(clean(resultCode, 32));
        record.setSourceIp(clean(context == null ? "" : context.sourceIp(), 64));
        record.setUserAgent(clean(context == null ? "" : context.userAgent(), 255));
        record.setTraceId(clean(context == null ? "" : context.traceId(), 64));
        auditMapper.insert(record);
    }

    private String blankToNull(String value) {
        String cleaned = clean(value, 64);
        return cleaned.isBlank() ? null : cleaned;
    }

    private String clean(String value, int maximumLength) {
        String cleaned = String.valueOf(value == null ? "" : value)
                .replaceAll("[\\r\\n\\t\\p{Cntrl}]", " ")
                .trim();
        return cleaned.length() <= maximumLength ? cleaned : cleaned.substring(0, maximumLength);
    }
}

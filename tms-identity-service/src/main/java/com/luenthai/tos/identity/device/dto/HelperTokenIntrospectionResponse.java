package com.luenthai.tos.identity.device.dto;

import java.time.Instant;
import java.util.List;

/** Helper Token 的最小可信身份范围；inactive 响应不披露主体信息。 */
public record HelperTokenIntrospectionResponse(
        boolean active,
        String tenantId,
        String userId,
        String username,
        String bindingId,
        String deviceId,
        List<String> scopes,
        Instant expiresAt
) {

    public static HelperTokenIntrospectionResponse inactive() {
        return new HelperTokenIntrospectionResponse(false, null, null, null, null, null, List.of(), null);
    }
}

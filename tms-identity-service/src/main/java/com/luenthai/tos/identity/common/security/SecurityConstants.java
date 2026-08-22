package com.luenthai.tos.identity.common.security;

/**
 * HTTP 安全边缘内部使用的稳定属性名，避免不同过滤器以魔法字符串耦合。
 */
public final class SecurityConstants {

    public static final String RAW_SESSION_TOKEN = SecurityConstants.class.getName() + ".rawSessionToken";
    public static final String SESSION_CHANNEL = SecurityConstants.class.getName() + ".sessionChannel";
    public static final String CURRENT_SESSION_ID = SecurityConstants.class.getName() + ".currentSessionId";
    public static final String AUTHENTICATED_ELECTRON_BEARER =
            SecurityConstants.class.getName() + ".authenticatedElectronBearer";

    private SecurityConstants() {
    }
}

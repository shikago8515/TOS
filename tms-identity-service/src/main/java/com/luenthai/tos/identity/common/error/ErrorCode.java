package com.luenthai.tos.identity.common.error;

/**
 * 对外错误码集合，避免客户端依赖中文文案判断流程。
 */
public final class ErrorCode {

    public static final String VALIDATION_FAILED = "VALIDATION_FAILED";
    public static final String AUTHENTICATION_REQUIRED = "AUTHENTICATION_REQUIRED";
    public static final String ACCESS_DENIED = "ACCESS_DENIED";
    public static final String CSRF_TOKEN_INVALID = "CSRF_TOKEN_INVALID";
    public static final String INVALID_CREDENTIALS = "INVALID_CREDENTIALS";
    public static final String ACCOUNT_DISABLED = "ACCOUNT_DISABLED";
    public static final String ACCOUNT_LOCKED = "ACCOUNT_LOCKED";
    public static final String PASSWORD_CHANGE_REQUIRED = "PASSWORD_CHANGE_REQUIRED";
    public static final String RESOURCE_NOT_FOUND = "RESOURCE_NOT_FOUND";
    public static final String RESOURCE_CONFLICT = "RESOURCE_CONFLICT";
    public static final String OPTIMISTIC_LOCK_CONFLICT = "OPTIMISTIC_LOCK_CONFLICT";
    public static final String TENANT_ROLE_MISMATCH = "TENANT_ROLE_MISMATCH";
    public static final String TENANT_DELETE_PROTECTED = "TENANT_DELETE_PROTECTED";
    public static final String TENANT_NOT_EMPTY = "TENANT_NOT_EMPTY";
    public static final String LAST_ADMIN_PROTECTED = "LAST_ADMIN_PROTECTED";
    public static final String SELF_DISABLE_FORBIDDEN = "SELF_DISABLE_FORBIDDEN";
    public static final String CURRENT_SESSION_PROTECTED = "CURRENT_SESSION_PROTECTED";
    public static final String GATEWAY_AUTH_FAILED = "GATEWAY_AUTH_FAILED";
    public static final String REGISTRATION_DISABLED = "REGISTRATION_DISABLED";
    public static final String VERIFICATION_CODE_INVALID = "VERIFICATION_CODE_INVALID";
    public static final String VERIFICATION_UNAVAILABLE = "VERIFICATION_UNAVAILABLE";
    public static final String RATE_LIMITED = "RATE_LIMITED";
    public static final String CONFIGURATION_INVALID = "CONFIGURATION_INVALID";
    public static final String CLOUD_DRIVE_SSO_AUTH_FAILED = "CLOUD_DRIVE_SSO_AUTH_FAILED";
    public static final String CLOUD_DRIVE_SSO_TICKET_INVALID = "CLOUD_DRIVE_SSO_TICKET_INVALID";
    public static final String CLOUD_DRIVE_SSO_UNAVAILABLE = "CLOUD_DRIVE_SSO_UNAVAILABLE";
    public static final String NOTIFICATION_INGRESS_AUTH_FAILED = "NOTIFICATION_INGRESS_AUTH_FAILED";
    public static final String NOTIFICATION_INGRESS_UNAVAILABLE = "NOTIFICATION_INGRESS_UNAVAILABLE";
    public static final String INSIGHT_UNAVAILABLE = "INSIGHT_UNAVAILABLE";
    public static final String DEVICE_KEY_INVALID = "DEVICE_KEY_INVALID";
    public static final String DEVICE_CHALLENGE_INVALID = "DEVICE_CHALLENGE_INVALID";
    public static final String DEVICE_REVOKED = "DEVICE_REVOKED";
    public static final String DEVICE_BINDING_REVOKED = "DEVICE_BINDING_REVOKED";
    public static final String DEVICE_BINDING_LIMIT_REACHED = "DEVICE_BINDING_LIMIT_REACHED";
    public static final String DEVICE_PAIRING_INVALID = "DEVICE_PAIRING_INVALID";
    public static final String HELPER_TOKEN_INVALID = "HELPER_TOKEN_INVALID";
    public static final String AVATAR_FORMAT_INVALID = "AVATAR_FORMAT_INVALID";
    public static final String AVATAR_TOO_LARGE = "AVATAR_TOO_LARGE";
    public static final String AVATAR_NOT_FOUND = "AVATAR_NOT_FOUND";
    public static final String AVATAR_STORAGE_CONFIGURATION_INVALID = "AVATAR_STORAGE_CONFIGURATION_INVALID";
    public static final String AVATAR_STORAGE_AUTH_FAILED = "AVATAR_STORAGE_AUTH_FAILED";
    public static final String AVATAR_STORAGE_BUCKET_MISSING = "AVATAR_STORAGE_BUCKET_MISSING";
    public static final String AVATAR_STORAGE_UNAVAILABLE = "AVATAR_STORAGE_UNAVAILABLE";
    public static final String INTERNAL_ERROR = "INTERNAL_ERROR";

    private ErrorCode() {
    }
}

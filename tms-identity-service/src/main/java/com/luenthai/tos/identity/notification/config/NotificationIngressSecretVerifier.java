package com.luenthai.tos.identity.notification.config;

import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;

/** 以常量时间比较内部通知入口密钥。 */
@Component
public class NotificationIngressSecretVerifier {

    private static final int MINIMUM_SECRET_LENGTH = 32;
    private final NotificationIngressProperties properties;

    public NotificationIngressSecretVerifier(NotificationIngressProperties properties) {
        this.properties = properties;
    }

    public void verify(String suppliedSecret) {
        String expected = properties.secret() == null ? "" : properties.secret().trim();
        if (expected.length() < MINIMUM_SECRET_LENGTH) {
            throw new BusinessException(
                    HttpStatus.SERVICE_UNAVAILABLE,
                    ErrorCode.NOTIFICATION_INGRESS_UNAVAILABLE,
                    "通知事件入口尚未配置"
            );
        }
        byte[] expectedBytes = expected.getBytes(StandardCharsets.UTF_8);
        byte[] suppliedBytes = String.valueOf(suppliedSecret == null ? "" : suppliedSecret)
                .getBytes(StandardCharsets.UTF_8);
        if (!MessageDigest.isEqual(expectedBytes, suppliedBytes)) {
            throw new BusinessException(
                    HttpStatus.FORBIDDEN,
                    ErrorCode.NOTIFICATION_INGRESS_AUTH_FAILED,
                    "通知事件入口鉴权失败"
            );
        }
    }
}

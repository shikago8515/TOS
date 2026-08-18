package com.luenthai.tos.identity.common.config;

import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * TOS 到共享云盘的一次性身份票据配置。
 *
 * @param secret 共享云盘桥接服务调用兑换接口的服务间秘密
 * @param ticketTtl 一次性票据有效期
 */
@ConfigurationProperties(prefix = "identity.cloud-drive-sso")
public record CloudDriveSsoProperties(String secret, Duration ticketTtl) {
}

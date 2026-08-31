package com.luenthai.tos.identity.device.config;

import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * 可信设备授权、签名挑战和短期 Helper Token 的非敏感部署参数。
 *
 * @param challengeTtl 一次性签名挑战有效期
 * @param pairingTtl Web 设备码配对有效期
 * @param helperTokenTtl Helper Token 有效期
 * @param pairingPollInterval 设备码轮询建议间隔
 * @param verificationUri Web 用户确认设备配对的相对或绝对地址
 * @param introspectionSecret Identity 与 TMS 后端之间的专用 introspection 共享秘密
 * @param challengeHistoryRetention 已消费或过期挑战和配对的保留时间
 * @param helperTokenHistoryRetention 已撤销或过期 Helper Token 的保留时间
 * @param cleanupBatchSize 每轮定时清理的单表最大行数
 */
@ConfigurationProperties(prefix = "identity.device")
public record DeviceIdentityProperties(
        Duration challengeTtl,
        Duration pairingTtl,
        Duration helperTokenTtl,
        Duration pairingPollInterval,
        String verificationUri,
        String introspectionSecret,
        Duration challengeHistoryRetention,
        Duration helperTokenHistoryRetention,
        int cleanupBatchSize
) {
}

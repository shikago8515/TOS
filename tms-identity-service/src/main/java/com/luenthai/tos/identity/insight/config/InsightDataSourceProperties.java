package com.luenthai.tos.identity.insight.config;

import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * 首页洞察只读库配置。该连接与身份库物理隔离，只允许查询 TOS 运行摘要表。
 *
 * @param url TOS 摘要库 JDBC 地址
 * @param username 只读账号
 * @param password 只读账号密码
 * @param maximumPoolSize 最大连接数
 * @param minimumIdle 最小空闲连接数
 * @param connectionTimeout 获取连接超时
 * @param validationTimeout 连接校验超时
 * @param tenantIsolationEnabled 是否强制按当前登录租户过滤
 */
@ConfigurationProperties(prefix = "tos.insight.datasource")
public record InsightDataSourceProperties(
        String url,
        String username,
        String password,
        int maximumPoolSize,
        int minimumIdle,
        Duration connectionTimeout,
        Duration validationTimeout,
        boolean tenantIsolationEnabled
) {

    /** 规范化连接池边界，避免错误环境变量产生无界资源。 */
    public InsightDataSourceProperties {
        url = url == null ? "" : url.trim();
        username = username == null ? "" : username.trim();
        password = password == null ? "" : password;
        maximumPoolSize = Math.max(1, Math.min(maximumPoolSize, 20));
        minimumIdle = Math.max(0, Math.min(minimumIdle, maximumPoolSize));
        connectionTimeout = boundedDuration(connectionTimeout, Duration.ofSeconds(1), Duration.ofSeconds(15));
        validationTimeout = boundedDuration(validationTimeout, Duration.ofMillis(500), connectionTimeout);
    }

    private static Duration boundedDuration(Duration value, Duration minimum, Duration maximum) {
        Duration candidate = value == null ? minimum : value;
        if (candidate.compareTo(minimum) < 0) {
            return minimum;
        }
        if (candidate.compareTo(maximum) > 0) {
            return maximum;
        }
        return candidate;
    }
}

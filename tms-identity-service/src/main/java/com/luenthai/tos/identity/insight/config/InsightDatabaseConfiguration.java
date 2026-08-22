package com.luenthai.tos.identity.insight.config;

import java.time.Clock;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcOperations;

/**
 * 首页洞察数据库基础设施。身份库与 TOS 摘要库不共享账号、迁移或事务。
 */
@Configuration
@EnableConfigurationProperties(InsightDataSourceProperties.class)
public class InsightDatabaseConfiguration {

    /** 统一使用 UTC 时钟，页面展示时再由前端转换为本地时区。 */
    @Bean
    public Clock insightClock() {
        return Clock.systemUTC();
    }

    /** 创建独立只读连接池。 */
    @Bean(destroyMethod = "close")
    public InsightJdbcAccess insightJdbcAccess(InsightDataSourceProperties properties) {
        return new InsightJdbcAccess(properties);
    }

    /** 暴露给 insight Mapper 的命名参数查询接口。 */
    @Bean("insightJdbcOperations")
    public NamedParameterJdbcOperations insightJdbcOperations(InsightJdbcAccess access) {
        return access.operations();
    }

    /** 创建不影响身份库默认事务管理器的只读事务执行器。 */
    @Bean
    public InsightReadTransactionExecutor insightReadTransactionExecutor(InsightJdbcAccess access) {
        return new InsightReadTransactionExecutor(access);
    }
}

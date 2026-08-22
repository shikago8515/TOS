package com.luenthai.tos.identity.insight.config;

import com.zaxxer.hikari.HikariConfig;
import com.zaxxer.hikari.HikariDataSource;
import javax.sql.DataSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcOperations;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;

/**
 * 持有首页洞察专用只读连接池；不注册为主 DataSource，避免身份库 Flyway 或 MyBatis 误用。
 */
public final class InsightJdbcAccess implements AutoCloseable {

    private final HikariDataSource dataSource;
    private final NamedParameterJdbcOperations operations;

    /** 创建有界、只读且使用 UTC 会话的摘要库连接池。 */
    public InsightJdbcAccess(InsightDataSourceProperties properties) {
        HikariConfig config = new HikariConfig();
        config.setPoolName("tos-insight-read-pool");
        config.setJdbcUrl(properties.url());
        config.setUsername(properties.username());
        config.setPassword(properties.password());
        config.setReadOnly(true);
        config.setAutoCommit(true);
        config.setMaximumPoolSize(properties.maximumPoolSize());
        config.setMinimumIdle(properties.minimumIdle());
        config.setConnectionTimeout(properties.connectionTimeout().toMillis());
        config.setValidationTimeout(properties.validationTimeout().toMillis());
        config.setConnectionInitSql("SET time_zone = '+00:00'");
        // 服务可先启动并暴露健康信息；真正查询失败时由 insight Service 返回稳定 503。
        config.setInitializationFailTimeout(-1L);
        dataSource = new HikariDataSource(config);
        operations = new NamedParameterJdbcTemplate(dataSource);
    }

    /** 返回仅供 insight Mapper 使用的命名参数 JDBC 操作。 */
    public NamedParameterJdbcOperations operations() {
        return operations;
    }

    /** 返回同一连接池，供 Service 层只读事务执行器建立事务边界。 */
    public DataSource dataSource() {
        return dataSource;
    }

    /** 优雅关闭独立连接池。 */
    @Override
    public void close() {
        dataSource.close();
    }
}

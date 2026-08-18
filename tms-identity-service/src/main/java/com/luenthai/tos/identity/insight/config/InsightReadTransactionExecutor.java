package com.luenthai.tos.identity.insight.config;

import java.util.Objects;
import java.util.function.Supplier;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 在独立摘要库上执行有界只读事务，不替换身份库默认事务管理器。
 */
public final class InsightReadTransactionExecutor {

    private final TransactionTemplate transactionTemplate;

    /** 使用同一只读连接池建立八秒查询事务。 */
    public InsightReadTransactionExecutor(InsightJdbcAccess access) {
        DataSourceTransactionManager manager = new DataSourceTransactionManager(access.dataSource());
        transactionTemplate = new TransactionTemplate(manager);
        transactionTemplate.setReadOnly(true);
        transactionTemplate.setTimeout(8);
    }

    /**
     * 执行一次首页查询用例；事务内只允许数据库读取和纯内存组装。
     *
     * @param supplier 查询逻辑
     * @return 查询结果
     */
    public <T> T execute(Supplier<T> supplier) {
        Objects.requireNonNull(supplier, "supplier");
        return transactionTemplate.execute(status -> supplier.get());
    }
}

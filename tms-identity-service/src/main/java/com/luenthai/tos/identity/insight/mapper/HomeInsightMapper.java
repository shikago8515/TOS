package com.luenthai.tos.identity.insight.mapper;

import com.luenthai.tos.identity.insight.model.HomeModuleIdAliases;
import com.luenthai.tos.identity.insight.model.InsightRecords;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcOperations;
import org.springframework.stereotype.Repository;

/**
 * 直接查询 TOS MySQL 中的平台运行摘要；所有筛选值均使用命名绑定参数。
 */
@Repository
public class HomeInsightMapper {

    private static final String ACTIVITY_TIME = "COALESCE(ar.finished_at, ar.started_at, ar.created_at)";
    private static final String FAILED_STATUSES = "'failed', 'error', 'dead'";
    private static final String CANONICAL_MODULE_ID = HomeModuleIdAliases.sqlExpression("ar.module_id");
    private static final String EFFECTIVE_PERSON_ID =
            "COALESCE(NULLIF(tm.person_id, ''), ar.person_id)";
    private static final String ACTIVITY_FROM = """
            FROM tos_activity_records ar
            LEFT JOIN tos_modules tm
              ON tm.module_id = %s
            """.formatted(CANONICAL_MODULE_ID);

    private final NamedParameterJdbcOperations jdbc;

    public HomeInsightMapper(
            @Qualifier("insightJdbcOperations") NamedParameterJdbcOperations jdbc
    ) {
        this.jdbc = jdbc;
    }

    /**
     * 查询筛选范围内的顶层执行计数；普通租户只能读取自己的租户摘要。
     *
     * @param scope 服务端注入的数据范围
     * @return 聚合计数，无记录时各字段为零
     */
    public InsightRecords.Summary selectSummary(InsightRecords.QueryScope scope) {
        Query query = scopedQuery(scope);
        String sql = """
                SELECT COUNT(1) AS total,
                       COALESCE(SUM(CASE WHEN LOWER(ar.status) = 'success' THEN 1 ELSE 0 END), 0) AS success,
                       COALESCE(SUM(CASE WHEN LOWER(ar.status) IN (%s) THEN 1 ELSE 0 END), 0) AS failed,
                       COALESCE(SUM(CASE WHEN LOWER(ar.status) = 'running' THEN 1 ELSE 0 END), 0) AS running,
                       COALESCE(SUM(CASE
                           WHEN LOWER(ar.status) = 'success'
                             OR LOWER(ar.status) IN (%s)
                             OR LOWER(ar.status) = 'running'
                           THEN 0 ELSE 1 END), 0) AS pending,
                       COUNT(DISTINCT CASE
                           WHEN %s <> 'general-tools' THEN %s ELSE NULL END) AS active_people,
                       COUNT(DISTINCT %s) AS active_modules
                %s
                %s
                """.formatted(
                FAILED_STATUSES,
                FAILED_STATUSES,
                EFFECTIVE_PERSON_ID,
                EFFECTIVE_PERSON_ID,
                CANONICAL_MODULE_ID,
                ACTIVITY_FROM,
                query.whereClause()
        );
        return jdbc.queryForObject(sql, query.parameters(), (resultSet, rowNumber) -> new InsightRecords.Summary(
                resultSet.getLong("total"),
                resultSet.getLong("success"),
                resultSet.getLong("failed"),
                resultSet.getLong("running"),
                resultSet.getLong("pending"),
                resultSet.getLong("active_people"),
                resultSet.getLong("active_modules")
        ));
    }

    /**
     * 按北京时间自然日查询趋势计数，最多产生日期范围内的日级结果。
     *
     * @param scope 服务端注入的数据范围
     * @return 按日期升序的聚合结果
     */
    public List<InsightRecords.DailyAggregate> selectDailyAggregates(InsightRecords.QueryScope scope) {
        Query query = scopedQuery(scope);
        String sql = """
                SELECT DATE(DATE_ADD(%s, INTERVAL 8 HOUR)) AS activity_day,
                       COUNT(1) AS total,
                       COALESCE(SUM(CASE WHEN LOWER(ar.status) = 'success' THEN 1 ELSE 0 END), 0) AS success,
                       COALESCE(SUM(CASE WHEN LOWER(ar.status) IN (%s) THEN 1 ELSE 0 END), 0) AS failed,
                       COALESCE(SUM(CASE WHEN LOWER(ar.status) <> 'success' THEN 1 ELSE 0 END), 0) AS attention
                %s
                %s
                GROUP BY activity_day
                ORDER BY activity_day ASC
                """.formatted(ACTIVITY_TIME, FAILED_STATUSES, ACTIVITY_FROM, query.whereClause());
        return jdbc.query(sql, query.parameters(), (resultSet, rowNumber) -> new InsightRecords.DailyAggregate(
                resultSet.getDate("activity_day").toLocalDate(),
                resultSet.getLong("total"),
                resultSet.getLong("success"),
                resultSet.getLong("failed"),
                resultSet.getLong("attention")
        ));
    }

    /**
     * 按模块查询执行次数、成功率基础计数与耗时，不加载结果正文和文件信息。
     *
     * @param scope 服务端注入的数据范围
     * @return 按执行次数、失败数和最近时间稳定排序的模块聚合
     */
    public List<InsightRecords.ModuleAggregate> selectModuleAggregates(InsightRecords.QueryScope scope) {
        Query query = scopedQuery(scope);
        String sql = """
                SELECT %s AS module_id,
                       COALESCE(NULLIF(MAX(tm.module_name), ''), NULLIF(MAX(ar.activity_name), ''), MAX(%s))
                           AS module_name,
                       COALESCE(NULLIF(MAX(tm.module_name_en), ''), NULLIF(MAX(tm.module_name), ''),
                                NULLIF(MAX(ar.activity_name), ''), MAX(%s)) AS module_name_en,
                       %s AS person_id,
                       COALESCE(NULLIF(MAX(tp.person_name), ''), MAX(%s)) AS person_name,
                       COALESCE(NULLIF(MAX(tp.person_name_en), ''), NULLIF(MAX(tp.person_name), ''), MAX(%s))
                           AS person_name_en,
                       COALESCE(NULLIF(MAX(tm.page_path), ''), '/') AS page_path,
                       COUNT(1) AS total,
                       COALESCE(SUM(CASE WHEN LOWER(ar.status) = 'success' THEN 1 ELSE 0 END), 0) AS success,
                       COALESCE(SUM(CASE WHEN LOWER(ar.status) IN (%s) THEN 1 ELSE 0 END), 0) AS failed,
                       COALESCE(SUM(CASE WHEN LOWER(ar.status) = 'running' THEN 1 ELSE 0 END), 0) AS running,
                       COALESCE(SUM(CASE
                           WHEN LOWER(ar.status) = 'success'
                             OR LOWER(ar.status) IN (%s)
                             OR LOWER(ar.status) = 'running'
                           THEN 0 ELSE 1 END), 0) AS pending,
                       ROUND(AVG(ar.duration_ms)) AS average_duration_ms,
                       MAX(%s) AS last_created_at
                %s
                LEFT JOIN tos_people tp ON tp.person_id = %s
                %s
                GROUP BY %s, %s
                ORDER BY total DESC, failed DESC, last_created_at DESC, module_id ASC
                """.formatted(
                CANONICAL_MODULE_ID,
                CANONICAL_MODULE_ID,
                CANONICAL_MODULE_ID,
                EFFECTIVE_PERSON_ID,
                EFFECTIVE_PERSON_ID,
                EFFECTIVE_PERSON_ID,
                FAILED_STATUSES,
                FAILED_STATUSES,
                ACTIVITY_TIME,
                ACTIVITY_FROM,
                EFFECTIVE_PERSON_ID,
                query.whereClause(),
                CANONICAL_MODULE_ID,
                EFFECTIVE_PERSON_ID
        );
        return jdbc.query(sql, query.parameters(), (resultSet, rowNumber) -> new InsightRecords.ModuleAggregate(
                resultSet.getString("module_id"),
                resultSet.getString("module_name"),
                resultSet.getString("module_name_en"),
                resultSet.getString("person_id"),
                resultSet.getString("person_name"),
                resultSet.getString("person_name_en"),
                resultSet.getString("page_path"),
                resultSet.getLong("total"),
                resultSet.getLong("success"),
                resultSet.getLong("failed"),
                resultSet.getLong("running"),
                resultSet.getLong("pending"),
                nullableLong(resultSet, "average_duration_ms"),
                nullableInstant(resultSet, "last_created_at")
        ));
    }

    /**
     * 按负责人查询团队使用计数；人员目录由独立查询补齐零活动成员。
     *
     * @param scope 服务端注入的数据范围
     * @return 有活动人员的聚合结果
     */
    public List<InsightRecords.PersonAggregate> selectPersonAggregates(InsightRecords.QueryScope scope) {
        Query query = scopedQuery(scope);
        String sql = """
                SELECT %s AS person_id,
                       COUNT(1) AS total,
                       COALESCE(SUM(CASE WHEN LOWER(ar.status) = 'success' THEN 1 ELSE 0 END), 0) AS success,
                       COALESCE(SUM(CASE WHEN LOWER(ar.status) IN (%s) THEN 1 ELSE 0 END), 0) AS failed,
                       COALESCE(SUM(CASE WHEN LOWER(ar.status) = 'running' THEN 1 ELSE 0 END), 0) AS running,
                       COALESCE(SUM(CASE
                           WHEN LOWER(ar.status) = 'success'
                             OR LOWER(ar.status) IN (%s)
                             OR LOWER(ar.status) = 'running'
                           THEN 0 ELSE 1 END), 0) AS pending,
                       COUNT(DISTINCT DATE(DATE_ADD(%s, INTERVAL 8 HOUR))) AS active_days,
                       ROUND(AVG(ar.duration_ms)) AS average_duration_ms
                %s
                %s
                GROUP BY %s
                ORDER BY total DESC, person_id ASC
                """.formatted(
                EFFECTIVE_PERSON_ID,
                FAILED_STATUSES,
                FAILED_STATUSES,
                ACTIVITY_TIME,
                ACTIVITY_FROM,
                query.whereClause(),
                EFFECTIVE_PERSON_ID
        );
        return jdbc.query(sql, query.parameters(), (resultSet, rowNumber) -> new InsightRecords.PersonAggregate(
                resultSet.getString("person_id"),
                resultSet.getLong("total"),
                resultSet.getLong("success"),
                resultSet.getLong("failed"),
                resultSet.getLong("running"),
                resultSet.getLong("pending"),
                resultSet.getInt("active_days"),
                nullableLong(resultSet, "average_duration_ms")
        ));
    }

    /**
     * 查询启用人员目录及其模块数，目录本身不携带租户业务正文。
     *
     * @return 按目录排序的人员
     */
    public List<InsightRecords.CatalogPerson> selectCatalogPeople() {
        String sql = """
                SELECT p.person_id,
                       p.person_name,
                       p.person_name_en,
                       COUNT(m.module_id) AS available_modules,
                       COALESCE(NULLIF(SUBSTRING_INDEX(
                           GROUP_CONCAT(m.page_path ORDER BY m.sort_order ASC, m.module_id ASC SEPARATOR ','),
                           ',', 1
                       ), ''), '/') AS primary_path
                FROM tos_people p
                LEFT JOIN tos_modules m
                  ON m.person_id = p.person_id
                 AND m.is_active = 1
                WHERE p.is_active = 1
                GROUP BY p.person_id, p.person_name, p.person_name_en, p.sort_order
                ORDER BY p.sort_order ASC, p.person_id ASC
                """;
        return jdbc.query(sql, new MapSqlParameterSource(), (resultSet, rowNumber) ->
                new InsightRecords.CatalogPerson(
                        resultSet.getString("person_id"),
                        resultSet.getString("person_name"),
                        resultSet.getString("person_name_en"),
                        resultSet.getInt("available_modules"),
                        resultSet.getString("primary_path")
                ));
    }

    /**
     * 查询启用模块目录，供筛选和覆盖率分母使用。
     *
     * @return 按目录顺序排列的模块
     */
    public List<InsightRecords.CatalogModule> selectCatalogModules() {
        String sql = """
                SELECT module_id, person_id, module_name, module_name_en, page_path
                FROM tos_modules
                WHERE is_active = 1
                ORDER BY sort_order ASC, module_id ASC
                """;
        return jdbc.query(sql, new MapSqlParameterSource(), (resultSet, rowNumber) ->
                new InsightRecords.CatalogModule(
                        resultSet.getString("module_id"),
                        resultSet.getString("person_id"),
                        resultSet.getString("module_name"),
                        resultSet.getString("module_name_en"),
                        resultSet.getString("page_path")
                ));
    }

    /**
     * 有界查询 CSV 所需的最近活动摘要，不返回 message、result_json、metadata_json 或文件正文。
     *
     * @param scope 服务端注入的数据范围
     * @param limit 最大返回条数，不超过 1000
     * @return 最近活动摘要
     */
    public List<InsightRecords.ExportActivity> selectExportActivities(
            InsightRecords.QueryScope scope,
            int limit
    ) {
        Query query = scopedQuery(scope);
        query.parameters().addValue("limit", Math.max(1, Math.min(limit, 1000)));
        String sql = """
                SELECT ar.activity_id,
                       %s AS module_id,
                       COALESCE(NULLIF(tm.module_name, ''), NULLIF(ar.activity_name, ''), %s)
                           AS module_name,
                       COALESCE(NULLIF(tm.module_name_en, ''), NULLIF(tm.module_name, ''),
                                NULLIF(ar.activity_name, ''), %s) AS module_name_en,
                       %s AS person_id,
                       COALESCE(NULLIF(tp.person_name, ''), %s) AS person_name,
                       COALESCE(NULLIF(tp.person_name_en, ''), NULLIF(tp.person_name, ''), %s)
                           AS person_name_en,
                       COALESCE(NULLIF(tm.page_path, ''), '/') AS page_path,
                       CASE WHEN LOWER(ar.activity_type) = 'automation' THEN 'automation' ELSE 'local' END AS source,
                       CASE
                         WHEN LOWER(ar.status) = 'success' THEN 'success'
                         WHEN LOWER(ar.status) IN (%s) THEN 'failed'
                         WHEN LOWER(ar.status) = 'running' THEN 'running'
                         ELSE 'pending'
                       END AS normalized_status,
                       %s AS created_at,
                       ar.duration_ms
                %s
                LEFT JOIN tos_people tp ON tp.person_id = %s
                %s
                ORDER BY created_at DESC, ar.id DESC
                LIMIT :limit
                """.formatted(
                CANONICAL_MODULE_ID,
                CANONICAL_MODULE_ID,
                CANONICAL_MODULE_ID,
                EFFECTIVE_PERSON_ID,
                EFFECTIVE_PERSON_ID,
                EFFECTIVE_PERSON_ID,
                FAILED_STATUSES,
                ACTIVITY_TIME,
                ACTIVITY_FROM,
                EFFECTIVE_PERSON_ID,
                query.whereClause()
        );
        return jdbc.query(sql, query.parameters(), (resultSet, rowNumber) ->
                new InsightRecords.ExportActivity(
                        resultSet.getString("activity_id"),
                        resultSet.getString("module_id"),
                        resultSet.getString("module_name"),
                        resultSet.getString("module_name_en"),
                        resultSet.getString("person_id"),
                        resultSet.getString("person_name"),
                        resultSet.getString("person_name_en"),
                        resultSet.getString("page_path"),
                        resultSet.getString("source"),
                        resultSet.getString("normalized_status"),
                        nullableInstant(resultSet, "created_at"),
                        nullableLong(resultSet, "duration_ms")
                ));
    }

    private Query scopedQuery(InsightRecords.QueryScope scope) {
        MapSqlParameterSource parameters = new MapSqlParameterSource()
                .addValue("rangeStart", Timestamp.from(scope.rangeStart()))
                .addValue("rangeEnd", Timestamp.from(scope.rangeEnd()));
        StringBuilder where = new StringBuilder()
                .append("WHERE ").append(ACTIVITY_TIME).append(" >= :rangeStart ")
                .append("AND ").append(ACTIVITY_TIME).append(" < :rangeEnd ");
        if (scope.tenantIsolationEnabled()) {
            if (scope.includeLegacyUnscoped()) {
                where.append("AND (ar.tenant_id = :tenantId OR ar.tenant_id IS NULL) ");
            } else {
                where.append("AND ar.tenant_id = :tenantId ");
            }
            parameters.addValue("tenantId", scope.tenantId());
        }
        if (scope.personId() != null) {
            where.append("AND ").append(EFFECTIVE_PERSON_ID).append(" = :personId ");
            parameters.addValue("personId", scope.personId());
        }
        if (scope.moduleId() != null) {
            where.append("AND ").append(CANONICAL_MODULE_ID).append(" = :moduleId ");
            parameters.addValue("moduleId", HomeModuleIdAliases.canonicalize(scope.moduleId()));
        }
        return new Query(where.toString(), parameters);
    }

    private static Long nullableLong(ResultSet resultSet, String column) throws SQLException {
        long value = resultSet.getLong(column);
        return resultSet.wasNull() ? null : value;
    }

    private static Instant nullableInstant(ResultSet resultSet, String column) throws SQLException {
        Timestamp timestamp = resultSet.getTimestamp(column);
        return timestamp == null ? null : timestamp.toInstant();
    }

    private record Query(String whereClause, MapSqlParameterSource parameters) {
    }
}

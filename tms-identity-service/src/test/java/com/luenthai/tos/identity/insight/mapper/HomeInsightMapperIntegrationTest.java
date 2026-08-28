package com.luenthai.tos.identity.insight.mapper;

import static org.junit.jupiter.api.Assertions.assertEquals;

import com.luenthai.tos.identity.insight.model.InsightRecords;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.mysql.MySQLContainer;

/**
 * 首页洞察 SQL 在真实 MySQL 8.4 上的租户隔离、状态归一与目录关联测试。
 */
@Testcontainers(disabledWithoutDocker = true)
class HomeInsightMapperIntegrationTest {

    private static final String TENANT_A = "11111111-1111-1111-1111-111111111111";
    private static final String TENANT_B = "22222222-2222-2222-2222-222222222222";

    @Container
    static final MySQLContainer MYSQL = new MySQLContainer("mysql:8.4")
            .withDatabaseName("tos")
            .withUsername("tos_reader_test")
            .withPassword("integration-only");

    private static HomeInsightMapper mapper;

    @BeforeAll
    static void createFixture() {
        DriverManagerDataSource dataSource = new DriverManagerDataSource(
                MYSQL.getJdbcUrl(), MYSQL.getUsername(), MYSQL.getPassword()
        );
        JdbcTemplate jdbc = new JdbcTemplate(dataSource);
        jdbc.execute("""
                CREATE TABLE tos_people (
                  person_id VARCHAR(64) NOT NULL PRIMARY KEY,
                  person_name VARCHAR(96) NOT NULL,
                  person_name_en VARCHAR(96) NOT NULL DEFAULT '',
                  sort_order INT NOT NULL DEFAULT 100,
                  is_active TINYINT(1) NOT NULL DEFAULT 1
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
                """);
        jdbc.execute("""
                CREATE TABLE tos_modules (
                  module_id VARCHAR(128) NOT NULL PRIMARY KEY,
                  person_id VARCHAR(64) NOT NULL,
                  module_name VARCHAR(255) NOT NULL,
                  module_name_en VARCHAR(255) NOT NULL DEFAULT '',
                  page_path VARCHAR(255) NOT NULL DEFAULT '',
                  sort_order INT NOT NULL DEFAULT 100,
                  is_active TINYINT(1) NOT NULL DEFAULT 1
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
                """);
        jdbc.execute("""
                CREATE TABLE tos_activity_records (
                  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                  activity_id VARCHAR(128) NOT NULL,
                  tenant_id CHAR(36) NULL,
                  module_id VARCHAR(128) NOT NULL,
                  person_id VARCHAR(64) NOT NULL,
                  activity_type VARCHAR(64) NOT NULL DEFAULT 'excel',
                  activity_name VARCHAR(255) NOT NULL DEFAULT '',
                  status VARCHAR(32) NOT NULL DEFAULT 'pending',
                  duration_ms BIGINT UNSIGNED NOT NULL DEFAULT 0,
                  started_at DATETIME NULL,
                  finished_at DATETIME NULL,
                  created_at DATETIME NOT NULL,
                  UNIQUE KEY uq_activity_id (activity_id),
                  KEY idx_scope (tenant_id, created_at, id)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
                """);
        jdbc.update("INSERT INTO tos_people(person_id, person_name, person_name_en, sort_order) VALUES (?, ?, ?, ?)",
                "jessica", "Jessica", "Jessica", 1);
        jdbc.update("""
                INSERT INTO tos_modules(module_id, person_id, module_name, module_name_en, page_path, sort_order)
                VALUES (?, ?, ?, ?, ?, ?)
                """, "invoice-check", "jessica", "Invoice 核对", "Invoice check", "/jessica/invoice", 1);
        jdbc.update("""
                INSERT INTO tos_modules(module_id, person_id, module_name, module_name_en, page_path, sort_order)
                VALUES (?, ?, ?, ?, ?, ?)
                """, "jessca", "jessica", "Invoice 核对", "Invoice compare", "/jessca", 2);
        insertActivity(jdbc, "activity-a-success", TENANT_A, "success", "automation", "2026-08-11 03:00:00");
        insertActivity(jdbc, "activity-a-failed", TENANT_A, "error", "excel", "2026-08-11 04:00:00");
        insertActivity(jdbc, "activity-b-success", TENANT_B, "success", "automation", "2026-08-11 05:00:00");
        insertActivity(jdbc, "activity-legacy", null, "success", "excel", "2026-08-11 06:00:00");
        insertActivity(
                jdbc, "activity-jessca-canonical", TENANT_A, "jessca", "jessica",
                "success", "excel", "2026-08-15 03:00:00"
        );
        insertActivity(
                jdbc, "activity-jessca-alias", TENANT_A, "excel-jessca", "general-tools",
                "failed", "excel", "2026-08-15 04:00:00"
        );
        mapper = new HomeInsightMapper(new NamedParameterJdbcTemplate(dataSource));
    }

    @Test
    void isolatesTenantAndNormalizesRuntimeStatus() {
        InsightRecords.QueryScope scope = new InsightRecords.QueryScope(
                TENANT_A,
                true,
                false,
                Instant.parse("2026-08-10T00:00:00Z"),
                Instant.parse("2026-08-12T00:00:00Z"),
                null,
                null
        );

        InsightRecords.Summary summary = mapper.selectSummary(scope);
        List<InsightRecords.ModuleAggregate> modules = mapper.selectModuleAggregates(scope);
        List<InsightRecords.ExportActivity> activities = mapper.selectExportActivities(scope, 1000);

        assertEquals(2, summary.total());
        assertEquals(1, summary.success());
        assertEquals(1, summary.failed());
        assertEquals(1, summary.activePeople());
        assertEquals(1, modules.size());
        assertEquals(1, modules.getFirst().failed());
        assertEquals(List.of("failed", "success"), activities.stream().map(InsightRecords.ExportActivity::status).toList());
        assertEquals(List.of("local", "automation"), activities.stream().map(InsightRecords.ExportActivity::source).toList());
    }

    @Test
    void bindsFilterValuesInsteadOfConcatenatingSql() {
        InsightRecords.QueryScope scope = new InsightRecords.QueryScope(
                TENANT_A,
                true,
                false,
                Instant.parse("2026-08-10T00:00:00Z"),
                Instant.parse("2026-08-12T00:00:00Z"),
                null,
                "invoice-check' OR 1=1 --"
        );

        assertEquals(0, mapper.selectSummary(scope).total());
    }

    @Test
    void canonicalizesHistoryAliasesAcrossFiltersAggregatesAndExports() {
        InsightRecords.QueryScope scope = new InsightRecords.QueryScope(
                TENANT_A,
                true,
                false,
                Instant.parse("2026-08-14T00:00:00Z"),
                Instant.parse("2026-08-16T00:00:00Z"),
                "jessica",
                "jessca"
        );

        InsightRecords.Summary summary = mapper.selectSummary(scope);
        List<InsightRecords.ModuleAggregate> modules = mapper.selectModuleAggregates(scope);
        List<InsightRecords.ExportActivity> activities = mapper.selectExportActivities(scope, 1000);

        assertEquals(2, summary.total());
        assertEquals(1, summary.activePeople());
        assertEquals(1, summary.activeModules());
        assertEquals(1, modules.size());
        assertEquals("jessca", modules.getFirst().moduleId());
        assertEquals("jessica", modules.getFirst().personId());
        assertEquals(2, modules.getFirst().total());
        assertEquals(List.of("jessca", "jessca"), activities.stream()
                .map(InsightRecords.ExportActivity::moduleId).toList());
        assertEquals(List.of("jessica", "jessica"), activities.stream()
                .map(InsightRecords.ExportActivity::personId).toList());

        InsightRecords.QueryScope aliasFilter = new InsightRecords.QueryScope(
                TENANT_A,
                true,
                false,
                scope.rangeStart(),
                scope.rangeEnd(),
                null,
                "excel-jessca"
        );
        assertEquals(2, mapper.selectSummary(aliasFilter).total());
    }

    @Test
    void platformAdminScopeIncludesOnlyCurrentTenantAndLegacyUnscopedRows() {
        InsightRecords.QueryScope scope = new InsightRecords.QueryScope(
                TENANT_A,
                true,
                true,
                Instant.parse("2026-08-10T00:00:00Z"),
                Instant.parse("2026-08-12T00:00:00Z"),
                null,
                null
        );

        InsightRecords.Summary summary = mapper.selectSummary(scope);

        assertEquals(3, summary.total());
        assertEquals(2, summary.success());
        assertEquals(1, summary.failed());
    }

    private static void insertActivity(
            JdbcTemplate jdbc,
            String activityId,
            String tenantId,
            String status,
            String activityType,
            String createdAt
    ) {
        jdbc.update("""
                INSERT INTO tos_activity_records(
                  activity_id, tenant_id, module_id, person_id, activity_type, activity_name,
                  status, duration_ms, started_at, finished_at, created_at
                ) VALUES (?, ?, 'invoice-check', 'jessica', ?, 'Invoice 核对', ?, 1200, ?, ?, ?)
                """, activityId, tenantId, activityType, status, createdAt, createdAt, createdAt);
    }

    private static void insertActivity(
            JdbcTemplate jdbc,
            String activityId,
            String tenantId,
            String moduleId,
            String personId,
            String status,
            String activityType,
            String createdAt
    ) {
        jdbc.update("""
                INSERT INTO tos_activity_records(
                  activity_id, tenant_id, module_id, person_id, activity_type, activity_name,
                  status, duration_ms, started_at, finished_at, created_at
                ) VALUES (?, ?, ?, ?, ?, 'Invoice 核对', ?, 1200, ?, ?, ?)
                """, activityId, tenantId, moduleId, personId, activityType, status,
                createdAt, createdAt, createdAt);
    }
}

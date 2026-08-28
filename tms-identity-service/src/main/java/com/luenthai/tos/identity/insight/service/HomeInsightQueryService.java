package com.luenthai.tos.identity.insight.service;

import com.luenthai.tos.identity.common.error.BusinessException;
import com.luenthai.tos.identity.common.error.ErrorCode;
import com.luenthai.tos.identity.common.model.PermissionCode;
import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.insight.config.InsightDataSourceProperties;
import com.luenthai.tos.identity.insight.config.InsightReadTransactionExecutor;
import com.luenthai.tos.identity.insight.dto.HomeDashboardRequest;
import com.luenthai.tos.identity.insight.dto.HomeDashboardResponse;
import com.luenthai.tos.identity.insight.mapper.HomeInsightMapper;
import com.luenthai.tos.identity.insight.model.HomeModuleIdAliases;
import com.luenthai.tos.identity.insight.model.InsightRecords;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

/**
 * 首页自动化价值总览查询服务；全部统计在 Java 中完成，前端不再拼接 Python 查询结果。
 */
@Service
public class HomeInsightQueryService {

    private static final Logger LOGGER = LoggerFactory.getLogger(HomeInsightQueryService.class);
    private static final ZoneId BEIJING = ZoneId.of("Asia/Shanghai");
    private static final long DAY_MILLIS = Duration.ofDays(1).toMillis();
    private static final int EXPORT_LIMIT = 1000;
    private static final Set<Integer> ALLOWED_RANGES = Set.of(7, 30, 90);
    private static final Pattern FILTER_ID = Pattern.compile("[A-Za-z0-9][A-Za-z0-9._:-]{0,127}");
    private static final String GENERAL_TOOLS = "general-tools";

    private final HomeInsightMapper mapper;
    private final InsightDataSourceProperties properties;
    private final InsightReadTransactionExecutor transactions;
    private final Clock clock;

    public HomeInsightQueryService(
            HomeInsightMapper mapper,
            InsightDataSourceProperties properties,
            InsightReadTransactionExecutor transactions,
            Clock clock
    ) {
        this.mapper = mapper;
        this.properties = properties;
        this.transactions = transactions;
        this.clock = clock;
    }

    /**
     * 查询当前登录组织可见的首页完整读模型；租户 ID 不接受请求参数覆盖。
     *
     * @param principal 当前数据库会话恢复的身份
     * @param request 页面筛选条件
     * @return 首页完整响应
     */
    public HomeDashboardResponse query(IdentityPrincipal principal, HomeDashboardRequest request) {
        int rangeDays = requireRange(request.rangeDays());
        String personId = normalizeFilter(request.personId(), "负责人");
        String moduleId = HomeModuleIdAliases.canonicalize(normalizeFilter(request.moduleId(), "模块"));
        if (properties.tenantIsolationEnabled()
                && (principal.tenantId() == null || principal.tenantId().isBlank())) {
            throw new BusinessException(
                    HttpStatus.FORBIDDEN, ErrorCode.ACCESS_DENIED, "当前账号缺少有效组织，无法查看首页数据"
            );
        }

        Instant generatedAt = Instant.now(clock);
        Instant rangeStart = rangeStart(generatedAt, rangeDays);
        InsightRecords.QueryScope scope = new InsightRecords.QueryScope(
                principal.tenantId(), properties.tenantIsolationEnabled(),
                principal.hasPermission(PermissionCode.IAM_USER_MANAGE), rangeStart, generatedAt,
                personId, moduleId
        );
        try {
            HomeDashboardResponse response = transactions.execute(
                    () -> queryInTransaction(scope, generatedAt, rangeDays)
            );
            return Objects.requireNonNull(response, "首页查询事务未返回结果");
        } catch (BusinessException exception) {
            throw exception;
        } catch (RuntimeException exception) {
            LOGGER.error("Home insight query failed: tenantId={} rangeDays={}",
                    safeLogValue(principal.tenantId()), rangeDays, exception);
            throw new BusinessException(
                    HttpStatus.SERVICE_UNAVAILABLE,
                    ErrorCode.INSIGHT_UNAVAILABLE,
                    "首页统计数据暂时无法读取，请稍后重试"
            );
        }
    }

    private HomeDashboardResponse queryInTransaction(
            InsightRecords.QueryScope scope,
            Instant generatedAt,
            int rangeDays
    ) {
        List<InsightRecords.CatalogPerson> catalogPeople = mapper.selectCatalogPeople();
        List<InsightRecords.CatalogModule> catalogModules = mapper.selectCatalogModules();
        validateCatalogFilters(scope, catalogPeople, catalogModules);

        InsightRecords.Summary summaryRecord = mapper.selectSummary(scope);
        List<InsightRecords.ModuleAggregate> aggregateModules = mapper.selectModuleAggregates(scope);
        List<HomeDashboardResponse.ModulePerformance> modules = aggregateModules.stream()
                .map(this::toModulePerformance)
                .toList();
        List<HomeDashboardResponse.PersonPerformance> people = buildPeople(
                catalogPeople, mapper.selectPersonAggregates(scope)
        );
        List<InsightRecords.CatalogModule> dashboardCatalog = catalogModules.stream()
                .filter(module -> !GENERAL_TOOLS.equals(module.personId()))
                .toList();
        HomeDashboardResponse.Coverage coverage = buildCoverage(scope, dashboardCatalog, modules);
        HomeDashboardResponse.Summary summary = toSummary(summaryRecord);
        List<HomeDashboardResponse.ExportActivity> exportActivities = mapper
                .selectExportActivities(scope, EXPORT_LIMIT).stream()
                .map(this::toExportActivity)
                .toList();

        return new HomeDashboardResponse(
                generatedAt,
                scope.rangeStart(),
                scope.rangeEnd(),
                summary,
                buildTrend(scope, rangeDays, mapper.selectDailyAggregates(scope)),
                modules,
                people,
                dashboardCatalog.stream().map(module -> new HomeDashboardResponse.ModuleOption(
                        module.moduleId(), displayName(module.moduleName(), module.moduleId()),
                        displayName(module.moduleNameEn(), module.moduleName()), module.personId(),
                        displayPath(module.pagePath())
                )).toList(),
                coverage,
                buildRecommendations(summary, modules, coverage),
                exportActivities,
                summary.total() > exportActivities.size()
        );
    }

    private List<HomeDashboardResponse.PersonPerformance> buildPeople(
            List<InsightRecords.CatalogPerson> catalogPeople,
            List<InsightRecords.PersonAggregate> aggregatePeople
    ) {
        Map<String, InsightRecords.PersonAggregate> aggregateByPerson = new HashMap<>();
        aggregatePeople.forEach(person -> aggregateByPerson.put(person.personId(), person));
        return catalogPeople.stream()
                .filter(person -> !GENERAL_TOOLS.equals(person.personId()))
                .map(person -> {
                    InsightRecords.PersonAggregate aggregate = aggregateByPerson.get(person.personId());
                    long success = aggregate == null ? 0 : aggregate.success();
                    long failed = aggregate == null ? 0 : aggregate.failed();
                    String name = displayName(person.personName(), person.personId());
                    return new HomeDashboardResponse.PersonPerformance(
                            person.personId(),
                            name,
                            displayName(person.personNameEn(), name),
                            firstCharacter(name),
                            displayPath(person.primaryPath()),
                            person.availableModules(),
                            aggregate == null ? 0 : aggregate.total(),
                            success,
                            failed,
                            aggregate == null ? 0 : aggregate.running(),
                            aggregate == null ? 0 : aggregate.pending(),
                            successRate(success, failed),
                            aggregate == null ? 0 : aggregate.activeDays(),
                            aggregate == null ? null : aggregate.averageDurationMs()
                    );
                })
                .toList();
    }

    private HomeDashboardResponse.ModulePerformance toModulePerformance(
            InsightRecords.ModuleAggregate module
    ) {
        return new HomeDashboardResponse.ModulePerformance(
                module.moduleId(),
                displayName(module.moduleName(), module.moduleId()),
                displayName(module.moduleNameEn(), module.moduleName()),
                module.personId(),
                displayName(module.personName(), module.personId()),
                displayName(module.personNameEn(), module.personName()),
                displayPath(module.path()),
                module.total(), module.success(), module.failed(), module.running(), module.pending(),
                successRate(module.success(), module.failed()),
                module.averageDurationMs(), module.lastCreatedAt(),
                moduleHealth(module)
        );
    }

    private HomeDashboardResponse.Summary toSummary(InsightRecords.Summary summary) {
        return new HomeDashboardResponse.Summary(
                summary.total(), summary.success(), summary.failed(), summary.running(), summary.pending(),
                successRate(summary.success(), summary.failed()),
                summary.activePeople(), summary.activeModules()
        );
    }

    private HomeDashboardResponse.Coverage buildCoverage(
            InsightRecords.QueryScope scope,
            List<InsightRecords.CatalogModule> catalogModules,
            List<HomeDashboardResponse.ModulePerformance> moduleRows
    ) {
        Set<String> configuredIds = new HashSet<>();
        catalogModules.stream()
                .filter(module -> scope.moduleId() == null || scope.moduleId().equals(module.moduleId()))
                .filter(module -> scope.personId() == null || scope.personId().equals(module.personId()))
                .map(InsightRecords.CatalogModule::moduleId)
                .forEach(configuredIds::add);
        List<HomeDashboardResponse.ModulePerformance> activeRows = moduleRows.stream()
                .filter(row -> configuredIds.contains(row.moduleId()))
                .toList();
        int healthy = (int) activeRows.stream().filter(row -> "healthy".equals(row.health())).count();
        int attention = (int) activeRows.stream()
                .filter(row -> "attention".equals(row.health()) || "pending".equals(row.health()))
                .count();
        return new HomeDashboardResponse.Coverage(
                configuredIds.size(),
                activeRows.size(),
                healthy,
                attention,
                Math.max(configuredIds.size() - activeRows.size(), 0)
        );
    }

    private List<HomeDashboardResponse.Recommendation> buildRecommendations(
            HomeDashboardResponse.Summary summary,
            List<HomeDashboardResponse.ModulePerformance> modules,
            HomeDashboardResponse.Coverage coverage
    ) {
        List<HomeDashboardResponse.Recommendation> recommendations = new ArrayList<>();
        HomeDashboardResponse.ModulePerformance failedModule = modules.stream()
                .filter(module -> module.failed() > 0)
                .findFirst()
                .orElse(null);
        if (summary.total() == 0) {
            recommendations.add(new HomeDashboardResponse.Recommendation(
                    "empty", "empty", null, null, null, null
            ));
        } else if (failedModule != null) {
            recommendations.add(new HomeDashboardResponse.Recommendation(
                    "failure-" + failedModule.moduleId(), "failure", failedModule.failed(),
                    failedModule.moduleName(), failedModule.moduleNameEn(), failedModule.path()
            ));
        } else {
            recommendations.add(new HomeDashboardResponse.Recommendation(
                    "healthy", "healthy", summary.success(), null, null, null
            ));
        }

        long pendingCount = summary.running() + summary.pending();
        if (pendingCount > 0) {
            recommendations.add(new HomeDashboardResponse.Recommendation(
                    "pending", "pending", pendingCount, null, null,
                    "/download-center?view=activities"
            ));
        } else {
            recommendations.add(new HomeDashboardResponse.Recommendation(
                    "coverage", "coverage", (long) coverage.inactive(), null, null, null
            ));
        }
        recommendations.add(new HomeDashboardResponse.Recommendation(
                "baseline", "baseline", null, null, null, null
        ));
        return List.copyOf(recommendations);
    }

    private List<HomeDashboardResponse.TrendBucket> buildTrend(
            InsightRecords.QueryScope scope,
            int rangeDays,
            List<InsightRecords.DailyAggregate> dailyRows
    ) {
        long spanMillis = Math.max(Duration.between(scope.rangeStart(), scope.rangeEnd()).toMillis(), 1L);
        int estimatedDays = rangeDays == 30
                ? Math.max(1, (int) Math.ceil((double) spanMillis / DAY_MILLIS))
                : rangeDays;
        int bucketCount = Math.min(Math.max(estimatedDays, 1), 12);
        long bucketMillis = Math.max(spanMillis / bucketCount, 1L);
        long[] total = new long[bucketCount];
        long[] success = new long[bucketCount];
        long[] failed = new long[bucketCount];
        long[] attention = new long[bucketCount];

        for (InsightRecords.DailyAggregate row : dailyRows) {
            Instant dayStart = row.activityDay().atStartOfDay(BEIJING).toInstant();
            long offset = Duration.between(scope.rangeStart(), dayStart).toMillis();
            int index = (int) Math.floorDiv(offset, bucketMillis);
            index = Math.max(0, Math.min(index, bucketCount - 1));
            total[index] += row.total();
            success[index] += row.success();
            failed[index] += row.failed();
            attention[index] += row.attention();
        }

        List<HomeDashboardResponse.TrendBucket> buckets = new ArrayList<>(bucketCount);
        for (int index = 0; index < bucketCount; index++) {
            Instant bucketStart = scope.rangeStart().plusMillis(bucketMillis * index);
            buckets.add(new HomeDashboardResponse.TrendBucket(
                    bucketStart.toString(), bucketStart,
                    total[index], success[index], failed[index], attention[index]
            ));
        }
        return List.copyOf(buckets);
    }

    private HomeDashboardResponse.ExportActivity toExportActivity(InsightRecords.ExportActivity activity) {
        return new HomeDashboardResponse.ExportActivity(
                activity.activityId(), activity.moduleId(),
                displayName(activity.moduleName(), activity.moduleId()),
                displayName(activity.moduleNameEn(), activity.moduleName()),
                activity.personId(), displayName(activity.personName(), activity.personId()),
                displayName(activity.personNameEn(), activity.personName()),
                displayPath(activity.pagePath()), activity.source(), activity.status(),
                activity.createdAt(), activity.durationMs()
        );
    }

    private void validateCatalogFilters(
            InsightRecords.QueryScope scope,
            List<InsightRecords.CatalogPerson> people,
            List<InsightRecords.CatalogModule> modules
    ) {
        if (scope.personId() != null && people.stream().noneMatch(person ->
                !GENERAL_TOOLS.equals(person.personId()) && scope.personId().equals(person.personId()))) {
            throw new BusinessException(
                    HttpStatus.BAD_REQUEST, ErrorCode.VALIDATION_FAILED, "负责人筛选项无效"
            );
        }
        if (scope.moduleId() != null && modules.stream().noneMatch(module ->
                !GENERAL_TOOLS.equals(module.personId()) && scope.moduleId().equals(module.moduleId()))) {
            throw new BusinessException(
                    HttpStatus.BAD_REQUEST, ErrorCode.VALIDATION_FAILED, "模块筛选项无效"
            );
        }
    }

    private int requireRange(int rangeDays) {
        if (!ALLOWED_RANGES.contains(rangeDays)) {
            throw new BusinessException(
                    HttpStatus.BAD_REQUEST, ErrorCode.VALIDATION_FAILED, "日期范围只允许 7、30 或 90 天"
            );
        }
        return rangeDays;
    }

    private String normalizeFilter(String value, String label) {
        if (value == null || value.isBlank() || "all".equalsIgnoreCase(value.trim())) {
            return null;
        }
        String normalized = value.trim();
        if (!FILTER_ID.matcher(normalized).matches()) {
            throw new BusinessException(
                    HttpStatus.BAD_REQUEST, ErrorCode.VALIDATION_FAILED, label + "筛选项格式无效"
            );
        }
        return normalized;
    }

    private Instant rangeStart(Instant now, int rangeDays) {
        if (rangeDays != 30) {
            return now.minus(rangeDays, ChronoUnit.DAYS);
        }
        ZonedDateTime beijingNow = now.atZone(BEIJING);
        return beijingNow.withDayOfMonth(1).truncatedTo(ChronoUnit.DAYS).toInstant();
    }

    private Double successRate(long success, long failed) {
        long completed = success + failed;
        return completed == 0 ? null : (double) success / completed;
    }

    private String moduleHealth(InsightRecords.ModuleAggregate module) {
        if (module.failed() > 0) {
            return "attention";
        }
        if (module.running() > 0 || module.pending() > 0) {
            return "pending";
        }
        if (module.success() > 0) {
            return "healthy";
        }
        return "idle";
    }

    private String displayName(String preferred, String fallback) {
        return preferred == null || preferred.isBlank() ? String.valueOf(fallback == null ? "" : fallback) : preferred;
    }

    private String displayPath(String value) {
        return value == null || value.isBlank() ? "/" : value;
    }

    private String firstCharacter(String value) {
        return value.isEmpty() ? "?" : value.substring(0, value.offsetByCodePoints(0, 1));
    }

    private String safeLogValue(String value) {
        return value == null ? "" : value.replaceAll("[\\r\\n\\t]", "_");
    }
}

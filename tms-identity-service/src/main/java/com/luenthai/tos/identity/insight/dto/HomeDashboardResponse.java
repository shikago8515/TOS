package com.luenthai.tos.identity.insight.dto;

import java.time.Instant;
import java.util.List;

/**
 * 首页自动化价值总览的完整只读契约，一次响应覆盖全部卡片、筛选项与导出数据。
 */
public record HomeDashboardResponse(
        Instant generatedAt,
        Instant rangeStart,
        Instant rangeEnd,
        Summary summary,
        List<TrendBucket> trendBuckets,
        List<ModulePerformance> modules,
        List<PersonPerformance> people,
        List<ModuleOption> moduleOptions,
        Coverage coverage,
        List<Recommendation> recommendations,
        List<ExportActivity> exportActivities,
        boolean exportTruncated
) {

    /** 看板顶层计数。 */
    public record Summary(
            long total,
            long success,
            long failed,
            long running,
            long pending,
            Double successRate,
            long activePeople,
            long activeModules
    ) {
    }

    /** 趋势图的有界时间桶。 */
    public record TrendBucket(
            String key,
            Instant bucketStart,
            long total,
            long success,
            long failed,
            long attention
    ) {
    }

    /** 模块执行聚合。 */
    public record ModulePerformance(
            String moduleId,
            String moduleName,
            String moduleNameEn,
            String personId,
            String personName,
            String personNameEn,
            String path,
            long total,
            long success,
            long failed,
            long running,
            long pending,
            Double successRate,
            Long averageDurationMs,
            Instant lastCreatedAt,
            String health
    ) {
    }

    /** 团队成员聚合。 */
    public record PersonPerformance(
            String id,
            String name,
            String nameEn,
            String initial,
            String path,
            int availableModules,
            long total,
            long success,
            long failed,
            long running,
            long pending,
            Double successRate,
            int activeDays,
            Long averageDurationMs
    ) {
    }

    /** 模块筛选项。 */
    public record ModuleOption(String id, String name, String nameEn, String personId, String path) {
    }

    /** 自动化覆盖结构。 */
    public record Coverage(int configured, int active, int healthy, int attention, int inactive) {
    }

    /** 建议卡片的稳定代码与数据。 */
    public record Recommendation(
            String key,
            String kind,
            Long count,
            String moduleName,
            String moduleNameEn,
            String path
    ) {
    }

    /** CSV 导出使用的有界活动摘要，不包含业务正文或文件内容。 */
    public record ExportActivity(
            String id,
            String moduleId,
            String moduleName,
            String moduleNameEn,
            String personId,
            String personName,
            String personNameEn,
            String path,
            String source,
            String status,
            Instant createdAt,
            Long durationMs
    ) {
    }
}

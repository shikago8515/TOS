package com.luenthai.tos.identity.insight.model;

import java.time.Instant;
import java.time.LocalDate;

/**
 * 首页洞察持久化投影；仅在 Mapper 与 Service 之间传递，不直接暴露给 Controller。
 */
public final class InsightRecords {

    private InsightRecords() {
    }

    /** 数据范围与筛选条件。 */
    public record QueryScope(
            String tenantId,
            boolean tenantIsolationEnabled,
            boolean includeLegacyUnscoped,
            Instant rangeStart,
            Instant rangeEnd,
            String personId,
            String moduleId
    ) {
    }

    /** 顶层计数投影。 */
    public record Summary(
            long total,
            long success,
            long failed,
            long running,
            long pending,
            long activePeople,
            long activeModules
    ) {
    }

    /** 北京自然日聚合投影。 */
    public record DailyAggregate(
            LocalDate activityDay,
            long total,
            long success,
            long failed,
            long attention
    ) {
    }

    /** 模块聚合投影。 */
    public record ModuleAggregate(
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
            Long averageDurationMs,
            Instant lastCreatedAt
    ) {
    }

    /** 人员聚合投影。 */
    public record PersonAggregate(
            String personId,
            long total,
            long success,
            long failed,
            long running,
            long pending,
            int activeDays,
            Long averageDurationMs
    ) {
    }

    /** 人员目录投影。 */
    public record CatalogPerson(
            String personId,
            String personName,
            String personNameEn,
            int availableModules,
            String primaryPath
    ) {
    }

    /** 模块目录投影。 */
    public record CatalogModule(
            String moduleId,
            String personId,
            String moduleName,
            String moduleNameEn,
            String pagePath
    ) {
    }

    /** 导出活动摘要投影。 */
    public record ExportActivity(
            String activityId,
            String moduleId,
            String moduleName,
            String moduleNameEn,
            String personId,
            String personName,
            String personNameEn,
            String pagePath,
            String source,
            String status,
            Instant createdAt,
            Long durationMs
    ) {
    }
}

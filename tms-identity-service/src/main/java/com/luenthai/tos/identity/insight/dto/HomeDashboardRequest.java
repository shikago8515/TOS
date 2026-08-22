package com.luenthai.tos.identity.insight.dto;

/**
 * 首页看板查询条件；租户与用户身份只能由服务端认证上下文注入。
 *
 * @param rangeDays 日期范围，只允许 7、30、90
 * @param personId 负责人筛选，可为空
 * @param moduleId 模块筛选，可为空
 */
public record HomeDashboardRequest(int rangeDays, String personId, String moduleId) {
}

package com.luenthai.tos.identity.insight.controller;

import com.luenthai.tos.identity.common.security.IdentityPrincipal;
import com.luenthai.tos.identity.insight.dto.HomeDashboardRequest;
import com.luenthai.tos.identity.insight.dto.HomeDashboardResponse;
import com.luenthai.tos.identity.insight.service.HomeInsightQueryService;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.Size;
import org.springframework.security.core.Authentication;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 工作台首页洞察 API；只调用 Service，身份范围来自当前认证主体。
 */
@Validated
@RestController
@RequestMapping("/api/v1/insights/home")
public class HomeInsightController {

    private final HomeInsightQueryService queryService;

    public HomeInsightController(HomeInsightQueryService queryService) {
        this.queryService = queryService;
    }

    /**
     * 一次返回首页全部卡片、筛选项、趋势和有界导出摘要。
     */
    @GetMapping
    public HomeDashboardResponse dashboard(
            @RequestParam(defaultValue = "30") @Min(7) @Max(90) int rangeDays,
            @RequestParam(required = false) @Size(max = 128) String personId,
            @RequestParam(required = false) @Size(max = 128) String moduleId,
            Authentication authentication
    ) {
        return queryService.query(
                (IdentityPrincipal) authentication.getPrincipal(),
                new HomeDashboardRequest(rangeDays, personId, moduleId)
        );
    }
}

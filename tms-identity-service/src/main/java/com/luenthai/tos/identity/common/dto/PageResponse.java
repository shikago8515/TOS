package com.luenthai.tos.identity.common.dto;

import java.util.List;

/**
 * 稳定的管理端分页响应。
 *
 * @param items 当前页数据
 * @param page 从 1 开始的页码
 * @param pageSize 页大小
 * @param total 总记录数
 * @param <T> 响应项类型
 */
public record PageResponse<T>(List<T> items, int page, int pageSize, long total) {
}

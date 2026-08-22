# 运行结果分类与 AI 分析路由

## 目标

先用确定性规则判断运行结果，再决定是否调用 AI。用户主动停止、业务资料不全不进入故障分析；只有有技术证据的系统故障自动分析。

## 分类规则

| 结果类型 | 典型条件 | 页面文案 | AI 处理 |
| --- | --- | --- | --- |
| 成功 | `run.succeeded` | 已完成 | 不自动分析 |
| 用户停止 | `run.canceled`，或 `initiator=user`、`completionReason=user_stopped` | 用户已停止 | 跳过 |
| 业务未完成 | 存在缺失数量，且没有技术错误证据 | 业务资料不全 | 跳过 |
| 系统故障 | HTTP 5xx、异常类型、错误码、堆栈或 `failureDomain=technical` | 系统异常 | 自动分析 |
| 待确认 | `partial` 但既无业务缺失证据，也无技术错误证据 | 待确认 | 自动分析 |

技术证据优先级高于业务标记。例如同时上报“缺少 2 条”和 `HTTP_503`，结果仍归为系统故障，避免用业务字段掩盖真实故障。

## 终态事件字段

自动化模块在终态事件的 `payload` 中提供以下稳定字段：

```json
{
  "initiator": "user",
  "failureDomain": "none",
  "completionReason": "user_stopped",
  "completedCount": 8,
  "missingCount": 2,
  "totalCount": 10
}
```

- `initiator`: `user`、`system`、`scheduler`。
- `failureDomain`: `none`、`business`、`technical`、`unknown`。
- `completionReason`: 使用稳定原因码，不依赖页面文案判断。
- 三个数量字段用于展示完成情况；未知时不传，不能传负数或小数。

## 执行链路

1. 前端运行桥从运行结果、检查点和明确原因码生成终态证据。
2. 用户停止统一上报为 `run.canceled`；业务缺失保留 `run.partial`。
3. 前端只为技术故障采集诊断包，减少无效日志和上传。
4. 服务端重新分类并保存 `outcomeCategory` 与 `analysisPolicy`，不能只信任前端结论。
5. 自动分析任务只接受 `analysisPolicy=automatic`。
6. 手工重试只接受 `automatic` 或 `manual`；用户停止和业务未完成返回 HTTP 409。
7. 页面直接显示“用户已停止”“业务资料不全”“系统异常”“待确认”，不把原始状态码暴露给业务用户。

## 兼容策略

- 历史 `failed`、`interrupted` 记录按技术故障处理，继续支持自动分析。
- 历史 `partial` 记录没有证据时标为待确认，并自动分析原因。
- 成功记录不自动分析，但保留内部按需问答能力，避免破坏已有接口。
- 数据库迁移只追加字段，并为历史记录执行保守回填。

## 验收场景

- 用户点击停止：显示“用户已停止”，无诊断包、无模型任务。
- 10 条业务中完成 8 条、2 条找不到：显示“业务资料不全 8/10”，无模型任务。
- 找不到 2 条且接口返回 503：显示“系统异常”，生成诊断包并自动分析。
- 仅上报 `partial`：显示“待确认”，并自动进入分析。
- 模型返回的引用不在本次证据中：丢弃模型答案并回退规则结果。

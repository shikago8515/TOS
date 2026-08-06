# TMS（TOS）第二期技术实现方案（精简版）

> 历史参考：本文记录第二期方案草案，不作为当前源码结构、路由或发布流程来源。当前事实以 `AGENTS.md`、根 `README.md`、子项目 README 和 `docs/tos-ai-workflow.md` 为准。

> 文档状态：技术方案评审稿  
> 编制日期：2026-07-29  
> 适用范围：第二期 16 项需求  
> 首期规模：企业内部使用，用户不超过 50 人

---

## 1. 方案结论

第二期采用以下架构：

```text
Java Spring Boot：账号权限、任务管理、历史记录、审核、页面接口
Python Worker：Excel/PDF处理、数据清洗、汇总、数据仓库入库
本地小助手：Playwright浏览器自动化、下载、点击、错误识别
MySQL：控制面数据 + 数据仓库
MinIO：Excel、PDF、截图和结果文件
Cloudreve：TOS共享云盘入口
SSE：任务实时进度
```

首期明确不部署 Redis 和 RabbitMQ。Java 与 Python 使用“MySQL 持久化任务 + HTTPS 领取/回传”联通；本地小助手使用 SSE 向前端显示实时进度。

---

## 2. Java、Python和小助手的职责

### 2.1 职责总表

| 组件 | 负责 | 不负责 |
|---|---|---|
| Java Spring Boot | 账号、角色、工厂权限、任务状态、审核、调度、历史、审计、文件元数据、页面 API | 不解析 Excel/PDF，不操作外部网站 |
| Python Worker | Excel/PDF解析、规则核对、结果文件生成、Report清洗、数据仓库入库、指标汇总 | 不管理账号权限，不直接修改 Java 任务表 |
| 本地小助手 | 登录外部网站、点击 Validate/Approve/Accept、下载文件、读取网页错误、回写网页 | 不管理业务权限，不保存最终任务事实 |
| Vue/Electron 前端 | 页面展示、文件上传、任务启动、SSE进度、历史查询和结果下载 | 不直接连接 MySQL |

### 2.2 Java职责

Java是业务控制面，主要负责：

- 用户、角色、工厂和数据范围权限。
- 创建任务、分配任务类型和保存任务参数。
- 管理任务状态、Checkpoint、重试、审核和统一历史。
- 向 Python 提供任务领取及结果回传接口。
- 向小助手签发一次性启动票据。
- 登记 MinIO 文件元数据并校验下载权限。
- 查询数据仓库 DWS 汇总表，向首页看板提供数据。
- 记录操作日志和审计日志。

Java只允许通过 `Controller -> Service -> Mapper -> MySQL` 访问数据库。Controller不得直接调用Mapper，Service事务内不得等待Python、小助手或MinIO。

### 2.3 Python职责

Python是数据处理执行端，主要负责：

- 读取 Excel、CSV 和 PDF。
- 执行字段标准化、核对、差异计算和错误整理。
- 生成结果 Excel、异常明细和汇总表。
- 将 Report、PO Delay 等结构化数据写入数据仓库。
- 将结果文件上传 MinIO。
- 通过 HTTPS 向 Java 回传进度、统计结果和文件信息。

Python可以直接写 `tos_dw` 数据仓库，但不能直接写账号、权限、任务、审核和审计所在的 `tos_control`。

### 2.4 本地小助手职责

小助手继续保留在 Windows 安装包中，主要负责：

- 使用 Playwright 执行可见浏览器自动化。
- 完成登录、搜索、点击、下载和网页内容提取。
- 识别 Validate、Approve、Accept 等操作后的网页报错。
- 向当前前端通过 SSE 推送实时进度。
- 每完成一个 PO、Invoice、Ticket 或 Report，向 Java 写一次 Checkpoint。
- 浏览器关闭或小助手退出时，将任务标记为 `INTERRUPTED`，允许断点续跑。

---

## 3. 总体架构

```mermaid
flowchart LR
    USER["TOS用户"] --> FE["Vue / Electron前端"]
    FE --> JAVA["Java Spring Boot"]
    FE -->|"启动 / SSE进度"| HELPER["本地Playwright小助手"]

    JAVA --> CONTROL[("MySQL tos_control")]
    JAVA --> DW[("MySQL tos_dw")]
    JAVA --> MINIO[("MinIO")]
    JAVA --> DRIVE["Cloudreve"]

    PY["Python Worker"] -->|"HTTPS领取 / 回传"| JAVA
    PY --> DW
    PY --> MINIO

    HELPER -->|"HTTPS Checkpoint"| JAVA
    HELPER -->|"受控上传"| MINIO
```

数据边界：

| 存储 | 内容 | 写入方 |
|---|---|---|
| `tos_control` | 用户、权限、任务、Checkpoint、历史、文件索引、审核、审计 | 只由Java写入 |
| `tos_dw` | ODS原始数据、DWD标准数据、DWS汇总指标 | Python写入，Java只读展示 |
| MinIO | 源Excel、结果Excel、PDF、截图、结果JSON | Python或小助手上传，Java登记 |
| Cloudreve | 工厂共享目录和共享文件 | 用户通过Cloudreve操作 |

---

## 4. 两条核心处理流程

### 4.1 Python数据处理流程

```text
1. 前端调用Java创建任务
2. Java在tos_control写入QUEUED任务
3. Python通过HTTPS领取任务
4. Python从MinIO获取源文件
5. Python处理Excel/PDF
6. Python将结构化数据写入tos_dw
7. Python将结果文件上传MinIO
8. Python调用Java完成接口
9. Java登记文件并更新统一历史
10. 前端通过Java查询结果
```

Python完成回调只传：

- `jobId`、幂等键和数据仓库批次编号。
- 成功、失败、跳过数量。
- MinIO对象路径、文件名、大小和Checksum。
- 用户可读错误摘要。

Python不得在回调中传递密码、Cookie、Token或文件Base64。

### 4.2 浏览器自动化流程

```text
1. 前端调用Java创建Job、Batch和Attempt
2. Java保存源文件并签发一次性启动票据
3. 前端把任务信息和工作簿字节发送给本地小助手
4. 小助手启动Playwright
5. 小助手通过SSE向当前页面推送实时进度
6. 每完成一个业务项，小助手向Java写Checkpoint
7. 下载文件上传MinIO，Java登记文件
8. 完成后Java更新统一历史
```

续跑规则：

- 同一次业务批次沿用原 `batchId`。
- 每次重试或续跑创建新 `attemptId`。
- `continue` 跳过已成功项，继续未完成项。
- `retry-failed` 只处理失败或中断项。
- 源文件每个 Batch 只保存一次，结果文件按 Attempt 保存。

### 4.3 自动下载后的数据处理

Report类需求采用两段式流程：

```text
本地小助手下载Report
        ↓
MinIO保存原始文件
        ↓
Java创建Python处理任务
        ↓
Python清洗、汇总并写入tos_dw
        ↓
Java更新任务历史和看板
```

---

## 5. 任务中心设计

### 5.1 任务状态

```text
QUEUED
RUNNING
PARTIAL
SUCCESS
FAILED
INTERRUPTED
DEAD
```

- `PARTIAL`：部分业务项完成。
- `INTERRUPTED`：浏览器关闭、机器断开或用户停止，可续跑。
- `DEAD`：超过最大重试次数，需要人工处理。

### 5.2 MySQL任务领取

任务表至少包含：

```text
job_id、module_id、job_type、worker_type、status
priority、locked_by、locked_until、heartbeat_at
attempt_count、max_attempts、next_run_at
input_artifact_id、result_artifact_id
progress、error_code、error_message
created_at、started_at、finished_at、version
```

Java在短事务内通过 `SELECT ... FOR UPDATE SKIP LOCKED` 原子领取任务，并设置Worker、租约和心跳。Worker崩溃后，恢复扫描器根据 `locked_until` 回收任务。

### 5.3 主要接口

```text
POST /api/v1/jobs
GET  /api/v1/jobs
GET  /api/v1/jobs/{jobId}
GET  /api/v1/jobs/{jobId}/artifacts

POST /internal/v1/workers/{workerId}/jobs/claim
POST /internal/v1/jobs/{jobId}/start
POST /internal/v1/jobs/{jobId}/checkpoint
POST /internal/v1/jobs/{jobId}/complete
POST /internal/v1/jobs/{jobId}/fail

POST /api/v1/automation/{moduleId}/batches
POST /api/v1/automation/{moduleId}/batches/{batchId}/attempts
POST /api/v1/automation/{moduleId}/batches/{batchId}/checkpoint
```

所有开始、Checkpoint、完成和失败接口都必须支持幂等调用。

---

## 6. 文件存储和历史结果

每个自动化模块使用独立MinIO业务边界：

```text
<module-id>/<北京日期>/<batchId>/source/<源文件>
<module-id>/<北京日期>/<batchId>/<attemptId>/<结果文件>
```

统一文件表保存：

- 文件名称和类型。
- MinIO Bucket/Object Key。
- 文件大小和Checksum。
- 所属任务、Batch、Attempt、模块、用户和工厂。
- 创建时间、保留时间和删除状态。

页面不直接展示Bucket和Object Key。下载时先由Java校验用户及工厂权限，再返回短时签名地址或受控下载流。

“程序历史结果”统一进入 `/task-center`：

- 按模块、状态、工厂、用户和时间查询。
- 查看步骤、Checkpoint和用户可读错误。
- 下载源文件、结果Excel、PDF和截图。
- 对 `PARTIAL/INTERRUPTED` 任务提供继续和重试入口。

---

## 7. 账号权限与共享云盘

### 7.1 账号权限

建议角色：

```text
SUPER_ADMIN
BEIJING_ADMIN
BEIJING_OPERATOR
FACTORY_ADMIN
FACTORY_USER
AUDITOR
```

用户必须绑定所属工厂或组织。Java根据当前登录用户自动注入数据范围，不接受前端自行传入 `factoryId` 作为授权依据。

基本权限规则：

- 工厂用户只能查看本工厂任务、文件和共享目录。
- 北京操作人员只能查看被分配工厂。
- 管理员负责用户、工厂、角色和权限配置。
- 审计人员只读查看历史和日志。

### 7.2 共享云盘

首期对 Cloudreve 社区版进行内部使用许可、API和SSO PoC，通过 `/drive/` 嵌入TOS：

- Cloudreve负责文件夹、上传、下载、分享和目录权限。
- MinIO作为底层对象存储。
- Java保存TOS用户与Cloudreve用户/组映射。
- Java不直接修改Cloudreve数据库。
- 工厂默认不能访问其他工厂目录。

---

## 8. 数据仓库和看板

首期使用MySQL建设轻量数据仓库：

```text
ODS：原始Report数据和导入批次
DWD：清洗、标准化、去重后的明细
DWS：首页看板和业务汇总
```

Python负责：

- 文件格式校验和字段映射。
- 批次级幂等入库。
- 原始数据保留、标准化和数据质量检查。
- DWS指标计算。

Java只查询DWS和必要的明细视图，不在请求接口中临时扫描大Excel或ODS全表。

首页建议展示：

- 今日任务数、成功率和失败数。
- 各模块处理数量和平均耗时。
- 各工厂任务及异常数量。
- Report最新更新时间和数据质量。
- PO Delay数量、逾期分布和处理状态。

---

## 9. 16项需求逐项实现

| 编号 | 需求 | 类型 | 主要实现 |
|---:|---|---|---|
| 1 | 数据仓库建设 | 新功能 | 建立 `tos_dw` 的ODS/DWD/DWS；Python负责清洗入仓，Java查询展示 |
| 2 | 账号管理 | 新功能 | Java新增用户、角色、工厂、菜单和数据范围权限 |
| 3 | 共享云盘建设 | 新功能 | Cloudreve社区版PoC + MinIO；按工厂建立组和目录权限 |
| 4 | 服务器搭建 | 基础设施 | 单服务器Docker Compose部署Java、Python、MySQL、MinIO、Cloudreve和监控 |
| 5 | 数据可视化 | 现有优化 | Java读取DWS，首页增加任务、工厂、Report和PO Delay仪表盘 |
| 6 | TC INV Validate报错识别 | 现有优化 | 小助手点击Validate并提取网页错误；Python将错误写入结果Excel |
| 7 | 产地证英文大写数字描述检测 | 现有优化 | Python标准化英文数字表达，与金额/数量核对并输出差异列 |
| 8 | Packing List Approve报错识别 | 现有优化 | 小助手点击Approve并提取错误；Python生成带错误字段的结果Excel |
| 9 | Size Breakdown及合并表核对 | 现有优化 | Python按业务主键核对数量、尺码和合并结果，输出差异明细 |
| 10 | BTP Ticket和Accept增强 | 现有优化 | 小助手按Task Type提取新增字段，Accept增加确认操作并逐项Checkpoint |
| 11 | 验货报告下载 | 新功能 | Jessica模块创建浏览器下载任务，小助手下载报告并上传MinIO |
| 12 | 程序历史结果查询下载 | 新功能 | Java建设统一任务中心，所有模块统一查询、续跑和下载 |
| 13 | Report表自动下载并入仓 | 新功能 | 小助手下载原始Report；Python清洗、入ODS/DWD并更新批次 |
| 14 | Total Adjustment与SHAS/VAS Price | 新功能 | 小助手下载；Python按确认公式汇总并写入数据仓库 |
| 15 | 中国单Report | 新功能 | 小助手下载；Python按中国单判定规则清洗入仓 |
| 16 | PO Delay汇总、入仓和网页更新 | 新功能 | Python汇总PO Delay；Java审核；确认后小助手执行网页更新 |

### 9.1 网页报错统一格式

TC INV和Packing List统一输出：

```text
业务主键
操作类型
是否成功
错误字段
错误信息
页面位置
发生时间
截图文件
```

### 9.2 PO Delay审核边界

PO Delay网页更新属于高风险写操作，必须：

1. Python只生成待更新清单。
2. Java保存审核记录。
3. 有权限用户确认后，Java生成自动化任务。
4. 小助手逐项更新网页并写Checkpoint。
5. 失败项不得自动无限重试。

---

## 10. 部署方案

### 10.1 服务器

首期使用一台服务器部署：

```text
Nginx
Vue静态文件
Java Spring Boot
现有FastAPI兼容服务
Python Worker
MySQL
MinIO
Cloudreve
Prometheus / Grafana / 日志采集
```

首期Docker Compose和应用依赖均不包含Redis、RabbitMQ。

### 10.2 Windows工作站

```text
TOS Electron安装包
Playwright自动化小助手
模块热更新文件
本地临时任务目录
```

小助手只监听 `127.0.0.1`，校验允许的Origin和短时启动票据。长期Token、密码和网站Cookie不得放入URL、日志、Checkpoint或MinIO。

### 10.3 备份

- MySQL每日全量备份并保留binlog。
- MinIO启用版本控制、生命周期和异地备份。
- 定期执行MySQL和MinIO恢复演练。
- 外部网站凭证使用Windows Credential Manager、DPAPI或服务器密钥管理，不保存明文。

需求沟通中已经出现过外部网站明文凭证，应立即轮换并检查登录记录。

---

## 11. 测试和验收

### 11.1 Java

- 用户、角色和跨工厂权限测试。
- 任务状态机、幂等、并发领取和租约回收测试。
- MySQL真实环境下的Mapper、唯一键和Flyway测试。
- 文件下载权限和审计测试。

### 11.2 Python

- 使用真实Excel样表测试。
- 覆盖缺列、错Sheet、空值、重复行和大文件。
- 验证批次幂等、异常行、结果Excel和入仓数据。
- 重复完成回调不得产生重复数据。

### 11.3 小助手

- Validate、Approve、Accept真实错误样例。
- 下载、超时、网页元素变化和单项失败。
- 手动关闭浏览器后任务进入 `INTERRUPTED`。
- 续跑时跳过成功项，只处理剩余项。

### 11.4 端到端验收

至少验证：

1. 工厂用户登录并上传文件。
2. Java创建任务和保存权限范围。
3. Python或小助手完成处理。
4. 结果进入数据仓库或MinIO。
5. Java统一历史正确展示。
6. 当前工厂可以下载，其他工厂访问被拒绝。
7. 中断任务可以从Checkpoint继续。

---

## 12. 实施顺序

### 阶段一：基础能力

- Java账号、角色和工厂权限。
- MySQL任务中心、Checkpoint和统一历史。
- MinIO文件存储和受控下载。
- Python任务领取与回传接口。
- 小助手SSE和断点续跑接入。

### 阶段二：现有模块优化

- 数据可视化。
- TC INV Validate报错。
- 产地证英文数字检测。
- Packing List Approve报错。
- Size Breakdown核对。
- BTP Ticket/Accept增强。

### 阶段三：下载与数据仓库

- 验货报告下载。
- 通用Report下载、清洗和入仓。
- Total Adjustment、SHAS/VAS和中国单Report。
- PO Delay汇总、审核和网页更新。

### 阶段四：共享云盘和生产加固

- Cloudreve/MinIO接入。
- 权限、审计、监控和备份。
- 容量测试、恢复演练和灰度上线。



---

## 13. 待业务确认

开发前还需要确认：

- Report清单、字段、业务主键和下载频率。
- 中国单判定规则。
- Total Adjustment与SHAS/VAS汇总公式。
- Size Breakdown两种核对方式的主键和允许差异。
- BTP需要增加的字段、Task Type和Accept额外操作。
- PO Delay审核人、Release/Unrelease规则和网页更新字段。
- Cloudreve社区版当前许可、SSO/API能力是否满足企业内部使用。

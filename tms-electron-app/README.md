# TOS Electron App

`tms-electron-app` 是 TOS Windows 桌面壳，负责主窗口、preload IPC、后端启动、诊断导出、外部模块、自动化应用和打包发布。

## 当前工程事实

- 主进程入口：`main-simple.js`
- preload：`preload.js`
- 前端开发态加载：`http://127.0.0.1:5174`，默认由 `../tms-frontend` 的 Hybrid dev 模式提供
- 打包态默认加载：`dist-frontend/index.html`
- 默认前端来源：`../tms-frontend/dist`
- 紧急回退前端来源：`TOS_FRONTEND_SOURCE=recovered`
- 后端源码打包来源：`../tms-backend`
- 本机后端地址：`http://127.0.0.1:8000`，用于 Hybrid 模式下的本机执行接口，或显式 local mode 联调

开发态 `npm run dev` 只启动 Electron。前端 hybrid/local/server 模式由 `../tms-frontend` 控制；默认 `npm run dev:frontend` 使用 Hybrid 模式，服务器共享数据接口读远程，本机执行接口仍连接 `http://127.0.0.1:8000`。只有显式运行根目录 `npm run dev:frontend:server` 时才读取 `.env.server`；纯本地联调使用 `npm run dev:frontend:local`。同一时间 `5174` 只运行一种模式；根目录入口见 `../docs/engineering-entrypoints.md`。

## 账号服务连接

- Electron renderer 不直接请求 Java 账号服务。正式包通过 `file://` 加载，直接请求会产生 `Origin: null`；账号请求统一经 `preload.js` 的受限 IPC 转发到主进程 `identity-transport.js`。
- 开发态默认账号服务地址为 `http://127.0.0.1:8080`。正式包使用 `TOS_IDENTITY_API_URL`；若未设置，仅可从 HTTPS `TOS_REMOTE_BACKEND_URL` 的 `/tos/desktop-api` 自动推导 `/tos/identity-api`。
- 非回环地址只接受 HTTPS。不要为了桌面端放开 Java CORS 的 `null` Origin，也不要把 Cookie、Bearer 或密码写入 renderer 存储和诊断日志。
- opaque Bearer 只保存在 Electron 主进程内存；Cookie 由 `session.defaultSession` 管理。401、注销、密码重置和 renderer 清会话都会清除主进程令牌。
- 主窗口主框架只允许开发态固定 `http://localhost:5174/` 或打包态精确 `dist-frontend/index.html`（可变 hash）；其他导航一律阻止，只有既有外链白名单允许的地址会交给系统浏览器。身份和后端 IPC 还会再次校验 `senderFrame.url` 与该入口一致。

### Run Observer 可信设备身份

- 本机日志取证 helper 使用独立的 Ed25519 设备密钥。公钥以 SPKI DER Base64 绑定到账号，PKCS#8 私钥只允许经 Electron `safeStorage` 加密后写入 `userData/run-observer/trusted-device/device-identity.json`；Windows 由 DPAPI 提供系统级加密。系统加密不可用时 fail closed，不允许明文降级。
- 用户在已登录 Web 中点击下载小助手后，网页保存不含秘密的短时自动绑定意图；安装并启动后，网页经受信任的 localhost 接口生成一次性设备码、以当前登录会话自动批准，并立即通知 helper 持设备私钥领取凭证。个人主页和独立手动配对页不再提供绑定按钮。`deviceCode`、`userCode`、签名 challenge 和 Helper token 都不持久化，也不得进入诊断日志。
- 配对成功后，helper 用设备私钥签署服务端 challenge，换取短期 `Helper` token。该 token 仅用于 Run Observer 注册、取证轮询和取证响应，不复用用户 Bearer；网页关闭后可按设备绑定续期。
- 每个远程取证请求必须带服务端持久化租约的 `leaseId`；helper 的 fulfilled、unavailable、denied、failed 响应原样回传该值，并按 `requestId + leaseId` 写本机有界 outbox，确保服务重启或续租后不会把旧响应误认成新租约结果。
- 注销或用户切换会立即清除内存 Helper token，但不会删除设备私钥。网页会按不可变 `userId` 校验本机当前绑定并自动选择或创建该账号自己的 binding；同账号换电脑时，仅在新 helper 真正领取凭证后替换旧绑定。稳定 `instanceId` 只保留为运行 metadata，不参与授权判断。
- Web 自动配对只开放固定 Identity 路径 `/api/v1/device-pairings/authorization|approve`，并且 localhost 只接受受信任 TOS Origin；renderer 不能访问匿名配对启动、设备签名或 Helper token 兑换接口。

### 正式包端点配置

正式包按以下顺序读取端点，环境变量优先：

1. `TOS_IDENTITY_API_URL`、`TOS_REMOTE_BACKEND_URL`
2. 安装目录 `resources/tos-endpoints.json` 中的 `identityApiUrl`、`remoteBackendUrl`

配置文件是只读输入：主进程不会创建或修改它，只读取固定文件名；文件必须是普通文件、不能是符号链接、不得超过 16 KiB，并且只能包含上述两个字符串字段。安装包只把模板放到 `resources/tos-endpoints.example.json`，不会携带生效的 `tos-endpoints.json`；部署人员应在目标机器复制、修改并保存为同目录 `tos-endpoints.json`。

```json
{
  "identityApiUrl": "https://tos.example.com/tos/identity-api",
  "remoteBackendUrl": "https://tos.example.com/tos/desktop-api"
}
```

远程地址必须使用 HTTPS，不能包含用户名、密码、query 或 fragment；业务后端路径固定为 `/tos/desktop-api`，身份服务路径固定为 `/tos/identity-api`。若只配置远程业务后端，身份服务地址会在同一 origin 自动推导。正式包全远程运行还需设置 `TOS_DESKTOP_BACKEND_MODE=remote`。

`TOS_DESKTOP_BACKEND_MODE=remote` 是 fail-closed：远程地址缺失或校验失败时，主进程不会回退或启动 `127.0.0.1:8000`，启动接口和 URL 查询 IPC 都会返回可见的配置错误。

远程 FastAPI 的 JSON 请求通过 `backend-json-transport.js` 转发，只允许主窗口、固定配置 origin 下的 `/tos/desktop-api/api/**`，并复用身份 transport 中的主进程 Bearer；401 会清空同一会话。桥接不接收 renderer 自定义 header 或目标 URL。

远程 multipart、Blob 和直接文件下载通过 `backend-binary-transport.js` 的显式 method/path 白名单执行。上传文件由 renderer 通过 `MessagePort` 分块发送，主进程逐块 pull/ack 形成背压；主进程独占 HTTPS origin 和 Bearer，renderer 不能提交绝对 URL、credential query、本机路径或自定义认证头。程序化 Blob 最大 128 MiB；用户下载直接流式写入 Downloads 下隐藏 `.part`，校验非空且不是 HTML 后原子重命名，并采用冲突安全文件名。取消、上传/下载空闲超时、30 分钟处理超时和 401 会话失效统一通过受限 IPC 返回。

本机 Electron 后端和纯浏览器仍使用原有本地或同源 Web transport；只有目标为正式 HTTPS `/tos/desktop-api` 的远程 Electron 请求自动切换主进程安全通道。头像仍使用独立的受限小型二进制身份 transport，不把通用业务白名单扩展为任意 URL/header 通道。

Electron 启动的本机业务后端默认注入 `TOS_PROCESS_HISTORY_ARCHIVE_MODE=disabled`。开发环境可从 Git 忽略的 `.tos-local/config/process-history-archive.env` 读取合法私有配置；显式进程环境优先。无效私有配置不会阻断业务后端启动，也不会回显或继续注入其中的 URL、writer、Token，而是通过归档 readiness 的脱敏 issue 暴露。

## 常用命令

```powershell
npm run dev
npm run build:frontend
npm run pack
npm run verify:renderer-package
npm run verify:release-package
```

生产发布前完整验证：

```powershell
npm run build:win
```

`build:win` 当前会依次执行：

- `build:backend-runtime`
- `build:frontend`
- `clean:update-artifacts`
- `electron-builder --win --x64`
- `verify:renderer-package`
- `write:update-changelog`
- `write:manual-downloads`
- `verify:release-package`

发布前还应手动验证 Electron 启动、后端 `/health`、主要 Excel 模块上传/处理/下载、更新状态和诊断导出。

## 打包与发布边界

以下区域属于发布敏感配置，修改前需要先说明影响面和回退方案：

- `main-simple.js`
- `preload.js`
- `package.json`
- `scripts/`
- `electron-builder`
- 自动更新 feed
- `manual-downloads.json`
- `update-changelog.json`
- COS/CDN 或 GitHub Releases 下载地址
- `TOS_FRONTEND_SOURCE`
- NSIS 配置
- TOS 轻量在线安装器、完整安装包和 payload 生成脚本

当前正式交付产物以安装版为主。免安装 zip 作为安装包被系统拦截时的人工下载兜底，不参与自动安装。
`manual-downloads.json` 是免安装 zip 的人工兜底下载清单，由 `write:manual-downloads` 在正式构建链路中生成，并由 `verify:release-package` 校验版本、URL、sha512 和 size。

## 桌面安装包链路

- `scripts/build-tos-desktop-nsis-installer.ps1` 生成 TOS 轻量在线安装器 `TOS-Desktop-Setup.<version>.exe` 和 `TOS-Desktop-Payload.zip`；安装时按 payload sha256 从配置 URL 下载并校验。
- `scripts/build-tos-desktop-full-nsis-installer.ps1` 生成完整安装包 `TOS-Desktop-Full-Setup.<version>.exe`；payload 内置在安装包里，适合网络下载受限场景。
- 后端系统配置下载接口位于 `/api/system/config/tos-desktop/*` 和 `/api/system/config/tos-desktop-full/download`，默认从 MinIO `downloads` bucket 读取安装器和 payload。
- 前端系统设置页默认使用 `https://ai.tomwell.net:56130/tos/tos-desktop/download` 与 `https://ai.tomwell.net:56130/tos/tos-desktop-full/download`，也可通过 Vite 环境变量覆盖。

完整离线安装包构建命令：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass `
  -File .\scripts\build-tos-desktop-full-nsis-installer.ps1
```

当前完整离线安装包输出：

```text
dist-tos-desktop-full/TOS-Desktop-Full-Setup.<version>.exe
```

完整包版本、大小和 sha256 以本次 `app-version.json`、构建输出和 `verify:release-package` 校验结果为准；不要沿用历史文档中的固定元数据。完整离线安装包在安装阶段解压内置 `TOS-Desktop-Payload.zip`，不会去 MinIO 下载 payload；应用启动后的业务 API 仍然连接远程 TOS 服务器后端。

## Automation module hot updates

The desktop app and the web automation helper keep the helper shell stable and use bundled automation modules by default. Remote module updates are opt-in.

- Local bundled modules still live under `automation-apps/` and are used when the server manifest is unavailable.
- Bundled automation app metadata is defined in `automation-apps/registry.json`. Current bundled apps are `microsoft-login-n8n-demo`, `playwright-console`, `shipping-automation-demo` and `dispatch-automation`.
- Remote module manifest is empty by default. Set `TOS_AUTOMATION_MODULE_MANIFEST_URL` and `TOS_AUTOMATION_MODULE_UPDATES=1` to enable it.
- Downloaded modules are cached under the user data directory in `automation-module-cache/<module-id>/<version>/app`.
- A module package is accepted only after the zip is downloaded, sha256 is verified when present, and the configured entry file exists after extraction.
- Build module packages with `npm run build:automation-modules -- --version <module-version>`; upload them with `python tms-backend/scripts/upload_automation_modules.py`.
- This is separate from the full/offline installer: users still install TOS normally, but future Shipping/Invoice/TC INV automation fixes can be shipped by updating module zip packages in MinIO.
- TOS 产品版本、bundled automation snapshot 元数据、helper/module 独立热更新版本是不同命名空间。不要用 `automation-apps/registry.json` 中的 module version 反推 `app-version.json`，也不要为了普通文档或自动化模块记录去手改产品版本文件。

上传服务器前必须先做本地安装校验：

```powershell
$installer = Resolve-Path .\dist-tos-desktop-full\TOS-Desktop-Full-Setup.*.exe
$target = "D:\software\TOS_full_verify"
if (Test-Path $target) { Remove-Item -LiteralPath $target -Recurse -Force }
Start-Process -FilePath $installer -ArgumentList "/S", "/D=$target" -Wait
Test-Path "$target\TOS.exe"
Test-Path "$target\resources\app.asar"
Test-Path "$target\resources\backend\main.py"
Test-Path "$target\resources\automation-launcher"
Test-Path "$target\resources\automation-apps\shipping-automation-demo\server.mjs"
```

## 独立运行边界

这些目录有独立运行和打包边界，修改前先读对应 README、registry 和启动脚本：

- `automation-apps/`
- `automation-launcher/`
- `browser-plugins/`
- `external-apps/`

不要修改 `archive/legacy-packaging/`，除非任务明确处理历史打包方案。

`automation-apps/shipping-automation-demo/po-auto-download/` 是 PO 自动下载的独立执行器模块。主 `server.mjs` 只做薄路由挂载；Excel 解析、登录态获取、请求式查询、后续下载和落盘逻辑保持在该子目录内。当前链路优先纯 HTTP 请求：登录、打开 `InvoicesView.jsp`、提交 `InProgressInvoices` 筛选并保存返回 HTML；只有纯请求下载接口无法闭环时，才补浏览器点击兜底。

当前 `shipping-automation-demo` 已拆出的业务模块还包括：

- `modules/infornexus-auto-add/`：Eric Infornexus 自动搜索添加能力，当前 canonical 前端入口是 `/#/eric-infornexus`。
- `modules/tc-inv-automation/`：VENT+YUEN TAI Trade Card INV amount 自动化，对应 `/api/run-tc-inv-file`。
- `modules/xo-tc-inv-automation/`：XO Trade Card INV amount 自动化，对应 `/api/run-xo-tc-inv-file`。
- `modules/packing-list-auto-download/`：Packing List 下载，对应 `/api/run-packing-list-auto-download-file`。
- `modules/inspection-report-auto-download/`：验货报告下载，对应 `/api/run-inspection-report-auto-download-file`。
- `modules/dispatch-automation/`：历史兼容 Dispatch 执行器模块，对应 `/api/run-dispatch-automation-file`，不作为当前新增前端入口命名来源。

独立 `dispatch-automation` executor 当前包含 `modules/dispatch-automation/`、`modules/packing-list-auto-download/`、`modules/packing-list-dispatch-automation/`、`modules/tc-inv-automation/`、`modules/xo-tc-inv-automation/` 和 `modules/sample-automation/` 等业务目录。`automation-apps/dispatch-automation/modules/sample-automation/` 是样品自动化的独立业务目录，当前以 VENT Infor Nexus 自动化为功能基线，对应 `/api/run-sample-automation-file`。前端物理副本位于 `tms-frontend/src/pages/sample-automation/`。后续样品流程微调只改这两个样品目录，不回写 VENT 的 `shipping-automation` 页面或 `shipping-automation-demo` 执行器。

修改这些模块时需要同步核对前端入口、`tms-electron-app/automation-apps/registry.json`、运行记录写入、直连 fetch 白名单和模块 README。服务器 Docker Compose 发布包不包含这些桌面自动化模块，相关修复需要走 Electron/automation helper 交付链路。

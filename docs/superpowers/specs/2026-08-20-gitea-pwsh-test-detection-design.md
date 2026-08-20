# Gitea PowerShell 测试运行时检测设计

## 背景

Gitea `tos-check` 使用 EulerOS/Linux runner 执行 `npm run check`。服务器打包测试中的“Node 到 PowerShell 临时文件边界”用例在所有非 Windows 环境都直接调用 `pwsh`。当前 runner 未安装 PowerShell，因此测试以 `spawn pwsh ENOENT` 失败，后续 `semantic-release` 不会执行。

## 目标

- Windows 开发机继续真实执行 Node 到 PowerShell 的边界测试。
- Linux/macOS 环境存在 `pwsh` 时继续执行该测试。
- 非 Windows 环境没有 `pwsh` 时，将该用例明确标记为跳过，而不是令整套服务器打包测试失败。
- 其余服务器打包测试保持执行，部署脚本和生产运行逻辑不变。

## 设计

仅修改 `scripts/engineering/package-server-update.test.mjs`：

1. 使用同步、无输出的运行时探测确认候选 PowerShell 命令是否可启动。
2. Windows 依次选择 `pwsh.exe`、`powershell.exe`；非 Windows 仅选择 `pwsh`。
3. 边界测试在找到解释器时按原逻辑执行；没有解释器时通过 Node test context 标记为 `skip`，并给出明确原因。
4. 不修改 `.gitea/workflows/tos-check.yml`，不在 Linux runner 安装额外系统包。

## 错误处理

- 只有“解释器不存在”会触发跳过。
- 已找到解释器但 PowerShell 脚本解析、换行标准化、UTF-8 BOM 或临时文件清理失败时，测试仍必须失败。
- 探测过程不输出路径、环境变量或其他可能包含敏感信息的内容。

## 验证

1. 先通过隔离环境复现当前 `spawn pwsh ENOENT` 失败。
2. 增加运行时选择测试，覆盖“非 Windows 且无 `pwsh` 返回不可用”以及 Windows 候选回退。
3. 运行 `npm run test:server-package`，确认 Windows 本机仍真实执行边界测试并通过。
4. 运行 `npm run check`，确认全仓检查无回归。
5. 推送并合并到 Gitea `main`，确认 EulerOS runner 将该项记为跳过且工作流继续进入 `semantic-release`。

## 不在本次范围

- 不为 Gitea runner 安装 PowerShell。
- 不新增 Windows runner。
- 不修改北京服务器部署入口、发布令牌或服务器运行配置。
- 不处理现有 6 份未提交规划文档。

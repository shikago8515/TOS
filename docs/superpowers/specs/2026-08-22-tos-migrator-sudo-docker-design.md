# TOS 后端迁移器 sudo Docker 兼容设计

## 背景

生产运维账号 `obito_li` 不能直接访问 Docker socket，但已具备非交互式 `sudo -n docker` 能力。当前迁移器的三个 CLI 动作固定通过 `_subprocess_run()` 执行 `docker`，导致在线 `inventory` 在进入容量和 SQLite 基线前安全失败。内部迁移函数通过 `RunCommand` 注入测试替身，该接口已经覆盖固定容器、固定源路径、容量门禁和发布补偿，不应改变。

## 目标

- POSIX 上从迁移器 CLI 发出的固定 Docker 命令统一执行为 `sudo -n -- docker ...`。
- Windows 保持直接执行 `docker ...`，继续支持离线契约测试。
- 保持 `inventory|copy|verify` 三动作、参数、输出和脱敏错误不变。
- 保持内部 `RunCommand` 注入收到的命令仍以 `docker` 开头，避免改变现有安全测试和业务逻辑。
- 修正生产 Runbook 工具准备阶段重复归档校验的 Python 缩进，使所有 manifest 和工具哈希读取都发生在打开的 `tarfile` 上下文内。

## 方案

只在 CLI 最后一层 `_subprocess_run()` 做平台适配：

1. 先验证命令非空且第一个元素精确为 `docker`；任何其他命令不调用子进程并抛出受控迁移状态错误。
2. `os.name == "nt"` 时原样调用 `docker ...`。
3. 其他平台调用 `sudo -n -- docker ...`，不先尝试直接 Docker，也不在失败后回退重试。
4. 保留 `capture_output=True`，CLI 顶层继续只返回固定错误 `Migration action failed safely.`，不输出 `sudo` 或 Docker 的原始 stderr。

该边界不新增环境变量、CLI 参数、服务器 wrapper 或 Docker group 成员关系。`sudo -n` 不会等待密码输入；sudoers 或 Docker 不满足条件时立即安全失败。

## 测试

先增加失败回归测试，再实现：

- POSIX `_subprocess_run()` 精确调用 `sudo -n -- docker ...`，且参数顺序不变。
- Windows `_subprocess_run()` 继续调用直接 `docker ...`。
- 空命令和非 Docker 命令不调用 `subprocess.run()`，只产生受控错误。
- `sudo`/Docker 非零退出时，CLI 仍只输出固定脱敏错误。
- Runbook 测试提取工具准备阶段的 Python 校验块，用真实临时归档执行，证明两个工具哈希在有效 `tarfile` 上下文中校验。

实现后运行迁移器专项测试、`npm run test:server-storage`、`npm run test:server-package`、相关 Python 编译检查和 scoped diff 检查。

## 集成与生产边界

修复提交合并到 Gitea `main` 后，从 clean `main` 生成新标准服务器包，核验 branch、commit、dirty 状态、归档 SHA 和工具哈希。新包上传到新的迁移编号 `tos-backend-20260822-02`，不覆盖或清理 `tos-backend-20260822-01` 的失败现场。

重新上传不构成停机授权。新编号的在线只读预检通过后，必须再次报告容量、基线和预计维护窗口，获得明确授权后才能停止旧容器。

## 不做的范围

- 不把 `obito_li` 加入 Docker group，不修改 Docker socket 或 sudoers。
- 不安装服务器 wrapper，不修改标准包中的其他部署逻辑。
- 不删除第一次预检留下的工具、缓存或状态文件。
- 不修改产品版本，不执行普通应用部署，也不触及 `/home/obito_li/TOS` 之外的业务目录。

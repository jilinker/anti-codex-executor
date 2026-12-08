# Codex Executor Plugin

Antigravity 原生插件，用于实现「Antigravity 编排大脑 + Codex 全流程执行子代理」协同工作流，并提供右侧 **Codex 控制台** 交互面板。

## 使用 Agent 一键安装 / 卸载（推荐）

将下方对应提示词直接复制发送给 **Antigravity**（或任意 Coding Agent），即可全自动完成环境校验、依赖安装、插件部署或安全卸载。

### 安装提示词

````text
请帮我完整安装并配置 Antigravity 原生插件 `codex-executor`（仓库：`https://github.com/jilinker/anti-codex-executor`），严格按以下步骤执行：

1. 检查基础运行环境
   - 检查 `git`、`node`（建议 >= 20）、`npm` 是否可用；若 `node`/`npm` 未在默认 PATH 中，先检查 `~/.vfox/sdks/nodejs/bin`、`~/.volta/bin`、`~/.asdf/shims`、`~/.local/share/mise/shims`、`~/.nvm/current/bin`、`/opt/homebrew/bin`、`/usr/local/bin` 等常见版本管理器目录。
   - 若缺失 `git` 或 `node` >= 20，先提示我并协助安装，再继续后续步骤。

2. 优先校验并安装 Codex CLI（关键前置条件）
   - 执行 `command -v codex && codex --version` 校验本机是否已安装 OpenAI Codex CLI。
   - 若不存在或不可用，先完成安装：
     - macOS 且已安装 Homebrew 时优先执行 `brew install --cask codex`（若失败或无 Homebrew，则回退 `npm install -g @openai/codex`）；
     - Linux / 其他平台执行 `npm install -g @openai/codex`。
   - 安装完成后再次执行 `command -v codex && codex --version` 确认可正常调用，并校验版本输出。
   - 检查本机 Codex 登录态（例如 `~/.codex/auth.json` 或执行 `codex login status`）：若未登录，明确提示我稍后执行 `codex login` 完成登录（不要因此中断插件安装）。

3. 下载并安装 `codex-executor` 插件
   - 默认目标插件目录为 `~/.gemini/config/plugins/codex-executor`。
   - 优先确认本地是否已有克隆好的 `anti-codex-executor` 仓库；若没有，克隆 `https://github.com/jilinker/anti-codex-executor.git`（若因私有仓库或网络鉴权失败，自动回退尝试 `git@github.com:jilinker/anti-codex-executor.git`）：
     - 可直接克隆到 `~/.gemini/config/plugins/codex-executor`，或克隆到我的常用代码工作区后运行 `./scripts/install.sh`（默认会保留已有 `.data/` 运行数据并生成 `.install-source.json` 以便后续控制台内在线更新）。
     - 若 `~/.gemini/config/plugins/codex-executor` 已存在且是干净的 Git 仓库，先执行 `git pull --ff-only` 更新到最新；若是非 Git 目录且包含 `.data/`，先询问我是否备份 `.data/` 后再覆盖安装。
   - 在插件（或源仓库）目录执行依赖安装与前端构建：
     - 若使用工作区仓库：运行 `bash ./scripts/install.sh`（内部会自动执行 `npm ci`/`npm install`、`npm run build` 并同步至 `~/.gemini/config/plugins/codex-executor`）。
     - 若直接克隆至插件目录：运行 `npm ci && npm run build`（无锁文件则 `npm install && npm run build`）。
   - 确保 `bin/codex-mcp-server` 拥有可执行权限（`chmod +x bin/codex-mcp-server`）。

4. 校验安装产物并重载 Antigravity MCP 服务
   - 校验 `~/.gemini/config/plugins/codex-executor` 下 `plugin.json`、`mcp_config.json`、`dist/console.html`、`bin/codex-mcp-server` 均存在且非空。
   - 若当前环境存在 `ANTIGRAVITY_LS_ADDRESS` 与 `ANTIGRAVITY_CSRF_TOKEN`，调用 Language Server 的 `RefreshMcpServers` 接口重载 `codex-executor_console`；否则提示我在 Antigravity 的 **Settings → Plugins / MCP Servers** 中手动刷新或重启应用。
   - 最后清晰汇报：
     - Codex CLI 路径、版本与登录状态；
     - `codex-executor` 插件版本、安装方式与目录路径；
     - MCP 重载结果，并提示我在右侧「Codex 控制台 → 设置与更新」中点击「一键触发预授权测试」，对 `codex_run` 授权一次 **Always Allow** 即可开始使用。
````

### 卸载提示词

````text
请帮我安全卸载 Antigravity 插件 `codex-executor`，严格按以下步骤执行：

1. 探测当前安装方式与关联数据（先检查不直接删除）
   - 检查 `~/.gemini/config/plugins/codex-executor` 是否存在，判断其安装形态：
     - 是否为软链接（`--link` 模式指向某个源仓库）；
     - 是否存在 `.install-source.json`（同步安装模式，记录了 `sourceRepo` 源仓库路径）；
     - 是否直接为 Git 克隆目录或普通目录；
     - 是否存在 `.data/` 目录（包含偏好设置与历史 Codex 运行日志/任务记录）以及大小。
   - 检查本机是否安装有 `codex` CLI 及 `~/.codex` 配置目录。

2. 向我确认清理范围（未确认前禁止执行破坏性删除）
   - 明确列出探测到的路径并询问我确认以下选项：
     1. 是否需要保留或备份 `~/.gemini/config/plugins/codex-executor/.data/` 中的历史任务与偏好配置；
     2. 若存在独立的源仓库目录（`sourceRepo`），是否一并删除源仓库（默认保留源码目录，仅卸载插件）；
     3. 默认**保留**本机 `codex` CLI 与 `~/.codex` 配置，仅在我明确要求时才卸载 Codex CLI（`brew uninstall --cask codex` 或 `npm uninstall -g @openai/codex`）。

3. 执行安全清理
   - 检查是否有指向 `~/.gemini/config/plugins/codex-executor/bin/codex-mcp-server` 或 `src/server.mjs` 的残留进程，如有则温和终止。
   - 按我的确认结果处理 `.data/` 备份后移除 `~/.gemini/config/plugins/codex-executor`（若为软链接，只删除软链接本身，严禁误删源仓库目录）。
   - 若我明确要求同时清理源仓库或卸载 Codex CLI，再按确认范围执行对应清理；不要直接覆写 `~/.gemini/config/config.json`。

4. 刷新服务并汇报结果
   - 若当前环境支持且插件已移除，尝试通过 `RefreshMcpServers` 刷新状态，或提示我在 Antigravity 的 **Settings → Plugins / MCP Servers** 中确认 `codex-executor` / `codex-executor_console` 已消失（必要时重启 Antigravity）。
   - 汇总输出：已清理的路径与进程、已备份或保留的数据目录、以及 Codex CLI 当前状态。
````

## 功能概览

- **Codex 全流程执行子代理**：将代码库探索、源码与调用链查询、代码修改重构、测试编写验证以及独立只读评审尽可能下沉由 Codex 承担，Antigravity 专注于需求澄清、方案拆解、差异核查与最终交付。
- **会话级执行模式控制**：每次对话首次派发前询问是否开启「全自动模式」；若用户未回复或未明确确认，默认走 **手动通知模式**（派发后结束本轮节省 Token，用户在控制台点击「通知验收」后再继续）。
- **右侧模型与参数配置面板**：读取本机 `~/.codex/config.toml` 与模型目录（默认 `gpt-6.2-astra / xhigh`，评审模型 `gpt-5.6-terra`），支持切换主模型、推理深度（`low` ~ `ultra`）、沙盒模式（`read-only` / `workspace-write` / `danger-full-access`）与 `--worktree` 隔离并持久化。
- **实时日志流控制台（默认跟随当前会话）**：派发任务后自动绑定并跟随当前 Antigravity 会话，默认只展示当前对话对应的 Codex 任务；右侧会话栏顶部提供「查看全部」开关（默认关闭），开启后可浏览或检索全部历史会话，支持结构化折叠命令、Markdown 排版切换、中止运行与一键通知 Antigravity 验收。
- **结构化 MCP 工具（单入口一次性授权）**：
  - `codex_open_console`：打开或刷新右侧/侧边栏控制台，内置「设置与更新」弹窗支持一键触发预授权与版本更新。
  - `codex_run`：统一调度工具，通过 `action`（`preferences` / `start` / `resume` / `review` / `wait` / `cancel`）完成全部操作；在 Antigravity 授权弹窗点一次 **Always Allow** 即可全流程免重复确认。
- **版本管理与面板内在线更新**：支持从面板顶部版本号或「设置与更新」中检查 GitHub/Git 远端更新，并在工作区干净时一键拉取最新代码、重装依赖、重新构建并自动同步到 Antigravity 插件目录。

## 安装与跨设备复用

### 方式一：工作区开发 + 一键同步安装（推荐）

```bash
git clone git@github.com:jilinker/anti-codex-executor.git
cd anti-codex-executor
./scripts/install.sh
```

脚本会自动安装依赖、执行 `npm run build`、同步产物至 `~/.gemini/config/plugins/codex-executor`，并生成 `.install-source.json` 记录源仓库路径，使控制台内「立即更新」可直接驱动源仓库拉取与再同步。

可选参数：
- `./scripts/install.sh --link`：以软链接方式挂载至插件目录（适合高频热开发）。
- `./scripts/install.sh --target <自定义插件目录>`：安装到指定路径。

### 方式二：直接克隆到 Antigravity 插件目录

```bash
git clone git@github.com:jilinker/anti-codex-executor.git ~/.gemini/config/plugins/codex-executor
cd ~/.gemini/config/plugins/codex-executor
npm ci
npm run build
```

## 版本发布管理

仓库使用统一脚本同步更新 `plugin.json`、`package.json`、`package-lock.json` 与 `CHANGELOG.md`：

```bash
# 仅升级版本号与更新日志（支持 patch | minor | major | x.y.z）
npm run version:bump -- patch

# 升级版本号并自动创建发布提交与 vX.Y.Z 标签
npm run version:bump -- patch --tag
```

## 面板内更新流程

1. 点击控制台顶部的版本号徽章（如 `v1.0.0`）或右上角「设置与更新」。
2. 在「3. 版本管理与在线更新」区域点击 **检查更新**，控制台会对比本地版本/提交与 Git 远端（或 GitHub Release）。
3. 发现新版本且本地工作区无未提交修改时，点击 **立即更新** 自动完成 `git pull --ff-only`、按需更新依赖、重新构建前端并同步至插件目录；若后端文件有变更，按提示刷新 MCP 服务即可生效。

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。

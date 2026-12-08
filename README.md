# Codex Executor Plugin

Antigravity 原生插件，用于实现「Antigravity 编排大脑 + Codex 全流程执行子代理」协同工作流，并提供右侧 **Codex 控制台** 交互面板。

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

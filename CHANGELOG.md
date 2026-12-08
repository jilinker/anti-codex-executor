# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-08

### Added
- 初始化独立可复用插件仓库与标准化目录结构（`bin/`、`src/`、`scripts/`、`skills/`、`assets/`）。
- 左右分栏 Codex 控制台 MCP App：支持模型与推理深度切换、结构化日志与 Markdown 排版渲染、折叠命令详情、默认跟随当前 Antigravity 会话并支持「查看全部」开关（默认关闭）、会话检索过滤及按范围批量清理。
- 单一入口 `codex_run` 调度工具（`preferences` / `start` / `resume` / `review` / `wait` / `cancel`）与控制台一次性预授权引导。
- 内置版本管理（`scripts/release.mjs`）、跨机一键安装同步脚本（`scripts/install.sh`）以及面板内版本展示与在线更新能力。

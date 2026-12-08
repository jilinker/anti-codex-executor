---
name: codex-executor
description: >-
  Use this skill when the user wants Antigravity to act as the orchestrator
  while delegating hands-on engineering tasks—including codebase exploration,
  source querying/investigation, code modification/refactoring, test writing
  and execution, and independent code review—to Codex as the primary execution
  subagent via the codex-executor plugin console and codex_run MCP tool (or
  codex exec fallback). Do not use this skill when the user explicitly requests
  Orca orchestration.
---

# Codex Executor Orchestration

Use Antigravity as the orchestration brain and treat **Codex** as the primary
execution subagent via the `codex-executor` plugin's `codex_run` MCP tool and
right-side **Codex 控制台** panel. Whenever practical, push concrete hands-on
repository work to Codex instead of doing deep exploration or multi-step edits
directly in Antigravity.

## Role Split

- **Antigravity (Orchestrator)**: Clarify intent, confirm execution mode
  (Full-Auto vs. Manual Notification) once per conversation, break work into
  clear task briefs, inspect final diffs/results, drive rework if needed, and
  deliver the final summary.
- **Codex (Primary Execution Subagent)**: Handle concrete repository work as a
  subagent across the full lifecycle:
  - **Exploration（代码库探索与架构梳理）**: Use `sandbox: "read-only"` to
    map modules, trace entrypoints, and summarize conventions before planning.
  - **Querying（源码检索、调用链定位与问题排查）**: Use `sandbox: "read-only"`
    to answer code questions, trace call paths, inspect configs/logs, and locate
    root causes.
  - **Modification（功能实现、重构与 Bug 修复）**: Use `sandbox: "workspace-write"`
    (and optional `worktree: true`) to implement scoped changes following
    project conventions.
  - **Testing（编写/运行测试与构建验证）**: Author unit/integration tests,
    run builds/linters/test suites, and report exact pass/fail evidence.
  - **Independent Review（独立代码评审）**: Use `action: "review"` for
    read-only uncommitted, branch, or commit reviews.

## Primary Execution Path (Plugin MCP Tools)

Note: All Codex execution actions are consolidated under ONE MCP tool
`codex_run` in the `codex-executor_console` server (so the user only needs to
grant **Always Allow** once), alongside `codex_open_console` for the panel.

### 1. Read Panel Preferences & Ask Execution Mode (Once Per Conversation)

1. Call `codex_run({ action: "preferences" })` first so Antigravity always
   respects the model, reasoning effort (`default: gpt-6.2-astra / xhigh`),
   review model (`default: gpt-5.6-terra`), sandbox, `autoApprove`, and
   `worktree` option chosen by the user in the right-side **Codex 控制台** panel.
2. **Once-Per-Conversation Full-Auto Mode Inquiry (Mandatory Before First Dispatch)**:
   - Before dispatching the **first** Codex task in a conversation, ask the user
     whether to enable **全自动模式（Full-Auto）** for this conversation
     (combining this question into the plan confirmation `ask_question` if one
     is already needed so the user is not prompted twice):
     - **手动通知模式（默认）**：派发任务后结束当前轮次以节省 Token，用户在右侧「Codex 控制台」查看实时日志，完成后点击「通知验收」再继续验收。
     - **全自动模式**：派发任务后由 Antigravity 自动轮询等待完成并直接衔接核查与测试（适合无人值守或小步快速任务）。
   - **Default on No Reply / Unspecified Choice**: If the user does not reply
     to the Full-Auto inquiry, skips the option, or has not explicitly enabled
     Full-Auto for the current conversation, **always default to 手动通知模式
     （Manual Notification）**.
   - Re-use the confirmed conversation mode for subsequent Codex dispatches in
     the same conversation unless the user changes it.

### 2. Scope Task & Confirm Plan (Complex Tasks)

1. For simple exploration/querying tasks, after confirming the conversation mode
   (or proceeding directly under the already-confirmed mode / default manual
   mode when a quick read-only lookup is explicitly requested), dispatch right
   away with `sandbox: "read-only"`.
2. For multi-file, architectural, or non-trivial write tasks, present the task
   breakdown (subtasks, allowed vs. forbidden files, key conventions/rules,
   acceptance criteria, active panel model/effort) and confirm via
   `ask_question` before dispatching (combining with the Full-Auto inquiry if
   not yet asked in this conversation).
3. If the user wants to inspect or adjust options visually, call
   `codex_open_console` to open the right-side **Codex 控制台** panel.

### 3. Dispatch to Codex (Opens Live Right-Side Panel)

Author a self-contained task brief covering Goal, Scope & Files (allowed vs.
do-not-touch), Constraints & Conventions (explicitly include project comment
and style rules), Acceptance Criteria, and Output Format, then call (always pass
`conversationId` using the current Antigravity `Conversation ID` from
`<user_information>` so the right-side **Codex 控制台** panel tracks this
conversation by default):

- **Exploration / Querying / Implementation / Testing**:
  `codex_run({ action: "start", title, cwd, conversationId, prompt, ...optionalOverrides })`
  (Use `sandbox: "read-only"` for pure exploration/query tasks; omit `model`,
  `reasoningEffort`, `sandbox`, `worktree`, and `autoApprove` when following
  the panel's saved preferences for write/test tasks.)
- **Independent Code Review**:
  `codex_run({ action: "review", cwd, conversationId, target, base, commit, prompt, title })`

On the **first** Codex dispatch in a conversation (or whenever the user asks to
open/focus the panel), call `codex_open_console({ conversationId, runId })` so
the right-side **Codex 控制台** panel binds to and follows the current
Antigravity conversation by default (showing only this conversation's Codex
sessions unless the user toggles **查看全部**). Once bound, subsequent
dispatches in the same conversation only need `codex_run` with the same
`conversationId`—the panel automatically discovers new runs for that
conversation.

The plugin automatically passes `--skip-git-repo-check` when `cwd` is outside
a Git repository. Never run `git init` in an empty or non-Git directory just to
invoke Codex.

### 4. Hand Back for Manual Notification (Default) vs. Full-Auto Wait

1. **Default — Manual Notification Mode (Save Tokens)**:
   Unless the user **explicitly enabled 全自动模式（Full-Auto）** in this
   conversation (or explicitly asked to wait for this specific run), **do NOT
   call `codex_run({ action: "wait", ... })`** after `start` / `resume` /
   `review`. End your turn right away: report `runId`, active model/effort,
   `sandbox`, and `cwd`, and tell the user they can watch live logs in the
   right-side **Codex 控制台** panel and click **`通知验收`** (or reply in
   chat) once finished.
2. **When Verification Is Triggered (or Full-Auto Mode Was Explicitly Confirmed)**:
   - On user notification (`通知验收`) or follow-up check: call
     `codex_run({ action: "wait", runId, timeoutSec: 5 })` to fetch `status`,
     `sessionId`, and `lastMessage`.
   - Only when Full-Auto mode was explicitly confirmed by the user (or the user
     explicitly asked to wait): call `codex_run({ action: "wait", runId, timeoutSec: 55 })`
     (repeating only while `status === "running"`).
3. **Interrupted, Cancelled, or Failed Runs (Do NOT Auto-Restart)**:
   Even in Full-Auto mode, if `codex_run({ action: "wait", ... })` returns
   `status: "cancelled"` or `status: "failed"`, or if a run is interrupted or
   stalled, Antigravity must **NEVER** automatically call `codex_run`
   (`start` / `resume`) to re-run it. Instead:
   - Immediately report the current status, failure/cancellation reason or log
     tail, and any partial file changes in `cwd`.
   - Use `ask_question` to ask the user how to proceed:
     1. `(Recommended) 原会话续跑` (`codex_run({ action: "resume", ... })`, when `sessionId` is available)
     2. `重新发起任务` (`codex_run({ action: "start", ... })`, optionally adjusting prompt or model)
     3. `由 Antigravity 直接接管处理`
     4. `保持中止 / 放弃任务`
4. Never accept a `succeeded` run blindly:
   - Read `lastMessage` returned by `codex_run({ action: "wait", ... })`.
   - For write/test runs, verify `git status` / `git diff` (if Git repo) or
     modified files, and run relevant build/test commands if not already proved
     in Codex's output.

### 5. Rework Loop (Only for Completed Runs Failing Verification)

If post-run verification of a `succeeded` run finds defects or convention
violations (never auto-rework after user cancellation or interruption):

1. Prepare concrete, file-and-line feedback.
2. Call `codex_run({ action: "resume", runId, cwd, conversationId, prompt: feedback })` to
   continue the same Codex session rather than starting cold.
3. Follow the conversation's confirmed mode: if Full-Auto was explicitly enabled,
   wait with `codex_run({ action: "wait", runId, timeoutSec: 55 })`; otherwise
   hand back for manual **`通知验收`**. Cap rework at 2 rounds; if still not
   converged, fix directly or escalate to the user.

### 6. Deliver

Summarize what was delegated to Codex (exploration, query, modification,
testing, or review), which Codex model/effort ran, the files changed or key
findings, verification command results, and any remaining follow-ups.

## Fallback Path (If Plugin MCP Server Is Unavailable)

If the `codex-executor` MCP server is disabled or disconnected:

1. Still confirm Full-Auto vs. Manual Notification once per conversation
   (defaulting to Manual Notification if unanswered).
2. Write the task brief to `<scratch>/codex-task-<slug>.md`.
3. Run directly in terminal (use `-s read-only` for exploration/querying and
   `-s workspace-write` for edits/tests; never use
   `--dangerously-bypass-approvals-and-sandbox`):
   ```bash
   codex exec -C <repo_dir> -m <model> -c model_reasoning_effort="<effort>" -s <sandbox> -o <scratch>/codex-result-<slug>.md - < <scratch>/codex-task-<slug>.md
   ```
4. Resume with `codex exec -C <repo_dir> resume --last ...` if rework is needed,
   and verify via `git diff` and tests as above.

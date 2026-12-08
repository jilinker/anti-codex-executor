---
name: codex-executor
description: >-
  Use this skill when the user wants Antigravity to act as the orchestrator
  (planning, task decomposition, verification) while delegating concrete coding,
  refactoring, test writing, or independent code review to Codex via the
  codex-executor plugin console and MCP tools (or codex exec fallback). Do not
  use this skill when the user explicitly requests Orca orchestration.
---

# Codex Executor Orchestration

Use Antigravity as the orchestration brain and the `codex-executor` plugin's
MCP server + right-side **Codex 控制台** panel as the execution surface. The
user can pick the Codex model, reasoning effort, sandbox mode, and `--worktree`
setting in the right-side panel and watch live Codex logs stream there.

## Role Split

- **Antigravity (Orchestrator)**: Inspect the codebase, break work into
  well-scoped tasks, confirm complex plans and active Codex settings with the
  user, dispatch tasks via MCP tools, inspect `git diff`, run build/test
  verification, decide whether to accept or resume for rework, and deliver the
  final summary.
- **Codex (Executor)**: Implement scoped changes, write tests, or perform an
  independent code review strictly within the task brief.

## Primary Execution Path (Plugin MCP Tools)

Note: All Codex execution actions are consolidated under ONE MCP tool
`codex_run` in the `codex-executor_console` server (so the user only needs to
grant **Always Allow** once), alongside `codex_open_console` for the panel.

### 1. Read Panel Preferences & Inspect Codebase

1. Call `codex_run({ action: "preferences" })` first so Antigravity always
   respects the model, reasoning effort (`default: gpt-6.2-astra / xhigh`),
   review model (`default: gpt-5.6-terra`), sandbox, `autoApprove`, and
   `worktree` option chosen by the user in the right-side **Codex 控制台** panel.
2. Inspect the relevant repository files before writing any task brief.

### 2. Confirm Plan & Model Selection (Complex Tasks)

For multi-file, architectural, or non-trivial tasks:

1. Present the task breakdown (subtasks, allowed vs. forbidden files, key
   conventions/rules, acceptance criteria) and the active panel model/effort.
2. Confirm with the user via `ask_question` before dispatching, offering quick
   model/effort overrides if they want to change from the panel setting
   (default `(Recommended) gpt-6.2-astra / xhigh`, `gpt-6.2-astra / high`,
   `gpt-6.2-astra / medium`, `gpt-5.6-terra / high`).
3. If the user wants to inspect or adjust options visually, call
   `codex_open_console` to open the right-side **Codex 控制台** panel.

### 3. Dispatch to Codex (Opens Live Right-Side Panel)

Author a self-contained task brief covering Goal, Scope & Files (allowed vs.
do-not-touch), Constraints & Conventions (explicitly include project comment
and style rules), Acceptance Criteria, and Output Format, then call:

- **Implementation / Analysis**:
  `codex_run({ action: "start", title, cwd, prompt, ...optionalOverrides })`
  (Omit `model`, `reasoningEffort`, `sandbox`, `worktree`, and `autoApprove`
  unless overriding the panel's saved preferences.)
- **Independent Code Review**:
  `codex_run({ action: "review", cwd, target, base, commit, prompt, title })`

When the right-side **Codex 控制台** panel is already open, it automatically
discovers newly started runs and streams live logs without needing an extra
`codex_open_console` call on every dispatch. Only call `codex_open_console({ runId })`
if the user has not opened the panel yet or explicitly asks to open/focus it.

The plugin automatically passes `--skip-git-repo-check` when `cwd` is outside
a Git repository. Never run `git init` in an empty or non-Git directory just to
invoke Codex.

### 4. Hand Back for Manual Verification (Default) & Verify

1. **Default — Do NOT Wait Automatically (Save Tokens)**:
   After `codex_run` (`start` / `resume` / `review`) returns `runId`, **do NOT
   call `codex_run({ action: "wait", ... })` unless the user explicitly
   requested auto-waiting** (e.g., "等它跑完直接验收"). Instead, end your turn
   right away: report `runId`, active model/effort, and `cwd`, and tell the user
   they can watch live logs in the right-side **Codex 控制台** panel and click
   **`通知验收`** (or reply in chat) once finished.
2. **When Verification Is Triggered (or Auto-Wait Was Requested)**:
   - On user notification (`通知验收`) or follow-up check: call
     `codex_run({ action: "wait", runId, timeoutSec: 5 })` to fetch `status`,
     `sessionId`, and `lastMessage`.
   - Only if the user explicitly asked for automatic completion in the original
     request: call `codex_run({ action: "wait", runId, timeoutSec: 55 })`
     (repeating only while `status === "running"`).
3. **Interrupted, Cancelled, or Failed Runs (Do NOT Auto-Restart)**:
   If `codex_run({ action: "wait", ... })` returns `status: "cancelled"` or
   `status: "failed"`, or if a run is interrupted or stalled, Antigravity must
   **NEVER** automatically call `codex_run` (`start` / `resume`) to re-run it.
   Instead:
   - Immediately report the current status, failure/cancellation reason or log
     tail, and any partial file changes in `cwd`.
   - Use `ask_question` to ask the user how to proceed:
     1. `(Recommended) 原会话续跑` (`codex_run({ action: "resume", ... })`, when `sessionId` is available)
     2. `重新发起任务` (`codex_run({ action: "start", ... })`, optionally adjusting prompt or model)
     3. `由 Antigravity 直接接管处理`
     4. `保持中止 / 放弃任务`
4. Never accept a `succeeded` run blindly:
   - Read `lastMessage` returned by `codex_run({ action: "wait", ... })`.
   - If `cwd` is already a Git repository, run `git status` and `git diff` to
     verify scope discipline and project conventions; otherwise inspect modified
     files directly.
   - Run the relevant build, lint, or test commands directly.

### 5. Rework Loop (Only for Completed Runs Failing Verification)

If post-run verification of a `succeeded` run finds defects or convention
violations (never auto-rework after user cancellation or interruption):

1. Prepare concrete, file-and-line feedback.
2. Call `codex_run({ action: "resume", runId, cwd, prompt: feedback })` to
   continue the same Codex session rather than starting cold.
3. Wait with `codex_run({ action: "wait", runId, timeoutSec: 55 })` (or hand
   back if manual verification), then re-verify with `git diff` and tests. Cap
   rework at 2 rounds; if still not converged, fix directly or escalate to the
   user.

### 6. Deliver

Summarize what was delegated, which Codex model/effort ran, the files changed,
verification command results, and any remaining follow-ups.

## Fallback Path (If Plugin MCP Server Is Unavailable)

If the `codex-executor` MCP server is disabled or disconnected:

1. Write the task brief to `<scratch>/codex-task-<slug>.md`.
2. Run directly in terminal (never use `--dangerously-bypass-approvals-and-sandbox`):
   ```bash
   codex exec -C <repo_dir> -m <model> -c model_reasoning_effort="<effort>" -s workspace-write -o <scratch>/codex-result-<slug>.md - < <scratch>/codex-task-<slug>.md
   ```
3. Resume with `codex exec -C <repo_dir> resume --last ...` if rework is needed,
   and verify via `git diff` and tests as above.

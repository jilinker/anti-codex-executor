/**
 * Codex 执行任务管理与偏好持久化模块
 * 负责子进程调度 实时日志落盘 会话标识提取及偏好存储
 *
 * @author ajie
 */

import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { loadCodexCatalog } from "./codex_catalog.mjs";

const VALID_SANDBOX_MODES = new Set([
  "read-only",
  "workspace-write",
  "danger-full-access",
]);

const VALID_EFFORTS = new Set([
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
]);

const MAX_RETAINED_RUNS = 200;
const MAX_TEXT_PREVIEW_BYTES = 131072;
const LOG_TAIL_BYTES = 8192;
const ANSI_ESCAPE_REGEX = /\x1B\[[0-?]*[ -/]*[@-~]/g;

/**
 * 规范化 Antigravity 会话标识
 *
 * @param value 原始会话标识值
 * @return 非空字符串或 null
 */
function normalizeConversationId(value) {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/**
 * 去除字符串中的 ANSI 控制序列以便界面清晰展示
 *
 * @param text 原始日志文本
 * @return 清理后的纯文本
 */
export function stripAnsi(text) {
  return String(text || "").replace(ANSI_ESCAPE_REGEX, "");
}

/**
 * 按字节上限安全截断文本
 *
 * @param text 待截断文本
 * @param maxBytes 允许的最大字节数
 * @param fromTail 是否保留末尾内容
 * @return 截断后的字符串
 */
function clampUtf8Text(text, maxBytes, fromTail = false) {
  const buf = Buffer.from(String(text || ""), "utf8");
  if (buf.length <= maxBytes) {
    return buf.toString("utf8");
  }
  const slice = fromTail
    ? buf.subarray(buf.length - maxBytes)
    : buf.subarray(0, maxBytes);
  return slice.toString("utf8");
}

/**
 * Codex 运行管理器
 *
 * @author ajie
 */
export class CodexRunManager extends EventEmitter {
  /**
   * 初始化运行管理器并恢复磁盘状态
   *
   * @param dataDir 插件持久化数据目录
   */
  constructor(dataDir) {
    super();
    this.dataDir = path.resolve(dataDir);
    this.runsDir = path.join(this.dataDir, "runs");
    this.prefsPath = path.join(this.dataDir, "preferences.json");
    this.runs = new Map();
    this.activeProcesses = new Map();
    this.ensureStorage();
    this.preferences = this.loadPreferences();
    this.loadRunsFromDisk();
  }

  /**
   * 确保存储目录存在
   */
  ensureStorage() {
    fs.mkdirSync(this.runsDir, { recursive: true });
  }

  /**
   * 获取当前默认配置偏好
   *
   * @return 基于本机目录初始化的默认偏好
   */
  getDefaultPreferences() {
    const catalog = loadCodexCatalog();
    return {
      model: catalog.defaults.model,
      reasoningEffort: catalog.defaults.reasoningEffort,
      reviewModel: catalog.defaults.reviewModel,
      sandbox: catalog.defaults.sandbox,
      worktree: Boolean(catalog.defaults.worktree),
      autoApprove: true,
    };
  }

  /**
   * 从磁盘读取并校验偏好设置
   *
   * @return 生效中的偏好对象
   */
  loadPreferences() {
    const defaults = this.getDefaultPreferences();
    try {
      if (!fs.existsSync(this.prefsPath)) {
        this.writeJsonAtomic(this.prefsPath, defaults);
        return defaults;
      }
      const raw = JSON.parse(fs.readFileSync(this.prefsPath, "utf8"));
      return this.normalizePreferences(raw, defaults);
    } catch {
      return defaults;
    }
  }

  /**
   * 校验并规范化偏好字段
   *
   * @param patch 待合并的偏好更新
   * @param base 基础偏好对象
   * @return 规范化后的偏好对象
   * @throws Error 当沙盒模式或推理深度不合法时抛出
   */
  normalizePreferences(patch, base) {
    const next = { ...base };
    if (patch.model !== undefined) {
      const m = String(patch.model).trim();
      if (!m) {
        throw new Error("model 不能为空");
      }
      next.model = m;
    }
    if (patch.reviewModel !== undefined) {
      const rm = String(patch.reviewModel).trim();
      if (!rm) {
        throw new Error("reviewModel 不能为空");
      }
      next.reviewModel = rm;
    }
    if (patch.reasoningEffort !== undefined) {
      const eff = String(patch.reasoningEffort).trim();
      if (!VALID_EFFORTS.has(eff)) {
        throw new Error(`不支持的推理深度 ${eff}`);
      }
      next.reasoningEffort = eff;
    }
    if (patch.sandbox !== undefined) {
      const sb = String(patch.sandbox).trim();
      if (!VALID_SANDBOX_MODES.has(sb)) {
        throw new Error(`不支持的沙盒模式 ${sb}`);
      }
      next.sandbox = sb;
    }
    if (patch.worktree !== undefined) {
      next.worktree = Boolean(patch.worktree);
    }
    if (patch.autoApprove !== undefined) {
      next.autoApprove = Boolean(patch.autoApprove);
    }
    return next;
  }

  /**
   * 更新并持久化用户偏好设置
   *
   * @param patch 需要修改的偏好字段
   * @return 保存后的完整偏好对象
   */
  savePreferences(patch) {
    const next = this.normalizePreferences(patch || {}, this.preferences);
    this.preferences = next;
    this.writeJsonAtomic(this.prefsPath, next);
    return { ...next };
  }

  /**
   * 获取当前偏好副本
   *
   * @return 当前偏好对象
   */
  getPreferences() {
    return { ...this.preferences };
  }

  /**
   * 原子写入 JSON 文件避免并发损坏
   *
   * @param filePath 目标文件路径
   * @param value 要序列化的对象
   */
  writeJsonAtomic(filePath, value) {
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(value, null, 2), "utf8");
    fs.renameSync(tmpPath, filePath);
  }

  /**
   * 启动时扫描历史任务并修正残留运行态
   */
  loadRunsFromDisk() {
    let entries = [];
    try {
      entries = fs.readdirSync(this.runsDir, { withFileTypes: true });
    } catch {
      return;
    }

    const loaded = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const metaPath = path.join(this.runsDir, entry.name, "meta.json");
      if (!fs.existsSync(metaPath)) {
        continue;
      }
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
        if (meta && meta.runId) {
          meta.conversationId = normalizeConversationId(meta.conversationId);
          if (meta.status === "running") {
            meta.status = "failed";
            meta.endedAt = new Date().toISOString();
            meta.error = "服务重启导致上次任务中断";
            this.writeJsonAtomic(metaPath, meta);
          }
          loaded.push(meta);
        }
      } catch {
        // 忽略损坏的历史任务目录
      }
    }

    loaded.sort((a, b) => String(b.startedAt || "").localeCompare(String(a.startedAt || "")));
    for (const item of loaded.slice(0, MAX_RETAINED_RUNS)) {
      this.runs.set(item.runId, item);
    }
  }

  /**
   * 列出最近任务摘要并按开始时间倒序返回
   *
   * @return 任务摘要数组
   */
  listRuns() {
    return Array.from(this.runs.values())
      .sort((a, b) => String(b.startedAt || "").localeCompare(String(a.startedAt || "")))
      .slice(0, MAX_RETAINED_RUNS)
      .map((meta) => ({ ...meta }));
  }

  /**
   * 获取指定任务的元数据
   *
   * @param runId 任务标识
   * @return 任务元数据
   * @throws Error 当任务不存在时抛出
   */
  getRun(runId) {
    const meta = this.runs.get(runId);
    if (!meta) {
      throw new Error(`未找到任务 ${runId}`);
    }
    return { ...meta };
  }

  /**
   * 解析待执行的 Codex 可执行文件名称或路径
   *
   * @return 可执行命令路径
   */
  getCodexExecutable() {
    const override = String(process.env.CODEX_BIN || "").trim();
    return override || "codex";
  }

  /**
   * 校验目标工作目录是否存在
   *
   * @param cwd 工作目录路径
   * @return 规范化后的绝对路径
   * @throws Error 当目录缺失或不存在时抛出
   */
  validateCwd(cwd) {
    const resolved = path.resolve(String(cwd || "").trim());
    if (!cwd || !fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`无效的工作目录 ${cwd}`);
    }
    return resolved;
  }

  /**
   * 向上检查目录是否位于 Git 仓库内部
   *
   * @param dir 目标目录绝对路径
   * @return 存在上级或当前 .git 标记时返回 true
   */
  isInsideGitRepository(dir) {
    let current = path.resolve(dir);
    while (true) {
      if (fs.existsSync(path.join(current, ".git"))) {
        return true;
      }
      const parent = path.dirname(current);
      if (parent === current) {
        return false;
      }
      current = parent;
    }
  }

  /**
   * 校验并发写保护防止同目录写冲突
   *
   * @param cwd 目标工作目录
   * @param sandbox 沙盒模式
   * @param worktree 是否启用隔离工作树
   * @throws Error 同目录已有运行中写任务且未启用 worktree 时抛出
   */
  assertNoConcurrentWriteConflict(cwd, sandbox, worktree) {
    if (sandbox === "read-only" || worktree) {
      return;
    }
    for (const meta of this.runs.values()) {
      if (
        meta.status === "running" &&
        meta.sandbox !== "read-only" &&
        !meta.worktree &&
        path.resolve(meta.cwd) === cwd
      ) {
        throw new Error(
          `目录 ${cwd} 已有运行中的写任务 ${meta.runId} 请等待完成或开启 worktree 隔离`
        );
      }
    }
  }

  /**
   * 创建任务目录并初始化持久化元数据
   *
   * @param params 初始化参数
   * @return 创建的任务元数据对象
   */
  createRunRecord(params) {
    const runId = `run-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
    const runDir = path.join(this.runsDir, runId);
    fs.mkdirSync(runDir, { recursive: true });

    const promptText = String(params.prompt || "");
    fs.writeFileSync(path.join(runDir, "prompt.md"), promptText, "utf8");
    fs.writeFileSync(path.join(runDir, "output.log"), "", "utf8");

    const meta = {
      runId,
      kind: params.kind,
      title: String(params.title || "Codex 任务").trim(),
      cwd: params.cwd,
      conversationId: normalizeConversationId(params.conversationId),
      model: params.model,
      reasoningEffort: params.reasoningEffort,
      sandbox: params.sandbox,
      worktree: Boolean(params.worktree),
      autoApprove: Boolean(params.autoApprove),
      status: "running",
      sessionId: params.initialSessionId || null,
      startedAt: new Date().toISOString(),
      endedAt: null,
      durationMs: null,
      exitCode: null,
      signal: null,
      error: null,
      reviewTarget: params.reviewTarget || null,
    };

    this.writeJsonAtomic(path.join(runDir, "meta.json"), meta);
    this.runs.set(runId, meta);
    this.pruneOldRuns();
    return meta;
  }

  /**
   * 裁剪内存中过旧的任务记录保持列表精简
   */
  pruneOldRuns() {
    if (this.runs.size <= MAX_RETAINED_RUNS) {
      return;
    }
    const sorted = Array.from(this.runs.values()).sort((a, b) =>
      String(b.startedAt || "").localeCompare(String(a.startedAt || ""))
    );
    for (const stale of sorted.slice(MAX_RETAINED_RUNS)) {
      if (stale.status !== "running") {
        this.runs.delete(stale.runId);
      }
    }
  }

  /**
   * 启动新的 Codex 非交互执行任务
   *
   * @param input 启动参数对象
   * @return 启动后的任务元数据
   */
  startRun(input) {
    const cwd = this.validateCwd(input.cwd);
    const prompt = String(input.prompt || "").trim();
    if (!prompt) {
      throw new Error("prompt 不能为空");
    }

    const prefs = this.preferences;
    const model = String(input.model || prefs.model).trim();
    const reasoningEffort = String(input.reasoningEffort || prefs.reasoningEffort).trim();
    const sandbox = String(input.sandbox || prefs.sandbox).trim();
    const worktree = input.worktree !== undefined ? Boolean(input.worktree) : Boolean(prefs.worktree);
    const autoApprove =
      input.autoApprove !== undefined ? Boolean(input.autoApprove) : Boolean(prefs.autoApprove);

    if (!VALID_EFFORTS.has(reasoningEffort)) {
      throw new Error(`不支持的推理深度 ${reasoningEffort}`);
    }
    if (!VALID_SANDBOX_MODES.has(sandbox)) {
      throw new Error(`不支持的沙盒模式 ${sandbox}`);
    }

    const inGitRepo = this.isInsideGitRepository(cwd);
    if (!inGitRepo && worktree) {
      throw new Error("开启 worktree 隔离要求工作目录位于 Git 仓库中");
    }

    this.assertNoConcurrentWriteConflict(cwd, sandbox, worktree);

    const meta = this.createRunRecord({
      kind: "exec",
      title: input.title || prompt.split(/\r?\n/)[0].slice(0, 48),
      cwd,
      conversationId: normalizeConversationId(input.conversationId),
      prompt,
      model,
      reasoningEffort,
      sandbox,
      worktree,
      autoApprove,
    });

    const runDir = path.join(this.runsDir, meta.runId);
    const lastMessagePath = path.join(runDir, "last_message.md");
    const args = [
      "exec",
      "-C",
      cwd,
      "-m",
      model,
      "-c",
      `model_reasoning_effort="${reasoningEffort}"`,
    ];
    if (sandbox === "workspace-write" && autoApprove) {
      args.push("--approve-for-me");
    } else {
      args.push("-s", sandbox);
    }
    args.push("-o", lastMessagePath);
    if (worktree) {
      args.push("--worktree");
    }
    if (!inGitRepo) {
      args.push("--skip-git-repo-check");
    }
    args.push("-");

    this.spawnCodexProcess(meta, args, prompt);
    return { ...meta };
  }

  /**
   * 基于历史会话继续执行返工或补充任务
   *
   * @param input 续跑参数对象
   * @return 新创建的续跑任务元数据
   */
  resumeRun(input) {
    const prompt = String(input.prompt || "").trim();
    if (!prompt) {
      throw new Error("prompt 不能为空");
    }

    let resolvedSessionId = String(input.sessionId || "").trim();
    let resolvedCwd = input.cwd ? this.validateCwd(input.cwd) : "";
    let prevMeta = null;

    if (input.runId) {
      prevMeta = this.getRun(input.runId);
      if (!resolvedSessionId && prevMeta.sessionId) {
        resolvedSessionId = prevMeta.sessionId;
      }
      if (!resolvedCwd) {
        resolvedCwd = this.validateCwd(prevMeta.cwd);
      }
    }
    if (!resolvedCwd) {
      throw new Error("必须提供 cwd 或有效的 runId");
    }

    const prefs = this.preferences;
    const model = String(input.model || prevMeta?.model || prefs.model).trim();
    const reasoningEffort = String(
      input.reasoningEffort || prevMeta?.reasoningEffort || prefs.reasoningEffort
    ).trim();
    const sandbox = prevMeta?.sandbox || prefs.sandbox;
    const worktree = prevMeta ? Boolean(prevMeta.worktree) : Boolean(prefs.worktree);

    if (!VALID_EFFORTS.has(reasoningEffort)) {
      throw new Error(`不支持的推理深度 ${reasoningEffort}`);
    }

    this.assertNoConcurrentWriteConflict(resolvedCwd, sandbox, worktree);

    let resolvedConversationId =
      normalizeConversationId(input.conversationId) ||
      normalizeConversationId(prevMeta?.conversationId);
    if (!resolvedConversationId && resolvedSessionId) {
      for (const candidate of this.listRuns()) {
        if (candidate.sessionId === resolvedSessionId && candidate.conversationId) {
          resolvedConversationId = candidate.conversationId;
          break;
        }
      }
    }

    const meta = this.createRunRecord({
      kind: "resume",
      title: input.title || `续跑 ${prevMeta?.title || resolvedSessionId || "最近会话"}`,
      cwd: resolvedCwd,
      conversationId: resolvedConversationId,
      prompt,
      model,
      reasoningEffort,
      sandbox,
      worktree,
      initialSessionId: resolvedSessionId || null,
    });

    const runDir = path.join(this.runsDir, meta.runId);
    const lastMessagePath = path.join(runDir, "last_message.md");
    const args = [
      "exec",
      "-C",
      resolvedCwd,
      "resume",
    ];
    if (!this.isInsideGitRepository(resolvedCwd)) {
      args.push("--skip-git-repo-check");
    }
    if (resolvedSessionId) {
      args.push(resolvedSessionId);
    } else {
      args.push("--last");
    }
    args.push(
      "-m",
      model,
      "-c",
      `model_reasoning_effort="${reasoningEffort}"`,
      "-o",
      lastMessagePath,
      "-"
    );

    this.spawnCodexProcess(meta, args, prompt);
    return { ...meta };
  }

  /**
   * 发起独立的 Codex 代码评审任务
   *
   * @param input 评审参数对象
   * @return 创建的评审任务元数据
   */
  startReview(input) {
    const cwd = this.validateCwd(input.cwd);
    const prefs = this.preferences;
    const model = String(input.model || prefs.reviewModel || prefs.model).trim();
    const reasoningEffort = String(input.reasoningEffort || prefs.reasoningEffort).trim();

    if (!VALID_EFFORTS.has(reasoningEffort)) {
      throw new Error(`不支持的推理深度 ${reasoningEffort}`);
    }

    const target = String(input.target || "uncommitted").trim();
    const prompt = String(input.prompt || "").trim();

    const meta = this.createRunRecord({
      kind: "review",
      title: input.title || `代码评审 ${target}`,
      cwd,
      conversationId: normalizeConversationId(input.conversationId),
      prompt: prompt || `[review --${target}]`,
      model,
      reasoningEffort,
      sandbox: "read-only",
      worktree: false,
      reviewTarget: target,
    });

    const runDir = path.join(this.runsDir, meta.runId);
    const lastMessagePath = path.join(runDir, "last_message.md");
    const args = ["exec", "-C", cwd, "review"];

    if (target === "base") {
      const baseBranch = String(input.base || "").trim();
      if (!baseBranch) {
        throw new Error("target 为 base 时必须提供 base 分支名");
      }
      args.push("--base", baseBranch);
    } else if (target === "commit") {
      const sha = String(input.commit || "").trim();
      if (!sha) {
        throw new Error("target 为 commit 时必须提供 commit SHA");
      }
      args.push("--commit", sha);
    } else {
      args.push("--uncommitted");
    }

    args.push(
      "-m",
      model,
      "-c",
      `model_reasoning_effort="${reasoningEffort}"`,
      "-o",
      lastMessagePath
    );

    if (prompt) {
      args.push("-");
    }

    this.spawnCodexProcess(meta, args, prompt || null);
    return { ...meta };
  }

  /**
   * 拉起底层 Codex 子进程并流式记录输出
   *
   * @param meta 任务元数据对象
   * @param args 命令行参数数组
   * @param stdinPrompt 可选的标准输入提示词
   */
  spawnCodexProcess(meta, args, stdinPrompt) {
    const runDir = path.join(this.runsDir, meta.runId);
    const logPath = path.join(runDir, "output.log");
    const metaPath = path.join(runDir, "meta.json");
    const logStream = fs.createWriteStream(logPath, { flags: "a" });
    const startedMs = Date.now();
    let tailScanBuffer = "";

    const isPosix = process.platform !== "win32";
    const child = spawn(this.getCodexExecutable(), args, {
      cwd: meta.cwd,
      env: process.env,
      detached: isPosix,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const procState = {
      child,
      cancelled: false,
      killTimer: null,
    };
    this.activeProcesses.set(meta.runId, procState);

    const headerLine = `[Codex Console] runId=${meta.runId} model=${meta.model} effort=${meta.reasoningEffort} sandbox=${meta.sandbox} cwd=${meta.cwd}\n`;
    logStream.write(headerLine);

    const handleChunk = (chunk) => {
      const text = chunk.toString("utf8");
      logStream.write(text);

      tailScanBuffer = (tailScanBuffer + text).slice(-4096);
      const sessionMatch =
        tailScanBuffer.match(/session id:\s*([0-9a-fA-F-]{36})/i) ||
        tailScanBuffer.match(/"thread_id"\s*:\s*"([^"]+)"/);
      if (sessionMatch && sessionMatch[1] && meta.sessionId !== sessionMatch[1]) {
        meta.sessionId = sessionMatch[1];
        try {
          this.writeJsonAtomic(metaPath, meta);
        } catch {
          // 忽略偶发元数据写入竞争
        }
      }
    };

    child.stdout.on("data", handleChunk);
    child.stderr.on("data", handleChunk);

    child.on("error", (err) => {
      logStream.write(`\n[Codex Console Error] ${err.message}\n`);
      meta.error = err.message;
    });

    child.on("close", (code, signal) => {
      if (procState.killTimer) {
        clearTimeout(procState.killTimer);
      }
      this.activeProcesses.delete(meta.runId);

      meta.endedAt = new Date().toISOString();
      meta.durationMs = Date.now() - startedMs;
      meta.exitCode = code;
      meta.signal = signal;

      if (procState.cancelled) {
        meta.status = "cancelled";
      } else if (code === 0) {
        meta.status = "succeeded";
      } else {
        meta.status = "failed";
        if (!meta.error) {
          meta.error = `进程退出码 ${code ?? "null"}`;
        }
      }

      logStream.write(
        `\n[Codex Console] status=${meta.status} exitCode=${code ?? "null"} durationMs=${meta.durationMs}\n`
      );
      logStream.end(() => {
        try {
          this.writeJsonAtomic(metaPath, meta);
        } catch {
          // 忽略关闭阶段落盘异常
        }
        this.emit(`done:${meta.runId}`, { ...meta });
      });
    });

    if (stdinPrompt !== null && stdinPrompt !== undefined) {
      child.stdin.write(stdinPrompt);
    }
    child.stdin.end();
  }

  /**
   * 增量读取指定任务的日志分片与结果摘要
   *
   * @param runId 任务标识
   * @param offset 字节读取起始偏移量
   * @param maxBytes 单次最大读取字节数
   * @return 日志分片与任务状态载荷
   */
  readLogChunk(runId, offset = 0, maxBytes = 65536) {
    const meta = this.getRun(runId);
    const runDir = path.join(this.runsDir, runId);
    const logPath = path.join(runDir, "output.log");
    const lastMsgPath = path.join(runDir, "last_message.md");
    const promptPath = path.join(runDir, "prompt.md");

    let chunk = "";
    let totalBytes = 0;
    const safeOffset = Math.max(0, Number(offset) || 0);
    const safeLimit = Math.min(Math.max(1024, Number(maxBytes) || 65536), 262144);
    let nextOffset = safeOffset;

    if (fs.existsSync(logPath)) {
      const stat = fs.statSync(logPath);
      totalBytes = stat.size;
      const start = Math.min(safeOffset, totalBytes);
      const toRead = Math.min(safeLimit, Math.max(0, totalBytes - start));
      if (toRead > 0) {
        const fd = fs.openSync(logPath, "r");
        try {
          const buf = Buffer.alloc(toRead);
          const bytesRead = fs.readSync(fd, buf, 0, toRead, start);
          chunk = stripAnsi(buf.subarray(0, bytesRead).toString("utf8"));
          nextOffset = start + bytesRead;
        } finally {
          fs.closeSync(fd);
        }
      } else {
        nextOffset = start;
      }
    }

    let lastMessage = "";
    if (fs.existsSync(lastMsgPath)) {
      lastMessage = clampUtf8Text(fs.readFileSync(lastMsgPath, "utf8"), MAX_TEXT_PREVIEW_BYTES);
    }

    let promptPreview = "";
    if (fs.existsSync(promptPath)) {
      promptPreview = clampUtf8Text(fs.readFileSync(promptPath, "utf8"), MAX_TEXT_PREVIEW_BYTES);
    }

    return {
      run: meta,
      chunk,
      nextOffset,
      totalBytes,
      lastMessage,
      promptPreview,
    };
  }

  /**
   * 读取任务日志文件末尾文本
   *
   * @param runId 任务标识
   * @return 日志末尾清理后的文本
   */
  readLogTail(runId) {
    const logPath = path.join(this.runsDir, runId, "output.log");
    if (!fs.existsSync(logPath)) {
      return "";
    }
    const stat = fs.statSync(logPath);
    const start = Math.max(0, stat.size - LOG_TAIL_BYTES);
    const len = stat.size - start;
    if (len <= 0) {
      return "";
    }
    const fd = fs.openSync(logPath, "r");
    try {
      const buf = Buffer.alloc(len);
      const bytesRead = fs.readSync(fd, buf, 0, len, start);
      return stripAnsi(buf.subarray(0, bytesRead).toString("utf8"));
    } finally {
      fs.closeSync(fd);
    }
  }

  /**
   * 等待任务完成或到达超时时间后返回快照
   *
   * @param runId 任务标识
   * @param timeoutSec 等待超时秒数
   * @return 包含任务状态与结果摘要的对象
   */
  async waitForRun(runId, timeoutSec = 55) {
    const clampedSec = Math.min(Math.max(1, Number(timeoutSec) || 55), 180);
    const current = this.getRun(runId);
    if (current.status !== "running") {
      return this.buildWaitResult(runId, current);
    }

    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.off(`done:${runId}`, onDone);
        resolve();
      }, clampedSec * 1000);

      const onDone = () => {
        clearTimeout(timer);
        resolve();
      };

      this.once(`done:${runId}`, onDone);
      const recheck = this.runs.get(runId);
      if (recheck && recheck.status !== "running") {
        clearTimeout(timer);
        this.off(`done:${runId}`, onDone);
        resolve();
      }
    });

    return this.buildWaitResult(runId, this.getRun(runId));
  }

  /**
   * 组装等待接口的返回结构
   *
   * @param runId 任务标识
   * @param meta 当前任务元数据
   * @return 包含输出摘要与日志尾部的结构
   */
  buildWaitResult(runId, meta) {
    const lastMsgPath = path.join(this.runsDir, runId, "last_message.md");
    let lastMessage = "";
    if (fs.existsSync(lastMsgPath)) {
      lastMessage = clampUtf8Text(fs.readFileSync(lastMsgPath, "utf8"), MAX_TEXT_PREVIEW_BYTES);
    }
    return {
      run: meta,
      lastMessage,
      logTail: this.readLogTail(runId),
    };
  }

  /**
   * 取消正在运行的任务进程
   *
   * @param runId 任务标识
   * @return 当前任务元数据
   */
  cancelRun(runId) {
    const meta = this.getRun(runId);
    const procState = this.activeProcesses.get(runId);
    if (!procState || meta.status !== "running") {
      return meta;
    }

    procState.cancelled = true;
    this.signalProcessTree(procState.child, "SIGTERM");

    procState.killTimer = setTimeout(() => {
      this.signalProcessTree(procState.child, "SIGKILL");
    }, 3000);
    if (typeof procState.killTimer.unref === "function") {
      procState.killTimer.unref();
    }

    return { ...meta };
  }

  /**
   * 向子进程及其整个进程组发送终止信号
   *
   * @param child 子进程句柄
   * @param sig 信号名称
   */
  signalProcessTree(child, sig) {
    if (!child || !child.pid) {
      return;
    }
    if (process.platform !== "win32") {
      try {
        process.kill(-child.pid, sig);
        return;
      } catch {
        // 进程组不存在时回退至单进程信号
      }
    }
    try {
      child.kill(sig);
    } catch {
      // 忽略已退出进程的信号异常
    }
  }

  /**
   * 删除已结束的历史任务目录与记录
   *
   * @param runId 任务标识
   * @return 删除结果对象
   * @throws Error 任务仍在运行中时抛出
   */
  deleteRun(runId) {
    const meta = this.getRun(runId);
    if (meta.status === "running") {
      throw new Error("无法删除正在运行中的任务");
    }
    this.runs.delete(runId);
    const runDir = path.join(this.runsDir, runId);
    if (fs.existsSync(runDir)) {
      fs.rmSync(runDir, { recursive: true, force: true });
    }
    return { deleted: true, runId };
  }

  /**
   * 批量删除已结束的历史任务并保留运行中任务
   * 传入 conversationId 时仅清理对应会话的已结束任务
   *
   * @param conversationId 可选的 Antigravity 会话标识
   * @return 包含删除数量与剩余任务列表的结果对象
   */
  clearEndedRuns(conversationId = null) {
    const targetConversationId = normalizeConversationId(conversationId);
    let deletedCount = 0;
    for (const [runId, meta] of Array.from(this.runs.entries())) {
      if (meta.status === "running") {
        continue;
      }
      if (targetConversationId && meta.conversationId !== targetConversationId) {
        continue;
      }
      this.runs.delete(runId);
      const runDir = path.join(this.runsDir, runId);
      if (fs.existsSync(runDir)) {
        fs.rmSync(runDir, { recursive: true, force: true });
      }
      deletedCount += 1;
    }
    return {
      deletedCount,
      runs: this.listRuns(),
    };
  }
}

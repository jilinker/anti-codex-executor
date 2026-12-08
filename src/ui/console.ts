/**
 * 右侧 Codex 控制台 MCP App 前端逻辑
 * 实现左右分栏独立滚动 会话搜索筛选 批量清理及增量实时日志流
 *
 * @author ajie
 */

import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import { renderMarkdown, renderStructuredLog } from "./log_renderer";

declare const __PLUGIN_VERSION__: string;

interface ReasoningLevel {
  effort: string;
  description: string;
}

interface CatalogModel {
  slug: string;
  displayName: string;
  description: string;
  defaultReasoningLevel: string;
  supportedReasoningLevels: ReasoningLevel[];
}

interface CodexPreferences {
  model: string;
  reasoningEffort: string;
  reviewModel: string;
  sandbox: string;
  worktree: boolean;
  autoApprove: boolean;
}

interface CodexRunMeta {
  runId: string;
  kind: string;
  title: string;
  cwd: string;
  conversationId?: string | null;
  model: string;
  reasoningEffort: string;
  sandbox: string;
  worktree: boolean;
  status: string;
  sessionId: string | null;
  startedAt: string;
  endedAt: string | null;
  durationMs: number | null;
  exitCode: number | null;
}

interface VersionInfo {
  currentVersion: string;
  pluginRoot: string;
  repoDir: string | null;
  installMode: "git" | "linked-copy" | "standalone";
  branch: string;
  commit: string;
  tag: string;
  remoteUrl: string;
  githubRepo: string | null;
  dirty: boolean;
  configured: boolean;
}

interface UpdateCheckResult extends VersionInfo {
  checkedAt?: string;
  status:
    | "unconfigured"
    | "up-to-date"
    | "available"
    | "ahead"
    | "dirty"
    | "diverged"
    | "detached"
    | "error";
  hasUpdate: boolean;
  latestVersion: string;
  remoteCommit: string;
  behindCount: number;
  aheadCount: number;
  changelogPreview: string[];
  canApply: boolean;
  message: string;
  updated?: boolean;
  needsServerReload?: boolean;
}

type HistoryFilter = "all" | "running" | "succeeded" | "ended_other";

interface ConsoleState {
  models: CatalogModel[];
  preferences: CodexPreferences;
  runs: CodexRunMeta[];
  selectedRunId: string | null;
  /** 当前绑定的 Antigravity 会话标识 */
  currentConversationId: string | null;
  /** 是否查看全部会话的历史记录 默认关闭仅看当前会话 */
  showAllSessions: boolean;
  activeTab: "log" | "last" | "prompt";
  /** 执行配置默认收起 仅在用户打开时显示详细选项 */
  configCollapsed: boolean;
  railOpenWide: boolean;
  drawerOpenNarrow: boolean;
  historyQuery: string;
  historyFilter: HistoryFilter;
  clearConfirmArmed: boolean;
  clearConfirmTimer: number | null;
  permOpen: boolean;
  versionInfo: VersionInfo | null;
  updateCheck: UpdateCheckResult | null;
  updateBusy: boolean;
  updatePhase: "idle" | "checking" | "applying" | "done" | "error";
  autoScroll: boolean;
  /** 按标签保存原文选择 最终总结首次打开时按 Markdown 排版 */
  rawTabs: Set<ConsoleState["activeTab"]>;
  /** 按任务和日志区块记录手动展开与折叠的选择 */
  logExpansion: Map<string, boolean>;
  logText: string;
  logOffset: number;
  partialLineBuffer: string;
  renderedLineCount: number;
  lastMessage: string;
  promptPreview: string;
  pollInFlight: boolean;
  pollTimer: number | null;
  idlePollInFlight: boolean;
  idlePollTimer: number | null;
  elapsedTimer: number | null;
  toastTimer: number | null;
}

const state: ConsoleState = {
  models: [],
  preferences: {
    model: "gpt-6.2-astra",
    reasoningEffort: "xhigh",
    reviewModel: "gpt-5.6-terra",
    sandbox: "workspace-write",
    worktree: false,
    autoApprove: true,
  },
  runs: [],
  selectedRunId: null,
  currentConversationId: null,
  showAllSessions: false,
  activeTab: "log",
  configCollapsed: true,
  railOpenWide: true,
  drawerOpenNarrow: false,
  historyQuery: "",
  historyFilter: "all",
  clearConfirmArmed: false,
  clearConfirmTimer: null,
  permOpen: false,
  versionInfo: null,
  updateCheck: null,
  updateBusy: false,
  updatePhase: "idle",
  autoScroll: true,
  rawTabs: new Set(),
  logExpansion: new Map<string, boolean>(),
  logText: "",
  logOffset: 0,
  partialLineBuffer: "",
  renderedLineCount: 0,
  lastMessage: "",
  promptPreview: "",
  pollInFlight: false,
  pollTimer: null,
  idlePollInFlight: false,
  idlePollTimer: null,
  elapsedTimer: null,
  toastTimer: null,
};

const app = new App({ name: "Codex Console", version: __PLUGIN_VERSION__ }, {});

/**
 * 通过 ID 获取页面元素
 *
 * @param id 元素 ID
 * @return 对应的 DOM 元素
 */
function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing element ${id}`);
  }
  return el as T;
}

/**
 * 判断当前工作区是否处于窄面板抽屉模式
 *
 * @return 宽度小于 680 像素时返回 true
 */
function isNarrowMode(): boolean {
  return byId<HTMLDivElement>("splitStage").clientWidth < 680;
}

/**
 * 格式化任务状态显示文本
 *
 * @param status 任务状态枚举值
 * @return 中文状态文本
 */
function formatStatusLabel(status: string): string {
  switch (status) {
    case "running":
      return "执行中";
    case "succeeded":
      return "已完成";
    case "failed":
      return "失败";
    case "cancelled":
      return "已取消";
    default:
      return status || "未知";
  }
}

/**
 * 格式化任务耗时
 *
 * @param run 任务元数据
 * @return 人类可读的耗时字符串
 */
function formatDuration(run: CodexRunMeta): string {
  if (run.durationMs !== null && run.durationMs !== undefined) {
    return `${(run.durationMs / 1000).toFixed(1)}s`;
  }
  if (run.status === "running" && run.startedAt) {
    const elapsed = Math.max(0, Date.now() - new Date(run.startedAt).getTime());
    return `${(elapsed / 1000).toFixed(1)}s`;
  }
  return "-";
}

/**
 * 测量并平滑定位分段滑块
 *
 * @param container 滑块外层容器
 * @param activeEl 当前选中的按钮元素
 * @param thumbEl 滑动背景滑块元素
 */
function positionThumb(
  container: HTMLElement | null,
  activeEl: HTMLElement | null,
  thumbEl: HTMLElement | null
): void {
  if (!container || !activeEl || !thumbEl) {
    return;
  }
  const cRect = container.getBoundingClientRect();
  const aRect = activeEl.getBoundingClientRect();
  if (aRect.width <= 0) {
    return;
  }
  const left = aRect.left - cRect.left + container.scrollLeft;
  thumbEl.style.width = `${aRect.width}px`;
  thumbEl.style.transform = `translateX(${left}px)`;
  thumbEl.style.opacity = "1";
}

/**
 * 更新触摸式开关外观与无障碍属性
 *
 * @param switchId 开关按钮 ID
 * @param checked 是否处于开启状态
 */
function updateSwitchUi(switchId: string, checked: boolean): void {
  const btn = byId<HTMLButtonElement>(switchId);
  btn.setAttribute("aria-checked", String(checked));
  btn.classList.toggle("is-on", checked);
}

/**
 * 展示轻量保存或同步提示
 *
 * @param message 提示文案
 */
function flashToast(message: string): void {
  const toast = byId<HTMLSpanElement>("saveToast");
  const textEl = byId<HTMLSpanElement>("saveToastText");
  textEl.textContent = message;
  toast.classList.add("is-visible");
  if (state.toastTimer !== null) {
    window.clearTimeout(state.toastTimer);
  }
  state.toastTimer = window.setTimeout(() => {
    toast.classList.remove("is-visible");
    state.toastTimer = null;
  }, 1500);
}

/**
 * 渲染当前选中状态下的全部界面区块
 *
 * @param rebuildViewer 是否重绘日志视口
 */
function renderAll(rebuildViewer = false): void {
  renderHeaderStatus();
  renderConfigSection();
  renderSessionRail();
  renderViewerSection(rebuildViewer, false);
  renderPermissionSheet();
  syncElapsedTimer();
}

/**
 * 渲染权限与一次性授权弹层状态
 */
function renderPermissionSheet(): void {
  const overlay = byId<HTMLDivElement>("permOverlay");
  overlay.classList.toggle("hidden", !state.permOpen);
  if (!state.permOpen) {
    return;
  }

  byId<HTMLSpanElement>("permSandboxText").textContent = state.preferences.sandbox;
  byId<HTMLSpanElement>("permAutoApproveText").textContent =
    state.preferences.autoApprove !== false ? "已开启" : "已关闭";
  byId<HTMLSpanElement>("permWorktreeText").textContent =
    state.preferences.worktree ? "开启" : "关闭";

  const canMessage = Boolean(app.getHostCapabilities()?.message);
  const triggerBtn = byId<HTMLButtonElement>("triggerPreAuthBtn");
  const globalHint = byId<HTMLParagraphElement>("preAuthGlobalHint");
  triggerBtn.disabled = !canMessage;
  globalHint.classList.toggle("hidden", canMessage);

  renderVersionSection();
}

/**
 * 格式化插件安装模式展示文本
 *
 * @param mode 安装模式标识
 * @return 对应的中文模式名称
 */
function formatInstallMode(mode?: string): string {
  switch (mode) {
    case "git":
      return "Git 仓库直连";
    case "linked-copy":
      return "源仓库同步安装";
    case "standalone":
      return "独立目录";
    default:
      return "-";
  }
}

/**
 * 更新顶栏版本号徽章与可用更新红点提示
 */
function renderVersionBadge(): void {
  const badgeBtn = byId<HTMLButtonElement>("versionBadgeBtn");
  const badgeText = byId<HTMLSpanElement>("versionBadgeText");
  const updateDot = byId<HTMLSpanElement>("versionUpdateDot");

  const ver = state.versionInfo?.currentVersion || __PLUGIN_VERSION__;
  const commit = state.versionInfo?.commit;
  badgeText.textContent = commit ? `v${ver} · ${commit}` : `v${ver}`;

  const hasUpdate = Boolean(state.updateCheck?.hasUpdate);
  badgeBtn.classList.toggle("has-update", hasUpdate);
  updateDot.classList.toggle("hidden", !hasUpdate);
}

/**
 * 渲染设置弹窗内的版本管理与在线更新面板
 */
function renderVersionSection(): void {
  const info = state.updateCheck || state.versionInfo;
  const currentEl = byId<HTMLSpanElement>("verCurrentText");
  const modeEl = byId<HTMLSpanElement>("verModeText");
  const remoteEl = byId<HTMLSpanElement>("verRemoteText");
  const pillEl = byId<HTMLSpanElement>("updateStatePill");
  const boxEl = byId<HTMLDivElement>("updateStatusBox");
  const textEl = byId<HTMLDivElement>("updateStatusText");
  const listEl = byId<HTMLUListElement>("updateChangelogList");
  const checkBtn = byId<HTMLButtonElement>("checkUpdateBtn");
  const applyBtn = byId<HTMLButtonElement>("applyUpdateBtn");
  const hintEl = byId<HTMLSpanElement>("updateActionHint");

  const ver = info?.currentVersion || __PLUGIN_VERSION__;
  currentEl.textContent = info?.commit ? `v${ver} (${info.commit})` : `v${ver}`;
  modeEl.textContent = formatInstallMode(info?.installMode);
  remoteEl.textContent =
    info?.githubRepo || (info?.remoteUrl ? info.remoteUrl : "未配置");
  remoteEl.title = info?.remoteUrl || info?.repoDir || "";

  checkBtn.disabled = state.updateBusy;
  checkBtn.textContent = state.updatePhase === "checking" ? "检查中..." : "检查更新";

  const check = state.updateCheck;
  pillEl.className = "update-pill";
  boxEl.className = "update-status-box";
  listEl.innerHTML = "";
  listEl.classList.add("hidden");

  if (state.updatePhase === "checking") {
    pillEl.textContent = "检查中";
    textEl.textContent = "正在连接 Git 远端检查版本与提交记录...";
    applyBtn.classList.add("hidden");
    applyBtn.disabled = true;
    hintEl.textContent = "";
    return;
  }

  if (state.updatePhase === "applying") {
    pillEl.classList.add("is-available");
    boxEl.classList.add("is-available");
    pillEl.textContent = "更新中";
    textEl.textContent = "正在拉取远端更新、构建界面并同步插件目录...";
    applyBtn.classList.remove("hidden");
    applyBtn.disabled = true;
    applyBtn.textContent = "更新中...";
    hintEl.textContent = "";
    return;
  }

  if (!check) {
    pillEl.textContent = info?.configured ? "未检查" : "待配置远端";
    if (!info?.configured) {
      pillEl.classList.add("is-warn");
    }
    textEl.textContent = info?.configured
      ? "点击「检查更新」对比 GitHub 远端最新版本与提交日志"
      : "当前尚未配置 GitHub origin 远端地址，配置后即可检查并一键更新";
    applyBtn.classList.add("hidden");
    applyBtn.disabled = true;
    hintEl.textContent = "";
    return;
  }

  if (check.updated) {
    pillEl.classList.add("is-ok");
    boxEl.classList.add("is-ok");
    pillEl.textContent = check.needsServerReload ? "已更新 待重载" : "已更新";
    textEl.textContent = check.message;
    applyBtn.classList.add("hidden");
    applyBtn.disabled = true;
    hintEl.textContent = check.needsServerReload
      ? "提示：后端或配置已更新，请重启插件 MCP 或重载窗口"
      : "提示：界面已就绪，重新打开控制台即可生效";
    return;
  }

  switch (check.status) {
    case "up-to-date":
      pillEl.classList.add("is-ok");
      boxEl.classList.add("is-ok");
      pillEl.textContent = "已是最新";
      break;
    case "available":
      pillEl.classList.add("is-available");
      boxEl.classList.add("is-available");
      pillEl.textContent = `有新版本 v${check.latestVersion}`;
      break;
    case "unconfigured":
    case "ahead":
    case "dirty":
    case "diverged":
    case "detached":
      pillEl.classList.add("is-warn");
      boxEl.classList.add("is-warn");
      pillEl.textContent =
        check.status === "unconfigured"
          ? "未配置远端"
          : check.status === "dirty"
          ? "有未提交修改"
          : "需人工处理";
      break;
    case "error":
      pillEl.classList.add("is-error");
      boxEl.classList.add("is-error");
      pillEl.textContent = "检查失败";
      break;
  }

  textEl.textContent = check.message;

  if (Array.isArray(check.changelogPreview) && check.changelogPreview.length > 0) {
    listEl.classList.remove("hidden");
    for (const entry of check.changelogPreview) {
      const li = document.createElement("li");
      li.textContent = entry;
      listEl.appendChild(li);
    }
  }

  const showApply = Boolean(check.canApply);
  applyBtn.classList.toggle("hidden", !showApply);
  applyBtn.disabled = state.updateBusy || !showApply;
  applyBtn.textContent = `立即更新到 v${check.latestVersion}`;
  if (!check.updated && state.updatePhase !== "error") {
    hintEl.textContent = "";
  }
}

/**
 * 判断当前是否处于无所属对话的全局侧边栏视图
 *
 * @return 处于全局视图时返回 true
 */
function isGlobalViewMode(): boolean {
  return !app.getHostCapabilities()?.message && !state.currentConversationId;
}

/**
 * 判断当前是否展示全部 Antigravity 会话的任务记录
 *
 * @return 开启查看全部或处于全局视图时返回 true
 */
function isShowingAllSessions(): boolean {
  return state.showAllSessions || isGlobalViewMode();
}

/**
 * 获取当前会话范围下可见的 Codex 任务集合
 *
 * @return 过滤后的任务元数据数组
 */
function getScopeRuns(): CodexRunMeta[] {
  if (isShowingAllSessions()) {
    return state.runs;
  }
  if (!state.currentConversationId) {
    return [];
  }
  return state.runs.filter((r) => r.conversationId === state.currentConversationId);
}

/**
 * 清空当前选中任务的内存日志缓冲与预览文本
 */
function resetSelectedLogBuffer(): void {
  state.logText = "";
  state.logOffset = 0;
  state.partialLineBuffer = "";
  state.renderedLineCount = 0;
  state.lastMessage = "";
  state.promptPreview = "";
}

/**
 * 从宿主上下文或页面查询参数中提取 Antigravity 会话标识
 *
 * @param ctx 宿主上下文对象
 * @return 提取到的会话标识或 null
 */
function extractConversationIdFromContext(
  ctx: Record<string, unknown> | undefined | null
): string | null {
  const obj = ctx && typeof ctx === "object" ? ctx : {};
  const nestedConv =
    obj.conversation && typeof obj.conversation === "object"
      ? (obj.conversation as Record<string, unknown>)
      : {};
  const searchConv =
    typeof window !== "undefined"
      ? new URLSearchParams(window.location.search).get("conversationId")
      : null;
  const candidates = [
    obj.conversationId,
    obj["com.google.antigravity/conversationId"],
    nestedConv.id,
    nestedConv.conversationId,
    obj.cascadeId,
    searchConv,
  ];
  for (const item of candidates) {
    if (typeof item === "string" && item.trim()) {
      return item.trim();
    }
  }
  return null;
}

/**
 * 绑定或切换当前面板跟随的 Antigravity 会话并在需要时重置选中项
 *
 * @param convId 目标会话标识
 * @return 绑定状态或可见列表选区发生变化时返回 true
 */
function applyConversationBinding(convId: string | null | undefined): boolean {
  const nextId = typeof convId === "string" && convId.trim() ? convId.trim() : null;
  if (!nextId || nextId === state.currentConversationId) {
    return false;
  }
  state.currentConversationId = nextId;
  if (!isShowingAllSessions()) {
    const scoped = getScopeRuns();
    if (!scoped.some((r) => r.runId === state.selectedRunId)) {
      stopPollingTimer();
      state.selectedRunId = scoped[0]?.runId || null;
      resetSelectedLogBuffer();
      return true;
    }
  }
  return true;
}

/**
 * 更新顶部总览状态徽章 宿主能力按钮与会话栏计数器
 */
function renderHeaderStatus(): void {
  const scopedRuns = getScopeRuns();
  const runningRuns = scopedRuns.filter((r) => r.status === "running");
  const pill = byId<HTMLDivElement>("headerStatusPill");
  const ping = byId<HTMLSpanElement>("headerStatusPing");
  const text = byId<HTMLSpanElement>("headerStatusText");

  if (runningRuns.length > 0) {
    pill.classList.add("is-running");
    ping.classList.remove("hidden");
    const headRun = runningRuns[0];
    text.textContent =
      runningRuns.length > 1
        ? `执行中 ${runningRuns.length} · ${formatDuration(headRun)}`
        : `执行中 · ${formatDuration(headRun)}`;
  } else {
    pill.classList.remove("is-running");
    ping.classList.add("hidden");
    text.textContent = "就绪";
  }

  byId<HTMLSpanElement>("railToggleLabel").textContent = `会话栏 (${scopedRuns.length})`;
  renderVersionBadge();

  const caps = app.getHostCapabilities();
  const syncBtn = byId<HTMLButtonElement>("syncContextBtn");
  syncBtn.classList.toggle("hidden", !caps?.updateModelContext);
}

/**
 * 同步执行配置的展开状态与模型及沙盒选项
 */
function renderConfigSection(): void {
  const summaryEl = byId<HTMLSpanElement>("configSummaryText");
  summaryEl.textContent = `${state.preferences.model} · ${state.preferences.reasoningEffort} · ${state.preferences.sandbox}${state.preferences.worktree ? " · worktree" : ""}`;

  const accordion = byId<HTMLDivElement>("configAccordion");
  const triggerBtn = byId<HTMLButtonElement>("toggleConfigBtn");
  const labelBtn = byId<HTMLButtonElement>("toggleConfigLabelBtn");
  accordion.inert = state.configCollapsed;
  accordion.classList.toggle("is-collapsed", state.configCollapsed);
  triggerBtn.setAttribute("aria-expanded", String(!state.configCollapsed));
  labelBtn.setAttribute("aria-expanded", String(!state.configCollapsed));
  triggerBtn.classList.toggle("is-collapsed", state.configCollapsed);
  labelBtn.textContent = state.configCollapsed ? "展开" : "收起";

  const modelSelect = byId<HTMLSelectElement>("modelSelect");
  const reviewSelect = byId<HTMLSelectElement>("reviewModelSelect");
  if (state.models.length > 0) {
    renderModelOptions(modelSelect, state.preferences.model);
    renderModelOptions(reviewSelect, state.preferences.reviewModel);
  }

  const selectedModel = state.models.find((m) => m.slug === state.preferences.model);
  const rawDesc = String(selectedModel?.description || "").trim();
  const descEl = byId<HTMLSpanElement>("modelDescText");
  descEl.textContent = rawDesc && rawDesc !== selectedModel?.slug ? rawDesc : "";

  renderEffortSegmented(selectedModel);

  const sandboxSelect = byId<HTMLSelectElement>("sandboxSelect");
  sandboxSelect.value = state.preferences.sandbox;
  updateSwitchUi("autoApproveSwitch", state.preferences.autoApprove !== false);
  updateSwitchUi("worktreeSwitch", Boolean(state.preferences.worktree));
}

/**
 * 渲染推理深度滑动分段控制器
 *
 * @param selectedModel 当前选中的模型元数据
 */
function renderEffortSegmented(selectedModel?: CatalogModel): void {
  const container = byId<HTMLDivElement>("effortSegmented");
  const wrap = byId<HTMLDivElement>("effortButtons");
  const thumb = byId<HTMLDivElement>("effortThumb");
  const hintEl = byId<HTMLSpanElement>("effortHintText");

  const levels = selectedModel?.supportedReasoningLevels?.length
    ? selectedModel.supportedReasoningLevels
    : [
        { effort: "low", description: "轻量快速响应" },
        { effort: "medium", description: "均衡速度与推理深度" },
        { effort: "high", description: "深度推理适合复杂任务" },
        { effort: "xhigh", description: "极高推理深度默认推荐" },
        { effort: "max", description: "最大推理深度" },
      ];

  wrap.style.gridTemplateColumns = `repeat(${levels.length}, minmax(0, 1fr))`;
  wrap.innerHTML = "";

  let activeBtn: HTMLButtonElement | null = null;
  let activeHint = "";

  for (const level of levels) {
    const isActive = state.preferences.reasoningEffort === level.effort;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute("role", "radio");
    btn.setAttribute("aria-checked", String(isActive));
    btn.className = `seg-btn${isActive ? " is-active" : ""}`;
    btn.textContent = level.effort;
    btn.title = level.description || level.effort;
    btn.addEventListener("click", () => {
      void savePreferences({ reasoningEffort: level.effort });
    });
    wrap.appendChild(btn);
    if (isActive) {
      activeBtn = btn;
      activeHint = level.description || "";
    }
  }

  hintEl.textContent = activeHint;
  if (!state.configCollapsed) {
    requestAnimationFrame(() => positionThumb(container, activeBtn, thumb));
  }
}

/**
 * 填充模型下拉选项列表
 *
 * @param selectEl 目标下拉框元素
 * @param currentValue 当前选中模型标识
 */
function renderModelOptions(selectEl: HTMLSelectElement, currentValue: string): void {
  selectEl.innerHTML = "";
  const slugs = new Set<string>();
  for (const model of state.models) {
    slugs.add(model.slug);
    const opt = document.createElement("option");
    opt.value = model.slug;
    opt.textContent =
      model.slug === "gpt-6.2-astra" ? `${model.displayName} (默认推荐)` : model.displayName;
    if (model.slug === currentValue) {
      opt.selected = true;
    }
    selectEl.appendChild(opt);
  }
  if (currentValue && !slugs.has(currentValue)) {
    const customOpt = document.createElement("option");
    customOpt.value = currentValue;
    customOpt.textContent = currentValue;
    customOpt.selected = true;
    selectEl.appendChild(customOpt);
  }
}

/**
 * 按搜索词与状态筛选历史会话
 *
 * @return 过滤后的会话数组
 */
function getFilteredRuns(): CodexRunMeta[] {
  const q = state.historyQuery.trim().toLowerCase();
  return getScopeRuns().filter((run) => {
    if (state.historyFilter === "running" && run.status !== "running") {
      return false;
    }
    if (state.historyFilter === "succeeded" && run.status !== "succeeded") {
      return false;
    }
    if (
      state.historyFilter === "ended_other" &&
      run.status !== "failed" &&
      run.status !== "cancelled"
    ) {
      return false;
    }
    if (!q) {
      return true;
    }
    return (
      (run.title || "").toLowerCase().includes(q) ||
      (run.model || "").toLowerCase().includes(q) ||
      (run.sessionId || "").toLowerCase().includes(q) ||
      run.runId.toLowerCase().includes(q)
    );
  });
}

/**
 * 渲染右侧独立滚动会话栏与窄面板抽屉状态
 */
function renderSessionRail(): void {
  const narrow = isNarrowMode();
  const stage = byId<HTMLDivElement>("splitStage");
  const rail = byId<HTMLElement>("sessionRail");
  const backdrop = byId<HTMLDivElement>("narrowBackdrop");

  stage.classList.toggle("is-narrow", narrow);
  if (narrow) {
    rail.classList.remove("is-collapsed-wide");
    rail.classList.toggle("is-closed-narrow", !state.drawerOpenNarrow);
    backdrop.classList.toggle("hidden", !state.drawerOpenNarrow);
  } else {
    rail.classList.remove("is-closed-narrow");
    rail.classList.toggle("is-collapsed-wide", !state.railOpenWide);
    backdrop.classList.add("hidden");
  }

  const scopedRuns = getScopeRuns();
  const globalView = isGlobalViewMode();
  const showingAll = isShowingAllSessions();

  const scopeBadge = byId<HTMLSpanElement>("railScopeBadge");
  scopeBadge.className = "rail-scope-badge";
  if (globalView) {
    scopeBadge.textContent = "全局视图";
    scopeBadge.title = "侧边栏全局视图无所属对话，默认展示全部会话";
    scopeBadge.classList.add("is-all");
  } else if (showingAll) {
    scopeBadge.textContent = "全部会话";
    scopeBadge.title = state.currentConversationId
      ? `正在查看全部 Antigravity 会话（当前会话 ${state.currentConversationId}）`
      : "正在查看全部历史 Codex 会话";
    scopeBadge.classList.add("is-all");
  } else {
    scopeBadge.textContent = "当前会话";
    scopeBadge.title = state.currentConversationId
      ? `仅显示当前 Antigravity 会话 ${state.currentConversationId} 的 Codex 任务`
      : "尚未绑定到当前 Antigravity 会话，派发任务后将自动跟随";
    if (state.currentConversationId) {
      scopeBadge.classList.add("is-bound");
    }
  }

  updateSwitchUi("showAllSessionsSwitch", showingAll);
  const showAllBtn = byId<HTMLButtonElement>("showAllSessionsSwitch");
  showAllBtn.disabled = globalView;
  showAllBtn.closest(".rail-scope-toggle")?.classList.toggle("is-disabled", globalView);

  const countTitle = byId<HTMLSpanElement>("railCountTitle");
  countTitle.textContent = `会话列表 (${scopedRuns.length})`;
  countTitle.title =
    !showingAll && state.runs.length > scopedRuns.length
      ? `当前会话 ${scopedRuns.length} 条 / 全部 ${state.runs.length} 条`
      : `共 ${scopedRuns.length} 条会话记录`;

  byId<HTMLDivElement>("historyFilterChips")
    .querySelectorAll<HTMLButtonElement>(".filter-chip")
    .forEach((chip) => {
      const active = chip.dataset.filter === state.historyFilter;
      chip.classList.toggle("is-active", active);
    });

  const endedCount = scopedRuns.filter((r) => r.status !== "running").length;
  const clearBtn = byId<HTMLButtonElement>("clearEndedBtn");
  clearBtn.disabled = endedCount === 0;
  if (state.clearConfirmArmed && endedCount > 0) {
    clearBtn.textContent = `确认清理 ${endedCount}?`;
    clearBtn.className = "btn btn-xs btn-danger-solid";
  } else {
    clearBtn.textContent = "清理已结束";
    clearBtn.className = "btn btn-xs";
  }

  const listEl = byId<HTMLDivElement>("sessionList");
  listEl.innerHTML = "";
  const filtered = getFilteredRuns();

  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "rail-empty";
    if (scopedRuns.length === 0 && !showingAll && state.runs.length > 0) {
      const mainText = document.createElement("div");
      mainText.textContent = state.currentConversationId
        ? "当前会话尚无 Codex 记录"
        : "当前会话尚未关联 Codex 记录";
      const subText = document.createElement("div");
      subText.className = "rail-empty-sub";
      subText.textContent = `另有 ${state.runs.length} 条其他会话记录`;
      const showAllAction = document.createElement("button");
      showAllAction.type = "button";
      showAllAction.className = "btn btn-xs rail-empty-action";
      showAllAction.textContent = `查看全部 (${state.runs.length})`;
      showAllAction.addEventListener("click", () => {
        toggleShowAllSessions(true);
      });
      empty.appendChild(mainText);
      empty.appendChild(subText);
      empty.appendChild(showAllAction);
    } else {
      empty.textContent =
        scopedRuns.length === 0
          ? "尚无 Codex 会话记录"
          : "没有匹配当前筛选条件的会话";
    }
    listEl.appendChild(empty);
    return;
  }

  for (const run of filtered) {
    const card = document.createElement("div");
    card.className = `session-card${state.selectedRunId === run.runId ? " is-selected" : ""}`;
    card.addEventListener("click", () => {
      if (isNarrowMode()) {
        state.drawerOpenNarrow = false;
      }
      void selectRun(run.runId);
    });

    const bar = document.createElement("span");
    bar.className = `session-bar ${run.status}`;
    card.appendChild(bar);

    const topRow = document.createElement("div");
    topRow.className = "session-row-top";

    const statusEl = document.createElement("span");
    statusEl.className = `session-status ${run.status}`;
    if (run.status === "running") {
      const dotWrap = document.createElement("span");
      dotWrap.className = "dot-wrap";
      const ping = document.createElement("span");
      ping.className = "dot-ping";
      const core = document.createElement("span");
      core.className = "dot-core";
      dotWrap.appendChild(ping);
      dotWrap.appendChild(core);
      const label = document.createElement("span");
      label.textContent = formatStatusLabel(run.status);
      statusEl.appendChild(dotWrap);
      statusEl.appendChild(label);
    } else {
      statusEl.textContent = formatStatusLabel(run.status);
    }

    const topRight = document.createElement("div");
    topRight.className = "session-top-right";

    const dur = document.createElement("span");
    dur.className = "session-dur tabular-nums";
    dur.dataset.runDurationId = run.runId;
    dur.textContent = formatDuration(run);
    topRight.appendChild(dur);

    if (run.status !== "running") {
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "session-del-btn";
      delBtn.textContent = "×";
      delBtn.title = "删除该会话记录";
      delBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        card.classList.add("is-removing");
        window.setTimeout(() => {
          void deleteRun(run.runId);
        }, 160);
      });
      topRight.appendChild(delBtn);
    }

    topRow.appendChild(statusEl);
    topRow.appendChild(topRight);

    const title = document.createElement("div");
    title.className = "session-title";
    title.textContent = run.title || run.runId;

    const modelLine = document.createElement("div");
    modelLine.className = "session-model";
    const modelText = document.createElement("span");
    modelText.className = "session-model-text";
    modelText.textContent = `${run.model} · ${run.reasoningEffort}`;
    modelLine.appendChild(modelText);

    if (showingAll) {
      const convTag = document.createElement("span");
      const isCurrent = Boolean(
        state.currentConversationId && run.conversationId === state.currentConversationId
      );
      convTag.className = `session-conv-tag${isCurrent ? " is-current" : ""}`;
      if (isCurrent) {
        convTag.textContent = "当前会话";
        convTag.title = `当前 Antigravity 会话 ${run.conversationId}`;
      } else if (run.conversationId) {
        convTag.textContent = run.conversationId.slice(0, 8);
        convTag.title = `Antigravity 会话 ${run.conversationId}`;
      } else {
        convTag.textContent = "历史记录";
        convTag.title = "未绑定 Antigravity 会话的历史记录";
      }
      modelLine.appendChild(convTag);
    }

    card.appendChild(topRow);
    card.appendChild(title);
    card.appendChild(modelLine);
    listEl.appendChild(card);
  }
}

/**
 * 构建带语义着色的单行日志节点
 *
 * @param line 单行纯文本
 * @param animate 是否应用进入动效
 * @return 构造好的行元素
 */
function createStyledLogLine(line: string, animate: boolean): HTMLDivElement {
  const div = document.createElement("div");
  let cls = "log-line";
  if (animate) {
    cls += " log-line-enter";
  }
  if (line.startsWith("[Codex Console]") || line.startsWith("session id:")) {
    cls += " log-line-dim";
  } else if (line.startsWith("$ ") || line.startsWith("exec ")) {
    cls += " log-line-cmd";
  } else if (
    line.startsWith("+ ") ||
    line.includes("[PASS]") ||
    line.includes("✓")
  ) {
    cls += " log-line-pass";
  } else if (
    line.startsWith("[ERROR]") ||
    line.startsWith("[FAIL]") ||
    line.includes("Error:")
  ) {
    cls += " log-line-err";
  }
  div.className = cls;
  div.textContent = line;
  return div;
}

/**
 * 同步日志视口末尾的闪烁终端光标状态
 *
 * @param isRunning 当前选中任务是否仍在执行
 */
function syncTerminalCaret(isRunning: boolean): void {
  const viewport = byId<HTMLDivElement>("logViewport");
  const existing = viewport.querySelector(".terminal-caret");
  if (isRunning && state.activeTab === "log") {
    if (!existing) {
      const caret = document.createElement("span");
      caret.className = "terminal-caret";
      viewport.appendChild(caret);
    } else if (viewport.lastElementChild !== existing) {
      viewport.appendChild(existing);
    }
  } else if (existing) {
    existing.remove();
  }
}

/**
 * 构建任务书或总结顶部的元信息胶囊条
 *
 * @param items 标签项数组
 * @return 元信息条 DOM 元素
 */
function createDocMetaStrip(
  items: Array<{ text: string; tone?: "ok" | "err" | "warn" }>
): HTMLDivElement {
  const strip = document.createElement("div");
  strip.className = "doc-meta-strip";
  for (const item of items) {
    const chip = document.createElement("span");
    chip.className = `doc-meta-chip${item.tone ? ` is-${item.tone}` : ""}`;
    chip.textContent = item.text;
    strip.appendChild(chip);
  }
  return strip;
}

/**
 * 渲染当前任务的原文或排版日志并保持折叠按钮焦点
 *
 * @param run 当前任务元数据
 */
function renderLogViewportContent(run: CodexRunMeta): void {
  const viewport = byId<HTMLDivElement>("logViewport");
  const rawMode = state.rawTabs.has("log");
  const focusedKey = viewport.querySelector<HTMLElement>("[data-log-key]:focus")?.dataset.logKey;
  viewport.classList.toggle("is-prose", !rawMode);
  viewport.innerHTML = "";

  if (!state.logText) {
    const waitLine = document.createElement("div");
    waitLine.className = "log-line log-line-dim";
    waitLine.textContent = run.status === "running" ? "正在启动 Codex 进程" : "暂无日志输出";
    viewport.appendChild(waitLine);
    syncTerminalCaret(run.status === "running");
    return;
  }

  if (!rawMode) {
    viewport.appendChild(
      renderStructuredLog(state.logText, {
        isRunning: run.status === "running",
        runId: run.runId,
        expansion: state.logExpansion,
      })
    );
    if (focusedKey) {
      viewport.querySelector<HTMLButtonElement>(`[data-log-key="${CSS.escape(focusedKey)}"]`)?.focus({ preventScroll: true });
    }
    return;
  }

  const normalized = state.logText.replace(/\r\n/g, "\n");
  const parts = normalized.split("\n");
  const endsWithNewline = normalized.endsWith("\n");
  const fullLines = endsWithNewline ? parts.slice(0, -1) : parts;
  state.partialLineBuffer = endsWithNewline ? "" : parts[parts.length - 1] || "";
  state.renderedLineCount = fullLines.length;
  for (const line of fullLines) {
    viewport.appendChild(createStyledLogLine(line, false));
  }
  syncTerminalCaret(run.status === "running");
}

/**
 * 渲染任务信息并按当前标签的排版偏好更新视口
 *
 * @param rebuildContent 是否全量重绘视口内容
 * @param animateSwitch 是否触发标签切换淡入动画
 */
function renderViewerSection(rebuildContent: boolean, animateSwitch: boolean): void {
  const scopedRuns = getScopeRuns();
  let run = scopedRuns.find((r) => r.runId === state.selectedRunId) || null;
  if (!run && scopedRuns.length > 0) {
    state.selectedRunId = scopedRuns[0].runId;
    run = scopedRuns[0];
    rebuildContent = true;
  } else if (!run) {
    state.selectedRunId = null;
  }

  const sessionPill = byId<HTMLButtonElement>("sessionPill");
  const cancelBtn = byId<HTMLButtonElement>("cancelRunBtn");
  const sendBackBtn = byId<HTMLButtonElement>("sendVerifyBtn");
  const viewModeBtn = byId<HTMLButtonElement>("viewModeBtn");
  const track = byId<HTMLDivElement>("activityTrack");
  const viewport = byId<HTMLDivElement>("logViewport");
  const focusedStatus = byId<HTMLSpanElement>("focusedStatusBadge");
  const focusedTitle = byId<HTMLSpanElement>("focusedTitle");
  const focusedMeta = byId<HTMLSpanElement>("focusedMeta");
  const caps = app.getHostCapabilities();

  track.classList.toggle("is-active", Boolean(run && run.status === "running"));
  const rawMode = state.rawTabs.has(state.activeTab);
  viewModeBtn.textContent = rawMode ? "排版" : "原文";

  if (!run) {
    focusedStatus.className = "focused-status";
    focusedStatus.textContent = "空态";
    focusedTitle.textContent = "暂无选中会话";
    focusedMeta.textContent = "";
  } else {
    focusedStatus.className = `focused-status ${run.status}`;
    focusedStatus.textContent = formatStatusLabel(run.status);
    focusedTitle.textContent = run.title || run.runId;
    focusedMeta.textContent = `${run.model} · ${run.reasoningEffort} · ${formatDuration(run)}`;
  }

  const tabWrap = byId<HTMLDivElement>("viewerTabs");
  const tabThumb = byId<HTMLDivElement>("tabThumb");
  let activeTabEl: HTMLButtonElement | null = null;
  tabWrap.querySelectorAll<HTMLButtonElement>(".tab-btn").forEach((btn) => {
    const active = btn.dataset.tab === state.activeTab;
    btn.classList.toggle("active", active);
    if (active) {
      activeTabEl = btn;
    }
  });
  requestAnimationFrame(() => positionThumb(tabWrap, activeTabEl, tabThumb));

  if (!run) {
    sessionPill.classList.add("hidden");
    cancelBtn.classList.add("hidden");
    sendBackBtn.classList.add("hidden");
    viewport.classList.remove("is-prose");
    if (rebuildContent || viewport.childElementCount === 0) {
      viewport.innerHTML = "";
      const waitLine = document.createElement("div");
      waitLine.className = "log-line log-line-dim";
      waitLine.textContent =
        !isShowingAllSessions() && state.runs.length > 0
          ? "当前 Antigravity 会话尚无 Codex 任务 在对话中派发任务后将自动跟随 也可开启右侧「查看全部」浏览历史记录"
          : "等待任务启动 在对话中派发任务或从右侧会话栏选择记录";
      viewport.appendChild(waitLine);
    }
    return;
  }

  if (run.sessionId) {
    sessionPill.classList.remove("hidden");
    sessionPill.textContent = `session: ${run.sessionId.slice(0, 8)}`;
    sessionPill.title = `点击复制完整 sessionId ${run.sessionId}`;
  } else {
    sessionPill.classList.add("hidden");
  }

  cancelBtn.classList.toggle("hidden", run.status !== "running");
  const showFollowupBtn = Boolean(caps?.message) && run.status !== "running";
  sendBackBtn.classList.toggle("hidden", !showFollowupBtn);
  if (showFollowupBtn) {
    sendBackBtn.textContent =
      run.status === "succeeded" ? "通知验收" : "询问后续处理";
  }

  if (animateSwitch) {
    viewport.classList.remove("pane-fade");
    void viewport.offsetWidth;
    viewport.classList.add("pane-fade");
  }

  if (rebuildContent) {
    if (state.activeTab === "log") {
      renderLogViewportContent(run);
    } else if (state.activeTab === "last") {
      viewport.classList.toggle("is-prose", !rawMode);
      viewport.innerHTML = "";
      if (!rawMode) {
        const tone =
          run.status === "succeeded"
            ? "ok"
            : run.status === "failed"
            ? "err"
            : run.status === "cancelled"
            ? "warn"
            : undefined;
        viewport.appendChild(
          createDocMetaStrip([
            { text: formatStatusLabel(run.status), tone },
            { text: `${run.model} · ${run.reasoningEffort}` },
            { text: `耗时 ${formatDuration(run)}` },
          ])
        );
        if (state.lastMessage) {
          viewport.appendChild(renderMarkdown(state.lastMessage));
        } else {
          const empty = document.createElement("div");
          empty.className = "log-line log-line-dim";
          empty.textContent =
            run.status === "running"
              ? "任务尚未结束 完成后将在此显示最终总结"
              : "无最终输出文件";
          viewport.appendChild(empty);
        }
      } else {
        const box = document.createElement("div");
        box.className = state.lastMessage ? "log-line" : "log-line log-line-dim";
        box.textContent =
          state.lastMessage ||
          (run.status === "running" ? "任务尚未结束 完成后将在此显示最终总结" : "无最终输出文件");
        viewport.appendChild(box);
      }
    } else {
      viewport.classList.toggle("is-prose", !rawMode);
      viewport.innerHTML = "";
      if (!rawMode) {
        const chips: Array<{ text: string }> = [
          { text: `${run.model} · ${run.reasoningEffort}` },
          { text: run.sandbox },
          { text: run.cwd },
        ];
        if (run.worktree) {
          chips.push({ text: "worktree" });
        }
        viewport.appendChild(createDocMetaStrip(chips));
        if (state.promptPreview) {
          viewport.appendChild(renderMarkdown(state.promptPreview));
        } else {
          const empty = document.createElement("div");
          empty.className = "log-line log-line-dim";
          empty.textContent = "无任务书内容";
          viewport.appendChild(empty);
        }
      } else {
        const box = document.createElement("div");
        box.className = state.promptPreview ? "log-line" : "log-line log-line-dim";
        box.textContent = state.promptPreview || "无任务书内容";
        viewport.appendChild(box);
      }
    }

    if (state.activeTab === "log" && state.autoScroll) {
      viewport.scrollTop = viewport.scrollHeight;
    }
  } else if (state.activeTab === "log" && rawMode) {
    syncTerminalCaret(run.status === "running");
  }
}

/**
 * 按日志标签的显示模式追加原文或重绘结构化区块
 *
 * @param chunk 新追加的日志文本分片
 */
function appendLogChunk(chunk: string): void {
  if (!chunk) {
    return;
  }
  const wasEmpty = state.logText.length === 0;
  state.logText += chunk;

  if (state.activeTab !== "log") {
    return;
  }

  const viewport = byId<HTMLDivElement>("logViewport");
  const run = state.runs.find((r) => r.runId === state.selectedRunId);

  if (!state.rawTabs.has("log") && run) {
    renderLogViewportContent(run);
    if (state.autoScroll) {
      viewport.scrollTop = viewport.scrollHeight;
    }
    return;
  }

  if (wasEmpty) {
    viewport.innerHTML = "";
    state.partialLineBuffer = "";
    state.renderedLineCount = 0;
  }

  const normalized = (state.partialLineBuffer + chunk).replace(/\r\n/g, "\n");
  const parts = normalized.split("\n");
  const completeLines = parts.slice(0, -1);
  const remainder = parts[parts.length - 1] || "";

  const oldPartialEl = viewport.querySelector<HTMLDivElement>("[data-partial-line='1']");
  if (oldPartialEl) {
    oldPartialEl.remove();
  }

  const caret = viewport.querySelector(".terminal-caret");
  if (caret) {
    caret.remove();
  }

  for (const line of completeLines) {
    viewport.appendChild(createStyledLogLine(line, true));
    state.renderedLineCount += 1;
  }

  state.partialLineBuffer = remainder;
  if (remainder.length > 0) {
    const partialEl = createStyledLogLine(remainder, true);
    partialEl.dataset.partialLine = "1";
    viewport.appendChild(partialEl);
  }

  syncTerminalCaret(Boolean(run && run.status === "running"));

  if (state.autoScroll) {
    viewport.scrollTop = viewport.scrollHeight;
  }
}

/**
 * 启停运行中任务耗时实时刷新计时器
 */
function syncElapsedTimer(): void {
  const scopedRuns = getScopeRuns();
  const hasRunning = scopedRuns.some((r) => r.status === "running");
  if (hasRunning && state.elapsedTimer === null) {
    state.elapsedTimer = window.setInterval(() => {
      renderHeaderStatus();
      for (const run of getScopeRuns()) {
        if (run.status === "running") {
          const durText = formatDuration(run);
          const el = document.querySelector<HTMLElement>(
            `[data-run-duration-id="${run.runId}"]`
          );
          if (el) {
            el.textContent = durText;
          }
          if (run.runId === state.selectedRunId) {
            byId<HTMLSpanElement>("focusedMeta").textContent =
              `${run.model} · ${run.reasoningEffort} · ${durText}`;
          }
        }
      }
    }, 250);
  } else if (!hasRunning && state.elapsedTimer !== null) {
    window.clearInterval(state.elapsedTimer);
    state.elapsedTimer = null;
  }
}

/**
 * 调用应用专属后端工具并解析结构化响应
 *
 * @param name MCP 工具名称
 * @param args 调用参数对象
 * @return 结构化数据载荷
 */
async function callAppTool<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const result = await app.callServerTool({ name, arguments: args });
  if (result.isError) {
    const msg = result.content?.[0]?.type === "text" ? result.content[0].text : "调用失败";
    throw new Error(msg);
  }
  return (result.structuredContent || {}) as T;
}

/**
 * 从宿主刷新任务与偏好而不重置执行配置的展开状态
 *
 * @param preferredRunId 可选优先选中的任务 ID
 */
async function refreshState(preferredRunId?: string | null): Promise<void> {
  const data = await callAppTool<{
    catalog?: { models?: CatalogModel[] };
    preferences?: CodexPreferences;
    runs?: CodexRunMeta[];
    activeRunId?: string | null;
    conversationId?: string | null;
    versionInfo?: VersionInfo;
  }>("codex_app_get_state", {
    activeRunId: preferredRunId || state.selectedRunId || undefined,
    conversationId: state.currentConversationId || undefined,
  });

  if (data.catalog?.models) {
    state.models = data.catalog.models;
  }
  if (data.preferences) {
    state.preferences = data.preferences;
  }
  if (Array.isArray(data.runs)) {
    state.runs = data.runs;
  }
  if (data.versionInfo) {
    state.versionInfo = data.versionInfo;
  }
  if (data.conversationId) {
    applyConversationBinding(data.conversationId);
  }

  const scopedRuns = getScopeRuns();
  const hasScoped = (id: string | null | undefined): id is string =>
    Boolean(id && scopedRuns.some((r) => r.runId === id));

  const targetId = hasScoped(preferredRunId)
    ? preferredRunId
    : hasScoped(state.selectedRunId)
    ? state.selectedRunId
    : hasScoped(data.activeRunId)
    ? data.activeRunId
    : scopedRuns[0]?.runId || null;

  if (targetId === null) {
    stopPollingTimer();
    state.selectedRunId = null;
    resetSelectedLogBuffer();
    renderAll(true);
    return;
  }

  renderAll(false);
  await selectRun(targetId);
}

/**
 * 选中指定任务并启动或停止日志轮询
 *
 * @param runId 任务标识
 */
async function selectRun(runId: string): Promise<void> {
  const changed = state.selectedRunId !== runId;
  state.selectedRunId = runId;
  if (changed) {
    resetSelectedLogBuffer();
  }
  renderSessionRail();
  renderViewerSection(changed, changed);

  await pollSelectedRunOnce();
  syncPollingTimer();
}

/**
 * 串行拉取一次当前选中任务的增量日志
 */
async function pollSelectedRunOnce(): Promise<void> {
  const runId = state.selectedRunId;
  if (!runId || state.pollInFlight) {
    return;
  }
  state.pollInFlight = true;
  try {
    const data = await callAppTool<{
      run?: CodexRunMeta;
      chunk?: string;
      nextOffset?: number;
      lastMessage?: string;
      promptPreview?: string;
    }>("codex_app_poll_log", {
      runId,
      offset: state.logOffset,
    });

    if (state.selectedRunId !== runId) {
      return;
    }

    let statusChanged = false;
    if (data.run) {
      const idx = state.runs.findIndex((r) => r.runId === data.run!.runId);
      if (idx >= 0) {
        statusChanged = state.runs[idx].status !== data.run.status;
        state.runs[idx] = data.run;
      } else {
        state.runs.unshift(data.run);
        statusChanged = true;
      }
    }

    const prevLast = state.lastMessage;
    const prevPrompt = state.promptPreview;
    if (typeof data.nextOffset === "number") {
      state.logOffset = data.nextOffset;
    }
    if (typeof data.lastMessage === "string") {
      state.lastMessage = data.lastMessage;
    }
    if (typeof data.promptPreview === "string") {
      state.promptPreview = data.promptPreview;
    }
    if (data.chunk) {
      appendLogChunk(data.chunk);
    }

    renderHeaderStatus();
    renderSessionRail();
    syncElapsedTimer();

    const needTabRefresh =
      (state.activeTab === "last" && prevLast !== state.lastMessage) ||
      (state.activeTab === "prompt" && prevPrompt !== state.promptPreview);
    renderViewerSection(needTabRefresh, false);

    if (statusChanged && data.run && data.run.status !== "running") {
      stopPollingTimer();
    } else if (data.run && data.run.status !== "running") {
      stopPollingTimer();
    }
  } catch {
    stopPollingTimer();
  } finally {
    state.pollInFlight = false;
  }
}

/**
 * 根据当前选中任务状态启停增量轮询定时器
 */
function syncPollingTimer(): void {
  const run = state.runs.find((r) => r.runId === state.selectedRunId);
  if (run && run.status === "running") {
    stopIdleWatcher();
    if (state.pollTimer === null) {
      state.pollTimer = window.setInterval(() => {
        void pollSelectedRunOnce();
      }, 650);
    }
  } else {
    stopPollingTimer();
    syncIdleWatcher();
  }
}

/**
 * 停止日志轮询定时器
 */
function stopPollingTimer(): void {
  if (state.pollTimer !== null) {
    window.clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
  syncIdleWatcher();
}

/**
 * 空闲态轻量检查是否有新启动的运行中任务
 */
async function checkForNewRuns(): Promise<void> {
  if (state.idlePollInFlight || state.pollTimer !== null || document.hidden) {
    return;
  }
  state.idlePollInFlight = true;
  try {
    const data = await callAppTool<{
      runs?: CodexRunMeta[];
      preferences?: CodexPreferences;
      conversationId?: string | null;
    }>("codex_app_get_state", {
      activeRunId: state.selectedRunId || undefined,
      conversationId: state.currentConversationId || undefined,
    });

    if (data.preferences) {
      state.preferences = data.preferences;
    }
    if (data.conversationId) {
      applyConversationBinding(data.conversationId);
    }

    if (!Array.isArray(data.runs)) {
      return;
    }

    const sigOf = (list: CodexRunMeta[]) =>
      list.map((r) => `${r.runId}:${r.status}:${r.conversationId || ""}`).join("|");
    const runsChanged = sigOf(data.runs) !== sigOf(state.runs);
    state.runs = data.runs;

    const scopedRuns = getScopeRuns();
    const activeRunning = scopedRuns.find((r) => r.status === "running");
    if (activeRunning && activeRunning.runId !== state.selectedRunId) {
      state.configCollapsed = true;
      renderConfigSection();
      await selectRun(activeRunning.runId);
      return;
    }

    if (runsChanged) {
      renderHeaderStatus();
      renderSessionRail();
      if (!scopedRuns.some((r) => r.runId === state.selectedRunId)) {
        state.selectedRunId = scopedRuns[0]?.runId || null;
        resetSelectedLogBuffer();
        if (state.selectedRunId) {
          await selectRun(state.selectedRunId);
        } else {
          renderViewerSection(true, false);
        }
      }
    }
  } catch {
    // 忽略空闲监听偶发异常
  } finally {
    state.idlePollInFlight = false;
  }
}

/**
 * 根据页面可见性与当前活动轮询状态启停空闲任务感知器
 */
function syncIdleWatcher(): void {
  if (!document.hidden && state.pollTimer === null) {
    if (state.idlePollTimer === null) {
      state.idlePollTimer = window.setInterval(() => {
        void checkForNewRuns();
      }, 2200);
    }
  } else {
    stopIdleWatcher();
  }
}

/**
 * 停止空闲任务感知定时器
 */
function stopIdleWatcher(): void {
  if (state.idlePollTimer !== null) {
    window.clearInterval(state.idlePollTimer);
    state.idlePollTimer = null;
  }
}

/**
 * 保存面板模型与执行偏好并展示反馈
 *
 * @param patch 待更新的偏好字段
 */
async function savePreferences(patch: Partial<CodexPreferences>): Promise<void> {
  const res = await callAppTool<{ preferences?: CodexPreferences }>(
    "codex_app_save_preferences",
    patch as Record<string, unknown>
  );
  if (res.preferences) {
    state.preferences = res.preferences;
  }
  renderConfigSection();
  renderHeaderStatus();
  flashToast("已保存");
}

/**
 * 取消当前正在运行的任务
 */
async function cancelSelectedRun(): Promise<void> {
  if (!state.selectedRunId) {
    return;
  }
  await callAppTool("codex_app_cancel_run", { runId: state.selectedRunId });
  await pollSelectedRunOnce();
}

/**
 * 删除已结束的历史任务记录
 *
 * @param runId 待删除的任务 ID
 */
async function deleteRun(runId: string): Promise<void> {
  const res = await callAppTool<{ runs?: CodexRunMeta[] }>("codex_app_delete_run", {
    runId,
  });
  if (Array.isArray(res.runs)) {
    state.runs = res.runs;
  } else {
    state.runs = state.runs.filter((r) => r.runId !== runId);
  }
  if (state.selectedRunId === runId) {
    stopPollingTimer();
    const scopedRuns = getScopeRuns();
    state.selectedRunId = scopedRuns[0]?.runId || null;
    resetSelectedLogBuffer();
    if (state.selectedRunId) {
      await selectRun(state.selectedRunId);
      return;
    }
  }
  renderAll(true);
}

/**
 * 批量清理当前可见范围内的已结束历史任务并保留运行中任务
 */
async function clearEndedRuns(): Promise<void> {
  const scopedRuns = getScopeRuns();
  const endedCount = scopedRuns.filter((r) => r.status !== "running").length;
  if (endedCount === 0) {
    return;
  }
  if (!state.clearConfirmArmed) {
    state.clearConfirmArmed = true;
    renderSessionRail();
    if (state.clearConfirmTimer !== null) {
      window.clearTimeout(state.clearConfirmTimer);
    }
    state.clearConfirmTimer = window.setTimeout(() => {
      state.clearConfirmArmed = false;
      state.clearConfirmTimer = null;
      renderSessionRail();
    }, 3000);
    return;
  }

  if (state.clearConfirmTimer !== null) {
    window.clearTimeout(state.clearConfirmTimer);
    state.clearConfirmTimer = null;
  }
  state.clearConfirmArmed = false;

  const scopeConvId =
    !isShowingAllSessions() && state.currentConversationId
      ? state.currentConversationId
      : undefined;
  const res = await callAppTool<{ runs?: CodexRunMeta[] }>(
    "codex_app_clear_ended_runs",
    scopeConvId ? { conversationId: scopeConvId } : {}
  );
  state.runs = Array.isArray(res.runs)
    ? res.runs
    : state.runs.filter(
        (r) =>
          r.status === "running" ||
          (scopeConvId ? r.conversationId !== scopeConvId : false)
      );

  const nextScoped = getScopeRuns();
  if (!nextScoped.some((r) => r.runId === state.selectedRunId)) {
    stopPollingTimer();
    state.selectedRunId = nextScoped[0]?.runId || null;
    resetSelectedLogBuffer();
    if (state.selectedRunId) {
      await selectRun(state.selectedRunId);
      return;
    }
  }
  renderAll(true);
}

/**
 * 切换是否查看全部 Antigravity 会话的历史记录
 *
 * @param forceValue 可选的强制目标状态
 */
function toggleShowAllSessions(forceValue?: boolean): void {
  if (isGlobalViewMode()) {
    return;
  }
  const next =
    typeof forceValue === "boolean" ? forceValue : !state.showAllSessions;
  if (next === state.showAllSessions) {
    return;
  }
  state.showAllSessions = next;
  state.clearConfirmArmed = false;
  if (state.clearConfirmTimer !== null) {
    window.clearTimeout(state.clearConfirmTimer);
    state.clearConfirmTimer = null;
  }

  const scopedRuns = getScopeRuns();
  if (state.selectedRunId && !scopedRuns.some((r) => r.runId === state.selectedRunId)) {
    stopPollingTimer();
    const nextId = scopedRuns[0]?.runId || null;
    state.selectedRunId = nextId;
    resetSelectedLogBuffer();
    if (nextId) {
      renderHeaderStatus();
      void selectRun(nextId);
      return;
    }
    renderAll(true);
    return;
  }

  if (!state.selectedRunId && scopedRuns.length > 0) {
    renderHeaderStatus();
    void selectRun(scopedRuns[0].runId);
    return;
  }

  renderAll(false);
}

/**
 * 向后端查询 Git 远端或 GitHub Release 更新状态
 */
async function checkPluginUpdate(): Promise<void> {
  if (state.updateBusy) {
    return;
  }
  state.updateBusy = true;
  state.updatePhase = "checking";
  renderVersionSection();
  try {
    const res = await callAppTool<{ updateInfo?: UpdateCheckResult }>(
      "codex_app_check_update",
      {}
    );
    if (res.updateInfo) {
      state.updateCheck = res.updateInfo;
      state.versionInfo = res.updateInfo;
    }
    state.updatePhase = "idle";
  } catch (err) {
    state.updatePhase = "error";
    state.updateCheck = {
      ...(state.versionInfo || {
        currentVersion: __PLUGIN_VERSION__,
        pluginRoot: "",
        repoDir: null,
        installMode: "standalone",
        branch: "",
        commit: "",
        tag: "",
        remoteUrl: "",
        githubRepo: null,
        dirty: false,
        configured: false,
      }),
      status: "error",
      hasUpdate: false,
      latestVersion: state.versionInfo?.currentVersion || __PLUGIN_VERSION__,
      remoteCommit: "",
      behindCount: 0,
      aheadCount: 0,
      changelogPreview: [],
      canApply: false,
      message: err instanceof Error ? err.message : String(err),
    };
  } finally {
    state.updateBusy = false;
    renderHeaderStatus();
    renderPermissionSheet();
  }
}

/**
 * 触发源仓库快进拉取 重新构建并同步插件目录
 */
async function applyPluginUpdate(): Promise<void> {
  if (state.updateBusy) {
    return;
  }
  state.updateBusy = true;
  state.updatePhase = "applying";
  renderVersionSection();
  try {
    const res = await callAppTool<{ updateResult?: UpdateCheckResult }>(
      "codex_app_apply_update",
      {}
    );
    if (res.updateResult) {
      state.versionInfo = res.updateResult;
      state.updateCheck = {
        ...res.updateResult,
        status: "up-to-date",
        hasUpdate: false,
        latestVersion: res.updateResult.currentVersion,
        remoteCommit: res.updateResult.commit,
        behindCount: 0,
        aheadCount: 0,
        changelogPreview: [],
        canApply: false,
        updated: true,
      };
    }
    state.updatePhase = "done";
    flashToast("插件更新完成");
  } catch (err) {
    state.updatePhase = "error";
    byId<HTMLSpanElement>("updateActionHint").textContent =
      err instanceof Error ? err.message : String(err);
  } finally {
    state.updateBusy = false;
    renderHeaderStatus();
    renderPermissionSheet();
  }
}

/**
 * 同步当前面板选择的 Codex 参数到对话上下文
 */
async function syncPreferencesToChat(): Promise<void> {
  if (!app.getHostCapabilities()?.updateModelContext) {
    return;
  }
  const summary = [
    `[Codex 控制台当前配置]`,
    `model=${state.preferences.model}`,
    `reasoningEffort=${state.preferences.reasoningEffort}`,
    `reviewModel=${state.preferences.reviewModel}`,
    `sandbox=${state.preferences.sandbox}`,
    `worktree=${state.preferences.worktree}`,
    `autoApprove=${state.preferences.autoApprove !== false}`,
  ].join(" ");
  await app.updateModelContext({
    content: [{ type: "text", text: summary }],
  });
  const label = byId<HTMLSpanElement>("syncBtnLabel");
  label.textContent = "已同步";
  window.setTimeout(() => {
    label.textContent = "同步到对话";
  }, 1500);
  flashToast("已同步到对话");
}

/**
 * 根据任务状态向 Antigravity 发送验收或后续处置询问消息
 */
async function sendVerifyMessage(): Promise<void> {
  const run = state.runs.find((r) => r.runId === state.selectedRunId);
  if (!run || !app.getHostCapabilities()?.message) {
    return;
  }
  const btn = byId<HTMLButtonElement>("sendVerifyBtn");
  const isSuccess = run.status === "succeeded";
  btn.textContent = "✓ 已发送";
  window.setTimeout(() => {
    btn.textContent = isSuccess ? "通知验收" : "询问后续处理";
  }, 1600);

  const text = isSuccess
    ? `Codex 任务 ${run.runId} 已完成（模型 ${run.model} / ${run.reasoningEffort}，目录 ${run.cwd}），请通过 codex_run(action="wait", runId="${run.runId}") 读取其结果并检查改动、运行测试完成验收。`
    : `Codex 任务 ${run.runId} 当前为 ${run.status} 状态（模型 ${run.model} / ${run.reasoningEffort}），请向我说明中断或失败情况并询问下一步处理方式（原会话续跑、重新发起、接管或放弃），不要自动重新运行。`;

  await app.sendMessage({
    role: "user",
    content: [{ type: "text", text }],
  });
}

/**
 * 绑定界面 DOM 事件与尺寸监听
 */
function bindDomEvents(): void {
  const toggleCollapse = () => {
    state.configCollapsed = !state.configCollapsed;
    renderConfigSection();
  };
  byId<HTMLButtonElement>("toggleConfigBtn").addEventListener("click", toggleCollapse);
  byId<HTMLButtonElement>("toggleConfigLabelBtn").addEventListener("click", toggleCollapse);

  const toggleRail = () => {
    if (isNarrowMode()) {
      state.drawerOpenNarrow = !state.drawerOpenNarrow;
    } else {
      state.railOpenWide = !state.railOpenWide;
    }
    renderSessionRail();
    window.setTimeout(() => renderViewerSection(false, false), 230);
  };
  byId<HTMLButtonElement>("railToggleBtn").addEventListener("click", toggleRail);
  byId<HTMLButtonElement>("closeRailBtn").addEventListener("click", toggleRail);
  byId<HTMLDivElement>("narrowBackdrop").addEventListener("click", () => {
    state.drawerOpenNarrow = false;
    renderSessionRail();
  });

  byId<HTMLButtonElement>("showAllSessionsSwitch").addEventListener("click", () => {
    toggleShowAllSessions();
  });

  byId<HTMLInputElement>("historySearchInput").addEventListener("input", (ev) => {
    state.historyQuery = (ev.target as HTMLInputElement).value;
    renderSessionRail();
  });

  byId<HTMLDivElement>("historyFilterChips")
    .querySelectorAll<HTMLButtonElement>(".filter-chip")
    .forEach((chip) => {
      chip.addEventListener("click", () => {
        state.historyFilter = (chip.dataset.filter || "all") as HistoryFilter;
        renderSessionRail();
      });
    });

  byId<HTMLButtonElement>("clearEndedBtn").addEventListener("click", () => {
    void clearEndedRuns();
  });

  byId<HTMLButtonElement>("permBtn").addEventListener("click", () => {
    state.permOpen = true;
    renderPermissionSheet();
  });

  byId<HTMLButtonElement>("versionBadgeBtn").addEventListener("click", () => {
    state.permOpen = true;
    renderPermissionSheet();
    requestAnimationFrame(() => {
      document.getElementById("updateSection")?.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
      });
    });
    if (state.versionInfo?.configured && !state.updateCheck && !state.updateBusy) {
      void checkPluginUpdate();
    }
  });

  byId<HTMLButtonElement>("checkUpdateBtn").addEventListener("click", () => {
    void checkPluginUpdate();
  });

  byId<HTMLButtonElement>("applyUpdateBtn").addEventListener("click", () => {
    void applyPluginUpdate();
  });

  byId<HTMLButtonElement>("closePermBtn").addEventListener("click", () => {
    state.permOpen = false;
    renderPermissionSheet();
  });

  byId<HTMLDivElement>("permOverlay").addEventListener("click", (ev) => {
    if (ev.target === byId<HTMLDivElement>("permOverlay")) {
      state.permOpen = false;
      renderPermissionSheet();
    }
  });

  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && state.permOpen) {
      state.permOpen = false;
      renderPermissionSheet();
    }
  });

  byId<HTMLButtonElement>("copyToolNameBtn").addEventListener("click", () => {
    const btn = byId<HTMLButtonElement>("copyToolNameBtn");
    if (navigator.clipboard) {
      void navigator.clipboard.writeText("codex-executor_console / codex_run");
      btn.textContent = "✓ 已复制";
      window.setTimeout(() => {
        btn.textContent = "复制名称";
      }, 1200);
    }
  });

  byId<HTMLButtonElement>("triggerPreAuthBtn").addEventListener("click", () => {
    if (!app.getHostCapabilities()?.message) {
      return;
    }
    const statusEl = byId<HTMLSpanElement>("preAuthStatusText");
    statusEl.textContent = "已发送预授权请求 请在对话弹窗中点击 Always Allow";
    state.permOpen = false;
    renderPermissionSheet();
    void app.sendMessage({
      role: "user",
      content: [
        {
          type: "text",
          text: '请调用一次 codex_run(action="preferences")，仅用于触发一次权限弹窗让我勾选 Always Allow 完成一次性授权。',
        },
      ],
    });
  });

  byId<HTMLButtonElement>("openConfigFromPermBtn").addEventListener("click", () => {
    state.permOpen = false;
    state.configCollapsed = false;
    renderPermissionSheet();
    renderConfigSection();
  });

  byId<HTMLButtonElement>("refreshBtn").addEventListener("click", () => {
    const icon = byId<HTMLElement>("refreshIcon");
    icon.classList.remove("spin-once");
    void icon.offsetWidth;
    icon.classList.add("spin-once");
    void refreshState();
  });

  byId<HTMLButtonElement>("syncContextBtn").addEventListener("click", () => {
    void syncPreferencesToChat();
  });

  byId<HTMLSelectElement>("modelSelect").addEventListener("change", (ev) => {
    const slug = (ev.target as HTMLSelectElement).value;
    const modelMeta = state.models.find((m) => m.slug === slug);
    const validEfforts = new Set(
      (modelMeta?.supportedReasoningLevels || []).map((l) => l.effort)
    );
    const nextEffort =
      validEfforts.size > 0 && !validEfforts.has(state.preferences.reasoningEffort)
        ? modelMeta!.defaultReasoningLevel || "high"
        : state.preferences.reasoningEffort;
    void savePreferences({ model: slug, reasoningEffort: nextEffort });
  });

  byId<HTMLSelectElement>("reviewModelSelect").addEventListener("change", (ev) => {
    void savePreferences({ reviewModel: (ev.target as HTMLSelectElement).value });
  });

  byId<HTMLSelectElement>("sandboxSelect").addEventListener("change", (ev) => {
    void savePreferences({ sandbox: (ev.target as HTMLSelectElement).value });
  });

  byId<HTMLButtonElement>("autoApproveSwitch").addEventListener("click", () => {
    void savePreferences({ autoApprove: state.preferences.autoApprove === false });
  });

  byId<HTMLButtonElement>("worktreeSwitch").addEventListener("click", () => {
    void savePreferences({ worktree: !state.preferences.worktree });
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      stopIdleWatcher();
    } else {
      syncIdleWatcher();
      void checkForNewRuns();
    }
  });

  byId<HTMLDivElement>("viewerTabs")
    .querySelectorAll<HTMLButtonElement>(".tab-btn")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextTab = (btn.dataset.tab || "log") as "log" | "last" | "prompt";
        if (state.activeTab !== nextTab) {
          state.activeTab = nextTab;
          renderViewerSection(true, true);
        }
      });
    });

  byId<HTMLButtonElement>("autoScrollSwitch").addEventListener("click", () => {
    state.autoScroll = !state.autoScroll;
    updateSwitchUi("autoScrollSwitch", state.autoScroll);
    if (state.autoScroll && state.activeTab === "log") {
      const vp = byId<HTMLDivElement>("logViewport");
      vp.scrollTop = vp.scrollHeight;
    }
  });

  byId<HTMLButtonElement>("viewModeBtn").addEventListener("click", () => {
    if (state.rawTabs.has(state.activeTab)) state.rawTabs.delete(state.activeTab);
    else state.rawTabs.add(state.activeTab);
    renderViewerSection(true, true);
  });

  byId<HTMLButtonElement>("copyLogBtn").addEventListener("click", () => {
    const btn = byId<HTMLButtonElement>("copyLogBtn");
    const text =
      state.activeTab === "log"
        ? state.logText
        : state.activeTab === "last"
        ? state.lastMessage
        : state.promptPreview;
    if (navigator.clipboard && text) {
      void navigator.clipboard.writeText(text);
      btn.textContent = "✓ 已复制";
      window.setTimeout(() => {
        btn.textContent = "复制";
      }, 1200);
    }
  });

  byId<HTMLButtonElement>("sessionPill").addEventListener("click", () => {
    const btn = byId<HTMLButtonElement>("sessionPill");
    const run = state.runs.find((r) => r.runId === state.selectedRunId);
    if (run?.sessionId && navigator.clipboard) {
      void navigator.clipboard.writeText(run.sessionId);
      const prev = btn.textContent || "";
      btn.textContent = "✓ 已复制";
      window.setTimeout(() => {
        btn.textContent = prev;
      }, 1200);
    }
  });

  byId<HTMLButtonElement>("cancelRunBtn").addEventListener("click", () => {
    void cancelSelectedRun();
  });

  byId<HTMLButtonElement>("sendVerifyBtn").addEventListener("click", () => {
    void sendVerifyMessage();
  });

  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => {
      const selectedModel = state.models.find((m) => m.slug === state.preferences.model);
      if (!state.configCollapsed) {
        renderEffortSegmented(selectedModel);
      }
      renderSessionRail();
      renderViewerSection(false, false);
    });
    ro.observe(byId<HTMLDivElement>("splitStage"));
    ro.observe(byId<HTMLDivElement>("effortSegmented"));
    ro.observe(byId<HTMLDivElement>("viewerTabs"));
  }
}

/**
 * 同步宿主主题色板与字体变量
 *
 * @param ctx 宿主上下文对象
 */
function applyHostContext(ctx: ReturnType<App["getHostContext"]>): void {
  if (!ctx) {
    return;
  }
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
  const detectedConvId = extractConversationIdFromContext(ctx as Record<string, unknown>);
  if (detectedConvId && applyConversationBinding(detectedConvId)) {
    renderAll(!state.selectedRunId);
    if (state.selectedRunId) {
      void selectRun(state.selectedRunId);
    }
  }
}

/**
 * 连接宿主并绑定任务变化及控制台初始渲染
 */
async function bootstrap(): Promise<void> {
  bindDomEvents();

  app.onhostcontextchanged = (ctx) => {
    applyHostContext(ctx);
  };

  app.ontoolinput = (params) => {
    const args = (params?.arguments || {}) as {
      runId?: string;
      conversationId?: string;
    };
    if (args.conversationId) {
      applyConversationBinding(args.conversationId);
    }
    if (args.runId) {
      void selectRun(args.runId);
    }
  };

  app.ontoolresult = (result) => {
    const sc = (result?.structuredContent || {}) as {
      catalog?: { models?: CatalogModel[] };
      preferences?: CodexPreferences;
      runs?: CodexRunMeta[];
      activeRunId?: string;
      runId?: string;
      conversationId?: string | null;
      versionInfo?: VersionInfo;
    };
    if (sc.catalog?.models) {
      state.models = sc.catalog.models;
    }
    if (sc.preferences) {
      state.preferences = sc.preferences;
    }
    if (sc.versionInfo) {
      state.versionInfo = sc.versionInfo;
    }
    if (Array.isArray(sc.runs)) {
      const merged = new Map<string, CodexRunMeta>();
      for (const item of sc.runs) {
        merged.set(item.runId, item);
      }
      for (const existing of state.runs) {
        if (!merged.has(existing.runId) && existing.status === "running") {
          merged.set(existing.runId, existing);
        }
      }
      state.runs = Array.from(merged.values()).sort((a, b) =>
        String(b.startedAt || "").localeCompare(String(a.startedAt || ""))
      );
    }

    const requestedId = sc.activeRunId || sc.runId || null;
    const requestedRun = requestedId
      ? state.runs.find((r) => r.runId === requestedId) || null
      : null;
    const resolvedConvId = sc.conversationId || requestedRun?.conversationId || null;
    if (resolvedConvId) {
      applyConversationBinding(resolvedConvId);
    }

    const scopedRuns = getScopeRuns();
    const targetId =
      requestedId && scopedRuns.some((r) => r.runId === requestedId)
        ? requestedId
        : scopedRuns[0]?.runId || null;
    const targetRun = targetId ? scopedRuns.find((r) => r.runId === targetId) || null : null;
    if (targetRun && targetRun.status === "running") {
      state.configCollapsed = true;
    }
    if (targetId === null) {
      stopPollingTimer();
      state.selectedRunId = null;
      resetSelectedLogBuffer();
      renderAll(true);
      return;
    }
    renderAll(false);
    void selectRun(targetId);
  };

  app.ontoolcancelled = () => {
    void refreshState();
  };

  await app.connect();
  const initialCtx = app.getHostContext();
  const initialConvId = extractConversationIdFromContext(
    initialCtx as Record<string, unknown>
  );
  if (initialConvId) {
    state.currentConversationId = initialConvId;
  }
  applyHostContext(initialCtx);
  await refreshState();
  syncIdleWatcher();
}

void bootstrap();

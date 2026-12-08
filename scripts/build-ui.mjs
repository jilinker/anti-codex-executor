/**
 * 构建自包含控制台单页 HTML 产物
 * 将捆绑后的脚本与样式内联进单个文件以符合严格 CSP 策略
 *
 * @author ajie
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "..");
const PLUGIN_JSON_PATH = path.join(PLUGIN_ROOT, "plugin.json");
const ENTRY_TS = path.join(PLUGIN_ROOT, "src", "ui", "console.ts");
const CSS_PATH = path.join(PLUGIN_ROOT, "src", "ui", "console.css");
const DIST_DIR = path.join(PLUGIN_ROOT, "dist");
const OUT_HTML = path.join(DIST_DIR, "console.html");

/**
 * 读取插件清单元数据中的语义化版本号
 *
 * @return 版本号字符串 默认 1.0.0
 */
function readPluginVersion() {
  if (!fs.existsSync(PLUGIN_JSON_PATH)) {
    return "1.0.0";
  }
  try {
    const raw = JSON.parse(fs.readFileSync(PLUGIN_JSON_PATH, "utf8"));
    return String(raw.version || "1.0.0").trim() || "1.0.0";
  } catch {
    return "1.0.0";
  }
}

/**
 * 组装单页控制台并在连接宿主前以收起状态显示执行配置
 *
 * @param cssText 内联样式文本
 * @param jsText 内联捆绑脚本文本
 * @param pluginVersion 当前插件语义化版本号
 * @return 自包含 HTML 字符串
 */
function renderHtmlDocument(cssText, jsText, pluginVersion) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Codex 控制台</title>
  <style>
${cssText}
  </style>
</head>
<body>
  <div class="app-shell">
    <header class="header-bar">
      <div class="header-title-wrap">
        <div class="brand-badge" aria-hidden="true">
          <svg class="brand-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="6 8 11 12 6 16"></polyline>
            <line x1="12" y1="16" x2="18" y2="16"></line>
          </svg>
        </div>
        <h1 class="header-title">Codex 控制台</h1>
        <button id="versionBadgeBtn" type="button" class="version-pill tabular-nums" title="查看插件版本与在线更新">
          <span id="versionBadgeText">v${pluginVersion}</span>
          <span id="versionUpdateDot" class="version-dot hidden"></span>
        </button>
        <div id="headerStatusPill" class="status-pill">
          <span class="dot-wrap">
            <span id="headerStatusPing" class="dot-ping hidden"></span>
            <span id="headerStatusDot" class="dot-core"></span>
          </span>
          <span id="headerStatusText" class="tabular-nums">就绪</span>
        </div>
      </div>

      <div class="header-actions">
        <button id="syncContextBtn" type="button" class="btn">
          <svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path>
          </svg>
          <span id="syncBtnLabel">同步到对话</span>
        </button>
        <button id="refreshBtn" type="button" class="btn" title="刷新状态">
          <svg id="refreshIcon" class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="23 4 23 10 17 10"></polyline>
            <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path>
          </svg>
          <span>刷新</span>
        </button>
        <button id="permBtn" type="button" class="btn" title="权限配置与版本更新">
          <svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path>
          </svg>
          <span>设置与更新</span>
        </button>
        <button id="railToggleBtn" type="button" class="btn" title="展开或收起右侧会话栏">
          <svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="3" y="3" width="18" height="18" rx="2"></rect>
            <line x1="15" y1="3" x2="15" y2="21"></line>
          </svg>
          <span id="railToggleLabel" class="tabular-nums">会话栏 (0)</span>
        </button>
      </div>
    </header>

    <div id="splitStage" class="split-stage">
      <div id="narrowBackdrop" class="narrow-backdrop hidden"></div>

      <main class="left-pane">
        <section class="card">
          <div class="config-header">
            <button id="toggleConfigBtn" type="button" class="config-trigger is-collapsed" aria-controls="configAccordion" aria-expanded="false">
              <svg class="chevron-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <polyline points="6 9 12 15 18 9"></polyline>
              </svg>
              <span class="section-label">执行配置</span>
              <span id="configSummaryText" class="config-summary-text">gpt-6.2-astra · xhigh · workspace-write</span>
            </button>
            <div class="config-right">
              <span id="saveToast" class="save-toast">
                <svg class="toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <polyline points="20 6 9 17 4 12"></polyline>
                </svg>
                <span id="saveToastText">已保存</span>
              </span>
              <button id="toggleConfigLabelBtn" type="button" class="btn btn-xs" aria-controls="configAccordion" aria-expanded="false">展开</button>
            </div>
          </div>

          <div id="configAccordion" class="accordion-grid is-collapsed" inert>
            <div class="accordion-inner">
              <div class="config-body">
                <div class="field-row">
                  <div class="field-head">
                    <label class="field-label" for="modelSelect">主执行模型</label>
                    <span id="modelDescText" class="field-hint"></span>
                  </div>
                  <div class="select-wrap">
                    <select id="modelSelect" class="select-input"></select>
                    <svg class="select-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <polyline points="6 9 12 15 18 9"></polyline>
                    </svg>
                  </div>
                </div>

                <div class="field-row">
                  <div class="field-head">
                    <span class="field-label">推理深度 <span class="mono-dim">model_reasoning_effort</span></span>
                    <span id="effortHintText" class="field-hint"></span>
                  </div>
                  <div id="effortSegmented" class="segmented-control" role="radiogroup" aria-label="推理深度">
                    <div id="effortThumb" class="sliding-thumb segmented-thumb"></div>
                    <div id="effortButtons" class="segmented-buttons"></div>
                  </div>
                </div>

                <div class="field-grid">
                  <div class="field-row">
                    <label class="field-label" for="sandboxSelect">沙盒权限</label>
                    <div class="select-wrap">
                      <select id="sandboxSelect" class="select-input">
                        <option value="workspace-write">workspace-write (推荐)</option>
                        <option value="read-only">read-only (只读)</option>
                        <option value="danger-full-access">danger-full-access</option>
                      </select>
                      <svg class="select-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <polyline points="6 9 12 15 18 9"></polyline>
                      </svg>
                    </div>
                  </div>

                  <div class="field-row">
                    <label class="field-label" for="reviewModelSelect">独立评审模型</label>
                    <div class="select-wrap">
                      <select id="reviewModelSelect" class="select-input"></select>
                      <svg class="select-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <polyline points="6 9 12 15 18 9"></polyline>
                      </svg>
                    </div>
                  </div>
                </div>

                <div class="toggle-row">
                  <div class="toggle-copy">
                    <span class="toggle-title">Codex 自动审核 (--approve-for-me)</span>
                    <span class="toggle-sub">在 workspace-write 沙盒内启用 Codex 原生自动审核</span>
                  </div>
                  <button id="autoApproveSwitch" type="button" role="switch" aria-checked="true" aria-label="在 workspace-write 沙盒内启用 Codex 原生自动审核" class="switch-track is-on">
                    <span id="autoApproveKnob" class="switch-knob"></span>
                  </button>
                </div>

                <div class="toggle-row">
                  <div class="toggle-copy">
                    <span class="toggle-title">Git Worktree 隔离</span>
                    <span class="toggle-sub">并发写任务自动创建独立分支工作树</span>
                  </div>
                  <button id="worktreeSwitch" type="button" role="switch" aria-checked="false" aria-label="默认启用 Git Worktree 隔离" class="switch-track">
                    <span id="worktreeKnob" class="switch-knob"></span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section class="viewer-card">
          <div id="activityTrack" class="activity-track">
            <div class="activity-sweep"></div>
          </div>

          <div class="focused-bar">
            <div class="focused-left">
              <span id="focusedStatusBadge" class="focused-status"></span>
              <span id="focusedTitle" class="focused-title">等待任务启动</span>
            </div>
            <span id="focusedMeta" class="focused-meta tabular-nums"></span>
          </div>

          <div class="viewer-toolbar">
            <div id="viewerTabs" class="tabs" role="tablist">
              <div id="tabThumb" class="sliding-thumb tab-thumb"></div>
              <button id="tabLogBtn" type="button" data-tab="log" role="tab" class="tab-btn active">实时日志</button>
              <button id="tabLastBtn" type="button" data-tab="last" role="tab" class="tab-btn">最终总结</button>
              <button id="tabPromptBtn" type="button" data-tab="prompt" role="tab" class="tab-btn">任务书</button>
            </div>

            <div class="viewer-actions">
              <button id="sessionPill" type="button" class="session-pill hidden"></button>
              <label class="switch-inline">
                <span>自动滚动</span>
                <button id="autoScrollSwitch" type="button" role="switch" aria-checked="true" aria-label="自动滚动" class="switch-track switch-sm is-on">
                  <span id="autoScrollKnob" class="switch-knob"></span>
                </button>
              </label>
              <button id="viewModeBtn" type="button" class="btn btn-xs" title="在排版视图与原始文本间切换">原文</button>
              <button id="copyLogBtn" type="button" class="btn btn-xs">复制</button>
              <button id="cancelRunBtn" type="button" class="btn btn-xs btn-danger hidden">中止</button>
              <button id="sendVerifyBtn" type="button" class="btn btn-xs btn-primary hidden">通知验收</button>
            </div>
          </div>

          <div id="logViewport" class="log-viewport"></div>
        </section>
      </main>

      <aside id="sessionRail" class="session-rail">
        <div class="rail-header">
          <span id="railCountTitle" class="rail-title tabular-nums">会话列表 (0)</span>
          <div class="rail-header-actions">
            <button id="clearEndedBtn" type="button" class="btn btn-xs">清理已结束</button>
            <button id="closeRailBtn" type="button" class="btn btn-xs" title="收起会话栏">»</button>
          </div>
        </div>

        <div class="rail-filters">
          <div class="rail-scope-row">
            <span id="railScopeBadge" class="rail-scope-badge" title="当前显示的会话范围">当前会话</span>
            <label class="switch-inline rail-scope-toggle" title="默认关闭 仅查看当前 Antigravity 会话对应的 Codex 任务 开启后查看全部">
              <span>查看全部</span>
              <button id="showAllSessionsSwitch" type="button" role="switch" aria-checked="false" aria-label="查看全部会话" class="switch-track switch-sm">
                <span id="showAllSessionsKnob" class="switch-knob"></span>
              </button>
            </label>
          </div>

          <div class="search-wrap">
            <svg class="search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="11" cy="11" r="8"></circle>
              <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
            </svg>
            <input id="historySearchInput" type="text" class="search-input" placeholder="搜索标题、模型或 sessionId..." />
          </div>

          <div id="historyFilterChips" class="filter-chips">
            <button type="button" data-filter="all" class="filter-chip is-active">全部</button>
            <button type="button" data-filter="running" class="filter-chip">运行中</button>
            <button type="button" data-filter="succeeded" class="filter-chip">已完成</button>
            <button type="button" data-filter="ended_other" class="filter-chip">异常</button>
          </div>
        </div>

        <div id="sessionList" class="session-list"></div>
      </aside>
    </div>

    <div id="permOverlay" class="perm-overlay hidden" role="dialog" aria-modal="true" aria-labelledby="permDialogTitle">
      <div id="permSheet" class="perm-sheet">
        <div class="perm-head">
          <h2 id="permDialogTitle" class="perm-title">插件设置（权限与版本更新）</h2>
          <button id="closePermBtn" type="button" class="btn btn-xs" aria-label="关闭">关闭</button>
        </div>

        <div class="perm-body">
          <section class="perm-section">
            <div class="perm-section-title">1. Antigravity 宿主一次性授权</div>
            <p class="perm-desc">
              启动、恢复和取消任务共用下方工具。首次授权时选择「始终允许」，后续调用该工具时无需重复确认。
            </p>
            <div class="perm-code-row">
              <code class="perm-code">codex-executor_console / codex_run</code>
              <button id="copyToolNameBtn" type="button" class="btn btn-xs">复制名称</button>
            </div>
            <div class="perm-actions-row">
              <button id="triggerPreAuthBtn" type="button" class="btn btn-primary">一键触发预授权测试</button>
              <span id="preAuthStatusText" class="perm-hint"></span>
            </div>
            <p id="preAuthGlobalHint" class="perm-desc hidden">
              提示：当前处于侧边栏全局视图，请从某个对话的右侧面板点击「权限设置」后触发预授权，或在下方设置路径中手动放行。
            </p>
            <ol class="perm-steps">
              <li>点击上方「一键触发预授权测试」后，对话会安全调用一次只读配置查询。</li>
              <li>在弹出的 Antigravity 权限卡片中选择 <strong>Always Allow（始终允许）</strong>。</li>
              <li>如需随时查看或撤销，请前往宿主菜单：<code>左侧栏 Settings → Permission Grants / MCP Servers → codex-executor_console → codex_run</code>。</li>
            </ol>
          </section>

          <section class="perm-section">
            <div class="perm-section-head">
              <span class="perm-section-title">2. Codex 执行器沙盒权限速览</span>
              <button id="openConfigFromPermBtn" type="button" class="btn btn-xs">去调整执行配置</button>
            </div>
            <div class="perm-kv-grid">
              <div class="perm-kv">
                <span class="perm-k">沙盒策略</span>
                <span id="permSandboxText" class="perm-v">workspace-write</span>
              </div>
              <div class="perm-kv">
                <span class="perm-k">Codex 自动审核</span>
                <span id="permAutoApproveText" class="perm-v">已开启</span>
              </div>
              <div class="perm-kv">
                <span class="perm-k">Worktree 隔离</span>
                <span id="permWorktreeText" class="perm-v">关闭</span>
              </div>
            </div>
          </section>

          <section id="updateSection" class="perm-section">
            <div class="perm-section-head">
              <span class="perm-section-title">3. 版本管理与在线更新</span>
              <span id="updateStatePill" class="update-pill">未检查</span>
            </div>
            <div class="perm-kv-grid">
              <div class="perm-kv">
                <span class="perm-k">当前版本</span>
                <span id="verCurrentText" class="perm-v tabular-nums">v${pluginVersion}</span>
              </div>
              <div class="perm-kv">
                <span class="perm-k">安装模式</span>
                <span id="verModeText" class="perm-v">-</span>
              </div>
              <div class="perm-kv">
                <span class="perm-k">远程仓库</span>
                <span id="verRemoteText" class="perm-v">未配置</span>
              </div>
            </div>
            <div id="updateStatusBox" class="update-status-box">
              <div id="updateStatusText" class="update-status-text">点击「检查更新」对比远端版本与本地状态</div>
              <ul id="updateChangelogList" class="update-changelog hidden"></ul>
            </div>
            <div class="perm-actions-row">
              <button id="checkUpdateBtn" type="button" class="btn">检查更新</button>
              <button id="applyUpdateBtn" type="button" class="btn btn-primary hidden">立即更新</button>
              <span id="updateActionHint" class="perm-hint"></span>
            </div>
          </section>
        </div>
      </div>
    </div>
  </div>
  <script>
${jsText}
  </script>
</body>
</html>
`;
}

/**
 * 执行前端打包与单文件输出
 */
async function build() {
  const pluginVersion = readPluginVersion();
  const result = await esbuild.build({
    entryPoints: [ENTRY_TS],
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: ["es2022"],
    minify: true,
    legalComments: "none",
    define: {
      __PLUGIN_VERSION__: JSON.stringify(pluginVersion),
    },
  });

  const jsCode = result.outputFiles[0].text.replace(/<\/script>/gi, "<\\/script>");
  const cssCode = fs.readFileSync(CSS_PATH, "utf8");
  const html = renderHtmlDocument(cssCode, jsCode, pluginVersion);

  fs.mkdirSync(DIST_DIR, { recursive: true });
  fs.writeFileSync(OUT_HTML, html, "utf8");
  const sizeKb = (Buffer.byteLength(html, "utf8") / 1024).toFixed(1);
  console.log(`Built ${OUT_HTML} (${sizeKb} KiB)`);
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});

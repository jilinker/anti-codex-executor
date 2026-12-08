/**
 * Codex Executor MCP 服务入口
 * 提供模型可见工具 应用专属工具与右侧控制台 UI 资源
 *
 * @author ajie
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { loadCodexCatalog } from "./codex_catalog.mjs";
import { CodexRunManager } from "./run_manager.mjs";
import {
  applyUpdate,
  checkForUpdates,
  getVersionInfo,
  readPluginManifest,
} from "./updater.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "..");
const PLUGIN_VERSION = readPluginManifest(PLUGIN_ROOT).version;
const APP_URI = "ui://codex-executor/console.html";
const APP_MIME_TYPE = "text/html;profile=mcp-app";
const DIST_HTML_PATH = path.join(PLUGIN_ROOT, "dist", "console.html");

const PANEL_META = {
  ui: { resourceUri: APP_URI },
  "com.google.antigravity/ui": {
    entrypoints: [
      { type: "aux_pane", title: "Codex 控制台" },
      { type: "global", title: "Codex 控制台" },
    ],
  },
};

const APP_ONLY_META = {
  ui: { visibility: ["app"] },
};

/**
 * 解析命令行参数中的数据存储目录
 *
 * @param argv 进程参数数组
 * @return 解析后的数据目录绝对路径
 */
function parseDataDirArg(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--data-dir" && argv[i + 1]) {
      return path.resolve(argv[i + 1]);
    }
    if (token.startsWith("--data-dir=")) {
      return path.resolve(token.slice("--data-dir=".length));
    }
  }
  return path.join(os.homedir(), ".gemini", "config", "plugins", "codex-executor", ".data");
}

/**
 * 构建工具注册定义列表
 *
 * @return MCP 工具定义数组
 */
function buildToolDefinitions() {
  return [
    {
      name: "codex_open_console",
      description: "打开或刷新右侧 Codex 控制台面板，查看当前选定模型、推理深度配置以及历史/实时任务日志。",
      inputSchema: {
        type: "object",
        properties: {
          runId: {
            type: "string",
            description: "可选，指定打开后默认聚焦的任务 ID。",
          },
          conversationId: {
            type: "string",
            description: "可选，当前 Antigravity 会话 ID，用于将右侧控制台默认绑定并过滤到该会话对应的 Codex 任务。",
          },
        },
        additionalProperties: false,
      },
      _meta: PANEL_META,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    {
      name: "codex_run",
      description: "统一调度 Codex 执行器子代理全部操作（只需授权一次），覆盖代码探索、源码查询、修改实现、测试验证与只读评审。通过 action 区分：preferences 读取当前配置与模型目录；start 启动新任务（探索/查询可指定 sandbox=read-only）；resume 基于原会话续跑；review 发起只读评审；wait 获取结果或等待完成；cancel 中止运行中任务。每次会话首次调用前须询问用户是否开启全自动模式，未回复或未明确确认时默认走手动通知（启动后结束当前轮次，待用户在右侧控制台点击「通知验收」）。",
      inputSchema: {
        type: "object",
        required: ["action"],
        properties: {
          action: {
            type: "string",
            enum: ["preferences", "start", "resume", "review", "wait", "cancel"],
            description: "执行动作：preferences | start | resume | review | wait | cancel。",
          },
          cwd: {
            type: "string",
            description: "start/resume/review 必填，目标仓库或工作目录绝对路径。",
          },
          conversationId: {
            type: "string",
            description: "可选，建议在 start/resume/review 时传入当前 Antigravity 会话 ID（<user_information> 中的 Conversation ID），以便 Codex 控制台默认只跟随当前会话。",
          },
          prompt: {
            type: "string",
            description: "start/resume 必填（review 可选），完整任务书或返工反馈。",
          },
          title: {
            type: "string",
            description: "可选，简短任务标题用于控制台列表展示。",
          },
          runId: {
            type: "string",
            description: "wait/cancel 必填（resume 可选用于解析 sessionId），任务 ID。",
          },
          sessionId: {
            type: "string",
            description: "resume 可选，显式指定 Codex session UUID；未传 runId 与 sessionId 时使用 --last。",
          },
          model: {
            type: "string",
            description: "可选，覆盖面板当前模型（如 gpt-6.2-astra）。",
          },
          reasoningEffort: {
            type: "string",
            enum: ["none", "low", "medium", "high", "xhigh", "max", "ultra"],
            description: "可选，覆盖面板当前推理深度。",
          },
          sandbox: {
            type: "string",
            enum: ["read-only", "workspace-write", "danger-full-access"],
            description: "start 可选，覆盖沙盒权限模式。",
          },
          worktree: {
            type: "boolean",
            description: "start 可选，是否在独立 Git worktree 中运行。",
          },
          autoApprove: {
            type: "boolean",
            description: "start 可选，是否在 workspace-write 沙盒内启用 Codex 原生自动审核 (--approve-for-me)。",
          },
          target: {
            type: "string",
            enum: ["uncommitted", "base", "commit"],
            description: "review 可选，评审范围默认 uncommitted。",
          },
          base: {
            type: "string",
            description: "review 且 target=base 时的基准分支名。",
          },
          commit: {
            type: "string",
            description: "review 且 target=commit 时的提交 SHA。",
          },
          timeoutSec: {
            type: "number",
            description: "wait 可选，单次等待秒数默认 55 最大 180。",
          },
        },
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    {
      name: "codex_app_get_state",
      description: "供控制台界面读取模型目录、当前偏好与任务列表。",
      inputSchema: {
        type: "object",
        properties: {
          activeRunId: {
            type: "string",
          },
          conversationId: {
            type: "string",
          },
        },
        additionalProperties: false,
      },
      _meta: APP_ONLY_META,
    },
    {
      name: "codex_app_save_preferences",
      description: "供控制台界面保存用户选择的 Codex 模型与执行参数。",
      inputSchema: {
        type: "object",
        properties: {
          model: { type: "string" },
          reasoningEffort: {
            type: "string",
            enum: ["none", "low", "medium", "high", "xhigh", "max", "ultra"],
          },
          reviewModel: { type: "string" },
          sandbox: {
            type: "string",
            enum: ["read-only", "workspace-write", "danger-full-access"],
          },
          worktree: { type: "boolean" },
          autoApprove: { type: "boolean" },
        },
        additionalProperties: false,
      },
      _meta: APP_ONLY_META,
    },
    {
      name: "codex_app_poll_log",
      description: "供控制台界面增量拉取任务实时日志分片。",
      inputSchema: {
        type: "object",
        required: ["runId"],
        properties: {
          runId: { type: "string" },
          offset: { type: "number" },
          maxBytes: { type: "number" },
        },
        additionalProperties: false,
      },
      _meta: APP_ONLY_META,
    },
    {
      name: "codex_app_cancel_run",
      description: "供控制台界面取消运行中的任务。",
      inputSchema: {
        type: "object",
        required: ["runId"],
        properties: {
          runId: { type: "string" },
        },
        additionalProperties: false,
      },
      _meta: APP_ONLY_META,
    },
    {
      name: "codex_app_delete_run",
      description: "供控制台界面删除已结束的历史任务。",
      inputSchema: {
        type: "object",
        required: ["runId"],
        properties: {
          runId: { type: "string" },
        },
        additionalProperties: false,
      },
      _meta: APP_ONLY_META,
    },
    {
      name: "codex_app_clear_ended_runs",
      description: "供控制台界面批量清理已结束的历史任务，传入 conversationId 时仅清理该会话的任务。",
      inputSchema: {
        type: "object",
        properties: {
          conversationId: {
            type: "string",
          },
        },
        additionalProperties: false,
      },
      _meta: APP_ONLY_META,
    },
    {
      name: "codex_app_get_version_info",
      description: "供控制台界面读取插件版本 安装模式与关联仓库状态。",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      _meta: APP_ONLY_META,
    },
    {
      name: "codex_app_check_update",
      description: "供控制台界面检查 Git 远端或 GitHub Releases 是否有新版本。",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      _meta: APP_ONLY_META,
    },
    {
      name: "codex_app_apply_update",
      description: "供控制台界面在源仓库工作区干净时执行拉取构建并同步插件目录。",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      _meta: APP_ONLY_META,
    },
  ];
}

/**
 * 格式化标准成功工具响应
 *
 * @param text 面向模型的文本摘要
 * @param structuredContent 面向界面与结构化调用的数据载荷
 * @return MCP 工具返回对象
 */
function okResult(text, structuredContent) {
  return {
    content: [{ type: "text", text }],
    structuredContent,
  };
}

/**
 * 格式化错误工具响应
 *
 * @param message 错误说明文本
 * @return 标记为错误的工具返回对象
 */
function errorResult(message) {
  return {
    isError: true,
    content: [{ type: "text", text: `错误: ${message}` }],
  };
}

/**
 * 从工具入参或 MCP 请求元信息中提取 Antigravity 会话标识
 *
 * @param input 工具入参对象
 * @param request 原始 MCP 请求对象
 * @return 提取到的会话标识或 null
 */
function extractConversationId(input, request) {
  const meta = request?.params?._meta && typeof request.params._meta === "object"
    ? request.params._meta
    : {};
  const nestedConv =
    meta["com.google.antigravity/conversation"] &&
    typeof meta["com.google.antigravity/conversation"] === "object"
      ? meta["com.google.antigravity/conversation"]
      : {};
  const candidates = [
    input?.conversationId,
    meta.conversationId,
    meta["com.google.antigravity/conversationId"],
    nestedConv.conversationId,
    meta.cascadeId,
  ];
  for (const item of candidates) {
    if (typeof item === "string" && item.trim()) {
      return item.trim();
    }
  }
  return null;
}

/**
 * 按动作类型分发统一的 codex_run 调度请求
 *
 * @param input 统一调度参数对象
 * @param manager 任务管理器实例
 * @param request 原始 MCP 请求对象
 * @return 工具执行结果 Promise
 */
async function handleCodexRunAction(input, manager, request) {
  const action = String(input.action || "").trim();
  const conversationId = extractConversationId(input, request);

  switch (action) {
    case "preferences": {
      const catalog = loadCodexCatalog();
      const preferences = manager.getPreferences();
      const modelSummaries = catalog.models.map((m) => ({
        slug: m.slug,
        displayName: m.displayName,
        defaultReasoningLevel: m.defaultReasoningLevel,
        efforts: m.supportedReasoningLevels.map((l) => l.effort),
      }));
      const text = JSON.stringify({ preferences, models: modelSummaries }, null, 2);
      return okResult(text, { preferences, models: modelSummaries });
    }

    case "start": {
      const run = manager.startRun({ ...input, conversationId });
      const runs = manager.listRuns();
      const preferences = manager.getPreferences();
      const text = [
        `已启动 Codex 任务 ${run.runId}`,
        `标题: ${run.title}`,
        `模型: ${run.model} (${run.reasoningEffort}) | 沙盒: ${run.sandbox} | Worktree: ${run.worktree}`,
        `目录: ${run.cwd}`,
        `任务已在后台异步启动。默认请结束当前轮次以节省 Token，由用户在右侧「Codex 控制台」查看实时日志并在完成后点击「通知验收」（若本会话尚未询问是否开启全自动且未收到确认，默认走手动通知；仅当用户明确开启全自动模式或明确要求自动等待时，才调用 codex_run(action="wait", runId="${run.runId}")）。`,
      ].join("\n");
      return okResult(text, {
        runId: run.runId,
        activeRunId: run.runId,
        conversationId: run.conversationId || null,
        run,
        runs,
        preferences,
      });
    }

    case "resume": {
      const run = manager.resumeRun({ ...input, conversationId });
      const runs = manager.listRuns();
      const preferences = manager.getPreferences();
      const text = [
        `已启动 Codex 续跑任务 ${run.runId}`,
        `模型: ${run.model} (${run.reasoningEffort}) | 会话: ${run.sessionId || "last"}`,
        `任务已在后台异步启动。默认请结束当前轮次以节省 Token，由用户在右侧「Codex 控制台」查看实时日志并在完成后点击「通知验收」（若本会话尚未询问是否开启全自动且未收到确认，默认走手动通知；仅当用户明确开启全自动模式或明确要求自动等待时，才调用 codex_run(action="wait", runId="${run.runId}")）。`,
      ].join("\n");
      return okResult(text, {
        runId: run.runId,
        activeRunId: run.runId,
        conversationId: run.conversationId || null,
        run,
        runs,
        preferences,
      });
    }

    case "review": {
      const run = manager.startReview({ ...input, conversationId });
      const runs = manager.listRuns();
      const preferences = manager.getPreferences();
      const text = [
        `已启动 Codex 独立评审 ${run.runId}`,
        `模型: ${run.model} (${run.reasoningEffort}) | 范围: ${run.reviewTarget}`,
        `任务已在后台异步启动。默认请结束当前轮次以节省 Token，由用户在右侧「Codex 控制台」查看实时日志并在完成后点击「通知验收」（若本会话尚未询问是否开启全自动且未收到确认，默认走手动通知；仅当用户明确开启全自动模式或明确要求自动等待时，才调用 codex_run(action="wait", runId="${run.runId}")）。`,
      ].join("\n");
      return okResult(text, {
        runId: run.runId,
        activeRunId: run.runId,
        conversationId: run.conversationId || null,
        run,
        runs,
        preferences,
      });
    }

    case "wait": {
      if (!input.runId) {
        throw new Error("action 为 wait 时必须提供 runId");
      }
      const res = await manager.waitForRun(input.runId, input.timeoutSec);
      const lines = [
        `任务 ${res.run.runId} 状态: ${res.run.status}`,
        `模型: ${res.run.model} (${res.run.reasoningEffort}) | 会话: ${res.run.sessionId || "未捕获"}`,
        `退出码: ${res.run.exitCode ?? "运行中"} | 耗时ms: ${res.run.durationMs ?? "进行中"}`,
      ];
      if (res.lastMessage) {
        lines.push("", "--- 最终输出摘要 ---", res.lastMessage);
      } else if (res.logTail) {
        lines.push("", "--- 最新日志尾部 ---", res.logTail);
      }
      if (res.run.status === "cancelled" || res.run.status === "failed") {
        lines.push(
          "",
          "注意：该任务已中断或失败，请勿自动重新运行；请先向用户说明状态与原因，并询问是否原会话续跑、重新发起、由 Antigravity 接管或放弃。"
        );
      }
      return okResult(lines.join("\n"), res);
    }

    case "cancel": {
      if (!input.runId) {
        throw new Error("action 为 cancel 时必须提供 runId");
      }
      const run = manager.cancelRun(input.runId);
      return okResult(`已发送取消信号给任务 ${run.runId}`, {
        run,
        runs: manager.listRuns(),
      });
    }

    default:
      throw new Error(`不支持的 action ${action}`);
  }
}

/**
 * 处理单个 MCP 工具调用请求
 *
 * @param name 工具名称
 * @param args 工具入参对象
 * @param manager 任务管理器实例
 * @param request 原始 MCP 请求对象
 * @return 工具执行结果 Promise
 */
async function handleToolCall(name, args, manager, request) {
  const input = args && typeof args === "object" ? args : {};

  switch (name) {
    case "codex_open_console": {
      const catalog = loadCodexCatalog();
      const preferences = manager.getPreferences();
      const runs = manager.listRuns();
      let conversationId = extractConversationId(input, request);
      if (!conversationId && input.runId) {
        const matched = runs.find((r) => r.runId === input.runId);
        conversationId = matched?.conversationId || null;
      }
      const activeRunId = input.runId
        ? input.runId
        : conversationId
        ? runs.find((r) => r.conversationId === conversationId)?.runId || null
        : runs[0]?.runId || null;
      const summary = [
        `Codex 控制台已就绪`,
        `当前主模型: ${preferences.model} (推理深度: ${preferences.reasoningEffort})`,
        `评审模型: ${preferences.reviewModel} | 沙盒: ${preferences.sandbox} | Worktree: ${preferences.worktree} | 自动审核: ${preferences.autoApprove}`,
        `历史/运行中任务数: ${runs.length}`,
      ].join("\n");
      return okResult(summary, {
        catalog,
        preferences,
        runs,
        activeRunId,
        conversationId,
        versionInfo: getVersionInfo(PLUGIN_ROOT),
      });
    }

    case "codex_run":
      return await handleCodexRunAction(input, manager, request);

    case "codex_app_cancel_run": {
      const run = manager.cancelRun(input.runId);
      return okResult(`已发送取消信号给任务 ${run.runId}`, {
        run,
        runs: manager.listRuns(),
      });
    }

    case "codex_app_get_state": {
      const catalog = loadCodexCatalog();
      const preferences = manager.getPreferences();
      const runs = manager.listRuns();
      const conversationId = extractConversationId(input, request);
      const activeRunId = input.activeRunId
        ? input.activeRunId
        : conversationId
        ? runs.find((r) => r.conversationId === conversationId)?.runId || null
        : runs[0]?.runId || null;
      return okResult("ok", {
        catalog,
        preferences,
        runs,
        activeRunId,
        conversationId,
        versionInfo: getVersionInfo(PLUGIN_ROOT),
      });
    }

    case "codex_app_save_preferences": {
      const preferences = manager.savePreferences(input);
      return okResult("preferences saved", { preferences });
    }

    case "codex_app_poll_log": {
      const payload = manager.readLogChunk(input.runId, input.offset, input.maxBytes);
      return okResult("ok", payload);
    }

    case "codex_app_delete_run": {
      const res = manager.deleteRun(input.runId);
      return okResult("deleted", { ...res, runs: manager.listRuns() });
    }

    case "codex_app_clear_ended_runs": {
      const conversationId = extractConversationId(input, request);
      const res = manager.clearEndedRuns(conversationId);
      return okResult("cleared", res);
    }

    case "codex_app_get_version_info": {
      const versionInfo = getVersionInfo(PLUGIN_ROOT);
      return okResult("ok", { versionInfo });
    }

    case "codex_app_check_update": {
      const updateInfo = await checkForUpdates(PLUGIN_ROOT);
      return okResult(updateInfo.message || "checked", { updateInfo });
    }

    case "codex_app_apply_update": {
      const updateResult = await applyUpdate(PLUGIN_ROOT);
      return okResult(updateResult.message || "updated", { updateResult });
    }

    default:
      throw new Error(`未知工具 ${name}`);
  }
}

/**
 * 读取构建后的独立前端 HTML 文档
 *
 * @return 控制台单页 HTML 字符串
 * @throws Error 当界面尚未构建或读取失败时抛出
 */
function readConsoleHtml() {
  if (!fs.existsSync(DIST_HTML_PATH)) {
    throw new Error(`未找到界面构建产物 ${DIST_HTML_PATH} 请先执行 npm run build`);
  }
  return fs.readFileSync(DIST_HTML_PATH, "utf8");
}

/**
 * 启动 Stdio MCP 服务并注册全部请求处理器
 */
async function main() {
  const dataDir = parseDataDirArg(process.argv.slice(2));
  const manager = new CodexRunManager(dataDir);
  const tools = buildToolDefinitions();

  const server = new Server(
    { name: "codex-executor-console", version: PLUGIN_VERSION },
    { capabilities: { tools: {}, resources: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    try {
      return await handleToolCall(
        request.params.name,
        request.params.arguments,
        manager,
        request
      );
    } catch (err) {
      return errorResult(err?.message || String(err));
    }
  });

  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [
      {
        uri: APP_URI,
        name: "Codex 控制台",
        description: "右侧 Codex 模型选择器与实时执行日志控制台",
        mimeType: APP_MIME_TYPE,
        _meta: { ui: { prefersBorder: false } },
      },
    ],
  }));

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    if (request.params.uri !== APP_URI) {
      throw new Error(`未知资源 URI ${request.params.uri}`);
    }
    return {
      contents: [
        {
          uri: APP_URI,
          mimeType: APP_MIME_TYPE,
          text: readConsoleHtml(),
          _meta: { ui: { prefersBorder: false } },
        },
      ],
    };
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("[codex-executor-mcp] fatal:", err);
  process.exit(1);
});

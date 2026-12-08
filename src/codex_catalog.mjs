/**
 * Codex 本地配置与模型目录读取模块
 * 仅解析必要模型字段并严格忽略认证凭据
 *
 * @author ajie
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DEFAULT_MODEL = "gpt-6.2-astra";
const DEFAULT_REASONING_EFFORT = "xhigh";
const DEFAULT_REVIEW_MODEL = "gpt-5.6-terra";

const FALLBACK_MODELS = [
  {
    slug: "gpt-6.2-astra",
    displayName: "gpt-6.2-astra",
    description: "默认主力推理模型",
    defaultReasoningLevel: "xhigh",
    supportedReasoningLevels: [
      { effort: "low", description: "轻量快速响应" },
      { effort: "medium", description: "均衡速度与推理深度" },
      { effort: "high", description: "深度推理适合复杂任务" },
      { effort: "xhigh", description: "极高推理深度默认推荐" },
      { effort: "max", description: "最大推理深度" },
    ],
  },
  {
    slug: "gpt-5.6-terra",
    displayName: "gpt-5.6-terra",
    description: "轻量评审与常规任务模型",
    defaultReasoningLevel: "high",
    supportedReasoningLevels: [
      { effort: "low", description: "轻量快速响应" },
      { effort: "medium", description: "均衡速度与推理深度" },
      { effort: "high", description: "深度推理适合复杂任务" },
      { effort: "xhigh", description: "极高推理深度" },
      { effort: "max", description: "最大推理深度" },
      { effort: "ultra", description: "极限推理并支持自动拆解" },
    ],
  },
];

/**
 * 解析顶层 TOML 字符串键值
 * 仅提取允许的配置字段避免接触敏感凭据
 *
 * @param tomlText 配置文件原文
 * @return 包含白名单字段的键值对对象
 */
function parseWhitelistedTopLevelConfig(tomlText) {
  const allowedKeys = new Set([
    "model",
    "review_model",
    "model_reasoning_effort",
    "model_catalog_json",
  ]);
  const result = {};
  const lines = String(tomlText || "").split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    if (trimmed.startsWith("[")) {
      break;
    }
    const match = trimmed.match(/^([a-zA-Z0-9_]+)\s*=\s*"([^"]*)"(?:\s*#.*)?$/);
    if (!match) {
      continue;
    }
    const key = match[1];
    const value = match[2];
    if (allowedKeys.has(key)) {
      result[key] = value;
    }
  }
  return result;
}

/**
 * 展开以波浪号开头的路径
 *
 * @param targetPath 原始文件路径
 * @return 展开后的绝对路径或原始路径
 */
function expandHomePath(targetPath) {
  if (!targetPath) {
    return "";
  }
  if (targetPath.startsWith("~/")) {
    return path.join(os.homedir(), targetPath.slice(2));
  }
  return targetPath;
}

/**
 * 规范化单个模型条目
 *
 * @param item 目录中的原始模型对象
 * @return 规范化后的模型元数据
 */
function normalizeModelEntry(item) {
  const slug = String(item?.slug || "").trim();
  const displayName = String(item?.display_name || slug).trim();
  const description = String(item?.description || "").trim();
  const defaultReasoningLevel = String(item?.default_reasoning_level || "high").trim();
  const rawLevels = Array.isArray(item?.supported_reasoning_levels)
    ? item.supported_reasoning_levels
    : [];
  const supportedReasoningLevels = rawLevels
    .map((lvl) => ({
      effort: String(lvl?.effort || "").trim(),
      description: String(lvl?.description || "").trim(),
    }))
    .filter((lvl) => lvl.effort.length > 0);

  return {
    slug,
    displayName,
    description,
    defaultReasoningLevel,
    supportedReasoningLevels:
      supportedReasoningLevels.length > 0
        ? supportedReasoningLevels
        : FALLBACK_MODELS[0].supportedReasoningLevels,
  };
}

/**
 * 加载本机 Codex 默认配置与可用模型目录
 *
 * @return 包含默认配置与模型列表的对象
 */
export function loadCodexCatalog() {
  const codexHome = expandHomePath(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"));
  const configPath = path.join(codexHome, "config.toml");
  const defaultCatalogPath = path.join(codexHome, "cc-switch-model-catalog.json");

  let topConfig = {};
  try {
    if (fs.existsSync(configPath)) {
      const rawToml = fs.readFileSync(configPath, "utf8");
      topConfig = parseWhitelistedTopLevelConfig(rawToml);
    }
  } catch {
    topConfig = {};
  }

  const catalogPath = expandHomePath(topConfig.model_catalog_json || defaultCatalogPath);
  let models = [];
  try {
    if (catalogPath && fs.existsSync(catalogPath)) {
      const parsed = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
      const rawModels = Array.isArray(parsed?.models) ? parsed.models : [];
      models = rawModels.map(normalizeModelEntry).filter((m) => m.slug.length > 0);
    }
  } catch {
    models = [];
  }

  if (models.length === 0) {
    models = FALLBACK_MODELS.map((m) => ({
      ...m,
      supportedReasoningLevels: m.supportedReasoningLevels.map((l) => ({ ...l })),
    }));
  }

  return {
    defaults: {
      model: topConfig.model || DEFAULT_MODEL,
      reasoningEffort: topConfig.model_reasoning_effort || DEFAULT_REASONING_EFFORT,
      reviewModel: topConfig.review_model || DEFAULT_REVIEW_MODEL,
      sandbox: "workspace-write",
      worktree: false,
    },
    models,
    source: {
      codexHome,
      configLoaded: Object.keys(topConfig).length > 0,
      catalogPath: catalogPath || defaultCatalogPath,
    },
  };
}

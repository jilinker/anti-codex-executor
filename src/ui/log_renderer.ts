/**
 * Codex 实时日志与 Markdown 安全渲染模块
 * 纯原生 DOM 构建 零外链依赖 适用于严格 CSP 环境
 *
 * @author ajie
 */

import { Lexer, type Token, type Tokens } from "marked";

export type CodexLogBlock =
  | {
      kind: "env";
      version: string;
      consoleMeta: string;
      fields: Array<{ key: string; value: string }>;
    }
  | {
      kind: "prompt";
      lines: string[];
    }
  | {
      kind: "hooks";
      items: Array<{ name: string; completed: boolean }>;
    }
  | {
      kind: "thinking";
      lines: string[];
    }
  | {
      kind: "exec";
      lines: string[];
    }
  | {
      kind: "codex";
      lines: string[];
    }
  | {
      kind: "footer";
      line: string;
    }
  | {
      kind: "plain";
      lines: string[];
    };

export interface StructuredLogOptions {
  /** 当前任务是否仍在产生输出 */
  isRunning: boolean;
  /** 用于区分不同任务中位置相同的区块 */
  runId: string;
  /** 保存用户手动指定的展开状态 无记录时使用区块的默认值 */
  expansion: Map<string, boolean>;
}

/**
 * 构建带复制按钮的 Markdown 代码块元素
 *
 * @param lang 语言标识
 * @param codeText 不含围栏的原始代码文本
 * @return 代码块容器元素
 */
function createCodeBlockElement(lang: string, codeText: string): HTMLDivElement {
  const wrap = document.createElement("div");
  wrap.className = "md-code-block";

  const head = document.createElement("div");
  head.className = "md-code-head";

  const langSpan = document.createElement("span");
  langSpan.className = "md-code-lang";
  langSpan.textContent = lang || "text";

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "md-code-copy";
  copyBtn.textContent = "复制";
  copyBtn.addEventListener("click", () => {
    if (navigator.clipboard && codeText) {
      void navigator.clipboard.writeText(codeText);
      copyBtn.textContent = "✓ 已复制";
      window.setTimeout(() => {
        copyBtn.textContent = "复制";
      }, 1200);
    }
  });

  head.appendChild(langSpan);
  head.appendChild(copyBtn);

  const pre = document.createElement("pre");
  pre.className = "md-code-pre";
  pre.textContent = codeText;

  wrap.appendChild(head);
  wrap.appendChild(pre);
  return wrap;
}

/**
 * 在可横向滚动的容器内按单元格渲染 Markdown 表格
 *
 * @param token 含表头与对齐方式的表格标记
 * @return 表格容器
 */
function createMarkdownTable(token: Tokens.Table): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "md-table-wrap";
  const table = document.createElement("table");
  for (const [section, rows] of [["thead", [token.header]], ["tbody", token.rows]] as const) {
    const group = document.createElement(section);
    for (const cells of rows) {
      const row = group.insertRow();
      for (const cell of cells) {
        const el = document.createElement(cell.header ? "th" : "td");
        if (cell.header) el.setAttribute("scope", "col");
        if (cell.align) el.style.textAlign = cell.align;
        appendMarkdownTokens(el, cell.tokens);
        row.append(el);
      }
    }
    table.append(group);
  }
  wrap.append(table);
  return wrap;
}

/**
 * 按标记创建固定类型的节点 将原生 HTML 及外部资源保留为文本
 *
 * @param parent 承载解析结果的节点
 * @param tokens 按文档顺序排列的块级或行内标记
 */
function appendMarkdownTokens(parent: HTMLElement, tokens: Token[]): void {
  for (const t of tokens) {
    let el: HTMLElement;
    switch (t.type) {
      case "space": case "def": continue;
      case "code": parent.append(createCodeBlockElement(t.lang || "", t.text)); continue;
      case "table": parent.append(createMarkdownTable(t as Tokens.Table)); continue;
      case "text":
        if (t.tokens) appendMarkdownTokens(parent, t.tokens);
        else parent.append(t.text);
        continue;
      case "escape": case "html": parent.append(t.text); continue;
      case "br": case "hr":
        el = document.createElement(t.type);
        el.className = `md-${t.type}`;
        break;
      case "heading":
        el = document.createElement(`h${t.depth}`);
        el.className = `md-h md-h${t.depth}`;
        break;
      case "codespan":
        el = document.createElement("code");
        el.className = "md-code-inline";
        el.textContent = t.text;
        break;
      case "link": case "image":
        el = document.createElement("span");
        el.className = "md-link-pill";
        el.title = t.href;
        break;
      case "list": {
        const list = t.ordered ? document.createElement("ol") : document.createElement("ul");
        if (list instanceof HTMLOListElement && typeof t.start === "number") list.start = t.start;
        list.className = t.ordered ? "md-ol" : "md-ul";
        appendMarkdownTokens(list, t.items);
        parent.append(list);
        continue;
      }
      case "checkbox": {
        const box = document.createElement("input");
        box.type = "checkbox";
        box.disabled = true;
        box.checked = t.checked;
        parent.append(box, " ");
        continue;
      }
      case "list_item": el = document.createElement("li"); el.className = "md-li"; break;
      case "paragraph": el = document.createElement("p"); el.className = "md-p"; break;
      case "blockquote": el = document.createElement("blockquote"); el.className = "md-quote"; break;
      case "strong": case "em": case "del":
        el = document.createElement(t.type);
        el.className = `md-${t.type}`;
        break;
      default: parent.append(t.raw); continue;
    }
    if ("tokens" in t && t.tokens) appendMarkdownTokens(el, t.tokens);
    parent.append(el);
  }
}

/**
 * 将 Markdown 渲染为安全节点 保留诊断文本的缩进与换行
 *
 * @param markdown 待显示的原始文本
 * @param preservePlain 是否对没有排版标记的普通日志保留终端格式
 * @return 可直接挂载的内容节点
 */
export function renderMarkdown(markdown: string, preservePlain = false): HTMLElement {
  const tokens = Lexer.lex(markdown, { gfm: true, breaks: true });
  if (preservePlain && tokens.every(t => t.type === "space" ||
      (t.type === "paragraph" && t.tokens.every((child: Token) => child.type === "text" || child.type === "br")))) {
    const pre = document.createElement("pre");
    pre.className = "log-mono-pre";
    pre.textContent = markdown;
    return pre;
  }
  const root = document.createElement("div");
  root.className = "md-doc";
  appendMarkdownTokens(root, tokens);
  return root;
}

const sectionKinds = new Map<string, "prompt" | "thinking" | "exec" | "codex">([
  ["user", "prompt"], ["thinking", "thinking"], ["exec", "exec"], ["codex", "codex"],
]);

/**
 * 解析实时日志中的命令和正文区块并保留代码围栏中的同名标记
 *
 * @param rawLog 原始实时日志文本
 * @return 结构化日志区块数组
 */
export function parseCodexLog(rawLog: string): CodexLogBlock[] {
  const lines = String(rawLog || "").replace(/\r\n/g, "\n").split("\n");
  const blocks: CodexLogBlock[] = [];

  let i = 0;
  let pendingConsoleMeta = "";
  let envCreated = false;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    if (trimmed.startsWith("[Codex Console] status=")) {
      blocks.push({ kind: "footer", line: trimmed });
      i += 1;
      continue;
    }

    if (trimmed.startsWith("[Codex Console]")) {
      if (!envCreated && !pendingConsoleMeta) {
        pendingConsoleMeta = trimmed;
      } else {
        blocks.push({ kind: "plain", lines: [trimmed] });
      }
      i += 1;
      continue;
    }

    if (/^OpenAI Codex v/i.test(trimmed)) {
      const version = trimmed;
      const fields: Array<{ key: string; value: string }> = [];
      i += 1;
      if (i < lines.length && /^-+$/.test(lines[i].trim())) {
        i += 1;
      }
      while (i < lines.length && !/^-+$/.test(lines[i].trim())) {
        const kvMatch = lines[i].match(/^\s*([^:]+):\s*(.+)$/);
        if (!kvMatch || isSectionBoundary(lines[i])) break;
        fields.push({ key: kvMatch[1].trim(), value: kvMatch[2].trim() });
        i += 1;
      }
      if (i < lines.length && /^-+$/.test(lines[i].trim())) {
        i += 1;
      }
      blocks.push({
        kind: "env",
        version,
        consoleMeta: pendingConsoleMeta,
        fields,
      });
      pendingConsoleMeta = "";
      envCreated = true;
      continue;
    }

    if (trimmed.startsWith("hook:")) {
      const items: Array<{ name: string; completed: boolean }> = [];
      while (i < lines.length && lines[i].trim().startsWith("hook:")) {
        const rawHook = lines[i].trim().slice("hook:".length).trim();
        const completedMatch = rawHook.match(/^(.+?)\s+Completed$/i);
        const name = completedMatch ? completedMatch[1].trim() : rawHook;
        const existing = items.find((item) => item.name === name);
        if (existing) {
          if (completedMatch) {
            existing.completed = true;
          }
        } else {
          items.push({ name, completed: Boolean(completedMatch) });
        }
        i += 1;
      }
      blocks.push({ kind: "hooks", items });
      continue;
    }

    if (trimmed === "tokens used") {
      const end = /^[\d,]+$/.test(lines[i + 1]?.trim() || "") ? i + 2 : i + 1;
      blocks.push({ kind: "plain", lines: lines.slice(i, end) });
      i = end;
      continue;
    }

    const section = sectionKinds.get(trimmed);
    const shellPrompt = trimmed.startsWith("$ ");
    const kind = section ?? (shellPrompt ? "exec" : "plain");
    if (section) i++;
    const start = i;
    let fence = "";
    for (; i < lines.length; i++) {
      const current = lines[i];
      if (current.startsWith("[Codex Console] status=") || (!fence && isSectionBoundary(current))) break;
      if (!fence && i > start && (kind === "plain" || shellPrompt) && current.startsWith("$ ")) break;
      if (kind !== "exec") {
        const mark = current.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
        if (mark && !fence) fence = mark[1];
        else if (mark && mark[1].startsWith(fence) && !mark[2].trim()) fence = "";
      }
    }
    blocks.push({ kind, lines: trimEdgeBlankLines(lines.slice(start, i)) });
  }

  if (pendingConsoleMeta) {
    blocks.unshift({
      kind: "env",
      version: "Codex 执行环境",
      consoleMeta: pendingConsoleMeta,
      fields: [],
    });
  }

  return blocks;
}

/**
 * 判断日志行是否为结构化区块起始边界
 *
 * @param line 单行日志文本
 * @return 是否属于新的区块标识
 */
function isSectionBoundary(line: string): boolean {
  const t = line.trim();
  return (
    sectionKinds.has(t) ||
    t === "tokens used" ||
    t.startsWith("hook:") ||
    t.startsWith("[Codex Console]") ||
    /^OpenAI Codex v/i.test(t)
  );
}

/**
 * 去除数组首尾空白行
 *
 * @param lines 字符串行数组
 * @return 裁剪后的行数组
 */
function trimEdgeBlankLines(lines: string[]): string[] {
  let start = 0;
  let end = lines.length - 1;
  while (start <= end && !lines[start].trim()) {
    start += 1;
  }
  while (end >= start && !lines[end].trim()) {
    end -= 1;
  }
  return start > end ? [] : lines.slice(start, end + 1);
}

/**
 * 构建可从顶部切换或从底部收起的日志卡片 仅在展开时创建正文
 *
 * @param key 同一任务中可重复定位该区块的标识
 * @param options 当前任务与用户的展开记录
 * @param title 折叠后仍可阅读的摘要
 * @param defaultOpen 用户未操作时是否展开
 * @param renderBody 创建卡片正文的函数
 * @return 带开关与按需加载正文的卡片
 */
function createLogCard(key: string, options: StructuredLogOptions, title: string,
  defaultOpen: boolean, renderBody: () => HTMLElement): HTMLElement {
  const card = document.createElement("div");
  card.className = `log-card log-${key.split(":")[0]}-card`;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "log-card-toggle";
  const id = `${options.runId}:${key}`;
  button.dataset.logKey = id;
  const label = document.createElement("span");
  label.className = "log-card-title";
  label.textContent = title;
  label.title = title;
  const action = document.createElement("span");
  action.className = "log-card-action";
  button.append(label, action);
  card.append(button);

  /**
   * 同步卡片正文和底部收起入口并更新顶部开关状态
   *
   * @param open 是否显示完整内容
   */
  function setOpen(open: boolean): void {
    button.setAttribute("aria-expanded", String(open));
    action.textContent = open ? "收起" : "展开";
    if (!open) {
      while (button.nextElementSibling) button.nextElementSibling.remove();
      return;
    }
    const collapse = document.createElement("button");
    collapse.type = "button";
    collapse.className = "btn btn-xs log-card-collapse";
    collapse.dataset.logKey = `${id}:collapse`;
    collapse.textContent = "收起本段";
    collapse.addEventListener("click", () => {
      button.click();
      button.focus();
    });
    card.append(renderBody(), collapse);
  }
  setOpen(options.expansion.get(id) ?? defaultOpen);
  button.addEventListener("click", () => {
    const open = button.getAttribute("aria-expanded") !== "true";
    options.expansion.set(id, open);
    setOpen(open);
  });
  return card;
}

/**
 * 为命令输出保留终端原文与逐行状态颜色
 *
 * @param lines 命令及其连续输出行
 * @return 可放入折叠卡片的终端内容
 */
function createCommandOutput(lines: string[]): HTMLElement {
  const body = document.createElement("div");
  body.className = "log-exec-body";
  for (const line of lines) {
    const row = document.createElement("div");
    row.className = "log-line";
    if (line.startsWith("$ ")) row.classList.add("log-line-cmd");
    else if (line.startsWith("+ ") || line.includes("[PASS]") || line.includes("✓")) row.classList.add("log-line-pass");
    else if (/^\[(ERROR|FAIL)\]/.test(line) || line.includes("Error:")) row.classList.add("log-line-err");
    row.textContent = line;
    body.append(row);
  }
  return body;
}

/**
 * 默认只展开最后一个可折叠的日志区块并保留用户手动选择的状态
 *
 * @param rawLog 截至当前分片的完整日志
 * @param options 当前任务与卡片的可见状态
 * @return 可直接挂载的文档片段
 */
export function renderStructuredLog(rawLog: string, options: StructuredLogOptions): DocumentFragment {
  const frag = document.createDocumentFragment();
  const wrap = document.createElement("div");
  wrap.className = "log-stream-wrap";
  const blocks = parseCodexLog(rawLog);
  const lastCardIndex = blocks.findLastIndex(block => block.kind !== "footer");

  blocks.forEach((block, index) => {
    const key = `${block.kind}:${index}`;
    const defaultOpen = index === lastCardIndex;
    if (block.kind === "footer") {
      const pill = document.createElement("div");
      pill.className = "log-footer-pill";
      if (block.line.includes("status=succeeded")) pill.classList.add("is-ok");
      else if (block.line.includes("status=failed")) pill.classList.add("is-err");
      else if (block.line.includes("status=cancelled")) pill.classList.add("is-warn");
      pill.textContent = block.line.replace(/^\[Codex Console\]\s*/, "");
      wrap.append(pill);
    } else if (block.kind === "env") {
      const title = [block.version, ...["model", "reasoning effort", "sandbox"].map(
        key => block.fields.find(f => f.key === key)?.value)].filter(Boolean).join(" · ");
      wrap.append(createLogCard(key, options, title, defaultOpen, () => {
        const grid = document.createElement("div");
        grid.className = "log-env-grid";
        for (const f of block.fields) {
          const item = document.createElement("div");
          item.className = "log-env-item";
          const k = document.createElement("span");
          k.className = "log-env-k";
          k.textContent = f.key;
          const v = document.createElement("span");
          v.className = "log-env-v";
          v.textContent = f.value;
          item.append(k, v);
          grid.append(item);
        }
        if (block.consoleMeta) {
          const meta = document.createElement("div");
          meta.className = "log-env-meta";
          meta.textContent = block.consoleMeta;
          grid.append(meta);
        }
        return grid;
      }));
    } else if (block.kind === "hooks") {
      const done = block.items.filter(item => item.completed).length;
      wrap.append(createLogCard(key, options, `钩子 · ${done}/${block.items.length} 已完成`, defaultOpen, () => {
        const row = document.createElement("div");
        row.className = "log-hooks-row";
        for (const item of block.items) {
          const chip = document.createElement("span");
          chip.className = `log-hook-chip${item.completed ? " is-done" : ""}`;
          chip.textContent = item.completed ? `${item.name} ✓` : `${item.name} ...`;
          row.append(chip);
        }
        return row;
      }));
    } else {
      const labels = { exec: "命令执行", codex: "Codex 输出", thinking: "推理过程", prompt: "输入任务", plain: "其他输出" };
      const preview = block.lines[0]?.trim() || "";
      const title = block.kind === "codex" ? labels.codex :
        `${labels[block.kind]} · ${block.lines.length} 行${preview ? ` · ${preview}` : ""}`;
      wrap.append(createLogCard(key, options, title, defaultOpen, () => {
        if (block.kind === "exec") return createCommandOutput(block.lines);
        const body = renderMarkdown(block.lines.join("\n"), block.kind === "plain");
        if (body.classList.contains("md-doc")) body.classList.add("log-prose-body");
        return body;
      }));
    }
  });

  if (options.isRunning) {
    const caret = document.createElement("span");
    caret.className = "terminal-caret";
    wrap.append(caret);
  }
  frag.append(wrap);
  return frag;
}

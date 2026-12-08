/**
 * Codex Executor 插件版本信息探测与在线更新引擎
 * 支持 Git 源仓库检查更新 快速前进拉取 依赖安装 构建与插件目录同步
 *
 * @author ajie
 */

import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * 构建包含常见 Node 工具链目录的运行时环境变量
 *
 * @return 扩展 PATH 后的环境变量对象
 */
export function buildRuntimeEnv() {
  const home = os.homedir();
  const candidates = [
    path.join(home, ".vfox", "sdks", "nodejs", "bin"),
    path.join(home, ".volta", "bin"),
    path.join(home, ".asdf", "shims"),
    path.join(home, ".local", "share", "mise", "shims"),
    path.join(home, ".nvm", "current", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];

  const nvmNodeDir = path.join(home, ".nvm", "versions", "node");
  if (fs.existsSync(nvmNodeDir)) {
    try {
      const versions = fs
        .readdirSync(nvmNodeDir)
        .filter((name) => /^v?\d+/.test(name))
        .sort()
        .reverse();
      if (versions.length > 0) {
        candidates.push(path.join(nvmNodeDir, versions[0], "bin"));
      }
    } catch {
      // 忽略版本目录读取异常
    }
  }

  const existing = candidates.filter((dir) => fs.existsSync(dir));
  const currentPath = process.env.PATH || "";
  const mergedPath = [...existing, currentPath].filter(Boolean).join(path.delimiter);
  return { ...process.env, PATH: mergedPath };
}

/**
 * 异步执行子进程命令并返回标准输出
 *
 * @param file 可执行文件名称或路径
 * @param args 命令参数数组
 * @param options 执行配置项
 * @return 包含 stdout 与 stderr 的结果 Promise
 * @throws Error 命令退出码非零或超时时抛出
 */
function execFileAsync(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        encoding: "utf8",
        maxBuffer: 4 * 1024 * 1024,
        ...options,
      },
      (err, stdout, stderr) => {
        if (err) {
          const detail = String(stderr || stdout || err.message || "").trim();
          const sanitized = detail.replace(/https:\/\/[^@\s]+@/gi, "https://***@");
          reject(new Error(sanitized || err.message));
          return;
        }
        resolve({
          stdout: String(stdout || ""),
          stderr: String(stderr || ""),
        });
      }
    );
  });
}

/**
 * 同步执行 Git 只读查询命令
 *
 * @param repoDir Git 仓库根目录
 * @param args Git 子命令与参数
 * @return 去除首尾空白的输出文本 失败时返回空字符串
 */
function gitSync(repoDir, args) {
  try {
    return execFileSync("git", args, {
      cwd: repoDir,
      env: buildRuntimeEnv(),
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    return "";
  }
}

/**
 * 安全读取插件根目录中的 plugin.json 清单元数据
 *
 * @param pluginRoot 插件根目录绝对路径
 * @return 标准化后的清单元数据对象
 */
export function readPluginManifest(pluginRoot) {
  const manifestPath = path.join(pluginRoot, "plugin.json");
  const fallback = {
    name: "codex-executor",
    displayName: "Codex Executor",
    version: "1.0.0",
    repository: "",
    homepage: "",
  };
  if (!fs.existsSync(manifestPath)) {
    return fallback;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    let repoUrl = "";
    if (typeof raw.repository === "string") {
      repoUrl = raw.repository.trim();
    } else if (raw.repository && typeof raw.repository.url === "string") {
      repoUrl = raw.repository.url.trim();
    }
    return {
      name: String(raw.name || fallback.name),
      displayName: String(raw.displayName || raw.display_name || fallback.displayName),
      version: String(raw.version || fallback.version),
      repository: repoUrl,
      homepage: String(raw.homepage || "").trim(),
    };
  } catch {
    return fallback;
  }
}

/**
 * 从 Git 远端地址或仓库链接提取 GitHub owner/repo 标识
 *
 * @param rawUrl 远端地址字符串
 * @return 标准 owner/repo 字符串 无法匹配时返回 null
 */
export function parseGithubSlug(rawUrl) {
  const text = String(rawUrl || "").trim();
  if (!text) {
    return null;
  }
  const match = text.match(/github\.com[:/]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i);
  return match ? match[1] : null;
}

/**
 * 比较两个语义化版本号的大小
 *
 * @param a 待比较版本号 A
 * @param b 待比较版本号 B
 * @return A 大于 B 返回 1 小于返回 -1 相等返回 0
 */
export function compareSemver(a, b) {
  const parse = (input) =>
    String(input || "")
      .trim()
      .replace(/^v/i, "")
      .split("-")[0]
      .split(".")
      .map((n) => Number.parseInt(n, 10) || 0);

  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

/**
 * 解析当前插件目录的安装来源与关联 Git 仓库路径
 *
 * @param pluginRoot 当前运行的插件根目录
 * @return 包含 repoDir 与 installMode 的来源描述
 */
export function resolveInstallSource(pluginRoot) {
  if (fs.existsSync(path.join(pluginRoot, ".git"))) {
    return { repoDir: pluginRoot, installMode: "git" };
  }

  const markerPath = path.join(pluginRoot, ".install-source.json");
  if (fs.existsSync(markerPath)) {
    try {
      const marker = JSON.parse(fs.readFileSync(markerPath, "utf8"));
      const candidate = typeof marker.sourceRepo === "string" ? path.resolve(marker.sourceRepo) : "";
      if (candidate && fs.existsSync(path.join(candidate, ".git"))) {
        return { repoDir: candidate, installMode: "linked-copy" };
      }
    } catch {
      // 忽略损坏的来源标记文件
    }
  }

  return { repoDir: null, installMode: "standalone" };
}

/**
 * 脱敏远端仓库 URL 中的凭据信息
 *
 * @param url 原始远端地址
 * @return 不含用户口令的安全展示地址
 */
function sanitizeRemoteUrl(url) {
  return String(url || "").replace(/https:\/\/[^@\s]+@/gi, "https://***@").trim();
}

/**
 * 读取本地插件版本 安装模式与 Git 状态元信息
 *
 * @param pluginRoot 当前运行的插件根目录
 * @return 完整的本地版本信息对象
 */
export function getVersionInfo(pluginRoot) {
  const manifest = readPluginManifest(pluginRoot);
  const { repoDir, installMode } = resolveInstallSource(pluginRoot);
  const sourceManifest = repoDir && repoDir !== pluginRoot ? readPluginManifest(repoDir) : manifest;
  const effectiveManifest = sourceManifest.version ? sourceManifest : manifest;

  let branch = "";
  let commit = "";
  let tag = "";
  let remoteUrl = "";
  let dirty = false;

  if (repoDir) {
    branch = gitSync(repoDir, ["rev-parse", "--abbrev-ref", "HEAD"]);
    commit = gitSync(repoDir, ["rev-parse", "--short", "HEAD"]);
    tag = gitSync(repoDir, ["describe", "--tags", "--exact-match", "HEAD"]);
    remoteUrl = sanitizeRemoteUrl(gitSync(repoDir, ["remote", "get-url", "origin"]));
    dirty = Boolean(gitSync(repoDir, ["status", "--porcelain"]));
  }

  const fallbackRepoUrl = effectiveManifest.repository || manifest.repository;
  const githubRepo = parseGithubSlug(remoteUrl || fallbackRepoUrl);
  const configured = Boolean((repoDir && remoteUrl) || githubRepo);

  return {
    currentVersion: manifest.version || effectiveManifest.version || "1.0.0",
    pluginRoot,
    repoDir,
    installMode,
    branch,
    commit,
    tag,
    remoteUrl,
    githubRepo,
    dirty,
    configured,
  };
}

/**
 * 计算依赖清单文件的内容摘要用于判断是否需要重装依赖
 *
 * @param dir 仓库根目录
 * @return 依赖清单拼接文本
 */
function readDependencySnapshot(dir) {
  const pkgPath = path.join(dir, "package.json");
  const lockPath = path.join(dir, "package-lock.json");
  const pkgRaw = fs.existsSync(pkgPath) ? fs.readFileSync(pkgPath, "utf8") : "";
  const lockRaw = fs.existsSync(lockPath) ? fs.readFileSync(lockPath, "utf8") : "";
  return `${pkgRaw}\n---\n${lockRaw}`;
}

/**
 * 检查远端仓库或 GitHub Releases 是否存在可用更新
 *
 * @param pluginRoot 当前运行的插件根目录
 * @return 包含检查状态 差异提交与可更新标记的结果对象
 */
export async function checkForUpdates(pluginRoot) {
  const info = getVersionInfo(pluginRoot);
  const checkedAt = new Date().toISOString();

  if (!info.configured) {
    return {
      ...info,
      checkedAt,
      status: "unconfigured",
      hasUpdate: false,
      latestVersion: info.currentVersion,
      remoteCommit: "",
      behindCount: 0,
      aheadCount: 0,
      changelogPreview: [],
      canApply: false,
      message: "尚未配置 GitHub 远端地址 请先在源仓库执行 git remote add origin <GitHub URL>",
    };
  }

  if (info.repoDir && info.remoteUrl) {
    const env = buildRuntimeEnv();
    try {
      await execFileAsync("git", ["fetch", "--tags", "--prune", "origin"], {
        cwd: info.repoDir,
        env,
        timeout: 20000,
      });

      const targetBranch = info.branch && info.branch !== "HEAD" ? info.branch : "main";
      const remoteRef = `origin/${targetBranch}`;
      let remoteCommit = "";
      try {
        const rev = await execFileAsync("git", ["rev-parse", "--short", remoteRef], {
          cwd: info.repoDir,
          env,
          timeout: 5000,
        });
        remoteCommit = rev.stdout.trim();
      } catch {
        return {
          ...info,
          checkedAt,
          status: "up-to-date",
          hasUpdate: false,
          latestVersion: info.currentVersion,
          remoteCommit: "",
          behindCount: 0,
          aheadCount: 0,
          changelogPreview: [],
          canApply: false,
          message: `远端尚未推送 ${remoteRef} 分支 当前已是本地最新版本`,
        };
      }

      const [behindRes, aheadRes, logRes, tagRes] = await Promise.all([
        execFileAsync("git", ["rev-list", "--count", `HEAD..${remoteRef}`], {
          cwd: info.repoDir,
          env,
          timeout: 5000,
        }),
        execFileAsync("git", ["rev-list", "--count", `${remoteRef}..HEAD`], {
          cwd: info.repoDir,
          env,
          timeout: 5000,
        }),
        execFileAsync("git", ["log", "--oneline", "-n", "6", `HEAD..${remoteRef}`], {
          cwd: info.repoDir,
          env,
          timeout: 5000,
        }),
        execFileAsync("git", ["tag", "-l", "v*", "--sort=-v:refname"], {
          cwd: info.repoDir,
          env,
          timeout: 5000,
        }),
      ]);

      const behindCount = Number.parseInt(behindRes.stdout.trim(), 10) || 0;
      const aheadCount = Number.parseInt(aheadRes.stdout.trim(), 10) || 0;
      const changelogPreview = logRes.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);

      let remoteManifestVersion = "";
      if (behindCount > 0) {
        try {
          const showRes = await execFileAsync("git", ["show", `${remoteRef}:plugin.json`], {
            cwd: info.repoDir,
            env,
            timeout: 5000,
          });
          const parsed = JSON.parse(showRes.stdout);
          remoteManifestVersion = String(parsed.version || "").trim();
        } catch {
          remoteManifestVersion = "";
        }
      }

      const topTagRaw = tagRes.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean);
      const latestTagVersion = topTagRaw ? topTagRaw.replace(/^v/i, "") : "";

      let latestVersion = info.currentVersion;
      if (remoteManifestVersion && compareSemver(remoteManifestVersion, latestVersion) > 0) {
        latestVersion = remoteManifestVersion;
      }
      if (latestTagVersion && compareSemver(latestTagVersion, latestVersion) > 0) {
        latestVersion = latestTagVersion;
      }

      const hasTagUpdate = Boolean(
        latestTagVersion && compareSemver(latestTagVersion, info.currentVersion) > 0
      );
      const hasUpdate = behindCount > 0 || hasTagUpdate;
      const canApply = Boolean(
        hasUpdate && !info.dirty && aheadCount === 0 && info.branch && info.branch !== "HEAD"
      );

      let status = "up-to-date";
      let message = `当前已是最新版本 v${info.currentVersion}`;

      if (!hasUpdate && aheadCount > 0) {
        status = "ahead";
        message = `本地分支领先远端 ${aheadCount} 个提交 等待推送`;
      } else if (hasUpdate && info.dirty) {
        status = "dirty";
        message = `发现新版本但源仓库存在未提交改动 请先提交或清理后再更新`;
      } else if (hasUpdate && aheadCount > 0) {
        status = "diverged";
        message = `发现远端更新且本地存在分叉提交 请手动合并后再同步`;
      } else if (hasUpdate && info.branch === "HEAD") {
        status = "detached";
        message = `源仓库处于游离 HEAD 状态 请先切换回工作分支`;
      } else if (hasUpdate) {
        status = "available";
        message = `发现可用更新 ${latestVersion !== info.currentVersion ? `v${latestVersion}` : remoteCommit} 领先本地 ${behindCount} 个提交`;
      }

      return {
        ...info,
        checkedAt,
        status,
        hasUpdate,
        latestVersion,
        remoteCommit,
        behindCount,
        aheadCount,
        changelogPreview,
        canApply,
        message,
      };
    } catch (err) {
      return {
        ...info,
        checkedAt,
        status: "error",
        hasUpdate: false,
        latestVersion: info.currentVersion,
        remoteCommit: "",
        behindCount: 0,
        aheadCount: 0,
        changelogPreview: [],
        canApply: false,
        message: `检查更新失败 ${err?.message || String(err)}`,
      };
    }
  }

  // 独立安装目录无本地 Git 历史时回退查询公开 GitHub Releases API
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    const resp = await fetch(
      `https://api.github.com/repos/${info.githubRepo}/releases/latest`,
      {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "codex-executor-plugin",
        },
        signal: controller.signal,
      }
    );
    clearTimeout(timer);

    if (!resp.ok) {
      throw new Error(`GitHub API HTTP ${resp.status}`);
    }
    const release = await resp.json();
    const latestVersion = String(release.tag_name || info.currentVersion).replace(/^v/i, "");
    const hasUpdate = compareSemver(latestVersion, info.currentVersion) > 0;
    const notes = String(release.body || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 6);

    return {
      ...info,
      checkedAt,
      status: hasUpdate ? "available" : "up-to-date",
      hasUpdate,
      latestVersion,
      remoteCommit: "",
      behindCount: 0,
      aheadCount: 0,
      changelogPreview: notes,
      canApply: false,
      message: hasUpdate
        ? `发现 GitHub 新版本 v${latestVersion} 当前为独立安装目录 请通过源仓库脚本更新`
        : `当前已是最新发布版本 v${info.currentVersion}`,
    };
  } catch (err) {
    return {
      ...info,
      checkedAt,
      status: "error",
      hasUpdate: false,
      latestVersion: info.currentVersion,
      remoteCommit: "",
      behindCount: 0,
      aheadCount: 0,
      changelogPreview: [],
      canApply: false,
      message: `查询 GitHub Release 失败 ${err?.message || String(err)}`,
    };
  }
}

/**
 * 将源仓库的运行时代码与构建产物安全同步到已安装的插件目录
 *
 * @param repoDir 源 Git 仓库目录
 * @param pluginRoot 目标 Antigravity 插件目录
 * @param syncNodeModules 是否需要一并同步依赖目录
 */
function syncLinkedPluginDir(repoDir, pluginRoot, syncNodeModules) {
  const fileEntries = [
    "plugin.json",
    "mcp_config.json",
    "package.json",
    "package-lock.json",
    "README.md",
    "CHANGELOG.md",
  ];
  for (const name of fileEntries) {
    const srcPath = path.join(repoDir, name);
    const dstPath = path.join(pluginRoot, name);
    if (fs.existsSync(srcPath)) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }

  const dirEntries = ["assets", "bin", "dist", "scripts", "skills", "src"];
  if (syncNodeModules || !fs.existsSync(path.join(pluginRoot, "node_modules"))) {
    dirEntries.push("node_modules");
  }
  for (const dirName of dirEntries) {
    const srcDir = path.join(repoDir, dirName);
    const dstDir = path.join(pluginRoot, dirName);
    if (!fs.existsSync(srcDir)) {
      continue;
    }
    fs.rmSync(dstDir, { recursive: true, force: true });
    fs.cpSync(srcDir, dstDir, { recursive: true, force: true });
  }

  const launcherPath = path.join(pluginRoot, "bin", "codex-mcp-server");
  if (fs.existsSync(launcherPath)) {
    fs.chmodSync(launcherPath, 0o755);
  }

  const installScriptPath = path.join(pluginRoot, "scripts", "install.sh");
  if (fs.existsSync(installScriptPath)) {
    fs.chmodSync(installScriptPath, 0o755);
  }

  const markerPath = path.join(pluginRoot, ".install-source.json");
  let existingMarker = {};
  if (fs.existsSync(markerPath)) {
    try {
      existingMarker = JSON.parse(fs.readFileSync(markerPath, "utf8"));
    } catch {
      existingMarker = {};
    }
  }
  const updatedManifest = readPluginManifest(pluginRoot);
  const nextMarker = {
    sourceRepo: path.resolve(repoDir),
    installMode: "linked-copy",
    installedVersion: updatedManifest.version,
    installedAt: existingMarker.installedAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(markerPath, `${JSON.stringify(nextMarker, null, 2)}\n`, "utf8");
}

/**
 * 执行远端快速前进拉取 构建前端产物并同步插件目录
 *
 * @param pluginRoot 当前运行的插件根目录
 * @return 更新执行结果与重载提示信息
 * @throws Error 当工作区脏 未配置远端或拉取构建失败时抛出
 */
export async function applyUpdate(pluginRoot) {
  const info = getVersionInfo(pluginRoot);
  if (!info.repoDir) {
    throw new Error("当前插件目录未关联本地 Git 源仓库 无法直接执行在线更新");
  }
  if (!info.remoteUrl) {
    throw new Error("源仓库尚未配置 GitHub origin 远端地址");
  }
  if (!info.branch || info.branch === "HEAD") {
    throw new Error("源仓库当前处于游离 HEAD 状态 请先切换回目标分支");
  }
  if (info.dirty) {
    throw new Error("源仓库存在未提交改动 请先提交或清理工作区后再更新");
  }

  const env = buildRuntimeEnv();
  const previousVersion = info.currentVersion;
  const beforeCommit = info.commit;
  const beforePkgSnapshot = readDependencySnapshot(info.repoDir);

  await execFileAsync("git", ["fetch", "--tags", "--prune", "origin"], {
    cwd: info.repoDir,
    env,
    timeout: 25000,
  });

  await execFileAsync("git", ["pull", "--ff-only", "origin", info.branch], {
    cwd: info.repoDir,
    env,
    timeout: 30000,
  });

  const afterCommitRes = await execFileAsync("git", ["rev-parse", "--short", "HEAD"], {
    cwd: info.repoDir,
    env,
    timeout: 5000,
  });
  const afterCommit = afterCommitRes.stdout.trim();

  let changedFiles = [];
  if (beforeCommit && afterCommit && beforeCommit !== afterCommit) {
    const diffRes = await execFileAsync(
      "git",
      ["diff", "--name-only", `${beforeCommit}..${afterCommit}`],
      {
        cwd: info.repoDir,
        env,
        timeout: 5000,
      }
    );
    changedFiles = diffRes.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  }

  const afterPkgSnapshot = readDependencySnapshot(info.repoDir);
  const depsChanged = beforePkgSnapshot !== afterPkgSnapshot;
  const nodeModulesMissing = !fs.existsSync(path.join(info.repoDir, "node_modules"));

  if (depsChanged || nodeModulesMissing) {
    await execFileAsync("npm", ["install"], {
      cwd: info.repoDir,
      env,
      timeout: 120000,
    });
  }

  await execFileAsync("npm", ["run", "build"], {
    cwd: info.repoDir,
    env,
    timeout: 60000,
  });

  if (
    info.installMode === "linked-copy" &&
    path.resolve(info.repoDir) !== path.resolve(pluginRoot)
  ) {
    syncLinkedPluginDir(info.repoDir, pluginRoot, depsChanged);
  }

  const freshInfo = getVersionInfo(pluginRoot);
  const needsServerReload = changedFiles.some((file) =>
    /^(src\/.*\.mjs|bin\/|mcp_config\.json|plugin\.json|skills\/)/.test(file)
  );

  const versionText =
    previousVersion !== freshInfo.currentVersion
      ? `v${previousVersion} -> v${freshInfo.currentVersion}`
      : `v${freshInfo.currentVersion} (${afterCommit})`;

  return {
    ...freshInfo,
    updated: true,
    previousVersion,
    newVersion: freshInfo.currentVersion,
    previousCommit: beforeCommit,
    newCommit: afterCommit,
    changedFiles,
    needsServerReload,
    message: needsServerReload
      ? `已更新至 ${versionText} 检测到后端或配置改动 请在 Antigravity 刷新 MCP 服务或重载窗口后生效`
      : `已更新至 ${versionText} 重新打开控制台面板即可使用新版界面`,
  };
}

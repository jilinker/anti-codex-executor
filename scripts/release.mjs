/**
 * Codex Executor 插件版本升级与发布辅助脚本
 * 同步更新 plugin.json package.json package-lock.json 与 CHANGELOG.md
 *
 * @author ajie
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

/**
 * 解析并计算目标语义化版本号
 *
 * @param current 当前版本号字符串
 * @param target 升级类型或目标版本号
 * @return 计算后的标准语义化版本号
 * @throws Error 当版本格式非法时抛出
 */
function computeNextVersion(current, target) {
  const match = String(current || "").trim().match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!match) {
    throw new Error(`当前版本号格式非法: ${current}`);
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);

  if (target === "patch") {
    return `${major}.${minor}.${patch + 1}`;
  }
  if (target === "minor") {
    return `${major}.${minor + 1}.0`;
  }
  if (target === "major") {
    return `${major + 1}.0.0`;
  }
  const cleaned = String(target || "").trim().replace(/^v/, "");
  if (!/^\d+\.\d+\.\d+$/.test(cleaned)) {
    throw new Error(`不支持的版本参数 ${target} 请使用 patch minor major 或 x.y.z`);
  }
  return cleaned;
}

/**
 * 读取并解析 JSON 文件内容
 *
 * @param filePath JSON 文件绝对路径
 * @return 解析后的对象
 */
function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

/**
 * 将对象按两空格缩进写回 JSON 文件
 *
 * @param filePath 目标文件路径
 * @param data 待序列化对象
 */
function writeJson(filePath, data) {
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

/**
 * 在 CHANGELOG.md 顶部插入新版本记录区块
 *
 * @param changelogPath 更新日志文件路径
 * @param version 新版本号
 */
function ensureChangelogEntry(changelogPath, version) {
  const today = new Date().toISOString().slice(0, 10);
  const heading = `## [${version}] - ${today}`;
  const defaultHeader = "# Changelog\n\nAll notable changes to this project will be documented in this file.\n\n";
  const raw = fs.existsSync(changelogPath) ? fs.readFileSync(changelogPath, "utf8") : defaultHeader;
  if (raw.includes(`## [${version}]`)) {
    return;
  }
  const newSection = `${heading}\n\n### Changed\n- 待补充版本变更说明\n\n`;
  const firstReleaseIdx = raw.search(/^## \[/m);
  const updated =
    firstReleaseIdx >= 0
      ? `${raw.slice(0, firstReleaseIdx)}${newSection}${raw.slice(firstReleaseIdx)}`
      : `${raw.trimEnd()}\n\n${newSection}`;
  fs.writeFileSync(changelogPath, updated, "utf8");
}

/**
 * 执行版本升级并在指定参数时自动创建发布提交与标签
 */
function main() {
  const args = process.argv.slice(2);
  const withTag = args.includes("--tag");
  const positional = args.filter((item) => item !== "--tag");
  const target = positional[0];

  if (!target) {
    console.error("用法: node scripts/release.mjs <patch|minor|major|x.y.z> [--tag]");
    process.exit(1);
  }

  const pluginJsonPath = path.join(REPO_ROOT, "plugin.json");
  const pkgJsonPath = path.join(REPO_ROOT, "package.json");
  const lockJsonPath = path.join(REPO_ROOT, "package-lock.json");
  const changelogPath = path.join(REPO_ROOT, "CHANGELOG.md");

  const pluginJson = readJson(pluginJsonPath);
  const nextVersion = computeNextVersion(pluginJson.version, target);

  pluginJson.version = nextVersion;
  writeJson(pluginJsonPath, pluginJson);

  const pkgJson = readJson(pkgJsonPath);
  pkgJson.version = nextVersion;
  writeJson(pkgJsonPath, pkgJson);

  if (fs.existsSync(lockJsonPath)) {
    const lockJson = readJson(lockJsonPath);
    lockJson.version = nextVersion;
    if (lockJson.packages && lockJson.packages[""]) {
      lockJson.packages[""].version = nextVersion;
    }
    writeJson(lockJsonPath, lockJson);
  }

  ensureChangelogEntry(changelogPath, nextVersion);
  console.log(`Updated plugin.json package.json package-lock.json CHANGELOG.md -> ${nextVersion}`);

  if (withTag) {
    execFileSync(
      "git",
      ["add", "plugin.json", "package.json", "package-lock.json", "CHANGELOG.md"],
      { cwd: REPO_ROOT, stdio: "inherit" }
    );
    execFileSync("git", ["commit", "-m", `chore: release v${nextVersion}`], {
      cwd: REPO_ROOT,
      stdio: "inherit",
    });
    execFileSync("git", ["tag", "-a", `v${nextVersion}`, "-m", `Release v${nextVersion}`], {
      cwd: REPO_ROOT,
      stdio: "inherit",
    });
    console.log(`Created git commit and tag v${nextVersion}`);
  } else {
    console.log("如需创建发布提交与标签 请执行以下命令");
    console.log("  git add plugin.json package.json package-lock.json CHANGELOG.md");
    console.log(`  git commit -m "chore: release v${nextVersion}"`);
    console.log(`  git tag -a v${nextVersion} -m "Release v${nextVersion}"`);
  }
}

main();

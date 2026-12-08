#!/usr/bin/env bash
set -euo pipefail

# 追加常见 Node 工具链路径确保跨设备安装可执行
for candidate in \
  "${HOME}/.vfox/sdks/nodejs/bin" \
  "${HOME}/.volta/bin" \
  "${HOME}/.asdf/shims" \
  "${HOME}/.local/share/mise/shims" \
  "${HOME}/.nvm/current/bin" \
  "/opt/homebrew/bin" \
  "/usr/local/bin"
do
  if [ -d "${candidate}" ]; then
    export PATH="${candidate}:${PATH}"
  fi
done

if ! command -v node >/dev/null 2>&1 && [ -d "${HOME}/.nvm/versions/node" ]; then
  latest_nvm_bin="$(find "${HOME}/.nvm/versions/node" -mindepth 2 -maxdepth 2 -type d -name bin 2>/dev/null | sort -V | tail -n 1 || true)"
  if [ -n "${latest_nvm_bin}" ] && [ -d "${latest_nvm_bin}" ]; then
    export PATH="${latest_nvm_bin}:${PATH}"
  fi
fi

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TARGET_DIR="${CODEX_PLUGIN_TARGET:-${HOME}/.gemini/config/plugins/codex-executor}"
MODE="copy"
SKIP_INSTALL="false"

while [ $# -gt 0 ]; do
  case "$1" in
    --target)
      if [ $# -lt 2 ]; then
        echo "错误 --target 缺少目录参数" >&2
        exit 1
      fi
      TARGET_DIR="$2"
      shift 2
      ;;
    --link)
      MODE="link"
      shift
      ;;
    --no-install)
      SKIP_INSTALL="true"
      shift
      ;;
    -h|--help)
      cat <<'EOF'
用法: ./scripts/install.sh [选项]

选项:
  --target <dir>   指定 Antigravity 插件安装目录（默认 ~/.gemini/config/plugins/codex-executor）
  --link           使用符号链接而非复制同步
  --no-install     若已有 node_modules 则跳过依赖安装
  -h, --help       显示帮助信息
EOF
      exit 0
      ;;
    *)
      echo "错误 未知参数 $1" >&2
      exit 1
      ;;
  esac
done

cd "${REPO_ROOT}"

if [ "${SKIP_INSTALL}" = "true" ] && [ -d "${REPO_ROOT}/node_modules" ]; then
  echo "跳过依赖安装复用已有 node_modules"
elif [ -f "${REPO_ROOT}/package-lock.json" ] && [ ! -d "${REPO_ROOT}/node_modules" ]; then
  npm ci
else
  npm install
fi

npm run build
chmod +x "${REPO_ROOT}/bin/codex-mcp-server"

REPO_REAL="$(cd "${REPO_ROOT}" && pwd -P)"
mkdir -p "$(dirname "${TARGET_DIR}")"

if [ -d "${TARGET_DIR}" ] || [ -L "${TARGET_DIR}" ]; then
  TARGET_PARENT_REAL="$(cd "$(dirname "${TARGET_DIR}")" && pwd -P)"
  TARGET_REAL="${TARGET_PARENT_REAL}/$(basename "${TARGET_DIR}")"
  if [ -d "${TARGET_DIR}" ] && [ ! -L "${TARGET_DIR}" ]; then
    TARGET_REAL="$(cd "${TARGET_DIR}" && pwd -P)"
  fi
else
  TARGET_PARENT_REAL="$(cd "$(dirname "${TARGET_DIR}")" && pwd -P)"
  TARGET_REAL="${TARGET_PARENT_REAL}/$(basename "${TARGET_DIR}")"
fi

if [ "${REPO_REAL}" = "${TARGET_REAL}" ]; then
  echo "检测到直接克隆至插件目录 ${TARGET_REAL} 已就绪"
  exit 0
fi

if [ "${MODE}" = "link" ]; then
  if [ -L "${TARGET_DIR}" ]; then
    rm -f "${TARGET_DIR}"
  elif [ -e "${TARGET_DIR}" ]; then
    if [ -d "${TARGET_DIR}/.data" ]; then
      echo "错误 目标目录包含 .data 运行数据 请先备份或使用默认复制同步模式" >&2
      exit 1
    fi
    rm -rf "${TARGET_DIR}"
  fi
  ln -s "${REPO_REAL}" "${TARGET_DIR}"
  echo "已创建插件符号链接 ${TARGET_DIR} -> ${REPO_REAL}"
  exit 0
fi

if [ -L "${TARGET_DIR}" ]; then
  rm -f "${TARGET_DIR}"
fi
mkdir -p "${TARGET_DIR}"

# 保留插件目录内可能存在的历史运行时数据 .data 并覆盖更新代码与构建产物
for entry in plugin.json mcp_config.json package.json package-lock.json README.md CHANGELOG.md LICENSE; do
  if [ -f "${REPO_ROOT}/${entry}" ]; then
    cp -f "${REPO_ROOT}/${entry}" "${TARGET_DIR}/${entry}"
  fi
done

for dir_entry in assets bin dist scripts skills src node_modules; do
  if [ -d "${REPO_ROOT}/${dir_entry}" ]; then
    rm -rf "${TARGET_DIR:?}/${dir_entry}"
    cp -R "${REPO_ROOT}/${dir_entry}" "${TARGET_DIR}/${dir_entry}"
  fi
done

chmod +x "${TARGET_DIR}/bin/codex-mcp-server"

PLUGIN_VERSION="$(node -e 'const fs=require("fs");const p=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));process.stdout.write(String(p.version||"1.0.0"));' "${REPO_ROOT}/plugin.json")"
INSTALLED_AT="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"

node -e '
const fs = require("fs");
const [targetFile, sourceRepo, version, installedAt] = process.argv.slice(1);
const payload = {
  sourceRepo,
  installMode: "linked-copy",
  installedVersion: version,
  installedAt
};
fs.writeFileSync(targetFile, JSON.stringify(payload, null, 2) + "\n", "utf8");
' "${TARGET_DIR}/.install-source.json" "${REPO_REAL}" "${PLUGIN_VERSION}" "${INSTALLED_AT}"

echo "已将 Codex Executor v${PLUGIN_VERSION} 同步安装至 ${TARGET_DIR}"

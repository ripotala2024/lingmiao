#!/usr/bin/env bash
set -euo pipefail

# Nezha 本地打包脚本：封装前端 / 桌面 app 的构建
# 与 dev.sh 同源风格；Rust 侧统一走 stable 工具链（默认 nightly 会因 pathfinder_simd 编译失败）

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

# RUSTUP_TOOLCHAIN=stable 规避默认 nightly 下 pathfinder_simd 编译失败（与 dev.sh 一致）
export RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN:-stable}"

BUNDLE_DIR="$ROOT/src-tauri/target/release/bundle"
BUNDLE_DIR_DEBUG="$ROOT/src-tauri/target/debug/bundle"

# 列出指定 bundle 目录下的产物
list_artifacts() {
  local dir="$1"
  if [ -d "$dir" ]; then
    echo "产物目录：$dir"
    find "$dir" -type f \( -name '*.dmg' -o -name '*.app' -o -name '*.deb' -o -name '*.AppImage' -o -name '*.msi' -o -name '*.exe' \) 2>/dev/null \
      | while read -r f; do echo "  - $f"; done
    # .app 是目录，单独补一条
    find "$dir" -maxdepth 2 -type d -name '*.app' 2>/dev/null \
      | while read -r d; do echo "  - $d"; done
  else
    echo "未找到产物目录：$dir"
  fi
}

# 构建前自检：类型检查 + lint + 测试（任一失败即中止打包）
cmd_check() {
  echo "==> 类型检查 + 构建（tsc && vite build）"
  pnpm build
  echo "==> ESLint"
  pnpm lint
  echo "==> 单元测试"
  pnpm test
  echo "自检通过。"
}

cmd_web() {
  echo "==> 仅构建前端（tsc && vite build）"
  pnpm build
  echo "前端产物：$ROOT/dist"
}

cmd_app() {
  echo "==> 打包桌面 app（pnpm tauri build，release）"
  pnpm tauri build "$@"
  list_artifacts "$BUNDLE_DIR"
}

cmd_debug() {
  echo "==> 打包桌面 app（pnpm tauri build --debug，含调试符号、更快）"
  pnpm tauri build --debug "$@"
  list_artifacts "$BUNDLE_DIR_DEBUG"
}

cmd_dmg() {
  echo "==> 仅打包 macOS dmg（pnpm tauri build --bundles dmg）"
  pnpm tauri build --bundles dmg "$@"
  list_artifacts "$BUNDLE_DIR"
}

usage() {
  cat <<EOF
Nezha 本地打包脚本

用法：./build.sh <命令> [-- 透传给 tauri build 的参数]

命令：
  app       打包完整桌面 app（release，默认命令）
  debug     打包 debug 版桌面 app（编译更快、便于本地排查）
  dmg       仅打包 macOS dmg
  web       仅构建前端到 dist/（不打包桌面壳）
  check     构建前自检：类型检查 + lint + 测试

说明：
  - Rust 侧默认 RUSTUP_TOOLCHAIN=stable，可用环境变量覆盖
  - 透传示例：./build.sh app --bundles app
EOF
}

case "${1:-app}" in
  app)   shift || true; cmd_app "$@" ;;
  debug) shift || true; cmd_debug "$@" ;;
  dmg)   shift || true; cmd_dmg "$@" ;;
  web)   cmd_web ;;
  check) cmd_check ;;
  *)     usage ;;
esac

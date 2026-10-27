#!/bin/bash
# 本地打一个 mac-arm (aarch64) 包用于调试验证。
#
# 用法:
#   ./scripts/build-mac-arm.sh              # 删旧产物 → 打包 → 自检
#   ./scripts/build-mac-arm.sh --app-only   # 只出 .app，跳过 dmg（快一点）
#   ./scripts/build-mac-arm.sh --check-only # 不打包，只对现有产物跑自检
#   VERIFY_SYMBOLS="cloudcli_discover_sessions" ./scripts/build-mac-arm.sh
#                                           # 额外确认某几个命令真进了二进制
#
# 产物:
#   src-tauri/target/aarch64-apple-darwin/release/bundle/macos/灵妙.app
#   src-tauri/target/aarch64-apple-darwin/release/bundle/dmg/灵妙_<版本>_aarch64.dmg

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
cd "$PROJECT_DIR"

TARGET="aarch64-apple-darwin"
BUNDLE="src-tauri/target/$TARGET/release/bundle"
APP="$BUNDLE/macos/灵妙.app"
# 可执行文件名（lingmiao）与 .app 目录名（灵妙）**不同**，而且 MacOS/ 下还有
# config_upload 之类的副产物，所以不能靠目录名或「挑第一个文件」去猜——
# 一律从 plist 的 CFBundleExecutable 读，这样改了产品名也不会把自检弄坏。
BIN=""  # 在 plist 可读之后才能确定，见下方 resolve_bin


MODE="full"
case "${1:-}" in
  --app-only)   MODE="app-only" ;;
  --check-only) MODE="check-only" ;;
  "")           ;;
  *) echo "❌ 未知参数: $1（支持 --app-only / --check-only）" >&2; exit 2 ;;
esac

step() { printf '\n\033[1m▸ %s\033[0m\n' "$1"; }
fail() { printf '\033[31m❌ %s\033[0m\n' "$1" >&2; exit 1; }
ok()   { printf '\033[32m✓\033[0m %s\n' "$1"; }

[ "$(uname -s)" = "Darwin" ] || fail "这个脚本只在 macOS 上有意义（当前 $(uname -s)）"

# 期望的 bundle identifier。一旦变了，用户的 ~/.lingmiao 数据就被当成另一个 App 的。
#
# 从 tauri.conf.json 读而不是写死：① 那个值含旧产品名，写进脚本会触发
# `legacy-name-residue.test.ts` 的护栏——那条测试要求旧名只活在有登记理由的文件里，
# 而 tauri.conf.json 已经在册；② 真要改 identifier 时这里自动跟随，不会留下一个过期
# 的期望值把每次构建都判成失败。
#
# 所以这项检查的含义是「打出来的包与配置一致」，配置本身的正确性由那侧的护栏负责。
EXPECTED_ID="$(node -p "require('./src-tauri/tauri.conf.json').identifier" 2>/dev/null || true)"
[ -n "$EXPECTED_ID" ] || fail "读不出 src-tauri/tauri.conf.json 的 identifier"

if [ "$MODE" != "check-only" ]; then
  # 旧产物必须先删。构建中途失败或只部分成功时，留下的可能是上一轮的残留，
  # 而 .app 的 mtime 不会提醒你——于是在一个没有新改动的包上测半天。
  # 只删 bundle/，不碰 target/ 其余部分：Rust 缓存热时重打约 1 分钟，冷编译十几分钟。
  step "删除旧产物（保留编译缓存）"
  if [ -d "$BUNDLE" ]; then
    du -sh "$BUNDLE" 2>/dev/null | awk '{print "  旧 bundle 占用 " $1}'
  fi
  rm -rf "$APP" "$BUNDLE/dmg"
  ok "已清空 bundle/macos 与 bundle/dmg"

  step "打包（RUSTUP_TOOLCHAIN=stable，--bundles ${MODE/full/app,dmg}）"
  # stable 是必须的：默认 nightly 会在 pathfinder_simd 上编译失败。
  # 不出 updater 包（没配签名密钥，那一步会直接报错中止）。
  BUNDLES="app,dmg"
  [ "$MODE" = "app-only" ] && BUNDLES="app"
  RUSTUP_TOOLCHAIN=stable pnpm tauri build --target "$TARGET" --bundles "$BUNDLES"
fi

step "自检"

PLIST="$APP/Contents/Info.plist"
[ -f "$PLIST" ] || fail "找不到 ${PLIST}（打包没产出 .app？）"
EXEC_NAME="$(/usr/libexec/PlistBuddy -c "Print :CFBundleExecutable" "$PLIST")"
BIN="$APP/Contents/MacOS/$EXEC_NAME"
[ -x "$BIN" ] || fail "找不到可执行文件: $BIN"
ok "可执行文件 $EXEC_NAME"

# 1. 架构真的是 arm64——在 Intel 机或配错 target 时会静默出 x86_64。
ARCHS="$(lipo -archs "$BIN")"
[ "$ARCHS" = "arm64" ] || fail "架构不是 arm64，实际: $ARCHS"
ok "架构 arm64"

# 2. 签名。本地测试是 ad-hoc，正常；完全没签名则无法运行。
#
# 先把输出落进变量再判，**不要** `codesign ... | grep -q`：那是符号检查同一个坑
# （grep -q 提前退出 → 写端 SIGPIPE → pipefail 判失败）。判据取 `Signature=adhoc`
# 这一行而不是宽松搜 "adhoc"：后者也会命中 `flags=0x20002(adhoc,linker-signed)`，
# 两行同时存在时看似无害，但只有前者是「签名类型」的权威字段。
CODESIGN_OUT="$(codesign -dv "$APP" 2>&1 || true)"
if printf '%s' "$CODESIGN_OUT" | grep -q "^Signature=adhoc"; then
  ok "ad-hoc 签名（本地测试正常，Gatekeeper 会拦，见下方提示）"
elif printf '%s' "$CODESIGN_OUT" | grep -q "^Signature="; then
  SIGNER="$(printf '%s' "$CODESIGN_OUT" | grep -i "^Authority" | head -1 | cut -d= -f2- || true)"
  ok "签名: ${SIGNER:-非 ad-hoc}"
else
  fail "读不出签名信息——未签名的 .app 在 macOS 上无法运行"
fi

# 3. identifier 没被改动。改了的话用户的 ~/.lingmiao 数据会「凭空消失」。
ACTUAL_ID="$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "$PLIST")"
[ "$ACTUAL_ID" = "$EXPECTED_ID" ] \
  || fail "CFBundleIdentifier 变成了 ${ACTUAL_ID}（应为 ${EXPECTED_ID}）——装上去用户数据会丢"
ok "CFBundleIdentifier $ACTUAL_ID"

VERSION="$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$PLIST")"
ok "版本 $VERSION"

# 4. 新增的 Tauri 命令真进了二进制。`invoke_handler!` 漏注册**不报编译错**，
#    表现是运行时前端拿到「command not found」，而那要点进对应界面才看得到。
#
#    判据用 `nm`（符号表）而**不是** `strings`：实测 release 产物里
#    `cloudcli_list_remotes`（早已注册、线上在用）`strings | grep` 查不到，而
#    `nm | grep` 查到 2 处。命令名在 release 二进制里不一定以连续可打印字符串存在，
#    用 strings 会把一个正常的包判成「漏注册」。
if [ -n "${VERIFY_SYMBOLS:-}" ]; then
  SYMBOL_TABLE="$(mktemp)"
  trap 'rm -f "$SYMBOL_TABLE"' EXIT
  nm "$BIN" >"$SYMBOL_TABLE" 2>/dev/null || true
  [ -s "$SYMBOL_TABLE" ] || fail "nm 读不出符号表（二进制被 strip 了？）"
  for sym in $VERIFY_SYMBOLS; do
    # 落临时文件再 grep，**不要** `printf "%s" "$table" | grep -q`：符号表有 6.6MB，
    # 而 `grep -q` 命中后立刻退出，写端收到 SIGPIPE（exit 141），`set -o pipefail`
    # 于是把整条管道判成失败——结果是符号明明在却报「找不到」。实测踩过。
    #
    # ${sym} 必须带花括号：紧跟全角「（」时 bash 会把中文字节当进变量名，
    # 在 set -u 下报 `sym？: unbound variable`，而真正的检查一次都没跑。
    grep -q "$sym" "$SYMBOL_TABLE" \
      || fail "二进制里找不到符号 ${sym}（忘了在 lib.rs::invoke_handler! 注册？）"
    ok "符号在位: ${sym}"
  done
fi

step "产物"
echo "  $APP"
du -sh "$APP" | awk '{print "    " $1}'
DMG="$(ls "$BUNDLE/dmg/"*.dmg 2>/dev/null | head -1 || true)"
if [ -n "$DMG" ]; then
  echo "  $DMG"
  du -sh "$DMG" | awk '{print "    " $1}'
fi

cat <<'TIPS'

提示
  · ad-hoc 签名会被 Gatekeeper 拦。右键「打开」，或:
      xattr -dr com.apple.quarantine "<上面那个 .app 路径>"
  · 如果 /Applications/灵妙.app 正在运行，先退掉再测。两个实例会抢同一批
    ~/.lingmiao 文件（watcher 与 hook 都往那里写）。
  · 不必装进 /Applications（那是不可逆替换），直接双击 bundle/macos/ 下的
    .app 原地跑即可。
TIPS

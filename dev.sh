#!/usr/bin/env bash
set -euo pipefail

# Nezha 本地开发管理脚本：管理 `pnpm tauri dev` 的生命周期
# 运行态文件放 .dev/（已 gitignore）

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"
DEV_DIR="$ROOT/.dev"
PID_FILE="$DEV_DIR/tauri.pid"
LOG_FILE="$DEV_DIR/tauri.log"
DEV_PORT=1420

mkdir -p "$DEV_DIR"

# 读取存活的根进程 pid，不存在或已退出返回空
running_pid() {
  [ -f "$PID_FILE" ] || return 0
  local pid
  pid="$(cat "$PID_FILE" 2>/dev/null || true)"
  [ -n "$pid" ] || return 0
  if kill -0 "$pid" 2>/dev/null; then
    echo "$pid"
  fi
}

cmd_start() {
  local pid
  pid="$(running_pid)"
  if [ -n "$pid" ]; then
    echo "已在运行（pid=${pid}）。如需重启请用 ./dev.sh restart"
    return 0
  fi
  echo "启动 pnpm tauri dev（后台）..."
  # RUSTUP_TOOLCHAIN=stable 规避默认 nightly 下 pathfinder_simd 编译失败
  # macOS 无 setsid，直接后台启动并记录 pnpm 的 pid，停止时按进程树清理
  RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN:-stable}" nohup pnpm tauri dev >"$LOG_FILE" 2>&1 &
  local pid_started=$!
  echo "$pid_started" >"$PID_FILE"
  echo "已启动（pid=${pid_started}），日志：$LOG_FILE"
  echo "查看实时日志：./dev.sh logs"
}

# 递归收集一个进程的所有后代 pid（含自身），输出到 stdout
collect_descendants() {
  local parent="$1"
  echo "$parent"
  local children
  children="$(pgrep -P "$parent" 2>/dev/null || true)"
  local child
  for child in $children; do
    collect_descendants "$child"
  done
}

cmd_stop() {
  local pid
  pid="$(running_pid)"
  if [ -z "$pid" ]; then
    echo "未在运行。"
    rm -f "$PID_FILE"
    return 0
  fi
  echo "停止进程树 root pid=$pid ..."
  local pids
  pids="$(collect_descendants "$pid" | sort -u)"
  # 先 TERM 整棵树
  echo "$pids" | xargs -I{} kill -TERM {} 2>/dev/null || true
  sleep 2
  # 仍存活则 KILL
  local alive
  alive="$(echo "$pids" | xargs -I{} sh -c 'kill -0 {} 2>/dev/null && echo {}' 2>/dev/null || true)"
  if [ -n "$alive" ]; then
    echo "未能优雅退出，强制结束 ..."
    echo "$alive" | xargs -I{} kill -KILL {} 2>/dev/null || true
  fi
  # 兜底：释放端口残留
  local port_pids
  port_pids="$(lsof -ti:"$DEV_PORT" 2>/dev/null || true)"
  if [ -n "$port_pids" ]; then
    echo "$port_pids" | xargs kill -KILL 2>/dev/null || true
  fi
  rm -f "$PID_FILE"
  echo "已停止。"
}

cmd_restart() {
  cmd_stop
  sleep 1
  cmd_start
}

cmd_status() {
  local pid
  pid="$(running_pid)"
  if [ -n "$pid" ]; then
    echo "状态：运行中（pid=${pid}）"
  else
    echo "状态：未运行"
  fi
  local port_pids
  port_pids="$(lsof -ti:"$DEV_PORT" 2>/dev/null || true)"
  if [ -n "$port_pids" ]; then
    echo "端口 $DEV_PORT 占用进程：$port_pids"
  else
    echo "端口 $DEV_PORT 空闲"
  fi
}

cmd_logs() {
  if [ ! -f "$LOG_FILE" ]; then
    echo "暂无日志文件：$LOG_FILE"
    return 0
  fi
  tail -f "$LOG_FILE"
}

cmd_clean() {
  cmd_stop || true
  echo "清理构建产物与运行态文件 ..."
  rm -rf "$ROOT/dist" "$DEV_DIR"
  local port_pids
  port_pids="$(lsof -ti:"$DEV_PORT" 2>/dev/null || true)"
  if [ -n "$port_pids" ]; then
    echo "释放端口 $DEV_PORT 残留进程：$port_pids"
    echo "$port_pids" | xargs kill -9 2>/dev/null || true
  fi
  echo "清理完成。"
}

cmd_icon() {
  local src="${1:-src-tauri/icons/icon.png}"
  echo "从 $src 生成全套应用图标 ..."
  pnpm tauri icon "$src"
  echo "图标已生成至 src-tauri/icons/"
}

usage() {
  cat <<EOF
Nezha 开发管理脚本

用法：./dev.sh <命令>

命令：
  start     后台启动 pnpm tauri dev
  stop      停止开发进程（整进程组）
  restart   重启开发进程
  status    查看运行状态与端口 $DEV_PORT 占用
  logs      实时跟踪开发日志（tail -f）
  clean     停止进程并清理 dist/、.dev/、释放端口
  icon [路径]  从源 png 生成全套图标（默认 src-tauri/icons/icon.png）
EOF
}

case "${1:-}" in
  start)   cmd_start ;;
  stop)    cmd_stop ;;
  restart) cmd_restart ;;
  status)  cmd_status ;;
  logs)    cmd_logs ;;
  clean)   cmd_clean ;;
  icon)    shift; cmd_icon "${1:-}" ;;
  *)       usage ;;
esac

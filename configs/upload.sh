#!/bin/bash
# 配置加密上传瘦包装：加密 configs/ 明文并经 ossutil 上传 OSS。
# 用法：
#   ./configs/upload.sh                  # 全部三个文件
#   ./configs/upload.sh --only common    # 仅 commonConfigs
#   SERIAL_NUMBER=xxx ./configs/upload.sh # 覆盖序列号
set -e
PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$PROJECT_DIR"
cargo +stable run --manifest-path src-tauri/Cargo.toml --bin config_upload -- "$@"

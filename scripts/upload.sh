#!/bin/bash
# API配置加密上传脚本
# 用法:
#   ./upload.sh           # 全量：加密上传 apiConfigs / commonConfigs / search-ak（需 SERIAL_NUMBER）
#   ./upload.sh worker    # 仅同步 scripts/install_worker.sh 到 OSS 对象 install-worker.sh（无需 SERIAL_NUMBER）

set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
CONFIGS_DIR="$PROJECT_DIR/configs"

# 子命令: 仅同步 install_worker.sh 到 OSS（对象名 install-worker.sh）
if [ "${1:-}" = "worker" ]; then
    LOCAL_SCRIPT="$PROJECT_DIR/scripts/install_worker.sh"
    OSS_TARGET="oss://lingmiao-download/scripts/install-worker.sh"
    PUBLIC_URL="https://lingmiao-download.oss-cn-beijing.aliyuncs.com/scripts/install-worker.sh"

    if [ ! -f "$LOCAL_SCRIPT" ]; then
        echo "❌ 文件不存在: $LOCAL_SCRIPT"
        exit 1
    fi
    if ! command -v ossutil &> /dev/null; then
        echo "❌ 未找到 ossutil 命令，请先安装并配置"
        exit 1
    fi

    echo "========== 同步 [install-worker.sh] =========="
    ossutil cp -f "$LOCAL_SCRIPT" "$OSS_TARGET"
    echo "✅ 完成: $LOCAL_SCRIPT"
    echo "   下载地址: $PUBLIC_URL"
    exit 0
fi

# 检查序列号环境变量
if [ -z "$SERIAL_NUMBER" ]; then
    echo "错误: 未设置环境变量 SERIAL_NUMBER"
    echo "请在 ~/.zshrc 或 ~/.bashrc 中添加:"
    echo "  export SERIAL_NUMBER=\"你的序列号\""
    exit 1
fi

INPUT_FILE="$CONFIGS_DIR/apiConfigs-cc.json"
OUTPUT_FILE="$CONFIGS_DIR/apiConfigs-cc.enc"

COMMON_INPUT_FILE="$CONFIGS_DIR/commonConfigs.json"
COMMON_OUTPUT_FILE="$CONFIGS_DIR/commonConfigs.enc"

SEARCH_AK_INPUT_FILE="$CONFIGS_DIR/search-ak.yaml"
SEARCH_AK_OUTPUT_FILE="$CONFIGS_DIR/search-ak.enc"

# 检查源文件是否存在
if [ ! -f "$INPUT_FILE" ]; then
    echo "❌ 配置文件不存在: $INPUT_FILE"
    exit 1
fi

echo "========== 处理 [apiConfigs] =========="

# 加密配置文件
echo "正在加密..."
cd "$PROJECT_DIR"
SERIAL_NUMBER="$SERIAL_NUMBER" INPUT_FILE="$INPUT_FILE" OUTPUT_FILE="$OUTPUT_FILE" npx ts-node scripts/encrypt-config.ts

# 检查加密文件是否生成
if [ ! -f "$OUTPUT_FILE" ]; then
    echo "❌ 加密失败"
    exit 1
fi

# 上传到 OSS
echo "正在上传..."
ossutil cp -f "$OUTPUT_FILE" oss://lingmiao-download/ccs/$SERIAL_NUMBER/apiConfigs.enc

echo "✅ 完成: $INPUT_FILE -> oss://lingmiao-download/ccs/$SERIAL_NUMBER/apiConfigs.enc"
echo ""

echo "========== 处理 [commonConfigs] =========="

if [ -f "$COMMON_INPUT_FILE" ]; then
    # 加密 commonConfigs
    echo "正在加密..."
    SERIAL_NUMBER="$SERIAL_NUMBER" INPUT_FILE="$COMMON_INPUT_FILE" OUTPUT_FILE="$COMMON_OUTPUT_FILE" npx ts-node scripts/encrypt-config.ts

    if [ ! -f "$COMMON_OUTPUT_FILE" ]; then
        echo "❌ commonConfigs 加密失败"
        exit 1
    fi

    # 上传到 OSS
    echo "正在上传..."
    ossutil cp -f "$COMMON_OUTPUT_FILE" oss://lingmiao-download/ccs/$SERIAL_NUMBER/commonConfigs.enc

    echo "✅ 完成: $COMMON_INPUT_FILE -> oss://lingmiao-download/ccs/$SERIAL_NUMBER/commonConfigs.enc"
else
    echo "⚠️ commonConfigs.json 不存在，跳过"
fi

echo ""
echo "========== 处理 [search-ak] =========="

if [ -f "$SEARCH_AK_INPUT_FILE" ]; then
    # 加密 search-ak
    echo "正在加密..."
    SERIAL_NUMBER="$SERIAL_NUMBER" INPUT_FILE="$SEARCH_AK_INPUT_FILE" OUTPUT_FILE="$SEARCH_AK_OUTPUT_FILE" npx ts-node scripts/encrypt-config.ts

    if [ ! -f "$SEARCH_AK_OUTPUT_FILE" ]; then
        echo "❌ search-ak 加密失败"
        exit 1
    fi

    # 上传到 OSS
    echo "正在上传..."
    ossutil cp -f "$SEARCH_AK_OUTPUT_FILE" oss://lingmiao-download/ccs/$SERIAL_NUMBER/search-ak.enc

    echo "✅ 完成: $SEARCH_AK_INPUT_FILE -> oss://lingmiao-download/ccs/$SERIAL_NUMBER/search-ak.enc"
else
    echo "⚠️ search-ak.yaml 不存在，跳过"
fi

echo ""
echo "========== 全部完成 =========="

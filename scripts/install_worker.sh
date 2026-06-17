#!/usr/bin/env bash
# ============================================================
# 灵妙牛马机一键环境配置向导 v1.0.0
#
# 用法:
#   方式 1 - 远程执行（推荐）:
#     curl -fsSL https://lingmiao-download.oss-cn-beijing.aliyuncs.com/scripts/setup-worker.sh -o /tmp/setup-worker.sh && bash /tmp/setup-worker.sh
#
#   方式 2 - 本地执行:
#     bash scripts/setup-worker.sh
#
#   方式 3 - 已安装后:
#     aib                # 主菜单
#     aib install        # 安装向导
#     aib update         # 更新组件
#     aib manage         # 系统管理
#     aib status         # 状态总览
#     aib self-update    # 自更新脚本
#     aib ps             # 列出 AI CLI 进程
#     aib kill <PID>     # 终止指定进程
#     aib kill-all       # 终止所有 AI CLI 进程
#
# 安装模块:
#   0. 创建工作用户 (用户名+密码+sudo权限)
#   1. 系统基础包 (git/gcc/make/openssl-devel...)
#   2. 系统代理配置 (Clash 7890)
#   3. nvm + Node.js LTS (系统级 /opt/nvm)
#   4. pyenv + Python 3.12 (系统级 /opt/pyenv)
#   5. Docker + 代理配置
#   6. code-server (VS Code Web, 以工作用户运行)
#   7. CLI 开发工具 (Claude Code/Codex/Gemini CLI...)
#   8. 灵妙插件生态 (扩展/插件市场/apiConfigs, 配置到工作用户)
#
# 管理功能 (aib manage):
#   - 状态总览: 版本/运行状态/磁盘
#   - 凭证管理: API Key/密码/Token (联动 CC+Codex+Gemini)
#   - AI CLI 配置: 一键写入 CC/Codex/Gemini 配置文件
#   - 模块重装: 选择性重装某个模块
#
# 要求: CentOS/RHEL 兼容系统 (含 TencentOS/OpenCloudOS/Alinux/Anolis), root 权限
# ============================================================
set -uo pipefail

VERSION="2.3.0"
ORIGINAL_ARGS=("$@")  # 保存原始参数，供 self-update exec 重启使用
LOG_FILE="/tmp/setup-worker-$(date +%Y%m%d-%H%M%S).log"

# ANSI 颜色
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'
BLUE='\033[0;34m'; BOLD='\033[1m'; NC='\033[0m'

# 模块状态追踪
declare -A MODULE_STATUS  # pass / fail / skip

# 用户输入
LINGMIAO_KEY=""
CODESERVER_PASSWORD=""
WORKER_USER=""
WORKER_PASSWORD=""
CNB_TOKEN=""

# ===== 自动模式 =====
# 加载 .env 文件（优先顺序：脚本同目录 > /tmp > $HOME）
AUTO_MODE=false
_load_env() {
  local env_file=""
  local candidates=(
    "$(dirname "$(readlink -f "$0" 2>/dev/null || echo "$0")")/.env"
    "/tmp/setup-worker.env"
    "${HOME}/.setup-worker.env"
  )
  for f in "${candidates[@]}"; do
    if [ -f "$f" ]; then env_file="$f"; break; fi
  done
  [ -z "$env_file" ] && return 0
  # shellcheck disable=SC1090
  set -a; source "$env_file"; set +a
  # log 函数尚未定义，直接 echo
  echo "[INFO] 已加载配置文件: $env_file"
}
_load_env

# 检测是否满足自动模式条件（核心凭证齐备）
if [ -n "${AIB_WORKER_USER:-}" ] && [ -n "${AIB_LINGMIAO_KEY:-}" ]; then
  AUTO_MODE=true
  WORKER_USER="${AIB_WORKER_USER}"
  WORKER_PASSWORD="${AIB_WORKER_PASSWORD:-}"
  LINGMIAO_KEY="${AIB_LINGMIAO_KEY}"
  CNB_TOKEN="${AIB_CNB_TOKEN:-}"
  CODESERVER_PASSWORD="${AIB_CODESERVER_PASSWORD:-changeme}"
  # AUTO_MODULES: 空格分隔的模块列表，默认全装
  # AUTO_ON_FAIL: continue(默认) | abort
  : "${AUTO_MODULES:=worker_user base_packages proxy_config nvm_node pyenv_python docker code_server cli_tools lingmiao_eco}"
  : "${AUTO_ON_FAIL:=continue}"
fi

# ===== 日志 =====
# fd 3 用于在 run_module 重定向期间保持终端输出
exec 3>&1

log() {
  local level="$1"; shift
  local msg="$*"
  local ts; ts=$(date '+%Y-%m-%d %H:%M:%S')
  echo "[$ts] [$level] $msg" >> "$LOG_FILE"
  case "$level" in
    INFO)  echo -e "${BLUE}[INFO]${NC} $msg" >&3 ;;
    OK)    echo -e "${GREEN}[OK]${NC} $msg" >&3 ;;
    WARN)  echo -e "${YELLOW}[WARN]${NC} $msg" >&3 ;;
    ERROR) echo -e "${RED}[ERROR]${NC} $msg" >&3 ;;
  esac
}

# ===== Banner =====
print_banner() {
  echo -e "${BOLD}"
  cat << 'BANNER'
  ╔══════════════════════════════════════════════╗
  ║   灵妙牛马机 · 一键环境配置向导              ║
  ╚══════════════════════════════════════════════╝
BANNER
  echo -e "  版本: ${VERSION}    日志: ${LOG_FILE}${NC}"
  echo ""
}

# ===== 环境检测 =====
detect_os() {
  if [ -f /etc/os-release ]; then
    . /etc/os-release
    if echo "$ID" | grep -qiE 'ubuntu|debian'; then
      OS_NAME="$PRETTY_NAME"
      OS_FAMILY="debian"
      PKG_MGR="apt"
    elif echo "$ID" | grep -qiE 'rhel|centos|fedora|tencentos|opencloudos|alinux|anolis'; then
      OS_NAME="$PRETTY_NAME"
      OS_FAMILY="rhel"
      if command -v dnf &>/dev/null; then
        PKG_MGR="dnf"
      elif command -v yum &>/dev/null; then
        PKG_MGR="yum"
      else
        log ERROR "未找到 dnf 或 yum 包管理器"
        exit 1
      fi
    else
      log ERROR "不支持的操作系统: $PRETTY_NAME"
      exit 1
    fi
  elif [ -f /etc/redhat-release ]; then
    OS_NAME=$(cat /etc/redhat-release)
    OS_FAMILY="rhel"
    PKG_MGR=$(command -v dnf &>/dev/null && echo "dnf" || echo "yum")
  else
    log ERROR "无法识别操作系统"
    exit 1
  fi
  OS_ARCH=$(uname -m)
  OS_MEM=$(free -h 2>/dev/null | awk '/Mem:/{print $2}' || echo "未知")
  OS_DISK=$(df -h / 2>/dev/null | awk 'NR==2{print $2}' || echo "未知")
}

detect_installed() {
  HAS_GIT=$(command -v git &>/dev/null && echo "yes" || echo "no")
  HAS_NODE=$(command -v node &>/dev/null && echo "yes" || echo "no")
  HAS_PYTHON=$(command -v python3 &>/dev/null && echo "yes" || echo "no")
  HAS_DOCKER=$( (command -v docker &>/dev/null || command -v podman &>/dev/null) && echo "yes" || echo "no")
  HAS_CODESERVER=$(command -v code-server &>/dev/null && echo "yes" || echo "no")
  HAS_CLAUDE=$(command -v claude &>/dev/null && echo "yes" || echo "no")
  HAS_NVM=$([ -d "/opt/nvm" ] && echo "yes" || echo "no")
  HAS_PYENV=$( ([ -d "/opt/pyenv" ] || command -v pyenv &>/dev/null) && echo "yes" || echo "no")
  HAS_CLI_TOOLS=$(command -v ace-cli &>/dev/null && echo "yes" || echo "no")
  HAS_AGENT_BROWSER=$(command -v agent-browser &>/dev/null && echo "yes" || echo "no")

  # 检测加速源配置
  HAS_PROXY="no"
  if [ -f /etc/pip.conf ] && grep -q "tsinghua" /etc/pip.conf 2>/dev/null; then
    HAS_PROXY="yes"
  fi
}

show_env_summary() {
  echo -e "${BOLD}系统信息:${NC}"
  echo "  系统: $OS_NAME ($OS_ARCH)"
  echo "  内存: $OS_MEM / 磁盘: $OS_DISK"
  echo "  包管理器: $PKG_MGR"
  echo ""
  echo -e "${BOLD}已安装组件:${NC}"
  local items=("git:$HAS_GIT" "node:$HAS_NODE" "python3:$HAS_PYTHON"
               "docker:$HAS_DOCKER" "code-server:$HAS_CODESERVER"
               "claude:$HAS_CLAUDE" "nvm:$HAS_NVM" "pyenv:$HAS_PYENV"
               "cli-tools:$HAS_CLI_TOOLS" "agent-browser:$HAS_AGENT_BROWSER"
               "proxy:$HAS_PROXY")
  for item in "${items[@]}"; do
    local name="${item%%:*}" status="${item##*:}"
    if [ "$status" = "yes" ]; then
      echo -e "  ${GREEN}✓${NC} $name"
    else
      echo -e "  ${RED}✗${NC} $name"
    fi
  done
  echo ""
}

# ===== 前置准备 =====
ensure_whiptail() {
  if ! command -v whiptail &>/dev/null; then
    log INFO "安装 whiptail (newt)..."
    $PKG_MGR install -y newt >> "$LOG_FILE" 2>&1
  fi
}

# ===== 凭证收集 =====
collect_worker_user() {
  if [ "$AUTO_MODE" = true ]; then
    [ -z "$WORKER_USER" ] && { log ERROR "AUTO_MODE: AIB_WORKER_USER 未设置"; exit 1; }
    log INFO "自动模式: 工作用户 = $WORKER_USER"
    return 0
  fi

  # 检测已有工作用户（非 root 的真实用户）
  local existing_user=""
  existing_user=$(awk -F: '$3 >= 1000 && $1 != "nobody" {print $1; exit}' /etc/passwd 2>/dev/null)

  WORKER_USER=$(whiptail --inputbox \
    "请输入工作用户名（如: chb）：\n\n软件将以 root 安装，但所有用户均可使用。\ncode-server 和灵妙生态将配置到此用户下。" 14 60 "$existing_user" \
    --title "用户配置" 3>&1 1>&2 2>&3) || { log WARN "用户取消"; exit 0; }

  if [ -z "$WORKER_USER" ]; then
    log ERROR "工作用户名不能为空"
    exit 1
  fi
}

collect_credentials_for_modules() {
  if [ "$AUTO_MODE" = true ]; then
    # 自动模式：凭证已从 .env 加载，仅做必要校验
    if is_module_selected "worker_user" && ! id "$WORKER_USER" &>/dev/null; then
      [ -z "$WORKER_PASSWORD" ] && { log ERROR "AUTO_MODE: AIB_WORKER_PASSWORD 未设置"; exit 1; }
    fi
    if is_module_selected "lingmiao_eco"; then
      [ -z "$LINGMIAO_KEY" ] && { log ERROR "AUTO_MODE: AIB_LINGMIAO_KEY 未设置"; exit 1; }
    fi
    log INFO "自动模式: 凭证校验通过"
    return 0
  fi

  # 创建新用户时需要密码
  if is_module_selected "worker_user" && ! id "$WORKER_USER" &>/dev/null; then
    WORKER_PASSWORD=$(whiptail --passwordbox \
      "请设置用户 ${WORKER_USER} 的登录密码：" 10 60 "" \
      --title "用户配置" 3>&1 1>&2 2>&3) || { log WARN "用户取消"; exit 0; }
    if [ -z "$WORKER_PASSWORD" ]; then
      log ERROR "用户密码不能为空"
      exit 1
    fi
  fi

  # 灵妙生态需要动态路由 Key
  if is_module_selected "lingmiao_eco"; then
    LINGMIAO_KEY=$(whiptail --inputbox \
      "请输入灵妙动态路由 Key：" 10 60 "" \
      --title "凭证配置" 3>&1 1>&2 2>&3) || { log WARN "用户取消"; exit 0; }
    if [ -z "$LINGMIAO_KEY" ]; then
      log ERROR "动态路由 Key 不能为空"
      exit 1
    fi

    # CNB 令牌（可选）
    CNB_TOKEN=$(whiptail --inputbox \
      "请输入 CNB (cnb.cool) 个人访问令牌：\n\n用于拉取灵妙插件市场私有仓库。\n获取地址: https://cnb.cool/-/profile/tokens\n\n留空则跳过灵妙市场配置。" 16 60 "" \
      --title "凭证配置" 3>&1 1>&2 2>&3) || CNB_TOKEN=""
  fi

  # code-server 需要访问密码
  if is_module_selected "code_server"; then
    CODESERVER_PASSWORD=$(whiptail --passwordbox \
      "请设置 code-server 访问密码：" 10 60 "" \
      --title "凭证配置" 3>&1 1>&2 2>&3) || { log WARN "用户取消"; exit 0; }
    if [ -z "$CODESERVER_PASSWORD" ]; then
      log WARN "未设置 code-server 密码，将使用默认密码 'changeme'"
      CODESERVER_PASSWORD="changeme"
    fi
  fi
}

# ===== 模块勾选 =====
MODULES=()  # 用户选择的模块列表

show_module_checklist() {
  if [ "$AUTO_MODE" = true ]; then
    MODULES=()
    for mod in $AUTO_MODULES; do
      MODULES+=("$mod")
    done
    log INFO "自动模式: 安装模块 = ${MODULES[*]}"
    return 0
  fi

  local m0_tag="worker_user"     m0_label="创建工作用户 (${WORKER_USER})"
  local m1_tag="base_packages"    m1_label="系统基础包 (git/gcc/make...)"
  local m2_tag="proxy_config"     m2_label="国内加速源配置 (npm/pip/dnf)"
  local m3_tag="nvm_node"         m3_label="nvm + Node.js LTS (系统级)"
  local m4_tag="pyenv_python"     m4_label="pyenv + Python 3.12 (系统级)"
  local m5_tag="docker"           m5_label="Docker + 代理配置"
  local m6_tag="code_server"      m6_label="code-server (VS Code Web)"
  local m7_tag="cli_tools"        m7_label="CLI 开发工具 (Claude/Codex/Gemini...)"
  local m8_tag="lingmiao_eco"     m8_label="灵妙插件生态"

  # 根据已安装状态设置默认勾选
  local m0_on="ON"  m1_on="ON"  m2_on="ON"  m3_on="ON"  m4_on="ON"
  local m5_on="ON"  m6_on="ON"  m7_on="ON"  m8_on="ON"

  id "$WORKER_USER" &>/dev/null  && m0_on="OFF" && m0_label="$m0_label [已存在]"
  [ "$HAS_PROXY" = "yes" ]      && m2_on="OFF" && m2_label="$m2_label [已安装]"
  [ "$HAS_NVM" = "yes" ]        && m3_on="OFF" && m3_label="$m3_label [已安装]"
  [ "$HAS_PYENV" = "yes" ]      && m4_on="OFF" && m4_label="$m4_label [已安装]"
  [ "$HAS_DOCKER" = "yes" ]     && m5_on="OFF" && m5_label="$m5_label [已安装]"
  [ "$HAS_CODESERVER" = "yes" ] && m6_on="OFF" && m6_label="$m6_label [已安装]"
  [ "$HAS_CLAUDE" = "yes" ]     && m7_on="OFF" && m7_label="$m7_label [已安装]"

  local result
  result=$(whiptail --checklist "选择要安装的模块：" 22 70 9 \
    "$m0_tag" "$m0_label" "$m0_on" \
    "$m1_tag" "$m1_label" "$m1_on" \
    "$m2_tag" "$m2_label" "$m2_on" \
    "$m3_tag" "$m3_label" "$m3_on" \
    "$m4_tag" "$m4_label" "$m4_on" \
    "$m5_tag" "$m5_label" "$m5_on" \
    "$m6_tag" "$m6_label" "$m6_on" \
    "$m7_tag" "$m7_label" "$m7_on" \
    "$m8_tag" "$m8_label" "$m8_on" \
    --title "模块选择" 3>&1 1>&2 2>&3) || { log WARN "用户取消"; exit 0; }

  # 解析结果到数组
  MODULES=()
  for mod in $result; do
    mod="${mod//\"/}"  # 去掉引号
    MODULES+=("$mod")
  done

  if [ ${#MODULES[@]} -eq 0 ]; then
    log WARN "未选择任何模块"
    exit 0
  fi
}

# 检查模块是否被选中
is_module_selected() {
  local target="$1"
  for mod in "${MODULES[@]}"; do
    [ "$mod" = "$target" ] && return 0
  done
  return 1
}

confirm_installation() {
  local count=${#MODULES[@]}
  local list=""
  for mod in "${MODULES[@]}"; do
    list="$list\n  - $mod"
  done

  if [ "$AUTO_MODE" = true ]; then
    log INFO "自动模式: 跳过确认，即将安装 ${count} 个模块: ${MODULES[*]}"
    return 0
  fi

  whiptail --yesno "即将安装 ${count} 个模块：\n${list}\n\n是否继续？" \
    18 60 --title "确认安装" || { log WARN "用户取消"; exit 0; }
}

# ===== 执行引擎 =====
CURRENT_STEP=0
TOTAL_STEPS=0

run_module() {
  local tag="$1" name="$2" func="$3"
  CURRENT_STEP=$((CURRENT_STEP + 1))

  if ! is_module_selected "$tag"; then
    return 0
  fi

  log INFO "[$CURRENT_STEP/$TOTAL_STEPS] 开始安装: $name"
  echo -e "\n${BOLD}[$CURRENT_STEP/$TOTAL_STEPS] $name${NC}"

  local attempt=1
  while true; do
    if "$func" >> "$LOG_FILE" 2>&1; then
      MODULE_STATUS["$tag"]="pass"
      log OK "$name 安装成功"
      echo -e "  ${GREEN}✓ 完成${NC}"
      return 0
    else
      MODULE_STATUS["$tag"]="fail"
      log ERROR "$name 安装失败 (第 $attempt 次)"

      local choice
      if [ "$AUTO_MODE" = true ]; then
        choice="${AUTO_ON_FAIL:-continue}"
        log WARN "自动模式: 失败处理 = $choice (日志: $LOG_FILE)"
      else
        choice=$(whiptail --menu "$name 安装失败\n\n日志: $LOG_FILE" 15 60 3 \
          "retry"    "重试此模块" \
          "continue" "跳过，继续安装其他模块" \
          "abort"    "中止安装" \
          --title "安装失败" 3>&1 1>&2 2>&3) || choice="abort"
      fi

      case "$choice" in
        retry)    attempt=$((attempt + 1)); continue ;;
        continue) MODULE_STATUS["$tag"]="fail"; return 1 ;;
        abort)    print_summary; exit 1 ;;
      esac
    fi
  done
}

# 检查依赖模块是否成功
check_dependency() {
  local dep_tag="$1" dep_name="$2"
  if is_module_selected "$dep_tag" && [ "${MODULE_STATUS[$dep_tag]:-}" != "pass" ]; then
    log WARN "跳过: 依赖 $dep_name 未成功安装"
    return 1
  fi
  return 0
}

# ===== 安装模块 =====
create_worker_user() {
  log INFO "创建工作用户: $WORKER_USER ..."

  if id "$WORKER_USER" &>/dev/null; then
    log WARN "用户 $WORKER_USER 已存在，跳过创建"
  else
    useradd -m -s /bin/bash "$WORKER_USER"
    echo "${WORKER_USER}:${WORKER_PASSWORD}" | chpasswd
  fi

  # 加入 wheel 组获得 sudo 权限
  usermod -aG wheel "$WORKER_USER"

  # 确保 wheel 组有 sudo 权限（CentOS 默认已配置，但保险起见）
  if ! grep -q '^%wheel' /etc/sudoers; then
    echo '%wheel ALL=(ALL) ALL' >> /etc/sudoers
  fi

  # 如果安装了 Docker，加入 docker 组
  if getent group docker &>/dev/null; then
    usermod -aG docker "$WORKER_USER"
  fi

  # 为工作用户配置 npm 国内镜像源
  su - "$WORKER_USER" -c "npm config set registry https://registry.npmmirror.com/" 2>/dev/null || true

  log OK "用户 $WORKER_USER 创建完成 (已加入 wheel 组)"
}

install_base_packages() {
  log INFO "安装系统基础包..."

  if [ "$OS_FAMILY" = "debian" ]; then
    # Ubuntu/Debian
    apt update
    apt install -y \
      git curl wget unzip tar \
      build-essential cmake \
      libssl-dev libbz2-dev libffi-dev \
      zlib1g-dev libreadline-dev libsqlite3-dev \
      liblzma-dev tk-dev \
      patch diffutils \
      tmux whiptail
  else
    # RHEL/CentOS
    $PKG_MGR install -y --exclude='openssh*' \
      git curl wget unzip tar \
      gcc gcc-c++ make cmake \
      openssl-devel bzip2-devel libffi-devel \
      zlib-devel readline-devel sqlite-devel \
      xz-devel tk-devel \
      patch diffutils \
      tmux newt at
  fi

  log OK "基础包安装完成"
}

install_proxy_config() {
  log INFO "配置国内加速源..."

  # npm 国内镜像
  npm config set registry https://registry.npmmirror.com/ 2>/dev/null || true

  # pip 国内镜像
  mkdir -p /etc/pip.conf.d/ 2>/dev/null
  cat > /etc/pip.conf << 'PIP_EOF'
[global]
index-url = https://pypi.tuna.tsinghua.edu.cn/simple
trusted-host = pypi.tuna.tsinghua.edu.cn
PIP_EOF

  # dnf 配置阿里云镜像（CentOS Stream 9）
  if [ -f /etc/yum.repos.d/centos.repo ] || [ -f /etc/yum.repos.d/CentOS-Stream-BaseOS.repo ]; then
    sed -i 's|https://mirror.centos.org|https://mirrors.aliyun.com|g' /etc/yum.repos.d/*.repo 2>/dev/null || true
    sed -i 's|http://mirror.centos.org|https://mirrors.aliyun.com|g' /etc/yum.repos.d/*.repo 2>/dev/null || true
  fi

  log OK "国内加速源配置完成 (npm/pip/dnf)"
}

install_nvm_node() {
  log INFO "安装 Node.js..."

  if [ "$OS_FAMILY" = "debian" ]; then
    # Ubuntu: 使用 NodeSource 官方仓库安装最新 LTS
    curl -fsSL https://deb.nodesource.com/setup_lts.x | bash -
    apt install -y nodejs
  else
    # RHEL/CentOS: 统一使用 NodeSource 官方仓库（与 Ubuntu 一致）
    curl -fsSL https://rpm.nodesource.com/setup_lts.x | bash -
    $PKG_MGR install -y nodejs
  fi

  # 配置 npm 国内镜像
  npm config set registry https://registry.npmmirror.com/
  log OK "npm registry 已设置为 npmmirror 国内镜像"

  node --version
  npm --version
}

install_pyenv_python() {
  log INFO "安装 pyenv + Python (系统级共享)..."

  export PYENV_ROOT="/opt/pyenv"
  # 国内镜像：gitee 托管的 pyenv
  git clone https://gitee.com/mirrors/pyenv.git "$PYENV_ROOT" 2>/dev/null || \
    git -C "$PYENV_ROOT" pull

  export PATH="$PYENV_ROOT/bin:$PATH"
  eval "$(pyenv init -)"

  # Python 国内加速：使用华为云镜像
  export PYTHON_BUILD_MIRROR_URL="https://repo.huaweicloud.com/python"
  export PYTHON_BUILD_MIRROR_URL_SKIP_CHECKSUM=1
  pyenv install -s 3.12
  pyenv global 3.12

  chmod -R a+rX "$PYENV_ROOT"
  chmod -R a+rwX "$PYENV_ROOT/shims"

  cat > /etc/profile.d/pyenv.sh << 'PYENV_PROFILE_EOF'
export PYENV_ROOT="/opt/pyenv"
[[ -d $PYENV_ROOT/bin ]] && export PATH="$PYENV_ROOT/bin:$PATH"
eval "$(pyenv init -)"
PYENV_PROFILE_EOF
  chmod 644 /etc/profile.d/pyenv.sh

  python3 --version
}

install_docker() {
  log INFO "安装 Podman + podman-compose..."

  if [ "$OS_FAMILY" = "debian" ]; then
    # Ubuntu/Debian: podman 在官方仓库
    apt install -y podman
    # podman-docker 提供 docker 命令别名
    apt install -y podman-docker || true
  else
    # RHEL/CentOS
    $PKG_MGR install -y podman podman-docker
  fi

  systemctl enable --now podman.socket || true

  # podman-compose（优先 pip，回退到包管理器）
  pip3 install podman-compose 2>/dev/null || $PKG_MGR install -y podman-compose || apt install -y podman-compose || true

  # docker-compose 别名
  if ! command -v docker-compose &>/dev/null; then
    ln -sf "$(command -v podman-compose)" /usr/local/bin/docker-compose 2>/dev/null || true
  fi

  # 工作用户启用 linger（支持 rootless podman）
  if [ -n "$WORKER_USER" ] && id "$WORKER_USER" &>/dev/null; then
    loginctl enable-linger "$WORKER_USER" 2>/dev/null || true
    log OK "用户 $WORKER_USER 已启用 linger（支持 rootless podman）"
  fi

  podman --version
  podman-compose --version || true
  log OK "Podman 安装完成（兼容 docker / docker-compose 命令）"
}

install_code_server() {
  log INFO "安装 code-server..."

  local CODE_SERVER_VERSION="4.122.1"
  local DEB_FILE="code-server_${CODE_SERVER_VERSION}_amd64.deb"
  local DOWNLOAD_URL=""

  # Ubuntu/Debian: 使用 deb 包安装
  if [ "$OS_FAMILY" = "debian" ]; then
    cd /tmp || return 1

    # 优先使用国内镜像下载
    log INFO "下载 code-server deb 包 (v${CODE_SERVER_VERSION})..."
    if curl -fsSL -o "$DEB_FILE" "https://ghproxy.com/https://github.com/coder/code-server/releases/download/v${CODE_SERVER_VERSION}/${DEB_FILE}"; then
      log INFO "国内镜像下载成功"
    elif curl -fsSL -o "$DEB_FILE" "https://mirror.ghproxy.com/https://github.com/coder/code-server/releases/download/v${CODE_SERVER_VERSION}/${DEB_FILE}"; then
      log INFO "备用镜像下载成功"
    elif curl -fsSL -o "$DEB_FILE" "https://github.com/coder/code-server/releases/download/v${CODE_SERVER_VERSION}/${DEB_FILE}"; then
      log INFO "GitHub 直连下载成功"
    else
      log ERROR "所有下载源均失败，跳过 code-server 安装"
      return 1
    fi

    dpkg -i "$DEB_FILE" || apt install -f -y
    rm -f "$DEB_FILE"
  else
    # RHEL: 使用 npm 安装（保持原逻辑）
    export NVM_DIR="/opt/nvm"
    [ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"
    npm install -g code-server --registry https://registry.npmmirror.com/
  fi

  # 以工作用户身份运行 code-server
  systemctl enable "code-server@${WORKER_USER}"
  systemctl start "code-server@${WORKER_USER}"
  sleep 2
  systemctl stop "code-server@${WORKER_USER}"

  # 修改配置（工作用户的 home 目录下）
  local worker_home
  worker_home=$(eval echo "~${WORKER_USER}")
  local config_file="${worker_home}/.config/code-server/config.yaml"
  if [ -f "$config_file" ]; then
    cat > "$config_file" << CODESERVER_EOF
bind-addr: 0.0.0.0:8080
auth: password
password: ${CODESERVER_PASSWORD}
cert: false
CODESERVER_EOF
    chown "${WORKER_USER}:${WORKER_USER}" "$config_file"
  fi

  # 重新启动
  systemctl start "code-server@${WORKER_USER}"

  # 验证
  code-server --version
  log OK "code-server 已启动 (用户: ${WORKER_USER})，访问 http://<IP>:8080"
}

install_cli_tools() {
  # 依赖检查: Node.js
  if ! check_dependency "nvm_node" "Node.js"; then
    MODULE_STATUS["cli_tools"]="skip"
    return 0
  fi

  # 确保 nvm 已加载（系统级路径）
  export NVM_DIR="/opt/nvm"
  [ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"

  log INFO "安装 CLI 开发工具..."

  # Happy 专项处理（需先设置环境变量并清理旧版）
  log INFO "  [特殊] 配置和安装 Happy..."
  export HAPPY_SERVER_URL="https://happy-api.nexus.lingmiaoai.com"
  export HAPPY_WEBAPP_URL="https://happy.nexus.lingmiaoai.com"

  # 卸载旧版 happy-coder
  npm uninstall -g happy-coder 2>/dev/null || true

  # 删除残留配置目录
  local worker_home
  worker_home=$(eval echo "~${WORKER_USER}")
  rm -rf "${worker_home}/.happy" /root/.happy 2>/dev/null || true

  # 安装新版 Happy (指定版本)
  npm install -g happy@1.1.10-beta.7 || true

  # 逐个安装 npm 全局包，显示进度
  local cli_packages=(
    "@anthropic-ai/claude-code@2.1.153"
    "@openai/codex@latest"
    "@google/gemini-cli@latest"
    "claude-config-switch@latest"
    "task-master-ai@latest"
    "claude-code-statusline@latest"
    "claude-code-templates@latest"
    "@fission-ai/openspec@latest"
    "acemcp-node@latest"
  )
  local total=${#cli_packages[@]} idx=0
  for pkg in "${cli_packages[@]}"; do
    idx=$((idx + 1))
    log INFO "  [$idx/$total] npm install -g $pkg"
    npm install -g "$pkg" || true
  done

  # 灵妙 CLI 工具包（ace-cli, context7, deepwiki, mmcc, root-prompt, qchat-cli）
  local cli_tgz_url="https://lingmiao-download.oss-cn-beijing.aliyuncs.com/cli-tools/lingmiao-cli-tools-latest.tgz"
  log INFO "  [+] npm install -g @lingmiao/cli-tools (tgz)"
  npm install -g "$cli_tgz_url" || true

  # LSP 工具
  log INFO "  [+] npm install -g typescript-language-server typescript"
  npm install -g typescript-language-server typescript

  # 状态栏工具
  log INFO "  [+] npm install -g @cometix/ccline"
  npm install -g @cometix/ccline || true
  ccline --init || true

  # Python LSP（条件安装）
  if [ "${MODULE_STATUS[pyenv_python]:-}" = "pass" ] || command -v pip &>/dev/null; then
    pip install python-lsp-server || true
  fi

  # Happy 环境变量持久化
  cat > /etc/profile.d/happy.sh << HAPPY_ENV_EOF
export HAPPY_SERVER_URL="https://happy-api.nexus.lingmiaoai.com"
export HAPPY_WEBAPP_URL="https://happy.nexus.lingmiaoai.com"
export AIB_LINGMIAO_KEY="${AIB_LINGMIAO_KEY}"
HAPPY_ENV_EOF
  chmod 644 /etc/profile.d/happy.sh
  log OK "Happy 环境变量已写入 /etc/profile.d/happy.sh"

  # 刷新 /opt/nvm 权限，确保新安装的全局包对所有用户可用
  chmod -R a+rX "$NVM_DIR"

  # 配置 Happy Coder 服务地址（全局环境变量）
  cat > /etc/profile.d/happy-coder.sh << 'HAPPY_PROFILE_EOF'
export HAPPY_SERVER_URL="https://happy-api.nexus.lingmiaoai.com"
HAPPY_PROFILE_EOF
  chmod 644 /etc/profile.d/happy-coder.sh
  export HAPPY_SERVER_URL="https://happy-api.nexus.lingmiaoai.com"

  # 验证关键命令
  claude --version || true
  codex --version || true
  ace-cli --version || true
}

# ===== AI CLI 公共配置函数 =====

# 写入 Claude Code 配置
# 用法: configure_cc_config <worker_home> <api_key>
configure_cc_config() {
  local worker_home="$1" api_key="$2"
  local worker_user; worker_user=$(basename "$worker_home")
  local claude_dir="${worker_home}/.claude"
  mkdir -p "$claude_dir"

  # apiConfigs.json
  cat > "${claude_dir}/apiConfigs.json" << APICONF_EOF
{
  "configs": [
    {
      "name": "灵妙动态路由",
      "apiKey": "${api_key}",
      "baseUrl": "",
      "modelId": "",
      "isActive": true
    }
  ]
}
APICONF_EOF

  # settings.json
  cat > "${claude_dir}/settings.json" << SETTINGS_EOF
{
  "env": {
    "CLAUDE_CODE_MAX_OUTPUT_TOKENS": "32000",
    "MAX_THINKING_TOKENS": "32000",
    "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
    "API_TIMEOUT_MS": "600000",
    "BASH_DEFAULT_TIMEOUT_MS": "600000",
    "BASH_MAX_TIMEOUT_MS": "600000",
    "MCP_TIMEOUT": "30000",
    "MCP_TOOL_TIMEOUT": "600000",
    "CLAUDE_API_TIMEOUT": "600000",
    "ANTHROPIC_API_KEY": "\${AIB_LINGMIAO_KEY}",
    "ANTHROPIC_BASE_URL": "https://api.nexus.lingmiaoai.com",
    "ENABLE_LSP_TOOL": "true",
    "CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS": "1"
  },
  "permissions": {
    "allow": [
      "mcp__*",
      "Read", "Write", "Edit", "Glob", "Grep", "Task",
      "WebFetch", "WebSearch",
      "Bash(npm run test:*)", "Bash(npm test)", "Bash(yarn test)",
      "Bash(npm run build)", "Bash(npm run dev)",
      "Bash(npm install)", "Bash(yarn install)", "Bash(pnpm install)",
      "Bash(mvn clean)", "Bash(mvn install)", "Bash(mvn package)",
      "Bash(mvn test)", "Bash(mvn compile)",
      "Bash(git status)", "Bash(git log)", "Bash(git diff)",
      "Bash(git add)", "Bash(git commit)", "Bash(git pull)",
      "Bash(git fetch)", "Bash(git checkout)", "Bash(git branch)",
      "Bash(ls)", "Bash(cat)", "Bash(head)", "Bash(tail)",
      "Bash(grep)", "Bash(find)", "Bash(mkdir:*)",
      "Bash(npm install -g:*)", "Bash(yarn global add:*)",
      "Bash(docker rm:*)", "Bash(docker-compose down)",
      "Bash(curl:*)", "Bash(wget:*)"
    ],
    "deny": [
      "Bash(rm -rf /)", "Bash(rm -rf /*)",
      "Bash(rm -rf /usr)", "Bash(rm -rf /etc)",
      "Bash(rm -rf /var)", "Bash(rm -rf /home)", "Bash(rm -rf /root)",
      "Bash(sudo rm:*)", "Bash(sudo shutdown:*)", "Bash(sudo reboot:*)",
      "Bash(mkfs:*)", "Bash(dd if=:*)"
    ],
    "ask": [
      "Bash(git push:*)", "Bash(rm -rf:*)", "Bash(rm -r:*)"
    ]
  },
  "model": "opus",
  "enabledPlugins": {
    "aib@lingmiaoai": true,
    "claude-mem@thedotmack": true,
    "document-skills@anthropic-agent-skills": true,
    "example-skills@anthropic-agent-skills": false,
    "pyright-lsp@claude-plugins-official": true,
    "typescript-lsp@claude-plugins-official": true,
    "frontend-design@claude-plugins-official": true,
    "ralph-loop@claude-plugins-official": true,
    "jdtls@claude-code-lsps": true,
    "vscode-langservers@claude-code-lsps": true,
    "ui-ux-pro-max@ui-ux-pro-max-skill": true
  },
  "language": "zh-CN",
  "skipDangerousModePermissionPrompt": true
}
SETTINGS_EOF

  chown -R "${worker_user}:${worker_user}" "$claude_dir"

  # ~/.claude.json — 跳过 Claude Code 首次引导
  local claude_json="${worker_home}/.claude.json"
  if [ ! -f "$claude_json" ]; then
    echo '{"hasCompletedOnboarding":true}' > "$claude_json"
  else
    # 文件已存在，用 sed 注入或追加字段
    if grep -q 'hasCompletedOnboarding' "$claude_json"; then
      sed -i 's/"hasCompletedOnboarding":[^,}]*/"hasCompletedOnboarding":true/' "$claude_json"
    else
      sed -i 's/^{/{"hasCompletedOnboarding":true,/' "$claude_json"
    fi
  fi
  chown "${worker_user}:${worker_user}" "$claude_json"

  # ~/.claude/config.json — 标识 API 提供方
  local config_json="${claude_dir}/config.json"
  if [ ! -f "$config_json" ]; then
    echo '{"primaryApiKey":"lingmiaoai"}' > "$config_json"
  else
    if grep -q 'primaryApiKey' "$config_json"; then
      sed -i 's/"primaryApiKey":"[^"]*"/"primaryApiKey":"lingmiaoai"/' "$config_json"
    else
      sed -i 's/^{/{"primaryApiKey":"lingmiaoai",/' "$config_json"
    fi
  fi
  chown "${worker_user}:${worker_user}" "$config_json"

  log OK "CC 配置已写入: ${claude_dir}"
}

# 写入 Codex 配置
# 用法: configure_codex_config <worker_home> <api_key>
configure_codex_config() {
  local worker_home="$1" api_key="$2"
  local worker_user; worker_user=$(basename "$worker_home")
  local codex_dir="${worker_home}/.codex"
  mkdir -p "$codex_dir"

  # config.toml
  cat > "${codex_dir}/config.toml" << 'CODEX_TOML_EOF'
disable_response_storage = true
model = "gpt-5.4"
model_provider = "lingmiaoai"
model_reasoning_effort = "xhigh"
model_verbosity = "high"

[features]
web_search_request = true

[model_providers.lingmiaoai]
base_url = "https://api.nexus.lingmiaoai.com/v1"
name = "lingmiaoai"
requires_openai_auth = true
wire_api = "responses"
CODEX_TOML_EOF

  # auth.json
  cat > "${codex_dir}/auth.json" << 'CODEX_AUTH_EOF'
{
  "OPENAI_API_KEY": "${AIB_LINGMIAO_KEY}"
}
CODEX_AUTH_EOF

  chown -R "${worker_user}:${worker_user}" "$codex_dir"
  log OK "Codex 配置已写入: ${codex_dir}"
}

# 写入 Gemini CLI 配置
# 用法: configure_gemini_config <worker_home> <api_key>
configure_gemini_config() {
  local worker_home="$1" api_key="$2"
  local worker_user; worker_user=$(basename "$worker_home")
  local gemini_dir="${worker_home}/.gemini"
  mkdir -p "$gemini_dir"

  # .env
  cat > "${gemini_dir}/.env" << 'GEMINI_ENV_EOF'
GOOGLE_GEMINI_BASE_URL=https://api.nexus.lingmiaoai.com
GEMINI_API_KEY=${AIB_LINGMIAO_KEY}
GEMINI_MODEL=gemini-3-pro-preview
GEMINI_ENV_EOF

  # settings.json
  cat > "${gemini_dir}/settings.json" << 'GEMINI_SETTINGS_EOF'
{
  "ide": {
    "enabled": true
  },
  "security": {
    "auth": {
      "selectedType": "gemini-api-key"
    }
  }
}
GEMINI_SETTINGS_EOF

  chown -R "${worker_user}:${worker_user}" "$gemini_dir"
  log OK "Gemini 配置已写入: ${gemini_dir}"
}

# 一键配置所有 AI CLI
# 用法: configure_all_ai_cli <worker_home> <api_key>
configure_all_ai_cli() {
  local worker_home="$1" api_key="$2"
  configure_cc_config "$worker_home" "$api_key"
  configure_codex_config "$worker_home" "$api_key"
  configure_gemini_config "$worker_home" "$api_key"
}

install_lingmiao_ecosystem() {
  # 依赖检查: code-server
  if ! check_dependency "code_server" "code-server"; then
    MODULE_STATUS["lingmiao_eco"]="skip"
    return 0
  fi

  log INFO "配置灵妙插件生态 (用户: ${WORKER_USER})..."

  local worker_home
  worker_home=$(eval echo "~${WORKER_USER}")

  # 1. 安装灵妙插件到 code-server（以工作用户身份）
  local vsix_url="https://lingmiao-download.oss-cn-beijing.aliyuncs.com:443/install/lingmiao-ai-dev-helper-latest.vsix"
  local vsix_tmp="/tmp/lingmiao-ai-dev-helper-latest.vsix"
  curl -fsSL "$vsix_url" -o "$vsix_tmp"
  su - "$WORKER_USER" -c "code-server --install-extension '$vsix_tmp'"
  rm -f "$vsix_tmp"

  # 2. 安装其他扩展（以工作用户身份）
  su - "$WORKER_USER" -c "code-server --install-extension specstory.specstory-vscode" || true
  su - "$WORKER_USER" -c "code-server --install-extension ritwickdey.liveserver" || true
  su - "$WORKER_USER" -c "code-server --install-extension anthropic.claude-code" || true
  su - "$WORKER_USER" -c "code-server --install-extension openai.chatgpt" || true

  # 3. 写入 AI CLI 配置（CC + Codex + Gemini）— 工作用户 + root
  configure_all_ai_cli "$worker_home" "$LINGMIAO_KEY"
  if [ "$worker_home" != "/root" ]; then
    log INFO "同步 AI CLI 配置到 root 用户..."
    configure_all_ai_cli "/root" "$LINGMIAO_KEY"
  fi

  # 4. 初始化 ~/.claude git 仓库
  local claude_dir="${worker_home}/.claude"
  if [ -f "${claude_dir}/init-claude-repo.sh" ]; then
    su - "$WORKER_USER" -c "bash '${claude_dir}/init-claude-repo.sh'" || true
  fi

  # 5. 配置插件市场（以工作用户身份通过 claude CLI）
  if command -v claude &>/dev/null; then
    # 配置 CNB git credential 持久化（免后续输入 token）
    if [ -n "$CNB_TOKEN" ]; then
      local cred_file="${worker_home}/.git-credentials"
      # 追加 cnb.cool 凭证（不覆盖已有条目）
      local cnb_cred="https://git:${CNB_TOKEN}@cnb.cool"
      if ! grep -qF "cnb.cool" "$cred_file" 2>/dev/null; then
        echo "$cnb_cred" >> "$cred_file"
      fi
      chown "${WORKER_USER}:${WORKER_USER}" "$cred_file"
      chmod 600 "$cred_file"
      su - "$WORKER_USER" -c "git config --global credential.helper store" || true
      log OK "CNB git credential 已配置"
    fi

    local marketplaces=(
      "https://cnb.cool/lingmiaoai/lingmiao-marketplace.git"
      "https://github.com/anthropics/skills.git"
      "https://github.com/anthropics/claude-plugins-official.git"
      "https://github.com/Piebald-AI/claude-code-lsps.git"
      "https://github.com/nextlevelbuilder/ui-ux-pro-max-skill.git"
      "https://github.com/thedotmack/claude-mem.git"
    )
    for url in "${marketplaces[@]}"; do
      su - "$WORKER_USER" -c "claude plugin marketplace add '$url'" || true
    done

    # 安装插件
    local plugins=(
      "aib@lingmiaoai"
      "document-skills@anthropic-agent-skills"
      "pyright-lsp@claude-plugins-official"
      "typescript-lsp@claude-plugins-official"
      "frontend-design@claude-plugins-official"
      "ralph-loop@claude-plugins-official"
      "jdtls@claude-code-lsps"
      "vscode-langservers@claude-code-lsps"
      "ui-ux-pro-max@ui-ux-pro-max-skill"
      "claude-mem@thedotmack"
    )
    for plugin in "${plugins[@]}"; do
      su - "$WORKER_USER" -c "claude plugin install '$plugin'" || true
    done

    # 禁用不需要的插件
    su - "$WORKER_USER" -c "claude plugin disable 'example-skills@anthropic-agent-skills'" || true
  fi

  # 安装 Agent Browser（以工作用户身份）
  log INFO "安装 Agent Browser..."
  su - "$WORKER_USER" -c "npm install -g agent-browser@latest" || true
  su - "$WORKER_USER" -c "agent-browser install" || true

  # 安装 Bun 运行时 + 启动 claude-mem Worker
  log INFO "安装 Bun 运行时..."
  # 国内加速：从 npmmirror 安装 bun
  su - "$WORKER_USER" -c "npm install -g bun --registry https://registry.npmmirror.com/" || true

  local mem_dir="${worker_home}/.claude/plugins/cache/thedotmack/claude-mem"
  if [ -d "$mem_dir" ]; then
    local latest_ver
    latest_ver=$(ls -1 "$mem_dir" 2>/dev/null | tail -1)
    if [ -n "$latest_ver" ]; then
      local cli_script="${mem_dir}/${latest_ver}/scripts/worker-cli.js"
      if [ -f "$cli_script" ]; then
        log INFO "启动 claude-mem Worker..."
        su - "$WORKER_USER" -c "bun '$cli_script' start" || \
        su - "$WORKER_USER" -c "node '$cli_script' start" || true
      fi
    fi
  fi

  log OK "灵妙插件生态配置完成 (用户: ${WORKER_USER})"
}

# ===== 结果汇总 =====
print_summary() {
  echo ""
  echo -e "${BOLD}╔══════════════════════════════════════════════╗${NC}"
  echo -e "${BOLD}║              安装结果汇总                    ║${NC}"
  echo -e "${BOLD}╠══════════════════════════════════════════════╣${NC}"

  local names=("创建工作用户" "系统基础包" "系统代理配置" "nvm + Node.js" "pyenv + Python"
               "Docker" "code-server" "CLI 开发工具" "灵妙插件生态")
  local tags=("worker_user" "base_packages" "proxy_config" "nvm_node" "pyenv_python"
              "docker" "code_server" "cli_tools" "lingmiao_eco")

  for i in "${!tags[@]}"; do
    local tag="${tags[$i]}" name="${names[$i]}"
    if ! is_module_selected "$tag"; then
      continue  # 未选择的不显示
    fi
    local status="${MODULE_STATUS[$tag]:-skip}"
    case "$status" in
      pass) echo -e "  ${GREEN}✓${NC} $name" ;;
      fail) echo -e "  ${RED}✗${NC} $name (见日志)" ;;
      skip) echo -e "  ${YELLOW}⊘${NC} $name (跳过)" ;;
    esac
  done

  echo -e "${BOLD}╠══════════════════════════════════════════════╣${NC}"
  echo -e "  日志: $LOG_FILE"
  if [ -n "$WORKER_USER" ]; then
    echo -e "  ${YELLOW}提示: 请使用 su - ${WORKER_USER} 切换用户，或重新 SSH 登录${NC}"
    echo -e "  ${YELLOW}      所有工具已对全部用户可用 (node/python/claude 等)${NC}"
  else
    echo -e "  ${YELLOW}提示: 请执行 source ~/.bashrc 或重新登录${NC}"
  fi
  echo -e "${BOLD}╚══════════════════════════════════════════════╝${NC}"
}

# ===== 更新模式 =====
update_cli_packages() {
  log INFO "更新 npm 全局包..."

  export NVM_DIR="/opt/nvm"
  [ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"

  local cli_packages=(
    "@anthropic-ai/claude-code@latest"
    "@openai/codex@latest"
    "@google/gemini-cli@latest"
    "claude-config-switch@latest"
    "task-master-ai@latest"
    "claude-code-statusline@latest"
    "claude-code-templates@latest"
    "@fission-ai/openspec@latest"
    "acemcp-node@latest"
    "happy@latest"
  )
  local total=${#cli_packages[@]} idx=0
  for pkg in "${cli_packages[@]}"; do
    idx=$((idx + 1))
    log INFO "  [$idx/$total] npm install -g $pkg"
    npm install -g "$pkg" || true
  done

  log INFO "  [+] npm install -g typescript-language-server typescript"
  npm install -g typescript-language-server typescript || true

  log INFO "  [+] npm install -g @cometix/ccline"
  npm install -g @cometix/ccline || true

  chmod -R a+rX "$NVM_DIR"
  log OK "npm 全局包更新完成"
}

update_cli_tools_tgz() {
  log INFO "更新 @lingmiao/cli-tools..."

  export NVM_DIR="/opt/nvm"
  [ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"

  local cli_tgz_url="https://lingmiao-download.oss-cn-beijing.aliyuncs.com/cli-tools/lingmiao-cli-tools-latest.tgz"
  npm install -g "$cli_tgz_url" || true

  chmod -R a+rX "$NVM_DIR"
  ace-cli --version || true
  log OK "@lingmiao/cli-tools 更新完成"
}

update_marketplace_single() {
  local worker_user="$1" url="$2"
  local name
  name=$(basename "$url" .git)
  log INFO "  刷新市场: $name"
  su - "$worker_user" -c "claude plugin marketplace add '$url'" || true
}

update_plugin_single() {
  local worker_user="$1" plugin="$2"
  log INFO "  更新插件: $plugin"
  su - "$worker_user" -c "claude plugin install '$plugin'" || true
}

update_marketplaces_and_plugins() {
  local worker_user="$1" mode="$2"  # mode: all | select

  local marketplaces=(
    "https://cnb.cool/lingmiaoai/lingmiao-marketplace.git"
    "https://github.com/anthropics/skills.git"
    "https://github.com/anthropics/claude-plugins-official.git"
    "https://github.com/Piebald-AI/claude-code-lsps.git"
    "https://github.com/nextlevelbuilder/ui-ux-pro-max-skill.git"
    "https://github.com/thedotmack/claude-mem.git"
  )

  local plugins=(
    "aib@lingmiaoai"
    "document-skills@anthropic-agent-skills"
    "pyright-lsp@claude-plugins-official"
    "typescript-lsp@claude-plugins-official"
    "frontend-design@claude-plugins-official"
    "ralph-loop@claude-plugins-official"
    "jdtls@claude-code-lsps"
    "vscode-langservers@claude-code-lsps"
    "ui-ux-pro-max@ui-ux-pro-max-skill"
    "claude-mem@thedotmack"
  )

  if [ "$mode" = "all" ]; then
    log INFO "刷新所有插件市场..."
    for url in "${marketplaces[@]}"; do
      update_marketplace_single "$worker_user" "$url"
    done
    log INFO "更新所有插件..."
    for plugin in "${plugins[@]}"; do
      update_plugin_single "$worker_user" "$plugin"
    done
  else
    # 选择市场
    local market_args=()
    for url in "${marketplaces[@]}"; do
      local name; name=$(basename "$url" .git)
      market_args+=("$url" "$name" "OFF")
    done
    local selected_markets
    selected_markets=$(whiptail --checklist "选择要刷新的插件市场：" 20 70 ${#marketplaces[@]} \
      "${market_args[@]}" --title "更新市场" 3>&1 1>&2 2>&3) || selected_markets=""
    for url in $selected_markets; do
      url="${url//\"/}"
      update_marketplace_single "$worker_user" "$url"
    done

    # 选择插件
    local plugin_args=()
    for plugin in "${plugins[@]}"; do
      plugin_args+=("$plugin" "$plugin" "OFF")
    done
    local selected_plugins
    selected_plugins=$(whiptail --checklist "选择要更新的插件：" 20 70 ${#plugins[@]} \
      "${plugin_args[@]}" --title "更新插件" 3>&1 1>&2 2>&3) || selected_plugins=""
    for plugin in $selected_plugins; do
      plugin="${plugin//\"/}"
      update_plugin_single "$worker_user" "$plugin"
    done
  fi

  log OK "市场和插件更新完成"
}

run_update_mode() {
  log INFO "进入更新模式..."

  # 检测工作用户
  local worker_user
  worker_user=$(whiptail --inputbox "请输入工作用户名：" 10 60 "" \
    --title "更新模式" 3>&1 1>&2 2>&3) || { log WARN "用户取消"; exit 0; }

  if [ -z "$worker_user" ] || ! id "$worker_user" &>/dev/null; then
    log ERROR "用户 '$worker_user' 不存在"
    exit 1
  fi

  # 更新菜单
  local choices
  choices=$(whiptail --checklist "选择要更新的组件：" 18 65 5 \
    "npm_packages"   "npm 全局包 (Claude/Codex/Gemini...)" ON \
    "cli_tools_tgz"  "@lingmiao/cli-tools (tgz)" ON \
    "markets_all"    "所有插件市场 + 所有插件" OFF \
    "markets_select" "选择性更新市场/插件" OFF \
    --title "更新模式" 3>&1 1>&2 2>&3) || { log WARN "用户取消"; exit 0; }

  for choice in $choices; do
    choice="${choice//\"/}"
    case "$choice" in
      npm_packages)   update_cli_packages ;;
      cli_tools_tgz)  update_cli_tools_tgz ;;
      markets_all)    update_marketplaces_and_plugins "$worker_user" "all" ;;
      markets_select) update_marketplaces_and_plugins "$worker_user" "select" ;;
    esac
  done

  log OK "更新完成"
}

# ===== 状态总览 =====
run_status_quick() {
  detect_installed

  echo -e "\n${BOLD}═══ 灵妙牛马机 · 状态总览 ═══${NC}\n"

  # 系统信息
  echo -e "${BOLD}系统信息:${NC}"
  echo "  系统: $OS_NAME ($OS_ARCH)"
  echo "  内存: $OS_MEM / 磁盘: $OS_DISK"
  echo ""

  # 组件版本
  echo -e "${BOLD}组件版本:${NC}"
  local cmds=("node:-v" "python3:--version" "claude:--version" "code-server:--version" "ace-cli:--version")
  for entry in "${cmds[@]}"; do
    local cmd="${entry%%:*}" flag="${entry##*:}"
    if command -v "$cmd" &>/dev/null; then
      local ver; ver=$($cmd $flag 2>&1 | head -1)
      echo -e "  ${GREEN}✓${NC} $cmd: $ver"
    else
      echo -e "  ${RED}✗${NC} $cmd: 未安装"
    fi
  done

  # 容器运行时
  if command -v docker &>/dev/null; then
    echo -e "  ${GREEN}✓${NC} docker: $(docker --version 2>&1 | head -1)"
  elif command -v podman &>/dev/null; then
    echo -e "  ${GREEN}✓${NC} podman: $(podman --version 2>&1 | head -1)"
  else
    echo -e "  ${RED}✗${NC} docker/podman: 未安装"
  fi
  echo ""

  # 服务状态
  echo -e "${BOLD}服务状态:${NC}"
  local services=("clash" "docker")
  local worker_user
  worker_user=$(awk -F: '$3 >= 1000 && $1 != "nobody" {print $1; exit}' /etc/passwd 2>/dev/null)
  if [ -n "$worker_user" ]; then
    services+=("code-server@${worker_user}")
  fi
  for svc in "${services[@]}"; do
    if systemctl is-active --quiet "$svc" 2>/dev/null; then
      echo -e "  ${GREEN}●${NC} $svc: 运行中"
    elif systemctl is-enabled --quiet "$svc" 2>/dev/null; then
      echo -e "  ${YELLOW}○${NC} $svc: 已停止（开机自启）"
    else
      echo -e "  ${RED}✗${NC} $svc: 未配置"
    fi
  done
  echo ""

  # 工作用户
  if [ -n "$worker_user" ]; then
    local worker_home; worker_home=$(eval echo "~${worker_user}")
    echo -e "${BOLD}工作用户:${NC} $worker_user"
    [ -f "${worker_home}/.claude/settings.json" ] && echo "  settings.json: 已配置" || echo "  settings.json: 缺失"
    [ -f "${worker_home}/.claude/apiConfigs.json" ] && echo "  apiConfigs.json: 已配置" || echo "  apiConfigs.json: 缺失"
  fi
  echo ""
}

# ===== 凭证管理 =====
manage_credentials() {
  local worker_user
  worker_user=$(whiptail --inputbox "请输入工作用户名：" 10 60 "" \
    --title "凭证管理" 3>&1 1>&2 2>&3) || return
  if [ -z "$worker_user" ] || ! id "$worker_user" &>/dev/null; then
    log ERROR "用户 '$worker_user' 不存在"; return 1
  fi

  local worker_home; worker_home=$(eval echo "~${worker_user}")

  local choice
  choice=$(whiptail --menu "选择要修改的凭证：" 16 55 4 \
    "apikey"     "灵妙动态路由 Key" \
    "codeserver" "code-server 访问密码" \
    "cnb"        "CNB (cnb.cool) Token" \
    "back"       "返回" \
    --title "凭证管理" 3>&1 1>&2 2>&3) || return

  case "$choice" in
    apikey)
      local new_key
      new_key=$(whiptail --inputbox "请输入新的灵妙动态路由 Key：\n\n将同时更新 CC/Codex/Gemini 的配置。" 12 60 "" \
        --title "修改 API Key" 3>&1 1>&2 2>&3) || return
      if [ -n "$new_key" ]; then
        # CC: apiConfigs.json + settings.json
        local conf="${worker_home}/.claude/apiConfigs.json"
        [ -f "$conf" ] && sed -i "s/\"apiKey\": \"[^\"]*\"/\"apiKey\": \"${new_key}\"/" "$conf"
        local settings="${worker_home}/.claude/settings.json"
        [ -f "$settings" ] && sed -i "s/\"ANTHROPIC_API_KEY\": \"[^\"]*\"/\"ANTHROPIC_API_KEY\": \"${new_key}\"/" "$settings"
        # Codex: auth.json
        local codex_auth="${worker_home}/.codex/auth.json"
        [ -f "$codex_auth" ] && sed -i "s/\"OPENAI_API_KEY\": \"[^\"]*\"/\"OPENAI_API_KEY\": \"${new_key}\"/" "$codex_auth"
        # Gemini: .env
        local gemini_env="${worker_home}/.gemini/.env"
        [ -f "$gemini_env" ] && sed -i "s/^GEMINI_API_KEY=.*/GEMINI_API_KEY=${new_key}/" "$gemini_env"
        log OK "API Key 已更新 (CC + Codex + Gemini)"
      fi
      ;;
    codeserver)
      local new_pass
      new_pass=$(whiptail --passwordbox "请输入新的 code-server 密码：" 10 60 "" \
        --title "修改密码" 3>&1 1>&2 2>&3) || return
      if [ -n "$new_pass" ]; then
        local config_file="${worker_home}/.config/code-server/config.yaml"
        if [ -f "$config_file" ]; then
          sed -i "s/^password: .*/password: ${new_pass}/" "$config_file"
          systemctl restart "code-server@${worker_user}" || true
          log OK "code-server 密码已更新并重启服务"
        else
          log ERROR "配置文件不存在: $config_file"
        fi
      fi
      ;;
    cnb)
      local new_token
      new_token=$(whiptail --inputbox "请输入新的 CNB Token：" 10 60 "" \
        --title "修改 CNB Token" 3>&1 1>&2 2>&3) || return
      if [ -n "$new_token" ]; then
        local cred_file="${worker_home}/.git-credentials"
        sed -i '/cnb\.cool/d' "$cred_file" 2>/dev/null
        echo "https://git:${new_token}@cnb.cool" >> "$cred_file"
        chown "${worker_user}:${worker_user}" "$cred_file"
        chmod 600 "$cred_file"
        log OK "CNB Token 已更新"
      fi
      ;;
  esac
}

# ===== AI CLI 配置管理 =====
manage_ai_cli_config() {
  local worker_user
  worker_user=$(whiptail --inputbox "请输入工作用户名：" 10 60 "" \
    --title "AI CLI 配置" 3>&1 1>&2 2>&3) || return
  if [ -z "$worker_user" ] || ! id "$worker_user" &>/dev/null; then
    log ERROR "用户 '$worker_user' 不存在"; return 1
  fi

  local worker_home; worker_home=$(eval echo "~${worker_user}")

  local api_key
  api_key=$(whiptail --inputbox "请输入灵妙动态路由 Key：\n\n三个工具共用同一个 Key。" 12 60 "" \
    --title "AI CLI 配置" 3>&1 1>&2 2>&3) || return
  if [ -z "$api_key" ]; then
    log ERROR "API Key 不能为空"; return 1
  fi

  local selected
  selected=$(whiptail --checklist "选择要配置的 AI CLI 工具：" 14 60 3 \
    "cc"     "Claude Code (~/.claude/)" ON \
    "codex"  "Codex (~/.codex/)" ON \
    "gemini" "Gemini CLI (~/.gemini/)" ON \
    --title "AI CLI 配置" 3>&1 1>&2 2>&3) || return

  for tool in $selected; do
    tool="${tool//\"/}"
    case "$tool" in
      cc)     configure_cc_config "$worker_home" "$api_key" ;;
      codex)  configure_codex_config "$worker_home" "$api_key" ;;
      gemini) configure_gemini_config "$worker_home" "$api_key" ;;
    esac
    # 同步到 root
    if [ "$worker_home" != "/root" ]; then
      case "$tool" in
        cc)     configure_cc_config "/root" "$api_key" ;;
        codex)  configure_codex_config "/root" "$api_key" ;;
        gemini) configure_gemini_config "/root" "$api_key" ;;
      esac
    fi
  done

  log OK "AI CLI 配置完成 (用户: ${worker_user} + root)"
}

# ===== 模块重装 =====
manage_reinstall() {
  collect_worker_user
  detect_installed

  local result
  result=$(whiptail --checklist "选择要重装的模块：" 22 70 9 \
    "worker_user"   "创建工作用户" OFF \
    "base_packages" "系统基础包" OFF \
    "proxy_config"  "系统代理配置 (Clash)" OFF \
    "nvm_node"      "nvm + Node.js" OFF \
    "pyenv_python"  "pyenv + Python" OFF \
    "docker"        "Docker/Podman" OFF \
    "code_server"   "code-server" OFF \
    "cli_tools"     "CLI 开发工具" OFF \
    "lingmiao_eco"  "灵妙插件生态" OFF \
    --title "模块重装" 3>&1 1>&2 2>&3) || return

  MODULES=()
  for mod in $result; do
    mod="${mod//\"/}"
    MODULES+=("$mod")
  done

  if [ ${#MODULES[@]} -eq 0 ]; then
    log WARN "未选择任何模块"; return
  fi

  collect_credentials_for_modules

  TOTAL_STEPS=${#MODULES[@]}
  CURRENT_STEP=0

  run_module "worker_user"  "创建工作用户"    create_worker_user
  run_module "base_packages" "系统基础包"     install_base_packages
  run_module "proxy_config"  "系统代理配置"   install_proxy_config
  run_module "nvm_node"      "nvm + Node.js"  install_nvm_node
  run_module "pyenv_python"  "pyenv + Python"  install_pyenv_python
  run_module "docker"        "Docker"          install_docker
  run_module "code_server"   "code-server"     install_code_server
  run_module "cli_tools"     "CLI 开发工具"    install_cli_tools
  run_module "lingmiao_eco"  "灵妙插件生态"    install_lingmiao_ecosystem

  print_summary
}

# ===== AI CLI 进程管理 =====
AI_PROC_PATTERN="claude|happy|codex|gemini"

# 列出 AI CLI 进程（输出: PID USER %CPU %MEM COMMAND）
list_ai_processes() {
  ps aux | grep -E "$AI_PROC_PATTERN" | grep -v -E "grep|setup-worker|/usr/local/bin/aib" | awk '{
    cmd = ""
    for (i=11; i<=NF; i++) cmd = cmd (i>11?" ":"") $i
    if (length(cmd) > 60) cmd = substr(cmd, 1, 57) "..."
    printf "%-8s %-10s %-5s %-5s %s\n", $2, $1, $3, $4, cmd
  }'
}

# CLI: aib ps — 列出进程
run_ps() {
  local procs
  procs=$(list_ai_processes)
  if [ -z "$procs" ]; then
    log INFO "未发现 AI CLI 进程 (claude/happy/codex/gemini)"
    return 0
  fi
  printf "${CYAN}%-8s %-10s %-5s %-5s %s${NC}\n" "PID" "USER" "CPU%" "MEM%" "COMMAND"
  echo "────────────────────────────────────────────────────────────"
  echo "$procs"
}

# CLI: aib kill <PID...> — 终止指定进程
run_kill() {
  if [ $# -eq 0 ]; then
    log ERROR "用法: aib kill <PID> [PID...]"
    return 1
  fi
  for pid in "$@"; do
    if kill -0 "$pid" 2>/dev/null; then
      kill "$pid"
      log OK "已发送 SIGTERM → PID $pid"
    else
      log WARN "PID $pid 不存在或无权限"
    fi
  done
}

# CLI: aib kill-all — 终止所有 AI CLI 进程
run_kill_all() {
  local pids
  pids=$(list_ai_processes | awk '{print $1}')
  if [ -z "$pids" ]; then
    log INFO "未发现 AI CLI 进程"
    return 0
  fi
  local count
  count=$(echo "$pids" | wc -l | tr -d ' ')
  if [ "${1:-}" != "--force" ]; then
    echo -e "${YELLOW}即将终止 ${count} 个 AI CLI 进程:${NC}"
    list_ai_processes
    read -rp "确认终止？[y/N] " confirm
    [[ "$confirm" =~ ^[yY]$ ]] || { log INFO "已取消"; return 0; }
  fi
  echo "$pids" | xargs kill 2>/dev/null
  log OK "已发送 SIGTERM → ${count} 个进程"
}

# whiptail 交互式进程管理
manage_ai_processes() {
  local procs
  procs=$(list_ai_processes)
  if [ -z "$procs" ]; then
    whiptail --msgbox "未发现 AI CLI 进程 (claude/happy/codex/gemini)" 8 50
    return 0
  fi

  # 构建 checklist 参数: tag=PID, item=命令摘要, status=OFF
  local items=()
  while IFS= read -r line; do
    local pid user cpu mem cmd
    pid=$(echo "$line" | awk '{print $1}')
    user=$(echo "$line" | awk '{print $2}')
    cmd=$(echo "$line" | awk '{for(i=5;i<=NF;i++) printf "%s ", $i; print ""}' | sed 's/ *$//')
    items+=("$pid" "${user} | ${cmd}" "OFF")
  done <<< "$procs"

  local selected
  selected=$(whiptail --checklist "选择要终止的进程（空格勾选）" 20 70 10 \
    "${items[@]}" \
    --title "AI CLI 进程管理" 3>&1 1>&2 2>&3) || return 0

  if [ -z "$selected" ]; then
    return 0
  fi

  # whiptail checklist 输出格式: "pid1" "pid2" ...
  local pids
  pids=$(echo "$selected" | tr -d '"')
  local count
  count=$(echo "$pids" | wc -w | tr -d ' ')

  for pid in $pids; do
    if kill -0 "$pid" 2>/dev/null; then
      kill "$pid"
      log OK "已终止 PID $pid"
    else
      log WARN "PID $pid 已不存在"
    fi
  done
  log OK "共处理 ${count} 个进程"
  echo "按回车返回..."; read -r
}

# ===== 管理模式 =====
run_manage_mode() {
  while true; do
    local choice
    choice=$(whiptail --menu "系统管理" 20 60 6 \
      "status"      "状态总览 — 版本/运行状态/磁盘" \
      "credentials" "凭证管理 — API Key/密码/Token" \
      "ai_config"   "AI CLI 配置 — CC/Codex/Gemini 配置写入" \
      "processes"   "进程管理 — 查看/终止 AI CLI 进程" \
      "reinstall"   "模块重装 — 选择性重装某个模块" \
      "back"        "返回主菜单" \
      --title "系统管理" 3>&1 1>&2 2>&3) || break

    case "$choice" in
      status)      run_status_quick; echo "按回车返回..."; read -r ;;
      credentials) manage_credentials ;;
      ai_config)   manage_ai_cli_config ;;
      processes)   manage_ai_processes ;;
      reinstall)   manage_reinstall ;;
      back)        break ;;
    esac
  done
}

# ===== 自注册为系统命令 =====
register_as_system_command() {
  local target="/usr/local/bin/aib"

  # 如果已经是从 aib 运行的，跳过
  if [ "$(readlink -f "$0" 2>/dev/null)" = "$target" ]; then
    return
  fi

  local source_file=""
  if [ -f "$0" ]; then
    source_file="$0"
  elif [ -f "/tmp/setup-worker.sh" ]; then
    source_file="/tmp/setup-worker.sh"
  fi

  if [ -n "$source_file" ]; then
    cp "$source_file" "$target" && chmod +x "$target"
    log OK "已安装系统命令: aib（后续可直接运行 aib）"
  fi
}

# ===== 安装模式 =====
run_install_mode() {
  print_banner
  log INFO "脚本启动 v${VERSION}"

  collect_worker_user
  detect_installed
  show_env_summary
  show_module_checklist
  collect_credentials_for_modules
  confirm_installation

  TOTAL_STEPS=${#MODULES[@]}
  CURRENT_STEP=0

  run_module "worker_user"  "创建工作用户"    create_worker_user
  run_module "base_packages" "系统基础包"     install_base_packages
  run_module "proxy_config"  "系统代理配置"   install_proxy_config
  run_module "nvm_node"      "nvm + Node.js"  install_nvm_node
  run_module "pyenv_python"  "pyenv + Python"  install_pyenv_python
  run_module "docker"        "Docker"          install_docker
  run_module "code_server"   "code-server"     install_code_server
  run_module "cli_tools"     "CLI 开发工具"    install_cli_tools
  run_module "lingmiao_eco"  "灵妙插件生态"    install_lingmiao_ecosystem

  print_summary
  log INFO "脚本执行完毕"
}

# ===== 更新模式入口 =====
run_update_mode_entry() {
  print_banner
  log INFO "脚本启动 v${VERSION} (更新模式)"
  run_update_mode
}

# ===== 主菜单 =====
show_main_menu() {
  while true; do
    local choice
    choice=$(whiptail --menu "灵妙牛马机 · 管理控制台 v${VERSION}" 18 55 5 \
      "install"     "全新安装 — 首次环境配置向导" \
      "update"      "更新组件 — npm包/tgz/市场/插件" \
      "manage"      "系统管理 — 状态/凭证/重装" \
      "self-update" "更新 aib — 从云端拉取最新版本" \
      "exit"        "退出" \
      --title "主菜单" 3>&1 1>&2 2>&3) || break

    case "$choice" in
      install)     run_install_mode; break ;;
      update)      run_update_mode_entry; break ;;
      manage)      run_manage_mode ;;
      self-update) run_self_update; echo "按回车返回..."; read -r ;;
      exit)        break ;;
    esac
  done
}

# ===== 主函数 =====

# 自更新：从 OSS 拉取最新脚本覆盖自身
run_self_update() {
  local script_url="https://lingmiao-download.oss-cn-beijing.aliyuncs.com/scripts/setup-worker.sh"
  local target="/usr/local/bin/aib"
  local tmp_file="/tmp/setup-worker-update.sh"

  log INFO "当前版本: ${VERSION}"
  log INFO "正在从 OSS 拉取最新脚本..."
  if curl -fsSL "$script_url" -o "$tmp_file"; then
    # 简单校验：文件不能太小
    local size; size=$(wc -c < "$tmp_file")
    if [ "$size" -lt 1000 ]; then
      log ERROR "下载的文件异常（${size} 字节），中止更新"
      rm -f "$tmp_file"
      return 1
    fi

    # 语法检查
    if ! bash -n "$tmp_file" 2>/dev/null; then
      log ERROR "下载的脚本语法错误，中止更新"
      rm -f "$tmp_file"
      return 1
    fi

    # 提取远程版本号
    local remote_version
    remote_version=$(grep -m1 '^VERSION=' "$tmp_file" | cut -d'"' -f2)

    if [ "$remote_version" = "$VERSION" ]; then
      log OK "已是最新版本 (${VERSION})"
      rm -f "$tmp_file"
      return 0
    fi

    cp "$tmp_file" "$target" && chmod +x "$target"
    rm -f "$tmp_file"
    log OK "aib 已更新: ${VERSION} → ${remote_version}"

    # 自更新后必须 exec 重启，否则 bash 会从被覆盖文件的旧字节偏移继续读取，导致语法错误
    if [ "$(readlink -f "$0" 2>/dev/null)" = "$target" ] || [ "$0" = "$target" ]; then
      log INFO "正在重启 aib..."
      exec "$target" "${ORIGINAL_ARGS[@]}"
    fi
  else
    log ERROR "下载失败，请检查网络连接"
    return 1
  fi
}

main() {
  # 必须以 root 运行
  if [ "$(id -u)" -ne 0 ]; then
    echo -e "${RED}请以 root 用户运行此脚本${NC}"
    echo "  sudo bash $0"
    exit 1
  fi

  detect_os
  ensure_whiptail
  register_as_system_command

  case "${1:-}" in
    install)                run_install_mode ;;
    auto)                   AUTO_MODE=true; run_install_mode ;;
    update|-u|--update)     run_update_mode_entry ;;
    manage)                 run_manage_mode ;;
    status)                 run_status_quick ;;
    self-update|selfupdate) run_self_update ;;
    ps)                     run_ps ;;
    kill)                   shift; run_kill "$@" ;;
    kill-all)               shift; run_kill_all "$@" ;;
    *)
      # 如果配置了自动模式且无参数，直接进入安装模式
      if [ "$AUTO_MODE" = true ]; then
        run_install_mode
      else
        show_main_menu
      fi
      ;;
  esac
}

main "$@"

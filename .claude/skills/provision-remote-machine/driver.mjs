#!/usr/bin/env node
// 远程裸机 provisioning driver（调试工具，不是产品功能）
//
// 为什么是脚本而不是 APP 功能：灵妙对远程机器的角色是「客户端」，
// 远程卡片只存 CloudCLI 服务的 http 地址 + 应用账号，没有 SSH 通道。
// 给 APP 加 SSH 编排要带上凭据存储、host key 校验、多发行版命令矩阵、
// 半装状态恢复——而这些只在「我自己加机器」时才用一次。所以放这里。
//
// 用法见同目录 SKILL.md。所有子命令都幂等，可重复跑。

import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const MIN_NODE_MAJOR = 22;
const DEFAULT_BASE_URL = "https://api.nexus.lingmiaoai.com";

// 发行版分支：apt（Debian/Ubuntu）与 dnf（RHEL 系，含 TencentOS / CentOS /
// Alma / Rocky）。**不按 /etc/os-release 的 ID 枚举发行版**——TencentOS 的
// ID 是 `tencentos`、PLATFORM_ID 是 `platform:tl4`，任何白名单都会漏掉下一个
// 厂商 OS。改为探测 `command -v dnf|apt-get` 这个真正决定命令形状的事实。
//
// RHEL 侧走 NodeSource 的 `rpm.nodesource.com/setup_N.x`（nodistro 布局，
// 已在 TencentOS 4 x86_64 实测配置成功）。**不要用发行版自带的 nodejs**：
// TencentOS 4 的 AppStream 只有 nodejs 20，不满足 22+，而 `dnf module` 在
// tl4 上根本没有 nodejs 模块流（`No matching Modules to list`），所以
// `dnf module enable nodejs:22` 这条 RHEL8 的老路子在这里是死的。
const PKG = {
  apt: {
    probe: "apt-get",
    refresh: "apt-get update -qq",
    install: (pkgs) => `apt-get install -y -qq ${pkgs.join(" ")}`,
    base: ["curl", "ca-certificates", "gnupg", "git"],
    nodeRepo: (maj) => `curl -fsSL https://deb.nodesource.com/setup_${maj}.x | %S%-E bash - >/dev/null`,
    nodePkg: ["nodejs"],
    pyLsp: ["python3-pylsp"],
  },
  dnf: {
    probe: "dnf",
    // RHEL 侧不需要单独 refresh：setup_N.x 自己会 makecache，而
    // `dnf install` 本来就会按需刷新元数据。多跑一次 `dnf makecache` 在
    // 境内机器上是十几秒的纯浪费。
    refresh: "true",
    install: (pkgs) => `dnf install -y -q ${pkgs.join(" ")}`,
    // gnupg2 而非 gnupg（RHEL 系的包名）；tar/which 是 claude 原生安装脚本
    // 和 npm 全局包的隐含依赖，最小镜像里不一定有。
    base: ["curl", "ca-certificates", "gnupg2", "git", "tar", "which"],
    nodeRepo: (maj) => `curl -fsSL https://rpm.nodesource.com/setup_${maj}.x | %S%-E bash - >/dev/null`,
    nodePkg: ["nodejs"],
    pyLsp: ["python3-pylsp"],
  },
};

// 远端脚本里内联的包管理器分支：同一段脚本要同时能在两种机器上跑，
// 所以分支在 shell 里做，而不是在本机按 probe 结果拼——probe 与 install
// 之间隔着一次 SSH，让 install 依赖上一次探测结果会多一个失效窗口。
function pkgShellPrelude(S) {
  const apt = PKG.apt;
  const dnf = PKG.dnf;
  const sub = (tpl) => tpl.replace(/%S%/g, S);
  return `
if command -v dnf >/dev/null 2>&1; then
  LM_PM=dnf
  lm_refresh() { ${dnf.refresh}; }
  lm_install() { ${S}dnf install -y -q "$@"; }
  lm_base_pkgs="${dnf.base.join(" ")}"
  lm_node_repo() { ${sub(dnf.nodeRepo(MIN_NODE_MAJOR))}; }
  lm_pylsp_pkg="${dnf.pyLsp.join(" ")}"
elif command -v apt-get >/dev/null 2>&1; then
  LM_PM=apt
  lm_refresh() { ${S}${apt.refresh}; }
  lm_install() { ${S}apt-get install -y -qq "$@"; }
  lm_base_pkgs="${apt.base.join(" ")}"
  lm_node_repo() { ${sub(apt.nodeRepo(MIN_NODE_MAJOR))}; }
  lm_pylsp_pkg="${apt.pyLsp.join(" ")}"
else
  echo "LM_FATAL=no supported package manager (need dnf or apt-get)" >&2
  exit 90
fi
echo "LM_PM=$LM_PM"
`;
}

// 插件清单：marketplace 全是 git URL，所以远端不需要本机任何文件。
// context-mode 已并入 aib，本机 settings.json 里那条 enabledPlugins 是死条目。
// 下面这几组清单的**权威产地是 `src-tauri/src/lingmiao_init.rs`**
// （`MARKETPLACES` / `INSTALL_PLUGINS` / `DISABLE_PLUGINS` / `NPM_PACKAGES`），
// 不是本机 `~/.claude/settings.json` 的 enabledPlugins。
//
// 曾按后者凭记忆抄过一遍，结果插件虽然碰巧对上，却漏掉了灵妙完整初始化
// 清单里的另一半（bun / agent-browser / rtk / lsp / codex），而且 claude
// 装成了 npm 版——`lingmiao_init.rs:40` 明确写着「不再走 npm，改由官方
// 原生安装脚本」。所以这里逐条对齐那个文件，改动它时这边要跟。
//
// `needsToken` 的那条必须把 token 内嵌进 URL：claude 调 git 时带
// `-c core.askPass=` 并禁用 terminal prompts，靠 ~/.git-credentials +
// credential.helper store 会直接报 `could not read Username for
// 'https://cnb.cool': terminal prompts disabled`——而 marketplace add
// 的退出码仍是 0。
const MARKETPLACES = [
  ["lingmiaoai", "https://cnb.cool/lingmiaoai/lingmiao-marketplace.git", { needsToken: true }],
  ["anthropic-agent-skills", "https://github.com/anthropics/skills.git"],
  ["claude-plugins-official", "https://github.com/anthropics/claude-plugins-official.git"],
  ["claude-code-lsps", "https://github.com/Piebald-AI/claude-code-lsps.git"],
  ["openai-codex", "https://github.com/openai/codex-plugin-cc.git"],
];

// lingmiao_init.rs::DISABLE_PLUGINS
const DISABLE_PLUGINS = ["example-skills@anthropic-agent-skills"];

// lingmiao_init.rs::NPM_PACKAGES（happy 已随 HAPPY_ENABLED 下线，保持注释状态）
const NPM_PACKAGES = ["@openai/codex"];

// cnb.cool 要 `token:<git_token>` 两段，**用户名字面量就是 "token"**。
// 只放 token 一段（`https://<tok>@cnb.cool/...`）会得到
// `remote: token:` + `repository not found`——看起来像仓库不存在，
// 实际是认证没过。本机 settings.json 里那条 URL 就是这个形状。
const CNB_GIT_USER = "token";

function marketplaceUrl(url, meta, gitToken) {
  if (!meta?.needsToken || !gitToken) return url;
  return url.replace("https://", `https://${CNB_GIT_USER}:${encodeURIComponent(gitToken)}@`);
}
// lingmiao_init.rs::INSTALL_PLUGINS（顺序一致）
const PLUGINS = [
  "aib@lingmiaoai",
  "document-skills@anthropic-agent-skills",
  "pyright-lsp@claude-plugins-official",
  "typescript-lsp@claude-plugins-official",
  "codex@openai-codex",
];

// ---------- 参数 ----------

function parseArgs(argv) {
  const cmd = argv[0];
  const opts = {};
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const eq = a.indexOf("=");
    if (eq > 0) opts[a.slice(2, eq)] = a.slice(eq + 1);
    else opts[a.slice(2)] = argv[++i] ?? "true";
  }
  return { cmd, opts };
}

function requireHost(opts) {
  if (!opts.host) die("缺少 --host");
  return {
    host: opts.host,
    port: opts.port ?? "22",
    user: opts.user ?? "root",
    // 密码走环境变量，不进命令行（ps 可见 + shell history）
    password: process.env.LM_SSH_PASSWORD ?? "",
    sudoPassword: process.env.LM_SUDO_PASSWORD ?? process.env.LM_SSH_PASSWORD ?? "",
    key: opts.key ?? "",
  };
}

function die(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

// ---------- SSH ----------

// known_hosts 单独一份：TOFU 存这里，不污染用户的 ~/.ssh/known_hosts，
// 也不用 StrictHostKeyChecking=no（那等于把 api_key 投给任何中间人）。
const KNOWN_HOSTS = join(homedir(), ".lingmiao", "provision-known-hosts");

function sshArgs(t, { tty = false } = {}) {
  const a = [
    "-o", `UserKnownHostsFile=${KNOWN_HOSTS}`,
    "-o", "StrictHostKeyChecking=accept-new",
    "-o", "ConnectTimeout=10",
    "-p", String(t.port),
  ];
  if (t.key) a.push("-i", t.key);
  if (tty) a.push("-tt");
  a.push(`${t.user}@${t.host}`);
  return a;
}

function run(cmd, args, { input, env, quiet } = {}) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { env: { ...process.env, ...env } });
    let out = "", err = "";
    p.stdout.on("data", (d) => {
      out += d;
      if (!quiet) process.stdout.write(d);
    });
    p.stderr.on("data", (d) => {
      err += d;
      if (!quiet) process.stderr.write(d);
    });
    if (input !== undefined) p.stdin.end(input);
    p.on("close", (code) => resolve({ code, out, err }));
    p.on("error", (e) => resolve({ code: -1, out, err: String(e) }));
  });
}

// 远端执行。脚本经 stdin 喂给 `bash -s`，不拼进命令行——
// 避免引号地狱，也让多行脚本里的反引号不被本地 shell 解释，
// 更关键的是 token / 密码不会出现在远端的 ps 和 shell history 里。
//
// 密码认证偶发 `Permission denied (publickey,password)` 而密码是对的
// （实测在连续调用时出现，重试即过）。所以 exit 255 + 认证文案要重试。
async function remote(t, script, { quiet, _retry = 0 } = {}) {
  const base = sshArgs(t);
  const r = t.password && !t.key
    ? await run("sshpass", ["-e", "ssh", ...base, "bash -s"], {
        input: script,
        env: { SSHPASS: t.password },
        quiet,
      })
    : await run("ssh", [...base, "bash -s"], { input: script, quiet });

  const transient = r.code === 255 && /Permission denied|Connection closed|kex_exchange/i.test(r.err + r.out);
  if (transient && _retry < 2) {
    if (!quiet) console.error(`  (SSH 瞬时失败，重试 ${_retry + 1}/2)`);
    await new Promise((s) => setTimeout(s, 1500));
    return remote(t, script, { quiet, _retry: _retry + 1 });
  }
  return r;
}

// sudo 一律走 `-A` + SUDO_ASKPASS，绝不用 `-S`。
//
// 为什么：`-S` 从 stdin 读密码，而 stdin 已经被 `bash -s` 的脚本占用。
// 更坏的是它和管道不兼容——`curl ... | echo "$PW" | sudo -S bash -` 里
// echo 会吃掉 curl 的输出，sudo 拿到密码、bash 拿到密码当命令执行，
// 报的是 `testpass123: command not found`（exit 127），跟权限毫无关系。
// askpass 不碰 stdin，所以管道、heredoc、多行脚本全都安全。
function sudoPrefix(t) {
  return t.sudoPassword ? "sudo -A " : "sudo ";
}

// askpass 脚本从环境变量读密码：sudo 执行 helper 时仍是调用用户的环境，
// env_reset 只影响被 sudo 执行的目标命令，不影响 helper。
function withSudoEnv(t, script) {
  if (!t.sudoPassword) return script;
  return [
    `export LM_SUDO_PW=${shq(t.sudoPassword)}`,
    `mkdir -p ~/.lm-provision && chmod 700 ~/.lm-provision`,
    `printf '#!/bin/sh\\nprintf %%s "$LM_SUDO_PW"\\n' > ~/.lm-provision/askpass`,
    `chmod 700 ~/.lm-provision/askpass`,
    `export SUDO_ASKPASS="$HOME/.lm-provision/askpass"`,
    script,
  ].join("\n");
}

function shq(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

// ---------- 本机凭据 ----------

// 三个参数的单一真相源是 ~/.lingmiao/lingmiao.json（common_config.rs:29
// 的 LingmiaoCredentials）——不是 app_settings，也不是 ~/.claude/settings.json。
async function loadCreds() {
  const p = join(homedir(), ".lingmiao", "lingmiao.json");
  let raw;
  try {
    raw = await readFile(p, "utf8");
  } catch {
    die(`读不到 ${p}（灵妙里还没配过 api_key？）`);
  }
  const c = JSON.parse(raw);
  if (!c.api_key) die("lingmiao.json 里 api_key 为空");
  return { apiKey: c.api_key, serial: c.serial ?? "", gitToken: c.git_token ?? "" };
}

// BASE_URL 跟 check_model_available（app_settings.rs:717）同一个读法：
// ~/.claude/settings.json 的 env，缺省回落灵妙网关。
//
// 模型三项必须跟着一起带（曾漏掉，代价见下）：灵妙网关的 /v1/models 里
// **没有** claude-* 系列，本机能用是因为 settings.json 把 sonnet/haiku 档
// 映射到了网关真有的模型。漏掉映射 + 自己写死 `model: "sonnet"`，远端就会
// 去请求一个网关不认识的模型，而网关回的是 `503 No available providers`
// ——措辞像网关故障，实际是「该模型无 provider」。这个误导性错误让人
// 把配置 bug 当成服务端故障。所以读本机实际值，不要自己编默认值。
const MODEL_KEYS = ["ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL"];

async function localClaudeConfig() {
  let s = {};
  try {
    s = JSON.parse(await readFile(join(homedir(), ".claude", "settings.json"), "utf8"));
  } catch {
    /* 没有本机配置就只能回落默认网关，模型项留空 */
  }
  const env = {};
  for (const k of MODEL_KEYS) if (s?.env?.[k]) env[k] = s.env[k];
  return {
    baseUrl: s?.env?.ANTHROPIC_BASE_URL || DEFAULT_BASE_URL,
    modelEnv: env,
    model: s?.model || "",
  };
}

// ---------- 子命令 ----------

async function cmdProbe(t) {
  const script = `
set -u
echo "LM_OS=$( (. /etc/os-release 2>/dev/null && echo "$ID $VERSION_ID") || uname -s )"
echo "LM_ARCH=$(uname -m)"
# 报包管理器而不是只报 OS：命令形状由前者决定，而厂商 OS 的 ID 五花八门
echo "LM_PM=$(command -v dnf >/dev/null 2>&1 && echo dnf || (command -v apt-get >/dev/null 2>&1 && echo apt || echo unsupported))"
echo "LM_GIT=$(command -v git >/dev/null 2>&1 && git --version | awk '{print $3}' || echo none)"
echo "LM_NODE=$(command -v node >/dev/null 2>&1 && node -v || echo none)"
export PATH="$HOME/.local/bin:$PATH"
echo "LM_CLAUDE=$(command -v claude >/dev/null 2>&1 && (claude --version 2>/dev/null | head -1) || echo none)"
echo "LM_BUN=$(command -v bun >/dev/null 2>&1 && bun --version || echo none)"
echo "LM_RTK=$(command -v rtk >/dev/null 2>&1 && echo yes || echo none)"
echo "LM_CODEX=$(command -v codex >/dev/null 2>&1 && echo yes || echo none)"
echo "LM_TAILSCALE=$(command -v tailscale >/dev/null 2>&1 && echo yes || echo none)"
if sudo -n true 2>/dev/null; then echo "LM_SUDO=nopasswd"
elif [ -n "\${SUDO_ASKPASS:-}" ] && sudo -A true 2>/dev/null; then echo "LM_SUDO=password"
else echo "LM_SUDO=no"; fi
echo "LM_NET_NPM=$(curl -fsS -o /dev/null -w '%{http_code}' --max-time 8 https://registry.npmjs.org/ || echo fail)"
`;
  const r = await remote(t, withSudoEnv(t, script), { quiet: true });
  if (r.code !== 0) die(`SSH 连接失败 (exit ${r.code})\n${r.err.trim()}`);
  const facts = {};
  for (const line of r.out.split("\n")) {
    const m = line.match(/^LM_(\w+)=(.*)$/);
    if (m) facts[m[1].toLowerCase()] = m[2].trim();
  }
  console.log(JSON.stringify(facts, null, 2));
  if (facts.sudo === "no") console.error("⚠ 没有 sudo，install-node 会失败");
  return facts;
}

// 幂等检查必须**逐项**做，不能在函数开头 early-exit。
// 踩过：原来写成「node 已满足就 exit 0」，于是在已有 node 的机器上
// git 永远装不上，而 git 缺失会让 plugin 安装静默失败（exit 0）。
// 两个目标共用一个 early-exit = 其中一个永远不执行。
async function cmdInstallNode(t) {
  const S = sudoPrefix(t);
  // NodeSource 而不是 nvm：nvm 是 shell function，非交互 ssh 调不到
  // （install.rs 开头那条注释的同一个坑）。Ubuntu 24.04 自带 node 是 18，
  // 不满足 22+。
  const script = `
set -eu
export DEBIAN_FRONTEND=noninteractive
${pkgShellPrelude(S)}
need_node=1
if command -v node >/dev/null 2>&1; then
  cur=$(node -v | sed 's/^v//' | cut -d. -f1)
  if [ "$cur" -ge ${MIN_NODE_MAJOR} ] 2>/dev/null; then need_node=0; echo "node v$cur 已满足"; fi
fi
need_git=1
command -v git >/dev/null 2>&1 && { need_git=0; echo "git 已存在"; }

if [ "$need_node" = 1 ] || [ "$need_git" = 1 ]; then
  lm_refresh
  lm_install $lm_base_pkgs
fi
if [ "$need_node" = 1 ]; then
  lm_node_repo
  lm_install nodejs
fi
echo "node=$(node -v) git=$(git --version | awk '{print $3}')"
`;
  const r = await remote(t, withSudoEnv(t, script), { quiet: true });
  if (r.code !== 0) {
    process.stderr.write(r.err);
    die(`node/git 安装失败 (exit ${r.code})`);
  }
  console.log(r.out.trim().split("\n").slice(-3).join("\n"));
  console.log("✓ node + git 就绪");
}

// 首选官方原生安装脚本（照 lingmiao_init.rs::claude_install_command）。
// `lingmiao_init.rs:40` 的注释：「@anthropic-ai/claude-code 不再走 npm,
// 改由 lingmiao_init_claude 走官方原生安装脚本」——原生版自带后台自动更新。
// 装进 ~/.local/bin,所以不需要 sudo,但要把那个目录加进 PATH 后续步骤才找得到。
//
// **但必须带 npm 镜像回退**（境内云主机实测，腾讯云广州 TencentOS 4）：
// Anthropic 对部分地域封锁，`https://claude.ai/install.sh` 会 302 到
// `https://claude.com/app-unavailable-in-region` 并返回 **200 + text/html**,
// 于是 `curl -fsSL ... | bash` 把一整页 HTML 当脚本执行,报
// `syntax error near unexpected token '<'`——`-f` 挡不住它（HTTP 200 不是错误),
// 看起来像脚本坏了而不是「这台机器连不上官方下载」。真正的产物在
// `downloads.claude.ai`,那个域名在同一台机器上**直接超时**(code=000),
// 所以原生路径在封锁区物理不可用,不是选择问题。
//
// 回退判据只能是「产物是不是脚本」,不能是退出码:封锁页是 200,
// 而成功与失败都可能 exit 0。所以先把内容抓到文件里验证 shebang。
// 回退后拿到的是 npm 版（无后台自动更新,靠 lingmiao 自己的升级入口）。
async function cmdInstallClaude(t) {
  const script = `
set -eu
export PATH="$HOME/.local/bin:$PATH"
if command -v claude >/dev/null 2>&1; then
  echo "claude 已存在：$(claude --version 2>/dev/null | head -1)"
else
  ok=0
  # 先抓下来验货再执行：封锁页是 HTTP 200 + text/html，管进 bash 会把
  # HTML 当命令跑，而 curl -f 对 200 不报错。
  if curl -fsSL --max-time 60 https://claude.ai/install.sh -o /tmp/lm-claude-install.sh 2>/dev/null \\
     && head -c 2 /tmp/lm-claude-install.sh | grep -q '#!' ; then
    echo "LM_CLAUDE_SRC=native"
    bash /tmp/lm-claude-install.sh && ok=1
  else
    echo "LM_CLAUDE_SRC=npm-fallback（官方脚本不可用：地域封锁或网络不通）"
  fi
  rm -f /tmp/lm-claude-install.sh
  if [ "$ok" = 0 ]; then
    ${sudoPrefix(t)}npm install -g --registry=https://registry.npmmirror.com @anthropic-ai/claude-code
  fi
fi
# 原生安装落在 ~/.local/bin，非交互 shell 的 PATH 里常常没有它
grep -qs 'HOME/.local/bin' ~/.bashrc || echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc
"$HOME/.local/bin/claude" --version 2>/dev/null || claude --version
`;
  const r = await remote(t, withSudoEnv(t, script), { quiet: true });
  if (r.code !== 0) {
    process.stderr.write(r.out + r.err);
    die(`claude 安装失败 (exit ${r.code})`);
  }
  const src = r.out.match(/^LM_CLAUDE_SRC=(.+)$/m)?.[1] ?? "已存在";
  console.log(r.out.trim().split("\n").slice(-2).join("\n"));
  console.log(`✓ claude 就绪（${src}）`);
}

// lingmiao_init.rs 的 npm / bun / browser / rtk / lsp 五个步骤。
// 全部幂等、各自独立报结果——其中一个失败不该挡住其余（实测 pyright 的
// python-lsp-server 在最小容器里会因为缺 pip 而失败，但那不影响 claude 可用）。
async function cmdInstallTooling(t) {
  const S = sudoPrefix(t);
  const steps = [
    ["npm 全局包", `${S}npm install -g --registry=https://registry.npmmirror.com ${NPM_PACKAGES.join(" ")}`],
    ["bun", `command -v bun >/dev/null 2>&1 && echo "bun 已装" || ${S}npm install -g --registry=https://registry.npmmirror.com bun`],
    // `agent-browser install` 从 `storage.googleapis.com` 下 191MB 的
    // Chrome for Testing,**境内基本下不来**(实测腾讯云广州 15s 只传 3.1MB,
    // 重试 3 次全部 `operation timed out`)。而 npmmirror 有**完全同版本**的镜像:
    // 15s 传 181.8MB——同一台机器上 59 倍差距,整包 16s 下完。
    //
    // agent-browser 没有可覆盖下载源的环境变量(翻过二进制,只有
    // `PLAYWRIGHT_BROWSERS_PATH` 这个**路径**变量),所以改为**自己下、自己放**,
    // 不调它的 `install`。落点由 `agent-browser doctor` 实测确认:
    // `~/.cache/puppeteer/chrome/linux-<版本>/chrome-linux64/chrome`
    // (doctor 对这个位置报 `pass`,所以是它真正查的地方;`install` 之所以还想
    // 下载是因为它无条件重下,不是找不到)。
    //
    // 版本号从官方清单读(`last-known-good-versions-with-downloads.json`);
    // 那个 json 在境内也可能超时,所以拉不到就回退到实测可用的已知版本——
    // 版本号差一点不影响可用性,下不下来才影响。
    //
    // 系统库必须一起装:缺 `libasound.so.2` 等会让 chrome 起不来,报
    // `error while loading shared libraries`,而这正是 `--with-deps` 覆盖的部分。
    // root 下还必须 `--no-sandbox`(容器/VM 同理),写进
    // `~/.agent-browser/config.json` 固化——命令行 `--args` 在 daemon 已起时
    // 会被忽略(`⚠ --args ignored: daemon already running`)。
    [
      "agent-browser",
      `${S}npm install -g --registry=https://registry.npmmirror.com agent-browser && {
  lm_install alsa-lib atk at-spi2-atk at-spi2-core cups-libs libdrm libXcomposite \
    libXdamage libXfixes libXrandr libxkbcommon mesa-libgbm pango nss nspr libX11 libXext libXi \
    unzip || true
  V=$(curl -fsS --max-time 15 https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json 2>/dev/null \
      | tr ',' '\\n' | grep -oE '"version":"[0-9.]+"' | head -1 | grep -oE '[0-9.]+' || true)
  [ -n "$V" ] || V=156.0.8078.47
  D="$HOME/.cache/puppeteer/chrome/linux-$V"
  if [ ! -x "$D/chrome-linux64/chrome" ]; then
    curl -fsSL --max-time 300 -o /tmp/lm-chrome.zip \
      "https://cdn.npmmirror.com/binaries/chrome-for-testing/$V/linux64/chrome-linux64.zip" \
      || curl -fsSL --max-time 600 -o /tmp/lm-chrome.zip \
         "https://storage.googleapis.com/chrome-for-testing-public/$V/linux64/chrome-linux64.zip"
    mkdir -p "$D" && unzip -q -o /tmp/lm-chrome.zip -d "$D" && rm -f /tmp/lm-chrome.zip
    chmod +x "$D/chrome-linux64/chrome"
  fi
  mkdir -p "$HOME/.agent-browser"
  [ -f "$HOME/.agent-browser/config.json" ] || \
    printf '%s' '{"browser":{"args":["--no-sandbox","--disable-dev-shm-usage"]}}' \
      > "$HOME/.agent-browser/config.json"
  # 真实判据：chrome 能报出自己的版本（文件在但缺系统库时这步会失败）
  "$D/chrome-linux64/chrome" --version >/dev/null 2>&1
}`,
    ],
    ["rtk", `command -v rtk >/dev/null 2>&1 && echo "rtk 已装" || curl -fsSL https://raw.githubusercontent.com/rtk-ai/rtk/refs/heads/master/install.sh | sh`],
    ["lsp-ts", `${S}npm install -g --registry=https://registry.npmmirror.com typescript-language-server typescript`],
    // macOS PEP 668 的注释在 lingmiao_init.rs:1545；Ubuntu 24.04 同样 externally-managed。
    // 回退用 lm_install（由 prelude 按 dnf/apt 定义），不写死 apt-get——否则
    // RHEL 系上回退链少一级，而失败信息会是 `apt-get: 未找到命令`，看起来像
    // 脚本坏了而不是「这台机器装不上 pylsp」。
    //
    // **最小镜像可能连 pip 都没有**：TencentOS 4 实测 `pipx` / `pip3` / `pip`
    // 全不存在，`python3 -m pip` 报 `No module named pip`，于是整条回退链一级
    // 都走不通。所以先尝试补装 pip 本身（`python3-pip` 在 AppStream / apt 里都有），
    // 再进回退链。
    //
    // **结尾不许用 `|| echo "SKIP"`**：那会把「全失败」的退出码吃成 0，于是
    // LM_OK 照样打出来——实测报了 `lsp-py` 成功而 `command -v pylsp` 是空的。
    // 判据必须是「装完之后它在不在」，和 cloudcli 那条「探测结果就是判据」同理。
    [
      "lsp-py",
      `command -v pylsp >/dev/null 2>&1 || {
  command -v pip3 >/dev/null 2>&1 || command -v pipx >/dev/null 2>&1 || lm_install python3-pip || true
  pipx install python-lsp-server \
    || pip3 install --user python-lsp-server \
    || python3 -m pip install --user python-lsp-server \
    || pip install --user python-lsp-server \
    || lm_install $lm_pylsp_pkg || true
}
command -v pylsp >/dev/null 2>&1 || "$HOME/.local/bin/pylsp" --version >/dev/null 2>&1`,
    ],
  ];
  const script = [
    "set -u",
    // **`pipefail` 不可省。** 原来写成 `{ cmd; } 2>&1 | tail -3 && echo LM_OK`,
    // 而 pipeline 的退出码默认取**最右侧**命令（`tail`）——它几乎恒为 0,
    // 于是这六步**全都无条件报成功**。实测 `lsp-py` 报成功而 `command -v pylsp`
    // 是空的,其余五步只是恰好真的装上了才没被发现。
    // 这和「`claude plugin` 失败返回 exit 0」是同一类坑:判据取错了位置。
    "set -o pipefail",
    'export PATH="$HOME/.local/bin:$PATH"',
    // lsp-py 的最后一级回退要用到 lm_install / lm_pylsp_pkg
    pkgShellPrelude(S),
    ...steps.map(([n, c]) => `echo "LM_STEP=${n}"; { ${c}; } 2>&1 | tail -3 && echo "LM_OK=${n}" || echo "LM_FAIL=${n}"`),
  ].join("\n");

  const r = await remote(t, withSudoEnv(t, script), { quiet: true });
  const ok = [...r.out.matchAll(/^LM_OK=(.+)$/gm)].map((m) => m[1]);
  const fail = [...r.out.matchAll(/^LM_FAIL=(.+)$/gm)].map((m) => m[1]);
  if (ok.length) console.log(`✓ 成功: ${ok.join(", ")}`);
  if (fail.length) console.error(`⚠ 失败: ${fail.join(", ")}（看下面输出）`);
  if (fail.length) process.stderr.write(r.out);

  // **退出码只是线索，`command -v` 才是判据。**（同 cloudcli 那条「探测结果
  // 就是判据」：装上了就看得见，比解析退出码可靠。）安装脚本的退出码骗过
  // 两次了——`claude plugin` 失败返 0、pipeline 取 tail 的码——所以这里独立
  // 复核一遍，而不是信上面的 LM_OK。
  // `agent-browser` 不在这组里：它的「可用」判据不是命令存在，而是浏览器
  // 本体下来了（见上面那一步的注释），所以单列一条检查。
  const BINS = ["codex", "bun", "rtk", "typescript-language-server", "pylsp"];
  const v = await remote(
    t,
    `export PATH="$HOME/.local/bin:$PATH"\n` +
      BINS.map((b) => `command -v ${b} >/dev/null 2>&1 && echo "HAVE=${b}" || echo "MISS=${b}"`).join(
        "\n",
      ) +
      // agent-browser 的判据是「chrome 能跑」而不是「命令存在」：壳装上后
      // `command -v` 就命中，但浏览器可能没下来、或下来了却缺系统库。
      // `doctor` 自己会打印 `pass  Google Chrome for Testing <ver> at <path>`，
      // 直接用它的判断，省得我们再猜一遍路径。
      `\ncommand -v agent-browser >/dev/null 2>&1 \
&& agent-browser doctor 2>&1 | grep -qE "pass.*Chrome for Testing" \
&& echo "HAVE=agent-browser(+chrome)" || echo "MISS=agent-browser(+chrome)"`,
    { quiet: true },
  );
  BINS.push("agent-browser(+chrome)");
  const missing = [...v.out.matchAll(/^MISS=(.+)$/gm)].map((m) => m[1]);
  const have = [...v.out.matchAll(/^HAVE=(.+)$/gm)].map((m) => m[1]);
  console.log(`核实可见: ${have.length}/${BINS.length}${have.length ? ` (${have.join(", ")})` : ""}`);
  if (missing.length) {
    console.error(`⚠ 实际不可见: ${missing.join(", ")}——别信上面的成功计数`);
    return false;
  }
  return fail.length === 0;
}

// 白名单式重建，不是复制本机 settings.json。
// 本机那份有 5 条绝对路径（hooks / statusLine / 插件 cache 带版本号）、
// 一堆 CI 注入的 CNB_* 和 env.PWD——原样推过去 hooks 每次调用都报错。
// 白名单必须显式枚举：claude 的 key 会随版本增加，黑名单漏一个就带过去。
async function cmdPushConfig(t) {
  const creds = await loadCreds();
  const { baseUrl, modelEnv, model } = await localClaudeConfig();
  const settings = {
    env: { ANTHROPIC_API_KEY: creds.apiKey, ANTHROPIC_BASE_URL: baseUrl, ...modelEnv },
    theme: "dark",
    autoCompactEnabled: true,
  };
  // 顶层 model 照抄本机（如 "opus[1m]"），没有就不写——让 claude 用自己的默认，
  // 而不是我们编一个网关可能不提供的名字。
  if (model) settings.model = model;
  const gitCred = creds.gitToken
    ? `https://${CNB_GIT_USER}:${encodeURIComponent(creds.gitToken)}@cnb.cool\n`
    : "";

  const script = `
set -eu
mkdir -p ~/.claude
cat > ~/.claude/settings.json <<'LM_EOF'
${JSON.stringify(settings, null, 2)}
LM_EOF
chmod 600 ~/.claude/settings.json
${gitCred ? `cat > ~/.git-credentials <<'LM_EOF'\n${gitCred}LM_EOF\nchmod 600 ~/.git-credentials\ngit config --global credential.helper store 2>/dev/null || true` : 'echo "(无 git_token，跳过 git 凭据)"'}
echo "settings.json 写入 $(wc -c < ~/.claude/settings.json) 字节"
`;
  const r = await remote(t, script);
  if (r.code !== 0) die(`配置推送失败 (exit ${r.code})`);
  console.log("✓ 凭据已投递（api_key + base_url" + (creds.gitToken ? " + git_token" : "") + "）");
}

// 两段验证，缺一不可：
//  1. /v1/models —— key 和网络通不通
//  2. 真让 claude 跑一句 —— **配置的那个模型**到底有没有 provider
//
// 为什么必须有第 2 段：/v1/models 返回 200 只说明 key 有效，它对
// 「settings.json 里写的模型不在列表里」一无所知。漏掉模型映射时
// 第 1 段照样 200，要到 bootstrap 才炸，而那时网关回的
// `503 No available providers` 看起来像服务端故障，不像配置错。
async function cmdVerifyApi(t) {
  const script = `
set -u
export PATH="$HOME/.local/bin:$PATH"
RD='const s=JSON.parse(require("fs").readFileSync(process.env.HOME+"/.claude/settings.json","utf8"));'
KEY=$(node -e "$RD console.log(s.env.ANTHROPIC_API_KEY)")
URL=$(node -e "$RD console.log(s.env.ANTHROPIC_BASE_URL)")
code=$(curl -fsS -o /tmp/lm-models.json -w '%{http_code}' --max-time 15 -H "x-api-key: $KEY" "$URL/v1/models" || echo fail)
echo "models_http=$code"
[ "$code" = "200" ] && node -e 'const d=JSON.parse(require("fs").readFileSync("/tmp/lm-models.json","utf8"));console.log("models="+(d.data?d.data.length:0))' || true
echo "model_cfg=$(node -e "$RD console.log(s.model||'(unset)')")"
echo "sonnet_map=$(node -e "$RD console.log(s.env.ANTHROPIC_DEFAULT_SONNET_MODEL||'(unset)')")"
echo "--- 真实推理 ---"
# 这里**不加** --dangerously-skip-permissions：回一句话不需要任何工具权限,
# 而那个标志在 root 下被硬性拒绝（claude 自检: "cannot be used with
# root/sudo privileges for security reasons", 实测 2.1.310）。云主机默认
# 用户常常就是 root,加上它只会把「网关通不通」这道验证卡死在一个与网关
# 无关的权限自检上。bootstrap 要装包所以仍需要它,那里另有 IS_SANDBOX 处理。
claude -p 'reply with exactly: PONG' 2>&1 | tail -3
`;
  const r = await remote(t, script, { quiet: true });
  console.log(r.out.trim());

  if (!r.out.includes("models_http=200")) {
    console.error("⚠ 远端打不通网关（key 或出网问题）");
    return false;
  }
  if (/API Error|No available providers/i.test(r.out)) {
    console.error(
      "⚠ key 有效但推理失败。查 model_cfg / sonnet_map 是否在 /v1/models 列表里——\n" +
      "  灵妙网关没有 claude-* 系列，必须靠 ANTHROPIC_DEFAULT_*_MODEL 映射过去。",
    );
    return false;
  }
  if (!/PONG/i.test(r.out)) {
    console.error("⚠ 推理没返回预期内容，人工看上面输出");
    return false;
  }
  console.log("✓ 远端 API 可达且模型可用");
  return true;
}

/// GitHub 镜像（境内机器用）。按实测速度排序，driver 会逐个探测后挑第一个通的。
///
/// **必须走 git 的 `insteadOf` 重写，不能把镜像前缀直接写进 marketplace URL。**
/// claude 对官方源的名字有保留校验：`anthropic-agent-skills` 只接受
/// `github.com/anthropics/` 开头的 URL，给它
/// `https://ghfast.top/https://github.com/anthropics/skills.git` 会被拒：
/// `The name '...' is reserved for official Anthropic marketplaces`。
/// 而 `url.<mirror>.insteadOf https://github.com/` 让 claude 看到的仍是原始
/// URL（校验过关），git 在传输层才换成镜像。
///
/// 2026-10-26 在腾讯云广州实测：直连 github.com 返回 200 但 25s 只传 467KB、
/// clone 超时，4 个 GitHub marketplace 全加不上（而 cnb 私有源正常）。
/// ghfast.top 7s、gh-proxy.com 17s；ghproxy.net / hub.fastgit.xyz /
/// kkgithub.com / gitclone.com 全失败。
const GH_MIRRORS = ["https://ghfast.top", "https://gh-proxy.com"];

/// 探测并启用镜像的 shell 片段。
///
/// 三条设计：① **先试直连**——境外机器不该被硬塞一个镜像（多一跳、还可能
/// 是别人的中间人）；② 逐个探测镜像，第一个通的就用，不预设哪个一定活着
/// （这类免费代理寿命很短）；③ 全都不通也不中断——让后面的 `plugin list`
/// 去报真实结果，而不是在这里 `exit 1` 把「插件装不上」说成「镜像探测失败」。
///
/// **探测必须真传一次包体，不能用 `git ls-remote`。** 踩过：ls-remote 只做
/// 一次握手，在「握手秒通但传输中途断流」的链路上照样返回 0，于是探测报
/// 「直连可用」而实际 clone 报 `fatal: early EOF`——仓库越大越容易中断，
/// 表现是 skills（小）装上了、claude-plugins-official（大）没装上，像是
/// 某个源特殊，其实只是体积过了阈值。所以探测用 `clone --depth 1` 打一个
/// **真实目标仓库**（取清单里最大的那个），传完才算通。
function ghMirrorPrelude() {
  // 用 claude-plugins-official 做探针：实测它是清单里最容易触发 early EOF 的。
  // 拿最脆的那个当判据，过了就说明其余的也过得去。
  const PROBE_REPO = "anthropics/claude-plugins-official.git";
  const probe = (prefix) =>
    `rm -rf /tmp/lm-ghprobe && GIT_TERMINAL_PROMPT=0 timeout 90 ` +
    `git clone --depth 1 -q ${prefix}https://github.com/${PROBE_REPO} /tmp/lm-ghprobe >/dev/null 2>&1`;
  return `
# 先清掉上一次跑留下的重写，避免叠加一个已经死掉的镜像
${GH_MIRRORS.map(
  (m) => `git config --global --remove-section 'url.${m}/https://github.com/' 2>/dev/null || true`,
).join("\n")}

LM_GH_VIA=none
if ${probe("")}; then
  LM_GH_VIA=direct
else
${GH_MIRRORS.map(
  (m) => `  if [ "$LM_GH_VIA" = "none" ] && ${probe(`${m}/`)}; then
    git config --global url."${m}/https://github.com/".insteadOf "https://github.com/"
    LM_GH_VIA="${m}"
  fi`,
).join("\n")}
fi
rm -rf /tmp/lm-ghprobe
echo "LM_GH=$LM_GH_VIA"
`;
}

// `claude plugin` 失败时返回 **exit 0**（实测：git 缺失导致 clone ENOENT，
// 输出 "✘ Failed to add marketplace" 而 $? 仍是 0）。所以不能靠退出码判断，
// 必须抓输出里的 ✘ / Failed，并最后用 `plugin list` 核对真实结果。
async function cmdInstallPlugins(t) {
  const { gitToken } = await loadCreds();
  const lines = [
    "set -u",
    `command -v git >/dev/null 2>&1 || { echo "LM_FATAL=git-missing"; exit 1; }`,
    ghMirrorPrelude(),
    // `add` 对已存在的源报 ✘，但那是成功语义；失败时补一次 `update`
    // 拉取缓存——半加状态（源在、插件清单是空的）的表现是
    // `Plugin "x" not found in marketplace`，而 claude 自己的提示就是
    // 「try marketplace update」。实测在镜像刚生效时需要这一步。
    ...MARKETPLACES.map(([n, u, meta]) =>
      `echo "LM_STEP=mp:${n}"; claude plugin marketplace add ${shq(marketplaceUrl(u, meta, gitToken))} 2>&1 | tail -2 \
|| claude plugin marketplace update ${shq(n)} 2>&1 | tail -2`),
    ...PLUGINS.map((p) => `echo "LM_STEP=pg:${p}"; claude plugin install ${shq(p)} 2>&1 | tail -2`),
    // DISABLE_PLUGINS 的输出必须自己开一个 LM_STEP 窗口。
    // 踩过：不开窗口时 `plugin disable` 对「没装过」报的错会落在上一个
    // LM_STEP（最后一个插件）的窗口里，于是把装好的 codex 误报成失败。
    // 这里用 LM_SKIP 前缀，让它永远不进失败判定——没装过就没什么要禁用的。
    `echo "LM_STEP=LM_SKIP:disable"`,
    ...DISABLE_PLUGINS.map((p) => `claude plugin disable ${shq(p)} 2>&1 | tail -1 || true`),
    `echo "LM_LIST"; claude plugin list 2>&1 | tail -30`,
  ];
  lines.unshift('export PATH="$HOME/.local/bin:$PATH"');
  const r = await remote(t, lines.join("\n"), { quiet: true });

  if (r.out.includes("LM_FATAL=git-missing")) {
    die("远端没有 git —— 先跑 install-node（它会一起装 git）");
  }

  // 走的哪条路要说出来：镜像站寿命很短，当「插件装不上」再次发生时，
  // 第一个要知道的事实就是当时用的是直连还是哪个镜像。
  const via = r.out.match(/^LM_GH=(.+)$/m)?.[1];
  if (via === "direct") console.log("GitHub：直连");
  else if (via && via !== "none") console.log(`GitHub：经镜像 ${via}`);
  else if (via === "none") {
    console.error(
      `⚠ 直连与全部镜像都不通（试过 ${GH_MIRRORS.join(", ")}）——\n` +
        "  GitHub 源的插件大概率装不上；cnb 私有源不受影响。\n" +
        "  这类免费代理寿命很短，换一个填进 driver 的 GH_MIRRORS 即可。",
    );
  }

  const failed = [];
  let cur = "";
  for (const line of r.out.split("\n")) {
    const m = line.match(/^LM_STEP=(.+)$/);
    if (m) { cur = m[1]; continue; }
    if (cur.startsWith("LM_SKIP:")) continue;
    // 「already installed」带 ✔ 而非 ✘，但保险起见显式排除：它是成功语义
    if (cur && /✘|Failed|error:/i.test(line) && !/already installed/i.test(line)) {
      if (!failed.includes(cur)) failed.push(cur);
    }
  }
  const list = r.out.split("LM_LIST")[1] ?? "";
  console.log(list.trim() || "(plugin list 无输出)");

  if (failed.length) {
    console.error(`⚠ 失败 ${failed.length} 项: ${failed.join(", ")}`);
    return false;
  }
  if (/No plugins installed/.test(list)) {
    console.error("⚠ plugin list 显示没装上任何插件——别信前面的成功提示");
    return false;
  }
  console.log("✓ 插件已安装");
  return true;
}

async function cmdInstallTailscale(t) {
  const S = sudoPrefix(t);
  const authKey = process.env.LM_TS_AUTHKEY ?? "";
  // tailscale serve 直接给 HTTPS（MagicDNS 域名 + 自动证书），
  // 所以不装 nginx：少一个组件、不用自备域名、不暴露端口到公网。
  const script = `
set -eu
if ! command -v tailscale >/dev/null 2>&1; then
  curl -fsSL https://tailscale.com/install.sh | ${S}sh
fi
tailscale version | head -1
${authKey
    ? `${S}tailscale up --authkey=${shq(authKey)} --ssh && tailscale ip -4`
    : `echo "(未给 LM_TS_AUTHKEY，跳过 tailscale up——需手动跑 sudo tailscale up)"`}
`;
  const r = await remote(t, withSudoEnv(t, script));
  if (r.code !== 0) die(`tailscale 安装失败 (exit ${r.code})`);
  console.log("✓ tailscale 就绪");
}

// 核心：让远端 claude 自己装剩下的组件。
// 一次性 bootstrap 任务，装完就结束——不做常驻 agent。
// 注意这意味着远端有一个能 sudo 的无人监督 agent，prompt 是唯一边界。
// 安装地址照既定事实给，不让远端 agent 猜。实测给「npm 全局包 cloudcli」
// 这种模糊描述，它会去 registry 查、发现名字不对，然后停下来问——白烧一轮。
//
// **必须装灵妙私有版，不是 npm 上的官版。** 包名虽然同为
// `@cloudcli-ai/cloudcli`（`install.rs:22`），但 npm registry 上那个是上游
// siteboon/claudecodeui 的官版；灵妙分支发在自己的阿里云 OSS 上，产地是
// `../claudecodeui`（`package.json` 的 version 是**四段** `1.37.5.4`，而
// npm 上游是三段——AGENTS.md 第 ⑤ 条那个「本机四段 / npm 三段」的版本比较
// 约束，根源就是这件事）。装成官版不会报错，表现是灵妙的会话接管功能缺失，
// 而面板上显示「已安装」。
//
// 清单的权威产地是 OSS 上的 `versions.json`（`latest` / `latestUrl` /
// `install.latest`），不是本仓库任何常量——发布流程（claudecodeui 的
// `release.sh`）更新那个文件，这边跟着读就不会过期。
const CLOUDCLI_OSS_BASE = "https://lingmiao-website.oss-cn-beijing.aliyuncs.com/download/cloudcli";
const CLOUDCLI_LATEST_TGZ = `${CLOUDCLI_OSS_BASE}/cloudcli-latest.tgz`;
const CLOUDCLI_VERSIONS_JSON = `${CLOUDCLI_OSS_BASE}/versions.json`;

async function cmdBootstrap(t, opts = {}) {
  const S = sudoPrefix(t);
  // CloudCLI 默认绑 `0.0.0.0`（`server/index.ts`:`HOST = process.env.HOST || '0.0.0.0'`），
  // 而它首次启动时 `/api/auth/status` 是 `needsSetup: true`——**谁先碰到端口谁就
  // 永久占住管理员账号**（`auth.service.ts` 的 `register` 在事务里查 `hasUsers()`，
  // 第二个注册请求一律被拒，不是「改密码」能挽回的状态）。而那个账号能在这台机器上
  // 以 `--dangerously-skip-permissions` 跑 claude，机器里还放着 api_key 与 git_token。
  //
  // 所以**公网机器默认绑 127.0.0.1**，要对外暴露得显式 `--bind 0.0.0.0`。
  // 验证走 `ssh -L` 隧道即可（见 SKILL.md），零暴露窗口。
  const bind = opts.bind ?? "127.0.0.1";
  const prompt = [
    "你在一台刚装好 node 22 和 claude 的 Linux 服务器上做一次性环境初始化。",
    `任务：1) 用 \`${S}npm install -g ${CLOUDCLI_LATEST_TGZ}\` 安装 CloudCLI 并验证 \`cloudcli --version\`；`,
    // 四段版本号是「装对了私有版」的唯一本地可见判据，让远端 agent 自己核对，
    // 省掉一轮往返。装成三段就是误装了 npm 官版。
    "这是灵妙私有分支的 tgz（版本号是四段，形如 1.37.5.4）。",
    "注意：不要改用 `npm install -g @cloudcli-ai/cloudcli`——那会从 npm 装到上游官版（三段版本号），功能不对。",
    "如果装完 `cloudcli --version` 显示的是三段版本号，说明装错了，卸载重装上面那个 URL。",
    `2) 启动 CloudCLI 服务，**必须设环境变量 \`HOST=${bind}\`**（例如 \`HOST=${bind} nohup cloudcli ... &\`），`,
    `并确认它确实只监听在 ${bind}:3001（用 \`ss -tlnp | grep 3001\` 核对）；marker 在 ~/.cloudcli/local-server.json。`,
    bind === "127.0.0.1"
      ? "这台机器有公网 IP 且服务初始无账号，所以绝对不要绑 0.0.0.0——绑错了谁都能抢管理员账号。"
      : "",
    "3) 报告 node / claude / cloudcli 三者版本与服务实际监听地址。",
    "约束：只做上述三件事，不改动系统其他配置，不安装 nginx，不改 npm prefix，不碰防火墙/安全组。",
    "sudo 已配好免密环境变量，直接用上面给的命令即可。",
    "每一步失败就停下并报告原因，不要绕路、不要反问我。",
  ]
    .filter(Boolean)
    .join("");
  // withSudoEnv 写出的 askpass 对 claude 起的子进程同样有效（SUDO_ASKPASS
  // 是导出的环境变量），所以远端 agent 跑 sudo 不会卡在密码提示上。
  // bootstrap 真的需要工具权限（装包、起服务），所以这里必须有
  // --dangerously-skip-permissions。但 claude 2.1.310 在 root 下硬性拒绝它
  // （"cannot be used with root/sudo privileges"），而云主机默认用户常常就是
  // root。`IS_SANDBOX=1` 是 claude 自己承认的绕过口（实测可跑通）。
  // **只在 root 下设**：非 root 不需要，而这个环境变量会让 claude 认为自己
  // 在沙箱里，没必要对普通用户也放宽那层自检。
  const script = `
set -u
export PATH="$HOME/.local/bin:$PATH"
[ "$(id -u)" = "0" ] && export IS_SANDBOX=1
cd ~
claude --dangerously-skip-permissions -p ${shq(prompt)} 2>&1 | tail -40
`;
  const r = await remote(t, withSudoEnv(t, script), { quiet: true });
  console.log(r.out.trim());

  // headless claude 的 `-p` 在 API 出错时也返回 exit 0（实测网关 503
  // 返回 "API Error: 503 No available providers" 而 $? 为 0）。
  // 不抓文本就会把「一句话都没执行」报成 bootstrap 成功。
  if (/API Error|rate.?limit|No available providers/i.test(r.out)) {
    console.error("⚠ 远端 claude 调 API 失败，bootstrap 实际没执行（网关问题，可重试）");
    return false;
  }
  if (r.code !== 0) {
    console.error(`⚠ bootstrap exit ${r.code}`);
    return false;
  }

  // 不信 agent 的自述，自己核一遍装的是哪个版本。
  // 判据是**段数**：灵妙私有版四段（1.37.5.4），npm 上游官版三段。
  // 误装官版不报错、`cloudcli --version` 照样输出、面板照样显示「已安装」，
  // 只有会话接管功能是缺的——所以这道校验是唯一能在现场发现它的地方。
  const v = await remote(
    t,
    `export PATH="$HOME/.local/bin:$PATH"\ncloudcli --version 2>/dev/null | tr -d '\\r' | grep -oE '[0-9]+(\\.[0-9]+)+' | head -1`,
    { quiet: true },
  );
  const ver = v.out.trim();
  const segs = ver ? ver.split(".").length : 0;
  if (!ver) {
    console.error("⚠ bootstrap 跑完但读不到 cloudcli 版本——装没装上要人工确认");
    return false;
  }
  console.log(`cloudcli=${ver}（${segs} 段）`);
  if (segs < 4) {
    console.error(
      `⚠ 装成了上游官版（${ver} 是三段）。灵妙私有版是四段。\n` +
        `  重装：npm install -g ${CLOUDCLI_LATEST_TGZ}\n` +
        `  清单：${CLOUDCLI_VERSIONS_JSON}`,
    );
    return false;
  }

  // **绑定地址必须独立核实。** prompt 里写了 `HOST=127.0.0.1`，但那是对一个
  // 无人监督的 agent 的「请求」而不是保证——它可能用默认值起、可能复用了
  // 之前起的进程。而赌错的代价是一个**公网裸露且初始无账号**的服务：谁先碰到
  // 3001 谁就永久拿到管理员账号（`hasUsers()` 一旦为真，后续注册全拒）。
  // 所以这里按实际监听地址判定，并在裸露时显著告警。
  const b = await remote(
    t,
    `(ss -tlnp 2>/dev/null || netstat -tlnp 2>/dev/null) | grep -E '[:.]3001[[:space:]]' || echo "LM_NOLISTEN"`,
    { quiet: true },
  );
  if (b.out.includes("LM_NOLISTEN")) {
    console.error("⚠ 3001 没有监听——服务没起来（装上了但没跑）");
    return false;
  }
  const listen = b.out.trim().split("\n")[0] ?? "";
  const exposed = /0\.0\.0\.0:3001|\*:3001|:::3001/.test(b.out);
  console.log(`监听: ${listen.replace(/\s+/g, " ").slice(0, 120)}`);
  if (exposed && bind === "127.0.0.1") {
    console.error(
      "🔴 服务绑在 0.0.0.0 而请求的是 127.0.0.1——如果这台机器的 3001 对公网可达，\n" +
        "   任何人都能抢占管理员账号（初始 needsSetup，先到先得且不可挽回）。\n" +
        "   立即处置：停掉服务用 HOST=127.0.0.1 重起，或马上完成 setup 占住账号。",
    );
    return false;
  }
  console.log(
    exposed
      ? "✓ bootstrap 结束（灵妙私有版，绑 0.0.0.0——请确认防火墙/安全组已就位）"
      : "✓ bootstrap 结束（灵妙私有版，仅监听本机；外部访问走 ssh -L 隧道）",
  );
  return true;
}

async function cmdAll(t) {
  await cmdProbe(t);
  await cmdInstallNode(t);
  await cmdInstallClaude(t);
  await cmdPushConfig(t);
  const ok = await cmdVerifyApi(t);
  if (!ok) die("模型不可用，停在后续步骤之前（查 model_cfg / sonnet_map）");
  await cmdInstallPlugins(t);
  await cmdInstallTooling(t);
  await cmdBootstrap(t);
}

// ---------- main ----------

const { cmd, opts } = parseArgs(process.argv.slice(2));
const HELP = `用法: node driver.mjs <cmd> --host H [--port 22] [--user root] [--key ~/.ssh/id_ed25519]

子命令:
  probe             探测 OS / arch / node / claude / bun / rtk / codex / sudo / 网络（只读）
  install-node      装 node ${MIN_NODE_MAJOR}+ 和 git（NodeSource）
  install-claude    装 claude code（官方原生脚本，非 npm）
  push-config       投递 api_key + base_url + 模型映射 + git_token
  verify-api        /v1/models + 真发一次推理（两段都过才算通）
  install-plugins   加 5 个 marketplace + 装 5 个插件 + disable 1 个
  install-tooling   codex / bun / agent-browser / rtk / LSP（对齐 lingmiao_init.rs）
  install-tailscale 装 tailscale（LM_TS_AUTHKEY 可自动入网）
  bootstrap         让远端 claude 自己装 CloudCLI 并起服务
                    默认绑 127.0.0.1（公网机器初始无账号，先到先得）；
                    要对外暴露加 --bind 0.0.0.0，且须自己管好防火墙/安全组
  all               probe → node → claude → config → verify → plugins → tooling → bootstrap

环境变量: LM_SSH_PASSWORD  LM_SUDO_PASSWORD  LM_TS_AUTHKEY

从本机访问只监听 127.0.0.1 的远端服务（零暴露）：
  ssh -N -L 3001:127.0.0.1:3001 <user>@<host>   # 然后开 http://localhost:3001`;

const TABLE = {
  probe: cmdProbe,
  "install-node": cmdInstallNode,
  "install-claude": cmdInstallClaude,
  "push-config": cmdPushConfig,
  "verify-api": cmdVerifyApi,
  "install-plugins": cmdInstallPlugins,
  "install-tooling": cmdInstallTooling,
  "install-tailscale": cmdInstallTailscale,
  bootstrap: cmdBootstrap,
  all: cmdAll,
};

if (!cmd || cmd === "help" || !TABLE[cmd]) {
  console.log(HELP);
  process.exit(cmd && cmd !== "help" ? 1 : 0);
}
// 第二个参数透传原始 opts：目前只有 bootstrap 用（`--bind`），其余子命令忽略它。
await TABLE[cmd](requireHost(opts), opts);

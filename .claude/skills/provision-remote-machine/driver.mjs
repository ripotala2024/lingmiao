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
need_node=1
if command -v node >/dev/null 2>&1; then
  cur=$(node -v | sed 's/^v//' | cut -d. -f1)
  if [ "$cur" -ge ${MIN_NODE_MAJOR} ] 2>/dev/null; then need_node=0; echo "node v$cur 已满足"; fi
fi
need_git=1
command -v git >/dev/null 2>&1 && { need_git=0; echo "git 已存在"; }

if [ "$need_node" = 1 ] || [ "$need_git" = 1 ]; then
  ${S}apt-get update -qq
  ${S}apt-get install -y -qq curl ca-certificates gnupg git
fi
if [ "$need_node" = 1 ]; then
  curl -fsSL https://deb.nodesource.com/setup_${MIN_NODE_MAJOR}.x | ${S}-E bash - >/dev/null
  ${S}apt-get install -y -qq nodejs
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

// 官方原生安装脚本，**不是 npm**（照 lingmiao_init.rs::claude_install_command）。
// `lingmiao_init.rs:40` 的注释：「@anthropic-ai/claude-code 不再走 npm,
// 改由 lingmiao_init_claude 走官方原生安装脚本」——原生版自带后台自动更新。
// 装进 ~/.local/bin,所以不需要 sudo,但要把那个目录加进 PATH 后续步骤才找得到。
async function cmdInstallClaude(t) {
  const script = `
set -eu
export PATH="$HOME/.local/bin:$PATH"
if command -v claude >/dev/null 2>&1; then
  echo "claude 已存在：$(claude --version 2>/dev/null | head -1)"
else
  curl -fsSL https://claude.ai/install.sh | bash
fi
# 原生安装落在 ~/.local/bin，非交互 shell 的 PATH 里常常没有它
grep -qs 'HOME/.local/bin' ~/.bashrc || echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc
"$HOME/.local/bin/claude" --version 2>/dev/null || claude --version
`;
  const r = await remote(t, script, { quiet: true });
  if (r.code !== 0) {
    process.stderr.write(r.out + r.err);
    die(`claude 安装失败 (exit ${r.code})`);
  }
  console.log(r.out.trim().split("\n").slice(-2).join("\n"));
  console.log("✓ claude 就绪（原生安装）");
}

// lingmiao_init.rs 的 npm / bun / browser / rtk / lsp 五个步骤。
// 全部幂等、各自独立报结果——其中一个失败不该挡住其余（实测 pyright 的
// python-lsp-server 在最小容器里会因为缺 pip 而失败，但那不影响 claude 可用）。
async function cmdInstallTooling(t) {
  const S = sudoPrefix(t);
  const steps = [
    ["npm 全局包", `${S}npm install -g --registry=https://registry.npmmirror.com ${NPM_PACKAGES.join(" ")}`],
    ["bun", `command -v bun >/dev/null 2>&1 && echo "bun 已装" || ${S}npm install -g --registry=https://registry.npmmirror.com bun`],
    ["agent-browser", `${S}npm install -g --registry=https://registry.npmmirror.com agent-browser && agent-browser install`],
    ["rtk", `command -v rtk >/dev/null 2>&1 && echo "rtk 已装" || curl -fsSL https://raw.githubusercontent.com/rtk-ai/rtk/refs/heads/master/install.sh | sh`],
    ["lsp-ts", `${S}npm install -g --registry=https://registry.npmmirror.com typescript-language-server typescript`],
    // macOS PEP 668 的注释在 lingmiao_init.rs:1545；Ubuntu 24.04 同样 externally-managed
    ["lsp-py", `pipx install python-lsp-server || pip install --user python-lsp-server || ${S}apt-get install -y -qq python3-pylsp || echo "SKIP python-lsp"`],
  ];
  const script = [
    "set -u",
    'export PATH="$HOME/.local/bin:$PATH"',
    ...steps.map(([n, c]) => `echo "LM_STEP=${n}"; { ${c}; } 2>&1 | tail -3 && echo "LM_OK=${n}" || echo "LM_FAIL=${n}"`),
  ].join("\n");

  const r = await remote(t, withSudoEnv(t, script), { quiet: true });
  const ok = [...r.out.matchAll(/^LM_OK=(.+)$/gm)].map((m) => m[1]);
  const fail = [...r.out.matchAll(/^LM_FAIL=(.+)$/gm)].map((m) => m[1]);
  if (ok.length) console.log(`✓ 成功: ${ok.join(", ")}`);
  if (fail.length) console.error(`⚠ 失败: ${fail.join(", ")}（看下面输出）`);
  if (fail.length) process.stderr.write(r.out);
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
claude --dangerously-skip-permissions -p 'reply with exactly: PONG' 2>&1 | tail -3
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

// `claude plugin` 失败时返回 **exit 0**（实测：git 缺失导致 clone ENOENT，
// 输出 "✘ Failed to add marketplace" 而 $? 仍是 0）。所以不能靠退出码判断，
// 必须抓输出里的 ✘ / Failed，并最后用 `plugin list` 核对真实结果。
async function cmdInstallPlugins(t) {
  const { gitToken } = await loadCreds();
  const lines = [
    "set -u",
    `command -v git >/dev/null 2>&1 || { echo "LM_FATAL=git-missing"; exit 1; }`,
    ...MARKETPLACES.map(([n, u, meta]) =>
      `echo "LM_STEP=mp:${n}"; claude plugin marketplace add ${shq(marketplaceUrl(u, meta, gitToken))} 2>&1 | tail -2`),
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
// 包名与安装命令照 install.rs:22 / :164 的既定事实给，不让远端 agent 猜。
// 实测给「npm 全局包 cloudcli」这种模糊描述，它会去 registry 查、发现
// 名字不对，然后停下来问——白烧一轮。
const CLOUDCLI_PKG = "@cloudcli-ai/cloudcli";

async function cmdBootstrap(t) {
  const S = sudoPrefix(t);
  const prompt = [
    "你在一台刚装好 node 22 和 claude 的 Ubuntu 服务器上做一次性环境初始化。",
    `任务：1) 用 \`${S}npm install -g --registry=https://registry.npmmirror.com ${CLOUDCLI_PKG}\` 安装 CloudCLI 并验证 \`cloudcli --version\`；`,
    "2) 启动 CloudCLI 服务并确认它监听成功（marker 在 ~/.cloudcli/local-server.json）；",
    "3) 报告 node / claude / cloudcli 三者版本与服务监听地址。",
    "约束：只做上述三件事，不改动系统其他配置，不安装 nginx，不改 npm prefix。",
    "sudo 已配好免密环境变量，直接用上面给的命令即可。",
    "每一步失败就停下并报告原因，不要绕路、不要反问我。",
  ].join("");
  // withSudoEnv 写出的 askpass 对 claude 起的子进程同样有效（SUDO_ASKPASS
  // 是导出的环境变量），所以远端 agent 跑 sudo 不会卡在密码提示上。
  const script = `
set -u
export PATH="$HOME/.local/bin:$PATH"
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
  console.log("✓ bootstrap 结束");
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
  all               probe → node → claude → config → verify → plugins → tooling → bootstrap

环境变量: LM_SSH_PASSWORD  LM_SUDO_PASSWORD  LM_TS_AUTHKEY`;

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
await TABLE[cmd](requireHost(opts));

---
name: provision-remote-machine
description: 给一台裸机 Linux 服务器远程装好灵妙的开发环境。触发词：加机器、添加服务器、新机器、裸机、provision、远程装 claude、远程装环境、给服务器装 claude code、服务器初始化、远程部署环境、bootstrap 远程机器。SSH 上去装 node 22+ / git / claude code，投递 api_key 与 git_token，装 5 个 marketplace 插件，再让远端 claude 自己装 CloudCLI。
---

# 远程裸机 provisioning

调试工具，**不是 APP 功能**。灵妙 APP 里的远程服务器只登记「现成的 CloudCLI 服务」
（http 地址 + 应用账号），这样简单易懂；要给裸机装环境时用这个脚本。

为什么不做进 APP：远程卡片存的是 CloudCLI 服务的 http 地址和应用账号，
没有 SSH 通道。给 APP 加 SSH 编排要带上凭据存储、host key 校验、多发行版
命令矩阵、半装状态恢复——而这些只在「我自己加机器」时用一次。

驱动器：`.claude/skills/provision-remote-machine/driver.mjs`（路径相对仓库根）。

## 前置

本机需要 `node`（已有 v22）、`ssh`。密码认证还要 `sshpass`：

```bash
brew install sshpass
```

本机 `~/.lingmiao/lingmiao.json` 必须已有 `api_key`（灵妙里配过）。
三个参数的单一真相源是这个文件（`src-tauri/src/common_config.rs:29`
的 `LingmiaoCredentials`）——不是 `app_settings`，也不是
`~/.claude/settings.json`。

## 用法（agent 主路径）

密码走环境变量，不进命令行（避免 ps 可见 + shell history）：

```bash
export LM_SSH_PASSWORD='你的密码'          # 密钥认证就不用设
export LM_SUDO_PASSWORD='sudo 密码'        # 不设则沿用 LM_SSH_PASSWORD
node .claude/skills/provision-remote-machine/driver.mjs probe \
  --host 1.2.3.4 --port 22 --user ubuntu
```

全部子命令（都幂等，可重复跑）：

| 子命令 | 作用 |
|---|---|
| `probe` | 只读探测 OS / arch / node / claude / tailscale / sudo / 网络 |
| `install-node` | 装 node 22+（NodeSource）**和 git** |
| `install-claude` | 装 claude code，**官方原生脚本不是 npm** |
| `push-config` | 白名单重建远端 `settings.json`（含模型映射）+ cnb git 凭据 |
| `verify-api` | 两段验证：`/v1/models` + **真跑一次推理** |
| `install-plugins` | 加 5 个 marketplace + 装 5 个插件 + disable 1 个 |
| `install-tooling` | codex / bun / agent-browser / rtk / LSP（对齐 `lingmiao_init.rs`） |
| `install-tailscale` | 装 tailscale（`LM_TS_AUTHKEY` 可自动入网） |
| `bootstrap` | 让远端 claude 自己装 CloudCLI 并起服务 |
| `all` | 按序跑完上面除 tailscale 外的全部 |

典型一次性加机器：

```bash
export LM_SSH_PASSWORD='...'
D=.claude/skills/provision-remote-machine/driver.mjs
node $D probe          --host 1.2.3.4 --user ubuntu
node $D install-node   --host 1.2.3.4 --user ubuntu
node $D install-claude --host 1.2.3.4 --user ubuntu
node $D push-config    --host 1.2.3.4 --user ubuntu
node $D verify-api     --host 1.2.3.4 --user ubuntu   # 两段都过再往下
node $D install-plugins --host 1.2.3.4 --user ubuntu
node $D install-tooling --host 1.2.3.4 --user ubuntu
node $D bootstrap      --host 1.2.3.4 --user ubuntu
```

## 清单的权威产地

`MARKETPLACES` / `INSTALL_PLUGINS` / `DISABLE_PLUGINS` / `NPM_PACKAGES`
照抄 **`src-tauri/src/lingmiao_init.rs`**（文件开头四个 const），
**不是**本机 `~/.claude/settings.json` 的 `enabledPlugins`。
改了那个文件，这边要跟着改。

覆盖的是 `lingmiao_init.rs` 八个步骤里的七个：

| 步骤 | 对应子命令 |
|---|---|
| `claude`（原生安装） | `install-claude` |
| `market`（市场 + 插件） | `install-plugins` |
| `npm`（`@openai/codex`） | `install-tooling` |
| `bun`（记忆服务依赖） | `install-tooling` |
| `browser`（agent-browser + Chromium） | `install-tooling` |
| `rtk`（Token 压缩） | `install-tooling` |
| `lsp`（ts + python） | `install-tooling` |
| `git`（残留清理） | 不做——那是针对存量本机环境的清理 |

密钥认证把 `--key ~/.ssh/id_ed25519` 加上，并且不设 `LM_SSH_PASSWORD`。

**参数不能用 shell 变量塞一整串**：`H="--host x --user y"; node $D probe $H`
会被 `parseArgs` 当成单个 token，报 `✗ 缺少 --host`。逐个写出来。

## 本地验证（podman 靶机）

这套脚本就是在下面这个靶机上逐条跑通的：

```bash
podman machine start Sirius-Podman-Machine
mkdir -p /tmp/lm-bootstrap-test && cat > /tmp/lm-bootstrap-test/Dockerfile <<'EOF'
FROM ubuntu:24.04
RUN apt-get update && apt-get install -y openssh-server sudo curl ca-certificates && rm -rf /var/lib/apt/lists/*
RUN mkdir -p /run/sshd && \
    useradd -m -s /bin/bash lmtest && \
    echo 'lmtest:testpass123' | chpasswd && \
    usermod -aG sudo lmtest && \
    echo 'lmtest ALL=(ALL) ALL' > /etc/sudoers.d/lmtest
EXPOSE 22
CMD ["/usr/sbin/sshd","-D","-e"]
EOF
podman build -t lm-bootstrap-target:latest /tmp/lm-bootstrap-test/
podman run -d --name lm-target -p 2222:22 lm-bootstrap-target:latest

export LM_SSH_PASSWORD=testpass123
node .claude/skills/provision-remote-machine/driver.mjs all \
  --host 127.0.0.1 --port 2222 --user lmtest
```

实测结果（Ubuntu 24.04 aarch64 全新容器，全链路）：

- node v22.23.4、git 2.43.0、claude 2.1.310（原生）、bun 1.4.4、tailscale 1.104.2
- `install-tooling` 6/6：codex / bun / agent-browser / rtk /
  typescript-language-server / pylsp 全部 `command -v` 可见
- `verify-api`：`models_http=200 / models=20`，真实推理返回 `PONG`
- `plugin list` 5/5（含私有源 `aib@lingmiaoai`）
- `bootstrap`：远端 agent 自主装上 `@cloudcli-ai/cloudcli`（950 包约 4 分钟），
  起服务后 pid 监听 `0.0.0.0:3001`，`http://localhost:3001/` 返回 200，
  marker 写在 `~/.cloudcli/local-server.json`

bootstrap 跑完后远端 agent 报了两件值得注意的事（它自己发现的）：
CloudCLI **绑 0.0.0.0 且 `/api/auth/status` 是 `needsSetup:true`**——
谁先碰到 3001 谁就能占管理员账号，而这工具能对整机跑 claude，
所以装完要立刻完成 setup 或防火墙挡住 3001；另外它用 `nohup` 起的，
**重启不活**，要常驻得自己加 systemd unit。

清理：`podman rm -f lm-target`。

## Gotchas（都是实际踩到的）

- **`sudo -S` 和管道不兼容，一律用 `-A` + `SUDO_ASKPASS`。**
  `curl ... | echo "$PW" | sudo -S bash -` 里 echo 会吃掉 curl 的输出，
  sudo 拿到密码、bash 把密码当命令执行，报 `testpass123: command not found`
  （exit 127），跟权限毫无关系。askpass 不碰 stdin，管道/heredoc 都安全。

- **`claude plugin` 失败时返回 exit 0。** 缺 git 时 marketplace add 报
  `✘ Failed to add marketplace: ... Executable not found in $PATH: "git"`
  而 `$?` 仍是 0。所以 driver 抓输出里的 `✘ / Failed`，并用 `plugin list`
  核对真实结果——别信「流程跑完」。

- **`claude -p` 在 API 出错时也返回 exit 0。** 网关出错时输出
  `API Error: 503 No available providers` 而退出码为 0。不抓文本就会把
  「一句话都没执行」报成 bootstrap 成功。

- **`503 No available providers` 几乎总是模型名问题，不是网关故障。**
  灵妙网关的 `/v1/models` 里**没有 claude-\* 系列**（只有 gemini / gpt /
  mog 等 20 个）。本机能用 claude 是靠 `settings.json` 的
  `ANTHROPIC_DEFAULT_SONNET_MODEL` / `ANTHROPIC_DEFAULT_HAIKU_MODEL`
  映射到网关真有的模型。所以这两项 + 顶层 `model` 必须跟着带过去，
  且**照抄本机实际值，不要自己编默认值**。
  踩过：白名单漏掉映射又写死 `model: "sonnet"`，远端请求一个网关不认识的
  模型 → 503，而那个措辞看起来像服务端挂了，于是把配置 bug 当成网关故障。

- **`verify-api` 必须真跑一次推理，光看 `/v1/models` 不够。**
  列表返回 200 只证明 key 有效和网络通，它对「配置里的模型不在列表里」
  一无所知——上一条那个 bug 下 `/v1/models` 照样 200。现在加了
  `claude -p 'reply with exactly: PONG'`，并打印 `model_cfg` /
  `sonnet_map` 便于对照。

- **bootstrap 的 prompt 要把包名和 sudo 方式直接给出。**
  给「npm 全局包 cloudcli」这种模糊描述，远端 agent 会去 registry 查、
  发现名字不对、再发现写不进 `/usr/lib/node_modules`，然后停下来反问——
  白烧一轮。真实包名是 `@cloudcli-ai/cloudcli`（`install.rs:22`）。
  `SUDO_ASKPASS` 是导出的环境变量，对 claude 起的子进程同样有效。

- **git 必须和 node 一起装，且幂等检查要逐项做。** 原来写成「node 已满足
  就 early-exit」，于是在已有 node 的机器上 git 永远装不上，而缺 git 会让
  插件安装静默失败。两个目标共用一个 early-exit = 其中一个永远不执行。

- **cnb.cool 私有源要 `token:<git_token>` 两段，用户名字面量就是 `token`。**
  只放 token 一段会得到 `remote: token:` + `repository not found`——
  看起来像仓库不存在，实际是认证没过。

- **`~/.git-credentials` + `credential.helper store` 对 claude 的内部 git
  调用无效。** claude 调 git 时带 `-c core.askPass=` 并禁用 terminal prompts，
  私有源直接报 `could not read Username ... terminal prompts disabled`。
  所以私有 marketplace 的 token 必须内嵌进 URL。

- **远端 settings.json 必须白名单重建，不能复制本机那份。** 本机有 5 条
  绝对路径（hooks / statusLine / 插件 cache 带版本号）、一堆 CI 注入的
  `CNB_*`、连 `env.PWD` 都在里面。白名单必须**显式枚举**：claude 的 key
  会随版本增加，黑名单漏一个就把本机路径或密钥带过去。
  当前白名单只有 `env.ANTHROPIC_API_KEY` / `env.ANTHROPIC_BASE_URL` /
  `model` / `theme` / `autoCompactEnabled`。

- **`context-mode@context-mode` 已并入 aib，不要装。** 本机
  `enabledPlugins` 里那条是死条目（`extraKnownMarketplaces` 里没有对应源）。

- **claude 走官方原生脚本，不是 npm。** `lingmiao_init.rs:40` 的注释写明
  「不再走 npm，改由官方原生安装脚本」——原生版自带后台自动更新。
  命令是 `curl -fsSL https://claude.ai/install.sh | bash`，装进
  `~/.local/bin`，**不需要 sudo**。但非交互 shell 的 PATH 里常常没有那个
  目录，所以每个后续步骤的脚本开头都要
  `export PATH="$HOME/.local/bin:$PATH"`，否则 `claude: command not found`。

- **`plugin disable` 的输出要自己开一个判定窗口。** 不开的话它对「没装过
  的插件」报的错会落在上一个 `LM_STEP` 窗口里，把**装好的** codex 误报成
  失败（实测过）。driver 里用 `LM_SKIP:` 前缀让它永不进失败判定。
  另外 `already installed` 是成功语义（带 ✔），也要显式排除。

- **不装 nginx。** `tailscale serve` 直接给 HTTPS（MagicDNS 域名 + 自动
  证书），不用自备域名、不用暴露端口到公网。少一个组件要维护。

- **SSH 密码认证偶发 `Permission denied (publickey,password)`** 而密码是对的
  （连续调用时出现）。driver 对 exit 255 + 认证文案自动重试 2 次。

- **用 `StrictHostKeyChecking=accept-new`，known_hosts 单独存
  `~/.lingmiao/provision-known-hosts`。** 不用 `=no`——这个脚本会把
  `api_key` 和 `git_token` 投到目标机，中间人拿到的是全套凭据。
  TOFU 存独立文件，不污染用户的 `~/.ssh/known_hosts`。

- **`bootstrap` 让远端跑 `--dangerously-skip-permissions`。** 那台机器上
  就有一个能 sudo 的无人监督 agent，prompt 是唯一边界。driver 里限定成
  一次性任务（装 CloudCLI、起服务、报版本），装完即止，不做常驻。

## Troubleshooting

| 症状 | 原因 / 处理 |
|---|---|
| `✗ 缺少 --host` | 参数被 shell 变量塞成单 token，逐个写出来 |
| `testpass123: command not found` (exit 127) | 用了 `sudo -S`，改 `-A` + askpass |
| `✗ 读不到 ~/.lingmiao/lingmiao.json` | 灵妙里还没配过 api_key |
| `probe` 里 `sudo=no` | 目标用户没 sudo 权限，`install-node` 必失败 |
| `models_http=fail` | 远端连不到网关，先查目标机出网 |
| `models_http=200` 但推理报 `503 No available providers` | **模型名问题，不是网关故障**。对照输出里的 `model_cfg` / `sonnet_map` 是否在 `/v1/models` 列表里；灵妙网关没有 claude-\* 系列，靠 `ANTHROPIC_DEFAULT_*_MODEL` 映射 |
| bootstrap 里远端 agent 反问「包名是什么」 | prompt 没给够事实，包名是 `@cloudcli-ai/cloudcli` |
| `⚠ plugin list 显示没装上任何插件` | 远端缺 git，跑 `install-node` 补 |
| `失败 1 项: pg:aib@lingmiaoai` | cnb token 无效或过期，查 `lingmiao.json` 的 `git_token` |
| `claude: command not found`（node 明明装了） | 原生安装在 `~/.local/bin`，脚本开头缺 `export PATH="$HOME/.local/bin:$PATH"` |
| `install-tooling` 里 `lsp-py` 失败 | Ubuntu 24.04 是 PEP 668 externally-managed；driver 已按 pipx → pip --user → apt python3-pylsp 三级回退，全失败才报 |
| `Permission denied (publickey,password)` 重试后仍失败 | 密码/密钥真的不对，或目标禁用了密码认证 |

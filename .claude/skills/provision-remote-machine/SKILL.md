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
| `bootstrap` | 让远端 claude 自己装 CloudCLI 并起服务（默认绑 127.0.0.1，`--bind 0.0.0.0` 才对外）|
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

## 装完之后：入网与给人访问

`install-tailscale` 只负责把 tailscale **装上**。**没给 `LM_TS_AUTHKEY` 时它不入网**
（driver.mjs 里那条分支只打印一行提示，退出码仍是 0——又一个「判据不能取退出码」
的实例）。判据是本机 `tailscale status` 里出不出现这台机器，不是脚本有没有报错。

补入网，在远端跑：

```bash
sudo tailscale up --ssh      # 打印授权 URL，浏览器用自己账号确认
```

或者 provisioning 时就带上 authkey 免交互（后台 Settings → Keys 生成）：

```bash
export LM_TS_AUTHKEY='tskey-auth-...'
node $D install-tailscale --host 1.2.3.4 --user ubuntu
```

### 给同事访问测试环境

**`100.x.y.z` 直接发给同事没用。** 那是 CGNAT 段地址，只在本人 tailnet 内可路由；
不在同一个 tailnet 的人既不是「被防火墙挡住」，是这个地址在他那边根本无法寻址。
三条路，按场景选：

| 场景 | 做法 |
|---|---|
| 同事愿意装 tailscale、要反复访问 | **设备共享**（下面详述），推荐 |
| 测试环境不含敏感数据、机器有公网 IP | 云厂商安全组放行那个端口，发 `http://公网IP:端口` |
| 临时给人看一眼、对方什么都不想装 | `tailscale funnel --bg --https=443 localhost:<端口>`，**用完 `off` 关掉** |

**CloudCLI 的 3001 只能走设备共享**，另外两条都不行：它暴露的是整机会话历史全文
加一个 7 天不可吊销的 JWT（见 [[cloudcli-ws-protocol-verified]]）。
放行安全组或开 funnel 等于把所有项目的会话和 claude 执行权交出去。
funnel 只对干净的测试端口用，且它是**真公网**，会被扫描器发现。

### 设备共享（双向、按设备粒度）

**CLI 没有 `share` 子命令**（核实过子命令列表，`tailscale share` 报
`unknown subcommand`）。只能在 [login.tailscale.com](https://login.tailscale.com)
→ Machines → 选机器 → `Share`，填邮箱或生成邀请链接。

- **一台机器可分别共享给多人**，每条共享关系独立，可单独撤销。
- **被共享的外部用户不占自己 tailnet 的用户额度**，共享本就是为跨 tailnet
  协作设计的；但设备数会占。具体额度看后台当前方案（商业条款会变，别记死数字）。
- **同事的机器也能共享给我**，完全对称。共享是**单向、按设备**的：
  他给我一台 ≠ 我能看到他其他机器，也 ≠ 他能访问我的机器。每台每向都要单独开。
- 邀请链接本身就是凭据，别发公开场合。

四个实际会碰到的点：

- **MagicDNS 名对共享设备不通用。** 访问共享过来的机器要用 IP，
  `<名字>.tail4c7ee3.ts.net` 是**自己** tailnet 的后缀，对方机器不在这个后缀下。
  连带后果：`tailscale serve` 的证书签的是自己的 MagicDNS 名，
  **被共享用户用 IP 访问会撞证书不匹配**——共享场景下实际是 HTTP + IP。
- **两边的 100.x 地址可能撞**（每个 tailnet 独立分配该段）。tailscale 共享时会
  重新分配一个不冲突的地址，所以看到对方机器显示成意外 IP 是正常的，不是出错。
- **对方 ACL 仍然管事。** 连不上某个端口时先问他那边的 ACL，不是自己这边的问题。
- **本机 clash 配置已兼容**：`IP-CIDR,100.64.0.0/10,DIRECT` 覆盖整段，
  不管对方设备分到哪个 100.x 都走直连。详见
  [[cloudcli-remote-access-tailscale-feasibility]]。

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
- `bootstrap`：远端 agent 自主装上 CloudCLI（950 包约 4 分钟），
  起服务后 pid 监听 `0.0.0.0:3001`，`http://localhost:3001/` 返回 200，
  marker 写在 `~/.cloudcli/local-server.json`

> 注：那次靶机验证跑的是 npm 官版（当时 driver 的源还指着 npm）。
> 现已改为从灵妙私有 OSS 装，装完由 driver 核对版本号是四段。

bootstrap 跑完后远端 agent 报了两件值得注意的事（它自己发现的）：
CloudCLI **绑 0.0.0.0 且 `/api/auth/status` 是 `needsSetup:true`**——
谁先碰到 3001 谁就能占管理员账号，而这工具能对整机跑 claude，
所以装完要立刻完成 setup 或防火墙挡住 3001；另外它用 `nohup` 起的，
**重启不活**，要常驻得自己加 systemd unit。

清理：`podman rm -f lm-target`。

## 公网机器：3001 不要裸露

`bootstrap` **默认让服务绑 `127.0.0.1`**，要对外暴露得显式 `--bind 0.0.0.0`。

原因不是洁癖。CloudCLI 默认绑 `0.0.0.0`
（`server/index.ts`: `HOST = process.env.HOST || '0.0.0.0'`），而首次启动时
`/api/auth/status` 是 `needsSetup: true`——**谁先碰到端口谁就永久占住管理员账号**：
`auth.service.ts` 的 `register` 在事务里查 `hasUsers()`，一旦为真，后续注册**一律被拒**。
这不是「改密码」能挽回的状态。而那个账号能在这台机器上以
`--dangerously-skip-permissions` 跑 claude，机器里还放着 `api_key` 与 `git_token`。

云主机常常 `firewalld` 未运行、iptables 全 ACCEPT（TencentOS 4 实测如此），
所以**安全组一开，3001 就是完全裸露**。

### 验证走 SSH 隧道（零暴露）

```bash
ssh -N -L 3001:127.0.0.1:3001 root@<host>       # 保持前台
# 另开一个终端 / 浏览器：
open http://localhost:3001
```

隧道里的 `localhost:3001` 和在那台机器上访问完全等价，但端口一刻也没对公网开过。
灵妙的远程卡片也可以直接填 `http://localhost:3001` 走隧道联调。

### 真要对外开

顺序不能错：**先开端口 → 立刻完成 setup 占住管理员账号 → 再做别的**。
中间那个窗口越短越好，不能「先开着明天再说」。

更稳的是 tailscale（`install-tailscale`）：3001 只对 tailnet 开，
手机 / iPad 装 Tailscale App 登同账号即可访问，且**后续任何新端口零配置可达**
（比如让 CloudCLI 起的测试环境监听了别的端口，不用再动安全组）。
注意两件事：① 服务得绑 `0.0.0.0` 才能被 tailnet 邻居访问，绑 `127.0.0.1` 不行；
② **装 tailscale 不等于关掉公网 3001**，那一步仍要做。

### 钉钉小程序 / PWA 推送要 HTTPS

CloudCLI 只有纯 HTTP（`server/index.ts:85` 是 `http.createServer`，无 TLS）。
小程序的网络请求强制 HTTPS 且域名要在钉钉开放平台白名单备案，所以
**公网开 3001 对那个用途仍然不够**，要前置一层 TLS 终结：
`tailscale serve`（MagicDNS 域名 + 自动证书，但域名是 `*.ts.net`）
或自备域名 + caddy/nginx + Let's Encrypt。两种都不需要裸露 3001。

---

## Gotchas（都是实际踩到的）

- **`sudo -S` 和管道不兼容，一律用 `-A` + `SUDO_ASKPASS`。**
  `curl ... | echo "$PW" | sudo -S bash -` 里 echo 会吃掉 curl 的输出，
  sudo 拿到密码、bash 把密码当命令执行，报 `testpass123: command not found`
  （exit 127），跟权限毫无关系。askpass 不碰 stdin，管道/heredoc 都安全。

- **pipeline 的退出码取最右侧命令，`| tail -3 && echo OK` 恒为成功。**
  `install-tooling` 原来写成 `{ cmd; } 2>&1 | tail -3 && echo LM_OK || echo LM_FAIL`,
  而 `$?` 来自 `tail`——它几乎永远是 0,于是那六步**全都无条件报成功**。
  实测报 `lsp-py` 成功而 `command -v pylsp` 是空的,其余五步只是恰好真装上了
  才没被发现。加 `set -o pipefail` 后立刻抓出了 agent-browser 的下载超时。
  这和「`claude plugin` 失败返回 exit 0」是同一类坑:**判据取错了位置**。

- **Chromium 必须从 npmmirror 下,官方源在境内下不来(59 倍差距)。**
  `agent-browser install` 从 `storage.googleapis.com` 拉 191MB 的
  Chrome for Testing。实测腾讯云广州:15s 只传 3.1MB,重试 3 次全部
  `operation timed out`;而 `cdn.npmmirror.com/binaries/chrome-for-testing/<ver>/linux64/chrome-linux64.zip`
  是**完全同版本**,15s 传 181.8MB、整包 16s 下完。
  (`mirrors.huaweicloud.com` 的 HEAD 返 200 但实际传不动,别被 200 骗。)

  agent-browser **没有**可覆盖下载源的环境变量(翻过二进制,只有
  `PLAYWRIGHT_BROWSERS_PATH` 这个路径变量),所以 driver 改为**自己下、自己放**,
  不调它的 `install`。落点经 `agent-browser doctor` 实测确认:
  `~/.cache/puppeteer/chrome/linux-<版本>/chrome-linux64/chrome`——doctor 对这个
  位置报 `pass`,所以是它真正查的地方;`install` 之所以放好了还想下载,是因为它
  **无条件重下**,不是找不到。

- **Chrome 跑不起来通常是缺系统库,不是没装上。**
  缺 `libasound.so.2` 报 `error while loading shared libraries`——这正是
  `--with-deps` 覆盖的部分。RHEL 侧要 `alsa-lib atk at-spi2-atk at-spi2-core
  cups-libs libdrm libX{composite,damage,fixes,randr,11,ext,i} libxkbcommon
  mesa-libgbm pango nss nspr`。root 下还必须 `--no-sandbox`,且要写进
  `~/.agent-browser/config.json`——命令行 `--args` 在 daemon 已起时会被忽略
  (`⚠ --args ignored: daemon already running`,得先 `agent-browser close`)。

- **`command -v` 对「壳装上了、引擎没下来」会骗你。**
  `agent-browser` 的 CLI 装上后 `command -v` 就命中,但 `agent-browser install`
  下的 Chromium(上百 MB,境内常超时)可能根本没下来——实测壳是 0.27.0 而
  `~/.cache/ms-playwright/` 是空的。判据改成「缓存目录非空」,并对下载重试 3 次
  (超时是量大+抖动,不是地址错,重试真能过)。

- **最小镜像可能连 pip 都没有。** TencentOS 4 实测 `pipx` / `pip3` / `pip` 全不存在,
  `python3 -m pip` 报 `No module named pip`,于是 `lsp-py` 的整条回退链一级都走不通。
  现在先尝试补装 `python3-pip` 再进回退链。另外**结尾不许用 `|| echo "SKIP"`**
  ——那会把「全失败」的退出码吃成 0。

- **`install-tailscale` 不给 authkey 就只装不入网，且退出码是 0。**
  那条分支只 `echo` 一句「跳过 tailscale up」，脚本照常报 `✓ tailscale 就绪`
  ——「就绪」指的是二进制装上了，不是入网了。而没入网的机器**不能共享给任何人**，
  也不在自己的 `tailscale status` 里。判据取本机 `tailscale status` 的 peer 列表，
  不取这个子命令的退出码。同一类坑的第四例。

- **`claude plugin` 失败时返回 exit 0。** 缺 git 时 marketplace add 报
  `✘ Failed to add marketplace: ... Executable not found in $PATH: "git"`
  而 `$?` 仍是 0。所以 driver 抓输出里的 `✘ / Failed`，并用 `plugin list`
  核对真实结果——别信「流程跑完」。

- **GitHub 镜像必须走 git 的 `insteadOf`，不能把前缀拼进 marketplace URL。**
  claude 对官方源名字有保留校验：`anthropic-agent-skills` 只接受
  `github.com/anthropics/` 开头的 URL，喂它
  `https://ghfast.top/https://github.com/anthropics/skills.git` 会被拒
  （`The name '...' is reserved for official Anthropic marketplaces`）。
  正确做法是 `git config --global url."<镜像>/https://github.com/".insteadOf
  "https://github.com/"`——claude 看到的仍是原始 URL（校验过关），git 在传输
  层才换成镜像。driver 的 `ghMirrorPrelude()` 做这件事，并在报告里打印走的是
  直连还是哪个镜像（镜像寿命很短，排查时第一个要知道的就是这个）。

- **镜像探测必须真传一次包体，`git ls-remote` 会骗你。**
  ls-remote 只做一次握手，在「握手秒通但传输中途断流」的链路上照样返回 0。
  实测腾讯云广州：探测报「直连可用」，而实际 clone 报 `fatal: early EOF`——
  **仓库越大越容易断**，于是 `skills`（小）装上了、`claude-plugins-official`
  （大）没装上，看起来像那个源特殊，其实只是体积过了阈值。driver 改用
  `git clone --depth 1` 打 `claude-plugins-official`（清单里最脆的那个）当探针。

- **镜像站寿命很短，`GH_MIRRORS` 是会过期的清单。**
  2026-10-26 实测（腾讯云广州）：`ghfast.top` 7s 可用、`gh-proxy.com` 17s 可用；
  `ghproxy.net` / `hub.fastgit.xyz` / `kkgithub.com` / `gitclone.com` 全失败。
  全不通时 driver 不中断、只告警——cnb 私有源不受影响，换一个填进 `GH_MIRRORS` 即可。

- **marketplace 会停在「半加」状态**：源在 `marketplace list` 里，但插件清单是空的，
  装插件报 `Plugin "x" not found in marketplace "y"`。claude 自己的提示就是
  `try marketplace update`，driver 已在 add 失败后补一次 update。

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

- **CloudCLI 必须装灵妙私有版，装成 npm 官版不会报错。**
  npm 上的 `@cloudcli-ai/cloudcli` 是上游 siteboon/claudecodeui 的官版，
  与灵妙分支**同名不同物**——灵妙要的会话接管只在私有分支里。装错源
  `cloudcli --version` 照样输出、服务照样起、面板照样显示「已安装」，
  只有接管功能静默缺失，表现是「CloudCLI 上看不到可接管的会话」。
  正确来源是阿里云 OSS：
  `npm install -g https://lingmiao-website.oss-cn-beijing.aliyuncs.com/download/cloudcli/cloudcli-latest.tgz`
  **判据是版本号段数**：私有版四段（`1.37.5.4`），官版三段。driver 在
  bootstrap 跑完后自己核一遍段数，不信远端 agent 的自述。
  清单在同目录的 `versions.json`，产地是 `../claudecodeui` 的 `release.sh`。

- **bootstrap 的 prompt 要把安装地址和 sudo 方式直接给出。**
  给「npm 全局包 cloudcli」这种模糊描述，远端 agent 会去 registry 查、
  发现写不进 `/usr/lib/node_modules`，然后停下来反问——白烧一轮。更糟的是
  它可能真的从 npm 装上官版，于是整条链路「成功」而功能是缺的。
  `SUDO_ASKPASS` 是导出的环境变量，对 claude 起的子进程同样有效。

- **`claude.ai/install.sh` 在境内云主机上会被地域封锁，且返回 200。**
  实测腾讯云广州：302 到 `claude.com/app-unavailable-in-region`，
  content-type 是 `text/html`。`curl -fsSL | bash` 把整页 HTML 当脚本执行，
  报 `syntax error near unexpected token '<'`——`-f` 挡不住（200 不是错误），
  看起来像脚本坏了而不是「这台机器连不上官方下载」。真正的产物在
  `downloads.claude.ai`，那个域名在同一台机器上**直接超时**，所以原生安装
  路径在封锁区物理不可用。driver 改为先抓到文件验 shebang，不是脚本就回退
  npmmirror 装 `@anthropic-ai/claude-code`。代价：npm 版没有后台自动更新。

- **`--dangerously-skip-permissions` 在 root 下被 claude 硬性拒绝**
  （2.1.310：`cannot be used with root/sudo privileges for security reasons`），
  而云主机默认用户常常就是 root。`verify-api` 本来不需要工具权限，去掉该
  标志即可；`bootstrap` 确实要装包，用 `IS_SANDBOX=1` 绕过，且只在
  `id -u = 0` 时设。

- **RHEL 系（TencentOS / CentOS / Alma / Rocky）走 dnf，不是 apt。**
  分支判据是 `command -v dnf|apt-get`，**不按 `/etc/os-release` 的 ID 枚举**
  ——TencentOS 的 ID 是 `tencentos`、PLATFORM_ID 是 `platform:tl4`，任何白名单
  都会漏掉下一个厂商 OS。node 走 `rpm.nodesource.com/setup_22.x`（已在
  TencentOS 4 x86_64 实测）；**不要用发行版自带的 nodejs**：tl4 的 AppStream
  只有 nodejs 20，而 `dnf module list nodejs` 在 tl4 上返回
  `No matching Modules to list`，所以 RHEL8 那套 `dnf module enable nodejs:22`
  在这里是死路。RHEL 侧包名差异：`gnupg2` 而非 `gnupg`，另需 `tar` / `which`。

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
| bootstrap 里远端 agent 反问「包名是什么」 | prompt 没给够事实，安装源是 OSS 的 `cloudcli-latest.tgz` |
| `⚠ 装成了上游官版（x.y.z 是三段）` | 远端 agent 绕路从 npm 装了官版，按提示用 OSS URL 重装 |
| `syntax error near unexpected token '<'`（装 claude 时） | `claude.ai/install.sh` 被地域封锁返回 HTML，driver 已自动回退 npm；旧版 driver 会直接炸 |
| `--dangerously-skip-permissions cannot be used with root` | claude 对 root 的自检，`bootstrap` 用 `IS_SANDBOX=1`，`verify-api` 不带该标志 |
| `apt-get: command not found` | RHEL 系机器跑了 apt 分支，确认 `pkgShellPrelude` 在该脚本里有调用 |
| `⚠ plugin list 显示没装上任何插件` | 远端缺 git，跑 `install-node` 补 |
| `fatal: early EOF`（加 marketplace 时） | 直连 GitHub 传输断流，driver 会自动切镜像；全不通则换 `GH_MIRRORS` |
| `The name '...' is reserved for official Anthropic marketplaces` | 镜像前缀拼进了 marketplace URL，必须改走 `insteadOf` 重写 |
| `Plugin "x" not found in marketplace "y"`（源却在 list 里） | 半加状态，跑 `claude plugin marketplace update y` |
| 只有大仓库的源装不上（小的能装） | 不是那个源特殊，是传输断流的体积阈值——看 driver 报的 GitHub 走哪条路 |
| `失败 1 项: pg:aib@lingmiaoai` | cnb token 无效或过期，查 `lingmiao.json` 的 `git_token` |
| `claude: command not found`（node 明明装了） | 原生安装在 `~/.local/bin`，脚本开头缺 `export PATH="$HOME/.local/bin:$PATH"` |
| `✗ Download error: operation timed out`（agent-browser） | 官方源境内下不来，driver 已改走 npmmirror；若仍失败查 `cdn.npmmirror.com` 通不通 |
| chrome 报 `error while loading shared libraries` | 缺系统库，不是没装上——补 `--with-deps` 那组包 |
| `⚠ --args ignored: daemon already running` | 先 `agent-browser close`，或把 args 写进 `~/.agent-browser/config.json` |
| `install-tooling` 里 `lsp-py` 失败 | Ubuntu 24.04 是 PEP 668 externally-managed；driver 已按 pipx → pip --user → apt python3-pylsp 三级回退，全失败才报 |
| `Permission denied (publickey,password)` 重试后仍失败 | 密码/密钥真的不对，或目标禁用了密码认证 |

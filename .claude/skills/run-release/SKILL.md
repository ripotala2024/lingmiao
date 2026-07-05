---
name: run-release
description: 发布灵妙桌面版新版本。触发词：发版、发布版本、release、打 tag、bump 版本、构建发布、上传 OSS、发钉钉通知、跟踪构建、下载安装包、写发版说明。本地在上游版本号后加 -N 纯数字小版本，push tag 触发 GitHub Actions 构建，下载 win/mac 产物传到阿里云 OSS，人工撰写发版说明并推钉钉群。
---

# 灵妙 发版技能

一条龙本地发版：`bump 版本 → commit → push tag（触发 CI）→ 跟踪构建 → 下载 win/mac 产物 → ossutil 上传 OSS → 写发版说明（人工）→ 钉钉通知`。

驱动脚本：`.claude/skills/run-release/release.mjs`（Node，无第三方依赖）。**所有有副作用的命令默认 dry-run，加 `--execute` 才真跑。** 本文所有路径相对仓库根。

## 版本方案

上游版本号（如 `0.4.4`）跟 upstream 同步，**本地发版在其后加 `-N`（纯数字）**：`0.4.4-1`、`0.4.4-2`……`plan` 命令会自动从已有 tag 算出下一个序号。

> ⚠️ **预发布号必须纯数字**。曾试过 `-fix.N` / `-f1`，但 Windows MSI(WiX) 打包要求预发布标识符纯数字且 ≤65535，非数字会报 `pre-release identifier must be numeric-only` 直接构建失败。`-N` 是合法 semver 预发布号，能过 CI `verify-version` 校验、匹配 workflow tag 正则 `v*-*`，且 MSI 能打包。若本地基线已是 `X.Y.Z-N` 形式，`plan` 推断会带偏，用 `plan --base X.Y.Z` 指定上游基线。

## 前置条件

```bash
node --version      # v22（已装）
gh auth status      # 需已登录，有 ripotala2024/lingmiao 的读写权限
ossutil --version   # 已装，~/.ossutilconfig 已配 accessKey（endpoint=oss-cn-beijing）
```

钉钉密钥：复制 `.env.example` 为 `.env`，填 `DINGTALK_WEBHOOK`（`.env` 已被 `.gitignore` 忽略）。机器人若开了「加签」再填 `DINGTALK_SECRET`。

```bash
cp .env.example .env   # 然后编辑填入真实 webhook
```

## 用法（agent 主路径）

先看要发哪个版本（只读，安全）：

```bash
node .claude/skills/run-release/release.mjs plan
```

输出形如 `建议下一个本地发版版本：0.4.4-fix.1`。**任何命令不加 `--execute` 都是 dry-run**，会打印将要做的事但不改动任何东西——先用 dry-run 走一遍确认无误，再逐步加 `--execute`。

分步执行（推荐，每步可核对）：

```bash
# 1. 写三处版本号（package.json / tauri.conf.json / Cargo.toml）并 commit
node .claude/skills/run-release/release.mjs bump 0.4.4-1 --execute

# 2. 打 tag 并 push，触发 GitHub Actions release-desktop 工作流
node .claude/skills/run-release/release.mjs tag 0.4.4-1 --execute

# 3. 跟踪构建直到全部结束（只读，每 30s 轮询，成功才继续）
node .claude/skills/run-release/release.mjs track 0.4.4-1

# 4. 下载 win/mac 产物（dmg/exe/msi）到 dist-release/
node .claude/skills/run-release/release.mjs download 0.4.4-1 --execute

# 5. ossutil 上传到 oss://lingmiao-website/app/{版本}/灵妙APP-{版本}-{平台}.{ext}
node .claude/skills/run-release/release.mjs upload 0.4.4-1 --execute

# 6. 生成发版说明骨架 docs/releases/{版本}.md（下载表自动填，更新说明留占位符）
node .claude/skills/run-release/release.mjs changelog 0.4.4-1 --execute

# 6.5 【人工】编辑 docs/releases/0.4.4-1.md 的「## 更新说明」段，用人话写清本版更新
#     （notify 会读这段发钉钉；不改占位符会被拒发）

# 7. 推钉钉群（读 .env 的 webhook + docs/releases 里你写的更新说明）
node .claude/skills/run-release/release.mjs notify 0.4.4-1 --execute
```

> **更新说明是人工写的，不从 git 提交自动生成。** `changelog` 只写骨架（版本头 + 下载表 + 更新说明占位符），你在 `docs/releases/{版本}.md` 里把「## 更新说明」段用面向用户的人话补上，`notify` 再读回这段发到钉钉群。占位符没改 `notify` 会拒发。重跑 `changelog` 会保留你已写的说明、只刷新下载表。

一键到 changelog 为止（tag→track→download→upload→changelog，notify 需人工写说明后单独跑）：

```bash
node .claude/skills/run-release/release.mjs all 0.4.4-1 --execute
# 然后编辑 docs/releases/0.4.4-1.md 的更新说明，再单独跑 notify --execute
```

> `all` 假定已经 `bump` 过（版本文件已是目标版本），且**走到 `changelog` 为止就停**——因为更新说明要人工写、`notify` 依赖它，不能在同一条命令里自动接上。dry-run 版 `all`（不加 `--execute`）会跳过 track，仅预览各步。

## 关键机制（都已对真实环境核实）

- **仓库**：本地有 `origin`(ripotala2024/lingmiao) 和 `upstream`(hanshuaikang/nezha) 两个遥控。`gh` 默认会误选 upstream，所以脚本里**所有 `gh` 调用都显式带 `-R ripotala2024/lingmiao`**。手动调 `gh` 时也务必加 `-R`。
- **CI 触发与校验**：`.github/workflows/release-desktop.yml` 监听 `v*` tag。`verify-version` job 要求 tag（去掉 `v`）**同时等于** `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 三处版本，任一不符构建直接失败——`bump` 会一次性改全三处（外加 `Cargo.lock`）。
- **产物**：构建矩阵 win-x64/win-arm64/mac-x64/mac-arm64/linux。GitHub Release 上 8 个文件，命名 `{产品名}_{版本}_{arch}.{ext}`。脚本只取 win（exe/msi）和 mac（dmg）共 6 个。
- **OSS**：`oss://website.lingmiaoai.com` 是 CDN 域名，**真实 bucket 是 `oss://lingmiao-website`**（该 bucket 存的就是 `website.lingmiaoai.com` 的站点文件）。上传前缀 `app/{版本}/`，公网访问走 `https://website.lingmiaoai.com/app/{版本}/...`。
- **钉钉**：自定义机器人 markdown 消息。开了加签则用 `HMAC-SHA256(timestamp\nsecret)` base64 后拼到 URL。

## Gotchas（踩过的坑）

- **产物名可能不含产品名**：理论上应是 `灵妙_0.4.4_x64.dmg`，但实测 fork 的 v0.4.4 产物名首字符被处理成了 `_`（`_0.4.4_x64.dmg`）。脚本用 GitHub API 返回的**真实文件名**下载，不硬编码前缀，所以两种情况都能下对。上传时才按 `灵妙APP-{版本}-{平台}` 统一重命名。
- **OSS 桶名不能带点**：直接 `ossutil ls oss://website.lingmiaoai.com/` 会报 `bucket name ... can only include lowercase letters, numbers, and -`——那是域名不是桶名。必须用 `oss://lingmiao-website`。
- **预发布号必须纯数字（Windows MSI）**：`0.4.4-fix.1` 会让 Windows x64/ARM64 的 MSI 打包失败（`optional pre-release identifier ... must be numeric-only`），其它平台照常成功、于是只有 Windows 挂、Release 不创建。必须用 `-N` 纯数字。这是实测踩出来的：初版脚本用 `-fix.N` 跑 CI 直接挂在两个 Windows job。
- **上游 tag 干扰版本推断**：`plan` 只统计 `v{base}-N` 形式的本地 tag。若当前基线已是 `X.Y.Z-N`，`baseVersion` 只剥 `-N` 后缀、剥不掉别的形态，会推出怪版本号——这时显式 `plan --base X.Y.Z`。
- **更新说明人工写**：`changelog` 生成的 `docs/releases/{版本}.md` 里「## 更新说明」是占位符，要你用面向用户的人话补上；`notify` 读这段发钉钉，占位符没改会拒发。不要指望它从 git 提交自动生成——群通知要的是人话，不是提交流水。
- **根目录 CHANGELOG.md 不要动**：那是滚动式开发流水账（`# Changelog` + 扁平 bullet，无版本分段）。带下载地址的发版说明是独立产物，脚本写到 `docs/releases/{版本}.md`，不碰根 CHANGELOG。
- **track 轮询上限 2 小时**：全平台矩阵构建（尤其 win-arm64）较慢，脚本按 30s×240 次轮询；超时会报错，可重新 `track` 继续。track 脚本在构建失败时会以非零码退出并打印 `--log-failed` 提示。

## Troubleshooting

- `版本文件与 X 不一致，先 bump`：`tag` 前必须先 `bump`，让三处版本号都等于目标版本。
- `更新说明未填写`（notify 阶段）：先 `changelog` 生成 `docs/releases/{版本}.md`，编辑其「## 更新说明」段用人话写清本版更新（改掉占位符），再重跑 `notify`。
- 构建 `failure`、日志含 `pre-release identifier ... must be numeric-only`：版本号预发布段不是纯数字（如 `-fix.1`）。改用 `-N` 重新 `bump` + `tag`（记得先删旧坏 tag：`git push origin :refs/tags/vX && git tag -d vX`）。
- `gh 查询失败`（track 阶段）：多为网络抖动，脚本会自动重试；持续失败检查 `gh auth status`。
- 钉钉返回 `{"errcode":300005,"errmsg":"token is not exist"}`：`.env` 里 `DINGTALK_WEBHOOK` 的 `access_token` 无效或占位符没换。
- 钉钉返回 `310000 sign not match`：机器人开了加签但 `DINGTALK_SECRET` 没填或填错。
- 钉钉返回 `310000 ip 不在白名单中`：机器人安全设置选的是「IP 白名单」模式，需把**本机出口公网 IP**加进白名单（钉钉群管理 → 机器人 → 安全设置）。查出口 IP：`curl -s https://api.ipify.org`。发版机器换网络/换机器时 IP 会变，白名单要同步更新；若发版机器 IP 不固定，建议机器人改用「加签」模式并配 `DINGTALK_SECRET`。
- ossutil 上传报权限：检查 `~/.ossutilconfig` 的 accessKey 是否有 `lingmiao-website` 写权限。

## 验证记录

已用 `0.4.4-1` 跑通**完整真实发版**一次：bump → tag（触发 CI）→ track（全 8 job 成功，含 Windows x64/ARM64 MSI）→ download（6 个 win/mac 产物）→ upload（真传生产 OSS，公网 HEAD 200）→ changelog（写 `docs/releases/0.4.4-1.md`）→ notify（钉钉加签模式真实送达，errcode 0）。

其间踩到并修正的关键问题：初版 `-fix.N` 方案导致 Windows MSI 构建失败——只有 Windows 两个 job 挂、Release 不创建；改为纯数字 `-N` 后全平台通过。更新说明也从「取 GitHub Release body（git 提交流水）」改为「人工写、notify 从 `docs/releases/{版本}.md` 读回」。

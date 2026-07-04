---
name: run-release
description: 发布灵妙桌面版新版本。触发词：发版、发布版本、release、打 tag、bump 版本、构建发布、上传 OSS、发钉钉通知、跟踪构建、下载安装包。本地在上游版本号后加 -fix.N 小版本，push tag 触发 GitHub Actions 构建，下载 win/mac 产物传到阿里云 OSS，生成发版说明并推钉钉群。
---

# 灵妙 发版技能

一条龙本地发版：`bump 版本 → commit → push tag（触发 CI）→ 跟踪构建 → 下载 win/mac 产物 → ossutil 上传 OSS → 写发版说明 → 钉钉通知`。

驱动脚本：`.claude/skills/run-release/release.mjs`（Node，无第三方依赖）。**所有有副作用的命令默认 dry-run，加 `--execute` 才真跑。** 本文所有路径相对仓库根。

## 版本方案

上游版本号（如 `0.4.4`）跟 upstream 同步，**本地发版在其后加 `-fix.N`**：`0.4.4-fix.1`、`0.4.4-fix.2`……这是合法 semver 预发布号，能通过 CI 的 `verify-version` 校验，也能匹配 workflow 的 tag 正则 `v*-*`。`plan` 命令会自动从已有 tag 算出下一个序号。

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
node .claude/skills/run-release/release.mjs bump 0.4.4-fix.1 --execute

# 2. 打 tag 并 push，触发 GitHub Actions release-desktop 工作流
node .claude/skills/run-release/release.mjs tag 0.4.4-fix.1 --execute

# 3. 跟踪构建直到全部结束（只读，每 30s 轮询，成功才继续）
node .claude/skills/run-release/release.mjs track 0.4.4-fix.1

# 4. 下载 win/mac 产物（dmg/exe/msi）到 dist-release/
node .claude/skills/run-release/release.mjs download 0.4.4-fix.1 --execute

# 5. ossutil 上传到 oss://lingmiao-website/app/{版本}/灵妙APP-{版本}-{平台}.{ext}
node .claude/skills/run-release/release.mjs upload 0.4.4-fix.1 --execute

# 6. 生成发版说明 docs/releases/{版本}.md（含下载表）
node .claude/skills/run-release/release.mjs changelog 0.4.4-fix.1 --execute

# 7. 推钉钉群（读 .env 的 webhook）
node .claude/skills/run-release/release.mjs notify 0.4.4-fix.1 --execute
```

一键全流程（tag→track→download→upload→changelog→notify）：

```bash
node .claude/skills/run-release/release.mjs all 0.4.4-fix.1 --execute
```

> `all` 假定已经 `bump` 过（版本文件已是目标版本）。dry-run 版 `all`（不加 `--execute`）会跳过 track，仅预览各步。

## 关键机制（都已对真实环境核实）

- **仓库**：本地有 `origin`(ripotala2024/lingmiao) 和 `upstream`(hanshuaikang/nezha) 两个遥控。`gh` 默认会误选 upstream，所以脚本里**所有 `gh` 调用都显式带 `-R ripotala2024/lingmiao`**。手动调 `gh` 时也务必加 `-R`。
- **CI 触发与校验**：`.github/workflows/release-desktop.yml` 监听 `v*` tag。`verify-version` job 要求 tag（去掉 `v`）**同时等于** `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 三处版本，任一不符构建直接失败——`bump` 会一次性改全三处（外加 `Cargo.lock`）。
- **产物**：构建矩阵 win-x64/win-arm64/mac-x64/mac-arm64/linux。GitHub Release 上 8 个文件，命名 `{产品名}_{版本}_{arch}.{ext}`。脚本只取 win（exe/msi）和 mac（dmg）共 6 个。
- **OSS**：`oss://website.lingmiaoai.com` 是 CDN 域名，**真实 bucket 是 `oss://lingmiao-website`**（该 bucket 存的就是 `website.lingmiaoai.com` 的站点文件）。上传前缀 `app/{版本}/`，公网访问走 `https://website.lingmiaoai.com/app/{版本}/...`。
- **钉钉**：自定义机器人 markdown 消息。开了加签则用 `HMAC-SHA256(timestamp\nsecret)` base64 后拼到 URL。

## Gotchas（踩过的坑）

- **产物名可能不含产品名**：理论上应是 `灵妙_0.4.4_x64.dmg`，但实测 fork 的 v0.4.4 产物名首字符被处理成了 `_`（`_0.4.4_x64.dmg`）。脚本用 GitHub API 返回的**真实文件名**下载，不硬编码前缀，所以两种情况都能下对。上传时才按 `灵妙APP-{版本}-{平台}` 统一重命名。
- **OSS 桶名不能带点**：直接 `ossutil ls oss://website.lingmiaoai.com/` 会报 `bucket name ... can only include lowercase letters, numbers, and -`——那是域名不是桶名。必须用 `oss://lingmiao-website`。
- **上游 tag 干扰版本推断**：`plan` 只统计 `v{base}-fix.N` 形式的本地 tag，不会被上游的 `v0.4.4` 之类干扰。
- **根目录 CHANGELOG.md 不要动**：那是滚动式开发流水账（`# Changelog` + 扁平 bullet，无版本分段）。带下载地址的发版说明是独立产物，脚本写到 `docs/releases/{版本}.md`，不碰根 CHANGELOG。
- **track 轮询上限 2 小时**：全平台矩阵构建（尤其 win-arm64）较慢，脚本按 30s×240 次轮询；超时会报错，可重新 `track` 继续。

## Troubleshooting

- `版本文件与 X 不一致，先 bump`：`tag` 前必须先 `bump`，让三处版本号都等于目标版本。
- `gh 查询失败`（track 阶段）：多为网络抖动，脚本会自动重试；持续失败检查 `gh auth status`。
- 钉钉返回 `{"errcode":300005,"errmsg":"token is not exist"}`：`.env` 里 `DINGTALK_WEBHOOK` 的 `access_token` 无效或占位符没换。
- 钉钉返回 `310000 sign not match`：机器人开了加签但 `DINGTALK_SECRET` 没填或填错。
- 钉钉返回 `310000 ip 不在白名单中`：机器人安全设置选的是「IP 白名单」模式，需把**本机出口公网 IP**加进白名单（钉钉群管理 → 机器人 → 安全设置）。查出口 IP：`curl -s https://api.ipify.org`。发版机器换网络/换机器时 IP 会变，白名单要同步更新；若发版机器 IP 不固定，建议机器人改用「加签」模式并配 `DINGTALK_SECRET`。
- ossutil 上传报权限：检查 `~/.ossutilconfig` 的 accessKey 是否有 `lingmiao-website` 写权限。

## 验证记录

本技能编写时已在真实环境验证：`plan`（真实 git tag 推断）、`bump`/`tag` dry-run、`download` dry-run + **真实下载** 一个 11MB dmg（确认 gh pattern 对该产物名生效）、`upload` dry-run（确认 OSS key 命名 `灵妙APP-0.4.4-macOS-x64.dmg`）、`changelog` dry-run（确认写 `docs/releases/` 不碰根 CHANGELOG）、`notify` **真实 POST** 钉钉端点（占位 token 返回结构化错误，证明 POST/解析/报错链路通）、ossutil 已装且桶可列。真正 push tag / OSS 写入 / 发钉钉需你提供真实凭据并显式 `--execute`。

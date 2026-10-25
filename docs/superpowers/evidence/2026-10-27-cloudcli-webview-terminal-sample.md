# CloudCLI webview 窗口对终端性能的影响 · 实测记录

> **状态：待实测。** 本文档的骨架、操作指令与前置核实由 agent 完成；标 `⬜ 待填`
> 的部分需要真实桌面交互（拖选终端、切输入法、点原生窗口、卡顿现场抓 sample），
> agent 跑不了。**在这些格子填上实际观测值之前，批次 3 不算交付完成**
> （Spec A §3.10 + kickoff 把 §7.1 的 sample 对照列为本批次的交付门槛）。

关联：`docs/superpowers/plans/2026-10-27-cloudcli-settings-batch3.md` Task 6 ·
Spec A §7.1 · `AGENTS.md` 终端性能红线章节

---

## 为什么要做这件事

webview 窗口里跑的 CloudCLI web 端**自己也用 xterm.js**（已核实
`../claudecodeui/package.json`：`@xterm/xterm` + `addon-webgl` + `addon-fit` +
`addon-clipboard` + `addon-web-links`）。所以可能出现「同一个 WebContent 进程里
有两套终端」——而红线章节的既有结论（IME 主线程占用 99.7% → <5%）是在单套 xterm
下测出来的。

## 前置状态（agent 已核实，2026-10-27）

| 项 | 实际值 |
| --- | --- |
| macOS | 27.0.1 |
| cloudcli | 1.37.5.4（`~/.nvm/versions/node/v22.12.0/bin/cloudcli`） |
| 服务 | 在跑，pid 82536，`http://localhost:3001`，绑 `0.0.0.0` |
| 凭据 | 已配（`~/.lingmiao/cloudcli.json`，0600） |
| 入口可用性 | `cloudCliLaunchState` 判定应为 `ready`（服务在跑 + url 非空 + 凭据已登录校验） |
| 编译 | `pnpm build` 与 `cargo +stable build` 均过，零警告 |

> **本机 marker 的 url 是 `localhost`，而 `DEFAULT_BASE_URL` 是 `127.0.0.1`。**
> 这正是 Review Focus 2 的现实样本：`resolve_launch` 必须让打开的地址与注入的
> origin 同源，否则页面读不到 token。实测第 3 条就是在验这个。

## 进程拓扑（Step 2 的第一件事）

**推理（未实测）**：灵妙主窗口与 CloudCLI 窗口是两个 WebContent 进程——WebKit 按
origin 分进程，主窗口是 `tauri://localhost`（dev 下 `http://localhost:1420`），
CloudCLI 窗口是 `http://localhost:3001`。

**如果实际只有一个进程，那才是真正要担心的情形**（两套 xterm 抢同一个主线程），
后续判据要据此调整。所以这一条排在 sample 之前。

```bash
# CloudCLI 窗口开着时跑
ps -ax -o pid,command | grep -i 'com.apple.WebKit.WebContent' | grep -v grep
```

⬜ 待填：实际看到几个 WebContent、各自属于谁（按 pid 对应窗口）

---

## Step 1 · 30 秒 A/B 砍假设空间（必须先做，先于 sample）

在真实桌面会话里 `pnpm tauri dev`，起一个产生大量输出的任务
（`npm install` 或 `yes | head -5000000`），然后四步：

| # | 动作 | 手感 |
| --- | --- | --- |
| 1 | CloudCLI 窗口**开着**，拖选终端文本 + 切输入法打字 | ⬜ 待填 |
| 2 | **关掉** CloudCLI 窗口，重复同一动作 | ⬜ 待填 |
| 3 | 打开 CloudCLI 窗口但**不**在里面开终端（停在项目列表页），重复 | ⬜ 待填 |
| 4 | 在 CloudCLI 窗口里**也开一个终端**并跑输出，重复 | ⬜ 待填 |

**这四步是在砍假设空间**：1 与 2 无差别 → 「webview 存在」这个假设被砍掉，后面只
需盯 4；3 就有差别 → 问题不在 xterm 而在窗口本身（渲染/事件循环），方向完全不同。

要回报的就三句话：

- 哪一步开始卡：⬜ 待填
- 卡的是选区、打字、还是输出滚动：⬜ 待填
- 卡的那一步，关掉 CloudCLI 窗口后是否立刻恢复：⬜ 待填

## Step 2 · sample 抓现场栈（卡顿时现场抓，不要事后追忆）

```bash
# 对每个 WebContent 都抓 8 秒
sample <pid> 8 -file /tmp/cloudcli-webview-<pid>.sample
```

**对照组同样要抓**：CloudCLI 窗口**关闭**时的灵妙主窗口 WebContent，同样 8 秒、
同样在做拖选/打字。没有对照组的 sample 说明不了任何事（红线章节第 4 条）。

要看的三处：

- `EditorState::stringForCandidateRequest` / `wordRangeFromPosition` / ICU 簇分析
  —— IME 路径，2026-05 的真因
- hit-test 遍历（`RenderText` / `nodeAtPoint`）—— 选区路径
- 主线程占比：卡顿时灵妙主窗口 WebContent 的主线程在干什么

| 组 | 主线程栈头部（前 10 帧） | 主线程占比 |
| --- | --- | --- |
| CloudCLI 窗口关闭（对照） | ⬜ 待填 | ⬜ 待填 |
| CloudCLI 窗口开着、里面无终端 | ⬜ 待填 | ⬜ 待填 |
| CloudCLI 窗口开着、里面有终端在输出 | ⬜ 待填 | ⬜ 待填 |

**不接受「体感没变化」作为结论**（Spec A §8 明文）。四步都无感也照样要抓 sample
——「无感」需要数据支撑，否则下次有人改动这里时没有基线可比。

### 结论

⬜ 待填（一句话，并明确标注它由哪组对照支撑）

### 若实测确有干扰

退路是把 `cloudcli_open_in_webview` 的默认值改成 `false` 并在卡片文案里说明原因：
`app_settings.rs` 的 `default_true` → 新的 `default_false`，前端
`DEFAULT_APP_SETTINGS` 同步，Task 3 两条测试的断言翻转。

**若实测无干扰，不要加任何「防止将来干扰」的测试**——那种测试测不到真实的渲染
行为，只会变成一道需要维护的空门禁。结论留在本文档里。

---

## Step 5 · 用户亲自跑的验收清单

以下都需要真实交互。**第 5 条是安全项，优先级最高。**

| # | 步骤 | 观察什么 | 结果 |
| --- | --- | --- | --- |
| 1 | 服务没跑时看右栏入口 | 按钮是否禁用、hover 的 title 是否说「请先启动 CloudCLI 服务」 | ⬜ 待填（是/否 + title 原文） |
| 2 | 在面板里启动服务，关掉设置对话框，点入口 | 按钮是否变可用（状态不轮询，靠 `APP_SETTINGS_CHANGED_EVENT`；仍禁用则这条通路没覆盖到服务启停，是个真缺口） | ⬜ 待填 |
| 3 | 点入口打开窗口 | **是否直接进了 CloudCLI 主界面，而不是登录页** —— 本批次的核心交付 | ⬜ 待填 |
| 4 | 在那个窗口里按 ⌘R 刷新 | 刷新后是否仍登录（`AtDocumentStart` 每次导航都跑，预期仍登录） | ⬜ 待填 |
| 5 | 在窗口里点一个外链（CloudCLI 的 docs 链接或 git 面板里的仓库链接） | 导航后开 devtools 看 `localStorage.getItem('auth-token')` —— **必须是 null** | ⬜ 待填（有值就是 Review Focus 1 失守，立刻停下） |
| 6 | 再点一次右栏入口 | 是否把已有窗口拉到前面，而不是报错 | ⬜ 待填 |
| 7 | 关掉 CloudCLI 窗口再点入口 | 是否能重新打开 | ⬜ 待填 |
| 8 | 把开关切到「外部浏览器」，点入口 | 是否用系统浏览器打开，且**停在登录页**（这是退路的已知代价，不是 bug） | ⬜ 待填 |
| 9 | 关掉灵妙（⌘Q） | CloudCLI 窗口是否一起关掉；CloudCLI 服务是否按 §3.8 停掉 | ⬜ 待填 |
| 10 | 手机在同一 Wi-Fi 下打开面板给出的局域网地址 | 能否看到灵妙启动的 claude 任务 | ⬜ 待填 |

第 9 条要留意：`on_window_event` 对**所有**窗口生效，而 macOS 分支原本是
`hide_window_to_dock + prevent_close`。本批次已在 `lib.rs` 加了
`window.label() == "main"` 守卫，所以 CloudCLI 窗口点红灯应当是**真关闭**而不是
隐藏——这条的真实行为必须在这里验。

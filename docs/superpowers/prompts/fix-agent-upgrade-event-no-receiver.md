# 修 `OPEN_AGENT_UPGRADE_EVENT` / `OPEN_HAPPY_LOGIN_EVENT` 的无接收方与错投问题

> **已完成（2026-10-26，分支 `fix/agent-upgrade-event-receiver`）。** 本文档转为归档，
> 记录当时的已核实事实与方案取舍。实现见 `src/components/app-settings/shellCommandEvent.ts`，
> 取舍理由与验证结果见 `CHANGELOG.md` 顶部那条。
>
> 最终选的是第二条路的变体：两端收口到一个模块，缺陷 B 用接收端的 `visible` 守卫解决，
> 缺陷 A 用**接收端注册表**解决（而不是让派发方去判断「现在有没有活动项目」——那是在
> 第二个地方重新推导同一个事实）。缺陷 A 的用户出路选了「禁用 + 说明原因」，
> `cloudcli.install.needsProjectHint` 已按要求删除。

## 任务

设置对话框里的「升级 agent」「happy 登录」「安装 CloudCLI」这类按钮，靠派发 window
CustomEvent 把一条 shell 命令送进内嵌终端执行。这条通路在某些状态下会**静默无反应**，
或者**把命令送进错误的项目**。修掉它，并用测试钉住。

分支名 `fix/agent-upgrade-event-receiver`，基于 `main`（当前 `e61a657`）。

## 先读这个：已核实的事实（直接用，不要重新论证）

下面每条都是在 `e61a657` 上读代码核实过的。**特别注意第 1 条推翻了一个流传的错误说法**，
如果你在 CHANGELOG 或 AGENTS.md 里看到那个说法，它是错的，顺手改掉。

### 1. 「ProjectPage 与 WelcomePage 互斥渲染」是错的

`CHANGELOG.md` 批次 2 那条和 `AGENTS.md` 的 CloudCLI 面板段里写着「监听方在
`ProjectPage`，与 `WelcomePage` 互斥渲染，所以从项目选择页点安装会静默无反应」。
**这个归因不成立**，是我（上一个会话）没读完 `App.tsx` 就下的结论。

实际结构（`src/App.tsx:1823`）：

```tsx
{mountedProjects.map((project) => {
  // ...
  return (
    <ProjectPage
      key={project.id}
      project={project}
      visible={activeProject?.id === project.id}
```

`ProjectPage` 为**每个** mounted project 常驻挂载，用 `visible` prop 切 CSS 显隐
（`src/components/ProjectPage.tsx:485` → `s.projectBodyVisible` / `s.projectBodyHidden`，
后者是 `display: none`）。`WelcomePage` 是叠在上层的一个 layer（`App.tsx:1927` 的
`{!activeProject && ...}` + `s.appWelcomeLayer`），**它出现时 ProjectPage 并没有卸载**。

所以监听器在 WelcomePage 下仍然挂着。修这个 bug 前请先把这两处文档里的错误归因改掉，
否则后人会照着错的因去找。

### 2. 真实的缺陷是两个，形状都比上面那个说法窄

**缺陷 A — 冷启动后、还没打开过任何项目时，确实没有接收方。**

`mountedProjectIds` 初值是 `[]`（`App.tsx:298`），只在 `mountProject()` 里填
（`App.tsx:340-342`），而那是用户点开项目才调的。所以「启动灵妙 → 不打开任何项目 →
直接从项目选择页左下角进设置 → 点升级/登录/安装」这条路上 `mountedProjects` 是空数组，
一个 `ProjectPage` 都没挂，事件派发出去无人监听，**完全静默**。

WelcomePage 自己有设置入口（`src/components/WelcomePage.tsx:207` 的
`SidebarFooterActions`），所以这条路是用户真能走到的，不是理论情况。

**缺陷 B — 已打开过多个项目时，命令会投给所有 ProjectPage，包括不可见的那些。**

监听器是每个 `ProjectPage` 实例各挂一个（`ProjectPage.tsx:414-429` 的 `useEffect`，
happy 登录那个在 `399-412`），回调里没有任何 `visible` 判断：

```tsx
const onUpgrade = (e: Event) => {
  const command = (e as CustomEvent<AgentUpgradeDetail>).detail?.command;
  if (!command) return;
  const cmd = `${command}\n`;
  if (showShellTerminal && shellRef.current) {
    shellRef.current.sendCommand(cmd);
  } else {
    pendingCmdRef.current = cmd;
    setShowShellTerminal(true);
  }
};
```

后果：开了 3 个项目时派发一次事件，3 个 `ProjectPage` 都收到，各自把命令塞进自己的
shell 或者 `pendingCmdRef` 并 `setShowShellTerminal(true)`。于是
- 命令在多个项目的终端里**各跑一遍**（`npm install -g` 跑 3 遍抢同一个全局目录；
  CloudCLI 安装那条要 10 分钟且会编译 `better-sqlite3`，并发跑是实际伤害）
- 不可见的那些项目被强制打开了 shell 面板，用户切回去才发现

### 3. 两个事件是同一个毛病，一起修

| 事件 | 常量定义 | 派发方 | 接收方 |
| --- | --- | --- | --- |
| `OPEN_AGENT_UPGRADE_EVENT` | `src/components/app-settings/types.ts:179` | `useAgentLatestVersion.ts:86`（claude/codex/happy 升级）· `cloudcli/CloudCliPanel.tsx:144`（装/更新 CloudCLI） | `ProjectPage.tsx:414-429` |
| `OPEN_HAPPY_LOGIN_EVENT` | `src/components/app-settings/types.ts`（同文件） | `HappyPanel`（happy 登录） | `ProjectPage.tsx:399-412` |

`SidebarFooterActions.tsx:86` 也监听 `OPEN_HAPPY_LOGIN_EVENT`，但那只是用来关掉设置
对话框（`close`），不是执行命令的接收方 —— 别把它当成第二个接收端。

### 4. `sendCommand` 直接写 PTY，不做转义

`ShellTerminalPanel.tsx:110`：

```tsx
sendCommand: (cmd: string) => {
  invoke("send_input", { taskId: shellId, data: cmd }).catch(console.error);
},
```

所以这条通路**只能送单行命令**。多行文本会被 shell 逐行当命令执行，其中的反引号还会
触发命令替换。批次 2 的诊断提示词因此走的是剪贴板而不是这个事件 —— 修的时候不要为了
「统一」把那条也改回事件派发。

## 要达成什么

1. **一次派发只有一个接收方执行**，且是用户当前看着的那个项目。
2. **没有任何可接收的项目时，不能静默** —— 用户要知道命令没跑，以及该怎么办。
3. 两个事件（agent 升级、happy 登录）行为一致。
4. 不破坏现有行为：已打开项目且可见时，点升级仍然把命令送进那个项目的内嵌 shell。

方案自己定，下面是我想到的两条路和各自的代价，不必照搬：

- **在接收端加 `visible` 守卫**：`ProjectPage` 的回调开头 `if (!visible) return;`。
  改动最小。但「没有可接收方」时仍然静默 —— 得另外解决缺陷 A。注意 `visible` 要进
  `useEffect` 的依赖数组，否则闭包里拿到的是旧值（现有依赖只有 `showShellTerminal`）。
- **改成 App 层单点接收**：`App.tsx` 监听，按 `activeProject` 派发到对应的 ProjectPage
  （通过 ref 或一个 pending 状态）。缺陷 A 和 B 一起解决，且「没有活动项目」这个状态在
  App 层是直接可判的。代价是要在 App 和 ProjectPage 之间加一条通路。

**缺陷 A 的用户出路部分需要你判断**：是提示「请先打开一个项目」，还是自动打开最近一个
项目再送命令，还是把按钮在无项目时就禁用掉并给 title 说明原因。仓库里「禁用而非隐藏 +
title 说明原因」是既有做法（见 `cloudcli/ServiceCard.tsx:103-113`、`InstallCard.tsx` 的
`needsNode`），可以参考。注意 CloudCLI 面板现在已经有一句
`cloudcli.install.needsProjectHint` 文案在说这件事 —— 如果你的修法让它不再必要，把它删掉，
别留一句不再成立的提示。

## 约束

- **只改这条事件通路**，不碰会话切换链路（`handed_off`、`hand_off_task`、`release_plan`、
  `useHandoffReconciliation`）和终端性能红线那三个文件（`TerminalView.tsx` /
  `terminalShared.ts` / `useTerminalManager.ts`）。
- 不改 `useAgentLatestVersion` 的 `UpgradeAgent` 联合类型签名 —— 动它会牵动 `HappyPanel`
  与 `agent-upgrade.test.tsx`。
- 禁止 `style={{}}` 行内样式（`style={s.xxx}` 引用 `src/styles/` 模块对象是既有做法，允许）。
- i18n 必须 en/zh 双语对称，`src/test/i18n-keys.test.ts` 会断言 key 集合相同。
- 单组件文件 ≤400 行。`ProjectPage.tsx` 已经很大了，先看一眼行数再决定往哪加。
- 错误/提示串返回纯 i18n key，不要拼状态码 —— `t()` 查不到 key 时原样返回 key，
  拼了码用户会看到 `xxx.failed:500` 这种字面量。

## TDD 与验证

先写失败测试、跑一遍看它真的失败，再实现。至少要钉住：

1. 开了多个项目时派发一次事件 → `send_input` / `sendCommand` **只被调用一次**，且是
   当前可见的那个项目（这条是缺陷 B 的回归测试，现在应该是红的）
2. 没有任何 mounted project 时派发 → 用户能看到你选的那个出路（提示 / 禁用 / 自动打开），
   而不是什么都没发生（缺陷 A）
3. 已打开且可见的正常路径不回归
4. 两个事件各有一条

测试风格照 `src/test/cloudcli-panel.test.tsx`：`vi.mock("@tauri-apps/api/core")` 替掉
`invoke`，`vi.mock("../i18n")` 把 `t` 换成 `(k) => k` 然后断言 key。

验证命令：

```bash
pnpm test      # 当前 main 上 1147/1147 通过
pnpm build
pnpm lint
cd src-tauri && cargo +stable test   # 339/339；必须加 +stable，默认 nightly 会因 pathfinder_simd 报错
```

`cargo test` 在编译失败时会复用旧的测试二进制、看起来「全绿」—— 如果你动了 Rust 侧，
用 `cargo +stable test <name> -- --list` 确认新测试真的在跑。这个坑真实踩过。

GUI 验收如果需要：`pnpm tauri dev` 能在后台任务里正常启起来（窗口会注册到
WindowServer），但 `screencapture` 会因 macOS 录屏权限拿不到像素。要截图的话用
`agent-browser`（它自带浏览器，不受那个权限限制）对着 `localhost:1420` 做，或者建一个
临时预览页挂真实组件、只替换 props，截完删掉。

## 顺手要做的文档修正

1. `CHANGELOG.md` 批次 2 那条里「与 `WelcomePage` 互斥渲染」的归因是错的，改成真实原因
   （冷启动无 mounted project + 多项目全员接收）。
2. `AGENTS.md` 的 CloudCLI 面板段末尾同一句话，同样改掉。
3. 修完以后那两处应该描述的是「已修」而不是「既有缺陷」。

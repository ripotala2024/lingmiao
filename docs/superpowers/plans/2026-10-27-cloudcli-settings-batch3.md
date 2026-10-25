# CloudCLI 设置面板 · 批次 3（右栏入口 + webview 免登录）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让用户在右栏点一个按钮就打开本机 CloudCLI 并且已经登录好，同时保留「用系统浏览器打开」这条退路作为可切换项——这样即使 §7.1 的 sample 实测发现 webview 干扰终端，摘掉的也只是一个开关的默认值，不是一整条功能。

**Architecture:** 灵妙自己开一个独立 webview 窗口，在导航前用 `initialization_script` 往 `localStorage['auth-token']` 写 JWT（CloudCLI 前端只认这个 key，不读 URL 参数，所以这是唯一能免登录的路径）。Rust 侧新增两个子模块：`cloudcli/jwt.rs` 判 token 有没有过期（纯函数，本地解析 `exp`，不发请求），`cloudcli/webview.rs` 算出「开哪个 URL + 注入脚本长什么样」并建窗口。前端新增右栏入口按钮（自持探测、按状态禁用）与设置面板的第五张卡片（打开方式开关 + §5.8 的「这个页面是可写的」说明）。

**Tech Stack:** React 19 + TypeScript + lucide-react（前端）· Tauri 2.10.3 + Rust（后端，`WebviewWindowBuilder`）· `base64 0.22`（已在依赖里）· Vitest · `cargo +stable test`

**Spec:** `docs/superpowers/specs/2026-10-24-cloudcli-settings-design.md`（Spec A）§5.2 右侧工具条入口、§5.3 webview 窗口与 token 注入、§7.1 终端性能红线实测；连带落 §5.8 的可写说明、§3.3 的技术约束

**批次定位：** Spec A 共四批，本计划是第 3 批。

- 批次 1（已合入 `f85432f`）— 面板骨架 + 服务状态卡片 + 账号与凭据卡片
- 批次 2（已合入 `e61a657`）— Node 环境卡片 + 安装/更新卡片 + §3.5 三层降级
- **批次 3（本计划）**— §5.2 右栏入口 + §5.3 webview 与 token 注入 + §7.1 sample 对照
- 批次 4 — §5.4 远程服务器列表 + §3.9 Windows 全链路实测

**本批次只做本机一台。** §5.2 要求「一个按钮配下拉（本机 + 远程机列表）」，但远程列表在批次 4。Spec A 原文已经给了出路：「只有一台（本机）时可直接点击，不弹下拉」。所以**结构按可扩展成列表来搭**（`LaunchTarget` 是个结构体、打开命令按 target 取参，不是硬编码 "本机"），但**本批次只有一条、按 Spec 走直接点击**，不为一个空列表先造下拉 UI。

**对前两批的影响：** 新增第五张卡片插在 `AccountCard` 之后（它依赖凭据已配好，顺序仍是依赖顺序）。`cached_or_fresh_token`（`mod.rs:256`）加一道过期判定——这是既有接管路径也会走到的共享函数，行为变化见 Task 1 开头。其余卡片的 props 与行为不动。

---

## Global Constraints

### 本批次最重的三条设计决定

**1. 窗口在 Rust 侧建，不让前端调 `WebviewWindow` API。**

`core:webview:allow-create-webview-window` 那个权限管的是「前端 JS 通过 IPC 请求建窗口」（`tauri/src/webview/plugin.rs:44` 的 `create_webview_window` 命令）。Rust 侧直接 `WebviewWindowBuilder::new(&app, ...).build()` 不经过 IPC authority，**不需要加任何 capability**。

这不只是省一行配置。`capabilities/default.json` 的 `windows` 字段是 `["main"]`，而新窗口的 label 不是 `main`，于是 **CloudCLI 页面调不到灵妙的任何 Tauri 命令**——那是我们要的隔离，不是副作用。新增权限会把这个隔离打开。所以计划里**不碰 capabilities**，并在 Task 2 用一条测试把「label 不是 main」钉住。

> 已核实：`tauri::webview` 模块不在 `unstable` feature 门后（`tauri/src/lib.rs:95` 是无条件 `pub mod webview`），`WebviewWindowBuilder` 在 `features = ["protocol-asset", "tray-icon"]` 下即可用，**不用动 `Cargo.toml`**。

**2. 注入脚本必须有 origin 守卫。**

`initialization_script` 不是「只在首次导航跑一次」。macOS 侧 wry 用的是 `WKUserScript` + `AtDocumentStart`（`wry-0.54.3/src/wkwebview/mod.rs:781-787`），**每一次顶层文档创建都会跑**。用户在 CloudCLI 页面里点一个外链（它的 git 面板、文档链接都可能带外链），导航到第三方站点，脚本照样执行——于是一个 7 天有效、能读写整机会话历史的 JWT 被写进了那个站点的 localStorage。

所以脚本必须是 `if (window.location.origin === <期望 origin>) { ... }`，且期望 origin 与实际打开的 URL 由**同一个函数**算出（Task 2 的 `resolve_launch`），不是两处各拼一遍。

**3. `localhost` 与 `127.0.0.1` 是两个 origin，localStorage 不共享。**

本机 marker 实测内容（`~/.cloudcli/local-server.json`）：`"url": "http://localhost:3001"`，而 `mod.rs:31` 的 `DEFAULT_BASE_URL` 是 `http://127.0.0.1:3001`。JWT 本身不绑 origin（登录打哪个地址都拿到能用的 token），但 **localStorage 绑 origin**：往 `127.0.0.1` 注入 token 再打开 `localhost` 的页面，页面读不到，自动登录白做，用户看到的是登录页。

判据：打开的 URL 与注入的 origin 必须同源，且这个同源关系由构造保证——一个函数返回 `(url, origin)` 对，不允许调用方各自推导。

### webview 窗口的三项取舍（我定的，附理由与代价）

- **`incognito(true)`**（→ WKWebsiteDataStore 的 `nonPersistentDataStore`，`wry-0.54.3/src/wkwebview/mod.rs:235`）。理由是 kickoff 的硬约束写着「token 绝不落盘」，而默认的 `defaultDataStore` 会把 localStorage 持久化到 WebKit 的磁盘存储——那等于 token 以另一种形式落了盘，还是 7 天有效的那种。**代价要说清**：CloudCLI 自己存在 localStorage 的界面偏好（主题、侧栏折叠）也不持久，每次打开都是初始态。这个代价可见但轻，而且可逆（改一个 `true` 为 `false`），不值得为它放弃「token 不落盘」。
- **窗口 label 固定 `cloudcli-local`，已存在则聚焦不重建。** `WebviewWindowBuilder::build()` 对重复 label 返回 `Err`（`tauri/src/error.rs:38` "a window with label `{0}` already exists"）。不先查就建，第二次点入口得到的是一个错误弹窗。
- **尺寸 1200×800，不记住位置。** Spec A §6 把这项留给实现者。不记位置是因为要记就得新增一处持久化（窗口几何 + 多显示器下的有效性校验），而这个窗口本来就是「拖到另一块屏上看一眼」的用法，收益不抵成本。

### 既有规范（AGENTS.md + 前两批踩过的）

- **新命令必须以 `cloudcli::webview::*` 完整路径注册**到 `lib.rs::invoke_handler!`——`#[tauri::command]` 连带生成的 `__cmd__*` 宏 `pub use` 带不走，批次 1 在这里卡过。
- **`WebviewWindowBuilder` 必须在 `async` 命令里用。** 上游注释写明：Windows 上在同步命令里建窗口会死锁（wry#583）。本批次不实测 Windows（批次 4），但这条是上游明文约束，照它写。
- **错误串返回纯 i18n key，不拼状态码。** `t()` 查不到 key 时原样返回 key，拼了码用户会看到 `cloudcli.xxx.failed:500`（批次 1 review 抓出来的）。**本批次额外一条：错误串里绝不带注入脚本或 token 内容**——`build()` 的 `Err` 要重新包装，不能把 `e.to_string()` 原样抛（它可能带着脚本片段）。
- **token 绝不落盘、绝不进日志。** 包括 dev-only 的 `console.log` 与 Rust 的 `eprintln!`。Task 2 有一条专门的测试断言脚本构造函数的错误路径不回显 token。
- 进程启动 / 文件 I/O / 网络一律 `spawn_blocking` + `timeout`；子进程 `kill_on_drop(true)`。
- **探测各自降级**：前端继续用 `Promise.allSettled`；服务不可达返回降级状态而非 `Err`。
- `parking_lot::Mutex` 不裸 `.unwrap()`；**禁止 `style={{}}` 行内样式**（`style={s.xxx}` 引用 `src/styles/` 模块对象是仓库既有做法，允许）；**单组件文件 ≤400 行**；**i18n 双语对称**（`src/test/i18n-keys.test.ts` 断言 key 集合相同）。
- **不改 `tauri.conf.json` 的 CSP**（Spec A §5.3 明文）。已核实为什么不用改：CSP 由本地 asset 响应头注入，远程 URL 的策略来自远程服务器自己的响应头，而 CloudCLI 服务端无 helmet、响应头干净（Spec A §5.3 实测记录）。`frame-src` 只管 iframe，iframe 路线已否决。
- **只新增，不碰**会话切换链路（`handed_off`、`hand_off_task`、`release_plan`、`useHandoffReconciliation`）与终端性能红线那三个文件（`TerminalView.tsx` / `terminalShared.ts` / `useTerminalManager.ts`）。本批次**不应该需要**改这三个文件；Task 6 的实测若发现必须改，停下来先说明。
- **不重写 `shell.rs::open_url`，不改 `HandedOffPane` 的现有行为。** 那是「会话级」入口（打开某个转交出去的会话），本批次做的是「服务级」入口（打开 CloudCLI 首页），两者并存。
- **回归**：`pnpm build` / `pnpm test` / `pnpm lint` / `cd src-tauri && cargo +stable test`（**必须加 `+stable`**，默认 nightly 会因 pathfinder_simd 报错）。`cargo test` 编译失败时会复用旧测试二进制、看起来全绿——用 `cargo +stable test <name> -- --list` 确认新测试真的在跑。

## Review Focus

本批次最可能咬到用户的七类输入，每条的测试挂在拥有那段代码的 task：

1. **token 被写进非 CloudCLI 的 origin**（Task 2）—— 注入脚本在每次顶层导航都跑（`WKUserScript` + `AtDocumentStart`）。用户在 CloudCLI 里点一个外链，一个 7 天有效、能读写整机会话历史的 JWT 就落进了第三方站点的 localStorage。这是本批次唯一能造成真实安全损害的路径。
2. **`localhost` 注入、`127.0.0.1` 打开（或反过来）**（Task 2）—— 两个 origin 的 localStorage 不互通。表现不是报错，是「点了入口，弹出窗口，停在登录页」，而用户刚刚在面板里看到「账号已连接」。本机 marker 是 `localhost`、代码默认值是 `127.0.0.1`，这个错配是默认状态下就会发生的。
3. **第二次点入口**（Task 2 + Task 4）—— label 重复时 `build()` 返回 `Err`。不先查就建，用户看到的是一个错误提示而不是已经开着的那个窗口被拉到前面。
4. **进程开了 8 天后点入口**（Task 1）—— `TOKEN_CACHE` 是进程内缓存且原本没有过期判定。注入一个过期 token，CloudCLI 的 `getStoredAuthToken` 会自己丢弃它并退回登录页（已核实 `authToken.ts:81-88`），自动登录白做。判不准时的保守方向是**重登**，不是沿用。
5. **服务没跑 / 没配凭据时点入口**（Task 4）—— 必须禁用 + title 说明原因，不能开一个白窗口或静默什么都不发生。这是前两批已经立过的规矩（禁用加原因而非隐藏）。
6. **把开关切到「外部浏览器」后，webview 仍然被用**（Task 3 + Task 5）—— §7.1 的退路价值全在这个开关真生效。它失守的后果不是难看，是实测发现干扰后没有退路可退。
7. **多项目同时开着，每个右栏各挂一个入口按钮各自探测**（Task 4）—— `App.tsx` 对 `mountedProjects` 逐个常驻挂载、用 `visible` 切 CSS 显隐，`ProjectPage` 并不卸载。少一个 `visible` 守卫就是 N 份轮询打同一个服务。这与 `AGENTS.md` 记的 `OPEN_AGENT_UPGRADE_EVENT` 缺陷②（监听器每个 `ProjectPage` 各挂一个、回调里没有 `visible` 判断）是同一类问题，别再犯一次。

---

## File Structure

| 文件 | 责任 |
| --- | --- |
| `src-tauri/src/cloudcli/jwt.rs` | **新建。** JWT payload 的 `exp` 本地解析与过期判定。**全是纯函数**，不发请求、不碰网络 |
| `src-tauri/src/cloudcli/webview.rs` | **新建。** 打开目标解析（`(url, origin)` 同源对）、注入脚本构造、窗口创建命令。纯函数与 `async` 命令分明 |
| `src-tauri/src/cloudcli/mod.rs` | 挂两个子模块；`cached_or_fresh_token` 接进过期判定；为 `webview.rs` 暴露 `launch_token` |
| `src-tauri/src/app_settings.rs` | 新字段 `cloudcli_open_in_webview`（默认 `true`）+ `save_cloudcli_open_in_webview` 命令 |
| `src-tauri/src/lib.rs` | 注册 `cloudcli::webview::cloudcli_open_window` 与新的 save 命令 |
| `src/components/cloudcli-entry/launchState.ts` | **新建。** 纯判定：`cloudCliLaunchState` / `launchBlockedReasonKey`。入口按钮能不能点、不能点时说什么 |
| `src/components/cloudcli-entry/CloudCliLaunchButton.tsx` | **新建。** 右栏入口按钮：自持探测（`visible` 门控）、按状态禁用、按开关分流 webview / 外部浏览器 |
| `src/components/RightToolbar.tsx` | 入口单独成组 + 与开关组之间的分隔线；新增 `visible` 透传 |
| `src/components/ProjectPage.tsx` | 把自己的 `visible` 传给 `RightToolbar` |
| `src/components/app-settings/cloudcli/OpenModeCard.tsx` | **新建。** 卡片五：打开方式开关 + §5.8「这个页面是可写的」说明 |
| `src/components/app-settings/cloudcli/CloudCliPanel.tsx` | 编排：卡片五插在 `AccountCard` 之后 |
| `src/components/app-settings/types.ts` | `AppSettings` 加 `cloudcli_open_in_webview` |
| `src/styles/layout.ts` · `src/styles/panels.ts` | 右栏分组分隔线沿用 `rightToolbarDivider`；卡片样式沿用 `cloudcli*` 前缀 |
| `src/i18n.tsx` | en/zh 文案 |

测试文件：

| 文件 | 覆盖 |
| --- | --- |
| `src-tauri/src/cloudcli/jwt.rs` 的 `#[cfg(test)] mod tests` | Task 1 |
| `src-tauri/src/cloudcli/webview.rs` 的 `#[cfg(test)] mod tests` | Task 2 |
| `src/test/cloudcli-launch-state.test.ts` | Task 4 的纯判定 |
| `src/test/cloudcli-launch-button.test.tsx` | Task 4 的呈现与分流 |
| `src/test/cloudcli-open-mode-card.test.tsx` | Task 5 |
| `src/test/right-toolbar-cloudcli.test.tsx` | Task 4 的分组与 `visible` 门控 |

---

## Task 1: JWT 过期判定（Rust 纯函数 + 接进 token 缓存）

**Files:**
- Create: `src-tauri/src/cloudcli/jwt.rs`
- Modify: `src-tauri/src/cloudcli/mod.rs`（挂模块 + `cached_or_fresh_token` 接进判定 + 暴露 `launch_token`）
- Test: `src-tauri/src/cloudcli/jwt.rs` 的 `#[cfg(test)] mod tests`

**为什么现在才做这件事：** `TOKEN_CACHE`（`mod.rs:41`）原本没有过期判定——它靠 401 自愈：请求被拒 → 清缓存 → 重登 → 重发（`authed_request_with_body` 的 `attempt == 0` 分支）。对发请求的路径这够用。但注入 webview **不发请求**，没有 401 可以触发自愈；注入一个过期 token，CloudCLI 前端的 `getStoredAuthToken` 会自己把它丢掉并退回登录页（已核实 `../claudecodeui/src/shared/authToken.ts:81-88`），而灵妙这边毫不知情。

**这个改动会影响既有的接管路径**（`cloudcli_handoff_eligibility` 等也走 `cached_or_fresh_token`）：它们从「拿到过期 token → 发请求 → 吃 401 → 重登 → 重发」变成「判出过期 → 直接重登 → 发一次」。少一个往返，行为等价。这是本批次唯一触碰共享代码的地方，Task 7 的 reviewer 要重点看它。

**Interfaces:**
- Consumes: `base64::engine::general_purpose::URL_SAFE_NO_PAD`（`base64 0.22` 已在 `Cargo.toml:35`，`fs.rs` / `happy.rs` 已在用，**不新增依赖**）
- Produces（纯函数，本 task 的测试主体）:
  - `fn token_expires_at(token: &str) -> Option<i64>` —— 取 payload 的 `exp`（秒），形状不对返回 `None`
  - `fn token_usable(token: &str, now_secs: i64) -> bool` —— 是否还能用。`now` 作参数传入而非内部读时钟，否则这个函数不可测
  - `const EXPIRY_SKEW_SECS: i64` —— 提前作废的余量
- Produces（给 `webview.rs` 用）:
  - `pub(super) async fn launch_token() -> Result<String, String>`（在 `mod.rs`）—— 返回一个**当下可用**的 JWT：缓存里有且没过期就用它，否则按保存的凭据重登。没配凭据 → `Err("cloudcli.credentials.missing")`（纯 i18n key，该 key 已存在）

**`EXPIRY_SKEW_SECS` 取 120。** 上游前端自己用 60 秒（`authToken.ts:57` 的 `TOKEN_EXPIRY_SKEW_MS = 60_000`），理由是容忍客户端时钟偏差。我们取它的两倍：注入之后页面还要加载、还要发第一个请求，这段时间里 token 必须仍然有效；判早了的代价是多一次登录往返（10 秒超时内的一个 HTTP 请求），判晚了的代价是用户看到登录页。两者不对称，所以偏保守。

- [ ] **Step 1: 写失败测试**

```rust
    /// 构造一个 payload 为 `{"iat":..,"exp":..}` 的三段 token。签名段是占位符——
    /// 我们只解析 payload，从不验签（验签是服务端的事，本地解析只决定「要不要先重登」）。
    fn token_with_exp(exp: i64) -> String {
        use base64::Engine;
        let payload = format!(r#"{{"iat":{},"exp":{}}}"#, exp - 604_800, exp);
        let b64 = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(payload);
        format!("hdr.{b64}.sig")
    }

    #[test]
    fn reads_exp_out_of_the_payload() {
        assert_eq!(token_expires_at(&token_with_exp(1_800_000_000)), Some(1_800_000_000));
    }

    #[test]
    fn a_token_valid_for_another_hour_is_usable() {
        let now = 1_800_000_000;
        assert!(token_usable(&token_with_exp(now + 3_600), now));
    }

    #[test]
    fn a_token_already_past_exp_is_not_usable() {
        // 进程开了 8 天的情形（JWT 7 天过期，Spec A §4）。注入过期 token 的表现是
        // CloudCLI 自己 getStoredAuthToken 丢弃它、退回登录页，而面板上写着「已连接」。
        let now = 1_800_000_000;
        assert!(!token_usable(&token_with_exp(now - 1), now));
    }

    #[test]
    fn a_token_inside_the_skew_window_is_already_treated_as_dead() {
        // 注入之后页面还要加载、还要发第一个请求。剩 30 秒不够，判成不可用、先重登。
        let now = 1_800_000_000;
        assert!(!token_usable(&token_with_exp(now + 30), now));
        assert!(token_usable(&token_with_exp(now + EXPIRY_SKEW_SECS + 10), now));
    }

    #[test]
    fn malformed_tokens_are_never_usable() {
        // 解析不出来时「保守沿用」会把一个坏 token 注进页面，用户看到登录页却不知道
        // 为什么；「保守重登」只多一次往返。所以一律不可用。
        let now = 1_800_000_000;
        for bad in ["", "not-a-jwt", "a.b", "a.b.c.d", "hdr.!!!notbase64!!!.sig"] {
            assert!(!token_usable(bad, now), "{bad} 不该被判为可用");
            assert_eq!(token_expires_at(bad), None, "{bad} 不该解析出 exp");
        }
    }

    #[test]
    fn a_payload_without_a_numeric_exp_is_not_usable() {
        use base64::Engine;
        let now = 1_800_000_000;
        for payload in [r#"{"iat":1}"#, r#"{"exp":"soon"}"#, r#"{"exp":null}"#, "[]"] {
            let b64 = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(payload);
            let token = format!("hdr.{b64}.sig");
            assert_eq!(token_expires_at(&token), None, "payload={payload}");
            assert!(!token_usable(&token, now), "payload={payload}");
        }
    }
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd src-tauri && cargo +stable test cloudcli::jwt`
Expected: FAIL —— `jwt` 模块不存在

- [ ] **Step 3: 实现两个纯函数**

`token_expires_at`：按 `.` 切成三段（不是三段 → `None`），取第 2 段用 `URL_SAFE_NO_PAD` 解码；**解不开时不要补 `=` 再试 STANDARD**——JWT 规范就是 base64url 无 padding，退化尝试只会让畸形输入更可能被解读成有效值。解出的字节 `serde_json::from_slice::<serde_json::Value>`，取 `exp` 的 `as_i64()`。

`token_usable`：`token_expires_at(t).is_some_and(|exp| exp - EXPIRY_SKEW_SECS > now_secs)`。

- [ ] **Step 4: 把判定接进 `cached_or_fresh_token` 并加 `launch_token`**

`mod.rs` 加 `mod jwt;`（只给本模块内部用，**不需要** `pub mod`——它不含 `#[tauri::command]`，没有 `__cmd__*` 宏要带出去）。

`cached_or_fresh_token`（`mod.rs:256`）的缓存命中分支加一道：取到缓存值后用 `jwt::token_usable(&t, now)` 过一遍，不可用则按缓存未命中处理（走 `fetch_token`）。`now` 用 `chrono::Utc::now().timestamp()`（`chrono` 已在依赖）。

新增 `pub(super) async fn launch_token() -> Result<String, String>`：`spawn_blocking` 读 `load_config()`（文件 I/O），`None` → `Err("cloudcli.credentials.missing".into())`；有配置则 `cached_or_fresh_token(&reqwest::Client::new(), &cfg).await`。

**`fetch_token` 的错误串要换成 i18n key**：它现在返回中文句子（`"CloudCLI 登录请求失败: {e}"` 等），直接冒泡到 webview 入口的 toast 上会绕过 i18n，且 `{e}` 可能带上 URL。改成 `auth.rs::classify_login_error` 已有的 key（`cloudcli.login.unreachable` / `cloudcli.login.badCredentials` / `cloudcli.login.failed`）。这是既有路径的文案修正，顺带做——它们目前只在接管失败时出现，本批次让它们进了主路径。

- [ ] **Step 5: 运行测试与构建**

Run: `cd src-tauri && cargo +stable test cloudcli::jwt -- --list && cargo +stable test cloudcli && cargo +stable build`
Expected: `--list` 要能列出上面六条测试名（确认新测试真进了二进制，不是复用旧的）；全 PASS，零警告

- [ ] **Step 6: Commit**

```bash
git add src-tauri/src/cloudcli/jwt.rs src-tauri/src/cloudcli/mod.rs
git commit -m "feat(settings): expire the cached CloudCLI token before reuse"
```

---

## Task 2: 打开目标解析与注入脚本（Rust 纯函数 + 建窗命令）

**Files:**
- Create: `src-tauri/src/cloudcli/webview.rs`
- Modify: `src-tauri/src/cloudcli/mod.rs`（`pub mod webview;`）、`src-tauri/src/lib.rs`（注册）
- Test: `src-tauri/src/cloudcli/webview.rs` 的 `#[cfg(test)] mod tests`

**为什么纯函数与命令要分明：** `WebviewWindowBuilder` 要 `AppHandle`，单测里造不出来。所以**所有判断**（打开哪个 URL、期望 origin 是什么、脚本长什么样、label 叫什么）都落在纯函数里，命令只做「调纯函数 → 查窗口在不在 → 建窗口」这三步编排。Review Focus 的前三条全部由纯函数覆盖。

**Interfaces:**
- Consumes: `super::launch_token`（Task 1）、`super::service::marker_base_url`（已有，`service.rs:443`）、`super::load_config`（已有）、`tauri::{WebviewWindowBuilder, WebviewUrl, Url}`（`tauri::Url` 是 `url::Url` 的重导出，`tauri/src/lib.rs:82`）
- Produces（纯函数，本 task 的测试主体）:
  - `const WINDOW_LABEL: &str = "cloudcli-local"`
  - `struct Launch { url: String, origin: String }`
  - `fn resolve_launch(base: &str) -> Result<Launch, String>` —— **同源对的唯一产地**。`url` 是要导航到的地址，`origin` 是注入脚本里用来守卫的 origin，两者由同一次 URL 解析得出
  - `fn injection_script(origin: &str, token: &str) -> String` —— 带 origin 守卫的 `localStorage.setItem('auth-token', ...)`
- Produces（Tauri 命令）:
  - `cloudcli_open_window() -> Result<(), String>` —— 解析地址 → 取可用 token → 已有窗口则聚焦、否则建窗

**`resolve_launch` 的地址来源与 `cloudcli_auth_status` 一致**（用户配置 > 服务 marker > 默认），复用 `mod.rs::resolve_base_url`。这不是风格统一，是 Review Focus 2 的根：面板上「已连接 http://localhost:3001」与入口打开的地址必须是同一个，否则注入的 origin 和打开的 origin 不是一个。

- [ ] **Step 1: 写失败测试**

```rust
    #[test]
    fn the_navigated_url_and_the_guarded_origin_always_agree() {
        // Review Focus 2：localhost 与 127.0.0.1 是两个 origin，localStorage 不互通。
        // 本机 marker 实测是 "http://localhost:3001"，而 DEFAULT_BASE_URL 是
        // "http://127.0.0.1:3001"。注一个、开另一个 → 页面读不到 token → 停在登录页，
        // 而面板上刚写着「账号已连接」。
        for base in [
            "http://localhost:3001",
            "http://127.0.0.1:3001",
            "http://192.168.5.21:3001",
            "https://cloudcli.example.com",
        ] {
            let l = resolve_launch(base).expect(base);
            let parsed = tauri::Url::parse(&l.url).expect(base);
            assert_eq!(parsed.origin().ascii_serialization(), l.origin, "base={base}");
        }
    }

    #[test]
    fn a_trailing_slash_does_not_change_the_origin() {
        assert_eq!(
            resolve_launch("http://localhost:3001/").unwrap().origin,
            resolve_launch("http://localhost:3001").unwrap().origin,
        );
    }

    #[test]
    fn the_default_port_is_part_of_the_origin_when_it_is_in_the_url() {
        // 3001 不是 http 的默认端口，所以必须留在 origin 串里。掉了的话守卫永不匹配，
        // 脚本一次也不执行，自动登录静默失效。
        assert_eq!(
            resolve_launch("http://localhost:3001").unwrap().origin,
            "http://localhost:3001",
        );
    }

    #[test]
    fn only_http_and_https_are_accepted() {
        // 地址来自 ~/.cloudcli/local-server.json 与用户填的配置，两者都可能是垃圾。
        for bad in ["file:///etc/passwd", "javascript:alert(1)", "", "   ", "not a url"] {
            assert!(resolve_launch(bad).is_err(), "{bad} 不该被接受");
        }
    }

    #[test]
    fn the_script_refuses_to_run_on_any_other_origin() {
        // Review Focus 1：initialization_script 在每次顶层导航都跑
        // （wry 用 WKUserScript + AtDocumentStart）。用户在 CloudCLI 页面里点一个外链，
        // 没有守卫的话一个 7 天有效、能读写整机会话历史的 JWT 就落进那个站点的
        // localStorage。守卫必须比对完整 origin，不是 hostname、不是前缀。
        let s = injection_script("http://localhost:3001", "tok");
        assert!(s.contains("window.location.origin"));
        assert!(s.contains(r#""http://localhost:3001""#), "守卫要比完整 origin:\n{s}");
        // 守卫必须在赋值之前
        let guard_at = s.find("window.location.origin").unwrap();
        let set_at = s.find("setItem").unwrap();
        assert!(guard_at < set_at, "守卫必须在 setItem 之前");
    }

    #[test]
    fn the_script_writes_the_key_cloudcli_actually_reads() {
        // 已核实上游：localStorage['auth-token']（../claudecodeui/src/shared/authToken.ts:103）。
        // 换 key 名等于自动登录整条功能静默失效，而界面上看不出区别。
        let s = injection_script("http://localhost:3001", "tok");
        assert!(s.contains("'auth-token'") || s.contains(r#""auth-token""#));
    }

    #[test]
    fn the_token_and_the_origin_are_json_escaped_into_the_script() {
        // 两者都拼进 JS 源码。token 是 base64url（不含引号），但 origin 来自用户配置的
        // 地址，而「拼字符串进 JS」出错一次就是注入。所以两者一律走 serde_json 转义。
        // 判据是「原始的裸引号不出现在产物里」——转义后应是 \" 而非 "。
        let s = injection_script(r#"http://a"b"#, r#"to"ken"#);
        assert!(!s.contains(r#"a"b"#), "origin 的裸引号没转义:\n{s}");
        assert!(!s.contains(r#"to"ken"#), "token 的裸引号没转义:\n{s}");
        assert!(s.contains(r#"a\"b"#), "应保留转义后的内容:\n{s}");
    }

    #[test]
    fn the_window_label_is_not_the_main_window() {
        // capabilities/default.json 的 windows 字段是 ["main"]。label 不是 main，
        // CloudCLI 页面就调不到灵妙的任何 Tauri 命令——那是我们要的隔离。
        // 叫成 "main" 既建不起来（label 重复）又会打开这道隔离。
        assert_ne!(WINDOW_LABEL, "main");
        assert!(!WINDOW_LABEL.is_empty());
    }
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd src-tauri && cargo +stable test cloudcli::webview`
Expected: FAIL —— `webview` 模块不存在

- [ ] **Step 3: 实现 `resolve_launch`**

`tauri::Url::parse(base.trim())`，scheme 不是 `http`/`https` → `Err("cloudcli.launch.badAddress".into())`。`origin` 取 `parsed.origin().ascii_serialization()`；**`url` 也从 `parsed` 回取**（`parsed.to_string()`），不要把入参原样带出去——那会让「同源对由一次解析得出」这个保证失效。

`origin()` 对 opaque origin 返回 `"null"`，那种情况一律 `Err`。

- [ ] **Step 4: 实现 `injection_script`**

形状（`{origin}` / `{token}` 两处都用 `serde_json::to_string()` 转义后插入，**不手拼引号**）：

```js
(function () {
  if (window.location.origin !== <origin>) return;
  try { window.localStorage.setItem('auth-token', <token>); } catch (e) {}
})();
```

`try/catch` 的理由具体：`incognito` 模式下 localStorage 仍可用，但如果将来改成别的存储策略、或页面处在某些受限上下文里，`setItem` 会抛。抛出来的异常会打断 `AtDocumentStart` 的脚本执行，而**我们拿不到那个异常**（脚本在远程页面的上下文里跑）——表现是页面行为正常但没登录，无从归因。吞掉它至少让页面按「没有 token」正常走到登录页。

- [ ] **Step 5: 实现 `cloudcli_open_window`**

`async fn`（上游明文：Windows 上同步命令里建窗口会死锁，wry#583）。四步：

1. `spawn_blocking` 读 `load_config()`，`resolve_base_url(cfg.as_ref())` → `resolve_launch(&base)?`
2. `super::launch_token().await?`
3. `app.get_webview_window(WINDOW_LABEL)`：已存在 → `unminimize` + `show` + `set_focus`，**直接返回 `Ok(())`**（Review Focus 3）
4. 否则 `WebviewWindowBuilder::new(&app, WINDOW_LABEL, WebviewUrl::External(url))` 配 `.title(...)` / `.inner_size(1200.0, 800.0)` / `.initialization_script(script)` / `.incognito(true)` → `.build()`

**`build()` 的 `Err` 必须重新包装成 `Err("cloudcli.launch.windowFailed".into())`**，不要 `format!("{e}")`——错误里可能带着注入脚本片段，而脚本里有 token（Global Constraints 第三条：token 绝不进日志）。

**不要 `.visible(false)` 再手动 `show()`**：没有需求要延迟显示，而多一步就多一个「脚本没跑完就显示了」的窗口期要推理。

- [ ] **Step 6: 给 `on_window_event` 加 label 守卫（不加则 CloudCLI 窗口关不掉）**

`lib.rs:336-354` 的 `on_window_event` 对**所有**窗口生效，而 macOS 分支是 `hide_window_to_dock(window) + api.prevent_close()`、Windows 分支是 `window.hide() + api.prevent_close()`。新窗口会命中同一分支：**用户点红灯，窗口只是隐藏**，进程里仍留着一个持有 token 的 webview，而且没有任何入口能把它找回来（托盘「显示灵妙」与 Dock Reopen 都只认 `main`，见 `show_main_window`）。

本批次之前只有一个窗口，所以这是潜在缺陷；新增窗口后它是现存 bug，必须在这里处理。

改法：两个 `CloseRequested` 分支外层加 `if window.label() == "main"`。非 main 窗口不拦截，走默认关闭。

> `hide_window_to_dock` 内部的全屏轮询也只对主窗口有意义，不必动它。

- [ ] **Step 7: 注册到 `lib.rs`**

`cloudcli/mod.rs` 加 `pub mod webview;`（照 `pub mod service;` 的注释写明为何必须完整路径）。`lib.rs::invoke_handler!` 里加 `cloudcli::webview::cloudcli_open_window`，紧跟 `cloudcli::install::cloudcli_env_and_plan` 之后。

**不动 `capabilities/default.json`**（Global Constraints 第一条：Rust 侧建窗口不经 IPC authority）。

- [ ] **Step 8: 运行测试与构建**

Run: `cd src-tauri && cargo +stable test cloudcli::webview -- --list && cargo +stable test cloudcli && cargo +stable build`
Expected: `--list` 列出八条测试名；全 PASS，零警告

- [ ] **Step 9: Commit**

```bash
git add src-tauri/src/cloudcli/webview.rs src-tauri/src/cloudcli/mod.rs src-tauri/src/lib.rs
git commit -m "feat(settings): open CloudCLI in a webview window with token injection"
```

---

## Task 3: 打开方式偏好（Rust 侧的持久化）

**Files:**
- Modify: `src-tauri/src/app_settings.rs`、`src-tauri/src/lib.rs`
- Test: `src-tauri/src/app_settings.rs` 的既有 `#[cfg(test)] mod tests`

**为什么偏好存在 `app_settings` 而不是 `cloudcli.json`：** `cloudcli.json` 装的是凭据（0600，含明文密码），而这是一个 UI 偏好，和「终端 copy-on-select」「默认展开文件面板」同类。混进凭据文件意味着改一个开关要重写含密码的文件，多一次把密码写坏的机会。`app_settings.rs` 已有 `save_terminal_copy_on_select` 等七个同形状的命令，照抄其中一个。

**默认 `true`（走 webview）。** 理由：webview 是 Spec A §3.3 用户在了解代价后选定的路径，默认值应当是设计意图；§7.1 的退路是「实测发现干扰后能切」，不是「默认先退”。若 Task 6 实测确有干扰，改默认值是一行。

**Interfaces:**
- Produces:
  - `AppSettings.cloudcli_open_in_webview: bool`（`#[serde(default = "default_true")]`，该辅助函数已存在于 `app_settings.rs`）
  - `save_cloudcli_open_in_webview(enabled: bool) -> Result<AppSettings, String>`

- [ ] **Step 1: 写失败测试**

```rust
    #[test]
    fn open_in_webview_defaults_to_true_for_settings_written_before_this_field() {
        // 存量用户的 settings.json 里没有这个字段。缺字段默认 false 的话，
        // 升级后入口会静默从 webview 变成外部浏览器——自动登录消失，
        // 而用户什么都没改过。
        let s: AppSettings = serde_json::from_str("{}").unwrap();
        assert!(s.cloudcli_open_in_webview);
        assert!(AppSettings::default().cloudcli_open_in_webview);
    }

    #[test]
    fn an_explicit_false_survives_a_round_trip() {
        // 这个 false 是 §7.1 的退路。序列化丢掉它 = 用户关掉 webview 后重启又开回来。
        let mut s = AppSettings::default();
        s.cloudcli_open_in_webview = false;
        let back: AppSettings = serde_json::from_str(&serde_json::to_string(&s).unwrap()).unwrap();
        assert!(!back.cloudcli_open_in_webview);
    }
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd src-tauri && cargo +stable test app_settings::tests::open_in_webview`
Expected: FAIL —— 字段不存在（编译错误）

- [ ] **Step 3: 加字段与命令**

`AppSettings` 加字段（带 `#[serde(default = "default_true")]` 与一行注释说明它是 §7.1 的退路开关）；`Default::default()` 里给 `true`；`save_cloudcli_open_in_webview` 照 `save_terminal_copy_on_select`（`app_settings.rs:1033`）写——读、改、存、返回新值。

- [ ] **Step 4: 注册并回归**

`lib.rs::invoke_handler!` 加 `app_settings::save_cloudcli_open_in_webview`，紧跟 `save_terminal_copy_on_select` 之后。

Run: `cd src-tauri && cargo +stable test app_settings -- --list && cargo +stable test app_settings && cargo +stable build`
Expected: `--list` 列出两条新测试；全 PASS

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/app_settings.rs src-tauri/src/lib.rs
git commit -m "feat(settings): persist the CloudCLI open-mode preference"
```

---

## Task 4: 右栏入口按钮

**Files:**
- Create: `src/components/cloudcli-entry/launchState.ts`
- Create: `src/components/cloudcli-entry/CloudCliLaunchButton.tsx`
- Modify: `src/components/RightToolbar.tsx`、`src/components/ProjectPage.tsx`、`src/styles/layout.ts`、`src/i18n.tsx`
- Test: `src/test/cloudcli-launch-state.test.ts`、`src/test/cloudcli-launch-button.test.tsx`、`src/test/right-toolbar-cloudcli.test.tsx`

**为什么新建 `cloudcli-entry/` 而不是放进 `app-settings/cloudcli/`：** 那个目录是设置面板的卡片，这个组件挂在右栏、与设置对话框无关（设置面板可能根本没打开过）。放进去会让「改设置面板」和「改右栏」共用一个目录，而两者的渲染时机、可见性条件、测试夹具都不同。`launchState.ts` 的纯判定也不进 `app-settings/cloudcli/types.ts`——那是面板卡片的判定集中地，入口按钮的判据（服务在不在 + 凭据配没配）与卡片的判据（能不能停服务 / 能不能注册）不是同一组事实。

**Interfaces:**
- Consumes: `cloudcli_service_status` / `cloudcli_auth_status`（批次 1 已有）、`cloudcli_open_window`（Task 2）、`load_app_settings`（已有）、`openUrl`（`@tauri-apps/plugin-opener`，`HandedOffPane` 已在用）、`CLOUDCLI_ENABLED`（`featureFlags.ts`）
- Produces:
  - `type CloudCliLaunchState = "ready" | "serviceDown" | "noCredentials"`
  - `cloudCliLaunchState(service, auth): CloudCliLaunchState`
  - `launchBlockedReasonKey(state): string | null` —— `"ready"` → `null`，否则是 i18n key
  - `CloudCliLaunchButton({ visible })`

**按钮自己探测，不从 `ProjectPage` 接 props。** 它需要的两份状态（服务、认证）没有任何别的右栏组件要用，提到 `ProjectPage` 去就是让一个 800 行的组件再多两个 state。代价是它自己要管 `visible` 门控——那是 Review Focus 7，由测试钉住。

**探测时机：`visible` 变 true 时探一次，不轮询。** 服务状态会在面板里被改变（启停按钮），但那时用户正看着设置对话框；关掉对话框回到右栏，`visible` 没变化，按钮状态可能过时。取舍：**过时的代价是点一下得到一个 toast（而不是一个白窗口）**，因为 `cloudcli_open_window` 自己会因服务不可达而 `Err`；轮询的代价是 N 个项目各一份定时器打同一个本机服务。选不轮询。另外监听 `APP_SETTINGS_CHANGED_EVENT`（`GeneralPanel` 已在用这个事件）来跟上打开方式开关的变化——那个开关改完用户很可能立刻去点入口。

- [ ] **Step 1: 写失败测试（纯判定）**

```ts
describe("入口按钮的三态判定", () => {
  it("服务在跑 + 凭据可用 → ready", () => {
    expect(cloudCliLaunchState(SERVICE_RUNNING, AUTH_CONNECTED)).toBe("ready");
    expect(launchBlockedReasonKey("ready")).toBeNull();
  });

  it("服务没跑 → serviceDown，且给出可执行的下一步", () => {
    // Review Focus 5：不能开一个白窗口，也不能静默什么都不发生。
    expect(cloudCliLaunchState(SERVICE_STOPPED, AUTH_CONNECTED)).toBe("serviceDown");
    expect(launchBlockedReasonKey("serviceDown")).toBe("cloudcli.launch.serviceDown");
  });

  it("服务在跑但没存凭据 → noCredentials", () => {
    // 没凭据换不到 JWT，webview 开出来就是登录页，外部浏览器也一样。
    expect(cloudCliLaunchState(SERVICE_RUNNING, AUTH_NO_CREDENTIALS)).toBe("noCredentials");
    expect(launchBlockedReasonKey("noCredentials")).toBe("cloudcli.launch.noCredentials");
  });

  it("凭据存了但登不上去 → noCredentials，不是 ready", () => {
    // loginOk=false 的意思是密码不对。这时打开只会得到登录页，
    // 而「打开按钮能点」会让用户以为凭据没问题。
    expect(cloudCliLaunchState(SERVICE_RUNNING, AUTH_BAD_PASSWORD)).toBe("noCredentials");
  });

  it("外部启动的服务同样可以打开", () => {
    // ownedByUs=false 只限制「能不能停」（Spec A §3.8），不限制「能不能看」。
    // 把它一起挡掉会让用自己终端起服务的用户完全用不上这个入口。
    expect(cloudCliLaunchState(SERVICE_EXTERNAL, AUTH_CONNECTED)).toBe("ready");
  });

  it("服务在跑但 marker 里没有地址 → serviceDown，不猜地址", () => {
    // marker 的 url 字段是 Option（service.rs:29），所以 running && url=null 可达。
    // 用 DEFAULT_BASE_URL 兜底会打开一个猜出来的地址，而面板上显示的是另一个——
    // 与 Review Focus 2 同一类错配。
    const noUrl = { ...SERVICE_RUNNING, url: null };
    expect(cloudCliLaunchState(noUrl, AUTH_CONNECTED)).toBe("serviceDown");
  });

  it("服务没跑且没凭据 → 先报服务，不报凭据", () => {
    // 两个都缺时只能说一件事。先说服务：它是上游依赖，而且凭据状态在服务不可达时
    // 本来就探不准（reachable=false 时 needsSetup/loginOk 都是 null）。
    expect(cloudCliLaunchState(SERVICE_STOPPED, AUTH_UNREACHABLE)).toBe("serviceDown");
  });
});
```

- [ ] **Step 2: 写失败测试（呈现与分流）**

```tsx
describe("入口按钮的呈现", () => {
  it("ready 时可点，点击走 webview 命令", async () => {
    renderButton({ visible: true, settings: { cloudcli_open_in_webview: true } });
    fireEvent.click(await screen.findByTitle("toolbar.cloudcli"));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("cloudcli_open_window"));
    expect(openUrl).not.toHaveBeenCalled();
  });

  it("开关为外部浏览器时走 openUrl，不建 webview 窗口", async () => {
    // Review Focus 6：§7.1 的退路价值全在这个开关真生效。
    renderButton({ visible: true, settings: { cloudcli_open_in_webview: false } });
    fireEvent.click(await screen.findByTitle("toolbar.cloudcli"));
    await waitFor(() => expect(openUrl).toHaveBeenCalledWith("http://localhost:3001"));
    expect(invokeMock).not.toHaveBeenCalledWith("cloudcli_open_window");
  });

  it("服务没跑时禁用，并用 title 说明原因", async () => {
    renderButton({ visible: true, service: SERVICE_STOPPED });
    const btn = (await screen.findByTitle("cloudcli.launch.serviceDown")) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
  });

  it("打开失败时提示，不静默", async () => {
    // cloudcli_open_window 会因服务在探测之后挂掉而 Err（状态不轮询，见组件注释）。
    invokeMock.mockRejectedValueOnce("cloudcli.launch.windowFailed");
    renderButton({ visible: true });
    fireEvent.click(await screen.findByTitle("toolbar.cloudcli"));
    await waitFor(() => expect(toastMock).toHaveBeenCalledWith("cloudcli.launch.windowFailed"));
  });

  it("点击期间按钮禁用，避免连点建出两次窗口", async () => {
    renderButton({ visible: true, pendingOpen: true });
    const btn = (await screen.findByTitle("toolbar.cloudcli")) as HTMLButtonElement;
    fireEvent.click(btn);
    expect(btn.disabled).toBe(true);
  });
});

describe("探测的可见性门控", () => {
  it("不可见时一次探测都不发", () => {
    // Review Focus 7：App.tsx 对 mountedProjects 逐个常驻挂载、用 visible 切 CSS 显隐，
    // ProjectPage 并不卸载。少这个守卫就是 N 份探测打同一个本机服务
    // （与 AGENTS.md 记的 OPEN_AGENT_UPGRADE_EVENT 缺陷②是同一类问题）。
    renderButton({ visible: false });
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("从不可见变可见时探一次", async () => {
    const { rerender } = renderButton({ visible: false });
    rerender(<CloudCliLaunchButton visible />);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("cloudcli_service_status"));
  });

  it("设置变更事件会重新探测，跟上打开方式开关", async () => {
    renderButton({ visible: true });
    await waitFor(() => expect(invokeMock).toHaveBeenCalled());
    invokeMock.mockClear();
    fireEvent(window, new Event(APP_SETTINGS_CHANGED_EVENT));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("load_app_settings"));
  });
});
```

- [ ] **Step 3: 写失败测试（工具条分组）**

```tsx
describe("右栏工具条上的 CloudCLI 入口", () => {
  it("与面板开关组之间有分隔，不混在一起", () => {
    // Spec A §5.2：点击是开独立窗口、不切换右栏内容。混进开关组会让用户
    // 预期点了会换右栏，而实际上弹出一个窗口。
    // 判据是 DOM 顺序上「面板按钮 → 分隔 → 入口」，分隔元素带 data-toolbar-divider
    // （现有那条也要补上这个属性，它本来没有任何可定位标识）。
    const { container } = renderToolbar();
    const seq = Array.from(
      container.querySelectorAll("button[title], [data-toolbar-divider]"),
    );
    const idx = (el: Element) => seq.indexOf(el);
    const panel = idx(screen.getByTitle("toolbar.fileExplorer"));
    const entry = idx(screen.getByTitle("toolbar.cloudcli"));
    const divider = seq.findIndex(
      (el, i) => i > panel && i < entry && el.hasAttribute("data-toolbar-divider"),
    );
    expect(divider).toBeGreaterThan(-1);
  });

  it("点入口不切换右栏面板", () => {
    // 它不是面板开关（Spec A §5.2）。判据是 onToggle 没被调用，而不是「没有高亮」——
    // `IconButton` 的 active 态走 inline style，没有可断言的属性（已知技术债，本批次
    // 复用它但不重写，见自审记录）。
    const onToggle = vi.fn();
    renderToolbar({ activePanel: "files", onToggle });
    fireEvent.click(screen.getByTitle("toolbar.cloudcli"));
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("CLOUDCLI_ENABLED 为 false 时整个入口消失", () => {
    // 门控点此前只有 AppSettingsDialog::visibleNavItems，本批次多一处。
    renderToolbar({ cloudcliEnabled: false });
    expect(screen.queryByTitle("toolbar.cloudcli")).toBeNull();
  });
});
```

- [ ] **Step 4: 运行测试确认失败**

Run: `pnpm test -- cloudcli-launch right-toolbar-cloudcli`
Expected: FAIL —— 模块不存在

- [ ] **Step 5: 实现 `launchState.ts`**

三态判定，顺序是 `serviceDown` → `noCredentials` → `ready`（测试第六条钉住了这个顺序）。`ready` 要求 `service.running && auth.credentialsSaved && auth.loginOk === true`。

`launchBlockedReasonKey` 返回纯 key，调用方自己 `t()`。

- [ ] **Step 6: 实现 `CloudCliLaunchButton.tsx`**

`IconButton` 复用（`Cloud` 图标，与设置导航同一个，`AppSettingsDialog.tsx:71` 已在用）。探测用 `Promise.allSettled` 三路（service / auth / settings），各自降级——与 `CloudCliPanel` 同一套降级常量语义，但**不复用它的常量**（那些是面板的模块私有，导出它们会让面板的降级值变成跨目录契约）。

点击分流：`openInWebview ? invoke("cloudcli_open_window") : openUrl(url)`。两条都 `catch` 后走 `useToast().showToast(t(key))`（`ProjectPage` 已在用这个 hook）。

**外部浏览器那条的 url 来源**：`service.url` 的类型是 `string | null`（`types.ts:15`）。`ready` 态蕴含 `running`，而 `service_status_from_marker` 在 running 时 url 来自 marker——但 marker 的 `url` 字段本身是 `Option`，所以 `running && url === null` 在类型上可达。这种情况下落到 `cloudcli.launch.serviceDown`（没有地址等于打不开），不要用 `DEFAULT_BASE_URL` 兜底：那会打开一个猜出来的地址，而面板上显示的是另一个（Review Focus 2 的同一类错配）。把这个条件并进 `cloudCliLaunchState`——它已经吃 `service` 整个对象，加一个 `Boolean(service.url)` 即可，不必新增参数。

`visible=false` 时**在 effect 的第一行 return**，不是条件渲染——条件渲染会在 `visible` 翻转时丢掉组件内部状态，而我们希望切回来时不重新闪一次 loading。

- [ ] **Step 7: 接进 `RightToolbar` 与 `ProjectPage`**

`RightToolbar` 新增 `visible: boolean` prop（`ProjectPage` 透传自己的 `visible`），在终端按钮与现有 `rightToolbarDivider` 之后、搜索按钮之前插入一个新的分隔 + `<CloudCliLaunchButton visible={visible} />`，用 `CLOUDCLI_ENABLED` 门控整段。

分隔线元素加 `data-toolbar-divider` 属性（测试要定位它；现有那条也一并加上，它本来没有任何可定位标识）。

- [ ] **Step 8: 运行测试与构建**

Run: `pnpm test -- cloudcli-launch right-toolbar-cloudcli && pnpm build && pnpm lint`
Expected: 全 PASS；`pnpm build` 零 TS 错误

- [ ] **Step 9: Commit**

```bash
git add src/components/cloudcli-entry src/components/RightToolbar.tsx src/components/ProjectPage.tsx src/styles/layout.ts src/i18n.tsx src/test/cloudcli-launch-state.test.ts src/test/cloudcli-launch-button.test.tsx src/test/right-toolbar-cloudcli.test.tsx
git commit -m "feat(settings): add a CloudCLI launch entry to the right toolbar"
```

---

## Task 5: 卡片五 · 打开方式与可写说明

**Files:**
- Create: `src/components/app-settings/cloudcli/OpenModeCard.tsx`
- Modify: `src/components/app-settings/cloudcli/CloudCliPanel.tsx`、`src/components/app-settings/types.ts`、`src/styles/panels.ts`、`src/i18n.tsx`
- Test: `src/test/cloudcli-open-mode-card.test.tsx`

**这张卡片扛两件事：** §7.1 的退路开关，以及 §5.8 要求的「卡片三或入口处给一句说明，让用户知道这个 web 页是可写的，不是只读看板」。放在一起是因为它们对着同一个动作（打开那个页面）：一个决定怎么打开，一个说明打开之后能干什么。

**插在 `AccountCard` 之后**，顺序仍是依赖顺序——没凭据就打不开（`cloudCliLaunchState` 的 `noCredentials`），所以它在凭据卡片下游。

**Interfaces:**
- Consumes: `load_app_settings` / `save_cloudcli_open_in_webview`（Task 3）、`APP_SETTINGS_CHANGED_EVENT`（已有）
- Produces: `OpenModeCard({ busy })` —— 自持开关状态（与 `GeneralPanel` 的 toggle 同形状：乐观更新 + 失败回滚）

- [ ] **Step 1: 写失败测试**

```tsx
describe("打开方式卡片", () => {
  it("默认是 webview（自动登录）", async () => {
    renderCard({ cloudcli_open_in_webview: true });
    const toggle = (await screen.findByRole("switch")) as HTMLElement;
    expect(toggle.getAttribute("aria-checked")).toBe("true");
  });

  it("关掉后保存 false，并说明代价是要手动登录", async () => {
    // §7.1 的退路：代价是首次手动登录，但 JWT 7 天有效，实际是 7 天一次。
    // 不写清代价，用户关掉后会把「要登录」当成 bug 报回来。
    renderCard({ cloudcli_open_in_webview: true });
    fireEvent.click(await screen.findByRole("switch"));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("save_cloudcli_open_in_webview", { enabled: false }),
    );
    expect(screen.getByText("cloudcli.openMode.externalHint")).toBeTruthy();
  });

  it("保存失败时回滚显示，不留下一个假的已生效状态", async () => {
    invokeMock.mockRejectedValueOnce("boom");
    renderCard({ cloudcli_open_in_webview: true });
    fireEvent.click(await screen.findByRole("switch"));
    await waitFor(() =>
      expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true"),
    );
  });

  it("始终展示「这个页面是可写的」说明，与开关状态无关", () => {
    // Spec A §5.8：CloudCLI 能新建/resume 会话、能 commit/push、能读写文件，
    // 第一项项目就是整个 $HOME。两种打开方式下能力都一样，所以说明不随开关变。
    renderCard({ cloudcli_open_in_webview: false });
    expect(screen.getByText("cloudcli.openMode.writableWarning")).toBeTruthy();
  });

  it("切换中禁用开关，避免连点发出两次保存", async () => {
    // 禁用表达沿用 GeneralPanel 的既有写法：disabled 属性 + data-disabled
    // （`GeneralPanel.tsx:343-345`），不是 aria-disabled。
    renderCard({ cloudcli_open_in_webview: true, busy: true });
    const toggle = (await screen.findByRole("switch")) as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm test -- cloudcli-open-mode-card`
Expected: FAIL —— 模块不存在

- [ ] **Step 3: 实现卡片**

卡片外形沿用 `s.hooksPanelCard` + `s.hooksPanelRow` + `s.hooksPanelActions`（前两批的形状）。开关用 `GeneralPanel` 里既有的 toggle 写法（`role="switch"` + `aria-checked`），不引入新原语。

保存成功后 `window.dispatchEvent(new Event(APP_SETTINGS_CHANGED_EVENT))`——入口按钮监听它来跟上开关变化（Task 4 Step 6）。

`cloudcli.openMode.writableWarning` 用 `s.cloudcliWarnRow`（批次 1 已有，局域网警示在用）。

- [ ] **Step 4: 接进 `CloudCliPanel`**

在 `AccountCard` 之后插 `<OpenModeCard busy={busy} />`。**不改任何既有卡片的 props。**

- [ ] **Step 5: 运行测试与构建**

Run: `pnpm test -- cloudcli && pnpm build && pnpm lint`
Expected: 全 PASS。`cloudcli-panel.test.tsx` 可能因新增卡片的 `load_app_settings` 调用而需要补 mock——补 mock，不改断言。

- [ ] **Step 6: Commit**

```bash
git add src/components/app-settings/cloudcli src/components/app-settings/types.ts src/styles/panels.ts src/i18n.tsx src/test/cloudcli-open-mode-card.test.tsx
git commit -m "feat(settings): add the CloudCLI open-mode card"
```

---

## Task 6: §7.1 终端性能红线实测（本批次的交付门槛）

**Files:**
- Create: `docs/superpowers/evidence/2026-10-27-cloudcli-webview-terminal-sample.md`
- Modify: 无代码改动（除非实测要求回退，见 Step 6）

**这一项不是可选的**（Spec A §3.10 + kickoff 明文）。真实风险：webview 窗口里跑的 CloudCLI web 端自己也用 xterm.js（已核实 `../claudecodeui/package.json:160-164`：`@xterm/xterm` + `addon-webgl` + `addon-fit` + `addon-clipboard` + `addon-web-links`），所以可能出现「同一个 WKWebView 进程里有两套终端」。

**先说清一件事实，它决定了要抓几个 pid：** 灵妙的主窗口与 CloudCLI 窗口是同一个 `WKWebViewConfiguration` 家族下的两个 webview，但 **WebKit 是按 origin 分 WebContent 进程的**——主窗口是 `tauri://localhost`（或 dev 下的 `http://localhost:1420`），CloudCLI 窗口是 `http://localhost:3001`。所以**预期是两个 WebContent 进程**。这是推理不是实测，**Step 2 的第一件事就是验证它**；如果实际只有一个进程，那才是真正要担心的情形（两套 xterm 抢同一个主线程），后续步骤的判据要据此调整。

> 按红线章节的顺序：**先 A/B 砍假设空间，再 sample 抓栈，最后才读源码推理。** 跳过前两步直接推理历史上已导致 2 个月跑偏。

- [ ] **Step 1: 30 秒 A/B 砍假设空间（必须先做）**

用户在真实桌面会话里跑 `pnpm tauri dev`，然后：

1. 在灵妙里起一个会产生大量输出的任务（`npm install` 或 `yes | head -5000000`），拖选终端文本、切换输入法打字——**记下手感基线**
2. 关掉 CloudCLI 窗口，重复同一动作
3. 打开 CloudCLI 窗口但**不**在里面开终端（停在项目列表页），重复
4. 在 CloudCLI 窗口里也开一个终端并跑输出，重复

**这四步是在砍假设空间**：若 1 与 2 无差别，「webview 存在」这个假设就被砍掉了，后面只需要盯 4；若 3 就有差别，问题不在 xterm 而在窗口本身（渲染/事件循环），方向完全不同。

要用户回报的，就三句话：
- 「哪一步开始卡」
- 「卡的是选区、打字、还是输出滚动」
- 「卡的那一步，关掉 CloudCLI 窗口后是否立刻恢复」

- [ ] **Step 2: 抓 sample（卡顿时现场抓，不要事后追忆）**

```bash
# 先确认有几个 WebContent 进程，以及哪个属于谁
ps -ax -o pid,command | grep -i 'com.apple.WebKit.WebContent' | grep -v grep
# 对每一个都抓 8 秒
sample <pid> 8 -file /tmp/cloudcli-webview-<pid>.sample
```

对照组同样要抓：**CloudCLI 窗口关闭时**的灵妙主窗口 WebContent，同样 8 秒、同样在做拖选/打字。没有对照组的 sample 说明不了任何事（红线章节第 4 条）。

要看的三处（与红线章节的既有结论对齐）：
- `EditorState::stringForCandidateRequest` / `wordRangeFromPosition` / ICU 簇分析 —— IME 路径，2026-05 的真因
- hit-test 遍历（`RenderText` / `nodeAtPoint`）—— 选区路径
- 主线程占比：卡顿时灵妙主窗口 WebContent 的主线程在干什么

- [ ] **Step 3: 写证据文档**

`docs/superpowers/evidence/2026-10-27-cloudcli-webview-terminal-sample.md`，必须含：

1. 进程拓扑：实际看到几个 WebContent、各自的 origin（**这是 Step 1 推理的验证结果，写实际观测值**）
2. Step 1 四步 A/B 的手感结论
3. 每组 sample 的主线程栈头部（前 10 帧）与主线程占比，前后并排
4. 结论一句话，并明确标注它由哪组对照支撑

**不接受「体感没变化」作为结论**（Spec A §8 明文）。如果 Step 1 四步都无感，照样要抓 sample——「无感」也需要数据支撑，否则下次有人改动这里时没有基线可比。

- [ ] **Step 4: 把结论固化成测试（只有在实测发现干扰时才做）**

若实测确有干扰，退路是把 `cloudcli_open_in_webview` 的默认值改成 `false` 并在卡片文案里说明原因。那是一行改动 + Task 3 两条测试的断言翻转。

**若实测无干扰，不要加任何「防止将来干扰」的测试**——那种测试测不到真实的渲染行为，只会变成一道需要维护的空门禁。结论留在证据文档里。

- [ ] **Step 5: 用户亲自跑的其余验收清单**

以下都需要真实交互，agent 跑不了。每一项写清**要观察什么**与**要回报什么**：

| # | 步骤 | 观察什么 | 回报什么 |
| --- | --- | --- | --- |
| 1 | 服务没跑时看右栏入口 | 按钮是否禁用、hover 的 title 是否说「服务未运行」 | 是/否 + title 原文 |
| 2 | 在面板里启动服务，关掉设置对话框，点入口 | 按钮是否变可用（状态不轮询，靠 `APP_SETTINGS_CHANGED_EVENT`；若仍禁用则这条通路没覆盖到服务启停，是个真缺口） | 可用/仍禁用 |
| 3 | 点入口打开窗口 | **是否直接进了 CloudCLI 主界面，而不是登录页** —— 这是本批次的核心交付 | 进了哪个页面 |
| 4 | 在那个窗口里按 ⌘R 刷新 | 刷新后是否仍登录（`AtDocumentStart` 每次导航都跑，预期仍登录） | 仍登录/退回登录页 |
| 5 | 在窗口里点一个外链（CloudCLI 的 docs 链接或 git 面板里的仓库链接） | 导航后开 devtools 看 `localStorage.getItem('auth-token')` —— **必须是 null** | null/有值（有值就是 Review Focus 1 失守，立刻停下） |
| 6 | 再点一次右栏入口 | 是否把已有窗口拉到前面，而不是报错 | 聚焦/报错 |
| 7 | 关掉 CloudCLI 窗口再点入口 | 是否能重新打开 | 能/不能 |
| 8 | 把开关切到「外部浏览器」，点入口 | 是否用系统浏览器打开，且**停在登录页**（这是退路的已知代价，不是 bug） | 浏览器/webview |
| 9 | 关掉灵妙（⌘Q） | CloudCLI 窗口是否一起关掉；CloudCLI 服务是否按 §3.8 停掉 | 窗口/服务各自的结果 |
| 10 | 手机在同一 Wi-Fi 下打开面板给出的局域网地址 | 能否看到灵妙启动的 claude 任务 | 能/不能 |

第 5 条是安全项，优先级最高。第 9 条要留意：主窗口的 `CloseRequested` 在 macOS 上是 `prevent_close` + hide（`lib.rs:341`），而 `on_window_event` 对**所有**窗口生效——**CloudCLI 窗口会命中同一个分支，点红灯会变成隐藏而不是关闭**，于是用户以为关了、实际还在后台持着 token。实现时需在那个 handler 里按 `window.label() == "main"` 加守卫；这条已写进 Task 2 的实现，但真实行为必须在这里验。

- [ ] **Step 6: Commit**

```bash
git add docs/superpowers/evidence/2026-10-27-cloudcli-webview-terminal-sample.md
git commit -m "docs: record the CloudCLI webview terminal sample evidence"
```

---

## Task 7: 验收与文档

**Files:**
- Modify: `CHANGELOG.md`、`AGENTS.md`

- [ ] **Step 1: 完整回归**

Run: `pnpm build && pnpm test && pnpm lint && cd src-tauri && cargo +stable test`
Expected: 全绿。基线是 main 上 `pnpm test` 1147/1147、`cargo +stable test` 339/339。Rust 侧另跑 `cargo +stable test cloudcli -- --list` 确认本批次新测试真在二进制里（批次 1 被「编译失败复用旧二进制」骗过一次）。

- [ ] **Step 2: UI 截图**

按 AGENTS.md：暗色 + 亮色各一套，覆盖右栏入口的 `ready` / `serviceDown` / `noCredentials` / 打开中（busy）态，以及卡片五的开关两态。

`screencapture` 拿不到像素（macOS 录屏权限的授予对象是跑 agent 的终端程序，agent 改不了）。用 `agent-browser` 对着 `localhost:1420`，或建一个临时预览页挂真实组件、只替换 props，截完删掉——批次 2 就是这么做的，并且**靠截图逮到一个测试没逮到的 bug**（文案承诺了一个被连带删掉的文档链接）。

webview 窗口本身的截图只能由用户提供（那是一个独立的原生窗口，不在 1420 的页面里）。

- [ ] **Step 3: 如实标注未实测的部分**

| 路径 | 怎么验 | 验到什么程度 |
| --- | --- | --- |
| token 注入与 origin 守卫 | 纯函数单测（守卫存在、在 setItem 之前、比对完整 origin） | **逻辑已覆盖；真实 WebKit 里「外链导航后 token 不存在」由 Task 6 Step 5 第 5 条人工验** |
| `localhost` / `127.0.0.1` 同源 | `resolve_launch` 的同源对单测 | 逻辑已覆盖；真实打开由 Task 6 Step 5 第 3 条验 |
| JWT 过期后自动重登 | `token_usable` 单测（含 skew 窗口） | **判定已覆盖；「进程开 8 天后点入口」未真机实测**——造这个状态要么等 7 天，要么改系统时钟（会连带影响 claude/codex 的 token 与 git 时间戳，不可归因）。不做 |
| Windows 的 webview（WebView2）localStorage 注入时机 | 无 | **完全未实测**，随批次 4 交。上游文档指出 Windows 的 init script 行为与 macOS 不同（「scripts are always added to subframes」） |
| `incognito(true)` 下 CloudCLI 的界面偏好不持久 | 无 | 已知代价，未逐项清点哪些偏好会丢 |

**这五条必须写进 CHANGELOG，标明是未实测而非已验证。**

- [ ] **Step 4: 写文档**

`CHANGELOG.md` 顶部追加，中文，写清根因与取舍。必须写到：

1. 为什么窗口在 Rust 侧建而不给前端权限（capabilities 的 `windows: ["main"]` 隔离是我们要的，加权限会打开它）
2. 为什么注入脚本必须有 origin 守卫（`WKUserScript` + `AtDocumentStart` 每次顶层导航都跑，外链会被注入 token）
3. 为什么 `localhost` 与 `127.0.0.1` 不能混（localStorage 按 origin 隔离，而 marker 是 `localhost`、代码默认值是 `127.0.0.1`）
4. 为什么加 JWT `exp` 判定，以及它对既有接管路径的影响（少一次 401 往返，行为等价）
5. `incognito(true)` 的理由（token 不落盘）与代价（CloudCLI 的界面偏好不持久）
6. 打开方式开关的存在理由（§7.1 的退路）与默认值为什么是 webview
7. `on_window_event` 对所有窗口生效，所以主窗口的 hide-on-close 必须按 label 守卫
8. Task 7 Step 3 的五条未实测项
9. 沿用前两批的分批偏差声明（Spec A §3.10 要求一次交齐，用户已明确要求分批）

`AGENTS.md` 要补的（与现有七条约束并列，写成不可回退）：

- `cloudcli/` 模块表补 `jwt.rs` 与 `webview.rs` 两行
- **「注入脚本必须有 origin 守卫」**——每次顶层导航都跑，没守卫就是把 7 天有效的 JWT 送给用户点开的任意站点
- **「打开的 URL 与注入的 origin 必须由同一次解析得出」**——`localhost` 与 `127.0.0.1` 的 localStorage 不互通，而本机两个来源恰好一个用前者一个用后者
- **「CloudCLI 窗口在 Rust 侧建，不加 webview capability」**——`windows: ["main"]` 使远程页面调不到灵妙命令，这是隔离而非遗漏
- **「`on_window_event` 对所有窗口生效」**——主窗口的 hide-on-close 分支必须按 `label() == "main"` 守卫，否则 CloudCLI 窗口点红灯变成隐藏、token 留在后台
- 组件树那节补 `cloudcli-entry/` 目录与右栏入口

- [ ] **Step 5: Commit**

```bash
git add CHANGELOG.md AGENTS.md
git commit -m "docs: record CloudCLI settings panel batch 3"
```

- [ ] **Step 6: 派新 reviewer 审整个分支**

派一个**全新上下文**的 reviewer（不带本会话的结论），审本分支全部改动。重点给它：Spec A §5.2 / §5.3 / §7.1 / §5.8、本计划的 Review Focus 七条、`AGENTS.md` 的「写 Tauri 命令前」checklist 与终端性能红线章节。另外点名三处：

- `cached_or_fresh_token` 的改动对既有接管路径的影响（本批次唯一触碰共享代码的地方）
- `injection_script` 的转义与守卫（唯一能造成真实安全损害的路径）
- `on_window_event` 的 label 守卫（漏了会让 CloudCLI 窗口关不掉）

报出的问题**逐条核实**——不照单全收也不照单驳回。核实方式是跑命令或读代码，不是再问一个 agent。批次 2 的 reviewer 报了 1 Critical + 3 Important，核实后全部成立。

---

## 自审记录

**Spec A 覆盖（本批次声明范围内）**：§5.2 右栏入口 → Task 4；§5.3 webview 与 token 注入 → Task 1 + Task 2；§7.1 实测 → Task 6；§7.1 的「两条路径都要实现且可切换」→ Task 3 + Task 5（开关）+ Task 4（分流）；§5.8 可写说明 → Task 5；§3.3 的技术约束（localStorage 唯一路径）→ Task 2 的 key 名测试。

**明确推迟到批次 4**（不是遗漏）：§5.4 远程服务器列表、§3.9 Windows 全链路实测（含 WebView2 的 localStorage 注入时机）。

**与 Spec A 的四处偏差：**

1. **§5.2 的「一个按钮配下拉」本批次只实现「直接点击」。** Spec A 原文已给出路（「只有一台（本机）时可直接点击，不弹下拉」）。结构按可扩展搭（`launchState` 吃 service + auth 两个参数而非读全局、打开命令不含「本机」字样），但不为空列表造下拉 UI。
2. **新增一个 UI 偏好开关，Spec A 未列。** §7.1 要求「退路必须保留为可切换选项」，而 Spec A §5.7 的前端文件清单里没有承载这个开关的地方。放进第五张卡片，代价是面板又长一截（已有四张）。
3. **§6 留给实现者的「是否记住窗口位置」选择不记。** 理由在 Global Constraints。
4. **§3.10「首次合入即交齐全部证据」继续偏差。** 沿用前两批的声明：用户在 2026-10-25 明确要求分批，用户指示优先于设计文档的流程约束。**但 §7.1 的 sample 对照不在偏差范围内**——kickoff 明文把它列为本批次的交付门槛，Task 6 是硬 task。

**本批次最大的未知**：Task 6 Step 1 里「灵妙主窗口与 CloudCLI 窗口是两个 WebContent 进程」这条是推理（基于 WebKit 按 origin 分进程），没有实测。如果实际是同一个进程，两套 xterm 就在抢同一个主线程，而红线章节的既有结论（IME 占用 99.7% → <5%）是在单套 xterm 下测出来的，可能不再成立。Task 6 Step 2 的第一条命令就是验证这个，验证结果会决定后续判据——这是为什么它排在 sample 之前而不是之后。

**不在本批次范围内但发现的三件事**（记录备查，不顺手做）：

- `fetch_token`（`mod.rs:232`）的错误串是中文句子而非 i18n key，且 `{e}` 可能带 URL。本批次让这条路径进了主流程，所以 Task 1 Step 4 顺带改了——这是本计划唯一一处「顺手修」，因为不改就会在新功能的主路径上冒出未翻译文案。
- `on_window_event`（`lib.rs:336-354`）对所有窗口生效且没有 label 守卫。本批次之前只有一个窗口，所以这是潜在缺陷而非现存 bug；本批次新增窗口后它变成现存 bug，所以必须在 Task 2 一并处理。
- `IconButton`（`src/components/IconButton.tsx`）整个组件用 `style={{}}` 行内样式 + `useState` 管 hover。AGENTS.md 明文禁止行内样式，且 hover 用 state 是每个按钮一次重渲染。本批次复用它（不复用会多出一个视觉不一致的按钮），**不重写**——那是独立的技术债 PR，会牵动右栏/工具条的全部按钮。



# CloudCLI 设置面板 · 批次 4（远程服务器列表 + Windows 全链路）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让用户在灵妙里登记自己准备的远程 CloudCLI 服务器，看到它活着没有、版本是多少，并像本机一样点一下就打开并已登录；同时把 Windows 侧四条未验证项实测到位，补齐批次 3 欠下的 §7.1 终端性能证据。

**Architecture:** 远程条目与本机共用同一条 webview 通路——`resolve_launch` 仍是同源对的唯一产地，注入脚本的 origin 换成那台远程机自己的 origin，窗口 label 按条目 id 区分。Rust 侧新增 `cloudcli/remotes.rs`（条目的增删改查 + `GET /health` 探测，纯判定与 I/O 分明），并把 `TOKEN_CACHE` 从单值改为按 target 分区——多台机器的 token 混用一个缓存是本批次最可能咬人的既有设计。前端新增 `RemoteCard`（列表 + 表单 + 禁用说明）与右栏入口的 Popover 下拉（多于一台时才弹）。

**Tech Stack:** React 19 + TypeScript + `@radix-ui/react-popover`（已在依赖里）+ lucide-react · Tauri 2.10.3 + Rust（`WebviewWindowBuilder`、reqwest）· Vitest · `cargo +stable test`

**Spec:** `docs/superpowers/specs/2026-10-24-cloudcli-settings-design.md`（Spec A）§5.4 远程服务器列表、§3.4 远程机存密码也要免登录、§3.7 访问范围、§5.5 凭据存储、§3.9 Windows 首发、§7.2 Windows 未验证项四条

**批次定位：** Spec A 共四批，本计划是最后一批。

- 批次 1（`f85432f`）— 面板骨架 + 服务状态卡片 + 账号与凭据卡片
- 批次 2（`e61a657`）— Node 环境卡片 + 安装/更新卡片 + §3.5 三层降级
- 批次 3（`bd9f417` 前的 HEAD）— §5.2 右栏入口 + §5.3 webview 与 token 注入；**§7.1 的实测证据未交**，本批次 Task 8 补
- **批次 4（本计划）**— §5.4 远程列表 + §3.9/§7.2 Windows 全链路 + 批次 3 的 §7.1 遗留

**用户已确认的两个前提（2026-10-28）：** ① 有能跑 `pnpm tauri dev` 的 Windows 真机，所以 §7.2 四条都实测，不出「待实测」记录表；② §7.1 的终端实测与新功能**并行**，最后收口（Task 8 可与 Task 1-7 交错进行，但必须在 Task 9 验收前填完）。

---

## Global Constraints

### 本批次最重的四条设计决定

**1. `TOKEN_CACHE` 必须按 target 分区。这是本批次唯一会静默串台的既有设计。**

`mod.rs:47` 现在是 `static TOKEN_CACHE: Mutex<Option<String>>`，单值。它的注释写明「单用户单实例场景下不值得加分区」——那句话在只有本机一台时成立，远程机进来就不成立了。

失败路径具体：用户点本机入口（缓存里存下本机 token），再点远程机入口，`launch_token` 读到缓存、`token_usable` 判定通过（本机 token 也是 7 天有效的合法 JWT），于是**把本机的 token 注入到远程机的页面**。远程机的 JWT secret 不是本机那个（`auth.db` 里各自生成），所以页面拿着这个 token 发第一个请求会吃 401 →退回登录页。**表现不是报错**，是「远程条目显示在线、点开停在登录页」，而用户刚在卡片里看到「凭据已校验」。

分区键用什么：**`base_url` 不够**。同一台机器换了账号（用户改了密码）时 `base_url` 不变而 token 该作废。所以键是 `(base_url, username)` 对。本机条目的键也走同一套，不开后门。

**2. 远程条目的 origin 必须是那台远程机的 origin，且仍只能由 `resolve_launch` 产出。**

批次 3 立的规矩（AGENTS.md 约束⑧⑨）对远程条目全部成立，而且压力更大：远程地址由用户手填，比 marker 文件更容易是垃圾。`resolve_launch` 已经挡了非 http(s) 与 opaque origin，远程条目**走同一个函数**，不许另拼一遍。

本批次额外一条：**远程地址允许 https**，而 https 的默认端口 443 不出现在 origin 串里（`Url::origin().ascii_serialization()` 对 `https://x.com:443` 返回 `https://x.com`）。守卫比的是序列化后的 origin，页面上 `window.location.origin` 也是序列化形式，两者一致——但**不能自己拼 `scheme://host:port`**，那样 443 会被拼进去、守卫永不匹配。这正是「必须走 `resolve_launch` 回取」的理由在远程场景下的新实例。

**3. 窗口 label 按条目区分，而 `capabilities/default.json` 的 `windows: ["main"]` 隔离必须对每个新 label 都成立。**

本机是固定的 `cloudcli-local`。多台远程机意味着多个窗口，label 形如 `cloudcli-remote-<id>`。

已核实两件事：
- `capabilities/default.json` 的 `windows` 字段是 `["main"]` 的**白名单**语义，不是黑名单——新 label 自动落在白名单外，隔离对任何新 label 都成立，**不需要为新 label 改任何配置**。这与批次 3 同理，但要在测试里钉一遍（新增 label 生成函数后，`assert_ne!(label, "main")` 要对任意 id 成立）。
- `lib.rs:342` 的 `is_main = window.label() == "main"` 守卫对任意非 main label 都正确（非 main 一律走默认关闭）。**复核结论：不用改。** 但 label 生成必须保证**永不产出 `"main"`**——条目 id 由我们生成（不是用户填的名字），且带固定前缀，所以这一条由构造保证，并有测试。

label 还有一条硬约束：**同一条目重复打开必须聚焦而非重建**（`build()` 对重复 label 返回 `Err`），这要求 label 是条目 id 的**确定函数**，不能用随机值或名字（名字可改、可重复）。

**4. 远程条目的密码与本机存同一个文件，schema 从「单对象」改成「本机 + 远程数组」。**

`~/.lingmiao/cloudcli.json` 现在是 `{baseUrl, username, password}` 单对象（0600）。本批次改成：

```json
{
  "baseUrl": "", "username": "...", "password": "...",
  "remotes": [{ "id": "...", "name": "...", "baseUrl": "https://...", "username": "...", "password": "..." }]
}
```

**存同一个文件而不另开一个**，理由三条：① 它已经是 0600 且只有 cloudcli 模块读写，另开一个文件就是第二处要记得设权限的地方，而漏设一次就是明文密码 0644；② 「本机凭据」与「远程凭据」是同一类敏感度的同一类东西，分开存不会让任何一边更安全；③ `cloudcli_reset` 现在会删整个文件（清空重置），如果远程条目在另一个文件里，用户点「清空重置」后远程列表还在，而那个动作的文案承诺的是「清本地凭据」——两个文件会让这个承诺含糊。

**代价要说清**：清空重置会连带删掉远程列表。所以 `cloudcli_reset` 的实现要改成**只清本机那三个字段、保留 `remotes`**，并在确认文案里说明「远程条目不受影响」。重置的目标是本机的 CloudCLI 账号与会话索引，远程机的账号不在它的管辖范围内（我们根本动不了远程环境，§4 硬约束）。

**迁移**：旧文件没有 `remotes` 字段，`#[serde(default)]` 读成空数组，不需要写迁移代码。但**反向不兼容**（新文件被旧版灵妙读到时 `remotes` 被忽略、且下次写盘时丢失）——这是降级场景，不处理，在 CHANGELOG 注明。

### 远程条目能做什么、不能做什么（§5.4，禁用而非隐藏）

能做的只有两件：`GET /health` 的连通性与版本探测（免认证，返回 `{status, timestamp, installMode, version}`）、一键打开 + 自动登录。

**不能做的一律禁用并说明原因，不是隐藏**——这是前三批立过的规矩（`ServiceCard` 的外部服务停止按钮、`InstallCard` 的 `needsNode`），隐藏会让用户以为功能缺失。具体：安装 / 更新 / 服务启停 / 清空重置。原因是同一句：灵妙只能在本机执行命令，远程环境由用户自备（§4 硬约束）。

**实现上不要给远程条目渲染那四个按钮再置灰**——卡片二三是本机卡片，远程条目在自己的卡片里。禁用说明落在**远程卡片的一行说明文字**上，而不是四个灰按钮。四个点不动的按钮比一句话更让人困惑，且会把远程卡片撑到和本机面板一样长。

### 既有规范（AGENTS.md + 前三批踩过的）

- **新命令必须以 `cloudcli::remotes::*` 完整路径注册**到 `lib.rs::invoke_handler!`——`#[tauri::command]` 连带生成的 `__cmd__*` 宏 `pub use` 带不走，批次 1 在这里卡过。
- **`WebviewWindowBuilder` 必须在 `async` 命令里用**（Windows 上同步命令里建窗口会死锁，wry#583）。本批次**真机会验到这条**。
- **错误串返回纯 i18n key，不拼状态码**；**绝不带 token 或脚本片段**（`build()` 的 `Err` 要重新包装）。
- **探测各自降级**：远程机不可达是常态（人家关机了），返回降级状态而非 `Err`。
- 进程启动 / 文件 I/O / 网络一律 `spawn_blocking` + `timeout`；子进程 `kill_on_drop(true)`。
- `parking_lot::Mutex` 不裸 `.unwrap()`；**禁止 `style={{}}` 行内样式**（`style={s.xxx}` 引用 `src/styles/` 模块对象是仓库既有做法，允许）；**单组件文件 ≤400 行**；**i18n 双语对称**（`src/test/i18n-keys.test.ts` 断言 key 集合相同）。
- **UI 原语用 Radix**：下拉用 `@radix-ui/react-popover`（已在依赖里，`SessionActionsMenu.tsx` 是现成先例），不用原生 `<select>`。
- **不改 `tauri.conf.json` 的 CSP**（Spec A §5.3 明文）。
- **只新增，不碰**会话切换链路（`handed_off`、`hand_off_task`、`release_plan`）与终端性能红线那三个文件（`TerminalView.tsx` / `terminalShared.ts` / `useTerminalManager.ts`）。Task 8 的实测若发现必须改，停下来先说明。
- **回归**：`pnpm build` / `pnpm test` / `pnpm lint` / `cd src-tauri && cargo +stable test`（**必须加 `+stable`**，默认 nightly 会因 pathfinder_simd 报错）。`cargo test` 编译失败时会复用旧测试二进制、看起来全绿——用 `cargo +stable test <name> -- --list` 确认新测试真的在跑。
- **基线（2026-10-28 在隔离 worktree 内实测）**：前端 `pnpm test` **571 passed / 67 文件，全绿**；Rust `cargo +stable test` **355 passed / 7 ignored，全绿**；`pnpm build` 通过。本批次结束时前端数应为 571+N。

  > **必须在 worktree 内跑测试，不要在主工作区跑。** `vitest` 从仓库根扫描 `*.test.*`，主工作区会把 `.worktrees/` 下**所有** worktree 的测试文件一起收进来（实测 230 个文件 / 1203 条测试），其中别的分支的旧版本代码会红——那个红与本批次无关，但在主工作区分辨不出来。kickoff 里写的「前端 538」与早先记录的「515 + `file-viewer-language.test.ts` flaky」都是这个扫描污染的产物，不是真基线。

- **`pnpm lint` 在 HEAD 上本来就不干净**：exit 1，8 error + 17 warning，全部在 `.claude/skills/run-release/release.mjs`（`no-undef`：node 全局量没配 env）与 `scripts/encrypt-config.ts`。已核实主工作区同样如此，**不是本批次引入**。所以 lint 的判据是**不新增 error/warning**，不是「全绿」。核对方式：`npx eslint . --format json` 后按文件比对计数。

## Review Focus

本批次最可能咬到用户的七类输入，每条的测试挂在拥有那段代码的 task：

1. **先点本机、再点远程机（或反过来）**（Task 1）—— `TOKEN_CACHE` 不分区就是把本机 token 注入远程页面。两边的 JWT secret 不同，表现是「远程显示在线、点开停在登录页」，而卡片上写着凭据已校验。这是本批次最可能发生、也最难归因的一条：单独测任一条都正常，只有按顺序点两下才出错。
2. **远程地址填 `https://box.example.com`（不带端口）**（Task 2）—— 443 不在序列化后的 origin 里。自己拼 `scheme://host:port` 会得到 `https://box.example.com:443`，守卫永不匹配，脚本一次也不执行，自动登录静默失效。
3. **远程地址填得畸形**（Task 2）—— 手填比 marker 文件更容易出垃圾：`box.example.com`（无 scheme）、`ssh://box`、`http://`、中文冒号、尾随空格。必须在保存时就拒绝并说明，而不是存下来等点击时才失败。
4. **同一台远程机点两次入口**（Task 3 + Task 5）—— label 重复时 `build()` 返回 `Err`。label 必须是条目 id 的确定函数（不能用名字，名字可改可重复），且第二次点必须聚焦已有窗口。
5. **远程机关机了**（Task 2 + Task 5）—— `GET /health` 超时。必须显示「离线」并把入口禁用加原因，不能转圈不停、也不能把整张卡片变成错误态（其他条目照样该显示）。超时要短（远程机不在局域网，10s 的默认超时会让整张卡片卡 10s×N）。
6. **删掉一个条目时它的窗口还开着**（Task 3）—— 窗口里是一个持有 token 的 webview，而它对应的凭据刚被删掉。删条目必须连带关窗口，否则用户以为撤销了访问而那个页面还活着。
7. **远程条目的密码落在非 0600 的文件里**（Task 1）—— schema 改动会重写 `save_config_to_disk` 的调用点，而权限设置是写盘路径里**一行 `#[cfg(unix)]` 的事**。改 schema 时漏掉它不会有任何报错、不会有任何测试变红（除非专门测权限位），而后果是明文密码 0644。

---

## File Structure

| 文件 | 责任 |
| --- | --- |
| `src-tauri/src/cloudcli/mod.rs` | `CloudCliConfig` 加 `remotes`；`TOKEN_CACHE` 改按 `(base_url, username)` 分区；`launch_token` 接受 target；`cloudcli_reset` 保留 `remotes` |
| `src-tauri/src/cloudcli/remotes.rs` | **新建。** 远程条目的 CRUD 与 `GET /health` 探测。地址校验、id 生成、label 生成、探测结果归并全是纯函数，命令只做编排 |
| `src-tauri/src/cloudcli/webview.rs` | `cloudcli_open_window` 接受 `target`（本机 / 远程条目 id）；`window_label(target)` 取代常量；地址与凭据按 target 解析 |
| `src-tauri/src/lib.rs` | 注册 `cloudcli::remotes::*` 三个命令 |
| `src/components/app-settings/cloudcli/RemoteCard.tsx` | **新建。** 卡片六：远程条目列表 + 增删改 + 探测结果 + 「这些动作对远程不可用」说明 |
| `src/components/app-settings/cloudcli/RemoteForm.tsx` | **新建。** 单条目的表单（名字 / 地址 / 用户名 / 密码）。与 `CredentialForm` 不合并——理由见 Task 4 |
| `src/components/app-settings/cloudcli/remoteState.ts` | **新建。** 纯判定：`remoteFormErrorKey` / `remoteStatusLabelKey` / `canOpenRemote` |
| `src/components/app-settings/cloudcli/CloudCliPanel.tsx` | 编排：卡片六插在 `OpenModeCard` 之后 |
| `src/components/app-settings/cloudcli/types.ts` | `CloudCliRemote` / `RemoteHealth` 类型 |
| `src/components/cloudcli-entry/CloudCliLaunchButton.tsx` | 一台时直接点击，多台时弹 Popover 下拉（§5.2） |
| `src/components/cloudcli-entry/launchState.ts` | `cloudCliLaunchState` 扩展到「本机 + 远程条目」的列表判定 |
| `src/styles/panels.ts` | 远程列表行与 Popover 菜单样式，沿用 `cloudcli*` 前缀 |
| `src/i18n.tsx` | en/zh 文案 |

测试文件：

| 文件 | 覆盖 |
| --- | --- |
| `src-tauri/src/cloudcli/mod.rs` 的 `#[cfg(test)] mod tests` | Task 1（token 分区、schema 迁移、reset 保留 remotes、0600） |
| `src-tauri/src/cloudcli/remotes.rs` 的 `#[cfg(test)] mod tests` | Task 2（地址校验、health 解析、id/label 生成） |
| `src-tauri/src/cloudcli/webview.rs` 的 `#[cfg(test)] mod tests` | Task 3（按 target 的 label 与同源对） |
| `src/test/cloudcli-remote-state.test.ts` | Task 4 的纯判定 |
| `src/test/cloudcli-remote-card.test.tsx` | Task 4 的呈现与禁用说明 |
| `src/test/cloudcli-launch-button.test.tsx`（扩充） | Task 5 的一台/多台分流 |
| `docs/superpowers/evidence/2026-10-27-cloudcli-webview-terminal-sample.md` | Task 8（批次 3 遗留，填值） |
| `docs/superpowers/evidence/2026-10-28-cloudcli-windows-chain.md` | Task 7（Windows 真机记录） |

---

## Task 1: 凭据 schema 扩展 + token 缓存分区

**Files:**
- Modify: `src-tauri/src/cloudcli/mod.rs`
- Test: `src-tauri/src/cloudcli/mod.rs` 的 `#[cfg(test)] mod tests`

**为什么这是第一个 task：** 远程条目的存储与 token 分区是后面所有 task 的地基，而 token 分区还是一处**对既有行为的修改**（本机路径也走它）。先把它单独做完、单独过测，后面的 task 出问题就不用怀疑这一层。

**Interfaces:**
- Consumes: `CloudCliConfig`（已有，`mod.rs:53`）、`save_config_to_disk`（已有，`mod.rs:87`）、`jwt::token_usable`（已有）
- Produces:
  - `struct CloudCliRemote { id: String, name: String, base_url: String, username: String, password: String }` —— serde rename 用 camelCase（`baseUrl`），与既有字段一致
  - `CloudCliConfig` 新字段 `#[serde(default)] remotes: Vec<CloudCliRemote>`
  - `struct TokenKey { base_url: String, username: String }`（`Hash + Eq`）
  - `static TOKEN_CACHE: Mutex<HashMap<TokenKey, String>>` 取代 `Mutex<Option<String>>`
  - `fn token_key(base_url: &str, username: &str) -> TokenKey` —— 归一化：`base_url` 去尾斜杠、`username` 不动（CloudCLI 的用户名大小写敏感，归一化会把两个不同账号合成一个）
  - `pub(super) async fn launch_token_for(base_url: &str, username: &str, password: &str) -> Result<String, String>` —— 取代 `launch_token()`
  - `pub(super) fn load_config_pub() -> Option<CloudCliConfig>`（给 `remotes.rs` 用；或把 `load_config` 的可见性提到 `pub(super)`，二者等价，选后者更省）

- [ ] **Step 1: 写失败测试**

```rust
    #[test]
    fn the_token_cache_never_serves_one_targets_token_to_another() {
        // Review Focus 1：本机与远程机的 JWT secret 是各自 auth.db 里生成的，
        // 两边的 token 都是合法的 7 天 JWT，所以 token_usable 对两者都返回 true。
        // 不分区就是「点了本机再点远程」把本机 token 注入远程页面 → 吃 401 →
        // 停在登录页，而卡片上写着「凭据已校验」。
        assert_ne!(
            token_key("http://127.0.0.1:3001", "me"),
            token_key("https://box.example.com", "me"),
        );
        // 同一台机器换了账号，旧 token 必须作废——base_url 不变而 token 该换，
        // 所以键里必须有 username。
        assert_ne!(
            token_key("http://127.0.0.1:3001", "me"),
            token_key("http://127.0.0.1:3001", "someone-else"),
        );
    }

    #[test]
    fn a_trailing_slash_is_not_a_different_target() {
        // marker 的 url 可能带尾斜杠、用户手填的更可能带。同一台机器被当成两个 target
        // 的后果不是出错，是每次点击都多一次登录往返——静默的浪费，没人会发现。
        assert_eq!(
            token_key("http://127.0.0.1:3001/", "me"),
            token_key("http://127.0.0.1:3001", "me"),
        );
    }

    #[test]
    fn usernames_differing_only_in_case_are_different_targets() {
        // CloudCLI 的用户名大小写敏感（上游按原串查库）。归一化成小写会把两个
        // 不同账号合成一个缓存项 → 互相串台。
        assert_ne!(token_key("http://x:1", "Me"), token_key("http://x:1", "me"));
    }

    #[test]
    fn an_old_config_without_remotes_reads_as_an_empty_list() {
        // 存量用户的 cloudcli.json 没有 remotes 字段。读不出来就 Err 的话，
        // 升级后整个面板会把「已配好的本机凭据」显示成未配置。
        let old = r#"{"baseUrl":"","username":"me","password":"pw"}"#;
        let cfg: CloudCliConfig = serde_json::from_str(old).expect("旧 schema 必须能读");
        assert!(cfg.remotes.is_empty());
        assert_eq!(cfg.username, "me");
    }

    #[test]
    fn saving_keeps_the_file_owner_only() {
        // Review Focus 7：schema 改动会重写写盘路径，而 0600 是那里一行 cfg(unix) 的事。
        // 漏掉它不会报错、不会有别的测试变红，后果是明文密码 0644。
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("cloudcli.json");
            let cfg = CloudCliConfig {
                base_url: String::new(),
                username: "me".into(),
                password: "pw".into(),
                remotes: vec![CloudCliRemote {
                    id: "r1".into(),
                    name: "box".into(),
                    base_url: "https://box.example.com".into(),
                    username: "me".into(),
                    password: "remote-pw".into(),
                }],
            };
            write_config_at(&path, &cfg).unwrap();
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600, "含明文密码的文件必须 0600");
        }
    }

    #[test]
    fn a_reset_clears_the_local_account_but_keeps_the_remote_list() {
        // 重置的目标是本机的 CloudCLI 账号与会话索引。远程机的账号不在它的管辖
        // 范围内（我们根本动不了远程环境，§4 硬约束），连带删掉等于用一个本机动作
        // 擦掉用户手填的几台服务器凭据，而文案承诺的只是「清本地凭据」。
        let cfg = CloudCliConfig {
            base_url: "http://127.0.0.1:3001".into(),
            username: "me".into(),
            password: "pw".into(),
            remotes: vec![CloudCliRemote {
                id: "r1".into(),
                name: "box".into(),
                base_url: "https://box.example.com".into(),
                username: "u".into(),
                password: "p".into(),
            }],
        };
        let after = config_after_local_reset(&cfg);
        assert!(after.username.is_empty());
        assert!(after.password.is_empty());
        assert_eq!(after.remotes.len(), 1, "远程条目必须保留");
    }
```

**`write_config_at(path, cfg)` 是从 `save_config_to_disk` 抽出的纯 I/O 函数**（接受路径参数而非内部算 `config_path()`），否则权限那条测试会去写用户真实的 `~/.lingmiao/cloudcli.json`。`save_config_to_disk` 保留为 `write_config_at(config_path()?, cfg)` 的薄包装。

`config_after_local_reset(&cfg) -> CloudCliConfig` 同理：把「清哪些字段」从命令里抽成纯函数才能测。

> `tempfile` 已在 `src-tauri/Cargo.toml` 的 dev-dependencies 里（批次 1 的 `reset_auth_db` 测试在用）。若不在，加它而不是写进用户目录。

- [ ] **Step 2: 跑测试确认失败**

Run: `cd src-tauri && cargo +stable test cloudcli::tests -- --nocapture`
Expected: 编译失败（`token_key` / `CloudCliRemote` / `write_config_at` / `config_after_local_reset` 未定义、`CloudCliConfig` 缺 `remotes` 字段）

- [ ] **Step 3: 实现**

在 `mod.rs`：

1. `CloudCliRemote` 结构体 + `CloudCliConfig.remotes`（`#[serde(default)]`）
2. `TokenKey` + `token_key()` + `TOKEN_CACHE` 改 `Mutex<HashMap<TokenKey, String>>`（`parking_lot::Mutex` 的 `const_new` 对 `HashMap` 不可用——用 `once_cell`/`std::sync::LazyLock` 包一层，或 `Mutex<Option<HashMap<..>>>`；选 `LazyLock`，Rust 1.80+ 稳定且仓库已有 `OnceLock` 先例）
3. `fetch_token` / `cached_or_fresh_token` 改成按 key 读写缓存。**`fetch_token` 写缓存的 key 必须与读的 key 由同一个 `token_key()` 算出**，不是两处各拼
4. `launch_token_for(base_url, username, password)` 取代 `launch_token()`；`cloudcli_save_config` / `persist_credentials` 的「作废旧 token」从 `*TOKEN_CACHE.lock() = None` 改成**只移除那个 key**（清空整表会把别的 target 的有效 token 一起扔掉，代价是多余往返；不致命但没必要）
5. `write_config_at` 抽出 + `config_after_local_reset` 抽出，`cloudcli_reset` 改用后者（原来是 `remove_file`，现在改成重写一份只保留 `remotes` 的配置；**`remotes` 为空时才删文件**——留一个全空的 json 会让 `load_config` 返回 `None` 但文件还在，而面板的「已配置」判据是 `load_config().is_some()`，行为等价但多一个让人困惑的残留文件）

- [ ] **Step 4: 跑测试确认通过**

Run: `cd src-tauri && cargo +stable test cloudcli -- --nocapture`
Expected: 全绿。另跑 `cargo +stable test cloudcli::tests -- --list` 确认六条新测试在二进制里。

- [ ] **Step 5: 确认既有调用方都跟上了**

Run: `cd src-tauri && cargo +stable build 2>&1 | grep -E "^(error|warning)" | head -20`
Expected: 零错误零警告。`launch_token` 改名后 `webview.rs` 会编译失败——那是预期的，Task 3 修它；本 step 只接受「错误仅出现在 `webview.rs`」。若要让本 task 独立可提交，给 `launch_token()` 留一个调用 `launch_token_for` 的兼容包装，Task 3 再删。

- [ ] **Step 6: Commit**

```bash
git add src-tauri/src/cloudcli/mod.rs
git commit -m "refactor(cloudcli): partition the token cache per target and store remote entries"
```

> 已核实：`tempfile 3.27` 在 `src-tauri/Cargo.toml` 的 dev-dependencies 里（`:68`）；`std::sync::LazyLock` 稳定于 Rust 1.80，本机 stable 是 1.91.1，可用。

---

## Task 2: 远程条目的 CRUD 与 health 探测

**Files:**
- Create: `src-tauri/src/cloudcli/remotes.rs`
- Modify: `src-tauri/src/cloudcli/mod.rs`（`pub mod remotes;`）、`src-tauri/src/lib.rs`（注册）
- Test: `src-tauri/src/cloudcli/remotes.rs` 的 `#[cfg(test)] mod tests`

**纯函数与命令分明**（照 `webview.rs` / `install.rs` 的既有形状）：地址校验、id 生成、health 响应解析全是纯函数，命令只做「读配置 → 调纯函数 → 写配置 / 发请求」。

**Interfaces:**
- Consumes: `super::{CloudCliConfig, CloudCliRemote, load_config, write_config_at, config_path}`（Task 1）、`super::anon_request`（已有，`mod.rs:459`）、`super::REQUEST_TIMEOUT`（已有）
- Produces（纯函数）:
  - `fn normalize_remote_address(raw: &str) -> Result<String, String>` —— 校验并归一化用户填的地址，返回 `Url::to_string()` 后的规范形式；非法返回 i18n key
  - `fn new_remote_id(now_ms: i64, rand: u64) -> String` —— 条目 id。**不用用户填的名字**（可改、可重复，而 label 必须是 id 的确定函数）
  - `fn parse_health(body: &str) -> Option<RemoteHealth>` —— 解析 `{status, timestamp, installMode, version}`
  - `fn upsert_remote(list: &mut Vec<CloudCliRemote>, entry: CloudCliRemote)` —— 按 id 替换或追加
- Produces（类型）:
  - `struct RemoteHealth { reachable: bool, version: Option<String>, install_mode: Option<String> }`（serde rename `installMode`）
  - `struct RemoteEntryView { id, name, base_url, username }` —— **不含密码**。给前端的形状，密码永不出 Rust
- Produces（Tauri 命令）:
  - `cloudcli_list_remotes() -> Result<Vec<RemoteEntryView>, String>`
  - `cloudcli_save_remote(id: Option<String>, name: String, base_url: String, username: String, password: String) -> Result<String, String>` —— 返回条目 id（新建时是生成的那个）
  - `cloudcli_delete_remote(id: String) -> Result<(), String>`
  - `cloudcli_remote_health(id: String) -> Result<RemoteHealth, String>`

**`cloudcli_save_remote` 不做 login 校验，与本机的 `cloudcli_verify_and_save_credentials` 不同。** 理由：约束②（凭据必须 login 校验成功才写盘）的目的是防「存了错密码而用户没线索」，而它的前提是**服务就在本机、现在就能校验**。远程机是「我先在家里把地址和密码填好，到了公司再连」的用法——要求校验成功才允许保存，等于远程机没开机时根本填不进去。取舍：保存时**不校验但探一次 health 并把结果显示出来**（在线/离线/版本），用户能看到我们有没有连上；凭据对不对要等真正打开时才知道。这是对约束②的**有意偏离**，必须写进 CHANGELOG 与 AGENTS.md。

- [ ] **Step 1: 写失败测试**

```rust
    #[test]
    fn an_address_without_a_port_keeps_the_origin_portless() {
        // Review Focus 2：443 不出现在序列化后的 origin 里。归一化必须走 Url 回取，
        // 不能自己拼 scheme://host:port —— 拼出来的 "https://box.example.com:443"
        // 与页面里 window.location.origin 的 "https://box.example.com" 不等，
        // 守卫永不匹配，脚本一次也不执行，自动登录静默失效。
        let a = normalize_remote_address("https://box.example.com").unwrap();
        let origin = tauri::Url::parse(&a).unwrap().origin().ascii_serialization();
        assert_eq!(origin, "https://box.example.com");
        assert!(!origin.contains("443"));
    }

    #[test]
    fn a_nonstandard_port_stays_in_the_origin() {
        let a = normalize_remote_address("http://192.168.5.21:3001").unwrap();
        let origin = tauri::Url::parse(&a).unwrap().origin().ascii_serialization();
        assert_eq!(origin, "http://192.168.5.21:3001");
    }

    #[test]
    fn malformed_addresses_are_rejected_at_save_time() {
        // Review Focus 3：手填比 marker 文件更容易出垃圾。在保存时就拒绝并说明，
        // 而不是存下来等用户点击时才失败——那时的失败看起来像「远程机有问题」。
        for bad in [
            "",
            "   ",
            "box.example.com",          // 无 scheme：Url::parse 直接失败
            "ssh://box.example.com",    // 非 http(s)：打不开，还会把 token 注入奇怪上下文
            "file:///etc/passwd",
            "javascript:alert(1)",
            "http://",                  // 空 host
            "http://box.example.com：3001", // 全角冒号（中文输入法下极易发生）
        ] {
            assert!(normalize_remote_address(bad).is_err(), "{bad:?} 不该被接受");
        }
    }

    #[test]
    fn surrounding_whitespace_is_trimmed_rather_than_rejected() {
        // 从别处复制地址几乎总会带空格。拒绝它是正确但刻薄的——trim 一下就能用。
        assert_eq!(
            normalize_remote_address("  https://box.example.com  ").unwrap(),
            normalize_remote_address("https://box.example.com").unwrap(),
        );
    }

    #[test]
    fn two_entries_created_in_the_same_millisecond_get_different_ids() {
        // id 决定窗口 label（Task 3）。撞 id 的后果是两台机器共用一个窗口 label：
        // 开了第一台之后点第二台只会把第一台的窗口拉到前面，而用户以为打开了第二台。
        assert_ne!(new_remote_id(1_700_000_000_000, 1), new_remote_id(1_700_000_000_000, 2));
    }

    #[test]
    fn an_id_is_safe_to_use_in_a_window_label() {
        // label 必须永不是 "main"（lib.rs 的 hide-on-close 守卫按它判），
        // 且只含 label 能接受的字符——id 由我们生成所以这是构造保证，但它直接
        // 决定窗口能不能建起来，值得钉住。
        let id = new_remote_id(1_700_000_000_000, 42);
        assert!(!id.is_empty());
        assert_ne!(id, "main");
        assert!(id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'));
    }

    #[test]
    fn health_is_parsed_from_the_documented_shape() {
        // 实测形状（Spec A §5.4）：{status, timestamp, installMode, version}，免认证。
        let h = parse_health(
            r#"{"status":"ok","timestamp":"2026-10-28T00:00:00Z","installMode":"npm","version":"1.37.5"}"#,
        )
        .expect("标准形状必须能解析");
        assert_eq!(h.version.as_deref(), Some("1.37.5"));
        assert_eq!(h.install_mode.as_deref(), Some("npm"));
    }

    #[test]
    fn a_health_body_missing_the_version_still_counts_as_reachable() {
        // 远程机可能是旧版、可能被反代改过响应。能连上就是能连上——
        // 把「连上了但没版本号」显示成离线会让用户去排查一个不存在的网络问题。
        let h = parse_health(r#"{"status":"ok"}"#).expect("缺字段不该整体失败");
        assert!(h.version.is_none());
    }

    #[test]
    fn garbage_is_not_a_health_response() {
        // 反代配错时打到的可能是一个 HTML 登录页。那不算「在线」。
        for bad in ["", "not json", "<html>nope</html>", "[]"] {
            assert!(parse_health(bad).is_none(), "{bad:?} 不该解析成 health");
        }
    }

    #[test]
    fn saving_an_existing_id_replaces_it_instead_of_adding_a_duplicate() {
        let mut list = vec![remote("r1", "box"), remote("r2", "vps")];
        upsert_remote(&mut list, remote("r1", "box-renamed"));
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].name, "box-renamed");
    }
```

`fn remote(id: &str, name: &str) -> CloudCliRemote` 是测试辅助，填固定的 base_url / 凭据。

- [ ] **Step 2: 跑测试确认失败**

Run: `cd src-tauri && cargo +stable test cloudcli::remotes -- --nocapture`
Expected: 编译失败（模块不存在）

- [ ] **Step 3: 实现纯函数**

`normalize_remote_address`：`trim` → `tauri::Url::parse` → 校验 scheme 为 `http`/`https` → 校验 `host_str().is_some()` → 校验 `origin().ascii_serialization() != "null"` → 返回 `parsed.to_string()`。错误一律 `"cloudcli.remote.badAddress"`。

> 这四道校验与 `webview.rs::resolve_launch` 是同一组。**不要把 `resolve_launch` 搬过来复用**——那个函数的职责是「产出同源对」（返回 `Launch { url, origin }`），这里要的是「归一化后存盘的地址串」。让保存路径依赖打开路径的返回类型，会使以后改任一边都要动另一边。两者各自测，共同的真相是「只有 `Url` 能回答 origin 是什么」。

`new_remote_id`：`format!("{now_ms:x}-{rand:x}")`。随机源用 `rand 0.8`（**已核实在 `Cargo.toml:49`**）的 `random::<u64>()`，取值发生在**命令里**、以参数传进纯函数，所以不影响可测性。

> 为什么不直接用 `uuid::Uuid::new_v4()`（也在依赖里，`Cargo.toml:41`）：uuid 带连字符分隔的 32 位十六进制，塞进 label 得到 `cloudcli-remote-550e8400-e29b-...`，调试时一眼看不出是哪台。带时间戳前缀的 id 在日志和 label 里可读，而唯一性由随机段保证。两者都可以，这是个有理由的偏好而非技术必需。

`parse_health`：`serde_json::from_str::<serde_json::Value>` → 必须是 object（`[]` 和裸串不算）→ 取 `version` / `installMode` 两个可选字符串。`reachable` 不从 body 读（body 能解析就说明连上了），由调用方按「请求有没有成功」填。

`upsert_remote`：按 id `iter_mut().find()`，命中则整体替换，否则 `push`。

- [ ] **Step 4: 实现四个命令**

全部 `async`，文件 I/O 走 `spawn_blocking`，网络走 `anon_request` + `REMOTE_PROBE_TIMEOUT`。

**`REMOTE_PROBE_TIMEOUT` 用 4 秒，不用既有的 `REQUEST_TIMEOUT`（10 秒）。** Review Focus 5：远程机不在局域网，关机时请求会一直挂到超时，而面板打开时要并行探 N 台。10 秒 × 一张卡片 = 用户盯着转圈十秒才知道那台机器关着。4 秒对一个跨公网的 `GET /health` 够用（它是个内存读），而「关机」这个结论本身不需要等那么久。

`cloudcli_save_remote` 的顺序：校验地址（失败直接返回，不碰文件）→ 读配置 → 生成或沿用 id → `upsert_remote` → 写盘（`write_config_at`，0600 由它保证）→ **移除该 target 的 token 缓存键**（改了密码而旧 token 还在缓存里，就是「改完密码还是打不开」）→ 返回 id。

`cloudcli_delete_remote`：读配置 → `retain(|r| r.id != id)` → 写盘 → 移除 token 缓存键。**连带关窗口不在这里做**（那需要 `AppHandle`，而这个命令不该依赖它）——由 Task 3 的 `cloudcli_close_window(target)` 负责，前端在删除成功后调它（Review Focus 6）。

`cloudcli_remote_health`：按 id 找条目 → `GET {base}/health` → `(Some(status), body)` 且 2xx 且 `parse_health` 成功 → `reachable: true` + 版本；否则 `reachable: false`。**永不 `Err`**（远程机关机是常态，约束①的语义对远程条目同样成立）；只有「id 找不到」才 `Err`。

- [ ] **Step 5: 注册命令**

`lib.rs::invoke_handler!` 加四行，**完整模块路径**：

```rust
            cloudcli::remotes::cloudcli_list_remotes,
            cloudcli::remotes::cloudcli_save_remote,
            cloudcli::remotes::cloudcli_delete_remote,
            cloudcli::remotes::cloudcli_remote_health,
```

- [ ] **Step 6: 跑测试确认通过**

Run: `cd src-tauri && cargo +stable test cloudcli -- --nocapture && cargo +stable test cloudcli::remotes -- --list`
Expected: 全绿，且 `--list` 列出十条新测试。

- [ ] **Step 7: Commit**

```bash
git add src-tauri/src/cloudcli/remotes.rs src-tauri/src/cloudcli/mod.rs src-tauri/src/lib.rs
git commit -m "feat(cloudcli): manage remote server entries and probe their health"
```

---

## Task 3: webview 入口按 target 分流

**Files:**
- Modify: `src-tauri/src/cloudcli/webview.rs`、`src-tauri/src/lib.rs`（注册新命令）
- Test: `src-tauri/src/cloudcli/webview.rs` 的 `#[cfg(test)] mod tests`（扩充）

**本 task 改的是批次 3 刚立好的地基**，所以约束⑧⑨⑩⑪ 全部要在新形状下重新成立：守卫的 origin 必须是**那台机器**的 origin；同源对仍只由 `resolve_launch` 产出；label 不是 `main`；`on_window_event` 的守卫复核。

**Interfaces:**
- Consumes: `super::launch_token_for`（Task 1）、`super::load_config`（Task 1 提升可见性）、`super::resolve_base_url`（已有）、`resolve_launch` / `injection_script`（已有，不改）
- Produces（纯函数）:
  - `enum LaunchTarget { Local, Remote(String) }` —— 从前端传来的 `target: Option<String>` 解析（`None` / `"local"` → `Local`，其余 → `Remote(id)`）
  - `fn window_label(target: &LaunchTarget) -> String` —— `Local` → `"cloudcli-local"`（不变，沿用既有常量），`Remote(id)` → `format!("cloudcli-remote-{id}")`
- Produces（Tauri 命令）:
  - `cloudcli_open_window(app, target: Option<String>) -> Result<(), String>` —— **签名变化**，`target` 可选以兼容既有前端调用（不传就是本机）
  - `cloudcli_close_window(app, target: Option<String>) -> Result<(), String>` —— 删除条目时连带关窗口（Review Focus 6）

**`target: Option<String>` 而不是必填：** 批次 3 的前端调用是 `invoke("cloudcli_open_window")` 无参。改成必填会让任何漏改的调用点在**运行时**失败（Tauri 的参数缺失是 runtime error，tsc 查不出来），而可选参数让「不传 = 本机」保持成立。代价是前端可以忘记传 target 而静默打开本机——由 Task 5 的测试覆盖（多台时每个菜单项必须带自己的 target）。

- [ ] **Step 1: 写失败测试**

```rust
    #[test]
    fn every_target_gets_its_own_window_label() {
        // Review Focus 4：label 重复时 build() 返回 Err，而「已存在则聚焦」的查重
        // 用的也是 label。两台机器共用一个 label 的表现不是报错，是「开了第一台之后
        // 点第二台只把第一台的窗口拉到前面」，用户以为打开了第二台。
        let a = window_label(&LaunchTarget::Remote("r1".into()));
        let b = window_label(&LaunchTarget::Remote("r2".into()));
        assert_ne!(a, b);
        assert_ne!(a, window_label(&LaunchTarget::Local));
    }

    #[test]
    fn a_label_is_stable_for_the_same_target() {
        // label 必须是 id 的确定函数：第二次点同一条目要聚焦已有窗口，
        // 而查重只能靠 label。掺进时间戳或随机值就永远查不到自己。
        assert_eq!(
            window_label(&LaunchTarget::Remote("r1".into())),
            window_label(&LaunchTarget::Remote("r1".into())),
        );
    }

    #[test]
    fn no_target_can_ever_produce_the_main_label() {
        // lib.rs 的 hide-on-close 分支按 label == "main" 守卫。某个 target 产出
        // "main" 的话，那台远程机的窗口点红灯会变成隐藏，进程里留着一个持有 token
        // 的 webview，而托盘「显示灵妙」与 Dock Reopen 都只认真正的主窗口。
        for id in ["main", "", "local", "cloudcli-local", "../main"] {
            assert_ne!(window_label(&LaunchTarget::Remote(id.into())), "main");
        }
        assert_ne!(window_label(&LaunchTarget::Local), "main");
    }

    #[test]
    fn the_target_string_maps_the_way_the_frontend_expects() {
        // 不传 target = 本机，是为了让批次 3 的既有调用（invoke 无参）继续成立。
        assert_eq!(parse_target(None), LaunchTarget::Local);
        assert_eq!(parse_target(Some("local".into())), LaunchTarget::Local);
        assert_eq!(parse_target(Some("r1".into())), LaunchTarget::Remote("r1".into()));
    }

    #[test]
    fn a_remote_https_address_is_guarded_on_the_portless_origin() {
        // Review Focus 2 在注入脚本这一侧的样子：守卫串必须与页面里
        // window.location.origin 的值逐字相等。443 被拼进去就永不匹配。
        let launch = resolve_launch("https://box.example.com").unwrap();
        let script = injection_script(&launch.origin, "tok");
        assert!(script.contains(r#""https://box.example.com""#), "{script}");
        assert!(!script.contains("443"), "443 不该出现在守卫里:\n{script}");
    }
```

`LaunchTarget` 要 `#[derive(Debug, PartialEq)]` 才能这样断言。

- [ ] **Step 2: 跑测试确认失败**

Run: `cd src-tauri && cargo +stable test cloudcli::webview -- --nocapture`
Expected: 编译失败（`LaunchTarget` / `window_label` / `parse_target` 未定义）

- [ ] **Step 3: 实现**

`window_label`：`Local` 返回既有的 `WINDOW_LABEL`；`Remote(id)` 返回 `format!("cloudcli-remote-{id}")`。固定前缀使「永不产出 main」由构造成立。

`cloudcli_open_window` 的编排改成（**顺序不变**，查重仍在取 token 之前）：

1. `parse_target(target)` → `label = window_label(&t)`
2. `app.get_webview_window(&label)` 命中 → unminimize + show + set_focus → `Ok(())`
3. 按 target 取「地址 + 凭据」：
   - `Local` → `resolve_base_url(load_config().as_ref())` + 本机的 username/password
   - `Remote(id)` → 从 `config.remotes` 按 id 找；找不到 → `Err("cloudcli.remote.notFound")`
4. `resolve_launch(&base)` → `launch_token_for(&base, &username, &password)` → `injection_script(&launch.origin, &token)`
5. `WebviewWindowBuilder::new(&app, &label, External(url))`，`.title(窗口标题)`、`.inner_size(1200.0, 800.0)`、`.incognito(true)`、`.initialization_script(script)`、`.build()`，`Err` 包装成 `"cloudcli.launch.windowFailed"`

**窗口标题带条目名字**（`format!("CloudCLI · {name}")`，本机沿用 `"CloudCLI"`）：开着三台远程机时三个一样标题的窗口在 Dock / Alt-Tab 里无法区分。名字由用户填，直接进标题——标题不是 JS 上下文，不需要转义，但要截断（取前 40 字符）以防一个超长名字把标题栏撑爆。

`cloudcli_close_window`：`get_webview_window(&label)` 命中则 `close()`，不在就 `Ok(())`（幂等——删除一个从没打开过的条目不该报错）。

**`load_config` 在 `Remote` 分支里的失败语义**：`load_config` 现在的实现在 `username.is_empty() || password.is_empty()` 时返回 `None`（那是本机凭据的判据）。远程条目存在但**本机凭据没配**时，这会让 `config` 整个读成 `None`、远程条目也拿不到。必须改：`load_config` 的「本机凭据为空 → None」判断要**只影响本机路径**。最小改法是加一个 `load_config_raw()`（只做读文件 + 解析，不判空），`load_config()` 成为它加本机判空的包装；`remotes.rs` 与 `Remote` 分支用 raw 那个。

> 这是 Task 1 Step 3 的漏项，在这里补。**如果执行到这一步才发现，回头在 Task 1 的 commit 之后补一个小 commit**，不要把它混进本 task 的提交信息里。

- [ ] **Step 4: 注册新命令并复核 `on_window_event`**

`lib.rs::invoke_handler!` 加 `cloudcli::webview::cloudcli_close_window`。

复核 `lib.rs:336-354` 的 `is_main = window.label() == "main"`：新增的 `cloudcli-remote-*` label 一律非 main，走默认关闭行为——**结论是不用改**，但要在代码注释里把「远程窗口也命中这里」写上（现在的注释只提了 `cloudcli-local`）。

复核 `capabilities/default.json` 的 `windows: ["main"]`：白名单语义，新 label 自动在外，**不用改**。

- [ ] **Step 5: 跑测试确认通过**

Run: `cd src-tauri && cargo +stable test cloudcli -- --nocapture && cargo +stable build 2>&1 | grep -cE "^(error|warning)"`
Expected: 测试全绿，`grep -c` 输出 0。

- [ ] **Step 6: Commit**

```bash
git add src-tauri/src/cloudcli/webview.rs src-tauri/src/cloudcli/mod.rs src-tauri/src/lib.rs
git commit -m "feat(cloudcli): open and close a webview window per launch target"
```

---

## Task 4: 远程服务器卡片（列表 + 表单 + 禁用说明）

**Files:**
- Create: `src/components/app-settings/cloudcli/remoteState.ts`、`src/components/app-settings/cloudcli/RemoteCard.tsx`、`src/components/app-settings/cloudcli/RemoteForm.tsx`
- Modify: `src/components/app-settings/cloudcli/types.ts`、`src/components/app-settings/cloudcli/CloudCliPanel.tsx`、`src/styles/panels.ts`、`src/i18n.tsx`
- Test: `src/test/cloudcli-remote-state.test.ts`、`src/test/cloudcli-remote-card.test.tsx`

**卡片六插在 `OpenModeCard` 之后。** 卡片顺序即依赖顺序（node → 安装 → 服务 → 账号 → 打开方式），而远程条目**不依赖前面任何一张**——它既不需要本机 node、也不需要本机服务。放最后是因为它是「另一台机器的事」，混在本机卡片中间会让人以为前面那些对它也适用。

**为什么 `RemoteForm` 不与 `CredentialForm` 合并：** `CredentialForm` 的两个模式（手填 / 注册）共享「同一台机器的同一个账号」这个语境，字段是 username / password / baseUrl 三个，`baseUrl` 的占位符写着「留空则跟随正在运行的服务」。远程表单多一个**必填的名字**、`baseUrl` **必填且不允许留空**（没有「正在运行的服务」可跟随），而且提交后要触发 health 探测。合并会在 `CredentialForm` 里塞进第三个 mode 和两处 `mode === "remote"` 的条件字段，而那个组件正是为了「避免两处各写一遍提交禁用条件」才抽出来的——再加一个语境不同的模式就把这个理由反过来了。

**Interfaces:**
- Consumes: `cloudcli_list_remotes` / `cloudcli_save_remote` / `cloudcli_delete_remote` / `cloudcli_remote_health` / `cloudcli_open_window` / `cloudcli_close_window`（Task 2、Task 3）
- Produces（纯判定，`remoteState.ts`）:
  - `interface CloudCliRemote { id: string; name: string; baseUrl: string; username: string }` —— **不含密码**，与 Rust 的 `RemoteEntryView` 对应
  - `interface RemoteHealth { reachable: boolean; version: string | null; installMode: string | null }`
  - `type RemoteProbeState = "probing" | "online" | "offline"`
  - `function remoteFormErrorKey(draft: { name: string; baseUrl: string; username: string; password: string }, isNew: boolean): string | null` —— 提交前的本地校验；可提交时返回 `null`
  - `function remoteStatusLabelKey(state: RemoteProbeState, health: RemoteHealth | null): string`
  - `function canOpenRemote(state: RemoteProbeState): boolean`
- Produces（组件）:
  - `<RemoteCard />` —— 无 props（自持列表与探测状态），与 `OpenModeCard` 同形状
  - `<RemoteForm entry | null, busy, onSubmit, onCancel />`

- [ ] **Step 1: 写失败测试（纯判定）**

`src/test/cloudcli-remote-state.test.ts`：

```ts
describe("remoteFormErrorKey", () => {
  const ok = { name: "box", baseUrl: "https://box.example.com", username: "me", password: "pw" };

  it("accepts a complete draft", () => {
    expect(remoteFormErrorKey(ok, true)).toBeNull();
  });

  it("requires a name because the name is what the dropdown shows", () => {
    // 右栏下拉里每一项显示的就是这个名字。空名字会在菜单里渲染成一个
    // 点不出所以然的空行，而用户有两三台机器时那是唯一的区分依据。
    expect(remoteFormErrorKey({ ...ok, name: "   " }, true)).toBe("cloudcli.remote.nameRequired");
  });

  it("requires an http(s) address with a host", () => {
    // Review Focus 3：这一层挡在 Rust 校验之前，为的是在用户还看着表单时就说清
    // 哪里不对。Rust 侧仍然要校验（前端校验可以被绕过，而那是写盘路径）。
    for (const bad of ["", "   ", "box.example.com", "ssh://box", "http://", "https://"]) {
      expect(remoteFormErrorKey({ ...ok, baseUrl: bad }, true)).toBe("cloudcli.remote.badAddress");
    }
  });

  it("accepts an address with surrounding whitespace", () => {
    expect(remoteFormErrorKey({ ...ok, baseUrl: "  https://box.example.com " }, true)).toBeNull();
  });

  it("requires a password when creating but not when editing", () => {
    // 编辑已有条目时密码框是空的（我们从不把密码回传给前端，`RemoteEntryView`
    // 不含它）。空密码在编辑态的含义是「不改密码」，当成错误会让用户只为改个
    // 名字就得重新输一遍密码。
    expect(remoteFormErrorKey({ ...ok, password: "" }, true)).toBe("cloudcli.remote.passwordRequired");
    expect(remoteFormErrorKey({ ...ok, password: "" }, false)).toBeNull();
  });
});

describe("remoteStatusLabelKey", () => {
  it("distinguishes probing from offline", () => {
    // 「还在探」与「探完了，离线」是两件事。合并的话用户在慢网络下会看到
    // 「离线」然后跳成「在线」，于是不再信这个指示器。
    expect(remoteStatusLabelKey("probing", null)).toBe("cloudcli.remote.probing");
    expect(remoteStatusLabelKey("offline", null)).toBe("cloudcli.remote.offline");
  });

  it("reports online even when the health body carried no version", () => {
    // 旧版远程机或被反代改过响应头时 version 可能缺。能连上就是在线——
    // 显示成离线会让用户去排查一个不存在的网络问题。
    expect(remoteStatusLabelKey("online", { reachable: true, version: null, installMode: null }))
      .toBe("cloudcli.remote.online");
  });
});

describe("canOpenRemote", () => {
  it("only allows opening what we have reached", () => {
    // Review Focus 5：离线时点开会得到一个白窗口（导航失败），比禁用更糟。
    expect(canOpenRemote("online")).toBe(true);
    expect(canOpenRemote("offline")).toBe(false);
    expect(canOpenRemote("probing")).toBe(false);
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm vitest run src/test/cloudcli-remote-state.test.ts`
Expected: FAIL，模块不存在

- [ ] **Step 3: 实现 `remoteState.ts`**

`remoteFormErrorKey`：顺序是 name → baseUrl → password（**与表单字段的上下顺序一致**，否则用户填完第一个字段看到的报错指向最后一个字段）。地址校验用 `new URL()` + try/catch + `protocol` 为 `http:`/`https:` + `hostname` 非空。

`remoteStatusLabelKey` / `canOpenRemote`：直接 switch。

- [ ] **Step 4: 写失败测试（卡片呈现）**

`src/test/cloudcli-remote-card.test.tsx`。以 `cloudcli-service-card.test.tsx` 为夹具范本（`invoke` mock + `renderWithI18n`）。四条：

```tsx
it("says why install, update, start and reset are unavailable for remote entries", () => {
  // §5.4：不能做的动作要「禁用并说明原因，而不是隐藏」——隐藏会让用户以为功能
  // 缺失。但我们也不渲染四个灰按钮：四个点不动的按钮比一句话更让人困惑，
  // 而且会把远程卡片撑到和本机面板一样长。所以判据是「那句说明在」。
  expect(screen.getByText(/只能在本机|only on this machine/i)).toBeInTheDocument();
});

it("shows probing first and then the probe result", async () => {
  // 探测是异步的。先 offline 再跳 online 会让指示器失去可信度。
});

it("closes the window of an entry it deletes", async () => {
  // Review Focus 6：窗口里是一个持有 token 的 webview，而它的凭据刚被删掉。
  // 不关窗口的话用户以为撤销了访问而那个页面还活着。
  expect(invoke).toHaveBeenCalledWith("cloudcli_close_window", { target: "r1" });
});

it("opens an entry with its own target rather than the local one", async () => {
  // target 是可选参数（Task 3），所以漏传不会报错——会静默打开本机。
  expect(invoke).toHaveBeenCalledWith("cloudcli_open_window", { target: "r1" });
});
```

- [ ] **Step 5: 实现 `RemoteForm.tsx` 与 `RemoteCard.tsx`**

`RemoteForm`：四个字段（名字 / 地址 / 用户名 / 密码）+ 提交 / 取消。错误用 `remoteFormErrorKey` 的 key 渲染在提交按钮旁。密码框 `type="password"`；编辑态占位符说明「留空表示不修改」。

`RemoteCard`：
- 列表每行：名字、地址、状态点（探测中 / 在线+版本 / 离线）、打开按钮、编辑按钮、删除按钮
- 删除要二次确认（删掉就要重新输密码），确认后先 `cloudcli_delete_remote` 再 `cloudcli_close_window`
- 空列表时给一行说明 + 「添加」按钮，不给空表格
- 卡片底部一行说明：安装 / 更新 / 服务启停 / 清空重置对远程条目不可用，原因是灵妙只能在本机执行命令
- **挂载时并行探测所有条目**（`Promise.allSettled`，每条各自降级），不串行——N 台机器串行探测在有一台关机时要等 N×4 秒

**守住 400 行**：如果 `RemoteCard` 超了，把「单行」抽成 `RemoteRow.tsx`。先写完再看，不预先拆。

**卡片里的「打开」按钮与 Task 5 的菜单项共用 `canOpenRemote`，不各自推导。** 两处都要回答「这台机器现在能不能打开」，而判据只有一个（探测结果是 `online`）。各写一遍的后果是其中一处漏了 `probing` 态——那时候点下去会用一个还没探到的地址去建窗口。`canOpenRemote` 定义在 `remoteState.ts`（Task 4），Task 5 的 `launchTargets` **import 它**而不是重写；这是两个 task 之间唯一的跨目录依赖，`launchState.ts` 已经在 import `app-settings/cloudcli/types` 了（`launchState.ts:8`），方向一致。

- [ ] **Step 6: 接进面板 + 样式 + i18n**

`CloudCliPanel.tsx`：`<RemoteCard />` 插在 `<OpenModeCard busy={busy} />` 之后。**不传 props**——它自持状态，与 `OpenModeCard` 同形状。

`src/styles/panels.ts`：远程列表行、状态点、空态说明。沿用 `cloudcli*` 前缀与 `var(--name)` 主题变量，**不新建 `.css` 文件、不写 `style={{}}`**。

`src/i18n.tsx`：en/zh 各约 20 个 key（`cloudcli.remote.*`）。**双语对称**，`src/test/i18n-keys.test.ts` 会断言 key 集合相同。

- [ ] **Step 7: 跑测试确认通过**

Run: `pnpm vitest run src/test/cloudcli-remote-state.test.ts src/test/cloudcli-remote-card.test.tsx src/test/i18n-keys.test.ts && pnpm build && pnpm lint`
Expected: 全绿

- [ ] **Step 8: Commit**

```bash
git add src/components/app-settings/cloudcli/ src/styles/panels.ts src/i18n.tsx src/test/cloudcli-remote-state.test.ts src/test/cloudcli-remote-card.test.tsx
git commit -m "feat(settings): add the CloudCLI remote server card"
```

---

## Task 5: 右栏入口的多目标下拉

**Files:**
- Modify: `src/components/cloudcli-entry/CloudCliLaunchButton.tsx`、`src/components/cloudcli-entry/launchState.ts`、`src/styles/panels.ts`、`src/i18n.tsx`
- Test: `src/test/cloudcli-launch-button.test.tsx`（扩充）、`src/test/cloudcli-launch-state.test.ts`（扩充）

**Spec A §5.2 原文：** 「一个按钮配下拉（本机 + 远程机列表），不是每台机器一个按钮」「只有一台（本机）时可直接点击，不弹下拉」。批次 3 实现了后半句，本 task 补前半句。

**Interfaces:**
- Consumes: `cloudCliLaunchState` / `launchBlockedReasonKey`（已有）、`cloudcli_list_remotes` / `cloudcli_remote_health`（Task 2）、`cloudcli_open_window` 带 target（Task 3）
- Produces:
  - `interface LaunchTargetItem { target: string; name: string; blockedKey: string | null }` —— 一个菜单项该有的全部信息
  - `function launchTargets(service, auth, remotes, healths): LaunchTargetItem[]` —— 本机在首位，远程按登记顺序。**每项各自带 `blockedKey`**
  - `function shouldShowMenu(items: LaunchTargetItem[]): boolean` —— 多于一项时才弹

**下拉用 `@radix-ui/react-popover`**（已在依赖里，`SessionActionsMenu.tsx:3` 是现成先例），不用原生 `<select>`。

- [ ] **Step 1: 写失败测试**

`src/test/cloudcli-launch-state.test.ts` 扩充：

```ts
describe("launchTargets", () => {
  it("puts the local machine first and keeps the registered order after it", () => {
    // 本机是最常用的那一个，而下拉的第一项是鼠标移动距离最短的位置。
  });

  it("blocks each target for its own reason", () => {
    // 本机服务没跑、第一台远程在线、第二台远程离线 —— 三项三种状态。
    // 用一个全局 blocked 判据会让「本机没起服务」把能用的远程机也禁掉，
    // 而远程机根本不依赖本机服务。
  });

  it("falls back to direct click when the local machine is the only target", () => {
    // Spec A §5.2 原文。为一个单元素列表弹下拉是多一次点击换零信息。
    expect(shouldShowMenu(launchTargets(serviceUp, authOk, [], {}))).toBe(false);
  });

  it("shows the menu as soon as one remote exists, even if it is offline", () => {
    // 离线条目留在菜单里（禁用 + 原因），不是从菜单里消失 —— 用户登记过的东西
    // 不见了会以为配置丢了，而真相只是那台机器关着。
    expect(shouldShowMenu(launchTargets(serviceUp, authOk, [remote("r1")], { r1: offline }))).toBe(true);
  });
});
```

`src/test/cloudcli-launch-button.test.tsx` 扩充：

```tsx
it("opens the local machine directly when it is the only target", async () => {
  expect(invoke).toHaveBeenCalledWith("cloudcli_open_window", { target: "local" });
});

it("passes the picked target rather than defaulting to local", async () => {
  // target 是可选参数（Task 3），漏传会静默打开本机 —— 测试是唯一的防线。
  expect(invoke).toHaveBeenCalledWith("cloudcli_open_window", { target: "r1" });
});

it("still probes only while visible", async () => {
  // 多项目常驻挂载（App.tsx 用 visible 切 CSS 显隐，ProjectPage 不卸载）。
  // 本 task 把探测从 2 路加到 2+N 路，漏了这个守卫就是 N 个项目 × (2+N) 次请求。
  // 这是批次 3 已经立好的守卫，扩充探测时最容易顺手破掉。
  expect(invoke).not.toHaveBeenCalled();
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm vitest run src/test/cloudcli-launch-state.test.ts src/test/cloudcli-launch-button.test.tsx`
Expected: FAIL（`launchTargets` / `shouldShowMenu` 未导出）

- [ ] **Step 3: 实现 `launchTargets` / `shouldShowMenu`**

`launchTargets`：本机项用既有的 `cloudCliLaunchState` + `launchBlockedReasonKey`（不重写）；远程项**用 Task 4 的 `canOpenRemote`**（不重写）判能不能开，`blockedKey` 由同一个 `RemoteProbeState` 推出（`offline` → `"cloudcli.remote.offline"`，`probing` → `"cloudcli.remote.probing"`，`online` → `null`）。本机项的 `name` 用 i18n key `"cloudcli.launch.localName"`，远程项用用户填的名字——**所以 `LaunchTargetItem.name` 存的是「已经可显示的字符串」还是 key？** 定为：本机项存 key、远程项存名字，组件里判断 `name.startsWith("cloudcli.")` 就 `t()` 太脆。改为 `{ nameKey: string | null; name: string }` 两字段，本机填 `nameKey`、远程填 `name`，组件 `nameKey ? t(nameKey) : name`。

`shouldShowMenu`：`items.length > 1`。

- [ ] **Step 4: 实现组件分流**

`CloudCliLaunchButton`：
- `probe()` 扩充为 4 路（service / auth / settings / remotes），然后对每个 remote 并行探 health（`Promise.allSettled`）。**`visible` 守卫不动**
- `shouldShowMenu` 为 false → 保持批次 3 的 `IconButton` 直接点击路径（`onClick` 传 `target: "local"`）
- 为 true → `IconButton` 包进 `Popover.Trigger`，`Popover.Content` 列出各项；禁用项 `disabled` + `title` 给原因
- **外部浏览器模式下同样走这套菜单**，点击后 `openUrl(那一项的地址)`。所以 `LaunchTargetItem` 还要带 `url`（本机是 `auth.baseUrl || service.url`，远程是条目的 `baseUrl`）

- [ ] **Step 5: 跑测试确认通过**

Run: `pnpm vitest run src/test/cloudcli-launch-state.test.ts src/test/cloudcli-launch-button.test.tsx src/test/right-toolbar-cloudcli.test.tsx && pnpm build && pnpm lint`
Expected: 全绿

- [ ] **Step 6: Commit**

```bash
git add src/components/cloudcli-entry/ src/styles/panels.ts src/i18n.tsx src/test/cloudcli-launch-state.test.ts src/test/cloudcli-launch-button.test.tsx
git commit -m "feat(settings): pick a CloudCLI target from the toolbar entry"
```

---

## Task 6: `pid_alive` 在 Windows 上恒为 true（Windows 全链路的前置修复）

**Files:**
- Modify: `src-tauri/src/cloudcli/service.rs`、`src-tauri/Cargo.toml`
- Test: `src-tauri/src/cloudcli/service.rs` 的 `#[cfg(test)] mod tests`

**这是读代码时发现的既有缺陷，不是本批次引入的，但它会让 Task 7 的 Windows 全链路**整条**跑不通，所以必须先修。**

`service.rs:64` 的 `pid_alive`：

```rust
    #[cfg(not(unix))]
    {
        let _ = pid;
        true  // ← Windows 上恒为 true
    }
```

它有四个调用点（`:153` / `:269` / `:310` / `:427`），每一个在 Windows 上都坏：

| 调用点 | Windows 上的实际行为 |
| --- | --- |
| `service_status_from_marker:153` | marker 文件一存在就报「运行中」。服务被任务管理器结束、或上次崩溃没删 marker，面板永久显示运行中且给一个停不掉的停止按钮 |
| `cloudcli_start_service:269` | 残留 marker 被当成「外部服务在跑」→ 直接 `Err(externalRunning)`，**启动按钮永久失效**。全新 Windows 机器第一次启动没问题（没有 marker），但只要崩过一次就再也起不来 |
| 启动轮询 `:310` | marker 刚被写出来就算 ready，不验 pid 活着。影响较小（刚写出来大概率是活的） |
| `wait_service_gone:427` | 恒返回 false → `cloudcli_reset` 必然 `Err(stopTimeout)`，**清空重置在 Windows 上完全不可用** |

第 2 和第 4 条是硬阻塞：Task 7 的真机全链路要跑「起服务 → 注册 → 打开 → 清空重置」，其中两步会撞在这里。

**修法：用 `OpenProcess` + `GetExitCodeProcess` 判定。** 需要 `windows` crate（**已核实不在依赖里**，`Cargo.toml:53` 的 windows target 只有 `tauri-plugin-single-instance`）。

两个选项：

- **A：加 `windows` crate**（`features = ["Win32_System_Threading", "Win32_Foundation"]`）。精确，但为一个函数引一个大 crate，且 Tauri 自己已经间接依赖它（版本对齐要留意）。
- **B：跑 `tasklist /FI "PID eq <pid>" /NH` 解析输出。** 不加依赖，但每次探活一个子进程（`service_status_from_marker` 在面板每次刷新时跑），而 Windows 上 spawn 一个进程不便宜。

**选 A。** 理由：B 的代价落在「面板刷新」这条每次打开设置都走的路径上，而 A 的代价是一次性的依赖体积；而且 `windows` crate 已经在构建图里（Tauri/wry 依赖它），加这个 target-specific 依赖不会引入新的编译单元树。

> **执行时先核实版本**：`cargo +stable tree -p lingmiao-lib -i windows 2>/dev/null | head` 看 Tauri 拉的是哪个大版本，Cargo.toml 里跟同一个 major，避免两份 `windows` 同时编译。

- [ ] **Step 1: 写失败测试**

```rust
    #[test]
    fn a_pid_that_cannot_exist_is_not_alive() {
        // Windows 上旧实现恒返回 true，于是：残留 marker 被当成「外部服务在跑」
        // → 启动按钮永久 Err(externalRunning)；wait_service_gone 恒 false
        // → 清空重置必然 Err(stopTimeout)。两条都是 Windows 上的死路。
        //
        // unix 上这条测试也必须过（它在那边本来就对），所以不加 cfg 门。
        assert!(!pid_alive(u32::MAX), "不可能存在的 pid 不该判为存活");
    }

    #[test]
    fn our_own_process_is_alive() {
        // 对照组：判定不是无脑返回 false。
        assert!(pid_alive(std::process::id()));
    }

    #[test]
    fn a_marker_with_a_dead_pid_is_not_running() {
        // service_status_from_marker 的既有测试已覆盖这条语义，但它在 Windows 上
        // 是靠 pid_alive 恒 true 而「碰巧」没被发现。这里钉住跨平台一致。
        let st = service_status_from_marker(
            Some(LocalServerMarker {
                pid: Some(u32::MAX),
                host: Some("0.0.0.0".into()),
                port: Some(3001),
                url: Some("http://localhost:3001".into()),
            }),
            None,
        );
        assert!(!st.running);
        assert!(!st.owned_by_us);
    }
```

> `u32::MAX` 作为「不可能存在的 pid」：Linux 的 pid 上限受 `pid_max` 限制（远小于 u32::MAX），macOS 同理，Windows 的 pid 是 4 的倍数且远不到这个量级。比用 `99999` 更可靠。

- [ ] **Step 2: 跑测试确认失败**

Run: `cd src-tauri && cargo +stable test cloudcli::service -- --nocapture`
Expected: 在 **Windows** 上 `a_pid_that_cannot_exist_is_not_alive` FAIL；在 macOS 上它本来就 PASS（真正的红只能在 Windows 上看到）。

**这是本计划唯一一个「红只在另一个平台可见」的 task。** macOS 上执行时的替代判据：`cargo +stable build --target x86_64-pc-windows-msvc` 能过（需装 target；装不了就只能在 Task 7 的真机上验）。**不要因为 mac 上是绿的就跳过这个 task。**

- [ ] **Step 3: 实现**

`Cargo.toml` 的 `[target.'cfg(windows)'.dependencies]` 加 `windows`（版本与 Tauri 对齐，features 为 `["Win32_System_Threading", "Win32_Foundation"]`）。

`pid_alive` 的 `#[cfg(windows)]` 分支：`OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid)` → 失败（句柄无效）即不存在 → 成功则 `GetExitCodeProcess`，`STILL_ACTIVE`（259）才算活着 → `CloseHandle`。

**`STILL_ACTIVE` 的已知陷阱**：一个进程真的以 259 作为退出码退出时会被误判成存活。CloudCLI 的 server 不会以 259 退出（它用 0 / 1），而误判的代价只是「多等一轮轮询」，不是数据损坏。记在注释里，不为它加额外机制。

- [ ] **Step 4: 跑测试确认通过**

Run（Windows 真机）：`cd src-tauri && cargo +stable test cloudcli::service -- --nocapture`
Run（mac）：`cd src-tauri && cargo +stable test cloudcli -- --nocapture`
Expected: 两边都全绿

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/cloudcli/service.rs src-tauri/Cargo.toml
git commit -m "fix(cloudcli): detect whether a service pid is actually alive on Windows"
```

> **顺手发现但不在本批次修**：`happy.rs:51` 的 `pid_alive` 是同一份实现、同一个缺陷（Windows 上恒 true）。happy 入口当前下线（`HAPPY_ENABLED=false`），所以它不是现存 bug。**不动它**——改它要连带验 happy daemon 的状态显示，而那条路径整个关着，验不了。记在 CHANGELOG 的「已知遗留」里。

---

## Task 7: Windows 全链路实测（§3.9 + §7.2 四条）

**Files:**
- Create: `docs/superpowers/evidence/2026-10-28-cloudcli-windows-chain.md`
- Modify: 按实测结果定（可能要改 `env.rs` 的探测、`install.rs` 的命令、`webview.rs` 的注入）

**用户已确认有能跑 `pnpm tauri dev` 的 Windows 真机**，所以四条全部实测，不出「待实测」记录表。

**这个 task 的产出是一份填满的证据文档 + 实测暴露的修复。** 修复的规模无法预先知道——下面每一条都标注了「预期行为」与「如果不符该怎么办」，因为那才是计划能提前决定的部分。

- [ ] **Step 1: winget / nvm-windows 的探测与调用**

```powershell
# 在 Windows 真机的 PowerShell 里
where.exe winget; winget --version
where.exe nvm;    nvm version
```

然后在灵妙里打开设置 › CloudCLI，看卡片一显示的「探测到的包管理器」。

**预期**：`detect_package_managers`（`env.rs:287`）在 `cfg!(windows)` 下只探 winget / scoop / nvm（nvm-windows），三者都走 `detect_path`，而 `detect_path` 在 Windows 上会按 `PATHEXT` 补扩展名（`platform/windows.rs:83-93`，已核实）。

**可能不符的地方（预先想到两处）**：
- `winget` 是 App Execution Alias（`WindowsApps` 下的一个零字节 stub），`detect_path` 用 `candidate.exists()` 判定——stub 文件确实存在，所以应该能探到。但**执行它**需要那个目录在 PATH 里且 alias 已启用。若探到了却跑不起来，判据要从「文件存在」改成「`--version` 能返回」（即走 `probe_tool` 那条路而不是 `detect_path`）。
- `nvm`（nvm-windows）是真 exe，但它的 `nvm install 22` 之后**需要 `nvm use 22`**，而 `nvm use` 在 Windows 上要管理员权限（它改的是一个 symlink）。若实测确认，`node_install_commands` 的 Windows nvm 分支要在命令里说明这一点，或把 winget 的优先级钉死（现在已经是 winget 优先，`install.rs:104`）。

填进证据文档：每个包管理器的 `where` 结果、版本、灵妙卡片上的显示、以及**执行一次安装命令**的结果。

- [ ] **Step 2: 全局 npm 安装的 node-gyp + MSVC 工具链**

这是 Spec A §3.9 点名的「安装失败头号来源」。两组都要跑：

```powershell
# A 组：工具链就绪（装了 VS Build Tools）
npm install -g --registry=https://registry.npmmirror.com @cloudcli-ai/cloudcli
# B 组：故意不装 MSVC（干净机器或先卸掉 Build Tools）
```

**B 组是 §8「失败路径」明文要求的**：确认 `better-sqlite3` 编译失败能被正确识别并降级。

判据（约束④：安装走内嵌 shell，灵妙拿不到退出码，**判据是探测结果**）：
- A 组：装完点刷新，卡片二显示版本号
- B 组：装完点刷新，卡片二仍显示「未安装」，且第二层降级（诊断提示词）里**真的带着 Windows + 工具链缺失的上下文**

**诊断提示词要人工检查**（§8 明文）：`install.rs::diagnostic_prompt` 已经写了「Windows 需要 node-gyp + MSVC 工具链」这句（`install.rs:230`），但它是**无条件**写进去的——不是从实际报错里读出来的。实测时确认这句对 B 组的用户确实有用；如果提示词里缺了 Windows 的实际版本号（`os_version` 来自 `plan_from_env` 的参数），那是个真缺口，要补。

- [ ] **Step 3: `~/.cloudcli/` 在 Windows 上的实际位置**

```powershell
echo $env:USERPROFILE
dir "$env:USERPROFILE\.cloudcli"
type "$env:USERPROFILE\.cloudcli\local-server.json"
```

**预期**：`cloudcli_home()`（`service.rs:50`）用 `crate::platform::home_dir()`，Windows 实现是 `USERPROFILE` → `HOMEDRIVE+HOMEPATH` 回退（`platform/windows.rs:9-20`，已核实）。所以应该落在 `C:\Users\<name>\.cloudcli\`。

**要确认的是 CloudCLI 自己往哪写**——它是 node 程序，用的大概是 `os.homedir()`，在 Windows 上同样返回 `USERPROFILE`。两边一致则无事；**不一致就是「服务起来了但面板读不到 marker」**，表现为启动后一直转圈到 20 秒超时（`cloudcli_start_service:303` 的 deadline）。

填进证据文档：`USERPROFILE` 的值、`.cloudcli` 的实际路径、`local-server.json` 的**完整内容**（marker 的字段在 Windows 上是否一致，尤其 `host` 是不是 `0.0.0.0`——`binds_all_interfaces` 与局域网地址都靠它）。

- [ ] **Step 4: WebView2 的 localStorage 注入时机（§7.2 最要紧的一条）**

**这条直接决定批次 3 的自动登录在 Windows 上是否成立。**

已核实上游源码（`wry 0.54.3`）：

| 平台 | 实现 | `for_main_frame_only` |
| --- | --- | --- |
| macOS | `WKUserScript` + `AtDocumentStart`（`wkwebview/mod.rs:777-787`） | **支持**，作为参数传给 `initWithSource_injectionTime_forMainFrameOnly` |
| Windows | `ICoreWebView2::AddScriptToExecuteOnDocumentCreated`（`webview2/mod.rs:488-490, 1301-1310`） | **被丢弃**——wry 在 Windows 侧的 `add_script_to_execute_on_document_created` 根本不接收这个参数，循环里只传 `init_script.script` |

也就是说：**我们用的 `initialization_script`（`for_main_frame_only = true`）在 Windows 上实际等于 `initialization_script_for_all_frames`。** 脚本会在**每个 iframe** 的文档创建时也跑一遍。

**这对 origin 守卫意味着什么——预期是守卫仍然成立：** 守卫比的是 `window.location.origin`，而在 iframe 里 `window` 是那个 iframe 自己的 window，`location.origin` 是 iframe 的 origin。CloudCLI 页面里一个第三方 iframe 的 origin 不等于 CloudCLI 的 origin，守卫不匹配，不注入。**同源 iframe** 则会被注入——但同源 iframe 本来就能读父页面的 localStorage，没有新增暴露。

**所以预期结论是「守卫在 Windows 上同样够用」，但这是推理，必须实测**。实测方法：

1. 点右栏入口打开 CloudCLI 窗口 → 确认**直接进主界面而不是登录页**（注入成功）
2. 按 F12 开 devtools → `localStorage.getItem('auth-token')` 有值
3. 在页面里点一个外链导航到第三方站点 → devtools 里 `localStorage.getItem('auth-token')` **必须是 null**
4. **Windows 特有的一条**：找一个 CloudCLI 页面里带 iframe 的位置（或临时在它的页面里 `document.body.appendChild(iframe)` 指向一个第三方地址），在那个 iframe 的上下文里查 `localStorage.getItem('auth-token')` —— **必须是 null**

**第 4 条有值就是真漏洞**，立刻停下。补救方向（不要直接实现，先报告）：把守卫从 `window.location.origin` 改成 `window.top === window && window.location.origin === ...`——只在顶层文档注入。但那会让「同源 iframe 也拿不到」，而 CloudCLI 自己可能有同源 iframe 依赖 token，所以要先确认它有没有。

另外要实测的 Windows 侧两条：
- **`incognito(true)` 在 WebView2 上走 `SetIsInPrivateModeEnabled`**（`webview2/mod.rs:407`，已核实），但它**需要 `ICoreWebView2Environment10`**；拿不到那个接口时 wry 走 `else` 分支 `CreateCoreWebView2Controller`（`:409`）——**静默忽略 incognito**。于是 token 会被持久化到 WebView2 的 UserData 目录。实测方法：开窗口 → 登录 → 关窗口 → 重开 → 若**不需要重新注入就已登录**，说明 incognito 没生效（我们每次都注入，所以要换个判据：关掉灵妙、找到 WebView2 的 UserData 目录、看 Local Storage 的 leveldb 里有没有 `auth-token`）。
- **`WebviewWindowBuilder` 在 `async` 命令里**（wry#583 的死锁）。这条本来就按上游约束写了，Windows 真机是它第一次被真正验证。点入口不死锁即通过。

- [ ] **Step 5: 写证据文档**

`docs/superpowers/evidence/2026-10-28-cloudcli-windows-chain.md`，照批次 3 证据文档的形状（前置状态表 + 分步记录 + 结论）。必须含：

1. Windows 版本、node 版本、cloudcli 版本、VS Build Tools 装没装
2. Step 1 四项（winget / nvm / scoop 的 where + version + 卡片显示 + 实际执行结果）
3. Step 2 两组（A 组装成功耗时、B 组失败表现 + 诊断提示词原文截取）
4. Step 3 的 `USERPROFILE` 与 marker 完整内容
5. Step 4 的四条 + incognito + 死锁，**每条写实际观测值**
6. §8 要求的其余真机项：外部启动的服务只读展示、局域网手机访问、`CLAUDE_CLI_PATH` 注入生效
7. 结论：Windows 上哪些成立、哪些不成立、改了什么

- [ ] **Step 6: 按实测结果修复**

实测暴露的每个问题各自一个 commit，提交信息指向证据文档的对应小节。**不要把修复混进证据文档的 commit。**

- [ ] **Step 7: Commit**

```bash
git add docs/superpowers/evidence/2026-10-28-cloudcli-windows-chain.md
git commit -m "docs: record the CloudCLI Windows full-chain evidence"
```

---

## Task 8: 批次 3 遗留的 §7.1 终端性能证据（与 Task 1-7 并行，Task 9 前收口）

**Files:**
- Modify: `docs/superpowers/evidence/2026-10-27-cloudcli-webview-terminal-sample.md`（填值，骨架已备好）

**用户已确认这个 task 与新功能并行跑，最后收口。** 它不阻塞 Task 1-7，但 **Task 9 的验收必须等它填完**——kickoff 把 §7.1 的 sample 对照列为交付门槛，批次 3 欠下了这笔账。

**agent 只能备命令和记录表，所有格子由用户亲自填。** 骨架已在那份文档里，本 task 是执行它并把结果写回。

**顺序是硬要求**（AGENTS.md 终端性能红线 §验证流程）：进程拓扑 → A/B 四步 → sample → 才轮到读源码推理。

- [ ] **Step 1: 先验进程拓扑（排在 sample 之前）**

```bash
# CloudCLI 窗口开着时跑
ps -ax -o pid,command | grep -i 'com.apple.WebKit.WebContent' | grep -v grep
```

**「灵妙主窗口与 CloudCLI 窗口是两个 WebContent 进程」这条是推理未实测**（基于 WebKit 按 origin 分进程：主窗口 `tauri://localhost` 或 dev 下 `http://localhost:1420`，CloudCLI 窗口 `http://localhost:3001`）。

**如果实际只有一个进程，那才是真正要担心的情形**——两套 xterm 抢同一个主线程，而红线章节的既有结论（IME 主线程占用 99.7% → <5%）是在**单套 xterm** 下测出来的，可能不再成立。所以这一条排在最前，它的结果决定后面的判据。

填：实际看到几个 WebContent、各自属于谁（按 pid 对应窗口）。

- [ ] **Step 2: A/B 四步砍假设空间**

在真实桌面会话 `pnpm tauri dev`，起一个大量输出的任务（`npm install` 或 `yes | head -5000000`），然后四步（拖选终端文本 + 切输入法打字）：

| # | 动作 |
| --- | --- |
| 1 | CloudCLI 窗口**开着** |
| 2 | **关掉** CloudCLI 窗口 |
| 3 | 开着但**不**在里面开终端（停在项目列表页） |
| 4 | 在 CloudCLI 窗口里**也开一个终端**并跑输出 |

**这四步是在砍假设空间**：1 与 2 无差别 → 「webview 存在」这个假设被砍掉，后面只需盯 4；3 就有差别 → 问题不在 xterm 而在窗口本身（渲染/事件循环），方向完全不同。

要回报三句话：哪一步开始卡 / 卡的是选区还是打字还是输出滚动 / 卡的那一步关掉 CloudCLI 窗口后是否立刻恢复。

- [ ] **Step 3: sample 抓现场栈（卡顿时现场抓，不要事后追忆）**

```bash
sample <pid> 8 -file /tmp/cloudcli-webview-<pid>.sample
```

对每个 WebContent 都抓。**对照组同样要抓**：CloudCLI 窗口关闭时的灵妙主窗口 WebContent，同样 8 秒、同样在做拖选/打字。没有对照组的 sample 说明不了任何事（红线章节第 4 条）。

要看的三处：`EditorState::stringForCandidateRequest` / `wordRangeFromPosition` / ICU 簇分析（IME 路径，2026-05 的真因）· hit-test 遍历（`RenderText` / `nodeAtPoint`，选区路径）· 主线程占比。

填那张三行对照表（窗口关闭 / 开着无终端 / 开着有终端）。

**不接受「体感没变化」作为结论**（Spec A §8 明文）。四步都无感也照样要抓——「无感」需要数据支撑，否则下次有人改这里时没有基线可比。

- [ ] **Step 4: 十条人工验收（第 5 条是安全项，优先级最高）**

文档里那张表的十条。**第 5 条**：在 CloudCLI 窗口里点外链导航后，devtools 看 `localStorage.getItem('auth-token')` **必须是 null**。有值就是注入脚本的 origin 守卫失守，**立刻停下**。

**本批次要在那十条之外补四条**（远程条目与多窗口带来的）：

| # | 步骤 | 观察什么 |
| --- | --- | --- |
| 11 | 登记一台远程机，先点本机入口再点远程入口 | 远程窗口是否直接进主界面而不是登录页（Review Focus 1：token 分区生效） |
| 12 | 同时开着本机窗口 + 两台远程窗口，拖选灵妙的终端 | 三个 webview 并存时终端手感（Step 2 的四步是单窗口下测的） |
| 13 | 删掉一个正开着窗口的远程条目 | 那个窗口是否被关掉（Review Focus 6） |
| 14 | 同一条远程条目点两次入口 | 第二次是否聚焦已有窗口而不是报错（Review Focus 4） |

第 12 条是本批次新增的真实风险：批次 3 只有一个 webview，远程列表让 N 个并存成为常态。

- [ ] **Step 5: 若实测确有干扰**

退路是把 `cloudcli_open_in_webview` 的默认值改成 `false` 并在卡片文案里说明原因：`app_settings.rs` 的 `default_true` → `default_false`，前端 `DEFAULT_APP_SETTINGS` 同步，批次 3 Task 3 两条测试的断言翻转。

**若实测无干扰，不要加任何「防止将来干扰」的测试**——那种测试测不到真实的渲染行为，只会变成一道需要维护的空门禁。结论留在证据文档里。

- [ ] **Step 6: Commit**

```bash
git add docs/superpowers/evidence/2026-10-27-cloudcli-webview-terminal-sample.md
git commit -m "docs: fill in the CloudCLI webview terminal sample evidence"
```

---

## Task 9: 验收与文档

**Files:**
- Modify: `CHANGELOG.md`、`AGENTS.md`

- [ ] **Step 1: 完整回归**

Run: `pnpm build && pnpm test && pnpm lint && cd src-tauri && cargo +stable test`

Expected: 前端 571+N passed（基线 571 / 67 文件全绿）；Rust 355+M passed / 7 ignored。**必须在 worktree 内跑**（理由见 Global Constraints：主工作区的 vitest 会扫到别的 worktree）。

`pnpm lint` 的判据是**不新增** error/warning——HEAD 上本来就有 8 error + 17 warning（`release.mjs` / `scripts/encrypt-config.ts`）。核对：`npx eslint . --format json` 后按文件比对计数。

Rust 侧另跑 `cargo +stable test cloudcli -- --list` 确认本批次新测试真在二进制里（批次 1 被「编译失败复用旧二进制」骗过一次）。

**Windows 上也跑一遍**（本批次是 Windows 首发）：`cargo +stable test cloudcli::service` 必须含 Task 6 的三条且全绿。

- [ ] **Step 2: UI 截图**

按 AGENTS.md：暗色 + 亮色各一套，覆盖——

- 远程卡片：空态 / 一条在线 / 一条离线 / 探测中 / 表单打开 / 删除确认
- 右栏入口：一台时的直接点击态 / 多台时的下拉展开（含禁用项与其原因）
- **Windows 上各一套**（§3.9 首发，Windows 的控件渲染与 mac 不同）

`screencapture` 拿不到像素（macOS 录屏权限的授予对象是跑 agent 的终端程序，agent 改不了）。用 `agent-browser` 对着 `localhost:1420`，或建一个临时预览页挂真实组件、只替换 props，截完删掉——批次 2 就是这么做的，并且靠截图逮到一个测试没逮到的 bug。

webview 窗口本身的截图只能由用户提供（独立的原生窗口，不在 1420 的页面里）。

- [ ] **Step 3: 如实标注未实测的部分**

| 路径 | 怎么验 | 验到什么程度 |
| --- | --- | --- |
| token 按 target 分区 | `token_key` 单测（本机/远程、同机换账号、尾斜杠、大小写） | **判定已覆盖；「先点本机再点远程」的真实串台由 Task 8 第 11 条人工验** |
| 远程地址校验 | `normalize_remote_address` 单测 + 前端 `remoteFormErrorKey` 单测 | 逻辑已覆盖（含全角冒号、无 scheme、空 host） |
| https 无端口的 origin 守卫 | `resolve_launch` + `injection_script` 单测 | **逻辑已覆盖；真实 https 远程机的打开未实测**——需要一台配了 TLS 反代的机器，§4 把它划给用户自备 |
| 远程机 health 探测 | `parse_health` 单测 | 逻辑已覆盖；真实远程机的在线/离线由 Task 8 第 11 条验 |
| 多 webview 并存对终端的影响 | 无 | **Task 8 第 12 条人工验**。批次 3 只有一个 webview，N 个并存是本批次新增的风险 |
| `pid_alive` 的 Windows 实现 | Task 6 三条单测 | **mac 上这三条本来就绿**，真正的红只在 Windows 可见；Task 7 的全链路是它的端到端验证 |
| WebView2 的 init script 注入所有 frame | 上游源码已核实（wry 在 Windows 侧丢弃 `for_main_frame_only`） | **Task 7 Step 4 第 4 条人工验 iframe 里拿不到 token**。守卫仍成立是推理 |
| `incognito(true)` 在 WebView2 上是否真生效 | 上游源码已核实（需 `ICoreWebView2Environment10`，拿不到就静默忽略） | **Task 7 Step 4 人工验**（查 WebView2 UserData 的 leveldb） |
| 远程条目的密码落盘权限 | `saving_keeps_the_file_owner_only` 单测（0600） | **Windows 无 POSIX 位，那边完全未保护**——与本机凭据同样的既有状况，不是本批次引入 |
| JWT 过期后自动重登 | `token_usable` 单测 | 判定已覆盖；「进程开 8 天后点入口」未真机实测（造这个状态要改系统时钟，会连带影响 claude/codex 的 token 与 git 时间戳，不可归因） |

**这十条必须写进 CHANGELOG，标明是未实测而非已验证。**

- [ ] **Step 4: 写文档**

`CHANGELOG.md` 顶部追加，中文，写清根因与取舍。必须写到：

1. **为什么 `TOKEN_CACHE` 必须按 `(base_url, username)` 分区**——本机与远程机的 JWT secret 各自生成，两边 token 都是合法的 7 天 JWT，不分区就是把本机 token 注入远程页面；表现不是报错而是「远程显示在线、点开停在登录页」。键里必须有 username（同机换账号时 base_url 不变而 token 该作废），且**不能把 username 归一化成小写**（CloudCLI 大小写敏感）
2. **为什么远程保存不做 login 校验**——这是对约束②的有意偏离。约束②的前提是「服务就在本机、现在就能校验」，而远程机是「在家填好、到公司再连」的用法；要求校验成功才允许保存等于远程机没开机时填不进去。补偿是保存后探一次 health 并显示结果
3. **为什么 443 不能自己拼进 origin**——`Url::origin().ascii_serialization()` 对 https 默认端口不输出端口，而页面里 `window.location.origin` 也不输出；自己拼 `scheme://host:port` 会得到 `https://x.com:443`，守卫永不匹配、脚本一次也不执行、自动登录静默失效
4. **为什么远程凭据与本机存同一个文件**，以及连带的 `cloudcli_reset` 改动（只清本机三字段、保留 `remotes`；重置的管辖范围是本机账号，远程机的账号我们根本动不了）
5. **为什么窗口 label 必须是条目 id 的确定函数**（不能用名字，名字可改可重复；撞 label 的表现是「点第二台只把第一台的窗口拉到前面」）
6. **删条目要连带关窗口**——窗口里是一个持有 token 的 webview，而凭据刚被删掉
7. **`pid_alive` 在 Windows 上恒为 true 是既有缺陷**，它让启动按钮永久 `externalRunning`、清空重置必然 `stopTimeout`；改用 `OpenProcess` + `GetExitCodeProcess`，并说明 `STILL_ACTIVE`（259）的已知误判窗口
8. **WebView2 丢弃 `for_main_frame_only`**（wry 的 Windows 侧实现，已核实源码），所以我们的 `initialization_script` 在 Windows 上实际注入所有 frame；为什么 origin 守卫仍然成立（iframe 的 `window.location.origin` 是它自己的 origin），以及这条是推理 + Task 7 的实测结果
9. **`incognito(true)` 在 WebView2 上可能静默失效**（需 `ICoreWebView2Environment10`）与实测结论
10. 远程探测超时取 4 秒而非既有的 10 秒（关机的远程机 × N 台 = 用户盯着转圈 10N 秒）
11. Step 3 的十条未实测项
12. 沿用前三批的分批偏差声明（Spec A §3.10 要求一次交齐，用户已明确要求分批），并注明**本批次是最后一批，§7.1 与 §7.2 的证据在此补齐**
13. **已知遗留**：`happy.rs:51` 的 `pid_alive` 是同一份缺陷实现，但 happy 入口下线（`HAPPY_ENABLED=false`）、验不了，所以不动
14. **降级不兼容**：新版写的 `cloudcli.json` 被旧版灵妙读到时 `remotes` 会被忽略，且旧版下次写盘时丢失

`AGENTS.md` 要补的（与现有十一条约束并列，写成不可回退）：

- `cloudcli/` 模块表补 `remotes.rs` 一行；`mod.rs` 那行补「token 缓存按 target 分区」
- **⑫「`TOKEN_CACHE` 必须按 `(base_url, username)` 分区」**——本机与远程机的 token 都是合法 JWT，串台的表现是「显示在线、点开停在登录页」；username 不许归一化大小写
- **⑬「远程条目的 origin 必须是那台机器自己的，且仍只由 `resolve_launch` 产出」**——不许自己拼 `scheme://host:port`，https 的 443 会被拼进去使守卫永不匹配
- **⑭「窗口 label 是条目 id 的确定函数，且永不产出 `main`」**——撞 label 不报错，表现是「点第二台只聚焦第一台」
- **⑮「`pid_alive` 在 Windows 上必须真查进程」**——恒 true 会让启动按钮永久 `externalRunning`、清空重置必然 `stopTimeout`
- **⑯「WebView2 丢弃 `for_main_frame_only`」**——Windows 上注入脚本会在每个 iframe 也跑，origin 守卫是唯一防线
- **⑰「远程条目保存不做 login 校验，是对②的有意偏离」**——理由与补偿（探 health 并显示）
- 组件树那节补 `RemoteCard` / `RemoteForm` / `remoteState.ts`，并把「五卡片」改成「六卡片」
- 「卡片顺序即依赖顺序」那段补一句：远程卡片不依赖前面任何一张，放最后是因为它是「另一台机器的事」

- [ ] **Step 5: Commit**

```bash
git add CHANGELOG.md AGENTS.md
git commit -m "docs: record CloudCLI settings panel batch 4"
```

- [ ] **Step 6: 派新 reviewer 审整个分支**

派一个**全新上下文**的 reviewer（不带本会话的结论），审本分支全部改动。重点给它：Spec A §5.4 / §3.4 / §3.9 / §5.5 / §7.2、本计划的 Review Focus 七条、`AGENTS.md` 的十一条既有约束 + 本批次新增的六条、「写 Tauri 命令前」checklist。另外点名四处：

- **`TOKEN_CACHE` 的分区**（本批次唯一修改既有共享状态的地方，而且本机路径也走它）
- **`cloudcli_reset` 保留 `remotes` 的改动**（破坏性操作的语义变了）
- **`pid_alive` 的 Windows 实现**（唯一改动跨平台行为的地方，而 mac 上测不出红）
- **远程条目的 origin 与 label 生成**（撞 label 与错配 origin 都不报错，只表现为「打开了但不对」）

报出的问题**逐条核实**——不照单收也不照单驳。核实方式是跑命令或读代码，不是再问一个 agent。批次 2 的 reviewer 报了 1 Critical + 3 Important，核实后全部成立。

---

## 自审记录

**Spec A 覆盖（本批次声明范围内）**：§5.4 远程服务器列表 → Task 2（后端）+ Task 4（卡片）+ Task 5（入口下拉）；§3.4 远程机存密码也要免登录 → Task 1（存储）+ Task 3（注入）；§5.5 凭据存储 → Task 1（schema + 0600）；§3.7 访问范围 → 远程卡片的说明文案（Task 4 Step 5），**本机侧批次 1 已做**；§3.9 Windows 首发 → Task 6 + Task 7；§7.2 四条 → Task 7 Step 1-4 一一对应；§7.1 遗留 → Task 8。

**Spec A 至此全部覆盖**，四批合计：§5.1 卡片一二三四（批次 1、2）、§5.2 入口（批次 3 + 本批次下拉）、§5.3 webview（批次 3 + 本批次按 target）、§5.4（本批次）、§5.5（批次 1 + 本批次扩 schema）、§5.6 Rust 命令（四批累加）、§5.7 前端文件（四批累加）、§5.8 可写说明（批次 3）、§7.1（本批次 Task 8）、§7.2（本批次 Task 7）、§8 验证（四批累加，本批次 Task 9 收口）。

**与 Spec A 的四处偏差：**

1. **远程条目保存不做 login 校验**（偏离约束②）。理由与补偿见 Global Constraints 与 Task 2 Step 4。这是本批次唯一一处偏离既有「不可回退约束」的地方，必须进 AGENTS.md 说明边界。
2. **远程条目的禁用说明是一句话，不是四个灰按钮。** §5.4 原文要求「禁用并说明原因，而不是隐藏」，本计划判定「那四个动作本就不在远程卡片里」——它们属于本机卡片二三四。四个点不动的按钮比一句话更让人困惑，且会把远程卡片撑到和本机面板一样长。这是对「禁用而非隐藏」规矩的**解释**而非违反：被禁用的是动作的可用性，表达方式是说明文字。
3. **`cloudcli_reset` 的语义缩小了**（原来删整个凭据文件，现在只清本机三字段）。Spec A §5.1 卡片四写的是「清本地凭据」，在只有本机时两者等价；远程条目进来后必须区分。
4. **§3.10「首次合入即交齐全部证据」继续偏差**。沿用前三批的声明：用户在 2026-10-25 明确要求分批，用户指示优先于设计文档的流程约束。**但本批次是最后一批，§7.1 与 §7.2 的证据在此补齐，偏差到此结束。**

**本批次最大的两个未知：**

1. **WebView2 是否真的把注入脚本送进了每个 iframe。** 上游源码已核实（wry 的 Windows 侧 `add_script_to_execute_on_document_created` 不接收 `for_main_frame_only`），但「守卫在 iframe 里仍然成立」是推理——iframe 的 `window.location.origin` 应该是 iframe 自己的 origin。Task 7 Step 4 第 4 条是唯一的验证。**有值就是真漏洞**，补救方向已写在那一步里（改成 `window.top === window` 守卫），但要先确认 CloudCLI 有没有同源 iframe 依赖 token。
2. **N 个 webview 并存对终端的影响。** 批次 3 的 §7.1 实测（Task 8 Step 2-3）是单窗口下做的，远程列表让「同时开本机 + 两三台远程」成为常态。Task 8 第 12 条补这一条，但它的基线来自 Step 3 的 sample，所以两者有顺序依赖。

**不在本批次范围内但发现的三件事**（记录备查，不顺手做）：

- **`happy.rs:51` 的 `pid_alive` 是同一份缺陷**（Windows 上恒 true）。happy 入口下线（`HAPPY_ENABLED=false`）所以不是现存 bug；改它要连带验 happy daemon 的状态显示，而那条路径整个关着，验不了。
- **`cloudcli_save_config`（`mod.rs:351`）的错误串还是中文句子**（`"用户名与密码不能为空"`），不是 i18n key。批次 3 改了 `fetch_token` 的同类问题，这个漏了。它只在「保存配置」路径冒泡，而那个路径现在由 `cloudcli_verify_and_save_credentials` 顶替（后者返回 `"cloudcli.credentials.empty"`），所以是半死代码。**不顺手改**——`cloudcli_save_config` 仍注册着、仍可能被调到，改它要先确认谁在用。
- **`IconButton` 整个组件用 `style={{}}` + `useState` 管 hover**（批次 3 已记）。本批次 Task 5 继续复用它（不复用会多出一个视觉不一致的按钮），**不重写**。

**Tier**：`.aib-session-state.json` 记的是 `tier: 2`（批次 3 写的）。本批次规模更大（9 个 task、跨前后端 + 跨平台 + 两份实测证据），按 Tier 3 的详细度写，但仍保持「锁行为不锁实现」——计划里的代码块全是测试断言与接口签名，实现路径只给约束与理由。

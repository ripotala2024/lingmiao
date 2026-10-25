# CloudCLI 设置面板 · 批次 1（认证 + 服务）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在灵妙设置对话框里新增 CloudCLI 面板，让用户无需手写配置文件就能接入已有的 CloudCLI 账号（或新注册、或清空重置），并查看与启停本机服务。

**Architecture:** `AppSettingsDialog` 的 agents 分区加一项，照 `HappyPanel.tsx`（339 行，四卡片 + `Promise.allSettled` 并行探测）的形状实现，卡片拆子组件守 400 行上限。Rust 侧扩充已有的 `cloudcli.rs`（521 行，已含凭据读写与 login），新增注册态探测、注册、凭据校验保存、api key 签发、清空重置、服务发现与启停。

**Tech Stack:** React 19 + TypeScript + Radix + lucide-react（前端）· Tauri 2 + Rust + reqwest 0.13（后端）· Vitest · `cargo +stable test`

**Spec:** `docs/superpowers/specs/2026-10-24-cloudcli-settings-design.md`（Spec A）

**批次定位：** Spec A 共四批，本计划是第 1 批。后续批次开新会话做：
- 批次 2 — 卡片一 Node 环境 + 卡片二 CloudCLI 安装/更新 + §3.5 三层降级
- 批次 3 — §5.2 右栏入口 + §5.3 webview + token 注入 + §7.1 sample 对照
- 批次 4 — §5.4 远程服务器列表 + §3.9 Windows 全链路实测

本批次是其余三批的宿主：面板骨架、导航入口、凭据与 JWT 都在这里落地。

---

## Global Constraints

- **不碰已落地的会话切换功能**。`handed_off` 状态、`useHandoffReconciliation`、`hand_off_task`、`release_plan` 全部保持现状。本批次只新增，不改那条链路的行为。
- **端点契约（已在 1.37.5.4 上核实）**：
  - `GET /api/auth/status` —— **免认证**，返回 `{ needsSetup: bool, isAuthenticated: false }`
  - `POST /api/auth/register` —— 免认证，`{username, password}`，返回 `{success, user, token}`。已有用户时 **403 `AUTH_USER_ALREADY_CONFIGURED`**；用户名 <3 或密码 <6 字符时 400 `AUTH_CREDENTIALS_TOO_SHORT`
  - `POST /api/auth/login` —— 免认证，返回 `{success, user, token}`；凭据错 401 `AUTH_INVALID_CREDENTIALS`
  - `POST /api/settings/api-keys` —— **需 JWT**，body `{keyName}`
  - `GET /health` —— 免认证，返回 `{status, timestamp, installMode, version}`
  - 其余 `/api/*` 全部走 `authenticateToken`（Bearer JWT）
- **登录字段名必须是 `username`**（Spec A §4：填 email 值也认，但字段名用 `email` 会失败）。
- **`/api/providers` 等响应包 `{success, data}` 信封**，但 **`/api/auth/*` 不包**（直接返回 `{success, user, token}`）—— 两种形状，别混。
- **凭据存 `~/.lingmiao/cloudcli.json`，权限 0600**，含明文密码。**绝不**放进 `settings.json`。JWT 只在内存缓存，不落盘。
- **凭据与 api key 的值绝不回传给前端明文展示以外的任何路径**，日志里不打印密码与 token。
- **清空重置必须先备份 `~/.cloudcli/auth.db`** 到带时间戳的文件再删。它名为 auth 实际含 24256 条会话索引 + 75 个项目 + JWT secret（`app_config`）+ api keys + 偏好 + vapid keys。
- **服务启停**：只停灵妙自己起的进程。`local-server.json` 的 `pid` 不是本进程的子进程 → 只读展示、不给停止按钮（Spec A §3.8）。
- **启动服务必须注入 `CLAUDE_CLI_PATH`**（Spec A §5.1 卡片三）：claude 走原生安装在 `~/.local/bin/claude`，PATH 不一定命中；不注入的失败态是「服务起来了但 web 里点不动 claude」，极难诊断。复用 `app_settings.claude_path`。
- **禁止 `style={{}}` 行内样式**，样式进 `src/styles/`（本批次用 `panels.ts`）。
- **新 Tauri 命令必须在 `lib.rs::invoke_handler!` 注册**；进程启动 / 文件 I/O / 网络必须包 `spawn_blocking`，子进程带 `kill_on_drop(true)` + `timeout`。
- **Mutex 用 `parking_lot::Mutex`，不裸 `.unwrap()`**。
- **i18n 双语对称**（`src/test/i18n-keys.test.ts` 断言 key 集合相同）。
- **单组件文件 ≤ 400 行**，卡片拆进 `src/components/app-settings/cloudcli/`。
- **Rust 测试用 `cargo +stable test`**。
- **回归**：`pnpm build` / `pnpm test` / `pnpm lint` / `cargo +stable test`。

## Review Focus

本批次最可能咬到用户的五类输入，每条的测试挂在拥有那段代码的 task：

1. **服务没跑时打开面板**（Task 2）—— 所有探测必须各自降级显示「未运行 / 未知」，不能一个失败就整个面板空白或抛错。服务没跑是常态。
2. **手填的凭据是错的**（Task 3）—— 必须 login 校验**成功后**才写盘。先写盘再校验会让一个错密码永久留在配置里，且下次对账静默 401。
3. **已注册时点「一键注册」**（Task 3）—— CloudCLI 返回 403，必须翻译成「已注册，请改用手填或清空重置」，而不是把英文原文抛给用户。
4. **清空重置时服务正在跑**（Task 4）—— 必须先停服务再删库。SQLite 被占用时删文件在 macOS 上会成功但进程仍持有旧 fd，表现为「重置后服务还在用老账号」。
5. **外部启动的服务**（Task 2）—— pid 非本进程子进程时不能给停止按钮，否则会杀掉用户自己在终端起的服务。

---

## File Structure

| 文件 | 责任 |
| --- | --- |
| `src-tauri/src/cloudcli.rs` | 扩充：注册态探测、注册、凭据校验保存、api key、清空重置、服务发现与启停。**已有 521 行**，新增部分若使文件超 700 行则拆 `cloudcli/` 子模块 |
| `src-tauri/src/lib.rs` | 新命令注册 |
| `src/components/app-settings/cloudcli/CloudCliPanel.tsx` | **新建。** 面板主体：`Promise.allSettled` 并行探测 + 两张卡片编排 |
| `src/components/app-settings/cloudcli/ServiceCard.tsx` | **新建。** 卡片三：服务状态、端口、绑定地址与安全提示、局域网地址、启停 |
| `src/components/app-settings/cloudcli/AccountCard.tsx` | **新建。** 卡片四：注册态、手填接入、一键注册、api key、清空重置 |
| `src/components/app-settings/cloudcli/types.ts` | **新建。** 与 Rust 结构对应的 TS 类型 + 纯判定函数（可测） |
| `src/components/AppSettingsDialog.tsx` | `NAV_ITEMS` 加项（`:46-73`）+ 渲染分支 |
| `src/featureFlags.ts` | `CLOUDCLI_ENABLED` 开关（沿用 `HAPPY_ENABLED` 下线模式） |
| `src/styles/panels.ts` | 卡片样式 |
| `src/i18n.tsx` | en/zh 文案 |

---

## Task 1: 认证与服务的 Rust 命令

**Files:**
- Modify: `src-tauri/src/cloudcli.rs`
- Modify: `src-tauri/src/lib.rs`
- Test: `src-tauri/src/cloudcli.rs` 的 `#[cfg(test)] mod tests`

**Interfaces:**
- Consumes: 已有的 `load_config` / `save_config_to_disk` / `resolve_base_url` / `fetch_token` / `validate_session_id`
- Produces（Tauri 命令）:
  - `cloudcli_auth_status() -> Result<CloudCliAuthStatus, String>` —— `{ reachable: bool, needsSetup: Option<bool>, credentialsSaved: bool, loginOk: Option<bool> }`。服务不可达时 `reachable=false` 且其余为 `None`，**不报错**
  - `cloudcli_register(username: String, password: String) -> Result<(), String>` —— 注册成功后自动存凭据
  - `cloudcli_verify_and_save_credentials(base_url: String, username: String, password: String) -> Result<(), String>` —— **先 login 校验，成功才写盘**
  - `cloudcli_create_api_key(key_name: String) -> Result<String, String>` —— 返回 key 明文（CloudCLI 只在创建时给一次）
  - `cloudcli_service_status() -> Result<CloudCliServiceStatus, String>` —— `{ running: bool, pid: Option<u32>, host, port, url, lanUrls: Vec<String>, ownedByUs: bool, version: Option<String> }`
  - `cloudcli_start_service(port: Option<u16>) -> Result<(), String>`
  - `cloudcli_stop_service() -> Result<(), String>` —— 仅当 `ownedByUs`
  - `cloudcli_reset(backup: bool) -> Result<String, String>` —— 返回备份文件路径
- Produces（纯函数，供测试与前端语义对齐）:
  - `fn classify_register_error(status: u16, body: &str) -> &'static str` —— HTTP 状态 → i18n key
  - `fn lan_urls(host: &str, port: u16) -> Vec<String>` —— 绑 `0.0.0.0` 时枚举局域网地址
  - `fn backup_path_for(db: &Path, now_ms: i64) -> PathBuf`

- [ ] **Step 1: 写失败测试**

```rust
    #[test]
    fn register_error_403_tells_user_to_hand_fill_or_reset() {
        // CloudCLI 单用户硬锁。把英文原文抛给用户没用——要告诉他出路是什么。
        assert_eq!(
            classify_register_error(403, r#"{"code":"AUTH_USER_ALREADY_CONFIGURED"}"#),
            "cloudcli.register.alreadyConfigured"
        );
    }

    #[test]
    fn register_error_400_explains_length_rule() {
        // 服务端规则：用户名 >=3，密码 >=6
        assert_eq!(
            classify_register_error(400, r#"{"code":"AUTH_CREDENTIALS_TOO_SHORT"}"#),
            "cloudcli.register.tooShort"
        );
    }

    #[test]
    fn login_failure_is_distinct_from_unreachable() {
        // 「密码错」与「服务没开」对用户是两件完全不同的事，不能都显示成「连接失败」
        assert_eq!(classify_login_error(Some(401)), "cloudcli.login.badCredentials");
        assert_eq!(classify_login_error(None), "cloudcli.login.unreachable");
    }

    #[test]
    fn lan_urls_only_listed_when_bound_to_all_interfaces() {
        // 绑 127.0.0.1 时给局域网地址是误导——手机连不上
        assert!(lan_urls("127.0.0.1", 3001).is_empty());
        assert!(lan_urls("localhost", 3001).is_empty());
        // 绑 0.0.0.0 时至少给出一条可用地址（本机必有网卡）
        for url in lan_urls("0.0.0.0", 3001) {
            assert!(url.starts_with("http://"), "got {url}");
            assert!(url.ends_with(":3001"), "got {url}");
            assert!(!url.contains("0.0.0.0"), "必须换成真实网卡地址，got {url}");
            assert!(!url.contains("127.0.0.1"), "回环地址对手机没用，got {url}");
        }
    }

    #[test]
    fn backup_path_keeps_original_and_adds_timestamp() {
        // 重置是不可逆操作，备份名不能撞已有备份
        let p = backup_path_for(Path::new("/h/.cloudcli/auth.db"), 1792900000000);
        assert!(p.to_string_lossy().contains("auth.db"));
        assert!(p.to_string_lossy().contains("1792900000000"));
        assert_ne!(p, Path::new("/h/.cloudcli/auth.db"));
    }

    #[test]
    fn service_not_running_is_a_status_not_an_error() {
        // 服务没跑是常态（Review Focus 1）。面板要能显示「未运行」而非整个报错。
        let st = service_status_from_marker(None, 0);
        assert!(!st.running);
        assert!(!st.owned_by_us);
        assert!(st.pid.is_none());
    }

    #[test]
    fn external_service_is_not_ours_to_stop() {
        // Review Focus 5 + Spec A §3.8：停别人的进程属于越界
        let marker = LocalServerMarker {
            pid: Some(99999), host: Some("0.0.0.0".into()), port: Some(3001),
            url: Some("http://localhost:3001".into()),
        };
        // 我们记录的子进程 pid 是 12345，marker 里是 99999 → 不是我们的
        let st = service_status_from_marker(Some(marker), 12345);
        assert!(st.running);
        assert!(!st.owned_by_us, "外部启动的服务不能给停止按钮");
    }
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd src-tauri && cargo +stable test cloudcli`
Expected: FAIL —— `classify_register_error` / `lan_urls` / `backup_path_for` / `service_status_from_marker` 未定义

- [ ] **Step 3: 实现纯函数与结构体**

签名见 Interfaces。`LocalServerMarker` 扩充为含 `pid` / `host` / `port` / `url`（现有只读了 `url`）。`service_status_from_marker(marker, our_child_pid)` 判定 `running`（marker 存在且 pid 活着）与 `owned_by_us`（pid == 我们记录的子进程 pid）。

`lan_urls`：仅当 host 是 `0.0.0.0` / `::` 时枚举非回环 IPv4 网卡地址。用 `std::net` + 平台 API 或读 `ifconfig`/`ipconfig` 输出均可，但**必须包 `spawn_blocking`** 若走子进程。

- [ ] **Step 4: 实现七个 Tauri 命令**

关键行为（不是实现细节，是契约）：

- **`cloudcli_auth_status` 永不因服务不可达而 `Err`**：`reachable=false` + 其余 `None`。`credentialsSaved` 只看本地文件，不需要服务。`loginOk` 仅在既可达又有凭据时才尝试。
- **`cloudcli_verify_and_save_credentials` 顺序硬要求**：`POST /api/auth/login` 成功 → 才 `save_config_to_disk` → 才清 JWT 缓存。顺序反了会把错密码永久写进配置（Review Focus 2）。
- **`cloudcli_register` 成功后自动存凭据**，并清 JWT 缓存。403 / 400 走 `classify_register_error` 返回 i18n key 作为错误串。
- **`cloudcli_stop_service` 必须先查 `owned_by_us`**，否则返回 `Err`，不杀进程。
- **`cloudcli_reset` 顺序硬要求**（Review Focus 4）：若服务在跑且是我们的 → 先停并**等进程真的退出**（轮询 pid，上限 10s）→ 备份 `auth.db` → 删 → 删本地 `cloudcli.json` → 清 JWT 缓存。服务不是我们的 → 返回 `Err` 要求用户先手动停。
- **`cloudcli_start_service`**：spawn `cloudcli --port <port>`，注入 `CLAUDE_CLI_PATH`（取 `app_settings.claude_path`，空则回退探测）。记录子进程 pid 到进程内状态供 `owned_by_us` 判定。`kill_on_drop(true)`。服务跟随灵妙生命周期（Spec A §3.8），不 detach。
- **`cloudcli_create_api_key`** 需 JWT，复用已有的 `authed_request`。

- [ ] **Step 5: 注册到 `lib.rs`**

七个命令加进 `invoke_handler!`，紧跟已有的 `cloudcli::*` 之后。

- [ ] **Step 6: 运行测试与构建**

Run: `cd src-tauri && cargo +stable test cloudcli && cargo +stable build`
Expected: PASS，零警告

- [ ] **Step 7: 对真服务手动联调**

`cloudcli --port 3001` 起服务后：`cloudcli_auth_status` 应报 `reachable=true, needsSetup=false`（本机已注册）；停掉服务后应报 `reachable=false` 且**不报错**。`cloudcli_service_status` 对外部启动的服务应报 `running=true, ownedByUs=false`。

- [ ] **Step 8: Commit**

```bash
git add src-tauri/src/cloudcli.rs src-tauri/src/lib.rs
git commit -m "feat(settings): add CloudCLI auth and service commands"
```

---

## Task 2: 服务状态卡片

**Files:**
- Create: `src/components/app-settings/cloudcli/types.ts`
- Create: `src/components/app-settings/cloudcli/ServiceCard.tsx`
- Modify: `src/styles/panels.ts`、`src/i18n.tsx`
- Test: `src/test/cloudcli-service-card.test.tsx`

**Interfaces:**
- Consumes: Task 1 的 `cloudcli_service_status` / `cloudcli_start_service` / `cloudcli_stop_service`
- Produces:
  - `types.ts`: `CloudCliServiceStatus` / `CloudCliAuthStatus` 接口 + `canStopService(status): boolean` + `serviceStateLabelKey(status): string`
  - `ServiceCard({ status, busy, onStart, onStop, onRefresh })`

- [ ] **Step 1: 写失败测试**

```tsx
describe("服务状态卡片", () => {
  it("服务没跑时显示未运行与启动按钮，不显示错误", () => {
    // Review Focus 1：服务没跑是常态
  });

  it("外部启动的服务：显示运行中但不给停止按钮，并说明原因", () => {
    // Review Focus 5
    expect(canStopService({ running: true, ownedByUs: false, ... })).toBe(false);
  });

  it("我们起的服务：给停止按钮", () => {
    expect(canStopService({ running: true, ownedByUs: true, ... })).toBe(true);
  });

  it("绑 0.0.0.0 时显示局域网地址与安全警示", () => {
    // Spec A §3.7/§5.1：必须警示「局域网内任何设备都能读到你全部项目的会话历史」
  });

  it("绑 127.0.0.1 时不显示局域网地址（手机连不上，给了是误导）", () => {});

  it("不使用 hardcode 颜色的行内样式", () => {});
});

describe("安全警示文案", () => {
  it("中英文案都说明了能读到全部项目的会话历史", () => {
    expect(translations.zh["cloudcli.service.lanWarning"]).toMatch(/会话历史|对话/);
    expect(translations.en["cloudcli.service.lanWarning"]).toMatch(/session history|conversation/i);
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run src/test/cloudcli-service-card.test.tsx`
Expected: FAIL —— 模块不存在

- [ ] **Step 3: 实现 `types.ts` 的纯判定**

`canStopService`：`running && ownedByUs`。`serviceStateLabelKey`：三态 `running` / `runningExternal` / `stopped`。

- [ ] **Step 4: 实现 `ServiceCard`**

照 `HappyPanel.tsx` 的卡片形状。必须含：运行状态 + 端口 + 绑定地址 + 局域网地址列表（可复制）+ 安全警示（绑 `0.0.0.0` 时显眼呈现，**目的是让用户知情而非劝其绑回环**，Spec A §3.7）+ 启停按钮 + 刷新。外部服务时停止按钮禁用并用 `title` 说明。

- [ ] **Step 5: 运行测试**

Run: `pnpm vitest run src/test/cloudcli-service-card.test.tsx src/test/i18n-keys.test.ts && pnpm build`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add src/components/app-settings/cloudcli/ src/styles/panels.ts src/i18n.tsx src/test/cloudcli-service-card.test.tsx
git commit -m "feat(settings): add CloudCLI service status card"
```

---

## Task 3: 账号与凭据卡片

**Files:**
- Create: `src/components/app-settings/cloudcli/AccountCard.tsx`
- Modify: `src/components/app-settings/cloudcli/types.ts`、`src/i18n.tsx`、`src/styles/panels.ts`
- Test: `src/test/cloudcli-account-card.test.tsx`

**Interfaces:**
- Consumes: Task 1 的 `cloudcli_auth_status` / `cloudcli_register` / `cloudcli_verify_and_save_credentials` / `cloudcli_create_api_key`
- Produces:
  - `types.ts` 追加：`accountActionAvailability(status): { canRegister, canHandFill, canCreateApiKey, canReset }`
  - `AccountCard({ status, busy, onRegister, onHandFill, onCreateApiKey, onReset, onRefresh })`
  - 强密码生成 `generateStrongPassword(): string`

- [ ] **Step 1: 写失败测试**

```tsx
describe("账号卡片的动作可用性", () => {
  it("未注册 → 可一键注册，不可手填（没账号可填）", () => {
    const a = accountActionAvailability({ reachable: true, needsSetup: true, credentialsSaved: false, loginOk: null });
    expect(a.canRegister).toBe(true);
  });

  it("已注册但灵妙没凭据 → 这正是用户卡住的中间态：必须可手填", () => {
    // Spec A §5.1 卡片四明文要求。唯一的替代出路是清空重置，那会毁掉已有账号与会话索引。
    const a = accountActionAvailability({ reachable: true, needsSetup: false, credentialsSaved: false, loginOk: null });
    expect(a.canHandFill).toBe(true);
    expect(a.canRegister).toBe(false);
    expect(a.canReset).toBe(true);
  });

  it("已注册且凭据可用 → 可签发 api key", () => {
    const a = accountActionAvailability({ reachable: true, needsSetup: false, credentialsSaved: true, loginOk: true });
    expect(a.canCreateApiKey).toBe(true);
  });

  it("服务不可达 → 除手填外全部禁用（它们都要打服务）", () => {
    const a = accountActionAvailability({ reachable: false, needsSetup: null, credentialsSaved: false, loginOk: null });
    expect(a.canRegister).toBe(false);
    expect(a.canCreateApiKey).toBe(false);
  });
});

describe("强密码生成", () => {
  it("满足服务端规则（>=6）且实际远超", () => {
    expect(generateStrongPassword().length).toBeGreaterThanOrEqual(20);
  });
  it("每次不同", () => {
    expect(generateStrongPassword()).not.toBe(generateStrongPassword());
  });
});

describe("手填凭据", () => {
  it("校验失败时不写盘——错密码留在配置里会让后续静默 401", () => {
    // Review Focus 2。断言 invoke 的是 verify_and_save（后端保证顺序），不是先 save
  });
  it("空用户名或空密码时提交按钮禁用", () => {});
  it("密码输入框是 type=password", () => {});
});

describe("清空重置", () => {
  it("必须二次确认，且文案说清丢什么、不丢什么", () => {
    expect(translations.zh["cloudcli.reset.warning"]).toMatch(/会话索引|项目/);
    expect(translations.zh["cloudcli.reset.warning"]).toMatch(/transcript|不受影响|不会丢/);
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run src/test/cloudcli-account-card.test.tsx`
Expected: FAIL

- [ ] **Step 3: 实现 `accountActionAvailability` 与 `generateStrongPassword`**

可用性表：

| reachable | needsSetup | credentialsSaved | canRegister | canHandFill | canCreateApiKey | canReset |
| --- | --- | --- | --- | --- | --- | --- |
| false | — | — | false | **true** | false | false |
| true | true | — | **true** | false | false | false |
| true | false | false | false | **true** | false | **true** |
| true | false | true | false | true | **true** | **true** |

手填在服务不可达时仍允许：用户可能先配好凭据再起服务。`canReset` 要求服务可达（重置流程要先停服务）。

`generateStrongPassword`：用 `crypto.getRandomValues`，长度 ≥20，混合大小写数字符号。

- [ ] **Step 4: 实现 `AccountCard`**

四个动作：一键注册（显示生成的密码，可复制，提示「请自行保存」）、手填接入（用户名 + 密码 + 可选 baseUrl，提交走 `cloudcli_verify_and_save_credentials`）、签发 api key（显示一次，可复制，附能力边界说明 —— 实测 `ck_` key 对 `/api/providers/*` 与 WS 一律 401，只对 `POST /api/agent` 有效）、清空重置（Radix Dialog 二次确认 + 代价说明 + 强制备份）。

- [ ] **Step 5: 运行测试**

Run: `pnpm vitest run src/test/cloudcli-account-card.test.tsx src/test/i18n-keys.test.ts && pnpm build && pnpm lint`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add src/components/app-settings/cloudcli/ src/i18n.tsx src/styles/panels.ts src/test/cloudcli-account-card.test.tsx
git commit -m "feat(settings): add CloudCLI account and credentials card"
```

---

## Task 4: 面板编排与导航接入

**Files:**
- Create: `src/components/app-settings/cloudcli/CloudCliPanel.tsx`
- Modify: `src/components/AppSettingsDialog.tsx`、`src/featureFlags.ts`、`src/i18n.tsx`
- Test: `src/test/cloudcli-panel.test.tsx`

**Interfaces:**
- Consumes: Task 2 的 `ServiceCard`、Task 3 的 `AccountCard`、Task 1 的全部命令
- Produces: `CloudCliPanel()`；`visibleNavItems` 新增 `cloudcli` 项（受 `CLOUDCLI_ENABLED` 门控）

- [ ] **Step 1: 写失败测试**

```tsx
describe("CloudCLI 面板", () => {
  it("打开时并行探测，单个探测失败不影响其他卡片", () => {
    // Review Focus 1：Promise.allSettled，不是 Promise.all
  });

  it("探测全失败时仍渲染两张卡片的降级态，不白屏", () => {});

  it("动作完成后自动刷新状态（注册/手填/启停/重置）", () => {});

  it("重置流程在服务外部启动时给出明确拒绝而非静默失败", () => {
    // Review Focus 4 的前置：我们停不了别人的服务
  });
});

describe("设置导航", () => {
  it("开关关闭时导航无 cloudcli 项", () => {
    expect(visibleNavItems(false, false).map((i) => i.key)).not.toContain("cloudcli");
  });
  it("开关开启时导航有 cloudcli 项", () => {
    expect(visibleNavItems(false, true).map((i) => i.key)).toContain("cloudcli");
  });
  // 断言与常量联动而非锁死当前值——沿用 happy-hidden.test.tsx 的做法，
  // 否则将来改开关的那个 PR 会在 CI 里红。
  it("默认跟随 CLOUDCLI_ENABLED", () => {
    expect(visibleNavItems().map((i) => i.key).includes("cloudcli")).toBe(CLOUDCLI_ENABLED);
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run src/test/cloudcli-panel.test.tsx`
Expected: FAIL

- [ ] **Step 3: 实现 `CloudCliPanel`**

照 `HappyPanel.tsx:33-53` 的 `refresh` 写法：一次 `Promise.allSettled` 并行取 `cloudcli_auth_status` + `cloudcli_service_status`，各自 `fulfilled` 才 set。每个动作完成后调 `refresh()`。

- [ ] **Step 4: 接入导航**

`featureFlags.ts` 加 `CLOUDCLI_ENABLED = true`（本批次就要可用，不是下线态）。`AppSettingsDialog.tsx` 的 `NAV_ITEMS` 加 `{ key: "cloudcli", labelKey: "appSettings.cloudcli", section: "agents" }`，`visibleNavItems` 扩成双参数（happyEnabled, cloudcliEnabled），渲染分支加 `CloudCliPanel`。

注意 `visibleNavItems` 已有一个调用方在 `src/test/happy-hidden.test.tsx`，改签名要保持它仍绿（给默认值）。

- [ ] **Step 5: 运行全量测试**

Run: `pnpm test && pnpm build && pnpm lint`
Expected: PASS（含既有的 `happy-hidden.test.tsx`）

- [ ] **Step 6: Commit**

```bash
git add src/components/app-settings/cloudcli/CloudCliPanel.tsx src/components/AppSettingsDialog.tsx src/featureFlags.ts src/i18n.tsx src/test/cloudcli-panel.test.tsx
git commit -m "feat(settings): add CloudCLI settings panel and nav entry"
```

---

## Task 5: 真机验收与文档

**Files:**
- Modify: `CHANGELOG.md`、`AGENTS.md`

- [ ] **Step 1: 完整回归**

Run: `pnpm build && pnpm test && pnpm lint && cd src-tauri && cargo +stable test`
Expected: 全绿

- [ ] **Step 2: 真机走四条路径（需用户在桌面会话启动 GUI）**

1. **手填已有账号**（本机当前状态：已注册、灵妙无凭据）→ 填 `popofish2024@gmail.com` + 密码 → 校验通过 → 凭据落盘 0600 → 卡片显示「已接入」。**这条是本批次的核心交付**。
2. **外部启动的服务** → 先用终端 `cloudcli --port 3001` → 面板应显示「运行中（外部启动）」且停止按钮禁用。
3. **服务启停** → 停掉外部服务 → 从面板启动 → 确认 `CLAUDE_CLI_PATH` 注入生效（web 端能真正起 claude，不注入的失败态是「服务正常但点不动」）→ 从面板停止。
4. **签发 api key** → 确认显示一次且可复制。

**清空重置不在本轮实操验收** —— 它会毁掉本机 24256 条会话索引。单独在一个临时 `DATABASE_PATH` 上验证，或由用户决定何时真跑。

- [ ] **Step 3: UI 截图**

按 AGENTS.md：暗色 + 亮色各一张，覆盖两张卡片的默认 / 加载中 / 已就绪 / 错误 / 禁用（外部服务）态。

- [ ] **Step 4: 写文档**

`CHANGELOG.md` 按仓库风格（顶部追加、中文、写清根因与取舍）。必须写到：为什么手填入口是必须的（单用户硬锁 + 中间态）、为什么校验后才写盘、为什么外部服务不给停止按钮、`CLAUDE_CLI_PATH` 注入解决的是哪个难诊断失败态、清空重置的代价边界。

`AGENTS.md` 的 `cloudcli.rs` 模块表一行补充新增命令。

- [ ] **Step 5: Commit**

```bash
git add CHANGELOG.md AGENTS.md
git commit -m "docs: record CloudCLI settings panel batch 1"
```

---

## 自审记录

**Spec A 覆盖（本批次声明范围内）**：§5.1 卡片三 → Task 2；§5.1 卡片四全部四个动作 → Task 1 + Task 3；§5.5 凭据存储 → 已在前序工作落地，Task 1 复用；§5.6 的认证与服务发现部分 → Task 1；§5.7 的面板与导航 → Task 4；§3.6「状态面板非一次性向导」→ Task 4 的 refresh 设计；§3.8「服务跟随生命周期 + 外部服务只读」→ Task 1 + Task 2。

**明确推迟到后续批次**（本计划不覆盖，不是遗漏）：§5.1 卡片一/卡片二（Node 与安装管理）→ 批次 2；§3.5 三层降级 → 批次 2；§5.2 右栏入口、§5.3 webview 与 token 注入、§7.1 sample 对照 → 批次 3；§5.4 远程列表、§3.9 Windows 实测 → 批次 4。

**与 Spec A 的一处偏差**：§3.10 要求「首次合入即交齐全部证据，不接受分批」。本计划**违反这一条**，因为用户在 2026-10-25 明确指示分批（「这些任务一个计划肯定做不完的，你分成几个批次来做」）。用户的指示优先于设计文档的流程约束。后果是：批次 1 合入时 §8 的验收证据只覆盖本批次范围，Windows 与 sample 对照留到批次 3/4。这一条必须写进 CHANGELOG，避免将来被误读成「验收漏了」。

**未覆盖的 Spec A 实测项**：§7.1 终端性能（批次 3，本批次不引入 webview 所以不触发）、§7.2 Windows（批次 4）、§7.3 WS 库选择（本设计不实现 WS，不适用）。

# common_configs 每日首次自动刷新 + acemcp 凭证热重启

- **日期**：2026-06-15
- **范围**：nezha（当前项目），不涉及 aib 插件
- **状态**：设计已确认，待写实现计划

## 1. 背景与问题

nezha 的「代码索引」面板依赖 acemcp（`acemcp-node`）的本地 web 实例（固定端口 `34988`，`http://127.0.0.1:34988`）。acemcp 的索引数据上传到远端，鉴权依赖 `BASE_URL` + `TOKEN`，来源链路：

```
~/.lingmiao/common_configs.json   (acemcp.baseUrl / acemcp.token，远端拉取的缓存)
        │  (ensure_acemcp_running 启动 acemcp 时读取并覆盖写)
        ▼
~/.acemcp/settings.toml           (acemcp 进程实际读取的配置)
```

### 现状缺陷

`~/.lingmiao/common_configs.json` 的唯一写入点是 `fetch_common_configs(serial)`（`common_config.rs:172`），而它的唯一触发点是「灵妙设置」页的「验证」按钮（`LingmiaoSettingsPanel.tsx:58`）。即：

- 无定时刷新、无启动时自动拉取、无过期检测，纯手动触发。
- 远端 `token`/`baseUrl` 轮换后，本地不感知，会因鉴权失败报错（`Failed to connect to API`），需手动重新「验证」。
- 即便重新「验证」更新了 `common_configs.json`，正在运行的 acemcp 进程仍读旧 `settings.toml`，新凭证不生效，须重启 34988 进程。

### 目标

每天首次打开 app 时自动刷新一次 `common_configs.json`；若 acemcp 凭证发生变化且 acemcp 正在运行，热重启 acemcp 进程使新凭证立即生效。

## 2. 触发与「每天首次」判定

- **触发时机**：`lib.rs` 的 `setup` 块新增一个后台线程，沿用现有「失败不阻塞启动 + `std::thread::spawn`」模式（参照 hook 安装、login shell 预热）。
- **「每天首次」判定**：以 `common_configs.json` 的文件 mtime 为准，不引入新状态文件。
  - 文件不存在 或 mtime 不在「今天」（本地自然日）→ 需要刷新。
  - mtime 在今天 → 跳过。`fetch_common_configs` 写文件会更新 mtime，天然充当「今天已刷」标记。
- **前置边界**：`serial` 为空（用户尚未配置账号）→ 直接跳过，不刷新。

## 3. 刷新流程（含凭证热重启）

后台线程内顺序执行，全程「失败静默记日志、绝不阻塞启动、绝不弹错」：

1. `load_lingmiao_credentials()` 取 `serial`；为空则 return。
2. 读 `common_configs.json` 的 mtime；今天已刷新 → return。
3. **刷新前**读取当前 `acemcp.baseUrl` / `acemcp.token`（文件不存在则视为空）。
4. `fetch_common_configs(serial)` —— 拉取并覆盖写 `common_configs.json`。失败 → 记日志后 return，保留旧配置。
5. **刷新后**读取新的 `acemcp.baseUrl` / `acemcp.token`，与步骤 3 的旧值比对：
   - 无变化 → 结束，不重启正在运行的进程（避免每日无谓重启）。
   - 有变化 → 进入热重启（步骤 6）。
6. **热重启 acemcp**：仅当 `34988` 端口正在监听（`port_in_use(34988)`）时执行：
   - 用新凭证重写 `~/.acemcp/settings.toml`（复用 `write_acemcp_settings`）。
   - `kill_port(34988)` 杀掉旧进程（见第 4 节）。
   - 重新 `spawn_background("npx acemcp-node --web-port 34988")`（复用现有逻辑）。
   - 若 34988 本来未在运行 → 不主动起；保持现状，下次用户点开「代码索引」面板时 `ensure_acemcp_running` 会按需启动并自然读到新 `settings.toml`。

### 设计取舍

- 步骤 5「凭证未变不重启」：避免每天首开都打断正在使用的索引服务。
- 步骤 6「本来没跑就不起」：自动刷新不应额外拉起一个用户当前不需要的常驻进程；按需启动语义保持不变。

## 4. 新增进程终止能力

acemcp 由 `spawn_background`（`sh -c "npx acemcp-node ..."`）启动，**child handle 未被持有**（spawn 后即丢弃），现有 `kill_shell` 那套依赖持有 handle 的方式不适用。需新增按端口终止的能力。

`dev_tools.rs` 新增 `kill_port(port: u16)`，跨平台：

- **unix**：`lsof -ti tcp:<port> -sTCP:LISTEN` 取 PID → `kill`（可先 `TERM` 后兜底 `KILL`）。
- **windows**：`netstat -ano | findstr :<port>` 取 PID → `taskkill /F /PID <pid>`。
- 复用 `subprocess::configure_background_command`；用 `tokio::task::spawn_blocking` 包裹，不阻塞异步运行时。

## 5. 错误处理与测试

### 错误处理

每一步独立处理失败，`eprintln!` 记日志后 return，不影响 app 启动主流程。与现有 hook 安装、shell 预热同款「后台尽力而为」策略。网络/解密失败时保留旧 `common_configs.json`。

### 测试

- 纯函数单元测试：
  - 「mtime 是否今天」判定（构造不同 mtime 的临时文件）。
  - acemcp 凭证比对（baseUrl/token 是否变化）。
- `fetch_common_configs` 涉及网络与解密，沿用现有测试边界，不做集成测试。
- `kill_port` 的跨平台命令字符串构造可做单元断言；实际杀进程不做自动化测试。
- **注意**：`cargo` 命令须加 `+stable`（项目 nightly 默认会因 pathfinder_simd 编译报错）。

## 6. 涉及文件

| 文件 | 改动 |
|------|------|
| `src-tauri/src/lib.rs` | setup 块新增后台刷新线程 |
| `src-tauri/src/common_config.rs` | 新增「每日刷新」编排函数（判定 mtime、比对凭证、调用刷新） |
| `src-tauri/src/dev_tools.rs` | 新增 `kill_port`；复用 `write_acemcp_settings` / `spawn_background` / `port_in_use` 做热重启 |

## 7. 验收标准

1. 昨天刷新过、今天首次打开 app → `common_configs.json` mtime 更新为今天。
2. 今天已刷新、再次打开 app → 不重复拉取（mtime 不变）。
3. `serial` 未配置 → 启动正常，不刷新、不报错。
4. 网络不可用 → 启动正常，保留旧配置，仅日志告警。
5. 远端 token 轮换 + acemcp 正在运行 → 自动刷新后 34988 进程被重启，新 token 生效（索引/检索恢复正常）。
6. 远端 token 未变 → 正在运行的 acemcp 进程不被打断。
7. acemcp 未运行时自动刷新 → 不主动拉起进程；之后点开「代码索引」面板能用新凭证正常启动。

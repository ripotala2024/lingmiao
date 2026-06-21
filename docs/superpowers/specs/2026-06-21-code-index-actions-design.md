# 代码索引页面操作按钮 — 设计文档

- 日期：2026-06-21
- 范围：Tier 2（多命令 + 进程起停 + 文件删除，有回滚成本）
- 状态：设计已获用户批准，待出实施计划

## 1. 背景与现状

「代码索引」页面是 `ProjectPage` 中挂载的 `DevToolPanel`（`command="ensure_acemcp_running"`），本质是一个 iframe，指向 `http://127.0.0.1:34988`——由 `npx acemcp-node --web-port 34988` 启动的本地 web 服务。

后端 `src-tauri/src/dev_tools.rs` 已具备可复用零件：

| 现成函数 | 作用 |
|----------|------|
| `read_acemcp_credentials()` | 读 `~/.lingmiao/common_configs.json` 的 `acemcp.baseUrl/token` |
| `write_acemcp_settings(base_url, token)` | 写 `~/.acemcp/settings.toml` |
| `current_acemcp_credentials()` | 读当前凭证，缺失返回空串（刷新前后比对用） |
| `reload_acemcp_if_running(old, base, token)` | 凭证变且进程在跑则热重启 |
| `kill_port(port)` / `spawn_background(cmd)` / `wait_port(port, n)` | 重启三件套 |
| `ServiceStatus` | 服务状态返回结构 |

远程拉取相关（`src-tauri/src/common_config.rs`）：
- `load_lingmiao_credentials()` → 取 `serial`
- `fetch_common_configs(serial)` → 下载解密并更新 `common_configs.json`

本地索引数据落在 `~/.acemcp/data/`（`projects.json`、`failed_blobs.json`、`*.bak` 等）。配置文件 `settings.toml`、`daemon.json`、`log/` 在 `~/.acemcp/` 根目录下，**不在 `data/` 内**。

### 关于「重启 webdaemon」的澄清

实测活进程只有一个：`npm exec acemcp-node --web-port 34988`。`~/.acemcp/daemon.json` 记录的 45871 端口进程是 2025-11 的陈旧记录，进程已不存在，且整个 nezha 仓库对 `daemon.json`/45871 零引用。`acemcp-node` 进程内部自行 fork/管理 MCP daemon。因此 nezha 侧「重启服务」= 重启 34988 的 `acemcp-node` 一个进程即可，它会自行重新拉起内部 daemon。已与用户确认。

## 2. 目标

在「代码索引」页面增加三个操作按钮：

1. **刷新设置** — 先远程拉取 `common_configs.json`，再把 `acemcp` 配置刷写到 `~/.acemcp/settings.toml`；若服务在跑则热重启使新凭证生效。
2. **重启服务** — 重启 34988 的 `acemcp-node` 进程。
3. **清空索引** — 二次确认后，先停服务再删除 `~/.acemcp/data/` 下全部文件（保留目录本身，不碰同级配置），不自动重启，由用户重开页面触发重新索引。

## 3. 架构

采用「单一入口」方案（B）：抽出新组件 `CodeIndexPanel` 包裹原 `DevToolPanel`，上方按钮条 + 主体 iframe，体验接近原样。

```
RightToolbar (code-index 入口不变)
  └── ProjectPage 挂载点
        └── CodeIndexPanel (新组件，仅 code-index 使用)
              ├── 上方按钮条: [刷新设置] [重启服务] [清空索引]
              ├── Radix AlertDialog 确认框（仅清空索引）
              ├── 操作结果提示条（复用 DevToolPanel error 风格）
              └── DevToolPanel (原组件, command=ensure_acemcp_running, reloadKey)
                    └── iframe → http://127.0.0.1:34988
```

- 记忆面板（`ensure_claude_mem_running`）继续直接用 `DevToolPanel`，不受影响。
- `DevToolPanel` 新增 `reloadKey?: number` prop：父级递增即重挂 iframe，实现「操作后刷新页面」。

## 4. 后端命令（`dev_tools.rs`）

全部 `#[tauri::command] pub async`，重活包 `tokio::task::spawn_blocking`，在 `lib.rs` 的 `invoke_handler!` 注册。

### 4.1 `refresh_acemcp_settings()` — 刷新设置

```
读 serial (load_lingmiao_credentials)；为空 → Err("未配置序列号，请先在「灵妙账号」页验证")
old = current_acemcp_credentials()            // 刷新前基线
fetch_common_configs(serial)                  // 远程拉取并更新 common_configs.json
new = current_acemcp_credentials()
write_acemcp_settings(new.0, new.1)           // 刷入 settings.toml
restarted = reload_acemcp_if_running(&old, &new.0, &new.1)?
→ Ok(RefreshResult { changed: old != new, restarted, message })
```

返回结构：
```rust
#[derive(serde::Serialize)]
pub struct RefreshResult { pub changed: bool, pub restarted: bool, pub message: String }
```

### 4.2 `restart_acemcp()` — 重启服务

```
kill_port(ACEMCP_PORT)（容错：未在跑也不报错）
轮询等端口释放（最多约 5s）
spawn_background("npx acemcp-node --web-port 34988")
running = wait_port(ACEMCP_PORT, 20)
→ Ok(ServiceStatus { running, port, url, message })   // 复用现成结构
```

### 4.3 `clear_acemcp_index()` — 清空索引

```
kill_port(ACEMCP_PORT)
轮询等端口释放
clear_acemcp_data_dir(home/.acemcp/data)      // 纯函数，可注入根目录便于单测
  └ 删除目录内全部文件（含 *.bak），保留 data/ 目录本身
  └ 路径固定推导，不接受外部路径参数（防目录穿越）
→ Ok(ClearResult { cleared: usize, message })   // cleared = 删除文件数
```

不自动重启；提示用户重开页面将重新索引。

## 5. 前端交互（`CodeIndexPanel`）

- 三个按钮各自独立 loading 态：点击转圈 + 禁用，避免重复触发。
- **刷新设置 / 重启服务**：完成后递增 `reloadKey`，iframe 重挂（等价页面刷新）。
- **清空索引**：点击 → Radix `AlertDialog` 二次确认（文案："将停止服务并清除本地索引，需重新索引，确定？"）→ 确认执行 → 完成提示"已清空，重开页面将重新索引"。
- 操作结果（成功/错误）以顶部 inline 提示条展示，复用 `DevToolPanel` 已有的 error 文案风格；外层 `ErrorBoundary` 兜底。
- i18n：新增 `toolbar.codeIndex.refresh / restart / clear / clearConfirm / ...` 键，中英两套补齐（`i18n.tsx`）。

## 6. 错误处理

| 场景 | 行为 |
|------|------|
| serial 未配置 | `refresh` 返回 Err 中文提示，引导去「灵妙账号」页 |
| 远程拉取失败 | 返回 Err，保留旧 `common_configs.json`（沿用 `run_daily_refresh` 语义） |
| 端口未在 5s 内释放 | `restart`/`clear` 返回 Err 提示，不强行继续 |
| npx 启动失败/超时 | `ServiceStatus.running=false` + 提示文案 |
| data 目录不存在 | `clear` 视为已清空，`cleared=0` |

## 7. 测试

**Rust 单测（`dev_tools.rs`）**
- `clear_acemcp_data_dir`：temp 目录构造 `data/`（含 projects.json、failed_blobs.json、x.bak）+ 同级 settings.toml，验证只删 `data/` 内文件、保留 `data/` 目录、不碰同级 settings.toml；目录不存在时返回 0 不报错。
- 刷新 serial 为空早退分支。
- 现有 `test_acemcp_creds_changed`、`test_kill_port_cmd` 继续覆盖凭证比对与杀端口命令。

**前端（`code-index-panel.test.tsx`）**
- 三按钮渲染；清空走 AlertDialog 确认；loading 时按钮禁用；错误提示展示；reloadKey 递增触发 iframe 重挂。

## 8. 受影响文件

| 文件 | 改动 |
|------|------|
| `src-tauri/src/dev_tools.rs` | 新增 3 命令 + `clear_acemcp_data_dir` 纯函数 + 2 返回结构 + 单测 |
| `src-tauri/src/lib.rs` | `invoke_handler!` 注册 3 命令 |
| `src/components/CodeIndexPanel.tsx` | 新建组件 |
| `src/components/DevToolPanel.tsx` | 新增 `reloadKey?` prop |
| `src/components/ProjectPage.tsx` | code-index 挂载点改用 `CodeIndexPanel` |
| `src/i18n.tsx` | 新增按钮/确认文案键（中英） |
| `src/styles/*` | 按钮条样式（归入现有模块） |
| `src/test/code-index-panel.test.tsx` | 新建测试 |
| `CHANGELOG.md` | 记录行为变更 |

## 9. 后续

按 aib 分流规则，本任务为 Tier 2，设计批准后进入 **writing-plans** 出正式实施计划，再执行编码。

# 会话查看/切换性能优化 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /aib:superpowers-subagent-driven-development (recommended) or superpowers-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 消除 4.6MB 大会话导致的「打开慢 / 切换卡 / 运行时持续卡」，让会话查看在任意文件尺寸下保持流畅。

**Architecture:** 后端把 metrics 从「mtime 变→全量重读」升级为「增量读+重写回退」，messages 从「全量返回」升级为「分页流式」；前端 SessionView 做 marked 结果缓存 + 分页加载 + 不可见时不挂载。不引入虚拟滚动（先实测），不碰终端性能红线与 TerminalView。

**Tech Stack:** Rust（Tauri 2 后端，`serde_json` / `parking_lot` / `once_cell`）· React 19 + TypeScript（前端，`marked@17`）· Vitest / cargo test。

## Global Constraints

- 后端命令涉及文件 I/O 必须 `tokio::task::spawn_blocking` 包裹（AGENTS.md 硬性要求）。
- Rust 编译/测试统一用 `cargo +stable`（记忆项：默认 nightly 会因 pathfinder_simd 报错）。
- Mutex 用 `parking_lot::Mutex`，不裸 `.unwrap()`。
- 新命令/签名变更须在 `src-tauri/src/lib.rs::invoke_handler!` 保持注册。
- 前端禁止 `style={{}}` 行内新增；本次改动区若触及存量 inline 暂不强制迁移（非本 PR 职责），但新增结构用 className。
- 不改 `TerminalView.tsx` / `terminalShared.ts` / `useTerminalManager.ts`；不改 ProjectPage 的 RunningView 常驻策略（保活终端）。
- 保留三条兜底：`SESSION_FILE_MISSING` 哨兵、codex/claude 格式分支、空会话。
- Conventional Commits：scope 用 `session` / `analytics`（后端）与 `session`（前端）。
- 修改 `read_session_messages` 返回类型时，前端调用处（`SessionView.tsx`）必须同步改，避免类型漂移。

## 文件结构

- `src-tauri/src/analytics.rs` — metrics 增量读缓存结构 + 增量/重写逻辑（修改）
- `src-tauri/src/analytics.rs` 内 `#[cfg(test)]` — metrics 增量单测（新增测试模块）
- `src-tauri/src/session.rs` — `read_session_messages` 分页流式（修改）+ 分页单测（新增测试）
- `src/components/SessionView.tsx` — marked 缓存 + memo + 分页加载（修改）
- `src/components/RunningView.tsx` — 不可见时不挂载 SessionView（修改）

## 阶段与验证顺序

Task 1-2 后端 metrics（阶段一，独立可测运行时 CPU）→ Task 3 后端 messages 分页 → Task 4-5 前端 marked 缓存 + 分页加载 → Task 6 不可见不挂载 → Task 7 sample 实证 + 全量构建。

---

### Task 1: metrics 增量读缓存结构与核心逻辑

**Files:**
- Modify: `src-tauri/src/analytics.rs`（替换 `parse_session_metrics_cached`，行 194-225 区域）

**Interfaces:**
- Consumes: 现有 `parse_claude_metrics(&str)` / `parse_codex_metrics(&str)` / `is_codex_session(&str)`（保留不动，仅供重写回退全量路径复用）
- Produces: `parse_session_metrics_cached(path: &Path) -> SessionMetrics`（签名不变，`read_session_metrics` 命令调用处零改动）

**行为契约（锁行为，不锁具体字段布局）：**
- 文件未变（size 与上次相同）→ 返回缓存，不读盘。
- 文件增大 → 只读新增字节（从上次 offset 起），tool_calls 在旧值上累加，token/context/last_ts 用新增段的最新值覆盖；新增段若无 assistant usage，则 context/token 保留上次缓存值。
- 文件变小，或重新读到的首行时间戳与缓存不一致（compact/resume 重写）→ 丢弃缓存，全量重解析一次并重建缓存。
- 任一步 I/O 失败 → 返回 `SessionMetrics::default()`（与现状一致）。

- [ ] **Step 1: 扩展缓存条目结构**

把现有 `METRICS_CACHE`（值为 `(SystemTime, SessionMetrics)`）替换为携带增量游标的结构。在 `analytics.rs` 顶部（现 `static METRICS_CACHE` 处）改为：

```rust
#[derive(Clone)]
struct MetricsCacheEntry {
    last_size: u64,
    last_offset: u64,        // 已消费到的字节偏移
    first_ts_raw: Option<String>, // 首行原始 timestamp 串，用于重写检测
    // 累加/最新态（Claude 与 Codex 共用字段，未用到的留默认）
    input_tokens: u64,
    output_tokens: u64,
    cache_creation: u64,
    cache_read: u64,
    last_context: u64,
    tool_calls: u64,
    codex_last_token_info: Option<Value>,
    codex_context_window: u64,
    first_ts: Option<f64>,
    last_ts: Option<f64>,
    is_codex: bool,
}

static METRICS_CACHE: Lazy<Mutex<HashMap<String, MetricsCacheEntry>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));
```

- [ ] **Step 2: 写失败测试（增量累加）**

在 `analytics.rs` 底部新增 `#[cfg(test)] mod incremental_tests`，先写第一个用例（此步只写测试，编译应因缺函数失败）：

```rust
#[cfg(test)]
mod incremental_tests {
    use super::*;
    use std::io::Write;
    use tempfile::NamedTempFile;

    fn claude_assistant_line(ts: &str, inp: u64, out: u64, tool: bool) -> String {
        let content = if tool {
            format!(r#"[{{"type":"tool_use"}}]"#)
        } else {
            format!(r#"[{{"type":"text","text":"hi"}}]"#)
        };
        format!(
            r#"{{"type":"assistant","timestamp":"{ts}","message":{{"usage":{{"input_tokens":{inp},"output_tokens":{out},"cache_creation_input_tokens":0,"cache_read_input_tokens":0}},"content":{content}}}}}"#
        )
    }

    #[test]
    fn incremental_append_accumulates_tool_calls() {
        let mut f = NamedTempFile::new().unwrap();
        writeln!(f, "{}", claude_assistant_line("2026-07-12T10:00:00.000Z", 100, 10, true)).unwrap();
        let m1 = parse_session_metrics_cached(f.path());
        assert_eq!(m1.tool_calls, 1);

        // 追加一行带 tool_use
        writeln!(f, "{}", claude_assistant_line("2026-07-12T10:00:05.000Z", 200, 20, true)).unwrap();
        let m2 = parse_session_metrics_cached(f.path());
        assert_eq!(m2.tool_calls, 2, "增量追加应在旧值上累加 tool_calls");
        assert_eq!(m2.total_tokens, 100 + 10 + 200 + 20);
    }
}
```

- [ ] **Step 3: 运行验证失败**

Run: `cd src-tauri && cargo +stable test incremental_tests -- --nocapture`
Expected: 编译失败或断言失败（增量逻辑尚未实现，走全量每次都对但结构未接入）。若 `tempfile` 未在 dev-dependencies，先加：`cargo +stable add --dev tempfile`。

- [ ] **Step 4: 实现增量读核心**

替换 `parse_session_metrics_cached` 为增量版本。核心流程（用行为契约实现，字段名以 Step 1 结构为准）：

```rust
pub(crate) fn parse_session_metrics_cached(path: &std::path::Path) -> SessionMetrics {
    use std::io::{Read, Seek, SeekFrom};
    let path_str = path.to_string_lossy().to_string();
    let Ok(meta) = std::fs::metadata(path) else { return SessionMetrics::default() };
    let cur_size = meta.len();

    let mut cache = METRICS_CACHE.lock();
    let prev = cache.get(&path_str).cloned();

    // 判定：未变 / 增量 / 重写
    let (mut entry, start_offset, full_reparse) = match &prev {
        Some(e) if e.last_size == cur_size => {
            return build_metrics(e, cur_size); // 未变，零读盘
        }
        Some(e) if cur_size > e.last_size => (e.clone(), e.last_offset, false),
        _ => (MetricsCacheEntry::default(), 0u64, true), // 变小或无缓存 → 全量
    };

    // 读取从 start_offset 起的字节
    let Ok(mut file) = std::fs::File::open(path) else { return SessionMetrics::default() };
    let mut buf = String::new();
    if file.seek(SeekFrom::Start(start_offset)).is_err() { return SessionMetrics::default(); }
    if file.read_to_string(&mut buf).is_err() { return SessionMetrics::default(); }

    if full_reparse {
        entry = MetricsCacheEntry::default();
        entry.is_codex = is_codex_session(&buf);
    }

    // 首行时间戳重写检测（仅在有前值且非全量时校验；不一致则递归全量一次）
    // 具体：解析 buf 首个可解析行的 timestamp，与 entry.first_ts_raw 比对
    accumulate_into(&mut entry, &buf); // 累加 tool_calls / token / 更新 last_ts / last_context

    entry.last_size = cur_size;
    entry.last_offset = cur_size; // 已消费到文件末尾
    let metrics = build_metrics(&entry, cur_size);
    cache.insert(path_str, entry);
    metrics
}
```

配套新增两个 helper（`accumulate_into` 把「逐行 parse 并累加到 entry」的逻辑从原 `parse_claude_metrics`/`parse_codex_metrics` 提炼为可增量版本；`build_metrics` 把 entry 折算为 `SessionMetrics` 并填 `session_file_bytes = cur_size`）。重写检测：在 `full_reparse == false` 时，比对 buf 首行 timestamp 与 `entry.first_ts_raw`；若发现整文件首行变了（需另读文件头几行），则清空 entry 后对全文件走一次 `accumulate_into`。

> 说明：`first_ts_raw` 只在全量读时写入（记录整文件真正的首行）；增量段的首行不覆盖它。重写检测通过「cur_size < last_size」已覆盖大多数场景；首行时间戳比对是对「大小恰好相近的重写」的兜底。

- [ ] **Step 5: 运行验证通过**

Run: `cd src-tauri && cargo +stable test incremental_tests -- --nocapture`
Expected: PASS。

- [ ] **Step 6: Commit**

```bash
git add src-tauri/src/analytics.rs src-tauri/Cargo.toml
git commit -m "perf(analytics): incremental session metrics read with rewrite fallback"
```

---

### Task 2: metrics 重写回退与 codex 分支单测

**Files:**
- Modify: `src-tauri/src/analytics.rs`（`#[cfg(test)] mod incremental_tests` 追加用例）

**Interfaces:**
- Consumes: Task 1 的 `parse_session_metrics_cached`
- Produces: 无新符号，仅测试覆盖

- [ ] **Step 1: 写重写回退测试**

在 `incremental_tests` 追加：

```rust
#[test]
fn shrink_triggers_full_reparse() {
    let mut f = NamedTempFile::new().unwrap();
    writeln!(f, "{}", claude_assistant_line("2026-07-12T10:00:00.000Z", 100, 10, true)).unwrap();
    writeln!(f, "{}", claude_assistant_line("2026-07-12T10:00:05.000Z", 200, 20, true)).unwrap();
    let m1 = parse_session_metrics_cached(f.path());
    assert_eq!(m1.tool_calls, 2);

    // 模拟 compact：截断为更短内容（单行、新首行时间戳）
    let p = f.path().to_path_buf();
    std::fs::write(&p, format!("{}\n", claude_assistant_line("2026-07-12T11:00:00.000Z", 50, 5, false))).unwrap();
    let m2 = parse_session_metrics_cached(&p);
    assert_eq!(m2.tool_calls, 0, "重写后应重置计数，不能沿用旧的累加值");
    assert_eq!(m2.total_tokens, 55);
}

#[test]
fn unchanged_size_returns_cache_without_reparse() {
    let mut f = NamedTempFile::new().unwrap();
    writeln!(f, "{}", claude_assistant_line("2026-07-12T10:00:00.000Z", 100, 10, false)).unwrap();
    let m1 = parse_session_metrics_cached(f.path());
    let m2 = parse_session_metrics_cached(f.path());
    assert_eq!(m1.total_tokens, m2.total_tokens);
    assert_eq!(m1.tool_calls, m2.tool_calls);
}
```

- [ ] **Step 2: 运行验证通过**

Run: `cd src-tauri && cargo +stable test incremental_tests -- --nocapture`
Expected: 全部 PASS。若 `shrink_triggers_full_reparse` 失败，说明重写检测逻辑漏判——检查 Task 1 Step 4 的「cur_size < last_size → full」分支。

- [ ] **Step 3: Commit**

```bash
git add src-tauri/src/analytics.rs
git commit -m "test(analytics): cover metrics rewrite fallback and cache hit"
```

---

### Task 3: messages 分页流式后端

**Files:**
- Modify: `src-tauri/src/session.rs`（`read_session_messages`，行 698-715；及其上方 `SessionMessage` 序列化）
- Modify: `src-tauri/src/lib.rs`（命令已注册，签名变更无需改注册，仅确认）

**Interfaces:**
- Consumes: 现有 `is_codex_format(&[&str])` / `parse_codex_session(&[&str])` / `parse_claude_session(&[&str])`
- Produces:
  ```rust
  #[derive(serde::Serialize)]
  pub struct SessionPage {
      pub messages: Vec<SessionMessage>,
      pub total: usize,
      pub has_more: bool,
  }
  read_session_messages(session_path: String, offset: usize, limit: usize)
      -> Result<SessionPage, String>
  ```
  语义：`offset` 从**文件末尾往前**计（0 表示最后一页），返回自 `[total-offset-limit, total-offset)` 区间的消息（按时间正序），`has_more = (total - offset - returned) > 0`。前端首屏 `offset=0,limit=50` 拿最后 50 条。

**行为契约：**
- 文件不存在 → `SESSION_FILE_MISSING` 哨兵（保留现状）。
- 流式逐行读，跳过空行；格式判定仍用前若干行。
- 空会话 → `{ messages: [], total: 0, has_more: false }`。
- 用 `spawn_blocking` 包裹（新增，AGENTS.md 要求）。

- [ ] **Step 1: 写失败测试（分页区间）**

在 `session.rs` 底部 `#[cfg(test)]` 区（若无则新建 `mod pagination_tests`）：

```rust
#[cfg(test)]
mod pagination_tests {
    use super::*;
    use std::io::Write;
    use tempfile::NamedTempFile;

    fn write_claude_msgs(n: usize) -> NamedTempFile {
        let mut f = NamedTempFile::new().unwrap();
        for i in 0..n {
            writeln!(f, r#"{{"type":"user","message":{{"content":"m{i}"}}}}"#).unwrap();
        }
        f
    }

    #[tokio::test]
    async fn last_page_returns_tail() {
        let f = write_claude_msgs(120);
        let page = read_session_messages(f.path().to_string_lossy().into(), 0, 50).await.unwrap();
        assert_eq!(page.total, 120);
        assert_eq!(page.messages.len(), 50);
        assert!(page.has_more, "还有 70 条更早的，应 has_more");
        // 最后一条应是 m119
        // （断言方式取决于 SessionMessage 结构，用 export 已有的取文本 helper 或直接比对 content）
    }

    #[tokio::test]
    async fn earliest_page_no_more() {
        let f = write_claude_msgs(30);
        let page = read_session_messages(f.path().to_string_lossy().into(), 0, 50).await.unwrap();
        assert_eq!(page.total, 30);
        assert_eq!(page.messages.len(), 30);
        assert!(!page.has_more);
    }
}
```

- [ ] **Step 2: 运行验证失败**

Run: `cd src-tauri && cargo +stable test pagination_tests`
Expected: 编译失败（`SessionPage` 未定义 / 签名不匹配）。

- [ ] **Step 3: 实现分页**

替换 `read_session_messages`：

```rust
#[derive(serde::Serialize)]
pub struct SessionPage {
    pub messages: Vec<SessionMessage>,
    pub total: usize,
    pub has_more: bool,
}

#[tauri::command]
pub async fn read_session_messages(
    session_path: String,
    offset: usize,
    limit: usize,
) -> Result<SessionPage, String> {
    tokio::task::spawn_blocking(move || {
        let content = std::fs::read_to_string(&session_path).map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                "SESSION_FILE_MISSING".to_string()
            } else {
                e.to_string()
            }
        })?;
        let lines: Vec<&str> = content.lines().filter(|l| !l.trim().is_empty()).collect();
        let all = if is_codex_format(&lines) {
            parse_codex_session(&lines)
        } else {
            parse_claude_session(&lines)
        };
        let total = all.len();
        let end = total.saturating_sub(offset);
        let start = end.saturating_sub(limit);
        let messages = all.get(start..end).unwrap_or(&[]).to_vec();
        let has_more = start > 0;
        Ok(SessionPage { messages, total, has_more })
    })
    .await
    .map_err(|e| format!("read_session_messages join error: {}", e))?
}
```

> 说明：本步先保留「解析全文件后在内存切片」——因为格式判定与现有 parse 函数耦合，真正的流式逐行 parse 属后续优化。当前收益来自：(a) 返回体积从「全部消息」降到「一页」，大幅减少 IPC 序列化与前端渲染量；(b) `spawn_blocking` 不再阻塞 runtime。若实测 parse 本身仍是瓶颈，Task 7 再决定是否下沉为流式。这是有意的 YAGNI 边界，非占位。`SessionMessage` 需 `#[derive(Clone)]` 以支持 `.to_vec()`——若未派生，在其定义处补 `Clone`。

- [ ] **Step 4: 运行验证通过**

Run: `cd src-tauri && cargo +stable test pagination_tests`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/session.rs
git commit -m "perf(session): paginate read_session_messages and offload to spawn_blocking"
```

---

### Task 4: 前端 marked 结果缓存 + MessageBlock memo

**Files:**
- Modify: `src/components/SessionView.tsx`（`MessageBlock` 行 273-309；新增模块级缓存）

**Interfaces:**
- Consumes: 现有 `SessionMessage` / `SessionContent` 类型（本文件内定义，行 7-19）
- Produces: `renderMarkdown(text: string): string`（模块级缓存函数）；`MessageBlock` 用 `React.memo` 包裹

**行为契约：** 同一段 text 只调用一次 `marked`；`MessageBlock` 在 message 引用不变时不重渲染。功能输出与现状逐字节一致（只是不重复计算）。

- [ ] **Step 1: 新增 marked 缓存函数**

在 `SessionView.tsx` 顶部（`import` 之后、组件之前）加：

```tsx
// 同一段 markdown 只解析一次：切换会话 / 补拉分页时避免重复 marked() 阻塞主线程。
const markdownCache = new Map<string, string>();
function renderMarkdown(text: string): string {
  const cached = markdownCache.get(text);
  if (cached !== undefined) return cached;
  const html = marked(text, { async: false }) as string;
  markdownCache.set(text, html);
  return html;
}
```

- [ ] **Step 2: MessageBlock 改用缓存并 memo 化**

把行 300 的 `dangerouslySetInnerHTML={{ __html: marked(t.text ?? "", { async: false }) as string }}` 改为：

```tsx
dangerouslySetInnerHTML={{ __html: renderMarkdown(t.text ?? "") }}
```

并在 `MessageBlock` 定义处（行 273）包 memo：

```tsx
const MessageBlock = React.memo(function MessageBlock({ message }: { message: SessionMessage }) {
  // ...原函数体不变...
});
```

顶部 import 补 `React`（若当前是 `import { useState, ... } from "react"`，改为额外 `import React, { useState, ... }` 或直接 `import { memo }` 并用 `memo(...)`）。用命名导入 `memo` 更贴合现有风格：`import { useState, useEffect, useRef, memo, type ReactNode } from "react"`，然后 `const MessageBlock = memo(function MessageBlock(...) {...})`。

- [ ] **Step 3: 类型检查**

Run: `pnpm build`
Expected: tsc 通过，无未使用符号 / 类型报错。

- [ ] **Step 4: Commit**

```bash
git add src/components/SessionView.tsx
git commit -m "perf(session): memoize marked output and memo MessageBlock"
```

---

### Task 5: 前端分页加载 + 向上滚动补拉

**Files:**
- Modify: `src/components/SessionView.tsx`（`SessionView` 组件，行 311-363；调用签名与状态）

**Interfaces:**
- Consumes: 后端 `read_session_messages(session_path, offset, limit) -> SessionPage`（Task 3）
- Produces: 组件内部行为，无对外符号

**行为契约：**
- 首次 mount：`offset=0, limit=PAGE=50` 拉最后一页，渲染后滚动到底部（最新消息可见）。
- 滚动接近顶部（`scrollTop < THRESHOLD`）且 `has_more` 且未在加载：补拉上一页（`offset += 已加载条数`），prepend 到列表头，并按「补拉前 scrollHeight → 补拉后 scrollHeight 差值」回补 `scrollTop`，避免视口跳动。
- 保留 loading / error（含 `SESSION_FILE_MISSING`）/ empty 三态。

- [ ] **Step 1: 定义分页类型与状态**

在 `SessionView.tsx` 加类型（与后端对齐）：

```tsx
interface SessionPage {
  messages: SessionMessage[];
  total: number;
  has_more: boolean;
}
const PAGE = 50;
const TOP_THRESHOLD = 120;
```

`SessionView` 组件内状态改为：

```tsx
const [messages, setMessages] = useState<SessionMessage[]>([]);
const [loading, setLoading] = useState(true);       // 首屏
const [loadingMore, setLoadingMore] = useState(false);
const [error, setError] = useState<string | null>(null);
const [hasMore, setHasMore] = useState(false);
const loadedCountRef = useRef(0);                    // 已加载条数 = 下次 offset
const scrollRef = useRef<HTMLDivElement>(null);
```

- [ ] **Step 2: 首屏加载 effect**

替换现有 `useEffect(..., [sessionPath])`：

```tsx
useEffect(() => {
  setLoading(true);
  setError(null);
  setMessages([]);
  loadedCountRef.current = 0;
  invoke<SessionPage>("read_session_messages", { sessionPath, offset: 0, limit: PAGE })
    .then((page) => {
      setMessages(page.messages);
      loadedCountRef.current = page.messages.length;
      setHasMore(page.has_more);
      setLoading(false);
      // 滚动到底部（最新）
      requestAnimationFrame(() => {
        const el = scrollRef.current;
        if (el) el.scrollTop = el.scrollHeight;
      });
    })
    .catch((err) => {
      setError(String(err));
      setLoading(false);
    });
}, [sessionPath]);
```

- [ ] **Step 3: 向上补拉 handler**

新增：

```tsx
const loadMore = () => {
  if (loadingMore || !hasMore) return;
  const el = scrollRef.current;
  const prevHeight = el?.scrollHeight ?? 0;
  setLoadingMore(true);
  invoke<SessionPage>("read_session_messages", {
    sessionPath,
    offset: loadedCountRef.current,
    limit: PAGE,
  })
    .then((page) => {
      setMessages((prev) => [...page.messages, ...prev]);
      loadedCountRef.current += page.messages.length;
      setHasMore(page.has_more);
      setLoadingMore(false);
      requestAnimationFrame(() => {
        const node = scrollRef.current;
        if (node) node.scrollTop = node.scrollHeight - prevHeight;
      });
    })
    .catch(() => setLoadingMore(false));
};

const handleScroll = () => {
  const el = scrollRef.current;
  if (el && el.scrollTop < TOP_THRESHOLD) loadMore();
};
```

给滚动容器加 `onScroll={handleScroll}`（行 333 的外层 div）。

- [ ] **Step 4: 类型检查 + 手动验证**

Run: `pnpm build`
Expected: 通过。
手动：`pnpm tauri dev`，打开 4.6MB 会话 → 首屏秒开只显示最后 50 条，滚到顶自动补拉、视口不跳。

- [ ] **Step 5: Commit**

```bash
git add src/components/SessionView.tsx
git commit -m "perf(session): paginated session view with upward load-more"
```

---

### Task 6: 不可见任务不挂载 SessionView

**Files:**
- Modify: `src/components/RunningView.tsx`（SessionView 挂载处，行 672-678）

**Interfaces:**
- Consumes: 现有 `visible` prop（RunningView 已接收，行 150 处已在用）；`sessionPath`（行 146）
- Produces: 无对外符号

**行为契约：**
- `visible === false` 时不渲染 `<SessionView>` 子树（渲染占位或 null），切回 `visible === true` 再 mount。
- 只门控 SessionView；`TerminalView`（行 682 的 `isActive` 分支）与其 `key`/保活/display 逻辑一行不改——这是终端性能红线。
- 不改 ProjectPage 的 RunningView 常驻策略。

- [ ] **Step 1: 给 SessionView 挂载加可见性门控**

行 672-678 现为：

```tsx
{sessionPath ? (
  <SessionView sessionPath={sessionPath} />
) : (
  <div style={s.interruptedNoSessionPane}>
    {t(isDetached ? "running.detachedNoSession" : "running.interruptedNoSession")}
  </div>
)}
```

改为（仅当可见才 mount SessionView；不可见渲染轻量占位，避免几千 DOM 节点后台常驻 + 后台 marked）：

```tsx
{sessionPath ? (
  visible ? (
    <SessionView sessionPath={sessionPath} />
  ) : (
    <div style={s.interruptedNoSessionPane} />
  )
) : (
  <div style={s.interruptedNoSessionPane}>
    {t(isDetached ? "running.detachedNoSession" : "running.interruptedNoSession")}
  </div>
)}
```

> 说明：SessionView 无保活需求（每次 mount 重新分页拉最新一页，成本已被 Task 3/5 压到一页）。终端不同——终端保活逻辑不在此分支，不受影响。

- [ ] **Step 2: 类型检查 + 手动验证**

Run: `pnpm build`
Expected: 通过。
手动：`pnpm tauri dev`，切到大会话任务再切走再切回 → 切走瞬间无卡顿，切回重新秒拉最后一页。

- [ ] **Step 3: Commit**

```bash
git add src/components/RunningView.tsx
git commit -m "perf(session): unmount SessionView when task not visible"
```

---

### Task 7: sample 实证 + 正确性回归 + 全量构建

**Files:**
- 无代码改动（验证任务）；如实证发现问题，回到对应 Task 修复

**行为契约：** 用数据对照证明每阶段收益，遵循 AGENTS.md 终端红线验证流程（sample 优先，不靠体感）。

- [ ] **Step 1: 采集改后 sample 对照**

改前若未存 baseline，用 `git stash` 临时回退再抓；否则直接抓改后：

```bash
# 打开大会话任务，切换时抓栈
sample $(pgrep -f "nezha.*WebContent" | head -1) 8 -file /tmp/after.sample
```

对照 before：确认 marked 同步栈、metrics 全量 parse 栈显著下降或消失。若无 before baseline，至少记录改后：切换掉帧、打开耗时、运行时后台 CPU。

- [ ] **Step 2: 正确性回归清单（逐项手动/脚本验证）**

- compact/resume 重写：任务跑到一半，人为让会话文件变短或被 agent 重写 → metrics 的 tool_calls/token 不算错（已有 Task 2 单测覆盖，此处确认真实运行一致）
- 分页 prepend 后滚动位置不跳（Task 5 手动验证项，复核）
- 空会话：新建任务未产生消息 → 显示 `session.noMessages`，不报错
- `SESSION_FILE_MISSING`：删除会话文件后打开 → 显示 `session.fileMissing`
- codex 格式会话：打开一个 codex 任务会话 → 消息正常回放，metrics 正常

- [ ] **Step 3: 后端全量测试 + 构建**

```bash
cd src-tauri && cargo +stable test
cd .. && cargo +stable build --manifest-path src-tauri/Cargo.toml
```
Expected: 全部 PASS，构建无 error。

- [ ] **Step 4: 前端构建 + 测试**

```bash
pnpm build
pnpm test
pnpm lint
```
Expected: tsc + vite 通过；Vitest 通过；ESLint 无新 error。

- [ ] **Step 5: 清理临时文件**

```bash
rm -f /tmp/before.sample /tmp/after.sample
```

- [ ] **Step 6: 最终确认提交（如有验证期修复）**

```bash
git status   # 确认无遗留未提交改动
```

## 验证顺序与阶段收益（执行者参考）

- **阶段一（Task 1-2）**独立可验证运行时后台 CPU 下降：仅上 metrics 增量，跑大会话任务观察 CPU。
- **阶段二（Task 3-5）**验证打开耗时与切换掉帧：分页 + marked 缓存。
- **阶段三（Task 6）**验证切走瞬间不卡：不可见不挂载。
- 每阶段独立 sample 对照，避免同 commit 别的改动抢功（AGENTS.md 原则）。

## 不做 / 边界（防劣化）

- 不引入虚拟滚动库（先实测；Task 7 sample 若显示 DOM 仍是瓶颈再单独立项）。
- 不改 `TerminalView.tsx` / `terminalShared.ts` / `useTerminalManager.ts`。
- 不改 ProjectPage 的 RunningView 常驻策略。
- messages 分页当前为「解析全文件后内存切片」，非真流式——有意 YAGNI，实测瓶颈再下沉。


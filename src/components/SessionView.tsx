import { useState, useEffect, useRef, memo, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronDown, ChevronRight, Wrench, Copy, Check } from "lucide-react";
import { marked } from "marked";
import { useI18n } from "../i18n";

interface SessionContent {
  type: "text" | "tool_use" | "thinking";
  text?: string;
  id?: string;
  name?: string;
  input?: string;
  thinking?: string;
}

interface SessionMessage {
  role: "user" | "assistant";
  content: SessionContent[];
}

interface SessionPage {
  messages: SessionMessage[];
  total: number;
  has_more: boolean;
}
const PAGE = 50;
const TOP_THRESHOLD = 120;

// 同一段 markdown 只解析一次：切换会话 / 补拉分页时避免重复 marked() 阻塞主线程。
const markdownCache = new Map<string, string>();
function renderMarkdown(text: string): string {
  const cached = markdownCache.get(text);
  if (cached !== undefined) return cached;
  const html = marked(text, {
    async: false,
    gfm: true,        // 启用 GitHub Flavored Markdown，自动识别裸 URL
    breaks: false,    // 保持默认换行行为
  }) as string;
  markdownCache.set(text, html);
  return html;
}

// 折叠态固定高度（约 3 行）与触发折叠的内容高度阈值。
// 仅当内容明显很长（如加载的技能文件）才默认折叠，中短回复照常完整显示。
const COLLAPSED_HEIGHT = 72;
const COLLAPSE_THRESHOLD = 240;

function CollapsibleContent({
  fadeColor,
  children,
}: {
  fadeColor: string;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const [collapsible, setCollapsible] = useState(false);
  const innerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = innerRef.current;
    if (!el) return;
    // 测量真实内容高度，决定是否需要折叠开关。
    const measure = () => setCollapsible(el.scrollHeight > COLLAPSE_THRESHOLD);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [children]);

  const collapsed = collapsible && !expanded;

  return (
    <div>
      <div
        style={{
          position: "relative",
          maxHeight: collapsed ? COLLAPSED_HEIGHT : "none",
          overflow: "hidden",
        }}
      >
        <div ref={innerRef}>{children}</div>
        {collapsed && (
          <div
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 0,
              height: 36,
              background: `linear-gradient(transparent, ${fadeColor})`,
              pointerEvents: "none",
            }}
          />
        )}
      </div>
      {collapsible && (
        <button
          onClick={() => setExpanded((e) => !e)}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 4,
            marginTop: 4,
            background: "none",
            border: "none",
            cursor: "pointer",
            padding: "2px 0",
            color: "var(--text-hint)",
            fontSize: 11.5,
          }}
        >
          {expanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
          <span>{expanded ? t("session.showLess") : t("session.showMore")}</span>
        </button>
      )}
    </div>
  );
}

function ToolUseCard({ name, input }: { name: string; input: string }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div
      style={{
        margin: "6px 0",
        border: "1px solid var(--border-dim)",
        borderRadius: 6,
        overflow: "hidden",
        fontSize: 12,
      }}
    >
      <button
        onClick={() => setExpanded((e) => !e)}
        style={{
          width: "100%",
          display: "flex",
          alignItems: "center",
          gap: 7,
          padding: "5px 10px",
          background: "var(--bg-input)",
          border: "none",
          cursor: "pointer",
          textAlign: "left",
          color: "var(--text-secondary)",
        }}
      >
        {expanded ? (
          <ChevronDown size={11} style={{ flexShrink: 0 }} />
        ) : (
          <ChevronRight size={11} style={{ flexShrink: 0 }} />
        )}
        <Wrench size={11} style={{ color: "var(--text-hint)", flexShrink: 0 }} />
        <span
          style={{ fontFamily: "var(--font-mono)", fontWeight: 600 }}
        >
          {name}
        </span>
      </button>
      {expanded && (
        <pre
          style={{
            margin: 0,
            padding: "8px 12px",
            fontSize: 11,
            fontFamily: "var(--font-mono)",
            color: "var(--text-secondary)",
            background: "var(--bg-root)",
            overflowX: "auto",
            whiteSpace: "pre-wrap",
            wordBreak: "break-all",
            maxHeight: 280,
            overflowY: "auto",
          }}
        >
          {input}
        </pre>
      )}
    </div>
  );
}

function ThinkingBlock({ thinking }: { thinking: string }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  return (
    <div style={{ marginBottom: 6 }}>
      <button
        onClick={() => setExpanded((e) => !e)}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 5,
          background: "none",
          border: "none",
          cursor: "pointer",
          padding: "2px 0",
          color: "var(--text-hint)",
          fontSize: 11.5,
          fontStyle: "italic",
        }}
      >
        {expanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
        <span>{t("session.thinking")}</span>
      </button>
      {expanded && (
        <div
          style={{
            padding: "6px 12px",
            fontSize: 12,
            color: "var(--text-muted)",
            fontStyle: "italic",
            borderLeft: "2px solid var(--border-dim)",
            marginLeft: 4,
            marginTop: 4,
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
            lineHeight: 1.55,
          }}
        >
          {thinking}
        </div>
      )}
    </div>
  );
}

function UserMessageBubble({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div style={{ marginBottom: 14, display: "flex", justifyContent: "flex-end" }}>
      <div
        style={{ maxWidth: "72%", position: "relative" }}
        className="user-message-bubble"
        onMouseEnter={(e) => {
          const btn = (e.currentTarget as HTMLElement).querySelector(
            ".copy-btn",
          ) as HTMLElement | null;
          if (btn) btn.style.opacity = "1";
        }}
        onMouseLeave={(e) => {
          const btn = (e.currentTarget as HTMLElement).querySelector(
            ".copy-btn",
          ) as HTMLElement | null;
          if (btn) btn.style.opacity = "0";
        }}
      >
        <button
          className="copy-btn"
          onClick={handleCopy}
          style={{
            position: "absolute",
            top: 6,
            right: 8,
            opacity: 0,
            transition: "opacity 0.15s",
            background: "none",
            border: "none",
            cursor: "pointer",
            padding: 2,
            color: "var(--text-muted)",
            display: "flex",
            alignItems: "center",
          }}
        >
          {copied ? <Check size={13} /> : <Copy size={13} />}
        </button>
        <div
          style={{
            padding: "10px 16px",
            background: "var(--bg-subtle)",
            color: "var(--text-primary)",
            borderRadius: 20,
            fontSize: 13.5,
            lineHeight: 1.6,
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
          }}
        >
          <CollapsibleContent fadeColor="var(--bg-subtle)">{text}</CollapsibleContent>
        </div>
      </div>
    </div>
  );
}

const MessageBlock = memo(function MessageBlock({ message }: { message: SessionMessage }) {
  const isUser = message.role === "user";

  if (isUser) {
    const text = message.content
      .filter((c) => c.type === "text")
      .map((c) => c.text ?? "")
      .join("\n");
    if (!text.trim()) return null;
    return <UserMessageBubble text={text} />;
  }

  const textParts = message.content.filter((c) => c.type === "text");
  const toolParts = message.content.filter((c) => c.type === "tool_use");
  const thinkingParts = message.content.filter((c) => c.type === "thinking");

  if (textParts.length === 0 && toolParts.length === 0 && thinkingParts.length === 0) return null;

  // 合并所有 text blocks 后再 markdown 解析，避免 URL 被 API 分块拆散后无法识别
  // (如 "http:" 和 "//127.0.0.1:8899/..." 分两个 block 时，单独解析都不成链接)
  const mergedText = textParts.map((t) => t.text ?? "").join("");

  return (
    <div style={{ marginBottom: 18 }}>
      {thinkingParts.map((t, i) => (
        <ThinkingBlock key={i} thinking={t.thinking ?? ""} />
      ))}
      {mergedText && (
        <CollapsibleContent fadeColor="var(--bg-root)">
          <div
            className="session-prose"
            dangerouslySetInnerHTML={{ __html: renderMarkdown(mergedText) }}
          />
        </CollapsibleContent>
      )}
      {toolParts.map((t, i) => (
        <ToolUseCard key={i} name={t.name ?? ""} input={t.input ?? ""} />
      ))}
    </div>
  );
});

export function SessionView({ sessionPath }: { sessionPath: string }) {
  const { t } = useI18n();
  const [messages, setMessages] = useState<SessionMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const loadedCountRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  // 单调递增的加载世代号：每次首屏 effect 运行都会 +1 并被本次 effect 的所有回调
  // （.then/.catch/rAF）捕获比对。generation 天然覆盖字符串比较的语义,且不受
  // "A→B→A 快速回切导致 sessionPath 值碰撞"影响——回切到 A 时 effect 重跑,gen
  // 已递增到新值,第一次 A 期间发出的旧回调（无论 loadMore 还是首屏）gen 都不匹配。
  const loadGenRef = useRef(0);

  useEffect(() => {
    const gen = ++loadGenRef.current;
    setLoading(true);
    setError(null);
    setMessages([]);
    loadedCountRef.current = 0;
    setHasMore(false);
    setLoadingMore(false);
    invoke<SessionPage>("read_session_messages", { sessionPath, offset: 0, limit: PAGE })
      .then((page) => {
        if (loadGenRef.current !== gen) return;
        setMessages(page.messages);
        loadedCountRef.current = page.messages.length;
        setHasMore(page.has_more);
        setLoading(false);
        // 滚动到底部（最新消息可见）
        requestAnimationFrame(() => {
          if (loadGenRef.current !== gen) return;
          const el = scrollRef.current;
          if (el) el.scrollTop = el.scrollHeight;
        });
      })
      .catch((err) => {
        if (loadGenRef.current !== gen) return;
        setError(String(err));
        setLoading(false);
      });
  }, [sessionPath]);

  const loadMore = () => {
    if (loadingMore || !hasMore) return;
    // 捕获发起请求时刻的 generation（loadMore 本身不递增 gen，它属于当前世代的一部分）。
    const gen = loadGenRef.current;
    const el = scrollRef.current;
    const prevHeight = el?.scrollHeight ?? 0;
    setLoadingMore(true);
    invoke<SessionPage>("read_session_messages", {
      sessionPath,
      offset: loadedCountRef.current,
      limit: PAGE,
    })
      .then((page) => {
        if (loadGenRef.current !== gen) return;
        // prepend：保留 prev 中已有 message 对象的原引用，仅新对象拼在前面，维持 memo(MessageBlock) 生效
        setMessages((prev) => [...page.messages, ...prev]);
        loadedCountRef.current += page.messages.length;
        setHasMore(page.has_more);
        setLoadingMore(false);
        requestAnimationFrame(() => {
          if (loadGenRef.current !== gen) return;
          const node = scrollRef.current;
          if (node) node.scrollTop = node.scrollHeight - prevHeight;
        });
      })
      .catch(() => {
        if (loadGenRef.current !== gen) return;
        setLoadingMore(false);
      });
  };

  const handleScroll = () => {
    const el = scrollRef.current;
    if (el && el.scrollTop < TOP_THRESHOLD) loadMore();
  };

  return (
    <div
      ref={scrollRef}
      onScroll={handleScroll}
      style={{
        flex: 1,
        overflowY: "auto",
        padding: "20px 28px 32px",
      }}
    >
      {loading && (
        <div style={{ color: "var(--text-hint)", fontSize: 13, padding: "12px 0" }}>
          {t("session.loading")}
        </div>
      )}
      {error && (
        <div style={{ color: "var(--text-muted)", fontSize: 13, padding: "12px 0" }}>
          {error === "SESSION_FILE_MISSING"
            ? t("session.fileMissing")
            : t("session.unableToLoad", { error })}
        </div>
      )}
      {!loading && !error && messages.length === 0 && (
        <div style={{ color: "var(--text-hint)", fontSize: 13, padding: "12px 0" }}>
          {t("session.noMessages")}
        </div>
      )}
      {messages.map((msg, i) => (
        <MessageBlock key={i} message={msg} />
      ))}
    </div>
  );
}

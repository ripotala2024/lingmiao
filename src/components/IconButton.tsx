import { useState } from "react";
import type { ComponentPropsWithRef, ReactNode } from "react";

/**
 * 图标按钮。**必须转发 ref 并透传余下 props**，否则不能当 Radix 的 `Trigger asChild` 用。
 *
 * 失败表现极难归因：`Popover.Trigger asChild` 把 ref 交给子元素，`PopperAnchor` 用
 * 它当定位锚点（`react-popper` 的 `anchorRef.current = ref.current`）。ref 到不了
 * 真实 DOM 节点时 `context.anchor` 恒为 null → floating-ui 拿不到 reference →
 * `isPositioned` 永远 false → wrapper 的 transform 停在 `translate(0, -200%)`
 * （那是「离屏待测量」位置）。于是菜单**渲染了、在 DOM 里、可点**，只是停在视口
 * 上方两屏高处，用户看到的是「点了没反应」。不报错、不警告。
 *
 * 透传同样不可省：Radix 注入的 `aria-haspopup` / `aria-expanded` / `aria-controls` /
 * `data-state` 全靠它落到 DOM 上，少了就是一个屏幕阅读器读不出展开状态的菜单按钮。
 */
type IconButtonProps = {
  icon: ReactNode;
  active?: boolean;
  size?: number;
} & ComponentPropsWithRef<"button">;

export function IconButton({
  icon,
  active = false,
  disabled = false,
  size = 32,
  ref,
  ...rest
}: IconButtonProps) {
  const [hovered, setHovered] = useState(false);
  const showHover = hovered && !disabled && !active;

  return (
    // `{...rest}` 摊在前面，自己的 hover 回调写在后面：hover 态是这个组件的职责，
    // 不该被调用方（或 Radix）意外注入的同名 handler 顶掉。
    <button
      {...rest}
      ref={ref}
      disabled={disabled}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        width: size,
        height: size,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: active ? "var(--control-active-bg)" : showHover ? "var(--bg-hover)" : "none",
        border: "none",
        borderRadius: 6,
        cursor: disabled ? "not-allowed" : "pointer",
        color: active ? "var(--control-active-fg)" : showHover ? "var(--text-muted)" : "var(--text-hint)",
        opacity: disabled ? 0.4 : 1,
        transition: "background 0.12s, color 0.12s",
        flexShrink: 0,
      }}
    >
      {icon}
    </button>
  );
}

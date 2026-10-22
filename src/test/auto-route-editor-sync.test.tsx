import { describe, it, expect } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { usePromptEditor, AUTO_ROUTE_BADGE_SELECTOR } from "../components/new-task/PromptEditor";
import { AUTO_ROUTE_SLASH, stripAutoRoutePrefix } from "../config/quickSkills";

/**
 * 验证 PromptEditorHandle 侧的 badge 能力。
 * 这是「开关 → 输入区」这条链路的下半段（上半段是 NewTaskView 的 useEffect）。
 */
function setupEditor() {
  const { result } = renderHook(() => usePromptEditor());
  const editor = document.createElement("div");
  editor.contentEditable = "true";
  document.body.appendChild(editor);
  // usePromptEditor 的 ref 由 PromptEditor 组件挂载，这里直接注入以单测 handle
  (result.current.editorRef as { current: HTMLDivElement | null }).current = editor;
  return { handle: result.current.handle, editor };
}

describe("PromptEditorHandle.syncAutoRoute", () => {
  it("开启插入 badge，关闭移除，serialize 随之带/不带路由头", () => {
    const { handle, editor } = setupEditor();
    editor.appendChild(document.createTextNode("加个复选框"));

    act(() => handle.syncAutoRoute(true, AUTO_ROUTE_SLASH));
    expect(editor.querySelector(AUTO_ROUTE_BADGE_SELECTOR)).not.toBeNull();
    expect(handle.serialize().startsWith(`${AUTO_ROUTE_SLASH}\n\n`)).toBe(true);

    act(() => handle.syncAutoRoute(false, AUTO_ROUTE_SLASH));
    expect(editor.querySelector(AUTO_ROUTE_BADGE_SELECTOR)).toBeNull();
    expect(handle.serialize()).toBe("加个复选框");
  });

  it("只勾开关不打字 → serialize 剥掉头部后为空（提交侧据此拦住空任务）", () => {
    const { handle } = setupEditor();
    act(() => handle.syncAutoRoute(true, AUTO_ROUTE_SLASH));
    expect(stripAutoRoutePrefix(handle.serialize())).toBe("");
  });

  it("badge 在正文之前，反复切换不残留空格", () => {
    const { handle, editor } = setupEditor();
    editor.appendChild(document.createTextNode("正文"));
    for (let i = 0; i < 4; i++) {
      act(() => handle.syncAutoRoute(true, AUTO_ROUTE_SLASH));
      act(() => handle.syncAutoRoute(false, AUTO_ROUTE_SLASH));
    }
    expect(handle.serialize()).toBe("正文");
  });

  it("clear() 后 badge 一并清掉（提交后输入区重置）", () => {
    const { handle, editor } = setupEditor();
    editor.appendChild(document.createTextNode("正文"));
    act(() => handle.syncAutoRoute(true, AUTO_ROUTE_SLASH));
    act(() => handle.clear());
    expect(editor.querySelector(AUTO_ROUTE_BADGE_SELECTOR)).toBeNull();
    expect(handle.serialize()).toBe("");
  });

  // 回归：clear() 清掉 badge 但 autoRoute state 未变，effect 依赖不变不会重跑，
  // 会留下「开关还亮着、输入区没标识」的 state/DOM 不一致。
  // handleSubmit 必须在 clear() 后补一次 syncAutoRoute。
  it("clear() 后补同步可重建 badge（提交完成仍保持开关语义）", () => {
    const { handle, editor } = setupEditor();
    editor.appendChild(document.createTextNode("正文"));
    act(() => handle.syncAutoRoute(true, AUTO_ROUTE_SLASH));

    act(() => {
      handle.clear();
      handle.syncAutoRoute(true, AUTO_ROUTE_SLASH);
    });

    expect(editor.querySelector(AUTO_ROUTE_BADGE_SELECTOR)).not.toBeNull();
    // 仅剩 badge，无残留正文
    expect(stripAutoRoutePrefix(handle.serialize())).toBe("");
  });
});

/**
 * chip 点击后直接把模板写进编辑区（替代原先的二次弹窗）。
 * 关键约束：整段替换、slash 头独占首行、badge 由调用方随后补同步。
 */
describe("PromptEditorHandle.setPromptBody", () => {
  it("slash 头独占首行，正文跟在空行后", () => {
    const { handle } = setupEditor();
    act(() => handle.setPromptBody("/draw", "画面描述：\n风格：写实"));
    expect(handle.serialize()).toBe("/draw\n\n画面描述：\n风格：写实");
  });

  it("head 为空时只写正文（智能路由开启时 chip 让出头部）", () => {
    const { handle } = setupEditor();
    act(() => handle.setPromptBody("", "画面描述：\n风格：写实"));
    expect(handle.serialize()).toBe("画面描述：\n风格：写实");
  });

  it("整段替换旧内容，不与上一次的模板叠加", () => {
    const { handle } = setupEditor();
    act(() => handle.setPromptBody("/draw", "画面描述："));
    act(() => handle.setPromptBody("/gstack-review", "对比基础分支：main"));
    const out = handle.serialize();
    expect(out).toBe("/gstack-review\n\n对比基础分支：main");
    expect(out).not.toContain("/draw");
  });

  // 回归：setPromptBody 清空整个编辑区 → badge 一起没了。
  // 开关仍是唯一数据源，调用方必须随后补一次 syncAutoRoute。
  it("写入会清掉 badge，补同步后恢复", () => {
    const { handle, editor } = setupEditor();
    act(() => handle.syncAutoRoute(true, AUTO_ROUTE_SLASH));
    act(() => handle.setPromptBody("", "目标："));
    expect(editor.querySelector(AUTO_ROUTE_BADGE_SELECTOR)).toBeNull();

    act(() => handle.syncAutoRoute(true, AUTO_ROUTE_SLASH));
    expect(editor.querySelector(AUTO_ROUTE_BADGE_SELECTOR)).not.toBeNull();
    expect(stripAutoRoutePrefix(handle.serialize())).toBe("目标：");
  });

  // 回归：点 chip 会 setAutoRoute(false)，其 effect 在 setPromptBody 之后才跑。
  // 那次同步必须是 no-op，不能把刚写进去的技能头/模板搅乱。
  it("写入技能头后关闭路由的同步是 no-op，不动已写入的内容", () => {
    const { handle, editor } = setupEditor();
    act(() => handle.syncAutoRoute(true, AUTO_ROUTE_SLASH));
    act(() => handle.setPromptBody("/superpowers-writing-plans", "目标：\n涉及模块/文件："));
    act(() => handle.syncAutoRoute(false, AUTO_ROUTE_SLASH));

    expect(editor.querySelector(AUTO_ROUTE_BADGE_SELECTOR)).toBeNull();
    expect(handle.serialize()).toBe("/superpowers-writing-plans\n\n目标：\n涉及模块/文件：");
    // 首行是用户选中的技能，而非路由入口
    expect(handle.serialize().startsWith(AUTO_ROUTE_SLASH)).toBe(false);
    expect(handle.hasExplicitSkill()).toBe(true);
  });

  it("模板正文非空 → 剥掉路由头后仍非空（能通过提交侧的空输入拦截）", () => {
    const { handle } = setupEditor();
    act(() => handle.setPromptBody("", "想解决的问题/想法："));
    act(() => handle.syncAutoRoute(true, AUTO_ROUTE_SLASH));
    expect(stripAutoRoutePrefix(handle.serialize())).toBe("想解决的问题/想法：");
  });
});

describe("PromptEditorHandle.hasExplicitSkill", () => {
  it("空输入 → false", () => {
    const { handle } = setupEditor();
    expect(handle.hasExplicitSkill()).toBe(false);
  });

  it("只有 badge → false（badge 不算用户手选的技能）", () => {
    const { handle } = setupEditor();
    act(() => handle.syncAutoRoute(true, AUTO_ROUTE_SLASH));
    expect(handle.hasExplicitSkill()).toBe(false);
  });

  it("用户手插 slash 技能 → true", () => {
    const { handle, editor } = setupEditor();
    editor.appendChild(document.createTextNode("/superpowers-brainstorming 想法"));
    expect(handle.hasExplicitSkill()).toBe(true);
  });

  it("普通正文 → false", () => {
    const { handle, editor } = setupEditor();
    editor.appendChild(document.createTextNode("加个复选框"));
    expect(handle.hasExplicitSkill()).toBe(false);
  });

  it("badge + 手选技能同时存在 → true（badge 被剥掉后仍以 slash 开头）", () => {
    const { handle, editor } = setupEditor();
    editor.appendChild(document.createTextNode("/gstack-review 看下分支"));
    act(() => handle.syncAutoRoute(true, AUTO_ROUTE_SLASH));
    expect(handle.hasExplicitSkill()).toBe(true);
  });
});

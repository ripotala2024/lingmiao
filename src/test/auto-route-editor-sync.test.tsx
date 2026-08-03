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

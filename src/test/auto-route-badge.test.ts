import { describe, it, expect, beforeEach } from "vitest";
import {
  syncAutoRouteBadge,
  createAutoRouteBadge,
  editorTextWithoutBadge,
  serializeEditor,
  AUTO_ROUTE_BADGE_SELECTOR,
} from "../components/new-task/PromptEditor";
import { AUTO_ROUTE_SLASH } from "../config/quickSkills";

// badge 的归属权：开关是唯一数据源，badge 只是它在输入区的可视化映射。
// 契约锁死「不可编辑 / 幂等同步 / 不污染正文 / 序列化成 slash 头」四件事。
describe("智能路由 badge 同步", () => {
  let editor: HTMLDivElement;

  beforeEach(() => {
    editor = document.createElement("div");
    editor.contentEditable = "true";
  });

  function badge() {
    return editor.querySelector<HTMLElement>(AUTO_ROUTE_BADGE_SELECTOR);
  }

  it("开启时在最前面插入 badge，并补一个空格分隔正文", () => {
    editor.appendChild(document.createTextNode("加个复选框"));
    syncAutoRouteBadge(editor, true, AUTO_ROUTE_SLASH);

    expect(badge()).not.toBeNull();
    expect(badge()!.textContent).toBe(AUTO_ROUTE_SLASH);
    // badge 必须是首个子节点，序列化时才是提示词头部
    expect(editor.firstChild).toBe(badge());
    expect(editor.textContent).toBe(`${AUTO_ROUTE_SLASH} 加个复选框`);
  });

  it("badge 不可编辑（原子块，不能被光标进入或部分删除）", () => {
    syncAutoRouteBadge(editor, true, AUTO_ROUTE_SLASH);
    expect(badge()!.getAttribute("contenteditable")).toBe("false");
  });

  it("不带 data-file-path，避免被 @提及 chip 的退格逻辑当成可删除 chip", () => {
    syncAutoRouteBadge(editor, true, AUTO_ROUTE_SLASH);
    expect(badge()!.dataset.filePath).toBeUndefined();
  });

  it("关闭时移除 badge 及其后随空格，正文完好", () => {
    editor.appendChild(document.createTextNode("加个复选框"));
    syncAutoRouteBadge(editor, true, AUTO_ROUTE_SLASH);
    syncAutoRouteBadge(editor, false, AUTO_ROUTE_SLASH);

    expect(badge()).toBeNull();
    expect(editor.textContent).toBe("加个复选框");
  });

  it("反复开关不攒空格、不重复插入（幂等）", () => {
    editor.appendChild(document.createTextNode("正文"));
    for (let i = 0; i < 5; i++) {
      syncAutoRouteBadge(editor, true, AUTO_ROUTE_SLASH);
      syncAutoRouteBadge(editor, true, AUTO_ROUTE_SLASH);
      syncAutoRouteBadge(editor, false, AUTO_ROUTE_SLASH);
      syncAutoRouteBadge(editor, false, AUTO_ROUTE_SLASH);
    }
    expect(badge()).toBeNull();
    expect(editor.textContent).toBe("正文");

    syncAutoRouteBadge(editor, true, AUTO_ROUTE_SLASH);
    expect(editor.querySelectorAll(AUTO_ROUTE_BADGE_SELECTOR)).toHaveLength(1);
    expect(editor.textContent).toBe(`${AUTO_ROUTE_SLASH} 正文`);
  });

  it("空编辑器上开关也不报错，且正文仍为空", () => {
    syncAutoRouteBadge(editor, true, AUTO_ROUTE_SLASH);
    expect(badge()).not.toBeNull();
    expect(editorTextWithoutBadge(editor).trim()).toBe("");

    syncAutoRouteBadge(editor, false, AUTO_ROUTE_SLASH);
    expect(editor.textContent).toBe("");
  });
});

describe("editorTextWithoutBadge", () => {
  it("badge 不计入正文——只有 badge 时应判定为空输入", () => {
    const editor = document.createElement("div");
    syncAutoRouteBadge(editor, true, AUTO_ROUTE_SLASH);
    expect(editorTextWithoutBadge(editor).trim()).toBe("");
  });

  it("有正文时剥掉 badge 只留正文", () => {
    const editor = document.createElement("div");
    editor.appendChild(document.createTextNode("做个工具"));
    syncAutoRouteBadge(editor, true, AUTO_ROUTE_SLASH);
    expect(editorTextWithoutBadge(editor).trim()).toBe("做个工具");
  });

  it("无 badge 时等价于 textContent", () => {
    const editor = document.createElement("div");
    editor.appendChild(document.createTextNode("做个工具"));
    expect(editorTextWithoutBadge(editor)).toBe("做个工具");
  });
});

describe("serializeEditor 处理 badge", () => {
  it("badge 序列化成 slash 头 + 空行 + 正文", () => {
    const editor = document.createElement("div");
    editor.appendChild(document.createTextNode("加个复选框"));
    syncAutoRouteBadge(editor, true, AUTO_ROUTE_SLASH);

    const out = serializeEditor(editor);
    expect(out.startsWith(`${AUTO_ROUTE_SLASH}\n\n`)).toBe(true);
    expect(out).toContain("加个复选框");
    // 头部只出现一次
    expect(out.split(AUTO_ROUTE_SLASH)).toHaveLength(2);
  });

  it("无 badge 时不产出路由头", () => {
    const editor = document.createElement("div");
    editor.appendChild(document.createTextNode("加个复选框"));
    expect(serializeEditor(editor)).toBe("加个复选框");
  });

  it("只有 badge 无正文时，去掉头部后为空（提交侧据此判定空输入）", () => {
    const editor = document.createElement("div");
    syncAutoRouteBadge(editor, true, AUTO_ROUTE_SLASH);
    const out = serializeEditor(editor);
    expect(out.replace(AUTO_ROUTE_SLASH, "").trim()).toBe("");
  });
});

describe("createAutoRouteBadge", () => {
  it("文本即 slashName，并带 data-auto-route 供选择器定位", () => {
    const b = createAutoRouteBadge(AUTO_ROUTE_SLASH);
    expect(b.textContent).toBe(AUTO_ROUTE_SLASH);
    expect(b.dataset.autoRoute).toBe(AUTO_ROUTE_SLASH);
  });
});

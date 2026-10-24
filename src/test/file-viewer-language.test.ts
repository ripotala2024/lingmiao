import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { loadLanguageExtension } from "../components/file-viewer/languageExtensions";

describe("file viewer language extensions", () => {
  it("parses Vue SFC template, TypeScript, and style sections", async () => {
    const extension = await loadLanguageExtension("Component.VUE");
    const doc = `<template><p>{{ message }}</p></template>
<script setup lang="ts">const count: number = 1</script>
<style>.message { color: red }</style>`;
    const state = EditorState.create({ doc, extensions: [extension] });

    // syntaxTree() 只返回「已经解析到」的部分：mixed parser 展开嵌套语言
    // (模板插值 / TS / CSS) 受隐式时间预算约束，并发高时会退化成 Text/Script，
    // 让这个断言间歇性失败。ensureSyntaxTree 给出显式预算，解析确定完成。
    const tree = ensureSyntaxTree(state, doc.length, 5000);
    expect(tree, "parser did not finish within the budget").not.toBeNull();
    const shape = tree!.toString();

    expect(shape).toContain("Interpolation");
    expect(shape).toContain("TypeAnnotation");
    expect(shape).toContain("StyleSheet");
  });
});

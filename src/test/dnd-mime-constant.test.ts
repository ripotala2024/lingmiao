import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LINGMIAO_FILE_MIME } from "../components/file-explorer/dragUtils";

/** 本文件自身要写出旧字面量才能钉住回归，扫描时排除。 */
const SELF = "src/test/dnd-mime-constant.test.ts";

function trackedSources(): string[] {
  return execFileSync("git", ["ls-files", "src"], { encoding: "utf8" })
    .split("\n")
    .filter((f) => /\.(ts|tsx|css)$/.test(f) && f !== SELF);
}

function filesMatching(pattern: RegExp): string[] {
  return trackedSources().filter((f) => pattern.test(readFileSync(f, "utf8")));
}

describe("file drag MIME type has a single source", () => {
  it("is namespaced to lingmiao", () => {
    expect(LINGMIAO_FILE_MIME).toBe("application/x-lingmiao-file");
  });

  it.each(["src/components/TerminalView.tsx", "src/components/new-task/PromptEditor.tsx"])(
    "%s imports the constant instead of hardcoding the MIME",
    (file) => {
      const src = readFileSync(file, "utf8");
      expect(src).not.toContain("application/x-nezha-file");
      expect(src).toContain("LINGMIAO_FILE_MIME");
    },
  );

  // 一半文件改了 MIME、另一半没改，setData/getData 会静默对不上，拖拽无声失效。
  it("no file hardcodes the legacy MIME", () => {
    expect(filesMatching(/application\/x-nezha-file/)).toEqual([]);
  });
});

describe("terminal host css classes agree between stylesheet and mount points", () => {
  // class 字符串散在 App.css + 3 个组件里，前缀改一半就丢样式（滚动条、选区）。
  it("no file uses the legacy nezha- class prefix", () => {
    expect(filesMatching(/nezha-(xterm-host|shell-xterm-host|xterm-scrolling)/)).toEqual([]);
  });

  it("every class the components mount is styled in App.css", () => {
    const css = readFileSync("src/App.css", "utf8");
    for (const cls of [
      "lingmiao-xterm-host",
      "lingmiao-shell-xterm-host",
      "lingmiao-xterm-scrolling",
    ]) {
      expect(css, `${cls} missing from App.css`).toContain(`.${cls}`);
    }
    expect(readFileSync("src/components/TerminalView.tsx", "utf8")).toContain(
      "lingmiao-xterm-host",
    );
    expect(readFileSync("src/components/ShellTerminalPanel.tsx", "utf8")).toContain(
      "lingmiao-shell-xterm-host",
    );
  });
});

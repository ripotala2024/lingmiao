import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { APP_SETTINGS_CHANGED_EVENT } from "../components/app-settings/types";

describe("terminal reacts to the shared app-settings event", () => {
  it("TerminalView listens on APP_SETTINGS_CHANGED_EVENT, not a stale literal", () => {
    const src = readFileSync("src/components/TerminalView.tsx", "utf8");
    expect(src).not.toContain("nezha:app-settings-changed");
    expect(src).toContain("APP_SETTINGS_CHANGED_EVENT");
  });

  it("the shared event name is namespaced to lingmiao", () => {
    expect(APP_SETTINGS_CHANGED_EVENT).toBe("lingmiao:app-settings-changed");
  });

  // 失配的本质是「同一个事件名在不同文件取了不同值」。只盯 TerminalView 挡不住
  // 下一处复制粘贴，所以扫全库：app-settings-changed 这个事件名只许有一种写法。
  it("no file hardcodes a divergent app-settings event name", () => {
    const SELF = "src/test/terminal-settings-event.test.ts";
    const files = execFileSync("git", ["ls-files", "src"], { encoding: "utf8" })
      .split("\n")
      // 排除本文件：上面的用例必须写出旧字面量才能钉住回归，否则自扫自己
      .filter((f) => /\.(ts|tsx)$/.test(f) && f !== SELF);
    const offenders = files.flatMap((file) => {
      const matches = readFileSync(file, "utf8").match(/"[\w-]+:app-settings-changed"/g) ?? [];
      return matches
        .filter((literal) => literal !== `"${APP_SETTINGS_CHANGED_EVENT}"`)
        .map((literal) => `${file}: ${literal}`);
    });
    expect(offenders).toEqual([]);
  });
});

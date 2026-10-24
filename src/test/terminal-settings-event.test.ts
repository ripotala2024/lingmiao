import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { APP_SETTINGS_CHANGED_EVENT } from "../components/app-settings/types";

/** 本文件自身要写出旧字面量才能钉住回归，扫描时排除。 */
const SELF = "src/test/terminal-settings-event.test.ts";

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
    const files = execFileSync("git", ["ls-files", "src"], { encoding: "utf8" })
      .split("\n")
      .filter((f) => /\.(ts|tsx)$/.test(f) && f !== SELF);
    const offenders = files.flatMap((file) =>
      (readFileSync(file, "utf8").match(/"[\w-]+:app-settings-changed"/g) ?? [])
        .filter((literal) => literal !== `"${APP_SETTINGS_CHANGED_EVENT}"`)
        .map((literal) => `${file}: ${literal}`),
    );
    expect(offenders).toEqual([]);
  });
});

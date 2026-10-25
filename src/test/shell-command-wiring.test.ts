import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * 接线护栏：`OPEN_AGENT_UPGRADE_EVENT` / `OPEN_HAPPY_LOGIN_EVENT` 两端都必须走
 * `shellCommandEvent.ts`，不许任何组件自己 `addEventListener` 或裸 `dispatchEvent`。
 *
 * 为什么要在源码层面钉：绕过那个模块的写法在单元测试里看不出问题——它照样「能跑」，
 * 只是在多项目挂载时每个终端各跑一遍，在无项目时完全静默。两种后果都要用户在真机上
 * 特定状态下才撞到，回归了不会有别的测试变红。
 *
 * 全量扫 `git ls-files` 而不是写死文件清单：新增的派发方同样要被这条管住。
 */

const LISTENER_ALLOWED = new Set([
  "src/components/app-settings/shellCommandEvent.ts", // 接收端本体
  // 监听 happy 登录只为关掉设置对话框，不执行命令——不该被 visible 守卫，
  // 也不该登记成接收端。
  "src/components/SidebarFooterActions.tsx",
]);

const DISPATCH_ALLOWED = new Set([
  "src/components/app-settings/shellCommandEvent.ts", // 派发端本体
]);

/** 测试自身要直接拿事件常量断言 detail 形状，不在护栏管辖范围内。 */
const SCOPE_PREFIX = "src/";
const SCOPE_SKIP_PREFIX = "src/test/";

function sourceFiles(): string[] {
  return execFileSync("git", ["ls-files", "src"], { encoding: "utf8" })
    .split("\n")
    .filter(Boolean)
    .filter((f) => f.startsWith(SCOPE_PREFIX) && !f.startsWith(SCOPE_SKIP_PREFIX))
    .filter((f) => f.endsWith(".ts") || f.endsWith(".tsx"));
}

function read(file: string): string {
  return readFileSync(file, "utf8");
}

/**
 * 就近匹配而非整文件匹配：`types.ts` 里既有这两个常量的定义，也有 `dispatchEvent`
 * （派发的是 `OPEN_APP_SETTINGS_EVENT`，另一条通路）。整文件匹配会把它误报成违例。
 */
const DISPATCH_OF_OUR_EVENT =
  /dispatchEvent\((?:[^;]{0,200}?)OPEN_(?:AGENT_UPGRADE|HAPPY_LOGIN)_EVENT/;

describe("shell 命令事件接线", () => {
  it("只有 shellCommandEvent 与对话框关闭逻辑监听这两个事件", () => {
    const offenders = sourceFiles().filter((file) => {
      if (LISTENER_ALLOWED.has(file)) return false;
      return /addEventListener\(\s*OPEN_(AGENT_UPGRADE|HAPPY_LOGIN)_EVENT/.test(read(file));
    });
    expect(offenders).toEqual([]);
  });

  it("只有 shellCommandEvent 派发这两个事件", () => {
    const offenders = sourceFiles().filter((file) => {
      if (DISPATCH_ALLOWED.has(file)) return false;
      return DISPATCH_OF_OUR_EVENT.test(read(file));
    });
    expect(offenders).toEqual([]);
  });

  it("接收端在 ProjectPage 里以 visible 为开关", () => {
    expect(read("src/components/ProjectPage.tsx")).toMatch(
      /useShellCommandReceiver\(\{\s*enabled: visible/,
    );
  });
});

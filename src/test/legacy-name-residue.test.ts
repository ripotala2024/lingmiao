import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * 2026-10 命名清理的收口护栏：旧产品名只允许活在有明确理由的地方。
 * 每一项都对应 docs/superpowers/specs/2026-10-24-nezha-rename-cleanup-design.md
 * 里一条保留决定，且该文件内就地写了注释说明原因。
 * 往这个列表里加条目前，先在目标文件写下为什么。
 */
const ALLOWED = new Set([
  // 外部契约：值已写进用户的全局配置或外部服务，改了就失联（spec §3.1 / §4.2）
  "src-tauri/tauri.conf.json", // identifier：改了等于用户数据与通知权限换位置
  "src-tauri/src/hooks.rs", // _nezha_managed 标记 + Codex 块 begin/end
  "src-tauri/src/lingmiao-hook.mjs", // NEZHA_TASK_ID / EVENT_DIR / AGENT
  "src-tauri/src/pty.rs", // 同上三个环境变量的注入侧
  "src-tauri/src/notification.rs", // nezha.hanshutx.com：真实外部服务端点
  "src-tauri/src/happy.rs", // X-Happy-Client 发给 happy 服务端的标识

  // Legacy 迁移路径：删了老用户的配置/数据读不到（spec §4.3）
  "src-tauri/src/config.rs", // 项目级 .nezha → .lingmiao 就地迁移
  "src-tauri/src/storage.rs", // ~/.nezha → ~/.lingmiao 全局迁移
  "src-tauri/src/lingmiao_init.rs", // rc 里的旧 `# added by nezha` 标记识别
  ".gitignore", // 老用户仓库里可能还有 .nezha

  // 旧 localStorage key 常量：读取点回落用（spec §4.4）
  "src/App.tsx",
  "src/components/FileExplorer.tsx",
  "src/components/FileViewer.tsx",
  "src/components/git-view/GitFileBrowser.tsx",
  "src/hooks/useGitRoots.ts",

  // 描述上述契约与迁移的文档 / 注释：提到旧名是为了解释它为何保留
  "knowledge/references/agent-hooks-support.md", // NEZHA_* 变量与 marker 的说明
  "src-tauri/src/lib.rs", // ~/.nezha → ~/.lingmiao 全局迁移的调用点注释
  "src/utils/legacyStorage.ts", // 旧 localStorage key 回落的模块说明

  // 指代上游仓库 hanshuaikang/nezha 的事实陈述（spec §4.5 / §4.6）
  "src/i18n.tsx", // appSettings.starHint
  "src/components/app-settings/thanks-data.ts", // 贡献者数据来源 + 官网
  "README.md", // CI / Release / Stars badge、ProductHunt、HelloGitHub
  "README_EN.md", // 同上
  "AGENTS.md", // 「上游 nezha 的硬性流程」
  "CHANGELOG.md", // 历史条目是当时的真实记录
  ".claude/skills/run-release/SKILL.md", // upstream 遥控名

  // 本次新建的审计 / 回归测试：断言里必须写出旧名才能钉住回归
  "src/test/legacy-name-residue.test.ts",
  "src/test/legacy-storage.test.ts",
  "src/test/terminal-settings-event.test.ts",
  "src/test/dnd-mime-constant.test.ts",
  "src/test/i18n-keys.test.ts",
]);

/** docs/ 下全是归档（历史 spec / plan / release notes），不改才有存档价值。 */
const ALLOWED_PREFIXES = ["docs/"];

function trackedFiles(): string[] {
  return execFileSync("git", ["ls-files"], { encoding: "utf8" }).split("\n").filter(Boolean);
}

describe("legacy product name residue audit", () => {
  it("only survives where a documented decision keeps it", () => {
    const unexpected = trackedFiles().filter((f) => {
      if (ALLOWED.has(f) || ALLOWED_PREFIXES.some((p) => f.startsWith(p))) return false;
      try {
        return /nezha/i.test(readFileSync(f, "utf8"));
      } catch {
        return false; // 二进制 / 不可读文件跳过
      }
    });
    expect(unexpected).toEqual([]);
  });

  it("no file name still carries the old product name", () => {
    const named = trackedFiles().filter(
      (f) => /nezha/i.test(f) && !ALLOWED_PREFIXES.some((p) => f.startsWith(p)),
    );
    expect(named).toEqual([]);
  });

  // 白名单会随清理推进而缩短；条目指向的文件没了就该一并删掉，
  // 否则它会默默给一个新建的同名文件开后门。
  it("has no stale allowlist entries", () => {
    const tracked = new Set(trackedFiles());
    expect([...ALLOWED].filter((f) => !tracked.has(f))).toEqual([]);
  });

  // 白名单是「允许」不是「必须」：某个文件清干净了，就从列表里删掉。
  it("lists only files that actually still contain the old name", () => {
    const pointless = [...ALLOWED].filter((f) => {
      try {
        return !/nezha/i.test(readFileSync(f, "utf8"));
      } catch {
        return false;
      }
    });
    expect(pointless).toEqual([]);
  });
});

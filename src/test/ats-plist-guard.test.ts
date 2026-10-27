import { readFileSync, existsSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * ATS 例外的存在性护栏。
 *
 * **这条测试锁的是一个开发期永不出现的 bug。** macOS 的 App Transport Security
 * 只约束打进 .app bundle 的应用，而 `pnpm tauri dev` 跑的是 target/debug 下的裸
 * 二进制——所以删掉这个键，开发期一切正常，CI 的单测也全过，只有用户拿到打包版
 * 后「打开远程 CloudCLI 白屏」。
 *
 * 失败表现没有任何一处指向真因：
 * · 页面白屏不报错（请求在网络层被拒，页面脚本抛不出异常，console 是干净的）
 * · 设置面板同时显示「在线 · <版本号>」——health 探测走 Rust 的 reqwest，
 *   不受 ATS 约束。于是「面板说通、点开白屏」
 * · 浏览器打开同一地址完全正常（浏览器不走应用级 ATS）
 *
 * 2026-10-27 实测闭环：同一个 release 包，只往 Info.plist 加 NSAllowsArbitraryLoads
 * 并重签，白屏立刻变正常；二进制一个字节没动。
 */
const PLIST = "src-tauri/Info.plist";

describe("macOS ATS 例外", () => {
  it("src-tauri/Info.plist 必须存在", () => {
    // bundler 把它合并进生成的 Info.plist（不是全量替换）。文件没了就等于
    // 静默回到「远程机一律白屏」，而本机 CloudCLI 仍正常——localhost 被 ATS 豁免，
    // 所以开发者自测很可能只试本机、完全不触发。
    expect(existsSync(PLIST), `${PLIST} 不存在：远程 CloudCLI 会白屏`).toBe(true);
  });

  it("声明了 NSAllowsArbitraryLoads", () => {
    const xml = readFileSync(PLIST, "utf8");
    expect(xml).toContain("NSAppTransportSecurity");
    // 用户自备的远程机通常是「公网 IP + 裸端口 + 明文 http」，地址在编译期不可知，
    // 所以不能用 NSExceptionDomains 白名单。
    expect(xml).toContain("NSAllowsArbitraryLoads");
    // 键后面得真是 true——PlistBuddy 写 false 或漏掉 <true/> 都是静默失效。
    expect(xml).toMatch(/NSAllowsArbitraryLoads<\/key>\s*<true\/>/);
  });

  it("写明了原因", () => {
    // 这个键看起来像「把安全防护关掉」，没有理由说明的话，下一个做安全审查的人
    // 会直接删掉它，而删除的后果要等用户装上打包版才看得到。
    const xml = readFileSync(PLIST, "utf8");
    expect(xml).toMatch(/白屏/);
    expect(xml).toMatch(/bundle/);
  });
});

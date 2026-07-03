import { describe, it, expect } from "vitest";
import { deriveRepoName } from "../utils/gitUrl";

describe("deriveRepoName", () => {
  it("https 去 .git 后缀", () => {
    expect(deriveRepoName("https://github.com/foo/bar.git")).toBe("bar");
  });

  it("https 无 .git 后缀", () => {
    expect(deriveRepoName("https://github.com/foo/bar")).toBe("bar");
  });

  it("scp-like（git@host:foo/bar.git）", () => {
    expect(deriveRepoName("git@github.com:foo/bar.git")).toBe("bar");
  });

  it("scp-like 无路径斜杠（git@host:bar.git）", () => {
    expect(deriveRepoName("git@github.com:bar.git")).toBe("bar");
  });

  it("尾斜杠", () => {
    expect(deriveRepoName("https://github.com/foo/bar/")).toBe("bar");
  });

  it("ssh 带端口", () => {
    expect(deriveRepoName("ssh://git@host:22/foo/baz.git")).toBe("baz");
  });

  it("剥离 query / fragment", () => {
    expect(deriveRepoName("https://github.com/foo/bar.git?ref=x#frag")).toBe("bar");
  });

  it("去首尾空白", () => {
    expect(deriveRepoName("  https://github.com/foo/bar.git  ")).toBe("bar");
  });

  it("空串 / 纯空白返回 null", () => {
    expect(deriveRepoName("")).toBeNull();
    expect(deriveRepoName("   ")).toBeNull();
  });

  it("只有 scheme/host、无仓库路径返回 null", () => {
    expect(deriveRepoName("https://")).toBeNull();
    expect(deriveRepoName("/")).toBeNull();
  });

  it("含 .. 返回 null", () => {
    expect(deriveRepoName("https://github.com/foo/..")).toBeNull();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadWithLegacyKey, readWithLegacyKey } from "../utils/legacyStorage";

describe("readWithLegacyKey", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it("prefers the new key when it already has a value", () => {
    localStorage.setItem("lingmiao:k", "new");
    localStorage.setItem("nezha:k", "old");
    expect(readWithLegacyKey("lingmiao:k", "nezha:k")).toBe("new");
    expect(localStorage.getItem("nezha:k")).toBe("old"); // 新值在就别动旧键
  });

  it("migrates the legacy value once and drops the legacy key", () => {
    localStorage.setItem("nezha:k", "old");
    expect(readWithLegacyKey("lingmiao:k", "nezha:k")).toBe("old");
    expect(localStorage.getItem("lingmiao:k")).toBe("old");
    expect(localStorage.getItem("nezha:k")).toBeNull();
  });

  it("returns null when neither key exists", () => {
    expect(readWithLegacyKey("lingmiao:k", "nezha:k")).toBeNull();
  });

  it("preserves an empty-string value rather than treating it as absent", () => {
    localStorage.setItem("nezha:k", "");
    expect(readWithLegacyKey("lingmiao:k", "nezha:k")).toBe("");
    expect(localStorage.getItem("lingmiao:k")).toBe("");
  });

  // 隐私模式 / 配额耗尽下 localStorage 会抛。调用方拿到 null 就走各自的默认值，
  // 一个读偏好的辅助函数不该让整个面板挂掉。
  it("returns null instead of throwing when storage is unavailable", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    expect(readWithLegacyKey("lingmiao:k", "nezha:k")).toBeNull();
  });

  // 搬迁失败（写新键抛配额错）不能把旧值也丢掉——宁可下次启动再试一次。
  it("still returns the legacy value when promoting it fails", () => {
    localStorage.setItem("nezha:k", "old");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });
    expect(readWithLegacyKey("lingmiao:k", "nezha:k")).toBe("old");
    expect(localStorage.getItem("nezha:k")).toBe("old");
  });
});

describe("loadWithLegacyKey", () => {
  beforeEach(() => localStorage.clear());

  // 多数偏好走 utils.load（JSON 反序列化），裸字符串回落会把 JSON 原文当成值。
  it("migrates then parses the legacy json value", () => {
    localStorage.setItem("nezha.k", JSON.stringify({ mode: "list" }));
    expect(loadWithLegacyKey("lingmiao.k", "nezha.k", null)).toEqual({ mode: "list" });
    expect(localStorage.getItem("nezha.k")).toBeNull();
    expect(localStorage.getItem("lingmiao.k")).toBe('{"mode":"list"}');
  });

  it("falls back to the default when neither key exists", () => {
    expect(loadWithLegacyKey("lingmiao.k", "nezha.k", "tree")).toBe("tree");
  });

  it("prefers the new key over the legacy one", () => {
    localStorage.setItem("lingmiao.k", JSON.stringify(false));
    localStorage.setItem("nezha.k", JSON.stringify(true));
    expect(loadWithLegacyKey("lingmiao.k", "nezha.k", true)).toBe(false);
  });

  // load() 对 "false" / 0 这类 falsy JSON 必须原样返回，不能退回 fallback。
  it("returns a stored false rather than the default", () => {
    localStorage.setItem("nezha.k", JSON.stringify(false));
    expect(loadWithLegacyKey("lingmiao.k", "nezha.k", true)).toBe(false);
  });
});

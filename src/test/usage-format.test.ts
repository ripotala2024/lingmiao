import { describe, it, expect } from "vitest";
import { formatUsd, formatLimit } from "../utils/usage-format";

describe("formatUsd", () => {
  it("≥ 1 → 2 位小数 + 千分位", () => {
    expect(formatUsd(1234.5678)).toBe("$1,234.57");
    expect(formatUsd(68.28)).toBe("$68.28");
    expect(formatUsd(1)).toBe("$1.00");
  });
  it("< 1 且 > 0 → 4 位小数", () => {
    expect(formatUsd(0.0034)).toBe("$0.0034");
    expect(formatUsd(0.9999)).toBe("$0.9999");
  });
  it("0 → $0.00", () => {
    expect(formatUsd(0)).toBe("$0.00");
  });
});

describe("formatLimit", () => {
  it("null → 无限", () => {
    expect(formatLimit(null)).toBe("无限");
  });
  it("数字 → 走 formatUsd", () => {
    expect(formatLimit(100)).toBe("$100.00");
  });
});

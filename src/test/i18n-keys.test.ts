import { describe, expect, it } from "vitest";
import { translations } from "../i18n";

/** starHint 指代上游仓库 hanshuaikang/nezha，是事实陈述，不是产品名残留。 */
const LEGACY_NAME_ALLOWED_KEYS = new Set(["appSettings.starHint"]);

describe("translation dictionaries", () => {
  it("has identical key sets across languages", () => {
    const en = Object.keys(translations.en).sort();
    const zh = Object.keys(translations.zh).sort();
    expect(zh).toEqual(en);
  });

  it("no longer carries the dead nezhaDescription key", () => {
    expect(translations.en["appSettings.nezhaDescription"]).toBeUndefined();
    expect(translations.zh["appSettings.nezhaDescription"]).toBeUndefined();
    expect(translations.en["appSettings.lingmiaoDescription"]).toBeTruthy();
    expect(translations.zh["appSettings.lingmiaoDescription"]).toBeTruthy();
  });

  it("keeps product-name copy free of the old name", () => {
    const offenders: string[] = [];
    for (const [lang, dict] of Object.entries(translations)) {
      for (const [key, value] of Object.entries(dict)) {
        if (LEGACY_NAME_ALLOWED_KEYS.has(key)) continue;
        if (value.toLowerCase().includes("nezha")) offenders.push(`${lang}/${key}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  // 托盘菜单在 webview 加载前显示 Rust 侧的兜底文案，加载后被前端词典覆盖。
  // 两边不一致时用户会看到标签跳变。
  it("tray labels agree with the rust fallback", () => {
    expect(translations.en["tray.showApp"]).toBe("Show LingMiao");
    expect(translations.zh["tray.showApp"]).toBe("显示灵妙");
  });
});

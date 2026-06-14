export type AppPlatform = "windows" | "macos" | "other";

type PlatformNavigator = Pick<Navigator, "platform" | "userAgent">;

export function detectAppPlatform(currentNavigator: PlatformNavigator | undefined = globalThis.navigator): AppPlatform {
  if (!currentNavigator) {
    return "other";
  }

  const platform = currentNavigator.platform.toLowerCase();
  const userAgent = currentNavigator.userAgent.toLowerCase();

  if (platform.includes("win") || userAgent.includes("windows")) {
    return "windows";
  }

  if (platform.includes("mac") || userAgent.includes("mac os")) {
    return "macos";
  }

  return "other";
}

export const APP_PLATFORM = detectAppPlatform();

// 旧角标（依赖 Anthropic CLI / Codex）— 不在 Windows 上启用
export const ENABLE_AGENT_USAGE_INSIGHTS = APP_PLATFORM !== "windows";

// 灵妙用量（纯 HTTP）— 全平台启用
export const ENABLE_LINGMIAO_USAGE = true;

export function isAppleWebKit(currentNavigator: PlatformNavigator | undefined = globalThis.navigator): boolean {
  return currentNavigator?.userAgent.includes("AppleWebKit") ?? false;
}

export const IS_MAC_WEBKIT = APP_PLATFORM === "macos" && isAppleWebKit();
export const IS_OTHER_WEBKIT = APP_PLATFORM === "other" && isAppleWebKit();

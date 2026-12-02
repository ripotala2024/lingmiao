import { useEffect, useState, type ReactNode } from "react";
import { Settings, Moon, Sun } from "lucide-react";
import type {
  ThemeMode,
  ThemeVariant,
  TerminalFontSize,
  TerminalScrollback,
  TaskDisplayWindow,
  FontFamily,
} from "../types";
import { AppSettingsDialog } from "./AppSettingsDialog";
import {
  OPEN_APP_SETTINGS_EVENT,
  OPEN_HAPPY_LOGIN_EVENT,
  type OpenAppSettingsDetail,
} from "./app-settings/types";
import { ENABLE_LINGMIAO_USAGE } from "../platform";
import { UsagePopover } from "./UsagePopover";
import { useI18n } from "../i18n";
import s from "../styles";

export function SidebarFooterActions({
  projectId,
  extraActions,
  themeVariant,
  themeMode,
  systemPrefersDark,
  onThemeModeChange,
  onToggleTheme,
  terminalFontSize,
  onTerminalFontSizeChange,
  taskDisplayWindow,
  onTaskDisplayWindowChange,
  attentionBadge,
  onAttentionBadgeChange,
  terminalScrollback,
  onTerminalScrollbackChange,
  openFilePanelOnProjectOpen,
  onOpenFilePanelChange,
  uiFontFamily,
  onUiFontFamilyChange,
  monoFontFamily,
  onMonoFontFamilyChange,
}: {
  /**
   * 所属项目；欢迎页宿主不传。`OPEN_APP_SETTINGS_EVENT` 只在作用域匹配时响应，
   * 避免多个同时挂载的 ProjectPage 各开一个设置对话框（见 OpenAppSettingsDetail）。
   */
  projectId?: string;
  extraActions?: ReactNode;
  themeVariant: ThemeVariant;
  themeMode: ThemeMode;
  systemPrefersDark: boolean;
  onThemeModeChange: (mode: ThemeMode) => void;
  onToggleTheme: () => void;
  terminalFontSize: TerminalFontSize;
  onTerminalFontSizeChange: (size: TerminalFontSize) => void;
  taskDisplayWindow: TaskDisplayWindow;
  onTaskDisplayWindowChange: (window: TaskDisplayWindow) => void;
  attentionBadge: boolean;
  onAttentionBadgeChange: (enabled: boolean) => void;
  terminalScrollback: TerminalScrollback;
  onTerminalScrollbackChange: (value: TerminalScrollback) => void;
  openFilePanelOnProjectOpen: boolean;
  onOpenFilePanelChange: (enabled: boolean) => void;
  uiFontFamily: FontFamily;
  onUiFontFamilyChange: (family: FontFamily) => void;
  monoFontFamily: FontFamily;
  onMonoFontFamilyChange: (family: FontFamily) => void;
}) {
  const { t } = useI18n();
  const [showAppSettings, setShowAppSettings] = useState(false);
  const isDark = themeVariant === "dark" || themeVariant === "midnight";

  useEffect(() => {
    const open = (event: Event) => {
      const target = (event as CustomEvent<OpenAppSettingsDetail | undefined>).detail?.projectId;
      if (target !== projectId) return;
      setShowAppSettings(true);
    };
    window.addEventListener(OPEN_APP_SETTINGS_EVENT, open);
    return () => window.removeEventListener(OPEN_APP_SETTINGS_EVENT, open);
  }, [projectId]);

  // 触发 Happy 登录时关闭设置弹窗，让出底部内嵌 shell。
  useEffect(() => {
    const close = () => setShowAppSettings(false);
    window.addEventListener(OPEN_HAPPY_LOGIN_EVENT, close);
    return () => window.removeEventListener(OPEN_HAPPY_LOGIN_EVENT, close);
  }, []);

  return (
    <>
      <div style={s.sidebarFooterActions}>
        <button
          style={s.sidebarIconBtn}
          title={t("appSettings.title")}
          onClick={() => setShowAppSettings(true)}
        >
          <Settings size={14} strokeWidth={1.6} color="var(--text-hint)" />
        </button>
        <button
          style={s.sidebarIconBtn}
          title={isDark ? t("theme.switchToLight") : t("theme.switchToDark")}
          onClick={onToggleTheme}
        >
          {isDark ? (
            <Sun size={14} strokeWidth={1.8} color="var(--text-hint)" />
          ) : (
            <Moon size={14} strokeWidth={1.8} color="var(--text-hint)" />
          )}
        </button>
        {extraActions}
        {ENABLE_LINGMIAO_USAGE ? <UsagePopover projectId={projectId} /> : null}
      </div>

      {showAppSettings && (
        <AppSettingsDialog
          themeVariant={themeVariant}
          themeMode={themeMode}
          systemPrefersDark={systemPrefersDark}
          onThemeModeChange={onThemeModeChange}
          terminalFontSize={terminalFontSize}
          onTerminalFontSizeChange={onTerminalFontSizeChange}
          taskDisplayWindow={taskDisplayWindow}
          onTaskDisplayWindowChange={onTaskDisplayWindowChange}
          attentionBadge={attentionBadge}
          onAttentionBadgeChange={onAttentionBadgeChange}
          terminalScrollback={terminalScrollback}
          onTerminalScrollbackChange={onTerminalScrollbackChange}
          openFilePanelOnProjectOpen={openFilePanelOnProjectOpen}
          onOpenFilePanelChange={onOpenFilePanelChange}
          uiFontFamily={uiFontFamily}
          onUiFontFamilyChange={onUiFontFamilyChange}
          monoFontFamily={monoFontFamily}
          onMonoFontFamilyChange={onMonoFontFamilyChange}
          onClose={() => setShowAppSettings(false)}
        />
      )}
    </>
  );
}

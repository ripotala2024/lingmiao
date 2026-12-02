import type { ReactNode } from "react";
import { IconButton } from "./IconButton";
import { Folder, Search, GitBranch, History, Settings, Terminal, Cloud } from "lucide-react";
import type { CloudCliWorkspaceTool } from "../types";
import { useI18n } from "../i18n";
import type { RightPanel } from "../hooks/useProjectPanels";
import { CLOUDCLI_ENABLED } from "../featureFlags";
import { CloudCliLaunchButton } from "./cloudcli-entry/CloudCliLaunchButton";
import s from "../styles";

export function RightToolbar({
  activePanel,
  onToggle,
  terminalActive,
  onToggleTerminal,
  onOpenCloudTool,
  onOpenSearch,
  onOpenSettings,
  visible,
}: {
  activePanel: RightPanel;
  onToggle: (panel: Exclude<RightPanel, null>) => void;
  terminalActive: boolean;
  onToggleTerminal: () => void;
  onOpenCloudTool?: (tool: CloudCliWorkspaceTool) => void;
  onOpenSearch: () => void;
  onOpenSettings: () => void;
  /**
   * 宿主 `ProjectPage` 是否可见。多项目同时挂载时 `ProjectPage` 并不卸载（App.tsx
   * 用 CSS 切显隐），不透传这个值会让每个隐藏项目的 CloudCLI 入口各自探测一轮。
   */
  visible: boolean;
}) {
  const { t } = useI18n();
  const cloudMode = activePanel === "cloudcli";
  // CloudCLI already owns the native workspace tabs and command panel.
  if (cloudMode) return null;
  const buttons: Array<{
    key: Exclude<RightPanel, null>;
    icon: ReactNode;
    title: string;
  }> = [
    { key: "cloudcli", icon: <Cloud size={17} />, title: t("toolbar.cloudcliWorkspace") },
    { key: "files", icon: <Folder size={17} />, title: t("toolbar.fileExplorer") },
    { key: "git-changes", icon: <GitBranch size={17} />, title: t("toolbar.gitChanges") },
    { key: "git-history", icon: <History size={17} />, title: t("toolbar.gitHistory") },
  ];

  const footerItems = [
    { icon: <Settings size={17} />, title: t("settings.title"), disabled: false, onClick: onOpenSettings },
  ];

  return (
    <div style={s.rightToolbar}>
      {buttons.filter((btn) => (btn.key !== "cloudcli" || CLOUDCLI_ENABLED)
        && (!cloudMode || btn.key !== "git-history")).map((btn) => (
        <IconButton
          key={btn.key}
          icon={btn.icon}
          title={cloudMode && btn.key === "files" ? t("cloudcli.workspace.filesTool")
            : cloudMode && btn.key === "git-changes" ? t("cloudcli.workspace.gitTool") : btn.title}
          active={activePanel === btn.key}
          onClick={() => {
            if (cloudMode && btn.key !== "cloudcli") {
              onOpenCloudTool?.(btn.key === "files" ? "files" : "git");
              return;
            }
            onToggle(btn.key);
          }}
        />
      ))}

      {cloudMode && <IconButton
        icon={<Terminal size={17} />}
        title={t("cloudcli.workspace.shellTool")}
        onClick={() => onOpenCloudTool?.("shell")}
      />}
      <IconButton
        icon={<Terminal size={17} />}
        title={t(cloudMode ? "cloudcli.workspace.localTerminal" : "terminal.title")}
        active={terminalActive}
        onClick={onToggleTerminal}
      />

      <div style={s.rightToolbarDivider} data-toolbar-divider />

      {/* CloudCLI 入口单独成组：点击是开独立窗口、不切换右栏内容（Spec A §5.2），
          混进上面的面板开关组会让用户预期点了会换右栏。 */}
      {CLOUDCLI_ENABLED && !cloudMode && (
        <>
          <CloudCliLaunchButton visible={visible} />
          <div style={s.rightToolbarDivider} data-toolbar-divider />
        </>
      )}

      <IconButton icon={<Search size={17} />}
        title={t(cloudMode ? "cloudcli.workspace.filesSearchTool" : "toolbar.search")}
        onClick={cloudMode ? () => onOpenCloudTool?.("files") : onOpenSearch} />

      <div style={s.rightToolbarSpacer} />

      {footerItems.map((item, i) => (
        <IconButton
          key={i}
          icon={item.icon}
          title={item.title}
          disabled={item.disabled}
          onClick={item.onClick}
        />
      ))}
    </div>
  );
}

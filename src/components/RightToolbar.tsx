import type { ReactNode } from "react";
import { IconButton } from "./IconButton";
import { Blocks, Folder, Search, GitBranch, History, Settings, Terminal, Brain, Smartphone, Play } from "lucide-react";
import { useI18n } from "../i18n";
import type { RightPanel, MainTool } from "../hooks/useProjectPanels";
import { CLOUDCLI_ENABLED, HAPPY_ENABLED } from "../featureFlags";
import { CloudCliLaunchButton } from "./cloudcli-entry/CloudCliLaunchButton";
import s from "../styles";

export function RightToolbar({
  activePanel,
  activeTool,
  onToggle,
  onToggleTool,
  terminalActive,
  onToggleTerminal,
  onOpenSearch,
  onOpenSettings,
  showSkillStore = true,
  visible,
}: {
  activePanel: RightPanel;
  activeTool: MainTool;
  onToggle: (panel: Exclude<RightPanel, null>) => void;
  onToggleTool: (tool: Exclude<MainTool, null>) => void;
  terminalActive: boolean;
  onToggleTerminal: () => void;
  onOpenSearch: () => void;
  onOpenSettings: () => void;
  /** 技能库项目自身不需要「安装到本项目」入口，隐藏该按钮 */
  showSkillStore?: boolean;
  /**
   * 宿主 `ProjectPage` 是否可见。多项目同时挂载时 `ProjectPage` 并不卸载（App.tsx
   * 用 CSS 切显隐），不透传这个值会让每个隐藏项目的 CloudCLI 入口各自探测一轮。
   */
  visible: boolean;
}) {
  const { t } = useI18n();
  const buttons: Array<{
    key: Exclude<RightPanel, null>;
    icon: ReactNode;
    title: string;
  }> = [
    { key: "files", icon: <Folder size={17} />, title: t("toolbar.fileExplorer") },
    { key: "git-changes", icon: <GitBranch size={17} />, title: t("toolbar.gitChanges") },
    { key: "git-history", icon: <History size={17} />, title: t("toolbar.gitHistory") },
  ];
  // happy 下线期间隐去会话面板入口（HAPPY_ENABLED=true 即恢复）。
  if (HAPPY_ENABLED) {
    buttons.push({
      key: "happy-sessions",
      icon: <Smartphone size={17} />,
      title: t("toolbar.happySessions"),
    });
  }
  buttons.push({ key: "run-scripts", icon: <Play size={17} />, title: t("toolbar.runScripts") });
  if (showSkillStore) {
    buttons.push({ key: "skills", icon: <Blocks size={17} />, title: t("toolbar.skillStore") });
  }

  // 整页 Web UI 工具：在主编辑区全宽打开（右栏窄栏装不下）
  const toolButtons: Array<{
    key: Exclude<MainTool, null>;
    icon: ReactNode;
    title: string;
  }> = [
    { key: "memory", icon: <Brain size={17} />, title: t("toolbar.memory") },
  ];

  const footerItems = [
    { icon: <Settings size={17} />, title: t("settings.title"), disabled: false, onClick: onOpenSettings },
  ];

  return (
    <div style={s.rightToolbar}>
      {buttons.map((btn) => (
        <IconButton
          key={btn.key}
          icon={btn.icon}
          title={btn.title}
          active={activePanel === btn.key}
          onClick={() => onToggle(btn.key)}
        />
      ))}

      {toolButtons.map((btn) => (
        <IconButton
          key={btn.key}
          icon={btn.icon}
          title={btn.title}
          active={activeTool === btn.key}
          onClick={() => onToggleTool(btn.key)}
        />
      ))}

      <IconButton
        icon={<Terminal size={17} />}
        title={t("terminal.title")}
        active={terminalActive}
        onClick={onToggleTerminal}
      />

      <div style={s.rightToolbarDivider} data-toolbar-divider />

      {/* CloudCLI 入口单独成组：点击是开独立窗口、不切换右栏内容（Spec A §5.2），
          混进上面的面板开关组会让用户预期点了会换右栏。 */}
      {CLOUDCLI_ENABLED && (
        <>
          <CloudCliLaunchButton visible={visible} />
          <div style={s.rightToolbarDivider} data-toolbar-divider />
        </>
      )}

      <IconButton icon={<Search size={17} />} title={t("toolbar.search")} onClick={onOpenSearch} />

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

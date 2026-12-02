import { useState, useMemo } from "react";
import { Search, FolderOpen, GitBranch, Layers, Plus, Clock, Activity, Cpu } from "lucide-react";
import { EnvironmentPanel } from "./app-settings/EnvironmentPanel";
import { CloudCliOverview } from "./welcome/CloudCliOverview";
import { StartupRecoveryPanel } from "./welcome/StartupRecoveryPanel";
import type { StartupRecovery } from "../cloudcliStartup";
import { CLOUDCLI_ENABLED } from "../featureFlags";
import type {
  Project,
  Task,
  ThemeMode,
  ThemeVariant,
  TerminalFontSize,
  TerminalScrollback,
  TaskDisplayWindow,
  FontFamily,
  ProjectAvatarStyle,
} from "../types";
import type { ProjectRenameResult } from "../projectName";
import { SidebarFooterActions } from "./SidebarFooterActions";
import { TimelineView } from "./TimelineView";
import { ProjectListItem } from "./welcome/ProjectListItem";
import { useI18n, pluralKey } from "../i18n";
import s from "../styles";
import appLogo from "../assets/app-logo.png";

function SidebarItem({
  icon,
  label,
  active,
  meta,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  active?: boolean;
  meta?: string;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      className="welcome-sidebar-item"
      data-active={Boolean(active)}
      onClick={onClick}
    >
      <span className="welcome-sidebar-item-icon">{icon}</span>
      <span className="welcome-sidebar-item-label">{label}</span>
      {meta && <span style={s.sidebarItemMeta}>{meta}</span>}
    </button>
  );
}

function WelcomeEmpty({
  hasProjects,
  onOpen,
  onImportGit,
}: {
  hasProjects: boolean;
  onOpen: () => void;
  onImportGit: () => void;
}) {
  const { t } = useI18n();
  return (
    <div style={s.emptyState}>
      <div className="welcome-empty-icon">
        <FolderOpen size={40} strokeWidth={1.2} color="var(--text-hint)" />
      </div>
      <div className="welcome-empty-title">
        {hasProjects ? t("welcome.noMatchingProjects") : t("welcome.noProjectsYet")}
      </div>
      {!hasProjects && (
        <>
          <div className="welcome-empty-description">{t("welcome.openLocalRepo")}</div>
          <div style={s.actionRow}>
            <button style={s.emptyOpenBtn} onClick={onOpen}>
              <FolderOpen size={14} strokeWidth={2} />
              {t("welcome.openProjectFolder")}
            </button>
            <button style={s.emptyOpenBtn} onClick={onImportGit}>
              <GitBranch size={14} strokeWidth={2} />
              {t("welcome.importFromGit")}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

export function WelcomePage({
  projects,
  allProjects,
  recovery,
  onRescan,
  tasks,
  onOpen,
  onImportGit,
  onProjectClick,
  onDeleteProject,
  onToggleProjectHidden,
  onRenameProject,
  onUpdateProjectAvatar,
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
  projects: Project[];
  allProjects: Project[];
  recovery?: StartupRecovery;
  onRescan?: () => void;
  tasks: Task[];
  onOpen: () => void;
  onImportGit: () => void;
  onProjectClick: (p: Project) => void;
  onDeleteProject: (projectId: string) => void;
  onToggleProjectHidden: (projectId: string) => void;
  onRenameProject: (projectId: string, name: string) => Promise<ProjectRenameResult>;
  onUpdateProjectAvatar: (projectId: string, avatar: ProjectAvatarStyle | undefined) => void;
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
  const [query, setQuery] = useState("");
  const [view, setView] = useState<"projects" | "timeline" | "cloudcli" | "environment">(() => allProjects.length === 0 ? "environment" : "projects");

  const filtered = useMemo(() => {
    if (!query.trim()) return projects;
    const q = query.toLowerCase();
    return projects.filter(
      (p) => p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q),
    );
  }, [projects, query]);

  return (
    <div style={s.welcomeBody}>
      <div style={s.welcomeMain}>
        <div style={s.sidebar}>
          <div style={s.sidebarBrand}>
            <div style={{ ...s.sidebarBrandIcon, background: "none", padding: 0 }}>
              <img
                src={appLogo}
                alt="灵妙 logo"
                style={{ width: "100%", height: "100%", borderRadius: 12, objectFit: "cover" }}
              />
            </div>
            <div>
              <div style={s.sidebarBrandTitle}>灵妙</div>
              <div style={s.sidebarBrandMeta}>{t("welcome.agentWorkspace")}</div>
            </div>
          </div>

          <nav style={s.sidebarNav}>
            <div style={s.sidebarSectionTitle}>{t("welcome.workspace")}</div>
            <SidebarItem
              icon={<Layers size={15} />}
              label={t("welcome.projects")}
              active={view === "projects"}
              onClick={() => setView("projects")}
            />
            {!CLOUDCLI_ENABLED && <SidebarItem
              icon={<Clock size={15} />}
              label={t("welcome.timeline")}
              active={view === "timeline"}
              onClick={() => setView("timeline")}
            />}
            {CLOUDCLI_ENABLED && <SidebarItem
              icon={<Activity size={15} />}
              label={t("cloudcli.overview.title")}
              active={view === "cloudcli"}
              onClick={() => setView("cloudcli")}
            />}
            <SidebarItem icon={<Cpu size={15} />} label={t("environment.title")}
              active={view === "environment"} onClick={() => setView("environment")} />
          </nav>

          <div style={s.sidebarFooter}>
            <SidebarFooterActions
              themeVariant={themeVariant}
              themeMode={themeMode}
              systemPrefersDark={systemPrefersDark}
              onThemeModeChange={onThemeModeChange}
              onToggleTheme={onToggleTheme}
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
            />
          </div>
        </div>

        {view === "environment" ? (
          <div style={{ ...s.welcomePane, overflow: "auto", padding: 20 }}>
            {recovery && <StartupRecoveryPanel recovery={recovery} onRescan={onRescan} />}
            <EnvironmentPanel onContinue={() => setView("projects")} />
          </div>
        ) : view === "cloudcli" || (CLOUDCLI_ENABLED && view === "timeline") ? (
          <div style={{ ...s.welcomePane, overflow: "auto" }}>
            {recovery && <StartupRecoveryPanel recovery={recovery} onRescan={onRescan} />}
            <CloudCliOverview projects={allProjects} onProjectClick={onProjectClick} />
          </div>
        ) : view === "timeline" ? (
          <TimelineView
            projects={allProjects}
            tasks={tasks}
            onTaskClick={(task) => {
              const project = allProjects.find((p) => p.id === task.projectId);
              if (project) onProjectClick(project);
            }}
          />
        ) : (
          <div style={s.welcomePane}>
            <div style={s.searchRow}>
              <div className="welcome-search-box">
                <Search
                  size={15}
                  strokeWidth={1.9}
                  color="var(--text-muted)"
                  className="welcome-search-icon"
                />
                <input
                  style={s.searchInput}
                  placeholder={t("welcome.searchProjects")}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  autoFocus
                />
              </div>

              <div style={s.actionRow}>
                <button style={s.primaryActionBtn} onClick={onImportGit}>
                  <GitBranch size={14} strokeWidth={2.2} />
                  <span>{t("welcome.importFromGit")}</span>
                </button>
                <button style={s.primaryActionBtn} onClick={onOpen}>
                  <Plus size={14} strokeWidth={2.3} />
                  <span>{t("welcome.openProject")}</span>
                </button>
              </div>
            </div>

            {recovery && <StartupRecoveryPanel recovery={recovery} onRescan={onRescan} />}
            <div style={s.projectSectionHeader}>
              <div>
                <div style={s.projectSectionTitle}>{t("welcome.projects")}</div>
                <div style={s.projectSectionCaption}>
                  {query.trim()
                    ? t(
                        pluralKey(
                          "welcome.resultCount",
                          "welcome.resultCountPlural",
                          filtered.length,
                        ),
                        {
                          count: filtered.length,
                        },
                      )
                    : t(
                        pluralKey(
                          "welcome.projectCount",
                          "welcome.projectCountPlural",
                          projects.length,
                        ),
                        {
                          count: projects.length,
                        },
                      )}
                </div>
              </div>
            </div>

            <div style={s.projectList}>
              {filtered.length === 0 ? (
                <WelcomeEmpty hasProjects={projects.length > 0} onOpen={onOpen} onImportGit={onImportGit} />
              ) : (
                filtered.map((project) => (
                  <ProjectListItem
                    key={project.id}
                    project={project}
                    onOpen={() => onProjectClick(project)}
                    onDelete={() => onDeleteProject(project.id)}
                    onToggleHidden={() => onToggleProjectHidden(project.id)}
                    onRename={(name) => onRenameProject(project.id, name)}
                    onUpdateAvatar={(avatar) => onUpdateProjectAvatar(project.id, avatar)}
                  />
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

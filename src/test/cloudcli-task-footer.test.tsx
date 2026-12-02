import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ComponentProps, ReactNode } from "react";
import { TaskPanel } from "../components/TaskPanel";

vi.mock("../i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock("../components/ProjectAvatar", () => ({ ProjectAvatar: () => null }));
vi.mock("../components/SidebarFooterActions", () => ({
  SidebarFooterActions: ({ extraActions }: { extraActions?: ReactNode }) => <div>{extraActions}</div>,
}));
vi.mock("../components/task-panel/BranchBar", () => ({ BranchBar: () => null }));
vi.mock("../components/task-panel/RepoSelector", () => ({ RepoSelector: () => null }));
vi.mock("../components/task-panel/TaskList", () => ({ TaskList: () => null }));

describe("CloudCLI local maintenance controls", () => {
  it.each([false, true])("preserves terminal and project settings with collapsed=%s", (collapsed) => {
    const terminal = vi.fn(), settings = vi.fn();
    const props = {
      project: { id: "p1", name: "project", path: "/tmp/project", lastOpenedAt: 0 },
      tasks: [], cloudTaskMode: true, localExecutionRetired: true,
      themeVariant: "light", collapsed,
      onToggleLocalTerminal: terminal, localTerminalOpen: true, onOpenProjectSettings: settings,
    } as unknown as ComponentProps<typeof TaskPanel>; // Unrelated legacy props are not used in this isolated CloudCLI-mode fixture.
    render(<TaskPanel {...props} />);
    const button = screen.getByRole("button", { name: "cloudcli.workspace.localTerminal" });
    expect(button.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(button);
    fireEvent.click(screen.getByRole("button", { name: "settings.title" }));
    expect(terminal).toHaveBeenCalledOnce();
    expect(settings).toHaveBeenCalledOnce();
  });
});

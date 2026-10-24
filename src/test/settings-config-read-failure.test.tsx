import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsDialog } from "../components/SettingsDialog";
import { I18nProvider } from "../i18n";

const invokeMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

function renderDialog() {
  return render(
    <I18nProvider>
      <SettingsDialog projectPath="/tmp/proj" onClose={vi.fn()} />
    </I18nProvider>,
  );
}

const VALID_CONFIG = {
  agent: { default: "codex", default_permission_mode: "ask", prompt_prefix: "前缀" },
  git: { commit_prompt: "p", commit_message_timeout_secs: 20 },
  scripts: [],
};

describe("ProjectSettings 在配置读取失败时的行为", () => {
  afterEach(() => {
    invokeMock.mockReset();
  });

  it("读失败时显示错误、禁用保存，且不发起 write_project_config", async () => {
    // 这是最该钉住的回归：后端解析失败返回 Err 后，表单不得用默认值填充，
    // 否则用户点一次保存就把磁盘上的原配置冲掉（含界面没显示出来的字段）。
    invokeMock.mockImplementation((command: string) => {
      if (command === "read_project_config") {
        return Promise.reject(new Error("/tmp/proj/.lingmiao/config.toml 解析失败"));
      }
      return Promise.resolve(undefined);
    });

    renderDialog();

    await waitFor(() => expect(screen.getByText(/config\.toml/)).toBeTruthy());

    const saveBtn = screen.getByRole("button", { name: /save|保存/i }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    expect(invokeMock.mock.calls.some((c) => c[0] === "write_project_config")).toBe(false);
  });

  it("读成功时保存按钮可用", async () => {
    invokeMock.mockImplementation((command: string) => {
      if (command === "read_project_config") return Promise.resolve(VALID_CONFIG);
      return Promise.resolve(undefined);
    });

    renderDialog();

    const saveBtn = (await waitFor(() => {
      const btn = screen.getByRole("button", { name: /save|保存/i }) as HTMLButtonElement;
      expect(btn.disabled).toBe(false);
      return btn;
    })) as HTMLButtonElement;

    expect(saveBtn.disabled).toBe(false);
  });
});

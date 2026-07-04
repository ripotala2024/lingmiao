import { render, screen, fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// Mock Tauri bridges before importing the component (module-level imports).
const openPathMock = vi.fn((..._args: unknown[]) => Promise.resolve());
vi.mock("@tauri-apps/plugin-opener", () => ({
  openPath: (...args: unknown[]) => openPathMock(...args),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => Promise.resolve("<html><body>hi</body></html>")),
  convertFileSrc: (p: string) => `asset://localhost/${encodeURIComponent(p)}`,
}));
// CodeMirror is heavy and irrelevant to these assertions.
vi.mock("@uiw/react-codemirror", () => ({
  __esModule: true,
  default: () => <div data-testid="codemirror" />,
  EditorView: { lineWrapping: {}, theme: () => ({}) },
}));

import { FileViewer, isHtmlFile, toAssetPreviewUrl } from "../components/FileViewer";
import { I18nProvider } from "../i18n";

const noop = () => {};

function renderViewer(tab: { path: string; name: string }) {
  return render(
    <I18nProvider>
      <FileViewer
        tabs={[tab]}
        activeFilePath={tab.path}
        projectPath="/project"
        onSelectTab={noop}
        onCloseTab={noop}
        onCloseOtherTabs={noop}
        onCloseTabsToRight={noop}
        onCloseTabsToLeft={noop}
        onCloseAllTabs={noop}
        themeVariant="light"
      />
    </I18nProvider>,
  );
}

describe("isHtmlFile", () => {
  it("matches .html and .htm case-insensitively", () => {
    expect(isHtmlFile("index.html")).toBe(true);
    expect(isHtmlFile("page.HTM")).toBe(true);
    expect(isHtmlFile("a.HTML")).toBe(true);
  });

  it("rejects non-html files", () => {
    expect(isHtmlFile("readme.md")).toBe(false);
    expect(isHtmlFile("style.css")).toBe(false);
    expect(isHtmlFile("script.js")).toBe(false);
    expect(isHtmlFile("noext")).toBe(false);
  });
});

describe("toAssetPreviewUrl", () => {
  it("preserves path separators so relative resources resolve", () => {
    const url = toAssetPreviewUrl("/Volumes/DevSpace/proj/docs/index.html");
    // Double leading slash: Tauri's asset handler strips exactly one `/`, leaving
    // an absolute path for both the main doc and relative resources. Slashes must
    // survive as real `/` (not %2F) so the base URL resolves `assets/app.css`.
    expect(url).toBe("asset://localhost//Volumes/DevSpace/proj/docs/index.html");
    expect(url).not.toContain("%2F");
  });

  it("encodes special characters within each segment", () => {
    const url = toAssetPreviewUrl("/Users/a b/my page.html");
    expect(url).toBe("asset://localhost//Users/a%20b/my%20page.html");
  });

  it("delegates Windows paths to convertFileSrc", () => {
    const url = toAssetPreviewUrl("C:\\Users\\a\\index.html");
    // Mock convertFileSrc returns asset://localhost/<encoded-whole-path>.
    expect(url).toContain("asset://localhost/");
    expect(url).toContain("%5C");
  });
});

describe("FileViewer HTML preview", () => {
  afterEach(() => {
    openPathMock.mockClear();
  });

  it("renders an iframe preview by default for html files", () => {
    const { container } = renderViewer({ path: "/project/index.html", name: "index.html" });
    const iframe = container.querySelector("iframe.html-preview-frame");
    expect(iframe).not.toBeNull();
    expect(iframe?.getAttribute("src")).toContain("asset://localhost/");
    expect(iframe?.getAttribute("sandbox")).toBe("allow-scripts allow-same-origin");
  });

  it("shows refresh and open-in-browser buttons in html preview mode", () => {
    renderViewer({ path: "/project/index.html", name: "index.html" });
    expect(screen.getByLabelText("Refresh preview")).toBeInTheDocument();
    expect(screen.getByLabelText("Open in browser")).toBeInTheDocument();
  });

  it("calls openPath with the file path when open-in-browser is clicked", () => {
    renderViewer({ path: "/project/index.html", name: "index.html" });
    fireEvent.click(screen.getByLabelText("Open in browser"));
    expect(openPathMock).toHaveBeenCalledWith("/project/index.html");
  });

  it("remounts the iframe (new key) when refresh is clicked", () => {
    const { container } = renderViewer({ path: "/project/index.html", name: "index.html" });
    const before = container.querySelector("iframe.html-preview-frame");
    fireEvent.click(screen.getByLabelText("Refresh preview"));
    const after = container.querySelector("iframe.html-preview-frame");
    // Still exactly one iframe; React remounts it via changed key.
    expect(container.querySelectorAll("iframe.html-preview-frame")).toHaveLength(1);
    expect(after).not.toBe(before);
  });

  it("switches to the code editor when toggling out of preview", async () => {
    renderViewer({ path: "/project/index.html", name: "index.html" });
    // Toolbar toggle shows "Edit" while in preview mode.
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    // Editor renders once the async file content load resolves.
    expect(await screen.findByTestId("codemirror")).toBeInTheDocument();
  });

  it("does not show html toolbar buttons for non-html files", () => {
    renderViewer({ path: "/project/main.ts", name: "main.ts" });
    expect(screen.queryByLabelText("Refresh preview")).toBeNull();
    expect(screen.queryByLabelText("Open in browser")).toBeNull();
  });
});

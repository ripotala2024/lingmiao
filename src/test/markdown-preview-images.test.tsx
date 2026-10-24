import { render, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const MARKDOWN = [
  "# Title",
  "",
  '<p align="center"><img src="docs/images/logo.png" alt="Logo" width="150" /></p>',
  "",
  "![inline](./docs/images/index.gif)",
  "",
  "![abs](/project/docs/images/code.png)",
  "",
  "![remote](https://img.shields.io/badge/a-b.svg)",
  "",
  "![data](data:image/png;base64,AAAA)",
].join("\n");

vi.mock("@tauri-apps/plugin-opener", () => ({
  openPath: () => Promise.resolve(),
  openUrl: () => Promise.resolve(),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(() => Promise.resolve(MARKDOWN)),
  convertFileSrc: (p: string) => `asset://localhost/${encodeURIComponent(p)}`,
}));
vi.mock("@uiw/react-codemirror", () => ({
  __esModule: true,
  default: () => <div data-testid="codemirror" />,
  EditorView: { lineWrapping: {}, theme: () => ({}) },
}));

import { FileViewer, toAssetPreviewUrl } from "../components/FileViewer";
import {
  dirNameOf,
  resolveMarkdownAssetUrls,
  resolveMarkdownImageSrc,
} from "../components/file-viewer/markdownAssets";
import { I18nProvider } from "../i18n";

const noop = () => {};

function renderViewer() {
  const tab = { path: "/project/docs/guide/README.md", name: "README.md" };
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

describe("Markdown preview image sources", () => {
  it("rewrites local image paths to asset URLs and leaves remote ones alone", async () => {
    const { container } = renderViewer();
    await waitFor(() => {
      expect(container.querySelectorAll(".md-preview img").length).toBe(5);
    });
    const srcs = Array.from(container.querySelectorAll<HTMLImageElement>(".md-preview img")).map(
      (img) => img.getAttribute("src"),
    );

    // Relative to the markdown file's own directory, not the project root.
    expect(srcs[0]).toBe("asset://localhost//project/docs/guide/docs/images/logo.png");
    expect(srcs[1]).toBe("asset://localhost//project/docs/guide/docs/images/index.gif");
    expect(srcs[2]).toBe("asset://localhost//project/docs/images/code.png");
    expect(srcs[3]).toBe("https://img.shields.io/badge/a-b.svg");
    expect(srcs[4]).toBe("data:image/png;base64,AAAA");
  });
});

describe("dirNameOf", () => {
  it("strips the file name and keeps the root for top-level files", () => {
    expect(dirNameOf("/project/docs/README.md")).toBe("/project/docs");
    expect(dirNameOf("/README.md")).toBe("/");
    expect(dirNameOf("C:\\proj\\docs\\a.md")).toBe("C:\\proj\\docs");
  });
});

describe("resolveMarkdownImageSrc", () => {
  const dir = "/project/docs";
  const resolve = (src: string | null, from = dir) =>
    resolveMarkdownImageSrc(src, from, toAssetPreviewUrl);

  it("collapses .. and . segments relative to the markdown file", () => {
    expect(resolve("../images/a.png")).toBe("asset://localhost//project/images/a.png");
    expect(resolve("./a.png")).toBe("asset://localhost//project/docs/a.png");
    expect(resolve("sub/../a.png")).toBe("asset://localhost//project/docs/a.png");
  });

  it("decodes percent-escaped spaces exactly once", () => {
    expect(resolve("my%20logo.png")).toBe("asset://localhost//project/docs/my%20logo.png");
    expect(resolve("my logo.png")).toBe("asset://localhost//project/docs/my%20logo.png");
  });

  it("drops query strings and fragments that the asset handler cannot use", () => {
    expect(resolve("a.png?v=2")).toBe("asset://localhost//project/docs/a.png");
    expect(resolve("a.svg#icon")).toBe("asset://localhost//project/docs/a.svg");
  });

  it("leaves non-local references untouched", () => {
    expect(resolve("https://example.com/a.png")).toBeNull();
    expect(resolve("//cdn.example.com/a.png")).toBeNull();
    expect(resolve("data:image/png;base64,AAAA")).toBeNull();
    expect(resolve("#anchor")).toBeNull();
    expect(resolve("   ")).toBeNull();
    expect(resolve(null)).toBeNull();
  });

  it("resolves Windows-style markdown directories", () => {
    const url = resolve("images\\a.png", "C:\\proj\\docs");
    expect(url).toContain("a.png");
  });
});

describe("resolveMarkdownAssetUrls", () => {
  it("removes a relative srcset that would override the rewritten src", () => {
    const out = resolveMarkdownAssetUrls(
      '<img src="a.png" srcset="a@2x.png 2x">',
      "/project/docs",
      toAssetPreviewUrl,
    );
    expect(out).toContain("asset://localhost//project/docs/a.png");
    expect(out).not.toContain("srcset");
  });

  it("returns the input unchanged when there is no image", () => {
    const html = "<p>hello</p>";
    expect(resolveMarkdownAssetUrls(html, "/project", toAssetPreviewUrl)).toBe(html);
  });
});

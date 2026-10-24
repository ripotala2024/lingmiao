// Markdown preview renders into the app document, so relative `<img src>` values
// resolve against the webview origin (http://localhost:1420 in dev, tauri://localhost
// in release) and 404. Rewrite local image references to asset:// URLs, which is the
// only scheme allowed to read files off disk.

// Scheme-qualified, protocol-relative, or in-page references are left untouched.
const NON_LOCAL_SRC = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i;

function splitDirPrefix(dir: string): { prefix: string; parts: string[] } {
  const windowsDrive = /^([a-zA-Z]:)[\\/]?/.exec(dir);
  if (windowsDrive) {
    return { prefix: windowsDrive[1], parts: dir.slice(windowsDrive[0].length).split(/[\\/]/) };
  }
  return { prefix: "", parts: dir.replace(/^[\\/]+/, "").split(/[\\/]/) };
}

// Resolve `rel` against `dir` with `.`/`..` collapsing. Kept hand-rolled instead of
// `new URL(rel, "file://...")` because the file:// base mangles Windows drive paths.
function resolveAgainstDir(dir: string, rel: string): string {
  const relIsAbsolute = /^[\\/]/.test(rel) || /^[a-zA-Z]:[\\/]/.test(rel);
  const { prefix, parts } = splitDirPrefix(relIsAbsolute ? rel : dir);
  const segments = relIsAbsolute ? parts : [...parts, ...rel.split(/[\\/]/)];

  const out: string[] = [];
  for (const segment of segments) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      out.pop();
      continue;
    }
    out.push(segment);
  }
  return `${prefix}/${out.join("/")}`;
}

/**
 * Turn one markdown image reference into something the webview can load.
 * Returns null when the value should stay as written (remote URL, data: URI, anchor).
 *
 * Absolute paths are treated as filesystem paths, not repo-root-relative like GitHub
 * does — a local preview has no repo root concept, and the filesystem reading is the
 * one that can actually be verified against disk.
 */
export function resolveMarkdownImageSrc(
  rawSrc: string | null,
  markdownDir: string,
  toAssetUrl: (absolutePath: string) => string,
): string | null {
  if (!rawSrc) return null;
  const src = rawSrc.trim();
  if (!src || NON_LOCAL_SRC.test(src)) return null;

  // Markdown authors percent-encode spaces; decode first so the asset URL builder
  // does not double-encode them.
  let decoded = src;
  try {
    decoded = decodeURI(src);
  } catch {
    // Malformed escapes: fall back to the raw value.
  }
  const withoutQuery = decoded.replace(/[?#].*$/, "");
  if (!withoutQuery) return null;

  return toAssetUrl(resolveAgainstDir(markdownDir, withoutQuery));
}

/** Rewrite every local `<img>` reference in already-sanitized markdown HTML. */
export function resolveMarkdownAssetUrls(
  html: string,
  markdownDir: string,
  toAssetUrl: (absolutePath: string) => string,
): string {
  if (!html.includes("<img")) return html;

  const doc = new DOMParser().parseFromString(html, "text/html");
  for (const img of doc.querySelectorAll("img")) {
    const resolved = resolveMarkdownImageSrc(img.getAttribute("src"), markdownDir, toAssetUrl);
    if (resolved === null) continue;
    img.setAttribute("src", resolved);
    // A relative srcset would win over the src we just fixed, so drop it.
    img.removeAttribute("srcset");
  }
  return doc.body.innerHTML;
}

export function dirNameOf(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  return idx <= 0 ? filePath.slice(0, idx + 1) || "/" : filePath.slice(0, idx);
}

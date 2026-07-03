/**
 * 从 Git 远程 URL 推导仓库名（不含 .git 后缀）。
 * 规则须与后端 src-tauri/src/git.rs::derive_repo_name 完全一致。
 * 无法推导（空、末段空、含非法路径字符）时返回 null。
 */
export function deriveRepoName(url: string): string | null {
  // 1. 去首尾空白
  let s = url.trim();
  if (!s) return null;

  // 2. 剥离 query 和 fragment（? 或 #）
  const qIdx = s.search(/[?#]/);
  if (qIdx !== -1) {
    s = s.slice(0, qIdx);
  }

  // 3. 去尾斜杠和反斜杠
  s = s.replace(/[/\\]+$/, "");
  if (!s) return null;

  // 4. 从右往左按 / \ : 分割，取最后一段
  // 使用 rsplit 逻辑：从末尾往前找最后一个分隔符，取其之后的部分
  let last = "";
  let foundSeparator = false;
  for (let i = s.length - 1; i >= 0; i--) {
    const c = s[i];
    if (c === "/" || c === "\\" || c === ":") {
      last = s.slice(i + 1);
      foundSeparator = true;
      break;
    }
  }
  // 如果没找到任何分隔符，整个字符串就是 last
  if (!foundSeparator) {
    last = s;
  }

  // 5. 去 .git 后缀
  if (last.endsWith(".git")) {
    last = last.slice(0, -4);
  }

  // 6. 再次 trim
  last = last.trim();

  // 7. 检查有效性：空、.. 或 . 都返回 null
  if (!last || last === ".." || last === ".") {
    return null;
  }

  return last;
}

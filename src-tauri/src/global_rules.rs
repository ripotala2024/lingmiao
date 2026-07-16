//! 启动时自动同步全局 AI 工具规则文件 + 维护 gitignore。
//!
//! 移植自 lingmiao-ai-dev-helper（VS Code 扩展）的两条启动自动写入链：
//! - 链A：从 aib 插件 `aib-base-rules/SKILL.md` 读正文，全量覆盖写
//!   `~/.claude/CLAUDE.md`、`~/.gemini/GEMINI.md`、`~/.codex/AGENTS.md`，删废弃 `~/.claude/rules/`。
//! - 链B：`~/.claude/.gitignore` 追加 `.git-credentials`；项目根 `.gitignore` 增量追加
//!   规则并 `git rm --cached` 移出误追踪文件（打开/切换项目时触发）。
//!
//! 所有写入走 `storage::atomic_write`，best-effort，失败只记录不阻塞启动。

use std::path::{Path, PathBuf};
use std::process::Command;

use crate::storage::atomic_write;

/// 单条 gitignore 规则定义。
struct GitignoreEntry {
    /// 用于检测是否已存在的标记字符串（命中即跳过，保证幂等）。
    marker: &'static str,
    /// 写入文件的注释说明。
    comment: &'static str,
    /// 实际写入的忽略规则，多行用 `\n` 分隔。
    entry: &'static str,
}

/// 项目根目录 `.gitignore` 需要追加的条目（12 组）。
/// `.lingmiao/` 精确忽略 attachments + 日志，保留 config.toml 可提交。
const PROJECT_GITIGNORE_ENTRIES: &[GitignoreEntry] = &[
    GitignoreEntry {
        marker: ".lingmiao/attachments/",
        comment: "# 灵妙项目级临时产物（灵妙 AI 桥自动添加）",
        entry: ".lingmiao/attachments/\n.lingmiao/*.log",
    },
    GitignoreEntry {
        marker: ".mcp-feedback-port",
        comment: "# MCP 反馈端口文件（灵妙 AI 桥自动添加）",
        entry: ".mcp-feedback-port",
    },
    GitignoreEntry {
        marker: ".bmad/",
        comment: "# BMAD 相关目录（灵妙 AI 桥自动添加）",
        entry: ".bmad/\n.claude/commands/bmad/\n.cursor/rules/bmad/",
    },
    GitignoreEntry {
        marker: ".diansi/workflows",
        comment: "# 点思工坊工作流目录（灵妙 AI 桥自动添加）",
        entry: ".diansi/workflows",
    },
    GitignoreEntry {
        marker: "mysql_data/",
        comment: "# 数据库数据目录（灵妙 AI 桥自动添加）",
        entry: "mysql_data/\nredis_data/\npgvector_data/",
    },
    GitignoreEntry {
        marker: ".pids/",
        comment: "# 进程 ID 文件目录（灵妙 AI 桥自动添加）",
        entry: ".pids/",
    },
    GitignoreEntry {
        marker: ".claude/settings.local.json",
        comment: "# 本地设置文件（灵妙 AI 桥自动添加）",
        entry: ".claude/settings.local.json",
    },
    GitignoreEntry {
        marker: ".specstory/",
        comment: "# SpecStory 与日志目录（灵妙 AI 桥自动添加）",
        entry: "*.log\n.specstory/\nlog/\nlogs/",
    },
    GitignoreEntry {
        marker: "**/AGENTS.md",
        comment: "# AI 代理配置文件（灵妙 AI 桥自动添加）",
        entry: "**/AGENTS.md\n**/WARP.md\n**/GEMINI.md",
    },
    GitignoreEntry {
        marker: ".cursor/rules/AIB_BASE_RULE.mdc",
        comment: "# Cursor Rules 自动生成文件（灵妙 AI 桥自动添加）",
        entry: ".cursor/rules/AIB_BASE_RULE.mdc\n.cursor/rules/root-prompt.mdc\n.cursor/rules/root-prompt.md",
    },
    GitignoreEntry {
        marker: ".cursor/rules/claude-mem-context.mdc",
        comment: "# Claude-Mem Cursor 集成文件（灵妙 AI 桥自动添加）",
        entry: ".cursor/rules/claude-mem-context.mdc\n.cursor/hooks.json",
    },
    GitignoreEntry {
        marker: ".gemini/",
        comment: "# Gemini CLI 本地配置（灵妙 AI 桥自动添加）",
        entry: ".gemini/",
    },
];

/// `~/.claude/.gitignore` 需要追加的条目。
const CLAUDE_DIR_GITIGNORE_ENTRIES: &[GitignoreEntry] = &[GitignoreEntry {
    marker: ".git-credentials",
    comment: "# Git 凭证文件（灵妙 AI 桥自动添加）",
    entry: ".git-credentials",
}];

fn home() -> Result<PathBuf, String> {
    crate::platform::home_dir().ok_or_else(|| "找不到用户目录".to_string())
}

/// 读取 aib `aib-base-rules/SKILL.md` 正文（剥 YAML frontmatter）。
fn read_aib_base_rules() -> Result<String, String> {
    let skills_dir = crate::skills::resolve_aib_skills_dir()?;
    let skill_path = Path::new(&skills_dir.path)
        .join("aib-base-rules")
        .join("SKILL.md");
    let raw = std::fs::read_to_string(&skill_path)
        .map_err(|e| format!("读取 SKILL.md 失败 ({}): {e}", skill_path.display()))?;
    let body = strip_frontmatter(&raw);
    if body.is_empty() {
        return Err("SKILL.md 去掉 frontmatter 后内容为空".to_string());
    }
    Ok(body)
}

/// 去掉开头的 YAML frontmatter（`---\n...\n---`），返回 trim 后的正文。
// Reason: SKILL.md 在 Windows 下常为 CRLF，先归一化 CRLF→LF 再剥离，
// 否则 `---\r\n` 匹配不上 `---\n`，frontmatter 会残留在全局提示词里。
fn strip_frontmatter(raw: &str) -> String {
    let normalized = raw.replace("\r\n", "\n");
    let trimmed = normalized.trim_start_matches('\u{feff}');
    if let Some(rest) = trimmed.strip_prefix("---\n") {
        if let Some(end) = rest.find("\n---") {
            // 跳过结束分隔线那一行后的换行
            let after = &rest[end + 4..];
            return after.trim_start_matches('\n').trim().to_string();
        }
    }
    trimmed.trim().to_string()
}

/// 链A：同步全局规则文件。
pub fn sync_global_rules() -> Result<(), String> {
    let body = read_aib_base_rules()?;
    let home = home()?;

    // 1. ~/.claude/CLAUDE.md（全量覆盖）
    let claude_dir = home.join(".claude");
    std::fs::create_dir_all(&claude_dir).map_err(|e| e.to_string())?;
    atomic_write(&claude_dir.join("CLAUDE.md"), &body)?;

    // 2. ~/.gemini/GEMINI.md 与 ~/.codex/AGENTS.md（单个失败不中断其余）
    for (dir, file) in [(home.join(".gemini"), "GEMINI.md"), (home.join(".codex"), "AGENTS.md")] {
        let result = std::fs::create_dir_all(&dir)
            .map_err(|e| e.to_string())
            .and_then(|_| atomic_write(&dir.join(file), &body));
        if let Err(e) = result {
            eprintln!("[global_rules] 写入 {}/{file} 失败: {e}", dir.display());
        }
    }

    // 3. 删废弃目录 ~/.claude/rules/
    let rules_dir = claude_dir.join("rules");
    if rules_dir.is_dir() {
        if let Err(e) = std::fs::remove_dir_all(&rules_dir) {
            eprintln!("[global_rules] 删除废弃目录 {} 失败: {e}", rules_dir.display());
        }
    }
    Ok(())
}

/// 链B（全局部分）：维护 `~/.claude/.gitignore`。
pub fn sync_claude_gitignore() -> Result<(), String> {
    let path = home()?.join(".claude").join(".gitignore");
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    append_gitignore_entries(&path, CLAUDE_DIR_GITIGNORE_ENTRIES)
}

/// 向指定 `.gitignore` 增量追加条目：逐条按 marker 去重，仅追加缺失项。
fn append_gitignore_entries(path: &Path, entries: &[GitignoreEntry]) -> Result<(), String> {
    let mut content = std::fs::read_to_string(path).unwrap_or_default();
    let mut changed = false;

    for e in entries {
        if !content.contains(e.marker) {
            if !content.is_empty() && !content.ends_with('\n') {
                content.push('\n');
            }
            content.push_str(&format!("\n{}\n{}\n", e.comment, e.entry));
            changed = true;
        }
    }

    if changed {
        atomic_write(path, &content)?;
    }
    Ok(())
}

/// 从 git 跟踪中移除已被忽略规则匹配的文件。
/// 对每条 pattern 跑 `git ls-files`，有命中则 `git rm --cached`。非 git 仓库/无命中静默跳过。
fn untrack_ignored_files(workspace_root: &str, entries: &[GitignoreEntry]) {
    let patterns: Vec<&str> = entries
        .iter()
        .flat_map(|e| e.entry.split('\n'))
        .map(str::trim)
        .filter(|p| !p.is_empty() && !p.starts_with('#'))
        .collect();

    for pattern in patterns {
        let mut list_cmd = Command::new("git");
        list_cmd.args(["ls-files", "--", pattern]).current_dir(workspace_root);
        crate::subprocess::configure_background_command(&mut list_cmd);
        let listed = list_cmd.output();
        let has_tracked = matches!(listed, Ok(o) if !o.stdout.is_empty());
        if has_tracked {
            let mut rm_cmd = Command::new("git");
            rm_cmd
                .args(["rm", "--cached", "-r", "--quiet", "--", pattern])
                .current_dir(workspace_root);
            crate::subprocess::configure_background_command(&mut rm_cmd);
            let _ = rm_cmd.output();
        }
    }
}

/// 链B（项目级）：打开/切换项目时维护项目根 `.gitignore`。
/// 仅当 `.gitignore` 已存在时才追加；随后把误追踪文件移出 git 跟踪。
#[tauri::command]
pub async fn sync_project_gitignore(project_path: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let root = Path::new(&project_path);
        if !root.is_absolute() {
            return Err("项目路径必须为绝对路径".to_string());
        }
        if !root.is_dir() {
            return Err("项目路径不存在或不是目录".to_string());
        }

        let gitignore = root.join(".gitignore");
        if gitignore.is_file() {
            append_gitignore_entries(&gitignore, PROJECT_GITIGNORE_ENTRIES)?;
        }
        untrack_ignored_files(&project_path, PROJECT_GITIGNORE_ENTRIES);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strip_frontmatter_removes_yaml_block() {
        let raw = "---\nname: aib\ndesc: x\n---\n\n# Title\n\nbody";
        let out = strip_frontmatter(raw);
        assert!(out.starts_with("# Title"));
        assert!(!out.contains("name: aib"));
        assert!(out.contains("body"));
    }

    #[test]
    fn strip_frontmatter_noop_without_block() {
        let raw = "# Title\n\nbody";
        assert_eq!(strip_frontmatter(raw), "# Title\n\nbody");
    }

    #[test]
    fn strip_frontmatter_handles_crlf() {
        // Reason: 复现 Windows CRLF 导致 frontmatter 残留的 bug。
        let raw = "---\r\nname: aib\r\ndesc: x\r\n---\r\n\r\n# Title\r\n\r\nbody";
        let out = strip_frontmatter(raw);
        assert!(out.starts_with("# Title"), "应剥掉 frontmatter，实际: {out:?}");
        assert!(!out.contains("name: aib"), "frontmatter 不应残留");
        assert!(!out.contains('\r'), "CRLF 应归一化为 LF");
    }

    #[test]
    fn append_entries_adds_to_empty_then_dedups() {
        let dir = std::env::temp_dir().join(format!("lm_gi_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(".gitignore");

        // 空文件 → 全追加
        append_gitignore_entries(&path, PROJECT_GITIGNORE_ENTRIES).unwrap();
        let c1 = std::fs::read_to_string(&path).unwrap();
        assert!(c1.contains(".lingmiao/attachments/"));
        assert!(c1.contains(".bmad/"));

        // 再跑一次 → 幂等，内容不变
        append_gitignore_entries(&path, PROJECT_GITIGNORE_ENTRIES).unwrap();
        let c2 = std::fs::read_to_string(&path).unwrap();
        assert_eq!(c1, c2, "重复追加应幂等");

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn append_entries_only_adds_missing() {
        let dir = std::env::temp_dir().join(format!("lm_gi_part_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(".gitignore");
        std::fs::write(&path, "node_modules/\n.pids/\n").unwrap();

        append_gitignore_entries(&path, PROJECT_GITIGNORE_ENTRIES).unwrap();
        let c = std::fs::read_to_string(&path).unwrap();
        // 已有的 .pids/ 不重复
        assert_eq!(c.matches(".pids/").count(), 1, ".pids/ 不应重复");
        // 缺失的被补上
        assert!(c.contains(".specstory/"));
        assert!(c.contains("node_modules/"), "原有内容保留");

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn untrack_removes_tracked_ignored_file() {
        let dir = std::env::temp_dir().join(format!("lm_untrack_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let root = dir.to_string_lossy().to_string();

        let run = |args: &[&str]| {
            Command::new("git").args(args).current_dir(&dir).output().unwrap()
        };
        if Command::new("git").arg("--version").output().is_err() {
            return; // 无 git，跳过
        }
        run(&["init", "-q"]);
        run(&["config", "user.email", "t@t.t"]);
        run(&["config", "user.name", "t"]);
        std::fs::create_dir_all(dir.join(".pids")).unwrap(); // 匹配 .pids/ 规则
        std::fs::write(dir.join(".pids").join("p"), "1").unwrap();
        run(&["add", "-A"]);
        run(&["commit", "-qm", "init"]);

        untrack_ignored_files(&root, PROJECT_GITIGNORE_ENTRIES);

        let listed = Command::new("git")
            .args(["ls-files", "--", ".pids/"])
            .current_dir(&dir)
            .output()
            .unwrap();
        assert!(listed.stdout.is_empty(), ".pids/ 应已移出 git 跟踪");

        std::fs::remove_dir_all(&dir).ok();
    }
}

//! CloudCLI 的环境探测：node 装没装、版本够不够、cloudcli 装没装、有哪些包管理器。
//!
//! 本文件只负责「现状是什么」，不负责「该怎么装」（那是 `install.rs`），
//! 也不执行任何安装——安装动作全部走内嵌 shell（见 `install.rs` 模块注释的三条理由）。

use serde::Serialize;
use std::path::PathBuf;
use std::time::Duration;

/// CloudCLI 要求的 node 大版本下限。依据是上游 `.nvmrc` 写 `v22`
/// （其 `package.json` 没有 `engines` 字段，所以 `.nvmrc` 是唯一声明）。
pub(super) const MIN_NODE_MAJOR: u32 = 22;

/// 探测单个工具的超时。`npm --version` 本机实测 0.56s，8s 足够覆盖冷启动。
const PROBE_TIMEOUT: Duration = Duration::from_secs(8);

/// 一个工具的探测结果，**三态**（Global Constraints）：
/// - `path = None` → 没装
/// - `path = Some` 且 `version = None` → `probe_failed = true`，探测失败
/// - 两者都有 → 正常
///
/// 把「探测失败」显示成「没装」会让用户去装一个其实已经存在的环境。
#[derive(Serialize, Debug, Default, PartialEq, Clone)]
pub struct ToolProbe {
    pub path: Option<String>,
    pub version: Option<String>,
    #[serde(rename = "probeFailed")]
    pub probe_failed: bool,
}

impl ToolProbe {
    pub(super) fn missing() -> Self {
        Self::default()
    }

    pub(super) fn probe_failed(path: &str) -> Self {
        Self {
            path: Some(path.to_string()),
            version: None,
            probe_failed: true,
        }
    }

    pub(super) fn found(path: &str, version: &str) -> Self {
        Self {
            path: Some(path.to_string()),
            version: Some(version.to_string()),
            probe_failed: false,
        }
    }
}

/// 探测到的包管理器。`install.rs` 据此决定给哪条命令。
///
/// 两平台的字段都在同一个 struct 里（而不是按 `#[cfg]` 分叉），为的是
/// Windows 的决策分支在 mac 上也参与编译、也能被测试覆盖——这是本批次
/// 对 Spec A §3.9 唯一能在本机验的部分。
#[derive(Serialize, Debug, Default, PartialEq, Clone)]
pub struct PackageManagers {
    pub nvm: bool,
    pub homebrew: bool,
    pub winget: bool,
    pub scoop: bool,
    #[serde(rename = "nvmWindows")]
    pub nvm_windows: bool,
}

impl PackageManagers {
    /// 前端只需要名字列表（用于「探测到 brew / nvm」这类文案）。
    pub(super) fn names(&self) -> Vec<String> {
        let mut out = Vec::new();
        for (flag, name) in [
            (self.nvm, "nvm"),
            (self.homebrew, "brew"),
            (self.winget, "winget"),
            (self.scoop, "scoop"),
            (self.nvm_windows, "nvm-windows"),
        ] {
            if flag {
                out.push(name.to_string());
            }
        }
        out
    }
}

/// 面板卡片一与卡片二所需的全部探测结果。
#[derive(Serialize, Debug, PartialEq, Clone)]
pub struct CloudCliEnvStatus {
    pub node: ToolProbe,
    pub cloudcli: ToolProbe,
    #[serde(rename = "nodeSatisfied")]
    pub node_satisfied: bool,
    #[serde(rename = "minNodeMajor")]
    pub min_node_major: u32,
    #[serde(rename = "packageManagers")]
    pub package_managers: Vec<String>,
}

// ── 纯函数：版本解析与比较 ───────────────────────────────────────────────────

/// 从命令输出里挑出版本号那一行，忽略噪音行。
///
/// 为什么不是 `output.trim()`：`cloudcli --version` 实测往 stderr 喷
/// `No .env file found or error reading it: ENOENT ... .env`。整段当版本串的
/// 表现是卡片上显示一长串英文报错而不是版本号。
///
/// 不用正则 crate（仓库没这个依赖），手写字符判定：取第一条形如
/// `v?数字(.数字)+` 的行，剥掉前导 `v`。
pub(super) fn parse_version_output(stdout: &str) -> Option<String> {
    stdout.lines().find_map(|line| {
        let candidate = line.trim().strip_prefix('v').unwrap_or(line.trim());
        if candidate.is_empty() || !candidate.contains('.') {
            return None;
        }
        let all_segments_numeric = candidate
            .split('.')
            .all(|seg| !seg.is_empty() && seg.bytes().all(|b| b.is_ascii_digit()));
        all_segments_numeric.then(|| candidate.to_string())
    })
}

/// `"v22.12.0"` → `22`。
pub(super) fn parse_node_major(version: &str) -> Option<u32> {
    let v = version.trim().strip_prefix('v').unwrap_or(version.trim());
    v.split('.').next()?.parse::<u32>().ok()
}

/// node 大版本是否达标。解析不出来时**保守判不满足**——谎称满足会让用户
/// 装到一半（`better-sqlite3` 编译时）才发现环境不对。
pub(super) fn node_satisfies(version: &str) -> bool {
    parse_node_major(version).is_some_and(|m| m >= MIN_NODE_MAJOR)
}

/// 本机版本是否落后于 npm latest。**只比前三段**，照上游
/// `isNewerVersion`（`claudecodeui/server/modules/cli/cli.service.ts:70`，
/// 循环条件就是 `partIndex < 3`）的语义。
///
/// 本机 cloudcli 版本是四段（`1.37.5.4`），npm 上是三段（`1.37.5`）。
/// 朴素字符串比较会把本机判成「更新」，`parseFloat` 会得到 `1.37`。
/// 任一侧首段解析不出来 → `false`（保守不更新）：谎称有更新等于让用户
/// 跑一次 10 分钟的安装换来什么都没变。
///
/// **没有生产调用方是刻意的**：npm latest 由前端查（复用
/// `fetch_latest_agent_version` 的 15 分钟缓存），Rust 侧拿不到 latest，
/// 所以真正做判定的是前端的 `cloudcliUpdateAvailable`。这个函数是那份实现的
/// **权威语义参照**——两侧共用同一组测试用例，任一侧改坏都会被这里的测试抓到。
/// 删掉它等于让前端那份判定失去唯一的跨语言锚点。
#[allow(dead_code)]
pub(super) fn needs_update(local: &str, latest: &str) -> bool {
    let seg = |v: &str, i: usize| -> Option<u32> {
        v.trim().split('.').nth(i).and_then(|s| s.parse().ok())
    };
    // 首段必须两边都解析成功，否则视为版本未知。
    if seg(local, 0).is_none() || seg(latest, 0).is_none() {
        return false;
    }
    for i in 0..3 {
        // 缺段补 0：`1.37` vs `1.37.0` 应判为相等。
        let l = seg(local, i).unwrap_or(0);
        let r = seg(latest, i).unwrap_or(0);
        if r != l {
            return r > l;
        }
    }
    false
}

// ── 探测 ─────────────────────────────────────────────────────────────────────

/// 跑 `<path> --version` 取版本。**stderr 直接丢弃**（`Stdio::null()`）：
/// `cloudcli --version` 实测会往 stderr 喷 dotenv 的 ENOENT 噪音。
/// 只取 stdout 之后仍用 `parse_version_output` 挑行，是因为噪音也可能落在 stdout。
async fn read_version(path: &str) -> Option<String> {
    let mut cmd = tokio::process::Command::new(path);
    cmd.arg("--version")
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    crate::subprocess::configure_background_tokio_command(&mut cmd);
    let out = tokio::time::timeout(PROBE_TIMEOUT, cmd.output())
        .await
        .ok()?
        .ok()?;
    parse_version_output(&String::from_utf8_lossy(&out.stdout))
}

/// `login_shell_path()` 的 `OnceLock` 兜底。
///
/// 该缓存在应用启动时解析一次，装完 node 后新路径不在缓存里，`detect_path`
/// 会走空 → 面板显示「还是没装」→ 用户的合理反应是再装一遍。
/// 这里用**交互**登录 shell（`-l -i`）重查一次：交互 shell 会 source `.zshrc`，
/// 而 nvm 的 PATH 注入就在那里。只在「探测走空」时触发，不给常态加开销。
async fn shell_fallback_path(binary: &str) -> Option<String> {
    let shell = crate::platform::default_shell_command().program;
    let script = format!("command -v {binary}");
    let mut cmd = tokio::process::Command::new(shell);
    cmd.args(["-l", "-i", "-c", &script])
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    crate::subprocess::configure_background_tokio_command(&mut cmd);
    let out = tokio::time::timeout(PROBE_TIMEOUT, cmd.output())
        .await
        .ok()?
        .ok()?;
    let path = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (!path.is_empty() && PathBuf::from(&path).is_absolute()).then_some(path)
}

/// 探一个工具：先 `detect_path`，走空再回退交互 shell，拿到路径再读版本。
async fn probe_tool(binary: &'static str) -> ToolProbe {
    let detected = tokio::task::spawn_blocking(move || crate::platform::detect_path(binary))
        .await
        .unwrap_or_default();
    let path = if detected.is_empty() {
        match shell_fallback_path(binary).await {
            Some(p) => p,
            None => return ToolProbe::missing(),
        }
    } else {
        detected
    };
    match read_version(&path).await {
        Some(v) => ToolProbe::found(&path, &v),
        None => ToolProbe::probe_failed(&path),
    }
}

/// nvm 的探测**不能用 `detect_path`**：它是 shell function 而非可执行文件，
/// 本机实测 `sh -c 'nvm --version'` 报 command not found、`which nvm` 返回的是
/// `.zshrc` 里的函数定义。判据改成 `nvm.sh` 这个文件存在。
fn nvm_script_present() -> bool {
    let candidates = [
        std::env::var_os("NVM_DIR").map(|d| PathBuf::from(d).join("nvm.sh")),
        crate::platform::home_dir().map(|h| h.join(".nvm").join("nvm.sh")),
    ];
    candidates
        .into_iter()
        .flatten()
        .any(|p| p.is_file())
}

/// 包管理器探测。**每项独立**，任一项失败只影响它自己。
///
/// Windows 的 nvm-windows 是真可执行文件（不同于 unix 的 nvm shell function），
/// 所以那条走 `detect_path`。
fn detect_package_managers() -> PackageManagers {
    let is_windows = cfg!(windows);
    PackageManagers {
        nvm: !is_windows && nvm_script_present(),
        homebrew: !is_windows && !crate::platform::detect_path("brew").is_empty(),
        winget: is_windows && !crate::platform::detect_path("winget").is_empty(),
        scoop: is_windows && !crate::platform::detect_path("scoop").is_empty(),
        nvm_windows: is_windows && !crate::platform::detect_path("nvm").is_empty(),
    }
}

/// 一次探齐卡片一与卡片二所需的全部状态。
///
/// **永不因单项失败而 `Err`**（Global Constraints）：每个子项各自降级成
/// `missing` 或 `probe_failed`。前端继续用 `Promise.allSettled` 编排，
/// 「没装」「版本不够」「探测失败」在界面上是三种不同呈现。
pub(super) async fn probe_env() -> Result<CloudCliEnvStatus, String> {
    probe_env_with_managers().await.map(|(status, _)| status)
}

/// 同上，但连结构化的 `PackageManagers` 一起返回。
///
/// `install.rs` 需要结构化版本（按平台挑命令），前端只需要名字列表。
/// 合成一次探测而不是分两个命令各探一遍——`detect_path("brew")` 是个
/// `which` 子进程，探两遍纯属浪费。
pub(super) async fn probe_env_with_managers() -> Result<(CloudCliEnvStatus, PackageManagers), String>
{
    let node = probe_tool("node").await;
    let cloudcli = probe_tool("cloudcli").await;
    let package_managers = tokio::task::spawn_blocking(detect_package_managers)
        .await
        .map_err(|e| e.to_string())?;

    let node_satisfied = node.version.as_deref().is_some_and(node_satisfies);

    Ok((
        CloudCliEnvStatus {
            node,
            cloudcli,
            node_satisfied,
            min_node_major: MIN_NODE_MAJOR,
            package_managers: package_managers.names(),
        },
        package_managers,
    ))
}

// ── Tauri 命令 ───────────────────────────────────────────────────────────────

/// 环境探测。**探测不到不是错误**：返回三态的 `ToolProbe`，面板据此分别呈现。
#[tauri::command]
pub async fn cloudcli_env_status() -> Result<CloudCliEnvStatus, String> {
    probe_env().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn four_segment_local_version_is_not_newer_than_three_segment_latest() {
        // 本机真实状态：cloudcli --version 给 1.37.5.4，npm latest 是 1.37.5。
        // 上游自己的 isNewerVersion（claudecodeui/server/modules/cli/cli.service.ts:70）
        // 只比前三段，所以这是「不需要更新」。
        // 判错的后果是用户第一次打开面板就看到一个假的更新提示。
        assert!(!needs_update("1.37.5.4", "1.37.5"));
        // 反向也不该更新（本机版本更"长"不代表更旧）
        assert!(!needs_update("1.37.5", "1.37.5"));
    }

    #[test]
    fn needs_update_compares_first_three_segments_only() {
        assert!(needs_update("1.37.5.4", "1.37.6"));
        assert!(needs_update("1.37.5", "1.38.0"));
        assert!(needs_update("1.37.5", "2.0.0"));
        assert!(!needs_update("1.38.0", "1.37.9"));
        // 第四段的差异一律不构成更新需求
        assert!(!needs_update("1.37.5.1", "1.37.5.9"));
    }

    #[test]
    fn malformed_versions_never_claim_an_update() {
        // 解析不出来时谎称有更新，会让用户去跑一次 10 分钟的安装换来什么都没变
        assert!(!needs_update("", "1.37.5"));
        assert!(!needs_update("1.37.5", ""));
        assert!(!needs_update("unknown", "1.37.5"));
    }

    #[test]
    fn version_parsing_ignores_the_dotenv_noise_on_stderr() {
        // cloudcli --version 实测会喷：
        //   No .env file found or error reading it: ENOENT: ... open '.../.env'
        // 混进去的表现是卡片上显示一长串英文报错而不是版本号。
        let mixed = "No .env file found or error reading it: ENOENT: no such file \
                     or directory, open '/Users/x/.nvm/.../.env'\n1.37.5.4\n";
        assert_eq!(parse_version_output(mixed).as_deref(), Some("1.37.5.4"));
    }

    #[test]
    fn version_parsing_handles_the_shapes_each_tool_actually_prints() {
        assert_eq!(parse_version_output("v22.12.0\n").as_deref(), Some("22.12.0"));
        assert_eq!(parse_version_output("1.37.5.4\n").as_deref(), Some("1.37.5.4"));
        assert_eq!(parse_version_output("10.9.0\n").as_deref(), Some("10.9.0"));
        // 整段都没有版本号 → None，而不是返回整段噪音
        assert!(parse_version_output("command not found\n").is_none());
        assert!(parse_version_output("").is_none());
    }

    #[test]
    fn node_major_gate_is_22_per_upstream_nvmrc() {
        // 依据是 CloudCLI 的 .nvmrc 写 v22（其 package.json 无 engines 字段）
        assert_eq!(MIN_NODE_MAJOR, 22);
        assert!(node_satisfies("v22.12.0"));
        assert!(node_satisfies("22.12.0"));
        assert!(node_satisfies("v24.0.0"));
        assert!(!node_satisfies("v20.19.0"));
        // 解析不出来时保守判不满足——比谎称满足好，后者会让用户装到一半才发现
        assert!(!node_satisfies("unknown"));
        assert!(!node_satisfies(""));
    }

    /// 对本机真实环境联调。默认 `#[ignore]`——它断言的是**这台机器**的状态
    /// （node 22.x via nvm、cloudcli 1.37.5.4、有 brew），在 CI 或别人机器上会红。
    ///
    /// Run: `cargo +stable test cloudcli::env::tests::live -- --ignored --nocapture`
    #[test]
    #[ignore = "依赖本机环境，需手动跑"]
    fn live_probe_matches_this_machine() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let env = rt.block_on(probe_env()).expect("探测永不应返回 Err");
        println!("{env:#?}");

        let node_version = env.node.version.as_deref().expect("本机装了 node");
        assert!(
            node_version.starts_with("22."),
            "本机 node 应是 22.x，实际 {node_version}"
        );
        assert!(env.node_satisfied);
        assert_eq!(env.min_node_major, 22);

        let cli_version = env.cloudcli.version.as_deref().expect("本机装了 cloudcli");
        assert_eq!(
            cli_version.split('.').count(),
            4,
            "本机 cloudcli 版本是四段（{cli_version}），这正是 needs_update 要处理的形状"
        );
        // 四段本机版本 vs 三段 npm latest 判为「不需要更新」——本批次的核心交付。
        let latest = cli_version
            .rsplit_once('.')
            .map(|(head, _)| head.to_string())
            .unwrap();
        assert!(
            !needs_update(cli_version, &latest),
            "{cli_version} vs {latest} 不该判为需要更新"
        );

        assert!(
            env.package_managers.contains(&"brew".to_string()),
            "本机 brew 在 /opt/homebrew/bin"
        );
        assert!(
            env.package_managers.contains(&"nvm".to_string()),
            "本机有 ~/.nvm/nvm.sh（nvm 是 shell function，探测走文件存在而非 which）"
        );
    }

    #[test]
    fn probe_distinguishes_missing_from_failed() {
        // 「没装」与「探测失败」是两种状态（Global Constraints）。
        // 把探测失败显示成没装，会让用户去装一个其实已经存在的环境。
        let missing = ToolProbe::missing();
        assert!(missing.path.is_none());
        assert!(!missing.probe_failed, "没装不是探测失败");

        let failed = ToolProbe::probe_failed("/usr/bin/node");
        assert_eq!(failed.path.as_deref(), Some("/usr/bin/node"));
        assert!(failed.version.is_none());
        assert!(failed.probe_failed, "有路径但版本读不出来才叫探测失败");
    }
}

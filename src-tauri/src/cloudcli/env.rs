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
/// 不用正则 crate（仓库没这个依赖），手写字符判定：取第一条以 `v?数字` 开头的行，
/// 从行首截取 `数字(.数字)+` 这一段。
///
/// **从行首截取而不是要求整行都是数字段**：node 在 RC / nightly 上输出
/// `v23.0.0-rc.1`，要求整行匹配会让它解析失败 → `probeFailed` → 卡片说
/// 「找到了 node 但读不出版本号」且不给安装出路，而那是个合法安装。
/// prerelease 后缀直接丢掉——版本门禁只看 major。
///
/// **仍然锚定行首**：不这样做的话 `Listening on http://127.0.0.1:3001` 会被当成
/// 版本 `127.0.0.1`，major 127 过门禁，界面报「node 环境就绪」而我们根本没读到版本。
pub(super) fn parse_version_output(stdout: &str) -> Option<String> {
    stdout.lines().find_map(|line| {
        let candidate = line.trim();
        let candidate = candidate.strip_prefix('v').unwrap_or(candidate);
        // 行首必须是数字，否则这行不是版本输出。
        if !candidate.starts_with(|c: char| c.is_ascii_digit()) {
            return None;
        }
        // 截到第一个既非数字也非点的字符为止，丢掉 prerelease / build 后缀。
        let numeric: String = candidate
            .chars()
            .take_while(|c| c.is_ascii_digit() || *c == '.')
            .collect();
        // 去掉截断后可能留下的尾点（`1.2.` → `1.2`）。
        let numeric = numeric.trim_end_matches('.');
        // 至少两段才算版本号：单个数字（`22`）更可能是别的输出里的数字。
        let segments_ok = numeric.contains('.')
            && numeric
                .split('.')
                .all(|seg| !seg.is_empty() && seg.bytes().all(|b| b.is_ascii_digit()));
        segments_ok.then(|| numeric.to_string())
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

/// 本机版本是否落后于发布清单里的 latest。**比全部四段。**
///
/// 曾经只比前三段，照的是上游 `isNewerVersion`
/// （`claudecodeui/server/modules/cli/cli.service.ts:70`，循环条件
/// `partIndex < 3`）。那个写法的前提是「latest 来自 npm registry，是三段，
/// 而本机是四段」——两边段数不同，第四段无从比较，只能忽略。
///
/// **前提已经不成立**：latest 改从灵妙自己的 OSS `versions.json` 读
/// （`app_settings::latest_version_source`），那里的版本号跟本机一样是四段。
/// 继续只比前三段会让 `1.37.5.4` → `1.37.5.5` 这种发布**静默判为无更新**，
/// 而灵妙分支的日常迭代恰好都落在第四段上——等于更新提示永远不出现。
///
/// 任一侧首段解析不出来 → `false`（保守不更新）：谎称有更新等于让用户
/// 跑一次 10 分钟的安装换来什么都没变。
///
/// **没有生产调用方是刻意的**：latest 由前端查（复用
/// `fetch_latest_agent_version` 的 15 分钟缓存），Rust 侧拿不到 latest，
/// 所以真正做判定的是前端的 `cloudcliUpdateAvailable`。这个函数是那份实现的
/// **权威语义参照**——两侧的测试读同一份 fixture
/// （`src/components/app-settings/cloudcli/version-cases.json`），
/// 任一侧改坏都会在那组用例上翻车。删掉它等于让前端那份判定失去跨语言锚点。
#[allow(dead_code)]
pub(super) fn needs_update(local: &str, latest: &str) -> bool {
    let seg = |v: &str, i: usize| -> Option<u32> {
        v.trim().split('.').nth(i).and_then(|s| s.parse().ok())
    };
    // 首段必须两边都解析成功，否则视为版本未知。
    if seg(local, 0).is_none() || seg(latest, 0).is_none() {
        return false;
    }
    for i in 0..4 {
        // 缺段补 0：`1.37.5` vs `1.37.5.0` 应判为相等。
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
///
/// **必须注入 `login_shell_path()`**，即便已经拿到了绝对路径：`cloudcli` 的 shebang
/// 是 `#!/usr/bin/env node`，而 `execve` 解析 shebang 用的是**调用方的 PATH**，
/// 不是脚本自身所在的目录。从 Dock / Finder 启动的 `.app` 继承 launchd 的 PATH
/// （本机 `launchctl getenv PATH` 为空 → `/usr/bin:/bin:/usr/sbin:/sbin`），
/// 那里面没有 nvm 的 node。
///
/// 失败态**不是报错**：`env: node: No such file or directory` 走 stderr（已丢弃），
/// exit 127，stdout 空 → `parse_version_output` 返回 `None` → `probe_failed`，
/// 面板显示「找到了 CloudCLI，但读不出版本号」并给出路径——路径明明是对的，
/// 在终端里手跑那条命令又完全正常，于是没有任何线索指向 PATH。
///
/// 同文件的 `detect_path`（`platform/unix.rs`）与 `service.rs::spawn_env` 都注入了，
/// 所以「路径探得到、服务起得来、偏偏版本读不出」正是这一处漏注入的特征表现。
async fn read_version(path: &str) -> Option<String> {
    read_version_with_path(path, crate::platform::login_shell_path()).await
}

/// `read_version` 的可测形式：`search_path` 是注入给子进程的 `PATH`。
///
/// 把 PATH 提成参数**只为可测**——`ps eww` 在 macOS 上读不到其他进程的环境
/// （SIP），所以「PATH 真的注进去了」这件事只能靠在测试里换一个 PATH 来验：
/// 给对的 PATH 能读出版本、给最小 PATH 读不出来。生产调用方只有
/// `read_version` 一个，固定用 `login_shell_path()`。
async fn read_version_with_path(path: &str, search_path: &str) -> Option<String> {
    let mut cmd = tokio::process::Command::new(path);
    cmd.arg("--version")
        .env("PATH", search_path)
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
///
/// **不能用 `command -v`**：nvm 的 lazy-load 配置把 `node` 定义成 shell function
/// （本机 `~/.zshrc:113`），而 `command -v` 会把函数按名字返回——实测
/// `zsh -l -i -c 'command -v node'` 输出裸 `node`。那样这个兜底对它的目标场景
/// （刚用 nvm 装完 node）恰好失效。`which -p` 跳过函数与别名、只查 PATH。
fn fallback_probe_script(binary: &str) -> String {
    format!("which -p {binary}")
}

/// 兜底输出是否是一个可用路径。
///
/// 挡掉非路径输出：别的 shell / 别的配置可能回 `node: aliased to ...` 这类描述，
/// 而把它当路径去 spawn 会得到一个没有线索的失败。
fn accept_fallback_path(stdout: &str) -> Option<String> {
    let path = stdout.trim();
    (!path.is_empty() && PathBuf::from(path).is_absolute()).then(|| path.to_string())
}

async fn shell_fallback_path(binary: &str) -> Option<String> {
    let shell = crate::platform::default_shell_command().program;
    let script = fallback_probe_script(binary);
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
    accept_fallback_path(&String::from_utf8_lossy(&out.stdout))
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

/// 一次探齐卡片一与卡片二所需的全部状态，连结构化的 `PackageManagers` 一起返回。
///
/// `install.rs` 需要结构化版本（按平台挑命令），前端只需要名字列表。一起返回是为了
/// 整个面板一次刷新只探一遍——`detect_path("brew")` 是个 `which` 子进程，探两遍纯属
/// 浪费，而「工具没装」时每次 miss 还要多付一次交互登录 shell。
///
/// **永不因单项失败而 `Err`**（Global Constraints）：每个子项各自降级成
/// `missing` 或 `probe_failed`。前端继续用 `Promise.allSettled` 编排，
/// 「没装」「版本不够」「探测失败」在界面上是三种不同呈现。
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

// 环境探测没有独立命令：前端一次 `cloudcli_env_and_plan`（`install.rs`）同时拿到
// 状态与安装计划，这样一次刷新只探一遍环境。分成两个命令会让每次刷新跑两轮
// `which` + `--version`，而代价最大的恰是「工具没装」那条路（每次 miss 触发一次
// 交互登录 shell，实测四次合计 4.3s）。

#[cfg(test)]
mod tests {
    use super::*;

    /// 与前端 `cloudcliUpdateAvailable` **共用**的版本比较用例。
    ///
    /// 共用而不是各抄一份是重点：抄一份的话改坏其中一侧，那侧的测试照样全绿，
    /// 两份实现静默分叉，而本机那个「四段 vs 三段」的状态会先在界面上翻车。
    /// fixture 走 `include_str!`，所以文件被删或改坏会在编译期 / 测试期暴露。
    #[test]
    fn needs_update_matches_the_shared_cases_with_the_frontend() {
        #[derive(serde::Deserialize)]
        struct Case {
            local: String,
            latest: String,
            expected: bool,
            why: String,
        }
        #[derive(serde::Deserialize)]
        struct Fixture {
            cases: Vec<Case>,
        }

        const RAW: &str = include_str!("../../../src/components/app-settings/cloudcli/version-cases.json");
        let fixture: Fixture = serde_json::from_str(RAW).expect("fixture 必须是合法 JSON");
        assert!(fixture.cases.len() >= 10, "用例太少说明 fixture 被削过");

        for c in &fixture.cases {
            assert_eq!(
                needs_update(&c.local, &c.latest),
                c.expected,
                "{} vs {} 应为 {}（{}）",
                c.local,
                c.latest,
                c.expected,
                c.why
            );
        }

        // fixture 必须盖住本机真实状态，否则共用它没有意义。
        assert!(
            fixture
                .cases
                .iter()
                .any(|c| c.local == "1.37.5.4" && c.latest == "1.37.5" && !c.expected),
            "fixture 必须含本机真实状态 1.37.5.4 vs 1.37.5 → 不需要更新"
        );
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
    fn version_parsing_accepts_prerelease_node() {
        // 要求整行都是数字段的话，`node --version` 在 RC / nightly 上的输出
        // （`v23.0.0-rc.1`）会解析失败 → `probeFailed` → 卡片说「找到了 node，
        // 但读不出版本号」且不给任何安装出路。而那是个合法安装。
        assert_eq!(
            parse_version_output("v23.0.0-rc.1\n").as_deref(),
            Some("23.0.0"),
            "取前导的数字段，后缀丢掉——版本门禁只看 major"
        );
        assert_eq!(
            parse_version_output("v22.12.0-nightly20240101abc\n").as_deref(),
            Some("22.12.0"),
        );
        assert!(node_satisfies("23.0.0"), "prerelease 的 major 照样该过门禁");
    }

    #[test]
    fn version_parsing_does_not_mistake_an_ip_for_a_version() {
        // 放宽成「取行内前导数字段」之后要确认噪音行仍被挡住。
        // `127.0.0.1` 被当成版本的后果是 major=127 → 「node 环境就绪」，
        // 而实际上我们根本没读到版本。
        assert!(
            parse_version_output("Listening on http://127.0.0.1:3001\n").is_none(),
            "行首不是版本号就不该从行中间捞一个出来"
        );
        assert!(parse_version_output("command not found\n").is_none());
        assert!(parse_version_output("  \n\n").is_none());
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
        let (env, _) = rt
            .block_on(probe_env_with_managers())
            .expect("探测永不应返回 Err");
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
        // 本机版本 vs 自己判为「不需要更新」。
        assert!(
            !needs_update(cli_version, cli_version),
            "{cli_version} 与自己比不该判为需要更新"
        );
        // 第四段 +1 必须判为有更新——灵妙分支的迭代都落在这一段，而之前
        // 「只比前三段」的实现会把它漏掉（latest 改读 OSS 后两边都是四段）。
        let (head, last) = cli_version.rsplit_once('.').unwrap();
        let bumped = format!("{head}.{}", last.parse::<u32>().unwrap() + 1);
        assert!(
            needs_update(cli_version, &bumped),
            "{cli_version} vs {bumped} 该判为需要更新（第四段）"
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
    fn env_status_and_install_plan_share_one_probe() {
        // 两个命令各自探一遍的话，面板每次刷新就跑两轮
        // `which node` / `which cloudcli` / `which brew` / `node --version` /
        // `cloudcli --version`——而且这正好抵消了 `probe_env_with_managers`
        // 合并探测的目的。
        //
        // 代价最大的恰是出问题的那条路：每个「没装」的工具都会触发一次交互登录
        // shell（`-l -i`），实测四次这样的 spawn 合计 4.3s，而「完全没装 node」的
        // 用户每点一次刷新都要等两遍。
        //
        // 判据：`cloudcli_install_plan` 必须能接收已探好的结果，而不是自己再探。
        let probed = CloudCliEnvStatus {
            node: ToolProbe::found("/n/v22/bin/node", "22.12.0"),
            cloudcli: ToolProbe::missing(),
            node_satisfied: true,
            min_node_major: MIN_NODE_MAJOR,
            package_managers: vec!["nvm".into()],
        };
        let pm = PackageManagers {
            nvm: true,
            ..Default::default()
        };
        // 纯函数版本：给定探测结果直接出计划，不碰任何子进程。
        let plan = super::super::install::plan_from_env(&probed, &pm, false, "15.1");
        assert_eq!(plan.node_commands.len(), 1, "有 nvm 就该给出 node 命令");
        assert!(plan.diagnostic_prompt.contains("22.12.0"), "提示词要带上已探到的版本");
        assert!(
            plan.diagnostic_prompt.contains("cloudcli-install"),
            "node 达标时卡点是 cloudcli 安装"
        );
    }

    #[test]
    fn fallback_probe_script_skips_shell_functions() {
        // `command -v node` 在 nvm 的 lazy-load 配置下返回的是**函数名** `node`，不是路径
        // （本机 `~/.zshrc:113` 就是 `node() { ... \. "$NVM_DIR/nvm.sh"; node "$@"; }`，
        // 实测 `zsh -l -i -c 'command -v node'` → `node`）。
        //
        // 这个兜底存在的唯一理由就是「刚装完 node、OnceLock 里的 PATH 是旧的」
        // （Review Focus 3），而 nvm 恰是最常见的那种装法——用 `command -v` 等于这个
        // 兜底对它的目标场景失效，表现为用户装完 node 仍看到「未检测到 node」。
        //
        // `which -p` 跳过函数与别名、只查 PATH（zsh/bash 都支持）。
        let script = fallback_probe_script("node");
        assert!(
            !script.contains("command -v"),
            "command -v 会把 shell function 当成结果返回：{script}"
        );
        assert!(script.contains("which -p"), "需要跳过函数的查法：{script}");
        assert!(script.contains("node"));
    }

    #[test]
    fn fallback_probe_rejects_non_path_output() {
        // 即便换了查法，也仍要挡住非路径输出——别的 shell / 别的配置可能回别的东西。
        assert_eq!(accept_fallback_path("node"), None, "裸名字不是路径");
        assert_eq!(accept_fallback_path(""), None);
        assert_eq!(
            accept_fallback_path("node: aliased to /x/node"),
            None,
            "which 的别名描述不是路径"
        );
        assert_eq!(
            accept_fallback_path("  /Users/x/.nvm/versions/node/v22.12.0/bin/node \n"),
            Some("/Users/x/.nvm/versions/node/v22.12.0/bin/node".to_string()),
        );
    }

    /// **真因回归**：`cloudcli` 的 shebang 是 `#!/usr/bin/env node`，而 `execve`
    /// 解析 shebang 用的是**调用方的 PATH**，不是脚本自身所在的目录。
    ///
    /// 从 Dock / Finder 启动的 `.app` 继承 launchd 的 PATH（实测 `launchctl getenv
    /// PATH` 为空 → `/usr/bin:/bin:/usr/sbin:/sbin`），里面没有 nvm 的 node。
    /// 不注入 `login_shell_path()` 的表现**不是报错**：`env: node: No such file or
    /// directory` 走 stderr（被 `Stdio::null()` 丢掉），exit 127、stdout 空，
    /// 于是 `probe_failed` → 面板显示「找到了 CloudCLI，但读不出版本号」并给出
    /// 一个完全正确的路径，而在终端里手跑同一条命令一切正常。
    ///
    /// 这里用一个**真的带 shebang 的脚本**复现，而不是断言源码里有那行 `.env(...)`：
    /// 要钉死的是「子进程能不能解析 shebang 里的解释器」这个行为本身。
    #[cfg(unix)]
    #[test]
    fn read_version_injects_path_so_a_shebang_script_can_find_its_interpreter() {
        use std::io::Write;
        use std::os::unix::fs::PermissionsExt;

        let dir = std::env::temp_dir().join(format!("lingmiao-shebang-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // 收尾用 guard：断言失败时也要把临时目录删掉。
        struct Cleanup(std::path::PathBuf);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let _cleanup = Cleanup(dir.clone());

        // 「解释器」：一个只会打印版本号的壳，名字刻意不在任何标准目录里。
        let interp = dir.join("lingmiao-fake-node");
        {
            let mut f = std::fs::File::create(&interp).unwrap();
            writeln!(f, "#!/bin/sh").unwrap();
            writeln!(f, "echo 1.37.6.1").unwrap();
        }
        std::fs::set_permissions(&interp, std::fs::Permissions::from_mode(0o755)).unwrap();

        // 「cloudcli」：shebang 指向上面那个解释器，**只写名字不写路径**——
        // 这正是 `#!/usr/bin/env node` 的形状。
        let tool = dir.join("fake-cloudcli");
        {
            let mut f = std::fs::File::create(&tool).unwrap();
            writeln!(f, "#!/usr/bin/env lingmiao-fake-node").unwrap();
        }
        std::fs::set_permissions(&tool, std::fs::Permissions::from_mode(0o755)).unwrap();

        let tool_path = tool.to_str().unwrap();
        let rt = tokio::runtime::Runtime::new().unwrap();

        // PATH 里有解释器 → 读得出版本。这是注入 `login_shell_path()` 后的行为。
        let found = rt.block_on(read_version_with_path(tool_path, dir.to_str().unwrap()));
        assert_eq!(
            found.as_deref(),
            Some("1.37.6.1"),
            "PATH 里有解释器时必须读出版本号"
        );

        // 最小 PATH（launchd 给 GUI app 的那个）→ 读不出来。
        // 这一条就是不注入 PATH 时用户实际撞到的状态。
        let missing = rt.block_on(read_version_with_path(
            tool_path,
            "/usr/bin:/bin:/usr/sbin:/sbin",
        ));
        assert!(
            missing.is_none(),
            "解释器不在 PATH 上时 stdout 为空，这正是要靠注入 PATH 避免的失败态"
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

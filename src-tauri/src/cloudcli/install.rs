//! CloudCLI 的安装决策：该跑什么命令、交给 claude 时该说什么。
//!
//! **本文件不执行任何安装，全是纯函数。** 执行由前端把命令送进内嵌 shell
//! （`OPEN_AGENT_UPGRADE_EVENT` → `ProjectPage` 的 pending 机制）。三条硬理由：
//!
//! 1. **sudo 会挂死 Rust spawn。** 非 nvm 环境下 `npm install -g` 要写
//!    `/usr/local/lib/node_modules`，需要密码。Rust spawn 的 stdin 是 `null`，
//!    密码提示无处输入，表现为进程永久卡住而不是报错。内嵌 shell 是交互 PTY。
//! 2. **nvm 是 shell function，不是可执行文件。** 本机实测 `which nvm` 返回
//!    `.zshrc` 里的函数定义，`sh -c 'nvm --version'` 报 command not found。
//! 3. **10 分钟的编译需要实时输出，而内嵌 shell 本来就是实时的**（Spec A §5.1
//!    卡片二要求「进度反馈且不阻塞 UI」——走内嵌 shell 这条设计压力直接消失）。
//!
//! 代价：灵妙拿不到退出码与报错输出。补偿是**探测结果就是判据**——装上了版本号
//! 就会变，比解析退出码可靠（npm 有时退 0 但包是坏的）。

use serde::Serialize;

use super::env::{self, PackageManagers, MIN_NODE_MAJOR};

/// CloudCLI 的 npm 包名。
const CLOUDCLI_PKG: &str = "@cloudcli-ai/cloudcli";

/// 国内镜像（AGENTS.md 镜像源规范）。10 分钟的安装里下载占相当一部分。
const NPM_MIRROR: &str = "https://registry.npmmirror.com";

/// 装不上时的官方文档落点（第三层降级）。
const DOCS_URL: &str = "https://www.npmjs.com/package/@cloudcli-ai/cloudcli";

/// 一条可执行的安装命令。`label` 是 i18n key，由前端 `t()` 渲染——
/// Rust 侧不拼人类可读文案（错误串返回纯 key 的同一条纪律）。
#[derive(Serialize, Debug, PartialEq, Clone)]
pub struct InstallCommand {
    pub label: String,
    pub command: String,
}

impl InstallCommand {
    fn new(label: &str, command: String) -> Self {
        Self {
            label: label.to_string(),
            command,
        }
    }
}

/// 拼诊断提示词所需的全部上下文。
#[derive(Debug, Default)]
pub struct DiagnosticContext {
    pub os: String,
    pub os_version: String,
    pub node_version: Option<String>,
    pub node_satisfied: bool,
    pub cloudcli_version: Option<String>,
    pub package_managers: Vec<String>,
    pub attempted_commands: Vec<String>,
    /// 卡在哪一步：`node-install` 或 `cloudcli-install`。由探测结果派生，
    /// 不是入参——面板没有「用户选了哪一步」的上下文，派生才能保证提示词与
    /// 界面显示的卡点一致。
    pub stage: String,
}

/// 前端渲染卡片一/卡片二的动作区所需的全部内容。
#[derive(Serialize, Debug, PartialEq, Clone)]
pub struct CloudCliInstallPlan {
    #[serde(rename = "nodeCommands")]
    pub node_commands: Vec<InstallCommand>,
    #[serde(rename = "cloudcliCommand")]
    pub cloudcli_command: InstallCommand,
    #[serde(rename = "updateCommand")]
    pub update_command: InstallCommand,
    #[serde(rename = "diagnosticPrompt")]
    pub diagnostic_prompt: String,
    #[serde(rename = "docsUrl")]
    pub docs_url: String,
}

// ── 纯函数：命令决策 ─────────────────────────────────────────────────────────

/// 按平台与已探测到的包管理器给出 node 安装命令，**按优先级排序**。
///
/// 返回 `Vec` 而非 `Option` 是为了「优先项失败可继续试下一条」，照
/// `lingmiao_init.rs::rg_pkg_install_command` 的既有形状。
///
/// 优先级（Spec A §5.1 允许实现者调整，已在 PR 说明）：
/// - mac：**nvm 优先**——装在用户目录下、不需要 sudo，且与本机现状一致；无则 Homebrew
/// - Windows：**winget 优先**——系统自带、无需先装工具；无则 nvm-windows
///
/// **空 `Vec` 是有意义的返回**：一个包管理器都没探到时前端据此落到第三层
/// （手动命令 + 文档链接），而不是给一个点下去什么都不发生的按钮（Review Focus 5）。
///
/// `is_windows` 作为参数而非 `cfg!`，为的是两平台分支都参与编译、都能在 mac 上
/// 被测试覆盖——这是本批次对 Spec A §3.9 唯一能在本机验的部分。
pub(super) fn node_install_commands(
    is_windows: bool,
    pm: &PackageManagers,
) -> Vec<InstallCommand> {
    let mut out = Vec::new();
    if is_windows {
        if pm.winget {
            out.push(InstallCommand::new(
                "cloudcli.node.installViaWinget",
                "winget install OpenJS.NodeJS.LTS -e \
                 --accept-source-agreements --accept-package-agreements"
                    .to_string(),
            ));
        }
        if pm.nvm_windows {
            out.push(InstallCommand::new(
                "cloudcli.node.installViaNvm",
                format!("nvm install {MIN_NODE_MAJOR} && nvm use {MIN_NODE_MAJOR}"),
            ));
        }
    } else {
        if pm.nvm {
            out.push(InstallCommand::new(
                "cloudcli.node.installViaNvm",
                format!("nvm install {MIN_NODE_MAJOR} && nvm use {MIN_NODE_MAJOR}"),
            ));
        }
        if pm.homebrew {
            // **`brew link` 不可省**：`node@N` 是 keg-only 的（本机实测
            // `brew info node@22` → "not symlinked into /opt/homebrew"，且
            // `ls /opt/homebrew/bin/node*` 无匹配）。只跑 install 的话 brew 报成功
            // 而 node 永远不在 PATH 上，卡片继续显示「未检测到 node」，重启也没用
            // （keg-only 与 PATH 缓存无关）——而 node 不达标又让 CloudCLI 的安装按钮
            // 一直禁用，用户被彻底锁死。
            //
            // 为什么不用无版本号的 `brew install node`：那是 current（26.x），而
            // `better-sqlite3` 对很新的 node 常常既没有预编译包也编译不过，而它正是
            // 安装失败的头号来源。保留 `node@N` 与上游 `.nvmrc` 一致。
            //
            // `--overwrite` 在这条路径上没有可覆盖对象：命令只在「完全没装 node」时
            // 出现（`canAutoInstallNode` 只在 `missing` 态为真），此时
            // `/opt/homebrew/bin/node` 不存在——否则 `detect_path` 就找到了。
            out.push(InstallCommand::new(
                "cloudcli.node.installViaBrew",
                format!(
                    "brew install node@{MIN_NODE_MAJOR} && \
                     brew link --overwrite --force node@{MIN_NODE_MAJOR}"
                ),
            ));
        }
    }
    out
}

/// CloudCLI 的安装/更新命令。
///
/// 更新钉 `@latest`：不钉的话 npm 可能直接复用本地缓存里的旧版本，
/// 用户跑了 10 分钟换来版本号没变。
pub(super) fn cloudcli_install_command(update: bool) -> InstallCommand {
    let spec = if update {
        format!("{CLOUDCLI_PKG}@latest")
    } else {
        CLOUDCLI_PKG.to_string()
    };
    InstallCommand::new(
        if update {
            "cloudcli.install.update"
        } else {
            "cloudcli.install.install"
        },
        format!("npm install -g --registry={NPM_MIRROR} {spec}"),
    )
}

/// 拼给 claude 的诊断提示词（Spec A §3.5 第二层）。
///
/// 这一层的全部价值在于「claude 能看到真实上下文」。拼一段「请帮我安装 CloudCLI」
/// 的空话等于这一层没做（Review Focus 6）。所以必须带：操作系统与版本、实际 node
/// 版本与是否达标、cloudcli 版本、探测到的包管理器、已试过的命令、镜像源、卡在哪步。
///
/// **缺的那一项**：Spec A 还列了「完整报错输出」，但安装走内嵌 shell，灵妙拿不到
/// 输出。文案里明确请用户自己贴报错，而不是假装有。
pub(super) fn diagnostic_prompt(ctx: &DiagnosticContext) -> String {
    let node_line = match (&ctx.node_version, ctx.node_satisfied) {
        (None, _) => "未检测到 node".to_string(),
        (Some(v), false) => {
            format!("已装 {v}，**不满足**要求的 {MIN_NODE_MAJOR}+（这可能就是安装失败的原因）")
        }
        (Some(v), true) => format!("已装 {v}，满足要求的 {MIN_NODE_MAJOR}+"),
    };
    let cli_line = match &ctx.cloudcli_version {
        Some(v) => format!("已装 {v}"),
        None => "未安装".to_string(),
    };
    let pm_line = if ctx.package_managers.is_empty() {
        "未探测到任何包管理器（nvm / brew / winget / scoop 都没有）".to_string()
    } else {
        ctx.package_managers.join("、")
    };
    let attempted = if ctx.attempted_commands.is_empty() {
        "（尚未执行过安装命令）".to_string()
    } else {
        ctx.attempted_commands
            .iter()
            .map(|c| format!("- `{c}`"))
            .collect::<Vec<_>>()
            .join("\n")
    };

    format!(
        "请帮我在这台机器上把 CloudCLI 的运行环境装好。\n\
         \n\
         ## 当前环境\n\
         \n\
         - 操作系统：{os} {os_version}\n\
         - node：{node_line}\n\
         - CloudCLI（`{CLOUDCLI_PKG}`）：{cli_line}\n\
         - 可用的包管理器：{pm_line}\n\
         - 卡在哪一步：`{stage}`\n\
         \n\
         ## 已尝试的命令\n\
         \n\
         {attempted}\n\
         \n\
         ## 要求\n\
         \n\
         1. node 必须是 {MIN_NODE_MAJOR} 或更高——CloudCLI 的 `.nvmrc` 写的是 \
         `v{MIN_NODE_MAJOR}`。\n\
         2. npm 安装请加国内镜像 `--registry={NPM_MIRROR}`，否则下载会很慢。\n\
         3. 安装耗时通常超过 10 分钟，主要花在 `better-sqlite3` 的本地编译上。\
         这也是安装失败最常见的来源：macOS 需要 Xcode Command Line Tools，\
         Windows 需要 node-gyp + MSVC 工具链。**先确认编译工具链再重试。**\n\
         4. 如果我已有 node 但版本不够，请先告诉我切换版本会影响哪些现有的全局包，\
         再问我要不要切——不要直接切。\n\
         \n\
         ## 我这边会补充的\n\
         \n\
         安装是在灵妙的内嵌终端里跑的，灵妙拿不到完整报错输出。\
         请让我把终端里的报错贴给你。\n",
        os = ctx.os,
        os_version = ctx.os_version,
        stage = ctx.stage,
    )
}

/// 该报哪一步卡住：node 不达标就是 node 的事，否则是 cloudcli 的事。
fn stage_for(node_satisfied: bool) -> &'static str {
    if node_satisfied {
        "cloudcli-install"
    } else {
        "node-install"
    }
}

/// 给定**已探好的**环境结果组装安装计划。纯函数，不碰任何子进程。
///
/// 抽成纯函数是为了让 `cloudcli_env_status` 与 `cloudcli_install_plan` 共用一次探测。
/// 两个命令各自探一遍的话，面板每次刷新要跑两轮 `which` + `--version`；而代价最大的
/// 恰是出问题的那条路——每个「没装」的工具都会触发一次交互登录 shell（`-l -i`），
/// 实测四次这样的 spawn 合计 4.3s，用户每点一次刷新都要等两遍。
pub(super) fn plan_from_env(
    status: &env::CloudCliEnvStatus,
    pm: &PackageManagers,
    is_windows: bool,
    os_version: &str,
) -> CloudCliInstallPlan {
    let node_commands = node_install_commands(is_windows, pm);
    let cloudcli_command = cloudcli_install_command(false);
    let update_command = cloudcli_install_command(true);

    // 已试过的命令取「当前状态下推荐的那条」：灵妙不记录历史，但把推荐命令
    // 写进提示词能让 claude 知道我们本来要跑什么，而不是从零猜。
    let attempted_commands = if status.node_satisfied {
        vec![cloudcli_command.command.clone()]
    } else {
        node_commands.iter().map(|c| c.command.clone()).collect()
    };

    let ctx = DiagnosticContext {
        os: std::env::consts::OS.to_string(),
        os_version: os_version.to_string(),
        node_version: status.node.version.clone(),
        node_satisfied: status.node_satisfied,
        cloudcli_version: status.cloudcli.version.clone(),
        package_managers: status.package_managers.clone(),
        attempted_commands,
        stage: stage_for(status.node_satisfied).to_string(),
    };

    CloudCliInstallPlan {
        node_commands,
        cloudcli_command,
        update_command,
        diagnostic_prompt: diagnostic_prompt(&ctx),
        docs_url: DOCS_URL.to_string(),
    }
}

// ── Tauri 命令 ───────────────────────────────────────────────────────────────

/// 探一次环境，连带算出安装计划。**不执行任何命令。**
///
/// 返回 `(状态, 计划)` 而不是分两个命令，为的是一次刷新只探一遍环境
/// （理由见 `plan_from_env`）。前端据此一次 invoke 拿齐两张卡片要的全部数据。
#[tauri::command]
pub async fn cloudcli_env_and_plan() -> Result<(env::CloudCliEnvStatus, CloudCliInstallPlan), String>
{
    let (status, pm) = env::probe_env_with_managers().await?;
    // `sw_vers` / `ver` 是进程启动，不能在 async 上下文里直接跑。
    let os_version = tokio::task::spawn_blocking(os_version)
        .await
        .map_err(|e| e.to_string())?;
    let plan = plan_from_env(&status, &pm, cfg!(windows), &os_version);
    Ok((status, plan))
}

/// 操作系统版本号。拿不到时返回 `unknown` 而不是报错——提示词少一项信息
/// 远好过整个降级层不可用。
/// 必须走 `configure_background_command`：Windows 上不加 `CREATE_NO_WINDOW` 会在
/// 每次面板刷新时闪一个控制台窗口（仓库里另外 20 处 `Command` 调用都加了）。
fn os_version() -> String {
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("sw_vers");
        c.arg("-productVersion");
        c
    };
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = std::process::Command::new("cmd");
        c.args(["/C", "ver"]);
        c
    };
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let mut cmd = {
        let mut c = std::process::Command::new("uname");
        c.arg("-r");
        c
    };

    cmd.stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    crate::subprocess::configure_background_command(&mut cmd);

    cmd.output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "unknown".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base_ctx() -> DiagnosticContext {
        DiagnosticContext {
            os: "macos".into(),
            os_version: "15.1".into(),
            node_version: None,
            node_satisfied: false,
            cloudcli_version: None,
            package_managers: vec!["brew".into(), "nvm".into()],
            attempted_commands: vec![],
            stage: "node-install".into(),
        }
    }

    #[test]
    fn mac_prefers_nvm_then_homebrew() {
        let both = PackageManagers {
            nvm: true,
            homebrew: true,
            ..Default::default()
        };
        let cmds = node_install_commands(false, &both);
        assert!(
            cmds[0].command.contains("nvm install"),
            "nvm 优先：装在用户目录、不要 sudo"
        );

        let brew_only = PackageManagers {
            homebrew: true,
            ..Default::default()
        };
        let cmds = node_install_commands(false, &brew_only);
        assert_eq!(cmds.len(), 1);
        assert!(cmds[0].command.contains("brew install"));
    }

    #[test]
    fn homebrew_command_puts_node_on_path_not_just_in_the_cellar() {
        // `node@22` 是 keg-only（本机实测 `brew info node@22`：
        // "node@22 is keg-only, which means it was not symlinked into /opt/homebrew"，
        // 且 `ls /opt/homebrew/bin/node*` 无匹配）。
        //
        // 只给 `brew install node@22` 的后果是**用户被锁死**：brew 报成功，但 node 永远
        // 不在 PATH 上，卡片继续显示「未检测到 node」，而 `restartHint` 让用户重启也没用
        // （keg-only 与 PATH 缓存无关）。node 不达标又让 CloudCLI 安装按钮一直禁用，
        // 于是整个面板对「有 brew、没 nvm、没 node」的 mac 用户不可用。
        let brew_only = PackageManagers {
            homebrew: true,
            ..Default::default()
        };
        let cmd = &node_install_commands(false, &brew_only)[0].command;
        // 要么用非 keg-only 的无版本号 formula，要么装完显式 link。
        let lands_on_path = !cmd.contains("node@") || cmd.contains("brew link");
        assert!(
            lands_on_path,
            "keg-only 的 node@N 装完不在 PATH 上，必须 link 或改用无版本号 formula：{cmd}"
        );
    }

    #[test]
    fn windows_prefers_winget_then_nvm_windows() {
        let both = PackageManagers {
            winget: true,
            nvm_windows: true,
            ..Default::default()
        };
        let cmds = node_install_commands(true, &both);
        assert!(
            cmds[0].command.contains("winget install"),
            "winget 系统自带，不需先装工具"
        );
        assert!(cmds[0].command.contains("OpenJS.NodeJS"));

        let nvmw = PackageManagers {
            nvm_windows: true,
            ..Default::default()
        };
        let cmds = node_install_commands(true, &nvmw);
        assert!(cmds[0].command.contains("nvm install"));
    }

    #[test]
    fn no_package_manager_yields_no_commands_so_ui_falls_to_manual() {
        // Review Focus 5：一个包管理器都没有时不能给一个点下去什么都不发生的按钮。
        // 返回空 → 前端据此落到第三层（手动命令 + 文档链接）。
        assert!(node_install_commands(false, &PackageManagers::default()).is_empty());
        assert!(node_install_commands(true, &PackageManagers::default()).is_empty());
    }

    #[test]
    fn cloudcli_install_uses_the_china_mirror() {
        // AGENTS.md 镜像源规范。10 分钟的安装里下载占相当一部分。
        let c = cloudcli_install_command(false);
        assert!(c.command.contains("registry.npmmirror.com"));
        assert!(c.command.contains("@cloudcli-ai/cloudcli"));
        assert!(
            c.command.contains("-g"),
            "必须全局装，否则 PATH 里没有 cloudcli"
        );
    }

    #[test]
    fn update_pins_latest_so_npm_does_not_keep_a_cached_old_version() {
        let c = cloudcli_install_command(true);
        assert!(c.command.contains("@latest"));
        assert!(c.command.contains("registry.npmmirror.com"));
    }

    #[test]
    fn diagnostic_prompt_carries_the_context_that_makes_this_layer_worth_having() {
        // Spec A §3.5 第二层的全部价值是「claude 能看到真实报错」。
        // 拼一段「请帮我安装 CloudCLI」的空话等于这一层没做（Review Focus 6）。
        let ctx = DiagnosticContext {
            os: "macos".into(),
            os_version: "15.1".into(),
            node_version: Some("20.19.0".into()),
            node_satisfied: false,
            cloudcli_version: None,
            package_managers: vec!["brew".into(), "nvm".into()],
            attempted_commands: vec![
                "npm install -g --registry=https://registry.npmmirror.com @cloudcli-ai/cloudcli"
                    .into(),
            ],
            stage: "cloudcli-install".into(),
        };
        let p = diagnostic_prompt(&ctx);

        for needle in [
            "macos",
            "15.1", // 操作系统与版本
            "20.19.0", // 实际 node 版本
            "22",      // 要求的下限，否则 claude 不知道差多少
            "brew",
            "nvm",                   // 可用的包管理器
            "@cloudcli-ai/cloudcli", // 要装的包
            "npmmirror",             // 镜像源，否则 claude 会用默认源
            "cloudcli-install",      // 卡在哪一步
        ] {
            assert!(p.contains(needle), "诊断提示词缺 {needle}:\n{p}");
        }
        assert!(
            p.contains("better-sqlite3"),
            "要提示原生模块编译是主要失败来源"
        );
    }

    #[test]
    fn diagnostic_prompt_states_node_is_fine_when_it_is() {
        // node 达标时还说「node 版本不够」会把 claude 引向错误方向
        let ctx = DiagnosticContext {
            node_version: Some("22.12.0".into()),
            node_satisfied: true,
            cloudcli_version: Some("1.37.5.4".into()),
            ..base_ctx()
        };
        let p = diagnostic_prompt(&ctx);
        assert!(p.contains("22.12.0"));
        assert!(p.contains("1.37.5.4"));
    }

    /// 打印本机真实环境下的完整安装计划，供人工检查诊断提示词的内容
    /// （Spec A §8 明确要求人工过一遍这段提示词）。
    ///
    /// Run: `cargo +stable test cloudcli::install::tests::live -- --ignored --nocapture`
    #[test]
    #[ignore = "依赖本机环境，需手动跑并人工检查输出"]
    fn live_install_plan_for_manual_review() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let (_, plan) = rt.block_on(cloudcli_env_and_plan()).expect("探测永不应返回 Err");
        println!("--- nodeCommands ---");
        for c in &plan.node_commands {
            println!("[{}] {}", c.label, c.command);
        }
        println!("--- install --- \n{}", plan.cloudcli_command.command);
        println!("--- update --- \n{}", plan.update_command.command);
        println!("--- docs --- \n{}", plan.docs_url);
        println!("--- diagnosticPrompt ---\n{}", plan.diagnostic_prompt);
    }

    #[test]
    fn diagnostic_prompt_is_in_chinese_like_the_rest_of_the_product() {
        // 提示词是给用户的 claude 看的，用户是中文用户
        let p = diagnostic_prompt(&base_ctx());
        assert!(p.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)));
    }
}

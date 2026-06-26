# Changelog

- feat(happy): happy 设置面板完善——修复 daemon 关闭态启动失败（spawn 补 PATH 注入，解决 nvm 安装的 happy 找不到 node）；daemon 控制补全启动/关闭/重启三态；环境变量默认值改为 nexus（server=happy-api.nexus.lingmiaoai.com、webapp=happy.nexus.lingmiaoai.com）并对未配机器主动补配（happy 子进程与 daemon 均注入 resolve 后的值）；两个 URL 输入框 placeholder 显示实际生效地址。
- feat(new-task): 新建任务界面顶部新增快捷技能标签（头脑风暴/写计划/系统调试/TDD/绘图/画技术图/深度搜索/代码评审）——点击弹窗收集结构化参数，自动拼装含技能引用的提示词填入输入框；下拉项均支持自由输入，基础分支动态探测；可选用 haiku 一键优化提示词。
- refactor: 移除「代码索引」按钮及 acemcp 后端服务整套（含 acemcp-node npm 包与专属辅助函数下线）；「记忆」功能保留不受影响。
- feat(init): 清退 UIUX Pro Max 市场与插件（已并入 AIB 体系），初始化同步时自动卸载（卸载插件 + 移除市场 + 清插件缓存，幂等）。
- feat(market): 插件市场支持按单个市场 / 单个插件「更新」(安全) 与「硬重置」(删缓存重拉)；修复旧「重新添加」无谓卸载插件的问题。
- feat(global-rules): 启动时后台自动同步全局 AI 工具规则——从 aib 插件 `aib-base-rules/SKILL.md` 读正文（剥 frontmatter），全量覆盖写 `~/.claude/CLAUDE.md`、`~/.gemini/GEMINI.md`、`~/.codex/AGENTS.md`，并删废弃目录 `~/.claude/rules/`；同时维护 `~/.claude/.gitignore`（追加 `.git-credentials`）。
- feat(gitignore): 打开/切换项目时自动维护项目根 `.gitignore`（增量追加 12 组规则 + `git rm --cached` 移出误追踪文件，幂等）；`.lingmiao/` 仅忽略 attachments 与日志，保留 config.toml 可提交。
- fix(resume): happy 任务完成后的恢复（resume/reconnect）改为以 claude 身份续接（`claude --resume`），修复此前 `happy resume` 重开新会话、完成后回放显示不出内容的问题；happy 未发现 claude 会话时恢复按钮置灰。
- feat(config-upload): 新增配置加密上传开发者工具（cargo bin config_upload + configs/upload.sh），复用 common_config 加密逻辑（随机 IV），替代 dev-helper TS 脚本。
- feat(init): 新增 ripgrep (rg) 预装初始化步骤（包管理器优先 + 官方二进制兜底，写入用户 PATH）。
- feat(happy): 新增 happy 作为第三种 agent 类型——本地任务直跑 happy（实时终端 + web/app 可见），并提供 happy 远程会话只读面板（经 daemon HTTP）。

# Changelog

- fix(resume): happy 任务完成后的恢复（resume/reconnect）改为以 claude 身份续接（`claude --resume`），修复此前 `happy resume` 重开新会话、完成后回放显示不出内容的问题；happy 未发现 claude 会话时恢复按钮置灰。
- feat(config-upload): 新增配置加密上传开发者工具（cargo bin config_upload + configs/upload.sh），复用 common_config 加密逻辑（随机 IV），替代 dev-helper TS 脚本。
- feat(init): 新增 ripgrep (rg) 预装初始化步骤（包管理器优先 + 官方二进制兜底，写入用户 PATH）。
- feat(happy): 新增 happy 作为第三种 agent 类型——本地任务直跑 happy（实时终端 + web/app 可见），并提供 happy 远程会话只读面板（经 daemon HTTP）。

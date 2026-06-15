# Changelog

- feat(config-upload): 新增配置加密上传开发者工具（cargo bin config_upload + configs/upload.sh），复用 common_config 加密逻辑（随机 IV），替代 dev-helper TS 脚本。
- feat(init): 新增 ripgrep (rg) 预装初始化步骤（包管理器优先 + 官方二进制兜底，写入用户 PATH）。
- feat(happy): 新增 happy 作为第三种 agent 类型——本地任务直跑 happy（实时终端 + web/app 可见），并提供 happy 远程会话只读面板（经 daemon HTTP）。

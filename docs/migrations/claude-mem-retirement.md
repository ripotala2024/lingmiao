# 灵妙 App 退出本地 claude-mem Worker

日期：2026-11-20

## 面向用户

新版灵妙桌面 App 不再提供本地 claude-mem Worker 的管理入口，也不会在启动、初始化、插件更新或修复流程中安装、启动、停止、重启或检查这个旧服务。

项目记忆由 `lingmiao-marketplace` 的轻量 hooks 负责采集和召回，中央记忆服务由独立的 Octop Memory 提供。中央服务尚未配置或暂时不可用时，灵妙仍可正常打开项目、运行终端、管理任务和使用 CloudCLI。

升级 App 不会删除以下本地数据：

- `~/.claude-mem/` 下的历史数据库和索引
- 旧版本生成的会话文件
- 用户自行保存的备份

这些数据的迁移、导入或清理需要单独执行，不会由 App 升级隐式触发。

## 兼容说明

- 新 App + 旧 Marketplace：App 不会重新启动旧 Worker，Marketplace 的其他插件和普通开发流程仍可用。
- 旧 App + 新 Marketplace：旧 App 可能仍显示旧入口。升级 App 后该入口会消失，旧数据仍保留。
- 两者均升级：不再存在本机 Worker 调用链，记忆采集和检索遵循中央服务配置。
- 中央服务未配置：不会回退到 `localhost` 旧 Worker，也不会阻塞初始化。

## 实现边界

App 侧删除了记忆管理入口、iframe、Worker 状态 IPC、Rust 进程探测与启停代码、aib 更新后的自动重启，以及专用安装和修复脚本。通用 Bun 运行时安装能力继续保留，供其他开发工具使用。

`src-tauri/src/global_rules.rs` 不再为旧的 claude-mem Cursor hook 写入新的 gitignore 条目。已有项目文件不会被自动删除。

如需中央记忆的历史导入或查询入口，应在服务接口上线并完成能力检测后单独增加，不在本次清理中提供无效按钮。

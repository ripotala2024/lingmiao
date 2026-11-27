# 灵妙 APP 架构决策

本目录保存已经确认的架构决策与本仓约束。决策状态和实施状态分别记录：文档合入不代表代码已经改造或版本已经发布。

> 2026-11-27：长期演进分支新增 [ADR-0002](0002-cloudcli-first-desktop-evolution.md)，记录已确认的新目标 D01–D10（含 D07.1–D07.7、D08.1–D08.6、D09.1–D09.5、D10.1–D10.6）、D11.1–D11.2，修订 ADR-0001 中相关职责边界；其他专题待讨论，未实施。

跨仓主决策位于 [灵妙 Harness 的决策目录](https://github.com/ripotala2024/lingmiao-marketplace/tree/main/docs/decisions)；本仓记录 APP 的具体边界，避免重复维护跨仓事实。

| 编号 | 决策 | 日期 | 决策状态 | 实施状态 |
| --- | --- | --- | --- | --- |
| ADR-0001 | [灵妙 APP 薄层化与 CloudCLI 会话边界](0001-thin-client-and-cloudcli.md) | 2026-11-22 | 已接受 | 未实施 |
| ADR-0002 | [灵妙 APP 下一代架构演进](0002-cloudcli-first-desktop-evolution.md) | 2026-11-27 | D01–D10（含 D07.1–D07.7、D08.1–D08.6、D09.1–D09.5、D10.1–D10.6）、D11.1–D11.2 已确认；D11.3–D13 待讨论 | 未实施 |

2026-11-22 的历史边界澄清：APP 保留 Claude Code／Codex 宿主 CLI 的最小检测、安装、更新与验证；其余环境维护由运行中的宿主 Agent 执行 Harness Doctor。该澄清仍属于未实施的目标状态，详见 ADR-0001。

历史设计与实施记录保留在 `docs/superpowers/`。涉及被新决策局部取代的内容时，先阅读文档顶部的状态说明；不要把历史计划中的“待实现”或完成勾选当作新架构的实施状态。

# OctoDay 模块计划与说明

每个模块使用同一份 `plan.md` 维护规划和实际行为。先看状态与当前可用范围，再看后续计划。状态变更时同步本表及对应文档，规则见 [AGENTS.md](../AGENTS.md#模块文档治理)。

| 模块 | 状态 | 当前范围 | 下一步 |
| --- | --- | --- | --- |
| [迭代协作](iteration-collaboration/plan.md) | 技术验证中 | 四条链路已有隔离实验记录，正式工作台尚未接入 | 核对真实手机与双设备结果，分阶段接入并回归 |
| [OctoDay 对外 MCP 服务](workspace-mcp/plan.md) | 部分实施 | 已有只读工具、工作区接入、指引维护与使用示例 | 确认调用记录、统计和接入验证的首批范围及隐私策略 |
| [本机引擎的目录信任与第三方 MCP 管理](engine-mcp/plan.md) | 部分实施 | 已接入 Cursor、Codex、Claude Code | 逐个验证 OpenCode、GitHub Copilot、Antigravity |

## 如何定位

- 局域网内的同事通过浏览器提交需求或资料，查看「迭代协作」。
- 在其他编辑器里读取 OctoDay 保存的背景、要素和历史任务，查看「OctoDay 对外 MCP 服务」。
- 排查本机 Agent 能否在某个目录加载、调用或授权第三方服务，查看「本机引擎的目录信任与第三方 MCP 管理」。

## 文档分工

模块文档收录功能边界、当前行为、决策、待办与验收。跨模块操作仍见[运行与配置](../docs/configuration.md)、[任务与工作流](../docs/task-workflows.md)及[开发与 HTTP 接口](../docs/development.md)。实验报告可单独存放，由相应模块链接并标注验证范围。

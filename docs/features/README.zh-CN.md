中文 | [English](README.md)

# OctoDay 模块计划与说明

[架构与模块全景](../FEATURES.zh-CN.md)覆盖现有业务和基础设施。本表只列已建立专题文档的模块及治理事项。每个子目录用 `README.md` 维护规划和实际行为，标题下用 `Status: Partially implemented` 等独立行标明进度。同次更新本表及模块文档，运行 `node --test tests/feature-docs.test.ts` 核对。规则见 [AGENTS.md](../../AGENTS.md#module-documentation-governance)。

| 模块 | 状态 | 当前范围 | 下一步 |
| --- | --- | --- | --- |
| [项目知识复用与任务体验](knowledge-reuse/README.md) | Implemented | 专项已结项。任务继承与差异核对、记忆和事实确认、验收纠正、跨任务复用、维护建议及效果统计 | [保留缺口](knowledge-reuse/README.md#gaps)包括 K17 协议待决、真机与长期效果验证 |
| [项目开发过程检索与复查](project-history/README.md) | Partially implemented | 同项目任务、事件和指令只读复查，厂商正文独立授权，读取审计 | 真实引擎复盘与来源细化 |
| [迭代协作](iteration-collaboration/README.md) | Implemented | 处理进度、交付验收、任务衔接、接入指引、临时草稿、请求回查与按需加载、HTTPS 邀请、处理与来源、待办、附件留存、跨迭代协作者管理、迁移恢复、证书管理、知识范围摘要、要素回源与外部来源边界 | C2–C5 已验收，C6、C7 与保留缺口见第 23 节，真机验收见第 18 节 |
| [OctoDay 对外 MCP 服务](workspace-mcp/README.md) | Partially implemented | 只读工具、用户级与手动接入、指引维护、去重后的调用记录与统计、标识最小化、本机诊断、留存与清空；真实客户端一次性验证协议待确认 | 确认 K17 一次性验证协议与真实客户端验证，趋势图暂缓 |
| [本机引擎的目录信任与第三方 MCP 管理](engine-mcp/README.md) | Partially implemented | 已接入 Cursor、Codex、Claude Code；2026-12-30 完成三引擎核对、E02 修正、实际目录授权修复与 E03/E04 复验 | 补 CLI 环境后逐个验证 OpenCode、GitHub Copilot、Antigravity；现有三引擎补真实授权与信任样本 |
| [Agent 敏感资源访问控制](agent-resource-access/README.md) | Partially implemented | 管理配对、滑动续期与原页恢复、任务凭证与历史投影、敏感分级、子进程环境过滤、脱敏审计记录展开、强隔离标记准入与残余风险提示；2026-12-30 扩大合成回放并核对 Windows 真机 | 补齐 Cursor/Codex 真实会话、其余引擎与平台及进程隔离验证 |
| [网页登录与要素读取](web-login/README.md) | Partially implemented | Fake-IP 解析与错误提示、同源 HTTPS 登录入口与表单识别、CSRF、JSON 结果、逐轮推荐、按需分页、限定详情和快照诊断；2026-12-30 完成 W01 与 W02 合成环境基础能力（本机 Chrome/Edge、受限规则、测试登录、人工验证暂停/取消/超时、单页正文、撤销与清理） | 真实密码自动登录待隔离准入；可见验证窗口、完整 300 秒等待、Edge 单独复跑与真实站点兼容验证 |
| [执行结果与续改](execution-results/README.md) | Implemented | 重试与继续的单次附加消息、策略拦截识别、按本轮目标筛选历史、按序读取资料与权限反馈 | 持续核对引擎返回格式和误判 |
| [执行效率监测与引导](execution-efficiency/README.md) | Implemented | MVP 实际使用观察，统一从顶部处理复查提醒 | 见第 7.1 节。复核提醒时机、正常长任务误判和分引擎纠偏效果 |
| [指令与技能](instructions/README.md) | Implemented | `/` 指令、定义与快照复查、本机技能、内置预置与 MCP 使用指引 | 按使用反馈继续调整预置指令 |
| [独立 Todo 页面](todos/README.md) | Implemented | 独立 `/todos` 入口、本仓库 docs 待办清单与手工新增 JSON 文件 | 按使用反馈扩展维护能力 |

## TODO 分批优化阶段性结项

[本轮五批工作](../system-optimization/README.md#dispatch)已阶段性结项。正式全量回归保留串行，分片仅用于诊断与候选方案验证。未完成事项按原模块和通用清单的业务触发条件继续维护，K17 与真实密码自动登录的准入条件不变。

## 如何定位

跨模块偏差、演进目标与系统优化待办独立维护在[系统优化待执行清单](../system-optimization/README.md)（已从模块子目录移至 `docs/` 根下）。


- 让当前任务复查其他任务、历史审批或指令，查看「项目开发过程检索与复查」。处理某次执行的权限反馈或继续修改，查看「执行结果与续改」。

- 局域网内的同事通过浏览器提交需求或资料，查看「迭代协作」。
- 在其他编辑器里读取 OctoDay 保存的背景、要素和历史任务，查看「OctoDay 对外 MCP 服务」。
- 排查本机 Agent 能否在某个目录加载、调用或授权第三方服务，查看「本机引擎的目录信任与第三方 MCP 管理」。
- 判断自动授权能否放行敏感访问、任务能读取哪些数据，查看「Agent 敏感资源访问控制」。
- 让任务读取需要登录的网页，或排查验证码、登录失效与页面读取失败，查看「网页登录与要素读取」。
- 维护 `/` 指令、查看本机技能，或使用内置 `/is-ready` 做编辑前检查，查看「指令与技能」。

## 文档分工

模块文档收录功能边界、当前行为、决策、待办与验收。跨模块操作仍见[运行与配置](../configuration.zh-CN.md)、[任务与工作流](../task-workflows.zh-CN.md)及[开发与 HTTP 接口](../development.zh-CN.md)。实验报告可单独存放，由相应模块链接并标注验证范围。

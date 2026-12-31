中文 | [English](FEATURES.md)

# OctoDay 现有架构与模块

本文描述仓库当前怎样工作。[产品定位与演进目标](../AGENTS.md#product-positioning)决定设计取舍；[模块索引](features/README.zh-CN.md)汇总已有专题文档的状态；[系统优化清单](system-optimization/README.md)记录跨模块偏差及验收条件。这里按职责划分，不把目录、页面或规划中的插件当成独立部署单元。

## 运行架构

OctoDay 是本机项目知识库和 Agent 工作台，采用模块化单体。用户确认目标、资料和授权，执行器执行，工作台组织上下文、转交决定、保留证据和衔接后续工作。普通任务不要求配置协作、MCP 或厂商 API。

- **工作台**：[React 入口](../src/main.tsx)挂载[应用](../src/App.tsx)。[Hash 路由](../src/routes.ts)声明页面，[工作区数据](../src/useWorkspaceData.ts)管理共享快照，各视图按需加载。[请求层](../src/api.ts)访问本机服务，[任务详情](../src/run/useRun.ts)合并初始记录与 SSE 增量。
- **服务**：[Node.js 入口](../server/index.ts)装配存储、工作流和共享服务，默认监听 `127.0.0.1:4317`。[管理会话与任务身份](../server/http/access.ts)在[HTTP 分发](../server/http/api.ts)前核验；[响应和事件流](../server/http/respond.ts)负责交付。工作区 MCP 与协作者另有授权边界。
- **共享契约**：[类型](../shared/contracts.ts)、[Zod 校验](../shared/schemas.ts)和 `shared/` 内的领域规则由前后端共同使用。登录凭据、进程启动、数据库写入与授权决策由服务端控制；界面显示不构成许可。
- **持久化与恢复**：[Store](../server/storage/index.ts)通过 SQLite 保存配置、运行快照、摘要和事件；[事件块](../server/storage/event-blocks.ts)支持压缩与按序回放。[迁移](../server/storage/migrations.ts)和[备份](../server/storage/backup.ts)维护数据兼容。[本机偏好](../server/preferences.ts)与业务库分开，默认分别为 `.octoday.preferences.json` 和 `.octoday/workbench.sqlite`。

## 一次任务如何流转

1. **确认目标**：用户在[任务对话框](../src/tasks/TaskDialog.tsx)选择项目、迭代、目标、执行器或流水线。[任务准备建议](../src/tasks/task-preparation.ts)仅在本地核对配置。项目保存长期资料，迭代补充当期范围。已保存任务开始时按最新配置准备资料，保留手动提示词。指令展开不改变授权。
2. **理解过程**：[工作流](../server/run/workflow.ts)按阶段启动尝试，[上下文准备](../server/run/workflow-context.ts)与[提示组装](../server/run/prompt.ts)决定发送内容。一次提交产生一个 `Run`，重试增加尝试，补充消息形成会话回合。执行器的审批、提问和输出进入任务时间线，用户决定经工作台回传。
3. **利用结果**：[详情页](../src/run/RunView.tsx)呈现回复、工具、测试和验收；[交付规则](../shared/task-review.ts)区分执行结果和人工验收。[待处理导航](../src/tasks/AttentionNavigation.tsx)按筛选范围逐项查看，不会自动推进执行。可将适合复用的内容整理为项目记忆。执行器自报不等同于测试通过或用户确认。
4. **衔接工作**：[任务记录](../src/tasks/TaskHistory.tsx)按续改链归并，[会话分支](../server/run/conversation-branches.ts)和[分支轨迹](../server/run/task-trail.ts)组织后续上下文。续改产生关联任务。跨任务调查另走受限历史投影，不依赖分支上下文，也不继承旧审批。

## 模块边界与入口

### 项目知识与执行配置

- [项目、迭代与要素](../src/projects/ProjectsView.tsx)：登记目录、维护背景和资源、设置共享及历史权限。要素即 `Resource`；[资料选取](../shared/context.ts)和[厂商发送规则](../shared/task-context.ts)共同约束可用范围。
- [项目记忆](../src/experiences/ExperiencesView.tsx)：整理来源、复用经验并反馈，由[经验服务](../server/project-experiences.ts)维护。[使用索引](../server/experience-usage.ts)在任务保存事务中按版本记录快照里的匹配与提交情况。记忆是经整理的材料，不能替代历史取证。
- [流水线](../src/config/TemplatesView.tsx)、[提示模板](../src/preferences/PromptsView.tsx)、[指令与技能](features/instructions/README.md)：分别配置阶段、组织提示和复用指令。技能可用性还受执行器与目录范围影响。
- [引擎与 API](../src/config/EnginesView.tsx)：本机会话通过[本机传输映射](../server/executors/local/transports/index.ts)接入不同协议；任务执行器只能选择本机 Agent 引擎。[厂商模型接口](../server/executors/api/model.ts)通过[厂商传输映射](../server/executors/api/transports/index.ts)为提示词优化、经验总结和计划报告等辅助生成提供文本，不作为任务执行器；历史厂商会话记录仍可查看。[引擎目录信任与第三方 MCP](features/engine-mcp/README.md)管理执行器连接的外部服务。

### 权限、执行与复查

- [敏感资源访问](features/agent-resource-access/README.md)区分管理身份、执行尝试及外部共享，处理路径分级、审批和审计。[账户配置](../src/config/AccountsView.tsx)与[网页登录](features/web-login/README.md)负责认证，任务获取授权资料而非登录会话。静态表单与浏览器路径共用[账户绑定](../shared/web-login.ts)和[认证校验](../server/resources/web-auth.ts)。[浏览器准入](../server/resources/browser-admission.ts)只允许显式启用的合成验证，未开放真实密码自动登录。受控入口检查不等于操作系统隔离。
- [执行结果与续改](features/execution-results/README.md)处理权限反馈、结果与历史衔接。[项目历史](features/project-history/README.md)允许按项目设置检索任务、事件和指令；本机与厂商共用[读取服务](../server/project-history/service.ts)。旧项目未设置时仅摘要，新项目默认开发记录，厂商正文需另行开启。
- [执行效率监测与引导](features/execution-efficiency/README.md)的[观察器](../server/execution-efficiency/live.ts)由 Workflow 在执行期间订阅当前任务，复用[事件配对](../server/execution-efficiency/events.ts)，在内存中判断。通过工作台变化通知刷新[跨页入口](../src/run/ReviewNotice.tsx)，从[任务详情](../src/run/ExecutionObservation.tsx)沿用当前轮引导、停止及[原会话继续](features/execution-results/README.md#continue-mode-for-failed-retries)。不自动发消息、停止或调用模型。
- [月历计划](../src/plans/PlansView.tsx)基于[排期规则](../shared/plans.ts)安排工作，不自动启动执行器。任务待办和提醒依赖[任务状态](../server/run/notice-state.ts)，不代替用户决定。

### 外部协作与工作台支持

- [迭代协作](features/iteration-collaboration/README.md)：协作者在独立 HTTPS 入口提交请求和反馈，负责人处理并关联任务。外部输入须经过来源和权限检查，协作身份不能管理工作台。工作流通过[来源策略](../server/run/task-sources.ts)保留外部输入标记。[协作所有者](../server/collaboration/owner.ts)随数据目录初始化和释放，归档与删除参与存储事务。[接口](../server/collaboration/http.ts)与[提交后通知](../server/collaboration/notices.ts)分别管理注册和投递，协作启动失败时普通任务仍可运行。
- [独立 Todo 页面](features/todos/README.md)：独立 `/todos` 入口实时读取本仓库 docs 待办清单，并把手工新增保存在数据目录的独立 JSON 文件中；只新增、不写回 docs，不触发执行。
- [项目知识复用](features/knowledge-reuse/README.md)贯穿项目、任务与验收。[复用建议](../server/knowledge-suggestions.ts)在写入前核对类型、范围和修订，[维护建议](../server/knowledge-maintenance.ts)按范围聚合，[质量统计](../server/run/quality.ts)按首次执行快照和历史修订判断重复补充。
- [对外工作区 MCP](features/workspace-mcp/README.md)：后台只发现工作区，用户显式安装客户端配置，按登记目录、worktree 和共享迭代限定其他客户端能读的范围；[五个只读工具](../server/workspace/mcp.ts)不等同于任务历史接口。本机可查调用记录、使用情况和共享诊断，外部客户端一次性验证协议待确认。与执行器使用第三方 MCP 的方向相反。
- [偏好](../src/preferences/PreferencesView.tsx)、[存储管理](../src/preferences/StorageView.tsx)、[国际化](../src/i18n/index.ts)、[帮助](../src/help/HelpView.tsx)和[关于](../src/about/AboutView.tsx)支持工作台配置与使用。部署见[运行与配置](configuration.zh-CN.md)，用户流程见[任务与工作流](task-workflows.zh-CN.md)，接口见[开发说明](development.zh-CN.md)。

## 如何判定架构变化

新增一种执行协议时优先核对现有传输映射；新增一类任务资料时先明确来源、权限、交付和撤销；新增页面时说明谁持有数据、入口如何移除、旧记录如何读取。当前页面和服务仍由核心静态装配，传输适配器可复用不代表业务模块已经能独立启停。职责、依赖或入口变化时更新本文；状态、操作和验收证据写在对应模块 README，避免维护两套进度。

[本机任务的逐层读取](features/execution-results/README.md)由执行模块筛选首轮资料，HTTP 在同一阶段索引上提供可选有序视图。索引与详情复用现有授权和资料读取边界。

# OctoDay 项目指引

本文件适用于整个仓库。所有架构、目录结构、模块及功能的设计、新增、调整、移除和评审，均须同时遵从下述产品定位与演进目标。现有实现是核对依据，不是偏离目标的理由。

## 产品定位

OctoDay 是本机项目知识库和 Agent 工作台。用户登记项目目录，维护项目和迭代的背景与要素，再通过本机 Agent 或厂商 API 执行任务，回看运行记录并继续修改。

**执行器负责执行，OctoDay 负责让执行目标可确认、执行过程可理解、执行结果可利用、后续操作可衔接。**

优先整理上下文、呈现执行器返回的事实并传递用户决定。方案属于执行结果，复用原生审批、消息追加和续改，不另建执行模式或根据回复文字自动授权。

## 最高代码规范与演进目标

使用 Node.js 24+ 和 pnpm。前端是 React、TypeScript 和 Vite，使用 URL hash 路由。Node.js 服务通过 HTTP 提供页面和 API，通过 SSE 推送任务事件，默认只监听 `127.0.0.1:4317`。共用类型和 Zod 校验在 `shared/`。SQLite 数据默认保存在仓库的 `.octoday/`，本机偏好默认保存在 `.octoday.preferences.json`。

在保证产品行为、用户授权、数据安全与兼容的前提下，以模块独立性、可扩展性和核心框架稳定为最高代码设计准则。适用于新增功能、修复、重构和评审。沿用 React、Vite、Node.js、SQLite、HTTP 和 SSE 模块化单体，逐步支持可信模块独立注册和启停。

1. **独立性**。先界定模块职责、数据所有者、公开契约、入口和退出条件。业务规则、状态、界面、迁移与测试归属明确。依赖指向公开能力，避免反向引用、循环依赖、跨模块私有表写入和前端引用服务端实现类型。停用模块不得使历史任务、关联内容或其他模块失效。
2. **扩展性**。新增同类能力优先复用有类型的适配器、注册表、界面扩展位置及服务接口。用第二个业务接入检验设计，避免在路由、Store、Workflow、全局状态中反复添加厂商或模块特判。缺少扩展点时先提取最小通用接口，记录仍需改动核心的原因。禁止为假设需求引入空框架。
3. **插件化目标**。模块声明唯一 ID、版本、依赖、所需能力和资源归属。注册可撤销，初始化和释放可重复，失败隔离。核心统一控制权限、凭据、任务执行和事务。默认停用保留数据，删除另行授权。第三方代码未经隔离不得作为可信模块运行。
4. **一致性与恢复**。关键约束同步校验并同事务提交，通知在提交后发送。异步消费者需考虑重放、幂等、失序和补偿。定义目录切换、归档、删除、备份还原、版本升级、离线与重启行为。限制按需查询、分页、并发及订阅开销。
5. **持续验收**。设计前核对[架构与模块现状](docs/FEATURES.md)、[模块索引](docs/features/README.md)与[系统优化待执行清单](docs/system-optimization/README.md)。说明服务的用户场景、改善或保护的产品环节、职责归属、依赖方向、核心改动面及兼容和退出方案。若与定位、授权或演进目标冲突，先调整设计，无法消解时说明取舍并请求确认。
6. **交付复核**。对照上述四个产品环节和演进目标核验受影响流程，给出代码或测试证据，区分符合、偏差和未验证。架构、目录职责或模块边界变化时同步更新 `docs/FEATURES.md`；业务偏差归对应模块，跨模块耦合在系统优化清单记录原因、影响、下一步和验收条件。已验证项移出清单，部分完成项只保留剩余工作。不得借此扩大任务范围或违反只读要求。

## 开发与验证

- **保护现有服务和数据**。在不影响现有服务和数据的前提下，Agent 可自行新建、重启、停止和清理自己创建的 OctoDay 服务。使用独立的空闲端口、数据目录和偏好文件，避免与现有实例共用数据库或覆盖配置。
- 验证结束后，按启动记录清理自己创建的临时进程和临时文件。若端口被占用，另选端口。未经用户明确授权，不得停止、重启或清理用户、其他任务创建的服务或归属不明的实例。
- 使用 `pnpm build` 检查类型和构建。可用 `node --test` 执行所改模块的纯逻辑测试，例如 `tests/run-summary.test.ts`、`tests/run-text.test.ts` 和 `tests/plan-summary.test.ts`。
- `pnpm test` 和 `pnpm test:browser` 都包含通过 [测试辅助函数](tests/support.ts) 启动临时 OctoDay 服务的集成测试。满足上述隔离条件时，Agent 可自行运行这两类测试并清理测试实例。全量浏览器正式验收继续使用串行 `pnpm test:browser` / `pnpm test:browser:serial`；两片并行当前未通过稳定性验收，`pnpm test:browser:parallel` 必须显式传入 `--baseline "<green serial runDir>"` 才进行正式等价校验，`pnpm test:browser:parallel:diagnostic` 仅用于诊断（不宣称等价）；详见 [T01 正式验收](verification/t01/formal-acceptance.md)。失败用例可单独对应用例文件复跑。
- **测试通知隔离**：经 `tests/support.ts` 启动的临时服务默认使用 `OCTODAY_TEST_NOTIFICATIONS=silent`，不发送前台弹出、系统通知或超时补发，保留任务通知数据、SSE、铃铛与协作待处理刷新。通知专项测试须为本次临时实例显式选择 `record`（写入 `OCTODAY_TEST_NOTIFICATIONS_LOG` 模拟桌面投递）或 `real`（标题与正文带 `[OctoDay TEST]`，仅用于人工真机验证）。不得根据端口或目录名称猜测测试环境，不得为普通测试写用户偏好、修改全局环境或触发真实系统通知。`OCTODAY_DISABLE_COLLAB_NOTICES=1` 继续只跳过协作桌面提醒；独立验证脚本启动服务时同样遵守该约定。

## 样式分层与复用

- 样式按「Token → 基础元素 → 共享组件/结构 → 功能自定义 → 工具类」组织：`src/styles/tokens.css` 定义颜色、间距、字号、控件尺寸和阴影；`base.css` 只放全局元素默认样式；`layout.css` 维护按钮、表单、面板、列表、状态等通用组件；`views.css`、`run.css`、`plans.css`、`help.css` 等只保留页面或功能特有布局。
- 新样式优先复用已有 token 和共享组件类（`.button`、`.panel`、`.field`、`.chip`、`.action-row`、`.list-row`、`.quiet-actions` 等），单职责原子类放在 `utilities.css`，使用 `.u-` 前缀。不要把同一组样式复制到多个页面；跨页面重复的行为提炼为共享类或在基础层维护。
- 功能自定义样式使用模块前缀或单类选择器，避免直接覆盖全局元素和层层提高 specificity。只有确实需要局部优先级的覆盖才写成更高特异性的组合选择器，优先通过调整基础层或共享类解决。
- 样式改动后运行 `pnpm build`，涉及交互、布局或视觉状态的修改同时运行对应的 `tests/browser/` 测试并检查桌面与窄屏布局。

## 界面布局稳定性

动态元素显示、更新或消失时，尽量保持周围内容和操作控件的位置稳定。优先在原位置更新状态，必要时预留空间。检查桌面和窄屏下加载、成功、失败及清空状态，避免内容抖动。

## 界面国际化

- 新增或修改界面文案时使用 `src/i18n/index.ts` 的 `tr('tasks.create')`。Key 按业务模块和用途命名，使用稳定的英文 camelCase。禁止用中文原文、翻译结果、序号或用户输入作 Key。同义通用操作复用 `common`，不同语境分别命名。仅修改措辞时保留 Key。
- `src/i18n/zh-CN/` 是回退语言和类型基准，默认跟随浏览器语言偏好顺序，手动选择优先。各语言帮助须逐节同步完整内容，保留步骤、示例、表格和限制条件。`src/i18n/en/` 按模块同步维护。完整句子使用具名 `{{name}}` 插值，确保两种语言变量一致。按钮、空状态、错误、提示、无障碍名称和帮助均须覆盖。日期、数量和时长按语言格式化。
- 在渲染时读取翻译。服务端优先使用 `HttpError.coded`，动态值通过 `params` 传递。共享枚举、接口错误码通过前端映射显示，保留用户输入、历史输出、执行提示词、持久化值和 API 协议原值。禁止把翻译结果作为业务判断条件或插入 HTML。
- 新语言在 `shared/preferences.ts` 的 `languageOptions` 注册语言标识、原生名称和区域格式，按 `src/i18n/<语言标识>/` 放置模块、`index.ts` 和 `HelpContent.tsx`。在 `src/i18n/index.ts` 注册词表，在 `src/help/HelpView.tsx` 注册帮助加载器。语言选项和服务端校验从同一清单派生。
- 运行 `pnpm build` 和 `node --test tests/i18n.test.ts tests/browser/language.spec.ts`，核对中英文切换、刷新、窄屏布局和用户内容保留。

## 按功能定位代码

| 功能 | 首先查看 |
| --- | --- |
| 页面入口和请求 | [App.tsx](src/App.tsx) 管理工作台布局和页面加载，[routes.ts](src/routes.ts) 定义 Hash 路由，[useWorkspaceData.ts](src/useWorkspaceData.ts) 管理全局数据，[api.ts](src/api.ts) 封装前端请求。[server/http/api.ts](server/http/api.ts) 负责路由，[server/http/respond.ts](server/http/respond.ts) 提供 HTTP 与 SSE。[contracts.ts](shared/contracts.ts) 和 [schemas.ts](shared/schemas.ts) 定义数据契约和入参约束。 |
| 项目、迭代和要素 | [ProjectsView.tsx](src/projects/ProjectsView.tsx) 负责界面，[storage/index.ts](server/storage/index.ts) 负责持久化、迁移和生命周期，[context.ts](shared/context.ts) 定义资料选取规则。 |
| 创建和执行任务 | [TaskDialog.tsx](src/tasks/TaskDialog.tsx) 收集目标和执行设置，[run/workflow.ts](server/run/workflow.ts) 编排阶段、审批、提问与重试，[run/prompt.ts](server/run/prompt.ts) 组装提示词。 |
| Agent、API 和凭据 | [executors/local/connections.ts](server/executors/local/connections.ts) 检查本机引擎，[executors/local/session.ts](server/executors/local/session.ts) 编排本机会话，[executors/local/transports/](server/executors/local/transports/) 区分 ACP 与 Codex App Server，[executors/api/session.ts](server/executors/api/session.ts) 处理厂商 API 执行，[executors/api/transports/](server/executors/api/transports/) 区分厂商线协议，[resources/index.ts](server/resources/index.ts) 处理要素读取和账户鉴权。 |
| 任务详情、续改和记录 | [RunView.tsx](src/run/RunView.tsx) 组织详情，[useRun.ts](src/run/useRun.ts) 合并初始快照与 SSE 更新，[run/conversation-branches.ts](server/run/conversation-branches.ts) 组织会话与分支，[TaskHistory.tsx](src/tasks/TaskHistory.tsx) 展示按会话归并的任务记录。 |
| 跨 GUI 共享 | [WorkspaceSharing.tsx](src/projects/WorkspaceSharing.tsx) 负责设置，[workspace/sharing.ts](server/workspace/sharing.ts) 解析目录和迭代，[workspace/mcp.ts](server/workspace/mcp.ts) 注册工具，[workspace/tasks.ts](server/workspace/tasks.ts) 限定任务读取范围，[workspace/mcp-setup.ts](server/workspace/mcp-setup.ts) 合并客户端配置。 |
| 月历计划 | [PlansView.tsx](src/plans/PlansView.tsx) 管理页面与操作，[plans.ts](shared/plans.ts) 定义日期和状态规则，[plan-calendar.ts](src/plans/plan-calendar.ts) 负责排版和日期移动。 |
| 共用组件和偏好 | [components/](src/components/) 存放通用界面组件，[rich-text/](src/rich-text/) 存放富文本渲染和编辑组件，[preferences/](src/preferences/) 存放偏好页面和主题逻辑。 |
| 样式与帮助 | [styles.css](src/styles.css) 汇总全局样式，各模块复用 `src/styles/` 的设计变量和组件样式。功能说明见 [HelpView.tsx](src/help/HelpView.tsx)，部署说明见[运行与配置](docs/configuration.md)，接口概览见[开发与 HTTP 接口](docs/development.md)。 |

## 关键业务规则

- 项目保存长期背景和通用要素，迭代补充当期范围。界面的「要素」对应代码中的 `Resource` 和 `resources`。每个项目最多一个激活迭代，没有激活迭代时新建的迭代自动激活。归档保留历史，恢复迭代后可按需激活。归档项目仍可通过已有 MCP 连接读取资料和历史，新建任务需要先恢复项目。
- 一个 `Run` 是一次任务提交，由一个或多个阶段组成。同阶段重试会增加尝试记录，同一 Agent 会话也可以追加多轮消息。续改产生关联的 `Run`，任务历史按续改链归并。计划项独立管理排期，不触发 Agent 执行。
- 已保存待开始的任务有初次保存的上下文，开始时使用最新项目、迭代和要素配置，并保留手动保存的提示词。厂商 API 的资料发送范围由 [task-context.ts](shared/task-context.ts) 和服务端执行逻辑共同落实。修改字段时一起核对请求校验、存储兼容和 UI。
- MCP 按登记目录或其 Git worktree 解析工作区。工作区可跟随激活迭代、指定迭代或仅共享项目资料。查询任务时再匹配项目、工作区及共享迭代。自动接入当前覆盖 Cursor 和 Claude Code，Codex 通过手动配置接入。

## 模块文档治理

- **一模块一份文档**。规划新增模块或调整模块功能时，先查阅[模块索引](docs/features/README.md)，在实施前创建或更新 `docs/features/<英文短横线模块名>/README.md`。同一模块后续迭代沿用原文件。模块待办、待定决策和验收项归入该文件，不在模块目录外另建平行计划或全局 TODO 清单。跨模块改动在各自文档说明影响并相互链接。
- **实施前写成详细计划书**。明确状态、目标与非目标、角色与入口、典型场景、操作流程、默认值、状态转换、异常与恢复、数据与权限边界、关联模块、兼容与迁移、阶段范围和可核验的验收条件。区分已确认决定、建议和待讨论事项。已有模块先说明当前能力与限制，再列拟改内容。
- **实施中按实际进度更新**。使用「规划中、技术验证中、实施中、部分实施、已实施、已停用」等明确状态。模块新增、改名、状态或范围变化时同步索引。分批交付分别写清可用、待实施、暂缓和待验证项，记录验证依据及未覆盖范围。原型、模拟测试和隔离实验不能单独作为正式功能已交付的依据。
- **实施后原地转为说明文档**。功能新增、修改、移除或回退时，在同次改动中更新对应模块的 `README.md` 与索引。按实际行为写明入口、前置条件、操作步骤、结果、默认值、限制、故障处理和验证方式。将已完成待办融入功能说明，删除过期方案和重复清单，保留仍有效的设计理由、实现与测试链接。全部交付后继续保留原文件，停用时注明影响与替代路径。
- **交付核对**。对照当前代码、测试和界面检查状态与描述，检查索引、相对链接和迁移后的引用。模块文档与应用内中英文帮助、运行配置和接口文档分别维护，涉及功能变更时同时遵守下方帮助同步要求。

## 功能更新必须同步帮助文档

每次新增、修改或移除功能，都必须在同一次改动中同步更新应用内「帮助」。入口和目录见 [HelpView.tsx](src/help/HelpView.tsx)，各语言正文见 [简体中文](src/i18n/zh-CN/HelpContent.tsx) 和 [English](src/i18n/en/HelpContent.tsx)。更新相关章节，确保入口名称、操作步骤、默认行为和适用条件与实际功能一致。功能和帮助文档都更新后，才算完成本次功能改动。

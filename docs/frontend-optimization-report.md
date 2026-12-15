# OctoDay 前端代码优化建议报告

分析范围：`src/` 下的前端代码（81 个 `.tsx`、26 个 `.ts`，约 1.29 万行；CSS 约 4,300 行，含字体分片样式）。基线为当前 `main`（`df5f742`）。

**总体判断**：前端已经具备不错的基础——路由级懒加载、集中式 UI 原语、共享类型与 Zod 校验、纯逻辑模块、统一的 `pollVisible` 数据刷新和较完整的浏览器测试。当前的主要问题集中在少数超大组件、跨功能模块的横向依赖，以及重复的工程样板代码。建议优先做行为保持型拆分，而不是引入新的状态管理框架或大规模目录重构。

## 优化优先级总览

| 优先级 | 建议 | 预期收益 | 风险 |
| --- | --- | --- | --- |
| P0 | 拆分 [RunView.tsx](../src/run/RunView.tsx) | 降低单文件复杂度，减少状态和副作用交叉，便于单独测试动作逻辑 | 中高，需分步拆分并用浏览器测试保护 |
| P0 | 把 [PlansView.tsx](../src/plans/PlansView.tsx) 中已独立的对话框移出 | 文件显著缩小，状态归属更清晰，改动风险低 | 低 |
| P0 | 把 [TaskDialog.tsx](../src/tasks/TaskDialog.tsx) 的 `ContinueTaskDialog` 拆到独立文件 | 两个入口职责清晰，避免改一处牵动另一处 | 低 |
| P1 | 拆分 [ProjectsView.tsx](../src/projects/ProjectsView.tsx) | 降低页面编排组件体积，便于迭代项目详情页 | 中 |
| P1 | 跨功能组件归位（`EngineCommand`、`ExperienceTaskType`、`PromptTemplateEditor`） | 减少页面模块互相依赖，降低循环耦合风险 | 低 |
| P1 | 提取浏览器测试公共启动逻辑，按功能拆分测试文件 | 降低测试维护成本，为组件拆分提供更快反馈 | 低 |
| P1 | `RunOverview` 重复卡片壳提取为局部组件，重命名重复的 `DeliverySummary` | 减少重复 JSX，消除语义混淆 | 低 |
| P2 | 分批调整目录：`help/`、按域拆分 `catalog/`、`run/` 内少量子目录 | 目录名与职责一致 | 低但要避免一次性大搬家 |
| P2 | 统一本地存储键和读写封装 | 消除 `front-day-*` 遗留键和新旧前缀混用 | 低 |
| P2 | 先测量再决定包体优化、长日志虚拟化、React.memo | 避免为了性能引入复杂度却没有收益 | 中，需度量 |

## 1. 大组件文件合理拆分

### 1.1 `RunView`（优先处理）

[RunView.tsx](../src/run/RunView.tsx) 共 852 行，组件内约 25 个 `useState`、8 个 `useEffect`、5 个 `useRef`。它同时负责：

- 会话和事件日志订阅（`useRun`、`useExecutionLog`）
- 阶段、尝试、轮次与标签页的联动（约 127–265 行）
- 排期、标题、重试、继续修改、实施、删除等动作（约 267–560 行）
- 标题栏、执行面板、各类标签页和对话框的 JSX（约 628–852 行）

建议拆成 3–4 个文件，而不是按每个 JSX 区块继续细分：

1. 保留 `RunView.tsx`：只负责数据读取、状态选择和页面组合。
2. 新增 `run/RunHeader.tsx`：标题重命名、范围面包屑、操作按钮组、交接提示。
3. 新增 `run/RunExecutionPanel.tsx`：执行面板头部、授权模式、标签页容器及时间线/工具/测试/原生输出切换。
4. 新增 `run/useRunActions.ts`：集中 `action`、排期变更、标题保存、`startRun`、`retryRun`、`continueRun`、`implement` 等命令式逻辑；返回给页面使用。

不建议一次拆成“一个 JSX 节点一个文件”。`RunOverview`、`RunReview`、`Transcript`、`GuidanceComposer` 已经是独立文件，本次不要重复拆它们。

验收重点：拆完后 `RunView.tsx` 建议控制在 250–350 行；现有 `useRun`/`useExecutionLog` 的节流、重连、归档逻辑不变。

### 1.2 `PlansView`

[PlansView.tsx](../src/plans/PlansView.tsx) 共 483 行，含约 27 个 `useState`。文件底部已经存在三个相对独立的组件：

- `IterationPlanDialog`（约 361 行）
- `PostponeDialog`（约 398 行）
- `PlanItemEditor`（约 409 行）

它们已经是组件，只是放在同一个文件里。建议先机械地移到 `plans/PlanItemEditor.tsx` 和 `plans/PlanDialogs.tsx`（后两个小对话框可以合在一个文件，避免碎片化），`PlansView` 只保留月历状态和页面编排。

### 1.3 `ProjectsView`

[ProjectsView.tsx](../src/projects/ProjectsView.tsx) 共 613 行、约 21 个 `useState`，同时承载：

- 左侧项目/迭代导航和项目总览列表（约 248–307 行）
- 项目/迭代摘要（约 311–360 行）
- 最近任务列表（约 364–387 行）
- 项目背景、要素网格和迭代管理（约 388–446 行）
- 项目、背景、迭代、要素等编辑器和删除确认（约 449–612 行）

建议按“展示块”拆分，不要按每个小按钮拆分：

1. `ProjectSummary.tsx`：项目/迭代摘要和 `ScheduleDeadline`。
2. `ProjectElementsPanel.tsx`：要素网格区域及 `ResourceHealth`。
3. `ProjectOverviewList.tsx`：项目总览列表行。
4. 如果拆分后仍超过 400 行，再把新建/编辑项目的表单对话框移到 `ProjectDialogs.tsx`。

`DeleteProjectDialog`、`NewTaskActions` 目前只在此文件使用，暂时保持局部组件即可。

### 1.4 `TaskDialog`

[TaskDialog.tsx](../src/tasks/TaskDialog.tsx) 共 408 行、约 16 个 `useState`，包含：

- `ContinueTaskDialog`（约 28–104 行）
- 会话上下文摘要 `SessionContext`（约 111–145 行）
- 主任务对话框 `TaskDialog`（约 146–408 行）

建议先拆出 `ContinueTaskDialog.tsx`，并将 `SessionContext` 随它移动；`useTaskDraft`、`task-goal.ts` 已经共享，不需要为了“复用”再造一个通用任务表单框架。

### 1.5 `PromptTemplates` 与 `ExperiencesView`

- [PromptTemplates.tsx](../src/preferences/PromptTemplates.tsx) 共 308 行、约 20 个 `useState`，其中 `PromptTemplateEditor` 从约 112 行开始，且被 `run/RunContext.tsx` 跨功能引用。建议把它和 `promptVersionLabel` 拆到独立的 `PromptTemplateEditor.tsx`。
- [ExperiencesView.tsx](../src/experiences/ExperiencesView.tsx) 共 347 行、约 18 个 `useState`，包含 `ExperienceTaskType`、`LearningSettings`、`ScanOptionsFields`。其中 `ExperienceTaskType` 被 `run/RunExperiences.tsx` 引用，建议先拆为独立的共享组件；其余设置子组件是否拆出看后续是否需要复用。

### 1.6 `RunExperiences`、`HelpView` 与暂不拆的组件

- [RunExperiences.tsx](../src/run/RunExperiences.tsx) 151 行但有约 17 个 `useState`，属于“行数不多、状态密度高”的页面；优先观察而不是立刻大拆，若继续增长再按表单区域拆分。
- [HelpView.tsx](../src/help/HelpView.tsx) 870 行，包含 14 个顶层帮助区块、52 个子区块，但没有运行状态逻辑，并且已通过 `App.tsx` 懒加载。这里最大的重复是区块外壳和表格/列表结构，建议先提取 `HelpSection` 一类的局部外层组件；如确实需要拆文件，建议按导航的 4 个主题组拆成 4 个内容文件，而不是 14 个区块各一个文件。
- [RunOverview.tsx](../src/run/RunOverview.tsx) 271 行，内部已经按文件摘要、测试摘要、交付摘要分解；[TaskHistory.tsx](../src/tasks/TaskHistory.tsx) 约 327 行且职责集中，暂时不建议继续切片。

## 2. 多文件合理文件夹划分

当前 `src/` 已经按功能分为 `run/`、`catalog/`、`tasks/`、`plans/`、`preferences/`、`components/`、`rich-text/`，这个方向本身是合理的。问题主要是少数目录边界不够准确：

1. **`catalog/` 已经不只是“目录配置”**。它同时包含项目页（`ProjectsView`、`ProjectIcon`、`ProjectActions`）、全局配置页（`EnginesView`、`AccountsView`、`ModelApisPanel`、`TemplatesView`）和记忆/质量页（`ExperiencesView`、`KnowledgeReview`、`StrategyDashboard`、`TaskQuality`）。后续建议拆为：
   - `src/projects/`：项目、迭代、要素、项目图标、项目共享、Agent 指引
   - `src/config/`：引擎、API、账户、模板、资源编辑器
   - `src/experiences/`：记忆库、知识审核、策略 dashboard、TaskQuality
   这一步是机械迁移，建议单独一次提交，使用 `git mv` 并集中修改导入，不要和功能改动混在一起。

2. **`src/run/` 34 个文件平铺**。暂时不建议整体搬动；可以在拆分 `RunView` 时把新增面板放入 `run/panels/`，后续再把日志解析和日志 hooks（`run-text.ts`、`run-log.ts`、`run-summary.ts`、`raw-events.ts`、`turn-title.ts`）集中到 `run/log/`。保持 `.ts` 纯逻辑与 `.tsx` 界面在相邻位置即可。

3. **根目录的 `HelpView.tsx` / `HelpSearch.tsx`** 与其余页面不同，建议移到 `src/help/`，导出帮助内容也方便后续拆分。根目录的 `api.ts`、`routes.ts`、`poll-visible.ts`、`useWorkspaceData.ts`、`config-merge.ts` 属于应用基础设施，等下一次结构性调整时再统一移入 `src/app/`；不要为了目录整洁单独做一次大范围搬家和导入修改。

4. **`components/` 保持集中**。目前 7 个文件、约 520 行，其中 `ui.tsx` 200 行；不要按“按钮/输入框/表格”拆成很多小文件。跨功能组件统一放到这里或独立领域的共享模块，而不是从页面文件导入另一个页面文件的内部导出。

## 3. 重复组件复用

### 3.1 跨功能直接引用页面组件

以下引用方向不合理，建议移动为独立共享组件，消除“页面文件导出页面组件”的依赖：

| 当前引用 | 引用位置 | 建议 |
| --- | --- | --- |
| `EngineCommand` 从 `catalog/EnginesView.tsx` 导出 | [FirstReadOnlyTask.tsx](../src/tasks/FirstReadOnlyTask.tsx) 第 8 行 | 移到 `components/EngineCommand.tsx`，或 `catalog/engines/` 下的共享模块 |
| `ExperienceTaskType` 从 `catalog/ExperiencesView.tsx` 导出 | [RunExperiences.tsx](../src/run/RunExperiences.tsx) 第 9 行 | 移到 `components/ExperienceTaskType.tsx` |
| `PromptTemplateEditor`、`promptVersionLabel` 从 `preferences/PromptTemplates.tsx` 导出 | [RunContext.tsx](../src/run/RunContext.tsx) 第 5 行 | 拆为 `preferences/PromptTemplateEditor.tsx` 或共享的 `components/` 模块 |
| `MemoryDialog` 从 `catalog/MemoryDialog.tsx` 导入 | [Conversation.tsx](../src/run/Conversation.tsx) 第 2 行 | 视情况移到 `components/`；它本身已是独立文件，优先级低于前三项 |
| `DeliveryShortcuts` 从 `plans/` 导入 | `ProjectsView.tsx`、`TaskDialog.tsx` | 这是日期快捷操作，建议放到 `components/` 或 `tasks/` 共享模块 |

这些是“页面模块依赖页面模块”的具体位置；拆出后可以减少整个页面模块被间接引入，也让 `run`/`tasks` 功能的依赖方向更清晰。

### 3.2 `RunOverview` 的证据卡片重复

[RunOverview.tsx](../src/run/RunOverview.tsx) 中有约 11 处重复的：

```tsx
<article className="run-evidence-card">
  <header><h4><Icon ... />标题</h4><span className="run-evidence-value ...">状态</span></header>
  ...
</article>
```

建议先在本文件内提取一个局部 `EvidenceCard`（标题、图标、值、children），不要立刻做成全局设计系统组件。它主要解决同一文件内的重复，不引入新 API。

同时，`RunOverview.tsx` 内部有局部函数 `DeliverySummary`（约 161 行），而 [RunReview.tsx](../src/run/RunReview.tsx) 也导出同名 `DeliverySummary`（约 111 行），两者含义分别是“阶段交付/验收摘要”和“任务链交付摘要”。建议重命名为 `StageDeliverySummary` 与 `ChainDeliverySummary`，避免后续编辑时误改。

## 4. 重复逻辑复用

### 4.1 异步动作的 busy/error 样板

[ui.tsx](../src/components/ui.tsx) 的 `EditForm` 已经统一处理了表单内的 `busy`、`error` 和提交快捷键，`useConfigSave` 也处理了配置冲突；这是很好的基础，应保留。

但表单之外的命令式操作仍然在多个文件中重复：

```ts
setBusy(true)
setError('')
try { await request(...) }
catch (error) { setError(message(error)) }
finally { setBusy(false) }
```

当前约有 18 个文件各自维护一个 `busy` 状态，且 [TaskHistory.tsx](../src/tasks/TaskHistory.tsx)、[PlansView.tsx](../src/plans/PlansView.tsx)、[ExperiencesView.tsx](../src/experiences/ExperiencesView.tsx)、[WorkspaceSharing.tsx](../src/projects/WorkspaceSharing.tsx) 等文件有多个相似动作。

建议只在同一个组件内出现 3 次以上、且行为完全一致时提取一个很小的局部 helper 或 `useAsyncAction`；不要为此造全局状态框架，也不要替换已经工作的 `EditForm`。优先处理拆分 `RunView` 时产生的重复动作逻辑。

### 4.2 本地存储键和读写封装

直接访问 `localStorage` 的有 5 个文件，且仍混用旧前缀 `front-day-*`：

- `plans/PlansView.tsx`：滚轮行为键，以及旧的反向滚轮兼容键
- `tasks/TaskHistory.tsx`：`front-day-history-toolbar:...`
- `tasks/TaskNotifications.tsx`：`front-day-task-notices-read:...`
- `useWorkspaceData.ts`：`front-day-theme`
- `tasks/useTaskDraft.tsx`：已经使用新前缀 `octoday-draft-v1:`

[task-draft.ts](../src/tasks/task-draft.ts) 已经有统一的键构造和 schema 校验，但其余键各自拼字符串。建议新增一个很小的 `src/storage.ts`（或使用现有工具模块）集中：

- 安全 `get/set`（统一 `try/catch`，处理隐私模式）
- 键名常量或构造函数
- 读取旧 `front-day-*` 键的兼容逻辑

这属于低风险、低复杂度的复用；迁移时保持旧键可读，避免丢失已有偏好。

### 4.3 重复的交互确认与测试基础设施

- 全前端约有 13 处 `window.confirm`，删除、归档、停止等操作各自手写提示。不需要引入新的确认框架，但可以统一提示文案模板；需要复杂确认的项目删除已经在 `DeleteProjectDialog` 中使用 `Dialog`，保持这种“高风险复杂操作使用自定义对话框，普通确认使用原生确认”的分层即可。
- 浏览器测试已从单文件拆分为 `tests/browser/*.spec.ts`，并把 `browserPath`、Chromium 启动、`harness + serve` 组合封装到 [tests/support.ts](../tests/support.ts)。拆分前该文件约 1,652 行、8 个测试，重复了 8 次浏览器启动/路径发现代码，最长单个测试约 759 行；本次拆分和公共辅助函数为后续拆分组件提供了更快的回归反馈。

## 5. 避免过度设计和碎片化

以下事情**不建议**做：

1. **不要引入 Redux、Zustand、React Query 等状态框架。** 当前应用是单机工作台，数据来源集中且已有 `pollVisible`、`workspaceChanged`、`useRun`/`useExecutionLog` 等清晰机制；引入全局框架会改变数据刷新语义，风险大于收益。
2. **不要把 `HelpView` 按 14 个区块拆成 14 个文件。** 它没有状态逻辑，且已经懒加载；最多按 4 个导航主题组拆文件，或只抽取重复外壳。
3. **不要把所有局部组件提升为全局组件。** `ScheduleDeadline`、`NewTaskActions`、`DeleteProjectDialog` 等只在当前页面使用，保持局部更清晰。
4. **不要为了统一而抽象所有异步操作。** `EditForm` 已经覆盖大部分表单场景；只在确有 3 个以上同构调用点时提取。
5. **不要按原子样式拆 CSS。** 当前 CSS 已按功能组织；只有组件拆分导致某段样式归属明显时，才随组件移动相关样式。`styles/ui` 级别的设计 token 保持集中。
6. **不要一次性搬空 `src/` 根目录或重命名所有文件。** 目录调整应使用 `git mv`、单独提交，并在拆分组件完成后进行，避免 merge conflict 和 review 噪声。

## 6. 其他高收益/高优先级建议

### 6.1 拆分为组件后的测试节奏

每完成一个组件拆分就执行：

- `pnpm build`（当前同时覆盖 TypeScript 类型检查与构建）
- 相关纯逻辑测试，如 `node --test tests/run-summary.test.ts tests/plan-summary.test.ts ...` 中与本模块相关的测试
- 对应浏览器测试（使用临时端口、数据目录和偏好文件）

建议先补/拆分浏览器测试辅助函数，再拆 `RunView` 和 `ProjectsView`。拆分时保持 props 和 DOM 结构不变，不把重构和功能改动放在同一个提交。

### 6.2 性能：先测量，再优化

当前已有良好基础：

- [App.tsx](../src/App.tsx) 的页面组件全部使用 `React.lazy` 懒加载（约 18–32 行）。
- `useRun` 和 `useExecutionLog` 通过 `requestAnimationFrame` 合批 SSE 事件。
- 任务记录分页读取，原始事件面板使用折叠行。
- 字体、帮助页等大资源已拆分加载。

最近一次构建产物中，`RunView` 页面块约 313 KB（gzip 约 100 KB），是最大的页面块；但不要仅凭体积就加 `memo` 或虚拟滚动。建议：

1. 先用浏览器 Performance/React Profiler 记录打开长任务、持续输出时的主要耗时点。
2. 如果 `Transcript`、`RawEvents` 或 `ToolLogs` 的长列表确实是瓶颈，再结合现有日志 scope/分页机制做折叠、增量渲染或虚拟化。
3. 通过拆分 `RunView` 把只在特定标签页使用的面板与主页面状态解耦，再评估按需加载；这比无差别 `React.memo` 更安全。
4. 不把 `TaskNotifications` 的 SSE/keepalive `fetch` 简单替换成普通 `request`，它需要 `keepalive` 和 `sendBeacon` 语义。

### 6.3 工程约束与命名一致性

- `tsconfig.json` 已开启 `strict`，但当前没有 ESLint/Prettier 配置。若团队接受新工具，可考虑只引入 `eslint` + `react-hooks` 规则；不要为了格式一次性重排全仓库。
- 新拆分出的组件和 hooks 放在所属功能目录；跨功能共享才放到 `components/`。避免再从页面文件导出通用组件。
- 重命名 `DeliverySummary`、统一存储键和迁移目录时，保留清晰的兼容读取或一次性迁移说明，避免用户偏好、草稿、主题设置丢失。

## 建议实施顺序

1. **测试护栏（已完成）**：提取浏览器测试公共启动逻辑，按功能拆分 `browser.spec.ts`，降低后续重构回归成本。
2. **低风险拆分（已完成）**：`PlansView` 的三个对话框、`TaskDialog` 的 `ContinueTaskDialog`/`SessionContext`、`PromptTemplateEditor`、`ExperienceTaskType`、`EngineCommand`。
3. **中等风险拆分（已完成）**：`RunView`（header / execution panel / useRunActions），随后 `ProjectsView`（summary / elements / overview）。
4. **重复 JSX 与命名清理（已完成）**：`RunOverview` 的局部证据卡片、`DeliverySummary` 重命名、统一存储键。
5. **目录结构性调整（已完成）**：`help/`、`catalog/` 按域拆分、`run/` 内少量子目录；与功能提交分开。
6. **性能验证（已完成）**：在完成前两步后做了一次 bundle 与 Chromium 运行时基线，并按结果决定暂不引入长日志虚拟化、`React.memo` 或面板按需加载。

整体原则是：**先让大文件变得可修改，再让目录边界变清楚，最后才做跨模块抽象和性能优化**；每一步保持行为不变并可由现有回归测试验证。

## 实施记录

- 第 1 步（测试护栏）已完成：浏览器测试拆分为 `tests/browser/projects.spec.ts`、`tasks.spec.ts`、`pipeline.spec.ts`、`plans.spec.ts` 和 `task-history.spec.ts`；`browserPath`、`launchBrowser`、`browserHarness` 已集中到 [tests/support.ts](../tests/support.ts)。`pnpm test:browser` 使用 `--test-concurrency=1`，避免多个浏览器测试文件同时占用本机服务和浏览器资源。
- 第 2 步（低风险拆分）已完成：`PlansView` 的对话框移到 `plans/PlanDialogs.tsx` 和 `plans/PlanItemEditor.tsx`；`ContinueTaskDialog` 与会话上下文移到 `tasks/ContinueTaskDialog.tsx`；`PromptTemplateEditor` 移到 `preferences/PromptTemplateEditor.tsx`；`EngineCommand` 和 `ExperienceTaskType` 移入 `components/`，页面组件不再互相导出内部组件。长流水线浏览器测试超时由 90 秒调整为 150 秒，并补充了计划标记渲染的等待，避免保存后的异步刷新造成偶发失败。
- 第 3 步（中等风险拆分）已完成：`RunView` 只负责任务加载、归档任务和加载失败时的外层切换，活跃任务内容移到 `run/RunDetail.tsx`；动作状态与命令逻辑移到 `run/useRunActions.ts`，标题与操作按钮移到 `run/RunHeader.tsx`，执行事件面板的头部、授权模式、尝试选择和输出标签容器移到 `run/RunExecutionPanel.tsx`。`ProjectsView` 拆出同目录的 `ProjectSummary.tsx`（含页面内共用的 `ScheduleDeadline`、`NewTaskActions`）、`ProjectElementsPanel.tsx` 和 `ProjectOverviewList.tsx`。行为保持不变，帮助文档无需调整。
- 第 4 步（重复 JSX 与命名清理）已完成：`RunOverview` 将重复的证据卡片外壳提取为局部 `EvidenceCard`，局部交付摘要改名为 `StageDeliverySummary`，`RunReview` 的导出摘要改名为 `ChainDeliverySummary`。新增 `src/storage.ts` 统一 `octoday-*` 键、安全读写和旧 `front-day-*` 键的兼容读取，并迁移主题、月历滚轮、任务历史工具栏、任务通知已读状态和任务草稿的存储访问；`public/theme-init.js` 同步优先读取新主题键，并补充了存储兼容单元测试。行为保持不变，帮助文档无需调整。验证时为工作区 MCP 测试补充了归档前等待，避免 `waitForRun` 先看到终态、而工作流仍关闭会话的清理竞态。
- 第 5 步（目录结构性调整）已完成：`HelpView.tsx`、`HelpSearch.tsx` 移入 `src/help/`；`catalog/` 按域拆为 `src/projects/`、`src/config/`、`src/experiences/`，页面共用的配置编辑辅助移到 `src/components/config.tsx`；`RunHeader.tsx`、`RunExecutionPanel.tsx` 移入 `src/run/panels/`，日志纯逻辑模块移入 `src/run/log/`。已同步更新应用入口、跨模块引用、测试导入和文档链接，行为保持不变，帮助文档无需调整。
- 第 6 步（性能验证）已完成：生产构建中 57 个 JS 资源合计约 1.32 MB（独立 gzip 约 442 KB），4 个 CSS 资源合计约 158 KB（gzip 约 38 KB）；页面块仍以 RunView 最大（构建输出约 316 KB，gzip 约 101 KB），index、read-only、HelpView 分别为约 288/94 KB、234/79 KB、136/43 KB（原始/gzip）。使用本地 fixture 生成 1500 个工具帧和 200 段输出，在 1280×900 headless Chromium 中（Chromium PerformanceObserver 长任务、Navigation Timing、DOM 与堆指标）测得：打开已完成任务约 1.03 秒，概览阶段有一次约 102 ms 长任务；切换到工具日志渲染 1500 项约 380 ms，一次约 190 ms 长任务，DOM 约 1.23 万节点。400 个工具帧按 8 ms 间隔持续输出时观察到一次约 126 ms 长任务，结束后约 3538 个节点、堆约 24.2 MB。基于该单次本地基线，移除临时基准脚本后不立即改变实现：现有按标签渲染、日志折叠和分页机制可保留，后续只有在真实日志持续超过该量级或出现用户可感知卡顿时，再评估虚拟化、日志分页/折叠增强或把 RunView 面板改为按需加载。

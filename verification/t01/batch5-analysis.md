# 第五批（S02 / S03 / S10）前置只读分析

> 本文保留当时的验证依据。当前结论见[最终验收](formal-acceptance.md)与[分批结项记录](../../docs/system-optimization/README.md#dispatch)，历史派工和临时建议已不再执行。

- 时间：2026-12-30 20:05（本地时间）；只读核对当前工作区，不修改实现文件。
- 依据：`docs/system-optimization/README.md`（批次表、第 5 批执行卡、S02/S03/S10）、`docs/features/README.md`、`docs/features/knowledge-reuse/README.md`、`docs/features/iteration-collaboration/README.md`、`docs/features/execution-results/README.md`、`docs/FEATURES.md`、`src/App.tsx`、`src/routes.ts`、`src/tasks/TaskActionSlot.tsx`、`src/experiences/*`、`src/help/HelpView.tsx`、`src/i18n/*`、相关浏览器测试。
- 说明：本分析只判断“是否有真实业务触发”和最小范围；不是实施计划书，也不表示已获准新建模块或框架。

## 0. 结论先行

1. **当前工作区没有直接触发 S02、S03、S10 架构改造的新增业务需求。** 经验库专项（K00–K24）已结项，`#/experiences` 页面、来源回查、国际化与帮助均已可用；任务操作位目前只有一个真实动作（协作来源回查），没有第二个动作、排序、权限或异常隔离的业务诉求。
2. **S02、S03 应继续保留 TODO，不新增空框架。** 仅为了“类型化注册”或“可撤销注册”改造 `App.tsx`/`routes.ts`/`TaskActionSlot.tsx` 没有用户可见收益，且会扩大核心文件改动面与回归范围，与“没有明确业务收益的架构改造继续保留 TODO”直接冲突。
3. **S10 不能关闭**：协作模块已验证接口命名空间注册/释放、生命周期、停用恢复、事务与任务联动，但尚无第二个业务模块、独立页面注册或任务操作位注册证据。建议维持 TODO，仅汇总现有协作证据；不建议为验证而新增正式“只读 Git 状态模块”。
4. 若主 Agent 后续确认了真实业务改动（例如经验库页面有新增功能、或出现第二个真实任务动作/模块），可按第 5 节的分工执行；共享文件 `src/App.tsx` 必须单点合并，不能由 S02 与 S03 并行修改。

## 1. 当前静态装配事实（2026-12-30 20:05 工作区）

### 1.1 路由与导航（`src/routes.ts`、`src/App.tsx`）

- `src/routes.ts:6-22`：`pages` 为静态对象，14 个页面（projects、runs、experiences、plans、settings、templates、commands、accounts、prompts、preferences、storage、collaboration、help、about），每项 `label` 为 `tr(...)` getter、`icon` 为 Lucide 组件；`Page = keyof typeof pages`。无页面 ID、模块归属、版本、启用状态、权限或懒加载声明。
- `src/routes.ts:28-75`：`readRoute(hash)` 解析 `#/<page>/<id>/...` 与查询参数。未知页面在 `:49` 回退 `projects`；`id` 仅在 projects/runs/templates/experiences 接受；经验库查询参数 `status`、`item` 在 `:71-73` 解析，`status` 仅接受 `pending|active|dismissed|disabled`。
- `src/routes.ts:82-85`：`pageHash(page, id, iterationId)` 生成 hash；另有 `resourceHash`（`:77`）、`collaborationHash`（`:87`）、`taskHistoryHash`（`:91`）、`attentionHash`（`:96`）。
- `src/App.tsx:31-48`：15 个页面/对话框通过 `React.lazy` 静态声明并按 `route.page` 条件渲染；懒加载已有，但不是由注册表派生。`ExperiencesView` 在 `:43`，`HelpView` 在 `:44`。
- `src/App.tsx:49-55`：`workspacePages = ['projects','runs','plans','experiences']`、`supportPages = ['help','about']`、`catalogFreePages = new Set(['help','about'])`、`navigationGroups`（执行配置 5 页、系统设置 3 页）全部为静态列表。
- `src/App.tsx:183-190` 面包屑、`:192-209` `navLink`（含 experiences 的待审核徽标 `:197-198`）、`:245-249` 页面级错误提示、`:243` 偏好类页面的 `preferences-main` 容器类、`:253` `PageBoundary key={route.page} label={pages[route.page].label}`、`:254-292` 页面 switch，均为按页面名硬编码。
- `src/App.tsx:109-112` `useCollaborationPending`、`useTaskAttention`、`usesCatalog` 同样按页面名/全局状态装配。

### 1.2 权限、错误边界与样式

- 权限：`src/main.tsx` 先渲染 `ManagementAccess`（`src/ManagementAccess.tsx`），本机管理会话通过后才挂载 `App`；`server/index.ts` 在 HTTP 分发前统一经 `LocalAccess` 校验。**没有页面级权限模型**，也没有模块启停标志；经验库 API（`server/http/api.ts:575-625`）同属管理会话下的 `/api/experiences*`。协作协作者端是独立 HTTPS 入口，不进入 `App`。
- 错误边界：`src/components/PageBoundary.tsx` 包裹单个页面，捕获渲染异常并显示重载提示；`App.tsx:253` 以 `route.page` 为 key。页面内数据错误使用 `ErrorLine`（`App.tsx:245-249`、`ExperiencesView.tsx:132,155` 等）。**没有模块级错误边界**；`TaskActionSlot` 内部也没有。
- 窄屏与布局：`src/styles/layout.css:309` `.action-row` 为 `display:flex; flex-wrap:wrap; gap`；`src/styles/responsive.css:73,121` 调整 `.run-heading` 换行与边距。`tests/browser/navigation.spec.ts` 覆盖工作区分组折叠、390px 导航当前项可见与高度；`tests/browser/experiences*.spec.ts` 覆盖经验页交互；`tests/browser/collaboration.spec.ts` 覆盖 360/390px 协作页与请求面板。未见 `TaskActionSlot` 单独的多动作/窄屏专项测试。

### 1.3 任务操作位（`src/tasks/TaskActionSlot.tsx` 及调用方）

- `src/tasks/TaskActionSlot.tsx:1-11`：仅有 `TaskActionProps = { id; project; iteration }`、`TaskAction = { key; component }`、`TaskActions` context（默认空数组）与 `TaskActionSlot` 遍历渲染。**没有注册/注销 API、排序字段、权限谓词、动作外壳、错误边界或空状态**。
- 唯一 Provider：`src/App.tsx:30` `const taskActions = [{key:'collaboration.source',component:TaskSource}]`；`src/App.tsx:268-274` 用 `TaskActions.Provider` 包裹 `RunView`。整个数组是模块级常量。
- 唯一消费者：`src/run/panels/RunHeader.tsx:53-54`。仅在 `run.iteration && !iterationArchived && !projectArchived` 时渲染 `TaskActionSlot`，这是目前唯一的“可见性过滤”。
- 唯一动作：`src/collaboration/TaskSource.tsx:8-23`。`pollVisible` 每 30 秒 GET `/collaboration/source?taskId=`（`:10-17`），失败静默 `setSource(null)` 并返回 `null`，不展示错误、不抛给页面；成功渲染链接按钮，文案为 `collaboration.sourceRequest`/`verifyNow` + 阶段标签（`:19-21`）。服务端路由在 `server/collaboration/http.ts:49`，读取 `owner.source(taskId)`（`server/collaboration/owner.ts:231-234`）。
- 现有浏览器覆盖：`tests/browser/collaboration.spec.ts:635,638` 与 `collaboration-knowledge.spec.ts:88` 验证 API 返回来源；`tests/browser/tasks.spec.ts:249` 验证 `任务操作` 组内内置按钮（继续/重试等），未覆盖多扩展动作共存、权限过滤、动作异常或槽位窄屏。

## 2. S02 经验库页面与导航

### 2.1 当前能力与真实需求

- 页面已存在并可用：`src/experiences/ExperiencesView.tsx`，路由 `#/experiences[/:projectId]?status=&item=`（`routes.ts:71-73`、`App.tsx:265`），懒加载已接入（`App.tsx:43`），双语文案在 `src/i18n/{zh-CN,en}/experiences.ts` 与 `common`/`labels`，帮助在 `src/i18n/{zh-CN,en}/HelpContent.tsx` 的 `help-experience` 章节（约 900 行）与 `src/help/HelpView.tsx:37` topic 列表，均有 `tests/i18n.test.ts`、`tests/browser/language.spec.ts` 守卫。
- 旧地址：`#/experiences` 与 `#/experiences/:projectId?status=&item=` 自“手动记录与管理项目记忆”（提交 `07b15af`）以来未改路径/参数；现有入口由 `src/experiences/MemoryReceipt.tsx:8`、`src/experiences/KnowledgeMaintenance.tsx:111`、`src/run/RunReview.tsx:229`、`src/run/RunExperiences.tsx:18`、`src/projects/ProjectsView.tsx:320` 生成。没有发现退役路径或需要重定向的别名；未知页面统一回退 `#/projects`（`routes.ts:49`）。
- 权限：本机管理会话在 `ManagementAccess`/`LocalAccess` 统一拦截，经验页无独立权限分级；没有“按模块关闭/恢复页面”的现有用户功能。“停用恢复”目前只存在于经验条目 `status=disabled`（页面内筛选），不是模块停用。
- 业务待办：`docs/features/knowledge-reuse/README.md` 已结项；保留缺口是 K10/K17、真机、容量与效果归因，没有“新增/迁移经验库页面”需求。

**判断：无触发。** 仅把经验库从静态页面改为“类型化注册”不会带来用户可见变化，反而需要改动核心路由/导航/帮助装载与错误处理。保持 `#/experiences` 现行为即可。

### 2.2 若出现真实业务改动时的最小范围

仅当经验库页面本身有实际功能变更（新增页面/子页、导航入口变化、模块启停需求）时才做，且只抽取被本次改动实际使用的部分：

1. 新增最小页面描述（ID、标题 key、图标、懒加载组件、路由参数解析、导航分组、是否依赖 catalog、页面级错误插槽）；先只迁入 `experiences`，其余页保留在 `pages` 静态映射中，不做全量重写。
2. 保持旧地址完全兼容：`#/experiences`、`#/experiences/:projectId?status=&item=` 不变；禁用/移除模块时 `readRoute` 对未知入口继续回退 `#/projects`，并在 UI 显示可达提示。
3. 帮助与 i18n：`HelpView` 的 topic 列表与 `HelpContent` 章节保持现有 key/结构，若新增入口按 `src/i18n/<lang>/` 模块与 `tests/i18n.test.ts` 双语键一致性同步。
4. 权限：沿用 `ManagementAccess` 管理会话与页面内服务端校验，不新造按页权限框架；若未来有模块启停，只在注册项声明启用状态，数据与历史条目保留。

### 2.3 可验证的验收与回退

- 验收场景：`tests/browser/experiences.spec.ts`、`experiences-view.spec.ts`、`knowledge-maintenance-fifth.spec.ts`、`knowledge-reuse-flow.spec.ts`、`knowledge-reuse-wrapup.spec.ts`；`navigation.spec.ts`（导航分组、390px 当前项）；`language.spec.ts`（中英切换）；`node --test tests/i18n.test.ts tests/feature-docs.test.ts`；深链接 `?status=pending&item=` 定位、未知路由回退、刷新保持。
- 回退：保留原 `App.tsx` 条件渲染分支和 `pages` 映射（切换开关或直接回退本次提交），不改数据与 API，经验条目与来源回查仍可用。

## 3. S03 任务操作位

### 3.1 现状与缺口

- 已接入动作只有 `collaboration.source`（来源回查），来源：`App.tsx:30` + `TaskSource.tsx`；回查结果来自 `/collaboration/source?taskId=`，只读并复用协作权限/来源关联；`RunHeader.tsx:54` 在项目/迭代归档时隐藏整个槽位。
- 现有实现不满足 S03 描述的全部通用要求：无撤销注册、无排序规则、无每动作权限过滤/`allowed` 回调、无独立错误隔离（若动作组件渲染抛错会落到 `PageBoundary`，整页变成重载提示）、无多动作共存的样式/窄屏测试；项目、迭代页面目前由 `ProjectsView.tsx:217-294` 以 props（`taskActions`、`collaborationStatus`、`collaborationAction`）直接拼装，待办为独立 `/todos` 页面（`src/todos-page/main.tsx`，不进入 SPA 导航，`docs/features/todos/README.md`），都不存在插槽。
- 业务现状：没有第二个任务动作或项目/迭代/待办扩展动作的真实需求；仅有一个来源回查动作，排序与权限过滤没有可区分的用例；`TaskSource` 的失败静默返回空是当前产品行为，不需要额外框架才能工作。

**判断：无触发，继续保留 TODO。** 为扩展性而提前建立完整动作注册/排序/插槽体系属于空框架；待出现第二个真实动作时再做最小抽取。

### 3.2 若出现第二个真实动作时的最小范围

- 在 `TaskActionSlot.tsx` 增加可选的注册结构（由模块条目声明 `key`、`order`、可选 `allowed` 谓词、组件）；`TaskActions` 仍可由 `App` 组合，但支持运行时注册/注销（含清理与重复 key 处理）时先在测试验证；`TaskActionSlot` 外层增加局部错误边界，单个动作失败不影响其它按钮；保留 `RunHeader` 现有归档过滤作为默认规则。
- 仅迁移真实需要的动作；项目/迭代/待办插槽只在对应模块出现真实动作时添加，当前不建。样式复用 `.action-row`，补 390px 窄屏与长标签测试。

### 3.3 验收与回退

- 验收：`tests/browser/collaboration.spec.ts`（来源按钮）、新增动作排序/权限/抛错隔离/窄屏用例、`tests/browser/tasks.spec.ts` 现有任务操作组回归、`pnpm build`。回退：删除新增注册项并恢复 `TaskActionSlot` 直接遍历原数组，仍保留协作来源回查。

## 4. S10 接入验证

### 4.1 已有协作证据（可汇总，不重复实施）

- 接口命名空间与释放：`server/collaboration/http.ts` 注册/重复检测/释放后重注册，`server/index.ts:123,296-300,339,392` 挂载与释放；证据 `tests/collaboration-http.test.ts`、`tests/collaboration-notices.test.ts`。
- 生命周期、停用与恢复：`server/collaboration/owner.ts` 单实例/安全工厂/启停/dispose；`verification/collaboration/lifecycle.test.ts`、`lifecycle-consistency.test.ts`、`capacity-recovery.test.ts`、`tests/collaboration-lifecycle.test.ts`、`tests/collaboration-list.test.ts`；第四批 4B 已验证启用/停用/再启用/切库/降级，停用保留历史，重复启停无残留。
- 任务联动与来源：C2/C3（归档/删除事务约束、任务来源策略、续改继承）见 `verification/collaboration/lifecycle-consistency.test.ts`、`provenance-policy.test.ts`、`tests/task-sources.test.ts`；网页端协作流程见 `tests/browser/collaboration.spec.ts`、`collaboration-knowledge.spec.ts`。
- 仍缺 S10 要求的“新增页面、接口、数据和任务订阅无需修改核心”的第二个只读接入证据。协作本身仍在核心静态装配（`App.tsx:40,268`、`routes.ts:18`、`TaskActionSlot` 静态 provider），不能据此宣称模块插件化完成。

### 4.2 是否值得验证第二种只读接入（如只读 Git 状态模块）

- **不建议现在新增正式模块。** 当前产品文档/模块索引没有“只读 Git 状态页面/接口”的业务条目；仅作为验证夹具建页面、导航、接口和任务动作属于无业务收益的架构改造，违反“无业务触发则保留、不新增空框架”。且一次性验证仍需先改动 `App.tsx`/`routes.ts`/`TaskActionSlot.tsx` 等核心文件，若没有稳定注册契约，改动会反过来固化仓促接口。
- 若未来出现真实只读接入需求（如项目/任务页需要展示本机 Git 只读状态），再按最小范围接入：仅实现只读查询（分支、工作树 dirty/untracked，不执行写操作、不返回凭据/用户路径细节），独立模块目录与测试，页面通过类型化注册懒加载，接口使用已有命名空间/管理会话校验，任务动作仅使用已稳定的 TaskActionSlot；回退时删除模块入口即可，历史数据/任务不受影响。风险：`simple-git`/系统 `git` 可用性、路径权限、仓库嵌套、远程凭据泄漏面、Windows 路径/编码与跨目录隔离，均需真实需求驱动时单独验收。
- 现有协作证据可作为 S10 的“事务与任务联动”部分保留，移动端/真机缺口按协作文档登记，不重复扩展。

## 5. 第五批 Subagent 分工建议（仅在真实业务触发后）

**默认建议：不启动实现 Agent。** 只由主 Agent 在文档中记录“第五批核对无业务触发，S02/S03/S10 保留 TODO，协作证据归位”，并继续完成 T01 验收。若主 Agent 发现/指定了真实业务触发，再按以下分工并行：

| 角色 | 建议范围与文件所有权 | 共享文件/冲突 | 验收命令/证据 |
| --- | --- | --- | --- |
| S02-A：经验库页面与导航 | 仅经验库相关路由/页面注册最小改动；`src/experiences/*`、`src/help/HelpView.tsx`、`src/i18n/{zh-CN,en}/{experiences,help}.ts`、对应 HelpContent 节、`docs/features/knowledge-reuse/README.md`、新增/修改浏览器/逻辑测试 | `src/routes.ts`、`src/App.tsx` 由主 Agent 单点整合；若 S03 同时存在，`App.tsx` 必须顺序合并 | `pnpm build`；`node --test tests/i18n.test.ts tests/feature-docs.test.ts tests/public-contracts.test.ts`；`node --test tests/browser/experiences.spec.ts tests/browser/experiences-view.spec.ts tests/browser/navigation.spec.ts tests/browser/language.spec.ts`（或按需由主 Agent 排他调度） |
| S03-B：任务操作位 | `src/tasks/TaskActionSlot.tsx`、`src/run/panels/RunHeader.tsx`、`src/collaboration/TaskSource.tsx`、`src/styles/{layout,responsive,run}.css`（仅必要）、协作/任务浏览器测试 | `src/App.tsx`（provider 与动作表）与 S02 冲突，需主 Agent 合并；`src/styles/*` 与 S02 样式若都改需串行 | `node --test tests/browser/collaboration.spec.ts tests/browser/collaboration-knowledge.spec.ts tests/browser/tasks.spec.ts`；390px 与中英切换截图/断言；`pnpm build` |
| S10-C：接入与证据 | 只读汇总现有协作证据；如获准做只读夹具，仅新增 `verification/` 或 `tests/` 下的隔离夹具，不改生产模块/核心；更新 `docs/features/iteration-collaboration/README.md` 与系统清单 S10 证据 | 不触碰 `src/App.tsx`、`routes.ts`；文档合并由主 Agent 统一 | 现有协作逻辑/浏览器证据复跑或引用；`node --test tests/feature-docs.test.ts` |
| 独立验收 D | 只读复核核心文件改动面、旧地址/权限/停用恢复、双语、窄屏、模块独立性；写验收记录 | 不修改实现文件 | 核对 diff 与测试记录，抽查 `git diff --check` 及模块文档链接 |

统一要求：不新增空框架；每个模块同次更新一份 README、索引、必要的中英文帮助与测试；共享文件由主 Agent 合并，禁止多人同时改 `src/App.tsx`/`src/routes.ts`；验证用独立临时目录/端口/偏好，结束清理临时资源；不提交不推送。

## 6. 建议的下一步

1. 先完成 T01 的阻断项修复与全量交替对照（另见 `review-batch4-followup.md`），未通过前不启动任何第五批代码改动。
2. 在 T01 通过的同一交付中，把本文件结论写入 `docs/system-optimization/README.md` 第 5 批记录：无真实业务触发，S02/S03/S10 保持 TODO，仅保留协作既有证据；除非出现具体业务需求，不再细分派工。
3. 若主 Agent 认定存在未记录的真实业务需求，先按执行卡补“业务场景、负责文件、核心改动理由、回退方案”，再按第 5 节分工。

# 系统优化待执行清单

[项目知识复用与任务体验](../features/knowledge-reuse/README.md)专项已结项。同范围独立任务复用、异范围隔离和停用后历史回看已有回归覆盖。[非阻断缺口](../features/knowledge-reuse/README.md#gaps)由所属模块跟进。下列跨模块架构工作继续按原条目维护。

状态：部分实施

[模块索引](../features/README.md) · [最高代码规范](../../AGENTS.md)

持续推进，按触及模块分批实施。**已确认推进原则（2026-12-25）**：模块化解耦与插件化装配不单独排期，随涉及业务任务顺带执行；C1 公开契约抽取已完成，C2–C7 仅作为对应通用项在协作模块中的验收条件，不单列为平行任务。由开发者在设计和交付时核对，不要求单次清空。每项按其验收条件补测试、验证回退后删除，未完成的拆分保留。具体业务计划仍归各模块。清空后保留本文件与治理规则。

<a id="dispatch"></a>

## Agent 分批执行入口

本轮按独立可验收的业务结果分批。下表是派工顺序，复选框仍由原模块维护。编号用于检索与交接，不依赖行号。首次盘点使用 [Todo 页扫描器](../../server/todos/docs.ts)，文档共 51 项，其中 20 项已有完成记录、31 项未完成，当前手工待办为 0。后续数量以重新扫描结果为准。

| 批次 | 可直接发给 Agent 的任务 | 依赖与交付 |
| --- | --- | --- |
| 1 · 核对访问边界 | A 执行[敏感访问 A01–A05](../features/agent-resource-access/README.md)，E 执行[引擎 E01–E02](../features/engine-mcp/README.md)的只读核对，W 执行[网页 W01](../features/web-login/README.md)的模拟验证。S09 随 A、W 核对。 | 三路可并行。A 与 E 先共用一次版本盘点，同一客户端分时使用。交付支持范围、未验证组合、可复现用例和第 2 批准入结论。 |
| 2 · 交付可用能力 | E 按引擎逐个完成 E01–E04，W 按组合执行 W02 与 S09 认证复用。 | 两路独立准入，缺一条路径的环境不阻塞另一条。各自先完成一条可回退的路径。共享配置、路由、词表和依赖锁由主 Agent 合并。 |
| 3 · 保持协作任务可追踪 | 3A 处理 S05、S06 的项目生命周期与 C2。3B 处理 S07 与 C3。3C 处理 S04、S06 的服务及通知与 C4，再核对 S01 与 C5。 | 在对应协作、项目或任务维护发生时执行。3A、3B 可并行编写测试，变更共享 Store、Workflow 时串行合并。3C 在事务和来源约束稳定后接入。无需等待第 2 批所有真机环境齐备。 |
| 4 · 协作同步与恢复 | 4A 在列表或重连维护中执行 S08 与 C6。4B 在容量或恢复演练中执行 C7，回验 S01、S05、S10 的协作部分。 | 可先采集原实现基线。4A 接入前核对 3C，4B 以 3A–3C 和 4A 的合并版本为准。 |
| 5 · 按业务触发的接入验证 | 在经验库页面或任务操作位有实际改动时执行 S02、S03，沿用 S01、S04、S08，并汇总 S10 的验证证据。 | 先经验库，再复用第 3、4 批协作证据，最后按需用只读 Git 状态验证第二种接入。无业务触发则保留，不安排独立框架开发。 |
| 条件队列 | [工作区 M01–M02](../features/workspace-mcp/README.md)等待 K17 决策，M03 等待实际排障需求。S11 等待可信内置试点完成且确有独立分发需求。 | 不占当前批次，不推定已获授权。S11 首次只交付兼容、信任、隔离、迁移及回退可行性结论。 |

### 第 3–5 批执行卡

每张卡只改本次业务触及的部分。通用项与 C2–C7 共用一份证据，协作场景通过只关闭相应的协作条件。其余调用方尚未迁移时，通用项仅缩小剩余范围。

| 卡 | 操作顺序与职责 | 必须保留的证据与退出方式 |
| --- | --- | --- |
| 3A · 归档与恢复 | 对照 [Store](../../server/storage/index.ts) 与 [协作存储](../../server/collaboration/storage.ts)列出现有归档、删除、恢复调用。先补回滚用例，再让业务所有者通过最小同步接口参与同一事务。涉及历史查询时复用已有历史权限投影。 | 对照项目和迭代、成功与中途失败。失败不留下孤立关联，回滚不发通知，旧库可读。保留原调用路径直到一致性验证通过。测试入口为 migration-backup、review-consistency、project-history-storage。 |
| 3B · 转任务与续改 | 从 [任务来源](../../server/collaboration/provenance.ts)、[任务关联](../../server/collaboration/task-links.ts)和 [Workflow](../../server/run/workflow.ts)核对草稿、附件、分支与续改。先用普通任务作对照，再用第二种来源夹具验证外部输入标记继承。 | 外部正文不能改变授权，附件与来源按身份裁剪，同名资料不覆盖。失败退回原转换入口。运行 provenance-images、progress 与协作知识浏览器用例。 |
| 3C · 服务与通知 | 从 [服务入口](../../server/index.ts)、[HTTP 分发](../../server/http/api.ts)及[协作服务](../../server/collaboration/service.ts)抽取本次所需的注册和释放。先固定路由鉴权，再处理提交后投递、重复消费与失败补偿，最后演练切库与失败释放。 | 重复注册可检测，回滚零通知，成功只处理一次。重复启停不增加监听或订阅，启动失败时普通任务仍可用。验证 execution-efficiency-events、execution-efficiency-live 和协作 production 用例。 |
| 4A · 列表与定向刷新 | 先记录不同协作者、列表长度和重连下的查询次数、返回字节与事件数。按实际瓶颈处理分页、身份过滤、稳定顺序和订阅释放，先验证两名协作者互不可见。 | 重连后无缺页、重复或越权。保留旧查询作结果对照。运行协作逻辑与浏览器用例，复测待处理数量和工作区切换。 |
| 4B · 停用与恢复 | 同一数据集对照启用、停用、再启用。记录样本规模、请求延迟、内存、订阅数、历史记录及普通独立任务能否继续。 | 停用后入口退出、历史保留，重新启用关联恢复。记录可重复的资源增长或失败，不因单次耗时波动重构。使用 k12-integration 与协作全组测试。真机缺口归[协作第 18 节](../features/iteration-collaboration/README.md)。 |
| 5 · 页面与操作位 | 先核对 [App](../../src/App.tsx)、[路由](../../src/routes.ts)及 [TaskActionSlot](../../src/tasks/TaskActionSlot.tsx) 的静态装配。用经验库核对旧地址、懒加载、权限和停用，再按真实需求迁移项目、迭代与待办入口。 | 记录新增第二个接入时修改的核心文件及原因。验证插槽排序、权限、异常隔离、双语、窄屏和恢复。原入口可切回。未验证第二个接入不能宣称插件化完成。 |

### 不计入复选框的跟进项

- 第 1 批 E 有真实会话样本时，一并核对[历史检索](../features/project-history/README.md)的来源标识、[续改](../features/execution-results/README.md)的返回格式和[执行观察](../features/execution-efficiency/README.md)的长任务误判。仅将可复现问题交还所属模块。指令、技能与 Todo 页面沿用使用反馈触发。知识复用专项保持结项，引用既有[非阻断缺口](../features/knowledge-reuse/README.md#gaps)。
- [英文 README](../../README.md) 与[中文 README](../../README.zh-CN.md)各有三条相同主题的注释。由文档 Agent 按触发条件合并处理，同一事项只做一次。首个 GitHub Release 已发布时核对版本徽章，具备脱敏演示素材时录制 15–20 秒的登记项目、只读任务、续改与回看流程，贡献指南或社区入口可用后补链接。两种语言同步核对路径和展示，不因注释主动发布版本、创建社区或上传素材。

### 可复制的派工提示词

> 你负责 OctoDay 当前指定的一张执行卡。阅读 AGENTS.md、docs/FEATURES.md、docs/features/README.md、docs/system-optimization/README.md 与对应模块说明。先报告编号、前置证据、负责文件及共享改动。核对已有实现，只处理卡内剩余事项。先用现有测试或隔离样本复现，完成允许的最小改动，验证正常、失败、取消或回滚路径。缺少平台或决策时保留未知，继续不依赖它的部分。禁止修改用户服务、配置或真实凭据。业务变化同步模块文档、索引、中英文帮助与必要接口文档。交付编号、变更文件、可复跑命令和结果、未覆盖范围、回退方式及下一张卡是否可开工。不得自行领取下一批、扩大权限或重开已结项专项。

主 Agent 首次可直接派发「第 1 批 A」「第 1 批 E」「第 1 批 W」。每位执行者只写本人模块和专属测试，跨模块文件由主 Agent 顺序整合。使用独立临时目录、偏好文件和端口，按启动记录清理。对每张卡先跑定向测试。第 3–4 批可用 `node --test verification/collaboration/*.test.ts tests/browser/collaboration.spec.ts tests/browser/collaboration-knowledge.spec.ts` 做联合回归。

每批合并后由主 Agent 统一运行 `node --test tests/feature-docs.test.ts tests/todos.test.ts tests/public-contracts.test.ts` 和 `git diff --check`。代码变更运行 `pnpm build`，样式变更增加 `pnpm style:check`，交互变更覆盖对应浏览器用例、双语与 390px。涉及存储、鉴权或执行核心时补全量回归。模块文档保留实际结果与剩余范围，系统清单移除已验证事项。未满足验收条件不勾选。停在本批交付点，由主 Agent 按表判断后续是否具备条件。

## 代码基线与取舍

当前为[模块化单体](../FEATURES.md)。保持现有运行栈，先支持仓库内可信模块，按需评估重启加载的本机包。第三方插件需隔离进程、前端及 RPC 权限。暂不引入微服务、微前端、热卸载或每模块单独数据库。

## 2026-12-24 定位与演进偏差复核

依据[产品定位](../../AGENTS.md#产品定位)和[演进目标](../../AGENTS.md#最高代码规范与演进目标)，核对当前工作树、直接导入、关键调用路径及定向测试。本节记录判断依据，整改仍归下方原有验收项和对应模块。目录相互引用不直接等于运行时循环，未验证也不等于功能失败。

### 产品行为

- **目标可确认：抽查符合。** [上下文准备](../../server/run/workflow-context.ts)区分预览与提交，[任务质量测试](../../tests/task-quality.test.ts)覆盖事实冲突不自动采纳、推荐不扩大资料许可。用户仍需确认目标和授权；此次未逐个验证真实执行器最终接收的提示。
- **过程可理解：部分偏差。** [时间线](../../src/run/Transcript.tsx)显示审批和历史访问决策，但[历史投影](../../server/project-history/projections.ts)只标识错误是否存在。受限资料还可能导致整项正文降级。排障时能确认失败，却未必能定位原因。具体改进和混合资料验收归[项目历史](../features/project-history/README.md#验证与剩余范围)，不靠开放原始命令解决。
- **结果可利用：已知边界（已确认不做协议增强）。** [交付判断](../../shared/task-review.ts)与[人工验收测试](../../tests/task-review.test.ts)有独立依据；厂商复查工具仅在下一轮提交一页结果，跨页取证存在上下文断点。已确认不为此修改厂商工具上下文协议，继续保留不缓存正文与撤权不重发约束；跨页对比由用户在任务中按需补充目标与出处，不把单页工具成功算作多任务复盘成功。
- **操作可衔接：抽查符合。** [工作流](../../server/run/workflow.ts)将回复方案记录和审批处理分开，[实施校验](../../server/run/proposal.ts)另查来源、模式和写权限。[续改测试](../../tests/continuations.test.ts)覆盖衔接规则。分支轨迹有意限定同目录、同迭代和非归档祖先；跨范围查询使用历史投影，这一差异本身不是偏差。

### 结构与优先顺序

1. **已收窄公开契约（C1，已完成并验证）。** 2026-12-25 将协作传输 DTO（`CollaborationStatusData`、`CollaborationPendingList`、`CollaborationStorageUsageData`、`PreparedReviewPlan` 及视图子类型）抽取到 [shared/collaboration.ts](../../shared/collaboration.ts)，服务端 `owner.status`/`pending`/`storage` 与 `review` 显式引用同一共享类型。前端原 5 处 `import type` 已全部改引 `shared/`，`src/` 对 `server/` 的模块引用降为 **0** 并由 [tests/public-contracts.test.ts](../../tests/public-contracts.test.ts) 守卫；类型检查构建、历史与协作定向测试通过。
2. **再隔离任务与存储联动（核心稳定，C2–C4）。** [Workflow](../../server/run/workflow.ts)引入协作来源复核，[协作审阅](../../server/collaboration/review.ts)又调用任务规划与提示准备；[Store](../../server/storage/index.ts)反向引入运行层学习、通知和交付逻辑，[备份](../../server/storage/backup.ts)直接依赖协作完整性校验。原因是保存、关联与恢复必须一致。优先提取同步校验与事务内写入接口，通知提交后再发。验收失败回滚、历史回读、目录切换和无协作任务独立运行。
3. **以真实业务验证可撤销装配（扩展性与插件化，C5–C7）。** [传输映射](../../server/executors/api/transports/index.ts)和[任务操作位](../../src/tasks/TaskActionSlot.tsx)可复用，但 [App](../../src/App.tsx)、[路由](../../src/routes.ts)、[服务入口](../../server/index.ts)及 [HTTP 分发](../../server/http/api.ts)仍静态绑定业务。懒加载不是可卸载。按下方试点验证第二个模块接入、失败隔离、重复启停和历史保留，未经验证不宣称支持插件。

### 证据与未覆盖范围

本轮定向回归 92 项通过：`node --test tests/task-quality.test.ts tests/run-text.test.ts tests/task-review.test.ts tests/continuations.test.ts tests/project-history-*.test.ts tests/access-boundary.test.ts tests/api-tool-requests.test.ts tests/instructions.test.ts tests/plans.test.ts`。另以 `node --test tests/feature-docs.test.ts` 核对状态和路径。未执行真实厂商复盘、真机协作、进程隔离、高负载、模块停用或备份灾难恢复演练；测试通过不能替代这些验收。

## 分模块评估与演进方向

独立性考察外部依赖、数据归属及停用影响，扩展性考察同类扩展需要修改的核心位置和可复用的公开接口。以下为首次梳理的相对判断，后续按实际改动和测试更新。

| 模块 | 独立性 / 扩展性 | 现状与目标 |
| --- | --- | --- |
| 应用、路由与导航 | 中 / 中 | [App](../../src/App.tsx) 已按页懒加载，[路由](../../src/routes.ts)与导航仍集中声明。保留框架，开放注册。 |
| 项目、迭代、要素 | 中 / 中至较高 | 作为公共实体保留，[生命周期](../../server/storage/index.ts)与附加业务联动用同步约束和公共接口。 |
| 任务、会话及执行 | 较低 / 较高 | [Workflow](../../server/run/workflow.ts)统一编排，外部来源逻辑与协作相互依赖。保留执行与权限边界，抽离输入策略。 |
| 本机及 API 执行器 | 较高 / 高 | [本机传输](../../server/executors/local/transports/index.ts)和[厂商传输](../../server/executors/api/transports/index.ts)已有协议映射。优先通过专用适配器扩展。 |
| 月历、经验库 | 较高 / 较高 | 页面可独立开发，排期与任务状态、经验与项目资料有业务依赖。先验证经验库独立注册及停用。 |
| 迭代协作 | 中 / 较高 | 独立 HTTPS 监听、业务表与客户端，主入口仍管理服务、路由、提醒和目录切换。适合验证深度集成。 |
| 工作区共享与 MCP | 中 / 较高 | 保留工作区授权与范围控制，分离工具实现和注册。 |
| 凭据、存储与备份 | 较低至中 / 中 | 统一由核心管理，模块仅申请所需能力。禁止通过公开数据库连接实现第三方扩展。 |
| 通知、待办、帮助与国际化 | 中至较高 / 中至较高 | 共享机制可用，来源和词表集中维护。目标是模块声明并由核心统一展示。 |

### 推进顺序与退出条件

1. 可信内置模块。先补声明、自动发现、页面和接口注册，允许随应用构建。验收模块异常不阻塞普通任务，禁用后入口移除、历史可读，重新启用恢复。
2. 公共能力。优先从实际业务提取任务、附件、事件、存储与权限契约，保留原入口回退。核对正常、拒绝、失败、重复、重启和数据目录切换路径。
3. 分批试点。简单页面与深度联动分别验收，最后以独立新增模块验证核心改动面。不得仅凭原型判定生产能力已交付。
4. 安装包和隔离。仅在实际需要时评估重启生效的本机包。开放第三方之前需要独立进程、资源上限、受控文件和网络访问、凭据代理、来源校验、版本回退及前端隔离。

## 剩余任务与验收

- [ ] **S01** 注册与生命周期。定义版本、依赖、能力声明、冲突检查、初始化、排空、释放和异常隔离。验证重复启停、依赖缺失、失败恢复、目录切换和停用保留历史。
- [ ] **S02** 页面与导航。将 App、routes 静态业务映射逐步转为类型化注册，接入懒加载、偏好、样式、国际化与帮助。验证停用后旧地址回退和双语言切换。
- [ ] **S03** 界面扩展。任务操作位已通过 TaskActionSlot 接入来源回查，仍需将静态装配转为可撤销注册，给项目、迭代与待办提供插槽和排序规则，验证多模块共存、权限过滤、错误隔离和窄屏稳定。
- [ ] **S04** 服务与契约。抽离 server/index 和 http/api 的业务分发，注册命名空间，统一参数、权限与错误处理。前端对服务端具体实现类型的依赖已抽取至 `shared/collaboration.ts`（见上方 C1 完成记录）。
- [ ] **S05** 存储边界。分离 Store 中业务职责，提供受限仓储、模块迁移、备份校验和清理注册。验证旧库、事务回滚、迁移中断与恢复。[历史复查](../features/project-history/README.md)仍通过 Store 读取任务及配置以复用当前权限与压缩事件；后续随仓储拆分收窄读取接口。
- [ ] **S06** 生命周期事件。协作已复用工作区变更订阅同步首次启动。归档、删除及权限收回仍需采用同步事务约束，任务启动、完成、通知采用提交后事件和补偿。验证重复、失序和异常退出，消除专用回调。
  - [执行观察](../features/execution-efficiency/README.md)丢弃外层事务内的通知并切断前后统计，避免计入回滚事件，但可能漏计。统一提交后通知时验证回滚不通知、提交只处理一次、批量输出与回放一致，见[事件测试](../../tests/execution-efficiency-events.test.ts)和[观察器测试](../../tests/execution-efficiency-live.test.ts)。
- [ ] **S07** 任务公共能力。提取创建草稿、续改、外部来源、附件与上下文接口。验证普通任务不变，外部内容不能绕过执行授权。
- [ ] **S08** 通用服务。待办、搜索、通知、偏好与工作区刷新按来源注册，验证去重、按需加载、取消订阅及容量。
- [ ] **S09** 执行器与资源。保留本机和 API 专用传输接口，减少供应商分支，[网页表单读取](../features/web-login/README.md)已复用 URL 要素读取与阶段选择，静态表单和 JSON 登录结果共用来源、会话及正文校验。后续浏览器接入时提取通用认证类型与受限凭据接口，消除账户保存和资料读取中分散的类型判断。管理 API 已集中校验身份，本机审批与厂商工具共用路径分级。后续需验证真实引擎对子进程环境及任务凭证的传递。预检与任务选材已共用认证要素按需规则；表单账户已禁止走请求头认证路径。
- [ ] **S10** 试点。先以经验库验证独立页面，再以[迭代协作](../features/iteration-collaboration/README.md)验证事务与任务联动。用独立只读 Git 状态模块验证新增页面、接口、数据和任务订阅无需再改核心。失败时可切回原入口。
- [ ] **S11** 本机插件包可行性。按实际需求评估构建产物、信任、版本兼容、安装回退与数据迁移。未建立隔离前禁止开放任意第三方执行。

### 样式系统收敛（2026-12-25）

本节样式收敛任务已全部交付并移出待办清单（来源为样式基线第 1–9 批收敛与全站回归报告，轻微项 M1–M8 已去重合并到对应主题），验收与证据沿用[样式基线与回归矩阵](../style-baseline.md)。当前最终 `pnpm style:check` 基线为 `colorLiterals 3`（访客装饰光晕/投影色值例外）、`nonStandardFontSizes 8`（平台防缩放/排版显示例外，逐项登记）、`nonStandardRadii 8`（像素级几何例外，逐项登记）、`rawZIndex 0`、`unusedCustomProperties 0`，外加字重与行高两条硬门禁（基线恒为 0）。

已完成并移出本节：访客颜色共享来源、访客 3 处原生 `alert()` 替换（自定义 `role="alertdialog"` 错误弹窗）、字重/行高 Token 化与按钮字重统一、回归阻断 B1 与严重项 S1–S6，以及 ego-browser 实测发现的访客弹窗 `onclose`/`oncancel` 小写事件属性缺陷。最终代码状态已取得一次完整无中断的全量浏览器套件通过记录（见下方收尾记录）。

2026-12-25 收敛批次补充已完成：

- 死样式与重复色值常量清理（原 M3、M6）：删除 `projects-main`（`App.tsx`）、`.run-overview-section-head`、`.recent-task-states`、`.task-delivery-row*`、`.collab-guest-list` 以及 `utilities.css` 中 50 个无引用 `.u-*` 原子类（保留实际使用的 `.u-tabular` 与行为原语 `.quiet-actions`），合并 `.run-overview-page > .execution-records` 重复规则；`tests/style-baseline.test.ts` 新增 `theme.ts` 与 `public/theme-init.js` 的 meta `theme-color` 对 `--canvas` 浅色/深色一致性断言。
- 样式门禁规则收紧（原 M8）：`scripts/check-styles.ts` 的 `isStandardRadius` 改为逐分量匹配（拒绝 `var(--radius-*)` 与裸值混写，放行 `0`/`50%`/`inherit` 及基于 `--radius-*` 的 `calc(...)`）；字重与非几何行高规则迁入 `check-styles.ts` 作为基线恒为 0 的硬门禁；`docs/style-baseline.md` 补充跨文件搬迁时的基线处理流程。

本批验证记录：`pnpm style:check`（`colorLiterals 3`、`nonStandardFontSizes 8`、`nonStandardRadii 8`、`rawZIndex 33`、`unusedCustomProperties 0`，两条硬门禁均为 0）、`node --test tests/style-baseline.test.ts`（6/6）与 `pnpm build` 通过。

2026-12-25 收敛批次 2 已完成：

- 视口高度与间距细节（原 M1、M2、M7）：`.todos-centered` 与访客 `body` 改用 `100dvh`（全站已无 `100vh`）；`.preferences-main` 改为单一 `margin-top` 间距源（面板间 16px、标题后桌面 24px / 移动端 16px，不再叠加 `gap:16px + margin-bottom:8px`）；Todo 工具栏同排搜索框与开关按钮统一 `--control-md`（34px、同 y 坐标），第二行文档筛选芯片保留 `--control-xs`（28px）层级。
- 主应用字号/圆角例外登记：剩余 8 处非 Token 字号与 8 处非 Token 圆角（6 条规则）逐项在 `docs/style-baseline.md` 登记理由，并在 `tests/style-baseline.test.ts` 用 `(file, property, value)` 精确签名锁定防等量偷换。
- 复选框形态统一（原 M5，含协作页自启修复）：定位出协作页自启 `.check-soft` 漏 `.checkbox` 类导致 `display:block` 文字贴边、偏好页 `padding-top:16px` 使绝对定位 `.check-soft-icon` 漂移到框外、`--radius-xs` 6px 圆角与暗色低对比边框等问题；改为在 `input[type=checkbox]` 上纯 CSS 自绘（16×16、`--radius-check: 4px`、`--muted-2` 边框、`--brand-600` 选中底 + `--checkbox-check` / `--checkbox-dash` Token 图标、支持 `:indeterminate`、`forced-colors` 回退原生），删除 `.check-soft*` 样式与 `Check` 的 `soft` 属性，协作自启改用 `.checkbox collab-auto-start`（无手写 SVG），访客 `.check input` 同步同一形态。

批次 2 验证记录：`pnpm build`、`pnpm style:check`、`node --test tests/style-baseline.test.ts`（8/8）、`node --test tests/feature-docs.test.ts` 通过；定向 Playwright 测试 `todos.spec.ts`、`preferences-view.spec.ts`、`collaboration.spec.ts` 共 5 项通过；`/ego-browser` 隔离实例实测协作自启框未选/已选（16×16、中心偏差 0px、间距 8px、浅/深色截图）与高对比度回退（`appearance: auto`）、偏好标题间距（桌面 24px / 390px 16px）、Todo 工具栏同排 34px/第二行芯片 28px。文案与操作步骤未变，无需同步应用内帮助。

2026-12-25 收敛批次 3 已完成：

- 局部层级梳理：`rawZIndex` 基线由 `33` 降至 **`0`**。全局壳层新增并使用 `--z-sticky: 4`、`--z-topbar: 6`、`--z-chrome: 20`、`--z-chrome-front: 21` Token；真正跨内容的浮层（顶栏通知下拉、新建任务下拉、运行指引/执行详情提示、要素卡片提示）改用 `--z-popover` / `--z-tooltip`；剩余组件内部局部堆叠仅保留裸整数 `-1` 至 `3`（门禁 `isStandardZIndex` 拒绝 `4` 及以上和 `-2` 及以下裸值，含单测），规则与局部范围写入 `docs/style-baseline.md`。
- 表格规范：表头统一继承全局 `thead th`（`--weight-title` 650、`--text-xs`、`--surface-2`、`--muted`），移除 MCP 矩阵表头 `--weight-control` 与帮助表 `--weight-strong` 覆盖；`layout.css` 新增紧凑密度变体 `.table-compact`（`8px 10px`、首末外侧 `12px`）接入 MCP 矩阵与存储统计，帮助表格单元格同步 `8px 10px` 并用 `.help-table :is(th, td):last-child` 显式固定左对齐（不再依赖 CSS 导入顺序覆盖全局末列右对齐）；任务历史保留标准密度 `11px 14px` 与各业务列宽（`.history-col-*`）。

批次 3 验证记录：`pnpm build`、`pnpm style:check`（`rawZIndex 0/0`，其余基线不变）、`tests/style-baseline.test.ts` 与 `tests/feature-docs.test.ts` 通过；定向 Playwright 测试 `task-history.spec.ts`、`storage-view.spec.ts`、`cursor-mcp-overview.spec.ts`、`navigation.spec.ts`（共 5 项）通过；`/ego-browser` 隔离实例实测帮助表格在 `1440/1050/760/390px` × 浅/深色下 `scrollWidth === clientWidth` 且表头字重 650、末列左对齐、内边距 `8px 10px`，窄屏 `.sidebar`（20）与 `.topbar-actions`（21）命中测试正确、通知下拉（`--z-popover`）展开后不被其他吸顶条遮挡。规范及帮助中的表格/交互描述未变，无需同步帮助正文。

2026-12-25 收敛批次 4 已完成（合并原「弹窗 M4」与「访客组件收口」）：

- 三端确认框统一：主 `ConfirmDialog`、Todo `ConfirmDeleteDialog`、访客 `confirmDialog` 初始焦点统一落取消按钮（主 `Dialog` 新增 `initialFocusRef` 支持，`ConfirmDialog` 提供 `describedBy` 关联 `.dialog-message` 正文；Todo 正文 `id="todos-confirm-desc"` 关联含待办标题的段落；访客去掉与 `<h2>` 重复的 `aria-label`，改用 `aria-labelledby`/`aria-describedby` 唯一 id）。修复关闭确认框后焦点丢到 `<body>` 的问题（关闭/卸载后在宏任务末尾仅当焦点仍在 `body` 时恢复触发按钮），三端 Esc 后焦点均回到触发控件。Todo 与访客补齐 `html:has(dialog:modal)` 背景滚动锁（`overflow: hidden; overscroll-behavior: none`）。
- 弹窗内部几何：`TaskDialog` 的 `composer` 列内间距 `11px`→`12px`、滚动体 `padding-block` `14px`→`16px`，折叠配置卡内边距统一 `8px 12px`；窄屏（`≤759px`）移除把折叠卡压成半宽双列的规则（原 `370–759px` 下「补充本次任务信息」折行成 2 行而高度不齐），改为全宽单列卡片。`ContinueTaskDialog` 沿用标准 `.dialog-body`（`18px 20px` / 窄屏 `16px 14px`，列宽与水平内边距一致）。
- 访客页组件收口：常规卡片内边距桌面 `20px` / 窄屏 `14px`（原 `24/22px` 与 `16px`）、卡片阴影对齐面板档 `--shadow-sm`；`.btn`、输入框高度接入 `--control-lg`（38px）、`.btn.sm` 接入 `--control-md`（34px）；按钮悬停边框 `--brand-500`、焦点环 `--focus-outline`、禁用态 `--disabled-opacity`，输入框聚焦边框 `--brand-500` 并补输入禁用态样式。

批次 4 验证记录：`pnpm build`、`pnpm style:check`（基线无增加，`colorLiterals` 仍为 3 处装饰阴影/光晕例外）、`tests/style-baseline.test.ts`（11/11）与 `tests/feature-docs.test.ts`、`tests/i18n.test.ts` 通过；定向 Playwright 测试 `todos`、`collaboration`、`task-dialog`、`approval-position`、`plans`、`management-access` 共 13 项全部通过；三端真实 URL 实测 Esc 后焦点均回到触发按钮（`删除记忆` / `删除待办 焦点待办` / `退出`）；`/ego-browser` 实测 `TaskDialog` 窄屏折叠卡全宽同宽（331px = 选项列宽 331px，内边距 `8px 12px`）、访客常规卡片内边距 `20px`（1280px）/ `14px`（390px）、按钮与输入框高度均 38px、`390/1280px` × 浅/深色无横向溢出。文案与操作步骤未变，帮助无需同步。

2026-12-25 图标收敛已完成：TSX 中 Lucide `size` 全部收敛到 `12/14/15/17/20` 档位（44 个 TSX 文件共 100 处偏差修正：`13→12/14/15` 按状态/元信息/按钮语境区分、`16→14/15`、`18→17`、`19→17`、`21/22/23→20`，含 `ProjectIcon` 非档位 `size`），移除全部 3 处非默认 `strokeWidth`（`1.8`/`1.65`）统一为 Lucide 默认 `2`，保留 `base.css` 全局 `svg { vertical-align: middle }` 与容器 flex/grid 居中；不另建 CSS `--icon-*` Token（理由已写入 `docs/style-baseline.md`）。`tests/style-baseline.test.ts` 新增 `size` 档位与非默认 `strokeWidth` 守卫。验证：`pnpm build`、`pnpm style:check`、守卫测试与 `preferences-view`/`projects`/`engines-view`/`task-notifications` 共 8 项浏览器测试通过；`/ego-browser` 实测侧栏导航图标 17px、中心偏差 0px、线宽 2，帮助区块图标 20px、线宽 2。

2026-12-25 响应式断点与触屏收口已完成：合并近似断点 `980→940`、`900→940`、`700→640`、`600→560`、`520→540`（同步更新该处 `16px` 输入框字号例外的说明文字）、`420→460`；保留 `1100` 与 `760/759` 成对边界及 `370` 下限；`tests/style-baseline.test.ts` 禁止 6 个退役断点回潮。将无 `:focus` 配对且非 `.quiet-actions` 的 `:hover` 规则原地内嵌进 `@media (hover: hover)`（共新增 149 处媒体包裹，外加 3 处 `:is(:hover, :focus-*)` 揭示规则拆分为焦点分支留外 + hover 分支入内，不改动层叠顺序；`prefers-reduced-motion` / `forced-colors` / `print` 块内的规则保持不包），`.todos-item-actions` 补 `@media (hover: none)` 全透明可见；窄屏（`≤760px`）`.log-toolbar` 内顶距由 `10px` 微调到 `14px`。验证：全部静态守卫、`pnpm style:check`、`pnpm build` 通过；`/ego-browser` 在 8 个主页面 + Todo 页 × 16 档宽度（含全部合并间隙 `960/950/920/680/660/580/565/530/525/440/425`）扫描页面级横向溢出为 **0**；Playwright `hasTouch: true` 实测 `hover: none` 下 `.todos-item-actions` 与 `.quiet-actions` 图标透明度均为 `1`；访客页 `1280/1050/760/560/540/390` × 浅/深色 12 组无溢出、`prefers-reduced-motion` 下过渡时长 `0s`；定向 Playwright `tasks`（含 390×580 触屏用例）、`language`、`plans`、`preferences-view`、`collaboration` 共 13 项全部通过。

2026-12-25 全量回归收尾已完成（本节样式待办清零）：最终代码与文档状态下，`pnpm build`、`pnpm style:check` 与样式/文档守卫测试全部通过；`pnpm test` 全量 **456/456** 通过（0 失败）；`pnpm test:browser` 完整无中断一次跑完 **74/74** 通过（0 失败、0 跳过、0 取消，退出码 0，耗时约 451s）；`docs/style-baseline.md` 固定矩阵已按 `/ego-browser` 实测结果逐项勾选（经用户授权），并辅以真实 HTTPS 访客页 Playwright 直连复核；临时验证进程与临时数据目录已按归属清理。验收范围内无剩余未验证样式项。

### 迭代协作第三批（持续推进）

以下是上述通用事项在协作中的验收条件（C1 已完成并移至上方完成记录）。触及对应模块时同步推进并回填验证，完成后移除对应待办。
- [ ] C2 项目及迭代生命周期通过通用接口接入，验证归档、删除与回滚。
- [ ] C3 提取任务来源与外部输入保护策略，用第二种来源验证隔离和续改继承。
- [ ] C4 将接口和通知编排移出主入口，验证重复注册与投递失败恢复。
- [ ] C5 统一初始化和释放，验证切库、启动失败、重复启停无残留。
- [ ] C6 优化协作者列表查询和定向事件同步，验证分页、重连及身份隔离。
- [ ] C7 容量测试及模块停用演练，记录高负载下延迟与占用，确认核心任务独立运行及重新启用恢复。

# 系统优化待执行清单

[项目知识复用与任务体验](../features/knowledge-reuse/README.md)专项已结项。同范围独立任务复用、异范围隔离和停用后历史回看已有回归覆盖。[非阻断缺口](../features/knowledge-reuse/README.md#gaps)由所属模块跟进。下列跨模块架构工作继续按原条目维护。

状态：部分实施

[模块索引](../features/README.md) · [最高代码规范](../../AGENTS.md)

持续推进，按触及模块分批实施。**已确认推进原则（2026-12-25）**：模块化解耦与插件化装配不单独排期，随涉及业务任务顺带执行；C1 公开契约抽取已完成，C2–C7 仅作为对应通用项在协作模块中的验收条件，不单列为平行任务。由开发者在设计和交付时核对，不要求单次清空。每项按其验收条件补测试、验证回退后删除，未完成的拆分保留。具体业务计划仍归各模块。清空后保留本文件与治理规则。

<a id="dispatch"></a>

## TODO 分批优化阶段性结项（2026-12-30）

本轮五批工作已结束。前四批交付访问边界、资料读取、通知隔离、协作联动和回归工具，第五批核对了实际接入需求。知识库仍沿用项目与迭代维护资料、任务按授权选取、验收后复用的流程。协作来源可追踪，既有知识可继续用于独立任务。未量化真实用户补充资料次数的变化。

结项时用 [Todo 扫描器](../../server/todos/docs.ts)核对 docs 下 53 项，已完成 33 项，保留 20 项。下列为范围定位，状态由原条目维护。后续按业务触发，不自动续排下一批。

| 保留范围 | 数量 | 继续条件 |
| --- | ---: | --- |
| [敏感访问](../features/agent-resource-access/README.md#dispatch) A01、A03–A05 | 4 | 具备隔离凭据、真实引擎和对应平台，再核对拦截、凭据传递与系统隔离。真实密码自动登录继续禁用。 |
| [引擎 MCP](../features/engine-mcp/README.md#dispatch) E01、E02 | 2 | 有可复测的客户端版本和授权环境后，分别验证目录、配置与会话能力。 |
| [工作区 MCP](../features/workspace-mcp/README.md) M01–M03 | 3 | M01、M02 等待 K17 决策，M03 等待排障需求。 |
| [通用架构](#剩余任务与验收) S01–S11 | 11 | 仅随真实业务改动处理相应边界。S11 还需可信内置试点和独立分发需求，先评估可行性。 |

### 第一、二批 · 访问边界与资料读取

| 范围 | 复验结论 | 保留缺口 |
| --- | --- | --- |
| [资源访问](../features/agent-resource-access/README.md#dispatch) | A02 合成回放已完成，未扩大生产权限。 | A01、A03–A05 按原模块补平台及真实隔离证据。 |
| [引擎 MCP](../features/engine-mcp/README.md#dispatch) | E03、E04 现有适配器验收通过。概览按服务端实际目录提交授权，链接路径、大小写及过期范围拒绝用例通过。 | E01、E02 继续保留候选引擎、真实 OAuth 和跨平台证据。概览按项目 ID 取行，同一 ID 更换目录时的界面即时失效仍可补浏览器组合测试。 |
| [网页读取](../features/web-login/README.md#dispatch) | W02 仅验收合成环境能力。S09 已复用认证校验和绑定。默认实例禁止浏览器账户，静态表单仍可用。 | 真实密码自动登录继续禁用。S09 其余执行器边界依原条目跟进。 |
| N01 | 第二批发现的显式未定义值覆盖已修复，第三批进程级复验通过。 | 真实系统最终展示、权限与点击回跳仍待人工真机验证。 |

第二批复验基于当时工作区。构建、样式检查及定向测试通过，逻辑与集成 78 项、浏览器 20 项，包含 Windows 沙箱外成功重跑的 4 项目录链接测试。独立边界复现不计入第二批测试数。

### N01 测试通知隔离复验

[测试助手](../../tests/support.ts)默认静默。[任务投递](../../server/task-notification-delivery.ts)保留列表与 SSE，静默时不安排前台弹出和超时补发。[服务入口](../../server/index.ts)在协作待处理刷新后跳过静默投递。通知专项可显式选择 record 模拟投递，real 仅供明确的人工真机验证。未设置测试变量的生产实例保留原有投递。直接启动临时服务须显式设置 silent。

第二批原验收覆盖并行实例、重启切库及模拟投递。第三批沿用[进程级通知测试](../../tests/task-notifications.test.ts)和[浏览器通知用例](../../tests/browser/task-notifications.spec.ts)，新增显式未定义值及父环境污染回归。

- [x] **N01** 测试助手环境合并边界已修复（2026-12-30）：先合并普通变量，再清理并写入校验后的通知模式、日志路径与协作开关；省略与显式 undefined 均保持 silent，父环境测试变量不影响普通测试，非法值启动前拒绝，record/real 保持语义。进程级预加载拦截真实桌面发送命令的回归通过（逻辑/集成 19 项、浏览器 6 项，含显式 undefined、父环境污染、并行静默与 record、超时回退、重启切库）；无真实系统通知发出。真实平台最终展示与点击回跳仍为人工真机缺口。

独立对照使用两个隔离服务，均拦截最终 Windows 桌面命令。显式传入 undefined 的子进程实测为 silent，等待超过回退窗口后桌面调用为零。另一实例在子进程中移除测试开关，生产默认分支的任务完成、协作待处理各调用一次。未触发真实系统通知或更改生产配置。

### 第三批实施记录（2026-12-30）

3A：Store 移除 `closeCollaborationScope` 专用回调，新增最小同步生命周期约束接口 `registerScopeLifecycle` 与事务保存点嵌套；协作数据所有者负责关闭/留存与幂等校验，归档/删除失败完整回滚且回滚零通知，旧库与备份兼容；验证见 [lifecycle-consistency.test.ts](../../verification/collaboration/lifecycle-consistency.test.ts)。S05 仍保留 Store 其他业务职责与备份对协作完整性的直接引用；S06 仍保留通用任务启动/完成事件与观察器统计统一。

3B：新增 [task-sources.ts](../../server/run/task-sources.ts) 最小来源策略接口，Workflow 与草稿预览不再直接依赖协作私有实现；协作实现策略，第二种外部导入来源夹具验证可复用；普通任务不变、外部输入不扩权不自动执行、编辑目标/重试/续改/分支保留来源身份或暂停失效来源，历史快照不变；验证见 [task-sources.test.ts](../../tests/task-sources.test.ts) 与 [provenance-policy.test.ts](../../verification/collaboration/provenance-policy.test.ts)。S07 仍保留创建草稿/附件/上下文等公共接口与来源提示文案。

3C：协作本机 HTTP 编排移至 [collaboration/http.ts](../../server/collaboration/http.ts)（最小命名空间、重复注册检测、释放后重注册、图片只读封装），协作通知移至 [collaboration/notices.ts](../../server/collaboration/notices.ts)（提交后回调异常隔离、幂等重放不重复、迟到/失序过滤、silent 保留工作区刷新、投递失败有界内存重试且不破坏已提交数据）；验证见 [collaboration-http.test.ts](../../tests/collaboration-http.test.ts)、[collaboration-notices.test.ts](../../tests/collaboration-notices.test.ts)。S04 其他业务分发仍在 http/api.ts，未建通用模块注册框架；S06 其余通用事件未迁移；通知仍无持久 outbox（进程重启会丢失待重试投递），为非阻断缺口。

3D：协作 Owner 增加单实例与重复初始化检测、安全工厂与启动失败降级（普通任务不受影响）、stop/dispose 幂等与在途启动竞态处理、dispose 注销生命周期/订阅/定时器并清回调、稳定 onPending 委托、切库旧引用释放与失败恢复、关闭/错误路径清理；验证见 [lifecycle.test.ts](../../verification/collaboration/lifecycle.test.ts) 与 [collaboration-lifecycle.test.ts](../../tests/collaboration-lifecycle.test.ts)。未建设通用插件声明/安装框架；S01 完整通用能力仍待第二个业务接入验证。

第三批定向逻辑与集成 120 项、浏览器 14 项通过。通知重启补偿见[协作保留项](../features/iteration-collaboration/README.md#batch3-gaps)，跨库同键去重已在第四批验证。

<a id="browser-regression"></a>

### T01 浏览器全量回归效率（阶段性结项，2026-12-30）

- [x] **T01** 阶段性研究与验收结项：保留串行作为正式全量验收方式，两片并行未采纳，稳定性留作后续触发项。见[实测与验收记录](../../verification/t01/formal-acceptance.md)、[独立故障复核](../../verification/t01/independent-final-review.md)。

**结项结论。** 结构化串行（`pnpm test:browser:serial`）为正式验收基线入口：出现跳过、待办、取消、超时或失败时非零退出，manifest 标记非合格基线，终端不宣称通过；诊断模式保留警告但不宣称正式通过；原生串行 `pnpm test:browser` 保持兼容。独立校验器同时核对当前运行与基线的正式资格，诊断/并发运行不能被 `--formal` 升级为正式等价；诊断对照保留差异但结论始终诊断。实施轮串行全量：50 文件、116/116 通过、零跳过/待办/取消/超时、665.8 秒，manifest `qualified=true`，退出码 0；T01 工具定向 68 项、独立故障样本 57 项通过。

**并行未采纳与后续触发。** 正式交替对照中串行 3/3 通过，两片分片仅 1/3 通过（经验库布局、待办折叠断言及执行观察子进程异常退出，追加复验还发现 Cursor MCP 子进程退出），未满足“全量等价且无新增不稳定”的采纳标准。仅在批量浏览器回归耗时再次成为实际瓶颈时重启并行评估：先定位这些浏览器用例并行稳定性问题，再按“同机、同代码/构建、串行基线、至少三组交替全量对照、逐例等价、无新增不稳定/资源残留”标准重新验收，不通过继续保留串行。

**非阻断缺口。** 并行稳定性（上述用例/子进程退出）待触发后再查；Windows 浏览器版本自动采集、运行失败时临时目录/浏览器关闭异常清理与分进程 CPU 峰值未完善；持久通知 outbox 与协作真机缺口沿用原模块记录；第五批 S02/S03/S10 等待真实业务触发。

### 第四批实施记录（2026-12-30）

- **4A（S08/C6 协作侧）**：记录基线与瓶颈（listOwnRequests 809→9 次 SQL、owner.status 1794→25 次且分页 50 条 48KB、pending 625→5 次等），`listOwnRequests` 支持 limit/offset 与稳定排序，listener GET 可选分页，批量版本/历史/关联/资源/授权查询，listGuests 改 SQL 身份/迭代过滤；两协作者与跨项目迭代隔离、重连分页、撤权/停用、迟到/重复事件与订阅释放验证；`CollaborationNotices` 的 seen 改为按所有者隔离并补迁移副本回归。S08 通用来源注册与前端分页接入仍保留，未修改前端契约。证据：`tests/collaboration-list.test.ts`、`tests/collaboration-notices.test.ts`、`verification/collaboration/progress.test.ts`。
- **4B（C7）**：合成样本（7 协作者、2 迭代、200 请求、重型版本/进度/附件/关联）对照启用/停用/再启用/两次切库/降级与重复生命周期：查询数/字节/结果一致，停用保留历史、恢复保留持久会话并撤销临时会话，重复启停无残留监听/定时器/订阅，heap 增量约 2.6MB；仅对已证实无界增长的限流桶增加过期清理（≥1024 键且每 60s 至多一次）。单次演练不等于长期容量结论，持久 outbox 与真机最终展示仍为缺口。证据：`verification/collaboration/capacity-recovery.test.ts`。

### 第五批评审记录（2026-12-30）

[经验库](../../src/experiences/ExperiencesView.tsx)现有懒加载、来源回查、双语和帮助可用。[任务操作位](../../src/tasks/TaskActionSlot.tsx)目前只有协作来源回查。没有第二个真实接入需求，未新增通用注册框架或只读 Git 模块。S02、S03、S10 保留，协作证据仅覆盖已验证的生命周期、接口及任务联动。后续随页面改动或新操作验证权限、旧地址、停用恢复及核心改动面，见[第五批评审](../../verification/t01/batch5-analysis.md)。

### 不计入复选框的跟进项

- 第 1 批 E 有真实会话样本时，一并核对[历史检索](../features/project-history/README.md)的来源标识、[续改](../features/execution-results/README.md)的返回格式和[执行观察](../features/execution-efficiency/README.md)的长任务误判。仅将可复现问题交还所属模块。指令、技能与 Todo 页面沿用使用反馈触发。知识复用专项保持结项，引用既有[非阻断缺口](../features/knowledge-reuse/README.md#gaps)。
- [英文 README](../../README.md) 与[中文 README](../../README.zh-CN.md)各有三条相同主题的注释。由文档 Agent 按触发条件合并处理，同一事项只做一次。首个 GitHub Release 已发布时核对版本徽章，具备脱敏演示素材时录制 15–20 秒的登记项目、只读任务、续改与回看流程，贡献指南或社区入口可用后补链接。两种语言同步核对路径和展示，不因注释主动发布版本、创建社区或上传素材。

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
- [ ] **S06** 生命周期事件。协作已复用工作区变更订阅同步首次启动。协作归档、删除已接入同步约束，其他模块及权限收回仍待核对，任务启动、完成、通知采用提交后事件和补偿。验证重复、失序和异常退出，消除专用回调。
  - [执行观察](../features/execution-efficiency/README.md)丢弃外层事务内的通知并切断前后统计，避免计入回滚事件，但可能漏计。统一提交后通知时验证回滚不通知、提交只处理一次、批量输出与回放一致，见[事件测试](../../tests/execution-efficiency-events.test.ts)和[观察器测试](../../tests/execution-efficiency-live.test.ts)。
- [ ] **S07** 任务公共能力。提取创建草稿、续改、外部来源、附件与上下文接口。验证普通任务不变，外部内容不能绕过执行授权。
- [ ] **S08** 通用服务。待办、搜索、通知、偏好与工作区刷新按来源注册，验证去重、按需加载、取消订阅及容量。
- [ ] **S09** 执行器与资源。保留本机和 API 专用传输接口，减少供应商分支，[网页表单读取](../features/web-login/README.md)已复用 URL 要素读取与阶段选择，静态表单和 JSON 登录结果共用来源、会话及正文校验。静态与浏览器路径的共用校验已交付，后续仅随实际新增类型核对剩余分支。管理 API 已集中校验身份，本机审批与厂商工具共用路径分级。后续需验证真实引擎对子进程环境及任务凭证的传递。预检与任务选材已共用认证要素按需规则；表单账户已禁止走请求头认证路径。
  - 2026-12-30 第 2 批实施（W02）：仅按静态表单与浏览器两条真实路径抽取 [共享认证类型与账户凭据绑定](../../shared/web-login.ts)（保留旧加密绑定格式）和 [共享认证校验](../../server/resources/web-auth.ts)（来源/配置校验、受限规则、凭据版本复核与敏感回显检查），未建通用认证框架或注册表；浏览器真实密码自动登录仍默认禁用，待真实引擎子进程环境与任务凭证传递验证及隔离准入后逐组合开放。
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

### 迭代协作验收条件（第三、四批协作范围已验收）

以下记录仅覆盖协作模块，C1 见上方完成记录。其他模块的接入仍按 S01–S10 各自验收。
- [x] C2 项目及迭代生命周期通过最小同步接口接入，验证归档、删除与回滚（3A，见第三批实施记录）。
- [x] C3 提取任务来源与外部输入保护策略，用第二种来源验证隔离和续改继承（3B，见第三批实施记录）。
- [x] C4 将协作接口与通知编排移出主入口，验证重复注册与投递失败补偿（3C，见第三批实施记录；持久 outbox 为剩余缺口）。
- [x] C5 协作最小初始化与释放，验证切库、启动失败、重复启停无残留（3D，见第三批实施记录；通用插件声明/安装框架未建）。
- [x] C6 协作列表查询与定向事件：查询去重/分页/稳定排序、身份隔离、重连、迟到/重复事件与跨所有者 seen 修复（4A，见第四批实施记录；通用 S08 其他来源与前端分页接入保留）。
- [x] C7 容量及模块停用演练：多协作者/长历史/启停/切库/降级与历史恢复验证及限流桶有界优化（4B，见第四批实施记录；单次演练不代表长期容量结论）。

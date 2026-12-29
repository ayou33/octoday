# 项目开发过程检索与复查

状态：部分实施

任务原先仅能按尝试读取已选上下文，续改轨迹不能替代跨迭代复盘。现在可让普通任务调查返工、失败、审批阻力、历史决定及指令变更，按任务 ID、尝试和事件序号引用证据。

## 范围与流程

项目设置 `historyAccess` 为 off / summary / records，新项目默认开发记录，旧项目缺字段按摘要；`apiHistory` 默认关闭，只有开发记录且明确开启才允许厂商工具读取正文。管理用户保存后生效，关闭不删除数据，不回写旧事件。禁止发送的资料不因历史读取解禁；既有自由文本无法保证追溯来源，需保守限制并显示缺失。已交付内容无法撤回。

[执行上下文](../execution-results/README.md)将本机默认任务的历史只读入口、筛选和分页方法放在有序索引的 history 字段，停用历史访问时省略该字段。运行中的当前尝试可用本机任务令牌 GET `project-runs`、单项、单项 `events`，以及 `instructions`、单项；历史厂商 API 任务对应 list_project_runs、read_project_run、read_project_run_events、list_instructions、read_instruction。厂商 API 不再作为任务执行器，保留这些工具用于历史实现和兼容。先检索后取证，不注入全部历史，不按页审批。项目内跨目录、迭代、归档和状态，跨项目或删除均同不存在。全局和本项目指令含停用项，快照只作证据。不得开放管理、附件、原生协议、敏感命令、账户或数据目录，不改 MCP。

## 使用与证据范围

1. 编辑项目，选择「任务可查阅的项目历史」并保存。摘要包含标题（可能取自目标）、状态、时间、尝试、测试、审批等结构化事实和指令名称。切换为「开发记录」后，可读取任务目标、用户补充、交接、验收反馈、可公开的回合回复、测试输出和指令正文。关闭或退回摘要会清除厂商正文授权。
2. 新建普通任务，例如「复查最近 20 个任务的审批阻力，区分用户决定、执行器自报和实际测试，列出任务 ID 和事件序号」。按[接口说明](../../development.md)先查索引再调详情，按 `system` 查审批、`turn` 查回合、`audit` 查访问记录。固定首次 `through` 后翻页，空页也看 `hasMore`。分段按 `nextOffset` 续读。同步查询，单次响应最多 256 KiB；厂商工具结果只随下一轮请求发送。
3. [服务](../../../server/project-history/service.ts)使用当前尝试和最新项目设置，按[投影白名单](../../../server/project-history/projections.ts)返回。不回放组装提示、原生数据、流式模型碎片、原始工具命令或任意错误原文。未识别事件仅保留定位信息。旧任务缺字段不补造；若来源已删、当前阶段未选、包含认证要素，或对厂商有排除项、本机经验、隐藏指引，整项任务正文退回摘要。脱敏不能识别所有未标记秘密或二次转述。
4. `project_history_access` 只写发起任务，记录有效查询的决策、类别、数量和字节等，不写查询词或正文。拒绝不暴露目标信息。取消、重试或过期后需由当前有效尝试发起；策略收紧后后续读取受新规则约束。沿用[敏感访问](../agent-resource-access/README.md)、[指令](../instructions/README.md)规则。

## 验证与剩余范围

2026-12-24 对照[产品定位](../../../AGENTS.md#产品定位)复查，证据是否足够与是否获准读取是两个问题。2026-12-25 已按**保守口径**补齐脱敏定位信息（实现与验证见下方），不放宽任何自由正文：

- **已实施（保守定位信息）**：自由正文仍在任一来源受限时整项保留摘要（跨要素旧文本无法可靠逐段归因，不冒险拼入部分正文），但响应外层新增白名单 `restrictionReasons`（区分 `history_summary_only`、`api_history_disabled`、`authentication_required`、`sharing_excluded`、`stage_unselected`、`resource_missing`、`resource_removed_from_stage`、`guide_restricted`、`local_experience_context` 等环节）；`projectRun` 在任务或尝试 `hasError: true` 时附白名单 `errorCategory`（`stopped`、`timeout`、`auth_failed`、`permission_denied`、`process_start_failed`、`session_error`、`executor_failed`），只输出枚举标签不回显原始错误串。工具提示 `historyGuidance` 与中英文帮助、接口文档已同步。测试见 `tests/project-history-service.test.ts`（混合认证/排除/删除/阶段未选/策略原因码，以及错误分类不泄露密钥串）。
- **剩余待验**：按上述新字段在多任务混合来源的真实 CLI 沙箱复盘中的有效性核对；旧数据来源不明继续保守处理。

**已确认的已知边界（2026-12-25 决定不做协议增强）**：[厂商会话](../../../server/executors/api/session.ts)仅在下一次请求附带历史工具结果，连续取多页时较早的原始证据不在后续输入中。已确认不为此修改厂商工具上下文协议或增加缓存正文；继续保留撤权后不重发与最小保留约束，跨页对比需求由用户在任务中按需补充目标与出处。

[隔离本机执行器](../../../tests/access-boundary.test.ts)、[授权与审计](../../../tests/project-history-service.test.ts)、[存储和压缩事件](../../../tests/project-history-storage.test.ts)、[投影](../../../tests/project-history-projections.test.ts)、[模拟厂商会话](../../../tests/project-history-api.test.ts)和[双语项目设置](../../../tests/browser/project-history-settings.spec.ts)覆盖受控入口。真实 CLI 沙箱、厂商自主选用工具与多任务复盘质量待验；后续细化来源追踪、错误分类和审计汇总。当前无逐段来源保证，不把模拟测试视为真实引擎验收。

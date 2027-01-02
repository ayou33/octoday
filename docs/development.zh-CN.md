中文 | [English](development.md)

# 开发与 HTTP 接口

安装和启动步骤见[快速上手](../README.md)，环境变量和数据路径见[运行与配置](configuration.zh-CN.md)。

## 本机调用方

通过 `POST /api/session` (`{"code":"…"}`) 换取 HttpOnly 会话 Cookie，GET 检查会话。验收脚本从环境变量 `OCTODAY_PAIR_CODE` 读取一次性配对码。未认证返回 HTTP 401。

前台交互通过 `POST /api/session` 发送 `{"activity":true}`，滑动续期 12 小时。GET 不续期。配对和有效 GET 返回的 `proof` 仅保留在页面内存。空闲过期后的 12 小时内，用户确认时提交 `{"confirm":"<proof>"}` 和原 Cookie，成功后两者轮换。仅对分发前返回 401 且带 `X-Octoday-Session`（`confirm` 或 `pair`）的请求在恢复后重试一次。SSE 收到 `session-expired` 后复核会话，恢复时用 `after` 续接任务进度。

仅本机任务进程获得 `OCTODAY_CONTEXT_TOKEN`，使用 `Authorization: Bearer <token>` 读取本次尝试的 `GET /api/runs/:id/context[/:entry]?stage=N` 和以下[项目历史](features/project-history/README.md)投影。MCP 独立认证。禁止在 URL 中传递凭证。

任务资料索引 `GET /api/runs/:id/context?stage=N` 默认返回原数组。追加 `&view=guide` 返回 `instructions`、按明确指定和目标匹配排序的 `items` 及启用时的 `history`。条目 `path` 是带阶段的同源相对路径，沿用本轮认证 GET。读取长文按 sections 或 nextPage 追加 page，详情引用仍用编码后的条目 ID。两种索引共用阶段过滤，不获取网页正文。

当前任务 `/api/runs/:id/` 下增加五个 GET（均须 `?stage=N`，从 0 开始）：`project-runs`、`project-runs/:targetId`、`project-runs/:targetId/events`、`instructions`、`instructions/:instructionId`。厂商工具依次为 `list_project_runs`、`read_project_run`、`read_project_run_events`、`list_instructions`、`read_instruction`，目标参数为 `id`，不分发令牌。

列表按 `nextCursor` 续传 `cursor`，`limit` 默认 20、最多 50。任务按标题或 ID 的 `query`、`status`、`archived`、`executor`、`iterationId`、更新时间 `from/to` 筛选。事件按 `stageIndex/attempt/kinds` 筛选，`limit` 默认 100、最多 200，固定首次 `through`，有 `hasMore` 时将 `nextAfter` 传给 `after`（即使本页为空）。HTTP 多值使用逗号分隔，工具使用数组。`kinds=audit` 查历史访问审计。长正文按 `nextOffset` 续传 `offset`，拼接 `fragment` 后解析 JSON。`access=summary` 或 `disclosure=filtered` 表示证据受限。当 `access=summary` 时响应额外返回 `limitation` 与白名单字段 `restrictionReasons`（数组，取值：`history_summary_only`、`api_history_disabled`、`project_unavailable`、`local_experience_context`、`guide_restricted`、`no_stage`、`resource_missing`、`resource_removed_from_stage`、`authentication_required`、`stage_unselected`、`sharing_excluded`）；保守口径下任一来源受限即整项保留自由正文为摘要，只返回原因码不返回受限正文。任务与尝试存在 `hasError: true` 时附带白名单 `errorCategory`（`stopped`、`timeout`、`auth_failed`、`permission_denied`、`process_start_failed`、`session_error`、`executor_failed`），不回显错误原文。授权关闭返回 403，越界及不存在均为 404。

## 代码入口

| 目录 | 内容 |
| --- | --- |
| `src/` | React、TypeScript 与 Vite 单页应用，使用 URL hash 路由 |
| `server/` | Node.js HTTP 服务，提供页面、JSON API、SSE 与 MCP，负责执行编排和 SQLite 持久化 |
| `shared/` | 前后端共用的类型、Zod 校验和业务规则 |
| `tests/` | 纯逻辑测试、接口与工作流集成测试、浏览器端到端测试 |

按功能定位代码、了解关键业务规则和帮助文档更新要求，见[项目开发指引](../AGENTS.md)。

## 开发与验证

开发模式下，Vite 提供前端热更新。修改 `server/` 或 `shared/` 中的 TypeScript 后，开发服务会等执行中和排队的任务及写入结束，再自动重启并重新加载浏览器页面。

| 命令 | 用途 |
| --- | --- |
| `pnpm build` | TypeScript 类型检查和 Vite 构建 |
| `pnpm style:check` | 检查硬编码颜色、未使用 CSS 变量及非标准字号/圆角/z-index 是否超出[样式基线](style-baseline.md) |
| `node --test tests/run-summary.test.ts tests/run-text.test.ts tests/plan-summary.test.ts` | 运行纯逻辑测试示例 |
| `pnpm test` | 运行接口与工作流回归，使用模拟 CLI 覆盖握手、认证、会话配置和交互 |
| `pnpm test:browser` | 使用 Playwright 和本机浏览器验证界面流程（正式串行验收入口，原行为不变） |
| `pnpm test:browser:serial` | 正式结构化串行验收入口：生成 runDir/manifest/报告/耗时；出现跳过、待办、取消、超时或失败即非零且不标记合格基线 |
| `pnpm test:browser:selected --file <path> [--file ...]` | 开发用结构化串行子集；记录选择范围并严格检查所选用例，始终非正式（`qualified=false`）；显式选中全部文件也不是基线 |
| `pnpm test:browser:rerun --run <runDir> [--dry-run] [--out <newRunDir>]` | 读取结构化运行，保守选出失败或无法确定归属的文件，通过现有串行执行器重跑至关联的新目录；原始产物不变，重跑非正式 |
| `pnpm test:browser:parallel` | 两片分片尝试入口（未采纳为默认，稳定性观察中）；需显式 `--baseline "<green serial runDir>"`，缺失或基线不合格直接失败；耗时仅用于调度 |
| `pnpm test:browser:parallel:diagnostic` | 两片诊断运行（无基线亦标记非等价）；`--diagnostic` 可带基线做对照但结论仅诊断 |
| `pnpm test:browser:concurrency` / `test:browser:shard` / `test:browser:verify` | 受控并发仅诊断入口、分片尝试入口、独立报告校验 CLI（`--run <dir> [--baseline <dir>]`） |
| `pnpm verify:plan [--json] [--base <ref>] [--commit <sha>] [--range <a..b>] [--file <path> ...]` | 只读受影响验证计划：列出匹配模块与原因、检查、Node/浏览器测试、完整回退原因、跳过/未分类/删除范围、估算、命令与剩余正式检查；仅显式 `--out` 写入计划文件 |
| `pnpm verify:affected [--out <dir>] [--no-browser] [相同选择选项]` | 在独立报告目录中本地执行受影响计划：构建一次，运行 style/i18n 检查、受影响 Node 与串行浏览器测试；本地结果非正式（`formalComplete: false`），`--no-browser` 标记报告不完整；确实需要浏览器检查时退出码为 5，并保留浏览器验收；完整回退运行真正的完整入口并要求有效执行证据 |

T01 已阶段性结项：正式验收使用串行 `pnpm test:browser` / `pnpm test:browser:serial`。结构化正式串行将跳过、待办、取消、超时或失败判为不合格（非零退出、manifest 非合格基线、终端结论一致）；诊断模式保留警告但不宣称正式通过；独立校验器要求当前运行与基线均为正式资格，诊断/并发运行不能经 `--formal` 升级为等价，诊断对照只保留差异明细。T01 中两片并行在正式交替对照中仅 1/3 通过，当时未采纳；V03 后续在本地完成两分片 duration 比较的 3/3 正式配对资格（中位节省 39.98%），仅用于显式比较。正式完整验收仍为串行，CI 尚未获得并行资格。详见 [T01 正式验收](../verification/t01/formal-acceptance.md)、[独立复核](../verification/t01/independent-final-review.md) 与 [系统清单](system-optimization/README.md#browser-regression)。

局部选择与失败重跑可以在所选用例全部通过时以 0 退出，但始终不是正式验收证据或比较基线。它们会在 manifest 中记录 `selection.source`、发现范围和摘要；重跑驱动会报告输入变化。正式验收仍要求完整结构化串行运行。详见 [V02 验证证据](../verification/v02/README.md)。

临时输出、历史归档和文件级耗时基线 `scripts/verification-durations.json` 的维护方式见[验证记录保留规则](../verification/README.md)。

`pnpm verify:plan` 只读报告受影响范围，不运行构建或测试；`pnpm verify:affected` 在独立报告目录中本地执行计划（先构建一次，再运行检查与测试），记录输入身份、过期检测、清理和剩余正式检查。本地与仅文档报告均为非正式（`local_pass`/`docs_only`，`formalComplete: false`）。完整回退列出明确原因并调用真正的完整 `pnpm test` 和串行浏览器入口；`--no-browser` 将运行标记为不完整；确实需要浏览器检查时退出码为 5，并保留浏览器验收为待完成项；完整回退必须具备有效执行证据。正式验收仍要求完整 `pnpm test` 与串行 `pnpm test:browser` / `pnpm test:browser:serial`。测试负责人新增、移动或停用测试或调整源码归属时需同步维护 `scripts/verification-map.json`；变更的可运行测试始终直接选中，未分类测试会被报告，已删除的映射测试需给出处置。详见 [V04 证据](../verification/v04/README.md)。 执行前会重新校验计划绑定；范围变化返回 stale 退出码 4 且不启动命令；Node evidence 与计划 `--out` 文件均只允许新建，拒绝覆盖已有目标。 可能获得正式资格的执行都会额外审计实际工作区覆盖，避免指定范围隐藏已删除测试；重命名自动替代要求新旧测试内容规范化后完全一致，否则需在映射中记录合法的 `testDispositions` 处置。

按[项目指引](../AGENTS.md#development-and-verification)隔离端口、数据目录和偏好文件后，Agent 可自行运行两条集成测试命令，并管理和清理自己创建的临时服务。不得影响现有服务和数据。

临时测试服务默认静默通知：`tests/support.ts` 为每个子进程显式设置 `OCTODAY_TEST_NOTIFICATIONS`（未设置时生产服务保持原行为）。`silent` 仅保留任务事件、未读、铃铛列表、SSE 与协作待处理刷新；`record` 用模拟桌面记录器验证完整投递逻辑并写入 `OCTODAY_TEST_NOTIFICATIONS_LOG`；`real` 带 `[OctoDay TEST]` 标识，仅用于人工真机验证。非法值启动失败，不根据端口或目录名称猜测环境。详见[测试辅助函数](../tests/support.ts)与[通知测试](../tests/task-notifications.test.ts)。

CI 在 Windows、macOS 和 Ubuntu 上执行阻塞的构建与完整回归，另有并行的三平台 `style:check` 任务，在记录到真实三平台基线并单独决定推广前保持仅观察。仅观察的 Linux 浏览器冒烟任务在测试前显式探测浏览器，使用由内容推导的冒烟配置标识，只在 runner 临时目录下的唯一目录准备产物，并仅在独立产物校验输出精确就绪标记后才上传。`pnpm test:browser:smoke` 是固定 3 文件、selected-strict 的非正式子集；推广需要跨多个提交的至少 20 次有效首次执行，无效、重复或复用记录会保留并阻止推广。[测试辅助函数](../tests/support.ts) · [CI 配置](../.github/workflows/engine-matrix.yml) · [V05 证据](../verification/v05/README.md)

### 真实执行器发布回归

在已启动并加载待验收代码的 OctoDay 服务上运行。检查 Codex 和 Cursor 的连接及认证状态；厂商 API 不能作为任务执行器，不参与这项回归。

```sh
node scripts/release-smoke.ts
node scripts/release-smoke.ts --execute
```

`--execute` 会创建独立的合成项目和临时流水线模板，验证新建和待开始任务的启动检查、资料读取、阶段放行时的补充消息、SSE 断点续读、测试退出码及验证证据。本机执行器使用原会话续改。脚本只提交合成资料。成功的合成项目会归档，失败的项目保留以便从任务详情定位，临时模板会在运行结束后删除。可用 `--port`、`--codex` 和 `--cursor` 指定非默认实例或引擎配置 ID。

服务重启中的恢复是单独的验收场景。需要由操作人使用隔离测试项目，在任务运行且有排队补充时重启服务，回到任务详情确认现场、未发送的补充和未确认送达的记录，再尝试续接或交接。发布检查脚本连接现有进程，不触发重启。

### 发布基线与现场验收

使用同一台机器、同一个已完成的长任务 ID 和同一个大型工作区复跑以下步骤。记录版本、样本数和脚本输出，便于和前一版比较。

1. 用户启动待发布服务后，运行上面的真实执行器回归脚本。
2. 运行基线脚本。将示例里的任务 ID 和目录替换为真实样本。

```sh
node scripts/release-baseline.ts --run TASK_ID --workspace "/path/to/workspace" --samples 3 --browser
```

`--run` 对服务所用数据库作只读查询，记录历史事件量、详情摘要体积、概览回放条数和当前轮事件量。`--browser` 需要服务已加载按需读取接口，会用独立 Chromium 页面测量从导航开始到「变更与验证」可见的耗时。`--workspace` 只读工作区，记录建立快照、复用快照核对所花的时间和期间的变更数。工作区扫描期间有改动时，先记录变更数，性能对比使用稳定工作区的结果。

每次运行都会用临时数据库测量备份和恢复，其中包含合成任务历史及加密凭据样本。输出包含每项的中位数、最大值、样本数和样本规模。仅运行恢复基线时可直接执行 `node scripts/release-baseline.ts`。

3. 在隔离项目发起一条只读长任务，执行中提交一条「下一轮处理」消息，确认它仍在队列。由操作人重启服务，再打开同一任务，核对中断阶段、已保存的文件和测试证据、未发送的补充。若有「结果待确认」的消息，先回看原会话。继续原会话或用交接开启新会话后，确认保留的补充可手动加入目标。
4. 在「存储 → 存储管理」对隔离数据执行一次「创建备份」和「准备恢复副本」。核对新目录、项目和任务数量，使用恢复副本的偏好文件启动时检查项目、历史及模板。保留原数据目录，以便恢复演练结束后切回。

首次记录以结果为基线。后续若首开、核对或恢复耗时变慢，先用相同任务、文件范围和样本规模复测，再定位具体环节。

## HTTP 接口

界面通过同源 `/api` 调用本机服务。下表列出常用路由，完整处理逻辑和请求校验见[服务端路由](../server/http/api.ts)及[共享校验规则](../shared/schemas.ts)。

| 方法与路径 | 用途 |
| --- | --- |
| `GET /api/ping`、`GET /api/catalog` | 检查服务，或读取项目、迭代、要素、执行器与模板等目录数据，包含本机技能和扫描源状态 |
| `GET /api/skills?projectId=…`、`POST /api/skills/refresh` | 扫描项目和用户级技能及手动登记目录，返回技能与扫描源状态；刷新会清空解析缓存后重新扫描 |
| `PUT /api/skills/:id`、`GET /api/skills/:id/content`、`POST /api/skills/:id/open`、`GET/POST /api/skills/sources`、`PUT/DELETE /api/skills/sources/:id` | 启停单个技能；按需读取技能文件全文供管理页预览；用本机系统默认应用打开技能文件；读取或登记手动扫描目录（绝对路径，可选关联项目），停用、启用或移除手动目录并立即返回最新扫描结果 |
| `GET /api/directories?path=&files=1` | 浏览目录，可包含文件 |
| `POST /api/config/accounts`、`PUT /api/config/accounts/:id` | 表单登录使用 `type=form`、`credentialSource=saved`、`username` 和 `webLogin`（target 必填，login、submit、marker 可省略或留空自动识别）。首次或更改绑定时传入 password，仅写。绑定 URL 要素的 value 必须等于 target。`webLogin.detailPath` 可选，如 `/items/`。本机浏览器登录使用 `type=browser` 与同样的 `webLogin`，另可带受限声明式 `webLogin.rules`（`usernameField`、`passwordField`、`submitText`、`contentSelector`）；默认生产实例拒绝并返回 `web_login_disabled`，显式合成准入的隔离测试实例仅接受 `.test` 主机。活动尝试的资料入口接受正文中返回的 `resource:<id>:detail:<ref>`。响应 `access` 记录方式、来源、抓取时间和分页，系统事件 `resource_access` 记录登录尝试和读取结果。`basis` 为 `explicit`、`matched` 或 `on-demand`，仅说明资料选择依据。新请求的 `cacheMiss` 为 `empty`、`expired`、`changed` 或 `policy`，成功响应的 `storage` 表示是否允许复用。旧事件可缺省这些字段。 |
| `GET /api/web-login/capability` | 返回本机浏览器登录准入状态（默认 `mode=off`）、Windows Chrome/Edge 发现路径与可用性、缺失提示及人工验证等待上限。不返回任何测试策略例外。 |
| `POST /api/accounts/:id/test-login` | 对已保存的本机浏览器账户显式测试登录。仅合成准入环境可用，使用独立临时浏览器上下文并在结束后销毁会话；不授权任务、不返回正文或凭据，成功返回 `{ ok, elapsedMs, target }`，失败返回编码错误（如 `web_login_auth`、`web_login_verification_timeout`）。 |
| `GET /api/web-login/verifications`、`POST /api/web-login/verifications/:id/(continue|cancel)` | 管理会话可列出当前等待人工验证的浏览器会话（仅状态、来源、目标路径、过期时间与要素/账户标识，不含凭据或画面），并请求继续或取消。超时、取消、撤权、改绑、阶段结束或服务退出后记录移除且上下文销毁。 |
| `GET /api/runs/:id/context/...` | 任务时间线在人工验证期间追加 `web_login_verification` 系统事件（`waiting`、`resumed`、`cancelled`、`timeout`、`failed`），不记录正文、凭据或验证输入；浏览器资源读取请求在验证等待期间可延长至等待上限加缓冲，超过上限、资源变更或取消即失败且不交付旧结果。 |
| `POST /api/config/:kind`、`PUT/DELETE /api/config/:kind/:id` | 新建、编辑或删除项目、迭代、要素、账户、引擎、模板等配置 |
| `POST /api/resource-health/:id` | 按已保存配置检查本地路径或试读启用正文读取的网页，只返回 `available`；失败时附带安全错误详情。浏览器账户使用独立临时会话，人工验证可等待至配置上限并在超时/取消时销毁。归档和仅链接资料不可试读 |
| `PUT /api/task-quality/strategy` | 传入 `projectId`、`mode`（`adaptive` 或 `baseline`）和当前 `revision`，切换整个项目的学习排序。修订号冲突返回 409 |
| `GET /api/task-quality?projectId=…&iterationId=…` | 最近 100 条已结束记录的质量与离线回放统计。`strategy` 包含项目设置、趋势、分组和实际排序对比；`reuse` 给出重复补充、仅目标完成、关联资料复用、送达未通过、纠正复验、准备成本与维护成本未知项，并标明分子、分母、来源和未知数；`repeatedSupplement` 按任务链首次实际执行开始时（根任务首次尝试）的经验修订历史计算，仅使用该首次尝试的知识送达快照；重试或续改送达不追溯，缺少实际启动时间的旧记录计入未知（`task_execution_start_not_recorded`），送达但无明确验收失败证据保守归为已知遗漏。含 `basis`、分类计数、控制消息排除、相似候选与可靠匹配、历史不足未知。可省略迭代 ID，`observed` 为有发送、继承或成功查阅记录的要素 ID |
| `PATCH /api/config/projects/:id`、`PATCH /api/config/iterations/:id` | 更新项目或迭代的归档等状态 |
| `DELETE /api/config/projects/:id` | 永久删除已归档项目及其关联数据。JSON 请求传入准确的 `name` 和当前 `archivedAt` 用于确认 |
| `GET /api/config/plan-items`、`GET /api/config/plan-day-marks` | 读取计划项和日期标记 |
| `PUT /api/workspaces/:id/automatic` | enabled 控制项目接入；仅显式传 enabled、install 均为 true 时合并用户级配置。pending 表示待安装，issue 表示异常。 |
| `GET/PUT /api/workspaces/:id`、`POST/DELETE /api/workspaces/:id/connection` | 读取或保存共享设置，生成或撤销手动 MCP 连接；读取含 `diagnostics` 本机检查结果，`POST /api/workspaces/:id/check` 可重新检查，外部客户端始终标记未验证 |
| `GET /api/engines/:id/health?projectId=…` | 检查本机引擎连接，`projectId` 可选 |
| `GET /api/workspace-usage`、`PUT /api/workspace-usage`、`POST /api/workspace-usage/clear` | 本机 MCP 使用统计（`range=today|7d|30d`，可选 `projectId`）、记录设置（默认开启、默认保留 30 天）和二次确认清空；只统计普通工具调用，钩子与鉴权失败分开 |
| `GET /api/knowledge-suggestions`、`GET /api/runs/:id/knowledge-suggestions`、`POST /api/knowledge-suggestions/action` | 本机计算重复补充/同类要求复用建议，返回内容类型、适用范围、来源/当前/目标迭代、生命周期与已有知识修订。动作区分保存项目、保存至迭代、复制到当前/其他迭代（需 `scopeConfirmed`）、更新已有（需 `expectedRevision` 等预期版本字段）、仅本次、忽略；更新已有仅允许相同适用范围和知识类别（业务事实与 active 知识隔离），不兼容返回结构化 `knowledge_update_incompatible` 且原知识保持不变，可另存为对应范围的新知识，业务事实仍待确认；版本冲突返回结构化 `knowledge_version_conflict` 和最新内容参数；不调用外部模型，不保存正文副本 |
| `GET /api/knowledge-maintenance`、`POST /api/knowledge-maintenance/ignore` | 按影响排序的本地资源/记忆/资料维护建议及忽略决策，支持 `limit`（默认 40、上限 100）和 `offset` 分页并返回 `total`、`hasMore`、`nextOffset`；范围统一项目通用/当前迭代，分组聚合高度相似或冲突记忆并保留成员数、证据摘要和全部成员 ID；忽略指纹包含证据快照，证据变化才重新出现 |
| `GET /api/workspace-calls` | 本机 MCP 调用记录分页，支持 `projectId`、`directory`、`tool`、`outcome`、`source`、`callType`、`from`、`to`、`cursor` 与 `limit`（最多 100）；不返回搜索原文、正文、凭据或原始错误 |
| `GET /api/engines/:id/mcp` | 读取当前数据目录下该引擎的最近检查记录。匹配引擎配置、实际 CLI、身份环境、项目和实际目录，不启动 MCP 查询。服务重启后清空。 |
| `POST /api/engines/:id/mcp` | 按引擎能力查询，目前接入 Cursor、Codex 和 Claude Code。提交 `{ projectId }`，空字符串表示工作台目录。项目传 `checkTrust: true` 时另做无授权的目录检查。返回 `servers`、`checkedAt`、`scope` 及可选的 `trust`（独立状态、时间、证据或错误）。`failed` 或 `incomplete` 时不能推断缺失服务未配置。仅对 `authorization: automatic` 的待授权服务提交 `login: { server, directory, scope }`；`directory` 必须是最近检查返回的实际目录（链接路径、大小写差异按实际目录核对），旧版 Cursor 请求可省略 scope，Codex 授权必须携带最近返回的 scope。目录、项目、引擎配置或身份环境变化后旧 scope 返回 409。服务端复核范围、重新列举、授权后复查。断开请求取消检查。 |
| Claude Code MCP | 默认仅运行 CLI 检查。`claude.cli` 和 `claude.acp` 分别标记检查进度与降级原因。`trust.state` 与 `trust.approvalPending` 独立。单目录确认后可带最近的 `scope` 作为 `compareScope`，服务端复核范围并重查 CLI。未信任、待批准、检查不完整或适配器版本未验证时不建会话。核对成功后 `servers` 包含两侧并集，`status` 默认来自 CLI，`acpOnly` 表示仅 ACP 列出，`acpStatus` 和 `tools` 来自临时会话。只支持通过原生 `/mcp` 手动登录。 |
| Codex MCP 返回字段 | `inventory` 区分 thread、global、unknown 和 unsupported。`trust.projectConfig` 区分 loaded、skipped 和 unknown。服务的 `auth`、`tools` 和 `status` 分别表示认证、可见工具数量和运行状态。`listError` 表示查询出错，`loginIssue` 标记授权或重载异常。临时连接完成 OAuth 后重新建立探测线程，其他同一配置环境下的同名服务可能标为 `recheck`。不向页面返回授权链接、工具内容或原始协议错误。 |
| `GET/POST /api/model-apis`、`PUT/DELETE /api/model-apis/:id` | 管理厂商 API 配置 |
| `POST /api/model-apis/:id/health` | 检查厂商 API Key 和模型 |
| `GET/PUT /api/preferences`、`GET/PUT/POST /api/prompt-optimizer` | 读取或更新偏好，管理提示词优化和生成优化稿 |
| `GET /api/todos`、`POST /api/todos` | 读取本仓库 docs 待办清单和活动数据目录 `todos.json` 中的手工待办，或新增一条手工待办（标题 1–200 字符）。独立页面入口为 `GET /todos`，需要有效管理会话 |
| `PATCH /api/todos/:id`、`DELETE /api/todos/:id` | 修改手工待办标题或删除手工待办；条目不存在返回 404 |
| `POST /api/runs/:id/review/:itemId` | 保存逐项验收。验收项可在创建时用 `resourceId` 关联同范围要素。未通过时可传 `cause`，除新增需求外可附带 `correction` 写入待确认经验；响应附带 `reviewCorrection` 回执（`created`、`reviewItemId` 与精确匹配的条目定位） |
| `GET /api/runs/:id/review-experiences?item=:itemId` | 返回当前任务该验收项来源的经验候选定位、状态、修订和文本；未匹配的来源不返回 |
| `PUT /api/experiences/:id` | 按修订号审核或编辑经验，支持可选的 `module`、`stageName`、`trigger` 和 `exclude` 条件 |
| `POST /api/experiences/:id/merge` | 传入 `revision`、`otherId`、`otherRevision` 和 `text`，合并同范围相似经验，保留来源并停用第二条 |
| `POST /api/experiences/:id/fact` | 传入 `revision`、`name`、`text` 和可选的 `factKey`，将待确认业务事实转为同范围待确认要素，默认排除厂商 API |
| `GET /api/experiences`、`GET /api/experiences/pending-count` | 读取记忆库，或读取待确认记忆数量，用于侧栏菜单标识 |
| `POST /api/experiences/remember` | 手动添加项目记忆，或按来源任务、轮次和消息字段记录目标、结果或补充消息（`field` 为 `input`、`reply` 或 `supplement`，补充消息可带 `supplement` 序号）。返回 `status`、真实条目定位 `entry` 和来源 `source`。业务事实待确认，其他类型确认后启用；相同范围与正文返回 409，精确匹配时附带 `existing` 定位与 `matchedSource`（是否同一任务来源或手工项目来源） |
| `GET/POST /api/runs`、`GET/PUT /api/runs/:id` | 列出、新建或保存任务，读取详情时已归档任务返回恢复所需概要。直接任务传入 `readOnly: true` 可启用只读并行，无法确认本机只读沙箱时预检返回警告，仍可执行。只读任务不支持流水线或自动验收。传入可选的 `strongIsolation: true` 显式要求操作系统级强隔离：当前没有执行器提供该能力，任务可保存待开始，但新建启动、开始、续改继承、重试与执行均以 409 `strong_isolation_unavailable` 阻止，预检列入 blockers；默认关闭，普通任务不受影响 |
| `DELETE /api/runs/:id` | 删除尚未开始的任务（JSON 传当前 `revision`），或删除已归档会话（JSON 传 `archivedAt`；批量时用 `DELETE /api/runs` 与 `runs` 数组） |
| `GET /api/runs/page`、`GET /api/runs/:id/related` | 分页读取任务记录和当前续改链 |
| `GET /api/runs/recent-groups?projectId=…&iterationId=…&limit=…` | 按会话读取项目或迭代的最近任务。每组返回会话来源、范围内的最近任务和分支数。迭代可省略，默认返回 5 组 |
| `GET /api/runs/recent-groups?scope=overview&limit=5` | 一次读取所有未归档项目的近期任务，按项目 ID 分组，返回任务标题和最新一轮 ID。每个项目默认 5 条，最多 30 条 |
| `GET /api/plans/calendar?startDate=…&endDate=…` | 一次读取日期范围内的手动计划、迭代排期、项目直属任务、日期标记和涉及的同日排序 |
| `GET /api/plans/task-candidates?projectId=…` | 分页读取尚未排期的项目直属任务原始会话，支持 `query` 和 `cursor` |
| `POST /api/plans/tasks/:id`、`POST /api/plans/iterations/:id` | 为未排期对象首次写入排期。传入项目 ID、起止日期、排期状态及可选备注。对象已有排期时返回 409 |
| `PATCH /api/plans/tasks/:id/status`、`PATCH /api/plans/iterations/:id/status` | 修改项目直属任务或迭代状态，不要求排期。传入 `{ status, expected }`，状态可为 `planned`、`in-progress`、`done`。当前状态与预期不符时返回 409 |
| `POST /api/plans/order` | 按 `{ date, ids }` 保存同一开始日期的混合顺序，返回合并后的顺序。未参与的同日条目保留位置 |
| `POST /api/config/plan-items/reorder` | 兼容旧手动排序。传入该日所有手动计划 ID，返回按新顺序排列的手动计划。计划集合已变化时返回 409 |
| `GET /api/runs/:id/context-difference` | 查看待开始任务的资料差异：区分新增、移除、明确替代、作用范围变化和更新；移除来源不返回名称与正文；在线或文件正文不可比时返回 `partial`，旧记录缺少快照字段返回 `incomplete`；差异项带结构化 `subject` 和替代来源 `replaced`，供界面按语言显示 |
| `GET /api/runs/:id/session-context-usage` | 读取续接会话最近上报的上下文用量，缺少上报时按已记录历史估算 |
| `GET /api/runs/:id/context/:entryId?stage=N` | 按需读取上下文条目全文，`stage` 从 0 开始 |
| `GET/PUT /api/runs/:id/prompt?stage=N` | 预览、保存或恢复自动生成的阶段提示词 |
| `POST /api/runs/:id/optimize-prompt?stage=N` | 为当前提示词正文生成优化建议 |
| `POST /api/runs/:id/{start,advance,stop,retry,archive,unarchive,approval,followup}` | 开始、放行、停止、重试、归档、恢复、切换授权模式或追加消息 |
| `GET /api/workspace-status` | `executionReviews.data` 为当前可见的复查引用列表，含 id、turn、reviewId、title。SSE 主题 `executionReviews` 仅通知失效，不发送工具内容。 |
| `GET / PUT /api/runs/:id/execution-observation` | 管理会话读取当前执行聚合，无活动观察返回 `null`。PUT `{turn, enabled}` 切换本次观察，或 `{turn, dismiss: reviewId}` 忽略本轮。过期轮次返回 409，不发送消息。 |
| `POST /api/runs/:id/stop` 与 `POST /api/runs/:id/retry` | 从提醒停止时附带 `reviewId`，已失效拒绝。Agent 阶段的重试、交接重试与继续均允许可选 `guidance: {message, stage, attempt, revision}`，校验原尝试，附加消息与现有引导同长度上限，仅在本次尝试首次输入时发送。 |
| `POST /api/runs/:id/run-now` | 排队任务先提交 `{}`。有目录冲突时返回 `conflicts` 和 `confirmation`，用户确认后回传 `{ confirmation }`。冲突变更时重新确认，成功返回 `run`，同一会话占用时返回 409。可能写入的任务重叠执行时，在各自的尝试中记录 `parallelRunIds`，工作区差异的自动验收记为 `unchecked` |
| `POST /api/runs/:id/interactions/:requestId` | 回复审批、提问或表单请求 |
| `GET /api/runs/:id/events` | 订阅任务 SSE 事件流 |

### SSE 与请求限制

SSE 使用事件的 `seq` 作为事件 ID。断线重连时携带 `Last-Event-ID` 请求头或 `after` 查询参数，服务会从指定序号之后补发已保存的事件。待发送缓冲超过 4 MiB 时，服务会关闭当前连接。

服务校验 `Host`、`Origin` 和 `Sec-Fetch-Site`。常规 JSON 请求体上限为 2 MB，新建和编辑任务的请求会另计内联图片额度。构建模式启用 CSP 等响应头，限制可载入资源和嵌入页面的来源。[服务端实现](../server/index.ts) · [图片额度](../shared/goal-images.ts)

## 迭代协作

本机 GET /api/collaboration/source?taskId=… 回查来源，POST /api/collaboration/linkTask 传 requestId 和 taskId，限定同项目、同迭代。POST /api/collaboration/progress 传 requestId，支持 start、update、deliver、close。协作者仅能在本人请求上 POST /collab-api/requests/:id/progress，支持 feedback、complete。两端传 revision、operation（本次操作 UUID）、action、note，可选 instructions、links、attachments（每项含 base64 data）。重复操作按原操作去重，过期修订返回 409。列表 phase 与原始 status 独立，round 为交付轮次，详情 events 提供处理记录。

本机 GET snapshot 传 requestId，GET candidates 另传 task（标题或 ID）、offset，每页 50 条。POST /api/runs 可传 collaborationSource {id,revision} 同事务关联并保护反馈输入。交付 source {id,stage,attempt} 仅内部可见，阶段从 0 开始，执行次数从 1 开始。同一操作内容变化返回 409。新请求可传 previousId 引用本人同迭代结束请求。

本机 status 按 iterationId 限定范围。view=summary 仅取计数与状态，view=list 返回待处理、待补充和已处理摘要（page=0 最近 5 条，后续每页 25 条），view=detail 携带 requestId 获取单条版本和 taskMissing。settings=1 附带协作者。省略 view 保留原接口。HTTPS GET /check 提供无身份连接检查。协作者页面请求附带 X-Collab-Identity，身份变化返回 409。

仅本机 · GET /api/collaboration/status?iterationId=… · POST /api/collaboration/{start,stop,autoStart,open,close,invite,revoke,disable,enable,delete,preview,commit,needs_info,rejected}. `status` 另返回 `autoStart`（重启后自动开启勾选）、`autoStartError`（自动开启失败原因，为空表示无错误）和 `lastConfig`（最近保存的 `{host,port,dns}`）；`autoStart` 传 `{enabled,host?,port?,dns?}`，`enabled` 为 true 时须同时提供有效的 `host`、`port`（1024-65535）和 `dns`（可空串）。预览凭证十分钟过期。delete 对无请求和附件的协作者彻底删除，返回 `{deleted:"removed"}`；对已停用且有提交的协作者匿名化，返回 `{deleted:"anonymized"}`；有提交但未停用时返回 409 `guest_active`。

HTTPS · GET /collab-api/session · POST /collab-api/invitation/:token/redeem · GET/POST /collab-api/iterations/:id/requests · POST /collab-api/requests/:id/{version,withdraw} · GET /collab-api/attachments/:id · X-Collab-CSRF.

本机协作接口前缀 /api/collaboration/

- GET pending 按请求列出未归档项目与迭代中的待处理请求（请求 ID、项目、迭代、标题、当前版本、协作者称呼及更新时间），按更新时间倒序。GET storage 返回字节用量、配额、留存天数、下一批请求及确认令牌。
- POST limits 接收 global、guest（MiB）和 days（整天）。POST cleanup 使用最新 token，事务内复核引用，每批最多 100 件。POST renew 为本地 CA 重新签发服务证书。
- POST preview 支持 elements 数组和可选 task，含 templateId、ranges、offsets、instructions、skills、args、excludeNew 序号。delivery 分开展示阶段选中、追加和发送方式。POST commit 重新核对版本、配置和技能内容。

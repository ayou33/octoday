# T01 第四批必修项独立复核（2026-12-30 20:09 快照，20:17 更新）

> 本文保留当时的验证依据。当前结论见[最终验收](formal-acceptance.md)与[分批结项记录](../../docs/system-optimization/README.md#dispatch)，历史派工和临时建议已不再执行。

- 复核人：Agent D（独立复核，只读，不修改实现文件、package.json、文档或测试）
- 复核时点：2026-12-30 20:10（本地时间）。A/B 在 20:04–20:09 仍在写入，本次以 20:09:52 后磁盘稳定版本为准（20:08 后仅 `browser-tests.ts` 有约 247 字节增量，已重新核对其关键约束与 B1–B4 结论未变）：
  - `scripts/browser-tests.ts` 20:09:52 / 45,719 字节（此前 20:06:13 / 45,472 已核对）
  - `scripts/browser-tests-core.ts` 20:06:13 / 68,374 字节
  - `scripts/browser-test-verify.ts` 20:05:37 / 89,012 字节
  - `tests/browser-test-cli.test.ts` 20:08:32（新增）
  - `tests/browser-test-report.test.ts` 20:08:39
  - `tests/browser-test-runner.test.ts` 20:05:43
  - `package.json` 17:33:39（仍是旧命令）；`docs/development.md` 19:58:01；`docs/system-optimization/README.md` 19:58:01
  - `tests/browser/knowledge-reuse.spec.ts` 与 HEAD 无差异（C 尚未落盘修复）
- 方法：只读代码审查、`git diff`/行号核对、测试用例静态核对；**未运行任何测试或浏览器**，避免与主 Agent 排他性能测试冲突。A/B 新增测试未由我执行，需主 Agent 统一跑通；C 的弱网用例仍待其证据与修复。
- 未提交/未推送；未改动除本文件及 `batch5-analysis.md` 外的内容。

## 1. 结论

**当前快照仍不具备宣布 T01 完成的条件。** 主要执行器/校验器修复（正式与诊断语义、基线预检、报告与 manifest 一致性、串行组、并发上限、命令级回归测试）已基本到位；但共享命令入口、独立校验器的基线串行约束、`run_summary` 缺失校验以及弱网用例故障尚未关闭（见第 3 节）。完成这些后，仍需主 Agent 重新固定代码/构建并跑至少三组交替串行与双分片全量对照。

### 已核对通过的修复（当前快照）

1. **正式 / 诊断入口与基线校验**
   - `scripts/browser-tests-core.ts:201-209`：非 serial 模式默认属于正式等价验收，缺少 `--baseline` 直接 `UsageError`；`--diagnostic` 显式放行诊断。
   - `scripts/browser-tests.ts:344-400` 附近：正式运行前 `validateBaseline` 预检；`scripts/browser-tests-core.ts:1139-1479` 校验基线 manifest：目录存在、不与本次运行目录重叠、runId 独立、非 diagnostic、mode=serial、shardCount=1、complete=true、status=passed、exitCode=0、无中断、errors 空、cleanup 通过、分片状态/退出码/清理、文件集合与哈希、fileSetSha256 重算、productDigest/node/platform/arch 及 browser 等环境、run_start.productDigest、报告用例全通过（拒绝 fail/skip/todo/cancelled/timeout）、file_complete/file_summary/run_complete/files/counts 一致。
   - `scripts/browser-tests.ts`：运行前输出验收模式、调度权重来源；manifest 记录 `acceptance`（mode/formalEquivalence/baselineComparison/note/baseline）与 `durations`（kind/source/error/matched/unknown/strategy/fallback）；诊断模式即使通过也明确输出“诊断模式（非正式等价验收）”，正式模式输出“正式等价验收”；缺少校验脚本时正式/带基线诊断直接失败。
   - 历史耗时仅作调度：`scripts/browser-tests.ts` `loadSchedulingDurations` 对缺失/损坏/无匹配来源仅告警并回退均衡分配，不改变基线等价校验结论；`--durations` 显式优先，未提供时从基线派生。
2. **串行组、并发上限与命令级回归**
   - `scripts/browser-tests-serial-groups.json` 存在两组（collaboration 双文件、pipeline/run-exec-meta）；`planShards` 按组整体分配；`scripts/browser-tests.ts` 拒绝“已加载非空串行组且 `--concurrency-in-shard > 1`”（退出码 2）。
   - `parseCli` 保持硬上限 4、本机资源上限、`maxParallel` 与 `concurrencyInShard` 约束；分片并发调度 `floor(maxParallel/concurrencyInShard)`。
   - **新增命令级测试** `tests/browser-test-cli.test.ts`（7 项，独立临时目录复制脚本与测试夹具，真实启动 runner/verify）：正式缺基线失败、诊断无基线成功且 manifest 标记非正式、正式分片等价通过且耗时来源=baseline、基线拒绝矩阵（缺失/诊断/跳过/失败/非串行/不完整/环境/哈希/同 runId/目录重叠）、耗时来源仅调度、校验失败退出 3、串行组固定同片与片内并发冲突、`max-parallel` 实际并发上限。
3. **报告器 / 校验器一致性**
   - `scripts/browser-test-verify.ts:830-843`：`run_complete.success` 缺失、非布尔、`false` 均报错（`run_complete_missing_success`/`run_complete_invalid_success`/`run_complete_failed`）；`truncated`、未匹配声明警告、`complete!==true` 拒绝。
   - `run_summary`（若存在）校验布尔 success、拒绝 success=false、拒绝缺失 counts 及与逐例统计不一致的字段（`scripts/browser-test-verify.ts:913-944`）。
   - `run_start` 的 productDigest、root、node/platform/arch 与 manifest 交叉校验（`~880-912`）；重复 file_start/file_complete/file_summary、缺失 file_summary（含失败文件）、file_complete.passed/outcome 矛盾、file_summary.success 矛盾、run_complete.files 缺失/为空/重复/与分片或 file_complete 不一致均拒绝。
   - `inspectRun` 校验 manifest 缺失 complete、status 缺失/失败/未知、exitCode 缺失/非 0、verify 失败/退出码、errors 非空、interruptedBy、cleanup/cleanups 缺失、分片 total/status/cleanup、报告额外文件等。
   - 正式运行（带基线或 `--formal`）跳过/待办拒绝；基线含失败、跳过、待办、取消、超时、不完整或结构错误均 `baseline_not_green`；`--formal` 无基线退出 2；诊断与正式输出 `verdict`/`equivalent`/`comparison` 区分。
   - `validateBaseline` 的新增测试；`tests/browser-test-report.test.ts` 新增 run_complete.success=false（单测与带基线）、缺失/非布尔、run_summary 失败/矛盾、manifest 状态矩阵、报告 root/环境、动态用例 4→2 缺失 `missing_case`、嵌套替换、正式跳过/待办、基线不完整/不跳过、真实报告器兼容等；脱敏用例保留（JSON 引号键、API key、24 位配对码、堆栈不截断）。
4. **N01 与隔离**
   - `tests/support.ts` 仍默认 silent、先清理再写入校验后的通知变量；`buildChildEnv` 删除继承通知变量并强制 silent（`scripts/browser-tests-core.ts` `NOTIFICATION_ENV_KEYS`/`buildChildEnv`）；CLI 测试夹具的 spec 直接断言子进程收到 silent 与 `OCTODAY_DISABLE_COLLAB_NOTICES=1`；未见任何测试会设置 real。静态核对未发现真实系统通知触发路径。

## 2. 仍存在的阻断 / 必须修复问题

### B1（必须修复，主 Agent 共享文件）`package.json` 与开发文档命令已与 runner 新语义不兼容

- 位置：`package.json:24-26`；`docs/development.md:42-44`；`docs/system-optimization/README.md` 第 67-74 行仍为 T01 修复前状态。
- 现在 `parseCli`（`scripts/browser-tests-core.ts:201-209`）对非 serial 模式无 `--baseline`/`--diagnostic` 直接抛 `UsageError`。因此：
  - `pnpm test:browser:parallel`（`--mode shard --shards 2 --strategy duration --max-parallel 2`）退出码 2；
  - `pnpm test:browser:shard` 同样退出码 2；
  - `pnpm test:browser:concurrency`（`--mode concurrency --concurrency 2`）退出码 2。
- `docs/development.md:43` 仍写“`test:browser:parallel` 两片运行…默认没有历史权重和外部基线，只做本轮内部校验”，未说明 `--diagnostic`，也没有正式等价入口用法；`test:browser:shard` 与 `test:browser:parallel` 完全相同且无定位说明。
- 复现：`node scripts/browser-tests.ts --mode shard --shards 2 --strategy duration --max-parallel 2 --dry-run`（退出 2，提示缺 `--baseline`）或 `pnpm test:browser:parallel`（退出 2）。
- 期望：主 Agent 更新共享命令并统一文档：
  - 保留 `pnpm test:browser` 与 `pnpm test:browser:serial` 为正式串行基准；
  - 诊断入口显式带 `--diagnostic`（如 `test:browser:diagnostic` / `test:browser:parallel:diagnostic`），或为正式分片入口要求调用者传入 `-- --baseline <runDir>`；
  - 删除或重命名重复的 `test:browser:shard`，明确 `test:browser:concurrency` 仅诊断或仅显式基线；
  - 同步 `docs/development.md` 与 README 第 4 批记录，并补一条对 `package.json` 脚本参数与车 runner 语义一致性的守卫/命令级断言，避免再次失配。

### B2（必须修复）独立校验器 `--baseline` 未强制基线为串行且拒绝诊断基线

- 位置：`scripts/browser-test-verify.ts:1676-1741`（`verifyRun`）、`:1475-1555`（`compareManifests`）。
- `validateBaseline` 只在 runner 预检中执行；直接运行 `node scripts/browser-test-verify.ts --run <run> --baseline <baseline> --json`（或 `pnpm test:browser:verify --run ... --baseline ...`）时，校验器只检查基线报告结构/绿色/环境/哈希/逐例等价，**没有校验 `baseline.manifest.mode === 'serial'`、`shardCount === 1`，也没有拒绝 `acceptance.mode === 'diagnostic'` 的基线**，却输出 `comparison=formal`、`equivalent=true`、命令行“等价通过（正式验收）”。
- 复现（无需浏览器，夹具即可）：用 `tests/browser-test-report.test.ts` 的 `buildRun` 构造 mode=`shard` 或 `acceptance.mode=diagnostic` 的绿色基线，与等价 shard 当前运行执行 `verifyRun`/CLI，退出码 0 且 `equivalent=true`；而 runner 预检会以 `baseline_not_serial`/`baseline_diagnostic` 拒绝。两个入口语义不一致，违背“正式验收必须使用可信、独立、同输入的成功串行基线”。
- 期望：在 `verifyRun`（或 `compareManifests`）增加与 runner 预检等价的基线约束：baseline `mode === 'serial'`、`shardCount === 1`、`acceptance.mode !== 'diagnostic'`（旧 manifest 无 acceptance 时按非诊断处理）、baseline 目录不与 run 目录重叠；并补校验器单测。`tests/browser-test-cli.test.ts` 目前只测 runner，不测独立校验器直接调用。

### B3（必须修复）`run_summary` 缺失与 `run_complete.runSummary` 未核对

- 位置：`scripts/browser-test-verify.ts:913-944`、`:828`、`:1260-1340`；`scripts/browser-test-reporter.ts:434-451,535-546`。
- 当前校验器只在 `data.runSummaries` 存在时验证；**完全删除 shard 报告的 `run_summary`（或只保留 run_complete 且去掉其 `runSummary`）仍可能退出 0**，也不比对 `run_complete.runSummary` 与独立 `run_summary` 记录。实际报告器每个 shard 都输出 `run_summary`（顶层 `test:summary`），并把它复制进 `run_complete.runSummary`。
- README 必修二要求“核对运行摘要、清单、退出码及逐例结果；报告器声明失败、关键字段缺失或相互矛盾均须非零退出”。`run_summary` 是运行摘要关键记录，缺失或嵌套副本矛盾应拒绝（或至少主 Agent 明确登记为非阻断并说明原因；从独立校验可信度看建议拒绝）。
- 期望：要求每片至少一条 `run_summary`，拒绝多条相互矛盾/重复的摘要，校验 `run_complete.runSummary` 与独立记录一致；同步更新测试夹具（`buildRun` 需写入等价 run_summary）或明确仅对真实报告器格式强制。`tests/browser-test-report.test.ts` 目前只覆盖“存在但失败/缺字段/计数矛盾”，未覆盖“缺失 run_summary”和“run_complete.runSummary 矛盾”。

### B4（必须修复）正式 `concurrency` 模式绕过串行组约束

- 位置：`scripts/browser-tests-core.ts:201-209`（只要求 baseline，不区分模式）；`scripts/browser-tests.ts` 调度无 `--serial-groups`（parseCli 明确拒绝 serial-groups 用于 concurrency）；`helpText` 仅文案警告“存在竞争风险”。
- 当前 `node scripts/browser-tests.ts --mode concurrency --concurrency 2 --baseline <serial基线>` 可运行并记录 `acceptance.mode=formal, formalEquivalence=true`，但共享 `collaboration*.spec.ts`（端口 TOCTOU）与 `pipeline.spec.ts`/`run-exec-meta.spec.ts`（OS 剪贴板）可能同进程并发，违反“保留共享资源串行组”。虽然包装命令当前因 B1 失败，直接 CLI 仍可进入正式结论。
- 期望：正式等价验收只允许能执行串行组约束的 shard 模式（或至少 `--mode concurrency` 仅允许 `--diagnostic`；确需对照须显式诊断并在文档说明无串行组）。补 `parseCli`/CLI 回归。

### B5（C 未完成）弱网重试双击用例仍与 HEAD 相同

- `git diff --quiet -- tests/browser/knowledge-reuse.spec.ts` 退出 0（无改动）；`tests/browser/knowledge-reuse.spec.ts:186-232` 仍为原用例：`page.setDefaultTimeout(8_000)`，第一次 POST 503，`start.dblclick()` 后直接 `waitForURL(/#\/runs\/[0-9a-f-]+/)`，随后才断言 `posts===2`，无 POST/任务数/路由失败诊断。
- 我的只读核对：`EditForm`（`src/components/ui.tsx:234-265`）有 `busy` 锁与禁用按钮，`TaskDialog.submit`（`src/tasks/TaskDialog.tsx:198-228`）POST 成功后 `draft.finish()` → `onStart(result)`；服务端 `workflow.dispatch`（`server/run/workflow.ts:375-465`）保存后 `pump()` 立即返回；静态上未发现必然死锁，但仍不能判断失败究竟来自双击两次提交/锁失效、请求失败（路由 350ms 延迟与 503/错误状态）、`onStart` 未触发还是等待条件；**必须由 C 用实际 POST 列表、Run 实际数量、请求体/响应、错误文本与 hash/路由时间线证据定位**。
- 禁止以调大 8s 超时、删除 `posts===2`/断言、强制重试或跳过用例处理；保留首跑失败记录，修复后单列复跑，不得覆盖首次失败。当前快照若以此用例作为串行基线，串行基线不是全绿，不能作为正式基线（`validateBaseline` 会拒绝，符合要求）。

## 3. 非阻断观察项（记录，不扩大范围）

1. **基线比较中的浏览器版本**：`detectBrowser()`（`scripts/browser-tests.ts:79-98`）在 Windows 标准安装路径下仍得到 `version: null`；基线与当前均缺该字段时 `validateBaseline`/`compareManifests` 跳过比较，无法自动防止浏览器升级。README 已列为非阻断“另查安装文件核实版本”；正式对照前后应由主 Agent 记录实际浏览器版本。
2. **Windows 孤儿进程扫描**：`scanOrphanProcesses`（`scripts/browser-tests.ts:197-267`）在 Windows 仅按开始时间与 `node server/index.ts`/`playwright --headless` 命令行匹配，不按 `OCTODAY_TEST_RUN_ID` 过滤；若全量对照同时有其他 Agent 启动测试服务/浏览器，会产生误报并导致 `orphan-processes` 阻断。POSIX 按 `/proc/<pid>/environ` 过滤 runId，无此问题。必须保证主 Agent 排他运行（本轮要求本就如此）；建议在 Windows 也尽量按环境变量或命令行标识过滤，或文档明确排他。
3. **通知静默检查项仍为占位**：`buildCleanups` 的 `notifications-silent` 检查 `logs/shard-N.notifications.jsonl` 不存在，但 `tests/support.ts:44-47` 总为每个测试设置自己的临时通知日志路径，runner 的路径实际不会写入。真实 N01 保护来自 support 默认 silent、`buildChildEnv` 强制 silent 与通知专项 preload 探针（静态核对仍在）；建议修正该清理项口径或在文档注明。
4. **测试辅助清理边角**：`tests/support.ts:123-140` 的 `serve()` 启动失败仍发生在 `t.after` 注册前，会遗留 `front day test-*` 临时目录；`browserHarness` 的 `t.after` 在 `browser.close()` 抛错时会跳过 `app.stop/h.cleanup/options.cleanup`。本轮未改，前次独立复核已登记。
5. **`--help` 与校验顺序**：`parseCli` 对 `--mode shard --help` 仍会因缺 `--shards`/`--baseline` 抛用法错误而非显示帮助；影响很小。
6. **`run_start.mode` 未校验**：校验器已核对 runId/shardId/shardCount/productDigest/root/node/platform/arch，但未比对 `run_start.mode` 与 manifest `mode`；报告器已写入该字段，建议顺带校验。
7. **基线预检不检查报告内 runId/shardId**：`validateBaseline` 只扫描基线报告内容就绪，未校验报告每条记录的 runId/shardId 与基线 manifest 一致；正式运行后的独立 `verify` 会检查并可能拒绝，代价是浪费一次完整运行。可把记录级 runId 校验前移到预检。
8. **串行分组配置未纳入 `sourceInputs`**：`captureSourceInputs` 覆盖 `server/shared/src/tests/browser/tests/fixtures/tests/support.ts/scripts/browser-test*.ts/tests/browser-test*.ts`，但未包含 `scripts/browser-tests-serial-groups.json`；分组配置变化只影响调度分配，不改变等价对比结论；若需完全固定，可把分组文件与配置纳入摘要。

## 4. 隔离 / N01 核对摘要（当前快照）

- 普通测试默认 silent；`buildChildEnv` 清除 `OCTODAY_TEST_NOTIFICATIONS*`、`OCTODAY_DISABLE_COLLAB_NOTICES`、`OCTODAY_TEST_DESKTOP_LOG`、`OCTODAY_TEST_ENV_PROBE`、`NODE_TEST_CONTEXT` 后强制 `silent` 与禁用协作通知；不设置 `real`。
- 正式运行 manifest/输出不暴露凭据；报告器脱敏已覆盖 JSON 引号键值、api_key/API key/apiKey、Bearer、Cookie/Authorization、配对码/24 位 hex、query secret，堆栈保留。
- 运行目录独立、每次 runId 唯一；基线预检禁止与 run 目录重叠、同 runId；开始前拒绝非空目录（`prepareRunDir`）；`--out` 默认在系统临时目录。
- 本次复核未执行任何服务或浏览器、未触发真实通知；`verification/t01` 以外未产生新文件。确认没有运行完整浏览器套件或性能测试。

## 4.1 20:17 最新复核更新（A/B/C 修复后）

复核的当前最新快照（2026-12-30 20:17，本地时间，只读）：

- `scripts/browser-tests-core.ts` 20:11:31；`scripts/browser-tests.ts` 20:11:31；`scripts/browser-test-verify.ts` 20:12:37；`tests/browser-test-{cli,report,runner}.test.ts` 20:11–20:13；`tests/browser/knowledge-reuse.spec.ts` 20:13:13；`package.json` 20:14:43；`docs/development.md` 仍为 19:58:01。
- 已运行 `node --test tests/browser-test-runner.test.ts tests/browser-test-report.test.ts tests/browser-test-cli.test.ts`：**59 项全部通过**（0 失败、0 跳过、0 取消，约 30.1s，均为隔离临时目录、无浏览器/真实通知）。未运行浏览器套件或性能测试。

对上文问题的关闭状态：

1. **B2 已关闭**：`verifyRun`（`scripts/browser-test-verify.ts:1781-1815`）现在拒绝非 serial 基线（`wrong_baseline_mode`）、非 1 分片基线及 `acceptance.mode=diagnostic`/`formalEquivalence=false` 基线；`--baseline` 正式结论不再能由 shard/并发/诊断基线误通过。若仅作为结构诊断而不提供 `--baseline`，输出 `comparison=diagnostic, equivalent=false, verdict=diagnostic`，不会再冒充正式等价。
2. **B3 已关闭**：`inspectReport` 要求每片存在 `run_summary`（缺失 `report_missing_run_summary`），要求 `run_complete.runSummary`（缺失 `run_complete_missing_run_summary`），并校验两者的 success、counts 与 `run_complete.counts`、逐例统计、独立摘要之间的交叉一致（含多条独立摘要不一致）；新增测试覆盖。
3. **B4 已关闭**：`parseCli` 对 `mode=concurrency` 且未传 `--diagnostic` 直接拒绝（即使提供 `--baseline`），`browser-tests.ts` 也二次拒绝；并发模式只能显式诊断。正式等价仅允许 shard（含串行组与片内串行约束）或串行基准。
4. **B5（C）已按允许范围修复并提供更强断言**：`tests/browser/knowledge-reuse.spec.ts:186-235` 未改超时、未删除/放宽断言、未改业务；在测试前通过 `/preferences` 固定 `defaultEngineId: 'cursor-default'`，避免创建任务 POST 走 `defaultEngine` 对所有引擎做实时 CLI 探测（`server/run/workflow-plan.ts:45-65,110-114`）而与页面 8s 等待时限竞争；新增断言：首次 503 后 `GET /runs` 为空、URL 跳转后 `posts===2`、实际 `/runs` 恰有一条且 id/projectId 与地址一致。该改动消除了无关环境探测，同时加强了对“双击只创建一次、失败不建任务”的验证，未掩盖提交锁或重复提交缺陷。我未自行运行浏览器用例，C 的浏览器复跑证据需主 Agent 汇总。
5. **A 仍保留的集成/文档不一致（非误通过，但需主 Agent 收口）**：
   - `package.json` 新增 `test:browser:concurrency` 带 `--diagnostic`、新增 `test:browser:parallel:diagnostic`；但 `test:browser:parallel` 与 `test:browser:shard` 仍为完全相同且都不带 `--baseline`/`--diagnostic` 的命令，直接运行会按设计退出 2（必须 `pnpm test:browser:parallel -- --baseline <串行 runDir>` 才会正式运行）。两条重名命令建议保留一条正式说明或给 `test:browser:shard` 明确用途。
   - `docs/development.md:42-44` 仍写“`test:browser:parallel` 默认没有历史权重和外部基线，只做本轮内部校验”，与现在“无 `--baseline` 或 `--diagnostic` 直接失败、诊断需显式 `--diagnostic`”不一致；`docs/system-optimization/README.md` 的 T01 必修项尚未回填关闭记录。主 Agent 在正式验收前后同步这些文档即可，不构成校验器误通过路径。
6. **A 其余核对**：`parseCli` 对 shard 正式缺基线、concurrency 正式、串行组+片内并发>1 均退出 2；`validateBaseline` 校验 serial/green/complete/exitCode/cleanup/independent/same-input（files/hashes/fileSetSha256/productDigest/node/platform/arch/browser/depsHash/commit）与报告逐例全通过/无跳过待办取消超时；durations 缺失/损坏仅告警回退均衡分配，不影响 verify 结论；`max-parallel` 实测并发上限、串行组同片、全局上限与硬上限均保留；CLI 测试全通过。
7. **B 其余核对**：除上述 `run_summary`/基线串行约束外，`run_complete.success=false`/缺失/非布尔、`manifest` 缺失/状态/退出码/verify/errors/cleanup、报告 root/环境/productDigest、重复结束事件/摘要/文件、file_summary 缺失（含失败文件）、逐例/套件失败或非通过、动态用例 4→2 缺失、同总数嵌套替换、正式运行跳过/待办、基线含跳过/不完整均非零拒绝；实际报告器输出兼容性测试通过。
8. **仍保留的非阻断观察项**（上节 2-8 项）：Windows 浏览器版本为空、Windows 孤儿进程扫描可能误报其他并发测试、通知静默清理项为占位、`tests/support.ts` 启动失败/浏览器关闭异常清理边角、`run_start.mode` 未交叉校验、基线预检未校验报告 runId/串行组文件未纳入 sourceInputs、`--help` 与参数校验顺序。均不影响本轮正式等价结论。

**20:17 结论：未发现新的可误通过路径或阻断正式全量对照的问题。主 Agent 可进入正式三组交替串行与双分片全量对照**（固定当前代码/构建/浏览器，使用 `test:browser:serial` 生成或复用全绿串行基线，正式分片显式传 `--baseline <runDir>`，片内并发保持 1、串行组保持默认；同步更新 package/docs 后完成交付）。C 的弱网用例修复后浏览器定向复跑、以及全绿串行基线与 3 组交替对照数据，仍须由主 Agent 按验收规则取得并记录。

## 5. 建议主 Agent 后续顺序

1. 修复 B1（共享命令/文档）、B2（verify 基线串行约束）、B3（run_summary 缺失/嵌套一致性）、B4（concurrency 正式用途）并补对应测试；C 完成 B5 的证据定位与真实修复（不加超时、不删断言）。
2. 主 Agent 统一运行 `node --test tests/browser-test-runner.test.ts tests/browser-test-report.test.ts tests/browser-test-cli.test.ts`（注意 CLI 测试会真实启动短 Node 子进程，避开性能对照窗口）、`pnpm build`、`node --test tests/i18n.test.ts tests/feature-docs.test.ts tests/public-contracts.test.ts`、`git diff --check`。
3. 固定代码/依赖/构建/浏览器/权限后，先跑全绿串行基线（保留首跑失败单独记录），再做至少三组交替串行与双分片正式等价对照（`--baseline <runDir>`，默认片内串行、串行组、全局并发 2），核对文件集合、运行时用例身份多重集、逐例结局、清理与资源峰值，记录中位数/最长/墙钟及首跑失败。未满足准确性前保留串行正式入口，不宣布 T01 完成。
4. 更新 `docs/development.md`、`verification/t01/results.md`、README T01 状态与记录；第五批按 `batch5-analysis.md` 结论：当前无真实业务触发，S02/S03/S10 保持 TODO，不新增空框架。

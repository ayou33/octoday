# T01-D 独立复核报告（执行器 / 报告器 / 校验器）

> 本文保留当时的验证依据。当前结论见[最终验收](formal-acceptance.md)与[分批结项记录](../../docs/system-optimization/README.md#dispatch)，历史派工和临时建议已不再执行。

- 复核时间：2026-12-30
- 复核对象：`scripts/browser-tests.ts`、`scripts/browser-tests-core.ts`、`scripts/browser-tests-durations.ts`、`scripts/browser-test-reporter.ts`、`scripts/browser-test-verify.ts`、`scripts/browser-test-report-shared.ts`、`tests/browser-test-runner.test.ts`、`tests/browser-test-report.test.ts`
- 方法：代码审查 + 只读 `verification/t01/inventory.json/md` + 额外异常夹具（系统临时目录）+ 最小仓库副本实跑 2 个短 spec；未修改实现文件、业务代码、package.json 或文档。
- 工作区保留原状；未提交、未推送。

## 1. 复核结论

**总体：执行器/报告器的隔离与基本正确性成立，可在主 Agent 排他调度下进入全量性能对照；但在把并行方案作为正式推荐或默认切换前，有以下必须修复项。T01 全量对照本身可以开始，但建议同时规避下列串行组风险。**

### 阻断进入全量性能对照的问题

- 无。现有实现可执行 serial / concurrency / shard 三种模式，`verify` 对覆盖缺失、重复文件、用例级缺失/替换、分片缺失、子进程非零/信号、报告截断、旧 runId、环境/文件哈希不一致、清理失败均能非零退出。

### 必须修复（T01 正式采纳并行默认前）

1. **共享资源串行组未被方案实现（SR-01 / SR-02）**：`planShards` 无串行组约束，`--strategy round-robin` 2 分片会把 `collaboration.spec.ts`（shard 0）与 `collaboration-knowledge.spec.ts`（shard 1）分开、3 分片会把 `pipeline.spec.ts`（shard 1）与 `run-exec-meta.spec.ts`（shard 2）分开。默认 `--max-parallel 2` 下这些文件会同时运行，分别触发“端口探测后重绑 TOCTOU”和“OS 全局剪贴板互相读写”的竞争风险。需在分片策略中支持“同组必须同片且片内串行”（或由主 Agent 在对照中显式给出分组后的固定清单），并写入文档与验收。
2. **校验器 3 处可误通过的结构化缺口**（详见 §5）：
   - `file_summary.counts` 缺少键时被跳过（`counts: {}` 通过）；
   - `run_complete.files` 缺失（非数组）时整项检查被跳过；
   - 报告 `run_start.productDigest`/`root` 未与 manifest 交叉校验，“不同版本报告混入”只靠 runId 与 manifest 环境间接保证。
   - 另有重复 `file_start`、`fileSetSha256` 未校验、`file_complete.passed=false` 与 `outcome=pass` 矛盾、`file_summary.success` 未校验等次要缺口。
3. **基准完整性覆盖不足（T01-A 要求“核对实际代码与构建产物一致性”）**：`captureEnvironment` 的 `productDigest` 只含 Node、package.json、pnpm-lock、playwright-core 版本与 `dist/`；manifest 文件哈希只含 50 个 `tests/browser/*.spec.ts`。`server/`、`src/`（非 dist 部分）、`tests/support.ts`、`tests/fixtures/*`、`scripts/*` 的临时修改不会被基线对照识别（git HEAD 对未提交修改不变，dirty 仅记录数量/摘要）。正式全量对照必须人工冻结工作区；建议把 support/fixtures/server 纳入摘要或显式校验。
4. **脱敏规则存在凭据漏网**：`redactSensitiveText` 对 `Bearer`/`Cookie`/`Authorization:`/`token=…`/`?code=` 有效，但实测以下形式**不被脱敏**：JSON 形态 `{"token":"supersecretvalue"}`、`password: "hunter2secret"`、`API key: abcd1234secret`、以及服务端实际配对日志格式 `OctoDay pairing / 配对码 · <24位hex>`（`server/http/access.ts:17`）。堆栈本身不截断（仅对深层/超长嵌套对象做 depth 4 / 60 键 / 100 数组截断并标记），满足“不截断堆栈”。

### 建议观察项（非阻断）

- Runner 的 `notifications-silent` 清理项检查 `runDir/logs/shard-N.notifications.jsonl`，但 `tests/support.ts` 总是删除继承的 `OCTODAY_TEST_NOTIFICATIONS_LOG` 并改用每个测试临时目录内日志，因此该检查实际不会触发；真实 N01 保护依赖 `tests/support.ts` 默认 `silent` 与专项 `record` 的 preload 探针（实测有效）。建议改成对测试临时目录/系统通知的独立证据，或在文档说明其仅为占位检查。
- 无残留服务/浏览器/订阅的核验：runner 仅检查自身子进程 `state.active`；不扫描孤立 Node/Chromium 进程、`front day test-*` 临时目录、`node_modules/.handoff-downloads-*`。`tests/support.ts` 在 `serve()` 抛错时不会注册 `t.after`，会泄漏临时目录（本次失败启动实测泄漏 4 个 `front day test-*`，已清理）；`browserHarness` 的 `finally` 顺序执行 `browser.close→app.stop→h.cleanup→options.cleanup`，若 `browser.close()` reject 则后续清理全部跳过（既有代码风险）。
- Runner 默认把运行目录放在系统临时目录 `octoday-browser-tests/<runId>` 且运行结束不删除（保留报告/日志属合理设计，但需定期清理；全量对照前建议记录并事后清理）。
- 机器上限 `HARD_MAX_CONCURRENCY=4`，本机（8 逻辑处理器/32GiB）`maxConcurrencyForMachine` 返回 4。默认并发 2、默认 `maxParallel=2` 合理；4 并发 = 4 服务 + 4 Chromium 同时运行，未验证稳定性前不建议作为首跑档位。
- `package.json` 尚未暴露 `test:browser:serial/parallel/shard/report` 命令入口（主 Agent 负责，复核时未修改）。

## 2. 运行命令与结果

### 2.1 单元测试与构建

| 命令 | 结果 |
| --- | --- |
| `node --test tests/browser-test-runner.test.ts tests/browser-test-report.test.ts` | **38/38 通过**，失败 0、取消 0、跳过 0、耗时约 8.3s |
| `npx tsc --noEmit` | 退出码 0 |
| `pnpm build` | 退出码 0（vite 4.24s） |
| `dist/` 内容哈希（构建前后） | 均为 `sha256=d166d2f91b7b5931153398042e2479fa00c5d72804628de4238dc806f48929b8`、122 文件、7,276,046 字节（构建确定性，未改变构建产物） |

### 2.2 现有单测覆盖核对

实现者测试已覆盖：漏执行文件、重复文件、总数相同漏一补一、单文件重复用例、重试标记、缺分片、缺报告文件、子进程非零退出/信号、报告缺少 run_complete/截断/损坏/为空、缺 file_complete/file_start/file_summary、摘要计数错误、run_complete.success 矛盾、超时/取消/跳过/待办变化、同名/动态循环/嵌套用例、旧 runId 混入、基线与当前环境/文件哈希不一致、同 runId、清理失败/非阻塞清理、基线不绿。参考 `tests/browser-test-report.test.ts`、`tests/browser-test-runner.test.ts`。

### 2.3 额外异常夹具矩阵（实现者未覆盖；系统临时目录构造，已清理）

基线（3 文件、4 用例）与当前（2 分片）均为合法夹具；`verify --run <dir> --baseline <base> --json` 实测：

| 场景 | 期望 | 实际退出码 | 错误码 | 结论 |
| --- | --- | ---: | --- | --- |
| sanity | 通过 | 0 | — | 夹具有效 |
| `file_complete.exitCode=1`（文件结局仍 pass） | 失败 | 1 | `file_nonzero_exit` | 正确拒绝 |
| 报告插入未分配文件用例 | 失败 | 1 | `report_extra_file,duplicate_case,extra_case,report_counts_mismatch` | 正确拒绝 |
| 删除 `file_summary` 记录 | 失败 | 1 | `file_events_missing` | 正确拒绝 |
| `run_complete` 缺 `counts.timedOut` | 失败 | 1 | `report_counts_mismatch` | 正确拒绝 |
| `run_complete` 之后追加 `log` | 失败 | 1 | `report_extra_after_complete` | 正确拒绝 |
| `run_complete.files=[]` | 失败 | 1 | `file_events_missing` | 正确拒绝 |
| **`file_summary.counts={}`（键缺失）** | 应失败 | **0** | 无 | **误通过（缺陷）** |
| **删除 `run_complete.files` 字段** | 应失败 | **0** | 无 | **误通过（缺陷）** |
| **`run_start.productDigest=other-digest`** | 应失败 | **0** | 无 | **误通过（缺陷）** |
| **重复 `file_start`** | 应失败 | **0** | 无 | **误通过（次要）** |
| **manifest `fileSetSha256=bogus`** | 应失败 | **0** | 无 | **误通过（次要）** |
| **`file_complete.passed=false,outcome=pass`** | 应失败 | **0** | 无 | **误通过（次要）** |
| **`file_summary.success=false`** | 应失败 | **0** | 无 | **误通过（次要）** |
| `file_summary.counts={tests:2}`（部分键） | 失败 | 1 | `report_counts_mismatch` | 正确拒绝（说明是“缺失键被跳过”） |

注：上述“误通过”在**带完整基线对照**时，真实覆盖缺失仍会被 `missing_case/extra_case` 拦截（除 productDigest 交叉校验外）；但对“报告损坏/字段缺失必须失败”与“不同版本报告禁止混合”的 T01-C 要求是明确缺口。

### 2.4 校验器定位逻辑复核（静态）

- 用例身份键为 `[file, path, line, column, occurrence]`（`browser-test-verify.ts` `caseIdentityKey`），动态同名同位置循环用 occurrence 区分；嵌套用完整 path；跨文件同名用 file 区分；未发现仅比总数或仅比名称的漏洞。
- 分片编号：接受 0 起始或 1 起始，但要求与 `shardCount` 连续且不重复；缺失/额外/重复编号均报错。报告每条结构记录校验 `runId`、`shardId`、`shardCount` 与 manifest 一致；缺字段计数报错。
- `run_complete` 之后的散落记录、`run_summary`/未知记录、重复 `run_complete` 均被检查。
- 清理：manifest 顶层 `cleanup` 与 `cleanups[]`（忽略 `blocking:false`）和分片 `cleanupOk` 均检查。
- 基线-当前：文件集合双向比较、逐文件哈希、node/platform/arch/productDigest 必填比较，browser/browserVersion/depsHash/commit 语义比较；基线自身失败/有失败用例拒绝作为可信基准。

### 2.5 最小仓库副本实跑（2 个短 spec：`todos.spec.ts`、`navigation.spec.ts`）

在系统临时目录复制最小仓库（含 `tests/support.ts`、fixtures、2 个 spec、server/shared/src/dist/docs/scripts/package.json，`node_modules` 目录联接），使用现有 runner 实跑并自动/显式校验：

| 运行 | 命令模式 | 墙钟 | 校验结果 |
| --- | --- | ---: | --- |
| serial | `--mode serial` | 6.9s（`[运行] passed 6.9s`，总 7.1s） | 通过；2 文件、2 用例 |
| concurrency | `--mode concurrency --concurrency 2 --baseline run-serial` | 4.8s（总 5.0s） | 通过；与串行基线逐例等价 |
| shard | `--mode shard --shards 2 --strategy duration --baseline run-serial` | 分片 4.3s / 5.0s，总 5.1s | 通过；0 起始分片、各 1 文件、2 用例等价 |

实跑产物核对：manifest `complete=true`、`verify.passed=true`、各 cleanups 全 ok、报告每条含相同 `runId`/`shardId`/`shardCount`/`productDigest`；`run_complete` 计数正确；动态报告文件独立；测试临时目录在成功运行后全部清理（无 17:22 残留）；无 `*.notifications.jsonl` / `desktop-calls.jsonl` 生成；无残留服务/浏览器进程。该结果仅验证链路与等价校验可用，不作为性能结论（副本规模与正式代码根路径不同）。

### 2.6 `--dry-run` 50 文件分配核对

- 2 分片（duration 无历史耗时）：50 文件、分配 50、唯一 50、无缺失；25/25。
- 3 分片（duration 无历史耗时）：50/50/17+17+16、无重复无缺失。
- 2 分片 round-robin：50 文件全部覆盖、无重复。
- 风险组落点（round-robin，2 分片）：`collaboration.spec.ts`→分片 0，`collaboration-knowledge.spec.ts`→分片 1（**分开**）；`pipeline.spec.ts` 与 `run-exec-meta.spec.ts` 同→分片 1（安全）。
- 3 分片：`collaboration.spec.ts`→0、`collaboration-knowledge.spec.ts`→2（**分开**）；`pipeline.spec.ts`→1、`run-exec-meta.spec.ts`→2（**分开**）；`task-notifications.spec.ts`→2。

## 3. 隔离与清理核查

| 核查项 | 结论 | 证据/说明 |
| --- | --- | --- |
| 动态端口 | 符合 | `tests/support.ts:57` `FRONT_DAY_PORT=0`；每个测试独立 server 进程，监听地址从 stdout 解析；未发现硬编码服务端口 |
| 临时工作区/数据/偏好 | 符合（有泄漏边角） | `harness()` 用 `mkdtemp(realpath(tmpdir())+'/front day test-')`；`FRONT_DAY_DATA_DIR`、`FRONT_DAY_PREFERENCES_FILE`、`OCTODAY_SKILLS_HOME` 均在唯一目录；`t.after` 递归清理（maxRetries 5）；但 `serve()` 启动失败发生在 `t.after` 注册前会泄漏目录（实测，已清理） |
| 下载目录 | 符合（需观察残留） | `pipeline.spec.ts` 使用唯一 `node_modules/.handoff-downloads-*` 并在 cleanup 删除；`run-exec-meta`/`progress` 用默认浏览器临时目录；硬杀进程可能留下 `.handoff-downloads-*`，runner 不扫描 |
| 浏览器上下文 | 符合 | `launchBrowser()` 每用例新起 headless Chromium（`headless:true`、无 `userDataDir`）；cookie 以 `storageState` 注入当前测试服务；未复用用户浏览器登录态/缓存 |
| 浏览器进程复用 | 未采用 | 符合“未证明隔离前不得采用”要求 |
| 测试服务/账户/任务数据 | 符合 | 每用例独立 server + 临时 DB；仅通过自身配对 cookie 访问；不读取用户日常资料或用户服务 |
| N01 普通测试静默 | 符合 | `tests/support.ts:39-66`：未显式指定即 `silent`，先删除继承/调用方全部通知键再写入；非法值在 spawn 前抛错；`silent` 同时设 `OCTODAY_DISABLE_COLLAB_NOTICES=1`；runner `buildChildEnv` 也删除 `NOTIFICATION_ENV_KEYS` 并强制 `silent`（`OCTODAY_TEST_NOTIFICATIONS`/`LOG`/`DESKTOP_LOG`/`ENV_PROBE`/`DISABLE_COLLAB_NOTICES`） |
| N01 专项 record 不真实发送 | 符合 | `task-notifications.spec.ts` 显式 `record` + `desktop-notification-probe` 预加载；探针拦截 `child_process.spawn/execFile` 的 powershell `-EncodedCommand`（含 `OCTODAY_NOTICE_PAYLOAD`）、notify-send、terminal-notifier、osascript、xdg-open/open，并以 `fakeChild`/promise 模拟；相关用例断言 `desktop-calls.jsonl` 不存在。服务端 `resolveNotificationMode` 对未知值 fail-fast，`real` 才带测试标记且仅显式选择。 |
| 剪贴板与焦点 | 存在并发风险，需串行组/观察 | `pipeline.spec.ts:671-676` 与 `run-exec-meta.spec.ts:231/250/308/321` 使用 OS 全局剪贴板且断言文本不同（跨文件并发可互相污染导致假失败/假通过）；`task-notifications` record 依赖 `foreground() = visibilityState==='visible' && document.hasFocus()`（`src/tasks/TaskNotifications.tsx:23`），headless 多浏览器并发下需在并发轮次观察 `active: true` 是否稳定；其余剪贴板用例为页面内合成事件或 stub |
| 固定等待 | 保持原样（未删改） | Runner 仅追加 reporter 参数，不改测试断言、超时、等待；`inventory.md` 记录的 20 处 `waitForTimeout` 与轮询保持；未发现 runner 引入额外全局 `--test-timeout`（不掩盖资源竞争） |
| 并行资源上限 | 符合 | `HARD_MAX_CONCURRENCY=4`，`maxConcurrencyForMachine` 按可用并行度与总内存降到 1/2/4；`--concurrency`、`--concurrency-in-shard`、`--max-parallel` 均受上限校验；shard 模式同时运行分片数 `floor(maxParallel/concurrencyInShard)`；全局限流需主 Agent 保证不同时启动多个 runner |
| 子进程失败/超时/中断清理 | 基本符合（无残留扫描） | Windows `taskkill /pid /T /F`；POSIX `process.kill(-pid)`（子进程 detached 成组）；SIGINT/SIGTERM/timeout 会取消未启动分片、终止活动子进程、15s 安全退出并落盘 manifest；分片报告/日志保留用于追溯；但不清理测试自身 mkdtemp 目录/下载目录（依赖 t.after，被硬杀时不执行），无运行后孤立进程扫描 |
| 分片间输出/临时数据隔离 | 符合 | 每个分片独立 `reports/shard-N.jsonl`、`.durations.jsonl`、`logs/shard-N.stdout/stderr.log`、`notifications.jsonl`；`OCTODAY_TEST_RUN_ID/SHARD_ID/SHARD_COUNT/MODE/ROOT/PRODUCT_DIGEST` 注入；运行目录必须为空（拒绝旧报告混入）；未在不同分片间共享临时数据目录 |
| 清理失败检测 | 部分有效 | 校验分片报告/日志/durations 存在与分片清理失败；`subprocesses` 仅检查 runner 自身子进程；`notifications-silent` 检查路径实际不会被 support 写入（见建议） |
| 报告器脱敏 | 部分有效 | 见 §1/§5：不截断堆栈，但若干凭据格式漏网 |
| 不触碰用户环境与服务 | 符合 | 未发现读取用户 `.octoday`、用户浏览器 profile 或停止既有服务；运行目录默认为系统临时目录；本次复核未调用任何真实系统通知 |

## 4. 高风险文件识别的复核（仅建议，未改方案）

| 风险项 | inventory 识别 | 复核判断 | 建议 |
| --- | --- | --- | --- |
| SR-01 协作双文件端口 TOCTOU（`collaboration.spec.ts`、`collaboration-knowledge.spec.ts`） | 已识别，建议同片/串行组 | 确认为 `listen(0)→close→HTTPS 绑定同端口`（两文件多处）。并发下可能端口被其他测试/进程抢占，表现为启动失败（假失败），不会造成错误通过，但会污染并行对照稳定性与首跑失败数 | 方案层强制两文件同片且片内串行（或纳入串行组）；全量对照统计这两文件的失败率 |
| SR-02 OS 剪贴板（`pipeline.spec.ts`、`run-exec-meta.spec.ts`） | 已识别，建议彼此串行 | 确认三处 `grantPermissions(['clipboard-read','clipboard-write'])` + `readText()`；断言内容不同，并发时可能读到另一文件写入内容造成假失败；理论上若断言宽松也可能掩盖错误内容（当前断言较具体，主要为假失败） | 两文件同片串行（同一分片 + 片内并发 1 即安全；3 分片 round-robin 会被拆开）；若必须并发需改为页面内独立剪贴板而非 OS 剪贴板（不建议改业务/测试期临时做） |
| `execution-observation.spec.ts` 动态循环用例 | 已识别为动态注册，运行时 3 用例 | 确认第 75-76 行 `for (const provider of ['cursor','codex'])` 生成两个同名位置不同名的用例；报告器按 `[file,path,line,column,occurrence]` 区分，单测与实跑链路支持；分片以文件为粒度，不会拆散文件内动态用例 | 维持文件级分片；基线对照必须包含该文件运行时 3 个用例（现有报告器单测已覆盖动态展开） |
| `task-notifications.spec.ts` record active 断言 | 已识别需并发观察 | 确认 record 用例第 230-231 行断言 POST `active:true`，依赖 `document.visibilityState==='visible' && document.hasFocus()`；headless 下通常成立，但多浏览器并发时焦点语义需实测 | 不强制全局串行；在并发 2/3 的全量轮次中单独统计该断言失败；若出现抖动，将其文件放入串行组或改为显式前台/焦点准备 |
| 高风险文件在分片中的实际落点 | inventory 仅建议 | round-robin 2 分片拆开协作文件；3 分片同时拆开协作与剪贴板组。当前 runner 无分组实现 | 在 runner 文档/命令中增加分组约束或固定分组清单；不能仅依赖 round-robin/duration 自然落位 |

## 5. 独立复核发现的问题（位置、复现、性质）

> 未修改任何实现者文件；以下均为复核证据与建议。

1. **`file_summary` 缺失计数键不会失败** — `scripts/browser-test-verify.ts:981-1003`：`if (summary.counts[key] === undefined) continue`。复现：合法运行夹具中将任一 `file_summary.counts` 改为 `{}`，`verify` 退出码 0。建议：对 `tests/passed/failed/skipped/todo/cancelled/suites` 要求存在（或至少 `tests/passed/failed/skipped/todo/cancelled` 必填）。
2. **`run_complete.files` 缺失时跳过文件完整性检查** — `scripts/browser-test-verify.ts:1063-1075`：仅 `if (Array.isArray(complete.files))` 分支检查。复现：删除 `run_complete.files` 字段，`verify` 退出码 0。建议：缺失/非数组即报 `file_events_missing`/`report_invalid`。
3. **报告版本标识未与 manifest 交叉校验** — `scripts/browser-test-reporter.ts:454-467` 写出 `run_start.productDigest`/`root`/`node`；`scripts/browser-test-verify.ts:621-630` 只校验 schema/重复，未与 `manifest.environment.productDigest`、`manifest.root` 比较。复现：同 runId 报告 `run_start.productDigest` 改为 `other-digest`，`verify` 退出码 0。建议：不一致时报 `environment_mismatch`/`report_root_mismatch`。
4. **基准完整性范围不足** — `scripts/browser-tests.ts:125-133` 与 `scripts/browser-tests-core.ts:288-297`：`productDigest` 只覆盖 node/package/lock/playwright/dist，文件哈希只覆盖 50 个 spec；`tests/support.ts`、`tests/fixtures/*`、`server/`、`src/` 源码不在任何被比较摘要内。正式对照期间若这些文件被改动，基线对照不会发现（仅 `git.dirty`/`statusSha256` 记录在 environment，但 `compareManifests` 不比较两者，且未提交修改不改变 HEAD）。建议：将 support/fixtures/server/关键源码纳入摘要，或要求全量对照期间锁定工作区。
5. **脱敏正则漏掉常见凭据形式** — `scripts/browser-test-report-shared.ts:64-70`。实测漏网：`{"token":"supersecretvalue"}`、`password: "hunter2secret"`、`API key: abcd1234secret`（带空格）、裸 24 位 hex 配对码 `OctoDay pairing / 配对码 · <hex>`（服务端格式见 `server/http/access.ts:17`）。堆栈不截断（符合要求）。建议：覆盖 JSON 引号键值、`api[ _-]?key`、以及本服务的配对码/会话 cookie 格式。
6. **串行组未实现** — `scripts/browser-tests-core.ts:522-572`（`planShards`）、`scripts/browser-tests.ts:592-594`（并行调度）。`round-robin` 2/3 分片会拆开 SR-01/SR-02 组（见 §2.6 实测落点）。建议：增加文件依赖/串行组配置，分片时按组分配，同组文件在片内保序/串行；或在方案文档强制使用固定分组清单并在全量对照中验证。
7. **次要 verifier 缺口**：重复 `file_start` 不报错（`browser-test-verify.ts:688-694`）；`manifest.fileSetSha256` 未重算校验（`loadManifest:384-410`）；`file_complete.passed=false&outcome=pass` 不报错（`1011-1013` 仅反向检查）；`file_summary.success` 未校验（`718-737`）。均已有对应测试夹具在 §2.3 复现为 exit=0。
8. **Runner 通知静默检查无效** — `scripts/browser-tests.ts:389-399` 检查 `logs/shard-N.notifications.jsonl` 不存在；而 `tests/support.ts:44-47` 忽略继承的该路径，改用每个测试临时目录内 `test-notifications.jsonl`。实际静默仍由 support.ts 保证（测试通过），建议调整检查口径或文档说明。
9. **临时目录/进程残留无运行级核验** — `tests/support.ts:123-140`：`serve()` 在任何 `t.after` 注册前抛错会泄漏 `harness()` 目录（本次复核的失败启动实测泄漏 4 个 `front day test-*`，已清理）；`tests/support.ts:141-150`：`browser.close()` 若抛错会跳过后续 `app.stop/h.cleanup/options.cleanup`。`browser-tests.ts:364-407` 仅检查 runner 子进程。建议全量对照前后由主 Agent 扫描残留进程、`front day test-*`、`node_modules/.handoff-downloads-*` 与运行目录。
10. **命令入口未在 package.json 暴露** — 当前 `package.json` 仅有 `test`、`test:browser` 等，未见 `test:browser:serial/parallel/shard/report`（主 Agent 负责共享文件，属待办而非缺陷）。

## 6. 未覆盖范围与需主 Agent 正式全量对照验证的事项

- **全量性能与稳定性**：50 文件 × 116 运行用例的串行基准与候选方案（Node 并发 2/3、双分片、duration 均衡）三组交替全量对照；墙钟、中位数/最长、各分片耗时与负载差、首跑失败数、跳过/取消/超时、CPU/内存峰值、进程数、清理和校验开销。复核仅做了 2 文件小样本链路验证。
- **全量等价性**：必须用 `--baseline <串行 runDir>` 对每次并行全量运行执行逐例基线对照；单独 `verify`（无基线）只做结构校验。需核对 116 用例（含 `execution-observation.spec.ts` 动态展开的 3 个用例）完整出现。
- **串行组稳定性**：`collaboration*.spec.ts`、`pipeline/run-exec-meta` 在并发 2/3、多轮下的端口/剪贴板失败率；`task-notifications.spec.ts` record 的 `active:true` 断言并发稳定性。
- **资源与残留**：全量并发 2/3/4 的内存/CPU 峰值、进程树（Node 服务、Chromium、fixture 子进程）退出、`front day test-*` 与 `.handoff-downloads-*` 残留、运行目录清理策略。
- **中断/超时场景实跑**：本次未实跑 SIGINT/SIGTERM/`--timeout-ms` 中途终止（仅静态审查与单测覆盖 manifest 状态；`killProcessTree` 的 Windows taskkill 与退出码路径建议在全量前用独立小样本演练一次）。
- **N01 真实系统通知拦截**：静态确认探针拦截 `-EncodedCommand` 与桌面命令、`silent`/`record` 默认值正确；正式全量对照前后建议记录系统通知/桌面日志证据，确认无真实通知发送。
- **browser 版本/构建一致性**：正式计时应固定 `--baseline` 的 manifest 环境（Node/Chrome/playwright/dist）并留存哈希；本次构建前后 dist 哈希一致（`d166d2f9…`）。

## 7. 复核自建临时产物与清理

- 已清理：最小仓库副本（含 `node_modules` 目录联接，确认仓库 `node_modules` 完好：30 个顶层项、`.pnpm` 446 项、238MB）、`/tmp/t01d` 临时计划/日志、本次失败启动泄漏的 4 个 `front day test-*`（17:21 时间戳，均已删除）；未删除非本次创建的历史目录/进程。
- 未运行 `pnpm test:browser` 全量套件，未修改除本文件外的仓库内容；未提交/推送。

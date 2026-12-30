# T01 最后收尾独立复核报告（Agent C）

- 复核时间：2026-12-30 22:17–22:25（Asia/Shanghai）
- 复核范围：两项必修修复（结构化正式串行非通过判定、独立校验器诊断资格约束）、故障回归矩阵、N01 静默隔离与临时资源清理。
- 复核方式：独立编写并执行 `verification/t01/independent-final-review.ts`。脚本只读实现文件与仓库测试辅助函数；使用独立临时仓库夹具（复制 `scripts/browser-test*` 快照、最小 `package.json`/`pnpm-lock.yaml` 与自建 4 个极短 Node 测试规格），真实 spawn CLI 与校验器，不导入实现者测试夹具，不运行完整浏览器套件，不修改业务、脚本、测试、文档或 `package.json`。临时目录与临时服务结束时清理。
- 最终实现快照（脚本启动时统一复制，保证同一轮快照一致）：
  - `scripts/browser-tests.ts` 修改时间 2026-12-30 22:21:13
  - `scripts/browser-tests-core.ts` 修改时间 2026-12-30 22:21:24
  - `scripts/browser-test-verify.ts` 修改时间 2026-12-30 22:22:27
  - 其他 `scripts/browser-test*.ts` 与串行分组配置一并纳入快照
  - 快照 `sha256=649fb0e54107307cd3fd03a1b9a5b55af8c3d1f8bc543e0c60868069dd632e1d`
  - Node v24.15.0，Windows x64
- 最终结果：**57 项独立检查全部通过（57 passed / 0 failed），退出码 0，耗时 27.9 秒**。
- 一键复跑（若实现脚本在本报告快照之后再次变动，须由主 Agent 通知后复跑）：
  `node verification/t01/independent-final-review.ts`
  输出会打印 `[snapshot] sha256=...`；只有退出码 0 且 `failed=0` 才表示独立复核通过。

> 复核过程记录：本轮开始时 Agent A/B 仍在修改实现（早先快照 `2fc452…` 捕获到必修一未生效、`704b…` 捕获到中间态基线资格缺陷）。以下结论以最终快照 `649fb0…` 为准；若脚本哈希变化，应重新执行上述命令。

## 1. 当前结论

| 必修项 | 当前复核结论 | 独立证据 |
| --- | --- | --- |
| 必修一：结构化正式串行出现 skip/todo/取消/超时/失败不得标记合格基线 | **通过** | 真实 CLI 串行分别注入 skip、todo、fail、timeout（150ms 局部超时）、cancel（AbortSignal）均退出 1、`manifest.status=failed`、`exitCode=1`、`verify.passed=false`、`acceptance.qualified=false`、`acceptance.formalEquivalence=false`、`acceptance.note` 含“未通过验收……不得作为合格基线”，终端结论行 `验收：未通过（...）`；原始报告中 skip/todo/fail/timeout/cancelled 记录完整保留。诊断串行 skip 仍退出 0 且标记 diagnostic/false，保留警告并明确非正式。 |
| 必修二：独立校验器核对当前运行与基线资格，诊断不得升级正式 | **通过** | 诊断并发报告 + 有效串行基线 + `--formal --json` 退出 1，错误码 `run_not_formal`，`equivalent=false`、`verdict=failed`；普通诊断对照退出 0 且 `verdict=diagnostic`、`equivalent=false`、`comparison=diagnostic`；诊断差异样本列入 `differences` 但结论仍为诊断；诊断串行基线在 `--formal` 与普通模式下均被拒；正式分片 + 绿色串行基线正例退出 0、`equivalent=true`、`verdict=equivalent`、`comparison=formal`。 |

**结论：两项必修修复均通过独立故障样本复核，可进入主 Agent 的最终构建、定向测试与 `pnpm test:browser:serial` 全量串行验收。** 全量串行仍须满足零跳过、零待办、零取消、零超时且全部通过。

## 2. 独立样本矩阵（57 项：57 通过 / 0 失败）

### 2.1 真实 CLI 场景（独立夹具，极短规格）

| 样本 | 期望 | 实际（快照 `649fb0…`） | 结果 |
| --- | --- | --- | --- |
| 串行绿色基线（4 文件/4 用例） | exit 0，status=passed，verify.passed=true，acceptance formalEquivalence=true、qualified=true | exit 0，passed，verify=true，fe=true，qualified=true | 通过 |
| 双分片正式对照绿色串行基线 | exit 0，status=passed，verify.passed=true，acceptance formal+baselineComparison | exit 0，passed，verify=true，formal/true/true | 通过 |
| 并发诊断运行 `--mode concurrency --concurrency 2 --diagnostic` | exit 0，acceptance diagnostic/false | exit 0，diagnostic/false | 通过 |
| 串行诊断运行 `--mode serial --diagnostic` | exit 0，诊断/非正式终态 | exit 0，diagnostic/false，stdout 含诊断/非正式 | 通过 |
| 正式串行含 skip | 非零退出、failed、exitCode!=0、verify 不通过、acceptance 不合格、原始 skip 保留、终端 `验收：未通过` 且不宣称可作基线 | exit 1，failed，exitCode=1，verify=false，qualified=false，fe=false，rawOutcome=true，`验收：未通过` | 通过 |
| 正式串行含 todo | 同上 | exit 1，failed，verify=false，qualified=false，fe=false，rawOutcome=true，`验收：未通过` | 通过 |
| 正式串行含 fail | 同上 | exit 1，failed，verify=false，qualified=false，fe=false，rawOutcome=true，`验收：未通过` | 通过 |
| 正式串行含 timeout（用例 150ms 超时） | 同上 | exit 1，failed，verify=false，qualified=false，fe=false，rawOutcome=true，`验收：未通过` | 通过 |
| 正式串行含 cancel（AbortSignal 取消） | 同上 | exit 1，failed，verify=false，qualified=false，fe=false，rawOutcome=true，`验收：未通过` | 通过 |
| 诊断串行含 skip | exit 0、diagnostic/false、终端非正式、允许警告、保留 skip | exit 0、diagnostic/false、保留 skip | 通过 |
| 真实用例文件 `process.exit(7)` 异常退出 | 非零退出、status!=passed、shard 非零、verify 不通过 | exit 1，failed，shardExit=1，verify=false | 通过 |
| 原生 `package.json` `test:browser` | 保持 `node --test --test-concurrency=1 tests/browser/*.spec.ts` | 一致（仅静态核对，未实际跑原生入口） | 通过 |

### 2.2 独立校验器与诊断/正式资格

| 样本 | 期望 | 实际（快照 `649fb0…`） | 结果 |
| --- | --- | --- | --- |
| 正式分片 + 绿色串行基线 `--formal --json`（正例） | exit 0，ok=true，equivalent=true，verdict=equivalent，comparison=formal | exit 0，equivalent=true，verdict=equivalent，comparison=formal | 通过 |
| 诊断并发报告 + 绿色串行基线 + `--formal --json` | **exit!=0**，equivalent=false，verdict!=equivalent，错误指出诊断/非正式 | exit 1，`run_not_formal`，equivalent=false，verdict=failed | 通过 |
| 诊断并发报告 + 绿色串行基线，普通 `--json`（无差异） | 允许对照，结论诊断：exit 0，ok=true，equivalent=false，verdict=diagnostic，comparison!=formal | exit 0，ok=true，equivalent=false，verdict=diagnostic，comparison=diagnostic | 通过 |
| 诊断报告（一例 pass→skip）+ 基线，普通 `--json` | 列差异但不升级：verdict=diagnostic，equivalent=false，differences 含 new_skip/test_skipped/outcome_changed | exit 1，verdict=diagnostic，equivalent=false，comparison=diagnostic，differences=1（new_skip） | 通过 |
| `--formal` 但无 `--baseline` | exit 2 参数错误 | exit 2 | 通过 |
| 诊断串行基线用于正式对照（`--formal`） | exit!=0，equivalent=false | exit 1，`wrong_baseline_mode`，equivalent=false | 通过 |
| 诊断串行基线用于普通对照（无 `--formal`） | exit!=0，不得 equivalent | exit 1，`wrong_baseline_mode`，verdict=failed，equivalent=false | 通过 |

### 2.3 故障回归矩阵（真实 CLI 输出克隆后独立变异）

以下全部为 `--run <克隆> --baseline <绿色串行> --formal --json`，均按预期被拒绝（退出 1、`equivalent=false`、包含对应错误码）；唯一正例 `cleanup-nonblocking-allowed` 退出 0、`equivalent=true`。所有变异夹具均为独立构造/真实 CLI 输出克隆，不来自实现者测试夹具。

| 样本 | 变异内容 | 实际退出 | 关键错误码 | 结果 |
| --- | --- | ---: | --- | --- |
| missing-baseline-dir | 基线目录不存在 | 1 | `baseline_manifest_missing`、`baseline_not_green` | 通过 |
| same-run-id | 同一运行作为自身基线 | 1 | `same_run_id` | 通过 |
| baseline-wrong-mode | 基线 manifest mode 改为 concurrency | 1 | `wrong_baseline_mode` | 通过 |
| baseline-with-skip | 基线一例改为 skip | 1 | `baseline_test_skipped`、`baseline_not_green`、`outcome_changed` | 通过 |
| dynamic-case-decrease | 当前分片用例 4→2（内部计数重算一致） | 1 | `missing_case` | 通过 |
| run-complete-success-false | `run_complete.success=false` | 1 | `run_complete_failed`、`run_summary_run_complete_mismatch` | 通过 |
| run-summary-contradiction | 独立 `run_summary.success=false` 与 complete 矛盾 | 1 | `run_summary_failed`、`run_summary_run_complete_mismatch` | 通过 |
| file-summary-success-false | `file_summary.success=false` 但 outcome=pass | 1 | `file_outcome_inconsistent` | 通过 |
| file-summary-counts-missing | `file_summary.counts={}` 缺字段 | 1 | `report_counts_mismatch` | 通过 |
| duplicate-case | 复制一条 case 记录并重算计数 | 1 | `duplicate_case` | 通过 |
| new-skip | 当前一例 pass→skip 并重算计数 | 1 | `test_skipped`、`new_skip` | 通过 |
| shard-nonzero-exit | 分片 exitCode=3221226505，报告仍通过 | 1 | `shard_nonzero_exit` | 通过 |
| shard-signal | 分片 signal=SIGKILL | 1 | `shard_signalled` | 通过 |
| report-truncated | 删除报告末尾 run_complete 行 | 1 | `report_incomplete` | 通过 |
| report-malformed | 报告行替换为非法 JSON | 1 | `report_invalid_json`、`file_events_missing` | 通过 |
| report-empty | 报告文件为空 | 1 | `report_incomplete`、`missing_file` 等 | 通过 |
| stale-run-id | 报告一例混入旧 runId | 1 | `stale_report` | 通过 |
| environment-mismatch | manifest 环境 node 改为其他版本 | 1 | `report_environment_mismatch`、`environment_mismatch` | 通过 |
| manifest-digest-conflict | 环境 productDigest 改为其他值 | 1 | `manifest_digest_conflict`、`product_digest_mismatch`、`environment_mismatch` | 通过 |
| duplicate-shard | manifest 追加重复分片 | 1 | `duplicate_shard_index`、`duplicate_report_file` 等 | 通过 |
| missing-shard | manifest 删除一个分片 | 1 | `missing_shard`、`missing_file`、`missing_case` 等 | 通过 |
| cleanup-failure | manifest cleanup.ok=false | 1 | `cleanup_failed` | 通过 |
| cleanup-nonblocking-allowed | 追加 `blocking:false` 清理提示 | 0 | 无（`equivalent=true`） | 通过 |
| extra-case | 分片报告插入基线外新用例并重算计数 | 1 | `extra_case` | 通过 |
| missing-manifest | 删除 manifest.json | 1 | `manifest_missing` | 通过 |
| missing-report | 删除一个分片报告文件 | 1 | `report_missing`、`file_events_missing` 等 | 通过 |
| file-hash-mismatch | 修改 manifest 文件哈希 | 1 | `fileset_digest_mismatch`、`file_hash_mismatch` | 通过 |
| file-complete-nonzero | `file_complete.exitCode=7` 且 outcome=pass | 1 | `file_nonzero_exit` | 通过 |

### 2.4 N01 静默与隔离复核

| 检查 | 期望 | 实际 | 结果 |
| --- | --- | --- | --- |
| 源码静态扫描（运行器/报告器/校验器/耗时器） | 无 `notify-send`/`terminal-notifier`/`osascript`/`OCTODAY_NOTICE_PAYLOAD`/`desktop-notification-probe`/`Notification(`/`OCTODAY_TEST_NOTIFICATIONS='real'` | 全部未命中 | 通过 |
| 运行器参数注入 | 无 `--test-timeout`、`--test-retries` | 未发现 | 通过 |
| 真实 CLI 子进程环境 | 绿测试规格内断言 `OCTODAY_TEST_NOTIFICATIONS=silent` 且 `OCTODAY_DISABLE_COLLAB_NOTICES=1` | 全部规格断言通过 | 通过 |
| 基线运行产物 | 不产生真实通知记录（`logs/shard-0.notifications.jsonl` 不存在） | 不存在 | 通过 |
| `tests/support.ts` 默认 `serve()` | 默认 `notificationMode=silent`，日志位于临时目录，动态端口 `127.0.0.1:<0分配>` | mode=silent，log inside-temp，动态端口 | 通过 |
| 显式 `undefined` 通知设置 | 保持 silent | mode=silent | 通过 |
| 显式 `record` | 保持 record，日志路径 `<temp>/test-notifications.jsonl` | mode=record，路径与临时目录一致 | 通过 |
| 非法通知值（空串、unknown、null） | 启动子进程前抛错拒绝 | 均抛错并提示 `OCTODAY_TEST_NOTIFICATIONS 只接受 silent、record 或 real` | 通过 |
| 临时资源清理 | 临时服务停止后临时目录被删除；脚本临时根目录删除 | 均 `removed`；`%TEMP%/octoday-independent-final-review-*` 无残留 | 通过 |
| 既有临时目录 | 复核不触碰其他日期遗留 `front day test-*` 目录 | 本次运行时间窗内未新增残留 | 通过 |

N01 结论：运行器/校验器/报告器链路不触发真实系统通知；普通测试默认 silent；专项 `record` 保持本地记录模式；本次复核期间未启动浏览器、未触碰生产实例与用户数据。

## 3. 非阻断观察

1. 诊断差异语义：非正式/诊断运行与基线存在差异时，当前校验器将差异放入 `differences` 并以退出码 1 结束（`verdict=diagnostic`、`equivalent=false`、`comparison=diagnostic`），结论始终不会升级为正式。若主 Agent 期望“诊断对照有差异仍退出 0”，需另行约定，但不影响正式性判定。
2. 校验器将无 `acceptance` 字段的历史 manifest 在 `mode=serial/shard` 时视为正式资格（兼容旧报告），对显式 `mode=concurrency`、`acceptance.mode=diagnostic`、`formalEquivalence=false`、`qualified=false` 均拒绝；已在样本中覆盖负例。
3. 运行器对正式带基线的分片/并发入口现在会向独立校验器传递 `--formal`；串行内部校验不带基线，但运行器自身基于结构化报告检查 skip/todo/cancel/timeout/fail 并写回 `acceptance.qualified/formality`，两者结论一致。
4. 本次复核未运行 `pnpm build`、实现者单测、`pnpm test:browser:serial` 全量串行套件；这些由主 Agent 在最终阶段执行。全量串行要求零跳过、零待办、零取消、零超时。
5. 复核脚本自身仅新增于 `verification/t01/`，未修改实现、测试、业务、文档或 `package.json`；脚本对临时目录与临时服务做清理，未发现本次运行残留。

## 4. 复跑与验收建议

- 若实现脚本在快照 `649fb0…` 之后发生变化，先执行：
  `node verification/t01/independent-final-review.ts`
  要求退出码 0、`failed=0`，并核对 `[snapshot] sha256` 对应最终实现。
- 建议主 Agent 随后执行 `pnpm build`、定向测试（`tests/browser-test-*.test.ts` 等）、`pnpm test:browser:serial` 完整串行回归与 `git diff --check`；正式串行全部通过且零跳过/待办/取消/超时后，方可将 T01 阶段性研究与验收正式结项。

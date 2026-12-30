# T01 浏览器全量回归效率验收（2026-12-30）

> 本文保留当时的验证依据。当前结论见[最终验收](formal-acceptance.md)与[分批结项记录](../../docs/system-optimization/README.md#dispatch)，历史派工和临时建议已不再执行。

环境固定：Windows 11，Node v24.15.0，pnpm 12.5.1，Chrome 159.0.8154.113，50 个 `tests/browser/*.spec.ts`（运行时 116 个用例，含 `execution-observation` 动态循环用例），同一构建与工作区内容摘要。每次运行生成独立 runId、manifest、JSONL 报告、stdout/stderr 与退出码；测试子进程强制 `OCTODAY_TEST_NOTIFICATIONS=silent`，无真实系统通知。所有运行结果均通过逐文件/逐用例与基线（serial-1）对照校验并清理通过。

| 运行 | 方案 | 墙钟耗时 | 分片（文件/耗时） | 校验 | 退出码 |
| --- | --- | --- | --- | --- | --- |
| serial-1 | 串行基线（单进程 `--test-concurrency=1`） | 692.4 s | 50 / 692 s | 基线 | 0 |
| conc-2 | Node `--test-concurrency=2` | 358.8 s | 50 / 359 s | 等价通过 | 0 |
| serial-2 | 串行 | 650.4 s | 50 / 650 s | 等价通过 | 0 |
| shard-1 | 两片 LPT 耗时分片（串行组） | 356.1 s | 25/345 s，25/355 s | 等价通过 | 0 |
| serial-3 | 串行 | 642.9 s | 50 / 643 s | 等价通过 | 0 |
| shard-2 | 两片 LPT 耗时分片 | 354.8 s | 26/347 s，24/354 s | 等价通过 | 0 |
| shard-3 | 两片 LPT 耗时分片 | 369.4 s | 25/369 s，25/364 s | 等价通过 | 0 |

- 串行中位 650.4 s（最长 692.4 s，最短 642.9 s）；两片分片中位 356.1 s（最长 369.4 s），较串行中位降低约 **45.3%**；并发 2 单次 358.8 s（降低约 44.8%）。
- 每轮运行时用例均为 116/116 通过，无跳过、取消、待办或重试；逐用例（文件、完整层级、源码位置/同名序号、结局）与基线一致。
- 串行组固定同片：`collaboration.spec.ts` + `collaboration-knowledge.spec.ts`（动态端口 TOCTOU），`pipeline.spec.ts` + `run-exec-meta.spec.ts`（OS 剪贴板/唯一下载目录）。
- 实施时结论（已由下方复验更新）：保留 `pnpm test:browser` 原串行逻辑与 `pnpm test:browser:serial` 作为基准/复跑；推荐日常全量使用 `pnpm test:browser:parallel`（两片 duration + 串行组 + `--max-parallel 2`）。`test:browser:concurrency` 仅作对照，因不支持串行组约束不作为默认。失败用例可用 `node --test --test-concurrency=1 tests/browser/<file>.spec.ts` 单独复跑，独立运行目录不携带基线。
- 已知未覆盖/保留项：CPU/内存峰值曲线未在每轮采集（仅记录运行时环境与清理结果）；真实平台通知最终展示/点击真机验证仍属人工专项；`tests/support.ts` 失败路径的少量临时目录/浏览器关闭异常清理问题已由 D 登记，未在本轮改动。
- 故障校验：`tests/browser-test-report.test.ts` 23 项与 `tests/browser-test-runner.test.ts` 23 项通过，覆盖缺文件/重复文件/同总数漏补/缺分片/崩溃/损坏/超时取消跳过/旧 runId/环境哈希错配/清理失败等；独立复核见 [review.md](review.md)。

## 第四批独立复验（2026-12-30）

**暂停将无参数并行命令用于正式验收。** 上表是实施阶段的历史记录。此次未取得那七轮的原始报告，重新构建后做了一组同机对照。Windows，Node 24.15.0，Chrome 安装文件版本在前后均为 159.0.8154.113。两轮产品摘要均为 `4df06934ec2af43c9c1a64dc9f9d3bd46e60725255b123a0740920c5411fbe02`。静默通知、子进程及残留扫描均通过。

| 运行编号 | 方式 | 耗时 | 用例 | 总退出码 |
| --- | --- | --- | --- | --- |
| 20261230T113843Z-25644804 | 串行 | 701.8 秒 | 115 通过，1 失败 | 1 |
| 20261230T115037Z-be07805f | 两片各 25 文件，显式传入上轮目录作为耗时来源与对照 | 385.2 秒 | 55 + 61 全通过 | 3 |

独立读取 JSONL，按文件、完整名称路径、行、列、同名序号组成数组，逐条 JSON 序列化、排序并以换行连接。两轮各 50 文件、116 个不同用例，身份多重集 SHA-256 均为 `25740ca4052cba7912324dcd12bbcc485e86c564cae516389a2bf59a8db587bf`。无跳过、取消或待办。耗时减少 45.1%，其中串行包含一次失败等待，不能据此认定等价。唯一结局差异是[弱网重试双击](../../tests/browser/knowledge-reuse.spec.ts#L227)等待任务地址超过 8 秒。分片通过，校验器正确报告 baseline_not_green 和 outcome_changed。该文件另跑 2/2 通过，原因尚未确定。更早的沙箱串行 20261230T112637Z-5ca73a93 为 115/116，Cursor 创建目录链接遇到 EPERM，沙箱外该文件 2/2 通过，排除该轮计时。

复现时先运行 `pnpm test:browser:serial`，检查退出码、跳过及失败详情。记录输出的 runDir，再用 `pnpm test:browser:parallel --baseline "<runDir>" --durations "<runDir>"`，片内并发保持 1。失败基线仅供诊断。无参数不会自动对照。独立故障夹具发现的漏例与失败标记问题、修复条件见[系统清单](../../docs/system-optimization/README.md#browser-regression)。

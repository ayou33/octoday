# T01 浏览器全量回归验收记录

**最终结论（2026-12-30）** 两项结果判定已修复，正式全量使用结构化串行。分片未通过稳定性验收。下文按时间保留各轮结果，早期失败不由后续通过覆盖。

环境固定：Windows 11，Node v24.15.0，Chrome 159.0.8154.113（安装文件版本），工作区与构建产物固定，50 个浏览器测试文件、116 个运行时用例。正式入口为 `node scripts/browser-tests.ts`（`--mode shard --shards 2 --strategy duration --max-parallel 2 --baseline <green serial runDir>`），片内并发 1、共享资源串行组固定同片，历史耗时仅用于调度。

| 轮次 | 方案 | 墙钟 | 结果 | 说明 |
| --- | --- | --- | --- | --- |
| 1 | 串行基线 `serial-1` | 672.0 s | 通过 116/116 | 作为正式基线 |
| 1 | 两片分片 `shard-1` | 394.6 s | 通过，等价校验通过 | 串行组生效，逐例与基线一致 |
| 2 | 串行 `serial-2` | 696.6 s | 通过 116/116 | 与 `serial-1` 等价 |
| 2 | 两片分片 `shard-2` | 388.0 s | **失败** | `experiences.spec.ts` 布局居中断言失败；`todos.spec.ts` 折叠后 `aria-expanded` 为 true；退出码 1/校验拒绝 |
| 3 | 串行 `serial-3` | 683.4 s | 通过 116/116 | 与 `serial-1` 等价 |
| 3 | 两片分片 `shard-3` | 376.8 s | **失败** | `execution-observation.spec.ts` 子进程退出码 3221226505（无 file_summary）；校验列出缺失 3 个用例 |

- 串行 3/3 通过（中位 683.4 s，最长 696.6 s）；分片 1/3 通过（成功轮 394.6 s，相对串行中位约 42% 提速），失败两轮均为真实失败、非校验误报，校验器正确拒绝并保留原始报告/日志。
- 资源采样（10s 间隔，全部进程 WorkingSet 合计）：Chrome 峰值约 2.91 GB，Node 峰值约 4.16 GB，合计峰值约 7.07 GB；每轮运行后无用例跳过/取消/待办，分片清理与孤立进程扫描通过。
- 结论：T01 当时已知的运行器与报告问题已修复（命令级与故障单测 59 项通过），但并行执行在正式交替对照中引入新增不稳定性（2/3 失败），**不满足“全量等价且无新增不稳定”的采纳标准**。正式验收继续使用串行 `pnpm test:browser`；`pnpm test:browser:parallel` 仅作为需显式基线的正式等价尝试入口，`pnpm test:browser:parallel:diagnostic` 用于诊断，不宣称等价。该轮未采纳并行，后续只收尾验收准确性。
- 失败细节（供后续定位）：`experiences.spec.ts:34` 范围标签与下拉框垂直中心差 ≥2px；`todos.spec.ts:46` 点击文档折叠按钮后 `aria-expanded` 仍为 true；`execution-observation.spec.ts` 子进程异常退出（3221226505），未产出 file_summary。三者在串行基线均通过。

## 第五批结项复验（2026-12-30）

本轮重建后独立运行一组。原三组使用上表记录，未重新取得原始日志。使用 Node 24.15.0、pnpm 12.5.1、Chrome 159.0.8154.113。两轮产品摘要均为 `c5fc6f1d83f3e2f5191c87b440ed94997f04311a24ba903824c32515330d6bed`。静默、子进程与孤立进程检查通过。

| 运行编号 | 命令 | 墙钟 | 独立核对 |
| --- | --- | --- | --- |
| 20261230T133655Z-93f95d15 | `pnpm test:browser:serial` | 697.5 秒 | 50 文件，116 通过，零跳过、取消或待办 |
| 20261230T134833Z-6f7bdc59 | `pnpm test:browser:parallel --baseline "<串行 runDir>"` | 396.9 秒 | 每片 25 文件，50/50 耗时权重，49 份文件汇总，114 通过，缺 2 项，退出 1 |

[Cursor MCP 概览](../../tests/browser/cursor-mcp-overview.spec.ts)文件子进程退出 3221226505。逐例比较与校验器均发现缺失。上轮执行观察文件出现过相同退出码，尚未证实原因相同。失败耗时不计入有效提速。pnpm 命令额外加单独的 `--` 会在启动前被拒绝，已修正文档。

两个临时规格文件各注册两例。缺基线退出 2，动态减少两例和新增跳过在带基线分片时均退出 3。正常对照退出 0，单改一片 run_complete.success 为 false 后独立校验退出 1。另复现两个边界。

1. 每文件加一个 skip，结构化串行 4 通过、2 跳过，退出 0，manifest 仍为 passed，提示可作基线。随后正式分片预检正确拒绝该基线，退出 2。
2. 同输入用 `--mode concurrency --concurrency 2 --diagnostic` 运行，清单标为 diagnostic 且 formalEquivalence=false。独立校验 `--run <诊断目录> --baseline <绿色串行目录> --formal --json` 退出 0，返回 comparison=formal、equivalent=true。后续条件见[系统清单](../../docs/system-optimization/README.md#browser-regression)。

## 最终收尾与 T01 阶段性结项（2026-12-30）

- **正式串行准确性修复**：结构化正式串行（`--mode serial` 非诊断）出现任意 skip/todo/取消/超时/失败或报告结构异常时，runner 非零退出（1），manifest 标记 failed、`acceptance.qualified=false`/`formalEquivalence=false` 并保留原始报告与 warnings，内部 verify 失败，终端明确未通过且不得作合格基线；诊断模式仅保留 warnings 并显式非正式；原生 `pnpm test:browser` 兼容不变。真实 CLI 正负回归覆盖 skip/todo/fail/cancel/timeout/诊断及动态用例。
- **独立校验器资格修复**：`verify` 同时校验当前运行与基线的验收资格；诊断/并发或 `formalEquivalence=false` 运行在 `--formal --json` 下非零拒绝（`run_not_formal`），不输出 `equivalent=true`/`comparison=formal`；普通诊断对照仍列差异但 `comparison=diagnostic`、`equivalent=false`、`verdict=diagnostic`；正式运行 + 合格正式串行基线正例保持等价通过。补 CLI 与混合模式回归。
- **独立复核**：`verification/t01/independent-final-review.ts` 故障样本矩阵 57/57 通过（缺基线、动态 4→2、异常/矛盾成功标记、重复用例/分片、新增 skip、进程异常退出、报告损坏/截断、旧 runId、环境/摘要冲突、清理失败、诊断/正式混合及 N01 静默隔离），无漏检/误拒绝；未降低断言、未加超时、未重试掩盖失败。
- **最终完整串行验收**：`pnpm test:browser:serial` 50 文件、116/116 通过、零跳过/待办/取消/超时、耗时 665.8 秒、退出码 0、`qualified=true`、内部 verify 通过；构建、68 项 T01 工具测试、17 项文档/契约/i18n 守卫、`git diff --check` 通过。
- **结项结论**：T01 阶段性研究与验收正式结项。正式全量浏览器验收继续使用串行（`pnpm test:browser` 原生兼容 / `pnpm test:browser:serial` 结构化基线）；两片并行未采纳，稳定性（经验库布局、待办折叠、执行观察等待并行下偶发失败/异常退出）登记为非阻断缺口，仅在批量回归耗时再次成为实际瓶颈时按“同机同构建、至少三组交替全量对照、逐例等价、无新增不稳定/资源残留”门槛重新评估。Windows 浏览器版本自动采集、失败时临时目录/浏览器关闭异常清理、分进程 CPU 峰值留作非阻断改进；S02/S03/S10 继续按真实业务需求触发。

## 分批优化结项复验

2026-12-30 重新构建，工具测试 68/68、独立故障检查 57/57 通过。用两个临时规格文件重放上轮的两个原始场景。

| 场景 | 实际结果 |
| --- | --- |
| 正式串行 4 通过、2 跳过 | 退出 1，清单失败，校验失败。作为基线启动分片时预检退出 2。 |
| 诊断并发报告配合格串行基线，再要求 `--formal --json` | 退出 1，`comparison=diagnostic`、`equivalent=false`、`runFormalEligible=false`。 |

本轮 `pnpm test:browser:serial` 运行编号 `20261230T151612Z-6bde52fb`，726.4 秒，50 份文件汇总，116/116 通过，失败、跳过、待办、取消和超时均为 0。进程退出 0，`qualified=true`，内部校验及清理通过。未提供第二份基线，独立校验器只核对本轮结构和结果，未作并行等价声明。

提交前统一 4 个运行器及工具测试文件的换行，已核对脚本差异仅为换行。更新后的脚本快照 `8dc601d8f62347c7fef67a13e5270cbeaef504174a4d6dfc2ebc80d97a3b6b8b` 复跑工具测试 68/68、独立故障检查 57/57 通过。未因换行调整重跑浏览器全量。

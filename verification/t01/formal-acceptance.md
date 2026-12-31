# T01 Full Browser Regression Acceptance Record

> Translated from the original Chinese report. Commands, captured output, identifiers, and recorded test names are preserved verbatim.

**Final conclusion (2026-12-30)** Both result determinations have been fixed; formal full runs use structured serial. Sharding has not passed stability acceptance. Each round's results are retained below in chronological order; earlier failures are not overridden by later passes.

Environment fixed: Windows 11, Node v24.15.0, Chrome 159.0.8154.113 (installation file version), workspace and build artifacts fixed, 50 browser test files, 116 runtime cases. The formal entry point is `node scripts/browser-tests.ts` (`--mode shard --shards 2 --strategy duration --max-parallel 2 --baseline <green serial runDir>`), with in-shard concurrency 1, shared-resource serial groups fixed to the same shard, and historical durations used only for scheduling.

| Round | Plan | Wall clock | Result | Notes |
| --- | --- | --- | --- | --- |
| 1 | Serial baseline `serial-1` | 672.0 s | 116/116 passed | Used as the formal baseline |
| 1 | Two-shard `shard-1` | 394.6 s | Passed, equivalence check passed | Serial groups effective, every case matches baseline |
| 2 | Serial `serial-2` | 696.6 s | 116/116 passed | Equivalent to `serial-1` |
| 2 | Two-shard `shard-2` | 388.0 s | **Failed** | `experiences.spec.ts` layout-centered assertion failed; `todos.spec.ts` `aria-expanded` was true after collapsing; exit code 1/validation rejected |
| 3 | Serial `serial-3` | 683.4 s | 116/116 passed | Equivalent to `serial-1` |
| 3 | Two-shard `shard-3` | 376.8 s | **Failed** | `execution-observation.spec.ts` child process exit code 3221226505 (no file_summary); validation listed 3 missing cases |

- Serial passed 3/3 (median 683.4 s, longest 696.6 s); sharding passed 1/3 (successful round 394.6 s, about 42% faster than serial median); both failing rounds were real failures, not validation false positives, and the validator correctly rejected them and retained the original reports/logs.
- Resource sampling (10s interval, total WorkingSet of all processes): Chrome peak about 2.91 GB, Node peak about 4.16 GB, combined peak about 7.07 GB; after each round there were no skipped/cancelled/todo cases, and shard cleanup and orphan-process scanning passed.
- Conclusion: T01's then-known runner and reporting issues had been fixed (59 command-level and fault unit tests passed), but parallel execution introduced new instability in the formal alternating comparison (2/3 failed), **not meeting the adoption criterion of "full equivalence with no new instability."** Formal acceptance continues to use serial `pnpm test:browser`; `pnpm test:browser:parallel` is only a formal equivalence attempt entry requiring an explicit baseline, and `pnpm test:browser:parallel:diagnostic` is for diagnosis and does not claim equivalence. Parallel was not adopted in this round; follow-up only closes out acceptance accuracy.
- Failure details (for later investigation): `experiences.spec.ts:34` range label and dropdown vertical centers differed by ≥2px; `todos.spec.ts:46` `aria-expanded` remained true after clicking the document collapse button; `execution-observation.spec.ts` child process exited abnormally (3221226505) without producing file_summary. All three passed in the serial baseline.

## Batch 5 closure re-verification (2026-12-30)

After rebuilding this round, one group was run independently. The original three groups use the table above; the original logs were not re-obtained. Node 24.15.0, pnpm 12.5.1, Chrome 159.0.8154.113 were used. Both rounds' product digest was `c5fc6f1d83f3e2f5191c87b440ed94997f04311a24ba903824c32515330d6bed`. Silent notification, child process, and orphan process checks passed.

| Run ID | Command | Wall clock | Independent check |
| --- | --- | --- | --- |
| 20261230T133655Z-93f95d15 | `pnpm test:browser:serial` | 697.5 seconds | 50 files, 116 passed, zero skipped, cancelled, or todo |
| 20261230T134833Z-6f7bdc59 | `pnpm test:browser:parallel --baseline "<serial runDir>"` | 396.9 seconds | 25 files per shard, 50/50 duration weights, 49 file summaries, 114 passed, 2 missing, exit 1 |

The [Cursor MCP overview](../../tests/browser/cursor-mcp-overview.spec.ts) file's child process exited with 3221226505. Both per-case comparison and the validator found the missing cases. The execution-observation file had shown the same exit code in the previous round; the cause has not yet been confirmed to be the same. Failed duration is not counted toward effective speedup. Adding a separate `--` to pnpm commands is rejected before startup; the documentation has been corrected.

Two temporary spec files each register two cases. Missing baseline exits 2; dynamically reducing the two cases and adding a skip both exit 3 when sharding with a baseline. A normal comparison exits 0; after changing one shard's run_complete.success to false, independent validation exits 1. Two additional boundaries were reproduced.

1. Adding one skip per file: structured serial had 4 passed, 2 skipped, exit 0, and the manifest still marked passed with a hint that it could be used as a baseline. Subsequent formal shard precheck correctly rejected that baseline, exit 2.
2. Running the same input with `--mode concurrency --concurrency 2 --diagnostic`: the manifest was marked diagnostic and formalEquivalence=false. Independent validation `--run <diagnostic dir> --baseline <green serial dir> --formal --json` exited 0 and returned comparison=formal, equivalent=true. See [system list](../../docs/system-optimization/README.md#browser-regression) for follow-up conditions.

## Final wrap-up and T01 stage closure (2026-12-30)

- **Formal serial accuracy fix**: when structured formal serial (`--mode serial`, non-diagnostic) encounters any skip/todo/cancellation/timeout/failure or report structure anomaly, the runner exits non-zero (1), marks the manifest failed, sets `acceptance.qualified=false`/`formalEquivalence=false`, retains the original report and warnings, internal verify fails, and the terminal clearly states it did not pass and must not be used as a qualified baseline; diagnostic mode retains only warnings and is explicitly non-formal; native `pnpm test:browser` compatibility is unchanged. Positive and negative real CLI regressions cover skip/todo/fail/cancel/timeout/diagnostic and dynamic cases.
- **Independent validator qualification fix**: `verify` now also checks acceptance qualification of both the current run and the baseline; diagnostic/concurrent or `formalEquivalence=false` runs are rejected non-zero under `--formal --json` (`run_not_formal`), without outputting `equivalent=true`/`comparison=formal`; ordinary diagnostic comparisons still list differences but report `comparison=diagnostic`, `equivalent=false`, `verdict=diagnostic`; the positive case of a formal run with a qualified formal serial baseline still passes as equivalent. CLI and mixed-mode regressions added.
- **Independent review**: the fault-sample matrix in `verification/t01/independent-final-review.ts` passed 57/57 (missing baseline, dynamic 4→2, abnormal/contradictory success flags, duplicate cases/shards, added skip, process abnormal exit, corrupted/truncated report, stale runId, environment/digest conflict, cleanup failure, diagnostic/formal mixing, and N01 silent isolation), with no missed detections or false rejections; assertions were not lowered, timeouts not added, and retries not used to mask failures.
- **Final full serial acceptance**: `pnpm test:browser:serial` 50 files, 116/116 passed, zero skipped/todo/cancelled/timeout, duration 665.8 seconds, exit code 0, `qualified=true`, internal verify passed; build, 68 T01 tool tests, 17 documentation/contract/i18n guards, and `git diff --check` passed.
- **Closure conclusion**: the T01 stage research and acceptance are formally closed. Formal full browser acceptance continues to use serial (`pnpm test:browser` native compatible / `pnpm test:browser:serial` structured baseline); two-shard parallelism is not adopted, and stability (experience-library layout, todo collapse, execution-observation wait occasionally failing/exiting abnormally under parallelism) is logged as a non-blocking gap, to be re-evaluated only when batch regression time becomes an actual bottleneck again, under the threshold of "same machine, same build, at least three alternating full comparison groups, per-case equivalence, no new instability/resource residue." Automatic Windows browser version collection, cleanup of temporary directory/browser-close anomalies on failure, and per-process CPU peaks are left as non-blocking improvements; S02/S03/S10 continue to be triggered by real business requirements.

## Batch optimization closure re-verification

Rebuilt on 2026-12-30; tool tests 68/68 and independent fault checks 57/57 passed. Two temporary spec files replayed the two original scenarios from the previous round.

| Scenario | Actual result |
| --- | --- |
| Formal serial with 4 passed, 2 skipped | Exit 1, manifest failed, validation failed. Starting shard with it as baseline: precheck exit 2. |
| Diagnostic concurrency report paired with a qualified serial baseline, then requiring `--formal --json` | Exit 1, `comparison=diagnostic`, `equivalent=false`, `runFormalEligible=false`. |

This round's `pnpm test:browser:serial` run ID `20261230T151612Z-6bde52fb`, 726.4 seconds, 50 file summaries, 116/116 passed, with 0 failures, skips, todo, cancellations, and timeouts. Process exited 0, `qualified=true`, internal validation and cleanup passed. No second baseline was provided; the independent validator checked only this round's structure and results, and made no parallel equivalence claim.

Before committing, line endings were unified across the 4 runner and tool test files; the script differences were verified to be line endings only. With the updated script snapshot `8dc601d8f62347c7fef67a13e5270cbeaef504174a4d6dfc2ebc80d97a3b6b8b`, tool tests 68/68 and independent fault checks 57/57 passed. The full browser suite was not rerun because of the line-ending adjustment.

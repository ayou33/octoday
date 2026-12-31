# T01 Full Browser Regression Efficiency Acceptance (2026-12-30)

> Translated from the original Chinese report. Commands, captured output, identifiers, and recorded test names are preserved verbatim.

> This document retains the verification evidence from the time it was written. For current conclusions see [Final acceptance](formal-acceptance.md) and [batch closure records](../../docs/system-optimization/README.md#dispatch); historical assignments and temporary recommendations are no longer being executed.

Environment fixed: Windows 11, Node v24.15.0, pnpm 12.5.1, Chrome 159.0.8154.113, 50 `tests/browser/*.spec.ts` (116 runtime cases, including the `execution-observation` dynamic loop case), same build and workspace content digest. Each run generates an independent runId, manifest, JSONL report, stdout/stderr, and exit code; test child processes force `OCTODAY_TEST_NOTIFICATIONS=silent`, with no real system notifications. All runs passed per-file/per-case comparison against the baseline (serial-1) and cleanup checks.

| Run | Plan | Wall-clock duration | Shards (files/duration) | Validation | Exit code |
| --- | --- | --- | --- | --- | --- |
| serial-1 | Serial baseline (single process `--test-concurrency=1`) | 692.4 s | 50 / 692 s | Baseline | 0 |
| conc-2 | Node `--test-concurrency=2` | 358.8 s | 50 / 359 s | Equivalence passed | 0 |
| serial-2 | Serial | 650.4 s | 50 / 650 s | Equivalence passed | 0 |
| shard-1 | Two-shard LPT duration sharding (serial groups) | 356.1 s | 25/345 s, 25/355 s | Equivalence passed | 0 |
| serial-3 | Serial | 642.9 s | 50 / 643 s | Equivalence passed | 0 |
| shard-2 | Two-shard LPT duration sharding | 354.8 s | 26/347 s, 24/354 s | Equivalence passed | 0 |
| shard-3 | Two-shard LPT duration sharding | 369.4 s | 25/369 s, 25/364 s | Equivalence passed | 0 |

- Serial median 650.4 s (longest 692.4 s, shortest 642.9 s); two-shard median 356.1 s (longest 369.4 s), about **45.3%** lower than serial median; single concurrency-2 run 358.8 s (about 44.8% lower).
- Each round had 116/116 runtime cases pass, with no skipped, cancelled, todo, or retried cases; per-case results (file, full hierarchy, source location/duplicate-name ordinal, outcome) matched the baseline.
- Serial groups fixed to the same shard: `collaboration.spec.ts` + `collaboration-knowledge.spec.ts` (dynamic port TOCTOU), `pipeline.spec.ts` + `run-exec-meta.spec.ts` (OS clipboard/unique download directory).
- Implementation-time conclusion (superseded by the re-verification below): retain `pnpm test:browser` original serial logic and `pnpm test:browser:serial` as baseline/rerun; recommend daily full runs use `pnpm test:browser:parallel` (two shards duration + serial groups + `--max-parallel 2`). `test:browser:concurrency` is for comparison only and is not the default because it cannot enforce serial group constraints. Failed cases can be rerun individually with `node --test --test-concurrency=1 tests/browser/<file>.spec.ts`; standalone run directories carry no baseline.
- Known uncovered/retained items: CPU/memory peak curves were not collected each round (only runtime environment and cleanup results recorded); final real-device display/click verification of real platform notifications remains a manual special task; a few temporary directory/browser-close abnormal cleanup issues on failure paths in `tests/support.ts` were logged by D and not changed in this round.
- Fault validation: 23 items in `tests/browser-test-report.test.ts` and 23 items in `tests/browser-test-runner.test.ts` passed, covering missing files/duplicate files/same-total leaked-and-padded/missing shards/crash/corruption/timeout-cancel-skip/stale runId/environment hash mismatch/cleanup failure etc.; see [review.md](review.md) for independent review.

## Batch 4 independent re-verification (2026-12-30)

**Suspend using the no-argument parallel command for formal acceptance.** The table above is a historical record from the implementation stage. The original reports for those seven rounds were not obtained this time; after rebuilding, one same-machine comparison group was run. Windows, Node 24.15.0, Chrome installation file version 159.0.8154.113 before and after. Both rounds' product digest was `4df06934ec2af43c9c1a64dc9f9d3bd46e60725255b123a0740920c5411fbe02`. Silent notifications, child processes, and residue scanning all passed.

| Run ID | Method | Duration | Cases | Overall exit code |
| --- | --- | --- | --- | --- |
| 20261230T113843Z-25644804 | Serial | 701.8 seconds | 115 passed, 1 failed | 1 |
| 20261230T115037Z-be07805f | Two shards of 25 files each, explicitly passing the previous round's directory as duration source and comparison | 385.2 seconds | 55 + 61 all passed | 3 |

Independent JSONL read: arrays composed of file, full name path, line, column, duplicate-name ordinal, each JSON-serialized, sorted, and joined by newlines. Both rounds had 50 files and 116 distinct cases; the identity multiset SHA-256 was `25740ca4052cba7912324dcd12bbcc485e86c564cae516389a2bf59a8db587bf` for both. No skipped, cancelled, or todo cases. Duration decreased by 45.1%, but the serial round included one failure wait, so equivalence cannot be concluded from this. The only outcome difference is that the [weak-network retry double-click](../../tests/browser/knowledge-reuse.spec.ts#L227) waited more than 8 seconds for the task URL. Sharding passed, and the validator correctly reported baseline_not_green and outcome_changed. That file also passed 2/2 when run separately; the cause has not yet been determined. The earlier sandbox serial run 20261230T112637Z-5ca73a93 was 115/116, with Cursor directory-link creation hitting EPERM; that file passed 2/2 outside the sandbox, so that round's timing is excluded.

To reproduce, first run `pnpm test:browser:serial`, check exit code, skips, and failure details. Record the output runDir, then use `pnpm test:browser:parallel --baseline "<runDir>" --durations "<runDir>"`, keeping in-shard concurrency at 1. Failed baselines are for diagnosis only. Without arguments there is no automatic comparison. For missed-case and failure-flag issues found by independent fault fixtures and their fix conditions, see the [system list](../../docs/system-optimization/README.md#browser-regression).

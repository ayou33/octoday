# V03 Node Regression Concurrency

Date: 2026-12-31 (runs); report captured 2027-01-01. Scope: bounded exploration of Node file-level concurrency for the complete regression suite. No test, wrapper, or concurrency default was changed.

## Method

Host and runtime: Windows 11 Pro 10.0.26300 x64, 12th Gen Intel Core i3-12100F with 8 logical CPUs (`os.availableParallelism()` 8), 34,192,400,384 bytes total memory, Node `v24.15.0`. On this host Node's built-in test runner defaults to **7 concurrent file workers** (`max(8 - 1, 1)`) when `--test-concurrency` is omitted. The flag limits test-file processes; child servers, workers, nested runners, and browsers started inside files can raise the OS process count above the worker count.

Current regression inventory computed from the tree at report time: **130 files** (`119` under `tests/*.test.ts` and `11` under `verification/collaboration/*.test.ts`; the counts are recomputed from the current tree, not copied from older baselines). Every analyzed run reports **786 tests, 786 passed, 0 failed, 0 skipped, 0 todo, 0 cancelled**. The V02 baseline had 129 files and 776 tests; `tests/browser-test-environment.test.ts` adds 10 tests and one file.

Commands (from the repository root; wrapper keeps the owned resource registry and post-exit dead-owner sweep):

```text
pnpm test
node scripts/run-regression-tests.ts --test-concurrency=1 'tests/*.test.ts' 'verification/collaboration/*.test.ts'
node scripts/run-regression-tests.ts --test-concurrency=2 'tests/*.test.ts' 'verification/collaboration/*.test.ts'
node scripts/run-regression-tests.ts --test-concurrency=4 'tests/*.test.ts' 'verification/collaboration/*.test.ts'
```

The command arrays recorded by the sampler are in each meta file under [raw/node-experiments/](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/node-experiments/sequence.log). The default invocation passed no explicit concurrency flag. Each mode ran once, sequentially, on an otherwise idle host; resource sampling was every 5 s ([resource-analysis.md](resource-analysis.md)).

## Results

Wall time is the sampler's invocation-to-exit value from each `*.meta.json`; Node's own final `duration_ms` is shown for reference.

| Mode | Worker limit | Wall time | Node `duration_ms` | Exit | Tests | Log / metadata |
| --- | ---: | ---: | ---: | ---: | --- | --- |
| Default (`pnpm test`) | 7 (Node default) | **268,914 ms (268.914 s)** | 268,673.2252 ms | 0 | 786/786 pass | [meta](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/node-experiments/node-default.meta.json), [log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/node-experiments/node-default.log) |
| `--test-concurrency=1` | 1 | **725,674 ms (725.674 s)** | 725,422.1698 ms | 0 | 786/786 pass | [meta](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/node-experiments/node-c1.meta.json), [log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/node-experiments/node-c1.log) |
| `--test-concurrency=2` | 2 | **409,066 ms (409.066 s)** | 408,841.3184 ms | 0 | 786/786 pass | [meta](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/node-experiments/node-c2.meta.json), [log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/node-experiments/node-c2.log) |
| `--test-concurrency=4` | 4 | **282,622 ms (282.622 s)** | 282,403.546 ms | 0 | 786/786 pass | [meta](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/node-experiments/node-c4.meta.json), [log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v03/raw/node-experiments/node-c4.log) |

Relative to default: c1 is 169.9% slower, c2 is 52.1% slower, and c4 is 5.1% slower. No candidate outperformed default.

## Preserved invalid attempt and failure history

`raw/node-experiments/sequence.log` records an initial `default exit=2` line before `c1`, `c2`, `c4`, and the valid `default` run. That first attempt has no corresponding log, metadata, or sampler output under `raw/node-experiments/`; it is treated as an invalid/aborted invocation and excluded from the measurements. It is preserved here rather than silently discarded. The four analyzed runs had no test failures, skips, cancellations, timeouts, non-zero exits, or retries.

## Decision

**Retain the current default (`pnpm test`).** Default is the fastest mode (268.914 s) and passed all 786 tests. Because no candidate beat the current default, none advances to the V03 three-pair qualification gate, and no exact paired qualification series is required. The four runs are single exploration measurements per mode, so they show a large direction and peak-resource indication, not variance or percentile estimates. c4 passed this time (unlike V01's c4 failure), but it remains slower than default and does not justify a change; the historic X2 failure is still unresolved, not proven fixed by one pass.

## Related

- [Static audit of Node concurrency and discovery](node-analysis.md)
- [Resource peaks and sampler caveats](resource-analysis.md)
- [V03 overview and decisions](README.md)

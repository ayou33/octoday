# V04 Affected Verification

> Historical run paths in this phase refer to the [archived snapshot](https://github.com/ayou33/octoday/tree/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v04). See the [retention policy](../README.md) for local fixtures and current validation.

V04.1 closeout: all four P0 and four P1 findings are resolved in [v041-closeout.md](v041-closeout.md); V04 is formally closed.

Date: 2027-01-01. Status: Implemented (V04 planning, local affected execution, map coverage, historical replay, and performance evidence delivered; V05 has not started).

This directory records V04 for [Development Verification Efficiency](../../docs/system-optimization/verification-efficiency.md#v04--reduce-work-during-development). It adds an explainable, read-only affected-verification planner and a local executor while preserving formal acceptance through full regression and serial browser acceptance.

Final complete acceptance rerun: `pnpm test` passed 828/828 in 248.6 s after B1 regex fixes and the added rename regression ([raw/pnpm-test-final.log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v04/raw/pnpm-test-final.log)); earlier final rerun passed 827/827 in 236.3 s. Docs/i18n checks passed 11/11 ([raw/docs-tests.log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v04/raw/docs-tests.log)). The B1 fix and focused rename recheck are recorded in [independent-review.md](independent-review.md).

## Delivered

- **Verification map**: data-only [`scripts/verification-map.json`](../../scripts/verification-map.json), validated by the planner. It defines 23 modules, 53 `publicCore` patterns, 8 tooling entries, and 4 documentation roots. Module owners declare source patterns, Node/browser tests, optional one-hop related modules, and checks; test owners update entries when tests are added, moved, or retired.
- **Read-only planner (`pnpm verify:plan`)**: `scripts/verify-change.ts` computes affected modules, reasons, checks, Node/browser tests, full-fallback reasons, skipped scope, unclassified tests, deleted-test dispositions, estimates, commands, and remaining formal checks. Default mode selects staged/unstaged/untracked changes; `--base`, `--commit`, `--range`, `--file`, `--json`, `--no-browser`, and `--out` are supported. It writes nothing except an explicitly requested `--out` plan file, and never runs builds, tests, or services.
- **Local executor (`pnpm verify:affected`)**: `scripts/verify-change.ts --execute` / `scripts/verify-execute.ts` runs the plan in a fresh report directory with logs, JSON/text reports, input/dist identity snapshots, staleness checks, cleanup, and exit codes 0 (pass/no changes/docs-only), 1 (check/test failure), 2 (planning/usage/report path), 3 (build/infra/cleanup), 4 (stale inputs/dist), 5 (incomplete scope). Build runs once before checks/tests; Node uses the regression wrapper; browser uses the serial runner with affected file selection, never parallel/shard modes.
- **Execution boundaries**: local and docs-only runs report `local_pass` / `docs_only` with `formalComplete: false` and list full Node regression and full browser acceptance in `remainingFormal`. Full fallback invokes the actual full `pnpm test` wrapper and full serial browser entry with reasons and can report `full_pass` with `formalComplete: true` when everything passes. `--no-browser` explicitly skips browser work, marks the report incomplete, lists skipped scope, leaves browser acceptance in `remainingFormal`, and exits 5 when a Browser check was actually required (it exits 0 only when no Browser check was planned); failure/stale precedence is preserved. Local affected results are never formal acceptance evidence.
- **Map maintenance**: keep `scripts/verification-map.json` synchronized with tests and source ownership. Changed runnable tests are always selected directly; new unclassified tests are reported and must be mapped; deleted mapped tests require an owner disposition; unmatched source paths and `publicCore` matches force conservative full fallback with reasons. Keep `publicCore` exceptions explicit and narrow; do not add blanket `tests/**` or `src/**` fallbacks.

## Evidence

| Area | Result | Report / raw evidence |
| --- | --- | --- |
| Planner | Read-only discovery/map validation/scope/fallback/estimates/CLI; 23 planner tests covered in the combined suite | [planner.md](planner.md), [raw/replay/](raw/replay/) |
| Executor | Local execution, full fallback, `--no-browser`, stale detection, report/cleanup and exit codes; planner+executor suite 41/41 passed (23.973 s; historical before V04.1) | [executor.md](executor.md), [raw-tests.log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v04/raw-tests.log) |
| Map coverage | 23 modules, 53 `publicCore`, 8 tooling entries, 4 docs roots; 0 unclassified tests in the current map snapshot | [mapping-coverage.md](mapping-coverage.md) |
| Historical replay | 40 non-merge commits; 207/207 necessary human checks matched, 0 missed; uncertain file checks 52/53; full fallback 22/40 (55.0%); after related-list trim over-selection fell from 781 to 273 selected tests on non-doc non-full feature commits (extras 94.5% to 84.2%) | [historical-replay.md](historical-replay.md), [historical-replay.json](historical-replay.json) |
| Performance | Local scenario medians: plans 104.3 s (~90.0% saving), UI 114.6 s (~89.0%), i18n 38.4 s (~96.3%), style 143.6 s one sample (~86.3%) vs full reference ≈1045.5 s | [performance.md](performance.md), [raw/perf/](https://github.com/ayou33/octoday/tree/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v04/raw/perf) |
| Full reference (historical V04; V04.1 uses 858/858 in `v041-pnpm-test.log`) | Build 15.21 s; full Node 827/827 (252.228 s); full browser serial run `20270101T103942Z-5b6fcdca` 53 files/123 cases (777.142 s) | [build.log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v04/build.log), [raw/pnpm-test.log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v04/raw/pnpm-test.log), [raw/final-browser-serial/run/manifest.json](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v04/raw/final-browser-serial/run/manifest.json) |

### Historical replay findings to follow up

The replay validates path-scope selection accuracy only; it does not execute historical tests. It found 0 missed necessary checks. Open map/planner work for maintainers:

- 10 unique historical verification report/probe paths are unmatched and force conservative full fallback (`verification/t01/*.md`, `verification/t01/inventory.json`, `verification/collaboration/REPORT.md`, `verification/resource-access/real-engine-probe.ts`); `dbbd9f3` falls back solely because of the probe path.
- Module test lists remain broad and module checks always include `build`, `style`, and `i18n` even when no CSS/i18n input changed; remaining `knowledge-reuse -> experiences` related link also adds tests. Non-doc non-full feature commits still select 273 tests against 43 necessary test-file expectations (230 extras, 84.2%).
- Feature-module fallback remains 16/27 (59.3%), above the 30% investigation threshold; it is driven by public-core paths (including shared styles/contracts/API/storage), package/lock changes, shared fixtures, and the unmatched verification path; pure module-only commits fall back 0/11.
- Sample has no renames and no deleted runnable tests; deleted/renamed test disposition was not exercised. Only three deleted documentation files occurred.

## Limits

- V05 (CI observation and rollout) has not started; `verify:affected` is a local development tool and no CI requirement or new default was introduced.
- Local scenario measurements use explicit `--file` selection against the frozen working tree, not actual per-scenario source mutation or failure injection; the full reference is shared across scenarios, and the style scenario has one sample.
- Formal acceptance remains full `pnpm test` and serial `pnpm test:browser` / `pnpm test:browser:serial`; local results never replace them. `--no-browser` outcomes remain incomplete with outstanding formal browser acceptance.
- V03 open risks remain: X1/X2 child-process exit `3221226505`, X3 co-location-only serial groups, and the parallel-only 3-shard `management-access.spec.ts` failure. Browser execution in V04 stays serial.
- Planner and executor reports are historical implementation records; this README reflects the integrated V04 state.

## Raw evidence

- [raw-tests.log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v04/raw-tests.log) — combined planner and executor test log (41 passed).
- [raw/replay/expectations.json](raw/replay/expectations.json), `raw/replay/<sha>.plan.json`, and `raw/replay/plans-before-*` — replay expectations and before/after plan snapshots.
- [raw/perf/](https://github.com/ayou33/octoday/tree/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v04/raw/perf) — per-scenario plans, reports, command logs, and browser run outputs.
- [raw/pnpm-test.log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v04/raw/pnpm-test.log), [raw/final-browser-serial/](https://github.com/ayou33/octoday/tree/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v04/raw/final-browser-serial) — full reference evidence.

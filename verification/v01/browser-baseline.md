# V01 Browser Serial Baseline

Measured: 2026-12-31 (UTC+08:00), locally on `PC001`, working tree at revision `442d5d1eb0eb2baf50cce9ff8e724bf1bad78845`.

Scope: the browser portion of [V01](../../docs/system-optimization/verification-efficiency.md) — record the environment and frozen build, then run one fresh complete structured serial browser baseline with `node scripts/browser-tests.ts --mode serial --out <run directory>`. No product code, tests, scripts, `package.json`, or documentation outside `verification/v01/` was changed. Build output under `dist/` is expected.

Result: **the single run failed** with exit code 1 (one failed case in 53 files / 122 cases). The original result and failure are preserved below; no retry or diagnostic rerun was performed. This run is **not** a qualified green baseline.

## Environment and inputs

| Fact | Value |
| --- | --- |
| Host | `PC001` |
| OS | Microsoft Windows 11 Pro (`Microsoft Windows 11 专业版`) version `10.0.26300`, 64-bit (`win32`, `x64`) |
| CPU | 12th Gen Intel(R) Core(TM) i3-12100F; 4 cores, 8 logical processors; 3302 MHz; `os.availableParallelism() = 8` |
| Memory | 34,192,400,384 bytes total (~31.85 GiB); 9,157,730,304 bytes free (~8.53 GiB) at pre-build capture; 9,226,260,480 bytes free at runner manifest initialization |
| Runtime | Node `v24.15.0` (V8 `13.6.233.17-node.48`), pnpm `12.5.1`, Playwright Core `1.65.1`, Git `2.45.1.windows.1` |
| Browser | `C:/Program Files/Google/Chrome/Application/chrome.exe`, Chrome `159.0.8154.113` (Windows FileVersion/ProductVersion), 4,819,096 bytes, SHA-256 `15462c6d9bfd83f047f47944637c605a0493e0dd973007d936a36678d6c001d4`; selected from the built-in path list, `OCTODAY_BROWSER`/`FRONT_DAY_BROWSER` unset |
| Git revision | `442d5d1eb0eb2baf50cce9ff8e724bf1bad78845` on `main` |
| Working tree before measurement | dirty: `M docs/system-optimization/README.md`, `?? docs/system-optimization/verification-efficiency.md`, `?? verification/v01/` (pre-existing V01 work; no product changes) |
| Source inputs digest | `01daed368832cd6b1d35cd0a0eaf1a3834335b7832f1d4b693e47fd40fa1f6e4` (`captureSourceInputs`; server/shared/src/tests-browser/fixtures and browser tooling) |
| `package.json` / `pnpm-lock.yaml` | SHA-256 `f2ef2e602961f319bacb00e60c081f569f64905d3475418a81bf3a273971f7c8` / `6e6a6ed7857447c06ded0472aa256a1153dd1ff31059a88a3292efb1092a39eb` |
| Frozen `dist/` | SHA-256 `67730a00efebaf179847db0319669d90da73e291e2e43e139ce318ad833242f9`, 123 files, 7,324,070 bytes; identical before and after `pnpm build`, and unchanged after the run |
| Runner product digest | `a655a3c8aa559e0d190dcfc8f0b5748551d78bacd4fccff6b8dae05664619492` |
| Browser inventory | 53 `tests/browser/*.spec.ts` files; sorted-list SHA-256 `7b8ced6aab71e8aad3a59d02ed862258c70df0afb0f273c89b5f166df2751fac`; 122 cases discovered in the run report |

Source inputs and frozen `dist/` were rechecked at `2026-12-31T09:05:13.214Z` after the run: both digests matched. `input-freeze-check.json` records this check.

The runner's built-in `detectBrowser` left `environment.browserVersion` as `null` because it derives the version from a path segment; the exact version above was collected separately from the executable's Windows version resource before the build. No other environment override was set for browser, notifications, or collaboration notices.

## Build

Exact command: `pnpm build` (cwd `Z:/Workspace/git@hub/front-day`), run once before the baseline.

| Field | Value |
| --- | --- |
| Started | `2026-12-31T08:49:11.087Z` |
| Finished | `2026-12-31T08:49:34.475Z` |
| Elapsed | 23.376 s (23,376 ms) |
| Exit code | 0 |
| Failures | none; `tsc --noEmit` passed |
| Warnings | 2 Rollup warnings in `zod` v4 `util.js` / `regexes.js` about `@__PURE__` comment annotations that Rollup cannot interpret (comments removed); Vite built 2,229 modules, `built in 5.23s` |
| Build log | [`raw/browser-serial/build.log`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/browser-serial/build.log) (15,477 bytes); metadata in [`build.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/browser-serial/build.json) |

The build output was frozen for the run; no rebuild occurred during the suite. The dist digest was identical before and after the build, so the frozen output matches the pre-existing dist as well as `build.json`.

## Serial baseline run

Exact command:

```text
node scripts/browser-tests.ts --mode serial --out verification/v01/raw/browser-serial/run
```

The wrapper spawned `Z:\Program Files\nodejs\node.exe scripts/browser-tests.ts --mode serial --out verification/v01/raw/browser-serial/run` with cwd `Z:/Workspace/git@hub/front-day`. No timeout override, retry, ordering change, serial-group change, or parallelism was added. `mode=serial`, `concurrency=1`, `shardCount=1`, `maxParallel=1` (manifest defaults), and the serial-groups setting is not applied to serial mode.

| Field | Value |
| --- | --- |
| Run ID | `20261231T085026Z-42afe1ea` |
| Started (outer invocation) | `2026-12-31T08:50:26.555Z` |
| Ended (outer invocation) | `2026-12-31T09:02:59.450Z` |
| Full elapsed from invocation | 752.895 s (752,895 ms) |
| Runner wall time (`manifest.wallMs`) | 752.298 s (752,298.253 ms) |
| Shard duration | 751.476 s (751,475.629 ms) |
| Report `run_complete.durationMs` | 751.314 s (751,314.072 ms) |
| Exit code | 1 (`signal=null`) |
| Build + this run | 776.271 s (23.376 s build + 752.895 s run) |
| Independent verifier | ran, exit code 1, `passed=false`; structural/failure-marker check failed because the run failed (no baseline supplied) |
| Cleanup | `cleanup.ok=true`; runner cleanup and post-run residual checks passed |
| Acceptance | `mode=formal`, `formalEquivalence=false`, `qualified=false`; note: `Formal serial run failed acceptance: there are skipped/todo/cancelled/timed-out/failed cases or cleanup errors; independent verification failed; cannot serve as a qualified baseline or formal acceptance conclusion` |

Time waiting for the slowest shard is **not applicable**: this was a single-shard serial run. The 0.597 s between outer elapsed and runner wall is Node startup and wrapper/process teardown outside the runner's own wall measurement. The 0.823 s difference between runner wall and shard duration covers runner initialization, independent verification, and final manifest handling; the shard duration exceeds the sum of file durations by 6.624 s (744.851 s sum vs 751.476 s shard).

### Result counts and inventory

| Metric | Count |
| --- | ---: |
| Discovered browser files | 53 |
| File summaries / file-complete records / file starts | 53 / 53 / 53 |
| Missing or unassigned files | 0 / 0 |
| Cases | 122 |
| Passed cases | 121 |
| Failed cases | 1 |
| Skipped / TODO / cancelled / timed out | 0 / 0 / 0 / 0 |
| Files passed | 52 |
| Files failed | 1 |
| Per-file duration sum | 744.851 s; mean 14.054 s, median 10.355 s, min 2.810 s, max 54.223 s |

The report contains 293 events, including `run_start`, 122 `case` records, 53 `file_summary` records, 53 `file_complete` records, and one `run_complete`. No notification log was written.

### Failure (first attempt, preserved)

- **File:** `tests/browser/approval-position.spec.ts` (file duration 16.636 s; 2 cases: 1 passed, 1 failed)
- **Case:** `Claude permission check keeps timing after reload and auto-deny shows its reason` (line 45; duration 12,597.243 ms)
- **Outcome:** `fail`, file outcome `fail`, file exit code 1
- **Error:** `locator.click: Timeout 8500ms exceeded` while clicking `.event-item summary` filtered by `Claude Code 已自动拒绝此操作`, at `tests/browser/approval-position.spec.ts:66:97`. Playwright reported `<div class="log-toolbar">…</div> intercepts pointer events` after the element was visible, enabled, stable, and scrolled into view. The case runs after reload at a 390×580 viewport.
- **Effect:** no retry was performed. The run completed all 53 files and is preserved as a complete failed serial run. No diagnosis or isolated rerun was performed as part of this task, so the cause is not classified as a product layout defect or a test interaction issue. It should be taken into the V01 isolation audit with the `.log-toolbar` overlap at the narrow viewport as the first observed factor.
- **Evidence:** [`run/reports/shard-0.jsonl`](raw/browser-serial/run/reports/shard-0.jsonl), [`run/logs/shard-0.stdout.log`](raw/browser-serial/run/logs/shard-0.stdout.log), [`run/logs/verify.log`](raw/browser-serial/run/logs/verify.log), and [`summary.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/browser-serial/summary.json) (`results.failures`).

The independent verifier exited 1 and listed 11 errors, all consequences of the failure and nonzero exits: `manifest_nonzero_exit`, `manifest_status_failed`, `manifest_errors`, `shard_nonzero_exit`, `shard_status_failed`, `run_complete_failed`, two `run_summary_failed` entries, `file_failed`, `file_nonzero_exit`, and `test_failed`. Its one warning was the expected `diagnostic_only` note that no baseline was supplied.

### Slowest files

Durations are from the manifest's `fileDurations` and match structured `file_summary.durationMs`. Full per-file durations, case counts, outcomes, and per-case durations are in [`summary.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/browser-serial/summary.json) and [`summary.concise.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/browser-serial/summary.concise.json).

| File | Duration | Cases | Outcome |
| --- | ---: | ---: | --- |
| `tests/browser/task-dialog.spec.ts` | 54.223 s | 8 | pass |
| `tests/browser/pipeline.spec.ts` | 43.189 s | 1 | pass |
| `tests/browser/tasks.spec.ts` | 39.777 s | 7 | pass |
| `tests/browser/projects.spec.ts` | 36.743 s | 6 | pass |
| `tests/browser/run-exec-meta.spec.ts` | 31.942 s | 6 | pass |
| `tests/browser/task-notifications.spec.ts` | 30.084 s | 6 | pass |
| `tests/browser/collaboration.spec.ts` | 29.233 s | 3 | pass |
| `tests/browser/progress.spec.ts` | 27.010 s | 4 | pass |
| `tests/browser/task-creation-ux.spec.ts` | 26.650 s | 3 | pass |
| `tests/browser/knowledge-reuse.spec.ts` | 23.575 s | 2 | pass |
| `tests/browser/knowledge-reuse-wrapup.spec.ts` | 22.023 s | 2 | pass |
| `tests/browser/run-delivery.spec.ts` | 19.766 s | 2 | pass |
| `tests/browser/cursor-mcp-overview.spec.ts` | 19.406 s | 2 | pass |
| `tests/browser/execution-observation.spec.ts` | 17.250 s | 3 | pass |
| `tests/browser/continuation-handoff.spec.ts` | 16.763 s | 4 | pass |

The slowest cases were the single `pipeline.spec.ts` case at 43.185 s, the primary `knowledge-reuse.spec.ts` end-to-end case at 18.501 s, the independent HTTPS collaborator case in `collaboration.spec.ts` at 17.507 s, and the live-facts case in `run-delivery.spec.ts` at 16.565 s. The failed `approval-position.spec.ts` file was next after the 15 files above at 16.636 s.

## Process and memory sampling

Method: a temporary wrapper owned the exact runner process (PID 11496), spawned a PowerShell `Get-CimInstance Win32_Process` snapshot 1 s after spawn, then every 10 s, and recorded 68 valid snapshots (0 failed). Each snapshot recorded system-wide `node`/`chrome`/`msedge`/`headless_shell` counts and working-set sums and the descendant tree rooted at the runner PID using `ParentProcessId`. Raw snapshots are in [`process-samples.jsonl`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/browser-serial/process-samples.jsonl) (298,240 bytes; metadata in [`run.meta.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/browser-serial/run.meta.json)).

| Measurement | Peak / value |
| --- | --- |
| Run-owned process tree | 52 processes, 2,403,799,040 bytes (~2.24 GiB) working set at 697.3 s (sample index 63) |
| Tree composition at that sample | 18 `node.exe`, 17 `conhost.exe`, 8 `chrome.exe`, 6 `cmd.exe`, 3 `taskkill.exe` |
| Tree group peaks (separate samples) | `node`: 18 processes, 1,616,125,952 bytes (~1.51 GiB); `chrome`: 11 processes, 929,964,032 bytes (~0.87 GiB) |
| System-wide `node` peak | 37 processes, 3,642,421,248 bytes (~3.39 GiB) at 697.3 s; includes pre-existing unrelated Node processes (~2.0 GiB baseline) |
| System-wide `chrome` peak | 27 processes, 2,381,492,224 bytes (~2.22 GiB) at 79.3 s; includes pre-existing desktop Chrome |
| System-wide node+chrome+msedge peak | 5,663,240,192 bytes (~5.27 GiB) at 697.3 s |
| Minimum free physical memory | 8,464,998,400 bytes (~7.88 GiB) at 79.3 s |
| Samples | 68 valid; first at +2.064 s, last interval sample at +742.378 s |

Limitations: these are point-in-time working-set snapshots, not per-process peak memory or CPU time; children shorter than the 10 s interval can be missed. The PowerShell sampler itself runs outside the runner tree but adds system load and its own process count. The intended post-exit sample was skipped because an interval sample was still in flight when the runner closed; the independent residual snapshot below covers post-exit cleanup. System-wide Node and Chrome totals include unrelated workstation processes observed in the baseline snapshot.

## Residual cleanup and isolation check

Baseline before the run: 36 relevant processes (`node`/`chrome`/`msedge`) and 40 matching temp entries (16 `front day test-*` directories, 11 `playwright_chromiumdev_profile-*` directories, and other `octoday-*` files/directories). Snapshot files: [`residual-baseline.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/browser-serial/residual-baseline.json) and [`residual-after-run.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/browser-serial/residual-after-run.json).

After the run, and again after removing temporary tooling:

- No new temp entries or browser profiles relative to baseline; no baseline temp entries disappeared.
- No `node_modules/.handoff-downloads-*` directories were created.
- No test-owned Node services, browser processes, or orphan processes remained. The single new process in the after-run snapshot was the snapshot command itself (`node --input-type=module`).
- Runner cleanup records all passed: report present (152,663 bytes), stdout/stderr captured, durations present (5,743 bytes), no notification log written (`notifications-silent`), 0 active child processes, and orphan-process scan `none`.
- Temporary tooling outside the repository was removed after recording its size: `%TEMP%/v01-browser-tools` (24,539 bytes: wrapper/sampler and analysis scripts) and `/tmp/v01-browser-analysis.out` (26,076 bytes). Unrelated pre-existing processes and temp entries were not stopped or removed.

No residual resource was attributed to the test run. The full ledger is [`cleanup.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/browser-serial/cleanup.json).

## Artifacts and sizes

All artifacts are under [`verification/v01/raw/browser-serial/`](raw/browser-serial/). The raw directory totals 768,363 bytes before this markdown report.

| Artifact | Bytes | Purpose |
| --- | ---: | --- |
| [`manifest.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/browser-serial/manifest.json) and [`run/manifest.json`](raw/browser-serial/run/manifest.json) | 30,915 each | Preserved manifest copy and original runner manifest |
| [`summary.concise.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/browser-serial/summary.concise.json) | 26,076 | Concise machine-readable result, timing, identity, peaks, artifacts |
| [`summary.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/browser-serial/summary.json) | 137,598 | Full structured summary including per-file/per-case data and failure details |
| [`run/reports/shard-0.jsonl`](raw/browser-serial/run/reports/shard-0.jsonl) | 152,663 | Structured reporter output |
| [`run/reports/shard-0.durations.jsonl`](raw/browser-serial/run/reports/shard-0.durations.jsonl) | 5,743 | Per-file duration reporter output |
| [`run/logs/shard-0.stdout.log`](raw/browser-serial/run/logs/shard-0.stdout.log) | 18,402 | Large console log kept in the run directory |
| [`run/logs/shard-0.stderr.log`](raw/browser-serial/run/logs/shard-0.stderr.log) | 267 | Runner stderr (`MaxListenersExceededWarning` only) |
| [`run/logs/verify.log`](raw/browser-serial/run/logs/verify.log) | 1,767 | Independent verifier output |
| [`run.log`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/browser-serial/run.log) | 3,790 | Outer runner console output |
| [`process-samples.jsonl`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/browser-serial/process-samples.jsonl) | 298,240 | 68 process-tree/memory snapshots |
| [`run.meta.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/browser-serial/run.meta.json) | 3,295 | Exact command, timings, exit code, sampling metadata |
| [`environment.pre-build.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/browser-serial/environment.pre-build.json) | 6,935 | Pre-build environment, source/dist digests, inventory |
| [`environment.host.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/browser-serial/environment.host.json) | 721 | Supplemental OS/hardware identity |
| [`build.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/browser-serial/build.json) / [`build.log`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/browser-serial/build.log) | 1,410 / 15,477 | Build timing, digests, warnings / full build output |
| [`input-freeze-check.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/browser-serial/input-freeze-check.json) | 428 | Post-run source/dist digest check |
| [`cleanup.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/browser-serial/cleanup.json) | 2,759 | Residual comparison and removal ledger |
| [`residual-baseline.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/browser-serial/residual-baseline.json) / [`residual-after-run.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/browser-serial/residual-after-run.json) | 30,359 / 603 | Before/after process and temp snapshots |

## Gaps and follow-ups

- **No green baseline obtained.** The single complete run failed on `approval-position.spec.ts`; no retry, isolated rerun, or diagnostic run was performed, so V01 still lacks a fresh qualified green serial baseline on this revision and build. Re-running after fixing the failure would start a new baseline series; this failed attempt must remain recorded in developer-wait and recovery totals.
- **Failure not classified.** The observed `.log-toolbar` pointer interception at 390×580 should be reproduced in the V01 isolation audit (same file alone, narrow viewport, scroll and toolbar state) before attributing it to product layout or test interaction.
- **Single timing sample.** One complete run only; no median, worst-run spread, or repeatability estimate. The failure occurred in case 2 while all 53 files still ran to completion, so the 752.9 s duration is a full-inventory run, but it is not a green-run cost.
- **Browser version not captured by the runner.** `manifest.environment.browser.version`/`browserVersion` are `null`; the exact Chrome version had to be collected from the executable's Windows version resource. The runner's path-based detector does not read that resource.
- **Sampling limits.** 10 s snapshot interval, point-in-time working sets rather than peaks, no per-process CPU time, and no post-exit sample in the JSONL series (covered by the separate residual snapshot). System-wide memory totals include unrelated workstation processes.
- **Build warnings.** Two Rollup comment-annotation warnings from `zod` v4 were emitted; they did not fail the build.
- **Runner stderr warning.** `MaxListenersExceededWarning: ... 11 end listeners added to [TestsStream]` appeared; no functional failure was observed.

## Raw evidence references

- [`raw/browser-serial/summary.concise.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/browser-serial/summary.concise.json) — concise machine-readable result.
- [`raw/browser-serial/summary.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/browser-serial/summary.json) — complete structured summary.
- [`raw/browser-serial/run/`](raw/browser-serial/run/) — original run directory with full logs and reports (`manifest.json`, `reports/`, `logs/`).
- [`raw/browser-serial/manifest.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/browser-serial/manifest.json) — preserved manifest copy.
- [`raw/browser-serial/cleanup.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/browser-serial/cleanup.json) — residual and cleanup ledger.

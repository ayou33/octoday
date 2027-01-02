# V01 Regression Baseline

Measured: 2026-12-31 (UTC+08:00), locally on `PC001`, working tree at revision `442d5d1eb0eb2baf50cce9ff8e724bf1bad78845`.

Scope: the regression-measurement portion of [V01](../../docs/system-optimization/verification-efficiency.md) — run the complete `pnpm test` inventory with Node's default file concurrency and with explicit `--test-concurrency=1`, `=2`, and `=4`. Browser tests were not run. No product code, tests, scripts, `package.json`, or documentation outside `verification/v01/` was changed.

## Environment and inputs

| Fact | Value |
| --- | --- |
| OS | Windows 11 Pro 10.0.26300 (`win32`, `x64`) |
| CPU | 12th Gen Intel(R) Core(TM) i3-12100F, 8 logical processors, 3302 MHz; `os.availableParallelism() = 8` |
| Memory | 34,192,400,384 bytes total (~31.85 GiB); 7,508,828,160 bytes free (~6.99 GiB) at measurement start |
| Runtime | Node v24.15.0, pnpm 12.5.1, Git 2.45.1.windows.1, Git Bash (MINGW64_NT-10.0-26300) |
| Host | `PC001` |
| Git revision | `442d5d1eb0eb2baf50cce9ff8e724bf1bad78845` on `main` |
| Working tree at start | dirty: `M docs/system-optimization/README.md`, `?? docs/system-optimization/verification-efficiency.md` — only these two system-optimization doc changes |
| Build | none performed for this measurement; Node executes TypeScript directly |
| Inventory | 121 files: 110 `tests/*.test.ts` + 11 `verification/collaboration/*.test.ts`; sorted-list SHA-256 `c3521c8f2b3e4900586dced47acac638e8340b9f7c6cf8e848f9b54e487c1b4c` |

Working tree was re-checked after the runs: only the two pre-existing doc changes plus the new untracked `verification/v01/` outputs.

## Result table

All runs were sequential on the same host and environment. Wall time includes Node process startup, execution, and exit. Timeouts were not changed and retries were not enabled.

| Mode | Logical command | Start (UTC+08:00) | End (UTC+08:00) | Wall time | Exit | Tests | Pass | Fail | Skipped | Todo | Cancelled | Residue |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| default (Node default concurrency) | `node --test tests/*.test.ts verification/collaboration/*.test.ts` | 16:19:23 | 16:23:09 | 226.3 s (226,313 ms) | 0 | 718 | 718 | 0 | 0 | 0 | 0 | none observed |
| `--test-concurrency=1` | `node --test --test-concurrency=1 tests/*.test.ts verification/collaboration/*.test.ts` | 16:23:40 | 16:33:24 | 583.3 s (583,329 ms) | 0 | 718 | 718 | 0 | 0 | 0 | 0 | none observed |
| `--test-concurrency=2` | `node --test --test-concurrency=2 tests/*.test.ts verification/collaboration/*.test.ts` | 16:33:45 | 16:39:24 | 338.8 s (338,758 ms) | 0 | 718 | 718 | 0 | 0 | 0 | 0 | none observed |
| `--test-concurrency=4` | `node --test --test-concurrency=4 tests/*.test.ts verification/collaboration/*.test.ts` | 16:39:48 | 16:43:40 | 231.8 s (231,789 ms) | 1 | 717 | 716 | 1 | 0 | 0 | 0 | 1 temp dir (removed after recording) |

Node's internal `duration_ms` totals were 226,178.1 ms, 583,207.7 ms, 338,637.6 ms, and 231,672.5 ms respectively; difference from wall time is process startup/teardown. The c4 `tests` count is 717 because Node reported 716 passing cases plus one failed file-level test; the two registered cases in the failed file did not emit case-level events.

Timing comparison (single runs, no variance estimate):

- Default vs `--test-concurrency=1`: 226.3 s vs 583.3 s — 61.2% lower wall time (2.58x).
- `--test-concurrency=2` vs `=1`: 338.8 s vs 583.3 s — 41.9% lower.
- `--test-concurrency=4` vs `=1`: 231.8 s vs 583.3 s — 60.3% lower, but the run failed.
- Default vs `=2`: 226.3 s vs 338.8 s — 33.2% lower.
- Default vs `=4`: 226.3 s vs 231.8 s — default was 2.4% faster; `=4` failed.

### Commands actually executed

To obtain per-file durations without adding repository scripts, each command added a passive JSONL reporter located outside the repository:

```text
node --test [--test-concurrency=N] \
  --test-reporter=spec --test-reporter-destination=stdout \
  --test-reporter=file:///C:/Users/ayooo/AppData/Local/Temp/v01-tools/reporter.mjs \
  --test-reporter-destination=Z:/Workspace/git@hub/front-day/verification/v01/raw/run-<label>.events.jsonl \
  tests/*.test.ts verification/collaboration/*.test.ts
```

`spec` is Node's default reporter in this environment. The temporary reporter and analysis scripts were outside the repository and removed after producing the report. Bash expanded the two globs to the 121 inventory files.

## Test classification

Classification is based on source evidence, not duration:

- **pure logic (57 files)** — no import/spawn of `tests/support.ts`, no temporary server or child process; includes pure functions, file-based checks, and local-storage-only checks.
- **service-heavy (60 files)** — imports `tests/support.ts` (starts a temporary OctoDay HTTP service or harness) or `verification/collaboration/helpers.ts` (creates a temporary directory, SQLite `Store`, and `CollaborationService`; some bind listeners), or starts a child process directly.
  - 49 files import `tests/support.ts`.
  - 8 additional collaboration verification files import `verification/collaboration/helpers.ts`.
  - `tests/collaboration-list.test.ts` starts a collaboration listener.
  - `tests/credential-access-matrix.test.ts` spawns child processes via `execFile`.
  - `tests/process-cleanup.test.ts` spawns a child via `CommandProcess`.
- **nested-runner (4 files)** — spawns a nested Node runner, browser runner/verification CLI, or project script:
  - `tests/browser-test-cli.test.ts` — `spawnSync(node, scripts/browser-tests.ts)`
  - `tests/browser-test-report.test.ts` — `spawnSync(node, scripts/browser-test-verify.ts)` and fixture test scripts
  - `tests/browser-test-runner.test.ts` — `spawnSync(node, scripts/browser-tests.ts)`
  - `tests/browser-test-verify-cli.test.ts` — `spawnSync(node, scripts/browser-tests.ts)` and `scripts/browser-test-verify.ts`

Total: 57 + 60 + 4 = 121 files. Full per-class file lists are in [`regression-baseline.json`](regression-baseline.json).

### Aggregate per-file durations by class

Values are sums of file-level durations reported by Node's `test:complete` events. They include contention while running in parallel, so their sums exceed wall time under concurrency. Serial (`--test-concurrency=1`) is the cleanest reference for per-file cost.

| Mode | Pure logic (57) | Service-heavy (60) | Nested-runner (4) | Sum of file durations |
| --- | ---: | ---: | ---: | ---: |
| default | 114.9 s | 982.0 s | 225.6 s | 1,322.5 s |
| `=1` | 34.2 s | 479.2 s | 69.8 s | 583.2 s |
| `=2` | 45.1 s | 543.8 s | 87.0 s | 675.9 s |
| `=4` | 62.0 s | 647.0 s | 131.0 s | 840.0 s |

At serial concurrency the shares are pure logic 5.9%, service-heavy 82.2%, nested-runner 12.0%. At `=1`, class medians (max) were: pure logic 0.27 s (8.33 s), service-heavy 3.59 s (77.91 s), nested-runner 25.25 s (39.38 s).

Slowest files at serial concurrency (`=1`): `tests/task-notifications.test.ts` 77.9 s, `tests/runs.test.ts` 49.3 s, `tests/browser-test-cli.test.ts` 39.4 s, `tests/web-login-browser.test.ts` 33.6 s, `tests/engines.test.ts` 26.2 s. At default concurrency the slowest were `tests/browser-test-cli.test.ts` 122.3 s, `tests/task-notifications.test.ts` 95.7 s, `tests/runs.test.ts` 88.1 s, `tests/browser-test-report.test.ts` 80.4 s, `tests/web-login-browser.test.ts` 65.0 s — showing substantial contention inflation under default concurrency.

## Notable failures

`--test-concurrency=4` failed with exit code 1:

- File: `tests/web-login-browser.test.ts`
- Node event: file-level `test:complete` / `test:fail`, `nesting: 0`, duration 2060.8377 ms
- Error exposed by Node: `ERR_TEST_FAILURE`, `failureType: testCodeFailure`, message `test failed`
- No case-level failure event; no underlying stack, child stderr, or cause beyond the generic message was surfaced in spec output or reporter events.
- Result: 716 passing cases + 1 failed file. The file contains two registered cases; neither reported a case-level result in this run.
- Same file passed in default (65.0 s), `=1` (33.6 s), and `=2` (35.7 s).
- Residue: one temporary directory `front day test-DkklYu` created 16:42:22–16:42:24 remained because harness cleanup did not run on the file-level abort. No child processes or browser profiles remained. The directory was removed after recording; final temp inventory matches baseline.
- Not rerun, to preserve a single-attempt measurement without retries or a green retry replacing the failed run.

No other failures were observed in the four runs. All runs had 0 skipped, 0 todo, and 0 cancelled.

## Cleanup and isolation observations

- Baseline snapshot: 7 matching Node processes (workspace stdio servers, project tooling, TypeScript servers) and 29 pre-existing temp entries matching `front day test-*`, `octoday-*`, and `octoday-collab-*`.
- After default, `=1`, and `=2`: no new matching Node processes and no new temp entries. After `=4`: no new Node processes, one new temp directory (above), removed after recording. Final state: no new processes, no new temp entries, no `octoday-web-login-*` profiles, no test browser processes.
- Unrelated processes were not stopped or modified.
- Notification/default isolation check: `tests/support.ts` defaults spawned services to `OCTODAY_TEST_NOTIFICATIONS=silent` and `OCTODAY_DISABLE_COLLAB_NOTICES=1`; no inventory test spawns a service in `record`/`real` mode. Occurrences of `127.0.0.1:4317` in inventory files are URL/origin literals for prompts and assertions, not listener bindings; `support.ts` uses `FRONT_DAY_PORT=0`.
- Violations flagged (not fixed):
  - `tests/web-login-browser.test.ts` / `tests/support.ts` harness cleanup did not execute when the file aborted at file level, leaving one temporary directory; no owning process remained.
  - The `=4` file-level failure had no actionable error detail; its cause is unresolved.
- Raw logs were scanned for common real credential patterns (`sk-`, `ghp_`, `AKIA`, private-key headers, Slack tokens) and none were found; test output contains only synthetic fixture strings.

## Gaps

- One run per mode only; no repeats, medians, or variance estimate.
- Default concurrency was Node's unspecified default; this host reports `availableParallelism = 8`.
- The temporary outside-repo reporter adds two CLI flags and a JSONL write per event; overhead was not separately measured. Timeouts and test behavior were untouched.
- Timings reflect an active developer workstation with unrelated background processes; runs were sequential with no other heavy tests started by this task.
- Per-file durations under concurrency include contention and cannot be summed to wall time.
- The c4 failure was not reproduced or diagnosed further.
- Browser acceptance (`pnpm test:browser*`) is out of scope for this measurement.

## Raw evidence

- [`regression-baseline.json`](regression-baseline.json) — machine-readable summary, environment, inventory digest, classification lists, per-run aggregates, failure and cleanup records.
- [`raw/run-default.log`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/run-default.log), [`raw/run-default.events.jsonl`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/run-default.events.jsonl), [`raw/run-default.meta.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/run-default.meta.json), [`raw/run-default.summary.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/run-default.summary.json)
- [`raw/run-c1.log`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/run-c1.log), [`raw/run-c1.events.jsonl`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/run-c1.events.jsonl), [`raw/run-c1.meta.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/run-c1.meta.json), [`raw/run-c1.summary.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/run-c1.summary.json), [`raw/run-c1.analysis.txt`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/run-c1.analysis.txt)
- [`raw/run-c2.log`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/run-c2.log), [`raw/run-c2.events.jsonl`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/run-c2.events.jsonl), [`raw/run-c2.meta.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/run-c2.meta.json), [`raw/run-c2.summary.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/run-c2.summary.json), [`raw/run-c2.analysis.txt`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/run-c2.analysis.txt)
- [`raw/run-c4.log`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/run-c4.log), [`raw/run-c4.events.jsonl`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/run-c4.events.jsonl), [`raw/run-c4.meta.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/run-c4.meta.json), [`raw/run-c4.summary.json`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/run-c4.summary.json), [`raw/run-c4.analysis.txt`](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/run-c4.analysis.txt)

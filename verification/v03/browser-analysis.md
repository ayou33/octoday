# V03 Browser Test Sharding Static Audit

Date: 2026-12-31. Scope: static, read-only analysis of the current main working tree; no tests or builds were run and no source/configuration files were changed. This document adds only the requested V03 analysis record.

Primary inputs:

- `scripts/browser-tests.ts`, `scripts/browser-tests-core.ts`, `scripts/browser-test-verify.ts`, `scripts/browser-test-report-shared.ts`
- `scripts/browser-tests-serial-groups.json`
- `tests/support.ts` and the 53 `tests/browser/*.spec.ts` files
- `verification/v02/raw/final-browser-serial-2/run/manifest.json`, its `reports/shard-0.jsonl` and `reports/shard-0.durations.jsonl`, and `verification/v02/raw/final-browser-serial-2/verify.json`
- `verification/t01/formal-acceptance.md`, `verification/t01/batch5-analysis.md`, `verification/v02/README.md`, and `docs/system-optimization/README.md`

## 0. Executive summary

- Current suite: **53 browser files, 123 cases**. The V02 formal serial baseline (`20261231T144100Z-6ff666aa`) wall time was **774.6 s**; the single Node shard took 773.9 s; the sum of the 53 per-file durations was 766.7 s. Per-file durations therefore explain 99.1% of shard time; runner overhead is about 7.2 s inside the shard plus 0.7 s outside it for verification/cleanup (7.9 s total).
- **2 shards / duration strategy** balances the recorded weights almost perfectly: 382.0 s vs 384.7 s, spread 2.7 s, ideal 383.4 s, ratio 1.004. This is a scheduling prediction only. T01's measured two-shard runs were 376.8-394.6 s against serial 683-697 s (about 1.73-1.76x), and only 1 of 3 formal alternating comparisons passed. A realistic current two-shard wall estimate is about **440-450 s**, not 385 s, unless contention disappears. T01 also recorded two child-process exits with code `3221226505` and other parallel-only assertion failures; V02 records X1/X2/X3 as still open.
- **3 shards / duration** predicts 254.8 / 257.3 / 254.6 s (ideal 255.6 s, ratio 1.007). It requires `--max-parallel 3`: with the default `--max-parallel 2`, only two shards run at once and the third waits for a slot, producing about 509 s, worse than 2 shards.
- **4 shards / duration** predicts 191.8 / 191.9 / 191.6 / 191.4 s (ideal 191.7 s, ratio 1.001). It requires `--max-parallel 4`, which is allowed on this machine (`cap = 4`) but is the highest resource/contention risk. Round-robin at 4 shards would be much worse (266.6 s makespan, ratio 1.391); do not use round-robin for 3-4 shards.
- The default serial-group config has two atomic pairs: `pipeline.spec.ts + run-exec-meta.spec.ts` (**77.19 s**) and `collaboration.spec.ts + collaboration-knowledge.spec.ts` (**43.14 s**). The pipeline pair is the largest indivisible unit and is a hard lower bound on any shard's load. Serial groups are a **single-run planner constraint only**, not a machine-wide lock (X3).
- **Duration coverage:** the V02 baseline's `fileDurations` contains all 53 current files and matches 53/53 by repository-relative path (0 unknown). The serial baseline's own `unknownDurationFiles: 53` and `durations: null` are normal for serial mode; it does not mean durations are missing when the directory is used as a shard duration source.
- **The V02 baseline cannot be used as a formal baseline for the current workspace.** All 53 spec-file hashes still match, but `scripts/browser-tests.ts` changed after the baseline (`4fc6fd...` -> `0ce470...`, adding browser-version resolution). That changes `environment.sourceInputs` and `productDigest` (static recomputation: source digest `831c9c...` -> `bb6522...`, product digest `e08318...` -> `ca9349...`). The current runner also probes the installed browser version where the V02 baseline recorded `browser.version: null` / `browserVersion: null`, so a new run will likely have a different browser identity as well. A fresh serial baseline on frozen inputs is required before any formal shard comparison.
- Startup cost is distributed across almost every case: there are 123 cases and 121 static `browserHarness(...)` call sites. Each harness creates a temp directory, writes engine wrapper scripts, starts a separate Node server process, launches a separate headless system Chrome through `playwright-core`, and closes both after the test. The top 10 files account for 45.4% of total duration, and 6 files exceed 30 s; sharding overlaps this startup-heavy work but does not remove it.

## 1. Current sharding, worker, and duration-group mechanics

### 1.1 Modes and process model

| Mode | Files assigned | Concurrent execution | Formal eligibility |
| --- | --- | --- | --- |
| `serial` (default) | All discovered `tests/browser/*.spec.ts` in sorted order, one shard | One Node test process, `--test-concurrency=1` | Can create a formal baseline; any skip/todo/cancel/timeout/failure fails |
| `concurrency` | Fixed full file list, one Node process with `--test-concurrency=N` | Up to machine cap, default `min(2, cap)` | Never formal; accepted only with `--diagnostic` |
| `shard` | Each shard is a separate Node child process with its own file list, report, logs, and resource registry | `maxRunningShards = max(1, floor(maxParallel / concurrencyInShard))` | Formal by default only with a validated full serial `--baseline`; `--diagnostic` gives non-formal scheduling/behavior runs |

- There is no persistent worker pool, no work stealing, and no automatic retry of failed files in the runner. A shard's files are fixed in `manifest.json` at startup and run as one `node --test --test-concurrency=<in-shard concurrency>` child process. Under Node's normal test isolation, each test file runs in its own child process; `--test-concurrency=1` means at most one file/test is active per shard at a time. Within a file, cases execute sequentially and each case usually starts its own `browserHarness`.
- Shards are launched in ascending index order while `running.size < maxRunningShards`. When one finishes, the next pending shard starts. Therefore `--max-parallel` must be at least K to run all K shards concurrently.
- On the baseline machine, `maxConcurrencyForMachine` returns **4**: 8 logical CPUs (`availableParallelism: 8`) and 31.8 GiB total memory (`34,192,400,384` bytes; Windows 11, Node v24.15.0, Chrome detected at `C:/Program Files/Google/Chrome/Application/chrome.exe`). Defaults are `maxParallel = 2` and `concurrencyInShard = 1`.

### 1.2 Shard planning algorithm

`planShards(files, shardCount, strategy, matchedDurations, serialGroups)` in `scripts/browser-tests-core.ts`:

1. Discovery is `readdirSync(tests/browser).filter(*.spec.ts).sort()`; file order is deterministic.
2. Every serial group is one indivisible unit. Only group members present in the current file set are kept; members are deduplicated and sorted; group weight is the sum of member weights; the unit key is its first sorted member. Default config is loaded from `scripts/browser-tests-serial-groups.json` when present.
3. Other files are single-file units with weight equal to their matched duration.
4. For every file without a matched duration, the fallback weight is the **median of all known finite non-negative weights** (currently 10.722 s). If no file matched, all weights are 0 and the planner degenerates to deterministic count-balanced ordering; it warns that the duration source matched no files.
5. `round-robin` (the CLI default): units are sorted by key and assigned by `unitIndex % shardCount`.
6. `duration`: units are sorted by **weight descending**, then key ascending. Each unit goes to the shard with the smallest load, breaking ties by the smallest number of units already assigned. The target shard index starts at 0 and scans upward.
7. Shard members are finally sorted alphabetically within each shard. `plannedLoadMs` is the sum of weights, not including per-shard process start, cleanup, or parent test-runner overhead.
8. `validatePartition` rejects duplicates, files outside the baseline list, and missing files. `validateBaseline` rejects a shard count larger than 32 or larger than the file count before execution.

The current default serial groups are:

```json
[
  ["collaboration.spec.ts", "collaboration-knowledge.spec.ts"],
  ["pipeline.spec.ts", "run-exec-meta.spec.ts"]
]
```

Atomic weights from the V02 durations: collaboration pair **43,135.55 ms** (31.97 + 11.17 s), pipeline pair **77,189.05 ms** (46.17 + 31.01 s). A group is never split by either strategy. A serial group only prevents its members from running concurrently *within one planned run*; it does not lock another OctoDay run or another process on the same resources (X3).

### 1.3 Duration source loading and matching

- Durations are loaded only for `--mode shard`. `--durations PATH` takes precedence. If omitted and `--baseline DIR` is supplied, the runner derives durations from the baseline directory. Without either, scheduling has no durations and uses the zero-weight fallback.
- Accepted duration inputs: JSON array/object (keys `file`/`path`/`name` and `durationMs`/`duration_ms`/`duration`, or `fileDurations` / `durations` / `files` fields), JSONL (`file` and `durationMs`), or a run directory. A run directory is read from `manifest.json` (`fileDurations` and per-shard `durationsFile`) and `reports/*.durations.jsonl`; a single-file shard's wall time can also be attributed to that one file when no explicit per-file value exists. Multiple values for the same file use `Math.max`, not sum.
- Matching first tries the exact repository-relative path after normalizing separators, then a unique basename. Ambiguous duplicate basenames remain unknown. Unknown files get the median fallback weight and are recorded in `unknownDurationFiles`; they never affect correctness.
- The duration reporter (`scripts/browser-tests-durations.ts`) records Node `test:summary` `duration_ms` per file, i.e. the file's test-runner wall duration, which includes its per-case harness setup, server/browser activity, and cleanup. It does not include parent shard process startup or runner cleanup.
- Missing, unreadable, or malformed duration sources emit a `[scheduling] Note` and fall back; they do not invalidate a run.

### 1.4 Baseline validation and acceptance gates

Before a formal non-serial run starts, `validateBaseline` checks at least:

- The baseline directory exists, is a directory, does not overlap the current run directory, and has a different `runId`.
- Manifest is schema 1 or 2; schema 2 requires a valid `selection`; the baseline selection must be `full`/`fullSuite=true` (a `--file` selection is always ineligible).
- Baseline is `mode=serial`, `shardCount=1`, exactly one shard, `complete=true`, `status=passed`, `exitCode=0`, no `interruptedBy`, no `errors`, `cleanup.ok=true`, and no blocking cleanup record failed.
- At least one formal-qualified acceptance marker; not diagnostic and not `qualified=false`/`formalEquivalence=false`.
- Same file set and per-file hashes, valid `fileSetSha256`, and same environment identity: required `node`, `platform`, `arch`, `productDigest`; optional `browser`, `browserVersion`, `depsHash`, `commit` when present on either side must match. Source-input identity format must be current (`formatVersion=2`), with matching digest and file map including runtime scripts/config and transitive local imports.
- Baseline structured reports are complete and green: `run_start`/`run_complete`, no records after `run_complete`, every case/file/suite passed, all counts consistent, no failed/skipped/todo/cancelled/timed-out entries, all files complete with summaries, no duplicate cases, and report `productDigest` matching.

A validation failure returns exit code **2** before any test starts. Formal `shard` requires `--baseline`; formal `serial` does not require one (it creates a baseline) but validates and compares if one is supplied. `concurrency` is rejected for formal use even with a baseline. `--diagnostic` runs may omit a baseline, may include skip/todo warnings, always record `qualified=false`/`formalEquivalence=false`, and can never satisfy formal acceptance.

### 1.5 CLI constraints

| Option | Constraint / behavior |
| --- | --- |
| `--mode serial\|concurrency\|shard` | Default `serial`. `concurrency` requires `--diagnostic` (parse and runtime both reject formal use). `shard` requires `--baseline` unless `--diagnostic`. |
| `--concurrency N` | `concurrency` mode only, integer 1-4 and <= machine cap, default `min(2, cap)` on this machine `2`. Cannot enforce serial groups. |
| `--concurrency-in-shard N` | `shard` mode only, 1-4 and <= cap, default `1`. If non-empty serial groups are loaded, `N > 1` is rejected (exit 2); use default 1 or an explicitly empty `--serial-groups` file. |
| `--max-parallel N` | `shard` mode only, 1-4 and <= cap, default `min(2, cap)=2`; must be >= `--concurrency-in-shard`. Effective concurrent shards = `floor(N / concurrency-in-shard)` (minimum 1). On this machine 3 shards need `--max-parallel 3`; 4 shards need `--max-parallel 4` for full overlap. |
| `--shards K` | Shard mode required; integer 1-32 and <= test file count (53). |
| `--strategy S` | Shard mode only; `round-robin` (default when not specified) or `duration`. Package scripts use `duration`. |
| `--durations PATH` | Shard mode only; file, manifest, JSON, JSONL, or run directory; scheduling only; precedence over baseline-derived durations. |
| `--serial-groups PATH` | Shard mode only; JSON `[[filename,...],...]`; default `scripts/browser-tests-serial-groups.json` if it exists. Missing explicit file is an error. Unknown entries are ignored with `ignoredSerialGroups`; duplicate file claims are an error. |
| `--baseline DIR` | Required for formal shard; optional in diagnostic (but when supplied it is still validated, so an invalid baseline aborts even a diagnostic run with exit 2). Must be independent. |
| `--file PATH` | Serial mode only; repeatable; no duplicates; must resolve to a discovered spec under the workspace; cannot be combined with `--baseline`. Any selected run is non-formal (`selection.qualification=selected-strict`, `qualified=false`, `formalEquivalence=false`) even if every file is selected. |
| `--selection-origin S` / `--source-run ID` | Require `--file`; origins `explicit`, `affected`, `rerun`, `smoke`; `rerun` requires `--source-run`; other origins reject `--source-run`. |
| `--out DIR` | Must not exist or must be empty; cannot overlap baseline; creates `manifest.json`, `reports/`, `logs/`, `resources/`. Default is `%TEMP%/octoday-browser-tests/<runId>`. |
| `--run-id ID` | 1-80 characters, starts alphanumeric, only letters/digits/`.`/`_`/`-`; generated from UTC timestamp + random hex if omitted. |
| `--timeout-ms N` | Whole-run wall timeout, integer 0-86,400,000 ms; 0 disables. Timeout exits 124 and marks `timed-out`. |
| `--dry-run` | Prints JSON plan and exits 0 without running tests or writing files. It does **not** run baseline validation, but CLI constraints (including formal-vs-diagnostic baseline requirements) still apply. Use `--diagnostic` for a dry-run without a baseline. |
| `--reporter PATH` / `--verify-script PATH` | Default `scripts/browser-test-reporter.ts` and `scripts/browser-test-verify.ts`; missing reporter is a usage error; missing verifier is allowed only for diagnostic without a baseline. |
| Exit codes | `0` passed/valid diagnostic; `1` test/formal-cleanup/structural failure; `2` usage/baseline invalid; `3` independent verification failure; `124` timeout; `130`/`143` SIGINT/SIGTERM. |

Additional operational constraints:

- Do not pass a separate `--` separator to pnpm scripts (T01 records that this is rejected before startup); use direct `node scripts/browser-tests.ts ...` for arbitrary shard counts and paths.
- `--dry-run` for shard needs `--diagnostic` if no baseline is given; with a baseline path it will load that path's durations and print the plan without validating the baseline (validation happens only on a real run).
- `--test-concurrency=1` plus non-empty default serial groups means `--concurrency-in-shard > 1` cannot be used accidentally. Doing so would require an explicitly empty group file and would change shared-resource guarantees.
- The runner sets `OCTODAY_TEST_NOTIFICATIONS=silent`, `OCTODAY_DISABLE_COLLAB_NOTICES=1`, per-shard resource registry env vars, and per-shard log paths; shards do not share a run directory's report files.

## 2. Duration data, coverage, and baseline matching status

### 2.1 V02 serial baseline facts

Source: `verification/v02/raw/final-browser-serial-2/run/manifest.json` and `reports/shard-0.jsonl`.

| Metric | Value |
| --- | --- |
| Run ID / mode | `20261231T144100Z-6ff666aa` / `serial` |
| Files / cases | 53 / 123 (123 passed, 0 failed/skipped/todo/cancelled/timed-out) |
| Status / qualification | `passed`, `complete=true`, `exitCode=0`, `formal`, `qualified=true`, `formalEquivalence=true`, full selection |
| Wall time | 774,632.708 ms (774.6 s) |
| Shard duration | 773,892.57 ms (773.9 s) |
| Sum of `fileDurations` | 766,714.491 ms (766.7 s) |
| Duration count | 53 / 53 matched; 0 unknown |
| Per-file min / median / mean / max | 2.747 s / 10.722 s / 14.466 s / 54.647 s |
| P25 / P75 / P90 / P95 | 5.007 s / 19.755 s / 30.513 s / 39.167 s |
| Files > 30 s | 6 (31.6% of total duration) |
| Top 5 / top 10 share | 27.6% / 45.4% |
| Files <= 5 s / <= 10 s | 13 files (51.2 s total, 6.7%) / 24 files (126.6 s, 16.5%) |
| Serial groups | `[]` in manifest (serial mode does not load groups); default shard config has 2 pairs |

The per-file duration values are stored in `manifest.fileDurations`; the raw per-file lines are in `reports/shard-0.durations.jsonl`. The manifest's top-level `durations` is `null` and `unknownDurationFiles` contains all 53 only because serial mode does not load scheduling durations. When the directory is later used as a shard `--durations` source, `loadDurations` reads `manifest.fileDurations` and the durations JSONL; matching is **53/53, unknown 0**.

### 2.2 Current inventory and baseline freshness

- Current `tests/browser` inventory is exactly the baseline inventory: 53 files, no additions or removals; all 53 current spec files have the same raw-byte SHA-256 as `manifest.fileHashes` (the working tree has line-ending noise in `git status`, but the bytes relevant to baseline file hashes match).
- However, the current workspace is **not same-input** with the V02 baseline because `scripts/browser-tests.ts` changed after the baseline:
  - baseline `sourceInputs.files["scripts/browser-tests.ts"]`: `4fc6fdc494c5221d3b3d5f7e6c31bd5b80e35fe18662a66a9abbbd02e18b1e28`
  - current file: `0ce4709bb50e0718ae0d76e1a6330620b0cc2ac5f1e3f9c353b64a236099a507`
  - All five hashed directories (`server`, `shared`, `src`, `tests/browser`, `tests/fixtures`) and the other 19 listed source-input files still match the baseline.
  - Static recomputation with the current runner inputs gives `sourceInputs.digest = bb65222f1a294da9e112417e065e284fbd9ccf4279bbaea9d7f730eb0348da3d` and `productDigest = ca93492ae68fa468ddc9b164138bb23daa41409c10b58af4271c07476551a012` (baseline `831c9c8f...` / `e08318ad...`). These are static calculations; the authoritative values will be recorded by the next real run.
- The current runner adds Windows browser-version probing and will generally record a non-null version where the V02 baseline recorded `environment.browser.version: null` and `environment.browserVersion: null` (the V02 report notes Chrome 159.0.8154.113). Baseline validation compares browser identity/version whenever present on either side, so the old baseline would also fail that comparison once the version probe succeeds.
- Consequence: use the V02 run only as a **duration sample for planning/diagnostic scheduling previews**. Do not pass it as `--baseline` to a formal current run; validation will reject it before tests start. Produce a fresh formal serial baseline after freezing current inputs.

## 3. Slowest files and resource/startup patterns

### 3.1 Slowest 20 files

`Cases` are from `reports/shard-0.jsonl`; `harness` and `pages` count static call sites in the spec, so they indicate setup intensity, not exact runtime counts. All filenames are under `tests/browser/`.

| File | Duration | Cases | `browserHarness` | `newPage` | Notable setup/pattern |
| --- | ---: | ---: | ---: | ---: | --- |
| `task-dialog.spec.ts` | 54.65 s | 8 | 8 | 9 | Largest file; 8 independent server+Chrome harnesses and 9 pages; many dialog/state transitions |
| `pipeline.spec.ts` | 46.17 s | 1 | 1 | 1 | One long end-to-end case with 150 s timeout; local HTTP server, downloads temp dir, pipeline/fixtures; grouped with `run-exec-meta` |
| `tasks.spec.ts` | 40.44 s | 7 | 7 | 7 | 7 harnesses; task/run flows and waits |
| `projects.spec.ts` | 38.32 s | 6 | 6 | 6 | 6 harnesses; project/iteration/memory flows with waitForRun |
| `collaboration.spec.ts` | 31.97 s | 3 | 3 | 7 | 7 pages and 4 server/listen call sites; HTTPS guest portal plus owner UI; grouped with `collaboration-knowledge` |
| `run-exec-meta.spec.ts` | 31.01 s | 6 | 6 | 6 | 6 harnesses; preload fixture; grouped with `pipeline` |
| `progress.spec.ts` | 28.50 s | 4 | 4 | 4 | 4 harnesses; streaming/timing and waiting assertions |
| `task-notifications.spec.ts` | 28.49 s | 6 | 5 | 5 | 5 harnesses for 6 cases; includes 60 s timeout cases and fallback waits |
| `knowledge-reuse.spec.ts` | 24.36 s | 2 | 2 | 2 | SSE context reads and multi-step reuse flow |
| `task-creation-ux.spec.ts` | 23.98 s | 3 | 3 | 3 | Local HTTP server and layout/stability checks |
| `knowledge-reuse-wrapup.spec.ts` | 22.17 s | 2 | 2 | 3 | 3 pages; knowledge wrap-up flow |
| `run-delivery.spec.ts` | 22.04 s | 2 | 2 | 2 | Delivery/review flows |
| `attention-preparation.spec.ts` | 20.08 s | 3 | 3 | 3 | Attention/inbox navigation and toolbar stability |
| `cursor-mcp-overview.spec.ts` | 19.76 s | 2 | 2 | 3 | MCP overview, trust/authorization, multiple pages |
| `continuation-handoff.spec.ts` | 17.56 s | 4 | 4 | 4 | 4 harnesses; continuation/handoff flows |
| `knowledge-reuse-flow.spec.ts` | 17.37 s | 2 | 2 | 2 | Knowledge flow with SSE/resource operations |
| `execution-observation.spec.ts` | 16.67 s | 3 | 2 | 2 | Historic abnormal child exit (`3221226505`) in T01; watch item |
| `plans.spec.ts` | 16.42 s | 3 | 3 | 3 | 3 harnesses; calendar/plan flows |
| `experiences.spec.ts` | 16.36 s | 3 | 3 | 3 | Historic parallel assertion failure; watch item |
| `proposal.spec.ts` | 14.25 s | 3 | 3 | 3 | 3 harnesses; proposal/review flows |

`todos.spec.ts` is a smaller file (4.15 s) but is also on the T01 historical parallel-failure list (collapse/`aria-expanded`).

The flat distribution underneath the top is significant: 24 of 53 files are at or under 10 s, and those 24 total only 126.6 s, while 6 files over 30 s total 242.6 s. Sharding gains most from overlapping the medium/large files; adding more shards than the number of large atomic units has diminishing returns and increases contention.

### 3.2 Browser/server startup pattern

`tests/support.ts` shows that isolation is per test case, not per file:

- `browserHarness(t)` calls `harness()`: `mkdtemp` under the OS temp directory, creates a `test project`, and writes executable wrapper scripts (`.cmd` on Windows) for engine providers.
- It calls `serve()`: spawns a separate `node server/index.ts` process per test with `FRONT_DAY_PORT=0`, temp data directory, temp preferences file, and notification environment normalized; waits up to 30 s for the listening address, then pairs through `POST /api/session` and captures the session cookie.
- It calls `launchBrowser()`: imports `playwright-core`, launches the system Chrome (`chromium.launch({ executablePath, headless: true })`), then wraps `newPage`/`newContext` to inject the session cookie as `storageState`. Each page/context is a fresh browser page, often with a different locale/viewport.
- Cleanup order is `beforeClose`, `browser.close` (10 s bound), `app.stop` (15 s bound), harness directory cleanup (owned directory registry), then custom cleanup. All failures are aggregated; cleanup is not skipped when an earlier step fails.
- Each test file is one Node test-runner file process; cases within the file run sequentially. Thus in a normal shard, at most one active server+Chrome pair exists per running shard at a time. With 2/3/4 shards at in-shard concurrency 1, expect at most 2/3/4 active server+Chrome pairs respectively, plus Node runner/child processes.
- The total suite contains 123 cases and 121 static `browserHarness` call sites (two files reuse a harness across cases: `task-notifications` 6 cases/5 harness sites, `execution-observation` 3/2; other multi-case files generally start one per case). There are 136 static `newPage` calls, plus extra contexts in some files (for example collaboration/management-access). Startup/cleanup is therefore a material, repeated cost across the serial and sharded runs.

### 3.3 Resource and contention implications

- T01 resource sampling with two shards reported Chrome peak about **2.91 GB**, Node peak about **4.16 GB**, and combined peak about **7.07 GB**. The current machine has about **31.8 GiB** total memory (and only about 14.5 GiB free in the captured baseline environment), with 8 logical CPUs.
- Four shards would double the maximum number of simultaneous server+Chrome pairs compared with two shards (roughly 2x memory extrapolation, about 14 GB, before accounting for additional browser renderer processes and other local applications). Memory may be adequate on a quiet machine, but CPU contention on 4 physical cores/8 threads is likely to inflate per-file durations and expose timing-sensitive failures. This is the main reason to treat 4 shards as experimental and require resource evidence.
- Serial-group files share resources inside one run but have no cross-run lock. Do not run a serial baseline and a shard experiment simultaneously, do not run two shard experiments concurrently, and do not run other heavy tasks during a formal comparison; otherwise X3 and resource contention invalidate timing/stability evidence.
- The V02 serial stderr contains a non-fatal Node warning: `MaxListenersExceededWarning: Possible EventEmitter memory leak detected. 11 end listeners added to [TestsStream]`. It is a runner-process observation to watch, not a formal failure; it is consistent with many per-file summary listeners in the serial parent process.
- Historical parallel failures are not explained by static load alone: T01 observed layout/`aria-expanded` assertions in `experiences.spec.ts` and `todos.spec.ts`, plus abnormal child exits in `execution-observation.spec.ts` and `cursor-mcp-overview.spec.ts` with Windows exit code `3221226505`. The V02 report also records X2 (historic `c4` file-level abort) and X3 (serial groups not machine-wide). None is proven fixed by non-reproduction.

## 4. Predicted shard plans for 2, 3, and 4 shards

All plans below use the default two serial groups and the 53 V02 durations, with `strategy=duration` unless noted. They are exact outputs of the current planning algorithm on the V02 weights.

### 4.1 Balance summary

| Shards | Strategy | Ideal load | Shard loads (s) | Max makespan (s) | Spread (s) | Max/ideal | File counts |
| ---: | --- | ---: | --- | ---: | ---: | ---: | --- |
| 2 | `duration` | 383.36 | 382.0, 384.7 | 384.7 | 2.73 | 1.004 | 26, 27 |
| 3 | `duration` | 255.57 | 254.8, 257.3, 254.6 | 257.3 | 2.73 | 1.007 | 17, 18, 18 |
| 4 | `duration` | 191.68 | 191.8, 191.9, 191.6, 191.4 | 191.9 | 0.49 | 1.001 | 13, 13, 14, 13 |
| 2 | `round-robin` | 383.36 | 402.9, 363.8 | 402.9 | 39.1 | 1.051 | 28, 25 |
| 3 | `round-robin` | 255.57 | 252.7, 257.5, 256.6 | 257.5 | 4.8 | 1.008 | 18, 17, 18 |
| 4 | `round-robin` | 191.68 | 136.3, 168.3, 266.6, 195.6 | 266.6 | 130.4 | 1.391 | 13, 13, 15, 12 |

Observations:

- Duration packing is essentially optimal for all three candidates on these weights. The serial groups are the only indivisible units; the largest (77.19 s) is still well below the ideal 4-shard load (191.68 s), so it does not by itself break 4-way balance.
- Round-robin happens to be acceptable at 3 shards but is clearly wrong for 4 (alphabetical interleaving puts both serial groups, including the 77.19 s pair, in shard 2). Use duration for any 3/4-shard experiment. Round-robin's default CLI behavior should not be mistaken for the package-script duration behavior.
- The planner does not model concurrency inflation or per-shard startup; the real wall is predicted load plus contention. T01's observed two-shard efficiency was about 1.73-1.76x vs serial; applying that efficiency to the current 774.6 s serial baseline gives roughly **440-448 s**, compared with the ideal 384.7 s. This is an estimate, not a measured prediction for the current 53-file tree.

### 4.2 Two-shard long tail

- Predicted paired loads differ by only 2.73 s (0.7%). With 14.5 GiB free memory and two simultaneous server+Chrome pairs, this is the lowest-risk parallel candidate and the only one backed by prior two-shard experiments, even though those experiments failed stability acceptance.
- The largest single file is `task-dialog.spec.ts` at 54.65 s, and the largest indivisible unit is the 77.19 s pipeline pair. A single timing variance exceeding 2.73 s on either shard (for example Chrome startup, a slow cleanup, or a contended test) immediately becomes the tail; the plan cannot compensate dynamically.
- Observed T01 two-shard walls (376.8-394.6 s across rounds) varied by about 18 s while their planner balance was also close; observed failure/retry variability, not the 2.7 s planned spread, will dominate stability risk. For the current tree expect a wall around 390-450 s depending on contention; use the measured wall, not the plan, for any adoption decision.
- The shard with `pipeline` and `run-exec-meta` cannot finish before its 77.19 s group plus its other work; the shard with `task-dialog` must execute 8 independent harness lifecycles. These are the likely critical paths if anything slows down.

### 4.3 Three-shard requirement

- Duration plan gives 254.8 / 257.3 / 254.6 s, 17/18/18 files. The file allocations are in Appendix A.
- **Must use `--max-parallel 3`.** With the default 2, only two shards run; because the first two loads are about 255-257 s, the third starts only after one of them finishes, giving a wall near **509 s** (2 x 255 s), worse than the two-shard candidate. There is no benefit unless all three run concurrently.
- Three shards create three simultaneous harnesses. This is a middle-ground candidate: predicted makespan is 33% lower than ideal two-shard (257.3 vs 384.7 s), but CPU contention and the unresolved parallel-only failures must be checked. Only proceed after a clean two-shard diagnostic/formal signal and a measured wall improvement.

### 4.4 Four-shard requirement and risk

- Duration plan gives 191.8 / 191.9 / 191.6 / 191.4 s, 13/13/14/13 files. **Must use `--max-parallel 4`**; with default 2, only two waves run and predicted wall is about 2 x 191.9 = 384 s, with no meaningful gain over two shards. With `--max-parallel 3`, one shard waits for the first slot and the wall is still about 383 s (4 shards do not help until the fourth can start).
- Four simultaneous server+Chrome harnesses on 8 logical CPU threads and a machine with about 14.5 GiB free at baseline capture is the highest contention risk. The theoretical makespan is 191.9 s (50% below two-shard ideal), but if per-file durations inflate by more than about 1.3x under contention, the actual gain over 3 shards disappears; timing-sensitive browser tests are also more likely to fail. Treat 4 shards as a conditional experiment only after 3 shards is clean and materially faster.

## 5. Concrete experiment matrix and stop conditions for the main Agent

### 5.1 Rules before starting

1. Freeze the exact workspace inputs (including `scripts/browser-tests.ts`, `scripts/browser-tests-core.ts`, tests, source, build output) before creating the fresh baseline. Do not edit tests, runner scripts, docs that are hashed, or config between the baseline and formal comparisons. Record `git status`/source digests with the experiment artifacts.
2. The V02 baseline is usable for scheduling previews and diagnostics, but it is stale for formal validation because `scripts/browser-tests.ts` (and therefore source input identity/productDigest) changed after it. Create a new full serial baseline first.
3. Use fresh, non-overlapping `--out` directories and unique `--run-id` values. Never reuse an existing non-empty run directory; never place a run inside the baseline directory.
4. Run one browser experiment at a time on the machine. Do not overlap a serial baseline, shard run, other tests, or heavy local jobs (X3 and resource isolation).
5. Keep default serial groups and in-shard concurrency 1 unless a separate design and acceptance test explicitly permits changing them. The formal candidates below keep both.
6. Preserve every failed run and its reports/logs. Do not rerun to replace a failed formal group; a non-formal rerun cannot be used as formal equivalence evidence.

### 5.2 Experimental matrix

The paths below are fresh examples under `verification/v03/raw/`. Prefix each command with `node scripts/browser-tests.ts` invocation from the repository root. Add `--timeout-ms 600000` to shard experiments and `--timeout-ms 900000` to the serial baseline if a wall-clock guard is desired (the runner exits 124 and marks the run timed-out). Do not add a `--` separator when using pnpm.

| ID | Candidate / purpose | Exact command | Expected plan / result | Gate before next step |
| --- | --- | --- | --- | --- |
| P2 | Preview 2-shard plan on V02 durations (no tests, no baseline validation) | `node scripts/browser-tests.ts --mode shard --shards 2 --strategy duration --max-parallel 2 --diagnostic --durations verification/v02/raw/final-browser-serial-2/run --dry-run` | 53 matched, 0 unknown, 2 groups; 26/27 files; 382.0/384.7 s | Plan output matches Section 4; if not, resolve runner/config drift before running |
| P3 | Preview 3-shard plan | `node scripts/browser-tests.ts --mode shard --shards 3 --strategy duration --max-parallel 3 --diagnostic --durations verification/v02/raw/final-browser-serial-2/run --dry-run` | 17/18/18 files; 254.8/257.3/254.6 s | Same; note max-parallel 3 is required |
| P4 | Preview 4-shard plan | `node scripts/browser-tests.ts --mode shard --shards 4 --strategy duration --max-parallel 4 --diagnostic --durations verification/v02/raw/final-browser-serial-2/run --dry-run` | 13/13/14/13 files; 191.8/191.9/191.6/191.4 s | Same; note max-parallel 4 is required |
| S0 | Fresh formal serial baseline for current frozen inputs | `node scripts/browser-tests.ts --mode serial --out verification/v03/raw/serial-baseline-1 --run-id v03-serial-baseline-1 --timeout-ms 900000` (or `pnpm test:browser:serial` with the run directory recorded from output) | 53 files / 123 cases; formal qualified baseline; wall about 770-790 s if unchanged | Must exit 0, `formal/qualified=true`, full 53/53 selection, 123/123 passed, cleanup/orphan clean, verify passed. If not, stop; do not use as baseline |
| D2 | Diagnostic 2-shard timing/scheduling run using fresh baseline durations | `node scripts/browser-tests.ts --mode shard --shards 2 --strategy duration --max-parallel 2 --diagnostic --durations verification/v03/raw/serial-baseline-1 --out verification/v03/raw/diag-shard-2-run-1 --run-id v03-diag-shard-2-run-1 --timeout-ms 600000` | 26/27 files; 382.0/384.7 s planned; expected wall about 390-450 s | Exit 0, all 53/123 pass, no abnormal child exit or missing file summary, cleanup/resource/orphan clean, measured wall improves over S0. Record actual shard finish times and resource samples. Stop if any failure/anomaly |
| F2-1..3 | Formal 2-shard comparison groups | `node scripts/browser-tests.ts --mode shard --shards 2 --strategy duration --max-parallel 2 --baseline verification/v03/raw/serial-baseline-1 --out verification/v03/raw/formal-shard-2-run-1 --run-id v03-formal-shard-2-run-1` (repeat with fresh `-2`, `-3` and matching fresh serial/baseline groups as required) | Formal `comparison=formal`, `equivalent=true`; 53/53, 123/123; runner auto-runs verifier with `--formal` | All three alternating full groups must pass with no non-pass outcomes, no verify differences/errors, no cleanup residue, and stable timing. If any group fails or differs, candidate is not adopted; preserve evidence and stop expansion |
| D3 | Diagnostic 3-shard after clean D2/F2 signal | `node scripts/browser-tests.ts --mode shard --shards 3 --strategy duration --max-parallel 3 --diagnostic --durations verification/v03/raw/serial-baseline-1 --out verification/v03/raw/diag-shard-3-run-1 --run-id v03-diag-shard-3-run-1 --timeout-ms 600000` | 17/18/18 files; 254.8/257.3/254.6 s planned; expected wall roughly 300-360 s | Exit 0, 53/123 pass, no anomalies, resource headroom, and measured wall at least 10% faster than proven 2-shard result. If not, stop at 2 shards |
| F3-1..3 | Formal 3-shard comparison groups | `node scripts/browser-tests.ts --mode shard --shards 3 --strategy duration --max-parallel 3 --baseline verification/v03/raw/serial-baseline-1 --out verification/v03/raw/formal-shard-3-run-1 --run-id v03-formal-shard-3-run-1` (repeat fresh) | Same formal gates; 3 alternating full groups | Same as F2: any mismatch/failure/anomaly stops adoption; do not move to 4 unless F3 is clean and materially faster than F2 |
| D4 | Diagnostic 4-shard only after clean F3 and >=10% gain over F2 | `node scripts/browser-tests.ts --mode shard --shards 4 --strategy duration --max-parallel 4 --diagnostic --durations verification/v03/raw/serial-baseline-1 --out verification/v03/raw/diag-shard-4-run-1 --run-id v03-diag-shard-4-run-1 --timeout-ms 600000` | 13/13/14/13 files; 191.8/191.9/191.6/191.4 s planned; expected wall roughly 230-300 s unless contention | Exit 0, 53/123 pass, no anomalies, peak combined memory with headroom (see stop conditions), and measured wall at least 10% faster than F3. Otherwise stop at 3 |
| F4-1..3 | Formal 4-shard comparison groups | `node scripts/browser-tests.ts --mode shard --shards 4 --strategy duration --max-parallel 4 --baseline verification/v03/raw/serial-baseline-1 --out verification/v03/raw/formal-shard-4-run-1 --run-id v03-formal-shard-4-run-1` (repeat fresh) | Formal gates; 3 alternating full groups | Same formal gates plus resource/contention limits; any failure/mismatch/resource pressure stops adoption |

For `F2/F3/F4`, the runner automatically invokes `scripts/browser-test-verify.ts --run <runDir> --baseline <baseline> --formal`. To independently re-check any completed formal run:

```text
node scripts/browser-test-verify.ts --run verification/v03/raw/formal-shard-2-run-1 --baseline verification/v03/raw/serial-baseline-1 --formal --json
```

For `F2`, `pnpm test:browser:parallel --baseline verification/v03/raw/serial-baseline-1` is equivalent to the 2-shard duration/max-parallel-2 command but writes to the default temp run directory; direct node invocation is preferred so evidence stays under `verification/v03/raw/`. Do not add a separate `--` after the pnpm script (T01 records that it is rejected).

The three formal groups should be alternating full comparisons on the same frozen inputs (for example serial baseline -> shard -> serial -> shard -> serial -> shard, or three fresh baseline/shard pairs) with no source/test/runner changes. Run fresh serial baselines such as `verification/v03/raw/serial-baseline-2` and `serial-baseline-3` for alternating groups 2 and 3, with matching fresh `--out`/`--run-id` values; each baseline must be independent and must validate against the same frozen inputs. A single failed shard group invalidates that candidate; do not substitute a selected/diagnostic rerun for the failed formal group.

### 5.3 Stop conditions

Pre-run stop (do not start a candidate if any applies):

- Full serial baseline is missing, is not `formal/qualified=true`, has any failure/skip/todo/cancel/timeout, is selected (`source !== full` or `fullSuite !== true`), or its cleanup/verification failed.
- Current source/test/runner/config hashes or `productDigest` differ from the baseline, or browser identity/version differs (including an unexpected Chrome update). Rebuild a fresh baseline after freezing inputs; do not mix a new runner with the V02 baseline.
- `--durations` matches fewer than 53 files for a planned experiment, or the serial-group config is missing/merged differently than expected (for example, empty `serialGroups` in a shard manifest accidentally), unless the experiment explicitly intends a different config.
- Shard count > 32 or > 53; `--max-parallel` > 4 or below `--concurrency-in-shard`; in-shard concurrency > 1 while serial groups are loaded; `--out` is non-empty or overlaps baseline; `--file` is used with a formal baseline.
- For 3 shards, `--max-parallel` is not 3; for 4 shards, it is not 4. Using 2 would produce waves, not the candidate being tested.

Per-run stop (abort/invalidate and preserve artifacts; do not retry-to-pass):

- Any case or suite failure, skip, todo, cancellation, timeout, or file-level failure; any shard non-zero exit code or signal; any abnormal child exit including `3221226505` or historic `c4`-style file abort; any missing `file_start`, `file_complete`, `file_summary`, `run_start`, or `run_complete`; any report structural/count/duplicate/extra-file error.
- Independent verification fails, shows `differences`, reports a non-formal run (`run_not_formal`, `baseline_*` issues), or manifest acceptance is not `qualified=true`/`formalEquivalence=true`.
- Cleanup, resource registry, notification-silence, or orphan-process checks fail; a browser/server process remains after the run; or two experiments/runs overlap on the machine.
- Wall time is not a genuine improvement: if a 3/4-shard diagnostic is less than 10% faster than the previous proven candidate, or measured per-file durations inflate by more than about 25-30% under contention so the theoretical gain disappears, stop and optimize scheduling/runtime rather than adding shards.
- Resource pressure: stop sampling/watching and abort the candidate if combined Chrome+Node memory approaches 80% of machine total or free memory drops below about 4 GiB, or if page/service startup approaches its 30 s timeout repeatedly. T01 two-shard peak was about 7.07 GB; four shards roughly extrapolate to 14 GB, which is unsafe to assume without free-memory headroom.
- Timeout guard reached (`--timeout-ms`): treat as failed/timed-out, not as a pass.

Promotion/adoption stop:

- Do not call any candidate adopted after one passing run. T01's acceptance standard requires same machine, same code/build, serial baseline, **at least three alternating full comparison groups**, per-case equivalence, no new instability, and no resource residue. Any failed group or mismatch means keep serial.
- Do not adopt 4 shards unless 3 shards is already clean and 4 shards shows at least a 10% wall improvement over 3 with resource/contention evidence; otherwise keep the lower-concurrency candidate.
- If parallel-only failures recur (`experiences`, `todos`, unexplained `3221226505`/missing summary, layout or aria assertions), stop the candidate and keep formal browser acceptance serial; record the failures as V03 inputs rather than masking them with retries.

## 6. What could be optimized if load imbalance appears

The current two-shard partition is already within 0.7% of ideal, so if measured shard walls diverge materially, the cause is likely execution variance, contention, or estimation error rather than the initial greedy partition. Options, in increasing scope:

1. **Use duration strategy everywhere (never round-robin for 4+ shards).** Round-robin's 4-shard ratio is 1.391 (266.6 s vs 191.9 s ideal). This is a free scheduling policy improvement.
2. **Improve duration weights.** Today each source takes `Math.max` per file, and matching chooses the latest/aggregate maximum rather than a robust estimate. Consider a median or trimmed mean across multiple recent serial runs, and separate a `fixed + variable` model: each case has a per-case harness/server/browser startup floor plus test-specific work. This matters because 121 harness starts are a large repeated cost and because 6 heavy files dominate total time. Keep weights for scheduling only; never use them for verification.
3. **Refine the bin packing for small K.** For K=3/4, exact search or local swap refinement over unit loads can improve the already-close LPT result, with deterministic tie-breaking. It should respect serial groups and avoid putting the largest atomic units together. However, current gains are sub-second to low-seconds; do not build complexity unless measurements show plan imbalance.
4. **Model atomic-group limits.** When the largest serial group is a significant fraction of the ideal per-shard load (77.2 s here), constrain group placement and avoid spreading heavy files across shards unevenly. If a group dominates at a high K, the planner should report that K cannot be balanced; do not split a group because doing so breaks shared-resource exclusion within the run.
5. **Schedule waves smarter when `maxParallel < K`.** The launcher currently starts shard indexes in order. For a constrained machine where K > maxRunningShards, ordering larger shards first reduces wave tail. For the recommended experiments, set `maxParallel >= K`, so this is only a fallback. A dynamic pending-shard queue is preferable to fixed waves.
6. **Reduce per-case startup overhead.** The biggest structural cost is one server process and one Chrome launch per test via `browserHarness`. Where isolation requirements allow, reuse a server/browser per file or across a group of cases with isolated data directories, reduce repeated wrapper generation, and keep cleanup bounded. This lowers both serial and shard wall time and reduces contention sensitivity; it is a test-infrastructure change that needs its own correctness/isolation review, not a scheduling-only tweak.
7. **Add dynamic file/unit work stealing or a work queue only if static sharding remains imbalanced after better weights.** Static manifest shard assignment is simpler for reports and verification; dynamic dispatch would require manifest/report changes, deterministic accounting, and verification updates, and is not justified by the current 0.7% predicted spread.
8. **Use measured contention factors.** If runs show a consistent inflation from concurrent Chrome/Node, incorporate a concurrency multiplier into scheduling estimates or cap `maxParallel` at 2. Sharding more than the machine can sustain is counterproductive; 3 shards is likely the practical midpoint before CPU/memory saturation on this 8-thread machine.

## 7. What formal equivalence comparisons require

### 7.1 Baseline and current run prerequisites

A formal shard equivalence run requires all of the following:

- **Baseline:** an independent, complete, formal **serial** baseline from the same frozen inputs, with full selection (all 53 discovered files, `selection.source=full`, `fullSuite=true`), `mode=serial`, one shard, `status=passed`, `complete=true`, `exitCode=0`, no interruptions/errors, all blocking cleanup and resource checks passing, all 123 cases passed with no skips/todos/cancellations/timeouts/failures, and complete structured reports with no structural anomalies.
- **Same input/environment identity:** matching `productDigest`, `node`, `platform`, `arch`, `fileSetSha256`, every spec file hash, matching `sourceInputs` format/digest/file map, and matching optional identity fields present on either side (`browser`, `browserVersion`, `depsHash`, `commit`). Build (`dist`) is part of `productDigest`; runner scripts, serial-group config, tests, fixtures, server, shared, and src are part of source input identity. Any test, runner, config, source, build, or browser-version change requires a new baseline.
- **Current run:** must be formal, not `--diagnostic`, not `selected-strict`, not `--mode concurrency`. It must use the full discovered selection (no `--file`), be independent of the baseline (different run ID and non-overlapping directories), have all shards passed with exit 0 and no signals, all files started/completed/summarized, all shards structurally complete, all cases and suites passed, cleanup/resource/notification/orphan checks passed, and runner exit 0.
- **Mode constraints:** use `--mode shard --strategy duration --max-parallel 2/3/4` with default in-shard concurrency 1 and serial groups loaded; do not use `--concurrency-in-shard > 1` with groups. The runner rejects formal `concurrency` and formal shard without a valid baseline.

### 7.2 Comparison performed by `browser-test-verify.ts`

When the runner completes a formal shard run, it invokes the verifier with `--run <runDir> --baseline <baselineDir> --formal`. The standalone equivalent is:

```text
node scripts/browser-test-verify.ts --run <runDir> --baseline <baselineDir> --formal --json
```

The verifier checks both the current run and baseline manifests and reports, then compares them:

- **Manifest/environment:** different `runId`, same file set and hashes, same required identity (`node`, `platform`, `arch`, `productDigest`), and same optional identity fields present (`browser`, `browserVersion`, `depsHash`, `commit`); baseline must be formal, single-shard serial, full selection, complete, passed, cleanup-clean, and green.
- **Per-case/suite identity and outcome:** case identity is `(file, path or fullName, line, column, occurrence)`. The verifier reports missing cases, extra cases, duplicate cases, and any outcome change. A baseline `pass` changing to `fail`/`skip`/`todo`/`cancelled`/`timeout` is a distinct `new_failure`/`new_skip`/etc.; any difference is an error even if the current run's own manifest says passed. Suites are compared similarly.
- **File and shard coverage:** every assigned file is in exactly one shard; every shard report has complete `run_start`/`run_complete`, no records after `run_complete`, consistent counts, file start/complete/summary, zero exit/signal, no duplicate/extra files, and matching per-case counts. File completion outcomes must match the baseline; missing/extra file completions are reported.
- **Qualification:** `--formal` rejects diagnostic, selected, or otherwise non-formal current runs with `run_not_formal`; baseline eligibility failures (`wrong_baseline_mode`, `baseline_selected`, `baseline_not_qualified`, etc.) are errors. A diagnostic comparison always has `comparison=diagnostic`, `equivalent=false`; it cannot be upgraded to formal by repeating or by `--formal`.
- **Expected passing summary:** `ok=true`, `exitCode=0`, `verdict=equivalent`, `comparison=formal`, `equivalent=true`, `runFormalEligible=true`, `baselineFormalEligible=true`, empty `errors` and `differences`, 53/53 files, 123/123 cases (all passed), and each shard exit 0. Runner exit must be 0 and manifest `verify.passed=true`. Verification failure exits 3.

Case order is not the equivalence criterion; identity mapping is. Timing and shard assignment are not expected to match, only environment/input identity, file coverage/outcomes, and per-case outcomes. A missing verification script, a non-formal current run, or a failed baseline preflight cannot produce a formal equivalence conclusion.

### 7.3 Acceptance standard and residual risks

- Per T01, parallel adoption needs **same machine, same code/build, a serial baseline, at least three alternating full comparisons, per-case equivalence, no new instability, and no resource residue**. One successful two-shard round does not satisfy this; the 3 alternating groups for the chosen candidate must all pass.
- Treat failed runs as real evidence. T01's failures were true test/child-process failures, not false positives; V02's `3221226505` child exits, X2's historic `c4` file-level abort, and X3's lack of a machine-wide lock for serial groups remain open inputs for V03. Non-reproduction is not proof of a fix.
- The formal serial baseline remains the safe default until a candidate clears the alternating full-comparison gate. Diagnostic runs, timing-only experiments, and `--durations` previews are useful for scheduling but never constitute formal equivalence evidence.

## 8. Recommendation

1. Run only the dry-run previews first (`P2`, `P3`, `P4`) to confirm the checked-in planner reproduces the three plans in Section 4.
2. After freezing inputs, create a fresh formal serial baseline (`S0`); the V02 baseline is stale for formal validation and only useful as a duration seed/diagnostic reference.
3. Test 2 shards diagnostically (`D2`), then only if clean run the three formal alternating comparisons (`F2`). Two shards have the best evidence base and the lowest resource risk, but T01's stability failures mean they are not adopted by default.
4. Only after 2 shards is clean and demonstrably faster, evaluate 3 shards with `--max-parallel 3` (`D3`/`F3`), then 4 shards with `--max-parallel 4` (`D4`/`F4`) under the explicit 10% improvement and resource/stop gates. Do not use round-robin for these experiments.
5. Regardless of the scheduling result, the high repeated per-case browser/server startup cost is the main optimization opportunity for total time and tail stability; scheduling tweaks alone cannot remove the 77.2 s indivisible pipeline pair or 121 harness lifecycles.

## Appendix A: Exact duration-strategy shard assignments (V02 weights)

All names are `tests/browser/<name>.spec.ts`; serial groups are kept whole.

### 2 shards

- **shard 0, 26 files, 382.0 s:** accounts-view, approval-position, attention-preparation, claude-mcp, codex-mcp, continuation-handoff, cursor-trust, engines-view, experiences-view, experiences, instruction-input, instructions, knowledge-reuse-flow, knowledge-reuse-wrapup, knowledge-reuse, management-access, navigation, pipeline, preferences-view, progress, project-history-settings, run-exec-meta, skill-sources, tasks, web-login-browser, workspace-usage
- **shard 1, 27 files, 384.7 s:** branch-composer, collaboration-knowledge, collaboration, cursor-mcp-overview, cursor-mcp, execution-observation, history-reference, knowledge-maintenance-fifth, language, model-options, plans, projects, prompts-view, proposal, restricted-approval, retry-continue, run-delivery, skills, storage-view, summary-settings, task-context, task-creation-ux, task-dialog, task-history, task-notifications, templates-view, todos

### 3 shards

- **shard 0, 17 files, 254.8 s:** accounts-view, attention-preparation, codex-mcp, cursor-trust, engines-view, experiences, history-reference, instruction-input, instructions, knowledge-reuse-flow, language, navigation, pipeline, progress, project-history-settings, run-exec-meta, task-creation-ux
- **shard 1, 18 files, 257.3 s:** approval-position, branch-composer, continuation-handoff, cursor-mcp, knowledge-maintenance-fifth, knowledge-reuse, management-access, model-options, plans, projects, prompts-view, run-delivery, storage-view, task-dialog, templates-view, todos, web-login-browser, workspace-usage
- **shard 2, 18 files, 254.6 s:** claude-mcp, collaboration-knowledge, collaboration, cursor-mcp-overview, execution-observation, experiences-view, knowledge-reuse-wrapup, preferences-view, proposal, restricted-approval, retry-continue, skill-sources, skills, summary-settings, task-context, task-history, task-notifications, tasks

### 4 shards

- **shard 0, 13 files, 191.8 s:** continuation-handoff, cursor-mcp, history-reference, pipeline, plans, preferences-view, project-history-settings, run-exec-meta, skills, summary-settings, task-context, task-creation-ux, web-login-browser
- **shard 1, 13 files, 191.9 s:** claude-mcp, engines-view, experiences-view, knowledge-reuse-flow, model-options, navigation, proposal, run-delivery, skill-sources, task-dialog, task-notifications, templates-view, workspace-usage
- **shard 2, 14 files, 191.6 s:** accounts-view, attention-preparation, branch-composer, collaboration-knowledge, collaboration, cursor-trust, execution-observation, instruction-input, knowledge-reuse, language, management-access, progress, prompts-view, todos
- **shard 3, 13 files, 191.4 s:** approval-position, codex-mcp, cursor-mcp-overview, experiences, instructions, knowledge-maintenance-fifth, knowledge-reuse-wrapup, projects, restricted-approval, retry-continue, storage-view, task-history, tasks

## Appendix B: Full per-file duration ranking (V02 baseline)

| Rank | File | Duration |
| ---: | --- | ---: |
| 1 | `task-dialog.spec.ts` | 54.65 s |
| 2 | `pipeline.spec.ts` | 46.17 s |
| 3 | `tasks.spec.ts` | 40.44 s |
| 4 | `projects.spec.ts` | 38.32 s |
| 5 | `collaboration.spec.ts` | 31.97 s |
| 6 | `run-exec-meta.spec.ts` | 31.01 s |
| 7 | `progress.spec.ts` | 28.50 s |
| 8 | `task-notifications.spec.ts` | 28.49 s |
| 9 | `knowledge-reuse.spec.ts` | 24.36 s |
| 10 | `task-creation-ux.spec.ts` | 23.98 s |
| 11 | `knowledge-reuse-wrapup.spec.ts` | 22.17 s |
| 12 | `run-delivery.spec.ts` | 22.04 s |
| 13 | `attention-preparation.spec.ts` | 20.08 s |
| 14 | `cursor-mcp-overview.spec.ts` | 19.76 s |
| 15 | `continuation-handoff.spec.ts` | 17.56 s |
| 16 | `knowledge-reuse-flow.spec.ts` | 17.37 s |
| 17 | `execution-observation.spec.ts` | 16.67 s |
| 18 | `plans.spec.ts` | 16.42 s |
| 19 | `experiences.spec.ts` | 16.36 s |
| 20 | `proposal.spec.ts` | 14.25 s |
| 21 | `management-access.spec.ts` | 14.22 s |
| 22 | `history-reference.spec.ts` | 13.96 s |
| 23 | `experiences-view.spec.ts` | 13.53 s |
| 24 | `knowledge-maintenance-fifth.spec.ts` | 12.62 s |
| 25 | `instruction-input.spec.ts` | 12.58 s |
| 26 | `collaboration-knowledge.spec.ts` | 11.17 s |
| 27 | `task-context.spec.ts` | 10.72 s |
| 28 | `approval-position.spec.ts` | 10.51 s |
| 29 | `claude-mcp.spec.ts` | 10.23 s |
| 30 | `language.spec.ts` | 9.31 s |
| 31 | `cursor-mcp.spec.ts` | 8.99 s |
| 32 | `codex-mcp.spec.ts` | 8.06 s |
| 33 | `skill-sources.spec.ts` | 7.03 s |
| 34 | `templates-view.spec.ts` | 6.82 s |
| 35 | `task-history.spec.ts` | 6.80 s |
| 36 | `web-login-browser.spec.ts` | 6.37 s |
| 37 | `accounts-view.spec.ts` | 6.29 s |
| 38 | `model-options.spec.ts` | 5.57 s |
| 39 | `retry-continue.spec.ts` | 5.15 s |
| 40 | `cursor-trust.spec.ts` | 5.01 s |
| 41 | `skills.spec.ts` | 4.91 s |
| 42 | `workspace-usage.spec.ts` | 4.68 s |
| 43 | `project-history-settings.spec.ts` | 4.63 s |
| 44 | `branch-composer.spec.ts` | 4.35 s |
| 45 | `restricted-approval.spec.ts` | 4.28 s |
| 46 | `instructions.spec.ts` | 4.20 s |
| 47 | `todos.spec.ts` | 4.15 s |
| 48 | `engines-view.spec.ts` | 4.00 s |
| 49 | `summary-settings.spec.ts` | 3.67 s |
| 50 | `preferences-view.spec.ts` | 3.39 s |
| 51 | `navigation.spec.ts` | 3.25 s |
| 52 | `prompts-view.spec.ts` | 2.96 s |
| 53 | `storage-view.spec.ts` | 2.75 s |

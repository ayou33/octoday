# V03 Isolation and Resource Ownership Static Audit

Date: 2026-12-31. Scope: current working tree in `Z:/Workspace/git@hub/front-day`, including V01.1/V02 isolation tooling and the concurrent V03 measurement change (`scripts/browser-tests.ts`, new `tests/browser-test-environment.test.ts`). Method: read-only static inspection of V01/V02 evidence and current test, runner, support, and server source. No full suites, browser runs, builds, or code edits were performed; the only file written is this report.

Status terms follow V01: **confirmed static fact** (read from current code), **observed evidence** (recorded in V01/V02 artifacts), and **unresolved hypothesis** (not proven by current evidence).

## Priority summary

1. **P0 — X1 and X2 remain unresolved and are not disproved by serial/non-reproduction.** V02's final green serial run (`20261231T144100Z-6ff666aa`, 53 files/123 cases) does not exercise two-shard/concurrent load and does not establish parallel stability. The concurrent measurement change also changes source inputs, so the V02 serial baseline is no longer same-input for current code.
2. **P0 — Resource registry owns directories, not processes or browser profiles.** Current H1-H3 support cleanup and outer sweeps close the most obvious temp-directory leaks, but they do not track `serve()` child PIDs, server workers/wrappers, Playwright/Chrome processes, anonymous Playwright profiles, or server-owned `octoday-web-login-*` profiles. Abrupt file-child death still leaves these to OS behavior, server-start sweeps, or manual inspection.
3. **P1 — Shared machine-wide resources are still only co-located.** `scripts/browser-tests-serial-groups.json` is a shard-mode same-shard co-location rule, not a mutex. OS clipboard (`pipeline.spec.ts`, `run-exec-meta.spec.ts`) and probe-close-rebind ports (`collaboration*.spec.ts`, plus several native tests) remain machine-wide shared resources.
4. **P1 — Manual cleanup chains remain in native tests.** `tests/web-login-browser.test.ts` and `tests/web-login.test.ts` use sequential `t.after` chains rather than `cleanupBrowserHarness`; an early rejection/hang can skip later steps. `site.stop()` has no `closeAllConnections()` or bound. Server-side browser-login shutdown/cancel still does not await profile cleanup; `cleanupOwnedProfilesSync()` remains unused.
5. **P1 — Crash observability is improved but incomplete.** H4 reporter fields and manifest diagnostics are present in the browser runner, but child-server stderr is swallowed by `serve()` pipes, per-file crash cause is only what Node exposes on events, diagnostic reports are not enabled, and the native `pnpm test` wrapper does not attach the H4 reporter.
6. **P1 — Targeted diagnostic experiments are needed for X1/X2; X3 needs plan/static verification, not another full serial run.** Schedule only bounded, isolated-temp experiments first; do not use full suites or the user's live clipboard without explicit consent.

## 1. Current execution topology and ownership rules

### 1.1 Native Node tests (`pnpm test` = `node scripts/run-regression-tests.ts`)

Current facts from `scripts/run-regression-tests.ts`, `tests/support.ts`, and `scripts/test-resource-registry.ts`:

- The wrapper creates one fresh `octoday-regression-*` registry directory under the OS temp root, sets `OCTODAY_TEST_RESOURCE_DIR` for the child tree, clears only `NODE_TEST_CONTEXT`, and runs native `node --test <targets>` with inherited cwd/stdout/stderr. It does not override concurrency, timeouts, retries, or the native test discovery rules.
- With no arguments it targets `tests/*.test.ts` and `verification/collaboration/*.test.ts`; with arguments it passes them through to `node --test`, so a diagnostic run can add `--test-concurrency=4` and reporter flags without editing the wrapper.
- `tests/support.ts` registers a harness directory with `trackOwnedDirectory('harness', dir)` immediately after `mkdtemp` and before any fallible setup. When `OCTODAY_TEST_RESOURCE_DIR` is set, it writes a version-1 record `{runId, shardId, ownerPid, kind, path, createdAt}`. Native runs do not set `OCTODAY_TEST_RUN_ID`/`OCTODAY_TEST_SHARD_ID`, so each test-file process uses a per-process local token (`local-<pid>-<random>`) and `shardId: null`.
- Tracked paths must be absolute, existing, non-symlink directories strictly inside the OS temp root (including realpath containment). Explicit cleanup is idempotent and concurrent-safe; a successful removal deletes the record.
- A lazily installed, once-only `process.on('exit')` hook kills only direct `serve()` children held in `activeChildren` (`SIGKILL`, no scan), removes tracked directories synchronously with symlink/directory checks, and deletes records. `SIGINT`/`SIGTERM` run the same synchronous cleanup and re-raise when no other listener remains. `SIGKILL`, Windows hard terminate, native abort and abrupt file-child death cannot run these hooks.
- After the native runner closes, the wrapper reads only its own registry, groups records by `(runId, shardId)`, skips the whole group if any recorded `ownerPid` is alive, and calls `sweepResourceRecords` for dead groups. `sweepResourceRecords` revalidates absolute temp-root containment, every path component (rejecting symlinks/junctions and realpath escapes), exact `runId`/`shardId`, and existence before `rmSync`. Invalid records are reported and left. If records remain the registry directory remains. A hard-killed wrapper leaves its registry and recorded dirs untouched.
- The wrapper records and sweeps directories only. It has no child-PID registry and never kills orphan processes. It also does not capture per-file exit facts; its stdout/stderr is the native Node runner output.

### 1.2 Browser tests (`scripts/browser-tests.ts`, `scripts/browser-tests-core.ts`)

- Modes: `serial` (one shard, `--test-concurrency=1`), `concurrency` (single Node process with `--test-concurrency=N`; diagnostic-only, cannot be formal; serial groups are rejected/not enforced), `shard` (one child `node --test` per shard; default in-shard concurrency 1, default max-parallel `min(2, machine cap)`). Formal equivalence requires a validated same-input green serial baseline; selected runs (`--file`) are always `serial`, non-formal, `selected-strict`.
- Every shard child is spawned with `cwd: root`, inherited `process.env` plus `buildChildEnv`: removes all five `NOTIFICATION_ENV_KEYS` and `NODE_TEST_CONTEXT`, sets `OCTODAY_TEST_NOTIFICATIONS=silent`, `OCTODAY_TEST_NOTIFICATIONS_LOG=<runDir>/logs/shard-N.notifications.jsonl`, `OCTODAY_DISABLE_COLLAB_NOTICES=1`, run/shard/mode/root/product metadata, and `OCTODAY_TEST_RESOURCE_DIR=<runDir>/resources/shard-N`. Other host env (including `TEMP`/`HOME`/`NODE_OPTIONS`) is inherited.
- On POSIX shard children are spawned detached (process group); Windows uses `windowsHide`. Abort kills active process trees with `taskkill /pid /T /F` on Windows or process-group signals on POSIX (force escalation after 3 s), with a 15 s emergency exit fallback. Normal run timeout is unset unless `--timeout-ms` is supplied.
- A per-shard registry directory is created before spawn. On shard close, abort, or diagnostics finalization, the runner sweeps records matching that run/shard using `sweepResourceRecords`. Cleanup records mark shard report/logs/resources and `notifications-silent` as blocking; durations non-blocking; `subprocesses` checks the runner's active child map; post-run orphan scan is read-only and non-blocking, and only runs when the run was not aborted.
- `notifications-silent` checks `runDir/logs/shard-N.notifications.jsonl`. In current `tests/support.ts`, `serve()` ignores the inherited log path and chooses a harness-local `test-notifications.jsonl` for silent/record unless the test passes an explicit env value. Thus the runner check is effectively a placeholder; actual silence is enforced by `serve()` defaults and the dedicated record tests.
- H4 reporter (`scripts/browser-test-reporter.ts`) records `file_start`, `file_complete` with observed Node error fields and derived classification, bounded/redacted `test:stderr`/`test:stdout`/diagnostic records, file lifecycle warnings, and `run_complete.state` (`filesStarted`, `filesCompleted`, `filesMissingComplete`, `filesMissingSummary`, `filesCompleteWithoutSummary`, `filesFailed`, `fileLastEvents`, capture counters). Runner manifest diagnostics add report truncation/last-event facts, aggregate shard `stderrTail`, resource cleanup, and exit code/signal. It does not capture server-child stderr or OS-level crash records.
- Source identity (`captureSourceInputs`, format 2) hashes `server/`, `shared/`, `src/`, `tests/browser/`, `tests/fixtures/`, `tests/support.ts`, `scripts/browser-test*`, `tests/browser-test*`, `scripts/browser-tests-serial-groups.json`, and transitive local imports from runtime roots. The concurrent V03 measurement change adds `tests/browser-test-environment.test.ts` and edits `scripts/browser-tests.ts`, so prior V02 baseline manifests will report changed source inputs until a fresh same-input baseline is captured.

### 1.3 `tests/support.ts` lifecycle details

- `harness()` uses `mkdtemp` under `realpath(tmpdir())` with prefix `front day test-`, then creates `test project` and one provider wrapper (`agent.ts`) per engine provider.
- `browserHarness()` wraps harness creation, `serve()`, browser launch, and browser augmentation in one `try`. Setup failure runs `cleanupBrowserHarness` with failure-isolated steps in order: `beforeClose`, bounded `browser.close` (default 10 s), bounded `app.stop` (default 15 s), `harness.cleanup`, custom `cleanup`; the original error is preserved first and cleanup failures are aggregated. Success registers one `t.after` using the same chain.
- `serve()` spawns `node [--import preload] server/index.ts` with `cwd: root`, `stdio: pipe`, temp `PATH` prefix, missing `CLAUDE_CODE_EXECUTABLE`, temp `OCTODAY_SKILLS_HOME` unless explicit `OCTODAY_SKILLS_HOME`/`HOME`/`USERPROFILE` is supplied, `FRONT_DAY_PORT=0`, temp data dir/preferences file, then caller env overrides. It merges inherited `process.env`; it deletes only `OCTODAY_TEST_NOTIFICATIONS`, `OCTODAY_TEST_NOTIFICATIONS_LOG`, and `OCTODAY_DISABLE_COLLAB_NOTICES` before writing validated values. Inherited `OCTODAY_TEST_DESKTOP_LOG`/`OCTODAY_TEST_ENV_PROBE` can therefore pass through when the outer env has them (the browser runner strips all five first; the native wrapper does not).
- `serve()` validates notification mode (`silent|record|real`; default `silent`), defaults notification log to harness-local `test-notifications.jsonl` for silent/record, and defaults `OCTODAY_DISABLE_COLLAB_NOTICES=1` only in silent mode. Startup has a 30 s timeout; startup/pairing/cookie failure stops the child before rethrowing. `stop()` is idempotent/bounded: signal `SIGTERM` by default, wait up to 10 s, `SIGKILL`, bounded grace, then reject.
- `launchBrowser()` calls Playwright `chromium.launch({ executablePath, headless: true })` without `userDataDir`, so Playwright creates an anonymous temp profile. That browser/profile is not registered in the resource registry; only the bounded `browser.close()` and Node's own process lifetime govern it.
- Direct `serve`/`harness` call sites outside `browserHarness` still sequence cleanup manually; their harness directory is still tracked for process-exit/outer sweep, and `serve`'s own exit hook tracks direct children, but the manual cleanup order itself is not failure-isolated.

### 1.4 Resource matrix

| Resource | Native Node tests (`pnpm test`) | Browser tests (`scripts/browser-tests.ts`) | Current gaps / risks |
| --- | --- | --- | --- |
| Ports | Every `serve()` uses `FRONT_DAY_PORT=0` (`127.0.0.1`, ephemeral). Direct test HTTP/HTTPS servers generally `listen(0)` and stay bound (`web-login.test.ts` keeps its HTTPS site bound). Several collaboration/notification tests use `freePort()` probe-close-rebind. | Same `serve()` rules. Collaboration specs use probe-close-rebind; `pipeline`/`task-context`/`task-creation-ux` keep direct HTTP servers bound; `web-login-browser.spec.ts` uses server-side synthetic browser login (per-launch host resolver in preload); `web-login-browser.test.ts` is native and keeps its HTTPS site bound on `0`. | Probe-close-rebind is machine-wide TOCTOU across files, shards, concurrent runner invocations, and other host processes. Groups only co-locate two files. |
| Temp directories | `harness()` dirs under real OS temp, unique `mkdtemp`; recorded in wrapper registry; explicit cleanup + process-exit hook + dead-owner wrapper sweep. Wrapper registry itself under OS temp. | `harness()` dirs under OS temp; recorded per shard in `runDir/resources/shard-N`; swept after shard close/abort. | Registry sweep only removes recorded temp-root dirs. Hard-killing the wrapper/runner skips sweep. Caller-owned paths outside temp root (notably pipeline downloads) are never tracked. |
| Browser profiles | `tests/web-login-browser.test.ts` server child creates `octoday-web-login-*` profiles under shared OS temp with sidecar pid; stale fixture also in shared temp. Other native tests use no browser (except browser-login spec? browser tests). | Playwright launches anonymous profiles for every `browserHarness`; server-side browser login creates owned `octoday-web-login-*` under OS temp. | Playwright profiles not registered/swept. Owned login profiles not in test registry; swept only on next server start/login when owner pid is dead/stale. Shared-temp sweep is machine-wide and scans all entries. `cleanupOwnedProfilesSync()` is unused. |
| Env / HOME | `serve` merges host env and overrides only listed keys; most tests inherit real `HOME`/`USERPROFILE`/`LOCALAPPDATA`; tests that write configs use temp HOME. MCP status/setup reads real home config paths (`~/.cursor/mcp.json`, `~/.claude.json`, etc.). | Shard env strips notification keys/NODE_TEST_CONTEXT and forces silent; rest inherited. Tests may pass explicit per-case env (e.g. `CODEX_HOME`, fake `HOME`). | Machine-dependent read-only home state can affect results; explicit notification override allowed for record tests; two notification probe keys are not stripped by `serve` in native mode. |
| Cwd | Test file and server child cwd = repo root; wrapper preserves cwd. No `process.chdir` found in tests. | Shard child cwd = repo root; `serve` cwd = repo root; fixture/agent project cwd = harness project dir. | No shared-cwd mutation found. Pipeline creates unique `.handoff-downloads-*` under repo `node_modules`, outside temp-root registry. |
| Notifications / desktop | `serve` defaults silent, validates explicit mode, uses harness-local log; inherited notification vars stripped except `OCTODAY_TEST_DESKTOP_LOG`/`OCTODAY_TEST_ENV_PROBE` as noted. | Runner forces silent and strips all five notification keys; notification-specific specs explicitly pass `record`/desktop log in harness env. Runner's `notifications-silent` check path is not the support log path. | Formal isolation depends on `serve` defaults and explicit test env, not the runner check. No tests use `real` mode. |
| Service children / workers / browsers | `serve` tracks direct child in `activeChildren`; exit hook SIGKILLs direct children; `stop` bounded. Server forks process workers; workers run provider wrapper with taskkill tree on disconnect/stop; 1 s drain timer. | Same plus shard-level `taskkill /T /F` / POSIX group kill on abort; post-run read-only orphan scan. | Registry has no PIDs; exit hook cannot kill workers/wrappers/Chrome; orphan scan never kills and runs only after non-aborted runs. Server child orphan on abrupt file death is not guaranteed covered (Windows non-detached probe died with parent; POSIX reparenting possible). |
| Browser processes / Playwright | `browserHarness` bounded `browser.close`; launch/close failure isolated. | Same per file. | Playwright driver/Chrome process trees and anonymous profiles are not directly tracked; bounded close may time out while underlying close continues. Route gates can delay close. |
| Shared OS clipboard | No native OS clipboard use found. | `pipeline.spec.ts` and `run-exec-meta.spec.ts` grant clipboard permissions and call `navigator.clipboard.readText()`; `progress` mocks clipboard; other specs synthesize `ClipboardEvent`/`DataTransfer`. | Machine/desktop-global; group prevents only the two files from running concurrently in one shard. Not restored/cleared. |
| Repo outputs | Test fixtures under OS temp; some tests copy/create fixtures there. | Harness dirs under temp; pipeline downloads under `node_modules/.handoff-downloads-*`. | Abrupt death leaves pipeline downloads outside registry; unique names avoid collisions but residue is not swept. |

### 1.5 Browser-login module ownership

Current server code (`server/resources/browser-login.ts`, `browser-profile.ts`, `server/index.ts`):

- Owned profiles are created under `tmpdir()` with `mkdtemp` prefix `octoday-web-login-` and a `.octoday-owner.json` sidecar (`pid` = server process pid). `sweepStaleProfiles()` scans the base temp directory on server startup (`prepareBrowserLogin`) and before each login, removing only matching sidecar profiles whose owner pid is dead or older than the stale threshold; active in-process profiles are kept.
- `closeAllBrowserLogins()` only cancels active login sessions; `shutdown()` does not await login `finally`/profile release. `closeSession()` races the first `context.close()` against 8 s, then awaits a second `context?.close()` without a timeout before `profile.release()`. `cleanupOwnedProfilesSync()` exists but has no caller. On Windows hard termination the server's JS shutdown may not run; next server start/login sweep is the safety net.
- Test-side registry/exit hooks do not know about these server-owned profiles.

## 2. X1 analysis: `execution-observation.spec.ts`, `cursor-mcp-overview.spec.ts`, `3221226505`

### Recorded evidence

- T01 formal-acceptance history records two-shard run `shard-3` failing `execution-observation.spec.ts` with child process exit `3221226505` and no `file_summary`, and a later batch-5 parallel run (`20261230T134833Z-6f7bdc59`) failing `cursor-mcp-overview.spec.ts` with the same exit code; missing cases were listed by validation. Both passed in serial baselines.
- V01 E2 ran five bounded attempts on a frozen snapshot: each file alone once (20.1 s / 24.4 s), forward and reverse pairs at `--test-concurrency=2` (37.5 s / 42.1 s), and a pair with `task-dialog.spec.ts` (70.6 s, 42 owned processes peak, ~5.36 GiB free minimum observed). All passed; no `3221226505`, no non-zero exits, no temp/process residue.
- V02 final structured serial run passed 123/123 cases on current integrated inputs; it did not run shards/concurrency. V01/V02 both record X1 as unresolved, not fixed.

### Current code facts

- `tests/browser/execution-observation.spec.ts` registers three runtime cases (one explicit, plus cursor/codex loop), each with a fresh `browserHarness`. Each case passes `preload: tests/fixtures/execution-efficiency/observation-clock.ts`; that preload runs only in the server child (`mock.timers` Date and `Store.prototype.append` patch), not in the test-file process. Each case starts a server child, a Playwright browser, and a server-side process worker/wrapper/agent fixture; fixture agent code includes intervals/timers for hold/permission paths. Each case uses unique harness temp/port 0.
- `tests/browser/cursor-mcp-overview.spec.ts` registers two cases, each with fresh `browserHarness`. Case 2 creates a directory junction inside its own harness and installs a `page.route` handler whose GET waits on `getGate.promise`; `getGate.resolve()` is at the end of the test with no `try/finally`. If failure/timeout happens earlier, the route stays pending until the bounded `browser.close()` (10 s) in `cleanupBrowserHarness`; case 1 resolves its gate in `finally`. Neither file mutates test-file process env/cwd/timers.
- Current support fixes mean setup failures and cleanup rejections no longer leak the harness directory or skip later cleanup steps on normal exits; harness dirs are recorded for outer sweep. Current files still rely on `t.after` for browser close/server stop/harness cleanup; abrupt death skips JS hooks.
- Current H4 runner can now record per-file `file_complete` observed error fields (`exitCode`, `signal`, `failureType`, `errorCode` when Node supplies them), file lifecycle/missing-summary facts, bounded/redacted file stdout/stderr, shard stderr tail, and resource cleanup in manifest diagnostics. It still cannot capture internal server stderr (captured in `serve()`'s in-memory pipe buffers and lost on crash), does not enable Node diagnostic reports, and has no OS crash record capture. H4 probes showed Windows forced kills yielding `signal:null` and exit code 1/7, `process.abort()` 134, and only synthetic fixtures preserving `3221226505`.
- The browser runner spawns one `node --test` shard process per shard with in-shard concurrency 1; Node spawns each spec file in its own child process. Both T01 failures occurred in the two-shard topology (two shard processes, 25 files each, concurrent browser/server load), which was not reproduced by bounded pairs. `3221226505` is Windows `0xC0000409` (`STATUS_STACK_BUFFER_OVERRUN`), a generic fail-fast code compatible with V8/CRT fatal aborts or OS termination; the evidence does not identify which process/module caused it or whether the two events share a cause.

### Assessment

- Confirmed static: current files are resource-heavy multi-harness browser files; abrupt file death still leaks Playwright/Chrome processes and anonymous profiles beyond the harness directory; case 2 has an unresolved route-gate path on failure; child-server crash stderr is unavailable; runner has no crash-report or WER capture.
- Unresolved: whether `3221226505` is resource pressure, native Node/V8 abort, browser/child lifecycle interaction, OS/security termination, or another mechanism. Non-reproduction in five V01 attempts and serial V02 passes does not resolve X1. Current code differs from T01 inputs, so historical failures cannot be asserted as same-input for current code.

## 3. X2 analysis: `web-login-browser.test.ts` c4 file failure

### Recorded evidence

- V01 baseline c4 (`node --test --test-concurrency=4 tests/*.test.ts verification/collaboration/*.test.ts`, 121 files): `tests/web-login-browser.test.ts` failed at file level in ~2.06 s with `ERR_TEST_FAILURE`/`testCodeFailure`, message `test failed`, no case-level events, and left one harness directory (`front day test-DkklYu`). The same file passed at default concurrency (65.0 s), c1 (33.6 s), and c2 (35.7 s) in the same series.
- V01 fresh c4 evidence: file alone passed (2/2 cases, 42.96 s); complete 121-file c4 passed (718/718, 242.8 s); forward/reverse 4-file c4 subsets (with `web-login.test.ts`, `runs.test.ts`, `task-notifications.test.ts`) passed 37/37 each (112.4 s / 110.5 s). Observed c4 failure rate 1/4 attempts overall, only the original.
- V02 final `pnpm test` passed 129 files/776 tests (245.1 s) using the new native wrapper at Node's default concurrency, not fixed c4; X2 remains open.

### Current code facts

- `tests/web-login-browser.test.ts` still has two sequentially declared tests. Test 1 creates `harness()`, registers `t.after` before `serve()` (but after harness), and stops app/harness manually. Test 2 creates `harness()`, then `startSite()` (local CA + HTTPS server listening `127.0.0.1:0`), only then registers `t.after(async () => { await app?.stop(); await site.stop(); await h.cleanup() })`, then starts `serve()` with `OCTODAY_BROWSER_LOGIN=synthetic`, verify timeout 1200 ms, and `tests/fixtures/web-login-browser.ts` preload.
- `site.stop()` only calls `server.close()` without `closeAllConnections()` or a bound. The synthetic preload registers `ignoreHTTPSErrors`, `--no-proxy-server`, host resolver mapping, and manual-verification automation; server admission requires both synthetic env and a registered test policy.
- Each server-side login creates an owned `octoday-web-login-*` profile under shared OS `tmpdir()`, launches Chrome persistent context, and closes session/profile in `finally` via `closeSession` (8 s race then unbounded second close). Test 2 creates a stale profile fixture directly in shared `tmpdir()` (`octoday-web-login-stale-w02-<uuid>` + sidecar dead pid) with only a `t.after` removal; it is not registered with support's resource registry. `ownedProfilesForPid` scans all owned profiles in shared `tmpdir()`.
- Current support adds H1 early harness registration/setup cleanup, H2 process-exit sync cleanup/records, H3 failure-isolated bounded browserHarness cleanup, and server stop bounds. However this test does not use `browserHarness`: its manual `t.after` is still sequential, and its harness directory is tracked (so normal process exit and dead-owner wrapper sweep cover it), while its site/server/profile state relies on other cleanup. The `pnpm test` wrapper sweeps dead-owner recorded dirs only after the entire native runner closes, not after each file; it has no PID records and does not kill orphan servers/Chrome.
- Current server shutdown still only calls `closeAllBrowserLogins()` (cancel sessions) without awaiting profile release; `cleanupOwnedProfilesSync()` remains unused; next server start `prepareBrowserLogin()` and each login run `sweepStaleProfiles()` over shared temp. Windows hard kill may skip JS handlers; server child is non-detached (V02 probe: non-detached child died with killed test file process on Windows; POSIX reparenting risk remains), but Chrome grandchildren/profile residue is not guaranteed reaped.
- Current native wrapper does not attach the H4 browser reporter or capture per-file exit details; native Node spec output is the only default evidence. A recurrence at c4 would need an explicit custom reporter invocation to expose Node `file_complete` observed fields.

### Assessment

- The historical residue (harness dir) would now be covered by support process-exit/outer dead-owner sweep on normal native-wrapper runs, and setup failures are cleaned; this reduces residue but does not identify the cause of the 2-second file-level failure.
- Remaining confirmed static risks: manual sequential `t.after`; `startSite()` before `t.after`; unbounded/no-force-close `site.stop()`; shared-temp stale profile and owned-profile sweep interactions; server-owned profile cleanup not awaited on shutdown and `cleanupOwnedProfilesSync` unused; unbounded second `context.close()`; lack of PID tracking for abrupt death; native wrapper doesn't override Node concurrency, so high-concurrency runs remain possible.
- The original failure at ~2 s with no case events and one created harness dir is compatible with premature file-child death during early setup/module/test startup, but no exit code/WER/child stderr was captured. Hypotheses (resource pressure at c4, Node/OS transient, browser-login setup/cleanup interaction) are unconfirmed.

## 4. X3 analysis: serial groups and machine-wide resources

Current semantics from `scripts/browser-tests-core.ts` / `scripts/browser-tests.ts`:

- `scripts/browser-tests-serial-groups.json` contains only:
  - `["collaboration.spec.ts", "collaboration-knowledge.spec.ts"]`
  - `["pipeline.spec.ts", "run-exec-meta.spec.ts"]`
- Groups are loaded only in `--mode shard`. Each group is one scheduling unit assigned to one shard; with default in-shard concurrency 1, members run sequentially in that shard. `--concurrency-in-shard > 1` with non-empty groups is rejected. In `--mode serial` the whole suite is already sequential (groups are not loaded/reported). In `--mode concurrency --diagnostic`, groups are not enforced and `--serial-groups` is rejected; concurrency mode cannot be formal.
- A group does not exclude other shards, other runner invocations, other tests, or unrelated host processes. It is only same-shard co-location.

Resource-specific facts:

- **Collaboration port TOCTOU:** `collaboration.spec.ts` and `collaboration-knowledge.spec.ts` repeatedly create a net server on `127.0.0.1:0`, read the port, close it, then ask the server child to bind that exact port. Other browser tests bind ephemeral listeners directly (`pipeline.spec.ts`, `task-context.spec.ts`, `task-creation-ux.spec.ts`, `web-login*.spec.ts`) and native tests also use `freePort()` probe-close-rebind (`task-notifications.test.ts`, `collaboration-lifecycle.test.ts`, `collaboration-notices.test.ts`, `verification/collaboration/auto-start.test.ts`, `capacity-recovery.test.ts`, `lifecycle.test.ts`). The group only prevents the two collaboration browser files from racing each other inside one shard; another shard, native runner, or host process can still take the port. Failure is explicit bind/start failure, not a false pass.
- **OS clipboard:** `pipeline.spec.ts` uses `grantPermissions(['clipboard-read','clipboard-write'])` and `navigator.clipboard.readText()` once; `run-exec-meta.spec.ts` does so in two cases. `progress.spec.ts` mocks clipboard; `continuation-handoff`, `instruction-input`, `tasks` use synthetic `ClipboardEvent`/`DataTransfer`. The OS clipboard is desktop-global; group only prevents the two files racing each other in one shard. Clipboard content is not restored/cleared.
- **Other shared resources:** browser-login profiles/sweeps use shared OS temp; all harness temp/Playwright anonymous profiles share the OS temp root (unique names); pipeline downloads use unique repo `node_modules/.handoff-downloads-*`; native tests inherit real HOME for read-only MCP/skills config. None require cross-file exclusivity today except the probe-close-rebind port races and OS clipboard; they do require ownership/cleanup and isolated temp roots for reliable diagnostics.

## 5. Tests needing exclusive / serial / shared resources

| Class | Files / resources | Requirement |
| --- | --- | --- |
| Machine-wide exclusive (currently only co-located) | `tests/browser/pipeline.spec.ts`, `tests/browser/run-exec-meta.spec.ts` (OS clipboard) | True exclusive interval across all runners/users, or replace with in-page isolated clipboard; current shard group is insufficient in principle. Do not overwrite user clipboard automatically in experiments. |
| Machine-wide port ownership (currently probe-close-rebind) | `tests/browser/collaboration.spec.ts`, `tests/browser/collaboration-knowledge.spec.ts`; native `tests/task-notifications.test.ts`, `tests/collaboration-lifecycle.test.ts`, `tests/collaboration-notices.test.ts`, `verification/collaboration/{auto-start,capacity-recovery,lifecycle}.test.ts` | Direct reserved binding or explicit exclusive interval; current browser group only co-locates the two browser files. |
| Serial only within file / case sequence | All browser specs and native test files (Node test default runs cases sequentially within a file; each file is a separate process) | No test currently uses `concurrency: true` at case level. Keep file-level isolation; do not share mutable harness/state between cases. |
| Shared OS temp / profile namespace | `tests/web-login-browser.test.ts` (stale fixture + owned profiles), any server-side browser-login run (`tests/browser/web-login-browser.spec.ts` enables synthetic admission but does not itself assert owned profiles), server browser-login generally | Unique ownership records/sidecars and dead-owner sweeps; cannot assume exclusive temp. Shared-temp sweeps must keep pid/token checks; stale fixture should be isolated/registered. |
| Shared host capacity only (isolated temp/ports) | X1 files (`execution-observation.spec.ts`, `cursor-mcp-overview.spec.ts`), heavy browser specs (`pipeline.spec.ts`, `collaboration.spec.ts`, etc.) | No shared mutable resource found, but each case creates server + Chrome + workers. Need bounded concurrency admission and per-file crash evidence rather than a blanket serial lock, unless V03 qualification decides otherwise. |
| Shared repo path | `tests/browser/pipeline.spec.ts` downloads under repo `node_modules` | Unique per run, but outside temp-root registry; caller cleanup can be skipped on abrupt death. Keep cleanup callback and treat residue as ownership gap. |
| Read-only host home state | Native/browser tests inheriting real `HOME`/`USERPROFILE` and reading MCP/skills configs | Not a write conflict; results can be machine-dependent. Fake-home tests cover writes; consider isolation for reproducible diagnostics. |

## 6. Minimal diagnostic experiments for the main Agent to schedule

Common rules for any scheduled experiment: freeze inputs and record current source/build digest before/after; use a dedicated empty `TEMP`/`TMP`/`TMPDIR` root per attempt (for example an experiment-owned directory under OS temp), pre-create output directories under `verification/v03/raw/<label>/`, and write logs there; run one factor at a time on an otherwise idle host; do not edit tests/scripts/assertions/timeouts; preserve every attempt and raw output; inspect leftover paths/processes before cleanup; kill only experiment-owned processes identified by recorded PID/parentage/cmdline; clean only experiment-owned temp roots after evidence capture. `--mode serial --file` runs are non-formal selected-strict and cannot be baselines. `--mode shard --diagnostic` runs are non-formal diagnostic. Do not run full suites for this audit.

### E1 (P0, cheap, no tests): Confirm X3 plan semantics and current input identity

Read-only plan checks; no browser tests started:

```text
node scripts/browser-tests.ts --mode shard --shards 2 --strategy duration --max-parallel 2 --diagnostic --dry-run
node scripts/browser-tests.ts --mode concurrency --concurrency 2 --diagnostic --dry-run
```

Capture plan JSON; confirm the two serial groups are co-located in one shard, `serialGroupsSupported` is true only for shard, and concurrency plan exposes no group enforcement. Also capture `captureSourceInputs` digest / build identity in an explicit log so V03 knows the concurrent measurement change invalidates the V02 baseline for formal comparisons. No code changes.

### E2 (P1, ~45-60 s + isolated temp): Validate current H4/resource path on X1 files serially

Run on the exact two files only, structured selected-strict (non-formal), with isolated temp:

```text
node scripts/browser-tests.ts --mode serial --selection-origin explicit \
  --file tests/browser/execution-observation.spec.ts \
  --file tests/browser/cursor-mcp-overview.spec.ts \
  --out verification/v03/raw/x1-selected
```

Capture manifest `diagnostics` for both shards/files, `filesCompleteWithoutSummary`, `stderrTail`, `resourceCleanup`, cleanup records, and temp-root contents. This is a baseline check of current H4 and cleanup behavior, not a reproduction of T01 concurrency.

### E3 (P1, bounded concurrency; schedule first): X1 pair with H4 reporter and crash evidence

Use the current two-suspect pair at concurrency 2, isolated temp, existing reporter, and Windows crash capture. Suggested single attempt (repeat at most once with reversed order if budget allows; do not treat non-reproduction as resolution):

```text
node --test --test-concurrency=2 \
  --test-reporter=spec --test-reporter-destination=stdout \
  --test-reporter=file:///Z:/Workspace/git@hub/front-day/scripts/browser-test-reporter.ts \
  --test-reporter-destination=verification/v03/raw/x1-pair-1/report.jsonl \
  tests/browser/execution-observation.spec.ts tests/browser/cursor-mcp-overview.spec.ts
```

Run with isolated `TEMP`/`TMP`/`TMPDIR`; optionally add a separate attempt with `NODE_OPTIONS=--report-on-fatalerror --report-directory=<owned dir>` as its own factor (do not mix with the clean attempt). Immediately after the run capture Windows Application Error/Windows Error Reporting events for the run window, process tree/temp/profile inventory, and reporter `file_complete` observed/exit fields. On failure, preserve the exact events and inspect Node reports/WER before any cleanup or retry. If the failure escapes without useful cause evidence, do not merge it with X2.

### E4 (P2 only if X1 needs full topology): X1 full two-shard diagnostic with current H4 runner

If the bounded pair does not reproduce and V03 still needs T01-like load, schedule one diagnostic full run on frozen current inputs (not formal; ~6-7 min based on T01/V01) with isolated temp, WER capture window, and optional external process/memory sampler owned by the experiment:

```text
node scripts/browser-tests.ts --mode shard --shards 2 --strategy duration \
  --max-parallel 2 --diagnostic --out verification/v03/raw/x1-shard-diag
```

Preserve manifest, reports, shard logs, stderr tails, resource cleanup, orphan scan, and crash records. Do not use as a formal baseline. Only escalate to this after bounded experiments and only with explicit budget approval.

### E5 (P1, bounded c4; schedule for X2): X2 four-file c4 reproduction with H4 reporter

Use the recorded V01 c4 subset and isolated temp; direct Node invocation preserves pre-wrapper residue for evidence:

```text
node --test --test-concurrency=4 \
  --test-reporter=spec --test-reporter-destination=stdout \
  --test-reporter=file:///Z:/Workspace/git@hub/front-day/scripts/browser-test-reporter.ts \
  --test-reporter-destination=verification/v03/raw/x2-c4-direct-1/report.jsonl \
  tests/web-login-browser.test.ts tests/web-login.test.ts \
  tests/runs.test.ts tests/task-notifications.test.ts
```

Capture per-file reporter events (`file_complete` observed exitCode/signal, logs, missing summary), Windows WER/Application Error events, isolated temp inventory (`front day test-*`, `octoday-web-login-*`, Playwright profiles), and process inventory before cleanup. Optionally follow with one wrapper run to validate current cleanup path:

```text
node scripts/run-regression-tests.ts --test-concurrency=4 \
  --test-reporter=spec --test-reporter-destination=stdout \
  --test-reporter=file:///Z:/Workspace/git@hub/front-day/scripts/browser-test-reporter.ts \
  --test-reporter-destination=verification/v03/raw/x2-c4-wrapper-1/report.jsonl \
  tests/web-login-browser.test.ts tests/web-login.test.ts \
  tests/runs.test.ts tests/task-notifications.test.ts
```

Observe wrapper cleanup summary/stderr and verify registry removal; do not run the full 129-file inventory at c4 unless the bounded evidence indicates recurrence and the main Agent explicitly approves the cost. Because historical rate was 1/4 and only the original failed, one or two clean attempts are weak evidence, not resolution.

### E6 (P2, conditional): X3 dynamic exclusivity checks

Default: do not run further dynamic tests; retain serial groups and document they are co-location only. A clipboard-load experiment would overwrite the user's desktop clipboard, so do not schedule it automatically; require explicit user consent, avoid unknown clipboard content, and do not use an external clipboard writer loop unless isolated/restorable. For collaboration port TOCTOU, only schedule a bounded concurrent/reversed pair (or an experiment-owned port-churn probe) if the main Agent intends to change port ownership; otherwise the static/dry-run evidence is sufficient for V03.

## 7. File ownership risks

| File / owner | Current risk |
| --- | --- |
| `tests/support.ts` (test infrastructure) | Registry covers temp-root directories only; no child-PID records or process-tree kill beyond direct `serve()` children; Playwright/Chrome processes and profiles not registered; `serve` leaves `OCTODAY_TEST_DESKTOP_LOG`/`OCTODAY_TEST_ENV_PROBE` inherited from parent env; direct `serve`/`harness` callers still use manual t.after chains. |
| `scripts/test-resource-registry.ts` / `scripts/run-regression-tests.ts` (test infrastructure/tooling) | Wrapper sweeps only dead-owner recorded directories after native runner ends; no per-file sweep; hard-killed wrapper leaves registry; no child-process reaping; invalid/residual records retained by design. Sweep ownership is path-safe, not process-safe. |
| `tests/web-login-browser.test.ts`, `tests/web-login.test.ts` (test owners) | Sequential manual `t.after`; `startSite()` before cleanup registration in test 2; `site.stop()` lacks `closeAllConnections()`/bound; shared-temp stale profile fixture not registered; relies on server sweep; `ownedProfilesForPid` scans shared temp. |
| `server/resources/browser-login.ts`, `browser-profile.ts`, `server/index.ts` (resources module) | `cleanupOwnedProfilesSync()` unused; shutdown cancels sessions but does not await profile release; `closeSession` has an unbounded second close; profiles/sweeps are shared-temp-scoped; server-owned profile ownership is invisible to test registry/exit hooks. |
| `tests/browser/execution-observation.spec.ts`, `tests/fixtures/execution-efficiency/observation-clock.ts` (execution-efficiency test owner) | Three heavy harness cases; server-only timer mock; fixture intervals/timers; abrupt death leaves Chrome/Playwright profile/worker residue outside harness sweep. |
| `tests/browser/cursor-mcp-overview.spec.ts` (engine-MCP test owner) | Two heavy harness cases; case 2 holds a `page.route` GET gate until the end with no `try/finally`; pending route can delay browser close; junction/temp path within harness. |
| `tests/browser/pipeline.spec.ts`, `tests/browser/run-exec-meta.spec.ts` (browser test owners) | OS-global clipboard with co-location-only serial group, not cleared; pipeline downloads directory under repo `node_modules` outside temp-root registry and depends on caller cleanup. |
| `tests/browser/collaboration.spec.ts`, `tests/browser/collaboration-knowledge.spec.ts` (collaboration test owners) | Probe-close-rebind port TOCTOU; serial group only prevents internal same-shard race; other shards/runners/host processes can take the port. |
| `scripts/browser-tests-serial-groups.json`, `scripts/browser-tests-core.ts`, `scripts/browser-tests.ts` (verification tooling) | Groups only shard-mode co-location; concurrency mode diagnostic-only; no coverage validation for new listener/clipboard tests; selected mode cannot split shards; no per-file child wrapper/diagnostic report/WER capture; `notifications-silent` checks a path support does not write; orphan scan is read-only and post-run. |
| `scripts/browser-test-reporter.ts`, `scripts/browser-test-verify.ts` (verification tooling) | H4 captures Node event facts and bounded/redacted logs only; child-server stderr and native crash causes unavailable; Windows forced kills often expose `signal:null`/exit 1; do not treat classification as cause; native wrapper does not attach reporter by default. |
| `tests/browser-test-environment.test.ts`, `scripts/browser-tests.ts` measurement change (concurrent V03 owner) | New `tests/browser-test-environment.test.ts` and script edit change source inputs and add a bounded Windows PowerShell version probe during environment capture; current V02 serial baseline is no longer same-input. This is not an isolation defect by itself, but V03 runs must record new inputs and must not reuse V02 baseline for formal comparison. |

## 8. Confirmed vs unverified

- Confirmed static (current code): registry/sweep ownership rules, process-exit and bounded cleanup behavior, temp-root path validation, serial group semantics, direct-listener/freePort usage, clipboard usage, shared-profile/server-login cleanup wiring, H4 reporter/runner fields, source-input coverage.
- Observed evidence: V01 X1/X2 failures and bounded reruns; V01 support setup-leak reproduction; V02 final serial pass and cleanup/rerun results; historical c4 residue.
- Unverified / unresolved: cause and reproducibility of X1 `3221226505`; cause of X2 c4 file abort; machine-wide exclusivity of ports/clipboard in practice; actual Playwright/Chrome/profile residue after abrupt file-child death under current code; whether Windows WER/diagnostic reports capture `0xC0000409` in this environment; current full two-shard stability (not run by this audit; formal parallel equivalence remains unqualified).

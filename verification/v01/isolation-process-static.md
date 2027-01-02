# V01 Isolation and Process-State Static Audit

Measured/reviewed: 2026-12-31 (UTC+08:00), Windows 11 host `PC001`, revision `442d5d1eb0eb2baf50cce9ff8e724bf1bad78845`.

This phase is **static analysis only**. No tests, builds, services, browsers, or process kill/cleanup operations were executed. All conclusions below come from source inspection and from re-reading already-captured V01/T01 artifacts. Runtime causes are explicitly classified as hypotheses unless a static code fact is cited.

Inputs read:

- [verification-efficiency.md](../../docs/system-optimization/verification-efficiency.md) sections "V01 — Establish independence and cost" and "Isolation audit".
- [regression-baseline.md](regression-baseline.md), [regression-baseline.json](regression-baseline.json), [raw/run-c4.log](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/run-c4.log), [raw/run-c4.events.jsonl](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/run-c4.events.jsonl), [raw/run-c4.summary.json](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/run-c4.summary.json).
- [browser-baseline.md](browser-baseline.md), [raw/browser-serial/summary.json](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/browser-serial/summary.json), [raw/browser-serial/run/reports/shard-0.jsonl](raw/browser-serial/run/reports/shard-0.jsonl).
- [formal-acceptance.md](../t01/formal-acceptance.md), [results.md](../t01/results.md), [review.md](../t01/review.md).
- `tests/support.ts`, `tests/browser/*.spec.ts`, `tests/browser/*.test.ts`, fixtures under `tests/fixtures/`, `scripts/browser-tests*.ts`, `scripts/browser-test-reporter.ts`, `scripts/browser-test-verify.ts`, and server browser-login/profile/process code.

No file other than this report was written. The other V01 worker's files under `verification/v01/raw/isolation-ui/` were not touched.

## Summary and priority

Confirmed static defects are code facts that do not depend on reproducing the failures:

| Priority | Finding | Confirmed static facts | Main owner candidate |
| --- | --- | --- | --- |
| P0 | Cleanup is JS-lifecycle-only and skipped on abrupt file/process exit | `harness()` creates `front day test-*` with no process exit handler ([tests/support.ts:14-30](../../tests/support.ts#L14-L30)); browser tests register cleanup only in `t.after`; `web-login-browser.test.ts` left one such directory after the c4 file-level abort ([regression-baseline.md:102](regression-baseline.md#L102)) | Test infrastructure (`tests/support.ts`) and browser test owner |
| P0 | Cleanup chain is not failure-isolated | In `browserHarness`, a rejected/throwing `browser.close()` skips `app.stop()`, `h.cleanup()`, and `options.cleanup()` ([tests/support.ts:144-153](../../tests/support.ts#L144-L153)); if `serve()` throws, `h` is never cleaned because `serve` is called before the try/catch ([tests/support.ts:126-143](../../tests/support.ts#L126-L143)) | Test infrastructure |
| P0 | Browser-login owned profiles have no active process-exit cleanup hook | `cleanupOwnedProfilesSync()` is defined but never called anywhere in the repository ([server/resources/browser-profile.ts:129-135](../../server/resources/browser-profile.ts#L129-L135)); server `shutdown()` only calls `closeAllBrowserLogins()` without awaiting login `finally` blocks ([server/index.ts:381-402](../../server/index.ts#L381-L402), [server/resources/browser-login.ts:873-877](../../server/resources/browser-login.ts#L873-L877)); Windows test `child.kill()` does not guarantee the JS `SIGTERM` handler runs | Web-login/resources module |
| P0 | File-process failures lack diagnostic evidence | Node reports a died file child as generic `test failed` with no `exitCode`/`signal` in the captured event ([raw/run-c4.events.jsonl:1179](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/run-c4.events.jsonl#L1179)); the browser runner reporter supports `test:stderr`/`test:stdout` but the captured serial shard report contains **0** `log` records, and the c4 raw events contain **0** `test:stderr`/`test:stdout` events; shard stdout/stderr are separate files with no per-file attribution | Verification tooling (runner/reporter) |
| P0 | Serial groups do not provide machine-wide exclusivity | Groups only keep members in one shard and are enforced only in `--mode shard` with in-shard concurrency 1 ([scripts/browser-tests-core.ts:647-720](../../scripts/browser-tests-core.ts#L647-L720), [scripts/browser-tests.ts:156-158](../../scripts/browser-tests.ts#L156-L158)); `--mode concurrency --diagnostic` bypasses groups; collaboration port TOCTOU and OS clipboard are global to the host | Verification tooling + collaboration/pipeline test owners |
| P1 | Test setup writes to/reads shared OS state outside the per-case temp directory | Real `HOME`/`USERPROFILE`/`TEMP` are inherited by default ([tests/support.ts:54-60](../../tests/support.ts#L54-L60)); `web-login-browser.test.ts` creates an `octoday-web-login-stale-*` fixture in shared `tmpdir()` ([tests/web-login-browser.test.ts:279-292](../../tests/web-login-browser.test.ts#L279-L292)); browser profiles and temp dirs are in shared OS temp; pipeline creates `node_modules/.handoff-downloads-*` | Test infrastructure + individual test owners |
| P1 | `web-login-browser.test.ts` cleanup has ordering and hang risks | `startSite()` runs before `t.after` is registered ([tests/web-login-browser.test.ts:249-257](../../tests/web-login-browser.test.ts#L249-L257)); `site.stop()` only calls `server.close()` without `closeAllConnections()` ([tests/web-login-browser.test.ts:190-192](../../tests/web-login-browser.test.ts#L190-L192)); `closeSession()` can await a second `context.close()` without a timeout after the first 8 s race ([server/resources/browser-login.ts:373-384](../../server/resources/browser-login.ts#L373-L384)) | Web-login test + resources module |
| P1 | `serve()` startup/pairing cleanup is incomplete | Startup timeout kills only the direct child and does not await it ([tests/support.ts:71-75](../../tests/support.ts#L71-L75)); a rejected pairing `fetch` or missing cookie does not reliably reap the child ([tests/support.ts:84-88](../../tests/support.ts#L84-L88)); `stop()` waits for `exit` without a timeout ([tests/support.ts:103](../../tests/support.ts#L103)) | Test infrastructure |

Hypotheses that remain unconfirmed at the end of this phase:

- **H1 (3221226505 = resource/fatal process abort):** the two T01 failures happened under two-shard concurrency, while all serial baselines passed. Both suspect files launch several fresh Chrome + Node server pairs per run. This is compatible with a native Node/V8 abort or OOM/fail-fast under memory/CPU/startup pressure, but not proven.
- **H2 (3221226505 = browser/child lifecycle leak):** cleanup is fragile under error/timeout and `cursor-mcp-overview.spec.ts` has unresolved Playwright route promises. This can leave browsers/children alive, but no captured evidence connects it to the file-child exit code.
- **H3 (c4 `web-login-browser.test.ts` abort):** the file child died or was terminated at about 2.06 s before emitting any case event. Ordinary assertion failures and ordinary thrown errors would produce a case/stack, so a process-level abort/kill or external/resource event is more plausible than a normal test failure; this is not confirmed.
- **H4 (same exit code does not mean same cause):** 3221226505 (`0xC0000409`, `STATUS_STACK_BUFFER_OVERRUN`) is a Windows fail-fast code also associated with CRT/V8 fatal aborts and resource failures. The c4 failure did not expose an exit code at all, so it must not be merged with the T01 failures without new evidence.

## 1. Suspect browser files: `execution-observation.spec.ts` and `cursor-mcp-overview.spec.ts`

### 1.1 What each file starts

`tests/browser/execution-observation.spec.ts`:

- Registers **3 runtime cases**: one explicit test plus a loop over `cursor` and `codex` ([lines 8 and 75-76](../../tests/browser/execution-observation.spec.ts#L8)).
- Every case calls `browserHarness(t)`. A harness per case creates:
  - a fresh `front day test-*` temp directory, `test project` subdirectory, and one `.cmd` wrapper per provider ([tests/support.ts:14-30](../../tests/support.ts#L14-L30));
  - a server child `node --import <preload> server/index.ts` with temp `FRONT_DAY_DATA_DIR`, temp preferences file, `FRONT_DAY_PORT=0`, silent notifications, and temp `PATH` prefix ([tests/support.ts:32-67](../../tests/support.ts#L32-L67));
  - a Playwright `chromium.launch({ executablePath: browserPath(), headless: true })` browser owned by the test-file process ([tests/support.ts:106-117](../../tests/support.ts#L106-L117), [tests/support.ts:130](../../tests/support.ts#L130));
  - a server `AutomaticWorkspaceMcp` local manifest in the temp preferences directory and normal server timers/intervals ([server/index.ts:64](../../server/index.ts#L64), [server/index.ts:350-356](../../server/index.ts#L350-L356)).
- All three cases pass `preload: tests/fixtures/execution-efficiency/observation-clock.ts` ([lines 9-11 and 77-80](../../tests/browser/execution-observation.spec.ts#L9-L11)). In the **server child only**, the preload calls `mock.timers.enable({ apis: ['Date'] })` and wraps `Store.prototype.append` to advance the mocked clock by 330 s on matching tool calls ([tests/fixtures/execution-efficiency/observation-clock.ts:1-14](../../tests/fixtures/execution-efficiency/observation-clock.ts#L1-L14)). It does not mutate the test-file process.
- Each run starts the cursor/codex fixture through the server's `CommandProcess` worker: `fork(server/process-worker.ts)` spawns the `.cmd` wrapper, which spawns `node tests/fixtures/agent.ts <provider> ...` ([server/processes.ts:21-25](../../server/processes.ts#L21-L25), [server/process-worker.ts:51-57](../../server/process-worker.ts#L51-L57), [tests/support.ts:20-26](../../tests/support.ts#L20-L26)).
- Case 2 (`codex`) passes `CODEX_HOME: dir` into the temp harness directory; cursor also receives that env override in the loop ([lines 79-80](../../tests/browser/execution-observation.spec.ts#L79-L80)).
- Case 1 waits for `FIXTURE_OBSERVE_READS` tool events, manipulates the observation UI, and stops the run; it does not stop the server/browser itself before the after hook ([lines 8-73](../../tests/browser/execution-observation.spec.ts#L8-L73)).
- Fixture children can leave long-lived timers/intervals active unless stopped: permission-check interval (`tests/fixtures/agent.ts:385-401`), hold-resource interval (`tests/fixtures/agent.ts:450-465`), approval/plan delays, and codex/ACP stdin listeners ([tests/fixtures/agent.ts:165](../../tests/fixtures/agent.ts#L165)). Normal teardown relies on the server/worker disconnect path.

`tests/browser/cursor-mcp-overview.spec.ts`:

- Registers **2 runtime cases** ([lines 9 and 142](../../tests/browser/cursor-mcp-overview.spec.ts#L9)).
- Every case calls `browserHarness(t)` with no preload/env override. Each case creates its own temp harness, server child, and Chrome browser.
- Both cases configure a cursor engine backed by the temp wrapper, create project directories under the harness temp, and exercise `cursor mcp list`/`cursor mcp login` through the server's command/engine MCP path ([lines 11-23 and 144-156](../../tests/browser/cursor-mcp-overview.spec.ts#L11-L23)).
- Case 1 opens two pages (`browser.newPage` twice: Chinese desktop and English mobile) and installs `page.route` handlers with promise gates ([lines 106-123](../../tests/browser/cursor-mcp-overview.spec.ts#L106-L123)).
- Case 2 creates a Windows directory junction (`symlink(..., 'junction')`), installs a `page.route` handler whose first GET waits on `getGate.promise` ([lines 147-176](../../tests/browser/cursor-mcp-overview.spec.ts#L147-L176)) and resolves the gate only after the dialog has reached the loading state.
- Fixture MCP login starts a timed child process that writes `mcp-authorized.flag` after 450 ms (or 5 s when `mcp-slow.flag` exists), and a slow login keeps stdin open ([tests/fixtures/agent.ts:25-41](../../tests/fixtures/agent.ts#L25-L41)).

### 1.2 Where exit propagation and cleanup can fail (confirmed static paths)

1. **Test-file child process death skips all `t.after` cleanup.**
   The browser runner spawns one `node --test` shard process; Node's default test isolation runs each spec file in its own child process ([scripts/browser-tests-core.ts:739-754](../../scripts/browser-tests-core.ts#L739-L754)). If the file child dies or is killed, JS `t.after` hooks do not run. Each harness's temp directory, its server child, its Chrome browser/driver, and any fixture wrappers are not reaped by the test file. The test file process's Chrome is a child of the file process; the server is another child; the server owns command workers and wrappers.
2. **A rejected `browser.close()` skips the rest of `browserHarness` cleanup.**
   `t.after` is a single `finally` chain: `browser.close()` → `app.stop()` → `h.cleanup()` → `options.cleanup()` ([tests/support.ts:144-153](../../tests/support.ts#L144-L153)). Any rejection in `browser.close()` prevents server termination and temp removal; a rejection in `app.stop()` prevents temp removal. There is no per-step error aggregation and no retry/fallback.
3. **`serve()` failure leaks the harness temp directory.**
   `browserHarness` creates `h` and then calls `serve(h.dir, ...)` outside its `try` block ([tests/support.ts:126-138](../../tests/support.ts#L126-L143)). A startup timeout, early server exit, or pairing failure throws before `t.after` registration and before the catch's `h.cleanup()`, leaving `front day test-*` behind. `serve()` itself also leaves its child running if `fetch(baseUrl + '/api/session')` rejects or returns no cookie without killing; its startup timeout kill is not awaited.
4. **`serve.stop()` only kills the direct server child and waits without timeout.**
   `stop()` awaits the child's `exit` event after `child.kill()` ([tests/support.ts:103](../../tests/support.ts#L103)). It does not wait for the server's forked `process-worker` children or Chrome processes. Worker cleanup on Windows is best-effort and asynchronous: disconnect triggers `taskkill /PID <worker-child> /T /F` with a 2.5 s fallback ([server/process-worker.ts:21-38](../../server/process-worker.ts#L21-L38)). `h.cleanup()` can therefore race with wrappers still writing flag files in the project directory; `rm(..., maxRetries: 5)` may fail if files are still held (`tests/support.ts:29`).
5. **Pending browser route promises can delay or block Playwright close.**
   In `cursor-mcp-overview.spec.ts` case 1 the gate is resolved in a `finally`, but failures before the `try` block or inside the first route handler setup can leave an active route handler pending; case 2 resolves `getGate` only at line 188 and has no `finally`. On timeout/failure, `browser.close()` in the after hook can wait on an active route/context close; the second `closeSession()` path in browser-login also has an untimed second close ([server/resources/browser-login.ts:373-384](../../server/resources/browser-login.ts#L373-L384)). This is a lifecycle risk, not proof of the observed exit code.
6. **Server/process death is not propagated to the runner as structured child evidence.**
   The test-file failure produces only generic file-level `test failed` ([raw/run-c4.events.jsonl:1179](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/run-c4.events.jsonl#L1179)). The browser reporter serializes error fields it receives and extracts `exitCode`/`signal` only from the top-level serialized error ([scripts/browser-test-reporter.ts:350-397](../../scripts/browser-test-reporter.ts#L350-L397)); it does not persist a per-file process-exit event, child stderr capture on crash, or process-tree timeline. `runShard` records only the shard exit code/signal ([scripts/browser-tests.ts:886-963](../../scripts/browser-tests.ts#L886-L963)), and the shard logs are aggregate stdout/stderr files, not per-file crash logs.

### 1.3 Missing evidence for the two 3221226505 events

T01 recorded the exit code and missing `file_summary`, but the report did not retain:

- which of the 3 or 2 cases was active at death, and whether the failure occurred during `harness()`, `serve()` startup, Chrome launch, a `page.route` wait, or the after hook;
- the raw child stderr/stdout and structured `exitCode`/`signal` for the file child (the runner's structured report contained no log records in the fresh serial baseline; grep count 0 in `shard-0.jsonl` and 0 `test:stderr`/`test:stdout` events in `run-c4.events.jsonl`);
- the process tree at the time of death (which Chrome/driver, server, worker, wrapper, or `taskkill` process existed), per-process memory/CPU, and system free memory;
- whether a Windows Error Reporting/Application Error event was written and which module faulted;
- whether the two shard files started Chrome or servers at the same moment (start timestamps are absent from the structured report; only durations exist);
- post-failure residual processes and temp directories before the runner's snapshot, and the contents of any leftover harness directories.

### 1.4 Static state ownership in the suspect files

- Neither suspect test file mutates `process.env`, `process.cwd()`, global functions, or timers in the test-file process. Env options are passed into the spawned server only ([tests/support.ts:127](../../tests/support.ts#L127)); `observation-clock.ts` runs only in the server child via `--import`.
- Each case creates a fresh harness, server, and browser; there is **no ordering dependency** between cases in either file. Case workflows themselves are multi-step (allowed by the plan).
- Writable state owned per case: harness temp dir and project dir, wrappers, server data/SQLite/preferences, Playwright anonymous profile, browser download/temp dirs, and server worker/wrapper children. On error, restoration depends on Node running `t.after` and on the chain in 1.2; abrupt file exit leaks all of it.
- `execution-observation` additionally advances `Date` by 330 s per matching tool call in the server child. That is isolated to that server child, but it can expire server deadlines or interact with background timers; it is a per-case test design factor, not cross-file state.

## 2. `tests/web-login-browser.test.ts` file-level failure under `--test-concurrency=4`

### 2.1 Harness and child processes

- At module load, `browserAvailable` calls `discoverBrowsers()` synchronously ([tests/web-login-browser.test.ts:23](../../tests/web-login-browser.test.ts#L23)). This only checks candidate paths; no process starts.
- Case 1 ("Default instances...") creates `harness()` and `serve()` directly, with `t.after` registered after `harness()` and before `serve()` ([lines 226-231](../../tests/web-login-browser.test.ts#L226-L231)). It makes a few API requests and does not launch Chrome.
- Case 2 ("Browser login v1...") has a 180 s timeout ([line 249](../../tests/web-login-browser.test.ts#L249)):
  - `harness()` creates `front day test-*`;
  - `startSite()` creates a local CA/key pair with `generateKeyPairSync('rsa', 2048)` and a TLS HTTP server on `127.0.0.1:0` ([lines 48-50, 66, 190-192](../../tests/web-login-browser.test.ts#L48-L50));
  - `t.after` is registered only after `startSite()` succeeds ([lines 253-257](../../tests/web-login-browser.test.ts#L253-L257));
  - `serve()` spawns a server child with `OCTODAY_BROWSER_LOGIN=synthetic`, `OCTODAY_WEB_LOGIN_VERIFY_TIMEOUT_MS=1200`, and the `tests/fixtures/web-login-browser.ts` preload ([lines 258-259](../../tests/web-login-browser.test.ts#L258-L259));
  - the preload configures a synthetic browser-login launch policy using Chrome/Edge (`ignoreHTTPSErrors`, `--no-proxy-server`, `--host-resolver-rules=MAP login.example.test 127.0.0.1`) and a manual-verification hook ([tests/fixtures/web-login-browser.ts:7-33](../../tests/fixtures/web-login-browser.ts#L7-L33));
  - server-side login launches Chrome persistent contexts from the server child with `launchPersistentContext(profile.path, ...)`, where `profile.path` is `octoday-web-login-*` in OS temp with a sidecar owner JSON whose `pid` is the **server child pid** ([server/resources/browser-login.ts:548-570](../../server/resources/browser-login.ts#L548-L570), [server/resources/browser-profile.ts:65-83](../../server/resources/browser-profile.ts#L65-L83)). The test performs many sequential login attempts (including full Chrome launches) in one case.
- The test creates a stale profile fixture `octoday-web-login-stale-w02-<suffix>` plus sidecar in shared `tmpdir()` with a dead pid (`9_999_999`) and expects server start/login sweep to remove it ([lines 285-296](../../tests/web-login-browser.test.ts#L285-L296)). It scans all owned profiles in shared `tmpdir()` filtered by `app.pid` ([lines 195-203](../../tests/web-login-browser.test.ts#L195-L203)).
- `t.after` runs `app.stop()`, `site.stop()`, `h.cleanup()` ([lines 253-257](../../tests/web-login-browser.test.ts#L253-L257)). `site.stop()` is `server.close(cb)` with no `closeAllConnections()` ([line 192](../../tests/web-login-browser.test.ts#L192)).

### 2.2 Confirmed static cleanup weaknesses

1. **File-level abort skips all `t.after` callbacks.** The c4 run left `front day test-DkklYu` created 16:42:22–16:42:24 and not removed ([regression-baseline.md:100-103](regression-baseline.md#L100-L103)). `tests/support.ts` has no process-level cleanup registry; `harness()` only returns a cleanup closure. Any abrupt test-file child death (crash, kill, runner termination) leaves the directory; this is confirmed by the observed residue.
2. **Setup ordering can leak before `t.after` exists.** In case 2, `startSite()` runs before cleanup registration; if `startSite()` throws after the server is created or after `harness()`, the harness directory and site server can leak. `harness()` itself creates `mkdtemp` before writing wrappers; a wrapper write failure also leaks partial state.
3. **Server-side browser cleanup is not guaranteed on abrupt server termination.** Login cleanup is in `runBrowserLogin`'s `finally`/`closeSession` ([server/resources/browser-login.ts:373-384, 873-877](../../server/resources/browser-login.ts#L873-L877)). During normal test cleanup, `app.stop()` kills the server child; on Windows `child.kill()` terminates it and the JS `shutdown()` handler may not run, so `closeAllBrowserLogins()` and awaited login cleanup are not guaranteed. The only cross-process safety net is `prepareBrowserLogin()`/`sweepStaleProfiles()` on the next server start ([server/index.ts:350](../../server/index.ts#L350), [server/resources/browser-login.ts:86-89](../../server/resources/browser-login.ts#L86-L89)). `cleanupOwnedProfilesSync()` is currently dead code. If a Chrome process still holds a profile directory after the server dies, removal may fail on Windows file locks; `sweepStaleProfiles` only removes when the owner pid is dead and retries directory removal.
4. **`site.stop()` can wait indefinitely on active keep-alive connections.** No `closeAllConnections()` is called. If a browser/login process survives an error long enough to hold an HTTP keep-alive connection, `after` cleanup can hang. Case 2 relies on Chrome being closed before `site.stop()`.
5. **`closeSession()` can await a second close without a timeout.** The first `context.close()` is raced against 8 s; if it has not finished, the code awaits `context?.close()` again with only `.catch(() => {})`, then `profile.release()` ([server/resources/browser-login.ts:373-384](../../server/resources/browser-login.ts#L373-L384)). A stuck close blocks profile release and login promise settlement.
6. **Shared-temp sweep interaction.** Every login calls `sweepStaleProfiles()` over the shared OS `tmpdir()` and can remove any profile whose marker pid is dead, including other tests' stale fixture directories. Active profiles are protected only by `pidAlive(marker.pid)`; pid reuse could keep a stale profile or a concurrent sweep could delete a fixture earlier than its creator expects. `web-login-browser.test.ts` only asserts the stale fixture is absent later, so an earlier external sweep would still satisfy its assertion; this is a shared-state observation, not a proven failure.

### 2.3 Plausible c4 failure mechanisms (hypotheses, not confirmed)

Observed facts from the preserved run:

- File child failed at 2060.8 ms with `ERR_TEST_FAILURE`/`testCodeFailure`, message `test failed`, no case-level events, and one leftover harness directory created/modified 16:42:22–16:42:24 ([raw/run-c4.events.jsonl:1179](https://github.com/ayou33/octoday/blob/d9080b0482c6ed5dc5672bb0aba5cd412e6a1319/verification/v01/raw/run-c4.events.jsonl#L1179), [regression-baseline.md:94-103](regression-baseline.md#L94-L103)).
- The same file passed in default (65.0 s), `--test-concurrency=1` (33.6 s), and `--test-concurrency=2` (35.7 s) in the same measurement series; c4 ran 121 files four at a time on an 8-logical-processor / ~32 GiB host with ~7 GiB free reported at regression start.
- No c4 exit code or child stderr was preserved.
- Case 1 creates only harness + server child and API calls; case 2 creates the HTTPS site and many Chrome persistent contexts.

Most consistent hypotheses:

1. **Abrupt test-file child termination before the first case reported.** The generic file-level `test failed` without a case stack is what Node emits when the file child exits non-zero/crashes without completing its test stream. This could be a native/V8 fatal abort or an external kill. A normal assertion or thrown JS error in the test would normally produce an error stack/case event; hence a normal test failure is less likely. It is not confirmed whether the child exited from a crash or was killed.
2. **Resource/startup pressure during 4-way file concurrency.** c4 ran four service-heavy files; web-login-browser case 2 is Chrome-heavy, and all cases spawn a server child. At ~2 s the file may still have been in case 1 while other heavy files were starting. Memory/CPU pressure could induce a fatal allocation/abort or make a child exit; but no per-process memory or event-log evidence was captured, and the failure at 2 s is earlier than a typical browser launch in this file. This remains unproven.
3. **Environment/OS interference.** Antivirus/EDR, background developer tooling, Windows job/process limits, or a transient OS failure could terminate the child. This cannot be inferred from source alone; it should be checked via Windows Application Error/WER logs during reproduction.
4. **A native library crash in the test child (e.g., crypto/RSA key generation or Node runtime) or a runner/V8 bug.** Case 2 uses `generateKeyPairSync('rsa', 2048)`; case 1 does not. Running case 1 and case 2 separately by name pattern distinguishes this.
5. **Not supported as an explanation by current evidence:** a deterministic test assertion in the two cases (they pass in all other modes), and a shared SQLite/preferences conflict (the file uses its own temp `FRONT_DAY_DATA_DIR`/preferences per harness). Both would normally produce a stack or case failure.
6. **Parent process cleanup assumption:** the absence of residual Node processes in the baseline post-run snapshot does not prove cleanup ran; it is only a snapshot after the file process and its children disappeared. The leftover temp directory proves at least `h.cleanup()` did not run.

Missing evidence to collect next phase: file-child exit code/signal, child stderr/stdout, phase/case identity at death, process tree and memory samples at 1 s granularity, Windows Application Error/WER record (faulting module/exception), contents of the leftover `front day test-*` directory, and temp/profile inventory immediately after the run (before deleting anything).

## 3. Existing serial groups and machine-wide state

`scripts/browser-tests-serial-groups.json` currently contains:

- `collaboration.spec.ts` + `collaboration-knowledge.spec.ts`
- `pipeline.spec.ts` + `run-exec-meta.spec.ts`

What the mechanism actually guarantees:

- In `--mode shard`, a group is treated as one scheduling unit assigned to one shard ([scripts/browser-tests-core.ts:647-720](../../scripts/browser-tests-core.ts#L647-L720)); with the default in-shard concurrency 1, group files run sequentially inside that shard. `--concurrency-in-shard > 1` with non-empty groups is explicitly rejected ([scripts/browser-tests.ts:371-377](../../scripts/browser-tests.ts#L371-L377)).
- In `--mode serial` the entire list is serial, so groups are irrelevant.
- In `--mode concurrency --diagnostic` groups are not enforced (the mode is diagnostic-only and cannot be formal; `--serial-groups` is rejected for concurrency) ([scripts/browser-tests-core.ts:156-158](../../scripts/browser-tests-core.ts#L156-L158), [scripts/browser-tests.ts:471-474](../../scripts/browser-tests.ts#L471-L474)).
- The constraint is only "same shard, sequential within that shard". It is **not** a machine-wide mutex: another shard, a second runner invocation, or an unrelated desktop process can concurrently use the same OS resource.

### 3.1 Collaboration port TOCTOU group

- Both files pick a port by `createServer().listen(0, '127.0.0.1')`, read it, then `close()`, and later ask the server child to bind that exact port: e.g. [collaboration.spec.ts:12-18](../../tests/browser/collaboration.spec.ts#L12-L18), [collaboration.spec.ts:423-432](../../tests/browser/collaboration.spec.ts#L423-L432), [collaboration.spec.ts:472-477](../../tests/browser/collaboration.spec.ts#L472-L477), [collaboration.spec.ts:582-588](../../tests/browser/collaboration.spec.ts#L582-L588), [collaboration-knowledge.spec.ts:19-26](../../tests/browser/collaboration-knowledge.spec.ts#L19-L26), [collaboration-knowledge.spec.ts:111-118](../../tests/browser/collaboration-knowledge.spec.ts#L111-L118).
- The group stops the two collaboration files from racing each other **inside one shard**, but:
  - other files in the same suite also bind ephemeral ports (`task-context.spec.ts`, `task-creation-ux.spec.ts`, `pipeline.spec.ts`, `web-login-browser.test.ts`, etc.);
  - the other shard runs concurrently in shard mode;
  - other host processes can bind the freed port between close and server bind;
  - the group config is a static list and is not validated when new tests add listeners.
- Therefore this group is a co-location mitigation, not exclusivity. Any test-visible collision is a false startup failure (`collaboration_port`/bind error), not a silent pass, but it still destabilizes concurrent runs.

### 3.2 Pipeline/run-exec-meta clipboard group

- `pipeline.spec.ts` calls `grantPermissions(['clipboard-read','clipboard-write'])`, clicks copy, and reads `navigator.clipboard.readText()` ([pipeline.spec.ts:677-685](../../tests/browser/pipeline.spec.ts#L677-L685)).
- `run-exec-meta.spec.ts` does the same in two cases ([run-exec-meta.spec.ts:233-252](../../tests/browser/run-exec-meta.spec.ts#L233-L252), [run-exec-meta.spec.ts:310-323](../../tests/browser/run-exec-meta.spec.ts#L310-L323)).
- `progress.spec.ts:168` mocks `navigator.clipboard` in-page, so it does not use the OS clipboard; `continuation-handoff.spec.ts`, `instruction-input.spec.ts`, `tasks.spec.ts` dispatch synthetic `DataTransfer`/`ClipboardEvent` and do not touch OS clipboard.
- The OS clipboard is machine/desktop global, not per-browser-process. The group prevents the two files from running at the same time in one shard, but any other shard file, a second test runner, or a user/desktop application can overwrite it. `grantPermissions` only grants browser API permission; it does not isolate the clipboard. The group's comment/reason was listed in T01 ([results.md:21](../t01/results.md#L21), [review.md:118,132](../t01/review.md#L118)).
- Downloads are **not** a shared conflict in current code: `pipeline.spec.ts` uses a unique `mkdtemp(join(root, 'node_modules', '.handoff-downloads-'))` and cleans it via `browserHarness` cleanup ([pipeline.spec.ts:12-17](../../tests/browser/pipeline.spec.ts#L12-L17)); other download tests use Playwright's per-context temporary download directory. The cleanup callback is still subject to the `browserHarness` chain issue above, so an abrupt/kill failure can leave `.handoff-downloads-*` under `node_modules/`.

### 3.3 Process and machine state inventory

| Resource | Ownership/isolation in code | Static assessment |
| --- | --- | --- |
| Temp harness dirs `front day test-*` | Per `harness()` via `mkdtemp` under real `tmpdir()`; removed only by returned cleanup closure ([tests/support.ts:15,29](../../tests/support.ts#L15-L29)) | Unique per case, but shared temp root and no exit-time cleanup; abrupt file death leaves residue (confirmed by c4) |
| Server SQLite/preferences | `FRONT_DAY_DATA_DIR=join(dir,'data')`, `FRONT_DAY_PREFERENCES_FILE=join(dir,'.front-day.preferences.json')`, port `0` ([tests/support.ts:57-58](../../tests/support.ts#L57-L58)) | Isolated per service; no shared database/preferences observed |
| Ports | Test services use `FRONT_DAY_PORT=0`; collaboration/web-login/task tests bind ephemeral ports directly or probe-close-rebind | Server binding is direct and safe; probe-close-rebind has machine-wide TOCTOU; Chrome host resolver (`login.example.test → 127.0.0.1`) is per browser launch and only in web-login test |
| Fake HOME/env | `serve()` merges `process.env` and only overrides `HOME`/etc. if caller passes env; `OCTODAY_SKILLS_HOME` defaults temp, `PATH` prefixed temp, notifications forced silent ([tests/support.ts:52-66](../../tests/support.ts#L52-L66)) | Child-local overrides are not global. Default tests inherit real `HOME`/`USERPROFILE`/`LOCALAPPDATA`/`TEMP`. Server MCP status reads real user config paths (`~/.cursor/mcp.json`, `~/.claude.json`, `~/.claude/settings.json` in [server/workspace/mcp-setup.ts:220-235](../../server/workspace/mcp-setup.ts#L220-L235)); writes occur only via `install=true` and the audited write tests (`projects.spec.ts`, `workspace-usage.spec.ts`) use temp HOME. Reads on real home make results machine-dependent. |
| Cwd | Test file process cwd is runner/repo root; `serve` cwd is repo root ([tests/support.ts:67](../../tests/support.ts#L67)); agent/wrapper cwd is project directory | No browser test calls `process.chdir`; fixture relative flag writes are confined to per-case project dirs. `node_modules/.handoff-downloads-*` is repo-relative and unique but outside harness cleanup chain. |
| Browser profiles | `launchBrowser` has no `userDataDir`, so Playwright creates per-launch anonymous temp profiles; browser-login uses owned `octoday-web-login-*` + sidecar in OS temp ([tests/support.ts:114-117](../../tests/support.ts#L114-L117), [server/resources/browser-profile.ts:65-83](../../server/resources/browser-profile.ts#L65-L83)) | No test targets the user's real Chrome profile. Abrupt kills can leave anonymous profiles and owned profiles; owned profiles are swept only on next server start/login, with dead-owner pid check and no exit hook. |
| Downloads | Pipeline unique temp dir; others Playwright per-context temp dirs | Unique; pipeline cleanup depends on `browserHarness` chain; no shared directory conflict between current files |
| Timers/global mocks | Node test runner isolates each file in its own process; `observation-clock.ts` mock/Store patch is in the server child via preload; browserLogin test policy is configured in server child preload; `apply`/global fetch patches are in fixtures only | No cross-file JS global leak through Node process isolation. Within one file, top-level tests share module state; audited suspects/groups create fresh harness per case. Child server timers/intervals rely on server stop/worker disconnect; abrupt kill can leave them until OS/pipe cleanup. |
| Child reaping | Server `CommandProcess` forks worker; worker kills tree on disconnect via `taskkill /T /F` with fallback; runner orphan scan is read-only and only scans for its own `OCTODAY_TEST_RUN_ID`/server or Playwright-headless processes ([server/process-worker.ts:21-40](../../server/process-worker.ts#L21-L40), [scripts/browser-tests.ts:200-273](../../scripts/browser-tests.ts#L200-L273)) | Normal stop is best-effort; `serve.stop()` does not await worker/descendant exit; runner orphan scan never kills and runs only after the shard ends, so mid-run orphans are not contained. Do not kill unknown processes. |
| Notifications | `serve()` defaults silent, deletes inherited notification vars, sets `OCTODAY_DISABLE_COLLAB_NOTICES=1` unless explicitly requested; browser runner child env forces silent ([tests/support.ts:39-66](../../tests/support.ts#L39-L66), [scripts/browser-tests-core.ts:770-786](../../scripts/browser-tests-core.ts#L770-L786)) | Isolation default is preserved; browser serial baseline had no notification log; no change proposed |
| Windows crash/OS state | No capture of WER/Application Error events; runner logs only shard stdout/stderr and process exit | Crash evidence outside repo logs is currently lost |

## 4. Case ownership and ordering

| File | Cases | Shared state between cases | Ordering dependency | Cleanup on error |
| --- | --- | --- | --- | --- |
| `execution-observation.spec.ts` | 3 runtime cases (1 + loop cursor/codex) | None beyond module-level fixture URL; each case has its own harness/server/browser | None found | `t.after` chain via `browserHarness`; skipped on file abort; chain can be skipped if `browser.close()` throws; `serve()` failure leaks harness |
| `cursor-mcp-overview.spec.ts` | 2 | None; each has own harness/server/browser and own project directories | None found; case 2 creates a junction inside its own harness | Same; unresolved route gates can delay browser close; case 2 has no finally for `getGate` |
| `web-login-browser.test.ts` | 2 | Shared `tmpdir()` for the explicit stale `octoday-web-login-*` fixture; each case has its own harness/server/site (site only case 2); module-level `browserAvailable` read at load | None; case 2 workflow is internally sequential | Manual `t.after`; skipped on file abort (confirmed c4 residue); case 2 registers after `startSite`; `site.stop` has no connection force-close; server-side Chrome cleanup not guaranteed on abrupt kill |
| `collaboration.spec.ts`, `collaboration-knowledge.spec.ts` | 3 and 2 | Shared host ephemeral port space via probe-close-rebind; shared real temp/OS home defaults, though per-case harness data/prefs | None between cases; each case fresh harness | Same `browserHarness`/`serve` lifecycle risks; probe server is closed before test body; if an assertion throws between listen and close, server handle could remain until file exit |
| `pipeline.spec.ts`, `run-exec-meta.spec.ts` | 1 and 6 | OS-global clipboard; pipeline unique repo-relative download temp; each case fresh harness | None between cases; each case fresh harness | Same lifecycle risks; downloads cleanup depends on `browserHarness` chain; clipboard is not restored/cleared after tests (last value persists on machine) |

Additional observation: test suites do not restore the OS clipboard after reading/writing it; this is harmless for correctness but another form of machine-global state. The web-login stale-profile fixture is machine-global writable temp; its random suffix prevents name collision, but concurrent server startup sweeps can remove it early (the test only expects it gone, so still passes).

## 5. Minimal experiments for the next phase

Rules for all experiments: run one factor at a time, record the actual schedule and exit codes, preserve all raw logs, use isolated output directories under `verification/v01/raw/isolation-process/<label>/`, record temp/process inventory before and after, and never modify tests/scripts/assertions/timeouts to make a failure pass. Any leftover process must be identified as experiment-owned before cleanup; never stop unknown processes. Do not use retries as evidence—repeat trials are separate observations, and every failure is kept. Run these only when the browser-test worker is not otherwise loading the host.

### E1 — Suspect browser files alone and in-process

Purpose: separate file-code/native failure from Node test-runner/concurrency failure, and identify the active case.

```bash
mkdir -p verification/v01/raw/isolation-process/e1
for f in execution-observation cursor-mcp-overview; do
  for i in 1 2 3; do
    node --test --test-concurrency=1 \
      --test-reporter=spec --test-reporter-destination=stdout \
      tests/browser/${f}.spec.ts \
      > verification/v01/raw/isolation-process/e1/${f}-alone-${i}.log 2>&1
    echo "${f}-alone-${i} exit=$?"
  done
done

# Direct execution without the Node test file-child wrapper; captures the actual
# process exit code and raw stderr for the same file code.
node tests/browser/execution-observation.spec.ts \
  > verification/v01/raw/isolation-process/e1/execution-observation-direct.log 2>&1
echo "execution-observation-direct exit=$?"
node tests/browser/cursor-mcp-overview.spec.ts \
  > verification/v01/raw/isolation-process/e1/cursor-mcp-overview-direct.log 2>&1
echo "cursor-mcp-overview-direct exit=$?"
```

Per-case identification (run only after a failure or to isolate case exposure):

```bash
node --test --test-concurrency=1 \
  --test-name-pattern="discovers repeated reads" \
  tests/browser/execution-observation.spec.ts
node --test --test-concurrency=1 \
  --test-name-pattern="proactive cross-page notice" \
  tests/browser/execution-observation.spec.ts
node --test --test-concurrency=1 \
  --test-name-pattern="Cursor MCP overview does not scan" \
  tests/browser/cursor-mcp-overview.spec.ts
node --test --test-concurrency=1 \
  --test-name-pattern="project overview authorizes linked directories" \
  tests/browser/cursor-mcp-overview.spec.ts
```

Capture: stdout/stderr, exit code, whether any `front day test-*` or Playwright profile remains, temp contents, Node process list. Interpretation: failure alone -> file-code/runtime issue; only under concurrency -> contention/startup factor; direct non-zero with code -> native crash independent of runner wrapper.

### E2 — Suspect pair with reversed order and known loads

Purpose: vary only concurrency/load and determine whether simultaneous browser starts, server-heavy load, or file ordering matter.

```bash
mkdir -p verification/v01/raw/isolation-process/e2
for i in 1 2 3; do
  node --test --test-concurrency=2 \
    tests/browser/execution-observation.spec.ts \
    tests/browser/cursor-mcp-overview.spec.ts \
    > verification/v01/raw/isolation-process/e2/pair-${i}.log 2>&1
  echo "pair-${i} exit=$?"
  node --test --test-concurrency=2 \
    tests/browser/cursor-mcp-overview.spec.ts \
    tests/browser/execution-observation.spec.ts \
    > verification/v01/raw/isolation-process/e2/pair-rev-${i}.log 2>&1
  echo "pair-rev-${i} exit=$?"
done

# One browser-heavy peer vs one server-heavy peer; vary one factor at a time.
node --test --test-concurrency=2 \
  tests/browser/execution-observation.spec.ts \
  tests/browser/task-dialog.spec.ts
node --test --test-concurrency=2 \
  tests/browser/execution-observation.spec.ts \
  tests/runs.test.ts
node --test --test-concurrency=2 \
  tests/browser/cursor-mcp-overview.spec.ts \
  tests/browser/task-dialog.spec.ts
node --test --test-concurrency=2 \
  tests/browser/cursor-mcp-overview.spec.ts \
  tests/runs.test.ts
```

Capture for each attempt: a 1 s process-tree snapshot (PID, PPID, name, command line, working set, creation time) for the launched test process tree; system free memory; count of `node`/`chrome`/`cmd`/`taskkill` processes; temp dirs before/after; whether any file-level failure loses `file_summary`/cases. Add diagnostic-report flags in a second variant:

```bash
mkdir -p verification/v01/raw/isolation-process/e2/reports
NODE_OPTIONS="--report-on-fatalerror --report-on-signal --report-directory=Z:/Workspace/git@hub/front-day/verification/v01/raw/isolation-process/e2/reports" \
  node --test --test-concurrency=2 \
  tests/browser/execution-observation.spec.ts \
  tests/browser/cursor-mcp-overview.spec.ts
```

Optionally set `DEBUG=pw:browser` for one pair run to capture Playwright launch/close lifecycle on stderr; keep that factor separate from the unset-DEBUG run. On Windows, immediately after a symptom capture Application Error/WER events:

```powershell
Get-WinEvent -FilterHashtable @{LogName='Application'; StartTime=(Get-Date).AddMinutes(-15)} |
  Where-Object { $_.ProviderName -in @('Application Error','Windows Error Reporting') } |
  Format-List TimeCreated, ProviderName, Id, Message |
  Out-File verification/v01/raw/isolation-process/e2/windows-error-events.txt
```

Escalation only if E1/E2 do not reproduce: run the actual structured runner in diagnostic mode on frozen inputs with the existing baseline `--out` path (full suite, ~12 minutes; do not treat as formal):

```bash
node scripts/browser-tests.ts --mode shard --shards 2 --strategy duration \
  --max-parallel 2 --diagnostic \
  --out verification/v01/raw/isolation-process/e3-shard-diag
```

Capture: manifest, shard stdout/stderr, events, process samples, post-run temp/profile/process inventory. If it fails, preserve the exact failure event and run E1/E2 on the affected file.

### E3 — `web-login-browser.test.ts` alone, by case, and direct

Purpose: determine which case dies and whether Node's `--test` wrapper is involved.

```bash
mkdir -p verification/v01/raw/isolation-process/e4
for i in 1 2 3; do
  node --test --test-concurrency=1 \
    tests/web-login-browser.test.ts \
    > verification/v01/raw/isolation-process/e4/alone-${i}.log 2>&1
  echo "alone-${i} exit=$?"
done

node --test --test-concurrency=1 \
  --test-name-pattern="Default instances do not expose browser login" \
  tests/web-login-browser.test.ts
node --test --test-concurrency=1 \
  --test-name-pattern="Browser login v1" \
  tests/web-login-browser.test.ts

node tests/web-login-browser.test.ts \
  > verification/v01/raw/isolation-process/e4/direct.log 2>&1
echo "direct exit=$?"
```

Capture: exit code and raw stderr for each; temp inventory before/after; whether any `front day test-*`, `octoday-web-login-*`, Playwright profile, node server, Chrome, or cmd process remains; if a leftover directory exists, list its contents before any cleanup. If direct mode dies with an exit code, that is the strongest discriminator against a Node test-runner-specific failure.

### E4 — Recreate c4 concurrency ladder for `web-login-browser`

Purpose: reproduce the file-level abort with minimal peer load, varying one factor (concurrency, peer type/order, temp root).

```bash
mkdir -p verification/v01/raw/isolation-process/e5
for i in 1 2 3; do
  node --test --test-concurrency=2 \
    tests/web-login-browser.test.ts \
    tests/web-login.test.ts \
    > verification/v01/raw/isolation-process/e5/c2-${i}.log 2>&1
  echo "c2-${i} exit=$?"
  node --test --test-concurrency=4 \
    tests/web-login-browser.test.ts \
    tests/web-login.test.ts \
    tests/runs.test.ts \
    tests/task-notifications.test.ts \
    > verification/v01/raw/isolation-process/e5/c4-${i}.log 2>&1
  echo "c4-${i} exit=$?"
  # reversed order attempts to change which file starts/occupies a slot when.
  node --test --test-concurrency=4 \
    tests/task-notifications.test.ts \
    tests/runs.test.ts \
    tests/web-login.test.ts \
    tests/web-login-browser.test.ts \
    > verification/v01/raw/isolation-process/e5/c4-rev-${i}.log 2>&1
  echo "c4-rev-${i} exit=$?"
done
```

Factor variants (one at a time):

- Browser-heavy peer instead of server-heavy peer: pair with `tests/browser/task-dialog.spec.ts` at `--test-concurrency=2`.
- Isolated temp root vs shared temp: run one c4 attempt with PowerShell `$env:TEMP` and `$env:TMP` set to a new empty directory under `verification/v01/raw/isolation-process/e5/temp-<label>`; compare whether the left directory still appears and whether the crash reproduces.
- Memory pressure observation: sample system free memory and the owned process tree every 1 s as in E2.

For every trial capture: per-file event stream via a temporary reporter outside the repo that records all Node event types including `test:stderr`, `test:stdout`, `test:complete`, `test:summary`, and raw error fields (`name`, `message`, `stack`, `code`, `failureType`, `exitCode`, `signal`, `cause`); direct stdout/stderr; Windows Application Error/WER; temp dir contents before/after; and post-run node/Chrome/cmd/taskkill process inventory. Note: Node's built-in spec reporter currently loses child stderr in this harness; the temporary reporter should live outside the repository and never replace production files.

### E5 — Serial-group exclusivity experiments

1. Verify what the runner enforces without running tests (read-only plan output):

```bash
node scripts/browser-tests.ts --mode shard --shards 2 --strategy duration --max-parallel 2 --dry-run \
  > verification/v01/raw/isolation-process/e6/plan-shard.json
node scripts/browser-tests.ts --mode concurrency --concurrency 2 --diagnostic --dry-run \
  > verification/v01/raw/isolation-process/e6/plan-concurrency.json
```

Check `serialGroups`, `shards[].files`, `serialGroupsSupported`, and confirm the concurrency diagnostic plan has no grouping enforcement. This proves the co-location scope statically/dynamically without load.

2. Collaboration pair sequential/reversed vs concurrent (outside runner groups):

```bash
mkdir -p verification/v01/raw/isolation-process/e6
for i in 1 2 3; do
  node --test --test-concurrency=1 \
    tests/browser/collaboration.spec.ts \
    tests/browser/collaboration-knowledge.spec.ts \
    > verification/v01/raw/isolation-process/e6/collab-serial-${i}.log 2>&1
  node --test --test-concurrency=1 \
    tests/browser/collaboration-knowledge.spec.ts \
    tests/browser/collaboration.spec.ts \
    > verification/v01/raw/isolation-process/e6/collab-rev-${i}.log 2>&1
  node --test --test-concurrency=2 \
    tests/browser/collaboration.spec.ts \
    tests/browser/collaboration-knowledge.spec.ts \
    > verification/v01/raw/isolation-process/e6/collab-concurrent-${i}.log 2>&1
  echo "collab trial ${i} done"
done
```

Capture: bind/start errors and server logs (`collaboration_port` etc.), stderr of child server, port numbers selected, residual listeners. Also run one concurrent variant with a known port-churn load (e.g., pair with `tests/browser/task-context.spec.ts` or a small external Node listener loop owned by the experiment) to test machine-wide interference, one factor at a time. Absence of failure in three runs does not prove exclusivity; report the observed rate and retain the static TOCTOU evidence.

3. Clipboard pair sequential vs concurrent vs external clipboard writer:

```bash
# Concurrent (ungrouped) contrast to the grouped shard behavior.
node --test --test-concurrency=2 \
  tests/browser/pipeline.spec.ts \
  tests/browser/run-exec-meta.spec.ts \
  > verification/v01/raw/isolation-process/e6/clipboard-concurrent.log 2>&1
```

Then repeat serial (`--test-concurrency=1`, both orders). To test the machine-wide boundary, start an experiment-owned PowerShell clipboard loop in another shell while running `pipeline.spec.ts` alone:

```powershell
# Experiment-owned background writer; stop it explicitly after the run.
while ($true) { Set-Clipboard -Value ("EXTERNAL-" + (Get-Random)); Start-Sleep -Milliseconds 100 }
```

Capture whether the clipboard assertion fails and what value it read. This is evidence for the machine-wide constraint, not a proposed fix; restore/clear the clipboard after the experiment only if it did not contain user data (do not overwrite unknown user clipboard content—record and avoid if uncertain).

### E6 — Cleanup-on-abort and browser-login residue observations

Purpose: confirm the static cleanup gaps without changing repo files.

- Use a temporary fixture file **outside the repository** (in the experiment temp dir) that imports `tests/support.ts` by absolute file URL and calls `browserHarness` with an environment option that makes `serve()` throw immediately (for example `{ OCTODAY_TEST_NOTIFICATIONS: 'bogus' }`, which triggers validation before spawn). Run it with `node --test --test-concurrency=1 --test-name-pattern=...` using a dedicated `TEMP`/`TMP` root. Verify whether a `front day test-*` directory is left after the failure; this tests the `serve()`-before-catch leak. Clean only the experiment's own temp root afterward.
- Run `node --test --test-concurrency=1 tests/web-login-browser.test.ts` and, after the first owned `server/index.ts`/login child appears, terminate only the **identified owned test file child** (or let an owned failure occur), then inspect: `front day test-*`, `octoday-web-login-*` profiles/markers, `playwright_chromiumdev_profile-*`, server/worker/Chrome/cmd descendants, and whether `t.after` ran. This validates the abrupt-exit reaping path and the dead-owner sweep behavior. Do not kill any process whose parentage/ownership is not from this experiment; record PIDs before acting.
- Run `web-login-browser.test.ts` with `OCTODAY_WEB_LOGIN_TEST_EXECUTABLE` pointing to an experiment-owned nonexistent path or wrapper that exits immediately to exercise the server's login failure cleanup (`closeSession`, profile release). Capture whether profile sidecar/dir and Chrome processes remain and whether the test's own `ownedProfilesForPid` assertions still run. Restore the normal environment afterward.

## 6. Owner candidates

- **Test infrastructure owner** (`tests/support.ts`, test runner lifecycle): process-level cleanup registry/reaper for harness temp dirs, failure-isolated cleanup chain in `browserHarness`, await/timeout for `serve.stop()`, explicit child-tree cleanup, per-file/per-process evidence helpers.
- **Verification tooling owner** (`scripts/browser-tests.ts`, `browser-tests-core.ts`, `browser-test-reporter.ts`, `browser-test-verify.ts`, serial-group loader): record file-child exit code/signal/stderr and crash events, preserve missing-file evidence, expose selection for suspect reruns (V02), validate/describe serial groups and their scope, and decide whether bounded startup admission/exclusive interval is needed. Serial group config itself is owned with the test owners.
- **Web-login/resources module owner** (`server/resources/browser-login.ts`, `browser-profile.ts`, `server/index.ts`): call/await active-profile cleanup hook, ensure profile/browser release on server termination, bound `closeSession` second close, and make shared-temp sweep ownership/pid handling robust.
- **Web-login test owner** (`tests/web-login-browser.test.ts`): register cleanup around setup, use `closeAllConnections()` or comparable cleanup for `site.stop`, keep the stale-profile fixture isolated, and capture failure-phase evidence.
- **Execution-efficiency test owner** (`tests/browser/execution-observation.spec.ts`, `observation-clock.ts`) and **engine-MCP test owner** (`tests/browser/cursor-mcp-overview.spec.ts`): verify fixture child/timer lifecycles, unresolved route gates, and per-case resource budget; keep assertions/behavior unchanged while adding observability.
- **Collaboration test owner** (`tests/browser/collaboration*.spec.ts`) and **pipeline/run-exec-meta test owners**: preferably remove the need for epoch-wide groups by making port allocation direct/reserved and clipboard isolation explicit; until then keep groups on one serial worker and document that this is not machine-wide exclusivity.

## 7. Unresolved questions

1. What exactly killed the c4 `web-login-browser.test.ts` file child (exit code, module, signal, WER event)? Was it the first or second registered case?
2. Were the two 3221226505 exits in `execution-observation.spec.ts` and `cursor-mcp-overview.spec.ts` the same mechanism (native Node/V8/Chrome abort, OOM, job/OS kill, or test-runner issue)? Current evidence only shares a numeric code and concurrent-shard context.
3. Why did the captured structured reports contain zero `test:stderr`/`test:stdout`/`log` records? Is Node not forwarding child stderr as reporter events, is the reporter missing a path, or did the tests simply write nothing? E2/E4's temporary outside-repo reporter must answer this before relying on event logs for crash diagnosis.
4. Does the browser runner's per-file child inherit `NODE_OPTIONS` diagnostic-report flags, and are crash reports written for `0xC0000409` (which may bypass Node's `report-on-fatalerror`)? Windows WER capture is needed in parallel.
5. Can the serial groups be removed by fixing direct resource ownership (reserved port binding without close/rebind; OS clipboard-free or isolated clipboard in tests), or must they remain an explicit exclusive interval? No fix is proposed in this static phase.
6. Are any other machine-wide resources missing from the group list as the suite evolves (ephemeral port users, future OS clipboard/focus/download tests, shared temp prefixes)? The static group list does not validate coverage.
7. Does Playwright anonymous browser-profile cleanup leave residue after the file child is killed, and does `browser.close()` ever hang in the current harness under the observed failures? Needs E6 termination/probe evidence.
8. Do default tests that inherit real `HOME`/`USERPROFILE`/`LOCALAPPDATA` depend on local user configuration while reading MCP/skills/engine discovery state, and could that make concurrent or machine-to-machine behavior differ? Writes appear limited to fake-HOME tests, but read-only leakage into test behavior was not exhaustively measured.

## Static evidence index

- Harness/server/browser lifecycle and cleanup: `tests/support.ts:14-30, 32-104, 106-155`.
- Suspect files: `tests/browser/execution-observation.spec.ts:8-141`; `tests/browser/cursor-mcp-overview.spec.ts:9-214`; `tests/fixtures/execution-efficiency/observation-clock.ts:1-14`; `tests/fixtures/agent.ts:25-41, 165, 385-401, 450-502`.
- Web-login test and browser resources: `tests/web-login-browser.test.ts:23, 48-193, 195-203, 226-494`; `tests/fixtures/web-login-browser.ts:7-33`; `server/resources/browser-login.ts:373-384, 532-598, 873-877`; `server/resources/browser-profile.ts:65-135`; `server/index.ts:350, 381-402`; `server/workspace/mcp-setup.ts:220-235`.
- Runner/reporter/serial groups: `scripts/browser-tests-core.ts:156-158, 589-720, 739-786`; `scripts/browser-tests.ts:176-273, 371-377, 471-474, 641-698, 826-963`; `scripts/browser-test-reporter.ts:131-167, 350-397, 498-583`; `scripts/browser-tests-serial-groups.json:1-4`.
- Serial-group shared resources: `tests/browser/collaboration.spec.ts:12-18, 423-432, 472-477, 582-588`; `tests/browser/collaboration-knowledge.spec.ts:19-26, 111-118`; `tests/browser/pipeline.spec.ts:12-29, 677-685`; `tests/browser/run-exec-meta.spec.ts:233-252, 310-323`; `tests/browser/progress.spec.ts:168`.
- Failure artifacts: `verification/v01/regression-baseline.md:94-103`; `verification/v01/raw/run-c4.events.jsonl:1179, 1478`; `verification/t01/formal-acceptance.md:16, 32`; `verification/v01/browser-baseline.md:126-155, 183-189`.

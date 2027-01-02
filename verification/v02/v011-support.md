# V01.1 Support Helper Isolation and Cleanup (Agent B)

Snapshot: `C:/Users/ayooo/AppData/Local/Temp/octoday-v011-v02` (only this snapshot was used; live repository `Z:/Workspace/git@hub/front-day` was not built, tested, or edited).

Scope: `tests/support.ts`, new helper tests under `tests/`, new fixtures under `tests/fixtures/v01-cleanup/`, and this report. No changes were made to `scripts/browser-tests*.ts`, `scripts/browser-test-*.ts`, `scripts/test-resource-registry.ts`, product code, `package.json`, or docs. `dist/` was not rebuilt.

## Files changed

- `tests/support.ts` (modified; existing export signatures, call-site shapes, service environment isolation, and silent-notification defaults preserved; the existing uncommitted `selectMenu` / `chooseSelectOption` / `selectedOptionValue` helpers were kept unchanged)
- `tests/support-cleanup.test.ts` (new fault-injection and lifecycle tests)
- `tests/fixtures/v01-cleanup/exit-cleanup-child.ts` (new child fixture for normal-exit and abrupt-death tests)
- `verification/v02/v011-support.md` (this report)

## Implemented mechanisms

### H1 — Early cleanup registration and setup-failure coverage

- `harness()` creates its directory with `mkdtemp` and immediately calls `initializeHarnessDirectory(dir)`.
- `initializeHarnessDirectory(dir)` calls `trackOwnedDirectory('harness', dir)` before `mkdir(project)` and wrapper writes. Any failure after registration runs the registered cleanup and throws `combineCleanupErrors(originalError, cleanupError)`, preserving the original setup error and any cleanup error.
- If registration itself fails (for example, an unwritable `OCTODAY_TEST_RESOURCE_DIR`), `harness()` removes the just-created directory and preserves the registration error (plus any removal error).
- `browserHarness()` wraps harness creation, `options.env?.(h.dir)`, `serve(...)`, browser launch, and browser augmentation in one `try`. On failure it calls `cleanupBrowserHarness({ browser, app, h, options: { cleanup } })`, which skips uninitialized resources, attempts every initialized resource, and throws an `AggregateError` with the original error first and all cleanup errors attached when cleanup also fails. It never registers `t.after` on failed setup.
- `serve()` wraps startup, pairing `fetch`, and cookie validation in one `try`/`catch`. Outer catch awaits the bounded `stop()` before rethrowing the original error (or an aggregate if stopping also fails). Startup timeout no longer kills without awaiting; it rejects and the common failure path stops the child.
- `serve()` tracks the spawned child in the owned-child handle set immediately, removes it on `exit`/`error`, and exposes an idempotent `stop()`.

### H2 — Process-exit fallback and ownership records

- `trackOwnedDirectory(kind, dir)` validates that the path is absolute, exists, is a directory (not a symlink), and its real path is strictly inside the current OS temporary directory. It refuses the temp root itself and paths outside the temp root.
- When `OCTODAY_TEST_RESOURCE_DIR` is non-empty, it writes a record through `writeResourceRecord` with:
  - `runId`: `OCTODAY_TEST_RUN_ID` when present, otherwise a per-process `local-<pid>-<random>` token;
  - `shardId`: `OCTODAY_TEST_SHARD_ID` when present, otherwise `null`;
  - `ownerPid`: current process pid; `kind`: `harness` / `profile` / caller value; `path`: resolved directory path.
- Explicit async cleanup is idempotent and concurrency-safe (single in-flight promise shared by concurrent callers; retryable after failure). On successful removal it unregisters the directory and removes the ownership record. On removal failure it keeps the record and registration for retry/sweep and rejects with the failure.
- The synchronous process-exit hook is installed lazily on first resource/child tracking and is guarded once-only:
  - it signals only children added through `serve()`'s owner handle (`SIGKILL`), never processes found by scanning;
  - it removes each owned directory synchronously (`rmSync`, with the same symlink/directory safety check and a post-removal existence check), then removes its record;
  - if synchronous cleanup fails, it writes a diagnostic line to stderr and leaves the ownership record for an outer sweep.
- `SIGINT`/`SIGTERM` handlers run the same synchronous cleanup and then re-raise the signal after removing their own listener (so normal signal termination semantics remain). `SIGKILL` and abrupt native/file-child death cannot run any JS handler.
- No global process, temp-directory, or profile scanning is performed. Unknown resources are left untouched and are only observable through the registry sweep report from the outer executor. `scripts/test-resource-registry.ts` was not modified; its `writeResourceRecord` / `removeResourceRecord` are used as provided.

Unavoidable limits:

- `SIGKILL`, Windows `TerminateProcess`, native crash/fail-fast, and any abrupt file-child death do not run the Node `exit` or signal hooks. Cleanup then depends on the outer executor: the browser runner must set `OCTODAY_TEST_RESOURCE_DIR` (and run/shard env) and sweep the recorded paths with `sweepResourceRecords` for that run/shard. Without an outer executor, local-token records and directories from abrupt death remain for manual inspection/cleanup.
- The synchronous exit hook cannot await graceful shutdown. It only has direct handles to `serve()` children; it cannot reach grandchildren such as server-forked process workers / fixture wrappers or Playwright-launched browser/driver processes (Playwright owns those processes and their profile paths are not exposed here). Those are not discovered or killed by scanning.
- On Windows, child termination releases file handles asynchronously; the synchronous directory removal can fail while handles are still releasing. That failure is reported on stderr and the record remains for the outer sweep.
- `trackOwnedDirectory` intentionally restricts tracking to the OS temporary directory because the shared registry sweep also restricts deletion to that root. A caller-owned directory outside the temp root (for example the pipeline `node_modules/.handoff-downloads-*` path) remains the caller's `options.cleanup` responsibility.
- Browser-login owned profiles and Playwright anonymous profiles are not created by `tests/support.ts`; the generic `trackOwnedDirectory('profile', ...)` API is available for profile-like directories, but the server-side browser-login profile lifecycle remains owned by its module.

### H3 — Failure-isolated, bounded, repeatable cleanup

- `runCleanupChain(steps)` awaits every step in order, catches each rejection or synchronous throw, and throws one `AggregateError` whose `.errors` preserves each original error and whose message lists `step: message`.
- `cleanupBrowserHarness` runs steps in the historical order with independent failure isolation: `beforeClose`, `browser.close`, `app.stop`, `harness.cleanup`, custom `cleanup`.
- `browser.close` is bounded (default 10 s) and `app.stop` is bounded (default 15 s) through `runBoundedStep`; a timeout is a reported cleanup error and later steps still run. Underlying promise rejections after a timeout are consumed by the race handler.
- `serve().stop()` is repeatable: dead children resolve immediately, concurrent calls share one stop attempt, a successful/failed attempt is cleared so a later call can return immediately or retry, and `terminateChildProcess` sends the signal, waits up to a bound (default 10 s), sends `SIGKILL` and waits a bounded grace period (default 1 s), then rejects with a bounded timeout error if the process still has not exited.
- `browserHarness` setup failure preserves the original error first; test `t.after` failures are surfaced as an `AggregateError` from the after hook, while Node records the original test failure separately.

New exports (existing exports unchanged): `combineCleanupErrors`, `runCleanupChain`, `cleanupBrowserHarness`, `trackOwnedDirectory`, `initializeHarnessDirectory`, `terminateChildProcess`, and their types `CleanupStep`, `BrowserHarnessCleanupResources`, `BrowserHarnessCleanupTimings`, `OwnedDirectoryHandle`, `TerminateChildOptions`.

## Tests and commands

All commands ran with cwd `C:/Users/ayooo/AppData/Local/Temp/octoday-v011-v02`.

1. Type check (no emit, no `dist` change):

```text
node node_modules/typescript/bin/tsc --noEmit
```

Result: exit 0, no output.

2. Targeted new and related pure tests:

```text
node --test tests/support-cleanup.test.ts tests/test-resource-registry.test.ts tests/process-cleanup.test.ts
```

Result: exit 0, `tests 16, pass 16, fail 0`, duration `1854.97 ms`.

`tests/support-cleanup.test.ts` (12 cases, all pass) covers:

- harness ownership record fields for run/shard env, idempotent/concurrent cleanup, `profile` kind, and record removal;
- local token fallback when run/shard env is absent;
- partial harness initialization failure (mkdir conflict) and registration failure (registry path is a file), with no leftover directory/record;
- path/record safety: outside-temp path, temp root itself, relative path, missing directory, non-directory path, and no record written;
- `browserHarness` setup failure via invalid notification env and throwing `env` callback: original error preserved, harness dir cleaned, custom cleanup called once, no `t.after` registration;
- `browserHarness` browser-launch failure with a synthetic paired service child (mocked spawn/fetch, nonexistent browser executable): owned child killed, harness dir and record removed, custom cleanup called;
- `serve` startup exit failure, pairing fetch rejection, and missing cookie: original errors preserved, owned child stopped (kill observed), no record/dir residue;
- `serve` idempotent concurrent/repeated stop (one kill), and `terminateChildProcess` force-kill/bounded timeout/repeat behavior;
- cleanup chain visiting all five steps after browser-close, app-stop, harness-cleanup, and custom-cleanup failures, preserving all five exact errors in order;
- cleanup chain after a failed directory-cleanup step, plus bounded hung `browser.close`/`app.stop` timing out and still running harness/custom cleanup;
- `combineCleanupErrors` preserving primary error first and `runCleanupChain` error aggregation;
- process exit hook fixture: normal `process.exit(0)` without explicit cleanup removes the harness directory and record; abrupt self-`SIGKILL` leaves the directory and record, then `sweepResourceRecords` for the same run/shard removes both idempotently.

`tests/test-resource-registry.test.ts` (3 cases) and `tests/process-cleanup.test.ts` (1 case) passed unchanged.

3. Real-service compatibility checks using existing tests:

```text
node --test tests/project-directory.test.ts
```

Result: exit 0, `tests 1, pass 1`, duration `1786.35 ms`.

```text
node --test tests/plans.test.ts
```

Result: exit 0, `tests 5, pass 5`, duration `15284.67 ms` (includes repeated real service restarts and `stop()` calls).

No full browser suite or full regression suite was run. No `pnpm build` / `dist` rebuild was performed. Test-spawned processes were limited to test-controlled fixture children (`exit-cleanup-child.ts`) and synthetic mocked spawns; no user services or unknown processes were stopped.

## Remaining risks

- Abrupt child death (`SIGKILL`, native crash, Windows hard terminate) cannot run JS hooks by definition; residue is cleaned only if the outer runner sets `OCTODAY_TEST_RESOURCE_DIR` and sweeps matching run/shard records. A record written with the local token when runner env is absent needs manual/outer identification.
- Only direct `serve()` children and temp-root directories are handled by this helper's exit hook. Grandchildren (server process workers, fixture wrappers, Playwright browser/driver processes) and Playwright-owned anonymous profiles are not tracked or discovered.
- `browserHarness` completion depends on Playwright's `browser.close()` and server shutdown finishing within the bounded windows (10 s close, 15 s app stop default, 10 s + 1 s stop bound). A genuinely hung underlying Playwright close continues in the background after the bounded error is reported.
- Existing direct `serve`/`harness` call sites outside `browserHarness` still use sequential `await app.stop(); await h.cleanup()` hooks; a rejected stop there can skip explicit `h.cleanup()` in that hook, although normal process exit still cleans the registered directory and abrupt death leaves the record for the outer sweep. Those call sites were intentionally not modified in this task.
- Signal hooks (`SIGINT`/`SIGTERM`) run synchronous cleanup and re-raise; they cannot run on Windows hard termination or `SIGKILL`. If another listener exists for the same signal, the process is not re-killed by this helper.
- Server-side browser-login profiles and caller-created paths outside the temp root remain outside this helper's ownership; they need their own owner hooks or caller cleanup.

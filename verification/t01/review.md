# T01-D Independent Review Report (Runner / Reporter / Validator)

> Translated from the original Chinese report. Commands, captured output, identifiers, and recorded test names are preserved verbatim.

> This document retains the verification evidence from the time it was written. For current conclusions see [Final acceptance](formal-acceptance.md) and [batch closure records](../../docs/system-optimization/README.md#dispatch); historical assignments and temporary recommendations are no longer being executed.

- Review time: 2026-12-30
- Review targets: `scripts/browser-tests.ts`, `scripts/browser-tests-core.ts`, `scripts/browser-tests-durations.ts`, `scripts/browser-test-reporter.ts`, `scripts/browser-test-verify.ts`, `scripts/browser-test-report-shared.ts`, `tests/browser-test-runner.test.ts`, `tests/browser-test-report.test.ts`
- Method: code review + read-only `verification/t01/inventory.json/md` + additional fault fixtures (system temporary directory) + live run of 2 short specs in a minimal repository copy; implementation files, business code, package.json, and docs were not modified.
- Workspace left as-is; not committed, not pushed.

## 1. Review conclusion

**Overall: runner/reporter isolation and basic correctness hold, and full performance comparison can proceed under exclusive scheduling by the main Agent; however, before the parallel plan is formally recommended or switched to as default, the following must-fix items remain. T01 full comparison itself can start, but the serial group risks below should be avoided at the same time.**

### Issues blocking full performance comparison

- None. The current implementation can execute serial / concurrency / shard modes, and `verify` exits non-zero for coverage gaps, duplicate files, case-level missing/replacement, missing shards, non-zero child processes/signals, truncated reports, stale runId, environment/file hash mismatch, and cleanup failure.

### Must fix (before T01 formally adopts parallel as default)

1. **Shared-resource serial groups not implemented (SR-01 / SR-02)**: `planShards` has no serial group constraint; `--strategy round-robin` with 2 shards separates `collaboration.spec.ts` (shard 0) from `collaboration-knowledge.spec.ts` (shard 1), and 3 shards separate `pipeline.spec.ts` (shard 1) from `run-exec-meta.spec.ts` (shard 2). With default `--max-parallel 2`, these files run concurrently, triggering “port probe then rebind TOCTOU” and “OS-global clipboard mutually reading/writing” race risks. Sharding strategy needs to support “group must be in the same shard and serial within the shard” (or the main Agent explicitly provides a fixed grouped list during comparison), documented and accepted.
2. **Three structured false-pass gaps in the validator** (details in §5):
   - Missing keys in `file_summary.counts` are skipped (`counts: {}` passes);
   - When `run_complete.files` is missing (not an array), the entire check is skipped;
   - Report `run_start.productDigest`/`root` are not cross-checked with manifest; “mixing reports from different versions” is only indirectly guaranteed by runId and manifest environment.
   - Other minor gaps: duplicate `file_start`, `fileSetSha256` not validated, `file_complete.passed=false` contradicting `outcome=pass`, `file_summary.success` not validated, etc.
3. **Insufficient baseline integrity coverage (T01-A requires “checking consistency between actual code and build artifacts”)**: `captureEnvironment`'s `productDigest` includes only Node, package.json, pnpm-lock, playwright-core version, and `dist/`; manifest file hashes cover only the 50 `tests/browser/*.spec.ts`. Temporary modifications to `server/`, `src/` (non-dist parts), `tests/support.ts`, `tests/fixtures/*`, `scripts/*` are not detected by baseline comparison (git HEAD does not change for uncommitted modifications; dirty only records count/digest). Formal full comparison must manually freeze the workspace; recommend including support/fixtures/server in the digest or explicitly validating them.
4. **Credential gaps in redaction rules**: `redactSensitiveText` works for `Bearer`/`Cookie`/`Authorization:`/`token=…`/`?code=`, but in testing the following forms were **not redacted**: JSON form `{"token":"supersecretvalue"}`, `password: "hunter2secret"`, `API key: abcd1234secret`, and the server's actual pairing log format `OctoDay pairing / 配对码 · <24-char hex>` (`server/http/access.ts:17`). Stacks themselves are not truncated (only deeply/long nested objects are truncated with depth 4 / 60 keys / 100 array entries and marked), satisfying “do not truncate stacks.”

### Suggested observations (non-blocking)

- Runner's `notifications-silent` cleanup check inspects `runDir/logs/shard-N.notifications.jsonl`, but `tests/support.ts` always deletes inherited `OCTODAY_TEST_NOTIFICATIONS_LOG` and uses a log inside each test's temporary directory, so the check never actually triggers; real N01 protection relies on `tests/support.ts` defaulting to `silent` and the preload probe for dedicated `record` (verified effective). Recommend changing it to independent evidence over test temporary directories/system notifications, or documenting that it is only a placeholder check.
- No residual service/browser/subscription verification: runner only checks its own child processes' `state.active`; it does not scan for orphan Node/Chromium processes, `front day test-*` temporary directories, or `node_modules/.handoff-downloads-*`. `tests/support.ts` does not register `t.after` when `serve()` throws, leaking temporary directories (this review's failed-start test leaked 4 `front day test-*`, cleaned up); `browserHarness`'s `finally` executes `browser.close→app.stop→h.cleanup→options.cleanup` in order, so if `browser.close()` rejects, all subsequent cleanup is skipped (existing code risk).
- Runner places run directories under the system temporary directory `octoday-browser-tests/<runId>` by default and does not delete them at the end (keeping reports/logs is reasonable design, but requires periodic cleanup; record before full comparison and clean afterwards).
- Machine cap `HARD_MAX_CONCURRENCY=4`; on this machine (8 logical processors/32GiB), `maxConcurrencyForMachine` returns 4. Default concurrency 2 and default `maxParallel=2` are reasonable; 4-way concurrency = 4 services + 4 Chromium running simultaneously, not recommended as the first-run setting before stability is verified.
- `package.json` does not yet expose `test:browser:serial/parallel/shard/report` command entries (main Agent's responsibility; not modified during review).

## 2. Run commands and results

### 2.1 Unit tests and build

| Command | Result |
| --- | --- |
| `node --test tests/browser-test-runner.test.ts tests/browser-test-report.test.ts` | **38/38 passed**, 0 failed, 0 cancelled, 0 skipped, about 8.3s |
| `npx tsc --noEmit` | Exit code 0 |
| `pnpm build` | Exit code 0 (vite 4.24s) |
| `dist/` content hash (before/after build) | Both `sha256=d166d2f91b7b5931153398042e2479fa00c5d72804628de4238dc806f48929b8`, 122 files, 7,276,046 bytes (deterministic build, build artifacts unchanged) |

### 2.2 Existing unit test coverage check

Implementer tests already cover: missed files, duplicate files, same total leaked-and-padded, duplicate cases in one file, retry markers, missing shards, missing report files, non-zero child process exit/signal, report missing run_complete/truncated/corrupted/empty, missing file_complete/file_start/file_summary, summary count errors, run_complete.success contradiction, timeout/cancel/skip/todo changes, duplicate-name/dynamic loop/nested cases, stale runId mixing in, baseline vs current environment/file hash mismatch, same runId, cleanup failure/non-blocking cleanup, non-green baseline. See `tests/browser-test-report.test.ts`, `tests/browser-test-runner.test.ts`.

### 2.3 Additional fault fixture matrix (not covered by implementer; constructed in system temporary directory, cleaned up)

Baseline (3 files, 4 cases) and current (2 shards) are both valid fixtures; `verify --run <dir> --baseline <base> --json` actual results:

| Scenario | Expected | Actual exit code | Error code | Conclusion |
| --- | --- | ---: | --- | --- |
| sanity | Pass | 0 | — | Fixture valid |
| `file_complete.exitCode=1` (file outcome still pass) | Fail | 1 | `file_nonzero_exit` | Correctly rejected |
| Report inserts unassigned file case | Fail | 1 | `report_extra_file,duplicate_case,extra_case,report_counts_mismatch` | Correctly rejected |
| Delete `file_summary` record | Fail | 1 | `file_events_missing` | Correctly rejected |
| `run_complete` missing `counts.timedOut` | Fail | 1 | `report_counts_mismatch` | Correctly rejected |
| Append `log` after `run_complete` | Fail | 1 | `report_extra_after_complete` | Correctly rejected |
| `run_complete.files=[]` | Fail | 1 | `file_events_missing` | Correctly rejected |
| **`file_summary.counts={}` (missing keys)** | Should fail | **0** | None | **False pass (defect)** |
| **Delete `run_complete.files` field** | Should fail | **0** | None | **False pass (defect)** |
| **`run_start.productDigest=other-digest`** | Should fail | **0** | None | **False pass (defect)** |
| **Duplicate `file_start`** | Should fail | **0** | None | **False pass (minor)** |
| **manifest `fileSetSha256=bogus`** | Should fail | **0** | None | **False pass (minor)** |
| **`file_complete.passed=false,outcome=pass`** | Should fail | **0** | None | **False pass (minor)** |
| **`file_summary.success=false`** | Should fail | **0** | None | **False pass (minor)** |
| `file_summary.counts={tests:2}` (partial keys) | Fail | 1 | `report_counts_mismatch` | Correctly rejected (shows missing keys are skipped) |

Note: the “false passes” above, **with full baseline comparison**, would still be caught by `missing_case/extra_case` for real coverage gaps (except productDigest cross-check); but they are clear gaps against T01-C's requirements that “report corruption/missing fields must fail” and “reports from different versions must not be mixed.”

### 2.4 Validator localization logic review (static)

- Case identity key is `[file, path, line, column, occurrence]` (`browser-test-verify.ts` `caseIdentityKey`); dynamic same-name same-location loops are distinguished by occurrence; nesting uses full path; cross-file same names distinguished by file; no vulnerability found that compares only totals or only names.
- Shard numbering: accepts 0-based or 1-based, but requires continuous with `shardCount` and no duplicates; missing/extra/duplicate numbers all report errors. Each structural report record validates `runId`, `shardId`, `shardCount` match manifest; missing field counts report errors.
- Stray records after `run_complete`, `run_summary`/unknown records, and duplicate `run_complete` are all checked.
- Cleanup: manifest top-level `cleanup` and `cleanups[]` (ignoring `blocking:false`), and shard `cleanupOk` are checked.
- Baseline-current: bidirectional file set comparison, per-file hashes, required node/platform/arch/productDigest comparison, semantic comparison of browser/browserVersion/depsHash/commit; baseline itself failing or containing failed cases is rejected as a trustworthy baseline.

### 2.5 Minimal repository copy live run (2 short specs: `todos.spec.ts`, `navigation.spec.ts`)

Copied minimal repository in system temporary directory (including `tests/support.ts`, fixtures, 2 specs, server/shared/src/dist/docs/scripts/package.json, `node_modules` directory junction), used existing runner for live run and automatic/explicit validation:

| Run | Command mode | Wall clock | Validation result |
| --- | --- | ---: | --- |
| serial | `--mode serial` | 6.9s (`[运行] passed 6.9s`, total 7.1s) | Passed; 2 files, 2 cases |
| concurrency | `--mode concurrency --concurrency 2 --baseline run-serial` | 4.8s (total 5.0s) | Passed; per-case equivalent to serial baseline |
| shard | `--mode shard --shards 2 --strategy duration --baseline run-serial` | shards 4.3s / 5.0s, total 5.1s | Passed; 0-based shards, 1 file each, 2 cases equivalent |

Live run artifact check: manifest `complete=true`, `verify.passed=true`, all cleanups ok, every report record has same `runId`/`shardId`/`shardCount`/`productDigest`; `run_complete` counts correct; dynamic report files independent; test temporary directories all cleaned after successful run (no 17:22 residue); no `*.notifications.jsonl` / `desktop-calls.jsonl` generated; no residual service/browser processes. This result only verifies the chain and equivalence check work, not a performance conclusion (copy scale and formal code root path differ).

### 2.6 `--dry-run` 50-file allocation check

- 2 shards (duration without historical durations): 50 files, 50 assigned, 50 unique, none missing; 25/25.
- 3 shards (duration without historical durations): 50/50/17+17+16, no duplicates, none missing.
- 2 shards round-robin: all 50 files covered, no duplicates.
- Risk group placement (round-robin, 2 shards): `collaboration.spec.ts`→shard 0, `collaboration-knowledge.spec.ts`→shard 1 (**separated**); `pipeline.spec.ts` and `run-exec-meta.spec.ts` both→shard 1 (safe).
- 3 shards: `collaboration.spec.ts`→0, `collaboration-knowledge.spec.ts`→2 (**separated**); `pipeline.spec.ts`→1, `run-exec-meta.spec.ts`→2 (**separated**); `task-notifications.spec.ts`→2.

## 3. Isolation and cleanup verification

| Check item | Conclusion | Evidence/notes |
| --- | --- | --- |
| Dynamic ports | Compliant | `tests/support.ts:57` `FRONT_DAY_PORT=0`; each test has an independent server process, listen address parsed from stdout; no hard-coded service ports found |
| Temporary workspace/data/preferences | Compliant (leak edge cases) | `harness()` uses `mkdtemp(realpath(tmpdir())+'/front day test-')`; `FRONT_DAY_DATA_DIR`, `FRONT_DAY_PREFERENCES_FILE`, `OCTODAY_SKILLS_HOME` all in unique directories; `t.after` recursively cleans (maxRetries 5); but `serve()` startup failure occurs before `t.after` registration and leaks directories (observed in testing, cleaned up) |
| Downloads directory | Compliant (residue needs observation) | `pipeline.spec.ts` uses unique `node_modules/.handoff-downloads-*` and deletes in cleanup; `run-exec-meta`/`progress` use default browser temporary directory; hard-killed processes may leave `.handoff-downloads-*`, runner does not scan |
| Browser context | Compliant | `launchBrowser()` starts a fresh headless Chromium per case (`headless:true`, no `userDataDir`); cookie injected into current test service via `storageState`; no reuse of user browser login state/cache |
| Browser process reuse | Not adopted | Complies with “must not adopt before isolation is proven” |
| Test service/account/task data | Compliant | Independent server + temporary DB per case; accessed only through its own pairing cookie; does not read daily user data or user services |
| N01 ordinary test silent | Compliant | `tests/support.ts:39-66`: defaults to `silent` when unspecified, deletes all inherited/caller notification keys before writing; invalid values throw before spawn; `silent` also sets `OCTODAY_DISABLE_COLLAB_NOTICES=1`; runner `buildChildEnv` also deletes `NOTIFICATION_ENV_KEYS` and forces `silent` (`OCTODAY_TEST_NOTIFICATIONS`/`LOG`/`DESKTOP_LOG`/`ENV_PROBE`/`DISABLE_COLLAB_NOTICES`) |
| N01 dedicated record does not really send | Compliant | `task-notifications.spec.ts` explicitly uses `record` + `desktop-notification-probe` preload; probe intercepts `child_process.spawn/execFile` powershell `-EncodedCommand` (including `OCTODAY_NOTICE_PAYLOAD`), notify-send, terminal-notifier, osascript, xdg-open/open and simulates with `fakeChild`/promise; related cases assert `desktop-calls.jsonl` does not exist. Server `resolveNotificationMode` fails fast on unknown values; `real` carries test marker and is only explicitly selected. |
| Clipboard and focus | Concurrency risk exists, needs serial group/observation | `pipeline.spec.ts:671-676` and `run-exec-meta.spec.ts:231/250/308/321` use OS-global clipboard and assert different text (cross-file concurrency can pollute each other causing false failures/false passes); `task-notifications` record depends on `foreground() = visibilityState==='visible' && document.hasFocus()` (`src/tasks/TaskNotifications.tsx:23`); under headless multi-browser concurrency, observe whether `active: true` is stable across concurrent rounds; other clipboard cases use in-page synthetic events or stubs |
| Fixed waits | Left unchanged (not deleted/modified) | Runner only appends reporter arguments, does not change test assertions, timeouts, waits; the 20 `waitForTimeout` and polling recorded in `inventory.md` remain; no extra global `--test-timeout` introduced by runner (does not mask resource contention) |
| Parallel resource cap | Compliant | `HARD_MAX_CONCURRENCY=4`, `maxConcurrencyForMachine` lowers to 1/2/4 based on available parallelism and total memory; `--concurrency`, `--concurrency-in-shard`, `--max-parallel` all validated against cap; shard mode runs `floor(maxParallel/concurrencyInShard)` shards simultaneously; global rate limiting relies on the main Agent ensuring multiple runners do not start simultaneously |
| Child process failure/timeout/interrupt cleanup | Basically compliant (no residue scan) | Windows `taskkill /pid /T /F`; POSIX `process.kill(-pid)` (child process detached into group); SIGINT/SIGTERM/timeout cancels unstarted shards, terminates active child processes, exits safely after 15s and writes manifest; shard reports/logs retained for tracing; however, does not clean test's own mkdtemp directories/download directories (depends on t.after, not executed if hard-killed), and no post-run orphan process scan |
| Cross-shard output/temp data isolation | Compliant | Each shard has independent `reports/shard-N.jsonl`, `.durations.jsonl`, `logs/shard-N.stdout/stderr.log`, `notifications.jsonl`; injects `OCTODAY_TEST_RUN_ID/SHARD_ID/SHARD_COUNT/MODE/ROOT/PRODUCT_DIGEST`; run directory must be empty (rejects old report mixing); no temporary data directory shared across shards |
| Cleanup failure detection | Partially effective | Validates shard report/log/durations existence and shard cleanup failure; `subprocesses` only checks runner's own child processes; `notifications-silent` checks a path support never actually writes (see suggestion) |
| Reporter redaction | Partially effective | See §1/§5: stacks not truncated, but several credential formats leak |
| No touching user environment/services | Compliant | No reading user `.octoday`, user browser profile, or stopping existing services found; run directory defaults to system temporary directory; this review called no real system notifications |

## 4. Review of high-risk file identification (suggestions only, plan unchanged)

| Risk item | Inventory identification | Review judgment | Recommendation |
| --- | --- | --- | --- |
| SR-01 collaboration pair port TOCTOU (`collaboration.spec.ts`, `collaboration-knowledge.spec.ts`) | Identified, recommend same shard/serial group | Confirmed `listen(0)→close→HTTPS bind same port` (multiple places in both files). Under concurrency the port may be taken by other tests/processes, manifesting as startup failure (false failure), not false pass, but pollutes parallel comparison stability and first-run failure count | Plan-level force both files in same shard and serial within shard (or put in serial group); full comparison statistics on these two files' failure rate |
| SR-02 OS clipboard (`pipeline.spec.ts`, `run-exec-meta.spec.ts`) | Identified, recommend serializing relative to each other | Confirmed three `grantPermissions(['clipboard-read','clipboard-write'])` + `readText()`; asserted text differs, concurrency may read content written by the other file causing false failure; theoretically if assertions are loose it could also mask wrong content (current assertions are fairly specific, mainly false failures) | Both files same shard serial (same shard + in-shard concurrency 1 is safe; 3-shard round-robin splits them); if concurrency is required, switch to in-page independent clipboard rather than OS clipboard (not recommended to change business/tests temporarily) |
| `execution-observation.spec.ts` dynamic loop case | Identified as dynamic registration, 3 runtime cases | Confirmed lines 75-76 `for (const provider of ['cursor','codex'])` generates two cases with different provider-prefixed names; reporter distinguishes by `[file,path,line,column,occurrence]`, supported by unit tests and live run; sharding is file-granular and will not split dynamic cases within a file | Maintain file-level sharding; baseline comparison must include all 3 runtime cases of that file (existing reporter unit tests cover dynamic expansion) |
| `task-notifications.spec.ts` record active assertion | Identified as needing concurrency observation | Confirmed record case lines 230-231 assert POST `active:true`, depending on `document.visibilityState==='visible' && document.hasFocus()`; usually holds under headless, but focus semantics under multi-browser concurrency need measurement | Do not force global serial; separately count assertion failures in concurrency 2/3 full rounds; if jitter appears, put its file in a serial group or add explicit foreground/focus preparation |
| Actual placement of high-risk files in shards | Inventory only suggests | round-robin 2 shards splits collaboration files; 3 shards splits both collaboration and clipboard groups. Current runner has no grouping implementation | Add grouping constraints or fixed group list in runner docs/commands; cannot rely only on round-robin/duration natural placement |

## 5. Issues found by independent review (locations, reproduction, nature)

> No implementer files were modified; the following are review evidence and recommendations.

1. **`file_summary` missing count keys do not fail** — `scripts/browser-test-verify.ts:981-1003`: `if (summary.counts[key] === undefined) continue`. Reproduce: change any `file_summary.counts` to `{}` in a valid run fixture, `verify` exits 0. Recommend: require presence of `tests/passed/failed/skipped/todo/cancelled/suites` (or at least require `tests/passed/failed/skipped/todo/cancelled`).
2. **`run_complete.files` missing skips file integrity check** — `scripts/browser-test-verify.ts:1063-1075`: only checks in the `if (Array.isArray(complete.files))` branch. Reproduce: delete `run_complete.files` field, `verify` exits 0. Recommend: missing/non-array reports `file_events_missing`/`report_invalid`.
3. **Report version identifiers not cross-checked with manifest** — `scripts/browser-test-reporter.ts:454-467` writes `run_start.productDigest`/`root`/`node`; `scripts/browser-test-verify.ts:621-630` only validates schema/duplicates, not compared with `manifest.environment.productDigest` or `manifest.root`. Reproduce: change `run_start.productDigest` in a same-runId report to `other-digest`, `verify` exits 0. Recommend: report `environment_mismatch`/`report_root_mismatch` on mismatch.
4. **Insufficient baseline integrity scope** — `scripts/browser-tests.ts:125-133` and `scripts/browser-tests-core.ts:288-297`: `productDigest` covers only node/package/lock/playwright/dist, file hashes cover only 50 specs; `tests/support.ts`, `tests/fixtures/*`, `server/`, `src/` sources are in no compared digest. If these files change during formal comparison, baseline comparison will not detect it (only `git.dirty`/`statusSha256` recorded in environment, but `compareManifests` does not compare either, and uncommitted modifications do not change HEAD). Recommend: include support/fixtures/server/key source in digest, or require workspace lock during full comparison.
5. **Redaction regex misses common credential forms** — `scripts/browser-test-report-shared.ts:64-70`. Observed leaks: `{"token":"supersecretvalue"}`, `password: "hunter2secret"`, `API key: abcd1234secret` (with spaces), bare 24-character hex pairing code `OctoDay pairing / 配对码 · <hex>` (server format at `server/http/access.ts:17`). Stacks not truncated (meets requirement). Recommend: cover JSON quoted key-values, `api[ _-]?key`, and this service's pairing code/session cookie formats.
6. **Serial groups not implemented** — `scripts/browser-tests-core.ts:522-572` (`planShards`), `scripts/browser-tests.ts:592-594` (parallel scheduling). `round-robin` 2/3 shards splits SR-01/SR-02 groups (see actual placement in §2.6). Recommend: add file dependency/serial group config, assign by group when sharding, preserve group order/serialization within shard; or enforce a fixed group list in the plan doc and validate in full comparison.
7. **Minor verifier gaps**: duplicate `file_start` does not error (`browser-test-verify.ts:688-694`); `manifest.fileSetSha256` not recomputed/validated (`loadManifest:384-410`); `file_complete.passed=false&outcome=pass` does not error (`1011-1013` only checks the reverse); `file_summary.success` not validated (`718-737`). All reproduced as exit=0 in §2.3 with corresponding test fixtures.
8. **Runner notification silent check ineffective** — `scripts/browser-tests.ts:389-399` checks `logs/shard-N.notifications.jsonl` does not exist; but `tests/support.ts:44-47` ignores the inherited path and uses `test-notifications.jsonl` in each test's temporary directory. Actual silence is still guaranteed by support.ts (tests pass); recommend adjusting check scope or documenting it.
9. **No run-level verification of temp directory/process residue** — `tests/support.ts:123-140`: `serve()` throwing before any `t.after` registration leaks the `harness()` directory (this review's failed-start test leaked 4 `front day test-*`, cleaned up); `tests/support.ts:141-150`: if `browser.close()` throws, subsequent `app.stop/h.cleanup/options.cleanup` are skipped. `browser-tests.ts:364-407` only checks runner child processes. Recommend the main Agent scan for residual processes, `front day test-*`, `node_modules/.handoff-downloads-*`, and run directories before/after full comparison.
10. **Command entries not exposed in package.json** — current `package.json` has only `test`, `test:browser`, etc., no `test:browser:serial/parallel/shard/report` (main Agent owns shared files; this is a TODO, not a defect).

## 6. Uncovered scope and items requiring main Agent formal full-comparison verification

- **Full performance and stability**: three alternating full comparison groups of 50 files × 116 runtime cases serial baseline and candidate plans (Node concurrency 2/3, two-shard, duration-balanced); wall clock, median/longest, per-shard duration and load difference, first-run failure count, skipped/cancelled/timeout, CPU/memory peaks, process count, cleanup and validation overhead. Review only performed small-sample chain verification with 2 files.
- **Full equivalence**: must run per-case baseline comparison with `--baseline <serial runDir>` for each parallel full run; standalone `verify` (no baseline) only does structural validation. Must check that all 116 cases (including 3 dynamically expanded cases in `execution-observation.spec.ts`) appear completely.
- **Serial group stability**: port/clipboard failure rates of `collaboration*.spec.ts`, `pipeline/run-exec-meta` under concurrency 2/3 over multiple rounds; concurrency stability of `task-notifications.spec.ts` record `active:true` assertion.
- **Resources and residue**: memory/CPU peaks for full concurrency 2/3/4, process tree (Node service, Chromium, fixture child process) exit, `front day test-*` and `.handoff-downloads-*` residue, run directory cleanup strategy.
- **Interrupt/timeout live runs**: this round did not live-run SIGINT/SIGTERM/`--timeout-ms` mid-run termination (only static review and unit tests covering manifest state; recommend rehearsing `killProcessTree`'s Windows taskkill and exit code paths once in an independent small sample before full comparison).
- **N01 real system notification interception**: statically confirmed probe intercepts `-EncodedCommand` and desktop commands, `silent`/`record` defaults correct; recommend recording system notification/desktop log evidence before/after formal full comparison to confirm no real notifications sent.
- **Browser version/build consistency**: formal timing should freeze `--baseline` manifest environment (Node/Chrome/playwright/dist) and retain hashes; this build's dist hash was identical before/after (`d166d2f9…`).

## 7. Self-created temporary artifacts and cleanup

- Cleaned up: minimal repository copy (including `node_modules` directory junction; confirmed repository `node_modules` intact: 30 top-level items, `.pnpm` 446 items, 238MB), `/tmp/t01d` temporary plan/log, 4 `front day test-*` leaked from this failed-start run (17:21 timestamps, all deleted); did not delete pre-existing directories/processes not created by this review.
- Did not run full `pnpm test:browser` suite, did not modify repository contents other than this file; not committed/pushed.

# T01-A Browser Test Static Inventory and Isolation/Parallelism Risk Review

> Translated from the original Chinese report. Commands, captured output, identifiers, and recorded test names are preserved verbatim.

- Generated at: 2026-12-30T09:03:25.441Z
- Scope: read-only static scan of `tests/browser/*.spec.ts`, `tests/support.ts`, `tests/fixtures/`, `package.json`, `pnpm-lock.yaml`; per task constraints, no browser tests were run, no build was performed, and no system notifications were sent.
- This inventory is a pre-implementation static snapshot, based on `1eb1d28` and the workspace at the time. See [Final acceptance](formal-acceptance.md) for actual execution results.
- Deliverables: `verification/t01/inventory.md` (this file) and `verification/t01/inventory.json` (machine-readable, for T01-B/C/main Agent).

## 1. Summary of conclusions

- There are **50** browser test files in total; 8591 lines and 549383 bytes in total.
- There are **115** static `test()` registration lines; **116** actual runtime cases. The difference comes from dynamic registration via `for (const provider of ['cursor','codex'])` at lines 75–76 of `execution-observation.spec.ts` (1 source registration point expands to 2 cases; that file's 2 registration lines = 3 runtime cases). **A simple regex or text search cannot be used to count the total number of cases.**
- No `describe`/`suite`, `t.test()` subtests, `test.skip/only/todo`, or conditional registration was found; however, the 116 cases should still ultimately be checked item by item using runtime structured events.
- All 50 files use `browserHarness`; each runtime case creates a fresh temporary directory, Node service process (`FRONT_DAY_PORT=0` dynamic port, independent database/preferences), and brand-new headless Chromium process. A full serial run is expected to start **116 service processes + 116 Chromium processes**. This is the main fixed overhead of the full regression.
- Isolation is generally good: notifications silent by default (N01), no cross-test browser reuse, no real user browser login state, no external network dependency; however, there are two types of cross-file sharing risks: **port probing followed by rebinding** and **OS-level clipboard**, plus residual risk from inheriting HOME/parent environment by default.
- Static findings among 116 cases: **8 do not explicitly set a test timeout**; there are **20 `waitForTimeout` occurrences (22,610ms total)**, 11 `setTimeout` fixed wait/polling occurrences, 13 explicit wait timeouts, plus the 15s startup timeout and 80ms×150 `waitForRun` polling in `support.ts`.
- Parallelism recommendation: first compare against Node's native `--test-concurrency=2` (try 3 if resources allow); second, balance shards by file duration from longest to shortest (2 shards, in-shard concurrency 1), placing port/clipboard risk files in the same shard for serial execution. Any plan must first prove equivalence under T01-A's fixed baseline and runtime case-level comparison. This document does not make a final adoption decision.

## 2. Verification environment and baseline metadata

| Item | Value |
| --- | --- |
| OS | Microsoft Windows 11 Pro (10.0.26300, win32) |
| CPU | 12th Gen Intel(R) Core(TM) i3-12100F, 4 physical cores / 8 logical processors |
| Memory | Total about 31.85 GiB (34192400384 bytes); about 8.47 GiB free at query time |
| Disk | C: available about 82.96 GiB at query time |
| Node | v24.15.0 (`--test-concurrency`, `--test-shard`, `--test-reporter`, `--test-timeout` available) |
| pnpm | 12.5.1 |
| Browser resolution order | `OCTODAY_BROWSER` → `FRONT_DAY_BROWSER` → Chrome → Edge → others |
| Default Chrome | `C:/Program Files/Google/Chrome/Application/chrome.exe`, version 159.0.8154.113 |
| Backup Edge | `C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe`, version 159.0.4402.78 |
| Browser driver | `playwright-core` 1.65.1, `headless: true`, brand-new browser process per case, no persistent user directory |
| Build artifacts | `dist/` (including `dist/index.html`) modification time 2026-12-30 16:42; hashes in JSON `baseline.hashes` |
| Key hashes (sha256) | package.json `69f0e1d2b55fe076…`, pnpm-lock.yaml `6e6a6ed7857447c0…`, tests/support.ts `4f5761462a75d224…`, tests/fixtures/agent.ts `6bf16631db5f4a7e…` (full values in JSON) |
| Lockfile | lockfileVersion 9.0; key locked versions: playwright-core 1.65.1, typescript 5.9.3, vite 7.3.8, react 19.3.1, @modelcontextprotocol/sdk 1.32.2 |
| Test commands | `pnpm test:browser` = `node --test --test-concurrency=1 tests/browser/*.spec.ts`; `pnpm test` = logic/integration tests (not run this round) |

> Baseline risk: the workspace contains many uncommitted/untracked modifications (61 tracked files changed, 2623 insertions/300 deletions, plus untracked items). Code and build artifacts must be frozen before T01 timing and verified against the file hashes in `inventory.json`; results with different hashes/browser versions cannot be mixed.

## 3. Full browser test file inventory (50 items)

Fields: lines, bytes, first 12 characters of content sha256 (full value in JSON), static registration lines, runtime case count, explicit test timeout, key tags, parallel classification.
Runtime case count = static registration lines + 1 (only the loop in execution-observation produces 1 additional case).

| File | Lines | Bytes | sha256(12) | Static registrations | Runtime cases | test timeout | Key tags | Parallel classification |
| --- | ---: | ---: | --- | ---: | ---: | --- | --- | --- |
| `accounts-view.spec.ts` | 82 | 5034 | `833fcf8454c5` | 2 | 2 | 45s | — | parallel-safe |
| `approval-position.spec.ts` | 69 | 4514 | `9f4990ab16f4` | 2 | 2 | 35s | — | parallel-safe |
| `branch-composer.spec.ts` | 43 | 2843 | `53b6cf984870` | 1 | 1 | 45s | polling run status | parallel-safe |
| `claude-mcp.spec.ts` | 66 | 3763 | `5bbf042a29ab` | 1 | 1 | 60s | preload, environment override | parallel-safe |
| `codex-mcp.spec.ts` | 41 | 2652 | `37f9d963e12b` | 1 | 1 | 60s | environment override, HOME/CODEX override | parallel-safe |
| `collaboration-knowledge.spec.ts` | 166 | 11693 | `2ec387acf186` | 2 | 2 | 40–45s | local HTTP, local HTTP, port probe rebind, multi-context/tab, polling run status | **serial-group-conditional** |
| `collaboration.spec.ts` | 643 | 41313 | `4065a57173c8` | 3 | 3 | no explicit timeout (default) | local HTTP, local HTTP, port probe rebind, fixed wait, polling run status, route mock | **serial-group-conditional** |
| `continuation-handoff.spec.ts` | 184 | 12503 | `0f1be2ae8bc5` | 4 | 4 | 45s | synthetic clipboard, polling run status | parallel-safe |
| `cursor-mcp-overview.spec.ts` | 214 | 12886 | `8fe065d31704` | 2 | 2 | 75s | route mock | parallel-safe |
| `cursor-mcp.spec.ts` | 103 | 6670 | `015ab64d2905` | 1 | 1 | 75s | — | parallel-safe |
| `cursor-trust.spec.ts` | 55 | 3394 | `2c3bf4d4b09f` | 1 | 1 | 65s | polling run status | parallel-safe |
| `engines-view.spec.ts` | 98 | 6236 | `c55ee4a2cecc` | 1 | 1 | 45s | dynamic registration | parallel-safe |
| `execution-observation.spec.ts` | 141 | 8401 | `049545b21030` | 2 | 3 | 45s | fixed wait, preload, environment override, HOME/CODEX override, polling run status, dynamic registration | **parallel-safe-dynamic-registration** |
| `experiences-view.spec.ts` | 172 | 11187 | `c58d3b06a6ec` | 3 | 3 | 45s | — | parallel-safe |
| `experiences.spec.ts` | 149 | 9149 | `3913486185aa` | 3 | 3 | 30s | fixed wait, route mock | parallel-safe |
| `instruction-input.spec.ts` | 168 | 9501 | `b42a410892d4` | 3 | 3 | 45–60s | synthetic clipboard, environment override, HOME/CODEX override, polling run status | parallel-safe |
| `instructions.spec.ts` | 69 | 4269 | `d255e16a02c4` | 1 | 1 | 45s | — | parallel-safe |
| `knowledge-maintenance-fifth.spec.ts` | 87 | 5780 | `57aa57265242` | 2 | 2 | 60s | fixed wait, polling run status | parallel-safe |
| `knowledge-reuse-flow.spec.ts` | 99 | 7201 | `23ea32991650` | 2 | 2 | 35–60s | fixed wait, polling run status | parallel-safe |
| `knowledge-reuse-wrapup.spec.ts` | 273 | 16548 | `7bde928ad0f6` | 2 | 2 | 75s | fixed wait, polling run status | parallel-safe |
| `knowledge-reuse.spec.ts` | 232 | 15306 | `c842f6b80915` | 2 | 2 | 60–120s | fixed wait, polling run status, route mock | **parallel-safe-long-waits** |
| `language.spec.ts` | 91 | 5427 | `2e394bf47f01` | 2 | 2 | no explicit timeout (default) | route mock | parallel-safe |
| `management-access.spec.ts` | 115 | 6372 | `f48e8289f761` | 3 | 3 | 35–40s; 1 without | multi-context/tab, preload | parallel-safe |
| `model-options.spec.ts` | 92 | 5028 | `15ac09f9adcf` | 1 | 1 | 60s | environment override, HOME/CODEX override, route mock | parallel-safe |
| `navigation.spec.ts` | 43 | 2475 | `8766874137f6` | 1 | 1 | no explicit timeout (default) | — | parallel-safe |
| `pipeline.spec.ts` | 827 | 57273 | `477465930a71` | 1 | 1 | 150s | OS clipboard, downloads, local HTTP, environment override, HOME/CODEX override, polling run status, route mock | **serial-group-conditional** |
| `plans.spec.ts` | 311 | 20010 | `57e3d4c6b3e9` | 3 | 3 | 30s | fixed wait, fixed clock | parallel-safe |
| `preferences-view.spec.ts` | 83 | 4784 | `88b905ba734e` | 1 | 1 | 45s | — | parallel-safe |
| `progress.spec.ts` | 238 | 15270 | `9b1a3f692366` | 4 | 4 | 60s | synthetic clipboard, downloads, polling run status | parallel-safe |
| `project-history-settings.spec.ts` | 64 | 3465 | `f948724f1901` | 1 | 1 | 60s | — | parallel-safe |
| `projects.spec.ts` | 353 | 23476 | `f24b66dfa61f` | 6 | 6 | 30–60s | fixed wait, environment override, HOME/CODEX override, polling run status, route mock | **parallel-safe-long-waits** |
| `prompts-view.spec.ts` | 62 | 3120 | `3548404b0cb2` | 1 | 1 | 45s | — | parallel-safe |
| `proposal.spec.ts` | 119 | 7668 | `ed3778e1b55b` | 3 | 3 | 45–60s | polling run status | parallel-safe |
| `restricted-approval.spec.ts` | 36 | 2522 | `6b7c6ce9f0ce` | 1 | 1 | 45s | polling run status | parallel-safe |
| `retry-continue.spec.ts` | 57 | 3239 | `fd077cec4e08` | 1 | 1 | 45s | polling run status | parallel-safe |
| `run-exec-meta.spec.ts` | 337 | 20232 | `0fbe2632640d` | 6 | 6 | 30–60s | OS clipboard, downloads, fixed wait, preload, environment override, HOME/CODEX override, polling run status | **serial-group-conditional** |
| `skill-sources.spec.ts` | 188 | 12111 | `6a9c5a77ae74` | 1 | 1 | 60s | — | parallel-safe |
| `skills.spec.ts` | 96 | 6402 | `f35441b3e0a0` | 1 | 1 | 60s | — | parallel-safe |
| `storage-view.spec.ts` | 67 | 3773 | `808076d20ea8` | 1 | 1 | 45s | — | parallel-safe |
| `summary-settings.spec.ts` | 71 | 3934 | `0707ae6554c7` | 1 | 1 | 45s | — | parallel-safe |
| `task-context.spec.ts` | 223 | 15635 | `67fda68948ff` | 3 | 3 | 35–45s | local HTTP, polling run status | parallel-safe |
| `task-creation-ux.spec.ts` | 308 | 18190 | `229dfcaabf17` | 3 | 3 | 60s | local HTTP, fixed wait, polling run status, route mock | parallel-safe |
| `task-dialog.spec.ts` | 389 | 28923 | `e50ace9ac465` | 8 | 8 | 30–60s | fixed wait, route mock | **parallel-safe-long-waits** |
| `task-history.spec.ts` | 278 | 16677 | `12c36940c642` | 2 | 2 | 30s | — | **parallel-safe-time-sensitive** |
| `task-notifications.spec.ts` | 244 | 13409 | `450eb545accb` | 6 | 6 | 30–60s | notification config, notification record, desktop probe preload, fixed wait, preload, environment override, polling run status | **parallel-safe-caution** |
| `tasks.spec.ts` | 437 | 29671 | `88b0c6a2a23f` | 7 | 7 | 30–60s | synthetic clipboard, fixed wait, fixed clock, preload, environment override, HOME/CODEX override, polling run status, route mock | **parallel-safe-long-waits** |
| `templates-view.spec.ts` | 91 | 5045 | `a9472b1379e3` | 2 | 2 | 45s | — | parallel-safe |
| `todos.spec.ts` | 75 | 4913 | `1202ff7cf406` | 1 | 1 | no explicit timeout (default) | — | parallel-safe |
| `web-login-browser.spec.ts` | 68 | 4271 | `946f11bc9918` | 2 | 2 | 45–60s | preload, environment override | parallel-safe |
| `workspace-usage.spec.ts` | 74 | 5225 | `af876d3f6e59` | 1 | 1 | 45s | environment override, HOME/CODEX override | parallel-safe |

Classification counts: parallel-safe 39 (subdivisions such as normal, long-wait, time-sensitive, dynamic-registration are in the table above), serial-group-conditional 4 (two collaboration files, pipeline, run-exec-meta), parallel-safe-caution 1 (task-notifications). Other special notes are in `files[].notes` of `inventory.json`.

## 4. Dynamic registration and case-count evidence

- File: `tests/browser/execution-observation.spec.ts`
- Loop location: line 75, `for (const provider of ['cursor', 'codex'] as const) {`
- Registration location: line 76, `test(provider + ' 跨页主动提示与用户纠偏', { timeout: 45000 }, async t => { ... })`
- Loop values: `cursor`, `codex`; the two expanded case names: `cursor 跨页主动提示与用户纠偏`, `codex 跨页主动提示与用户纠偏` (each timeout 45000ms).
- The file also has a static case on line 8, so **that file has 2 static registrations → 3 runtime cases**; the whole suite has **115 static registrations → 116 runtime cases**.
- A regex cannot be used alone to count `test(`: the regex sees only 2 in that file; `.test(` regex matches and test names appearing as strings in `.spec.ts` can also interfere. The correct approach: T01-C uses `node --test --test-reporter` events or structured report output to capture each case's full hierarchy, name, source location, and result, and compares item by item with the baseline.
- Checked but not found: `describe/suite`, `t.test` subtests, `test.skip/only/todo`, conditional registration (`if (...) test(`), template-string test names, registration of tests inside helper functions.
- Suggestion for T01-C: also record the ordinal of duplicate-name cases / source line and column (Node events include `file` and `line`/nesting hierarchy); shard comparison is based on a multiset of "relative path + full parent-child name + source location + duplicate-name ordinal".

## 5. Support capabilities, isolation mechanisms, and shared-resource risks

### 5.1 Isolation provided by `tests/support.ts` (per case)

| Capability | Implementation and conclusion |
| --- | --- |
| Temporary directory | `harness()` uses `mkdtemp(realpath(tmpdir()) + '/front day test-')` to create a unique directory; project directory, wrapper scripts (each engine command), skills-home, data directory, preferences file, notification log, and desktop call log are all inside it; `t.after` recursively deletes it (maxRetries: 5). |
| Service startup/port | Each case spawns `node server/index.ts` (optionally with preload), `FRONT_DAY_PORT=0` dynamic port; stdout matches the listen address, killing the process and reporting an error after 15s; then POST `/api/session` to pair and obtain a cookie. |
| Data isolation | Unique `FRONT_DAY_DATA_DIR`, `FRONT_DAY_PREFERENCES_FILE`; `OCTODAY_SKILLS_HOME` defaults to the temporary directory (unless the caller explicitly provides HOME/USERPROFILE/OCTODAY_SKILLS_HOME); `CLAUDE_CODE_EXECUTABLE` defaults to a nonexistent path; PATH is prefixed with the temporary wrapper directory. |
| Notification isolation (N01) | Unset `OCTODAY_TEST_NOTIFICATIONS` or explicit `undefined` → always `silent`; invalid values throw before spawn; inherited parent notification keys are deleted before writing; silent defaults to the test notification log path and sets `OCTODAY_DISABLE_COLLAB_NOTICES=1`; only `task-notifications.spec.ts` explicitly uses `record` and intercepts/records desktop commands with the `desktop-notification-probe` preload, asserting that the log does not exist. |
| Browser isolation | `launchBrowser()` starts a new headless Chromium per case (Chrome preferred), without userDataDir, with no persistent profile and no user login state; `browserHarness` injects the current test service's cookie into the new page/context via `storageState`. Multiple pages/contexts are used only within the same case with explicit intent (e.g., two collaboration collaborators, management multi-tab). |
| Cleanup | `t.after` calls in order: optional beforeClose → browser.close() → app.stop() (kill and wait for exit) → h.cleanup() → optional cleanup() (e.g., deleting the downloads directory). |

### 5.2 Shared-resource risks and scenarios needing attention

| ID | Category | Files involved | Severity | Recommendation |
| --- | --- | --- | --- | --- |
| SR-01-port-probe-rebind | fixed/dynamic port | `collaboration.spec.ts`<br>`collaboration-knowledge.spec.ts` | medium | Keep both collaboration files in the same shard / serial group relative to each other; validate under concurrency N=2 and 3 before allowing parallel. |
| SR-02-os-clipboard | clipboard | `pipeline.spec.ts`<br>`run-exec-meta.spec.ts` | medium | Prefer serializing pipeline.spec.ts and run-exec-meta.spec.ts relative to each other (same shard sequential or serial group); confirm multi-round stability under chosen strategy. |
| SR-03-downloads | download directory | `pipeline.spec.ts`<br>`run-exec-meta.spec.ts`<br>`progress.spec.ts` | low | Safe in parallel; verify no leftover node_modules/.handoff-downloads-* after failed/killed runs. |
| SR-04-home-and-engine-config | user home / engine config directories | `all (via tests/support.ts)`<br>`projects.spec.ts`<br>`workspace-usage.spec.ts` | low-medium | Run benchmark with a clean, fixed env; audit both directory trees before/after runs for stray .cursor/.codex/.claude writes; keep HOME overrides for any new workspace-sharing test. |
| SR-05-notifications-N01 | system notifications | `task-notifications.spec.ts`<br>`all (via tests/support.ts)` | low | Preserve N01 behavior during any scheduler/reporting change; independent reviewer must confirm no silent-mode bypass and no real OS notification in record/real paths. |
| SR-06-browser-context-and-focus | browser session / focus / visibility | `all` | low | Do not reuse browser processes across tests without proving context/cookie/cache/permission/localStorage/login/logout isolation and close recovery (T01-D). Monitor active=true foreground assertion under concurrency. |
| SR-07-http-servers-and-routes | local HTTP servers / route mocks | `pipeline.spec.ts`<br>`task-context.spec.ts`<br>`task-creation-ux.spec.ts` | low | Safe in parallel; ensure fixture servers are closed even on failure (t.after present). |
| SR-08-shared-state-and-artifacts | cross-file shared state / filesystem writes | `all` | low | Re-verify cleanup after killed shards; scheduler must not set a shared temp/data/download dir across shards. |
| SR-09-resource-contention-and-parallel-budget | CPU/memory/process budget | `all` | high-for-timing | Cap total concurrent browser tests to 2 initially, test 3 if resource stable; never run multiple Agents/full suites simultaneously; never double-layer (shard process concurrency × Node concurrency). |
| SR-10-time-dependent-tests | wall-clock date | `task-history.spec.ts`<br>`plans.spec.ts`<br>`tasks.spec.ts` | low | Run comparison rounds within same calendar day or record date; not a serial constraint. |

Additional notes:

- Fixed ports: no hard-coded service ports were found; the application uniformly uses `FRONT_DAY_PORT=0`. The collaboration files use the probe-rebind pattern "listen(0) to obtain a port → close → have the collaboration HTTPS service bind that port," which has a TOCTOU race (bind failure may occur occasionally under high concurrency).
- Directories/shared temporary directories: except for `pipeline.spec.ts`, which creates a unique temporary download directory in the repository's `node_modules/.handoff-downloads-*` (a workaround for Chrome cancelling downloads on long Windows temporary paths, cleaned in t.after), all writes are within each case's independent mkdtemp directory; there is no mutable directory shared across files. The default Playwright downloads directory is a separate temporary directory per browser process.
- Clipboard: `pipeline.spec.ts` (1 place) and `run-exec-meta.spec.ts` (2 places) grant `clipboard-read/write` and immediately call `navigator.clipboard.readText()`; the Windows clipboard is an OS-global resource and files can affect each other under cross-file concurrency. Other clipboard cases use in-page synthetic `ClipboardEvent` (continuation-handoff, instruction-input, tasks) or stub `navigator.clipboard` (progress.spec.ts), and do not touch the system clipboard.
- Window focus/visibility: all headless; no `hasFocus`/`visibilityState` assertions found; keyboard/mouse/page operations are all within their own pages. The only relevant point is that lines 230–231 of the `task-notifications.spec.ts` record case assert presence reports `active: true` (foreground popup path), which needs re-checking under concurrency for stable headless page visibility/foreground semantics.
- Browser reuse: currently no cross-case browser reuse; if reuse is tried in the future, must first prove complete isolation of Context, cookie, cache, permissions, localStorage, login state, and close/crash recovery (T01-D acceptance item).
- Environment variables and HOME: `serve()` merges parent `process.env`; it only cleans notification keys and overrides the variables above. It does not override HOME/USERPROFILE by default; a parent process with `FRONT_DAY_FIXTURE_*`, `CODEX_HOME`, `CLAUDE_*`, `CURSOR_*`, etc. may affect tests; cases involving workspace MCP auto-writing explicitly override HOME/USERPROFILE/CLAUDE_CONFIG_DIR (second case of projects, workspace-usage). `OCTODAY_BROWSER`/`FRONT_DAY_BROWSER` can change browser selection. The benchmark environment should be fixed and clean.
- Local HTTP servers: `pipeline.spec.ts`, `task-context.spec.ts`, and `task-creation-ux.spec.ts` use `createServer(...).listen(0,'127.0.0.1')` and close in `t.after`; `page.route` only intercepts page requests. No real external network dependency (external URLs are only data text or example.invalid).
- Time: `task-history.spec.ts` uses the real local date `localPlanDate(new Date())`, so crossing midnight/month-end may change results; `plans.spec.ts` and `tasks.spec.ts` use `page.clock.setFixedTime` to fix time. Parallelism itself does not affect this, but baseline and comparison rounds should be completed on the same day if possible and recorded.
- Port/resource limits: machine has 4 physical cores/8 threads and about 32GiB memory; each concurrent file runs at most 1 case at a time (top-level tests in each file execute sequentially by default; test concurrency is not set), so concurrency of N files ≈ N Node services + N Chromium processes (plus fixture child processes). Do not run full suites or double-layer amplification concurrently across multiple Agents.

## 6. Fixed waits, polling, and timeouts

### 6.1 Explicit waits and timeout options in code

> `page.waitForTimeout` totals 22610ms (20 occurrences). The following kind values are JSON enum values: `page.waitForTimeout`, `sleep(setTimeout)` (including polling limits), `explicit-timeout-option` (waitFor/goto etc. timeout limit, not a fixed wait). The `setTimeout(...,750)` at `pipeline.spec.ts:227` is inside the written test command string for the child process to run and is not the test's own wait.

| Location | Kind | Milliseconds | Notes |
| --- | --- | ---: | --- |
| `collaboration.spec.ts:341` | page.waitForTimeout | 200 | settle before reading computed colors |
| `collaboration.spec.ts:532` | page.waitForTimeout | 200 | settle after status reload |
| `collaboration.spec.ts:542` | page.waitForTimeout | 200 | settle after status reload |
| `collaboration.spec.ts:551` | page.waitForTimeout | 200 | settle after status reload |
| `execution-observation.spec.ts:23` | sleep(setTimeout) | 80 (poll limit ×50) | poll execution-observation snapshot until review appears (<=4s if immediate) |
| `experiences.spec.ts:110` | page.waitForTimeout | 250 | wait for modal scale animation |
| `experiences.spec.ts:140` | explicit-timeout-option | 4500 |  |
| `experiences.spec.ts:147` | explicit-timeout-option | 4500 |  |
| `knowledge-maintenance-fifth.spec.ts:54` | sleep(setTimeout) | 250 (poll limit ×12) | retry followup until fixture turn accepts (<=3s) |
| `knowledge-reuse-flow.spec.ts:25` | sleep(setTimeout) | 250 (poll limit ×8) | retry followup until fixture turn accepts (<=2s) |
| `knowledge-reuse-wrapup.spec.ts:34` | sleep(setTimeout) | 250 (poll limit ×16) | retry followup until fixture turn accepts (<=4s) |
| `knowledge-reuse-wrapup.spec.ts:135` | explicit-timeout-option | 5000 |  |
| `knowledge-reuse-wrapup.spec.ts:143` | explicit-timeout-option | 5000 |  |
| `knowledge-reuse.spec.ts:178` | sleep(setTimeout) | 150 (poll limit ×21) | retry archive while project_busy (<=3.15s) |
| `knowledge-reuse.spec.ts:196` | page.waitForTimeout | 500 | settle before closing dialog |
| `knowledge-reuse.spec.ts:219` | sleep(setTimeout) | 350 | artificial route delay for double-submit/weak network path (350ms) |
| `plans.spec.ts:50` | page.waitForTimeout | 80 | settle month transition |
| `plans.spec.ts:64` | page.waitForTimeout | 80 | settle month transition |
| `plans.spec.ts:148` | page.waitForTimeout | 300 | settle calendar interaction |
| `progress.spec.ts:33` | explicit-timeout-option | 20000 |  |
| `progress.spec.ts:62` | explicit-timeout-option | 20000 |  |
| `project-history-settings.spec.ts:22` | explicit-timeout-option | 30000 |  |
| `projects.spec.ts:271` | sleep(setTimeout) | 8600 | artificial route delay to simulate timeout path (8.6s) |
| `projects.spec.ts:291` | explicit-timeout-option | 15000 |  |
| `projects.spec.ts:311` | sleep(setTimeout) | 300 | settle after double-click save before negative assertion |
| `projects.spec.ts:344` | sleep(setTimeout) | 150 (poll limit ×21) | retry archive while project_busy (<=3.15s) |
| `run-exec-meta.spec.ts:30` | explicit-timeout-option | 8000 |  |
| `run-exec-meta.spec.ts:55` | explicit-timeout-option | 8000 |  |
| `run-exec-meta.spec.ts:70` | sleep(setTimeout) | 40 (poll limit ×20) | layout stability sampling 20x40ms per viewport inside page.evaluate (~4.8s total per test) |
| `task-creation-ux.spec.ts:276` | page.waitForTimeout | 200 | negative assertion settle |
| `task-dialog.spec.ts:139` | page.waitForTimeout | 300 | settle before negative request assertion |
| `task-dialog.spec.ts:292` | page.waitForTimeout | 5600 | negative assertion after dialog close (5.6s > poll interval) |
| `task-dialog.spec.ts:333` | explicit-timeout-option | 9000 |  |
| `task-dialog.spec.ts:336` | page.waitForTimeout | 200 | settle after releasing held response |
| `task-dialog.spec.ts:353` | sleep(setTimeout) | 5800 | artificial route delay to simulate slow context-difference response (5.8s) |
| `task-dialog.spec.ts:359` | explicit-timeout-option | 10000 |  |
| `task-dialog.spec.ts:383` | explicit-timeout-option | 9000 |  |
| `task-dialog.spec.ts:387` | page.waitForTimeout | 1200 | negative assertion after close (1.2s) |
| `task-notifications.spec.ts:165` | page.waitForTimeout | 2400 | silent mode: exceed fallback window and assert no toast/desktop call |
| `task-notifications.spec.ts:202` | page.waitForTimeout | 2600 | explicit undefined silent: exceed fallback window |
| `task-notifications.spec.ts:240` | page.waitForTimeout | 2300 | record mode: wait beyond fallback window to assert no desktop write |
| `tasks.spec.ts:380` | page.waitForTimeout | 700 | negative assertion settle |
| `tasks.spec.ts:383` | page.waitForTimeout | 4800 | negative assertion after review failure (4.8s) |
| `tasks.spec.ts:431` | page.waitForTimeout | 300 | settle before review failure response |

### 6.2 Support-layer and polling waits

| Location | Kind | Milliseconds / limit | Notes |
| --- | --- | --- | --- |
| `tests/support.ts:72` | Service startup timeout | 15000ms | If no listen address is output, kill the child process and report an error |
| `tests/support.ts:158-167` | `waitForRun` polling | 80ms × at most 150 times (about 12s + request time) | Poll run status; ends early when status enters failed/succeeded/stopped and conditions are not met |
| `tests/support.ts:100` | Service stop | No timeout wrapper | Waits for the child exit event |
| `execution-observation.spec.ts:23` | Polling | 80ms × 50 (about 4s limit) | Wait for execution-observation.review |
| `knowledge-maintenance-fifth.spec.ts:54` | Polling retry | 250ms × 12 (about 3s) | Follow-up message accepted by running fixture |
| `knowledge-reuse-flow.spec.ts:25` | Polling retry | 250ms × 8 (about 2s) | Same as above |
| `knowledge-reuse-wrapup.spec.ts:34` | Polling retry | 250ms × 16 (about 4s) | Same as above |
| `knowledge-reuse.spec.ts:178`, `projects.spec.ts:344` | Polling retry | 150ms × 21 (about 3.15s) | Retry archive while project_busy |
| `run-exec-meta.spec.ts:70` | In-page sampling | 40ms × 20 × 6 viewports (about 4.8s/case) | Layout stability sampling loop |

### 6.3 Default wait and timeout settings

- `page.setDefaultTimeout`: 49 files set default locator timeouts ranging from 5000–16000ms (see JSON `files[].defaultTimeouts` for each file); only 1 file does not set it explicitly and uses Playwright's default 30s. Most are concentrated in 8000–12000ms.
- test timeout: of the 115 static registrations, 8 do not set it explicitly (collaboration.spec.ts 3, language.spec.ts 2, management-access.spec.ts 1, navigation.spec.ts 1, todos.spec.ts 1); the rest are 30s–150s. Longest: pipeline 150s, knowledge-reuse 120s, cursor-mcp/cursor-mcp-overview/knowledge-reuse-wrapup 75s, collaboration no timeout (Node default no upper limit).
- Slow/long-tail high-risk files (static inference; actual timing prevails):
  - `pipeline.spec.ts`: 827 lines in one file, only 1 case, 150s timeout, includes multi-stage pipeline, downloads, clipboard, local HTTP source, and multiple task runs; longest single test, creates an obvious long tail when sharding, should be prioritized for scheduling or occupy its own shard.
  - `knowledge-reuse.spec.ts`: single case 120s, multiple run rounds + polling retries; `knowledge-reuse-wrapup/flow/maintenance-fifth` similarly have multiple task runs and 250ms polling.
  - `task-dialog.spec.ts`: fixed waits 5.6s + 5.8s route delay + 1.2s + 300/200ms; 8 cases.
  - `projects.spec.ts`: 8.6s route delay simulating timeout, two archive polling retries, 6 cases.
  - `task-notifications.spec.ts`: 3 silent/record cases each have fixed waits of 2.3–2.6s to exceed the fallback window, plus task run waits.
  - `tasks.spec.ts`: fixed waits 4.8s + 0.7s + 0.3s, 7 cases.
  - `collaboration.spec.ts` / `collaboration-knowledge.spec.ts`: HTTPS multi-page, multi-collaborator, 4×200ms fixed waits, no explicit test timeout.
  - `cursor-mcp*.spec.ts`, `claude-mcp.spec.ts`, `codex-mcp.spec.ts`, `cursor-trust.spec.ts`: multiple fixture calls/large dialog interactions, timeout 60–75s.
  - `run-exec-meta.spec.ts`: line 37 layout sampling about 4.8s/case, plus download/clipboard cases.

## 7. Serial candidates and parallelism strategy recommendations

### 7.1 Structural scenarios recommended to remain serial/same-shard (not all must be globally serial)

1. **Collaboration HTTPS port probe group** (`collaboration.spec.ts`, `collaboration-knowledge.spec.ts`): both files contain listen(0)→close→rebind the same port; they should be placed in the same shard/serial execution to avoid simultaneous probing across shards; at minimum verify multiple rounds under concurrency 2/3 with no bind contention.
2. **OS clipboard group** (`pipeline.spec.ts`, `run-exec-meta.spec.ts`): three grantPermissions write/read the system clipboard; recommend serializing them relative to each other (sequential within the same shard), or as a serial group counted in total duration.
3. **Notification foreground record case** (`task-notifications.spec.ts`): silent by default under N01, no real system notifications sent; the record case depends on page active=true, keep the preload probe and verify under concurrency; if foreground semantics fluctuate, add it to serial.
4. **Browser reuse assumption**: currently no reuse; do not adopt browser process reuse optimization until isolation is proven; keep per-case independent browser/serial semantics.
5. Although the remaining files have no shared mutable state, **full regression scheduling itself must be globally rate-limited**: only one scheduler may drive the same machine at the same time, with process-level shared concurrency limits; when multiple Agents work in parallel, each Agent may claim only mutually exclusive shards, and none may run the full suite independently.

### 7.2 Candidate plan comparison (for T01-B empirical selection)

| Option | Mechanism | Suitable/unsuitable | Trade-offs and recommendation |
| --- | --- | --- | --- |
| S0 serial baseline | Existing `pnpm test:browser` (`--test-concurrency=1`) | All; used as comparison and fallback | No contention, traceable; 116 service + browser startups/cleanups run serially, low CPU utilization. Keep default command until equivalence and benefit are proven. |
| S1 Node native controlled concurrency | `node --test --test-concurrency=2 tests/browser/*.spec.ts` (try 3 if resources allow; 4 needs caution) | All parallel-safe files; simplest; unsuitable for putting port/clipboard risk groups in different file slots that execute concurrently | No extra dependencies/scripts; single scheduler; in-file cases sequential by default (test concurrency not set), max concurrently running cases=N. Drawbacks: not ordered by duration, long files may trail; requires measuring first-run failures/instability and resource peaks at concurrency 2. Recommend comparing against serial first, start at 2 and try 3 based on resources. |
| S2 Fixed file sharding | `node --test --test-shard=k/N tests/browser/*.spec.ts` or two mutually exclusive file lists; in-shard `--test-concurrency=1`; two shards first | All files; requires deterministic assignment; unsuitable for simple alphabetical splitting that separates collaboration/clipboard groups or causes severe load imbalance | Each shard has independent process, output/cleanup; easy to pair with two Agents' mutually exclusive lists; needs aggregator validation that union=baseline and intersection is empty. |
| S3 Duration-balanced sharding (LPT) | Read historical per-file durations, assign from longest to shortest to the shard with the least current estimated total duration; new/renamed/files without history must be included (give conservative default or lightest shard first, never omitted); serial groups assigned as a whole weight; two shards, in-shard concurrency 1 | All files; especially suitable for long tails caused by pipeline/knowledge-reuse; drawback: must store history and protect stale data with baseline hashes | Recommended after S1 as main sharding candidate; must re-validate current file list union (including additions/renames/deletions) and runtime case multiset consistency; benefit of more shards needs measurement. |
| S4 Multi-Agent chunking | Main Agent generates non-overlapping lists/shards, each Subagent runs independently with a unified runId, baseline, and resource budget; main Agent aggregates and validates | Any partition; suitable for review/operations parallelism, not the main single-machine speedup method | Strictly cap total concurrency (e.g., 2 Agents × 1 per shard), forbid duplicate claims or everyone running the full suite; reports must carry the same run ID and baseline digest or merge is refused. |
| S5 Other optimizations | Reuse a single build across all shards; preserve/optimize real readiness waits; only replace fixed waits proven unnecessary with state waits; fixture initialization itself is small; control high-load concurrency | Build reuse applies to all; most fixed waits are for timeout/fallback/negative assertions (e.g., 8.6s memory timeout, 2.3–2.6s notification fallback, 5.6/5.8s difference requests), must not be blindly deleted or shortened; browser reuse unusable until isolation is proven | Lower priority than scheduling; any wait adjustment must separately prove assertions unchanged, standards not lowered, and equivalence passed. |

Node 24 has been confirmed to support `--test-shard` and `--test-reporter`/`--test-reporter-destination` (can be combined with structured reports to implement T01-C; actual report format and case event fields need verification by T01-C). Small-sample historical data (from the system optimization list, not measured in this round): 4 files 8 cases serial 38.353s, Node concurrency 2 26.353s, two-process sharding 23.492s; for candidate exploration only, cannot replace full three-group alternating comparison.

## 8. Items not covered by static inventory and handoff recommendations

- This task ran no browser tests/builds and **did not obtain actual per-file durations, breakdown of service startup/browser startup/execution/wait/cleanup/report aggregation, first-run failures, or skipped/cancelled/timeout/instability statistics**; these must be collected by T01-A runtime baseline under fixed code, build, browser, and permission environment, with raw evidence retained.
- The 116 runtime cases counted statically must be checked item by item via Node structured reports (especially dynamic parameterized names, duplicate-name distinction, skip/cancel); shard validation must be based on the complete case multiset, not count or output order.
- Subdirectories `tests/browser/{collaboration,engine-mcp,resource-access,web-login}/` were not checked (the current glob matches only top-level `*.spec.ts`); if the browser entry expands in the future, re-inventory is needed.
- Environment free memory/disk is a point-in-time value at scan; the machine may have other Agent processes running simultaneously; formal T01 timing must confirm no other test/build interference.
- T01-B is recommended to first screen representative samples (covering long tests, notifications, collaboration, clipboard, pure UI files), then run 3 alternating full comparison groups between the selected plan and the serial baseline; T01-C implements structured reports and fault-injection validation in parallel; T01-D independently reviews dynamic ports, directory/preferences/downloads isolation, N01 silence, no residual services/browsers/subscriptions, and concurrency caps. Keep serial as default whenever any equivalence or instability issue is unresolved.

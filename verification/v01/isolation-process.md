# V01 Isolation and Process-State Dynamic Verification

Measured: 2026-12-31 (UTC+08:00), Windows 11 Pro host `PC001`, revision `442d5d1eb0eb2baf50cce9ff8e724bf1bad78845`.

Scope: dynamic follow-up to the static process/machine-state audit in [isolation-process-static.md](isolation-process-static.md). All experiments ran against a frozen `git archive` snapshot outside the live workspace because another session was modifying the live `src`/CSS/UI and `dist`. No fixes, timeout changes, assertion changes, retries, fixed sleeps, or skips were added. Every attempt is preserved; no previous baseline evidence was erased. No product, test, or script file in the repository was changed; only files under `verification/v01/` were written.

## Outcome summary

| Experiment | Fresh attempts | Outcome | Reproduction |
| --- | ---: | --- | --- |
| E1 `web-login-browser.test.ts` alone | 1 | pass, 2/2 cases, exit 0, 42,956 ms | prior c4 failure not applicable |
| E1 complete 121-file inventory at `--test-concurrency=4` | 1 | pass, 718/718 tests, 121 file outcomes passed, exit 0, 242,829 ms | **0/1** fresh (baseline was 1/1 failed) |
| E1 bounded 4-file c4 subset (forward + reverse) | 2 | pass, 37/37 each, exit 0, 112,383 ms / 110,543 ms | **0/2** fresh |
| E2 `execution-observation.spec.ts` alone | 1 | pass, 3/3, exit 0, 20,076 ms | no `3221226505` |
| E2 `cursor-mcp-overview.spec.ts` alone | 1 | pass, 2/2, exit 0, 24,446 ms | no `3221226505` |
| E2 controlled pairs at `--test-concurrency=2` | 3 | pass, 5/5, 5/5, 11/11, exit 0 | **0/3** pairs; no `3221226505` |
| E3 outside-repo `serve()` failure fixture | 1 | test failed, exit 1, 351 ms; harness temp dir leaked and was not cleaned | **1/1 reproduced** |

Among fresh c4 attempts this phase, the `web-login-browser.test.ts` file-level failure reproduced **0/3** times (1 complete inventory + 2 bounded subsets). Combined with the original baseline (1 failed c4 attempt out of 1), observed c4 failure rate across both phases is 1/4 attempts, with the only failure in the original run. This small number does not show the failure cannot recur.

No `3221226505` exit occurred in any of the five bounded E2 runs. The historical two failures are not explained by these runs; hypotheses H1/H2 remain unconfirmed and must not be treated as reproduced or refuted.

## Frozen snapshot identity and build

The snapshot was created from the committed tree only; uncommitted live-workspace edits were not included.

```text
cd Z:/Workspace/git@hub/front-day
git archive --format=tar HEAD -o C:/Users/ayooo/AppData/Local/Temp/v01-isolation-process/head-442d5d1.tar
tar -xf .../head-442d5d1.tar -C .../v01-isolation-process/snapshot
# Windows directory junction:
snapshot/node_modules -> Z:/Workspace/git@hub/front-day/node_modules
```

| Fact | Value |
| --- | --- |
| Git revision | `442d5d1eb0eb2baf50cce9ff8e724bf1bad78845` |
| Archive SHA-256 / bytes | `e63218c28151ab615fbe7fd605e09abab6152c803a842c66c6ea1330759fcb94` / 18,094,080 |
| Source inputs digest (`captureSourceInputs`) | `01daed368832cd6b1d35cd0a0eaf1a3834335b7832f1d4b693e47fd40fa1f6e4` — identical to baseline before build, after build, and after all runs |
| `package.json` / `pnpm-lock.yaml` SHA-256 | `f2ef2e602961f319bacb00e60c081f569f64905d3475418a81bf3a273971f7c8` / `6e6a6ed7857447c06ded0472aa256a1153dd1ff31059a88a3292efb1092a39eb` — identical to baseline |
| Browser inventory | 53 `tests/browser/*.spec.ts`; relative-path list equal to baseline discovery list |
| Test inventory | 121 files; sorted-list SHA-256 `c3521c8f2b3e4900586dced47acac638e8340b9f7c6cf8e848f9b54e487c1b4c` — matches baseline |
| Runtime / browser | Node `v24.15.0` (V8 `13.6.233.17-node.48`), pnpm `12.5.1`, Chrome `159.0.8154.113` SHA-256 `15462c6d9bfd83f047f47944637c605a0493e0dd973007d936a36678d6c001d4` — matches baseline |
| Build command | `pnpm build` in snapshot, once: `2026-12-31T09:38:15.194Z`–`09:38:46.640Z`, 31,449 ms, exit 0; `tsc --noEmit` passed; 2,229 modules; the same two zod `@__PURE__` Rollup warnings |
| Frozen `dist/` | SHA-256 `67730a00efebaf179847db0319669d90da73e291e2e43e139ce318ad833242f9`, 123 files, 7,324,070 bytes — identical to baseline before build, after build, and after all runs |

Differences from the baseline build:

- Build took 31,449 ms vs 23,376 ms (one sample on a shared host with concurrent work).
- The snapshot build log begins with a pnpm v12.5.1 dependency-verification/install preamble (`Lockfile is up to date`, `Already up to date`, 2.3 s, esbuild postinstall) that is absent from the baseline `build.log`. The baseline's first line is `$ tsc --noEmit && vite build`. Package/lock digests and source/dist digests did not change.
- Junction safety check: targeted `find` found no files under the shared `node_modules` with mtime inside the build window; later `node_modules` mtimes (17:39:37–39 and 18:03 local) overlap the concurrent session and are not attributed to this phase. After cleanup the live `node_modules` remained intact.
- `identity.pre-build.json`, `identity.post-build.json`, `identity.post-tests.json`, `frozen-snapshot.json`, `build.log`, and `build.meta.json` record the details.

Isolation method for every test run:

- A dedicated empty `TEMP`/`TMP`/`TMPDIR` root per run under `C:/Users/ayooo/AppData/Local/Temp/v01ip-*` (not the shared OS temp root), passed only to the child test process.
- `tests/support.ts` defaults remained unmodified: per-harness `front day test-*`, per-service `FRONT_DAY_PORT=0`, per-service data/preferences, silent notifications, collaboration notices disabled.
- No inherited `OCTODAY_*` notification variables were present. No `OCTODAY_BROWSER`/`FRONT_DAY_BROWSER` override was used.
- A temporary custom reporter outside the repository captured all Node test events, including `test:stderr`/`test:stdout` and raw error fields (`code`, `failureType`, `exitCode`, `signal`, `cause`, `stack`); scripts were removed afterward.
- A persistent external PowerShell sampler recorded system free memory and relevant processes at 1 s intervals for E1-alone and E2; its process tree link was marked by root PID. The full-inventory c4 and bounded c4 runs intentionally used no sampler so extra background load would not be a new concurrency factor; those runs captured immediate post-exit process and temp snapshots instead.
- Baseline inventory before experiments: 37 relevant processes (18 Chrome + 19 Node) and 40 matching OS temp entries (`front day test-*`, `octoday-*`, `playwright_chromiumdev_profile-*`).

## E1 — `web-login-browser.test.ts`

### Commands

All commands ran with `cwd` = frozen snapshot root. The reporter flags were:

```text
--test-reporter=spec --test-reporter-destination=stdout
--test-reporter=file:///.../tools/reporter.mjs --test-reporter-destination=<out>/<label>.events.jsonl
```

1. Alone:

```text
node --test --test-concurrency=1 ... tests/web-login-browser.test.ts
```

2. Complete inventory at c4 (121 files, expanded by Bash in the snapshot before the runner wrapper captured them):

```text
node --test --test-concurrency=4 ... \
  tests/*.test.ts verification/collaboration/*.test.ts
```

3. Bounded 4-file c4 subset, forward order:

```text
node --test --test-concurrency=4 ... \
  tests/web-login-browser.test.ts tests/web-login.test.ts tests/runs.test.ts tests/task-notifications.test.ts
```

4. Bounded 4-file c4 subset, reversed order:

```text
node --test --test-concurrency=4 ... \
  tests/task-notifications.test.ts tests/runs.test.ts tests/web-login.test.ts tests/web-login-browser.test.ts
```

Each command was launched through a temporary wrapper outside the repo that set the isolated `TEMP`/`TMP`/`TMPDIR`, recorded stdout and stderr separately, captured exit code/signal, listed the isolated temp root after exit, and captured a post-exit process snapshot. The exact argument arrays are in each `*.meta.json`.

### Results

| Run | Exit | Elapsed | Cases / files | Events | stderr bytes | Isolated temp after | Test-owned process residue |
| --- | ---: | ---: | --- | ---: | ---: | --- | --- |
| `web-login-alone` | 0 | 42,956 ms | 2/2 passed; cases 1,778 ms and 40,705 ms | 24 | 0 | 0 entries | 0 |
| `c4-complete` | 0 | 242,829 ms | 718/718 passed; 121/121 file outcomes passed | 4,104 | 0 | 0 entries | 0 |
| `c4-subset-forward` | 0 | 112,383 ms | 37/37 passed; 4/4 files | 213 | 0 | 0 entries | 0 |
| `c4-subset-reverse` | 0 | 110,543 ms | 37/37 passed; 4/4 files | 213 | 0 | 0 entries | 0 |

Details:

- `web-login-alone`: `Default instances...` 1,778 ms; `Browser login v1...` 40,705 ms. 28 one-second samples: peak owned tree 21 processes, system Node 33, Chrome 28, taskkill 3; minimum free memory 6,619,664,384 bytes (~6.17 GiB). No harness directory or browser-login profile remained in the isolated temp root.
- `c4-complete`: Node summary `tests 718, pass 718, fail 0, cancelled 0, skipped 0, todo 0, topLevel 705, duration_ms 242,718.1`. All 121 file-level outcomes passed. Event type counts: `test:enqueue 839`, `test:dequeue 839`, `test:complete 839`, `test:start 718`, `test:pass 718`, `test:summary 122`, `test:stdout 6`, `test:stderr 3`, `test:plan 3`, `test:diagnostic 17`. Zero failures. Case count differs from the historical c4 run (717 tests, one failed file) only because no file-level failure occurred here.
- The 9 stdio events captured by the custom reporter under `c4-complete` were:
  - `test:stdout`: 1 from `tests/collaboration-list.test.ts` and 5 from `verification/collaboration/capacity-recovery.test.ts` (expected diagnostic JSON scenes).
  - `test:stderr`: 1 from `tests/collaboration-notices.test.ts` and 2 from `tests/task-notifications.test.ts` (expected synthetic failure messages).
  - `c4-subset-forward` and `c4-subset-reverse` each captured 2 `test:stderr` events and 0 `test:stdout`.
- `web-login-browser.test.ts` case 2 passed under both c4 subset attempts in 62,973 ms and 68,266 ms.
- Leftover harness directory: **not reproduced** in any passing c4 run; all isolated temp roots were empty after each run. The mechanism itself is reproduced by E3.
- No profile (`octoday-web-login-*` or `playwright_chromiumdev_profile-*`) remained in isolated temp roots. The E1 alone post-exit process snapshot contained only the experiment wrapper itself among experiment-marker matches; no test-owned Node/Chrome/taskkill process survived.
- Baseline comparison: baseline c4 failed at 2,060.8 ms file duration with generic `test failed` and left `front day test-DkklYu`; the fresh complete c4 ran 242.8 s and passed with no residue. The original baseline failure artifact is unchanged.

## E2 — Suspect browser specs

### Commands and exact schedule

All runs used the same reporter flags, isolated temp root per run, and a 1 s sampler; `cwd` = snapshot root. Listed in execution order:

| # | Schedule | Command files | Concurrency |
| ---: | --- | --- | ---: |
| 1 | alone | `tests/browser/execution-observation.spec.ts` | 1 |
| 2 | alone | `tests/browser/cursor-mcp-overview.spec.ts` | 1 |
| 3 | pair forward | `execution-observation.spec.ts`, `cursor-mcp-overview.spec.ts` | 2 |
| 4 | pair reverse | `cursor-mcp-overview.spec.ts`, `execution-observation.spec.ts` | 2 |
| 5 | pair with known browser-heavy peer | `execution-observation.spec.ts`, `task-dialog.spec.ts` | 2 |

No full sharded suite, case-pattern isolation, or direct `node <file>` execution was run in this phase.

### Results

All five runs exited 0 with `signal: null`, 0 bytes raw stderr, 0 `test:stderr`/`test:stdout` events, and no failures.

| Run | Elapsed | Cases | Peak owned processes | System Node peak | Chrome peak | taskkill peak | Min free memory | Samples |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `execution-observation-alone` | 20,076 ms | 3/3 | 15 | 24 | 27 | 1 | 7,760,670,720 (~7.23 GiB) | 13 |
| `cursor-mcp-overview-alone` | 24,446 ms | 2/2 | 17 | 26 | 29 | 1 | 7,774,535,680 (~7.24 GiB) | 16 |
| `pair-forward` | 37,530 ms | 5/5 | 36 | 37 | 36 | 1 | 7,036,100,608 (~6.55 GiB) | 21 |
| `pair-reverse` | 42,097 ms | 5/5 | 33 | 37 | 35 | 1 | 6,134,239,232 (~5.71 GiB) | 23 |
| `pair-task-dialog` | 70,573 ms | 11/11 | 42 | 47 | 35 | 2 | 5,754,175,488 (~5.36 GiB) | 42 |

- Case-level durations: `execution-observation` cases passed in 6,573 / 6,942 / 6,275 ms alone; in pair-forward 12,126 / 8,028 / 7,708 ms; in pair-reverse 13,009 / 10,262 / 11,119 ms; in pair-task-dialog 9,735 / 10,321 / 8,252 ms. `cursor-mcp-overview` cases passed in 12,854 / 11,261 ms alone; in pair-forward 22,537 / 14,694 ms; in pair-reverse 25,386 / 16,353 ms.
- The paired load reached heavier observed pressure than the serial baseline samples (pair-task-dialog: 42 owned processes, 47 system Node processes, minimum free ~5.36 GiB, vs baseline serial peak system Node 37 and minimum free ~7.88 GiB), while staying within the 1 s sampling precision. The sampler itself is outside the runner tree and adds some host load; this is recorded as part of the bounded load condition.
- Every run left 0 entries in its isolated temp root and had 0 test-owned processes after exit. Post-run snapshots and process-sample summaries are in each `*.analysis.json`; raw JSONL process samples were removed with the temp snapshot after extracting the summary.
- Exit chain: all wrapper exits matched the Node test-runner exit (`0`); no `3221226505` or other non-zero child exit appeared in Node events or metadata.
- Classification: `3221226505` was **not reproduced** in 5 bounded runs (2 alone + 3 controlled pairs). The two historical T01 failures remain unexplained by this evidence; do not merge them with c4.

## E3 — `serve()` failure cleanup leak

A temporary fixture existed only outside the repository at `C:/Users/ayooo/AppData/Local/Temp/v01-isolation-process/tools/e3-serve-failure.test.mjs` (removed afterward). It imported the snapshot's `tests/support.ts` by absolute file URL and called:

```js
await browserHarness(t, {
  env: () => ({ OCTODAY_TEST_NOTIFICATIONS: 'bogus' }),
})
```

Command:

```text
cd <snapshot>
node --test --test-concurrency=1 ... <temp>/tools/e3-serve-failure.test.mjs
```

with isolated `TEMP`/`TMP`/`TMPDIR` = `C:/Users/ayooo/AppData/Local/Temp/v01ip-e3`.

Result:

- Exit 1, `signal: null`, 351 ms wrapper elapsed; 1 failed test, 0 passed; 19 events including `test:fail`.
- Error: `OCTODAY_TEST_NOTIFICATIONS accepts only silent, record, or real; received "bogus"` thrown at snapshot `tests/support.ts:42:11`, called from `browserHarness` at `tests/support.ts:127:21`.
- The harness directory `C:/Users/ayooo/AppData/Local/Temp/v01ip-e3/front day test-XureNw` remained after the test process exited. It contained 6 wrapper files (`agent.cmd`, `agy.cmd`, `claude-agent-acp.cmd`, `codex.cmd`, `copilot.cmd`, `opencode.cmd`, 147–153 bytes each) and an empty `test project/` directory (8 entries reported after run). No `t.after` cleanup or `h.cleanup()` ran.
- No server child or browser was spawned because validation failed before the spawn at `tests/support.ts:67`; post-exit process scan had 0 test-owned processes.
- The directory was listed in `serve-failure.residue-listing.txt`, then removed together with the isolated temp root after evidence capture. `raw/isolation-process/e3/` retains the listing and logs.
- Classification: **reproduced (1/1)** the confirmed static setup-leak path (`browserHarness` calls `serve()` outside its try/catch and before `t.after` registration). It does not exercise the `browser.close()` rejection chain or abrupt file-child kill; those remain static findings only.

## Classifications and answers to static questions

- **Confirmed dynamically:** failed `serve()` setup leaks the `front day test-*` harness directory and wrappers because cleanup is only registered after `browserHarness` succeeds. Matches static P0 finding for `tests/support.ts:126-143`.
- **Confirmed dynamically:** Node 24's custom reporter receives `test:stdout`/`test:stderr` events from file-child tests in this environment (9 events in `c4-complete`). This answers the capability part of static question 3: the historical zero counts were not because Node cannot emit these events; they were a reporter/recording difference or run-content difference. These are test-file stdout/stderr events; they still do not expose internal child-server stderr on a crash, so per-file crash stderr capture remains a tooling gap.
- **Not reproduced:** the c4 `web-login-browser.test.ts` file-level abort (0/1 complete inventory, 0/2 bounded c4). No c4 child exit code could be captured because no child failed. The original baseline failed attempt remains the only observed c4 failure (1/4 c4 attempts across baseline and this phase).
- **Not reproduced:** `3221226505` exits for the two suspect spec files (0/5 bounded E2 runs). Hypotheses H1 (resource/fatal abort) and H2 (browser/child lifecycle leak) remain unconfirmed; no exit code, WER event, or faulting module was captured. H3 and H4 remain unconfirmed.
- **Static code-confirmed items not re-tested dynamically here:** `browser.close()` rejection skipping later cleanup; abrupt file-child kill skipping `t.after`; dead `cleanupOwnedProfilesSync()`; untimed/bounded cleanup paths; serial groups providing only same-shard co-location, not machine-wide exclusivity; shared OS clipboard and ephemeral-port TOCTOU. No fixes are proposed or implemented in this phase.
- No WER/Application Error events were queried because no crash occurred; the historical crash evidence remains missing.

## Scheduling constraints and owner assignments (carried forward)

These are unchanged from the static report; this phase does not authorize removing or bypassing them.

- In `--mode shard`, serial groups only keep group members in the same shard and sequential within it; with default in-shard concurrency 1 they are a co-location constraint, not a machine-wide mutex. `--mode concurrency --diagnostic` does not enforce them. Keep collaboration and pipeline groups until direct resource ownership is addressed.
- Ports: test services use `FRONT_DAY_PORT=0`; collaboration probe-close-rebind and direct ephemeral listeners remain machine-wide TOCTOU risks; web-login binds ephemeral ports and sets a per-browser host resolver mapping.
- Processes/temp: `serve.stop()` does not await worker/descendant exit; cleanup is JS-lifecycle-only on abrupt file/process exit; harness temp root and OS browser-login profiles are shared-temp scoped; notifications default silent and were not changed.
- Owner candidates (unchanged):
  - Test infrastructure owner: `tests/support.ts` process-level cleanup registry/reaper, failure-isolated cleanup chain, `serve()` startup/stop cleanup, per-file crash evidence.
  - Verification tooling owner: `scripts/browser-tests*.ts`, `browser-test-reporter.ts`, `browser-test-verify.ts`, serial-group loader; record file-child exit code/signal/stderr and crash events; validate groups and scope. Snapshot runs also need to account for pnpm's implicit install preamble seen with the junctioned `node_modules`.
  - Web-login/resources module owner: active browser-login profile cleanup on termination, `closeSession()` bounds, startup sweep robustness.
  - Web-login test owner: `tests/web-login-browser.test.ts` cleanup ordering, `site.stop()` connection handling, stale-profile fixture isolation, phase evidence.
  - Execution-efficiency test owner: `tests/browser/execution-observation.spec.ts`, `observation-clock.ts` fixture/timer lifecycle and observability.
  - Engine-MCP test owner: `tests/browser/cursor-mcp-overview.spec.ts` unresolved route gates and resource budget.
  - Collaboration test owners and pipeline/run-exec-meta test owners: port reservation/direct binding and clipboard isolation, or retain explicit co-location until ownership changes.

No fixes, timeout increases, fixed sleeps, relaxed assertions, or silent skips are proposed in this report.

## Cleanup ledger

- Removed the `node_modules` junction with `cmd.exe /c rmdir` before deleting the snapshot; live `Z:/Workspace/git@hub/front-day/node_modules` verified intact.
- Removed `C:/Users/ayooo/AppData/Local/Temp/v01-isolation-process` (54 MiB, 1,036 files; snapshot, build, tools, raw large runs, identity/baseline files) and all 10 `v01ip-*` isolated test roots (including the E3 leftover) after copying evidence. External scripts were removed with the temp root.
- Real OS temp matching entries stayed at 40 and names were identical to the baseline snapshot before cleanup; final process scan found 39 relevant processes and 0 experiment-marker hits. No unresolved residue attributed to this phase remains.
- Large raw run directories were removed; `verification/v01/raw/isolation-process/` retains 56 files (564,485 bytes / 551 KiB of content, ~656 KiB disk usage) of selected logs, summary/analysis JSON, event logs for small runs, summaries for the large c4 runs, and `cleanup.json`. Full raw samples and multi-megabyte event files are not retained.
- Live workspace check: `package.json` and `pnpm-lock.yaml` SHA-256 remain baseline values; live `node_modules` junction target exists and sample file readable; only files under `verification/v01/` were written by this phase (other live `src`/UI/doc modifications come from the concurrent session and were not touched).

## Gaps

- The c4 failure is rare or environment-dependent; 0/3 fresh attempts cannot rule out recurrence. The original single failed attempt remains the only observed failure; no c4 child stderr/exit code was captured because the failure did not recur.
- The two `3221226505` events were not reproduced under bounded pairs (five runs); no WER capture was triggered because no crash occurred. Sub-second spikes and pre-existing host processes are only coarsely observed; E2 sampling also adds a small external sampler load.
- Full-inventory c4 and bounded c4 had no mid-run process sampler to avoid adding a load factor; only post-run snapshots and temp inventory were captured for them.
- Not tested dynamically this phase: abrupt kill/termination of an owned web-login test file, direct `node <spec>` execution without Node's file-child wrapper, per-case `--test-name-pattern` isolation, full sharded browser suite, and the `browser.close()` rejection chain. Only the failed `serve()` setup leak was dynamically reproduced.
- Snapshot build used a junctioned `node_modules`; pnpm emitted an implicit install/verification preamble not present in baseline build output. No source/dist or lockfile changes occurred and no shared node_modules files were found modified within the build window, but `node_modules` mtimes from the concurrent session mean a strict read-only snapshot mount was not used.
- Shared-host conditions included the concurrent session and unrelated Chrome/Node processes; memory and process counts are not directly comparable to baseline serial runs beyond noting observed ranges.

## Files written

- `verification/v01/isolation-process.md` (this report)
- `verification/v01/raw/isolation-process/frozen-snapshot.json`, `identity.pre-build.json`, `identity.post-build.json`, `identity.post-tests.json`, `build.log`, `build.meta.json`, `run-ledger.json`, `cleanup.json`
- `verification/v01/raw/isolation-process/e1/`: `web-login-alone.*` (meta, stdout, stderr, events, analysis), `c4-complete.*` (meta, stdout, stderr, summary), `c4-subset-forward.*`, `c4-subset-reverse.*` (meta, stdout, stderr, summary)
- `verification/v01/raw/isolation-process/e2/`: five runs (`execution-observation-alone`, `cursor-mcp-overview-alone`, `pair-forward`, `pair-reverse`, `pair-task-dialog`), each with meta, stdout, stderr, events, analysis
- `verification/v01/raw/isolation-process/e3/`: `serve-failure.*` (meta, stdout, stderr, events, analysis, residue-listing)

No snapshot, temp root, external tool, or fixture under the OS temp directory was retained.

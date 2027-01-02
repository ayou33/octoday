# V03 Independent Final Acceptance Review

Date: 2027-01-01. Reviewer: independent final acceptance review (Agent F). Scope: V03 bounded Node regression concurrency exploration and browser sharding qualification on frozen inputs in `Z:/Workspace/git@hub/front-day`.

Method: read-only review of [requirements](../../docs/system-optimization/verification-efficiency.md), V03 reports under `verification/v03/`, actual script changes, raw evidence under `verification/v03/raw/` (Node experiment logs/metadata/samples, browser serial/2-shard/3-shard/4-shard manifests, verifier logs, shard reports, inputs, resource JSONL, rerun, final `pnpm test` logs), and comparison against the pre-V03 backup `C:/Users/ayooo/AppData/Local/Temp/octoday-v03-backup-20261231-2328`. No full/heavy suites or builds were run; small focused checks recomputed identities, coverage, timings, medians, resource peaks, and working-tree differences.

## Verdict

**ACCEPTED**

The V03 decisions are substantiated by the preserved raw evidence and are properly scoped: retain Node default concurrency; recommend the qualified two-shard browser candidate for explicit comparison only, keeping formal fresh-delivery browser acceptance serial; keep 3-shard and 4-shard candidates excluded. V01/V02 evidence and other tasks' changes are untouched.

The earlier condition (undisclosed final `pnpm test` first-run failure) has been satisfied in the workspace; see "Post-review condition verification" below. Finding 1 is resolved. Remaining findings are nonblocking documentation/evidence nits.

## Post-review condition verification (2027-01-01)

After the initial review, the coordinator applied the required reporting corrections. I verified the corrected files directly:

- `verification/v03/README.md` now has a "Final acceptance and the observed X1-family failure" section documenting: `pnpm build`/`pnpm style:check`/T01 57-check pass; the first complete `pnpm test` failing 785/786 in 241.5 s at `tests/workspaces.test.ts` line 129 with child exit `3221226505` from `server/cursor-workspace-hook.ts` (`raw/final/pnpm-test.log` preserved); five isolated runs of `tests/workspaces.test.ts` passing (logs `raw/final/workspaces-isolated-1..5.log`); the second complete `pnpm test` passing 786/786 in 232.5 s (`raw/final/pnpm-test-2.log`); the issue recorded as open X1-family risk, not fixed/explained, nonblocking for the retained-default Node decision; and `raw/final/diff-check.log` explained as pre-existing mixed CRLF additions in `src/styles/layout.css` and `src/styles/views.css` from parallel UI work.
- `verification/v03/qualification.md` now ends with a "Final acceptance note (2027-01-01)" recording both complete `pnpm test` runs, the five isolated repeats, that the first failure is preserved and remains open X1-family risk, and that browser serial/2-shard qualification and 3-shard/4-shard decisions are unchanged.
- `docs/system-optimization/verification-efficiency.md` and `docs/system-optimization/README.md` now record the final acceptance `pnpm test` results, the open X1-family `workspaces.test.ts` child exit, and (in the backlog summary) that Windows browser-version detection is implemented.
- `verification/v03/node-analysis.md` now starts with a pre-measurement note stating the inventory below (129 files/776 cases) predates the V03 measurement test and the final measured inventory is 130 files/786 cases.
- New repeat evidence verified: `raw/final/workspaces-isolated-1.log` through `-5.log` each contain a complete isolated `tests/workspaces.test.ts` run with 3 tests passed / 0 failed (the file contains 3 tests, including the previously failing case), durations ~17.6-17.8 s.
- Frozen identity re-checked after the corrections: `captureSourceInputs()` still yields `d7aa05f3160387e52d5c585a477b237af1d08d2f49a3b35daab6b2583426091c`, `hashDirectory('dist')` still yields `d2bb04f670b55fecad918998cc87e47690470877be5bf293d9ca3a8f72d8b5cb`, and `git status --porcelain=v1` still hashes to `0d88e18110daf0115382a19d564b44386faccaed5f274c4f857854b7ed3d369d` (130 entries); V01/V02 files remain unmodified; backup comparison is unchanged (only the two system-optimization docs and `scripts/browser-tests.ts` differ from the pre-V03 backup, plus new V03 files).

All conditions are therefore satisfied. Remaining nonblocking notes are listed in Findings 2-7.

## Findings

### Condition (required before the V03 evidence package is complete) — RESOLVED

**Finding 1 — Final `pnpm test` first-attempt failure is intact and was initially undisclosed in V03 reports. RESOLVED by the appended final-acceptance records.**

- `verification/v03/raw/final/pnpm-test.log` (836 lines, 111,146 bytes, written 2027-01-01 01:58) is a complete `$ node scripts/run-regression-tests.ts` run on the frozen inputs. It ends with `ℹ tests 786 / pass 785 / fail 1 / fail 1 / duration_ms 241504.4834` and `[ELIFECYCLE] Test failed`.
- Failure: `tests/workspaces.test.ts:25:1` case `Workspace shares current resources through MCP, and OctoDay uses the same worktree and iteration`, assertion at `tests/workspaces.test.ts:129:10`: `3221226505 !== 0`. Line 129 asserts the exit code of the child process spawned at line 124 (`server/cursor-workspace-hook.ts`). The child exited with Windows `0xC0000409` (`STATUS_STACK_BUFFER_OVERRUN`), the same exit code family as open item X1. No child stderr/OS crash record is captured by the test, so the cause is unidentified.
- `verification/v03/raw/final/pnpm-test-2.log` (815 lines, written 2027-01-01 02:05) is a second complete default run: `tests 786 / pass 786 / fail 0 / cancelled 0 / skipped 0 / todo 0 / duration_ms 232458.0783`, exit 0. Both logs carry the same 786-test inventory; the source inputs digest and dist digest still match the frozen identity at review time.
- Initially, no V03 report or backlog file referenced these logs or `tests/workspaces.test.ts`; the reports presented only "786/786 passed". That omission has now been corrected in `verification/v03/README.md`, `qualification.md`, the plan, and the backlog, and the five isolated repeat logs (`workspaces-isolated-1..5.log`, each 3/3 passed) are preserved under `raw/final/`. See "Post-review condition verification" above.
- Assessment: this is **not blocking for V03's Node recommendation**. V03 proposes no Node concurrency change (default is retained); the failure occurred in the retained default mode itself, not in a proposed candidate, and does not change the relative comparison that no tested candidate beat default. It is an **open X1-family reliability item** (abnormal child exit `3221226505`, now observed in a native regression test under default concurrency as well as historically in browser specs). The pass does not resolve the failure, and the reports now state this.

### Nonblocking findings

**Finding 2 — Node c4 ranking is inside observed run-to-run variance; method is conservative but the margin is weak evidence.**

The four Node exploration runs are accurately recorded: default `268,914` ms, c1 `725,674` ms, c2 `409,066` ms, c4 `282,622` ms, all 786/786, exit 0 (confirmed against `*.meta.json` wallMs and `ℹ duration_ms` in logs). The method (single exploration sample per mode; no three-pair series because no candidate beat default) is defensible under V03's rule that adopted Node changes must improve over the current default, and the reports explicitly caveat single samples/no variance. However, the final default full runs were 241,504 ms (failed test, synchronous 786-test run) and 232,500 ms (pass), i.e. 10-13% faster than the 268,914 ms exploration default, while c4 was only 5.1% slower than that exploration default. The "c4 is 5.1% slower" difference is therefore not a reliable ranking; the defensible conclusion is only that no candidate demonstrated an improvement over default in the exploration, and retaining the current default is conservative. The corrected reports now disclose the final default timings, which makes the variance caveat concrete; the quick numbers table still describes the exploration ranking, which is acceptable as scoped to that run.

**Finding 3 — `node-analysis.md` inventory (129 files/776 tests) predates the V03 measurement change (130 files/786 tests). RESOLVED.**

`node-analysis.md` now opens with a pre-measurement note: the 129-file/776-case inventory was captured before the V03 browser-version measurement test was added; the final measured inventory is 130 files/786 cases and the new test is included in all V03 Node runs.

**Finding 4 — Default Node run command differs between report text and raw metadata (equivalent behavior).**

`node-concurrency.md` lists the default command as `pnpm test`, while `node-default.meta.json` records `node scripts/run-regression-tests.ts` with no target arguments. This is behaviorally equivalent: the wrapper defaults to `['tests/*.test.ts', 'verification/collaboration/*.test.ts']` and does not change concurrency or reporter flags. `pnpm test` expands to the same script. Record the exact executed command (or note equivalence) if strict command reproducibility is expected. (Still a minor, nonblocking note.)

**Finding 5 — Stale backlog sentence about Windows browser version collection. PARTIALLY RESOLVED.**

`docs/system-optimization/README.md` line 9 now states Windows browser-version detection is implemented. The older T01 "Non-blocking gaps" sentence at line 71 still lists "automatic Windows browser version collection ... not yet complete"; it remains a minor historical-text inconsistency (nonblocking) and could be updated or qualified with the platform limits in `measurement-changes.md`.

**Finding 6 — `verification/v03/raw/final/diff-check.log` is unrelated evidence. RESOLVED by explanation.**

`verification/v03/README.md` now explains that `git diff --check` exits 2 only for pre-existing mixed CRLF additions in `src/styles/layout.css` and `src/styles/views.css` from parallel UI work, and that the log is preserved. It is not V03 output; the explanation prevents confusion.

**Finding 7 — Minor wording/artifact items.**

- `README.md` says "No ... source, or test file was changed by this reporting work"; V03 did change `scripts/browser-tests.ts` and add `tests/browser-test-environment.test.ts` as a documented measurement change. The sentence is scoped to reporting work and `measurement-changes.md` discloses it, but linking the measurement change from the README summary would avoid misreading.
- Empty `resources/shard-N` directories remain inside each browser run directory (`serial-*`, `shard*`, `diag-*`). They are runner-created artifact layout inside the preserved run directories, not outside residue; no recent `octoday-regression-*`, `octoday-browser-tests*`, `front day test-*`, `octoday-web-login-*`, or `octoday-collab-*` temp residue was found from the V03 window 2026-12-31 23:30 - 2027-01-01 02:10.
- `docs/development.md`/`AGENTS.md` still describe two-shard from T01's 1/3 result; consistent with no policy/command change (formal stays serial), so acceptable, but a one-line reference to the V03 qualified comparison candidate could help discoverability. Not required for delivered behavior.
- `docs/system-optimization/README.md` and the plan both show `Status: Partially implemented` with V03 complete and V04/V05 not started; consistent.

## Verified evidence

### Node comparisons (raw metadata/logs)

| Mode | Meta wallMs | Log tests/pass/fail | Log duration_ms | Exit | Report value |
| --- | ---: | --- | ---: | ---: | ---: |
| default | 268,914 | 786/786/0 | 268,673.2252 | 0 | 268.914 s |
| c1 | 725,674 | 786/786/0 | 725,422.1698 | 0 | 725.674 s |
| c2 | 409,066 | 786/786/0 | 408,841.3184 | 0 | 409.066 s |
| c4 | 282,622 | 786/786/0 | 282,403.546 | 0 | 282.622 s |

All four runs used the frozen inventory (`tests/*.test.ts` + `verification/collaboration/*.test.ts`; 130 files, 786 tests), sequentially, code 0. `sequence.log` preserves the earlier `default exit=2` invalid attempt; the invalid attempt has no log/metadata and is disclosed. Node default concurrency of 7 on 8 logical CPUs is consistent with the audited Node runner default and host (`os.availableParallelism()` 8, 34,192,400,384 bytes). Relative calculations (c1 +169.9%, c2 +52.1%, c4 +5.1%) match. Decision to retain default and not run three-pair qualification is correct under V03 because no candidate beat default and no Node change is proposed.

### Browser frozen identity and pairs

Independent recomputation across all 11 browser manifests (`serial-1..3`, `shard2-1..3`, `shard3-1..3`, `diag-shard3-1`, `diag-shard4-1`) confirms a single value each for: source digest `d7aa05f3160387e52d5c585a477b237af1d08d2f49a3b35daab6b2583426091c`, dist `d2bb04f670b55fecad918998cc87e47690470877be5bf293d9ca3a8f72d8b5cb`, product digest `5241403c3eba107d6407e09feac3c8372889b4cdcd3bce13a87ba202f0c1b970`, Chrome `159.0.8154.113`, commit `442d5d1eb0eb2baf50cce9ff8e724bf1bad78845`, git status SHA-256 `0d88e18110daf0115382a19d564b44386faccaed5f274c4f857854b7ed3d369d`, file set `f9ed6119d5f1d045186ca9c77a23952f72fc50c92bc5f8932c0d5ecc63d91ec2` (53 files). At review time, recomputing `captureSourceInputs()`, `hashDirectory('dist')`, and `git status --porcelain=v1 | sha256sum` still yields the same four values and 130 changed files / 22 untracked files; the frozen inputs remain current.

Per-run manifest checks: all serial and 2-shard runs are `selection.source=full`, `fullSuite=true`, 53 files, 123 cases, 123/123 passed, exit 0, `cleanup.ok=true`, all cleanup items ok, `verify.passed=true`, formal `qualified=true`, `formalEquivalence=true` (2-shard runs used validated paired baselines; baseline identity fields match and each verifier log reports "equivalent passed (formal acceptance)").

Independent report parsing (not relying on verifier summaries): each of serial-1/2/3 and shard2-1/2/3 has exactly 123 unique cases and 53 unique files (0 duplicates/missing/extra), with identical case identity sets and outcomes versus serial-1. Chronology from metadata confirms strict alternation: serial-1 (16:08-16:22Z), shard2-1 (16:22-16:30Z), serial-2 (16:30-16:43Z), shard2-2 (16:43-16:51Z), serial-3 (16:51-17:05Z), shard2-3 (17:05-17:13Z); each 2-shard run matched 53/53 durations (empty `unknownDurationFiles`) from its preceding baseline.

Timings and median recomputation (manifest `wallMs`):

| Pair | Serial (ms) | 2-shard (ms) | Saving (ms) | Saving % |
| --- | ---: | ---: | ---: | ---: |
| 1 | 794,947.698 | 482,338.544 | 312,609.154 | 39.32% |
| 2 | 803,039.085 | 481,999.292 | 321,039.793 | 39.98% |
| 3 | 825,445.005 | 464,990.601 | 360,454.404 | 43.67% |
| Median | 803,039.085 | 481,999.292 | 321,039.793 | 39.98% |

The reported median saving 321,039.793 ms (39.98%, >= 25% target) is arithmetically correct. Recommendation wording is properly scoped: explicit comparison against a matching validated serial baseline only (existing `pnpm test:browser:parallel --baseline <runDir>`); formal fresh-delivery acceptance remains serial; no baseline-free speedup or formal equivalence is claimed; non-formal diagnostic benefit is distinguished. All V03 commands match the actual CLI (`--mode shard --shards N --strategy duration --max-parallel N --baseline/--diagnostic/--durations/--out/--run-id`, rerun `--run/--out`); the `pnpm test:browser:parallel` package script expands to the same 2-shard duration/max-parallel-2 command. `node scripts/browser-tests.ts --help` confirms the options and formal baseline requirements.

### 3-shard rejection and 4-shard exclusion (correct and preserved)

- `v03-shard3-3` (paired with serial-3) is preserved as failed: exit 1, status failed, 122/123, `formalEquivalence=false`, `qualified=false`, verify exit 1 with `new_failure` and `file_outcome_changed`. Raw shard-2 report/log confirms the failing case `tests/browser/management-access.spec.ts:86:1` ("credentials lost in place are re-paired on the same page, saves run once, and other tabs recover together") timing out at line 102:52 clicking `保存配置`, blocked by `<dialog open="" class="management-pair">`; shard 2/3 exited 1. Independent case-set comparison found only that one status difference; 53 files, 123 cases still complete with no missing/duplicate cases.
- The later rerun is correctly non-formal: `rerun-20261231t174913z-0a843a1f`, selection source `rerun`, 1/53 files, 3/3 cases, 15,051.226 ms, `qualification=selected-strict`, `qualified=false`, `formalEquivalence=false`, input comparison `sameInputs=false`, `fullyVerified=false` (three unverified environment fields), cleanup ok. It does not requalify the 3-shard candidate, and the reports state this explicitly.
- The 3-shard formal pair savings (51.73%, 50.34%, 51.59%) are recorded only as context and correctly do not override the failure. 3-shard candidates were not adopted.
- 4-shard: single non-formal diagnostic `diag-shard4-1` passed 123/123 in 360,582.012 ms vs 3-shard diagnostic 381,216.496 ms — computed difference 20,634.484 ms = 5.41%; higher sampled peaks verified from raw JSONL (total 6.45 vs 5.75 GiB, processes 80 vs 73, Node 3.26 vs 2.84 GiB, Chrome 3.46 vs 3.32 GiB). Exclusion is justified (single non-formal run, small gain, higher resource peaks, no formal series, and 3-shard already failed). The reports correctly do not qualify 4-shard.

### Resource analysis

Recomputed from raw JSONL using the sampler schema (`atMs`, per-class `{count, ws, cpu}`, `total`): serial 3.65 / 3.34 / 3.65 GiB total, peaks 46/41/46 processes; 2-shard 5.00 / 4.27 / 4.82 GiB, 64/54/58; 3-shard 5.69 / 5.32 / 5.53 GiB, 72/67/68; 3-shard diagnostic 5.75 GiB/73; 4-shard diagnostic 6.45 GiB/80; Node default 4.77 GiB/58, c1 3.03/39, c2 3.29/41, c4 4.44/54. These match `resource-analysis.md` exactly, including the documented caveats (system-wide snapshots, 5 s/10 s interval, not peak-attributed). The isolation review honestly records unresolved X1/X2, X3 co-location-only, resource-registry limits, and the new 3-shard failure.

### X1/X2/X3 and new failure handling

- X1: not reproduced in V03 serial/2-shard/3-shard/4-shard runs or Node runs; reports keep it unresolved and do not claim a fix. Correct. Note: the final `pnpm test` failure is a new X1-family observation (child exit `3221226505`) in a native test, currently missing from the reports (Finding 1).
- X2: c4 run passed 786/786; reports keep X2 unresolved/unqualified, not "fixed by one pass". Correct.
- X3: reports keep serial groups as same-shard co-location only, unchanged. Correct.
- New `management-access.spec.ts` parallel-only failure: recorded open, preserved, not masked by rerun. Correct.

### Working tree vs pre-V03 backup and V01/V02 integrity

- Backup `octoday-v03-backup-20261231-2328` contains 409 hashed files and HEAD `442d5d1eb0eb2baf50cce9ff8e724bf1bad78845`. Comparing current files to backup hashes: exactly 3 changed files — `docs/system-optimization/README.md`, `docs/system-optimization/verification-efficiency.md`, and `scripts/browser-tests.ts`; 0 deleted. The `browser-tests.ts` diff is the documented V03 measurement change (bounded browser version detection, direct-invocation guard); V03 also added `tests/browser-test-environment.test.ts` and `verification/v03/`. All other task changes present at backup are byte-identical (not overwritten/reverted).
- V01/V02 evidence: all 267 files recorded under `verification/v01/` and `verification/v02/` in the backup are hash-identical; no V01/V02 file was modified after 2027-01-01 00:00. Historical evidence is untouched.
- V03's source/test changes are part of the frozen identity: source digest recomputed from the current tree equals `inputs.before.json`; dist digest equals the manifests; 786-test inventory includes the 10 new environment tests. This means the V02 baseline was correctly not reused (source identity changed); fresh V03 serial baselines were captured.

### Cleanup and artifacts

- All browser run manifests show `cleanup.ok=true`; cleanup item lists show no errors, no owned resources left in registries (`examined 0, removed 0, absent 0`), `notifications-silent` ok (no notification log written), subprocesses 0, orphan-processes none. Rerun cleanup ok.
- No recent temp residue (`octoday-regression-*`, `octoday-browser-tests*`, `front day test-*`, `octoday-web-login-*`, `octoday-collab-*`) was found for the V03 run window. Repo root artifacts (`.front-day/`, `.front-day.preferences.json`, `debug.log`, `.vite/`) predate the V03 runs and are ignored/pre-existing, not created by V03 runs.
- Preserved run directories contain expected manifests/reports/logs/resources (empty `resources/shard-N` dirs) and sampler JSONL. `verification/v03` is 4.4 MB.
- `verification/v03/raw/final/diff-check.log` is unrelated to V03 (Finding 6).

## Unverified points

- The "5 isolated repeats" claim is now supported by five preserved logs (`raw/final/workspaces-isolated-1..5.log`, each 3/3 passed, ~17.6-17.8 s) under the current frozen inputs; the logs show isolated file runs of `tests/workspaces.test.ts` (3 tests each).
- The root cause of the child exit `3221226505` in `server/cursor-workspace-hook.ts` was not identified; the child's stderr was not captured and no OS crash record exists. The reviewer did not reproduce or run the test.
- No full suites or builds were rerun by the reviewer (per review constraints); browser timing/equivalence and Node counts were verified from preserved raw artifacts and independent recomputation only.
- Live process state beyond recorded cleanup/orphan results was not audited (unknown user processes were not inspected/killed).
- V03 browser timings are single-workstation evidence on a frozen dirty tree with system-wide resource sampling; cross-machine/CI behavior and CI rollout (V05) are unverified, as the reports state.
- Static audit sections (`browser-analysis.md`, `isolation-review.md`, `node-analysis.md`) were reviewed for consistency and key claims, not line-by-line re-derived.

## Recommendation to the main agent

1. Condition satisfied: final `pnpm test` evidence, failure details, open X1-family status, and preserved repeat logs are documented in `verification/v03/README.md`, `qualification.md`, the plan, and the backlog; Node recommendation (retain default) is explicitly unchanged.
2. Optional nonblocking cleanup: update the stale T01 "Non-blocking gaps" sentence about automatic Windows browser-version collection still in `docs/system-optimization/README.md` line 71; add the exact default Node command (`node scripts/run-regression-tests.ts` vs `pnpm test`) note if strict reproducibility is desired; optionally cross-reference the final acceptance note from the X1 row in `qualification.md` (currently the row says no `3221226505` in browser/Node runs while the final note immediately below records the workspaces child exit).
3. No change is required to scripts, tests, product code, package scripts, formal serial policy, or the qualified 2-shard candidate scope.

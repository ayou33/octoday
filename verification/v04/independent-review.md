# V04 Independent Final Acceptance Review

Date: 2027-01-01. Reviewer: Agent F (independent final acceptance reviewer).
Scope: V04 affected verification tooling and evidence in the main working tree. Read-only review; only this report was written. No full, build, or browser suite was re-run; focused checks only.

## Verdict

**ACCEPTED** — the blocking rename defect (B1) and the two related regex defects found in the first pass were fixed during review and re-verified with focused checks and a regression test. All V04 acceptance evidence is present and internally consistent; the default/`--base`/`--commit`/`--range`/`--file` planner modes and affected executor behavior now match the documented contract. Remaining findings are nonblocking documentation/evidence-hygiene follow-ups listed below.

## Blocking finding (resolved during review)

### B1. `verify:plan --base` / `--range` (and `verify:affected` with them) failed on any rename — FIXED

- Original defect: `scripts/verify-change.ts:513` used double-escaped `/^(?:[AMDTUXC]|R\\d*|C\\d*)$/`, so `git --name-status` rename tokens (`R100`, `R085`, `C075`) failed and `parseNameStatus` threw `GIT_OUTPUT_INVALID`. Reproduced before the fix with a temporary repo (`git mv`): `--commit` worked, `--base HEAD~1` and `--range HEAD~1..HEAD` both failed with `Unexpected git diff status token: "R100"`.
- Fix verified in current source: line 513 is now `/^(?:[AMDTUXC]|R\d*|C\d*)$/`; line 282 is now `char.replace(/[.+^${}()|[\]\\]/g, '\\$&')` (verified `globToRegExp('shared/plans.ts')` does not match `shared/plansXts`); lines 333/339 now use `/^browser-test-.*\.test\.ts$/` matching the executor's classification.
- Post-fix reproduction (fresh temporary repository, same `git mv` scenario): `--base HEAD~1`, `--range HEAD~1..HEAD`, and `--commit HEAD` all return both `renamed-from` and `renamed` file entries with no error.
- Regression test added at `tests/verify-plan.test.ts:553` (`--base and --range parse renamed file status tokens`), asserting both sides of the rename for base and range modes. Focused run `node --test --test-name-pattern='rename|--base compares' tests/verify-plan.test.ts` passed 4/4 (14.9 s); the coordinator reports the full planner suite at 24/24. The full combined suite was not re-run in this review.

## Nonblocking findings and follow-ups

1. **Shell-quote display escaping in `verify-change.ts:1111` is still double-escaped** (`'\\''` handling affects only `formatPlanText`/`plan.commands` display strings, not executor argv arrays).
2. **Stale counts in `verification/v04/mapping-coverage.md`**: the report lists 183 runnable tests (130 Node + 53 browser) and 19 tooling tests, but current inventory is 132 Node (121 top-level + 11 collaboration) + 53 browser = 185 after `tests/verify-plan.test.ts` and `tests/verify-execution.test.ts` were added to the map. I verified the current map (23 modules, 53 publicCore, 8 tooling, 4 docs) has 0 unclassified tests, so the substantive claim and V04 README hold; only the report's snapshot counts are dated. Historical replay explicitly notes this snapshot progression.
3. **Replay expectation/plan key hygiene**: `verification/v04/raw/replay/expectations.json` records commit `85086b733e2569932cac616da7cceaca45939a6` with 39 hex characters (filename matches 39 chars), while the plan's `commitSha` resolves to the full 40-character SHA ending `...39a64`. Git accepts the 39-character prefix so the replay was valid, but the recorded identifier is truncated.
4. **Broken documentation anchor**: `verification/v04/README.md:5` links `../../docs/system-optimization/verification-efficiency.md#v04-reduce-work-during-development`, while the heading `### V04 — Reduce work during development` normalizes to `#v04--reduce-work-during-development` (double hyphen after em-dash removal). Not covered by `docs-tests.log`.
5. **Build reference timing provenance**: `build.log` records Vite's `built in 15.21s`; the reference total in `performance.md` sums 15.21 + ~1 + 252.228 + 777.142 ≈ 1045.5 s. Whether 15.21 s includes the `tsc --noEmit` phase is not shown separately. This does not change the >50% savings conclusion (even a 25 s build gives ~1055 s total and ~90% saving for the plans scenario).
6. **Final serial browser verification warning**: `raw/final-browser-serial/run.log` shows the standalone verifier emitted `[diagnostic_only] No --baseline provided ... not formal acceptance evidence` while the manifest has `acceptance.mode=formal`, `qualified=true`, `verify.passed=true`. This matches the established V02/V03 semantics (a baseline is required only for equivalence/comparison; a fresh formal serial run qualifies on its own), and T01's 57/57 checks passed, so this is an observation, not a defect.

No unrelated product changes were found. Comparing the pre-V04 backup (`C:/Users/ayooo/AppData/Local/Temp/octoday-v04-backup-20270101-0216/files`, 629 files) against the current tree, only six backed-up files differ: `AGENTS.md`, `docs/development.md`, `docs/development.zh-CN.md`, `docs/system-optimization/README.md`, `docs/system-optimization/verification-efficiency.md`, and `package.json`. All diffs are V04 command/documentation/status additions or the V03 two-shard clarification; no product source, test, or V01–V03 evidence file changed. New V04 files are `scripts/verification-map.json`, `scripts/verify-change.ts`, `scripts/verify-execute.ts`, `tests/verify-plan.test.ts`, `tests/verify-execution.test.ts`, and `verification/v04/**`.

## Verified strengths and evidence

### Planner (`scripts/verify-change.ts`, `tests/verify-plan.test.ts`)

- Read-only guarantee: `planVerification` performs only read-only Git commands (`GIT_OPTIONAL_LOCKS=0`) and filesystem reads; the only write is explicit `--out` plan mode. Snapshot test at `tests/verify-plan.test.ts:314` verifies byte-identical repository state.
- Default mode covers staged/unstaged/untracked, deduplicates staged+unstaged, additions, deletions, copies, spaces/Unicode; unmerged forces full fallback. Rename handling works in default, `--base`, `--commit`, and `--range` modes after the B1 fix (verified by fresh temporary-repo reproduction and the new regression test).
- `--commit` handles root commits via `--root` and merge commits via first-parent diff; `--range` rejects malformed ranges; shallow repositories, invalid refs, missing merge-base, non-repository cwd, conflicting modes, and unknown options fail with exit 2 rather than an empty plan.
- Map validation: version, unique kebab-case IDs, one-hop `related` resolution, allowed checks, non-absolute/no-`..` POSIX patterns, existing/typed test references, unclassified tests reported, deleted mapped tests produce explicit `requires-owner-disposition` warnings/skipped scope, stale non-deleted references are fatal. Current map: 23 modules, 53 publicCore, 8 tooling, 4 docs, 247 source patterns; 132 Node + 53 browser current inventory with 0 unclassified tests (verified independently via `planVerification`/`discoverInventory`).
- Changed runnable tests are selected directly; new unclassified tests are included and reported; docs-only selects only docs checks; map/tooling changes and publicCore/unmatched paths force conservative full fallback with explicit reasons; other modules are one hop only; `--no-browser` removes browser tests/commands and records skipped scope and remaining formal browser acceptance.
- Estimates load existing duration files read-only and degrade to `unknown`/`partial` with reasons.

### Executor (`scripts/verify-execute.ts`, `tests/verify-execution.test.ts`)

- Plan-first output; report directory is fresh (`--out` rejects existing non-empty, file, symlink, protected input dirs, repo root/ancestor, filesystem root; writes use exclusive-create `wx`), or a preserved temporary directory.
- Build runs once (typecheck then bundle) before checks/tests; build failure stops dependent phases and exits 3. Local mode runs style via `scripts/check-styles.ts`, Node via the regression wrapper with explicit validated discovered files (never empty), browser via `scripts/browser-tests.ts --mode serial --selection-origin affected --file ... --out ...` (never shard/parallel). Full fallback calls the wrapper with no targets and the browser runner with `--mode serial --out` and no `--file`.
- Exit codes and precedence match the documented table (0/1/2/3/4/5); Node/style/browser failures propagate as 1; browser exit 2/infrastructure errors map to 3; stale inputs or post-build `dist` replacement maps to 4; missing planned check files (e.g. docs tests/runner) map to 5.
- Identity captured before, after build, and at end; report/browser-run directories excluded from hashing; build-producing `dist` is accepted while post-build `dist` changes are stale. Cleanup removes the temporary work directory and reports failure with exit 3 while preserving reports.
- Local and docs-only reports report `formalComplete: false`, `local_pass`/`docs_only`, and list full Node + browser acceptance in `remainingFormal`; full fallback can report `full_pass` with `formalComplete: true`; `--no-browser` marks `incomplete: true`, lists skipped scope and remaining browser acceptance, and exits 0 only if executed checks pass.

### Test and acceptance logs

- Combined planner + executor suite: `41/41` passed in both `verification/v04/raw-tests.log` (23.973 s) and `verification/v04/raw/verify-tests-final.log` (23.672 s). The earlier executor report's single plan-mode failure (`--execute` now supported) is resolved.
- Full Node regression: the final complete `pnpm test` after the B1 regex fixes and the added rename regression test passed 828/828 in 248.6 s (`verification/v04/raw/pnpm-test-final.log`, reported duration 248.571 s), and `verification/v04/README.md` was updated to record this final rerun; the earlier final rerun in the same log history passed 827/827 in 236.3 s, and the reference `raw/pnpm-test.log` passed 827/827 in 252.228 s. All logs are present and consistent with `performance.md`/README citations, and the final ACCEPTED verdict stands.
- Final serial browser run `20270101T103942Z-5b6fcdca`: `raw/final-browser-serial/run/manifest.json` shows `mode=serial`, 53 files/123 cases, 123 passed, 0 failed/skipped/todo/cancelled/timedOut, `acceptance.mode=formal`, `qualified=true`, `formalEquivalence=true`, `verify.passed=true`, `complete=true`, product digest `094a4c1d...`, source digest `d7aa05f3...` (head `442d5d1...`), dist digest `d2bb04f6...` matching `inputs.before.json`. Duration 777.142 s.
- T01 independent final review: `raw/t01-independent-final-review.log` — 57/57 passed.
- Docs/i18n tests: `raw/docs-tests.log` — 11/11 passed. Style check: `raw/style-check.log` — all baseline ratios unchanged. `raw/diff-check.log` — only trailing-whitespace warnings in the pre-existing mixed-CRLF `src/styles/layout.css` (115 lines) and `src/styles/views.css` (12 lines).

### Historical replay

- Expectations (`raw/replay/expectations.json`, mtime 18:28) were recorded before planner runs (`raw/replay/*.plan.json`, 18:39–18:40; `plans-before-map-update/`, 18:33), so it is not circular self-proof; rationales per check are specific.
- Independently recomputed from the 40 final plan files and expectations: 40 samples, 22/40 full fallback (55.0%), fallback triggers 19 publicCore-only / 2 both / 1 unmatched-only, `analysis-summary.json` totals 4,356 selected test occurrences (avg 108.9), non-doc non-full 12 commits, `final-metrics.json` and before-trim file show 4,864 → 4,356 occurrences and non-doc non-full average 65.2 → 22.8. The report's remaining figures (207/207 necessary, 0 missed, 53/53 → 52/53 uncertain, 781 → 273 selected / 738 → 230 extras 94.5% → 84.2%, pure-module 0/11) are consistent with the stored metrics files; my independent recomputation confirmed the fallback count/triggers and the direction of the trim. Replay is explicitly scope-only (does not execute historical tests).
- Replay honestly discloses: no renames and no deleted runnable tests in the sample (the disposition path is not exercised), 3 deleted docs handled, 10 unmatched verification paths forcing fallback, 30% ordinary-module fallback threshold exceeded (59.3%) with publicCore rationale, and no hidden misses. The `--base`/`--range` rename defect would not be caught by this `--commit`-based replay.

### Performance evidence

- All 10 local runs exist under `raw/perf/` with plan, report JSON/text, command logs, and browser-run manifests. Every report shows `status: local_pass`, exit 0, `fullFallback: false`, `formalComplete: false`, zero stale details, cleanup removed, empty coverage gaps, and only the intended explicit file selected.
- Measured durations match the report: plans 104,517 / 103,644 / 104,314 ms (median 104.3 s), UI 115,084 / 114,603 / 113,672 ms (median 114.6 s), i18n 38,408 / 38,780 / 38,187 ms (median 38.4 s), style 143,611 ms (one sample). Component sums match the stored command durations.
- Reference total: 15.21 s build + ~1 s style + 252.228 s Node + 777.142 s browser ≈ 1045.5 s, so savings are ~90.0% (plans), ~89.0% (UI), ~96.3% (i18n), ~86.3% (style) — all far above the >50% claim. Caveats (explicit-path simulation rather than per-scenario source mutation/failure injection, shared reference, single style sample, local-only non-formal results) are explicitly documented in `performance.md` Limits. No fabricated data observed.

### Documentation, limits, and governance

- `verification/v04/README.md`, `planner.md`, `executor.md`, `mapping-coverage.md`, `historical-replay.md`, `performance.md` accurately describe the behavior and evidence checked above (aside from nonblocking notes 4–7).
- V03 correction is present and consistent in `docs/system-optimization/verification-efficiency.md` and `docs/system-optimization/README.md`: two-shard candidate is only for explicit comparison against a matching validated serial baseline, formal fresh-delivery acceptance remains serial, 3-shard/4-shard excluded.
- Known limitations are listed: V05 not started; local results non-formal; `--no-browser` incomplete; X1/X2 unresolved, X3 co-location only, 3-shard `management-access.spec.ts` failure open; replay limitations; performance limitations.
- Developer docs (`AGENTS.md`, `docs/development.md`, `docs/development.zh-CN.md`) have matching English/Chinese command descriptions and point to V04 evidence. V01–V03 evidence files are untouched.

## Commands run for this review

- Read full source of `scripts/verify-change.ts`, `scripts/verify-execute.ts`, `scripts/verification-map.json` (summary), tests, V04 reports, `package.json`, and acceptance docs.
- `node --input-type=module` focused checks: regex/glob behavior, `discoverInventory` counts, map summary and pattern scan, current unclassified-test count (0), raw report/metrics summaries, README link/anchor check, backup file hash comparison.
- Temporary Git repository reproduction of `--base`/`--range`/`--commit` rename behavior (cleaned up immediately).
- Read raw logs: `raw-tests.log`, `verify-tests-final.log`, `pnpm-test-final.log`, `pnpm-test.log`, `t01-independent-final-review.log`, `docs-tests.log`, `style-check.log`, `diff-check.log`, `final-browser-serial/run/manifest.json`, `run.log`, `inputs.before.json`, `raw/perf/*/report.json`, `raw/replay/*` metrics and selected plans, `build.log`.
- Post-fix re-check: inspected lines 282/333/339/513, ran the temporary-repo `--base`/`--range`/`--commit` rename reproduction, glob escaping check, and `node --test --test-name-pattern='rename|--base compares' tests/verify-plan.test.ts` (4/4 pass). No full/build/browser suites were run.

## Residual limits

- This review did not re-run the 41-test suite, `pnpm test`, or the serial browser acceptance; those results are verified from the preserved raw logs/manifests and input identity.
- Historical replay was verified from stored plans/metrics/expectations; the 40 historical commits were not re-planned.
- Performance runs were verified from stored reports; timings were not re-measured.
- The full combined planner+executor suite (reported 24/24 for the planner suite after the fix) was not re-run during this review; only the 4 focused rename/base tests and direct reproductions were executed.

# V04.1 Coverage Fixes Independent Review

Date: 2027-01-02
Reviewer: Agent C (independent final reviewer)
Repository: `Z:/Workspace/git@hub/front-day`

## Verdict

**ACCEPTED**

No blocking functional defect was found in the P0-A workspace coverage audit or the P0-B conservative rename/disposition implementation. The P0-A fixes were independently reproduced in temporary Git fixtures across 23 scenarios (23/23 passed). P0-B was verified by code inspection, by reviewing the additive regression tests plus the recorded `121/121` targeted run, and by an independent temporary-fixture runtime counterexample plus identical-content positive control (2/2 passed; see P0-B runtime reproduction below).

The prior condition for post-coverage-fix full formal acceptance is now satisfied and independently verified from the archived reports:

- First full fallback attempt preserved at `verification/v04/raw/v041-coverage-full-fallback/`: `status: test_failed`, exit 1, `formalComplete: false`; formal serial Browser evidence passed (53 files / 123 cases), while full Node hit the known X1-family child exit `3221226505` in `tests/cursor-mcp.test.ts` (`report.json` node errors `[file_fail]`, `[file_exit_nonzero]`, `[file_not_summarized]`; log `verification/v04/raw/v041-coverage-full-fallback.log`). Workspace coverage audit was performed and unresolved gap was false; the failure was a test-runner failure, not a coverage or evidence-formality defect.
- Second full fallback passed at `verification/v04/raw/v041-coverage-full-fallback-2/report.json`: `status: full_pass`, `success: true`, `exitCode: 0`, `formalComplete: true`, `fullFallback: true`, `stale: false`, cleanup ok, `remainingFormal: []`. Node evidence valid and complete (132 files, 904/904 tests, 0 fail/skip/todo), formal serial Browser evidence valid and complete (53 files / 123 cases), workspace coverage audit `required/performed/available: true`, `reusedPlanBinding: true`, unresolved false with no deleted or unclassified gaps; inputs/source/dist digests stable across initial/after-build/final; duration `1112307 ms` (1112.3 s). Log: `verification/v04/raw/v041-coverage-full-fallback-2.log`.
- `verification/v04/v041-coverage-closeout.md` was updated to record the coverage fixes, independent review, first failed attempt preservation, second full-pass acceptance, and residual limits.

## Blocking findings

None found within the reviewed scope.

No reproduction is attached as a blocking finding because no reviewed P0-A/P0-B path produced `full_pass`, `formalComplete: true`, or `success: true` with an unresolved gap when it should have gapped, and no explicit owner disposition failed when it should have resolved.

## Scope reviewed

Actual implementation read first:

- `scripts/verify-change.ts`:
  - comparison-base loading per mode (`HEAD`, merge-base, commit parent/root-aware base, range start) and base inventory/map ownership;
  - deleted/moved test discovery from base inventory independent of current map references;
  - conservative rename verification requiring Git-recognized candidate, same runnable category, target/current presence, base and current map ownership, normalized content identity, single candidate, and effective selected scope;
  - `normalizeTestContent` (strict UTF-8, one leading BOM strip, CRLF to LF);
  - `testDispositions` schema/path/type/reason/hash/replacement validation and resolution paths.
- `scripts/verify-execute.ts`:
  - formal-candidate workspace audit (`planVerification` recomputation for explicit/historical modes or reuse of default binding), origin-labelled merge and deduplication, formal blockers, exit precedence;
  - plan binding recomputation/staleness;
  - input identity snapshots before build, after build, and final;
  - evidence gates for Node and formal Browser evidence.
- `tests/verify-plan.test.ts` and `tests/verify-execution.test.ts` new coverage assertions.
- `verification/v04/raw/v041-coverage-targeted.log` and the pre-fix backup.

Reviewer did not modify implementation, tests, maps, docs, or package files. Only this report was written. Temporary fixture/harness files outside the repository were removed.

## P0-A evidence (independent temporary Git fixtures)

Implemented harness: isolated temporary Git repositories with a real committed map/test inventory, a valid Node and formal Browser evidence recorder using `executeVerification`, and independent assertions against actual `planVerification`/`executeVerification` results. All 23 scenarios passed.

Verified behaviours:

- Default working-tree deletion of committed mapped `tests/beta.test.ts` plus removal of its map reference: plan has unresolved deleted gap with `owner: module beta`; execution with valid Node and formal Browser evidence returns `status: partial`, exit `5`, `success: false`, `formalComplete: false`, merged origins `plan+workspace`, original path/owner preserved, audit reused from plan binding.
- Explicit full-fallback scopes with the same unrelated workspace deletion and map removal: `--file shared/core.ts`, `--file scripts/verify-change.ts`, `--file scripts/verify-execute.ts`, `--file scripts/verification-map.json`, `--file notes/unknown.txt`, and multiple `--file` arguments. Every case forced full fallback, audited the workspace (`reusedPlanBinding: false`), surfaced a workspace-origin gap with `owner: module beta`, and ended partial exit `5` rather than `full_pass`/formal completion despite otherwise valid Node and formal Browser evidence.
- `--base`, `--commit`, and `--range` union cases: plan-origin and workspace-origin gaps both appeared with separate origins (`base`: beta `plan`, gamma `plan+workspace`; `commit` and `range`: beta `plan`, gamma `workspace`), and execution remained partial exit `5`, not formal.
- `--commit` of a core-only change plus current workspace test delete/map removal: workspace-only gap was audited and blocked formal completion.
- `--range` spanning a committed synchronous test+map deletion: plan-origin gap retained; execution partial exit `5`; formal blockers retained the plan origin.
- Mixed staging: staged delete plus unstaged map change, and unstaged delete plus staged map change, in both default and explicit full-fallback plans: gap retained with correct owner and origins (`plan+workspace` for default, `workspace` for explicit).
- Browser spec deletion (`category: browser`), collaboration test deletion mapped through tooling (`category: collaboration`, `owner: tooling[0]`), and unmapped runnable test deletion (`owner: unknown`, category `node`) all produced workspace gaps and blocked formal completion.
- Explicit local non-full-fallback control (`--file tests/alpha.test.ts` with unrelated mapped deletion and map removal): remained scoped to `tests/alpha.test.ts`, no coverage audit (`required: false`, `performed: false`, `available: null`), no gap, `status: local_pass`, exit `0`, `formalComplete: false`.
- Workspace audit failure after explicit planning (corrupted Git index): explicit plan executed with valid evidence but audit reported `available: false` with a coded error, formal blockers included `workspace coverage audit unavailable`, status partial, exit `5`, never formal success.
- Gap appearing after planning: default plan became stale at execute time, exit `4`, no commands started, `formalComplete: false`.
- In-flight deletion plus map modification during the Node command: final input identity reported deleted/modified inputs, status stale, exit `4`, `formalComplete: false`, no success.
- Normal no-gap full fallback controls (default and `--file shared/core.ts`): `status: full_pass`, exit `0`, `success: true`, `formalComplete: true`, gap unresolved false, valid formal evidence; audit reused for default and fresh for explicit.

## P0-B evidence (code audit and existing regression evidence)

Code paths inspected:

- Auto `replacement-verified` requires normalized working-tree target content equality with the comparison-base old blob and, for `--commit`/`--range`, equality with the target-commit blob. Strict UTF-8 failures/non-text, missing blobs, changed assertions, same-count content edits, skip/todo edits, reducers, unstaged edits after staged rename, category changes, missing target mapping, multiple candidates, and missing comparison/target blobs all remain `requires-owner-disposition`.
- Target must be runnable of the same category, present in the compared/current tree, mapped in the current map, and included in the effective selected Node/Browser scope after fallback/check expansion.
- `testDispositions` validates literal runnable paths (no wildcards), `retired`/`replaced` shape, reason, hash format, normalized comparison-base blob hash, duplicate paths, missing/unreadable base blobs, and replacement constraints. A hash tied to older base content is rejected as `MAP_INVALID`; explicit `retired` and `replaced` dispositions resolve only with valid ownership/selection and stale current-map references keep the deletion unresolved.
- `tests/verify-plan.test.ts` and `tests/verify-execution.test.ts` gained 573 and 717 lines respectively with **0 deleted lines**, preserving prior assertions. The tests cover the requested six-case rename, removed assertion, skip/todo, constant assertion, same-case-count content change, unstaged edit after staged rename, multiple candidates, Node-to-Browser change, collaboration move missing mapping, base/commit/range old-vs-current mismatch, stale disposition reuse, valid retired/replaced dispositions, invalid dispositions, and unreadable base/target content.
- Recorded targeted log `verification/v04/raw/v041-coverage-targeted.log` reports `121` tests, `121` pass, `0` fail, `0` skipped, `0` todo (including 59 planner tests and 45 executor tests per the coverage reports). The raw log itself was inspected and matches the 121/121 claim.

### P0-B runtime reproduction (independent temporary fixture, 2/2 passed)

Using a fresh temporary Git repository with six real Node tests in `tests/alpha.test.ts`, a valid current map, and `planVerification`/`executeVerification` with otherwise valid Node evidence and formal serial Browser evidence:

1. **Counterexample — `git mv` + remove one case (6 -> 5) + map update.** Git recognized the rename (`status: renamed`, `tests/alpha.test.ts` -> `tests/alpha-renamed.test.ts`). The planner reported `tests/alpha.test.ts` as `requires-owner-disposition`, `resolved: false`, with message: `Deleted test tests/alpha.test.ts requires an owner disposition. Replacement candidate tests/alpha-renamed.test.ts could not be verified: replacement tests/alpha-renamed.test.ts content in the working tree differs from original base version of tests/alpha.test.ts.` Execution with valid Node and formal Browser evidence (`evidence.node.valid/complete: true`, `evidence.browser.valid/complete/formal: true`) returned `status: partial`, exit `5`, `success: false`, `formalComplete: false`, `coverageGap.unresolved: true`, merged gap origins `plan+workspace`, `owner: module alpha`, `resolved: false`. It was **not** `replacement-verified`, `full_pass`, or formally complete.
2. **Positive control — identical-content rename.** Git recognized the identical-content rename, the planner reported `replacement-verified`, `resolved: true`, `newPath: tests/alpha-renamed.test.ts`, and the target was selected. Execution with valid Node and formal Browser evidence returned `status: full_pass`, exit `0`, `success: true`, `formalComplete: true`, `coverageGap.unresolved: false`, with resolved entry `tests/alpha.test.ts` -> `tests/alpha-renamed.test.ts` (`origins: plan+workspace`).

Adjacent-combination coverage mapping:

| Requested adjacent combination | Evidence |
| --- | --- |
| `--file` verifier tool + workspace deletion | Independent P0-A fixture (`scripts/verify-change.ts`, `scripts/verify-execute.ts`): workspace gap, exit 5 |
| `--commit` full fallback + current workspace delete/map | Independent P0-A fixture: workspace-only gap audited, exit 5; union fixture also retained plan gap |
| `--range` + map sync delete | Independent P0-A fixture: plan-origin gap retained, exit 5 |
| Rename + assertion removed | P0-B implementation read + `verify-plan.test.ts` additive test |
| Rename same case count changed content | P0-B implementation read + `verify-plan.test.ts` additive test |
| Staged rename then unstaged content reduction | P0-B implementation read + `verify-plan.test.ts` additive test |
| Browser rename reduce | P0-B implementation read + planner browser rename tests |
| Collaboration move missing mapping | P0-B implementation read + planner test |
| Gap only outside explicit scope | Independent P0-A local explicit control: `local_pass`; explicit full-fallback gap fixture blocks |
| Plan then rename/map change -> binding stale | P0-B binding code read + existing plan-binding tests; P0-A equivalent default-plan stale repro passed |
| Expired disposition | `verify-plan.test.ts` test plus validation code read: base hash mismatch raises `MAP_INVALID` |
| Normal full fallback and local explicit control | Independent P0-A fixtures: `full_pass` formal and `local_pass` scoped |

## Backup and change-surface verification

- Pre-fix backup retained at `C:/Users/ayooo/AppData/Local/Temp/octoday-v041-coverage-backup` with `HEAD.txt` at `442d5d1eb0eb2baf50cce9ff8e724bf1bad78845`, `status.txt`, `working.patch`, `files/`, and `files.sha256`.
- `sha256sum -c ../files.sha256` in the backup `files/` directory exited 0 (all recorded hashes verified).
- Current working-tree diff against the backup found only four differing common files:
  - `scripts/verify-change.ts`
  - `scripts/verify-execute.ts`
  - `tests/verify-plan.test.ts`
  - `tests/verify-execution.test.ts`
- Other pre-existing modified/untracked files (including `scripts/verification-map.json`, `package.json`, docs, product source/tests, and historical verification reports) match the backup; existing reports were not altered by the coverage work. Test files were strictly additive at the line level.

## Unverified and nonblocking limits

1. **Known X1-family intermittent failure remains.** The first post-coverage-fix full fallback hit child exit `3221226505` in `tests/cursor-mcp.test.ts` during Node while Browser passed; its report and log are preserved under `verification/v04/raw/v041-coverage-full-fallback/` and `verification/v04/raw/v041-coverage-full-fallback.log`. The immediate second full fallback passed with matching inputs/source/dist. This is a pre-existing X1-family runner risk, not a coverage-fix regression, but remains nonblocking operational risk.
2. **P0-B branch coverage outside the requested runtime reproductions.** The requested P0-B counterexample and identical-content positive control were independently executed (2/2 passed). The remaining P0-B branches (assertion removal, skip/todo, constant change, multiple candidates, base/commit/range mismatches, dispositions) were verified by direct code inspection, the additive test assertions, and the recorded 121/121 run rather than by a separate reviewer-built runtime harness for each branch. If policy requires runtime reproduction of every branch, rerun the focused planner tests or a harness before closure.
3. **Disposition expiry is conservative but operationally sharp.** Because every `testDispositions` entry is validated against the comparison base's blob, an entry whose path is absent at the new comparison base (for example after the retirement commit becomes `HEAD`) causes global `MAP_INVALID` until the entry is removed or updated. This safely blocks stale reuse, but owner workflow should remove/refresh expired entries promptly. Note as a documented limitation rather than a blocker.
4. **Historical base map status is structural, not full schema re-validation.** `loadComparisonBase`/`extractMapOwnership` treats the base map as usable when it parses and has a `modules` array, without applying the full current-map schema validation to the historical map. The ownership/hash checks still constrain auto-resolution; this is a minor hardening opportunity, not observed as a bypass.
5. **Explicit local non-full-fallback scopes deliberately do not audit unrelated workspace deletions.** This matches the required scoped `local_pass` control; operators must choose full fallback when workspace-wide coverage is expected.

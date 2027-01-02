# V04.1 Final Plan Binding (P1-1)

Status: Implemented and verified. Scope: close the window between `planVerification` and the executor's first input snapshot by validating that the supplied plan is still current for its declared scope before any build, test, or identity work.

## Problem

A plan generated for a docs-only change could be executed after a public-core or module source change happened, because the executor only started hashing inputs after planning finished. The old plan then ran its old docs-only scope and reported `docs_only_pass` with exit 0 and `stale=false`.

## Implementation

Owned files: `scripts/verify-execute.ts`, `tests/verify-execution.test.ts`.

- Added synchronous exported `checkPlanBinding(plan)` in `scripts/verify-execute.ts`.
  - Reconstructs `PlanOptions` from plan fields: `cwd: plan.repoRoot`, `noBrowser: plan.noBrowser`, and the declared mode: `base` -> `plan.base`, `commit` -> `plan.commit`, `range` -> `plan.range`, `explicit` -> `plan.explicitFiles`, otherwise default working-tree mode.
  - Recomputes the plan with the shared `planVerification` export (static ESM import; circular import is safe because the imported function is only called at execution time).
  - Normalizes and compares plan identity: mode, base/mergeBase/commit/commitSha/range/comparisonBase/explicitFiles/noBrowser, changed files and statuses, modules/moduleReasons, fullFallback/fullFallbackReasons, checks, nodeTests, browserTests, unclassifiedTests, deletedTests/dispositions and other planner fields (`estimates` excluded). Lists are sorted; files/moduleReasons/deletedTests are canonicalized; unknown new planner fields are included automatically.
  - Preserves explicit owner dispositions already present on the plan for deleted tests (for example the existing resolved-disposition regression), while detecting added/removed/changed deleted-test scope and planner-derived disposition changes such as `replacement-verified`.
  - If recomputation throws (map/test/Git input invalidated), the failure is converted to a stale result naming the planner error, rather than exiting 2.
  - Produces `StaleDetail` entries with `plan:<field>` fields and messages naming changed paths/fields/lists.
- Executor ordering:
  - `validateOutPath`, then lightweight structural plan envelope validation (preserves `INVALID_PLAN` for a Browser plan without `build` and unsupported checks/path validation), then `checkPlanBinding`, then `buildPlannedExecution` only for current plans, then report directory creation.
  - A stale binding produces a full report with `status=stale`, `exitCode=4`, `success=false`, `formalComplete=false`, `failure.stale=true`, `failure.staleReasons` and `identity.staleDetails` populated, checks marked `not_run`, no temp work directory, no identity snapshots, and no commands run.
  - Explicit `--file` plans recompute with the same explicit file list, so unrelated workspace changes do not invalidate them.
  - Existing during-execution identity checks remain after the binding check unchanged.
- Updated the P1-3 test `executor never adds i18n, docs, or language browser tests that are not in the plan` to use real fresh plans where the required check test files are absent from the inventory, preserving its executor behavior coverage under plan binding.

## Tests

`node --test tests/verify-execution.test.ts`: 33 passed, 0 failed (duration 150.9 s).

New tests:
- `plan binding rejects a plan made stale between planning and the first executor snapshot`: uses real `planVerification` on isolated temporary Git repositories and actual `executeVerification`; covers docs->public core, module->other module, related selected file content change, map change, helper script change, added test, deleted test, renamed test, clean->new change, untracked->staged, staged->untracked, base mode, commit mode, and range mode. Each asserts stale exit 4, `success=false`, `formalComplete=false`, zero commands, no identity snapshots, and stale reasons naming the changed path/field.
- `plan binding supports unborn initial repositories and rejects new files added later`: no-HEAD working-tree plan plus later untracked file -> stale exit 4, no commands.
- `explicit --file plans keep their stated scope and ignore unrelated workspace changes during binding`: unrelated post-plan change is not stale and the explicit run passes locally without docs tests.

Prior P0-1/P1-1..P1-4 tests in the file remain and pass, including input identity during execution, report-write non-staleness, evidence faults, resolved deleted-test disposition, `--no-browser`, and build-check validation.

`node node_modules/typescript/bin/tsc --noEmit`: passed with no output after final edits.

## Residual limit

The plan object carries plan scope (paths/statuses/modules/tests/checks), not content hashes. A content-only edit to an already-changed file that leaves Git status and plan scope identical is not observable from the old plan; during-execution identity still binds content from the first executor snapshot onward. Scope changes from clean->changed, untracked->staged, map/test/helper changes, module/public-core changes, mode/base/commit/range changes, and planner failures are caught as stale before execution.

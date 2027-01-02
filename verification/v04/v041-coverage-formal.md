# V04.1 Formal Coverage Audit Report

Date: 2027-01-01. Scope: P0-A unified workspace coverage audit in `scripts/verify-execute.ts` and regression coverage in `tests/verify-execution.test.ts`. No changes were made to `scripts/verify-change.ts`, `tests/verify-plan.test.ts`, the verification map, documentation, package files, or other modules. All destructive flows ran in isolated temporary Git fixtures.

## Problem

Explicit scope planning (`--file`, including paths that trigger full fallback such as `shared/core.ts`, unknown files, tooling files, and the verification map) discovers only the selected paths. Its plan therefore omitted unrelated deleted-test gaps in the actual working tree relative to `HEAD` (`--base`/`--commit`/`--range` could similarly miss deletions outside their comparison). Because `coverageGap` previously trusted only `plan.deletedTests` and `plan.unclassifiedTests`, a formally complete execution could be reported with unresolved deletions or unclassified tests.

## Changes in `scripts/verify-execute.ts`

### Unified workspace coverage audit

- Added `WorkspaceCoverageAudit`, `CoverageGapEntry`, `CoverageDeletedTest`, and expanded `CoverageGapReport` with `plan`, `workspace`, `entries`, `formalBlockers`, and `audit` fields. Existing `unclassifiedTests`, `deletedTests`, `resolvedDeletedTests`, `unresolved`, `unresolvedReasons`, and `warning` remain populated from the merged view.
- `checkPlanBinding` now reports whether its recomputed plan used the default working-tree scope relative to `HEAD`.
- Formal candidates (`plan.fullFallback && !plan.noBrowser && !plan.noChanges` and a non-stale binding) run one read-only workspace audit after the plan binding check and initial identity snapshot:
  - Working-tree plans reuse the binding recomputation when it used the default `{ cwd: root, noBrowser }` scope.
  - `--file`, `--base`, `--commit`, and `--range` plans call `planVerification({ cwd: root, noBrowser: plan.noBrowser })` once to audit the working tree relative to `HEAD`.
- Explicit local plans remain scoped and do not run the audit; unrelated workspace deletions do not change their planned commands or `local_pass` / `formalComplete: false` result.
- If the workspace audit throws (Git/map failure), `coverageGap.audit.available` is `false` with the coded error, unresolved coverage qualification includes `workspace coverage audit unavailable/incomplete`, and formal completion is blocked. Higher-precedence failures (stale, build, test, check, infra, cleanup) keep their existing exit codes.

### Origin-labelled merging and formal qualification

- Deleted tests from the plan and workspace audit are deduplicated by path. Owners are unioned and sorted, messages are unioned, and merged entries retain `origins`, `planAction`, and `workspaceAction` while per-origin entries preserve the original path, owner(s), action, category, disposition, base SHA, and source message.
- Unclassified tests are deduplicated per path with plan/workspace origin labels in `entries` and in `unresolvedReasons`.
- Plan-origin gaps are preserved rather than replaced: base/commit/range plan deletions remain present alongside workspace-origin gaps. Explicit authority from a plan disposition (for example `resolved`) still resolves the same path, preserving the documented resolved-disposition behavior.
- Each unresolved deleted/unclassified gap emits a specific `coverageGap.formalBlockers` entry and an `incompleteReasons` entry; formal candidates also retain the existing generic `unresolved coverage gaps` blocker. Unresolved gaps continue to produce exit code 5 (`INCOMPLETE`, status `partial`) when no higher-precedence failure exists, and never `full_pass`, `formalComplete: true`, or exit 0.
- Workspace changes during execution after a successful audit remain covered by the existing input identity and final stale comparison (exit 4, `stale`, `formalComplete: false`); the audit result is not reused to claim formal success after changes.

## Tests added in `tests/verify-execution.test.ts`

All 33 existing tests were preserved. Twelve end-to-end tests using actual `planVerification` and `executeVerification` with valid Node and formal Browser fixture evidence cover:

- Default working-tree deletion of a mapped test with its map reference removed (`plan+workspace` origins, exact `coverageGap` fields, formal blocker, exit 5).
- Explicit `--file shared/core.ts` full fallback with an unrelated workspace deletion (`workspace` origin, plan gaps preserved, audit not reused from binding).
- Explicit `--file` multiple files, unknown file, tooling file, and verification-map scopes, each forcing full fallback and auditing an unrelated deletion.
- `--base`, `--commit`, and `--range` full-fallback plans unioning plan-origin committed deletion with a separate working-tree deletion.
- Staged delete + unstaged map and unstaged delete + staged map mixed working-tree states.
- Deleted Browser spec and collaboration test (mapped via tooling) with owners and categories verified.
- Deletion of an unmapped runnable test bypassed by explicit scope (`owner: unknown`).
- Normal formal completion (default and explicit full fallback) with empty audit/gap fields and exit 0.
- Explicit local scoped run with an unrelated workspace deletion remaining `local_pass`, no coverage audit, scoped Node/Browser targets.
- Gap appearing during execution producing stale exit 4 and no formal completion.
- Workspace audit failure (corrupted Git index after explicit planning) producing `audit.available: false`, formal blockers, status `partial`, exit 5, with valid Node/Browser evidence.
- Workspace unclassified tests merged with plan/workspace origin entries and formal blockers.

## Verification

- `node --test tests/verify-execution.test.ts`: 45 tests, 45 passed, 0 failed, 0 skipped (93,984 ms).
- `./node_modules/.bin/tsc --noEmit --pretty false`: exit code 0, no diagnostics.
- `node --test tests/verify-plan.test.ts`: 59 tests, 59 passed, 0 failed, 0 skipped (117,874 ms) — planner regressions unaffected.

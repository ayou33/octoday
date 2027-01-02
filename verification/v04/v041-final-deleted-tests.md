# V04.1 Final Deleted-Test Ownership Report

Date: 2027-01-01. Scope: P0-1 deleted-test ownership fix in `scripts/verify-change.ts` and regression tests in `tests/verify-plan.test.ts`. No executor, runner, map, documentation, or package files were modified. All destructive reproductions ran in isolated temporary Git fixtures.

## Problem

Deleting a runnable test and removing its reference from `scripts/verification-map.json` in the same change lost the original owner. The planner only checked current map references and current test files, so the deleted test could disappear from `deletedTests`, allowing a formal full pass even though coverage was lost.

## Changes in `scripts/verify-change.ts`

### Mode-specific comparison base

`discoverChanges` now records `comparisonBase` and `targetSha`:

- Default working tree: comparison base is `HEAD` (or none for a true unborn branch); target is the working tree.
- `--base`: comparison base is the merge-base of the given ref and `HEAD`; target is the working tree.
- `--commit`: comparison base is the first parent (parent-aware for merge commits), or none for a root commit; target is the commit tree.
- `--range <a..b>`: comparison base is start commit `a`; target is end commit `b`.
- `--file`: comparison base is `HEAD` (or none when unborn); target is the working tree. An explicit path that exists in `HEAD` but is absent now is reported with status `deleted` instead of `explicit`.

The plan JSON and text now include `comparisonBase`.

### Read-only base map and base test inventory

New read-only Git helpers (`ls-tree`, `show`, `cat-file -e`) load:

- The runnable test inventory at the comparison base using the same path rules as current discovery: top-level `tests/*.test.ts`, `tests/browser/browser-test-*.test.ts` (Node tests), `tests/browser/*.spec.ts` (browser specs), and `verification/collaboration/*.test.ts` (collaboration tests).
- The base `scripts/verification-map.json` (or the repo-relative custom map path) and extract historical ownership labels (`module <id>`, `tooling[<index>]`), including glob references expanded against the base inventory.

If the base map is missing, invalid JSON, structurally invalid, or outside the repository, planning does not fail or throw `MAP_INVALID`; it emits a warning naming the map path and base commit, falls back to the base test inventory for deletion detection, and keeps the deletion gap unresolved.

### Independent deletion and rename analysis

Deleted/moved runnable tests are derived from the Git change list and the comparison base inventory, independently of current map references:

- Change statuses `deleted`, `renamed-from`, and `renamed` are handled for staged, unstaged, and mixed working-tree changes, as well as base/commit/range modes and explicit deletions.
- A base test absent from the target tree is reported even when the current map removed its reference or the current map is not involved.
- Original ownership is taken from the base map (with current-map labels merged when present). Deleted tests with no discoverable owner are still reported with `owner: 'unknown'`.
- Map reference removal for a test that still exists is not treated as a deletion; it remains reported via `unclassifiedTests` plus a map-mismatch warning.
- Git-recognized renames (`renamed`/`renamed-from` pairs) are verified only when the new path is a runnable test present in the compared tree and working tree, and is validly owned by the current verification map. Cross-module moves follow the same rule. Verified renames resolve the old path with `replacement-verified`; unverifiable moves, non-runnable targets, unmapped targets, ambiguous candidates, and stale current-map references stay unresolved. No replacement is inferred from filename similarity, counts, or map edits alone.
- A stale current-map reference to a deleted path keeps the entry unresolved when it cannot be matched to a verified replacement.

### `deletedTests` fields and semantics

`DeletedTestDisposition` now carries:

- `path` and `oldPath`: old deleted test path (identical values; `path` preserved for existing consumers).
- `owners`: sorted owner labels (`module <id>`, `tooling[<index>]`), possibly empty.
- `owner`: joined owner labels, or `unknown`.
- `category`: `node`, `browser`, `collaboration`, or `unknown`.
- `deletedAtBase`: comparison base commit SHA, or `null` for no base (unborn/root).
- `disposition`: `requires-owner-disposition` (unresolved, blocks executor formal completion) or `replacement-verified` (resolved verified rename).
- `resolved`: boolean mirror of the disposition.
- `action`: actionable owner guidance for unresolved entries; `null` when resolved.
- `message`: human-readable explanation.
- `newPath` and `replacement`: present only for verified replacements.

Unresolved entries add a warning, a `skippedScope` entry, and flow into the executor coverage gap. Verified replacements are recorded as resolved and do not add warnings or skipped scope. Existing `validateVerificationMap` behavior is preserved; it also records the enriched fields directly with the comparison base when provided.

## Tests added in `tests/verify-plan.test.ts`

All destructive flows use temporary Git fixtures. The existing 35 tests were preserved unchanged and all pass. Added regressions cover:

- Deleted mapped test with mapping kept (fields, old owner, unresolved gap) and deleted test with mapping removed in the same change (old owner recovered from base map, full fallback still keeps unresolved deletion).
- Delete + unrelated replacement with a map edit pointing to the new test; no rename/replacement is inferred.
- Staged delete + unstaged map edit, and unstaged delete + staged map edit.
- Mapping reference removed while the test still exists: map mismatch warning and unclassified test, not a deletion.
- Plain rename with map update, and cross-module move with map update: verified replacement with `newPath`/`replacement`.
- Unverifiable renames: runnable but unmapped target, and non-runnable target; both remain unresolved with actionable guidance.
- Deleted Node test, browser spec, and collaboration verification test detected from the base inventory with correct categories and owners.
- Missing or invalid comparison base map: warning plus base inventory fallback and unresolved deletion with unknown owner.
- Base, commit, range, explicit, and root commit modes using the correct comparison base; linked worktree deletion detection.
- End-to-end `planVerification` followed by `executeVerification` with valid Node and formal Browser evidence: unresolved deleted test keeps `coverageGap.unresolved=true`, `formalComplete=false`, `status != full_pass`, and exit code `INCOMPLETE` (5), even though remaining evidence is valid.

## Verification

- `node --test tests/verify-plan.test.ts`: 46 tests, 46 passed, 0 failed, 0 skipped (77,066 ms).
- `pnpm exec tsc --noEmit --pretty false`: exit code 0, no diagnostics.
- Main working tree was not mutated; all destructive Git repros ran in temporary directories.

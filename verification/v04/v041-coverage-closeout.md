# V04.1 Coverage Integrity Closeout

Status: Implemented and accepted. This closes the final two V04.1 P0 findings. Earlier V04/V04.1 reports remain historical.

## Closed findings

- **P0-A explicit scope bypassing workspace coverage.** Any execution capable of formal completion now performs a read-only workspace coverage audit relative to HEAD in addition to mode-specific planning (merge-base/commit/range/file). Unresolved deleted/unclassified tests from the workspace and plan are unioned with origin labels; unresolved gaps or audit failures block `formalComplete`/`full_pass` (exit 5 unless higher-precedence failure). Explicit local non-fallback plans stay scoped and non-formal; gaps that appear after audit are handled by stale identity. Evidence: `v041-coverage-formal.md`; executor tests 45/45.
- **P0-B rename with changed content auto-verified.** Automatic `replacement-verified` now requires identical normalized content (strict UTF-8/BOM/CRLF normalization only) between the comparison-base original blob and the actual current working-tree target, same runnable category, valid old/new ownership, selected target scope, no stale old map reference, and unambiguous rename identity. Changed content (removed cases/assertions, skip/todo, constant assertions, later unstaged edits, multiple candidates, category change, unreadable blobs) stays unresolved. Evidence: `v041-coverage-rename.md`; planner tests 59/59.
- **Explicit disposition entry.** `scripts/verification-map.json` supports optional `testDispositions`: `{path, type:'retired'|'replaced', reason, originalSha256, replacement?}`. Validation requires non-empty reason, canonical runnable path, old content SHA-256 match, and for `replaced` a runnable/mapped/selected replacement. Dispositions do not apply to changed/deleted different content and cannot be wildcard/global.

## Verification

- Combined targeted tests: 121/121 passed (`raw/v041-coverage-targeted.log`), including end-to-end plan+execute negative rename and positive identical rename, and all modes/workspace-deletion combinations.
- Historical replay on final planner: 40/40 commits, 207/207 necessary checks matched, 0 missed; plans byte-for-byte identical to pre-coverage-fix plans; fallback 22/40 (55.0%).
- Independent review: no blocking code defects; 23/23 P0-A independent scenarios passed, P0-B independent counterexample and positive control reported in `v041-coverage-independent-review.md`; backup integrity verified. Final full-fallback acceptance was attempted twice because the first attempt hit the known Windows X1-family child exit `3221226505` in `tests/cursor-mcp.test.ts` during full Node execution (Browser passed); the first failure log/report is preserved under `raw/v041-coverage-full-fallback/`. After the isolated rerun the final fallback passed: `raw/v041-coverage-full-fallback-2/report.json` => `status=full_pass`, `success=true`, `exitCode=0`, `formalComplete=true`, `fullFallback=true`, `stale=false`, `cleanup.ok=true`, `remainingFormal=[]`, duration 1112.3 s; build/style passed, full Node evidence valid (132 files, 904/904 tests, 0 fail/skip), formal serial Browser evidence valid (53 files/123 cases), workspace coverage audit performed with no gap, and inputs/source/dist unchanged before/after. Logs: `raw/v041-coverage-full-fallback-2.log`; failed first log: `raw/v041-coverage-full-fallback.log`.

## Residual limits

- Explicit local non-fallback plans intentionally do not audit unrelated workspace gaps because they cannot obtain formal qualification; they remain `local_pass`/`formalComplete=false`.
- A valid `testDispositions` entry is bound to original normalized content; once content changes, the stale disposition causes `MAP_INVALID` until refreshed/removed.
- Plan binding compares scope/status, not content hashes of already-dirty unchanged-scope files; during-execution identity still detects subsequent edits.
- Existing X1/X2/X3, V03 3-shard failure and mixed-CRLF style files remain open/unchanged.
